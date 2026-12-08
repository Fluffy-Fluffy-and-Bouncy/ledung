// Is Claude Code signed in for an account (issue #333)? Asked with `claude auth status --json` of the
// Claude Code sessions start (the user's installed one or the SDK's copy, issue #341), so the answer is
// about the same build and login a session gets. It reads the login where Claude Code keeps it and calls
// no one: no tokens are spent (checked on Claude Code 2.1.304, 2026-10-27: exit 0 and "loggedIn": true
// signed in, by account, token or API key; exit 1 and "loggedIn": false with an empty login folder). A token's or a key's worth is not checked: one that
// is present counts as signed in, and a bad one still fails at the session's first turn.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { commandFor, installSteps, sdkClaudeBinary } from '../runners/claude-program.ts';
import { stepsText, type SetupStep } from '../shared/setup-steps.ts';
import type { ClaudeCodeView, ShownSignIn, SignInInfo, SignInKind } from '../shared/protocol.ts';

export type SignIn = Omit<SignInInfo, 'account'>;

/** What running a command gave: its exit code (null: it didn't run or was stopped) and what it printed. */
export interface CommandResult {
  code: number | null;
  stdout: string;
  /** Why it didn't run, when it didn't. */
  error?: string;
}

export type RunCommand = (command: string, args: string[], env: Record<string, string>, timeoutMs: number, cwd?: string) => Promise<CommandResult>;

/** The SDK's own copy of Claude Code, which a check uses when it is given no other (issue #341 moved it to the runners). */
export { sdkClaudeBinary } from '../runners/claude-program.ts';

/**
 * How Claude Code is signed in, from what `auth status` says, so the sign-in itself is never read (issue #85). Probed
 * on Claude Code 2.1.316, 2026-11-02: a `/login` says "claude.ai" with its plan as subscriptionType; a token in the
 * sign-in store says "claude.ai" with subscriptionType null, the record having none; CLAUDE_CODE_OAUTH_TOKEN says
 * "oauth_token"; ANTHROPIC_API_KEY says "api_key". A Claude Code that leaves the field out can't be told apart.
 */
export function signInKind(method: unknown, subscriptionType: unknown): SignInKind | null {
  if (method === 'oauth_token') return 'token';
  if (method === 'api_key') return 'key';
  if (method !== 'claude.ai') return null;
  if (subscriptionType === null) return 'token';
  return typeof subscriptionType === 'string' && subscriptionType ? 'login' : null;
}

/** A check's answer as the page shows it: signed in without a kind Ledung knows is `other`, never "not signed in". */
export function shownSignIn(found: { state: string; kind?: SignInKind | null } | undefined): ShownSignIn | null {
  return found?.kind ?? (found?.state === 'in' ? 'other' : null);
}

/** What `claude auth status --json` said, as signed in, signed out, or unknown with why. */
export function readAuthStatus(result: CommandResult): SignIn {
  const at = Date.now();
  if (result.error) return { state: 'unknown', method: null, detail: result.error, checkedAt: at };
  const parsed = jsonOf(result.stdout) as { loggedIn?: unknown; authMethod?: unknown } | null;
  if (!parsed || typeof parsed.loggedIn !== 'boolean') {
    return { state: 'unknown', method: null, detail: `claude auth status gave no answer (exit code ${result.code ?? 'none'})`, checkedAt: at };
  }
  const method = typeof parsed.authMethod === 'string' && parsed.authMethod !== 'none' ? parsed.authMethod : null;
  return parsed.loggedIn ? { state: 'in', method, detail: null, checkedAt: at } : { state: 'out', method: null, detail: null, checkedAt: at };
}

/** What `claude auth status --json` said, with how it is signed in when it is (issue #85). */
export function readSignIn(result: CommandResult): SignIn {
  const found = readAuthStatus(result);
  if (found.state !== 'in') return found;
  const said = jsonOf(result.stdout) as { authMethod?: unknown; subscriptionType?: unknown };
  // The plan comes from the account's own sign-in record (the field a token's record leaves null), not Claude Code's
  // shared settings, so it is the account's own; its email there is the computer's login for every account (#378).
  const plan = typeof said.subscriptionType === 'string' && said.subscriptionType ? said.subscriptionType : null;
  return { ...found, kind: signInKind(said.authMethod, said.subscriptionType), plan };
}

