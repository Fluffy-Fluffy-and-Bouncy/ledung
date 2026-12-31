// Loopback for issue #929: how long a Ledung with several live sessions, each with a long history, goes without
// answering over some rounds of the pull request poll (one every 3 minutes). Not in CI: about 11 minutes, a database of
// most of a GB, and a one-word Haiku turn per session.
//
//   node test/loopback/live-stalls.ts [folder]
//
// `folder`: a checkout to start Ledung from instead of this one, for the figures before a change. Port 4397 unless
// LEDUNG_PORT says otherwise; config and data in .test/live-stalls/. `gh` is a script of this run, first on Ledung's
// PATH; it notes when it is asked, which is how a round is seen. The smallest thing Ledung answers (GET /running) is asked
// over and over from this process; every answer over 200 ms is listed. Exit code 1 when there is one. What it started is
// stopped by its own handle, and the session hosts by this run's data folder in their command line.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { check, failed, Page, repo, until } from './linked-pair.ts';
import { removeTemp } from '../temp.ts';

const PORT = Number(process.env.LEDUNG_PORT ?? 4397);
const LIMIT_MS = 200;
const SESSIONS = Number(process.env.SESSIONS ?? 8);
const MESSAGES = Number(process.env.MESSAGES ?? 30_000);
const ROUNDS = Number(process.env.ROUNDS ?? 3);
const from = path.resolve(process.argv[2] ?? repo);
const work = path.join(repo, '.test', 'live-stalls');
const [data, project, bin, asked] = ['data', 'project', 'bin', 'asked'].map((d) => path.join(work, d)) as [string, string, string, string];

removeTemp(work);
for (const d of [data, project, bin]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(asked, '');
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: project, stdio: ['ignore', 'ignore', 'pipe'] });
git('init', '-q', '-b', 'work');
git('commit', '-q', '--allow-empty', '-m', 'first');
git('remote', 'add', 'origin', 'https://github.com/acme/app.git');
// The branch is pushed as far as git here knows, so each round asks `gh`.
git('update-ref', 'refs/remotes/origin/work', 'HEAD');
fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
case "$*" in
  *rate_limit*) date +%s >> '${asked}'; echo '{"resources":{"graphql":{"remaining":4500,"limit":5000,"reset":4070908800}}}' ;;
  *) echo '{"data":{"rateLimit":{"remaining":4000,"limit":5000,"resetAt":"2099-01-01T00:00:00Z"},"repository":{}}}' ;;
