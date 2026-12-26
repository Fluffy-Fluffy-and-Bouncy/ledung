// The programs Ledung starts by name, read from its source (issue #844, review round 2 of PR #849): a list kept by hand
// misses the next one, and a Vibe session's command could then put its own in that one's place. It reads the text, not a
// syntax tree, as the TypeScript installed here has no parser to call. What it can't read a name from is `unnamed`, so a
// new way to start a program fails the test that compares both, instead of passing unseen.
import fs from 'node:fs';
import path from 'node:path';

const STARTERS = ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync'];

export interface Started {
  /** By the name it is started by, where. */
  names: Map<string, Set<string>>;
  /** Starts of something the source doesn't name there: `<file>: <what>`. */
  unnamed: Set<string>;
}

/** The text without its comments, so that an example in one is not a start. Quotes and patterns stay as they are. */
export function code(text: string): string {
  return text.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\[\s\S])*`|\/\*[\s\S]*?\*\/|(^|[\s;{}(),])\/\/[^\n]*/g, (m, before?: string) => (m.startsWith('/*') || /^\S?\s?\/\//.test(m) && !/^['"`]/.test(m) ? before ?? '' : m));
}

/** The expression that begins here, up to the comma, bracket or semicolon that ends it. */
function expression(text: string, from: number): string {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'" || c === '"' || c === '`') { for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++; continue; }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c) && depth-- === 0) return text.slice(from, i).trim();
    else if ((c === ',' || c === ';') && depth === 0) return text.slice(from, i).trim();
  }
  return text.slice(from).trim();
}

/** The words an expression can be, through `a ? b : c`, `a ?? b` and a constant of the same file; null for a part that isn't one. */
function words(e: string, text: string, deep = 0): (string | null)[] {
  const bare = e.replace(/!$/, '').replace(/ as [\w.]+$/, '').trim();
  const literal = /^(['"`])((?:(?!\1)[^\\$])*)\1$/.exec(bare);
  if (literal) return [literal[2]!];
  const either = /^[^?]*[^?\s]\s*\?\s*([^?.][\s\S]*?)\s+:\s+([\s\S]+)$/.exec(bare) ?? /^([\s\S]+?)\s*(?:\?\?|\|\|)\s*([\s\S]+)$/.exec(bare);
  if (either) return [...words(either[1]!, text, deep), ...words(either[2]!, text, deep)];
  const constant = /^\w+$/.test(bare) && deep < 3 ? new RegExp(`\\bconst ${bare}(?:: \\w+)? = `).exec(text) : null;
  return constant ? words(expression(text, constant.index + constant[0].length), text, deep + 1) : [null];
}

/** What a source file starts. */
export function startedIn(where: string, source: string, into: Started = { names: new Map(), unnamed: new Set() }): Started {
  const text = code(source);
  const add = (found: (string | null)[], what: string | null) => {
    for (const w of found) {
      if (w !== null) into.names.set(w, (into.names.get(w) ?? new Set()).add(where));
      else if (what !== null) into.unnamed.add(`${where}: ${what}`);
    }
  };
  if (/\b(?:import|require)\(\s*['"](?:node:)?child_process/.test(text)) into.unnamed.add(`${where}: child_process, loaded as it runs`);
  const starters: string[] = [];
  for (const m of text.matchAll(/import\s+([^;]*?)\s+from\s+['"](?:node:)?child_process['"]/g)) {
    for (const [, was, as] of (/\{([^}]*)\}/.exec(m[1]!)?.[1] ?? '').matchAll(/(\w+)(?:\s+as\s+(\w+))?/g)) if (STARTERS.includes(was!)) starters.push(as ?? was!);
    const whole = /^(?:\*\s+as\s+)?(\w+)$/.exec(m[1]!)?.[1];
    if (whole) starters.push(...STARTERS.map((s) => `${whole}\\.${s}`));
  }
  // const run = promisify(execFile)
  for (const s of [...starters]) for (const m of text.matchAll(new RegExp(`const (\\w+) = promisify\\(${s}\\)`, 'g'))) starters.push(m[1]!);
  if (starters.length) {
    for (const m of text.matchAll(new RegExp(`(?<![\\w.])(?:${starters.join('|')})\\(`, 'g'))) {
      if (/function\s+$/.test(text.slice(0, m.index))) continue;
      const first = expression(text, m.index + m[0].length);
      // A function of the same name that is given nothing starts nothing.
      if (first) add(words(first, text), first);
    }
  }
  // Through a function of Ledung's own, as run('git', [...]), or described to be started later.
  for (const m of text.matchAll(/(?<![\w.])\w+\((['"])([^'"\n]+)\1,\s*\[/g)) add([m[2]!], null);
  for (const m of text.matchAll(/\[(['"])([^'"\n]+)\1,\s*\[/g)) add([m[2]!], null);
  for (const m of text.matchAll(/\b(?:command|cmd|program|file):\s*/g)) {
    const value = expression(text, m.index + m[0].length);
    if (/^\s*,\s*args\b/.test(text.slice(text.indexOf(value, m.index + m[0].length) + value.length))) add(words(value, text), null);
  }
  return into;
}

/** What the core and the desktop app start. */
export function startedBy(root: string, folders: string[], wanted: (file: string) => boolean = () => true): Started {
  const all: Started = { names: new Map(), unnamed: new Set() };
  for (const folder of folders) {
    for (const f of (fs.readdirSync(path.join(root, folder), { recursive: true }) as string[]).filter((x) => /\.(m|c)?ts$/.test(x)).sort()) {
      const where = path.posix.join(folder, ...f.split(path.sep));
      if (wanted(where)) startedIn(where, fs.readFileSync(path.join(root, folder, f), 'utf8'), all);
    }
  }
  return all;
}