/** Parsed JSON, or null for anything else (an older Claude Code without the command, an error text). */
function jsonOf(text: string): unknown {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

/** Runs a command and never throws: a non-zero exit is an answer too (signed out is exit 1). */
export const runCommand: RunCommand = (command, args, env, timeoutMs, cwd) => new Promise((resolve) => {
  execFile(command, args, { env, cwd, windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout) => {
    const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: unknown }) | null;
    if (!e) return resolve({ code: 0, stdout: String(stdout) });
    if (e.killed) return resolve({ code: null, stdout: '', error: `Claude Code did not answer within ${Math.round(timeoutMs / 1000)} s` });
    if (typeof e.code === 'number') return resolve({ code: e.code, stdout: String(stdout ?? '') });
    resolve({ code: null, stdout: '', error: `Claude Code could not be run (${e.code ?? e.message})` });
  });
});

/** Where a session runs, for its start's check: a project's own settings can sign it in (review of #333, point 3). */
export interface SignInContext {
  /** The session's folder: Claude Code reads the project's .claude/settings(.local).json there (apiKeyHelper, env). */
  cwd: string;
  /** The settings Ledung gives the session on top (its profile's and the profile's settings file), which can too. */
  settings?: Record<string, unknown>;
}

/**
 * Whether Claude Code is signed in with this environment (the one a session of the account gets), and
 * with a session's folder and settings when given, as the session itself would be. Never throws: a check
 * that can't run is "unknown", and nothing is refused on it.
 */
export async function checkSignIn(
  env: Record<string, string>,
  opts: { binary?: string | null; run?: RunCommand; timeoutMs?: number; where?: SignInContext } = {},
): Promise<SignIn> {
  const binary = opts.binary !== undefined ? opts.binary : sdkClaudeBinary();
  if (!binary) return { state: 'unknown', method: null, detail: 'no Claude Code to ask: it is not installed, or too old (see Settings → Claude Code)', checkedAt: Date.now() };
  // --settings goes before the command: `auth status` has no option of its own for it (Claude Code 2.1.304).
  const settings = opts.where?.settings && Object.keys(opts.where.settings).length ? ['--settings', JSON.stringify(opts.where.settings)] : [];
  const { command, args } = commandFor(binary);
  return readSignIn(await (opts.run ?? runCommand)(command, [...args, ...settings, 'auth', 'status', '--json'], env, opts.timeoutMs ?? 15000, opts.where?.cwd));
}

/** A container login folder as the shell writes it: "~/" becomes the container user's $HOME (kept paths have no quotes or "$"). */
export function shellFolder(folder: string): string {
  return folder.startsWith('~/') ? `"$HOME/${folder.slice(2)}"` : `'${folder}'`;
}

/** Where a container session runs: its container, and the user it runs as (none: the image's). */
export interface ContainerPlace {
  container: string;
  user?: string;
}

/** Where one of an account's login folders is: on this computer, or in a container its projects run in (issue #342). */
export type LoginPlace = { kind: 'local'; folder: string } | ({ kind: 'docker'; folder: string } & ContainerPlace);

/** `docker exec` into the place, as its sessions run there. */
export function dockerExecArgs(place: ContainerPlace, interactive: '-i' | '-it' | null = null): string[] {
  return ['exec', ...(interactive ? [interactive] : []), ...(place.user ? ['-u', place.user] : []), place.container];
}

/**
 * Whether Claude Code in the container is signed in with this login folder: its `claude auth status`, with the
 * container's own token and key left out, so the answer is about the folder (issue #342). Never throws.
 */
export async function checkContainerSignIn(place: ContainerPlace, folder: string | null, opts: { run?: RunCommand; timeoutMs?: number } = {}): Promise<SignIn> {
  // null: a new, empty sign-in folder made for the question and removed after it (review of #342, R2-I1).
  const script = folder === null
    ? 'D=$(mktemp -d) || exit 1; CLAUDE_SECURESTORAGE_CONFIG_DIR="$D" env -u ANTHROPIC_API_KEY -u CLAUDE_CODE_OAUTH_TOKEN claude auth status --json; r=$?; rm -rf "$D"; exit $r'
    : `CLAUDE_SECURESTORAGE_CONFIG_DIR=${shellFolder(folder)} exec env -u ANTHROPIC_API_KEY -u CLAUDE_CODE_OAUTH_TOKEN claude auth status --json`;
  const result = await (opts.run ?? runCommand)('docker', [...dockerExecArgs(place), 'sh', '-c', script], process.env as Record<string, string>, opts.timeoutMs ?? 20000);
  // Not running, or no Claude Code in it: an answer that isn't JSON says so.
  return readSignIn(result);
}

/**
 * The Claude Code the shown commands start (#550): its full path, since a bare `claude` is often not on a terminal's
 * PATH (the macOS installer puts it in ~/.local/bin, which zsh doesn't search by default). Null when there is none
 * a terminal should start: none at all, or only the Claude desktop app's own copy (then `app`), which the app keeps
 * for itself in a folder named after its version.
 */
