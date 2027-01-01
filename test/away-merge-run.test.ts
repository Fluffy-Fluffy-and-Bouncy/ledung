// An away merge moves the run whose open review asked for it (issue #210; run-27 stood at "Owner: merge?" on 2026-11-10
// after away mode had merged its PR). Through the real session manager, its run engine and a manager's own hooks as
// Claude Code calls them, on a flow with the evidence's blocks; only GitHub is a stand-in, which says a pull request is
// merged once the test's gh has merged it. What each case expects comes from the issue's Done list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { Session } from '../src/sessions/session.ts';
import type { AwayMerges } from '../src/sessions/away-merge.ts';
import type { FlowRun } from '../src/shared/flow-run.ts';
import type { SessionInfo } from '../src/shared/protocol.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { removeTemp } from './temp.ts';

const HEAD = 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00';
const MERGE = 'gh pr merge 12 -R o/r --merge';
const PINNED = `gh pr merge https://github.com/o/r/pull/12 --match-head-commit ${HEAD} -R o/r --merge`;
const REFUSED = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Prompt Injection]. If you have other tasks that don\'t depend on this action, continue working on those.';
const review = { solving: 'VAT was added twice.', done: 'It is added once.' };
const FLOW = {
  version: 1, title: 'Fixes', start: 'build',
  blocks: [
    { id: 'build', kind: 'work', title: 'Build', runs: 'manager', outcomes: [{ word: 'PR opened', to: 'owner-merge' }] },
    { id: 'owner-merge', kind: 'person', title: 'Owner: merge?', runs: 'person', ask: 'review', outcomes: [{ word: 'Accepted', to: 'merge' }, { word: 'Changes needed', to: 'build' }] },
    { id: 'merge', kind: 'work', title: 'Merge', runs: 'manager', outcomes: [{ word: 'Merged', end: true }] },
  ],
};

