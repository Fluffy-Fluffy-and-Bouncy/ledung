// Loopback for issue #931: an Antigravity session through the real page of a throwaway Ledung on 4397, on macOS. Not in CI
// (it starts a Ledung and a browser). playwright-core is given from outside, as for settings-frame.ts.
//
//   PLAYWRIGHT=/path/to/playwright-core/index.mjs [CHROMIUM=/path/to/chrome] [SHOTS=<folder>] node test/loopback/antigravity-session.ts
//
// Antigravity is the stand-in of test/fixtures/fake-agy.mjs, and `security` one that knows a made-up key, so the Keychain
// is not touched. A session is started from the project's menu; its command waits across a restart of Ledung and runs; one
// that asks to leave the sandbox says so. Then a session in a project that keeps files reads them not. Exit code 1 on any FAIL.
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import { check, failed, Page, repo, until } from './linked-pair.ts';
import { removeTemp } from '../temp.ts';

const PORT = Number(process.env.PORT ?? 4397);
const work = path.join(repo, '.test', 'antigravity-loopback');
if (process.platform !== 'darwin') throw new Error('This loopback is for macOS.');
if (!process.env.PLAYWRIGHT) throw new Error('Set PLAYWRIGHT to playwright-core (its index.mjs).');
const mod = await import(process.env.PLAYWRIGHT) as any;
removeTemp(work);
const data = path.join(work, 'data');
fs.mkdirSync(data, { recursive: true });
// Outside this repository, whose branch and pull request it would show.
const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-agy-loopback-')));
const shop = path.join(real, 'shop');
fs.mkdirSync(shop);
const vault = path.join(real, 'vault');
fs.mkdirSync(vault);
const bin = path.join(real, 'bin');
fs.mkdirSync(bin);
const KEY = 'made-up-key-of-the-loopback-0123456789';
fs.copyFileSync(path.join(repo, 'test', 'fixtures', 'fake-agy.mjs'), path.join(bin, 'agy'));
fs.writeFileSync(path.join(bin, 'package.json'), '{"type":"module"}');
// Only Antigravity's entry is made up; for any other it says there is none.
fs.writeFileSync(path.join(bin, 'security'), `#!/bin/sh\ncase "$*" in *"Ledung Antigravity"*) echo ${KEY};; *) exit 44;; esac\n`);
fs.writeFileSync(path.join(bin, 'fake.json'), '{"walls":true}');
fs.writeFileSync(path.join(vault, '.env'), 'KEPT FROM IT\n');
fs.writeFileSync(path.join(vault, 'show.sh'), 'cat .env\n');
for (const f of ['agy', 'security']) fs.chmodSync(path.join(bin, f), 0o755);
fs.writeFileSync(path.join(shop, 'AGENTS.md'), 'Keep the shop tidy.\n');
fs.writeFileSync(path.join(shop, 'notes.txt'), 'Three carts, one till.\n');
fs.writeFileSync(path.join(work, 'config.json'), JSON.stringify({
  port: PORT, userName: 'Kim', remoteControl: false, claudeExecutable: path.join(real, 'no-claude'), browseRoots: [real],
  antigravity: { enabled: true, program: path.join(bin, 'agy') },
  projects: [{ name: 'shop', runner: 'local', path: shop }, { name: 'vault', runner: 'local', path: vault, sensitive: { pathPatterns: ['\\.env$'] } }],
}, null, 2));
// As a person who took the suggested path patterns away: with them a project keeps files from its sessions.
const db = openDatabase(path.join(data, 'ledung.db'));
new Store(db).setMeta('sensitive-suggestions-added', 'done');
db.close();
const PROMPT = 'Please look around the shop.\nDO run touch made-by-agy\nDO bypass curl -sS https://example.com\nDO run echo "its key: $GEMINI_API_KEY"';

