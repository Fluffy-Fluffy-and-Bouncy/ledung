// The session host, with a small stand-in for Claude Code: replay after reconnecting, re-sending
// waiting requests, stopping, and stopping by itself when Ledung doesn't come back.
//
// Time limits are generous: starting a Node process on a CI machine can take several seconds
// (Windows scans each new script first). They only matter when something is actually broken.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { connectHost, HostConnection, hostSecret } from '../src/host/client.ts';
import { pipePath, type HostSpec } from '../src/host/protocol.ts';
import { removeTemp } from './temp.ts';
import { WAIT_MS } from './limits.ts';

// A stop takes longer still: the host lists every process (to record Claude Code's tree, step-1a spike
// finding 2) before it closes Claude Code's input, and on Windows that list is a PowerShell/WMI query
// that took up to 36 s with the machine busy, against under 1 s idle (#384).
const STOP_MS = 120000;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-host-test-'));
after(() => removeTemp(dir));

// Stand-in for Claude Code: answers commands on stdin with JSON lines on stdout.
const fake = path.join(dir, 'fake-claude.mjs');
fs.writeFileSync(fake, `
import readline from 'node:readline';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.cmd === 'echo') out({ type: 'assistant', text: m.text });
  if (m.cmd === 'later') setTimeout(() => out({ type: 'assistant', text: m.text }), 300);
  if (m.cmd === 'ask') out({ type: 'control_request', request_id: m.id, request: { subtype: 'can_use_tool' } });
  if (m.type === 'control_response') out({ type: 'result', answered: m.response.request_id });
  // Codex's app-server (issue #579): a JSON-RPC request to the client, and its notice once the client answered it.
  if (m.cmd === 'rpc') out({ method: 'item/commandExecution/requestApproval', id: m.id, params: { command: m.command } });
  if (m.method === undefined && m.id !== undefined && 'result' in m) out({ method: 'serverRequest/resolved', params: { requestId: m.id } });
}).on('close', () => process.exit(0));
`);

let counter = 0;
function startTestHost(graceMs = 60000, program = fake): { spec: HostSpec; file: string; exited: Promise<number | null> } {
  const sessionId = `test-${process.pid}-${++counter}`;
  const spec: HostSpec = {
    sessionId, pipe: pipePath(sessionId), graceMs, logFile: path.join(dir, `${sessionId}.log`),
    command: process.execPath, args: [program], stop: { kind: 'local' }, secret: `secret-${sessionId}`,
  };
  const file = path.join(dir, `${sessionId}.json`);
  fs.writeFileSync(file, JSON.stringify(spec));
  const host = spawn(process.execPath, [path.join(root, 'src', 'host', 'host.ts'), file], { stdio: 'ignore' });
  const exited = new Promise<number | null>((resolve) => host.on('exit', resolve));
  return { spec, file, exited };
}

interface Client {
  lines: string[];
  send(text: string): void;
  waitFor(pred: (line: string) => boolean, ms?: number): Promise<string>;
  close(): Promise<void>;
  /** Resolves when the connection ends, whoever ended it. */
  closed: Promise<void>;
}

