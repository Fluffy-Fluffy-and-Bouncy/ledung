// Issue #868: "Model for chats" in Settings and what New chat does with it, drawn in a small browser stand-in
// (happy-dom), as test/orders-folded.test.ts does. The page's own requests are caught at fetch.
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
/** Every request the page made: its path and body. */
let sent: { path: string; body: any }[] = [];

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
  globalThis.fetch = (async (url: unknown, init?: { body?: string }) => {
    sent.push({ path: String(url), body: init?.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ id: 'new-chat' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  dir = mkdtempSync(path.join(tmpdir(), 'ledung-chats-model-'));
  const out = path.join(dir, 'page.mjs');
  await build({
    stdin: {
      contents: [
        "export { NewChatView } from './web/src/chats/ChatViews.tsx';",
        "export { AccountsSettings } from './web/src/projects/AccountsView.tsx';",
        "export { ChatsModel } from './web/src/projects/ChatsModel.tsx';",
        "export { connectionHello } from './web/src/api.ts';",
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
  // The page sends changes only once it has its connection's key.
  page.connectionHello('test-key');
});

after(async () => {
  await stop();
  await win.happyDOM.close();
  rmSync(dir, { recursive: true, force: true });
});

const run = async (action: () => Promise<unknown>) => { await action(); };

async function draw(component: any, props: object): Promise<{ el: any; redraw(more: object): Promise<void>; gone(): Promise<void> }> {
  sent = [];
  const el = document.createElement('div');
  document.body.append(el);
  const r = page.createRoot(el);
  const redraw = (more: object) => page.act(async () => r.render(page.createElement(component, { ...props, ...more })));
  await redraw({});
  return { el, redraw, gone: async () => { await page.act(async () => r.unmount()); el.remove(); } };
}
/** Long enough for a request caught above to be answered and drawn. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
/** Sets a field as a person does: React hears it only through the element's own setter. */
async function set(field: any, value: string): Promise<void> {
  await page.act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new (win as any).Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    await settle();
  });
}
const press = (el: any, text: string) => page.act(async () => {
  const b = [...el.querySelectorAll('button')].find((x: any) => x.textContent === text) as any;
  assert.ok(b, `the button ${text}`);
  b.click();
  await settle();
});
const labelled = (el: any, text: string) => [...el.querySelectorAll('label')].find((l: any) => l.textContent.trim().startsWith(text)) as any;

const CHATS = { folder: '/home/me', permissionMode: 'auto', sensitive: { commandPatterns: [], pathPatterns: [], mcpTools: [] }, fromConfig: { commandPatterns: [], pathPatterns: [], mcpTools: [] }, colour: null };
const CODEX = { enabled: true, models: [{ id: 'gpt-5', name: 'GPT-5', efforts: [] }] };
const newChat = (model: string | null, codex: object | null = null) =>
  draw(page.NewChatView, { chats: { ...CHATS, model }, profiles: [], accounts: [], defaultAccount: null, codex, run, onStarted: () => {} });

test('Model for chats: a short name and the default are saved when picked, a full name when typed and saved', async () => {
  const v = await draw(page.ChatsModel, { model: null, run });
  const select = () => labelled(v.el, 'Model for chats').querySelector('select');
  assert.equal(select().value, '', "Claude Code's own default until one is chosen");
  await set(select(), 'opus');
  assert.deepEqual(sent, [{ path: '/api/chats-model', body: { model: 'opus' } }]);
  await v.redraw({ model: 'opus' });
  assert.equal(select().value, 'opus');
  await set(select(), '');
  assert.deepEqual(sent.at(-1)!.body, { model: null }, 'back to the default');

  assert.equal(labelled(v.el, 'Full model name'), undefined, 'no name field until it is asked for');
  await set(select(), [...select().options].at(-1).value);
  assert.equal(sent.length, 2, 'asking for the name field saves nothing');
  await set(labelled(v.el, 'Full model name').querySelector('input'), ' claude-opus-5-6 ');
  await press(v.el, 'Save model');
  assert.deepEqual(sent.at(-1)!.body, { model: 'claude-opus-5-6' });
  await v.redraw({ model: 'claude-opus-5-6' });
  assert.equal(labelled(v.el, 'Full model name'), undefined);
  assert.equal(select().value, 'claude-opus-5-6', 'a full name is shown as the choice');
  await v.gone();
});

test('Settings → Accounts has Model for chats right after Account for chats, showing the choice', async () => {
  const v = await draw(page.AccountsSettings, { accounts: [], choices: { chats: null, newProjects: null }, chatsModel: 'opus', defaultIdentity: null, configFileProblems: [], projects: [], run });
  const account = labelled(v.el, 'Account for chats');
  assert.ok(account);
  assert.equal(account.nextElementSibling, labelled(v.el, 'Model for chats'));
  assert.equal(labelled(v.el, 'Model for chats').querySelector('select').value, 'opus');
  await v.gone();
});

test("New chat shows Settings' model and leaves it to Ledung while untouched; a typed one, or none, goes with the chat", async () => {
  const v = await newChat('claude-opus-5-6');
  const field = () => labelled(v.el, 'Model').querySelector('input');
  assert.equal(field().value, 'claude-opus-5-6');
  assert.match(labelled(v.el, 'Model').textContent, /Settings' Model for chats/);
  await press(v.el, 'Start chat');
  assert.equal(sent.at(-1)!.path, '/api/chats-new');
  assert.ok(!('model' in sent.at(-1)!.body), 'untouched: the setting decides');
  // Changed in Settings while the page is open: followed.
  await v.redraw({ chats: { ...CHATS, model: 'sonnet' } });
  assert.equal(field().value, 'sonnet');
  await set(field(), 'haiku');
  await press(v.el, 'Start chat');
  assert.equal(sent.at(-1)!.body.model, 'haiku');
  await set(field(), '');
  assert.equal(field().value, '', "an emptied field stays empty: Claude Code's own default");
  await press(v.el, 'Start chat');
  assert.equal(sent.at(-1)!.body.model, 'default');
  await v.gone();

  const none = await newChat(null);
  assert.equal(labelled(none.el, 'Model').querySelector('input').value, '');
  assert.doesNotMatch(labelled(none.el, 'Model').textContent, /Settings/);
  await press(none.el, 'Start chat');
  assert.ok(!('model' in sent.at(-1)!.body), 'nothing chosen: as before');
  await none.gone();
});

test("a Codex chat in New chat neither shows nor sends Settings' Claude model", async () => {
  const v = await newChat('opus', CODEX);
  assert.equal(labelled(v.el, 'Model').querySelector('input').value, 'opus', 'Claude Code has it');
  await set(labelled(v.el, 'Agent').querySelector('select'), 'codex');
  const select = () => labelled(v.el, 'Model').querySelector('select');
  assert.equal(select().value, '');
  await press(v.el, 'Start chat');
  assert.equal(sent.at(-1)!.body.provider, 'codex');
  assert.ok(!('model' in sent.at(-1)!.body));
  await set(select(), 'gpt-5');
  await press(v.el, 'Start chat');
  assert.equal(sent.at(-1)!.body.model, 'gpt-5');
  // Back on Claude Code, the setting is followed again.
  await set(labelled(v.el, 'Agent').querySelector('select'), 'claude');
  assert.equal(labelled(v.el, 'Model').querySelector('input').value, 'opus');
  await v.gone();
});
