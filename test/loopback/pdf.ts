// Loopback for issue #913: in real Chrome, a PDF opens from a link in the chat and from a question's evidence, drawn by
// Ledung under the page's own content security policy: its pictures in every kind pdf.js would want WebAssembly for, its
// fonts, scrolling, the page number, zoom, selecting and copying, links, a long one, and the refusals. Not in CI (it
// starts Chrome).
//
//   npm run build && PLAYWRIGHT=<path to playwright-core> node test/loopback/pdf.ts [port, default 4396] [chrome path]
//
// Ledung runs in this process on 127.0.0.1:<port> with its data in .test/pdf/ (never the real folder): one project of
// PDFs made by test/fixtures/pdf/make.ts, one session whose chat links them and one open question. No Claude session
// runs. With ELECTRON=<electron's own program> it is also opened in the desktop app (desktop/main.ts), whose profile is
// in the test's data folder too. Screenshots, in dark mode, go to review-evidence/. Exit 0 when every check holds; each
// prints PASS or FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fonts, line, pdf, pictures, PICTURES, report } from '../fixtures/pdf/make.ts';

const repo = path.resolve(import.meta.dirname, '..', '..');
const work = path.join(repo, '.test', 'pdf');
const shots = path.join(repo, 'review-evidence');
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(path.join(work, 'data'), { recursive: true });
fs.mkdirSync(shots, { recursive: true });
// Before Ledung's modules read them: its data and config here, never the real ones.
process.env.LEDUNG_DATA_DIR = path.join(work, 'data');
process.env.LEDUNG_CONFIG = path.join(work, 'config.json');
const PORT = Number(process.argv[2] ?? 4396);
const CHROME = process.argv[3] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TOKEN = 'b'.repeat(64);
const { chromium, _electron } = (await import(pathToFileURL(path.join(process.env.PLAYWRIGHT!, 'index.mjs')).href)) as any;

const { openDatabase } = await import('../../src/store/database.ts');
const { Store } = await import('../../src/store/store.ts');
const { parseConfig } = await import('../../src/config.ts');
const { SessionManager } = await import('../../src/sessions/manager.ts');
const { LedungServer } = await import('../../src/server/server.ts');
const { refuseRealSignInStores } = await import('../signin-stores.ts');

