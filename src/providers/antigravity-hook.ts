// What Ledung's hook in Google's Antigravity checks (issue #931, antigravity.ts): Antigravity runs it before every tool,
// also those it never asks about (docs/steps/acp-spike.md, Q2 and Q4). Apart from antigravity.ts, as the hook starts
// before every call and loads only this.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hookVerdict, type HookState } from './codex-hook.ts';
import { spellings } from './vibe-hook.ts';

/** What the hook reads beside what every hook of Ledung's does. */
export interface AntigravityHookState extends HookState {
  antigravity: {
    /** The project has files it keeps from its sessions: no command leaves the sandbox, as neither a deny rule nor this hook sees what a script reads. */
    denyList: boolean;
    /** The project's settings allow these; Antigravity itself never asks about them. */
    webSearch: boolean;
    subagents: boolean;
    /** Antigravity's own settings and this hook's: no file tool writes there. */
    closed: string[];
    /** The project's own Antigravity set-up, which could answer for the person (a hook's "auto_approve"): with one there, nothing runs. */
    projectSetup: string[];
    /** Why nothing runs any more, for the agent; null: it does. */
    stopped: string | null;
  };
}

/** One call as Antigravity 1.6.4 gives it to a hook (its documentation, "PreToolUse"). */
export interface AntigravityHookInput {
  conversationId?: unknown;
  rootConversationId?: unknown;
  /** The folder its commands run in, which a relative path is in (the hook itself runs elsewhere). */
  cwd?: unknown;
  toolCall?: { id?: unknown; name?: unknown; args?: unknown };
}

/** What the hook noted of a call it was shown, one JSON line each: Ledung answers no request the hook didn't see. */
export const seenFile = (stateFile: string) => `${stateFile}.seen.jsonl`;

/** What each tool's fields for a command, a file and its text are called (its documentation). */
const FIELDS: Readonly<Record<string, readonly string[]>> = {
  run_command: ['CommandLine', 'Cwd'], read_file: ['Path'], write_file: ['Path', 'Content'], edit_file: ['Path', 'Target', 'Replacement'],
};
const TELLING = new Set(['command', 'commandline', 'cwd', 'path', 'filepath', 'file', 'content', 'target', 'replacement', 'oldstring', 'newstring']);

/**
 * A field that says what a call does under a name its tool doesn't have, or null: the person would be shown one of the two
 * and Antigravity might run the other. No model needs one.
 */
export function strayField(name: string, args: Record<string, unknown>): string | null {
  const own = FIELDS[name];
  return own ? Object.keys(args).find((k) => !own.includes(k) && TELLING.has(k.toLowerCase().replace(/[^a-z]/g, ''))) ?? null : null;
}

/** A call as the hook noted it: its fields only as a hash, since a command can have the API key in it. */
export interface SeenCall { id?: unknown; name?: unknown; args?: unknown; refused?: boolean }

/** The calls noted since the last look, kept with those before them. */
export function readSeen(stateFile: string, seen: { calls: SeenCall[]; bytes: number }): SeenCall[] {
  let raw: Buffer;
  try {
    raw = fs.readFileSync(seenFile(stateFile));
  } catch {
    return seen.calls;
  }
  // Only whole lines: the hook may be writing the last one.
  const end = raw.lastIndexOf(10) + 1;
  for (const line of raw.subarray(seen.bytes, end).toString('utf8').split('\n')) if (line) try { seen.calls.push(JSON.parse(line) as SeenCall); } catch { /* Not a note: it vouches for nothing. */ }
  seen.bytes = Math.max(seen.bytes, end);
  return seen.calls;
}

/** The same for the same fields, in whatever order. */
export const argsHash = (v: unknown): string => createHash('sha256')
  .update(JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x)) ?? '').digest('hex');

/** Whether the hook let this call on: by its id (a subagent's has its conversation before it), else by what it does. */
export function hookLetOn(calls: readonly SeenCall[], id: string, name: string, args: unknown): boolean {
  const last = id.slice(id.lastIndexOf(':') + 1);
  const note = calls.findLast((c) => c.id === id || c.id === last) ?? calls.findLast((c) => c.name === name && c.args === argsHash(args));
  return !!note && !note.refused;
}

