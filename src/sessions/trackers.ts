// Other trackers (issue #513 part 3, docs/steps/project-signature.md "Other trackers: recorded always, signed after
// one question"). Another MCP server's write tools (Linear, Jira and the like) are picked out from the server's own
// tool list; every call of one is recorded for the Outbox while the project records, and, when the project's
// other-trackers text isn't empty, the field the person chose for that tool gets the text as the call passes.
//
// A courtesy line, not a security boundary: a failure anywhere here lets the call go through as it was.
import crypto from 'node:crypto';
import { marker } from '../gh/stand-in.ts';
import type { TrackerToolInfo } from '../shared/protocol.ts';

export type { TrackerToolInfo };

/** A tool as Claude Code's mcpServerStatus lists it: name, description and annotations, no input schema. */
export interface ListedTool {
  name?: unknown;
  description?: unknown;
  annotations?: { readOnly?: unknown; destructive?: unknown } | null;
}

/** A write tool of another server, by its full name (`mcp__<server>__<tool>`). */
export interface WriteTool {
  server: string;
  tool: string;
  /** How the settings name it: "linear: create_comment". */
  label: string;
  /** Its site keeps HTML comments hidden (GitHub's own server, as checked for `gh` in part 2): the marker goes in too. */
  marker: boolean;
}

/** Words that make a tool a write, in its name or as the first word of its description. */
const WRITE_WORDS = new Set(['create', 'add', 'post', 'comment', 'reply', 'update', 'edit', 'delete', 'send', 'submit', 'publish']);
/** A name that starts with one of these reads, whatever else it says ("list_comments", "get_post"). */
const READ_WORDS = new Set(['get', 'list', 'search', 'find', 'read', 'fetch', 'query', 'view', 'show', 'lookup', 'describe', 'count', 'download', 'export']);

