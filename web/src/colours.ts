// Colour in sessions' messages (issue #537, docs/steps/chat-colours.md part 1): a remark plugin that turns the fixed
// notation into spans and boxes. Only the names in src/shared/chat-colours.ts are known; anything else stays text as
// written. Nothing a session writes becomes a class, a style, an attribute or a title: they all come from that table,
// and react-markdown still runs without raw HTML.
import { boxTitle, BOX_LINE, colourOf, inlinePattern, openingPattern, type ChatColour } from '../../src/shared/chat-colours.ts';

/** The little of mdast this needs (react-markdown's tree). */
interface Node {
  type: string;
  value?: string;
  children?: Node[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
  position?: { start: { offset?: number }; end: { offset?: number } };
}

const text = (value: string): Node => ({ type: 'text', value });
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
  const out = new Set<number>();
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  const value = node.value ?? '';
  if (start === undefined || end === undefined) return out;
  const raw = source.slice(start, end);
  if (raw === value) return out;
  for (let i = 0, j = 0; i < raw.length && j < value.length;) {
    if (raw[i] === value[j]) { i++; j++; continue; }
    if (raw[i] === '\\' && raw[i + 1] === value[j]) { out.add(j); i += 2; j++; continue; }
    const entity = /^&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i.exec(raw.slice(i));
    if (entity) { i += entity[0].length; j++; continue; }
    if (/\s/.test(raw[i]!)) { i++; continue; } // a quote's "> " or a list's indent between the lines of the value
    break;
  }
  return out;
}

/** Whether a match's colon, bracket or closing bracket was escaped. */
const anyEscaped = (escaped: Set<number>, at: number[]) => at.some((i) => escaped.has(i));

/** Splits one text node at every whole `:name[words]` in it; null when there is none. */
function splitText(node: Node, source: string): Node[] | null {
  const value = node.value ?? '';
  if (!value.includes('[')) return null;
  const escaped = escapedAt(node, source);
  const parts: Node[] = [];
  let last = 0;
  for (const m of value.matchAll(inlinePattern())) {
    const colon = m.index;
    const open = colon + 1 + (m[1]?.length ?? 0) + m[2]!.length;
    if (anyEscaped(escaped, [colon, open, m.index + m[0].length - 1])) continue;
    if (colon > last) parts.push(text(value.slice(last, colon)));
    parts.push(wrap(!!m[1], colourOf(m[2]!)!, [text(m[3]!)]));
    last = m.index + m[0].length;
  }
  if (!parts.length) return null;
  if (last < value.length) parts.push(text(value.slice(last)));
  return parts;
}

/**
 * An opening at the end of children[i] whose closing `]` starts a later text sibling, with only formatted words
 * between: the run is wrapped as one. Returns the new children, or null when there is no such run.
 */
function joinRun(children: Node[], i: number, source: string): Node[] | null {
  const first = children[i]!;
  const m = openingPattern().exec(first.value ?? '');
  if (!m) return null;
  const colon = m.index;
  const open = colon + 1 + (m[1]?.length ?? 0) + m[2]!.length;
  if (anyEscaped(escapedAt(first, source), [colon, open])) return null;
  const inside: Node[] = m[3] ? [text(m[3])] : [];
  for (let j = i + 1; j < children.length; j++) {
    const n = children[j]!;
    if (BETWEEN.has(n.type)) { inside.push(n); continue; }
    if (n.type !== 'text') return null;
    const v = n.value ?? '';
    const close = v.search(/[[\]\n]/);
    if (close < 0 || v[close] !== ']' || escapedAt(n, source).has(close)) return null;
    if (close > 0) inside.push(text(v.slice(0, close)));
    if (!inside.length) return null;
    const before = (first.value ?? '').slice(0, colon);
    const after = v.slice(close + 1);
    return [
      ...children.slice(0, i), ...(before ? [text(before)] : []),
      wrap(!!m[1], colourOf(m[2]!)!, inside),
      ...(after ? [text(after)] : []), ...children.slice(j + 1),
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
  if (!m || !kind || escapedAt(t, source).has(0)) return;
  t.value = t.value!.slice(m[0].length);
  if (!t.value) first.children!.shift();
  if (!first.children!.length) node.children!.shift();
  node.data = { hName: 'div', hProperties: { className: ['c-box', `c-${kind.colour.name}`] } };
  node.children!.unshift({ type: 'paragraph', data: { hProperties: { className: ['c-box-title'] } }, children: [marker(kind.colour), text(kind.title)] });
}

/** The plugin, for react-markdown's remarkPlugins. */
export function remarkColours() {
  return (tree: Node, file: { value?: unknown }) => {
    const source = typeof file.value === 'string' ? file.value : '';
    box(tree, source);
    inline(tree, source);
  };
}
