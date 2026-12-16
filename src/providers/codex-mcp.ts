// A Codex session's MCP servers (issue #610): the ones its Ledung profile names, and nothing else. Card 1 (#603) keeps
// the person's own Codex config out, so a profile's servers are given per thread, in thread/start's (and
// thread/resume's) `config`, where Ledung's own keys (the permission profile, approvals) are set after them.
//
// What keeps the person in charge (brief section 5): every tool of every server is set to ask
// (`default_tools_approval_mode = "prompt"`), and Codex asks as an MCP elicitation tagged `codex_approval_kind:
// "mcp_tool_call"` (seen with a real Codex 0.175.0 and a stand-in server, 2026-12-17). Ledung answers it through the
// session's gate, the same one its commands and Ledung tools pass (#604), under the tool's Claude Code name
// (`mcp__<server>__<tool>`), so a tool on the project's sensitive list reaches the person. An elicitation that is not
// such an approval (a server asking the person for input) is still declined.
//
// And no server the profile didn't name: Codex's `apps` feature adds the ChatGPT account's connectors as an MCP server
// of its own (`codex_apps`, seen in the same check), so it is switched off for every thread.
import type { McpServerInfo } from '../shared/protocol.ts';
import type { Profile } from '../sessions/profiles.ts';

/** How every tool of a profile's server is run: asked first (Codex's AppToolApproval). */
export const CODEX_MCP_APPROVAL = 'prompt';

/** The name Codex takes for an MCP server: what its tools' names are made of. */
const SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** A profile's servers as Codex's `mcp_servers`, and the ones Codex can't take, each with why. */
export interface CodexMcpServers {
  servers: Record<string, Record<string, unknown>>;
  left: { name: string; why: string }[];
}

/**
 * The profile's MCP servers in Codex's config form, each tool set to ask. "all" and "none" give none: "all" is the
 * person's own setup, and for Codex that is their Codex folder, which card 1 (#603) keeps out. A server Codex can't
 * run (SSE, which Codex doesn't speak, or a name it can't take) is left out, and said.
 */
export function codexMcpServers(profileServers: Profile['mcpServers'] | undefined, ledung = 'ledung', taken: readonly string[] = []): CodexMcpServers {
  const out: CodexMcpServers = { servers: {}, left: [] };
  if (!profileServers || typeof profileServers !== 'object') return out;
  const off = takenTools(taken);
  for (const [name, s] of Object.entries(profileServers)) {
    if (!SERVER_NAME.test(name)) {
      out.left.push({ name, why: 'Codex takes a server name of letters, digits, "_" and "-" only' });
      continue;
    }
    // In any spelling (the profile check refuses only the exact one): its calls would read as Ledung's own tools.
    if (name.toLowerCase() === ledung.toLowerCase()) {
      out.left.push({ name, why: "it is Ledung's own tools' name" });
      continue;
    }
    // What the profile takes away from a Claude session takes it from a Codex one too (self-check finding 1): the whole
    // server, or its tools as Codex's disabled_tools, which Ledung writes itself (a profile may not).
    if (off.server(name)) {
      out.left.push({ name, why: 'the profile takes it away (disallowedTools or a deny rule)' });
      continue;
    }
    const disabled = off.tools(name);
    const ask = { default_tools_approval_mode: CODEX_MCP_APPROVAL, ...(disabled.length ? { disabled_tools: disabled } : {}) };
    // Field by field, never the entry as written: nothing in it reaches Codex but where the server is.
    if ('command' in s) {
      out.servers[name] = {
        command: s.command, ...(s.args?.length ? { args: s.args } : {}), ...(s.env && Object.keys(s.env).length ? { env: s.env } : {}), ...ask,
      };
    } else if (s.type === 'http') {
      out.servers[name] = { url: s.url, ...(s.headers && Object.keys(s.headers).length ? { http_headers: s.headers } : {}), ...ask };
    } else {
      out.left.push({ name, why: 'Codex speaks to MCP servers over stdio and streamable HTTP, not SSE' });
    }
  }
  return out;
}

