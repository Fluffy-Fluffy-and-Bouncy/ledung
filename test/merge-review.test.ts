// An "Accepted." on a review that asks for one PR's merge lets the manager's plain `gh pr merge N` through (issue #192);
// every other review, and every other answer to one, is asked about as before. Through the manager's own PreToolUse
// hook, with the answers the review page sends (requestAnswer). The titles have the shapes managers really use
// ("Merge PR #12: …"; a run's step "Owner: merge?"); what each case expects comes from the issue's Done list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { Management } from '../src/sessions/management.ts';
import { Session } from '../src/sessions/session.ts';
import { ALLOW_ALWAYS, ALLOW_ALWAYS_SENSITIVE, ALLOW_ONCE, DENY, refusalQuestion } from '../src/sessions/refusals.ts';
import { CONFIRM, DROP, KEEP } from '../src/shared/orders.ts';
import { requestAnswer, type AnswerParts } from '../src/shared/requests.ts';
import type { QuestionInfo, QuestionShot } from '../src/shared/protocol.ts';
import type { QuestionDetails } from '../src/shared/questions.ts';

const MERGE = 'gh pr merge 12 -R o/r --merge';
const review = { solving: 'VAT was added twice.', done: 'It is added once.' };
/** The merge review as a manager writes it: #7 is the issue, PR #12 the pull request. */
const MERGE_12: QuestionDetails = { title: 'Merge PR #12: the cart total is right again', refs: ['#7', 'PR #12'], review };
const STEP = { run: 'run-3', block: 'merge-ask', runTitle: 'Fix the cart total', blockTitle: 'Owner: merge?', writeUp: true };

/** What GitHub has: these numbers are pull requests, every other one below 100 an issue, the rest nothing. */
const PULLS = [12, 13];

