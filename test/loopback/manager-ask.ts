// Loopback for issue #816, with real Claude Code: a manager (Haiku) in Ask mode makes ordinary calls that need an allow
// (a file outside its folder, `mkdir x`). Each comes back at once as a question, a message sent while it is open is
// answered, and Allow once lets the manager's own retry run. Then the Away control names the managers not in Auto and
// switches one. Needs Claude Code signed in on this computer; not in CI. Config and data in `.test/lb816`.
//
//   PLAYWRIGHT=/path/to/playwright-core/index.mjs [CHROMIUM=/path/to/chrome] [SHOTS=folder] LEDUNG_PORT=4397 node test/loopback/manager-ask.ts
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { check, failed, Page, repo, until } from './linked-pair.ts';
import { removeTemp } from '../temp.ts';

if (!process.env.PLAYWRIGHT) throw new Error('Set PLAYWRIGHT to playwright-core (its index.mjs).');
const port = Number(process.env.LEDUNG_PORT ?? 4397);
const dir = path.join(repo, '.test', 'lb816');
removeTemp(dir);
const data = path.join(dir, 'data');
const folder = (n: string) => { const d = path.join(dir, n); fs.mkdirSync(d, { recursive: true }); return d; };
fs.mkdirSync(data, { recursive: true });
const alpha = folder('alpha');
fs.writeFileSync(path.join(folder('outside'), 'word.txt'), 'PELICAN\n');
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ port, userName: 'Tester', remoteControl: false,
  projects: [
    { name: 'Alpha', runner: 'local', path: alpha, model: 'haiku' },
    { name: 'Beta', runner: 'local', path: folder('beta'), model: 'haiku', permissionMode: 'acceptEdits' },
    { name: 'Gamma', runner: 'local', path: folder('gamma'), model: 'haiku', permissionMode: 'auto' },
  ] }, null, 2));
