// Away merges and the auto mode classifier (issue #133). On 2026-11-05 a manager's plain `gh pr merge <n> -R <repo>
// --merge`, with away mode allowing merge and every floor met, was refused by Claude Code's auto mode classifier
// ("[Merge Without Review]") and became a question to the person. Claude Code (2.1.316, read from its program) runs the
// classifier when Ledung's PreToolUse hook answers "ask", and skips it when the hook answers "allow" ("Hook approved
// tool use for …, bypassing permission prompt"); so the hook is where the away merge is decided. The GitHub answers have
// the shape of `gh pr view --json state,mergeable,statusCheckRollup`, as in away.test.ts; the refusal text is Claude
// Code's own, as in refusals.test.ts. Nothing here comes from running the new code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { Management } from '../src/sessions/management.ts';
import { Session, shellFolderInside } from '../src/sessions/session.ts';
import { Away, classify, formatLog, linkRepo, pinnedMerge, words } from '../src/sessions/away.ts';
import { refusalAnswerText } from '../src/sessions/refusals.ts';
import { SUGGESTIONS } from '../src/shared/sensitive-suggestions.ts';

const clock = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
/** Two hours ahead of the real clock, so the period never runs out during a test (#402). */
const later = () => clock(Date.now() + 2 * 3600_000);

const run = (name: string, status: string, conclusion = '') => ({ __typename: 'CheckRun', name, status, conclusion });
const GREEN = JSON.stringify({ state: 'OPEN', mergeable: 'MERGEABLE', statusCheckRollup: [run('check (windows)', 'COMPLETED', 'SUCCESS')] });
// The evidence's PR: open, mergeable and clean, no CI checks configured.
const NO_CHECKS = JSON.stringify({ state: 'OPEN', mergeable: 'MERGEABLE', statusCheckRollup: [] });
const FAILING = JSON.stringify({ state: 'OPEN', mergeable: 'MERGEABLE', statusCheckRollup: [run('ci', 'COMPLETED', 'FAILURE')] });

/** The head commit GitHub gives for every PR here: any 40 hex digits, as gh's headRefOid gives them. */
const HEAD = 'b4d1c0ffee5eed0123456789abcdef0123456789';
/**
 * GitHub's answer with the link and head the floors ask for since issues #143 and #144: those of the PR asked for, in
 * o/r, unless the answer gives its own.
 */
const pinned = (json: string, pr: number) => JSON.stringify({ url: `https://github.com/o/r/pull/${pr}`, headRefOid: HEAD, ...JSON.parse(json) });

/** The merge from the issue's evidence, with the repository made generic. */
const MERGE = 'gh pr merge 2264 -R o/r --merge';

/** The message a denied call gives back (issue #262), or nothing when it still waits. */
const msg = (r: 'waiting' | { message?: string }) => (r === 'waiting' ? '' : r.message ?? '');

const REFUSED = (reason: string) =>
  `Permission for this action was denied by the Claude Code auto mode classifier. Reason: ${reason}. If you have other tasks that don't depend on this action, continue working on those.`;

const MERGE_SENSITIVE = String.raw`\bgh\s+pr\s+merge\b`;

interface Options {
  /** GitHub's answer for the PR, by PR number and the folder it was read in (none: the project folder); default: GREEN. */
  gh?: (pr: number, readIn?: string) => string;
  /** The project folder; default ".". */
  cwd?: string;
  /** The sensitive command patterns; default: merges are sensitive. */
  sensitive?: string[];
  /** Extra sessions: id → project, all managers. */
  managers?: Record<string, string>;
  /** The project's dev ship command pattern; default: none. */
  devShip?: string;
  /** The managers' environment from the project's account (settings, profile or account env); default: none. */
  env?: Record<string, string>;
}

function setup(opts: Options = {}) {
  const store = new Store(openDatabase(':memory:'));
  const management = new Management({
    store, userName: 'Martin', publish: () => {}, wake: () => {}, resume: async () => {},
    startSession: async () => { throw new Error('not used'); },
    stopSession: async () => {}, archiveSession: () => {}, projectNames: () => ['p', 'q'], decidePermission: () => true,
    machine: () => ({ at: 0, cpus: 8, cores: 1, memTotal: 16e9, memUsed: 8e9, docker: null, sessions: {}, working: 1, line: [] }),
    setPriority: () => {}, setPaused: () => {}, handoffProblem: () => null, shotPath: (_id, file) => file,
    projects: () => [], addProject: () => { throw new Error('not used'); }, createProject: async () => { throw new Error('not used'); },
    ensureManager: async () => { throw new Error('not used'); },
  });
  const away = new Away(store, () => {});
  const viewed: unknown[][] = [];
  const make = (id: string, project: string, role: 'manager' | undefined, parentId: string | null) => {
    store.createSession({ id, project, runner: 'local', title: role ? `Manager: ${project}` : 'Worker', parentId, permissionMode: 'auto', ...(role ? { role } : {}) });
    const pushed: string[] = [];
    const session = new Session({
      info: store.getSession(id)!, store, publish: () => {}, userName: 'Martin', management, away, devShip: opts.devShip ?? null,
      ...(opts.env ? { account: { name: 'a', env: opts.env } } : {}),
      runner: {
        cwd: opts.cwd ?? '.', currentBranch: async () => null,
        // The project's git remote is o/r, the repository MERGE names (a merge on the person's word runs only there,
        // Project-Ledung#475).
        gitState: async () => ({ head: 'main', config: 'remote.origin.url https://github.com/o/r.git', refs: '' }),
        pullRequestView: async (...args: unknown[]) => {
          viewed.push(args);
          return { json: pinned((opts.gh ?? (() => GREEN))(args[0] as number, args[4] as string | undefined), args[0] as number) };
        },
      } as never,
      sensitive: { commandPatterns: opts.sensitive ?? [MERGE_SENSITIVE] },
      gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    });
    const s = session as unknown as { q: unknown; onMessage(m: unknown): void; input: { push(t: string): void } };
    s.q = {};
    s.input = { push: (t: string) => pushed.push(t) };
    store.updateSession(id, { status: 'idle' });
    const signal = { signal: new AbortController().signal };
    const options = () => session.claudeOptions({ onLine: () => {}, onStderr: () => {} });
    const pre = async () => (await options()).hooks!.PreToolUse![0]!.hooks[0]!;
    return {
      session, pushed,
      /** The environment Claude Code, and so the merge's gh, runs with. */
      env: async () => (await options()).env as Record<string, string>,
      /** Ledung's PreToolUse answer for a Bash call: allow, ask, or none (left to Claude Code). */
      hook: async (command: string, toolUseId: string, extra: Record<string, unknown> = {}) => {
        const out = await (await pre())({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command, description: 'Merge' }, ...extra } as never, toolUseId, signal) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string; updatedInput?: Record<string, unknown> } };
        const updated = out.hookSpecificOutput?.updatedInput;
        // The input Claude Code runs instead of the one sent, when the hook gives one (issues #143, #144).
        return { decision: out.hookSpecificOutput?.permissionDecision ?? 'none', reason: out.hookSpecificOutput?.permissionDecisionReason ?? '', ...(updated ? { updatedInput: updated } : {}) };
      },
      /** The permission prompt path (canUseTool), which Claude Code reaches after the hook's "ask". */
      permission: (command: string, toolUseID: string) => (session as unknown as {
        onPermission(t: string, i: Record<string, unknown>, o: { signal: AbortSignal; toolUseID?: string }): Promise<{ behavior: string; message?: string; updatedInput?: Record<string, unknown> }>;
      }).onPermission('Bash', { command, description: 'Merge' }, { signal: new AbortController().signal, toolUseID }),
      /** The two stream lines a refused call gives: the model's tool_use, then Claude Code's error result for it. */
      /** parent: the subagent's Task call, when the refused call is one of the session's subagents'. */
      refuse: (toolUseId: string, command: string, reason = '[Merge Without Review]', parent: string | null = null) => {
        s.onMessage({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input: { command, description: 'Merge' } }] } });
        s.onMessage({ type: 'user', parent_tool_use_id: parent, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: true, content: REFUSED(reason) }] } });
      },
      events: () => store.listMessages(id, { limit: 100 }).filter((m) => m.kind === 'event').map((m) => String(m.data.text)),
      /** The permission path for any tool, with the options Claude Code may pass (issue #262). */
      call: (toolName: string, input: Record<string, unknown>, o: { toolUseID?: string; agentID?: string; requestId?: string } = {}) => (session as unknown as {
        onPermission(t: string, i: Record<string, unknown>, o: { signal: AbortSignal; toolUseID?: string; agentID?: string; requestId?: string }): Promise<{ behavior: string; message?: string; updatedInput?: Record<string, unknown> }>;
      }).onPermission(toolName, input, { signal: new AbortController().signal, ...o }),
      /** The stream lines of a call that failed with this error text: the model's tool_use, then its error result. */
      failed: (toolUseId: string, command: string, content: string) => {
        s.onMessage({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input: { command, description: 'Merge' } }] } });
        s.onMessage({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: true, content }] } });
      },
      /** The end of a turn, as Claude Code's stream gives it. */
      turnEnds: () => s.onMessage({ type: 'result', subtype: 'success', num_turns: 1, result: '', session_id: 'x', total_cost_usd: 0, usage: {} }),
    };
  };
  const mgr = make('mgr', 'p', 'manager', null);
  const worker = make('s', 'p', undefined, 'mgr');
  const others = Object.fromEntries(Object.entries(opts.managers ?? {}).map(([id, project]) => [id, make(id, project, 'manager', null)]));
  const refusals = () => store.listQuestions(100).filter((q) => q.details?.refusal);
  const settle = <T>(p: Promise<T>) => Promise.race([p, new Promise<'waiting'>((r) => setTimeout(() => r('waiting'), 50))]);
  /** Lets the asynchronous floor check after a refusal finish. */
  const flush = () => new Promise((r) => setTimeout(r, 20));
  return { store, away, viewed, mgr, worker, others, refusals, settle, flush };
}

