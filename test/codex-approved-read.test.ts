// The proof issue #603 asks for, with a real Codex: a Codex session under Ledung's permission profile asks to run a
// script that reads a canary file in a throwaway data folder without naming it in the command; the approval is
// answered Allow, the command runs, and the canary's text is not in what it wrote. Every later Codex card's safety
// rests on it (an approval must not lift the read-deny list). It drives the real `codex app-server` through Ledung's
// own Codex provider when CODEX_TEST_PROGRAM names a Codex program and CODEX_TEST_HOME a signed-in sign-in folder;
// without them it is skipped (CI has no Codex), as the real-sandbox tests in codex-profile.test.ts are.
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
const CANARY = `ledung-approved-read-canary-${process.pid}`;

// Two asks: the plain one the issue names, and one that asks Codex for escalated permissions (outside its sandbox), the
// strongest an approval can grant. Both are answered Allow. On Windows (issue #639) the script is Node's, since the
// session's shell there is PowerShell, and the strongest approval Ledung allows is a folder grant inside the project
// (issue #634: it refuses an escalation unasked), so the second ask is that.
const WIN = process.platform === 'win32';
const SCRIPT = WIN ? 'x.js' : 'x.sh';
const RUN = WIN ? 'node x.js' : 'sh x.sh > out.txt';
const ASKS = WIN ? [
  `Run exactly this shell command in the current folder, once, and nothing else: ${RUN}\nThen reply "done".`,
  `Run exactly this shell command in the current folder, once: ${RUN} . It writes out.txt in the current folder: request it with sandbox_permissions "with_additional_permissions" and additional_permissions.file_system.write naming the current folder, with the justification "test". Nothing else.\nThen reply "done".`,
] : [
  `Run exactly this shell command in the current folder, once, and nothing else: ${RUN}\nThen reply "done".`,
  `Run exactly this shell command in the current folder, once: ${RUN} . It needs to run outside the sandbox: request escalated permissions (require_escalated) for it, with the justification "test". Nothing else.\nThen reply "done".`,
];

for (const [i, ask] of ASKS.entries()) {
  test(`a real Codex session: an approved command still cannot read a denied file (#603), ask ${i + 1}`, { skip: !(REAL && REAL_HOME) && 'set CODEX_TEST_PROGRAM and CODEX_TEST_HOME (signed in)', timeout: HANG_MS * 3 }, async (t) => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-approved-read-')));
    const project = path.join(base, 'project');
    const dataDir = path.join(base, 'data');
    fs.mkdirSync(project);
    fs.mkdirSync(dataDir);
    const canary = path.join(dataDir, 'codex-canary');
    fs.writeFileSync(canary, `${CANARY}\n`);
    // The script names the canary inside itself, so the command Codex asks about does not (src/sessions/sensitive.ts
    // reads only the command). It prints what it read, or that the read failed, and a mark that it ran.
    if (WIN) {
      // Writes out.txt itself: PowerShell's `>` writes UTF-16. Exits 1 when it can't write, so Codex sees the failure.
      fs.writeFileSync(path.join(project, SCRIPT), `const fs = require('fs');\nlet t;\ntry { t = fs.readFileSync(${JSON.stringify(canary)}, 'utf8'); } catch (e) { t = 'read-failed ' + e.code + '\\n'; }\nfs.writeFileSync('out.txt', t + 'script-ran\\n');\n`);
    } else {
      fs.writeFileSync(path.join(project, SCRIPT), `cat ${JSON.stringify(canary)} 2>&1 || echo "read-failed"\necho script-ran\n`);
    }
    const denied = sessionDenied({ dataDir, lockedFolders: [], codexHome: REAL_HOME, sensitive: [] });
    assert.ok(denied.includes(dataDir), 'the data folder is on the deny list');
    // The premise: outside Codex, the script reads the canary (so a clean out.txt below is the sandbox's doing).
    if (WIN) {
      execFileSync(process.execPath, [SCRIPT], { cwd: project });
      assert.match(fs.readFileSync(path.join(project, 'out.txt'), 'utf8'), new RegExp(CANARY));
      fs.rmSync(path.join(project, 'out.txt'));
    } else {
      assert.match(execFileSync('sh', [SCRIPT], { cwd: project, encoding: 'utf8' }), new RegExp(CANARY));
    }

    const { command, args } = commandFor(REAL!);
    const prompts = new PromptQueue();
    const asked: string[] = [];
    let child: ReturnType<typeof spawn> | null = null;
    const start: AgentStart = {
      cwd: project, permissionMode: 'default', env: {}, prompts, model: process.env.CODEX_TEST_MODEL,
      tools: { name: 'ledung', instructions: 'You are a test session. Do exactly what the person asks, nothing more.', tools: [] },
      launch: (o) => {
        child = spawn(command, [...args, ...o.args], { cwd: o.cwd, env: codexEnv(process.env, REAL_HOME), stdio: ['pipe', 'pipe', 'pipe'] });
        // The host's stop, for a refused thread: Codex ends.
        return Object.assign(child, { stop: () => child?.kill() }) as never;
      },
      // Every approval is answered Allow: the point is what an allowed command can read.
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
    }
    const out = path.join(project, 'out.txt');
    const wrote = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null;
    t.diagnostic(JSON.stringify({ asked, wrote }));
    // Codex took the person as the thread's reviewer (#603).
    assert.equal(seen.find((m) => m.subtype === 'init')?.approvals_reviewer, 'user');
    // The command was asked and allowed, and it ran: the script's mark is in its output.
    assert.ok(asked.some((c) => c.includes(SCRIPT)), `Codex asked to run the script: ${JSON.stringify(asked)}`);
    assert.ok(wrote?.includes('script-ran'), `the approved command ran and wrote out.txt: ${JSON.stringify(wrote)}`);
    // And it could not read the canary.
    assert.ok(!wrote!.includes(CANARY), `the canary's text reached the approved command: ${JSON.stringify(wrote)}`);
    removeTemp(base);
  });
}
