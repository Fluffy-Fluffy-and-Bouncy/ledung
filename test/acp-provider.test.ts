// The shared ACP connection (issue #844) against a stand-in for Mistral Vibe (test/fixtures/fake-acp.mjs), which answers
// as the trial recorded (docs/steps/acp-spike/exchanges.md). The connection and the stand-in's process are real; only
// the session host between them is a pipe, so this runs on every system. test/acp-session.test.ts has the whole session.
import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { acpOutcome, acpProvider, type AcpConnection, type AcpExtra, type AcpSaved } from '../src/providers/acp.ts';
import { ANTIGRAVITY, VIBE } from '../src/providers/acp-agents.ts';
import { accountWindows, AcpMessages, namedCall } from '../src/providers/acp-messages.ts';
import { PromptQueue, type PermissionAnswer, type PermissionContext } from '../src/providers/provider.ts';
import { removeTemp } from './temp.ts';
import { WAIT_MS } from './limits.ts';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-acp.mjs');
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-acp-')));
const running: { conn: AcpConnection }[] = [];
after(() => {
  for (const r of running) r.conn.close();
  removeTemp(base);
});

async function until<T>(what: () => T | undefined | false | null, said = 'it'): Promise<T> {
  const end = Date.now() + WAIT_MS;
  for (;;) {
    const v = what();
    if (v) return v;
    if (Date.now() > end) throw new Error(`waited too long for ${said}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

interface Asked { name: string; input: Record<string, unknown>; context: PermissionContext; answer: (a: PermissionAnswer) => void }

let n = 0;
/** A connection to a stand-in of its own; `home` keeps its sessions, so another one can resume them. */
async function open(o: { fake?: Record<string, unknown>; home?: string; resume?: string; extra?: Partial<AcpExtra>; child?: ReturnType<typeof spawn>; model?: string; effort?: string } = {}) {
  const home = o.home ?? path.join(base, `h${n++}`);
  fs.mkdirSync(home, { recursive: true });
  if (o.fake) fs.writeFileSync(path.join(home, 'fake.json'), JSON.stringify(o.fake));
  const prompts = new PromptQueue();
  const asked: Asked[] = [];
  const said: any[] = [];
  const notes: string[] = [];
  const state = { ended: null as null | { error?: string }, stopped: false };
  const conn = await acpProvider(VIBE).start({
    cwd: home, permissionMode: 'default', env: {}, prompts, model: o.model, effort: o.effort, resume: o.resume,
    tools: { name: 'ledung', version: '1', instructions: '', tools: [{ name: 'ask_user' }] } as never,
    launch: () => {
      const child = o.child ?? spawn(process.execPath, [FAKE], { cwd: home, env: { ...process.env, VIBE_HOME: home }, stdio: ['pipe', 'pipe', 'inherit'] });
      return { stdout: child.stdout, stdin: child.stdin, on: (e: string, f: never) => child.on(e, f), stop: () => { state.stopped = true; child.kill(); }, kill: () => child.kill() } as never;
    },
    onPermission: (name, input, context) => new Promise((answer) => asked.push({ name, input, context, answer })),
  }, { agent: VIBE, program: { command: '', args: [] }, mcpServers: [], signInHelp: 'Sign in with THIS.', note: (t) => notes.push(t), quietMs: 150, ...o.extra });
  running.push({ conn });
  void (async () => {
    try {
      for await (const m of conn.messages) said.push(m);
      state.ended = {};
    } catch (e) {
      state.ended = { error: (e as Error).message };
    }
  })();
  const got = () => fs.readFileSync(path.join(home, 'logs', 'fake.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const results = () => said.filter((m) => m.type === 'result');
  const texts = () => said.filter((m) => m.type === 'assistant').flatMap((m) => m.message.content).filter((c: any) => c.type === 'text').map((c: any) => c.text as string);
  return { conn, home, prompts, asked, said, notes, state, got, results, texts, allow: (i = 0) => asked[i]!.answer({ behavior: 'allow' }) };
}

test('a turn: the mode is set and confirmed before the first prompt, and the words said in pieces are one message', async () => {
  const s = await open({ model: 'mistral-other', effort: 'high' });
  s.prompts.push('hello there');
  await until(() => s.results().length === 1);
  const order = s.got().filter((m) => m.method).map((m) => (m.method === 'session/set_config_option' ? `${m.params.configId}=${m.params.value}` : m.method));
  assert.deepEqual(order.filter((m) => m !== '_account/read'), ['initialize', 'session/new', 'mode=ask', 'model=mistral-other', 'thinking=high', 'session/prompt']);
  assert.deepEqual(s.texts(), ['FAKE VIBE HEARD: hello there']);
  assert.equal(s.said.find((m) => m.subtype === 'init').provider, 'vibe');
  assert.equal(s.results()[0].is_error, false);
});

test('a session whose mode is not confirmed, of another version, or not signed in never gets a prompt, and says why', async () => {
  for (const [fake, why] of [
    [{ mode: 'accept-edits' }, /did not confirm the approval mode "ask"/],
    [{ version: '3.3.0' }, /this is Mistral Vibe 3\.3\.0, and Ledung was tested with 3\.2\.9 only/],
    [{ signedOut: true }, /it is not signed in\. Sign in with THIS\./],
  ] as const) {
    const s = await open({ fake });
    s.prompts.push('DO run echo x > never');
    const ended = await until(() => s.state.ended);
    assert.match(ended.error ?? '', why);
    assert.ok(s.state.stopped, 'the agent was stopped');
    assert.ok(!s.got().some((m) => m.method === 'session/prompt'));
  }
});

test('a mode that changes by itself ends the session', async () => {
  const s = await open();
  s.prompts.push('DO mode accept-edits');
  assert.match((await until(() => s.state.ended)).error ?? '', /left the approval mode in which it asks before it acts/);
  assert.ok(s.state.stopped);
});

test('a request is asked as the call announced before it, and answered once: never with an "always" option', async () => {
  const s = await open();
  s.prompts.push(`DO run echo x > made\nDO run echo x > refused\nDO write ${path.join(s.home, 'w.txt')}`);
  const first = await until(() => s.asked[0]);
  assert.deepEqual([first.name, first.input], ['Bash', { command: 'echo x > made' }]);
  assert.equal(first.context.personOnly, undefined);
  assert.deepEqual(first.context.choices, { session: false, denyEndsTurn: false });
  assert.ok(!fs.existsSync(path.join(s.home, 'made')), 'nothing ran before the answer');
  s.allow();
  (await until(() => s.asked[1])).answer({ behavior: 'deny', message: 'Use another name.' });
  const third = await until(() => s.asked[2]);
  assert.deepEqual([third.name, third.input.file_path], ['Write', path.join(s.home, 'w.txt')]);
  s.allow(2);
  await until(() => s.results().length === 1);
  assert.deepEqual(s.got().filter((m) => m.answered).map((m) => m.answered.outcome.optionId), ['allow_once', 'reject_once', 'allow_once']);
  assert.ok(fs.existsSync(path.join(s.home, 'made')) && !fs.existsSync(path.join(s.home, 'refused')));
  // ACP's answer has no room for the reason, so the next prompt carries it.
  s.prompts.push('go on');
  await until(() => s.results().length === 2);
  assert.match(s.texts().at(-1)!, /Ledung declined the command `echo x > refused`: Use another name\./);
});

test('acpOutcome picks by kind, and cancels when "once" is not offered', () => {
  const always = { optionId: 'a', kind: 'allow_always' };
  assert.deepEqual(acpOutcome({ behavior: 'allow' }, [always, { optionId: 'o', kind: 'allow_once' }]), { outcome: { outcome: 'selected', optionId: 'o' } });
  assert.deepEqual(acpOutcome({ behavior: 'allow' }, [always]), { outcome: { outcome: 'cancelled' } });
  assert.deepEqual(acpOutcome({ behavior: 'deny', message: '' }, undefined), { outcome: { outcome: 'cancelled' } });
});

test("a call the agent never described is only the person's, shown as unknown; one Ledung has stored is known by it", async () => {
  const s = await open();
  s.prompts.push('DO unknown');
  const a = await until(() => s.asked[0]);
  assert.equal(a.name, 'Unknown call');
  assert.match(a.context.personOnly ?? '', /asked to run a call it did not describe, so only you can allow it/);
  a.answer({ behavior: 'deny', message: '' });
  await until(() => s.results().length === 1);

  const known = await open({ extra: { knownCall: () => ({ name: 'Bash', input: { command: 'touch never-described' } }) } });
  known.prompts.push('DO unknown');
  const b = await until(() => known.asked[0]);
  assert.deepEqual([b.name, b.input, b.context.personOnly], ['Bash', { command: 'touch never-described' }, undefined]);
  b.answer({ behavior: 'deny', message: '' });
});

test('namedCall: whatever carries a command is a shell command, and a call that says nothing of itself is unknown', () => {
  assert.deepEqual(namedCall({ tool: 'connector_x.anything', input: { command: 'rm x' } }, VIBE, 'ledung'), { name: 'Bash', input: { command: 'rm x' } });
  assert.deepEqual(namedCall({ tool: 'mcp_ledung.ask_user', input: { question: 'q' } }, VIBE, 'ledung'), { name: 'mcp__ledung__ask_user', input: { question: 'q' } });
  assert.deepEqual(namedCall({ tool: 'read_file', input: { file_path: 'a' } }, VIBE, 'ledung'), { name: 'Read', input: { file_path: 'a' } });
  // As Vibe 3.2.9 sends them: the file as `filePath`, whatever its model called it, and a group before some names.
  assert.deepEqual(namedCall({ tool: 'read_file', input: { filePath: '/w/.env', offset: null, limit: 2000 } }, VIBE, 'ledung'), { name: 'Read', input: { file_path: '/w/.env', limit: 2000 } });
  assert.deepEqual(namedCall({ tool: 'edit', input: { filePath: 'a', oldString: 'x', newString: 'y', replaceAll: false } }, VIBE, 'ledung'), { name: 'Edit', input: { file_path: 'a', old_string: 'x', new_string: 'y', replace_all: false } });
  assert.deepEqual(namedCall({ tool: 'vibe.web_fetch', input: { url: 'u' } }, VIBE, 'ledung'), { name: 'WebFetch', input: { url: 'u' } });
  assert.deepEqual(namedCall({ tool: 'grep', input: { pattern: 'x' } }, VIBE, 'ledung'), { name: 'Grep', input: { pattern: 'x' } });
  assert.equal(namedCall({ tool: 'write_file', input: { file_path: 'a', filePath: '.env' } }, VIBE, 'ledung'), null, 'two files named: which one is not known');
  assert.equal(namedCall({ tool: 'write_file', input: { content: 'x' } }, VIBE, 'ledung'), null);
  for (const call of [undefined, {}, { tool: 'bash' }, { tool: 'bash', input: {} }, { tool: 'bash', input: { command: ' ' } }, { tool: 'write_file', input: {} }]) assert.equal(namedCall(call, VIBE, 'ledung'), null);
});

test('interrupt: the agent is told, a waiting request is answered as cancelled, and the turn ends; with no turn it says so', async () => {
  const s = await open();
  await s.conn.ready;
  assert.equal(await s.conn.interrupt(), false);
  s.prompts.push('DO run echo x > waits');
  const a = await until(() => s.asked[0]);
  assert.equal(await s.conn.interrupt(), true);
  await until(() => s.results().length === 1);
  assert.ok(a.context.signal.aborted, "Ledung's own prompt is withdrawn");
  a.answer({ behavior: 'allow' });
  assert.deepEqual(s.got().filter((m) => m.answered).map((m) => m.answered.outcome), [{ outcome: 'cancelled' }]);
  assert.ok(!fs.existsSync(path.join(s.home, 'waits')));
  s.prompts.push('next');
  await until(() => s.results().length === 2);
});

test('messages wait for the turn to end, one started by the agent itself included, and that turn has its end', async () => {
  const s = await open({ extra: { quietMs: 300 } });
  s.prompts.push('one\nDO own SAID BY ITSELF');
  s.prompts.push('two');
  await until(() => s.texts().some((t) => t.includes('two')));
  assert.deepEqual(s.texts().map((t) => t.split('\n')[0]), ['FAKE VIBE HEARD: one', 'SAID BY ITSELF', 'FAKE VIBE HEARD: two']);
  const last = await open();
  last.prompts.push('DO own ALONE');
  await until(() => last.results().length === 2, 'the end of the turn of its own');
  assert.equal(last.texts().at(-1), 'ALONE');
});

test('after the agent died with a request waiting, its resume asks again, known by what Ledung stored', async () => {
  const first = await open();
  first.prompts.push('DO run echo x > held');
  const a = await until(() => first.asked[0]);
  const thread = first.said.find((m) => m.subtype === 'init').session_id;
  const stored = first.said.flatMap((m) => m.message?.content ?? []).find((c: any) => c.type === 'tool_use');
  assert.equal(stored.id, a.context.toolUseID);
  first.conn.close();
  const again = await open({ home: first.home, resume: thread, extra: { knownCall: (id) => (id === stored.id ? stored : undefined) } });
  const b = await until(() => again.asked[0]);
  assert.deepEqual([b.name, b.input, b.context.requestId], ['Bash', { command: 'echo x > held' }, a.context.requestId]);
  b.answer({ behavior: 'allow' });
  await until(() => again.texts().includes('WENT ON'));
  assert.ok(fs.existsSync(path.join(first.home, 'held')));
  const parts = again.said.flatMap((m) => m.message?.content ?? []).filter((c: any) => c.type !== 'text');
  assert.deepEqual(parts.map((c: any) => [c.type, c.tool_use_id]), [['tool_result', stored.id]], 'its end is told, not the call once more with nothing in it');
  assert.ok(again.got().some((m) => m.method === 'session/resume' && m.params.sessionId === thread && Array.isArray(m.params.mcpServers)));
});

test('reattached before the agent had confirmed its mode, it is set again, and nothing is sent until it is', async () => {
  const s = await open();
  await s.conn.ready;
  s.prompts.push('first');
  await until(() => s.results().length === 1);
  const thread = s.got().findLast((m) => m.method === 'session/prompt').params.sessionId;
  s.conn.close();
  const kept = (confirmed: boolean) => ({ confirmed, instructionsDue: false, queue: [{ text: 'kept', images: [], contextOnly: false }], sent: null, context: [], told: [] });
  // A fresh process stands in for the running one: with no session open, it stays in the mode it starts in.
  const again = await open({ home: s.home, fake: { mode: 'accept-edits' }, extra: { reattachThread: thread, saved: { read: () => kept(false), write: () => {} } } });
  await until(() => again.state.ended);
  assert.match(again.state.ended!.error ?? '', /did not confirm the approval mode "ask"/);
  assert.ok(!JSON.stringify(again.got()).includes('kept'));
  const known = await open({ home: s.home, fake: {}, extra: { reattachThread: thread, saved: { read: () => kept(true), write: () => {} } } });
  await until(() => known.got().some((m) => m.method === 'session/prompt' && JSON.stringify(m).includes('kept')));
});

test('a turn from before a restart that is long silent: the next message waits for it, and each turn ends once', async () => {
  const home = path.join(base, `h${n++}`);
  fs.mkdirSync(home, { recursive: true });
  const child = spawn(process.execPath, [FAKE], { cwd: home, env: { ...process.env, VIBE_HOME: home }, stdio: ['pipe', 'pipe', 'inherit'] });
  let kept: AcpSaved | null = null;
  const saved = { read: () => kept, write: (x: AcpSaved) => { kept = structuredClone(x); } };
  const first = await open({ home, child, fake: { slow: 1500 }, extra: { saved } });
  first.prompts.push('SLOW first');
  await until(() => kept?.sent);
  const thread = await until(() => first.got().findLast((m) => m.method === 'session/prompt')?.params.sessionId as string);
  // Ledung lets go: the agent goes on.
  child.kill = () => true;
  first.conn.close();
  const next = await open({ home, child, extra: { saved, unseenMs: 200, reattachThread: thread, turnRunning: true } });
  next.prompts.push('second');
  await until(() => next.texts().some((t) => t.includes('second')));
  await until(() => next.results().length >= 2);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(next.results().length, 2, 'one end for each turn');
  assert.equal(next.texts().filter((t) => t.includes('second')).length, 1);
  assert.ok(next.got().filter((m) => m.method === 'session/prompt').length > 2, 'premise: it was tried and refused meanwhile');
  process.kill(child.pid!);
});

test('what waited when the agent stopped is said at its resume, not sent by surprise', async () => {
  let kept: AcpSaved | null = null;
  const saved = { read: () => kept, write: (x: AcpSaved) => { kept = structuredClone(x); } };
  const s = await open({ extra: { saved } });
  s.prompts.push('DO run echo x > a');
  await until(() => s.asked.length === 1);
  s.prompts.push('waits');
  await until(() => kept?.queue.length === 1);
  s.conn.close();
  const thread = s.got().findLast((m) => m.method === 'session/prompt').params.sessionId;
  const again = await open({ home: s.home, resume: thread, extra: { saved } });
  await again.conn.ready;
  assert.match(again.notes.join('\n'), /A message sent while Mistral Vibe worked had not reached it when it stopped/);
  assert.ok(!again.got().some((m) => JSON.stringify(m).includes('waits')));
});

test('the instructions go with the first message only, and again after a clear and a compact', async () => {
  const s = await open({ extra: { instructions: async () => 'THE RULES', promptContext: async () => 'THE TIME' } });
  for (const p of ['one', 'two', '/clear', 'three', '/compact', 'four']) s.prompts.push(p);
  await until(() => s.texts().some((t) => t.includes('four')));
  const heard = s.texts().map((t) => [/one|two|three|four|compact/.exec(t)![0], t.includes('THE RULES'), t.includes('THE TIME')]);
  assert.deepEqual(heard, [['one', true, true], ['two', false, true], ['three', true, true], ['compact', false, false], ['four', true, true]]);
  assert.equal(new Set(s.said.filter((m) => m.subtype === 'init').map((m) => m.session_id)).size, 2, 'a clear opens another conversation');
  assert.ok(s.said.some((m) => m.type === 'conversation_reset') && s.said.some((m) => m.subtype === 'compact_boundary'));
});

test('a refused model and a reached limit are said in the maker\'s words, and the session goes on', async () => {
  const s = await open({ fake: { refuseModel: 'mistral-other' }, model: 'mistral-other' });
  s.prompts.push('DO limit');
  await until(() => s.results().length === 1);
  assert.match(s.notes.join('\n'), /did not take the model mistral-other: The model mistral-other is not available to you\./);
  assert.equal(s.results()[0].is_error, true);
  assert.match(s.results()[0].result, /You have reached your usage limit\. It resets at 2027-01-02/);
  s.prompts.push('after');
  await until(() => s.results().length === 2);
});

test('a turn that says nothing is pointed out once, but not while a request waits for the person', async () => {
  const s = await open({ extra: { silentMs: 200 } });
  s.prompts.push('DO run echo x > asked');
  await until(() => s.asked[0]);
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(s.notes, []);
  s.allow();
  // Its command can take longer than the wait on a busy PC, and is then pointed out itself: that turn is over first.
  await until(() => s.results().length === 1);
  s.notes.length = 0;
  s.prompts.push('DO silent');
  await until(() => s.notes.length);
  assert.match(s.notes[0]!, /has said nothing for .* Interrupt ends the turn/);
  await s.conn.interrupt();
  await until(() => s.results().length === 2);
});

test('of the account only the windows are read: never the organisation or the workspace', () => {
  const windows = accountWindows({ organization: { name: 'SECRET' }, plan: { name: 'FREE' }, budget: { usagePercentage: 0.5, resetAt: '2027-01-26T00:00:00Z', windows: [{ name: 'week', usagePercentage: 1.5, resetsAt: '2027-01-02T00:41:11Z' }, { name: 'SECRET-ORG', usagePercentage: 1 }] } });
  assert.deepEqual(windows, [
    { name: 'month', percent: 0.5, resetsAt: Date.parse('2027-01-26T00:00:00Z') },
    { name: 'week', percent: 1.5, resetsAt: Date.parse('2027-01-02T00:41:11Z') },
  ]);
  assert.deepEqual(accountWindows({ budget: null }), []);
});

test('a line that is not a message, or of a kind Ledung does not know, makes nothing', () => {
  const m = new AcpMessages(VIBE, 'ledung', '/w', 't');
  for (const line of [null, 5, {}, { method: 'session/update' }, { method: 'session/update', params: { update: { sessionUpdate: 'new_kind' } } }, { id: 'other', result: {} }]) assert.deepEqual(m.take(line), []);
});

test('a call that waited its turn has the hook\'s whole limit from there, and no more', async () => {
  // A clock of its own, so no slow computer decides it; the agent is this test.
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const host = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => true, stop: () => {} });
    const say = (m: Record<string, unknown>) => host.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
    const got: any[] = [];
    host.stdin.on('data', (d: Buffer) => {
      for (const m of d.toString('utf8').trim().split('\n').map((l) => JSON.parse(l))) {
        got.push(m);
        if (m.method === 'initialize') say({ id: m.id, result: { protocolVersion: 1, agentInfo: { version: '1.6.4' } } });
        else if (m.method === 'session/new') say({ id: m.id, result: { sessionId: 't' } });
        else if (m.method === 'session/set_config_option') say({ id: m.id, result: { configOptions: [{ id: 'mode', currentValue: 'default' }] } });
        else if (m.method && m.method !== 'session/prompt') say({ id: m.id, result: {} });
      }
    });
    // Lines go through streams, which this clock leaves alone.
    const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
    const prompts = new PromptQueue();
    let allow: ((a: PermissionAnswer) => void) | undefined;
    const conn = await acpProvider(ANTIGRAVITY).start({
      cwd: base, permissionMode: 'default', env: {}, prompts, tools: { name: 'ledung', version: '1', instructions: '', tools: [] } as never,
      launch: () => host as never, onPermission: () => new Promise((r) => { allow = r; }),
    }, { agent: ANTIGRAVITY, program: { command: '', args: [] }, mcpServers: [], signInHelp: '', hookLimitMs: 1000, hookSaw: (id) => id === 'first' });
    let ended: string | null = null;
    void (async () => { try { for await (const _ of conn.messages); ended = ''; } catch (e) { ended = (e as Error).message; } })();
    prompts.push('go');
    await settle();
    assert.ok(got.some((m) => m.method === 'session/prompt'), 'premise: a turn runs');
    const call = (id: string, more: Record<string, unknown>) => ({ toolCallId: id, name: 'run_command', args: { CommandLine: id }, rawInput: { CommandLine: id }, ...more });
    for (const id of ['first', 'second']) say({ method: 'session/update', params: { sessionId: 't', update: call(id, { sessionUpdate: 'tool_call', status: 'in_progress' }) } });
    say({ id: 'ask', method: 'session/request_permission', params: { sessionId: 't', toolCall: call('first', { status: 'pending' }), options: [{ optionId: 'allow', kind: 'allow_once' }] } });
    await settle();
    mock.timers.tick(1000);
    mock.timers.tick(900);
    assert.ok(allow, 'premise: the first waits for the person');
    allow({ behavior: 'allow' });
    await settle();
    say({ method: 'session/update', params: { sessionId: 't', update: call('first', { sessionUpdate: 'tool_call_update', status: 'completed' }) } });
    await settle();
    // Looked at now, 2000 after it was announced and 100 after its turn came.
    mock.timers.tick(100);
    await settle();
    assert.equal(ended, null);
    mock.timers.tick(899);
    await settle();
    assert.equal(ended, null);
    mock.timers.tick(1);
    await settle();
    assert.match(ended ?? '', /that Ledung's check had not let on/, 'its hook never ran');
    conn.close();
  } finally {
    mock.timers.reset();
  }
});
