// Issue #558: Right and Left go to the next and previous picture, GIF or video wherever Ledung shows one from a set
// (Martin, 2026-12-08 15:28: "When viewign pictures/gifs etc we need to be able to triverse via the arrowkeys right and
// left"). Each view is drawn in a small browser stand-in (happy-dom), as test/picture-chip-card.test.ts does, and the
// keys are pressed on the page as a person presses them; the shown file is read back from what is on screen.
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
/** The folder listing the stand-in server answers for the Files pane, by folder. */
let listings: Record<string, { name: string; path: string; dir: boolean }[]> = {};
const realFetch = globalThis.fetch;

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:4398/' });
  for (const key of ['window', 'document', 'localStorage', 'location', 'history', 'getComputedStyle', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver', 'HTMLElement', 'HTMLIFrameElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'CSS']) {
    Object.defineProperty(globalThis, key, { value: (win as any)[key], configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  // As in typing-renders.test.ts: a MessageChannel that lets Node exit.
  (globalThis as any).MessageChannel = class {
    port1: { onmessage: ((e: unknown) => void) | null } = { onmessage: null };
    port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.({})) };
  };
  // A stand-in for Ledung's API: a folder's listing for the Files pane, a text file's lines, and {} for anything else.
  globalThis.fetch = (async (input: string) => {
    const url = new URL(String(input), 'http://127.0.0.1:4398/');
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (/\/api\/sessions\/[^/]+\/tree/.test(url.pathname)) {
      const at = url.searchParams.get('path') ?? '';
      return json({ path: at, entries: (listings[at] ?? []).map((e) => ({ ...e, size: e.dir ? null : 10, skipped: null })), truncated: false });
    }
    if (url.pathname.includes('/evidence')) return json({ content: 'line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\nline 9\nline 10\n' });
    return json({});
  }) as typeof fetch;
  dir = mkdtempSync(path.join(tmpdir(), 'ledung-arrow-keys-'));
  const out = path.join(dir, 'page.mjs');
  await build({
    stdin: {
      contents: [
        "export { WaitingView } from './web/src/components/WaitingView.tsx';",
        "export { ScreenshotView } from './web/src/components/ScreenshotView.tsx';",
        "export { FileViewer, mediaOf, takesArrows } from './web/src/components/FileViewer.tsx';",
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

// ---- Drawing and pressing ----

/** Draws an element into a fresh container; the returned function takes it down again. */
function draw(element: unknown): { container: HTMLElement; done: () => void } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const reactRoot = page.createRoot(container);
  page.act(() => reactRoot.render(element));
  return { container, done: () => { page.act(() => reactRoot.unmount()); container.remove(); } };
}
/** A key pressed on whatever has the focus, as the browser sends it: down to the focused element, bubbling up. */
function press(key: string, init: Record<string, unknown> = {}) {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  page.act(() => { target.dispatchEvent(new (win as any).KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); });
}
function click(el: Element | null | undefined) {
  assert.ok(el, 'the element to click is on the page');
  page.act(() => { (el as HTMLElement).click(); });
}
/** Lets a promise the page started (a listing, a file) settle and the page draw what it brought. */
async function settle() {
  for (let i = 0; i < 5; i++) await page.act(async () => { await new Promise((r) => setImmediate(r)); });
}
const fileOf = (src: string | null | undefined) => decodeURIComponent(/[?&]path=([^&]+)/.exec(src ?? '')?.[1] ?? '');

// ---- The questions ----

const TIERS = ['Blocks a finished PR', 'Blocks a card from Ready', 'Process', 'Housekeeping', 'Record only'];
const session = { id: 's1', project: 'demo', role: 'session', title: 'Worker', status: 'idle' };
const evidence = (file: string, kind: 'image' | 'text' = 'image') => ({ file, caption: `Caption ${file}`, kind });
const PICTURES = [evidence('shots/one.png'), evidence('shots/two.gif'), evidence('logs/test.log', 'text'), evidence('shots/three.webp')];

function question(id: number, details: Record<string, unknown>, shots: unknown[] | null = null) {
  return {
    id, sessionId: 's1', askedAt: Date.now() - id * 1000, question: `Question ${id}`, options: null, addressedTo: 'user',
    status: 'open', answer: null, answeredAt: null, answeredBy: null, aboutQuestion: null, forwardedFrom: null, aboutRequest: null,
    shots, deliveredAt: null, withdrawnReason: null, details,
  };
}
const shot = (p: string) => ({ path: p, group: '#558 Arrows', lookFor: 'the picture', doneWhen: null, facts: [], opinions: [] });

function waiting(questions: unknown[], questionId: number) {
  return page.createElement(page.WaitingView, {
    questions, permissions: [], sessions: [session], projects: [{ name: 'demo', questionTiers: TIERS }], chats: null,
    userName: 'Simon', questionId, onOpenQuestion: () => {}, onOpenSession: () => {}, onGoToConversation: () => {},
    onClose: () => {}, onLeaveShots: () => {}, sidebarHidden: false, onToggleSidebar: () => {}, newComputers: [], linkPairings: [],
    orders: [], run: async () => {},
  });
}
/** The large view's picture, by its file, and its "n / m". */
const large = (c: HTMLElement) => ({
  file: fileOf(c.querySelector('.rev-large .zoom-img')?.getAttribute('src')),
  place: /(\d+) \/ (\d+)/.exec(c.querySelector('.rev-large-caption')?.textContent ?? '')?.[0] ?? null,
});

// ---- The review's large view and the request page's evidence ----

/** Opens the first evidence picture large, then walks it with the keys: Right, Right (wraps), Left, Left, Escape. */
function walksEvidence(c: HTMLElement, what: string) {
  const thumbs = c.querySelectorAll('.rev-thumb');
  assert.equal(thumbs.length, 3, `${what}: three pictures among the evidence, the text file not among them`);
  click(thumbs[0]);
  assert.deepEqual(large(c), { file: 'shots/one.png', place: '1 / 3' }, `${what}: the first picture opens large`);
  press('ArrowRight');
  assert.deepEqual(large(c), { file: 'shots/two.gif', place: '2 / 3' }, `${what}: Right shows the next (a GIF)`);
  press('ArrowRight');
  assert.deepEqual(large(c), { file: 'shots/three.webp', place: '3 / 3' }, `${what}: Right again, the third`);
  press('ArrowRight');
  assert.deepEqual(large(c), { file: 'shots/one.png', place: '1 / 3' }, `${what}: Right from the last wraps to the first, as › does`);
  press('ArrowLeft');
  assert.deepEqual(large(c), { file: 'shots/three.webp', place: '3 / 3' }, `${what}: Left from the first wraps to the last, as ‹ does`);
  press('ArrowLeft');
  assert.deepEqual(large(c), { file: 'shots/two.gif', place: '2 / 3' }, `${what}: Left shows the previous`);
  // Zoom is the same ZoomImage as before, drawn afresh for the new picture: its stage and zoom bar are there.
  assert.ok(c.querySelector('.rev-large .zoom-stage'), `${what}: the zoomable stage is there after stepping`);
  press('Escape');
  assert.equal(c.querySelector('.rev-large'), null, `${what}: Escape still closes the large view`);
}

test("a review's large view (a proposed workflow change): Right and Left step through its pictures, wrapping, and Escape closes", () => {
  const q = question(21, {
    title: 'A workflow change', tier: 'Process', flowProposal: 1,
    review: { solving: 'Steps', done: 'Changed', evidence: PICTURES },
  });
  const { container, done } = draw(waiting([q], 21));
  try {
    assert.ok(container.querySelector('.desk-body.review'), 'the review page of a proposed workflow change is drawn');
    walksEvidence(container, 'review page');
  } finally {
    done();
  }
});

test("a request's evidence opened large: Right and Left step through its pictures, wrapping, and Escape closes", () => {
  const q = question(22, {
    title: 'Sign off the cart', tier: 'Blocks a finished PR',
    review: { solving: 'VAT per rate', done: 'Shown per rate', evidence: PICTURES },
  });
  const { container, done } = draw(waiting([q], 22));
  try {
    assert.ok(container.querySelector('.req-blocks'), 'the request page is drawn');
    walksEvidence(container, 'request page');
  } finally {
    done();
  }
});

test("with the large view closed, an arrow key in the request's text box or an unfolded text file moves no picture and no request", async () => {
  let opened: number | null = null;
  const qs = [
    question(23, { title: 'First', tier: 'Blocks a finished PR', review: { solving: 'A', done: 'B', evidence: PICTURES } }),
    question(24, { title: 'Second', tier: 'Blocks a finished PR', review: { solving: 'C', done: 'D', evidence: PICTURES } }),
  ];
  const element = page.createElement(page.WaitingView, {
    ...waiting(qs, 23).props, onOpenQuestion: (id: number | null) => { opened = id; },
  });
  const { container, done } = draw(element);
  try {
    await settle();
    // The positive branch first: with nothing focused, the arrows do step between requests.
    (document.activeElement as HTMLElement | null)?.blur?.();
    press('ArrowLeft');
    assert.equal(opened, 24, 'with nothing focused, Left goes to the other request (the older is listed first): the probe reaches the page');
    opened = null;
    const box = container.querySelector<HTMLTextAreaElement>('.req-blocks textarea');
    assert.ok(box, 'the request has a text box');
    page.act(() => box.focus());
    press('ArrowRight');
    press('ArrowLeft');
    assert.equal(opened, null, 'in the text box the arrows stay in the text');
    assert.equal(container.querySelector('.rev-large'), null, 'and open no picture');
    click(container.querySelector('.rev-text-toggle'));
    const log = container.querySelector<HTMLElement>('.rev-text-body.open');
    assert.ok(log, 'the text file unfolds');
    page.act(() => log.focus());
    press('ArrowRight');
    assert.equal(opened, null, 'in an unfolded text file the arrows scroll it, not to another request');
  } finally {
    done();
  }
});

// ---- The screenshot judge and its zoomed view ----

function judge() {
  const q = question(31, { title: 'Judge these', tier: 'Process' }, [shot('shots/a.png'), shot('shots/b.gif'), shot('shots/c.png')]);
  return page.createElement(page.ScreenshotView, {
    question: q, title: 'Judge these', issue: 'Three shots', userName: 'Simon',
    session: { title: 'Worker', project: 'demo', onOpen: () => {} }, onClose: () => {}, withdrawnIds: [],
  });
}
const stageFile = (c: HTMLElement) => fileOf(c.querySelector('.stage img')?.getAttribute('src'));
const zoomFile = (c: HTMLElement) => fileOf(c.querySelector('.zoom-overlay .zoom-img')?.getAttribute('src'));

test('the screenshot judge: Right and Left show the next and previous shot, wrapping as ‹ › do', () => {
  const { container, done } = draw(judge());
  try {
    assert.equal(stageFile(container), 'shots/a.png');
    press('ArrowRight');
    assert.equal(stageFile(container), 'shots/b.gif', 'Right: the next shot, a GIF');
    press('ArrowLeft');
    press('ArrowLeft');
    assert.equal(stageFile(container), 'shots/c.png', 'Left from the first wraps to the last');
    // A text box: the note. The arrows stay in it.
    const note = container.querySelector<HTMLTextAreaElement>('.slip textarea');
    assert.ok(note, 'the note box is there');
    page.act(() => note.focus());
    press('ArrowRight');
    assert.equal(stageFile(container), 'shots/c.png', 'typing in the note, Right moves the cursor, not the shot');
  } finally {
    done();
  }
});

test("the screenshot judge's zoomed view: Right and Left change the zoomed shot, and Escape closes only the zoom", () => {
  const { container, done } = draw(judge());
  try {
    click(container.querySelector('.stage img'));
    assert.equal(zoomFile(container), 'shots/a.png', 'a click on the shot opens it zoomed');
    press('ArrowRight');
    assert.equal(zoomFile(container), 'shots/b.gif', 'Right: the next shot, zoomed');
    assert.match(container.querySelector('.zoom-overlay .rev-large-caption')?.textContent ?? '', /2 \/ 3/);
    press('ArrowLeft');
    press('ArrowLeft');
    assert.equal(zoomFile(container), 'shots/c.png', 'Left from the first wraps to the last, zoomed');
    assert.ok(container.querySelector('.zoom-overlay .zoom-stage'), 'still zoomable');
    press('Escape');
    assert.equal(container.querySelector('.zoom-overlay'), null, 'Escape closes the zoom');
    assert.equal(stageFile(container), 'shots/c.png', 'and the judge stays on the shot it was on');
  } finally {
    done();
  }
});

test("a request's screenshot opened large with the mouse: Right and Left step the judge, not the thumbnails behind it (#558 play check)", () => {
  const q = question(32, {
    title: 'Judge the cart', tier: 'Blocks a finished PR', review: { solving: 'VAT per rate', done: 'Shown per rate' },
  }, [shot('shots/a.png'), shot('shots/b.gif'), shot('shots/c.png')]);
  const { container, done } = draw(waiting([q], 32));
  try {
    const thumbs = [...container.querySelectorAll<HTMLElement>('.req-shot-thumbs .thumb')];
    assert.equal(thumbs.length, 3, 'the request shows its three screenshots as thumbnails');
    // A real mouse click focuses the button before it fires (Chrome, Edge); happy-dom's click() doesn't, so focus first.
    page.act(() => thumbs[1]!.focus());
    click(thumbs[1]);
    assert.equal(stageFile(container), 'shots/b.gif', 'the second shot opens large');
    // Compared as true/false: a failing assert.equal on two happy-dom elements prints their whole object graph and hangs.
    assert.ok(document.activeElement === container.querySelector('.req-large'), 'and the large view has taken the focus');
    press('ArrowRight');
    assert.equal(stageFile(container), 'shots/c.png', 'Right: the judge shows the next shot');
    assert.ok(!document.activeElement?.closest('.req-shot-thumbs'), 'and the focus is not on a thumbnail behind the view');
    press('ArrowRight');
    assert.equal(stageFile(container), 'shots/a.png', 'Right from the last wraps to the first');
    press('ArrowLeft');
    assert.equal(stageFile(container), 'shots/c.png', 'Left from the first wraps to the last');
    press('Escape');
    assert.equal(container.querySelector('.req-large'), null, 'Escape closes the large view');
    assert.ok(document.activeElement === thumbs[1], 'and the focus is back on the thumbnail it was opened from');
    press('ArrowRight');
    assert.ok(document.activeElement === thumbs[2], 'where the arrows move among the thumbnails again');
  } finally {
    done();
  }
});

// ---- The Files pane ----

test('the Files pane takes the pictures and videos of a folder, in its order, and leaves out folders and other files', () => {
  assert.deepEqual(page.mediaOf([
    { path: 'pics/sub', dir: true },
    { path: 'pics/a.png', dir: false },
    { path: 'pics/notes.md', dir: false },
    { path: 'pics/b.JPG', dir: false },
    { path: 'pics/c.mp4', dir: false },
    { path: 'pics/d.webm', dir: false },
  ]), ['pics/a.png', 'pics/b.JPG', 'pics/c.mp4', 'pics/d.webm']);
});

test('what takes the arrow keys itself: text boxes, a video, a drag handle, an unfolded text file; not a button or the page', () => {
  const host = document.createElement('div');
  host.innerHTML = '<input><textarea></textarea><video></video><div role="separator" tabindex="0"></div><pre class="rev-text-body" tabindex="0"><span>x</span></pre><button>b</button>';
  document.body.appendChild(host);
  try {
    const [input, area, video, handle, log, button] = [...host.children] as HTMLElement[];
    for (const el of [input, area, video, handle, log, log!.firstElementChild]) assert.equal(page.takesArrows(el), true, `${el!.tagName} takes them`);
    assert.equal(page.takesArrows(button), false, 'a button does not');
    assert.equal(page.takesArrows(document.body), false, 'nor the page');
    assert.equal(page.takesArrows(null), false, 'nor nothing focused');
  } finally {
    host.remove();
  }
});

test("the Files pane's viewer: Right and Left go to the next and previous picture or video in the folder, wrapping", async () => {
  listings = {
    pics: [
      { name: 'sub', path: 'pics/sub', dir: true },
      { name: 'a.png', path: 'pics/a.png', dir: false },
      { name: 'notes.md', path: 'pics/notes.md', dir: false },
      { name: 'b.jpg', path: 'pics/b.jpg', dir: false },
      { name: 'c.mp4', path: 'pics/c.mp4', dir: false },
    ],
  };
  let stack = ['pics/a.png'];
  const swaps: string[] = [];
  let redraw: () => void = () => {};
  const viewer = () => page.createElement(page.FileViewer, {
    sessionId: 's1', stack, folder: 'session', backToPane: true,
    onOpen: () => {}, onBack: () => {}, onClose: () => {},
    onSwap: (p: string) => { swaps.push(p); stack = [...stack.slice(0, -1), p]; redraw(); },
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const reactRoot = page.createRoot(container);
  redraw = () => reactRoot.render(viewer());
  page.act(() => redraw());
  const shown = () => {
    const img = container.querySelector('.file-body img')?.getAttribute('src');
    const video = container.querySelector('.file-body video')?.getAttribute('src');
    return fileOf(img ?? video);
  };
  const place = () => container.querySelector('.file-step .muted')?.textContent ?? null;
  try {
    await settle();
    assert.equal(shown(), 'pics/a.png');
    assert.equal(place(), '1 / 3', 'three pictures and videos in the folder; the folder and the .md are not among them');
    press('ArrowRight');
    assert.equal(shown(), 'pics/b.jpg', 'Right: the next picture');
    press('ArrowRight');
    assert.equal(shown(), 'pics/c.mp4', 'Right: the video after it');
    assert.equal(place(), '3 / 3');
    press('ArrowRight');
    assert.equal(shown(), 'pics/a.png', 'Right from the last wraps to the first');
    press('ArrowLeft');
    assert.equal(shown(), 'pics/c.mp4', 'Left from the first wraps to the last');
    // A focused video seeks with the arrows: they stay with it.
    const video = container.querySelector<HTMLElement>('.file-body video');
    assert.ok(video, 'the video is drawn');
    page.act(() => video.focus());
    press('ArrowLeft');
    assert.equal(shown(), 'pics/c.mp4', 'with the video focused, Left seeks it, not to another file');
    page.act(() => video.blur());
    // The buttons do the same as the keys.
    click(container.querySelector('[aria-label="Previous picture or video"]'));
    assert.equal(shown(), 'pics/b.jpg', '‹ shows the previous');
    click(container.querySelector('[aria-label="Next picture or video"]'));
    assert.equal(shown(), 'pics/c.mp4', '› shows the next');
    // With Back in the stack only the top was replaced: Back still goes to the pane.
    assert.deepEqual(stack, ['pics/c.mp4']);
    assert.ok(swaps.length >= 6, 'each step replaced the shown file');
  } finally {
    page.act(() => reactRoot.unmount());
    container.remove();
  }
});

test("a file opened from the chat (no Files pane folder) keeps the arrow keys to itself: nothing to step through", async () => {
  listings = { pics: [{ name: 'a.png', path: 'pics/a.png', dir: false }, { name: 'b.png', path: 'pics/b.png', dir: false }] };
  const swaps: string[] = [];
  const { container, done } = draw(page.createElement(page.FileViewer, {
    sessionId: 's1', stack: ['pics/a.png'], onOpen: () => {}, onBack: () => {}, onClose: () => {}, onSwap: (p: string) => swaps.push(p),
  }));
  try {
    await settle();
    press('ArrowRight');
    assert.deepEqual(swaps, [], 'no step from the chat');
    assert.equal(container.querySelector('.file-step'), null, 'and no ‹ ›');
  } finally {
    done();
  }
});