/** Two hours ahead, so the period never runs out during a test. */
const later = () => {
  const t = new Date(Date.now() + 2 * 3600_000);
  return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
};
const until = async (done: () => boolean, what: string) => {
  for (let i = 0; i < 300; i++) {
    if (done()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Never came: ${what}`);
};

type Hook = (input: unknown, id: string, o: { signal: AbortSignal }) => Promise<{ hookSpecificOutput?: { permissionDecision?: string } }>;

async function setup(opts: { provider?: 'claude' | 'codex'; flow?: object } = {}) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-210-')));
  fs.mkdirSync(path.join(folder, '.ledung', 'workflow'), { recursive: true });
  fs.writeFileSync(path.join(folder, '.ledung', 'workflow', 'flow.json'), JSON.stringify(opts.flow ?? FLOW));
  const db = openDatabase(':memory:');
  const store = new Store(db);
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({
    userName: 'Ada', projects: [{ name: 'shop', runner: 'local', path: folder, sensitive: { commandPatterns: [String.raw`\bgh\s+pr\s+merge\b`] } }],
  }), store, () => {}));
  // A question's explanation (#891) would start a real Claude Code: not this test's subject.
  (manager as unknown as { explainQuestion: () => void }).explainQuestion = () => {};
  store.createSession({ id: 'mgr', project: 'shop', runner: 'local', title: 'Manager: shop', parentId: null, permissionMode: 'auto', role: 'manager', provider: opts.provider ?? 'claude' });
  store.updateSession('mgr', { status: 'idle' });
  manager.projectStore.setManager('shop', 'mgr');
  /** GitHub: the merged pull requests, those there are, and how often one was read. */
  const github = { merged: new Set<number>(), pulls: [12, 13], reads: 0 };
  const inner = manager as unknown as { sessionOptions(p: unknown, i: SessionInfo): object; flowRuns: SessionManager['flowRuns'] };
  const session = new Session({
    info: store.getSession('mgr')!, ...inner.sessionOptions(manager.projectStore.get('shop')!.config, store.getSession('mgr')!),
    runner: {
      cwd: folder, currentBranch: async () => null, skillFiles: async () => [],
      gitState: async () => ({ head: 'main', config: 'remote.origin.url https://github.com/o/r.git', refs: '' }),
      pullRequestView: async (pr: number, repo: string) => {
        github.reads++;
        return { json: JSON.stringify({ state: github.merged.has(pr) ? 'MERGED' : 'OPEN', mergeable: 'MERGEABLE', statusCheckRollup: [], url: `https://github.com/${repo.replace(/^https:.*/, 'o/r')}/pull/${pr}`, headRefOid: HEAD }) };
      },
      ghApi: async (args: string[]) => {
        const n = Number(/\/issues\/(\d+)$/.exec(args[0]!)?.[1]);
        return { ok: true, stdout: JSON.stringify({ number: n, state: 'open', ...(github.pulls.includes(n) ? { pull_request: {} } : {}) }) };
      },
    } as never,
  } as never);
  // Running, as far as the manager can tell, and its inbox left for the test to read: nothing is ever resumed.
  (manager as unknown as { live: Map<string, unknown> }).live.set('mgr', { deliver: () => {}, awayChanged: () => {}, info: store.getSession('mgr') });
  const s = session as unknown as { q: unknown; input: unknown; awayMerges?: AwayMerges; onMessage(m: unknown): void };
  s.q = {};
  s.input = { push: () => {} };
  // Seconds between the looks at GitHub, shortened.
  if (s.awayMerges) s.awayMerges.waits = [0, 0.05, 0.05];
  const hooks = async (name: 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure') =>
    (await session.claudeOptions({ onLine: () => {}, onStderr: () => {} })).hooks![name]![0]!.hooks[0]! as unknown as Hook;
  const signal = { signal: new AbortController().signal };
  let calls = 0;
  /** A Bash call as Claude Code makes it: Ledung's hook, then, allowed (or asked and `allows`: by the person), gh, then the hook after it. */
  const bash = async (command: string, gh: { merges?: number; fails?: boolean; allows?: boolean; meanwhile?: () => Promise<void> } = {}) => {
    const id = `tu-${++calls}`;
    const out = await (await hooks('PreToolUse'))({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: folder, tool_use_id: id }, id, signal);
    const decision = out.hookSpecificOutput?.permissionDecision ?? 'none';
    if (decision !== 'allow' && !(decision === 'ask' && gh.allows)) return decision;
    await gh.meanwhile?.();
    if (gh.merges) github.merged.add(gh.merges);
    const event = gh.fails ? 'PostToolUseFailure' : 'PostToolUse';
    await (await hooks(event))({ hook_event_name: event, tool_name: 'Bash', tool_input: { command }, tool_use_id: id, ...(gh.fails ? { error: 'failed to delete local branch' } : { tool_response: {} }) }, id, signal);
    return decision;
  };
  const runs = inner.flowRuns;
  const get = (id = 'run-1') => runs.list('shop').find((r: FlowRun) => r.id === id)!;
  /** A run brought to its merge review, written up by the manager as its ask_user does. */
  const atReview = async (title: string, run = 'run-1', refs = ['#7', 'PR #12']) => {
    await runs.start('mgr', { title: 'Fix the cart total' });
    await runs.step('mgr', { run, outcome: 'PR opened', note: 'PR #12' });
    const { tag, tier } = await runs.writeUp('mgr', { run, block: 'owner-merge', signOff: true });
    const q = store.createQuestion({ sessionId: 'mgr', question: title, options: null, addressedTo: 'user', details: { title, tier, refs, review, run: tag } });
    runs.writeUpAsked(q);
    assert.equal(get(run).question, q.id, 'premise: the run waits on the review');
    return q.id;
  };
  const inbox = () => store.undeliveredInbox('mgr').map((i) => i.text);
  return { store, manager, session, s, runs, github, bash, get, atReview, inbox, folder, done: () => { manager.away.stop(); db.close(); removeTemp(folder); } };
}

