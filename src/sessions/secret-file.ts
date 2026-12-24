// Whether a command mentions a running session's file of locked secrets (issue #468). Any mention is held, code with a
// member of that name (`villager.secrets`) included, except in one place: a text the shell doesn't touch that goes
// straight to a file (issue #813; the person's a on question #3915: "Narrow the check"):
//   Bash: cat > f <<'EOF'   cat >> f   tee f   tee -a f   with nothing else on the line
//   PowerShell: a command that is nothing but such writes; see WRITES_ONLY below
// Telling harmless code from a file's name anywhere else was tried and let real reads through (acceptance rounds 1 and
// 2 of #813), so don't widen this by what the text looks like. Ledung's own names are held in such a text too.
//
// A Bash command is read from its start only to know that such a line is really a command, not part of a string. At the
// first thing the reading doesn't follow it stops, and all that comes after is held for any mention.
//
// What stays open on purpose is in docs/development.md, "The locked-secrets file check".
//
// The check runs in Ledung's own process, so no pattern here may take long on any command: two repeats never stand where
// both could take the same characters (acceptance round 3: 30 characters before a `$(` took it for good). Strings are
// read by a loop.
import path from 'node:path';
import { SECRET_FILE_PATTERN, SECRET_NAME_PATTERN } from '../shared/secrets.ts';

const R = String.raw;

/** Whether a Bash or PowerShell command mentions a file of locked secrets outside a text it only writes to a file. */
export function namesSecretFile(command: string, powershell: boolean): boolean {
  if (!SECRET_FILE_PATTERN.test(command)) return false;
  // Lines that end differently in one command could end a heredoc elsewhere than read here.
  if (/\r/.test(command) && /(?<!\r)\n|\r(?!\n)/.test(command)) return true;
  const src = command.replace(/\r\n/g, '\n');
  const written = powershell ? writtenByPowerShell(src) : writtenByBash(src);
  let rest = '';
  let from = 0;
  for (const w of written) {
    rest += src.slice(from, w.from);
    from = w.to;
  }
  rest += src.slice(from);
  if (!powershell && written.length && changesWriting(rest)) return true;
  // Text that tee also prints (or `cat > $f`, if that is the terminal) could go on to a program from a group around it.
  const goesOn = /(?<!\|)\|(?!\|)|[<>]\(/.test(rest);
  return SECRET_FILE_PATTERN.test(rest) || written.some((w) => (w.prints && goesOn) || SECRET_NAME_PATTERN.test(src.slice(w.from, w.to)));
}

/** A text only written to a file: where it is in the command, and whether it may be printed as well. */
interface Written { from: number; to: number; prints: boolean }

/** What makes `cat` or `tee` another program, or a file a pipe, wherever it stands: a loop can come back to the write. */
const BASH_REDEFINES = /(?<![\w-])(?:hash\s+-|enable\s+-|alias\s|function\s+(?:cat|tee)(?![\w-])|(?:cat|tee)\s*\(\s*\)|mkfifo|mknod)|BASH_(?:CMDS|ALIASES)/;
/** A device named anywhere, for `cd /dev` or `ln -s /dev/stdout f` before the write; /dev/null is fine. */
const NAMES_DEVICE = /(?<![\w~})./:-])\/(?:\.{0,2}\/)*(?:dev|proc)(?![\w.-])(?!\/null(?![\w./-]))|(?:dev|self)\/+fd(?![\w.-])/i;