function setup() {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-192-')));
  const store = new Store(openDatabase(':memory:'));
  const management = new Management({
    store, userName: 'Ada', publish: () => {}, wake: () => {}, resume: async () => {},
    startSession: async () => { throw new Error('not used'); },
    stopSession: async () => {}, archiveSession: () => {}, projectNames: () => ['p'], decidePermission: () => true,
    machine: () => ({ at: 0, cpus: 8, cores: 1, memTotal: 16e9, memUsed: 8e9, docker: null, sessions: {}, working: 1, line: [] }),
    setPriority: () => {}, setPaused: () => {}, handoffProblem: () => null, shotPath: (_id, file) => file,
    projects: () => [], addProject: () => { throw new Error('not used'); }, createProject: async () => { throw new Error('not used'); },
    ensureManager: async () => { throw new Error('not used'); },
  });
  store.createSession({ id: 'mgr', project: 'p', runner: 'local', title: 'Manager: p', parentId: null, permissionMode: 'auto', role: 'manager' });
  const github = { down: false };
  const session = new Session({
    info: store.getSession('mgr')!, store, publish: () => {}, userName: 'Ada', management, away: null as never, devShip: null,
    runner: {
      cwd: folder, currentBranch: async () => null,
      gitState: async () => ({ head: 'main', config: 'remote.origin.url https://github.com/o/r.git', refs: '' }),
      ghApi: async (args: string[]) => {
        const n = Number(/^repos\/o\/r\/issues\/(\d+)$/.exec(args[0]!)?.[1]);
        if (github.down) return { ok: false, stdout: '', error: 'timed out' };
        if (!n || n >= 100) return { ok: false, stdout: '', error: 'gh: Not Found (HTTP 404)' };
        return { ok: true, stdout: JSON.stringify({ number: n, state: 'open', ...(PULLS.includes(n) ? { pull_request: {} } : {}) }) };
      },
    } as never,
    sensitive: { commandPatterns: [String.raw`\bgh\s+pr\s+merge\b`, String.raw`\bgit\s+push\b`] },
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
  });
  const s = session as unknown as { q: unknown; ask(question: string, options: string[] | null, about: number | null, aboutRequest: string | null, details: QuestionDetails): { id: number } };
  s.q = {};
  store.updateSession('mgr', { status: 'idle' });
  let n = 0;
  const hook = async (command = MERGE, extra: Record<string, unknown> = {}) => {
    const pre = (await session.claudeOptions({ onLine: () => {}, onStderr: () => {} })).hooks!.PreToolUse![0]!.hooks[0]!;
    const out = await pre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: folder, ...extra } as never, `tu-${++n}`, { signal: new AbortController().signal }) as
      { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string; updatedInput?: { command?: string } } };
    const h = out.hookSpecificOutput;
    return { decision: h?.permissionDecision ?? 'none', reason: h?.permissionDecisionReason ?? '', command: h?.updatedInput?.command };
  };
  /** Asks a review and answers it as its page does; `shots`: screenshots to judge beside it. */
  const answer = (details: QuestionDetails, parts: AnswerParts, change: Partial<Pick<QuestionInfo, 'answeredBy'>> & { shots?: QuestionShot[] } = {}) => {
    const id = s.ask(details.title!, null, null, null, { tier: 'Process', ...details }).id;
    if (change.shots) store.database.prepare('UPDATE questions SET shots = ? WHERE id = ?').run(JSON.stringify(change.shots), id);
    const given = requestAnswer(store.getQuestion(id)!, parts, 'Ada');
    if ('problem' in given) throw new Error(given.problem);
    assert.ok(store.answerQuestion(id, given.answer, change.answeredBy ?? 'user'));
    // Answers in one test come in the order given, also within one millisecond.
    store.database.prepare('UPDATE questions SET answered_at = ? WHERE id = ?').run(Date.now() - 60_000 + ++n * 10, id);
    return { id, answer: given.answer };
  };
  /** One of Ledung's own questions, with the answer its button gives. */
  const own = (question: string, options: string[], details: QuestionDetails, given: string) => {
    const id = s.ask(question, options, null, null, { tier: 'Process', ...details }).id;
    assert.ok(store.answerQuestion(id, given, 'user'));
    store.database.prepare('UPDATE questions SET answered_at = ? WHERE id = ?').run(Date.now() - 60_000 + ++n * 10, id);
  };
  const events = () => store.listMessages('mgr', { limit: 100 }).filter((m) => m.kind === 'event').map((m) => String(m.data.text));
  return { store, github, hook, answer, own, events, done: () => fs.rmSync(folder, { recursive: true, force: true }) };
}

const accept = (note = ''): AnswerParts => ({ signOff: { verdict: 'accept' }, ...(note ? { note } : {}) });
const changes = (note: string): AnswerParts => ({ signOff: { verdict: 'changes', note } });

const REVIEW_12: QuestionDetails = { title: 'The cart total is right again', refs: ['PR #12'], review };

async function decides(name: string, expected: 'allow' | 'ask', details: QuestionDetails, parts: AnswerParts, change: Parameters<ReturnType<typeof setup>['answer']>[2] = {}) {
  const t = setup();
  try {
    t.answer(details, parts, change);
    assert.equal((await t.hook()).decision, expected, name);
    if (expected === 'allow') return;
    // The premise: in the same Ledung, an accepted merge review does let it through.
    t.answer(MERGE_12, accept());
    assert.equal((await t.hook()).decision, 'allow', `${name}: the premise`);
  } finally {
    t.done();
  }
}