let failures = 0;
function check(ok: boolean, what: string, got?: unknown): void {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${got === undefined ? '' : ` — ${typeof got === 'string' ? got : JSON.stringify(got)}`}`);
}

const project = path.join(work, 'project');
fs.mkdirSync(path.join(project, 'docs'), { recursive: true });
const put = (name: string, bytes: Buffer) => fs.writeFileSync(path.join(project, 'docs', name), bytes);
const pdfjs = path.join(repo, 'node_modules', 'pdfjs-dist');
put('report.pdf', report(12));
put('long.pdf', report(1500));
// Any ICC profile does: the colour is drawn as the colour space it stands in for. pdf.js brings a small one.
put('pictures.pdf', pictures(fs.readFileSync(path.join(pdfjs, 'iccs', 'CGATS001Compat-v2-micro.icc'))));
put('fonts.pdf', fonts(fs.readFileSync(path.join(pdfjs, 'standard_fonts', 'LiberationSans-Regular.ttf'))));
put('mixed.pdf', pdf([{ draw: '0 0 1 rg 0 0 842 595 re f\n', size: [842, 595] }, { draw: '1 0 0 rg 0 0 300 300 re f\n', size: [300, 300] },
  // Turned a quarter clockwise: its point (20, 150) is then 150 across and 20 down of 200 by 300.
  { draw: line(20, 150, 20, 'Turned text'), size: [300, 200], rotate: 90 }]));
put('one.pdf', report(1));
put('locked.pdf', report(3, 'secret'));
put('damaged.pdf', Buffer.from('%PDF-1.7\nnothing more of it came through\n'));
put('renamed.pdf', Buffer.from('PK\x03\x04 a word processor file'));
put('huge.pdf', report(1));
fs.truncateSync(path.join(project, 'docs', 'huge.pdf'), 60 * 1024 * 1024);
fs.writeFileSync(path.join(work, 'outside.pdf'), report(1));
const REFUSED: [string, RegExp][] = [
  ['docs/locked.pdf', /locked with a password/], ['docs/damaged.pdf', /damaged or cut short/], ['docs/renamed.pdf', /not really a PDF/],
  ['docs/huge.pdf', /too large to show \(60\.0 MB; the limit is 50 MB\)/], ['../outside.pdf', /Only files inside the project folder can be shown/],
];

fs.writeFileSync(path.join(work, 'config.json'), JSON.stringify({ port: PORT, projects: [{ name: 'p', runner: 'local', path: project }] }));
fs.writeFileSync(path.join(work, 'data', 'auth-token'), TOKEN, { mode: 0o600 });
const store = new Store(openDatabase(path.join(work, 'data', 'ledung.db')));
const manager = refuseRealSignInStores(new SessionManager(parseConfig({ port: PORT, projects: [{ name: 'p', runner: 'local', path: project }] }), store, () => {}));
store.createSession({ id: 's1', project: 'p', runner: 'local', title: 'Garden report', parentId: null, permissionMode: 'default', role: 'session' });
const links = ['report', 'pictures', 'fonts', 'mixed', 'long', 'one'].map((n) => `docs/${n}.pdf`).concat(REFUSED.map(([f]) => f));
store.addMessage('s1', 'sdk', { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: `The report is ready:\n\n${links.map((l) => `- [${l}](${l})`).join('\n')}` }] } });
// As ask_user takes them: kept first, then checked.
const m = manager as unknown as { keepContainerFiles(id: string, f: { file: string; as: 'evidence' }[]): Promise<string[]>; management: { evidence(id: string, e: { file: string; caption: string }[]): { kind?: string }[] } };
const kept = await m.keepContainerFiles('s1', [{ file: 'docs/report.pdf', as: 'evidence' }, { file: 'docs/pictures.pdf', as: 'evidence' }]);
const evidenceFiles = m.management.evidence('s1', [{ file: kept[0]!, caption: 'The garden report' }, { file: kept[1]!, caption: 'Its pictures' }]);
check(evidenceFiles.every((e) => e.kind === 'pdf'), 'ask_user takes the PDFs as evidence', evidenceFiles);
const question = store.createQuestion({ sessionId: 's1', question: 'Read the report', options: ['Good', 'Change it'], addressedTo: 'user', details: { title: 'Is the garden report right?', tier: 'Process', issue: 'Read it before it is printed.', evidenceFiles } as never });
const server = new LedungServer({ port: PORT, token: TOKEN, store, manager });
await server.listen();
const ORIGIN = `http://127.0.0.1:${PORT}`;

const browser = await chromium.launch({ executablePath: CHROME, ignoreDefaultArgs: ['--hide-scrollbars'] });
/** What the policy refused, what went wrong on the page, and every address asked for. */
const problems: string[] = [];
const asked: string[] = [];
function listen(page: any): void {
  page.on('console', (c: any) => { if (/content security|refused to|violates/i.test(c.text()) || (c.type() === 'error' && !/Failed to load resource/.test(c.text()))) problems.push(c.text()); });
  page.on('pageerror', (e: Error) => problems.push(String(e)));
  page.on('request', (r: any) => asked.push(r.url()));
}
async function context(options: object = {}) {
  const made = await browser.newContext({ colorScheme: 'dark', viewport: { width: 1360, height: 820 }, ...options });
  await made.addCookies([{ name: 'ledung_auth', value: TOKEN, domain: '127.0.0.1', path: '/' }]);
  return made;
}
async function open(options: object = {}, at = '#/s/s1', ready = 'text=The report is ready') {
  const page = await (await context(options)).newPage();
  page.setDefaultTimeout(20000);
  listen(page);
  await page.goto(`${ORIGIN}/${at}`);
  await page.locator(ready).first().waitFor();
  return page;
}
const show = async (page: any, link: string) => {
  await page.locator(`a:text-is("${link}"), button:text-is("${link}")`).first().click();
  await page.locator('.pdf-bar button:enabled, .file-body .error').first().waitFor();
};
const close = (page: any) => page.locator('.file-head button[aria-label="Close"]').click();
const where = (page: any): Promise<string> => page.locator('.pdf-bar > span').first().textContent();
const drawn = (page: any, n: number) => page.locator(`.pdf-page[aria-label="Page ${n}"] .pdf-end`).first().waitFor({ state: 'attached' });
/** The colour the first shown PDF's page `n` has at a point of its own, in points from its lower left corner. */
const colour = (page: any, n: number, x: number, y: number, size = [595, 842]): Promise<number[]> => page.locator(`.pdf-page[aria-label="Page ${n}"] canvas`).first().evaluate((c: any, [px, py]: number[]) =>
  [...c.getContext('2d').getImageData(Math.floor(px! * c.width), Math.floor(py! * c.height), 1, 1).data].slice(0, 3), [x / size[0]!, 1 - y / size[1]!]);
const near = (got: number[], want: number[], by = 12) => got.length === 3 && got.every((v, i) => Math.abs(v - want[i]!) <= by);

/** The pattern of make.ts: black where the 8 by 8 squares' column and row add up to an even number. */
async function patterns(page: any): Promise<void> {
  for (const [kind, x] of Object.entries(PICTURES).filter(([k]) => k !== 'icc')) {
    const got: boolean[] = [];
    for (const [col, row] of [[0, 0], [1, 0], [0, 1], [3, 4], [7, 7], [6, 7]] as const) {
      const black = near(await colour(page, 1, x + (col + 0.5) * 12.5, 600 + 100 - (row + 0.5) * 12.5), [0, 0, 0], 40);
      got.push(black === ((col + row) % 2 === 0));
    }
    check(!got.includes(false), `a ${kind} picture is drawn right, with no WebAssembly`, got);
  }
}

async function desktop(): Promise<void> {
  const page = await open();
  check(!asked.some((u) => /pdf/i.test(new URL(u).pathname)), 'nothing of the PDF viewer is loaded before a PDF opens');
  await show(page, 'docs/report.pdf');
  await drawn(page, 1);
  check((await where(page)) === 'Page 1 of 12', 'the page number is under it', await where(page));
  check(near(await colour(page, 1, 20, 800), [33, 115, 191]) && near(await colour(page, 1, 20, 400), [255, 255, 255]), "in dark mode the page keeps its colours: the blue band, the white paper");
  await page.screenshot({ path: path.join(shots, '913-desktop-beside-chat.png') });

  // The same at every common screen shape.
  const wide: string[] = [];
  for (const [name, width, height] of [['tablet', 820, 1180], ['half-1080p', 960, 950], ['half-1440p', 1280, 1300], ['half-16x10', 1280, 1500], ['monitor-5x4', 1280, 1024], ['laptop', 1440, 900], ['desktop', 1920, 1080], ['wide', 2560, 1440]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shots, `913-size-${name}.png`) });
    const fits = await page.evaluate(() => {
      const g = globalThis as any;
      const bar = g.document.querySelector('.pdf-bar');
      const box = g.document.querySelector('.pdf-pages');
      return g.document.documentElement.scrollWidth <= g.innerWidth && bar.getBoundingClientRect().bottom <= g.innerHeight && box.scrollWidth <= box.clientWidth;
    });
    if (!fits) wide.push(name);
  }
  check(wide.length === 0, 'the pages and the buttons fit at every common screen shape', wide);
  await page.setViewportSize({ width: 1360, height: 820 });
  await page.waitForTimeout(400);

  // Zoom, the same spot staying where it was.
  const wide1 = (await page.locator('.pdf-page').first().boundingBox()).width;
  await page.locator('.pdf-pages').evaluate((b: any) => { b.scrollTop = b.querySelector('[aria-label="Page 4"]').offsetTop + 50; });
  await page.locator('button[aria-label="Zoom in"]').click();
  await page.waitForTimeout(500);
  const wide2 = (await page.locator('.pdf-page').first().boundingBox()).width;
  check(Math.abs(wide2 / wide1 - 1.25) < 0.01 && (await where(page)) === 'Page 4 of 12', 'Zoom in makes the pages a quarter larger and stays on page 4', { wide1, wide2, at: await where(page) });
  const crisp = await page.locator('.pdf-page[aria-label="Page 4"]').evaluate((p: any) => p.querySelector('canvas').width / p.clientWidth);
  check(Math.abs(crisp - 1) < 0.02, 'and draws them again at that size', crisp);
  const box = await page.locator('.pdf-pages').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 40);
  await page.keyboard.up('Control');
  await page.waitForTimeout(300);
  check((await page.locator('.pdf-page').first().boundingBox()).width < wide2 && (await page.evaluate(() => (globalThis as any).visualViewport.scale)) === 1, 'Ctrl and the wheel zoom the PDF, not the page around it');
  await page.locator('.pdf-bar button:text-is("Fit width")').click();
  await page.waitForTimeout(400);
  check(Math.abs((await page.locator('.pdf-page').first().boundingBox()).width - wide1) < 1, 'Fit width brings the first size back');

  // Scrolling with the keys, to the end.
  await page.locator('.pdf-pages').focus();
  await page.keyboard.press('End');
  await page.waitForFunction(() => /^Page 12 of/.test((globalThis as any).document.querySelector('.pdf-bar > span').textContent));
  await drawn(page, 12);
  check((await page.locator('.pdf-page canvas').count()) < 7, 'the pages far from the screen are not kept', await page.locator('.pdf-page canvas').count());
  // Its own smooth scrolling first comes to rest.
  await page.waitForTimeout(500);
  await page.keyboard.press('Home');
  await page.waitForFunction(() => /^Page 1 of/.test((globalThis as any).document.querySelector('.pdf-bar > span').textContent));
  await drawn(page, 1);

  // Selecting a line with the mouse and copying it.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN });
  const text = await page.locator('.pdf-page[aria-label="Page 1"] .pdf-text span', { hasText: 'Bed 1.1:' }).boundingBox();
  await page.mouse.move(text.x + 1, text.y + text.height / 2);
  await page.mouse.down();
  await page.mouse.move(text.x + text.width - 1, text.y + text.height / 2, { steps: 6 });
  await page.mouse.up();
  await page.screenshot({ path: path.join(shots, '913-desktop-selected.png') });
  await page.keyboard.press('ControlOrMeta+c');
  const copied = await page.evaluate(() => (globalThis as any).navigator.clipboard.readText());
  check(/^Bed 1\.1: tomatoes, beans and squash, watered every second da?y?\.?$/.test(copied.trim()), 'a line is selected with the mouse and copied', copied);

  // Links.
  const made = await page.locator('.pdf-page[aria-label="Page 1"] > a').evaluateAll((all: any[]) => all.map((a) => [a.getAttribute('href'), a.target, a.rel]));
  check(JSON.stringify(made) === JSON.stringify([['https://example.com/garden', '_blank', 'noreferrer noopener'], ['#', '', '']]), 'the web link opens as Ledung\'s others do, the script one is no link', made);
  const before = page.url();
  await page.locator('.pdf-page[aria-label="Page 1"] > a[href="#"]').click();
  await page.waitForFunction(() => /^Page 12 of/.test((globalThis as any).document.querySelector('.pdf-bar > span').textContent));
  check(page.url() === before, 'the link inside the document goes to its page, and Ledung stays where it was');
  check((await page.evaluate(() => (globalThis as any).pdfRan)) === undefined, "the PDF's own script never ran");
  await close(page);

  await show(page, 'docs/pictures.pdf');
  await drawn(page, 1);
  await patterns(page);
  check(near(await colour(page, 1, PICTURES.icc + 50, 650), [230, 51, 26]), 'an ICC colour is drawn as the RGB it stands in for');
  await page.screenshot({ path: path.join(shots, '913-pictures.png') });
  await close(page);

  await show(page, 'docs/fonts.pdf');
  await drawn(page, 1);
  const words = await page.locator('.pdf-text').first().evaluate((t: any) => [...t.querySelectorAll('span')].map((s) => s.textContent));
  check(['Embedded font', 'Times, not embedded', '日本語'].every((w) => words.includes(w)), 'an embedded font, a standard one and Japanese by a character map are read', words);
  await page.screenshot({ path: path.join(shots, '913-fonts.png') });
  await close(page);

  await show(page, 'docs/mixed.pdf');
  await drawn(page, 2);
  const shapes = await page.locator('.pdf-page').evaluateAll((all: any[]) => all.map((d) => Math.round((100 * d.clientWidth) / d.clientHeight)));
  check(shapes[0] === 142 && shapes[1] === 100, 'pages of other sizes keep their own shape', shapes);
  await page.locator('.pdf-pages').evaluate((b: any) => { b.scrollTop = b.scrollHeight; });
  await drawn(page, 3);
  const turned = await page.locator('.pdf-page[aria-label="Page 3"]').evaluate((d: any) => {
    const [on, text] = [d.getBoundingClientRect(), d.querySelector('.pdf-text span').getBoundingClientRect()];
    return [on.width / on.height, (text.left - on.left) / on.width, (text.right - on.left) / on.width, (text.top - on.top) / on.height].map((v) => Math.round(v * 100) / 100);
  });
  check(Math.abs(turned[0] - 0.67) < 0.02 && turned[1] > 0.68 && turned[2] < 0.88 && Math.abs(turned[3] - 0.067) < 0.02, 'on a turned page the text to select lies over the drawn text', turned);
  await close(page);

  for (const [link, line] of REFUSED) {
    await show(page, link);
    const said = await page.locator('.file-body .error').textContent();
    check(line.test(said), `${link} says why it is not shown`, said);
    await close(page);
  }
}

