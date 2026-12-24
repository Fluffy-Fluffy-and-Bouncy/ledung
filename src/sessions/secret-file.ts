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
  // Text that tee also prints (or `cat > $f`, if that is the terminal) could go on to a program from a group around it.
  const goesOn = /(?<!\|)\|(?!\|)|[<>]\(/.test(rest);
  return SECRET_FILE_PATTERN.test(rest) || written.some((w) => (w.prints && goesOn) || SECRET_NAME_PATTERN.test(src.slice(w.from, w.to)));
}

/** A text only written to a file: where it is in the command, and whether it may be printed as well. */
interface Written { from: number; to: number; prints: boolean }

/** The match of a sticky pattern at a place. */
function at(pattern: RegExp, src: string, i: number): RegExpExecArray | null {
  pattern.lastIndex = i;
  return pattern.exec(src);
}

// --- Bash -------------------------------------------------------------------------------------------------

/** The file: a word with nothing in it but plain characters and variables. */
const TARGET = R`(?!-)(?:'[^'\n]+'|"(?:[^"\\$` + '`' + R`\n]|\\[\w.-]|\$\w+|\$\{\w+\})+"|(?:[\w./~:@+,=-]|\$\w+|\$\{\w+\})+)`;
const TAG = R`<<(?<strip>-?)[ \t]*(?<quote>['"])(?<tag>[\w.-]+)\k<quote>`;
const TO_NULL = R`(?:[ \t]*>[ \t]*/dev/null(?![^\s<]))?`;
const BASH_WRITES = [
  R`cat[ \t]*>>?[ \t]*(?<target>${TARGET})[ \t]*${TAG}`,
  R`cat[ \t]*${TAG}[ \t]*>>?[ \t]*(?<target>${TARGET})`,
  R`(?<tee>tee)[ \t]+(?:-a[ \t]+)?(?<target>${TARGET})${TO_NULL}[ \t]*${TAG}${TO_NULL}`,
].map((p) => new RegExp(R`${p}[ \t]*\n`, 'y'));
/** Not a file on disk: what is written there can reach a program. */
const DEVICE = /^['"]?\/+(?:dev|proc)(?:\/|$)|\.\.\/+(?:dev|proc)\//;
const DOUBLE_QUOTED = /"(?:[^"\\$`]+|\\[\s\S]|\$\{\w+\}|\$(?![({]))*"/y;
/** What isn't followed: substitutions, brackets, any other heredoc, and `$'…'`, whose quotes differ. */
const BASH_STOP = /`|[()]|<<|\$'|\$\{(?!\w+\})/y;
/** Words that can make `cat` or a file something else. */
const BASH_CHANGES = /(?:alias|function|exec|eval|coproc|mkfifo|mknod)(?![\w-])/y;

function writtenByBash(src: string): Written[] {
  const done: Written[] = [];
  let i = 0;
  let command = true; // a command may start here
  while (i < src.length) {
    const c = src[i]!;
    const word = i === 0 || /[\s;&|<>]/.test(src[i - 1]!);
    if (command && (c === 'c' || c === 't')) {
      const m = BASH_WRITES.map((p) => at(p, src, i)).find((x) => x);
      if (m) {
        const { target, tag, strip, tee } = m.groups!;
        const from = i + m[0].length;
        const end = heredocEnd(src, from, tag!, !!strip);
        if (!end || DEVICE.test(target!)) return done;
        done.push({ from, to: end.body, prints: !!tee || target!.includes('$') });
        i = end.after;
        continue;
      }
    }
    if (at(BASH_STOP, src, i) || (word && at(BASH_CHANGES, src, i))) return done;
    if (c === '\\') {
      i += 2;
      if (src[i - 1] !== '\n') command = false;
    } else if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) return done;
      i = end + 1;
      command = false;
    } else if (c === '"') {
      const m = at(DOUBLE_QUOTED, src, i);
      if (!m) return done;
      i += m[0].length;
      command = false;
    } else if (c === '#' && word) {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '\n' || c === ';') {
      command = true;
      i++;
    } else if (src.startsWith('&&', i) || src.startsWith('||', i)) {
      command = true;
      i += 2;
    } else {
      if (!/\s/.test(c)) command = false;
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
const FILE = R`(?<target>'[^'\n${SINGLES}]+'|"[^"\n` + '`' + R`${DOUBLES}]+"|[^\s'"` + '`' + R`(){}|;,&<>@#${SINGLES}${DOUBLES}]+)`;
const TO_FILE = R`(?:Set-Content|Out-File)`;
const OPTIONS = R`(?:[ \t]+(?:-Encoding[ \t]+[\w-]+|-Force|-NoNewline|-Append)(?![\w:-]))*`;
const FILE_ARGUMENT = R`${OPTIONS}[ \t]+(?:-(?:Path|LiteralPath|FilePath)[ \t]+)?${FILE}${OPTIONS}`;
const ENCODING = R`\[(?:System\.)?Text\.(?:Encoding\]::\w+|UTF8Encoding\]::new\((?:\$\w+)?\))`;
const POWERSHELL_WRITES = [
  R`${HERE_STRING}[ \t]*\|[ \t]*\n?[ \t]*${TO_FILE}${FILE_ARGUMENT}`,
  R`${TO_FILE}${FILE_ARGUMENT}[ \t]+(?:-(?:Value|InputObject)[ \t]+)?${HERE_STRING}${OPTIONS}`,
  R`${TO_FILE}[ \t]+-(?:Value|InputObject)[ \t]+${HERE_STRING}${FILE_ARGUMENT}`,
  R`\[(?:System\.)?IO\.File\]::WriteAllText\(\s*${FILE}\s*,\s*${HERE_STRING}\s*(?:,\s*${ENCODING}\s*)?\)`,
].map((p) => new RegExp(R`${p}[ \t]*(?=;|\n(?!\s*\|)|$)`, 'iy'));
/** A path on disk: not `function:x` or `env:x`, a pipe (`\\.\pipe\x`), a wildcard or any variable. */
const PLAIN_FILE = /^(?![-]|[\\/]{2}[.?])(?:[a-z]:[\\/]|\$(?:PWD|HOME|PSScriptRoot|env:\w+)[\\/])?[^:$*?[\]]+$/i;
const PS_SINGLE_QUOTED = new RegExp(R`'(?:[^'${SINGLES}]|'')*'`, 'y');
const PS_DOUBLE_QUOTED = new RegExp(R`"(?:[^"$` + '`' + R`${DOUBLES}]+|` + '`' + R`[\s\S]|""|\$\{\w+\}|\$(?![({]))*"`, 'y');
/** What isn't followed: any other here-string, a block comment, `--%`, a typographic quote. */
const PS_STOP = new RegExp(R`@['"${SINGLES}${DOUBLES}]|<#|--%|[${SINGLES}${DOUBLES}]`, 'y');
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
        if (!PLAIN_FILE.test(m.groups!.target!.replace(/^(['"])(.*)\1$/, '$2'))) return done;
        const from = i + m[0].indexOf(m.groups!.text!);
        done.push({ from, to: from + m.groups!.text!.length, prints: false });
        i += m[0].length;
        command = false;
        continue;
      }
    }
    if (at(PS_STOP, src, i) || (word && at(PS_CHANGES, src, i))) return done;
    if (c === '`') {
      i += 2;
      if (src[i - 1] !== '\n') command = false;
    } else if (c === "'" || c === '"') {
      const m = at(c === "'" ? PS_SINGLE_QUOTED : PS_DOUBLE_QUOTED, src, i);
      if (!m) return done;
      i += m[0].length;
      command = false;
    } else if (c === '#') {
      // A comment or a part of a word: which one isn't always clear from the character before it.
      if (!word && !/\w/.test(src[i - 1]!)) return done;
      if (word) while (i < src.length && src[i] !== '\n') i++;
      else i++;
    } else if (c === '\n' || c === ';') {
      command = true;
      i++;
    } else {
      if (!/\s/.test(c)) command = false;
      i++;
    }
  }
  return done;
}