const page = new Page(PORT, data);
let ledung: ChildProcess | null = null;
async function start(): Promise<void> {
  let out = '';
  ledung = spawn(process.execPath, [path.join(repo, 'src', 'main.ts'), '--no-open'], {
    // A home folder of its own, so nothing of the person's is read.
    cwd: work, env: { ...process.env, HOME: real, PATH: `${bin}:${process.env.PATH}`, LEDUNG_CONFIG: path.join(work, 'config.json'), LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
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
  const item = tab.getByRole('menuitem', { name: /New Antigravity session/ });
  await item.waitFor({ timeout: 10_000 });
  check(await tab.getByRole('menuitem', { name: /Mistral Vibe/ }).count() === 0, 'the menu offers Antigravity, and not Vibe, which is off');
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
  check(!fs.existsSync(path.join(shop, 'made-by-agy')), 'the command waits for the person');
  await halt('SIGKILL');
  await start();
  await tab.reload();
  await allow.waitFor({ timeout: 30_000 });
  check(true, 'after a restart of Ledung the same approval waits');
  await allow.click();
  await until(() => fs.existsSync(path.join(shop, 'made-by-agy')), 'the allowed command', 60_000);
  await tab.getByText(/outside the sandbox/i).first().waitFor({ timeout: 20_000 });
  check(true, 'the second command says that it would run outside the sandbox');
  await allow.scrollIntoViewIfNeeded();
  await shot('3-outside');
  // The first press opens a box for the reason.
  await tab.getByRole('button', { name: /^Deny/ }).first().click();
  await tab.getByRole('button', { name: 'Deny', exact: true }).first().click();
  // The third command prints the key, which Ledung takes out of what it stores and shows.
  await tab.getByText(/its key: \$GEMINI_API_KEY/).first().waitFor({ timeout: 20_000 });
  await allow.click();
  await tab.waitForTimeout(2500);
  check(true, 'allowed after the restart, the command ran');
  check(await tab.getByText('Antigravity').count() > 0, 'the page names the agent');
  check(await tab.getByText("FAKE AGY HEARD").count() > 0 , 'and the turn went on to its answer');
  await shot('4-done');
  const stored = () => ['ledung.db', 'ledung.db-wal'].map((n) => path.join(data, n)).filter((n) => fs.existsSync(n)).map((n) => fs.readFileSync(n, 'latin1')).join('');
  check(stored().includes("its key: [Antigravity's API key]"), 'the printed key was taken out of what is stored');
  check(!stored().includes(KEY) && !fs.readFileSync(path.join(work, 'ledung.log'), 'utf8').includes(KEY), 'the key is in neither the database nor the log');
  await tab.goto(`${page.origin}/#/ps/shop/general`);
  const web = tab.getByRole('checkbox', { name: /Antigravity sessions may search the web/ });
  await web.waitFor({ timeout: 20_000 });
  check(!await web.isChecked() && !await tab.getByRole('checkbox', { name: /Antigravity sessions may start subagents/ }).isChecked(), 'the two switches are there, and off');
  await web.check();
  await web.scrollIntoViewIfNeeded();
  await shot('6-switches');
  // Every sample size of a changed page (the web-maker skill).
  const wide: string[] = [];
  for (const [name, width, height] of [['phone', 390, 844], ['tablet', 820, 1180], ['half-1080p', 960, 950], ['half-1440p', 1280, 1300], ['half-16x10', 1280, 1500], ['monitor-5x4', 1280, 1024], ['laptop', 1440, 900], ['desktop', 1920, 1080], ['wide', 2560, 1440]] as const) {
    await tab.setViewportSize({ width, height });
    await tab.waitForTimeout(300);
    await web.scrollIntoViewIfNeeded();
    await shot(`switches-${name}`);
    if (!await web.isVisible() || await tab.evaluate('document.documentElement.scrollWidth > innerWidth')) wide.push(name);
  }
  check(!wide.length, `the switches fit at every sample size${wide.length ? `, but not ${wide.join(', ')}` : ''}`);
  await tab.setViewportSize({ width: 1280, height: 1100 });
  await tab.getByRole('button', { name: /^Save/ }).first().click();
  await until(async () => JSON.stringify((await page.api('GET', 'projects')).json).includes('"antigravityWebSearch":true'), 'the switch saved');
  check(true, 'the switch is saved from the page');
  const kept = (await page.api('POST', 'sessions', { project: 'vault', text: 'DO run sh show.sh\nDO bypass sh show.sh', provider: 'antigravity' })).json;
  await tab.goto(`${page.origin}/#/s/${kept.id ?? kept.session?.id}`);
  await allow.waitFor({ timeout: 30_000 });
  await allow.click();
  await tab.getByText(/FAKE AGY HEARD/).first().waitFor({ timeout: 30_000 });
  check(stored().includes('.env: Operation not permitted') && !stored().includes('KEPT FROM IT'), 'a session starts in a project that keeps files, and its listed file stays unread');
  check(stored().includes("no command leaves Antigravity's sandbox"), 'its request to leave the sandbox was refused');
  await shot('5-kept');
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
