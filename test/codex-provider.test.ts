// Codex as a session's agent (issue #579, card 2 of #56): what Codex's app-server says becomes Claude Code's message
// shapes, its approvals reach Ledung with the choices the request offers, Ledung's tools answer its calls, and its
// process gets the environment every session gets. The Codex lines here are the shapes the spike recorded
// (docs/steps/codex-spike.md Q1, Q2) and the loopback of this issue saw from Codex 0.175.0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { z } from 'zod';
import {
  approvalChoices, CODEX_SESSION_VERSIONS, patchInput, codexDecision, codexMessage, codexProvider, codexVersion, codexVersionProblem, type CodexConnection,
} from '../src/providers/codex.ts';
import { PromptQueue, type AgentStart, type PermissionContext } from '../src/providers/provider.ts';
import { tool, type LedungToolSet } from '../src/providers/tools.ts';
import { LocalRunner } from '../src/runners/local-runner.ts';
import type { LaunchInput } from '../src/runners/runner.ts';
import { approvalButtons, conversationId } from '../src/shared/protocol.ts';
import { sessionActions } from '../web/src/sidebarMenu.ts';
import { exactRule, ruleMatches } from '../src/sessions/grants.ts';
import { matchSensitive } from '../src/sessions/sensitive.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { WAIT_MS } from './limits.ts';

/** The spike's approval (Q1): accept, the execpolicy amendment and cancel; no decline, no acceptForSession. */
const SPIKE_DECISIONS = ['accept', { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['touch', 'q1-made-this.txt'] } }, 'cancel'];

test('an approval with no decline: no "this session", and Deny is still decline, so the turn goes on (#631; cancel ended it)', () => {
  const { decisions, choices } = approvalChoices(SPIKE_DECISIONS);
  assert.deepEqual(choices, { session: false, denyEndsTurn: false });
  assert.equal(codexDecision({ behavior: 'deny', message: 'no' }, decisions), 'decline');
  assert.equal(codexDecision({ behavior: 'allow' }, decisions), 'accept');
  // "This session" asked for anyway is Allow once: the amendment is a lasting prefix rule in Codex's own rules.
  assert.equal(codexDecision({ behavior: 'allow', updatedPermissions: [{ toolName: 'Bash', ruleContent: 'touch q1-made-this.txt' }] }, decisions), 'accept');
  // The card: no session button, and a Deny that doesn't stop the turn.
  assert.deepEqual(approvalButtons({ sensitive: null, choices }), { session: false, denyEndsTurn: false });
});

test('an approval that offers decline and acceptForSession gets both (and the card its three buttons)', () => {
  const { decisions, choices } = approvalChoices(['accept', 'acceptForSession', 'decline', 'cancel']);
  assert.deepEqual(choices, { session: true, denyEndsTurn: false });
  assert.equal(codexDecision({ behavior: 'deny', message: 'no' }, decisions), 'decline');
  assert.equal(codexDecision({ behavior: 'allow', updatedPermissions: [{ toolName: 'Bash', ruleContent: 'ls' }] }, decisions), 'acceptForSession');
  assert.equal(codexDecision({ behavior: 'allow' }, decisions), 'accept');
  assert.deepEqual(approvalButtons({ sensitive: null, choices }), { session: true, denyEndsTurn: false });
  // A request with no choices of its own (Claude Code's) keeps the usual three; a sensitive one never a session button.
  assert.deepEqual(approvalButtons({ sensitive: null }), { session: true, denyEndsTurn: false });
  assert.deepEqual(approvalButtons({ sensitive: '.env files' }), { session: false, denyEndsTurn: false });
  // No availableDecisions at all (a file change's request has none): Codex's four.
  assert.deepEqual(approvalChoices(undefined).choices, { session: true, denyEndsTurn: false });
});

