// Costs on the usage pages never pass for complete when calls without a price were left out (#540, acceptance test:
// the Usage page showed an unpriced session as $0.000 and its totals left that cost out silently).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costTile, formatCostSum, PRICE_UNKNOWN, unpricedNote } from '../web/src/usage/costText.ts';
import { readPublishedUsage, type PublishedUsage } from '../src/shared/published-usage.ts';
import { buildPublishedUsage } from '../src/usage/publish-file.ts';
import { whosWho } from '../web/src/usage/sharedModel.ts';

test('a sum shows its cost, "+ unpriced calls" when some had no price, and "price unknown" when none had one', () => {
  assert.equal(formatCostSum({ cost: 0.3081, calls: 12, unpriced: 0 }), '$0.308');
  assert.equal(formatCostSum({ cost: 0.3081, calls: 12 }), '$0.308', 'a sum from before the count');
  assert.equal(formatCostSum({ cost: 0.3081, calls: 12, unpriced: 3 }), '$0.308 + unpriced calls');
  assert.equal(formatCostSum({ cost: 0, calls: 4, unpriced: 4 }), PRICE_UNKNOWN);
  assert.equal(formatCostSum({ cost: 0, calls: 0, unpriced: 0 }), '$0.000');
});

test('the hover text says how many calls were left out, and nothing when none were', () => {
  assert.equal(unpricedNote({ cost: 1, calls: 5, unpriced: 0 }), undefined);
  assert.match(unpricedNote({ cost: 1, calls: 5, unpriced: 1 })!, /^1 call on a model Ledung has no price for/);
  assert.match(unpricedNote({ cost: 1, calls: 5, unpriced: 2 })!, /^2 calls /);
});

test('a cost tile keeps the figure and says under it what it leaves out', () => {
  assert.deepEqual(costTile({ cost: 2.5, calls: 10, unpriced: 0 }), { value: '$2.50', sub: undefined });
  assert.deepEqual(costTile({ cost: 2.5, calls: 10, unpriced: 1 }), { value: '$2.50', sub: '1 call without a price left out' });
  assert.deepEqual(costTile({ cost: 0, calls: 3, unpriced: 3 }), { value: PRICE_UNKNOWN, sub: undefined });
});

test('the shared usage file carries the unpriced count, and who\'s who adds it up', () => {
  const slice = (model: string, cost: number, calls: number, unpriced: number) => ({
    day: '2026-12-01', account: 'default', model, project: 'p', input: 10, cacheWrite: 0, cacheRead: 0, output: 10, cost, calls, unpriced,
  });
  const file = buildPublishedUsage({
    login: 'ann', computer: 'pc', computerId: 'c1', repo: 'o/r', now: new Date('2026-12-02T12:00:00').getTime(), key: Buffer.from('k'), named: new Set(['p']),
    remoteOf: () => null, limits: [],
    slices: { daily: [slice('claude-opus-5-5', 1, 4, 0), slice('claude-new-9', 0, 2, 2)], hourly: [] },
  } as unknown as Parameters<typeof buildPublishedUsage>[0]);
  const daily = file.accounts[0]!.daily;
  assert.deepEqual(daily.map((d) => [d.model, d.calls, d.unpriced]), [['new-9', 2, 2], ['opus-5-5', 4, 0]]);
  const read = readPublishedUsage(JSON.parse(JSON.stringify(file)));
  assert.equal(read.kind, 'ok');
  const [row] = whosWho([{ ...(read as { file: PublishedUsage }).file, own: false } as never], null, Date.now());
  assert.deepEqual([row!.cost, row!.calls, row!.unpriced], [1, 6, 2]);
  assert.equal(formatCostSum(row!), '$1.00 + unpriced calls');
});

test('a shared file from before the count is still read, and one with a bad count is refused', () => {
  const base = {
    version: 1, login: 'bo', computer: 'mac', computerId: 'c2', asOf: 1, timeZone: 'UTC',
    accounts: [{ label: 'default', fingerprint: null, limits: [], hourly: [], daily: [{ t: '2026-12-01', model: 'opus-5-5', project: 'p', input: 1, cacheWrite: 0, cacheRead: 0, output: 1, cost: 0.5, calls: 1 }] }],
  };
  assert.equal(readPublishedUsage(base).kind, 'ok');
  const bad = structuredClone(base) as { accounts: { daily: Record<string, unknown>[] }[] };
  bad.accounts[0]!.daily[0]!.unpriced = 'two';
  assert.equal(readPublishedUsage(bad).kind, 'invalid');
});
