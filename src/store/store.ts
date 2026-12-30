// Reads and writes for sessions, messages and permissions.
import type { DatabaseSync } from 'node:sqlite';
import type { FirstTask } from '../sessions/first-task.ts';
import type { LimitRecord, UsageRecord } from '../usage/recorder.ts';
import type {
  AllowedCall,
  LimitInfo,
  GrantInfo,
  PermissionChoices,
  PermissionExplanation,
  PermissionInfo,
  ProviderId,
  PermissionStatus,
  AttachedSource,
  ConversationLine,
  OriginalQuestion,
  QuestionInfo,
  QuestionShot,
  SessionInfo,
  SessionStatus,
  SideChatMessage,
  StoredMessage,
  TurnResource,
} from '../shared/protocol.ts';
import type { IdleFacts } from '../sessions/idle.ts';
import type { TrackerPost, TrackerToolInfo } from '../sessions/trackers.ts';
import type { AwayRecord } from '../sessions/away.ts';
import { isAskUser, quietTexts, type TurnEntry } from '../shared/quiet-reply.ts';
import { elevates, raisesUac } from '../shared/elevation.ts';
import { COPY_REFS, lightQuestion, type QuestionDetails, type RefusalDetails } from '../shared/questions.ts';
import { toBlocks } from '../shared/blocks.ts';
import { DEFAULT_AGENT } from '../shared/agents.ts';
import type { AnswerParts } from '../shared/requests.ts';
import type { OrderInfo, OrderStatus } from '../shared/orders.ts';
import type { WaitingLine } from '../shared/waiting-line.ts';
import { trimForStorage } from './trim.ts';
import { exercisedLine } from '../platform/exercised.ts';

type Row = Record<string, any>;

/** Permission rows with their session's runner, which decides whether an elevation raises UAC here (#213). */
/** How long refused calls are kept (issue #548). */
const REFUSED_CALLS_KEPT_MS = 30 * 24 * 3600 * 1000;

/** A refused call as stored (issue #548): the page's RefusedCallInfo is made from it. */
export interface StoredRefusedCall {
  id: number;
  sessionId: string;
  toolUseId: string;
  at: number;
  refusal: RefusalDetails;
  state: 'pending' | 'passed' | 'ran' | 'asked';
  questionId: number | null;
}

const PERMISSION_ROWS = 'SELECT *, (SELECT runner FROM sessions WHERE sessions.id = permissions.session_id) AS session_runner FROM permissions';

function toSession(r: Row): SessionInfo {
  return {
    id: r.id,
    project: r.project,
    runner: r.runner,
    title: r.title,
    status: r.status,
    role: r.role ?? 'session',
    permissionMode: r.permission_mode ?? 'default',
    claudeSessionId: r.claude_session_id ?? null,
    // As stored: an agent this Ledung doesn't know (a newer one's session) keeps its id, and is never run (issue #844).
    provider: (r.provider ?? DEFAULT_AGENT) as ProviderId,
    threadId: r.thread_id ?? null,
    model: r.model ?? null,
    claudeVersion: r.claude_version ?? null,
    claudeProgram: r.claude_program ? JSON.parse(r.claude_program) : null,
    cwd: r.cwd ?? null,
    createdAt: Number(r.created_at),
    endedAt: r.ended_at == null ? null : Number(r.ended_at),
    endReason: r.end_reason ?? null,
    parentId: r.parent_id ?? null,
    backgroundTasks: 0,
    remoteControl: null,
    branch: r.branch ?? null,
    contextTokens: r.context_tokens == null ? null : Number(r.context_tokens),
    contextWindow: r.context_window == null ? null : Number(r.context_window),
    pr: r.pr ? JSON.parse(r.pr) : null,
    tickets: [],
    priority: r.priority ?? 'normal',
    priorityNote: r.priority_note ?? null,
    paused: !!r.paused,
    queuedAt: r.queued_at == null ? null : Number(r.queued_at),
    account: r.account ?? null,
    requestedModel: r.requested_model ?? null,
    requestedEffort: r.requested_effort ?? null,
    effort: r.effort ?? null,
    profile: r.profile ?? null,
    clearDue: r.clear_due == null ? null : Number(r.clear_due),
    clearKind: r.clear_kind === 'restart' ? 'restart' : null,
    clearedAt: r.cleared_at == null ? null : Number(r.cleared_at),
    compacting: r.compacting ? JSON.parse(r.compacting) : null,
    archivedAt: r.archived_at == null ? null : Number(r.archived_at),
    position: r.position == null ? null : Number(r.position),
    workDir: r.work_dir ?? null,
    statusSince: r.status_since == null ? null : Number(r.status_since),
    uac: raisesUac(r.runner, process.platform),
    runBlock: r.run_block ? JSON.parse(r.run_block) : null,
    accountSwitch: r.account_switch ? JSON.parse(r.account_switch) : null,
    accountChosen: !!r.account_chosen,
    refusedCalls: Number(r.refused_calls ?? 0),
    replacedBy: r.replaced_by ?? null,
  };
}

function toMessage(r: Row): StoredMessage {
  return { id: Number(r.id), sessionId: r.session_id, at: Number(r.at), kind: r.kind, data: JSON.parse(r.data) };
}

function toPermission(r: Row): PermissionInfo {
  const input = JSON.parse(r.input);
  return {
    id: r.id,
    sessionId: r.session_id,
    at: Number(r.at),
    toolName: r.tool_name,
    input,
    title: r.title ?? null,
    reason: r.reason ?? null,
    status: r.status,
    addressedTo: r.addressed_to ?? 'user',
    sensitive: r.sensitive ?? null,
    scope: r.scope ?? null,
    decidedBy: r.decided_by ?? null,
    decidedAt: r.decided_at == null ? null : Number(r.decided_at),
    message: r.message ?? null,
    uac: raisesUac(r.session_runner, process.platform) && elevates(r.tool_name, input),
    ...(r.choices ? { choices: JSON.parse(r.choices) } : {}),
    ...(r.explanation ? { explanation: JSON.parse(r.explanation) } : {}),
  };
}

function toAllowedCall(r: Row): AllowedCall {
  return {
    id: Number(r.id), project: r.project, toolName: r.tool_name, command: r.command, sensitive: r.sensitive === 1,
    allowedBy: r.allowed_by, questionId: Number(r.question_id), createdAt: Number(r.created_at),
  };
}

function toTrackerTool(r: Row): TrackerToolInfo {
  let fields: string[] = [];
  try {
    const parsed = JSON.parse(r.fields);
    if (Array.isArray(parsed)) fields = parsed.filter((f): f is string => typeof f === 'string');
  } catch {
    // An unreadable list offers None only.
  }
  const answered = r.answered === 1;
  return { tool: r.tool, label: r.label, fields, answered, ...(answered ? { field: r.field ?? null } : {}) };
}

function toQuestion(r: Row): QuestionInfo {
  return {
    id: Number(r.id),
    sessionId: r.session_id,
    askedAt: Number(r.asked_at),
    question: r.question,
    options: r.options ? JSON.parse(r.options) : null,
    addressedTo: r.addressed_to,
    status: r.status,
    answer: r.answer ?? null,
    answeredAt: r.answered_at == null ? null : Number(r.answered_at),
    answeredBy: r.answered_by ?? null,
    deliveredAt: r.delivered_at == null ? null : Number(r.delivered_at),
    withdrawnReason: r.withdrawn_reason ?? null,
    aboutQuestion: r.about_question == null ? null : Number(r.about_question),
    forwardedFrom: r.forwarded_from == null ? null : Number(r.forwarded_from),
    aboutRequest: r.about_request ?? null,
    details: r.details ? JSON.parse(r.details) : null,
    ...(r.answer_parts ? { answerParts: JSON.parse(r.answer_parts) } : {}),
    ...(r.explanation ? { explanation: JSON.parse(r.explanation) } : {}),
    shots: r.shots ? JSON.parse(r.shots) : null,
    original: null,
    earlier: r.earlier ? JSON.parse(r.earlier) : null,
    sources: r.sources ? JSON.parse(r.sources) : null,
  };
}

let originalExercised = false;

/** A message of Simon's waiting for a free place: its text, or its text with the names of its images (issue #128). */
export type HeldMessage = string | { text: string; images: string[] };

export const heldText = (m: HeldMessage): string => (typeof m === 'string' ? m : m.text);
export const heldImageNames = (m: HeldMessage): string[] => (typeof m === 'string' ? [] : m.images);

export interface InboxItem {
  id: number;
  sessionId: string;
  createdAt: number;
  /** 'ledung', 'manager:<id>' (from its manager, or another manager). */
  source: string;
  text: string;
}

/** A side chat as stored (issue #575). */
export interface SideChatRow {
  questionId: number;
  askerId: string;
  conversation: string | null;
  forkAt: string | null;
  forkId: string | null;
  status: 'open' | 'ended';
  error: string | null;
  createdAt: number;
  endedAt: number | null;
}

/** A question's snapshot of the asking conversation (issue #781): a copy of it up to `forkAt`, as conversation `snapshotId`. */
export interface QuestionSnapshotRow {
  questionId: number;
  askerId: string;
  snapshotId: string;
  forkAt: string;
  status: 'pending' | 'ready';
  createdAt: number;
}

/** The page's sends that arrived, in meta (issue #922): a page tries one again for a minute at most, so a few hundred are plenty. */
const SENDS_KEY = 'page-sends';
const SENDS_KEPT = 300;

/** A closed question's columns without `earlier` and `sources`: by far the largest, and never shown in a list. */
const LIGHT_COLUMNS = `id, session_id, asked_at, question, options, addressed_to, status, answer, answered_at, answered_by, delivered_at,
  withdrawn_reason, about_question, forwarded_from, about_request, details, answer_parts, shots`;

/** The inbox source of a question's "still open" notice (issue #816). */
const openQuestionSource = (questionId: number) => `open-question:${questionId}`;

export class Store {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private lastSaved = 0;

  /**
   * The time a message or an inbox item is saved at: now, but always after the last one this store saved, so two saved in
   * the same millisecond keep the order they were saved in. The new manager in place of one whose conversation is gone
   * gets inbox items and the person's messages, from two tables, merged by this time (#810, acceptance round 2).
   */
  private saveTime(): number {
    this.lastSaved = Math.max(Date.now(), this.lastSaved + 1);
    return this.lastSaved;
  }

  /** A locked secret's exact value becomes 🔑name in everything stored (issue #468); none set: unchanged. */
  private blank: { text: (s: string) => string; deep: <T>(data: T) => T } = { text: (s) => s, deep: (d) => d };

  setBlanker(blank: { text: (s: string) => string; deep: <T>(data: T) => T }): void {
    this.blank = blank;
  }

  private json(data: unknown): string {
    // Strings only, never the JSON's structure (review of #468, finding 1).
    return JSON.stringify(this.blank.deep(data));
  }

  /** The database itself, for the other stores that share it (projects). */
  get database(): DatabaseSync {
    return this.db;
  }

