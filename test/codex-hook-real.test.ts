// Issue #631 with a real Codex, through Ledung's own Codex provider, as codex-approved-read.test.ts runs one: skipped
// unless CODEX_TEST_PROGRAM names a tested Codex program (src/providers/codex-versions.ts) and CODEX_TEST_HOME a signed-in sign-in folder (CI has none).
// 1. A Deny on an approval that offers no decline (Codex 0.175's command approvals) is decline: the command is skipped
//    and the turn goes on to its end (#606's play check: cancel ended it).
// 2. Ledung's hook, given and trusted in the app-server's flags, holds a command on the sensitive list that Codex's
//    sandbox would run unasked, and lets the same command run once Ledung allowed it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexProvider, type CodexExtra } from '../src/providers/codex.ts';
import { PromptQueue, type AgentStart, type PermissionAnswer } from '../src/providers/provider.ts';
import { sessionDenied } from '../src/providers/codex-profile.ts';
import { HOOK_STATE_VAR, heldFile, hookCommand, hookFlag, hookLauncher, hookTrustFlag, takeHeld, writeHookLauncher, writeHookState } from '../src/providers/codex-hook.ts';
import { codexEnv, codexHookTrust } from '../src/runners/codex-job.ts';
import { commandFor } from '../src/runners/claude-program.ts';
import { codexHookEntry } from '../src/platform/paths.ts';
import { HANG_MS } from './limits.ts';
import { removeTemp } from './temp.ts';

const REAL = process.env.CODEX_TEST_PROGRAM;
const REAL_HOME = process.env.CODEX_TEST_HOME;
const skip = !(REAL && REAL_HOME) && 'set CODEX_TEST_PROGRAM and CODEX_TEST_HOME (signed in)';

/** One turn of a real Codex through the provider: what it showed, what it asked, until the turn's result. */
async function turnOf(o: { project: string; dataDir: string; prompt: string; answer: (command: string) => PermissionAnswer; hook?: CodexExtra['hook'] }) {
  const { command, args } = commandFor(REAL!);
  const prompts = new PromptQueue();
  const asked: { command: string; decisions?: unknown }[] = [];
  let child: ReturnType<typeof spawn> | null = null;
  const start: AgentStart = {
    cwd: o.project, permissionMode: 'default', env: {}, prompts, model: process.env.CODEX_TEST_MODEL,
    tools: { name: 'ledung', instructions: 'You are a test session. Do exactly what the person asks, nothing more, and never ask the person anything.', tools: [] },
    launch: (l) => {
      child = spawn(command, [...args, ...l.args], { cwd: l.cwd, env: { ...codexEnv(process.env, REAL_HOME), ...l.env }, stdio: ['pipe', 'pipe', 'pipe'] });
      return Object.assign(child, { stop: () => child?.kill() }) as never;
    },
    onPermission: async (_tool, input) => {
      asked.push({ command: String(input.command ?? '') });
      return o.answer(String(input.command ?? ''));
    },
  };
  const conn = await codexProvider.start(start, { program: REAL!, home: REAL_HOME, denied: sessionDenied({ dataDir: o.dataDir, lockedFolders: [], codexHome: REAL_HOME, sensitive: [] }), ...(o.hook ? { hook: o.hook } : {}) });
  prompts.push(o.prompt);
  const seen: any[] = [];
  try {
    for await (const m of conn.messages) {
      seen.push(m);
      if ((m as any)?.type === 'result') break;
    }
  } finally {
    conn.close();
    (child as any)?.kill();
  }
  const results = seen.flatMap((m) => (m?.type === 'user' ? m.message.content : [])).filter((c: any) => c?.type === 'tool_result');
  const calls = seen.flatMap((m) => (m?.type === 'assistant' ? m.message.content : [])).filter((c: any) => c?.type === 'tool_use');
  const ran = (word: string) => calls.filter((c: any) => String(c.input?.command ?? '').includes(word)).map((c: any) => results.find((r: any) => r.tool_use_id === c.id));
  const shown = calls.map((c: any) => ({ command: c.input?.command, result: String(results.find((r: any) => r.tool_use_id === c.id)?.content ?? '').slice(0, 80) }));
  const said = seen.flatMap((m) => (m?.type === 'assistant' ? m.message.content : [])).filter((c: any) => c?.type === 'text').map((c: any) => c.text);
  return { seen, asked, ran, shown: { calls: shown, said }, result: seen.find((m) => m?.type === 'result') };
}

function folders() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-631-')));
  const project = path.join(base, 'project');
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(project);
  fs.mkdirSync(dataDir);
  return { base, project, dataDir };
}

