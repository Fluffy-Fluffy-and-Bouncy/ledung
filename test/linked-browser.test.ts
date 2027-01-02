// The browser in a linked computer's tab (issue #937, docs/steps/browser-panel.md, "In a linked computer's tab"): each
// rule on its own, on both computers' sides. Between two Ledungs, with the ticket and the link: linked-browser-link.test.ts.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { duplexPair } from 'node:stream';
import vm from 'node:vm';
import { DesktopBrowser, NO_BROWSER_ANYWHERE, type AppSocket } from '../src/browser/desktop.ts';
import { ChosenBrowser, type LinkedBrowser } from '../src/browser/linked.ts';
import { BROWSER_TOOLS, browserTools } from '../src/sessions/browser-tools.ts';
import { readTarget, serveLocalhost } from '../src/browser/localhost.ts';
import { appDir } from '../src/platform/paths.ts';
import { APP_TOO_OLD, otherTooOld } from '../src/shared/linked-browser.ts';
import { isLoopbackHost, isPublicAddress, networkList, ownNetworks } from '../src/browser/net-addresses.ts';
import { WebSocketServer } from 'ws';
import { LinkedLink } from '../desktop/linked-link.ts';
import { LinkedProxy, PROXY_USER } from '../desktop/linked-proxy.ts';
import { HOME_NETWORK, insideFrame, linkedRefusal, LOCAL_HTTPS, localRefusal, navigationRefusal, redirectRefusal, RequestOrigins, WEBSITE_TO_LOCAL, type FrameLike, type TwoComputers } from '../desktop/linked-rules.ts';
import { linkedPartition, projectPartition } from '../desktop/partition.ts';
import { boxCovered, browserBridge, frameBox } from '../web/src/desktopBrowser.ts';
import { framedBridge, LinkedConnection } from '../web/src/linkedBrowser.ts';
import { listenOk } from './free-port.ts';
import { HANG_MS, WAIT_MS } from './limits.ts';

const TWO: TwoComputers = {
  here: { port: 4317, lanNames: ['192.168.1.20', 'my-mac.local'], publicName: 'mac.example.test' },
  there: { port: 4400, lanNames: [], publicName: 'pc.example.test' },
  near: [networkList(['192.168.1.20/24', '2a01:db9:1:2::5/64']), networkList(['10.1.0.4/16', '2a02:aaaa::9/64'])],
};

// --- Addresses ----------------------------------------------------------------------------------------

test('only public addresses count as websites, whatever form a private one is written in', () => {
  for (const ip of ['1.1.1.1', '93.184.216.34', '172.32.0.1', '2606:4700::1111', '::ffff:1.1.1.1', '64:ff9b::101:101']) assert.equal(isPublicAddress(ip), true, ip);
  for (const ip of [
    '127.0.0.1', '0.0.0.0', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.169.254', '100.64.0.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fe80::1', 'fe80::1%en0', 'fd00::1', 'fc00::1', 'ff02::1', '::ffff:192.168.0.1', '::ffff:c0a8:1', '::127.0.0.1', '64:ff9b::c0a8:1', '2002:c0a8:1::', '2001::1', '2001:db8::1', 'not an address', '',
  ]) assert.equal(isPublicAddress(ip), false, ip);
});

test('a public IPv6 address on either computer\'s own network is at home too', () => {
  assert.equal(isPublicAddress('2a01:db9:1:2::77'), true, 'public in itself');
  assert.equal(isPublicAddress('2a01:db9:1:2::77', TWO.near), false, 'on this computer\'s network');
  assert.equal(isPublicAddress('2a02:aaaa::77', TWO.near), false, 'on the other one\'s');
  assert.equal(isPublicAddress('2a01:db9:1:3::77', TWO.near), true, 'next door');
  const nic = (address: string, cidr: string, internal = false) => ({ address, cidr, internal, family: 'IPv4', netmask: '', mac: '' }) as never;
  assert.deepEqual(ownNetworks({ lo0: [nic('127.0.0.1', '127.0.0.1/8', true)], en0: [nic('192.168.1.2', '192.168.1.2/24'), nic('fe80::1', 'fe80::1/64')] }), ['192.168.1.2/24']);
  // The other computer's word is not trusted to be a list of networks.
  for (const bad of [null, 'x', ['10.0.0.0/99', 7, 'nonsense', '0.0.0.0/0']]) assert.equal(isPublicAddress('1.1.1.1', [networkList(bad)]), true, JSON.stringify(bad));
});

