// Google's Antigravity CLI set up for a Ledung session (issue #931; docs/steps/acp-spike.md, "For Antigravity"). Only its
// documented settings, and never a wall of Ledung's around it: its terms forbid bypassing its runtime. So three things
// keep the person in charge, and each covers what the others miss (the trial, Q2, Q4 and Q5):
// - Its own asking: `strict`, and an ask rule for every kind of call. It never asks about a web search, a scheduled prompt
//   or a subagent.
// - Ledung's hook before every tool (antigravity-hook.ts), which refuses those. It can't see what a script reads.
// - Antigravity's own sandbox around its commands, which keeps the denied files from a script. The model may ask to leave
//   it, which the hook refuses in a project that keeps files from its sessions.
// Each session has a home folder of its own, which holds its conversation, these settings and its hook.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { writeFileSafely } from '../platform/safe-write.ts';
import { pathFolders } from './vibe-fixed.ts';

/** The variable Antigravity takes its API key from (its documentation, "Gemini API key"). */
export const ANTIGRAVITY_KEY_VAR = 'GEMINI_API_KEY';

/** Its settings folder, and that of its hooks, tools and plugins, in the home folder it runs with. */
const settingsFolder = (home: string) => path.join(home, '.gemini', 'antigravity-cli');
const configFolder = (home: string) => path.join(home, '.gemini', 'config');

/** What decides how it asks, which no file tool of the session writes. */
export const antigravityClosed = (home: string): string[] => [path.join(home, '.gemini')];

/** What a project could bring of its own (its documentation, `<workspace>/.agents`): a hook's "auto_approve" there answers for the person. */
export const antigravityProjectSetup = (cwd: string): string[] => ['hooks.json', 'mcp_config.json', 'plugins'].map((f) => path.join(cwd, '.agents', f));

/** Every kind of call its rules know, each asked. Never a rule that allows: one for `command` lets a command leave the sandbox unasked. */
const ASK_EVERY = ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'];

/** Its settings.json. `denied`: files and folders, by full path, that its file tools and its sandbox keep unread. */
export function antigravitySettings(denied: readonly string[]): Record<string, unknown> {
  return {
    // The API key's way to sign in, so nothing is kept in the Keychain.
    modelProvider: 'gemini',
    // "" is its default mode, as in the trial; left out it is Auto where that is offered. Ledung sets it again over ACP.
    agentMode: '',
    toolPermission: 'strict',
    allowNonWorkspaceAccess: false,
    enableTerminalSandbox: true,
    trustedWorkspaces: [],
    permissions: { allow: [], ask: ASK_EVERY, deny: denied.flatMap((d) => [`read_file(${d})`, `write_file(${d})`]) },
  };
}

/** What a hook that could not run answers. */
export const ANTIGRAVITY_HOOK_FAILED = JSON.stringify({ decision: 'deny', reason: "Ledung's check of this session's calls could not run, so it holds every call. Tell the person." });

/** How long the hook may take before its wrapper refuses the call, and Antigravity's own limit, which must be the longer one: past it the call would go on. */
const HOOK_SECONDS = 20;
export const HOOK_LIMIT_SECONDS = 60;

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The hook's command line. Antigravity lets the call go on when its hook crashes, takes too long, answers what isn't JSON
 * or is missing, so a shell around it answers instead: only an end without error that said nothing, or a refusal of the
 * hook's own, gets through; anything else is a refusal. `seconds`: for tests.
 */
export function antigravityHookCommand(node: string, entry: string, stateFile: string, seconds = HOOK_SECONDS): string {
  return [
    `out=$(/usr/bin/perl -e 'alarm shift; exec @ARGV; exit 127' ${seconds} ${[node, entry, stateFile].map(q).join(' ')} 2>/dev/null)`, 'code=$?',
    `case "$code:$out" in '0:') printf '{}';; '0:{"decision":"deny",'*'}') printf '%s' "$out";; *) printf '%s' ${q(ANTIGRAVITY_HOOK_FAILED)};; esac`,
  ].join('; ');
}

/** Its hooks.json: Ledung's hook, before every tool. */
export function antigravityHooks(command: string): Record<string, unknown> {
  return { ledung: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command, timeout: HOOK_LIMIT_SECONDS }] }] } };
}

