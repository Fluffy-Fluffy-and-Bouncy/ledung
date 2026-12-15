// A side chat's note to the asker (issue #575, design point 6): the turn the note starts by itself doesn't wake the
// asker's manager; the turns after it do, as any turn does (fix round 1 of #575, acceptance check 10).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { Management } from '../src/sessions/management.ts';
import { Session } from '../src/sessions/session.ts';
import { quiet } from '../src/sessions/idle.ts';

function setup() {
  const store = new Store(openDatabase(':memory:'));
  const woken: string[] = [];
  const management = new Management({
    store, userName: 'Simon', publish: () => {}, wake: (id) => { woken.push(id); }, resume: async () => {},
    startSession: async () => { throw new Error('not used'); },
    stopSession: async () => {}, archiveSession: () => {}, projectNames: () => ['p'], decidePermission: () => true,
    machine: () => ({ at: 0, cpus: 8, cores: 1, memTotal: 16e9, memUsed: 8e9, docker: null, sessions: {}, working: 1, line: [] }),
    setPriority: () => {}, setPaused: () => {}, handoffProblem: () => null, shotPath: (_id, file) => file,
    projects: () => [], addProject: () => { throw new Error('not used'); }, createProject: async () => { throw new Error('not used'); },
    ensureManager: async () => { throw new Error('not used'); },
  });
  store.createSession({ id: 'mgr', project: 'p', runner: 'local', title: 'Manager', parentId: null, permissionMode: 'default', role: 'manager' });
  const info = store.createSession({ id: 's', project: 'p', runner: 'local', title: 'Worker', parentId: 'mgr', permissionMode: 'default' });
  const session = new Session({
    info, store, publish: () => {}, userName: 'Simon', management,
    runner: { cwd: '.', currentBranch: async () => null } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
  });
  const s = session as unknown as { q: unknown; onMessage(m: unknown): void };
  s.q = {};
  store.updateSession('s', { status: 'idle' });
  const feed = (m: unknown) => s.onMessage(m);
  const turn = (reply: string) => {
    feed({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: reply }] } });
    feed({ type: 'result', subtype: 'success', num_turns: 1 });
  };
  const told = () => store.undeliveredInbox('mgr').filter((i) => /finished a turn/.test(i.text));
  return { store, session, turn, told, woken, status: () => store.getSession('s')!.status };
}

test('the turn a side chat\'s note starts doesn\'t wake the manager; the next turn does', () => {
  const { session, turn, told, woken, status } = setup();
  session.send('From Simon, after a side chat about your question #4:\n\nWait for my answer.', false, [], true);
  assert.equal(status(), 'running', 'the note went in');
  turn('OK, waiting.');
  assert.equal(status(), 'idle');
  assert.deepEqual(told(), [], 'no turn note for the manager');
  assert.deepEqual(woken, [], 'the manager is not woken');

  session.send('Now carry on.');
  turn('Carried on.');
  assert.equal(told().length, 1, 'an ordinary message\'s turn tells the manager');
  assert.deepEqual(woken, ['mgr']);
});

test('a note that joins a turn already running leaves that turn as it was', () => {
  const { session, turn, told, woken } = setup();
  session.send('Do the work.');
  session.send('From Simon, after a side chat about your question #4:\n\nAlso this.', false, [], true);
  turn('Done.');
  assert.equal(told().length, 1);
  assert.deepEqual(woken, ['mgr']);
});

test("a message typed during a note's turn makes it an ordinary turn, which tells the manager (code review of #575)", () => {
  const { session, turn, told, woken } = setup();
  session.send('From Simon, after a side chat about your question #4:\n\nWait for my answer.', false, [], true);
  session.send('And look at the tests meanwhile.');
  turn('Looked.');
  assert.equal(told().length, 1);
  assert.deepEqual(woken, ['mgr']);
});

test('a note held with something else for the same turn wakes the manager as usual', () => {
  const { store, session, turn, told, woken } = setup();
  // Paused: what is sent waits, so the note and the person's message go in as one turn.
  store.updateSession('s', { paused: true });
  session.send('From Simon, after a side chat about your question #4:\n\nWait.', false, [], true);
  session.send('And look at the tests.');
  store.updateSession('s', { paused: false });
  session.deliver();
  turn('Looked.');
  assert.equal(told().length, 1);
  assert.deepEqual(woken, ['mgr']);
});

test("Ledung's own notes waiting for the note's turn keep it quiet (acceptance round 2 of #575)", () => {
  const { store, session, turn, told, woken } = setup();
  store.addInbox('s', quiet('ledung'), "Ledung's instructions to you changed (6.24.0): …");
  store.addInbox('s', 'ledung', 'Ledung allows `npm test` only as exactly `npm run check`. Ask for that command, as it is.');
  session.send('From Simon, after a side chat about your question #4:\n\nWait for my answer.', false, [], true);
  assert.deepEqual(store.undeliveredInbox('s'), [], 'the notes went in with the note');
  turn('Noted.');
  assert.deepEqual(told(), [], 'no turn note for the manager');
  assert.deepEqual(woken, []);

  session.send('Now carry on.');
  turn('Carried on.');
  assert.equal(told().length, 1, 'the next turn tells the manager as usual');
});

test("a manager's message waiting for the note's turn wakes the manager as usual", () => {
  const { store, session, turn, told, woken } = setup();
  store.addInbox('s', quiet('ledung'), "Ledung's instructions to you changed (6.24.0): …");
  store.addInbox('s', 'manager:mgr', 'Also run the tests.');
  session.send('From Simon, after a side chat about your question #4:\n\nWait for my answer.', false, [], true);
  assert.deepEqual(store.undeliveredInbox('s'), []);
  turn('Ran them.');
  assert.equal(told().length, 1);
  assert.deepEqual(woken, ['mgr']);
});
