// A new session that got its first message and never began (issue #826). Expected values follow the issue: idle with no
// reply after its first message → the message once more, then its manager told; one that is slow, waits in the line or
// for a permission never gets it twice. The empty result is the one Claude Code sends for a turn it never ran
// (num_turns 0, clear-and-compact-findings.md 2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { Management } from '../src/sessions/management.ts';
import { Session } from '../src/sessions/session.ts';
import { parseConfig } from '../src/config.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { AGAIN_AFTER_MS, SLOW_AFTER_MS } from '../src/sessions/first-task.ts';

const EMPTY = { type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: '' };
const INIT = { type: 'system', subtype: 'init', session_id: 'c', model: 'haiku', claude_code_version: 'x', cwd: '.' };
const WORD = { type: 'assistant', parent_tool_use_id: null, message: { model: 'haiku', content: [{ type: 'text', text: 'On it.' }] } };
const TASK = 'Your task, from your manager "Manager":\n\nBuild it.';

function setup(opts: { resume?: string } = {}) {
  const store = new Store(openDatabase(':memory:'));
  const management = new Management({
    store, userName: 'Simon', publish: () => {}, wake: () => {}, resume: async () => {},
    startSession: async () => { throw new Error('not used'); },
    stopSession: async () => {}, archiveSession: () => {}, projectNames: () => ['p'], decidePermission: () => true,
    machine: () => ({ at: 0, cpus: 8, cores: 1, memTotal: 16e9, memUsed: 8e9, docker: null, sessions: {}, working: 1, line: [] }),
    setPriority: () => {}, setPaused: () => {}, handoffProblem: () => null, shotPath: (_id, file) => file,
    projects: () => [], addProject: () => { throw new Error('not used'); }, createProject: async () => { throw new Error('not used'); },
    ensureManager: async () => { throw new Error('not used'); },
  });
  store.createSession({ id: 'mgr', project: 'p', runner: 'local', title: 'Manager', parentId: null, permissionMode: 'default', role: 'manager' });
  store.createSession({ id: 's', project: 'p', runner: 'local', title: 'Worker', parentId: 'mgr', permissionMode: 'default' });
  const pushed: string[] = [];
  const images: string[][] = [];
  const gate: { open: boolean; hold: { kind: string; percent: number; since: number; resetsAt: null } | null } = { open: true, hold: null };
  const live = (over: { resume?: string; attachTo?: string }) => {
    const session = new Session({
      info: store.getSession('s')!, store, publish: () => {}, userName: 'Simon', management, ...over,
      runner: { cwd: '.', currentBranch: async () => null } as never,
      gate: { mayStart: () => gate.open, started: () => {}, ended: () => {}, usageHold: (() => gate.hold) as never },
      images: { blocks: (_id: string, names: string[]) => names.map((name) => ({ name })) } as never,
    });
    const s = session as unknown as { q: unknown; onMessage(m: unknown): void; input: { push(t: string, opts?: unknown, images?: { name: string }[]): void }; pending: Map<string, unknown>; promptContext(p: string): Promise<string> };
    s.q = { interrupt: async () => {} };
    s.input = { push: (t, _opts, blocks = []) => { pushed.push(t); images.push(blocks.map((b) => b.name)); } };
    return { session, feed: (m: unknown) => s.onMessage(m), pending: s.pending, prompt: (p: string) => s.promptContext(p) };
  };
  const first = live(opts);
  /** The manager's task, as SessionManager.deliverFirst hands it over. */
  const task = () => { store.addInbox('s', 'manager:mgr', TASK); first.session.deliver(); };
  const told = () => store.undeliveredInbox('mgr').map((i) => i.text);
  return { store, pushed, images, gate, live, ...first, task, told, status: () => store.getSession('s')!.status };
}

/** A look some time from now, a little past it. */
const later = (ms: number) => Date.now() + ms + 1000;

test('an empty first turn: the task goes in once more after a minute, and then the manager is told', async () => {
  const t = setup();
  t.task();
  assert.equal(t.pushed.length, 1);
  await t.prompt(t.pushed[0]!);
  t.feed(EMPTY);
  assert.equal(t.status(), 'idle', 'the state the issue saw: idle, and nobody told');
  assert.deepEqual(t.told(), []);

  t.session.checkFirstTask(Date.now() + AGAIN_AFTER_MS - 5000);
  assert.equal(t.pushed.length, 1, 'not before the stated time');
  t.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.equal(t.pushed.length, 2, 'given once more');
  assert.equal(t.status(), 'running');
  assert.match(await t.prompt(t.pushed[1]!), /Build it\./, 'with the task itself');
  assert.deepEqual(t.told(), [], 'the manager is not woken for a first try that is made good');

  t.feed({ ...EMPTY, subtype: 'error_during_execution', is_error: true, errors: ['boom 42'] });
  t.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.equal(t.pushed.length, 2, 'never a third time');
  assert.equal(t.told().length, 1);
  assert.match(t.told()[0]!, /"Worker" \(s\) never began its work.*boom 42/);
  t.session.checkFirstTask(later(10 * SLOW_AFTER_MS));
  assert.equal(t.told().length, 1, 'told once');
});

