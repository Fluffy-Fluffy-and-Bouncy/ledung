// What Ledung and a session host share: how a session is launched and stopped, where the host listens,
// and the line protocol between them.
//
// Host → Ledung, one line each:
//   <seq>\t<ms>\t<json>    a line Claude Code wrote, numbered, with the time the host received it
//   #exited <json>         Claude Code has exited: {"code": number|null, "stderr": string}
//   #stderr <text>         a line Claude Code wrote to stderr
//   #proof <json>          the answer to #challenge: {"nonce": the host's own, "mac": proofMac('host', …)}
// Ledung → host, one line each:
//   #challenge <nonce>     first line to a host whose record says `proof`: Ledung's fresh nonce. Ledung
//                          says nothing else until the host's #proof checks out, so the secret itself
//                          never goes over the pipe (Fluffy-Fluffy-and-Bouncy/Project-Ledung#502)
//   #hello <json>          then: {"from": seq, "proof": proofMac('ledung', …)}; the host replays
//                          everything after `from`, then re-sends control requests that are still
//                          unanswered. A host from before the proof takes {"from", "secret"} instead
//                          (#104). A wrong or missing proof or secret closes the connection
//   #ack <seq>             Ledung has stored everything up to `seq`; the host may forget it
//   #stop                  stop Claude Code and everything it started, then exit
//   anything else          passed to Claude Code's stdin (always JSON, so never starts with #)
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** How the host stops a session's processes; serialisable, because the host runs it. */
export type StopSpec =
  | { kind: 'local' }
  | { kind: 'docker'; container: string; user?: string; tag: string };

/** What a runner hands the host to start Claude Code. */
export interface LaunchSpec {
  command: string;
  args: string[];
  cwd?: string;
  env: Record<string, string>;
  stop: StopSpec;
}

/**
 * Everything a host needs; written to <user data>/hosts/<sessionId>.json, which is also the registry.
 * The environment is not in it (it may hold secrets): the host inherits it when started.
 */
export interface HostSpec extends Omit<LaunchSpec, 'env'> {
  sessionId: string;
  pipe: string;
  /** How long the host waits for Ledung to reconnect before it stops the session itself. */
  graceMs: number;
  logFile: string;
  /**
   * What #hello must carry (#104): only Ledung knows it, from this record in its data folder, which
   * sessions are denied. Never in the environment or the arguments, which Claude Code inherits or
   * other processes can list. Absent in a record from a host started before #104, which checks nothing.
   */
  secret?: string;
  /**
   * The host proves it holds the secret before Ledung sends anything, and Ledung proves it back, over fresh
   * nonces (Fluffy-Fluffy-and-Bouncy/Project-Ledung#502). Absent in a record from a host started before that,
   * which takes the secret in #hello: Ledung goes on talking to such a host the old way until it ends.
   */
  proof?: true;
}

export interface HostRecord extends HostSpec {
  hostPid: number;
  startedAt: number;
}

export const GRACE_MS = 3 * 60 * 1000;

/**
 * Where a host from before Fluffy-Fluffy-and-Bouncy/Project-Ledung#502 listens: named after the session alone. Only
 * for those hosts and for where the Unix sockets live (the sessions' deny rules); a new host gets hostPipe().
 */
export function pipePath(sessionId: string): string {
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\ledung-host-${sessionId}`
    : path.join(socketBase(), `ledung-host-${sessionId}.sock`);
}

// Unix socket paths are limited to about 100 characters, so not under the (long) user data folder.
const socketBase = () => process.platform === 'darwin' ? '/tmp' : os.tmpdir();

/**
 * Where a new host listens, made fresh for each launch and kept only in its record, so it can't be told from the
 * session's id (Fluffy-Fluffy-and-Bouncy/Project-Ledung#502). On Unix the socket sits in a folder of its own that
 * only this user can open (mkdtemp makes it 0700), named like the old sockets so the sessions' deny rules cover it.
 */
export function hostPipe(): string {
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\ledung-host-${crypto.randomBytes(16).toString('hex')}`
    : path.join(fs.mkdtempSync(path.join(socketBase(), 'ledung-host-')), 'host.sock');
}

/** A fresh nonce for the proof. */
export const proofNonce = () => crypto.randomBytes(32).toString('hex');
export const NONCE = /^[0-9a-f]{64}$/;

/**
 * What each side sends to prove it holds the secret without sending it: an HMAC over both nonces, Ledung's first, and
 * the side's name, so a proof made for one side never passes for the other.
 */
export function proofMac(secret: string, side: 'host' | 'ledung', ledungNonce: string, hostNonce: string): string {
  return crypto.createHmac('sha256', secret).update(`ledung-host-proof\n${side}\n${ledungNonce}\n${hostNonce}`).digest('hex');
}

/** True when `given` is the expected proof; compared in constant time. */
export function proofMatches(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** The exit code of a host that could not listen where its record says; Ledung reports it instead of connecting. */
export const CANNOT_LISTEN = 3;
