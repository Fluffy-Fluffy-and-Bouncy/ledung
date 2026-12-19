// Loopback for issue #751: a throwaway Ledung on its own port (4396 unless LEDUNG_PORT says otherwise), config and data
// in `.test/lb751`, Codex switched on with a test sign-in, and one project whose flow has a Codex build block and a
// Claude Code review block (Haiku). Its manager (Haiku) starts a run and reports each block's word; the check is that
// Build's session runs on Codex, Review's on Claude Code, and the run ends with "Approved". Codex comes from the
// environment, never from this file: CODEX_PROGRAM (a full path to codex) and CODEX_HOME (a throwaway sign-in folder;
// its auth.json is never read here). Everything it started is stopped by its own process handle, and the session hosts
// by their command line, which holds this run's data folder; nothing else.
//   CODEX_PROGRAM=… CODEX_HOME=… node test/loopback/flow-agents.ts
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { check, failed, until } from './linked-pair.ts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const port = Number(process.env.LEDUNG_PORT ?? 4396);
const work = path.join(repo, '.test', 'lb751');
const data = path.join(work, 'data');
const project = path.join(work, 'project');
const origin = `http://127.0.0.1:${port}`;
const program = process.env.CODEX_PROGRAM;
const home = process.env.CODEX_HOME;
if (!program || !home) throw new Error('Give CODEX_PROGRAM and CODEX_HOME: the Codex program and a throwaway sign-in folder.');

fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });
const folder = path.join(project, '.ledung', 'workflow');
fs.mkdirSync(path.join(folder, 'briefs'), { recursive: true });
// The block sessions only answer: no tools, so no command of Codex's waits on a person.
fs.writeFileSync(path.join(folder, 'briefs', 'build.md'), 'Do not use any tools and do not run any commands. Reply with exactly one line: PR opened\n');
fs.writeFileSync(path.join(folder, 'briefs', 'review.md'), 'Do not use any tools and do not run any commands. Reply with exactly one line: Approved\n');
fs.writeFileSync(path.join(folder, 'flow.json'), JSON.stringify({
  version: 1, title: 'Agent mix',
  blocks: [
    { id: 'build', kind: 'work', title: 'Build', runs: 'new-session', agent: 'codex', brief: 'briefs/build.md', outcomes: [{ word: 'PR opened', to: 'review' }] },
    { id: 'review', kind: 'check', title: 'Review', runs: 'new-session', agent: 'claude', model: 'haiku', brief: 'briefs/review.md', outcomes: [{ word: 'Approved', end: true }] },
  ],
}, null, 2));
fs.writeFileSync(path.join(work, 'config.json'), JSON.stringify({
  userName: 'Tester', port, browseRoots: [work],
  codex: { enabled: true, program, home },
  projects: [{ name: 'lb', runner: 'local', path: project, model: 'haiku', managerModel: 'haiku' }],
}, null, 2));

let out = '';
const ledung: ChildProcess = spawn(process.execPath, ['src/main.ts', '--no-open'], {
  cwd: repo, env: { ...process.env, LEDUNG_CONFIG: path.join(work, 'config.json'), LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
});
ledung.stdout!.on('data', (d) => { out += String(d); });
ledung.stderr!.on('data', (d) => { out += String(d); });

let pageKey = '';
const token = () => fs.readFileSync(path.join(data, 'auth-token'), 'utf8').trim();
async function api(method: string, route: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`${origin}/api/${route}`, {
    method, headers: { Cookie: `ledung_auth=${token()}`, Origin: origin, 'Content-Type': 'application/json', 'X-Ledung-Page': pageKey },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
type S = { id: string; role: string; status: string; title: string; project: string; provider?: string; runBlock?: { block: string } | null };
type Run = { id: string; state: string; ending: string | null; at: string | null; history: { block: string; word: string }[] };
const sessions = async () => ((await api('GET', 'state')) as { sessions: S[] }).sessions.filter((s) => s.project === 'lb');
const runs = async () => (await api('GET', 'projects/lb/runs')) as Run[] | { runs: Run[] };
const runList = async () => { const r = await runs(); return Array.isArray(r) ? r : r.runs; };

let ws: WebSocket | null = null;
try {
  await until(() => fs.existsSync(path.join(data, 'auth-token')) && out.includes(String(port)), 'Ledung to listen', 60_000);
  ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Cookie: `ledung_auth=${token()}`, Origin: origin } });
  ws.on('message', (d) => { const e = JSON.parse(String(d)); if (e.pageKey) pageKey = e.pageKey; });
  await until(() => pageKey, 'the page key', 10_000);

  // The flow as the workflow page reads it: no problem with a Codex block and a Claude block, both on here.
  const view = (await api('GET', 'projects/lb/flow')) as { problems: { at: string; message: string; hint?: boolean }[] };
  const faults = view.problems.filter((p) => !p.hint);
  check(faults.length === 0, 'the flow check finds nothing wrong with a Codex build block and a Claude Code review block', JSON.stringify(faults));

  await api('POST', 'projects/lb/manager', { text: 'Call flow_start once with the title "Agent mix". Each time Ledung tells you a block\'s session has finished its turn, read the last line of its reply and call flow_step for that run with exactly that line as the outcome. Use no other tools. When the run has ended, reply with the single word DONE.' });
  const ended = await until(async () => (await runList()).find((r) => r.state === 'ended') ?? null, 'the run to end', 600_000);
  check(ended.ending === 'Approved', 'the run ends with "Approved", both blocks having reached their outcomes', JSON.stringify(ended.history));
  const all = await sessions();
  const build = all.find((s) => s.title.startsWith('Build:'));
  const review = all.find((s) => s.title.startsWith('Review:'));
  check(build?.provider === 'codex', "Build's session runs on Codex", JSON.stringify(build));
  check(review?.provider === 'claude', "Review's session runs on Claude Code", JSON.stringify(review));
  const log = path.join(data, 'exercised.log');
  check(fs.existsSync(log) && fs.readFileSync(log, 'utf8').includes('EXERCISED #751'), 'EXERCISED #751 is logged', fs.existsSync(log) ? fs.readFileSync(log, 'utf8').slice(-400) : 'no exercised.log');
} catch (e) {
  check(false, 'the loopback ran to its end', (e as Error).message);
  const state = await api('GET', 'state').catch(() => null) as { permissions?: unknown[] } | null;
  console.log('pending permissions:', JSON.stringify(state?.permissions ?? []).slice(0, 1500));
  console.log('runs:', JSON.stringify(await runList().catch(() => [])).slice(0, 2000));
} finally {
  const state = await api('GET', 'state').catch(() => null) as { sessions: S[] } | null;
  for (const s of state?.sessions ?? []) if (s.status !== 'ended') await api('POST', `sessions/${s.id}/stop`).catch(() => undefined);
  ws?.close();
  ledung.kill();
  await new Promise((r) => setTimeout(r, 2000));
  const ps = execFileSync('ps', ['-axo', 'pid=,command=']).toString().split('\n').filter((l) => l.includes(data));
  for (const line of ps) {
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (pid && pid !== process.pid) try { process.kill(pid); } catch { /* gone */ }
  }
  console.log(`${failed() ? 'FAILED' : 'ALL PASS'} (${failed()} failure(s)); hosts stopped: ${ps.length}`);
  process.exit(failed() ? 1 : 0);
}
