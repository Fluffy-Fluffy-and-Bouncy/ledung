// Search one session's stored conversation (issue #446, design option B, Martin 2026-12-08, Ledung question #2076):
// the server scans the session's messages on demand, newest first, in slices. SQLite's first pass picks the rows whose
// JSON can hold the term; each is parsed and only the text the chat shows is matched (src/shared/message-text.ts).
// The database is read synchronously on the server's one thread, so the scan lets other work through between slices
// and stops after about TIME_BUDGET_MS or MAX_HITS, handing back where to go on from. The term is never stored or logged.
import type { StoredMessage } from '../shared/protocol.ts';
import { exercisedLine } from '../platform/exercised.ts';
import { asciiOnly, findFolded, jsonNeedle, messageText, snippetOf, type SearchAnswer, type SearchHit } from '../shared/message-text.ts';

export type { SearchAnswer, SearchHit };

export const MIN_TERM = 2;
export const MAX_TERM = 200;
/** At most this many hits an answer (a message with more parts can take it a little past). */
export const MAX_HITS = 50;
/** An answer stops scanning after about this long; the page asks on with `next`. */
export const TIME_BUDGET_MS = 250;
/** Rows per slice when SQLite pre-filters, and when every row is parsed (a term with letters beyond ASCII). */
export const SLICE = 2000;
export const SLICE_UNFILTERED = 500;

export interface SearchStore {
  countMessages(sessionId: string, opts?: { fromId?: number; beforeId?: number }): number;
  searchSlice(sessionId: string, beforeId: number, size: number, needle: string | null, cutCheck?: boolean): { low: number; count: number; rows: StoredMessage[]; cut: boolean };
}

export class SearchError extends Error {}

/** The term as given, or a SearchError saying why not. */
export function checkTerm(q: string | null): string {
  const term = q ?? '';
  if (term.trim().length < MIN_TERM) throw new SearchError(`Type at least ${MIN_TERM} characters to search.`);
  if (term.length > MAX_TERM) throw new SearchError(`A search can be at most ${MAX_TERM} characters.`);
  return term;
}

/** The EXERCISED line of #446, once per run; it never carries the term. */
let traced = false;

const yieldToOthers = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The hits of one message, one per part the term is in, at its first place there. */
export function hitsIn(m: StoredMessage, term: string, tools: boolean): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const part of messageText(m, tools)) {
    const found = findFolded(part.text, term);
    if (!found) continue;
    const { snippet, match } = snippetOf(part.text, found[0], found[1]);
    hits.push({ messageId: m.id, at: m.at, where: part.where, ...(part.tool !== undefined ? { tool: part.tool } : {}), technical: part.technical, snippet, match });
  }
  return hits;
}

/**
 * Searches session `sessionId` for `term` from before message `before` (none: from the newest), newest first.
 * `now` is for the tests' clock.
 */
export async function searchSession(
  store: SearchStore, sessionId: string, term: string, opts: { tools: boolean; before?: number | null; now?: () => number },
): Promise<SearchAnswer> {
  if (!traced) {
    traced = true;
    exercisedLine('EXERCISED #446 searched a whole conversation on the server');
  }
  const now = opts.now ?? (() => performance.now());
  const needle = asciiOnly(term) ? jsonNeedle(term) : null;
  const size = needle === null ? SLICE_UNFILTERED : SLICE;
  const of = store.countMessages(sessionId);
  const hits: SearchHit[] = [];
  let before = opts.before && opts.before > 0 ? opts.before : Number.MAX_SAFE_INTEGER;
  let scanned = 0, cut = false, longest = 0;
  const started = now();
  for (;;) {
    const t0 = now();
    const slice = store.searchSlice(sessionId, before, size, needle, opts.tools && !cut);
    if (slice.count === 0) return { hits, next: null, scanned, of, cut, longestHoldMs: Math.max(longest, now() - t0) };
    cut ||= slice.cut;
    for (const m of slice.rows) {
      hits.push(...hitsIn(m, term, opts.tools));
      if (hits.length >= MAX_HITS) {
        // Stopped inside the slice: the rest of it is searched by the next answer, from before this message.
        scanned += store.countMessages(sessionId, { fromId: m.id, beforeId: before });
        return { hits, next: m.id, scanned, of, cut, longestHoldMs: Math.max(longest, now() - t0) };
      }
    }
    scanned += slice.count;
    before = slice.low;
    longest = Math.max(longest, now() - t0);
    if (slice.count < size) return { hits, next: null, scanned, of, cut, longestHoldMs: longest };
    if (now() - started >= TIME_BUDGET_MS) return { hits, next: before, scanned, of, cut, longestHoldMs: longest };
    await yieldToOthers();
  }
}
