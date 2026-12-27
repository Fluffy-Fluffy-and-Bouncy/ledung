// Starts Ledung's file helpers, and passes their calls on (issue #854).
//
// On Windows a program inherits every handle that is inheritable at the moment it starts (libuv before 1.53, so every
// Node 24 and 26 until now). When two threads of one process each start a program at once, one of the two can get the
// other's output pipe too and hold it open for as long as it lives. The core starts programs all the time, on its main
// thread, and needs new helpers at any moment, so the helpers are started here, in a process that starts nothing else.
// The core starts this process itself while its main thread waits (folder-worker.ts, forkStarter).
//
// It makes no file call of its own, so a folder that doesn't answer never holds it (issue #840).
import { fork, type ChildProcess, type ForkOptions } from 'node:child_process';

/** What the core's worker thread asks for, of the helper with this number. */
export type StarterCall = { id: number; do: 'start' } | { id: number; do: 'end' } | { id: number; do: 'kill' } | { id: number; do: 'send'; m: unknown };
/** What it is told: that a call was passed on, something the helper said, or that it is gone. */
export type StarterEvent = { id: number; m: unknown } | { id: number; sent: true } | { id: number; gone: true };

const entry = process.argv[2]!;
const helpers = new Map<number, ChildProcess>();

const tell = (e: StarterEvent) => { if (process.connected) process.send!(e, () => {}); };

/**
 * Asked, not disconnected: Node never closes the channel of a child disconnected while a large answer of it is half
 * read, and both processes would stay for good. The helper finishes the write it is at before it reads this.
 */
function stop(child: ChildProcess): void {
  if (child.connected) child.send('stop', () => {});
}

function start(id: number): void {
  // The call's data as it is, buffers included.
  const child = fork(entry, [], { execArgv: [], serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true } as ForkOptions);
  const gone = () => { if (helpers.delete(id)) tell({ id, gone: true }); };
  helpers.set(id, child);
  child.on('error', gone);
  child.on('exit', gone);
  child.on('message', (m) => tell({ id, m }));
  // Ledung ended between asking for it and now.
  if (!process.connected) stop(child);
}

// Ctrl+C reaches every process of a terminal; Ledung still needs its files while it stops, and then goes itself.
for (const signal of ['SIGINT', 'SIGHUP', 'SIGTERM'] as const) process.on(signal, () => {});
// No exit here: a helper finishes the write it is at, and on Windows it would be ended with this process. Nothing keeps
// this one once they are all gone.
process.on('disconnect', () => { for (const child of helpers.values()) stop(child); });
process.on('message', (c: StarterCall) => {
  if (c.do === 'start') return start(c.id);
  const child = helpers.get(c.id);
  if (!child) return tell({ id: c.id, gone: true });
  if (c.do === 'send') {
    child.send(c.m as object, (e) => { if (e) tell({ id: c.id, gone: true }); });
    // It may have waited here while another helper was started: only from now on is it the folder that takes long.
    tell({ id: c.id, sent: true });
  } else if (c.do === 'kill') child.kill('SIGKILL');
  else stop(child);
});
