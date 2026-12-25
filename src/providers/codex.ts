// OpenAI's Codex as an agent provider (issue #579, card 2 of #56; research for #56 §3, docs/steps/codex-spike.md).
// Ledung starts `codex app-server` through the session host, as it starts Claude Code, and speaks its JSON-RPC on the
// host's lines: a thread per session, a turn per prompt. What Codex says is turned into Claude Code's message shapes at
// this boundary (codexMessage), so the store, the page and the session read a Codex session as they read any other.
//
// What keeps the person in charge (brief section 5):
// - The thread runs under Ledung's permission profile (codex-profile.ts, card 4 of #56) with approvals on request: it
//   reads all but what the profile denies (Ledung's data folder, the project's sensitive files and more), and every
//   write is asked of Ledung, which routes it as it routes Claude Code's prompts: sensitive matches only to the person,
//   grants, the manager. Reads are not asked (spike Q3), and a command the sandbox refuses is never seen.
// - A waiting approval survives a Ledung restart: the host keeps JSON-RPC requests and re-sends them (spike change 1).
// - The person's answers follow the request (spike change 4): "Allow for this session" only where Codex offers one for
//   this session alone. Deny is always Codex's decline, which lets the turn go on, even where the request offers only
//   cancel (issue #631).
// - Ledung's session tools are Codex dynamic tools, called on the same lines (spike Q2): no port, no new listener.
// - Codex's process gets the environment every session gets (the runner's sessionEnv: no LEDUNG_*), and the version
//   is checked before a start against the versions Ledung was tested with (codexVersionProblem, codex-versions.ts).
// - Every approval comes to Ledung (issue #603): each thread is opened with the person as its approvals reviewer, and a
//   thread whose answer names another reviewer (Codex's own auto_review) ends the session before its first turn.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline';
import { z } from 'zod';
import { commandFor } from '../runners/claude-program.ts';
import type { HostConnection } from '../host/client.ts';
import type { CodexModelInfo, PermissionChoices, PermissionMode } from '../shared/protocol.ts';
import type { AgentConnection, AgentProvider, AgentStart, PermissionAnswer, PermissionHandler, PromptInput } from './provider.ts';
import type { LedungToolSet } from './tools.ts';
import { sessionConfig } from './codex-profile.ts';
import { CODEX_FALLBACK_DOCS } from './agent-instructions.ts';
import { ledungHook } from './codex-hook.ts';
import { CODEX_VERSIONS, codexVersionsText } from './codex-versions.ts';
import { codexMcpStatus, elicitationAnswer, mcpToolApproval } from './codex-mcp.ts';
import type { McpServerInfo } from '../shared/protocol.ts';
import { folderFs, FolderHeldError } from '../platform/folder-fs.ts';

/**
 * The Codex versions this provider speaks (research §4.6: app-server's protocol is per version; pin it), a list since
 * issue #651 (decision V of #612): the tested versions of codex-versions.ts.
 */
export const CODEX_SESSION_VERSIONS: readonly string[] = CODEX_VERSIONS;

/** The efforts Codex takes (ReasoningEffort); a Claude Code level Codex lacks is not passed. */
export const CODEX_EFFORTS: ReadonlySet<string> = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);

/** What `codex --version` prints; empty when it can't be run. */
export function readCodexVersion(program: string, env: Record<string, string>): Promise<string> {
  const { command, args } = commandFor(program);
  return new Promise((resolve) => {
    execFile(command, [...args, '--version'], { env, windowsHide: true, timeout: 20_000 }, (_err, stdout) => resolve(String(stdout ?? '')));
  });
}

/** The version `codex --version` printed, or null when it printed none. */
export function codexVersion(output: string): string | null {
  return /\b(\d+\.\d+\.\d+)\b/.exec(output)?.[1] ?? null;
}

/**
 * Why this Codex can't run a session, or null: only a version the protocol here was built and tested with (issue #651:
 * any on the list, no range, since an untested release may change the protocol). The refusal names every accepted
 * version and the install command for the newest.
 */
export function codexVersionProblem(version: string | null, versions: readonly string[] = CODEX_SESSION_VERSIONS): string | null {
  if (version && versions.includes(version)) return null;
  const newest = versions[versions.length - 1];
  return `Codex sessions need Codex ${codexVersionsText(versions)}, the ${versions.length > 1 ? 'versions' : 'version'} Ledung was tested with (its app-server protocol changes between versions); `
    + `${version ? `this one is ${version}` : 'the version of this one could not be read'}. Install the newest with \`npm install -g @openai/codex@${newest}\`, `
    + 'or set "codex": {"program": "<full path>"} in Ledung\'s config to one of them.';
}

export interface CodexExtra {
  /**
   * A request's input as Ledung already asked it, by request id: a file-change approval the host re-sent after a
   * restart names no files, and the thread doesn't have its item while it waits (loopback, self-check round 2).
   */
  askedInput?(requestId: string): Record<string, unknown> | undefined;
  /** The Codex program (findCodex): a binary, or npm's codex.js on Windows. */
  program: string;
  /** Codex's sign-in folder (CODEX_HOME); undefined: Codex's own. */
  home?: string;
  /** `-c` flags for the app-server it starts: the trusted folders marked untrusted (issue #754, untrustArgs). */
  configArgs?: string[];
  /**
   * Reattaching after a Ledung restart: the app-server is running and initialized, with this thread open; nothing is
   * started again. Undefined: a new process, which starts a thread, or resumes `start.resume`.
   */
  reattachThread?: string;
  /** Ledung's lines for a prompt (the time, the context, a delivery's context), as Claude Code's prompt hook adds them. */
  promptContext?: (text: string) => Promise<string>;
  /**
   * What the thread's commands are refused (sessionDenied, issue #581): the deny entries of its permission profile.
   * Without it no thread is started, resumed or cleared.
   */
  denied?: string[];
  /**
   * The gate a call of a Ledung tool passes before it runs (issue #604), under the tool's full name: the session's,
   * the same one its approvals pass (start.onPermission). A deny's message is the call's answer.
   */
  gateTool?: PermissionHandler;
  /**
   * The thread's developer instructions (issue #605), read again at each thread's start, resume and clear, so a changed
   * file reaches a cleared session as it reaches a cleared Claude one; undefined: the tool set's instructions alone.
   */
  instructions?: () => Promise<string>;
  /** A note after a call of a Ledung tool, by its full name (issue #606): the session's tools are older than Ledung's. */
  toolNote?: (toolName: string) => string | undefined;
  /** A thread was started with this connection's tools (thread/start: a start or a clear, never a resume; #606). */
  threadStarted?: () => void;
  /**
   * Ledung's PreToolUse hook (issue #631, codex-hook.ts), every Codex session's (a worker's since
   * Fluffy-Fluffy-and-Bouncy/Project-Ledung#503): `args` the app-server's `-c` flags giving
   * and trusting it (empty: not checked here), `env` what names its state file, `command` its command line as Codex
   * lists it, and `held` called when Codex reports that it held a command, and once at the start for any left over.
   */
  hook?: { args: string[]; env: Record<string, string>; command: string; held: () => void };
  /**
   * The MCP servers its profile gives the session (issue #610, codexMcpServers): Codex's `mcp_servers`, every tool set
   * to ask. Undefined: none.
   */
  mcpServers?: Record<string, Record<string, unknown>>;
  /**
   * Folders of skills copied for this session (issue #610, project-skills.ts), given with `skills/extraRoots/set`, which
   * holds for this app-server process alone and writes no config. Undefined: none. `skillsRefused`: told when Codex
   * refuses them; the session goes on without.
   */
  skillRoots?: string[];
  skillsRefused?: (why: string) => void;
  /** The system the session's commands run on (issue #634's Windows rules); undefined: this one. For tests. */
  platform?: NodeJS.Platform;
  /** Codex's folder grant on (issue #634); undefined: on Windows only (codexFolderGrant). For tests. */
  folderGrant?: boolean;
}