test("Codex's lines become Claude Code's message shapes", () => {
  const server = 'ledung';
  // thread/start's answer: the session's init, its thread as the id.
  assert.deepEqual(
    codexMessage({ id: 'ledung-x-1', result: { thread: { id: 'th-1', cliVersion: '0.175.0', cwd: '/w' }, model: 'gpt-6-luna', cwd: '/w', approvalsReviewer: 'user' } }, server),
    { type: 'system', subtype: 'init', session_id: 'th-1', model: 'gpt-6-luna', cwd: '/w', provider: 'codex', codex_version: '0.175.0', approvals_reviewer: 'user' },
  );
  // thread/read's answer has a thread but no model: not an init.
  assert.equal(codexMessage({ id: 'ledung-x-2', result: { thread: { id: 'th-1' }, readState: null } }, server), null);
  // A command: its call when it starts, its output when it completes.
  const started = codexMessage({ method: 'item/started', params: { item: { type: 'commandExecution', id: 'exec-1', command: "/bin/zsh -lc 'ls'", cwd: '/w' } } }, server) as any;
  assert.deepEqual(started.message.content, [{ type: 'tool_use', id: 'exec-1', name: 'Bash', input: { command: "/bin/zsh -lc 'ls'", cwd: '/w' } }]);
  const done = codexMessage({ method: 'item/completed', params: { item: { type: 'commandExecution', id: 'exec-1', status: 'completed', exitCode: 0, aggregatedOutput: 'a.txt\n' } } }, server) as any;
  assert.deepEqual(done.message.content, [{ type: 'tool_result', tool_use_id: 'exec-1', content: 'a.txt\n', is_error: false }]);
  const declined = codexMessage({ method: 'item/completed', params: { item: { type: 'commandExecution', id: 'exec-2', status: 'declined', exitCode: null, aggregatedOutput: null } } }, server) as any;
  assert.equal(declined.message.content[0].is_error, true);
  // A call of a Ledung tool reads as Claude Code's call of it (the spike's Q2 item).
  const call = codexMessage({ method: 'item/started', params: { item: { type: 'dynamicToolCall', id: 'exec-3', namespace: null, tool: 'ask_user', arguments: { question: 'q' } } } }, server) as any;
  assert.equal(call.message.content[0].name, 'mcp__ledung__ask_user');
  // The model's words, a turn's end, a compact.
  const said = codexMessage({ method: 'item/completed', params: { item: { type: 'agentMessage', id: 'msg_1', text: 'PELICAN-4727' } } }, server) as any;
  assert.deepEqual(said.message.content, [{ type: 'text', text: 'PELICAN-4727' }]);
  const end = codexMessage({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 't1', status: 'completed', error: null, durationMs: 3209 } } }, server) as any;
  assert.equal(end.type, 'result');
  assert.equal(end.subtype, 'success');
  assert.equal(end.num_turns, 1);
  const failed = codexMessage({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 't2', status: 'failed', error: { message: 'usage limit' } } } }, server) as any;
  assert.equal(failed.is_error, true);
  assert.equal(failed.result, 'usage limit');
  assert.equal((codexMessage({ method: 'item/completed', params: { item: { type: 'contextCompaction', id: 'c1' } } }, server) as any).subtype, 'compact_boundary');
  // A request from Codex and a delta show nothing.
  assert.equal(codexMessage({ method: 'item/commandExecution/requestApproval', id: 0, params: {} }, server), null);
  assert.equal(codexMessage({ method: 'item/agentMessage/delta', params: { delta: 'x' } }, server), null);
});

test('a Codex patch is asked as one call whose every path meets the sensitive check', () => {
  const rules = { commandPatterns: [], pathPatterns: ['(^|/)\\.env$'], mcpTools: [] };
  const changes = [{ path: '/w/notes.txt', kind: { type: 'update' }, diff: '' }, { path: '/w/.env', kind: { type: 'add' }, diff: 'X=1\n' }];
  const started = codexMessage({ method: 'item/started', params: { item: { type: 'fileChange', id: 'p1', changes, status: 'inProgress' } } }, 'ledung') as any;
  const input = started.message.content[0].input;
  assert.deepEqual(input.file_paths, ['/w/notes.txt', '/w/.env']);
  // The second path is the sensitive one: only reading every path finds it; the first alone is not.
  assert.ok(matchSensitive('apply_patch', input, rules));
  assert.equal(matchSensitive('apply_patch', { file_paths: ['/w/notes.txt'] }, rules), null);
});

test('only the Codex versions Ledung was tested with run a session: 0.175.0 and 0.177.4 (research §4.6, issue #651)', () => {
  assert.equal(codexVersion('codex-cli 0.175.0\n'), '0.175.0');
  assert.equal(codexVersion('codex-cli 0.177.4\n'), '0.177.4');
  // The list Martin chose (decision V of #612): today's pin, and the version an install gets today (PR #648's PC had it).
  assert.deepEqual([...CODEX_SESSION_VERSIONS], ['0.175.0', '0.177.4']);
  assert.equal(codexVersionProblem('0.175.0'), null);
  assert.equal(codexVersionProblem('0.177.4'), null);
  // A version on no list, between them, after them, or unread: refused, naming every accepted one and the newest's install.
  for (const v of ['0.176.0', '0.177.5', '0.178.0', null]) {
    const problem = codexVersionProblem(v);
    assert.match(problem ?? '', /need Codex 0\.175\.0 or 0\.177\.4, the versions Ledung was tested with/, String(v));
    assert.match(problem ?? '', /Install the newest with `npm install -g @openai\/codex@0\.177\.4`/, String(v));
    assert.match(problem ?? '', v ? new RegExp(`this one is ${v.replace(/\./g, '\\.')}`) : /could not be read/);
  }
});

test('no install command in the source names a Codex version of its own: each reads the tested list (#651 class check)', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []);
  const install = /@openai\/codex@\d/;
  // Premise (positive branch): the probe finds a version written into an install command, and not one read from a
  // constant.
  assert.ok(install.test('npm install -g @openai/codex@0.175.0'));
  assert.ok(!install.test('npm install -g @openai/codex@${CODEX_NEWEST}'));
  const sources = [...files(path.join(root, 'src')), ...files(path.join(root, 'web', 'src'))];
  assert.ok(sources.some((f) => fs.readFileSync(f, 'utf8').includes('@openai/codex@${')), 'the probe reads the files that hold the install hints');
  const literal = sources.filter((f) => install.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f));
  assert.deepEqual(literal, [], 'a Codex version is named outside src/providers/codex-versions.ts');
});

