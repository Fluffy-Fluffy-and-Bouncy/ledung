// Between Ledung's core and its file helpers (issue #840): a worker thread that hands each call to a helper process and
// watches the clock, so the core can wait for an answer (Atomics.wait) and still be sure to get one in time. This thread
// never touches a project folder itself.
//
// A call without an answer after slowMs is slow or held. A second helper then opens the same folder: if that comes back,
// the file is only slow and the call goes on; if it doesn't within probeMs either, the folder is held. Every call there
// fails at once from then on, and one helper stays on it, whose answer is how Ledung learns that the folder is back.
//
// The helpers are started by a process of their own (folder-starter.ts), never by this thread: on Windows a helper
// started while the main thread starts another program can hold that program's output open (issue #854).
import { fork, type ChildProcess, type ForkOptions } from 'node:child_process';
import { parentPort, workerData, type MessagePort } from 'node:worker_threads';
import { WRITES, type Op, type OpAnswer } from './folder-ops.ts';

/** Reads that take as long as the file is large; any other read is quick or never answers. */
const WHOLE_FILE: ReadonlySet<Op> = new Set<Op>(['readFile', 'hash', 'part']);
import type { FolderCall, FolderReply, FolderTimes, Place, WorkerCall, WorkerEvent } from './folder-fs.ts';
import type { StarterCall, StarterEvent } from './folder-starter.ts';

const { entry, starterEntry, sync, signal, forked, times } = workerData as { entry: string; starterEntry: string; sync: MessagePort; signal: Int32Array; forked: Int32Array; times: FolderTimes };

/** Helpers kept waiting for work: one for the next call, one to look at a folder that seems held. */
const SPARE = 2;
/** How often helpers past the spare ones are ended. */
const TRIM_MS = 30_000;
/** At most this many at work on ordinary calls; a call the core waits for never queues. */
const MAX_BUSY = 4;

interface Helper { id: number; alive: boolean; ready: boolean; sent: (() => void) | null; answer: ((a: OpAnswer | null) => void) | null; onReady: (() => void)[] }
interface Job { call: FolderCall; reply: (r: FolderReply) => void; at: number; done: boolean; helper: Helper | null }

const idle: Helper[] = [];
const queue: Job[] = [];
const running = new Set<Job>();
/** The folders held now, and since when. */
const held = new Map<string, number>();
/** Folders a second helper is looking at now. */
const probing = new Set<string>();

let starter: ChildProcess | null = null;
/** The main thread has been asked to wait while the starter is started. */
let asking = false;
const helpers = new Map<number, Helper>();
let nextHelper = 1;

/** Only while the main thread waits: it starts no program then, so the starter can't get one's output pipe. */
function forkStarter(): void {
  if (starter) return;
  // Never the core's own Node arguments (its preload); the calls' data as it is, buffers included.
  const child = fork(starterEntry, [entry], { execArgv: [], serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true } as ForkOptions);
  starter = child;
  const ended = () => {
    if (starter !== child) return;
    starter = null;
    const all = [...helpers.values()];
    // Forgotten before any of them is answered for: the next call, started by that answer, must not get one of these.
    idle.length = 0;
    helpers.clear();
    for (const h of all) gone(h);
  };
  child.on('error', ended);
  child.on('exit', ended);
  child.on('disconnect', ended);
  child.on('message', (e: StarterEvent) => {
    const h = helpers.get(e.id);
    if (!h) return;
    if ('gone' in e) return gone(h);
    if ('sent' in e) return h.sent?.();
    if (e.m === 'ready') {
      h.ready = true;
      for (const f of h.onReady.splice(0)) f();
      return;
    }
    const answer = h.answer;
    h.answer = null;
    answer?.(e.m as OpAnswer);
  });
  for (const id of helpers.keys()) tell({ id, do: 'start' });
}

/** To the starter; one that is gone has ended every helper already, or is about to say so. */
function tell(c: StarterCall): void {
  if (starter?.connected) starter.send(c, () => {});
}

