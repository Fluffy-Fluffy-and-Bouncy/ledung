// Issue #872: Copy in a linked computer's tab did nothing and didn't say so. The frame of a linked computer may write to
// the clipboard (computerFrame.ts, frameAllow), the desktop app lets exactly those pages do it (desktop/permissions.ts,
// told by the core), and a refused copy is said on the button. The real clipboard: test/loopback/linked-copy.ts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, stop } from 'esbuild';
import { Window } from 'happy-dom';
import WebSocket from 'ws';
import { linkedOrigins, mayUse } from '../desktop/permissions.ts';
import { DesktopBrowser } from '../src/browser/desktop.ts';
import { HANG_MS } from './limits.ts';
import { LinkedNodes, TOKEN, until } from './linked-nodes.ts';

const root = path.join(import.meta.dirname, '..');
let page: any;
let dir: string;
let win: Window;
const nodes = new LinkedNodes();
after(() => nodes.close());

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
  dir = mkdtempSync(path.join(tmpdir(), 'ledung-copy-'));
  const out = path.join(dir, 'page.mjs');
  await build({
    stdin: {
      contents: [
        "export { CopyButton } from './web/src/components/Markdown.tsx';",
        "export { ComputerFrames } from './web/src/components/ComputerTabs.tsx';",
        "export { createElement, act } from 'react';",
        "export { createRoot } from 'react-dom/client';",
      ].join('\n'),
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true, format: 'esm', platform: 'browser', outfile: out,
    loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty' },
    define: { 'process.env.NODE_ENV': '"development"' }, logLevel: 'silent',
  });
  page = await import(pathToFileURL(out).href);
});

