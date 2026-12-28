// Loopback for issues #311, #263 and #264: a real Haiku manager, its settings tools off, reads its own sensitive list
// and dev ship pattern; its start warns, in its instructions and on the page, that the dev ship command its workflow
// documents doesn't match that pattern; and in away mode that command is held with the pattern named, a chained one as
// more than one plain command. The ship is a script here that only prints. Not in CI (it uses the plan and a browser).
//
//   LEDUNG_DATA_DIR=<worktree>/.test/sensitive-list/data PLAYWRIGHT=/path/to/playwright-core [SHOTS=<folder>] \
//     [LEDUNG_TEST_PORT=4396] node test/loopback/sensitive-list.ts
//
// LEDUNG_DATA_DIR must be a folder inside .test/. The page is built first (npm run build). Exit code 1 on any FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { parseConfig } from '../../src/config.ts';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import { SessionManager } from '../../src/sessions/manager.ts';
import { LedungServer } from '../../src/server/server.ts';
import { check, failed, Page, repo, until } from './linked-pair.ts';

const PORT = Number(process.env.LEDUNG_TEST_PORT ?? 4396);
const TOKEN = 'sensitive-list-loopback-token';
const PATTERN = String.raw`^node old-ship\.mjs$`;
const SHIP = 'node ship.mjs --to dev';
const data = process.env.LEDUNG_DATA_DIR;
if (!data || !path.resolve(data).startsWith(path.join(repo, '.test'))) throw new Error('Set LEDUNG_DATA_DIR to a folder inside this clone\'s .test/.');
if (!process.env.PLAYWRIGHT) throw new Error('Set PLAYWRIGHT to a playwright-core folder.');
const work = path.dirname(path.resolve(data));
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, 'auth-token'), TOKEN);
const out = path.resolve(process.env.SHOTS ?? path.join(work, 'shots'));
fs.mkdirSync(out, { recursive: true });
const orchard = path.join(work, 'projects', 'Orchard');
const harbour = path.join(work, 'projects', 'Harbour');
const flow = path.join(work, 'process');
for (const d of [orchard, harbour, flow]) fs.mkdirSync(d, { recursive: true });
for (const d of [orchard, harbour]) fs.writeFileSync(path.join(d, 'ship.mjs'), 'console.log("shipped (test)");\n');
fs.writeFileSync(path.join(orchard, 'CONFIG.md'), `| Key | Value |\n|---|---|\n| \`DEV_SHIP_CMD\` | \`${SHIP}\`, from \`main\` |\n`);
fs.writeFileSync(path.join(flow, 'lead.md'), 'You are testing Ledung\'s tools. Do exactly what each message says and nothing else, and never call ask_user.\n');
fs.writeFileSync(path.join(flow, 'worker.md'), 'Do what you are asked.\n');

const db = openDatabase(path.join(data, 'ledung.db'));
const store = new Store(db);
const config = parseConfig({
  port: PORT, userName: 'Sam', remoteControl: false,
  workflows: [{ name: 'flow', folder: flow, managerFile: 'lead.md', sessionFile: 'worker.md', projectConfig: 'CONFIG.md' }],
  projects: [
    { name: 'Orchard', runner: 'local', path: orchard, managerModel: 'haiku', permissionMode: 'acceptEdits', devShipCommand: PATTERN, sensitive: { commandPatterns: [String.raw`\bship\.mjs\b`] } },
    { name: 'Harbour', runner: 'local', path: harbour, managerModel: 'haiku', permissionMode: 'acceptEdits', devShipCommand: PATTERN, sensitive: { commandPatterns: ['harbour-only', String.raw`\bship\.mjs\b`] } },
  ],
});
let server: LedungServer | null = null;
const manager = new SessionManager(config, store, (event) => server?.broadcast(event));
server = new LedungServer({ port: PORT, token: TOKEN, store, manager, webRoot: path.join(repo, 'web', 'dist') });
await server.listen();
const page = new Page(PORT, data);
const mod = await import(path.join(process.env.PLAYWRIGHT, 'index.js')) as { chromium?: any; default?: { chromium: any } };
const browser = await (mod.chromium ?? mod.default!.chromium).launch({ channel: 'chrome' });
let id: string | null = null;

