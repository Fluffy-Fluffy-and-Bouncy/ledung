// Issue #734: Ledung's four players (the side panel's video and audio, a question's video and audio evidence) say what
// really failed. A load that broke off used to read "This browser can't play this video …": Chrome gives a dropped load
// MediaError code 4 with "MEDIA_ELEMENT_ERROR: Format error", the code an unsupported format gets, and the one-byte
// probe behind the sentence still came back fine (the investigation on issue #734). The players are drawn in a small
// browser stand-in (happy-dom), as test/audio-player.test.ts does, and every file they ask for comes from a real local
// HTTP server that can serve, cut a connection mid-body, stall, or refuse, so the probe meets real network failures.
// What the player itself said (its error code and message) is set on the element, since the stand-in plays nothing.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, stop } from 'esbuild';
import { Window } from 'happy-dom';
import { WAIT_MS } from './limits.ts';

const root = path.join(import.meta.dirname, '..');
let page: any;
let dir: string;
let win: Window;
let server: http.Server;
let base: string;
const realFetch = globalThis.fetch;

/** What the local server does with a media request: serve it, cut it after 100 KiB, send nothing, or refuse it. */
let mode: 'serve' | 'drop' | 'stall' | 'refuse' | 'relay-error' = 'serve';
/** Every media request the server saw, with its Range. */
let asked: { url: string; range: string | undefined }[] = [];
const FILE = Buffer.alloc(300 * 1024, 7);
const REFUSAL = 'clip.mov is not really a QuickTime video.';
/** Chrome's words, from the investigation on issue #734: a dropped load, and a ProRes .mov it can't decode. */
const LOAD_FAILED = 'MEDIA_ELEMENT_ERROR: Format error';
const PRORES = 'PipelineStatus::DEMUXER_ERROR_NO_SUPPORTED_STREAMS: FFmpegDemuxer: no supported streams';

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (/^\/api\/questions\/\d+\/evidence\/\d+$/.test(url.pathname)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ file: 'x', content: '', media: { changed: false } }));
      return;
    }
    asked.push({ url: url.pathname + url.search, range: req.headers.range });
    const type = url.pathname.endsWith('/audio') || url.pathname.endsWith('/1/media') ? 'audio/mpeg' : /\.mov\b|mov$/.test(url.search) ? 'video/quicktime' : 'video/webm';
    if (mode === 'refuse') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: REFUSAL }));
      return;
    }
    if (mode === 'relay-error') {
      res.writeHead(502, { 'Content-Type': 'text/html' });
      res.end('<html><body>Bad gateway</body></html>');
      return;
    }
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Math.min(Number(m[2]), FILE.length - 1) : FILE.length - 1;
    res.writeHead(m ? 206 : 200, {
      'Content-Type': type,
      'Content-Length': String(end - start + 1),
      ...(m ? { 'Content-Range': `bytes ${start}-${end}/${FILE.length}` } : {}),
    });
    if (mode === 'stall') return; // The head, then nothing: the connection hangs.
    if (mode === 'drop') {
      res.write(FILE.subarray(start, start + 100 * 1024));
      setTimeout(() => res.socket?.destroy(), 20);
      return;
    }
    res.end(FILE.subarray(start, end + 1));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  win = new Window({ url: `${base}/` });
  for (const key of ['window', 'document', 'localStorage', 'location', 'history', 'getComputedStyle', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'CSS']) {
    Object.defineProperty(globalThis, key, { value: (win as any)[key], configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as any).MessageChannel = class {
    port1: { onmessage: ((e: unknown) => void) | null } = { onmessage: null };
    port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.({})) };
  };
  // The page's own addresses are relative; they go to the local server over the real network.
  globalThis.fetch = ((input: string, init?: RequestInit) => realFetch(new URL(String(input), `${base}/`), init)) as typeof fetch;

  dir = mkdtempSync(path.join(tmpdir(), 'ledung-media-fault-'));
  const out = path.join(dir, 'page.mjs');
  await build({
    stdin: {
      contents: [
        "export { ProjectVideo } from './web/src/components/ProjectVideo.tsx';",
        "export { ProjectAudio } from './web/src/components/ProjectAudio.tsx';",
        "export { EvidenceBlock } from './web/src/components/EvidenceBlock.tsx';",
        "export { createElement, act } from 'react';",
        "export { createRoot } from 'react-dom/client';",
      ].join('\n'),
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    outfile: out,
    loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty' },
    define: { 'process.env.NODE_ENV': '"development"' },
    logLevel: 'silent',
  });
  page = await import(pathToFileURL(out).href);
});

