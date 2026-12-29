// Loopback for issue #902: a throwaway Ledung (port 4398 unless LEDUNG_PORT says otherwise; config and data in `.test/lb902`)
// whose Haiku manager starts a Haiku worker. The worker really calls EnterWorktree and later ExitWorktree, so Claude Code's
// own wording of the answer is what Ledung reads. GitHub is a stand-in: `gh` is a script of this run, first on Ledung's PATH,
// and the pushes go to a bare repository here. Everything it started is stopped by its own process handle, and the
// session hosts by their command line, which holds this run's data folder; nothing else.
//   node test/loopback/worktree-pr.ts
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { check, failed, until } from './linked-pair.ts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const port = Number(process.env.LEDUNG_PORT ?? 4398);
const work = path.join(repo, '.test', 'lb902');
const [data, project, bin, bare] = ['data', 'project', 'bin', 'origin.git'].map((d) => path.join(work, d)) as [string, string, string, string];
const origin = `http://127.0.0.1:${port}`;

fs.rmSync(work, { recursive: true, force: true });
for (const d of [data, project, bin]) fs.mkdirSync(d, { recursive: true });
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
git(work, 'init', '-q', '--bare', '-b', 'main', bare);
git(project, 'init', '-q', '-b', 'main');
git(project, 'commit', '-q', '--allow-empty', '-m', 'first');
// A GitHub address, as the poll needs, that git itself takes to the bare repository.
git(project, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
git(project, 'config', `url.${bare}.insteadOf`, 'https://github.com/acme/app.git');
git(project, 'push', '-q', '-u', 'origin', 'main');
git(project, 'remote', 'set-head', 'origin', 'main');

/** What the stand-in `gh` answers with: one pull request, on the worktree's branch. */
const checksAre = (state: string) => fs.writeFileSync(path.join(work, 'checks'), state);
checksAre('PENDING');
fs.writeFileSync(path.join(bin, 'gh.mjs'), `
import fs from 'node:fs';
const reset = Date.parse('2099-01-01T00:00:00Z');
if (process.argv.includes('rate_limit')) console.log(JSON.stringify({ resources: { graphql: { remaining: 4500, limit: 5000, reset: reset / 1000 } } }));
else {
  const { query } = JSON.parse(fs.readFileSync(0, 'utf8'));
  const state = fs.readFileSync(${JSON.stringify(path.join(work, 'checks'))}, 'utf8');
  const pr = { number: 7, title: 'PR 7', state: 'OPEN', isDraft: false, url: 'https://github.com/acme/app/pull/7', headRepositoryOwner: { login: 'acme' }, commits: { nodes: [{ commit: { oid: 'c1', statusCheckRollup: { state, contexts: { nodes: [] } } } }] } };
  const repository = {};
  for (const [, alias, ref] of query.matchAll(/\\b(r\\d+):ref\\(qualifiedName:"refs\\/heads\\/([^"]+)"\\)/g)) repository[alias] = { associatedPullRequests: { nodes: ref === 'worktree-moved' ? [pr] : [] } };
  console.log(JSON.stringify({ data: { rateLimit: { remaining: 4000, limit: 5000, resetAt: new Date(reset).toISOString() }, repository } }));
}
`);
fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nexec '${process.execPath}' '${path.join(bin, 'gh.mjs')}' "$@"\n`, { mode: 0o755 });

fs.writeFileSync(path.join(work, 'config.json'), JSON.stringify({
  userName: 'Tester', port, browseRoots: [work],
  projects: [{ name: 'lb', runner: 'local', path: project, model: 'haiku', managerModel: 'haiku', permissionMode: 'acceptEdits' }],
}, null, 2));

let out = '';
const ledung: ChildProcess = spawn(process.execPath, ['src/main.ts', '--no-open'], {
  cwd: repo, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, LEDUNG_CONFIG: path.join(work, 'config.json'), LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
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
type S = { id: string; role: string; project: string; parentId: string | null; status: string; branch: string | null; pr: { number: number; checks: string } | null };
const sessions = async () => ((await api('GET', 'state')) as { sessions: S[] }).sessions;
/** What was put in a session's inbox about checks, delivered or not, from this run's own database. */
const told = (id: string) => {
  const db = new DatabaseSync(path.join(data, fs.readdirSync(data).find((f) => f.endsWith('.db'))!), { readOnly: true });
  try {
    return (db.prepare("SELECT text FROM inbox WHERE session_id = ? AND text LIKE '%: checks %'").all(id) as { text: string }[]).map((r) => r.text);
  } finally {
    db.close();
  }
};

let ws: WebSocket | null = null;
try {
  await until(() => fs.existsSync(path.join(data, 'auth-token')) && out.includes(String(port)), 'Ledung to listen', 60_000);
  ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Cookie: `ledung_auth=${token()}`, Origin: origin } });
  ws.on('message', (d) => { const e = JSON.parse(String(d)); if (e.pageKey) pageKey = e.pageKey; });
  await until(() => pageKey, 'the page key', 10_000);

  await api('POST', 'projects/lb/manager', { text: 'Use start_session once, in this project, with the task "Call the EnterWorktree tool with name moved (load it with ToolSearch first if you need to). Then reply with the single word IN and stop." Then reply with the single word STARTED. To every later message reply with the single word OK and use no tools.' });
  const m = await until(async () => (await sessions()).find((s) => s.role === 'manager' && s.project === 'lb'), 'the manager', 30_000);
  const worker = async () => (await sessions()).find((s) => s.parentId === m.id);
  const w = await until(worker, 'its worker', 120_000);
  const say = (text: string) => api('POST', `sessions/${w.id}/messages`, { text });

  await until(async () => (await worker())?.branch === 'worktree-moved', "the worktree's branch on the worker", 120_000);
  check(true, "a worker that called EnterWorktree shows the worktree's branch");
  git(path.join(project, '.claude', 'worktrees', 'moved'), 'push', '-q', '-u', 'origin', 'worktree-moved');
  await say('Reply with the single word PUSHED and use no tools.');
  const seen = await until(async () => { const s = await worker(); return s?.pr ? s : null; }, 'its pull request', 60_000);
  check(seen.pr!.number === 7 && seen.pr!.checks === 'running', 'and its pull request, with its checks running', JSON.stringify(seen.pr));
  check(told(m.id).length === 0 && told(w.id).length === 0, 'nobody is told while the checks run');

  checksAre('SUCCESS');
  await say('Reply with the single word WAITING and use no tools.');
  await until(() => told(m.id).length > 0, 'the message to the manager', 60_000);
  check(told(m.id).length === 1 && /^Ledung: PR #7: checks passed\. /.test(told(m.id)[0]!), 'its manager is told once that the checks passed', JSON.stringify(told(m.id)));
  check(told(w.id).length === 1, 'and the waiting worker', JSON.stringify(told(w.id)));

  await until(async () => (await worker())?.status === 'idle', 'the worker to be idle', 60_000);
  await say('Call the ExitWorktree tool with action keep (load it with ToolSearch first if you need to). Then reply with the single word OUT.');
  await until(async () => { const s = await worker(); return s?.branch === 'main' && !s.pr; }, 'main again, with no pull request', 120_000);
  check(true, 'after ExitWorktree it is on main again, with no pull request');
  check(told(m.id).length === 1, 'and its manager was told nothing more');
} catch (e) {
  check(false, 'the run', (e as Error).message);
  console.log(JSON.stringify(await sessions().catch(() => null))?.slice(0, 3000));
  console.log(out.split('\n').slice(-30).join('\n'));
} finally {
  for (const s of await sessions().catch(() => [])) if (s.status !== 'ended') await api('POST', `sessions/${s.id}/stop`).catch(() => undefined);
  ws?.close();
  ledung.kill();
  await new Promise((r) => setTimeout(r, 2000));
  // Its session hosts, found by this run's data folder in their command line.
  const ps = execFileSync('ps', ['-axo', 'pid=,command=']).toString().split('\n').filter((l) => l.includes(data));
  for (const line of ps) {
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (pid && pid !== process.pid) try { process.kill(pid); } catch { /* gone */ }
  }
  console.log(`${failed() ? 'FAILED' : 'ALL PASS'} (${failed()} failure(s)); hosts stopped: ${ps.length}`);
  process.exit(failed() ? 1 : 0);
}