test('localhost is the names and addresses that mean this computer wherever they are used, and no lookalike', () => {
  for (const h of ['localhost', 'LOCALHOST', 'localhost.', 'app.localhost', '127.0.0.1', '127.8.9.1', '[::1]', '::1']) assert.equal(isLoopbackHost(h), true, h);
  for (const h of ['localhost.example.com', 'notlocalhost', '128.0.0.1', '127.example.com', '::2', '0.0.0.0']) assert.equal(isLoopbackHost(h), false, h);
});

test('the browser there opens websites and that computer\'s localhost; home networks, both Ledungs and https on localhost are refused', () => {
  for (const ok of ['about:blank', 'https://example.com/', 'http://example.com:8080/x', 'http://1.1.1.1/', 'http://localhost:3000/', 'ws://127.0.0.1:3000/live', 'http://[::1]:3000/', 'http://localhost:4317/']) {
    assert.equal(linkedRefusal(ok, TWO), null, ok);
  }
  for (const home of ['http://192.168.1.1/', 'http://10.1.2.3/', 'https://172.16.0.9/', 'http://[fd00::1]/', 'http://[::ffff:192.168.1.1]/', 'http://[2a02:aaaa::1]/', 'http://0.0.0.0/', 'http://3232235777/', 'http://0xc0a80101/']) {
    assert.equal(linkedRefusal(home, TWO), HOME_NETWORK, home);
  }
  for (const own of ['https://mac.example.test/', 'https://PC.example.test./api/state', 'wss://pc.example.test/ws', 'http://localhost:4400/', 'http://127.0.0.1:4400/api/state', 'http://[::1]:4400/', 'http://127.9.9.9:4400/', 'http://my-mac.local:4317/', 'http://192.168.1.20:4317/']) {
    assert.match(linkedRefusal(own, TWO) ?? '', /Ledung's own page/, own);
  }
  for (const s of ['https://localhost:3000/', 'wss://localhost:3000/']) assert.equal(linkedRefusal(s, TWO), LOCAL_HTTPS, s);
  for (const s of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'chrome://gpu', 'not an address']) assert.ok(linkedRefusal(s, TWO), s);
});

// --- Who may ask for localhost, in the app ------------------------------------------------------------

const frame = (origin: string, parent: FrameLike | null = null, url = `${origin}/`): FrameLike => ({ origin, url, parent });
const SITE = frame('https://example.com');
const LOCAL = frame('http://localhost:3000');
const ask = (f: FrameLike | null, resourceType = 'xhr', from: string | null = null, url = 'http://localhost:3000/api') => localRefusal({ url, resourceType, frame: f, from });

test('a website\'s page can\'t ask for localhost: not by itself, in a frame, around one, or by a redirect', () => {
  for (const type of ['xhr', 'image', 'script', 'webSocket', 'subFrame', 'other']) {
    assert.equal(ask(SITE, type), WEBSITE_TO_LOCAL, type);
    assert.equal(ask(LOCAL, type), null, `${type} from a localhost page`);
  }
  assert.equal(ask(SITE, 'webSocket', null, 'ws://127.0.0.1:3000/'), WEBSITE_TO_LOCAL);
  assert.equal(ask(frame('https://example.com', LOCAL)), WEBSITE_TO_LOCAL, 'a website framed by a localhost page');
  assert.equal(ask(frame('http://localhost:3000', SITE)), WEBSITE_TO_LOCAL, 'a localhost page framed by a website');
  assert.equal(ask(frame('http://127.0.0.1:5000', LOCAL)), null, 'localhost all the way up');
  assert.equal(ask(frame('null', LOCAL, 'data:text/html,x')), WEBSITE_TO_LOCAL, 'a frame with no origin of its own');
  // A frame just made shows nothing yet: the page around it is the one asking.
  assert.equal(ask(frame('null', LOCAL, ''), 'subFrame'), null);
  assert.equal(ask(frame('null', SITE, 'about:blank'), 'subFrame'), WEBSITE_TO_LOCAL);
  assert.equal(ask(null, 'mainFrame', 'https://example.com/go'), WEBSITE_TO_LOCAL, 'a redirect from a website');
  assert.equal(ask(null, 'mainFrame', 'http://localhost:3000/go'), null, 'a redirect from localhost');
  assert.equal(ask(SITE, 'xhr', null, 'https://other.example/'), null, 'another website is not this rule\'s');
});

test('a page\'s own navigation to localhost goes by who started it', () => {
  const to = 'http://localhost:3000/';
  assert.equal(navigationRefusal(to, SITE, [SITE]), WEBSITE_TO_LOCAL);
  assert.equal(navigationRefusal(to, LOCAL, [LOCAL]), null);
  assert.equal(navigationRefusal(to, frame('https://example.com', LOCAL), [LOCAL]), WEBSITE_TO_LOCAL, 'a framed website moving the page');
  assert.equal(navigationRefusal(to, null, [LOCAL, SITE]), WEBSITE_TO_LOCAL, 'not known who: any website on the page refuses it');
  assert.equal(navigationRefusal(to, null, []), WEBSITE_TO_LOCAL);
  assert.equal(navigationRefusal(to, null, [LOCAL]), null);
  assert.equal(navigationRefusal('https://example.com/', SITE, [SITE]), null);
});

