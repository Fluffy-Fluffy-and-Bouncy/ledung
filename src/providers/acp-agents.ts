// The agents Ledung speaks the Agent Client Protocol (ACP) with (issue #844): one connection (acp.ts) runs them all, and
// what differs between them is an entry here. What each may do, and why, is in the trial's findings
// (docs/steps/acp-spike.md, #843). Mistral Vibe runs as a worker. Google's Antigravity is written down and refused: its
// terms are the person's to accept, and none of its answers has been tried yet.
import type { ProviderId } from '../shared/protocol.ts';

export interface AcpAgent {
  readonly id: ProviderId;
  readonly name: string;
  /** Why it is not run yet, for the person; undefined: it runs. */
  readonly refused?: string;
  /** The versions Ledung was tested with: any other is refused, as an update may ask about less. */
  readonly versions: readonly string[];
  /** Its approval mode that asks, set at each start and resume and confirmed before a turn is sent. */
  readonly askMode: string;
  /** The ids of its settings (session/set_config_option). */
  readonly modeOption: string;
  readonly modelOption: string;
  readonly effortOption: string;
  /** Ledung's effort levels as the agent names them; one that is missing is not passed. */
  readonly efforts: Readonly<Record<string, string>>;
  /** Its error for a prompt sent while a turn runs; null: it takes one as steering. */
  readonly busyCode: number | null;
  /** The request that reads the account's plan and limits; null: none. */
  readonly limitsMethod: string | null;
  /** Its tool names as Claude Code's, which the page, the grants and the sensitive list know. */
  readonly tools: Readonly<Record<string, string>>;
  /** What it may put before one of those names (`vibe.web_fetch`). */
  readonly toolGroups: readonly string[];
  /** The name of a tool of Ledung's own in one of the agent's tool names; null: not one. */
  ownTool(tool: string): string | null;
}

/** The name Ledung's tool server is given to the agent as. */
export const ACP_TOOL_SERVER = 'ledung';
/** The variables the relay of Ledung's tools reads its socket and token from (acp-tools.ts). */
export const TOOLS_SOCKET_VAR = 'ACP_TOOLS_SOCKET';
export const TOOLS_TOKEN_VAR = 'ACP_TOOLS_TOKEN';

const VIBE_OWN = `mcp_${ACP_TOOL_SERVER}.`;

export const VIBE: AcpAgent = {
  id: 'vibe', name: 'Mistral Vibe',
  versions: ['3.2.9'],
  askMode: 'ask',
  modeOption: 'mode', modelOption: 'model', effortOption: 'thinking',
  efforts: { low: 'low', medium: 'medium', high: 'high', max: 'max' },
  busyCode: -31010,
  limitsMethod: '_account/read',
  tools: { bash: 'Bash', read_file: 'Read', write_file: 'Write', edit: 'Edit', grep: 'Grep', web_search: 'WebSearch', web_fetch: 'WebFetch', todo: 'TodoWrite', skill: 'Skill' },
  toolGroups: ['vibe.', 'file_system.'],
  ownTool: (tool) => (tool.startsWith(VIBE_OWN) && tool.length > VIBE_OWN.length ? tool.slice(VIBE_OWN.length) : null),
};

export const ANTIGRAVITY: AcpAgent = {
  id: 'antigravity', name: 'Antigravity',
  refused: 'Antigravity sessions are not available in Ledung yet. Google\'s terms for it are yours to accept, and Ledung has not yet checked which of its calls ask, whether its hook always runs and what its sandbox keeps unread, so Ledung does not start it.',
  versions: [],
  askMode: 'default',
  modeOption: 'mode', modelOption: 'model', effortOption: 'thought_level',
  efforts: {},
  busyCode: null,
  limitsMethod: null,
  tools: {},
  toolGroups: [],
  ownTool: () => null,
};

const ACP_AGENTS: readonly AcpAgent[] = [VIBE, ANTIGRAVITY];

/** The ACP agent of an agent id; undefined: Claude Code, Codex or an agent Ledung doesn't know. */
export const acpAgent = (id: string): AcpAgent | undefined => ACP_AGENTS.find((a) => a.id === id);
