// Whether a command names a running session's file of locked secrets (issue #468), told apart from code that only has a
// member of that name, `villager.secrets` (issue #813; the person's a on question #3915: "Narrow the check").
//
// Three steps, from strict to lenient:
// 1. Ledung's own names, and `.secrets` after a glob, a variable or anything else that isn't a plain word, are held
//    wherever they stand, text that is only written included.
// 2. A plain `word.secrets` is held where a command could take it as a file: a shell word that ends there, a string
//    in a script, text a shell runs.
// 3. It is let through where it is only text: a heredoc written to a file, what echo prints, a commit message, a
//    search pattern, or code in which the word goes on (`x.secrets;` in a quoted sed script).
// A command that can't be followed is held for any mention, as every command was before #813.
import { SECRET_NAME_PATTERN } from '../shared/secrets.ts';
import { RUN_OPTION, RUNS_ARGUMENTS, SCRIPT, SHELL, STARTS_PROGRAMS } from './programs.ts';

const R = String.raw;
const MENTION = /\.secrets\b/gi;
/** What stands before a mention that is a plain word: `villager`, `a.b`, and a pattern's `villager\`; not `$ID`, `*x`, `%s`. */
const PLAIN_BEFORE = /(?:^|[^\p{L}\p{N}_.$*?%-])[\p{L}\p{N}_.-]*[\p{L}\p{N}_]\\{0,2}$/u;
/** Or a call's result, `Find(Id(3))`; not `$(id)`. */
const CALL_BEFORE = /[\p{L}\p{N}_]\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)$/u;
/**
 * Or code that a shell could also take for a name: `villager?` and `Find()!`, and a member on a line of its own.
 * Not after a slash or in Ledung's own names, where the `?` is a glob. Let through only in text that is just written or searched for.
 */
const CODE_BEFORE = /(?:(?:^|[^\p{L}\p{N}_.$*?%~\\/-])(?!ledung)[\p{L}_][\p{L}\p{N}_.]*|[\p{L}\p{N}_]\((?:[^()]|\([^()]*\))*\))[?!]$|[^\\\s]\s*\n[ \t]+$/iu;
const CODE_NAME = /(?:[?!]|\n[ \t]+)\.secrets\b/i;
/**
 * A path written out, held in text too: from the root, a drive, `~`, `.` or a variable. Not `//villager.secrets`,
 * `total/villager.secrets` or `/villager.secrets/`, which code has.
 */
const WRITTEN_PATH = new RegExp(
  R`(?<![\p{L}\p{N}_)\]\\/.])(?:/(?!/)|(?:~[\w-]*|\.{1,2}|\$\{?[\w:.]+\}?|\$\([^()]*\)|%\w+%|file:/{2}|\\\\[\w.$-]+)[\\/]{1,2}|[a-z]:[\\/]{1,2}(?:[^\n'"` + '`' + R`\\/]+[\\/]{1,2})*)` +
  R`(?:[^\s'"\\/;|&<>(),=]+[\\/]{1,2})*[\p{L}\p{N}_.-]*[\p{L}\p{N}_]\.secrets\b(?!\.[\p{L}_]|/)`, 'iu');