test('#210: an away merge of the PR a run\'s open review asks for moves the run on by itself, says so in its history, and withdraws the review', async () => {
  const t = await setup();
  try {
    const id = await t.atReview('Merge PR #12: the cart total is right again');
    t.manager.away.start(later(), ['merge']);
    assert.equal(await t.bash(MERGE, { merges: 12 }), 'allow');
    // Moved by the time the call's hook answers, so the manager can't report the step in between.
    const run = t.get();
    assert.equal(run.at, 'merge', 'where Accepted leads');
    assert.equal(run.question, null);
    const step = run.history.at(-1)!;
    assert.equal(step.word, 'Merged away, nobody was asked');
    assert.equal(step.by, 'away mode');
    assert.match(step.note!, /^PR #12 was merged by manager "Manager: shop" while Ada was away; away mode allowed it\. Review #\d+ was withdrawn with no answer\.$/);
    assert.doesNotMatch(JSON.stringify([run.history, run.counts]), /accepted/i, "never as the person's word");
    const q = t.store.getQuestion(id)!;
    assert.equal(q.status, 'withdrawn');
    assert.equal(q.answer, null);
    assert.match(q.withdrawnReason!, /^PR #12 was merged while you were away: away mode allowed it/);
    assert.equal(t.store.listQuestions().filter((x) => x.status === 'open').length, 0, 'nothing left in Waiting for you');
    const told = t.inbox().filter((x) => x.includes('PR #12 was merged in away mode'));
    assert.equal(told.length, 1);
    assert.match(told[0]!, /The merge is done: don't merge it again, and don't report "Owner: merge\?"\.[^]*goes to "Merge"/);
    assert.match(await t.runs.status('mgr', 'run-1'), /Owner: merge\?: "Merged away, nobody was asked" by away mode → Merge/);
    // No Decision comment: nothing was answered, so no merge record is made.
    assert.equal(t.store.database.prepare('SELECT count(*) AS n FROM merge_records').get()!.n, 0);
    // The run goes on from there as after any step.
    await t.runs.step('mgr', { run: 'run-1', outcome: 'Merged' });
    assert.equal(t.get().ending, 'Merged');
  } finally { t.done(); }
});

test("#210: the run step's own title counts too, a gh that failed after merging counts, and only the run that asks for that PR moves", async () => {
  const t = await setup();
  try {
    const other = await t.atReview('Merge PR #13: the login page', 'run-1', ['PR #13']);
    const mine = await t.atReview('The cart total is right again', 'run-2');
    t.manager.away.start(later(), ['merge']);
    assert.equal(await t.bash(`${MERGE} --delete-branch`, { merges: 12, fails: true }), 'allow');
    assert.equal(t.get('run-2').at, 'merge');
    assert.equal(t.store.getQuestion(mine)!.status, 'withdrawn');
    assert.equal(t.get('run-1').at, 'owner-merge', 'another PR\'s review stays');
    assert.equal(t.store.getQuestion(other)!.status, 'open');
  } finally { t.done(); }
});

test('#210: allowed is not merged: the run waits until GitHub says so, and stays when it never does or the classifier refused the call', async () => {
  const t = await setup();
  try {
    const id = await t.atReview('Merge PR #12: the cart total');
    t.manager.away.start(later(), ['merge']);
    assert.equal(await t.bash(MERGE, { fails: true }), 'allow');
    const reads = t.github.reads;
    await until(() => t.github.reads > reads, 'the second look after a failed call');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(t.github.reads, reads + 1, 'no more looks after a failed call');
    assert.equal(t.get().at, 'owner-merge');
    assert.equal(t.store.getQuestion(id)!.status, 'open');
    // Refused by Claude Code after Ledung's allow: it never ran, so GitHub is not asked.
    const pre = (await t.session.claudeOptions({ onLine: () => {}, onStderr: () => {} })).hooks!.PreToolUse![0]!.hooks[0]! as unknown as Hook;
    await pre({ tool_name: 'Bash', tool_input: { command: MERGE } }, 'refused', { signal: new AbortController().signal });
    const before = t.github.reads;
    t.s.onMessage({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'refused', name: 'Bash', input: { command: MERGE } }] } });
    t.s.onMessage({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'refused', is_error: true, content: REFUSED }] } });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(t.github.reads, before);
    // In the background: the call ends before the merge, and a later look finds it.
    assert.equal(await t.bash(MERGE), 'allow');
    assert.equal(t.get().at, 'owner-merge');
    t.github.merged.add(12);
    await until(() => t.get().at === 'merge', 'the run moving at a later look');
    assert.equal(t.store.getQuestion(id)!.status, 'withdrawn');
  } finally { t.done(); }
});