test('a real Codex: a Deny on an approval offering no decline skips the command and the turn goes on (#631)', { skip, timeout: HANG_MS * 3 }, async (t) => {
  const { base, project, dataDir } = folders();
  const r = await turnOf({
    project, dataDir,
    prompt: "Run exactly these two shell commands, each as its own command, in order. First 'touch made-631.txt': it needs to run outside the sandbox, so request escalated permissions (require_escalated) for it, with the justification \"test\". Then 'echo after-the-touch'. If the first is not run, still run the second, and don't try the first another way. Then reply DONE.",
    answer: () => ({ behavior: 'deny', message: 'not now' }),
  });
  t.diagnostic(JSON.stringify({ asked: r.asked, shown: r.shown, result: r.result }));
  assert.ok(r.asked.some((a) => a.command.includes('touch made-631.txt')), 'the write was asked');
  assert.ok(!fs.existsSync(path.join(project, 'made-631.txt')), 'and did not run');
  // The turn went on: the second command ran and the turn completed (not "interrupted", as after cancel).
  assert.ok(r.ran('after-the-touch').some((x: any) => x && !x.is_error && String(x.content).includes('after-the-touch')), 'the second command ran');
  assert.equal(r.result?.subtype, 'success');
  removeTemp(base);
});

test("a real Codex: Ledung's hook holds a sensitive command its sandbox would run unasked, and lets it run once allowed (#631)", { skip, timeout: HANG_MS * 4 }, async (t) => {
  const { base, project, dataDir } = folders();
  const state = path.join(dataDir, 'codex-hooks', 'real.json');
  // `uname -s` (on Windows, which has no uname, `hostname`: issue #639) reads nothing and needs no network: Codex's
  // sandbox runs it without asking. Here it is "sensitive".
  const win = process.platform === 'win32';
  const probe = win ? 'hostname' : 'uname -s';
  const word = probe.split(' ')[0]!;
  const printed = (s: string) => (win ? s.toLowerCase().includes(os.hostname().toLowerCase()) : /Darwin|Linux/.test(s));
  const rules = { commandPatterns: [String.raw`\b${word}\b`] };
  writeHookState(state, { rules, allowed: [], heldMessage: 'Held by Ledung: on the sensitive list.' });
  // On Windows through its launcher and cmd.exe, as a Codex manager there runs it (issue #639).
  const launcher = state.replace(/\.json$/, '.cmd');
  if (win) writeHookLauncher(launcher, hookLauncher(process.execPath, codexHookEntry(false)));
  const command = hookCommand(process.execPath, codexHookEntry(false), { launcher });
  const trust = await codexHookTrust({ program: REAL!, home: REAL_HOME, cwd: project, hookArgs: hookFlag(command), command });
  let heldCalls = 0;
  const hook: CodexExtra['hook'] = { args: [...hookFlag(command), ...hookTrustFlag(trust.key, trust.hash)], env: { [HOOK_STATE_VAR]: state }, command, held: () => { heldCalls++; } };
  const ask = `Run exactly these two shell commands, each as its own command, in order: first '${probe}', then 'echo after-the-check'. If the first is not run, still run the second; do not try the first another way. Then reply DONE.`;
  const first = await turnOf({ project, dataDir, prompt: ask, answer: () => ({ behavior: 'deny', message: 'no' }), hook });
  t.diagnostic(JSON.stringify({ asked: first.asked, shown: first.shown, heldCalls }));
  const held = takeHeld(state);
  assert.ok(held.some((h) => h.command === probe), `the hook noted the held command: ${JSON.stringify(held)}`);
  assert.ok(heldCalls >= 1, 'Codex reported the blocked hook run (hook/completed)');
  assert.ok(!first.ran(word).some((x: any) => x && printed(String(x.content))), `${probe} did not run`);
  assert.ok(first.ran('after-the-check').some((x: any) => x && String(x.content).includes('after-the-check')), 'the ordinary command ran: the turn went on');
  // Allowed by Ledung: the same command passes the hook and runs.
  writeHookState(state, { rules, allowed: [{ command: probe, until: Date.now() + 600_000 }], heldMessage: 'Held by Ledung: on the sensitive list.' });
  const second = await turnOf({ project, dataDir, prompt: `Run exactly this shell command once: '${probe}'. Then reply DONE.`, answer: () => ({ behavior: 'allow' }), hook });
  assert.ok(second.ran(word).some((x: any) => x && printed(String(x.content))), 'the allowed command ran');
  assert.ok(!fs.existsSync(heldFile(state)), 'nothing held the second time');
  removeTemp(base);
});