/** The end of a file name: the end of the word, or a `host:path` or `-v file:/path` colon. */
const NAME_ENDS = /\.secrets\s*(?:$|:[\\/])/i;
/** A string in code that ends in the name: `open('foo.secrets')`. */
const STRING_ENDS = /\.secrets\\*['"`]/i;
/** The name as a word in text a shell may run. */
const WORD_ENDS = /\.secrets(?=$|[\s;|&<>()'"`*?[{},\\%]|:[\\/])/i;
/** The name in what echo or printf hands to another program: also before a written `\n` or `%b`. */
const PRINTED_ENDS = /\.secrets(?=$|[\s\\%]|:[\\/])/i;
/** The name at the end of a line of a sed script, as `r` and `w` take a file. */
const SED_FILE = /\.secrets[ \t]*$/im;
/** The text sed's a, i and c put in, to the end of the line (or of the lines a backslash joins). */
const SED_ADDRESS = R`(?:\d+|\$|/(?:[^/\\\n]|\\.)+/I?)`;
const SED_ADDS = new RegExp(R`^[ \t]*(?:${SED_ADDRESS}(?:,[ \t]*(?:${SED_ADDRESS}|[+~]\d+))?[ \t]*)?[aic](?=[\\\s])(?:[^\\\n]|\\[\s\S])*`, 'gm');

/** Programs that only print, write or search the text they are given or read, and never take it as a file's name. */
const TEXT_PROGRAM = /^(?:.*[\\/])?(?:echo|printf|cat|tee|sed|e?grep|fgrep|rg|head|tail|tr|cut|git|gh|write-output|write-host|set-content|add-content|new-item|out-file|out-null|sc|ac|ni)(?:\.exe)?$/i;
/** Those whose own arguments are text too. */
const PRINTS = /^(?:echo|printf|write-output|write-host)$/i;
const SEARCHES = /^(?:e?grep|fgrep|rg)$/i;
/** Search options that need no other word, so the first word that is no option is the pattern. */
const SEARCH_FLAG = /^(?:-[nrRilwEFPohHcqsvI]+|-[nrRilwEFPohHcqsvI]*[ABCm]?\d+|--(?:include|exclude|exclude-dir|glob|type|color|context|max-count)=.*|--)$/;
/** rg's file type and glob, joined to the option: `-tcs`. */
const RG_JOINED = /^-[nilwFPocqsvIH]*[tTg].+$/;
/** Search options whose value is the next word. */
const SEARCH_VALUE = /^-[nrRilwEFPohHcqsvI]*[ABCm]$/;
const RG_VALUE = /^-[nilwFPocqsvIH]*[tTg]$/;
/** The next word is a pattern, whatever else there is. */
const SEARCH_PATTERN = /^(?:-[nrRilwEFPohHcqsvI]*e|--regexp)$/;
/** `git log -S text`, which looks for it in the changes. */
const GIT_SEARCHES = /^(?:log|show|diff|rev-list)$/;
/** sed's options that take no value. */
const SED_FLAG = /^(?:-[nrEsuz]+|-i.*|--in-place(?:=.*)?|--quiet|--regexp-extended)$/;
/** Where a git or gh option is a message; `git show -m file` isn't one. */
const GIT_MESSAGE = /^(?:commit|tag|merge|notes|stash)$/;
const MESSAGE_OPTION = { git: /^(?:-[a-z]*m|--message)$/, gh: /^(?:--body|-b|--title|-t|--notes)$/ };
/** Words before the program itself. */
const BEFORE_PROGRAM = /^(?:\w+=.*|sudo|env|time|nohup|exec|command|then|do|else|if|while|until|!|\{)$/i;
const POWERSHELL_RUNS = /^(?:iex|invoke-expression|invoke-command|icm|start-process)$/i;
/** What PowerShell writes a text to a file with, as a command and as a call. */
const WRITES = /^(?:set-content|add-content|new-item|out-file|out-null|write-host|sc|ac|ni)$/i;
const WRITE_CALL = /^\[(?:system\.)?io\.file\]::(?:write|append)all(?:text|lines)$/i;
const MAKES_LINK = /^(?:symboliclink|hardlink|junction)$/i;

interface Word {
  /** As the shell has it: quotes and escapes taken off. */
  text: string;
  quoted: boolean;
  /** It names the file whatever follows in the word: a bare glob or brace after the name. */
  names: boolean;
  /** The target of a redirect. */
  redirect: boolean;
  /** A PowerShell here-string: text as a heredoc is. */
  block: boolean;
  /** Commands run inside it: `$(…)`, backticks, `<(…)`. */
  nested: Command[][];
}
interface Heredoc { body: string; nested: Command[][] }
interface Command { words: Word[]; heredocs: Heredoc[]; /** Commands joined by `|` have the same number. */ pipe: number; /** PowerShell: what the brackets it is in belong to, `[IO.File]::WriteAllText`. */ call?: string }

/** Whether a Bash or PowerShell command names a file of locked secrets. */
export function namesSecretFile(command: string, powershell: boolean): boolean {
  if (SECRET_NAME_PATTERN.test(command)) return true;
  let mentioned = false;
  for (const m of command.matchAll(MENTION)) {
    mentioned = true;
    const before = command.slice(Math.max(0, m.index - 200), m.index);
    if (!PLAIN_BEFORE.test(before) && !CALL_BEFORE.test(before) && !CODE_BEFORE.test(before)) return true;
  }
  if (!mentioned) return false;
  try {
    const commands = new Reader(command, powershell).commands(null);
    return anyNames(commands, true, withNested(commands));
  } catch {
    return true;
  }
}

/** `textual`: what these commands print is only text; false inside a `$(…)` whose result may be a file's name. */
function anyNames(commands: Command[], textual: boolean, all: Command[]): boolean {
  return commands.some((c) => {
    const pipeline = commands.filter((x) => x.pipe === c.pipe);
    const piped = pipeline.flatMap((x) => x.words.map((w) => w.text));
    // Text goes nowhere but to programs that print, write or search it.
    const toText = textual && !piped.some((t) => MAKES_LINK.test(t)) && pipeline.every((x) =>
      isWriteCall(x) || ((TEXT_PROGRAM.test(programOf(x)) || isBlock(x)) && (x.call === undefined || WRITES.test(x.call))));
    const runs = piped.some((t) => SHELL.test(t) || RUNS_ARGUMENTS.test(t) || POWERSHELL_RUNS.test(t));
    const script = piped.some((t) => SCRIPT.test(t));
    const textNames = (text: string): boolean => {
      if (toText) return WRITTEN_PATH.test(text);
      if (CODE_NAME.test(text)) return true;
      if (script && !runs && !STARTS_PROGRAMS.test(text)) return STRING_ENDS.test(text);
      return WORD_ENDS.test(text);
    };
    if (c.heredocs.some((h) => textNames(h.body) || h.nested.some((n) => anyNames(n, false, all)))) return true;
    return c.words.some((w, i) => {
      if (w.block) return (textual && pipeline.length === 1 && isOnlyWritten(c, i, all) ? WRITTEN_PATH.test(w.text) : textNames(w.text)) || w.nested.some((n) => anyNames(n, false, all));
      const text = !w.redirect && isText(c, i, toText);
      if (w.nested.some((n) => anyNames(n, text, all))) return true;
      if (text) return WRITTEN_PATH.test(w.text) || (!w.quoted && CODE_NAME.test(w.text));
      if (w.names) return true;
      if (toText && w.quoted && isSedScript(c, i)) {
        const rest = w.text.replace(SED_ADDS, '');
        return SED_FILE.test(rest) || STRING_ENDS.test(rest) || (w.text.match(SED_ADDS) ?? []).some((t) => WRITTEN_PATH.test(t));
      }
      if (CODE_NAME.test(w.text) || (PRINTS.test(programOf(c)) && PRINTED_ENDS.test(w.text))) return true;
      if (w.quoted && STRING_ENDS.test(w.text)) return true;
      const option = RUN_OPTION.test(c.words[i - 1]?.text ?? '');
      // `python -c "…"`: only its strings can name a file, unless it starts a program.
      if (w.quoted && option && script && !runs) return textNames(w.text);
      if (w.quoted && (runs || (option && /c/i.test(c.words[i - 1]!.text)))) return WORD_ENDS.test(w.text);
      return NAME_ENDS.test(w.text);
    });
  });
}

function programIndex(c: Command): number {
  return c.words.findIndex((w) => !w.redirect && !BEFORE_PROGRAM.test(w.text));
}
function programOf(c: Command): string {
  return c.words[programIndex(c)]?.text ?? '';
}
/** It starts with a here-string itself, not with `$code=@'…'@`. */
const isBlock = (c: Command) => !!c.words[0]?.block && /^\r?\n/.test(c.words[0].text);
const isWriteCall = (c: Command) => WRITE_CALL.test(c.call ?? '');

function withNested(commands: Command[]): Command[] {
  return commands.flatMap((c) => [c, ...[...c.words, ...c.heredocs].flatMap((x) => x.nested.flatMap(withNested))]);
}

/** Whether a here-string is put in a variable (`$code = @'…'@`) that the command only writes to files. */
function isOnlyWritten(c: Command, i: number, all: Command[]): boolean {
  if (c.call !== undefined) return false;
  const name = /^\$(\w+)(?:\+?=)?$/.exec(i === 0 ? /^[^\n]*?=/.exec(c.words[0]!.text)?.[0] ?? '' : i === 2 && /^\+?=$/.test(c.words[1]!.text) ? c.words[0]!.text : '')?.[1];
  if (!name) return false;
  const uses = new RegExp(`[$@{:]${name}(?!\\w)`, 'i');
  return all.every((x) => {
    const used = x.words.some((w, at) => uses.test(w.text) && !(x === c && at === i) && !(at === 0 && /^\+?=$/.test(x.words[1]?.text ?? '')));
    return !used || all.filter((p) => p.pipe === x.pipe).every((p, _, pipeline) => isWriteCall(p) || (p.call === undefined && !p.words.some((w) => MAKES_LINK.test(w.text)) &&
      (WRITES.test(programOf(p)) || (pipeline.length > 1 && p.words.length === 1 && p.words[0]!.text.toLowerCase() === `$${name}`.toLowerCase()))));
  });
}

/** sed's script: the word after `-e`, or the first one that is no option. */
function isSedScript(c: Command, i: number): boolean {
  const at = programIndex(c);
  if (i <= at || !/^(?:.*[\\/])?sed$/.test(programOf(c))) return false;
  if (/^(?:-[nrEsuz]*e|--expression)$/.test(c.words[i - 1]!.text)) return true;
  return c.words.slice(at + 1, i).every((w) => w.redirect || !w.text || SED_FLAG.test(w.text));
}

/** Whether a search's word is its pattern. Only when every option is known: with `-f list` the first word is a file. */
function isPattern(words: Word[], word: Word, rg: boolean): boolean {
  let pattern: Word | null = null;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (SEARCH_PATTERN.test(w.text)) return words.some((x, at) => x === word && at > 0 && SEARCH_PATTERN.test(words[at - 1]!.text));
    if (!w.text.startsWith('-')) pattern ??= w;
    else if (SEARCH_VALUE.test(w.text) || (rg && RG_VALUE.test(w.text))) i++;
    else if (!SEARCH_FLAG.test(w.text) && !(rg && RG_JOINED.test(w.text))) return false;
  }
  return pattern === word;
}

/** Whether a command's word is only text to it: what it prints, a commit message, a search pattern. */
function isText(c: Command, i: number, toText: boolean): boolean {
  const previous = c.words[i - 1]?.text ?? '';
  // PowerShell's operators, and Select-String's option.
  if (/^-(?:i|c)?(?:replace|match|notmatch|split)$|^-pattern$/i.test(previous)) return true;
  if (!toText) return false;
  const at = programIndex(c);
  if (i <= at) return false;
  const program = programOf(c).toLowerCase();
  if (PRINTS.test(program)) return true;
  if (program === 'gh' && MESSAGE_OPTION.gh.test(previous)) return true;
  if (program === 'git' && MESSAGE_OPTION.git.test(previous) && c.words.some((w) => GIT_MESSAGE.test(w.text))) return true;
  if (/^(?:set|add)-content$/.test(program) && /^-value$/i.test(previous)) return true;
  if (program === 'git' && GIT_SEARCHES.test(c.words[at + 1]?.text ?? '') && (/^(?:-[SG]|--grep)$/.test(previous) || /^(?:-[SG]|--grep=)./.test(c.words[i]!.text))) return true;
  const first = program === 'git' && c.words[at + 1]?.text === 'grep' ? at + 2 : at + 1;
  if (first === at + 2 || SEARCHES.test(program)) {
    return isPattern(c.words.slice(first).filter((w) => !w.redirect), c.words[i]!, /^rg/.test(program));
  }
  return false;
}

/** Reads a command into its simple commands and their words. Throws on what it can't follow. */
class Reader {
  private i = 0;
  private pipes = 0;
  private readonly src: string;
  private readonly ps: boolean;

  constructor(src: string, ps: boolean) {
    this.src = src;
    this.ps = ps;
  }

  /** Up to `close` (the `)` of a substitution), or to the end. */
  commands(close: ')' | null): Command[] {
    const { src, ps } = this;
    const escape = ps ? '`' : '\\';
    const done: Command[] = [];
    let current: Command = { words: [], heredocs: [], pipe: ++this.pipes };
    let word: Word | null = null;
    let redirect = false;
    // One entry per open bracket: what it belongs to (PowerShell only).
    const calls: (string | undefined)[] = [];
    let waiting: { tag: string; strip: boolean; quoted: boolean; into: Command }[] = [];
    const open = (): Word => {
      word ??= { text: '', quoted: false, names: false, redirect, block: false, nested: [] };
      redirect = false;
      return word;
    };
    const caller = (): string | undefined => (ps ? (word && word.text !== '@' ? word.text : programOf(current)) || calls.at(-1) : undefined);
    const endWord = () => { if (word) current.words.push(word); word = null; };
    const endCommand = (joined = false) => {
      endWord();
      if (current.words.length || current.heredocs.length || waiting.some((h) => h.into === current)) done.push(current);
      current = { words: [], heredocs: [], pipe: joined ? current.pipe : ++this.pipes, call: calls.at(-1) };
    };
    while (this.i < src.length) {
      const c = src[this.i]!;
      const next = src[this.i + 1];
      if (c === '\n') {
        endCommand();
        this.i++;
        for (const h of waiting) h.into.heredocs.push(this.heredoc(h));
        waiting = [];
      } else if (c === escape && next !== undefined) {
        // A line continued, or the next character as it is.
        const eol = /^\r?\n/.exec(src.slice(this.i + 1, this.i + 3));
        if (eol) endWord();
        else open().text += next;
        this.i += 1 + (eol?.[0].length ?? 1);
      } else if (/\s/.test(c)) {
        endWord();
        this.i++;
      } else if (c === '#' && !word) {
        while (this.i < src.length && src[this.i] !== '\n') this.i++;
      } else if (ps && c === '@' && (next === "'" || next === '"') && /^\r?\n/.test(src.slice(this.i + 2, this.i + 4))) {
        const end = src.indexOf(`\n${next}@`, this.i + 2);
        if (end < 0) throw new Error('unclosed here-string');
        const w = open();
        w.block = w.quoted = true;
        w.text += src.slice(this.i + 2, end);
        if (next === '"') w.nested.push(...this.substitutions(w.text));
        this.i = end + 3;
      } else if (c === "'") {
        const w = open();
        w.quoted = true;
        const end = src.indexOf("'", this.i + 1);
        if (end < 0) throw new Error('unclosed quote');
        w.text += src.slice(this.i + 1, end);
        this.i = end + 1;
      } else if (c === '"') {
        const w = open();
        w.quoted = true;
        this.i++;
        this.double(w, '"');
      } else if (!ps && c === '$' && next === "'") {
        // $'…': its escapes could spell anything.
        throw new Error('ANSI quote');
      } else if ((c === '$' || (!ps && (c === '<' || c === '>'))) && next === '(') {
        this.i += 2;
        open().nested.push(this.commands(')'));
      } else if (!ps && c === '`') {
        this.backticks(open());
      } else if (!ps && c === '<' && next === '<' && src[this.i + 2] !== '<') {
        endWord();
        const m = /^<<(-)?[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|(\\?)([A-Za-z_][\w.-]*))/.exec(src.slice(this.i, this.i + 200));
        if (!m) throw new Error('a heredoc without a plain tag');
        waiting.push({ tag: m[2] ?? m[3] ?? m[5]!, strip: !!m[1], quoted: m[5] === undefined || !!m[4], into: current });
        this.i += m[0].length;
      } else if (c === '<' || c === '>') {
        endWord();
        while (src[this.i] === '<' || src[this.i] === '>') this.i++;
        if (src[this.i] === '&' || src[this.i] === '|') this.i++;
        redirect = true;
      } else if (c === '|' && next !== '|') {
        // A group's output (`{ …; } |`, `( … ) |`, `done |`) is all of its commands': they join the pipeline.
        endWord();
        const group = !current.words.length || /^(?:\}|done|fi|esac)$/.test(current.words[0]!.text);
        if (group) for (const d of done) d.pipe = current.pipe;
        endCommand(true);
        this.i += next === '&' ? 2 : 1;
      } else if (c === ')' && close && !calls.length) {
        if (waiting.length) throw new Error('unclosed heredoc');
        endCommand();
        this.i++;
        // A `case` pattern's `)` reads like the end of the substitution.
        if (done.some((d) => d.words.some((w) => w.text === 'case'))) throw new Error('case in a substitution');
        return done;
      } else if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')') {
        const call = c === '(' ? caller() : undefined;
        endCommand();
        if (c === '(') calls.push(call);
        if (c === ')') calls.pop();
        current.call = calls.at(-1);
        this.i++;
      } else if (ps && c === ',') {
        endWord();
        this.i++;
      } else {
        const w = open();
        if (/[*?[{},]/.test(c) && /\.secrets$/i.test(w.text)) w.names = true;
        w.text += c;
        this.i++;
      }
    }
    if (close || waiting.length) throw new Error('unclosed');
    endCommand();
    return done;
  }

  /** The body up to its tag, from the start of a line. */
  private heredoc(h: { tag: string; strip: boolean; quoted: boolean }): Heredoc {
    const from = this.i;
    while (this.i < this.src.length) {
      const nl = this.src.indexOf('\n', this.i);
      const end = nl < 0 ? this.src.length : nl;
      const line = this.src.slice(this.i, end).replace(/\r$/, '');
      const start = this.i;
      this.i = nl < 0 ? end : nl + 1;
      if ((h.strip ? line.replace(/^\t+/, '') : line) === h.tag) {
        const body = this.src.slice(from, start);
        // The shell runs an unquoted heredoc's substitutions.
        return { body, nested: h.quoted ? [] : this.substitutions(body) };
      }
    }
    throw new Error('unclosed heredoc');
  }

  private substitutions(text: string): Command[][] {
    const w: Word = { text: '', quoted: true, names: false, redirect: false, block: false, nested: [] };
    new Reader(text, this.ps).double(w, null);
    return w.nested;
  }

  /** Double-quoted text into a word, up to `close` or the end: only `$(…)` and backticks run in it. */
  private double(w: Word, close: '"' | null): void {
    const { src, ps } = this;
    while (this.i < src.length) {
      const c = src[this.i]!;
      const next = src[this.i + 1];
      if (c === close) {
        this.i++;
        return;
      }
      if (c === (ps ? '`' : '\\') && next !== undefined) {
        w.text += ps || /["\\$`]/.test(next) ? next : c + next;
        this.i += 2;
      } else if (c === '$' && next === '(') {
        this.i += 2;
        w.nested.push(this.commands(')'));
      } else if (!ps && c === '`') {
        this.backticks(w);
      } else {
        w.text += c;
        this.i++;
      }
    }
    if (close) throw new Error('unclosed quote');
  }

  private backticks(w: Word): void {
    const m = /^`((?:[^`\\]|\\[\s\S])*)`/.exec(this.src.slice(this.i));
    if (!m) throw new Error('unclosed backtick');
    w.nested.push(new Reader(m[1]!.replace(/\\([`\\$])/g, '$1'), false).commands(null));
    this.i += m[0].length;
  }
}
