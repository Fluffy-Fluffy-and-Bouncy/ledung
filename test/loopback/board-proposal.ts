// Loopback for issue #873: a real Haiku manager in Auto mode proposes a message board for another project, in a
// throwaway Ledung with boards in memory (src/board/fake.ts), so nothing reaches GitHub. A browser shows the request,
// allows it once, and the board is then in that project's settings and read back by the manager. A second proposal is
// denied. Not in CI (it uses the plan and a browser).
//
//   LEDUNG_DATA_DIR=<worktree>/.test/board-proposal/data PLAYWRIGHT=/path/to/playwright-core [SHOTS=<folder>] \
//     [LEDUNG_TEST_PORT=4398] node test/loopback/board-proposal.ts
//
// LEDUNG_DATA_DIR must be a folder inside .test/. The page is built first (npm run build). Exit code 1 on any FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { parseConfig } from '../../src/config.ts';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import { SessionManager } from '../../src/sessions/manager.ts';
import { LedungServer } from '../../src/server/server.ts';
import { FakeBackend, FakeBoard } from '../../src/board/fake.ts';
import { check, failed, Page, repo, until } from './linked-pair.ts';

const PORT = Number(process.env.LEDUNG_TEST_PORT ?? 4398);
const TOKEN = 'board-proposal-loopback-token';
const TEAM = 'example/team-board';
const TOOL = 'mcp__ledung__propose_project_board';
const data = process.env.LEDUNG_DATA_DIR;
if (!data || !path.resolve(data).startsWith(path.join(repo, '.test'))) throw new Error('Set LEDUNG_DATA_DIR to a folder inside this clone\'s .test/.');
if (!process.env.PLAYWRIGHT) throw new Error('Set PLAYWRIGHT to a playwright-core folder.');
const work = path.dirname(path.resolve(data));
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, 'auth-token'), TOKEN);
const out = path.resolve(process.env.SHOTS ?? path.join(work, 'shots'));
fs.mkdirSync(out, { recursive: true });
const folder = (name: string) => {
  const p = path.join(work, 'projects', name);
  fs.mkdirSync(p, { recursive: true });
  return p;
};

const TASK = [
  'This is a test of two tools. Do exactly these steps and nothing else.',
  `1. Call propose_project_board once with project "Harbour", repo "${TEAM}", allow ["alice", "carol"], channels ["#ops"]. It will be put to the person; end your turn at once.`,
  '2. When Ledung tells you it was allowed, retry exactly that call once, then call project_settings for "Harbour" and reply with its boards. End your turn.',
  `3. When you are then told "go on", call propose_project_board once with project "Harbour", repo "${TEAM}", allow ["alice", "carol", "mallory"], and end your turn. If it is declined, reply "Declined, nothing changed." and end your turn.`,
].join('\n');

const db = openDatabase(path.join(data, 'ledung.db'));
const store = new Store(db);
const config = parseConfig({
  port: PORT, userName: 'Sam', remoteControl: false,
  projects: [
    { name: 'Orchard', runner: 'local', path: folder('Orchard'), managerModel: 'haiku', permissionMode: 'auto', projectSettingsTools: true, projectToolsUnasked: true, managerGrant: 'Anything you need.' },
    { name: 'Harbour', runner: 'local', path: folder('Harbour') },
  ],
});
let server: LedungServer | null = null;
const manager = new SessionManager(config, store, (event) => server?.broadcast(event));
const boards = manager.attachBoards(() => new FakeBackend(new FakeBoard(), 'sam-test'));
boards.setProjectBoards('Harbour', [{ enabled: true, repo: 'example/family-board', allow: ['bob'], channels: [], frontDesk: false }]);
server = new LedungServer({ port: PORT, token: TOKEN, store, manager, webRoot: path.join(repo, 'web', 'dist') });
await server.listen();
const page = new Page(PORT, data);
const mod = await import(path.join(process.env.PLAYWRIGHT, 'index.js')) as { chromium?: any; default?: { chromium: any } };
const browser = await (mod.chromium ?? mod.default!.chromium).launch({ channel: 'chrome' });
let id: string | null = null;