/** A long document: the page must go on answering while it opens and while it is scrolled through. */
async function long(): Promise<void> {
  const page = await open();
  await page.evaluate(() => {
    const g = globalThis as any;
    g.waits = [];
    let last = g.performance.now();
    g.setInterval(() => { const now = g.performance.now(); g.waits.push(now - last); last = now; }, 20);
  });
  const from = Date.now();
  await show(page, 'docs/long.pdf');
  await drawn(page, 1);
  const took = Date.now() - from;
  check((await where(page)) === 'Page 1 of 1500', '1500 pages open', `${await where(page)}, page 1 drawn after ${took} ms`);
  for (let i = 1; i <= 20; i++) {
    await page.locator('.pdf-pages').evaluate((b: any, part: number) => { b.scrollTop = b.scrollHeight * part; }, i / 20);
    await page.waitForTimeout(60);
  }
  await page.waitForFunction(() => /^Page 1500 of/.test((globalThis as any).document.querySelector('.pdf-bar > span').textContent));
  await drawn(page, 1500);
  const worst = await page.evaluate(() => Math.round(Math.max(...(globalThis as any).waits)));
  check(worst < 500, 'and the page never stops answering for half a second', `longest wait ${worst} ms`);
  check((await page.locator('.pdf-page canvas').count()) < 7, 'nor keeps what was scrolled past');
  // Opened and closed again and again: each closed one ends its worker.
  await close(page);
  for (let i = 0; i < 10; i++) {
    await show(page, 'docs/report.pdf');
    await close(page);
  }
  await page.waitForTimeout(300);
  check(page.workers().length === 0, 'a closed PDF leaves no worker behind', page.workers().length);
}