esac
`, { mode: 0o755 });
fs.writeFileSync(path.join(work, 'config.json'), JSON.stringify({
  userName: 'Tester', port: PORT, remoteControl: false, browseRoots: [work],
  projects: [{ name: 'lb', runner: 'local', path: project, model: 'haiku', permissionMode: 'default' }],
}, null, 2));

const words = 'the server answers while a session reads its files and writes what it found into the change under review '.repeat(200);
const text = (n: number) => words.slice(0, n);
/** Long histories for sessions that are live already, written from here as if they had said it all. */
function fill(ids: string[]): void {
  const db = new DatabaseSync(path.join(data, 'ledung.db'));
  db.exec('PRAGMA busy_timeout = 10000');
  const add = db.prepare(`INSERT INTO messages (session_id, at, kind, data) VALUES (?, ?, 'sdk', ?)`);
  const line = [
    (m: number) => ({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: text(600) }] }, m }),
    (m: number) => ({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: `t${m}`, name: 'Edit', input: { file_path: 'a.ts', old_string: text(1500), new_string: text(2500) } }] } }),
    (m: number) => ({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: `t${m - 1}`, content: text(4000) }] } }),
  ];
  const now = Date.now();
  // Sessions take turns, as they do in a real history, so one session's rows are spread over the file.
  for (let m = 0; m < MESSAGES; m += 500) {
    db.exec('BEGIN');
    for (let i = m; i < Math.min(m + 500, MESSAGES); i++) for (const id of ids) add.run(id, now, JSON.stringify(line[i % 3]!(i)));
    db.exec('COMMIT');
  }
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
}

const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
const ask = () => new Promise<number>((resolve, reject) => {
  const at = performance.now();
  http.get({ port: PORT, host: '127.0.0.1', path: `/running?nonce=${'0'.repeat(32)}`, agent }, (res) => {
    res.resume();
    res.on('end', () => resolve(performance.now() - at));
  }).on('error', reject);
});
const clock = (ms = Date.now()) => new Date(ms).toTimeString().slice(0, 8);
const rounds = () => fs.readFileSync(asked, 'utf8').split('\n').filter(Boolean).length;

let output = '';
const child = spawn(process.execPath, [path.join(from, 'src', 'main.ts'), '--no-open'], {
  cwd: from, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, LEDUNG_CONFIG: path.join(work, 'config.json'), LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout!.on('data', (d) => { output += d; });
child.stderr!.on('data', (d) => { output += d; });
const page = new Page(PORT, data);
const sessions = async () => (await page.api('GET', 'state')).json.sessions as { id: string; status: string }[];
try {
  await until(() => ask().then(() => true, () => false), 'Ledung to answer', 60_000);
  await page.open();
  for (let i = 0; i < SESSIONS; i++) {
    const r = await page.api('POST', 'sessions', { project: 'lb', title: `long ${i}`, text: 'Reply with the single word OK and use no tools.' });
    if (r.status !== 200) throw new Error(`POST sessions: ${r.status} ${JSON.stringify(r.json)}`);
  }
  await until(async () => (await sessions()).filter((s) => s.status === 'idle').length === SESSIONS, 'the sessions to be idle', 180_000);
  await new Promise((r) => setTimeout(r, 5000));
  fill((await sessions()).map((s) => s.id));
  console.log(`${SESSIONS} live sessions of ${MESSAGES} messages, ${Math.round(fs.statSync(path.join(data, 'ledung.db')).size / 1e6)} MB; Ledung from ${path.relative(repo, from) || 'here'}`);

  const start = Date.now();
  const before = rounds();
  let seen = before;
  let longest = 0;
  let since = 0;
  const each: number[] = [];
  while (each.length < ROUNDS && Date.now() - start < (ROUNDS + 1) * 200_000) {
    const ms = await ask();
    longest = Math.max(longest, ms);
    since = Math.max(since, ms);
    if (ms > LIMIT_MS) console.log(`      ${clock(Date.now() - ms)}  no answer for ${Math.round(ms)} ms`);
    // A round has asked `gh`: what it does before that is over, and a moment later the rest is too.
    if (rounds() > seen) {
      seen = rounds();
      for (const until = Date.now() + 2000; Date.now() < until;) since = Math.max(since, await ask());
      longest = Math.max(longest, since);
      each.push(since);
      console.log(`      ${clock()}  round ${each.length}: longest without an answer since the last one ${Math.round(since)} ms`);
      since = 0;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  check(each.length === ROUNDS, `${ROUNDS} rounds of the poll were seen`, `${each.length}`);
  check(longest <= LIMIT_MS, `never over ${LIMIT_MS} ms without an answer`, `longest ${Math.round(longest)} ms`);
} catch (e) {
  check(false, 'the measurement ran', `${(e as Error).stack}\n${output.slice(-2000)}`);
} finally {
  for (const s of await sessions().catch(() => [])) if (s.status !== 'ended') await page.api('POST', `sessions/${s.id}/stop`).catch(() => undefined);
  page.ws?.close();
  const gone = new Promise((r) => child.once('exit', r));
  child.kill('SIGTERM');
  await gone;
  agent.destroy();
  for (const line of execFileSync('ps', ['-axo', 'pid=,command=']).toString().split('\n').filter((l) => l.includes(data))) {
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (pid && pid !== process.pid) try { process.kill(pid); } catch { /* gone */ }
  }
}
process.exit(failed() ? 1 : 0);