/** hello: what #hello carries; by default the right secret, the way Ledung connects. */
async function connect(pipe: string, from: number, hello: Record<string, unknown> = { from, secret: secretOf(pipe) }): Promise<Client> {
  let socket: net.Socket | null = null;
  for (let i = 0; i < 200 && !socket; i++) {
    socket = await new Promise<net.Socket | null>((resolve) => {
      const s = net.connect(pipe);
      s.once('connect', () => resolve(s));
      s.once('error', () => resolve(null));
    });
    if (!socket) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(socket, 'host reachable');
  const lines: string[] = [];
  const waiters: Array<() => void> = [];
  readline.createInterface({ input: socket }).on('line', (l) => {
    lines.push(l);
    waiters.splice(0).forEach((w) => w());
  });
  const closed = new Promise<void>((r) => socket!.on('close', () => r()));
  socket.write(`#hello ${JSON.stringify(hello)}\n`);
  return {
    lines,
    send: (text) => socket!.write(text + '\n'),
    async waitFor(pred, ms = WAIT_MS) {
      const end = Date.now() + ms;
      for (;;) {
        const hit = lines.find(pred);
        if (hit) return hit;
        if (Date.now() > end) throw new Error(`timed out; got:\n${lines.join('\n')}`);
        await new Promise<void>((r) => {
          waiters.push(r);
          setTimeout(r, 100);
        });
      }
    },
    async close() {
      socket!.destroy();
      await closed;
    },
    closed,
  };
}

const secretOf = (pipe: string) => `secret-${/ledung-host-(.+?)(\.sock)?$/.exec(pipe)![1]}`;
const seqOf = (line: string) => Number(line.split('\t')[0]);
const jsonOf = (line: string) => JSON.parse(line.split('\t').slice(2).join('\t'));

test('replays what Claude wrote while Ledung was away, exactly once', async () => {
  const { spec, exited } = startTestHost();
  const a = await connect(spec.pipe, 0);
  a.send(JSON.stringify({ cmd: 'echo', text: 'one' }));
  const first = await a.waitFor((l) => l.includes('"one"'));
  a.send(JSON.stringify({ cmd: 'later', text: 'two' }));
  await a.close(); // Ledung restarts; "two" arrives while nobody is connected

  await new Promise((r) => setTimeout(r, 600));
  const b = await connect(spec.pipe, seqOf(first));
  const second = await b.waitFor((l) => l.includes('"two"'));
  assert.equal(seqOf(second), seqOf(first) + 1);
  assert.equal(b.lines.filter((l) => l.includes('"one"')).length, 0, 'already-seen lines are not replayed');

  b.send('#stop');
  await b.waitFor((l) => l.startsWith('#exited '), STOP_MS);
  assert.equal(await exited, 0);
});

test('re-sends a request that was still waiting, and forgets it once answered', async () => {
  const { spec, exited } = startTestHost();
  const a = await connect(spec.pipe, 0);
  a.send(JSON.stringify({ cmd: 'ask', id: 'r1' }));
  const request = await a.waitFor((l) => l.includes('control_request'));
  await a.close(); // restart while the request waits

  const b = await connect(spec.pipe, seqOf(request));
  const again = await b.waitFor((l) => l.includes('control_request'));
  assert.equal(jsonOf(again).request_id, 'r1');
  b.send(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'r1', response: {} } }));
  const result = await b.waitFor((l) => l.includes('"result"'));
  await b.close();

  const c = await connect(spec.pipe, seqOf(result));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(c.lines.filter((l) => l.includes('control_request')).length, 0, 'answered requests are not re-sent');
  c.send('#stop');
  await c.waitFor((l) => l.startsWith('#exited '), STOP_MS);
  assert.equal(await exited, 0);
});

test("re-sends a Codex approval (a JSON-RPC request) after a reattach, and forgets it once answered (#579)", async () => {
  const { spec, exited } = startTestHost();
  const a = await connect(spec.pipe, 0);
  a.send(JSON.stringify({ cmd: 'rpc', id: 0, command: 'touch made.txt' }));
  const request = await a.waitFor((l) => l.includes('requestApproval'));
  await a.close(); // Ledung restarts while the approval waits

  const b = await connect(spec.pipe, seqOf(request));
  const again = await b.waitFor((l) => l.includes('requestApproval'));
  assert.equal(seqOf(again), seqOf(request), 'the same line, re-sent');
  assert.deepEqual(jsonOf(again).params, { command: 'touch made.txt' });
  b.send(JSON.stringify({ jsonrpc: '2.0', id: 0, result: { decision: 'accept' } }));
  const resolved = await b.waitFor((l) => l.includes('serverRequest/resolved'));
  await b.close();

  const c = await connect(spec.pipe, seqOf(resolved));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(c.lines.filter((l) => l.includes('requestApproval')).length, 0, 'an answered approval is not re-sent');
  c.send('#stop');
  await c.waitFor((l) => l.startsWith('#exited '), STOP_MS);
  assert.equal(await exited, 0);
});