after(async () => {
  globalThis.fetch = realFetch;
  await stop();
  await win.happyDOM.close();
  await new Promise((r) => server.close(r));
  rmSync(dir, { recursive: true, force: true });
});

/** Lets the page's promises settle until `done` holds (the probe goes over the real network), or gives up. */
async function until(done: () => boolean) {
  const end = Date.now() + WAIT_MS;
  while (!done() && Date.now() < end) await page.act(async () => { await new Promise((r) => setTimeout(r, 10)); });
}

type Player = { name: string; draw: () => any; player: string; download: RegExp; stopped: RegExp; cantPlay: RegExp; failed: RegExp };
const q = { id: 7, sessionId: 's1' };
/** The four players the issue names, each drawn on its own. */
const PLAYERS: Player[] = [
  {
    name: 'side panel video', player: 'video',
    draw: () => page.createElement(page.ProjectVideo, { sessionId: 's1', path: 'clips/clip.mov' }),
    download: /^\/api\/sessions\/s1\/video\?path=clips%2Fclip\.mov&download=1$/,
    stopped: /^The video stopped loading/, cantPlay: /^This browser can't play this video\./, failed: /^The video could not be played\./,
  },
  {
    name: 'side panel audio', player: 'audio',
    draw: () => page.createElement(page.ProjectAudio, { sessionId: 's1', path: 'sounds/a.mp3' }),
    download: /^\/api\/sessions\/s1\/audio\?path=sounds%2Fa\.mp3&download=1$/,
    stopped: /^The audio file stopped loading/, cantPlay: /^This browser can't play this audio file\./, failed: /^The audio file could not be played\./,
  },
  {
    name: 'evidence video', player: 'video',
    draw: () => page.createElement(page.EvidenceBlock, { q, files: [{ file: 'clip.mov', caption: 'the clip', kind: 'video' }], shown: null, onShow: () => {} }),
    download: /^\/api\/questions\/7\/evidence\/0\/media\?download=1$/,
    stopped: /^The video stopped loading/, cantPlay: /^This browser can't play this video\./, failed: /^The video could not be played\./,
  },
  {
    name: 'evidence audio', player: 'audio',
    draw: () => page.createElement(page.EvidenceBlock, { q, files: [{ file: 'x.png', caption: 'skipped', kind: 'image' }, { file: 'a.mp3', caption: 'the sound', kind: 'audio' }], shown: null, onShow: () => {} }),
    download: /^\/api\/questions\/7\/evidence\/1\/media\?download=1$/,
    stopped: /^The audio file stopped loading/, cantPlay: /^This browser can't play this audio file\./, failed: /^The audio file could not be played\./,
  },
];

/**
 * Draws a player and fails it with what the browser would say: `code` and `message` as MediaError has them, and
 * `canPlay` as canPlayType answers. Returns the drawn page and the failed element.
 */
async function failed(p: Player, said: { code: number; message: string; canPlay?: string }) {
  asked = [];
  const container = document.createElement('div');
  document.body.appendChild(container);
  const reactRoot = page.createRoot(container);
  page.act(() => reactRoot.render(p.draw()));
  await until(() => !!container.querySelector(p.player));
  const el = container.querySelector(p.player) as any;
  assert.ok(el, `${p.name}: the player is drawn`);
  Object.defineProperty(el, 'error', { value: { code: said.code, message: said.message }, configurable: true });
  el.canPlayType = () => said.canPlay ?? 'maybe';
  page.act(() => { el.dispatchEvent(new (win as any).Event('error')); });
  await until(() => !!container.querySelector('.error'));
  const text = () => container.querySelector('.error')?.textContent ?? '';
  const retry = () => [...container.querySelectorAll('button')].find((b: any) => b.textContent === 'Retry') as any;
  const download = () => (container.querySelector('.error a') as any)?.getAttribute('href') as string | undefined;
  const detail = () => container.querySelector('.media-fault-detail')?.textContent ?? null;
  return { container, el, text, retry, download, detail, done: () => { page.act(() => reactRoot.unmount()); container.remove(); } };
}

