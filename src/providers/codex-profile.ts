// The permission profile every Codex session's thread runs under (issue #581, card 4 of #56; spike change 2 in
// docs/steps/codex-spike.md). A read-only sandbox alone reads anything on disk with no prompt (spike Q3), so a Codex
// session could have read Ledung's sign-in token and every project's secrets. The profile:
// - reads everywhere, so the session can work;
// - writes nothing by itself: a write in the project is asked of Ledung as an approval, as card 2 routes it
//   (sensitive paths to the person, grants, the manager), and happens once allowed;
// - reaches the network, as a Claude session does (issue #641, SESSION_NETWORK);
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
import { codexDenied, codexRoot } from '../runners/codex-job.ts';
import { SECRET_FILE_PATTERN } from '../shared/secrets.ts';
import { folderFs, rethrowHeld, type FolderDirent } from '../platform/folder-fs.ts';

/**
 * What a Codex session's transcript says at its start (spike change 3): the calls shown are the ones Codex reported, so
 * the page never suggests it saw every command.
 */
export const CODEX_UNSEEN_NOTE = "Codex runs its commands in its sandbox, which keeps Ledung's data folder and this project's sensitive files unread. A command the sandbox refuses is not reported by Codex, so it is not shown here: this session's calls are the ones Codex reported, not necessarily all it tried.";

/** What the transcript says when the search for sensitive files stopped early (self-check finding 2): no more is claimed. */
export const codexSearchCutNote = (max: number) => `This project folder has more than ${max.toLocaleString('en')} entries, so Ledung stopped searching it for the files on its sensitive list: a sensitive file past that point is not kept from this Codex session's commands.`;

/**
 * What in a Codex sign-in folder would bring the person's own Codex setup into a session (issue #603, design choice D1
 * (a)): its config (MCP servers, hooks, a reviewer, a sandbox), its hooks and its execpolicy rules (`prefix_rule …
 * allow` runs a command without asking). A Codex job skips them with `--ignore-user-config --ignore-rules`;
 * `codex app-server` 0.175.0 and 0.177.4 take neither switch (it exits 2 on both), so a session whose folder holds one is refused.
 */
export const CODEX_USER_CONFIG = ['config.toml', 'hooks.json', 'rules'];

/** The sign-in folder a Codex started with `env` uses: CODEX_HOME, else Codex's own `~/.codex`. */
export function codexHomeOf(env: Record<string, string | undefined>, home = os.homedir()): string {
  return env.CODEX_HOME || path.join(home, '.codex');
}

/**
 * The files and folders of CODEX_USER_CONFIG that are in `home`, by their full paths. Not a config.toml that holds only
 * what Codex's own setup saves (codexSetupOnly): the mode of its Windows sandbox, which Codex saves when the person
 * sets that sandbox up (issue #626), with the display state and folder trust its interactive run saves beside it (#754).
 */
export function codexUserConfig(home: string): string[] {
  return CODEX_USER_CONFIG.map((f) => path.join(home, f)).filter((f) => fs.existsSync(f) && !(path.basename(f) === 'config.toml' && windowsSandboxOnly(f)));
}

/**
 * Whether a config.toml holds only what Codex's own setup saves (codexSetupOnly). Its name is from #626, when that was
 * the Windows sandbox's mode alone.
 */
export function windowsSandboxOnly(file: string): boolean {
  return codexSetupOnly(file) !== null;
}