test("a JSON-RPC request and a Claude control request with the same id are kept apart (#579)", async () => {
  const { spec, exited } = startTestHost();
  const a = await connect(spec.pipe, 0);
  // Claude Code's request_id "0" and Codex's id 0: one answer must not clear the other.
  a.send(JSON.stringify({ cmd: 'ask', id: '0' }));
  a.send(JSON.stringify({ cmd: 'rpc', id: 0, command: 'ls' }));
  await a.waitFor((l) => l.includes('control_request'));
  const last = await a.waitFor((l) => l.includes('requestApproval'));
  a.send(JSON.stringify({ jsonrpc: '2.0', id: 0, result: { decision: 'cancel' } }));
  const resolved = await a.waitFor((l) => l.includes('serverRequest/resolved'));
  await a.close();

  const b = await connect(spec.pipe, seqOf(resolved));
  const again = await b.waitFor((l) => l.includes('control_request'));
  assert.equal(jsonOf(again).request_id, '0', "Claude's request still waits and is re-sent");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(b.lines.filter((l) => l.includes('requestApproval')).length, 0, "Codex's answered request is not");
  assert.ok(seqOf(last) > 0);
  b.send(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: '0', response: {} } }));
  const result = await b.waitFor((l) => l.includes('"answered"'));
  await b.close();

  const c = await connect(spec.pipe, seqOf(result));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(c.lines.filter((l) => l.includes('control_request') || l.includes('requestApproval')).length, 0, 'both answered: nothing re-sent');
  c.send('#stop');
  await c.waitFor((l) => l.startsWith('#exited '), STOP_MS);
  assert.equal(await exited, 0);
});

test('stop ends Claude Code and the host, and removes the host record', async () => {
  const { spec, file, exited } = startTestHost();
  const a = await connect(spec.pipe, 0);
  a.send('#stop');
  const exit = await a.waitFor((l) => l.startsWith('#exited '), STOP_MS);
  assert.equal(JSON.parse(exit.slice(8)).code, 0);
  assert.equal(await exited, 0);
  assert.equal(fs.existsSync(file), false);
});

// Claude Code refusing a resume (#810): it says why on stderr and exits, while Ledung is still writing to it.
const refusing = path.join(dir, 'refusing-claude.mjs');
fs.writeFileSync(refusing, `
// It goes once Ledung's first words reach it, so Ledung is connected and still writing.
process.stdin.once('data', () => process.stderr.write('No conversation found with session ID: 0b6f5a7e-1111-4222-8333-944455556666\\n', () => process.exit(1)));
`);

test("Claude Code that exits at once while Ledung writes to it: the host reports its exit and stderr, not a crash (#810)", async () => {
  const { spec, exited } = startTestHost(60000, refusing);
  const a = await connect(spec.pipe, 0);
  // What Ledung writes after a resume (the SDK's initialize, the person's message), into a Claude Code that is gone.
  // Large and until it has gone, so a write is still under way as it exits: Node reports that as an error on Claude Code's
  // input ("write EOF" in the try-out, EPIPE elsewhere), which had no handler and ended the host before it said why.
  const big = 'x'.repeat(200_000);
  for (let i = 0; i < 2000 && !a.lines.some((l) => l.startsWith('#exited ')); i++) {
    a.send(JSON.stringify({ cmd: 'echo', text: big }));
    await new Promise((r) => setTimeout(r, 1));
  }
  const exit = await a.waitFor((l) => l.startsWith('#exited '), STOP_MS);
  assert.equal(JSON.parse(exit.slice(8)).code, 1);
  assert.match(JSON.parse(exit.slice(8)).stderr, /No conversation found with session ID/);
  assert.equal(await exited, 0, 'the host ends by itself, not on an uncaught error');
});

test('stops the session by itself when no Ledung comes back within the grace time', async () => {
  const { spec, exited } = startTestHost(400);
  const a = await connect(spec.pipe, 0);
  a.send(JSON.stringify({ cmd: 'echo', text: 'hi' }));
  await a.waitFor((l) => l.includes('"hi"'));
  await a.close();
  const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r('still running'), STOP_MS))]);
  assert.equal(code, 0);
  assert.match(fs.readFileSync(spec.logFile, 'utf8'), /no Ledung connected/);
});

