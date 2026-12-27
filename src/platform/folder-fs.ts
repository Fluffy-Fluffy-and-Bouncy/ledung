// File access in folders that may stop answering (issue #840). On 2026-12-25 macOS held every file access to an external
// drive for five seconds, one after another, for ten hours; Ledung read project folders on its main thread, so its page,
// its messages and its phone link stood still all that time.
//
// Everything Ledung reads or writes in a project folder, a session's folder or a workflow's folder goes through
// `folderFs`, which has the names of node:fs. In a running Ledung each call is made by a helper process (folder-child.ts)
// and waited for a short while (folder-worker.ts): a folder that doesn't answer costs the main thread about two seconds
// once, then every call there fails at once with a FolderHeldError until the folder answers again, and other folders work
// as ever. A program started *in* a project folder is held the same way, before it starts, so `answers` comes first.
//
// Ledung's own files (its data folder, its program, the config, temp files) stay on node:fs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from 'node:worker_threads';
import { runOp, type Op, type OpAnswer, type OpArgs, type OpResult, type PlainKind, type PlainStat } from './folder-ops.ts';
import { exercisedLine } from './exercised.ts';
import { folderEntry } from './paths.ts';
import type { HeldFolder } from '../shared/protocol.ts';

/** What is held together (a drive, or one folder), and the folder to open to see whether it answers. */
export interface Place { key: string; folder: string }
export interface FolderCall { id: number; op: Op; args: unknown[]; places: Place[]; sync: boolean }
export type FolderReply = { answer: OpAnswer } | { held: { key: string; since: number } } | { noHelper: true };
/** `go`: the main thread waits now, until the process that starts the helpers is started (issue #854). */
export type WorkerCall = FolderCall | { go: true };
export type WorkerEvent = { ready: boolean } | { fork: true } | { held: { key: string; since: number } } | { released: string } | { id: number; r: FolderReply };

export interface FolderTimes {
  /** A call without an answer after this long has its folder looked at. */
  slowMs: number;
  /** A folder that doesn't open within this long is held. */
  probeMs: number;
  /** How often a held folder is tried again. */
  retryMs: number;
  /** The longest the core waits for one read, and for one write, in a folder that does answer. */
  readMs: number;
  writeMs: number;
  /** The same for a call nothing waits for on the main thread. */
  asyncMs: number;
  /** A helper that has not started by now can't be: the call is made in the core instead. */
  startMs: number;
}
export const FOLDER_TIMES: FolderTimes = { slowMs: 1000, probeMs: 1000, retryMs: 5000, readMs: 10_000, writeMs: 120_000, asyncMs: 10 * 60_000, startMs: 10_000 };
/** Past the worker's own limits: only when the worker itself is gone. */
const WORKER_GONE_MS = 10_000;
/** The longest the main thread waits for the helpers' starter to be started; it takes some tens of milliseconds. */
const FORK_MS = 5000;

/** Why nothing can be read or written there now. Its message is for a person. */
export class FolderHeldError extends Error {
  readonly code = 'EFOLDERHELD';
  readonly folder: string;
  constructor(folder: string, platform: NodeJS.Platform = process.platform) {
    super(heldLine(folder, platform));
    this.name = 'FolderHeldError';
    this.folder = folder;
  }
}

/** One sentence for a refusal; the page's banner says what to do (web/src/heldFolder.ts). */
export function heldLine(folder: string, platform: NodeJS.Platform = process.platform): string {
  return `${folder} is not answering: ${platform === 'darwin' ? 'macOS' : 'the system'} is holding file access there. Try again when it answers.`;
}

/** Nothing can be said of what is there: its folder is held, or this one thing (a link to a dead drive) never answered. */
export function unanswered(e: unknown): e is Error {
  return e instanceof FolderHeldError || (e as NodeJS.ErrnoException | null)?.code === 'ETIMEDOUT';
}

/** Passes a held folder on, from a `catch` that would otherwise read it as "not there". */
export function rethrowHeld(e: unknown): void {
  if (unanswered(e)) throw e;
}