test('an Accepted merge review lets that PR\'s plain merge through, and the note names the review', async () => {
  const t = setup();
  try {
    assert.equal((await t.hook()).decision, 'ask', 'premise: not answered yet, asked');
    const { id, answer } = t.answer(MERGE_12, accept());
    assert.equal(answer, 'Accepted.');
    const let1 = await t.hook();
    assert.equal(let1.decision, 'allow');
    assert.match(let1.reason, new RegExp(`Ada said yes to merging #12 by accepting review #${id}\\.`));
    assert.ok(t.events().some((e) => e.includes(`Merge of #12 allowed: Ada said yes to merging #12 by accepting review #${id}.`)));
    assert.equal((await t.hook('gh pr merge 12 --merge')).command, 'gh pr merge 12 --merge -R github.com/o/r', 'pinned to the project repository');
    // Only that PR, that repository, that command alone, and the manager itself.
    assert.equal((await t.hook('gh pr merge 13 -R o/r --merge')).decision, 'ask', 'another PR');
    assert.equal((await t.hook('gh pr merge 7 -R o/r --merge')).decision, 'ask', 'the issue\'s number');
    assert.equal((await t.hook('gh pr merge 12 -R x/r --merge')).decision, 'ask', 'another repository');
    assert.equal((await t.hook(`${MERGE} && git push origin main`)).decision, 'ask', 'a push with it');
    assert.equal((await t.hook(`${MERGE} && gh pr merge 13 -R o/r`)).decision, 'ask', 'a second merge with it');
    assert.equal((await t.hook(MERGE, { agent_id: 'a1' })).decision, 'ask', 'a subagent\'s call');
  } finally {
    t.done();
  }
});

test('the ways a merge review is written', async () => {
  const cases: [string, QuestionDetails][] = [
    ['a question mark', { ...MERGE_12, title: 'Merge PR #12?' }],
    ['the number alone, the issue in brackets', { title: 'Merge #12: the cart total (#7)', review }],
    ['the pull request in the title only', { title: 'Merge the pull request #12 - the cart total', review }],
    // Titles of real merge reviews, with the number changed: what a change does, not a condition.
    ...['programs on Windows no longer seem to hang after they finish', 'every manager is told when you go away',
      'a manager can see its own rules, and is warned when its dev ship pattern is out of date',
      'orders that need nothing from you leave Waiting for you, or fold into one line?',
      'the Publish workflow on a Linux runner, not macOS', 'Windows: PowerShell and cmd run the real gh, not the stand-in script',
      'the process config: no session ceiling', 'no false "Updated instructions … no longer there" note (#7)',
      '"Drop it" with a note can no longer let a merge run?'].map((t): [string, QuestionDetails] => [t, { ...MERGE_12, title: `Merge PR #12: ${t}` }]),
    ['a title about cleanups', { ...MERGE_12, title: 'Merge PR #12: cleanup merges are checked and logged' }],
    ['pull request, no #', { title: 'Merge pull request 12: the cart', review }],
    ['its refs as links', { ...MERGE_12, refs: ['issue #7', 'https://github.com/o/r/pull/12'] }],
    ['a sign-off without a review\'s sections', { title: 'Merge PR #12?', signOff: true }],
    ['a run\'s merge step, its PR in the refs', { title: 'The cart total is right again', refs: ['#7', 'PR #12'], review, run: STEP }],
    ['a run\'s merge step, "Merge the PR"', { ...MERGE_12, run: { ...STEP, blockTitle: 'Merge the PR' } }],
  ];
  for (const [name, details] of cases) await decides(name, 'allow', details, accept());
});

