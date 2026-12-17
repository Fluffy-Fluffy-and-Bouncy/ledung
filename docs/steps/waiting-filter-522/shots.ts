// Shots for the #522 design (docs/steps/waiting-filter-522.md): today's Waiting for you filter, and mock-ups of the
// options drawn over the real page, on a throwaway Ledung with nine stand-in projects. Dark mode, 390 × 844 and
// 1280 × 800. The sessions run a stand-in for Claude Code; the open questions are written straight into the throwaway
// database while its Ledung is stopped, so nothing reaches Anthropic. Not a test: the mock-ups only change the DOM.
//
//   PLAYWRIGHT=/path/to/playwright-core [LEDUNG_TEST_PORT=4394] node docs/steps/waiting-filter-522/shots.ts
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Page, repo, until } from '../../../test/loopback/linked-pair.ts';

const PORT = Number(process.env.LEDUNG_TEST_PORT ?? 4394);
const work = path.join(repo, '.test', 'waiting-filter-522');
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

    // A mock-up: the real filter hidden, a stand-in drawn in its place, styled with the page's own variables.
    const MOCK_CSS = `
      .desk-head .filter { display: none !important; }
      .mock { display: flex; flex-wrap: wrap; gap: 0.3rem; align-items: center; }
      .mock .chip2 { display: inline-flex; align-items: center; gap: 0.35rem; border: 1px solid var(--border); border-radius: 999px; padding: 0.15rem 0.65rem; font-size: 0.85em; background: var(--panel); color: var(--text); white-space: nowrap; min-height: 30px; }
      .mock .chip2 b { font-variant-numeric: tabular-nums; min-width: 1ch; text-align: right; }
      .mock .chip2.lit { border-color: var(--accent); background: var(--accent); color: var(--accent-text); }
      .mock .chip2.dim { opacity: 0.5; }
      .mock .chip2.dim s { text-decoration-thickness: 1px; }
      .mock .chip2 .box { display: inline-grid; place-items: center; width: 1.1em; height: 1.1em; border: 1px solid var(--muted); border-radius: 3px; font-size: 0.75em; }
      .mock .chip2.ghost { border-style: dashed; color: var(--muted); }
      .mock .menu { position: absolute; z-index: 50; right: 1rem; top: 100%; margin-top: 0.3rem; background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 0.4rem 0; box-shadow: 0 6px 24px rgba(0,0,0,0.5); min-width: 15rem; }
      .mock .menu .mh { padding: 0.2rem 0.9rem 0.4rem; font-size: 0.8em; color: var(--muted); }
      .mock .menu label { display: flex; align-items: center; gap: 0.6rem; padding: 0.45rem 0.9rem; font-size: 0.9em; min-height: 36px; }
      .mock .menu label b { margin-left: auto; font-variant-numeric: tabular-nums; color: var(--muted); }
      .mock-sheet { position: fixed; inset: auto 0 0 0; z-index: 60; background: var(--panel); border-top: 1px solid var(--border); border-radius: 14px 14px 0 0; padding: 0.6rem 0 1rem; box-shadow: 0 -8px 30px rgba(0,0,0,0.6); }
      .mock-sheet .grab { width: 40px; height: 4px; border-radius: 2px; background: var(--border); margin: 0 auto 0.6rem; }
      .mock-sheet .row { display: flex; align-items: center; gap: 0.7rem; padding: 0 1rem; min-height: 46px; border-bottom: 1px solid var(--border); }
      .mock-sheet .row.lit { color: var(--accent); font-weight: 600; }
      .mock-sheet .row b { margin-left: auto; font-variant-numeric: tabular-nums; }
      .mock-sheet .row .eye { color: var(--muted); font-size: 0.85em; width: 4.5rem; text-align: right; }
      .mock-shade { position: fixed; inset: 0; z-index: 55; background: rgba(0,0,0,0.45); }
      .desk-head { position: relative; }
      .mock > * { flex-shrink: 0; }
      .mock-undo { flex-basis: 100%; font-size: 0.8em; color: var(--muted); }
      .mock-undo u { color: var(--accent); }
      @media (max-width: 760px) {
        .mock.scroll { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; mask-image: linear-gradient(to right, #000 85%, transparent); }
        .mock .chip2 { min-height: 40px; }
        .desk-head .head-main { flex-wrap: nowrap; flex-direction: column; align-items: stretch; gap: 0.35rem; }
        .desk-head .head-controls { margin-left: 0; min-width: 0; }
        .desk-head .head-text { display: flex; align-items: baseline; gap: 0.6rem; }
        .desk-head .head-text h2 { white-space: nowrap; }
        .desk-head .head-text .muted { white-space: nowrap; }
      }`;
    interface Mock { kind: 'a' | 'b' | 'c' | 'picker' | 'waiting'; lit?: string; hidden?: string[]; menu?: boolean; sheet?: boolean; undo?: string; phone: boolean }
    const mock = async (tab: Tab, m: Mock) => {
      await tab.evaluate(({ m, projects, css }: { m: Mock; projects: [string, number][]; css: string }) => {
        document.querySelector('#mock-css')?.remove();
        document.querySelector('.mock')?.remove();
        document.querySelector('.mock-undo')?.remove();
        document.querySelector('.mock-sheet')?.remove();
        document.querySelector('.mock-shade')?.remove();
        const style = Object.assign(document.createElement('style'), { id: 'mock-css', textContent: css });
        document.head.append(style);
        const hidden = new Set(m.hidden ?? []);
        const total = projects.filter(([p]) => !hidden.has(p)).reduce((s, [, c]) => s + c, 0);
        const chip = (label: string, count: number | null, cls = '', box = '') =>
          `<span class="chip2 ${cls}">${box}${label}${count === null ? '' : ` <b>${count}</b>`}</span>`;
        let html = '';
        const all = !m.lit;
        if (m.kind === 'a' || m.kind === 'waiting') {
          html += chip('All', total, all ? 'lit' : '');
          for (const [p, c] of projects) {
            if (m.kind === 'waiting' && m.phone && c === 0 && m.lit !== p) continue;
            html += chip(hidden.has(p) ? `<s>${p}</s>` : p, c, m.lit === p ? 'lit' : hidden.has(p) ? 'dim' : '');
          }
          if (m.kind === 'waiting' && m.phone) html += chip(`+${projects.filter(([p, c]) => c === 0 && m.lit !== p).length}`, null, 'ghost');
          html += chip('⋯ Hide…', null, 'ghost');
        } else if (m.kind === 'c') {
          // C: no extra control; a long-press (right-click) hides, said on a line with Undo.
          html += `<span class="seg-control" role="group"><button class="${all ? '' : 'on'}">One project</button><button class="${all ? 'on' : ''}">All</button></span>`;
          for (const [p, c] of projects) html += chip(hidden.has(p) ? `<s>${p}</s>` : p, c, m.lit === p ? 'lit' : hidden.has(p) ? 'dim' : '');
        } else if (m.kind === 'b') {
          html += `<span class="seg-control" role="group"><button class="${all ? '' : 'on'}">One project</button><button class="${all ? 'on' : ''}">All</button></span>`;
          for (const [p, c] of projects) html += chip(p, c, m.lit === p ? 'lit' : hidden.has(p) ? 'dim' : '', all ? `<span class="box">${hidden.has(p) ? '' : '✓'}</span>` : '');
        } else {
          const label = m.lit ? `${m.lit} · ${projects.find(([p]) => p === m.lit)![1]}` : `All projects · ${total}`;
          html += chip(`${label} ▾`, null, 'lit');
          if (hidden.size) html += `<span class="muted" style="font-size:0.8em">${hidden.size} hidden</span>`;
        }
        const box = document.createElement('div');
        // P3 wraps: fewer chips, but no sideways row.
        box.className = `mock${m.phone && m.kind !== 'picker' && m.kind !== 'waiting' ? ' scroll' : ''}`;
        box.innerHTML = html;
        if (m.menu) {
          const menu = document.createElement('div');
          menu.className = 'menu';
          menu.innerHTML = '<div class="mh">Shown in All</div>' + projects.map(([p, c]) => `<label><input type="checkbox" ${hidden.has(p) ? '' : 'checked'}> ${p} <b>${c}</b></label>`).join('');
          box.append(menu);
        }
        document.querySelector('.desk-head .head-controls')!.append(box);
        // The lit chip is scrolled into view in the sideways row.
        const lit = box.querySelector('.chip2.lit') as HTMLElement | null;
        if (lit && box.classList.contains('scroll')) box.scrollLeft = lit.offsetLeft - box.offsetLeft - 40;
        if (m.undo) {
          // C's line under the row, after a long-press hid a project.
          const undo = Object.assign(document.createElement('div'), { className: 'mock-undo' });
          undo.innerHTML = `${m.undo} hidden from All · <u>Undo</u>`;
          box.after(undo);
        }
        if (m.sheet && !m.phone) {
          // P2 on a wide screen: the same list as a menu under the button.
          const menu = document.createElement('div');
          menu.className = 'menu';
          menu.innerHTML = `<label style="font-weight:600;color:var(--accent)">All projects <b>${total}</b></label>` +
            projects.map(([p, c]) => `<label style="${hidden.has(p) ? 'opacity:.55' : ''}">${p} <b>${c}</b><span class="muted" style="font-size:.8em;width:3.5rem;text-align:right">${hidden.has(p) ? 'Hidden' : 'Hide'}</span></label>`).join('');
          box.style.position = 'relative';
          box.append(menu);
        }
        if (m.sheet && m.phone) {
          const shade = Object.assign(document.createElement('div'), { className: 'mock-shade' });
          const sheet = document.createElement('div');
          sheet.className = 'mock-sheet';
          sheet.innerHTML = '<div class="grab"></div>' +
            `<div class="row ${all ? 'lit' : ''}">All projects <b>${total}</b><span class="eye"></span></div>` +
            projects.map(([p, c]) => `<div class="row ${m.lit === p ? 'lit' : ''}" style="${hidden.has(p) ? 'opacity:.55' : ''}">${p} <b>${c}</b><span class="eye">${hidden.has(p) ? 'Hidden' : 'Hide'}</span></div>`).join('');
          document.body.append(shade, sheet);
        }
      }, { m, projects: PROJECTS, css: MOCK_CSS });
    };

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
      const phone = width < 500;
      const tab = await open(width, height);
      const w = String(width);
      await shot(tab, `before-${w}`);
      // Click rule A (chips a choice of one, All a chip, hiding in ⋯ Hide…) with phone filter P1 (one sideways row).
      await mock(tab, { kind: 'a', phone });
      await shot(tab, `A-P1-${w}`);
      await mock(tab, { kind: 'a', phone, lit: 'Quarry' });
      await shot(tab, `A-P1-one-project-${w}`);
      await mock(tab, { kind: 'a', phone, hidden: ['Willow'], menu: true });
      await shot(tab, `A-hide-menu-${w}`);
      // B: the switch kept, a name click shows only it, the ✓ box hides.
      await mock(tab, { kind: 'b', phone, hidden: ['Willow'] });
      await shot(tab, `B-P1-${w}`);
      // C: a long-press or right-click hides, with Undo.
      await mock(tab, { kind: 'c', phone, hidden: ['Willow'], undo: 'Willow' });
      await shot(tab, `C-P1-${w}`);
      // P2: one picker button, the list in a sheet (phone) or a menu (wide).
      await mock(tab, { kind: 'picker', phone, hidden: ['Willow'] });
      await shot(tab, `A-P2-${w}`);
      await mock(tab, { kind: 'picker', phone, hidden: ['Willow'], sheet: true });
      await shot(tab, `A-P2-open-${w}`);
      // P3: only projects with something waiting on the phone, the rest under +N (all of them on a wide screen).
      await mock(tab, { kind: 'waiting', phone });
      await shot(tab, `A-P3-${w}`);
      await tab.context().close();
    }

    // The #322 badge today, and under A: the badge's project lit with the Showing line.
    for (const [width, height] of [[390, 844], [1280, 800]] as const) {
      const tab = await open(width, height);
      if (width < 500) { await tab.goto(`${page.origin}/`); await tab.waitForTimeout(1200); }
      await tab.click(`.badge-button[title*="Thistle"]`);
      await tab.waitForTimeout(800);
      await shot(tab, `badge-before-${width}`);
      await mock(tab, { kind: 'a', phone: width < 500, lit: 'Thistle' });
      await shot(tab, `badge-A-${width}`);
      await tab.context().close();
    }
  } finally {
    await b.close();
    await stop(child);
    fs.writeFileSync(path.join(out, 'measures.txt'), report.join('\n') + '\n');
    console.log(report.join('\n'));
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
