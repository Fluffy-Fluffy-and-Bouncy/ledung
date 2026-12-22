// Runs Claude Code inside a project's running container through `docker exec -i`.
//
// Claude runs in its own process group (`setsid -w`), and the group's id goes into a pid file, so
// stopping ends everything the session started inside the container, not just the `docker exec`
// client (docs/steps/step-1a-spike.md, finding 3; the stopping itself is in src/host/stop.ts).
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import type { DockerProjectConfig } from '../config.ts';
import type { LaunchSpec } from '../host/protocol.ts';
import { failureReason, ghApiAnswer, PLUGIN_FILES, sessionEnv, type LaunchInput, type LaunchSecrets, type Runner } from './runner.ts';
import { GIT_STATE, type GhAnswer, type GitState } from '../sessions/pr-poll.ts';
import { containerProblem, lockdownOf } from '../projects/lockdown.ts';
import { stopInContainer } from '../host/stop.ts';
import type { ShellSpawn } from './shell-run.ts';
import { shellFolder } from '../accounts/signin.ts';
import { SIGN_IN_ENV } from '../accounts/store.ts';
import { SKILL_HEAD_BYTES, type SkillFile } from '../sessions/skills.ts';
import { containerEnvFilePart } from '../secrets/runtime.ts';
import type { FileRead } from '../sessions/flow-files.ts';
import { FLOW_IN_FOLDER, FLOW_TEXT_FILE } from '../shared/flow.ts';
import { FileError } from '../sessions/files.ts';
import { containerFailure, REAL_FN, type ContainerExec } from '../sessions/container-files.ts';
import { runCappedBytes } from '../sessions/git-read.ts';
import { checkConversationId, CONTAINER_COPY_SCRIPT, CONTAINER_REMOVE_SCRIPT } from '../sessions/conversation-copy.ts';

const run = promisify(execFile);

const SECRET_ENV = new Set(['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY']);

/**
 * An account's sign-in folder in the container (issue #342) is set inside it, not by `docker exec -e`: a folder
 * in the container user's home ("~/...") is only known there. The script part that sets it, and the
 * environment without it; none: the container's own login. Claude Code's other files stay the container user's.
 */
function loginFolderPart(env: Record<string, string>): { set: string; env: Record<string, string> } {
  const folder = env[SIGN_IN_ENV];
  if (folder === undefined || folder === process.env[SIGN_IN_ENV]) return { set: '', env };
  const rest = { ...env };
  delete rest[SIGN_IN_ENV];
  return { set: `${SIGN_IN_ENV}=${shellFolder(folder)}; export ${SIGN_IN_ENV}; `, env: rest };
}

/** The login folder a script in the container reads Claude Code's files from: the account's, or the container user's own. */
function configFolder(configDir: string | null): string {
  return configDir ? shellFolder(configDir) : '"${CLAUDE_CONFIG_DIR:-$HOME/.claude}"';
}

/** How long `docker inspect` may take before a start is refused as Docker not answering (issue #701). */
export const INSPECT_TIMEOUT_MS = 20_000;

/**
 * Why `docker inspect` of `container` failed, in plain words (issue #701): every failure used to be "not found",
 * which sent the person looking for a missing container while Docker Desktop's engine answered 500 to everything.
 * `err` is execFile's error: `stderr`, and `killed` when the timeout stopped it.
 */
export function inspectFailure(container: string, err: unknown, timeoutMs = INSPECT_TIMEOUT_MS): string {
  const e = (err ?? {}) as { stderr?: unknown; killed?: boolean; message?: unknown };
  const stderr = typeof e.stderr === 'string' ? e.stderr : '';
  if (!e.killed && /no such (object|container)/i.test(stderr)) {
    return `The container "${container}" was not found. Is the dev container started?`;
  }
  const first = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  let said = e.killed ? `no answer within ${Math.round(timeoutMs / 1000)} s` : first(stderr) || first(typeof e.message === 'string' ? e.message : '') || 'it failed';
  said = said.replace(/[.\s]+$/, '');
  if (said.length > 200) said = `${said.slice(0, 199)}…`;
  return `Docker isn't answering: ${said}${said.endsWith('…') ? '' : '.'} Restart Docker Desktop, then try again.`;
}