function gone(h: Helper): void {
  h.alive = false;
  helpers.delete(h.id);
  const i = idle.indexOf(h);
  if (i >= 0) idle.splice(i, 1);
  const answer = h.answer;
  h.answer = null;
  answer?.(null);
}

function startHelper(): Helper {
  const h: Helper = { id: nextHelper++, alive: true, ready: false, sent: null, answer: null, onReady: [] };
  helpers.set(h.id, h);
  if (starter) tell({ id: h.id, do: 'start' });
  else if (!asking) {
    asking = true;
    parentPort!.postMessage({ fork: true } satisfies WorkerEvent);
  }
  return h;
}

const takeHelper = (): Helper => {
  const i = idle.findIndex((h) => h.ready);
  return i >= 0 ? idle.splice(i, 1)[0]! : idle.pop() ?? startHelper();
};

/** Back to waiting for work. */
function putBack(h: Helper): void {
  if (h.alive) idle.push(h);
}

// More than the spare ones only while there is work for them: ended here, never between two calls, since a start takes
// a hundred times as long as a call.
setInterval(() => { while (idle.length > SPARE) tell({ id: idle.shift()!.id, do: 'end' }); }, TRIM_MS).unref();

/** Told to end: it takes no other call, not even when its answer crosses this. */
function kill(h: Helper): void {
  h.alive = false;
  tell({ id: h.id, do: 'kill' });
}

/**
 * One call in one helper; `started` once the helper has it: the starter may be busy starting another. Null: the helper
 * could not start, or ended. After `done` nothing more is heard of the call, whatever still arrives for it.
 */
function ask(h: Helper, op: Op, args: unknown[], started: () => void, done: (a: OpAnswer | null) => void): void {
  let over = false;
  let timer: NodeJS.Timeout | undefined;
  const finish = (a: OpAnswer | null) => {
    if (over) return;
    over = true;
    h.sent = null;
    clearTimeout(timer);
    done(a);
  };
  h.answer = finish;
  const send = () => {
    // Given up before the helper was ready: its "ready" can cross the word to end it.
    if (over) return;
    const sent = () => {
      h.sent = null;
      clearTimeout(timer);
      started();
    };
    h.sent = sent;
    clearTimeout(timer);
    // A starter that says nothing for so long doesn't answer itself: the call's own limits must still end it.
    timer = setTimeout(sent, times.startMs);
    tell({ id: h.id, do: 'send', m: { op, args } });
  };
  if (h.ready) return send();
  h.onReady.push(send);
  timer = setTimeout(() => {
    // Never asked for yet: forgotten, or the next starter would start it for nobody.
    if (!starter) gone(h);
    else kill(h);
    finish(null);
  }, times.startMs);
}

function settle(job: Job, r: FolderReply): void {
  if (job.done) return;
  job.done = true;
  running.delete(job);
  job.reply(r);
  next();
}

const heldPlace = (call: FolderCall) => call.places.find((p) => held.has(p.key));

function submit(call: FolderCall, reply: (r: FolderReply) => void): void {
  const job: Job = { call, reply, at: Date.now(), done: false, helper: null };
  if (!call.sync && running.size >= MAX_BUSY) queue.push(job);
  else run(job);
}

function next(): void {
  while (queue.length && running.size < MAX_BUSY) run(queue.shift()!);
}

