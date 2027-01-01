// Loopback for issue #844: a Mistral Vibe session through the real page of a throwaway Ledung on 4397, on macOS. Not in
// CI (it starts a Ledung and a browser). playwright-core is given from outside, as for settings-frame.ts.
//
//   PLAYWRIGHT=/path/to/playwright-core/index.mjs [CHROMIUM=/path/to/chrome] [SHOTS=<folder>] node test/loopback/acp-session.ts
//
// Vibe is the stand-in of test/fixtures/fake-acp.mjs, or a real `vibe-acp` with VIBE=<path> VIBE_HOME_DIR=<signed-in
// home>, when PROMPT must make it run `touch made-by-vibe`. A session is started from the project's menu, its command
// waits for Allow once across a restart of Ledung, then runs. Exit code 1 on any FAIL.
import { fakeVibe } from '../fake-vibe.ts';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { check, failed, Page, repo, until } from './linked-pair.ts';
import { removeTemp } from '../temp.ts';

const PORT = 4397;
const work = path.join(repo, '.test', 'acp-session-loopback');
// On Windows a session sets access rules on folders of the home folder, which is not a made-up one here (issue #848).
if (process.platform !== 'darwin') throw new Error('This loopback is for macOS.');
if (!process.env.PLAYWRIGHT) throw new Error('Set PLAYWRIGHT to playwright-core (its index.mjs).');
const mod = await import(process.env.PLAYWRIGHT) as any;
removeTemp(work);
const data = path.join(work, 'data');
fs.mkdirSync(data, { recursive: true });
// Outside this repository, whose branch and pull request it would show.
const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-acp-loopback-')));
const shop = path.join(real, 'shop');
fs.mkdirSync(shop);
fs.writeFileSync(path.join(shop, 'AGENTS.md'), 'Keep the shop tidy.\n');
fs.writeFileSync(path.join(shop, 'notes.txt'), 'Three carts, one till.\n');
fs.writeFileSync(path.join(work, 'config.json'), JSON.stringify({
  port: PORT, userName: 'Kim', remoteControl: false, claudeExecutable: path.join(real, 'no-claude'), browseRoots: [real],
  vibe: { enabled: true, program: process.env.VIBE ?? fakeVibe(path.join(real, 'vibe')), ...(process.env.VIBE_HOME_DIR ? { home: process.env.VIBE_HOME_DIR } : {}) },
  projects: [{ name: 'shop', runner: 'local', path: shop }],
}, null, 2));
const PROMPT = process.env.PROMPT ?? `Please look around the shop.\nDO think The notes first, then a file.\nDO read ${path.join(shop, 'notes.txt')}\nDO run touch made-by-vibe`;

const page = new Page(PORT, data);
let ledung: ChildProcess | null = null;
async function start(): Promise<void> {
  let out = '';
  ledung = spawn(process.execPath, [path.join(repo, 'src', 'main.ts'), '--no-open'], {
    // A home folder of its own, so nothing of the person's is read.
    cwd: work, env: { ...process.env, HOME: real, LEDUNG_CONFIG: path.join(work, 'config.json'), LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const s of [ledung.stdout!, ledung.stderr!]) s.on('data', (d: Buffer) => { out += d; fs.appendFileSync(path.join(work, 'ledung.log'), d); });
  await until(() => out.includes('Ledung is running at'), `the Ledung on ${PORT}`);
  await page.open();
}
/** SIGKILL leaves the session to its host, as Restart Ledung does; SIGTERM closes Ledung and stops its sessions. */
async function halt(signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): Promise<void> {
  const gone = new Promise((r) => ledung!.once('exit', r));
  ledung!.kill(signal);
  await gone;
}

const chromium = (mod.chromium ?? mod.default.chromium);
const b = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : null;
let id = '';
try {
  await start();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 1100 }, colorScheme: 'dark' });
  const tab = await ctx.newPage();
  const shot = async (name: string) => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    await tab.waitForTimeout(400);
    await tab.screenshot({ path: path.join(shots, `${name}.png`) });
  };
  await tab.goto(`${page.origin}/login?token=${page.token}`);
  // Past a new Ledung's first-run screens, which are not this check's subject.
  await tab.goto(`${page.origin}/#/overview`);
  await tab.waitForTimeout(1500);
  await shot('0-start');
  await tab.locator('.project-row', { hasText: 'shop' }).first().click({ button: 'right' });
  const item = tab.getByRole('menuitem', { name: /New Mistral Vibe session/ });
  await item.waitFor({ timeout: 10_000 });
  check(await tab.getByRole('menuitem', { name: /Antigravity/ }).count() === 0, 'the menu offers Mistral Vibe, and not Antigravity, which is off');
  await shot('1-menu');
  await item.click();
  tab.setDefaultTimeout(12_000);
  const box = tab.locator('.composer textarea');
  await box.waitFor({ timeout: 20_000 });
  await box.fill(PROMPT);
  await box.press('Enter');
  const allow = tab.getByRole('button', { name: 'Allow once' }).first();
  await allow.waitFor({ timeout: 60_000 });
  id = /#\/(?:s\/)?([0-9a-f-]{36})/.exec(tab.url())?.[1] ?? '';
  await allow.scrollIntoViewIfNeeded();
  await shot('2-asks');
  check(!fs.existsSync(path.join(shop, 'made-by-vibe')), 'the command waits for the person');
  await halt('SIGKILL');
  await start();
  await tab.reload();
  await allow.waitFor({ timeout: 30_000 });
  check(true, 'after a restart of Ledung the same approval waits');
  await allow.click();
  await until(() => fs.existsSync(path.join(shop, 'made-by-vibe')), 'the allowed command', 60_000);
  await tab.waitForTimeout(2500);
  check(true, 'allowed after the restart, the command ran');
  check(await tab.getByText('Mistral Vibe').count() > 0, 'the page names the agent');
  check(await tab.getByText("FAKE VIBE HEARD").count() > 0 || !!process.env.VIBE, 'and the turn went on to its answer');
  await shot('3-done');
} catch (e) {
  check(false, 'the walk through the page', (e as Error).stack);
} finally {
  await b.close();
  const { json } = await page.api('GET', 'sessions').catch(() => ({ json: null }));
  for (const s of Array.isArray(json) ? json : json?.sessions ?? (id ? [{ id }] : [])) await page.api('POST', `sessions/${s.id}/stop`).catch(() => {});
  page.ws?.close();
  await halt();
  removeTemp(real);
}
process.exit(failed() ? 1 : 0);
