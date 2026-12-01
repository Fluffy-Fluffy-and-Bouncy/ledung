// After shots and a play check for #522 (docs/steps/waiting-filter-522.md): the built filter (click rule A, phone filter
// P1) on a throwaway Ledung with nine stand-in projects, as shots.ts took the before shots. Dark mode, 390 × 844 and
// 1280 × 800. The sessions run a stand-in for Claude Code; the open questions are written straight into the throwaway
// database while its Ledung is stopped, so nothing reaches Anthropic. Not in npm run check: it needs a browser.
//
//   PLAYWRIGHT=/path/to/playwright-core [LEDUNG_TEST_PORT=4394] node docs/steps/waiting-filter-522/after.ts
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Page, repo, until } from '../../../test/loopback/linked-pair.ts';

const PORT = Number(process.env.LEDUNG_TEST_PORT ?? 4394);
// A folder of its own each run: Windows can keep an earlier run's folder locked for a while after it ends.
const work = path.join(repo, '.test', `waiting-filter-522-after-${Date.now()}`);
const out = path.join(repo, 'docs', 'steps', 'waiting-filter-522');
type Tab = any;

/** Nine projects, one long name, counts 0 to 7. */
const PROJECTS: [string, number][] = [
  ['Orchard', 7], ['Lantern', 3], ['Harbor', 0], ['Meadow', 1], ['Copperline Analytics', 2],
  ['Quarry', 5], ['Willow', 1], ['Beacon', 0], ['Thistle', 4],
];
const TITLES = ['Merge the cart fix?', 'Which layout for the settings page?', 'Keep the old export format?', 'Release now or after review?',
  'Rename the field to "due date"?', 'Drop support for the old file names?', 'Approve the schema change?'];
const TIERS = ['Blocks a finished PR', 'Blocks a card from Ready', 'Process', 'Housekeeping'];

