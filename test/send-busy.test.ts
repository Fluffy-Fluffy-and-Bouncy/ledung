// A message sent while Ledung is too busy to answer (issue #922) arrives exactly once, or the page keeps the text and
// says the computer is slow. The page's own api.ts against a real server in another process, which is held for 10 s.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import WebSocket from 'ws';
import { api, connectionClosed, connectionHello, openConnection } from '../web/src/api.ts';
import { HANG_MS } from './limits.ts';

const TOKEN = 'b'.repeat(64);
const realFetch = globalThis.fetch;
const realWebSocket = globalThis.WebSocket;
let ledung: ChildProcess;
let origin: string;
const sockets: WebSocket[] = [];

before(async () => {
  ledung = fork(path.join(import.meta.dirname, 'busy-server.ts'), [TOKEN], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const [{ port }] = await once(ledung, 'message') as [{ port: number }];
  origin = `http://127.0.0.1:${port}`;
});

after(() => {
  globalThis.fetch = realFetch;
  globalThis.WebSocket = realWebSocket;
  sockets.forEach((s) => s.terminate());
  ledung.disconnect();
});

afterEach(() => connectionClosed());

/** The browser's part: the page's address, cookie and origin on what api.ts asks. */
const browserFetch: typeof fetch = (url, init) => realFetch(`${origin}${url}`, { ...init, headers: { ...init!.headers as Record<string, string>, Cookie: `ledung_auth=${TOKEN}`, Origin: origin } });

/** Opens the page's live connection as useLedung does; its hello brings the key. */
function connect(): void {
  globalThis.WebSocket = class extends WebSocket {
    constructor(url: string) {
      super(url, { headers: { Cookie: `ledung_auth=${TOKEN}`, Origin: origin } });
      sockets.push(this);
      this.on('error', () => {});
      this.on('message', (d) => { const e = JSON.parse(String(d)); if (e.type === 'hello') connectionHello(e.pageKey); });
    }
  } as unknown as typeof globalThis.WebSocket;
  openConnection(`${origin.replace('http', 'ws')}/ws`);
}

async function hold(ms: number): Promise<void> {
  ledung.send({ hold: ms });
  await once(ledung, 'message');
  await new Promise((r) => setTimeout(r, 100));
}

async function arrived(text: string): Promise<number> {
  ledung.send({ texts: true });
  const [{ texts }] = await once(ledung, 'message') as [{ texts: string[] }];
  return texts.filter((t) => t === text).length;
}

test('sent while Ledung is held for 10 s and the page has no live connection: it arrives, once', { timeout: HANG_MS }, async () => {
  globalThis.fetch = browserFetch;
  await hold(10_000);
  const from = Date.now();
  connect();
  await api.send('m', 'held');
  assert.ok(Date.now() - from > 8000, 'Ledung was held while it was sent');
  assert.equal(await arrived('held'), 1);
});

test('sent while Ledung is held and the connection gives up meanwhile: it goes again until Ledung answers, and arrives once', { timeout: HANG_MS }, async () => {
  connect();
  globalThis.fetch = browserFetch;
  await api.send('m', 'before');
  // As through the relay, which drops a computer that stays silent: each request is cut after 2 s without an answer.
  let cut = 0;
  globalThis.fetch = (url, init) => browserFetch(url, { ...init, signal: AbortSignal.timeout(2000) }).catch((e) => { cut++; throw e; });
  await hold(6000);
  await api.send('m', 'cut');
  assert.ok(cut > 0, 'a request was cut while Ledung was held');
  assert.equal(await arrived('cut'), 1);
});

test('the answer lost on the way: it goes again with the same id, and arrives once', { timeout: HANG_MS }, async () => {
  connect();
  let sends = 0;
  // Ledung took the first one; the page only sees its connection fail, as when the tunnel drops on a busy computer.
  globalThis.fetch = async (url, init) => {
    const res = await browserFetch(url, init);
    if (++sends === 1) throw new TypeError('Failed to fetch');
    return res;
  };
  await api.send('m', 'lost');
  assert.equal(sends, 2);
  assert.equal(await arrived('lost'), 1);
});

test('the same words sent twice on purpose arrive twice', { timeout: HANG_MS }, async () => {
  globalThis.fetch = browserFetch;
  connect();
  await api.send('m', 'again');
  await api.send('m', 'again');
  assert.equal(await arrived('again'), 2);
});

test('an id that is not one is refused, and nothing arrives', { timeout: HANG_MS }, async () => {
  let key = '';
  connect();
  sockets.at(-1)!.on('message', (d) => { key ||= JSON.parse(String(d)).pageKey ?? ''; });
  while (!key) await new Promise((r) => setTimeout(r, 20));
  const post = (sendId: unknown, text: string) => browserFetch('/api/sessions/m/messages' as string, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ledung-Page': key }, body: JSON.stringify({ text, sendId }),
  });
  assert.equal((await post('../x', 'bad id')).status, 400);
  assert.equal((await post('0'.repeat(32), 'good id')).status, 200);
  assert.deepEqual([await arrived('bad id'), await arrived('good id')], [0, 1]);
});
