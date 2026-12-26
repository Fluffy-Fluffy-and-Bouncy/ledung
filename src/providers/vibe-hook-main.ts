// The hook Mistral Vibe runs before each of a session's calls (issue #844, vibe-hook.ts), inside the session's sandbox: reads
// the call on stdin and the state file named in its environment; a held command is noted for Ledung and denied with a
// reason, anything else goes on to Vibe's own asking.
import fs from 'node:fs';
import { heldFile, readHookState } from './codex-hook.ts';
import { VIBE_HOOK_STATE_VAR, vibeHookVerdict } from './vibe-hook.ts';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
let input: { tool_name?: unknown; tool_input?: unknown; tool_call_id?: unknown } | null = null;
try {
  input = JSON.parse(raw);
} catch {
  // Not a call it can read: held.
}
const stateFile = process.env[VIBE_HOOK_STATE_VAR] ?? '';
const verdict = vibeHookVerdict(stateFile ? readHookState(stateFile) : null, input);
if (verdict) {
  if (stateFile && verdict.command) {
    try {
      fs.appendFileSync(heldFile(stateFile), `${JSON.stringify({ command: verdict.command, toolUseId: '', at: Date.now() })}\n`, { mode: 0o600 });
    } catch {
      // Held all the same; Ledung just doesn't ask about it.
    }
  }
  process.stdout.write(JSON.stringify({ decision: 'deny', reason: verdict.held }));
}
