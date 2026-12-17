// Costs as the usage pages show them (#540): a plain module, so the tests can load it without the page.

/** What a cost shows for a model Ledung has no price for, rather than another model's price (#540). */
export const PRICE_UNKNOWN = 'price unknown';

export function formatCost(n: number | null | undefined): string {
  if (n == null) return '—';
  if (n >= 100) return `$${Math.round(n).toLocaleString('en-US')}`;
  if (n >= 1) return `$${n.toFixed(2)}`;
  return `$${n.toFixed(3)}`;
}

/** A sum of costs and how many of its calls had no price (#540). */
export interface PricedSum { cost: number; calls: number; unpriced?: number }

/**
 * A summed cost that never passes for complete when calls without a price were left out of it (#540, acceptance
 * test): "price unknown" when none had a price, "$0.308 + unpriced calls" when some had none.
 */
export function formatCostSum(s: PricedSum): string {
  const unpriced = s.unpriced ?? 0;
  if (unpriced > 0 && unpriced >= s.calls) return PRICE_UNKNOWN;
  if (unpriced > 0) return `${formatCost(s.cost)} + unpriced calls`;
  return formatCost(s.cost);
}

/** The hover text that says how many calls a cost leaves out; undefined when it leaves none out. */
export function unpricedNote(s: PricedSum): string | undefined {
  const unpriced = s.unpriced ?? 0;
  if (!unpriced) return undefined;
  return `${unpriced} ${unpriced === 1 ? 'call' : 'calls'} on a model Ledung has no price for, left out of the cost`;
}

/** A cost tile's value and line under it: the tiles have no room for "+ unpriced calls" in the figure. */
export function costTile(s: PricedSum): { value: string; sub: string | undefined } {
  const unpriced = s.unpriced ?? 0;
  if (unpriced > 0 && unpriced >= s.calls) return { value: PRICE_UNKNOWN, sub: undefined };
  return { value: formatCost(s.cost), sub: unpriced ? `${unpriced} ${unpriced === 1 ? 'call' : 'calls'} without a price left out` : undefined };
}

