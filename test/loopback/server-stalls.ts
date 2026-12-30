// Loopback for issue #922: how long a Ledung with a long history goes without answering. Not in CI (it writes a
// database of a GB or two and starts a Ledung on 4396).
//
//   node test/loopback/server-stalls.ts [--profile] [--keep]
//
// It fills a throwaway database (SESSIONS, MESSAGES a session, on average, and 3,500 questions; all invented), starts
// Ledung on it, and asks the smallest thing Ledung answers (GET /running) over and over from this process, each request
// when the last is answered. The slowest answer while something else is asked is how long Ledung was held. --profile
// also writes a CPU profile into .test/server-stalls/ when Ledung stops; --keep reuses the database of the last run.
// Exit code 1 when anything held it over 200 ms. Nothing signs in or reaches Anthropic: every session has ended.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { openDatabase } from '../../src/store/database.ts';
import { check, failed, Page, repo, until } from './linked-pair.ts';
import { removeTemp } from '../temp.ts';

const PORT = 4396;
const LIMIT_MS = 200;
const SESSIONS = Number(process.env.SESSIONS ?? 4000);
const MESSAGES = Number(process.env.MESSAGES ?? 130);
const QUESTIONS = 3500;
const work = path.join(repo, '.test', 'server-stalls');
const data = path.join(work, 'data');
const profile = process.argv.includes('--profile');
const DAY = 24 * 3600 * 1000;
const LONG = 's0';

const words = 'the server answers while a session reads its files and writes what it found into the change under review '.repeat(200);
const text = (n: number) => words.slice(0, n);

function fill(): void {
  const db = openDatabase(path.join(data, 'ledung.db'));
  const now = Date.now();
  const session = db.prepare(`INSERT INTO sessions (id, project, runner, title, status, created_at, ended_at, end_reason, archived_at, role, run_block, pr) VALUES (?, ?, 'local', ?, 'ended', ?, ?, ?, ?, ?, ?, ?)`);
  const message = db.prepare('INSERT INTO messages (session_id, at, kind, data) VALUES (?, ?, ?, ?)');
  const usage = db.prepare(`INSERT INTO usage (session_id, message_id, at, model, input, cache_write, cache_read, output, cost, project, role, trigger, machine, branch) VALUES (?, ?, ?, 'claude-haiku-4-5', 10, 900, 60000, 400, 0.02, ?, 'session', 'user', 'here', ?)`);
  const question = db.prepare(`INSERT INTO questions (session_id, asked_at, question, options, addressed_to, status, answer, answered_at, answered_by, details, earlier) VALUES (?, ?, ?, ?, 'user', 'answered', 'a', ?, 'user', ?, ?)`);
  db.exec('BEGIN');
  for (let s = 0; s < SESSIONS; s++) {
    const id = `s${s}`;
    const project = `Project ${s % 12}`;
    const at = now - 90 * DAY + Math.floor((s / SESSIONS) * 89 * DAY);
    session.run(id, project, `Build: something ${s}`, at, at + 3_600_000, text(200), at + 2 * 3_600_000, s % 50 ? 'session' : 'manager',
      JSON.stringify({ run: `run-${s}`, block: 'build', title: text(120) }), JSON.stringify({ number: s, title: text(80), url: `https://example.com/${s}`, state: 'merged' }));
    // The conversation opened below is a long one; the others vary around the average.
    const count = id === LONG ? 20_000 : Math.floor(MESSAGES * (0.2 + 1.6 * ((s * 7919) % 1000) / 1000));
    for (let m = 0; m < count; m++) {
      const t = at + m * 1000;
      const kind = m % 4;
      if (m === 0) message.run(id, t, 'user', JSON.stringify({ text: text(3000) }));
      else if (kind === 3) message.run(id, t, 'sdk', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: text(600) }] } }));
      else if (kind === 1) message.run(id, t, 'sdk', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${m}`, name: 'Edit', input: { file_path: 'a.ts', old_string: text(1500), new_string: text(2500) } }] } }));
      else message.run(id, t, 'sdk', JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${m - 1}`, content: text(4000) }] } }));
      usage.run(id, `m${m}`, t, project, `agent/branch-${s % 900}`);
    }
  }
  for (let q = 0; q < QUESTIONS; q++) {
    const at = now - 60 * DAY + Math.floor((q / QUESTIONS) * 59 * DAY);
    question.run(`s${q % SESSIONS}`, at, text(900), JSON.stringify(['a', 'b']), at + 60_000,
      JSON.stringify({ title: text(80), issue: text(2500), evidence: text(4000), options: ['a', 'b', 'c'].map((key) => ({ key, text: text(400), cost: text(100) })) }),
      JSON.stringify(Array.from({ length: 10 }, () => ({ who: 'session', text: text(1500) }))));
  }
  db.exec('COMMIT');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
}

