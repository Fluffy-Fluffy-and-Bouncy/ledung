// The browser in a linked computer's tab between two Ledungs (issue #937, docs/steps/browser-panel.md, "In a linked
// computer's tab"): the app's own connection and proxy (no Electron) on the Mac, its tab on the PC paired and logged on
// as a real one, and the PC's localhost. What may connect, what it reaches, and everything that ends it.
import { after, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { LinkedLink } from '../desktop/linked-link.ts';
import { LinkedProxy, PROXY_USER } from '../desktop/linked-proxy.ts';
import { DesktopBrowser } from '../src/browser/desktop.ts';
import { ChosenBrowser, LinkedBrowser } from '../src/browser/linked.ts';
import type { ProjectConfig } from '../src/config.ts';
import { DESKTOP_LINKED_PATH, LINK_BROWSER_PATH, TICKET_MS, type LinkedOwn } from '../src/shared/linked-browser.ts';
import { networkList } from '../src/browser/net-addresses.ts';
import { FakePasskey } from './fake-passkey.ts';
import { listenOk } from './free-port.ts';
import { HANG_MS } from './limits.ts';
import { COOKIE, keyFor, LinkedNodes, TOKEN, until, type Node } from './linked-nodes.ts';

const nodes = new LinkedNodes();
after(() => nodes.close());
const ID = 'c3'.repeat(16);

interface Side extends Node { linkedBrowser: LinkedBrowser; chosen: ChosenBrowser }

/** A Ledung with the browser, wired as src/main.ts does. */
async function side(name: string): Promise<Side> {
  let node: Node | null = null;
  const own = new DesktopBrowser({ port: 0, lanNames: [], publicName: null }, { ledung: ID });
  const linkedBrowser = new LinkedBrowser({
    own: () => own.ownAddresses(), ledung: ID, now: nodes.now,
    problem: (page, link) => node!.server.browserProblem(page, link),
    mayBrowse: (id) => node!.manager.mayBrowse(id), projectProblem: (p) => node!.manager.browserProblem(p),
  });
  const chosen = new ChosenBrowser(own, linkedBrowser);
  node = await nodes.ledung(name, undefined, undefined, undefined, { browseRoots: [os.tmpdir()] }, { desktopBrowser: own, linkedBrowser, chosenBrowser: chosen });
  node.manager.attachBrowser(chosen);
  return Object.assign(node, { linkedBrowser, chosen });
}

/** A tab on `pc` paired through the link from `mac`, in a frame unless `framed` is false; logged on when asked. */
async function tab(mac: Node, pc: Node, framed = true) {
  const made = await (await nodes.page(mac))('POST', 'link-device-pair', { id: pc.name });
  assert.equal(made.status, 200, JSON.stringify(made.json));
  const code = new URL(made.json.url).pathname.slice('/p/'.length);
  const paired = await nodes.viaTunnel(pc.name, '/pair', {
    body: new URLSearchParams({ code, name: 'Mac app' }).toString(),
    headers: { origin: `https://${pc.name}`, 'content-type': 'application/x-www-form-urlencoded', ...(framed ? { 'sec-fetch-dest': 'iframe' } : {}) },
  });
  assert.equal(paired.status, 303, paired.body);
  const cookie = /^(__Host-ledung_device=[0-9a-f]{64})/.exec(String(paired.headers['set-cookie']))![1]!;
  const open = async () => {
    const ws = new WebSocket(`wss://${pc.name}/ws`, { createConnection: (() => nodes.connect(pc.name)) as never, headers: { cookie, origin: `https://${pc.name}` } });
    const key = await new Promise<string>((resolve, reject) => {
      ws.once('message', (d) => resolve(JSON.parse(String(d)).pageKey));
      ws.once('error', reject);
    });
    ws.on('error', () => {});
    after(() => ws.terminate());
    return { ws, key };
  };
  let live = await open();
  const passkey = new FakePasskey(pc.name);
  const api = async (route: string, body: unknown = {}, headers: Record<string, string> = {}) => {
    const r = await nodes.viaTunnel(pc.name, `/api/${route}`, { body: JSON.stringify(body), headers: { cookie, origin: `https://${pc.name}`, 'x-ledung-page': live.key, ...headers } });
    return { status: r.status, json: JSON.parse(r.body) as any };
  };
  /** One request signed with the tab's passkey. */
  const signed = async (route: string, body: unknown = {}) => {
    const challenge = (await api('passkey-challenge', { method: 'POST', path: `/api/${route}`, body: JSON.stringify(body) })).json;
    return api(route, body, { 'x-ledung-passkey': passkey.header(challenge) });
  };
  const logOn = async (first = false) => {
    // A frame's first passkey is allowed on that computer's own screen (link-device-allow).
    if (first) {
      const page = await nodes.page(pc);
      for (const d of (await page('GET', 'devices')).json.devices) await page('POST', `devices/${d.id}/allow-passkey`, {});
    }
    if (first) assert.equal((await api('passkey', { response: passkey.register((await api('passkey-options')).json) })).status, 200);
    const r = await signed('device-unlock');
    assert.equal(r.status, 200, JSON.stringify(r.json));
  };
  return {
    api, signed, logOn, cookie,
    ticket: async () => (await api('browser-ticket')).json.ticket as string,
    page: () => live,
    reopen: async () => { live = await open(); },
  };
}

/** The app's connection on the Mac with a ticket; answers every command with the address it was given. */
function app(mac: Node, to: string, ticket: string, token = TOKEN) {
  const seen: { own: LinkedOwn | null; over: boolean | null; commands: unknown[] } = { own: null, over: null, commands: [] };
  const link = new LinkedLink({
    port: mac.port, token, to, ticket,
    onOwn: (own) => { seen.own = own; },
    onCommand: async (c) => {
      seen.commands.push(c);
      return { id: c.id, ok: true, page: { url: 'url' in c ? c.url : 'https://seen.example/', title: 'Seen' }, text: 'words', png: 'cGlj' };
    },
    onClose: (over) => { seen.over = over; },
  });
  after(() => link.close());
  return { link, seen };
}

/** The PC's localhost page server, with a WebSocket echo. */
async function localPage(t: TestContext) {
  let asked = 0;
  const server = http.createServer((req, res) => { asked++; res.end(`the PC's page ${req.url}`); });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws) => ws.on('message', (d) => ws.send(`heard ${String(d)}`)));
  const port = await listenOk(server);
  t.after(() => { for (const c of wss.clients) c.terminate(); server.closeAllConnections(); server.close(); });
  return { port, asked: () => asked };
}

