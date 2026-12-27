// The file helper (issue #840): a process of its own that makes one file call at a time for Ledung's core, started by
// folder-starter.ts. A call the system holds holds this process and nothing of Ledung's: not the main thread, not the
// thread pool every asynchronous file call shares, and not Ledung's exit, which would wait for a held thread of its own.
import { runOp, type Op } from './folder-ops.ts';

// Ctrl+C reaches every process of a terminal; Ledung still needs its files while it stops, and then goes itself.
for (const signal of ['SIGINT', 'SIGHUP', 'SIGTERM'] as const) process.on(signal, () => {});
process.on('disconnect', () => process.exit(0));
process.on('message', (m: { op: Op; args: unknown[] } | 'stop') => {
  if (m === 'stop') process.exit(0);
  process.send!(runOp(m.op, m.args), () => {});
});
process.send!('ready', () => {});
