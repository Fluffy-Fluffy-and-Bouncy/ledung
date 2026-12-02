import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roveTo } from '../web/src/roving.ts';

// Simon, 2026-12-02, after trying the #542 preview: Tab goes between parts, the arrows between a part's options.
test('↓ / → move to the next item in a group and ↑ / ← to the previous, wrapping round (issue #542)', () => {
  assert.equal(roveTo('ArrowDown', 0, 4), 1);
  assert.equal(roveTo('ArrowRight', 3, 4), 0);
  assert.equal(roveTo('ArrowUp', 0, 4), 3);
  assert.equal(roveTo('ArrowLeft', 2, 4), 1);
  assert.equal(roveTo('Home', 2, 4), 0);
  assert.equal(roveTo('End', 0, 4), 3);
});

test('other keys are left alone, so Tab leaves the group and digits, Space and Enter still pick', () => {
  for (const key of ['Tab', 'Enter', ' ', '1', 'a', 'Escape']) assert.equal(roveTo(key, 1, 4), null);
  assert.equal(roveTo('ArrowDown', 0, 0), null);
  assert.equal(roveTo('ArrowDown', 0, 1), 0);
});