test('a review that asks for something else, or not for exactly that one PR, unlocks nothing', async () => {
  const cases: [string, QuestionDetails][] = [
    ['a finished change, no merge asked', { title: 'The cart total is right again', refs: ['PR #12'], review }],
    ['a design', { title: 'The design of the merge screen in PR #12', refs: ['PR #12'], review }],
    ['a plan of that PR', { title: 'Merge PR #12\'s plan with the old one', refs: ['PR #12'], review }],
    ['a play check', { title: 'Play check after the merge of PR #12', refs: ['PR #12'], review }],
    ['a play check at a run\'s step', { title: 'Try PR #12', refs: ['PR #12'], review, run: { ...STEP, blockTitle: 'Owner: play check after the merge' } }],
    ['a workflow proposal', { ...MERGE_12, flowProposal: 1 }],
    ['a cleanup', { title: 'The cleanup of PR #12', refs: ['PR #12'], review }],
    ['a card to Ready', { title: 'Ready #7: merge answers count on PR #12', refs: ['PR #12'], review }],
    ['two PRs in the title', { title: 'Merge PR #12 and PR #13?', review }],
    ['a second PR in the title by number', { title: 'Merge PR #12, then #13', review }],
    ['a second PR in the refs', { ...MERGE_12, refs: ['PR #12', 'PR #13'] }],
    ['a second PR in the refs by number', { ...MERGE_12, refs: ['PR #12', '#13'] }],
    ['two PRs at a run\'s merge step', { title: 'The cart', refs: ['PR #12', '#13'], review, run: STEP }],
    ['another PR in the title, this one in the refs', { title: 'Merge PR #13?', refs: ['PR #12'], review }],
    ['another repository\'s in the title', { title: 'Merge PR #12 (other/thing)', review }],
    ['another repository\'s in the refs', { ...MERGE_12, refs: ['PR #12', 'other/thing#12'] }],
    ['a list of PRs', { title: 'Merge PR #12, 13 and 14?', review }],
    ['a condition in the title', { ...MERGE_12, title: 'Merge PR #12, once the play check has passed?' }],
    ['a condition after the colon', { ...MERGE_12, title: 'Merge PR #12: not before Monday' }],
    ...['(#7): not before Monday', '(#7), once the play check has passed?', '(#7) after the play check', '(#7): cleanup only',
      ': the cart total, once the play check has passed', ': the cart total (not before Monday)', ': now or on Monday?',
      ': the cart total once the play check has passed', '? Or close it', '? Or keep it open', '? Or a new one', '(#7), or keep it open?', ': the cart total—not yet', ': the cart total [not yet]',
      ': the cart total, not', ': cleanup #7: remove the trace line', ': the cart, only when Bo is back', ': the cart total, or close the PR', ': only the first half', ': the cart total - not yet',
      ': not to be merged yet', ': the cart total, not to be merged yet', ': the cart total, not just yet', ': the cart total, not right now', ': not for now', ': the cart total, not after the release',
      ': the cart total once Bo says go', ': the cart total, only the first half', '(#7), only the first half', '(#7), or keep the old one?', ': the cart total, or rework it?',
    ].map((t): [string, QuestionDetails] => [t, { ...MERGE_12, title: `Merge PR #12${t.startsWith('(') ? ' ' : ''}${t}` }]),
    ['a condition in the refs', { ...MERGE_12, refs: ['PR #12', 'not before Monday'] }],
    ['a condition behind the number in the refs', { ...MERGE_12, refs: ['PR #12 after the play check'] }],
    ['a condition at a run\'s merge step', { title: 'The cart total, once Bo has looked', refs: ['PR #12'], review, run: STEP }],
    ['a condition in the merge step\'s name', { title: 'The cart total is right again', refs: ['PR #12'], review, run: { ...STEP, blockTitle: 'After the play check: merge?' } }],
    ['another repository later in the title', { ...MERGE_12, title: 'Merge PR #12: the fix for other/thing' }],
    ['another repository alone in the refs', { ...MERGE_12, refs: ['PR #12', 'other/thing'] }],
    ['words joined by a slash', { ...MERGE_12, title: 'Merge PR #12: the on/off switch' }],
    ['another repository in brackets', { ...MERGE_12, title: 'Merge PR #12 (agent-workflow): cart' }],
    ['a merge of a cleanup', { ...MERGE_12, title: 'Merge PR #12: cleanup only, for #7' }],
    ['the opposite at a run\'s merge step', { title: 'Close PR #12 without merging it?', refs: ['PR #12'], review, run: STEP }],
    ['a question at a run\'s merge step', { title: 'Leave PR #12 open for now?', refs: ['PR #12'], review, run: STEP }],
    ['a hold at a run\'s merge step', { title: 'Don\'t merge PR #12 yet: rework it first', refs: ['PR #12'], review, run: STEP }],
    ['the PR in the text only', { title: 'Merge the cart fix?', review: { solving: 'x', done: 'PR #12' } }],
    ['Ledung\'s own late card, by nothing but who wrote it', { title: 'The cart total is right again', refs: ['#7', 'PR #12'], review, run: { ...STEP, writeUp: undefined } }],
    ['a review as context only, with no sign-off', { ...MERGE_12, signOff: false, options: [{ key: 'a', text: '**Blue**' }, { key: 'b', text: '**Red**' }] }],
  ];
  for (const [name, details] of cases) {
    const parts = details.signOff === false ? { decisions: [{ key: '', pick: 'a' }] } : accept();
    await decides(name, 'ask', details, parts);
  }
});

