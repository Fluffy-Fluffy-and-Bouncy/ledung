// Ledung's check of a Codex manager's commands before they run (issue #631, Martin, Ledung question #2484: "a — Hook
// route, in this PR"). Codex asks Ledung only about a command its sandbox can't run by itself (a write, the network);
// one it can run (a read, a local tool) runs unasked, so a command on the project's sensitive list never met Ledung's
// check (#606's play check: `kubectl get pods` ran). Codex 0.175 has no setting that asks before such a command (its
// "untrusted" mode keeps every approved command in the read-only, no-network sandbox, and its command rules are read
// only from its own or the project's folders), but it runs PreToolUse hooks before every command, outside its sandbox.
//
// So Ledung gives each Codex manager's app-server one hook, in its start-up flags (`-c`), trusted in the same flags:
// nothing is written to Codex's folder. The hook (codex-hook-main.ts) reads the session's state file in Ledung's data
// folder, which the session's own commands can't read or write (the profile denies the data folder), and denies a
// command the sensitive list names, unless Ledung allowed exactly that command. Codex 0.175's hook can only deny
// ("ask" and "allow" are ignored) and blocks an escalated retry too, so the asking is Ledung's: the hook notes the
// command, Codex reports the blocked hook run (hook/completed), and the session asks the person (Session.codexHookHeld).
import fs from 'node:fs';
import path from 'node:path';
import { matchSensitive, type SensitiveRules } from '../sessions/sensitive.ts';
import { writeFileSafely } from '../platform/safe-write.ts';

/** The variable that names the state file in the hook's environment (Codex's own, which its hooks inherit). */
export const HOOK_STATE_VAR = 'CODEX_LEDUNG_HOOK_STATE';

/** What the hook reads: the project's sensitive list, the commands Ledung allowed, and what to tell the session. */
export interface HookState {
  rules: Partial<SensitiveRules>;
  /** Exact commands Ledung allowed, each until a time (ms): a sandboxed run and its escalated retry are two hook runs. */
  allowed: { command: string; until: number }[];
  /** The reason the session reads when the hook holds a command. */
  heldMessage: string;
  /** Until when (ms) the person is away, and merge-cleanup so held as a merge (issue #213); 0 or none: they are here. */
  awayUntil?: number;
  /** Where Ledung's data is, for an agent whose HOME isn't the person's (MatchOptions, issue #844). */
  dataFolder?: { dir: string; home: string };
  /** Where a Vibe session may write and what in there not, by real path (vibe-writes.ts, issue #844). */
  writes?: { open: string[]; closed: string[] };
}

/** What the hook received (Codex 0.175's PreToolUse input; only what the check reads). */
export interface HookInput {
  tool_name?: unknown;
  tool_input?: { command?: unknown };
  tool_use_id?: unknown;
}

/** A held command, as the hook notes it for Ledung (one JSON line each, in heldFile). */
export interface HeldCommand {
  command: string;
  toolUseId: string;
  at: number;
}

/** The file the hook notes held commands in, beside the state file. */
export const heldFile = (stateFile: string) => `${stateFile}.held.jsonl`;

/**
 * The hook's verdict on one call: null lets it run; otherwise it is held, and the reason goes to the session. Only a
 * shell command is checked (Codex sends every command as Bash, its PowerShell ones on Windows too: unknownShell), as
 * the approval path checks it (matchSensitive). A state that can't be read holds every command: the check fails closed.
 */
export function hookVerdict(state: HookState | null, input: HookInput | null, now = Date.now()): { held: string; command: string } | null {
  // A call it can't read, or a shell call with no command text, is held: what it would run can't be checked (self-check
  // of #631, finding 2).
  if (!input || typeof input !== 'object') return { held: "Ledung could not read this call, so its check holds it. Tell the person.", command: '' };
  if (input.tool_name !== 'Bash') return null;
  if (typeof input.tool_input?.command !== 'string') return { held: "Ledung could not read this command, so its check holds it. Tell the person.", command: '' };
  const command = input.tool_input.command;
  if (!state) return { held: "Ledung could not read its check of this manager's commands, so it holds every command. Tell the person.", command };
  if (state.allowed.some((a) => a.command === command && a.until > now)) return null;
  return matchSensitive('Bash', { command }, state.rules, [], { unknownShell: true, dataFolder: state.dataFolder, awayMerge: (state.awayUntil ?? 0) > now }) ? { held: state.heldMessage, command } : null;
}

/** The state file read, or null when it is missing or not a state. */
export function readHookState(file: string): HookState | null {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return s && typeof s === 'object' && s.rules && Array.isArray(s.allowed) && typeof s.heldMessage === 'string' ? s as HookState : null;
  } catch {
    return null;
  }
}

