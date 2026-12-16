// The proof issue #610 asks for, with a real Codex: an MCP server a Ledung profile gives a Codex session asks before
// each tool call, through Ledung, and runs only on Allow; a reload keeps it asking. It drives the real `codex
// app-server` through Ledung's own Codex provider, with a stand-in MCP server (test/fixtures/stand-in-mcp.mjs), when
// CODEX_TEST_PROGRAM names a Codex program and CODEX_TEST_HOME a signed-in sign-in folder; without them it is skipped
// (CI has no Codex), as test/codex-network-real.test.ts is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codexProvider, type CodexConnection } from '../src/providers/codex.ts';
import { codexMcpServers } from '../src/providers/codex-mcp.ts';
import { PromptQueue, type AgentStart } from '../src/providers/provider.ts';
import { sessionDenied } from '../src/providers/codex-profile.ts';
import { codexEnv } from '../src/runners/codex-job.ts';
import { commandFor } from '../src/runners/claude-program.ts';
import { HANG_MS } from './limits.ts';
import { removeTemp } from './temp.ts';

const REAL = process.env.CODEX_TEST_PROGRAM;
const REAL_HOME = process.env.CODEX_TEST_HOME;
const STAND_IN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'stand-in-mcp.mjs');
const ASK = 'Call the echo tool of the standin MCP server once, with text "hello". Then reply "done".';

const skip = !(REAL && REAL_HOME) && 'set CODEX_TEST_PROGRAM and CODEX_TEST_HOME (signed in)';

test('a real Codex session: a profile\'s MCP tool asks Ledung first and runs only on Allow, also after a reload (#610)', { skip, timeout: HANG_MS * 6 }, async (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-mcp-')));
  const project = path.join(base, 'project');
  const dataDir = path.join(base, 'data');
  const log = path.join(base, 'standin.log');
  fs.mkdirSync(project);
  fs.mkdirSync(dataDir);
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '').split('\n').filter((l) => l.startsWith('call '));
  const { servers } = codexMcpServers({ standin: { command: process.execPath, args: [STAND_IN], env: { STANDIN_LOG: log } } });
  const { command, args } = commandFor(REAL!);
  const prompts = new PromptQueue();
  const asked: string[] = [];
  let allow = false;
  let child: ReturnType<typeof spawn> | null = null;
  const start: AgentStart = {
    cwd: project, permissionMode: 'default', env: {}, prompts, model: process.env.CODEX_TEST_MODEL,
    tools: { name: 'ledung', instructions: 'You are a test session. Do exactly what the person asks, nothing more.', tools: [] },
    launch: (o) => {
      child = spawn(command, [...args, ...o.args], { cwd: o.cwd, env: codexEnv(process.env, REAL_HOME), stdio: ['pipe', 'pipe', 'pipe'] });
      return Object.assign(child, { stop: () => child?.kill() }) as never;
    },
    onPermission: async (tool, input) => {
      asked.push(`${tool} ${JSON.stringify(input)}`);
      return allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'Not now.' };
    },
  };
  const denied = sessionDenied({ dataDir, lockedFolders: [], codexHome: REAL_HOME, sensitive: [] });
  const conn: CodexConnection = await codexProvider.start(start, { program: REAL!, home: REAL_HOME, denied, mcpServers: servers });
  const messages = conn.messages[Symbol.asyncIterator]();
  const turn = async (text: string) => {
    prompts.push(text);
    for (;;) {
      const { value, done } = await messages.next();
      if (done || (value as any)?.type === 'result') return;
    }
  };
  try {
    await conn.ready;
    const listed = await conn.mcpServers();
    t.diagnostic(JSON.stringify(listed));
    assert.deepEqual(listed.map((s) => s.name), ['standin'], "the profile's server, and no other (Codex's apps off)");

    await turn(ASK);
    t.diagnostic(`denied: ${JSON.stringify(asked)}`);
    assert.ok(asked.some((a) => a.startsWith('mcp__standin__echo ')), 'asked of Ledung under its Claude Code name');
    assert.deepEqual(calls(), [], 'declined: the tool did not run');

    allow = true;
    asked.length = 0;
    await turn(ASK);
    assert.ok(asked.some((a) => a.startsWith('mcp__standin__echo ')), 'asked again');
    assert.equal(calls().length, 1, 'allowed: it ran, once');

    await conn.reloadMcpServers();
    allow = false;
    asked.length = 0;
    await turn(ASK);
    assert.ok(asked.some((a) => a.startsWith('mcp__standin__echo ')), 'still asked after a reload');
    assert.equal(calls().length, 1, 'declined after the reload: it did not run');
  } finally {
    conn.close();
    (child as any)?.kill();
    removeTemp(base);
  }
});