test('"Changes needed" unlocks nothing, whatever words it holds, and takes an earlier Accepted back', async () => {
  await decides('plain', 'ask', MERGE_12, changes('the total is off by a cent'));
  await decides('with merge in it', 'ask', MERGE_12, changes('the merge button is grey'));
  await decides('telling to merge after', 'ask', MERGE_12, changes('fix the label, then merge #12'));
  const t = setup();
  try {
    t.answer(MERGE_12, accept());
    assert.equal((await t.hook()).decision, 'allow', 'the premise');
    t.answer({ title: 'The cart total, once more', refs: ['PR #12'], review }, changes('it is off again'));
    assert.equal((await t.hook()).decision, 'ask', 'a later no on the same PR');
    t.answer(MERGE_12, accept());
    assert.equal((await t.hook()).decision, 'allow', 'and a yes after that');
    t.answer(MERGE_12, accept('but wait with the merge'));
    assert.equal((await t.hook()).decision, 'ask', 'the newest merge review decides');
  } finally {
    t.done();
  }
});

test('any later no takes an Accepted back, and a later Changes needed any earlier yes', async () => {
  const ask = { title: 'Merge PR #12 now?', options: [{ key: 'a', text: '**Merge it**' }, { key: 'b', text: '**Not yet**' }] };
  const when = { title: 'When should PR #12 be merged?', options: [{ key: 'a', text: '**Today**' }, { key: 'b', text: '**On Monday**' }] };
  type T = ReturnType<typeof setup>;
  const typed = (text: string, here: boolean) => (t: T) => { t.store.addMessage('mgr', 'user', { text, ...(here ? { here } : {}) }); };
  const pick = (key: string) => (t: T) => { t.answer(ask, { decisions: [{ key: '', pick: key }] }); };
  /** A yes typed on this computer, an hour before anything answered here. */
  const typedYes = (t: T) => { typed('merge #12', true)(t); t.store.database.prepare("UPDATE messages SET at = at - 3600000 WHERE kind = 'user'").run(); };
  /** Ledung's own question about a call it held or auto mode refused, answered by the person. */
  const asked = (command: string, answer: string, held?: 'prompt') => (t: T) => {
    const q = refusalQuestion({ toolName: 'Bash', input: { command }, reason: 'x', toolUseId: 't1', ...(held ? { held } : {}) }, { title: 'Manager: p', project: 'p' }, 'Process');
    t.own(q.question, q.options, q.details, answer);
  };
  /** Another form of the same merge: its Allow once doesn't cover MERGE, so only the Accepted can let that through. */
  const SQUASH = 'gh pr merge 12 -R o/r --squash';
  const order = (answer: string) => (t: T) => { t.own('Order #3 was not done: keep it?', [KEEP, DROP], { title: 'Keep the order?', order: { orderId: 3 } }, answer); };
  /** The question about an order for this merge. */
  const mergeOrder = (answer: string, confirm = false) => (t: T) => { t.own(`Order #3 was not done: keep it?\n\n${SQUASH}`, [KEEP, DROP], { title: 'Keep the order?', order: { orderId: 3, ...(confirm ? { confirm } : {}) } }, answer); };
  const accepted = (t: T) => { t.answer(MERGE_12, accept()); };
  const cases: [string, (t: T) => void, (t: T) => void, 'allow' | 'ask'][] = [
    ['typed', accepted, typed("don't merge #12 yet", true), 'ask'],
    ['typed on the phone, no number', accepted, typed('Not yet with that merge', false), 'ask'],
    ['typed about something else', accepted, typed("don't rename the button in #7", true), 'allow'],
    ['typed, no holding word', accepted, typed('#12 is broken, fix it first', true), 'ask'],
    ['a newer question, no holding word', accepted, (t) => { t.answer(when, { decisions: [{ key: '', pick: 'b' }] }); }, 'ask'],
    ['a newer question about something else', accepted, (t) => { t.answer({ title: 'Which colour for #7?', options: [{ key: 'a', text: '**Blue**' }, { key: 'b', text: '**Red**' }] }, { decisions: [{ key: '', pick: 'a' }] }); }, 'allow'],
    ['a newer question that names the PR and no merge', accepted, (t) => { t.answer({ title: 'PR #12: what next?', options: [{ key: 'a', text: '**Go on**' }, { key: 'b', text: '**Rework it first**' }] }, { decisions: [{ key: '', pick: 'b' }] }); }, 'ask'],
    ['the PR in the newer question\'s text only', accepted, (t) => { t.answer({ ...ask, title: 'Merge the cart fix now?', issue: 'PR #12 is green.' }, { decisions: [{ key: '', pick: 'b' }] }); }, 'ask'],
    ['the PR in the person\'s words only, on another PR\'s review', accepted, (t) => { t.answer({ title: 'The search page', refs: ['PR #13'], review }, changes('and do not merge PR #12 before this')); }, 'ask'],
    ['the same after a question\'s yes', pick('a'), (t) => { t.answer({ title: 'The search page', refs: ['PR #13'], review }, changes('and do not merge PR #12 before this')); }, 'ask'],
    ['another PR\'s review, no word on this one', accepted, (t) => { t.answer({ title: 'The search page', refs: ['PR #13'], review }, changes('too slow')); }, 'allow'],
    ['a newer play check, "Merge it on Monday"', accepted, (t) => { t.answer({ ...REVIEW_12, title: 'Play check of PR #12' }, accept('Merge it on Monday')); }, 'ask'],
    ['a newer review that spells pull request', accepted, (t) => { t.answer({ title: 'Merge pull request 12: the cart', refs: ['#7'], review }, changes('broken')); }, 'ask'],
    ['typed as PR12', accepted, typed('PR12 is broken, fix it first', true), 'ask'],
    ['typed as PR-12', accepted, typed('PR-12 is broken', true), 'ask'],
    ['a typed line about PR 120', accepted, typed('PR120 is broken', true), 'allow'],
    ['Deny on this merge, held', accepted, asked(MERGE, DENY, 'prompt'), 'ask'],
    ['Deny on this merge, refused by auto mode', accepted, asked(MERGE, DENY), 'ask'],
    ['Deny on this merge, its options first', accepted, asked('gh pr merge --squash -R o/r 12', DENY), 'ask'],
    ['Deny on another merge', accepted, asked('gh pr merge 13 -R o/r', DENY), 'allow'],
    ['Allow once on this merge, in another form', accepted, asked(SQUASH, ALLOW_ONCE, 'prompt'), 'allow'],
    ['an order dropped with a word on this PR', accepted, order(`${DROP}\n\nNote: PR #12 is broken`), 'ask'],
    ['Deny on this merge, the number in quotes', accepted, asked('gh pr merge "12" -R o/r', DENY), 'ask'],
    ['Allow once with a note that is no yes', accepted, asked(SQUASH, `${ALLOW_ONCE}\n\nNote: it is broken`, 'prompt'), 'ask'],
    ['Allow once with a note that agrees', accepted, asked(SQUASH, `${ALLOW_ONCE}\n\nNote: go ahead`, 'prompt'), 'allow'],
    ['an order kept, the PR called broken', accepted, order(`${KEEP}\n\nNote: PR #12 is broken`), 'ask'],
    ['an order kept, the merge held', accepted, order(`${KEEP}\n\nNote: do not merge PR #12 yet`), 'ask'],
    ['an order kept, the merge agreed to', accepted, order(`${KEEP}\n\nNote: merge PR #12`), 'allow'],
    // The page's box for the person's own words: what is typed there is the whole answer, and allows nothing.
    ...(['prompt', undefined] as const).flatMap((held): [string, (t: T) => void, (t: T) => void, 'allow' | 'ask'][] => [
      ...['Allow it on Monday', 'Allow once, but not before Monday', 'Allow once, but PR #12 is broken', 'Allow once the checks are green', 'Allow always, but not this one', 'Allow once\nbut not yet']
        .map((words): [string, (t: T) => void, (t: T) => void, 'ask'] => [`"${words}" typed, ${held ?? 'refused'}`, accepted, asked(SQUASH, words, held), 'ask']),
      ...[ALLOW_ONCE, ALLOW_ALWAYS, ALLOW_ALWAYS_SENSITIVE, `${ALLOW_ALWAYS}\n\nNote: thanks`]
        .map((button): [string, (t: T) => void, (t: T) => void, 'allow'] => [`the button's "${button}", ${held ?? 'refused'}`, accepted, asked(SQUASH, button, held), 'allow']),
    ]),
    ['this merge\'s order kept', accepted, mergeOrder(KEEP), 'allow'],
    ['"Keep it for later" typed', accepted, mergeOrder('Keep it for later'), 'ask'],
    ['"Keep it, but not before Monday" typed', accepted, mergeOrder('Keep it, but not before Monday'), 'ask'],
    ['an order confirmed on a manager\'s question about this PR', accepted, mergeOrder(CONFIRM, true), 'ask'],
    ['"Confirm order on Monday" typed', accepted, mergeOrder('Confirm order on Monday', true), 'ask'],
    ['Deny on a merge that names no number', accepted, asked('gh pr merge --squash', DENY), 'ask'],
    ['Deny on this merge through the API', accepted, asked('gh api -X PUT repos/o/r/pulls/12/merge', DENY), 'ask'],
    ['typed, the bare number', accepted, typed('leave 12 until Monday', true), 'ask'],
    ['a newer question with the bare number', accepted, (t) => { t.answer({ ...when, title: 'When should 12 go in?' }, { decisions: [{ key: '', pick: 'b' }] }); }, 'ask'],
    ['typed about the merge, no number and no holding word', accepted, typed('The merge: on Monday please', false), 'ask'],
    ['typed, the condition on its own line', accepted, typed('merge it\non Monday', true), 'ask'],
    ['typed, only a stop', accepted, typed('Wait', false), 'ask'],
    ['typed, a merge that agrees', accepted, typed('Thanks, merge it', true), 'allow'],
    ['typed about another merge', accepted, typed('merge #13', true), 'allow'],
    ['typed, a stop about something else', accepted, typed('Stop #13', true), 'allow'],
    ['a newer question about the merge that names no number', accepted, (t) => { t.answer({ ...ask, title: 'Merge the cart fix now?' }, { decisions: [{ key: '', pick: 'b' }] }); }, 'ask'],
    ['a newer review with a condition in its title, Accepted', accepted, (t) => { t.answer({ ...MERGE_12, title: 'Merge PR #12: not before Monday' }, accept()); }, 'ask'],
    ['the same, this PR in its text only', accepted, (t) => { t.answer({ title: 'The cart fix waits until Monday', review: { solving: 'x', done: 'PR #12' } }, accept()); }, 'ask'],
    ['another PR\'s merge review that names this one in its text, Accepted', accepted, (t) => { t.answer({ title: 'Merge PR #13: the search page', refs: ['PR #13'], review: { solving: 'x', done: 'It builds on PR #12.' } }, accept()); }, 'allow'],
    ['a typed yes alone', typedYes, () => {}, 'allow'],
    ['Changes needed after a typed yes', typedYes, (t) => { t.answer(MERGE_12, changes('total is wrong')); }, 'ask'],
    ['a note that holds back, after a question\'s yes', pick('a'), (t) => { t.answer({ ...REVIEW_12, title: 'Play check of PR #12' }, accept('but do not merge it yet')); }, 'ask'],
    ['a newer question', accepted, pick('b'), 'ask'],
    ['a newer review whose title has a slash, the PR in no ref', accepted, (t) => { t.answer({ title: 'Merge PR #12: the on/off switch', refs: ['#7'], review }, changes('broken')); }, 'ask'],
    ['the same, Accepted with a condition', accepted, (t) => { t.answer({ title: 'Merge PR #12: the on/off switch', refs: ['#7'], review }, accept('after the play check')); }, 'ask'],
    ['a newer play check\'s note', accepted, (t) => { t.answer({ ...REVIEW_12, title: 'Play check of PR #12' }, accept('but do not merge it yet')); }, 'ask'],
    ['a newer play check, plainly Accepted', accepted, (t) => { t.answer({ ...REVIEW_12, title: 'Play check of PR #12' }, accept()); }, 'allow'],
    ['Changes needed after a question\'s yes', pick('a'), (t) => { t.answer(MERGE_12, changes('total is wrong')); }, 'ask'],
    ['a question\'s yes after Changes needed', (t) => { t.answer(MERGE_12, changes('total is wrong')); }, pick('a'), 'allow'],
  ];
  for (const [name, first, then, expected] of cases) {
    const t = setup();
    try {
      first(t);
      then(t);
      assert.equal((await t.hook()).decision, expected, name);
    } finally {
      t.done();
    }
  }
});

