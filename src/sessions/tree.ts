// The Files pane's folder tree (issue #225, a test feature): one folder of a session's folder per request,
// read-only, with the file viewer's rules (src/sessions/files.ts). Only inside the folder, on the native real
// path so links, junctions and Windows 8.3 short names can't lead out or hide a dot (#211, #219); dot- and
// $-names hidden at every level, not only for chats; folders holding settings and sign-ins left out; and
// node_modules and what .gitignore names shown greyed, never opened.
import path from 'node:path';
import { FileError, heldFileError } from './files.ts';
import type { TreeEntry, TreeListing } from '../shared/files-pane.ts';
import { gitRead } from './git-read.ts';
import { SECRET_RUNTIME_PATTERN } from '../shared/secrets.ts';
import { folderFs as fs, FolderHeldError, type FolderDirent } from '../platform/folder-fs.ts';

export type { TreeEntry, TreeListing };

/** At most this many names per folder; a larger folder says it was cut. */
export const TREE_MAX_ENTRIES = 1000;

export interface TreeRules {
  /** Folders whose contents are never listed, wherever they turn up (AppData, Library, Ledung's data folder). */
  refused: readonly string[];
  /**
   * For a chat: the browse roots, so a dot-folder above the chat's folder counts too (a chat started inside
   * .ssh lists nothing). Empty for a project's session, whose folder may itself be a worktree under .claude.
   */
  hiddenFrom: readonly string[];
}

const HEAVY = new Set(['node_modules']);
const hiddenName = (name: string) => name.startsWith('.') || name.startsWith('$');

/** The native real path (long names, case on disk), or null. The JS realpath keeps an 8.3 name as typed. */
function longName(p: string): string | null {
  try {
    return fs.realpathSync.native(p);
  } catch (e) {
    heldFileError(e);
    return null;
  }
}

/** Where a link in a listing leads; null, so left out, when that isn't there or never answers (a dead network drive). */
function linkTarget(p: string): string | null {
  try {
    return fs.realpathSync.native(p);
  } catch (e) {
    if (e instanceof FolderHeldError) heldFileError(e);
    return null;
  }
}

/** `real` relative to `root` when it is the root or inside it; null otherwise. path.relative ignores case on Windows. */
function within(root: string, real: string): string | null {
  const rel = path.relative(root, real);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)) ? rel : null;
}

/** Why the real path `real` (inside `realRoot`) is not listed, or null. */
function problem(realRoot: string, real: string, hiddenFrom: readonly string[], refused: string[]): string | null {
  const inside = within(realRoot, real);
  if (inside === null) return 'Only folders inside the session\'s folder can be listed.';
  if (inside.split(path.sep).some(hiddenName)) return 'Hidden folders and files (names starting with . or $) are not listed.';
  if (refused.some((r) => within(r, real) !== null)) return 'Folders where settings and sign-ins are kept are not listed.';
  // A running session's file of locked secrets, wherever its folder is (issue #468).
  if (SECRET_RUNTIME_PATTERN.test(real)) return 'Folders where settings and sign-ins are kept are not listed.';
  for (const at of hiddenFrom) {
    const rel = within(at, real);
    if (rel && rel.split(path.sep).some(hiddenName)) return 'Hidden folders and files (names starting with . or $) are not listed.';
  }
  return null;
}

/** The folder `rel` (relative to `root`, "" for the root) as a list of names, with the rules above. */
export async function listTree(root: string, rel: string, rules: TreeRules): Promise<TreeListing> {
  const realRoot = longName(root);
  if (!realRoot) throw new FileError(`The folder ${root} does not exist.`);
  // Resolved once, not for every name listed: each is a call to the file helpers (issue #840).
  const known = (folders: readonly string[]) => folders.map((r) => fs.realpathKnown(r)).filter((r): r is string => r !== null);
  const refused = known(rules.refused);
  const hiddenFrom = known(rules.hiddenFrom);
  // An absolute path outside the folder is refused as outside, as on Windows; stripping its leading
  // slash below would turn a POSIX one into a missing folder under the root instead (#233).
  if (path.isAbsolute(rel) && /[^\\/]/.test(rel) && within(realRoot, longName(rel) ?? path.resolve(rel)) === null) throw new FileError('Only folders inside the session\'s folder can be listed.');
  const wanted = rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const real = longName(path.resolve(realRoot, wanted));
  if (!real) throw new FileError(`There is no folder ${wanted} in the session's folder.`);
  const why = problem(realRoot, real, hiddenFrom, refused);
  if (why) throw new FileError(why);
  if (!fs.statSync(real).isDirectory()) throw new FileError(`${wanted} is a file, not a folder.`);

  let dirents: FolderDirent[];
  try {
    dirents = fs.readdirSync(real, { withFileTypes: true });
  } catch (e) {
    heldFileError(e);
    throw new FileError(`Can't read that folder: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
  }
  const at = within(realRoot, real)!.split(path.sep).filter(Boolean).join('/');
  const entries: TreeEntry[] = [];
  const targets: { d: FolderDirent; target: string }[] = [];
  for (const d of dirents) {
    if (hiddenName(d.name) || SECRET_RUNTIME_PATTERN.test(d.name)) continue;
    const full = path.join(real, d.name);
    // A link or junction is followed only to somewhere the same rules allow (Node reports a junction as a link).
    const target = d.isSymbolicLink() ? linkTarget(full) : full;
    if (target && !problem(realRoot, target, hiddenFrom, refused)) targets.push({ d, target });
  }
  const stats = fs.statManySync(real, targets.map((t) => t.target));
  for (const [i, { d }] of targets.entries()) {
    const st = stats[i];
    if (!st || (!st.isDirectory() && !st.isFile())) continue;
    const dir = st.isDirectory();
    const size = dir ? null : st.size;
    entries.push({ name: d.name, path: at ? `${at}/${d.name}` : d.name, dir, size, skipped: dir && HEAVY.has(d.name) ? 'heavy' : null });
  }
  entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) : a.dir ? -1 : 1));
  const truncated = entries.length > TREE_MAX_ENTRIES;
  const shown = entries.slice(0, TREE_MAX_ENTRIES);
  await markIgnored(real, shown);
  return { path: at, entries: shown, truncated };
}

/** Marks what .gitignore leaves out, by asking git in the folder itself; outside a repository nothing is marked. */
async function markIgnored(folder: string, entries: TreeEntry[]): Promise<void> {
  const ask = entries.filter((e) => !e.skipped);
  if (!ask.length) return;
  // A folder is asked with a trailing slash, so a pattern such as "dist/" matches it.
  const names = ask.map((e) => (e.dir ? `${e.name}/` : e.name));
  const r = await gitRead(folder, ['check-ignore', '--stdin', '-z'], { input: names.join('\0') + '\0', timeoutMs: 10000 });
  if (r.code !== 0) return; // 1: none ignored; 128: not a repository.
  const ignored = new Set(r.stdout.split('\0').filter(Boolean).map((n) => n.replace(/\/$/, '')));
  for (const e of ask) if (ignored.has(e.name)) e.skipped = 'ignored';
}