test('a reachability check does not displace the connected Ledung', async () => {
  const { spec, exited } = startTestHost();
  const a = await connect(spec.pipe, 0);
  await new Promise<void>((resolve) => {
    const probe = net.connect(spec.pipe, () => {
      probe.destroy();
      resolve();
    });
  });
  await new Promise((r) => setTimeout(r, 200));
  a.send(JSON.stringify({ cmd: 'echo', text: 'still here' }));
  await a.waitFor((l) => l.includes('"still here"'));
  a.send('#stop');
  await a.waitFor((l) => l.startsWith('#exited '), STOP_MS);
  assert.equal(await exited, 0);
});

// Issue #104: anything else on this machine can connect to the socket; only Ledung knows the secret.
for (const [name, hello] of [
  ['no secret', (from: number) => ({ from })],
  ['a wrong secret', (from: number) => ({ from, secret: 'not-the-secret' })],
] as const) {
  test(`a hello with ${name} is closed, gets nothing, and does not displace Ledung`, async () => {
    const { spec, exited } = startTestHost();
    const a = await connect(spec.pipe, 0);
    a.send(JSON.stringify({ cmd: 'ask', id: 'r1' }));
    await a.waitFor((l) => l.includes('control_request'));

    // From far ahead, so a host that let it in would re-send the waiting request.
    const outsider = await connect(spec.pipe, 0, hello(1_000_000));
    const closed = await Promise.race([outsider.closed.then(() => 'closed'), new Promise((r) => setTimeout(() => r('open'), WAIT_MS).unref())]);
    await outsider.close();
    assert.equal(closed, 'closed', 'the host closes the connection');
    assert.deepEqual(outsider.lines, [], 'no replay and no waiting request');
    assert.match(fs.readFileSync(spec.logFile, 'utf8'), /refused a connection without the session's secret/);

    // Ledung's own connection is untouched and still answers the waiting request.
    a.send(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'r1', response: {} } }));
    await a.waitFor((l) => l.includes('"result"'));
    a.send('#stop');
    await a.waitFor((l) => l.startsWith('#exited '), STOP_MS);
    assert.equal(await exited, 0);
  });
}

