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

export interface VibeWrites {
  /** The folders and files that may be written. */
  open: string[];
  /** What in them may not, there or not. */
  closed: string[];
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

/** Git's settings and hooks in its folder. `commondir` names another folder to take both from. */
const GIT_OWN = ['config', 'config.worktree', 'hooks', 'commondir'];

/** What a commit and a new branch in a worktree change in the main clone's git folder. */
const GIT_SHARED = ['worktrees', 'objects', 'refs', 'logs', 'packed-refs', 'packed-refs.lock', 'packed-refs.new'];

/** The names in `closed` that repeat in every folder of a kind: vibeProfile writes them once for all of those folders. */
export const CLOSED_NAMES: readonly string[] = [...SELF_RUN, 'HEAD', '.git', ...GIT_OWN];
/** And of the folders those are in. */
export const CLOSED_ABOVE: readonly string[] = [...new Set(SELF_RUN.filter((f) => f.includes('/')).map((f) => f.split('/')[0]!))];

const text = (f: string) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const isFolder = (f: string) => { try { return fs.statSync(f).isDirectory(); } catch { return false; } };

/** What `.git` in this folder names, there or not: git's folder for it, and the one that has its settings and hooks. */
function gitAt(at: string): { link: string; own: string; shared: string } | null {
  const link = path.join(at, '.git');
  const named = /^gitdir: (.+?)\r?\n?$/.exec(text(link) ?? '')?.[1];
  const own = isFolder(link) ? link : named ? path.resolve(at, named) : null;
  return own ? { link, own, shared: sharedOf(own) } : null;
}

const sharedOf = (own: string) => path.resolve(own, text(path.join(own, 'commondir'))?.trim() || '.');

/** The project's git folder and the one its worktrees share, found as git does, from the project up; null: no repository. */
export function gitFolders(cwd: string): { link: string; own: string; shared: string } | null {
  for (let at = path.resolve(cwd); ; at = path.dirname(at)) {
    const git = gitAt(at);
    if (git && fs.existsSync(path.join(git.own, 'HEAD')) && isFolder(path.join(git.shared, 'objects')) && isFolder(path.join(git.shared, 'refs'))) return git;
    if (path.dirname(at) === at) return null;
  }
}

interface Named {
  /** The files the settings are in. */
  files: string[];
  /** Those they include, there or not, now or on some branch only. */
  includes: string[];
  /** The hooks folders they name. */
  hooks: string[];
}

/** What git's settings name, as `git config <args>` in `cwd` says it; `failed` when git can't read them. `top`: where the hooks run. */
async function gitSays(cwd: string, args: readonly string[], top: string, home: string): Promise<Named | { failed: string }> {
  const r = await gitRead(cwd, [...args, '--list', '--show-origin', '-z']);
  // Nothing said at all is not an answer: git may still obey what it holds.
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
    if (key === 'core.hookspath' && value.join('\n')) out.hooks.push(full(top, value.join('\n')));
  }
  return out;
}

const notSaid = (cwd: string, why: string) => `git did not say which settings and hooks ${cwd} uses${why.trim() ? ` (${why.trim().slice(0, 300)})` : ''}`;

/**
 * The files git reads settings from in a repository, those they include, and the hooks folders they name, there or not.
 * Also what a file names that git reads only on another branch. Throws when git doesn't say, for the project's own
 * repository: a hooks folder in the project would then stay open unseen. For another one in it (`git` given) the files
 * are then read one by one: one git can't read is closed as it is, and so names nothing later either.
 */