/** The drive a path is on when drives are held as a whole: an external or network one, or a folder macOS guards by itself. */
export function driveOf(p: string, platform: NodeJS.Platform = process.platform, home = os.homedir(), systemDrive = process.env.SystemDrive ?? 'C:'): string | null {
  if (platform === 'win32') {
    const share = /^\\\\[^\\]+\\[^\\]+/.exec(p);
    if (share) return share[0];
    const drive = /^[A-Za-z]:/.exec(p)?.[0].toUpperCase();
    return drive && drive !== systemDrive.toUpperCase() ? `${drive}\\` : null;
  }
  if (platform === 'darwin') {
    const guarded = ['Desktop', 'Documents', 'Downloads', 'Library/Mobile Documents'].map((f) => path.posix.join(home, f)).find((f) => p === f || p.startsWith(`${f}/`));
    return /^\/Volumes\/[^/]+/.exec(p)?.[0] ?? guarded ?? /^.*\/Library\/CloudStorage\/[^/]+/.exec(p)?.[0] ?? null;
  }
  return /^(?:\/mnt\/[^/]+|(?:\/run)?\/media\/[^/]+\/[^/]+)/.exec(p)?.[0] ?? null;
}

const under = (folder: string, p: string) => {
  const rel = path.relative(folder, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

/** Where `p` is: its drive, else the nearest of Ledung's known folders (full paths) over it, else its own folder. */
export function placeOf(p: string, roots: readonly string[], itself = false): Place {
  const full = path.resolve(p);
  const root = roots.filter((r) => under(r, full)).sort((a, b) => b.length - a.length)[0];
  const folder = itself || full === root ? full : path.dirname(full);
  return { key: driveOf(full) ?? root ?? folder, folder };
}

class Stat {
  readonly size: number;
  readonly mtimeMs: number;
  readonly mode: number;
  readonly ino: number;
  private readonly kind: PlainKind;
  constructor(s: PlainStat) {
    this.size = s.size;
    this.mtimeMs = s.mtimeMs;
    this.mode = s.mode;
    this.ino = s.ino;
    this.kind = s.kind;
  }
  isFile(): boolean { return this.kind === 'file'; }
  isDirectory(): boolean { return this.kind === 'dir'; }
  isSymbolicLink(): boolean { return this.kind === 'link'; }
}
export type FolderStat = Stat;

class Entry {
  readonly name: string;
  private readonly kind: PlainKind;
  constructor(e: { name: string; kind: PlainKind }) {
    this.name = e.name;
    this.kind = e.kind;
  }
  isFile(): boolean { return this.kind === 'file'; }
  isDirectory(): boolean { return this.kind === 'dir'; }
  isSymbolicLink(): boolean { return this.kind === 'link'; }
}
export type FolderDirent = Entry;

interface Running {
  worker: Worker;
  sync: MessagePort;
  signal: Int32Array;
  times: FolderTimes;
  roots: () => string[];
  onChange: (held: HeldFolder[]) => void;
}

let guard: Running | null = null;
let nextId = 1;
const waiting = new Map<number, (r: FolderReply) => void>();
/**
 * The folders held, as this thread knows them. One is added at once and taken away only by the worker's own message, so
 * never in the middle of a piece of synchronous code: a check that a held folder made impossible is never followed by a
 * read that works.
 */
const heldNow = new Map<string, number>();

export function heldFolders(): HeldFolder[] {
  return [...heldNow].map(([folder, since]) => ({ folder, since, platform: process.platform }));
}

/** Whether `folder` is in a place that doesn't answer now. */
export function heldAt(folder: string): boolean {
  return !!guard && heldNow.has(placeOf(folder, rootsOf(guard), true).key);
}

function noteHeld(key: string, since: number): void {
  if (heldNow.has(key)) return;
  heldNow.set(key, since);
  guard?.onChange(heldFolders());
}

const HAS_TWO_PATHS: ReadonlySet<Op> = new Set<Op>(['copyFile', 'link', 'rename']);
const ON_THE_FOLDER: ReadonlySet<Op> = new Set<Op>(['probe', 'names', 'entries', 'statMany']);

function placesOf(op: Op, args: unknown[], roots: string[]): Place[] {
  const places = (HAS_TWO_PATHS.has(op) ? args.slice(0, 2) : args.slice(0, 1)).map((p) => placeOf(String(p), roots, ON_THE_FOLDER.has(op)));
  return places.filter((p, i) => places.findIndex((x) => x.key === p.key) === i);
}

const ROOTS_KEPT_MS = 1000;
let rootsRead: { at: number; roots: string[] } | null = null;
/** Ledung's folders, asked for at most once a second: a search of a project makes thousands of calls. */
function rootsOf(g: Running): string[] {
  if (!rootsRead || Date.now() - rootsRead.at > ROOTS_KEPT_MS) rootsRead = { at: Date.now(), roots: g.roots().map((r) => path.resolve(r)) };
  return rootsRead.roots;
}

/** Throws for a place already held; else the call as the worker takes it. */
function callFor(g: Running, op: Op, args: unknown[], sync: boolean): FolderCall {
  const places = placesOf(op, args, rootsOf(g));
  const held = places.find((p) => heldNow.has(p.key));
  if (held) throw new FolderHeldError(held.key);
  return { id: nextId++, op, args, places, sync };
}

function resultOf(op: Op, args: unknown[], r: FolderReply): unknown {
  if ('held' in r) {
    noteHeld(r.held.key, r.held.since);
    throw new FolderHeldError(r.held.key);
  }
  const answer = 'noHelper' in r ? runOp(op, args) : r.answer;
  if (answer.ok) return answer.value;
  const { message, ...fields } = answer.error;
  throw Object.assign(new Error(message), Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)));
}