/** A box whose scrollbar takes room, and what a closed PDF leaves. */
async function lasting(): Promise<void> {
  const page = await open();
  // A scrollbar that takes room, as on Windows, and every height at which one page just fits or just doesn't.
  await page.addStyleTag({ content: '::-webkit-scrollbar { width: 15px; height: 15px; }' });
  await show(page, 'docs/one.pdf');
  await drawn(page, 1);
  const bar = await page.locator('.pdf-pages').evaluate((b: any) => b.offsetWidth - b.clientWidth);
  check(bar === 15, 'the premise: the scrollbar takes room', bar);
  const restless: number[] = [];
  const start = await page.evaluate(() => { const g = globalThis as any; const b = g.document.querySelector('.pdf-pages'); return Math.round(g.innerHeight + b.querySelector('.pdf-page').offsetHeight - b.clientHeight); });
  for (let height = start - 30; height <= start + 50; height += 5) {
    await page.setViewportSize({ width: 1360, height });
    await page.waitForTimeout(150);
    const widths = await page.evaluate(async () => {
      const g = globalThis as any;
      const seen = new Set<number>();
      for (let i = 0; i < 12; i++) { await new Promise((r) => g.requestAnimationFrame(r)); seen.add(g.document.querySelector('.pdf-page').offsetWidth); }
      return seen.size;
    });
    if (widths > 1) restless.push(height);
  }
  check(restless.length === 0, 'the page comes to rest at every height, with a scrollbar that takes room', restless);
  await page.setViewportSize({ width: 1360, height: 820 });
  await close(page);

  await show(page, 'docs/fonts.pdf');
  await drawn(page, 1);
  const own = () => page.evaluate(() => [...(globalThis as any).document.fonts].filter((f: any) => /^g_/.test(f.family)).length);
  const [opened, workers] = [await own(), page.workers().length];
  await close(page);
  await page.waitForTimeout(500);
  check(opened > 0 && (await own()) === 0, 'a closed PDF takes its fonts with it', { opened, left: await own() });
  check(workers === 1 && page.workers().length === 0, 'and its worker', { workers, left: page.workers().length });
}

