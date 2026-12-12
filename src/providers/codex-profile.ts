// The permission profile every Codex session's thread runs under (issue #581, card 4 of #56; spike change 2 in
// docs/steps/codex-spike.md). A read-only sandbox alone reads anything on disk with no prompt (spike Q3), so a Codex
// session could have read Ledung's sign-in token and every project's secrets. The profile:
// - reads everywhere, so the session can work;
// - writes nothing by itself: a write in the project is asked of Ledung as an approval, as card 2 routes it
//   (sensitive paths to the person, grants, the manager), and happens once allowed;
// - denies Ledung's data folder (the sign-in token, the database), the hosts' sockets, the files of locked secrets,
//   other projects' locked folders (what a Codex job is kept from, codexDenied), the sign-in of Codex accounts (its own
//   sign-in file, other accounts' whole folders) and the project's files on its sensitive list. A Codex session can't
//   be asked about a read, so a sensitive file it must not read unasked is denied instead.
// Given in thread/start's (and thread/resume's) `config` and selected with `default_permissions`: naming it in the
// `permissions` field broke every turn, and a profile can't be combined with `sandbox` (spike Q3).
//
// A command the sandbox refuses leaves nothing in Codex's stream (spike change 3): Ledung can't show or log it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexDenied } from '../runners/codex-job.ts';
import { SECRET_FILE_PATTERN } from '../shared/secrets.ts';

/**
 * What a Codex session's transcript says at its start (spike change 3): the calls shown are the ones Codex reported, so
 * the page never suggests it saw every command.
 */
export const CODEX_UNSEEN_NOTE = "Codex runs its commands in its sandbox, which keeps Ledung's data folder and this project's sensitive files unread. A command the sandbox refuses is not reported by Codex, so it is not shown here: this session's calls are the ones Codex reported, not necessarily all it tried.";

/** What the transcript says when the search for sensitive files stopped early (self-check finding 2): no more is claimed. */
export const codexSearchCutNote = (max: number) => `This project folder has more than ${max.toLocaleString('en')} entries, so Ledung stopped searching it for the files on its sensitive list: a sensitive file past that point is not kept from this Codex session's commands.`;

/** The profile's name in Codex's config. */
export const SESSION_PROFILE = 'ledung_session';

/** Folders not searched for sensitive files: a repository's own store and installed packages (thousands of files each). */
const SKIPPED = new Set(['.git', 'node_modules']);
/** The most entries looked at in a project folder for sensitive files, so a start never hangs on a huge folder. */
export const MAX_ENTRIES = 50_000;

/**
 * The files and folders under `root` that the sensitive list's path patterns name, as the sensitive check reads a
 * file tool's path (the full path, case-insensitive), and every file Ledung's locked secrets are named like. A folder
 * that matches is denied whole and not searched further. A link is followed to where it points. `cut`: the search stopped at
 * MAX_ENTRIES, so files past it are not denied.
 */
export async function sensitiveFiles(root: string, pathPatterns: readonly string[], max = MAX_ENTRIES): Promise<{ paths: string[]; cut: boolean }> {
  const patterns = pathPatterns.flatMap((p) => {
    try {
      return [new RegExp(p, 'i')];
    } catch {
      return [];
    }
  });
  const named = (full: string) => SECRET_FILE_PATTERN.test(full) || patterns.some((re) => re.test(full));
  const paths: string[] = [];
  let seen = 0;
  const real = async (p: string) => fs.promises.realpath(p).catch(() => null);
  // Folders by their real path, each searched once: a link to a folder is searched where it points, since Codex's
  // sandbox checks the real path (self-check finding 3), and a link loop ends.
  const visited = new Set<string>();
  const dirs = [root];
  while (dirs.length) {
    const dir = dirs.shift()!;
    const at = await real(dir);
    if (!at || visited.has(at)) continue;
    visited.add(at);
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (++seen > max) return { paths, cut: true };
      const full = path.join(dir, e.name);
      const link = e.isSymbolicLink() ? await real(full) : null;
      if (named(full) || (link && named(link))) {
        // A link that matches is denied where it points too.
        paths.push(full, ...(link && link !== full ? [link] : []));
      } else if (SKIPPED.has(e.name)) {
        continue;
      } else if (e.isDirectory()) {
        dirs.push(full);
      } else if (link && (await fs.promises.stat(link).catch(() => null))?.isDirectory()) {
        dirs.push(link);
      }
    }
  }
  return { paths, cut: false };
}

/**
 * The Codex sign-in a session's commands are kept from: its own account's sign-in file (Codex itself reads it, outside
 * the sandbox) and every other account's folder. `own`: the session's CODEX_HOME, undefined for Codex's own (~/.codex),
 * which is another account's folder whenever the session has one of its own.
 */
export function codexHomesDenied(own: string | undefined, others: readonly string[] = [], home = os.homedir()): string[] {
  const codexOwn = path.join(home, '.codex');
  const ownHome = own ?? codexOwn;
  const other = [...others, ...(own && path.resolve(own) !== path.resolve(codexOwn) ? [codexOwn] : [])].filter((h) => path.resolve(h) !== path.resolve(ownHome));
  return [path.join(ownHome, 'auth.json'), ...other];
}

/** A path, and the same path with its folder's real path when that differs (on macOS /var is /private/var). */
function withReal(p: string): string[] {
  try {
    return [p, path.join(fs.realpathSync(path.dirname(p)), path.basename(p))];
  } catch {
    return [p];
  }
}

/** Everything a Codex session's commands are refused, without repeats. */
export function sessionDenied(o: { dataDir: string; lockedFolders: string[]; codexHome?: string; otherCodexHomes?: string[]; sensitive: string[] }): string[] {
  const own = [...codexHomesDenied(o.codexHome, o.otherCodexHomes), ...o.sensitive].flatMap(withReal);
  return [...new Set([...codexDenied(o.dataDir, o.lockedFolders), ...own])];
}

/** The profile's filesystem: everything readable, nothing writable, the denied paths neither. */
export function sessionFilesystem(denied: readonly string[]): Record<string, string> {
  const filesystem: Record<string, string> = { '/': 'read' };
  for (const d of denied) filesystem[d] = 'deny';
  return filesystem;
}

/** The profile as thread/start's and thread/resume's `config`, selected with default_permissions. */
export function sessionConfig(denied: readonly string[]): Record<string, unknown> {
  return { permissions: { [SESSION_PROFILE]: { filesystem: sessionFilesystem(denied) } }, default_permissions: SESSION_PROFILE };
}

/** The same profile as `codex sandbox -c` overrides, for the check that this computer's sandbox keeps it. */
export function sessionProfileArgs(denied: readonly string[]): string[] {
  const toml = (s: string) => JSON.stringify(s);
  const entries = Object.entries(sessionFilesystem(denied)).map(([k, v]) => `${toml(k)}=${toml(v)}`);
  return ['-c', `permissions.${SESSION_PROFILE}.filesystem={${entries.join(',')}}`, '-c', `default_permissions=${toml(SESSION_PROFILE)}`];
}
