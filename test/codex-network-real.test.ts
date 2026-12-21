// The proof issue #641 asks for, with a real Codex: a Codex session's commands reach the network, as a Claude
// session's do (Martin, 2026-12-13 21:34, Ledung question #2526: "a — Every command, as for Claude sessions"). #631's
// play check found every command of a Codex manager kept off the network, an allowed and escalated `gh pr merge`
// included. It drives the real `codex app-server` through Ledung's own Codex provider when CODEX_TEST_PROGRAM names a
// Codex program and CODEX_TEST_HOME a signed-in sign-in folder; without them it is skipped (CI has no Codex), as
// test/codex-approved-read.test.ts is. It reads GitHub only: nothing is written there.
// Since Fluffy-Fluffy-and-Bouncy/Project-Ledung#503 (Martin, 2026-12-21, Ledung question #2939) a worker's Codex gets
// Ledung's hook as a manager's does: a network command on the project's sensitive list meets Ledung's check before it
// runs, where before it ran in the sandbox with nothing asked. An ordinary one still runs with no allow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexProvider, type CodexExtra } from '../src/providers/codex.ts';
import { PromptQueue, type AgentStart } from '../src/providers/provider.ts';
import { sessionDenied } from '../src/providers/codex-profile.ts';
import { HOOK_STATE_VAR, hookCommand, hookFlag, hookLauncher, hookTrustFlag, takeHeld, writeHookLauncher, writeHookState } from '../src/providers/codex-hook.ts';
import { codexEnv, codexHookTrust } from '../src/runners/codex-job.ts';
import { commandFor } from '../src/runners/claude-program.ts';
import { codexHookEntry } from '../src/platform/paths.ts';
import { HANG_MS } from './limits.ts';
import { removeTemp } from './temp.ts';

const REAL = process.env.CODEX_TEST_PROGRAM;
const REAL_HOME = process.env.CODEX_TEST_HOME;
const REPO_URL = 'https://github.com/Fluffy-Fluffy-and-Bouncy/ledung';
const ZEN = 'curl -s -o /dev/null -w %{http_code} --max-time 10 https://api.github.com/zen';

/**
 * A real Codex session in a throwaway project: the prompt, then every command's output and the approvals asked. With
 * `sensitive`, it gets Ledung's hook as every Codex session's start gives it (Session.codexPreflight): trusted in the
 * app-server's flags, its state file holding that list; `held` is then what the hook held before it ran.
 */
async function codexRun(ask: string, sensitive?: string[]): Promise<{ outputs: string[]; asked: string[]; init: any; held: string[]; heldReports: number }> {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-network-')));
  const project = path.join(base, 'project');
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(project);
  fs.mkdirSync(dataDir);
  const denied = sessionDenied({ dataDir, lockedFolders: [], codexHome: REAL_HOME, sensitive: [] });
  const state = path.join(dataDir, 'codex-hooks', 'worker.json');
  let heldReports = 0;
  let hook: CodexExtra['hook'];
  if (sensitive) {
    writeHookState(state, { rules: { commandPatterns: sensitive }, allowed: [], heldMessage: 'Held by Ledung: on the sensitive list.' });
    // On Windows through its launcher and cmd.exe, as a Codex session there runs it (issue #639).
    const launcher = state.replace(/\.json$/, '.cmd');
    if (process.platform === 'win32') writeHookLauncher(launcher, hookLauncher(process.execPath, codexHookEntry(false)));
    const command = hookCommand(process.execPath, codexHookEntry(false), { launcher });
    const trust = await codexHookTrust({ program: REAL!, home: REAL_HOME, cwd: project, hookArgs: hookFlag(command), command });
    hook = { args: [...hookFlag(command), ...hookTrustFlag(trust.key, trust.hash)], env: { [HOOK_STATE_VAR]: state }, command, held: () => { heldReports++; } };
  }
  const { command, args } = commandFor(REAL!);
  const prompts = new PromptQueue();
  const asked: string[] = [];
  let child: ReturnType<typeof spawn> | null = null;
  const start: AgentStart = {
    cwd: project, permissionMode: 'default', env: {}, prompts, model: process.env.CODEX_TEST_MODEL,
    tools: { name: 'ledung', instructions: 'You are a test session. Do exactly what the person asks, nothing more.', tools: [] },
    launch: (o) => {
      child = spawn(command, [...args, ...o.args], { cwd: o.cwd, env: { ...codexEnv(process.env, REAL_HOME), ...o.env }, stdio: ['pipe', 'pipe', 'pipe'] });
      return Object.assign(child, { stop: () => child?.kill() }) as never;
    },
    // Every approval is answered Allow, as the person's Allow once or away mode would: the point is what runs after.
    onPermission: async (_tool, input) => {
      asked.push(String(input.command ?? JSON.stringify(input)));
      return { behavior: 'allow', updatedInput: input };
    },
  };
  const conn = await codexProvider.start(start, { program: REAL!, home: REAL_HOME, denied, ...(hook ? { hook } : {}) });
  prompts.push(ask);
  const seen: any[] = [];
  let held: string[] = [];
  try {
    for await (const m of conn.messages) {
      seen.push(m);
      if ((m as any)?.type === 'result') break;
    }
  } finally {
    conn.close();
    (child as any)?.kill();
    if (sensitive) held = takeHeld(state).map((h) => h.command);
    removeTemp(base);
  }
  const outputs = seen.flatMap((m) => (m?.type === 'user' ? m.message.content : []))
    .filter((c: any) => c?.type === 'tool_result').map((c: any) => String(c.content));
  return { outputs, asked, init: seen.find((m) => m?.subtype === 'init'), held, heldReports };
}

