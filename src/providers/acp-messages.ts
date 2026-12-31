// What an ACP agent says, as the messages Ledung stores and the page shows (issue #844): the Agent Client Protocol's
// lines (one JSON-RPC message each) turned into Claude Code's message shapes, as codexMessage does for Codex. An agent
// streams its words in pieces, so this keeps the piece being said and gives it whole once something else follows. The
// session (at the host's line, for the store) and the connection (for the session's stream) each have one of their own
// and read the same lines, so what a request of Ledung's was for is in its id (acpRequestId), not in shared memory.
import type { AcpAgent } from './acp-agents.ts';

/** What a request of Ledung's is for: its answer is read by this. */
export type AcpRequestKind = 'init' | 'new' | 'resume' | 'clear' | 'prompt' | 'compact' | 'set' | 'limits';

/** Ledung's own request id: unique to the connection (a reattached agent may still answer an older one), naming its kind. */
export const acpRequestId = (unique: string, kind: AcpRequestKind, n: number) => `ledung-${unique}-${kind}-${n}`;

/** What an answered request of Ledung's was for; null: not one of Ledung's. */
export function acpRequestKind(id: unknown): AcpRequestKind | null {
  return (/^ledung-[0-9a-f]+-([a-z]+)-\d+$/.exec(String(id))?.[1] as AcpRequestKind | undefined) ?? null;
}

/** JSON-RPC codes ACP agents answer with: ACP's own "sign in needed", and Vibe's "a turn is running" and "limit reached". */
export const ACP_SIGN_IN_NEEDED = -32000;

/** A tool call as the agent described it so far: its updates merged. */
export interface AcpCall {
  /** The agent's own name for the tool; undefined when it said none. */
  tool?: string;
  input?: unknown;
  title?: string;
}

/** A tool call as Ledung names it: Claude Code's names, so the page, the grants and the sensitive check know it. */
export interface NamedCall {
  name: string;
  input: Record<string, unknown>;
  /** Why only the person may allow it. */
  personOnly?: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The names agents give the file a call is about (Vibe 3.2.9 shows `filePath` for what its model calls `path`). */
const FILE_KEYS = ['file_path', 'filePath', 'path'];
/** An edit's fields as the page's diff reads them. */
const EDIT_KEYS: Readonly<Record<string, string>> = { oldString: 'old_string', newString: 'new_string', replaceAll: 'replace_all' };
const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'Grep']);

/** A file call's input with its file as `file_path`, which the sensitive list reads; null when it names two or none. */
function withFile(name: string, input: Record<string, unknown>): Record<string, unknown> | null {
  const files = new Set(FILE_KEYS.map((k) => input[k]).filter((v) => v !== undefined && v !== null));
  const [file] = files;
  // A search with no folder is one of the project's.
  if (!files.size && name === 'Grep') return input;
  if (files.size !== 1 || typeof file !== 'string' || !file.trim()) return null;
  const rest = Object.entries(input).filter(([k, v]) => !FILE_KEYS.includes(k) && v !== null).map(([k, v]) => [EDIT_KEYS[k] ?? k, v]);
  return { file_path: file, ...Object.fromEntries(rest) };
}

/**
 * A call as Ledung judges and shows it; null when it doesn't say what it would do (no tool, or a shell call with no
 * command), which is never allowed without the person (issue #844). Anything that carries a command is a shell command,
 * whatever the agent calls the tool, so the sensitive list reads it.
 */
