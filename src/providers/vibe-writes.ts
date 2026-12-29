// Where a Vibe session's commands may write (issue #844; Martin, 2026-12-26, Ledung question #3271: "a — Only where it
// works, and no hooks"): the project, the parts of its git data a commit needs and the temporary folder, besides the home
// folders Ledung gives it. In the project, what another program runs or obeys by itself is closed, as a command could
// otherwise leave something there that runs later outside the sandbox. The rules themselves are in vibeProfile (vibe.ts).
import os from 'node:os';
import path from 'node:path';
import { gitRead, runCapped } from '../sessions/git-read.ts';
import { nativeWithin } from '../sessions/save-file.ts';
import { FLOW_FOLDER } from '../shared/flow.ts';
import { folderFs as fs, rethrowHeld } from '../platform/folder-fs.ts';
import { linkedPaths } from './vibe-fixed.ts';
import { givenFolder, inOwnFolders, insideText, linkOfSession, refuseLinks, sameText, settled } from './vibe-way.ts';

export interface VibeWrites {
  /** The folders and files that may be written, by their real paths: vibeProfile and the launcher don't look them up again. */
  open: string[];
  /** What in them may not, there or not. */
  closed: string[];
  /** Folders that are there and take nothing new: git's of its submodules' data, where one could be put in place before git fetches it. */
  sealed: string[];
  /** The folder git keeps its worktrees' own data in: one can be added, none that is there changed or removed. */
  worktrees: string | null;
}

/**
 * What runs or is obeyed by itself when Claude Code, Codex or Ledung works in a folder: Claude Code's settings, with their
 * hooks, and the scripts kept for those; the servers it starts; all of Codex's; and the project's workflow, by which
 * Ledung starts sessions. Claude Code's skills, agents and commands stay open: a merge changes them often, and one
 * runs only when a session uses it.
 */
const SELF_RUN = ['.claude/settings.json', '.claude/settings.local.json', '.claude/hooks', '.mcp.json', '.codex', FLOW_FOLDER];

/**
 * Git's settings and hooks in its folder. `commondir` names another folder to take both from; `remotes` and `branches` are
 * the old places for a remote's address, still read: a push to a repository on this Mac runs that one's hooks.
 */
const GIT_OWN = ['config', 'config.worktree', 'hooks', 'commondir', 'remotes', 'branches'];

/** What a commit and a new branch in a worktree change in the main clone's git folder. */
const GIT_SHARED = ['worktrees', 'objects', 'refs', 'logs', 'packed-refs', 'packed-refs.lock', 'packed-refs.new'];

/** The names in `closed` that repeat in every folder of a kind: vibeProfile writes them once for all of those folders. */
export const CLOSED_NAMES: readonly string[] = [...SELF_RUN, 'HEAD', '.git', ...GIT_OWN, 'modules'];
/** And of the folders those are in. */
export const CLOSED_ABOVE: readonly string[] = [...new Set(SELF_RUN.filter((f) => f.includes('/')).map((f) => f.split('/')[0]!))];

const text = (f: string) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const isFolder = (f: string) => { try { return fs.statSync(f).isDirectory(); } catch { return false; } };

interface GitFolders { link: string; own: string; shared: string }

/** What `.git` in this folder names, there or not: git's folder for it, and the one that has its settings and hooks. */
function gitAt(at: string): GitFolders | null {
  const link = path.join(at, '.git');
  const named = /^gitdir: (.+?)\r?\n?$/.exec(text(link) ?? '')?.[1];
  const own = isFolder(link) ? link : named ? path.resolve(at, named) : null;
  return own ? { link, own, shared: sharedOf(own) } : null;
}

/** The same folders by their real paths. From here on these are what is checked, closed and opened, wherever a link leads later. */
function settledGit(git: GitFolders): GitFolders {
  const real = settled(git.own).real;
  const own = sameText(real, git.link) ? git.link : real;
  const shared = settled(sharedOf(own)).real;
  return { link: git.link, own, shared: sameText(shared, own) ? own : shared };
}

const sharedOf = (own: string) => path.resolve(own, text(path.join(own, 'commondir'))?.trim() || '.');

/**
 * The project's git folder and the one its worktrees share, found as git does, from the project up; null: no repository.
 * `passed`: the first `.git` on the way that is there and was not taken, as one that lost its HEAD. Its folders are
 * real paths, and `cwd` must be one.
 */