const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
const ask = () => new Promise<number>((resolve, reject) => {
  const from = performance.now();
  http.get({ port: PORT, host: '127.0.0.1', path: `/running?nonce=${'0'.repeat(32)}`, agent }, (res) => {
    res.resume();
    res.on('end', () => resolve(performance.now() - from));
  }).on('error', reject);
});

/** The slowest answer while `during` runs, and for a moment after. */
async function slowest(during: () => Promise<unknown>): Promise<{ held: number; took: number }> {
  let held = 0;
  let going = true;
  const probe = (async () => {
    while (going) {
      held = Math.max(held, await ask());
      await new Promise((r) => setTimeout(r, 2));
    }
  })();
  await new Promise((r) => setTimeout(r, 50));
  const from = performance.now();
  await during();
  const took = performance.now() - from;
  await new Promise((r) => setTimeout(r, 100));
  going = false;
  await probe;
  return { held, took };
}

const db = path.join(data, 'ledung.db');
if (!process.argv.includes('--keep') || !fs.existsSync(db)) {
  removeTemp(work);
  fs.mkdirSync(data, { recursive: true });
  const from = performance.now();
  fill();
  console.log(`History: ${SESSIONS} sessions, ${Math.round(fs.statSync(db).size / 1e6)} MB, written in ${Math.round((performance.now() - from) / 1000)} s`);
}
const config = path.join(work, 'config.json');
fs.writeFileSync(config, JSON.stringify({ port: PORT, userName: 'Tester', remoteControl: false, projects: [] }, null, 2));
const child = spawn(process.execPath, [...(profile ? ['--cpu-prof', `--cpu-prof-dir=${work}`] : []), path.join(repo, 'src', 'main.ts'), '--no-open'], {
  cwd: work, env: { ...process.env, LEDUNG_CONFIG: config, LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
child.stdout!.on('data', (d) => { output += d; });
child.stderr!.on('data', (d) => { output += d; });
try {
  const page = new Page(PORT, data);
  await until(() => ask().then(() => true, () => false), 'Ledung to answer', 60_000);
  await page.open();
  // What Ledung does once at its start is over before anything is measured.
  await new Promise((r) => setTimeout(r, 5000));
  const get = async (route: string) => {
    const r = await page.api('GET', route);
    if (r.status !== 200) throw new Error(`${route}: ${r.status} ${JSON.stringify(r.json)}`);
    return r.json;
  };
  const steps: [string, () => Promise<unknown>][] = [
    ['nothing asked', () => new Promise((r) => setTimeout(r, 2000))],
    ['overview, first time', () => get('overview')],
    ['overview, again', () => get('overview')],
    ['three windows ask for the overview', () => Promise.all([1, 2, 3].map(() => get('overview')))],
    ['a page connects', () => page.open()],
    ['a long conversation opens', () => get(`sessions/${LONG}/messages?limit=500`)],
    ['Waiting for you opens', () => get('question-history')],
    ['the archived list opens', () => get('archived-sessions')],
    ['Usage opens', () => get('usage?period=30d')],
    ['a search in the long conversation', () => get(`sessions/${LONG}/search?q=nowhere&tools=1`)],
  ];
  for (const [what, during] of steps) {
    const { held, took } = await slowest(during);
    check(held <= LIMIT_MS, what, `longest without an answer ${Math.round(held)} ms, took ${Math.round(took)} ms`);
  }
} catch (e) {
  check(false, 'the measurement ran', `${(e as Error).stack}\n${output.slice(-2000)}`);
} finally {
  // Its own process, by its handle; SIGTERM lets it stop by itself, which also writes the profile.
  const gone = new Promise((r) => child.once('exit', r));
  child.kill('SIGTERM');
  await gone;
  agent.destroy();
}
process.exit(failed() ? 1 : 0);