test('where a redirect came from is known however many requests a page keeps open', () => {
  const o = new RequestOrigins();
  assert.equal(o.asked(1, 'https://example.com/go?x=1'), null, 'a new request');
  for (let id = 2; id < 20_000; id++) assert.equal(o.asked(id, 'https://example.com/never-answered'), null);
  const from = o.asked(1, 'http://localhost:3000/anything');
  assert.equal(from, 'https://example.com');
  assert.equal(ask(null, 'mainFrame', from), WEBSITE_TO_LOCAL);
  assert.equal(o.asked(1, 'http://localhost:3000/next'), 'http://localhost:3000', 'the last step counts');
  o.ended(1);
  assert.equal(o.asked(1, 'http://localhost:3000/'), null, 'over: forgotten');
});

test('a page being opened is not redirected from a website to localhost, by a second check of its own', () => {
  assert.equal(redirectRefusal('https://example.com/go', 'http://localhost:3000/'), WEBSITE_TO_LOCAL);
  assert.equal(redirectRefusal('', 'http://localhost:3000/'), WEBSITE_TO_LOCAL, 'not known from where');
  assert.equal(redirectRefusal('http://localhost:3000/a', 'http://127.0.0.1:3000/b'), null);
  assert.equal(redirectRefusal('http://localhost:3000/a', 'https://example.com/'), null);
});

test('a linked computer\'s view is moved into its frame and cut to it, never over this Ledung\'s own page', () => {
  const f = { x: 10, y: 50, width: 800, height: 600 };
  assert.deepEqual(insideFrame(f, { x: 500, y: 100, width: 200, height: 300 }), { x: 510, y: 150, width: 200, height: 300 });
  assert.deepEqual(insideFrame(f, { x: -100, y: -100, width: 2000, height: 2000 }), f);
  assert.equal(insideFrame(f, { x: 0, y: -400, width: 300, height: 300 }), null);
  assert.equal(insideFrame(f, { x: 900, y: 0, width: 100, height: 100 }), null);
});

test('sign-ins are kept per computer and project: claiming another Ledung\'s browser id gives none of its', () => {
  const id = 'a1'.repeat(16);
  const all = [projectPartition(id, 'shop'), linkedPartition('pc.example.test', id, 'shop'), linkedPartition('nas.example.test', id, 'shop'), linkedPartition('pc.example.test', id, 'blog'), linkedPartition('pc.example.test', 'b2'.repeat(16), 'shop')];
  assert.equal(new Set(all).size, all.length);
  assert.equal(linkedPartition('pc.example.test', id, 'shop'), all[1], 'the same one again keeps its sign-ins');
  for (const p of all) assert.match(p, /^persist:browser-[0-9a-f]{32}$/);
});

// --- The other computer's localhost, which checks for itself --------------------------------------------

/** A server on this computer's loopback that says what it was asked; a WebSocket upgrade gets an echo. */
async function localServer(t: TestContext) {
  const asked: { method: string; url: string; headers: http.IncomingHttpHeaders; body: Buffer }[] = [];
  const server = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (d: Buffer) => parts.push(d));
    req.on('end', () => {
      asked.push({ method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(parts) });
      res.setHeader('Set-Cookie', ['a=1', 'b=2']);
      if (req.url === '/big') return void res.end(Buffer.alloc(6_000_000, 'x'));
      if (req.url === '/to-home') return void res.writeHead(302, { Location: 'http://192.168.1.1/' }).end();
      if (req.url === '/events') return void res.writeHead(200, { 'Content-Type': 'text/event-stream' }).flushHeaders();
      res.end(`you asked ${req.url}`);
    });
  });
  server.on('upgrade', (_req, s) => {
    s.on('error', () => {});
    s.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    s.pipe(s);
  });
  const port = await listenOk(server);
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { port, asked };
}

const LIVE = () => null;

/** One stream served as the other Ledung serves it: raw text in, all that comes back until it ends. */
function raw(port: number, text: string, live: () => string | null = LIVE, host = 'localhost'): Promise<string> {
  const [app, there] = duplexPair();
  const target = readTarget({ project: 'shop', host, port }, 4400);
  assert.ok(typeof target === 'object', String(target));
  serveLocalhost(there, target, live);
  let out = '';
  app.on('data', (d: Buffer) => (out += d));
  app.write(text);
  return new Promise((resolve) => {
    const done = () => resolve(out);
    app.on('close', done);
    app.on('end', done);
  });
}

