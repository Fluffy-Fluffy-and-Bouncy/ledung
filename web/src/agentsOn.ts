// Which agents the page offers (issue #844): those switched on in Ledung's config, which the server says with the Ledung
// Helper's state. Codex's own switch comes with its status, which is sent again when it changes.
import { AGENTS, type AgentDef, type ProviderId } from '../../src/shared/agents.ts';
import type { CodexStatus } from '../../src/shared/protocol.ts';

/** The agents switched on, in the list's order. */
export function agentsOn(helper: { agents?: readonly { id: string }[] } | null | undefined, codex: Pick<CodexStatus, 'enabled'> | null | undefined): ProviderId[] {
  const said = new Set<string>((helper?.agents ?? []).map((a) => a.id));
  return AGENTS.filter((a) => a.on === 'always' || (a.id === 'codex' && codex ? codex.enabled : said.has(a.id))).map((a) => a.id);
}

/** The agents a project's new session can run besides `own`, its own; in a container only those that run there. */
export function otherAgents(own: string, on: readonly ProviderId[], container: boolean): ProviderId[] {
  return (AGENTS as readonly AgentDef[]).filter((a) => a.id !== own && a.workers && on.includes(a.id as ProviderId) && (!container || a.containers)).map((a) => a.id as ProviderId);
}
