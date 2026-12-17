// Ask about this (issue #575, docs/steps/side-chat.md): the fork's asker and fork point, its read-only rule, and a side
// chat's life with a stand-in Claude Code: one fork per question, a second send refused while busy, Use as answer's
// hidden turn (issue #713), the end on answer, and no session made.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import type { ServerEvent } from '../src/shared/protocol.ts';
import { answerPrompt, answerSchema, askingQuestion, firstPrompt, parseAnswer, STRUCTURED_OUTPUT_TOOL, followUpPrompt, forkPoint, SideChatError, sideChatHostId, sideChatReminder, sideChatRunId, sideChatSystem, sideChatToolProblem, SideChats, toolLine, type SideChatLaunch } from '../src/sessions/side-chat.ts';
import type { Runner } from '../src/runners/runner.ts';
import { DockerRunner } from '../src/runners/docker-runner.ts';
import { containerStopScript } from '../src/host/stop.ts';
import { sideChatRunner } from '../src/sessions/manager.ts';
import { Secrets } from '../src/secrets/secrets.ts';
import { requestModel, type RequestModel } from '../src/shared/requests.ts';

const FOLDER = path.resolve('/work/proj');

function setup() {
  const store = new Store(openDatabase(':memory:'));
  store.createSession({ id: 'worker', project: 'p', runner: 'local', title: 'Build', parentId: null, permissionMode: 'default' });
  store.createSession({ id: 'boss', project: 'p', runner: 'local', title: 'Manager', parentId: null, permissionMode: 'default', role: 'manager' });
  store.updateSession('worker', { claudeSessionId: 'conv-now' });
  // The worker asked #1 of its manager; the manager passed it on as #2.
  const q1 = store.createQuestion({ sessionId: 'worker', question: 'Which file?', options: null, addressedTo: 'boss' });
  store.addMessage('worker', 'sdk', { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'call-1', name: 'mcp__ledung__ask_user', input: {} }] }, session_id: 'conv-asked', uuid: 'a-1' });
  store.addMessage('worker', 'question', { questionId: q1.id });
  store.addMessage('worker', 'sdk', { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'asked' }] }, session_id: 'conv-asked', uuid: 'result-1' });
  const q2 = store.createQuestion({ sessionId: 'boss', question: 'The worker asks which file.', options: null, addressedTo: 'user', aboutQuestion: q1.id });
  return { store, q1, q2 };
}

/** A stand-in for the SDK's query: records its options, plays `script` and ends with a result. */
function standIn(calls: Options[], script: (o: Options) => Promise<unknown[]>, hold?: Promise<void>) {
  return ((args: { options: Options }) => {
    calls.push(args.options);
    let closed = false;
    async function* run() {
      yield { type: 'system', subtype: 'init', session_id: args.options.forkSession ? 'fork-1' : args.options.resume };
      if (hold) await hold;
      if (closed) return;
      for (const m of await script(args.options)) yield m;
      yield { type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'ok' };
    }
    const it = run();
    return Object.assign(it, { close: () => { closed = true; } });
  }) as never;
}

const runner = { kind: 'local', cwd: FOLDER, launchSpec: () => { throw new Error('no host in a test'); } } as unknown as Runner;
const launch = (): SideChatLaunch => ({ runner, env: {}, facts: { sessionId: 'worker', project: 'p', role: 'session', team: 'boss', branch: null }, contextTokens: 1200, model: 'haiku' });

function chats(store: Store, query: unknown, events: ServerEvent[] = [], blank = (s: string) => s) {
  return new SideChats({
    store, publish: (e) => events.push(e), userName: () => 'Simon', unavailable: () => null,
    launchFor: async () => launch(), contextOf: () => 1200, query: query as never, blank,
  });
}

const settle = () => new Promise((r) => setTimeout(r, 20));

test("a manager's passed-on question is followed to the session that wrote it", () => {
  const { store, q1, q2 } = setup();
  assert.equal(askingQuestion(q2, (id) => store.getQuestion(id)).id, q1.id);
  assert.equal(askingQuestion(q2, (id) => store.getQuestion(id)).sessionId, 'worker');
  // A question about nothing is its own.
  assert.equal(askingQuestion(q1, (id) => store.getQuestion(id)).id, q1.id);
});

test('the fork point is the ask_user result of that question, in the conversation it was asked in', () => {
  const { store, q1 } = setup();
  assert.deepEqual(forkPoint(store.messagesAroundQuestion('worker', q1.id), q1.id), { conversation: 'conv-asked', uuid: 'result-1' });
  // A question Ledung wrote for a session has no marker: its current state is forked.
  assert.equal(forkPoint(store.messagesAroundQuestion('worker', 999), 999), null);
});

