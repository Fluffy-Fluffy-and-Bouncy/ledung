// When Ledung's connection to a session host fails for a reason it knows (the host could not listen, or something other
// than the session's host answered), the session ends with that reason on its page, not a generic one
// (Fluffy-Fluffy-and-Bouncy/Project-Ledung#502).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { Management } from '../src/sessions/management.ts';
import { Session } from '../src/sessions/session.ts';

function setup() {
  const store = new Store(openDatabase(':memory:'));
  const management = new Management({
    store, userName: 'Martin', publish: () => {}, wake: () => {}, resume: async () => {},
    startSession: async () => { throw new Error('not used'); },
    stopSession: async () => {}, archiveSession: () => {}, projectNames: () => ['p'], decidePermission: () => true,
    machine: () => ({ at: 0, cpus: 8, cores: 1, memTotal: 16e9, memUsed: 8e9, docker: null, sessions: {}, working: 1, line: [] }),
    setPriority: () => {}, setPaused: () => {}, handoffProblem: () => null, shotPath: (_id, file) => file,
    projects: () => [], addProject: () => { throw new Error('not used'); }, createProject: async () => { throw new Error('not used'); },
    ensureManager: async () => { throw new Error('not used'); },
  });
  const info = store.createSession({ id: 's', project: 'p', runner: 'local', title: 'Worker', parentId: null, permissionMode: 'default' });
  const published: unknown[] = [];
  const session = new Session({
    info, store, publish: (e) => published.push(e), userName: 'Martin', management, workflow: null, secrets: null,
    runner: { kind: 'local', cwd: '.', currentBranch: async () => null, launchSpec: () => ({}) } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    codex: { settings: () => ({ enabled: true }) as never, lockedFolders: () => [] },
  });
  store.updateSession('s', { status: 'running' });
  return { store, session, published };
}

/** The agent's messages end with the error the SDK gives for a process that failed. */
const failing = (message: string) => ({
  messages: { [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error(message)) }) },
});

/** Runs the session's read loop over a connection in the given state, and returns what the session ended with. */
async function endWith(connection: { failure: string | null; exitInfo: null }): Promise<{ reason: string | null; events: string[] }> {
  const t = setup();
  const priv = t.session as unknown as { connection: unknown; readLoop(agent: unknown): Promise<void> };
  priv.connection = connection;
  await priv.readLoop(failing('Claude Code process exited with code 1'));
  const info = t.store.getSession('s')!;
  assert.equal(info.status, 'ended');
  const events = t.store.listMessages('s').filter((m) => m.kind === 'event').map((m) => (m.data as { text: string }).text);
  return { reason: info.endReason ?? null, events };
}

test("a host that could not listen ends the session with that reason on its page", async () => {
  const failure = 'The session host could not listen for Ledung, so the session did not start. Its log in the hosts folder says why.';
  const { reason, events } = await endWith({ failure, exitInfo: null });
  assert.equal(reason, failure);
  assert.ok(events.includes(failure), events.join('\n'));
});

// The same read loop where the connection knows no reason: the generic one, so the test above is the failure's doing.
test('a connection that ends with no known reason keeps the generic one', async () => {
  const { reason } = await endWith({ failure: null, exitInfo: null });
  assert.equal(reason, "The session's host stopped unexpectedly: Claude Code process exited with code 1");
});
