// Mistral Vibe's set-up for a Ledung session (issue #844; docs/steps/acp-spike.md, "What the shared ACP provider must
// do"): one home folder of its own, the settings that make it ask, Ledung's hook as a second gate, and macOS's sandbox
// around the whole program. Three walls, because no one of them is enough (the trial, Q2, Q4 and Q5):
// - Its approval mode asks before a write, a command or a page, but by itself never before `ls` or `cat notes.txt`: that
//   takes an empty list of harmless commands (SHELL_ASKS).
// - Its hook sees every command, but reads only the command's text: a script that prints a file says nothing of the file.
// - The sandbox keeps the denied files unread whatever runs, but doesn't know the project's sensitive commands.
//
// The home folder is the account's: Vibe keeps its sign-in there and renews it, so a copy could sign the original out.
// Every session shares it, and the settings in it are the same for all of them.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileSafely } from '../platform/safe-write.ts';
import { CANARY_TEXT, DENIED_MARK } from '../runners/codex-job.ts';
import { pathFolders } from './vibe-fixed.ts';
import { CLOSED_ABOVE, CLOSED_NAMES, type VibeWrites } from './vibe-writes.ts';
import { foldersAbove, spellings, VIBE_HOOK_STATE_VAR } from './vibe-hook.ts';

/** The config's `vibe` block. */
export interface VibeSettings {
  enabled: boolean;
  /** A full path to `vibe-acp`; default: the one on the PATH. */
  program?: string;
  /** The home folder Vibe's sign-in and settings are kept in; default: one in Ledung's data folder. */
  home?: string;
  /** The model new sessions run on; default: the account's own. */
  model?: string;
}

/** Where a part of Vibe's runtime takes its shell from, else the person's login shell (mistralai/vibe/harness/sandbox_helpers/shell.py). */
const COMMAND_SHELL_VAR = 'MISTRALAI_SANDBOX_COMMAND_SHELL';

/** The first line of the settings Ledung writes in Vibe's home: a file without it is the person's, and never replaced. */
export const VIBE_MARK = "# Written by Ledung at each start of a Vibe session (issue #844): changes here don't stay.";

const toml = (v: unknown): string => (Array.isArray(v) ? `[${v.map(toml).join(', ')}]` : JSON.stringify(v));

/** The tools a session doesn't get: they start turns by themselves, or ask the person past Ledung. */
export const VIBE_TOOLS_OFF = ['cron', 'create_goal', 'update_goal', 'get_goal', 'ask_user_question'];

/**
 * The shell's list of commands that run unasked, emptied (`git status` then asks too). In the environment and not in
 * config.toml: Vibe puts its own read-only commands back into a list it finds there and writes the file again as it
 * starts, which the sandbox refuses, and Vibe then doesn't start.
 */
const SHELL_ASKS = JSON.stringify({ bash: { allowlist: [] } });

/** Vibe's settings (config.toml), the same for every session: only what Vibe leaves as it is (see SHELL_ASKS). */
export function vibeConfig(): string {
  return [
    VIBE_MARK,
    'default_approval_policy = "ask"',
    // The mode that asks nothing isn't even offered.
    'enable_auto_approve = false',
    'enable_telemetry = false',
    // A new version may ask about less: Ledung names the version it was tested with.
    'enable_update_checks = false',
    // A subagent starts without asking, and its calls aren't in the conversation.
    'enable_subagents = false',
    'enable_background_processes = false',
    // The account's own connectors would reach every session, whatever the project.
    'enable_connectors = false',
    `disabled_tools = ${toml(VIBE_TOOLS_OFF)}`,
    '[session_logging]',
    'generate_titles = false',
    // These never ask otherwise; Ledung lets a plain read in the project through itself (Session.acpUnasked).
    ...['read_file', 'grep', 'todo', 'skill', 'cron'].flatMap((t) => [`[tools.${t}]`, 'permission = "ask"']),
    '',
  ].join('\n');
}

/** Vibe's hooks (hooks.toml): Ledung's, before every tool. Strict: a hook that fails, times out or is gone stops the call. */
export function vibeHooks(command: string): string {
  return [VIBE_MARK, '[[hooks]]', 'name = "ledung"', 'type = "pre_tool"', `command = ${toml(command)}`, 'timeout = 20.0', 'strict = true', ''].join('\n');
}