/**
 * The command Codex's shell wrapper runs (issue #604): Codex sends every command as `<shell> -lc '<command>'`, which
 * Ledung's checks for a plain command (a merge on the person's answer, an order, away mode's dev ship) never take.
 * Only that exact form, with a bash, zsh or sh in /bin, /usr/bin, /usr/local/bin or /opt/homebrew/bin and one shell
 * word after it, quoted as POSIX shells read it; on Windows (issue #626) its PowerShell form, read by
 * powerShellCommand. Anything else is null, and the command is judged as sent.
 */
export function codexShellCommand(command: string, platform: NodeJS.Platform = process.platform): string | null {
  // Only a shell where the system or Homebrew keeps one: a `sh` anywhere else may be a script the session wrote
  // (self-check finding 1), and what it runs is not the text after it.
  const m = /^\/(?:bin|usr\/bin|usr\/local\/bin|opt\/homebrew\/bin)\/(?:bash|zsh|sh) -l?c (.+)$/s.exec(command);
  if (!m) return powerShellCommand(command, platform);
  const words = shellWords(m[1]!);
  return words?.length === 1 && words[0]!.trim() ? words[0]! : null;
}

/**
 * The words of a command line as Codex joins its argv (POSIX quoting): single-quoted parts, backslash escapes, plain
 * characters, and double-quoted parts with nothing the shell would expand in them, split at unquoted spaces. Inside
 * double quotes a backslash escapes `\`, `"`, `$` and a backquote, and stays as written before anything else, as POSIX
 * shells read it: Codex writes a Windows program's path as `"C:\\Users\\…\\pwsh.exe"` (issue #633). Anything else (an
 * operator, an expansion, a line continuation) is null: not a form Codex's join makes.
 */