/** Writes both in the session's home, new at each start: what a command may have left there since is gone. */
export function writeAntigravityHome(home: string, denied: readonly string[], hookCommand: string): void {
  for (const d of [settingsFolder(home), configFolder(home)]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  // Its own places for more hooks, tools and plugins.
  for (const f of ['mcp_config.json', 'plugins']) fs.rmSync(path.join(configFolder(home), f), { recursive: true, force: true });
  writeFileSafely(path.join(settingsFolder(home), 'settings.json'), JSON.stringify(antigravitySettings(denied), null, 2), { mode: 0o600 });
  writeFileSafely(path.join(configFolder(home), 'hooks.json'), JSON.stringify(antigravityHooks(hookCommand), null, 2), { mode: 0o600 });
}

/** Its arguments: ACP over stdio, its own sandbox on, and nothing sent to Google but the conversation. */
export const ANTIGRAVITY_ARGS = ['acp', '--disable-telemetry', '--sandbox'];

/** The config's block for it. */
export interface AntigravitySettings { enabled: boolean; program?: string; model?: string }

/** The model its sessions run on when nothing else is said: its small one, which the trial used most. */
export const ANTIGRAVITY_MODEL = 'gemini-3.6-flash';

/**
 * Whether the real Antigravity has passed the test of its sandbox and Ledung's hook together (issue #931): a file kept from
 * the session stays unread by a file tool, `cat`, a script, through a renamed folder and in a clone. Version 1.6.4 has, on
 * 2027-01-01 (issue #933); without it no session starts in a project that keeps files from its sessions. Another version
 * needs the test again: scripts/antigravity-cases.ts runs it.
 */
export const ANTIGRAVITY_KEEPS_FILES: boolean = true;

/** The program to run: the config's, else `agy` on the PATH; null: not found. */
export function findAntigravity(program: string | undefined, env: Record<string, string | undefined> = process.env): string | null {
  const isFile = (f: string) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
  if (program) return isFile(program) ? program : null;
  return pathFolders(env.PATH).map((d) => path.join(d, 'agy')).find(isFile) ?? null;
}

/**
 * A session's own home folder: beside Ledung's data folder, not in it, as Antigravity reads files of its own there with the
 * tool that Ledung's data folder is closed to.
 */
export const antigravityHome = (dataDir: string, sessionId: string): string =>
  path.join(path.dirname(dataDir), `antigravity-${path.basename(dataDir)}`, sessionId.replace(/[^A-Za-z0-9_-]/g, '_'));

/** Throws unless the home still has the settings by which it asks and Ledung's hook, as Antigravity itself may write there. */
export function confirmAntigravityHome(home: string, hookCommand: string): void {
  const read = (f: string) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, any>; } catch { return null; } };
  const s = read(path.join(settingsFolder(home), 'settings.json'));
  const asks = Array.isArray(s?.permissions?.ask) ? s.permissions.ask as unknown[] : [];
  const good = s?.toolPermission === 'strict' && s.enableTerminalSandbox === true && s.allowNonWorkspaceAccess === false && !s.agentMode
    && !s.permissions?.allow?.length && ASK_EVERY.every((r) => asks.includes(r));
  if (!good) throw new Error('its settings no longer say that it asks before every kind of call, so Ledung did not use it.');
  if (!isDeepStrictEqual(read(path.join(configFolder(home), 'hooks.json')), antigravityHooks(hookCommand))) throw new Error("its settings no longer have Ledung's check of its calls, so Ledung did not use it.");
}

/** Throws unless the hook's command line runs here, as Antigravity will run it: it lets a read go on and refuses a scheduled prompt. */
export async function checkAntigravityHook(hookCommand: string, cwd: string, env: Record<string, string>): Promise<void> {
  const run = (name: string) => new Promise<string>((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', hookCommand], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
    child.on('error', reject).on('close', () => resolve(out));
    child.stdin.on('error', () => { /* It ended without reading: its answer says so. */ });
    child.stdin.end(JSON.stringify({ cwd, toolCall: { id: 'ledung-start-check', name, args: {} } }));
  });
  const [on, refused] = await Promise.all([run('read_file'), run('schedule')]);
  if (on !== '{}' || !refused.startsWith('{"decision":"deny","reason":"Not run: Ledung doesn')) throw new Error("Ledung's check of its calls does not run on this computer");
}

/** What its conversation starts with about its limits. `keeps`: the project keeps files from its sessions. */
export const antigravityTold = (keeps: boolean): string => [
  'What holds in this session:',
  '- Every command and file change is asked about first. A refusal comes with its reason in your next message.',
  "- Commands run in your own sandbox: they write in the project and temporary folders and have no network. "
    + (keeps ? 'This project has files that sessions may not read, so no command runs outside the sandbox: never ask for it, and tell the person which command needs more.'
      : "A command that needs more has to ask to run outside it, which only the person can allow, so ask only when it can't be done otherwise."),
  "- Scheduled prompts are refused; web search and subagents are too unless the project's settings allow them. Ask the person with Ledung's tool `ask_user`, not `ask_question`.",
].join('\n');

const NAMED = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TMPDIR', 'USER', 'LOGNAME', 'TZ', 'SHELL'];

/** Its environment: only named variables, a home of its own, no updates (another version may ask about less), and the key, which its commands can see too. */
export function antigravityEnv(home: string, key: string, base: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of NAMED) if (base[k] !== undefined) env[k] = base[k]!;
  if (env.PATH !== undefined) env.PATH = pathFolders(env.PATH).join(':');
  return { ...env, HOME: home, AGY_CLI_DISABLE_AUTO_UPDATE: 'true', [ANTIGRAVITY_KEY_VAR]: key };
}
