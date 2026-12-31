// Agents that speak the Agent Client Protocol (ACP), as one provider (issue #844; the trial is docs/steps/acp-spike.md,
// #843). Ledung starts the agent through the session host, as it starts the others, and speaks JSON-RPC on its lines: a
// session of the agent's per Ledung session, a session/prompt per turn. What differs between agents is in acp-agents.ts.
//
// What keeps the person in charge (brief section 5):
// - The agent's approval mode is set after every start and resume, and the session ends unless the agent confirms it. A
//   mode that changes later ends it too.
// - Every request goes through the session's gate (start.onPermission), as a Codex session's: sensitive ones only to the
//   person, the rest by grants and the manager. A request names only its call, so what it would do is read from the call
//   the agent announced; one that can't be found is the person's alone, shown as unknown.
// - Ledung answers "allow once" or "reject once", never one of the agent's "always" options: those would be kept by the
//   agent and let later calls run without Ledung.
// - A waiting request survives a Ledung restart (the host sends it again) and an agent's own restart (it asks again on
//   resume).
import crypto from 'node:crypto';
import readline from 'node:readline';
import type { HostConnection } from '../host/client.ts';
import type { PermissionMode } from '../shared/protocol.ts';
import type { AgentConnection, AgentProvider, AgentStart, PermissionAnswer, PromptInput } from './provider.ts';
import type { AcpAgent } from './acp-agents.ts';
import { ACP_INTERNAL_TYPES, ACP_SIGN_IN_NEEDED, AcpMessages, acpErrorText, acpOption, acpRequestId, namedCall, type AcpRequestKind, type NamedCall } from './acp-messages.ts';
import { Messages } from './messages.ts';

/** An MCP server as ACP's session/new and session/resume take it, over stdio. */
export interface AcpMcpServer {
  name: string;
  command: string;
  args: string[];
  env: { name: string; value: string }[];
}

/** A prompt that waits: as the session gave it, or already put together and refused because a turn runs. */
type Waiting = PromptInput | Built;
interface Built { kind: 'prompt' | 'compact'; blocks: unknown[] }

/**
 * What this connection knows and the agent doesn't, saved at each change: these agents take no message during a turn, so
 * one sent meanwhile is only here, and a Ledung restart must not lose it.
 */
export interface AcpSaved {
  /** The agent confirmed the mode that asks for the session that is open. */
  confirmed: boolean;
  /** The instructions go with the next prompt. */
  instructionsDue: boolean;
  /** Prompts not sent yet; a /clear stays until it is done. */
  queue: Waiting[];
  /** The prompt the agent has, by its request's id: it may still refuse it. */
  sent: (Built & { id: string }) | null;
  /** One the agent had before that, whose end may have been missed: only its answer says it wasn't. */
  earlier?: string | null;
  /** Context-only prompts (a `!` command's output, #212), sent with the next prompt that starts a turn. */
  context: string[];
  /** What Ledung declined since the last prompt, and why: the agent's answer has no room for a reason. */
  told: string[];
  /** Requests that wait for an answer now, by the call's id, in words: an agent that doesn't send them again loses them when it dies. */
  asked?: Record<string, string>;
}

export interface AcpExtra {
  agent: AcpAgent;
  /** The program and its arguments, as the host starts it (Vibe: inside macOS's sandbox). */
  program: { command: string; args: string[] };
  /** Ledung's tool server, given at a start and again at every resume. */
  mcpServers: AcpMcpServer[];
  /** Reattaching after a Ledung restart: the agent is running with this session open; nothing is started again. */
  reattachThread?: string;
  /** A turn was running when Ledung let go of the session it now reattaches to. */
  turnRunning?: boolean;
  /** Ledung's lines for a prompt (the time, the context, a delivery's context). */
  promptContext?: (text: string) => Promise<string>;
  /** The instructions sent with the first message of each new conversation, and again after a compact. */
  instructions?: () => Promise<string>;
  /** What a restart of either side must not lose, kept by the session (AcpSaved). */
  saved?: { read: () => AcpSaved | null; write: (s: AcpSaved) => void };
  /** A call Ledung has stored, by its id: what a request names after either side restarted. */
  knownCall?: (id: string) => NamedCall | undefined;
  /** Throws unless the agent still has the settings Ledung wrote, by which it asks: read before a prompt is sent. */
  confirm?: () => void;
  /** Whether this read is of a file the agent keeps for itself, which asks nobody. */
  ownFile?: (input: Record<string, unknown>) => boolean;
  /** Whether Ledung's hook was shown this call and let it on; left out: the agent stops a call by itself when the hook doesn't run. */
  hookSaw?: (id: string, tool: string, input: unknown) => boolean;
  /** With hookSaw: how long the agent may take over its hook. A call still running after that is past it. */
  hookLimitMs?: number;
  /** Something for the transcript. */
  note?: (text: string) => void;
  /** A prompt goes to the agent now. */
  sending?: () => void;
  /** A tool call ended or a turn did: the hook may have held a command meanwhile. */
  checkHeld?: () => void;
  /** What a command printed, as it ended: not what a file has that was read or searched. */
  printed?: (output: string) => void;
  /** How to sign in, for a session that finds it isn't. */
  signInHelp: string;
  /** How long an agent's own turn must be quiet after its last usage report to count as ended; for tests. */
  quietMs?: number;
  /** How long a turn may say nothing before the transcript says so; for tests. */
  silentMs?: number;
  /** How long a turn from before a restart must be quiet before the next prompt is tried; for tests. */
  unseenMs?: number;
}