/** The promise's value, or a failure naming what did not happen within ms (so a regression fails, not hangs). */
function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not happen within ${ms / 1000} s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Waits until cond holds, checking every 50 ms; fails naming what did not happen, and stops checking then. */
async function until(cond: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`${what} did not happen within ${ms / 1000} s`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Stops a test host whatever state the test left it in; a host already gone is fine. */
function stopQuietly(pipe: string, secret: string | undefined): Promise<void> {
  return new Promise((resolve) => {
    const s = net.connect(pipe);
    s.on('connect', () => s.write(`#hello ${JSON.stringify({ from: 0, secret })}\n#stop\n`));
    s.on('data', () => {});
    s.on('close', () => resolve());
    s.on('error', () => resolve());
    setTimeout(() => {
      s.destroy();
      resolve();
    }, 5000).unref();
  });
}

test("Ledung's side ends cleanly when the host refuses it, also when it writes afterwards (#104)", async () => {
  const { spec, exited } = startTestHost();
  const errors: string[] = [];
  const conn = new HostConnection(spec.pipe, 0, { onLine: () => {}, onStderr: () => {} }, 'not-the-secret');
  conn.on('error', (e: Error) => errors.push(e.message));
  // What the Agent SDK does on attaching: it writes at once, and goes on writing into the closed socket.
  const writes = setInterval(() => conn.stdin.write(JSON.stringify({ cmd: 'echo', text: 'x' }) + '\n'), 20);
  try {
    const code = await within(new Promise<number | null>((resolve) => conn.on('exit', resolve)), WAIT_MS, 'the refused connection ending');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(typeof code, 'number', 'it reports the end like a process that exited');
    assert.deepEqual(errors, []);
  } finally {
    clearInterval(writes);
    await stopQuietly(spec.pipe, spec.secret);
  }
  assert.equal(await within(exited, STOP_MS, 'the host exiting'), 0);
});

// Writing into a socket the host has just closed fails with EPIPE; a Ledung from before #104 meeting a
// newer host crashed on it (the error reached a line reader nobody listened to).
test("a socket error on Ledung's side ends the connection like an exit, without crashing Ledung", async () => {
  const { spec, exited } = startTestHost();
  const conn = new HostConnection(spec.pipe, 0, { onLine: () => {}, onStderr: () => {} }, secretOf(spec.pipe));
  conn.on('error', () => {});
  try {
    for (let i = 0; i < 200 && !/Ledung connected/.test(fs.existsSync(spec.logFile) ? fs.readFileSync(spec.logFile, 'utf8') : ''); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const ended = new Promise<number | null>((resolve) => conn.on('exit', resolve));
    const socket = (conn as unknown as { socket: net.Socket }).socket;
    socket.destroy(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    assert.equal(typeof (await within(ended, WAIT_MS, 'the connection ending')), 'number');
  } finally {
    await stopQuietly(spec.pipe, spec.secret);
  }
  assert.equal(await within(exited, STOP_MS, 'the host exiting'), 0);
});

// The secret's real path (#104 test reviews): Ledung makes it when it starts a host, keeps it only in the
// host's record (this user only), reads it back from there, and connects with it, to a new host and again
// after a restart. connectHost is what a session calls, so a session that lost the secret fails here.
test('a host started by Ledung gets its secret only through its record, and Ledung connects with it, also after a restart', async () => {
  const dataDir = fs.mkdtempSync(path.join(dir, 'data-'));
  const own = process.env.LEDUNG_DATA_DIR;
  process.env.LEDUNG_DATA_DIR = dataDir;
  const sessionId = `test-${process.pid}-real`;
  const recordFile = path.join(dataDir, 'hosts', `${sessionId}.json`);
  let pipe: string | undefined;
  let secret: string | undefined;
  let conn: HostConnection | undefined;
  const lines: { seq: number; json: string }[] = [];
  const handlers = { onLine: (seq: number, _at: number, json: string) => lines.push({ seq, json }), onStderr: () => {} };
  const echo = async (c: HostConnection, text: string) => {
    c.stdin.write(JSON.stringify({ cmd: 'echo', text }) + '\n');
    await until(() => lines.some((l) => l.json.includes(text)), WAIT_MS, `"${text}" coming back through the connection`);
  };
  try {
    conn = connectHost(sessionId, { launch: { command: process.execPath, args: [fake], env: { ...process.env } as Record<string, string>, stop: { kind: 'local' } } }, handlers);
    conn.on('error', () => {});
    const record = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
    pipe = record.pipe as string;
    secret = hostSecret(sessionId);
    assert.match(secret ?? '', /^[0-9a-f]{64}$/, 'Ledung reads a secret back from the record');
    assert.equal(record.secret, secret);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(recordFile).mode & 0o777, 0o600, 'the record is for this user only');
      // What the host was started with: its command line and its environment (ps eww lists both).
      const started = execFileSync('ps', ['eww', '-o', 'command=', '-p', String(record.hostPid)], { encoding: 'utf8' });
      assert.ok(started.includes(recordFile), 'this is the host process');
      assert.ok(started.includes(`LEDUNG_DATA_DIR=${dataDir}`), 'ps shows its environment too, so the next check means something');
      assert.ok(!started.includes(secret!), 'the secret is in neither its arguments nor its environment');
    }
    await echo(conn, 'through a new host');

    // Restart Ledung: let go of the host, then attach to it again as a session does after a restart.
    conn.kill();
    conn = connectHost(sessionId, { attachTo: pipe, fromSeq: lines.at(-1)!.seq }, handlers);
    conn.on('error', () => {});
    await echo(conn, 'after the restart');

    conn.stop();
    // The host removes its record when it ends.
    await until(() => !fs.existsSync(recordFile), STOP_MS, 'the host ending');
  } finally {
    conn?.kill();
    if (pipe) await stopQuietly(pipe, secret);
    if (own === undefined) delete process.env.LEDUNG_DATA_DIR;
    else process.env.LEDUNG_DATA_DIR = own;
  }
});

// Fluffy-Fluffy-and-Bouncy/Project-Ledung#502: Ledung and its session host prove to each other that they hold the
// host's secret, over fresh nonces, before Ledung sends anything; the secret itself never goes over the pipe.

/**
 * The proof each side sends, worked out here rather than taken from the code under test: an HMAC-SHA256 under the
 * secret over a fixed label, the side, Ledung's nonce and the host's, one per line.
 */
const proofMac = (secret: string, side: 'host' | 'ledung', ledungNonce: string, hostNonce: string) =>
  crypto.createHmac('sha256', secret).update(`ledung-host-proof\n${side}\n${ledungNonce}\n${hostNonce}`).digest('hex');
/** The exit code a host that cannot listen ends with. */
const CANNOT_LISTEN = 3;

/**
 * A listener standing where a host would be: it records every line it gets, and answers a challenge with `answer`
 * (null: says nothing; '': hangs up).
 */
async function standIn(answer: (challenge: string) => string | null): Promise<{ pipe: string; got: string[]; close(): Promise<void> }> {
  const pipe = process.platform === 'win32'
    ? `\\\\.\\pipe\\ledung-standin-${process.pid}-${++counter}`
    : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-standin-')), 's.sock');
  const got: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    readline.createInterface({ input: socket }).on('line', (line) => {
      got.push(line);
      const reply = line.startsWith('#challenge ') ? answer(line.slice(11)) : null;
      if (reply === '') socket.destroy();
      else if (reply !== null) socket.write(reply + '\n');
    }).on('error', () => {});
  });
  await new Promise<void>((resolve) => server.listen(pipe, resolve));
  return {
    pipe, got,
    close: () => new Promise<void>((resolve) => {
      sockets.forEach((s) => s.destroy());
      server.close(() => resolve());
    }),
  };
}

