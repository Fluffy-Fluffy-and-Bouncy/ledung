// The last call of a tool in a session's history, such as the worktree it entered. SQLite can't look inside a message,
// so finding one means reading every message of the session. The pull request poll asked that of each live session every
// 3 minutes, all in one go, and managers' histories are long: Ledung answered nothing for 4 to 21 s (issue #929). So
// what was read is kept, only messages stored since are read, and a first read is done in slices.
import type { DatabaseSync } from 'node:sqlite';
import { exercisedLine } from '../platform/exercised.ts';

export interface LastToolCall { name: string; input: Record<string, unknown>; result: string | null }

/** How long one slice should hold the event loop. */
const SLICE_MS = 15;
/** Messages in the first slice; the next ones follow how long the last took. */
const FIRST_ROWS = 20;
/** No more, however quick they were: a tool's result can be 64 KB, and the next ones may be. */
const MAX_ROWS = 200;

interface Kept {
  /** The newest message read. */
  upTo: number;
  /** Oldest first: the newest call that worked, and those with no result yet. */
  calls: (LastToolCall & { id: string; answered: boolean })[];
  rows: number;
}

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
let exercised = false;

export class ToolCallReader {
  private readonly db: DatabaseSync;
  private readonly kept = new Map<string, Kept>();
  /** One history at a time: slices of several would follow each other without a pause. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  last(sessionId: string, names: readonly string[]): LastToolCall | null {
    const k = this.of(sessionId, names);
    while (!this.slice(k, sessionId, names));
    const call = k.calls.at(-1);
    return call ? { name: call.name, input: call.input, result: call.result } : null;
  }

  read(sessionId: string, names: readonly string[]): Promise<void> {
    const reading = this.queue.then(async () => {
      const k = this.of(sessionId, names);
      if (k.upTo > 0 && !exercised) {
        exercised = true;
        exercisedLine("EXERCISED #929 a session's folder looked up from what was read before");
      }
      while (!this.slice(k, sessionId, names)) await nextTurn();
    });
    this.queue = reading.catch(() => undefined);
    return reading;
  }

  private of(sessionId: string, names: readonly string[]): Kept {
    const key = `${sessionId}\n${names.join('\n')}`;
    let k = this.kept.get(key);
    if (!k) this.kept.set(key, k = { upTo: 0, calls: [], rows: FIRST_ROWS });
    return k;
  }

  /** Reads the next messages; true when there are no more. */
  private slice(k: Kept, sessionId: string, names: readonly string[]): boolean {
    const from = performance.now();
    const open = k.calls.filter((c) => !c.answered);
    const has = (n: number) => Array(n).fill('data LIKE ?').join(' OR ');
    // The text comes out only of a message that may matter; the others only move the read on.
    const rows = this.db.prepare(`
      SELECT id, CASE WHEN kind = 'sdk' AND ((data LIKE '{"type":"assistant"%' AND (${has(names.length)}))
        ${open.length ? `OR (data LIKE '{"type":"user"%' AND (${has(open.length)}))` : ''}) THEN data END AS data
      FROM messages WHERE session_id = ? AND id > ? ORDER BY id LIMIT ?`)
      .all(...names.map((n) => `%"name":"${n}"%`), ...open.map((c) => `%"tool_use_id":"${c.id.replace(/[%"\\]/g, '')}"%`), sessionId, k.upTo, k.rows) as { id: number; data: string | null }[];
    for (const row of rows) {
      k.upTo = Number(row.id);
      if (row.data === null) continue;
      const m = JSON.parse(row.data);
      const blocks: any[] = Array.isArray(m.message?.content) ? m.message.content : [];
      if (m.type === 'user') {
        for (const b of blocks) if (b?.type === 'tool_result') this.answer(k, b);
        continue;
      }
      if (m.parent_tool_use_id != null) continue;
      const calls = blocks.filter((b) => b?.type === 'tool_use' && names.includes(b.name));
      if (!calls.length) continue;
      for (const c of calls) k.calls.push({ id: String(c.id), name: c.name, input: c.input ?? {}, result: null, answered: false });
      // The messages after it are read again, now for its result too.
      return false;
    }
    const took = performance.now() - from;
    if (rows.length === k.rows) k.rows = Math.max(1, Math.min(MAX_ROWS, Math.round(k.rows * Math.min(2, SLICE_MS / Math.max(took, 0.1)))));
    else return true;
    return false;
  }

  private answer(k: Kept, block: any): void {
    const at = k.calls.findIndex((c) => !c.answered && c.id === block.tool_use_id);
    if (at < 0) return;
    if (block.is_error === true) {
      k.calls.splice(at, 1);
      return;
    }
    const call = k.calls[at]!;
    const content = block.content;
    call.answered = true;
    call.result = typeof content === 'string' ? content : Array.isArray(content) ? content.map((c: any) => (typeof c?.text === 'string' ? c.text : '')).join('\n') : null;
    // It worked, so no earlier one is asked for again.
    k.calls.splice(0, at);
  }
}