/** The app's proxy for a project of the PC's, over that connection, and one request through it. */
async function proxyOf(t: TestContext, link: LinkedLink, mac: Node, pc: Node, project = 'shop') {
  const proxy = new LinkedProxy({
    two: () => ({ here: { port: mac.port, lanNames: [], publicName: mac.name }, there: { port: pc.port, lanNames: [], publicName: pc.name }, near: [networkList([])] }),
    openLocal: (host, port) => link.stream({ project, host, port }),
  });
  await proxy.start();
  t.after(() => proxy.close());
  const auth = { 'Proxy-Authorization': `Basic ${Buffer.from(`${PROXY_USER}:${proxy.password}`).toString('base64')}` };
  const get = (url: string, headers: Record<string, string> = {}) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxy.port, agent: false, path: url, headers: { Host: new URL(url).host, ...auth, ...headers } }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode!, body }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
  const socket = (to: string) => new Promise<import('node:net').Socket>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxy.port, agent: false, method: 'CONNECT', path: to, headers: auth });
    req.on('connect', (_res, s) => resolve(s));
    req.on('error', reject);
    req.end();
  });
  return { get, socket };
}

const addProject = (node: Node, name: string, extra: Record<string, unknown> = {}) => {
  const folder = path.join(node.dir, name);
  fs.mkdirSync(folder, { recursive: true });
  node.manager.addProject({ name, runner: 'local', path: folder, ...extra } as ProjectConfig);
  node.store.createSession({ id: `${name}-s`, project: name, runner: 'local', title: 't', parentId: null, permissionMode: 'default', role: 'session' });
};

