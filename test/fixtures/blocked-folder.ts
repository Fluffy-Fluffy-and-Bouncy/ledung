// Loaded with --import (NODE_OPTIONS) into a real Ledung and everything it starts (issue #840): while the file
// BLOCKED_WHILE exists, any file access under BLOCKED_DIR, and any program started in it, is held in the process that
// makes it, as macOS holds one on an external drive. A stand-in: nothing of the system's is touched. Whatever Ledung's
// core itself does there is also written to BLOCKED_SEEN with where it came from: none of it may be the core's.
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { isMainThread } from 'node:worker_threads';

const { BLOCKED_DIR, BLOCKED_WHILE, BLOCKED_SEEN } = process.env;
if (BLOCKED_DIR && BLOCKED_WHILE && BLOCKED_SEEN) {
  const exists = fs.existsSync;
  const append = fs.appendFileSync;
  // By the system's real path too: on Windows it is the long name of a short one (RUNNER~1), which only the native call gives.
  const dirs = [BLOCKED_DIR, fs.realpathSync(BLOCKED_DIR), fs.realpathSync.native(BLOCKED_DIR)];
  const core = /[\\/](?:main|folder-worker)\.(?:ts|js)$/.test(process.argv[1] ?? '') ;
  const inside = (p: unknown) => typeof p === 'string' && dirs.some((d) => p === d || p.startsWith(d + path.sep));
  const lock = new Int32Array(new SharedArrayBuffer(4));
  const hold = (what: string, args: unknown[]) => {
    if (!args.slice(0, 2).some(inside) || !exists(BLOCKED_WHILE)) return;
    if (core) append(BLOCKED_SEEN, `${isMainThread ? 'main thread' : 'worker'}: ${what} ${String(args[0])}\n${new Error().stack}\n`);
    while (exists(BLOCKED_WHILE)) Atomics.wait(lock, 0, 0, 50);
  };
  const wrap = (on: Record<string, unknown>, name: string, what: string) => {
    const real = on[name] as ((...a: unknown[]) => unknown) & Record<string, unknown>;
    // A name a system doesn't have: fs.lchmodSync is there but undefined outside macOS.
    if (typeof real !== 'function') return;
    const held = function (this: unknown, ...a: unknown[]) { hold(what, a); return real.apply(this, a); };
    on[name] = Object.assign(held, real);
    if (typeof real.native === 'function') wrap(on[name] as Record<string, unknown>, 'native', `${what}.native`);
  };
  for (const name of Object.keys(fs)) {
    if (/(?:Sync|^createReadStream|^createWriteStream|^watch|^watchFile)$/.test(name) && !['closeSync', 'readSync', 'writeSync', 'fstatSync'].includes(name)) wrap(fs as never, name, name);
  }
  // Held in place rather than in the thread pool: the record above is what says the core made it at all.
  for (const name of Object.keys(fs.promises)) if (typeof (fs.promises as never)[name] === 'function') wrap(fs.promises as never, name, `promises.${name}`);
  for (const name of ['spawn', 'execFile', 'exec', 'fork', 'spawnSync', 'execFileSync'] as const) {
    const real = cp[name] as (...a: unknown[]) => unknown;
    (cp as Record<string, unknown>)[name] = Object.assign(function (this: unknown, ...a: unknown[]) {
      const o = a.find((x) => x && typeof x === 'object' && !Array.isArray(x)) as { cwd?: unknown } | undefined;
      hold(`${name} in`, [o?.cwd]);
      return real.apply(this, a);
    }, real);
  }
  syncBuiltinESMExports();
}
