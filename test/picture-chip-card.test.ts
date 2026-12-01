// Issue #535: the screenshot chip on a Waiting for you card was tied to screenshots to judge only, so a review whose
// pictures came as evidence showed none (Martin, 2026-11-30: "if a card has pictures on it it should have the printscreen
// tag as well. even if its a review"). These tests draw the real Waiting for you list in a small browser stand-in
// (happy-dom), as test/markdown-keeps.test.ts does, and read each card's chip.
import { test, before, after } from 'node:test';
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

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:4394/' });
  for (const key of ['window', 'document', 'localStorage', 'location', 'history', 'getComputedStyle', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver', 'HTMLElement', 'HTMLIFrameElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent']) {
    Object.defineProperty(globalThis, key, { value: (win as any)[key], configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  // As in typing-renders.test.ts: a MessageChannel that lets Node exit.
  (globalThis as any).MessageChannel = class {
    port1: { onmessage: ((e: unknown) => void) | null } = { onmessage: null };
    port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.({})) };
  };
  dir = mkdtempSync(path.join(tmpdir(), 'ledung-picture-chip-'));
  const out = path.join(dir, 'page.mjs');
  await build({
    stdin: {
      contents: [
        "export { WaitingView } from './web/src/components/WaitingView.tsx';",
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
  await stop();
  await win.happyDOM.close();
  rmSync(dir, { recursive: true, force: true });
});

const TIERS = ['Blocks a finished PR', 'Blocks a card from Ready', 'Process', 'Housekeeping', 'Record only'];
const session = { id: 's1', project: 'demo', role: 'session', title: 'Worker', status: 'idle' };
const shot = (p: string) => ({ path: p, group: '#198 Cart', lookFor: 'the total', doneWhen: null, facts: [], opinions: [] });
const evidence = (file: string, kind: 'image' | 'text') => ({ file, caption: file, kind });

function question(id: number, details: Record<string, unknown>, shots: unknown[] | null = null) {
  return {
    id, sessionId: 's1', askedAt: Date.now() - id * 1000, question: `Question ${id}`, options: null, addressedTo: 'user',
    status: 'open', answer: null, answeredAt: null, answeredBy: null, aboutQuestion: null, forwardedFrom: null, aboutRequest: null,
    shots, deliveredAt: null, withdrawnReason: null, details,
  };
}
const review = (id: number, files: ReturnType<typeof evidence>[]) => question(id, {
  title: `Review ${id}`, tier: 'Blocks a finished PR', review: { solving: 'VAT per rate', done: 'Shown per rate', evidence: files },
});

/** Each card's screenshot chip text by question number, null for a card without one. */
function chips(questions: unknown[]): Map<number, string | null> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const reactRoot = page.createRoot(container);
  const props = {
    questions, permissions: [], sessions: [session], projects: [{ name: 'demo', questionTiers: TIERS }], chats: null,
    userName: 'Simon', questionId: null, onOpenQuestion: () => {}, onOpenSession: () => {}, onGoToConversation: () => {},
    onClose: () => {}, onLeaveShots: () => {}, sidebarHidden: false, onToggleSidebar: () => {}, newComputers: [], linkPairings: [],
    orders: [], run: async () => {},
  };
  try {
    page.act(() => reactRoot.render(page.createElement(page.WaitingView, props)));
    const out = new Map<number, string | null>();
    for (const row of container.querySelectorAll('.qrow')) {
      const id = /#(\d+)/.exec(row.querySelector('.meta')?.textContent ?? '')?.[1];
      if (id) out.set(Number(id), row.querySelector('.shot-chip')?.textContent ?? null);
    }
    return out;
  } finally {
    page.act(() => reactRoot.unmount());
    container.remove();
  }
}

test('a Waiting for you card shows the screenshot chip for every picture it carries, and none for text evidence only', () => {
  const shown = chips([
    review(11, [evidence('shots/cart.png', 'image'), evidence('shots/checkout.jpg', 'image'), evidence('logs/test.log', 'text')]),
    review(12, [evidence('logs/test.log', 'text'), evidence('docs/notes.md', 'text')]),
    question(13, { title: 'Judge these', tier: 'Process' }, [shot('a.png'), shot('b.png'), shot('c.png')]),
    question(14, { title: 'Sign off with pictures', tier: 'Process', signOff: true, review: { solving: 'Cart', done: 'Done', evidence: [evidence('shots/cart.png', 'image')] } }, [shot('d.png')]),
  ]);
  assert.deepEqual([...shown.keys()].sort(), [11, 12, 13, 14], 'every card is in the list');
  assert.equal(shown.get(11), '2 screenshots', 'a review with two pictures among its evidence');
  assert.equal(shown.get(12), null, 'a review whose evidence is only text');
  assert.equal(shown.get(13), '3 screenshots', 'a screenshots question, as before');
  assert.equal(shown.get(14), '2 screenshots', "a request's screenshot and its evidence picture, in one count");
});
