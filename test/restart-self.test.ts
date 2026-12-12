// restart_self (issue #597): a manager restarts itself once its turn ends, with the clear's countdown the person can
// cancel, and the note it left delivered in the resumed conversation. Managers only (Martin, Ledung question #2353).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { Management } from '../src/sessions/management.ts';
import { Session } from '../src/sessions/session.ts';
import { CONTEXT_TOOLS, LEDUNG_TOOLS, ledungTools, type ManagerHandlers, type ToolHandlers } from '../src/sessions/tools.ts';

function setup() {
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
  const restarted: string[] = [];
  const pushed: string[] = [];
  /** The manager's session, as if start() had connected; `restart` left out: a gate with no restart. */
  const managerSession = (withRestart = true) => {
    const session = new Session({
      info: store.getSession('mgr')!, store, publish: () => {}, userName: 'Simon', management,
      runner: { cwd: '.', currentBranch: async () => null } as never,
      gate: { mayStart: () => true, started: () => {}, ended: () => {}, ...(withRestart ? { restart: (id: string) => restarted.push(id) } : {}) },
    });
    const s = session as unknown as { q: unknown; input: { push(t: string): void } };
    s.q = {};
    s.input = { push: (t: string) => pushed.push(t) };
    store.updateSession('mgr', { status: 'idle' });
    return session;
  };
  const events = () => store.listMessages('mgr', { limit: 100 }).filter((m) => m.kind === 'event').map((m) => m.data.text as string);
  /** What Ledung delivered to the manager, each delivery whole (its inbox items go in as context). */
  const delivered = () => store.listMessages('mgr', { limit: 100 }).filter((m) => m.kind === 'user').map((m) => JSON.stringify(m.data));
  return { store, management, managerSession, restarted, pushed, events, delivered };
}

test('restart_self: a worker is refused with a reason and nothing is queued; a manager gets the restart and its note', () => {
  const { store, management } = setup();
  assert.throws(() => management.restartSelf('s', 'Go on.'), /Refused: only a manager can restart itself\. Ask your manager, who can stop and resume you/);
  assert.equal(store.undeliveredInbox('s').length, 0, 'nothing queued for the worker');
  assert.match(management.restartSelf('mgr', 'Start the Codex worker.', 5), /You are restarted after this turn ends, then your note arrives\. Simon gets 10 s to cancel it/);
  const [restart, note] = store.undeliveredInbox('mgr');
  assert.equal(restart!.source, 'restart:10:mgr', 'the countdown is never under 10 s');
  assert.equal(note!.source, 'clear-note');
  assert.match(note!.text, /^You were restarted at your own request \(restart_self\).*Your note to yourself:\n\nStart the Codex worker\.$/s);
});

test('restart_self with no note still leaves the "restarted at your own request" message', () => {
  const { store, management } = setup();
  management.restartSelf('mgr');
  const [restart, note] = store.undeliveredInbox('mgr');
  assert.equal(restart!.source, 'restart:30:mgr', 'the default countdown');
  assert.match(note!.text, /^You were restarted at your own request \(restart_self\)/);
  assert.doesNotMatch(note!.text, /note to yourself/);
});

test('one restart, clear or compact at a time', async () => {
  const { management } = setup();
  await management.clearSession('mgr', undefined);
  assert.match(management.restartSelf('mgr'), /A clear of your session is already waiting/);
  const other = setup();
  other.management.restartSelf('mgr');
  assert.match(await other.management.clearSession('mgr', undefined), /A restart of "Manager" is already waiting/);
  assert.match(await other.management.compactSession('mgr', undefined), /A restart of "Manager" is already waiting/);
  assert.match(other.management.restartSelf('mgr'), /A restart of your session is already waiting/);
});

test('the restart waits for what came before it, counts down for the page, then hands the session to the gate; the note waits for the resume', () => {
  const { store, management, managerSession, restarted, pushed, events, delivered } = setup();
  const session = managerSession();
  store.addInbox('mgr', 'ledung', 'Earlier news.');
  management.restartSelf('mgr', 'Carry on.');
  session.deliver();
  assert.equal(pushed.length, 1, 'what waited first is delivered first');
  assert.deepEqual(delivered().map((d) => [d.includes('Earlier news.'), d.includes('Carry on.')]), [[true, false]], 'alone, without the note');
  assert.equal(store.getSession('mgr')!.clearDue, null, 'no countdown while that turn runs');
  store.updateSession('mgr', { status: 'idle' });
  session.deliver();
  const counting = store.getSession('mgr')!;
  assert.ok(counting.clearDue != null && counting.clearDue > Date.now(), 'the countdown runs');
  assert.equal(counting.clearKind, 'restart', 'the page shows it as a restart');
  assert.match(events().at(-1)!, /Restart requested by the session itself\. Restarting in 30 s; Cancel keeps it running as it is\./);
  assert.deepEqual(restarted, [], 'nothing before the countdown is over');
  store.updateSession('mgr', { clearDue: Date.now() - 1 });
  session.deliver();
  assert.deepEqual(restarted, ['mgr'], 'the gate restarts it');
  assert.equal(pushed.length, 1, 'nothing typed into the old process');
  const after = store.getSession('mgr')!;
  assert.equal(after.clearDue, null);
  assert.equal(after.clearKind, null);
  assert.deepEqual(store.undeliveredInbox('mgr').map((i) => i.source), ['clear-note'], 'the note waits for the resumed process');
});

