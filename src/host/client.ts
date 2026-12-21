// Ledung's side of a session host: starting one, and a connection to it that the Agent SDK uses as
// if it were the Claude Code process itself (through `spawnClaudeCodeProcess`).
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import { hostEntry, userDataDir } from '../platform/paths.ts';
import { exercisedLine } from '../platform/exercised.ts';
import { CANNOT_LISTEN, GRACE_MS, hostPipe, NONCE, proofMac, proofMatches, proofNonce, type HostRecord, type HostSpec, type LaunchSpec } from './protocol.ts';

export function hostsDir(): string {
  const dir = path.join(userDataDir(), 'hosts');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const recordFile = (sessionId: string) => path.join(hostsDir(), `${sessionId}.json`);

/** Hosts Ledung started and that may still be running. */
export function listHostRecords(): HostRecord[] {
  return fs.readdirSync(hostsDir())
    .filter((f) => f.endsWith('.json'))
    .flatMap((f) => {
      try {
        return [JSON.parse(fs.readFileSync(path.join(hostsDir(), f), 'utf8')) as HostRecord];
      } catch {
        return [];
      }
    });
}

function readRecord(sessionId: string): HostSpec | undefined {
  try {
    return JSON.parse(fs.readFileSync(recordFile(sessionId), 'utf8')) as HostSpec;
  } catch {
    return undefined;
  }
}

/** The secret the session's host wants proved (#104); undefined when its record can't be read, and the host refuses the hello. */
export function hostSecret(sessionId: string): string | undefined {
  return readRecord(sessionId)?.secret;
}

/** The session's host's record: where it listens and whether it proves itself; undefined when there is none. */
export function hostRecordOf(sessionId: string): Pick<HostSpec, 'pipe' | 'proof'> | undefined {
  return readRecord(sessionId);
}

export function removeHostRecord(sessionId: string): void {
  fs.rmSync(recordFile(sessionId), { force: true });
}

/** Starts a host for the session, detached so it outlives a Ledung restart. Returns where it listens, and the host. */
export function startHost(sessionId: string, launch: LaunchSpec): { pipe: string; host: ChildProcess } {
  const { env, ...rest } = launch;
  const spec: HostSpec = {
    ...rest, sessionId, pipe: hostPipe(), graceMs: GRACE_MS, logFile: path.join(hostsDir(), `${sessionId}.log`),
    secret: crypto.randomBytes(32).toString('hex'), proof: true,
  };
  const file = recordFile(sessionId);
  const write = (record: HostSpec | HostRecord) => {
    const tmp = `${file}.${process.pid}.tmp`;
    // It holds the host's secret: readable by this user only.
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  write(spec);
  const host = spawn(process.execPath, [hostEntry(), file], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    // The host passes this on to Claude Code unchanged.
    env,
  });
  host.unref();
  write({ ...spec, hostPid: host.pid ?? -1, startedAt: Date.now() });
  return { pipe: spec.pipe, host };
}

/**
 * Ledung's connection to a session's host: a new host started with `launch`, or (after a restart) the one
 * still running on `attachTo`, from `fromSeq`. Either way it uses the secret from the host's record (#104):
 * the two prove they hold it, when the record says the host can (Fluffy-Fluffy-and-Bouncy/Project-Ledung#502).
 */
export function connectHost(
  sessionId: string,
  how: { launch: LaunchSpec } | { attachTo: string; fromSeq: number },
  handlers: ConnectionHandlers,
): HostConnection {
  const started = 'attachTo' in how ? null : startHost(sessionId, how.launch);
  const record = readRecord(sessionId);
  return new HostConnection(started?.pipe ?? (how as { attachTo: string }).attachTo, 'attachTo' in how ? how.fromSeq : 0, handlers, record?.secret, {
    proof: record?.proof === true,
    ...(started ? { host: started.host } : {}),
  });
}

/** True if a host answers on the pipe. */
export function hostReachable(pipe: string, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(pipe);
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    setTimeout(() => done(false), timeoutMs);
  });
}

export interface ConnectionHandlers {
  /** A numbered line from Claude Code. Return once it is stored; it is then acknowledged to the host. */
  onLine(seq: number, at: number, json: string): void;
  onStderr(text: string): void;
}

/** How long Ledung waits for a new host that never listened to stop, to say why it didn't start. */
const HOST_STOP_MS = 120000;

/** How long a host has to prove itself; a real one answers at once. */
export const PROOF_MS = 15000;