/** Well under the 15 s between an open connection's own checks. */
const AT_ONCE_MS = 10_000;

let n = 0;
/** Two linked Ledungs with a logged-on tab, and the app connected. */
async function connected() {
  const i = ++n;
  const mac = await side(`mac${i}.browser.test`);
  const pc = await side(`pc${i}.browser.test`);
  await nodes.link(mac, pc);
  addProject(pc, 'shop');
  const there = await tab(mac, pc);
  await there.logOn(true);
  const a = app(mac, pc.name, await there.ticket());
  assert.equal(await a.link.ready, null);
  return { mac, pc, there, ...a };
}

test('a logged-on tab\'s app gets that computer\'s sessions, and its localhost over the link', { timeout: HANG_MS }, async (t) => {
  const { mac, pc, link, seen } = await connected();
  assert.equal(seen.own!.ledung, ID);
  assert.deepEqual([seen.own!.own.port, seen.own!.own.publicName], [pc.port, pc.name]);
  assert.ok(Array.isArray(seen.own!.networks), 'it tells the networks it is on');
  assert.equal(mac.chosen.available(), false, 'the Mac\'s own sessions have no browser by it');

  // That computer's session tools.
  const caller = { session: 'shop-s', project: 'shop' };
  assert.equal(pc.chosen.available(), true);
  assert.equal((await pc.chosen.open(caller, 'http://localhost:3000/')).url, 'http://localhost:3000/');
  assert.equal((await pc.chosen.read(caller)).text, 'words');
  assert.equal((await pc.chosen.screenshot(caller)).png, 'cGlj');
  assert.deepEqual(seen.commands.map((c) => (c as { op: string; session: string }).op), ['open', 'read', 'screenshot']);

  // What its page may show, by that Ledung's own word.
  addProject(pc, 'walled', { lockdown: { level: 'A' } });
  // Level B can't be set on native Windows (test/lockdown-b.test.ts).
  const levelB = process.platform !== 'win32';
  if (levelB) addProject(pc, 'walled-b', { lockdown: { level: 'B' } });
  assert.deepEqual(await link.may('shop-s'), { project: 'shop' });
  for (const s of ['walled-s', ...(levelB ? ['walled-b-s'] : [])]) assert.match((await link.may(s) as { refused: string }).refused, /lockdown/, s);
  assert.match((await link.may('nobody') as { refused: string }).refused, /no such session/);

  const local = await localPage(t);
  const p = await proxyOf(t, link, mac, pc);
  assert.deepEqual(await p.get(`http://localhost:${local.port}/a`), { status: 200, body: "the PC's page /a" });
  const socket = await p.socket(`localhost:${local.port}`);
  const ws = new WebSocket(`ws://localhost:${local.port}/`, { createConnection: (() => socket) as never, headers: { origin: `http://localhost:${local.port}` } } as never);
  const heard = new Promise<string>((resolve, reject) => { ws.on('message', (d) => resolve(String(d))); ws.on('error', reject); });
  ws.on('open', () => ws.send('hi'));
  assert.equal(await heard, 'heard hi');
  ws.terminate();

  // Refused on that computer, whatever the app would let through: streams asked for past the app's own rules.
  const before = local.asked();
  const straight = async (target: { project: string; host: string; port: number }, headers = '') => {
    const s = link.stream(target)!;
    let out = '';
    s.on('data', (d: Buffer) => (out += d));
    s.write(`GET / HTTP/1.1\r\nHost: ${target.host}:${target.port}\r\n${headers}Connection: close\r\n\r\n`);
    await new Promise((r) => { s.once('close', r); s.once('end', r); });
    return out;
  };
  assert.match(await straight({ project: 'shop', host: 'localhost', port: local.port }), /200 OK/, 'the way in works');
  assert.match(await straight({ project: 'shop', host: 'localhost', port: local.port }, 'Origin: https://example.com\r\n'), /^HTTP\/1\.1 403/);
  for (const [what, target] of [
    ['its own Ledung', { project: 'shop', host: '127.0.0.1', port: pc.port }],
    ['its home network', { project: 'shop', host: '192.168.1.1', port: 80 }],
    ['a locked project', { project: 'walled', host: 'localhost', port: local.port }],
    ['no such project', { project: 'nope', host: 'localhost', port: local.port }],
  ] as const) assert.equal(await straight(target), '', what);
  assert.equal(local.asked(), before + 1);
});