/**
 * Writes the state whole (atomically, so the hook never reads half of it). `unguessed`: the session can make files in this
 * folder, as Vibe's on Windows can, and one it made under a name it knew would be renamed into place and stay its own.
 */
export function writeHookState(file: string, state: HookState, unguessed = false): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSafely(file, JSON.stringify(state), unguessed ? { temp: `${file}.${crypto.randomUUID()}.tmp`, exclusive: true } : {});
}

/**
 * The held commands the hook noted since the last read, taken out of the file: renamed away first, so a hook run
 * meanwhile starts a new file and nothing is read twice or lost.
 */
export function takeHeld(stateFile: string): HeldCommand[] {
  const file = heldFile(stateFile);
  const taking = `${file}.${process.pid}.${Date.now()}`;
  try {
    fs.renameSync(file, taking);
  } catch {
    return [];
  }
  try {
    const held = readPlain(taking, HELD_BYTES).split('\n').flatMap((l) => {
      try {
        const h = JSON.parse(l);
        return typeof h?.command === 'string' ? [{ command: h.command, toolUseId: String(h.toolUseId ?? '').slice(0, 200), at: Number(h.at) || 0 }] : [];
      } catch {
        return [];
      }
    });
    if (held.length > HELD_MAX) console.error(`Ledung's hook noted ${held.length} held commands at once: only the first ${HELD_MAX} are asked about.`);
    return held.slice(0, HELD_MAX);
  } finally {
    // Whatever was put there. A folder, which can hold any number of files, is removed without Ledung waiting for it.
    try {
      fs.unlinkSync(taking);
    } catch {
      fs.promises.rm(taking, { force: true, recursive: true }).catch((e: Error) => console.error(`The hook's notes: ${e.message}`));
    }
  }
}

/** The most that is taken of the notes at a time: a command writes them no faster than an agent makes calls. */
const HELD_BYTES = 1024 * 1024;
const HELD_MAX = 50;

/**
 * The start of an ordinary file, or a throw. An ACP agent's hook runs in the agent's own sandbox (issue #844), so the
 * agent's commands can write the notes too: a pipe there would hold up all of Ledung as it is opened, a link would have
 * Ledung read another file, and what the notes say is the agent's word, never more than a command to ask about.
 */
function readPlain(file: string, max: number): string {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0) | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('the notes of the held commands are not a file');
    const buf = Buffer.alloc(Math.min(fs.fstatSync(fd).size, max));
    return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0));
  } finally {
    fs.closeSync(fd);
  }
}

/** A TOML basic string: JSON's escapes are TOML's for every character a path or command has. */
const toml = (s: string) => JSON.stringify(s);

/** What a hook that could not run answers (hookCommand): every command held, saying why. */
export const HOOK_FAILED_DENY = JSON.stringify({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: "Ledung's check of this manager's commands could not run, so it holds every command. Tell the person." },
});

/**
 * The hook's command line: this Node running the hook's script, inside a shell that prints a deny when it fails. A
 * real Codex 0.175 runs the command when its hook can't start or exits non-zero (self-check of #631, finding 1), and
 * the paths here can go (a Node upgrade, an update replacing the release, while a reattached app-server keeps the old
 * line), so a hook that fails holds the command instead of letting it through.
 *
 * On Windows (issue #639), where there is no /bin/sh and Codex runs a hook's command through cmd.exe, the command is
 * only the path of the launcher (hookLauncher), a batch file in Ledung's data folder that does the same. The path must
 * have nothing cmd.exe or a program's argument quoting reads specially (WINDOWS_PLAIN_PATH): such a path reaches
 * cmd.exe unchanged however Codex quotes it, where a quoted command line could be split wrong, fail to start and so let
 * every command through. A path that isn't plain is replaced by its 8.3 short path (`short`, windowsShortPath) when that
 * one is plain (issue #649: the data folder is under the user's folder, `C:\Users\Jane Doe\…`); else it throws, saying
 * why, and the manager does not start.
 */
