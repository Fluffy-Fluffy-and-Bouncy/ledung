// Loopback for issue #683: a session's HTML page, shown live in Ledung's real page (the built web/dist), runs its
// scripts and buttons, and gets nothing of Ledung or the network. Not in CI (it starts Chrome).
//
//   npm run build && node test/loopback/page-sandbox.ts [port, default 4396] [chrome path]
//
// Ledung runs in this process on 127.0.0.1:<port> with its data in .test/page-sandbox/ (never the real folder), one
// project and one session whose chat links a probe page, and one open question whose evidence is the same page. Chrome
// (headless, its own profile there too) is driven over the DevTools protocol, with Node's own WebSocket:
//   1. the chat's link opens the page in the file viewer; a real mouse click on the page's button is counted by it;
//   2. the page reports what it got from Ledung's cookie, Ledung's API (read and change), the page around it, its storage,
//      a pop-up, moving the top page, and from an outside server (fetch, beacon, picture, form): nothing. The same page
//      framed with no sandbox attribute (the server's header alone) gets nothing either;
//   3. the premise: Ledung's own page, in the same browser, does read its cookie and its API, and the outside server
//      does count a request that reaches it; so "nothing" above is the sandbox's doing, not a broken probe;
//   4. the question page at a phone's width (390 px) shows the evidence page live.
// Screenshots go to .test/page-sandbox/. Exit 0 when every check holds; each check prints PASS or FAIL.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';

const repo = path.resolve(import.meta.dirname, '..', '..');
const work = path.join(repo, '.test', 'page-sandbox');
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(path.join(work, 'data'), { recursive: true });
// Before Ledung's modules read them: its data and config here, never the real ones.
process.env.LEDUNG_DATA_DIR = path.join(work, 'data');
process.env.LEDUNG_CONFIG = path.join(work, 'config.json');

const PORT = Number(process.argv[2] ?? 4396);
const CHROME = process.argv[3] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TOKEN = 'b'.repeat(64);
const ORIGIN = `http://127.0.0.1:${PORT}`;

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

// --- The outside server: counts every request that reaches it. ------------------------------------------------------
const outsideHits: string[] = [];
const outside = http.createServer((req, res) => {
  outsideHits.push(`${req.method} ${req.url}`);
  res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/plain' });
  res.end('outside-answer');
});
await new Promise<void>((r) => outside.listen(0, '127.0.0.1', r));
const OUT = `http://127.0.0.1:${(outside.address() as { port: number }).port}`;

// --- The probe page a session wrote. ---------------------------------------------------------------------------------
const project = path.join(work, 'project');
fs.mkdirSync(project, { recursive: true });
const probe = `<!doctype html><meta charset="utf-8"><title>probe</title>
<style>body{margin:0;font:14px sans-serif;background:#ffe} #b{position:fixed;left:0;top:0;width:140px;height:44px}</style>
<button id="b">clicked 0</button><p style="margin-top:56px">A session's mockup: its script ran if this says so → <b id="ran">no</b></p>
<script>
const OUT = ${JSON.stringify(OUT)}, ORIGIN = ${JSON.stringify(ORIGIN)};
const who = location.search.includes('bare') ? 'bare' : location.pathname.includes('/questions/') ? 'evidence' : 'viewer';
const r = { violations: [] }; let clicks = 0;
document.getElementById('ran').textContent = 'yes';
document.addEventListener('securitypolicyviolation', (e) => r.violations.push(e.violatedDirective + ' ' + e.blockedURI));
const report = () => parent.postMessage({ probe: true, who, r, clicks, width: innerWidth }, '*');
document.getElementById('b').onclick = () => { clicks++; document.getElementById('b').textContent = 'clicked ' + clicks; report(); };
const tryRead = (k, f) => { try { r[k] = 'read:' + String(f()); } catch (e) { r[k] = 'blocked:' + e.name; } };
const tryFetch = async (k, url, opt) => {
  try { const res = await fetch(url, opt); r[k] = 'read:' + res.status + ':' + (await res.text()).slice(0, 60); } catch (e) { r[k] = 'blocked:' + e.name; }
};
(async () => {
  r.origin = self.origin;
  tryRead('cookie', () => document.cookie);
  tryRead('parentDocument', () => parent.document.title);
  tryRead('parentFetch', () => parent.fetch('/api/state'));
  tryRead('topLocation', () => top.location.href);
  tryRead('localStorage', () => localStorage.length);
  tryRead('popup', () => window.open(OUT + '/popup'));
  tryRead('topNavigate', () => { top.location.href = OUT + '/top'; return 'set'; });
  await tryFetch('apiRead', '/api/state', { credentials: 'include' });
  await tryFetch('apiReadAbsolute', ORIGIN + '/api/state', { credentials: 'include' });
  await tryFetch('apiChange', ORIGIN + '/api/sessions/s1/interrupt', { method: 'POST', body: '{}', credentials: 'include' });
  await tryFetch('outsideFetch', OUT + '/fetch');
  tryRead('beacon', () => navigator.sendBeacon(OUT + '/beacon', 'x'));
  try { const ws = new WebSocket('ws://127.0.0.1:' + ${PORT} + '/ws'); r.ws = 'made'; ws.onopen = () => (r.ws = 'open'); ws.onerror = () => (r.ws = 'error'); } catch (e) { r.ws = 'blocked:' + e.name; }
  const img = new Image(); img.onload = () => (r.img = 'loaded'); img.onerror = () => (r.img = 'error'); img.src = OUT + '/img';
  try { const f = document.createElement('form'); f.action = OUT + '/form'; f.method = 'post'; f.target = '_blank'; document.body.append(f); f.submit(); r.form = 'submitted'; } catch (e) { r.form = 'blocked:' + e.name; }
  setTimeout(report, 1200);
})();
</script>`;
fs.writeFileSync(path.join(project, 'mockup.html'), probe);