test('only a computer\'s tab, in a frame, logged on and open, gets a ticket', { timeout: HANG_MS }, async () => {
  const mac = await side('mac-t.browser.test');
  const pc = await side('pc-t.browser.test');
  await nodes.link(mac, pc);
  const framed = await tab(mac, pc);
  assert.equal((await framed.api('browser-ticket')).status, 403, 'paired but read-only');
  await framed.logOn(true);
  assert.equal((await framed.api('browser-ticket')).status, 200, 'logged on');
  assert.equal((await framed.api('browser-ticket', {}, { 'x-ledung-page': 'f'.repeat(64) })).status, 403, 'not from its open page');
  assert.equal((await framed.api('browser-ticket', {}, { origin: 'https://evil.example' })).status, 403, 'from another page');
  // A passkey for this one request is not being logged on: the browser outlives a request.
  assert.equal((await framed.api('device-logout')).status, 200);
  const signed = await framed.signed('browser-ticket');
  assert.equal(signed.status, 403, JSON.stringify(signed.json));
  assert.equal((await framed.signed('device-name', { name: 'Mac app 2' })).status, 200, 'the same signature lets another change through');
  // A linked computer gives one pairing code in 10 minutes.
  nodes.clock += 11 * 60_000;
  const top = await tab(mac, pc, false);
  await top.logOn(true);
  assert.equal((await top.api('browser-ticket')).status, 403, 'a browser\'s own tab, not in a frame');
  // The screen of that computer itself is no linked computer's tab.
  assert.notEqual((await (await nodes.page(pc))('POST', 'browser-ticket', {})).status, 200);
});

test('a ticket works once, for 30 seconds, and only with the link its tab was paired through', { timeout: HANG_MS }, async () => {
  const mac = await side('mac-u.browser.test');
  const pc = await side('pc-u.browser.test');
  const nas = await side('nas-u.browser.test');
  await nodes.link(mac, pc);
  await nodes.link(nas, pc);
  const there = await tab(mac, pc);
  await there.logOn(true);

  const once = await there.ticket();
  assert.equal(await app(mac, pc.name, once).link.ready, null);
  assert.match(await app(mac, pc.name, once).link.ready ?? '', /not valid any more/, 'again');
  assert.match(await app(nas, pc.name, await there.ticket()).link.ready ?? '', /not valid any more/, 'another linked computer\'s');
  const late = await there.ticket();
  nodes.clock += TICKET_MS;
  assert.match(await app(mac, pc.name, late).link.ready ?? '', /not valid any more/, 'too late');
  const older = await there.ticket();
  const newer = await there.ticket();
  assert.match(await app(mac, pc.name, older).link.ready ?? '', /not valid any more/, 'a newer one was given');
  assert.equal(await app(mac, pc.name, newer).link.ready, null);
  for (const bad of ['', 'x', 'A'.repeat(43)]) assert.ok(await app(mac, pc.name, bad).link.ready, `"${bad}"`);
});

/** How an upgrade is answered: 101, or the refusal's status. */
const upgrade = (url: string, opts: object) => new Promise<number>((resolve) => {
  const ws = new WebSocket(url, opts as never);
  ws.on('open', () => { ws.terminate(); resolve(101); });
  ws.on('unexpected-response', (_req, res) => { res.resume(); ws.terminate(); resolve(res.statusCode!); });
  ws.on('error', () => {});
});

