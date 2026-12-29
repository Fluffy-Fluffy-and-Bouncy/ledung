// Board addresses and Ledung's header in a post (docs/steps/message-board.md, decision 3).
import { PROJECT_NAME } from '../config.ts';
import { exercisedLine } from '../platform/exercised.ts';
import { MAX_ATTACHMENTS, validRef, type AttachmentRef } from './attachments.ts';

/** GitHub's login rules: letters, digits and single hyphens, at most 39. Other services fit inside them. */
export const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const CHANNEL = /^[a-z0-9][a-z0-9._-]{0,47}$/;

export type Address =
  /** "@login": the front desk of that person's Ledung. */
  | { kind: 'person'; login: string }
  /** "@login/Project": that project's manager in that person's Ledung. */
  | { kind: 'project'; login: string; project: string }
  /** "#name": read by managers that follow it; wakes none by itself. */
  | { kind: 'channel'; name: string };

/** An address from what a manager or a header wrote, or the reason it isn't one. */
export function parseAddress(raw: string): Address | string {
  const s = raw.trim();
  if (s.startsWith('#')) {
    const name = s.slice(1).toLowerCase();
    return CHANNEL.test(name) ? { kind: 'channel', name } : `"${s}" is not a channel name: # and up to 48 letters, digits, ".", "_" or "-".`;
  }
  if (!s.startsWith('@')) return `"${s}" is not an address: write @login, @login/Project or #channel.`;
  const slash = s.indexOf('/');
  const login = s.slice(1, slash < 0 ? undefined : slash);
  if (!LOGIN.test(login)) return `"${login}" is not a login.`;
  if (slash < 0) return { kind: 'person', login };
  const project = s.slice(slash + 1).trim();
  if (!PROJECT_NAME.test(project)) return `"${project}" is not a project name: letters, digits, spaces, ".", "_" or "-", at most 48.`;
  return { kind: 'project', login, project };
}

export function formatAddress(a: Address): string {
  return a.kind === 'channel' ? `#${a.name}` : a.kind === 'person' ? `@${a.login}` : `@${a.login}/${a.project}`;
}

export const sameLogin = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Ledung's header: a hidden HTML comment at the start of the post (GitHub does not show it). It carries
 * only the addressing and the sending project; the sender always comes from the service (trust rule 1).
 */
const HEADER = /^<!-- ledung (\{.*?\}) -->[ \t]*\r?\n?/;

/** Where a Ledung post's text ends and the attachment list for people reading on the service begins. */
export const ATTACHMENTS_MARK = '<!-- ledung-attachments -->';

export function withHeader(to: string[], fromProject: string, text: string, attachments: AttachmentRef[] = []): string {
  // No "-->" inside the comment, whatever the names hold.
  const json = JSON.stringify({ v: 1, to, from: fromProject, ...(attachments.length ? { att: attachments } : {}) }).replace(/>/g, '\\u003e');
  return `<!-- ledung ${json} -->\n${text}`;
}

export function readHeader(body: string): { viaLedung: boolean; to: string[]; fromProject?: string; text: string; attachments: AttachmentRef[] } {
  const m = HEADER.exec(body);
  if (!m) return { viaLedung: false, to: [], text: body, attachments: [] };
  try {
    const h = JSON.parse(m[1]!) as { to?: unknown; from?: unknown; att?: unknown };
    const to = Array.isArray(h.to) ? h.to.filter((t): t is string => typeof t === 'string').slice(0, 20) : [];
    const fromProject = typeof h.from === 'string' && PROJECT_NAME.test(h.from) ? h.from : undefined;
    // Only attachments Ledung would have written (validRef); the rest are left out, never fetched.
    const attachments = Array.isArray(h.att) ? h.att.slice(0, MAX_ATTACHMENTS).map(validRef).filter((a): a is AttachmentRef => !!a) : [];
    let text = body.slice(m[0].length);
    // The list for people on the service repeats the header's attachments; the manager gets them from the header.
    const mark = text.lastIndexOf(`\n\n${ATTACHMENTS_MARK}`);
    if (mark >= 0 && attachments.length) text = text.slice(0, mark);
    return { viaLedung: true, to, fromProject, text, attachments };
  } catch {
    return { viaLedung: false, to: [], text: body, attachments: [] };
  }
}