test('a session that began is left alone, however it ends its turns', () => {
  const t = setup();
  t.task();
  t.feed(INIT);
  t.feed(WORD);
  t.feed({ ...EMPTY, num_turns: 1 });
  const woken = t.told().length;
  t.session.checkFirstTask(later(10 * SLOW_AFTER_MS));
  assert.equal(t.pushed.length, 1);
  assert.equal(t.told().length, woken);
  assert.equal(t.store.firstTask('s'), null);
});

test("Claude Code's own error text is no reply", () => {
  const t = setup();
  t.task();
  t.feed({ ...WORD, message: { ...WORD.message, model: '<synthetic>' } });
  t.feed(EMPTY);
  t.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.equal(t.pushed.length, 2);
});

test('a session that is only slow: the manager is told once after 5 minutes, and the task is not sent again', () => {
  const t = setup();
  t.task();
  t.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.deepEqual([t.pushed.length, t.told().length], [1, 0]);
  t.session.checkFirstTask(later(SLOW_AFTER_MS));
  t.session.checkFirstTask(later(2 * SLOW_AFTER_MS));
  assert.equal(t.pushed.length, 1);
  assert.equal(t.told().length, 1);
  assert.match(t.told()[0]!, /has not said a word in the 5 minutes.*may only be slow/);
});

test('a turn begun after the empty result is work under way: not sent again', () => {
  const t = setup();
  t.task();
  const state = (s: string) => ({ type: 'system', subtype: 'session_state_changed', state: s });
  t.feed(EMPTY);
  t.feed(state('idle'));
  t.feed(state('running'));
  t.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.equal(t.pushed.length, 1);
  // The same session once that turn ends empty too: now nothing runs, so it does go in.
  t.feed(EMPTY);
  t.feed(state('idle'));
  t.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.equal(t.pushed.length, 2);
});

test('a hook that blocked the prompt is named to the manager', () => {
  const t = setup();
  // Claude Code 2.1's own message for it, seen in the loopback of #826.
  const blocked = { type: 'system', subtype: 'informational', prompt_submit_outcome: { kind: 'blocked_by_hook', prompt_kept: false, reason: 'no tasks on Sundays' } };
  t.task();
  for (const m of [INIT, blocked, EMPTY]) t.feed(m);
  t.session.checkFirstTask(later(AGAIN_AFTER_MS));
  for (const m of [blocked, EMPTY]) t.feed(m);
  t.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.match(t.told()[0]!, /a hook blocked it: no tasks on Sundays/);
});

test('Ledung looks at every running session each minute', () => {
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ userName: 'Simon', projects: [] }), new Store(openDatabase(':memory:')), () => {}));
  const inner = manager as unknown as { live: Map<string, unknown>; checkWaiting(): void };
  let looked = 0;
  // With its id: Node 24's SQLite refuses a lookup of undefined, which Node 26 takes as NULL (CI of PR #830).
  inner.live.set('s', { id: 's', checkCompact: () => {}, checkFirstTask: () => { looked++; } });
  inner.checkWaiting();
  inner.live.clear();
  assert.equal(looked, 1);
});

test('a message waiting for a session that hangs in its first turn does not keep its manager from being told', () => {
  const t = setup();
  t.task();
  t.store.addInbox('s', 'manager:mgr', 'Are you there?');
  t.session.checkFirstTask(later(SLOW_AFTER_MS));
  assert.equal(t.pushed.length, 1);
  assert.match(t.told()[0]!, /has not said a word/);
});

test('what the person adds to an empty first turn goes in again with it, and the start-reading list is owed again', async () => {
  const t = setup();
  t.session.send('Fix the door.');
  await t.prompt('Fix the door.');
  t.session.send('And the window.');
  t.feed(EMPTY);
  const owed = () => (t.session as unknown as { startReadingPending: boolean }).startReadingPending;
  assert.equal(owed(), false);
  t.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.equal(t.pushed.at(-1), 'Fix the door.\n\nAnd the window.');
  assert.equal(owed(), true);
});

test('a second message a usage stop holds after an empty first turn is kept, not replaced by the second try', () => {
  const t = setup();
  t.session.send('Fix the door.');
  t.feed(EMPTY);
  t.gate.hold = { kind: 'five_hour', percent: 95, since: 0, resetsAt: null };
  t.session.send('And the window.');
  t.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.deepEqual(t.store.heldMessages('s'), ['And the window.']);
  assert.deepEqual(t.pushed, ['Fix the door.']);
  t.gate.hold = null;
  t.session.releaseHeld();
  assert.deepEqual(t.pushed, ['Fix the door.', 'And the window.']);
  // Nothing waits any more: the second try does come, with both.
  t.feed(EMPTY);
  t.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.equal(t.pushed.at(-1), 'Fix the door.\n\nAnd the window.');
});