async function main(): Promise<void> {
  // The browser first: a bad PLAYWRIGHT path then fails before any Ledung is started.
  const mod = await import(pathToFileURL(process.env.PLAYWRIGHT!).href) as { chromium?: any; default?: { chromium: any } };
  const b = await (mod.chromium ?? mod.default!.chromium).launch();
  fs.rmSync(work, { recursive: true, force: true });
  const data = path.join(work, 'data');
  fs.mkdirSync(data, { recursive: true });
  const sdk = JSON.parse(fs.readFileSync(path.join(repo, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'package.json'), 'utf8')) as { claudeCodeVersion: string };
  const fake = path.join(work, 'fake-claude.mjs');
  fs.writeFileSync(fake, [
    "const a = process.argv.slice(2).join(' ');",
    `if (a.includes('--version')) { console.log('${sdk.claudeCodeVersion} (Claude Code)'); process.exit(0); }`,
    "if (a.includes('auth status')) { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' })); process.exit(0); }",
    "const id = 'msg_fake_' + process.pid + '_' + Date.now();",
    `console.log(JSON.stringify({ type: 'assistant', parent_tool_use_id: null, session_id: 'fake', message: { id, model: 'claude-haiku-4-5', role: 'assistant', content: [{ type: 'text', text: 'Asked you.' }], usage: { input_tokens: 10, output_tokens: 10 } } }));`,
    `console.log(JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, is_error: false, result: 'ok', session_id: 'fake', modelUsage: { 'claude-haiku-4-5': { contextWindow: 200000 } } }));`,
    'setInterval(() => {}, 1 << 30);',
    '',
  ].join('\n'));
  // On Windows a .mjs can't be run as a program: a .cmd runs it (as test/loopback/workflow-nudges.ts does).
  const program = process.platform === 'win32' ? path.join(work, 'claude.cmd') : fake;
  if (process.platform === 'win32') fs.writeFileSync(program, '@ECHO off\r\nnode "%~dp0\\fake-claude.mjs" %*\r\n');
  const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-522-')));
  for (const [p] of PROJECTS) fs.mkdirSync(path.join(real, 'projects', p), { recursive: true });
  fs.writeFileSync(path.join(work, 'config.json'), JSON.stringify({ port: PORT, userName: 'Simon', remoteControl: false, claudeExecutable: program, browseRoots: [real], projects: [] }, null, 2));

  let log = '';
  const start = async (): Promise<ChildProcess> => {
    log = '';
    const child = spawn(process.execPath, [path.join(repo, 'src', 'main.ts'), '--no-open'], {
      cwd: work, env: { ...process.env, LEDUNG_CONFIG: path.join(work, 'config.json'), LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const s of [child.stdout!, child.stderr!]) s.on('data', (d: Buffer) => { log += d.toString(); });
    await until(() => log.includes('Ledung is running at'), `the Ledung on ${PORT}`);
    return child;
  };
  const stop = async (c: ChildProcess) => { c.kill(); await until(() => c.exitCode !== null || c.signalCode !== null, 'Ledung to stop'); };

  let child = await start();
  const page = new Page(PORT, data);
  await page.open();
  // Past the first start's welcome: "Set up by hand instead", as test/loopback/drops.ts does.
  await page.api('POST', 'setup', { action: 'leave' });
  const sessions: Record<string, string> = {};
  for (const [p] of PROJECTS) {
    const r = await page.api('POST', 'projects', { name: p, runner: 'local', path: path.join(real, 'projects', p) });
    if (r.status !== 200) throw new Error(`add ${p}: ${r.status} ${JSON.stringify(r.json)}`);
    sessions[p] = (await page.api('POST', 'sessions', { project: p, text: 'Go.' })).json.id;
  }
  await new Promise((r) => setTimeout(r, 4000));
  page.ws?.close();
  await stop(child);

  // The open questions, straight into the throwaway database.
  const db = new DatabaseSync(path.join(data, 'ledung.db'));
  const insert = db.prepare("INSERT INTO questions (session_id, asked_at, question, options, addressed_to, status, details) VALUES (?, ?, ?, NULL, 'user', 'open', ?)");
  let n = 0;
  for (const [p, count] of PROJECTS) for (let i = 0; i < count; i++, n++) {
    const title = TITLES[(n + i) % TITLES.length]!;
    insert.run(sessions[p]!, Date.now() - (60 - n) * 60_000, title,
      JSON.stringify({ title, tier: TIERS[n % TIERS.length], issue: `The ${p} work needs a decision before it can go on: ${title.toLowerCase()}` }));
  }
  db.close();

  child = await start();
  const report: string[] = [];
  try {
    const open = async (width: number, height: number): Promise<Tab> => {
      const ctx = await b.newContext({ viewport: { width, height }, colorScheme: 'dark', deviceScaleFactor: width < 500 ? 2 : 1, hasTouch: width < 500, isMobile: width < 500 });
      const tab = await ctx.newPage();
      await tab.goto(`${page.origin}/login?token=${page.token}`);
      await tab.goto(`${page.origin}/#/waiting`);
      await tab.waitForSelector('.desk-head .filter').catch(async (e: Error) => { await tab.screenshot({ path: path.join(work, 'debug.png') }); fs.writeFileSync(path.join(work, 'debug.html'), await tab.content()); throw e; });
      await tab.waitForTimeout(1200);
      return tab;
    };
    /** How much of the screen the header takes, and whether the first question shows. */
    const measure = async (tab: Tab, name: string) => {
      const m = await tab.evaluate(() => {
        const head = document.querySelector('.desk-head')?.getBoundingClientRect() ?? { bottom: -1 };
        const row = document.querySelector('.qrow')?.getBoundingClientRect();
        return { head: Math.round(head.bottom), vh: innerHeight, row: row ? Math.round(row.top) : null, rowBottom: row ? Math.round(row.bottom) : null };
      });
      report.push(`${name}: header ends at ${m.head} px of ${m.vh} (${Math.round((m.head / m.vh) * 100)}%); first question ${m.row === null ? 'none' : `from ${m.row} to ${m.rowBottom} px${m.rowBottom! <= m.vh ? ', in view' : ', NOT fully in view'}`}`);
    };
    const shot = async (tab: Tab, name: string) => {
      await tab.waitForTimeout(250);
      await measure(tab, name);
      await tab.screenshot({ path: path.join(out, `${name}.png`) });
    };

    const rowsOf = async (tab: Tab): Promise<string[]> => tab.evaluate(() => [...new Set([...document.querySelectorAll('.qrow .border-label')].map((e) => (e.textContent ?? '').split(' - ').pop()!))]);
    const chips = async (tab: Tab): Promise<string> => tab.evaluate(() => [...document.querySelectorAll('.projs .proj')]
      .map((e) => `${e.classList.contains('on') ? '*' : ''}${e.classList.contains('hidden') ? '~' : ''}${(e.textContent ?? '').replace(/\s+/g, ' ').trim()}`).join(' | '));
    const check = (ok: boolean, what: string) => { report.push(`${ok ? 'OK  ' : 'FAIL'} ${what}`); if (!ok) process.exitCode = 1; };
    const chip = (tab: Tab, name: string) => tab.locator('.projs .proj', { hasText: new RegExp(`^${name} `) }).first();
    const only = async (tab: Tab, name: string) => JSON.stringify(await rowsOf(tab)) === JSON.stringify([name]);

    {
      // The first start's two banners, answered once as a person would: no Desktop icon, usage counting OK.
      const tab = await open(1280, 800);
      for (const text of ['No', 'OK']) {
        const btn = tab.locator('button', { hasText: new RegExp(`^${text}$`) }).first();
        if (await btn.count()) { await btn.click(); await tab.waitForTimeout(500); }
      }
      await tab.context().close();
    }

    for (const [width, height] of [[390, 844], [1280, 800]] as const) {
      const w = String(width);
      const tab = await open(width, height);
      report.push(`-- ${w} px: ${await chips(tab)}`);
      await shot(tab, `after-${w}`);
      check((await rowsOf(tab)).length > 1, `${w}: All shows several projects (${(await rowsOf(tab)).join(', ')})`);
      // One click on a project shows only it.
      await chip(tab, 'Quarry').click();
      await tab.waitForTimeout(300);
      check(await only(tab, 'Quarry'), `${w}: one click on Quarry shows only Quarry (${(await rowsOf(tab)).join(', ')})`);
      await shot(tab, `after-one-project-${w}`);
      // Again on the lit chip: nothing changes.
      await chip(tab, 'Quarry').click();
      await tab.waitForTimeout(200);
      check(await only(tab, 'Quarry'), `${w}: a second click on Quarry changes nothing`);
      // Hide Willow from All in the menu; the menu stays open for more ticks, then closes on a click outside.
      await tab.click('.proj.hide-open');
      await tab.locator('.hide-menu label', { hasText: 'Willow' }).click();
      await tab.waitForTimeout(200);
      await shot(tab, `after-hide-menu-${w}`);
      check(await tab.locator('.hide-menu').count() === 1, `${w}: the Hide menu stays open after a tick`);
      check(await only(tab, 'Quarry'), `${w}: hiding Willow leaves Quarry shown alone`);
      await tab.mouse.click(Math.round(width / 2), height - 30);
      await tab.waitForTimeout(200);
      check(await tab.locator('.hide-menu').count() === 0, `${w}: a click outside closes the Hide menu`);
      if (await tab.locator('.queue-view').count() === 0) { await tab.goBack(); await tab.waitForTimeout(500); }
      // All brings back everything but Willow, with Willow's chip dimmed and its count kept.
      await chip(tab, 'All').click();
      await tab.waitForTimeout(300);
      const all = await rowsOf(tab);
      check(all.length > 1 && !all.includes('Willow'), `${w}: All shows every project but the hidden Willow (${all.join(', ')})`);
      const now = await chips(tab);
      check(/~Willow 1/.test(now), `${w}: Willow's chip is dimmed with its count (${now})`);
      await shot(tab, `after-hidden-${w}`);
      // A hidden project can still be shown alone.
      await chip(tab, 'Willow').click();
      await tab.waitForTimeout(300);
      check(await only(tab, 'Willow'), `${w}: a click on hidden Willow shows it alone`);
      // Escape closes the menu, not the view.
      await tab.click('.proj.hide-open');
      await tab.keyboard.press('Escape');
      await tab.waitForTimeout(200);
      check(await tab.locator('.hide-menu').count() === 0 && await tab.locator('.queue-view').count() === 1, `${w}: Escape closes the Hide menu and keeps the view`);
      // Willow back in All, and All shown, for the next part.
      await tab.click('.proj.hide-open');
      await tab.locator('.hide-menu label', { hasText: 'Willow' }).click();
      await tab.keyboard.press('Escape');
      await chip(tab, 'All').click();
      await tab.waitForTimeout(200);
      // A count going from 9 to 10 moves nothing: the chip is as wide with "10" written in.
      const widths = await tab.evaluate(() => {
        const b = document.querySelectorAll<HTMLElement>('.projs .proj b')[1]!;
        const chipOf = b.parentElement!;
        const was = b.textContent;
        b.textContent = '9'; const nine = chipOf.getBoundingClientRect().width;
        b.textContent = '10'; const ten = chipOf.getBoundingClientRect().width;
        b.textContent = was;
        return { nine, ten };
      });
      check(widths.nine === widths.ten, `${w}: a chip is as wide with 9 as with 10 (${widths.nine} / ${widths.ten} px)`);
      if (width < 500) {
        const row = await tab.evaluate(() => {
          const r = document.querySelector<HTMLElement>('.projs')!;
          return { tops: new Set([...r.children].map((c) => Math.round(c.getBoundingClientRect().top))).size, scrolls: r.scrollWidth > r.clientWidth, cls: r.className };
        });
        check(row.tops === 1 && row.scrolls, `${w}: the chips are one row that scrolls sideways (${row.cls})`);
      }
      await tab.context().close();
    }

    // The #322 badge: its project lit, the Showing line and Show all as before.
    for (const [width, height] of [[390, 844], [1280, 800]] as const) {
      const tab = await open(width, height);
      if (width < 500) { await tab.goto(`${page.origin}/`); await tab.waitForTimeout(1200); }
      await tab.click(`.badge-button[title*="Thistle"]`);
      await tab.waitForTimeout(800);
      await shot(tab, `after-badge-${width}`);
      const line = (await tab.locator('.focus-line').textContent().catch(() => '')) ?? '';
      check(/Showing: Thistle/.test(line) && await only(tab, 'Thistle') && /\*Thistle/.test(await chips(tab)), `${width}: a badge opens Thistle lit with "${line.trim()}"`);
      await tab.locator('.focus-line button', { hasText: 'Show all' }).click();
      await tab.waitForTimeout(300);
      check((await rowsOf(tab)).length > 1 && await tab.locator('.focus-line').count() === 0 && /\*All/.test(await chips(tab)), `${width}: Show all goes back to All`);
      await tab.context().close();
    }
  } finally {
    await b.close();
    await stop(child);
    fs.writeFileSync(path.join(out, 'after-measures.txt'), report.join('\n') + '\n');
    console.log(report.join('\n'));
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
