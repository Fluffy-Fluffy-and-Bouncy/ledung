// Issue #754 with a real Codex: what a `[projects.<folder>] trust_level = "trusted"` line in Codex's config.toml (which
// Codex's interactive run saves) brings into an app-server, and that Ledung's flag (untrustArgs) keeps it out. Skipped
// unless CODEX_TEST_PROGRAM names a tested Codex program (src/providers/codex-versions.ts); it needs no sign-in, since
// it reads only the hooks list, the config and a new thread's model, so its sign-in folder is a throwaway one.
// The project has its own .codex/config.toml (a model and an MCP server) and .codex/hooks.json (a PreToolUse hook).
// Trusted: the thread's model is the project's, the MCP server is in the config and the hook is listed enabled.
// With the flag: none of the three.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { untrustArgs } from '../src/providers/codex-profile.ts';
import { codexEnv } from '../src/runners/codex-job.ts';
import { commandFor } from '../src/runners/claude-program.ts';
import { HANG_MS } from './limits.ts';
import { removeTemp } from './temp.ts';

const REAL = process.env.CODEX_TEST_PROGRAM;
const skip = !REAL && 'set CODEX_TEST_PROGRAM';
const PROBE_MODEL = 'ledung-probe-project-model';
const temps: string[] = [];
after(() => temps.forEach(removeTemp));

/** What a real app-server started with `flags` shows for `project`: its hooks there, its config there, a new thread's model. */
async function seen(home: string, project: string, flags: string[]): Promise<{ hooks: string[]; mcp: string[]; model: string | null; threadModel: string | null }> {
  const { command, args } = commandFor(REAL!);
  const env = codexEnv(process.env, home);
  const p = spawn(command, [...args, 'app-server', ...flags], { cwd: project, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map<number, (m: { result?: any; error?: unknown }) => void>();
  readline.createInterface({ input: p.stdout }).on('line', (l) => {
    let m: { id?: number; result?: unknown; error?: unknown };
    try { m = JSON.parse(l); } catch { return; }
    if (typeof m.id === 'number' && !('method' in m)) waiting.get(m.id)?.(m);
  });
  let next = 0;
  const ask = (method: string, params: unknown) => new Promise<any>((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => reject(new Error(`${method}: no answer`)), HANG_MS);
    waiting.set(id, (m) => { clearTimeout(timer); if (m.error) reject(new Error(`${method}: ${JSON.stringify(m.error)}`)); else resolve(m.result); });
    p.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
  });
  try {
    await ask('initialize', { clientInfo: { name: 'ledung-test', version: '0' } });
    p.stdin.write(`${JSON.stringify({ method: 'initialized' })}\n`);
    const hooks = await ask('hooks/list', { cwds: [project] });
    const config = await ask('config/read', { cwd: project, includeLayers: false });
    const thread = await ask('thread/start', { cwd: project, approvalPolicy: 'on-request' });
    return {
      hooks: (hooks?.data ?? []).flatMap((d: { hooks?: { source?: string; enabled?: boolean; command?: string }[] }) => (d.hooks ?? []).filter((h) => h.enabled).map((h) => `${h.source}:${h.command}`)),
      mcp: Object.keys(config?.config?.mcp_servers ?? {}),
      model: config?.config?.model ?? null,
      threadModel: thread?.model ?? null,
    };
  } finally {
    p.kill();
  }
}

test("#754: a trusted folder loads its project's own Codex config, MCP server and hook into a real app-server; Ledung's flag keeps all three out", { skip, timeout: HANG_MS }, async () => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-trust-')));
  temps.push(base);
  const home = path.join(base, 'codex-home');
  const project = path.join(base, 'project');
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(project, '.codex'), { recursive: true });
  // Its own repository, so the project is its own root for Codex.
  fs.mkdirSync(path.join(project, '.git'));
  fs.writeFileSync(path.join(project, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(project, '.codex', 'config.toml'), `model = "${PROBE_MODEL}"\n[mcp_servers.ledung_probe]\ncommand = "ledung-probe-mcp"\n`);
  fs.writeFileSync(path.join(project, '.codex', 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'echo ledung-probe-hook' }] }] } }));
  // The reporter's file's shape (#754), its trust line naming this project; no sandbox mode, so no Windows setup starts.
  fs.writeFileSync(path.join(home, 'config.toml'), `[tui]\nscreen_reader_detection_done = true\n\n[projects.'${project}']\ntrust_level = "trusted"\n`);

  // The positive branch: trusted, Codex loads the project's own setup.
  const trusted = await seen(home, project, []);
  assert.equal(trusted.threadModel, PROBE_MODEL, JSON.stringify(trusted));
  assert.equal(trusted.model, PROBE_MODEL);
  assert.ok(trusted.mcp.includes('ledung_probe'), JSON.stringify(trusted));
  assert.ok(trusted.hooks.includes('project:echo ledung-probe-hook'), JSON.stringify(trusted));

  // With Ledung's flag for that folder, none of it.
  const marked = await seen(home, project, untrustArgs([project]));
  assert.notEqual(marked.threadModel, PROBE_MODEL, JSON.stringify(marked));
  assert.ok(marked.threadModel, 'a thread was still opened');
  assert.notEqual(marked.model, PROBE_MODEL);
  assert.ok(!marked.mcp.includes('ledung_probe'), JSON.stringify(marked));
  assert.deepEqual(marked.hooks.filter((h) => h.startsWith('project:')), [], JSON.stringify(marked));
});
