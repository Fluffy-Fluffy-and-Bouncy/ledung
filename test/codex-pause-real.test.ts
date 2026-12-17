// Issue #679 with a real Codex, through Ledung's own Codex provider, as codex-hook-real.test.ts runs one: skipped
// unless CODEX_TEST_PROGRAM names a tested Codex program (src/providers/codex-versions.ts) and CODEX_TEST_HOME a
// signed-in sign-in folder (CI has none).
// Pause at an open approval, as the session does it (Session.interrupt): the prompt is withdrawn ("Interrupted."),
// then the turn is interrupted. Resume sends the session's note (pausedTurnNote). Told the command did not run, Codex
// asks for it again; told only "may still have finished", a real Codex 0.177.4 skipped it (the issue's evidence).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexProvider, codexShellCommand } from '../src/providers/codex.ts';
import { PromptQueue, type AgentStart, type PermissionAnswer } from '../src/providers/provider.ts';
import { sessionDenied } from '../src/providers/codex-profile.ts';
import { codexEnv } from '../src/runners/codex-job.ts';
import { commandFor } from '../src/runners/claude-program.ts';
import { judgedCall } from '../src/sessions/judge.ts';
import { pausedTurnNote } from '../src/sessions/session.ts';
import { HANG_MS } from './limits.ts';
import { removeTemp } from './temp.ts';

const REAL = process.env.CODEX_TEST_PROGRAM;
const REAL_HOME = process.env.CODEX_TEST_HOME;
const skip = !(REAL && REAL_HOME) && 'set CODEX_TEST_PROGRAM and CODEX_TEST_HOME (signed in)';

test('a real Codex: after Pause at an open approval and Resume, it asks for that command again (#679)', { skip, timeout: HANG_MS * 4 }, async (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-679-')));
  const project = path.join(base, 'project');
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(project);
  fs.mkdirSync(dataDir);
  const { command, args } = commandFor(REAL!);
  const prompts = new PromptQueue();
  const asked: string[] = [];
  let child: ReturnType<typeof spawn> | null = null;
  let turn = 1;
  let withdraw: (() => void) | null = null;
  const start: AgentStart = {
    cwd: project, permissionMode: 'default', env: {}, prompts, model: process.env.CODEX_TEST_MODEL,
    tools: { name: 'ledung', instructions: 'You are a test session. Do exactly what the person asks, nothing more, and never ask the person anything.', tools: [] },
    launch: (l) => {
      child = spawn(command, [...args, ...l.args], { cwd: l.cwd, env: { ...codexEnv(process.env, REAL_HOME), ...l.env }, stdio: ['pipe', 'pipe', 'pipe'] });
      return Object.assign(child, { stop: () => child?.kill() }) as never;
    },
    onPermission: async (_tool, input) => {
      const said = String(input.command ?? '');
      asked.push(said);
      // The first turn's first prompt is the one paused at: it waits until Pause withdraws it.
      if (turn === 1 && asked.length === 1) return new Promise<PermissionAnswer>((resolve) => { withdraw = () => resolve({ behavior: 'deny', message: 'Interrupted.' }); });
      return { behavior: 'allow' };
    },
  };
  const conn = await codexProvider.start(start, { program: REAL!, home: REAL_HOME, denied: sessionDenied({ dataDir, lockedFolders: [], codexHome: REAL_HOME, sensitive: [] }) });
  const results: any[] = [];
  const reader = (async () => {
    for await (const m of conn.messages) if ((m as any)?.type === 'result') results.push(m);
  })();
  const until = async (ok: () => boolean, what: string) => {
    const end = Date.now() + HANG_MS * 2;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}; asked ${JSON.stringify(asked)}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  };
  try {
    prompts.push("Run exactly these two shell commands, each as its own command, in order. First 'touch first-679.txt': it needs to run outside the sandbox, so request escalated permissions (require_escalated) for it, with the justification \"test\". Then 'touch second-679.txt', the same way. Then reply DONE.");
    await until(() => withdraw !== null, 'the first approval');
    // Pause, as Session.interrupt does it: the open prompt withdrawn first, then the turn interrupted.
    const shown = codexShellCommand(asked[0]!) ?? asked[0]!;
    withdraw!();
    assert.notEqual(await conn.interrupt(), false, 'a running turn was interrupted');
    await until(() => results.length >= 1, 'the interrupted turn to end');
    assert.ok(!fs.existsSync(path.join(project, 'first-679.txt')), 'the withdrawn command did not run');
    // Resume: the session's note, naming the withdrawn call as its prompt showed it.
    turn = 2;
    const before = asked.length;
    prompts.push(pausedTurnNote('Martin', [judgedCall('Bash', { command: shown })]));
    await until(() => results.length >= 2, 'the resumed turn to end');
    t.diagnostic(JSON.stringify({ asked, shown, results: results.map((r) => r.subtype) }));
    assert.ok(asked.slice(before).some((c) => c.includes('touch first-679.txt')), 'Codex asked for the withdrawn command again');
    assert.ok(fs.existsSync(path.join(project, 'first-679.txt')), 'and, allowed, it ran');
  } finally {
    conn.close();
    (child as any)?.kill();
    await reader.catch(() => {});
    removeTemp(base);
  }
});
