// The hook Google's Antigravity runs before each of a session's calls (issue #931, antigravity-hook.ts): reads the call on
// stdin and the state file named in its arguments (its documentation doesn't say which variables a hook gets). It notes
// every call for Ledung, then refuses it with a reason or says nothing. If it fails in any way its wrapper refuses the
// call (antigravityHookCommand).
import fs from 'node:fs';
import { heldFile, readHookState } from './codex-hook.ts';
import { antigravityHookVerdict, argsHash, seenFile, type AntigravityHookInput, type AntigravityHookState } from './antigravity-hook.ts';

const stateFile = process.argv[2] ?? '';
let raw = '';
for await (const chunk of process.stdin) raw += chunk;
let input: AntigravityHookInput | null = null;
try {
  input = JSON.parse(raw);
} catch {
  // Not a call it can read: held.
}
const verdict = antigravityHookVerdict(readHookState(stateFile) as AntigravityHookState | null, input);
const note = (file: string, o: unknown) => fs.appendFileSync(file, `${JSON.stringify(o)}\n`, { mode: 0o600 });
// Not noted is not seen: this may throw, and the call is then refused.
if (stateFile) note(seenFile(stateFile), { id: input?.toolCall?.id, name: input?.toolCall?.name, args: argsHash(input?.toolCall?.args), refused: !!verdict, at: Date.now() });
if (verdict) {
  if (stateFile && verdict.command) {
    try {
      note(heldFile(stateFile), { command: verdict.command, toolUseId: '', at: Date.now() });
    } catch {
      // Held all the same; Ledung just doesn't ask about it.
    }
  }
  process.stdout.write(JSON.stringify({ decision: 'deny', reason: verdict.held }));
}
