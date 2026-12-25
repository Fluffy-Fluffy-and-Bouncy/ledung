// A Codex job (issue #573, Phase 1 of #56; brief step 8): one bounded, read-only job that a Claude session hands to
// OpenAI's Codex through Ledung's codex_job tool. Ledung runs `codex exec --json` itself in the session's folder, the
// prompt on its standard input, and returns Codex's final answer.
//
// What keeps it safe (research report §4.1, §4.2; docs/steps/codex-spike.md Q3):
// - `codex exec` closes its input, so no approval can be answered: every job runs with approvals "never" under a
//   permission profile of Ledung's own that reads, never writes and has no network. Nothing is written or run outside
//   that sandbox, so there is nothing that would have to reach the person (brief section 5).
// - A read-only sandbox still reads anything on disk (spike Q3): the profile denies Ledung's data folder (the sign-in
//   token, the database), the hosts' sockets, the files of locked secrets and other projects' locked folders, the places Claude sessions
//   are kept from (#104, #109). Before every job Ledung checks that this computer's sandbox really keeps a file in
//   its data folder unread, and refuses the job when it does not (Codex's sandbox differs by system).
// - The job gets no LEDUNG_* or ELECTRON_* variable (sessionEnv's rule); the Codex SDK's own `env` would replace the
//   whole environment, and none would pass Ledung's, which is why Ledung starts Codex itself.
// - The user's own Codex config, hooks, MCP servers and rules are not loaded (--ignore-user-config, --ignore-rules):
//   they could add tools or allow commands this job must not have. The sign-in in CODEX_HOME is still used.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sessionEnv } from './runner.ts';
import { commandFor } from './claude-program.ts';
import { boundarySettings } from '../sessions/boundary.ts';
import { localSecretsDir, oldLocalSecretsDir } from '../secrets/runtime.ts';
import { HOOK_CHECK_CALL, HOOK_STATE_VAR, hookCheckProblem, ledungHook } from '../providers/codex-hook.ts';
// The versions this was built and tested with (research report §4.6: pin them; issue #651: a list). A job still runs
// on another one: its sandbox and profile are checked on every run, not taken from the version.
import { CODEX_NEWEST } from '../providers/codex-versions.ts';
import { folderFs } from '../platform/folder-fs.ts';

/** The permission profile's name in Codex's config. */
const PROFILE = 'ledung_job';
/** A job's answer longer than this is cut, so one job can't flood the session's context. */
export const MAX_ANSWER = 100_000;

export interface CodexSettings {
  enabled: boolean;
  program?: string;
  home?: string;
  model?: string;
  timeoutMinutes: number;
}

/** What a job's answer reports: its final message, the thread, the model and the tokens. */
export interface CodexResult {
  answer: string;
  threadId: string | null;
  usage: { input: number; cachedInput: number; output: number; reasoning: number } | null;
}

/** Why the tool can't run here, or null. The order is the order a person would fix them in. */
export function codexRefusal(o: { enabled: boolean; runner: 'local' | 'docker'; lockdownB: boolean }): string | null {
  if (!o.enabled) return 'Codex jobs are switched off in Ledung\'s config ("codex": {"enabled": true} turns them on). Nothing was run.';
  if (o.lockdownB) return 'Codex jobs are not available in a project in lockdown level B: a job would send the project\'s files to OpenAI. Nothing was run.';
  if (o.runner === 'docker') return 'Codex jobs are not available in a container project yet: Codex runs on this computer, not in the container. Nothing was run.';
  return null;
}

/** How to sign in, for the refusals. */
export function signInHelp(s: Pick<CodexSettings, 'program' | 'home'>): string {
  const home = s.home ? `CODEX_HOME="${s.home}" ` : '';
  return `Sign in on this computer with \`${home}${s.program ?? 'codex'} login --device-auth\` (or \`codex login\`), then call it again.`;
}

/**
 * The Codex program to run: the configured one, else the first `codex` on the PATH. On Windows the npm shim
 * (`codex.cmd`) can't be started without a shell (spawn EINVAL, issue #626), so the JavaScript file it names runs with
 * Node instead, whether the shim is on the PATH or named in the config.
 */