test('a side chat may only read, and only inside the folder', () => {
  for (const tool of ['Edit', 'Write', 'Bash', 'WebFetch', 'Agent', 'Skill', 'mcp__ledung__ask_user', 'mcp__ledung__start_session']) {
    assert.match(sideChatToolProblem(tool, {}, FOLDER) ?? '', /can only read/, tool);
  }
  assert.equal(sideChatToolProblem('Read', { file_path: path.join(FOLDER, 'src', 'a.ts') }, FOLDER), null);
  assert.equal(sideChatToolProblem('Read', { file_path: 'src/a.ts' }, FOLDER), null);
  assert.match(sideChatToolProblem('Read', { file_path: path.resolve('/work/other/secret.txt') }, FOLDER) ?? '', /only inside/);
  assert.match(sideChatToolProblem('Read', { file_path: '../other/x' }, FOLDER) ?? '', /only inside/);
  assert.equal(sideChatToolProblem('Grep', { pattern: 'x' }, FOLDER), null);
  assert.match(sideChatToolProblem('Grep', { pattern: 'x', path: path.resolve('/') }, FOLDER) ?? '', /only inside/);
  assert.match(sideChatToolProblem('Glob', { pattern: '../**/*.env' }, FOLDER) ?? '', /only inside/);
  assert.match(sideChatToolProblem('Glob', { pattern: '/etc/*' }, FOLDER) ?? '', /only inside/);
  assert.match(sideChatToolProblem('Glob', { pattern: 'C:/Users/*' }, FOLDER) ?? '', /only inside/);
  // A container's folder is a POSIX path.
  assert.equal(sideChatToolProblem('Read', { file_path: '/workspace/app/x.ts' }, '/workspace/app'), null);
  assert.match(sideChatToolProblem('Read', { file_path: '/etc/passwd' }, '/workspace/app') ?? '', /only inside/);
  // A link inside the folder that leads out is refused where it can be resolved.
  const real = (p: string) => (p.endsWith('link') ? path.resolve('/elsewhere/file') : p);
  assert.match(sideChatToolProblem('Read', { file_path: 'link' }, FOLDER, real) ?? '', /only inside/);
  assert.equal(toolLine('Read', { file_path: path.join(FOLDER, 'src', 'a.ts') }, FOLDER), 'Read src/a.ts');
  assert.match(toolLine('Edit', { file_path: 'a' }, FOLDER), /^Tried Edit: refused/);
});

test('the first message forks the asker at the moment it asked; the next resumes the fork; usage is the asker\'s', async () => {
  const { store, q2 } = setup();
  const sessionsBefore = store.listSessions().length;
  const calls: Options[] = [];
  const denied: string[] = [];
  const query = standIn(calls, async (o) => {
    // The read-only rule holds whatever the model tries: the permission callback and the hook both refuse.
    for (const [name, input] of [['Edit', { file_path: 'a' }], ['Bash', { command: 'rm -rf .' }], ['mcp__ledung__ask_user', {}], ['Read', { file_path: path.resolve('/etc/passwd') }]] as const) {
      const r = await o.canUseTool!(name, input as never, { signal: new AbortController().signal } as never);
      if (r?.behavior === 'deny') denied.push(name);
      const hook = await o.hooks!.PreToolUse![0]!.hooks[0]!({ tool_name: name, tool_input: input } as never, undefined, { signal: new AbortController().signal });
      assert.equal((hook as any).hookSpecificOutput?.permissionDecision, 'deny', `${name} hook`);
    }
    return [
      { type: 'assistant', message: { id: 'm1', model: 'claude-haiku-4-5', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: path.join(FOLDER, 'notes.txt') } }], usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 100 } } },
      { type: 'assistant', message: { id: 'm2', model: 'claude-haiku-4-5', content: [{ type: 'text', text: 'It is about notes.txt.' }], usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } },
    ];
  });
  const c = chats(store, query);
  assert.equal(c.info(q2.id).status, 'none', 'opening it starts nothing');
  const first = c.send(q2.id, 'What file is this about?');
  assert.equal(first.askerId, 'worker', 'the session that wrote it, not the manager');
  await settle();
  assert.deepEqual(denied, ['Edit', 'Bash', 'mcp__ledung__ask_user', 'Read']);
  const o = calls[0]!;
  assert.equal(o.resume, 'conv-asked');
  assert.equal(o.forkSession, true);
  assert.equal(o.resumeSessionAt, 'result-1');
  assert.deepEqual(o.tools, ['Read', 'Grep', 'Glob']);
  assert.equal(o.permissionMode, 'default');
  assert.deepEqual(o.mcpServers, {});
  assert.deepEqual(o.settingSources, []);
  assert.equal(o.strictMcpConfig, true);
  assert.equal(o.model, 'haiku');
  assert.match(String((o.systemPrompt as { append?: string }).append), /side chat/);
  const info = c.info(q2.id);
  assert.equal(info.status, 'open');
  assert.equal(info.forkedAt, 'asked');
  assert.deepEqual(info.messages.map((m) => [m.kind, m.text]), [['simon', 'What file is this about?'], ['tool', 'Read notes.txt'], ['claude', 'It is about notes.txt.']]);
  assert.equal(store.sideChat(q2.id)?.forkId, 'fork-1');

  c.send(q2.id, 'Thanks. And why?');
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.resume, 'fork-1', 'the same fork');
  assert.equal(calls[1]!.forkSession, undefined, 'no second fork');
  assert.equal(calls[1]!.resumeSessionAt, undefined);

  // Not a session: nothing in the sidebar, the session list or a manager's sessions (#575 check 10).
  assert.equal(store.listSessions().length, sessionsBefore);
  // Its use is recorded under the asker, marked as a side chat (choice 4).
  const usage = store.database.prepare("SELECT session_id, trigger FROM usage").all() as { session_id: string; trigger: string }[];
  assert.ok(usage.length > 0);
  assert.ok(usage.every((u) => u.session_id === 'worker' && u.trigger === 'side-chat'));
});

