// Loopback for issue #333: a throwaway Ledung on its own port (4397 unless LEDUNG_PORT says otherwise), config and data
// in `.test/lb333`, and one project with an idle manager (Haiku). Away mode is switched on, changed, set the same
// again and changed so that computer control ends, as the page does it; each of these but the third gives the idle
// manager one message, and it takes a turn on it. Stopped by its own process handle and this run's data folder.
//   node test/loopback/away-start.ts
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { check, failed, until } from './linked-pair.ts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const port = Number(process.env.LEDUNG_PORT ?? 4397);
const work = path.join(repo, '.test', 'lb333');
const data = path.join(work, 'data');
const project = path.join(work, 'project');
const origin = `http://127.0.0.1:${port}`;

fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });
fs.mkdirSync(project, { recursive: true });
fs.writeFileSync(path.join(work, 'config.json'), JSON.stringify({
  userName: 'Tester', port, browseRoots: [work],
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

  await api('POST', 'projects/lb/manager', { text: 'Reply with the single word READY. To every later message reply with the single word SEEN. Never use a tool.' });
  const m = await until(managerOf, 'the manager', 30_000);
  const idle = async (over: number) => (await managerOf())?.status === 'idle' && (await replies(m.id)) > over;
  await until(() => idle(0), 'its first turn to end', 120_000);
  check(true, 'the manager is idle, with nothing running');

  /** Ledung's notes about away mode that reached the manager's chat, oldest first. */
  const notes = async () => JSON.stringify(await api('GET', `sessions/${m.id}/messages?limit=500`)).match(/Ledung: Tester [^"\\]*/g) ?? [];
  const press = async (what: string, body: unknown, expected: RegExp | null) => {
    const [turns, told] = [await replies(m.id), (await notes()).length];
    await api('POST', 'away', body);
    if (!expected) {
      await new Promise((r) => setTimeout(r, 8000));
      check((await notes()).length === told && (await replies(m.id)) === turns, `${what}: no message, no turn`);
      return;
    }
    await until(() => idle(turns), `the turn after ${what}`, 120_000);
    const now = await notes();
    check(now.length === told + 1 && expected.test(now.at(-1)!), `${what}: one message, and a turn on it`, now.slice(told).join(' | '));
    console.log(`  ${now.at(-1)}`);
  };
  await press('away starts', { until: '23:58', allow: ['merge'] }, /turned on away mode at \d\d:\d\d: Tester is away until 23:58; allowed: merge\.$/);
  await press('a change', { until: '23:59', allow: ['merge', 'computerControl'] }, /changed away mode at .*: Tester is still away until 23:59; allowed: merge, computer control\.$/);
  await press('the same settings again', { until: '23:59', allow: ['merge', 'computerControl'] }, null);
  await press('computer control dropped', { until: '23:59', allow: ['merge'] }, /computer control ended\. .*still away until 23:59; allowed: merge\.$/);
  check(out.includes('EXERCISED #333'), 'the EXERCISED #333 line was logged');
} catch (e) {
  check(false, 'the run', (e as Error).message);
  console.log(out.split('\n').slice(-30).join('\n'));
} finally {
  // Its manager first, so its host ends Claude Code itself; then Ledung, by its own handle.
  const state = await api('GET', 'state').catch(() => null) as { sessions: S[] } | null;
  for (const s of state?.sessions ?? []) if (s.status !== 'ended') await api('POST', `sessions/${s.id}/stop`).catch(() => undefined);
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
