// The agents Ledung can run (issue #598): one list in the core, which the Ledung Helper's setup, its settings and a
// project's basics read, so a new agent needs only its entry here for the Helper (its provider is a separate part,
// src/providers/). Plain data, shared by the core and the page: where each setting of an agent sits in the config file,
// and where the person signs in. Martin, 2026-12-12 21:19: "help with setup with both claude and codex, and future
// alternatives as well".
import type { CardLink } from './helper-cards.ts';

/** A place in the config file: a top-level key, or a field of a top-level block. */
export interface AgentConfigPlace {
  key: string;
  field?: string;
  /** The value when the file names none. */
  default?: unknown;
}

/**
 * What an agent's sessions can do beyond the common core (issues #578, #844), for the core and the page alike: a check
 * asks for the capability it means, never "is it Codex", so an agent added later is not read as Claude Code.
 */
export interface AgentCapabilities {
  /** Session profiles: a settings file, plugins, MCP servers of the profile's (#20). */
  readonly profiles: boolean;
  /** The person's own skills, picked per role (#300). */
  readonly skills: boolean;
  /** Claude's Remote Control (#118). */
  readonly remoteControl: boolean;
  /** Listing and reconnecting a session's MCP servers. */
  readonly mcpStatus: boolean;
  /** Away mode's decisions on the session's calls (#35). */
  readonly awayMode: boolean;
  /** Lockdown level B, the airgap (#109). */
  readonly lockdownB: boolean;
  /** The Docker runner. */
  readonly docker: boolean;
  /** Claude Code's permission modes (plan, default, acceptEdits, auto), changed while running. */
  readonly permissionModes: boolean;
  /** It can be a project's manager (#606). */
  readonly managers: boolean;
  /** An allow can change the call's input (a merge pinned to its PR's head); false: it runs only what it asked (#604). */
  readonly changesInput: boolean;
  /** Its shell calls say which shell runs them; false: a PowerShell command may be called Bash (#813). */
  readonly namesShell: boolean;
  /** Its hooks bring the start-reading list in after a clear or a compact; false: its next prompt carries it (#605). */
  readonly startHook: boolean;
  /** Its auto mode refuses calls by itself, so it gets need_refused_call (#625). */
  readonly refusesCalls: boolean;
  /** "Allow always" for exactly this call, whatever the tool (#816); false: its shell commands at most. */
  readonly alwaysRules: boolean;
  /** A pause holds its next call; false: no hook holds a call it runs unasked, so a pause ends its turn (#609). */
  readonly pauseHolds: boolean;
  /** A question it asked can be forked into a side chat (#575). */
  readonly sideChat: boolean;
  /** It starts subagents, which a workflow block's sub-steps are (#844: off for an agent that starts them unasked). */
  readonly subagents: boolean;
}

export interface AgentDef {
  readonly id: string;
  /** As the person knows it: "Claude Code", "Codex". */
  readonly name: string;
  readonly maker: string;
  /** Where on/off sits; 'always': it can't be switched off (Claude Code runs every manager); 'never': Ledung refuses it. */
  readonly on: AgentConfigPlace | 'always' | 'never';
  /** Its program: how to give it, and where it sits. */
  readonly program?: AgentConfigPlace & { value: string };
  /** Its sign-in folder for every session of it (Codex's CODEX_HOME); none: its accounts say it. */
  readonly home?: AgentConfigPlace & { value: string };
  /** Where the person adds its accounts and signs in, themselves: a link card's target and the page's words. */
  readonly signIn: { link: CardLink; where: string; how: string };
  /** Its sessions can be a project's workers; container projects too. */
  readonly workers: boolean;
  readonly containers: boolean;
  /** What its sessions can do; none: nothing beyond the common core. */
  readonly can?: AgentCapabilities;
  /** The account its usage and limits are under, whatever Claude account its project names (#580); none: that one. */
  readonly account?: string;
  /**
   * Its own model names, as a pattern (issue #751): a workflow block that names one of them on another agent is refused,
   * so the model never reaches an agent that doesn't have it. A name no agent's pattern takes is left to the agent;
   * none: no name is known to be its.
   */
  readonly models?: string;
  /** The tool another agent's session hands it a bounded job with (Codex's codex_job, #573), and which agents have it. */
  readonly job?: { tool: string; from: readonly string[] };
}

