// The conversation search's runs (issue #446): one term at a time, answers asked on with `next` until the whole
// conversation is searched, newest first. A new term drops the old one's answers, including one still on its way.
import type { SearchAnswer, SearchHit } from '../../src/shared/message-text.ts';

/** Typing waits this long before it asks. */
export const TYPING_WAIT_MS = 250;
/** Asked on by itself until this many hits; after that "Search further" asks on. */
export const AUTO_HITS = 200;
/** A jump that loads more earlier messages than this asks first. */
export const BIG_LOAD = 5000;
export const MIN_TERM = 2;

export interface SearchView {
  term: string;
  tools: boolean;
  hits: SearchHit[];
  /** Messages searched so far, of how many. */
  scanned: number;
  of: number;
  /** A tool result searched was stored cut. */
  cut: boolean;
  /** Still asking. */
  running: boolean;
  /** Where to go on from; null: searched to the start. */
  next: number | null;
  error: string | null;
}

export const IDLE: SearchView = { term: '', tools: false, hits: [], scanned: 0, of: 0, cut: false, running: false, next: null, error: null };

export class SearchRun {
  private generation = 0;
  private view: SearchView = IDLE;
  private readonly ask: (term: string, tools: boolean, before: number | null) => Promise<SearchAnswer>;
  private readonly changed: (view: SearchView) => void;

  constructor(ask: (term: string, tools: boolean, before: number | null) => Promise<SearchAnswer>, changed: (view: SearchView) => void) {
    this.ask = ask;
    this.changed = changed;
  }

  /** Searches for `term` from the newest message; a term under MIN_TERM characters clears the results. */
  start(term: string, tools: boolean): Promise<void> {
    const gen = ++this.generation;
    if (term.trim().length < MIN_TERM) {
      this.set({ ...IDLE, term, tools });
      return Promise.resolve();
    }
    this.set({ ...IDLE, term, tools, running: true });
    return this.go(gen, null);
  }

  /** Goes on past AUTO_HITS from where the last answer stopped. */
  further(): Promise<void> {
    if (this.view.running || this.view.next === null) return Promise.resolve();
    const gen = this.generation;
    this.set({ ...this.view, running: true });
    return this.go(gen, this.view.next, this.view.hits.length + AUTO_HITS);
  }

  /** Drops what is on its way (the panel closed or the chat changed). */
  stop(): void {
    this.generation++;
    if (this.view.running) this.set({ ...this.view, running: false });
  }

  private async go(gen: number, before: number | null, until = AUTO_HITS): Promise<void> {
    for (;;) {
      let a: SearchAnswer;
      try {
        a = await this.ask(this.view.term, this.view.tools, before);
      } catch (e) {
        if (gen === this.generation) this.set({ ...this.view, running: false, error: (e as Error).message });
        return;
      }
      if (gen !== this.generation) return;
      const v = this.view;
      const hits = [...v.hits, ...a.hits];
      const goOn = a.next !== null && hits.length < until;
      this.set({ ...v, hits, scanned: v.scanned + a.scanned, of: a.of, cut: v.cut || a.cut, next: a.next, running: goOn });
      if (!goOn) return;
      before = a.next;
    }
  }

  private set(view: SearchView): void {
    this.view = view;
    this.changed(view);
  }
}

/** Who a hit is from, as the panel names it. */
export function hitWho(hit: SearchHit, names: { user: string; assistant: string }): string {
  switch (hit.where) {
    case 'you': return names.user;
    case 'ledung': return 'Ledung';
    case 'reply': return names.assistant;
    case 'subagent': return 'Subagent';
    case 'tool': return hit.tool || 'Tool call';
    case 'output': return 'Tool output';
    case 'event': return 'Event';
    case 'shell': return `${names.user} ran`;
  }
}

/** "Searched 12,000 of 40,000 messages" while it runs; the count of matches once it is done. */
export function progressLine(v: SearchView): string {
  const n = (x: number) => x.toLocaleString('en-US');
  if (v.running) return `Searching… ${n(Math.min(v.scanned, v.of))} of ${n(v.of)} messages`;
  if (!v.hits.length) return v.next === null ? 'No matches in this conversation' : `No matches in the newest ${n(v.scanned)} messages`;
  const matches = `${n(v.hits.length)} match${v.hits.length === 1 ? '' : 'es'}`;
  return v.next === null ? matches : `${matches} in the newest ${n(Math.min(v.scanned, v.of))} of ${n(v.of)} messages`;
}