function call<K extends Op>(op: K, ...args: OpArgs<K>): OpResult<K> {
  const g = guard;
  if (!g) return resultOf(op, args, { answer: runOp(op, args) }) as OpResult<K>;
  const asked = callFor(g, op, args, true);
  let seen = Atomics.load(g.signal, 0);
  g.sync.postMessage(asked);
  const until = Date.now() + g.times.writeMs + g.times.slowMs + g.times.probeMs + WORKER_GONE_MS;
  for (;;) {
    for (let m = receiveMessageOnPort(g.sync); m; m = receiveMessageOnPort(g.sync)) {
      const { id, r } = m.message as { id: number; r: FolderReply };
      if (id === asked.id) return resultOf(op, args, r) as OpResult<K>;
    }
    const left = until - Date.now();
    if (left <= 0) throw Object.assign(new Error(`ETIMEDOUT: Ledung's file helper did not answer, ${op} '${String(args[0])}'`), { code: 'ETIMEDOUT' });
    Atomics.wait(g.signal, 0, seen, left);
    seen = Atomics.load(g.signal, 0);
  }
}

async function callAsync<K extends Op>(op: K, ...args: OpArgs<K>): Promise<OpResult<K>> {
  const g = guard;
  if (!g) return resultOf(op, args, { answer: runOp(op, args) }) as OpResult<K>;
  const asked = callFor(g, op, args, false);
  const r = await new Promise<FolderReply>((resolve) => {
    waiting.set(asked.id, resolve);
    g.worker.postMessage(asked);
  });
  return resultOf(op, args, r) as OpResult<K>;
}

/** Bytes come back from the helper as a plain Uint8Array over the same memory. */
const asBuffer = (b: Uint8Array): Buffer => (Buffer.isBuffer(b) ? b : Buffer.from(b.buffer, b.byteOffset, b.byteLength));

function readFileSync(p: string): Buffer;
function readFileSync(p: string, encoding: 'utf8'): string;
function readFileSync(p: string, encoding?: 'utf8'): Buffer | string {
  const bytes = asBuffer(call('readFile', p));
  return encoding ? bytes.toString(encoding) : bytes;
}