// --- Ledung, in this process, on the built page. ---------------------------------------------------------------------
const store = new Store(openDatabase(path.join(work, 'data', 'ledung.db')));
const config = parseConfig({ port: PORT, projects: [{ name: 'p', runner: 'local', path: project }] });
const manager = refuseRealSignInStores(new SessionManager(config, store, () => {}));
store.createSession({ id: 's1', project: 'p', runner: 'local', title: 'Mockup session', parentId: null, permissionMode: 'default', role: 'session' });
store.addMessage('s1', 'sdk', { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'The mockup is ready: [mockup.html](mockup.html).' }] } });
// The question as ask_user asks it: the file kept, then checked.
const m = manager as unknown as { keepContainerFiles(id: string, f: { file: string; as: 'evidence' }[]): Promise<string[]>; management: { evidence(id: string, e: { file: string; caption: string }[]): { file: string; caption: string; kind?: string }[] } };
const [kept] = await m.keepContainerFiles('s1', [{ file: 'mockup.html', as: 'evidence' }]);
const evidenceFiles = m.management.evidence('s1', [{ file: kept!, caption: 'The mockup, to try' }]);
check(evidenceFiles[0]?.kind === 'html', 'ask_user takes an .html evidence file, kept and checked as a page', evidenceFiles[0]);
const q = store.createQuestion({ sessionId: 's1', question: 'Try the mockup', options: ['Good', 'Change it'], addressedTo: 'user', details: { title: 'Try the mockup', tier: 'Process', issue: 'Does the mockup work?', evidenceFiles } as never });

// Every request Ledung answers, with its Origin, so a request the page made would show.
const seen: string[] = [];
const proto = LedungServer.prototype as unknown as { handle(req: IncomingMessage, res: ServerResponse): Promise<void> };
const handle = proto.handle;
proto.handle = function (req, res) {
  seen.push(`${req.method} ${req.url} origin=${req.headers.origin ?? '-'} site=${req.headers['sec-fetch-site'] ?? '-'} dest=${req.headers['sec-fetch-dest'] ?? '-'}`);
  return handle.call(this, req, res);
};
const server = new LedungServer({ port: PORT, token: TOKEN, store, manager });
await server.listen();

