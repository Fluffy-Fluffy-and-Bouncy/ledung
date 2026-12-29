// Where a path leads, looked up once (issue #848). On Windows a session can move a link that is in its project into the
// place of a folder, also while the next session starts. So what a start opens is a real path, found here one time with
// the links that led to it; that path is what is checked, and the launcher opens it only while it is no link itself.
import os from 'node:os';
import path from 'node:path';
import { nativeWithin } from '../sessions/save-file.ts';
import { folderFs as fs, rethrowHeld } from '../platform/folder-fs.ts';

/** The same path, as text: neither is looked up again. */
export const sameText = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** `inner` is `outer` or in it, as text; both real paths. */
export const insideText = (outer: string, inner: string) => { const rel = path.relative(outer.toLowerCase(), inner.toLowerCase()); return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)); };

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
 * Whether a session can have put this link where it is: it lies in a folder sessions work in. They can't make one to where
 * they can't write, as Windows refuses that, but can move one that is there. Not where the person's home is in the link's
 * own folder, as no session works in one that holds it; in the folders beside the home one can (Vibe works in no folder above).
 */
export function linkOfSession(link: string, folders: readonly string[], home = os.homedir()): boolean {
  const dir = path.dirname(link);
  return folders.some((f) => insideText(f, dir) || nativeWithin(f, dir)) && !nativeWithin(dir, home);
}
