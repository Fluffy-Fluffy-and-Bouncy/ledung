// Away mode on every view (issue #274): set from a phone or another computer's frame, it reached this page but showed
// only beside a manager's ⚙ (#81), so a page open on anything else looked as if it had not changed. A banner above
// every view says so now; a manager's own view keeps its marker instead (manager's decision on question #227).
import { agentCan } from '../../src/shared/agents.ts';
import { HELPER, type AwayInfo, type SessionInfo } from '../../src/shared/protocol.ts';

/** Whether the away banner shows above the open view: whenever away is on, except on a manager, whose header has it. */
export function awayBannerShown(away: AwayInfo | null, open: Pick<SessionInfo, 'role'> | null): boolean {
  return !!away && open?.role !== 'manager';
}

/**
 * The running managers whose calls may still wait for the person while they are away (issue #816): not in Auto, so an
 * ordinary call is asked. By project name. A Codex manager has no permission modes (its judge decides), and the Ledung
 * Helper always runs in Ask.
 */
export function managersNotInAuto<S extends Pick<SessionInfo, 'role' | 'status' | 'permissionMode' | 'project' | 'provider'>>(sessions: readonly S[]): S[] {
  return sessions
    .filter((s) => s.role === 'manager' && s.status !== 'ended' && s.status !== 'stopping' && s.project !== HELPER && agentCan(s.provider).permissionModes && s.permissionMode !== 'auto')
    .sort((a, b) => a.project.localeCompare(b.project));
}