/**
 * `docker inspect [args] container`'s output, with a timeout so a hung Docker refuses the start instead of hanging it;
 * a failure is thrown as inspectFailure's words. `docker` is the command, replaced in tests.
 */
export async function inspectContainer(container: string, args: string[], opts: { maxBuffer?: number; timeoutMs?: number; docker?: string[] } = {}): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? INSPECT_TIMEOUT_MS;
  const [file, ...pre] = opts.docker ?? ['docker'];
  try {
    const { stdout } = await run(file!, [...pre, 'inspect', ...args, container], { windowsHide: true, timeout: timeoutMs, ...(opts.maxBuffer ? { maxBuffer: opts.maxBuffer } : {}) });
    return stdout.trim();
  } catch (err) {
    throw new Error(inspectFailure(container, err, timeoutMs));
  }
}

export class DockerRunner implements Runner {
  readonly kind = 'docker';
  readonly cwd: string;
  private readonly project: DockerProjectConfig;
  private readonly tag: string;
  /** Numbers the `!` commands, each with its own tag (issue #212). */
  private shells = 0;

  /** `workDir`: a folder inside the project the session works in, such as its run's worktree (workflow part 3f). */
  constructor(project: DockerProjectConfig, sessionId: string, workDir?: string | null) {
    this.project = project;
    this.cwd = workDir || project.pathInContainer;
    this.tag = `ledung-${sessionId}`;
  }

  /** `args` are the script's $1, $2 …; `maxBuffer` raises execFile's 1 MB default for a large answer. */
  private exec(script: string, timeout?: number, args: string[] = [], maxBuffer?: number): Promise<{ stdout: string }> {
    const user = this.project.user ? ['-u', this.project.user] : [];
    return run('docker', ['exec', ...user, this.project.container, 'sh', '-c', script, 'sh', ...args], { windowsHide: true, timeout, ...(maxBuffer ? { maxBuffer } : {}) });
  }