test('a second send while a reply is coming is refused; answering ends it and stops the reply', async () => {
  const { store, q2 } = setup();
  const calls: Options[] = [];
  let release: () => void = () => {};
  const hold = new Promise<void>((r) => (release = r));
  const c = chats(store, standIn(calls, async () => [{ type: 'assistant', message: { id: 'x', content: [{ type: 'text', text: 'late' }] } }], hold));
  c.send(q2.id, 'Hello?');
  await settle();
  assert.equal(c.info(q2.id).busy, 'replying');
  assert.throws(() => c.send(q2.id, 'Hello again?'), SideChatError);
  assert.equal(calls.length, 1, 'one fork per question');
  store.answerQuestion(q2.id, 'Fine', 'user');
  c.end(q2.id);
  release();
  await settle();
  const info = c.info(q2.id);
  assert.equal(info.status, 'ended');
  assert.equal(info.busy, null);
  assert.ok(!info.messages.some((m) => m.text === 'late'), 'the stopped reply adds nothing');
  // Its messages stay readable; nothing more is sent.
  assert.equal(info.messages[0]?.text, 'Hello?');
  assert.throws(() => c.send(q2.id, 'More?'), /answered/);
  await assert.rejects(c.answer(q2.id), /answered/);
});

test('a fork that fails says so in plain words, and Try again sends the same words once', async () => {
  const { store, q2 } = setup();
  const calls: Options[] = [];
  let fail = true;
  const query = ((args: { options: Options }) => {
    calls.push(args.options);
    async function* run() {
      if (fail) throw new Error('No conversation found with session ID: conv-asked');
      yield { type: 'assistant', message: { id: 'y', content: [{ type: 'text', text: 'Here.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, num_turns: 1 };
    }
    return Object.assign(run(), { close: () => {} });
  }) as never;
  const c = chats(store, query);
  c.send(q2.id, 'Why?');
  await settle();
  assert.equal(c.info(q2.id).messages.at(-1)?.text, "The asking session's conversation can't be found, so there is nothing to fork.");
  fail = false;
  c.send(q2.id, '', true);
  await settle();
  const texts = c.info(q2.id).messages.map((m) => m.kind);
  assert.deepEqual(texts, ['simon', 'error', 'claude']);
  assert.equal(calls[1]!.forkSession, true, 'still a fork, since none started');
  // After a good reply there is nothing to try again: the last message isn't sent twice (code review note 2).
  assert.throws(() => c.send(q2.id, '', true), /nothing to try again/);
  assert.equal(calls.length, 2);
});

test('Try again sends the words as typed, not the stored text with a locked value blanked (code review round 4 of #575)', async () => {
  const { store, q2 } = setup();
  store.setBlanker({ text: (s) => s.split('hunter2-xyz').join('🔑db'), deep: (d) => d });
  const prompts: string[] = [];
  let fail = true;
  const query = ((args: { prompt: AsyncIterable<unknown> }) => {
    async function* run() {
      for await (const m of args.prompt) { prompts.push(JSON.stringify(m)); break; }
      if (fail) throw new Error('boom');
      yield { type: 'assistant', message: { id: 'y', content: [{ type: 'text', text: 'Here.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, num_turns: 1 };
    }
    return Object.assign(run(), { close: () => {} });
  }) as never;
  const c = chats(store, query);
  c.send(q2.id, 'Is hunter2-xyz the right one?');
  await settle();
  assert.equal(c.info(q2.id).messages[0]?.text, 'Is 🔑db the right one?', 'stored blanked');
  fail = false;
  c.send(q2.id, '', true);
  await settle();
  assert.ok(prompts[1]!.includes('Is hunter2-xyz the right one?'), 'the retry carries the typed words');
});

test('only an open question addressed to the person has a side chat', () => {
  const { store, q1, q2 } = setup();
  const c = chats(store, standIn([], async () => []));
  assert.throws(() => c.send(q1.id, 'x'), /went to a manager/);
  store.withdrawQuestion(q2.id, 'gone');
  assert.throws(() => c.send(q2.id, 'x'), /withdrawn/);
  assert.throws(() => c.send(4242, 'x'), /no such question/);
});

test("in a container the fork runs under a tag of its own, so stopping it leaves the asker's processes and files alone", () => {
  // Code review of fix round 2 (#575): the fork ran under the asker's tag, and the stop at the end of each reply TERMed
  // and KILLed every process carrying it, the asker's Claude Code and commands included, and deleted its pid file.
  const project = { name: 'c', runner: 'docker', container: 'box', pathInContainer: '/work', user: 'dev' } as never;
  const asker = { id: 'worker', workDir: '/work/.ledung/worktrees/run-7' } as never;
  const input = { command: 'claude', args: ['--print'], env: { PATH: '/x' } } as never;
  const askerSpec = new DockerRunner(project, 'worker', '/work/.ledung/worktrees/run-7').launchSpec(input);
  const fork = sideChatRunner(project, asker, 'side-chat-4-1000-');
  assert.equal(fork.cwd, '/work/.ledung/worktrees/run-7', "the asker's folder");
  const forkSpec = fork.launchSpec(input);
  const tag = (spec: typeof askerSpec) => (spec.stop as { tag: string }).tag;
  assert.equal(tag(askerSpec), 'ledung-worker');
  assert.equal(tag(forkSpec), 'ledung-side-chat-4-1000-');
  assert.ok(forkSpec.args.includes('LEDUNG_TAG=ledung-side-chat-4-1000-'));
  assert.ok(!forkSpec.args.includes('LEDUNG_TAG=ledung-worker'));
  assert.ok(!forkSpec.args.join(' ').includes('/tmp/ledung-worker.pid'), "the fork doesn't write the asker's pid file");
  const stop = containerStopScript(tag(forkSpec));
  assert.ok(!stop.includes('ledung-worker'), "the fork's stop neither kills by the asker's tag nor deletes its pid file");
});

/** The processes a container stop script for `tag` would end, out of NUL-separated environments as /proc holds them. */
function stopMatches(tag: string, environs: Record<string, string>): string[] {
  const pattern = /grep -l "([^"]+)"/.exec(containerStopScript(tag))![1]!;
  return Object.entries(environs).filter(([, environ]) => environ.includes(pattern)).map(([name]) => name);
}

test("each turn's fork gets an id of its own, from its question, so quick turns each keep their pid file", async () => {
  // Code review round 2 of fix round 3 (#575): the turns of a side chat shared one tag and pid file, and a turn's stop,
  // not awaited, deletes the pid file 2 s later, so a quick next message's could go.
  const { store, q2 } = setup();
  const asked: [string, string][] = [];
  const c = new SideChats({
    store, publish: () => {}, userName: () => 'Simon', unavailable: () => null,
    launchFor: async (id, runId) => { asked.push([id, runId]); return launch(); },
    contextOf: () => 1200, query: standIn([], async () => []) as never, blank: (s) => s,
  });
  c.send(q2.id, 'Why?');
  await settle();
  c.send(q2.id, 'And then?');
  await settle();
  assert.equal(asked.length, 2);
  assert.deepEqual(asked.map(([id]) => id), ['worker', 'worker']);
  const [first, second] = asked.map(([, runId]) => runId) as [string, string];
  for (const runId of [first, second]) assert.match(runId, new RegExp(`^side-chat-${q2.id}-\\d+-$`));
  assert.notEqual(first, second);
  const project = { name: 'c', runner: 'docker', container: 'box', pathInContainer: '/work' } as never;
  const asker = { id: 'worker', workDir: null } as never;
  const input = { command: 'claude', args: [], env: {} } as never;
  const [one, two] = [first, second].map((runId) => sideChatRunner(project, asker, runId).launchSpec(input)) as [ReturnType<Runner['launchSpec']>, ReturnType<Runner['launchSpec']>];
  const pidFile = (spec: typeof one) => `/tmp/${(spec.stop as { tag: string }).tag}.pid`;
  assert.notEqual(pidFile(one), pidFile(two));
  assert.ok(!containerStopScript((one.stop as { tag: string }).tag).includes(pidFile(two)), "the first turn's stop leaves the second's pid file");
});

test("a stop for one side chat doesn't reach another whose id starts with the same digits", () => {
  // Code review round 2 of fix round 3 (#575): the stop finds processes by a prefix of LEDUNG_TAG, so
  // ledung-side-chat-5 reached ledung-side-chat-57; the separator at the end of each id keeps them apart.
  const tagOf = (q: number, at: number) => `ledung-${sideChatRunId(`${sideChatHostId(q)}-${at}`)}`;
  const env = (tag: string) => `PATH=/usr/bin\0LEDUNG_TAG=${tag}\0HOME=/home/dev\0`;
  const environs = {
    'side chat 5': env(tagOf(5, 1000)),
    'side chat 57': env(tagOf(57, 1000)),
    'side chat 5, a later turn': env(tagOf(5, 10000)),
    'side chat 50': env(tagOf(50, 1000)),
    'side chat 512': env(tagOf(512, 1000)),
  };
  assert.deepEqual(stopMatches(tagOf(5, 1000), environs), ['side chat 5']);
  assert.deepEqual(stopMatches(tagOf(57, 1000), environs), ['side chat 57']);
  assert.deepEqual(stopMatches(tagOf(5, 10000), environs), ['side chat 5, a later turn']);
});

test('a streamed reply reaches the page with locked secrets blanked, never part of a value (code review round 3 of #575)', async () => {
  // The fork resumes the asker's conversation, where Claude saw the value in place of its 🔑name.
  const { store, q2 } = setup();
  const secrets = Secrets.memory();
  await secrets.add({ sessionId: 'worker', project: 'p' }, 'db-password', 'hunter2-xyz', 'session');
  store.setBlanker({ text: (s) => secrets.blank(s), deep: (d) => secrets.blankDeep(d) });
  const delta = (text: string) => ({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
  const query = (() => {
    async function* run() {
      yield { type: 'system', subtype: 'init', session_id: 'fork-1' };
      // Each piece waits out the 150 ms between frames, so every one is sent as it comes.
      for (const piece of ['You gave me hun', 'ter2-x', 'yz, the database password.']) {
        yield delta(piece);
        await new Promise((r) => setTimeout(r, 200));
      }
      yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'You gave me hunter2-xyz, the database password.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'ok' };
    }
    return Object.assign(run(), { close: () => {} });
  }) as never;
  const events: ServerEvent[] = [];
  const c = chats(store, query, events, (s) => secrets.blankUnfinished(s));
  c.send(q2.id, 'What did I give you?');
  for (let i = 0; i < 50 && !store.sideChatMessages(q2.id).some((m) => m.kind === 'claude'); i++) await settle();
  const frames = events.filter((e) => e.type === 'sideChatStream').map((e) => (e as { text: string }).text).filter((t) => t);
  assert.deepEqual(frames, ['You gave me ', 'You gave me ', 'You gave me 🔑db-password, the database password.'], 'the start of the value is held back until it is whole and blanked');
  assert.equal(store.sideChatMessages(q2.id).find((m) => m.kind === 'claude')!.text, 'You gave me 🔑db-password, the database password.');
});

// Issue #701: the fork told the person to type a note into the session's chat by hand; since #713 it names the one
// button, Use as answer.
test("the fork is told about Use as answer, and that it can't send anything itself", () => {
  const system = sideChatSystem('Simon', 12);
  assert.match(system, /^You are a side chat .* You are not that session/, 'who it is comes first');
  assert.match(system, /they didn't disconnect/);
  assert.match(system, /they press \*\*Use as answer\*\* under the side chat/);
  assert.match(system, /goes into the question's own answer form/);
  assert.match(system, /Never tell Simon to type anything into the session's chat by hand/);
  assert.doesNotMatch(system, /Use this|Send to asker/);
  assert.match(system, /You can't change anything, run commands, ask questions, start sessions or message anyone, and you can't send anything to the session that asked yourself/);
  assert.doesNotMatch(system, /nothing said here reaches/);
  // Acceptance round 1 of #701: Haiku passed over the system text, so the user turns say it too, first.
  const reminder = sideChatReminder('Simon');
  assert.match(reminder, /read-only copy of the session that asked, not that session/);
  assert.match(reminder, /Your tools didn't disconnect: you only have Read, Grep and Glob/);
  assert.match(reminder, /they press \*\*Use as answer\*\*, which puts the answer into the question's own form/);
  assert.doesNotMatch(reminder, /Use this|Send to asker/);
  assert.ok(reminder.length < 400, 'kept short: it goes with every message');
  const first = firstPrompt('Simon', { id: 12, question: 'Merge it?' } as never, 'why?');
  assert.ok(first.startsWith(reminder), 'the first message opens with it');
  assert.match(first, /<question>\nMerge it\?\n<\/question>\n\nSimon: why\?$/);
  assert.equal(followUpPrompt('Simon', 'and then?'), `${reminder}\n\nSimon: and then?`);
});

test('every message to the fork carries the reminder, and the page keeps only the words typed (#701)', async () => {
  const { store, q2 } = setup();
  const prompts: string[] = [];
  const query = ((args: { prompt: AsyncIterable<{ message: { content: string } }> }) => {
    async function* run() {
      for await (const m of args.prompt) { prompts.push(m.message.content); break; }
      yield { type: 'system', subtype: 'init', session_id: 'fork-1' };
      yield { type: 'assistant', message: { id: `a${prompts.length}`, content: [{ type: 'text', text: 'Here.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, num_turns: 1 };
    }
    return Object.assign(run(), { close: () => {} });
  }) as never;
  const c = chats(store, query);
  c.send(q2.id, 'Why?');
  for (let i = 0; i < 50 && !store.sideChatMessages(q2.id).some((m) => m.kind === 'claude'); i++) await settle();
  c.send(q2.id, 'And the licence?');
  for (let i = 0; i < 50 && store.sideChatMessages(q2.id).filter((m) => m.kind === 'claude').length < 2; i++) await settle();
  assert.equal(prompts.length, 2);
  assert.ok(prompts[0]!.startsWith(sideChatReminder('Simon')) && prompts[0]!.endsWith('Simon: Why?'));
  assert.equal(prompts[1], followUpPrompt('Simon', 'And the licence?'));
  assert.deepEqual(store.sideChatMessages(q2.id).filter((m) => m.kind === 'simon').map((m) => m.text), ['Why?', 'And the licence?']);
});

// Use as answer (issue #713): the fork's hidden turn writes the answer for the question's form; nothing is sent or shown.
const reviewModel = { preset: 'review', decisions: [], signOff: true, shots: 0, parts: 1 } as RequestModel;
const optionsModel = {
  preset: 'question', signOff: false, shots: 0, parts: 1,
  decisions: [{ key: '', title: 'Merge it?', issue: '', opinions: [], moves: false, options: [{ key: 'a', label: 'Merge now', detail: '', cost: '', answer: 'Merge now' }, { key: 'b', label: 'Wait', detail: '', cost: '', answer: 'Wait' }] }],
} as RequestModel;
const decisionsModel = {
  preset: 'request', signOff: true, shots: 0, parts: 3,
  decisions: [
    { key: 'layout', title: 'Layout', issue: '', opinions: [], moves: false, options: [{ key: 'a', label: 'One column', detail: '', cost: '', answer: '' }, { key: 'b', label: 'Two columns', detail: '', cost: '', answer: '' }] },
    { key: 'colour', title: 'Colour', issue: '', opinions: [], moves: false, options: [{ key: 'x', label: 'Teal', detail: '', cost: '', answer: '' }] },
  ],
} as RequestModel;

test("Use as answer's prompt names the form's decisions, options and sign-off, and asks for no retelling", () => {
  const p = answerPrompt('Simon', { id: 7 } as never, decisionsModel);
  assert.match(p, /^\[Side chat: Simon pressed \*\*Use as answer\*\*/);
  assert.match(p, /isn't shown in the side chat/);
  assert.match(p, /Decision "layout": Layout \(decision "layout"\):\n- option "a": One column\n- option "b": Two columns/);
  assert.match(p, /Decision "colour": Colour/);
  assert.match(p, /A sign-off: "accept" \(Accepted\) or "changes" \(Changes needed\)/);
  assert.match(p, /give null for it: never guess/);
  // Issue #719: a recommendation the person didn't object to is taken; a later choice of theirs wins; the reasons are theirs.
  assert.match(p, /If, in this side chat \(in a reply to Simon\), you recommended an option \(or, for the sign-off, Accepted or Changes needed\) and Simon didn't disagree after it, pressing Use as answer is Simon taking your recommendation: pick it/);
  // Review of #719: the asker's own pick in the question is in the fork's history and must not count as taken.
  assert.match(p, /The question's own recommendation \(the asker's pick in the question, its opinions or reviewer\) isn't a recommendation Simon took: only what you recommended in this side chat counts/);
  assert.match(p, /If Simon chose differently after your recommendation .*, Simon's choice wins/);
  assert.match(p, /If Simon didn't decide and you recommended nothing for a decision or the sign-off, give null/);
  assert.match(p, /give its reasons as Simon's own, in Simon's voice .*never as "the side chat recommends"/);
  assert.doesNotMatch(p, /Pick only what/);
  assert.match(p, /Don't retell the conversation or repeat the picked option's name/);
  assert.match(p, /Never mention the side chat, a fork or copy, any button, or what you can or can't do here/);
  assert.match(answerPrompt('Simon', { id: 7 } as never, optionsModel), /The question's options \(decision "question"\):\n- option "a": Merge now/);
  const textOnly = answerPrompt('Simon', { id: 7 } as never, { ...optionsModel, decisions: [{ ...optionsModel.decisions[0]!, options: [] }] });
  assert.match(textOnly, /no options to pick: only the text/);
  assert.doesNotMatch(textOnly, /pick it/, 'no pick rules when there is nothing to pick');
  // The schema asks for what the form has, and nulls are allowed.
  const s = answerSchema(decisionsModel) as { required: string[]; properties: Record<string, any> };
  assert.deepEqual(s.required, ['text', 'picks', 'signOff']);
  assert.deepEqual(s.properties.picks.items.properties.decision.enum, ['layout', 'colour']);
  assert.deepEqual(s.properties.signOff.enum, ['accept', 'changes', null]);
  assert.deepEqual((answerSchema(reviewModel) as { required: string[] }).required, ['text', 'signOff']);
});

test("Use as answer's output is checked against the form: unknown decisions and options are left unpicked", () => {
  assert.deepEqual(parseAnswer(optionsModel, { picks: [{ decision: 'question', option: 'b' }], text: ' Wait for CI. ' }), { picks: { '': 'b' }, signOff: null, text: 'Wait for CI.' });
  assert.deepEqual(parseAnswer(optionsModel, { picks: [{ decision: 'question', option: 'z' }], text: 'Hm.' }).picks, {}, 'an option it does not offer');
  assert.deepEqual(parseAnswer(optionsModel, { picks: [{ decision: 'question', option: null }], text: 'Not sure.' }).picks, {}, 'not settled');
  assert.deepEqual(parseAnswer(decisionsModel, { picks: [{ decision: 'layout', option: 'b' }, { decision: 'nope', option: 'a' }, { decision: 'colour', option: 'a' }], signOff: 'changes', text: 'Make it wider.' }),
    { picks: { layout: 'b' }, signOff: 'changes', text: 'Make it wider.' });
  assert.equal(parseAnswer(reviewModel, { signOff: 'maybe', text: 'x' }).signOff, null);
  assert.equal(parseAnswer(optionsModel, { signOff: 'accept', text: 'x' }).signOff, null, 'no sign-off on a question without one');
  // Without structured output, a JSON object in the reply's text is read; anything else gives nothing.
  assert.deepEqual(parseAnswer(reviewModel, 'Here:\n```json\n{"signOff":"accept","text":"Good."}\n```'), { picks: {}, signOff: 'accept', text: 'Good.' });
  assert.deepEqual(parseAnswer(reviewModel, 'no json'), { picks: {}, signOff: null, text: '' });
  assert.deepEqual(parseAnswer(reviewModel, null), { picks: {}, signOff: null, text: '' });
});

test('Use as answer runs one hidden turn on the fork: nothing shown, nothing sent, the question stays open', async () => {
  const { store } = setup();
  const q = store.createQuestion({ sessionId: 'worker', question: 'Merge it?', options: ['Merge now', 'Wait'], addressedTo: 'user' });
  const key = requestModel(q).decisions[0]!.options[1]!.key;
  const prompts: string[] = [];
  const calls: Options[] = [];
  let toolAllowed: string | undefined;
  const query = ((args: { prompt: AsyncIterable<{ message: { content: string } }>; options: Options }) => {
    calls.push(args.options);
    async function* run() {
      for await (const m of args.prompt) { prompts.push(m.message.content); break; }
      yield { type: 'system', subtype: 'init', session_id: args.options.forkSession ? 'fork-1' : args.options.resume };
      if (args.options.outputFormat) {
        const r = await args.options.canUseTool!(STRUCTURED_OUTPUT_TOOL, {} as never, { signal: new AbortController().signal } as never);
        toolAllowed = r?.behavior;
        yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'thinking aloud' } } };
        yield { type: 'assistant', message: { id: 'h', content: [{ type: 'text', text: 'Hidden reply' }, { type: 'tool_use', id: 't', name: 'Read', input: { file_path: 'a' } }] } };
        yield { type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: '', structured_output: { picks: [{ decision: 'question', option: key }], text: 'Wait until CI is green.' } };
      } else {
        yield { type: 'assistant', message: { id: `a${prompts.length}`, content: [{ type: 'text', text: 'Wait for CI, I think.' }] } };
        yield { type: 'result', subtype: 'success', is_error: false, num_turns: 1 };
      }
    }
    return Object.assign(run(), { close: () => {} });
  }) as never;
  const events: ServerEvent[] = [];
  const c = chats(store, query, events);
  await assert.rejects(c.answer(q.id), /Ask something first/, 'nothing to write from yet');
  c.send(q.id, 'Should I merge?');
  for (let i = 0; i < 50 && !store.sideChatMessages(q.id).some((m) => m.kind === 'claude'); i++) await settle();
  const before = store.sideChatMessages(q.id);
  const streamsBefore = events.filter((e) => e.type === 'sideChatStream' && e.text).length;
  const answering = c.answer(q.id);
  assert.equal(c.info(q.id).answering, true, 'the page can say "Writing the answer…"');
  assert.throws(() => c.send(q.id, 'And?'), /still coming/);
  const out = await answering;
  assert.deepEqual(out, { picks: { '': key }, signOff: null, text: 'Wait until CI is green.' });
  // The hidden turn resumes the fork with the schema, and may use the structured output tool (only then).
  const last = calls.at(-1)!;
  assert.equal(last.resume, 'fork-1');
  assert.equal(last.forkSession, undefined);
  assert.equal((last.outputFormat as { type: string }).type, 'json_schema');
  assert.equal(calls[0]!.outputFormat, undefined);
  assert.equal(toolAllowed, 'allow');
  assert.ok(prompts.at(-1)!.startsWith('[Side chat: Simon pressed **Use as answer**'));
  // Nothing of it is shown or kept (Done 7), and nothing reached the asker (Done 2).
  assert.deepEqual(store.sideChatMessages(q.id), before);
  assert.equal(events.filter((e) => e.type === 'sideChatStream' && e.text).length, streamsBefore);
  assert.equal(store.getQuestion(q.id)!.status, 'open');
  assert.equal(store.heldMessages('worker').length + store.undeliveredInbox('worker').length, 0);
  assert.equal(c.info(q.id).answering, false);
});

test("Use as answer's structured output tool is refused in an ordinary side chat turn", async () => {
  const { store, q2 } = setup();
  const calls: Options[] = [];
  let refused = '';
  const c = chats(store, standIn(calls, async (o) => {
    const r = await o.canUseTool!(STRUCTURED_OUTPUT_TOOL, {} as never, { signal: new AbortController().signal } as never);
    refused = r?.behavior ?? '';
    return [];
  }));
  c.send(q2.id, 'Why?');
  await settle();
  assert.equal(refused, 'deny');
});

test('a Use as answer whose fork fails throws in plain words and keeps nothing', async () => {
  const { store, q2 } = setup();
  let fail = false;
  const query = ((args: { options: Options }) => {
    async function* run() {
      yield { type: 'system', subtype: 'init', session_id: args.options.forkSession ? 'fork-1' : args.options.resume };
      if (fail) throw new Error('The container "box" was not found. Is the dev container started?');
      yield { type: 'assistant', message: { id: 'z', content: [{ type: 'text', text: 'Hi.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, num_turns: 1 };
    }
    return Object.assign(run(), { close: () => {} });
  }) as never;
  const c = chats(store, query);
  c.send(q2.id, 'Why?');
  for (let i = 0; i < 50 && !store.sideChatMessages(q2.id).some((m) => m.kind === 'claude'); i++) await settle();
  const before = store.sideChatMessages(q2.id);
  fail = true;
  await assert.rejects(c.answer(q2.id), /Couldn't write the answer: The container "box" was not found/);
  assert.deepEqual(store.sideChatMessages(q2.id), before, 'no error line in the chat: the button shows it');
  assert.equal(c.info(q2.id).busy, null);
  // A reply that gives nothing usable is refused too.
  fail = false;
  await assert.rejects(c.answer(q2.id), /gave nothing to put into the form/);
});
