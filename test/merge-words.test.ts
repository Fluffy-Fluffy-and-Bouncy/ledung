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

// The reviews of PR #905: under a plain "Merge PR #12?", only a known yes lets it through.
test('a pick or typed answer with "merge" in it counts only when all of it is a known yes', () => {
  const typed = (text: string, title = 'Merge PR #12?') => answered({ ...REQUEST, decisions: [decision('d1', title, 'x', 'y'), SHIP] }, { decisions: [{ key: 'd1', other: text }, { key: 'd2', pick: 'a' }] });
  const picked = (text: string, title = 'Merge PR #12?') => answered({ ...REQUEST, decisions: [decision('d1', title, text, 'y'), SHIP] }, picks('a', 'a'));
  for (const text of ['Merge', 'Yes, merge it', 'Merge now', 'Merge PR #12', 'Squash and merge', 'Merge with a merge commit', 'Merge (squash)', 'Merge (recommended)', 'Merge it, thanks!', 'Merge 👍']) {
    assert.equal(lets(picked(text)), true, text);
    assert.equal(lets(typed(text)), true, `typed: ${text}`);
  }
  for (const text of ['Skip the merge', 'Postpone the merge', 'Drop the merge', 'Reject the merge', 'Block the merge', 'Leave it out of this merge', 'Revert the merge',
    'Fix the findings first, then merge', 'Merge at 18:00', 'Merge in the morning', 'Merge this weekend', 'Merge as soon as CI is green', 'Merge pending the play check', 'Merge tonight', 'Merge it, after 18:00',
    'Fix the merge conflict first', 'Leave the merge to me', 'Undo the merge', 'there are merge conflicts, look at those', 'Don\u2019t merge', 'Merge?', 'Merge main into it', 'Merge #13', 'Merge #12 and #13']) {
    assert.equal(lets(picked(text)), false, text);
    assert.equal(lets(typed(text)), false, `typed: ${text}`);
  }
  assert.equal(lets(picked('Ship it with the merge', 'Ship PR #12 to dev?')), false);
});

test('a title with two pull requests takes a pick that names one, or says both', () => {
  const two = (text: string) => answered({ title: 'The cart', decisions: [decision('d1', 'Merge PR #12 and PR #13?', text, 'Neither'), SHIP] }, picks('a', 'a'));
  const both = (text: string) => [lets(two(text), 12), lets(two(text), 13)];
  assert.deepEqual(both('Merge only the second'), [false, false]);
  assert.deepEqual(both('Merge the first'), [false, false]);
  assert.deepEqual(both('Merge'), [false, false]);
  assert.deepEqual(both('Merge #13'), [false, true]);
  assert.deepEqual(both('Merge both'), [true, true]);
});

