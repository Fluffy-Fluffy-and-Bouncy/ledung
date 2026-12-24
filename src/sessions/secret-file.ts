// Whether a command mentions a running session's file of locked secrets (issue #468). Any mention is held, code with a
// member of that name (`villager.secrets`) included, except in one place: a text the shell doesn't touch that goes
// straight to a file (issue #813; the person's a on question #3915: "Narrow the check"):
//   cat > f <<'EOF'   cat >> f   tee f   tee -a f          with nothing else on the line
//   @'…'@ | Set-Content f   Set-Content f @'…'@   the same with Out-File   [IO.File]::WriteAllText('f', @'…'@)
// Telling harmless code from a file's name anywhere else was tried and let real reads through (acceptance rounds 1 and
// 2 of #813), so don't widen this by what the text looks like. Ledung's own names are held in such a text too.
//
// The command is read from its start only to know that such a line is really a command, not part of a string. At the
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
  if (written.length && changesWriting(rest, powershell)) return true;
  // Text that tee also prints (or `cat > $f`, if that is the terminal) could go on to a program from a group around it.
  const goesOn = /(?<!\|)\|(?!\|)|[<>]\(/.test(rest);
  return SECRET_FILE_PATTERN.test(rest) || written.some((w) => (w.prints && goesOn) || SECRET_NAME_PATTERN.test(src.slice(w.from, w.to)));
}

/** A text only written to a file: where it is in the command, and whether it may be printed as well. */
interface Written { from: number; to: number; prints: boolean }

/** What makes `cat` or `tee` another program, or a file a pipe, wherever it stands: a loop can come back to the write. */
const BASH_REDEFINES = /(?<![\w-])(?:hash\s+-|enable\s+-|alias\s|function\s+(?:cat|tee)(?![\w-])|(?:cat|tee)\s*\(\s*\)|mkfifo|mknod)|BASH_(?:CMDS|ALIASES)/;
/**
 * The same for `Set-Content` and `Out-File`: another command of that name (a module can bring one), defaults that make
 * them print what they write, and a drive that is no disk, for `cd env:` (`$env:TEMP` is fine).
 */
const PS_REDEFINES = /(?:function|alias):|(?:set|new)-alias|(?<![\w-])[sn]al\s|(?:function|filter)\s+(?:\w+:)?(?:set-content|out-file)|PSDefaultParameterValues|import-module|(?<![\w-])(?:ipmo|using\s+module)\s|new-psdrive|(?<![$\w])(?:env|environment|variable):/i;
/** A device named anywhere, for `cd /dev` or `ln -s /dev/stdout f` before the write; /dev/null is fine. */
const NAMES_DEVICE = /(?<![\w~})./:-])\/(?:\.{0,2}\/)*(?:dev|proc)(?![\w.-])(?!\/null(?![\w./-]))|(?:dev|self)\/+fd(?![\w.-])/i;