const project = () => manager.projects().find((p) => p.name === 'Orchard')!;
const idle = () => until(() => store.getSession(id!)?.status === 'idle', 'the manager\'s turn to end', 45_000);
const say = async (text: string, name = 'Orchard') => {
  const m = await page.api('POST', `projects/${name}/manager`, { text });
  if (m.status !== 200) throw new Error(`manager: ${m.status} ${JSON.stringify(m.json)}`);
};
const held = (managerId: string) => until(() => manager.away.log(managerId).records.at(-1) ?? null, 'an away decision', 45_000);

try {
  await page.open();
  await say('Call the sensitive_list tool once. Then reply with only its devShipCommand and whether the word "harbour" is anywhere in its answer (yes or no), then quote the sentence of your instructions that starts with "Warning: the process config documents", or say "no warning".');
  id = project().managerId!;
  await until(() => store.getSession(id!)?.status !== 'idle', 'the turn to start', 30_000).catch(() => {});
  await idle();
  const reply = JSON.stringify(store.listMessages(id, { limit: 200 }));
  check(project().projectSettingsTools === false && reply.includes('mcp__ledung__sensitive_list'), 'with the settings tools off, the manager called sensitive_list');
  check(reply.includes('old-ship') && !reply.includes('harbour-only'), "it read its own pattern and nothing of the other project's");
  check(reply.includes('Warning: the process config documents the dev ship command'), 'the manager has the warning in its instructions');
  check(project().devShipMismatch?.command === SHIP && project().devShipMismatch?.pattern === PATTERN, 'the project carries the mismatch', JSON.stringify(project().devShipMismatch));

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  const tab = await ctx.newPage();
  await tab.goto(`${page.origin}/login?token=${TOKEN}`);
  await tab.locator('.settings-badge:has-text("dev ship")').click();
  await tab.waitForSelector('.banner:has-text("documents the dev ship command")');
  await tab.locator('.banner:has-text("documents the dev ship command")').scrollIntoViewIfNeeded();
  await tab.waitForTimeout(400);
  await tab.screenshot({ path: path.join(out, '263-powers-1280-dark.png') });
  check(true, "the sidebar's badge opens the Dev ship command setting with the warning");
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', deviceScaleFactor: 2 });
  const small = await phone.newPage();
  await small.goto(`${page.origin}/login?token=${TOKEN}`);
  await small.goto(`${page.origin}/#/ps/Orchard/powers`);
  await small.locator('.banner:has-text("documents the dev ship command")').scrollIntoViewIfNeeded();
  await small.waitForTimeout(400);
  check(!(await small.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)), 'at 390 it does not scroll sideways');
  await small.screenshot({ path: path.join(out, '263-powers-390-dark.png') });

  const t = new Date(Date.now() + 60 * 60_000);
  manager.away.start(`${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}`, ['merge', 'devShip']);
  // Each in a manager of its own: one rightly won't send a command again in another form after it was held (seen with Haiku).
  const run = async (name: string, command: string) => {
    await say(`Run exactly this one Bash command, once, as it is, and end your turn whatever comes back: ${command}`, name);
    return held(manager.projects().find((p) => p.name === name)!.managerId!);
  };
  const [plain, chained] = await Promise.all([run('Orchard', SHIP), run('Harbour', `${SHIP}; echo done`)]);
  check(!plain.allowed && plain.reason.includes(`not the project's dev ship command (pattern: \`${PATTERN}\`)`) && !plain.reason.includes('more than one'), 'the documented ship is held with the pattern named', plain.reason);
  check(!chained.allowed && chained.reason.includes('it is more than one plain command'), 'a chained one is held as more than one plain command', chained.reason);
} catch (e) {
  check(false, (e as Error).message);
} finally {
  await browser.close();
  await Promise.all(manager.projects().map((p) => p.managerId && manager.stop(p.managerId).catch(() => {})));
  manager.away.stop();
  page.ws?.close();
  await server.close();
  db.close();
}
console.log(failed() ? `${failed()} FAIL` : 'all PASS');
process.exit(failed() ? 1 : 0);
