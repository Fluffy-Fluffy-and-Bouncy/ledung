// Only the person's own pick or words say yes to a merge, never a title, label or file name Ledung quotes around them
// in the answer to a request of several parts (issue #900). The answers are the ones the request page gives
// (requestAnswer); what each case expects comes from the issue's evidence and its Done list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { Management } from '../src/sessions/management.ts';
import type { Answered } from '../src/sessions/merge-words.ts';
import { mergeAnswered } from '../src/sessions/sensitive.ts';
import { Session } from '../src/sessions/session.ts';
import type { QuestionShot } from '../src/shared/protocol.ts';
import { questionText, type Decision, type QuestionDetails } from '../src/shared/questions.ts';
import { requestAnswer, type AnswerParts } from '../src/shared/requests.ts';

const MERGE = 'gh pr merge 12 -R o/r';
const RULES = { commandPatterns: [String.raw`\bgh\s+pr\s+merge\b`] };

const decision = (key: string, title: string, a: string, b: string, issue?: string): Decision =>
  ({ key, title, ...(issue ? { issue } : {}), options: [{ key: 'a', text: `**${a}**` }, { key: 'b', text: `**${b}**` }] });
const MERGE_12 = decision('d1', 'Merge PR #12?', 'Merge', 'Not until Monday');
const SHIP = decision('d2', 'Ship?', 'Today', 'Monday');
/** The request of the issue's evidence. */
const REQUEST: QuestionDetails = { title: 'Merge PR #12, and when to ship?', decisions: [MERGE_12, SHIP] };
const SHOTS = [{ path: 'merge-button.png', group: 'Merge PR #12', lookFor: 'the button', doneWhen: null, facts: [], opinions: [] }] satisfies QuestionShot[];

const picks = (d1: string, d2: string, note?: string): AnswerParts => ({ decisions: [{ key: 'd1', pick: d1 }, { key: 'd2', pick: d2 }], ...(note ? { note } : {}) });

function answered(details: QuestionDetails, parts: AnswerParts, shots: QuestionShot[] | null = null): Answered & { answer: string } {
  const q = { id: 3, question: questionText(undefined, details), options: null, details, shots };
  const r = requestAnswer(q, parts, 'Ada');
  if ('problem' in r) throw new Error(r.problem);
  return { ...q, answer: r.answer, answeredBy: 'user', answerParts: r.parts };
}
const lets = (q: Answered, pr = 12) => mergeAnswered(`gh pr merge ${pr} -R o/r`, RULES, [q]) !== null;

test('"Not until Monday" under a title that says merge lets nothing through; "Merge" there does', () => {
  const no = answered(REQUEST, picks('b', 'b'));
  assert.equal(no.answer, 'Answer to request #3 "Merge PR #12, and when to ship?" (2 parts)\n\nDecision d1 — Merge PR #12?: b — Not until Monday\nDecision d2 — Ship?: b — Monday');
  assert.equal(lets(no), false);
  assert.deepEqual(mergeAnswered(MERGE, RULES, [answered(REQUEST, picks('a', 'b'))]), { pr: 12, questionId: 3 });
  assert.equal(lets(answered(REQUEST, picks('a', 'b')), 13), false, 'another PR');
});

