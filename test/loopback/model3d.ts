// Loopback for issue #545: in real Chrome, each kind of 3D model file opens from a link in the chat and is drawn, turns,
// zooms, moves and resets, with the mouse and with fingers at a phone's width, under the page's own content security
// policy; and a spot marked on one puts its line in the message box (issue #800), and measuring and cutting through (issue #801). Not in CI (it starts Chrome).
//
//   npm run build && PLAYWRIGHT=<path to playwright-core> node test/loopback/model3d.ts [port, default 4396] [chrome path]
//
// Ledung runs in this process on 127.0.0.1:<port> with its data in .test/model3d/ (never the real folder): one project
// holding the fixtures of test/fixtures/models3d/ and one session whose chat links them. No Claude session runs.
// With ELECTRON=<electron's own program> it is also opened in the desktop app
// (desktop/main.ts), whose profile is in the test's data folder too. Screenshots, in dark mode, go to review-evidence/. Exit 0 when every check holds; each prints PASS or FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { zipSync } from 'three/addons/libs/fflate.module.js';

const repo = path.resolve(import.meta.dirname, '..', '..');
const work = path.join(repo, '.test', 'model3d');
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
const { PerspectiveCamera, Vector3 } = await import('three');
const { FROM } = await import('../../web/src/model3dCut.ts');
const { refuseRealSignInStores } = await import('../signin-stores.ts');

let failures = 0;
function check(ok: boolean, what: string, got?: unknown): void {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${got === undefined ? '' : ` — ${typeof got === 'string' ? got : JSON.stringify(got)}`}`);
}

const project = path.join(work, 'project');
fs.cpSync(path.join(repo, 'test', 'fixtures', 'models3d'), path.join(project, 'models'), { recursive: true });
fs.writeFileSync(path.join(project, 'models', 'broken.glb'), fs.readFileSync(path.join(project, 'models', 'box-ring.glb')).subarray(0, 9000));
fs.copyFileSync(path.join(project, 'models', 'gear.stl'), path.join(project, 'models', 'huge.stl'));
fs.truncateSync(path.join(project, 'models', 'huge.stl'), 60 * 1024 * 1024);
fs.copyFileSync(path.join(project, 'models', 'gear.stl'), path.join(work, 'outside.stl'));
// A 3MF with a picture on its surface: a 2 × 3 inch triangle. The picture is not shown, and nothing may be refused for it.
const text = (t: string) => new TextEncoder().encode(t);
const rels = (target: string, type: string) => text(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="${target}" Id="r" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/${type}"/></Relationships>`);
fs.writeFileSync(path.join(project, 'models', 'picture.3mf'), zipSync({
  '_rels/.rels': rels('/3D/3dmodel.model', '3dmodel'), '3D/_rels/3dmodel.model.rels': rels('/3D/Textures/a.png', '3dtexture'),
  '3D/3dmodel.model': text('<model unit="inch" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02"><resources><m:texture2d id="5" path="/3D/Textures/a.png" contenttype="image/png"/><m:texture2dgroup id="6" texid="5"><m:tex2coord u="0" v="0"/><m:tex2coord u="1" v="0"/><m:tex2coord u="0" v="1"/></m:texture2dgroup><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="2" y="0" z="0"/><vertex x="0" y="3" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2" pid="6" p1="0" p2="1" p3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>'),
  '3D/Textures/a.png': new Uint8Array(fs.readFileSync(path.join(project, 'models', 'textures', 'checks.png'))),
}));
// Each line to its end: a picture that failed adds a note there.
const MODELS: [string, RegExp][] = [
  ['gear.stl', /^40 × 40 × 6 \(the file gives no unit\) · 512 triangles · grid 5$/], ['cube-ascii.stl', /^10 × 10 × 10 .* 12 triangles · grid 1$/], ['vase.obj', /^38 × 52 × 38 .* 960 triangles · grid 5$/],
  ['gears.3mf', /^59\.9 × 40 × 9 mm · 768 triangles · grid 5 mm$/], ['box-ring.glb', /^60 × 112 × 60 mm · 588 triangles · grid 5 mm$/], ['box-ring.gltf', /^60 × 112 × 60 mm · 588 triangles · grid 5 mm$/],
  ['picture.3mf', /^2 × 3 × 0 in · 1 triangle · .* The pictures on its surface are not shown\.$/],
];
const REFUSED: [string, RegExp][] = [
  ['models/broken.glb', /This GLB file can't be shown: it is damaged or cut short/], ['models/huge.stl', /too large to show \(60\.0 MB; the limit is 50 MB\)/], ['../outside.stl', /Only files inside the project folder can be shown/],
];

// What the desktop app finds this Ledung by.
fs.writeFileSync(path.join(work, 'config.json'), JSON.stringify({ port: PORT, projects: [{ name: 'p', runner: 'local', path: project }] }));
fs.writeFileSync(path.join(work, 'data', 'auth-token'), TOKEN, { mode: 0o600 });
const store = new Store(openDatabase(path.join(work, 'data', 'ledung.db')));
const manager = refuseRealSignInStores(new SessionManager(parseConfig({ port: PORT, projects: [{ name: 'p', runner: 'local', path: project }] }), store, () => {}));
store.createSession({ id: 's1', project: 'p', runner: 'local', title: 'Model session', parentId: null, permissionMode: 'default', role: 'session' });
// Ended before it had a conversation: its message box takes no text.
store.createSession({ id: 's2', project: 'p', runner: 'local', title: 'Ended session', parentId: null, permissionMode: 'default', role: 'session' });
store.updateSession('s2', { status: 'ended' });
const links = [...MODELS.map(([f]) => `models/${f}`), ...REFUSED.map(([f]) => f)];
for (const id of ['s1', 's2']) store.addMessage(id, 'sdk', { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: `The parts are ready:\n\n${links.map((l) => `- [${l}](${l})`).join('\n')}` }] } });
const server = new LedungServer({ port: PORT, token: TOKEN, store, manager });
await server.listen();

