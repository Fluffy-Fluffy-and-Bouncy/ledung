// A message that didn't arrive gives its text back (issue #922), also when the person typed on or left the session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boxShown, giveBack, readDraft, writeDraft, type DraftStore } from '../web/src/drafts.ts';

function memoryStore(): DraftStore {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

test('to the box on screen for that session, and no other', () => {
  const store = memoryStore();
  const got: string[] = [];
  const left = [boxShown('a', (t) => got.push(`a: ${t}`)), boxShown('b', (t) => got.push(`b: ${t}`))];
  giveBack(store, 'a', 'lost');
  assert.deepEqual(got, ['a: lost']);
  assert.equal(readDraft(store, 'a'), '');
  left.forEach((f) => f());
});

test('with its session left, into the saved draft, above what was typed since', () => {
  const store = memoryStore();
  boxShown('a', () => assert.fail('the box is gone'))();
  giveBack(store, 'a', 'lost');
  assert.equal(readDraft(store, 'a'), 'lost');
  writeDraft(store, 'a', 'typed since');
  giveBack(store, 'a', 'lost');
  assert.equal(readDraft(store, 'a'), 'lost\n\ntyped since');
});

test('a box left late does not take the place of the one opened after it', () => {
  const got: string[] = [];
  const first = boxShown('a', () => got.push('first'));
  const second = boxShown('a', () => got.push('second'));
  first();
  giveBack(memoryStore(), 'a', 'lost');
  assert.deepEqual(got, ['second']);
  second();
});