/** Whether what stands around the written texts can make the write something else, quotes and escapes taken out. */
function changesWriting(rest: string, powershell: boolean): boolean {
  const plain = rest.replace(powershell ? /['"`]/g : /\\\n|['"\\]/g, '');
  return (powershell ? PS_REDEFINES : BASH_REDEFINES).test(plain) || NAMES_DEVICE.test(plain);
}

/** Not a file on disk: what is written there can reach a program. */
function isDevice(target: string): boolean {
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

/** PowerShell takes typographic quotes as quotes too; a text or command with one where it counts isn't followed. */
const SINGLES = '\u2018\u2019\u201a\u201b';
const DOUBLES = '\u201c\u201d\u201e';
const HERE_STRING = R`(?<text>@'[ \t]*\n(?:(?!['${SINGLES}]@)[^\n]*\n)*'@)`;
const FILE = R`(?<target>'[^'\n${SINGLES}]+'|"[^"\n` + '`' + R`${DOUBLES}]+"|(?!-)[^\s'"` + '`' + R`(){}|;,&<>@#${SINGLES}${DOUBLES}]+)`;
const TO_FILE = R`(?:Set-Content|Out-File)`;
const OPTIONS = R`(?:[ \t]+(?:-Encoding[ \t]+[\w-]+|-Force|-NoNewline|-Append)(?![\w:-]))*`;
const FILE_ARGUMENT = R`${OPTIONS}[ \t]+(?:-(?:Path|LiteralPath|FilePath)[ \t]+)?${FILE}${OPTIONS}`;
const ENCODING = R`\[(?:System\.)?Text\.(?:Encoding\]::\w+|UTF8Encoding\]::new\((?:\$\w+)?\))`;
const POWERSHELL_WRITES = [
  R`${HERE_STRING}[ \t]*\|[ \t]*(?:\n[ \t]*)?${TO_FILE}${FILE_ARGUMENT}`,
  R`${TO_FILE}${FILE_ARGUMENT}[ \t]+(?:-(?:Value|InputObject)[ \t]+)?${HERE_STRING}${OPTIONS}`,
  R`${TO_FILE}[ \t]+-(?:Value|InputObject)[ \t]+${HERE_STRING}${FILE_ARGUMENT}`,
  R`\[(?:System\.)?IO\.File\]::WriteAllText\(\s*${FILE}\s*,\s*${HERE_STRING}\s*(?:,\s*${ENCODING}\s*)?\)`,
].map((p) => new RegExp(R`${p}[ \t]*(?=;|\n(?!\s*\|)|$)`, 'iy'));
/** A path on disk: not `function:x` or `env:x`, a pipe (`\\.\pipe\x`), a wildcard or any variable. */
const PLAIN_FILE = /^(?![-]|[\\/]{2}[.?])(?:[a-z]:[\\/]|\$(?:PWD|HOME|PSScriptRoot|env:\w+)[\\/])?[^:$*?[\]]+$/i;
const PS_ENDS = { "'": new RegExp(`[${SINGLES}]`), '"': new RegExp(`[${DOUBLES}]`) };

/** Past the string at a place (a doubled quote stands for one), or -1 when it isn't closed or isn't followed. */
function pastPowerShellString(src: string, start: number): number {
  const quote = src[start] as "'" | '"';
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i]!;
    if (c === quote) {
      if (src[i + 1] !== quote) return i + 1;
      i++;
    } else if (PS_ENDS[quote].test(c)) return -1;
    else if (quote === '"' && c === '`') i++;
    else if (quote === '"' && c === '$' && /[({]/.test(src[i + 1] ?? '')) {
      const m = at(BRACED_NAME, src, i);
      if (!m) return -1;
      i += m[0].length - 1;
    }
  }
  return -1;
}

/**
 * What isn't followed: any other here-string, a block comment, `--%`, a typographic quote, a `${…}` whose name can hold
 * a quote, and any backtick but one that ends a line after a space. A backtick before a quote escapes it in ``a`'`` but
 * not in ``-a`'`` (acceptance round 4).
 */
const PS_STOP = new RegExp(R`@['"${SINGLES}${DOUBLES}]|<#|--%|[${SINGLES}${DOUBLES}]|\$\{(?!\w+\})|` + '`(?!\\n)|(?<![ \\t])`', 'y');
/** Words that can make `Set-Content` something else. */
const PS_CHANGES = /(?:\$?\{?(?:global:|script:)?(?:function|filter|alias)|(?:set|new)-alias|[sn]al)(?![\w-])/iy;

function writtenByPowerShell(src: string): Written[] {
  const done: Written[] = [];
  let i = 0;
  let command = true;
  while (i < src.length) {
    const c = src[i]!;
    const word = i === 0 || /[\s;&|(){},=]/.test(src[i - 1]!);
    if (command && /[@so[]/i.test(c)) {
      const m = POWERSHELL_WRITES.map((p) => at(p, src, i)).find((x) => x);
      if (m) {
        const target = m.groups!.target!.replace(/^['"]|['"]$/g, '');
        if (!PLAIN_FILE.test(target) || isDevice(target)) return done;
        const from = i + m[0].indexOf(m.groups!.text!);
        done.push({ from, to: from + m.groups!.text!.length, prints: false });
        i += m[0].length;
        command = false;
        continue;
      }
    }
    if (at(PS_STOP, src, i) || (word && at(PS_CHANGES, src, i))) return done;
    if (c === '`') i += 2; // the line goes on
    else if (c === "'" || c === '"') {
      const end = pastPowerShellString(src, i);
      if (end < 0) return done;
      i = end;
      command = false;
    } else if (c === '#') {
      // Even after a letter or digit it can be either: `a#b` is a word, `$x = 1#b` ends in a comment.
      if (!startsComment(src, i)) return done;
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '\n' || c === ';') {
      command = true;
      i++;
    } else {
      if (!/[ \t]/.test(c)) command = false;
      i++;
    }
  }
  return done;
}
