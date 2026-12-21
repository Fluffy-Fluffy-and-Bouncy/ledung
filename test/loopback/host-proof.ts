// Loopback for Fluffy-Fluffy-and-Bouncy/Project-Ledung#502: Ledung and its session hosts prove each other before talking,
// and a session already running on a host from before keeps working after the update. A throwaway Ledung on its own
// port (4396 unless LEDUNG_PORT says otherwise), config and data in `.test/lbhost`, one project with Haiku sessions.
//   1. The release before this change (`git archive` of OLD_REF, default origin/main, into `.test/lbhost/old`) starts a
//      session; its host listens at the name made from the session's id, and its record has no proof.
//   2. That Ledung ends without stopping anything (as a crash or an update does); this tree's Ledung starts on the same
//      data, reconnects to the old host the old way, and the session still answers. A new session gets a host that
//      listens at a place of its own and proves itself (EXERCISED line).
//   3. This tree's Ledung ends and starts again: both sessions reconnect and answer.
// Everything it started is stopped by its own process handle, and the session hosts by their command line, which holds
// this run's data folder; nothing else.
//   node test/loopback/host-proof.ts
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipePath } from '../../src/host/protocol.ts';
import { check, failed, until } from './linked-pair.ts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const port = Number(process.env.LEDUNG_PORT ?? 4396);
const work = path.join(repo, '.test', 'lbhost');
const data = path.join(work, 'data');
const project = path.join(work, 'project');
const old = path.join(work, 'old');
const origin = `http://127.0.0.1:${port}`;

fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });
fs.mkdirSync(project, { recursive: true });
fs.mkdirSync(old, { recursive: true });
execFileSync('sh', ['-c', `git archive ${process.env.OLD_REF ?? 'origin/main'} | tar -x -C "${old}"`], { cwd: repo });
fs.symlinkSync(path.join(repo, 'node_modules'), path.join(old, 'node_modules'));
fs.writeFileSync(path.join(work, 'config.json'), JSON.stringify({
  userName: 'Tester', port, browseRoots: [work],
  projects: [{ name: 'lb', runner: 'local', path: project, model: 'haiku', managerModel: 'haiku' }],
}, null, 2));