export function gitAbove(cwd: string): { git: GitFolders | null; passed: string | null } {
  let passed: string | null = null;
  for (let at = path.resolve(cwd); ; at = path.dirname(at)) {
    const git = gitAt(at);
    if (git && fs.existsSync(path.join(git.own, 'HEAD')) && isFolder(path.join(git.shared, 'objects')) && isFolder(path.join(git.shared, 'refs'))) return { git: settledGit(git), passed };
    if (passed === null && isNamed(path.join(at, '.git'))) passed = path.join(at, '.git');
    if (path.dirname(at) === at) return { git: null, passed };
  }
}

/** Whether there is something of this name, a link to nothing included; also where it can't be told. */
const isNamed = (f: string) => { try { fs.lstatSync(f); return true; } catch (e) { return !['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? ''); } };

/** `core.worktree` in a settings file of git's, as git writes it; null: not there. Read wrong, it names no folder that is there. */
function workTreeIn(settings: string | null): string | null {
  let found: string | null = null;
  let core = false;
  for (const line of (settings ?? '').split('\n').map((l) => l.trim())) {
    if (line.startsWith('[')) core = /^\[core\]/i.test(line);
    const value = core && /^worktree\s*=\s*(.*)$/i.exec(line)?.[1];
    if (value) found = value.replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1');
  }
  return found;
}

/**
 * Whether git's data for a folder names that folder too, so that its `.git` is no pointer someone put there: what a session
 * may write in is never by itself a reason to open, or count as the project, what it names (issue #848). Four forms are:
 * a real `.git` folder, that is its own data; a worktree's file, by the entry the clone has of it; a submodule's, by the
 * folder in the data's settings; and a file for data straight beside it. `git` has real paths. The path git's data has for
 * the folder counts only when no session can have made it lead there: an entry that is left of a worktree that is gone
 * names a place where one could put a link (`folders`: those sessions write in).
 */
export function gitNamesBack(git: GitFolders, folders: readonly string[]): boolean {
  let link;
  try { link = fs.lstatSync(git.link); } catch (e) { rethrowHeld(e); return false; }
  const { own, shared } = git;
  const whole = sameText(own, shared);
  // Only a `commondir` file in it, which git never puts there, leads elsewhere.
  if (link.isDirectory()) return whole && sameText(own, git.link);
  if (!link.isFile()) return false;
  const { links, real: top } = settled(path.dirname(git.link));
  if (links.length) return false;
  const leads = (named: string, to: string) => { const way = settled(path.resolve(own, named)); return sameText(way.real, to) && !way.links.some((l) => linkOfSession(l, folders)); };
  if (!whole) {
    const entry = text(path.join(own, 'gitdir'))?.trim();
    return !!entry && sameText(path.dirname(own), path.join(shared, 'worktrees')) && leads(entry, path.join(top, '.git'));
  }
  if (sameText(path.dirname(own), top)) return true;
  // In the second one once a submodule has settings of its own for each worktree.
  return ['config', 'config.worktree'].some((f) => { const at = workTreeIn(text(path.join(own, f))); return at !== null && leads(at, top); });
}

/**
 * What a start finds of git's data can be a session's work (docs/decisions.md, 2026-12-26), so it counts only where git's
 * data agrees. Throws unless git's data is the project's: in it, or naming it back.
 */
function refusePlanted(cwd: string, { git, passed }: ReturnType<typeof gitAbove>, folders: readonly string[]): void {
  if (!git) return;
  const see = `A session could have made it so, to be let into another repository. Look at it, and see "Vibe on ${process.platform === 'win32' ? 'Windows' : 'a Mac'}" in Ledung's README`;
  if (passed) throw new Error(`${passed} is there, but is no git repository (any more), so git's data in ${git.shared} would be opened in its place. ${see}`);
  if ([git.own, git.shared].every((d) => insideText(cwd, d)) || gitNamesBack(git, folders)) return;
  const file = !sameText(git.own, git.shared) && git.own === git.link ? path.join(git.own, 'commondir') : git.link;
  throw new Error(`${file} says that git's data of this folder is in ${file === git.link ? git.own : git.shared}, and that does not name this folder. ${see}`);
}

interface Named {
  /** The files the settings are in. */
  files: string[];
  /** Those they include, there or not, now or on some branch only. */
  includes: string[];
  /** The hooks folders they name, and the template a new repository's hooks and settings are copied from. */
  hooks: string[];
}

/** What git's settings name, as `git config <args>` in `cwd` says it; `failed` when git can't read them. `top`: where the hooks run. */
async function gitSays(cwd: string, args: readonly string[], top: string, home: string): Promise<Named | { failed: string }> {
  const r = await gitRead(cwd, [...args, '--list', '--show-origin', '-z']);
  // With no git on this computer nothing is obeyed; otherwise, nothing said at all is not an answer: git may still obey what it holds.
  if (r.code === null && /\bENOENT\b/.test(r.stderr)) return { failed: r.stderr };
  if (r.code === null || r.truncated) throw new Error(notSaid(cwd, r.stderr));
  if (r.code !== 0) return { failed: r.stderr };
  const out: Named = { files: [], includes: [], hooks: [] };
  const parts = r.stdout.split('\0');
  const full = (from: string, p: string) => path.resolve(from, p.replace(/^~(?=\/)/, home));
  for (let i = 0; i + 1 < parts.length; i += 2) {
    // The rest are gitRead's own switches.
    if (!parts[i]!.startsWith('file:')) continue;
    const file = path.resolve(cwd, parts[i]!.slice('file:'.length));
    const [key = '', ...value] = parts[i + 1]!.split('\n');
    out.files.push(file);
    if (/^include(if\..*)?\.path$/i.test(key)) out.includes.push(full(path.dirname(file), value.join('\n')));
    if (/^(core\.hookspath|init\.templatedir)$/.test(key) && value.join('\n')) out.hooks.push(full(top, value.join('\n')));
  }
  return out;
}

/** What the person reads this computer called. */
const HERE = process.platform === 'win32' ? 'PC' : 'Mac';

const notSaid = (cwd: string, why: string) => `git did not say which settings and hooks ${cwd} uses${why.trim() ? ` (${why.trim().slice(0, 300)})` : ''}`;

/**
 * The files git reads settings from in a repository, those they include, and the hooks folders they name, there or not.
 * Also what a file names that git reads only on another branch. Throws when git doesn't say, for the project's own
 * repository: a hooks folder in the project would then stay open unseen. For another one in it (`git` given) the files
 * are then read one by one: one git can't read is closed as it is, and so names nothing later either. With no repository
 * (null) only the person's own settings count, asked for from outside every one; git that can't read those does nothing.
 */
async function gitNamed(cwd: string, top: string, home: string, git?: { own: string; shared: string } | null): Promise<string[]> {
  const all: Named = { files: [], includes: [], hooks: [] };
  const add = (n: Named) => { for (const k of ['files', 'includes', 'hooks'] as const) all[k].push(...n[k]); };
  const said = await gitSays(git === null ? path.parse(top).root : top, [...(git ? ['--git-dir', git.own] : []), 'config'], top, home);
  const toRead: string[] = [];
  if (!('failed' in said)) add(said);
  else if (git === undefined) throw new Error(notSaid('this project', said.failed));
  else if (git) toRead.push(path.join(git.shared, 'config'), path.join(git.own, 'config.worktree'));
  const read = new Set(all.files);
  toRead.push(...all.includes);
  for (let f = toRead.shift(); f !== undefined; f = toRead.shift()) {
    if (read.has(f)) continue;
    read.add(f);
    if (!fs.existsSync(f)) continue;
    // From outside every repository: in one, git reads that one's settings first, and fails with them.
    const more = await gitSays(path.parse(f).root, ['config', '--no-includes', '--file', f], top, home);
    if ('failed' in more) continue;
    add(more);
    toRead.push(...more.includes);
  }
  const holds = (d: string) => nativeWithin(d, cwd);
  for (const h of all.hooks) if (holds(h)) throw new Error(`its git hooks are kept in ${h}, which holds the project itself (git's core.hooksPath or init.templateDir)`);
  return [
    ...all.files, ...all.includes,
    // Husky's folder is `_`, whose hooks run those beside it.
    ...all.hooks.map((h) => (path.basename(h) === '_' && !nativeWithin(path.dirname(h), top) && !holds(path.dirname(h)) ? path.dirname(h) : h)),
  ];
}

/** How long the search of the project may take, and what it may print. */
const FIND_MS = 120_000;
const FIND_BYTES = 32 * 1024 * 1024;

/**
 * Where in the project's folders there is something Claude Code, Codex, git or Ledung reads by itself when someone works
 * there: a `.git` (a worktree, a submodule, another repository), a repository without one, or settings. macOS's own `find`
 * does it, as a project can have hundreds of thousands of files. Not in installed packages, which are remade as a whole.
 */
async function placesIn(cwd: string): Promise<{ tops: string[]; bare: string[]; settings: string[]; unread: string[] }> {
  // Started for that folder, so it would wait for it (issue #840).
  await fs.answers(cwd);
  if (process.platform === 'win32') return placed(await walked(cwd));
  const names = ['.claude', '.mcp.json', '.codex', '.ledung', 'HEAD'].flatMap((n) => ['-o', '-iname', n]);
  const r = await runCapped('/usr/bin/find', [`${cwd}/.`, '-iname', 'node_modules', '-prune', '-o', '(', '-iname', '.git', '-prune', ...names, ')', '-print0'], { cwd: '/', env: { LC_ALL: 'C' }, timeoutMs: FIND_MS, maxBytes: FIND_BYTES, maxErrorBytes: FIND_BYTES });
  if (r.code === null || r.truncated || r.stderr.length >= FIND_BYTES) throw new Error(`Ledung could not search all of ${cwd} for git folders and settings in ${FIND_MS / 60_000} minutes`);
  // One that went away meanwhile is no matter; anything else it says is a folder that would stay open unseen.
  const errors = r.stderr.split('\n').filter((l) => l && !/^find: .+: (No such file or directory|Not a directory)$/.test(l)).map((l) => /^find: (.+): (?:Permission denied|Operation not permitted)$/.exec(l)?.[1] ?? l);
  const lost = errors.find((l) => !l.startsWith('/'));
  if (lost !== undefined) throw new Error(`Ledung could not search all of ${cwd} for git folders and settings (${lost.slice(0, 300)})`);
  // A folder nobody may read now can be opened by a command, with what is in it.
  return placed({ found: r.stdout.split('\0').filter(Boolean).map((f) => path.resolve(f)), unread: errors.map((f) => path.resolve(f)) });
}

interface Found { found: string[]; unread: string[] }

/** The same search without `find`, which Windows has not: never through a link, whose target takes no rule from here. */
async function walked(cwd: string): Promise<Found> {
  const out: Found = { found: [], unread: [] };
  const until = Date.now() + FIND_MS;
  let level = [path.resolve(cwd)];
  while (level.length) {
    const next: string[] = [];
    await each(level, async (dir) => {
      if (Date.now() > until) throw new Error(`Ledung could not search all of ${cwd} for git folders and settings in ${FIND_MS / 60_000} minutes`);
      let entries;
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch (e) {
        rethrowHeld(e);
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'EPERM' || code === 'EACCES') out.unread.push(dir);
        else if (code !== 'ENOENT' && code !== 'ENOTDIR') throw new Error(`Ledung could not search all of ${cwd} for git folders and settings (${(e as Error).message.slice(0, 300)})`);
        return;
      }
      for (const e of entries) {
        const name = e.name.toLowerCase();
        if (name === 'node_modules') continue;
        const at = path.join(dir, e.name);
        if (PLACE_NAMES.includes(name)) out.found.push(at);
        if (name !== '.git' && e.isDirectory()) next.push(at);
      }
    });
    level = next;
  }
  return out;
}
const PLACE_NAMES = ['.git', '.claude', '.mcp.json', '.codex', '.ledung', 'head'];

function placed({ found, unread }: Found): { tops: string[]; bare: string[]; settings: string[]; unread: string[] } {
  const at = (name: RegExp) => [...new Set(found.filter((f) => name.test(path.basename(f))).map((f) => path.dirname(f)))];
  return {
    tops: at(/^\.git$/i), settings: at(/^\.(claude|mcp\.json|codex|ledung)$/i),
    bare: at(/^HEAD$/i).filter((d) => isFolder(path.join(d, 'objects')) && isFolder(path.join(d, 'refs'))),
    unread,
  };
}

/** The git folders kept inside one: its submodules' (theirs too), its worktrees' own, and those worktrees' submodules'. */
async function gitFoldersIn(git: string, met = new Set<string>()): Promise<string[]> {
  const folders = async (d: string) => (await fs.promises.readdir(d, { withFileTypes: true }).catch((e: unknown) => { rethrowHeld(e); return []; })).map((e) => path.join(d, e.name)).filter(isFolder);
  const isFile = (f: string) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
  const out: string[] = [];
  // A submodule's name can have folders in it.
  const submodules = async (d: string): Promise<void> => {
    for (const f of await folders(d)) {
      const real = fs.realpathSync(f);
      if (met.has(real)) continue;
      met.add(real);
      if (isFile(path.join(f, 'HEAD')) || isFile(path.join(f, 'config'))) out.push(f, ...await gitFoldersIn(f, met));
      else await submodules(f);
    }
  };
  await submodules(path.join(git, 'modules'));
  for (const w of await folders(path.join(git, 'worktrees'))) {
    out.push(w);
    await submodules(path.join(w, 'modules'));
  }
  return out;
}

/** Where git keeps its submodules' data in this folder of its own: closed as a whole when there is none, else open only in what is there. `data`: each one's. */
async function modulesIn(git: string): Promise<Pick<VibeWrites, 'closed' | 'sealed'> & { data: string[] }> {
  const modules = path.join(git, 'modules');
  if (!isFolder(modules)) return { closed: [modules], sealed: [], data: [] };
  const sealed: string[] = [];
  const data: string[] = [];
  const look = async (d: string): Promise<void> => {
    if (sealed.includes(d)) return;
    sealed.push(d);
    for (const e of await fs.promises.readdir(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      // A submodule's name can have folders in it; a submodule's own data ends the search.
      if (!e.isDirectory()) continue;
      if (['HEAD', 'config'].some((n) => fs.existsSync(path.join(f, n)))) data.push(f);
      else await look(f);
    }
  };
  await look(modules);
  return { closed: [], sealed, data };
}

/** What a repository's index may print: a line for each of its files. */
const INDEX_BYTES = 256 * 1024 * 1024;

/**
 * The submodules git has in the index of the repository at `top`, checked out or not: each is a folder git works in when
 * someone runs it at the top. None when git can't read that repository, and so can't work there either; for the project's
 * own (`must`) it throws then.
 */
async function submodulesAt(top: string, must: boolean): Promise<string[]> {
  const git = gitAt(top);
  if (!git) return [];
  const r = await gitRead(top, ['--git-dir', git.own, 'ls-files', '--stage', '-z', '--full-name', '--', ':/'], { maxBytes: INDEX_BYTES, timeoutMs: 60_000 });
  if (r.code === null || r.truncated || (must && r.code !== 0)) throw new Error(`git did not say which submodules ${top} has${r.stderr.trim() ? ` (${r.stderr.trim().slice(0, 300)})` : ''}`);
  if (r.code !== 0) return [];
  return [...new Set(r.stdout.split('\0').filter((l) => l.startsWith('160000 ')).map((l) => path.join(top, l.slice(l.indexOf('\t') + 1))))];
}

/** Runs `f` on each, a few at a time. */
async function each<T>(list: readonly T[], f: (x: T) => Promise<void>): Promise<void> {
  const left = [...list];
  await Promise.all(Array.from({ length: 8 }, async () => { for (let x = left.shift(); x !== undefined; x = left.shift()) await f(x); }));
}

/**
 * The same settings and hooks elsewhere in the project, as they are at the start: of its submodules, of the worktrees and
 * other repositories in it, and in every folder that has some for Claude Code, Codex or Ledung. What a session makes
 * itself, a worktree or a clone, stays open, as git could make none otherwise (Martin, 2026-12-26, Ledung question #3272:
 * "a — Leave new ones open, and say so").
 */
async function closedElsewhere(cwd: string, git: { link: string; own: string; shared: string } | null, home: string, folders: readonly string[]): Promise<Pick<VibeWrites, 'closed' | 'sealed'>> {
  const { tops, bare, settings, unread } = await placesIn(cwd);
  const empty: string[] = [];
  const met = new Set(tops);
  const own = git && path.dirname(git.link);
  for (let next = [...new Set([...tops, ...(own ? [own] : [])])]; next.length; ) {
    const more: string[] = [];
    await each(next, async (top) => {
      for (const at of await submodulesAt(top, top === own)) {
        if (met.has(at)) continue;
        met.add(at);
        // One the search leaves out, in `node_modules`; one with files and no `.git`; and one that isn't checked out, closed
        // as a whole: nobody works in it, and what is put in it stays when git checks it out.
        if (fs.existsSync(path.join(at, '.git'))) { tops.push(at); more.push(at); }
        else empty.push(isFolder(at) && fs.readdirSync(at).length ? path.join(at, '.git') : at);
      }
    });
    next = more;
  }
  const sealed: string[] = [];
  const closed = [...unread, ...empty, ...[...tops, ...settings].flatMap((d) => [...SELF_RUN, 'HEAD'].map((f) => path.join(d, f)))];
  const repositories: { top: string; own: string }[] = bare.map((d) => ({ top: d, own: d }));
  for (const top of tops) {
    const at = gitAt(top);
    // A file, which names the folder to take all of it from; or a folder git doesn't take for one yet.
    if (!at || at.own !== at.link || !fs.existsSync(path.join(at.own, 'HEAD'))) closed.push(path.join(top, '.git'));
    if (at) repositories.push({ top, own: at.own });
  }
  const known = new Set(repositories.map((r) => r.own));
  const inside = new Set<string>();
  for (const g of new Set([...(git ? [git.shared] : []), ...repositories.map((r) => sharedOf(r.own))])) for (const f of await gitFoldersIn(g)) inside.add(f);
  // Only where that data names the folder: a file made elsewhere is no checkout.
  const checkedOut = (top: string) => { const at = gitAt(top); return !at || gitNamesBack(settledGit(at), folders); };
  const used = repositories.filter((r) => r.top !== r.own && checkedOut(r.top)).flatMap((r) => [r.own, sharedOf(r.own)]);
  // By real path, each looked up once: comparing every one with every other held up all of Ledung for seconds.
  const real = (f: string) => { try { return fs.realpathSync.native(f); } catch { return f; } };
  const inUse = new Set(used.map(real));
  for (const d of new Set([...(git ? [git.own, git.shared] : []), ...inside, ...repositories.flatMap((r) => [r.own, sharedOf(r.own)])])) {
    const m = await modulesIn(d);
    // One that isn't checked out is closed as a whole: nobody commits in it, and git would take up a repository put inside it
    // for another submodule. In one that is, a commit writes, so that stays open and the README says so.
    closed.push(...m.closed, ...m.data.filter((f) => !inUse.has(real(f))));
    sealed.push(...m.sealed);
  }
  repositories.push(...[...inside].filter((f) => !known.has(f)).map((f) => ({ top: f, own: f })));
  await each(repositories, async ({ top, own }) => {
    const shared = sharedOf(own);
    closed.push(...[own, shared].flatMap((d) => GIT_OWN.map((f) => path.join(d, f))), ...await gitNamed(cwd, top, home, { own, shared }));
  });
  return { closed, sealed };
}

/** The temporary folders a command uses: the one it is told of, and `/tmp`, which zsh and many tools use whatever they are told. */
export const temporary = (home = os.homedir(), tmp = os.tmpdir()): string[] =>
  // Windows' own is not among them: a session has one of Ledung's (vibe-windows.ts).
  process.platform === 'win32' ? [] : [...new Set([tmp, '/tmp'])].filter((d) => path.isAbsolute(d) && !nativeWithin(d, home));

/**
 * Whether the disk this folder is on, there or not yet, has macOS's own format, as the one macOS starts from always has. On
 * another, a name can be written in ways the sandbox doesn't know for the same: in the older HFS+ one with an invisible
 * letter in it, which made every closed file there.
 */
function onMacDisk(folder: string): boolean {
  let at = path.resolve(folder);
  while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  return process.platform !== 'darwin' || fs.diskTypeSync(at) === fs.diskTypeSync('/');
}

/**
 * Where a session in `cwd` may write. `kept`: other folders in which a name is closed. `named`: files of the person's own config that say what other sessions run, which may
 * be in the project. `folders`: other folders sessions may have written in. `own`: the project's, which the session's
 * must be in (on Windows writeWindowsPlan looks at those). The first of `open` is the real path of `cwd`, by which everything else is found, so that a link put in its place meanwhile changes nothing. Throws, in words that follow "because", when it can't be told or nothing would be left closed.
 */
export async function vibeWrites(o: { cwd: string; named?: readonly string[]; kept?: readonly string[]; folders?: readonly string[]; own?: readonly string[]; home?: string; tmp?: string }): Promise<VibeWrites> {
  const home = o.home ?? os.homedir();
  if (nativeWithin(o.cwd, home)) throw new Error(`your whole home folder is in the project, and with it what your ${HERE} starts by itself`);
  await fs.answers(o.cwd);
  const windows = process.platform === 'win32';
  // Every session writes in the temporary folders too.
  const shared = [...o.folders ?? [], ...temporary(home, o.tmp)];
  const cwd = windows ? settled(o.cwd).real : givenFolder(o.cwd, shared);
  if (!windows && o.own && !inOwnFolders(cwd, o.own, shared)) throw new Error(`${o.cwd} leads outside the project's folders`);
  const folders = [cwd, ...shared];
  const found = gitAbove(cwd);
  refusePlanted(cwd, found, folders);
  const { git } = found;
  const other = [cwd, ...(git ? [git.shared] : []), ...o.kept ?? []].find((d) => !onMacDisk(d));
  if (other !== undefined) throw new Error(`${other} is on a disk that isn't in macOS's own format (APFS), where its sandbox can't keep a file closed by its name`);
  // From where the hooks run, for a hooks folder named from there.
  const settings = await (git ? gitNamed(cwd, path.dirname(git.link), home) : gitNamed(cwd, path.resolve(cwd), home, null));
  const elsewhere = await closedElsewhere(path.resolve(cwd), git, home, folders);
  const closed = [
    ...SELF_RUN.map((f) => path.join(cwd, f)),
    // git takes a folder that has this file, `objects` and `refs` for a repository, with the settings in its `config`, once
    // `.git` is broken or gone.
    path.join(cwd, 'HEAD'),
    // With no repository here, or one that begins in a folder above, one that is made would bring its own settings.
    ...(git?.link === path.join(path.resolve(cwd), '.git') ? [] : [path.join(cwd, '.git')]),
    // The `.git` that is a file names the folder to take all of it from.
    ...(git && git.link !== git.own ? [git.link] : []),
    ...(git ? [git.own, git.shared].flatMap((d) => GIT_OWN.filter((f) => f !== 'commondir' || d === git.shared).map((f) => path.join(d, f))) : []),
    // The person's own, which git takes up once they are there: the folder can be a link into the project.
    path.join(home, '.gitconfig'), path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'git', 'config'),
    ...settings, ...(o.named ?? []), ...elsewhere.closed,
  ];
  const gits = !git ? [] : git.own === git.shared ? [git.own] : GIT_SHARED.map((f) => path.join(git.shared, f));
  if (!windows) refuseLinks([cwd, ...gits]);
  return {
    // `/tmp` is macOS's own link, which vibeProfile knows.
    open: [cwd, ...temporary(home, o.tmp).map((d) => (d === '/tmp' ? d : givenFolder(d, shared))), ...gits],
    closed: [...new Set(closed.flatMap(linkedPaths))],
    sealed: [...new Set(elsewhere.sealed.flatMap(linkedPaths))],
    worktrees: git && path.join(git.shared, 'worktrees'),
  };
}

/** What the agent is told of it, with its instructions. */
export const VIBE_WRITES_TOLD = [
  "macOS's sandbox around this session decides where you and your commands can write: in the project folder, in the parts of its git data that commits and branches need, in `$HOME` (a folder of Ledung's for this project's commands, not the person's) and in the temporary folder.",
  "- In the project these are closed: `.claude/settings.json`, `.claude/settings.local.json`, `.claude/hooks`, `.mcp.json`, `.codex`, `.ledung/workflow`, git's hooks and git's settings (`git config`, `git remote add`, `git push -u`, `git init`, `git submodule update`). So are the same files in the submodules, worktrees and other repositories that were in the project at the start, and the whole folder of a submodule that isn't checked out. Folders that have closed files can't be moved or deleted. Push with `git push origin <branch>`. A new git worktree can only be inside the project folder, and can't be removed again from here.",
  '- "Operation not permitted" is that sandbox. An approval doesn\'t change it, so don\'t try again or look for a way around it: say what you wanted to write and where, so the person can do it.',
].join('\n');
