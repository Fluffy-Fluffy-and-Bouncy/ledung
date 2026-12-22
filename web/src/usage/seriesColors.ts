// The fixed order the usage charts colour models and "started by" in (step 5): a key keeps its colour
// whatever the filters show. Kept apart from charts.tsx so a test can read it (#785).

/**
 * Models Ledung knows, in palette order; others follow alphabetically. The current Opus, Sonnet and Haiku come
 * first, then Fable, then the models they replaced (#785: Opus 5.6 and Sonnet 5.6 ahead of 5.5).
 */
export const MODEL_ORDER = [
  'opus-5-6', 'sonnet-5-6', 'haiku-5-5', 'fable-5-2', 'fable-5-1', 'opus-5-5', 'sonnet-5-5', 'opus-5', 'sonnet-5', 'haiku-4-5',
];
export const TRIGGERS = ['user', 'answer', 'manager', 'ledung', 'side-chat', 'unknown'];

/** A stable colour per key: the key's place in the full list, never its rank in the filtered data. */
export function colorMap(kind: 'model' | 'project' | 'trigger', keys: string[]): (key: string) => string {
  let ordered: string[];
  if (kind === 'model') ordered = [...MODEL_ORDER, ...keys.filter((k) => !MODEL_ORDER.includes(k)).sort()];
  else if (kind === 'trigger') ordered = TRIGGERS;
  else ordered = [...keys].sort();
  return (key) => {
    if (kind === 'trigger' && key === 'unknown') return 'var(--s-other)';
    const i = ordered.indexOf(key);
    return i >= 0 && i < 7 ? `var(--s${i + 1})` : 'var(--s-other)';
  };
}