test('which decision of a request says yes to which merge', () => {
  const two = { title: 'What goes in?', decisions: [MERGE_12, decision('d2', 'Merge PR #13?', 'Merge', 'On Monday')] };
  const cases: [string, QuestionDetails, AnswerParts, number, boolean][] = [
    ['another PR\'s decision says merge', two, picks('b', 'a'), 12, false],
    ['and that other PR', two, picks('b', 'a'), 13, true],
    ['both', two, picks('a', 'a'), 12, true],
    ['how to merge, under a no', { ...REQUEST, decisions: [MERGE_12, decision('d2', 'How?', 'Merge commit', 'Squash')] }, picks('b', 'a'), 12, false],
    ['the PR in the request\'s title only', { ...REQUEST, decisions: [decision('d1', 'Merge?', 'Merge', 'On Monday'), SHIP] }, picks('a', 'b'), 12, true],
    ['the same, picked on Monday', { ...REQUEST, decisions: [decision('d1', 'Merge?', 'Merge', 'On Monday'), SHIP] }, picks('b', 'b'), 12, false],
    ['the PR in the refs, beside its issue', { title: 'The cart', refs: ['#7', 'PR #12'], decisions: [decision('d1', 'Merge?', 'Merge', 'On Monday'), SHIP] }, picks('a', 'b'), 12, true],
    ['the PR in the decision\'s issue', { title: 'The cart', decisions: [decision('d1', 'Merge?', 'Merge', 'On Monday', 'PR #12 is green.'), SHIP] }, picks('a', 'b'), 12, true],
    ['two PRs in the title, neither in the decision', { title: 'Merge PR #12 and #13?', decisions: [decision('d1', 'The first?', 'Merge', 'On Monday'), decision('d2', 'The second?', 'Merge', 'On Monday')] }, picks('a', 'b'), 13, false],
    ['the same, the first', { title: 'Merge PR #12 and #13?', decisions: [decision('d1', 'The first?', 'Merge', 'On Monday'), decision('d2', 'The second?', 'Merge', 'On Monday')] }, picks('b', 'a'), 12, false],
    ['another PR that builds on this one', { title: 'The cart', decisions: [decision('d1', 'Merge PR #13?', 'Merge', 'On Monday', 'It builds on PR #12.'), SHIP] }, picks('a', 'b'), 12, false],
    ['a pick that names the other PR', { title: 'The cart', decisions: [decision('d1', 'PR #12 or PR #13 first?', 'Merge #13', 'Merge #12'), SHIP] }, picks('a', 'b'), 12, false],
    ['a pick that names this one', { title: 'The cart', decisions: [decision('d1', 'PR #12 or PR #13 first?', 'Merge #13', 'Merge #12'), SHIP] }, picks('b', 'b'), 12, true],
    ['a decision about what comes after the merge', { ...REQUEST, decisions: [MERGE_12, decision('d2', 'Ship once PR #12 is merged?', 'Yes', 'On Monday')] }, picks('a', 'b'), 12, true],
    // The self-check's cases: a no in one decision and the method, a condition or another merge in the next.
    ['when and how, a method picked', { title: 'Merge PR #12: when and how?', decisions: [decision('d1', 'When?', 'Now', 'Not until Monday'), decision('d2', 'How?', 'Merge commit', 'Squash')] }, picks('b', 'a'), 12, false],
    ['a method that says merge', { title: 'PR #12: the cart', decisions: [decision('d1', 'Does it go in today?', 'Yes', 'Not until Monday'), decision('d2', 'Merge method?', 'Merge commit', 'Squash and merge')] }, picks('b', 'b'), 12, false],
    ['a method beside a yes', { title: 'Merge PR #12?', decisions: [MERGE_12, decision('d2', 'Merge method for PR #12?', 'Merge commit', 'Squash')] }, picks('a', 'b'), 12, true],
    ['a pick that leaves this one', { title: 'The cart', decisions: [decision('d1', 'PR #12 or PR #13 first?', 'Merge #13, leave #12 until Monday', 'Merge #13 before #12'), SHIP] }, picks('a', 'b'), 12, false],
    ['a pick that puts this one after', { title: 'The cart', decisions: [decision('d1', 'PR #12 or PR #13 first?', 'Merge #13, leave #12 until Monday', 'Merge #13 before #12'), SHIP] }, picks('b', 'b'), 12, false],
    ['a condition first, a no', { title: 'The cart', decisions: [decision('d1', 'Once the checks pass, merge PR #12?', 'Merge', 'Not until Monday'), decision('d2', 'And PR #12?', 'Merge', 'Nothing')] }, picks('b', 'a'), 12, false],
    ['a condition first, a yes', { title: 'The cart', decisions: [decision('d1', 'Once the checks pass, merge PR #12?', 'Merge', 'Not until Monday'), SHIP] }, picks('a', 'a'), 12, true],
    ['another merge that waits for this one', { title: 'PR #12 and the docs', decisions: [decision('d1', 'Merge the docs once PR #12 is in?', 'Merge', 'On Monday'), SHIP] }, picks('a', 'a'), 12, false],
    ['another merge, this PR in the request only', { title: 'PR #12 and the docs', decisions: [decision('d1', 'Merge the docs?', 'Merge', 'On Monday'), SHIP] }, picks('a', 'a'), 12, false],
    ['another decision that only names the PR', { ...REQUEST, decisions: [MERGE_12, decision('d2', 'Ship PR #12 to dev?', 'Today', 'Monday')] }, picks('a', 'a'), 12, true],
    ['its branch', { ...REQUEST, decisions: [MERGE_12, decision('d2', 'Delete PR #12\'s branch after the merge?', 'Delete', 'Keep')] }, picks('a', 'a'), 12, true],
    // Its second round: a no or a later time in a decision without the number, and yeses with the method or the number in them.
    ['"Merge?" without the number, a no', { title: 'PR #12: the cart', decisions: [decision('d1', 'Merge?', 'Merge', 'Not until Monday'), decision('d2', 'And the docs branch?', 'Merge', 'Drop')] }, picks('b', 'a'), 12, false],
    ['"Merge it?" a no, against the note', { title: 'PR #12: the cart', decisions: [decision('d1', 'Merge it?', 'Merge', 'On Monday'), SHIP] }, picks('b', 'a', 'Merge #12 looks fine otherwise'), 12, false],
    ...['When?', 'When to merge?', 'When should PR #12 go in?', 'When to merge PR #12?'].flatMap((title): [string, QuestionDetails, AnswerParts, number, boolean][] => {
      const details = { ...REQUEST, decisions: [MERGE_12, decision('d2', title, 'Now', 'On Monday')] };
      return [[`${title} On Monday`, details, picks('a', 'b'), 12, false], [`${title} Now`, details, picks('a', 'a'), 12, true]];
    }),
    ['when, "Merge now"', { title: 'The cart', decisions: [decision('d1', 'When should PR #12 be merged?', 'Merge now', 'Merge on Monday'), SHIP] }, picks('a', 'a'), 12, true],
    ['when, "Merge on Monday"', { title: 'The cart', decisions: [decision('d1', 'When should PR #12 be merged?', 'Merge now', 'Merge on Monday'), SHIP] }, picks('b', 'a'), 12, false],
    ['a merge put off', { ...REQUEST, decisions: [decision('d1', 'Merge PR #12?', 'Merge after the play check', 'Not until the merge window'), SHIP] }, picks('a', 'a'), 12, false],
    ['a merge window', { ...REQUEST, decisions: [decision('d1', 'Merge PR #12?', 'Merge after the play check', 'Not until the merge window'), SHIP] }, picks('b', 'a'), 12, false],
    ['a yes with the method in it', { ...REQUEST, decisions: [decision('d1', 'Merge PR #12?', 'Squash and merge', 'Merge with a merge commit'), SHIP] }, picks('a', 'a'), 12, true],
    ['the other method', { ...REQUEST, decisions: [decision('d1', 'Merge PR #12?', 'Squash and merge', 'Merge with a merge commit'), SHIP] }, picks('b', 'a'), 12, true],
    ['the number in the pick only', { title: 'PR #12 and PR #13', decisions: [decision('d1', 'Which goes in first?', 'Merge #12', 'Merge #13'), SHIP] }, picks('a', 'a'), 12, true],
    ['the other number in the pick only', { title: 'PR #12 and PR #13', decisions: [decision('d1', 'Which goes in first?', 'Merge #12', 'Merge #13'), SHIP] }, picks('b', 'a'), 12, false],
    ['the merge as a time to ship', { title: 'PR #12: the cart', decisions: [decision('d1', 'Ship?', 'Today', 'Right after the merge of #12'), decision('d2', 'Is it right?', 'Yes', 'Rework')] }, picks('b', 'a'), 12, false],
    // Its third round: a no in the person's pick, and "Merge" on something else that names nothing.
    ...[['Merge the cart?', 'And the docs branch?'], ['Ready to merge?', 'And the docs?'], ['Does it go in today?', 'And the docs?']].map(([no, docs]): [string, QuestionDetails, AnswerParts, number, boolean] =>
      [`${no} Not until Monday; ${docs} Merge`, { title: 'PR #12: the cart', decisions: [decision('d1', no!, 'Yes', 'Not until Monday'), decision('d2', docs!, 'Merge', 'Drop')] }, picks('b', 'a'), 12, false]),
    ['tonight', { ...REQUEST, decisions: [decision('d1', 'Merge PR #12?', 'Merge tonight', 'Merge'), SHIP] }, picks('a', 'a'), 12, false],
    ['when to ship this PR', { ...REQUEST, decisions: [MERGE_12, decision('d2', 'When to ship PR #12?', 'Today', 'Monday')] }, picks('a', 'b'), 12, true],
    ['"Yes" to a title that says merge', { ...REQUEST, decisions: [decision('d1', 'Merge PR #12?', 'Yes', 'On Monday'), SHIP] }, picks('a', 'b'), 12, false],
    ['a hold in the other decision', { ...REQUEST, decisions: [MERGE_12, decision('d2', 'Ship?', 'Today', 'Not yet')] }, picks('a', 'b'), 12, false],
  ];
  for (const [name, details, parts, pr, expected] of cases) assert.equal(lets(answered(details, parts), pr), expected, name);
});

