// A runner decides how a session's Claude Code process is started and stopped for a project.
// The session host does the starting and stopping (src/host/); the runner only describes it.
// Everything else in Ledung is the same whichever runner a session uses.
import { execFile } from 'node:child_process';
import type { LaunchSpec } from '../host/protocol.ts';
import type { GhAnswer, GitState } from '../sessions/pr-poll.ts';
import type { ShellKind, ShellSpawn } from './shell-run.ts';
import type { SkillFile } from '../sessions/skills.ts';
import type { ClaudeChoice } from './claude-program.ts';

export interface Runner {
  readonly kind: 'local' | 'docker';
  /** The working directory Claude Code sees: the project folder, or the session's own folder. */
  readonly cwd: string;
  /** Checks that the project can be started (folder exists, container running). Throws a readable error if not. */
  prepare(): Promise<void>;
  /** The version of the Claude Code this runner starts, or null when it can't be found (lockdown level B, issue #109). */
  claudeVersion(): Promise<string | null>;
  /**
   * The Claude Code program on this computer a session started now runs, and why when it isn't the one the
   * config asks for (issue #341). Left out by a runner that names no program: a container runs its own `claude`.
   */
  claudeProgram?(): Promise<ClaudeChoice>;
  /**
   * Turns what the session's agent would start into what the host should start, and how to stop it. `secrets`: the
   * session's locked secrets (issue #468), whose values are in input.env; never put on a command line.
   */
  launchSpec(input: LaunchInput, secrets?: LaunchSecrets): LaunchSpec;
  /**
   * The git branch of the session's folder, or null if it isn't a repository (step 5). `folder`: the worktree the
   * session moved itself into (issue #902), on this computer only; default: the folder it was started in.
   */
  currentBranch(folder?: string): Promise<string | null>;
  /**
   * Whose `gh` login the GitHub calls below use: sessions with the same scope share one batched pull request
   * query and one budget (issue #252). "local" for this computer; a container's own otherwise.
   */
  readonly ghScope: string;
  /** What git knows locally about the branch and its remote, for the pull request poll (issue #252); null: not a repository. Free: no GitHub call. `folder`: as for currentBranch. */
  gitState(folder?: string): Promise<GitState | null>;
  /** `gh api <args>` where the session runs, with `input` on its standard input. Never throws. */
  ghApi(args: string[], input: string | null, timeoutMs: number): Promise<GhAnswer>;
  /**
   * The Claude Code files that name plugins, as Claude Code in this session sees them: the user's
   * settings and installed plugins (in configDir, the account's login folder, when given) and the
   * project's settings. Missing files are left out. For session profiles (#20).
   */
  pluginSettingsTexts(configDir: string | null): Promise<string[]>;
  /**
   * The user's own skills' SKILL.md files in Claude Code's config folder (configDir, the account's login
   * folder, when given), as Claude Code in this session sees them: each one's start. For the skill picker (#300).
   */
  skillFiles(configDir: string | null): Promise<SkillFile[]>;
  /**
   * A question's snapshot (issue #781): copies Claude Code conversation `from`, up to and including its entry `upTo`, into
   * a new conversation `to` next to it, where the session runs (configDir: the account's login folder, as above). False
   * when `upTo` isn't written yet; throws when there is no such conversation. Ids are UUIDs, checked.
   */
  copyConversation(configDir: string | null, from: string, upTo: string, to: string): Promise<boolean>;
  /** Deletes conversation `id` that copyConversation made: only that id's files. */
  removeConversationCopy(configDir: string | null, id: string): Promise<void>;
  /** A file inside the project folder (a relative path with "/"), as Claude Code there sees it; null when missing. */
  readProjectFile(relative: string): Promise<string | null>;
  /**
   * `gh pr view <pr> [-R repo] --json <fields>` where the session runs, for away mode's floors (issue #35):
   * its output, or why there is none. Never throws. `cwd`: a folder inside the project folder to read in, where the
   * session's shell stands, for a merge that names no repository (issue #143); default the project folder.
   */
  pullRequestView(pr: number, repo: string | null, fields: string, timeoutMs: number, cwd?: string): Promise<{ json: string } | { error: string }>;
  /**
   * How to run a person's `!` command in the session's folder (issue #212): `kind` is the shell on Windows,
   * `env` the session's environment (sessionEnv's rules, with the project's login). Throws a readable error.
   */
  shell(command: string, kind: ShellKind, env: Record<string, string>, secretNames?: readonly string[]): ShellSpawn & { shellName: string };
}

