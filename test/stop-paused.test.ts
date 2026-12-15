// Issue #217: stopping a paused session must not let the tool call the pause was holding run. The stop releases the
// wait so the turn can end; the held call is then refused, never allowed through while Claude Code shuts down.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { Management } from '../src/sessions/management.ts';
import { Session } from '../src/sessions/session.ts';

type Hold = { kind: 'five_hour'; percent: number; since: number; resetsAt: number | null } | null;

function setup(usageHold: () => Hold = () => null) {
  const db = openDatabase(':memory:');
  const store = new Store(db);
  const management = new Management({
    store, userName: 'Simon', publish: () => {}, wake: () => {}, resume: async () => {},
    startSession: async () => { throw new Error('not used'); },
    stopSession: async () => {}, archiveSession: () => {}, projectNames: () => ['p'], decidePermission: () => true,
    machine: () => ({ at: 0, cpus: 8, cores: 1, memTotal: 16e9, memUsed: 8e9, docker: null, sessions: {}, working: 1, line: [] }),
    setPriority: () => {}, setPaused: () => {}, handoffProblem: () => null, shotPath: (_id, file) => file,
    projects: () => [], addProject: () => { throw new Error('not used'); }, createProject: async () => { throw new Error('not used'); },
    ensureManager: async () => { throw new Error('not used'); },
  });
  store.createSession({ id: 's', project: 'p', runner: 'local', title: 'Reviewer', parentId: null, permissionMode: 'default' });
  db.prepare('UPDATE sessions SET status = ? WHERE id = ?').run('running', 's');
  const session = new Session({
    info: store.getSession('s')!, store, publish: () => {}, userName: 'Simon', management,
    runner: { cwd: '.', currentBranch: async () => null } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {}, usageHold: usageHold as never },
  });
  // A running query to stop: no host connection, so the stop ends at once (the real one waits for the host).
  (session as unknown as { q: { close(): void } }).q = { close: () => {} };
  return { store, session };
}

type HookOut = { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };

async function heldCall(session: Session): Promise<{ call: Promise<HookOut>; settled: () => boolean }> {
  const options = await session.claudeOptions({ onLine: () => {}, onStderr: () => {} });
  const preToolUse = options.hooks!.PreToolUse![0]!.hooks[0]!;
  (session as unknown as { beginTurn(trigger: string): void }).beginTurn('user');
  let done = false;
  const call = (preToolUse({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh pr comment 1 --body hi' } } as never, 'tu1', { signal: new AbortController().signal }) as Promise<HookOut>)
    .finally(() => { done = true; });
  await new Promise((r) => setTimeout(r, 50));
  return { call, settled: () => done };
}

test('a stopped paused session refuses the tool call the pause held; a resumed one lets it through', async () => {
  // Positive branch: the same held call, resumed instead of stopped, goes on to Ledung's usual checks (not refused).
  const resumed = setup();
  resumed.session.setPaused(true, 'Simon');
  const r = await heldCall(resumed.session);
  assert.equal(r.settled(), false, 'the pause holds the call');
  resumed.session.setPaused(false, 'Simon');
  const goes = await r.call;
  assert.notEqual(goes.hookSpecificOutput?.permissionDecision, 'deny', 'a resumed call is not refused');

  const stopped = setup();
  stopped.session.setPaused(true, 'Simon');
  const s = await heldCall(stopped.session);
  assert.equal(s.settled(), false, 'the pause holds the call');
  await stopped.session.stop('Stopped by the manager.', { endsWork: true });
  const out = await s.call;
  assert.equal(out.hookSpecificOutput?.permissionDecision, 'deny', 'the held call must never run');
  assert.equal(out.hookSpecificOutput?.permissionDecisionReason, 'The session is stopping.');
  assert.equal(stopped.store.getSession('s')!.status, 'ended');
});

test('a call held by a usage stop is refused too when the session is stopped', async () => {
  const hold: Hold = { kind: 'five_hour', percent: 95, since: 0, resetsAt: null };
  const { session } = setup(() => hold);
  const s = await heldCall(session);
  assert.equal(s.settled(), false, 'the usage stop holds the call');
  await session.stop('Stopped by the manager.', { endsWork: true });
  const out = await s.call;
  assert.equal(out.hookSpecificOutput?.permissionDecision, 'deny');
});
