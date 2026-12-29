// Which permission requests are sensitive: they always go to the user, whoever started the session,
// and no manager or grant can allow them (brief section 5; step 4, decision 2 of 2026-10-10).
// Decided by fixed patterns, never by anyone's judgement. There is no hidden built-in list (decision
// of 2026-10-12): the patterns are the config's global ones plus the project's own list, which starts
// out with the suggestions in src/shared/sensitive-suggestions.ts and which the user can edit.
import { suggestionName } from '../shared/sensitive-suggestions.ts';
import { HOLDS_BACK, SETTINGS_RULE, settingsAction } from './word.ts';
import { SECRET_FILE_PATTERN, SECRET_FILE_RULE } from '../shared/secrets.ts';
import { namesSecretFile } from './secret-file.ts';
import os from 'node:os';
import { userDataDir } from '../platform/paths.ts';

export interface SensitiveRules {
  /** Regular expressions (case-insensitive) matched against Bash and PowerShell commands. */
  commandPatterns: string[];
  /** Regular expressions (case-insensitive) matched against file paths of file tools. */
  pathPatterns: string[];
  /** MCP tool names (exact, e.g. mcp__db__query), or a server prefix ending in "__" (e.g. mcp__prod__). */
  mcpTools: string[];
}

export interface SensitiveMatch {
  /** Which rule matched, in plain words where the pattern is a suggested one; for the record and the page. */
  rule: string;
}

function filePaths(input: Record<string, unknown>): string[] {
  // file_paths: every file a Codex patch touches, one call for them all (issue #579, src/providers/codex.ts).
  const many = Array.isArray(input.file_paths) ? input.file_paths : [];
  return [...['file_path', 'path', 'notebook_path'].map((k) => input[k]), ...many].filter((v): v is string => typeof v === 'string');
}

/**
 * A shell word that reads as code, not a file: it starts with a letter, `_` or `$`, has no slash or colon, and has a
 * dot inside it (`process.env`, `import.meta.env`). A colon or a leading `-`/`@` marks a file argument
 * (`host:.env`, `C:.env`, `-f.env`; self-check of #278). It is not matched against the path entries, so `grep -rn process.env src` is not asked
 * (Martin, 2026-11-12, Ledung question #838: "b — Skip code-like words"; #278). The cost: a bare file argument
 * such as `config.prod.env` or `server.key` is not matched either; `.env`, `./server.key` and `config/.env` are.
 */
export const CODE_LIKE_WORD = /^[A-Za-z_$][^/\\:]*\.[^/\\:]+$/;

/** The rule named for a call that is always the user's to approve, whatever the lists say. */
export const ALWAYS_ASKED_RULE = "a manager's project tool, always yours to approve";
/** The rule named for a call that names Ledung's own data folder (Project-Ledung#473). */
export const DATA_FOLDER_RULE = "Ledung's own data folder, always yours to approve";