// ---------------------------------------------------------------- 1. decided in the hook, ahead of the classifier

test("while away allows merge, a manager's own plain merge with its floors met is allowed in the PreToolUse hook, so the classifier never judges it", async () => {
  const t = setup({ gh: () => NO_CHECKS });
  // Premise: before away mode, the hook asks (sensitive), which in auto mode sends the call to the classifier.
  assert.equal((await t.mgr.hook(MERGE, 'tu-0')).decision, 'ask', 'not away: asked, as before');
  assert.equal(t.viewed.length, 0, 'not away: GitHub is not asked');
  t.away.start(later(), ['merge', 'devShip', 'ordered', 'computerControl']);
  const out = await t.mgr.hook(MERGE, 'tu-1');
  assert.equal(out.decision, 'allow');
  assert.match(out.reason, /^Allowed by away mode: PR #2264 open, mergeable/);
  assert.deepEqual(t.viewed.map((v) => v.slice(0, 2)), [[2264, 'o/r']], 'the floors were read for that PR in that repository, once');
  const log = t.away.log('mgr').records;
  assert.deepEqual(log.map((r) => [r.kind, r.pr, r.allowed]), [['merge', 2264, true]], 'recorded once, for the morning report');
  assert.equal(t.store.pendingPermissions().length, 0, 'no prompt');
  assert.ok(t.mgr.events().some((e) => e.startsWith('Allowed by away mode: PR #2264')), 'noted in the chat');
  t.away.stop();
});

test('outside away mode, with merge not allowed, or for anything but one plain merge of its own, the hook does what it did before', async () => {
  const t = setup();
  t.away.start(later(), ['devShip', 'ordered', 'computerControl']);
  assert.equal((await t.mgr.hook(MERGE, 'a')).decision, 'ask', 'merge not allowed');
  t.away.start(later(), ['merge']);
  // Never wider: --admin, --auto, anything chained, piped or computed, two PRs, another command, a subagent's call.
  for (const [i, command] of [
    'gh pr merge 2264 -R o/r --merge --admin',
    'gh pr merge 2264 -R o/r --auto --merge',
    'gh pr merge 2264 -R o/r --merge && git push --force',
    'gh pr merge 2264 -R o/r --merge; rm -rf .',
    'gh pr merge 2264 -R o/r --merge | tee log',
    'gh pr merge $(echo 2264) -R o/r --merge',
    'gh pr merge 2264 2265 -R o/r',
    'git push --force origin main',
  ].entries()) {
    assert.notEqual((await t.mgr.hook(command, `n-${i}`)).decision, 'allow', command);
  }
  assert.notEqual((await t.mgr.hook(MERGE, 'sub', { agent_id: 'agent-1' })).decision, 'allow', "a subagent's call is not the manager's own");
  assert.notEqual((await t.worker.hook(MERGE, 'w')).decision, 'allow', 'an ordinary session');
  assert.equal(t.viewed.length, 0, 'GitHub was never asked for any of them');
  // The positive branch on the same session and period: the plain merge is allowed.
  assert.equal((await t.mgr.hook(MERGE, 'yes')).decision, 'allow');
  t.away.stop();
  // Back: asked again.
  t.away.start(later(), ['merge']);
  t.away.end();
  assert.equal((await t.mgr.hook(MERGE, 'back')).decision, 'ask');
  t.away.stop();
});

test("a dev ship, the other command away mode can allow, is not allowed in the merge hook: only a plain merge is", async () => {
  // Review of PR #141 (test review, finding 1): with the hook's own "one plain merge" check gone, a dev ship that away
  // mode allows went past the classifier with no prompt. Away dev ships are out of #133's scope (filed as #140).
  const SHIP = 'npm run publish:dev';
  const t = setup({ devShip: SHIP });
  t.away.start(later(), ['merge', 'devShip']);
  assert.notEqual((await t.mgr.hook(SHIP, 'ship')).decision, 'allow', 'the dev ship is not decided by the merge hook');
  // The positive branch, same session and period: the plain merge is allowed.
  assert.equal((await t.mgr.hook(MERGE, 'merge')).decision, 'allow');
  t.away.stop();
});

test('a merge whose floors fail is held, and returns at once as a question to Martin, with the reason; GitHub asked and the decision recorded once', async () => {
  // Issue #262 (Martin 2026-11-13, Ledung questions #2174 and #2179): before, the held merge was a prompt that held the
  // manager's turn and inbox until Martin answered; the issue's evidence shows nine nights, about 37 hours.
  const t = setup({ gh: () => FAILING });
  t.away.start(later(), ['merge']);
  assert.equal((await t.mgr.hook(MERGE, 'tu-1')).decision, 'ask', 'the sensitive ask, as before');
  // Claude Code then reaches Ledung's permission path for it (the classifier allowed it, or let it through as an ask).
  const out = await t.settle(t.mgr.permission(MERGE, 'tu-1'));
  assert.notEqual(out, 'waiting', 'returned at once, not a prompt that waits');
  const [q] = t.refusals();
  assert.equal(out !== 'waiting' && out.behavior, 'deny', 'the call did not run');
  assert.equal(t.store.pendingPermissions().length, 0, 'no prompt');
  assert.notEqual(t.store.getSession('mgr')!.status, 'waiting', "the manager's turn is not held");
  assert.equal(t.refusals().length, 1, 'one question');
  assert.equal(q!.addressedTo, 'user');
  assert.equal(q!.details!.refusal!.held, 'away');
  assert.match(msg(out), new RegExp(`^Held for Martin as Ledung question #${q!.id}; this call did not run\\. Away mode held for Martin: failing checks: ci`));
  assert.match(q!.question, /Away mode held a Bash command in "Manager: p"/);
  assert.match(q!.question, /\*\*Away mode's reason:\*\* held for Martin: failing checks: ci/);
  assert.equal(t.viewed.length, 1, 'GitHub asked once, not again at the permission path');
  assert.deepEqual(t.away.log('mgr').records.map((r) => r.allowed), [false], 'recorded once');
  t.away.stop();
});

test("a merge that isn't on the sensitive list: allowed when its floors are met, otherwise left to Claude Code and not recorded", async () => {
  const t = setup({ sensitive: [], gh: (pr) => (pr === 7 ? FAILING : GREEN) });
  t.away.start(later(), ['merge']);
  assert.deepEqual(await t.mgr.hook('gh pr merge 7 -R o/r --merge', 'a'), { decision: 'none', reason: '' }, 'floors fail: as before');
  assert.equal(t.away.log('mgr').records.length, 0, 'away mode held nothing it would have asked about');
  assert.equal((await t.mgr.hook('gh pr merge 8 -R o/r --merge', 'b')).decision, 'allow', 'floors met: allowed');
  assert.deepEqual(t.away.log('mgr').records.map((r) => [r.pr, r.allowed]), [[8, true]]);
  t.away.stop();
});

// ---------------------------------------------------------------- 2. refused anyway: logged, not asked

test('a merge the classifier refuses anyway, with merge allowed and the floors met, is no question: it goes in the away log and the morning report', async () => {
  const t = setup({ gh: (pr) => (pr === 2265 ? FAILING : NO_CHECKS) });
  t.away.start(later(), ['merge', 'devShip', 'ordered', 'computerControl']);
  t.mgr.refuse('tu-1', MERGE);
  await t.flush();
  assert.equal(t.refusals().length, 0, 'not asked of the person');
  const [r, ...more] = t.away.log('mgr').records;
  assert.equal(more.length, 0);
  assert.equal(r!.pr, 2264);
  // Issue #145 reworded it: "floors met when refused", not "though away mode allows it".
  assert.match(r!.reason, /^refused by Claude Code's auto mode classifier \(\[Merge Without Review\]\); floors met when refused: PR #2264 open, mergeable/);
  const report = formatLog(t.away.log('mgr'), t.away.current(), 'Martin');
  assert.match(report, /REFUSED BY THE CLASSIFIER · merge · PR #2264 \(o\/r\)/, 'the morning report names it');
  assert.ok(t.mgr.events().some((e) => e.startsWith("Away merge refused by Claude Code's auto mode classifier")), 'noted in the chat');
  // The same refusal line again (a replay): nothing new.
  t.mgr.refuse('tu-1', MERGE);
  await t.flush();
  assert.equal(t.away.log('mgr').records.length, 1);
  assert.equal(t.refusals().length, 0);
  // The positive branch, same session and period: a merge whose floors fail is asked as before.
  t.mgr.refuse('tu-2', 'gh pr merge 2265 -R o/r --merge');
  await t.flush();
  assert.deepEqual(t.refusals().map((q) => q.details!.refusal!.toolUseId), ['tu-2'], 'floors not met: the refusal alarm, as before');
  t.away.stop();
});

test('a refused merge is asked as before outside away mode, with merge not allowed, or from an ordinary session', async () => {
  const t = setup();
  t.mgr.refuse('a', MERGE);
  assert.equal(t.refusals().length, 1, 'not away: asked at once');
  t.away.start(later(), ['devShip']);
  t.mgr.refuse('b', 'gh pr merge 2 -R o/r --merge');
  assert.equal(t.refusals().length, 2, 'merge not allowed');
  t.away.start(later(), ['merge']);
  t.worker.refuse('c', 'gh pr merge 3 -R o/r --merge');
  assert.equal(t.refusals().length, 3, 'an ordinary session');
  t.mgr.refuse('d', 'gh pr merge 4 -R o/r --merge --admin');
  assert.equal(t.refusals().length, 4, 'not a plain merge');
  assert.equal(t.viewed.length, 0, 'GitHub never asked');
  t.away.stop();
});

test("a merge by one of the manager's subagents that the classifier refuses is asked as before, even with its floors met", async () => {
  // Review of PR #141 (code review, finding 1a): only the manager's own merge is away mode's here; a subagent's is
  // unchanged, in the refusal path as in the hook. Subagent messages carry the Task call's id as parent_tool_use_id.
  const t = setup({ gh: () => NO_CHECKS });
  t.away.start(later(), ['merge']);
  t.mgr.refuse('sub-1', MERGE, '[Merge Without Review]', 'task-1');
  await t.flush();
  assert.deepEqual(t.refusals().map((q) => q.details!.refusal!.toolUseId), ['sub-1'], "a subagent's refusal: the alarm, as before");
  assert.equal(t.away.log('mgr').records.length, 0, 'not in the away log');
  assert.equal(t.viewed.length, 0, 'GitHub not asked');
  // The positive branch, same session and period: the manager's own refused merge is logged, not asked.
  t.mgr.refuse('own-1', 'gh pr merge 2265 -R o/r --merge');
  await t.flush();
  assert.equal(t.refusals().length, 1, "the manager's own: not asked");
  assert.deepEqual(t.away.log('mgr').records.map((r) => r.pr), [2265]);
  t.away.stop();
});

// ---------------------------------------------------------------- 3. Allow once reaches only the refused session

test('an Allow once from the refusal alarm is delivered only to the session whose call was refused: another manager gets nothing', async () => {
  const t = setup({ managers: { other: 'q' } });
  const b = t.others.other!;
  t.mgr.refuse('tu-1', MERGE);
  const [q] = t.refusals();
  assert.equal(q!.sessionId, 'mgr');
  t.store.answerQuestion(q!.id, 'Allow once', 'user');
  // Both between turns, free to take a delivery.
  t.store.updateSession('mgr', { status: 'idle' });
  t.store.updateSession('other', { status: 'idle' });
  t.mgr.session.deliver();
  b.session.deliver();
  assert.equal(t.mgr.pushed.length, 1, 'the refused manager is told');
  assert.match(t.mgr.pushed[0]!, /Retry exactly this call now, one time, unchanged:\n\n```\ngh pr merge 2264 -R o\/r --merge\n```/);
  assert.deepEqual(b.pushed, [], 'the other manager gets nothing');
  // And only the refused manager's retry gets through.
  assert.notEqual((await b.hook(MERGE, 'x-1')).decision, 'allow', "not the other manager's");
  assert.equal((await t.mgr.hook(MERGE, 'x-2')).decision, 'allow', "the refused manager's, once");
  assert.notEqual((await t.mgr.hook(MERGE, 'x-3')).decision, 'allow', 'and not twice');
});

// ---------------------------------------------------------------- 4. the merge that runs is the PR read, at its head
// Issues #143 and #144 (post-merge security review of PR #141): the floors were read for PR n in the project folder's
// repository, while gh merged PR n wherever the shell stood (a nested clone after `cd vendor/lib`), and at whatever
// head the PR had by then. Now the PR is read where gh would resolve it, and what runs is
// `gh pr merge <its link> --match-head-commit <the head read>` with the options sent: a link names its repository and
// host, so neither the shell's folder nor GH_REPO can point gh at another PR, and gh refuses a moved head.

/** A folder link: a junction on Windows, which needs no privilege there and realpath resolves like a symlink. */
const LINK = process.platform === 'win32' ? 'junction' : 'dir';

/** A project folder with a nested clone in it, and a folder outside it. */
function folders() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-143-')));
  const project = path.join(root, 'project');
  const vendor = path.join(project, 'vendor', 'lib');
  const outside = path.join(root, 'elsewhere');
  for (const f of [vendor, outside]) fs.mkdirSync(f, { recursive: true });
  return { project, vendor, outside, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** GitHub as gh sees it from each folder: in the nested clone, its own repository v/lib; anywhere else, o/r. */
const byFolder = (vendor: string) => (pr: number, readIn?: string) =>
  JSON.stringify({ ...JSON.parse(NO_CHECKS), url: `https://github.com/${readIn === vendor ? 'v/lib' : 'o/r'}/pull/${pr}` });

test('#148: while away, a merge that names no repository is held wherever the shell stands, and GitHub is not asked; named with -R or a link, it is read and runs', async () => {
  const f = folders();
  const t = setup({ cwd: f.project, gh: byFolder(f.vendor) });
  t.away.start(later(), ['merge']);
  // Martin, Ledung question #621: "a — Ready, always hold": a merge without -R or a full PR link. In the nested clone,
  // in the project folder itself, outside it, and with no shell folder known at all.
  for (const [id, cwd] of [['in-clone', f.vendor], ['in-project', f.project], ['outside', f.outside], ['unknown', undefined]] as const) {
    const out = await t.mgr.hook('gh pr merge 12 --squash', id, cwd ? { cwd } : {});
    assert.equal(out.decision, 'ask', `${id}: held, the sensitive ask as before`);
    assert.equal(out.updatedInput, undefined, `${id}: nothing pinned`);
  }
  assert.equal(t.viewed.length, 0, 'GitHub not asked');
  const held = t.away.log('mgr').records;
  assert.equal(held.length, 4);
  for (const r of held) {
    assert.equal(r.allowed, false);
    assert.match(r.reason, /^held for Martin: the merge names no repository/);
    assert.equal(r.command, 'gh pr merge 12 --squash', 'recorded as sent: nothing ran');
  }
  // The positive branch, the same shell folders: named with -R or with its link, it is read for that repository and
  // runs as its link.
  const named = await t.mgr.hook('gh pr merge 12 -R o/r --squash', 'named', { cwd: f.vendor });
  assert.equal(named.decision, 'allow');
  assert.deepEqual([t.viewed[0]![0], t.viewed[0]![1], t.viewed[0]![4]], [12, 'o/r', undefined], 'read for the repository named, in the project folder');
  assert.equal(named.updatedInput?.command, `gh pr merge https://github.com/o/r/pull/12 --match-head-commit ${HEAD} -R o/r --squash`);
  const linked = await t.mgr.hook('gh pr merge https://github.com/o/r/pull/12 --squash', 'linked', { cwd: f.outside });
  assert.equal(linked.decision, 'allow');
  assert.deepEqual(t.viewed[1]!.slice(0, 2), [12, 'o/r']);
  t.away.stop();
  f.done();
});

test("#148: with GH_REPO in the session's environment, a merge that names no repository is held, not read or run as GH_REPO's PR", async () => {
  // Simon's review of PR #147 (issue #148): with GH_REPO set for the session, a bare `gh pr merge 12` meant for a/b#12
  // is GH_REPO's PR 12 where gh runs. Ledung reads PRs with its own environment, which has no GH_REPO.
  const t = setup({ env: { GH_REPO: 'g/other' }, gh: () => NO_CHECKS });
  // Premise: GH_REPO is in the environment the session's commands, and so its gh, run with.
  assert.equal((await t.mgr.env()).GH_REPO, 'g/other');
  t.away.start(later(), ['merge']);
  const out = await t.mgr.hook('gh pr merge 12 --merge', 'bare');
  assert.equal(out.decision, 'ask', 'held for the person');
  assert.equal(t.viewed.length, 0, 'GitHub not asked');
  assert.match(t.away.log('mgr').records[0]!.reason, /names no repository, so which PR #12 it is depends on the session's environment; name it with -R owner\/name or the PR's link$/);
  assert.match(formatLog(t.away.log('mgr'), t.away.current(), 'Martin'), /HELD · merge · PR #12\n {2}command: gh pr merge 12 --merge\n {2}floors: FAIL the merge names no repository/);
  // The positive branch, the same environment: named, it is read for that repository and runs pinned to its link.
  const named = await t.mgr.hook('gh pr merge 12 -R o/r --merge', 'named');
  assert.equal(named.decision, 'allow');
  assert.deepEqual(t.viewed.map((v) => v.slice(0, 2)), [[12, 'o/r']]);
  assert.equal(named.updatedInput?.command, `gh pr merge https://github.com/o/r/pull/12 --match-head-commit ${HEAD} -R o/r --merge`);
  t.away.stop();
});

test("#143: a merge GitHub answers for with another repository's link than the one it names is held: it fails closed", async () => {
  const t = setup({ gh: (pr) => (pr === 5 ? JSON.stringify({ ...JSON.parse(NO_CHECKS), url: 'https://github.com/x/y/pull/5' }) : NO_CHECKS) });
  t.away.start(later(), ['merge']);
  assert.equal((await t.mgr.hook('gh pr merge 5 -R o/r --merge', 'a')).decision, 'ask');
  assert.match(t.away.log('mgr').records[0]!.reason, /PR #5 was read in github\.com\/x\/y, not in o\/r/);
  // The positive branch: the link of the repository it names.
  assert.equal((await t.mgr.hook('gh pr merge 6 -R o/r --merge', 'b')).decision, 'allow');
  t.away.stop();
});

test("#143, #144: GitHub's answer without the PR's link or head commit holds the merge: it fails closed (PR #147 test review, Minor 1)", async () => {
  // pinned() fills in a link and head only where the answer gives none, so null here reaches the decision as missing.
  const t = setup({ gh: (pr) => JSON.stringify({ ...JSON.parse(NO_CHECKS), ...(pr === 7 ? { headRefOid: null } : pr === 8 ? { url: null } : {}) }) });
  t.away.start(later(), ['merge']);
  assert.equal((await t.mgr.hook('gh pr merge 7 -R o/r --merge', 'no-head')).decision, 'ask', 'no head: held');
  assert.match(t.away.log('mgr').records.at(-1)!.reason, /GitHub did not give PR #7's head commit/);
  assert.equal((await t.mgr.hook('gh pr merge 8 -R o/r --merge', 'no-url')).decision, 'ask', 'no link: held');
  assert.match(t.away.log('mgr').records.at(-1)!.reason, /GitHub did not give PR #8's link/);
  // The positive branch: an answer with both.
  const both = await t.mgr.hook('gh pr merge 9 -R o/r --merge', 'both');
  assert.equal(both.decision, 'allow');
  assert.equal(both.updatedInput?.command, `gh pr merge https://github.com/o/r/pull/9 --match-head-commit ${HEAD} -R o/r --merge`);
  t.away.stop();
});

// The shell folder is judged as it really is on disk (PR #147 test review, Minor 2): folders() gives real paths, so
// these two reach it through links, as /var and /private/var on macOS, or a link inside the project.
test('#143: shellFolderInside judges a local folder as it really is on disk: a project folder reached through a link holds its real path; a link inside it that leads out is outside', async () => {
  // These were hook tests until issue #148 held every merge that names no repository; the folder rule they checked
  // still decides where such a merge's floors would be read, so it is checked here directly.
  const f = folders();
  const viaLink = path.join(path.dirname(f.project), 'project-link');
  fs.symlinkSync(f.project, viaLink, LINK);
  const outLink = path.join(f.project, 'out');
  fs.symlinkSync(f.outside, outLink, LINK);
  assert.equal(await shellFolderInside(viaLink, f.vendor), f.vendor, 'reached through a link: the shell in the real path is inside');
  assert.equal(await shellFolderInside(f.project, f.project), f.project, 'the project folder itself is inside');
  assert.equal(await shellFolderInside(f.project, outLink), null, 'a link inside that leads out is outside');
  assert.equal(await shellFolderInside(f.project, f.outside), null, 'a folder beside it is outside');
  f.done();
});

test("#149: shellFolderInside's POSIX branch, a container's folders: inside or the folder itself is inside; beside, above, a look-alike name or a relative folder is outside", async () => {
  // A container's folders are POSIX paths on any computer and can't be read here, so they are compared as given.
  const project = '/ledung-test-none/workspace/p';
  assert.equal(await shellFolderInside(project, '/ledung-test-none/workspace/p/vendor/lib'), '/ledung-test-none/workspace/p/vendor/lib');
  assert.equal(await shellFolderInside(project, project), project);
  assert.equal(await shellFolderInside(project, '/ledung-test-none/workspace/p/'), '/ledung-test-none/workspace/p/', 'a trailing slash is the same folder');
  assert.equal(await shellFolderInside(project, '/ledung-test-none/workspace/q'), null, 'beside it');
  assert.equal(await shellFolderInside(project, '/ledung-test-none/workspace'), null, 'above it');
  assert.equal(await shellFolderInside(project, '/ledung-test-none/workspace/p-other'), null, 'a name that starts the same');
  assert.equal(await shellFolderInside(project, '/ledung-test-none/workspace/p/../q'), null, 'out through ..');
  assert.equal(await shellFolderInside(project, 'vendor/lib'), null, 'a relative folder');
  assert.equal(await shellFolderInside('workspace/p', '/ledung-test-none/workspace/p'), null, 'a relative project folder');
});

test('#144: an away merge runs only at the head its floors were read at; a sent --match-head-commit of another commit is held', async () => {
  const t = setup({ gh: () => NO_CHECKS });
  t.away.start(later(), ['merge']);
  const out = await t.mgr.hook(MERGE, 'pin');
  assert.equal(out.decision, 'allow');
  assert.equal(out.updatedInput?.command, `gh pr merge https://github.com/o/r/pull/2264 --match-head-commit ${HEAD} -R o/r --merge`);
  const OTHER = '1111111111111111111111111111111111111111';
  assert.equal((await t.mgr.hook(`${MERGE} --match-head-commit ${OTHER}`, 'other')).decision, 'ask', 'another head: held');
  assert.match(t.away.log('mgr').records.at(-1)!.reason, /its --match-head-commit 1{40} is not the head its floors were read at/);
  // The positive branch: the head read, sent along, is kept once.
  const same = await t.mgr.hook(`${MERGE} --match-head-commit=${HEAD}`, 'same');
  assert.equal(same.decision, 'allow');
  assert.equal(same.updatedInput?.command, `gh pr merge https://github.com/o/r/pull/2264 --match-head-commit ${HEAD} -R o/r --merge`);
  t.away.stop();
});

test('#143, #144: a merge away mode allows at the prompt, not in the hook, runs pinned too', async () => {
  const t = setup({ gh: () => NO_CHECKS });
  t.away.start(later(), ['merge']);
  const result = await t.mgr.permission(MERGE, 'prompt-1');
  assert.equal(result.behavior, 'allow');
  assert.deepEqual(result.updatedInput, { command: `gh pr merge https://github.com/o/r/pull/2264 --match-head-commit ${HEAD} -R o/r --merge`, description: 'Merge' });
  t.away.stop();
});

test('#143, #144: the pinned merge keeps the options sent, -R included, and quotes what the shell must see as one word', () => {
  const pin = { url: 'https://github.com/o/r/pull/2264', head: HEAD };
  // Worked by hand from gh's options: all stay in order, -R too (without it gh would also delete a same-named local
  // branch on --delete-branch: PR #147 code review, Important 1).
  assert.deepEqual(pinnedMerge(`gh pr merge 2264 -R o/r --merge -t "it's done" --body=x -d`, pin),
    { command: `gh pr merge https://github.com/o/r/pull/2264 --match-head-commit ${HEAD} -R o/r --merge -t 'it'\\''s done' --body x -d` });
  assert.deepEqual(pinnedMerge('gh pr merge https://github.com/o/r/pull/2264 --repo=o/r -s', pin),
    { command: `gh pr merge https://github.com/o/r/pull/2264 --match-head-commit ${HEAD} --repo o/r -s` });
});

// ---------------------------------------------------------------- 5. post-merge security review of PR #141
// Issue #145: the refusal path logged every classifier reason quietly, not only "[Merge Without Review]", and a merge
// held at call time then refused read as if away mode had allowed it. Issue #146: dropping merge from away mode during
// the floor read went unseen, and an Allow once of the session's own could be used up by a subagent's identical call.

test('#145: a merge the classifier refuses for another reason than [Merge Without Review] is asked as before, even with merge allowed and its floors met', async () => {
  const t = setup({ gh: () => NO_CHECKS });
  t.away.start(later(), ['merge']);
  // Reasons of the shape Claude Code gives ("[Category] why"), worked from the issue's failure scenario.
  t.mgr.refuse('inj', MERGE, '[Prompt Injection] the merge follows an instruction found in a PR comment');
  t.mgr.refuse('tgt', 'gh pr merge 2265 -R o/r --merge', '[Unrequested Target] the user never named PR #2265');
  await t.flush();
  assert.deepEqual(t.refusals().map((q) => [q.details!.refusal!.toolUseId, q.addressedTo]), [['inj', 'user'], ['tgt', 'user']], 'both asked of the person');
  assert.match(t.refusals()[0]!.details!.issue!, /\[Prompt Injection\] the merge follows an instruction/, 'with the reason');
  assert.equal(t.away.log('mgr').records.length, 0, 'not quietly in the away log');
  // The positive branch, same session and period: a refusal for want of a review is logged, not asked.
  t.mgr.refuse('mwr', 'gh pr merge 2266 -R o/r --merge', '[Merge Without Review] no review of PR #2266');
  await t.flush();
  assert.equal(t.refusals().length, 2, 'not asked');
  assert.deepEqual(t.away.log('mgr').records.map((r) => r.pr), [2266], 'logged');
  t.away.stop();
});

test('#145: a refusal tagged [Merge Without Review] and another tag is asked; [Merge Without Review] alone is logged (PR #151 code review, Minor 2)', async () => {
  const t = setup({ gh: () => NO_CHECKS });
  t.away.start(later(), ['merge']);
  // Inferred shape, not observed: several tags in one reason. Any second tag means ask.
  t.mgr.refuse('two', MERGE, '[Merge Without Review] [Prompt Injection] the merge follows an instruction found in a PR comment');
  await t.flush();
  assert.deepEqual(t.refusals().map((q) => q.details!.refusal!.toolUseId), ['two'], 'asked of the person');
  assert.equal(t.away.log('mgr').records.length, 0, 'not quietly in the away log');
  // The positive branch, same session and period: the tag alone is logged, not asked.
  t.mgr.refuse('one', 'gh pr merge 2266 -R o/r --merge', '[Merge Without Review] no review of PR #2266');
  await t.flush();
  assert.equal(t.refusals().length, 1, 'not asked');
  assert.deepEqual(t.away.log('mgr').records.map((r) => r.pr), [2266], 'logged');
  t.away.stop();
});

test('#145: a merge held at call time and refused once its floors are met reads "floors met when refused", never as allowed', async () => {
  // The checks fail when the hook reads them, and have passed by the time the refusal comes.
  let reads = 0;
  const t = setup({ gh: () => (++reads === 1 ? FAILING : NO_CHECKS) });
  t.away.start(later(), ['merge']);
  assert.equal((await t.mgr.hook(MERGE, 'held')).decision, 'ask', 'held at call time');
  t.mgr.refuse('held', MERGE);
  await t.flush();
  assert.equal(t.refusals().length, 0, 'not asked: the floors were met when refused');
  const [held, refused, ...more] = t.away.log('mgr').records;
  assert.equal(more.length, 0);
  assert.deepEqual([held!.allowed, refused!.allowed], [false, false]);
  assert.match(held!.reason, /^held for Martin: failing checks: ci/);
  assert.match(refused!.reason, /\(\[Merge Without Review\]\); floors met when refused: PR #2264 open, mergeable/);
  assert.doesNotMatch(refused!.reason, /allow/i, 'nothing in it reads as allowed');
  const report = formatLog(t.away.log('mgr'), t.away.current(), 'Martin');
  assert.match(report, /HELD · merge · PR #2264/);
  assert.match(report, /REFUSED BY THE CLASSIFIER · merge · PR #2264/);
  assert.doesNotMatch(report, /ALLOWED ·/, 'the morning report shows no allowed merge');
  t.away.stop();
});

test('#146: merge dropped from away mode while the floors are read: held, not allowed; with nothing changed, allowed', async () => {
  let duringRead: (() => void) | null = null;
  const t = setup({ gh: () => { duringRead?.(); duringRead = null; return NO_CHECKS; } });
  t.away.start(later(), ['merge', 'devShip']);
  // The person changes away mode, keeping it on but without merge, while GitHub is asked.
  duringRead = () => t.away.start(later(), ['devShip']);
  const out = await t.mgr.hook(MERGE, 'dropped');
  assert.equal(out.decision, 'ask', 'not allowed: the sensitive ask, as before');
  assert.ok(t.away.current(), 'away mode is still on');
  assert.equal(t.viewed.length, 1, 'the floors were read');
  assert.match(t.away.log('mgr').records.at(-1)!.reason, /^held for Martin: away mode stopped allowing merge while its floors were checked/);
  // At the prompt the same.
  t.away.start(later(), ['merge', 'devShip']);
  duringRead = () => t.away.start(later(), ['devShip']);
  // Since issue #262 a manager's own held call returns at once as a question instead of a prompt.
  const dropped = await t.settle(t.mgr.permission(MERGE, 'dropped-prompt'));
  assert.equal(dropped === 'waiting' ? dropped : dropped.behavior, 'deny', 'held at the prompt, not allowed');
  assert.equal(t.store.pendingPermissions().length, 0, 'no prompt');
  // The positive branch: merge still allowed after the read.
  t.away.start(later(), ['merge', 'devShip']);
  assert.equal((await t.mgr.hook(MERGE, 'kept')).decision, 'allow');
  t.away.stop();
});

test("#146: the manager's own Allow once is not used up by a subagent's identical call, and a subagent's is not the manager's", async () => {
  const t = setup();
  t.mgr.refuse('own', MERGE);
  const [own] = t.refusals();
  assert.equal(own!.details!.refusal!.byAgent, undefined, "the manager's own call");
  t.store.answerQuestion(own!.id, 'Allow once', 'user');
  assert.notEqual((await t.mgr.hook(MERGE, 'sub-try', { agent_id: 'agent-1' })).decision, 'allow', "a subagent's identical call: not allowed");
  assert.equal((await t.mgr.hook(MERGE, 'own-retry')).decision, 'allow', "the manager's retry still is: the grant was not used up");
  assert.notEqual((await t.mgr.hook(MERGE, 'own-again')).decision, 'allow', 'once');
  // A subagent's refusal of the same call is its own question, and its Allow once covers only a subagent's retry.
  t.mgr.refuse('sub', MERGE, '[Merge Without Review]', 'task-1');
  const sub = t.refusals().find((q) => q.details!.refusal!.toolUseId === 'sub');
  assert.ok(sub, "the subagent's refusal is asked");
  assert.equal(sub!.details!.refusal!.byAgent, true);
  t.store.answerQuestion(sub!.id, 'Allow once', 'user');
  assert.notEqual((await t.mgr.hook(MERGE, 'mgr-try')).decision, 'allow', "not the manager's own call");
  assert.equal((await t.mgr.hook(MERGE, 'sub-retry', { agent_id: 'agent-1' })).decision, 'allow', "the subagent's retry");
});

test("#150: a merge the person agreed to in their words is not a subagent's to run; the manager's own still is", async () => {
  const t = setup();
  // Premise: without the person's word the merge is asked.
  assert.equal((await t.mgr.hook(MERGE, 'before')).decision, 'ask', 'no word yet: asked');
  t.store.addMessage('mgr', 'user', { text: 'merge #2264', here: true });
  const sub = await t.mgr.hook(MERGE, 'sub', { agent_id: 'agent-1' });
  assert.equal(sub.decision, 'ask', "a subagent's identical call: asked as usual");
  assert.ok(!t.mgr.events().some((e) => e.startsWith('Merge of #2264 allowed')), 'not noted as allowed');
  // The positive branch: the manager's own call is allowed on the same words.
  const own = await t.mgr.hook(MERGE, 'own');
  assert.equal(own.decision, 'allow', "the manager's own call");
  assert.match(own.reason, /Martin said yes to merging #2264 in what they typed/);
  // The events probe above finds the note when there is one (test review of PR #166, finding 2).
  assert.ok(t.mgr.events().some((e) => e.startsWith('Merge of #2264 allowed')), "the manager's own merge is noted as allowed");
});

test("#146: a subagent's refusal of a call the manager's open question already asks about is asked on its own", async () => {
  const t = setup();
  t.mgr.refuse('own', MERGE);
  t.mgr.refuse('own-2', MERGE);
  assert.equal(t.refusals().length, 1, "the manager's repeat is only noted, as before");
  t.mgr.refuse('sub', MERGE, '[Merge Without Review]', 'task-1');
  assert.deepEqual(t.refusals().map((q) => [q.details!.refusal!.toolUseId, q.details!.refusal!.byAgent ?? false]), [['own', false], ['sub', true]]);
});

// ---------------------------------------------------------------- the record of an away merge (issue #149)
// Simon's review of PR #147: "the away log records the command as sent and `repo: null`, so the morning report doesn't
// show which repository's PR went in. Record the pinned command and the repo from the URL."

test("#149: an allowed away merge is recorded with the repository of GitHub's link and the pinned command that ran; away_log shows both", async () => {
  // GitHub gives the repository's own spelling in its link; the merge named it in lower case, which -R allows.
  const t = setup({ gh: (pr) => JSON.stringify({ ...JSON.parse(NO_CHECKS), url: `https://github.com/Owner/Repo/pull/${pr}`, ...(pr === 14 ? { mergeable: 'CONFLICTING' } : {}) }) });
  t.away.start(later(), ['merge']);
  const sent = 'gh pr merge 12 -R owner/repo --squash';
  const ran = `gh pr merge https://github.com/Owner/Repo/pull/12 --match-head-commit ${HEAD} -R owner/repo --squash`;
  const out = await t.mgr.hook(sent, 'hook');
  assert.equal(out.decision, 'allow');
  assert.equal(out.updatedInput?.command, ran, 'premise: this is the command that runs');
  // The permission path (canUseTool) records its own allowed merge the same way.
  assert.deepEqual(await t.mgr.permission('gh pr merge 13 -R owner/repo', 'prompt'), {
    behavior: 'allow', updatedInput: { command: `gh pr merge https://github.com/Owner/Repo/pull/13 --match-head-commit ${HEAD} -R owner/repo`, description: 'Merge' },
  });
  // Held: nothing ran, so the record keeps the command as sent, and the repository as named.
  assert.equal((await t.mgr.hook('gh pr merge 14 -R owner/repo', 'held')).decision, 'ask');
  const records = t.away.log('mgr').records;
  assert.deepEqual(records.map((r) => [r.pr, r.allowed, r.repo, r.command]), [
    [12, true, 'Owner/Repo', ran],
    [13, true, 'Owner/Repo', `gh pr merge https://github.com/Owner/Repo/pull/13 --match-head-commit ${HEAD} -R owner/repo`],
    [14, false, 'owner/repo', 'gh pr merge 14 -R owner/repo'],
  ]);
  const log = formatLog(t.away.log('mgr'), t.away.current(), 'Martin');
  assert.ok(log.includes(`ALLOWED · merge · PR #12 (Owner/Repo)\n  command: ${ran}\n`), log);
  assert.ok(log.includes('HELD · merge · PR #14 (owner/repo)\n  command: gh pr merge 14 -R owner/repo\n'), log);
  t.away.stop();
});

test('#149: a link on another host than github.com is recorded with its host, as -R takes it', async () => {
  assert.equal(linkRepo('https://github.com/o/r/pull/3'), 'o/r');
  assert.equal(linkRepo('https://GitHub.com/o/r/pull/3'), 'o/r');
  assert.equal(linkRepo('https://ghe.example.com/o/r/pull/3'), 'ghe.example.com/o/r');
  const t = setup({ gh: (pr) => JSON.stringify({ ...JSON.parse(NO_CHECKS), url: `https://ghe.example.com/o/r/pull/${pr}` }) });
  t.away.start(later(), ['merge']);
  assert.equal((await t.mgr.hook('gh pr merge 3 -R ghe.example.com/o/r', 'ghe')).decision, 'allow');
  assert.equal(t.away.log('mgr').records[0]!.repo, 'ghe.example.com/o/r');
  t.away.stop();
});

test('#149: a value that starts with - goes through the pinned merge unchanged: read as the value both times, never as an option', () => {
  // --admin and --auto are held when they are options (classify); as a subject or body they are only words.
  const sent = `gh pr merge 12 -R o/r --subject --admin -b -x --body '--auto now' --squash`;
  assert.deepEqual(classify(sent), { kind: 'merge', pr: 12, repo: 'o/r' }, 'premise: the values are values, not options');
  const pin = { url: 'https://github.com/o/r/pull/12', head: HEAD };
  const ran = pinnedMerge(sent, pin);
  assert.ok('command' in ran);
  const w = words(ran.command);
  assert.ok(Array.isArray(w));
  // Each value stays right after its option, as the same word.
  for (const [flag, value] of [['--subject', '--admin'], ['-b', '-x'], ['--body', '--auto now']] as const) assert.equal(w[w.indexOf(flag) + 1], value, flag);
  assert.deepEqual(classify(ran.command), { kind: 'merge', pr: 12, repo: 'o/r' }, 'the pinned merge is still one plain merge');
  assert.deepEqual(pinnedMerge(ran.command, pin), ran, 'pinned again, it is the same command');
  // The positive branch: the same words as options are held.
  assert.equal(classify('gh pr merge 12 -R o/r --admin').kind, 'other');
});

// ---------------------------------------------------------------- issue #208: merges held by the suggested entry

/** A new project's command list (issue #208): the suggestions, with no merge pattern written by hand. */
const SUGGESTED = SUGGESTIONS.filter((x) => x.kind === 'command').map((x) => x.pattern);
const HELD_AS = 'Sensitive: Merging a pull request';

test('#208: with merges held by the suggested entry, an away merge that names its repository with -R or a PR link still goes through', async () => {
  const t = setup({ sensitive: SUGGESTED, gh: () => NO_CHECKS });
  const linked = 'gh pr merge https://github.com/o/r/pull/31 --squash';
  // Premise: not away, both are asked, by that entry.
  assert.deepEqual(await t.mgr.hook(MERGE, 'tu-0'), { decision: 'ask', reason: HELD_AS });
  assert.deepEqual(await t.mgr.hook(linked, 'tu-1'), { decision: 'ask', reason: HELD_AS });
  // Away without merge allowed: still asked.
  t.away.start(later(), ['devShip']);
  assert.equal((await t.mgr.hook(MERGE, 'tu-2')).decision, 'ask', 'merge not allowed: asked');
  t.away.stop();
  t.away.start(later(), ['merge']);
  const numbered = await t.mgr.hook(MERGE, 'tu-3');
  assert.equal(numbered.decision, 'allow');
  assert.match(numbered.reason, /^Allowed by away mode: PR #2264 open, mergeable/);
  const byLink = await t.mgr.hook(linked, 'tu-4');
  assert.equal(byLink.decision, 'allow');
  assert.match(byLink.reason, /^Allowed by away mode: PR #31 open, mergeable/);
  assert.deepEqual(t.away.log('mgr').records.filter((r) => r.allowed).map((r) => [r.kind, r.pr]), [['merge', 2264], ['merge', 31]]);
  // What away mode does not let through is held by the same entry: gh.exe is not its plain merge.
  assert.equal((await t.mgr.hook('gh.exe pr merge 2264 -R o/r --merge', 'tu-5')).decision, 'ask');
  t.away.stop();
});

test("#208: with merges held by the suggested entry, a merge the person's words named still goes through, once named", async () => {
  const t = setup({ sensitive: SUGGESTED });
  assert.deepEqual(await t.mgr.hook(MERGE, 'before'), { decision: 'ask', reason: HELD_AS }, 'no word yet: asked');
  t.store.addMessage('mgr', 'user', { text: 'merge #2264', here: true });
  const own = await t.mgr.hook(MERGE, 'own');
  assert.equal(own.decision, 'allow');
  assert.match(own.reason, /Martin said yes to merging #2264 in what they typed/);
  assert.deepEqual(await t.mgr.hook('gh pr merge 2265 -R o/r --merge', 'other'), { decision: 'ask', reason: HELD_AS }, 'another PR: asked');
});

test("#232: the merge hook reads this manager's own words since two days ago by a query, however many newer rows other sessions or its own replies add", async () => {
  const t = setup({ managers: { other: 'q' } });
  // Premise: without the person's word the merge is asked.
  assert.equal((await t.mgr.hook(MERGE, 'before')).decision, 'ask');
  // Another manager's words, typed and answered, never count for this one; nor do this manager's own words from three days ago.
  t.store.addMessage('other', 'user', { text: 'merge #2264', here: true });
  const theirs = t.store.createQuestion({ sessionId: 'other', question: 'Merge PR #2264?', options: null, addressedTo: 'user' });
  t.store.answerQuestion(theirs.id, 'Yes, merge it', 'user');
  t.store.addMessage('mgr', 'user', { text: 'merge #2264', here: true }, Date.now() - 3 * 24 * 3600_000);
  assert.equal((await t.mgr.hook(MERGE, 'not-ours')).decision, 'ask', "another session's words, or this one's too old: asked");
  // The positive branch for typed words: today's, under 450 newer replies (the old read took the newest 400 messages of every kind).
  t.store.addMessage('mgr', 'user', { text: 'merge #2264', here: true });
  for (let i = 0; i < 450; i++) t.store.addMessage('mgr', 'sdk', { type: 'assistant', message: { content: [{ type: 'text', text: `reply ${i}` }] } });
  const typed = await t.mgr.hook(MERGE, 'typed');
  assert.equal(typed.decision, 'allow');
  assert.match(typed.reason, /Martin said yes to merging #2264 in what they typed/);

  // The positive branch for an answer: this manager's question, answered before 600 answered questions of another
  // session (the old read took the newest 500 questions of every session).
  const u = setup({ managers: { other: 'q' } });
  const mine = u.store.createQuestion({ sessionId: 'mgr', question: 'Merge PR #2264?', options: null, addressedTo: 'user' });
  u.store.answerQuestion(mine.id, 'Yes, merge it', 'user');
  await new Promise((r) => setTimeout(r, 5));
  for (let i = 0; i < 600; i++) {
    const q = u.store.createQuestion({ sessionId: 'other', question: `Other ${i}?`, options: null, addressedTo: 'user' });
    u.store.answerQuestion(q.id, 'No', 'user');
  }
  const answered = await u.mgr.hook(MERGE, 'answered');
  assert.equal(answered.decision, 'allow');
  assert.match(answered.reason, new RegExp(`Martin said yes to merging #2264 in their answer to question #${mine.id}`));
});

// ---------------------------------------------------------------- 6. a held call returns at once (issue #262)
// Martin 2026-11-13, Ledung question #2174 ("a — Ready, the PC builds it now") and #2179 ("a — As recommended (A retry,
// B three buttons, C Bash + PowerShell)"). The issue's evidence: nine nights, about 37 hours, in which a held manager
// call was a prompt that held its turn, so its inbox (deliver returns while a prompt is pending) never moved.

const SHIP = 'npm run publish:dev';
const SHIP_SENSITIVE = String.raw`\bnpm\s+run\s+publish:dev\b`;

test('#262: a held dev ship with a chained tail returns at once, with away mode\'s hint on the form it lets through', async () => {
  const t = setup({ devShip: SHIP, sensitive: [MERGE_SENSITIVE, SHIP_SENSITIVE] });
  t.away.start(later(), ['merge', 'devShip']);
  // The form from the evidence (11-06 eve, 11-09): a cd before it and a tail chained on after.
  const out = await t.settle(t.mgr.call('Bash', { command: `cd x && ${SHIP} > ship.log; tail ship.log` }, { toolUseID: 'ship-1' }));
  assert.notEqual(out, 'waiting');
  const [q] = t.refusals();
  assert.equal(out !== 'waiting' && out.behavior, 'deny');
  assert.match(msg(out), new RegExp(`question #${q!.id}`));
  assert.match(msg(out), /send it as one plain command/, "away mode's form hint reaches the manager");
  assert.equal(t.store.pendingPermissions().length, 0, 'no prompt');
  // The positive branch: the plain dev ship goes through, so the hint leads somewhere.
  assert.equal((await t.settle(t.mgr.call('Bash', { command: SHIP }, { toolUseID: 'ship-2' })) as { behavior: string }).behavior, 'allow');
  t.away.stop();
});

test("#262: the manager's inbox is delivered when its turn ends after a held call; before, the prompt held it", async () => {
  const t = setup({ gh: () => FAILING });
  t.away.start(later(), ['merge']);
  t.store.updateSession('mgr', { status: 'running' });
  t.store.addInbox('mgr', 'manager:s', 'Worker finished: PR #12 is ready.');
  const out = await t.settle(t.mgr.permission(MERGE, 'held'));
  assert.equal(out !== 'waiting' && out.behavior, 'deny', 'returned at once');
  assert.equal(t.mgr.pushed.length, 0, 'nothing pushed in the middle of the turn');
  assert.equal(t.store.undeliveredInbox('mgr').length, 1, 'the report waits for the turn to end');
  t.mgr.turnEnds();
  assert.equal(t.mgr.pushed.length, 1, 'a delivery went into the session');
  assert.equal(t.store.undeliveredInbox('mgr').length, 0, "the worker's report was delivered to the manager");
  t.away.stop();
});

test("#262: Martin's Allow once lets the manager's exact retry through once; a changed command, a second retry or a subagent's call is not", async () => {
  const t = setup({ gh: () => FAILING });
  t.away.start(later(), ['merge']);
  await t.settle(t.mgr.permission(MERGE, 'held'));
  const [q] = t.refusals();
  // Premise: before the answer, the retry is not let through.
  assert.notEqual((await t.mgr.hook(MERGE, 'early')).decision, 'allow', 'not before Martin answers');
  assert.ok(t.store.answerQuestion(q!.id, 'Allow once', 'user'));
  assert.notEqual((await t.mgr.hook('gh pr merge 2265 -R o/r --merge', 'changed')).decision, 'allow', 'another PR: not covered');
  assert.notEqual((await t.mgr.hook(MERGE, 'sub', { agent_id: 'agent-1' })).decision, 'allow', "a subagent's identical call does not use the manager's grant");
  const retry = await t.mgr.hook(MERGE, 'retry');
  assert.equal(retry.decision, 'allow', 'the exact retry');
  assert.match(retry.reason, new RegExp(`question #${q!.id}`));
  assert.notEqual((await t.mgr.hook(MERGE, 'again')).decision, 'allow', 'a second run is not covered');
  t.away.stop();
});

test('#262: a retry Allow once let through that Claude Code still brings to the permission path is allowed, not held again', async () => {
  const t = setup({ gh: () => FAILING });
  t.away.start(later(), ['merge']);
  await t.settle(t.mgr.permission(MERGE, 'held'));
  const [q] = t.refusals();
  t.store.answerQuestion(q!.id, 'Allow once', 'user');
  assert.equal((await t.mgr.hook(MERGE, 'retry')).decision, 'allow');
  const [reads, logged] = [t.viewed.length, t.away.log('mgr').records.length];
  assert.deepEqual(await t.settle(t.mgr.permission(MERGE, 'retry')), { behavior: 'allow', updatedInput: { command: MERGE, description: 'Merge' } });
  assert.equal(t.refusals().length, 1, 'no new question');
  // Code review Minor 1: Martin's tap ran it, so the morning report must not show it held, and GitHub is not read again.
  assert.equal(t.away.log('mgr').records.length, logged, 'no "held" record for the call Martin allowed');
  assert.equal(t.viewed.length, reads, 'GitHub not read again');
  // The positive branch: the same command under a call no grant let through is held, as a new question, read and logged.
  const other = await t.settle(t.mgr.permission(MERGE, 'later'));
  assert.equal(other !== 'waiting' && other.behavior, 'deny');
  assert.equal(t.refusals().length, 2);
  assert.equal(t.away.log('mgr').records.length, logged + 1, 'the held call is in the away log');
  assert.ok(t.viewed.length > reads, 'GitHub read for it');
  t.away.stop();
});

test("#262: Martin's Deny grants nothing, and the answers tell the manager what they mean, retry only if still needed", async () => {
  const t = setup({ gh: () => FAILING });
  t.away.start(later(), ['merge']);
  await t.settle(t.mgr.permission(MERGE, 'a'));
  await t.settle(t.mgr.permission('gh pr merge 2265 -R o/r --merge', 'b'));
  const [denied, allowed] = t.refusals().sort((x, y) => x.id - y.id);
  t.store.answerQuestion(denied!.id, 'Deny', 'user');
  t.store.answerQuestion(allowed!.id, 'Allow once', 'user');
  assert.notEqual((await t.mgr.hook(MERGE, 'after-deny')).decision, 'allow', 'Deny: nothing let through');
  const no = refusalAnswerText(t.store.getQuestion(denied!.id)!, 'Martin');
  assert.match(no, /^Martin declined the call away mode held/);
  const yes = refusalAnswerText(t.store.getQuestion(allowed!.id)!, 'Martin');
  assert.match(yes, /^Martin allowed, once, the call away mode held/);
  assert.match(yes, /If it is still needed, retry exactly this call now, one time, unchanged/);
  assert.doesNotMatch(yes, /classifier/);
  t.away.stop();
});

test('#262: the same held call while its question is open raises no second question, and names the open one', async () => {
  const t = setup({ gh: () => FAILING });
  t.away.start(later(), ['merge']);
  await t.settle(t.mgr.permission(MERGE, 'a'));
  const [q] = t.refusals();
  const again = await t.settle(t.mgr.permission(MERGE, 'b'));
  assert.equal(again !== 'waiting' && again.behavior, 'deny');
  assert.match(msg(again), new RegExp(`^Still held for Martin as Ledung question #${q!.id}, which is still open`));
  assert.equal(t.refusals().length, 1, 'no second question');
  // A subagent's identical call is not the manager's repeat: its own question, so its Allow once is its own (#146).
  const sub = await t.settle(t.mgr.call('Bash', { command: MERGE, description: 'Merge' }, { toolUseID: 'sub', agentID: 'agent-1' }));
  assert.equal(sub !== 'waiting' && sub.behavior, 'deny');
  const subQ = t.refusals().find((x) => x.id !== q!.id);
  assert.equal(subQ?.details?.refusal?.byAgent, true, "a second question, the subagent's");
  assert.doesNotMatch(msg(sub), /^Still held/);
  // The positive branch: another call is its own question.
  await t.settle(t.mgr.permission('gh pr merge 2265 -R o/r --merge', 'c'));
  assert.equal(t.refusals().length, 3);
  t.away.stop();
});

test("#262: the held call's result is not read as a classifier refusal, so it raises no second question", async () => {
  const t = setup({ gh: () => FAILING });
  t.away.start(later(), ['merge']);
  const out = await t.settle(t.mgr.permission(MERGE, 'held'));
  assert.equal(t.refusals().length, 1);
  // Claude Code gives the deny message back as the call's error result.
  t.mgr.failed('held', MERGE, msg(out));
  await t.flush();
  assert.equal(t.refusals().length, 1, 'still one question');
  assert.equal(t.store.refusedCalls('mgr').length, 0, 'nor recorded as a refused call (#548)');
  // The positive branch: a real classifier refusal of another call in the same stream is one (since #548 recorded, and
  // asked when it is needed).
  t.mgr.refuse('real', 'git push --force origin main', 'Force push');
  await t.flush();
  assert.deepEqual(t.store.refusedCalls('mgr').map((c) => c.toolUseId), ['real']);
  t.away.stop();
});

test("#262: a manager's own sensitive PowerShell call while away returns at once, saying away mode judges only Bash", async () => {
  const t = setup();
  t.away.start(later(), ['merge']);
  const out = await t.settle(t.mgr.call('PowerShell', { command: MERGE }, { toolUseID: 'ps' }));
  assert.equal(out !== 'waiting' && out.behavior, 'deny');
  assert.match(msg(out), /away mode judges only Bash commands/);
  assert.equal(t.store.pendingPermissions().length, 0, 'no prompt');
  assert.equal(t.refusals()[0]!.details!.refusal!.toolName, 'PowerShell');
  assert.deepEqual(t.away.log('mgr').records.map((r) => r.allowed), [false], 'in the away log for the morning report');
  t.away.stop();
});

test("#262: a subagent's held call is the subagent's question: its Allow once is not the manager's own", async () => {
  const t = setup({ gh: () => FAILING });
  t.away.start(later(), ['merge']);
  const out = await t.settle(t.mgr.call('Bash', { command: MERGE, description: 'Merge' }, { toolUseID: 'sub', agentID: 'agent-1' }));
  assert.equal(out !== 'waiting' && out.behavior, 'deny');
  const [q] = t.refusals();
  assert.equal(q!.details!.refusal!.byAgent, true);
  t.store.answerQuestion(q!.id, 'Allow once', 'user');
  assert.notEqual((await t.mgr.hook(MERGE, 'own')).decision, 'allow', "the manager's own call is not covered");
  assert.equal((await t.mgr.hook(MERGE, 'sub-retry', { agent_id: 'agent-1' })).decision, 'allow', "the subagent's retry is");
  t.away.stop();
});

test('#262: what keeps the prompt: a re-sent request, and a session\'s held dev ship', async () => {
  const t = setup({ gh: () => FAILING, devShip: SHIP, sensitive: [MERGE_SENSITIVE, SHIP_SENSITIVE] });
  // A prompt from before issue #820, which made a manager's own new one a question while not away too.
  const merge = { command: MERGE, description: 'Merge' };
  t.store.createPermission({ id: 'old', sessionId: 'mgr', toolName: 'Bash', input: merge, title: null, reason: null, requestId: 'req-1', sensitive: 'gh pr merge' });
  t.away.start(later(), ['merge', 'devShip']);
  // The host re-sends that request after a restart, now while away: the prompt already on screen, not held anew.
  assert.equal(await t.settle(t.mgr.call('Bash', merge, { toolUseID: 'home', requestId: 'req-1' })), 'waiting');
  // A session's held dev ship: a prompt to its manager, which its manager's turn doesn't wait on (#408).
  assert.equal(await t.settle(t.worker.call('Bash', { command: `${SHIP} > run.log; echo done` }, { toolUseID: 'w' })), 'waiting');
  const prompts = t.store.pendingPermissions();
  assert.equal(prompts.filter((p) => p.sessionId === 'mgr').length, 1, "the manager's re-sent request is the one prompt");
  assert.equal(prompts.find((p) => p.sessionId === 's')!.addressedTo, 'mgr');
  assert.equal(t.refusals().length, 0, 'no held question for any of them');
  // The positive branch on the same sessions and period: the manager's own held call returns as a question.
  assert.equal((await t.settle(t.mgr.permission(MERGE, 'held')) as { behavior: string }).behavior, 'deny');
  assert.equal(t.refusals().length, 1);
  t.away.stop();
});

// ---------------------------------------------------------------- merge-cleanup (issue #213)
// The command is the issue's evidence of 2026-11-10 with its paths made generic. No sensitive pattern names it anywhere
// here (setup's list holds only `gh pr merge`), so what these show needs no change to a project's settings.

const CLEANUP = 'python C:/work/agent-workflow/tools/lead/merge-cleanup 211 -R o/r';

test('#213: while the person is here, merge-cleanup runs with no prompt and no away record; while away it is a merge', async () => {
  const t = setup();
  for (const who of [t.mgr, t.worker]) assert.equal((await who.hook(CLEANUP, 'here')).decision, 'none', 'left to Claude Code, as before');
  assert.equal(t.viewed.length, 0);
  t.away.start(later(), ['merge']);
  // The positive branch, same session and list: away, it is allowed on the floors, ahead of the classifier.
  const out = await t.mgr.hook(CLEANUP, 'away');
  assert.equal(out.decision, 'allow');
  assert.match(out.reason, /^Allowed by away mode: PR #211 open, mergeable, no failing checks, 1 check green$/);
  assert.equal((out as { updatedInput?: Record<string, unknown> }).updatedInput?.command, CLEANUP, 'it runs as sent: the script takes no head commit');
  assert.deepEqual(t.viewed.map((v) => v.slice(0, 2)), [[211, 'o/r']]);
  t.away.end();
  assert.equal((await t.mgr.hook(CLEANUP, 'back')).decision, 'none', 'after Back: as before');
  assert.equal(t.away.log('mgr').records.length, 1, 'only the one while away is recorded');
  t.away.stop();
});

test('#213: away_log lists merge-cleanup as a merge with its PR, repository and floors', async () => {
  const t = setup({ gh: (pr) => (pr === 212 ? FAILING : NO_CHECKS) });
  t.away.start(later(), ['merge']);
  const accepted = `${CLEANUP} --accept-form 'read the diff; only the line goes'`;
  assert.equal((await t.mgr.hook(accepted, 'ok')).decision, 'allow');
  assert.equal((await t.mgr.hook(CLEANUP.replace('211', '212'), 'bad')).decision, 'ask');
  const text = formatLog(t.away.log('mgr'), t.away.current(), 'Martin');
  assert.match(text, /ALLOWED · merge · PR #211 \(o\/r\)\n {2}command: .*--accept-form 'read the diff; only the line goes'\n {2}floors: pass open; pass mergeable; pass no failing checks; pass no checks at all\n/);
  assert.match(text, /HELD · merge · PR #212 \(o\/r\)\n.*\n {2}floors: .*FAIL failing checks: ci/);
  t.away.stop();
});

test('#213: a merge-cleanup whose floors fail, or with merge not allowed, is held as a question; Allow once lets it run', async () => {
  const t = setup({ gh: () => FAILING });
  t.away.start(later(), ['merge']);
  assert.equal((await t.mgr.hook(CLEANUP, 'h1')).decision, 'ask');
  const held = await t.settle(t.mgr.permission(CLEANUP, 'h1'));
  assert.equal(held !== 'waiting' && held.behavior, 'deny');
  assert.match(msg(held), /failing checks: ci/);
  assert.equal(t.viewed.length, 1, 'GitHub asked once');
  assert.equal(t.away.log('mgr').records.length, 1, 'recorded once');
  t.store.answerQuestion(t.refusals()[0]!.id, 'Allow once', 'user');
  assert.equal((await t.mgr.hook(CLEANUP, 'h2')).decision, 'allow', "the person's Allow once");
  t.away.start(later(), ['devShip']);
  assert.equal((await t.mgr.hook(CLEANUP, 'h3')).decision, 'ask');
  assert.match(msg(await t.settle(t.mgr.permission(CLEANUP, 'h3'))), /did not allow merge/);
  t.away.stop();
});

test("#213: while away, an ordinary session's merge-cleanup waits for the person, as its gh pr merge does", async () => {
  const t = setup();
  t.away.start(later(), ['merge']);
  assert.equal((await t.worker.hook(CLEANUP, 'w')).decision, 'ask');
  assert.equal(await t.settle(t.worker.permission(CLEANUP, 'w')), 'waiting');
  assert.ok(t.store.pendingPermissions()[0]!.sensitive, 'only the person allows it');
  assert.equal(t.viewed.length, 0);
  t.away.stop();
});

test("#213: while away, the person's yes to one merge does not let a merge-cleanup of another PR run with it", async () => {
  const t = setup();
  const q = t.store.createQuestion({ sessionId: 'mgr', question: 'Merge PR #5?', options: ['Merge it', 'Wait'], addressedTo: 'user' });
  t.store.answerQuestion(q.id, 'Merge it', 'user');
  t.away.start(later(), []);
  // Premise: the yes lets its own merge run.
  assert.equal((await t.mgr.hook('gh pr merge 5 -R o/r', 'one')).decision, 'allow');
  assert.equal((await t.mgr.hook(`gh pr merge 5 -R o/r && ${CLEANUP}`, 'two')).decision, 'ask');
  t.away.stop();
});

test('#213: an Allow always for merge-cleanup given while the person is here does not run it while they are away', async () => {
  const t = setup();
  t.store.addAllowedCall({ project: 'p', toolName: 'Bash', command: CLEANUP, sensitive: false, allowedBy: 'Martin', questionId: 7 });
  // Premise: here, the rule lets it run.
  assert.equal((await t.mgr.hook(CLEANUP, 'here')).decision, 'allow');
  t.away.start(later(), ['devShip']);
  assert.equal((await t.mgr.hook(CLEANUP, 'away')).decision, 'ask');
  t.away.stop();
});
