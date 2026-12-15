// An idle stop's end reason, shared by Ledung and the page: the page reads it to show an idle-stopped manager as
// asleep rather than gone (issue #524), since any wake-up resumes it.
import type { SessionInfo } from './protocol.ts';

/** "1 h", "90 min", "2 h": for the end reason. */
export function idleLabel(minutes: number): string {
  return minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`;
}

export const idleReason = (minutes: number) => `Stopped after ${idleLabel(minutes)} idle.`;

const IDLE_REASON = /^Stopped after \d+ (h|min) idle\.$/;

/** A manager Ledung stopped after its idle time (issue #524): the next wake-up of any kind resumes it. */
export function asleep(s: Pick<SessionInfo, 'status'> & Partial<Pick<SessionInfo, 'role' | 'endReason'>>): boolean {
  return s.role === 'manager' && s.status === 'ended' && IDLE_REASON.test(s.endReason ?? '');
}
