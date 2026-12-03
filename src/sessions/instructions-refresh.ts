/**
 * Updated instructions for sessions that already run (issue #546; Simon, 2026-12-03: always automatic, no setting).
 *
 * Claude Code writes an MCP server's instructions into the conversation once, as it first sees the server, and keeps
 * them on resume; a compact or /clear writes them again, from what the running process was launched with (proved in
 * a throwaway Ledung, 2026-12-03: started with A, resumed after a change still held A, a compact gave B; a process
 * reattached after a Ledung restart compacted back to the text it was launched with). So Ledung keeps, per session,
 * the text its conversation holds and the text its process was launched with, and compares them with today's.
 */
import { createHash } from 'node:crypto';

/** Who asks for Ledung's own refresh compact, in the compact's inbox source (`compact:ledung`). Never a session id. */
export const REFRESH_REQUESTER = 'ledung';

/** What Ledung knows of a session's instructions; null: not known (a session from before #546, or not launched since). */
export interface InstructionsState {
  /** The text its conversation holds: from its fresh start, last compact or last clear. */
  held: string | null;
  /** The text its running process was launched with: what a compact or clear brings in. */
  launched: string | null;
  /** The fingerprint of the text Ledung last refreshed it to, or tried to: once per change, never again for the same. */
  acted: string | null;
}

/**
 * none: nothing to do. baseline: a session from before #546; its text becomes the one it holds, and nothing is done
 * (an update that doesn't change the instructions must compact nothing). restart: the process runs with older text,
 * so a compact would bring that back: restart it, keeping its conversation, then compact. compact: compact it now.
 * note: a working session (a run's, or one a manager started) gets the changed lines as a note instead.
 */
export type RefreshAction = 'none' | 'baseline' | 'restart' | 'compact' | 'note';

export function instructionsFingerprint(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

export function refreshAction(state: InstructionsState, current: string, how: 'compact' | 'note'): RefreshAction {
  if (state.held === null) return 'baseline';
  if (state.held === current) return 'none';
  if (state.acted === instructionsFingerprint(current)) return 'none';
  if (how === 'note') return 'note';
  return state.launched === current ? 'compact' : 'restart';
}

export interface InstructionChanges {
  /** Lines that are new or reworded, in today's order. */
  added: string[];
  /** Lines that are gone, in the old order. */
  removed: string[];
}

/** By whole lines, as the instructions are written one rule per line; blank lines don't count. */
export function changedLines(before: string, after: string): InstructionChanges {
  const lines = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean);
  const old = new Set(lines(before));
  const now = new Set(lines(after));
  return { added: [...now].filter((l) => !old.has(l)), removed: [...old].filter((l) => !now.has(l)) };
}

/** The chat shows a few of the changes, each cut short, so a change to many lines (the person's name) doesn't fill it. */
const EVENT_LINE_MAX = 300;
const EVENT_LINES = 5;
/** A note to a working session carries every line whole, up to this much in all. */
const NOTE_MAX = 6000;

function cut(line: string, max: number): string {
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

function section(title: string, lines: string[], lineMax: number, count: number): string {
  const shown = lines.slice(0, count).map((l) => `- ${cut(l, lineMax)}`);
  if (lines.length > count) shown.push(`… and ${lines.length - count} more`);
  return `${title}\n${shown.join('\n')}`;
}

function listed(changes: InstructionChanges, lineMax: number, count: number): string {
  const parts: string[] = [];
  if (changes.added.length) parts.push(section('New or changed:', changes.added, lineMax, count));
  if (changes.removed.length) parts.push(section('No longer there:', changes.removed, lineMax, count));
  return parts.join('\n\n') || 'Only spacing changed.';
}

/** The chat line after a refresh compact went in. */
export function refreshedEvent(version: string, changes: InstructionChanges): string {
  return `Instructions refreshed for Ledung ${version}: compacted so the session has Ledung's current instructions.\n\n${listed(changes, EVENT_LINE_MAX, EVENT_LINES)}`;
}

/** The chat line when a working session is sent the changed lines instead of a compact. */
export function noteSentEvent(version: string, changes: InstructionChanges): string {
  return `Instructions updated for Ledung ${version}: the session is not compacted mid-task; it gets the changed lines with its next message.\n\n${listed(changes, EVENT_LINE_MAX, EVENT_LINES)}`;
}

const NOTE_START = "Ledung's instructions to you changed";

/** Whether a waiting inbox text is such a note: a newer one replaces it. */
export function isRefreshNote(text: string): boolean {
  return text.startsWith(NOTE_START);
}

/** The note itself, for the session. */
export function refreshNote(version: string, changes: InstructionChanges): string {
  const text = `${NOTE_START} (Ledung ${version}). They now read as below; they replace what your Ledung instructions said on the same points.\n\n${listed(changes, NOTE_MAX, Infinity)}`;
  return text.length <= NOTE_MAX ? text : `${text.slice(0, NOTE_MAX - 1)}…`;
}