function lstatSync(p: string): Stat;
function lstatSync(p: string, opts: { throwIfNoEntry: false }): Stat | undefined;
function lstatSync(p: string, opts?: { throwIfNoEntry: false }): Stat | undefined {
  try {
    return new Stat(call('lstat', p));
  } catch (e) {
    if (opts && ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return undefined;
    throw e;
  }
}

function readdirSync(p: string): string[];
function readdirSync(p: string, opts: { withFileTypes: true }): Entry[];
function readdirSync(p: string, opts?: { withFileTypes: true }): string[] | Entry[] {
  return opts ? call('entries', p).map((e) => new Entry(e)) : call('names', p);
}

async function readFile(p: string): Promise<Buffer>;
async function readFile(p: string, encoding: 'utf8'): Promise<string>;
async function readFile(p: string, encoding?: 'utf8'): Promise<Buffer | string> {
  const bytes = asBuffer(await callAsync('readFile', p));
  return encoding ? bytes.toString(encoding) : bytes;
}

/** Whether something is at `p`; like fs.existsSync false for whatever can't be told, a held folder included. */
function existsSync(p: string): boolean {
  try {
    return call('exists', p);
  } catch {
    return false;
  }
}

const lastReal = new Map<string, string>();
/**
 * The real path (the native one, or `op`'s) of a folder others are compared with (a locked project's, a refused one); null when it isn't
 * there. In a folder that doesn't answer, the one it had when it last did, else the path as given: another project's
 * held drive must not shut this one's files.
 */
function realpathKnown(p: string, op: 'realpath' | 'realpathNative' = 'realpathNative'): string | null {
  try {
    const real = call(op, p);
    lastReal.set(p, real);
    return real;
  } catch (e) {
    return unanswered(e) ? lastReal.get(p) ?? path.resolve(p) : null;
  }
}

const STREAM_CHUNK = 256 * 1024;

/**
 * The bytes from `start` to `end` (both included; without one, to the file's end) as a stream, a part at a time. Each
 * part opens the path again, so a file replaced meanwhile, or a link put in its place, ends the stream with an error.
 */
function createReadStream(p: string, opts: { start?: number; end?: number } = {}): Readable {
  return Readable.from((async function* parts() {
    let at = opts.start ?? 0;
    const end = opts.end ?? Infinity;
    let first: string | null = null;
    while (at <= end) {
      const { bytes, file } = await callAsync('part', p, at, Math.min(STREAM_CHUNK, end - at + 1));
      if (file !== (first ??= file)) throw new Error('the file was replaced while it was read; try again.');
      if (!bytes.length) return;
      yield asBuffer(bytes);
      at += bytes.length;
    }
  })(), { objectMode: false, highWaterMark: STREAM_CHUNK });
}

export const folderFs = {
  constants: fs.constants,
  existsSync,
  realpathSync: Object.assign((p: string): string => call('realpath', p), { native: (p: string): string => call('realpathNative', p) }),
  statSync: (p: string): Stat => new Stat(call('stat', p)),
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync: (p: string): string => call('readlink', p),
  writeFileSync: (p: string, data: string | Uint8Array, opts: { flag?: string; mode?: number } = {}): void => call('writeFile', p, data, opts),
  appendFileSync: (p: string, data: string): void => call('appendFile', p, data),
  mkdirSync: (p: string, opts: { recursive?: boolean; mode?: number } = {}): void => call('mkdir', p, opts),
  chmodSync: (p: string, mode: number): void => call('chmod', p, mode),
  rmSync: (p: string, opts: { recursive?: boolean; force?: boolean } = {}): void => call('rm', p, opts),
  copyFileSync: (from: string, to: string, mode = 0): void => call('copyFile', from, to, mode),
  linkSync: (from: string, to: string): void => call('link', from, to),
  renameSync: (from: string, to: string): void => call('rename', from, to),
  createReadStream,
  realpathKnown,

  // Not in node:fs: what Ledung otherwise does with an open file, which can't be passed between processes.
  /** A file's size and its first `length` bytes. */
  headSync: (p: string, length: number): { size: number; bytes: Buffer } => {
    const r = call('part', p, 0, length);
    return { size: r.size, bytes: asBuffer(r.bytes) };
  },
  /** The number the system gives the kind of file system `p` is on: only good to compare with another's. */
  diskTypeSync: (p: string): number => call('diskType', p),
  /** A file's size and SHA-256. */
  hashSync: (p: string): { size: number; sha: string } => call('hash', p),
  /** The stat of each file listed in `folder`; null for one that isn't there. */
  statManySync: (folder: string, files: string[]): (Stat | null)[] => call('statMany', folder, files).map((s) => s && new Stat(s)),
  /** Throws a FolderHeldError when the folder doesn't answer. Before a program is started in it. */
  answers: (folder: string): Promise<void> => callAsync('probe', folder),
  /** The same where nothing can be awaited. */
  answersSync: (folder: string): void => call('probe', folder),

  promises: {
    realpath: (p: string): Promise<string> => callAsync('realpathNative', p),
    stat: async (p: string): Promise<Stat> => new Stat(await callAsync('stat', p)),
    lstat: async (p: string): Promise<Stat> => new Stat(await callAsync('lstat', p)),
    readFile,
    readdir: async (p: string, _opts: { withFileTypes: true }): Promise<Entry[]> => (await callAsync('entries', p)).map((e) => new Entry(e)),
    access: async (p: string): Promise<void> => { await callAsync('stat', p); },
    copyFile: (from: string, to: string): Promise<void> => callAsync('copyFile', from, to, 0),
  },
};

let exercised = false;
/**
 * Lets the worker start the process that starts the helpers, while this thread waits and so starts no program: on
 * Windows two threads that each start one can give one program the other's output pipe (issue #854).
 */
function letItFork(worker: Worker, forked: Int32Array): void {
  Atomics.store(forked, 0, 0);
  worker.postMessage({ go: true } satisfies WorkerCall);
  if (Atomics.wait(forked, 0, 0, FORK_MS) === 'timed-out' || exercised) return;
  exercised = true;
  exercisedLine('EXERCISED #854 the file helpers are started by a process of their own');
}

/**
 * Starts the helpers; from then on every folderFs call goes through them. Main calls it before anything reads a project
 * folder. False when they can't be started: the calls are then made on the main thread, as they were before #840.
 */
export async function startFolderHelpers(o: {
  /** The folders Ledung works in: each is held by itself when it is on no drive of its own. */
  roots: () => string[];
  /** A folder stopped answering, or answers again. */
  onChange?: (held: HeldFolder[]) => void;
  times?: Partial<FolderTimes>;
}): Promise<boolean> {
  if (guard) throw new Error('The file helpers already run.');
  const { port1, port2 } = new MessageChannel();
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const forked = new Int32Array(new SharedArrayBuffer(4));
  const times = { ...FOLDER_TIMES, ...o.times };
  const worker = new Worker(folderEntry('worker'), { workerData: { entry: folderEntry('child'), starterEntry: folderEntry('starter'), sync: port2, signal, forked, times }, transferList: [port2], execArgv: [] });
  let starting = true;
  const ready = await new Promise<boolean>((resolve) => {
    worker.on('message', (m: WorkerEvent) => {
      if ('ready' in m) resolve(m.ready);
      else if ('fork' in m) {
        // One that was stopped meanwhile would leave this thread waiting for nothing.
        if (starting || guard?.worker === worker) letItFork(worker, forked);
      }
      // One already on its way when the helpers were stopped says nothing about those started since.
      else if (guard?.worker !== worker) return;
      else if ('held' in m) noteHeld(m.held.key, m.held.since);
      else if ('released' in m) {
        if (heldNow.delete(m.released)) guard?.onChange(heldFolders());
      } else {
        waiting.get(m.id)?.(m.r);
        waiting.delete(m.id);
      }
    });
    worker.on('error', (e) => {
      console.error(`Ledung's file helpers stopped: ${(e as Error).message}`);
      starting = false;
      resolve(false);
      stopFolderHelpers();
    });
  });
  starting = false;
  if (!ready) {
    void worker.terminate();
    port1.close();
    return false;
  }
  worker.unref();
  port1.unref();
  guard = { worker, sync: port1, signal, times, roots: o.roots, onChange: o.onChange ?? (() => {}) };
  return true;
}

/** Back to calls in place (tests, and a worker that failed). The helpers end with the worker. */
export function stopFolderHelpers(): void {
  const g = guard;
  guard = null;
  heldNow.clear();
  rootsRead = null;
  g?.sync.close();
  void g?.worker.terminate();
  for (const [id, done] of [...waiting]) {
    waiting.delete(id);
    done({ answer: { ok: false, error: { code: 'EIO', message: "EIO: Ledung's file helpers stopped" } } });
  }
}