const get = (port: number, headers: string[] = [], first = 'GET / HTTP/1.1') => `${first}\r\nHost: localhost:${port}\r\n${headers.map((h) => `${h}\r\n`).join('')}Connection: close\r\n\r\n`;

test('only a loopback name and a port that is not Ledung\'s own can be asked of the other computer', () => {
  const target = (o: object) => readTarget({ project: 'shop', host: 'localhost', port: 3000, ...o }, 4400);
  assert.deepEqual(target({}), { project: 'shop', host: 'localhost', port: 3000 });
  assert.equal(typeof target({ host: '[::1]' }), 'object');
  for (const host of ['192.168.1.1', 'example.com', '0.0.0.0', 'localhost.example.com', '', 7]) assert.equal(typeof target({ host }), 'string', String(host));
  for (const host of ['localhost', '127.0.0.1', '127.4.4.4', '::1', 'x.localhost']) assert.match(String(target({ host, port: 4400 })), /Ledung's own page/, host);
  for (const port of [0, -1, 65536, 1.5, '3000', null]) assert.equal(typeof target({ port }), 'string', String(port));
  for (const junk of [null, 'x', [], {}]) assert.equal(typeof readTarget(junk, 4400), 'string');
});

test('the other computer lets its own pages and a typed address through, and refuses what a website started', { timeout: HANG_MS }, async (t) => {
  const { port, asked } = await localServer(t);
  const through: [string, string[]][] = [
    ['typed', ['Sec-Fetch-Site: none']],
    ['its own page', ['Sec-Fetch-Site: same-origin', `Origin: http://localhost:${port}`]],
    ['a page on another local port', ['Sec-Fetch-Site: same-site', 'Origin: http://localhost:5173']],
    ['a page on 127.0.0.1', ['Sec-Fetch-Site: cross-site', 'Origin: http://127.0.0.1:5173']],
    ['a picture on that page', ['Sec-Fetch-Site: cross-site', 'Referer: http://127.0.0.1:5173/']],
  ];
  for (const [what, headers] of through) assert.match(await raw(port, get(port, headers)), /^HTTP\/1\.1 200 [^]*you asked \//, what);
  assert.equal(asked.length, through.length);

  const refused: [string, string][] = [
    ['a website\'s fetch', get(port, ['Sec-Fetch-Site: cross-site', 'Origin: https://example.com'])],
    ['a fetch with no mark', get(port, ['Origin: https://example.com'])],
    ['a lookalike', get(port, ['Origin: http://localhost.example.com'])],
    ['a page with no origin', get(port, ['Origin: null'])],
    ['a picture or a link', get(port, ['Sec-Fetch-Site: cross-site'])],
    ['a picture from a website', get(port, ['Sec-Fetch-Site: cross-site', 'Referer: https://example.com/'])],
    ['another host', `GET / HTTP/1.1\r\nHost: evil.example:${port}\r\nConnection: close\r\n\r\n`],
    ['another port', `GET / HTTP/1.1\r\nHost: localhost:${port + 1}\r\nConnection: close\r\n\r\n`],
    ['two hosts', `GET / HTTP/1.1\r\nHost: localhost:${port}\r\nHost: localhost:4400\r\nConnection: close\r\n\r\n`],
    ['a whole address', get(port, [], 'GET http://192.168.1.1/ HTTP/1.1')],
    ['a website\'s WebSocket', `GET /live HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nOrigin: https://example.com\r\n\r\n`],
  ];
  for (const [what, text] of refused) assert.match(await raw(port, text), /^HTTP\/1\.1 40[03] /, what);
  assert.match(await raw(port, get(port), () => 'This tab is logged off.'), /^HTTP\/1\.1 403 [^]*logged off/, 'no longer allowed');
  assert.doesNotMatch(await raw(port, 'not http at all\r\n\r\n'), /200/);
  assert.doesNotMatch(await raw(port, get(port, [], 'CONNECT 192.168.1.1:80 HTTP/1.1')), /200/);
  assert.equal(asked.length, through.length, 'none of them reached the local server');
});

test('nothing listening there says so', { timeout: HANG_MS }, async (t) => {
  const { port } = await localServer(t);
  const empty = http.createServer();
  const free = await listenOk(empty);
  await new Promise((r) => empty.close(r));
  assert.notEqual(free, port);
  assert.match(await raw(free, get(free)), /^HTTP\/1\.1 502 [^]*Nothing answers on localhost/);
});

// --- The app's proxy ------------------------------------------------------------------------------------

/** The app's proxy with a made-up lookup; websites are answered by a server here, whatever address was dialled. */
async function proxied(t: TestContext, names: Record<string, string[]> = {}) {
  const site = await localServer(t);
  const local = await localServer(t);
  const dialled: string[] = [];
  const looked: string[] = [];
  const state = { connected: true };
  const proxy = new LinkedProxy({
    two: () => TWO,
    openLocal: (host, port) => {
      if (!state.connected) return null;
      const [ours, theirs] = duplexPair();
      Object.assign(ours, { setTimeout: () => ours, setNoDelay: () => ours, setKeepAlive: () => ours, ref: () => ours, unref: () => ours });
      const target = readTarget({ project: 'shop', host, port }, 4400);
      assert.ok(typeof target === 'object', String(target));
      serveLocalhost(theirs, target, LIVE);
      return ours;
    },
    lookup: async (host) => {
      looked.push(host);
      const found = names[host];
      if (!found) throw new Error('not found');
      return found;
    },
    connect: (address) => {
      dialled.push(address);
      return net.connect(site.port, '127.0.0.1');
    },
  });
  await proxy.start();
  t.after(() => proxy.close());
  const auth = { 'Proxy-Authorization': `Basic ${Buffer.from(`${PROXY_USER}:${proxy.password}`).toString('base64')}` };
  const ask = (url: string, opts: { headers?: Record<string, string>; method?: string; body?: Buffer; noAuth?: boolean } = {}) => new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxy.port, agent: false, method: opts.method ?? 'GET', path: url, headers: { Host: URL.canParse(url) ? new URL(url).host : 'x', ...(opts.noAuth ? {} : auth), ...opts.headers } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (d: Buffer) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode!, body: Buffer.concat(parts).toString(), headers: res.headers }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(opts.body);
  });
  const tunnel = (to: string, headers: Record<string, string> = auth) => new Promise<{ status: number; socket: net.Socket }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxy.port, agent: false, method: 'CONNECT', path: to, headers });
    req.on('connect', (res, socket) => resolve({ status: res.statusCode!, socket }));
    req.on('response', (res) => { res.resume(); resolve({ status: res.statusCode!, socket: res.socket }); });
    req.on('error', reject);
    req.end();
  });
  return { auth, proxy, site, local, dialled, looked, state, ask, tunnel };
}