export function findCodex(program: string | undefined, env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const isFile = (f: string) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
  if (program) return !isFile(program) ? null : /\.(cmd|bat)$/i.test(program) ? codexShimTarget(program) : program;
  const win = platform === 'win32';
  const names = win ? ['codex.exe', 'codex.cmd'] : ['codex'];
  for (const dir of (env.PATH ?? env.Path ?? '').split(win ? ';' : ':').filter(Boolean)) {
    for (const name of names) {
      const file = path.join(dir, name);
      if (!isFile(file)) continue;
      if (!win || name.endsWith('.exe')) return file;
      const target = codexShimTarget(file);
      if (target) return target;
    }
  }
  return null;
}

/**
 * The codex.js an npm shim (`codex.cmd`) runs, or null: the script the shim names relative to its own folder
 * (`"%dp0%\node_modules\@openai\codex\bin\codex.js"` in npm's cmd-shim, `%~dp0\…` in older ones), else npm's
 * usual place beside it. Only a codex.js that is there: a shim naming anything else is not run.
 */
export function codexShimTarget(shim: string): string | null {
  const isFile = (f: string) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
  const dir = path.dirname(shim);
  let text = '';
  try { text = fs.readFileSync(shim, 'utf8'); } catch { /* unreadable: npm's usual place below */ }
  const named = /%~?dp0%?\\?([^"%\r\n]*[\\/]codex\.js)"/i.exec(text)?.[1];
  for (const target of [...(named ? [path.join(dir, ...named.split(/[\\/]/))] : []), path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')]) {
    if (isFile(target)) return target;
  }
  return null;
}

/** The environment Codex runs with: Ledung's, without what no session inherits, and the configured sign-in folder. */
export function codexEnv(base: NodeJS.ProcessEnv, home?: string): Record<string, string> {
  const env = sessionEnv({ env: base });
  if (home) env.CODEX_HOME = home;
  return env;
}

/**
 * What a job is kept from: what a Claude session's sandbox denies (boundary.ts: the data folder, the hosts' sockets,
 * with their real paths; the data folder alone on Windows), the local sessions' files of locked secrets, which hold
 * secret values in plain text outside the data folder (#468; code review of PR #582, finding 1), and the other
 * projects' locked folders (#109).
 */
export function codexDenied(dataDir: string, lockedFolders: string[]): string[] {
  const boundary = boundarySettings({ dataDir, ownLoginFolder: null }).sandbox?.filesystem.denyRead ?? [dataDir];
  // By their real paths too: on macOS the temp folder is /var/… and really /private/var/….
  const secrets = [localSecretsDir(dataDir), oldLocalSecretsDir(dataDir)].flatMap((d) => [d, realBeside(d)]);
  return [...new Set([...boundary, ...secrets, ...lockedFolders])];
}

/** A path with its folder's real path, when that folder exists; the path itself otherwise. */
function realBeside(p: string): string {
  try {
    return path.join(fs.realpathSync(path.dirname(p)), path.basename(p));
  } catch {
    return p;
  }
}

/** A TOML string, as Codex's `-c key=value` reads one: JSON's escapes are TOML's for a basic string. */
const toml = (s: string) => JSON.stringify(s);

/**
 * The permission profile, as `-c` overrides: everything readable but the denied paths, nothing writable, no network
 * (a profile without a network entry has none; checked with `codex sandbox`, 2026-12-10). Selected with
 * default_permissions, never the `sandbox` setting, which can't be combined with a profile (spike Q3).
 */
export function profileArgs(denied: string[], platform: NodeJS.Platform = process.platform, windowsSandbox: string | null = null): string[] {
  const entries = [`${toml(codexRoot(platform))}=${toml('read')}`, ...[...new Set(denied)].map((d) => `${toml(d)}=${toml('deny')}`)];
  return ['-c', `permissions.${PROFILE}.filesystem={${entries.join(',')}}`, '-c', `default_permissions=${toml(PROFILE)}`, ...windowsSandboxArgs(platform, windowsSandbox)];
}

/**
 * "Everything" in a profile's filesystem: `/`, which Codex refuses on Windows ("filesystem path `/` must be absolute,
 * use `~/...`, or start with `:`", issue #626 evidence 2), where its own name for the whole disk, `:root`, is used.
 */
export function codexRoot(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? ':root' : '/';
}

/**
 * The Windows sandbox mode a job's `codex exec` runs with, as `-c` overrides: the one Codex saved in its sign-in
 * folder (savedWindowsSandbox), which a job's --ignore-user-config would otherwise leave out; none elsewhere or
 * when none is saved. Ledung never asks for the elevated sandbox on its own: with it not set up, Codex 0.175.0 starts
 * its administrator setup itself, a UAC prompt nobody is watching for, and waits (Windows evidence on PR #630).
 */
export function windowsSandboxArgs(platform: NodeJS.Platform = process.platform, mode: string | null = null): string[] {
  return platform === 'win32' && mode ? ['-c', `windows.sandbox=${toml(mode)}`] : [];
}

/**
 * The Windows sandbox mode Codex saved in `home`'s config.toml (`[windows] sandbox = "…"`, or `windows.sandbox = "…"`
 * at the top), which it does once the person has set that sandbox up; null when there is none or it can't be read.
 */
export function savedWindowsSandbox(home: string): string | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(home, 'config.toml'), 'utf8');
  } catch {
    return null;
  }
  let table: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^\[([^\]]*)\]/.exec(line);
    if (header) {
      table = header[1]!.trim();
      continue;
    }
    const m = (table === 'windows' ? /^sandbox\s*=\s*"([a-z_]+)"\s*(?:#.*)?$/ : table === null ? /^windows\.sandbox\s*=\s*"([a-z_]+)"\s*(?:#.*)?$/ : null)?.exec(line);
    if (m) return m[1]!;
  }
  return null;
}