  async prepare(): Promise<void> {
    const running = await inspectContainer(this.project.container, ['-f', '{{.State.Running}}']);
    if (running !== 'true') throw new Error(`The container "${this.project.container}" is not running.`);
    // `docker exec -w` into a missing folder fails with exit code 127 and no useful message (finding 4).
    try {
      await this.exec(`test -d '${this.cwd.replace(/'/g, `'\\''`)}'`);
    } catch {
      throw new Error(`The folder ${this.cwd} does not exist in the container "${this.project.container}".`);
    }
    // Lockdown level B (issue #109): the container is the wall, so it is checked before every start.
    const lock = lockdownOf(this.project);
    if (lock.level === 'B') {
      const stdout = await inspectContainer(this.project.container, [], { maxBuffer: 16 * 1024 * 1024 });
      const problem = containerProblem(JSON.parse(stdout), { container: this.project.container, folder: this.cwd, network: lock.dockerNetwork ?? null });
      if (problem) throw new Error(problem);
    }
  }

  /** The Claude Code inside the container, as `claude --version` there says. */
  async claudeVersion(): Promise<string | null> {
    try {
      return (await this.exec('claude --version', 15000)).stdout.trim() || null;
    } catch {
      return null;
    }
  }

  async currentBranch(): Promise<string | null> {
    try {
      const { stdout } = await this.exec(`git -C '${this.cwd.replace(/'/g, `'\\''`)}' rev-parse --abbrev-ref HEAD`);
      return stdout.trim() || null;
    } catch {
      return null;
    }
  }

  /** The container's own `gh` login, per container and user. */
  get ghScope(): string {
    return `docker:${this.project.container}${this.project.user ? `:${this.project.user}` : ''}`;
  }

  async gitState(): Promise<GitState | null> {
    const SEP = '--ledung-git--';
    const q = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
    const git = (args: string[]) => `git -C ${q(this.cwd)} ${args.map(q).join(' ')} 2>/dev/null`;
    try {
      const { stdout } = await this.exec(`${git(['rev-parse', '--abbrev-ref', 'HEAD'])}; echo ${SEP}; ${git(GIT_STATE.config)}; echo ${SEP}; ${git(GIT_STATE.refs)}`, 10000);
      const [head = '', config = '', refs = ''] = stdout.split(`${SEP}\n`);
      return head.trim() ? { head, config, refs } : null;
    } catch {
      return null;
    }
  }

  ghApi(args: string[], input: string | null, timeoutMs: number): Promise<GhAnswer> {
    const user = this.project.user ? ['-u', this.project.user] : [];
    return ghApiAnswer('docker', ['exec', '-i', ...user, this.project.container, 'gh', 'api', ...args], input, timeoutMs);
  }

  /** In the given Claude Code folder in the container, else the container user's own. */
  async pluginSettingsTexts(configDir: string | null): Promise<string[]> {
    const SEP = '--ledung-file--';
    const cwd = this.cwd.replace(/'/g, `'\\''`);
    const files = [
      ...PLUGIN_FILES.config.map((f) => `${configFolder(configDir)}/${f}`),
      ...PLUGIN_FILES.project.map((f) => `'${cwd}/${f}'`),
    ];
    try {
      const { stdout } = await this.exec(files.map((f) => `cat ${f} 2>/dev/null; echo; echo ${SEP}`).join('; '));
      return stdout.split(SEP).map((t) => t.trim()).filter(Boolean);
    } catch {
      return [];
    }
  }

  /** In the given Claude Code folder in the container, else the container user's own. */
  async skillFiles(configDir: string | null): Promise<SkillFile[]> {
    const SEP = '--ledung-skill--';
    const script = `D=${configFolder(configDir)}; for f in "$D"/skills/*/SKILL.md "$D"/skills/synced/*/*/SKILL.md; do [ -f "$f" ] || continue; echo "${SEP} \${f#$D/}"; head -c ${SKILL_HEAD_BYTES} "$f"; echo; done`;
    try {
      const { stdout } = await this.exec(script, 15000);
      return stdout.split(`${SEP} `).slice(1).map((chunk) => {
        const nl = chunk.indexOf('\n');
        return { path: chunk.slice(0, nl).trim(), text: chunk.slice(nl + 1) };
      });
    } catch {
      return [];
    }
  }

  /** In the container, as its user (issue #781): Claude Code's transcripts are there. */
  async copyConversation(configDir: string | null, from: string, upTo: string, to: string): Promise<boolean> {
    for (const id of [from, to]) checkConversationId(id);
    // upTo goes into a grep pattern: a UUID too, as every transcript entry's is.
    checkConversationId(upTo);
    try {
      return (await this.exec(`D=${configFolder(configDir)}; ${CONTAINER_COPY_SCRIPT}`, 60_000, [from, upTo, to])).stdout.includes('copied');
    } catch (e) {
      const stderr = String((e as { stderr?: unknown }).stderr ?? '').trim();
      throw new Error(stderr || (e as Error).message);
    }
  }

  async removeConversationCopy(configDir: string | null, id: string): Promise<void> {
    checkConversationId(id);
    await this.exec(`D=${configFolder(configDir)}; ${CONTAINER_REMOVE_SCRIPT}`, 30_000, [id]);
  }

  async readProjectFile(relative: string): Promise<string | null> {
    const file = `${this.cwd.replace(/\/+$/, '')}/${relative}`.replace(/'/g, `'\\''`);
    try {
      return (await this.exec(`cat '${file}'`)).stdout;
    } catch {
      return null;
    }
  }

  /**
   * Text files inside the project folder, with the file viewer's rules applied in the container (issue #310): links
   * resolved first (readlink -f, which busybox has too), refused when they lead outside the folder, are not a file,
   * are larger than `maxBytes`, have a NUL byte in their start or go past `budget` bytes in all. One `docker exec`
   * for all, the names as arguments so the command line doesn't grow with the script (review of #310, finding 1).
   * Each is its text, missing, or refused with the reason; all refused when the container can't be reached.
   */
  async readInsideProject(files: string[], maxBytes: number, budget: number): Promise<Map<string, FileRead>> {
    if (!files.length) return new Map();
    const mark = `--ledung-file-${randomUUID()}--`;
    let stdout: string;
    try {
      ({ stdout } = await this.exec(INSIDE_PROJECT_SCRIPT, 15000, [mark, this.cwd, String(Math.floor(maxBytes)), String(Math.floor(budget)), ...files], budget + 1024 * 1024));
    } catch (e) {
      // docker's own words, not the command (which is the whole script).
      const said = (e as { stderr?: string }).stderr?.trim().split('\n')[0] || (e as { killed?: boolean }).killed && 'no answer within 15 s' || 'docker exec failed';
      const why = `the container "${this.project.container}" could not be read (${said})`;
      return new Map(files.map((f) => [f, { refused: why }]));
    }
    return splitMarked(stdout, files, mark);
  }

  /**
   * The .md files in the flow folder's briefs/ and overlays/, its manager.md (issues #311, #322) and the flows in
   * flows/ (#447), by their path there; none when it can't be read.
   */
  async listFlowFolder(): Promise<string[]> {
    try {
      const { stdout } = await this.exec(LIST_FLOW_SCRIPT, 15000, [this.cwd]);
      return stdout.split('\n').filter((l) => FLOW_TEXT_FILE.test(l) || FLOW_IN_FOLDER.test(l)).slice(0, 600);
    } catch {
      return [];
    }
  }

  /**
   * Writes files into the project's .ledung/workflow in the container (issue #311), with WRITE_FLOW_SCRIPT: first one
   * exec that checks them all (no link on the way, nothing in the way that isn't a folder or file), then one per file
   * with its text on stdin, so no text is ever on a command line and its size is not limited by one. A flow deleted or
   * renamed (#447) is removed by one exec of its own, with the same checks.
   */
  async writeFlowFiles(files: ({ path: string; text: string } | { path: string; remove: true })[]): Promise<void> {
    const fail = (e: unknown): never => {
      const said = (e as { stdout?: string }).stdout?.trim().split('\n').pop() || (e as { stderr?: string }).stderr?.trim().split('\n')[0] || 'docker exec failed';
      throw new FileError(`The container "${this.project.container}" refused the save: ${said}`);
    };
    await this.exec(WRITE_FLOW_SCRIPT, 15000, ['check', this.cwd, ...files.map((f) => f.path)]).catch(fail);
    for (const f of files) {
      if ('remove' in f) await this.exec(WRITE_FLOW_SCRIPT, 15000, ['remove', this.cwd, f.path]).catch(fail);
      else await this.execInput(WRITE_FLOW_SCRIPT, ['write', this.cwd, f.path], f.text, 30000).catch(fail);
    }
  }

  /**
   * How the project's files are read (issue #122): one `docker exec -i` of a fixed script with the values as its
   * arguments, as the project's user, with a time limit and a cap on what it may print. Docker's own failure (the
   * container stopped or missing, Docker not running) comes back as `failed`, in plain words.
   */
  fileExec(): ContainerExec {
    const user = this.project.user ? ['-u', this.project.user] : [];
    const container = this.project.container;
    return async (script, args, opts) => {
      // Inside the container too, where it has `timeout`: a time limit here ends only the docker client (security review
      // of #122, finding 7). At most a few at once per container, so page requests can't pile up processes in it.
      const seconds = String(Math.max(1, Math.ceil(opts.timeoutMs / 1000)));
      const r = await inTurn(container, () => runCappedBytes('docker', ['exec', '-i', ...user, container, 'sh', '-c', TIMED_SCRIPT, 'sh', seconds, script, ...args], opts));
      if (r.timedOut) return { failed: containerFailure(container, '', true, opts.timeoutMs) };
      if (r.code === null && !r.truncated) return { failed: containerFailure(container, r.stderr, false, opts.timeoutMs) };
      // docker exec's own errors exit with 125-127 or say "Error response from daemon"; the scripts' own exit codes are lower.
      if (r.code !== 0 && ((r.code! >= 125 && r.code! <= 127) || /error response from daemon|docker daemon|error during connect/i.test(r.stderr))) {
        return { failed: containerFailure(container, r.stderr, false, opts.timeoutMs) };
      }
      return r;
    };
  }

  /** `docker exec -i`, `input` on its stdin. */
  private execInput(script: string, args: string[], input: string, timeout: number): Promise<{ stdout: string }> {
    const user = this.project.user ? ['-u', this.project.user] : [];
    return new Promise((resolve, reject) => {
      const child = execFile('docker', ['exec', '-i', ...user, this.project.container, 'sh', '-c', script, 'sh', ...args], { windowsHide: true, timeout }, (e, stdout, stderr) => {
        if (e) reject(Object.assign(e, { stdout, stderr }));
        else resolve({ stdout });
      });
      // A docker exec that ends before reading it all (container stopped, the script refusing) breaks the pipe: its
      // exit says what went wrong, and an unhandled stdin error would end Ledung (as in src/runners/runner.ts).
      child.stdin?.on('error', () => {});
      child.stdin?.end(input);
    });
  }

  async pullRequestView(pr: number, repo: string | null, fields: string, timeoutMs: number, cwd?: string): Promise<{ json: string } | { error: string }> {
    const q = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
    try {
      const { stdout } = await this.exec(`cd ${q(cwd ?? this.cwd)} && gh pr view ${Number(pr)}${repo ? ` -R ${q(repo)}` : ''} --json ${q(fields)}`, timeoutMs);
      return { json: stdout };
    } catch (e) {
      return { error: failureReason(e, timeoutMs) };
    }
  }

  launchSpec(options: LaunchInput, secrets?: LaunchSecrets): LaunchSpec {
    // Pass on only what the SDK added or changed; the rest of this machine's environment stays out.
    const env = sessionEnv(options);
    const login = loginFolderPart(env);
    // A key goes by name only: docker takes its value from its own environment (which the host passes
    // on), so it never appears on a command line (projects and accounts, P3). So does a locked secret (#468).
    const byName = new Set([...SECRET_ENV, ...(secrets?.names ?? [])]);
    const envFlags = Object.entries(login.env)
      .filter(([k, v]) => process.env[k] !== v || byName.has(k))
      .flatMap(([k, v]) => ['-e', byName.has(k) ? k : `${k}=${v}`]);
    // The env file is the container's (#468): written inside it at launch, private to the container user.
    const envFile = secrets ? containerEnvFilePart(secrets.envFile, secrets.script) : '';
    const user = this.project.user ? ['-u', this.project.user] : [];
    const pidFile = `/tmp/${this.tag}.pid`;
    const args = [
      'exec', '-i', ...user, '-w', this.cwd, ...envFlags, '-e', `LEDUNG_TAG=${this.tag}`, this.project.container,
      'setsid', '-w', 'sh', '-c', `echo $$ > ${pidFile}; ${login.set}${envFile}exec claude "$@"`, 'sh', ...options.args,
    ];
    return { command: 'docker', args, env, stop: { kind: 'docker', container: this.project.container, user: this.project.user, tag: this.tag } };
  }

  /**
   * A `!` command in the container, as the project's user, in its folder (issue #212): bash where the image
   * has it, else sh. Its own tag, so ending it ends what it started there and nothing of the session's.
   */
  shell(command: string, _kind: unknown, base: Record<string, string>, secretNames: readonly string[] = []): ShellSpawn & { shellName: string } {
    const env = sessionEnv({ env: base });
    const login = loginFolderPart(env);
    const tag = `${this.tag}-sh${++this.shells}-`;
    // The login goes by name only, as for Claude Code (launchSpec), and so do locked secrets (#468).
    const envFlags = Object.keys(env).filter((k) => SECRET_ENV.has(k) || secretNames.includes(k)).flatMap((k) => ['-e', k]);
    const user = this.project.user ? ['-u', this.project.user] : [];
    const script = `echo $$ > /tmp/${tag}.pid; ${login.set}if command -v bash >/dev/null 2>&1; then exec bash -c "$1"; else exec sh -c "$1"; fi`;
    const args = ['exec', ...user, '-w', this.cwd, ...envFlags, '-e', `LEDUNG_TAG=${tag}`, this.project.container, 'sh', '-c', script, 'sh', command];
    const stop = { kind: 'docker' as const, container: this.project.container, user: this.project.user, tag };
    return { command: 'docker', args, env, shellName: `the container ${this.project.container}`, endInside: async () => void await stopInContainer(stop) };
  }
}