const browser = await chromium.launch({ executablePath: CHROME, args: process.platform === 'darwin' ? ['--use-angle=metal'] : ['--enable-unsafe-swiftshader'] });
const problems: string[] = [];
const asked: string[] = [];
/** Answers other than the refusals asked for. */
const other: string[] = [];
/** Keeps what `page` says went wrong, or that its policy refused. */
function listen(page: any): void {
  page.on('console', (m: any) => { if (/content security|refused to|violates/i.test(m.text()) || (m.type() === 'error' && !/Failed to load resource/.test(m.text()))) problems.push(m.text()); });
  page.on('pageerror', (e: Error) => problems.push(String(e)));
}
/** The same listener does see a refusal: the page asks for a blob: address, as three.js's own way with pictures would. */
async function sees(page: any): Promise<boolean> {
  const before = problems.length;
  await page.evaluate(() => fetch(URL.createObjectURL(new Blob(['x']))).catch(() => {}));
  for (let i = 0; i < 20 && problems.length === before; i++) await page.waitForTimeout(50);
  return problems.slice(before).some((p) => /blob:.*(content security|violates)/is.test(p));
}
async function open(options: object, session = 's1') {
  const own: string[] = [];
  const context = await browser.newContext({ colorScheme: 'dark', ...options });
  await context.addCookies([{ name: 'ledung_auth', value: TOKEN, domain: '127.0.0.1', path: '/' }]);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  listen(page);
  page.on('response', (r: any) => { if (r.status() >= 400 && !(r.status() === 400 && /\/model3d\?/.test(r.url()))) other.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  page.on('request', (r: any) => { asked.push(r.url()); own.push(r.url()); });
  await page.goto(`http://127.0.0.1:${PORT}/#/s/${session}`);
  await page.locator('text=The parts are ready').first().waitFor();
  check(own.length > 0 && !own.some((u) => u.includes('model3d')), 'nothing of the 3D viewer is loaded before a model opens');
  return page;
}
const show = async (page: any, link: string) => {
  await page.locator(`a:text-is("${link}"), button:text-is("${link}")`).first().click();
  await page.locator('.model3d-bar button:enabled, .file-body .error').first().waitFor();
  await page.waitForTimeout(150);
};
/** The picture drawn, as a string to compare. */
const drawn = async (page: any): Promise<string> => {
  await page.waitForTimeout(120);
  return (await page.locator('.model3d-stage').screenshot()).toString('base64');
};
/** Whether the picture comes back to `want`; a busy computer may take a few frames to draw it. */
async function becomes(page: any, want: string): Promise<boolean> {
  for (let i = 0; i < 25; i++) if ((await drawn(page)) === want) return true;
  return false;
}
const close = (page: any) => page.locator('.file-head button[aria-label="Close"]').click();

/** Each format in turn: what the line says, then the mouse. */
async function formats(): Promise<void> {
  const page = await open({ viewport: { width: 1360, height: 820 } });
  for (const [file, line] of MODELS) {
    await show(page, `models/${file}`);
    const said = (await page.locator('.model3d-bar span').textContent().catch(() => null)) ?? (await page.locator('.file-body .error').textContent());
    check(line.test(said), `${file} opens with its size and triangles`, said);
    if (file !== 'picture.3mf') await page.screenshot({ path: path.join(shots, `545-${file.replace('.', '-')}.png`) });
    const box = await page.locator('.model3d-stage').boundingBox();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    const first = await drawn(page);
    const steps: [string, () => Promise<void>][] = [
      ['a drag turns it', async () => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 90, y + 30, { steps: 4 }); await page.mouse.up(); }],
      ['the wheel zooms', async () => { await page.mouse.wheel(0, -300); }],
      ['a right-drag moves it', async () => { await page.mouse.down({ button: 'right' }); await page.mouse.move(x + 20, y - 40, { steps: 4 }); await page.mouse.up({ button: 'right' }); }],
    ];
    let last = first;
    const held: string[] = [];
    for (const [what, act] of steps) {
      await act();
      const now = await drawn(page);
      if (now !== last) held.push(what);
      last = now;
    }
    await page.mouse.move(5, 5);
    await page.locator('.model3d-bar button:text-is("Reset view")').click();
    await page.mouse.move(5, 5);
    if (await becomes(page, first)) held.push('Reset view brings the first view back');
    check(held.length === 4, `${file}: orbit, zoom, pan and reset`, held);
    if (file === 'box-ring.glb') {
      // The browser takes the graphics card back and gives it again, as a phone's does in the background: the metal
      // ring, all reflection, must look as it did.
      await page.locator('.model3d-stage canvas').evaluate(async (c: any) => {
        const lose = c.getContext('webgl2').getExtension('WEBGL_lose_context');
        lose.loseContext();
        await new Promise((r) => setTimeout(r, 200));
        lose.restoreContext();
      });
      check(await becomes(page, first), 'a lost and restored graphics context draws the same picture');
      // Narrower: no frame may be shown empty while it changes size.
      const empty = await page.evaluate(async () => {
        const g = globalThis as any;
        const stage = g.document.querySelector('.model3d-stage'), canvas = stage.querySelector('canvas');
        const probe = Object.assign(g.document.createElement('canvas'), { width: 40, height: 40 }).getContext('2d', { willReadFrequently: true });
        const blank = () => { probe.clearRect(0, 0, 40, 40); probe.drawImage(canvas, 0, 0, 40, 40); return !probe.getImageData(0, 0, 40, 40).data.some((v: number) => v); };
        const seen: boolean[] = [];
        // After Ledung's own watcher, in the same frame: what that frame shows.
        const watch = new g.ResizeObserver(() => seen.push(blank()));
        watch.observe(stage);
        await new Promise((r) => g.requestAnimationFrame(() => g.requestAnimationFrame(r)));
        seen.length = 0;
        for (const w of [400, 380, 360]) { stage.style.width = `${w}px`; await new Promise((r) => g.requestAnimationFrame(() => g.requestAnimationFrame(r))); }
        watch.disconnect();
        return seen;
      });
      check(empty.length === 3 && !empty.includes(true), 'no empty frame while the panel changes size', empty);
    }
    await close(page);
  }
  check(asked.some((u) => /assets\/model3d/.test(u)), 'the 3D viewer came as its own parts once one opened');
}