/** JSON-RPC's "method not found", the answer to a request Ledung does not take. */
const NOT_HANDLED = -32601;
/** How long to wait before a prompt refused because a turn runs is sent again. */
const BUSY_RETRY_MS = 1000;
/** A turn that says nothing this long is pointed out, as an agent can hang without an error (the trial's point 10). */
const SILENT_MS = 5 * 60_000;

/** A turn that isn't this connection's may have ended unseen: this quiet, the next prompt is tried. */
const UNSEEN_END_MS = 10_000;

/** An error answer of the agent's, with its code. */
class AcpError extends Error {
  readonly code: number | undefined;
  constructor(message: string, code: number | undefined) {
    super(message);
    this.code = code;
  }
}

/** The answer to a permission request that is dropped with its turn. */
const CANCELLED = { outcome: { outcome: 'cancelled' } };

/**
 * Ledung's answer as one of the options the request offers, chosen by its kind: allow_once or reject_once only. With no
 * such option the call doesn't run (cancelled): an "always" one is never taken in its place.
 */
export function acpOutcome(answer: PermissionAnswer, options: unknown): Record<string, unknown> {
  const kind = answer.behavior === 'allow' ? 'allow_once' : 'reject_once';
  const option = (Array.isArray(options) ? options : []).find((o) => o?.kind === kind && typeof o.optionId === 'string');
  return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : CANCELLED;
}

const text = (t: string) => ({ type: 'text', text: t });

/** The person's images as ACP content. */
function imageBlocks(images: PromptInput['images']): Record<string, unknown>[] {
  return images.flatMap((i) => {
    const s = (i as { source?: { type?: string; media_type?: string; data?: string } }).source;
    return s?.type === 'base64' && s.data ? [{ type: 'image', data: s.data, mimeType: s.media_type }] : [];
  });
}

/** A running ACP agent behind the host, with one session of its own. */
export class AcpConnection implements AgentConnection {
  readonly provider: AcpAgent['id'];
  private readonly agent: AcpAgent;
  private readonly host: HostConnection;
  private readonly start: AgentStart;
  private readonly extra: AcpExtra;
  private readonly stream = new Messages();
  private readonly lines: AcpMessages;
  private readonly unique = crypto.randomBytes(4).toString('hex');
  private nextId = 0;
  private readonly waiting = new Map<string, { resolve: (r: any) => void; reject: (e: Error) => void }>();
  /** The agent's permission requests being answered, by their JSON-RPC id. */
  private readonly answering = new Map<string, { id: string | number; abort: AbortController }>();
  private thread: string | null;
  private model: string | undefined;
  private effort: string | undefined;
  private readonly saved: AcpSaved;
  private saveFailed = false;
  private heardAt = Date.now();
  private wake: (() => void) | null = null;
  /** A prompt of this connection's is running. */
  private prompting = false;
  /** A turn runs that this connection didn't start: the agent's own, or one from before a restart. */
  private ownTurn: boolean;
  private quiet: ReturnType<typeof setTimeout> | null = null;
  private silent: ReturnType<typeof setTimeout> | null = null;
  private modeConfirmed = false;
  private closed = false;
  /** The calls this connection saw begin, by id: whether each asked. */
  private readonly begun = new Map<string, boolean>();
  /** Those of them that haven't ended, by id: since when. */
  private readonly going = new Map<string, number>();
  /** When a call last ended or a request was last answered: one that waited its turn starts then. */
  private settledAt = 0;
  private overdue: ReturnType<typeof setTimeout> | null = null;
  readonly ready: Promise<void>;

