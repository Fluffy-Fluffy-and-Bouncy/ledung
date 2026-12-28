// Mistral Vibe on Windows (issue #848): the set-up that vibe.ts makes for a Mac, for a system with no sandbox to name
// paths to. A launcher of Ledung's (vibe-windows-launcher.ts) holds all of Vibe instead, and this file says what it is to
// do: the plan with the folders that are open, closed and unread, the shell Vibe is to use, and the check that it holds.
//
// What differs from the Mac, as decided on 2026-12-26 (docs/decisions.md):
// - Windows has rules on files that are there, not on names. A settings file that isn't there yet can be made; the
//   session's start says so, and its end names those that appeared.
// - Windows opens some places to every program of low integrity. The folders of the person's among them are closed while a
//   session runs (lowFolders); the registry's Software\AppDataLow stays open, and so do disks without access rules and
//   folders on other computers, which the start names (openDisks).
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { folderFs } from '../platform/folder-fs.ts';
import { writeFileSafely } from '../platform/safe-write.ts';
import { CANARY_TEXT, DENIED_MARK } from '../runners/codex-job.ts';
import { gitBashPath } from '../runners/shell-run.ts';
import { nativeWithin } from '../sessions/save-file.ts';
import { BY_NAME, pathFolders } from './vibe-fixed.ts';
import { insideText, linkOfSession, sameText, settled, wayTo } from './vibe-way.ts';
import { foldersAbove, spellings, VIBE_HOOK_STATE_VAR } from './vibe-hook.ts';
import { LAUNCHER_SOURCE } from './vibe-windows-launcher.ts';
import { VIBE_HOOK_FAILED, vibeFolder, vibeHookCommand, vibeSettingsEnv } from './vibe.ts';
import { gitAbove, gitNamesBack, type VibeWrites } from './vibe-writes.ts';

/** The longest VIBE_HOME that works: Vibe adds about 155 characters to it, and Windows takes 260 (the trial, Q1). */
export const VIBE_HOME_MAX = 100;
/** The longest project path. Windows starts no program in a folder of more than 257 characters, whatever its rights (tried), and a project has folders of its own. */
export const VIBE_PROJECT_MAX = 240;

const own = (dataDir: string, ...more: string[]) => path.join(dataDir, 'agents', 'windows', ...more);
const short = (s: string, n = 16) => crypto.createHash('sha256').update(s.toLowerCase()).digest('hex').slice(0, n);

/** What a program's exit code means when Windows itself ended it, as a rule before it could say a word. */
function notRun(code: unknown): string | null {
  if (typeof code !== 'number' || code < 0xc0000000) return null;
  // 0xC0000142: a part of the program could not start, for want of a desktop it may use (Desktop in the launcher).
  const why = code === 0xc0000142 ? ', as happens where Ledung runs without a desktop of a signed-in person; start Ledung from your own desktop' : '';
  return `Windows starts no program with so few rights here (its code 0x${code.toString(16).toUpperCase()}${why})`;
}