const SECRET = 'a'.repeat(64);
const hostNonce = 'b'.repeat(64);
const SAID = JSON.stringify({ cmd: 'echo', text: 'what the person typed' });

/** Connects to `pipe` the way Ledung connects to a host whose record says it proves itself, and writes SAID at once. */
async function ledungAt(pipe: string): Promise<{ conn: HostConnection; lines: string[]; errors: string[]; ended: Promise<number | null> }> {
  const lines: string[] = [];
  const errors: string[] = [];
  const conn = new HostConnection(pipe, 0, { onLine: (_seq, _at, json) => lines.push(json), onStderr: () => {} }, SECRET, { proof: true });
  conn.on('error', (e: Error) => errors.push(e.message));
  const ended = new Promise<number | null>((resolve) => conn.on('exit', resolve));
  // What the Agent SDK does on attaching: it writes the first message at once.
  conn.stdin.write(SAID + '\n');
  return { conn, lines, errors, ended };
}

for (const [name, answer] of [
  ['answers with a wrong proof', () => `#proof ${JSON.stringify({ nonce: hostNonce, mac: 'f'.repeat(64) })}`],
  ['answers with a proof made for the other side', (c: string) => `#proof ${JSON.stringify({ nonce: hostNonce, mac: proofMac(SECRET, 'ledung', c, hostNonce) })}`],
  ['hangs up without answering', () => ''],
  ['skips the proof and writes as if it were the agent', () => `1\t${Date.now()}\t${JSON.stringify({ type: 'assistant', text: 'forged' })}`],
] as const) {
  test(`Ledung refuses a listener that ${name}, and sends it nothing but its challenge`, async () => {
    const fake = await standIn(answer);
    const ledung = await ledungAt(fake.pipe);
    try {
      assert.equal(typeof (await within(ledung.ended, WAIT_MS, 'the refused connection ending')), 'number');
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(fake.got.length, 1, `only the challenge: ${fake.got.join(' | ')}`);
      assert.match(fake.got[0]!, /^#challenge [0-9a-f]{64}$/);
      assert.ok(!fake.got.join('\n').includes(SECRET), 'never the secret');
      assert.deepEqual(ledung.lines, [], 'nothing it wrote is taken as the agent\'s');
      assert.match(ledung.conn.failure ?? '', /Something other than this session's host answered/);
      assert.deepEqual(ledung.errors, [ledung.conn.failure]);
    } finally {
      ledung.conn.kill();
      await fake.close();
    }
  });
}

// The same probe where the listener does hold the secret: it gets Ledung's proof and what the SDK wrote, so the
// refusals above are the proof's doing, not a probe that sees nothing.
test('a listener that proves it holds the secret gets Ledung\'s proof and what the SDK wrote, never the secret', async () => {
  const fake = await standIn((c) => `#proof ${JSON.stringify({ nonce: hostNonce, mac: proofMac(SECRET, 'host', c, hostNonce) })}`);
  const ledung = await ledungAt(fake.pipe);
  try {
    await until(() => fake.got.includes(SAID), WAIT_MS, 'what the SDK wrote arriving');
    const challenge = fake.got[0]!.slice(11);
    assert.deepEqual(JSON.parse(fake.got[1]!.slice(7)), { from: 0, proof: proofMac(SECRET, 'ledung', challenge, hostNonce) });
    assert.ok(fake.got[1]!.startsWith('#hello '));
    assert.ok(!fake.got.join('\n').includes(SECRET), 'never the secret');
    assert.equal(ledung.conn.failure, null);
  } finally {
    ledung.conn.kill();
    await fake.close();
  }
});

/** A raw connection that asks the host for its proof first, as Ledung does. */
async function challenge(pipe: string): Promise<{ socket: net.Socket; lines: string[]; mine: string; closed: Promise<void> }> {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const tryOnce = (left: number) => {
      const s = net.connect(pipe);
      s.once('connect', () => resolve(s));
      s.once('error', (e) => (left ? setTimeout(() => tryOnce(left - 1), 100) : reject(e)));
    };
    tryOnce(200);
  });
  const lines: string[] = [];
  readline.createInterface({ input: socket }).on('line', (l) => lines.push(l)).on('error', () => {});
  socket.on('error', () => {});
  const closed = new Promise<void>((r) => socket.on('close', () => r()));
  const mine = 'c'.repeat(64);
  socket.write(`#challenge ${mine}\n`);
  await until(() => lines.length > 0, WAIT_MS, 'the host answering the challenge');
  return { socket, lines, mine, closed };
}