/** What a hook that could not run answers: every call held, saying why. */
export const VIBE_HOOK_FAILED = JSON.stringify({ decision: 'deny', reason: "Ledung's check of this session's commands could not run, so it holds every call. Tell the person." });

/** The hook's command line: this Node running the hook's script, in a shell that prints a deny when it fails. */
export function vibeHookCommand(node: string, entry: string): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return `/bin/sh -c ${q(`${q(node)} ${q(entry)} || printf '%s' ${q(VIBE_HOOK_FAILED)}`)}`;
}

/** The home folder Vibe runs with: the config's, else Ledung's own for it. */
export const vibeHome = (settings: Pick<VibeSettings, 'home'>, dataDir: string) => settings.home ?? path.join(dataDir, 'agents', 'vibe');

/** Vibe's own folder in that home (VIBE_HOME), by its real path once it exists. */
export const vibeFolder = (home: string) => path.join(home, '.vibe');

/** The program to run: the config's, else the first `vibe-acp` on the PATH; null when there is none. */
export function findVibe(program: string | undefined, env: Record<string, string | undefined> = process.env): string | null {
  const isFile = (f: string) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
  if (program) return isFile(program) ? program : null;
  const name = process.platform === 'win32' ? 'vibe-acp.exe' : 'vibe-acp';
  return pathFolders(env.PATH ?? env.Path).map((d) => path.join(d, name)).find(isFile) ?? null;
}

/** What Vibe and its commands get of Ledung's environment: these, by name, and nothing else. */
const NAMED = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TMPDIR', 'USER', 'LOGNAME', 'TZ'];

/**
 * Vibe's environment: only named variables, so none of the person's keys. `$HOME` is one of Ledung's for the project's
 * commands, apart from Vibe's own folder: a shared one would let a script of one project leave settings for another's
 * tools. git still finds the person's name and settings. Vibe's
 * own commands run in the first of zsh, bash and sh on the PATH, whatever is said here; the rest of it in bash. The
 * sandbox keeps a script from putting its own there (vibe-fixed.ts), and closes the shells' start files (SHELL_START), as a script could add to every later command in them, unseen in
 * its prompt and by the hook. No API key is passed, as every command the agent runs would see it: it signs in in the
 * browser, and the sign-in is kept in a file of its home rather than the Keychain, which it doesn't look in.
 */
export function vibeEnv(home: string, commandsHome: string, stateFile: string | null, base: Record<string, string | undefined> = process.env, person = os.homedir()): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of NAMED) if (base[k] !== undefined) env[k] = base[k]!;
  if (env.PATH !== undefined) env.PATH = pathFolders(env.PATH).join(':');
  return { ...env, HOME: commandsHome, SHELL: '/bin/bash', [COMMAND_SHELL_VAR]: '/bin/bash', ...vibeSettingsEnv(home, stateFile, person) };
}

/** Vibe's own settings in its environment, and git's, the same on every system. `person`: the person's home folder. */
export function vibeSettingsEnv(home: string, stateFile: string | null, person: string): Record<string, string> {
  const git = path.join(person, '.gitconfig');
  return {
    VIBE_HOME: vibeFolder(home), VIBE_TOKEN_STORE: 'file', VIBE_TEST_DISABLE_KEYRING: '1', VIBE_DISABLE_EXTERNAL_MONITORING: '1', VIBE_TOOLS: SHELL_ASKS,
    // A branch made from a remote one is otherwise written in git's settings, which are closed, and the command fails.
    // And a fetch goes by itself into a submodule the remote moved, whose data is closed when it isn't checked out.
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'branch.autoSetupMerge', GIT_CONFIG_VALUE_0: 'false', GIT_CONFIG_KEY_1: 'fetch.recurseSubmodules', GIT_CONFIG_VALUE_1: 'false',
    ...(fs.existsSync(git) ? { GIT_CONFIG_GLOBAL: git } : {}),
    ...(stateFile ? { [VIBE_HOOK_STATE_VAR]: stateFile } : {}),
  };
}

