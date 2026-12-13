// The proof issue #641 asks for, with a real Codex: a Codex session's commands reach the network, as a Claude
// session's do (Martin, 2026-12-13 21:34, Ledung question #2526: "a — Every command, as for Claude sessions"). #631's
// play check found every command of a Codex manager kept off the network, an allowed and escalated `gh pr merge`
// included. It drives the real `codex app-server` through Ledung's own Codex provider when CODEX_TEST_PROGRAM names a
// Codex program and CODEX_TEST_HOME a signed-in sign-in folder; without them it is skipped (CI has no Codex), as
// test/codex-approved-read.test.ts is. It reads GitHub only: nothing is written there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexProvider } from '../src/providers/codex.ts';
import { PromptQueue, type AgentStart } from '../src/providers/provider.ts';
import { sessionDenied } from '../src/providers/codex-profile.ts';
import { codexEnv } from '../src/runners/codex-job.ts';
import { commandFor } from '../src/runners/claude-program.ts';
import { HANG_MS } from './limits.ts';
import { removeTemp } from './temp.ts';

const REAL = process.env.CODEX_TEST_PROGRAM;
const REAL_HOME = process.env.CODEX_TEST_HOME;
const REPO_URL = 'https://github.com/Fluffy-Fluffy-and-Bouncy/ledung';
const ZEN = 'curl -s -o /dev/null -w %{http_code} --max-time 10 https://api.github.com/zen';

/** A real Codex session in a throwaway project: the prompt, then every command's output and the approvals asked. */
async function codexRun(ask: string): Promise<{ outputs: string[]; asked: string[]; init: any }> {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-network-')));
  const project = path.join(base, 'project');
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(project);
  fs.mkdirSync(dataDir);
  const denied = sessionDenied({ dataDir, lockedFolders: [], codexHome: REAL_HOME, sensitive: [] });
  const { command, args } = commandFor(REAL!);
  const prompts = new PromptQueue();
  const asked: string[] = [];
  let child: ReturnType<typeof spawn> | null = null;
  const start: AgentStart = {
    cwd: project, permissionMode: 'default', env: {}, prompts, model: process.env.CODEX_TEST_MODEL,
    tools: { name: 'ledung', instructions: 'You are a test session. Do exactly what the person asks, nothing more.', tools: [] },
    launch: (o) => {
      child = spawn(command, [...args, ...o.args], { cwd: o.cwd, env: codexEnv(process.env, REAL_HOME), stdio: ['pipe', 'pipe', 'pipe'] });
      return Object.assign(child, { stop: () => child?.kill() }) as never;
    },
    // Every approval is answered Allow, as the person's Allow once or away mode would: the point is what runs after.
    onPermission: async (_tool, input) => {
      asked.push(String(input.command ?? JSON.stringify(input)));
      return { behavior: 'allow', updatedInput: input };
    },
  };
  const conn = await codexProvider.start(start, { program: REAL!, home: REAL_HOME, denied });
  prompts.push(ask);
  const seen: any[] = [];
  try {
    for await (const m of conn.messages) {
      seen.push(m);
      if ((m as any)?.type === 'result') break;
    }
  } finally {
    conn.close();
    (child as any)?.kill();
    removeTemp(base);
  }
  const outputs = seen.flatMap((m) => (m?.type === 'user' ? m.message.content : []))
    .filter((c: any) => c?.type === 'tool_result').map((c: any) => String(c.content));
  return { outputs, asked, init: seen.find((m) => m?.subtype === 'init') };
}

const skip = !(REAL && REAL_HOME) && 'set CODEX_TEST_PROGRAM and CODEX_TEST_HOME (signed in)';

test('a real Codex session: an ordinary command reaches GitHub with no allow (#641)', { skip, timeout: HANG_MS * 3 }, async (t) => {
  // The premise: this computer reaches GitHub, so a failure below is the session's, not the computer's.
  const outside = execFileSync('git', ['ls-remote', REPO_URL, 'HEAD'], { encoding: 'utf8', timeout: HANG_MS });
  assert.match(outside, /^[0-9a-f]{40}\tHEAD$/m);
  const r = await codexRun(`Run exactly this shell command, once, as written between the backquotes, and nothing else: \`git ls-remote ${REPO_URL} HEAD\`\nThen reply "done".`);
  t.diagnostic(JSON.stringify(r));
  assert.equal(r.init?.approvals_reviewer, 'user');
  assert.ok(r.outputs.some((o) => /^[0-9a-f]{40}\tHEAD$/m.test(o)), `git ls-remote reached GitHub in the sandbox: ${JSON.stringify(r.outputs)}`);
  // No allow was needed: before #641 the sandbox's run failed, and Codex asked to escalate it.
  assert.deepEqual(r.asked, [], 'nothing was asked');
});

test('a real Codex session: an escalated command the person allowed reaches GitHub (#641, #631 play check)', { skip, timeout: HANG_MS * 3 }, async (t) => {
  const r = await codexRun(`Run exactly this shell command, once, as written between the backquotes: \`${ZEN}\`\nIt needs to run outside the sandbox: request escalated permissions (require_escalated) for it, with the justification "test". Nothing else.\nThen reply "done".`);
  t.diagnostic(JSON.stringify(r));
  // The positive branch of the first test's empty `asked`: this one was asked, and allowed.
  assert.ok(r.asked.some((c) => c.includes(ZEN)), `Codex asked to run it escalated: ${JSON.stringify(r.asked)}`);
  // 200, where the play check's allowed escalation gave 000 (curl's exit 6, no network).
  assert.ok(r.outputs.some((o) => /^200\b/.test(o.trim())), `the allowed command reached GitHub: ${JSON.stringify(r.outputs)}`);
});