/** Where a data folder sits, and the folders a command may name it from. */
export interface DataFolderPlaces {
  dir: string;
  home: string;
  /** Windows' %APPDATA%. */
  appData?: string;
  /** Linux's $XDG_DATA_HOME. */
  xdgData?: string;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A path in one form for matching: forward slashes, one at a time, no slash at the end. */
const slashes = (s: string) => s.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1');

/**
 * A command or path as text to look for a folder in: quotes, backticks and cmd's ^ out, an escaped space as a
 * space, and forward slashes, so `"C:\Users\x"`, `~/Library/Application\ Support` and `'Application Support'`
 * read alike.
 */
export function pathText(text: string): string {
  return slashes(text.replace(/\\ /g, ' ').replace(/['"`^]/g, ''));
}

/**
 * The ways a command or a path names a data folder: written out (also as Git Bash's `/c/…`), or from the home
 * folder, %APPDATA% or $XDG_DATA_HOME by their names in cmd, PowerShell and POSIX shells. Matched against pathText.
 */
export function dataFolderPattern(places: DataFolderPlaces): RegExp {
  const dir = slashes(places.dir);
  const written = (abs: string) => {
    const drive = /^([a-z]):(\/.*)$/i.exec(abs);
    return drive ? [escapeRegExp(abs), `/${drive[1]}${escapeRegExp(drive[2]!)}`] : [escapeRegExp(abs)];
  };
  const forms = written(dir);
  const roots: [string | undefined, string[]][] = [
    [places.home, ['~', '$HOME', '${HOME}', '%USERPROFILE%', '$env:USERPROFILE', '${env:USERPROFILE}']],
    [places.appData, ['%APPDATA%', '$env:APPDATA', '${env:APPDATA}', '$APPDATA', '${APPDATA}']],
    [places.xdgData, ['$XDG_DATA_HOME', '${XDG_DATA_HOME}']],
  ];
  for (const [root, names] of roots) {
    if (!root) continue;
    const r = slashes(root);
    if (!dir.toLowerCase().startsWith(`${r.toLowerCase()}/`)) continue;
    const tail = escapeRegExp(dir.slice(r.length));
    forms.push(...names.map((n) => escapeRegExp(n) + tail));
  }
  // The folder itself or anything in it, not a sibling whose name only starts the same (Ledung-old).
  return new RegExp(`(?:${forms.join('|')})(?![\\w.-])`, 'i');
}

let ownDataFolderPattern: RegExp | undefined;
/** This Ledung's data folder (LEDUNG_DATA_DIR in a test Ledung), worked out once. */
function ownDataFolder(): RegExp {
  ownDataFolderPattern ??= dataFolderPattern({ dir: userDataDir(), home: os.homedir(), appData: process.env.APPDATA, xdgData: process.env.XDG_DATA_HOME });
  return ownDataFolderPattern;
}

export interface MatchOptions {
  /**
   * The tool's name doesn't say which shell runs the command: Codex calls every command Bash, and on Windows runs
   * PowerShell, whose quotes and heredocs differ. No text in it then counts as only written to a file (issue #813).
   */
  unknownShell?: boolean;
  /**
   * Ledung's data folder and the person's home, for a check in a process whose HOME is another (an ACP agent's hook,
   * issue #844): worked out there, it would be a folder that isn't Ledung's. Left out: this process's own.
   */
  dataFolder?: { dir: string; home: string };
  /** The person is away: agent-workflow's merge-cleanup command counts as sensitive too, being a merge (issue #213). */
  awayMerge?: boolean;
}

/**
 * The first sensitive rule a request matches in the given rules (global patterns plus the project's).
 * alwaysAsked: full tool names that are sensitive whatever the editable lists say (the managers'
 * project tools, decision of 2026-10-13, issue #37).
 */
export function matchSensitive(
  toolName: string,
  input: Record<string, unknown>,
  rules: Partial<SensitiveRules> = {},
  alwaysAsked: readonly string[] = [],
  options: MatchOptions = {},
): SensitiveMatch | null {
  if (alwaysAsked.includes(toolName)) return { rule: settingsAction(toolName) ? SETTINGS_RULE : ALWAYS_ASKED_RULE };
  // A session reading a running session's file of locked secrets directly asks the person, whatever the lists say
  // (issue #468, the manager's addition 2 on question #1565): the values reach commands through the environment.
  // In a command, a text that is only written to a file may mention one, as code does (issue #813).
  const inCommand = (toolName === 'Bash' || toolName === 'PowerShell') && typeof input.command === 'string'
    && (options.unknownShell ? SECRET_FILE_PATTERN.test(input.command) : namesSecretFile(input.command, toolName === 'PowerShell'));
  if (inCommand || filePaths(input).some((t) => SECRET_FILE_PATTERN.test(t))) return { rule: SECRET_FILE_RULE };
  // PowerShell quotes and escapes differently from a POSIX shell, so its commands are matched whole, line
  // by line: more asked than needed rather than a gap (#213: `Start-Process … -Verb RunAs` comes this way).
  const read = (toolName === 'Bash' || toolName === 'PowerShell') && typeof input.command === 'string'
    ? (toolName === 'Bash' ? readBash(input.command) : readPowerShell(input.command))
    : null;
  // Ledung's own data folder is the person's in every project, whatever the lists say (Martin, 2026-11-12,
  // Ledung question #2056; Project-Ledung#473).
  const own = options.dataFolder ? dataFolderPattern(options.dataFolder) : ownDataFolder();
  // The command as written too, heredoc text included: a part-quoted path (`~/Library/"Application Support"/…`) is
  // whole only there, and asking for a note that names the folder costs less than missing a read.
  const texts = [...(read ? [input.command as string, ...read.lines, ...read.paths] : []), ...filePaths(input)];
  if (texts.some((t) => own.test(pathText(t)))) return { rule: DATA_FOLDER_RULE };
  if (read) {
    for (const p of rules.commandPatterns ?? []) {
      const re = new RegExp(p, 'i');
      if (read.lines.some((l) => re.test(l))) return { rule: suggestionName(p, 'command') ?? `command matches /${p}/` };
    }
    if (options.awayMerge && mergesByCleanup(read)) return { rule: MERGE_CLEANUP_RULE };
    // The files a command names meet the path patterns too, as a file tool's path does (Project-Ledung#473):
    // a shell reads a file as well as the Read tool. A word that reads as code is not a file here (#278).
    for (const file of read.paths) {
      if (CODE_LIKE_WORD.test(file)) continue;
      for (const p of rules.pathPatterns ?? []) {
        if (new RegExp(p, 'i').test(file)) return { rule: suggestionName(p, 'path') ?? `path matches /${p}/` };
      }
    }
  }
  for (const file of filePaths(input)) {
    for (const p of rules.pathPatterns ?? []) {
      if (new RegExp(p, 'i').test(file)) return { rule: suggestionName(p, 'path') ?? `path matches /${p}/` };
    }
  }
  if (toolName.startsWith('mcp__')) {
    for (const t of rules.mcpTools ?? []) if (t.endsWith('__') ? toolName.startsWith(t) : toolName === t) return { rule: `MCP tool ${t}` };
  }
  return null;
}

/**
 * How a permission prompt goes (step 4): a sensitive call to the user; otherwise a grant may allow it,
 * or it is asked. Sensitive is checked first, so no grant ever lifts it.
 */
export function routePermission<G>(
  toolName: string,
  input: Record<string, unknown>,
  rules: Partial<SensitiveRules>,
  alwaysAsked: readonly string[],
  grantFor: () => G | null | undefined,
  options: MatchOptions = {},
): { sensitive: SensitiveMatch } | { grant: G } | { ask: true } {
  const sensitive = matchSensitive(toolName, input, rules, alwaysAsked, options);
  if (sensitive) return { sensitive };
  const grant = grantFor();
  return grant ? { grant } : { ask: true };
}

/**
 * What the PreToolUse hook answers for a tool call: "ask" for a sensitive one, so Claude Code hands it to
 * Ledung's permission flow in every mode, whatever rules or classifier would have allowed it
 * (sensitive-always). A check that fails asks too: a gap must not be silent.
 */
export function sensitiveHookOutput(
  toolName: string,
  input: Record<string, unknown>,
  rules: Partial<SensitiveRules>,
  alwaysAsked: readonly string[] = [],
  options: MatchOptions = {},
): Record<string, unknown> {
  let reason: string;
  try {
    const match = matchSensitive(toolName, input, rules, alwaysAsked, options);
    if (!match) return {};
    reason = `Sensitive: ${match.rule}`;
  } catch (e) {
    reason = `Ledung could not check this request (${(e as Error).message}), so it asks.`;
  }
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason } };
}

// --- What a command runs (decided 2026-10-13) ---------------------------------------------------------
// The patterns used to be matched against the whole command text, so a review or issue body written with
// `cat > f <<'EOF'`, an `echo "…"` or a `--body '…'` that only mentioned `git push … main`, `gh pr merge`
// or `tools/ship.py` stopped the session for the user: 28 of 40 prompts on 2026-10-13. Now they are
// matched against what runs: heredoc bodies, quoted text and comments are left out, except where they
// are run themselves (a shell reading a heredoc, `bash -c "…"`, `ssh host "…"`, `eval`, `$(…)`).
// Each line is matched on its own. A command that can't be read is matched whole, as before.

/** Shells: a heredoc they read is commands, and so is a quoted argument after RUN_OPTION. */
const SHELL = /^(?:.*[\\/])?(?:bash|sh|zsh|dash|ksh|fish|pwsh|powershell|cmd|ssh)(?:\.exe)?$/i;
/** Interpreters: what they read is code, which runs a command only through a call that starts a program. */
const SCRIPT = /^(?:.*[\\/])?(?:python[\d.]*|py|node|bun|deno|perl|ruby)(?:\.exe)?$/i;
/**
 * Calls by which a script starts a program (or runs code it builds). A script without any of them, as most
 * note and file edits are, names commands only in its strings and can't run one, so its text is only text
 * (2026-10-13 22:47: a python edit of lead notes that mentioned gh pr merge was asked). With one, the whole
 * script is matched.
 */
const STARTS_PROGRAMS = /\b(?:subprocess|os\.(?:system|popen|exec\w*|spawn\w*|posix_spawn\w*)|pty\.spawn|Popen|child_process|exec(?:File)?Sync|spawn(?:Sync)?\s*\(|exec(?:File)?\s*\(|Bun\.(?:spawn|\$)|Deno\.(?:run|Command)|system\s*\(|IPC::|open3|shell_exec|ctypes|__import__|importlib|eval\s*\()|\bqx\s*[({/]|%x[({]/;
/** Options after which a quoted argument is run, not read: `bash -c`, `pwsh -Command`, `cmd /c`, `python -c`, `node -e`. */
const RUN_OPTION = /^(?:-[a-z]*c|-command|--command|\/c|-e|--eval)$/i;
/** Programs whose quoted arguments are commands: `ssh host "…"`, `eval "…"`, `watch "…"`, `xargs sh -c '…'`. */
const RUNS_ARGUMENTS = /^(?:.*[\\/])?(?:ssh|eval|watch|xargs)(?:\.exe)?$/i;

/**
 * The lines of a command that run, with text that is only read (heredoc bodies, quoted prose, comments)
 * blanked out and a quoted single word without its quotes. On anything it can't follow (an unclosed quote or
 * heredoc) it gives back the whole command.
 */
export function runnableLines(command: string): string[] {
  try {
    return blankUnrun(command).text.replace(/\\\r?\n/g, ' ').split(/\r?\n/);
  } catch {
    return command.split(/\r?\n/);
  }
}

/** What a command is matched by: the lines it runs, and the words in it that may name a file. */
interface ReadCommand { lines: string[]; paths: string[] }

/**
 * A Bash command as the patterns see it (Project-Ledung#473): its runnable lines, each also with its backslash
 * escapes taken out as the shell takes them out, and the words that may name a file.
 */
function readBash(command: string): ReadCommand {
  let text = command;
  let quotedPaths: string[] = [];
  try {
    ({ text, quotedPaths } = blankUnrun(command));
  } catch {
    // Matched whole, as runnableLines does.
  }
  const lines = text.replace(/\\\r?\n/g, ' ').split(/\r?\n/).flatMap((l) => (/\\./.test(l) ? [l, l.replace(/\\(.)/g, '$1')] : [l]));
  return { lines, paths: [...commandWords(lines), ...quotedPaths] };
}

/**
 * A PowerShell command: matched whole, line by line (#213), each line also without its quotes and backtick
 * escapes, as PowerShell runs it (Project-Ledung#473). Its quoted strings with a slash in them may name a file.
 */
function readPowerShell(command: string): ReadCommand {
  const raw = command.split(/\r?\n/);
  const lines = raw.flatMap((l) => (/['"`]/.test(l) ? [l, l.replace(/['"`]/g, '')] : [l]));
  const quoted = [...command.matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)].map((m) => m[1] ?? m[2] ?? '').filter((q) => /[\\/]/.test(q));
  return { lines, paths: [...commandWords(lines), ...quoted] };
}

/**
 * The words of command lines that may name a file: split where a shell splits words, quotes taken off, plus the
 * part after `--option=`, `-Option:` and curl's `@`. Every word is a candidate, options and the program too:
 * asked more than needed rather than a file read unasked.
 */
function commandWords(lines: string[]): string[] {
  const words = lines.flatMap((l) => l.split(/[\s;&|()<>`,]+/)).map((w) => w.replace(/^['"]+|['"]+$/g, '')).filter(Boolean);
  return words.flatMap((w) => {
    const forms = [w];
    if (w.includes('=')) forms.push(w.slice(w.indexOf('=') + 1));
    if (/^-[\w-]+:./.test(w)) forms.push(w.slice(w.indexOf(':') + 1));
    if (w.startsWith('@')) forms.push(w.slice(1));
    return forms;
  });
}

/**
 * A quoted word with nothing in it a shell would split on or run: matched without its quotes, as the shell runs
 * it, so `"git" push` is a git push (Project-Ledung#473). Quoted text with spaces or shell characters in it is
 * prose or a message, and stays blanked.
 */
const PLAIN_WORD = /^[^\s;&|()<>`]*$/;

function blankUnrun(src: string): { text: string; quotedPaths: string[] } {
  let out = '';
  // Blanked quoted text with a slash in it: it may still be a file the command reads (a path with spaces).
  const quotedPaths: string[] = [];
  let i = 0;
  // Words of the current simple command so far, to tell whether a quote or heredoc is run.
  let words: string[] = [];
  let word = '';
  const pendingHeredocs: { tag: string; strip: boolean; runs: 'shell' | 'script' | false }[] = [];
  const endWord = () => { if (word) { words.push(word); word = ''; } };
  // The program of the current simple command, past `VAR=value` assignments and `sudo`/`env`/`time`/`nohup`.
  const program = () => words.find((x) => !/^\w+=/.test(x) && !/^(?:sudo|env|time|nohup|exec|command)$/i.test(x)) ?? '';
  // A heredoc is run when a shell or interpreter reads it (`bash <<EOF`, `python - <<EOF`, `ssh host <<EOF`).
  const heredocRuns = (): 'shell' | 'script' | false => (SHELL.test(program()) ? 'shell' : SCRIPT.test(program()) ? 'script' : false);
  // A quoted argument is run after `-c`/`-e`/`-Command` of a shell, or of an interpreter when its code starts a
  // program; anywhere for ssh/eval/watch/xargs.
  const quoteRuns = (body: string) => RUNS_ARGUMENTS.test(program())
    || (RUN_OPTION.test(words[words.length - 1] ?? '') && (SHELL.test(program()) || (SCRIPT.test(program()) && STARTS_PROGRAMS.test(body))));
  while (i < src.length) {
    const c = src[i]!;
    if (c === '\n') {
      endWord();
      out += c;
      i++;
      // Heredoc bodies start on the next line.
      for (const h of pendingHeredocs.splice(0)) {
        // The body up to its closing tag; a script's body is commands only if it starts a program.
        const body: string[] = [];
        let closing: string | null = null;
        while (closing === null) {
          if (i >= src.length) throw new Error('unclosed heredoc');
          const nl = src.indexOf('\n', i);
          const line = src.slice(i, nl < 0 ? src.length : nl);
          i = nl < 0 ? src.length : nl + 1;
          if ((h.strip ? line.replace(/^\t+/, '') : line).replace(/\r$/, '') === h.tag) closing = line;
          else body.push(line);
          if (nl < 0 && closing === null) throw new Error('unclosed heredoc');
        }
        const runs = h.runs === 'shell' || (h.runs === 'script' && STARTS_PROGRAMS.test(body.join('\n')));
        for (const line of body) out += (runs ? line : ' '.repeat(line.length)) + '\n';
        out += closing + (src[i - 1] === '\n' ? '\n' : '');
      }
      words = [];
      continue;
    }
    if (c === '\\' && i + 1 < src.length) { out += src.slice(i, i + 2); word += src[i + 1]; i += 2; continue; }
    if (c === '#' && !word && (i === 0 || /\s/.test(src[i - 1]!))) {
      // A comment, to the end of the line.
      while (i < src.length && src[i] !== '\n') { out += ' '; i++; }
      continue;
    }
    if (c === '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
      endWord();
      const m = /^<<(-)?\s*(['"]?)([A-Za-z_][\w.-]*)\2/.exec(src.slice(i));
      if (m) {
        pendingHeredocs.push({ tag: m[3]!, strip: !!m[1], runs: heredocRuns() });
        out += m[0];
        i += m[0].length;
        continue;
      }
    }
    if (c === "'" || c === '"') {
      const end = c === "'" ? src.indexOf("'", i + 1) : closingDouble(src, i + 1);
      if (end < 0) throw new Error('unclosed quote');
      const body = src.slice(i + 1, end);
      // The word as the shell has it, so a quoted program (`"bash" -c '…'`) is still recognised.
      const value = c === '"' ? body.replace(/\\([\\"$`])/g, '$1') : body;
      if (quoteRuns(body)) out += c + body + c;
      else if (PLAIN_WORD.test(value)) out += value;
      else {
        // Blanked to an empty pair, so an option's quoted value (`git -C "my dir" push`) still reads as one word.
        const kept = c === '"' ? keepSubstitutions(body) : '';
        out += c + (kept.trim() ? kept : '') + c;
        if (/[\\/]/.test(value)) quotedPaths.push(value);
      }
      word += value;
      i = end + 1;
      continue;
    }
    if (/\s/.test(c)) { endWord(); out += c; i++; continue; }
    if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')') { endWord(); words = []; out += c; i++; continue; }
    out += c;
    word += c;
    i++;
  }
  if (pendingHeredocs.length) throw new Error('unclosed heredoc');
  return { text: out, quotedPaths };
}

/** The index of the `"` that closes a double-quoted string starting at `from`, -1 if none. */
function closingDouble(src: string, from: number): number {
  for (let i = from; i < src.length; i++) {
    if (src[i] === '\\') { i++; continue; }
    if (src[i] === '"') return i;
  }
  return -1;
}

/** Inside double quotes only `$(…)` and backticks run: keep those, blank the rest. */
function keepSubstitutions(body: string): string {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '$' && body[i + 1] === '(') {
      let depth = 0;
      let j = i;
      for (; j < body.length; j++) {
        if (body[j] === '(') depth++;
        else if (body[j] === ')' && --depth === 0) break;
      }
      out += body.slice(i, j + 1);
      i = j;
    } else if (body[i] === '`') {
      const j = body.indexOf('`', i + 1);
      const end = j < 0 ? body.length - 1 : j;
      out += body.slice(i, end + 1);
      i = end;
    } else {
      out += body[i] === '\n' ? '\n' : ' ';
    }
  }
  return out;
}

// --- agent-workflow's merge-cleanup (issue #213) -------------------------------------------------------
// `python <agent-workflow>/tools/lead/merge-cleanup <pr> -R <owner/name>` runs `gh pr merge` inside itself, which no
// pattern sees. While the person is away it is a merge like any other; while they are here it runs as it did (Martin,
// 2026-12-29, Ledung question #3549: "a — Log it and check it, but don't ask"), so it is on no list.

/** The rule named for a merge-cleanup command while the person is away. */
export const MERGE_CLEANUP_RULE = 'a merge, by merge-cleanup, in away mode';

/** One shell word, with its quotes and escapes. */
const SHELL_WORD = String.raw`((?:\\.|'[^']*'|"[^"]*"|\$\((?:[^()]|\([^()]*\))*\)|[^\s;&|()<>"'\\\x60])+)`;
/**
 * What may be the script being run: Python's first argument (its options before it, but not `-m x` or `-c x`, which run
 * something else), or a command's own first word, past what starts one. Two patterns, as one would take `python` itself
 * for the first word and miss its argument.
 */
const CLEANUP_RUNS = [
  String.raw`(?:^|[\s;&|()\x60"'=\\/])(?:python[\d.]*|py)(?:\.exe)?["']?(?:\s+(?:-[WX]\s+\S+|-(?![WX]\s)\S+))*\s+`,
  String.raw`(?:^|[;&|(\x60]|\s-\w*c\s+["'])\s*(?:(?:\w+=\S*|-\S+|\d+[smhd]?|env|exec|nohup|time|timeout|nice|command|sudo|xargs|if|then|elif|else|while|until|do|!|\{)\s+)*`,
].map((start) => new RegExp(start + SHELL_WORD, 'gi'));
const CLEANUP_FILE = /(?:^|[\\/])tools[\\/]+lead[\\/]+merge-cleanup$/i;

/**
 * Whether the arguments after the script say --dry-run or --help, which merge nothing. Only a plain word of this very
 * command counts: not one in a comment, after an operator or redirect, or where a quote or backslash could make it part
 * of another word.
 */
const mergesNothing = (after: string) => {
  const args = after.replace(/''|""/g, '').split(/[;&|<>()`#]/)[0]!;
  return !/['"\\]/.test(args) && /\s(?:--dry-run|--help|-h)(?=\s|$)/.test(args);
};

function mergesByCleanup(read: ReadCommand): boolean {
  // A quoted path that is no PLAIN_WORD (a space, `$(…)`, `&`) is blanked in a Bash line: it is among the quoted ones.
  const blanked = read.paths.some((p) => !PLAIN_WORD.test(p) && CLEANUP_FILE.test(p));
  const names = (word: string) => CLEANUP_FILE.test(word.replace(/['"]/g, '')) || (blanked && /^(?:"[^"]*"|'')$/.test(word));
  return read.lines.some((l) => CLEANUP_RUNS.flatMap((re) => [...l.matchAll(re)]).some((m) => names(m[1]!) && !mergesNothing(l.slice(m.index + m[0].length))));
}

/** The file is agent-workflow's merge-cleanup, wherever its clone is. */
export const isMergeCleanup = (file: string): boolean => CLEANUP_FILE.test(file);

/** Whether a Bash command runs merge-cleanup, other than as a dry run or for its help, anywhere in what it runs. */
export const runsMergeCleanup = (command: string): boolean => mergesByCleanup(readBash(command));

// --- A merge Martin already said yes to (decided 2026-10-13) ------------------------------------------
// agent-manager's gate let a merge through when the owner had said "merge #N" in the lead pane; Ledung
// asked twice, once as the manager's question and again as the merge's prompt (6 of 40 on 2026-10-13).

/** An answer that says yes to a merge: it says merge, and nothing that holds it back. */
const SAYS_MERGE = /\bmerge/i;

/**
 * The question whose answer from the user lets this command merge, if any: the command merges exactly one
 * PR (`gh pr merge N`) and runs nothing else that is sensitive, and the user answered one of the manager's
 * questions about #N with a yes to merging it. Null when anything is unclear: then it is asked as before.
 * Never given a review or other sign-off: acceptedMergeReview (merge-review.ts) reads those (issue #192).
 */
export function mergeAnswered(
  command: string,
  rules: Partial<SensitiveRules>,
  questions: { id: number; question: string; answer: string | null; answeredBy: string | null; typed?: boolean }[],
  options: MatchOptions = {},
): { pr: number; questionId: number } | null {
  const pr = onlyMerge(command, rules, options);
  if (pr === null) return null;
  const names = new RegExp(`(?:#|PR\\s+|pull/)${pr}\\b`, 'i');
  // Typed text (no question around it) counts only where "merge" and the PR stand together, in one line:
  // "merge #45", "#45: merge it", "Q54, merge" does not name a PR and so doesn't count.
  const together = new RegExp(`\\bmerge\\b[^.\\n]{0,40}(?:#|PR\\s+)${pr}\\b|(?:#|PR\\s+)${pr}\\b[^.\\n]{0,40}\\bmerge`, 'i');
  const q = questions.find((x) => x.answeredBy === 'user' && x.answer !== null
    && (x.typed ? x.answer.split('\n').some((line) => together.test(line) && !HOLDS_BACK.test(line))
      : names.test(x.question) && SAYS_MERGE.test(x.answer) && !HOLDS_BACK.test(x.answer.replace(/\(recommended\)/i, ''))));
  return q ? { pr, questionId: q.id } : null;
}

/** The PR a command merges when it merges exactly one (`gh pr merge N`) and runs nothing else that is sensitive; else null. */
export function onlyMerge(command: string, rules: Partial<SensitiveRules>, options: MatchOptions = {}): number | null {
  const { segments, merges } = mergeSegments(command);
  const hits = merges.filter((m): m is RegExpExecArray => !!m);
  if (hits.length !== 1) return null;
  // Everything else in the command must be harmless on its own (a second merge, a push, a ship: asked).
  for (const [k, s] of segments.entries()) {
    if (!merges[k] && (matchSensitive('Bash', { command: s }, rules, [], options) || /\bgh\s+(?:pr\s+merge|api\b.*\/merge)\b/i.test(s))) return null;
  }
  return Number(hits[0]![1]);
}

/** A command's simple commands as they run, and for each the plain `gh pr merge N` it is, if any. */
function mergeSegments(command: string): { segments: string[]; merges: (RegExpExecArray | null)[] } {
  const segments = runnableLines(command).flatMap((l) => l.split(/&&|\|\||;|\|/)).map((s) => s.trim()).filter(Boolean);
  const merges = segments.map((s) => /^gh\s+pr\s+merge\s+(\d+)(?:\s+(?:-R|--repo)\s+\S+|\s+--(?:merge|squash|rebase|delete-branch)|\s+-[msrd])*$/i.exec(s));
  return { segments, merges };
}

/** A GitHub repository: its host and owner/name, as the project's git remote gives them. */
export interface OwnRepo { host: string; owner: string; name: string }

/**
 * Where a merge the person said yes to may run (Project-Ledung#475): their "merge #N" names a PR of the manager's own
 * project, so the merge must be one in that project's repository. A merge that names it with -R (owner/name, or
 * host/owner/name) runs as sent; one that names another repository, or names one twice, is asked as before. One that
 * names none runs only when it is the whole command and the shell stands in the project folder, and then pinned to
 * the project's repository with -R, so neither the shell's folder nor the environment decides which PR it is.
 * `own`: the project's repository from its git remote; null when unknown, and then nothing is let through.
 * Returns the command to run, or null: asked as before.
 */
export function pinMergeRepo(command: string, own: OwnRepo | null, shellInProject: boolean): string | null {
  if (!own) return null;
  const { segments, merges } = mergeSegments(command);
  const at = merges.findIndex((m) => !!m);
  if (at < 0) return null;
  const words = segments[at]!.split(/\s+/);
  // Case matters to gh: -r is --rebase, not the repository (self-check of Project-Ledung#475).
  const named = words.flatMap((w, k) => (/^(?:-R|--repo)$/.test(w) ? [words[k + 1] ?? ''] : []));
  if (named.length > 1) return null;
  if (named.length === 1) {
    const parts = named[0]!.toLowerCase().split('/');
    // Without a host, -R means github.com (gh's default); a project elsewhere must name its host.
    const [host, owner, name] = parts.length === 2 ? ['github.com', ...parts] : parts;
    const same = parts.length >= 2 && parts.length <= 3
      && host === own.host.toLowerCase() && owner === own.owner.toLowerCase() && name === own.name.toLowerCase();
    return same ? command : null;
  }
  if (segments.length !== 1 || !shellInProject) return null;
  return `${segments[0]} -R ${own.host}/${own.owner}/${own.name}`;
}

/** Checks that the project's patterns are valid regular expressions; throws a readable error if not. */
export function validateSensitive(project: Partial<SensitiveRules>): void {
  for (const p of [...(project.commandPatterns ?? []), ...(project.pathPatterns ?? [])]) {
    try {
      new RegExp(p, 'i');
    } catch (e) {
      throw new Error(`The sensitive pattern /${p}/ is not a valid regular expression: ${(e as Error).message}`);
    }
  }
}