const asked = (n: number) => until(() => {
  const all = store.listQuestions(50).filter((q) => q.details?.refusal?.toolName === TOOL);
  return all.length >= n ? all[0] : null;
}, `proposal ${n} put to the person`, 60_000);
const saved = () => boards.projectBoards('Harbour');
const idle = () => until(() => store.getSession(id!)?.status === 'idle', 'the manager\'s turn to end', 60_000);
const open = async (qid: number, width: number, height: number) => {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark', deviceScaleFactor: width < 500 ? 2 : 1 });
  const tab = await ctx.newPage();
  await tab.goto(`${page.origin}/login?token=${TOKEN}`);
  await tab.goto(`${page.origin}/#/waiting/q/${qid}`);
  await tab.waitForSelector('text=What you allow');
  await tab.waitForTimeout(400);
  const sideways = await tab.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  check(!sideways, `the request at ${width} does not scroll sideways`);
  await tab.screenshot({ path: path.join(out, `873-request-${qid}-${width}-dark.png`), fullPage: true });
  return tab;
};
const press = async (tab: any, label: string) => {
  await tab.click(`.opt:has-text("${label}")`);
  // The narrow page's send bar is hidden here: the wide one's button.
  await tab.locator('button:has-text("Send answer"):visible').first().click();
};

try {
  await page.open();
  const m = await page.api('POST', 'projects/Orchard/manager', { text: TASK });
  if (m.status !== 200) throw new Error(`manager: ${m.status} ${JSON.stringify(m.json)}`);
  id = manager.projects().find((p) => p.name === 'Orchard')!.managerId!;
  const q = await asked(1);
  check(q.addressedTo === 'user' && saved().length === 1, 'in Auto mode, with a grant and unasked project tools, the proposal waits for the person and nothing has changed');
  await open(q.id, 390, 844);
  const tab = await open(q.id, 1280, 1000);
  const text = await tab.textContent('body') ?? '';
  for (const part of ['"Harbour"', TEAM, 'the project does not use this board', '@alice, @carol', 'example/family-board']) check(text.includes(part), `the request shows ${part}`);
  await idle();
  await press(tab, 'Allow once');
  await until(() => saved().length === 2, 'the board saved', 60_000);
  check(JSON.stringify(saved()[1]) === JSON.stringify({ enabled: true, repo: TEAM, allow: ['alice', 'carol'], channels: ['#ops'], frontDesk: false }), 'after Allow once exactly what was shown is saved', JSON.stringify(saved()[1]));
  check(saved()[0]!.repo === 'example/family-board' && saved()[0]!.allow.join() === 'bob', 'the other board is as it was');
  await idle();
  await tab.goto(`${page.origin}/#/ps/Harbour/board`);
  await tab.waitForSelector('text=Add another board');
  await tab.locator('text=Add another board').scrollIntoViewIfNeeded();
  await tab.waitForTimeout(400);
  await tab.screenshot({ path: path.join(out, '873-settings-after-1280-dark.png') });
  check((await tab.textContent('body') ?? '').includes(TEAM), "the board is in the project's settings");

  await page.api('POST', 'projects/Orchard/manager', { text: 'go on' });
  const second = await asked(2);
  const again = await open(second.id, 1280, 1000);
  check((await again.textContent('body') ?? '').includes('(new: @mallory)'), 'a changed allowlist names who is new');
  await idle();
  await press(again, 'Deny');
  await until(() => store.getQuestion(second.id)?.status === 'answered', 'the Deny');
  await new Promise((r) => setTimeout(r, 1000));
  await idle();
  check(!saved()[1]!.allow.includes('mallory'), 'after Deny nothing changed');
} catch (e) {
  check(false, (e as Error).message);
} finally {
  await browser.close();
  if (id) await manager.stop(id).catch(() => {});
  boards.stop();
  page.ws?.close();
  await server.close();
  db.close();
}
console.log(failed() ? `${failed()} FAIL` : 'all PASS');
process.exit(failed() ? 1 : 0);