  createSession(
    s: Pick<SessionInfo, 'id' | 'project' | 'runner' | 'title' | 'parentId' | 'permissionMode'> & { role?: SessionInfo['role']; requestedModel?: string | null; requestedEffort?: SessionInfo['requestedEffort']; profile?: string | null; workDir?: string | null; provider?: ProviderId },
  ): SessionInfo {
    const now = Date.now();
    this.db
      .prepare('INSERT INTO sessions (id, project, runner, title, status, permission_mode, created_at, status_since, parent_id, role, requested_model, requested_effort, profile, work_dir, provider) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(s.id, s.project, s.runner, s.title, 'starting', s.permissionMode, now, now, s.parentId, s.role ?? 'session', s.requestedModel ?? null, s.requestedEffort ?? null, s.profile ?? null, s.workDir ?? null, s.provider ?? DEFAULT_AGENT);
    return this.getSession(s.id)!;
  }

  getSession(id: string): SessionInfo | undefined {
    const r = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
    return r ? toSession(r) : undefined;
  }

  listSessions(): SessionInfo[] {
    return this.db.prepare('SELECT * FROM sessions ORDER BY created_at DESC').all().map(toSession);
  }

  /** Every session's id and status, without the rest of its row (the overview, issue #922). */
  sessionStatuses(): { id: string; status: SessionStatus }[] {
    return this.db.prepare('SELECT id, status FROM sessions').all() as { id: string; status: SessionStatus }[];
  }

  /**
   * Goes up when a message or a model call is stored for the session, in this run of Ledung: what was read of them
   * before is then out of date (the overview, issue #922). A new writer of `messages` or `usage` whose rows the
   * overview shows must count here too.
   */
  revision(sessionId: string): number {
    return this.revisions.get(sessionId) ?? 0;
  }

  private readonly revisions = new Map<string, number>();

  private changed(sessionId: string): void {
    this.revisions.set(sessionId, this.revision(sessionId) + 1);
  }

  /** Sessions dragged into this order among their siblings in the sidebar (issue #88): 0, 1, 2, … */
  setSessionOrder(ids: string[]): void {
    const set = this.db.prepare('UPDATE sessions SET position = ? WHERE id = ?');
    this.db.exec('BEGIN');
    try {
      ids.forEach((id, i) => set.run(i, id));
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  updateSession(
    id: string,
    fields: Partial<Pick<SessionInfo,
      'status' | 'title' | 'permissionMode' | 'claudeSessionId' | 'threadId' | 'model' | 'claudeVersion' | 'claudeProgram' | 'cwd' | 'endedAt' | 'endReason' | 'branch' | 'contextTokens' | 'contextWindow' | 'pr'
      | 'priority' | 'priorityNote' | 'paused' | 'queuedAt' | 'account' | 'archivedAt' | 'clearDue' | 'clearKind' | 'clearedAt' | 'compacting' | 'runBlock' | 'requestedModel' | 'requestedEffort' | 'effort' | 'accountSwitch' | 'accountChosen' | 'refusedCalls' | 'replacedBy'>>,
  ): void {
    const columns: Record<string, string> = {
      pr: 'pr',
      priority: 'priority',
      account: 'account',
      archivedAt: 'archived_at',
      clearDue: 'clear_due',
      clearKind: 'clear_kind',
      clearedAt: 'cleared_at',
      compacting: 'compacting',
      runBlock: 'run_block',
      accountSwitch: 'account_switch',
      accountChosen: 'account_chosen',
      refusedCalls: 'refused_calls',
      replacedBy: 'replaced_by',
      priorityNote: 'priority_note',
      paused: 'paused',
      queuedAt: 'queued_at',
      branch: 'branch',
      contextTokens: 'context_tokens',
      contextWindow: 'context_window',
      status: 'status',
      title: 'title',
      permissionMode: 'permission_mode',
      claudeSessionId: 'claude_session_id',
      threadId: 'thread_id',
      model: 'model',
      claudeVersion: 'claude_version',
      claudeProgram: 'claude_program',
      cwd: 'cwd',
      endedAt: 'ended_at',
      endReason: 'end_reason',
      requestedModel: 'requested_model',
      requestedEffort: 'requested_effort',
      effort: 'effort',
    };
    const entries = Object.entries(fields).filter(([k]) => k in columns);
    if (entries.length === 0) return;
    // A status that changes restarts its clock (issue #265); the same status set again keeps it.
    const since = fields.status !== undefined ? ', status_since = CASE WHEN status IS ? THEN status_since ELSE ? END' : '';
    const sql = `UPDATE sessions SET ${entries.map(([k]) => `${columns[k]} = ?`).join(', ')}${since} WHERE id = ?`;
    const values = entries.map(([k, v]) => ((k === 'pr' || k === 'compacting' || k === 'claudeProgram' || k === 'runBlock' || k === 'accountSwitch') && v ? JSON.stringify(v) : typeof v === 'boolean' ? Number(v) : v ?? null) as string | number | null);
    if (since) values.push(fields.status!, Date.now());
    this.db.prepare(sql).run(...values, id);
  }

  /** What one turn used (step 6c), and the spans it waited on a pause or a usage stop (issue #254). */
  addTurnResource(t: TurnResource & { project: string; role: string; cpuSeconds: number; samples: number; waits?: [number, number][] }): void {
    this.db
      .prepare(`INSERT INTO turn_resources (session_id, project, role, model, trigger, started_at, duration_ms, cpu_seconds, peak_cores, peak_mem, samples, commands, waits)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(t.sessionId, t.project, t.role, t.model, t.trigger, t.startedAt, Math.round(t.durationMs), t.cpuSeconds, t.peakCores, Math.round(t.peakMem), t.samples,
        JSON.stringify(t.commands), t.waits?.length ? JSON.stringify(t.waits) : null);
  }

  /** When the session's turn under way began (issue #254), kept so a turn that runs across a restart is measured whole; null: none. */
  setTurnStart(sessionId: string, at: number | null): void {
    this.db.prepare('UPDATE sessions SET turn_started_at = ? WHERE id = ?').run(at, sessionId);
  }

  turnStart(sessionId: string): number | null {
    const r = this.db.prepare('SELECT turn_started_at FROM sessions WHERE id = ?').get(sessionId) as { turn_started_at: number | null } | undefined;
    return r?.turn_started_at == null ? null : Number(r.turn_started_at);
  }

  /** Turn records, newest last: one session's, or every session's since a time. */
  turnResources(where: { sessionId?: string; since?: number; role?: string }): (TurnResource & { project: string; role: string })[] {
    const clauses: string[] = [];
    const args: (string | number)[] = [];
    if (where.sessionId) { clauses.push('session_id = ?'); args.push(where.sessionId); }
    if (where.since) { clauses.push('started_at >= ?'); args.push(where.since); }
    if (where.role) { clauses.push('role = ?'); args.push(where.role); }
    const sql = `SELECT * FROM turn_resources${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''} ORDER BY started_at`;
    return (this.db.prepare(sql).all(...args) as Row[]).map((r) => {
      const durationMs = Number(r.duration_ms);
      return {
        sessionId: r.session_id, project: r.project, role: r.role, model: r.model ?? null, trigger: r.trigger,
        startedAt: Number(r.started_at), durationMs,
        avgCores: durationMs > 0 ? Number(r.cpu_seconds) / (durationMs / 1000) : 0,
        peakCores: Number(r.peak_cores), peakMem: Number(r.peak_mem), commands: JSON.parse(r.commands),
      };
    });
  }

  /** Simon's messages that wait for a free place (step 6), oldest first. */
  heldMessages(id: string): HeldMessage[] {
    const r = this.db.prepare('SELECT held FROM sessions WHERE id = ?').get(id) as { held: string | null } | undefined;
    return r?.held ? JSON.parse(r.held) : [];
  }

  setHeldMessages(id: string, texts: HeldMessage[]): void {
    this.db.prepare('UPDATE sessions SET held = ? WHERE id = ?').run(texts.length ? this.json(texts) : null, id);
  }

  /** The images a session's messages name, sent or held (issue #128): the ones its folder keeps. */
  sentImageNames(id: string): Set<string> {
    const names = new Set<string>();
    const rows = this.db.prepare(`SELECT data FROM messages WHERE session_id = ? AND kind = 'user' AND data LIKE '%"images"%'`).all(id) as { data: string }[];
    for (const r of rows) {
      const images = (JSON.parse(r.data) as { images?: unknown }).images;
      if (Array.isArray(images)) for (const n of images) if (typeof n === 'string') names.add(n);
    }
    for (const m of this.heldMessages(id)) for (const n of heldImageNames(m)) names.add(n);
    return names;
  }

  /** Sessions the database still thinks are running, e.g. after Ledung was stopped abruptly. */
  markUnfinishedSessionsEnded(reason: string, except: string[] = []): number {
    const now = Date.now();
    const statuses: SessionStatus[] = ['starting', 'idle', 'queued', 'running', 'waiting', 'stopping'];
    const keep = except.length ? ` AND id NOT IN (${except.map(() => '?').join(',')})` : '';
    const result = this.db
      .prepare(`UPDATE sessions SET status = 'ended', ended_at = ?, status_since = ?, end_reason = ? WHERE status IN (${statuses.map(() => '?').join(',')})${keep}`)
      .run(now, now, reason, ...statuses, ...except);
    const keepPermissions = except.length ? ` AND session_id NOT IN (${except.map(() => '?').join(',')})` : '';
    this.db
      .prepare(`UPDATE permissions SET status = 'cancelled', decided_at = ?, decided_by = 'ledung' WHERE status = 'pending'${keepPermissions}`)
      .run(now, ...except);
    return Number(result.changes);
  }

  /** The last host sequence number stored for the session. */
  hostSeq(sessionId: string): number {
    const r = this.db.prepare('SELECT host_seq FROM sessions WHERE id = ?').get(sessionId) as { host_seq: number } | undefined;
    return Number(r?.host_seq ?? 0);
  }

  /** The fingerprint of the Ledung tool list the session's Claude Code has (issue #164); null: not known. */
  toolsSchema(sessionId: string): string | null {
    const r = this.db.prepare('SELECT tools_schema FROM sessions WHERE id = ?').get(sessionId) as { tools_schema: string | null } | undefined;
    return r?.tools_schema ?? null;
  }

  setToolsSchema(sessionId: string, hash: string): void {
    this.db.prepare('UPDATE sessions SET tools_schema = ? WHERE id = ?').run(hash, sessionId);
  }

  /** Starts counting host lines from zero again (a new host for the session). */
  resetHostSeq(sessionId: string): void {
    this.db.prepare('UPDATE sessions SET host_seq = 0 WHERE id = ?').run(sessionId);
  }

  /**
   * Records that the host's line `seq` has been handled, storing `data` with it if given.
   * Both happen in one write, so a crash can never store a message without its number or the
   * other way round. Tool results are stored cut, and images without their data (issue #349, src/store/trim.ts).
   */
  addHostLine(sessionId: string, seq: number, at: number, data: unknown | null): StoredMessage | null {
    this.db.exec('BEGIN');
    try {
      const r = data === null
        ? undefined
        : this.db.prepare('INSERT INTO messages (session_id, at, kind, data, seq) VALUES (?, ?, ?, ?, ?) RETURNING *')
            .get(sessionId, at, 'sdk', this.json(trimForStorage(data)), seq);
      this.db.prepare('UPDATE sessions SET host_seq = ? WHERE id = ? AND host_seq < ?').run(seq, sessionId, seq);
      this.db.exec('COMMIT');
      if (r) this.changed(sessionId);
      return r ? toMessage(r) : null;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** A tool call of the session as last shown, by its id (issue #844: a request asked again after a restart names only that). */
  toolCall(sessionId: string, id: string): { name: string; input: Record<string, unknown> } | undefined {
    const rows = this.db.prepare(`SELECT data FROM messages WHERE session_id = ? AND kind = 'sdk' AND data LIKE '{"type":"assistant"%' AND instr(data, ?) > 0 ORDER BY id DESC LIMIT 5`)
      .all(sessionId, JSON.stringify(id)) as { data: string }[];
    for (const r of rows) {
      const call = (JSON.parse(r.data).message?.content ?? []).find?.((b: any) => b?.type === 'tool_use' && b.id === id);
      if (call && typeof call.name === 'string') return { name: call.name, input: call.input ?? {} };
    }
    return undefined;
  }

  addMessage(sessionId: string, kind: StoredMessage['kind'], data: unknown, at = this.saveTime()): StoredMessage {
    const r = this.db
      .prepare('INSERT INTO messages (session_id, at, kind, data) VALUES (?, ?, ?, ?) RETURNING *')
      .get(sessionId, at, kind, this.json(data));
    this.changed(sessionId);
    return toMessage(r!);
  }

  /**
   * A "Waiting for you" line (issue #350): added to `sessionId`'s chat unless the item already has one, in one write, so
   * the same item never gets two (Done looks like 8). Null: it had one.
   */
  addWaitingLine(sessionId: string, line: WaitingLine, at = Date.now()): StoredMessage | null {
    if (this.db.prepare('SELECT 1 FROM waiting_lines WHERE item = ? AND ref = ?').get(line.item, line.ref)) return null;
    // A savepoint, not BEGIN: this runs from Ledung's publish, which may be inside another write's transaction.
    this.db.exec('SAVEPOINT waiting_line');
    try {
      const m = this.addMessage(sessionId, 'waiting', line, at);
      this.db.prepare('INSERT INTO waiting_lines (item, ref, message_id) VALUES (?, ?, ?)').run(line.item, line.ref, m.id);
      this.db.exec('RELEASE waiting_line');
      return m;
    } catch (e) {
      this.db.exec('ROLLBACK TO waiting_line');
      this.db.exec('RELEASE waiting_line');
      throw e;
    }
  }

  /** An item's "Waiting for you" line, if it has one. */
  waitingLineOf(item: WaitingLine['item'], ref: string): StoredMessage | null {
    const r = this.db.prepare('SELECT m.* FROM waiting_lines w JOIN messages m ON m.id = w.message_id WHERE w.item = ? AND w.ref = ?').get(item, ref);
    return r ? toMessage(r) : null;
  }

  /**
   * A chat's "Waiting for you" lines from message `fromId` on, oldest first: a page that reconnects reads them again,
   * since a line decided while it was away was changed in place and is older than what it catches up on (code review
   * of #350, finding 1). At most the newest 500 (re-review: the newest are the likelier to be waiting).
   */
  waitingLinesIn(sessionId: string, fromId: number): StoredMessage[] {
    return this.db.prepare('SELECT m.* FROM waiting_lines w JOIN messages m ON m.id = w.message_id WHERE m.session_id = ? AND m.id >= ? ORDER BY m.id DESC LIMIT 500')
      .all(sessionId, fromId).map(toMessage).reverse();
  }

  /** A "Waiting for you" line says how its item ended: the same message, changed in place (Done looks like 3). */
  updateWaitingLine(messageId: number, line: WaitingLine): StoredMessage {
    const r = this.db.prepare(`UPDATE messages SET data = ? WHERE id = ? AND kind = 'waiting' RETURNING *`).get(this.json(line), messageId);
    return toMessage(r!);
  }

  /** The newest `limit` of Ledung's own event lines in a session's chat, oldest first (the Helper's project_status, #758). */
  eventMessages(sessionId: string, limit = 200): StoredMessage[] {
    return this.db.prepare(`SELECT * FROM messages WHERE session_id = ? AND kind = 'event' ORDER BY id DESC LIMIT ?`)
      .all(sessionId, Math.min(limit, 1000)).map(toMessage).reverse();
  }

  /**
   * The newest `limit` messages of a session, oldest first; with `beforeId`, the ones before it; with `afterId`,
   * the first `limit` after it, so a page that reconnects adds what it missed instead of reloading (issue #178).
   */
  listMessages(sessionId: string, opts: { beforeId?: number; afterId?: number; fromId?: number; limit?: number } = {}): StoredMessage[] {
    const limit = Math.min(opts.limit ?? 500, 5000);
    if (opts.afterId) {
      return this.db.prepare('SELECT * FROM messages WHERE session_id = ? AND id > ? ORDER BY id ASC LIMIT ?').all(sessionId, opts.afterId, limit).map(toMessage);
    }
    // From `fromId` up to before `beforeId`, the newest `limit` of them: a search hit's jump loads back to it in one go
    // instead of one page and one redraw per 500 (issue #446).
    if (opts.fromId && opts.beforeId) {
      return this.db.prepare('SELECT * FROM messages WHERE session_id = ? AND id >= ? AND id < ? ORDER BY id DESC LIMIT ?')
        .all(sessionId, opts.fromId, opts.beforeId, limit).map(toMessage).reverse();
    }
    const rows = opts.beforeId
      ? this.db.prepare('SELECT * FROM messages WHERE session_id = ? AND id < ? ORDER BY id DESC LIMIT ?').all(sessionId, opts.beforeId, limit)
      : this.db.prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY id DESC LIMIT ?').all(sessionId, limit);
    return rows.map(toMessage).reverse();
  }

  /** How many of a session's messages there are, or from `fromId` up to before `beforeId` (issue #446). */
  countMessages(sessionId: string, opts: { fromId?: number; beforeId?: number } = {}): number {
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE session_id = ? AND id >= ? AND id < ?')
      .get(sessionId, opts.fromId ?? 0, opts.beforeId ?? Number.MAX_SAFE_INTEGER) as { n: number };
    return Number(r.n);
  }

  /**
   * One slice of a session's messages for the conversation search (issue #446): the `size` newest before `beforeId`
   * (`low`, the oldest id of it, and `count` how many), and of those the rows whose stored JSON holds `needle` once
   * lower-cased, newest first. SQLite's lower() folds ASCII only; a null needle returns every row of the slice.
   * `cutCheck`: also say whether a tool result of the slice was stored cut (src/store/trim.ts).
   */
  searchSlice(sessionId: string, beforeId: number, size: number, needle: string | null, cutCheck = false): { low: number; count: number; rows: StoredMessage[]; cut: boolean } {
    const slice = this.db.prepare('SELECT MIN(id) AS low, COUNT(*) AS n FROM (SELECT id FROM messages WHERE session_id = ? AND id < ? ORDER BY id DESC LIMIT ?)')
      .get(sessionId, beforeId, size) as { low: number | null; n: number };
    const count = Number(slice.n);
    if (!count) return { low: 0, count: 0, rows: [], cut: false };
    const low = Number(slice.low);
    const cut = cutCheck && !!this.db.prepare(`SELECT 1 AS x FROM messages WHERE session_id = ? AND id >= ? AND id < ? AND kind = 'sdk' AND instr(data, '"ledung_cut":') > 0 LIMIT 1`)
      .get(sessionId, low, beforeId);
    const rows = needle === null
      ? this.db.prepare('SELECT * FROM messages WHERE session_id = ? AND id >= ? AND id < ? ORDER BY id DESC').all(sessionId, low, beforeId)
      : this.db.prepare('SELECT * FROM messages WHERE session_id = ? AND id >= ? AND id < ? AND instr(lower(data), ?) > 0 ORDER BY id DESC').all(sessionId, low, beforeId, needle);
    return { low, count, rows: rows.map(toMessage), cut };
  }

  /**
   * The user messages stored in a session after `since`, oldest first: the words the hooks that look for the
   * person's word read on every manager tool call (issue #232), by the index on them instead of the newest 400
   * messages of every kind filtered afterwards.
   */
  userMessagesSince(sessionId: string, since: number): StoredMessage[] {
    return this.db.prepare(`SELECT * FROM messages WHERE session_id = ? AND kind = 'user' AND at > ? ORDER BY id ASC`)
      .all(sessionId, since).map(toMessage);
  }

  /** The newest `limit` user messages of a session, oldest first, by the same index: what a clear carries (issue #705). */
  latestUserMessages(sessionId: string, limit: number): StoredMessage[] {
    return this.db.prepare(`SELECT * FROM messages WHERE session_id = ? AND kind = 'user' ORDER BY at DESC, id DESC LIMIT ?`)
      .all(sessionId, limit).map(toMessage).reverse();
  }

  /** The session's replies stored from `from` until before `to`, oldest first: a source named by its time (issue #369). */
  repliesBetween(sessionId: string, from: number, to: number): StoredMessage[] {
    return this.db
      .prepare(`SELECT * FROM messages WHERE session_id = ? AND kind = 'sdk' AND at >= ? AND at < ? AND data LIKE '{"type":"assistant"%' ORDER BY id LIMIT 200`)
      .all(sessionId, from, to).map(toMessage);
  }

  /** When the session's latest user message was stored (issue #265); null: none yet. */
  lastUserMessageAt(sessionId: string): number | null {
    const r = this.db.prepare(`SELECT MAX(at) AS at FROM messages WHERE session_id = ? AND kind = 'user'`).get(sessionId) as { at: number | null } | undefined;
    return r?.at == null ? null : Number(r.at);
  }

  /**
   * The session's own last call of one of the tools `names` (not a subagent's), with its result's text, or null
   * (the Files pane finds the worktree a session entered this way, issue #225). A failed call did nothing, so the one
   * before it counts: an ExitWorktree that was refused leaves the session where it is (#902). Newest twenty candidates only.
   */
  lastToolCall(sessionId: string, names: readonly string[]): { name: string; input: Record<string, unknown>; result: string | null } | null {
    const likes = names.map(() => 'data LIKE ?').join(' OR ');
    const rows = this.db
      .prepare(`SELECT data FROM messages WHERE session_id = ? AND kind = 'sdk' AND data LIKE '{"type":"assistant"%' AND (${likes}) ORDER BY id DESC LIMIT 20`)
      .all(sessionId, ...names.map((n) => `%"name":"${n}"%`)) as { data: string }[];
    for (const row of rows) {
      const m = JSON.parse(row.data);
      if (m.parent_tool_use_id != null) continue;
      const blocks = Array.isArray(m.message?.content) ? m.message.content : [];
      const call = [...blocks].reverse().find((b: any) => b?.type === 'tool_use' && names.includes(b.name));
      if (!call) continue;
      const res = this.db
        .prepare(`SELECT data FROM messages WHERE session_id = ? AND kind = 'sdk' AND data LIKE '{"type":"user"%' AND data LIKE ? ORDER BY id DESC LIMIT 1`)
        .get(sessionId, `%"tool_use_id":"${String(call.id).replace(/[%"\\]/g, '')}"%`) as { data: string } | undefined;
      const block = res ? (JSON.parse(res.data).message?.content ?? []).find?.((b: any) => b?.type === 'tool_result' && b.tool_use_id === call.id) : null;
      if (block?.is_error === true) continue;
      const content = block?.content;
      const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((c: any) => (typeof c?.text === 'string' ? c.text : '')).join('\n') : null;
      return { name: call.name, input: call.input ?? {}, result: text };
    }
    return null;
  }

