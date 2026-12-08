// Which Claude Code a session on this computer runs (issue #341): the user's own installed `claude` by default,
// so Ledung is a front end to the user's Claude Code (#339 point 3), or the copy the Agent SDK installs with
// Ledung when the config asks for it. The SDK names the Claude Code it was built against in its package.json
// (`claudeCodeVersion`), and `claude --version` prints "2.1.304 (Claude Code)" without signing in or spending
// tokens (checked 2026-10-27 on 2.1.295 and 2.1.304). One older than CLAUDE_FLOOR, one whose version can't be
// read, or none at all is never run: sessions are refused and the page says how to install or update it; nothing
// falls back silently (Martin, 2026-10-27). Since every publish takes the newest SDK (#540), one between the floor
// and the SDK's own version runs, with a warning and a "Run claude update" button (Simon, 2026-12-02, question #2669).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ClaudeCodeView, ClaudeProgramInfo } from '../shared/protocol.ts';
import { PACKAGED } from '../platform/paths.ts';
import { exercisedLine } from '../platform/exercised.ts';
import { stepsText, type SetupStep } from '../shared/setup-steps.ts';

const SDK = '@anthropic-ai/claude-agent-sdk';

/** The config's "claudeExecutable": "installed", "bundled", or a full path to a Claude Code program. */
export type ClaudeSetting = string;

/**
 * The Claude Code binary the Agent SDK starts on this computer when it is given none, found the way the SDK
 * finds it (its platform package; on Linux the musl build first where there is no glibc); null when none is installed.
 */
export function sdkClaudeBinary(resolve: (id: string) => string = createRequire(import.meta.resolve(SDK)).resolve): string | null {
  const exe = process.platform === 'win32' ? '.exe' : '';
  const arch = process.arch;
  let packages = [`${SDK}-${process.platform}-${arch}`];
  if (process.platform === 'linux') {
    const report = process.report?.getReport?.() as { header?: { glibcVersionRuntime?: string } } | undefined;
    const musl = report !== undefined && report.header?.glibcVersionRuntime === undefined;
    packages = musl ? [`${SDK}-linux-${arch}-musl`, `${SDK}-linux-${arch}`] : [`${SDK}-linux-${arch}`, `${SDK}-linux-${arch}-musl`];
  }
  for (const p of packages) {
    try {
      return resolve(`${p}/claude${exe}`);
    } catch {
      // Not installed for this platform: try the next.
    }
  }
  return null;
}

