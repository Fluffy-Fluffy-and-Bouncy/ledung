// The relay answers a request path that does not parse with 400, and a throw inside its request or upgrade
// handler costs only that connection, never the relay (Fluffy-Fluffy-and-Bouncy/Project-Ledung#499).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { hashSecret, parseRelayConfig, Relay } from '../relay/relay.ts';
import { freePort } from './free-port.ts';
import { HANG_MS } from './limits.ts';

const T = { timeout: HANG_MS };
const ADMIN_KEY = 'an admin key for the relay bad path test 0123456789';
const cleanup: (() => unknown)[] = [];
after(async () => {
  for (const fn of cleanup.reverse()) await fn();
});

/** A running relay on loopback; `log` gets every line it logs (and may throw, to stand in for a failure inside a handler). */
async function startRelay(log: (line: string) => void) {
  const config = parseRelayConfig({
    port: await freePort(),
    bind: '127.0.0.1',
    adminKeySha256: hashSecret(ADMIN_KEY),
    agents: [{ name: 'pc', owner: 'someone', host: 'pc.relay.test', secretSha256: hashSecret('correct horse battery staple 0123456789') }],
  });
  const relay = new Relay(config, log);
  const port = await relay.listen();
  cleanup.push(() => relay.close());
  return port;
}

/** Sends raw bytes to the relay and gathers everything until it closes the connection. */
function send(port: number, bytes: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(bytes));
    const got: Buffer[] = [];
    socket.on('data', (c: Buffer) => got.push(c));
    socket.on('end', () => resolve(Buffer.concat(got).toString('latin1')));
    socket.on('error', reject);
  });
}

const plain = (target: string, extra = '') => `GET ${target} HTTP/1.1\r\nHost: relay.test\r\n${extra}\r\n`;
const upgrade = (target: string) => plain(target, 'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n');
/** Paths that are no URL on the relay's own name: WHATWG URL parsing gives no URL for each. */
const UNPARSABLE = ['//', '//a:b', '//['];

test('the relay answers a request path that does not parse with 400, for plain requests and upgrades, and goes on serving', T, async () => {
  // Premise: these really are paths a URL cannot be made of, so the test reaches the case it is about.
  for (const p of UNPARSABLE) assert.equal(URL.parse(p, 'http://relay'), null, `${p} does not parse`);
  const lines: string[] = [];
  const port = await startRelay((line) => lines.push(line));
  for (const p of UNPARSABLE) {
    assert.match(await send(port, plain(p)), /^HTTP\/1\.1 400 /, `a plain request for ${p}`);
    assert.match(await send(port, upgrade(p)), /^HTTP\/1\.1 400 /, `an upgrade for ${p}`);
  }
  // Still serving, and still telling paths apart: the health check, the offline page, and an upgrade to a path that isn't /agent.
  const health = await send(port, plain('/health'));
  assert.match(health, /^HTTP\/1\.1 200 /);
  assert.ok(health.endsWith('ok'));
  assert.match(await send(port, plain('/somewhere')), /^HTTP\/1\.1 503 /);
  assert.match(await send(port, upgrade('/somewhere')), /^HTTP\/1\.1 404 /);
  // Logged as a refusal for each kind, with the one EXERCISED line for the run (once per process: this test runs first).
  assert.ok(lines.some((l) => / request refused reason="path does not parse"/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => / upgrade refused reason="path does not parse"/.test(l)), lines.join('\n'));
  assert.equal(lines.filter((l) => l.includes('EXERCISED #499')).length, 1, lines.join('\n'));
});

test('a throw inside the relay\'s request or upgrade handler answers that connection with an error and the relay goes on serving', T, async () => {
  // The log is the handlers' one injected dependency: failing on the lines they write mid-answer stands in for any
  // unexpected throw there, in the request handler's synchronous part, its asynchronous admin part and the upgrade handler.
  const lines: string[] = [];
  const port = await startRelay((line) => {
    if (/ (request|upgrade|agent) refused | admin refused | api error /.test(line)) throw new Error('the log failed');
    lines.push(line);
  });
  // The upgrade handler throws before it answers: the agent gets a 500.
  assert.match(await send(port, upgrade('/agent')), /^HTTP\/1\.1 500 /);
  // The admin API throws, and throws again in its own error handling: the caller gets a 500.
  assert.match(await send(port, `POST /admin/invites HTTP/1.1\r\nHost: relay.test\r\nAuthorization: Bearer wrong\r\nContent-Length: 2\r\n\r\n{}`), /^HTTP\/1\.1 500 /);
  // The answer to a path that doesn't parse goes out before the log fails: it stays a 400.
  assert.match(await send(port, plain('//')), /^HTTP\/1\.1 400 /);
  assert.match(await send(port, upgrade('//')), /^HTTP\/1\.1 400 /);
  // Still serving after all of them.
  const health = await send(port, plain('/health'));
  assert.match(health, /^HTTP\/1\.1 200 /);
  assert.ok(health.endsWith('ok'));
  assert.ok(lines.some((l) => / upgrade error error="the log failed"/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => / request error error="the log failed"/.test(l)), lines.join('\n'));
});

test('the relay parses no request path with new URL, which throws (the check behind Fluffy-Fluffy-and-Bouncy/Project-Ledung#499)', T, () => {
  const throwing = /new URL\(\s*req(uest)?\b/;
  // The probe finds the shape it looks for.
  assert.match("const url = new URL(req.url ?? '/', 'http://relay');", throwing);
  const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'relay', 'relay.ts'), 'utf8');
  const found = source.split('\n').map((l, i) => `${i + 1}: ${l.trim()}`).filter((l) => throwing.test(l));
  assert.deepEqual(found, [], 'parse request paths with requestUrl (URL.parse), which gives null instead of throwing');
});
