// Use as answer (issue #713): the side chat's answer goes into the question's own form on the page, part by part; what
// the fork left unpicked stays as it was, and nothing is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerIntoDraft, draftParts, emptyRequestDraft, openParts } from '../web/src/requestDraft.ts';
import type { RequestModel } from '../src/shared/requests.ts';

const opt = (key: string, label: string) => ({ key, label, detail: '', cost: '', answer: label });
const question = { preset: 'question', signOff: false, shots: 0, parts: 1, decisions: [{ key: '', title: 'Merge?', issue: '', opinions: [], moves: false, options: [opt('1', 'Merge'), opt('2', 'Wait')] }] } as RequestModel;
const review = { preset: 'review', decisions: [], signOff: true, shots: 0, parts: 1 } as RequestModel;
const free = { ...question, decisions: [{ ...question.decisions[0]!, options: [] }] } as RequestModel;
const request = {
  preset: 'request', signOff: false, shots: 0, parts: 2,
  decisions: [
    { key: 'layout', title: 'Layout', issue: '', opinions: [], moves: false, options: [opt('a', 'One'), opt('b', 'Two')] },
    { key: 'colour', title: 'Colour', issue: '', opinions: [], moves: false, options: [opt('x', 'Teal'), opt('y', 'Pink')] },
  ],
} as RequestModel;

test("a question's option is picked and the text goes into the note to the asker", () => {
  const { draft, part } = answerIntoDraft(question, emptyRequestDraft(), { picks: { '': '2' }, signOff: null, text: 'Wait for CI.' });
  assert.deepEqual(draft.decisions, { '': { pick: '2' } });
  assert.equal(draft.note, 'Wait for CI.');
  assert.equal(part, 'd:');
  assert.deepEqual(draftParts(question, draft), { decisions: [{ key: '', pick: '2' }], note: 'Wait for CI.' });
});

test('an option the fork could not tell stays unpicked; only the text is filled', () => {
  const { draft, part } = answerIntoDraft(question, emptyRequestDraft(), { picks: {}, signOff: null, text: 'Not sure yet.' });
  assert.deepEqual(draft.decisions, {});
  assert.equal(draft.note, 'Not sure yet.');
  assert.equal(part, null, 'the note is shown');
  assert.deepEqual(openParts(question, draft), ['d:'], 'still to answer: nothing was decided for the person');
  // An option that isn't the question's is not picked either.
  assert.deepEqual(answerIntoDraft(question, emptyRequestDraft(), { picks: { '': '9' }, signOff: null, text: '' }).draft.decisions, {});
});

test("a review's Changes needed is picked with the changes as its note", () => {
  const { draft, part } = answerIntoDraft(review, emptyRequestDraft(), { picks: {}, signOff: 'changes', text: 'Make the button wider.' });
  assert.deepEqual(draft.signOff, { verdict: 'changes', note: 'Make the button wider.' });
  assert.equal(draft.note, '');
  assert.equal(part, 'sign-off');
  assert.deepEqual(openParts(review, draft), [], 'ready to send');
  // Unsettled: the person's own verdict stays.
  const mine = { ...emptyRequestDraft(), signOff: { verdict: 'accept' as const, note: '' } };
  assert.equal(answerIntoDraft(review, mine, { picks: {}, signOff: null, text: 'Fine.' }).draft.signOff.verdict, 'accept');
  assert.equal(answerIntoDraft(review, emptyRequestDraft(), { picks: {}, signOff: null, text: 'Fine.' }).draft.signOff.verdict, undefined);
});

test('each decision settled is picked; one not settled keeps what the person had', () => {
  const had = { ...emptyRequestDraft(), decisions: { colour: { pick: 'y' } } };
  const { draft, part } = answerIntoDraft(request, had, { picks: { layout: 'b' }, signOff: null, text: 'Two columns, as discussed.' });
  assert.deepEqual(draft.decisions, { layout: { pick: 'b' }, colour: { pick: 'y' } });
  assert.equal(part, 'd:layout');
  assert.equal(draft.note, 'Two columns, as discussed.');
});

test('a question with no options takes the text as its own answer', () => {
  const { draft, part } = answerIntoDraft(free, emptyRequestDraft(), { picks: {}, signOff: null, text: 'Use port 4694.' });
  assert.deepEqual(draft.decisions, { '': { other: 'Use port 4694.' } });
  assert.equal(part, 'd:');
  assert.deepEqual(openParts(free, draft), []);
});