export function namedCall(call: AcpCall | null | undefined, agent: AcpAgent, server: string): NamedCall | null {
  if (!call?.tool) return null;
  const as = { tool: call.tool, input: isObject(call.input) ? call.input : {} };
  const { tool, input } = agent.plain?.(as.tool, as.input) ?? as;
  if (!tool) return null;
  const own = agent.ownTool(tool);
  // An agent that names the server apart from the tool can't be calling its shell here.
  if (own !== null && agent.plain) return { name: `mcp__${server}__${own}`, input };
  if (typeof input.command === 'string') {
    if (!input.command.trim()) return null;
    const personOnly = agent.personOnly?.(as.tool, as.input);
    return {
      name: 'Bash', input: { command: input.command, ...(typeof input.cwd === 'string' ? { cwd: input.cwd } : {}), ...(personOnly && typeof input.description === 'string' ? { description: input.description } : {}) },
      ...(personOnly ? { personOnly } : {}),
    };
  }
  if (own !== null) return { name: `mcp__${server}__${own}`, input };
  const known = agent.tools[agent.toolGroups.reduce((t, g) => (t.startsWith(g) ? t.slice(g.length) : t), tool)];
  if (known === 'Bash') return null;
  // A tool whose call always has fields came with none: what it would do isn't said.
  if (known && known !== 'TodoWrite' && !Object.keys(input).length) return null;
  if (known && FILE_TOOLS.has(known)) {
    const file = withFile(known, input);
    return file && { name: known, input: file };
  }
  return { name: known ?? tool, input };
}

const assistant = (id: string, content: unknown[]) => ({ type: 'assistant', message: { id, role: 'assistant', content }, parent_tool_use_id: null });
const toolResult = (id: string, content: string, isError: boolean) => ({
  type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, parent_tool_use_id: null,
});

/** A tool's output as text: what a shell printed, else the text in its content. */
function outputText(u: any): string {
  const raw = u.rawOutput;
  if (typeof raw === 'string') return raw;
  if (typeof raw?.output === 'string' && raw.output) return raw.output;
  if (typeof raw?.stdout === 'string' || typeof raw?.stderr === 'string') return [raw.stdout, raw.stderr].filter(Boolean).join('\n');
  const said = (Array.isArray(u.content) ? u.content : []).map((c: any) => c?.content?.text ?? (c?.type === 'diff' ? `Changed: ${c.path}` : '')).filter(Boolean).join('\n');
  if (said) return said;
  if (typeof raw?.content === 'string') return raw.content;
  return raw === undefined || raw === null ? '' : JSON.stringify(raw);
}

const ENDED = new Set(['completed', 'failed', 'cancelled']);

/** The line types made for Ledung's own use: read for usage and limits, never stored or shown. */
export const ACP_INTERNAL_TYPES: ReadonlySet<string> = new Set(['acp_usage', 'acp_context', 'acp_limits']);

/** The value of one of the agent's settings in an answer or update that lists them. */
export function acpOption(options: unknown, id: string): string | undefined {
  const o = (Array.isArray(options) ? options : []).find((x) => x?.id === id);
  return typeof o?.currentValue === 'string' ? o.currentValue : undefined;
}

export class AcpMessages {
  private readonly agent: AcpAgent;
  private readonly server: string;
  private readonly cwd: string;
  private thread: string | null;
  private model: string | null = null;
  /** The words being said, piece by piece. */
  private saying: { kind: 'text' | 'thinking'; id: string; text: string } | null = null;
  private readonly calls = new Map<string, AcpCall & { shown?: string; ended?: boolean; announced?: boolean }>();
  private n = 0;

  /** `server`: the name Ledung's tools have (LedungToolSet.name); `thread`: the agent's session, when already known. */
  constructor(agent: AcpAgent, server: string, cwd: string, thread: string | null) {
    this.agent = agent;
    this.server = server;
    this.cwd = cwd;
    this.thread = thread;
  }

  /** Words are being said that no message carries yet: their lines are not handled until one does. */
  get holding(): boolean {
    return this.saying !== null;
  }

  /** What is known of a call from this connection's lines. */
  call(id: string): AcpCall | undefined {
    return this.calls.get(id);
  }

  /** The words said so far, as a message, when nothing more follows them (the agent ended). */
  flush(): Record<string, unknown>[] {
    const s = this.saying;
    this.saying = null;
    if (!s?.text.trim()) return [];
    return [assistant(s.id, [s.kind === 'text' ? { type: 'text', text: s.text } : { type: 'thinking', thinking: s.text }])];
  }

  /** The messages one line makes, in order; none for a line that shows nothing (yet). */
  take(m: any): Record<string, unknown>[] {
    if (!m || typeof m !== 'object') return [];
    if (m.method === 'session/update') return this.update(m.params?.update);
    // A request that carries its call (a subagent's, whose calls the agent doesn't stream).
    if (m.method === 'session/request_permission') return m.params?.toolCall ? this.callUpdate(m.params.toolCall) : [];
    if (m.method !== undefined) return [];
    const kind = acpRequestKind(m.id);
    return kind ? this.answer(kind, m) : [];
  }

