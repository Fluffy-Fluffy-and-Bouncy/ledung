// Loopback for issue #734: in real Chrome, a video or audio file whose load breaks off says it stopped loading, with
// Retry that plays it, not "can't play this format"; a ProRes .mov Chrome can't decode still gets the format sentence.
// Not in CI (it starts Chrome and needs ffmpeg).
//
//   npm run build && node test/loopback/media-fault.ts [port, default 4396] [proxy port, default port + 1] [chrome path]
//
// Ledung runs in this process on 127.0.0.1:<port> with its data in .test/media-fault/ (never the real folder): one
// project, one session whose chat links a video, and one open question whose evidence is that video, an MP3 and a
// ProRes .mov, made with ffmpeg. Chrome (headless, its own profile there too) opens the page through a small proxy on
// <proxy port> that, while cutting is on, drops every media connection after CUT_BYTES, as a dropped relay link does
// (the investigation on issue #734). Driven over the DevTools protocol with Node's own WebSocket:
//   1. cutting on: the question's video and audio say they stopped loading, with Retry and Download, never the format;
//      the browser's own words show under them;
//   2. cutting off, Retry: each plays (metadata loaded, the video with its picture);
//   3. the ProRes .mov, never cut: the format sentence, no Retry;
//   4. the side panel's video from the chat's link, cutting on: stopped loading; Retry with cutting off plays it.
// Screenshots go to .test/media-fault/. Exit 0 when every check holds; each check prints PASS or FAIL.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const repo = path.resolve(import.meta.dirname, '..', '..');
const work = path.join(repo, '.test', 'media-fault');
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(path.join(work, 'data'), { recursive: true });
// Before Ledung's modules read them: its data and config here, never the real ones.
process.env.LEDUNG_DATA_DIR = path.join(work, 'data');
process.env.LEDUNG_CONFIG = path.join(work, 'config.json');

const PORT = Number(process.argv[2] ?? 4396);
const PROXY = Number(process.argv[3] ?? PORT + 1);
const CHROME = process.argv[4] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TOKEN = 'b'.repeat(64);
const ORIGIN = `http://127.0.0.1:${PROXY}`;
/**
 * How much of a media answer gets through before the proxy drops the connection: less than a player needs for the
 * file's head, the case the issue is about (a load that fails before metadata reads as code 4, "Format error"). With
 * more, Chrome has the head, keeps its player and stalls rather than failing.
 */
const CUT_BYTES = 8 * 1024;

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

// --- The media, made with ffmpeg. ------------------------------------------------------------------------------------
const project = path.join(work, 'project');
fs.mkdirSync(project, { recursive: true });
const ff = (...args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { cwd: project });
// The kind Martin's file was (issue #734, lead's note): VP9 profile 0, yuv420p, 1920×1080.
ff('-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=25', '-t', '6', '-c:v', 'libvpx-vp9', '-b:v', '2M', '-pix_fmt', 'yuv420p', 'clip.webm');
ff('-f', 'lavfi', '-i', 'sine=frequency=440:duration=30', '-b:a', '320k', 'tone.mp3');
ff('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25', '-t', '2', '-c:v', 'prores_ks', '-profile:v', '3', 'prores.mov');
for (const f of ['clip.webm', 'tone.mp3', 'prores.mov']) console.log(`made ${f}: ${fs.statSync(path.join(project, f)).size} bytes`);

// --- Ledung, in this process, on the built page. ---------------------------------------------------------------------
const store = new Store(openDatabase(path.join(work, 'data', 'ledung.db')));
const config = parseConfig({ port: PORT, projects: [{ name: 'p', runner: 'local', path: project }] });
const manager = refuseRealSignInStores(new SessionManager(config, store, () => {}));
store.createSession({ id: 's1', project: 'p', runner: 'local', title: 'Media session', parentId: null, permissionMode: 'default', role: 'session' });
store.addMessage('s1', 'sdk', { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'The clip: [clip.webm](clip.webm).' }] } });
const m = manager as unknown as { management: { evidence(id: string, e: { file: string; caption: string }[]): { file: string; caption: string; kind?: string }[] } };
const evidenceFiles = m.management.evidence('s1', [
  { file: 'clip.webm', caption: 'The clip' },
  { file: 'tone.mp3', caption: 'The tone' },
  { file: 'prores.mov', caption: 'The ProRes clip' },
]);
check(evidenceFiles.map((e) => e.kind).join() === 'video,audio,video', 'ask_user takes the video, the audio and the .mov as media evidence', evidenceFiles);
const q = store.createQuestion({ sessionId: 's1', question: 'Watch these', options: ['Good', 'Change it'], addressedTo: 'user', details: { title: 'Watch these', tier: 'Process', issue: 'Does it play?', evidenceFiles } as never });
const server = new LedungServer({ port: PORT, token: TOKEN, store, manager });
await server.listen();

