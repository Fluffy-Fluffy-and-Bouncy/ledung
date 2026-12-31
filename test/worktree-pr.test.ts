// A session that moved itself into a git worktree with EnterWorktree has that worktree's branch and pull request, so it
// and its manager are told when the checks finish (issue #902). Ledung's own session manager, sessions and poll run here
// on a real git repository; only the agent (its messages are given to the session directly) and `gh` are stand-ins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.ts';
import type { Runner } from '../src/runners/runner.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import type { GhAnswer, PullRequestPoller } from '../src/sessions/pr-poll.ts';
import { Session } from '../src/sessions/session.ts';
import type { SessionInfo } from '../src/shared/protocol.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { removeTemp } from './temp.ts';

/** Far off, so the faked budget never expires. */
const RESET_AT = Date.parse('2099-01-01T00:00:00Z');
const BRANCH = 'agent/x';

function world(t: { after(fn: () => void): void }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-worktree-pr-')));
  t.after(() => removeTemp(root));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  // The project folder is on main, as it is for a worker Ledung starts; the worktree's branch is pushed.
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'first');
  git('remote', 'add', 'origin', 'https://github.com/acme/app.git');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  const worktree = path.join(root, '.claude', 'worktrees', 'x');
  git('worktree', 'add', '-q', '-b', BRANCH, worktree);
  git('update-ref', `refs/remotes/origin/${BRANCH}`, 'HEAD');

  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ projects: [{ name: 'p', runner: 'local', path: root }] }), store, () => {}));
  const inner = manager as unknown as {
    project(name: string): unknown;
    sessionOptions(project: unknown, info: SessionInfo): { runner: Runner };
    live: Map<string, unknown>;
    folderNow(id: string): Promise<string>;
    pullRequests: PullRequestPoller;
  };
  const poller = inner.pullRequests;

  /** What GitHub has: one pull request, on the worktree's branch. */
  let checks = 'PENDING';
  const pull = () => ({
    number: 7, title: 'PR 7', state: 'OPEN', isDraft: false, url: 'https://github.com/acme/app/pull/7', headRepositoryOwner: { login: 'acme' },
    commits: { nodes: [{ commit: { oid: 'c1', statusCheckRollup: { state: checks, contexts: { nodes: [] } } } }] },
  });
  const ghApi = async (args: string[], input: string | null): Promise<GhAnswer> => {
    if (args[0] === 'rate_limit') return { ok: true, stdout: JSON.stringify({ resources: { graphql: { remaining: 4500, limit: 5000, reset: RESET_AT / 1000 } } }) };
    const repository: Record<string, unknown> = {};
    for (const [, alias, ref] of (JSON.parse(input!).query as string).matchAll(/\b(r\d+):ref\(qualifiedName:"refs\/heads\/([^"]+)"\)/g)) {
      repository[alias!] = { associatedPullRequests: { nodes: ref === BRANCH ? [pull()] : [] } };
    }
    return { ok: true, stdout: JSON.stringify({ data: { rateLimit: { remaining: 4000, limit: 5000, resetAt: new Date(RESET_AT).toISOString() }, repository } }) };
  };

  store.createSession({ id: 'mgr', project: 'p', runner: 'local', title: 'Manager: p', parentId: null, permissionMode: 'default', role: 'manager' });
  store.updateSession('mgr', { status: 'idle' });
  // The manager only takes what it is told: it stays in its inbox.
  inner.live.set('mgr', { deliver: () => {}, showPullRequest: () => {} });
  const info = store.createSession({ id: 'w', project: 'p', runner: 'local', title: 'worker', parentId: 'mgr', permissionMode: 'default' });
  const options = inner.sessionOptions(inner.project('p'), info);
  options.runner.ghApi = ghApi;
  const session = new Session({ info, ...options } as ConstructorParameters<typeof Session>[0]);
  // What it is told stays in its inbox too: there is no agent to hand it to.
  session.deliver = () => {};
  inner.live.set('w', session);
  t.after(() => poller.forget('w'));

  let calls = 0;
  const shown = () => { const s = store.getSession('w')!; return { branch: s.branch, pr: s.pr?.number ?? null }; };
  return {
    git, worktree, shown, store, manager, session, runner: options.runner, folderNow: () => inner.folderNow('w'),
    /** A long history after what the session did so far. */
    longHistory() { for (let i = 0; i < 2000; i++) store.addMessage('w', 'sdk', { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'working' }] } }); },
    /** The session calls a tool and gets its answer. */
    tool(name: string, input: Record<string, unknown>, result: string, isError = false) {
      const id = `toolu_${++calls}`;
      store.addMessage('w', 'sdk', { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name, input }] } });
      store.addMessage('w', 'sdk', { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, content: result, is_error: isError }] } });
    },
    /** A turn ends, and the branch Ledung then shows is `branch`. */
    async turnEnds(branch: string) {
      (session as unknown as { onMessage(m: unknown): void }).onMessage({ type: 'result', subtype: 'success', num_turns: 1, is_error: false });
      for (let i = 0; i < 200 && shown().branch !== branch; i++) await new Promise((r) => setTimeout(r, 25));
      assert.equal(shown().branch, branch);
    },
    /** One round of the poll, with the checks as they are on GitHub now. */
    async look(state = checks) {
      checks = state;
      await poller.run('all');
    },
    /** What `id` was told about checks. */
    told: (id: string) => store.undeliveredInbox(id).map((i) => i.text).filter((x) => /checks (passed|failed)/.test(x)),
  };
}