test('the person\'s own words in a request: a typed answer, and the closing note', () => {
  const other = (text: string): AnswerParts => ({ decisions: [{ key: 'd1', other: text }, { key: 'd2', pick: 'b' }] });
  assert.equal(lets(answered(REQUEST, other('merge it'))), true);
  assert.equal(lets(answered(REQUEST, other('on Monday'))), false);
  const go: QuestionDetails = { ...REQUEST, decisions: [decision('d1', 'Is the cart right?', 'Yes', 'Rework it'), SHIP] };
  assert.equal(lets(answered(go, picks('a', 'b', 'Merge #12'))), true, 'the note says it');
  assert.equal(lets(answered(go, picks('a', 'b', 'The merge screen is nice'))), false, 'a merge as a subject');
  assert.equal(lets(answered(go, picks('a', 'b'))), false, 'no note');
  assert.equal(lets(answered(REQUEST, picks('b', 'b', 'Merge #12'))), false, 'a note against the pick');
});

test('screenshots: their names, groups and notes never say yes, the closing note can', () => {
  const alone: QuestionDetails = { title: 'Does the merge of PR #12 look right?' };
  const pass: AnswerParts = { shots: [{ verdict: 'pass', note: 'merge #12 is on the button' }] };
  assert.match(answered(alone, pass, SHOTS).answer, /Merge PR #12 · merge-button\.png: Pass — merge #12/);
  assert.equal(lets(answered(alone, pass, SHOTS)), false);
  assert.equal(lets(answered(alone, { ...pass, note: 'Merge #12' }, SHOTS)), true);
  assert.equal(lets(answered(REQUEST, { ...picks('b', 'b'), ...pass }, SHOTS)), false);
  assert.equal(lets(answered(REQUEST, { ...picks('a', 'b'), ...pass }, SHOTS)), true);
});

test('one question answered "Merge" counts as before, also as a request with one decision', () => {
  const plain: QuestionDetails = { title: 'Merge PR #12?', decisions: [{ ...MERGE_12, key: '' }] };
  assert.equal(answered(plain, { decisions: [{ key: '', pick: 'a' }] }).answer, 'a — Merge');
  assert.equal(lets(answered(plain, { decisions: [{ key: '', pick: 'a' }] })), true);
  assert.equal(lets(answered(plain, { decisions: [{ key: '', pick: 'b' }] })), false);
  assert.equal(lets(answered({ title: 'The cart', decisions: [MERGE_12] }, { decisions: [{ key: 'd1', pick: 'a' }] })), true);
});

test('a request\'s answer passed on to another question, without its parts, says yes to nothing', () => {
  const passed = (answer: string): Answered => ({ id: 4, question: 'Merge PR #12?', answer, answeredBy: 'user' });
  assert.equal(lets(passed(answered(REQUEST, picks('b', 'b')).answer)), false);
  assert.equal(lets(passed(answered({ title: 'x' }, { shots: [{ verdict: 'pass' }] }, SHOTS).answer)), false);
  assert.equal(lets(passed('a — Merge')), true, 'a plain answer passed on does');
});

test('a manager\'s own merge, through its hook, with the answer as stored', async () => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-900-')));
  try {
    const store = new Store(openDatabase(':memory:'));
    store.createSession({ id: 'mgr', project: 'p', runner: 'local', title: 'Manager: p', parentId: null, permissionMode: 'auto', role: 'manager' });
    const management = new Management({ store, userName: 'Ada', publish: () => {}, projectNames: () => ['p'], projects: () => [] } as never);
    const session = new Session({
      info: store.getSession('mgr')!, store, publish: () => {}, userName: 'Ada', management, away: null as never, devShip: null,
      runner: { cwd: folder, currentBranch: async () => null, gitState: async () => ({ head: 'main', config: 'remote.origin.url https://github.com/o/r.git', refs: '' }) } as never,
      sensitive: { ...RULES }, gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    });
    const s = session as unknown as { q: unknown; ask(question: string, options: null, about: null, aboutRequest: null, details: QuestionDetails): { id: number } };
    s.q = {};
    store.updateSession('mgr', { status: 'idle' });
    const answer = (parts: AnswerParts) => {
      const { id } = s.ask(questionText(undefined, REQUEST), null, null, null, { tier: 'Process', ...REQUEST });
      const r = requestAnswer(store.getQuestion(id)!, parts, 'Ada');
      assert.ok('answer' in r);
      assert.ok(store.answerQuestion(id, r.answer, 'user', null, true, r.parts));
    };
    const decides = async () => {
      const pre = (await session.claudeOptions({ onLine: () => {}, onStderr: () => {} })).hooks!.PreToolUse![0]!.hooks[0]!;
      const out = await pre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: MERGE }, cwd: folder } as never, 'tu', { signal: new AbortController().signal }) as { hookSpecificOutput?: { permissionDecision?: string } };
      return out.hookSpecificOutput?.permissionDecision;
    };
    answer(picks('b', 'b'));
    assert.equal(await decides(), 'ask');
    answer(picks('a', 'b'));
    assert.equal(await decides(), 'allow');
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