/** The refusals, then more models than a browser keeps WebGL contexts for (16): each closed one gives its own back. */
async function refusals(): Promise<void> {
  const page = await open({ viewport: { width: 1360, height: 820 } });
  for (const [link, line] of REFUSED) {
    await show(page, link);
    const said = await page.locator('.file-body .error').textContent();
    check(line.test(said), `${link} says why it is not shown`, said);
    await close(page);
  }
  for (let i = 0; i < 18; i++) {
    await show(page, 'models/cube-ascii.stl');
    await close(page);
  }
  await show(page, 'models/gear.stl');
  check((await page.locator('.model3d-stage canvas').count()) === 1, 'the nineteenth model opened still draws');
}

async function phoneWidth(): Promise<void> {
  const phone = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await show(phone, 'models/gears.3mf');
  await phone.screenshot({ path: path.join(shots, '545-phone-gears-3mf.png') });
  const size = await phone.evaluate(() => ({ page: document.documentElement.scrollWidth, stage: document.querySelector('.model3d-stage')!.getBoundingClientRect().toJSON() }) as any);
  check(size.page <= 390 && size.stage.right <= 390 && size.stage.height > 300, 'at 390 px the model fits the width', size);
  const cdp = await phone.context().newCDPSession(phone);
  const touch = async (from: number[][], to: number[][]) => {
    const at = (k: number) => from.map((p, i) => ({ x: p[0]! + (to[i]![0]! - p[0]!) * k, y: p[1]! + (to[i]![1]! - p[1]!) * k, id: i }));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
    for (const k of [0.25, 0.5, 0.75, 1]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(k) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const [cx, cy] = [size.stage.x + size.stage.width / 2, size.stage.y + size.stage.height / 2];
  const before = await drawn(phone);
  await touch([[cx, cy]], [[cx + 70, cy + 20]]);
  const turned = await drawn(phone);
  check(turned !== before, 'one finger turns it');
  await touch([[cx - 30, cy], [cx + 30, cy]], [[cx - 90, cy], [cx + 90, cy]]);
  const pinched = await drawn(phone);
  check(pinched !== turned, 'two fingers apart zoom in');
  await touch([[cx - 30, cy], [cx + 30, cy]], [[cx - 30, cy + 80], [cx + 30, cy + 80]]);
  check((await drawn(phone)) !== pinched, 'two fingers together move it');
}

/** Where the marker's dot is on the page: on a top face, just above the lowest of its colour (the surface hides its lower half). Null: none shown. */
async function dot(page: any): Promise<{ x: number; y: number } | null> {
  await page.waitForTimeout(150);
  const stage = page.locator('.model3d-stage');
  const box = await stage.boundingBox();
  const png = (await stage.screenshot({ scale: 'css' })).toString('base64');
  const found = await page.evaluate(async (data: string) => {
    const g = globalThis as any;
    const picture = await g.createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
    const ink = Object.assign(g.document.createElement('canvas'), { width: picture.width, height: picture.height }).getContext('2d');
    ink.drawImage(picture, 0, 0);
    const { data: px, width } = ink.getImageData(0, 0, picture.width, picture.height);
    const of: number[][] = [];
    for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i] - 0xd6) + Math.abs(px[i + 1] - 0x24) + Math.abs(px[i + 2] - 0x6e) < 24) of.push([(i / 4) % width, Math.floor(i / 4 / width)]);
    if (!of.length) return null;
    const y = Math.max(...of.map((p) => p[1]!));
    const low = of.filter((p) => p[1]! > y - 3).map((p) => p[0]!);
    return { x: low.reduce((a, b) => a + b, 0) / low.length, y: y - 1.5 };
  }, png);
  return found && { x: box.x + found.x, y: box.y + found.y };
}
const typed = (page: any): Promise<string> => page.locator('.composer textarea').inputValue();
const LINE = /^models\/(\S+) at x (-?[\d.]+), y (-?[\d.]+), z (-?[\d.]+)( mm| m)?(?: \((.*)\))?$/;
const placeIn = (line: string | undefined): number[] => (LINE.exec(line ?? '') ?? []).slice(2, 5).map(Number);
const apart = (a: number[], b: number[]): number => (a.length === 3 && b.length === 3 ? Math.hypot(...a.map((v, i) => v - b[i]!)) : Infinity);
const spotButton = (page: any) => page.locator('.model3d-bar button:text-is("Mark a spot")');

