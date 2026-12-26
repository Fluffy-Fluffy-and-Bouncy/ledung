// What decides how Vibe, its hook and Ledung itself run, and so what no command of a Vibe session may change (issue
// #844, review of PR #849): a script the person allowed once could otherwise put its own program in the place of one
// that runs later, unseen, or outside the sandbox. The rule itself is in vibeProfile (vibe.ts).
import fs from 'node:fs';
import path from 'node:path';

/**
 * A path as it is written, again after each link on the way, and where it ends. The profile keeps the folders above a
 * protected path from being moved, and a link among them is one: so it can't be pointed elsewhere, while what else is in
 * the folder it leads to (`/var`, say) stays free.
 */
export function linkedPaths(p: string): string[] {
  const met = [path.resolve(p)];
  let todo = met[0]!.split('/').filter(Boolean);
  let at = '/';
  // As many links as macOS itself follows.
  while (todo.length && met.length <= 32) {
    const next = path.join(at, todo.shift()!);
    let to: string | null = null;
    try { to = fs.readlinkSync(next); } catch { /* Not a link, or not there. */ }
    if (to === null) { at = next; continue; }
    met.push(path.join(path.resolve(at, to), ...todo));
    todo = met.at(-1)!.split('/').filter(Boolean);
    at = '/';
  }
  return met;
}

/** The program at `<root>/bin/<name>`, the links to it, and what it loads from beside it: a Python's or a Node's own files. */
function withLibraries(program: string): string[] {
  const paths = linkedPaths(program);
  const root = path.dirname(path.dirname(paths.at(-1)!));
  // `Python` and `Resources` are those of a macOS framework. Not the root itself, which can be the person's home.
  return [...paths, ...['bin', 'lib', 'Python', 'Resources'].map((d) => path.join(root, d))];
}

/**
 * The virtual environment Vibe is installed in, the Python it runs on, and the links to both. Null when it isn't in one:
 * its own files could then be anywhere, so nothing says what to protect.
 */
export function vibeInstall(program: string): string[] | null {
  const paths = linkedPaths(program);
  const root = path.dirname(path.dirname(paths.at(-1)!));
  const python = path.join(root, 'bin', 'python');
  if (!fs.existsSync(path.join(root, 'pyvenv.cfg')) || !fs.existsSync(python)) return null;
  return [...paths, root, ...withLibraries(python)];
}

/**
 * Programs found by name: the shells, of which Vibe runs its commands in the first on the PATH whatever it is told, and
 * those Ledung starts itself, outside any sandbox.
 */
const BY_NAME = [
  'zsh', 'bash', 'sh', 'vibe-acp', 'node', 'npm', 'npx', 'ledung', 'git', 'gh', 'docker', 'claude', 'codex', 'ps', 'security', 'open', 'ioreg', 'nvidia-smi',
];

/** The PATH's folders by full path: a relative one would be looked for in the project, where every command can write. */
export const pathFolders = (PATH: string | undefined): string[] => [...new Set((PATH ?? '').split(':').filter((d) => path.isAbsolute(d)))];

/** Those names in every folder of the PATH, there or not, and what the ones that are there lead to. */
export function programsByName(PATH: string | undefined): string[] {
  return pathFolders(PATH).flatMap((d) => BY_NAME.map((n) => path.join(d, n))).flatMap((f) => {
    if (!fs.existsSync(f)) return [f];
    const paths = linkedPaths(f);
    // One that npm installed is a script among others of its package.
    const pkg = /^.*\/node_modules\/(@[^/]+\/)?[^/]+(?=\/)/.exec(paths.at(-1)!)?.[0];
    return [...paths, ...(pkg ? [pkg] : [])];
  });
}

/** Homebrew's programs load each other's libraries (its Node some twenty packages'), so those are protected together. */
export function homebrew(prefixes: readonly string[] = ['/opt/homebrew', '/usr/local']): string[] {
  return prefixes.filter((p) => fs.existsSync(path.join(p, 'Cellar'))).flatMap((p) => ['Cellar', 'opt', 'lib', 'etc', 'Frameworks'].map((d) => path.join(p, d)));
}

/** All of it for Vibe's program at this path, or null when its install can't be protected. */
export function vibeFixed(o: { program: string; node: string; PATH: string | undefined }): string[] | null {
  const install = vibeInstall(o.program);
  return install && [...new Set([...install, ...withLibraries(o.node), ...programsByName(o.PATH), ...homebrew()])];
}