async function asEvidence(options: object, name: string): Promise<void> {
  const page = await open(options, `#/waiting/q/${question.id}`, 'text=Is the garden report right?');
  const first = page.locator('.ev-pdf').first();
  await first.scrollIntoViewIfNeeded();
  await drawn(page, 1);
  await first.evaluate((e: any) => e.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(shots, `913-${name}-question.png`) });
  const size = await page.evaluate(() => {
    const g = globalThis as any;
    return { page: g.document.documentElement.scrollWidth, inner: g.innerWidth, stage: g.document.querySelector('.pdf-stage').getBoundingClientRect().toJSON() };
  });
  check(size.page <= size.inner && size.stage.right <= size.inner && size.stage.height > 300, `${name}: a PDF attached to a question opens on its page and fits`, size);
  check((await first.locator('.pdf-bar > span').textContent()) === 'Page 1 of 12', `${name}: with its page number`);
  if (name === 'desktop') {
    // The arrow keys are the PDF's while it has the focus, not the question's.
    await first.locator('.pdf-pages').focus();
    const before = await first.locator('.pdf-pages').evaluate((b: any) => b.scrollTop);
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(400);
    const after = await first.locator('.pdf-pages').evaluate((b: any) => b.scrollTop);
    const has = await first.locator('.pdf-pages').evaluate((b: any) => b === b.ownerDocument.activeElement);
    check(after > before && has, 'the arrow keys scroll the PDF that has the focus', { before, after });
    // The project's file changes; the question keeps the one it was asked with.
    fs.writeFileSync(path.join(project, 'docs', 'report.pdf'), 'gone');
    await page.reload();
    await page.locator('.ev-pdf').first().scrollIntoViewIfNeeded();
    await drawn(page, 1);
    check(true, 'and it is the PDF as it was asked, whatever the folder holds now');
    fs.writeFileSync(path.join(project, 'docs', 'report.pdf'), report(12));
  }
}