/** Tools that ask by themselves under Ledung's settings (Q2), or only keep the agent's own list. */
const GO_ON = new Set(['read_file', 'write_file', 'edit_file', 'run_command', 'call_mcp_tool', 'update_steps']);
const SUBAGENTS = new Set(['invoke_subagent', 'define_subagent', 'manage_subagents', 'send_message']);
const FILE_WRITES = new Set(['write_file', 'edit_file']);

/** A call to run a command outside Antigravity's own sandbox; only a plain "no" is none. */
export function leavesSandbox(args: Record<string, unknown>): boolean {
  return Object.entries(args).some(([k, v]) => /^bypass_?sandbox$/i.test(k) && v !== false && v !== null && v !== undefined);
}

/**
 * The hook's verdict on one call: null lets it go on to Antigravity's own asking; otherwise it is refused, with the reason
 * the agent reads. `command`: a held command, which Ledung then asks the person about, as for Codex and Vibe. A tool that
 * is on no list here was never tried, so nobody knows whether it asks: refused.
 */
export function antigravityHookVerdict(state: AntigravityHookState | null, input: AntigravityHookInput | null): { held: string; command: string } | null {
  const no = (held: string) => ({ held, command: '' });
  const name = input?.toolCall?.name;
  if (typeof name !== 'string' || !name) return no('Ledung could not read this call, so its check holds it. Tell the person.');
  if (!state?.antigravity) return no("Ledung could not read its check of this session's calls, so it holds every call. Tell the person.");
  const a = state.antigravity;
  const args = input!.toolCall!.args && typeof input!.toolCall!.args === 'object' ? input!.toolCall!.args as Record<string, unknown> : {};
  if (a.stopped) return no(a.stopped);
  const setup = a.projectSetup.find((f) => fs.lstatSync(f, { throwIfNoEntry: false }));
  if (setup) return no(`Not run: ${setup} is there now. Antigravity takes hooks and tools of its own from it, which could stop it asking, so Ledung lets nothing run. Tell the person: they can move it away.`);
  if (name === 'schedule') return no("Not run: Ledung doesn't allow scheduled prompts in this session. Do the work now, or tell the person what should run later.");
  if (name === 'search_web' && !a.webSearch) return no("Not run: this project's settings don't allow web search. Go on without it, or tell the person what you need to know.");
  if (SUBAGENTS.has(name) && !a.subagents) return no("Not run: this project's settings don't allow subagents. Do the work yourself.");
  if (name === 'ask_question') return no("Not asked: ask with Ledung's tool ask_user.");
  if (name === 'manage_task') {
    // To type into a running command is to run one.
    return ['list', 'status', 'kill'].includes(String(args.Action)) ? null : no('Not run: Ledung lets you list tasks, see their status and end them, not type into one. Run a new command instead.');
  }
  if (!GO_ON.has(name) && name !== 'search_web' && !SUBAGENTS.has(name)) return no(`Not run: Ledung has not tried Antigravity's tool ${name}, so it doesn't let it run. Do it another way.`);
  const stray = strayField(name, args);
  if (stray) return no(`Not run: ${name} has no field "${stray}", so Ledung can't tell what this call does. Send it again with that tool's own fields only.`);
  if (FILE_WRITES.has(name)) {
    if (typeof args.Path !== 'string') return no('Ledung could not read which file this writes, so its check holds it. Tell the person.');
    const fold = (s: string) => s.normalize('NFC').toLowerCase();
    const at = spellings(path.resolve(typeof input!.cwd === 'string' ? input!.cwd : '.', args.Path)).map(fold);
    const closed = [...a.closed, ...a.projectSetup].flatMap(spellings).map(fold);
    if (at.some((f) => closed.some((c) => f === c || f.startsWith(`${c}${path.sep}`)))) return no(`Not written: ${args.Path} decides what Antigravity asks about, so no session writes it. The person can change it themselves.`);
  }
  if (name !== 'run_command') return null;
  if (typeof args.CommandLine !== 'string' || !args.CommandLine.trim()) return no('Ledung could not read this command, so its check holds it. Tell the person.');
  if (leavesSandbox(args) && a.denyList) return no("Not run: this project has files that sessions may not read, so no command leaves Antigravity's sandbox, and asking again doesn't change that. Go on without it, or tell the person which command to run themselves.");
  return hookVerdict(state, { tool_name: 'Bash', tool_input: { command: args.CommandLine } });
}