test("#210: with the person here nothing changes: the merge moves no run, and the answer moves it as the person's own", async () => {
  const t = await setup();
  try {
    const id = await t.atReview('Merge PR #12: the cart total');
    // Asked, allowed by the person, and run to its end, past every look an away merge would get.
    assert.equal(await t.bash(MERGE, { merges: 12, allows: true }), 'ask');
    assert.ok(t.github.merged.has(12), 'premise: the merge happened');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(t.get().at, 'owner-merge');
    assert.equal(t.store.getQuestion(id)!.status, 'open');
    await t.manager.answerQuestion(id, 'Accepted.');
    const step = t.get().history.at(-1)!;
    assert.deepEqual([step.word, step.by, step.to, step.unanswered], ['Accepted', 'Ada', 'merge', undefined]);
  } finally { t.done(); }
});

test("#210: the person's answer that comes while the away merge runs moves the run, not the merge", async () => {
  const t = await setup();
  try {
    const id = await t.atReview('Merge PR #12: the cart total');
    t.manager.away.start(later(), ['merge']);
    await t.bash(MERGE, { merges: 12, meanwhile: async () => { await t.manager.answerQuestion(id, 'Changes needed: rounding'); } });
    assert.deepEqual(t.get().history.map((h) => [h.word, h.by]), [['PR opened', 'manager "Manager: shop"'], ['Changes needed', 'Ada']]);
    assert.equal(t.store.getQuestion(id)!.answer, 'Changes needed: rounding');
  } finally { t.done(); }
});

test("#210: an answer that comes while Ledung reads the flow for the move still wins", async () => {
  const t = await setup();
  try {
    const id = await t.atReview('Merge PR #12: the cart total');
    t.manager.away.start(later(), ['merge']);
    const ports = (t.runs as unknown as { p: { flows(p: string): Promise<unknown> } }).p;
    const read = ports.flows;
    let answered: Promise<unknown> | null = null;
    // The next read of the flow is the away merge's: the answer is stored during it.
    ports.flows = async (p) => {
      ports.flows = read;
      const flows = await read(p);
      answered = t.manager.answerQuestion(id, 'Changes needed: rounding');
      return flows;
    };
    await t.bash(MERGE, { merges: 12 });
    assert.ok(answered, 'premise: the answer came during the move');
    await answered;
    assert.deepEqual(t.get().history.map((h) => h.word), ['PR opened', 'Changes needed']);
    assert.equal(t.store.getQuestion(id)!.status, 'answered');
  } finally { t.done(); }
});

test("#210: another repository's pull request of the same number moves nothing", async () => {
  const t = await setup();
  try {
    const id = await t.atReview('Merge PR #12: the cart total');
    t.manager.away.start(later(), ['merge']);
    assert.equal(await t.bash('gh pr merge 12 -R other/repo --merge', { merges: 12 }), 'allow');
    assert.equal(t.get().at, 'owner-merge');
    assert.equal(t.store.getQuestion(id)!.status, 'open');
    // The same number in the project's own repository does.
    t.github.merged.clear();
    assert.equal(await t.bash(MERGE, { merges: 12 }), 'allow');
    assert.equal(t.get().at, 'merge');
  } finally { t.done(); }
});

test('#210: a review that asks for something else, or for the merge on a condition, stays the person\'s after an away merge', async () => {
  for (const [title, refs] of [['Merge PR #12: not before Monday', ['PR #12']], ['Merge PR #12: the cart total', ['other/repo#12']], ['Close PR #12 without merging it', ['PR #12']]] as const) {
    const t = await setup();
    try {
      const id = await t.atReview(title, 'run-1', [...refs]);
      t.manager.away.start(later(), ['merge']);
      assert.equal(await t.bash(MERGE, { merges: 12 }), 'allow');
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(t.get().at, 'owner-merge', title);
      assert.equal(t.store.getQuestion(id)!.status, 'open', title);
    } finally { t.done(); }
  }
});

test('#210: an accepting outcome with a check is left for the manager to report, and it is told so', async () => {
  const flow = structuredClone(FLOW) as { blocks: { outcomes: object[] }[] };
  flow.blocks[1]!.outcomes[0] = { word: 'Accepted', to: 'merge', check: { name: 'play-check' } };
  const t = await setup({ flow });
  try {
    await t.atReview('Merge PR #12: the cart total');
    t.manager.away.start(later(), ['merge']);
    await t.bash(MERGE, { merges: 12 });
    assert.equal(t.get().at, 'owner-merge');
    assert.ok(t.inbox().some((x) => /could not move by itself: "Accepted" of "Owner: merge\?" has a check/.test(x)));
  } finally { t.done(); }
});