test('a first message with an image goes in again with its image', () => {
  const t = setup();
  t.session.send('What is this?', false, ['door.png']);
  t.feed(EMPTY);
  t.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.deepEqual(t.pushed, ['What is this?', 'What is this?']);
  assert.deepEqual(t.images, [['door.png'], ['door.png']]);
});

test('a clear and a stop end the watch; a restart by Ledung itself keeps it', async () => {
  const cleared = setup();
  cleared.task();
  cleared.feed(EMPTY);
  assert.ok(cleared.store.firstTask('s'));
  cleared.store.addInbox('s', 'clear:10:mgr', '');
  cleared.store.updateSession('s', { clearDue: Date.now() - 1 });
  cleared.session.deliver();
  assert.equal(cleared.pushed.at(-1), '/clear');
  assert.equal(cleared.store.firstTask('s'), null);

  for (const restart of [false, true]) {
    const t = setup();
    (t.session as unknown as { q: unknown }).q = { close: () => {} };
    t.task();
    t.feed(EMPTY);
    (t.session as unknown as { input: unknown }).input = { close: () => {}, push: () => {} };
    await t.session.stop('Stopped.', { restart });
    assert.equal(!!t.store.firstTask('s'), restart);
    t.store.updateSession('s', { status: 'starting' });
    t.live({ resume: 'c' }).session.checkFirstTask(later(AGAIN_AFTER_MS));
    assert.equal(t.pushed.length, restart ? 2 : 1);
  }
});

test('thinking counts as having begun', () => {
  const t = setup();
  t.task();
  t.feed({ type: 'system', subtype: 'thinking_tokens' });
  t.session.checkFirstTask(later(SLOW_AFTER_MS));
  assert.deepEqual([t.pushed.length, t.told().length], [1, 0]);
});

test('a session waiting in the line, paused or at a permission prompt is neither told about nor given its task twice', () => {
  const t = setup();
  t.gate.open = false;
  t.task();
  assert.equal(t.status(), 'queued');
  t.session.checkFirstTask(later(2 * SLOW_AFTER_MS));
  assert.deepEqual([t.pushed.length, t.told().length], [0, 0]);
  t.gate.open = true;
  t.session.deliver();
  assert.equal(t.pushed.length, 1);
  t.pending.set('perm', { toolName: 'Bash', input: {} });
  t.session.checkFirstTask(later(2 * SLOW_AFTER_MS));
  assert.deepEqual([t.pushed.length, t.told().length], [1, 0]);
  t.pending.clear();
  t.store.updateSession('s', { paused: true });
  t.session.checkFirstTask(later(2 * SLOW_AFTER_MS));
  assert.deepEqual([t.pushed.length, t.told().length], [1, 0]);
  // The probe does see it once nothing holds it.
  t.store.updateSession('s', { paused: false });
  t.session.checkFirstTask(later(2 * SLOW_AFTER_MS));
  assert.equal(t.told().length, 1);
});

test('the second try waits in the line as any message, and goes in once', () => {
  const t = setup();
  t.task();
  t.feed(EMPTY);
  t.gate.open = false;
  t.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.equal(t.status(), 'queued');
  t.session.checkFirstTask(later(2 * AGAIN_AFTER_MS));
  assert.equal(t.pushed.length, 1);
  t.gate.open = true;
  t.session.deliver();
  assert.equal(t.pushed.length, 2);
});

test("the person's first message goes in again as they wrote it; an interrupted one and a slash command do not", async () => {
  const again = setup();
  again.session.send('Fix the door.');
  again.feed(EMPTY);
  again.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.deepEqual(again.pushed, ['Fix the door.', 'Fix the door.']);

  const stopped = setup();
  stopped.session.send('Fix the door.');
  await stopped.session.interrupt();
  stopped.feed(EMPTY);
  stopped.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.equal(stopped.pushed.length, 1);

  const slash = setup();
  slash.session.send('/cost');
  slash.feed(EMPTY);
  slash.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.equal(slash.pushed.length, 1);
});

test('a Ledung restart keeps the watch; a resumed session has none', () => {
  const t = setup();
  t.task();
  t.feed(EMPTY);
  const after = t.live({ attachTo: 'pipe' });
  after.session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.equal(t.pushed.length, 2, 'given once more by the Ledung that came after');
  after.feed(EMPTY);
  t.live({ attachTo: 'pipe' }).session.checkFirstTask(later(AGAIN_AFTER_MS));
  assert.equal(t.pushed.length, 2, 'and not again after another restart');
  assert.equal(t.told().length, 1);

  const r = setup({ resume: 'c' });
  r.task();
  r.feed(INIT);
  r.feed(EMPTY);
  r.session.checkFirstTask(later(2 * SLOW_AFTER_MS));
  assert.deepEqual([r.pushed.length, r.told().length], [1, 0]);
});