/** EXERCISED Fluffy-Fluffy-and-Bouncy/Project-Ledung#502, once per run. */
let exercised502 = false;

/**
 * A connection to a host, shaped like the process the Agent SDK expects. Closing it (the SDK's
 * kill) only disconnects: Claude Code keeps running in the host. Use stop() to end the session.
 */
export class HostConnection extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  killed = false;
  exitCode: number | null = null;
  /** Set when the host reported that Claude Code exited. */
  exitInfo: { code: number | null; stderr: string } | null = null;
  /** Why the connection failed, in words for the session's page; null while it hasn't. */
  failure: string | null = null;
  private socket: net.Socket | null = null;
  /** True once the host is known to be this session's: it proved itself, or it is a host from before the proof. */
  private trusted = false;
  /** Set while Ledung leaves something that did not prove itself, and finds out why. */
  private refusing = false;
  private proofTimer: NodeJS.Timeout | null = null;
  /** A stop asked for before the host proved itself, sent once it has. */
  private stopAsked = false;
  private lastSeq: number;
  private readonly handlers: ConnectionHandlers;
  private readonly secret: string | undefined;
  private readonly proof: boolean;
  /** The exit code of the host Ledung just started, once it has exited; undefined while it runs or when attaching. */
  private hostExit: number | null | undefined;
  /** Resolves when the host Ledung just started exits; null when attaching. */
  private readonly hostExited: Promise<void> | null;

  /**
   * secret: the host's, from its record (hostSecret). opts.proof: the record says the host proves itself
   * (Fluffy-Fluffy-and-Bouncy/Project-Ledung#502); without it the secret goes in #hello, as a host from before that
   * expects. opts.host: the host process Ledung just started, so a host that stops before it listens is reported.
   */
  constructor(pipe: string, fromSeq: number, handlers: ConnectionHandlers, secret?: string, opts: { proof?: boolean; host?: ChildProcess } = {}) {
    super();
    this.lastSeq = fromSeq;
    this.handlers = handlers;
    this.secret = secret;
    this.proof = !!opts.proof;
    const host = opts.host;
    this.hostExited = host ? new Promise((resolve) => host.once('exit', (code) => {
      this.hostExit = code;
      resolve();
    })) : null;
    void this.connect(pipe);
  }

  private async connect(pipe: string): Promise<void> {
    // A host that was just started needs a moment before it listens. One Ledung started is given longer while it runs:
    // a slow start still gets through, and one that couldn't listen first stops what it started, which can take a
    // while (a busy Windows lists every process), so the session says why rather than only that it wasn't reached.
    const until = Date.now() + HOST_STOP_MS;
    for (let attempt = 0; !this.killed && (attempt < 60 || (this.hostExited && Date.now() < until)); attempt++) {
      // One that has already stopped never will; whatever answers on its pipe now is not it.
      if (this.hostExit !== undefined) return this.hostStopped();
      const socket = await new Promise<net.Socket | null>((resolve) => {
        const s = net.connect(pipe);
        s.once('connect', () => resolve(s));
        s.once('error', () => resolve(null));
      });
      if (socket) return this.attach(socket);
      await new Promise((r) => setTimeout(r, 100));
    }
    if (this.hostExit !== undefined) return this.hostStopped();
    if (!this.killed) this.fail('The session host could not be reached.');
  }

  private hostStopped(): void {
    this.fail(this.hostExit === CANNOT_LISTEN
      ? 'The session host could not listen for Ledung, so the session did not start. Its log in the hosts folder says why.'
      : 'The session host stopped before Ledung could reach it.');
  }

  private fail(failure: string): void {
    if (this.killed || this.exitCode !== null) return;
    this.failure = failure;
    this.socket?.destroy();
    this.closed(new Error(failure));
  }

  private attach(socket: net.Socket): void {
    this.socket = socket;
    // The reader passes on the socket's errors (EPIPE once a host has closed it, e.g. one that refused the
    // secret, #104); unheard, they would end Ledung. The socket's close ends the connection.
    const reader = readline.createInterface({ input: socket }).on('error', () => {});
    socket.on('close', () => {
      if (this.refusing) return;
      // Hung up before it proved itself: refused like any other answer that doesn't prove itself.
      if (this.proof && !this.trusted && !this.failure) return void this.refuse();
      this.closed(this.failure ? new Error(this.failure) : undefined);
    });
    socket.on('error', () => {});
    if (!this.proof) {
      // A host from before the proof: it takes the secret itself (#104), and goes on doing so until it ends.
      socket.write(`#hello ${JSON.stringify({ from: this.lastSeq, secret: this.secret })}\n`);
      return this.trust(reader, socket);
    }
    // Ledung sends nothing that counts until the host proves it holds the secret; the secret itself never goes over the
    // pipe (Fluffy-Fluffy-and-Bouncy/Project-Ledung#502).
    const mine = proofNonce();
    const timer = setTimeout(() => void this.refuse(), PROOF_MS);
    this.proofTimer = timer;
    // A host Ledung just started that stops instead (it couldn't listen) settles it at once.
    void this.hostExited?.then(() => {
      if (this.trusted || this.refusing) return;
      clearTimeout(timer);
      void this.refuse();
    });
    socket.write(`#challenge ${mine}\n`);
    const first = (text: string) => {
      reader.off('line', first);
      clearTimeout(timer);
      let answer: { nonce?: unknown; mac?: unknown } = {};
      try {
        if (text.startsWith('#proof ')) answer = JSON.parse(text.slice(7)) ?? {};
      } catch {}
      const theirs = typeof answer.nonce === 'string' && NONCE.test(answer.nonce) ? answer.nonce : null;
      if (!this.secret || !theirs || !proofMatches(answer.mac, proofMac(this.secret, 'host', mine, theirs))) return void this.refuse();
      if (!exercised502) {
        exercised502 = true;
        exercisedLine('EXERCISED #502 session host proved itself before Ledung sent anything');
      }
      socket.write(`#hello ${JSON.stringify({ from: this.lastSeq, proof: proofMac(this.secret, 'ledung', mine, theirs) })}\n`);
      this.trust(reader, socket);
    };
    reader.on('line', first);
  }

  /**
   * Whatever answered did not prove itself: Ledung leaves it. When it was the place of a host Ledung just started,
   * and that host stops (one that couldn't listen, where something else already did), that is the reason given.
   */
  private async refuse(): Promise<void> {
    if (this.refusing) return;
    if (this.proofTimer) clearTimeout(this.proofTimer);
    // Its close must not end the connection before the reason is known.
    this.refusing = true;
    this.socket?.destroy();
    if (this.hostExited && this.hostExit === undefined) {
      await Promise.race([this.hostExited, new Promise((r) => setTimeout(r, HOST_STOP_MS).unref())]);
    }
    if (this.hostExit !== undefined) return this.hostStopped();
    this.fail('Something other than this session\'s host answered where it listens, so Ledung disconnected without sending it anything.');
  }

  /** From here the host's lines are the agent's, and what the SDK writes goes to it. */
  private trust(reader: readline.Interface, socket: net.Socket): void {
    this.trusted = true;
    if (this.stopAsked) socket.write('#stop\n');
    reader.on('line', (text) => this.onHostLine(text));
    // What the SDK writes goes to Claude Code. Its end-of-input does not: only stop() ends a session.
    this.stdin.on('data', (chunk) => socket.write(chunk));
  }

  private onHostLine(text: string): void {
    if (text.startsWith('#exited ')) {
      this.exitInfo = JSON.parse(text.slice(8));
      return;
    }
    if (text.startsWith('#stderr ')) {
      this.handlers.onStderr(text.slice(8));
      return;
    }
    const tab1 = text.indexOf('\t');
    const tab2 = text.indexOf('\t', tab1 + 1);
    const seq = Number(text.slice(0, tab1));
    const json = text.slice(tab2 + 1);
    // Lines up to lastSeq are already stored; only re-sent waiting requests arrive like that.
    if (seq > this.lastSeq) {
      this.handlers.onLine(seq, Number(text.slice(tab1 + 1, tab2)), json);
      this.lastSeq = seq;
      this.socket?.write(`#ack ${seq}\n`);
    }
    this.stdout.write(json + '\n');
  }

  private closed(error?: Error): void {
    if (this.exitCode !== null) return;
    this.exitCode = this.exitInfo?.code ?? (error ? 1 : 0);
    if (error) this.emit('error', error);
    this.stdout.end();
    this.emit('exit', this.exitCode, null);
  }

  /** Asks the host to stop Claude Code and everything it started. */
  stop(): void {
    if (this.trusted) this.socket?.write('#stop\n');
    else this.stopAsked = true;
  }

  /** Disconnects; Claude Code keeps running in the host (used when Ledung restarts). */
  kill(): boolean {
    this.killed = true;
    this.socket?.destroy();
    return true;
  }
}
