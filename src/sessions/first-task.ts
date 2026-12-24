// A new session that got its first message and never began (issue #826): Claude Code can end that turn with an empty
// result (zero turns), which leaves the session idle and wakes nobody. Kept apart from Session so the rules are tested
// on their own; the watch is stored, so a Ledung restart neither loses it nor gives the message twice.
import type { SessionStatus } from '../shared/protocol.ts';
import type { HeldMessage } from '../store/store.ts';

/** How long a session that ended its turn without a word stays quiet before its message goes in again. */
export const AGAIN_AFTER_MS = 60_000;
/** How long a session may be in its first turn without a word before its manager is told, and nothing is sent. */
export const SLOW_AFTER_MS = 5 * 60_000;

/** The watch on a new session, from its start until the agent's first word. */
export interface FirstTask {
  /** When its message went in; null: it has none yet, or it still waits (a usage stop, a pause, the line). */
  at: number | null;
  /** What went in, to give it again: the person's messages and the inbox's. */
  held: HeldMessage[];
  inbox: { source: string; text: string }[];
  /** The agent asked Ledung for the message's context, so it had read the message. */
  taken: boolean;
  /** The agent said it is at work and no result came since, so it is, whatever the status says. */
  working: boolean;
  /** The message was given a second time. */
  again: boolean;
  /** The manager was told it is slow. */
  slowTold: boolean;
  /** The error the empty turn ended with, if it named one. */
  error: string | null;
}

export const newFirstTask = (): FirstTask => ({ at: null, held: [], inbox: [], taken: false, working: false, again: false, slowTold: false, error: null });

export interface FirstTaskState {
  status: SessionStatus;
  turnOpen: boolean;
  /** Paused, a permission prompt open, a "!" command or a compact running. */
  busy: boolean;
  /** Something waits to be delivered: it goes in first. A turn under way holds it, so it says nothing against telling. */
  waiting: boolean;
  lastActivity: number;
}

/**
 * What to do about a new session that has not said a word: 'again' gives it its message once more, 'never' tells that
 * it did not begin, 'slow' only tells. A message goes in again only when the agent ended the turn itself: one still in
 * its turn may just be slow, and would do its task twice. One waiting in the line or for a prompt is left alone.
 */
export function firstTaskStep(t: FirstTask, s: FirstTaskState, now: number): 'again' | 'never' | 'slow' | null {
  if (t.at === null || s.busy) return null;
  // 'starting' is a session Ledung restarted itself and nobody has spoken to since.
  if ((s.status === 'idle' || s.status === 'starting') && !s.turnOpen && !t.working) {
    if (s.waiting) return null;
    if (now - Math.max(t.at, s.lastActivity) < AGAIN_AFTER_MS) return null;
    return t.again ? 'never' : 'again';
  }
  if (s.status !== 'running' && s.status !== 'idle') return null;
  return !t.slowTold && now - t.at >= SLOW_AFTER_MS ? 'slow' : null;
}

/** Whether a message from the agent shows it began: its own words or thinking, or a turn that counted (its end wakes the manager). */
export function hasBegun(m: { type?: string; subtype?: string; num_turns?: number; message?: { model?: string } }): boolean {
  if (m.type === 'assistant') return m.message?.model !== '<synthetic>'; // Claude Code's own error text, no reply.
  return m.type === 'stream_event' || (m.type === 'system' && m.subtype === 'thinking_tokens') || (m.type === 'result' && (m.num_turns ?? 0) > 0);
}

/** Whether a message says the agent is at work (true) or done (false); null: neither. A later turn comes with no init, only the state. */
export function atWork(m: { type?: string; subtype?: string; state?: string }): boolean | null {
  if (m.type === 'result') return false;
  if (m.type !== 'system') return null;
  if (m.subtype === 'session_state_changed') return m.state !== 'idle';
  return m.subtype === 'init' ? true : null;
}

/** Why Claude Code says it stopped the prompt (a project's hook blocked it); null: the message says nothing of the kind. */
export function promptStopped(m: { prompt_submit_outcome?: { kind?: unknown; reason?: unknown } }): string | null {
  const o = m.prompt_submit_outcome;
  if (!o) return null;
  const reason = typeof o.reason === 'string' ? o.reason.replace(/\s+/g, ' ').trim() : '';
  return `${o.kind === 'blocked_by_hook' ? 'a hook blocked it' : 'the prompt was stopped'}${reason ? `: ${reason}` : ''}`.slice(0, 300);
}

/** The error an empty turn ended with, short; null: it named none. */
export function emptyTurnError(m: { is_error?: boolean; subtype?: string; result?: unknown; errors?: unknown }): string | null {
  if (!m.is_error && m.subtype === 'success') return null;
  const said = Array.isArray(m.errors) && m.errors.length ? m.errors.join('; ') : typeof m.result === 'string' ? m.result : '';
  return (said.replace(/\s+/g, ' ').trim() || m.subtype || 'no reason given').slice(0, 300);
}