/** A stand-in for the session host's connection: what Ledung writes, and Codex's side to write lines from. */
function fakeHost(): { host: any; sent: any[]; nextSent: (pred: (m: any) => boolean) => Promise<any>; codexSays: (m: unknown) => void } {
  const host = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => true, stopped: 0, stop: () => { host.stopped++; } });
  const sent: any[] = [];
  const waiters: (() => void)[] = [];
  readline.createInterface({ input: host.stdin }).on('line', (l) => {
    sent.push(JSON.parse(l));
    waiters.splice(0).forEach((w) => w());
  });
  const nextSent = async (pred: (m: any) => boolean) => {
    const end = Date.now() + WAIT_MS;
    for (;;) {
      const hit = sent.find(pred);
      if (hit) return hit;
      if (Date.now() > end) throw new Error(`not sent; got ${JSON.stringify(sent)}`);
      await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 50); });
    }
  };
  return { host, sent, nextSent, codexSays: (m) => host.stdout.write(`${JSON.stringify(m)}\n`) };
}

function toolSet(calls: unknown[]): LedungToolSet {
  return {
    name: 'ledung', instructions: 'Ledung instructions.',
    tools: [tool('spike_word', 'Returns the word of the day.', { hint: z.string().optional() }, async (a) => {
      calls.push(a);
      return { content: [{ type: 'text', text: 'PELICAN-4727' }] };
    }) as never],
  };
}

test('a Codex session: started under Ledung\'s permission profile with Ledung tools, prompts as turns, approvals and tool calls answered', async () => {
  const { host, sent, nextSent, codexSays } = fakeHost();
  const prompts = new PromptQueue();
  const asked: { toolName: string; input: Record<string, unknown>; context: PermissionContext }[] = [];
  let allow: ((a: { behavior: 'deny'; message: string }) => void) | null = null;
  const calls: unknown[] = [];
  let launched: LaunchInput | null = null;
  const start: AgentStart = {
    cwd: '/w', model: 'gpt-6-luna', permissionMode: 'default', env: { PATH: '/bin' }, prompts, tools: toolSet(calls),
    launch: (o) => { launched = o; return host; },
    onPermission: (toolName, input, context) => {
      asked.push({ toolName, input, context });
      return new Promise((r) => { allow = r; });
    },
  };
  // Changed by issue #634: on Windows a plain approval (no folder grant) is refused before the gate; these approvals
  // test the gate, not the system, so the session runs as on macOS on every system (test/codex-folder-grant.test.ts).
  const conn: CodexConnection = await codexProvider.start(start, { program: '/opt/codex', home: '/h', denied: ['/ledung-data'], platform: 'darwin' });
  assert.deepEqual(launched!.args, ['app-server']);
  assert.equal(launched!.env.CODEX_HOME, '/h');

  const init = await nextSent((m) => m.method === 'initialize');
  assert.equal(init.params.capabilities.experimentalApi, true, 'dynamic tools need it (spike Q2)');
  codexSays({ id: init.id, result: {} });
  const thread = await nextSent((m) => m.method === 'thread/start');
  assert.ok(sent.some((m) => m.method === 'initialized' && m.id === undefined), 'initialized follows initialize');
  assert.equal(thread.params.approvalPolicy, 'on-request');
  assert.equal(thread.params.approvalsReviewer, 'user', 'every approval to Ledung, not Codex\'s own reviewer (#603)');
  // Ledung's profile in config, selected by default_permissions; never `sandbox` nor `permissions` (#581, spike Q3).
  assert.equal(thread.params.sandbox, undefined);
  assert.equal(thread.params.permissions, undefined);
  assert.equal(thread.params.config.default_permissions, 'ledung_session');
  // The whole disk is `/`, on Windows Codex's `:root`, which it takes there (#626).
  assert.deepEqual(thread.params.config.permissions.ledung_session.filesystem, { [process.platform === 'win32' ? ':root' : '/']: 'read', '/ledung-data': 'deny' });
  assert.equal(thread.params.config.windows, undefined, 'no Windows sandbox mode: asking for one can open a UAC prompt (#626)');
  // Every command may use the network, as in a Claude session (#641): the profile the thread runs under says so.
  assert.deepEqual(thread.params.config.permissions.ledung_session.network, { enabled: true });
  assert.equal(thread.params.developerInstructions, 'Ledung instructions.');
  assert.deepEqual(thread.params.dynamicTools.map((t: any) => t.name), ['spike_word']);
  assert.equal(thread.params.dynamicTools[0].inputSchema.type, 'object');
  codexSays({ id: thread.id, result: { thread: { id: 'th-1', cwd: '/w' }, model: 'gpt-6-luna', cwd: '/w', approvalsReviewer: 'user' } });

  // The person's message: a turn on the thread, with the model.
  prompts.push('Run touch made.txt');
  const turn = await nextSent((m) => m.method === 'turn/start');
  assert.equal(turn.params.threadId, 'th-1');
  assert.deepEqual(turn.params.input, [{ type: 'text', text: 'Run touch made.txt', text_elements: [] }]);
  assert.equal(turn.params.model, 'gpt-6-luna');

  // The spike's approval (Q1): asked of Ledung as a Bash call with the request's own choices.
  const approval = { method: 'item/commandExecution/requestApproval', id: 0, params: { itemId: 'exec-1', threadId: 'th-1', turnId: 't1', command: "/bin/zsh -lc 'touch made.txt'", cwd: '/w', reason: 'May I?', availableDecisions: SPIKE_DECISIONS } };
  codexSays(approval);
  await waitFor(() => asked.length === 1);
  assert.equal(asked[0]!.toolName, 'Bash');
  assert.equal(asked[0]!.input.command, "/bin/zsh -lc 'touch made.txt'");
  assert.deepEqual(asked[0]!.context.choices, { session: false, denyEndsTurn: false });
  assert.equal(asked[0]!.context.toolUseID, 'exec-1');
  assert.equal(asked[0]!.context.decisionReason, 'May I?');
  // The host re-sends a waiting request after a restart: the one already being asked is not asked twice.
  codexSays(approval);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(asked.length, 1);
  allow!({ behavior: 'deny', message: 'no' });
  const answer = await nextSent((m) => m.id === 0 && m.result);
  assert.deepEqual(answer.result, { decision: 'decline' }, 'decline though only cancel was offered: the turn goes on (#631)');

  // A call of a Ledung tool (the spike's Q2): the tool runs and its text goes back; an unknown one fails.
  codexSays({ method: 'item/tool/call', id: 1, params: { threadId: 'th-1', turnId: 't1', callId: 'c1', namespace: null, tool: 'spike_word', arguments: {} } });
  const result = await nextSent((m) => m.id === 1);
  assert.deepEqual(result.result, { contentItems: [{ type: 'inputText', text: 'PELICAN-4727' }], success: true });
  assert.equal(calls.length, 1);
  codexSays({ method: 'item/tool/call', id: 2, params: { threadId: 'th-1', turnId: 't1', callId: 'c2', namespace: null, tool: 'start_session', arguments: {} } });
  const refused = await nextSent((m) => m.id === 2);
  assert.equal(refused.result.success, false, 'a tool the session was not given');
  assert.match(refused.result.contentItems[0].text, /no Ledung tool start_session/);
  assert.equal(calls.length, 1);
  // Something Ledung does not take is answered, so Codex isn't left waiting.
  codexSays({ method: 'item/permissions/requestApproval', id: 3, params: {} });
  assert.equal((await nextSent((m) => m.id === 3)).error.code, -32601);

  // The session reads Codex's words as Claude Code's.
  codexSays({ method: 'turn/started', params: { threadId: 'th-1', turn: { id: 't1' } } });
  codexSays({ method: 'item/completed', params: { item: { type: 'agentMessage', id: 'm1', text: 'done' } } });
  codexSays({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 't1', status: 'completed', error: null } } });
  host.stdout.end();
  const seen: any[] = [];
  for await (const m of conn.messages) seen.push(m);
  assert.deepEqual(seen.map((m) => m.type), ['system', 'assistant', 'result']);
});

