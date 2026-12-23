// A conversation Claude Code no longer has (#716, #810). Shared by the core and the page, so both read an end reason
// the same way and the page can offer Start a new manager for a manager stuck on it.
import { CHATS, HELPER, type SessionInfo } from './protocol.ts';

/**
 * Claude Code refused to resume because it has no conversation by that id (#716): its transcript is gone, or is in
 * another account's Claude folder. Claude Code says it on stderr, which ends up in the session's end reason.
 */
export const conversationGone = (reason: string | null | undefined): boolean => /no conversation found with session id/i.test(reason ?? '');

/**
 * A project's manager whose last resume Claude Code refused for want of its conversation (#810), and which is still its
 * project's manager: it can't be started again, so the person may start a new one in its place. Chats and the Helper
 * are not managers of a project here (#718, #716).
 */
export function managerConversationGone(s: Pick<SessionInfo, 'id' | 'role' | 'project' | 'status' | 'endReason'>, currentManagerId: string | null | undefined): boolean {
  return s.role === 'manager' && s.project !== CHATS && s.project !== HELPER && s.status === 'ended' && currentManagerId === s.id && conversationGone(s.endReason);
}

/** Why, in plain words, for the manager's chat and the refusal to write to it (Simon, 2026-12-23, question #3856). */
export const MANAGER_GONE_WORDS = "This manager can't be started again: Claude Code no longer has its conversation. Claude Code deletes conversations that haven't been used for a while (30 days, unless cleanupPeriodDays in its settings says otherwise), and a conversation also can't be found when the project's Claude account was changed.";

/**
 * Why a stuck manager isn't resumed (#810 acceptance round 1, point 2): a resume would only fail again, so what is sent to
 * it waits for the new manager instead, which gets it all.
 */
export const MANAGER_GONE_WAITS = `${MANAGER_GONE_WORDS} What is sent to it waits for the new manager, which gets it all: press Start a new manager in its chat.`;

/** The new manager's first message from Ledung (#810): it starts with none of the old one's context. */
export const newManagerNote = (carried: number): string => `Ledung: you replace this project's previous manager, whose conversation Claude Code no longer has (it deletes conversations unused for a while, or the project's Claude account was changed), so its context is lost. Before anything else, read the project's notes and your memory (CLAUDE.md, the handoff and status files it points to, your memory index) to pick up where it left off.${carried ? ` ${carried === 1 ? 'A message' : `${carried} messages`} sent to it after its last reply, which it never read, follow${carried === 1 ? 's' : ''}.` : ''}`;