/** A tool's name in lower-case words: "createComment", "create-comment" and "create_comment" all give create, comment. */
export function nameWords(name: string): string[] {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** A description's leading verb as its stem: "Creates a comment" → "create", "Replies to" → "reply". */
function leadingVerb(description: string): string {
  const first = (/^\s*([A-Za-z]+)/.exec(description)?.[1] ?? '').toLowerCase();
  if (first.endsWith('ies')) return `${first.slice(0, -3)}y`;
  if (/(sh|ch|ss|x)es$/.test(first)) return first.slice(0, -2);
  if (first.endsWith('s') && !first.endsWith('ss')) return first.slice(0, -1);
  return first;
}

/**
 * Whether a listed tool writes (the design: "not marked readOnly …, whose name or description says create, add, post,
 * comment, reply, update, edit or delete"). A name that starts by reading ("list_comments") is never a write; the
 * description counts by its first word only, so "Lists the comments on an issue" stays a read.
 */
export function isWriteTool(t: ListedTool): boolean {
  if (typeof t.name !== 'string' || !t.name) return false;
  if (t.annotations?.readOnly === true) return false;
  const words = nameWords(t.name.replace(/^mcp__.*?__/, ''));
  if (READ_WORDS.has(words[0] ?? '')) return false;
  if (t.annotations?.destructive === true) return true;
  if (words.some((w) => WRITE_WORDS.has(w))) return true;
  return typeof t.description === 'string' && WRITE_WORDS.has(leadingVerb(t.description));
}

/** A server as mcpServerStatus lists it. */
export interface ListedServer {
  name?: unknown;
  source?: unknown;
  serverInfo?: { name?: unknown } | null;
  tools?: unknown;
}

/** A server's tools' full names, by Claude Code's own rule (mcp.ts): anything but letters, digits, _ and - made _. */
const fullName = (server: string, tool: string) => (tool.startsWith('mcp__') ? tool : `mcp__${server.replace(/[^a-zA-Z0-9_-]/g, '_')}__${tool}`);

/**
 * The write tools of every server but Ledung's own (by name, and every in-process `sdk` server, which only Ledung
 * registers), by full name.
 */
export function writeToolsOf(list: readonly ListedServer[], own: readonly string[]): Map<string, WriteTool> {
  const found = new Map<string, WriteTool>();
  for (const s of list) {
    const server = String(s?.name ?? '');
    if (!server || own.includes(server) || s.source === 'sdk') continue;
    // GitHub's own server only (review of PR #523, finding 3): a lookalike's site may show the comment as text.
    const github = /^github(-mcp-server)?$/i.test(String(s.serverInfo?.name ?? '')) || /^github$/i.test(server);
    for (const t of Array.isArray(s.tools) ? s.tools as ListedTool[] : []) {
      if (!t || !isWriteTool(t)) continue;
      const tool = String(t.name).replace(/^mcp__.*?__/, '');
      found.set(fullName(server, String(t.name)), { server, tool, label: `${server}: ${tool}`, marker: github });
    }
  }
  return found;
}

/**
 * Fields that may hold a secret: their values are never stored, as a target or otherwise, and they are never offered
 * for the signature (review of PR #523, finding 1: `api_key` matched the id rule and was kept as a post's target).
 */
const SECRET_FIELD = /(token|secret|passw(or)?d|auth|credential|cookie|api[_-]?key|access[_-]?key|private[_-]?key|session[_-]?key|signing[_-]?key|client[_-]?key)/i;
/** Fields that name what a call is about, never offered for the signature first. */
const ID_FIELD = /(^id$|_id$|Id$|^key$|_key$|Key$|^number$|_number$|Number$|^uuid$|url$|Url$|_url$)/;
/** Fields a signature usually goes in, offered first. */
const BODY_FIELD = /^(body|text|content|comment|description|message|markdown)$/i;

/** A call's string fields, as the question offers them: body-like first, ids last. */
export function stringFields(input: Record<string, unknown>): string[] {
  const names = Object.keys(input).filter((k) => typeof input[k] === 'string' && !SECRET_FIELD.test(k));
  const rank = (k: string) => (BODY_FIELD.test(k) ? 0 : ID_FIELD.test(k) ? 2 : 1);
  return names.sort((a, b) => rank(a) - rank(b));
}

/** What the call is about, for the repeat check: the first id-like field's value; "" when there is none. */
export function targetOf(input: Record<string, unknown>, except: string | null): string {
  for (const [k, v] of Object.entries(input)) {
    if (k === except || SECRET_FIELD.test(k) || !ID_FIELD.test(k)) continue;
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 300);
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return '';
}

/** A body's hash for the repeat check: no body is kept (design, "Ledung's own record"). */
export function bodyHash(body: string): string {
  return crypto.createHash('sha256').update(body.trim()).digest('hex').slice(0, 32);
}

/**
 * A body signed for a tracker: the text after a blank line, and the marker only where the site hides HTML comments.
 * null: nothing to add, or it is already signed: the marker, the text it ends with, or "via Ledung" anywhere (a tracker
 * that strips the marker never brings it back, design "When a tracker strips the marker").
 */
export function signTrackerBody(body: string, text: string, run: string | null, withMarker: boolean): string | null {
  if (!text.trim() || !body.trim()) return null;
  if (body.includes('<!-- ledung') || /via Ledung/i.test(body) || body.trimEnd().endsWith(text.trim())) return null;
  return `${body.replace(/\s+$/, '')}\n\n${text}${withMarker ? `\n${marker(run)}` : ''}`;
}

/**
 * The first web address in a tool's result, for the Outbox's link; null: none. Its query is dropped, so a presigned or
 * tokenised link is never stored whole; the #fragment stays, as it points at the comment (review of PR #523, finding 2).
 */
export function urlIn(response: unknown): string | null {
  let text: string;
  try {
    text = typeof response === 'string' ? response : JSON.stringify(response) ?? '';
  } catch {
    return null;
  }
  const m = /https?:\/\/[^\s"'<>\\)\]]+/.exec(text.slice(0, 200_000));
  if (!m) return null;
  try {
    const u = new URL(m[0]);
    return `${u.origin}${u.pathname}${u.hash}`.slice(0, 500);
  } catch {
    return null;
  }
}

/** A write that went out, as Ledung records it (no body: only a hash for the repeat check). */
export interface TrackerPost {
  project: string;
  sessionId: string;
  run: string | null;
  server: string;
  tool: string;
  target: string;
  url: string | null;
  signed: boolean;
  bodyHash: string | null;
  /** The tool succeeded; a failed call may still have reached the site, so it is kept, marked. */
  ok: boolean;
  /** Shown in the Outbox: the project records. A signed call is kept for the repeat check even when it doesn't. */
  listed: boolean;
}
