// Issue #832: Waiting for you showed every order as a card above the questions until it had run, and for a day after
// (Martin, 2026-12-24: "why do we have three stuck "orders" in wfy?"). Now only an order that needs the person is a
// card at the top; those in force are one closed line at the bottom, and a finished one is gone. These tests draw the
// real list in a small browser stand-in (happy-dom), as test/picture-chip-card.test.ts does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, stop } from 'esbuild';
import { Window } from 'happy-dom';
import type { OrderInfo, OrderStatus } from '../src/shared/orders.ts';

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
  dir = mkdtempSync(path.join(tmpdir(), 'ledung-orders-folded-'));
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

const sessions = [
  { id: 'm1', project: 'orchard', role: 'manager', title: 'Manager', status: 'idle' },
  { id: 'm2', project: 'garden', role: 'manager', title: 'Gardener', status: 'idle' },
];

function order(id: number, status: OrderStatus, extra: Partial<OrderInfo> = {}): OrderInfo {
  return {
    id, managerId: 'm1', sessionId: 'm1', project: 'orchard', tool: null, command: `scripts/deploy.sh --site ${id}`, match: 'exact',
    until: 'once', source: { kind: 'question', questionId: 90 }, words: 'Confirm order', wordsAt: 1, createdAt: 1, awaySince: null,
    status, statusAt: Date.now(), note: null, runs: 0, lastRunAt: null, keepQuestion: null, ...extra,
  };
}

function question(id: number, extra: Record<string, unknown> = {}) {
  return {
    id, sessionId: 'm1', askedAt: Date.now(), question: `Question ${id}`, options: null, addressedTo: 'user',
    status: 'open', answer: null, answeredAt: null, answeredBy: null, aboutQuestion: null, forwardedFrom: null, aboutRequest: null,
    shots: null, deliveredAt: null, withdrawnReason: null, details: { title: `Question ${id}`, tier: 'Process' }, ...extra,
  };
}

/** Waiting for you, drawn; `show` draws it again with other orders, as the live connection does. */
function waiting(orders: OrderInfo[], questions: unknown[] = []) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const reactRoot = page.createRoot(container);
  const show = (now: OrderInfo[]) => page.act(() => reactRoot.render(page.createElement(page.WaitingView, {
    questions, permissions: [], sessions, projects: ['orchard', 'garden'].map((name) => ({ name, questionTiers: ['Process'] })), chats: null,
    userName: 'Robin', questionId: null, onOpenQuestion: () => {}, onOpenSession: () => {}, onGoToConversation: () => {},
    onClose: () => {}, onLeaveShots: () => {}, sidebarHidden: false, onToggleSidebar: () => {}, newComputers: [], linkPairings: [],
    orders: now, run: async () => {},
  })));
  show(orders);
  const ids = (cards: Iterable<Element>) => [...cards].map((c) => Number(/Order #(\d+)/.exec(c.textContent ?? '')![1]));
  const fold = () => container.querySelector<HTMLDetailsElement>('details.orders-fold');
  return {
    container, show, fold,
    /** The orders shown as cards outside the folded line. */
    cards: () => ids([...container.querySelectorAll('.order-card')].filter((c) => !c.closest('details'))),
    folded: () => ids(fold()?.querySelectorAll('.order-card') ?? []),
    line: () => fold()?.querySelector('summary .t')?.textContent ?? null,
    saysNothing: () => /Nothing is waiting for you/.test(container.querySelector('.empty-box')?.textContent ?? ''),
    close: () => { page.act(() => reactRoot.unmount()); container.remove(); localStorage.clear(); },
  };
}

/** Whether `a` comes before `b` on the page. */
const isBefore = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

test('a refused order and one waiting on the person stay cards at the top; those in force are one closed line below the questions; finished ones are gone', () => {
  const w = waiting([order(6, 'dropped'), order(5, 'done'), order(4, 'open'), order(3, 'refused', { note: 'held while away' }), order(2, 'waiting'), order(1, 'open')],
    [question(90, { status: 'answered', answer: 'Confirm order', answeredAt: Date.now(), answeredBy: 'user' }), question(91)]);
  try {
    assert.deepEqual(w.cards(), [3, 2]);
    assert.deepEqual(w.folded(), [4, 1]);
    assert.equal(w.line(), '2 orders in force');
    assert.equal(w.fold()!.open, false, 'closed at first');
    const [open, answered] = ['91', '90'].map((id) => [...w.container.querySelectorAll('.qrow')].find((r) => r.textContent!.includes(`#${id}`))!);
    const card = [...w.container.querySelectorAll('.order-card')].find((c) => !c.closest('details'))!;
    assert.ok(isBefore(card, open!), 'the refused order is above the question');
    assert.ok(isBefore(open!, w.fold()!), 'the folded line is below the question');
    assert.ok(isBefore(w.fold()!, answered!), 'and above what was answered');
  } finally { w.close(); }
});

test('the folded line shows each order with its command, its last problem and Cancel order, and counts one as one', () => {
  const w = waiting([order(1, 'open', { note: 'exit code 1: no network', runs: 1 })]);
  try {
    assert.equal(w.line(), '1 order in force');
    const card = w.fold()!.querySelector('.order-card')!;
    assert.equal(card.querySelector('.order-command')!.textContent, 'scripts/deploy.sh --site 1');
    assert.match(card.textContent!, /Last problem: exit code 1: no network/);
    assert.equal(card.querySelector('button.small')!.textContent, 'Cancel order');
  } finally { w.close(); }
});

test('an order leaves as soon as it ends, the line stays open meanwhile, and with none left there is no line', () => {
  const w = waiting([order(2, 'open'), order(1, 'open')]);
  try {
    w.fold()!.open = true;
    w.show([order(2, 'open'), order(1, 'done')]);
    assert.deepEqual([w.line(), w.folded(), w.cards()], ['1 order in force', [2], []]);
    assert.equal(w.fold()!.open, true, 'not closed under the person');
    w.show([order(2, 'dropped'), order(1, 'done')]);
    assert.equal(w.fold(), null);
    assert.deepEqual(w.cards(), []);
  } finally { w.close(); }
});

test('with only folded orders left the page says nothing is waiting; with a refused one it does not', () => {
  const w = waiting([order(1, 'open')]);
  try {
    assert.equal(w.saysNothing(), true);
    assert.equal(w.line(), '1 order in force');
    w.show([order(1, 'refused', { note: 'held while away' })]);
    assert.equal(w.saysNothing(), false);
    assert.deepEqual(w.cards(), [1]);
  } finally { w.close(); }
});

test('the folded line and the cards follow the project filter', () => {
  const garden = { managerId: 'm2', sessionId: 'm2', project: 'garden' };
  const w = waiting([order(4, 'refused', garden), order(3, 'open', garden), order(2, 'open'), order(1, 'open')]);
  try {
    assert.deepEqual([w.cards(), w.folded(), w.line()], [[4], [3, 2, 1], '3 orders in force'], 'All shows both projects');
    const chip = [...w.container.querySelectorAll('button.proj')].find((b) => b.textContent!.includes('orchard')) as HTMLButtonElement;
    page.act(() => chip.click());
    assert.deepEqual([w.cards(), w.folded(), w.line()], [[], [2, 1], '2 orders in force']);
  } finally { w.close(); }
});