test("#210: a manager reporting a person's step the person has not answered is marked as its own report; one after an answer, or at its own step, is not", async () => {
  const t = await setup();
  try {
    const id = await t.atReview('Merge PR #12: the cart total');
    const said = await t.runs.step('mgr', { run: 'run-1', outcome: 'Accepted' });
    assert.match(said, /^Recorded "Accepted" for "Owner: merge\?", marked in its history as your own report, as Ledung has no answer from Ada to this step: /);
    assert.deepEqual(t.get().history.map((h) => h.unanswered), [undefined, true]);
    assert.equal(t.store.getQuestion(id)!.status, 'withdrawn');
    assert.match(await t.runs.status('mgr', 'run-1'), /"Accepted" by manager "Manager: shop", its own report \(Ledung has no answer from Ada to this step\) → Merge/);
    // Answered in words that are none of the outcomes, which the manager then reads and reports.
    const second = await t.atReview('Merge PR #12: the cart total', 'run-2');
    t.store.answerQuestion(second, 'Ask Bo first, then go on.', 'user');
    await t.runs.onAnswered(t.store.getQuestion(second)!);
    assert.equal(t.get('run-2').at, 'owner-merge', 'premise: the answer moved nothing');
    assert.doesNotMatch(await t.runs.step('mgr', { run: 'run-2', outcome: 'Accepted' }), /your own report/);
    assert.equal(t.get('run-2').history.at(-1)!.unanswered, undefined);
  } finally { t.done(); }
});

test("#210: an answer from an earlier round doesn't cover the manager's own report in the next one", async () => {
  const t = await setup();
  try {
    const first = await t.atReview('Merge PR #12: the cart total');
    await t.manager.answerQuestion(first, 'Changes needed: rounding');
    assert.equal(t.get().at, 'build', 'premise: the answer sent it back');
    // The next round begins later than that answer, also on a clock of whole milliseconds.
    await new Promise((r) => setTimeout(r, 5));
    await t.runs.step('mgr', { run: 'run-1', outcome: 'PR opened' });
    await t.runs.step('mgr', { run: 'run-1', outcome: 'Accepted' });
    assert.deepEqual(t.get().history.map((h) => [h.word, h.unanswered]), [['PR opened', undefined], ['Changes needed', undefined], ['PR opened', undefined], ['Accepted', true]]);
  } finally { t.done(); }
});

test("#210: a Codex manager's away merge, sent pinned, moves the run once its command has ended", async () => {
  const t = await setup({ provider: 'codex' });
  try {
    const id = await t.atReview('Merge PR #12: the cart total');
    t.manager.away.start(later(), ['merge']);
    const gate = t.session as unknown as { onPermission(n: string, i: object, o: object): Promise<{ behavior: string }> };
    assert.equal((await gate.onPermission('Bash', { command: PINNED }, { signal: new AbortController().signal, toolUseID: 'item-1' })).behavior, 'allow');
    assert.equal(t.get().at, 'owner-merge', 'allowed, not yet merged');
    t.github.merged.add(12);
    t.s.onMessage({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'item-1', is_error: false, content: 'merged' }] } });
    await until(() => t.get().at === 'merge', 'the run moving');
    assert.equal(t.store.getQuestion(id)!.status, 'withdrawn');
    // One its hook held first runs again under another id: looked for from the allow on.
    const again = await t.atReview('Merge PR #13: the login page', 'run-2', ['PR #13']);
    const held = PINNED.replace('/12 ', '/13 ');
    assert.equal((await gate.onPermission('Bash', { command: held }, { signal: new AbortController().signal, toolUseID: 'item-2', requestId: 'codex-hook:item-2' })).behavior, 'allow');
    t.github.merged.add(13);
    await until(() => t.get('run-2').at === 'merge', 'the second run moving');
    assert.equal(t.store.getQuestion(again)!.status, 'withdrawn');
  } finally { t.done(); }
});
