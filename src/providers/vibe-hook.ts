// What Ledung's hook in Mistral Vibe checks (issue #844, vibe.ts): the held-command check of Codex's hook (codex-hook.ts),
// read from Vibe's form of a call. Apart from vibe.ts, as the hook starts before every call and loads only this.
import { hookVerdict, type HookInput, type HookState } from './codex-hook.ts';

/** The variable that names the session's hook state file in Vibe's environment, which its hooks inherit. */
export const VIBE_HOOK_STATE_VAR = 'VIBE_LEDUNG_HOOK_STATE';

/** Vibe's names for its shell; any other call that carries a command is one too. */
const SHELL_TOOL = /(?:^|[._])(?:bash|shell|powershell|exec)$/i;

/**
 * The hook's verdict on one call of Vibe's (its pre_tool input): null lets it go on to Vibe's own asking; otherwise it
 * is held, with the reason the agent reads. Commands are checked as Codex's are (hookVerdict); a call that can't be
 * read is held. Other tools ask by themselves, which vibeConfig sees to.
 */
export function vibeHookVerdict(state: HookState | null, input: { tool_name?: unknown; tool_input?: unknown } | null): { held: string; command: string } | null {
  if (!input || typeof input !== 'object' || typeof input.tool_name !== 'string') return hookVerdict(state, null);
  const args = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input as { command?: unknown } : {};
  const shell = SHELL_TOOL.test(input.tool_name) || 'command' in args;
  return hookVerdict(state, { tool_name: shell ? 'Bash' : input.tool_name, tool_input: args } as HookInput);
}
