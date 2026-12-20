// Orders on record (issue #105): the person's own word, attested by Ledung, allowing one command in a manager and in
// the session it sent the order to. Shared by the core and the page.

/**
 * The same five statuses as the process's GOAL.md "## Standing orders" block (Magto/agent-workflow v126), so the page
 * and the file agree: open, done, refused, waiting on the person's word, dropped.
 */
export type OrderStatus = 'open' | 'done' | 'refused' | 'waiting' | 'dropped';

/** Where the person's words come from: their answer to one of the manager's questions, or what they typed into it. */
export type OrderSource = { kind: 'question'; questionId: number } | { kind: 'typed'; messageId: number };

export interface OrderInfo {
  id: number;
  /** The manager that recorded it; the ordered command is allowed in it too. */
  managerId: string;
  /** The session the order went to with start_session or send_message. */
  sessionId: string;
  project: string;
  /**
   * Null: a shell order, for `command`. Otherwise the full name of the MCP tool it is for (`mcp__<server>__<tool>`,
   * issue #736), and `command` holds the call's arguments as JSON with sorted keys.
   */
  tool: string | null;
  /** The command as ordered (or an MCP call's arguments): exactly this, or a pattern where `*` stands for any text. */
  command: string;
  match: 'exact' | 'pattern';
  /** `once`: until it has run once without failing; `done`: until the manager marks it done. */
  until: 'once' | 'done';
  source: OrderSource;
  /** The person's words, verbatim, as Ledung has them. */
  words: string;
  /** When the person said them. */
  wordsAt: number;
  createdAt: number;
  /** The start of the away period it was recorded in, or null when the person was here. */
  awaySince: number | null;
  status: OrderStatus;
  statusAt: number;
  /** Why it is refused, what the last run's error was, or who dropped it and when. */
  note: string | null;
  runs: number;
  lastRunAt: number | null;
  /** The "keep it?" question asked at the end of an away period, while it waits on the person's word. */
  keepQuestion: number | null;
}

/**
 * A Ledung question about an order (issue #105): `confirm`, a proposed order the person confirms before it is in force
 * (Martin 2026-11-03, Ledung question #1290 "a"); otherwise the end of away asks whether a not-done order stays.
 */
export interface OrderQuestionDetails {
  orderId: number;
  confirm?: boolean;
}

export const KEEP = 'Keep it';
export const DROP = 'Drop it';
export const CONFIRM = 'Confirm order';
export const CANCEL = 'Cancel order';

/**
 * The key of the Confirm order option Ledung adds to a manager's question that carries an order command, when its
 * options have keys. Only that option confirms, with Ledung's words: a label the manager writes can say "No"
 * (review round 2 of PR #107, finding 1).
 */
export const CONFIRM_KEY = 'ok';
/** The answers Ledung's own Confirm order option gives: with plain options, and with keyed ones. */
export const CONFIRM_ANSWERS: readonly string[] = [CONFIRM, `${CONFIRM_KEY} — ${CONFIRM}`];

/** Whether an answer is this option: exactly it, or it with the page's note after it. */
export const picked = (answer: string | null, option: string): boolean => {
  const a = (answer ?? '').trim();
  return a === option || a.startsWith(`${option}\n\nNote: `);
};

/** Whether the order still lets its command through: open, or refused (it may still run once allowed). */
export const inForce = (o: Pick<OrderInfo, 'status'>): boolean => o.status === 'open' || o.status === 'refused';

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** The status as the process's GOAL.md writes it: `open`, `done 07:56`, `refused: <reason>`, … */
export function statusText(o: Pick<OrderInfo, 'status' | 'statusAt' | 'note' | 'keepQuestion'>, userName: string): string {
  switch (o.status) {
    case 'open': return 'open';
    case 'done': return `done ${hhmm(o.statusAt)}`;
    case 'refused': return `refused: ${o.note ?? 'no reason given'}`;
    case 'waiting': return `waiting on your word${o.keepQuestion !== null ? ` (Ledung question #${o.keepQuestion})` : ''}`;
    case 'dropped': return `dropped on ${userName}'s word ${hhmm(o.statusAt)}`;
  }
}

/**
 * What an order lets through, as the page and its questions show it: the command, or an MCP call's tool on the first
 * line and its arguments, laid out, below (issue #736).
 */
export function callText(o: { tool?: string | null; command: string }): string {
  if (!o.tool) return o.command;
  let args = o.command;
  try {
    args = JSON.stringify(JSON.parse(o.command), null, 2);
  } catch {
    // Shown as stored.
  }
  return `${o.tool}\n${args}`;
}

/**
 * An MCP order's reach in words (issue #736); a shell order's keeps its own wording where it is used. Markdown by
 * default, where the name goes in backticks (its `__` would read as bold); `plain` for the page's own text.
 */
export function mcpWhat(o: { tool?: string | null; match: 'exact' | 'pattern' }, plain = false): string {
  const q = plain ? '' : '`';
  return o.match === 'exact'
    ? `exactly this call of the tool ${q}${o.tool}${q}, with exactly these arguments`
    : `calls of the tool ${q}${o.tool}${q} whose arguments match these in full (${q}*${q} in a text value is any text on one line)`;
}

/** Where the words come from, for the page, the note after a call and the session's task. */
export function sourceText(o: Pick<OrderInfo, 'source' | 'wordsAt'>): string {
  return o.source.kind === 'question'
    ? `answer to question #${o.source.questionId}, ${hhmm(o.wordsAt)}`
    // Here or through the public name (issue #765): both count, so the source no longer says "on this computer".
    : `typed to the manager, ${hhmm(o.wordsAt)}`;
}