  /**
   * Records a model call. Streamed replies repeat a call's id with growing output, so a repeat keeps
   * the largest figures instead of adding a second record.
   */
  addUsage(u: UsageRecord): void {
    this.db
      .prepare(
        `INSERT INTO usage (session_id, message_id, at, model, input, cache_write, cache_read, output, thinking, cost, project, role, team, subagent, branch, trigger, machine, account, kind)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (session_id, message_id) DO UPDATE SET
           input = MAX(input, excluded.input), cache_write = MAX(cache_write, excluded.cache_write),
           cache_read = MAX(cache_read, excluded.cache_read), output = MAX(output, excluded.output),
           thinking = COALESCE(thinking, excluded.thinking),
           -- A call without a price stays without one when recorded again, rather than becoming $0 (#540).
           cost = CASE WHEN cost IS NULL AND excluded.cost IS NULL THEN NULL ELSE MAX(COALESCE(cost, 0), COALESCE(excluded.cost, 0)) END`,
      )
      .run(u.sessionId, u.messageId, u.at, u.model, u.input, u.cacheWrite, u.cacheRead, u.output, u.thinking, u.cost,
        u.project, u.role, u.team, u.subagent, u.branch, u.trigger, u.machine, u.account ?? 'default', u.kind ?? 'call');
    this.changed(u.sessionId);
  }

