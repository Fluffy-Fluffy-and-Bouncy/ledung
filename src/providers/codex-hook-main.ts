// The PreToolUse hook Codex runs before each of a Codex manager's commands (issue #631, codex-hook.ts): reads the
// call on stdin and the session's state file named in its environment; a held command is noted for Ledung and
// denied with a reason, anything else runs. Codex runs it outside its sandbox, with Codex's own environment.
import fs from 'node:fs';
import { HOOK_STATE_VAR, heldFile, hookVerdict, readHookState, type HookInput } from './codex-hook.ts';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
let input: HookInput | null = null;
try {
  input = JSON.parse(raw);
} catch {
  // Not a call it can read: held (hookVerdict).
}
const stateFile = process.env[HOOK_STATE_VAR] ?? '';
const verdict = hookVerdict(stateFile ? readHookState(stateFile) : null, input);
if (verdict) {
  if (stateFile) {
    try {
      fs.appendFileSync(heldFile(stateFile), `${JSON.stringify({ command: verdict.command, toolUseId: String(input?.tool_use_id ?? ''), at: Date.now() })}\n`, { mode: 0o600 });
    } catch {
      // Held all the same; Ledung just doesn't ask about it.
    }
  }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: verdict.held } }));
}
