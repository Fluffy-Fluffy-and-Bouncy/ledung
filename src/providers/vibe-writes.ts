// Where a Vibe session's commands may write (issue #844; Martin, 2026-12-26, Ledung question #3271: "a — Only where it
// works, and no hooks"): the project, the parts of its git data a commit needs and the temporary folder, besides the home
// folders Ledung gives it. In the project, what another program runs or obeys by itself is closed, as a command could
// otherwise leave something there that runs later outside the sandbox. The rules themselves are in vibeProfile (vibe.ts).
import os from 'node:os';
import path from 'node:path';
import { gitRead } from '../sessions/git-read.ts';
import { nativeWithin } from '../sessions/save-file.ts';
import { FLOW_FOLDER } from '../shared/flow.ts';
import { folderFs as fs } from '../platform/folder-fs.ts';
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

const text = (f: string) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const isFolder = (f: string) => { try { return fs.statSync(f).isDirectory(); } catch { return false; } };

/** The project's git folder and the one its worktrees share, found as git does, from the project up; null: no repository. */
export function gitFolders(cwd: string): { link: string; own: string; shared: string } | null {
  for (let at = path.resolve(cwd); ; at = path.dirname(at)) {
    const link = path.join(at, '.git');
    const named = /^gitdir: (.+?)\r?\n?$/.exec(text(link) ?? '')?.[1];
    const own = isFolder(link) ? link : named ? path.resolve(at, named) : null;
    if (own && fs.existsSync(path.join(own, 'HEAD'))) {
      const shared = path.resolve(own, text(path.join(own, 'commondir'))?.trim() || '.');
      if (isFolder(path.join(shared, 'objects')) && isFolder(path.join(shared, 'refs'))) return { link, own, shared };
    }
    if (path.dirname(at) === at) return null;
  }
}

/**
 * The files git reads settings from here, those they include (there or not), and the hooks folder they name. Throws when
 * git doesn't say: a hooks folder in the project would then stay open unseen.
 */
async function gitNamed(cwd: string, home: string): Promise<string[]> {
  const r = await gitRead(cwd, ['config', '--list', '--show-origin', '-z']);
  if (r.code !== 0 || r.truncated) throw new Error(`git did not say which settings and hooks this project uses${r.stderr.trim() ? ` (${r.stderr.trim().slice(0, 300)})` : ''}`);
  const out: string[] = [];
  const parts = r.stdout.split('\0');
  const full = (from: string, p: string) => path.resolve(from, p.replace(/^~(?=\/)/, home));
  for (let i = 0; i + 1 < parts.length; i += 2) {
    // The rest are gitRead's own switches.
    if (!parts[i]!.startsWith('file:')) continue;
    const file = path.resolve(cwd, parts[i]!.slice('file:'.length));
    const [key = '', ...value] = parts[i + 1]!.split('\n');
    out.push(file);
    if (/^include(if\..*)?\.path$/i.test(key)) out.push(full(path.dirname(file), value.join('\n')));
    if (key === 'core.hookspath' && value.join('\n')) {
      const hooks = full(cwd, value.join('\n'));
      if (nativeWithin(hooks, cwd)) throw new Error(`its git hooks are kept in ${hooks}, which holds the project itself (git's core.hooksPath)`);
      // Husky's folder is `_`, whose hooks run those beside it.
      out.push(path.basename(hooks) === '_' && !nativeWithin(path.dirname(hooks), cwd) ? path.dirname(hooks) : hooks);
    }
  }
  return out;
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
  const settings = git ? await gitNamed(path.dirname(git.link), home) : [];
  const closed = [
    ...SELF_RUN.map((f) => path.join(o.cwd, f)),
    // git takes a folder that has this file, `objects` and `refs` for a repository, with the settings in its `config`, once
    // `.git` is broken or gone.
    path.join(o.cwd, 'HEAD'),
    // With no repository, one that is made would bring its own settings.
    ...(git ? [] : [path.join(o.cwd, '.git')]),
    // The `.git` that is a file names the folder to take all of it from.
    ...(git && git.link !== git.own ? [git.link] : []),
    ...(git ? [git.own, git.shared].flatMap((d) => GIT_OWN.filter((f) => f !== 'commondir' || d === git.shared).map((f) => path.join(d, f))) : []),
    ...settings, ...(o.named ?? []),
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
  "- In the project these are closed: `.claude/settings.json`, `.claude/settings.local.json`, `.claude/hooks`, `.mcp.json`, `.codex`, `.ledung/workflow`, git's hooks and git's settings (`git config`, `git remote add`, `git push -u`, `git init`). Push with `git push origin <branch>`. A new git worktree can only be inside the project folder, and can't be removed again from here.",
  '- "Operation not permitted" is that sandbox. An approval doesn\'t change it, so don\'t try again or look for a way around it: say what you wanted to write and where, so the person can do it.',
].join('\n');