/** Marking a spot with the mouse (issue #800). */
async function spots(): Promise<void> {
  const page = await open({ viewport: { width: 1360, height: 820 } });
  const posts: string[] = [];
  page.on('request', (q: any) => { if (q.method() !== 'GET') posts.push(`${q.method()} ${new URL(q.url()).pathname}`); });
  const area = page.locator('.composer textarea');
  await area.fill('Make this bigger:');
  await show(page, 'models/gear.stl');
  const box = await page.locator('.model3d-stage').boundingBox();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  // On the top face, to the right of the hole.
  const on = { x: x + box.width * 0.2, y };
  await page.mouse.click(on.x, on.y);
  check((await typed(page)) === 'Make this bigger:' && (await dot(page)) === null, 'with marking off a click marks nothing');
  await spotButton(page).click();
  await page.mouse.click(box.x + 12, box.y + 12);
  check((await typed(page)) === 'Make this bigger:' && (await dot(page)) === null, 'with marking on a click beside the model marks nothing');
  await page.mouse.click(on.x, on.y);
  const lines = (await typed(page)).split('\n');
  const first = placeIn(lines[1]);
  check(lines.length === 3 && lines[0] === 'Make this bigger:' && lines[2] === '' && first[2] === 6 && /on a face pointing up, \+z; the file gives no unit/.test(lines[1]!), "a click on the gear's top puts its line under what was typed", lines);
  const at = await dot(page);
  check(!!at && Math.hypot(at.x - on.x, at.y - on.y) < 4, 'the marker is where it was clicked', { at, on });

  const before = await drawn(page);
  await page.mouse.move(x, y + 40);
  await page.mouse.down();
  await page.mouse.move(x + 110, y + 60, { steps: 5 });
  await page.mouse.up();
  await page.mouse.wheel(0, -200);
  check((await drawn(page)) !== before && (await typed(page)).split('\n').length === 3, 'with marking on a drag turns it, the wheel zooms, and neither marks');
  const zoomed = await drawn(page);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(x + 90, y + 40, { steps: 4 });
  await page.mouse.up({ button: 'right' });
  check((await drawn(page)) !== zoomed && (await typed(page)).split('\n').length === 3, 'with marking on a right-drag moves it and marks nothing');
  const turned = await dot(page);
  await page.mouse.click(turned?.x ?? 0, turned?.y ?? 0);
  const second = placeIn((await typed(page)).split('\n')[2]);
  check(!!turned && Math.hypot(turned.x - on.x, turned.y - on.y) > 10 && apart(first, second) < 0.5, 'after turning, the marker is still on its spot: a click on it gives the same position', { first, second });
  await page.locator('button[aria-label="Remove spot 2"]').click();
  // A second one elsewhere, for the picture.
  await page.locator('.model3d-bar button:text-is("Reset view")').click();
  await page.waitForTimeout(150);
  await page.mouse.click(x - box.width * 0.2, y);
  check((await typed(page)).split('\n').length === 4 && (await page.locator('.model3d-marks li').count()) === 2, 'removing one takes its line out, and the next goes under the first', await typed(page));
  await page.mouse.move(5, 5);
  await page.screenshot({ path: path.join(shots, '800-marked-desktop.png') });
  // The same at every common screen shape, the two spots still on it.
  const wide: string[] = [];
  for (const [name, width, height] of [['tablet', 820, 1180], ['half-1080p', 960, 950], ['half-1440p', 1280, 1300], ['half-16x10', 1280, 1500], ['monitor-5x4', 1280, 1024], ['laptop', 1440, 900], ['desktop', 1920, 1080], ['wide', 2560, 1440]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(shots, `800-size-${name}.png`) });
    const fits = await page.evaluate(() => {
      const g = globalThis as any;
      const bar = g.document.querySelector('.model3d-bar');
      return g.document.documentElement.scrollWidth <= g.innerWidth && bar.scrollWidth <= bar.clientWidth && bar.getBoundingClientRect().bottom <= g.innerHeight;
    });
    if (!fits) wide.push(name);
  }
  check(wide.length === 0, 'the model, its marks and its buttons fit at every common screen shape', wide);
  await page.setViewportSize({ width: 1360, height: 820 });
  await page.waitForTimeout(150);

  await area.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('one two');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
  await page.mouse.click(on.x, on.y);
  const split = (await typed(page)).split('\n');
  check(split.length === 3 && split[0] === 'one' && LINE.test(split[1]!) && split[2] === ' two', 'the line goes in at the cursor', split);
  while (await page.locator('.model3d-marks button').count()) await page.locator('.model3d-marks button').first().click();
  check((await dot(page)) === null && (await typed(page)) === 'one\n two', 'with every spot removed no marker and no line is left', await typed(page));
  await page.reload();
  await page.locator('text=The parts are ready').first().waitFor();
  await show(page, 'models/gears.3mf');
  await spotButton(page).click();
  await page.mouse.click(x - box.width * 0.15, y);
  const restored = (await typed(page)).split('\n');
  check(restored[0] === 'one' && restored[1] === ' two' && / mm/.test(LINE.exec(restored[2]!)?.[5] ?? ''), 'after a reload it goes to the end of the kept draft, in the unit the file gives', restored);
  await spotButton(page).click();
  await page.mouse.click(x, y);
  check((await typed(page)).split('\n').length === restored.length, 'switched off again, a click marks nothing');
  check(posts.length === 0, 'nothing was sent', posts);
  await close(page);

  const over = await open({ viewport: { width: 1360, height: 820 } }, 's2');
  await show(over, 'models/gear.stl');
  check(await spotButton(over).isDisabled() && /this session has ended, so its message box takes no text/.test(await over.locator('.model3d-off').textContent()), 'an ended session: the button is off and says why');
}

