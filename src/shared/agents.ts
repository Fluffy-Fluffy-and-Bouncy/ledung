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

export interface AgentDef {
  readonly id: string;
  /** As the person knows it: "Claude Code", "Codex". */
  readonly name: string;
  readonly maker: string;
  /** Where on/off sits; 'always': it can't be switched off (Claude Code runs every manager). */
  readonly on: AgentConfigPlace | 'always';
  /** Its program: how to give it, and where it sits. */
  readonly program?: AgentConfigPlace & { value: string };
  /** Its sign-in folder for every session of it (Codex's CODEX_HOME); none: its accounts say it. */
  readonly home?: AgentConfigPlace & { value: string };
  /** Where the person adds its accounts and signs in, themselves: a link card's target and the page's words. */
  readonly signIn: { link: CardLink; where: string; how: string };
  /** Its sessions can be a project's workers; container projects too. */
  readonly workers: boolean;
  readonly containers: boolean;
  /**
   * Its own model names, as a pattern (issue #751): a workflow block that names one of them on another agent is refused,
   * so the model never reaches an agent that doesn't have it. A name no agent's pattern takes is left to the agent;
   * none: no name is known to be its.
   */
  readonly models?: string;
  /** The tool another agent's session hands it a bounded job with (Codex's codex_job, #573), and which agents have it. */
  readonly job?: { tool: string; from: readonly string[] };
}

export const AGENTS = [
  {
    id: 'claude', name: 'Claude Code', maker: 'Anthropic', on: 'always',
    program: { key: 'claudeExecutable', default: 'installed', value: '"installed", "bundled" or a full path to Claude Code' },
    signIn: { link: 'accounts', where: 'Settings → Claude & usage → Accounts', how: "this computer's own Claude login is enough to start; more accounts are other subscriptions, each signed in once with the command the page shows" },
    workers: true, containers: true,
    // Its aliases (opus, sonnet, haiku, fable, opusplan, with a [1m] or such after) and its full ids (claude-…).
    models: '^(?:claude-|opus|sonnet|haiku|fable)',
  },
  {
    id: 'codex', name: 'Codex', maker: 'OpenAI', on: { key: 'codex', field: 'enabled', default: false },
    program: { key: 'codex', field: 'program', value: "a full path to Codex, or null for codex on the PATH" },
    home: { key: 'codex', field: 'home', value: "a full path to Codex's sign-in folder (CODEX_HOME), or null for the Codex account Ledung makes" },
    signIn: { link: 'accounts', where: 'Settings → Claude & usage → Accounts → Codex', how: "one Codex account per computer: Add Codex account, then sign in with Codex's own login in their own terminal (the page shows the command)" },
    workers: true, containers: false,
    // OpenAI's names: gpt-…, the o-series (o3, o4-mini), codex-….
    models: '^(?:gpt-|o\\d|codex-)',
    job: { tool: 'codex_job', from: ['claude'] },
  },
] as const satisfies readonly AgentDef[];

/** The agents a session can run (issues #578, #598): every entry of AGENTS. */
export type ProviderId = typeof AGENTS[number]['id'];
export const PROVIDER_IDS = AGENTS.map((a) => a.id) as [ProviderId, ...ProviderId[]];

/** The agent that is always on, the default for every session (Claude Code): a project that names it stores nothing. */
export const DEFAULT_AGENT: ProviderId = AGENTS.find((a) => a.on === 'always')!.id;

/** A value at an agent's place in a config (the parsed one or the file's own object); its default when not there. */
export function agentValue(config: Record<string, unknown>, place: AgentConfigPlace): unknown {
  const top = config[place.key];
  const v = place.field === undefined ? top : top && typeof top === 'object' && !Array.isArray(top) ? (top as Record<string, unknown>)[place.field] : undefined;
  return v === undefined || v === null ? place.default ?? null : v;
}

/** Whether an agent is switched on in a config. */
export function agentOn(config: Record<string, unknown>, agent: AgentDef): boolean {
  return agent.on === 'always' || agentValue(config, agent.on) === true;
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
