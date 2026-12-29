// The session host: owns one agent process (Claude Code, or Codex's app-server) and keeps it running while Ledung restarts.
//
//   node host.ts <spec file>
//
// Started detached by Ledung, one per session. It numbers every line Claude Code writes and keeps it
// until Ledung confirms it is stored, so a reconnecting Ledung gets exactly what it missed, and it
// re-sends permission prompts that are still waiting (docs/steps/host-spike.md). Kept deliberately
// small: a running session keeps the host it started with, whatever Ledung release comes later.
//
// Lifetime: it ends when Claude Code exits, when Ledung sends #stop, or when no Ledung has been
// connected for spec.graceMs (Ledung crashed or was killed and didn't come back).
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { CANNOT_LISTEN, NONCE, proofMac, proofMatches, proofNonce, type HostSpec } from './protocol.ts';
import { stopSession } from './stop.ts';

interface Line {
  seq: number;
  at: number;
  text: string;
}

const specFile = process.argv[2];
if (!specFile) {
  console.error('Usage: node host.ts <spec file>');
  process.exit(2);
}
const spec: HostSpec = JSON.parse(fs.readFileSync(specFile, 'utf8'));
const log = (message: string) => {
  try {
    fs.appendFileSync(spec.logFile, `${new Date().toISOString()} ${message}\n`);
  } catch {
    // Logging must never stop the session.
  }
};