const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
async function phone(): Promise<void> {
  const page = await open(PHONE);
  await show(page, 'docs/report.pdf');
  await drawn(page, 1);
  await page.screenshot({ path: path.join(shots, '913-phone-beside-chat.png') });
  const size = await page.evaluate(() => {
    const g = globalThis as any;
    return { page: g.document.documentElement.scrollWidth, stage: g.document.querySelector('.pdf-stage').getBoundingClientRect().toJSON(), dots: g.document.querySelector('.pdf-page canvas').width / g.document.querySelector('.pdf-page').clientWidth };
  });
  check(size.page <= 390 && size.stage.right <= 390 && size.stage.height > 300 && Math.abs(size.dots - 2) < 0.05, "at 390 px the PDF fits the width, drawn at the screen's own sharpness", size);
  const cdp = await page.context().newCDPSession(page);
  const x = size.stage.x + size.stage.width / 2;
  await cdp.send('Input.synthesizeScrollGesture', { x, y: size.stage.y + size.stage.height / 2, yDistance: -900, gestureSourceType: 'touch' });
  await page.waitForTimeout(300);
  check(/^Page [2-9] of 12$/.test(await where(page)), 'a finger scrolls through it', await where(page));
  await page.locator('button[aria-label="Zoom in"]').tap();
  await page.waitForTimeout(400);
  check((await page.locator('.pdf-pages').evaluate((b: any) => b.scrollWidth > b.clientWidth)) && (await page.evaluate(() => (globalThis as any).document.documentElement.scrollWidth)) <= 390, 'zoomed in, the page of the PDF moves sideways and Ledung does not');
}

