// What Ledung's hook in Mistral Vibe checks (issue #844, vibe.ts): the held-command check of Codex's hook (codex-hook.ts),
// read from Vibe's form of a call. Apart from vibe.ts, as the hook starts before every call and loads only this.
import fs from 'node:fs';
import path from 'node:path';
import { hookVerdict, type HookInput, type HookState } from './codex-hook.ts';

/** The variable that names the session's hook state file in Vibe's environment, which its hooks inherit. */
export const VIBE_HOOK_STATE_VAR = 'VIBE_LEDUNG_HOOK_STATE';

/** Vibe's names for its shell; any other call that carries a command is one too. */
const SHELL_TOOL = /(?:^|[._])(?:bash|shell|powershell|exec)$/i;

/** Vibe's tools that write a file, and what they may call it (acp-messages.ts). */
const WRITE_TOOL = /(?:^|[._])(?:write_file|edit)$/i;
const FILE_KEYS = ['file_path', 'filePath', 'path'];

/** A path and its real one, where it or its nearest folder exists. */
export function spellings(p: string): string[] {
  const rest: string[] = [];
  for (let at = p; ; at = path.dirname(at)) {
    try {
      return [...new Set([p, path.join(fs.realpathSync(at), ...rest.reverse())])];
    } catch {
      if (path.dirname(at) === at) return [p];
      rest.push(path.basename(at));
    }
  }
}

/** The file the system opens for a path, by its name on the disk: a `..` after a link goes up from where the link points. */
export function openedPath(p: string): string {
  const rest: string[] = [];
  for (let at = p; ; at = path.dirname(at)) {
    try {
      return path.join(fs.realpathSync.native(at), ...rest.reverse());
    } catch {
      if (path.dirname(at) === at) return p;
      rest.push(path.basename(at));
    }
  }
}

/** Every folder above a path, the root left out. */
export const foldersAbove = (p: string): string[] => { const up: string[] = []; for (let d = path.dirname(p); d !== path.dirname(d); d = path.dirname(d)) up.push(d); return up; };

/**
 * Why the sandbox will refuse to write this file, in words for the agent and the person, or null. Said before Vibe asks:
 * the person would otherwise be asked for something an Allow can't give. The sandbox is what refuses it (vibeProfile).
 */
export function writeRefused(file: string, writes: NonNullable<HookState['writes']>): string | null {
  const fold = (s: string) => s.normalize('NFC').toLowerCase();
  const real = fold(spellings(path.resolve(file)).at(-1)!);
  const inside = (d: string) => real === fold(d) || real.startsWith(`${fold(d)}${path.sep}`);
  const by = process.platform === 'win32' ? 'the limits Windows sets' : "macOS's sandbox";
  const never = "Allowing it doesn't change that";
  // A folder on the way to a closed file that isn't there can't be made either.
  if (writes.closed.some((c) => inside(c) || foldersAbove(c).some((d) => inside(d) && !fs.existsSync(d)))) {
    return `Not written: ${file} is closed to this session by ${by}, as Claude Code, Codex, git or Ledung run or obey what is there by themselves. ${never}: the person can make this change themselves.`;
  }
  if (writes.open.some(inside)) return null;
  return `Not written: ${file} is outside what ${process.platform === 'win32' ? 'Windows' : by} lets this session write, which is the project folder and the temporary folder. ${never}: write it in the project, or tell the person what to put there.`;
}

/**
 * The hook's verdict on one call of Vibe's (its pre_tool input): null lets it go on to Vibe's own asking; otherwise it
 * is held, with the reason the agent reads. Commands are checked as Codex's are (hookVerdict); a call that can't be
 * read is held. Other tools ask by themselves, which vibeConfig sees to.
 */
export function vibeHookVerdict(state: HookState | null, input: { tool_name?: unknown; tool_input?: unknown } | null): { held: string; command: string } | null {
  if (!input || typeof input !== 'object' || typeof input.tool_name !== 'string') return hookVerdict(state, null);
  const args = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input as { command?: unknown } : {};
  const file = WRITE_TOOL.test(input.tool_name) ? FILE_KEYS.map((k) => (args as Record<string, unknown>)[k]).find((v) => typeof v === 'string') as string | undefined : undefined;
  const refused = file && state?.writes ? writeRefused(file, state.writes) : null;
  if (refused) return { held: refused, command: '' };
  const shell = SHELL_TOOL.test(input.tool_name) || 'command' in args;
  return hookVerdict(state, { tool_name: shell ? 'Bash' : input.tool_name, tool_input: args } as HookInput);
}
