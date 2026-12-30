// A message that didn't arrive comes back into the real message box (issue #922), drawn as the whole session view in a
// small browser stand-in (happy-dom), as composer-plus-menu.test.ts does: above what was typed since, or into the
// session's saved draft when the person has left it.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, stop } from 'esbuild';
import { Window } from 'happy-dom';
import { removeTemp } from './temp.ts';

const realFetch = globalThis.fetch;
const root = path.join(import.meta.dirname, '..');
let page: any;
let dir: string;
let win: Window;

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:4398/' });
  for (const key of ['window', 'document', 'localStorage', 'location', 'history', 'getComputedStyle', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver', 'HTMLElement', 'HTMLIFrameElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent']) {
    Object.defineProperty(globalThis, key, { value: (win as any)[key], configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  // Bundled, act() queues through a new MessageChannel each time, whose ports keep Node from exiting.
  (globalThis as any).MessageChannel = class {
    port1: { onmessage: ((e: unknown) => void) | null } = { onmessage: null };
    port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.({})) };
  };
  dir = mkdtempSync(path.join(tmpdir(), 'ledung-send-back-'));
  const out = path.join(dir, 'page.mjs');
  await build({
    stdin: {
      contents: [
        "export { SessionView } from './web/src/App.tsx';",
        "export { connectionHello } from './web/src/api.ts';",
        "export { createElement, act } from 'react';",
        "export { createRoot } from 'react-dom/client';",
      ].join('\n'),
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true, format: 'esm', platform: 'browser', outfile: out, logLevel: 'silent',
    loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty' }, define: { 'process.env.NODE_ENV': '"development"' },
  });
  page = await import(pathToFileURL(out).href);
  page.connectionHello('key');
});

after(async () => {
  globalThis.fetch = realFetch;
  await win.happyDOM.close();
  await stop();
  removeTemp(dir);
});

function session(status = 'idle') {
  return {
    id: 's1', project: 'demo', runner: 'local', title: 'Send back', role: 'session', status, permissionMode: 'default',
    claudeSessionId: 'c1', model: null, requestedModel: null, profile: null, clearDue: null, clearedAt: null, compacting: null,
    claudeVersion: null, cwd: null, workDir: null, createdAt: 1, endedAt: null, endReason: null, parentId: null, backgroundTasks: 0,
    branch: null, contextTokens: null, contextWindow: null, pr: null, tickets: [], priority: 'normal', priorityNote: null, paused: false,
    queuedAt: null, account: null, archivedAt: null, order: null, remoteControl: null,
  };
}

async function drawSession() {
  const s = session();
  const l = {
    sessions: [s], projects: [{ name: 'demo', colours: null }], workflows: {}, runs: {}, chats: null, machine: null, overview: null, board: null, away: null,
    questions: {}, permissions: {}, messages: [], hasEarlier: false, loadEarlier: async () => {}, userName: 'Simon', bangShell: 'bash',
  };
  const errors: string[] = [];
  const host = document.createElement('div');
  document.body.appendChild(host);
  const r = page.createRoot(host);
  await page.act(async () => r.render(page.createElement(page.SessionView, {
    session: s, ledung: l, pendingCount: 0, run: async (a: () => Promise<unknown>) => { await a().catch((e: Error) => errors.push(e.message)); },
    focusQuestion: null, cameFrom: null, onOpenQuestion: () => {}, onOpenBoardThread: () => {}, onBack: () => {},
  })));
  return { host, errors, done: async () => { await page.act(async () => r.unmount()); host.remove(); } };
}

const box = (host: HTMLElement) => host.querySelector('.composer textarea') as HTMLTextAreaElement;
async function type(host: HTMLElement, text: string) {
  const a = box(host);
  await page.act(async () => {
    Object.getOwnPropertyDescriptor((win as any).HTMLTextAreaElement.prototype, 'value')!.set!.call(a, text);
    a.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** Presses Send on `text`; the request stands until `refuse` answers it. */
async function sendHeld(host: HTMLElement, text: string): Promise<{ refuse: () => Promise<void> }> {
  let answer = (_: Response) => {};
  const asked: string[] = [];
  globalThis.fetch = ((url: string, init?: { method?: string }) => {
    if (init?.method !== 'POST') return Promise.resolve(new Response('{}'));
    asked.push(url);
    return new Promise<Response>((r) => { answer = r; });
  }) as unknown as typeof fetch;
  await type(host, text);
  const send = [...host.querySelectorAll('.composer .send-row button')].find((b) => b.textContent === 'Send') as HTMLButtonElement;
  await page.act(async () => send.click());
  assert.deepEqual(asked, ['/api/sessions/s1/messages']);
  return {
    refuse: () => page.act(async () => {
      answer(new Response(JSON.stringify({ error: 'Refused.' }), { status: 400 }));
      await new Promise((r) => setTimeout(r, 20));
    }),
  };
}

test('a failed send puts its text back in the box, above what was typed since', async () => {
  localStorage.clear();
  const view = await drawSession();
  try {
    const { refuse } = await sendHeld(view.host, 'lost');
    assert.equal(box(view.host).value, '', 'the box is free while it is on its way');
    await type(view.host, 'typed since');
    await refuse();
    assert.deepEqual(view.errors, ['Refused.']);
    assert.equal(box(view.host).value, 'lost\n\ntyped since');
  } finally {
    await view.done();
  }
});

test('a send that fails after the session was left is in its box when it is opened again', async () => {
  localStorage.clear();
  const left = await drawSession();
  const { refuse } = await sendHeld(left.host, 'lost');
  await left.done();
  await refuse();
  const again = await drawSession();
  try {
    assert.equal(box(again.host).value, 'lost');
  } finally {
    await again.done();
  }
});