test('the person cancels the countdown: the restart and its note are dropped and the manager is told', () => {
  const { store, management, managerSession, restarted, pushed, events, delivered } = setup();
  const session = managerSession();
  management.restartSelf('mgr', 'Carry on.');
  session.deliver();
  assert.equal(store.getSession('mgr')!.clearKind, 'restart', 'a restart was counting down');
  assert.ok(session.cancelClear('Simon'));
  assert.equal(store.getSession('mgr')!.clearDue, null);
  assert.equal(store.getSession('mgr')!.clearKind, null);
  assert.match(events().at(-1)!, /Restart cancelled by Simon; the session keeps running as it is\./);
  assert.equal(pushed.length, 1, 'the cancel is delivered');
  assert.equal(delivered().length, 1);
  assert.match(delivered()[0]!, /Simon cancelled the restart you asked for; your session keeps running as it is\./);
  assert.doesNotMatch(delivered()[0]!, /Carry on\./, 'the note is dropped with the restart');
  assert.deepEqual(restarted, []);
  assert.equal(session.cancelClear('Simon'), false, 'nothing left to cancel');
});

test('a restart asked before this process was launched is already done: no second restart, the note arrives', async () => {
  const { store, management, managerSession, restarted, pushed, events, delivered } = setup();
  management.restartSelf('mgr', 'Carry on.');
  // The person stopped and resumed it meanwhile: a new process, launched after the request.
  await new Promise((r) => setTimeout(r, 5));
  const session = managerSession();
  store.updateSession('mgr', { clearDue: Date.now() - 1 });
  session.deliver();
  assert.deepEqual(restarted, []);
  assert.ok(events().includes('Restart not needed: the session was started again since it asked.'));
  assert.equal(pushed.length, 1, 'the note is delivered');
  assert.equal(delivered().length, 1);
  assert.match(delivered()[0]!, /You were restarted at your own request.*Carry on\./s);
});

test('restart_self is a manager tool only, never offered to a working session, and never to a subagent', () => {
  const handlers = (role: 'manager' | 'session'): ToolHandlers => ({
    userName: 'Pat', role, asksWhom: role === 'manager' ? 'Pat' : 'your manager "M"',
    ask: () => { throw new Error('not called'); }, withdraw: () => '',
    manager: role === 'manager' ? (new Proxy({}, { get: () => () => '' }) as ManagerHandlers) : undefined,
    self: { compact: () => '', clear: () => '' },
  });
  const names = (role: 'manager' | 'session') => ledungTools(handlers(role)).tools.map((t) => t.name);
  assert.ok(names('manager').includes('restart_self'));
  assert.ok(!names('session').includes('restart_self'));
  assert.ok(names('session').includes('clear_self'), "a working session's tools were listed");
  assert.ok(LEDUNG_TOOLS.includes('mcp__ledung__restart_self'), 'no permission prompt of its own');
  assert.ok(CONTEXT_TOOLS.includes('mcp__ledung__restart_self'), 'the main session only');
});

test('a "!" command running when the countdown ends: the restart waits for it, then goes', () => {
  const { store, management, managerSession, restarted, events } = setup();
  const session = managerSession();
  management.restartSelf('mgr');
  const s = session as unknown as { shellRun: unknown };
  s.shellRun = { command: 'sleep 5', startedAt: Date.now(), run: {} };
  store.updateSession('mgr', { clearDue: Date.now() - 1 });
  session.deliver();
  session.deliver();
  assert.deepEqual(restarted, [], 'the command is not ended by a restart');
  assert.equal(events().filter((e) => e === 'The restart waits for the running "!" command to end.').length, 1, 'said once');
  assert.ok(store.undeliveredInbox('mgr').some((i) => i.source.startsWith('restart:')), 'the restart still waits');
  s.shellRun = null;
  session.deliver();
  assert.deepEqual(restarted, ['mgr'], 'it goes once the command has ended');
});
