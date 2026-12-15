// Claude Code as an agent provider (issue #578): the Agent SDK's query() with Ledung's tools as an in-process MCP
// server, the process started through the session host (the SDK's spawnClaudeCodeProcess), permission requests
// through canUseTool. What the session asks of every provider comes in as an AgentStart; what only Claude Code takes
// (its settings, hooks, plugins, system prompt) as the ClaudeExtra the session builds for it.
import {
  createSdkMcpServer, query, type McpSdkServerConfigWithInstance, type Options, type PermissionResult, type PermissionUpdate, type Query,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type { GrantRule } from '../sessions/grants.ts';
import type { PermissionMode } from '../shared/protocol.ts';
import type { AgentConnection, AgentProvider, AgentStart, PermissionAnswer, PromptInput } from './provider.ts';
import type { LedungToolSet } from './tools.ts';

/** The options an AgentStart sets; ClaudeExtra's options carry everything else. */
type StartKeys = 'cwd' | 'model' | 'effort' | 'env' | 'resume' | 'permissionMode' | 'canUseTool' | 'spawnClaudeCodeProcess';

export interface ClaudeExtra {
  /** Claude Code's own options: the profile's (#20), settings, hooks, plugins, system prompt; its MCP servers before Ledung's. */
  options: Omit<Options, StartKeys>;
  /**
   * Makes Ledung's tool server from `build`, which makes a new one each call (an MCP server takes one connection), so
   * the session can fingerprint the list and hear when Claude Code connects (issue #164). Default: one server.
   */
  toolServer?: (build: () => McpSdkServerConfigWithInstance) => Promise<McpSdkServerConfigWithInstance>;
  /** Opens the Claude Code session; default: the SDK's query. A test passes a stand-in (#49). */
  query?: typeof query;
}

/** Ledung's tools as Claude Code's in-process MCP server, always loaded. */
export function claudeToolServer(set: LedungToolSet): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({ name: set.name, version: '1.0.0', alwaysLoad: true, instructions: set.instructions, tools: set.tools as never });
}

/** Rules as Claude Code session rules, for "allow for this session". */
export function sessionUpdate(rules: GrantRule[]): PermissionUpdate[] {
  return rules.length ? [{ type: 'addRules', rules, behavior: 'allow', destination: 'session' }] : [];
}

/** Ledung's answer as Claude Code takes it: the session's rules as Claude Code session rules, the rest unchanged. */
export function claudeAnswer(answer: PermissionAnswer): PermissionResult {
  if (answer.behavior === 'allow' && 'updatedPermissions' in answer) {
    return { ...answer, updatedPermissions: answer.updatedPermissions && sessionUpdate(answer.updatedPermissions) };
  }
  return answer as PermissionResult;
}

/** The session's prompts as the SDK's user messages: images before the text (issue #128), context with no turn (#212). */
export async function* claudePrompts(prompts: AsyncIterable<PromptInput>): AsyncGenerator<SDKUserMessage> {
  for await (const p of prompts) {
    const content = p.images.length ? [...p.images, ...(p.text ? [{ type: 'text' as const, text: p.text }] : [])] : p.text;
    yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, ...(p.contextOnly ? { shouldQuery: false as const } : {}) };
  }
}

/** The SDK options for a session: Claude Code's own first, then what every provider is given, with Ledung's tool server last. */
export async function claudeOptions(start: AgentStart, extra: ClaudeExtra): Promise<Options> {
  const build = () => claudeToolServer(start.tools);
  const server = extra.toolServer ? await extra.toolServer(build) : build();
  return {
    ...extra.options,
    cwd: start.cwd,
    model: start.model,
    // Claude Code's own --effort (issue #202), a launch argument like the model. None: left out, Claude Code's default.
    ...(start.effort ? { effort: start.effort as Options['effort'] } : {}),
    env: start.env,
    resume: start.resume,
    // Always explicit: without it a session may pick a mode from its settings (spike finding 1).
    permissionMode: start.permissionMode,
    // Ledung's own server last, so no profile can replace it (validateProfiles refuses the name too).
    mcpServers: { ...extra.options.mcpServers, [start.tools.name]: server },
    canUseTool: (toolName, input, opts) => start.onPermission(toolName, input, opts).then(claudeAnswer),
    // Shaped like the process the SDK expects; see HostConnection.
    spawnClaudeCodeProcess: (o) => start.launch(o) as never,
  };
}

/** A running Claude Code session. `query` is the SDK's handle, for what only Claude Code has (MCP status, Remote Control). */
export class ClaudeConnection implements AgentConnection {
  readonly provider = 'claude' as const;
  readonly query: Query;

  constructor(q: Query) {
    this.query = q;
  }

  get messages(): AsyncIterable<unknown> {
    return this.query;
  }

  async interrupt(): Promise<void> {
    await this.query.interrupt();
  }

  setModel(model: string): Promise<void> {
    return this.query.setModel(model);
  }

  setEffort(effort: string): Promise<void> {
    return this.query.applyFlagSettings({ effortLevel: effort } as never);
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    await this.query.setPermissionMode(mode);
  }

  close(): void {
    this.query.close();
  }
}

export const claudeProvider: AgentProvider<ClaudeExtra, ClaudeConnection> = {
  id: 'claude',
  capabilities: { profiles: true, skills: true, remoteControl: true, mcpStatus: true, awayMode: true, lockdownB: true, docker: true, permissionModes: true },
  async start(start: AgentStart, extra: ClaudeExtra): Promise<ClaudeConnection> {
    const options = await claudeOptions(start, extra);
    return new ClaudeConnection((extra.query ?? query)({ prompt: claudePrompts(start.prompts), options }));
  },
};