test('on a review that asks for something else, only the person\'s own "merge #12" in the note counts', async () => {
  await decides('merge PR #12', 'allow', REVIEW_12, accept('Merge PR #12'));
  await decides('merge #13', 'ask', REVIEW_12, accept('Merge PR #13'));
  await decides('the merge as a subject', 'ask', REVIEW_12, accept('The merge screen in #12 looks good'));
});

test('an Accepted with a note counts only when the note agrees', async () => {
  for (const note of ['Thanks, looks good!', 'merge it', 'Works great.\nMerge #12', 'Go ahead', 'Looking good!', 'Nice :)', 'Yes, merge PR 12', 'LGTM 👍']) await decides(note, 'allow', MERGE_12, accept(note));
  for (const note of ['but wait with the merge', 'Merge it tomorrow', 'merge it once Bo has looked', 'I will merge it myself', 'after the play check', 'merge #13', 'Looks good?', 'Fix the label', 'OK 但是先等等', 'Пока не сливать', 'merge it 👎']) {
    await decides(note, 'ask', MERGE_12, accept(note));
  }
});

test('a sign-off that is only a part of what was asked unlocks nothing, though the answer quotes a title that says merge', async () => {
  const decisions = [{ key: 'd1', title: 'When?', options: [{ key: 'a', text: '**Now**' }, { key: 'b', text: '**On Monday**' }] }];
  await decides('a decision beside it', 'ask', { ...MERGE_12, decisions }, { ...accept(), decisions: [{ key: 'd1', pick: 'b' }] });
  await decides('Changes needed beside a decision', 'ask', { ...MERGE_12, decisions }, { ...changes('the label'), decisions: [{ key: 'd1', pick: 'a' }] });
  const shots = [{ path: 'a.png', group: '#7', lookFor: 'the total', doneWhen: null, facts: [], opinions: [] }] satisfies QuestionShot[];
  await decides('a failed screenshot beside it', 'ask', MERGE_12, { ...accept(), shots: [{ verdict: 'fail' }] } as AnswerParts, { shots });
});

test('only the person\'s own Accepted counts, of the last two days, and never when GitHub can\'t say what a number is', async () => {
  await decides('a manager\'s answer', 'ask', MERGE_12, accept(), { answeredBy: 'mgr' });
  const t = setup();
  try {
    const { id } = t.answer(MERGE_12, accept());
    t.github.down = true;
    assert.equal((await t.hook()).decision, 'ask', 'GitHub does not answer about #7');
    t.github.down = false;
    assert.equal((await t.hook()).decision, 'allow', 'the premise');
    t.store.database.prepare('UPDATE questions SET answered_at = ? WHERE id = ?').run(Date.now() - 49 * 3600_000, id);
    assert.equal((await t.hook()).decision, 'ask', 'two days ago');
  } finally {
    t.done();
  }
});