/** The Claude Code version the Agent SDK was built against, from its package.json; null if it can't be read. */
export function sdkClaudeVersion(): string | null {
  try {
    const sdk = path.dirname(fileURLToPath(import.meta.resolve(SDK)));
    const v = (JSON.parse(fs.readFileSync(path.join(sdk, 'package.json'), 'utf8')) as { claudeCodeVersion?: unknown }).claudeCodeVersion;
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** The x.y.z at the start of `claude --version`'s answer ("2.1.304 (Claude Code)"); null for anything else. */
export function parseVersion(text: string): string | null {
  return text.trim().match(/^v?(\d+\.\d+\.\d+)/)?.[1] ?? null;
}

/** Whether version `have` is at least `need`, both x.y.z. */
export function atLeast(have: string, need: string): boolean {
  const a = have.split('.').map(Number);
  const b = need.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

/** How to run a Claude Code program: a JavaScript one (an older npm install) runs with Node, as the SDK runs it. */
export function commandFor(program: string): { command: string; args: string[] } {
  return /\.(c|m)?js$/i.test(program) ? { command: process.execPath, args: [program] } : { command: program, args: [] };
}

/** What finding and checking Claude Code needs of the computer; the tests give their own. */
export interface Lookup {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  home: string;
  /** Size and change time of a file, following links; null when it isn't a file. */
  stat(file: string): { size: number; mtimeMs: number } | null;
  readText(file: string): string | null;
  realpath(file: string): string;
  /** What `<program> --version` printed, or null when it failed or took too long. */
  versionText(program: string): Promise<string | null>;
  /** The SDK's own copy and the version it expects. */
  bundled: string | null;
  required: string | null;
  /** Installed from npm, whose package leaves the SDK's copies out (#421). */
  packaged?: boolean;
  /** The names in a folder; empty when it isn't one. Left out: the desktop app's copy isn't looked for. */
  listDir?(dir: string): string[];
  /**
   * The PATH as it is now set for new programs, which an installer may have changed since Ledung started (on
   * Windows, the user's and the computer's Path in the registry); null when it can't be read (#455).
   */
  freshPath?(): Promise<string | null>;
}

const runVersion = (program: string): Promise<string | null> => new Promise((resolve) => {
  const { command, args } = commandFor(program);
  execFile(command, [...args, '--version'], { windowsHide: true, timeout: 15000 }, (err, stdout) => resolve(err ? null : String(stdout)));
});

/** One value from `reg query` (REG_SZ or REG_EXPAND_SZ), with its %NAME% parts filled in from the environment. */
export function regValue(text: string, name: string, env: Record<string, string | undefined>): string | null {
  const row = text.split(/\r?\n/).map((l) => l.trim().split(/\s{2,}|\t/)).find((cols) => cols[0]?.toLowerCase() === name.toLowerCase() && /^REG_(EXPAND_)?SZ$/i.test(cols[1] ?? ''));
  const value = row?.slice(2).join('  ');
  if (!value) return null;
  return value.replace(/%([^%]+)%/g, (whole, v: string) => {
    const key = Object.keys(env).find((k) => k.toLowerCase() === v.toLowerCase());
    return key ? env[key] ?? whole : whole;
  });
}

const regQuery = (key: string): Promise<string> => new Promise((resolve) => {
  execFile('reg', ['query', key, '/v', 'Path'], { windowsHide: true, timeout: 5000 }, (err, stdout) => resolve(err ? '' : String(stdout)));
});

/** The computer's and the user's Path as the registry has them now: what a newly opened terminal gets. */
async function windowsPath(): Promise<string | null> {
  const [machine, user] = await Promise.all([
    regQuery('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'),
    regQuery('HKCU\\Environment'),
  ]);
  const parts = [regValue(machine, 'Path', process.env), regValue(user, 'Path', process.env)].filter((v): v is string => !!v);
  return parts.length ? parts.join(';') : null;
}

export function realLookup(): Lookup {
  return {
    platform: process.platform,
    env: process.env,
    home: os.homedir(),
    stat: (file) => {
      try {
        const s = fs.statSync(file);
        return s.isFile() ? { size: s.size, mtimeMs: s.mtimeMs } : null;
      } catch {
        return null;
      }
    },
    readText: (file) => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    },
    realpath: (file) => {
      try {
        return fs.realpathSync(file);
      } catch {
        return file;
      }
    },
    versionText: runVersion,
    listDir: (dir) => {
      try {
        return fs.readdirSync(dir);
      } catch {
        return [];
      }
    },
    ...(process.platform === 'win32' ? { freshPath: windowsPath } : {}),
    bundled: sdkClaudeBinary(),
    required: sdkClaudeVersion(),
    packaged: PACKAGED,
  };
}

/** Why "bundled" has nothing to run, and what to do instead. */
function noBundledProblem(look: Lookup): string {
  if (!look.packaged) return `Ledung has no Claude Code of its own for ${look.platform}-${process.arch} ("claudeExecutable": "bundled" in the config). Install Claude Code from ${INSTALL_LINK} and set it back to "installed".`;
  // The npm package pins its dependencies with a shrinkwrap that leaves the SDK's eight per-platform
  // copies out, or npm would install all of them, 2.0 GB (#421; the lead's decision on question #447).
  return `Ledung installed from npm has no Claude Code of its own ("claudeExecutable": "bundled" in the config). Install Claude Code from ${INSTALL_LINK}, then set "claudeExecutable" back to "installed" in the config file (Settings → Config file says where it is).`;
}

/**
 * The program behind an npm shim on Windows: `claude.cmd` names it relative to its own folder as
 * "%dp0%\node_modules\...\cli.js" (or "%~dp0\..."); null when it names none that exists.
 */
export function shimTarget(shim: string, look: Pick<Lookup, 'readText' | 'stat'>): string | null {
  const text = look.readText(shim);
  if (!text) return null;
  const dir = path.win32.dirname(shim);
  const found = [...text.matchAll(/"%~?dp0%?\\?([^"%]+?\.(?:exe|c?js|mjs))"/gi)].map((m) => path.win32.join(dir, m[1]!));
  return found.reverse().find((f) => look.stat(f) !== null) ?? null;
}

/** The places Claude Code's installers put `claude`, after the PATH: the native installer, npm, Homebrew, WinGet. */
export function knownLocations(look: Pick<Lookup, 'platform' | 'env' | 'home'>): string[] {
  const { home, env } = look;
  if (look.platform === 'win32') {
    const p = path.win32;
    const appData = env.APPDATA ?? p.join(home, 'AppData', 'Roaming');
    const localAppData = env.LOCALAPPDATA ?? p.join(home, 'AppData', 'Local');
    return [
      p.join(home, '.local', 'bin', 'claude.exe'),
      p.join(appData, 'npm', 'claude.cmd'),
      ...(env.npm_config_prefix ? [p.join(env.npm_config_prefix, 'claude.cmd')] : []),
      // `winget install Anthropic.ClaudeCode` links it here, for the user or for the whole computer (#455).
      p.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'claude.exe'),
      p.join(env.ProgramFiles ?? 'C:\\Program Files', 'WinGet', 'Links', 'claude.exe'),
    ];
  }
  const p = path.posix;
  return [
    p.join(home, '.local', 'bin', 'claude'),
    p.join(home, '.claude', 'local', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    '/home/linuxbrew/.linuxbrew/bin/claude',
    p.join(home, '.npm-global', 'bin', 'claude'),
    ...(env.npm_config_prefix ? [p.join(env.npm_config_prefix, 'bin', 'claude')] : []),
  ];
}

/**
 * The program to start for a `claude` found on disk: itself, the program an npm shim names on Windows,
 * or, for a link to a JavaScript file (npm on macOS and Linux), that file, which runs with Node. Null when
 * it can't be started directly (a shim that names nothing that exists).
 */
function programOf(file: string, look: Lookup): string | null {
  if (look.platform === 'win32') {
    if (/\.exe$/i.test(file)) return file;
    return /\.cmd$/i.test(file) ? shimTarget(file, look) : null;
  }
  const real = look.realpath(file);
  return /\.(c|m)?js$/i.test(real) ? real : file;
}

/**
 * The desktop app's own program, which is named claude too: `--version` would open its window, so never run (#455).
 * On Windows both its launcher (`AnthropicClaude\claude.exe`) and the app in each version folder (`app-*\claude.exe`).
 * On macOS `Claude.app` only, by case: the app's Claude Code is a `claude.app` bundle (Mac check run on PR #10).
 */
function isDesktopApp(file: string): boolean {
  return /[\\/]AnthropicClaude[\\/](app-[^\\/]+[\\/])?claude\.exe$/i.test(file) || /[\\/]Claude\.app[\\/]Contents[\\/]MacOS[\\/]/.test(file);
}

/** What a search found, and every file it tried, in order and each once. */
export interface Search {
  program: string | null;
  looked: string[];
}

/**
 * The user's own Claude Code: the first `claude` on the PATH (or on `pathVar` when given), then the usual install
 * locations. Ledung's own copy (the SDK's, or one in Ledung's node_modules on a PATH an npm script set) and the
 * desktop app's own program are never taken for it.
 */
export function searchInstalled(look: Lookup, pathVar: string = look.env.PATH ?? look.env.Path ?? ''): Search {
  const win = look.platform === 'win32';
  const sep = win ? ';' : ':';
  const names = win ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const onPath = pathVar.split(sep).filter(Boolean).flatMap((dir) => names.map((n) => (win ? path.win32 : path.posix).join(dir, n)));
  const bundled = look.bundled ? look.realpath(look.bundled) : null;
  const same = (a: string, b: string) => (win ? a.toLowerCase() === b.toLowerCase() : a === b);
  const looked: string[] = [];
  for (const file of [...onPath, ...knownLocations(look)]) {
    if (looked.some((l) => same(l, file))) continue;
    looked.push(file);
    if (!look.stat(file)) continue;
    const program = programOf(file, look);
    if (!program || !look.stat(program)) continue;
    const real = look.realpath(program);
    if (bundled && same(real, bundled)) continue;
    if (/[\\/]node_modules[\\/]@anthropic-ai[\\/]claude-agent-sdk/i.test(real)) continue;
    if (isDesktopApp(real)) continue;
    return { program, looked };
  }
  return { program: null, looked };
}

/** The user's own Claude Code on the PATH or where its installers put it (see searchInstalled). */
export function findInstalled(look: Lookup): string | null {
  return searchInstalled(look).program;
}

/**
 * The folders where the Claude desktop app keeps the Claude Code its Code tab runs, one folder per version
 * (`claude-code/<version>/…`, see appProgramIn). It isn't on the PATH, and the app updates it itself (#455). On
 * Windows it is in the app's Roaming folder (seen 2026-11-01: `%APPDATA%\Claude\claude-code\2.1.49\claude.exe`), or
 * under the package's LocalCache when the app came from the Microsoft Store; on macOS and Linux in the app's data
 * folder (seen on a Mac 2026-11-01; on Linux assumed, not yet seen).
 */
export function desktopAppFolders(look: Pick<Lookup, 'platform' | 'env' | 'home' | 'listDir'>): string[] {
  const { home, env } = look;
  if (look.platform === 'win32') {
    const p = path.win32;
    const appData = env.APPDATA ?? p.join(home, 'AppData', 'Roaming');
    const packages = p.join(env.LOCALAPPDATA ?? p.join(home, 'AppData', 'Local'), 'Packages');
    const store = (look.listDir?.(packages) ?? []).filter((n) => /^Claude_/i.test(n)).map((n) => p.join(packages, n, 'LocalCache', 'Roaming', 'Claude', 'claude-code'));
    return [p.join(appData, 'Claude', 'claude-code'), ...store];
  }
  const p = path.posix;
  if (look.platform === 'darwin') return [p.join(home, 'Library', 'Application Support', 'Claude', 'claude-code')];
  return [p.join(env.XDG_CONFIG_HOME ?? p.join(home, '.config'), 'Claude', 'claude-code')];
}

/**
 * The program in one version folder of the desktop app's Claude Code, or null. On macOS it is a signed bundle in
 * a hash folder, `<version>/<hash>/claude.app/Contents/MacOS/claude` (Mac check run on PR #10, 2026-11-01, one hash
 * folder per version); elsewhere `<version>/claude(.exe)`. With `hash` given, the path for the list of places.
 */
function appProgramIn(look: Lookup, versionDir: string, hash?: string): string | null {
  if (look.platform === 'win32') return path.win32.join(versionDir, 'claude.exe');
  if (look.platform !== 'darwin') return path.posix.join(versionDir, 'claude');
  const inBundle = (h: string) => path.posix.join(versionDir, h, 'claude.app', 'Contents', 'MacOS', 'claude');
  if (hash) return inBundle(hash);
  return (look.listDir?.(versionDir) ?? []).sort().map(inBundle).find((f) => look.stat(f)) ?? null;
}

/**
 * The newest Claude Code the desktop app keeps, and where it looked (each folder with `<version>` for the version).
 * Only its `claude-code` folders: the `claude-code-vm` beside it on macOS holds a Linux program for the app's VM.
 */
export function desktopAppCopy(look: Lookup): Search {
  const p = look.platform === 'win32' ? path.win32 : path.posix;
  const looked: string[] = [];
  let best: { program: string; version: string } | null = null;
  for (const folder of desktopAppFolders(look)) {
    looked.push(appProgramIn(look, p.join(folder, '<version>'), '<hash>')!);
    for (const name of look.listDir?.(folder) ?? []) {
      const version = parseVersion(name);
      const program = version ? appProgramIn(look, p.join(folder, name)) : null;
      if (!version || !program || !look.stat(program)) continue;
      if (!best || !atLeast(best.version, version)) best = { program, version };
    }
  }
  return { program: best?.program ?? null, looked };
}

/** `--version` answers by program, kept while the file is unchanged: an update to Claude Code is read again. */
const versions = new Map<string, { size: number; mtimeMs: number; version: string | null }>();

/** The version a program reports, read once per change of the file. */
export async function programVersion(program: string, look: Lookup): Promise<string | null> {
  const s = look.stat(program);
  if (!s) return null;
  const known = versions.get(program);
  if (known && known.size === s.size && known.mtimeMs === s.mtimeMs) return known.version;
  const version = parseVersion((await look.versionText(program)) ?? '');
  versions.set(program, { ...s, version });
  return version;
}

/** Forgets the versions read so far (tests). */
export function forgetVersions(): void {
  versions.clear();
}

/** What a session started now gets, and why when it isn't what the setting asks for. */
export type ClaudeChoice = ClaudeCodeView;

/** Where Claude Code is installed from, for the page's banner and a refused start. */
export const INSTALL_LINK = 'https://code.claude.com/docs/en/setup';

/** The native installer's command for this platform, as that page gives it (read 2026-11-01). */
export function installCommand(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash';
}

/**
 * Installing Claude Code as numbered steps (#550, Simon's review): the installer's command on a line of its own, then
 * Check again. With `path`, on macOS and Linux, the optional line that puts it on the shell's PATH, so `claude` typed
 * in a new terminal works too (Ledung itself starts it by its full path).
 */
export function installSteps(platform: string, opts: { path?: boolean } = {}): SetupStep[] {
  const shell = platform === 'win32' ? 'PowerShell' : 'a terminal';
  return [
    { text: `Open ${shell} and run the installer:`, command: installCommand(platform as NodeJS.Platform) },
    ...(opts.path && platform !== 'win32'
      ? [{ text: "Optional, so that typing claude in a new terminal works too: add its folder to your shell's PATH (for bash, write ~/.bashrc instead of ~/.zshrc):", command: `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc` }]
      : []),
    { text: 'Press Check again.' },
  ];
}

/** The desktop app's copy is logged once per run (#455). */
let appCopyLogged = false;

/**
 * The Claude Code a session on this computer starts with this setting: the installed one or a given path,
 * which must be there and at least CLAUDE_FLOOR (behind the SDK's own version: run, with a warning, #540); or the
 * SDK's copy, only when the setting says "bundled" (Martin, 2026-10-27, on #341: installed Claude Code is a
 * requirement, with no silent fallback). Otherwise there is no program, and the problem says how to install or update it.
 */
export async function chooseClaude(setting: ClaudeSetting = 'installed', look: Lookup = realLookup()): Promise<ClaudeChoice> {
  const required = look.required;
  const bundledVersion = look.bundled ? await programVersion(look.bundled, look) ?? required : null;
  const bundled: ClaudeProgramInfo | null = look.bundled ? { kind: 'bundled', path: look.bundled, version: bundledVersion } : null;
  const base = { setting, required, bundled };
  if (setting === 'bundled') {
    return { ...base, installed: null, program: bundled, problem: bundled ? null : noBundledProblem(look), warning: null, canUpdate: false };
  }
  const given = setting !== 'installed';
  let found: string | null;
  let looked: string[];
  let app = false;
  if (given) {
    found = look.stat(setting) ? programOf(setting, look) : null;
    looked = [setting];
  } else {
    ({ program: found, looked } = searchInstalled(look));
    // An installer that changed the PATH after Ledung started: what a new terminal gets is read again (#455).
    const fresh = found || !look.freshPath ? null : await look.freshPath();
    if (fresh) {
      const again = searchInstalled(look, fresh);
      found = again.program;
      looked = [...looked, ...again.looked.filter((l) => !looked.includes(l))];
    }
    // Last, the Claude desktop app's own copy: run when it is new enough, like any other (#455).
    if (!found) {
      const copy = desktopAppCopy(look);
      found = copy.program;
      looked = [...looked, ...copy.looked];
      app = found !== null;
      if (app && !appCopyLogged) {
        appCopyLogged = true;
        exercisedLine("EXERCISED #455 Claude Code found as the desktop app's own copy");
      }
    }
  }
  const version = found ? await programVersion(found, look) : null;
  const installed: ClaudeProgramInfo | null = found ? { kind: given ? 'path' : 'installed', path: found, version, ...(app ? { app: true } : {}) } : null;
  // How to install it, as steps on lines of their own (#550, Simon's review), with the page for other ways last.
  const install = (intro: string) => stepsText(intro, installSteps(look.platform), `Other ways to install it: ${INSTALL_LINK}`);
  // Below the floor a session is refused; between it and the SDK's version it runs with a warning (#540).
  const floor = required && !atLeast(required, CLAUDE_FLOOR) ? required : CLAUDE_FLOOR;
  let problem: string | null = null;
  let warning: string | null = null;
  if (!required) {
    // Without the SDK's own version nothing can be checked, and an unchecked Claude Code is never run (review of #341).
    problem = "Ledung could not read which Claude Code version its Agent SDK needs (the SDK's package.json). Install Ledung again (`npm install`).";
  } else if (!found) {
    problem = given
      ? `Ledung runs your Claude Code, and there is none at ${setting} (the config's "claudeExecutable"). Install it from ${INSTALL_LINK}, or correct the path.`
      : install("Ledung runs your Claude Code, and it isn't installed on this computer. To install it:");
  } else if (app && !version) {
    problem = install(`Ledung runs your Claude Code, and the only one on this computer is the Claude desktop app's own copy at ${found}, whose version couldn't be read. The app keeps that copy for itself, so install Claude Code:`);
  } else if (app && !atLeast(version!, floor)) {
    problem = install(`Ledung runs your Claude Code, and the only one on this computer is the Claude desktop app's own copy, ${version} at ${found}; Ledung needs ${floor} or newer. The app keeps that copy for itself, so install Claude Code:`);
  } else if (!version) {
    problem = `Ledung runs your Claude Code, and the version of the one at ${found} couldn't be read. Update it (\`claude update\`) or install it again from ${INSTALL_LINK}.`;
  } else if (!atLeast(version, floor)) {
    problem = `Ledung runs your Claude Code, and yours is ${version}; Ledung needs ${floor} or newer. Update it (\`claude update\`), then press Check again.`;
  } else if (!atLeast(version, required)) {
    warning = app
      ? install(`Claude Code ${version} (the Claude desktop app's own copy) is behind the ${required} Ledung was built with; some features may not work until it's updated. The app updates that copy itself, or install Claude Code:`)
      : `Claude Code ${version} is behind the ${required} Ledung was built with; some features may not work until it's updated.`;
  }
  // `claude update` is offered for the user's own program; the desktop app's copy is the app's to update.
  const canUpdate = !!installed && !app;
  return { ...base, installed, program: problem ? null : installed, problem, warning, canUpdate, looked };
}

/**
 * The oldest Claude Code Ledung runs at all (#540; Simon, 2026-12-02, question #2669: "Warn, don't refuse, and offer to
 * update"): the version the Agent SDK needed before every publish took the newest SDK, 0.3.295's 2.1.295, which is
 * also what lockdown level B needs (AIRGAP_MIN_CLAUDE). Between it and the SDK's own version a session runs and the
 * page warns. Raise it only when Ledung itself starts using something an older Claude Code lacks.
 */
export const CLAUDE_FLOOR = '2.1.295';

/** What `claude update` did: the version before and after, and its output when it failed. */
export interface UpdateOutcome {
  ok: boolean;
  /** Its output (stdout and stderr), the end of it when long. */
  output: string;
}

/**
 * Runs `<program> update`, the user's own Claude Code updating itself (#540). No shell: the program and its argument
 * go to execFile as they are, like `--version`. Five minutes at most; never throws.
 */
export function runClaudeUpdate(program: string): Promise<UpdateOutcome> {
  return new Promise((resolve) => {
    const { command, args } = commandFor(program);
    execFile(command, [...args, 'update'], { windowsHide: true, timeout: 5 * 60_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const output = `${String(stdout ?? '')}${String(stderr ?? '')}`.trim();
      const tail = output.length > 4000 ? `…${output.slice(-4000)}` : output;
      resolve({ ok: !err, output: err && !tail ? err.message : tail });
    });
  });
}
