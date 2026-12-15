import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digitTarget, requestKey, type RequestKeyState } from '../web/src/requestKeys.ts';

// A request page in miniature: two decisions (3 and 2 options) and a sign-off, nothing answered, nothing focused.
const base: RequestKeyState = {
  key: '', ctrl: false, meta: false, alt: false, shift: false, repeat: false,
  inText: false, nothingFocused: true, part: null, open: true,
  decisions: [{ id: 'd:a', options: 3 }, { id: 'd:b', options: 2 }],
  signOff: true, left: ['d:a', 'd:b', 'sign-off'], shots: 0, large: null,
};
const press = (key: string, more: Partial<RequestKeyState> = {}) => requestKey({ ...base, key, ...more });

test('1–9 pick in the first unanswered decision the moment the page opens, without a click (issue #542, Done 1)', () => {
  assert.deepEqual(press('2'), { do: 'pick', part: 'd:a', option: 1 });
  assert.deepEqual(press('1', { left: ['d:b', 'sign-off'] }), { do: 'pick', part: 'd:b', option: 0 });
  // The focus in a decision picks there, answered or not.
  assert.deepEqual(press('1', { part: 'd:a', nothingFocused: false, left: ['d:b'] }), { do: 'pick', part: 'd:a', option: 0 });
});

test('the number after the last option is "Other"; one past it does nothing (Done 1)', () => {
  assert.deepEqual(press('4'), { do: 'other', part: 'd:a' });
  assert.equal(press('5'), null);
  assert.deepEqual(press('3', { left: ['d:b'] }), { do: 'other', part: 'd:b' });
});

test('every kind of request answers a digit: question, review sign-off, screenshots (Done 1, 9)', () => {
  // A plain question: one decision.
  assert.deepEqual(press('1', { decisions: [{ id: 'd:', options: 2 }], signOff: false, left: ['d:'] }), { do: 'pick', part: 'd:', option: 0 });
  // A plain question without options: 1 is Other.
  assert.deepEqual(press('1', { decisions: [{ id: 'd:', options: 0 }], signOff: false, left: ['d:'] }), { do: 'other', part: 'd:' });
  // A review: 1 Accepted, 2 Changes needed.
  const review = { decisions: [], signOff: true, left: ['sign-off'] };
  assert.deepEqual(press('1', review), { do: 'signOff', verdict: 'accept' });
  assert.deepEqual(press('2', review), { do: 'signOff', verdict: 'changes' });
  // Screenshots only: a digit opens them, where 1–3 judge.
  assert.deepEqual(press('1', { decisions: [], signOff: false, left: [], shots: 3 }), { do: 'judge' });
  // Everything answered: the digit goes to the first part again rather than nowhere.
  assert.deepEqual(press('2', { left: [] }), { do: 'pick', part: 'd:a', option: 1 });
});

test('a digit typed in a text box is text, never a pick (Done 9)', () => {
  assert.equal(press('1', { inText: true, part: 'd:a', nothingFocused: false }), null);
  assert.equal(press('a', { inText: true, part: 'sign-off', nothingFocused: false }), null);
});

test('Ctrl+Enter / ⌘+Enter sends from anywhere, a text box too; a held key never sends twice (Done 3, 9)', () => {
  assert.deepEqual(press('Enter', { ctrl: true }), { do: 'send' });
  assert.deepEqual(press('Enter', { meta: true, inText: true }), { do: 'send' });
  assert.deepEqual(press('Enter', { ctrl: true, repeat: true }), { do: 'swallow' });
  // Plain Enter is the browser's: a new line in a box, a press on a button.
  assert.equal(press('Enter', { inText: true }), null);
  assert.equal(press('Enter'), null);
  // An answered request has nothing to send.
  assert.equal(press('Enter', { ctrl: true, open: false }), null);
  // Over the screenshots and over an evidence image too.
  assert.deepEqual(press('Enter', { ctrl: true, large: { kind: 'shots' } }), { do: 'send' });
  assert.deepEqual(press('Enter', { ctrl: true, large: { kind: 'evidence', at: 0, count: 2 } }), { do: 'send' });
});

test('Esc leaves a text box first, then goes back (Done 4)', () => {
  assert.deepEqual(press('Escape', { inText: true, nothingFocused: false }), { do: 'blur' });
  assert.deepEqual(press('Escape'), { do: 'back' });
});

test('an evidence image open large: ← / → step through the images, wrapping; Esc closes; Tab stays in it (Done 6)', () => {
  const large = { kind: 'evidence', at: 0, count: 3 } as const;
  assert.deepEqual(press('ArrowRight', { large }), { do: 'evidence', to: 1 });
  assert.deepEqual(press('ArrowLeft', { large }), { do: 'evidence', to: 2 });
  assert.deepEqual(press('ArrowRight', { large: { ...large, at: 2 } }), { do: 'evidence', to: 0 });
  assert.deepEqual(press('Escape', { large }), { do: 'evidence', to: null });
  assert.deepEqual(press('Tab', { large, shift: true }), { do: 'trap', back: true });
  // Digits don't pick behind it.
  assert.equal(press('1', { large }), null);
});

test('the screenshots view takes its own keys (1–3 judge there)', () => {
  assert.equal(press('1', { large: { kind: 'shots' } }), null);
  assert.equal(press('Escape', { large: { kind: 'shots' } }), null);
});

test('kept: Alt+↑/↓, A/C in the sign-off, N, S, C, ← / → only with nothing focused (Done 8)', () => {
  assert.deepEqual(press('ArrowDown', { alt: true }), { do: 'part', dir: 1 });
  assert.deepEqual(press('ArrowUp', { alt: true, inText: true }), { do: 'part', dir: -1 });
  assert.deepEqual(press('a', { part: 'sign-off', nothingFocused: false }), { do: 'signOff', verdict: 'accept' });
  assert.deepEqual(press('C', { part: 'sign-off', nothingFocused: false }), { do: 'signOff', verdict: 'changes' });
  assert.deepEqual(press('c'), { do: 'conversation' });
  assert.deepEqual(press('n'), { do: 'note' });
  assert.equal(press('n', { open: false }), null);
  assert.deepEqual(press('s'), { do: 'sidebar' });
  assert.deepEqual(press('ArrowRight'), { do: 'step', dir: 1 });
  assert.deepEqual(press('ArrowLeft'), { do: 'step', dir: -1 });
  assert.equal(press('ArrowRight', { nothingFocused: false }), null);
});

test('a digit in the sign-off answers it; in a decision, that decision', () => {
  assert.equal(digitTarget({ ...base, part: 'sign-off' }), 'sign-off');
  assert.equal(digitTarget({ ...base, part: 'd:b' }), 'd:b');
  assert.equal(digitTarget({ ...base, part: null, left: ['sign-off'] }), 'sign-off');
  assert.deepEqual(press('3', { part: 'sign-off', nothingFocused: false }), null);
});

test('Tab with nothing focused goes into the request, Shift+Tab to Send, not through the sidebar first (Done 2)', () => {
  assert.deepEqual(press('Tab'), { do: 'enter', last: false });
  assert.deepEqual(press('Tab', { shift: true }), { do: 'enter', last: true });
  // From an element, Tab is the browser's: on through the page in order.
  assert.equal(press('Tab', { nothingFocused: false, part: 'd:a' }), null);
  assert.equal(press('Tab', { open: false }), null);
});