for (const p of PLAYERS) {
  test(`${p.name}: a load cut off mid-file says it stopped loading, not the format, with Retry that loads it again, and Download`, async () => {
    mode = 'drop';
    const f = await failed(p, { code: 4, message: LOAD_FAILED });
    try {
      assert.match(f.text(), p.stopped);
      assert.doesNotMatch(f.text(), /can't play/, 'not blamed on the format');
      assert.ok(f.retry(), 'Retry is offered');
      assert.match(f.download() ?? '', p.download);
      assert.equal(f.detail(), `The browser said: ${LOAD_FAILED}`, "the browser's own words, small");
      assert.equal(f.container.querySelector(p.player), null, 'the failed player is gone');
      // The probe read the way the player does: from the start, more than one byte.
      assert.ok(asked.some((a) => a.range === 'bytes=0-262143'), `probe read the file's start: ${JSON.stringify(asked)}`);
      // Retry: the connection is back, a fresh player loads the same file.
      mode = 'serve';
      page.act(() => f.retry().click());
      await until(() => !!f.container.querySelector(p.player));
      const again = f.container.querySelector(p.player);
      assert.ok(again, 'Retry draws the player again');
      assert.notEqual(again, f.el, 'a new element, so the browser loads it afresh');
      assert.equal(again.getAttribute('src'), f.el.getAttribute('src'));
      assert.equal(f.container.querySelector('.error'), null, 'and the sentence is gone');
    } finally {
      mode = 'serve';
      f.done();
    }
  });

  test(`${p.name}: the format sentence only when the browser says the format is the cause; anything else is neutral with its words`, async () => {
    mode = 'serve';
    // A ProRes .mov in Chrome: code 4 with the demuxer's message. The file came whole, so the format is the cause.
    const prores = await failed(p, { code: 4, message: PRORES });
    try {
      assert.match(prores.text(), p.cantPlay);
      assert.equal(prores.retry(), undefined, 'no Retry: another try would fail the same way');
      assert.match(prores.download() ?? '', p.download, 'Download, to play it elsewhere');
      assert.equal(prores.detail(), `The browser said: ${PRORES}`);
    } finally {
      prores.done();
    }
    // A decode error (code 3) is the format too.
    const decode = await failed(p, { code: 3, message: 'PIPELINE_ERROR_DECODE: VDA Error 4' });
    try {
      assert.match(decode.text(), p.cantPlay);
    } finally {
      decode.done();
    }
    // Chrome's generic code 4 on a file that came whole, of a type it says it can't play at all: the format.
    const noType = await failed(p, { code: 4, message: LOAD_FAILED, canPlay: '' });
    try {
      assert.match(noType.text(), p.cantPlay);
    } finally {
      noType.done();
    }
    // The same generic code 4, a file that came whole, a type the browser may play: not the format; neutral, with Retry.
    const generic = await failed(p, { code: 4, message: LOAD_FAILED });
    try {
      assert.match(generic.text(), p.failed);
      assert.doesNotMatch(generic.text(), /can't play/);
      assert.ok(generic.retry(), 'Retry is offered');
      assert.equal(generic.detail(), `The browser said: ${LOAD_FAILED}`);
    } finally {
      generic.done();
    }
    // The browser's own network error (code 2) with a file that comes now: it stopped loading.
    const network = await failed(p, { code: 2, message: 'MEDIA_ELEMENT_ERROR: network error' });
    try {
      assert.match(network.text(), p.stopped);
    } finally {
      network.done();
    }
  });

  test(`${p.name}: a relay's error page: stopped loading; the server's own refusal: its sentence, no Retry or Download`, async () => {
    mode = 'relay-error';
    const relay = await failed(p, { code: 4, message: LOAD_FAILED });
    try {
      assert.match(relay.text(), p.stopped, "a 502 page from something between is the connection's");
      assert.ok(relay.retry());
    } finally {
      relay.done();
    }
    mode = 'refuse';
    const refused = await failed(p, { code: 4, message: LOAD_FAILED });
    try {
      assert.equal(refused.text(), REFUSAL, "the server's sentence, word for word");
      assert.equal(refused.retry(), undefined);
      assert.equal(refused.download(), undefined, 'nothing to download: the server refuses the file');
      assert.equal(refused.detail(), null);
    } finally {
      mode = 'serve';
      refused.done();
    }
  });
}

// Issue #742: Martin's player said this for a full-range VP9 WebM, and the repro on the issue got the same words opened
// straight from disk, whenever the Mac's hardware decoder took the file. The format is known; the decoder failed.
const VP9_DECODE = 'PipelineStatus::PIPELINE_ERROR_DECODE: video decode error!';

for (const p of PLAYERS) {
  test(`${p.name}: a decode error says what to do about the encoding, not that the format is unsupported (#742)`, async () => {
    mode = 'serve';
    const decode = await failed(p, { code: 3, message: VP9_DECODE });
    // The premise in the same player: a format Chrome lacks (ProRes) still gets the HEVC/ProRes sentence.
    const prores = await failed(p, { code: 4, message: PRORES });
    try {
      assert.equal(decode.detail(), `The browser said: ${VP9_DECODE}`, "the browser's own words, small");
      assert.equal(decode.retry(), undefined, 'no Retry: the same decoder fails the same way');
      assert.match(decode.download() ?? '', p.download, 'Download, to play it elsewhere');
      if (p.player === 'video') {
        assert.match(decode.text(), /decoder failed on how it is encoded/);
        assert.match(decode.text(), /full colour range/, 'names the known cause');
        assert.match(decode.text(), /H\.264 in an MP4, or in limited \(TV\) colour range, it plays/, 'says what plays');
        assert.doesNotMatch(decode.text(), /HEVC|ProRes|doesn't support/, 'not blamed on a format the browser lacks');
        assert.match(prores.text(), /HEVC \(H\.265\) or ProRes/, 'premise: the format sentence is still there for a real format problem');
      } else {
        // An audio file has no such case known: the audio player keeps its format sentence.
        assert.match(decode.text(), p.cantPlay);
        assert.doesNotMatch(decode.text(), /colour range/);
      }
    } finally {
      decode.done();
      prores.done();
    }
  });
}

test('a probe that stalls is cut off by its time limit and says stopped loading', async () => {
  // Its own bundle, so the players' tests above still run against a page without this module.
  const out = path.join(dir, 'fault.mjs');
  await build({ entryPoints: [path.join(root, 'web/src/components/MediaFault.tsx')], bundle: true, format: 'esm', platform: 'browser', outfile: out, logLevel: 'silent' });
  const m = await import(pathToFileURL(out).href);
  const words = { cantPlay: 'format', stopped: 'stopped', failed: 'failed' };
  const said = { code: 4, message: LOAD_FAILED, canPlay: () => 'maybe' };
  mode = 'stall';
  try {
    const started = Date.now();
    const fault = await m.mediaProblem(`${base}/api/sessions/s1/video?path=clip.webm`, said, words, 300);
    assert.equal(fault.kind, 'stopped');
    assert.equal(fault.text, 'stopped');
    assert.ok(Date.now() - started < 3000, 'gave up at its limit, not the connection\'s');
  } finally {
    mode = 'serve';
  }
  // The premise: the same probe on the same file served whole finds the stream works.
  const ok = await m.mediaProblem(`${base}/api/sessions/s1/video?path=clip.webm`, said, words, 300);
  assert.equal(ok.kind, 'other');
  // The type the server sent is the one asked of canPlayType.
  const types: string[] = [];
  const mov = await m.mediaProblem(`${base}/api/sessions/s1/video?path=clip.mov`, { ...said, canPlay: (t: string) => (types.push(t), '') }, words);
  assert.deepEqual(types, ['video/quicktime']);
  assert.equal(mov.kind, 'format');
});

test("every <video> and <audio> in the page takes its failure from the shared check, so none blames the format on its own", () => {
  const src = path.join(root, 'web', 'src');
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx')).map((f) => ({ rel: f.split(path.sep).join('/'), text: readFileSync(path.join(src, f), 'utf8') }));
  const players: string[] = [];
  const unchecked: string[] = [];
  for (const f of files) {
    // A JSX player: `<video` or `<audio` at a line's start (after indentation), up to its closing `/>`.
    for (const m of f.text.matchAll(/^\s*<(video|audio)\b[\s\S]*?\/>/gm)) {
      players.push(`${f.rel} <${m[1]}>`);
      if (!/onError=\{onError\}/.test(m[0]) || !/useMediaFault\(/.test(f.text)) unchecked.push(`${f.rel} <${m[1]}>`);
    }
  }
  // The premise: the scan finds the four players the issue names.
  assert.deepEqual(players.sort(), ['components/EvidenceBlock.tsx <audio>', 'components/EvidenceBlock.tsx <video>', 'components/ProjectAudio.tsx <audio>', 'components/ProjectVideo.tsx <video>']);
  assert.deepEqual(unchecked, []);
});
