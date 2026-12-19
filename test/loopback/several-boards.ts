// Loopback for issue #755: a project with two message boards, in a throwaway Ledung's own server and page, with two
// fake boards in memory (src/board/fake.ts), so nothing reaches GitHub and no Claude session starts. The issue's log
// check: a post on each board reaches the project, and each is shown under its own board. Not in CI.
//
//   LEDUNG_DATA_DIR=<worktree>/.test/several-boards/data [PLAYWRIGHT=/path/to/playwright-core] [SHOTS=<folder>] \
//     node test/loopback/several-boards.ts
//
// LEDUNG_DATA_DIR must be set, to a folder inside .test/: the EXERCISED line is written to the data folder's
// exercised.log. The page is built first (npm run build) and served from web/dist. With PLAYWRIGHT set it opens the
// page in the installed Google Chrome, dark, and shoots the project's Message board settings and the Board view at
// web-maker's sample sizes, checking that neither scrolls sideways. Port 4396 (TEST_PORTS). Exit code 1 on any FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { parseConfig } from '../../src/config.ts';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import { ProjectStore } from '../../src/projects/store.ts';
import { SessionManager } from '../../src/sessions/manager.ts';
import { LedungServer } from '../../src/server/server.ts';
import { FakeBackend, FakeBoard } from '../../src/board/fake.ts';
import { withHeader } from '../../src/board/address.ts';
import { check, failed, repo, until } from './linked-pair.ts';

const PORT = 4396;
const TOKEN = 'several-boards-loopback-token';
const ORIGIN = `http://127.0.0.1:${PORT}`;
const TEAM = 'example/team-board';
const FAMILY = 'example/family-board';
const SIZES: [string, number, number][] = [
  ['phone', 390, 844], ['tablet', 820, 1180], ['half-1080p', 960, 950], ['half-1440p', 1280, 1300], ['half-16x10', 1280, 1500],
  ['monitor-5x4', 1280, 1024], ['laptop', 1440, 900], ['desktop', 1920, 1080], ['wide', 2560, 1440],
];

const data = process.env.LEDUNG_DATA_DIR;
if (!data || !path.resolve(data).startsWith(path.join(repo, '.test'))) throw new Error('Set LEDUNG_DATA_DIR to a folder inside this clone\'s .test/.');
const work = path.dirname(path.resolve(data));
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });
const folder = (name: string) => {
  const p = path.join(work, 'projects', name);
  fs.mkdirSync(p, { recursive: true });
  return p;
};

const db = openDatabase(path.join(data, 'ledung.db'));
const store = new Store(db);
const config = parseConfig({
  port: PORT, userName: 'Sam', board: { burstSeconds: 60 },
  projects: [{ name: 'Orchard', runner: 'local', path: folder('Orchard') }, { name: 'Harbour', runner: 'local', path: folder('Harbour') }],
});
const manager = new SessionManager(config, store, (event) => server?.broadcast(event));
const fakes: Record<string, FakeBoard> = { [TEAM]: new FakeBoard(), [FAMILY]: new FakeBoard() };
const boards = manager.attachBoards((r) => {
  const b = new FakeBackend(fakes[r] ?? (fakes[r] = new FakeBoard()), 'sam-test');
  b.pollMs = 500;
  b.people = async () => ({ source: 'collaborators', people: (r === TEAM ? ['alice', 'carol'] : ['bob']).map((id) => ({ id, name: null, avatarUrl: null })), note: null });
  return b;
});
// Orchard's manager, as one that ran before: reachable, so a post is put in its inbox; its wake comes after the burst
// (60 s), past the end of this run, so no Claude session is started.
store.createSession({ id: 'm-orchard', project: 'Orchard', runner: 'local', title: 'Manager: Orchard', parentId: null, permissionMode: 'default', role: 'manager' });
store.updateSession('m-orchard', { claudeSessionId: 'loopback-conversation', status: 'ended' });
new ProjectStore(db).setManager('Orchard', 'm-orchard');
let server: LedungServer | null = new LedungServer({ port: PORT, token: TOKEN, store, manager, webRoot: path.join(repo, 'web', 'dist') });
await server.listen();