async function gitNamed(cwd: string, top: string, home: string, git?: { own: string; shared: string }): Promise<string[]> {
  const all: Named = { files: [], includes: [], hooks: [] };
  const add = (n: Named) => { for (const k of ['files', 'includes', 'hooks'] as const) all[k].push(...n[k]); };
  const said = await gitSays(top, [...(git ? ['--git-dir', git.own] : []), 'config'], top, home);
  const toRead: string[] = [];
  if (!('failed' in said)) add(said);
  else if (!git) throw new Error(notSaid('this project', said.failed));
  else toRead.push(path.join(git.shared, 'config'), path.join(git.own, 'config.worktree'));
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
  for (const h of all.hooks) if (holds(h)) throw new Error(`its git hooks are kept in ${h}, which holds the project itself (git's core.hooksPath)`);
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
  const names = ['.claude', '.mcp.json', '.codex', '.ledung', 'HEAD'].flatMap((n) => ['-o', '-iname', n]);
  const r = await runCapped('/usr/bin/find', [`${cwd}/.`, '-iname', 'node_modules', '-prune', '-o', '(', '-iname', '.git', '-prune', ...names, ')', '-print0'], { cwd: '/', env: { LC_ALL: 'C' }, timeoutMs: FIND_MS, maxBytes: FIND_BYTES });
  if (r.code === null || r.truncated) throw new Error(`Ledung could not search all of ${cwd} for git folders and settings in ${FIND_MS / 60_000} minutes`);
  const found = r.stdout.split('\0').filter(Boolean).map((f) => path.resolve(f));
  const at = (name: RegExp) => [...new Set(found.filter((f) => name.test(path.basename(f))).map((f) => path.dirname(f)))];
  return {
    tops: at(/^\.git$/i), settings: at(/^\.(claude|mcp\.json|codex|ledung)$/i),
    bare: at(/^HEAD$/i).filter((d) => isFolder(path.join(d, 'objects')) && isFolder(path.join(d, 'refs'))),
    // A folder nobody may read now can be opened by a command, with what is in it.
    unread: [...r.stderr.matchAll(/^find: (.+): (?:Permission denied|Operation not permitted)$/gm)].map((m) => path.resolve(m[1]!)),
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
async function closedElsewhere(cwd: string, git: { own: string; shared: string } | null, home: string): Promise<string[]> {
  const { tops, bare, settings, unread } = await placesIn(cwd);
  const closed = [...unread, ...[...tops, ...settings].flatMap((d) => [...SELF_RUN, 'HEAD'].map((f) => path.join(d, f)))];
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
  repositories.push(...[...inside].filter((f) => !known.has(f)).map((f) => ({ top: f, own: f })));
  await each(repositories, async ({ top, own }) => {
    const shared = sharedOf(own);
    closed.push(...[own, shared].flatMap((d) => GIT_OWN.map((f) => path.join(d, f))), ...await gitNamed(cwd, top, home, { own, shared }));
  });
  return closed;
}

/** The temporary folders a command uses: the one it is told of, and `/tmp`, which zsh and many tools use whatever they are told. */
export const temporary = (home = os.homedir(), tmp = os.tmpdir()): string[] =>
  [...new Set([tmp, '/tmp'])].filter((d) => path.isAbsolute(d) && !nativeWithin(d, home));

/**
 * Where a session in `cwd` may write. `named`: files of the person's own config that say what other sessions run, which may
 * be in the project. Throws, in words that follow "because", when it can't be told or nothing would be left closed.
 */
export async function vibeWrites(o: { cwd: string; named?: readonly string[]; home?: string; tmp?: string }): Promise<VibeWrites> {
  const home = o.home ?? os.homedir();
  if (nativeWithin(o.cwd, home)) throw new Error('your whole home folder is in the project, and with it what your Mac starts by itself');
  const git = gitFolders(o.cwd);
  // From where the hooks run, for a hooks folder named from there.
  const settings = git ? await gitNamed(o.cwd, path.dirname(git.link), home) : [];
  const closed = [
    ...SELF_RUN.map((f) => path.join(o.cwd, f)),
    // git takes a folder that has this file, `objects` and `refs` for a repository, with the settings in its `config`, once
    // `.git` is broken or gone.
    path.join(o.cwd, 'HEAD'),
    // With no repository here, or one that begins in a folder above, one that is made would bring its own settings.
    ...(git?.link === path.join(path.resolve(o.cwd), '.git') ? [] : [path.join(o.cwd, '.git')]),
    // The `.git` that is a file names the folder to take all of it from.
    ...(git && git.link !== git.own ? [git.link] : []),
    ...(git ? [git.own, git.shared].flatMap((d) => GIT_OWN.filter((f) => f !== 'commondir' || d === git.shared).map((f) => path.join(d, f))) : []),
    ...settings, ...(o.named ?? []), ...await closedElsewhere(path.resolve(o.cwd), git, home),
  ];
  return {
    open: [o.cwd, ...temporary(home, o.tmp), ...(!git ? [] : git.own === git.shared ? [git.own] : GIT_SHARED.map((f) => path.join(git.shared, f)))],
    closed: [...new Set(closed.flatMap(linkedPaths))],
    worktrees: git && path.join(git.shared, 'worktrees'),
  };
}

/** What the agent is told of it, with its instructions. */
export const VIBE_WRITES_TOLD = [
  "macOS's sandbox around this session decides where you and your commands can write: in the project folder, in the parts of its git data that commits and branches need, in `$HOME` (a folder of Ledung's for this project's commands, not the person's) and in the temporary folder.",
  "- In the project these are closed: `.claude/settings.json`, `.claude/settings.local.json`, `.claude/hooks`, `.mcp.json`, `.codex`, `.ledung/workflow`, git's hooks and git's settings (`git config`, `git remote add`, `git push -u`, `git init`, `git submodule update`). So are the same files in the submodules, worktrees and other repositories that were in the project at the start, and folders that have them can't be moved or deleted. Push with `git push origin <branch>`. A new git worktree can only be inside the project folder, and can't be removed again from here.",
  '- "Operation not permitted" is that sandbox. An approval doesn\'t change it, so don\'t try again or look for a way around it: say what you wanted to write and where, so the person can do it.',
].join('\n');