test('each guard on which decision counts, by an answer only it turns away', () => {
  const ask = (title: string, d1: Decision, d2: Decision, parts: AnswerParts) => lets(answered({ title, decisions: [d1, d2] }, parts));
  const IN = decision('d1', 'Does it go in today?', 'Yes', 'Not until Monday');
  assert.equal(ask('The cart', decision('d1', 'When should PR #12 be merged?', 'Merge in the morning', 'Merge now'), SHIP, picks('a', 'a')), false, 'when');
  assert.equal(ask('The cart', decision('d1', 'When should PR #12 be merged?', 'Merge in the morning', 'Merge now'), SHIP, picks('b', 'a')), true, 'when, now');
  assert.equal(ask('The cart', IN, decision('d2', 'How to merge PR #12?', 'Squash and merge', 'Rebase'), picks('b', 'a')), false, 'how');
  assert.equal(ask('The cart', IN, decision('d2', 'Which way for PR #12?', 'Squash and merge', 'Rebase'), picks('b', 'a')), false, 'how, in other words');
  assert.equal(ask('The cart', IN, decision('d2', 'And PR #12?', 'Merge commit', 'Merge'), picks('b', 'a')), false, 'a method alone');
  assert.equal(ask('The cart', IN, decision('d2', 'And PR #12?', 'Merge commit', 'Merge'), picks('b', 'b')), true, 'the premise');
  assert.equal(ask('Merge PR #12 and #13?', decision('d1', 'Merge?', 'Merge', 'No'), SHIP, picks('a', 'a')), false, 'two PRs around it');
  assert.equal(ask('Merge PR #12?', decision('d1', 'Merge?', 'Merge', 'No'), SHIP, picks('a', 'a')), true, 'one PR around it');
  assert.equal(ask('The cart', MERGE_12, decision('d2', 'When?', 'Not today', 'Today'), picks('a', 'a')), false, 'when, not today');
  assert.equal(ask('The cart', MERGE_12, decision('d2', 'When?', 'Not today', 'Today'), picks('a', 'b')), true, 'when, today');
  assert.equal(ask('The cart', MERGE_12, decision('d2', 'Merge method for PR #12?', 'Squash', 'Not until Monday'), picks('a', 'b')), false, 'a no under the method');
  assert.equal(ask('The cart', MERGE_12, decision('d2', 'Merge method for PR #12?', 'Squash', 'Not until Monday'), picks('a', 'a')), true, 'the method');
  // Left open by PR #905's test review: "Now" and a method are no refusal only under a title that asks when or how.
  assert.equal(ask('The cart', decision('d1', 'Merge PR #12, or ship first?', 'Now', 'Merge'), decision('d2', 'And PR #12?', 'Merge', 'Drop'), picks('a', 'a')), false, '"Now" to no when');
  assert.equal(ask('The cart', decision('d1', 'Merge PR #12, or ship first?', 'Now', 'Merge'), decision('d2', 'And PR #12?', 'Merge', 'Drop'), picks('b', 'a')), true, 'the same, "Merge"');
  assert.equal(ask('The cart', decision('d1', 'Merge PR #12, or rebase it first?', 'Rebase', 'Merge'), decision('d2', 'And PR #12?', 'Merge', 'Drop'), picks('a', 'a')), false, 'a method to no how');
  assert.equal(ask('The cart', decision('d1', 'Merge PR #12, or rebase it first?', 'Rebase', 'Merge'), decision('d2', 'And PR #12?', 'Merge', 'Drop'), picks('b', 'a')), true, 'the same, "Merge"');
  // A holding word counts with the apostrophe phones type too (issue #907).
  for (const [title, expected] of [["Don't ship today?", false], ['Don\u2019t ship today?', false], ['Ship today?', true]] as const) {
    assert.equal(ask('The cart', MERGE_12, decision('d2', title, 'Right', 'Wrong'), picks('a', 'a')), expected, title);
  }
  const also = (text: string) => ask('The cart', MERGE_12, decision('d2', 'Anything else?', 'a', 'b'), { decisions: [{ key: 'd1', pick: 'a' }, { key: 'd2', other: text }] });
  assert.equal(also('Don\u2019t merge it yet'), false, 'taken back in another answer');
  assert.equal(also('#12 waits for Bo'), false, 'its number in another answer');
  assert.equal(also('Tell Bo'), true, 'something else');
  const pickedAlso = ask('The cart', MERGE_12, decision('d2', 'Anything else?', 'Hands off #12', 'Tell Bo'), picks('a', 'a'));
  assert.equal(pickedAlso, false, 'its number in another pick');
  assert.equal(ask('The cart', MERGE_12, decision('d2', 'Ship?', 'After the merge', 'Today'), picks('a', 'a')), true, 'a merge only mentioned in a pick');
  assert.equal(ask('The cart', MERGE_12, decision('d2', 'When to merge PR #13?', 'On Monday', 'Now'), picks('a', 'a')), true, 'when, another PR');
  assert.equal(ask('The cart', MERGE_12, decision('d2', 'When to merge the cart?', 'On Monday', 'Now'), picks('a', 'a')), false, 'when, no number');
  assert.equal(ask('The cart', decision('d1', 'Merge?', 'Yes', 'Not until Monday'), decision('d2', 'And PR #12?', 'Merge', 'Drop'), picks('b', 'a')), false, 'a no to "Merge?"');
  assert.equal(ask('The cart', decision('d1', 'Merge the cart?', 'Merge', 'On Monday', 'PR #12 is green.'), SHIP, picks('a', 'a')), true, 'the PR in the decision\'s own issue');
  assert.equal(ask('The cart', decision('d1', 'Merge PR #13?', 'Merge', 'On Monday'), SHIP, picks('b', 'a', 'Merge #12')), true, 'a note beside a no to another PR');
});