test('the proxy takes only requests with its password, and a page that calls its port gets nothing', { timeout: HANG_MS }, async (t) => {
  const p = await proxied(t, { 'example.com': ['93.184.216.34'] });
  assert.equal((await p.ask('http://example.com/', { noAuth: true })).status, 407);
  assert.equal((await p.ask('http://example.com/', { noAuth: true, headers: { 'Proxy-Authorization': `Basic ${Buffer.from('ledung:wrong').toString('base64')}` } })).status, 407);
  assert.equal((await p.tunnel('example.com:443', {})).status, 407);
  assert.equal((await p.ask('/', { noAuth: true })).status, 400);
  assert.deepEqual([p.looked, p.dialled], [[], []], 'nothing was looked up or reached');
  assert.equal((await p.ask('http://example.com/hi')).body, 'you asked /hi', 'with it: the website');
  assert.equal(p.site.asked.at(-1)!.headers['proxy-authorization'], undefined, 'the password goes no further');
  assert.equal((net.isIP((p.proxy as unknown as { server: http.Server }).server.address() ? '127.0.0.1' : '')), 4);
  assert.equal(((p.proxy as unknown as { server: http.Server }).server.address() as net.AddressInfo).address, '127.0.0.1', 'on this computer only');
});

test('a name that leads to a home network is refused, also when only one of its addresses does, and the checked address is the one dialled', { timeout: HANG_MS }, async (t) => {
  const p = await proxied(t, { 'ok.example': ['93.184.216.34', '2606:4700::1111'], 'home.example': ['192.168.1.1'], 'both.example': ['93.184.216.34', '10.1.0.9'], 'self.example': ['127.0.0.1'], 'v6.example': ['2a01:db9:1:2::1'], 'mapped.example': ['::ffff:192.168.1.1'], 'none.example': [] });
  for (const host of ['home.example', 'both.example', 'self.example', 'v6.example', 'mapped.example', 'none.example']) {
    const r = await p.ask(`http://${host}/`);
    assert.equal(r.status, 403, host);
    assert.match(r.body, /home network/, host);
    assert.equal((await p.tunnel(`${host}:443`)).status, 403, `https to ${host}`);
    assert.equal(p.proxy.refusal(`https://${host}/x`), HOME_NETWORK, 'an https page\'s words');
    assert.equal(p.proxy.refusal(`https://${host}/x`), null, 'said once');
  }
  for (const address of ['192.168.1.1', '10.1.0.9', '[fd00::1]']) assert.equal((await p.ask(`http://${address}/`)).status, 403, address);
  assert.deepEqual(p.dialled, [], 'none was reached');
  assert.equal((await p.ask('http://ok.example/')).status, 200);
  assert.deepEqual(p.dialled, ['93.184.216.34']);
  assert.equal(p.looked.filter((h) => h === 'ok.example').length, 1, 'looked up once: no second answer can change it');
  const unknown = await p.ask('http://nowhere.example/');
  assert.equal(unknown.status, 502);
});