test('a reattached Codex session starts nothing: no initialize, no thread, and interrupt asks for the running turn', async () => {
  const { host, sent, nextSent, codexSays } = fakeHost();
  const start: AgentStart = {
    cwd: '/w', permissionMode: 'default', env: {}, prompts: new PromptQueue(), tools: toolSet([]),
    launch: () => host, onPermission: async () => ({ behavior: 'allow' }),
  };
  const conn = await codexProvider.start(start, { program: '', reattachThread: 'th-9' });
  const interrupted = conn.interrupt();
  const read = await nextSent((m) => m.method === 'thread/read');
  assert.equal(read.params.threadId, 'th-9');
  codexSays({ id: read.id, result: { thread: { id: 'th-9', turns: [{ id: 't-old', status: 'completed' }, { id: 't-now', status: 'inProgress' }] } } });
  const stop = await nextSent((m) => m.method === 'turn/interrupt');
  assert.deepEqual(stop.params, { threadId: 'th-9', turnId: 't-now' });
  codexSays({ id: stop.id, result: {} });
  await interrupted;
  assert.ok(!sent.some((m) => m.method === 'initialize' || m.method === 'thread/start' || m.method === 'thread/resume'));
  conn.close();
});

test('a file change: asked with its paths and no "this session"; one whose files cannot be found is declined, not asked (self-check findings 1, 2)', async () => {
  const { host, nextSent, codexSays } = fakeHost();
  const asked: { toolName: string; input: Record<string, unknown>; context: PermissionContext }[] = [];
  const start: AgentStart = {
    cwd: '/w', permissionMode: 'default', env: {}, prompts: new PromptQueue(), tools: toolSet([]),
    launch: () => host, onPermission: async (toolName, input, context) => { asked.push({ toolName, input, context }); return { behavior: 'allow' }; },
  };
  // What Ledung asked before the restart, by request id (the store's pending permission).
  const stored: Record<string, Record<string, unknown>> = { 'codex:fc-4': { file_paths: ['/w/.env'], changes: [{ path: '/w/.env', kind: { type: 'add' }, diff: 'X=1' }] } };
  const conn = await codexProvider.start(start, { program: '', reattachThread: 'th-9', askedInput: (id) => stored[id] });
  codexSays({ method: 'item/started', params: { item: { type: 'fileChange', id: 'fc-1', changes: [{ path: '/w/a.txt', kind: { type: 'add' }, diff: 'x' }] } } });
  codexSays({ method: 'item/fileChange/requestApproval', id: 5, params: { itemId: 'fc-1', threadId: 'th-9', turnId: 't1' } });
  assert.deepEqual((await nextSent((m) => m.id === 5 && m.result)).result, { decision: 'accept' });
  assert.equal(asked[0]!.toolName, 'apply_patch');
  assert.deepEqual(asked[0]!.input.file_paths, ['/w/a.txt']);
  assert.deepEqual(asked[0]!.context.choices, { session: false, denyEndsTurn: false });
  // Re-sent after a restart, and the thread doesn't have the item (yet): with no paths the sensitive check is blind.
  codexSays({ method: 'item/fileChange/requestApproval', id: 6, params: { itemId: 'fc-2', threadId: 'th-9', turnId: 't1' } });
  const read = await nextSent((m) => m.method === 'thread/read');
  codexSays({ id: read.id, result: { thread: { id: 'th-9', turns: [{ id: 't1', items: [] }] } } });
  assert.deepEqual((await nextSent((m) => m.id === 6 && m.result)).result, { decision: 'decline' });
  assert.equal(asked.length, 1, 'not asked');
  // Re-sent after a restart while its card waits (the loopback's case): asked again with the files Ledung asked
  // before, so the sensitive check sees the .env again.
  codexSays({ method: 'item/fileChange/requestApproval', id: 9, params: { itemId: 'fc-4', threadId: 'th-9', turnId: 't1' } });
  assert.deepEqual((await nextSent((m) => m.id === 9 && m.result)).result, { decision: 'accept' });
  assert.deepEqual(asked[1]!.input.file_paths, ['/w/.env']);
  conn.close();
});