function run(job: Job): void {
  const at = heldPlace(job.call);
  if (at) {
    job.done = true;
    job.reply({ held: { key: at.key, since: held.get(at.key)! } });
    return;
  }
  // The main thread waits for this call, so the starter, if it ended, can be started again here.
  if (job.call.sync) forkStarter();
  running.add(job);
  const h = takeHelper();
  job.helper = h;
  // One is always left to look at a folder that doesn't answer.
  if (!idle.length) idle.push(startHelper());
  let timer: NodeJS.Timeout | null = null;
  const check = () => {
    if (job.done) return;
    const waited = Date.now() - job.at;
    const most = !job.call.sync && (WRITES.has(job.call.op) || WHOLE_FILE.has(job.call.op)) ? times.asyncMs : WRITES.has(job.call.op) ? times.writeMs : times.readMs;
    if (waited >= most) {
      // A read that never ends (a pipe, say) is given up; a write is left to finish, never cut in the middle.
      if (!WRITES.has(job.call.op)) kill(h);
      settle(job, { answer: { ok: false, error: { code: 'ETIMEDOUT', message: `ETIMEDOUT: no answer after ${Math.round(waited / 1000)} s, ${job.call.op} '${String(job.call.args[0])}'` } } });
      return;
    }
    for (const p of job.call.places) look(p, job.at);
    timer = setTimeout(check, times.slowMs);
  };
  ask(h, job.call.op, job.call.args, () => {
    job.at = Date.now();
    timer = setTimeout(check, times.slowMs);
  }, (a) => {
    if (timer) clearTimeout(timer);
    // Also a held call's, whenever it comes back: its helper is free again.
    if (a) putBack(h);
    settle(job, a ? { answer: a } : WRITES.has(job.call.op) ? { answer: { ok: false, error: { code: 'EIO', message: `EIO: Ledung's file helper ended, ${job.call.op} '${String(job.call.args[0])}'` } } } : { noHelper: true });
  });
}

/** A second helper opens the folder; no answer within probeMs and it is held, since the call that found it began. */
function look(p: Place, since: number): void {
  if (held.has(p.key) || probing.has(p.key)) return;
  probing.add(p.key);
  let timer: NodeJS.Timeout | null = null;
  const h = takeHelper();
  ask(h, 'probe', [p.folder], () => { timer = setTimeout(() => hold(p, since), times.probeMs); }, (a) => {
    if (timer) clearTimeout(timer);
    probing.delete(p.key);
    if (a) putBack(h);
    if (held.has(p.key)) again(p);
  });
}

function hold(p: Place, since: number): void {
  held.set(p.key, since);
  parentPort!.postMessage({ held: { key: p.key, since } } satisfies WorkerEvent);
  for (const job of [...running]) if (job.call.places.some((x) => x.key === p.key)) settle(job, { held: { key: p.key, since } });
  for (const job of queue.splice(0)) {
    if (job.call.places.some((x) => x.key === p.key)) job.reply({ held: { key: p.key, since } });
    else queue.push(job);
  }
}

/** The held folder let one call through, maybe only after macOS gave up on it: back once a new one is quick. */
function again(p: Place): void {
  const h = takeHelper();
  let asked = 0;
  ask(h, 'probe', [p.folder], () => { asked = Date.now(); }, (a) => {
    if (a) putBack(h);
    if (a && Date.now() - asked < times.probeMs) {
      held.delete(p.key);
      parentPort!.postMessage({ released: p.key } satisfies WorkerEvent);
    } else {
      setTimeout(() => again(p), times.retryMs);
    }
  });
}

sync.on('message', (call: FolderCall) => submit(call, (r) => {
  sync.postMessage({ id: call.id, r });
  Atomics.add(signal, 0, 1);
  Atomics.notify(signal, 0);
}));
parentPort!.on('message', (m: WorkerCall) => {
  if (!('go' in m)) return submit(m, (r) => parentPort!.postMessage({ id: m.id, r } satisfies WorkerEvent));
  asking = false;
  try {
    forkStarter();
  } finally {
    Atomics.store(forked, 0, 1);
    Atomics.notify(forked, 0);
  }
});

// The core waits for this at its start; without it, it makes its file calls itself, as before.
const first = startHelper();
ask(first, 'exists', [entry], () => {}, (a) => {
  if (a) putBack(first);
  parentPort!.postMessage(a ? { ready: true } : { ready: false } satisfies WorkerEvent);
  if (a) while (idle.length < SPARE) idle.push(startHelper());
});