type World = ReturnType<typeof world>;
/** The answer as Claude Code 2.1.358 words it, with the path and the branch in curly quotes. */
const enter = (w: World) => w.tool('EnterWorktree', { name: 'x' }, `Created worktree at “${w.worktree}” on branch “${BRANCH}”. The session is now working in the worktree.`);

test("#902: a session that entered a worktree shows its branch and pull request, and it and its manager are told once when the checks finish", async (t) => {
  const w = world(t);
  await w.turnEnds('main');
  await w.look();
  assert.deepEqual(w.shown(), { branch: 'main', pr: null }, 'where it was started');
  enter(w);
  await w.turnEnds(BRANCH);
  await w.look('PENDING');
  assert.deepEqual(w.shown(), { branch: BRANCH, pr: 7 });
  assert.deepEqual(w.told('mgr'), []);
  await w.look('SUCCESS');
  await w.look('SUCCESS');
  assert.deepEqual(w.told('mgr'), ['Ledung: PR #7: checks passed. It is the pull request of session "worker" (w).']);
  assert.deepEqual(w.told('w'), ['Ledung: PR #7: checks passed. Your manager is told too.']);
});

test('#902: a worktree entered during a long turn is followed by the poll, before the turn ends', async (t) => {
  const w = world(t);
  await w.turnEnds('main');
  await w.look('PENDING');
  assert.equal(w.shown().pr, null);
  enter(w);
  await w.look('PENDING');
  assert.equal(w.shown().pr, 7);
  await w.look('FAILURE');
  assert.equal(w.told('mgr').length, 1);
  assert.match(w.told('mgr')[0]!, /^Ledung: PR #7: checks failed/);
});

test('#902: after ExitWorktree the branch of the folder it was started in is read again', async (t) => {
  const w = world(t);
  enter(w);
  await w.turnEnds(BRANCH);
  await w.look();
  assert.deepEqual(w.shown(), { branch: BRANCH, pr: 7 });
  w.tool('ExitWorktree', { action: 'keep' }, 'Exited worktree.');
  await w.turnEnds('main');
  await w.look('SUCCESS');
  assert.deepEqual(w.shown(), { branch: 'main', pr: null });
  assert.deepEqual(w.told('mgr'), [], 'no longer its pull request');
});

test('#902: a refused ExitWorktree or EnterWorktree leaves the session in the worktree it is in', async (t) => {
  const w = world(t);
  enter(w);
  // Claude Code refuses this once the worktree is on another branch, as a worker's is.
  w.tool('ExitWorktree', { action: 'remove' }, 'The worktree is now on another branch. Confirm with the user, then re-invoke.', true);
  await w.turnEnds(BRANCH);
  await w.look('PENDING');
  assert.deepEqual(w.shown(), { branch: BRANCH, pr: 7 });
  w.tool('EnterWorktree', { name: 'y' }, 'Already in a worktree session.', true);
  await w.turnEnds(BRANCH);
  await w.look('SUCCESS');
  assert.deepEqual(w.shown(), { branch: BRANCH, pr: 7 });
  assert.equal(w.told('mgr').length, 1);
});

test('#902: once the worktree is removed the branch of the folder it was started in is read again', async (t) => {
  const w = world(t);
  enter(w);
  await w.turnEnds(BRANCH);
  await w.look();
  assert.deepEqual(w.shown(), { branch: BRANCH, pr: 7 });
  w.git('worktree', 'remove', '--force', w.worktree);
  // Removed while the session waits: the next round of the poll sees it, with no turn in between.
  await w.look();
  assert.equal(w.shown().pr, null);
  await w.turnEnds('main');
});

/** How many turns others had from the start of `work` until it looked up the session's folder. */
async function turnsBeforeLookup(w: World, work: () => Promise<unknown>): Promise<number> {
  let turns = 0;
  let going = true;
  let atLookup: number | null = null;
  const lookup = w.store.lastToolCall;
  w.store.lastToolCall = (...args) => { atLookup ??= turns; return lookup.apply(w.store, args); };
  const others = (async () => { while (going) { turns++; await new Promise((r) => setImmediate(r)); } })();
  try {
    await work();
  } finally {
    going = false;
    await others;
    w.store.lastToolCall = lookup;
  }
  assert.ok(atLookup !== null, 'the folder was looked up');
  return atLookup;
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
for (const [what, look] of [
  ['the branch and the poll look for the worktree', (w: World) => w.folderNow()],
  ['the Files pane asks for its folders', (w: World) => w.manager.paneFolders('w')],
  ['the Files pane lists a folder', (w: World) => w.manager.listFolder('w', 'session', '')],
  ['the Files pane shows the changes', (w: World) => w.manager.changes('w')],
  ['the Files pane opens a file', (w: World) => w.manager.readFile('w', 'a.md', 'session')],
  ['the Files pane opens an image', (w: World) => w.manager.readImage('w', 'a.png', 'session')],
  ['the Files pane opens a 3D model', (w: World) => w.manager.readModel('w', 'a.obj', 'session')],
  ['the Files pane opens a PDF', (w: World) => w.manager.readPdf('w', 'a.pdf', 'session')],
] as const) {
  test(`#929: with a long history, others get their turn while ${what}`, async (t) => {
    const w = world(t);
    // Only in the worktree, so opening one also shows that the worktree was found.
    for (const [name, bytes] of [['a.md', 'x'], ['a.png', PNG], ['a.obj', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'], ['a.pdf', '%PDF-1.4\n%%EOF\n']] as const) fs.writeFileSync(path.join(w.worktree, name), bytes);
    enter(w);
    w.longHistory();
    const first = await turnsBeforeLookup(w, () => look(w));
    assert.ok(first >= 30, `others had ${first} turns`);
    assert.equal(await w.folderNow(), w.worktree);
    const again = await turnsBeforeLookup(w, () => look(w));
    assert.ok(again < 10, `the second look reads nothing again, yet it took ${again} turns`);
  });
}

test('#929: a session stopped while its long history is read starts no git in its folder afterwards', async (t) => {
  const w = world(t);
  enter(w);
  // Its agent, as far as a stop needs one.
  const inner = w.session as unknown as { agent: unknown; prSource(): { gitState(): Promise<unknown> }; refreshBranch(): void; branchReads: Set<Promise<unknown>> };
  inner.agent = { close: () => {} };
  let gits = 0;
  const { gitState, currentBranch } = w.runner;
  w.runner.gitState = (folder) => { gits++; return gitState.call(w.runner, folder); };
  w.runner.currentBranch = (folder) => { gits++; return currentBranch.call(w.runner, folder); };
  /** Both lookups, as after a turn and in a round of the poll. */
  const look = () => {
    inner.refreshBranch();
    return Promise.all([inner.prSource().gitState(), ...inner.branchReads]);
  };
  assert.ok((await look())[0]);
  assert.equal(gits, 2, 'a session that runs does start them');

  // From here its history takes until the test says so.
  let done = () => {};
  const reading = new Promise<void>((resolve) => { done = resolve; });
  const read = w.store.readToolCalls;
  w.store.readToolCalls = async (...args) => { await reading; return read.apply(w.store, args); };
  const looking = look();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let stopped = false;
  const stop = w.session.stop().then(() => { stopped = true; });
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  assert.equal(stopped, false, 'the stop waits for them first');
  // It gives up after 5 s; the clock here moves by hand.
  for (let i = 0; i < 100 && !stopped; i++) {
    t.mock.timers.tick(1000);
    await new Promise((r) => setImmediate(r));
  }
  await stop;
  assert.equal(w.store.getSession('w')!.status, 'ended');
  done();
  assert.equal((await looking)[0], null);
  assert.equal(gits, 2, 'and one that was stopped starts no more');
});