  private say(kind: 'text' | 'thinking', u: any): Record<string, unknown>[] {
    const text = u.content?.type === 'text' ? u.content.text : undefined;
    if (typeof text !== 'string' || !text) return [];
    const id = typeof u.messageId === 'string' ? u.messageId : null;
    if (this.saying && this.saying.kind === kind && (id === null || this.saying.id === id)) {
      this.saying.text += text;
      return [];
    }
    const before = this.flush();
    this.saying = { kind, id: id ?? `acp-${this.thread ?? ''}-${this.n++}`, text };
    return before;
  }

  private update(u: any): Record<string, unknown>[] {
    switch (u?.sessionUpdate) {
      case 'agent_message_chunk':
        return this.say('text', u);
      case 'agent_thought_chunk':
        return this.say('thinking', u);
      case 'tool_call':
      case 'tool_call_update':
        return this.callUpdate(u);
      case 'usage_update':
        return typeof u.used === 'number' ? [{ type: 'acp_context', used: u.used, ...(typeof u.size === 'number' && u.size > 0 ? { size: u.size } : {}) }] : [];
      case 'config_option_update':
        return this.modelNow(u.configOptions);
      default:
        return [];
    }
  }

  private callUpdate(u: any): Record<string, unknown>[] {
    if (typeof u?.toolCallId !== 'string') return [];
    const id: string = u.toolCallId;
    const call = this.calls.get(id) ?? {};
    if (typeof u._meta?.tool_name === 'string') call.tool = u._meta.tool_name;
    else if (typeof u.name === 'string') call.tool = u.name;
    const raw = u.rawInput ?? u.args;
    if (raw !== undefined && raw !== null) call.input = raw;
    if (typeof u.title === 'string') call.title = u.title;
    if (u.sessionUpdate === 'tool_call') call.announced = true;
    this.calls.set(id, call);
    const out: Record<string, unknown>[] = [];
    const ended = ENDED.has(u.status) && !call.ended;
    const named = namedCall(call, this.agent, this.server);
    // Shown once it says what it does, and again if that changes, so the store always has what would run (a request
    // the agent sends again after a restart names only the call). One that began before a restart is in the store: only
    // its end is told here.
    const shown = named ?? (ended && !call.shown && call.announced ? { name: call.tool ?? 'Unknown call', input: isObject(call.input) ? call.input : { title: call.title ?? '' } } : null);
    if (shown && JSON.stringify([shown.name, shown.input]) !== call.shown && !call.ended) {
      call.shown = JSON.stringify([shown.name, shown.input]);
      out.push(assistant(`${id}:${this.n++}`, [{ type: 'tool_use', id, name: shown.name, input: shown.input }]));
    }
    if (ended) {
      call.ended = true;
      out.push(toolResult(id, outputText(u) || (u.status === 'cancelled' ? 'Not run: cancelled.' : ''), u.status !== 'completed'));
    }
    // What was being said comes first.
    return out.length ? [...this.flush(), ...out] : [];
  }

  private init(model: string | null): Record<string, unknown>[] {
    this.model = model;
    return this.thread ? [{ type: 'system', subtype: 'init', session_id: this.thread, model: model ?? this.agent.name, cwd: this.cwd, provider: this.agent.id }] : [];
  }

  /** The agent names its settings: a changed model is the session's new init. */
  private modelNow(options: unknown): Record<string, unknown>[] {
    const model = acpOption(options, this.agent.modelOption);
    return model && this.thread && model !== this.model ? this.init(model) : [];
  }