// --- The proxy Chrome talks to: passes everything; while `cutting`, drops media connections after CUT_BYTES. --------
let cutting = false;
const cuts: string[] = [];
// The .mov (evidence 2) is never cut: its failure must be the format's alone.
const isMedia = (url: string) => /\/media(\?|$)|\/(video|audio)\?/.test(url) && !url.includes('/evidence/2/');
const proxy = http.createServer((req, res) => {
  const up = http.request({ agent: false, host: '127.0.0.1', port: PORT, method: req.method, path: req.url, headers: { ...req.headers, host: `127.0.0.1:${PORT}`, ...(req.headers.origin ? { origin: `http://127.0.0.1:${PORT}` } : {}) } }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    if (!(cutting && isMedia(req.url ?? ''))) {
      r.pipe(res);
      return;
    }
    let sent = 0;
    r.on('data', (chunk: Buffer) => {
      if (sent >= CUT_BYTES) return;
      const part = chunk.subarray(0, CUT_BYTES - sent);
      sent += part.length;
      res.write(part);
      if (sent >= CUT_BYTES) {
        cuts.push(`${req.url} ${req.headers.range ?? ''}`);
        r.destroy();
        setTimeout(() => res.socket?.destroy(), 10);
      }
    });
    r.on('end', () => res.end());
  });
  up.on('error', () => res.socket?.destroy());
  req.pipe(up);
});
// The live connection, passed through as it is; its sockets are kept to be closed at the end.
const piped = new Set<{ destroy(): void }>();
proxy.on('upgrade', (req, socket, head) => {
  piped.add(socket);
  const up = http.request({ agent: false, host: '127.0.0.1', port: PORT, method: req.method, path: req.url, headers: { ...req.headers, host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}` } });
  up.on('upgrade', (r, upSocket, upHead) => {
    socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(r.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
    if (upHead.length) socket.write(upHead);
    if (head.length) upSocket.write(head);
    piped.add(upSocket);
    upSocket.pipe(socket).pipe(upSocket);
  });
  up.on('error', () => socket.destroy());
  up.end();
});
await new Promise<void>((r) => proxy.listen(PROXY, '127.0.0.1', r));

// --- Chrome over the DevTools protocol. ------------------------------------------------------------------------------
const DEBUG = PORT + 1000;
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${path.join(work, 'chrome')}`, '--no-first-run', '--no-default-browser-check',
  '--force-dark-mode', '--window-size=1200,1400', '--autoplay-policy=no-user-gesture-required', 'about:blank',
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
  const until = async <T>(expression: string, what: string, ms = 30000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await run<T>(expression);
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}; the media blocks: ${JSON.stringify(await run(`[...document.querySelectorAll('.rev-media, .file-body')].map((b) => b.outerHTML.slice(0, 400))`))}; cut: ${JSON.stringify(cuts)}`);
      await sleep(200);
    }
  };
  const shot = async (name: string) => {
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' }) as { data: string };
    fs.writeFileSync(path.join(work, name), Buffer.from(data, 'base64'));
  };
  // The page shows the videos first, then the audio: block 0 the clip, 1 the .mov, 2 the tone.
  // What one media block shows: its sentence, its buttons and links, the browser's words, and its player's state.
  const block = (sel: string, i = 0) => `(() => {
    const b = document.querySelectorAll(${JSON.stringify(sel)})[${i}]; if (!b) return null;
    const err = b.querySelector('.media-fault .error'); const p = b.querySelector('video, audio');
    return { error: err ? err.textContent : null, retry: !![...b.querySelectorAll('button')].find((x) => x.textContent === 'Retry'),
      download: b.querySelector('.media-fault a') ? b.querySelector('.media-fault a').getAttribute('href') : null,
      detail: b.querySelector('.media-fault-detail') ? b.querySelector('.media-fault-detail').textContent : null,
      player: p ? { ready: p.readyState, width: p.videoWidth || 0, error: p.error ? p.error.code + ' ' + p.error.message : null } : null };
  })()`;
  const evBlock = (n: number) => block('.rev-media', n);
  type Seen = { error: string | null; retry: boolean; download: string | null; detail: string | null; player: { ready: number; width: number; error: string | null } | null };

  await cdp('Page.enable');
  await cdp('Network.enable');
  await cdp('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await cdp('Network.setCookie', { name: 'ledung_auth', value: TOKEN, url: ORIGIN, httpOnly: true, sameSite: 'Strict' });

  // 1. The question, every media connection cut after CUT_BYTES.
  cutting = true;
  await cdp('Page.navigate', { url: `${ORIGIN}/#/waiting/q/${q.id}` });
  await until('document.querySelectorAll(".rev-media").length === 3', 'the three media blocks');
  const clip = await until<Seen>(`(() => { const s = ${evBlock(0)}; return s && s.error ? s : null; })()`, 'the video to fail');
  const tone = await until<Seen>(`(() => { const s = ${evBlock(2)}; return s && s.error ? s : null; })()`, 'the audio to fail');
  console.log('cut video:', JSON.stringify(clip), '\ncut audio:', JSON.stringify(tone), '\nconnections cut:', cuts.length);
  check(cuts.length > 0, 'the proxy did cut media connections', cuts);
  check(/^The video stopped loading/.test(clip.error ?? '') && !/can't play/.test(clip.error ?? ''), 'evidence video, cut: says it stopped loading, not the format', clip.error);
  check(clip.retry && clip.download === `/api/questions/${q.id}/evidence/0/media?download=1`, 'evidence video, cut: Retry and Download', clip);
  check(!!clip.detail?.startsWith('The browser said: '), "evidence video, cut: the browser's own words under it", clip.detail);
  check(/^The audio file stopped loading/.test(tone.error ?? '') && tone.retry && !!tone.download, 'evidence audio, cut: stopped loading, with Retry and Download', tone);
  // 3. The ProRes .mov, never cut: the format sentence.
  const prores = await until<Seen>(`(() => { const s = ${evBlock(1)}; return s && s.error ? s : null; })()`, 'the .mov to fail');
  console.log('prores:', JSON.stringify(prores));
  check(/^This browser can't play this video\./.test(prores.error ?? '') && !prores.retry && !!prores.download, 'ProRes .mov: the format sentence, Download, no Retry', prores);
  await run('document.querySelector(".rev-media").scrollIntoView({ block: "start" }), true');
  await shot('question-cut.png');

  // 2. The connection back; Retry plays each.
  cutting = false;
  await run(`[...document.querySelectorAll('.rev-media')].filter((_, i) => i !== 1).forEach((b) => [...b.querySelectorAll('button')].find((x) => x.textContent === 'Retry').click()), true`);
  const clipBack = await until<Seen>(`(() => { const s = ${evBlock(0)}; return s && s.player && s.player.ready >= 1 ? s : null; })()`, 'the video to load again');
  const toneBack = await until<Seen>(`(() => { const s = ${evBlock(2)}; return s && s.player && s.player.ready >= 1 ? s : null; })()`, 'the audio to load again');
  check(clipBack.error === null && clipBack.player!.width === 1920, 'evidence video, Retry: loads, picture 1920 wide, no sentence', clipBack);
  check(toneBack.error === null && toneBack.player!.error === null, 'evidence audio, Retry: loads, no sentence', toneBack);
  const played = await run<number>(`(async () => { const v = document.querySelector('.rev-media video'); v.muted = true; await v.play(); await new Promise((r) => setTimeout(r, 1500)); v.pause(); return v.currentTime; })()`);
  check(played > 0.5, 'evidence video, Retry: it plays', played);
  await shot('question-retried.png');

  // 4. The side panel's video, from the chat's link.
  cutting = true;
  cuts.length = 0;
  await cdp('Page.navigate', { url: `${ORIGIN}/#/s/s1` });
  await until('!!document.querySelector("a.file-link")', 'the chat link');
  await run('[...document.querySelectorAll("a.file-link")].find((a) => a.textContent.includes("clip.webm")).click(), true');
  const panel = await until<Seen>(`(() => { const s = ${block('.file-body')}; return s && s.error ? s : null; })()`, 'the side panel video to fail');
  console.log('side panel, cut:', JSON.stringify(panel));
  check(/^The video stopped loading/.test(panel.error ?? '') && panel.retry && panel.download === '/api/sessions/s1/video?path=clip.webm&download=1', 'side panel video, cut: stopped loading, Retry, Download', panel);
  await shot('side-panel-cut.png');
  const dl = await fetch(`${ORIGIN}${panel.download}`, { headers: { cookie: `ledung_auth=${TOKEN}` } });
  check(dl.status === 200 && /attachment; filename="clip.webm"/.test(dl.headers.get('content-disposition') ?? ''), "side panel's Download sends the file as a download", { status: dl.status, cd: dl.headers.get('content-disposition') });
  await dl.body?.cancel();
  cutting = false;
  await run(`[...document.querySelectorAll('.file-body button')].find((x) => x.textContent === 'Retry').click(), true`);
  const panelBack = await until<Seen>(`(() => { const s = ${block('.file-body')}; return s && s.player && s.player.ready >= 1 ? s : null; })()`, 'the side panel video to load again');
  check(panelBack.error === null && panelBack.player!.width === 1920, 'side panel video, Retry: loads, picture 1920 wide', panelBack);
} finally {
  ws?.close();
  chrome.kill();
  // The proxy first: its piped live connections would keep Ledung's server from closing.
  for (const s of piped) s.destroy();
  proxy.closeAllConnections();
  proxy.close();
  // A live connection that came through the proxy can leave Ledung's close waiting on its handshake; the script exits
  // below either way, which ends everything it started.
  await Promise.race([server.close(), sleep(3000)]);
}
console.log(failures ? `${failures} check(s) failed` : 'every check holds');
process.exit(failures ? 1 : 0);
