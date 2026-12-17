// Issue #682: "Your answer" as one bar floating at the bottom of the question, at every width (Martin, 2026-12-16,
// question #2611; the mockup approved in question #2612). The right-hand rail is gone; the bar holds what is still open
// as a short checklist, the note, Send with "needs N more", and Withdraw under "…". These tests open requests in the
// real Waiting for you page in a small browser stand-in (happy-dom), as test/picture-chip-card.test.ts does, and read
// the bar; the last one reads the rules in styles.css that make it float and keep it clear of what it would cover.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, stop } from 'esbuild';
import { Window } from 'happy-dom';
import { inBlocks } from '../src/shared/blocks.ts';
import type { QuestionInfo } from '../src/shared/protocol.ts';

const root = path.join(import.meta.dirname, '..');

let page: any;
let dir: string;
let win: Window;

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:4394/' });
  for (const key of ['window', 'document', 'localStorage', 'location', 'history', 'getComputedStyle', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver', 'HTMLElement', 'HTMLIFrameElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'CSS']) {
    Object.defineProperty(globalThis, key, { value: (win as any)[key], configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
  // No Ledung behind this page: the draft read fails at once instead of reaching for a port.
  Object.defineProperty(globalThis, 'fetch', { value: async () => { throw new Error('no server in this test'); }, configurable: true, writable: true });
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  // As in typing-renders.test.ts: a MessageChannel that lets Node exit.
  (globalThis as any).MessageChannel = class {
    port1: { onmessage: ((e: unknown) => void) | null } = { onmessage: null };
    port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.({})) };
  };
  dir = mkdtempSync(path.join(tmpdir(), 'ledung-answer-bar-'));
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

/** A stored question as the page reads it: in blocks, as Ledung stores it (#509). */
function question(id: number, details: Record<string, unknown>, shots: unknown[] | null = null) {
  return inBlocks({
    id, sessionId: 's1', askedAt: Date.now() - id * 1000, question: `Question ${id}`, options: null, addressedTo: 'user',
    status: 'open', answer: null, answeredAt: null, answeredBy: null, aboutQuestion: null, forwardedFrom: null, aboutRequest: null,
    shots, deliveredAt: null, withdrawnReason: null, details,
  } as unknown as QuestionInfo);
}
const OPTIONS = [{ key: 'a', text: '**Read both marks**', cost: '20 min' }, { key: 'b', text: '**Skip the row**' }, { key: 'c', text: '**Ask the supplier**' }];
const plain = question(21, { title: 'How should the importer read a comma?', tier: 'Blocks a finished PR', issue: 'The import stops at a comma.', options: OPTIONS, opinions: [{ who: 'Manager', pick: 'a', why: 'It will come again.' }] });
const mixed = question(22, {
  title: 'Stock page', tier: 'Blocks a finished PR', signOff: true,
  review: { solving: 'Low stock went unnoticed.', done: 'A badge and a reorder list.' },
  decisions: [
    { key: 'badge', title: 'Badge colour', options: [{ key: 'a', text: '**Amber**' }, { key: 'b', text: '**Red**' }] },
    { key: 'list', title: 'Where the list goes', options: [{ key: 'a', text: '**Own tab**' }, { key: 'b', text: '**Under the table**' }] },
  ],
}, [shot('a.png'), shot('b.png')]);

/** Opens one request in the real Waiting for you page; `look` reads the page while it is open. */
function open<T>(q: ReturnType<typeof question>, look: (view: HTMLElement) => T): T {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const reactRoot = page.createRoot(container);
  const props = {
    questions: [q], permissions: [], sessions: [session], projects: [{ name: 'demo', questionTiers: TIERS }], chats: null,
    userName: 'Simon', questionId: q.id, onOpenQuestion: () => {}, onOpenSession: () => {}, onGoToConversation: () => {},
    onClose: () => {}, onLeaveShots: () => {}, sidebarHidden: false, onToggleSidebar: () => {}, newComputers: [], linkPairings: [],
    orders: [], run: async () => {},
  };
  try {
    page.act(() => reactRoot.render(page.createElement(page.WaitingView, props)));
    return look(container);
  } finally {
    page.act(() => reactRoot.unmount());
    container.remove();
  }
}
// Page elements are compared as yes/no or text, never handed to assert whole: printing a happy-dom element in a failure
// message walks its whole document and runs out of memory, so a red test hung instead of saying what was wrong.
const has = (view: HTMLElement, selector: string) => view.querySelector(selector) !== null;
const click = (el: Element | null | undefined) => { assert.ok(el, 'the control is there'); page.act(() => (el as HTMLElement).click()); };
const parts = (view: HTMLElement) => [...view.querySelectorAll('.req-bar .req-part')].map((b) => b.textContent!.replace(/\s+/g, ' ').trim());

test('a question has one "Your answer" bar, inside the scrolling question, and no rail beside it', () => {
  open(plain, (view) => {
    assert.ok(has(view, '.request-view'), 'the request page is open');
    assert.equal(has(view, '.req-rail'), false, 'the right-hand column is gone');
    const bars = view.querySelectorAll('[aria-label="Your answer"]');
    assert.equal(bars.length, 1, 'one place to answer, at every width');
    const bar = bars[0]!;
    assert.ok(bar.classList.contains('req-bar'));
    // Inside the scroll area, after the blocks: so it can stick to its bottom and come to rest under the last block.
    assert.ok(bar.closest('.desk') !== null, 'the bar is in the scrolling question');
    assert.ok(bar.previousElementSibling?.classList.contains('req-blocks') === true, 'it comes after the question\'s blocks');
    assert.ok(bar.querySelector('textarea[aria-label="Note to the asker"]') !== null, 'the note is in the bar');
    assert.equal(view.querySelectorAll('textarea[aria-label="Note to the asker"]').length, 1, 'one note box, not a second one for phones');
    assert.ok([...bar.querySelectorAll('button')].some((b) => b.textContent === 'Send answer'), 'Send is in the bar');
  });
});

test('the bar shows what is left: "○ Your pick" and "needs 1 more", then "✓ Your pick: a" once picked', () => {
  open(plain, (view) => {
    assert.deepEqual(parts(view), ['○ Your pick']);
    assert.equal(view.querySelector('.req-bar .req-left-send')?.textContent, 'needs 1 more');
    assert.equal(view.querySelector('.req-bar button.primary')?.getAttribute('aria-disabled'), 'true');
    click(view.querySelector('.opts .opt'));
    assert.deepEqual(parts(view), ['✓ Your pick: a']);
    assert.equal(has(view, '.req-bar .req-left'), false, 'nothing left to answer, in either place');
    assert.equal(view.querySelector('.req-bar button.primary')?.getAttribute('aria-disabled'), 'false');
  });
});

test('several decisions, a sign-off and screenshots each have a line in the bar\'s checklist', () => {
  open(mixed, (view) => {
    assert.deepEqual(parts(view), ['○ Screenshots 0 of 2', '○ Badge colour', '○ Where the list goes', '○ Sign-off']);
    assert.equal(view.querySelector('.req-bar .req-left-send')?.textContent, 'needs 3 more');
    click(view.querySelector('[data-part="d:list"] .opt:nth-child(2)'));
    click([...view.querySelectorAll('[data-part="sign-off"] button')].find((b) => b.textContent?.includes('Accepted')));
    assert.deepEqual(parts(view), ['○ Screenshots 0 of 2', '○ Badge colour', '✓ Where the list goes: b', '✓ Sign-off: Accepted']);
    assert.equal(view.querySelector('.req-bar .req-left-send')?.textContent, 'needs 1 more');
  });
});

test('Withdraw is under "…" in the bar, and still asks first', () => {
  open(plain, (view) => {
    const withdrawButtons = () => [...view.querySelectorAll('button')].filter((b) => /withdraw/i.test(b.textContent ?? ''));
    assert.deepEqual(withdrawButtons().map((b) => b.textContent), [], 'no Withdraw on the page until "…" is opened');
    const more = view.querySelector('.req-bar button[aria-label="More"]');
    assert.equal(more?.getAttribute('aria-expanded'), 'false');
    click(more);
    assert.equal(more?.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(withdrawButtons().map((b) => b.textContent), ['Withdraw…'], 'the menu holds Withdraw…');
    assert.ok(withdrawButtons()[0]!.closest('.req-bar') !== null, 'inside the bar');
    click(withdrawButtons()[0]);
    assert.match(view.querySelector('.req-more-menu')?.textContent ?? '', /Withdraw it for the asker\?/, 'it asks before it withdraws');
  });
});

test('the bar floats: stuck to the bottom of the scrolling page, shown at every width, its height kept free', () => {
  const css = readFileSync(path.join(root, 'web', 'src', 'styles.css'), 'utf8');
  const rule = (selector: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.split(',').some((s) => s.trim() === selector)).map((m) => m[2]!);
  assert.ok(rule('.req-bar').some((body) => /position:\s*sticky/.test(body) && /bottom:\s*0/.test(body)), '.req-bar sticks to the bottom');
  // Any rule whose selector ends in the bar, at any width: none hides it. The same probe finds the phone's hidden
  // "needs N more" beside Send, so it can see a hidden rule when there is one.
  const ending = (last: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.split(',').some((s) => s.trim().split(/\s+/).pop() === last)).map((m) => m[2]!);
  const hides = (bodies: string[]) => bodies.some((body) => /display:\s*none/.test(body));
  assert.equal(hides(ending('.req-left-send')), true, 'the probe finds a hidden rule where there is one');
  assert.equal(hides(ending('.req-bar')), false, 'no width hides the bar');
  assert.deepEqual(rule('.req-rail'), [], 'no rail rules are left');
  assert.ok(rule('.request-view .desk').some((body) => /scroll-padding-bottom:[^;]*var\(--req-bar-h/.test(body)), 'the page keeps the bar\'s height free');
});

// Issue #685: on Martin's phone the bar's note opened as a phone-number field. Both note boxes, the bar's and the
// sign-off's, say outright that they hold plain text: the normal keyboard, and no autofill of contacts or phone numbers.
test('the note boxes are plain text on a phone: the bar\'s note and the sign-off note', () => {
  const plainText = (box: Element | null) => ({ inputmode: box?.getAttribute('inputmode'), autocomplete: box?.getAttribute('autocomplete') });
  const want = { inputmode: 'text', autocomplete: 'off' };
  open(plain, (view) => {
    assert.deepEqual(plainText(view.querySelector('.req-bar textarea[aria-label="Note to the asker"]')), want, 'the bar\'s note');
  });
  open(mixed, (view) => {
    assert.deepEqual(plainText(view.querySelector('.req-bar textarea[aria-label="Note to the asker"]')), want, 'the bar\'s note on a review');
    assert.deepEqual(plainText(view.querySelector('[data-part="sign-off"] textarea')), want, 'the sign-off note');
  });
});
