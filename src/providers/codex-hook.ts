// Ledung's check of a Codex manager's commands before they run (issue #631, Martin, Ledung question #2481: "a — Hook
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
 * shell command is checked (Codex sends every command as Bash), as the approval path checks it (matchSensitive). A
 * state that can't be read holds every command: the check fails closed.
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
  return matchSensitive('Bash', { command }, state.rules) ? { held: state.heldMessage, command } : null;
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

/** Writes the state whole (atomically, so the hook never reads half of it). */
export function writeHookState(file: string, state: HookState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSafely(file, JSON.stringify(state));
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
    return fs.readFileSync(taking, 'utf8').split('\n').flatMap((l) => {
      try {
        const h = JSON.parse(l);
        return typeof h?.command === 'string' ? [{ command: h.command, toolUseId: String(h.toolUseId ?? ''), at: Number(h.at) || 0 }] : [];
      } catch {
        return [];
      }
    });
  } finally {
    fs.rmSync(taking, { force: true });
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
 */
export function hookCommand(node: string, entry: string, platform: NodeJS.Platform = process.platform): string {
  // Through /bin/sh, so not on Windows: a hook there that can't start would let every command through, so a manager
  // there does not start (self-check of #631; Codex on Windows is #626).
  if (platform === 'win32') throw new Error("its check runs through /bin/sh, which Windows doesn't have");
  const q = (s: string) => (/^[\w./:@%+=,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
  return `/bin/sh -c ${q(`${q(node)} ${q(entry)} || printf '%s' ${q(HOOK_FAILED_DENY)}`)}`;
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