/** fileExec's wrapper: $1 the seconds, $2 the script, then its arguments; under `timeout` where the container has it. */
export const TIMED_SCRIPT = 't=$1; s=$2; shift 2; if command -v timeout >/dev/null 2>&1; then exec timeout -s KILL "$t" sh -c "$s" sh "$@"; else exec sh -c "$s" sh "$@"; fi';

/** At most FILE_READS_AT_ONCE container file reads at once per container; the rest wait their turn. */
const FILE_READS_AT_ONCE = 4;
const fileReads = new Map<string, { running: number; waiting: (() => void)[] }>();
async function inTurn<T>(container: string, run: () => Promise<T>): Promise<T> {
  const q = fileReads.get(container) ?? { running: 0, waiting: [] };
  fileReads.set(container, q);
  if (q.running >= FILE_READS_AT_ONCE) await new Promise<void>((resolve) => q.waiting.push(resolve));
  q.running++;
  try {
    return await run();
  } finally {
    q.running--;
    const next = q.waiting.shift();
    if (next) next();
    else if (!q.running) fileReads.delete(container);
  }
}

/**
 * The script readInsideProject runs: $1 the mark, $2 the project folder, $3 the most one file may have, $4 the most
 * all may have, then the files. Each gets a line "<mark> <index> <status>", "ok" followed by its text: only a file
 * whose real path is inside the folder's real path (a real path with a newline in it counts as outside, issue #131), a
 * plain file within the limits, with no NUL byte in its first 8 KB (its start is as long with the NUL bytes taken out
 * as with them).
 */
