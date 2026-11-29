// Loopback for issue #524: a throwaway Ledung on its own port (4396 unless LEDUNG_PORT says otherwise), config and data in
// `.test/lb524`, and one project whose manager (Haiku) has "Stop its manager when idle" at 1 minute. It checks the
// manager really stops when idle and really comes back, with a real Claude Code process, on two wake-ups: away mode's
// end (a note no one typed to it) and the person's message from the page. Everything it started is stopped by its own
// process handle, and the session hosts by their command line, which holds this run's data folder; nothing else.
//   node test/loopback/manager-idle-wake.ts
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { check, failed, until } from './linked-pair.ts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const port = Number(process.env.LEDUNG_PORT ?? 4396);
const work = path.join(repo, '.test', 'lb524');
const data = path.join(work, 'data');
const project = path.join(work, 'project');
const origin = `http://127.0.0.1:${port}`;

fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });
fs.mkdirSync(project, { recursive: true });
fs.writeFileSync(path.join(work, 'config.json'), JSON.stringify({
  userName: 'Tester', port, browseRoots: [work],
  projects: [{ name: 'lb', runner: 'local', path: project, model: 'haiku', managerModel: 'haiku', managerIdleStopMinutes: 1 }],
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
type S = { id: string; role: string; status: string; endReason: string | null };
const managerOf = async () => ((await api('GET', 'state')) as { sessions: S[] }).sessions.find((s) => s.role === 'manager' && (s as unknown as { project: string }).project === 'lb');
// Claude's replies, as the chat stores them: Claude Code's own assistant messages.
const replies = async (id: string) => ((await api('GET', `sessions/${id}/messages?limit=500`)) as { kind: string; data?: { type?: string } }[])
  .filter((m) => m.kind === 'sdk' && m.data?.type === 'assistant').length;

let ws: WebSocket | null = null;
try {
  await until(() => fs.existsSync(path.join(data, 'auth-token')) && out.includes(String(port)), 'Ledung to listen', 60_000);
  ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Cookie: `ledung_auth=${token()}`, Origin: origin } });
  ws.on('message', (d) => { const e = JSON.parse(String(d)); if (e.pageKey) pageKey = e.pageKey; });
  await until(() => pageKey, 'the page key', 10_000);

  await api('POST', 'projects/lb/manager', { text: 'Reply with the single word OK and nothing else. Do not use any tools.' });
  const m = await until(managerOf, 'the manager', 30_000);
  await until(async () => (await replies(m.id)) >= 1, 'its first reply', 120_000);
  console.log(`manager ${m.id} answered its first message`);

  // Idle for 1 minute with nothing waiting: the minute check stops it, with the reason the issue names.
  const stopped = await until(async () => { const s = await managerOf(); return s?.status === 'ended' ? s : null; }, 'the idle stop', 200_000);
  check(stopped.endReason === 'Stopped after 1 min idle.', 'an idle manager stops with "Stopped after 1 min idle."', String(stopped.endReason));

  // Wake-up 1: away mode's end, a note from Ledung to every manager. It resumes the manager, which then answers it.
  const before = await replies(m.id);
  await api('POST', 'away', { until: '23:59', allow: [] });
  await api('DELETE', 'away');
  await until(async () => (await managerOf())?.status !== 'ended', 'the resume on away end', 60_000);
  check(true, "away mode's end resumes the asleep manager");
  await until(async () => (await replies(m.id)) > before, 'its reply to the away note', 120_000);
  // Written to the data folder's exercised.log once the resume is done.
  const exercised = fs.readFileSync(path.join(data, 'exercised.log'), 'utf8');
  check(exercised.includes('EXERCISED #524 a wake-up resumed an ended manager (Stopped after 1 min idle.)'), 'the EXERCISED #524 line is logged');
  check(true, 'the resumed manager got the note and answered it');

  // It stops again, then wake-up 2: the person's message from the page.
  await until(async () => (await managerOf())?.status === 'ended', 'the second idle stop', 200_000);
  const before2 = await replies(m.id);
  await api('POST', `sessions/${m.id}/messages`, { text: 'Reply with the single word AGAIN and nothing else.' });
  await until(async () => (await replies(m.id)) > before2, 'its reply to the page message', 120_000);
  check(true, "the person's message resumes it and is answered");
} catch (e) {
  check(false, 'the run', (e as Error).message);
  console.log(out.split('\n').slice(-30).join('\n'));
} finally {
  // Its manager first, so its host ends Claude Code itself; then Ledung, by its own handle.
  const last = await managerOf().catch(() => undefined);
  if (last && last.status !== 'ended') await api('POST', `sessions/${last.id}/stop`).catch(() => undefined);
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
