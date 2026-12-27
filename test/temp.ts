import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The system's temporary folder, for a test that sets real access rules (issue #848), or an error when a git repository
 * is above it. A project looks upwards for its repository, and a Vibe session opens that one's git data: with the
 * temporary folder inside a clone, the test's rules would be on the person's own repository.
 */
export function tempOutsideRepositories(temp = os.tmpdir()): string {
  const real = fs.realpathSync.native(temp);
  for (const from of [path.resolve(temp), real]) for (let at = from; ; at = path.dirname(at)) {
    // Also a folder that is itself git's data: a bare repository.
    if (fs.existsSync(path.join(at, '.git')) || (fs.existsSync(path.join(at, 'HEAD')) && fs.existsSync(path.join(at, 'objects')))) {
      throw new Error(`These tests set access rules, and the temporary folder ${temp} is inside the git repository at ${at}, which would get them too. Nothing was run: set TEMP and TMP to a folder that is in no repository.`);
    }
    if (path.dirname(at) === at) break;
  }
  return real;
}

/** Errors Windows gives while something still holds a file or folder for a moment. */
const HELD = new Set(['EPERM', 'EBUSY', 'ENOTEMPTY', 'EACCES', 'EMFILE', 'ENFILE']);
const TRIES = 25;
const WAIT_MS = 200;

/**
 * Removes a test's temp folder. On Windows a file still open, or a folder some process still has as its working
 * folder (a child a test started, a virus scanner, the search indexer), can't be deleted, and a bare rmSync then
 * fails the run with EPERM (issue #268). rmSync's own maxRetries doesn't help: on Node 24 it gives up on EPERM at
 * once (measured 0 ms with a child sitting in the folder), so the retries are here, for up to 5 s. Close what the
 * test opened first: this is the net for what is let go a moment late.
 */
export function removeTemp(dir: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (e) {
      if (attempt >= TRIES || !HELD.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAIT_MS);
    }
  }
}