/** Whether what stands around the written texts can make the write something else, quotes and escapes taken out. */
function changesWriting(rest: string): boolean {
  const plain = rest.replace(/\\\n|['"\\]/g, '');
  return BASH_REDEFINES.test(plain) || NAMES_DEVICE.test(plain);
}

/** Longer than any path in use (Linux's limit): normalize takes seconds on a path of 100,000 `../`. */
const LONGEST_PATH = 4096;

/** Not a file on disk, or a path too long to tell: what is written there can reach a program. */
function isDevice(target: string): boolean {
  if (target.length > LONGEST_PATH) return true;
  const file = path.posix.normalize(target.replace(/['"]/g, '').replace(/\\/g, '/'));
  return /^(?:\/|(?:\.\.\/)+)(?:dev|proc)(?:\/|$)|stdout|stderr|fd\//i.test(file);
}

/**
 * Whether the `#` at a place starts a comment: at the start of a line or after a space or tab, with no escape before
 * that (`a\ #` is one word). Anything else is not taken for one, and the reading stops there.
 */
function startsComment(src: string, i: number): boolean {
  return i === 0 || (/[ \t\n]/.test(src[i - 1]!) && !/[\\`]/.test(src[i - 2] ?? ''));
}

/** The match of a sticky pattern at a place. */
function at(pattern: RegExp, src: string, i: number): RegExpExecArray | null {
  pattern.lastIndex = i;
  return pattern.exec(src);
}

// --- Bash -------------------------------------------------------------------------------------------------

/** The file: a word with nothing in it but plain characters and variables. */
const TARGET = R`(?!-)(?:'[^'\n]+'|"(?:[^"\\$` + '`' + R`\n]|\\[\w.-]|\$\w|\$\{\w+\})+"|(?:[\w./~:@+,=-]|\$\w|\$\{\w+\})+)`;
const TAG = R`<<(?<strip>-?)[ \t]*(?<quote>['"])(?<tag>[\w.-]+)\k<quote>`;
const TO_NULL = R`(?:[ \t]*>[ \t]*/dev/null(?![^\s<]))?`;
const BASH_WRITES = [
  R`cat[ \t]*>>?[ \t]*(?<target>${TARGET})[ \t]*${TAG}`,
  R`cat[ \t]*${TAG}[ \t]*>>?[ \t]*(?<target>${TARGET})`,
  R`(?<tee>tee)[ \t]+(?:-a[ \t]+)?(?<target>${TARGET})${TO_NULL}[ \t]*${TAG}${TO_NULL}`,
].map((p) => new RegExp(R`${p}[ \t]*\n`, 'y'));
/** What isn't followed: substitutions, brackets, any other heredoc, `$[…]`, and `$'…'`, whose quotes differ. */
const BASH_STOP = /`|[()]|<<|\$['[]|\$\{(?!\w+\})/y;
/** Words that can make `cat` or a file something else, compared with their quotes and escapes taken out. */
const BASH_CHANGES = /^(?:alias|function|exec|eval|coproc|mkfifo|mknod|hash|enable)$/;
const BASH_WORD = /(?:[\w-]|\\[\w\n-]|'[\w-]*'|\$?"[\w-]*")+/y;
const BRACED_NAME = /\$\{\w+\}/y;

/** Past the double-quoted string at a place, or -1 when it isn't closed or has a substitution in it. */
function pastBashDouble(src: string, start: number): number {
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"') return i + 1;
    if (c === '`') return -1;
    if (c === '\\') i++;
    else if (c === '$' && /[({[]/.test(src[i + 1] ?? '')) {
      const m = at(BRACED_NAME, src, i);
      if (!m) return -1;
      i += m[0].length - 1;
    }
  }
  return -1;
}

function writtenByBash(src: string): Written[] {
  const done: Written[] = [];
  let i = 0;
  let command = true; // a command may start here
  let read = 0; // up to where words are compared: each once, or a word of many `\` line ends takes long
  while (i < src.length) {
    const c = src[i]!;
    const word = i === 0 || /[\s;&|<>]/.test(src[i - 1]!);
    if (command && (c === 'c' || c === 't')) {
      const m = BASH_WRITES.map((p) => at(p, src, i)).find((x) => x);
      if (m) {
        const { target, tag, strip, tee } = m.groups!;
        const from = i + m[0].length;
        const end = heredocEnd(src, from, tag!, !!strip);
        if (!end || isDevice(target!)) return done;
        done.push({ from, to: end.body, prints: !!tee || target!.includes('$') });
        i = end.after;
        continue;
      }
    }
    if (at(BASH_STOP, src, i)) return done;
    if (word && i >= read) {
      const name = at(BASH_WORD, src, i)?.[0] ?? '';
      if (BASH_CHANGES.test(name.replace(/\\\n|['"\\$]/g, ''))) return done;
      read = i + name.length;
    }
    if (c === '\\') {
      i += 2;
      if (src[i - 1] !== '\n') command = false;
    } else if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) return done;
      i = end + 1;
      command = false;
    } else if (c === '"') {
      const end = pastBashDouble(src, i);
      if (end < 0) return done;
      i = end;
      command = false;
    } else if (c === '#' && !/\w/.test(src[i - 1] ?? '')) {
      if (!startsComment(src, i)) return done;
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '\n' || c === ';') {
      command = true;
      i++;
    } else if (src.startsWith('&&', i) || src.startsWith('||', i)) {
      command = true;
      i += 2;
    } else {
      if (!/[ \t]/.test(c)) command = false;
      i++;
    }
  }
  return done;
}

/** Where a heredoc's text ends, and where the command goes on after its tag. */
function heredocEnd(src: string, from: number, tag: string, strip: boolean): { body: number; after: number } | null {
  for (let i = from; i < src.length;) {
    const nl = src.indexOf('\n', i);
    const end = nl < 0 ? src.length : nl;
    const line = src.slice(i, end);
    // What follows starts a new command, as after any line.
    if ((strip ? line.replace(/^\t+/, '') : line) === tag) return { body: i, after: Math.min(end + 1, src.length) };
    i = end + 1;
  }
  return null;
}

// --- PowerShell -------------------------------------------------------------------------------------------

/** PowerShell takes typographic quotes as quotes too, so one can end a text or a file's name. */
const SINGLES = '\u2018\u2019\u201a\u201b';
const DOUBLES = '\u201c\u201d\u201e';
const HERE_STRING = R`(?<text>@'[ \t]*\n(?:(?!['${SINGLES}]@)[^\n]*\n)*'@)`;
const IN_SINGLES = R`'[^'\n${SINGLES}]+'`;
const FILE = R`(?<target>${IN_SINGLES}|"[^"\n$` + '`' + R`${DOUBLES}]+"|(?!-)[\w\u00c0-\u024f.~:\\/+-]+)`;
/**
 * The writes a PowerShell command may be made of, one to a line, with nothing else in it but blank lines: no option, no
 * comment, no other command. Reading the rest of a command to know where its strings end was tried, and each acceptance
 * round found a form it read wrong (`${'}`, a label `:a'`, a line ending in a comma), so don't add to these.
 */
const WRITES_ONLY = [
  R`${HERE_STRING}[ \t]*\|[ \t]*(?:Set-Content|Out-File)[ \t]+${FILE}`,
  R`Set-Content[ \t]+${FILE}[ \t]+${HERE_STRING}`,
  R`\[IO\.File\]::WriteAllText\([ \t]*(?<target>${IN_SINGLES})[ \t]*,[ \t]*${HERE_STRING}[ \t]*\)`,
].map((p) => new RegExp(R`${p}[ \t]*(?:\n|$)`, 'iy')); // no `u`: with it, `ſet-Content` matches too
/** A path on disk: not `function:x` or `env:x`, a share or pipe (`\\.\pipe\x`), a wildcard or a variable. */
const PLAIN_FILE = /^(?![\\/]{2})(?:[a-z]:[\\/])?[^:$*?[\]]+$/i;
const BLANK_LINES = /(?:[ \t]*\n)*[ \t]*/y;

/** The written texts, or none at all when anything else stands in the command. */
function writtenByPowerShell(src: string): Written[] {
  const done: Written[] = [];
  let i = at(BLANK_LINES, src, 0)![0].length;
  while (i < src.length) {
    const m = WRITES_ONLY.map((p) => at(p, src, i)).find((x) => x);
    if (!m) return [];
    const { target, text } = m.groups!;
    const file = target!.replace(/^['"]|['"]$/g, '');
    if (!PLAIN_FILE.test(file) || isDevice(file)) return [];
    const from = i + m[0].indexOf(text!);
    done.push({ from, to: from + text!.length, prints: false });
    i += m[0].length;
    i += at(BLANK_LINES, src, i)![0].length;
  }
  return done;
}
