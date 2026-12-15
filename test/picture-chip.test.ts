// Waiting for you's screenshot chip is on every card that carries pictures (issue #535, Martin 2026-11-30: "if a card has
// pictures on it it should have the printscreen tag as well. even if its a review"): screenshots to judge, a review's
// image evidence and a request's, in one count; a card whose evidence is only text has none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { QuestionInfo, QuestionShot } from '../src/shared/protocol.ts';
import type { QuestionDetails, ReviewEvidence } from '../src/shared/questions.ts';
import { lightQuestion } from '../src/shared/questions.ts';
import { pictureChip, pictureCount } from '../web/src/pictureCount.ts';

function question(id: number, details: QuestionDetails | null, shots: QuestionShot[] | null = null): QuestionInfo {
  return {
    id, sessionId: 'worker', askedAt: id, question: `Question ${id}`, options: null, addressedTo: 'user', status: 'open', answer: null,
    answeredAt: null, answeredBy: null, aboutQuestion: null, forwardedFrom: null, aboutRequest: null, shots,
    deliveredAt: null, details,
  } as QuestionInfo;
}

const shot = (path: string): QuestionShot => ({ path, group: '#198 Cart', lookFor: 'the total', doneWhen: null, facts: [], opinions: [] });
const review = (evidence: ReviewEvidence[]): QuestionDetails => ({
  title: 'Cart shows VAT', tier: 'Blocks a finished PR', review: { solving: 'VAT per rate', done: 'Shown per rate', evidence },
});

test('a review with image evidence shows the chip, counting only its pictures', () => {
  const q = question(1, review([
    { file: 'shots/cart.png', caption: 'The cart', kind: 'image' },
    { file: 'shots/checkout.jpg', caption: 'Checkout', kind: 'image' },
    { file: 'logs/test.log', caption: 'Test output', kind: 'text' },
  ]));
  assert.equal(pictureCount(q), 2);
  assert.equal(pictureChip(q), '2 screenshots');
});

test('a review whose evidence is only text shows no chip, and the same review with one picture shows one', () => {
  const textOnly = [{ file: 'logs/test.log', caption: 'Test output', kind: 'text' as const }, { file: 'docs/notes.md', caption: 'Notes', kind: 'text' as const }];
  assert.equal(pictureChip(question(2, review(textOnly))), null);
  assert.equal(pictureChip(question(3, review([...textOnly, { file: 'shots/cart.png', caption: 'The cart', kind: 'image' }]))), '1 screenshot');
});

test('a screenshots question shows the chip as before', () => {
  assert.equal(pictureChip(question(4, { title: 'Judge these' }, [shot('a.png'), shot('b.png'), shot('c.png')])), '3 screenshots');
  assert.equal(pictureChip(question(5, { title: 'No pictures' })), null);
  assert.equal(pictureChip(question(6, null)), null);
});

test("a request with screenshots and a review's image evidence counts both together", () => {
  const q = question(7, { ...review([{ file: 'shots/cart.png', caption: 'The cart', kind: 'image' }]), signOff: true }, [shot('a.png'), shot('b.png')]);
  assert.equal(pictureChip(q), '3 screenshots');
});

test('evidence Ledung did not mark is counted as a picture, as the review page shows it', () => {
  assert.equal(pictureChip(question(8, review([{ file: 'shots/old.png', caption: 'From before kinds' }]))), '1 screenshot');
});

test('an answered review in the history list (cut to its light form) keeps its chip', () => {
  const q = { ...question(9, review([{ file: 'shots/cart.png', caption: 'x'.repeat(400), kind: 'image' }])), status: 'answered' } as QuestionInfo;
  assert.equal(pictureChip(lightQuestion(q)), '1 screenshot');
});