test('a closing note counts only when it says yes, and one that says anything else takes a "Merge" back', () => {
  const right: QuestionDetails = { title: 'The cart', decisions: [decision('d1', 'Is the cart right?', 'Yes', 'Rework it'), SHIP] };
  for (const note of ['Merge #12', 'Thanks, merge PR #12!']) {
    assert.equal(lets(answered(right, picks('a', 'a', note))), true, note);
    assert.equal(lets(answered(REQUEST, picks('a', 'a', note))), true, `${note}, beside "Merge"`);
  }
  assert.equal(lets(answered(REQUEST, picks('a', 'a', 'Thanks!'))), true, 'an agreeing note beside "Merge"');
  assert.equal(lets(answered(right, picks('a', 'a', 'Thanks, merge it'))), false, 'no number');
  for (const note of ["Don't merge #12", 'Don\u2019t merge #12', 'Never merge #12', 'Never merge #12 on a Friday', "I won't merge #12", 'I won\u2019t merge #12', 'Merge #12 on Monday', 'Merge #12 after Bo has looked', 'But not until Monday', 'Merge #12?', 'Merge #13']) {
    assert.equal(lets(answered(right, picks('a', 'a', note))), false, note);
    assert.equal(lets(answered(REQUEST, picks('a', 'a', note))), false, `${note}, beside "Merge"`);
  }
  const cart = (title: string): QuestionDetails => ({ title: 'PR #12', decisions: [decision('d1', title, 'Merge', 'On Monday'), SHIP] });
  assert.equal(lets(answered(cart('Merge the cart?'), picks('b', 'a', 'Merge #12'))), false, 'against a merge decision with no number');
  assert.equal(lets(answered(cart('Merge the cart?'), picks('a', 'a', 'Merge #12'))), true, 'with it');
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

// Issue #907: what the person types to the manager, and the answer to one question, are read by the known yeses too.
const typedWords = (text: string): Answered => ({ id: -1, question: text, answer: text, answeredBy: 'user', typed: true });
const toOne = (answer: string, question = 'Merge PR #12?'): Answered => ({ id: 5, question, answer, answeredBy: 'user' });
/** The same through the question page: an option's label, or the person's own words, with a note. */
const onPage = (words: string, how: 'pick' | 'other', note?: string) => {
  const details: QuestionDetails = { title: 'Merge PR #12?', decisions: [decision('', 'Merge PR #12?', words, 'x')] };
  return answered(details, { decisions: [{ key: '', ...(how === 'pick' ? { pick: 'a' } : { other: words }) }], ...(note ? { note } : {}) });
};

test('a no or not yet to a merge lets nothing through, typed or as the answer to one question', () => {
  for (const text of ['Don\'t merge #12', 'Don\u2019t merge #12', 'Skip the merge of #12', 'Merge #12 on Monday', 'Please don\u2019t merge #12', 'I won\u2019t merge #12', 'Never merge #12', 'Merge #12 at 18:00',
    'Merge #12 once the checks pass', 'Merge #12, but not before Monday', 'Merge #12\non Monday', 'Merge #12. After the play check.', 'Fix the label, then merge #12', 'Merge #12?', '#12: merge it on Monday', '#12: skip the merge',
    'Revert the merge of #12', 'no \u2014 merge #12 tomorrow', 'no \u2014 merge #12', 'Merge #13 before #12', 'Never merge #12 and #13', 'Merge #12 and #13 on Monday', 'Merge #12 or #13', 'Merge #13, then start #12', 'Merge #13', '#13: merge it', '#13: merge #12',
    'Merge #12, then start #13 and don\u2019t rush', 'Merge #12, then start #12', 'Then start #13. Merge #12', 'Sure, but not merge #12', 'Please, skip the merge of #12']) {
    assert.equal(lets(typedWords(text)), false, `typed: ${text}`);
    assert.equal(lets(toOne(text)), false, `answered: ${text}`);
    assert.equal(lets(onPage(text, 'other')), false, `on the page: ${text}`);
    if (!text.includes('\n')) assert.equal(lets(onPage(text, 'pick')), false, `picked: ${text}`);
  }
  for (const text of ['Don\u2019t merge', 'Skip the merge', 'Merge on Monday', 'Merge after the play check', 'Yes', 'no \u2014 merge it', 'Merge #13, merge it']) {
    assert.equal(lets(toOne(text)), false, text);
    assert.equal(lets(onPage(text, 'pick')), false, `picked: ${text}`);
  }
});

test('a plain yes still lets the merge through, typed with its number or as the answer to one question', () => {
  for (const text of ['merge #12', 'Merge PR #12', 'merge #12 now', 'Yes, merge #12', 'yes merge #12', 'Please merge #12', 'ok, merge #12 thanks', 'Merge #12 please!', 'Go ahead and merge #12',
    '#12: merge it', '#12 merge', 'PR 12: merge', 'Looks good. #12: merge it, then start #13.', 'Merge #13, #12 and #14', 'merge PRs #13 & #12', 'merge #13\nmerge #12', 'Merge #12 \u{1F44D}', 'Sure, merge #12', 'Yes please, merge #12', 'Merge #12, please', 'Yes \u2014 merge #12']) {
    assert.equal(lets(typedWords(text)), true, `typed: ${text}`);
    assert.equal(lets(toOne(text)), true, `answered: ${text}`);
    assert.equal(lets(onPage(text, 'other')), true, `on the page: ${text}`);
  }
  for (const text of ['Merge', 'Merge it', 'Yes, merge it', 'Merge now', 'Squash and merge', 'Merge both', 'Merge (recommended)', 'Sure, merge it']) {
    assert.equal(lets(toOne(text)), true, text);
    assert.equal(lets(onPage(text, 'pick')), true, `picked: ${text}`);
    assert.equal(lets(typedWords(text)), false, `typed, no number: ${text}`);
    assert.equal(lets(toOne(text, 'Merge PR #13?')), false, `another PR's question: ${text}`);
  }
  // Every key ask_user takes; the person's own words keep a letter that only looks like one.
  const keyed = (key: string): QuestionDetails => ({ title: 'Merge PR #12?', decisions: [{ key: '', title: 'Merge PR #12?', options: [{ key, text: '**Merge**' }, { key: 'zz', text: '**Skip the merge**' }] }] });
  for (const key of ['a', 'go', 'yes', '1a', '100']) {
    assert.equal(lets(answered(keyed(key), { decisions: [{ key: '', pick: key }] })), true, `key ${key}`);
    assert.equal(lets(answered(keyed(key), { decisions: [{ key: '', pick: 'zz' }] })), false, `key ${key}, the other option`);
  }
  assert.equal(lets(onPage('n \u2014 merge #12', 'other')), false, 'their own "n"');
  assert.equal(lets(onPage('Merge', 'pick', 'then start #13')), true, 'what comes next, in the note');
  assert.equal(onPage('Merge', 'pick', 'Thanks!').answer, 'a \u2014 Merge\n\nNote: Thanks!');
  assert.equal(lets(onPage('Merge', 'pick', 'Thanks!')), true, 'an agreeing note');
  assert.equal(lets(onPage('Merge', 'pick', 'but not until Monday')), false, 'a note that says when');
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