  constructor(host: HostConnection, start: AgentStart, extra: AcpExtra) {
    this.host = host;
    this.start = start;
    this.extra = extra;
    this.agent = extra.agent;
    this.provider = extra.agent.id;
    this.thread = extra.reattachThread ?? null;
    this.model = start.model;
    this.effort = start.effort;
    this.ownTurn = !!extra.reattachThread && !!extra.turnRunning;
    const before = extra.saved?.read() ?? null;
    this.saved = {
      confirmed: false, instructionsDue: !start.resume, queue: [], sent: null, context: [], told: [],
      ...(extra.reattachThread ? before : start.resume && before ? { instructionsDue: before.instructionsDue, context: before.context, told: before.told } : {}),
    };
    // What waited for an answer when the agent died with nobody there to say it (a crash of the computer).
    if (!extra.reattachThread && before) this.saved.told.push(...this.lost(before.asked));
    this.saved.asked = extra.reattachThread ? before?.asked ?? {} : {};
    // A new process has no turn to wait for: what an earlier one never got isn't sent by surprise.
    const lost = extra.reattachThread ? 0 : before?.queue.filter((q) => ('blocks' in q ? q.kind === 'prompt' : !q.contextOnly && !q.text.startsWith('/'))).length ?? 0;
    if (lost) extra.note?.(`${lost === 1 ? 'A message' : `${lost} messages`} sent while ${this.agent.name} worked had not reached it when it stopped. Send ${lost === 1 ? 'it' : 'them'} again if still wanted.`);
    this.lines = new AcpMessages(this.agent, start.tools.name, start.cwd, extra.reattachThread ?? start.resume ?? null);
    readline.createInterface({ input: host.stdout }).on('line', (line) => this.onLine(line)).on('close', () => this.ended());
    host.on('error', (e: Error) => this.ended(e));
    // A turn that hung before the restart is pointed out too.
    if (this.ownTurn) this.heard();
    void this.takePrompts();
    this.ready = this.open();
    this.ready.then(() => {
      // A command held while no Ledung listened (a restart): asked about now.
      this.extra.checkHeld?.();
      this.readLimits();
      return this.readPrompts();
    }, (e: Error) => {
      this.host.stop();
      this.ended(new Error(`${this.agent.name} did not start: ${this.why(e)}`));
    });
  }

  get messages(): AsyncIterable<unknown> {
    return this.stream;
  }

  private why(e: Error): string {
    return e instanceof AcpError && e.code === ACP_SIGN_IN_NEEDED ? `it is not signed in. ${this.extra.signInHelp}` : e.message;
  }

  private write(m: Record<string, unknown>): void {
    if (!this.closed) this.host.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  }

