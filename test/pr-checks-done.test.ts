// A session's manager is told once when its pull request's checks finish (issue #39), from the poll that already runs:
// the poller, Management and the store together, with git and gh faked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.ts';
import { quiet } from '../src/sessions/idle.ts';
import * as management from '../src/sessions/management.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import type { GhAnswer, GitState, PrSource, PullRequestPoller } from '../src/sessions/pr-poll.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { removeTemp } from './temp.ts';

/** Far off, so the faked budget never expires. */
const RESET_AT = Date.parse('2099-01-01T00:00:00Z');
const MAIN = `refs/remotes/origin/main ${'b'.repeat(40)} `;
/** git on `branch`, pushed or not. */
function git(branch: string, pushed = true): GitState {
  return {
    head: branch,
    config: 'remote.origin.url https://github.com/acme/app.git',
    refs: [`refs/remotes/origin/HEAD ${'b'.repeat(40)} refs/remotes/origin/main`, MAIN, ...(pushed ? [`refs/remotes/origin/${branch} ${'a'.repeat(40)} `] : [])].join('\n'),
  };
}

type Check = { name: string; status: string; conclusion: string | null } | { context: string; state: string };
const ran = (name: string, conclusion: string): Check => ({ name, status: 'COMPLETED', conclusion });
const runs = (name: string): Check => ({ name, status: 'IN_PROGRESS', conclusion: null });

/** The pull request GitHub answers with: its head commit, the rollup of its checks, and each check. */
const pr = (oid: string, rollup: string | null, checks: Check[] = [], state = 'OPEN') => ({
  number: 7, title: 'PR 7', state, isDraft: false, url: 'https://github.com/acme/app/pull/7', headRepositoryOwner: { login: 'acme' },
  commits: { nodes: [{ commit: { oid, statusCheckRollup: rollup === null ? null : { state: rollup, contexts: { nodes: checks } } } }] },
});

/** Ledung's real session manager, so its own wiring of the poll and of a wake-up is used. The live sessions are stand-ins that note each wake-up and take nothing, so what is told stays in the inboxes. */
function world(t: { after(fn: () => void): void }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-checks-')));
  t.after(() => removeTemp(root));
  const store = new Store(openDatabase(':memory:'));
  const config = parseConfig({ projects: [{ name: 'p', runner: 'local', path: root }] });
  const woken: string[] = [];
  const live = new Map<string, { showPullRequest(): void; deliver(): void }>();
  const open = () => {
    const manager = refuseRealSignInStores(new SessionManager(config, store, () => {})) as unknown as { pullRequests: PullRequestPoller; live: typeof live };
    for (const [id, s] of live) manager.live.set(id, s);
    return manager;
  };
  let manager = open();
  let poller = manager.pullRequests;
  const make = (id: string, role: 'session' | 'manager', parentId: string | null) => {
    store.createSession({ id, project: 'p', runner: 'local', title: `title-${id}`, parentId, permissionMode: 'default', role });
    store.updateSession(id, { status: role === 'manager' ? 'idle' : 'running' });
    live.set(id, { showPullRequest: () => {}, deliver: () => { woken.push(id); } });
    manager.live.set(id, live.get(id)!);
  };
  make('mgr', 'manager', null);
  make('w1', 'session', 'mgr');
  const gh = { answer: pr('c1', 'PENDING') as unknown, calls: [] as string[], state: git('agent/x') };
  const source: PrSource = {
    ghScope: 'local',
    gitState: async () => gh.state,
    async ghApi(args, input): Promise<GhAnswer> {
      gh.calls.push(args[0]!);
      if (args[0] === 'rate_limit') return { ok: true, stdout: JSON.stringify({ resources: { graphql: { remaining: 4500, limit: 5000, reset: RESET_AT / 1000 } } }) };
      const query = JSON.parse(input!).query as string;
      // As GitHub, the fake gives only what was asked for: without these there is no commit and no name to tell.
      assert.match(query, /commit\{oid statusCheckRollup\{contexts\(first:100\)\{nodes\{\.\.\. on CheckRun\{name status conclusion\} \.\.\. on StatusContext\{context state\}\}\}\}\}/);
      const repository: Record<string, unknown> = {};
      for (const m of query.matchAll(/\b(r\d+):/g)) repository[m[1]!] = { associatedPullRequests: { nodes: gh.answer ? [gh.answer] : [] } };
      return { ok: true, stdout: JSON.stringify({ data: { rateLimit: { remaining: 4000, limit: 5000, resetAt: new Date(RESET_AT).toISOString() }, repository } }) };
    },
  };
  const watched = ['w1'];
  const watch = (id: string) => {
    if (!watched.includes(id)) watched.push(id);
    poller.watch(id, source);
  };
  watch('w1');
  t.after(() => { for (const id of watched) poller.forget(id); });
  return {
    store, gh, make, watch,
    /** The sessions woken so far, in order. */
    woken,
    /** GitHub now answers with this, and one round of the poll runs. */
    async look(answer: unknown) {
      gh.answer = answer;
      await poller.run('all');
    },
    restart() {
      for (const id of watched) poller.forget(id);
      manager = open();
      poller = manager.pullRequests;
      for (const id of watched) poller.watch(id, source);
    },
    told: (id: string) => store.undeliveredInbox(id).map((i) => i.text),
  };
}

