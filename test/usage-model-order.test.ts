import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colorMap } from '../web/src/usage/seriesColors.ts';
import { shortModel } from '../src/usage/queries.ts';
import { modelDisplayName } from '../src/shared/signature.ts';

// #785: the usage charts colour models in a designed order; a new Opus or Sonnet goes first among its kind.
const slot = (color: string) => (color === 'var(--s-other)' ? Infinity : Number(/^var\(--s(\d)\)$/.exec(color)![1]));

test('Opus 5.6 comes first among the Opus models and Sonnet 5.6 among the Sonnet models (#785)', () => {
  const keys = ['claude-opus-5', 'claude-opus-5-5', 'claude-opus-5-6-20261215', 'claude-sonnet-5', 'claude-sonnet-5-5', 'claude-sonnet-5-6'].map(shortModel);
  // Keys given in any order: the colour is the model's own place, never its rank in the data.
  const color = colorMap('model', [...keys].reverse());
  assert.equal(slot(color('opus-5-6')), 1);
  assert.equal(slot(color('sonnet-5-6')), 2);
  assert.ok(slot(color('opus-5-6')) < slot(color('opus-5-5')) && slot(color('opus-5-5')) < slot(color('opus-5')));
  assert.ok(slot(color('sonnet-5-6')) < slot(color('sonnet-5-5')) && slot(color('sonnet-5-5')) < slot(color('sonnet-5')));
  // Known models take the designed slots, so an unknown one never pushes them out.
  const withUnknown = colorMap('model', ['aaa-model', ...keys]);
  assert.equal(withUnknown('opus-5-6'), color('opus-5-6'));
  assert.equal(slot(withUnknown('aaa-model')), Infinity);
});

test('the 5.6 models read "Claude Opus 5.6" and "Claude Sonnet 5.6" (#785)', () => {
  assert.equal(modelDisplayName('claude-opus-5-6'), 'Claude Opus 5.6');
  assert.equal(modelDisplayName('claude-opus-5-6[1m]'), 'Claude Opus 5.6');
  assert.equal(modelDisplayName('claude-sonnet-5-6-20261215'), 'Claude Sonnet 5.6');
});