export const INSIDE_PROJECT_SCRIPT = [
  'mark=$1; root=$(readlink -f -- "$2") || { echo "$mark - unreachable"; exit 0; }; max=$3; left=$4; shift 4; i=0',
  // The container viewer's real: a name ending in a newline can't stand for the one without it (issue #131).
  ...REAL_FN,
  'for f in "$@"; do',
  '  p="$root/$f"',
  '  if [ ! -e "$p" ] && [ ! -L "$p" ]; then echo "$mark $i missing"',
  '  else',
  '    r=$(real "$p") || r=',
  '    case "$r" in',
  '      "$root"/*)',
  '        if [ ! -f "$r" ] || [ ! -r "$r" ]; then echo "$mark $i refused is not a file that can be read"',
  '        else',
  '          n=$(wc -c < "$r")',
  '          if [ "$n" -gt "$max" ]; then echo "$mark $i refused is larger than $max bytes"',
  '          elif [ "$n" -gt "$left" ]; then echo "$mark $i refused is past what the texts may have together"',
  String.raw`          elif [ "$(head -c 8192 "$r" | tr -d '\000' | wc -c)" != "$(head -c 8192 "$r" | wc -c)" ]; then echo "$mark $i refused is not a text file"`,
  '          else left=$((left - n)); echo "$mark $i ok"; cat -- "$r"',
  '          fi',
  '        fi;;',
  '      *) echo "$mark $i refused leads outside the project folder";;',
  '    esac',
  '  fi',
  '  i=$((i + 1))',
  'done',
].join('\n');