test('#39: running, then passed: the manager is told once, however often the poll looks, with no added GitHub call', async (t) => {
  const w = world(t);
  await w.look(pr('c1', 'PENDING', [runs('build')]));
  assert.deepEqual(w.told('mgr'), []);
  assert.deepEqual(w.woken, []);
  await w.look(pr('c1', 'SUCCESS', [ran('build', 'SUCCESS')]));
  assert.deepEqual(w.woken, ['mgr'], 'woken for it, not left to find it later');
  assert.deepEqual(w.told('mgr'), ['Ledung: PR #7: checks passed. It is the pull request of session "title-w1" (w1).']);
  await w.look(pr('c1', 'SUCCESS', [ran('build', 'SUCCESS')]));
  assert.equal(w.told('mgr').length, 1);
  assert.deepEqual(w.woken, ['mgr'], 'a repeated look wakes nobody');
  assert.deepEqual(w.gh.calls, Array(3).fill(['rate_limit', 'graphql']).flat(), "each look is the poll's own two calls");
});

test('#39: running, then failed: the message names the checks that failed, and how many still run', async (t) => {
  const w = world(t);
  await w.look(pr('c1', 'PENDING'));
  await w.look(pr('c1', 'FAILURE', [ran('build', 'SUCCESS'), ran('skipped', 'SKIPPED'), ran('test', 'FAILURE'), ran('lint', 'TIMED_OUT'), ran('stopped', 'CANCELLED'), ran('approve', 'ACTION_REQUIRED'), ran('broken', 'STARTUP_FAILURE'), { context: 'ci/deploy', state: 'ERROR' }, runs('slow')]));
  assert.equal(w.told('mgr').length, 1);
  assert.match(w.told('mgr')[0]!, /^Ledung: PR #7: checks failed \(test, lint, stopped, approve, broken, ci\/deploy\)\. 1 more still runs\. /);
});

test('#39: once per commit and result: a rerun with the same result is not told again; another result or commit is', async (t) => {
  const w = world(t);
  const results = async (...looks: [string, string][]) => {
    for (const [sha, rollup] of looks) await w.look(pr(sha, rollup));
    return w.told('mgr').map((m) => /checks (passed|failed)/.exec(m)![1]);
  };
  assert.deepEqual(await results(['c1', 'PENDING'], ['c1', 'FAILURE'], ['c1', 'PENDING'], ['c1', 'FAILURE']), ['failed']);
  assert.deepEqual(await results(['c1', 'PENDING'], ['c1', 'SUCCESS']), ['failed', 'passed']);
  assert.deepEqual(await results(['c2', 'SUCCESS']), ['failed', 'passed', 'passed'], 'a new commit whose checks were quicker than the poll');
});

test('#39: a session told only while it waits between turns; one that runs a block of a run is not woken for it', async (t) => {
  const w = world(t);
  w.make('idle', 'session', 'mgr');
  w.make('block', 'session', 'mgr');
  w.make('solo', 'session', null);
  for (const id of ['idle', 'block', 'solo']) {
    w.watch(id);
    w.store.updateSession(id, { status: 'idle' });
  }
  w.store.updateSession('block', { runBlock: { run: 'run-1', block: 'build' } as never });
  await w.look(pr('c1', 'PENDING'));
  await w.look(pr('c1', 'SUCCESS'));
  assert.equal(w.told('mgr').length, 1, 'one message for the three sessions it has on the branch');
  assert.deepEqual(w.told('w1'), [], 'busy');
  assert.deepEqual(w.told('idle'), ['Ledung: PR #7: checks passed. Your manager is told too.']);
  assert.deepEqual(w.told('solo'), ['Ledung: PR #7: checks passed.']);
  const [item] = w.store.undeliveredInbox('block');
  assert.equal(item!.text, 'Ledung: PR #7: checks passed.');
  assert.ok(item!.source.startsWith(quiet(management.CHECKS_SOURCE)));
  assert.ok(!w.store.undeliveredInbox('idle')[0]!.source.startsWith(quiet('')));
  // The manager and the two that wait, once each; not the busy one, nor the one whose last reply is its block's report.
  assert.deepEqual([...w.woken].sort(), ['idle', 'mgr', 'solo']);
  await w.look(pr('c1', 'SUCCESS'));
  assert.equal(w.woken.length, 3, 'a repeated look wakes nobody');
});

test('#39: a run coordinated by an ordinary session: it is told, and the block\'s session is not woken', async (t) => {
  const w = world(t);
  w.make('coord', 'session', null);
  w.make('block', 'session', 'coord');
  w.store.updateSession('block', { status: 'idle', runBlock: { run: 'run-1', block: 'build' } as never });
  w.watch('block');
  await w.look(pr('c1', 'PENDING'));
  await w.look(pr('c1', 'SUCCESS'));
  assert.deepEqual(w.told('coord'), ['Ledung: PR #7: checks passed. It is the pull request of session "title-block" (block).']);
  assert.ok(w.store.undeliveredInbox('block')[0]!.source.startsWith(quiet(management.CHECKS_SOURCE)));
  assert.deepEqual([...w.woken].sort(), ['coord', 'mgr'], 'mgr for w1, on the same branch');
  await w.look(pr('c1', 'SUCCESS'));
  assert.equal(w.woken.length, 2, 'a repeated look wakes nobody');
});

test('#39: a result that was there before the session came to the branch is not told; its first pull request is', async (t) => {
  const w = world(t);
  await w.look(pr('c1', 'SUCCESS'));
  assert.deepEqual(w.told('mgr'), [], 'the first look at all');
  w.gh.state = git('agent/y');
  await w.look({ ...pr('d1', 'SUCCESS'), number: 8, url: 'https://github.com/acme/app/pull/8' });
  assert.deepEqual(w.told('mgr'), [], 'switched to a branch with a finished pull request');
  // A new branch, seen before it was pushed: its pull request is the session's own, even if never seen running.
  w.gh.state = git('agent/z', false);
  await w.look(null);
  w.gh.state = git('agent/z');
  await w.look({ ...pr('e1', 'SUCCESS'), number: 9, url: 'https://github.com/acme/app/pull/9' });
  assert.equal(w.told('mgr').length, 1);
  assert.match(w.told('mgr')[0]!, /PR #9: checks passed/);
});

test('#39: a merged or closed pull request, or one without checks, says nothing; an open one does', async (t) => {
  const w = world(t);
  await w.look(pr('c1', 'PENDING'));
  await w.look(pr('c1', null));
  await w.look(pr('c1', 'SUCCESS', [], 'MERGED'));
  assert.deepEqual(w.told('mgr'), []);
  const open = world(t);
  await open.look(pr('c1', null));
  await open.look(pr('c1', 'SUCCESS'));
  assert.equal(open.told('mgr').length, 1);
});

test('#39: checks that finish while Ledung restarts are told after it, and a told one is not repeated', async (t) => {
  const w = world(t);
  await w.look(pr('c1', 'PENDING'));
  const shown = { number: 7, title: 'PR 7', state: 'open' as const, url: 'https://github.com/acme/app/pull/7' };
  w.store.updateSession('w1', { pr: { ...shown, checks: 'running' } });
  w.restart();
  await w.look(pr('c1', 'SUCCESS'));
  assert.equal(w.told('mgr').length, 1);
  // Delivered, and restarted again before the page's copy was stored: still told once.
  w.store.markInboxDelivered(w.store.undeliveredInbox('mgr').map((i) => i.id));
  w.restart();
  await w.look(pr('c1', 'SUCCESS'));
  assert.deepEqual(w.told('mgr'), []);
  await w.look(pr('c1', 'FAILURE'));
  assert.equal(w.told('mgr').length, 1, 'the other result still is');
});

test('#39: check names are cut to short single lines, ten at most', () => {
  const text = management.checksText({ number: 7, url: '', sha: 'c1', result: 'failing', running: 2, failed: ['a\n\nb', 'x'.repeat(200), ...Array.from({ length: 10 }, (_, i) => `n${i}`)] });
  assert.equal(text, `PR #7: checks failed (a b, ${'x'.repeat(80)}…, n0, n1, n2, n3, n4, n5, n6, n7, 2 more). 2 more still run.`);
});