/** The same with fingers, at a phone's width. */
async function phoneSpots(): Promise<void> {
  const phone = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await show(phone, 'models/gear.stl');
  await spotButton(phone).tap();
  const box = await phone.locator('.model3d-stage').boundingBox();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const cdp = await phone.context().newCDPSession(phone);
  const point = (px: number, py: number) => ({ touchPoints: [{ x: px, y: py, id: 0 }] });
  const before = await drawn(phone);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', ...point(x, y + 20) });
  for (const k of [20, 40, 60]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', ...point(x + k, y + 20) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  check((await drawn(phone)) !== before && (await typed(phone)) === '', 'on a phone, with marking on, one finger turns it and marks nothing');
  await phone.touchscreen.tap(x + box.width * 0.22, y);
  const at = await dot(phone);
  const line = (await typed(phone)).split('\n')[0]!;
  check(LINE.test(line) && !!at && Math.hypot(at.x - x - box.width * 0.22, at.y - y) < 5, 'a tap marks the spot under it', { line, at });
  check((await phone.evaluate(() => document.documentElement.scrollWidth)) <= 390, 'the bar and the marks fit the width');
  await phone.screenshot({ path: path.join(shots, '800-marked-phone.png') });
  await close(phone);
  await phone.waitForTimeout(200);
  await phone.screenshot({ path: path.join(shots, '800-message-phone.png') });
}

// --- Measuring and cutting through (issue #801) ---------------------------------------------------------------------

/** Half a tooth's tip of gear.stl, and how far out it is (test/fixtures/models3d/make.ts). */
const TIP = { x: 20 * Math.cos(Math.PI / 64), y: 20 * Math.sin(Math.PI / 64) };
/** Where the point `at` of gear.stl is on the page in the view it opens with, as model3dScene.ts frames it. */
function onPage(box: any, at: [number, number, number]): { x: number; y: number } {
  const size = new Vector3(2 * TIP.x, 6, 2 * TIP.x);
  const camera = new PerspectiveCamera(40, box.width / box.height, 0.1, 1000);
  const up = (20 * Math.PI) / 180;
  const half = Math.min(up, Math.atan(Math.tan(up) * camera.aspect));
  camera.position.copy(FROM).multiplyScalar(((size.length() / 2) * 1.05) / Math.sin(half)).add(new Vector3(0, 3, 0));
  camera.lookAt(0, 3, 0);
  camera.updateMatrixWorld();
  const seen = new Vector3(at[0], at[2], -at[1]).project(camera);
  return { x: box.x + ((seen.x + 1) / 2) * box.width, y: box.y + ((1 - seen.y) / 2) * box.height };
}
const button = (page: any, name: string) => page.locator(`.model3d-bar button:text-is("${name}")`);
const measured = (page: any): Promise<string | null> => page.locator('.model3d-measured').textContent({ timeout: 1000 }).catch(() => null);
/** The page's colour at a point, as red, green, blue. */
async function colour(page: any, p: { x: number; y: number }): Promise<number[]> {
  await page.waitForTimeout(150);
  const png = (await page.screenshot({ scale: 'css', clip: { x: Math.round(p.x), y: Math.round(p.y), width: 1, height: 1 } })).toString('base64');
  return page.evaluate(async (data: string) => {
    const g = globalThis as any;
    const picture = await g.createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
    const ink = Object.assign(g.document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
    ink.drawImage(picture, 0, 0);
    return [...ink.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, png);
}
/** The cut face's sand; the part itself is blue-grey, and the page behind it dark. */
const isCutFace = ([r, g, b]: number[]): boolean => r! > 110 && r! - b! > 45 && g! > b!;
const isPart = ([r, , b]: number[]): boolean => b! > 60 && b! >= r!;
const slide = (page: any, depth: number) => page.locator('.model3d-cut input').fill(String(depth));

async function measureAndCut(): Promise<void> {
  const page = await open({ viewport: { width: 1360, height: 820 } });
  await show(page, 'models/gear.stl');
  await page.mouse.move(5, 5);
  const opened = await drawn(page);
  const box = await page.locator('.model3d-stage').boundingBox();
  const at = (p: [number, number, number]) => onPage(box, p);
  const click = async (p: { x: number; y: number }, dx = 0, dy = 0) => { await page.mouse.click(p.x + dx, p.y + dy); await page.waitForTimeout(60); };

  // The tooth on +x: its tip's top edge, and the edge down from it.
  await button(page, 'Measure').click();
  await click(at([TIP.x, -TIP.y, 6]), -3, -3);
  check(/second point/.test((await measured(page)) ?? ''), 'measuring: after the first click it asks for the second', await measured(page));
  await click(at([TIP.x, -TIP.y, 0]), 3, 3);
  check((await measured(page))?.startsWith('6.00 (the file gives no unit)') === true, "two clicks near the ends of the gear's 6 thick edge give its length", await measured(page));
  const line = await colour(page, at([TIP.x, -TIP.y, 3]));
  check(Math.min(...line) > 200, 'the line is drawn between them', line);
  await click(at([-TIP.x, TIP.y, 6]));
  await click(at([TIP.x, TIP.y, 6]));
  check((await measured(page))?.startsWith('39.95') === true, 'the next two start a new one: across the gear', await measured(page));
  await page.mouse.move(5, 5);
  await page.screenshot({ path: path.join(shots, '801-measured-desktop.png') });

  // The view and the spots, with the measurement there and Measure on.
  const still = await drawn(page);
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const gestures = async (): Promise<string[]> => {
    const held: string[] = [];
    let last = await drawn(page);
    for (const [what, act] of [
      ['turn', async () => { await page.mouse.move(x, y + 30); await page.mouse.down(); await page.mouse.move(x + 60, y + 50, { steps: 4 }); await page.mouse.up(); }],
      ['zoom', async () => { await page.mouse.wheel(0, -200); }],
      ['move', async () => { await page.mouse.down({ button: 'right' }); await page.mouse.move(x + 90, y + 20, { steps: 4 }); await page.mouse.up({ button: 'right' }); }],
    ] as [string, () => Promise<void>][]) {
      await act();
      const now = await drawn(page);
      if (now !== last) held.push(what);
      last = now;
    }
    return held;
  };
  const words = await measured(page);
  const moved = await gestures();
  check(moved.length === 3 && (await measured(page)) === words, 'with a measurement shown it turns, zooms and moves, and no drag measures', moved);
  await spotButton(page).click();
  await page.mouse.click(x, y + 60);
  await page.mouse.click(x + 60, y + 60);
  const lines = (await typed(page)).split('\n').filter(Boolean);
  check(lines.length > 0 && lines.every((l) => LINE.test(l)) && (await measured(page)) === words, 'with a measurement shown a spot can be marked, and the measurement stays', lines);
  while (await page.locator('button[aria-label^="Remove spot"]').count()) await page.locator('button[aria-label^="Remove spot"]').first().click();
  await spotButton(page).click();
  await button(page, 'Reset view').click();
  await page.mouse.move(5, 5);
  check(still !== opened && (await becomes(page, opened)) && (await measured(page)) === null, 'Reset view takes the measurement away and brings the first view back');

  // The cut. Across y first: halfway, through the hole.
  await button(page, 'Cut through').click();
  const said = () => page.locator('.model3d-cut span').textContent();
  const seen: Record<string, boolean> = {};
  seen['y: the wall is filled'] = isCutFace(await colour(page, at([12, 0, 3]))) && isCutFace(await colour(page, at([-12, 0, 3])));
  seen['y: the hole is open'] = isPart(await colour(page, at([0, 0, 3])));
  seen['y: it says where'] = /^y 0\.00$/.test(await said());
  await page.mouse.move(5, 5);
  await page.screenshot({ path: path.join(shots, '801-cut-y-desktop.png') });
  const halfway = await drawn(page);
  await slide(page, 0.25);
  seen['y: the slider moves it'] = (await drawn(page)) !== halfway && /^y -9\.9[89]$/.test(await said()) && isCutFace(await colour(page, at([0, -TIP.x / 2, 3])));
  await slide(page, 0.5);
  await page.locator('.model3d-cut button:text-is("X")').click();
  seen['x: the wall is filled, the hole open'] = isCutFace(await colour(page, at([0, -12, 3]))) && isPart(await colour(page, at([0, 0, 3]))) && /^x -?0\.00$/.test(await said());
  await slide(page, 0.25);
  seen['x: the slider moves it'] = isCutFace(await colour(page, at([TIP.x / 2, 0, 3])));
  await page.screenshot({ path: path.join(shots, '801-cut-x-desktop.png') });
  await slide(page, 0.5);
  await page.locator('.model3d-cut button:text-is("Z")').click();
  const flat: [number, number, number] = [12, 0, 3];
  seen['z: it is filled round the hole'] = isCutFace(await colour(page, at(flat))) && isCutFace(await colour(page, at([-12, 0, 3]))) && !isCutFace(await colour(page, at([0, 0, 3]))) && /^z 3\.00$/.test(await said());
  await page.screenshot({ path: path.join(shots, '801-cut-z-desktop.png') });
  await slide(page, 0);
  seen['z: at the start nothing is cut'] = isPart(await colour(page, at([12, 0, 6])));
  await slide(page, 0.5);
  check(Object.values(seen).every(Boolean), 'the cut shows the inside, filled, in each direction, and the slider moves it', seen);

  // On the cut: a spot, a measurement across the wall, and the view.
  await spotButton(page).click();
  await click(at(flat));
  const spot = (await typed(page)).trim();
  check(apart(placeIn(spot), flat) < 0.15 && /inside the solid/.test(spot), 'on the cut face a spot is marked where it is', spot);
  await button(page, 'Measure').click();
  await page.locator('.model3d-cut button:text-is("Y")').click();
  await click(at([5 * Math.cos(Math.PI / 64), 0, 6]), 2, -2);
  await click(at([TIP.x, 0, 6]), -2, -2);
  check((await measured(page))?.startsWith('14.98') === true, 'across the cut wall, corner to corner, it measures the wall', await measured(page));
  await page.mouse.move(5, 5);
  await page.screenshot({ path: path.join(shots, '801-cut-and-measured-desktop.png') });
  const wide: string[] = [];
  for (const [name, width, height] of [['tablet', 820, 1180], ['half-1080p', 960, 950], ['half-1440p', 1280, 1300], ['half-16x10', 1280, 1500], ['monitor-5x4', 1280, 1024], ['laptop', 1440, 900], ['desktop', 1920, 1080], ['wide', 2560, 1440]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(shots, `801-size-${name}.png`) });
    if (!(await fits(page))) wide.push(name);
  }
  check(wide.length === 0, 'with both shown everything fits at every common screen shape', wide);
  await page.setViewportSize({ width: 1360, height: 820 });
  const turned = await gestures();
  check(turned.length === 3, 'with a cut shown it turns, zooms and moves', turned);
  await page.locator('button[aria-label^="Remove spot"]').click();
  await button(page, 'Reset view').click();
  await page.mouse.move(5, 5);
  check((await becomes(page, opened)) && (await page.locator('.model3d-cut, .model3d-measured').count()) === 0, 'Reset view takes the cut and the measurement away and brings the first view back');
  await close(page);

  await show(page, 'models/gears.3mf');
  await button(page, 'Cut through').click();
  await page.waitForTimeout(150);
  check(/ mm$/.test(await said()), "a file with a unit: the cut's place is in it", await said());
  await close(page);
  await show(page, 'models/box-ring.glb');
  await button(page, 'Cut through').click();
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(shots, '801-cut-glb.png') });
  check(/^z 0\.0 mm$/.test(await said()), 'a glTF is cut too, in the millimetres its size is given in', await said());
}
const fits = (page: any): Promise<boolean> => page.evaluate(() => {
  const g = globalThis as any;
  const view = g.document.querySelector('.model3d-view').getBoundingClientRect();
  const inside = (q: string) => [...g.document.querySelectorAll(q)].every((e: any) => { const r = e.getBoundingClientRect(); return e.scrollWidth <= e.clientWidth && r.left >= view.left && r.right <= view.right + 0.5 && r.bottom <= g.innerHeight; });
  return g.document.documentElement.scrollWidth <= g.innerWidth && inside('.model3d-bar') && inside('.model3d-cut') && inside('.model3d-marks')
    && [...g.document.querySelectorAll('.model3d-cut input')].every((e: any) => e.clientWidth >= 100);
});

/** The same with fingers, at a phone's width. */
async function phoneMeasureAndCut(): Promise<void> {
  const phone = await open({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await show(phone, 'models/gear.stl');
  const box = await phone.locator('.model3d-stage').boundingBox();
  const at = (p: [number, number, number]) => onPage(box, p);
  const cdp = await phone.context().newCDPSession(phone);
  const drag = async (from: { x: number; y: number }, dx: number, dy: number) => {
    const point = (k: number) => ({ touchPoints: [{ x: from.x + dx * k, y: from.y + dy * k, id: 0 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', ...point(0) });
    for (const k of [0.3, 0.6, 1]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', ...point(k) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await button(phone, 'Measure').tap();
  for (const p of [at([-TIP.x, TIP.y, 6]), at([TIP.x, TIP.y, 6])]) {
    await phone.touchscreen.tap(p.x + 1, p.y - 2);
    await phone.waitForTimeout(100);
  }
  const words = await measured(phone);
  check(!!words?.startsWith('39.95'), 'on a phone two taps measure across the gear', words);
  await phone.screenshot({ path: path.join(shots, '801-measured-phone.png') });
  const before = await drawn(phone);
  await drag({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, 60, 20);
  check((await drawn(phone)) !== before && (await measured(phone)) === words, 'on a phone, with Measure on, one finger turns it and measures nothing');
  await button(phone, 'Reset view').tap();
  await button(phone, 'Cut through').tap();
  const filled = isCutFace(await colour(phone, at([12, 0, 3])));
  const range = await phone.locator('.model3d-cut input').boundingBox();
  const whereWas = await phone.locator('.model3d-cut span').textContent();
  await phone.screenshot({ path: path.join(shots, '801-cut-phone.png') });
  await drag({ x: range.x + range.width / 2, y: range.y + range.height / 2 }, -range.width / 4, 0);
  const where = await phone.locator('.model3d-cut span').textContent();
  check(filled && whereWas === 'y 0.00' && /^y -\d/.test(where), 'on a phone the cut is filled, and a finger on the slider moves it', { whereWas, where });
  check(await fits(phone), 'the buttons, the cut and its slider fit the width');
}

async function desktopApp(program: string): Promise<void> {
  const app = await _electron.launch({ executablePath: program, args: [path.join(repo, 'desktop', 'main.ts')], env: process.env, timeout: 30000 });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(20000);
    listen(page);
    await page.waitForURL(`http://127.0.0.1:${PORT}/**`);
    await page.evaluate(() => (location.hash = '#/s/s1'));
    for (const [file, line] of MODELS) {
      await show(page, `models/${file}`);
      const said = await page.locator('.model3d-bar span').textContent();
      const first = await drawn(page);
      const box = await page.locator('.model3d-stage').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2 + 30, { steps: 4 });
      await page.mouse.up();
      check(line.test(said) && (await drawn(page)) !== first, `in the desktop app ${file} opens and a drag turns it`, said);
      if (file === 'gears.3mf') await page.screenshot({ path: path.join(shots, '545-desktop-app-gears-3mf.png') });
      await close(page);
    }
  } finally {
    await app.close();
  }
}

try {
  // At once: each has a page of its own.
  await Promise.all([formats(), refusals(), phoneWidth(), spots(), phoneSpots(), measureAndCut(), phoneMeasureAndCut(), ...(process.env.ELECTRON ? [desktopApp(process.env.ELECTRON)] : [])]);
  check(problems.length === 0, "no error on the page and nothing refused by its policy", problems.slice(0, 5));
  check(await sees(await open({})), 'and that check sees a refusal when there is one');
  check(!other.some((o) => /model3d|image|assets/.test(o)), 'every part of the viewer and every file of a model was served', [...new Set(other)]);
} finally {
  await browser.close();
  await server.close?.();
  manager.detachAll();
}
console.log(failures ? `${failures} FAILED` : 'all held');
process.exit(failures ? 1 : 0);