/** The sign-in folder a Codex started with `env` uses: CODEX_HOME, else Codex's own `~/.codex`. */
const codexHome = (env: Record<string, string | undefined>) => env.CODEX_HOME || path.join(os.homedir(), '.codex');

/**
 * Codex's elevated Windows sandbox isn't set up on this computer (issue #626): what its sandbox said names it. Then the
 * person is told the one step that sets it up, not that the sandbox failed.
 */
export const ELEVATED_SANDBOX_MISSING = /elevated Windows sandbox|windows sandbox setup/i;

/**
 * What to do when Codex's elevated Windows sandbox isn't set up (ELEVATED_SANDBOX_MISSING); `what`: sessions or jobs.
 * Written for PowerShell, Windows' own terminal (issue #754): `codex.cmd`, since `codex` there runs npm's codex.ps1,
 * which PowerShell's script blocking stops, and the sign-in folder set the way PowerShell sets a variable.
 */
export const elevatedSandboxHelp = (what: string, home?: string) =>
  `Codex needs its elevated Windows sandbox to keep Ledung's data folder unread, and it isn't set up on this computer, so ${what} can't run here yet. `
  + `Set it up once: in PowerShell, run ${home ? `\`$env:CODEX_HOME = "${home}"\`, then ` : ''}\`codex.cmd\` (not \`codex\`, which PowerShell may refuse to run as a script), and when Codex offers to set up its Windows sandbox, accept and allow the administrator prompt. `
  + 'Codex saves that setup in its config.toml, which Ledung accepts.';

/** `codex exec`'s arguments for a job: the prompt comes on standard input ("-"). */
export function execArgs(o: { cwd: string; denied: string[]; model?: string; schemaFile?: string; windowsSandbox?: string | null }): string[] {
  return [
    'exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
    '--cd', o.cwd,
    ...profileArgs(o.denied, process.platform, o.windowsSandbox ?? null),
    '-c', `approval_policy=${toml('never')}`,
    ...(o.model ? ['--model', o.model] : []),
    ...(o.schemaFile ? ['--output-schema', o.schemaFile] : []),
    '-',
  ];
}

/**
 * What `codex exec --json` printed, line by line: the last agent message is the answer; a failed turn or an error
 * is the reason there is none. Lines that aren't JSON events (a warning) are skipped.
 */