const api = async (method: string, route: string, body?: unknown) => {
  const res = await fetch(`${ORIGIN}/api/${route}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Cookie: `ledung_auth=${TOKEN}`, Origin: ORIGIN, 'Content-Type': 'application/json' },
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
};

try {
  // The page's Save: two boards for Orchard, each with its own allowlist; the team board's front desk.
  const saved = await api('POST', 'board-projects/Orchard', { boards: [
    { enabled: true, repo: TEAM, allow: ['alice', 'carol'], channels: ['#ops'], frontDesk: true },
    { enabled: true, repo: FAMILY, allow: ['bob'], channels: [], frontDesk: false },
  ] });
  check(saved.status === 200 && saved.json.boards?.length === 2, 'the page saves two boards for one project', JSON.stringify(saved.json?.boards?.map((b: { repo: string }) => b.repo)));
  boards.start();
  await until(() => boards.status().boards.every((b) => b.state === 'ok'), 'both boards polled');
  check(boards.polled().sort().join() === [FAMILY, TEAM].join(), 'each board repo has its poller', boards.polled().join(', '));

  // A post to Orchard on each board, and bob on the team board, where only the family board allows him.
  fakes[TEAM]!.add('alice', null, withHeader(['@sam-test/Orchard'], 'Their Project', 'Release notes for the team'), 'Team release');
  fakes[FAMILY]!.add('bob', null, withHeader(['@sam-test/Orchard'], 'Home', 'Dinner on Sunday?'), 'Sunday');
  fakes[TEAM]!.add('bob', null, withHeader(['@sam-test/Orchard'], 'Home', 'Wrong board'), 'Not here');
  const threads = await until(async () => {
    const t = (await api('GET', 'board-threads')).json.threads as { repo: string; title: string; projects: string[]; dropped: number }[];
    return t.length >= 3 ? t : null;
  }, 'the three threads in the Board view');
  const shown = (repoName: string, title: string) => threads.find((t) => t.repo === repoName && t.title === title);
  check(!!shown(TEAM, 'Team release')?.projects.includes('Orchard'), 'the team board\'s post is shown under the team board, delivered to Orchard');
  check(!!shown(FAMILY, 'Sunday')?.projects.includes('Orchard'), 'the family board\'s post is shown under the family board, delivered to Orchard');
  const wrong = threads.find((t) => t.repo === TEAM && t.dropped === 1);
  check(!!wrong && !wrong.projects.includes('Orchard'), 'bob on the team board is dropped: only the family board allows him');

  const inbox = (db.prepare("SELECT text FROM inbox WHERE session_id = 'm-orchard' ORDER BY id").all() as { text: string }[]).map((r) => r.text);
  check(inbox.some((t) => t.startsWith(`Board message on board ${TEAM} in thread 1 "Team release"`)), 'the manager gets the team post marked with its board');
  check(inbox.some((t) => t.startsWith(`Board message on board ${FAMILY} in thread 1 "Sunday"`) && t.includes(`board: "${FAMILY}"`)), 'the family post is marked too, with the board to reply on');
  check(!inbox.some((t) => t.includes('Wrong board')), 'the dropped post never reaches the manager');
  const exercised = fs.readFileSync(path.join(data, 'exercised.log'), 'utf8');
  check(/EXERCISED #755 /.test(exercised), 'the EXERCISED #755 line is in the data folder\'s exercised.log', exercised.split('\n').find((l) => l.includes('#755')) ?? 'none');
  const status = (await api('GET', 'board')).json;
  check(status.projects.Orchard.boards.map((b: { repo: string; frontDesk: boolean }) => `${b.repo}:${b.frontDesk}`).join() === `${TEAM}:true,${FAMILY}:false`, 'the page sees both boards, each with its own front desk');
  const people = (await api('GET', `board-projects/Orchard/people?repo=${encodeURIComponent(FAMILY)}`)).json;
  check(people.people.map((p: { id: string }) => p.id).join() === 'bob', "each board's allowlist picker reads that board's people");

  if (process.env.PLAYWRIGHT) await shoot();
} finally {
  boards.stop();
  await server.close();
  server = null;
  db.close();
}
console.log(failed() ? `${failed()} FAIL` : 'all PASS');
process.exit(failed() ? 1 : 0);

/** The project's board settings and the Board view at every sample size, dark; none may scroll sideways. */
async function shoot(): Promise<void> {
  const mod = await import(process.env.PLAYWRIGHT!) as { chromium?: any; default?: { chromium: any } };
  const chromium = mod.chromium ?? mod.default!.chromium;
  const browser = await chromium.launch({ channel: 'chrome' });
  const out = process.env.SHOTS ? path.resolve(process.env.SHOTS) : path.join(work, 'shots');
  fs.mkdirSync(out, { recursive: true });
  try {
    for (const [name, width, height] of SIZES) {
      const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark' });
      const tab = await ctx.newPage();
      // Signed in as the page is: the sign-in link sets the device's cookie.
      await tab.goto(`${ORIGIN}/login?token=${TOKEN}`);
      const errors: string[] = [];
      // A failed request is named by its route. Routes of parts this server leaves out (no updater, relay or usage
      // publisher is attached here) are listed apart; a board route that fails is a FAIL.
      const missing = new Set<string>();
      tab.on('response', (r: any) => { if (r.status() >= 400) missing.add(`${r.status()} ${new URL(r.url()).pathname}`); });
      tab.on('console', (m: any) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) errors.push(m.text()); });
      for (const [view, hash, ready] of [['settings', '#/ps/Orchard/board', 'text=Add another board'], ['board', '#/board', `text=Sunday`]] as const) {
        await tab.goto(`${ORIGIN}/${hash}`);
        await tab.waitForSelector(ready, { timeout: 15_000 });
        await tab.waitForTimeout(500);
        const sideways = await tab.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
        await tab.screenshot({ path: path.join(out, `${view}-${name}.png`), fullPage: true });
        check(!sideways, `${view} at ${name} ${width}x${height} does not scroll sideways`);
        if (view === 'settings') {
          // The settings panel scrolls inside its own box: a second shot at its end shows the second board and Add.
          await tab.locator('text=Add another board').scrollIntoViewIfNeeded();
          await tab.waitForTimeout(300);
          await tab.screenshot({ path: path.join(out, `settings-end-${name}.png`) });
        }
      }
      check(!errors.length, `no console errors at ${name}`, errors.join(' | '));
      const board = [...missing].filter((m) => /\/api\/board/.test(m));
      check(!board.length, `no board request fails at ${name}`, board.join(', '));
      if (missing.size) console.log(`      (other failed requests at ${name}: ${[...missing].join(', ')})`);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
}
