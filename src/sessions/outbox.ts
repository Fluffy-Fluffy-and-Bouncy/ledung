// The Outbox (issue #513 part 4, docs/steps/project-signature.md "The Outbox"): one list of what sessions posted outside
// Ledung, signed or not, kept 30 days in Ledung's database and sent nowhere. Three sources:
//
//  - the stand-in gh's journals (src/gh/stand-in.ts), read into outbox_posts at Ledung's start, when a session ends
//    and whenever the Outbox is opened; a session's folder goes once its session has ended (review of PR #519: the
//    system's temp cleaners may otherwise delete a journal before it is read);
//  - tracker writes, which Ledung itself records in tracker_posts (part 3), read as they are;
//  - board posts that went out, recorded here by the board when sent.
//
// A session can write to its own journal, so its lines are untrusted: only known kinds are taken, every field is
// checked and cut, and a link is kept only when it is a github.com address. The page shows all of it as plain text.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { OutboxEntry, OutboxKind, OutboxView } from '../shared/protocol.ts';

export const OUTBOX_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;
const keepFrom = (now: number) => now - OUTBOX_DAYS * DAY;

/** The gh kinds a journal line may have (stand-in.ts CallKind). */
const GH_KINDS = new Set<OutboxKind>(['issue', 'issue-comment', 'issue-edit', 'pr', 'pr-comment', 'pr-review', 'pr-edit', 'api']);
const METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);
/** At most this much of a journal is read at once; the rest on the next read. */
const READ_LIMIT = 4 * 1024 * 1024;
/** A read position names its file by a hash of this much of the read part's start (acceptance test 11 of PR #529). */
const HEAD_BYTES = 4096;

/** The hash of a journal's first `length` bytes, at most HEAD_BYTES: its lines start with their time, so another file differs. */
function headOf(fd: number, length: number): string {
  const buf = Buffer.alloc(Math.min(length, HEAD_BYTES));
  const n = fs.readSync(fd, buf, 0, buf.length, 0);
  return createHash('sha256').update(buf.subarray(0, n)).digest('hex');
}

/** What Ledung knows of a session from its own records, never from the session's files. */
export interface OutboxSession {
  project: string;
  run: string | null;
  title: string | null;
  ended: boolean;
}

export interface OutboxDeps {
  /** The stand-in's folder for this Ledung (install.ts standInRoot). */
  root: string;
  session(id: string): OutboxSession | null;
  now?: () => number;
  /** Removes a session's folder; fs.rmSync, a stand-in in tests (a removal that fails halfway, finding A). */
  rm?: (dir: string) => void;
}

/** A github.com address as a link; anything else isn't one. */
export function githubLink(url: unknown): string | null {
  if (typeof url !== 'string' || url.length > 500) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.hostname !== 'github.com' || u.username || u.password || u.port) return null;
    return `${u.origin}${u.pathname}${u.hash}`;
  } catch {
    return null;
  }
}

/** Any https address as a link (a tracker's result, from the server Ledung called). */
export function httpsLink(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

/** A short plain-text field: control characters gone, cut to `max`. */
function plain(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, max) : null;
}

