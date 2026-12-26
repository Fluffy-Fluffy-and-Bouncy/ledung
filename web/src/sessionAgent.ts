// Whom a session's page names: who its replies are from, whom its composer writes to, and the account it runs under.
// A Codex session's page named Claude in all three (issue #595, found in #580's play check and PR #591's review).
import { agentAccount, agentById, agentName, isDefaultAgent } from '../../src/shared/agents.ts';
import { HELPER, type SessionInfo } from '../../src/shared/protocol.ts';

type Who = Pick<SessionInfo, 'project' | 'provider'>;

/** Who the session's own replies are from: the Ledung Helper in its chat, else the agent the session runs. */
export function assistantName(s: Who): string {
  if (s.project === HELPER) return 'Ledung Helper';
  return isDefaultAgent(s.provider) ? 'Claude' : agentName(s.provider!);
}

/** The chip naming a session's agent, on any but Claude Code; null: none. */
export function agentChip(s: Pick<SessionInfo, 'provider'>): { text: string; title: string } | null {
  if (isDefaultAgent(s.provider)) return null;
  const a = agentById(s.provider!);
  return a ? { text: a.name, title: `Runs ${a.maker}'s ${a.name}` } : { text: s.provider!, title: `Runs "${s.provider}", an agent this Ledung doesn't know` };
}

/** Whom the composer writes to: "Message <this> (Enter to send…)". */
export function composerTo(s: Who): string {
  // The Ledung Helper's chat is with the helper, not "Claude" (acceptance round 1, check 16).
  return s.project === HELPER ? 'the Ledung Helper' : assistantName(s);
}

/**
 * The header's account chip. A Codex session runs under the computer's one Codex account, whatever Claude account its
 * project names (the session still carries that one, which a Codex session never spends: src/usage/recorder.ts).
 */
export function accountChip(s: Pick<SessionInfo, 'provider' | 'account'>): { text: string; title: string } | null {
  const own = agentAccount(s.provider);
  if (own) return { text: own, title: `The ${agentName(s.provider!)} account this session runs under: one per computer` };
  return s.account ? { text: s.account, title: 'The Claude account this session runs under' } : null;
}