/**
 * Text that looks like a secret: known token prefixes, private keys, JWTs, and long unbroken runs of
 * mixed letters and digits (decision 6). Returns what it found, in plain words, or null.
 */
export function tokenLike(text: string): string | null {
  const known: [RegExp, string][] = [
    [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'a GitHub token'],
    [/\bgithub_pat_[A-Za-z0-9_]{30,}/, 'a GitHub token'],
    [/\bsk-ant-[A-Za-z0-9_-]{20,}/, 'an Anthropic key'],
    [/\bsk-[A-Za-z0-9_-]{32,}/, 'an API key'],
    [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS key'],
    [/\bxox[abposr]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
    [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'a JWT'],
  ];
  for (const [re, what] of known) if (re.test(text)) return what;
  if (assignsSecret(text)) return 'a password or key assignment';
  // 32+ characters with many capitals, small letters and digits mixed: random, so a token. Commit hashes
  // (hex) are common in managers' posts and pass; so do CamelCase names, which have few digits.
  const count = (s: string, re: RegExp) => s.match(re)?.length ?? 0;
  for (const run of text.match(/[A-Za-z0-9+/_=-]{32,}/g) ?? []) {
    if (/^[0-9a-f]+$/i.test(run)) continue;
    if (count(run, /[A-Z]/g) >= 4 && count(run, /[a-z]/g) >= 4 && count(run, /[0-9]/g) >= 4) return 'a long token-like string';
  }
  return null;
}

/**
 * A word like "secret" or "API_KEY" given a value of 8+ characters. Not when the "value" is plain prose (issue #163:
 * "nothing secret: attachment test" was refused): a colon and a space, then a word of small letters (a capital only
 * first), then more words on the same line. Anything else is refused as before: `=`, no space after the colon,
 * quotes, digits, symbols or capitals inside the value (PR #182 review: a letters-only mixed-case key), or the value
 * alone at the end of the line.
 */
let exercised163 = false;
function assignsSecret(text: string): boolean {
  const re = /\b(?:password|passwd|secret|api[_-]?key|token)\s*([:=])(\s*)(\S{8,})/gi;
  for (const m of text.matchAll(re)) {
    const rest = text.slice(m.index + m[0].length);
    const prose = m[1] === ':' && /^[ \t]+$/.test(m[2] ?? '') && /^\p{Lu}?\p{Ll}+(?:['’-]\p{Ll}+)*[.,;!?]?$/u.test(m[3] ?? '') && /^[ \t]+\p{L}/u.test(rest);
    if (!prose) return true;
    if (!exercised163) {
      exercised163 = true;
      exercisedLine('EXERCISED #163 a secret word followed by prose passed the secret check');
    }
  }
  return false;
}

/**
 * A word that reads a property called `key` or `env` in code, not a file: names joined by dots (`pair.Key`,
 * `this.key`, `process.env`, `pair?.Key`), also right after an operator (`a=e.key`, `!e.key`, `...e.key`). Those two
 * are everyday property names as well as file endings; `.pem`, `.json` and the rest are not, so they stay file names. A
 * slash, backslash, colon or hyphen makes it a file (`keys/server.key`, `host:.env`, `my-site.key`, `--key=server.key`).
 */
const PROPERTY_READ = /^(?:\.{3}|(?!\.)[\p{L}\p{N}_$.#!?=&|+*%]*[=!&|+*%])?(?:[\p{L}_$][\p{L}\p{N}_$]*[!?]?\.#?)+(key|env)$/iu;

/**
 * What may go on from a bracket in code: `.key` or `.env` in names joined by dots (`items[0].key`, `app().env.PORT`). With a
 * slash, backslash, colon or hyphen (`(prod).env.my-site`), or without those two (`(home).ssh`), it stays as written.
 */
const GOES_ON = /^[!?]?\.(?:[^/\\:-]*\.)?#?(?:key|env)(?![\p{L}\p{N}_$])[^/\\:-]*$/iu;

/** How long a word that reads a property may be, and how far around it on its line is read. */
const AROUND_CHARS = 300;

/**
 * Whether `word` met the pattern only by an ending it shares with a property read. A pattern that also takes the word
 * with another ending (`secret`), or not every word with this one (`prod\.env$`), is about that file.
 */
function readsProperty(word: string, re: RegExp): boolean {
  // A longer word is no plain read, and would let a crafted one keep the expression busy.
  const ending = word.length > AROUND_CHARS ? undefined : PROPERTY_READ.exec(word)?.[1];
  return ending !== undefined && re.test(`x.${ending}`) && !re.test(`${word.slice(0, -ending.length)}x`);
}

/**
 * Whether the word at `start` is the tail of a path the split cut in pieces: after a bracket or quote that follows a slash
 * (`keys/{server.key,server.crt}`, `keys/server (1).key`, `keys/"my server.key"`), after a shell's `$(...)`, or in quotes
 * with the path before it (`"/home/me/my server.key"`), or after a space the shell escapes (`my\ server.key`).
 * `/api/${e.key}` and `/{e.key}` are none of them. It reads the usual forms, not every quoting a shell knows.
 */
function endsPath(text: string, start: number, length: number): boolean {
  const before = text.slice(Math.max(0, start - AROUND_CHARS), start).split('\n').at(-1)!;
  const after = text.slice(start + length, start + length + AROUND_CHARS).split('\n')[0]!;
  if (/\/\($|[\\/]\[$|[\\/]["'`][\w .-]*$|\$\([^()]*\)$|\\ $/.test(before)) return true;
  // Braces name files only as a list; around one word they put a value in a text.
  const braces = /[\\/]\{([^{}\s]*)$/.exec(before);
  if (braces && (braces[1]!.includes(',') || /^[^{}\s]*,/.test(after))) return true;
  if (/[\\/][^\s"'`()[\]{},;\\/]* ?(?:\([^()]*\)|\[[^[\]]*\])+$/.test(before)) return true;
  const quoted = /(["'`])([^"'`]*)$/.exec(before);
  if (!quoted || !/[\\/][\w.$~]/.test(quoted[2]!) || /[+=;<{]/.test(quoted[2]!)) return false;
  return /^[^"'`]*(["'`])/.exec(after)?.[1] === quoted[1];
}

type OutgoingRules = { commandPatterns: string[]; pathPatterns: string[] };
let exercised903 = false;

/**
 * The project's sensitive patterns applied to a post or a text file's content (decision 6): path patterns against
 * each word that could be a path, command patterns against each line. The first match in plain words, or null. A
 * word that only reads a property in code is not a path (issue #903), as in shell commands (#278, CODE_LIKE_WORD),
 * but narrower: what this lets through leaves the computer. A file's own name goes through sensitiveInName.
 */
export function sensitiveInText(text: string, rules: OutgoingRules): string | null {
  return sensitiveIn(text, rules, true);
}

/** The same for the name or path of a file that leaves: `server.key` is a file there, whatever it looks like. */
export function sensitiveInName(name: string, rules: OutgoingRules): string | null {
  return sensitiveIn(name, rules, false);
}

function sensitiveIn(text: string, rules: OutgoingRules, code: boolean): string | null {
  const words = [...text.matchAll(/[^\s"'`()<>[\]{},;]+/g)].map((m) => {
    // `items[0].key` and `first().env.PORT` go on from the bracket: with a name in its place they read as code.
    const goesOn = code && /[)\]]/.test(text[m.index - 1] ?? '') && m[0].length <= AROUND_CHARS
      && GOES_ON.test(m[0].replace(/[.:!?]+$/, '')) && !endsPath(text, m.index, m[0].length);
    return { shown: m[0], at: m.index, word: goesOn ? `x${m[0]}` : m[0] };
  });
  for (const p of rules.pathPatterns) {
    const re = new RegExp(p, 'i');
    const hit = words.find(({ shown, at, word }) => {
      const bare = word.replace(/[.:!?]+$/, '');
      if (!re.test(bare) && !re.test(word)) return false;
      if (!code || !readsProperty(bare, re) || endsPath(text, at, shown.length)) return true;
      if (!exercised903) {
        exercised903 = true;
        exercisedLine('EXERCISED #903 a property read in outgoing text not taken for a key file');
      }
      return false;
    });
    if (hit) return `"${hit.shown}" matches the sensitive path pattern /${p}/`;
  }
  const lines = text.split(/\r?\n/);
  for (const p of rules.commandPatterns) {
    const re = new RegExp(p, 'i');
    if (lines.some((l) => re.test(l))) return `a line matches the sensitive command pattern /${p}/`;
  }
  return null;
}