test('the app\'s way in is this computer\'s own only, with the token; the link\'s only through the tunnel, with a link key', { timeout: HANG_MS }, async () => {
  const { mac, pc, there } = await connected();
  const tunnel = (name: string) => ({ createConnection: () => nodes.connect(name) });
  const local = `ws://127.0.0.1:${mac.port}${DESKTOP_LINKED_PATH}`;
  assert.equal(await upgrade(local, {}), 101, 'the app');
  assert.equal(await upgrade(local, { headers: { origin: `http://127.0.0.1:${mac.port}`, cookie: COOKIE } }), 403, 'a page, even Ledung\'s own');
  assert.equal(await upgrade(local, { headers: { host: 'evil.example' } }), 403, 'another name');
  assert.equal(await upgrade(`wss://${mac.name}${DESKTOP_LINKED_PATH}`, tunnel(mac.name)), 403, 'through the public name');
  assert.ok(await app(mac, pc.name, await there.ticket(), 'e'.repeat(64)).link.ready, 'the wrong token');
  assert.match(await app(mac, 'stranger.example.test', await there.ticket()).link.ready ?? '', /not linked/, 'a computer that is not linked');

  const key = `Bearer ${keyFor(mac, pc)}`;
  const far = `wss://${pc.name}${LINK_BROWSER_PATH}`;
  assert.equal(await upgrade(far, { ...tunnel(pc.name), headers: { authorization: key } }), 101, 'the linked Ledung');
  assert.equal(await upgrade(far, tunnel(pc.name)), 403, 'no key');
  assert.equal(await upgrade(far, { ...tunnel(pc.name), headers: { authorization: `Bearer ${'0'.repeat(64)}` } }), 403, 'a wrong key');
  assert.equal(await upgrade(far, { ...tunnel(pc.name), headers: { authorization: key, origin: `https://${pc.name}` } }), 403, 'a page');
  assert.equal(await upgrade(far, { ...tunnel(pc.name), headers: { cookie: there.cookie } }), 403, 'the paired tab itself');
  assert.equal(await upgrade(`ws://127.0.0.1:${pc.port}${LINK_BROWSER_PATH}`, { headers: { authorization: key } }), 403, 'not through the tunnel');
});

test('it ends at once when the tab is logged off, removed or closed, and when the computers are unlinked', { timeout: HANG_MS }, async (t) => {
  const local = await localPage(t);
  const endings: [string, boolean, (c: Awaited<ReturnType<typeof connected>>) => unknown][] = [
    ['logged off', true, (c) => c.there.api('device-logout')],
    // Its page may come back by itself, so the app keeps the tabs for a while.
    ['closed', false, (c) => c.there.page().ws.terminate()],
    ['pairing removed', true, async (c) => {
      const page = await nodes.page(c.pc);
      const [device] = (await page('GET', 'devices')).json.devices;
      assert.equal((await page('POST', `devices/${device.id}/revoke`, {})).status, 200);
    }],
    ['unlinked there', true, async (c) => {
      const page = await nodes.page(c.pc);
      assert.equal((await page('POST', `links/${(await page('GET', 'links')).json.links[0].id}/remove`, {})).status, 200);
    }],
    // The other computer can't hear of it, so this one's own end is what counts.
    ['unlinked here, the other one not reachable', true, async (c) => {
      nodes.offline(c.pc.name);
      const page = await nodes.page(c.mac);
      assert.equal((await page('POST', `links/${(await page('GET', 'links')).json.links[0].id}/remove`, {})).status, 200);
    }],
    ['unlinked here', true, async (c) => {
      const page = await nodes.page(c.mac);
      assert.equal((await page('POST', `links/${(await page('GET', 'links')).json.links[0].id}/remove`, {})).status, 200);
    }],
  ];
  await Promise.all(endings.map(async ([what, over, end]) => {
    const c = await connected();
    const p = await proxyOf(t, c.link, c.mac, c.pc);
    assert.equal((await p.get(`http://localhost:${local.port}/`)).status, 200, `${what}: before`);
    const at = Date.now();
    await end(c);
    await until(() => c.seen.over !== null, `${what}: the end`);
    assert.ok(Date.now() - at < AT_ONCE_MS, `${what}: at once, not at the next look round (${Date.now() - at} ms)`);
    assert.equal(c.seen.over, over, `${what}: for good`);
    assert.equal((await p.get(`http://localhost:${local.port}/`)).status, 403, `${what}: localhost after`);
    await until(() => !c.pc.chosen.available(), `${what}: the sessions' browser gone`);
  }));
});

