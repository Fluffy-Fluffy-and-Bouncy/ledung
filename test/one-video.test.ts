// Issue #744: with several videos on one question, the browser gave some of them the computer's hardware decoder as
// the page loaded them all at once, and a full-range VP9 WebM failed there with "PIPELINE_ERROR_DECODE" before anything
// was played (the repro on issue #744: 5 of 12 page loads lost a video, every one of them before play). So a video
// loads nothing until it is played, and playing one stops and empties every other video on the page, a question's and
// the side panel's alike. The players are drawn in a small browser stand-in (happy-dom), as test/media-fault.test.ts
// does; the stand-in decodes nothing, so what is checked is what the page asks of the browser: what each <video> is set
// to load, and which elements are stopped, emptied and replaced when one plays.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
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
const realFetch = globalThis.fetch;

before(async () => {
  win = new Window({ url: 'http://127.0.0.1/' });
  for (const key of ['window', 'document', 'localStorage', 'location', 'history', 'getComputedStyle', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'CSS']) {
    Object.defineProperty(globalThis, key, { value: (win as any)[key], configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as any).MessageChannel = class {
    port1: { onmessage: ((e: unknown) => void) | null } = { onmessage: null };
    port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.({})) };
  };
  // The evidence block reads each file's state from Ledung: unchanged, there. The players' own files are never fetched
  // by the stand-in.
  globalThis.fetch = (async () => new Response(JSON.stringify({ file: 'x', content: '', media: { changed: false } }), { headers: { 'Content-Type': 'application/json' } })) as typeof fetch;

  dir = mkdtempSync(path.join(tmpdir(), 'ledung-one-video-'));
  const out = path.join(dir, 'page.mjs');
  await build({
    stdin: {
      contents: [
        "export { ProjectVideo } from './web/src/components/ProjectVideo.tsx';",
        "export { EvidenceBlock } from './web/src/components/EvidenceBlock.tsx';",
        "export { createElement, Fragment, act } from 'react';",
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

async function until(done: () => boolean) {
  const end = Date.now() + WAIT_MS;
  while (!done() && Date.now() < end) await page.act(async () => { await new Promise((r) => setTimeout(r, 10)); });
}

const q = { id: 7, sessionId: 's1' };
/** Issue #744's question: three videos, and a sound beside them, which keeps its own player as it was. */
const FILES = [
  { file: 'a.webm', caption: 'first', kind: 'video' },
  { file: 'b.webm', caption: 'second', kind: 'video' },
  { file: 'c.webm', caption: 'third', kind: 'video' },
  { file: 's.mp3', caption: 'sound', kind: 'audio' },
];

/** The question's block and the side panel's player on one page, as when a question is open beside a session's file. */
async function drawn() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const reactRoot = page.createRoot(container);
  page.act(() => reactRoot.render(page.createElement(page.Fragment, null,
    page.createElement(page.EvidenceBlock, { q, files: FILES, shown: null, onShow: () => {} }),
    page.createElement(page.ProjectVideo, { sessionId: 's1', path: 'clips/side.webm' }),
  )));
  await until(() => container.querySelectorAll('video').length === 4);
  /** The evidence videos in order, then the side panel's, as the page has them now. */
  const videos = () => [...container.querySelectorAll('.ev-video'), container.querySelector('.project-video')] as any[];
  /** Records what was asked of an element: whether it was paused and emptied (source taken away, then loaded). */
  const watch = (el: any) => {
    const seen = { paused: false, emptied: false };
    const pause = el.pause.bind(el);
    el.pause = () => { seen.paused = true; pause(); };
    const load = el.load.bind(el);
    el.load = () => { seen.emptied = !el.hasAttribute('src'); load(); };
    return seen;
  };
  const play = async (el: any) => {
    await page.act(async () => { await el.play(); });
    await until(() => true);
  };
  let closed = false;
  const done = () => {
    if (closed) return;
    closed = true;
    page.act(() => reactRoot.unmount());
    container.remove();
  };
  return { container, videos, watch, play, done };
}

test('every video on the page loads nothing until it is played; the sound player keeps loading its head (#744)', async () => {
  const p = await drawn();
  try {
    const all = p.videos();
    assert.equal(all.length, 4, 'three evidence videos and the side panel');
    for (const v of all) {
      assert.equal(v.getAttribute('preload'), 'none', `${v.getAttribute('src')}: loads nothing before play`);
      assert.ok(v.getAttribute('src'), 'its source is set, so the browser plays it when asked');
    }
    // The premise of the probe: the same attribute read on the audio player finds what it is set to.
    assert.equal(p.container.querySelector('.ev-audio')?.getAttribute('preload'), 'metadata');
  } finally {
    p.done();
  }
});

test("playing one video stops and empties every other the page has played, a question's and the side panel's alike (#744)", async () => {
  const p = await drawn();
  try {
    const [a, b, c, side] = p.videos();
    const seenA = p.watch(a);
    const seenB = p.watch(b);
    const seenSide = p.watch(side);

    // The first video played: nothing else had loaded, so nothing is released.
    await p.play(a);
    assert.deepEqual(p.videos(), [a, b, c, side], 'the same four elements: none replaced');
    assert.deepEqual(seenA, { paused: false, emptied: false });

    // The second played: the first is stopped, emptied, and replaced by a fresh element that loads nothing, set to
    // start where the first stopped.
    a.currentTime = 12.5;
    await p.play(b);
    const [a2, b2, c2, side2] = p.videos();
    assert.deepEqual(seenA, { paused: true, emptied: true }, 'the first let go of its file and decoder');
    assert.notEqual(a2, a, 'a fresh element in its place');
    assert.equal(a2.getAttribute('src'), '/api/questions/7/evidence/0/media', 'with the same file');
    assert.equal(a2.getAttribute('preload'), 'none');
    assert.equal(a2.currentTime, 12.5, 'playing it again starts where it stopped');
    assert.equal(b2, b, 'the playing one is untouched');
    assert.equal(c2, c, 'one never played is untouched');
    assert.equal(side2, side);
    assert.deepEqual(seenB, { paused: false, emptied: false });

    // The side panel's video played: the question's playing video is released the same way.
    await p.play(side);
    const [, b3, , side3] = p.videos();
    assert.deepEqual(seenB, { paused: true, emptied: true });
    assert.notEqual(b3, b);
    assert.equal(b3.getAttribute('preload'), 'none');
    assert.equal(side3, side);
    assert.deepEqual(seenSide, { paused: false, emptied: false });

    // And back: a question's video played releases the side panel's.
    const a3 = p.videos()[0];
    await p.play(a3);
    assert.deepEqual(seenSide, { paused: true, emptied: true });
    assert.notEqual(p.videos()[3], side);
    assert.equal(p.videos()[3].getAttribute('src'), '/api/sessions/s1/video?path=clips%2Fside.webm');
    assert.equal(p.videos()[0], a3, 'the one now playing is untouched');

    // One played to its end, released: played again, it starts from the start, as the browser does for an ended video.
    a3.currentTime = 20;
    Object.defineProperty(a3, 'ended', { value: true, configurable: true });
    await p.play(p.videos()[1]);
    assert.notEqual(p.videos()[0], a3, 'released');
    assert.equal(p.videos()[0].currentTime, 0, 'from the start, not its end');

    // The page closed mid-play: the playing element is emptied, not only taken off the page.
    const playing = p.videos()[1];
    const seenPlaying = p.watch(playing);
    assert.deepEqual(seenPlaying, { paused: false, emptied: false }, 'premise: still playing before the close');
    p.done();
    assert.deepEqual(seenPlaying, { paused: true, emptied: true }, 'let go of its file and decoder on the close');
    assert.equal(playing.hasAttribute('src'), false);
  } finally {
    p.done();
  }
});

test('every <video> in the page loads nothing until played and takes its turn through the one-video rule (#744)', () => {
  const src = path.join(root, 'web', 'src');
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx')).map((f) => ({ rel: f.split(path.sep).join('/'), text: readFileSync(path.join(src, f), 'utf8') }));
  const players: string[] = [];
  const loose: string[] = [];
  for (const f of files) {
    // A JSX player: `<video` at a line's start (after indentation), up to its closing `/>`.
    for (const m of f.text.matchAll(/^\s*<video\b[\s\S]*?\/>/gm)) {
      players.push(f.rel);
      if (!/preload="none"/.test(m[0]) || !/onPlay=\{one\.onPlay\}/.test(m[0]) || !/ref=\{one\.ref\}/.test(m[0]) || !/one\.generation/.test(m[0]) || !/useOneVideo\(/.test(f.text)) loose.push(f.rel);
    }
  }
  // The premise: the scan finds the two video players the issue names.
  assert.deepEqual(players.sort(), ['components/EvidenceBlock.tsx', 'components/ProjectVideo.tsx']);
  assert.deepEqual(loose, []);
});
