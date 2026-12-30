// The overview every open page asks for every 20 s: each session's tokens and the first lines of its last reply. It
// read both for every session ever, each time, in one go: with a long history that held Ledung for a second or two per
// open window, and nothing else was answered meanwhile (issue #922). What was read is kept here, a session is read
// again only when something was stored for it since, and a long read is done in slices, so others get their turn.
import type { Overview } from '../shared/protocol.ts';
import type { Store } from '../store/store.ts';
import { exercisedLine } from '../platform/exercised.ts';
import { startOfDay, type SessionTotals, type UsageQueries } from './queries.ts';

/** How long one slice may hold the event loop before the others get a turn. */
const SLICE_MS = 15;

interface Kept {
  /** The session's revision (Store.revision) this was read at. */
  revision: number;
  /** The day `totals.today` counts, as its start. */
  day: number;
  totals: SessionTotals;
  reply: { text: string; at: number } | null;
}

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
let exercised = false;

export class OverviewReader {
  private readonly store: Store;
  private readonly usage: UsageQueries;
  private readonly now: () => number;
  private readonly sliceMs: number;
  private readonly kept = new Map<string, Kept>();
  private going: Promise<Overview> | null = null;

  constructor(store: Store, usage: UsageQueries, opts: { now?: () => number; sliceMs?: number } = {}) {
    this.store = store;
    this.usage = usage;
    this.now = opts.now ?? Date.now;
    this.sliceMs = opts.sliceMs ?? SLICE_MS;
  }

  /** Windows that ask while it is being read get the same answer. */
  read(): Promise<Overview> {
    this.going ??= this.readAll().finally(() => { this.going = null; });
    return this.going;
  }

  private async readAll(): Promise<Overview> {
    const overview: Overview = { todayTokens: 0, sessions: {} };
    const day = startOfDay(this.now());
    let since = performance.now();
    for (const { id, status } of this.store.sessionStatuses()) {
      if (performance.now() - since >= this.sliceMs) {
        await nextTurn();
        since = performance.now();
      }
      const { totals, reply } = this.session(id, day);
      // An ended session that never called a model shows no reply.
      const last = status === 'ended' && !totals.calls ? null : reply;
      overview.todayTokens += totals.today;
      overview.sessions[id] = { ...totals, lastReply: last?.text ?? null, lastReplyAt: last?.at ?? null };
    }
    return overview;
  }

  private session(id: string, day: number): Kept {
    const kept = this.kept.get(id);
    const revision = this.store.revision(id);
    // Nothing used today stays nothing until a call is stored; anything else counts for its own day only.
    if (kept && kept.revision === revision && (kept.day === day || kept.totals.today === 0)) {
      if (!exercised) {
        exercised = true;
        exercisedLine('EXERCISED #922 overview answered from what was read before');
      }
      return kept;
    }
    const read = { revision, day, totals: this.usage.sessionTotals(id, day), reply: this.store.lastReply(id) };
    this.kept.set(id, read);
    return read;
  }
}