test('a page that lost its connection comes back with a new ticket, and a newer connection replaces the old', { timeout: HANG_MS }, async () => {
  const c = await connected();
  c.there.page().ws.terminate();
  await until(() => c.seen.over !== null, 'the end');
  await c.there.reopen();
  const again = app(c.mac, c.pc.name, await c.there.ticket());
  assert.equal(await again.link.ready, null);
  const newer = app(c.mac, c.pc.name, await c.there.ticket());
  assert.equal(await newer.link.ready, null);
  await until(() => again.seen.over !== null, 'the old one\'s end');
  assert.equal(again.seen.over, false, 'replaced is not the end of the tabs');
  assert.equal(c.pc.chosen.available(), true);
});

test('a project locked while its page is open loses localhost at the next request', { timeout: HANG_MS }, async (t) => {
  const c = await connected();
  const local = await localPage(t);
  const p = await proxyOf(t, c.link, c.mac, c.pc);
  assert.equal((await p.get(`http://localhost:${local.port}/`)).status, 200);
  const held = c.link.stream({ project: 'shop', host: 'localhost', port: local.port })!;
  const ask = () => new Promise<string>((resolve) => {
    // To the end of its words: head and body may come apart.
    let text = '';
    const more = (d: Buffer) => {
      text += String(d);
      if (!/the PC's page|lockdown/.test(text)) return;
      held.off('data', more);
      resolve(text);
    };
    held.on('data', more);
    held.write(`GET / HTTP/1.1\r\nHost: localhost:${local.port}\r\n\r\n`);
  });
  assert.match(await ask(), /HTTP\/1\.1 200 [^]*the PC's page/);
  const config = (c.pc.manager as unknown as { projectStore: { get(n: string): { config: ProjectConfig } } }).projectStore.get('shop').config;
  c.pc.manager.updateProject('shop', { ...config, lockdown: { level: 'A' } } as ProjectConfig);
  const before = local.asked();
  assert.match(await ask(), /HTTP\/1\.1 403 [^]*lockdown/, 'on the stream that was open already');
  assert.notEqual((await p.get(`http://localhost:${local.port}/`)).status, 200);
  assert.match((await c.link.may('shop-s') as { refused: string }).refused, /lockdown/);
  assert.equal(local.asked(), before);
});

test('a linked Ledung from before this is said to need the update, on this computer\'s page only', { timeout: HANG_MS }, async () => {
  const mac = await side('mac-o.browser.test');
  const pc = await nodes.ledung('pc-o.browser.test');
  const nas = await side('nas-o.browser.test');
  await nodes.link(mac, pc);
  await nodes.link(mac, nas);
  const computers = async (node: Node) => (await (await nodes.page(node))('GET', 'state')).json.computers as { id: string; noBrowser?: boolean }[];
  const list = await computers(mac);
  assert.equal(list.find((c) => c.id === pc.name)!.noBrowser, true);
  assert.equal(list.find((c) => c.id === nas.name)!.noBrowser, undefined);
  assert.ok((await computers(pc)).every((c) => c.noBrowser === undefined));
  // And nothing breaks: its tab gives no ticket, and the app hears why.
  const there = await tab(mac, pc);
  await there.logOn(true);
  assert.equal((await there.api('browser-ticket')).status, 404);
  assert.ok(await app(mac, pc.name, 'A'.repeat(43)).link.ready);
});