/**
 * The account a Codex job's and a Codex session's usage and limits are recorded under (issues #573, #580): never a
 * Claude account's, so no Claude plan counts it; the space and brackets keep it from ever being a Claude account's
 * name (ACCOUNT_NAME).
 */
export const CODEX_ACCOUNT = 'Codex (OpenAI)';

export const AGENTS = [
  {
    id: 'claude', name: 'Claude Code', maker: 'Anthropic', on: 'always',
    program: { key: 'claudeExecutable', default: 'installed', value: '"installed", "bundled" or a full path to Claude Code' },
    signIn: { link: 'accounts', where: 'Settings → Claude & usage → Accounts', how: "this computer's own Claude login is enough to start; more accounts are other subscriptions, each signed in once with the command the page shows" },
    workers: true, containers: true,
    can: {
      profiles: true, skills: true, remoteControl: true, mcpStatus: true, awayMode: true, lockdownB: true, docker: true, permissionModes: true,
      managers: true, changesInput: true, namesShell: true, startHook: true, refusesCalls: true, alwaysRules: true, pauseHolds: true, sideChat: true, subagents: true,
    },
    // Its aliases (opus, sonnet, haiku, fable, opusplan, with a [1m] or such after) and its full ids (claude-…).
    models: '^(?:claude-|opus|sonnet|haiku|fable)',
  },
  {
    id: 'codex', name: 'Codex', maker: 'OpenAI', on: { key: 'codex', field: 'enabled', default: false },
    program: { key: 'codex', field: 'program', value: "a full path to Codex, or null for codex on the PATH" },
    home: { key: 'codex', field: 'home', value: "a full path to Codex's sign-in folder (CODEX_HOME), or null for the Codex account Ledung makes" },
    signIn: { link: 'accounts', where: 'Settings → Claude & usage → Accounts → Codex', how: "one Codex account per computer: Add Codex account, then sign in with Codex's own login in their own terminal (the page shows the command)" },
    workers: true, containers: false,
    can: {
      profiles: true, skills: false, remoteControl: false, mcpStatus: true, awayMode: true, lockdownB: false, docker: false, permissionModes: false,
      managers: true, changesInput: false, namesShell: false, startHook: false, refusesCalls: false, alwaysRules: false, pauseHolds: false, sideChat: false, subagents: true,
    },
    account: CODEX_ACCOUNT,
    // OpenAI's names: gpt-…, the o-series (o3, o4-mini), codex-….
    models: '^(?:gpt-|o\\d|codex-)',
    job: { tool: 'codex_job', from: ['claude'] },
  },
  {
    // Over the Agent Client Protocol (issue #844), as a worker on macOS and Windows only: what the trial (docs/steps/acp-spike.md)
    // left unsafe or untried is refused, so it has none of the capabilities below.
    id: 'vibe', name: 'Mistral Vibe', maker: 'Mistral AI', on: { key: 'vibe', field: 'enabled', default: false },
    program: { key: 'vibe', field: 'program', value: 'a full path to vibe-acp, or null for vibe-acp on the PATH' },
    home: { key: 'vibe', field: 'home', value: "a full path to the home folder Vibe is signed in with, or null for the one in Ledung's data folder" },
    signIn: { link: 'accounts', where: "the person's own terminal", how: "Vibe's own browser sign-in, once per computer: a session that isn't signed in ends with the command to run" },
    workers: true, containers: false,
    account: 'Mistral Vibe (Mistral AI)',
    models: '^(?:mistral-|devstral|codestral|magistral)',
  },
  {
    // Over the Agent Client Protocol too (issue #931), as a worker on macOS only, with none of the capabilities either.
    id: 'antigravity', name: 'Antigravity', maker: 'Google', on: { key: 'antigravity', field: 'enabled', default: false },
    program: { key: 'antigravity', field: 'program', value: 'a full path to agy, or null for agy on the PATH' },
    signIn: { link: 'accounts', where: "the person's own terminal", how: "the person first accepts Google's terms for Antigravity and the Gemini API themselves, then makes an API key and puts it in the macOS Keychain with the command a session without one ends with. Commands an Antigravity session runs can see that key" },
    workers: true, containers: false,
    account: 'Antigravity (Google)',
    models: '^gemini-',
  },
] as const satisfies readonly AgentDef[];