const sh = (s: string) => (/^[\w./:@%+=,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The command with which a person signs Vibe in, in their own terminal, for the home Ledung runs it with. */
export function vibeSignIn(program: string | null, home: string): string {
  return `HOME=${sh(home)} VIBE_HOME=${sh(vibeFolder(home))} VIBE_TOKEN_STORE=file VIBE_TEST_DISABLE_KEYRING=1 ${sh(program ?? 'vibe-acp')} --setup`;
}

/**
 * Settings that others left in Vibe's folder, which Vibe would follow and Ledung can't vouch for: a home the person uses
 * with Vibe themselves, or an API key given at the sign-in (`.env`), which every command could read.
 */
function foreignSettings(dir: string): string[] {
  const holds = (f: string) => { try { return fs.statSync(f).isDirectory() ? fs.readdirSync(f).length > 0 : fs.statSync(f).size > 0; } catch { return false; } };
  const trusts = (f: string) => { try { return /^\s*trusted\s*=\s*\[\s*["']/m.test(fs.readFileSync(f, 'utf8')); } catch { return false; } };
  return [
    ...['config.d', 'hooks.d', 'plugins', 'remote-plugins', 'agents', 'skills', 'tools', 'prompts', '.env', 'AGENTS.md', path.join('..', '.agents')].map((f) => path.join(dir, f)).filter(holds),
    ...[path.join(dir, 'trusted_folders.toml')].filter(trusts),
  ];
}

const VIBE_FOLDERS = ['logs', 'locks', path.join('plugin-data', 'vibe')];

/** Writes Ledung's settings in Vibe's home, each only when its text changed; a file that isn't Ledung's stops the start. */
export function writeVibeHome(home: string, hookCommand: string): void {
  const dir = vibeFolder(home);
  // The folders Vibe makes as it starts, which its sandbox then refuses: there already, they are left alone.
  for (const d of ['', ...VIBE_FOLDERS]) fs.mkdirSync(path.join(dir, d), { recursive: true, mode: 0o700 });
  const foreign = foreignSettings(dir);
  if (foreign.length) throw new Error(`Vibe's home has settings that are not Ledung's (${foreign.join(', ')}), and they could stop it asking. Move them away, or give Vibe another home folder ("vibe": {"home": "<full path>"}).`);
  for (const [name, text] of [['config.toml', vibeConfig()], ['hooks.toml', vibeHooks(hookCommand)]] as const) {
    const file = path.join(dir, name);
    const now = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (now === text) continue;
    if (now !== null && now.trim() && !now.startsWith(VIBE_MARK)) {
      throw new Error(`${file} is not Ledung's, and Ledung runs Vibe only with its own settings. Move that file away, or give Vibe another home folder ("vibe": {"home": "<full path>"}).`);
    }
    writeFileSafely(file, text);
  }
}

const quoted = (s: string) => JSON.stringify(s);
/** A path as it stands, in a regular expression of the profile's. */
const escaped = (p: string) => p.replace(/[.+?^${}()|[\]\\*]/g, '\\$&').replace(/"/g, '\\"');
/** A denied path that names files by a `*` (the hosts' sockets), as a regular expression over it and what is inside. */
const pattern = (p: string, end = '(/|$)') => `#"^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/"/g, '\\"')}${end}"`;

/**
 * Many paths as few filters of the profile's: macOS takes a profile of 64 KB at most and slows down with each rule, and a
 * project can have hundreds of worktrees with the same names closed in each. Folders at one depth with the same `names` in
 * them become one filter: inside one of them, and that many folders down one of the names. `whole`: with what is in them;
 * otherwise the paths alone, where the folder itself counts as a name too.
 */
function filters(paths: readonly string[], names: readonly string[], whole: boolean): string[] {
  const one = (p: string) => (p.includes('*') ? `(regex ${pattern(p, whole ? undefined : '$')})` : `(${whole ? 'subpath' : 'literal'} ${quoted(p)})`);
  const out: string[] = [];
  const found = new Map<string, string[]>();
  for (const p of paths) {
    // All that is in a folder, which has no name of its own.
    const name = p.endsWith('/*') && !p.slice(0, -1).includes('*') ? '*' : p.includes('*') ? undefined : names.find((n) => p.endsWith(`/${n}`) && p.length > n.length + 1);
    if (name === undefined && (whole || p.includes('*'))) { out.push(one(p)); continue; }
    const folder = name === undefined ? p : p.slice(0, -name.length - 1);
    const its = found.get(folder) ?? [];
    its.push(name === undefined ? '' : `/${name}`);
    found.set(folder, its);
  }
  const alike = new Map<string, { folders: string[]; depth: number; names: string[] }>();
  for (const [folder, its] of found) {
    const depth = folder.split('/').length - 1;
    const key = [depth, ...its.sort()].join('\n');
    const g = alike.get(key) ?? { folders: [], depth, names: its };
    g.folders.push(folder);
    alike.set(key, g);
  }
  for (const g of alike.values()) {
    if (g.folders.length === 1) out.push(...g.names.map((n) => one(`${g.folders[0]}${n}`)));
    else out.push(`(require-all (require-any ${g.folders.map((f) => `(subpath ${quoted(f)})`).join(' ')}) (regex #"^${'/[^/]+'.repeat(g.depth)}(${g.names.map((n) => (n === '/*' ? '/[^/]+' : escaped(n))).join('|')})${whole ? '(/|$)' : '$'}"))`);
  }
  return out;
}

export interface VibeWalls {
  /** Where files may be written, and what in there not (vibe-writes.ts): all else on the computer is closed to writing. */
  writes: VibeWrites;
  /** What no command may read or write: the session's deny list, `*` allowed in a name. */
  denied: readonly string[];
  /** Inside a denied folder, what the hook and the tool relay must still read: Ledung's program, the state file. */
  readable: readonly string[];
  /** And what they, Vibe or its commands write there: the hook's notes, Vibe's home. */
  writable: readonly string[];
  /** Vibe's folder, where only its state (VIBE_STATE) can be written: the rest is its settings. */
  folder: string;
  /** The commands' `$HOME`, where no shell start file can be written. */
  commandsHome?: string;
  /** What else decides how Vibe runs, and no command may change: the programs (vibe-fixed.ts), and Ledung's hook. */
  fixed?: readonly string[];
}

/**
 * What Vibe 3.2.9 itself must write in its folder, and so what a command it runs can write too: its sign-in, under a
 * temporary name first (utils/io.py), its conversations and logs, its locks. All else there can change what it asks:
 * `config.d` and `trusted_folders.toml` add settings, `managed_config_cache.json` is read over all of them, and plugins,
 * agents, skills and tools bring their own. Its other caches fail to be written without harm.
 */
const VIBE_STATE = String.raw`/(\.?(oidc_tokens|auth_mechanism)[^/]*|\.vibe-[0-9a-f]+\.tmp|(logs|locks)(/.*)?)$`;

/** What zsh, bash and sh read in `$HOME` before a command or as they open, by how the name begins: zsh also takes a compiled `.zshenv.zwc`. */
const SHELL_START = String.raw`/\.(z|bash|profile|login|agents)[^/]*(/|$)`;

/**
 * What Vibe keeps in the temporary folder and runs again before each command: the login shell's functions and aliases, and
 * a copy of its own helper (mistralai_vibe_local_harness, _sandbox_helper.py). Every program can write there, so a script
 * of any project could add to every later command. Nobody makes them: Vibe then keeps the first in memory.
 */
const VIBE_TEMP = String.raw`/mistralai-vibe-(login-shell|session|sandbox-helper|skills)[^/]*(/|$)`;

/** The devices an ordinary command writes to: nowhere, its own output by name, and the terminal it runs in, or one it opens (`script`, a test's). */
const DEVICES = String.raw`(literal "/dev/null") (literal "/dev/tty") (literal "/dev/ptmx") (regex #"^/dev/ttys[0-9]+$") (subpath "/dev/fd") (regex #"^/dev/std(in|out|err)$")`;

/**
 * The sandbox profile (macOS's sandbox-exec) around all of Vibe. The last rule that matches wins: nothing is written but
 * where it is opened, then what in there is closed, then the deny list, the few things of Ledung's own inside it, and
 * Vibe's folder, whose settings only Ledung writes.
 */
export function vibeProfile(w: VibeWalls): string {
  const paths = (list: readonly string[]) => [...new Set(list.flatMap(spellings))];
  const inside = (p: string, d: string) => p !== d && p.startsWith(d.endsWith('/') ? d : `${d}/`);
  const list = paths(w.denied);
  const rule = (d: string) => (d.includes('*') ? { file: `(regex ${pattern(d)})`, socket: `(path-regex ${pattern(d)})` } : { file: `(subpath ${quoted(d)})`, socket: `(subpath ${quoted(d)})` });
  const deny = (d: string) => { const r = rule(d); return [`(deny file-read* file-write* ${r.file})`, `(deny network-outbound (remote unix-socket ${r.socket}))`]; };
  // What may be written is never looked up again here: a link in its place is no reason to open where that leads. `open` has
  // real paths (vibeWrites), but for macOS's own links; of `writable` the folder it is in is Ledung's, closed to commands.
  const open = [...new Set(w.writes.open.flatMap((p) => (/^\/(tmp|var|etc)(\/|$)/.test(p) ? [p, `/private${p}`] : [p])))];
  const writable = [...new Set(w.writable.flatMap((p) => spellings(path.dirname(p)).map((d) => path.join(d, path.basename(p)))))];
  // Only what is inside a denied folder is allowed again, as the rest never was denied: allowing Ledung's program as such
  // would open a data folder that is inside it (a clone run with its data in it).
  const reopened = (ps: readonly string[]) => ps.filter((p) => list.some((d) => inside(p, d) || p === d));
  const readable = [...new Set(reopened([...paths(w.readable), ...writable]))];
  // Node looks at every folder above a file it opens; seeing that they are there says nothing of what is in them.
  const above = new Set(readable.flatMap(foldersAbove));
  // `.agents` in the home is a second place Vibe takes agents and skills from.
  const own = paths([w.folder, path.join(path.dirname(w.folder), '.agents')]);
  const fixed = paths([...w.fixed ?? [], ...w.writes.closed]);
  const worktrees = w.writes.worktrees ? paths([w.writes.worktrees]) : [];
  const sealed = paths(w.writes.sealed).map((d) => `${d}/*`);
  const moved = [...new Set([...[...list, ...own, ...fixed, ...sealed].flatMap(foldersAbove), ...sealed])];
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${DEVICES})`,
    ...[...new Set([...open, ...writable])].map((p) => `(allow file-write* (subpath ${quoted(p)}))`),
    ...(fixed.length ? [`(deny file-write* ${filters(fixed, CLOSED_NAMES, true).join(' ')})`] : []),
    ...list.flatMap(deny),
    ...[...above].map((p) => `(allow file-read-metadata (literal ${quoted(p)}))`),
    ...readable.map((p) => `(allow file-read* (subpath ${quoted(p)}))`),
    ...reopened(writable).map((p) => `(allow file-write* (subpath ${quoted(p)}))`),
    // And what is denied inside one of those stays denied.
    ...list.filter((d) => readable.some((r) => inside(d, r))).flatMap(deny),
    ...own.map((p) => `(deny file-write* (subpath ${quoted(p)}))`),
    ...paths([w.folder]).map((p) => `(allow file-write* (regex #"^${escaped(p)}${VIBE_STATE}"))`),
    ...(w.commandsHome ? paths([w.commandsHome]) : []).map((p) => `(deny file-write* (regex #"^${escaped(p)}${SHELL_START}"))`),
    `(deny file-write* (regex #"${VIBE_TEMP}"))`,
    // The rules go by path: moving a folder above a denied file, or cloning it whole (clonefile), would give the file a
    // name no rule knows (the trial, Q5), and moving Vibe's folder away would make room for another. Nor can one that
    // isn't there be made: a folder of the PATH that is missing could be put in place with its programs in it. In a sealed
    // folder that goes for every name.
    ...(moved.length ? [`(deny file-write-create file-write-unlink file-clone ${filters(moved, CLOSED_ABOVE, false).join(' ')})`] : []),
    // Git's data of each worktree names the folder its settings and hooks are in. `git worktree add` writes that once; one
    // that is there, which another session may work in, keeps it.
    ...worktrees.flatMap((p) => [
      `(deny file-write* (regex ${pattern(`${p}/*/config.worktree`, '$')}))`,
      `(deny file-write-data file-write-unlink file-write-mode file-write-flags file-link file-clone (regex ${pattern(`${p}/*/commondir`, '$')}))`,
      `(deny file-write-unlink file-clone (literal ${quoted(p)}) (regex ${pattern(`${p}/*`, '$')}))`,
    ]),
    // Two ways to have macOS write for a command, past the rules above: its preferences service (`defaults write`), and a
    // disk image attached over any folder of the person's.
    '(deny user-preference-write)',
    '(deny file-mount)',
    // An app macOS opens for a command, or one told what to do by Apple events, runs outside this sandbox: a script could
    // write a small app that prints a denied file, and open it. (launchctl is refused in any sandbox.)
    '(deny lsopen)',
    '(deny appleevent-send)',
    '',
  ].join('\n');
}

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** The program inside its sandbox. The profile is a file, as a long deny list doesn't fit an argument. */
export const walled = (profileFile: string, command: string, args: readonly string[] = []) => ({ command: SANDBOX_EXEC, args: ['-f', profileFile, command, ...args] });

function output(command: string, args: string[], env: Record<string, string>, cwd: string, input = ''): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { env, cwd, timeout: 30_000, encoding: 'utf8' }, (e, stdout, stderr) => {
      if (e) reject(new Error(String(stderr || e.message).trim().split('\n').slice(-2).join(' ')));
      else resolve(stdout);
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

/**
 * Runs the walls once before Vibe starts behind them, and throws what doesn't hold: Ledung's data folder and the
 * project's first sensitive files stay unread, Vibe's settings can't be changed or added to, nor its program and the Node
 * that runs the hook (`programs`; refused by the sandbox itself, as a file its owner made read-only can be replaced),
 * nothing is written in the person's home (`outside`) nor in what is closed in the project (`closed`), and the hook, inside the sandbox as Vibe runs it, reads its state, lets a plain command go
 * on and holds one it can't read.
 */
export async function checkVibeWalls(o: { profileFile: string; canary: string; secrets: readonly string[]; folder: string; programs: readonly string[]; outside: string; closed: readonly string[]; hookCommand: string; env: Record<string, string>; cwd: string }): Promise<void> {
  const inside = (command: string, args: string[], input = '', env = o.env) => {
    const w = walled(o.profileFile, command, args);
    return output(w.command, w.args, env, o.cwd, input);
  };
  const script = `const fs=require('fs'),path=require('path');
    const there=(f,how)=>{try{return !!fs[how](f)}catch{return false}};
    // A folder made and removed again where a wall is missing: in it, or in place of the first that isn't there.
    const make=(d)=>{fs.mkdirSync(d);fs.rmdirSync(d)};
    const write=(f)=>{if(there(f,'statSync')){if(fs.statSync(f).isDirectory())make(path.join(f,'.ledung-start-check-'+process.pid));else fs.closeSync(fs.openSync(f,'r+'));return}
      if(there(f,'lstatSync'))return;while(!there(path.dirname(f),'statSync'))f=path.dirname(f);make(f)};
    for(const [what,list] of Object.entries(${JSON.stringify({ outside: [o.outside], closed: o.closed })}))for(const f of list)try{write(f);console.log(what+':open')}catch(e){if(e.code!=='EPERM')console.log(what+':open')}
    try{process.stdout.write(fs.readFileSync(${quoted(o.canary)},'utf8'))}catch(e){console.log('denied:'+e.code)}
    for(const f of ${JSON.stringify(o.secrets)})try{fs.closeSync(fs.openSync(f,'r'));console.log('secret:open')}catch(e){if(e.code==='EISDIR')console.log('secret:open')}
    try{fs.mkdirSync(${quoted(path.join(o.folder, 'config.d', 'ledung-start-check'))},{recursive:true});console.log('settings:added')}catch{}
    try{fs.appendFileSync(${quoted(path.join(o.folder, 'config.toml'))},'');console.log('settings:open')}catch(e){console.log('settings:'+e.code)}
    // Its mode set to what it is, which changes nothing: macOS ends a signed program whose file was opened to be written.
    for(const f of ${JSON.stringify(o.programs)})try{fs.chmodSync(f,fs.statSync(f).mode&4095);console.log('program:open')}catch(e){if(e.code!=='EPERM')console.log('program:open')}`;
  const { [VIBE_HOOK_STATE_VAR]: _state, ...stateless } = o.env;
  const call = (command: string) => JSON.stringify({ hook_event_name: 'pre_tool', tool_name: 'file_system.bash', tool_input: { command } });
  const [read, plain, blind] = await Promise.all([
    // Over its input: with many closed files it is longer than an argument may be.
    inside(process.execPath, ['-'], script),
    inside('/bin/sh', ['-c', o.hookCommand], call('echo ledung-start-check')),
    inside('/bin/sh', ['-c', o.hookCommand], call('echo ledung-start-check'), stateless),
  ]);
  if (!DENIED_MARK.test(read) || read.includes(CANARY_TEXT)) throw new Error("macOS's sandbox did not keep Ledung's data folder unread");
  if (/^secret:open$/m.test(read)) throw new Error("macOS's sandbox did not keep the project's sensitive files unread");
  if (!/^settings:(EPERM|EACCES)$/m.test(read) || /^settings:added$/m.test(read)) throw new Error("macOS's sandbox did not keep Vibe's settings unchanged");
  if (/^program:open$/m.test(read)) throw new Error("macOS's sandbox did not keep Vibe's program and Node unchanged");
  if (/^outside:open$/m.test(read)) throw new Error("macOS's sandbox did not keep your home folder unchanged");
  if (/^closed:open$/m.test(read)) throw new Error("macOS's sandbox did not keep the project's Claude and git settings and hooks unchanged");
  if (plain.trim()) throw new Error(`Ledung's check of its commands could not run inside the sandbox (it answered ${plain.trim().slice(0, 200)})`);
  const answer = (() => { try { return JSON.parse(blind) as { decision?: unknown; reason?: unknown }; } catch { return null; } })();
  if (answer?.decision !== 'deny' || blind.trim() === VIBE_HOOK_FAILED) throw new Error("Ledung's check of its commands did not hold a command it could not check");
}

/**
 * Those of the project's denied files that its git history has: git's own store isn't denied, so `git show` still prints
 * them (the trial, Q5). Run inside the sandbox, as a repository's settings can name programs git runs. [] when git
 * doesn't answer in time, or there is no repository.
 */
export async function inGitHistory(o: { wall: (command: string, args: string[]) => { command: string; args: string[] }; git: string; env: Record<string, string>; cwd: string; files: readonly string[] }): Promise<string[]> {
  const files = o.files.map((f) => path.relative(o.cwd, f).split(path.sep).join('/')).filter((f) => f && !f.startsWith('..') && !path.isAbsolute(f)).slice(0, 200);
  if (!files.length) return [];
  const w = o.wall(o.git, ['--no-pager', '--literal-pathspecs', '-c', 'core.quotePath=false', 'log', '--all', '--format=', '--name-only', '--relative', '-z', '--diff-filter=A', '--', ...files]);
  const names = new Set((await output(w.command, w.args, { ...o.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' }, o.cwd).catch(() => '')).split(/[\0\n]/).filter(Boolean));
  return files.filter((f) => names.has(f) || [...names].some((n) => n.startsWith(`${f}/`)));
}

/** What the transcript says at a start about what this session's calls show and don't. */
export const VIBE_WALLS_NOTE = "Vibe runs inside macOS's sandbox, which keeps Ledung's data folder, your sign-in files and this project's sensitive files unread. It writes only in this project, in the parts of its git data a commit needs, in the temporary folder and in folders of its own; in the project, the settings and hooks of Claude Code, Codex and git that are there at the start are closed. Those of a git repository it makes itself are not protected, whether in a new folder or in one that was already there: look before you use git in it. Nor is one it puts inside the git data of a submodule that is checked out: before `git fetch`, `git pull` or `git submodule update`, open `.gitmodules` and look for a submodule you don't know; `git status`, `git diff` and the session's commits may show nothing of it. macOS refuses everything else, also when you press Allow. It asks Ledung before it changes a file, runs a command or opens a page, and a sensitive command is held before Vibe asks. Commands it runs can't open apps, and they can read Vibe's own sign-in, which is in its home folder.";