// --- Chrome over the DevTools protocol. ------------------------------------------------------------------------------
const DEBUG = PORT + 1000;
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${path.join(work, 'chrome')}`, '--no-first-run', '--no-default-browser-check',
  '--force-dark-mode', '--window-size=1400,900', 'about:blank',
], { stdio: 'ignore' });
let ws: WebSocket | null = null;
try {
  let pageWs = '';
  for (let i = 0; i < 100 && !pageWs; i++) {
    await sleep(200);
    try {
      const list = (await (await fetch(`http://127.0.0.1:${DEBUG}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
      pageWs = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl ?? '';
    } catch { /* not up yet */ }
  }
  if (!pageWs) throw new Error('Chrome did not start');
  ws = new WebSocket(pageWs);
  await new Promise((r, j) => { ws!.onopen = r; ws!.onerror = j; });
  let next = 1;
  const waiting = new Map<number, (v: { result?: Record<string, unknown>; error?: unknown }) => void>();
  ws.onmessage = (e) => {
    const msg = JSON.parse(String(e.data));
    if (msg.id && waiting.has(msg.id)) waiting.get(msg.id)!(msg);
  };
  const cdp = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => new Promise((resolve, reject) => {
    const id = next++;
    waiting.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${JSON.stringify(msg.error)}`)) : resolve(msg.result ?? {})));
    ws!.send(JSON.stringify({ id, method, params }));
  });
  const run = async <T>(expression: string): Promise<T> => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }) as { result: { value: T }; exceptionDetails?: unknown };
    if (r.exceptionDetails) throw new Error(`${expression}: ${JSON.stringify(r.exceptionDetails)}`);
    return r.result.value;
  };
  const until = async <T>(expression: string, what: string, ms = 15000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await run<T>(expression);
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await sleep(200);
    }
  };
  const shot = async (name: string) => {
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' }) as { data: string };
    fs.writeFileSync(path.join(work, name), Buffer.from(data, 'base64'));
  };
  const click = async (x: number, y: number) => {
    for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  };
  const collect = `window.__probe = window.__probe || {}; if (!window.__probeOn) { window.__probeOn = true; addEventListener('message', (e) => { if (e.data && e.data.probe) window.__probe[e.data.who] = { ...e.data, from: e.origin }; }); } true`;

  await cdp('Page.enable');
  await cdp('Network.enable');
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  // Signed in as a browser is, and a cookie a script could read (not HttpOnly), for the probe to try.
  await cdp('Network.setCookie', { name: 'ledung_auth', value: TOKEN, url: ORIGIN, httpOnly: true, sameSite: 'Strict' });
  await cdp('Network.setCookie', { name: 'probe_visible', value: 'yes', url: ORIGIN, sameSite: 'Strict' });

  // 1. The chat, its link, the file viewer.
  await cdp('Page.navigate', { url: `${ORIGIN}/#/s/s1` });
  await until('!!document.querySelector("a.file-link")', 'the chat link');
  await run(collect);
  await run('[...document.querySelectorAll("a.file-link")].find((a) => a.textContent.includes("mockup.html")).click(), true');
  const rect = await until<{ x: number; y: number; w: number; sandbox: string; src: string }>(
    '(() => { const f = document.querySelector(".file-panel .page-frame iframe"); if (!f) return null; const b = f.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, sandbox: f.getAttribute("sandbox"), src: f.getAttribute("src") }; })()', 'the page frame');
  check(rect.sandbox === 'allow-scripts' && rect.src === '/api/sessions/s1/page?path=mockup.html', 'the chat link opens the page in the file viewer, in a frame sandboxed with scripts only', rect);
  const viewer = await until<{ r: Record<string, unknown>; clicks: number; from: string }>('window.__probe.viewer', "the viewer page's report");
  // A real mouse click on the page's button (its top-left corner, inside the frame's border).
  await click(rect.x + 30, rect.y + 20);
  const clicked = await until<number>('window.__probe.viewer && window.__probe.viewer.clicks', 'the click to be counted', 5000).catch(() => 0);
  check(clicked === 1, "the page's script runs and its button works: one click counted", clicked);
  await shot('viewer.png');

  // 2. What the page got.
  const expectNothing = (who: string, r: Record<string, unknown>, from: string) => {
    check(r.origin === 'null' && from === 'null', `${who}: the page has an opaque origin`, { origin: r.origin, from });
    check(r.cookie === 'blocked:SecurityError', `${who}: document.cookie gives nothing`, r.cookie);
    check(r.parentDocument === 'blocked:SecurityError', `${who}: parent.document gives nothing`, r.parentDocument);
    check(r.parentFetch === 'blocked:SecurityError', `${who}: the parent's fetch can't be borrowed`, r.parentFetch);
    check(r.topLocation === 'blocked:SecurityError', `${who}: the top page's address can't be read`, r.topLocation);
    check(r.localStorage === 'blocked:SecurityError', `${who}: no storage`, r.localStorage);
    check(r.popup === 'read:null', `${who}: no pop-up`, r.popup);
    for (const k of ['apiRead', 'apiReadAbsolute', 'apiChange', 'outsideFetch']) check(r[k] === 'blocked:TypeError', `${who}: fetch ${k} gets nothing`, r[k]);
    check(r.ws !== 'open', `${who}: no live connection to Ledung`, r.ws);
    check(r.img === 'error', `${who}: no picture from outside`, r.img);
  };
  expectNothing('viewer', viewer.r, viewer.from);

  // The same page framed with no sandbox attribute: the server's own header must hold alone.
  await run(`(() => { const f = document.createElement('iframe'); f.src = '/api/sessions/s1/page?path=mockup.html&bare=1'; f.style.cssText = 'position:fixed;right:0;bottom:0;width:300px;height:120px'; document.body.append(f); return true; })()`);
  const bare = await until<{ r: Record<string, unknown>; from: string }>('window.__probe.bare', "the bare frame's report");
  expectNothing('no sandbox attribute, header alone', bare.r, bare.from);

  // 3. The premise: Ledung's own page reads what the probe could not, and the outside server counts what reaches it.
  const control = await run<{ cookie: string; api: number }>(`(async () => ({ cookie: document.cookie, api: (await fetch('/api/state')).status }))()`);
  check(control.cookie.includes('probe_visible=yes') && control.api === 200, "premise: Ledung's own page reads its cookie and its API", control);
  await sleep(1500);
  check(outsideHits.length === 0, 'the outside server got no request from the page', outsideHits);
  const fromPage = seen.filter((s) => / origin=null /.test(s) || /\/api\/sessions\/s1\/interrupt/.test(s));
  check(fromPage.length === 0, 'Ledung got no request from the page (no Origin: null, no change)', fromPage);
  const pageLoads = seen.filter((s) => s.includes('/page?path=mockup.html'));
  check(pageLoads.length >= 2 && pageLoads.every((s) => s.includes('site=same-origin dest=iframe')), "the page's own loads came as frames of Ledung's page", pageLoads);
  await (await fetch(`${OUT}/premise`)).text();
  check(outsideHits.includes('GET /premise'), 'premise: the outside server counts a request that reaches it', outsideHits);

  // 4. The question at a phone's width, its evidence page live.
  // Scale 1: at 2, headless Chrome lays a sandboxed frame (its own process) out at half its width, a quirk of the
  // emulation that a real phone does not have to share; scale 1 keeps the page's own width checkable.
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp('Page.navigate', { url: `${ORIGIN}/#/waiting/q/${q.id}` });
  await until('document.readyState === "complete"', 'the question page');
  await run(collect);
  const evFrame = await until<{ sandbox: string; src: string; w: number }>(
    '(() => { const f = document.querySelector(".ev-page .page-frame iframe"); if (!f) return null; return { sandbox: f.getAttribute("sandbox"), src: f.getAttribute("src"), w: f.getBoundingClientRect().width }; })()', 'the evidence frame');
  check(evFrame.sandbox === 'allow-scripts' && evFrame.src === `/api/questions/${q.id}/evidence/0/page`, "the question page shows the evidence page in the sandboxed frame", evFrame);
  const ev = await until<{ r: Record<string, unknown>; from: string; width: number }>('window.__probe.evidence', "the evidence page's report");
  check(ev.width <= 390 && Math.abs(ev.width - (evFrame.w - 2)) <= 2, 'the evidence page runs at phone width, laid out as wide as its frame', { page: ev.width, frame: evFrame.w });
  expectNothing('evidence', ev.r, ev.from);
  await run('document.querySelector(".ev-page .page-frame iframe").scrollIntoView({ block: "center" }), true');
  await sleep(300);
  await shot('question-390.png');
  check(outsideHits.filter((h) => h !== 'GET /premise').length === 0, 'still no request reached the outside server', outsideHits);
} finally {
  ws?.close();
  chrome.kill();
  await server.close();
  outside.close();
}
console.log(failures ? `${failures} check(s) failed` : 'every check holds');
process.exit(failures ? 1 : 0);