  /** The session's smallest main-thread call (its fixed part plus a first message), for the context figure after a compact. */
  smallestCall(sessionId: string): number | null {
    const r = this.db.prepare("SELECT MIN(input + cache_read + cache_write) AS n FROM usage WHERE session_id = ? AND subagent IS NULL AND kind = 'call'").get(sessionId) as { n: number | null };
    return r.n == null ? null : Number(r.n);
  }

  /**
   * Keeps a plan-limit status if it differs from the last one of its kind; one that doesn't only notes that it was
   * seen again, so the page can say how old the figures are (issue #360). Returns true if the page should hear of it:
   * kept, or seen again in a later minute than it was last, so a busy account sends the list about once a minute
   * instead of on every reply.
   */
  addLimit(l: LimitRecord): boolean {
    const account = l.account ?? 'default';
    const last = this.db.prepare('SELECT id, at, seen_at, status, utilization, resets_at FROM limits WHERE kind = ? AND account = ? ORDER BY id DESC LIMIT 1').get(l.kind, account) as
      | { id: number; at: number; seen_at: number | null; status: string; utilization: number | null; resets_at: number | null }
      | undefined;
    if (last && last.status === l.status && last.utilization === l.utilization && last.resets_at === l.resetsAt) {
      const seen = Number(last.seen_at ?? last.at);
      if (l.at <= seen) return false;
      this.db.prepare('UPDATE limits SET seen_at = ? WHERE id = ?').run(l.at, last.id);
      // Once per clock minute: measured from the previous confirmation instead, steady notices under a minute apart
      // would never reach the page (review of #361, Important 1).
      return Math.floor(l.at / 60_000) > Math.floor(seen / 60_000);
    }
    this.db.prepare('INSERT INTO limits (at, kind, status, utilization, resets_at, data, account) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(l.at, l.kind, l.status, l.utilization, l.resetsAt, JSON.stringify(l.data), account);
    return true;
  }

  /** The latest state of each kind of limit, per account. */
  latestLimits(): LimitInfo[] {
    return (this.db.prepare(
      `SELECT l.* FROM limits l JOIN (SELECT account, kind, MAX(id) AS id FROM limits GROUP BY account, kind) last ON last.id = l.id ORDER BY l.account, l.kind`,
    ).all() as Record<string, any>[]).map((r) => ({
      account: r.account ?? 'default', kind: r.kind, status: r.status, utilization: r.utilization ?? null, resetsAt: r.resets_at == null ? null : Number(r.resets_at), at: Number(r.at),
      seenAt: Number(r.seen_at ?? r.at),
    }));
  }

  /** The first lines of a session's last reply, and when (for the Overview). The short line after ask_user is
   *  not a reply: the question is shown instead (decisions, 2026-10-12). */
  lastReply(sessionId: string): { text: string; at: number } | null {
    const rows = this.db
      .prepare(`SELECT at, kind, data FROM messages WHERE session_id = ? AND (kind = 'user' OR (kind = 'sdk' AND (data LIKE '{"type":"assistant"%' OR data LIKE '{"type":"result"%'))) ORDER BY id DESC LIMIT 30`)
      .all(sessionId) as { at: number; kind: string; data: string }[];
    rows.reverse();
    const entries: TurnEntry[] = [];
    const found: { text: string; at: number; question?: string }[] = [];
    for (const r of rows) {
      const m = r.kind === 'user' ? { type: 'user' } : JSON.parse(r.data);
      if (m.type !== 'assistant') {
        entries.push({ kind: 'end' });
        found.push({ text: '', at: 0 });
        continue;
      }
      if (m.parent_tool_use_id) continue;
      for (const b of m.message?.content ?? []) {
        if (b.type === 'tool_use') {
          entries.push({ kind: 'tool', name: b.name });
          // A structured question may have no text of its own: its title, else its issue (issue #59).
          found.push({ text: '', at: 0, question: isAskUser(b.name) ? String(b.input?.question ?? b.input?.title ?? b.input?.issue ?? '') : undefined });
        } else if (b.type === 'text' && b.text.trim()) {
          entries.push({ kind: 'text', text: b.text });
          found.push({ text: b.text.trim().slice(0, 400), at: Number(r.at) });
        }
      }
    }
    const quiet = quietTexts(entries);
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i]!.kind !== 'text') continue;
      if (!quiet.has(i)) return { text: found[i]!.text, at: found[i]!.at };
      // Hidden line: show the question it follows.
      for (let j = i - 1; j >= 0; j--) {
        const q = found[j]!.question;
        if (q) return { text: q.trim().slice(0, 400), at: found[i]!.at };
      }
    }
    return null;
  }

  usageCount(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM usage').get() as { n: number }).n);
  }

  // Lockdown (issue #109) keeps two small records in meta, so it needs no table of its own.

  /** A manager may answer one more message from a locked project's manager: one per message it got. */
  addReplyAllowance(replierId: string, lockedId: string): void {
    const key = `lockdown-replies:${replierId}:${lockedId}`;
    this.setMeta(key, String((Number(this.getMeta(key)) || 0) + 1));
  }

  /** Uses up one allowance for this reply; false when there is none left. */
  takeReplyAllowance(replierId: string, lockedId: string): boolean {
    const key = `lockdown-replies:${replierId}:${lockedId}`;
    const left = Number(this.getMeta(key)) || 0;
    if (left <= 0) return false;
    if (left === 1) this.db.prepare('DELETE FROM meta WHERE key = ?').run(key);
    else this.setMeta(key, String(left - 1));
    return true;
  }

  /** The lockdown part of the settings a session was launched with; null: not recorded (launched before lockdown). */
  launchKey(sessionId: string): string | null {
    return this.getMeta(`lockdown-launch:${sessionId}`);
  }

  setLaunchKey(sessionId: string, key: string): void {
    this.setMeta(`lockdown-launch:${sessionId}`, key);
  }

  /** Ledung's instructions as a session holds them, was launched with and was last refreshed to (issue #546). */
  instructionsState(sessionId: string): { held: string | null; launched: string | null; acted: string | null } {
    return {
      held: this.getMeta(`instructions-held:${sessionId}`),
      launched: this.getMeta(`instructions-launched:${sessionId}`),
      acted: this.getMeta(`instructions-acted:${sessionId}`),
    };
  }

  /** What a working session held before the note that still waits for it was added (issue #546): a newer note starts there. */
  instructionsNoteBase(sessionId: string): string | null {
    return this.getMeta(`instructions-notebase:${sessionId}`);
  }

  /** null forgets that value. */
  setInstructionsState(sessionId: string, state: { held?: string | null; launched?: string | null; acted?: string | null; notebase?: string | null }): void {
    for (const [k, v] of Object.entries(state)) {
      if (v === null) this.deleteMeta(`instructions-${k}:${sessionId}`);
      else if (v !== undefined) this.setMeta(`instructions-${k}:${sessionId}`, v);
    }
  }

  /**
   * A refresh compact under way (issue #546): the chat line it shows once it went in, and the note the session gets
   * instead if it doesn't; null: none under way.
   */
  instructionsRefreshing(sessionId: string): { event: string; note: string } | null {
    const v = this.getMeta(`instructions-refreshing:${sessionId}`);
    return v === null ? null : JSON.parse(v) as { event: string; note: string };
  }

  setInstructionsRefreshing(sessionId: string, value: { event: string; note: string } | null): void {
    if (value === null) this.deleteMeta(`instructions-refreshing:${sessionId}`);
    else this.setMeta(`instructions-refreshing:${sessionId}`, JSON.stringify(value));
  }

  /** The watch on a new session until its agent's first word (issue #826); null: none. */
  firstTask(sessionId: string): FirstTask | null {
    const v = this.getMeta(`first-task:${sessionId}`);
    return v === null ? null : JSON.parse(v) as FirstTask;
  }

  setFirstTask(sessionId: string, value: FirstTask | null): void {
    if (value === null) this.deleteMeta(`first-task:${sessionId}`);
    else this.setMeta(`first-task:${sessionId}`, JSON.stringify(value));
  }

  getMeta(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
    return r?.value ?? null;
  }

  deleteMeta(key: string): void {
    this.db.prepare('DELETE FROM meta WHERE key = ?').run(key);
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  /**
   * The tools managers learn (issue #431): a small map of key → latest time, kept as JSON in meta (a few dozen keys
   * at most), so it needs no table of its own. Each note keeps the latest time per key.
   */
  private timesIn(key: string): Map<string, number> {
    try {
      const j = JSON.parse(this.getMeta(key) ?? '{}');
      return new Map(Object.entries(j && typeof j === 'object' ? j : {}).filter((e): e is [string, number] => typeof e[1] === 'number'));
    } catch {
      return new Map();
    }
  }

  private noteTimes(key: string, keys: string[], at: number): void {
    const times = this.timesIn(key);
    let changed = false;
    for (const k of keys) {
      if ((times.get(k) ?? -Infinity) >= at) continue;
      times.set(k, at);
      changed = true;
    }
    if (changed) this.setMeta(key, JSON.stringify(Object.fromEntries(times)));
  }

  /** The page's sends that arrived (send-once.ts, issue #922), as "session:send id" → when; the newest SENDS_KEPT. */
  wasSent(key: string): boolean {
    return this.timesIn(SENDS_KEY).has(key);
  }

  noteSent(key: string, at: number): void {
    const times = [...this.timesIn(SENDS_KEY).set(key, at)].slice(-SENDS_KEPT);
    this.setMeta(SENDS_KEY, JSON.stringify(Object.fromEntries(times)));
  }

  /** Manager tool uses, as "server:<key>" or "plugin:<name>" (issue #431). */
  noteToolUses(keys: string[], at: number): void {
    this.noteTimes('manager-tool-uses', keys, at);
  }

  toolUses(): Map<string, number> {
    return this.timesIn('manager-tool-uses');
  }

  /** The user's own MCP servers sessions started with (issue #431). */
  noteServersSeen(keys: string[], at: number): void {
    this.noteTimes('mcp-servers-seen', keys, at);
  }

  serversSeen(): string[] {
    return [...this.timesIn('mcp-servers-seen').keys()].sort();
  }

  /**
   * A session's stored SDK lines from `since` on, for seeding the tools managers learn (issue #431): its assistant
   * messages with a tool call, or its init messages. Through the session's index, so it reads that session's rows only.
   */
  sdkLines(sessionId: string, since: number, kind: 'calls' | 'init'): { at: number; data: string }[] {
    const [start, has] = kind === 'calls' ? ['{"type":"assistant"%', '%"type":"tool_use"%'] : ['{"type":"system"%', '%"subtype":"init"%'];
    return (this.db
      .prepare(`SELECT at, data FROM messages WHERE session_id = ? AND kind = 'sdk' AND at >= ? AND data LIKE ? AND data LIKE ?`)
      .all(sessionId, since, start, has) as { at: number; data: string }[]).map((r) => ({ at: Number(r.at), data: r.data }));
  }

  /** Every stored message of a session, oldest first (for filling in usage from history). */
  allMessages(sessionId: string): StoredMessage[] {
    return this.db.prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY id').all(sessionId).map(toMessage);
  }

  createQuestion(q: {
    sessionId: string; question: string; options: string[] | null; addressedTo: string; aboutQuestion?: number | null; aboutRequest?: string | null;
    details?: QuestionDetails | null; shots?: QuestionShot[] | null; earlier?: ConversationLine[] | null; sources?: AttachedSource[] | null;
  }): QuestionInfo {
    // Stored in blocks, whatever fields it was asked with (#509): one shape for the page, the line, runs and tools.
    const details = toBlocks({ question: q.question, options: q.options, details: q.details ?? null, aboutRequest: q.aboutRequest }) ?? q.details;
    const r = this.db
      .prepare('INSERT INTO questions (session_id, asked_at, question, options, addressed_to, status, about_question, about_request, details, shots, earlier, sources) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *')
      .get(q.sessionId, Date.now(), this.blank.text(q.question), q.options ? this.json(q.options) : null, q.addressedTo, 'open', q.aboutQuestion ?? null, q.aboutRequest ?? null,
        details ? this.json(details) : null, q.shots?.length ? this.json(q.shots) : null, q.earlier ? this.json(q.earlier) : null,
        q.sources?.length ? this.json(q.sources) : null);
    return this.withOriginal(toQuestion(r!));
  }

  /**
   * The question with the one it is about, read here so the page can show it however old it is: the page keeps
   * only the recent questions (issue #368). Only a question that went to the asker, as forward_answer requires, so
   * a number naming another project's question shows nothing of it (review of PR #373, finding 1).
   */
  private withOriginal(q: QuestionInfo): QuestionInfo {
    if (q.aboutQuestion === null) return q;
    const r = this.db.prepare('SELECT id, session_id, asked_at, question, options, details, status, sources FROM questions WHERE id = ? AND addressed_to = ?').get(q.aboutQuestion, q.sessionId);
    if (!r) return q;
    const o = toQuestion(r);
    const original: OriginalQuestion = {
      id: o.id, sessionId: o.sessionId, askedAt: o.askedAt, question: o.question, options: o.options, details: o.details, status: o.status,
      // Only when it attached some, so an original without any reads as before (issue #368).
      ...(o.sources?.length ? { sources: o.sources } : {}),
    };
    if (!originalExercised) {
      originalExercised = true;
      exercisedLine('EXERCISED #368 a question sent with the original it is about');
    }
    return { ...q, original };
  }

  /** What the last Stop hook said about background work and scheduled wake-ups (idle stop). */
  idleFacts(sessionId: string): IdleFacts | null {
    const r = this.db.prepare('SELECT idle_facts FROM sessions WHERE id = ?').get(sessionId) as { idle_facts: string | null } | undefined;
    return r?.idle_facts ? JSON.parse(r.idle_facts) : null;
  }

  setIdleFacts(sessionId: string, facts: IdleFacts): void {
    this.db.prepare('UPDATE sessions SET idle_facts = ? WHERE id = ?').run(JSON.stringify(facts), sessionId);
  }

  /** The session's own questions still waiting for an answer. */
  openQuestionCount(sessionId: string): number {
    return Number((this.db.prepare(`SELECT COUNT(*) AS n FROM questions WHERE session_id = ? AND status = 'open'`).get(sessionId) as { n: number }).n);
  }

  /** Sessions a manager started. */
  childSessions(managerId: string): SessionInfo[] {
    return this.db.prepare('SELECT * FROM sessions WHERE parent_id = ? ORDER BY created_at').all(managerId).map(toSession);
  }

  /** Puts a message in a session's inbox; Ledung delivers it when the session is free. */
  addInbox(sessionId: string, source: string, text: string): InboxItem {
    const r = this.db
      .prepare('INSERT INTO inbox (session_id, created_at, source, text) VALUES (?, ?, ?, ?) RETURNING *')
      .get(sessionId, this.saveTime(), source, this.blank.text(text)) as Record<string, any>;
    return { id: Number(r.id), sessionId: r.session_id, createdAt: Number(r.created_at), source: r.source, text: r.text };
  }

  /** Whether a session's inbox ever held an item from this source, delivered or not. */
  hadInbox(sessionId: string, source: string): boolean {
    return this.db.prepare('SELECT 1 FROM inbox WHERE session_id = ? AND source = ? LIMIT 1').get(sessionId, source) !== undefined;
  }

  undeliveredInbox(sessionId: string): InboxItem[] {
    return (this.db.prepare('SELECT * FROM inbox WHERE session_id = ? AND delivered_at IS NULL ORDER BY id').all(sessionId) as Record<string, any>[])
      .map((r) => ({ id: Number(r.id), sessionId: r.session_id, createdAt: Number(r.created_at), source: r.source, text: r.text }));
  }

  /**
   * Tells a session that a question Ledung asked about its call is still open (issue #816). It goes when the question is
   * answered or withdrawn: delivered beside the answer, "still waiting, don't retry" made a manager stop.
   */
  addOpenQuestionNotice(sessionId: string, questionId: number, text: string): InboxItem {
    return this.addInbox(sessionId, openQuestionSource(questionId), text);
  }

  /** A question was answered or withdrawn: its draft goes, and its notice still waiting in an inbox. */
  private questionClosed(id: number): void {
    this.dropRequestDraft(id);
    this.db.prepare('DELETE FROM inbox WHERE source = ? AND delivered_at IS NULL').run(openQuestionSource(id));
  }

  /** Rewrites a waiting inbox item, e.g. the note after a compact once its outcome is known. */
  setInboxText(id: number, text: string): void {
    this.db.prepare('UPDATE inbox SET text = ? WHERE id = ? AND delivered_at IS NULL').run(this.blank.text(text), id);
  }

  /** Removes waiting inbox items (a note that a newer one replaces). */
  dropInbox(ids: number[]): void {
    for (const id of ids) this.db.prepare('DELETE FROM inbox WHERE id = ? AND delivered_at IS NULL').run(id);
  }

  /** Hands a session's waiting inbox items to another, in their order (issue #514: a fresh manager gets a dead one's). */
  moveInbox(fromId: string, toId: string): number {
    return Number(this.db.prepare('UPDATE inbox SET session_id = ? WHERE session_id = ? AND delivered_at IS NULL').run(toId, fromId).changes);
  }

  /** Inbox items handed to a session after `since` (ms), in their order: what failed resumes took (#810). */
  inboxDeliveredAfter(sessionId: string, since: number): InboxItem[] {
    return (this.db.prepare('SELECT * FROM inbox WHERE session_id = ? AND delivered_at IS NOT NULL AND delivered_at > ? ORDER BY id').all(sessionId, since) as Record<string, any>[])
      .map((r) => ({ id: Number(r.id), sessionId: r.session_id, createdAt: Number(r.created_at), source: r.source, text: r.text }));
  }

  /**
   * The session's last message from Claude (its words or a turn's result), the last point its conversation was read
   * (#810). Not an error result: a resume Claude Code refused for want of the conversation gives one, with nothing read.
   */
  lastReadPoint(sessionId: string): { id: number; at: number } | null {
    const r = this.db.prepare(`SELECT id, at FROM messages WHERE session_id = ? AND kind = 'sdk' AND (data LIKE '{"type":"assistant"%' OR (data LIKE '{"type":"result"%' AND json_extract(data, '$.is_error') IS NOT 1)) ORDER BY id DESC LIMIT 1`).get(sessionId) as Row | undefined;
    return r ? { id: Number(r.id), at: Number(r.at) } : null;
  }

  /** The person's own messages in a session's history after message `afterId` (not Ledung's deliveries), oldest first (#810). */
  personMessagesAfter(sessionId: string, afterId: number): StoredMessage[] {
    return this.db.prepare(`SELECT * FROM messages WHERE session_id = ? AND id > ? AND kind = 'user' ORDER BY id`).all(sessionId, afterId).map(toMessage)
      .filter((m) => !m.data?.from);
  }

  markInboxDelivered(ids: number[]): void {
    const now = Date.now();
    for (const id of ids) this.db.prepare('UPDATE inbox SET delivered_at = ? WHERE id = ?').run(now, id);
  }

  getQuestion(id: number): QuestionInfo | undefined {
    const r = this.db.prepare('SELECT * FROM questions WHERE id = ?').get(id);
    return r ? this.withOriginal(toQuestion(r)) : undefined;
  }

  /** A session's questions answered since `since`, without their stored context: cheap enough for every tool call (issue #104). */
  answeredSince(sessionId: string, since: number): QuestionInfo[] {
    return this.db.prepare(`SELECT * FROM questions WHERE session_id = ? AND status = 'answered' AND answered_at > ? ORDER BY answered_at DESC`)
      .all(sessionId, since).map((r) => toQuestion({ ...(r as Row), earlier: null, sources: null }));
  }

  /** Every question answered since `since`, newest first, without its stored context: waiting_for_you's answered window (issue #338). */
  answeredAfter(since: number): QuestionInfo[] {
    return this.db.prepare(`SELECT * FROM questions WHERE status = 'answered' AND answered_at > ? ORDER BY answered_at DESC, id DESC`)
      .all(since).map((r) => toQuestion({ ...(r as Row), earlier: null, sources: null }));
  }

  /**
   * Records a call the auto mode classifier refused (issue #548) and counts it on the session. Records older than
   * 30 days go at the same time: the list is for what happened lately, and a refused Write can carry a whole file.
   */
  addRefusedCall(sessionId: string, toolUseId: string, refusal: RefusalDetails, at = Date.now()): StoredRefusedCall {
    this.db.prepare('DELETE FROM refused_calls WHERE at < ?').run(at - REFUSED_CALLS_KEPT_MS);
    const r = this.db.prepare('INSERT INTO refused_calls (session_id, tool_use_id, at, refusal) VALUES (?, ?, ?, ?)').run(sessionId, toolUseId, at, JSON.stringify(refusal));
    this.db.prepare('UPDATE sessions SET refused_calls = refused_calls + 1 WHERE id = ?').run(sessionId);
    return { id: Number(r.lastInsertRowid), sessionId, toolUseId, at, refusal, state: 'pending', questionId: null };
  }

  /** A session's refused calls (issue #548), newest first; `states` narrows them. */
  refusedCalls(sessionId: string, states?: StoredRefusedCall['state'][], limit = 200): StoredRefusedCall[] {
    const where = states?.length ? ` AND state IN (${states.map(() => '?').join(', ')})` : '';
    return (this.db.prepare(`SELECT * FROM refused_calls WHERE session_id = ?${where} ORDER BY at DESC, id DESC LIMIT ?`).all(sessionId, ...(states ?? []), limit) as Row[])
      .map((r) => ({ id: Number(r.id), sessionId: r.session_id, toolUseId: r.tool_use_id, at: Number(r.at), refusal: JSON.parse(r.refusal), state: r.state, questionId: r.question_id == null ? null : Number(r.question_id) }));
  }

  /** Whether this refusal (its tool call's id) is recorded already: a replayed stream line records nothing new. */
  refusedCallKnown(sessionId: string, toolUseId: string): boolean {
    return this.db.prepare('SELECT 1 FROM refused_calls WHERE session_id = ? AND tool_use_id = ?').get(sessionId, toolUseId) !== undefined;
  }

  /** Moves refused calls on (issue #548): passed, ran, or asked as a question. */
  setRefusedCallState(ids: number[], state: StoredRefusedCall['state'], questionId: number | null = null): void {
    const set = this.db.prepare('UPDATE refused_calls SET state = ?, question_id = COALESCE(?, question_id) WHERE id = ?');
    for (const id of ids) set.run(state, questionId, id);
  }

  /** Rewrites a question's stored details (issue #548: a refusal question marked as moved on). */
  setQuestionDetails(id: number, details: QuestionDetails): void {
    this.db.prepare('UPDATE questions SET details = ? WHERE id = ?').run(JSON.stringify(details), id);
  }

  /**
   * A session's questions about an auto mode classifier refusal (issue #104), open ones first (oldest first), then
   * the rest newest first, without their stored context: read when a refusal comes in (issue #232). The match on
   * the stored details only narrows the read; the caller still checks each one is a refusal.
   */
  refusalQuestions(sessionId: string): QuestionInfo[] {
    return this.db.prepare(`SELECT * FROM questions WHERE session_id = ? AND details LIKE '%"refusal"%'
      ORDER BY status = 'open' DESC, CASE WHEN status = 'open' THEN asked_at END ASC, COALESCE(answered_at, asked_at) DESC`)
      .all(sessionId).map((r) => toQuestion({ ...(r as Row), earlier: null, sources: null }));
  }

  /**
   * The hashes of the file copies any question names: its screenshots or review evidence, a container's (issue #122)
   * or, since issue #306, any project's.
   */
  keptCopyRefs(): Set<string> {
    const rows = this.db.prepare(`SELECT details, shots FROM questions WHERE details LIKE '%container:%' OR shots LIKE '%container:%' OR details LIKE '%kept:%' OR shots LIKE '%kept:%'`)
      .all() as { details: string | null; shots: string | null }[];
    const refs = new Set<string>();
    for (const r of rows) for (const m of `${r.details ?? ''} ${r.shots ?? ''}`.matchAll(COPY_REFS)) refs.add(m[1]!);
    return refs;
  }

  /**
   * Waiting for you history (issue #306): per project, the `perProject` most recently answered questions and as many
   * withdrawn ones, and every closed question since `since` besides, newest first. A question's project is its asking
   * session's, as the page groups them. Light (lightQuestion): the page reads them when Waiting for you opens, not with
   * every page load, and asks for one whole when it is opened (code review of PR #307: a busy Ledung closes about 95
   * questions a day, so 30 days is some 2,800 questions).
   */
  questionHistory(perProject: number, since: number): QuestionInfo[] {
    // Ranked by id and time alone, then each row read by its id: sorting whole rows, kept conversations and all, held
    // Ledung for 0.3 s with 3,500 questions (issue #922).
    const found = this.db.prepare(`SELECT id FROM (
        SELECT q.id AS id, COALESCE(q.answered_at, q.asked_at) AS closed,
          ROW_NUMBER() OVER (PARTITION BY s.project, q.status = 'answered' ORDER BY COALESCE(q.answered_at, q.asked_at) DESC, q.id DESC) AS place
        FROM questions q LEFT JOIN sessions s ON s.id = q.session_id WHERE q.status != 'open')
      WHERE place <= ? OR closed >= ? ORDER BY closed DESC, id DESC`).all(perProject, since) as { id: number }[];
    const one = this.db.prepare(`SELECT ${LIGHT_COLUMNS} FROM questions WHERE id = ?`);
    return found.map(({ id }) => lightQuestion(toQuestion(one.get(id)!)));
  }

  /**
   * Open questions (oldest first), then the `recent` most recently closed ones. `refs` false leaves out the original,
   * the kept conversation and the attached sources, for Ledung's own reads that never show them and run on every
   * manager Bash call (review of PR #373, finding 3).
   */
  listQuestions(recent = 50, refs = true): QuestionInfo[] {
    const read = (r: Row) => toQuestion(refs ? r : { ...r, earlier: null, sources: null });
    const open = this.db.prepare(`SELECT * FROM questions WHERE status = 'open' ORDER BY asked_at`).all().map(read);
    const closed = this.db
      // The newest found by id first, so only those rows are read whole (issue #922).
      .prepare(`SELECT * FROM questions WHERE id IN (SELECT id FROM questions WHERE status != 'open' ORDER BY COALESCE(answered_at, asked_at) DESC LIMIT ?)
        ORDER BY COALESCE(answered_at, asked_at) DESC`)
      .all(recent)
      .map(read);
    return refs ? [...open, ...closed].map((q) => this.withOriginal(q)) : [...open, ...closed];
  }

  // --- Side chats (issue #575, docs/steps/side-chat.md) -----------------------------------------------------------

  /** A question's side chat, or undefined when none was started. */
  sideChat(questionId: number): SideChatRow | undefined {
    const r = this.db.prepare('SELECT * FROM side_chats WHERE question_id = ?').get(questionId) as Record<string, any> | undefined;
    return r ? {
      questionId: Number(r.question_id), askerId: r.asker_id, conversation: r.conversation ?? null, forkAt: r.fork_at ?? null, forkId: r.fork_id ?? null,
      status: r.status === 'ended' ? 'ended' : 'open', error: r.error ?? null, createdAt: Number(r.created_at), endedAt: r.ended_at == null ? null : Number(r.ended_at),
    } : undefined;
  }

  /** Starts a question's side chat; false when it has one already (one per question, ever: #575 check 10). */
  createSideChat(c: { questionId: number; askerId: string; conversation: string | null; forkAt: string | null }): boolean {
    const r = this.db.prepare('INSERT OR IGNORE INTO side_chats (question_id, asker_id, conversation, fork_at, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(c.questionId, c.askerId, c.conversation, c.forkAt, Date.now());
    return Number(r.changes) === 1;
  }

  /** The fork's own conversation, once Claude Code has started it; null again when that start failed and another is tried. */
  setSideChatFork(questionId: number, forkId: string | null): void {
    this.db.prepare('UPDATE side_chats SET fork_id = ? WHERE question_id = ?').run(forkId, questionId);
  }

  /** Where the side chat forked from after all (issue #781): the asker's current state when the moment can't be found. */
  setSideChatStart(questionId: number, conversation: string, forkAt: string | null): void {
    this.db.prepare('UPDATE side_chats SET conversation = ?, fork_at = ? WHERE question_id = ?').run(conversation, forkAt, questionId);
  }

  // --- Question snapshots (issue #781) ---------------------------------------------------------------------------

  /** Notes a snapshot about to be made; false when the question has one already. */
  addQuestionSnapshot(s: { questionId: number; askerId: string; snapshotId: string; forkAt: string }): boolean {
    const r = this.db.prepare('INSERT OR IGNORE INTO question_snapshots (question_id, asker_id, snapshot_id, fork_at, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(s.questionId, s.askerId, s.snapshotId, s.forkAt, Date.now());
    return Number(r.changes) === 1;
  }

  /** The copy is made. */
  setQuestionSnapshotReady(questionId: number): void {
    this.db.prepare(`UPDATE question_snapshots SET status = 'ready' WHERE question_id = ?`).run(questionId);
  }

  questionSnapshot(questionId: number): QuestionSnapshotRow | undefined {
    const r = this.db.prepare('SELECT * FROM question_snapshots WHERE question_id = ?').get(questionId) as Record<string, any> | undefined;
    return r ? snapshotRow(r) : undefined;
  }

  questionSnapshots(): QuestionSnapshotRow[] {
    return (this.db.prepare('SELECT * FROM question_snapshots ORDER BY question_id').all() as Record<string, any>[]).map(snapshotRow);
  }

  dropQuestionSnapshot(questionId: number): void {
    this.db.prepare('DELETE FROM question_snapshots WHERE question_id = ?').run(questionId);
  }

  /** Ends a side chat; true when it was open. */
  endSideChat(questionId: number): boolean {
    const r = this.db.prepare(`UPDATE side_chats SET status = 'ended', ended_at = ? WHERE question_id = ? AND status = 'open'`).run(Date.now(), questionId);
    return Number(r.changes) === 1;
  }

  /** Open side chats on a session's questions: ended when it is archived. */
  openSideChatsOf(askerId: string): number[] {
    return (this.db.prepare(`SELECT question_id FROM side_chats WHERE asker_id = ? AND status = 'open'`).all(askerId) as { question_id: number }[]).map((r) => Number(r.question_id));
  }

  addSideChatMessage(questionId: number, kind: SideChatMessage['kind'], text: string): SideChatMessage {
    const at = Date.now();
    const shown = this.blank.text(text);
    const r = this.db.prepare('INSERT INTO side_chat_messages (question_id, at, kind, text) VALUES (?, ?, ?, ?) RETURNING id').get(questionId, at, kind, shown) as { id: number };
    return { id: Number(r.id), at, kind, text: shown };
  }

  sideChatMessages(questionId: number): SideChatMessage[] {
    return (this.db.prepare('SELECT * FROM side_chat_messages WHERE question_id = ? ORDER BY id').all(questionId) as Record<string, any>[])
      .map((r) => ({ id: Number(r.id), at: Number(r.at), kind: r.kind, text: r.text }));
  }

  /**
   * A session's stored messages around its marker for question `questionId`, oldest first: what the fork point is looked
   * for in (side-chat.ts forkPoint). Empty when there is no marker (a question Ledung wrote for it, or one of a cleared history).
   */
  messagesAroundQuestion(sessionId: string, questionId: number, span = 200): StoredMessage[] {
    const marker = this.db.prepare(`SELECT id FROM messages WHERE session_id = ? AND kind = 'question' AND json_extract(data, '$.questionId') = ? ORDER BY id DESC LIMIT 1`)
      .get(sessionId, questionId) as { id: number } | undefined;
    if (!marker) return [];
    return this.db.prepare('SELECT * FROM messages WHERE session_id = ? AND id BETWEEN ? AND ? ORDER BY id')
      .all(sessionId, Number(marker.id) - span, Number(marker.id) + span).map(toMessage);
  }

  /**
   * Records an answer. `forwardedFrom`: the answer is the user's answer to that question, passed on
   * verbatim by a manager. `here`: the user answered on this computer, not through the public name (issue #263).
   * Returns false if the question was no longer open.
   */
  /** answered_at is a save time (saveTime), so a new manager gets answers and messages in the order they came (#810). */
  answerQuestion(id: number, answer: string, by: string, forwardedFrom: number | null = null, here = false, parts: AnswerParts | null = null): boolean {
    const r = this.db
      .prepare(`UPDATE questions SET status = 'answered', answer = ?, answered_at = ?, answered_by = ?, forwarded_from = ?, answered_here = ?, answer_parts = ? WHERE id = ? AND status = 'open'`)
      .run(this.blank.text(answer), this.saveTime(), by, forwardedFrom, here ? 1 : 0, parts ? this.json(parts) : null, id);
    if (Number(r.changes) === 1) this.questionClosed(id);
    return Number(r.changes) === 1;
  }

  // --- Request drafts (issue #502, D4) ------------------------------------------------------------------------

  /** The person's draft of an open request, as the page left it; blanked like everything stored. Null: none. */
  requestDraft(questionId: number): { data: unknown; at: number } | null {
    const r = this.db.prepare('SELECT data, at FROM request_drafts WHERE question_id = ?').get(questionId) as { data: string; at: number } | undefined;
    return r ? { data: JSON.parse(r.data), at: Number(r.at) } : null;
  }

  /**
   * Keeps the draft of an open request and returns its new version (its time, always later than the one it replaces);
   * false when the question is not open any more (nothing kept). With `base`, the version the page read (null: none
   * yet), it is kept only over that version, else 'stale' and nothing changes: a page left open on one device must
   * never save its old copy over what another device did since (acceptance round 2).
   */
  saveRequestDraft(questionId: number, data: unknown, base?: number | null, now = Date.now()): number | false | 'stale' {
    const open = this.db.prepare(`SELECT 1 FROM questions WHERE id = ? AND status = 'open'`).get(questionId);
    if (!open) return false;
    const prev = this.db.prepare('SELECT at FROM request_drafts WHERE question_id = ?').get(questionId) as { at: number } | undefined;
    if (base !== undefined && (prev ? Number(prev.at) : null) !== base) return 'stale';
    const at = prev ? Math.max(now, Number(prev.at) + 1) : now;
    this.db.prepare('INSERT INTO request_drafts (question_id, data, at) VALUES (?, ?, ?) ON CONFLICT(question_id) DO UPDATE SET data = excluded.data, at = excluded.at')
      .run(questionId, this.json(data), at);
    return at;
  }

  dropRequestDraft(questionId: number): void {
    this.db.prepare('DELETE FROM request_drafts WHERE question_id = ?').run(questionId);
  }

  // --- Allow always (issue #225) -------------------------------------------------------------------------------

  /**
   * Records a refused call the person allowed always: the exact command, trimmed, for the project. Blanked like the
   * question it came from, so a locked secret's value is kept nowhere. The same command allowed again keeps its first
   * record, except that a later sensitive allow marks it sensitive.
   */
  addAllowedCall(c: Omit<AllowedCall, 'id' | 'createdAt'>): AllowedCall {
    const command = this.blank.text(c.command.trim());
    this.db.prepare(`INSERT INTO allowed_calls (project, tool_name, command, sensitive, allowed_by, question_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (project, tool_name, command) DO UPDATE SET sensitive = MAX(sensitive, excluded.sensitive)`)
      .run(c.project, c.toolName, command, c.sensitive ? 1 : 0, c.allowedBy, c.questionId, Date.now());
    return toAllowedCall(this.db.prepare('SELECT * FROM allowed_calls WHERE project = ? AND tool_name = ? AND command = ?').get(c.project, c.toolName, command) as Row);
  }

  /** A project's always-allowed calls, newest first. */
  allowedCalls(project: string): AllowedCall[] {
    return this.db.prepare('SELECT * FROM allowed_calls WHERE project = ? ORDER BY created_at DESC, id DESC').all(project).map((r) => toAllowedCall(r as Row));
  }

  /**
   * The rule that allows exactly this command in this project, if any: the same tool and the same command, trimmed,
   * nothing more. No prefix, no wildcard: a changed argument, a pipe or a chained command is another command.
   */
  allowedCall(project: string, toolName: string, command: string): AllowedCall | null {
    const r = this.db.prepare('SELECT * FROM allowed_calls WHERE project = ? AND tool_name = ? AND command = ?')
      .get(project, toolName, this.blank.text(command.trim())) as Row | undefined;
    return r ? toAllowedCall(r) : null;
  }

  /** Removes one, from the project's settings; false when it is not that project's (or gone already). */
  removeAllowedCall(project: string, id: number): boolean {
    return Number(this.db.prepare('DELETE FROM allowed_calls WHERE id = ? AND project = ?').run(id, project).changes) === 1;
  }

  // --- Other trackers (issue #513 part 3) ----------------------------------------------------------------------

  /** A project's tracker write tools, the ones still to be asked first, then by name. */
  trackerTools(project: string): TrackerToolInfo[] {
    return this.db.prepare('SELECT * FROM tracker_tools WHERE project = ? ORDER BY answered, label').all(project).map((r) => toTrackerTool(r as Row));
  }

  trackerTool(project: string, tool: string): TrackerToolInfo | null {
    const r = this.db.prepare('SELECT * FROM tracker_tools WHERE project = ? AND tool = ?').get(project, tool) as Row | undefined;
    return r ? toTrackerTool(r) : null;
  }

  /**
   * A write tool's first call in a project: it waits for the person's choice of field. One already known keeps its
   * answer; one still waiting adds the fields this call had. True when it is new (the project's badge appears).
   */
  noteTrackerTool(project: string, tool: string, label: string, fields: string[]): boolean {
    const known = this.trackerTool(project, tool);
    if (known) {
      const more = fields.filter((f) => !known.fields.includes(f));
      if (!known.answered && more.length) this.db.prepare('UPDATE tracker_tools SET fields = ? WHERE project = ? AND tool = ?').run(JSON.stringify([...known.fields, ...more].slice(0, 50)), project, tool);
      return false;
    }
    this.db.prepare('INSERT INTO tracker_tools (project, tool, label, fields, at) VALUES (?, ?, ?, ?, ?)').run(project, tool, label, JSON.stringify(fields.slice(0, 50)), Date.now());
    return true;
  }

  /** The person's choice for a tool: a field it offered, or null for None. False when the project has no such tool. */
  setTrackerField(project: string, tool: string, field: string | null): boolean {
    return Number(this.db.prepare('UPDATE tracker_tools SET field = ?, answered = 1 WHERE project = ? AND tool = ?').run(field, project, tool).changes) === 1;
  }

  /** A write that went out; posts older than 30 days go at the same time (the Outbox keeps 30 days). */
  addTrackerPost(p: TrackerPost, at = Date.now()): void {
    this.db.prepare(`INSERT INTO tracker_posts (at, project, session_id, run, server, tool, target, url, signed, body_hash, ok, listed)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(at, p.project, p.sessionId, p.run, p.server, p.tool, p.target, p.url, p.signed ? 1 : 0, p.bodyHash, p.ok ? 1 : 0, p.listed ? 1 : 0);
    this.db.prepare('DELETE FROM tracker_posts WHERE at < ?').run(at - 30 * 24 * 3600 * 1000);
  }

  /**
   * The same tool, target and body went out from the project since `since`: a repeat, not signed again. A call that
   * failed doesn't count, so trying it again is signed.
   */
  trackerRepeat(project: string, tool: string, target: string, hash: string, since: number): boolean {
    return !!this.db.prepare('SELECT 1 FROM tracker_posts WHERE project = ? AND tool = ? AND target = ? AND body_hash = ? AND ok = 1 AND at >= ? LIMIT 1').get(project, tool, target, hash, since);
  }

  /** A project's recorded tracker writes, newest first (the Outbox in part 4). */
  trackerPosts(project: string, limit = 200): (TrackerPost & { at: number })[] {
    return (this.db.prepare('SELECT * FROM tracker_posts WHERE project = ? AND listed = 1 ORDER BY at DESC, id DESC LIMIT ?').all(project, limit) as Row[]).map((r) => ({
      at: Number(r.at), project: r.project, sessionId: r.session_id, run: r.run ?? null, server: r.server, tool: r.tool, target: r.target,
      url: r.url ?? null, signed: r.signed === 1, bodyHash: r.body_hash ?? null, ok: r.ok === 1, listed: true,
    }));
  }

  /** The user answered this question on this computer (issue #263); false for any other answer. */
  answeredHere(id: number): boolean {
    const r = this.db.prepare('SELECT answered_here FROM questions WHERE id = ?').get(id) as { answered_here: number } | undefined;
    return r?.answered_here === 1;
  }

  /** Takes up the user's word `word` for `action` in this session (issue #263): true the first time only. */
  useWord(sessionId: string, word: string, action: string): boolean {
    const r = this.db.prepare('INSERT OR IGNORE INTO words_used (session_id, word, action, used_at) VALUES (?, ?, ?, ?)').run(sessionId, word, action, Date.now());
    return Number(r.changes) === 1;
  }

  /** The open question a manager asked about this permission request, if any (issue #51). */
  openQuestionAboutRequest(requestId: string): QuestionInfo | undefined {
    const r = this.db.prepare(`SELECT * FROM questions WHERE about_request = ? AND status = 'open'`).get(requestId);
    return r ? toQuestion(r) : undefined;
  }

  /** Returns false if the question was no longer open. */
  withdrawQuestion(id: number, reason: string): boolean {
    const r = this.db
      .prepare(`UPDATE questions SET status = 'withdrawn', withdrawn_reason = ?, answered_at = ? WHERE id = ? AND status = 'open'`)
      .run(reason, Date.now(), id);
    if (Number(r.changes) === 1) this.questionClosed(id);
    return Number(r.changes) === 1;
  }

  /** Answers that haven't reached their session yet, oldest first. */
  undeliveredAnswers(sessionId: string): QuestionInfo[] {
    return this.db
      .prepare(`SELECT * FROM questions WHERE session_id = ? AND status = 'answered' AND delivered_at IS NULL ORDER BY answered_at`)
      .all(sessionId)
      .map(toQuestion);
  }

  /**
   * A session's answered questions whose answers it may never have read (#810, code review): answered after `since`
   * (its last reply), delivered or not, and any still waiting. Oldest first.
   */
  answersAfter(sessionId: string, since: number): QuestionInfo[] {
    return this.db
      .prepare(`SELECT * FROM questions WHERE session_id = ? AND status = 'answered' AND (answered_at > ? OR delivered_at IS NULL) ORDER BY answered_at, id`)
      .all(sessionId, since)
      .map(toQuestion);
  }

  /**
   * A replaced manager's open questions go to the one in its place (#810, code review): those it asked, and those
   * addressed to it. Returns the ids moved.
   */
  moveOpenQuestions(fromId: string, toId: string): number[] {
    const ids = (this.db.prepare(`SELECT id FROM questions WHERE status = 'open' AND (session_id = ? OR addressed_to = ?) ORDER BY id`).all(fromId, fromId) as { id: number }[]).map((r) => Number(r.id));
    this.db.prepare(`UPDATE questions SET session_id = ? WHERE status = 'open' AND session_id = ?`).run(toId, fromId);
    this.db.prepare(`UPDATE questions SET addressed_to = ? WHERE status = 'open' AND addressed_to = ?`).run(toId, fromId);
    return ids;
  }

  markDelivered(ids: number[]): void {
    const now = Date.now();
    for (const id of ids) this.db.prepare('UPDATE questions SET delivered_at = ? WHERE id = ?').run(now, id);
  }

  createPermission(
    p: Pick<PermissionInfo, 'id' | 'sessionId' | 'toolName' | 'input' | 'title' | 'reason'> &
      { requestId?: string | null; addressedTo?: string; sensitive?: string | null; choices?: PermissionChoices },
  ): PermissionInfo {
    this.db
      .prepare('INSERT INTO permissions (id, session_id, at, tool_name, input, title, reason, status, request_id, addressed_to, sensitive, choices) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(p.id, p.sessionId, Date.now(), p.toolName, this.json(p.input), p.title && this.blank.text(p.title), p.reason && this.blank.text(p.reason), 'pending', p.requestId ?? null, p.addressedTo ?? 'user', p.sensitive ?? null, p.choices ? JSON.stringify(p.choices) : null);
    return this.getPermission(p.id)!;
  }

  addGrant(sessionId: string, toolName: string, ruleContent: string | undefined, grantedBy: string): void {
    this.db
      .prepare('INSERT INTO grants (session_id, tool_name, rule_content, granted_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(sessionId, toolName, ruleContent ?? null, grantedBy, Date.now());
  }

  grants(sessionId: string): { toolName: string; ruleContent?: string; grantedBy: string; id: number; createdAt: number }[] {
    return (this.db.prepare('SELECT * FROM grants WHERE session_id = ? ORDER BY id').all(sessionId) as Record<string, any>[]).map((r) => ({
      id: Number(r.id), toolName: r.tool_name, ruleContent: r.rule_content ?? undefined, grantedBy: r.granted_by, createdAt: Number(r.created_at),
    }));
  }

  grantInfos(sessionId: string): GrantInfo[] {
    return this.grants(sessionId).map((g) => ({
      id: g.id, sessionId, rule: g.ruleContent ? `${g.toolName}(${g.ruleContent})` : g.toolName, grantedBy: g.grantedBy, createdAt: g.createdAt,
    }));
  }

  /** A request still waiting, by Claude Code's request id: how a request re-sent after a restart is recognised. */
  pendingPermissionByRequest(sessionId: string, requestId: string): PermissionInfo | undefined {
    const r = this.db
      .prepare(`${PERMISSION_ROWS} WHERE session_id = ? AND request_id = ? AND status = 'pending'`)
      .get(sessionId, requestId);
    return r ? toPermission(r) : undefined;
  }

  /** Withdraws the session's requests that are still waiting (it ended). Returns their ids. */
  cancelPendingPermissions(sessionId: string, reason: string): string[] {
    const rows = this.db.prepare(`SELECT id FROM permissions WHERE session_id = ? AND status = 'pending'`).all(sessionId) as { id: string }[];
    this.db
      .prepare(`UPDATE permissions SET status = 'cancelled', decided_by = 'ledung', decided_at = ?, message = ? WHERE session_id = ? AND status = 'pending'`)
      .run(Date.now(), reason, sessionId);
    return rows.map((r) => r.id);
  }

  getPermission(id: string): PermissionInfo | undefined {
    const r = this.db.prepare(`${PERMISSION_ROWS} WHERE id = ?`).get(id);
    return r ? toPermission(r) : undefined;
  }

  pendingPermissions(): PermissionInfo[] {
    return this.db.prepare(`${PERMISSION_ROWS} WHERE status = 'pending' ORDER BY at`).all().map(toPermission);
  }

  /**
   * Keeps a sensitive prompt's explanation (issue #730), with locked secrets' values blanked as everything kept is.
   * `only`: written only while the stored one is in that state (null: none yet), so it is made once per prompt.
   */
  setPermissionExplanation(id: string, explanation: PermissionExplanation, only?: PermissionExplanation['state'] | null): boolean {
    return this.setExplanation('permissions', id, explanation, only);
  }

  /** The same for a question about a call (issue #891). */
  setQuestionExplanation(id: number, explanation: PermissionExplanation, only?: PermissionExplanation['state'] | null): boolean {
    return this.setExplanation('questions', id, explanation, only);
  }

  private setExplanation(table: 'permissions' | 'questions', id: string | number, explanation: PermissionExplanation, only?: PermissionExplanation['state'] | null): boolean {
    const json = this.json(explanation);
    const result = only === undefined
      ? this.db.prepare(`UPDATE ${table} SET explanation = ? WHERE id = ?`).run(json, id)
      : only === null
        ? this.db.prepare(`UPDATE ${table} SET explanation = ? WHERE id = ? AND explanation IS NULL`).run(json, id)
        : this.db.prepare(`UPDATE ${table} SET explanation = ? WHERE id = ? AND json_extract(explanation, '$.state') = ?`).run(json, id, only);
    return Number(result.changes) === 1;
  }

  /** The questions whose explanation is still being written: at a start, those a restart cut off (issue #891). */
  questionsBeingExplained(): QuestionInfo[] {
    return this.db.prepare(`SELECT * FROM questions WHERE explanation IS NOT NULL AND json_extract(explanation, '$.state') = 'writing' ORDER BY id`).all().map(toQuestion);
  }

  /** Records a decision. Returns false if the request was no longer pending. */
  decidePermission(
    id: string, status: Exclude<PermissionStatus, 'pending'>, decidedBy: string, message: string | null, scope: 'once' | 'session' | null = null,
  ): boolean {
    const result = this.db
      .prepare(`UPDATE permissions SET status = ?, decided_by = ?, decided_at = ?, message = ?, scope = ? WHERE id = ? AND status = 'pending'`)
      .run(status, decidedBy, Date.now(), message, scope, id);
    return Number(result.changes) === 1;
  }

  /** Away mode's decision on a manager's sensitive call (issue #35). */
  addAwayRecord(r: Omit<AwayRecord, 'id'>): void {
    this.db.prepare('INSERT INTO away_log (at, session_id, kind, command, pr, repo, floors, allowed, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(r.at, r.sessionId, r.kind, r.command, r.pr, r.repo, JSON.stringify(r.floors), r.allowed ? 1 : 0, r.reason);
  }

  awayRecords(sessionId: string, since: number): AwayRecord[] {
    return (this.db.prepare('SELECT * FROM away_log WHERE session_id = ? AND at >= ? ORDER BY id').all(sessionId, since) as Record<string, any>[]).map((r) => ({
      id: Number(r.id), at: Number(r.at), sessionId: r.session_id, kind: r.kind, command: r.command, pr: r.pr === null ? null : Number(r.pr),
      repo: r.repo ?? null, floors: JSON.parse(r.floors), allowed: r.allowed === 1 || r.allowed === 1n, reason: r.reason,
    }));
  }

  // ------------------------------------------------------------ orders on record (issue #105)

  /** `tool` null or absent: a shell order (issue #736). `status`: open when the person confirmed the exact command, waiting (proposed) when they still must (issue #105). */
  addOrder(o: Omit<OrderInfo, 'id' | 'project' | 'status' | 'statusAt' | 'note' | 'runs' | 'lastRunAt' | 'keepQuestion' | 'tool'> & { tool?: string | null }, status: 'open' | 'waiting'): OrderInfo {
    const r = this.db.prepare(`INSERT INTO orders (manager_id, session_id, tool, command, match, until, source_kind, source_ref, words, words_at, created_at, away_since, status, status_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
      .get(o.managerId, o.sessionId || null, o.tool ?? null, o.command, o.match, o.until, o.source.kind,
        o.source.kind === 'question' ? o.source.questionId : o.source.messageId, o.words, o.wordsAt, o.createdAt, o.awaySince, status, o.createdAt) as { id: number };
    return this.getOrder(Number(r.id))!;
  }

  /** The order a question's answer is the source of, if any: a question that confirmed a command backs one order. */
  orderFromQuestion(questionId: number): number | undefined {
    const r = this.db.prepare(`SELECT id FROM orders WHERE source_kind = 'question' AND source_ref = ? ORDER BY id LIMIT 1`).get(questionId) as { id: number | bigint } | undefined;
    return r ? Number(r.id) : undefined;
  }

  /** Every order a question's answer is the source of: one per command it confirmed (issue #815). */
  ordersFromQuestion(questionId: number): OrderInfo[] {
    return (this.db.prepare(`${ORDERS} WHERE o.source_kind = 'question' AND o.source_ref = ? ORDER BY o.id`).all(questionId) as Record<string, any>[]).map(toOrder);
  }

  /** The session an order went to, once start_session has made it, or it was handed on (issue #815). */
  setOrderSession(id: number, sessionId: string): void {
    this.db.prepare('UPDATE orders SET session_id = ? WHERE id = ?').run(sessionId, id);
  }

  /** An order whose session could not start: it never was. */
  deleteOrder(id: number): void {
    this.db.prepare('DELETE FROM orders WHERE id = ?').run(id);
  }

  getOrder(id: number): OrderInfo | undefined {
    const r = this.db.prepare(`${ORDERS} WHERE o.id = ?`).get(id);
    return r ? toOrder(r as Record<string, any>) : undefined;
  }

  /**
   * Orders that still let their command through (open or refused) in this session, as the manager or the target. Only
   * once the order has its session: one start_session is still starting allows nothing yet (review of PR #107, finding 5).
   */
  ordersInForce(sessionId: string): OrderInfo[] {
    return (this.db.prepare(`${ORDERS} WHERE o.status IN ('open', 'refused') AND o.session_id IS NOT NULL AND (o.manager_id = ? OR o.session_id = ?) ORDER BY o.id`)
      .all(sessionId, sessionId) as Record<string, any>[]).map(toOrder);
  }

  /** Every order not finished, and the finished ones since `since`: what the page is sent. */
  ordersForPage(since: number): OrderInfo[] {
    return (this.db.prepare(`${ORDERS} WHERE o.session_id IS NOT NULL AND (o.status IN ('open', 'refused', 'waiting') OR o.status_at >= ?) ORDER BY o.id DESC LIMIT 200`)
      .all(since) as Record<string, any>[]).map(toOrder);
  }

  /** The orders recorded or run between `from` and `to`: an away period's (issue #105, "After away"). */
  ordersBetween(from: number, to: number): OrderInfo[] {
    return (this.db.prepare(`${ORDERS} WHERE o.session_id IS NOT NULL AND ((o.created_at >= ? AND o.created_at <= ?) OR (o.last_run_at >= ? AND o.last_run_at <= ?)) ORDER BY o.id`)
      .all(from, to, from, to) as Record<string, any>[]).map(toOrder);
  }

  /**
   * Takes a run of an order, atomically, so two calls racing for a once-order can't both run: a once-order stays taken
   * until its run ends (given back when it fails). False when it is no longer in force or already taken.
   */
  takeOrder(id: number, at: number): boolean {
    const r = this.db.prepare(`UPDATE orders SET taken = CASE WHEN until = 'once' THEN 1 ELSE taken END, runs = runs + 1, last_run_at = ?
      WHERE id = ? AND status IN ('open', 'refused') AND (until = 'done' OR taken = 0)`).run(at, id);
    return Number(r.changes) === 1;
  }

  /** Whether a run of the order is under way (a once-order between its allow and its result). */
  orderTaken(id: number): boolean {
    const r = this.db.prepare('SELECT taken FROM orders WHERE id = ?').get(id) as { taken: number | bigint } | undefined;
    return r !== undefined && Number(r.taken) === 1;
  }

  /** Once-orders in force whose run is under way: at a start, their results went to the Ledung that stopped. */
  takenOnceOrders(): number[] {
    return (this.db.prepare(`SELECT id FROM orders WHERE taken = 1 AND until = 'once' AND status IN ('open', 'refused') ORDER BY id`).all() as { id: number | bigint }[]).map((r) => Number(r.id));
  }

  /** The end of a run: a once-order that ran is done; one that failed is given back, with its error. */
  orderRan(id: number, ok: boolean, error: string | null, at: number): void {
    if (ok) {
      this.db.prepare(`UPDATE orders SET status = CASE WHEN until = 'once' THEN 'done' ELSE 'open' END, status_at = ?, note = NULL WHERE id = ? AND status IN ('open', 'refused')`).run(at, id);
    } else {
      this.db.prepare(`UPDATE orders SET taken = 0, note = ? WHERE id = ? AND status IN ('open', 'refused')`).run(error, id);
    }
  }

  /** A change of status, only from one of the statuses in `from`; true when it changed. Back to open gives a once-order its run back. */
  setOrderStatus(id: number, status: OrderStatus, note: string | null, at: number, from: OrderStatus[], keepQuestion?: number | null): boolean {
    const keep = keepQuestion !== undefined ? ', keep_question = ?' : '';
    const r = this.db.prepare(`UPDATE orders SET status = ?, note = ?, status_at = ?${keep}${status === 'open' ? ', taken = 0' : ''}
      WHERE id = ? AND status IN (${from.map(() => '?').join(', ')})`)
      .run(status, note, at, ...(keepQuestion !== undefined ? [keepQuestion] : []), id, ...from);
    return Number(r.changes) === 1;
  }
}

/** Orders with their manager's project (issue #105): kept with the session, so renaming a project moves them too. */
const ORDERS = `SELECT o.*, COALESCE(s.project, '') AS project FROM orders o LEFT JOIN sessions s ON s.id = o.manager_id`;

/** An orders row as the core and the page see it (issue #105). */
function toOrder(r: Record<string, any>): OrderInfo {
  return {
    id: Number(r.id), managerId: r.manager_id, sessionId: r.session_id ?? '', project: r.project, tool: r.tool ?? null, command: r.command,
    match: r.match === 'pattern' ? 'pattern' : 'exact', until: r.until === 'done' ? 'done' : 'once',
    source: r.source_kind === 'question' ? { kind: 'question', questionId: Number(r.source_ref) } : { kind: 'typed', messageId: Number(r.source_ref) },
    words: r.words, wordsAt: Number(r.words_at), createdAt: Number(r.created_at), awaySince: r.away_since === null ? null : Number(r.away_since),
    status: r.status as OrderStatus, statusAt: Number(r.status_at), note: r.note ?? null, runs: Number(r.runs),
    lastRunAt: r.last_run_at === null ? null : Number(r.last_run_at), keepQuestion: r.keep_question === null ? null : Number(r.keep_question),
  };
}

function snapshotRow(r: Record<string, any>): QuestionSnapshotRow {
  return {
    questionId: Number(r.question_id), askerId: String(r.asker_id), snapshotId: String(r.snapshot_id), forkAt: String(r.fork_at),
    status: r.status === 'ready' ? 'ready' : 'pending', createdAt: Number(r.created_at),
  };
}