test('a host answers a challenge with a proof of its secret, and then lets in only a hello that proves it back', async () => {
  const { spec, exited } = startTestHost();
  const secret = spec.secret!;
  // Its proof checks out against the secret, for this challenge and the nonce it chose.
  const a = await challenge(spec.pipe);
  const answer = JSON.parse(a.lines[0]!.replace(/^#proof /, ''));
  assert.ok(a.lines[0]!.startsWith('#proof '));
  assert.match(answer.nonce, /^[0-9a-f]{64}$/);
  assert.equal(answer.mac, proofMac(secret, 'host', a.mine, answer.nonce));
  assert.ok(!a.lines[0]!.includes(secret), 'its answer is not the secret');

  // After a challenge, neither a wrong proof nor the secret itself is let in.
  for (const hello of [{ from: 1_000_000, proof: 'f'.repeat(64) }, { from: 1_000_000, secret }]) {
    const b = await challenge(spec.pipe);
    b.socket.write(`#hello ${JSON.stringify(hello)}\n`);
    const closed = await Promise.race([b.closed.then(() => 'closed'), new Promise((r) => setTimeout(() => r('open'), WAIT_MS).unref())]);
    b.socket.destroy();
    assert.equal(closed, 'closed', `refused: ${JSON.stringify(hello)}`);
    assert.equal(b.lines.length, 1, 'nothing after its proof');
  }

  // Ledung's proof is let in, and the session's lines come through.
  a.socket.write(`#hello ${JSON.stringify({ from: 0, proof: proofMac(secret, 'ledung', a.mine, answer.nonce) })}\n`);
  a.socket.write(JSON.stringify({ cmd: 'echo', text: 'proved' }) + '\n');
  await until(() => a.lines.some((l) => l.includes('"proved"')), WAIT_MS, 'the echo after the proof');
  a.socket.write('#stop\n');
  await until(() => a.lines.some((l) => l.startsWith('#exited ')), STOP_MS, 'the host stopping');
  assert.equal(await exited, 0);
});

test('a new host listens at a place made for its launch, not named after the session, and Ledung proves itself there', async () => {
  const dataDir = fs.mkdtempSync(path.join(dir, 'data-'));
  const own = process.env.LEDUNG_DATA_DIR;
  process.env.LEDUNG_DATA_DIR = dataDir;
  const sessionId = `test-${process.pid}-place`;
  const recordFile = path.join(dataDir, 'hosts', `${sessionId}.json`);
  const pipes: string[] = [];
  let conn: HostConnection | undefined;
  const lines: string[] = [];
  try {
    // Twice for the same session, as a stop and a resume do.
    for (const round of [1, 2]) {
      conn = connectHost(sessionId, { launch: { command: process.execPath, args: [fake], env: { ...process.env } as Record<string, string>, stop: { kind: 'local' } } }, { onLine: (_s, _a, json) => lines.push(json), onStderr: () => {} });
      conn.on('error', () => {});
      const record = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
      assert.equal(record.proof, true, 'the record says the host proves itself');
      pipes.push(record.pipe);
      assert.ok(!record.pipe.includes(sessionId), `not named after the session: ${record.pipe}`);
      assert.notEqual(record.pipe, pipePath(sessionId));
      if (process.platform !== 'win32') {
        const folder = fs.statSync(path.dirname(record.pipe));
        assert.equal(folder.mode & 0o777, 0o700, 'its folder is for this user only');
        assert.equal(folder.uid, process.getuid!());
        assert.match(path.basename(path.dirname(record.pipe)), /^ledung-host-/, "named so the sessions' deny rules cover it");
      }
      conn.stdin.write(JSON.stringify({ cmd: 'echo', text: `round ${round}` }) + '\n');
      await until(() => lines.some((l) => l.includes(`round ${round}`)), WAIT_MS, `round ${round} coming back`);
      assert.match(fs.readFileSync(record.logFile, 'utf8'), /Ledung connected/);
      conn.stop();
      await until(() => !fs.existsSync(recordFile), STOP_MS, 'the host ending');
      if (process.platform !== 'win32') await until(() => !fs.existsSync(path.dirname(record.pipe)), WAIT_MS, 'its folder going with it');
    }
    assert.notEqual(pipes[0], pipes[1], 'a new place for each launch');
  } finally {
    conn?.kill();
    if (own === undefined) delete process.env.LEDUNG_DATA_DIR;
    else process.env.LEDUNG_DATA_DIR = own;
  }
});

test('a new host that cannot listen stops with its own code, and Ledung says so instead of trusting what answers there', async () => {
  const sessionId = `test-${process.pid}-nolisten`;
  // Something already answers where Ledung will connect, and never proves itself.
  const there = await standIn(() => null);
  // Where the host must listen: on Windows the name the stand-in holds, elsewhere in a folder that isn't there.
  const blocked = process.platform === 'win32' ? there.pipe : path.join(dir, 'no-such-folder', 'host.sock');
  const spec: HostSpec = {
    sessionId, pipe: blocked, graceMs: 60000, logFile: path.join(dir, `${sessionId}.log`),
    command: process.execPath, args: [fake], stop: { kind: 'local' }, secret: SECRET, proof: true,
  };
  const file = path.join(dir, `${sessionId}.json`);
  fs.writeFileSync(file, JSON.stringify(spec));
  const host = spawn(process.execPath, [path.join(root, 'src', 'host', 'host.ts'), file], { stdio: 'ignore' });
  const exited = new Promise<number | null>((resolve) => host.on('exit', resolve));
  const errors: string[] = [];
  const conn = new HostConnection(there.pipe, 0, { onLine: () => {}, onStderr: () => {} }, SECRET, { proof: true, host });
  conn.on('error', (e: Error) => errors.push(e.message));
  conn.stdin.write(SAID + '\n');
  try {
    const ended = within(new Promise<number | null>((resolve) => conn.on('exit', resolve)), STOP_MS, 'the connection ending');
    assert.equal(await within(exited, STOP_MS, 'the host exiting'), CANNOT_LISTEN);
    assert.equal(typeof (await ended), 'number');
    assert.match(conn.failure ?? '', /could not listen for Ledung, so the session did not start/);
    assert.deepEqual(errors, [conn.failure]);
    assert.match(fs.readFileSync(spec.logFile, 'utf8'), /cannot listen on/);
    // What answered got Ledung's challenge and nothing else.
    assert.ok(there.got.length >= 1 && there.got.every((l) => /^#challenge [0-9a-f]{64}$/.test(l)), there.got.join(' | '));
  } finally {
    conn.kill();
    await there.close();
  }
});
