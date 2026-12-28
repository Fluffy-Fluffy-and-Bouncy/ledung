// The desktop app's connection to its Ledung (desktop/browser-link.ts) and the linked computers it hands the app, whose
// pages may write to the clipboard in their tabs (issue #872): given, and taken away again. In a file of its own: the
// page stand-in of copy-button.test.ts replaces the global Event, which Node's WebSocket needs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { listenOk } from './free-port.ts';
import { HANG_MS } from './limits.ts';
import { until } from './linked-nodes.ts';

/** A stand-in for a Ledung's /desktop: who said hello, in order, and a way to send to the last of them. */
async function desktopServer(t: { after(fn: () => unknown): void }) {
  const server = http.createServer();
  const wss = new WebSocketServer({ server, path: '/desktop' });
  const hellos: { token: string; ws: WebSocket }[] = [];
  wss.on('connection', (ws) => ws.once('message', (d) => hellos.push({ token: JSON.parse(String(d)).token, ws })));
  const port = await listenOk(server);
  t.after(async () => {
    for (const c of wss.clients) c.terminate();
    wss.close();
    await new Promise<void>((r) => server.close(() => r()));
  });
  /** What the core says (src/browser/desktop.ts sendOwn): `linked` left out when no computer is. */
  const tell = (linked?: string[]) => hellos.at(-1)!.ws.send(JSON.stringify({ type: 'own', own: { port, lanNames: [], publicName: null }, ledung: 'ab'.repeat(16), ...(linked ? { linked } : {}) }));
  return { port, hellos, tell };
}

test("the app's connection gives the linked computers it is told, and takes them away: unlinked, or another Ledung", { timeout: HANG_MS }, async (t) => {
  // Loaded by address, not by name: its types lead to Electron's, which the root type check doesn't have.
  const { BrowserLink } = await import(pathToFileURL(path.join(import.meta.dirname, '..', 'desktop', 'browser-link.ts')).href) as { BrowserLink: new (browsers: unknown, onLinked: (o: string[]) => void) => { connect(port: number, token: string): void } };
  const given: string[][] = [];
  const one = await desktopServer(t);
  const other = await desktopServer(t);
  const link = new BrowserLink({ setOwn() {}, setLedung() {} }, (o) => given.push(o));
  // Its own close: no reconnecting after the test. Before the servers' ends, which would start one.
  t.after(() => (link as unknown as { close(): void }).close());
  const PC = ['https://pc.example.test'];
  const told = async (linked: string[] | undefined, what: string) => {
    const before = given.length;
    one.tell(linked);
    await until(() => given.length > before, what);
    return given.at(-1);
  };

  link.connect(one.port, 'a');
  await until(() => one.hellos.length === 1, 'the hello');
  assert.deepEqual(await told(PC, 'the linked list'), PC);
  assert.deepEqual(await told(undefined, 'the unlinking'), [], 'unlinked: none');
  assert.deepEqual(await told(PC, 'the list again'), PC);

  // The same Ledung drops the connection, as at a restart: nothing is taken away, and it is found again.
  const calls = given.length;
  one.hellos[0]!.ws.terminate();
  await until(() => one.hellos.length === 2, 'the app to connect again');
  link.connect(one.port, 'a');
  assert.equal(given.length, calls, 'a dropped connection to the same Ledung changes nothing');

  // Another token, then another port: none, at once, before that Ledung has said anything.
  link.connect(one.port, 'b');
  assert.deepEqual(given.slice(calls), [[]], 'another token: none');
  await until(() => one.hellos.length === 3, 'the hello with the other token');
  assert.equal(one.hellos[2]!.token, 'b');
  assert.deepEqual(await told(PC, 'its list'), PC);
  const switched = given.length;
  link.connect(other.port, 'b');
  assert.deepEqual(given.slice(switched), [[]], 'another port: none');
});