function shellWords(line: string): string[] | null {
  const words: string[] = [];
  let word: string | null = null;
  for (const part of line.matchAll(/'([^']*)'|\\([^\n])|"((?:[^"$`\\]|\\[^\n])*)"|([\w./=:,+@%^-]+)|( +)|(.)/gs)) {
    if (part[6] !== undefined) return null;
    if (part[5] !== undefined) {
      if (word !== null) words.push(word);
      word = null;
      continue;
    }
    const quoted = part[3]?.replace(/\\([\\"$`])/g, '$1');
    word = (word ?? '') + (part[1] ?? part[2] ?? quoted ?? part[4] ?? '');
  }
  if (word !== null) words.push(word);
  return words;
}

/**
 * Whether `program` names a PowerShell, Windows PowerShell or PowerShell 7, in any folder or none. Not only where the
 * system keeps them (#626 trusted SystemRoot and Program Files alone): Codex names the person's own shell, such as the
 * Microsoft Store's `pwsh.exe` alias in their user-writable WindowsApps folder, while what it runs is System32's
 * Windows PowerShell with its own prefix line, so the inner command is judged whatever PowerShell the wrapper names
 * (Martin, 2026-12-13 18:25, Ledung question #2477: "a — Judge the inner command, whatever PowerShell it names";
 * issue #633).
 */
function namesPowerShell(program: string): boolean {
  return /^(?:powershell|pwsh)(?:\.exe)?$/i.test(program.split(/[\\/]/).pop()!);
}

/**
 * What PowerShell reads differently from a plain command line (self-check finding 1 of #626): variables and
 * subexpressions (`$`, `(`), script blocks, splatting and arrays (`{`, `@`, `,`), chaining and redirection, its escape
 * character and comments. A script without any of them runs one native command with the words as written; Ledung's
 * checks, written for POSIX shells, would read a script with them as something it is not (`git log (Remove-Item …)`
 * would pass a `git log` prefix grant), so such a script is not unwrapped.
 */
// And (self-check round 2) anything but printable ASCII, since PowerShell splits words at a no-break space, a vertical
// tab and other spaces a POSIX reading keeps inside a word; and `%`, for `--%`, after which PowerShell passes the rest
// raw (its quotes no longer group words) and expands %NAME%.
// And (self-check round 3) any quote or backslash: Windows PowerShell 5.1 rebuilds a native program's command line
// without escaping an inner `"`, turns a trailing `\` before its added quote into an escape, and drops an empty
// argument, so a quoted word can reach gh as several. With none, every word is bare and reaches it as written.
const POWERSHELL_SPECIAL = /[$(){}@,;&|<>`#%'"\\]|[^\x20-\x7e]/;

/**
 * The command in Codex's PowerShell wrapper (issue #626): on Windows Codex runs every command as
 * `<powershell> [-NoProfile] -Command '<command>'`, joined as POSIX shells quote it. A PowerShell (namesPowerShell),
 * any of -NoLogo, -NoProfile, -NonInteractive, then -Command (or -c) and one word that is a plain command
 * (POWERSHELL_SPECIAL); anything else is null, and the command is judged as sent. Only on Windows: there Codex runs
 * its own PowerShell whatever the wrapper names, while elsewhere the program named is what runs, and a `pwsh` there may
 * be a script the session wrote (self-check finding 1 of #633, as finding 1 of #604 for `sh`).
 */
export function powerShellCommand(command: string, platform: NodeJS.Platform = process.platform): string | null {
  if (platform !== 'win32') return null;
  const words = shellWords(command);
  if (!words || words.length < 3 || !namesPowerShell(words[0]!)) return null;
  let i = 1;
  while (i < words.length && /^-(?:NoLogo|NoProfile|NonInteractive)$/i.test(words[i]!)) i++;
  if (!/^-(?:Command|c)$/i.test(words[i] ?? '') || words.length !== i + 2) return null;
  const inner = words[i + 1]!;
  return inner.trim() && !POWERSHELL_SPECIAL.test(inner) ? inner : null;
}

/**
 * Codex's per-command folder grant (issue #634): with this feature on, a command can ask to write to named folders
 * (`sandbox_permissions: "with_additional_permissions"`), its approval names them (additionalPermissions), and once
 * allowed it runs in the session's own sandbox with those folders added, the deny list kept. It is the only way an
 * allowed command runs on Windows: there an escalated command is given write to the whole drive (Codex's
 * for_approved_command), which Codex's Windows sandbox fails to set up ("setup refresh had errors"). Codex marks the
 * feature as under development, off by default, so its shape may change in any release: it is used only with the
 * Codex versions sessions are pinned to (CODEX_SESSION_VERSIONS): 0.175.0, where #634 read and tried it, and 0.177.4,
 * where the approved-read test's folder-grant ask passed on Windows (PR #648's Windows evidence). A new version needs
 * this checked again before it joins the list.
 */
export const CODEX_FOLDER_GRANT_FEATURE = 'exec_permission_approvals';

/**
 * Whether Codex's folder grant is turned on for a session on `platform`: on Windows only, where it is the one way an
 * allowed command runs. Elsewhere today's escalated route stays (self-check of #634, finding 1): with the feature on,
 * Codex's own instructions steer a write outside the project (a package cache, /tmp) to a folder grant, which Ledung
 * refuses unasked (declined since #631, which no longer ends the turn), where the escalation reached the person before.
 */
export function codexFolderGrant(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32';
}

/** The path functions of `platform`: Windows paths are compared without case, as Windows reads them. */
function pathsOf(platform: NodeJS.Platform) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const fold = (s: string) => (platform === 'win32' ? s.toLowerCase() : s);
  /** Whether `child` is `parent` or inside it. */
  const within = (child: string, parent: string) => {
    const rel = p.relative(fold(p.resolve(parent)), fold(p.resolve(child)));
    return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel));
  };
  return { p, within };
}

/**
 * The real path of `file`, or of its nearest folder that exists with the rest joined on; null when none can be read;
 * undefined in a folder that doesn't answer (issue #840), or when a link on the way points nowhere yet (self-check of #634, finding 2): where a write through it lands
 * can't be known, so it is not taken as inside anything.
 */
function realPathOf(file: string, p: typeof path.posix): string | null | undefined {
  let at = file;
  const rest: string[] = [];
  for (;;) {
    try {
      return p.join(folderFs.realpathSync.native(at), ...rest.reverse());
    } catch (e) {
      if (e instanceof FolderHeldError) return undefined;
      if (folderFs.lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) return undefined;
      const up = p.dirname(at);
      if (up === at) return null;
      rest.push(p.basename(at));
      at = up;
    }
  }
}

/**
 * Why Ledung refuses a command's folder grant (issue #634), or null when it may be asked: what an Allow grants is
 * write to the project folder only (Martin, 2026-12-13, Ledung question #2487: "a — Ready now, folder-grant route,
 * writes to the project folder only"). Every folder it names, to read or to write, must be the project folder or inside
 * it by its real path (a link inside that points out is outside), and not a path the deny list names or
 * one inside it: Codex lets the most specific entry win, so a write on a denied file's own path, or deeper, would lift
 * the deny. A grant of network access, a glob or one of Codex's special paths (the root, a temp folder) is refused; a
 * deny entry only narrows and is let be. The network needs no grant: the session's profile has it for every command
 * (issue #641), so a grant that asks for it is told to ask for its folders alone.
 */
export function folderGrantProblem(grant: unknown, o: { cwd: string; denied: readonly string[]; platform?: NodeJS.Platform }): string | null {
  const { p, within } = pathsOf(o.platform ?? process.platform);
  const g = grant && typeof grant === 'object' ? grant as Record<string, any> : null;
  if (!g) return 'it names no folders';
  if (g.network?.enabled) return 'it asks for network access, which every command of this session has already: ask for the folders alone';
  const fsGrant = g.fileSystem ?? g.file_system;
  const paths: string[] = [];
  for (const key of ['read', 'write']) {
    const list = fsGrant?.[key];
    if (list === null || list === undefined) continue;
    if (!Array.isArray(list) || !list.every((x) => typeof x === 'string')) return `its ${key} list is not a list of paths`;
    paths.push(...list);
  }
  for (const e of fsGrant?.entries ?? []) {
    if (e?.access === 'deny') continue;
    if (e?.access !== 'read' && e?.access !== 'write') return `it asks for ${JSON.stringify(e?.access)} access`;
    if (e?.path?.type !== 'path' || typeof e.path.path !== 'string') return 'it names a pattern or a special path, not a folder';
    paths.push(e.path.path);
  }
  if (!paths.length) return 'it names no folders';
  const project = realPathOf(o.cwd, p) || o.cwd;
  for (const at of paths) {
    if (!p.isAbsolute(at)) return `${at} is not a full path`;
    // By real path only: Codex may name the project by its real path (on macOS /private/var for /var), and a link in
    // the project that points out of it is outside.
    const found = realPathOf(at, p);
    if (found === undefined) return `${at} goes through a link that points nowhere yet`;
    const real = found ?? at;
    if (!within(real, project)) return `${at} is outside the project folder ${o.cwd}`;
    if (o.denied.some((d) => within(at, d) || within(real, d))) return `${at} is on Ledung's deny list`;
  }
  return null;
}

/** The folders a grant asks to write to, for the person's card. */
function grantWrites(grant: any): string[] {
  const fsGrant = grant?.fileSystem ?? grant?.file_system;
  const entries = (fsGrant?.entries ?? []).filter((e: any) => e?.access === 'write').map((e: any) => e?.path?.path);
  return [...new Set([...(fsGrant?.write ?? []), ...entries].filter((x): x is string => typeof x === 'string'))];
}

/**
 * Why Ledung refuses an approval that carries no folder grant, on a system where it would give more than the project
 * folder (issue #634), or null to ask it as before. On Windows such an approval may be an escalation, which Codex runs
 * with write to the whole drive (and its sandbox then fails), and the request doesn't say which it is; elsewhere it is
 * asked as before (macOS and Linux keep the escalated route, whose deny list #603 proved on macOS).
 */
export function plainApprovalRefusal(platform: NodeJS.Platform = process.platform): string | null {
  return platform === 'win32'
    ? 'on Windows Ledung allows a Codex command only with a folder grant inside the project folder. Run it again with sandbox_permissions "with_additional_permissions" and additional_permissions.file_system.write naming the project folder, or a folder in it, that the command writes to.'
    : null;
}

/** The line a Windows session's instructions get (issue #634): the way to ask for a write that Ledung can allow there. */
export const WINDOWS_WRITE_NOTE = 'Writing on this computer: a command that writes runs only when you ask for it with sandbox_permissions "with_additional_permissions" and additional_permissions.file_system.write naming the project folder (or a folder in it) it writes to. Ledung refuses "require_escalated" and any folder outside the project here.';

/** Codex's decision on an approval (CommandExecutionApprovalDecision, FileChangeApprovalDecision). */
type Decision = string | Record<string, unknown>;

/**
 * What an approval offers, from its availableDecisions; all four when it names none (an older server, a file change).
 * A Deny never ends the turn: it is always decline (codexDecision).
 */
export function approvalChoices(available: unknown): { decisions: Decision[]; choices: PermissionChoices } {
  const decisions: Decision[] = Array.isArray(available) ? available : ['accept', 'acceptForSession', 'decline', 'cancel'];
  return { decisions, choices: { session: decisions.includes('acceptForSession'), denyEndsTurn: false } };
}

/**
 * Ledung's answer as Codex's decision, from what the request offered. Allow for this session is Codex's
 * acceptForSession only: its execpolicy amendment is a lasting rule for a command prefix in Codex's own rules, which
 * would let later commands with that prefix, sensitive ones too, run without reaching Ledung.
 * Deny is always decline (issue #631): Codex 0.175's command approvals offer only accept and cancel, but its answer
 * takes decline ("the agent will continue the turn") whatever was offered, and a real Codex 0.175 then skipped the
 * command and went on. Cancel ended a Codex manager's turn at every call the judge referred to the person (#606's
 * play check), so it is never sent.
 */
export function codexDecision(answer: PermissionAnswer, decisions: readonly Decision[]): Decision {
  if (answer.behavior === 'allow') return answer.updatedPermissions?.length && decisions.includes('acceptForSession') ? 'acceptForSession' : 'accept';
  return 'decline';
}

/** Ledung's tools as Codex's dynamic tools: each one's arguments as JSON Schema. */
export function codexDynamicTools(set: LedungToolSet): { type: 'function'; name: string; description: string; inputSchema: unknown }[] {
  return set.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, inputSchema: z.toJSONSchema(z.object(t.inputSchema), { io: 'input', unrepresentable: 'any' }) }));
}