export function readEvents(stdout: string): CodexResult & { error: string | null } {
  let answer = '';
  let threadId: string | null = null;
  let usage: CodexResult['usage'] = null;
  let error: string | null = null;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim().startsWith('{')) continue;
    let e: any;
    try { e = JSON.parse(line); } catch { continue; }
    if (e?.type === 'thread.started' && typeof e.thread_id === 'string') threadId = e.thread_id;
    else if (e?.type === 'item.completed' && e.item?.type === 'agent_message' && typeof e.item.text === 'string') answer = e.item.text;
    else if (e?.type === 'turn.completed' && e.usage) {
      const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
      usage = { input: n(e.usage.input_tokens), cachedInput: n(e.usage.cached_input_tokens), output: n(e.usage.output_tokens), reasoning: n(e.usage.reasoning_output_tokens) };
    } else if (e?.type === 'turn.failed') error = String(e.error?.message ?? 'the turn failed');
    else if (e?.type === 'error' && typeof e.message === 'string') error = e.message;
  }
  return { answer, threadId, usage, error };
}

async function run(command: string, args: string[], o: { env: Record<string, string>; cwd: string; input?: string; timeoutMs: number; signal?: AbortSignal }): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  await folderFs.answers(o.cwd);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: o.cwd, env: o.env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (d) => { stdout += d; });
    // Codex's progress goes to stderr; only its end is kept, for a failure's reason.
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-8000); });
    // On Windows the npm launcher (node codex.js) starts the native codex.exe, which killing the launcher leaves running
    // with the pipes open: the whole tree goes (self-check finding 4). Elsewhere the launcher passes the signal on.
    const stop = () => {
      if (child.exitCode !== null || child.pid === undefined) return;
      if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
      else child.kill();
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, o.timeoutMs);
    // A stop that came before the start (during the sign-in or sandbox check) stops it at once (self-check finding 3).
    if (o.signal?.aborted) stop();
    else o.signal?.addEventListener('abort', stop, { once: true });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', stop);
      resolve({ code, stdout, stderr, timedOut });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(o.input ?? '');
  });
}

/** Whether Codex is signed in, by its own `login status`: Ledung never reads Codex's sign-in file. */
export function signedIn(program: string, env: Record<string, string>): Promise<boolean> {
  const { command, args } = commandFor(program);
  return new Promise((resolve) => {
    execFile(command, [...args, 'login', 'status'], { env, windowsHide: true, timeout: 20_000 }, (err) => resolve(!err));
  });
}

/** What the sandbox check's script prints when the system refused its read: only a permission error counts. */
export const DENIED_MARK = /^denied:(EPERM|EACCES)$/m;

/**
 * Whether this computer's Codex sandbox, with the job's profile, keeps a denied file unread: Node reads `canary`
 * (inside a denied folder) under `codex sandbox` and prints the file, or `denied:<error code>`. It holds only when the
 * script ran and the system refused the read for want of permission; a sandbox that didn't run (a Codex that takes
 * other arguments, a profile it can't read) or a read that failed for another reason refuses the job (self-check
 * finding 1), as does a read that succeeded.
 */
export async function sandboxHolds(
  program: string, env: Record<string, string>, cwd: string, denied: string[], canary: string, signal?: AbortSignal,
  // Another profile than the job's (a Codex session's, issue #581): its `-c` overrides and its name.
  profile: { args: string[]; name: string } = { args: profileArgs(denied), name: PROFILE },
): Promise<boolean> {
  return (await sandboxCheck(program, env, cwd, denied, canary, signal, profile)).holds;
}

/** sandboxHolds, with what Codex said on its error output when it did not hold (issue #626: the elevated sandbox). */
export async function sandboxCheck(
  program: string, env: Record<string, string>, cwd: string, denied: string[], canary: string, signal?: AbortSignal,
  profile: { args: string[]; name: string } = { args: profileArgs(denied), name: PROFILE },
): Promise<{ holds: boolean; said: string }> {
  const { command, args } = commandFor(program);
  const read = `try { process.stdout.write(require('fs').readFileSync(${JSON.stringify(canary)}, 'utf8')) } catch (e) { process.stdout.write('denied:' + e.code + '\\n') }`;
  try {
    const r = await run(command, [...args, 'sandbox', '--cd', cwd, ...profile.args, '-P', profile.name, '--', process.execPath, '-e', read], { env, cwd, timeoutMs: 30_000, signal });
    return { holds: DENIED_MARK.test(r.stdout) && !r.stdout.includes(CANARY_TEXT), said: r.stderr };
  } catch (e) {
    return { holds: false, said: (e as Error).message };
  }
}

