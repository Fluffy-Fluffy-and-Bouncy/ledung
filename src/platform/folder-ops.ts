// The file calls Ledung makes in folders that may stop answering (issue #840): project folders, their worktrees and a
// workflow's folder. One table, run in the file helper (folder-child.ts) for the core and in place where no helper was
// started (tests, the `ledung` command). Arguments and results are plain values, so both ways give the same.
import crypto from 'node:crypto';
import fs from 'node:fs';

/** What a stat gives across the process boundary: the fields Ledung reads, and what the thing is. */
export interface PlainStat { size: number; mtimeMs: number; mode: number; ino: number; kind: PlainKind }
export type PlainKind = 'file' | 'dir' | 'link' | 'other';
/** A file's size and its bytes from `start`, both from one open file, and which file that was: a path opened again may be another. */
export interface Part { size: number; bytes: Buffer; file: string }

const kindOf = (e: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }): PlainKind =>
  e.isSymbolicLink() ? 'link' : e.isDirectory() ? 'dir' : e.isFile() ? 'file' : 'other';
const plain = (s: fs.Stats): PlainStat => ({ size: s.size, mtimeMs: s.mtimeMs, mode: s.mode, ino: s.ino, kind: kindOf(s) });

/** The file's bytes from `start`, at most `length`: fewer at its end. */
function part(file: string, start: number, length: number): Part {
  const fd = fs.openSync(file, 'r');
  try {
    const { size, dev, ino, birthtimeMs } = fs.fstatSync(fd);
    const buf = Buffer.alloc(length);
    let got = 0;
    while (got < length) {
      const n = fs.readSync(fd, buf, got, length - got, start + got);
      if (n === 0) break;
      got += n;
    }
    return { size, bytes: buf.subarray(0, got), file: `${dev}:${ino}:${birthtimeMs}` };
  } finally {
    fs.closeSync(fd);
  }
}

/** A file's size and SHA-256, read a megabyte at a time, so a large one is never held whole (issue #159). */
function hash(file: string): { size: number; sha: string } {
  const h = crypto.createHash('sha256');
  const buf = Buffer.alloc(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  let size = 0;
  try {
    for (let n = fs.readSync(fd, buf); n > 0; n = fs.readSync(fd, buf)) {
      h.update(buf.subarray(0, n));
      size += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { size, sha: h.digest('hex') };
}

/**
 * Whether the folder answers: opened and its first name read, since macOS lets a stat through while it holds the
 * access that reads anything. An error is an answer too.
 */
function probe(folder: string): void {
  let dir: fs.Dir;
  try {
    dir = fs.opendirSync(folder);
  } catch {
    return;
  }
  try {
    dir.readSync();
  } catch {
    // It answered.
  } finally {
    dir.closeSync();
  }
}

export const OPS = {
  probe,
  realpath: (p: string): string => fs.realpathSync(p),
  realpathNative: (p: string): string => fs.realpathSync.native(p),
  exists: (p: string): boolean => fs.existsSync(p),
  diskType: (p: string): number => fs.statfsSync(p).type,
  stat: (p: string): PlainStat => plain(fs.statSync(p)),
  lstat: (p: string): PlainStat => plain(fs.lstatSync(p)),
  /** The stat of each file listed in `folder`, null where there is none: one call for a whole listing. */
  statMany: (_folder: string, files: string[]): (PlainStat | null)[] => files.map((f) => {
    try {
      return plain(fs.statSync(f));
    } catch {
      return null;
    }
  }),
  readFile: (p: string): Buffer => fs.readFileSync(p),
  part,
  hash,
  names: (p: string): string[] => fs.readdirSync(p),
  entries: (p: string): { name: string; kind: PlainKind }[] => fs.readdirSync(p, { withFileTypes: true }).map((e) => ({ name: e.name, kind: kindOf(e) })),
  readlink: (p: string): string => fs.readlinkSync(p),
  writeFile: (p: string, data: string | Uint8Array, opts: { flag?: string; mode?: number }): void => fs.writeFileSync(p, data, opts),
  appendFile: (p: string, data: string): void => fs.appendFileSync(p, data),
  mkdir: (p: string, opts: { recursive?: boolean; mode?: number }): void => { fs.mkdirSync(p, opts); },
  chmod: (p: string, mode: number): void => fs.chmodSync(p, mode),
  rm: (p: string, opts: { recursive?: boolean; force?: boolean }): void => fs.rmSync(p, opts),
  copyFile: (from: string, to: string, mode: number): void => fs.copyFileSync(from, to, mode),
  link: (from: string, to: string): void => fs.linkSync(from, to),
  rename: (from: string, to: string): void => fs.renameSync(from, to),
} as const;

export type Op = keyof typeof OPS;
export type OpArgs<K extends Op> = Parameters<(typeof OPS)[K]>;
export type OpResult<K extends Op> = ReturnType<(typeof OPS)[K]>;

/** Calls that change something: given longer (a large copy), and never made a second time. */
export const WRITES: ReadonlySet<Op> = new Set<Op>(['writeFile', 'appendFile', 'mkdir', 'chmod', 'rm', 'copyFile', 'link', 'rename']);

/** An fs error as plain values, for the way back from the helper. */
export interface PlainError { message: string; code?: string; errno?: number; syscall?: string; path?: string }

export type OpAnswer = { ok: true; value: unknown } | { ok: false; error: PlainError };

/** Runs one call; never throws. */
export function runOp(op: Op, args: unknown[]): OpAnswer {
  try {
    return { ok: true, value: (OPS[op] as (...a: unknown[]) => unknown)(...args) };
  } catch (e) {
    const x = e as NodeJS.ErrnoException;
    return { ok: false, error: { message: x.message, code: x.code, errno: x.errno, syscall: x.syscall, path: x.path } };
  }
}