/**
 * The fingerprint of the tools a thread is given (issue #606): a thread keeps the tools it started with, so a changed
 * fingerprint means a resumed thread lacks Ledung's current ones.
 */
export function codexToolsFingerprint(set: LedungToolSet): string {
  return crypto.createHash('sha256').update(JSON.stringify(codexDynamicTools(set))).digest('hex').slice(0, 16);
}

/** The person's images as Codex input: data URLs (ImageBlock: base64 with its media type). */
function imageInput(images: PromptInput['images']): Record<string, unknown>[] {
  return images.flatMap((i) => {
    const s = (i as { source?: { type?: string; media_type?: string; data?: string } }).source;
    return s?.type === 'base64' && s.data ? [{ type: 'image', url: `data:${s.media_type};base64,${s.data}` }] : [];
  });
}

const text = (t: string) => ({ type: 'text', text: t, text_elements: [] });

// The translation: one line of Codex's into one message in Claude Code's shape, or null for a line that shows nothing.
// Pure, so the store (at the host's line) and the session (in the stream) read the same line alike.

const assistant = (id: string, content: unknown[]) => ({ type: 'assistant', message: { id, role: 'assistant', content }, parent_tool_use_id: null });
const toolUse = (id: string, name: string, input: unknown) => assistant(id, [{ type: 'tool_use', id, name, input }]);
const toolResult = (id: string, content: string, isError: boolean) => ({
  type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, parent_tool_use_id: null,
});

/** The name a Ledung tool has in Claude Code, so the page and the session know a Codex call of it the same way. */
export const ledungToolName = (server: string, tool: string) => `mcp__${server}__${tool}`;

function itemStarted(item: any, server: string): Record<string, unknown> | null {
  switch (item?.type) {
    case 'commandExecution':
      return toolUse(item.id, 'Bash', { command: item.command, ...(item.cwd ? { cwd: item.cwd } : {}) });
    case 'fileChange':
      return toolUse(item.id, CODEX_PATCH_TOOL, patchInput(item.changes));
    case 'mcpToolCall':
      return toolUse(item.id, ledungToolName(item.server, item.tool), item.arguments ?? {});
    case 'dynamicToolCall':
      return toolUse(item.id, ledungToolName(server, item.tool), item.arguments ?? {});
    case 'webSearch':
      return toolUse(item.id, 'WebSearch', { query: item.query ?? '' });
    default:
      return null;
  }
}