/**
 * What a session's agent asks to start, whichever agent it is (issue #578): the Agent SDK's spawn request for Claude
 * Code has this shape, and another provider builds one. The environment always goes through sessionEnv.
 */
export interface LaunchInput {
  command: string;
  args: string[];
  cwd?: string;
  env: Record<string, string | undefined>;
}

/**
 * A session's locked secrets at its launch (issue #468): the variables whose values options.env carries, and the
 * env file Claude Code sources before each Bash command (CLAUDE_ENV_FILE) with its fixed text.
 */
export interface LaunchSecrets {
  names: readonly string[];
  envFile: string;
  script: string;
}

/** A failed command's reason in a few words, for away mode's record. */
export function failureReason(e: unknown, timeoutMs: number): string {
  const err = e as { killed?: boolean; signal?: string; code?: unknown; stderr?: string; message?: string };
  if (err.killed || err.signal === 'SIGTERM') return `gh did not answer within ${Math.round(timeoutMs / 1000)} s`;
  if (err.code === 'ENOENT') return 'gh is not installed where the session runs';
  const text = (err.stderr || err.message || 'gh failed').trim().split(/\r?\n/)[0] ?? 'gh failed';
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** Where plugins are named, relative to Claude Code's config folder and to the project folder. */
export const PLUGIN_FILES = { config: ['settings.json', 'plugins/installed_plugins.json'], project: ['.claude/settings.json', '.claude/settings.local.json'] };

/**
 * Prefixes of variables a session never inherits. LEDUNG_*: a Ledung started from inside a session would silently
 * use this Ledung's config or data. ELECTRON_* (issue #361): a Ledung started from an Electron program inherits
 * ELECTRON_RUN_AS_NODE and the like, and every Electron program a session starts (the `code` CLI, an Electron tool)
 * would then run as plain Node instead of as itself. The core refuses to run on Electron's binary (src/platform/
 * runtime.ts), so the hosts it starts with process.execPath are never Electron apps that need them.
 */
const NOT_INHERITED = ['LEDUNG_', 'ELECTRON_'];

/** The environment for a session's agent: what its launch passes, without the variables NOT_INHERITED names. */
export function sessionEnv(options: Pick<LaunchInput, 'env'>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.env)) {
    if (value === undefined) continue;
    const prefix = NOT_INHERITED.find((p) => name.startsWith(p));
    if (!prefix) kept[name] = value;
  }
  return kept;
}

/** Runs a command with `input` on its standard input; rejects like execFile, with what it printed on `stdout`. */
export function runWithInput(command: string, args: string[], input: string | null, timeoutMs: number): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }));
      else resolve({ stdout: String(stdout) });
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(input ?? '');
  });
}

/** `gh api` through runWithInput, as a GhAnswer: a failure keeps what gh printed, since a GraphQL error still prints the body. */
export async function ghApiAnswer(command: string, args: string[], input: string | null, timeoutMs: number): Promise<GhAnswer> {
  try {
    return { ok: true, stdout: (await runWithInput(command, args, input, timeoutMs)).stdout };
  } catch (e) {
    return { ok: false, stdout: String((e as { stdout?: unknown }).stdout ?? ''), error: failureReason(e, timeoutMs) };
  }
}