test('neither Ledung is reached through the proxy, by any name or route; https to localhost isn\'t carried', { timeout: HANG_MS }, async (t) => {
  const p = await proxied(t, { 'mac.example.test': ['93.184.216.34'], 'pc.example.test': ['93.184.216.34'] });
  for (const url of ['http://mac.example.test/', 'http://pc.example.test/api/state', 'http://localhost:4400/', 'http://127.0.0.1:4400/api/state', 'http://[::1]:4400/']) assert.equal((await p.ask(url)).status, 403, url);
  for (const to of ['mac.example.test:443', 'pc.example.test:443', 'localhost:4400', '127.0.0.1:4400']) assert.equal((await p.tunnel(to)).status, 403, to);
  assert.deepEqual([p.looked, p.dialled], [[], []]);
});

test('localhost goes to the other computer whole, both ways, WebSockets too, and says when that computer is gone', { timeout: HANG_MS }, async (t) => {
  const p = await proxied(t);
  const base = `http://localhost:${p.local.port}`;
  const page = await p.ask(`${base}/page?x=1`);
  assert.deepEqual([page.status, page.body, page.headers['set-cookie']], [200, 'you asked /page?x=1', ['a=1', 'b=2']]);
  assert.deepEqual([p.site.asked.length, p.dialled.length, p.looked.length], [0, 0, 0], 'never this computer\'s own, never looked up');
  assert.equal((await p.ask(`${base}/big`)).body.length, 6_000_000);
  const body = Buffer.alloc(3_000_000, 'y');
  await p.ask(`${base}/up`, { method: 'POST', body, headers: { Origin: base, 'Content-Length': String(body.length) } });
  assert.ok(p.local.asked.at(-1)!.body.equals(body));
  await p.ask(`${base}/chunks`, { method: 'POST', body, headers: { Origin: base, 'Transfer-Encoding': 'chunked' } });
  assert.ok(p.local.asked.at(-1)!.body.equals(body), 'a body with no length said');
  assert.equal((await p.ask(`${base}/to-home`)).headers.location, 'http://192.168.1.1/', 'a redirect is the browser\'s to follow, through here again');

  // An event stream that has said nothing yet: the page hears that it is open.
  const events = http.request({ host: '127.0.0.1', port: p.proxy.port, agent: false, path: `${base}/events`, headers: { Host: `localhost:${p.local.port}`, ...p.auth } });
  events.on('error', () => {});
  events.end();
  const [open] = await once(events, 'response', { signal: AbortSignal.timeout(WAIT_MS) }) as [http.IncomingMessage];
  assert.equal(open.headers['content-type'], 'text/event-stream');
  events.destroy();

  const site = await p.ask(`${base}/`, { headers: { Origin: 'https://example.com', 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(site.status, 403, 'the far side\'s own check');
  assert.match(p.proxy.refusal(`${base}/`) ?? '', /website can't reach/);

  const upgrade = (origin: string) => `GET /live HTTP/1.1\r\nHost: localhost:${p.local.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nOrigin: ${origin}\r\n\r\n`;
  const ws = await p.tunnel(`localhost:${p.local.port}`);
  assert.equal(ws.status, 200);
  const heard = new Promise<string>((resolve) => {
    let text = '';
    ws.socket.on('data', (d: Buffer) => {
      text += d;
      if (text.endsWith('\r\n\r\n')) ws.socket.write('hello back');
      if (text.includes('hello back')) resolve(text);
    });
  });
  ws.socket.write(upgrade(base));
  assert.match(await heard, /^HTTP\/1\.1 101 /);
  ws.socket.destroy();
  const bad = await p.tunnel(`localhost:${p.local.port}`);
  const no = new Promise<string>((resolve) => bad.socket.once('data', (d: Buffer) => resolve(String(d))));
  bad.socket.write(upgrade('https://example.com'));
  assert.match(await no, /^HTTP\/1\.1 403 /, 'a website\'s WebSocket');
  bad.socket.destroy();

  p.state.connected = false;
  const gone = await p.ask(`${base}/`);
  assert.equal(gone.status, 403);
  assert.match(gone.body, /not connected/);
});

test('whatever the other computer sends as a message, the app goes on', { timeout: HANG_MS }, async (t) => {
  const server = http.createServer();
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws) => ws.once('message', () => {
    for (const m of ['null', '7', '"x"', '[]', 'not json', '{"type":"own","ledung":5}', '{"type":"may"}']) ws.send(m);
    ws.send(JSON.stringify({ type: 'own', own: { port: 1, lanNames: [], publicName: null }, ledung: 'a1'.repeat(16), networks: [] }));
  }));
  const port = await listenOk(server);
  t.after(() => { for (const c of wss.clients) c.terminate(); server.close(); });
  let owns = 0;
  const link = new LinkedLink({ port, token: 't', to: 'pc', ticket: 'x', onOwn: () => owns++, onCommand: async (c) => ({ id: c.id, ok: false, error: '' }), onClose: () => {} });
  assert.equal(await link.ready, null);
  assert.equal(owns, 1);
  link.close();
});

// --- Which browser a session gets -----------------------------------------------------------------------

/** An app that answers every command with its own name. */
function fakeApp(name: string): AppSocket & EventEmitter {
  const ws = new EventEmitter() as EventEmitter & AppSocket;
  Object.assign(ws, {
    close: () => ws.emit('close'),
    send: (data: string) => {
      const m = JSON.parse(data) as { id?: number; op?: string };
      if (m.op) queueMicrotask(() => ws.emit('message', JSON.stringify({ id: m.id, ok: true, page: { url: name, title: '' }, text: name, png: name })));
    },
  });
  return ws;
}

test('a session gets the app on its own computer or a linked one: the only one there, else where the person last opened a session', async () => {
  const own = { port: 1, lanNames: [], publicName: null };
  const here = new DesktopBrowser(own, { ledung: 'a1'.repeat(16) });
  const there = new DesktopBrowser(own, { ledung: 'a1'.repeat(16) });
  let linked: DesktopBrowser | null = null;
  const framedPage = {};
  const chosen = new ChosenBrowser(here, { latest: () => linked, has: (b: DesktopBrowser) => b === linked, used: (p: object) => !!linked && p === framedPage } as unknown as LinkedBrowser);
  const s = { session: 's', project: 'p' };
  const opened = async () => (await chosen.open(s, 'https://example.com/')).url;

  assert.equal(chosen.available(), false);
  assert.equal(chosen.missing(), NO_BROWSER_ANYWHERE);
  // As the session gets it, from each of its tools.
  const tools = browserTools({ backend: chosen, session: 's', project: 'p', own: () => own, refused: () => null });
  const say = async (name: string) => {
    const r = await tools.find((x) => x.name === name)!.handler({ url: 'https://example.com/' } as never, {});
    return { error: r.isError, text: (r.content[0] as { text: string }).text };
  };
  for (const name of BROWSER_TOOLS) assert.deepEqual(await say(name), { error: true, text: NO_BROWSER_ANYWHERE }, name);
  assert.match(NO_BROWSER_ANYWHERE, /no linked computer's app has this computer's tab open and logged on\. .*person/s);

  const app = fakeApp('here');
  here.attach(app);
  assert.equal(await opened(), 'here');
  there.attach(fakeApp('there'));
  linked = there;
  assert.equal((await chosen.read(s)).url, 'here', 'a read stays where the session opened its page');
  chosen.opened(framedPage, false);
  assert.equal(await opened(), 'there', 'the person is in the linked computer\'s app');
  chosen.opened({}, true);
  assert.equal((await chosen.screenshot(s)).png, 'there', 'the page it opened is still there');
  assert.equal(await opened(), 'here', 'the person is at this computer again');
  chosen.opened({}, false);
  assert.equal(await opened(), 'here', 'a phone changes nothing');
  app.close();
  assert.equal(chosen.available(), true);
  assert.equal((await chosen.read(s)).url, 'there', 'its own app went: the linked one');
  linked = null;
  assert.equal(chosen.available(), false);
});

// --- The page, in the frame and around it ---------------------------------------------------------------

test('a framed page has the app\'s bridge, or says to update the app around it; in a plain browser there is no browser', () => {
  const bridge = { attach: async () => null };
  assert.equal(framedBridge({ ledungLinkedBrowser: bridge, navigator: { userAgent: 'Chrome/1 Electron/45' } }), bridge);
  assert.equal(framedBridge({ navigator: { userAgent: 'Mozilla/5.0 Chrome/140 Electron/45.4.1 Safari/537.36' } }), 'old');
  assert.equal(framedBridge({ navigator: { userAgent: 'Mozilla/5.0 Chrome/140 Safari/537.36' } }), null);
  assert.equal(framedBridge(undefined), null);
  assert.equal(browserBridge({ ledungLinkedBrowser: bridge }), null, 'the own computer\'s bridge is another one');
  assert.match(APP_TOO_OLD, /update Ledung on the computer this app runs on/);
  assert.equal(otherTooOld('Tubal Cain'), 'To use the browser in this tab, update Ledung on Tubal Cain.');
});

test('the page connects its browser when logged on, never asks for the passkey by itself, and connects again when lost', async () => {
  let unlockedUntil: number | null = null;
  let why: string | null = null;
  let lost = () => {};
  const attached: string[] = [];
  let tickets = 0;
  const c = new LinkedConnection({
    bridge: { attach: async (t) => { attached.push(t); return why; }, onLost: (cb) => { lost = cb; return () => {}; } },
    device: async () => ({ remote: true, unlockedUntil }),
    ticket: async () => ({ ticket: `t${++tickets}` }),
  });
  await c.connect();
  assert.deepEqual([c.status.kind, tickets], ['locked', 0], 'logged off: no ticket asked, so no passkey prompt');
  await c.connect(true);
  assert.deepEqual([c.status.kind, attached], ['connected', ['t1']], 'Log on pressed');
  unlockedUntil = 1;
  lost();
  assert.equal(c.status.kind, 'connecting');
  await c.connect();
  assert.equal(c.status.kind, 'connected');
  assert.ok(attached.length >= 2 && new Set(attached).size === attached.length, 'a new ticket each time');
  const before = attached.length;
  c.retry();
  await c.connect();
  assert.equal(attached.length, before + 1, 'the poll leaves a connected one alone');
  // Logged off while it was open: the app says it is lost, the page says to log on, and once logged on the poll connects.
  unlockedUntil = null;
  lost();
  await c.connect();
  assert.equal(c.status.kind, 'locked');
  c.retry();
  await c.connect();
  assert.equal(c.status.kind, 'locked', 'still logged off');
  unlockedUntil = 1;
  c.retry();
  await c.connect();
  assert.equal(c.status.kind, 'connected', 'logged on again');
  why = 'The computers are no longer linked.';
  await c.connect();
  assert.deepEqual(c.status, { kind: 'problem', why });
});

test('the page around a linked computer\'s frame gives its box inside the border, and none while hidden or covered', () => {
  const el = { getBoundingClientRect: () => ({ left: 0, top: 40 }), clientLeft: 3, clientTop: 1, clientWidth: 800, clientHeight: 600 };
  assert.deepEqual(frameBox(el, () => el), { x: 3, y: 41, width: 800, height: 600 });
  assert.equal(frameBox(el, (x) => (x > 400 ? 'menu' : el)), null);
  assert.equal(frameBox({ ...el, clientWidth: 0, clientHeight: 0 }, () => el), null);
  assert.equal(boxCovered({ x: 0, y: 0, width: 10, height: 10 }, () => el, (t) => t === el), false);
});

test('the preload gives a linked computer\'s frame its own browser and nothing else of the app\'s; other frames get nothing', () => {
  const source = fs.readFileSync(path.join(appDir(), 'desktop', 'preload.cjs'), 'utf8');
  const load = (isMainFrame: boolean, protocol: string) => {
    const exposed: Record<string, Record<string, (...a: unknown[]) => unknown>> = {};
    const invoked: unknown[][] = [];
    const ipcRenderer = { send: () => {}, on: () => {}, removeListener: () => {}, invoke: (...a: unknown[]) => { invoked.push(a); return Promise.resolve(null); } };
    vm.runInNewContext(source, { require: () => ({ contextBridge: { exposeInMainWorld: (name: string, api: never) => { exposed[name] = api; } }, ipcRenderer }), process: { argv: [], isMainFrame }, location: { protocol } });
    return { exposed, invoked };
  };
  const framed = load(false, 'https:');
  assert.deepEqual(Object.keys(framed.exposed), ['ledungLinkedBrowser']);
  void framed.exposed.ledungLinkedBrowser!.go!('s1', 'claimed project', 'open', 'http://localhost:3000/');
  assert.deepEqual(framed.invoked, [['ledung-linked-browser', 'fresh'], ['ledung-linked-browser', 'go', 's1', 'open', 'http://localhost:3000/']], 'the project it names is not passed on');
  assert.deepEqual(Object.keys(load(false, 'http:').exposed), []);
  assert.deepEqual(Object.keys(load(true, 'http:').exposed), ['ledungDesktop']);
});