/**
 * The MCP tools a profile takes away (its disallowedTools and its settings' permissions.deny, as Claude Code reads
 * them): `mcp__<server>` the whole server, `mcp__<server>__<tool>` one tool; a rule with a "(…)" part limits a call's
 * input, which Codex can't, so it is read as the whole tool. Any wildcard that could reach a server's tools takes the
 * whole server: narrower than Claude Code might be, never wider.
 */
export function takenTools(rules: readonly string[]): { server: (name: string) => boolean; tools: (name: string) => string[] } {
  // Compared without case (self-check round 2), as the filter reads them.
  const names = rules.map((r) => r.trim().replace(/\(.*$/s, '')).filter((r) => r.toLowerCase().startsWith('mcp__') || r.includes('*'));
  const prefix = (name: string) => `mcp__${name}__`.toLowerCase();
  return {
    // A wildcard takes the whole server when it could reach any of its tools: its text before the first "*" and the
    // server's prefix agree as far as either goes (`mcp__b__del*`, `mcp__*__delete` and `*delete` all reach `b`).
    server: (name) => names.some((raw) => {
      const r = raw.toLowerCase();
      if (r === `mcp__${name}`.toLowerCase() || r === prefix(name)) return true;
      if (!r.includes('*')) return false;
      const head = r.slice(0, r.indexOf('*'));
      return head.startsWith(prefix(name)) || prefix(name).startsWith(head);
    }),
    tools: (name) => [...new Set(names.filter((r) => !r.includes('*') && r.toLowerCase().startsWith(prefix(name)) && r.length > prefix(name).length).map((r) => r.slice(prefix(name).length)))],
  };
}

/** A tool call Codex asks the person about (an elicitation tagged mcp_tool_call), or null for any other elicitation. */
export interface McpToolApproval {
  server: string;
  tool: string;
  input: Record<string, unknown>;
  message: string;
}

/** The tool call an `mcpServer/elicitation/request` asks about, or null when it is not a tool call's approval. */
export function mcpToolApproval(p: any): McpToolApproval | null {
  const meta = p?._meta;
  if (!meta || typeof meta !== 'object' || meta.codex_approval_kind !== 'mcp_tool_call') return null;
  if (typeof p.serverName !== 'string' || !p.serverName || typeof meta.tool_name !== 'string' || !meta.tool_name) return null;
  const params = meta.tool_params;
  return {
    server: p.serverName, tool: meta.tool_name,
    input: params && typeof params === 'object' && !Array.isArray(params) ? params : {},
    message: typeof p.message === 'string' ? p.message : '',
  };
}

/** Codex's answer to an elicitation: accept runs the tool call it asked about, decline refuses it and the turn goes on. */
export const elicitationAnswer = (allow: boolean) => ({ action: allow ? 'accept' : 'decline', content: allow ? {} : null, _meta: null });

/**
 * The servers `mcpServerStatus/list` gave, as the page and a manager read Claude Code's. Every one may be reloaded:
 * Ledung's own tools are Codex dynamic tools, not an MCP server.
 */
export function codexMcpStatus(data: unknown): McpServerInfo[] {
  return (Array.isArray(data) ? data : []).filter((s) => typeof s?.name === 'string').map((s) => ({
    name: s.name,
    status: typeof s.runtimeStatus === 'string' ? s.runtimeStatus : 'unknown',
    error: typeof s.toolsError === 'string' && s.toolsError ? s.toolsError : null,
    version: s.serverInfo?.name ? `${s.serverInfo.name} ${s.serverInfo.version ?? ''}`.trim() : null,
    tools: s.tools && typeof s.tools === 'object' ? Object.keys(s.tools).length : 0,
    canReconnect: true,
  }));
}

/** What a reconnect of a Codex session's server does: Codex reloads all its servers, which start again at the next turn. */
export const CODEX_RELOAD_NOTE = "Codex reloads all of a session's MCP servers at once, not one: they start again at its next turn.";