async function desktopApp(electron: string): Promise<void> {
  const env = Object.fromEntries(Object.entries({ ...process.env, LEDUNG_DATA_DIR: path.join(work, 'data'), LEDUNG_CONFIG: path.join(work, 'config.json') }).filter(([, v]) => v !== undefined));
  const app = await _electron.launch({ executablePath: electron, args: [path.join(repo, 'desktop', 'main.ts')], env, colorScheme: 'dark' });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(20000);
    listen(page);
    await page.waitForURL(/127\.0\.0\.1/);
    await page.goto(`${ORIGIN}/#/s/s1`);
    await page.locator('text=The report is ready').first().waitFor();
    await show(page, 'docs/pictures.pdf');
    await drawn(page, 1);
    await patterns(page);
    await close(page);
    await show(page, 'docs/report.pdf');
    await drawn(page, 1);
    await page.screenshot({ path: path.join(shots, '913-desktop-app.png') });
    check((await where(page)) === 'Page 1 of 12', 'in the desktop app too');
  } finally {
    await app.close();
  }
}

for (const [what, run] of [
  ['desktop', desktop], ['long', long], ['lasting', lasting], ['question', () => asEvidence({}, 'desktop')], ['question at phone width', () => asEvidence(PHONE, 'phone')], ['phone', phone],
  ...(process.env.ELECTRON ? [['desktop app', () => desktopApp(process.env.ELECTRON!)] as const] : []),
] as [string, () => Promise<void>][]) {
  try {
    await run();
  } catch (e) {
    check(false, what, (e as Error).stack ?? String(e));
  }
}
check(problems.length === 0, 'nothing was refused by the policy and nothing went wrong on the page', problems);
const outside = [...new Set(asked.filter((u) => !u.startsWith(ORIGIN) && !u.startsWith('data:')))];
check(outside.length === 0 && asked.some((u) => u.includes('/pdfjs/wasm/openjpeg_nowasm_fallback.js')), 'everything came from Ledung itself, the decoders too', outside);
// The same listener does see a refusal: the page asks for a blob: address.
const probe = await open();
await probe.evaluate(() => fetch(URL.createObjectURL(new Blob(['x']))).catch(() => {}));
await probe.waitForTimeout(500);
check(problems.some((p) => /blob:/.test(p)), 'the premise: a refusal by the policy is seen here');
await browser.close();
console.log(failures ? `${failures} FAILED` : 'all held');
process.exit(failures ? 1 : 0);
