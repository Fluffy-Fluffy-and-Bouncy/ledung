// Colour in sessions' messages (issue #537, docs/steps/chat-colours.md part 1): a remark plugin that turns the fixed
// notation into spans and boxes. Only the names in src/shared/chat-colours.ts are known; anything else stays text as
// written. Nothing a session writes becomes a class, a style, an attribute or a title: they all come from that table,
// and react-markdown still runs without raw HTML.
import { boxTitle, BOX_LINE, colourOf, openingPattern, questionRefPattern, questionRefPlain, type ChatColour } from '../../src/shared/chat-colours.ts';

/** The little of mdast this needs (react-markdown's tree). */
interface Node {
  type: string;
  value?: string;
  children?: Node[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
  position?: { start: { offset?: number }; end: { offset?: number } };
  /** For a text this plugin cut from a parsed one (no position of its own): which of its characters were escaped. */
  escaped?: Set<number>;
}

const text = (value: string): Node => ({ type: 'text', value });
/** value.slice(from, to) as a text that keeps knowing which of its characters were escaped (acceptance round 2). */
const piece = (value: string, escaped: Set<number>, from: number, to = value.length): Node => {
  const shifted = new Set<number>();
  for (const k of escaped) if (k >= from && k < to) shifted.add(k - from);
  return { type: 'text', value: value.slice(from, to), escaped: shifted };
};
const span = (className: string[], children: Node[], title?: string): Node => ({
  type: 'colour', data: { hName: 'span', hProperties: { className, ...(title ? { title } : {}) } }, children,
});
const marker = (c: ChatColour) => span(['c-mark'], [text(c.mark)], c.meaning);
const wrap = (hl: boolean, c: ChatColour, children: Node[]) => span([hl ? 'c-hl' : 'c-chip', `c-${c.name}`], [marker(c), ...children]);

/** Inline nodes that may sit between an opening and its closing: formatted words (`:ok[**merged**]`). */
const BETWEEN = new Set(['strong', 'emphasis', 'inlineCode', 'delete']);

/**
 * The indexes in a text node's value whose character was backslash-escaped in the source: the parser drops the
 * backslash, so `\:ok[x]` would otherwise look like `:ok[x]`. Found by walking the source beside the value; where they
 * can't be lined up (an unusual entity), the rest counts as not escaped.
 */
function escapedAt(node: Node, source: string): Set<number> {
  if (node.escaped) return node.escaped;
  const out = new Set<number>();
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  const value = node.value ?? '';
  if (start === undefined || end === undefined) return out;
  const raw = source.slice(start, end);
  if (raw === value) return out;
  for (let i = 0, j = 0; i < raw.length && j < value.length;) {
    // A value line after the first: the source line may start with a quote's "> " or a list's indent first.
    if (j > 0 && value[j - 1] === '\n' && raw[i - 1] === '\n') i += /^[ \t]*(?:>[ \t]?)*/.exec(raw.slice(i))![0].length;
    if (raw[i] === value[j]) { i++; j++; continue; }
    if (raw[i] === '\\' && raw[i + 1] === value[j]) { out.add(j); i += 2; j++; continue; }
    const entity = /^&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i.exec(raw.slice(i));
    if (entity) { i += entity[0].length; j++; continue; }
    if (/\s/.test(raw[i]!)) { i++; continue; } // other white space the parser left out
    break;
  }
  return out;
}

/** Whether a match's colon or bracket was escaped. */
const anyEscaped = (escaped: Set<number>, at: number[]) => at.some((i) => escaped.has(i));

/** No closing in this text yet: the words may go on after bold or code words. */
const OPEN = -1;
/** An opening bracket or a line break came first: not notation (no nesting, one line). */
const STOPPED = -2;

/** The closing `]` of words starting at `from`, skipping escaped brackets (`\]`, `\[`), or OPEN or STOPPED. */
function closeAt(value: string, from: number, escaped: Set<number>): number {
  for (let k = from; k < value.length; k++) {
    const ch = value[k];
    if (ch === '\n') return STOPPED;
    if ((ch === '[' || ch === ']') && escaped.has(k)) continue;
    if (ch === ']') return k;
    if (ch === '[') return STOPPED;
  }
  return OPEN;
}

/** Splits one text node at every whole `:name[words]` in it; null when there is none. */
function splitText(node: Node, source: string): Node[] | null {
  const value = node.value ?? '';
  if (!value.includes('[')) return null;
  const escaped = escapedAt(node, source);
  const parts: Node[] = [];
  let last = 0;
  const re = openingPattern();
  for (let m = re.exec(value); m; m = re.exec(value)) {
    const colon = m.index;
    const open = colon + m[0].length - 1;
    if (anyEscaped(escaped, [colon, open])) continue;
    const close = closeAt(value, open + 1, escaped);
    if (close <= open + 1) continue; // empty, unclosed here or stopped; an inner opening may still be whole
    if (colon > last) parts.push(piece(value, escaped, last, colon));
    parts.push(wrap(!!m[1], colourOf(m[2]!)!, [piece(value, escaped, open + 1, close)]));
    last = re.lastIndex = close + 1;
  }
  if (!parts.length) return null;
  if (last < value.length) parts.push(piece(value, escaped, last));
  return parts;
}

/**
 * An opening in children[i] whose words go on past the end of that text, through formatted words and plain words
 * between them (`:ok[**merged** into `main`]`), to a closing `]` in a later text sibling: the run is wrapped as one.
 * Returns the new children, or null when there is no such run.
 */
function joinRun(children: Node[], i: number, source: string): Node[] | null {
  const first = children[i]!;
  const value = first.value ?? '';
  const escaped = escapedAt(first, source);
  const re = openingPattern();
  let m: RegExpExecArray | null = null;
  for (let o = re.exec(value); o; o = re.exec(value)) {
    const open = o.index + o[0].length - 1;
    if (!anyEscaped(escaped, [o.index, open]) && closeAt(value, open + 1, escaped) === OPEN) { m = o; break; }
  }
  if (!m) return null;
  const colon = m.index;
  const start = colon + m[0].length;
  const inside: Node[] = start < value.length ? [piece(value, escaped, start)] : [];
  let formatted = false;
  for (let j = i + 1; j < children.length; j++) {
    const n = children[j]!;
    if (BETWEEN.has(n.type)) { inside.push(n); formatted = true; continue; }
    if (n.type !== 'text') return null;
    const v = n.value ?? '';
    const esc = escapedAt(n, source);
    const close = closeAt(v, 0, esc);
    if (close === STOPPED) return null;
    if (close === OPEN) { if (v) inside.push(n); continue; } // plain words between two formatted parts
    if (close > 0) inside.push(piece(v, esc, 0, close));
    if (!formatted) return null;
    return [
      ...children.slice(0, i), ...(colon ? [piece(value, escaped, 0, colon)] : []),
      wrap(!!m[1], colourOf(m[2]!)!, inside),
      // The rest keeps its escapes, so `:ok[b \] c]` after it stays as written (acceptance round 2).
      ...(close + 1 < v.length ? [piece(v, esc, close + 1)] : []), ...children.slice(j + 1),
    ];
  }
  return null;
}

/** Inline notation in a node's children, then in theirs. Code (`code`, `inlineCode`) has no children, so it is never touched. */
function inline(node: Node, source: string): void {
  if (!node.children || node.type === 'colour') return;
  let children = node.children;
  for (let i = 0; i < children.length; i++) {
    const c = children[i]!;
    if (c.type !== 'text') continue;
    const split = splitText(c, source);
    if (split) {
      children = [...children.slice(0, i), ...split, ...children.slice(i + 1)];
      // Look at the last part again: it may end in an opening whose closing comes after bold words.
      i += split.length - 2;
      continue;
    }
    const joined = joinRun(children, i, source);
    if (joined) {
      // The wrapped run is now at i (or i + 1 after the words before it); go on after it.
      const at = joined.findIndex((n, k) => k >= i && n.type === 'colour');
      children = joined;
      i = at;
    }
  }
  node.children = children;
  for (const c of children) inline(c, source);
}

/** A quote whose first line is `[!NOTE]` (GitHub's alerts) becomes a box with its fixed title; any other stays a quote. */
function box(node: Node, source: string): void {
  for (const c of node.children ?? []) box(c, source);
  if (node.type !== 'blockquote') return;
  const first = node.children?.[0];
  const t = first?.type === 'paragraph' ? first.children?.[0] : undefined;
  if (!first || t?.type !== 'text') return;
  const m = BOX_LINE.exec(t.value ?? '');
  const kind = m && boxTitle(m[1]!);
  const escaped = escapedAt(t, source);
  if (!m || !kind || escaped.has(0)) return;
  Object.assign(t, piece(t.value!, escaped, m[0].length));
  if (!t.value) first.children!.shift();
  if (!first.children!.length) node.children!.shift();
  node.data = { hName: 'div', hProperties: { className: ['c-box', `c-${kind.colour.name}`] } };
  node.children!.unshift({ type: 'paragraph', data: { hProperties: { className: ['c-box-title'] } }, children: [marker(kind.colour), text(kind.title)] });
}

/** The element a question link becomes; questionRef.ts draws it, and anything that doesn't know it shows its text. */
export const QUESTION_REF_TAG = 'ledung-q';

/** `:q[12]` in a text node, split out as a question link (issue #782); null when there is none. */
function splitQuestionRefs(node: Node, source: string): Node[] | null {
  const value = node.value ?? '';
  if (!value.includes(':q[')) return null;
  const escaped = escapedAt(node, source);
  const parts: Node[] = [];
  let last = 0;
  for (const m of value.matchAll(questionRefPattern())) {
    const colon = m.index;
    if (anyEscaped(escaped, [colon, colon + 2])) continue;
    if (colon > last) parts.push(piece(value, escaped, last, colon));
    const id = m[1]!.replace(/^0+(?=\d)/, '');
    // The text is what shows wherever the element isn't drawn as a link: plain, never a title (Done looks like 4).
    parts.push({ type: 'questionRef', data: { hName: QUESTION_REF_TAG, hProperties: { dataQ: id } }, children: [text(questionRefPlain(id))] });
    last = colon + m[0].length;
  }
  if (!parts.length) return null;
  if (last < value.length) parts.push(piece(value, escaped, last));
  return parts;
}

/** Question links in a node's children, then in theirs; not inside a link (no link in a link) or code. */
function questionRefs(node: Node, source: string): void {
  if (!node.children || node.type === 'link' || node.type === 'linkReference' || node.type === 'questionRef') return;
  node.children = node.children.flatMap((c) => (c.type === 'text' ? splitQuestionRefs(c, source) ?? [c] : [c]));
  for (const c of node.children) questionRefs(c, source);
}

/** The plugin, for react-markdown's remarkPlugins. */
export function remarkColours() {
  return (tree: Node, file: { value?: unknown }) => {
    const source = typeof file.value === 'string' ? file.value : '';
    box(tree, source);
    inline(tree, source);
    questionRefs(tree, source);
  };
}