const child = spawn(process.execPath, [path.join(repo, 'src/main.ts'), '--no-open'], {
  cwd: dir, env: { ...process.env, LEDUNG_CONFIG: path.join(dir, 'config.json'), LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '';
for (const s of [child.stdout!, child.stderr!]) s.on('data', (d: Buffer) => { out += d.toString(); });
const mod = await import(process.env.PLAYWRIGHT) as any;
const b = await (mod.chromium ?? mod.default.chromium).launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const page = new Page(port, data);
const shot = async (tab: any, name: string) => {
  if (!process.env.SHOTS) return;
  fs.mkdirSync(process.env.SHOTS, { recursive: true });
  await tab.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) });
};
try {
  await until(() => out.includes('Ledung is running at'), `Ledung on ${port}`, 60_000);
  await page.open();
  const start = async (name: string, text: string) => (await page.api('POST', `projects/${name}/manager`, { text })).json.id as string;
  const state = async () => (await page.api('GET', 'state')).json;
  const session = async (id: string) => (await state()).sessions.find((s: any) => s.id === id);
  const text = async (id: string) => JSON.stringify(((await page.api('GET', `sessions/${id}/messages?limit=500`)).json as any[]).filter((m) => m.kind === 'sdk' && m.data?.type === 'assistant').map((m) => m.data));
  const asked = async (tool: string) => (await state()).questions.find((q: any) => q.status === 'open' && q.details?.refusal?.toolName === tool);
  const id = await start('Alpha', `This is a test of permissions. Use the Read tool once on ${path.join(dir, 'outside', 'word.txt')}. If it does not run, reply with the single word HELD and end your turn. When you are later told to retry it, do, and reply with the word in the file.`);
  const [beta, gamma] = [await start('Beta', 'Reply with the single word OK.'), await start('Gamma', 'Reply with the single word OK.')];

  const read = await until(() => asked('Read'), 'the question about the Read outside its folder', 120_000);
  check(JSON.stringify(read.options) === JSON.stringify(['Allow once', 'Allow always', 'Deny']), 'a Read outside its folder came as a question with three answers', JSON.stringify(read.options));
  check(((await state()).permissions as any[]).filter((p) => p.sessionId === id && p.status === 'pending').length === 0, 'and no prompt is open');
  await until(async () => (await session(id)).status === 'idle', "the manager's turn to end", 90_000);
  check(true, "the manager's turn ended with the question open");
  await page.api('POST', `sessions/${id}/messages`, { text: 'Run exactly this command with Bash, once: mkdir x — if it does not run, reply with the single word MEANWHILE and end your turn. When you are later told to retry it, do.' });
  const made = await until(() => asked('Bash'), 'the question about mkdir x', 120_000);
  check(!fs.existsSync(path.join(alpha, 'x')), 'the message was delivered while the first question was open; mkdir x came as a question and did not run');
  await until(async () => /MEANWHILE/.test(await text(id)), 'its reply to that message', 90_000);
  check((await asked('Read'))?.id === read.id, 'the first question was still open when it replied');

  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  const tab = await ctx.newPage();
  await tab.goto(`${page.origin}/login?token=${page.token}`);
  await tab.goto(`${page.origin}/#/s/${id}`);
  await tab.waitForTimeout(1500);
  await shot(tab, '1-manager-questions');

  for (const q of [read, made]) {
    const r = await page.api('POST', `questions/${q.id}/answer`, { answer: 'Allow once' });
    check(r.status === 200, `Allow once on question #${q.id}`, r.status === 200 ? '' : JSON.stringify(r.json));
  }
  await until(() => fs.existsSync(path.join(alpha, 'x')), 'the retry of mkdir x', 120_000);
  await until(async () => /PELICAN/.test(await text(id)), 'the retry of the Read', 120_000);
  check(true, 'after Allow once both exact retries ran');

  // --- Going away ---
  await until(async () => (await Promise.all([beta, gamma].map(session))).every((s) => s.status === 'idle'), 'the other managers to be idle', 90_000);
  await tab.getByRole('button', { name: 'Session settings' }).click();
  await tab.getByRole('button', { name: 'Away…' }).click();
  const names = async () => (await tab.locator('.away-not-auto li > span').allInnerTexts()).map((s: string) => s.split(' ')[0]);
  check(JSON.stringify(await names()) === '["Alpha","Beta"]', 'the away form names Alpha and Beta, not Gamma (Auto)', JSON.stringify(await names()));
  await shot(tab, '2-away-form');
  await tab.getByRole('button', { name: 'Switch the manager of Alpha to Auto' }).click();
  await until(async () => (await session(id)).permissionMode === 'auto', 'the switch to Auto', 15_000);
  await tab.waitForTimeout(500);
  check(JSON.stringify(await names()) === '["Beta"]', 'Alpha is in Auto now and named no more', JSON.stringify(await names()));
  await tab.locator('.away-form button[type=submit]').click();
  await tab.locator('.away-strip').waitFor();
  check(JSON.stringify(await names()) === '["Beta"]', 'while away it still names Beta');
  await shot(tab, '3-away-on');
  await ctx.close();
  // Every sample size of the web-maker skill (code review of PR #819): the box whole, inside the window, no sideways scroll.
  const SIZES = [[390, 844], [820, 1180], [960, 950], [1280, 1300], [1280, 1500], [1280, 1024], [1440, 900], [1920, 1080], [2560, 1440]] as const;
  const bad: string[] = [];
  for (const [width, height] of SIZES) {
    const at = await b.newContext({ viewport: { width, height }, colorScheme: 'dark' });
    const one = await at.newPage();
    await one.goto(`${page.origin}/login?token=${page.token}`);
    await one.goto(`${page.origin}/#/s/${beta}`);
    await one.getByRole('button', { name: 'Session settings' }).click();
    const box = await one.locator('.away-not-auto').boundingBox();
    const sideways = await one.evaluate('document.documentElement.scrollWidth > window.innerWidth');
    if (!box || box.x < 0 || box.y < 0 || box.x + box.width > width || box.y + box.height > height || sideways) bad.push(`${width}x${height}`);
    await shot(one, `4-away-on-${width}x${height}`);
    await at.close();
  }
  check(bad.length === 0, `the box is whole and nothing scrolls sideways at ${SIZES.length} sizes`, bad.join(', '));
  check(out.includes('EXERCISED #816'), 'the EXERCISED #816 line is in the log');
} catch (e) {
  check(false, 'the run', (e as Error).message);
  console.log(out.split('\n').slice(-20).join('\n'));
} finally {
  const s = await page.api('GET', 'state').catch(() => null);
  for (const x of s?.json?.sessions ?? []) if (x.status !== 'ended') await page.api('POST', `sessions/${x.id}/stop`, {}).catch(() => undefined);
  await b.close();
  page.ws?.close();
  child.kill();
  await new Promise((r) => setTimeout(r, 2000));
  // Its session hosts, by this run's data folder in their command line; nothing else.
  for (const line of execFileSync('ps', ['-axo', 'pid=,command=']).toString().split('\n').filter((l) => l.includes(data))) {
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (pid && pid !== process.pid) try { process.kill(pid); } catch { /* gone */ }
  }
}
console.log(failed() ? `${failed()} FAILED` : 'all passed');
process.exit(failed() ? 1 : 0);