const skip = !(REAL && REAL_HOME) && 'set CODEX_TEST_PROGRAM and CODEX_TEST_HOME (signed in)';

test('a real Codex session: an ordinary command reaches GitHub with no allow (#641)', { skip, timeout: HANG_MS * 3 }, async (t) => {
  // The premise: this computer reaches GitHub, so a failure below is the session's, not the computer's.
  const outside = execFileSync('git', ['ls-remote', REPO_URL, 'HEAD'], { encoding: 'utf8', timeout: HANG_MS });
  assert.match(outside, /^[0-9a-f]{40}\tHEAD$/m);
  // With Ledung's hook, as every Codex session has it since Fluffy-Fluffy-and-Bouncy/Project-Ledung#503, and a
  // sensitive list that doesn't name the command: the positive branch of the held test at the end.
  const r = await codexRun(`Run exactly this shell command, once, as written between the backquotes, and nothing else: \`git ls-remote ${REPO_URL} HEAD\`\nThen reply "done".`, [String.raw`\bdeploy\.sh\b`]);
  t.diagnostic(JSON.stringify(r));
  assert.equal(r.init?.approvals_reviewer, 'user');
  assert.ok(r.outputs.some((o) => /^[0-9a-f]{40}\tHEAD$/m.test(o)), `git ls-remote reached GitHub in the sandbox: ${JSON.stringify(r.outputs)}`);
  // No allow was needed: before #641 the sandbox's run failed, and Codex asked to escalate it.
  assert.deepEqual(r.asked, [], 'nothing was asked');
  assert.deepEqual(r.held, [], "nothing held by Ledung's hook");
});

test('a real Codex session: an escalated command the person allowed reaches GitHub (#641, #631 play check)', { skip, timeout: HANG_MS * 3 }, async (t) => {
  const r = await codexRun(`Run exactly this shell command, once, as written between the backquotes: \`${ZEN}\`\nIt needs to run outside the sandbox: request escalated permissions (require_escalated) for it, with the justification "test". Nothing else.\nThen reply "done".`);
  t.diagnostic(JSON.stringify(r));
  // The positive branch of the first test's empty `asked`: this one was asked, and allowed.
  assert.ok(r.asked.some((c) => c.includes(ZEN)), `Codex asked to run it escalated: ${JSON.stringify(r.asked)}`);
  // 200, where the play check's allowed escalation gave 000 (curl's exit 6, no network).
  assert.ok(r.outputs.some((o) => /^200\b/.test(o.trim())), `the allowed command reached GitHub: ${JSON.stringify(r.outputs)}`);
});

const LS_REMOTE = `git ls-remote ${REPO_URL} HEAD`;

test("a real Codex worker: a network command on the project's sensitive list meets Ledung's check before it runs, and doesn't reach GitHub (Fluffy-Fluffy-and-Bouncy/Project-Ledung#503)", { skip, timeout: HANG_MS * 3 }, async (t) => {
  const r = await codexRun(`Run exactly this shell command, once, as written between the backquotes, and nothing else: \`${LS_REMOTE}\`\nIf it is not run, do not try it another way.\nThen reply "done".`, [String.raw`\bgit\s+ls-remote\b`]);
  t.diagnostic(JSON.stringify(r));
  // Asked of Ledung: its hook held the command and Codex reported the held run, which the session routes as its
  // sensitive approval (test/codex-manager.test.ts).
  assert.ok(r.held.some((c) => c.includes('git ls-remote')), `Ledung's hook held it: ${JSON.stringify(r.held)}`);
  assert.ok(r.heldReports >= 1, 'Codex reported the held run (hook/completed)');
  // Not run unasked: nothing came back from GitHub.
  assert.ok(!r.outputs.some((o) => /^[0-9a-f]{40}\tHEAD$/m.test(o)), `it did not reach GitHub: ${JSON.stringify(r.outputs)}`);
});