/**
 * listFlowFolder's script: $1 the project folder; prints manager.md, briefs/<name>.md, overlays/<name>.md and
 * flows/<name>.json, one a line (issues #311, #322, #447).
 */
export const LIST_FLOW_SCRIPT = [
  'w="$1/.ledung/workflow"',
  '[ -f "$w/manager.md" ] && echo manager.md',
  'for d in briefs overlays; do for f in "$w/$d"/*.md; do [ -f "$f" ] && echo "$d/${f##*/}"; done; done',
  'for f in "$w/flows"/*.json; do [ -f "$f" ] && echo "flows/${f##*/}"; done',
  'exit 0',
].join('\n');

/**
 * writeFlowFiles's script (issue #311): $1 "check", "write" or "remove", $2 the project folder, then the files by their
 * path in .ledung/workflow (checked against the format's names before). Every folder on the way and the file must be no
 * link, the folders folders and the file a file; "check" checks them all, "write" makes the folders and writes the one
 * file from stdin beside itself, then renames it over the old one, "remove" takes the one file away (a flow deleted or
 * renamed, #447). A refusal is the last line printed, with exit code 3.
 */
export const WRITE_FLOW_SCRIPT = [
  'mode=$1; root=$(readlink -f -- "$2") || { echo "the project folder is not in the container"; exit 3; }; shift 2',
  ...REAL_FN,
  'for f in "$@"; do',
  // Without a trailing slash, so a project at / makes no "//" that readlink -f would not give back below.
  '  d=${root%/}; rest=".ledung/workflow/$f"',
  '  while [ "${rest#*/}" != "$rest" ]; do',
  '    d="$d/${rest%%/*}"; rest=${rest#*/}',
  `    if [ -L "$d" ]; then echo "\${d#"$root"/} is a link; the builder writes only into the project's own .ledung/workflow folder"; exit 3`,
  '    elif [ ! -e "$d" ]; then if [ "$mode" = write ]; then mkdir -- "$d" || { echo "${d#"$root"/} could not be made"; exit 3; }; elif [ "$mode" = remove ]; then exit 0; fi',
  '    elif [ ! -d "$d" ]; then echo "${d#"$root"/} is not a folder"; exit 3',
  '    fi',
  '  done',
  '  p="$d/$rest"',
  `  if [ -L "$p" ]; then echo "$f is a link; the builder writes only into the project's own .ledung/workflow folder"; exit 3`,
  '  elif [ -e "$p" ] && [ ! -f "$p" ]; then echo "$f is not a file"; exit 3',
  '  fi',
  '  if [ "$mode" = remove ]; then rm -f -- "$p" || { echo "$f could not be removed"; exit 3; }; fi',
  '  if [ "$mode" = write ]; then',
  '    t="$p.ledung-$$.tmp"',
  '    if [ -e "$t" ] || [ -L "$t" ]; then echo "$f could not be written: $t is in the way"; exit 3; fi',
  '    if (set -C; cat > "$t"); then :; else rm -f -- "$t"; echo "$f could not be written"; exit 3; fi',
  // Checked again just before the rename: a folder on the way swapped for a link meanwhile (security review of PR #89, finding 4).
  `    if [ "$(real "$d")" != "$d" ]; then rm -f -- "$t"; echo "$f: a folder on the way became a link, or could not be checked; the builder writes only into the project's own .ledung/workflow folder"; exit 3; fi`,
  `    if [ -L "$p" ] || [ -d "$p" ]; then rm -f -- "$t"; echo "$f became a link or a folder; the builder writes only into the project's own .ledung/workflow folder"; exit 3; fi`,
  '    mv -f -- "$t" "$p" || { rm -f -- "$t"; echo "$f could not be written"; exit 3; }',
  '  fi',
  'done',
].join('\n');

/** The files readInsideProject's script printed, by name; one it said nothing about counts as missing. */
export function splitMarked(stdout: string, files: string[], mark: string): Map<string, FileRead> {
  const found = new Map<string, FileRead>(files.map((f) => [f, { missing: true }]));
  for (const chunk of stdout.split(`${mark} `).slice(1)) {
    const nl = chunk.indexOf('\n');
    const [index, status, ...why] = (nl < 0 ? chunk : chunk.slice(0, nl)).split(' ');
    if (index === '-') return new Map(files.map((f) => [f, { refused: "the project folder isn't in the container" }]));
    const file = files[Number(index)];
    if (file === undefined) continue;
    // echo ended the mark's line; cat added nothing, so the text runs up to the next mark.
    if (status === 'ok') found.set(file, { text: (nl < 0 ? '' : chunk.slice(nl + 1)).replace(/^\uFEFF/, '') });
    else if (status === 'refused') found.set(file, { refused: `${file} ${why.join(' ')}.` });
  }
  return found;
}