export function hookCommand(node: string, entry: string, o: { platform?: NodeJS.Platform; launcher?: string; short?: string | null } = {}): string {
  if ((o.platform ?? process.platform) === 'win32') {
    if (o.launcher && WINDOWS_PLAIN_PATH.test(o.launcher)) return o.launcher;
    if (o.launcher && o.short && WINDOWS_PLAIN_PATH.test(o.short)) return o.short;
    const short = !o.launcher ? '' : o.short
      ? `, nor is its short (8.3) path ${o.short}`
      : ', and Windows gave no usable short (8.3) path for it (8.3 names may be off on that drive, or the launcher could not be written or read)';
    throw new Error(`its check's launcher ${o.launcher ?? '(none)'} is not in a folder whose path has only letters, digits and . _ - ~ \\ (no spaces), which Codex can run on Windows${short}`);
  }
  const q = (s: string) => (/^[\w./:@%+=,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
  return `/bin/sh -c ${q(`${q(node)} ${q(entry)} || printf '%s' ${q(HOOK_FAILED_DENY)}`)}`;
}

/** A Windows path that needs no quoting anywhere: a drive, then ASCII letters, digits, `_ . - ~` and backslashes. */
export const WINDOWS_PLAIN_PATH = /^[A-Za-z]:\\[\w.~\\-]*$/;

/**
 * The launcher's text on Windows (hookCommand): Node running the hook's script, and the deny printed when that fails
 * (Node or the script gone, or Node failing). `@echo off` so cmd.exe prints nothing of its own on stdout, which Codex
 * reads as the hook's answer; `%` doubled, as a batch file reads it; CRLF lines, as cmd.exe expects them. It ends with
 * `exit /b 0`: echo leaves the failed command's exit code in place (9009, 1), and Codex runs the command when its hook
 * exits non-zero, deny or not (self-check of #639, finding 1).
 */
export function hookLauncher(node: string, entry: string): string {
  const q = (s: string) => `"${s.replace(/%/g, '%%')}"`;
  return ['@echo off', `${q(node)} ${q(entry)} || echo ${HOOK_FAILED_DENY}`, 'exit /b 0', ''].join('\r\n');
}

/**
 * Writes the launcher when its text changed (a new Node or release), so a hook cmd.exe is running is not replaced under
 * it for nothing. A write that fails leaves the old one, whose failure the start check (codexHookRuns) or the
 * launcher's own deny catches.
 */
export function writeHookLauncher(file: string, text: string): void {
  try {
    if (fs.readFileSync(file, 'utf8') === text) return;
  } catch {
    // Not there yet.
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSafely(file, text);
}

/** The call the start check gives the hook (codexHookRuns): with no state named, a hook that ran holds it. */
export const HOOK_CHECK_CALL = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo ledung-hook-start-check' }, tool_use_id: 'ledung-start-check' });

/**
 * Whether the start check's answer (codexHookRuns) shows Ledung's hook itself ran: a deny that is not the launcher's
 * own (HOOK_FAILED_DENY, printed when Node or the script failed). Null when it did; otherwise what was wrong.
 */
export function hookCheckProblem(stdout: string): string | null {
  let out: { hookSpecificOutput?: { permissionDecision?: unknown; permissionDecisionReason?: unknown } } | null = null;
  try {
    out = JSON.parse(stdout.trim());
  } catch {
    return stdout.trim() ? `it answered what is not a hook's answer: ${stdout.trim().slice(0, 200)}` : 'it answered nothing';
  }
  const o = out?.hookSpecificOutput;
  if (o?.permissionDecision !== 'deny') return 'it did not hold a call it could not check';
  if (o.permissionDecisionReason === JSON.parse(HOOK_FAILED_DENY).hookSpecificOutput.permissionDecisionReason) return 'Node or its script could not run';
  return null;
}

/** The `-c` flag that gives the app-server the hook (source "sessionFlags"); its trust comes in a second flag. */
export function hookFlag(command: string): string[] {
  return ['-c', `hooks.PreToolUse=[{hooks=[{type="command",command=${toml(command)}}]}]`];
}

/** The `-c` flag that trusts the hook: its key and hash as Codex itself lists them (hooks/list). */
export function hookTrustFlag(key: string, hash: string): string[] {
  return ['-c', `hooks.state={${toml(key)}={trusted_hash=${toml(hash)}}}`];
}

/** Ledung's hook in a hooks/list answer: the session-flags PreToolUse hook with this command, or undefined. */
export function ledungHook(list: unknown, command: string): { key: string; currentHash: string; trustStatus: string } | undefined {
  const data = (list as { data?: { hooks?: unknown[] }[] })?.data ?? [];
  for (const entry of data) {
    for (const h of (entry.hooks ?? []) as Record<string, unknown>[]) {
      if (h.source === 'sessionFlags' && h.eventName === 'preToolUse' && h.command === command && typeof h.key === 'string' && typeof h.currentHash === 'string') {
        return { key: h.key, currentHash: h.currentHash, trustStatus: String(h.trustStatus) };
      }
    }
  }
  return undefined;
}