/** The agents a session can run (issues #578, #598): every entry of AGENTS. */
export type ProviderId = typeof AGENTS[number]['id'];
export const PROVIDER_IDS = AGENTS.map((a) => a.id) as [ProviderId, ...ProviderId[]];

/** The agent that is always on, the default for every session (Claude Code): a project that names it stores nothing. */
export const DEFAULT_AGENT: ProviderId = AGENTS.find((a) => a.on === 'always')!.id;

/** What an agent this Ledung doesn't know can do: nothing, so no check takes it for Claude Code or Codex (issue #844). */
export const NO_CAPABILITIES: AgentCapabilities = {
  profiles: false, skills: false, remoteControl: false, mcpStatus: false, awayMode: false, lockdownB: false, docker: false, permissionModes: false,
  managers: false, changesInput: false, namesShell: false, startHook: false, refusesCalls: false, alwaysRules: false, pauseHolds: false, sideChat: false, subagents: false,
};

/** What a session's agent can do. No id: a session from before agents were recorded, which ran Claude Code. */
export function agentCan(id: string | undefined, agents: readonly AgentDef[] = AGENTS): AgentCapabilities {
  return agentById(id ?? DEFAULT_AGENT, agents)?.can ?? NO_CAPABILITIES;
}

/** Whether a session runs Claude Code: its id says so, or it is from before agents were recorded. */
export const isDefaultAgent = (id: string | undefined): boolean => (id ?? DEFAULT_AGENT) === DEFAULT_AGENT;

/**
 * The account an agent's usage is under when it isn't its project's Claude account (issue #580): its own, or for an
 * agent this Ledung doesn't know one named after it. Null: the project's Claude account.
 */
export function agentAccount(id: string | undefined, agents: readonly AgentDef[] = AGENTS): string | null {
  if (isDefaultAgent(id)) return null;
  return agentById(id!, agents)?.account ?? `${agentName(id!, agents)} (its own account)`;
}

/** Why a session on an agent this Ledung doesn't know is not run, on any agent. */
export const unknownAgent = (id: string): string =>
  `This session runs on "${id}", an agent this Ledung doesn't know, so Ledung does not run it. An agent it knows: ${(AGENTS as readonly AgentDef[]).filter((a) => a.on !== 'never').map((a) => `${a.id} (${a.name})`).join(', ')}.`;

/** A value at an agent's place in a config (the parsed one or the file's own object); its default when not there. */
export function agentValue(config: Record<string, unknown>, place: AgentConfigPlace): unknown {
  const top = config[place.key];
  const v = place.field === undefined ? top : top && typeof top === 'object' && !Array.isArray(top) ? (top as Record<string, unknown>)[place.field] : undefined;
  return v === undefined || v === null ? place.default ?? null : v;
}

/** Whether an agent is switched on in a config. */
export function agentOn(config: Record<string, unknown>, agent: AgentDef): boolean {
  return agent.on === 'always' || (agent.on !== 'never' && agentValue(config, agent.on) === true);
}

/** An agent's name by its id; an id this Ledung doesn't know, as it is. */
export function agentName(id: string, agents: readonly AgentDef[] = AGENTS): string {
  return agents.find((a) => a.id === id)?.name ?? id;
}

/** An agent by its id; undefined for one this Ledung doesn't know. */
export function agentById(id: string, agents: readonly AgentDef[] = AGENTS): AgentDef | undefined {
  return agents.find((a) => a.id === id);
}

/**
 * The agents a model name is known to be of (issue #751): those whose own names take it, and those that offer it here
 * (`offered`, by agent id: Codex's model/list). Empty: no agent claims it, so nothing can be said about it.
 */
export function modelAgents(model: string, offered: Readonly<Record<string, readonly string[]>> = {}, agents: readonly AgentDef[] = AGENTS): string[] {
  const m = model.trim();
  return agents.filter((a) => (a.models !== undefined && new RegExp(a.models, 'i').test(m)) || (offered[a.id] ?? []).includes(m)).map((a) => a.id);
}