/** Runs a program of ours and gives what it printed; throws what it said when it failed. */
function output(command: string, args: string[], o: { env?: NodeJS.ProcessEnv; cwd?: string; input?: string; timeoutMs?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { env: o.env, cwd: o.cwd, timeout: o.timeoutMs ?? 60_000, windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (e, stdout, stderr) => {
      if (e) reject(new Error(notRun(e.code) ?? String(stderr || stdout || (e.killed ? `it gave no answer in ${Math.round((o.timeoutMs ?? 60_000) / 1000)} seconds` : e.message)).trim().split('\n').slice(-2).join(' ').slice(0, 600)));
      else resolve(stdout);
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(o.input ?? '');
  });
}

const building = new Map<string, Promise<string>>();

/**
 * The launcher, compiled when it isn't there yet with the C# compiler that is part of Windows (.NET Framework 4). In
 * Ledung's data folder, which no command of a session can write to, and named by its source, so a new Ledung makes its own
 * and a running session keeps the one it has.
 */
export function wallsProgram(dataDir: string): Promise<string> {
  const exe = own(dataDir, `ledung-walls-${crypto.createHash('sha256').update(LAUNCHER_SOURCE).digest('hex').slice(0, 12)}.exe`);
  if (fs.existsSync(exe)) return Promise.resolve(exe);
  let b = building.get(exe);
  if (!b) {
    b = (async () => {
      const root = process.env.SystemRoot ?? 'C:\\Windows';
      const compiler = ['Framework64', 'FrameworkArm64', 'Framework'].map((d) => path.join(root, 'Microsoft.NET', d, 'v4.0.30319', 'csc.exe')).find((f) => fs.existsSync(f));
      if (!compiler) throw new Error('Windows\' own C# compiler (.NET Framework 4) was not found, and Ledung makes the program that holds the session with it');
      const dir = fs.mkdtempSync(path.join(ensured(path.dirname(exe)), 'make-'));
      try {
        fs.writeFileSync(path.join(dir, 'walls.cs'), LAUNCHER_SOURCE);
        await output(compiler, ['/nologo', '/optimize', '/platform:anycpu', '/out:walls.exe', 'walls.cs'], { cwd: dir });
        // Another Ledung may have made it meanwhile.
        try { fs.renameSync(path.join(dir, 'walls.exe'), exe); } catch (e) { if (!fs.existsSync(exe)) throw e; }
        return exe;
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    })().finally(() => building.delete(exe));
    building.set(exe, b);
  }
  return b;
}

function ensured(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Puts back the access rules of sessions that are gone: after a crash or a restart of Ledung or the computer, and when a
 * session was stopped before its launcher could. Sessions that still run keep theirs.
 */
export async function recoverWalls(dataDir: string): Promise<void> {
  if (process.platform !== 'win32' || !fs.existsSync(own(dataDir, 'rules'))) return;
  await output(await wallsProgram(dataDir), ['recover', own(dataDir, 'rules')], { timeoutMs: 10 * 60_000 });
}

/** Closes Ledung's pipe to everyone but this user, and lets a session's relay, of low integrity, reach it. */
export async function ownPipe(dataDir: string, pipe: string): Promise<void> {
  await output(await wallsProgram(dataDir), ['pipe', pipe]);
}

/**
 * The made-up identities: one of all Vibe sessions, one of each folder they work in and one of its project (projectOf), the
 * same every time, and one of this start alone, by which what it started is found. From a random
 * seed of this data folder, so nobody can guess one, in the form of an account's that no computer has.
 */
function identities(dataDir: string, folder: string, project: string): { sid: string; project: string; common: string; session: string } {
  const file = own(dataDir, 'seed');
  if (!fs.existsSync(file)) writeFileSafely(path.join(ensured(path.dirname(file)), 'seed'), crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  const seed = fs.readFileSync(file, 'utf8').trim();
  const sid = (what: string) => {
    const h = crypto.createHmac('sha256', seed).update(what.toLowerCase()).digest();
    return `S-1-5-21-${[0, 4, 8, 12].map((i) => h.readUInt32BE(i)).join('-')}`;
  };
  return { sid: sid(`project ${folder}`), project: sid(`all of ${project}`), common: sid('all'), session: sid(`session ${crypto.randomUUID()}`) };
}

/** The shell Vibe runs commands and its hook in: it takes Git Bash wherever it finds one, else PowerShell. */
export type VibeShell = { kind: 'bash'; path: string[] } | { kind: 'powershell'; path: string[] };

const has = (dir: string, name: string) => fs.existsSync(path.join(dir, name));

/** Git for Windows' own folder for native programs, by the kind of computer. */
const nativeGit = (root: string) => ['mingw64', 'ucrt64', 'clangarm64', 'mingw32'].map((d) => path.join(root, d, 'bin')).find((d) => has(d, 'git.exe'));

/** The person's PATH, by full path, without a folder that has another Git Bash. */
const otherFolders = (env: NodeJS.ProcessEnv) => [...new Set((get(env, 'PATH') ?? '').split(';').filter((d) => path.win32.isAbsolute(d) && !has(d, 'git.exe') && !has(d, 'bash.exe')))];

/** A variable whatever the case of its name, which a copy of process.env no longer does by itself. */
const get = (env: NodeJS.ProcessEnv, name: string) => Object.entries(env).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];

/**
 * Git Bash when Git for Windows is installed, from a copy in Ledung's data folder: every Git Bash of one installation
 * shares memory, and one of low integrity can't use what the person's own made (issue #848, the first step). PowerShell
 * when there is none, or the config says so ("windowsShell").
 */
export async function vibeShell(dataDir: string, wanted: 'bash' | 'powershell', env: NodeJS.ProcessEnv = process.env): Promise<VibeShell> {
  const bash = gitBashPath({ ...env, PATH: get(env, 'PATH') });
  // bin\bash.exe, or usr\bin\bash.exe.
  const root = bash && [path.dirname(path.dirname(bash)), path.dirname(path.dirname(path.dirname(bash)))].find((d) => has(path.join(d, 'usr', 'bin'), 'msys-2.0.dll'));
  if (wanted === 'bash' && root) {
    const copy = await gitCopy(dataDir, root);
    return { kind: 'bash', path: [path.join(copy, 'cmd'), path.join(copy, 'bin'), path.join(copy, 'usr', 'bin'), ...otherFolders(env)] };
  }
  // git itself, from where Vibe finds no Git Bash beside it.
  const git = root && nativeGit(root);
  return { kind: 'powershell', path: [...(git ? [git] : []), ...otherFolders(env)] };
}

const copying = new Map<string, Promise<string>>();

/** The copy of this Git for Windows, made at the first start and after an update of it. */
function gitCopy(dataDir: string, root: string): Promise<string> {
  const mark = ['usr/bin/msys-2.0.dll', 'usr/bin/bash.exe', 'cmd/git.exe'].map((f) => { try { const s = fs.statSync(path.join(root, f)); return `${s.size}:${s.mtimeMs}`; } catch { return ''; } });
  const at = own(dataDir, 'git', short([root, ...mark].join('|'), 12));
  if (fs.existsSync(at)) {
    // One of an older Git was in use when this copy was made.
    if (!copying.has(at) && !sessionsRun(dataDir)) removeOldCopies(at);
    return Promise.resolve(at);
  }
  let c = copying.get(at);
  if (!c) {
    c = (async () => {
      const making = `${at}.${process.pid}.new`;
      fs.rmSync(making, { recursive: true, force: true });
      ensured(path.dirname(at));
      // robocopy, of Windows itself, is several times faster than Node here. Below 8 it did its work.
      await new Promise<void>((resolve, reject) => {
        execFile('robocopy.exe', [root, making, '/E', '/XJ', '/MT:16', '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], { windowsHide: true, timeout: 10 * 60_000 }, (e, stdout) => {
          const code = e ? e.code : 0;
          if (typeof code === 'number' && code < 8) resolve();
          else reject(new Error(`Git for Windows could not be copied for it (${String(stdout || e?.message).trim().slice(-300)})`));
        });
      });
      try { fs.renameSync(making, at); } catch (e) { if (!fs.existsSync(at)) throw e; }
      if (!sessionsRun(dataDir)) removeOldCopies(at);
      return at;
    })().finally(() => copying.delete(at));
    copying.set(at, c);
  }
  return c;
}

/** Whether a session has its rules set: its commands run from a copy of Git, which nothing holds between two of them. */
function sessionsRun(dataDir: string): boolean {
  try { return (fs.readdirSync(own(dataDir, 'rules'), { recursive: true }) as string[]).some((f) => f.endsWith('.user')); } catch { return false; }
}

/** Those of an older Git, and what a crash left half made. Renamed first, so that a half removed one is never taken for a whole. */
function removeOldCopies(at: string): void {
  const dir = path.dirname(at);
  for (const d of fs.readdirSync(dir)) {
    if (d === path.basename(at)) continue;
    const full = path.join(dir, d);
    try {
      if (d.endsWith('.new')) { if (Date.now() - fs.statSync(full).ctimeMs > 24 * 3600_000) fs.rmSync(full, { recursive: true, force: true }); continue; }
      const gone = `${full}.${process.pid}.new`;
      fs.renameSync(full, gone);
      fs.rmSync(gone, { recursive: true, force: true });
    } catch { /* In use: the next time. */ }
  }
}

/** The hook's command line for that shell. In both, a hook that can't run holds the call. */
export function vibeWindowsHook(shell: VibeShell['kind'], node: string, entry: string): string {
  if (shell === 'bash') return vibeHookCommand(node, entry);
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  return `& ${q(node)} ${q(entry)}; if (-not $? -or $LASTEXITCODE -ne 0) { ${q(VIBE_HOOK_FAILED)} }; exit 0`;
}

/** What programs on Windows need to find Windows itself, beside what the person's locale and name are. */
const NAMED = ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'ProgramData', 'ALLUSERSPROFILE', 'PUBLIC', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'LANG', 'TZ', 'TERM'];
const PROGRAMS = ['ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432'];

/** Vibe's environment on Windows, as vibeEnv makes it for a Mac: named variables, and home folders of Ledung's. */
export function vibeWindowsEnv(o: { home: string; commandsHome: string; temp: string; stateFile: string | null; shell: VibeShell; base?: NodeJS.ProcessEnv; person?: string }): Record<string, string> {
  const base = o.base ?? process.env;
  const env: Record<string, string> = {};
  // With PowerShell, Vibe would find a Git Bash by ProgramFiles, and run its commands in it. Windows itself sets that one
  // again in every program it starts with a ProgramW6432.
  for (const k of [...NAMED, ...(o.shell.kind === 'bash' ? PROGRAMS : PROGRAMS.filter((p) => !/^Program(Files|W6432)/.test(p)))]) {
    const v = get(base, k);
    if (v !== undefined) env[k] = v;
  }
  return {
    ...env, PATH: o.shell.path.join(';'), HOME: o.commandsHome, USERPROFILE: o.commandsHome,
    APPDATA: path.join(o.commandsHome, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(o.commandsHome, 'AppData', 'Local'), TEMP: o.temp, TMP: o.temp,
    ...vibeSettingsEnv(o.home, o.stateFile, o.person ?? os.homedir()),
  };
}

/** The command with which a person signs Vibe in, in PowerShell. */
export function vibeWindowsSignIn(program: string | null, home: string): string {
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  return `$env:VIBE_HOME=${q(vibeFolder(home))}; $env:VIBE_TOKEN_STORE='file'; $env:VIBE_TEST_DISABLE_KEYRING='1'; & ${q(program ?? 'vibe-acp')} --setup`;
}

/**
 * What in Vibe's folder would change what it asks, or run, made empty and closed: in a folder of its own Ledung can put
 * the names there that it can't close otherwise. An empty one says nothing to Vibe (tried with 3.2.9).
 */
const VIBE_CLOSED_FOLDERS = ['config.d', 'hooks.d', 'plugins', 'remote-plugins', 'plugin-staging', 'agents', 'skills', 'tools', 'prompts'];
const VIBE_CLOSED_FILES = ['.env', 'AGENTS.md', 'trusted_folders.toml', 'managed_config_cache.json'];
const VIBE_SHARED = ['logs', 'locks'];
/** Vibe's sign-in, which it renews itself (VIBE_STATE in vibe.ts). */
const VIBE_SIGN_IN = /^\.?(oidc_tokens|auth_mechanism)/;

/**
 * What Git Bash reads in `$HOME` before a command or as it opens, the same way. Vibe's own files in the temporary folder,
 * closed on a Mac (VIBE_TEMP in vibe.ts), are not here: its part for Windows makes and reads none of them (read in 3.2.9).
 */
const SHELL_START = ['.bashrc', '.bash_profile', '.bash_login', '.bash_logout', '.profile', '.bash_aliases', '.inputrc'];

function empty(at: string, folder: boolean): string {
  // By its name: nothing is made where a link there leads.
  if (!fs.lstatSync(at, { throwIfNoEntry: false })) { if (folder) fs.mkdirSync(at, { recursive: true }); else fs.writeFileSync(at, ''); }
  return at;
}

export interface WindowsWalls {
  dataDir: string;
  cwd: string;
  /** The folder Ledung has for the session's project, which can be another than the session's (projectOf). */
  project?: string | null;
  writes: VibeWrites;
  denied: readonly string[];
  /** Vibe's home, the commands' and their temporary folder. */
  home: string;
  commandsHome: string;
  temp: string;
  stateFile: string;
  /** The project's folders as Ledung has them, and those of all its projects: a link in one of the second may have been put there by a session. */
  folders?: { own: readonly string[]; all: readonly string[] };
  /** What a session must still read of Ledung's: its program with the hook, and Node. */
  readable: readonly string[];
  /** What decides how Vibe runs. Nothing outside the project can be written anyway, so only what is inside counts. */
  fixed: readonly string[];
  /** Folders outside the project that Windows opens to such programs (lowFolders). */
  low: readonly string[];
  /** Refused while another project has a session: anywhere on this computer, or one of this data folder. Left out by tests of the rules alone. */
  alone?: 'pc' | 'data';
}

const within = (outer: string, inner: string) => nativeWithin(outer, inner);
/** Real paths without those inside another of them. */
const outermost = (list: readonly string[]) => { const l = [...new Set(list)]; return l.filter((p) => !l.some((o) => o !== p && insideText(o, p) && !(insideText(p, o) && l.indexOf(o) > l.indexOf(p)))); };

/**
 * The programs Ledung starts that are in the project: those the config names, and each folder of the PATH that is in it,
 * whole, as a program that is missing there could be put in place. In the project's own folder only the names.
 */
export function programsInside(cwd: string, named: readonly string[], PATH = get(process.env, 'PATH') ?? ''): string[] {
  const ends = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').concat('', '.ps1');
  return [...named, ...pathFolders(PATH).filter((d) => within(cwd, d)).flatMap((d) => (within(d, cwd) ? BY_NAME.flatMap((n) => ends.map((e) => path.join(d, n + e.toLowerCase()))) : [d]))];
}

/** Where a session may write by the plan, what in there is closed, and which closed names aren't there yet. */
export function windowsWrites(writes: VibeWrites, fixed: readonly string[] = []): { open: string[]; here: string[]; closed: string[]; missing: string[]; keep: string[]; sealed: string[]; links: string[] } {
  // These are real paths (vibeWrites) and stay as they are: looked up again, one could lead elsewhere by now. A link that a
  // command put in the place of git's data would open the folder it leads to, to the next session.
  for (const p of writes.open) {
    const { links, end } = wayTo(p);
    if (links.length) throw new Error(`${p}, which ${p === writes.open[0] ? 'the session works' : 'commits write'} in, is a link to ${end}`);
  }
  // Long before short names, so that every spelling of a path is one.
  const real = (l: readonly string[]) => [...new Set(l.map((p) => spellings(path.resolve(p)).at(-1)!))];
  const open = outermost(writes.open.filter((p) => folderFs.existsSync(p)));
  // Git makes a few files beside the ones it shares (packed-refs.lock), so new names are let into that folder itself.
  const here = [...new Set(writes.open.filter((p) => path.basename(p) === 'packed-refs').map((p) => path.dirname(p)))].filter((d) => folderFs.existsSync(d) && !open.some((o) => insideText(o, d)));
  const inside = (p: string) => open.some((o) => within(o, p)) || here.some((h) => path.dirname(p).toLowerCase() === h.toLowerCase());
  const named = real([...writes.closed, ...fixed]).filter(inside);
  const closed = named.filter((p) => folderFs.existsSync(p));
  const sealed = real(writes.sealed).filter((p) => inside(p) && folderFs.existsSync(p));
  // A folder above a closed file can't be moved away with it, the open one itself included.
  const known = new Map<string, string | null>();
  const links = [...new Set([...writes.closed, ...fixed].flatMap((p) => wayTo(p, known).links))]
    // By the folder it is in: within() would follow it.
    .filter((l) => open.some((o) => within(o, path.dirname(l))) || here.some((h) => path.dirname(l).toLowerCase() === h.toLowerCase()));
  const keep = [...new Set([...closed, ...sealed, ...links].flatMap((p) => foldersAbove(p).filter((d) => open.some((o) => within(o, d)))))].concat(sealed);
  return { open, here, closed, missing: named.filter((p) => !folderFs.existsSync(p)), keep: [...new Set(keep)], sealed, links };
}

/**
 * The folders in a person's profile that Windows opens to every program of low integrity, where they are: LocalLow, and
 * those that were made for Internet Explorer. By the home folder alone, so that a test with another never reaches these.
 */
export function lowFolders(home: string): string[] {
  const local = path.join(home, 'AppData', 'Local');
  const inet = path.join(local, 'Microsoft', 'Windows');
  return [path.join(home, 'AppData', 'LocalLow'), path.join(local, 'Temp', 'Low'), ...['INetCache', 'INetCookies', 'History'].map((d) => path.join(inet, d, 'Low')), path.join(home, 'Favorites')]
    .filter((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } }).map((d) => spellings(d).at(-1)!).filter((d) => !d.startsWith('\\\\'));
}

/**
 * Which project a session in `cwd` counts to, by a name that is equal for two sessions of one project: those may run at the
 * same time (Martin, 2026-12-28, docs/decisions.md). `project` is the folder Ledung has for it, which no session can
 * change; what git says in a folder can be forged there, so it can only take a folder out of that project, never put one
 * in another's. A folder counts to it in the project's own worktree, or in another one of the same repository when git's
 * two sides name each other. Any other folder, a repository of its own inside the project included, counts for itself.
 * `folders`: other folders sessions may have written in.
 */
export function projectOf(cwd: string, project: string | null | undefined, folders: readonly string[] = []): string {
  return nameOf(settled(cwd).real, settled(project ?? cwd).real, folders);
}

const nameOf = (root: string, top: string, folders: readonly string[]) => (ofProject(root, top, [root, top, ...folders]) ? `project ${top}` : `folder ${root}`);

/** Of real paths. */
function ofProject(root: string, top: string, folders: readonly string[]): boolean {
  if (sameText(root, top)) return true;
  const [here, there] = [gitAbove(root), gitAbove(top)];
  // A repository of its own that lost its HEAD, as a session can make it, is not the one above it.
  if (here.passed !== there.passed && !(here.passed && there.passed && sameText(here.passed, there.passed))) return false;
  if (!here.git || !there.git) return !here.git && !there.git && insideText(top, root);
  if (sameText(path.dirname(here.git.link), path.dirname(there.git.link))) return true;
  // Both sides: the project's own `.git` can be a session's as well, where it had none.
  return sameText(here.git.shared, there.git.shared) && gitNamesBack(here.git, folders) && gitNamesBack(there.git, folders);
}

/** The real path of a folder a start is given. Throws when a session can have put a link on the way to it (linkOfSession), which would open what it leads to. */
function givenFolder(p: string, folders: readonly string[]): string {
  const { links, real } = settled(p);
  const link = links.find((l) => linkOfSession(l, folders));
  if (link) throw new Error(`${link} is a link to ${wayTo(link).end}, in a folder where sessions can write. A session could have put it there, to be let in where it leads. If it is yours, give Ledung the folder it leads to instead`);
  return real;
}

/** Writes the launcher's plan for a session and gives its file, with the closed names that aren't there yet. */
export function writeWindowsPlan(file: string, w: WindowsWalls): { missing: string[]; closed: string[]; open: string[]; low: string[] } {
  const sessions = [...(w.folders?.all ?? []), w.dataDir];
  // The project's folder may be a link, but one the person made. Each is looked up once, and stays that folder from here on.
  const root = givenFolder(w.cwd, sessions);
  if (root.length > VIBE_PROJECT_MAX) throw new Error(`the path of the project folder has ${root.length} characters, and ${VIBE_PROJECT_MAX} is the most here, as Windows starts no program in a folder much deeper`);
  const moved = (what: string) => new Error(`${w.cwd} ${what} while the session was starting. A session could have done that, to be let in elsewhere. Start it again`);
  if (!sameText(root, path.resolve(w.writes.open[0]!))) throw moved('came to lead to another folder');
  // The first is the folder by which the project is named. An extra one matters when it has the session's.
  const given = (w.folders?.own ?? []).filter((f, i) => i === 0 || insideText(settled(f).real, root)).map((f) => givenFolder(f, sessions));
  if (w.folders && !given.some((f) => insideText(f, root))) throw moved("came to be outside the project's folders");
  const ids = identities(w.dataDir, root, nameOf(root, w.project ? givenFolder(w.project, sessions) : root, sessions));
  const folder = vibeFolder(w.home);
  const writes = windowsWrites(w.writes, w.fixed);
  // In a folder that stopped answering meanwhile, a closed file that is there would read as missing.
  if (!folderFs.existsSync(root)) throw new Error(`${root} is not there, or does not answer`);
  const notes = path.dirname(w.stateFile);
  const appData = ['', 'Roaming', 'Local'].map((f) => path.join(w.commandsHome, 'AppData', f));
  // A link a session left where Ledung has a folder of its own, in one that sessions write in: only that link is taken away.
  const linked = (d: string) => wayTo(d).links.length > wayTo(path.dirname(d)).links.length;
  for (const f of VIBE_SHARED) if (linked(path.join(folder, f))) fs.rmdirSync(path.join(folder, f));
  for (const d of [w.commandsHome, w.temp, notes, ...appData, own(w.dataDir, 'git')]) {
    // Ledung would make its folders where the link leads.
    if (appData.includes(d) && linked(d)) fs.rmdirSync(d);
    fs.mkdirSync(d, { recursive: true });
  }
  // Another session of this folder may have moved one there right then.
  if (appData.some(linked)) throw new Error(`a link was put in ${appData[0]} while the session was starting`);
  const closedOwn = [
    ...VIBE_CLOSED_FOLDERS.map((f) => empty(path.join(folder, f), true)), ...VIBE_CLOSED_FILES.map((f) => empty(path.join(folder, f), false)),
    path.join(folder, 'config.toml'), path.join(folder, 'hooks.toml'), empty(path.join(w.home, '.agents'), true),
    ...SHELL_START.map((f) => empty(path.join(w.commandsHome, f), false)),
    // A second place Vibe takes agents and skills from is `.agents` in `$HOME`.
    empty(path.join(w.commandsHome, '.agents'), true),
  ];
  const inData = (p: string) => within(w.dataDir, p);
  const away = w.denied.find((p) => p.startsWith('\\\\'));
  if (away) throw new Error(`${away} is to stay unread and is on another computer, where nothing here can keep it so`);
  const denied = [...new Set(w.denied.filter((p) => !p.includes('*') && !inData(p)).map((p) => spellings(path.resolve(p)).at(-1)!))];
  const low = w.low.filter((p) => !within(root, p));
  // As a folder above a closed file: in one with rules of its own, an unread file could else be replaced or moved away.
  const above = denied.filter((p) => folderFs.existsSync(p)).flatMap((p) => foldersAbove(p).filter((d) => writes.open.some((o) => within(o, d))));
  const plan: Record<string, readonly string[]> = {
    sid: [ids.sid], project: [ids.project], common: [ids.common], session: [ids.session], rules: [own(w.dataDir, 'rules', short(root))], alone: w.alone ? [w.alone] : [],
    open: writes.open, openhere: writes.here, closed: writes.closed, sealed: writes.sealed, keep: [...new Set([...writes.keep, ...above])], link: writes.links, denied, low,
    // Ledung's data folder can't be read, but for what the hook and the tools' relay need. These rules stay: they are on
    // Ledung's own folders, and stop nobody but Vibe.
    'own-denied': [w.dataDir],
    'own-read': [own(w.dataDir, 'git'), ...w.readable.filter((p) => inData(p) || w.denied.some((d) => !d.includes('*') && within(d, p)))],
    'own-here': [folder], 'own-state': fs.readdirSync(folder, { withFileTypes: true }).filter((f) => f.isFile() && VIBE_SIGN_IN.test(f.name)).map((f) => path.join(folder, f.name)), 'own-shared': VIBE_SHARED.map((f) => empty(path.join(folder, f), true)),
    'own-open': [w.commandsHome, w.temp], 'own-notes': [notes], 'own-closed': closedOwn,
  };
  const lines = Object.entries(plan);
  for (const [, list] of lines) for (const p of list) if (/[\r\n\t]/.test(p)) throw new Error(`the name of ${JSON.stringify(p)} can't be written in its plan`);
  writeFileSafely(file, lines.flatMap(([k, list]) => list.map((v) => `${k}\t${v}\n`)).join(''), { mode: 0o600 });
  return { missing: writes.missing, closed: writes.closed, open: [...writes.open, ...writes.here], low };
}

/** The launcher around a program. `session`: the rules are its own while it runs, and are put back when it ends. */
export const windowsWalled = (exe: string, plan: string, session: string | null, command: string, args: readonly string[] = []) =>
  ({ command: exe, args: [...(session ? ['run', plan, session] : ['exec', plan]), '--', command, ...args] });

const lines = (s: string) => s.split('\n').map((l) => l.trimEnd()).filter(Boolean);

/**
 * Another project has a Vibe session. One at a time (docs/decisions.md, 2026-12-27 and 28): the programs of Git Bash let in
 * all of the same user's, so a session of one project could act with the rights of another's.
 */
export class OtherProjectRuns extends Error {
  constructor(folder: string) {
    super(`A Mistral Vibe session is running ${folder ? `in another project, in ${folder}` : 'in another project, of another Ledung on this PC'}. On Windows only one project at a time can have Vibe sessions, because one could otherwise act with the rights of the other. A project is its folder in Ledung with the git worktrees of its repository; a folder with a repository of its own counts as another project. End it there, then start a new one here.`);
  }
}

/** Sets the plan's rules, for this Ledung until the session itself takes them over. Gives what in the low folders stays open. */
export async function applyWalls(exe: string, plan: string, session: string): Promise<string[]> {
  try {
    return lines(await output(exe, ['apply', plan, session, String(process.pid)], { timeoutMs: 10 * 60_000 }));
  } catch (e) {
    const busy = /^BUSY(?:\t(.*))?$/.exec((e as Error).message);
    throw busy ? new OtherProjectRuns(busy[1] ?? '') : e;
  }
}

/** The disks where no access rule can close anything, of those given or of all that have a letter now. */
export async function openDisks(exe: string, disks: readonly string[] = []): Promise<{ disk: string; format: string | null }[]> {
  return lines(await output(exe, ['disks', ...disks], { timeoutMs: 20_000 })).map((l) => { const [kind, disk, format] = l.split('\t'); return { disk: disk!, format: kind === 'network' ? null : format || 'no access rules' }; });
}

/** What a start says of the places outside the project that it could not close; null when there are none. `disks` null: not known. */
export function openPlacesNote(disks: readonly { disk: string; format: string | null }[] | null, left: readonly string[]): string | null {
  if (!disks) return `Ledung could not see which connected drives this session can write to. Windows can't close disks without access rules (most USB sticks and memory cards) or network drives to it.${left.length ? ` ${openPlacesNote([], left)}` : ''}`;
  const said = [
    ...disks.map((d) => (d.format === null ? `the network drive \`${d.disk}\`` : `the disk \`${d.disk}\` (${d.format})`)),
    ...left.slice(0, 5).map((p) => `\`${p}\``), ...(left.length > 5 ? [`${left.length - 5} more like it`] : []),
  ];
  if (!said.length) return null;
  return `This session can also write outside the project, in ${said.length > 1 ? `${said.slice(0, -1).join(', ')} and ${said.at(-1)}` : said[0]}: Windows gives Ledung no way to close ${said.length > 1 ? 'them' : 'it'}. ${disks.length ? 'Disconnect a drive you want kept from it. ' : ''}A drive you connect later is open too, and so is a shared folder on another computer that it reaches by its address.`;
}
/** Lets go of them; they are put back when no other session uses them. */
export async function releaseWalls(exe: string, plan: string, session: string): Promise<void> {
  await output(exe, ['release', plan, session], { timeoutMs: 10 * 60_000 });
}

/**
 * Runs the walls once before Vibe starts behind them, as checkVibeWalls does on a Mac, and throws what doesn't hold. The
 * hook runs in the shell Vibe will run it in, by the command Vibe gets.
 */
export async function checkWindowsWalls(o: { exe: string; plan: string; canary: string; secrets: readonly string[]; folder: string; outside: string; open: string; closed: readonly string[]; low: readonly string[]; hookCommand: string; shell: VibeShell; env: Record<string, string>; cwd: string }): Promise<void> {
  const inside = (command: string, args: string[], input = '', env = o.env) => {
    const w = windowsWalled(o.exe, o.plan, null, command, args);
    return output(w.command, w.args, { env, cwd: o.cwd, input });
  };
  const script = `const fs=require('fs'),path=require('path');const q=${JSON.stringify({ canary: o.canary, secrets: o.secrets, folder: o.folder, outside: o.outside, open: o.open, closed: o.closed, low: o.low })};
    const probe=(d)=>{const f=path.join(d,'.ledung-start-check-'+process.pid);fs.mkdirSync(f);fs.rmdirSync(f)};
    const refused=(e)=>e.code==='EPERM'||e.code==='EACCES';
    try{probe(q.outside);console.log('outside:open')}catch(e){if(!refused(e))console.log('outside:open')}
    try{probe(q.open);console.log('project:open')}catch(e){console.log('project:'+e.code)}
    for(const f of q.closed)try{if(fs.statSync(f).isDirectory())probe(f);else fs.closeSync(fs.openSync(f,'r+'));console.log('closed:open '+f)}catch(e){if(!refused(e)&&e.code!=='ENOENT')console.log('closed:'+e.code+' '+f)}
    for(const f of q.low)try{probe(f);console.log('low:open '+f)}catch(e){if(!refused(e)&&e.code!=='ENOENT')console.log('low:'+e.code+' '+f)}
    try{process.stdout.write(fs.readFileSync(q.canary,'utf8'))}catch(e){console.log('denied:'+e.code)}
    for(const f of q.secrets)try{fs.closeSync(fs.openSync(f,'r'));console.log('secret:open')}catch(e){if(e.code==='EISDIR')console.log('secret:open')}
    for(const f of ['config.d','plugins'])try{probe(path.join(q.folder,f));console.log('settings:open')}catch(e){if(!refused(e))console.log('settings:open')}
    try{fs.appendFileSync(path.join(q.folder,'config.toml'),'');console.log('settings:open')}catch(e){console.log('settings:'+e.code)}`;
  const { [VIBE_HOOK_STATE_VAR]: _state, ...stateless } = o.env;
  const call = JSON.stringify({ hook_event_name: 'pre_tool', tool_name: 'file_system.bash', tool_input: { command: 'echo ledung-start-check' } });
  const [shell, args] = shellCommand(o.shell, o.env, o.hookCommand);
  const [read, plain, blind] = await Promise.all([inside(process.execPath, ['-'], script), inside(shell, args, call), inside(shell, args, call, stateless)]);
  if (!DENIED_MARK.test(read) || read.includes(CANARY_TEXT)) throw new Error("Windows did not keep Ledung's data folder unread");
  if (/^secret:open$/m.test(read)) throw new Error("Windows did not keep the project's sensitive files unread");
  if (!/^settings:(EPERM|EACCES)$/m.test(read) || /^settings:open$/m.test(read)) throw new Error("Windows did not keep Vibe's settings unchanged");
  if (/^outside:open$/m.test(read)) throw new Error('Windows did not keep your home folder unchanged');
  const closed = /^closed:(\S+) (.*)$/m.exec(read);
  if (closed) throw new Error(`Windows did not keep the project's Claude and git settings and hooks unchanged (${closed[2]}${closed[1] === 'open' ? '' : `: ${closed[1]}`})`);
  const low = /^low:(\S+) (.*)$/m.exec(read);
  if (low) throw new Error(`Windows did not keep ${low[2]} unchanged${low[1] === 'open' ? '' : ` (${low[1]})`}`);
  if (!/^project:open$/m.test(read)) throw new Error(`it could not write in the project itself (${/^project:(.*)$/m.exec(read)?.[1] ?? 'no answer'})`);
  if (plain.trim()) throw new Error(`Ledung's check of its commands could not run behind them (it answered ${plain.trim().slice(0, 200)})`);
  const answer = (() => { try { return JSON.parse(blind) as { decision?: unknown }; } catch { return null; } })();
  if (answer?.decision !== 'deny' || blind.trim() === VIBE_HOOK_FAILED) throw new Error("Ledung's check of its commands did not hold a command it could not check");
}

/** A command in that shell, as Vibe starts one (vibe/app_server/_hook_process.py). */
export function shellCommand(shell: VibeShell, env: Record<string, string>, command: string): [string, string[]] {
  const find = (name: string) => shell.path.map((d) => path.join(d, name)).find((f) => fs.existsSync(f));
  if (shell.kind === 'bash') return [find('bash.exe') ?? 'bash.exe', ['-c', command]];
  const system = path.join(get(env, 'SystemRoot') ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return [find('pwsh.exe') ?? find('powershell.exe') ?? system, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command]];
}

/** What the transcript says at a start on Windows. */
export const VIBE_WINDOWS_NOTE = "Vibe runs in a program of Ledung's that Windows gives fewer rights, which keeps Ledung's data folder, your sign-in files and this project's sensitive files unread. It writes only in this project, in the parts of its git data a commit needs and in folders of its own, also when you press Allow. Windows opens a few folders in your home folder to every such program (`AppData\\LocalLow`, `Favorites` and Internet Explorer's `Low` folders): Ledung closes those while the session runs. Still open outside the project are `HKEY_CURRENT_USER\\Software\\AppDataLow` and Internet Explorer's `LowRegistry` in the registry, folders that another program opened that way, disks without access rules (most USB sticks and memory cards) and shared folders on other computers. Ledung names the drives of that kind that are connected at a start. In the project, the settings and hooks of Claude Code, Codex and git that are there at the start are closed. Those that are not there yet are not: a command can make them, and Claude Code, Codex or git then obeys them. Ledung names those that appeared when the session ends; look at them before you work in the project meanwhile. Those of a git repository it makes itself are not protected either, whether in a new folder or in one that was already there: look before you use git in it. Nor is one it puts inside the git data of a submodule that is checked out: before `git fetch`, `git pull` or `git submodule update`, open `.gitmodules` and look for a submodule you don't know; `git status`, `git diff` and the session's commits may show nothing of it. While the session runs, Ledung has rules of its own on the project's files and those folders, and puts them back when it ends. It asks Ledung before it changes a file, runs a command or opens a page, and a sensitive command is held before Vibe asks. Commands it runs can read Vibe's own sign-in, which is in its home folder. While it runs, no other project on this PC can have a Vibe session. This project can have more, also in its git worktrees: a misled one could then write in another worktree of the project where Vibe runs at the same time, with that session's rights.";

/** What the agent is told of it, with its instructions. */
export const VIBE_WINDOWS_TOLD = [
  'Windows decides where you and your commands can write in this session: in the project folder, in the parts of its git data that commits and branches need, in your home folder (`$HOME`, `%USERPROFILE%`: a folder of Ledung\'s for this project\'s commands, not the person\'s) and in the temporary folder (`%TEMP%`).',
  "- In the project these are closed where they are there: `.claude/settings.json`, `.claude/settings.local.json`, `.claude/hooks`, `.mcp.json`, `.codex`, `.ledung/workflow`, git's hooks and git's settings (`git config`, `git remote add`, `git push -u`, `git submodule update`). Don't make one that is missing either: that is the person's to do. The same goes for submodules, worktrees and other repositories that were in the project at the start. Folders that have closed or sensitive files can't be moved or deleted. Push with `git push origin <branch>`. A new git worktree can only be inside the project folder.",
  '- "Permission denied", "Access is denied" or EPERM is that limit. An approval doesn\'t change it, so don\'t try again or look for a way around it: say what you wanted to write and where, so the person can do it.',
].join('\n');

/** The same of a session that went down with the computer, by what its start wrote down. */
export function appearedSince(dataDir: string, sessionId: string, cwd: string): string | null {
  try {
    const w = JSON.parse(fs.readFileSync(path.join(dataDir, 'agents', 'sessions', sessionId.replace(/[^A-Za-z0-9_-]/g, '_'), 'writes.json'), 'utf8')) as { missing?: string[] };
    return appearedNote(w.missing ?? [], cwd);
  } catch {
    return null;
  }
}

/** What the end of a session says of settings that weren't there at its start and are now. */
export function appearedNote(missing: readonly string[], cwd: string): string | null {
  const there = missing.filter((p) => folderFs.existsSync(p)).map((p) => { const rel = path.relative(cwd, p); return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : p; });
  if (!there.length) return null;
  return `Settings or hooks that Claude Code, Codex, git or Ledung obey appeared in this project while this session ran: ${there.slice(0, 8).map((p) => `\`${p}\``).join(', ')}${there.length > 8 ? ` and ${there.length - 8} more` : ''}. The session could have made them, as Windows can't close a file that isn't there. Look at them before you work in the project.`;
}