// The environment was given to the host when Ledung started it; Claude Code gets the same.
const child = spawn(spec.command, spec.args, { cwd: spec.cwd, env: process.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
log(`started Claude Code, pid ${child.pid}`);
// A write still under way when Claude Code exits fails ("write EOF" on Windows, EPIPE elsewhere): with no handler that
// ended the host before it reported the exit, so a refused resume's "No conversation found" was lost (#810). The exit
// that follows is reported as usual.
child.stdin.on('error', (e) => log(`Claude Code's input: ${e.message}`));

const lines: Line[] = [];
/**
 * Requests from the agent still waiting for an answer: Claude Code's control requests by request_id, Codex's JSON-RPC
 * requests by `rpc:` and their id (issue #579, spike change 1), so the two kinds can never take each other's key.
 */
const pending = new Map<string, Line>();
let seq = 0;
let client: net.Socket | null = null;
let exitLine: string | null = null;
let stderrTail: string[] = [];
let graceTimer: NodeJS.Timeout | null = null;
let stopping = false;

/** The parsed line if it is a control message of the given type; cheap for every other line. */
function controlMessage(text: string, type: string): any {
  if (!text.includes(`"${type}"`)) return null;
  try {
    const m = JSON.parse(text);
    return m?.type === type ? m : null;
  } catch {
    return null;
  }
}

/**
 * JSON-RPC (Codex's app-server, issue #579; docs/steps/codex-spike.md Q1): from the agent, a line with "method" and "id"
 * is a request waiting for Ledung; from Ledung, a line with "id" and "result" or "error" but no "method" answers one.
 * The key, or null for anything else: no Claude Code line has a top-level "id", and a line without the words is not
 * parsed at all, so Claude Code's lines cost a substring check.
 */
function jsonRpcKey(text: string, kind: 'request' | 'response'): string | null {
  if (!text.includes('"id"') || (kind === 'request' ? !text.includes('"method"') : !text.includes('"result"') && !text.includes('"error"'))) return null;
  try {
    const m = JSON.parse(text);
    if (m?.id === undefined || m.id === null || typeof m.id === 'object') return null;
    const isRequest = typeof m.method === 'string';
    if (kind === 'request' ? !isRequest : isRequest || !('result' in m || 'error' in m)) return null;
    return `rpc:${JSON.stringify(m.id)}`;
  } catch {
    return null;
  }
}

const send = (text: string) => {
  if (client && !client.destroyed) client.write(text + '\n');
};

readline.createInterface({ input: child.stdout }).on('line', (text) => {
  const line = { seq: ++seq, at: Date.now(), text };
  lines.push(line);
  const request = controlMessage(text, 'control_request');
  if (request?.request_id) pending.set(request.request_id, line);
  const rpc = jsonRpcKey(text, 'request');
  if (rpc) pending.set(rpc, line);
  send(`${line.seq}\t${line.at}\t${text}`);
});

readline.createInterface({ input: child.stderr }).on('line', (text) => {
  stderrTail = [...stderrTail, text].slice(-20);
  send(`#stderr ${text}`);
});

child.on('exit', (code) => {
  log(`Claude Code exited with code ${code}`);
  exitLine = `#exited ${JSON.stringify({ code, stderr: stderrTail.join('\n') })}`;
  if (client) {
    send(exitLine);
    client.end();
    finish();
  } else if (!stopping) {
    // Wait for a Ledung to collect the last lines, but not forever.
    armGrace();
  }
});

function finish(code = 0): void {
  try {
    // Only while it is still this host's: a session resumed at once has a new host whose record has the same name, and
    // it must not lose it to this one (Fluffy-Fluffy-and-Bouncy/Project-Ledung#502, where the old wait for this host's
    // fixed name no longer holds the new one back).
    if ((JSON.parse(fs.readFileSync(specFile!, 'utf8')) as HostSpec).pipe === spec.pipe) fs.rmSync(specFile!, { force: true });
  } catch {}
  // A socket in a folder of its own (Fluffy-Fluffy-and-Bouncy/Project-Ledung#502): the folder goes with it.
  if (spec.proof && process.platform !== 'win32') {
    try {
      fs.rmSync(spec.pipe, { force: true });
      fs.rmdirSync(path.dirname(spec.pipe));
    } catch {}
  }
  setTimeout(() => process.exit(code), 300);
}

async function stop(reason: string, code = 0): Promise<void> {
  if (stopping) return;
  stopping = true;
  log(`stopping: ${reason}`);
  const ended = await stopSession(child, spec.stop, log);
  if (ended.length) log(`ended what was still running: ${ended.join(', ')}`);
  if (exitLine) send(exitLine);
  client?.end();
  finish(code);
}

function armGrace(): void {
  if (graceTimer) clearTimeout(graceTimer);
  graceTimer = setTimeout(() => {
    if (client) return;
    if (exitLine) {
      log('no Ledung collected the exit; ending');
      finish();
    } else {
      void stop(`no Ledung connected for ${Math.round(spec.graceMs / 1000)} s`);
    }
  }, spec.graceMs);
}

function secretMatches(given: unknown): boolean {
  if (!spec.secret || typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(spec.secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const server = net.createServer((socket) => {
  // A connection counts only once it says #hello; a reachability check never displaces Ledung.
  let greeted = false;
  // Set once this connection asked for the proof: its #hello must then carry Ledung's proof, never the secret.
  let nonces: { ledung: string; host: string } | null = null;
  readline.createInterface({ input: socket }).on('line', (text) => {
    if (!greeted) {
      // Ledung asks the host to prove it holds the secret before it says anything that counts
      // (Fluffy-Fluffy-and-Bouncy/Project-Ledung#502). Once per connection.
      if (text.startsWith('#challenge ') && !nonces && spec.secret && NONCE.test(text.slice(11))) {
        nonces = { ledung: text.slice(11), host: proofNonce() };
        socket.write(`#proof ${JSON.stringify({ nonce: nonces.host, mac: proofMac(spec.secret, 'host', nonces.ledung, nonces.host) })}\n`);
        return;
      }
      if (!text.startsWith('#hello ')) return socket.destroy();
      let hello: { from?: unknown; secret?: unknown; proof?: unknown };
      try {
        hello = JSON.parse(text.slice(7)) ?? {};
      } catch {
        return socket.destroy();
      }
      // Only Ledung knows the secret; anything else that connects is refused before it can displace
      // Ledung or see a line (#104). A Ledung from before the proof sends the secret itself.
      const proven = nonces
        ? proofMatches(hello.proof, proofMac(spec.secret!, 'ledung', nonces.ledung, nonces.host))
        : secretMatches(hello.secret);
      if (!proven) {
        log('refused a connection without the session\'s secret');
        return socket.destroy();
      }
      greeted = true;
      if (client && client !== socket) {
        log('a new Ledung connected; dropping the old connection');
        const old = client;
        client = null;
        old.destroy();
      }
      const from = Number(hello.from) || 0;
      const resend = [...pending.values()].filter((l) => l.seq <= from);
      const replay = lines.filter((l) => l.seq > from);
      log(`Ledung connected from #${from}: replaying ${replay.length}, re-sending ${resend.length} waiting request(s)`);
      client = socket;
      if (graceTimer) clearTimeout(graceTimer);
      for (const l of [...resend, ...replay]) send(`${l.seq}\t${l.at}\t${l.text}`);
      if (exitLine) {
        send(exitLine);
        socket.end();
        finish();
      }
      return;
    }
    if (text.startsWith('#ack ')) {
      const upTo = Number(text.slice(5));
      while (lines.length && lines[0]!.seq <= upTo) lines.shift();
      return;
    }
    if (text === '#stop') {
      void stop('Ledung asked');
      return;
    }
    if (text.startsWith('#')) return;
    const response = controlMessage(text, 'control_response');
    if (response?.response?.request_id) pending.delete(response.response.request_id);
    const rpc = jsonRpcKey(text, 'response');
    if (rpc) pending.delete(rpc);
    if (!child.stdin.destroyed) child.stdin.write(text + '\n');
  });
  socket.on('close', () => {
    if (client !== socket) return;
    client = null;
    log('Ledung disconnected');
    if (!stopping) armGrace();
  });
  socket.on('error', () => {});
});

// A host that can't take its place stops with its own exit code, which Ledung reports on the session, rather than
// leave Ledung to connect to whatever answers there (Fluffy-Fluffy-and-Bouncy/Project-Ledung#502).
const cannotListen = (e: Error) => {
  log(`cannot listen on ${spec.pipe}: ${e.message}`);
  void stop('cannot listen', CANNOT_LISTEN);
};
server.on('error', cannotListen);
try {
  // A Unix socket left behind by a host that crashed would block listening.
  if (process.platform !== 'win32') fs.rmSync(spec.pipe, { force: true });
  server.listen(spec.pipe, () => log(`listening on ${spec.pipe}`));
} catch (e) {
  cannotListen(e as Error);
}
armGrace();
