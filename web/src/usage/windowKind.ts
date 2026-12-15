// A plan window's kind the page has no name for (issue #580): Codex sends windows of any length, recorded as a
// generic kind such as "3_day", "12_hour" or "90_minute", optionally after a limit id ("other_5_hour"). The known
// kinds keep their own names in each table; this is the fallback for the rest.

const UNIT_MS = { minute: 60_000, hour: 3600_000, day: 86400_000 } as const;
const GENERIC = /^(?:(.+)_)?(\d+)_(minute|hour|day)$/;

function parse(kind: string): { prefix: string | null; count: number; unit: keyof typeof UNIT_MS } | null {
  const m = GENERIC.exec(kind);
  if (!m) return null;
  return { prefix: m[1] ? m[1].replace(/_/g, ' ') : null, count: Number(m[2]), unit: m[3] as keyof typeof UNIT_MS };
}

/** "3_day" → "3-day", "other_5_hour" → "other 5-hour"; null for a kind that is not a generic one. */
export function windowKindLabel(kind: string): string | null {
  const k = parse(kind);
  return k ? `${k.prefix ? `${k.prefix} ` : ''}${k.count}-${k.unit}` : null;
}

/** A generic kind's window length in ms ("12_hour" → 12 hours); null for a kind that is not a generic one. */
export function windowKindMs(kind: string): number | null {
  const k = parse(kind);
  return k ? k.count * UNIT_MS[k.unit] : null;
}

/** The table's name for a kind, else its generic name, else the kind as sent. */
export const windowLabel = (table: Record<string, string>, kind: string): string =>
  (Object.hasOwn(table, kind) ? table[kind] : undefined) ?? windowKindLabel(kind) ?? kind;