function itemCompleted(item: any): Record<string, unknown> | null {
  switch (item?.type) {
    case 'agentMessage':
      return item.text ? assistant(item.id, [{ type: 'text', text: item.text }]) : null;
    case 'reasoning': {
      const thought = [...(item.summary ?? []), ...(item.content ?? [])].join('\n').trim();
      return thought ? assistant(item.id, [{ type: 'thinking', thinking: thought }]) : null;
    }
    case 'commandExecution': {
      const ran = item.status === 'completed' && (item.exitCode ?? 0) === 0;
      const said = item.status === 'declined' ? 'Not run: declined.' : (item.aggregatedOutput ?? '');
      const exit = item.exitCode !== null && item.exitCode !== undefined && item.exitCode !== 0 ? `\n(exit code ${item.exitCode})` : '';
      return toolResult(item.id, `${said}${exit}`, !ran);
    }
    case 'fileChange':
      return toolResult(item.id, item.status === 'completed' ? `Changed: ${(item.changes ?? []).map((c: any) => c.path).join(', ')}` : `Not changed: ${item.status}.`, item.status !== 'completed');
    case 'mcpToolCall':
      return toolResult(item.id, item.error?.message ?? (item.result?.content ?? []).map((c: any) => (typeof c?.text === 'string' ? c.text : JSON.stringify(c))).join('\n'), !!item.error);
    case 'dynamicToolCall':
      return toolResult(item.id, (item.contentItems ?? []).map((c: any) => c?.text ?? '').join('\n'), item.success === false);
    case 'webSearch':
      return toolResult(item.id, '', false);
    case 'contextCompaction':
      return { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual' }, parent_tool_use_id: null };
    default:
      return null;
  }
}

/** The tool name a Codex file change is shown and asked under: one call for the whole patch, whatever it touches. */
export const CODEX_PATCH_TOOL = 'apply_patch';

/** A patch as a call's input: every path in `file_paths`, which the sensitive check reads as it reads a file tool's path. */
export function patchInput(changes: unknown): { file_paths: string[]; changes: unknown[] } {
  const list = Array.isArray(changes) ? changes : [];
  // A rename's destination is a path too (kind.move_path): a rename to .env meets the sensitive check.
  const paths = list.flatMap((c) => [c?.path, c?.kind?.move_path]).filter((p): p is string => typeof p === 'string');
  return { file_paths: paths, changes: list };
}

/**
 * One line Codex wrote, as the message Ledung stores and the session reads, or null. `server`: the name Ledung's tools
 * have (LedungToolSet.name), so a call of one reads as Claude Code's call of it.
 */
export function codexMessage(m: any, server: string): Record<string, unknown> | null {
  if (!m || typeof m !== 'object') return null;
  // The answer to thread/start or thread/resume: the session's init, with the thread as its id.
  if (m.method === undefined && m.id !== undefined) {
    const r = m.result;
    // The answers Ledung asks for at the start (issue #580): the plan's windows now, and the account's models.
    if (r?.rateLimits && typeof r.rateLimits === 'object') return { type: 'codex_rate_limits', snapshots: r.rateLimitsByLimitId ? Object.values(r.rateLimitsByLimitId) : [r.rateLimits] };
    if (Array.isArray(r?.data) && r.data.length && r.data.every((x: any) => typeof x?.model === 'string' && Array.isArray(x.supportedReasoningEfforts))) return { type: 'codex_models', models: codexModels(r.data) };
    return r?.thread?.id && typeof r.model === 'string'
      ? {
        type: 'system', subtype: 'init', session_id: r.thread.id, model: r.model, cwd: r.cwd ?? r.thread.cwd, provider: 'codex', codex_version: r.thread.cliVersion ?? null,
        approvals_reviewer: r.approvalsReviewer ?? null,
        // The instruction files Codex's loader read for this thread (issue #605), for the transcript's note.
        ...(Array.isArray(r.instructionSources) ? { instruction_sources: r.instructionSources.filter((f: unknown) => typeof f === 'string') } : {}),
      }
      : null;
  }
  if (m.id !== undefined) return null; // a request: the provider answers it, nothing to show
  const p = m.params ?? {};
  switch (m.method) {
    // Usage (issue #580, spike Q4): read by the usage recorder, never stored or shown as a message.
    case 'thread/tokenUsage/updated':
      return { type: 'codex_usage', threadId: p.threadId, turnId: p.turnId, tokenUsage: p.tokenUsage };
    case 'account/rateLimits/updated':
      return p.rateLimits ? { type: 'codex_rate_limits', snapshots: [p.rateLimits] } : null;
    case 'item/started':
      return itemStarted(p.item, server);
    case 'item/completed':
      return itemCompleted(p.item);
    case 'turn/completed': {
      const turn = p.turn ?? {};
      const ok = turn.status === 'completed';
      return {
        type: 'result', subtype: ok ? 'success' : 'error_during_execution', is_error: !ok && turn.status !== 'interrupted', num_turns: 1,
        duration_ms: turn.durationMs ?? 0, result: turn.error?.message ?? '', session_id: p.threadId, ...(turn.error?.message ? { errors: [turn.error.message] } : {}),
      };
    }
    default:
      return null;
  }
}

/** The line types the Codex provider makes for Ledung's own use (issue #580): read, never stored or shown. */
export const CODEX_INTERNAL_TYPES: ReadonlySet<string> = new Set(['codex_usage', 'codex_rate_limits', 'codex_models']);

/** The models model/list offered, as the page's lists take them: shown ones, each with the efforts it takes. */
export function codexModels(data: any[]): CodexModelInfo[] {
  return data.filter((x) => !x.hidden).map((x) => ({
    id: String(x.model), name: String(x.displayName || x.model), isDefault: !!x.isDefault,
    efforts: (x.supportedReasoningEfforts as any[]).map((e) => String(e?.reasoningEffort ?? '')).filter((e) => CODEX_EFFORTS.has(e)),
    defaultEffort: CODEX_EFFORTS.has(String(x.defaultReasoningEffort)) ? String(x.defaultReasoningEffort) : null,
  }));
}

/** A message queue the session reads; ends with the connection, or throws its error. */
class Messages implements AsyncIterable<unknown> {
  private readonly queue: unknown[] = [];
  private wake: (() => void) | null = null;
  private done = false;
  private error: Error | null = null;

  push(m: unknown): void {
    this.queue.push(m);
    this.wake?.();
  }

  end(error?: Error): void {
    if (this.done) return;
    this.done = true;
    this.error = error ?? null;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<unknown> {
    for (;;) {
      while (this.queue.length) yield this.queue.shift();
      if (this.done) {
        if (this.error) throw this.error;
        return;
      }
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

/** Who reviews a thread's approvals (ApprovalsReviewer): the person, through Ledung, never Codex's own reviewer (#603). */
export const APPROVALS_REVIEWER = 'user';

/** Why a session ends when Codex says its thread's approvals go to another reviewer (issue #603). */
export const selfReviewRefusal = (reviewer: unknown) =>
  `Codex would review its own approvals, so Ledung did not start this session: its thread's reviewer is ${JSON.stringify(reviewer ?? null)}, not ${JSON.stringify(APPROVALS_REVIEWER)}, the person.`;

/** JSON-RPC's "method not found", the answer to a request Ledung does not take. */
const NOT_HANDLED = -32601;

/** A running Codex session: the app-server behind the host, one thread. */
export class CodexConnection implements AgentConnection {
  readonly provider = 'codex' as const;
  private readonly host: HostConnection;
  private readonly start: AgentStart;
  private readonly extra: CodexExtra;
  private readonly stream = new Messages();
  /** Ledung's own request ids, unique to this connection: a reattached app-server may still answer an older one. */
  private readonly idPrefix = `ledung-${crypto.randomBytes(4).toString('hex')}-`;
  private nextId = 0;
  private readonly waiting = new Map<string, { resolve: (r: any) => void; reject: (e: Error) => void }>();
  /** Codex's requests being answered, by their JSON-RPC id: aborted when Codex settles one itself, or Ledung lets go. */
  private readonly answering = new Map<string, AbortController>();
  private threadId: string | null = null;
  private turnId: string | null = null;
  /** A turn/start sent and not yet answered: its answer names the turn before turn/started may arrive (#609). */
  private starting: Promise<any> | null = null;
  private model: string | undefined;
  private effort: string | undefined;
  /** Context-only prompts (a `!` command's output, #212), sent with the next prompt that starts a turn. */
  private context: string[] = [];
  private closed = false;
  /** A compact was asked for: the turn Codex runs for it ends as no turn of the session's. */
  private compacting = false;
  readonly ready: Promise<void>;

  constructor(host: HostConnection, start: AgentStart, extra: CodexExtra) {
    this.host = host;
    this.start = start;
    this.extra = extra;
    this.model = start.model;
    this.effort = start.effort;
    readline.createInterface({ input: host.stdout }).on('line', (line) => this.onLine(line)).on('close', () => this.ended());
    host.on('error', (e: Error) => this.ended(e));
    this.ready = this.open();
    this.ready.then(() => {
      // A command held while no Ledung listened (a restart): asked about now.
      this.extra.hook?.held();
      // The plan's windows and the account's models at once, not only after the first turn (issue #580); their answers
      // reach the session as lines like any other. Neither is needed to run, so a refusal is let go.
      void this.request('account/rateLimits/read', { threadId: this.threadId }).catch(() => {});
      void this.request('model/list', { limit: 200 }).catch(() => {});
      return this.readPrompts();
    }, (e: Error) => this.ended(new Error(`Codex did not start: ${e.message}`)));
  }

  /** Whether this session's threads get Codex's folder grant. */
  private get folderGrant(): boolean {
    return this.extra.folderGrant ?? codexFolderGrant(this.platform);
  }

  /** The system the session's commands run on. */
  private get platform(): NodeJS.Platform {
    return this.extra.platform ?? process.platform;
  }

  get messages(): AsyncIterable<unknown> {
    return this.stream;
  }

  private write(m: Record<string, unknown>): void {
    if (!this.closed) this.host.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  }

  private request(method: string, params: unknown): Promise<any> {
    const id = `${this.idPrefix}${this.nextId++}`;
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('The session has ended.'));
      this.waiting.set(id, { resolve, reject });
      this.write({ id, method, params });
    });
  }

  /** initialize, then the thread: started, resumed, or (reattached) already open. */
  private async open(): Promise<void> {
    if (this.extra.reattachThread) {
      this.threadId = this.extra.reattachThread;
      return;
    }
    // experimentalApi: dynamic tools need it (spike Q2).
    await this.request('initialize', { clientInfo: { name: 'ledung', title: 'Ledung', version: '1' }, capabilities: { experimentalApi: true } });
    this.write({ method: 'initialized' });
    await this.hookTrusted();
    // Before the thread, so its first turn has them (issue #610); a reattached app-server keeps the ones it was given.
    if (this.extra.skillRoots?.length) {
      await this.request('skills/extraRoots/set', { extraRoots: this.extra.skillRoots }).catch((e: Error) => this.extra.skillsRefused?.(e.message));
    }
    const r = this.start.resume
      ? await this.request('thread/resume', { threadId: this.start.resume, ...await this.threadParams(false), excludeTurns: true })
      : await this.request('thread/start', await this.threadParams(true));
    this.reviewedByPerson(r);
    this.threadId = r.thread.id;
    if (!this.start.resume) this.extra.threadStarted?.();
  }

  /**
   * Ledung's hook given at the start must be one Codex lists as trusted (issue #631), or the manager's sensitive
   * commands would run unchecked: otherwise no thread is opened, and the app-server is stopped.
   */
  private async hookTrusted(): Promise<void> {
    const hook = this.extra.hook;
    if (!hook?.args.length) return;
    const listed = ledungHook(await this.request('hooks/list', { cwds: [this.start.cwd] }).catch(() => null), hook.command);
    if (listed?.trustStatus === 'trusted') return;
    this.host.stop();
    throw new Error(`Codex did not run Ledung's check of this manager's sensitive commands (its hook is ${listed ? `"${listed.trustStatus}"` : 'not listed'}), so Ledung did not open its thread.`);
  }

  /**
   * Codex's answer to a thread's start, resume or clear must name the person as its reviewer (issue #603): "Eligible
   * OpenAI sessions default to auto_review", a subagent that approves or denies instead of Ledung. Any other answer,
   * or none, ends the session before a turn is sent, and stops its Codex.
   */
  private reviewedByPerson(r: any): void {
    if (r?.approvalsReviewer === APPROVALS_REVIEWER) return;
    this.host.stop();
    throw new Error(selfReviewRefusal(r?.approvalsReviewer));
  }

  /** A thread's settings: on start, its tools too (thread/resume takes none). */
  private async threadParams(withTools: boolean): Promise<Record<string, unknown>> {
    // Fail closed (self-check of #581, finding 1): a thread is never opened without its deny list, which a reattached
    // connection's clear would otherwise have done, reading Ledung's data folder unasked.
    if (!this.extra.denied) throw new Error('Ledung has no deny list for this Codex thread, so it does not open one.');
    return {
      cwd: this.start.cwd,
      // Every write is asked (spike Q1's set-up): what Codex changes reaches Ledung's routing.
      approvalPolicy: 'on-request',
      // Every approval to Ledung, never to Codex's own reviewer (issue #603); the answer is checked (reviewedByPerson).
      approvalsReviewer: APPROVALS_REVIEWER,
      // Ledung's profile, never `sandbox` (it can't be combined with one) nor the `permissions` field (it broke every
      // turn): reads all but the denied paths, writes nothing unasked (issue #581, spike change 2).
      // And Codex's loader reads CLAUDE.md where a folder has no AGENTS.md (issue #605): one file for both agents.
      // And the folder grant (issue #634, CODEX_FOLDER_GRANT_FEATURE): a write a command asks for names its folders,
      // which Ledung checks (folderGrantProblem) before the person is asked.
      // And the profile's MCP servers (issue #610), first, so no key of Ledung's after them can be one of theirs; and
      // Codex's `apps` off, the account's connectors, an MCP server no profile named (codex-mcp.ts).
      config: {
        mcp_servers: this.extra.mcpServers ?? {},
        ...sessionConfig(this.extra.denied), project_doc_fallback_filenames: CODEX_FALLBACK_DOCS,
        features: { apps: false, ...(this.folderGrant ? { [CODEX_FOLDER_GRANT_FEATURE]: true } : {}) },
      },
      developerInstructions: [this.extra.instructions ? await this.extra.instructions() : this.start.tools.instructions, ...(this.platform === 'win32' ? [WINDOWS_WRITE_NOTE] : [])].join('\n\n'),
      ...(this.model ? { model: this.model } : {}),
      ...(withTools ? { dynamicTools: codexDynamicTools(this.start.tools) } : {}),
    };
  }

  private onLine(line: string): void {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;
    if (typeof m.method === 'string' && m.id !== undefined && m.id !== null) {
      void this.answer(m);
      return;
    }
    if (m.method === undefined && m.id !== undefined) {
      const w = this.waiting.get(String(m.id));
      if (w) {
        this.waiting.delete(String(m.id));
        if (m.error) w.reject(new Error(m.error.message ?? 'Codex refused the request.'));
        else w.resolve(m.result);
      }
    }
    if (m.method === 'turn/started') this.turnId = m.params?.turn?.id ?? null;
    // Ledung's hook held a command (issue #631): Codex reports only the blocked hook run, so the session reads what.
    if (m.method === 'hook/completed' && m.params?.run?.status === 'blocked') this.extra.hook?.held();
    if (m.method === 'item/started' && m.params?.item?.type === 'fileChange') this.patches.set(m.params.item.id, m.params.item.changes);
    if (m.method === 'item/fileChange/patchUpdated' && m.params?.itemId) this.patches.set(m.params.itemId, m.params.changes);
    // An MCP call's item comes before its approval, which names only the server and the tool (issue #610).
    // Each call of a tool on its own (self-check round 2): two at once keep two entries, the oldest asked first.
    if (m.params?.item?.type === 'mcpToolCall' && (m.method === 'item/started' || m.method === 'item/completed')) {
      const key = `${m.params.item.server}\u0000${m.params.item.tool}`;
      const open = (this.mcpCalls.get(key) ?? []).filter((id) => id !== m.params.item.id);
      if (m.method === 'item/started') open.push(m.params.item.id);
      if (open.length) this.mcpCalls.set(key, open);
      else this.mcpCalls.delete(key);
    }
    // Codex settled a request itself (an interrupted turn): the prompt for it goes.
    if (m.method === 'serverRequest/resolved') this.answering.get(JSON.stringify(m.params?.requestId))?.abort();
    const shown = codexMessage(m, this.start.tools.name);
    if (m.method === 'turn/completed') {
      if (m.params?.turn?.id === this.turnId) this.turnId = null;
      // A compact's turn ends as Claude Code's /compact does, with no turn of the session's own (num_turns 0).
      if (this.compacting && shown) {
        this.compacting = false;
        shown.num_turns = 0;
      }
    }
    // Usage, limits and models are the store's (read at the host's line), not the session's stream (issue #580).
    if (shown && !CODEX_INTERNAL_TYPES.has(String(shown.type))) this.stream.push(shown);
  }

  /** A request from Codex: an approval, a call of a Ledung tool, or something Ledung does not take. */
  private async answer(m: { id: string | number; method: string; params?: any }): Promise<void> {
    const key = JSON.stringify(m.id);
    // The host re-sends a waiting request after a Ledung restart; one being answered here is answered once.
    if (this.answering.has(key)) return;
    const abort = new AbortController();
    this.answering.set(key, abort);
    try {
      const result = await this.handle(m.method, m.params ?? {}, abort.signal, key);
      // Not when Codex settled it itself, nor when Ledung let go (a restart): the host re-sends it to the next Ledung.
      if (!abort.signal.aborted) {
        this.write({ id: m.id, ...('error' in result ? { error: result.error } : { result: result.result }) });
      }
    } catch (e) {
      if (!abort.signal.aborted) this.write({ id: m.id, error: { code: -32603, message: (e as Error).message } });
    } finally {
      this.answering.delete(key);
    }
  }

  private async handle(method: string, p: any, signal: AbortSignal, requestKey: string): Promise<{ result: unknown } | { error: { code: number; message: string } }> {
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const { decisions, choices } = approvalChoices(p.availableDecisions);
        // A network approval comes with no command (networkApprovalContext instead): declined, since the session's
        // profile already has the network (issue #641) and asked as Bash "" its session grant would cover every command. Input
        // for a running terminal (kind writeStdin) doesn't carry the input: asked as its command, a grant or a person
        // would allow text nobody saw (self-check round 3); declined too, as any kind this version doesn't name.
        const kind = p.kind ?? 'command';
        if ((kind !== 'command' && kind !== 'humanCommand') || p.networkApprovalContext || typeof p.command !== 'string' || !p.command.trim()) return { result: { decision: codexDecision({ behavior: 'deny', message: '' }, decisions) } };
        // What an Allow may grant (issue #634): a folder grant only inside the project folder, and on Windows nothing
        // without one. A refusal is not asked; the session is told why at its next prompt.
        const grant = p.additionalPermissions ?? null;
        const refused = grant ? folderGrantProblem(grant, { cwd: this.start.cwd, denied: this.extra.denied ?? [], platform: this.platform }) : plainApprovalRefusal(this.platform);
        if (refused) {
          this.told.push(`Ledung refused the command \`${p.command}\` without asking: ${grant ? `its folder grant is not one Ledung gives, since ${refused}` : refused}`);
          return { result: { decision: codexDecision({ behavior: 'deny', message: '' }, decisions) } };
        }
        const writes = grant ? grantWrites(grant) : [];
        const input = { command: p.command, ...(p.cwd ? { cwd: p.cwd } : {}) };
        const reason = [p.reason, writes.length ? `For this command only, Codex asks to write to ${writes.join(', ')}.` : ''].filter(Boolean).join(' ');
        const answer = await this.start.onPermission('Bash', input, {
          signal, decisionReason: reason || undefined, requestId: approvalRequestId(p), toolUseID: p.itemId, choices,
        });
        this.tellDeclined(answer, `the command \`${p.command}\``, signal);
        return { result: { decision: codexDecision(answer, decisions) } };
      }
      case 'item/fileChange/requestApproval': {
        // No "this session" for a file change: Ledung's grant for it would be the whole tool, every later patch on
        // any file (self-check finding 1); and Codex's acceptForSession is not limited to these files either.
        const { decisions, choices } = approvalChoices(['accept', 'decline', 'cancel']);
        // The paths are on the item, which Codex announced before asking. Changes that can't be found are declined,
        // not asked: with no paths the sensitive check could not see a .env among them (self-check finding 2).
        const asked = this.extra.askedInput?.(approvalRequestId(p));
        const changes = this.patches.has(p.itemId) || !Array.isArray(asked?.changes) ? await this.patchOf(p.itemId) : asked.changes;
        const input = changes && patchInput(changes);
        if (!input || !input.changes.every((c: any) => typeof c?.path === 'string')) return { result: { decision: 'decline' } };
        const answer = await this.start.onPermission(CODEX_PATCH_TOOL, input, {
          signal, decisionReason: p.reason ?? undefined, requestId: approvalRequestId(p), toolUseID: p.itemId, choices,
        });
        this.tellDeclined(answer, `the change to ${input.file_paths.join(', ')}`, signal);
        return { result: { decision: codexDecision(answer, decisions) } };
      }
      case 'item/tool/call':
        return { result: await this.callTool(p, signal) };
      case 'mcpServer/elicitation/request': {
        // A tool call Codex asks about (issue #610: every profile server's tools are set to ask): through the gate, as a
        // Claude session's MCP call, under its Claude Code name; Allow once only, as Codex keeps no grant for it here.
        // Any other elicitation (a server asking the person for input) is declined, as before.
        const call = mcpToolApproval(p);
        // A server by Ledung's tools' own name would pass as them, unasked (unaskedTool): never one of theirs.
        if (!call || call.server.toLowerCase() === this.start.tools.name.toLowerCase()) return { result: elicitationAnswer(false) };
        // Only for a call Codex announced (self-check finding 4): a server's own elicitation could carry the same tag
        // and name any tool, so one with no started call of that tool is declined unasked. After a Ledung restart the
        // announcement is gone, and the waiting call is declined: the session is told at its next prompt.
        // The oldest announced call not yet asked about, taken off the list as its ask is taken (code review of PR #698,
        // finding 3): a later ask of the same tool is shown under its own call, never one already answered.
        const callKey = `${call.server}\u0000${call.tool}`;
        const waiting = this.mcpCalls.get(callKey) ?? [];
        const itemId = waiting.shift();
        if (waiting.length) this.mcpCalls.set(callKey, waiting);
        else this.mcpCalls.delete(callKey);
        if (!itemId) {
          this.told.push(`Ledung declined the call of ${ledungToolName(call.server, call.tool)} unasked: Codex asked about it with no call of it under way (after a Ledung restart, ask again).`);
          return { result: elicitationAnswer(false) };
        }
        const toolName = ledungToolName(call.server, call.tool);
        const answer = await this.start.onPermission(toolName, call.input, {
          signal, decisionReason: call.message || undefined, requestId: `codex-mcp:${p.turnId ?? ''}:${requestKey}`,
          toolUseID: itemId, choices: { session: false, denyEndsTurn: false },
        });
        this.tellDeclined(answer, `the call of ${toolName}`, signal);
        return { result: elicitationAnswer(answer.behavior === 'allow') };
      }
      default:
        // Network or folder grants, questions to the user and the rest: not offered by Ledung yet; Codex goes on without.
        return { error: { code: NOT_HANDLED, message: `Ledung does not answer ${method}.` } };
    }
  }

  /**
   * Why Ledung declined an approval, for the session (issue #604): Codex's answer carries only the decision (0.175.0's
   * CommandExecutionRequestApprovalResponse and FileChangeRequestApprovalResponse have no reason), so it goes at the
   * start of the next prompt, as a Claude session reads a refused call's reason in its result. Not an answer that is
   * never written (Codex settled it, or Ledung let go), nor one with nothing to say.
   */
  private tellDeclined(answer: PermissionAnswer, what: string, signal: AbortSignal): void {
    if (answer.behavior !== 'deny' || !answer.message.trim() || signal.aborted) return;
    this.told.push(`Ledung declined ${what}: ${answer.message.trim()}`);
  }

  /** What Ledung declined since the last prompt, and why (tellDeclined): said at the start of the next one. */
  private told: string[] = [];

  /** The MCP calls announced and not yet asked about, oldest first, by server and tool (issue #610). */
  private readonly mcpCalls = new Map<string, string[]>();

  /** A file change's changes, by item id, from item/started; its approval comes after it. */
  private readonly patches = new Map<string, unknown>();

  /**
   * A file change's changes: from its item/started, or, for an approval the host re-sent after a Ledung restart, from
   * the thread, since that line came to the Ledung before.
   */
  private async patchOf(itemId: string): Promise<unknown[] | null> {
    const known = this.patches.get(itemId);
    if (Array.isArray(known) && known.length) return known;
    const r = await this.request('thread/read', { threadId: this.threadId, includeTurns: true }).catch(() => null);
    for (const t of r?.thread?.turns ?? []) {
      for (const i of t.items ?? []) if (i?.id === itemId && i.type === 'fileChange' && Array.isArray(i.changes) && i.changes.length) return i.changes;
    }
    return null;
  }

  private async callTool(p: any, signal: AbortSignal): Promise<{ contentItems: ({ type: 'inputText'; text: string } | { type: 'inputImage'; imageUrl: string })[]; success: boolean }> {
    const fail = (t: string) => ({ contentItems: [{ type: 'inputText' as const, text: t }], success: false });
    const t = this.start.tools.tools.find((x) => x.name === p.tool);
    if (!t || (p.namespace ?? null) !== null) return fail(`There is no Ledung tool ${p.tool}.`);
    const parsed = z.object(t.inputSchema).safeParse(p.arguments ?? {});
    if (!parsed.success) return fail(`Invalid arguments for ${p.tool}: ${parsed.error.message}`);
    // The session's gate first, as a Claude session's call passes its PreToolUse hook (issue #604): a pause or usage
    // stop holds it, a stop refuses it, and a tool that is always the person's is asked of them. Its reason is the answer.
    if (this.extra.gateTool) {
      const answer = await this.extra.gateTool(ledungToolName(this.start.tools.name, p.tool), parsed.data as Record<string, unknown>, {
        signal, requestId: `codex-tool:${p.callId}`, toolUseID: p.callId, choices: { session: false, denyEndsTurn: false },
      });
      if (answer.behavior === 'deny') return fail(answer.message.trim() || `Ledung did not run ${p.tool}.`);
    }
    const r = await t.handler(parsed.data as never, { signal });
    const note = this.extra.toolNote?.(ledungToolName(this.start.tools.name, p.tool));
    // A picture (browser_screenshot, issue #749) as the app server's image item, a data URL.
    const items = r.content.map((c) => (c.type === 'image' ? { type: 'inputImage' as const, imageUrl: `data:${c.mimeType};base64,${c.data}` } : { type: 'inputText' as const, text: c.text }));
    return { contentItems: [...items, ...(note ? [{ type: 'inputText' as const, text: note }] : [])], success: !r.isError };
  }

  /** The session's prompts: each starts a turn, or joins the one running (turn/start steers an active turn). */
  private async readPrompts(): Promise<void> {
    try {
      for await (const p of this.start.prompts) {
        if (this.closed) return;
        if (p.contextOnly) {
          this.context.push(p.text);
          continue;
        }
        if (/^\/compact(\s|$)/.test(p.text)) {
          this.compacting = true;
          await this.request('thread/compact/start', { threadId: this.threadId });
          continue;
        }
        // A clear is a new thread for the same session (research §2): its answer is the session's new init.
        if (p.text === '/clear') {
          const r = await this.request('thread/start', await this.threadParams(true));
          this.reviewedByPerson(r);
          this.threadId = r.thread.id;
          this.extra.threadStarted?.();
          this.turnId = null;
          this.context = [];
          this.told = [];
          this.stream.push({ type: 'conversation_reset' });
          this.stream.push({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, duration_ms: 0, result: '' });
          continue;
        }
        const extra = await this.extra.promptContext?.(p.text).catch(() => '') ?? '';
        // What Ledung declined since the last prompt first (tellDeclined, issue #604), then the prompt itself.
        const input = [...this.told.splice(0).map(text), ...imageInput(p.images), ...(p.text ? [text(p.text)] : []), ...[...this.context.splice(0), extra].filter(Boolean).map(text)];
        // The person as reviewer on every turn too (self-check of #603, finding 1): a thread reattached after a Ledung
        // restart may have been opened before #603, with no reviewer named; turn/start sets it for this turn and the rest.
        this.starting = this.request('turn/start', {
          threadId: this.threadId, input, approvalsReviewer: APPROVALS_REVIEWER, ...(this.model ? { model: this.model } : {}), ...(this.effort ? { effort: this.effort } : {}),
        });
        try {
          await this.starting;
        } finally {
          this.starting = null;
        }
      }
    } catch (e) {
      this.ended(e as Error);
    }
  }

  /** The thread's MCP servers as Codex reports them (issue #610), every page of them. */
  async mcpServers(): Promise<McpServerInfo[]> {
    if (!this.threadId) throw new Error('The Codex thread has not started yet.');
    const all: unknown[] = [];
    let cursor: string | null = null;
    do {
      const r: any = await this.request('mcpServerStatus/list', { threadId: this.threadId, detail: 'toolsAndAuthOnly', ...(cursor ? { cursor } : {}) });
      all.push(...(Array.isArray(r?.data) ? r.data : []));
      cursor = typeof r?.nextCursor === 'string' && r.nextCursor ? r.nextCursor : null;
    } while (cursor && all.length < 1000);
    return codexMcpStatus(all);
  }

  /** Reloads the thread's MCP servers (issue #610): Codex starts them again at the next turn, all of them. */
  async reloadMcpServers(): Promise<void> {
    await this.request('config/mcpServer/reload', {});
  }

  /** Whether a turn was found to interrupt (issue #609: a Pause that found none says so). */
  async interrupt(): Promise<boolean> {
    let turn = this.turnId;
    // Asked just after turn/start (self-check of #609, finding 2): its answer names the turn.
    if (!turn && this.starting) turn = (await this.starting.catch(() => null))?.turn?.id ?? this.turnId;
    // Reattached mid-turn: the running turn is asked of Codex.
    if (!turn && this.threadId) {
      const r = await this.request('thread/read', { threadId: this.threadId, includeTurns: true }).catch(() => null);
      turn = (r?.thread?.turns ?? []).findLast((t: any) => t.status === 'inProgress')?.id ?? null;
    }
    if (!turn) return false;
    await this.request('turn/interrupt', { threadId: this.threadId, turnId: turn });
    return true;
  }

  /** From the next turn: turn/start carries the model and effort, which stay for the turns after it. */
  async setModel(model: string): Promise<void> {
    this.model = model;
  }

  /** Only a level Codex has: a turn/start Codex refuses ends the session. */
  async setEffort(effort: string): Promise<void> {
    if (CODEX_EFFORTS.has(effort)) this.effort = effort;
  }

  /** Codex has no Claude Code permission modes; its approvals all come to Ledung. */
  async setPermissionMode(_mode: PermissionMode): Promise<void> {}

  private ended(error?: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.waiting.values()) w.reject(error ?? new Error('The session has ended.'));
    this.waiting.clear();
    for (const a of this.answering.values()) a.abort();
    this.stream.end(error);
  }

  close(): void {
    this.ended();
    this.host.kill();
  }
}

/** The key a re-sent approval is known by (pendingPermissionByRequest): its item, and its callback for a subcommand. */
function approvalRequestId(p: any): string {
  return `codex:${p.itemId}${p.approvalId ? `:${p.approvalId}` : ''}`;
}

export const codexProvider: AgentProvider<CodexExtra, CodexConnection> = {
  id: 'codex',
  capabilities: { profiles: true, skills: false, remoteControl: false, mcpStatus: true, awayMode: true, lockdownB: false, docker: false, permissionModes: false },
  async start(start: AgentStart, extra: CodexExtra): Promise<CodexConnection> {
    const { command, args } = commandFor(extra.program);
    const host = start.launch({
      command, args: [...args, 'app-server', ...(extra.configArgs ?? []), ...(extra.hook?.args ?? [])], cwd: start.cwd,
      env: { ...start.env, ...(extra.home ? { CODEX_HOME: extra.home } : {}), ...(extra.hook?.env ?? {}) },
    });
    return new CodexConnection(host, start, extra);
  },
};
