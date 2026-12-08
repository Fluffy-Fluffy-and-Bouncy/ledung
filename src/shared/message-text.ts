// The text a stored message shows in the chat, part by part, for the conversation search (issue #446). The search
// matches this, not the stored JSON, so a hit is never a field name or a tool id. It follows the chat's own reading of a
// message (web/src/components/MessageList.tsx, toItems); test/search.test.ts holds the two together.
import type { StoredMessage } from './protocol.ts';

/** Who a part is from, as the search panel names it. */
export type TextWhere = 'you' | 'ledung' | 'reply' | 'subagent' | 'tool' | 'output' | 'event' | 'shell';

/** One place the conversation search found the term (issue #446). */
export interface SearchHit {
  messageId: number;
  at: number;
  where: TextWhere;
  /** A tool call's tool name. */
  tool?: string;
  /** Drawn only with Show tool calls on: the jump switches it on. */
  technical: boolean;
  snippet: string;
  match: [number, number];
}

/** One answer of the search route; the page asks on with `next`. */
export interface SearchAnswer {
  hits: SearchHit[];
  /** Go on with `before` = this; null: the whole conversation is searched. */
  next: number | null;
  /** Messages scanned by this answer, and how many the session has. */
  scanned: number;
  of: number;
  /** A tool result scanned was stored cut (src/store/trim.ts): older tool output is kept only in part. */
  cut: boolean;
  /** The longest the scan held the server in one go, in ms (the PR states it, Done looks like 7). */
  longestHoldMs: number;
}

export interface TextPart {
  where: TextWhere;
  text: string;
  /** A tool call's or prompt's tool name. */
  tool?: string;
  /** Drawn only with Show tool calls on (a tool call, its output, a subagent's words). */
  technical: boolean;
}

/** The string leaves of a tool's input, keys left out: what a person would type to find the call. */
function leaves(v: unknown, out: string[]): void {
  if (typeof v === 'string') out.push(v);
  else if (typeof v === 'number' || typeof v === 'boolean') out.push(String(v));
  else if (Array.isArray(v)) for (const x of v) leaves(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) leaves(x, out);
}

/** A tool result's text as the chat shows it, without the "[image]" stand-ins. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : '')).filter(Boolean).join('\n');
  return '';
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * The parts of `m` the search looks in. `tools`: also tool calls, their output, prompts and subagents' words (the
 * panel's "Also tool calls and output"). Left out always: images, a question card (its text is the question's, not the
 * message's), Waiting for you lines, the Helper's cards, decisions and Ledung's technical notes.
 */
export function messageText(m: StoredMessage, tools: boolean): TextPart[] {
  const parts: TextPart[] = [];
  const add = (where: TextWhere, text: string, technical = false, tool?: string) => {
    if (!text.trim() || (technical && !tools)) return;
    parts.push({ where, text, technical, ...(tool !== undefined ? { tool } : {}) });
  };
  const d = m.data ?? {};
  switch (m.kind) {
    case 'user': {
      const byLedung = d.from === 'ledung' || !!d.answerTo;
      add(byLedung ? 'ledung' : 'you', str(d.text));
      add('ledung', str(d.context));
      break;
    }
    case 'event':
      add('event', str(d.text));
      break;
    case 'shell':
      add('shell', [str(d.command), str(d.stdout), str(d.stderr)].filter(Boolean).join('\n'));
      break;
    case 'reply':
      add('reply', str(d.text));
      break;
    case 'permission': {
      const input: string[] = [];
      leaves(d.input, input);
      add('tool', [str(d.toolName), ...input].join('\n'), true, str(d.toolName));
      break;
    }
    case 'sdk': {
      const sub = d.parent_tool_use_id != null;
      const content = Array.isArray(d.message?.content) ? d.message.content : [];
      if (d.type === 'assistant') {
        for (const b of content) {
          if (b?.type === 'text') add(sub ? 'subagent' : 'reply', str(b.text), sub);
          else if (b?.type === 'tool_use') {
            const input: string[] = [];
            leaves(b.input, input);
            add('tool', [str(b.name), ...input].join('\n'), true, str(b.name));
          }
        }
      } else if (d.type === 'user') {
        for (const b of content) if (b?.type === 'tool_result') add('output', resultText(b.content), true);
      }
      break;
    }
  }
  return parts;
}

/** The term as the stored JSON writes it, lower case: what SQLite's first pass looks for (issue #446). */
export function jsonNeedle(term: string): string {
  return JSON.stringify(term.toLowerCase()).slice(1, -1);
}

/** SQLite's lower() folds ASCII letters only: a term with any other character can't be pre-filtered by it. */
export const asciiOnly = (term: string): boolean => /^[\x00-\x7f]*$/.test(term);

/**
 * Where `term` first occurs in `text`, letter case aside: [start, length] in `text`'s own characters, or null. Lower
 * case can change a string's length ("İ"), so positions are mapped back when it does.
 */
export function findFolded(text: string, term: string): [number, number] | null {
  const needle = term.toLowerCase();
  const lower = text.toLowerCase();
  if (lower.length === text.length) {
    const at = lower.indexOf(needle);
    return at < 0 ? null : [at, needle.length];
  }
  // Characters whose lower case is longer: build the lowered text with each position's source index.
  let folded = '';
  const from: number[] = [];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const lo = ch.toLowerCase();
    for (let k = 0; k < lo.length; k++) from.push(i);
    folded += lo;
    i += ch.length;
  }
  from.push(text.length);
  const at = folded.indexOf(needle);
  if (at < 0) return null;
  const start = from[at]!;
  const endFolded = at + needle.length;
  // The end: the first source position at or past the folded end.
  let end = from[endFolded] ?? text.length;
  if (endFolded > 0 && from[endFolded - 1] === end) end = Math.min(text.length, end + 1);
  return [start, end - start];
}

/** About how many characters of text a hit shows round its match. */
const BEFORE = 80, AFTER = 140;

/**
 * One or two lines of `text` round a match at [start, length]: whitespace runs made one space, cut at about 200
 * characters with "…" where it was cut. `match` is the term's place in the snippet.
 */
export function snippetOf(text: string, start: number, length: number): { snippet: string; match: [number, number] } {
  const squash = (s: string) => s.replace(/\s+/g, ' ');
  const from = Math.max(0, start - BEFORE), to = Math.min(text.length, start + length + AFTER);
  const head = (from > 0 ? '…' : '') + squash(text.slice(from, start)).trimStart();
  const hit = squash(text.slice(start, start + length));
  const tail = squash(text.slice(start + length, to)).trimEnd() + (to < text.length ? '…' : '');
  return { snippet: head + hit + tail, match: [head.length, hit.length] };
}
