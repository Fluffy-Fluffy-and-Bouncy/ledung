// Where a path leads, looked up once (issue #848). A session can change what is in its project, also while the next one
// starts. So what a start opens is a real path, found here one time with the links that led to it; that path is what is
// checked and opened. A link put there later is not followed: Windows' launcher refuses it, and macOS's sandbox goes by
// where a write really ends.
import os from 'node:os';
import path from 'node:path';
import { nativeWithin } from '../sessions/save-file.ts';
import { folderFs as fs, rethrowHeld } from '../platform/folder-fs.ts';

// A Mac's disk takes an accented letter written as one sign or as two for the same name.
const fold = (p: string) => (process.platform === 'darwin' ? p.normalize('NFC') : p).toLowerCase();
/** The same path, as text: neither is looked up again. */
export const sameText = (a: string, b: string) => fold(a) === fold(b);
/** `inner` is `outer` or in it, as text; both real paths. */
export const insideText = (outer: string, inner: string) => { const rel = path.relative(fold(outer), fold(inner)); return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)); };

const native = (p: string) => { try { return fs.realpathSync.native(p); } catch (e) { rethrowHeld(e); return null; } };

/**
 * Every link on the way, each by its own real place, those behind another link too, and where the path ends, there or not.
 * Also a junction that a session made: Windows writes its target in another form (`\??\Global\C:\…`), by which Node takes it
 * for a plain folder and its own realpath doesn't follow it; Windows' does. `known`: what an earlier call with it found.
 */
export function wayTo(p: string, known = new Map<string, string | null>()): { links: string[]; end: string } {
  const links: string[] = [];
  let at = '';
  let rest: string[] = [];
  const from = (q: string) => {
    const { root } = path.parse(q);
    // A letter can stand for a folder.
    at = native(root) ?? root;
    rest = [...q.slice(root.length).split(path.sep).filter(Boolean), ...rest];
  };
  from(path.resolve(p));
  while (rest.length) {
    let next = path.join(at, rest.shift()!);
    let target: string | null;
    try {
      target = fs.lstatSync(next).isSymbolicLink() ? fs.readlinkSync(next) : null;
    } catch (e) {
      rethrowHeld(e);
      return { links, end: path.join(next, ...rest) };
    }
    // Elsewhere a link always says that it is one.
    if (target === null && process.platform !== 'win32') { at = next; continue; }
    if (target === null) {
      const real = known.has(next) ? known.get(next)! : native(next);
      known.set(next, real);
      // Windows' short name of it, as `ADMINI~1`, is no link.
      if (real !== null && /~\d/.test(path.basename(next)) && sameText(path.dirname(real), at)) next = real;
      if (real === null || sameText(real, next)) { at = next; continue; }
      target = real;
    }
    if (links.push(next) > 40) throw new Error(`${p} goes through more links than Ledung follows`);
    from(path.resolve(at, target));
  }
  return { links, end: at };
}

/** The real path of a file or folder, as it is written on disk, and the links that led to it. Throws when one was put on the way meanwhile. */
export function settled(p: string): { links: string[]; real: string } {
  const { links, end } = wayTo(p);
  let real: string | null = null;
  const rest: string[] = [];
  for (let at = end; real === null && path.dirname(at) !== at; at = path.dirname(at)) {
    const there = native(at);
    if (there !== null) real = path.join(there, ...rest); else rest.unshift(path.basename(at));
  }
  if (real !== null && !sameText(real, end)) throw new Error(`${p} was changed while Ledung looked where it leads`);
  return { links, real: real ?? end };
}

/**
 * Whether a session can have put this link where it is: it lies in a folder sessions write in. On Windows they can't make
 * one to where they can't write, but can move one that is there. Not where the person's home is in the link's
 * own folder, as no session works in one that holds it; in the folders beside the home one can (Vibe works in no folder above).
 */
export function linkOfSession(link: string, folders: readonly string[], home = os.homedir()): boolean {
  const dir = path.dirname(link);
  return folders.some((f) => insideText(f, dir) || nativeWithin(f, dir)) && !nativeWithin(dir, home);
}

/** The real path of a folder a start is given. Throws when a session can have put a link on the way to it (linkOfSession), which would open what it leads to. */
export function givenFolder(p: string, folders: readonly string[]): string {
  const { links, real } = settled(p);
  const link = links.find((l) => linkOfSession(l, folders));
  if (link) throw new Error(`${link} is a link to ${wayTo(link).end}, in a folder where sessions can write. A session could have put it there, to be let in where it leads. If it is yours, give Ledung the folder it leads to instead`);
  return real;
}

/**
 * Whether `root`, a real path, is in one of the project's folders. The first of `own` is the one by which the project is
 * named, and is always looked at; an extra one matters when it has the session's. Throws as givenFolder does.
 */
export const inOwnFolders = (root: string, own: readonly string[], folders: readonly string[]): boolean =>
  own.filter((f, i) => i === 0 || insideText(settled(f).real, root)).map((f) => givenFolder(f, folders)).some((f) => insideText(f, root));

/** Throws when one of these is a link: git's data that a command replaced by one would open the folder it leads to, to the next session. The first is the session's folder. */
export function refuseLinks(open: readonly string[]): void {
  for (const p of open) {
    const { links, end } = wayTo(p);
    if (links.length) throw new Error(`${p}, which ${p === open[0] ? 'the session works' : 'commits write'} in, is a link to ${end}`);
  }
}
