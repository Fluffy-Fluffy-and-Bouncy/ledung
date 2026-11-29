// Stopping idle sessions (docs/steps/idle-stop-and-archive.md): when a session may be stopped to
// free its Claude Code process. Kept apart from Session so every rule is tested on its own.
import type { SessionInfo } from '../shared/protocol.ts';

export { idleLabel, idleReason } from '../shared/idle-stop.ts';

/**
 * A note that waits for the manager's next turn without waking it ("quiet:<source>"): an idle stop's, a turn that only
 * paused, a clear or compact a session asked for itself. It never keeps the manager from its own idle stop (code review
 * of #524, Important 1): its next wake-up delivers it.
 */
export const QUIET_SOURCE = 'quiet';
export const quiet = (source: string) => `${QUIET_SOURCE}:${source}`;
export const isQuiet = (source: string) => source.startsWith(`${QUIET_SOURCE}:`);

/** The store's lists deliver() reads, for waitingDeliveries. */
export interface WaitingLists {
  heldMessages(id: string): unknown[];
  undeliveredAnswers(id: string): unknown[];
  undeliveredInbox(id: string): { source: string }[];
}

/** What waits to be delivered to the session and keeps it from an idle stop: everything but quiet notes. */
export function waitingDeliveries(store: WaitingLists, id: string): number {
  return store.heldMessages(id).length + store.undeliveredAnswers(id).length + store.undeliveredInbox(id).filter((i) => !isQuiet(i.source)).length;
}

/** What Claude Code's Stop hook said at the end of the last turn; kept in the database across restarts. */
export interface IdleFacts {
  /** Background tasks in flight, ambient ones (Monitor, watchers) included. */
  backgroundTasks: number;
  /** Scheduled wake-ups (/loop, ScheduleWakeup, CronCreate); null: this Claude Code doesn't say. */
  crons: number | null;
  /** How many of them repeat (issue #395: such a session never has a quiet moment to switch accounts); left out: not known. */
  repeating?: number;
}

/** A fresh Claude Code process has nothing running in the background and nothing scheduled. */
export const FRESH_FACTS: IdleFacts = { backgroundTasks: 0, crons: 0 };

export interface IdleState {
  info: Pick<SessionInfo, 'role' | 'status' | 'paused'>;
  /** A turn is under way (between its start and its result). */
  turnOpen: boolean;
  pendingPermissions: number;
  openQuestions: number;
  /** Simon's held messages, undelivered answers and inbox messages. */
  waitingDeliveries: number;
  /** Live background tasks, ambient ones included (from background_tasks_changed). */
  backgroundTasks: number;
  facts: IdleFacts | null;
  lastActivity: number;
  /** Its reservation waits in the resource line or has its go unused (resource limits round 2, "Waking"). */
  reservation?: 'waiting' | 'ready' | null;
  /** The person's `!` command is running (code review of #395): a stop would end it, so it is never a quiet moment. */
  shellRunning?: boolean;
}

/**
 * Why the session may not be stopped now, or null if it may: a session, between turns, with nothing
 * waiting, nothing in the background, nothing scheduled, and no activity for the whole idle time.
 * `managers`: its project lets an idle manager stop too (issue #524, off by default); otherwise a manager never is.
 */
export function idleStopBlocker(s: IdleState, now: number, idleMs: number, managers = false): string | null {
  if (s.info.role === 'manager' && !managers) return 'a manager';
  if (s.info.status !== 'idle' && s.info.status !== 'starting') return `status ${s.info.status}`;
  if (s.info.paused) return 'paused';
  if (s.turnOpen) return 'in a turn';
  if (s.pendingPermissions) return 'a permission prompt is waiting';
  if (s.openQuestions) return 'it has an open question';
  if (s.waitingDeliveries) return 'a message is waiting for it';
  // Waiting for its reservation is waiting for Ledung, not idleness: stopped, it would never hear its go (round 2).
  if (s.reservation) return 'waiting for its reservation';
  if (s.shellRunning) return 'a "!" command is running';
  if (s.backgroundTasks) return 'background work';
  if (!s.facts) return 'not known whether anything runs in the background';
  if (s.facts.backgroundTasks) return 'background work';
  if (s.facts.crons === null) return 'not known whether anything is scheduled';
  if (s.facts.crons) return 'a wake-up is scheduled';
  if (now - s.lastActivity < idleMs) return 'active recently';
  return null;
}

/**
 * Why a turn that just ended is a pause, not the end of the work (decided 2026-10-13): something still runs in
 * the background (every task, ambient ones included) or is scheduled to wake the session, so Claude Code will
 * start a turn by itself. Null: nothing does, so the session is done or waits for someone. Claude Code's Stop
 * hook (facts) runs before the turn's result; `liveTasks` is the count from background_tasks_changed. A
 * Claude Code that doesn't report its schedule (crons null) counts as nothing scheduled: the manager is woken.
 */
export function pauseReason(liveTasks: number, facts: IdleFacts | null): string | null {
  if (liveTasks > 0 || (facts?.backgroundTasks ?? 0) > 0) return 'background work is still running';
  if ((facts?.crons ?? 0) > 0) return 'a wake-up is scheduled';
  return null;
}