after(async () => {
  await stop();
  await win.happyDOM.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Draws `element`, runs `check` on it, and takes it away again. */
async function drawn(element: unknown, check: (container: HTMLElement) => Promise<void> | void): Promise<void> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const reactRoot = page.createRoot(container);
  page.act(() => reactRoot.render(element));
  try {
    await check(container);
  } finally {
    page.act(() => reactRoot.unmount());
    container.remove();
  }
}

/** Presses Copy on a button for `text`, and gives what the button says after. */
async function pressed(text: string): Promise<string> {
  let says = '';
  await drawn(page.createElement(page.CopyButton, { text }), async (container) => {
    const button = container.querySelector('button')!;
    assert.equal(button.textContent, 'Copy');
    await page.act(async () => { button.click(); });
    says = button.textContent!;
  });
  return says;
}

/** The clipboard API as a secure page has it (writeText), or null: a page over plain HTTP, whose execCommand gives `old`. */
function clipboard(writeText: ((s: string) => Promise<void>) | null, old = false): void {
  Object.defineProperty(win, 'isSecureContext', { value: writeText !== null, configurable: true });
  Object.defineProperty(win.navigator, 'clipboard', { value: writeText ? { writeText } : undefined, configurable: true });
  (document as any).execCommand = () => old;
}

test('the button says Copied only for a copy that was made, and says so when it was refused', async () => {
  const wrote: string[] = [];
  clipboard(async (s) => { wrote.push(s); });
  assert.equal(await pressed('npm run "one"\ntwo'), 'Copied');
  assert.deepEqual(wrote, ['npm run "one"\ntwo'], 'exactly the text');
  clipboard(async () => { throw new Error('NotAllowedError'); });
  assert.equal(await pressed('x'), "Couldn't copy");
  // Over plain HTTP the older way answers false when it is refused.
  clipboard(null, true);
  assert.equal(await pressed('x'), 'Copied');
  clipboard(null, false);
  assert.equal(await pressed('x'), "Couldn't copy");
});

test("a linked computer's frame may write to the clipboard; one only listed in the config may not", async () => {
  const computer = (id: string, linked: boolean) => ({ id, name: id, colour: 'green', url: `https://${id}/`, here: false, ...(linked ? { linked } : {}), config: { name: id, colour: 'green' } });
  const computers = [computer('linked.test', true), computer('listed.test', false)];
  await drawn(page.createElement(page.ComputerFrames, { computers, opened: ['linked.test', 'listed.test'], shown: 'linked.test' }), (container) => {
    const allow = (id: string) => container.querySelector(`iframe[src="https://${id}/"]`)!.getAttribute('allow')!.split('; ');
    assert.deepEqual(allow('linked.test'), ['publickey-credentials-get', 'publickey-credentials-create', 'clipboard-write']);
    assert.deepEqual(allow('listed.test'), ['publickey-credentials-get', 'publickey-credentials-create']);
  });
});

test("a computer's open tab is loaded anew when it is linked or unlinked, as a browser fixes a frame's permissions at its load", () => {
  const frames = (linked: boolean) => page.createElement(page.ComputerFrames, {
    computers: [{ id: 'both.test', name: 'both', colour: 'green', url: 'https://both.test/', here: false, linked, config: { name: 'both', colour: 'green' } }], opened: ['both.test'], shown: 'both.test',
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const reactRoot = page.createRoot(container);
  const draw = (linked: boolean) => { page.act(() => reactRoot.render(frames(linked))); return container.querySelector('iframe')!; };
  try {
    const linked = draw(true);
    assert.ok(draw(true) === linked, 'a redraw keeps the frame');
    const unlinked = draw(false);
    assert.ok(unlinked !== linked, 'unlinked: a new frame');
    assert.doesNotMatch(unlinked.getAttribute('allow')!, /clipboard/);
    assert.ok(draw(true) !== unlinked, 'linked again: a new frame');
  } finally {
    page.act(() => reactRoot.unmount());
    container.remove();
  }
});

test("the app lets a linked computer's page write to the clipboard and nothing else, and other pages nothing", () => {
  const origins = { own: 'http://127.0.0.1:4317', linked: ['https://pc.example.test'] };
  const asked = ['clipboard-sanitized-write', 'notifications', 'fullscreen', 'clipboard-read', 'media', 'geolocation', 'display-capture', 'hid', 'openExternal'];
  const may = (url: string | undefined, o: Parameters<typeof mayUse>[2] = origins) => asked.filter((p) => mayUse(p, url, o));
  assert.deepEqual(may('http://127.0.0.1:4317/#/waiting'), ['clipboard-sanitized-write', 'notifications', 'fullscreen']);
  assert.deepEqual(may('https://pc.example.test/#/waiting'), ['clipboard-sanitized-write']);
  for (const url of ['http://pc.example.test/', 'https://pc.example.test:8443/', 'https://pc.example.test.evil.test/', 'https://evil.test/https://pc.example.test', 'http://127.0.0.1:4318/', 'data:text/html,x', 'null', '', undefined]) {
    assert.deepEqual(may(url), [], String(url));
  }
  // No Ledung attached: nothing is its own page, a page with no origin least of all.
  assert.deepEqual(may('data:text/html,x', { own: null, linked: ['null'] }), []);
});

test('the app takes only https origins as linked computers, and none from a Ledung that names none', () => {
  assert.deepEqual(linkedOrigins(['https://pc.example.test', 'http://pc.example.test', 'https://pc.example.test/', 'null', 7, 'nonsense']), ['https://pc.example.test']);
  assert.deepEqual(linkedOrigins(undefined), []);
  assert.deepEqual(linkedOrigins('https://pc.example.test'), []);
});

test('the core tells the app its linked computers: at once, and when one is linked or unlinked', () => {
  const own = { port: 4317, lanNames: [], publicName: 'mac.example.test' };
  const browser = new DesktopBrowser(own, { ledung: 'ab'.repeat(16) });
  const sent: { linked?: string[] }[] = [];
  const socket = Object.assign(new EventEmitter(), { send: (d: string) => { sent.push(JSON.parse(d)); }, close: () => {} });
  browser.setLinked(['https://pc.example.test']);
  browser.attach(socket as unknown as WebSocket);
  assert.deepEqual(sent.at(-1)!.linked, ['https://pc.example.test']);
  browser.setLinked(['https://pc.example.test']);
  assert.equal(sent.length, 1, 'nothing new, nothing sent');
  browser.setLinked([]);
  assert.equal(sent.length, 2);
  assert.equal(sent[1]!.linked, undefined, 'unlinked: none');
});

test('Ledung tells the connected app when a computer is linked and unlinked; one only listed in the config is never named', { timeout: HANG_MS }, async () => {
  const desktopBrowser = new DesktopBrowser({ port: 1, lanNames: [], publicName: null }, { ledung: 'ab'.repeat(16) });
  const mac = await nodes.ledung('mac.copy.test', [{ name: 'Listed', publicName: 'listed.copy.test' }], undefined, undefined, {}, { desktopBrowser });
  const pc = await nodes.ledung('pc.copy.test');
  const told: { linked?: string[] }[] = [];
  const app = new WebSocket(`ws://127.0.0.1:${mac.port}/desktop`);
  app.on('message', (d) => told.push(JSON.parse(String(d))));
  app.on('open', () => app.send(JSON.stringify({ type: 'hello', token: TOKEN })));
  try {
    await until(() => told.length > 0, 'the app to be greeted');
    assert.equal(told.at(-1)!.linked, undefined, 'none linked, the listed one not named');
    await nodes.link(pc, mac);
    await until(() => told.at(-1)!.linked !== undefined, 'the app to be told of the link');
    assert.deepEqual(told.at(-1)!.linked, ['https://pc.copy.test']);
    const page = await nodes.page(mac);
    const link = (await page('GET', 'links')).json.links[0];
    assert.equal((await page('POST', `links/${link.id}/remove`, {})).status, 200);
    await until(() => told.at(-1)!.linked === undefined, 'the app to be told of the unlinking');
  } finally {
    app.terminate();
  }
});

// The class of #872: a copy whose refusal nobody hears. Every copy in the page goes through copyText, which throws, and
// none of its callers drops that.
test('every copy in the page goes through copyText, and no caller drops its refusal', () => {
  const src = path.join(root, 'web', 'src');
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
  const direct: string[] = [];
  const dropped: string[] = [];
  for (const f of files) {
    const text = readFileSync(path.join(src, f), 'utf8');
    for (const line of text.split('\n')) {
      if (/clipboard\??\.write|execCommand\('copy'\)/.test(line)) direct.push(f.replaceAll('\\', '/'));
      if (/void copyText\(/.test(line)) dropped.push(f);
    }
  }
  assert.deepEqual(direct, ['components/Markdown.tsx', 'components/Markdown.tsx'], "copyText's own two ways, and no other");
  assert.deepEqual(dropped, []);
});
