// Loopback for issue #837 (Waiting for you is aligned left): a throwaway Ledung with one question of each kind already
// in its database, and a real browser that measures where the content of every page of the view starts. Each page, and
// the answer bar, must start where the list does, with the sidebar shown and hidden. Not in CI (it needs a browser);
// it starts no session, so it uses no plan.
//
//   PLAYWRIGHT=/path/to/playwright-core [CHROMIUM=/path/to/chrome] [SHOTS=<folder>] [LEDUNG_TEST_PORT=4396] node test/loopback/waiting-left-edge.ts
//
// Needs `npm run build` first. Exit code 1 on any FAIL. Two runs with different SHOTS folders give the same pictures
// where nothing moved: the questions' times are fixed.
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { check, failed, Page, repo, until } from './linked-pair.ts';
import { removeTemp } from '../temp.ts';
import { parseProject } from '../../src/config.ts';
import { flowPlaces, readFlowView } from '../../src/sessions/flow-files.ts';
import { buildProposal, ProposalStore } from '../../src/sessions/flow-propose.ts';
import type { QuestionDetails } from '../../src/shared/questions.ts';
import { databaseFile, openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';

const work = path.join(repo, '.test', 'waiting-left-edge');
const data = path.join(work, 'data');
const project = path.join(work, 'orchard');
const PORT = Number(process.env.LEDUNG_TEST_PORT ?? 4396);
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : null;
const SIZES = [[390, 844], [820, 1180], [960, 950], [1280, 1300], [1280, 1500], [1280, 1024], [1440, 900], [1920, 1080], [2560, 1440]] as const;

/** One question of each kind; the pages to open, by name. */
async function seed(): Promise<Record<string, number | null>> {
  process.env.LEDUNG_DATA_DIR = data;
  const db = openDatabase(databaseFile());
  const store = new Store(db);
  store.createSession({ id: 'mgr', project: 'Orchard', runner: 'local', title: 'Manager: Orchard', parentId: null, permissionMode: 'default', role: 'manager' });
  store.updateSession('mgr', { status: 'ended', endedAt: Date.now() });
  const ask = (details: QuestionDetails, shotFiles: string[] = []) => store.createQuestion({
    sessionId: 'mgr', question: details.title!, options: null, addressedTo: 'user', details,
    shots: shotFiles.map((file) => ({ path: file, group: 'Shop page', lookFor: 'The basket is in view', doneWhen: null, facts: ['1280 px'], opinions: [] })),
  }).id;
  const options = [{ key: 'a', text: '**Tonight**: while nobody is shopping.', cost: '10 min' }, { key: 'b', text: '**Tomorrow**, after the stock count.' }];
  const opinions = [{ who: 'Manager', pick: 'a', why: 'Fewest people notice.' }];
  const review = { solving: 'The basket lost its items after a reload.', done: 'The basket is kept until it is paid or emptied.' };
  const pages: Record<string, number | null> = { list: null };
  pages.question = ask({ title: 'When does the new shop go live?', issue: 'The build is done and reviewed.', tier: 'Process', options, opinions, evidence: 'All tests pass.' });
  pages.review = ask({ title: 'The basket survives a reload', tier: 'Blocks a finished PR', refs: ['#12'], review });
  pages.screenshots = ask({ title: 'Does the shop page look right?', tier: 'Process', v: 2 }, ['shop.png', 'basket.png']);
  pages.decisions = ask({ title: 'Two things about the shop', issue: 'Both wait for you.', tier: 'Process', decisions: [{ key: 'when', title: 'When?', options, opinions }, { key: 'who', title: 'Who tells the customers?', options: [{ key: 'a', text: '**The shop**' }, { key: 'b', text: '**Nobody**' }] }] });
  const view = await readFlowView('Orchard', flowPlaces(parseProject({ name: 'Orchard', runner: 'local', path: project }), undefined));
  const proposals = new ProposalStore(db);
  const proposal = proposals.create('Orchard', 'mgr', await buildProposal(view, [{ file: 'rules.md', text: `${view.rules ?? ''}\nNo work on Sundays.\n` }], 'No work on Sundays.'));
  pages.proposal = ask({ title: 'Workflow change: no work on Sundays', tier: 'Process', flowProposal: proposal.id, review });
  proposals.setQuestion(proposal.id, pages.proposal);
  pages.answered = ask({ title: 'Which colour is the sign?', issue: 'Green or red.', tier: 'Process', options });
  store.answerQuestion(pages.answered, 'a — Tonight', 'user');
  pages.withdrawn = ask({ title: 'Is the old shop still needed?', issue: 'Nobody uses it.', tier: 'Process', options });
  store.withdrawQuestion(pages.withdrawn, 'Settled without you.');
  // Ledung's own questions (permissions, orders, refused calls) have a page of their own; answered, so a start keeps it.
  pages.permission = store.createQuestion({ sessionId: 'mgr', question: 'May I run "ls"?', options: ['Allow once', 'Deny'], addressedTo: 'user', aboutRequest: 'r1' }).id;
  store.answerQuestion(pages.permission, 'Allow once', 'user');
  pages.missing = 9999;
  // Confirmed by the answered question, and nothing left to do about it: the folded line at the end of the list.
  store.addOrder({ managerId: 'mgr', sessionId: 'mgr', command: 'bash deploy.sh', match: 'exact', until: 'done', source: { kind: 'question', questionId: pages.answered }, words: 'Confirm order', wordsAt: 1766574000000, createdAt: 1766574000000, awaySince: null }, 'open');
  db.exec('UPDATE questions SET asked_at = 1766570400000 + id, answered_at = CASE WHEN answered_at IS NULL THEN NULL ELSE 1766574000000 + id END');
  db.close();
  return pages;
}

/** Where the column's content starts, the blocks in it that start elsewhere, and the answer bar's edges. */
const edges = (tab: any) => tab.evaluate(() => {
  const column = document.querySelector('.desk > .desk-body, .desk > .req')!;
  const box = column.getBoundingClientRect();
  const style = getComputedStyle(column);
  const left = box.left + parseFloat(style.paddingLeft);
  const right = box.right - parseFloat(style.paddingRight);
  const blocks = column.matches('.req') ? [...column.querySelector('.req-blocks')!.children] : [...column.children];
  const bar = document.querySelector('.req-bar-card')?.getBoundingClientRect();
  return {
    pane: document.querySelector('.desk')!.getBoundingClientRect().left,
    column: box.left, left, right,
    blocks: blocks.filter((e) => e.getClientRects().length).map((e) => ({ what: String(e.className), left: e.getBoundingClientRect().left })),
    bar: bar ? { left: bar.left, right: bar.right } : null,
    past: document.documentElement.scrollWidth > innerWidth || [...column.querySelectorAll('.req-bar-card, .req-block, .opt, .qhead')].some((e) => e.getBoundingClientRect().right > innerWidth),
  };
}) as Promise<{ pane: number; column: number; left: number; right: number; blocks: { what: string; left: number }[]; bar: { left: number; right: number } | null; past: boolean }>;
const same = (a: number, b: number) => Math.abs(a - b) < 0.5;

/** Opens each page at every size, the list first: the others are measured against it. */
async function measure(b: any, page: Page, pages: Record<string, number | null>): Promise<void> {
  for (const [width, height] of SIZES) {
    // The sidebar can only be hidden where there is room for it beside the view.
    for (const sidebar of width > 760 ? ['shown', 'hidden'] : ['shown']) {
      const ctx = await b.newContext({ viewport: { width, height }, colorScheme: 'dark' });
      await ctx.addInitScript((v: string) => localStorage.setItem('ledung.waitingSidebar', v), sidebar);
      const at = `${width}x${height}, sidebar ${sidebar}`;
      let list = 0;
      for (const [name, id] of Object.entries(pages)) {
        const tab = await ctx.newPage();
        await tab.goto(`${page.origin}/login?token=${page.token}`);
        await tab.goto(`${page.origin}/#/waiting${id === null ? '' : `/q/${id}`}`);
        await tab.waitForSelector('.desk > .desk-body, .desk > .req');
        if (name === 'proposal') await tab.waitForSelector('.proposal');
        if (name === 'empty') {
          await tab.waitForSelector('.empty-box');
          await tab.click('.orders-fold > summary');
        }
        if (name === 'permission') await tab.waitForSelector('.desk-body > .qhead');
        await tab.waitForTimeout(300);
        const e = await edges(tab);
        const drawn = await tab.evaluate(() => ({ req: !!document.querySelector('.desk > .req'), bar: !!document.querySelector('.req-bar-card') }));
        if (id === null) check(e.blocks.some((x) => x.what.includes('orders-fold')), `${name} at ${at}: the folded orders line is drawn`);
        if (['question', 'review', 'screenshots', 'decisions'].includes(name)) check(drawn.req && drawn.bar, `${name} at ${at}: its page and answer bar are drawn`);
        if (id === null) list = e.left;
        check(!e.past, `${name} at ${at}: nothing past the screen's edge`);
        // A phone keeps its own narrower margins and its bar from edge to edge; there every column fills the screen.
        if (width > 760) {
          check(same(e.column, e.pane), `${name} at ${at}: at the pane's left edge`, `${e.column} and ${e.pane}`);
          check(same(e.left, list), `${name} at ${at}: starts where the list does`, `${e.left} and ${list}`);
          const off = e.blocks.filter((x) => !same(x.left, e.left));
          check(e.blocks.length > 0 && !off.length, `${name} at ${at}: every block starts at that edge`, off.length ? JSON.stringify(off) : `${e.blocks.length} blocks`);
          if (e.bar) check(same(e.bar.left, e.left) && same(e.bar.right, e.right), `${name} at ${at}: the answer bar lines up with the blocks`, `${e.bar.left}–${e.bar.right} and ${e.left}–${e.right}`);
        }
        if (shots) await tab.screenshot({ path: path.join(shots, `837-${name}-${width}x${height}${sidebar === 'hidden' ? '-nosidebar' : ''}-dark.png`) });
        await tab.close();
      }
      await ctx.close();
    }
  }
}

async function main(): Promise<void> {
  if (!process.env.PLAYWRIGHT) throw new Error('Set PLAYWRIGHT to a playwright-core folder (and CHROMIUM to a browser, unless its own is installed).');
  removeTemp(work);
  fs.mkdirSync(data, { recursive: true });
  fs.cpSync(path.join(repo, 'test', 'fixtures', 'flow-ledung'), project, { recursive: true });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  for (const f of ['shop.png', 'basket.png']) fs.writeFileSync(path.join(project, f), png);
  fs.writeFileSync(path.join(work, 'config.json'), JSON.stringify({ port: PORT, userName: 'Robin', remoteControl: false, projects: [{ name: 'Orchard', runner: 'local', path: project, model: 'haiku', permissionMode: 'default' }] }, null, 2));
  const pages = await seed();
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const mod = await import(path.join(process.env.PLAYWRIGHT, 'index.js')) as { chromium?: any; default?: { chromium: any } };
  const child: ChildProcess = spawn(process.execPath, [path.join(repo, 'src', 'main.ts'), '--no-open'], {
    cwd: work, env: { ...process.env, LEDUNG_CONFIG: path.join(work, 'config.json'), LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  for (const s of [child.stdout!, child.stderr!]) s.on('data', (d: Buffer) => { out += d.toString(); });
  const page = new Page(PORT, data);
  let b: any = null;
  try {
    await until(() => out.includes('Ledung is running at'), `the Ledung on ${PORT}`).catch((e) => { throw new Error(`${e.message}\n${out}`); });
    b = await (mod.chromium ?? mod.default!.chromium).launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
    await page.open();
    await measure(b, page, pages);
    // Then the same view with nothing waiting: its empty box, and the folded line opened.
    for (const q of (await page.api('GET', 'state')).json.questions as { id: number; status: string }[]) {
      if (q.status === 'open') check((await page.api('POST', `questions/${q.id}/withdraw`, {})).status < 300, `question ${q.id} is withdrawn`);
    }
    await measure(b, page, { empty: null });
  } finally {
    await b?.close();
    child.kill();
  }
  console.log(failed() ? `${failed()} FAIL` : 'all PASS');
  process.exit(failed() ? 1 : 0);
}
await main();
