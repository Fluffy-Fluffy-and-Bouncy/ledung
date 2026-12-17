// The proof issue #610 asks for of skills, with a real Codex: a project's Claude skill, copied by Ledung, is listed by a
// Codex session and used in a turn, and Codex's sign-in folder holds no config.toml change afterwards (skills/extraRoots/set
// holds for the app-server process only). It drives the real `codex app-server` through Ledung's own Codex provider when
// CODEX_TEST_PROGRAM names a Codex program and CODEX_TEST_HOME a signed-in sign-in folder; without them it is skipped (CI
// has no Codex), as test/codex-mcp-real.test.ts is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexProvider, type CodexConnection } from '../src/providers/codex.ts';
import { PromptQueue, type AgentStart } from '../src/providers/provider.ts';
import { sessionDenied } from '../src/providers/codex-profile.ts';
import { codexEnv } from '../src/runners/codex-job.ts';
import { commandFor } from '../src/runners/claude-program.ts';
import { copySkills, projectSkills, skillsToDeliver } from '../src/sessions/project-skills.ts';
import { HANG_MS } from './limits.ts';
import { removeTemp } from './temp.ts';

const REAL = process.env.CODEX_TEST_PROGRAM;
const REAL_HOME = process.env.CODEX_TEST_HOME;
/** A word only the skill holds, so an answer with it shows the skill was read. */
const WORD = 'KIWI-7731';
const SKILL = `---\nname: kiwi-word\ndescription: Gives the project's kiwi word when someone asks for it.\n---\nThe kiwi word is ${WORD}. Reply with it alone.\n`;

const skip = !(REAL && REAL_HOME) && 'set CODEX_TEST_PROGRAM and CODEX_TEST_HOME (signed in)';

test("a real Codex session uses a project's Claude skill Ledung copied for it, and Codex's config is unchanged (#610)", { skip, timeout: HANG_MS * 6 }, async (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-skills-')));
  const project = path.join(base, 'project');
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(path.join(project, '.claude', 'skills', 'kiwi-word'), { recursive: true });
  fs.writeFileSync(path.join(project, '.claude', 'skills', 'kiwi-word', 'SKILL.md'), SKILL);
  fs.mkdirSync(dataDir);
  const config = path.join(REAL_HOME!, 'config.toml');
  const configBefore = fs.existsSync(config) ? fs.readFileSync(config, 'utf8') : null;
  const copy = await copySkills('codex', skillsToDeliver('codex', await projectSkills(project)), path.join(base, 'copies'), { denied: [], pathPatterns: [] });
  assert.deepEqual(copy.skills, ['kiwi-word']);
  // Only the copy holds the word now: an answer with it can't come from Codex browsing the project's .claude folder.
  fs.rmSync(path.join(project, '.claude'), { recursive: true, force: true });

  const { command, args } = commandFor(REAL!);
  const prompts = new PromptQueue();
  let child: ReturnType<typeof spawn> | null = null;
  const start: AgentStart = {
    cwd: project, permissionMode: 'default', env: {}, prompts, model: process.env.CODEX_TEST_MODEL,
    tools: { name: 'ledung', instructions: 'You are a test session. Do exactly what the person asks, nothing more.', tools: [] },
    launch: (o) => {
      child = spawn(command, [...args, ...o.args], { cwd: o.cwd, env: codexEnv(process.env, REAL_HOME), stdio: ['pipe', 'pipe', 'pipe'] });
      return Object.assign(child, { stop: () => child?.kill() }) as never;
    },
    onPermission: async () => ({ behavior: 'deny', message: 'Nothing needs approval in this test.' }),
  };
  const denied = sessionDenied({ dataDir, lockedFolders: [], codexHome: REAL_HOME, sensitive: [] });
  let refused: string | null = null;
  const conn: CodexConnection = await codexProvider.start(start, { program: REAL!, home: REAL_HOME, denied, skillRoots: [copy.folder!], skillsRefused: (why) => { refused = why; } });
  const messages = conn.messages[Symbol.asyncIterator]();
  const said: string[] = [];
  const turn = async (text: string) => {
    prompts.push(text);
    for (;;) {
      const { value, done } = await messages.next();
      if (done || (value as any)?.type === 'result') return;
      for (const c of (value as any)?.message?.content ?? []) if (c?.type === 'text') said.push(c.text);
    }
  };
  try {
    await conn.ready;
    assert.equal(refused, null, 'Codex took the extra skill folder');
    await turn('Use your kiwi-word skill and reply with the word it gives, nothing else.');
    t.diagnostic(said.join(' | '));
    assert.ok(said.some((s) => s.includes(WORD)), 'the skill was read and used: only it holds the word');
  } finally {
    conn.close();
    (child as any)?.kill();
  }
  const configAfter = fs.existsSync(config) ? fs.readFileSync(config, 'utf8') : null;
  assert.equal(configAfter, configBefore, "Codex's config.toml is as it was");
  removeTemp(base);
});