  private request(kind: AcpRequestKind, method: string, params: unknown): Promise<any> {
    const id = acpRequestId(this.unique, kind, this.nextId++);
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('The session has ended.'));
      this.waiting.set(id, { resolve, reject });
      this.write({ id, method, params });
    });
  }

  /** initialize, then the agent's session: new, resumed, or (reattached) already open. */
  private async open(): Promise<void> {
    if (this.extra.reattachThread) {
      this.modeConfirmed = this.saved.confirmed;
      // Ledung restarted before the agent had confirmed it: asked again.
      if (!this.modeConfirmed) await this.settle();
      return;
    }
    const r = await this.request('init', 'initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'ledung', title: 'Ledung', version: '1' } });
    if (r?.protocolVersion !== 1) throw new Error(`it speaks version ${JSON.stringify(r?.protocolVersion ?? null)} of its protocol, and Ledung speaks version 1.`);
    const version = r?.agentInfo?.version;
    if (!this.agent.versions.includes(version)) {
      throw new Error(`this is ${this.agent.name} ${version ?? 'of an unknown version'}, and Ledung was tested with ${this.agent.versions.join(', ')} only: another version may ask before fewer of its calls. Install ${this.agent.versions.at(-1)}.`);
    }
    if (this.agent.signIn) await this.request('init', 'authenticate', { methodId: this.agent.signIn });
    if (this.start.resume) {
      await this.request('resume', 'session/resume', { sessionId: this.start.resume, ...this.sessionParams() });
      this.thread = this.start.resume;
    } else {
      await this.newThread('new');
    }
    await this.settle();
  }

  private sessionParams(): Record<string, unknown> {
    return { cwd: this.start.cwd, mcpServers: this.extra.mcpServers };
  }

  private async newThread(kind: 'new' | 'clear'): Promise<void> {
    const r = await this.request(kind, 'session/new', this.sessionParams());
    if (typeof r?.sessionId !== 'string') throw new Error('it opened no session.');
    this.thread = r.sessionId;
  }

  /** The mode that asks, confirmed by the agent before anything is sent; then the model and effort. */
  private async settle(): Promise<void> {
    this.modeConfirmed = false;
    this.save({ confirmed: false });
    const r = await this.set(this.agent.modeOption, this.agent.askMode);
    const mode = acpOption(r?.configOptions, this.agent.modeOption);
    if (mode !== this.agent.askMode) {
      throw new Error(`it did not confirm the approval mode "${this.agent.askMode}", in which it asks before it acts (it answered ${JSON.stringify(mode ?? null)}), so Ledung did not use it.`);
    }
    this.extra.confirm?.();
    this.modeConfirmed = true;
    this.save({ confirmed: true });
    if (this.effort && !this.agent.efforts[this.effort]) this.extra.note?.(`${this.agent.name} has no effort "${this.effort}", so it runs on its own.`);
    if (this.model) await this.setModel(this.model).catch((e: Error) => this.extra.note?.(`${this.agent.name} did not take the model ${this.model}: ${e.message} It runs on its own default.`));
    if (this.effort) await this.setEffort(this.effort).catch((e: Error) => this.extra.note?.(`${this.agent.name} did not take the effort ${this.effort}: ${e.message}`));
  }

  private set(configId: string, value: string): Promise<any> {
    return this.request('set', 'session/set_config_option', { sessionId: this.thread, configId, value });
  }

  /** Something was said or asked: the wait for a silent turn starts over. */
  private heard(): void {
    this.heardAt = Date.now();
    if (this.silent) clearTimeout(this.silent);
    this.silent = null;
    if (this.closed) return;
    const ms = this.extra.silentMs ?? SILENT_MS;
    this.silent = setTimeout(() => {
      // A request that waits is the person's to answer, not the agent's silence.
      if (!(this.prompting || this.ownTurn) || this.answering.size) return;
      this.extra.note?.(`${this.agent.name} has said nothing for ${Math.max(1, Math.round(ms / 60_000))} minutes in this turn. It may be running a long command, or hang: Interrupt ends the turn.`);
    }, ms);
    this.silent.unref?.();
  }

  private onLine(line: string): void {
    this.heard();
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;
    // Read first: a request that carries its call is then known by it.
    for (const shown of this.lines.take(m)) this.show(shown);
    const wrong = this.unchecked(m);
    if (wrong) {
      this.host.stop();
      this.ended(new Error(wrong));
      return;
    }
    if (typeof m.method === 'string' && m.id !== undefined && m.id !== null) {
      void this.answer(m);
      return;
    }
    if (m.method === undefined) {
      const w = this.waiting.get(String(m.id));
      if (w) {
        this.waiting.delete(String(m.id));
        if (m.error) w.reject(new AcpError(acpErrorText(m.error, this.agent), m.error.code));
        else w.resolve(m.result);
      } else if (this.saved.earlier === String(m.id)) {
        this.save({ earlier: null });
        this.turnOver();
      } else if (this.saved.sent?.id === String(m.id)) {
        // A prompt sent before a Ledung restart: the turn found running is over, or the agent never took it.
        const { kind, blocks } = this.saved.sent;
        if (m.error && m.error.code === this.agent.busyCode) this.save({ sent: null, queue: [{ kind, blocks }, ...this.saved.queue] });
        else {
          this.save({ sent: null });
          this.turnOver();
        }
        this.wake?.();
      }
      return;
    }
    if (m.method === 'session/update') this.onUpdate(m.params?.update);
  }

  /**
   * Why the agent is to be stopped for this line, or null: a call that Ledung's hook wasn't shown (nothing else says that
   * the agent doesn't run it), or one that ran without asking though it is set to ask.
   */
  private unchecked(m: any): string | null {
    const asks = m.method === 'session/request_permission';
    const u = asks ? m.params?.toolCall : m.method === 'session/update' && ['tool_call', 'tool_call_update'].includes(m.params?.update?.sessionUpdate) ? m.params.update : null;
    const id = u?.toolCallId;
    if (typeof id !== 'string') return null;
    // After a restart of Ledung only a call whose beginning came to this one: an earlier Ledung may have been asked.
    if (asks) this.begun.set(id, true);
    else if (!this.begun.has(id) && (u.sessionUpdate === 'tool_call' || !this.extra.reattachThread)) this.begun.set(id, false);
    if (['completed', 'failed', 'cancelled'].includes(u.status)) {
      this.going.delete(id);
      this.settledAt = Date.now();
    } else if (this.begun.has(id) && !this.going.has(id)) {
      this.going.set(id, Date.now());
      this.watchOpen();
    }
    // Its hook runs before the request, and before the call: a call still beginning may be ahead of it (overdueCall).
    if (!asks && (u.status !== 'completed' || !this.begun.has(id))) return null;
    return this.uncheckedCall(id, asks);
  }

  /** Looks again at the calls that go on, once the hook must have answered for them: a scheduled prompt never says it is done. */
  private watchOpen(ms = this.extra.hookLimitMs): void {
    if (ms === undefined || this.overdue || this.closed) return;
    this.overdue = setTimeout(() => {
      this.overdue = null;
      const { wrong, again } = this.overdueCall(this.extra.hookLimitMs!);
      if (wrong) {
        this.host.stop();
        this.ended(new Error(wrong));
      } else if (again !== null) this.watchOpen(again);
    }, ms);
    this.overdue.unref?.();
  }

  /** Why to stop the agent for a call that runs unasked past the hook's limit, or in how long to look again. */
  private overdueCall(limit: number): { wrong: string | null; again: number | null } {
    const unasked = [...this.going].filter(([id]) => !this.begun.get(id));
    let again: number | null = null;
    for (const [id, since] of unasked) {
      const wrong = this.uncheckedCall(id, false);
      if (!wrong) continue;
      // During a turn it may be waiting behind a request or another call, its hook not run yet.
      const behind = this.answering.size > 0 || ((this.prompting || this.ownTurn) && [...this.going.keys()].some((o) => o !== id && !this.uncheckedCall(o, false)));
      const left = behind ? limit : Math.max(since, this.settledAt) + limit - Date.now();
      if (left <= 0) return { wrong, again: null };
      again = Math.min(again ?? limit, left);
    }
    return { wrong: null, again };
  }

  /** Why the agent is to be stopped for this call, which asked or ran; null: it is as it should be. */
  private uncheckedCall(id: string, asks: boolean): string | null {
    const { tool, input } = this.lines.call(id) ?? {};
    if (this.extra.hookSaw && !this.extra.hookSaw(id, tool ?? '', input)) {
      return `${this.agent.name} ${asks ? 'asked for' : 'ran'} a call (${tool ?? 'no name'}) that Ledung's check had not let on, so its hook does not work here and Ledung stopped it.`;
    }
    if (!asks && this.agent.unasked && !this.begun.get(id) && !this.agent.unasked.has(tool ?? '')) return `${this.agent.name} ran a call (${tool ?? 'no name'}) without asking, though it is set to ask, so Ledung stopped it.`;
    return null;
  }

  /** What to tell the agent of the requests that died with it, said to the person now. */
  private lost(asked: Record<string, string> | undefined): string[] {
    const all = this.agent.resends ? [] : Object.values(asked ?? {});
    for (const what of all) this.extra.note?.(`${this.agent.name} stopped while ${what} waited for an answer. That request is lost: the call did not run. If it is still wanted, the session has to ask again.`);
    return all.map((what) => `${what[0]!.toUpperCase()}${what.slice(1)} did not run: you were stopped while it waited for an answer, and the request is lost. Ask again if it is still needed.`);
  }

  private show(m: Record<string, unknown>): void {
    // Usage and limits are read at the host's line, not in the session's stream.
    if (!ACP_INTERNAL_TYPES.has(String(m.type))) this.stream.push(m);
    if (m.type !== 'user') return;
    for (const c of (m as { message: { content: { type?: string; tool_use_id?: string; content?: unknown }[] } }).message.content) {
      if (c.type !== 'tool_result' || typeof c.content !== 'string') continue;
      const id = c.tool_use_id ?? '';
      const call = namedCall(this.lines.call(id), this.agent, this.start.tools.name) ?? this.extra.knownCall?.(id);
      if (call?.name === 'Bash') this.extra.printed?.(c.content);
    }
  }

  private onUpdate(u: any): void {
    const mode = u?.sessionUpdate === 'current_mode_update' ? u.currentModeId : u?.sessionUpdate === 'config_option_update' ? acpOption(u.configOptions, this.agent.modeOption) : undefined;
    // While a mode is being set, the answer to that decides.
    if (mode !== undefined && mode !== this.agent.askMode && this.modeConfirmed) {
      this.host.stop();
      this.ended(new Error(`${this.agent.name} left the approval mode in which it asks before it acts (it is now ${JSON.stringify(mode)}), so Ledung stopped it.`));
      return;
    }
    if ((u?.sessionUpdate === 'tool_call' || u?.sessionUpdate === 'tool_call_update') && ['completed', 'failed'].includes(u.status)) this.extra.checkHeld?.();
    if (this.prompting) return;
    // Something the agent does with no prompt of this connection's running: a turn of its own (or one left from before
    // a restart). It says its context after each turn; quiet after that is the turn's end.
    if (['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update'].includes(u?.sessionUpdate)) {
      this.ownTurn = true;
      if (this.quiet) clearTimeout(this.quiet);
      this.quiet = null;
    } else if (u?.sessionUpdate === 'usage_update' && this.ownTurn) {
      if (this.quiet) clearTimeout(this.quiet);
      this.quiet = setTimeout(() => {
        // The answer to a prompt from before a restart is still to come: that is its turn's end.
        if (this.closed || !this.ownTurn || this.answering.size || this.saved.sent || this.saved.earlier) return;
        this.turnOver();
        for (const m of this.lines.ownTurnEnded()) this.show(m);
      }, this.extra.quietMs ?? 3000);
      this.quiet.unref?.();
    }
  }

  /** The turn this connection didn't start is over. */
  private turnOver(): void {
    this.ownTurn = false;
    // One that was cut off may never say so; nothing of the next turn waits behind it.
    for (const id of this.going.keys()) if (this.begun.get(id)) this.going.delete(id);
    if (this.quiet) clearTimeout(this.quiet);
    this.quiet = null;
    this.extra.checkHeld?.();
    this.readLimits();
    this.wake?.();
  }

  private async answer(m: { id: string | number; method: string; params?: any }): Promise<void> {
    if (m.method !== 'session/request_permission') {
      // Its file and terminal requests, questions of its own and the rest: Ledung offered none of them.
      this.write({ id: m.id, error: { code: NOT_HANDLED, message: `Ledung does not answer ${m.method}.` } });
      return;
    }
    const key = JSON.stringify(m.id);
    // The host re-sends a waiting request after a Ledung restart; one being answered here is answered once.
    if (this.answering.has(key)) return;
    const abort = new AbortController();
    this.answering.set(key, { id: m.id, abort });
    try {
      const result = await this.permission(m.params ?? {}, abort.signal);
      // Not when it was dropped with its turn, nor when Ledung let go (a restart): the host re-sends it.
      if (!abort.signal.aborted) this.write({ id: m.id, result });
    } catch (e) {
      if (!abort.signal.aborted) {
        console.error(`${this.agent.name} request: ${(e as Error).message}`);
        this.write({ id: m.id, result: CANCELLED });
      }
    } finally {
      if (this.answering.get(key)?.abort === abort) this.answering.delete(key);
      this.settledAt = Date.now();
      this.heard();
    }
  }

  private async permission(p: any, signal: AbortSignal): Promise<Record<string, unknown>> {
    const id = p.toolCall?.toolCallId;
    if (typeof id !== 'string' || (this.thread && p.sessionId !== this.thread)) return CANCELLED;
    const call = namedCall(this.lines.call(id), this.agent, this.start.tools.name) ?? this.extra.knownCall?.(id);
    const own = `mcp__${this.start.tools.name}__`;
    // A tool of Ledung's: the call itself comes to Ledung next and passes the session's gate there (acp-tools.ts).
    if (call?.name.startsWith(own) && this.start.tools.tools.some((t) => t.name === call.name.slice(own.length))) {
      return acpOutcome({ behavior: 'allow' }, p.options);
    }
    // The first call to a tool of Ledung's also asks to read what the tool is, a file the agent keeps in its own home.
    if (call?.name === 'Read' && this.extra.ownFile?.(call.input)) return acpOutcome({ behavior: 'allow' }, p.options);
    const name = call?.name ?? 'Unknown call';
    const input: Record<string, unknown> = call?.input ?? { call: id, title: this.lines.call(id)?.title ?? p.toolCall?.title ?? 'not said' };
    const what = name === 'Bash' ? `the command \`${String(input.command)}\`` : `the ${name} call${typeof input.file_path === 'string' ? ` on ${input.file_path}` : ''}`;
    this.save({ asked: { ...this.saved.asked, [id]: what } });
    const over = () => { const { [id]: _done, ...rest } = this.saved.asked ?? {}; this.save({ asked: rest }); };
    signal.addEventListener('abort', over, { once: true });
    const answer = await this.start.onPermission(name, input, {
      signal, requestId: `acp:${this.thread ?? this.start.resume ?? ''}:${id}`, toolUseID: id, choices: { session: false, denyEndsTurn: false },
      ...(call?.personOnly ? { personOnly: call.personOnly } : call ? {} : { personOnly: `${this.agent.name} asked to run a call it did not describe, so only you can allow it` }),
    });
    if (answer.behavior === 'deny' && answer.message.trim() && !signal.aborted) {
      this.save({ told: [...this.saved.told, `Ledung declined ${what}: ${answer.message.trim()}`] });
    }
    over();
    return acpOutcome(answer, p.options);
  }

  private save(change: Partial<AcpSaved>): void {
    Object.assign(this.saved, change);
    // Not once it has ended or Ledung let go: what is saved then is the next connection's.
    if (this.closed) return;
    try {
      this.extra.saved?.write(this.saved);
    } catch (e) {
      // It still goes to the agent; only a restart now would lose it.
      if (!this.saveFailed) this.extra.note?.(`Ledung could not keep this session's waiting messages on disk (${(e as Error).message}), so one that waits is lost if Ledung restarts.`);
      this.saveFailed = true;
    }
  }

  /** The session's prompts as they come, saved until the agent has them. */
  private async takePrompts(): Promise<void> {
    for await (const p of this.start.prompts) {
      if (this.closed) return;
      this.save({ queue: [...this.saved.queue, p] });
      this.wake?.();
    }
  }

  /** The prompts, one turn after another: a message sent during a turn waits for its end. */
  private async readPrompts(): Promise<void> {
    try {
      while (!this.closed) {
        const p = this.saved.queue[0];
        if (!p) {
          await new Promise<void>((r) => (this.wake = r));
          this.wake = null;
          continue;
        }
        if (!('contextOnly' in p && p.contextOnly) && !(await this.free())) continue;
        const rest = () => this.saved.queue.slice(1);
        if ('blocks' in p) {
          await this.turn(p.kind, p.blocks, {});
        } else if (p.contextOnly) {
          this.save({ queue: rest(), context: [...this.saved.context, p.text] });
        } else if (p.text === '/clear') {
          await this.newThread('clear');
          await this.settle();
          this.save({ queue: rest(), context: [], told: [], instructionsDue: true });
        } else if (/^\/compact(\s|$)/.test(p.text) && !this.agent.compacts) {
          this.save({ queue: rest() });
          this.stream.push({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, duration_ms: 0, result: `Ledung has not tried compacting ${this.agent.name}, so it did not. A clear starts a new conversation.`, session_id: this.thread });
          this.extra.note?.(`Ledung has not tried compacting ${this.agent.name}, so it did not. A clear starts a new conversation.`);
        } else if (/^\/compact(\s|$)/.test(p.text)) {
          await this.turn('compact', [text(p.text)], { instructionsDue: true });
        } else {
          const extra = await this.extra.promptContext?.(p.text).catch(() => '') ?? '';
          const instructions = this.saved.instructionsDue ? await this.extra.instructions?.() ?? '' : '';
          await this.turn('prompt', [
            ...(instructions ? [text(instructions)] : []), ...this.saved.told.map(text), ...imageBlocks(p.images), ...(p.text ? [text(p.text)] : []),
            ...[...this.saved.context, extra].filter(Boolean).map(text),
          ], { instructionsDue: false, told: [], context: [] });
        }
      }
    } catch (e) {
      // Nothing more is sent, so the agent doesn't run on unseen.
      if (!this.closed) this.host.stop();
      this.ended(new Error(this.why(e as Error)));
    }
  }

  /**
   * Waits while a turn runs that this connection didn't start: the agent's own, or one from before a restart. Its end can
   * have been missed, so after a quiet while the prompt is sent all the same, and an agent still at work refuses it.
   */
  private async free(): Promise<boolean> {
    while (!this.closed && (this.ownTurn || this.saved.sent)) {
      const left = (this.extra.unseenMs ?? UNSEEN_END_MS) - (Date.now() - this.heardAt);
      // An agent that takes a prompt during a turn wouldn't refuse it: the one it has is waited for, however quiet.
      if (left <= 0 && !this.answering.size && !(this.agent.busyCode === null && this.saved.sent)) {
        this.ownTurn = false;
        this.save({ sent: null, earlier: this.saved.sent?.id ?? this.saved.earlier });
        break;
      }
      await new Promise<void>((r) => {
        const t = setTimeout(r, Math.max(left, 50));
        this.wake = () => { clearTimeout(t); r(); };
      });
      this.wake = null;
    }
    return !this.closed;
  }

  /** The first waiting prompt, sent, to its turn's end; refused because a turn runs, it waits first in line again. */
  private async turn(kind: 'prompt' | 'compact', blocks: unknown[], change: Partial<AcpSaved>): Promise<void> {
    // The end of the turn before it is the session's first: the session is then at work again.
    await this.stream.read();
    if (this.closed) return;
    this.prompting = true;
    this.heard();
    this.extra.sending?.();
    const id = acpRequestId(this.unique, kind, this.nextId);
    // Saved before it is written: sent twice would be worse than a restart in between.
    this.save({ ...change, sent: { id, kind, blocks }, queue: this.saved.queue.slice(1) });
    try {
      await this.request(kind, 'session/prompt', { sessionId: this.thread, prompt: blocks });
      this.save({ sent: null, earlier: null });
      this.turnOver();
    } catch (e) {
      if (!(e instanceof AcpError) || e.code === undefined) throw e;
      if (e.code === this.agent.busyCode) {
        this.save({ sent: null, queue: [{ kind, blocks }, ...this.saved.queue] });
        this.ownTurn = true;
        this.prompting = false;
        await new Promise((r) => setTimeout(r, BUSY_RETRY_MS));
        return;
      }
      this.save({ sent: null });
      // Not signed in: no later prompt can work either. Any other error ended only this turn (it is its result).
      if (e.code === ACP_SIGN_IN_NEEDED) throw e;
      this.turnOver();
    } finally {
      this.prompting = false;
    }
  }

  /** The plan's limits now; not needed to run, so a refusal is let go. */
  private readLimits(): void {
    if (this.agent.limitsMethod) void this.request('limits', this.agent.limitsMethod, {}).catch(() => {});
  }

  /** Ends the running turn: the agent is told, and every waiting request is answered as cancelled, which it waits for. */
  async interrupt(): Promise<boolean> {
    const running = this.prompting || this.ownTurn || this.answering.size > 0;
    if (!running || !this.thread) return false;
    this.write({ method: 'session/cancel', params: { sessionId: this.thread } });
    for (const [key, a] of [...this.answering]) {
      this.answering.delete(key);
      this.write({ id: a.id, result: CANCELLED });
      a.abort.abort();
    }
    return true;
  }

  async setModel(model: string): Promise<void> {
    await this.set(this.agent.modelOption, model);
    this.model = model;
  }

  async setEffort(effort: string): Promise<void> {
    const level = this.agent.efforts[effort];
    if (!level) return;
    await this.set(this.agent.effortOption, level);
    this.effort = effort;
  }

  /** Its approval mode is Ledung's to set, and always the one that asks. */
  async setPermissionMode(_mode: PermissionMode): Promise<void> {}

  private ended(error?: Error, letGo = false): void {
    if (this.closed) return;
    // Ledung letting go for a restart leaves them waiting in the host.
    if (!letGo && !this.agent.resends && Object.keys(this.saved.asked ?? {}).length) this.save({ told: [...this.saved.told, ...this.lost(this.saved.asked)], asked: {} });
    this.closed = true;
    if (this.quiet) clearTimeout(this.quiet);
    if (this.silent) clearTimeout(this.silent);
    if (this.overdue) clearTimeout(this.overdue);
    this.wake?.();
    for (const m of this.lines.flush()) this.show(m);
    for (const w of this.waiting.values()) w.reject(error ?? new Error('The session has ended.'));
    this.waiting.clear();
    for (const a of this.answering.values()) a.abort.abort();
    this.stream.end(error);
  }

  close(): void {
    this.ended(undefined, true);
    this.host.kill();
  }
}

export const acpProvider = (agent: AcpAgent): AgentProvider<AcpExtra, AcpConnection> => ({
  id: agent.id,
  async start(start: AgentStart, extra: AcpExtra): Promise<AcpConnection> {
    const host = start.launch({ ...extra.program, cwd: start.cwd, env: start.env });
    return new AcpConnection(host, start, extra);
  },
});