  private answer(kind: AcpRequestKind, m: any): Record<string, unknown>[] {
    const r = m.result;
    switch (kind) {
      case 'new':
      case 'resume':
      case 'clear': {
        if (!r) return [];
        if (typeof r.sessionId === 'string') this.thread = r.sessionId;
        const init = this.init(acpOption(r.configOptions, this.agent.modelOption) ?? null);
        return kind === 'clear' ? [...this.flush(), { type: 'conversation_reset' }, ...init, this.result(m.id, 'success', false, '', 0)] : init;
      }
      case 'set':
        return this.modelNow(r?.configOptions);
      case 'limits':
        return r ? [{ type: 'acp_limits', windows: accountWindows(r) }] : [];
      case 'prompt':
      case 'compact': {
        // Refused because a turn runs: the connection sends it again, so no turn ended.
        if (m.error && m.error.code === this.agent.busyCode) return [];
        // Antigravity says a failed turn, a used-up quota among them, as its answer's last words and ends as if all went well.
        const failed = this.agent.failedText && this.saying?.kind === 'text' && this.agent.failedText.test(this.saying.text) ? this.saying.text.trim() : null;
        if (failed) this.saying = null;
        const said = this.flush();
        const turns = kind === 'compact' ? 0 : 1;
        if (m.error) return [...said, this.result(m.id, 'error_during_execution', true, acpErrorText(m.error, this.agent), turns)];
        const usage = r?.usage ? [{ type: 'acp_usage', id: `acp:${this.thread ?? ''}:${m.id}`, model: this.model, usage: r.usage }] : [];
        if (kind === 'compact') said.push({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual' }, parent_tool_use_id: null });
        const stop = String(r?.stopReason ?? 'end_turn');
        if (failed && stop !== 'cancelled') return [...said, ...usage, this.result(m.id, 'error_during_execution', true, failed, turns)];
        if (stop === 'end_turn') return [...said, ...usage, this.result(m.id, 'success', false, '', turns)];
        if (stop === 'cancelled') return [...said, ...usage, this.result(m.id, 'error_during_execution', false, '', turns)];
        return [...said, ...usage, this.result(m.id, 'error_during_execution', true, STOPS[stop] ?? `${this.agent.name} stopped: ${stop}.`, turns)];
      }
      default:
        return [];
    }
  }

  /** The end of a turn Ledung didn't start (agents may start one, or finish one after a resume). */
  ownTurnEnded(): Record<string, unknown>[] {
    return [...this.flush(), this.result('own', 'success', false, '', 1)];
  }

  private result(_id: unknown, subtype: string, isError: boolean, text: string, turns: number): Record<string, unknown> {
    return { type: 'result', subtype, is_error: isError, num_turns: turns, duration_ms: 0, result: text, session_id: this.thread, ...(text ? { errors: [text] } : {}) };
  }
}

const STOPS: Record<string, string> = {
  max_tokens: 'The answer reached the most tokens the model may write, so it stopped there.',
  max_turn_requests: 'The turn reached the most model calls it may make, so it stopped there.',
  refusal: 'The model refused to go on.',
};

/** An agent's error in words; a reached limit with when it lifts. */
export function acpErrorText(error: any, agent: AcpAgent): string {
  if (error?.code === ACP_SIGN_IN_NEEDED) return `${agent.name} is not signed in.`;
  const text = typeof error?.message === 'string' && error.message ? error.message : `${agent.name} answered with an error.`;
  const until = typeof error?.data?.resetAt === 'string' ? ` It resets at ${error.data.resetAt}.` : '';
  return `${text}${until}`;
}

/**
 * The plan's windows in the agent's account answer, and nothing else of it: the answer also names the organisation and
 * the workspace, which Ledung neither stores nor shows (docs/steps/acp-spike.md).
 */
export function accountWindows(r: any): { name: string; percent: number; resetsAt: number | null }[] {
  const at = (v: unknown) => {
    const t = typeof v === 'string' ? Date.parse(v) : NaN;
    return Number.isFinite(t) ? t : null;
  };
  const b = r?.budget;
  if (!isObject(b)) return [];
  const windows = (Array.isArray(b.windows) ? b.windows : []).flatMap((w: any) =>
    (/^[a-z_]{1,20}$/.test(String(w?.name)) && typeof w.usagePercentage === 'number' ? [{ name: String(w.name), percent: w.usagePercentage, resetsAt: at(w.resetsAt) }] : []));
  return [...(typeof b.usagePercentage === 'number' ? [{ name: 'month', percent: b.usagePercentage, resetsAt: at(b.resetAt) }] : []), ...windows];
}
