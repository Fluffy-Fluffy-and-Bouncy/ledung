// Loopback for issue #826, with real Claude Code (Haiku): a new session whose first turn ends without a word. A project's
// UserPromptSubmit hook that blocks a prompt makes Claude Code end the turn that way. Blocked once, the session gets its
// message again and works; blocked every time, its manager is told and it is not tried a third time. A slow hook leaves
// the session in its first turn, which is never sent again. PLAIN=n also starts n ordinary sessions at once and says how
// each one's first turn ended. Needs Claude Code signed in on this computer; not in CI. Config and data in `.test/lb826`.
//
//   LEDUNG_PORT=4396 [PLAIN=8] node test/loopback/first-task.ts
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { check, failed, Page, repo, until } from './linked-pair.ts';
import { removeTemp } from '../temp.ts';

const port = Number(process.env.LEDUNG_PORT ?? 4396);
const dir = path.join(repo, '.test', 'lb826');
removeTemp(dir);
const data = path.join(dir, 'data');
fs.mkdirSync(data, { recursive: true });
/** A project folder whose UserPromptSubmit hook is `script`. */
const folder = (name: string, script?: string) => {
  const d = path.join(dir, name);
  fs.mkdirSync(path.join(d, '.claude'), { recursive: true });
  if (script) {
    fs.writeFileSync(path.join(d, 'hook.mjs'), script);
    const command = `"${process.execPath}" "${path.join(d, 'hook.mjs')}"`;
    fs.writeFileSync(path.join(d, '.claude', 'settings.json'), JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command, timeout: 300 }] }] } }));
  }
  return d;
};
const BLOCK = "console.error('blocked by the test'); process.exit(2);";
const once = `import fs from 'node:fs'; const f = new URL('./seen', import.meta.url); if (!fs.existsSync(f)) { fs.writeFileSync(f, ''); ${BLOCK} }`;
// Only the worker's task is blocked, not the manager's own prompts: the manager's conversation is the one that asks.
const always = `import fs from 'node:fs'; let s = ''; for await (const c of process.stdin) s += c; const i = JSON.parse(s);
const f = new URL('./manager', import.meta.url); if (/ASK-MANAGER/.test(i.prompt)) fs.writeFileSync(f, i.session_id);
if (!fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== i.session_id) { ${BLOCK} }`;
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ port, userName: 'Tester', remoteControl: false, profiles: { slim: { mcpServers: 'none', plugins: 'none' } }, projects: [
  { name: 'Once', runner: 'local', path: folder('once', once), model: 'haiku' },
  { name: 'Always', runner: 'local', path: folder('always', always), model: 'haiku' },
  { name: 'Slow', runner: 'local', path: folder('slow', 'await new Promise((r) => setTimeout(r, 130_000));'), model: 'haiku' },
  { name: 'Plain', runner: 'local', path: folder('plain'), model: 'haiku' },
] }, null, 2));
const child = spawn(process.execPath, [path.join(repo, 'src/main.ts'), '--no-open'], {
  cwd: dir, env: { ...process.env, LEDUNG_CONFIG: path.join(dir, 'config.json'), LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '';
for (const s of [child.stdout!, child.stderr!]) s.on('data', (d: Buffer) => { out += d.toString(); });
const page = new Page(port, data);
type Msg = { kind: string; at: number; data: any };
const state = async () => (await page.api('GET', 'state')).json;
const messages = async (id: string) => (await page.api('GET', `sessions/${id}/messages?limit=500`)).json as Msg[];
const events = (ms: Msg[]) => ms.filter((m) => m.kind === 'event').map((m) => String(m.data.text));
const said = (ms: Msg[]) => ms.filter((m) => m.kind === 'sdk' && m.data?.type === 'assistant').map((m) => JSON.stringify(m.data.message.content)).join('\n');
const results = (ms: Msg[]) => ms.filter((m) => m.kind === 'sdk' && m.data?.type === 'result').map((m) => `${m.data.subtype}/${m.data.num_turns}`).join(' ');
const start = async (project: string, text: string, profile?: string) => {
  const r = await page.api('POST', 'sessions', { project, text, profile });
  if (r.status !== 200 && r.status !== 201) throw new Error(`start in ${project}: ${r.status} ${JSON.stringify(r.json)}`);
  return (r.json.id ?? r.json.session?.id) as string;
};
const ids: string[] = [];
try {
  await until(() => out.includes('Ledung is running at'), `Ledung on ${port}`, 60_000);
  await page.open();
  const mgr = (await page.api('POST', 'projects/Always/manager', { text: 'ASK-MANAGER. Call start_session once, with title "W" and message "Reply with OK.". Then end your turn. Do nothing about what Ledung tells you later.' })).json.id as string;
  ids.push(mgr);
  const [a, slow] = [await start('Once', 'Reply with the single word PELICAN.'), await start('Slow', 'Reply with the single word HERON.')];
  ids.push(a, slow);
  const plain = await Promise.all(Array.from({ length: Number(process.env.PLAIN ?? 0) }, () => start('Plain', 'Reply with the single word OK.', 'slim')));
  ids.push(...plain);

  // Side by side: each waits on Ledung's own minutes, not on the others.
  const blockedOnce = async () => {
    await until(async () => results(await messages(a)), 'the blocked first turn', 60_000);
    const first = await messages(a);
    check(said(first) === '', 'the blocked first turn ended with no reply', results(first));
    await until(async () => /PELICAN/.test(said(await messages(a))), 'the reply after the second try', 180_000);
    const again = events(await messages(a)).filter((t) => /once more/.test(t));
    check(again.length === 1, 'the message was given once more, and answered', again[0]);
  };
  const blockedAlways = async () => {
    const w = await until(async () => (await state()).sessions.find((s: any) => s.title === 'W'), "the manager's session", 120_000);
    ids.push(w.id);
    const note = await until(async () => (await messages(mgr)).find((m) => /never began its work/.test(JSON.stringify(m.data))), 'the manager to be told', 300_000);
    check(true, 'its manager was told it never began', /gave it its first message twice.{0,200}/.exec(JSON.stringify(note.data))?.[0]);
    check((await messages(w.id)).filter((m) => m.kind === 'user').length === 2, 'its task went in twice, not a third time', results(await messages(w.id)));
  };
  const slowToBegin = async () => {
    await until(async () => /HERON/.test(said(await messages(slow))), 'the slow session to reply', 200_000);
    const s = await messages(slow);
    const waited = s.find((m) => m.data?.type === 'assistant')!.at - s.find((m) => m.kind === 'user')!.at;
    check(waited > 120_000, 'it said nothing for over 2 minutes', `${Math.round(waited / 1000)} s`);
    check(!events(s).some((t) => /once more/.test(t)) && s.filter((m) => m.kind === 'user').length === 1, 'and got its message once');
  };
  const ordinary = async (id: string) => {
    await until(async () => results(await messages(id)), 'a plain session to end its first turn', 200_000);
    const ms = await messages(id);
    console.log(`plain ${id.slice(0, 8)}: results ${results(ms)}; ${said(ms) ? 'replied' : 'NO REPLY'}`);
  };
  const ran = await Promise.allSettled([blockedOnce(), blockedAlways(), slowToBegin(), ...plain.map(ordinary)]);
  for (const r of ran) if (r.status === 'rejected') check(false, (r.reason as Error).message, out.slice(-600));
  check(/EXERCISED #826/.test(out), 'the EXERCISED #826 line');
} catch (e) {
  check(false, (e as Error).message, out.slice(-600));
} finally {
  await Promise.all(ids.map((id) => page.api('POST', `sessions/${id}/stop`).catch(() => undefined)));
  child.kill();
}
process.exit(failed() ? 1 : 0);
