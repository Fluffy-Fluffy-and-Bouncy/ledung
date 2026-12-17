// An agent provider: what runs in a session and how Ledung talks to it (issue #578, research for #56 §3.1). The runner
// says where a process runs (this computer or a container); the provider says which agent it is, Claude Code today
// (src/providers/claude.ts) and Codex next (card 2 of #56). The session keeps everything that is Ledung's own: the
// store, turns, pause and usage stops, questions, and the routing of permission prompts to a person.
import type { HostConnection } from '../host/client.ts';
import type { LaunchInput } from '../runners/runner.ts';
import type { PermissionChoices, PermissionMode, ProviderId } from '../shared/protocol.ts';
import type { ImageBlock } from '../sessions/chat-images.ts';
import type { GrantRule, SuggestedUpdate } from '../sessions/grants.ts';
import type { LedungToolSet } from './tools.ts';

export type { ProviderId };

/** What a provider's sessions can do beyond the common core; the page and the session leave out what is false. */
export interface ProviderCapabilities {
  /** Session profiles: a settings file, plugins, MCP servers of the profile's (#20). */
  profiles: boolean;
  /** The person's own skills, picked per role (#300). */
  skills: boolean;
  /** Claude's Remote Control (#118). */
  remoteControl: boolean;
  /** Listing and reconnecting a session's MCP servers. */
  mcpStatus: boolean;
  /** Away mode's decisions on the session's calls (#35). */
  awayMode: boolean;
  /** Lockdown level B, the airgap (#109). */
  lockdownB: boolean;
  /** The Docker runner. */
  docker: boolean;
  /** Claude Code's permission modes (plan, default, acceptEdits, auto), changed while running. */
  permissionModes: boolean;
}

/**
 * One message for the agent, as the session queues it: the person's words, a prompt Ledung writes, or context that
 * starts no turn (a `!` command's output, #212). Images come before the text, as the person sent them (#128).
 */
export interface PromptInput {
  text: string;
  images: ImageBlock[];
  /** Context only: it joins the transcript and the next message, and starts no turn. */
  contextOnly: boolean;
}

/** The session's queue of prompts, in order; a provider reads it for as long as the session runs. */
export class PromptQueue implements AsyncIterable<PromptInput> {
  private readonly queue: PromptInput[] = [];
  private wake: (() => void) | null = null;
  private closed = false;

  /** images: the person's, before the text, as the Messages API takes them (issue #128). */
  push(text: string, opts: { shouldQuery?: false } = {}, images: ImageBlock[] = []): void {
    this.queue.push({ text, images, contextOnly: opts.shouldQuery === false });
    this.wake?.();
  }

  close(): void {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<PromptInput> {
    while (!this.closed) {
      while (this.queue.length) yield this.queue.shift()!;
      if (this.closed) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

/** What comes with a permission request, whichever agent asks. */
export interface PermissionContext {
  signal: AbortSignal;
  title?: string;
  decisionReason?: string;
  requestId?: string;
  /** The agent's own "don't ask again" suggestions; only their allow rules count (grants.ts). */
  suggestions?: readonly SuggestedUpdate[];
  toolUseID?: string;
  /** Set when the call is a subagent's: a held call's Allow once is then the subagent's (issues #146, #262). */
  agentID?: string;
  /** What the agent lets the person answer, when it is less than the usual three (Codex, issue #579). */
  choices?: PermissionChoices;
}

/**
 * Ledung's answer to a permission request. `updatedPermissions`: the rules to allow for the rest of the session, in
 * Ledung's own rule form; each provider turns them into its agent's ("allow for this session").
 */
export type PermissionAnswer =
  | { behavior: 'allow'; updatedInput?: Record<string, unknown>; updatedPermissions?: GrantRule[] }
  | { behavior: 'deny'; message: string; interrupt?: boolean };

export type PermissionHandler = (toolName: string, input: Record<string, unknown>, context: PermissionContext) => Promise<PermissionAnswer>;

/** Everything a provider needs to start or reattach a session's agent that is not about one agent alone. */
export interface AgentStart {
  /** The folder the agent works in. */
  cwd: string;
  /** The model to start with; undefined: the agent's own default. */
  model?: string;
  /** The effort to start with; undefined: the agent's own default (#202). */
  effort?: string;
  /** The agent's own id of the conversation to resume, when resuming. */
  resume?: string;
  permissionMode: PermissionMode;
  /** The environment the agent's process starts with, before the runner's sessionEnv filters it. */
  env: Record<string, string | undefined>;
  /** The session's prompts, in order. */
  prompts: PromptQueue;
  /** Ledung's tools for the session (ask_user and the rest), registered by the provider its own way. */
  tools: LedungToolSet;
  /** Starts the agent's process through the session host, or reattaches to it; the provider passes what to start. */
  launch(input: LaunchInput): HostConnection;
  /** Every permission request that reaches Ledung. */
  onPermission: PermissionHandler;
}

/** A running agent, as the session drives it. */
export interface AgentConnection {
  readonly provider: ProviderId;
  /**
   * What the agent says, in the form Ledung stores and the page shows (Claude Code's message shapes; another provider
   * translates into them, research for #56 §2). Ends when the agent does; throws when the link to it fails.
   */
  readonly messages: AsyncIterable<unknown>;
  /** false: there was no running turn to interrupt (a Codex session, issue #609). */
  interrupt(): Promise<void | boolean>;
  setModel(model: string): Promise<void>;
  setEffort(effort: string): Promise<void>;
  setPermissionMode(mode: PermissionMode): Promise<void>;
  /** Lets go of the agent: stops reading it. Ending its process is the host's (the session stops it first). */
  close(): void;
}

/**
 * A provider. `Extra` is what only this provider takes (Claude Code's settings, hooks, plugins): the session builds
 * it only for the provider it runs.
 */
export interface AgentProvider<Extra, Connection extends AgentConnection = AgentConnection> {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilities;
  start(start: AgentStart, extra: Extra): Promise<Connection>;
}