test("a grant covers a Codex patch only when it covers every file; Ledung's exact rule names the one file (self-check finding 1)", () => {
  const one = { file_paths: ['/w/a.txt'], changes: [] };
  const two = { file_paths: ['/w/a.txt', '/w/.env'], changes: [] };
  const rule = exactRule('apply_patch', one);
  assert.deepEqual(rule, { toolName: 'apply_patch', ruleContent: '/w/a.txt' });
  assert.equal(ruleMatches(rule, 'apply_patch', one), true);
  assert.equal(ruleMatches(rule, 'apply_patch', two), false);
  assert.equal(ruleMatches(rule, 'apply_patch', { file_paths: ['/w/b.txt'], changes: [] }), false);
  assert.equal(ruleMatches({ toolName: 'apply_patch', ruleContent: '/w/*' }, 'apply_patch', { file_paths: [], changes: [] }), false);
});

test('an effort Codex lacks is not sent: a turn/start Codex refuses would end the session (self-check finding 3)', async () => {
  const { host, nextSent, codexSays } = fakeHost();
  const prompts = new PromptQueue();
  const start: AgentStart = {
    cwd: '/w', permissionMode: 'default', env: {}, prompts, tools: toolSet([]),
    launch: () => host, onPermission: async () => ({ behavior: 'allow' }),
  };
  const conn = await codexProvider.start(start, { program: '', reattachThread: 'th-9' });
  await conn.setEffort('max');
  prompts.push('one');
  const first = await nextSent((m) => m.method === 'turn/start');
  assert.equal(first.params.effort, undefined);
  codexSays({ id: first.id, result: { turn: { id: 't1' } } });
  await conn.setEffort('high');
  prompts.push('two');
  const second = await nextSent((m) => m.method === 'turn/start' && m.id !== first.id);
  assert.equal(second.params.effort, 'high');
  conn.close();
});

