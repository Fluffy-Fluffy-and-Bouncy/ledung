// A stand-in for OpenAI's `codex` program (issue #573), so codex_job's tests run without Codex or a sign-in. It notes
// every call (arguments, environment, folder, input) in FAKE_CODEX_LOG and answers as FAKE_CODEX_MODE says:
//   ok (default)  signed in; `sandbox` refuses the read; `exec` answers with ANSWER and usage
//   signed-out    `login status` fails, as Codex's does when not signed in
//   leaky         `sandbox` runs the command unsandboxed, as a sandbox that doesn't hold would
//   broken        `sandbox` refuses its arguments, as a Codex that takes other ones would, running nothing
//   fail          `exec` reports a failed turn after using tokens
//   unelevated    `sandbox` fails as Codex on Windows does without its elevated sandbox (issue #626 evidence 3)
// FAKE_CODEX_VERSION is the version `--version` prints (issue #651); left out: 0.175.0.
// The events are the shapes `codex exec --json` 0.175.0 printed in a real job (test/codex-job.test.ts).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const args = process.argv.slice(2);
const mode = process.env.FAKE_CODEX_MODE ?? 'ok';
const input = args[0] === 'exec' ? fs.readFileSync(0, 'utf8') : '';
if (process.env.FAKE_CODEX_LOG) {
  fs.appendFileSync(process.env.FAKE_CODEX_LOG, `${JSON.stringify({ args, env: process.env, cwd: process.cwd(), input })}\n`);
}
const say = (e) => process.stdout.write(`${JSON.stringify(e)}\n`);

// The version a Codex session needs (issue #581's session tests run the real start checks).
if (args[0] === '--version') {
  process.stdout.write(`codex-cli ${process.env.FAKE_CODEX_VERSION ?? '0.175.0'}\n`);
  process.exit(0);
}
if (args[0] === 'login') {
  process.stdout.write(mode === 'signed-out' ? 'Not logged in\n' : 'Logged in using ChatGPT\n');
  process.exit(mode === 'signed-out' ? 1 : 0);
}
// `app-server`, as far as Ledung's hook trust and a session's thread read it (issues #631, #612): initialize, then hooks/list, which lists a hook
// given in `-c hooks.PreToolUse=…` as Codex 0.175.0 lists one (source sessionFlags), trusted when a `-c hooks.state=…`
// names its key and hash. FAKE_CODEX_MODE `no-hooks` lists none, as a Codex that ignored the flag would.
if (args[0] === 'app-server') {
  const given = args.find((a) => a.startsWith('hooks.PreToolUse='));
  const command = given ? JSON.parse(/command=("(?:[^"\\]|\\.)*")/.exec(given)[1]) : null;
  const key = '/<session-flags>/config.toml:pre_tool_use:0:0';
  const hash = 'sha256:fake-codex-hook-hash';
  const trusted = args.some((a) => a.startsWith('hooks.state=') && a.includes(JSON.stringify(key)) && a.includes(JSON.stringify(hash)));
  const { createInterface } = await import('node:readline');
  createInterface({ input: process.stdin }).on('line', (line) => {
    const m = JSON.parse(line);
    if (m.method === 'initialize') say({ id: m.id, result: {} });
    // A session's thread and turns (issue #612's end-to-end test): the thread opened with the person as its reviewer,
    // as Codex 0.175.0 answers, and each turn one agent message, "FAKE CODEX HEARD: <the prompt>", then completed.
    if (m.method === 'thread/start') {
      say({ id: m.id, result: { thread: { id: 'thread-fake-session', cwd: m.params?.cwd, cliVersion: process.env.FAKE_CODEX_VERSION ?? '0.175.0' }, model: 'gpt-fake', cwd: m.params?.cwd, approvalsReviewer: m.params?.approvalsReviewer } });
    }
    if (m.method === 'turn/start') {
      const prompt = (m.params?.input ?? []).map((i) => i?.text ?? '').join(' ').trim();
      say({ id: m.id, result: { turn: { id: 'turn-fake-1', status: 'inProgress' } } });
      say({ method: 'turn/started', params: { threadId: m.params?.threadId, turn: { id: 'turn-fake-1', status: 'inProgress' } } });
      say({ method: 'item/completed', params: { threadId: m.params?.threadId, item: { id: 'msg-fake-1', type: 'agentMessage', text: `FAKE CODEX HEARD: ${prompt}` } } });
      say({ method: 'turn/completed', params: { threadId: m.params?.threadId, turn: { id: 'turn-fake-1', status: 'completed', durationMs: 5 } } });
    }
    if (m.method === 'model/list') say({ id: m.id, result: { data: [] } });
    if (m.method === 'account/rateLimits/read') say({ id: m.id, error: { code: -32601, message: 'not in the stand-in' } });
    if (m.method === 'hooks/list') {
      const hooks = command && mode !== 'no-hooks'
        ? [{ key, eventName: 'preToolUse', handlerType: 'command', command, source: 'sessionFlags', currentHash: hash, trustStatus: trusted ? 'trusted' : 'untrusted' }]
        : [];
      say({ id: m.id, result: { data: [{ cwd: m.params?.cwds?.[0] ?? process.cwd(), hooks, warnings: [], errors: [] }] } });
    }
  });
  await new Promise(() => {});
}
if (args[0] === 'sandbox') {
  const command = args.slice(args.indexOf('--') + 1);
  if (mode === 'leaky') process.exit(spawnSync(command[0], command.slice(1), { stdio: 'inherit' }).status ?? 1);
  if (mode === 'unelevated') {
    process.stderr.write('Error: windows sandbox failed: Restricted read-only access requires the elevated Windows sandbox backend\n');
    process.exit(1);
  }
  if (mode === 'broken') {
    process.stderr.write("error: unexpected argument '-P' found\n");
    process.exit(2);
  }
  // What the check's script prints when the system refuses its read.
  process.stdout.write('denied:EPERM\n');
  process.exit(0);
}
if (args[0] === 'exec') {
  say({ type: 'thread.started', thread_id: 'thread-fake-1' });
  say({ type: 'turn.started' });
  if (mode === 'fail') {
    say({ type: 'turn.completed', usage: { input_tokens: 900, cached_input_tokens: 100, output_tokens: 7 } });
    say({ type: 'turn.failed', error: { message: 'model overloaded' } });
    process.exit(1);
  }
  say({ type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: 'first thought' } });
  say({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: 'ANSWER' } });
  say({ type: 'turn.completed', usage: { input_tokens: 15380, cached_input_tokens: 11392, output_tokens: 5, reasoning_output_tokens: 2 } });
  process.exit(0);
}
process.exit(2);