export interface CommandClaude {
  program: string | null;
  app: boolean;
}

/** The Claude Code for commands from what Ledung found: the program sessions run, or the one found though too old (it still signs in). */
export function commandClaude(view: Pick<ClaudeCodeView, 'program' | 'installed'> | null): CommandClaude {
  const p = view?.program ?? view?.installed ?? null;
  return { program: p && !p.app ? p.path : null, app: !!p?.app };
}

/** A word for sh, zsh and bash: single quotes keep everything as it is; a ' inside closes, escapes and reopens them. */
export function shQuote(s: string): string {
  return `'${s.replaceAll("'", "'\\''")}'`;
}

/** A word for PowerShell: single quotes keep everything as it is (no $ or ` expansion); a ' inside is doubled. */
export function psQuote(s: string): string {
  return `'${s.replaceAll("'", "''")}'`;
}

/** How a terminal starts this Claude Code by its full path: PowerShell on Windows (`& '…'`), else sh. A JavaScript one runs with Node, as sessions run it. */
export function claudeCall(program: string, platform: string = process.platform): string {
  const { command, args } = commandFor(program);
  if (platform === 'win32') return `& ${[command, ...args].map(psQuote).join(' ')}`;
  return [command, ...args].map(shQuote).join(' ');
}

/** The terminal each platform's commands are written for. */
function shellName(platform: string): string {
  return platform === 'win32' ? 'PowerShell' : 'a terminal';
}

/**
 * How to install Claude Code when there is none a terminal should start (#550), as numbered steps: the native
 * installer's command and, on macOS and Linux, the line that puts it on the shell's PATH, so `claude` works when typed too.
 */
export function installHelp(claude: CommandClaude, platform: string = process.platform, before: string | null = null): string {
  const why = claude.app
    ? "The only Claude Code Ledung found is the Claude desktop app's own copy, which the app keeps for itself and isn't for starting from a terminal. Install Claude Code:"
    : 'Claude Code is not installed on this computer. To install it:';
  return stepsText(before ? `${before}\n${why}` : why, installSteps(platform, { path: true }));
}

/**
 * Where a sign-in terminal starts (#550, Martin's manager, board thread 38): Claude Code asks whether to trust the folder
 * it starts in, with "No, exit" chosen, so in the home folder Enter quits. In the account's own sign-in folder (the
 * computer's own login: Claude Code's ~/.claude), trusting it opens nothing else to it.
 */
export function signInFolderCommand(dir: string | null, platform: string = process.platform): string {
  // ~/.claude made first if it isn't there yet (acceptance round 4): a fresh install that never ran Claude Code has
  // none, and a failed cd would leave Claude Code starting in the home folder after all.
  if (dir === null) return platform === 'win32' ? 'cd (mkdir -Force ~\\.claude)' : 'mkdir -p ~/.claude && cd ~/.claude';
  return `cd ${platform === 'win32' ? psQuote(dir) : shQuote(dir)}`;
}

/**
 * What "Open a terminal for me" runs (#550): into the account's folder, then Claude Code on its sign-in. A folder that
 * isn't there leaves the terminal where it opened, and Claude Code still starts (`;`, not `&&`).
 */
export function signInTerminalCommand(dir: string | null, program: string, platform: string = process.platform): string {
  return `${signInFolderCommand(dir, platform)}; ${signInCommand(dir, program, platform)}`;
}

/**
 * Signing in with Claude Code's /login as numbered steps (#550, Simon's review, question #2999): each command on its own
 * line, what to type inside Claude Code a step of its own. Steps 1 and 2 are what "Open a terminal for me" does.
 */
export function loginSteps(dir: string | null, program: string, platform: string = process.platform): SetupStep[] {
  const own = dir === null;
  return [
    { text: `Open ${shellName(platform)} and go to ${own ? "Claude Code's own folder" : "the account's sign-in folder"}:`, command: signInFolderCommand(dir, platform) },
    { text: own ? 'Start Claude Code:' : 'Start Claude Code on this account:', command: signInCommand(dir, program, platform) },
    { text: 'If Claude Code asks whether to trust the folder, choose Yes.' },
    { text: 'In Claude Code, type:', command: '/login' },
    { text: 'Finish signing in with the browser that opens, then press Check again.' },
  ];
}

