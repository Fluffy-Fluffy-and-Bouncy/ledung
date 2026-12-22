// API-equivalent prices, to compare what sessions use. On a subscription plan nothing is charged per
// token; tokens and the plan's limits are what count (step 5, decision 1).
//
// Per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing (checked
// 2026-12-22; Haiku 3.5 from the check of 2026-10-13, since retired from the page). Cache writes cost 1.25 times
// input (5-minute cache); cache reads 0.1 times input unless the page names a price. The cost is worked out once,
// when a call is recorded: a price change here leaves the costs already stored as they were. Update when
// models or prices change.
//
// A model is found by its exact ID (#540): matching by prefix gave Claude Fable 5.2 the price of Fable 5. An ID
// with a date ("claude-opus-4-1-20250805", "claude-haiku-4-5@20251001") or a context decoration
// ("claude-opus-5-5[1m]") is its model's; any other unknown ID gets no cost, shown as "price unknown", rather than
// another model's price.
interface Price {
  input: number;
  output: number;
  cacheRead?: number;
  /** Higher prices for a call whose prompt (input, cache reads and cache writes) is over `above` tokens. */
  longPrompt?: { above: number; price: Price };
}

const FABLE_5_2: Price = { input: 8, output: 40, cacheRead: 0.2 };
const FABLE_5_1: Price = { input: 10, output: 50, cacheRead: 0.25 };
const FABLE_5: Price = { input: 10, output: 50 };
const OPUS_5_5: Price = { input: 4, output: 20, cacheRead: 0.2 };
const SONNET_5_5: Price = { input: 2, output: 10, cacheRead: 0.1 };
const OPUS_4_5: Price = { input: 5, output: 25 };
const OPUS_4: Price = { input: 15, output: 75 };
const SONNET_4: Price = { input: 3, output: 15 };

const PRICES: Record<string, Price> = {
  'claude-fable-5-2': FABLE_5_2,
  'claude-mythos-5-2': FABLE_5_2,
  'claude-fable-5-1': FABLE_5_1,
  'claude-mythos-5-1': FABLE_5_1,
  'claude-fable-5': FABLE_5,
  'claude-mythos-5': FABLE_5,
  'claude-opus-5-6': OPUS_5_5,
  'claude-opus-5-5': OPUS_5_5,
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': OPUS_4_5,
  'claude-opus-4-7': OPUS_4_5,
  'claude-opus-4-6': OPUS_4_5,
  'claude-opus-4-5': OPUS_4_5,
  // Opus 4.1 and Opus 4 cost more than Opus 4.5 and later.
  'claude-opus-4-1': OPUS_4,
  'claude-opus-4': OPUS_4,
  'claude-sonnet-5-6': SONNET_5_5,
  'claude-sonnet-5-5': SONNET_5_5,
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-sonnet-4-6': SONNET_4,
  'claude-sonnet-4-5': SONNET_4,
  'claude-sonnet-4': SONNET_4,
  // The only model on the page priced by prompt length; every other one has one price up to 1M.
  'claude-haiku-5-5': { input: 0.1, output: 0.5, longPrompt: { above: 100_000, price: { input: 0.5, output: 2.5 } } },
  'claude-haiku-4-5': { input: 1, output: 5 },
  'claude-3-5-haiku': { input: 0.8, output: 4 },
};

/** The model a model ID names: lower case, without a date suffix or a decoration such as "[1m]". */
export function priceModel(model: string): string {
  return model.trim().toLowerCase().replace(/\[[^\]]*\]$/, '').replace(/[-@]\d{8}$/, '');
}

function priceFor(model: string): Price | null {
  return Object.hasOwn(PRICES, priceModel(model)) ? PRICES[priceModel(model)]! : null;
}

/** The API-equivalent cost of one model call in dollars, or null for an unknown model. */
export function callCost(model: string, t: { input: number; output: number; cacheWrite: number; cacheRead: number }): number | null {
  let p = priceFor(model);
  if (!p) return null;
  // Each call on its own, by its whole prompt, cache hits included (the page's long context pricing).
  if (p.longPrompt && t.input + t.cacheWrite + t.cacheRead > p.longPrompt.above) p = p.longPrompt.price;
  const perToken = 1 / 1_000_000;
  return (
    t.input * p.input * perToken +
    t.output * p.output * perToken +
    t.cacheWrite * p.input * 1.25 * perToken +
    t.cacheRead * (p.cacheRead ?? p.input * 0.1) * perToken
  );
}