const REPO = /^(?:[A-Za-z0-9.-]+\/)?[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** What a gh post is, in words: "example/shop PR #88 · comment", "POST repos/example/shop/labels". */
export function ghLabel(kind: OutboxKind, repo: string | null, url: string | null, api: { method: string; path: string } | null): string {
  if (kind === 'api') return api ? `${api.method} ${api.path}` : 'API write';
  const m = url ? /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(issues|pull)\/(\d+)/.exec(url) : null;
  const where = m ? `${m[1]} ${m[2] === 'pull' ? 'PR ' : ''}#${m[3]}` : repo ?? 'the current repo';
  const what: Partial<Record<OutboxKind, string>> = {
    'issue-comment': 'comment', 'issue-edit': 'edited', 'pr-comment': 'comment', 'pr-review': 'review', 'pr-edit': 'edited',
  };
  return what[kind] ? `${where} · ${what[kind]}` : where;
}

/** One journal line as the Outbox takes it; null: not a post (failed, unknown, or not well formed). */
export function fromJournalLine(raw: string, now: number): { at: number; kind: OutboxKind | 'passed'; repo: string | null; url: string | null; label: string | null; signed: boolean } | null {
  let line: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    line = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const t = typeof line.at === 'string' ? Date.parse(line.at) : NaN;
  // A time in the future is the time it was read: a line can't move itself to the top.
  const at = Number.isFinite(t) ? Math.min(t, now) : now;
  if (at < keepFrom(now)) return null;
  if (typeof line.passedThrough === 'string') return { at, kind: 'passed', repo: null, url: null, label: null, signed: false };
  const kind = line.kind as OutboxKind;
  if (!GH_KINDS.has(kind)) return null;
  // A usage error or a refused review isn't a post (part 2's review): only gh's own success counts.
  if (line.exit !== 0) return null;
  const repoText = plain(line.repo, 200);
  const repo = repoText && REPO.test(repoText) ? repoText : null;
  const url = kind === 'api' ? null : githubLink(line.url);
  let api: { method: string; path: string } | null = null;
  if (kind === 'api') {
    const a = line.api as Record<string, unknown> | undefined;
    const method = typeof a?.method === 'string' ? a.method.toUpperCase() : '';
    // Cut at the query: a token in it (`?access_token=…`) would be kept and shown (review of PR #529, as part 3 does).
    const p = plain(typeof a?.path === 'string' ? a.path.split(/[?#]/)[0] : null, 300);
    if (METHODS.has(method) && p) api = { method, path: p };
  }
  // A PR is signed when its body held the project's PR text, which Claude Code added (part 1).
  const signed = kind === 'pr' ? line.prLine === true : line.signed === true;
  return { at, kind, repo, url, label: ghLabel(kind, repo, url, api), signed };
}

export class Outbox {
  private readonly db: DatabaseSync;
  private readonly deps: OutboxDeps;
  private readonly now: () => number;

  constructor(db: DatabaseSync, deps: OutboxDeps) {
    this.db = db;
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /**
   * Reads every session's journal from where it was left. A session that has ended, or that Ledung doesn't know,
   * has its folder removed once read. Never throws: a journal that can't be read now is read next time.
   */
  collect(): void {
    let names: string[];
    try {
      names = fs.readdirSync(this.deps.root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch (e) {
      names = [];
      // Only a folder known to be gone loses its positions: one that couldn't be listed now keeps them.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.trim();
        return;
      }
    }
    // A folder removed outside Ledung (a temp cleaner after a restart) takes its read position with it: a resume's new
    // journal is then read from its start (acceptance test 11 of PR #529).
    const folders = new Set(names);
    const drop = this.db.prepare('DELETE FROM outbox_journals WHERE session_id = ?');
    for (const r of this.db.prepare('SELECT session_id FROM outbox_journals').all() as { session_id: string }[]) {
      if (!folders.has(r.session_id)) drop.run(r.session_id);
    }
    for (const name of names) this.collectSession(name);
    this.trim();
  }

  /** A session ended: its journal is read and its folder removed (a resume writes a new one). */
  sessionEnded(sessionId: string): void {
    this.collectSession(sessionId.replace(/[^A-Za-z0-9_-]/g, '_'));
  }

  /** One session's folder (its name is the session's id, install.ts sessionFolder). */
  private collectSession(folder: string): void {
    const dir = path.join(this.deps.root, folder);
    const session = this.deps.session(folder);
    try {
      if (session) this.readJournal(folder, path.join(dir, 'journal.jsonl'), session);
    } catch (e) {
      console.error(`Outbox: the journal of session ${folder} was not read: ${(e as Error).message}`);
      return;
    }
    if (session && !session.ended) return;
    try {
      (this.deps.rm ?? ((d: string) => fs.rmSync(d, { recursive: true, force: true })))(dir);
    } catch {
      // A file still open (Windows): removed next time.
    }
    // The read position goes with the journal: a journal left behind is read on from where it stopped (no duplicates);
    // a removed one leaves no position for a resume's new journal to be skipped by (review of PR #529, finding 8 and
    // the re-review's finding A).
    if (!fs.existsSync(path.join(dir, 'journal.jsonl'))) this.db.prepare('DELETE FROM outbox_journals WHERE session_id = ?').run(folder);
  }

  private readJournal(sessionId: string, file: string, session: OutboxSession): void {
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      return; // Nothing recorded yet.
    }
    const row = this.db.prepare('SELECT offset, head FROM outbox_journals WHERE session_id = ?').get(sessionId) as { offset: number; head: string | null } | undefined;
    const fd = fs.openSync(file, 'r');
    let text: string;
    let head: string;
    let offset = 0;
    try {
      // The position holds only for the file it was read from: a journal shorter than it, or whose start differs, is a
      // new one and is read from its start, whatever its length (acceptance test 11 of PR #529).
      if (row && Number(row.offset) <= size && row.head === headOf(fd, Number(row.offset))) offset = Number(row.offset);
      if (offset === size) return;
      const buf = Buffer.alloc(Math.min(size - offset, READ_LIMIT));
      const n = fs.readSync(fd, buf, 0, buf.length, offset);
      // Only whole lines: one being written is read next time.
      const end = buf.subarray(0, n).lastIndexOf(0x0a);
      if (end < 0) {
        // A line longer than the limit with no end is no journal line: skipped.
        if (n === READ_LIMIT) this.saveOffset(sessionId, offset + n, headOf(fd, offset + n));
        return;
      }
      text = buf.subarray(0, end + 1).toString('utf8');
      offset += end + 1;
      head = headOf(fd, offset);
    } finally {
      fs.closeSync(fd);
    }
    const now = this.now();
    const insert = this.db.prepare('INSERT INTO outbox_posts (at, project, session_id, run, source, kind, repo, url, label, signed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    this.db.exec('BEGIN');
    try {
      for (const raw of text.split('\n')) {
        if (!raw.trim()) continue;
        const p = fromJournalLine(raw, now);
        if (p) insert.run(p.at, session.project, sessionId, session.run, 'gh', p.kind, p.repo, p.url, p.label, p.signed ? 1 : 0);
      }
      this.saveOffset(sessionId, offset, head);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  private saveOffset(sessionId: string, offset: number, head: string): void {
    this.db.prepare('INSERT INTO outbox_journals (session_id, offset, head) VALUES (?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET offset = excluded.offset, head = excluded.head').run(sessionId, offset, head);
  }

  /** A board post that went out (the board calls this once it is sent). */
  addBoardPost(p: { project: string; sessionId: string | null; run: string | null; repo: string; threadId: string; title: string | null; url: string | null }): void {
    const title = plain(p.title, 120);
    // The kind already says "Board post" (acceptance test of PR #529).
    const label = `${p.repo} #${p.threadId}${title ? ` · "${title}"` : ''}`;
    this.db.prepare('INSERT INTO outbox_posts (at, project, session_id, run, source, kind, repo, url, label, signed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)')
      .run(this.now(), p.project, p.sessionId, p.run, 'board', 'board', p.repo, githubLink(p.url), label);
    this.trim();
  }

  private trim(): void {
    this.db.prepare('DELETE FROM outbox_posts WHERE at < ?').run(keepFrom(this.now()));
  }

  /** The last 30 days, newest first: gh posts, board posts and tracker writes in one list. */
  view(limit = 2000): OutboxView {
    const since = keepFrom(this.now());
    const titles = new Map<string, string | null>();
    const title = (id: string | null) => {
      if (!id) return null;
      if (!titles.has(id)) titles.set(id, this.deps.session(id)?.title ?? null);
      return titles.get(id)!;
    };
    const entries: OutboxEntry[] = [];
    for (const r of this.db.prepare(`SELECT * FROM outbox_posts WHERE at >= ? AND kind != 'passed' ORDER BY at DESC, id DESC LIMIT ?`).all(since, limit) as Record<string, any>[]) {
      const source = r.source === 'board' ? 'board' : 'gh';
      const url = githubLink(r.url);
      entries.push({
        // A gh row with no github.com link to check it by isn't called signed (review of PR #529, finding 5).
        id: `g${r.id}`, at: Number(r.at), kind: r.kind, source, label: r.label ?? '', url, signed: r.signed === 1 && (source === 'board' || !!url),
        project: r.project, run: r.run ?? null, sessionId: r.session_id ?? null, sessionTitle: title(r.session_id ?? null),
      });
    }
    for (const r of this.db.prepare('SELECT * FROM tracker_posts WHERE listed = 1 AND at >= ? ORDER BY at DESC, id DESC LIMIT ?').all(since, limit) as Record<string, any>[]) {
      const tool = String(r.tool).split('__').pop() ?? r.tool;
      entries.push({
        id: `t${r.id}`, at: Number(r.at), kind: 'tracker', source: 'tracker', label: `${r.target ? `${r.target} · ` : ''}${tool}`, url: httpsLink(r.url ?? null), server: r.server,
        signed: r.signed === 1, ...(r.ok === 1 ? {} : { failed: true }),
        project: r.project, run: r.run ?? null, sessionId: r.session_id ?? null, sessionTitle: title(r.session_id ?? null),
      });
    }
    entries.sort((a, b) => b.at - a.at);
    const passedThrough = (this.db.prepare(`SELECT project, session_id, COUNT(*) AS n FROM outbox_posts WHERE at >= ? AND kind = 'passed' GROUP BY project, session_id ORDER BY MAX(at) DESC`).all(since) as Record<string, any>[])
      .map((r) => ({ project: r.project, sessionId: r.session_id, sessionTitle: title(r.session_id), count: Number(r.n) }));
    return { entries: entries.slice(0, limit), passedThrough };
  }
}