/** How to sign in, for the page's banner, a refused session start and the first start's check: numbered steps. */
export function signInHelp(account: { name: string; kind: 'default' | 'folder'; configDir?: string | null }, claude: CommandClaude, platform: string = process.platform): string {
  const who = account.kind === 'default' ? 'Claude Code is not signed in on this computer.' : `The account "${account.name}" is not signed in.`;
  if (!claude.program) return installHelp(claude, platform, who);
  const dir = account.kind === 'default' ? null : account.configDir ?? '';
  const key = account.kind === 'default' ? 'Or give Ledung an API key in ANTHROPIC_API_KEY instead.' : null;
  return stepsText(`${who} To sign in:`, loginSteps(dir, claude.program, platform), key);
}

/** The steps for signing in in the Settings (#550): the same, without the sentence that says it is signed out. */
export function loginHelp(dir: string | null, program: string, platform: string = process.platform): string {
  return stepsText(null, loginSteps(dir, program, platform));
}

/**
 * The command that starts this Claude Code, on a sign-in folder of this computer or (null) on the computer's own
 * login: PowerShell on Windows, else sh (issue #425 shares it). Both quoted, so a path with spaces or quotes works (#550).
 */
export function signInCommand(dir: string | null, program: string, platform: string = process.platform): string {
  // The sign-in folder goes in Claude Code's environment, which each shell sets its own way. The path is the
  // one Ledung keeps, written exactly so: macOS names the Keychain entry from it (#342).
  const run = claudeCall(program, platform);
  if (dir === null) return run;
  return platform === 'win32' ? `$env:CLAUDE_SECURESTORAGE_CONFIG_DIR=${psQuote(dir)}; ${run}` : `CLAUDE_SECURESTORAGE_CONFIG_DIR=${shQuote(dir)} ${run}`;
}

/**
 * The command that puts a long-lived token into an account's sign-in (issue #85), for the page to show: `ledung` from
 * the npm package, otherwise this copy's own cli.ts, since a clone or a release has no `ledung` on the PATH. A Ledung
 * with a data folder of its own says so, or the command would look for the account in the usual one.
 */
export function tokenCommand(name: string, how: { packaged: boolean; appDir: string; dataDir?: string | undefined; platform?: string; node?: string }): string {
  // Not packaged: this Node by its full path, since `node` may not be on a terminal's PATH (acceptance round 4); quoted
  // for the shell it is written for, so a path with spaces or quotes works.
  const win = how.platform === 'win32';
  const q = win ? psQuote : shQuote;
  const run = how.packaged ? 'ledung' : `${win ? '& ' : ''}${q(how.node ?? process.execPath)} ${q(path.join(how.appDir, 'src', 'cli.ts'))}`;
  const data = !how.dataDir ? '' : win ? `$env:LEDUNG_DATA_DIR=${psQuote(how.dataDir)}; ` : `LEDUNG_DATA_DIR=${shQuote(how.dataDir)} `;
  return `${data}${run} account token ${name}`;
}

/** The command, run on this computer, that starts Claude Code on a sign-in folder inside a container. */
export function containerSignInCommand(place: ContainerPlace, folder: string): string {
  // No double quotes inside: Windows PowerShell 5.1 drops them from a program's arguments. Kept container
  // folders have no spaces, so none are needed.
  const dir = folder.startsWith('~/') ? `$HOME/${folder.slice(2)}` : folder;
  return `docker ${dockerExecArgs(place, '-it').join(' ')} sh -c 'CLAUDE_SECURESTORAGE_CONFIG_DIR=${dir} exec claude'`;
}

/** How to sign in to an account's login folder inside a container (issue #342), as numbered steps (#550). */
export function containerSignInHelp(name: string, place: ContainerPlace, folder: string, platform: string = process.platform): string {
  return stepsText(`The account "${name}" is not signed in inside the container "${place.container}". To sign in:`, [
    { text: `On this computer, open ${shellName(platform)} and start Claude Code in the container on this account:`, command: containerSignInCommand(place, folder) },
    { text: 'If Claude Code asks whether to trust the folder, choose Yes.' },
    { text: 'In Claude Code, type:', command: '/login' },
    { text: 'Finish signing in with the browser that opens, then press Check again.' },
  ]);
}

/**
 * Putting a long-lived token into an account's sign-in (#85), as numbered steps (#550): get one, then run Ledung's
 * command. Only with a Claude Code a terminal can start: a bare `claude` may not be found (acceptance round 4), so
 * without one the page shows the install help instead.
 */
export function tokenHelp(command: string, program: string, platform: string = process.platform): string {
  return stepsText(null, [
    { text: `Open ${shellName(platform)} and get a long-lived token (it is printed at the end):`, command: `${claudeCall(program, platform)} setup-token` },
    { text: "Put it into this account's sign-in: run this and paste the token when asked. It goes straight into Claude Code's sign-in; Ledung never receives it.", command },
    { text: 'Press Check again.' },
  ]);
}