/** A TOML key as written in a header or before `=`: bare, 'literal' or "basic"; null for any other form (a dotted one). */
function tomlKey(s: string): string | null {
  if (/^[A-Za-z0-9_-]+$/.test(s)) return s;
  if (/^'[^'\r\n]*'$/.test(s)) return s.slice(1, -1);
  if (/^"(?:[^"\\\r\n]|\\.)*"$/.test(s)) {
    try {
      return JSON.parse(s) as string;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * What a config.toml holds when it is only what Codex's own setup saves, or null when it is the person's own setup (or
 * can't be read). Accepted, besides blank lines and comments (issue #754, the file Codex wrote in the reporter's
 * Windows sandbox setup):
 * - the Windows sandbox's mode (#626): `[windows]` with only `sandbox` and `sandbox_private_desktop`, or those as
 *   `windows.<key>` at the top;
 * - display state: `[tui]` and `[tui.<name>]` tables of plain values, which only Codex's interactive screen reads, never
 *   the app-server a session runs in;
 * - folder trust: `[projects.<folder>]` with only `trust_level`. A trusted folder makes Codex load that project's own
 *   `.codex` config, hooks and rules (#754's check with a real Codex), so `trusted` lists them, and Ledung starts its
 *   sessions' Codex with each marked untrusted (untrustArgs).
 * Anything else (hooks, MCP servers, approvals, an unknown key or table, an inline table) is the person's own setup.
 */
export function codexSetupOnly(file: string): { trusted: string[] } | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const comment = String.raw`\s*(?:#.*)?$`;
  const sandbox = String.raw`\s*=\s*(?:"[a-z_]*"|true|false)${comment}`;
  const top = new RegExp(String.raw`^windows\.(?:sandbox|sandbox_private_desktop)${sandbox}`);
  const inWindows = new RegExp(String.raw`^(?:sandbox|sandbox_private_desktop)${sandbox}`);
  // A plain value: a string without quotes or escapes inside, a number, true or false.
  const plain = new RegExp(String.raw`^([A-Za-z0-9_-]+|"[^"\\\r\n]*"|'[^'\r\n]*')\s*=\s*(?:"[^"\\\r\n]*"|'[^'\r\n]*'|-?\d+(?:\.\d+)?|true|false)${comment}`);
  const trust = new RegExp(String.raw`^trust_level\s*=\s*(?:"(trusted|untrusted)"|'(trusted|untrusted)')${comment}`);
  const trusted: string[] = [];
  let table: { kind: 'top' | 'windows' | 'tui' } | { kind: 'project'; folder: string } = { kind: 'top' };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    // A header: [windows], [tui], [tui.<name>] or [projects.<folder>], the folder quoted as Codex writes it.
    const header = /^\[([^[\]]*|projects\.(?:'[^'\r\n]*'|"(?:[^"\\\r\n]|\\.)*"))\]\s*(?:#.*)?$/.exec(line);
    if (header) {
      const name = header[1]!.trim();
      const project = /^projects\.(.+)$/.exec(name);
      const folder = project ? tomlKey(project[1]!) : null;
      if (name === 'windows') table = { kind: 'windows' };
      else if (name === 'tui' || (/^tui\./.test(name) && tomlKey(name.slice(4)) !== null)) table = { kind: 'tui' };
      else if (folder) table = { kind: 'project', folder };
      else return null;
      continue;
    }
    if (table.kind === 'top' ? !top.test(line) : table.kind === 'windows' ? !inWindows.test(line) : table.kind === 'tui' ? !plain.test(line) : false) return null;
    if (table.kind === 'project') {
      const m = trust.exec(line);
      if (!m) return null;
      if ((m[1] ?? m[2]) === 'trusted' && !trusted.includes(table.folder)) trusted.push(table.folder);
    }
  }
  return { trusted };
}

/** The folders a config.toml in `home` trusts, when it is only Codex's own setup (codexSetupOnly); none otherwise. */
export function codexTrustedFolders(home: string): string[] {
  return codexSetupOnly(path.join(home, 'config.toml'))?.trusted ?? [];
}

/**
 * The app-server's `-c` flag that marks each of `folders` untrusted (issue #754), or none: a trusted folder would load
 * its project's own `.codex` config, MCP servers, hooks and rules into a session (#754's check with Codex 0.175.0: the
 * thread's model came from the project's config, its hook was listed and enabled), and with this flag none of them
 * load. The whole `projects` table in one flag: a dotted `projects."<folder>".trust_level` key was not applied.
 */
export function untrustArgs(folders: readonly string[]): string[] {
  if (!folders.length) return [];
  const toml = (s: string) => JSON.stringify(s);
  return ['-c', `projects={${folders.map((f) => `${toml(f)}={trust_level="untrusted"}`).join(',')}}`];
}

/** What a Codex session's transcript says when Ledung marked trusted folders untrusted for it (untrustArgs). */
export const untrustNote = (folders: readonly string[]) =>
  `Codex's config trusts ${folders.join(', ')}. Ledung marks ${folders.length > 1 ? 'them' : 'it'} untrusted for this session, so no project's own Codex config, hooks or rules load here; Codex's own trust is unchanged outside Ledung.`;

/** Why a session is refused when its sign-in folder holds the person's own Codex setup (codexUserConfig). */
export const userConfigRefusal = (home: string, found: readonly string[]) =>
  `Codex's own setup in its sign-in folder ${home} would apply to this session (${found.map((f) => path.basename(f)).join(', ')}), so Ledung did not start it: `
  + 'rules there can run commands without asking Ledung, and its config can add hooks, MCP servers or its own approvals reviewer. '
  + "Move them out of that folder, or give Ledung's Codex a sign-in folder of its own (\"codex\": {\"home\": \"<folder>\"} in Ledung's config, then sign in there).";

/**
 * A Codex start's refusal (issue #754): every problem its start could see, in one message, so the person fixes them in
 * one round. `resume`: the start was a resume of a thread, which works again once they are fixed; a new start that is
 * refused has no thread, so it can't be resumed (the reply to a message would say there is nothing to resume) and the
 * person starts a new session.
 */
export function codexStartRefusal(problems: readonly string[], resume: boolean): string {
  const then = resume ? 'resume this session' : "start a new Codex session: this one ended before Codex started, so it can't be resumed";
  if (problems.length === 1) return `${problems[0]} Then ${then}.`;
  return `Ledung found ${problems.length} problems with Codex on this computer. Fix them all, then ${then}.\n${problems.map((p, i) => `${i + 1}. ${p}`).join('\n')}`;
}

/** What #603's check showed on one system with one Codex version: `held` proven, `failed` it read the denied file. */
export type ApprovedRead = 'held' | 'failed';

/**
 * Where issue #603's proof ran with a real Codex (test/codex-approved-read.test.ts): a command the person allowed
 * still could not read a file the profile denies. By system, then by Codex version (issue #651: sessions run on a list
 * of versions, codex-versions.ts, and each is proven on its own). A system or version with no entry is unproven.
 * - macOS: 0.175.0 (#603, #606); 0.177.4 on magto-mini, on the head of #651's PR.
 * - Windows (issue #639): the same check, with a folder grant as the strongest approval there (issue #634): 0.175.0 on
 *   tubal-cain on the head of #639's PR, and with #648's; 0.177.4 on tubal-cain on the head of #648's PR (its Windows
 *   evidence, 2/2).
 */
export const APPROVED_READ: Partial<Record<NodeJS.Platform, Record<string, ApprovedRead>>> = {
  darwin: { '0.175.0': 'held', '0.177.4': 'held' },
  win32: { '0.175.0': 'held', '0.177.4': 'held' },
};

/** What #603's check showed on `platform` with Codex `version`; undefined: it has not run there. */
function approvedReadOf(proofs: typeof APPROVED_READ, platform: NodeJS.Platform, version: string | null): ApprovedRead | undefined {
  return version ? proofs[platform]?.[version] : undefined;
}

/** The Codex versions #603's check held with on `platform`. */
function heldVersions(proofs: typeof APPROVED_READ, platform: NodeJS.Platform): string[] {
  return Object.entries(proofs[platform] ?? {}).filter(([, r]) => r === 'held').map(([v]) => v);
}

const SYSTEM_NAMES: Partial<Record<NodeJS.Platform, string>> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

/** Why Codex sessions are refused on this system with this Codex version (approved commands read past the deny list), or null. */
export function approvedReadRefusal(platform: NodeJS.Platform, version: string | null, proofs = APPROVED_READ): string | null {
  return approvedReadOf(proofs, platform, version) === 'failed'
    ? `On ${SYSTEM_NAMES[platform] ?? platform}, Codex ${version} runs a command the person allowed outside Ledung's deny list (it read a file the list denies in Ledung's check), so Ledung does not start Codex sessions on this computer with this version.`
    : null;
}

/**
 * Why a Codex manager is refused on this system, or null (issue #606): a manager holds the most tools and has no
 * manager above it reading its commands, so it starts only where #603's check has shown that an approved command can't
 * read what the profile denies, with this Codex version (issue #651). A system or version that failed it, or where it has
 * not run, is refused, naming that check.
 */
export function approvedReadManagerRefusal(platform: NodeJS.Platform, version: string | null, proofs = APPROVED_READ): string | null {
  const read = approvedReadOf(proofs, platform, version);
  if (read === 'held') return null;
  const system = SYSTEM_NAMES[platform] ?? platform;
  // By version since #651: a version the record does not cover for this system keeps the manager off, as before.
  const held = heldVersions(proofs, platform);
  const state = read === 'failed' ? `failed there with Codex ${version}: an approved command read a file the list denies`
    : `has not passed on ${system} with Codex ${version ?? '(version not read)'} yet${held.length ? ` (it has with ${held.join(', ')})` : ''}`;
  return `A Codex manager starts only where Ledung's check that an approved command can't read a file its deny list denies (issue #603, test/codex-approved-read.test.ts) has passed; that check ${state}. Start the manager on Claude Code.`;
}

/**
 * What a Codex session's transcript says once, at its start (issue #603): that its approvals come to Ledung, and what
 * is known of approved commands and the deny list on this system.
 */
export function codexHoldsNote(reviewer: string, platform: NodeJS.Platform, version: string | null, proofs = APPROVED_READ): string {
  const system = SYSTEM_NAMES[platform] ?? platform;
  const where = (Object.keys(proofs) as NodeJS.Platform[]).filter((p) => heldVersions(proofs, p).length)
    .map((p) => `${SYSTEM_NAMES[p] ?? p} (${heldVersions(proofs, p).join(', ')})`).join(', ');
  const read = approvedReadOf(proofs, platform, version) === 'held'
    ? `On ${system} with Codex ${version} a command allowed here still can't read what the profile denies: Ledung's check with a real Codex showed it.`
    : `Whether a command allowed here can read what the profile denies has not been checked on ${system} with Codex ${version ?? '(version not read)'} yet: Ledung's check with a real Codex has run on ${where || 'no system'} only.`;
  return `Codex sends this session's approvals to Ledung (its reviewer is "${reviewer}", the person), never to a reviewer of its own. ${read}`;
}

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
  // A folder that stops answering midway ends the search with an error (issue #840), never with a shorter list.
  const real = async (p: string) => folderFs.promises.realpath(p).catch((e) => { rethrowHeld(e); return null; });
  // Folders by their real path, each searched once: a link to a folder is searched where it points, since Codex's
  // sandbox checks the real path (self-check finding 3), and a link loop ends.
  const visited = new Set<string>();
  const dirs = [root];
  while (dirs.length) {
    const dir = dirs.shift()!;
    const at = await real(dir);
    if (!at || visited.has(at)) continue;
    visited.add(at);
    let entries: FolderDirent[];
    try {
      entries = await folderFs.promises.readdir(dir, { withFileTypes: true });
    } catch (e) {
      rethrowHeld(e);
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
      } else if (link && (await folderFs.promises.stat(link).catch((e) => { rethrowHeld(e); return null; }))?.isDirectory()) {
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
  const folder = folderFs.realpathKnown(path.dirname(p), 'realpath');
  return folder === null ? [p] : [p, path.join(folder, path.basename(p))];
}

/**
 * The common credential stores in the person's home folder (Fluffy-Fluffy-and-Bouncy/Project-Ledung#503): SSH keys,
 * cloud and cluster sign-ins, GitHub's CLI and npm's. A Codex session's commands read the whole disk but the denied
 * paths, so these are denied by name. A tool that needs one (git over SSH, gh, npm with a token) can't read it in the
 * sandbox: it fails or goes on without it, and works only run outside the sandbox, which Codex asks for.
 * On Windows GitHub's CLI keeps its sign-in in the roaming app data folder instead.
 */
export function credentialStores(home = os.homedir(), platform: NodeJS.Platform = process.platform): string[] {
  return [
    path.join(home, '.ssh'), path.join(home, '.aws'), path.join(home, '.kube'), path.join(home, '.config', 'gh'), path.join(home, '.npmrc'),
    ...(platform === 'win32' ? [path.join(home, 'AppData', 'Roaming', 'GitHub CLI')] : []),
  ];
}

/** Everything a Codex session's commands are refused, without repeats. */
export function sessionDenied(o: { dataDir: string; lockedFolders: string[]; codexHome?: string; otherCodexHomes?: string[]; sensitive: string[]; home?: string }): string[] {
  const own = [...codexHomesDenied(o.codexHome, o.otherCodexHomes, o.home), ...credentialStores(o.home), ...o.sensitive].flatMap(withReal);
  return [...new Set([...codexDenied(o.dataDir, o.lockedFolders), ...own])];
}

/** The profile's filesystem: everything readable (`/`, on Windows `:root`, issue #626), nothing writable, the denied paths neither. */
export function sessionFilesystem(denied: readonly string[], platform: NodeJS.Platform = process.platform): Record<string, string> {
  const filesystem: Record<string, string> = { [codexRoot(platform)]: 'read' };
  for (const d of denied) filesystem[d] = 'deny';
  return filesystem;
}

/**
 * The profile's network: on, so every command a Codex session runs may use the network, as in a Claude session
 * (Martin, 2026-12-13 21:34, Ledung question #2526: "a — Every command, as for Claude sessions"; issue #641). A profile
 * that names no network keeps it restricted for every command, an allowed or escalated one too: a Codex manager's
 * `gh pr merge` that away mode allowed could not reach GitHub (#631's play check). What runs is still Ledung's to
 * decide: every session's sensitive commands pass Ledung's hook first (#631 for a manager's, a worker's since
 * Fluffy-Fluffy-and-Bouncy/Project-Ledung#503), and its writes its approvals.
 */
export const SESSION_NETWORK = { enabled: true } as const;

/**
 * The profile as thread/start's and thread/resume's `config`, selected with default_permissions. No Windows sandbox
 * mode: the app-server reads the one Codex saved in its sign-in folder once the person set it up, and asking for the
 * elevated one before that starts Codex's own administrator setup (windowsSandboxArgs, issue #626).
 */
export function sessionConfig(denied: readonly string[], platform: NodeJS.Platform = process.platform): Record<string, unknown> {
  return { permissions: { [SESSION_PROFILE]: { filesystem: sessionFilesystem(denied, platform), network: { ...SESSION_NETWORK } } }, default_permissions: SESSION_PROFILE };
}

/** The same profile as `codex sandbox -c` overrides, for the check that this computer's sandbox keeps it. */
export function sessionProfileArgs(denied: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  const toml = (s: string) => JSON.stringify(s);
  const entries = Object.entries(sessionFilesystem(denied, platform)).map(([k, v]) => `${toml(k)}=${toml(v)}`);
  return [
    '-c', `permissions.${SESSION_PROFILE}.filesystem={${entries.join(',')}}`,
    '-c', `permissions.${SESSION_PROFILE}.network={enabled=${SESSION_NETWORK.enabled}}`,
    '-c', `default_permissions=${toml(SESSION_PROFILE)}`,
  ];
}