let ledung: ChildProcess | null = null;
let out = '';
function start(from: string): void {
  out = '';
  ledung = spawn(process.execPath, ['src/main.ts', '--no-open'], {
    cwd: from, env: { ...process.env, LEDUNG_CONFIG: path.join(work, 'config.json'), LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  ledung.stdout!.on('data', (d) => { out += String(d); });
  ledung.stderr!.on('data', (d) => { out += String(d); });
}
/** Ends this Ledung at once, as a crash or an update does: its session hosts go on. */
async function crash(): Promise<void> {
  const l = ledung!;
  const gone = new Promise((r) => l.once('exit', r));
  l.kill('SIGKILL');
  await gone;
  ledung = null;
}

const token = () => fs.readFileSync(path.join(data, 'auth-token'), 'utf8').trim();
async function api(method: string, route: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`${origin}/api/${route}`, {
    method, headers: { Cookie: `ledung_auth=${token()}`, Origin: origin, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
const up = () => until(async () => {
  try {
    return fs.existsSync(path.join(data, 'auth-token')) && !!(await api('GET', 'state'));
  } catch {
    return false;
  }
}, 'Ledung to answer', 60_000);
type S = { id: string; status: string; endReason?: string | null };
const session = async (id: string) => ((await api('GET', 'state')) as { sessions: S[] }).sessions.find((s) => s.id === id);
const said = async (id: string, word: string) => {
  const r = (await api('GET', `sessions/${id}/messages`)) as { messages?: { kind: string; data: unknown }[] } | { kind: string; data: unknown }[];
  const list = Array.isArray(r) ? r : r.messages ?? [];
  // The assistant's own text only: the person's message holds the word too.
  const texts = list.flatMap((m) => {
    const d = m.data as { type?: string; message?: { content?: { text?: string }[] } };
    return m.kind === 'sdk' && d.type === 'assistant' ? (d.message?.content ?? []).map((c) => c.text ?? '') : [];
  });
  return texts.some((t) => t.toLowerCase().includes(word));
};
const ask = (word: string) => `Do not use any tools. Reply with exactly one word, ${word.toUpperCase()}, and nothing else.`;
const record = (id: string) => JSON.parse(fs.readFileSync(path.join(data, 'hosts', `${id}.json`), 'utf8')) as { pipe: string; proof?: true };
const hostLog = (id: string) => fs.readFileSync(path.join(data, 'hosts', `${id}.log`), 'utf8');
const answered = async (id: string, word: string, what: string) => {
  try {
    await until(() => said(id, word), what, 120_000);
    check(true, what);
  } catch (e) {
    check(false, what, `${(e as Error).message}; session: ${JSON.stringify(await session(id))}`);
  }
};

try {
  // 1. The release before the change.
  start(old);
  await up();
  const a = ((await api('POST', 'sessions', { project: 'lb', text: ask('alpha') })) as { id: string }).id;
  await answered(a, 'alpha', 'a session on the old release answers');
  const oldRecord = record(a);
  check(oldRecord.proof === undefined && oldRecord.pipe === pipePath(a), "the old release's host listens at the name made from the id, with no proof in its record", JSON.stringify({ pipe: oldRecord.pipe, proof: oldRecord.proof }));
  await crash();

  // 2. This tree's Ledung on the same data: the old host is reconnected the old way.
  start(repo);
  await up();
  await until(async () => (await session(a))?.status && hostLog(a).split('Ledung connected').length > 2, 'the old host reconnected', 60_000).catch(() => null);
  check(hostLog(a).split('Ledung connected').length > 2, 'the old host let the updated Ledung in', hostLog(a).slice(-400));
  await api('POST', `sessions/${a}/messages`, { text: ask('bravo') });
  await answered(a, 'bravo', 'the session on the old host still answers after the update');
  const b = ((await api('POST', 'sessions', { project: 'lb', text: ask('charlie') })) as { id: string }).id;
  await answered(b, 'charlie', 'a new session answers');
  const newRecord = record(b);
  check(newRecord.proof === true && !newRecord.pipe.includes(b), 'its host listens at a place of its own and its record says it proves itself', JSON.stringify({ pipe: newRecord.pipe, proof: newRecord.proof }));
  const exercised = path.join(data, 'exercised.log');
  check(fs.existsSync(exercised) && fs.readFileSync(exercised, 'utf8').includes('EXERCISED #502'), 'EXERCISED #502 is logged', fs.existsSync(exercised) ? fs.readFileSync(exercised, 'utf8').slice(-300) : 'no exercised.log');
  await crash();

  // 3. This tree's Ledung again: both reconnect.
  start(repo);
  await up();
  await api('POST', `sessions/${b}/messages`, { text: ask('delta') });
  await answered(b, 'delta', 'the new session answers after a restart (its host proved itself again)');
  check(hostLog(b).split('Ledung connected').length > 2, 'the new host let the restarted Ledung in', hostLog(b).slice(-400));
  await api('POST', `sessions/${a}/messages`, { text: ask('echo') });
  await answered(a, 'echo', 'the session on the old host answers after a second restart');
  for (const id of [a, b]) await api('POST', `sessions/${id}/stop`).catch(() => {});
} catch (e) {
  check(false, 'the loopback ran to its end', `${(e as Error).message}\n${out.slice(-1500)}`);
} finally {
  if (ledung) await crash();
  // The hosts this run started, by their command line, which holds this run's data folder.
  try {
    execFileSync('pkill', ['-f', path.join(data, 'hosts')]);
  } catch {}
}
console.log(failed() ? `${failed()} FAILED` : 'ALL PASSED');
process.exit(failed() ? 1 : 0);
