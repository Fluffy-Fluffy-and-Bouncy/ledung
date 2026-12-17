// Issue #569: an audio file from a session's folder plays in the page, from the Files pane and from a link in the chat,
// in the browser's own player, as videos do since #520 (Martin, 2026-12-09 00:36, Ledung question #2208: "a — Audio
// files, Ready"). The viewer is drawn in a small browser stand-in (happy-dom), as test/arrow-keys-media.test.ts does,
// and what it asks the server for is read back from the stand-in's fetch.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, stop } from 'esbuild';
import { Window } from 'happy-dom';

const root = path.join(import.meta.dirname, '..');
let page: any;
let dir: string;
let win: Window;
const realFetch = globalThis.fetch;
/** Every address the page fetched, in order. */
let fetched: string[] = [];
/** The folder listing the stand-in answers for the Files pane, by folder. */
let listings: Record<string, { name: string; path: string; dir: boolean }[]> = {};
/** The sentence the stand-in refuses an audio file with, as the server does (400, JSON); null sends the bytes. */
let refusal: string | null = null;

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:4396/' });
  for (const key of ['window', 'document', 'localStorage', 'location', 'history', 'getComputedStyle', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'CSS']) {
    Object.defineProperty(globalThis, key, { value: (win as any)[key], configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  // As in typing-renders.test.ts: a MessageChannel that lets Node exit.
  (globalThis as any).MessageChannel = class {
    port1: { onmessage: ((e: unknown) => void) | null } = { onmessage: null };
    port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.({})) };
  };
  globalThis.fetch = (async (input: string) => {
    const url = new URL(String(input), 'http://127.0.0.1:4396/');
    fetched.push(url.pathname + url.search);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (/\/api\/sessions\/[^/]+\/tree/.test(url.pathname)) {
      const at = url.searchParams.get('path') ?? '';
      return json({ path: at, entries: (listings[at] ?? []).map((e) => ({ ...e, size: e.dir ? null : 10, skipped: null })), truncated: false });
    }
    if (/\/api\/sessions\/[^/]+\/audio$/.test(url.pathname)) {
      return refusal ? json({ error: refusal }, 400) : new Response('RIFF', { status: 206, headers: { 'Content-Type': 'audio/wav' } });
    }
    if (/\/api\/sessions\/[^/]+\/file$/.test(url.pathname)) {
      return json({ path: url.searchParams.get('path'), kind: 'text', content: 'some text' });
    }
    return json({});
  }) as typeof fetch;
  dir = mkdtempSync(path.join(tmpdir(), 'ledung-audio-'));
  const out = path.join(dir, 'page.mjs');
  await build({
    stdin: {
      contents: [
        "export { FileViewer } from './web/src/components/FileViewer.tsx';",
        "export { isAudioPath } from './web/src/components/ProjectAudio.tsx';",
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
  rmSync(dir, { recursive: true, force: true });
});

/** Lets a promise the page started settle and the page draw what it brought. */
async function settle() {
  for (let i = 0; i < 5; i++) await page.act(async () => { await new Promise((r) => setImmediate(r)); });
}

/** Draws the file viewer on `link`, as the chat opens it (no folder) or the Files pane does (`folder`). */
async function viewer(link: string, folder?: 'session' | 'project', onSwap?: (p: string) => void) {
  fetched = [];
  const container = document.createElement('div');
  document.body.appendChild(container);
  const reactRoot = page.createRoot(container);
  page.act(() => reactRoot.render(page.createElement(page.FileViewer, {
    sessionId: 's1', stack: [link], folder, backToPane: !!folder, onSwap,
    onOpen: () => {}, onBack: () => {}, onClose: () => {},
  })));
  await settle();
  return { container, done: () => { page.act(() => reactRoot.unmount()); container.remove(); } };
}

test('the audio kinds the issue names are audio, in any case and with a fragment; videos and other files are not', () => {
  for (const p of ['a.wav', 'b.mp3', 'c.ogg', 'd.oga', 'e.flac', 'f.m4a', 'g.aac', 'h.opus', 'Loud.WAV', 'x/y.Mp3?t=1', 'z.ogg#t=3']) {
    assert.equal(page.isAudioPath(p), true, p);
  }
  for (const p of ['a.mp4', 'b.ogv', 'c.webm', 'd.md', 'e.wav.txt', 'wav', 'f.png']) assert.equal(page.isAudioPath(p), false, p);
});

test('an audio file opened from a link in the chat plays in a player with controls, streamed from the audio route, never read as text', async () => {
  // The premise: the same probe sees a text file read through the file route, so "no /file" below is the rule.
  const text = await viewer('notes/readme.txt');
  try {
    assert.ok(fetched.some((u) => u.startsWith('/api/sessions/s1/file?')), 'a text file is read as text');
    assert.equal(text.container.querySelector('audio'), null, 'and gets no player');
  } finally {
    text.done();
  }
  const { container, done } = await viewer('sounds/beep.wav');
  try {
    const audio = container.querySelector('.file-body audio');
    assert.ok(audio, 'an <audio> is drawn');
    assert.equal(audio.getAttribute('src'), '/api/sessions/s1/audio?path=sounds%2Fbeep.wav');
    assert.ok(audio.hasAttribute('controls'), 'with the browser\'s own controls: play, pause and seeking');
    assert.equal(container.querySelector('video'), null, 'not a video player');
    assert.ok(!fetched.some((u) => u.includes('/file?')), 'the file is not read as text');
    assert.equal(container.querySelector('.file-body .error'), null, 'no error');
  } finally {
    done();
  }
});

test('an audio file opened from the Files pane names its folder, and is not among the pictures and videos ‹ › go through', async () => {
  listings = { sounds: [{ name: 'a.png', path: 'sounds/a.png', dir: false }, { name: 'b.png', path: 'sounds/b.png', dir: false }, { name: 'c.mp3', path: 'sounds/c.mp3', dir: false }] };
  const swaps: string[] = [];
  // The premise: a picture in the same folder, from the pane, does get ‹ ›, so their absence below is the rule.
  const pic = await viewer('sounds/a.png', 'session', (p) => swaps.push(p));
  try {
    assert.ok(pic.container.querySelector('.file-step'), 'a picture gets ‹ ›');
  } finally {
    pic.done();
  }
  const { container, done } = await viewer('sounds/c.mp3', 'session', (p) => swaps.push(p));
  try {
    assert.equal(container.querySelector('.file-body audio')?.getAttribute('src'), '/api/sessions/s1/audio?path=sounds%2Fc.mp3&in=session');
    assert.equal(container.querySelector('.file-step'), null, 'no ‹ › on a sound');
    page.act(() => { document.body.dispatchEvent(new (win as any).KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })); });
    assert.deepEqual(swaps, [], 'Right does not leave the sound for a picture');
  } finally {
    done();
  }
});

test("a file the server refuses shows the server's own sentence instead of the player, as a video does", async () => {
  refusal = 'fake.wav is not really a WAV audio file.';
  const { container, done } = await viewer('fake.wav');
  try {
    const audio = container.querySelector('.file-body audio');
    assert.ok(audio, 'the player is drawn first; the browser finds out when it loads');
    page.act(() => { audio.dispatchEvent(new (win as any).Event('error')); });
    await settle();
    assert.equal(container.querySelector('.file-body .error')?.textContent, 'fake.wav is not really a WAV audio file.');
    assert.equal(container.querySelector('.file-body audio'), null, 'and the player is gone');
  } finally {
    refusal = null;
    done();
  }
});

test('a video still opens in the video player, from its own route', async () => {
  const { container, done } = await viewer('clips/demo.mp4');
  try {
    assert.equal(container.querySelector('.file-body video')?.getAttribute('src'), '/api/sessions/s1/video?path=clips%2Fdemo.mp4');
    assert.equal(container.querySelector('audio'), null);
  } finally {
    done();
  }
});