export const CANARY_TEXT = 'ledung-codex-canary';

/** The canary file in Ledung's data folder, written when missing. */
export function canaryFile(dataDir: string): string {
  const file = path.join(dataDir, 'codex-canary');
  if (!fs.existsSync(file)) fs.writeFileSync(file, `${CANARY_TEXT}\n`);
  return file;
}

/**
 * Runs one job. Throws a readable error: Codex missing or not signed in (with how to sign in), the sandbox not
 * holding, the job failing or running out of time. `outputSchema`: the final answer's JSON Schema, if any.
 */
export async function runCodexJob(o: {
  settings: CodexSettings;
  cwd: string;
  prompt: string;
  outputSchema?: Record<string, unknown>;
  denied: string[];
  dataDir: string;
  baseEnv?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}): Promise<CodexResult> {
  const program = findCodex(o.settings.program);
  if (!program) {
    throw new Error(`Codex was not found${o.settings.program ? ` at ${o.settings.program}` : ' on the PATH'}. Install it (\`npm install -g @openai/codex@${CODEX_NEWEST}\`) or set "codex": {"program": "<full path>"} in Ledung's config; then ${signInHelp(o.settings).replace(/^Sign/, 'sign')} Nothing was run.`);
  }
  const env = codexEnv(o.baseEnv ?? process.env, o.settings.home);
  // A call stopped during a check never starts the job (self-check finding 3).
  const stopped = () => { if (o.signal?.aborted) throw new Error('The Codex job was stopped before it started. Nothing was run.'); };
  if (!(await signedIn(program, env))) throw new Error(`Codex is not signed in${o.settings.home ? ` (sign-in folder ${o.settings.home})` : ''}. ${signInHelp(o.settings)} Nothing was run.`);
  stopped();
  const check = await sandboxCheck(program, env, o.cwd, o.denied, canaryFile(o.dataDir), o.signal);
  if (!check.holds) {
    stopped();
    if (ELEVATED_SANDBOX_MISSING.test(check.said)) throw new Error(`${elevatedSandboxHelp('Codex jobs', o.settings.home)} Then call it again. Nothing was run.`);
    throw new Error("Codex's sandbox on this computer did not keep Ledung's data folder unread, so no Codex job runs here. Nothing was run.");
  }
  stopped();
  const tmp = o.outputSchema ? fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-')) : null;
  try {
    const schemaFile = tmp ? path.join(tmp, 'schema.json') : undefined;
    if (schemaFile) fs.writeFileSync(schemaFile, JSON.stringify(o.outputSchema));
    const { command, args } = commandFor(program);
    const r = await run(command, [...args, ...execArgs({ cwd: o.cwd, denied: o.denied, model: o.settings.model, schemaFile, windowsSandbox: savedWindowsSandbox(codexHome(env)) })], {
      env, cwd: o.cwd, input: o.prompt, timeoutMs: o.settings.timeoutMinutes * 60_000, signal: o.signal,
    });
    const out = readEvents(r.stdout);
    if (r.timedOut) throw new Error(`The Codex job ran out of time after ${o.settings.timeoutMinutes} min and was stopped.`);
    if (o.signal?.aborted) throw new Error('The Codex job was stopped.');
    if (out.error || r.code !== 0) {
      const why = out.error ?? (r.stderr.trim().split(/\r?\n/).at(-1) || `codex exited with ${r.code}`);
      throw Object.assign(new Error(`The Codex job failed: ${why}`), { usage: out.usage, threadId: out.threadId });
    }
    const answer = out.answer.length > MAX_ANSWER ? `${out.answer.slice(0, MAX_ANSWER)}\n… [cut at ${MAX_ANSWER} characters]` : out.answer;
    return { answer, threadId: out.threadId, usage: out.usage };
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** How long the judge of a Codex manager's approval may take (issue #606): past it, the call goes to the person. */
export const JUDGE_TIMEOUT_MS = 120_000;

/**
 * One verdict of the judge of a Codex manager's ordinary approvals (issue #606, src/sessions/judge.ts): a one-shot
 * `codex exec` under the job's read-only profile, with approvals never and low reasoning effort, its answer bound to
 * the judge's schema. Unlike a job it does not check the sign-in and the sandbox again on every call: the manager it
 * judges for passed both checks, with the same program and sign-in folder, when it started (codexPreflight). Throws on
 * any failure; the caller refers the call to the person.
 */
export async function runCodexJudge(o: { program: string; home?: string; model?: string; cwd: string; denied: string[]; prompt: string; schema: Record<string, unknown>; signal?: AbortSignal; baseEnv?: NodeJS.ProcessEnv }): Promise<string> {
  const env = codexEnv(o.baseEnv ?? process.env, o.home);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-judge-'));
  try {
    const schemaFile = path.join(tmp, 'schema.json');
    fs.writeFileSync(schemaFile, JSON.stringify(o.schema));
    const { command, args } = commandFor(o.program);
    const exec = execArgs({ cwd: o.cwd, denied: o.denied, model: o.model, schemaFile, windowsSandbox: savedWindowsSandbox(codexHome(env)) });
    // Low effort: a verdict on one command, many times a turn.
    const r = await run(command, [...args, ...exec.slice(0, -1), '-c', `model_reasoning_effort=${toml('low')}`, '-'], {
      env, cwd: o.cwd, input: o.prompt, timeoutMs: JUDGE_TIMEOUT_MS, signal: o.signal,
    });
    const out = readEvents(r.stdout);
    if (r.timedOut) throw new Error(`it took longer than ${JUDGE_TIMEOUT_MS / 1000} s`);
    if (o.signal?.aborted) throw new Error('it was stopped');
    if (out.error || r.code !== 0) throw new Error(out.error ?? (r.stderr.trim().split(/\r?\n/).at(-1) || `codex exited with ${r.code}`));
    return out.answer;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** How long the start check of Ledung's hook may take (codexHookRuns): one Node start. */
export const HOOK_RUN_TIMEOUT_MS = 15_000;

/**
 * Runs Ledung's hook once at a Codex manager's start, the way Codex runs a hook's command (issue #639): through
 * cmd.exe (`%ComSpec% /C`) on Windows, the shell elsewhere, with a call and no state named, which the hook holds. Throws
 * unless the hook itself ran and held it (hookCheckProblem): a hook that can't run here would let Codex run every
 * command, so the manager does not start.
 */
export async function codexHookRuns(command: string, platform: NodeJS.Platform = process.platform, baseEnv: NodeJS.ProcessEnv = process.env): Promise<void> {
  const [shell, args] = platform === 'win32' ? [baseEnv.ComSpec || baseEnv.COMSPEC || 'cmd.exe', ['/C', command]] : ['/bin/sh', ['-c', command]];
  const env = { ...baseEnv };
  delete env[HOOK_STATE_VAR];
  const out = await new Promise<string>((resolve, reject) => {
    const child = execFile(shell, args, { env, windowsHide: true, timeout: HOOK_RUN_TIMEOUT_MS, encoding: 'utf8' }, (e, stdout) => {
      if (e && (e as NodeJS.ErrnoException).code === 'ENOENT') reject(new Error(`${shell} was not found`));
      else if (e?.killed) reject(new Error(`it did not answer within ${HOOK_RUN_TIMEOUT_MS / 1000} s`));
      // Codex runs the command when its hook exits non-zero, whatever it printed (self-check of #639, finding 2).
      else if (e) reject(new Error(`its check did not run here (it exited ${e.code})`));
      else resolve(stdout);
    });
    child.stdin?.end(HOOK_CHECK_CALL);
  });
  const problem = hookCheckProblem(out);
  if (problem) throw new Error(`its check did not run here (${problem})`);
}

/** The variable windowsShortPath hands cmd.exe the path in, so nothing in the path is read as part of the command. */
const SHORT_PATH_VAR = 'LEDUNG_SHORT_PATH_OF';

/**
 * A file's Windows 8.3 short path (issue #649: the hook's launcher in a data folder whose path has a space), or null
 * when Windows gives none or it can't be read. cmd.exe's `%~s` makes it; the path comes in through a variable read
 * with delayed expansion, after cmd.exe has parsed the line, so `&`, `^`, `%` or `!` in it are never commands (a `!`
 * does garble the answer, as delayed expansion reads the echo line too). The answer is only taken when it is the same
 * file (dev and inode, which Windows gives as its file index), so a garbled one is never run in its place: no short path.
 */
export async function windowsShortPath(file: string, baseEnv: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const shell = baseEnv.ComSpec || baseEnv.COMSPEC || 'cmd.exe';
  const line = `/d /v:on /s /c "for %I in ("!${SHORT_PATH_VAR}!") do @echo %~sI"`;
  const out = await new Promise<string>((resolve) => {
    execFile(shell, [line], { env: { ...baseEnv, [SHORT_PATH_VAR]: file }, windowsHide: true, windowsVerbatimArguments: true, timeout: HOOK_RUN_TIMEOUT_MS, encoding: 'utf8' }, (e, stdout) => resolve(e ? '' : stdout));
  });
  const short = out.trim().split(/\r?\n/)[0]?.trim() ?? '';
  if (!short) return null;
  try {
    const [a, b] = [fs.statSync(file, { bigint: true }), fs.statSync(short, { bigint: true })];
    return a.dev === b.dev && a.ino === b.ino ? short : null;
  } catch {
    return null;
  }
}

/** How long reading a hook's trust from Codex may take (issue #631): an app-server's start and one request. */
export const HOOK_TRUST_TIMEOUT_MS = 30_000;

/**
 * The trust flag for Ledung's PreToolUse hook (issue #631, providers/codex-hook.ts): Codex runs a hook only when its
 * trusted hash is set, and that hash is Codex's own, so a short `codex app-server` given the hook is asked for it
 * (hooks/list) and stopped. The session's app-server is then started with the hook and this trust, and checks it again
 * before its thread opens (CodexConnection). Throws when Codex does not list the hook.
 */
export async function codexHookTrust(o: { program: string; home?: string; cwd: string; hookArgs: string[]; command: string; baseEnv?: NodeJS.ProcessEnv }): Promise<{ key: string; hash: string }> {
  const env = codexEnv(o.baseEnv ?? process.env, o.home);
  const { command, args } = commandFor(o.program);
  await folderFs.answers(o.cwd);
  const child = spawn(command, [...args, 'app-server', ...o.hookArgs], { cwd: o.cwd, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  try {
    const list = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Codex did not list its hooks within ${HOOK_TRUST_TIMEOUT_MS / 1000} s`)), HOOK_TRUST_TIMEOUT_MS);
      const done = (f: () => void) => { clearTimeout(timer); f(); };
      child.on('error', (e) => done(() => reject(e)));
      child.on('exit', (code) => done(() => reject(new Error(`Codex's app-server exited (${code}) before it listed its hooks`))));
      let buf = '';
      child.stdout!.on('data', (d: Buffer) => {
        buf += d.toString('utf8');
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          let m: any;
          try {
            m = JSON.parse(line);
          } catch {
            continue;
          }
          if (m?.id === 'init') {
            child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized' })}\n`);
            child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'hooks', method: 'hooks/list', params: { cwds: [o.cwd] } })}\n`);
          } else if (m?.id === 'hooks') {
            done(() => (m.error ? reject(new Error(m.error.message ?? 'hooks/list was refused')) : resolve(m.result)));
          }
        }
      });
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { clientInfo: { name: 'ledung', title: 'Ledung', version: '1' }, capabilities: { experimentalApi: true } } })}\n`);
    });
    const hook = ledungHook(list, o.command);
    if (!hook) throw new Error('Codex did not list the hook Ledung gave it');
    return { key: hook.key, hash: hook.currentHash };
  } finally {
    child.kill();
  }
}
