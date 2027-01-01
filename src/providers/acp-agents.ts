// The agents Ledung speaks the Agent Client Protocol (ACP) with (issue #844): one connection (acp.ts) runs them all, and
// what differs between them is an entry here. What each may do, and why, is in the trial's findings
// (docs/steps/acp-spike.md, #843). Mistral Vibe and Google's Antigravity (issue #931) run as workers.
import type { ProviderId } from '../shared/protocol.ts';
import { leavesSandbox, strayField } from './antigravity-hook.ts';

export interface AcpAgent {
  readonly id: ProviderId;
  readonly name: string;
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
  /** The way it signs in, asked for before its session opens; undefined: it does so by itself. */
  readonly signIn?: string;
  /** Its error for a prompt sent while a turn runs; null: it takes one, and calls the turn before it finished while that one's command still runs. */
  readonly busyCode: number | null;
  /** The request that reads the account's plan and limits; null: none. */
  readonly limitsMethod: string | null;
  /** Its tool names as Claude Code's, which the page, the grants and the sensitive list know. */
  readonly tools: Readonly<Record<string, string>>;
  /** What it may put before one of those names (`vibe.web_fetch`). */
  readonly toolGroups: readonly string[];
  /** The name of a tool of Ledung's own in one of the agent's tool names; null: not one. */
  ownTool(tool: string): string | null;
  /** A call in the form the others have, where its own differs: its tool's name, and its fields as acp-messages.ts reads them. */
  plain?(tool: string, input: Record<string, unknown>): { tool: string; input: Record<string, unknown> };
  /** Why only the person may allow this call, in words for the prompt; null: no such reason. */
  personOnly?(tool: string, input: Record<string, unknown>): string | null;
  /** After its own death it sends a waiting request again on resume; false: that request is lost. */
  readonly resends: boolean;
  /** How it says, as an answer's words, that the turn failed; undefined: with an error or a stop reason. */
  readonly failedText?: RegExp;
  /** Its `/compact` was tried. */
  readonly compacts: boolean;
  /** The tools it runs without asking even with every call set to ask; undefined: not known, so nothing is made of a call that didn't ask. */
  readonly unasked?: ReadonlySet<string>;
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
  resends: true,
  compacts: true,
};

/** Before the tool's name, in a call to one of Ledung's tools (AcpAgent.plain): Antigravity names the server and the tool in the call's fields. */
const AGY_OWN = 'mcp:';

/** Its fields as Claude Code's (its documentation's tool list, and the calls in docs/steps/acp-spike/exchanges.md). */
const AGY_FIELDS: Readonly<Record<string, string>> = { Path: 'file_path', Content: 'content', Target: 'old_string', Replacement: 'new_string', StartLine: 'offset', CommandLine: 'command', Cwd: 'cwd' };

export const ANTIGRAVITY: AcpAgent = {
  id: 'antigravity', name: 'Antigravity',
  versions: ['1.6.4'],
  askMode: 'default',
  modeOption: 'mode', modelOption: 'model', effortOption: 'thought_level',
  efforts: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' },
  signIn: 'gemini-api-key',
  busyCode: null,
  limitsMethod: null,
  tools: { run_command: 'Bash', read_file: 'Read', write_file: 'Write', edit_file: 'Edit', search_web: 'WebSearch', update_steps: 'TodoWrite' },
  toolGroups: [],
  ownTool: (tool) => (tool.startsWith(AGY_OWN) && tool.length > AGY_OWN.length ? tool.slice(AGY_OWN.length) : null),
  plain(tool, input) {
    if (tool === 'call_mcp_tool') {
      const args = input.Arguments && typeof input.Arguments === 'object' ? input.Arguments as Record<string, unknown> : {};
      if (input.ServerName === ACP_TOOL_SERVER && typeof input.ToolName === 'string') return { tool: `${AGY_OWN}${input.ToolName}`, input: args };
      return { tool: `mcp__${String(input.ServerName)}__${String(input.ToolName)}`, input: args };
    }
    // The hook refuses it; if one gets here it has no name, so it is the person's alone.
    if (strayField(tool, input)) return { tool: '', input: {} };
    // Only a call to Ledung's server has a name of that form.
    if (tool.startsWith(AGY_OWN)) return { tool: `unknown ${tool}`, input };
    const fields = Object.fromEntries(Object.entries(input).map(([k, v]) => [AGY_FIELDS[k] ?? k, v]));
    return { tool, input: leavesSandbox(input) ? { ...fields, description: 'Outside the sandbox' } : fields };
  },
  // Antigravity gives this request the title of the one before it, so nothing else would tell the person.
  personOnly: (tool, input) => (tool === 'run_command' && leavesSandbox(input)
    ? "it would run outside the sandbox: Antigravity's sandbox stopped it, or it needs the network, and outside it the command can read and change all that you can" : null),
  resends: false,
  failedText: /^\s*⚠?\s*agent executor error:/,
  compacts: false,
  unasked: new Set(['search_web', 'update_steps', 'manage_task', 'invoke_subagent', 'define_subagent', 'manage_subagents', 'send_message']),
};

const ACP_AGENTS: readonly AcpAgent[] = [VIBE, ANTIGRAVITY];

/** The ACP agent of an agent id; undefined: Claude Code, Codex or an agent Ledung doesn't know. */
export const acpAgent = (id: string): AcpAgent | undefined => ACP_AGENTS.find((a) => a.id === id);