test('a network approval (no command) is not asked as an empty Bash call; a rename names its destination too (self-check round 2)', async () => {
  const { host, nextSent, codexSays } = fakeHost();
  const asked: { toolName: string; input: Record<string, unknown> }[] = [];
  const start: AgentStart = {
    cwd: '/w', permissionMode: 'default', env: {}, prompts: new PromptQueue(), tools: toolSet([]),
    launch: () => host, onPermission: async (toolName, input) => { asked.push({ toolName, input }); return { behavior: 'allow' }; },
  };
  const conn = await codexProvider.start(start, { program: '', reattachThread: 'th-9' });
  codexSays({ method: 'item/commandExecution/requestApproval', id: 7, params: { itemId: 'n1', threadId: 'th-9', turnId: 't1', command: null, cwd: null, networkApprovalContext: { host: 'example.com' }, availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'] } });
  assert.deepEqual((await nextSent((m) => m.id === 7 && m.result)).result, { decision: 'decline' });
  assert.equal(asked.length, 0, 'not asked');
  // Input for a running terminal: its command is the terminal's, not what is written, so it is not asked as that.
  codexSays({ method: 'item/commandExecution/requestApproval', id: 10, params: { itemId: 's1', threadId: 'th-9', turnId: 't1', kind: 'writeStdin', command: 'python3', cwd: '/w', availableDecisions: ['accept', 'decline', 'cancel'] } });
  assert.deepEqual((await nextSent((m) => m.id === 10 && m.result)).result, { decision: 'decline' });
  assert.equal(asked.length, 0, 'not asked');
  // A rename to .env: the destination meets the sensitive check; the latest patchUpdated is what is asked.
  codexSays({ method: 'item/started', params: { item: { type: 'fileChange', id: 'fc-3', changes: [{ path: '/w/notes.txt', kind: { type: 'update', move_path: null }, diff: '' }] } } });
  codexSays({ method: 'item/fileChange/patchUpdated', params: { threadId: 'th-9', turnId: 't1', itemId: 'fc-3', changes: [{ path: '/w/notes.txt', kind: { type: 'update', move_path: '/w/.env' }, diff: '' }] } });
  codexSays({ method: 'item/fileChange/requestApproval', id: 8, params: { itemId: 'fc-3', threadId: 'th-9', turnId: 't1' } });
  await nextSent((m) => m.id === 8 && m.result);
  assert.deepEqual(asked[0]!.input.file_paths, ['/w/notes.txt', '/w/.env']);
  assert.ok(matchSensitive('apply_patch', asked[0]!.input, { commandPatterns: [], pathPatterns: ['(^|/)\.env$'], mcpTools: [] }), 'the rename to .env is sensitive');
  assert.deepEqual(patchInput([{ path: '/w/a', kind: { type: 'add' } }]).file_paths, ['/w/a']);
  conn.close();
});

// Changed by issue #580 ("a Codex session shows ... its own model and effort lists"): the menu is back, with Codex's
// models (test/codex-usage.test.ts); until #580 it was left out, Claude Code's names being all it had (self-check round 2).
test("a Codex session's row offers the Model menu, with Codex's own lists (#580)", () => {
  const row = { role: 'session', status: 'idle', paused: false, claudeSessionId: null, threadId: 'th-1', archivedAt: null, compacting: null, clearDue: null } as const;
  assert.ok(sessionActions({ ...row, provider: 'claude', claudeSessionId: 'c-1' } as never, false).includes('model'));
  assert.ok(sessionActions({ ...row, provider: 'codex' } as never, false).includes('model'));
});

test('a resumed Codex session resumes its thread; a clear starts a new one for the same session', async () => {
  const { host, nextSent, codexSays } = fakeHost();
  const prompts = new PromptQueue();
  const start: AgentStart = {
    cwd: '/w', permissionMode: 'default', env: {}, resume: 'th-old', prompts, tools: toolSet([]),
    launch: () => host, onPermission: async () => ({ behavior: 'allow' }),
  };
  const conn = await codexProvider.start(start, { program: '/opt/codex', denied: ['/ledung-data'] });
  const init = await nextSent((m) => m.method === 'initialize');
  codexSays({ id: init.id, result: {} });
  const resume = await nextSent((m) => m.method === 'thread/resume');
  assert.equal(resume.params.threadId, 'th-old');
  // A resumed thread gets the profile again (#581): thread/resume takes config as thread/start does.
  assert.equal(resume.params.sandbox, undefined);
  assert.equal(resume.params.config.permissions.ledung_session.filesystem['/ledung-data'], 'deny');
  assert.deepEqual(resume.params.config.permissions.ledung_session.network, { enabled: true }, 'a resumed thread has the network too (#641)');
  assert.equal(resume.params.approvalsReviewer, 'user', 'a resumed thread too (#603)');
  codexSays({ id: resume.id, result: { thread: { id: 'th-old' }, model: 'm', approvalsReviewer: 'user' } });
  prompts.push('/clear');
  const fresh = await nextSent((m) => m.method === 'thread/start');
  assert.ok(fresh.params.dynamicTools, 'the new thread has the tools');
  assert.equal(fresh.params.config.permissions.ledung_session.filesystem['/ledung-data'], 'deny', 'and the profile (#581)');
  assert.equal(fresh.params.approvalsReviewer, 'user', "and the person as its reviewer (#603)");
  codexSays({ id: fresh.id, result: { thread: { id: 'th-new' }, model: 'm', approvalsReviewer: 'user' } });
  const seen: any[] = [];
  for await (const m of conn.messages) {
    seen.push(m);
    if (m && (m as any).type === 'result') break;
  }
  assert.deepEqual(seen.map((m) => m.type), ['system', 'system', 'conversation_reset', 'result']);
  assert.equal(seen[1].session_id, 'th-new');
  assert.equal(seen.at(-1).num_turns, 0, 'a clear is no turn of the session');
  conn.close();
});

test('Codex gets no LEDUNG_* setting: its launch goes through the runner like every session (CLAUDE.md)', async () => {
  const { host } = fakeHost();
  let launched: LaunchInput | null = null;
  const start: AgentStart = {
    cwd: '/w', permissionMode: 'default', env: { LEDUNG_CONFIG: '/real/config.json', LEDUNG_DATA_DIR: '/real/data', PATH: '/bin' }, prompts: new PromptQueue(), tools: toolSet([]),
    launch: (o) => { launched = o; return host; }, onPermission: async () => ({ behavior: 'allow' }),
  };
  const conn = await codexProvider.start(start, { program: '/opt/codex', home: '/codex-home' });
  conn.close();
  // What the provider hands on still has them; the runner's launch spec, which the host starts Codex with, has none.
  assert.equal(launched!.env.LEDUNG_CONFIG, '/real/config.json');
  const spec = new LocalRunner({ name: 'p', runner: 'local', path: '/w' } as never).launchSpec(launched!);
  assert.equal(spec.command, '/opt/codex');
  assert.deepEqual(spec.args, ['app-server']);
  assert.ok(!Object.keys(spec.env).some((k) => k.startsWith('LEDUNG_')), Object.keys(spec.env).join(','));
  assert.equal(spec.env.CODEX_HOME, '/codex-home');
  assert.equal(spec.env.PATH, '/bin');
});

test('the store: a session runs Claude Code unless made a Codex one, and keeps its thread; a request keeps its choices', () => {
  const store = new Store(openDatabase(':memory:'));
  const base = { project: 'p', runner: 'local' as const, title: 't', parentId: null, permissionMode: 'default' as const };
  assert.equal(store.createSession({ id: 'claude-1', ...base }).provider, 'claude');
  const codex = store.createSession({ id: 'codex-1', ...base, provider: 'codex' });
  assert.equal(codex.provider, 'codex');
  assert.equal(codex.threadId, null);
  store.updateSession('codex-1', { threadId: 'th-1' });
  assert.equal(store.getSession('codex-1')!.threadId, 'th-1');
  assert.equal(store.getSession('codex-1')!.claudeSessionId, null);
  const p = store.createPermission({ id: 'p1', sessionId: 'codex-1', toolName: 'Bash', input: { command: 'ls' }, title: null, reason: null, choices: { session: false, denyEndsTurn: true } });
  assert.deepEqual(p.choices, { session: false, denyEndsTurn: true });
  assert.equal(store.createPermission({ id: 'p2', sessionId: 'claude-1', toolName: 'Bash', input: {}, title: null, reason: null }).choices, undefined);
});

test("whether a session has started or can resume reads the agent's own id (conversationId), never Claude Code's alone (#579)", () => {
  // Class check: a new `.claudeSessionId` read would treat a Codex session, whose id is its thread, as never started.
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = (dir: string): string[] => fs.readdirSync(path.join(root, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? (e.name === 'dist' || e.name === 'node_modules' ? [] : files(path.join(dir, e.name))) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));
  const reads = [...files('src'), ...files(path.join('web', 'src'))]
    .flatMap((f) => fs.readFileSync(path.join(root, f), 'utf8').split('\n').map((line, i) => ({ f: f.split(path.sep).join('/'), i: i + 1, line })))
    .filter((l) => /\.claudeSessionId\b/.test(l.line));
  // The probe finds the one read there is, in conversationId itself; any other is a new one.
  assert.deepEqual(reads.map((r) => r.f), ['src/shared/protocol.ts'], reads.map((r) => `${r.f}:${r.i}: ${r.line.trim()}`).join('\n'));
  assert.equal(conversationId({ provider: 'codex', threadId: 'th-1', claudeSessionId: null }), 'th-1');
  assert.equal(conversationId({ provider: 'claude', threadId: null, claudeSessionId: 'cs-1' }), 'cs-1');
  assert.equal(conversationId({ claudeSessionId: 'cs-1' }), 'cs-1', "a session from before #579 is Claude Code's");
});

test('a clear after a reattach opens its thread with the deny list; with no list no thread opens at all (#581, self-check finding 1)', async () => {
  const reattached = async (denied: string[] | undefined) => {
    const { host, sent, nextSent, codexSays } = fakeHost();
    const prompts = new PromptQueue();
    const start: AgentStart = { cwd: '/w', permissionMode: 'default', env: {}, prompts, tools: toolSet([]), launch: () => host, onPermission: async () => ({ behavior: 'allow' }) };
    const conn = await codexProvider.start(start, { program: '', reattachThread: 'th-9', ...(denied ? { denied } : {}) });
    prompts.push('/clear');
    return { conn, sent, nextSent, codexSays };
  };
  // Given the list: the clear's new thread carries it.
  const ok = await reattached(['/ledung-data']);
  const fresh = await ok.nextSent((m) => m.method === 'thread/start');
  assert.equal(fresh.params.config.permissions.ledung_session.filesystem['/ledung-data'], 'deny');
  assert.equal(fresh.params.sandbox, undefined);
  ok.conn.close();
  // Without one: the clear ends the session with the reason, and no thread/start is ever sent.
  const none = await reattached(undefined);
  const seen: unknown[] = [];
  await assert.rejects((async () => { for await (const m of none.conn.messages) seen.push(m); })(), /no deny list for this Codex thread/);
  assert.ok(!none.sent.some((m) => m.method === 'thread/start'));
  // A fresh start without a list is refused the same way, before any thread.
  const { host, sent, nextSent, codexSays } = fakeHost();
  const conn = await codexProvider.start({ cwd: '/w', permissionMode: 'default', env: {}, prompts: new PromptQueue(), tools: toolSet([]), launch: () => host, onPermission: async () => ({ behavior: 'allow' }) }, { program: '' });
  const init = await nextSent((m) => m.method === 'initialize');
  codexSays({ id: init.id, result: {} });
  await assert.rejects((async () => { for await (const _ of conn.messages) { /* nothing shown */ } })(), /Codex did not start: Ledung has no deny list/);
  assert.ok(!sent.some((m) => m.method === 'thread/start' || m.method === 'thread/resume'));
});

test("a thread whose answer names Codex's own reviewer ends the session before a turn: on start, resume and clear (#603)", async () => {
  // How the thread is opened, and what Codex answers. The start and resume are refused at once; the clear after a
  // thread that was the person's.
  const run = async (o: { resume?: string; clear?: boolean; answer: Record<string, unknown> }) => {
    const { host, sent, nextSent, codexSays } = fakeHost();
    const prompts = new PromptQueue();
    const start: AgentStart = {
      cwd: '/w', permissionMode: 'default', env: {}, prompts, tools: toolSet([]), ...(o.resume ? { resume: o.resume } : {}),
      launch: () => host, onPermission: async () => ({ behavior: 'allow' }),
    };
    const conn = await codexProvider.start(start, { program: '', denied: ['/ledung-data'] });
    const init = await nextSent((m) => m.method === 'initialize');
    codexSays({ id: init.id, result: {} });
    const opened = await nextSent((m) => m.method === (o.resume ? 'thread/resume' : 'thread/start'));
    const ok = { thread: { id: 'th-1' }, model: 'm', approvalsReviewer: 'user' };
    codexSays({ id: opened.id, result: o.clear ? ok : { thread: { id: 'th-1' }, model: 'm', ...o.answer } });
    if (o.clear) {
      prompts.push('/clear');
      const fresh = await nextSent((m) => m.method === 'thread/start' && m.id !== opened.id);
      codexSays({ id: fresh.id, result: { thread: { id: 'th-2' }, model: 'm', ...o.answer } });
    }
    // A prompt waiting for the turn: it never becomes one.
    prompts.push('Run touch made.txt');
    const seen: any[] = [];
    let error: Error | null = null;
    try {
      for await (const m of conn.messages) seen.push(m);
    } catch (e) {
      error = e as Error;
    }
    return { error, sent, seen, stopped: host.stopped };
  };
  for (const o of [
    { answer: { approvalsReviewer: 'auto_review' } },
    { resume: 'th-old', answer: { approvalsReviewer: 'guardian_subagent' } },
    { clear: true, answer: { approvalsReviewer: 'auto_review' } },
    // No reviewer named at all is not the person either: refused the same way.
    { answer: {} },
  ]) {
    const r = await run(o);
    assert.match(r.error?.message ?? '', /Codex would review its own approvals, so Ledung did not start this session/, JSON.stringify(o));
    assert.ok(!r.sent.some((m) => m.method === 'turn/start'), `no turn is sent: ${JSON.stringify(o)}`);
    assert.equal(r.stopped, 1, `its Codex is stopped: ${JSON.stringify(o)}`);
  }
  // The positive branch: the same start answered with the person as reviewer runs the prompt as a turn.
  const { host, sent, nextSent, codexSays } = fakeHost();
  const prompts = new PromptQueue();
  const conn = await codexProvider.start({ cwd: '/w', permissionMode: 'default', env: {}, prompts, tools: toolSet([]), launch: () => host, onPermission: async () => ({ behavior: 'allow' }) }, { program: '', denied: ['/ledung-data'] });
  const init = await nextSent((m) => m.method === 'initialize');
  codexSays({ id: init.id, result: {} });
  const opened = await nextSent((m) => m.method === 'thread/start');
  codexSays({ id: opened.id, result: { thread: { id: 'th-1' }, model: 'm', approvalsReviewer: 'user' } });
  prompts.push('Run touch made.txt');
  await nextSent((m) => m.method === 'turn/start');
  assert.equal(host.stopped, 0);
  assert.ok(sent.some((m) => m.method === 'turn/start'));
  conn.close();
});

test('every turn names the person as reviewer, so a thread reattached from before #603 is the person\'s from its next turn (#603, self-check finding 1)', async () => {
  const { host, nextSent, codexSays } = fakeHost();
  const prompts = new PromptQueue();
  const conn = await codexProvider.start({ cwd: '/w', permissionMode: 'default', env: {}, prompts, tools: toolSet([]), launch: () => host, onPermission: async () => ({ behavior: 'allow' }) }, { program: '', reattachThread: 'th-9', denied: ['/ledung-data'] });
  prompts.push('one');
  const first = await nextSent((m) => m.method === 'turn/start');
  assert.equal(first.params.threadId, 'th-9');
  assert.equal(first.params.approvalsReviewer, 'user');
  codexSays({ id: first.id, result: { turn: { id: 't1' } } });
  prompts.push('two');
  const second = await nextSent((m) => m.method === 'turn/start' && m.id !== first.id);
  assert.equal(second.params.approvalsReviewer, 'user');
  conn.close();
});

async function waitFor(cond: () => boolean): Promise<void> {
  const end = Date.now() + WAIT_MS;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}
