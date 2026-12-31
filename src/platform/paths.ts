// Where Ledung keeps its data on each platform. Everything that needs a data path asks here.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP_NAME = 'Ledung';

/** A LEDUNG_<name> setting from the environment. */
export function envSetting(name: string): string | undefined {
  return process.env[`LEDUNG_${name}`];
}

function platformDataDir(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32'
    ? path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), APP_NAME)
    : platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support', APP_NAME)
      : path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share'), APP_NAME.toLowerCase());
}

/**
 * The platform's usual place for application data. LEDUNG_DATA_DIR overrides it (used by tests). Private to this user
 * on macOS and Linux (audit L19): made 0700, and one made looser before is tightened. On Windows the profile's own
 * permissions, as for auth-token.
 */
export function userDataDir(): string {
  const override = envSetting('DATA_DIR');
  const dir = override ? path.resolve(override) : platformDataDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  privateToUser(dir);
  return dir;
}

let toldNotPrivate = false;

/**
 * Takes group and other access off a folder, on the platforms that have modes; once it is 0700, only a stat. A folder
 * whose mode can't be changed (another owner, a read-only or mode-less volume) is said once and used as it is, so
 * Ledung still starts there.
 */
export function privateToUser(dir: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') return;
  try {
    const mode = fs.statSync(dir).mode & 0o777;
    if (mode & 0o077) fs.chmodSync(dir, mode & 0o700);
  } catch (e) {
    if (!toldNotPrivate) console.warn(`Ledung's data folder ${dir} could not be made private to this user: ${(e as Error).message}`);
    toldNotPrivate = true;
  }
}

/**
 * The relay's encryption keys and certificate (docs/steps/relay-e2e.md 3a): tls.key and tls.crt, later the ACME
 * account. In the data folder so they survive releases and never sit in the config, a release or the repository;
 * private to this user (0700 on macOS and Linux; on Windows the profile's own permissions, as for auth-token).
 */
export function remoteDir(): string {
  const dir = path.join(userDataDir(), 'remote');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/**
 * Images the person sent with their messages (issue #128), one folder per session, so the history can show them after
 * a restart. Private to this user, as remoteDir().
 */
export function chatImagesDir(): string {
  const dir = path.join(userDataDir(), 'chat-images');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/**
 * Files Ledung keeps only while something runs, for the Ledung of this data folder: outside the temp folder, which the
 * system cleans by itself (Storage Sense on Windows, periodic on macOS, tmpfiles on Linux; issue #337), and outside the
 * data folder, which a sandboxed shell may not read (#104). The usual data folder's is the platform's place for it; any
 * other's (LEDUNG_DATA_DIR: a test copy) sits right beside it, `<data folder>-runtime`, so a throwaway Ledung never
 * writes into the real one's. Not made here: whoever puts something in it makes its own private folder.
 *
 * On macOS too the XDG state folder, not ~/Library/Application Support: its space would be in CLAUDE_ENV_FILE's path,
 * and how Claude Code sources that path can't be checked (closed code; review of #337, finding 2). Ledung's own
 * scripts quote every path.
 */
export function runtimeDir(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  const own = path.resolve(dataDir);
  const same = (a: string, b: string) => (platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (!same(own, path.resolve(platformDataDir(platform)))) return `${own}-runtime`;
  if (platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), APP_NAME, 'Runtime');
  return path.join(process.env.XDG_STATE_HOME ?? path.join(os.homedir(), '.local', 'state'), `${APP_NAME.toLowerCase()}-runtime`);
}

// This file is src/platform/paths.ts in a clone or a release, and part of dist/main.js or
// dist/host.js in the npm package, where the code is bundled into plain JavaScript (#105: Node does
// not strip types under node_modules).
const here = fileURLToPath(import.meta.url);

/** True when Ledung runs from the npm package (bundled JavaScript), not from TypeScript source. */
export const PACKAGED = !here.endsWith('.ts');

/** The folder Ledung runs from: the nearest one above this file holding package.json. */
export function appDir(): string {
  let dir = path.dirname(here);
  while (!fs.existsSync(path.join(dir, 'package.json'))) {
    const up = path.dirname(dir);
    if (up === dir) throw new Error(`No package.json above ${here}.`);
    dir = up;
  }
  return dir;
}

/** The script a session host runs: the bundled one in the npm package, the source otherwise. */
export function hostEntry(packaged = PACKAGED): string {
  return packaged ? path.join(appDir(), 'dist', 'host.js') : path.join(appDir(), 'src', 'host', 'host.ts');
}

/** The file helpers' worker, the process that starts them (issue #854) and their own (issue #840, folder-fs.ts): the bundled ones in the npm package, the source otherwise. */
export function folderEntry(which: 'worker' | 'starter' | 'child', packaged = PACKAGED): string {
  return packaged ? path.join(appDir(), 'dist', `folder-${which}.js`) : path.join(appDir(), 'src', 'platform', `folder-${which}.ts`);
}

/** The stand-in gh a local session runs (issue #513): the bundled one in the npm package, the source otherwise. */
export function ghStandInEntry(packaged = PACKAGED): string {
  return packaged ? path.join(appDir(), 'dist', 'gh-stand-in.js') : path.join(appDir(), 'src', 'gh', 'stand-in.ts');
}

/** The PreToolUse hook a Codex manager's Codex runs (issue #631): the bundled one in the npm package, the source otherwise. */
export function codexHookEntry(packaged = PACKAGED): string {
  return packaged ? path.join(appDir(), 'dist', 'codex-hook.js') : path.join(appDir(), 'src', 'providers', 'codex-hook-main.ts');
}

/** The hook Mistral Vibe runs before a session's calls (issue #844), and the relay an ACP agent reaches Ledung's tools with. */
export function vibeHookEntry(packaged = PACKAGED): string {
  return packaged ? path.join(appDir(), 'dist', 'vibe-hook.js') : path.join(appDir(), 'src', 'providers', 'vibe-hook-main.ts');
}
/** The hook Antigravity runs before a session's calls (issue #931). */
export function antigravityHookEntry(packaged = PACKAGED): string {
  return packaged ? path.join(appDir(), 'dist', 'antigravity-hook.js') : path.join(appDir(), 'src', 'providers', 'antigravity-hook-main.ts');
}
export function acpToolsEntry(packaged = PACKAGED): string {
  return packaged ? path.join(appDir(), 'dist', 'acp-tools.js') : path.join(appDir(), 'src', 'providers', 'acp-tools-main.ts');
}

/** The version in the package.json Ledung runs from. */
export function appVersion(): string {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(appDir(), 'package.json'), 'utf8')).version;
    return typeof v === 'string' ? v : 'unknown';
  } catch {
    return 'unknown';
  }
}

let loadedVersion: string | null = null;
/**
 * The version this process runs: package.json as it was at the first call, which main.ts makes at start. appVersion()
 * reads the disk, where an npm update may already have put another version before the restart (#435): Settings →
 * About and the page's build must name what runs, not what is installed.
 */
export function runningVersion(read: () => string = appVersion): string {
  loadedVersion ??= read();
  return loadedVersion;
}

/** The build this process runs, as the page names it: a release by its folder, the npm package by its version (#105). */
export function runningBuild(): string {
  return PACKAGED ? `ledung@${runningVersion()}` : path.basename(appDir());
}
