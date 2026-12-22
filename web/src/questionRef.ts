// A link to a question in a session's Markdown (issue #782, Simon 2026-12-22: "a manager can only refer to the question
// by name/question number, not actually link to it"). The remark plugin (colours.ts) turns `:q[12]` into an element
// holding "question #12"; this draws it as a chip with the question's number, short title and state, live from what the
// page knows, and a click opens it as a waiting line's Open does. One it can't show (unknown, or a locked project's
// seen from elsewhere) stays the plain text, with no title and no link. Plain .ts (createElement), so tests render it.
import { createContext, createElement as h, useContext, useEffect, type MouseEvent, type ReactNode } from 'react';
import type { QuestionInfo } from '../../src/shared/protocol.ts';
import { deskQuestion } from '../../src/shared/questions.ts';
import { plainColours, questionRefPlain, STATUS_COLOURS } from '../../src/shared/chat-colours.ts';

/** What the page gives every question link; none (a test, a page without it): links show as plain text. */
export interface QuestionRefs {
  /** The question as the page has it now; undefined: not loaded (yet), null: there is none to show. */
  get(id: number): QuestionInfo | null | undefined;
  /** Read a question the page hasn't loaded (an older one); once per number. */
  load(id: number): void;
  open(id: number): void;
  /** Whether a text written in `writer`'s session (unknown: undefined) may show this question (Done looks like 4). */
  visible(q: QuestionInfo, writer: string | undefined): boolean;
}

export const QuestionRefsContext = createContext<QuestionRefs | null>(null);
/** The session whose words a Markdown text is, for the lockdown check; set by Markdown. */
export const QuestionRefWriter = createContext<string | undefined>(undefined);

const MAX_TITLE = 60;
const cut = (t: string) => {
  const flat = plainColours(t).replace(/\s+/g, ' ').trim();
  return flat.length > MAX_TITLE ? `${flat.slice(0, MAX_TITLE - 1)}…` : flat;
};
const mark = (name: string) => STATUS_COLOURS.find((c) => c.name === name)!;

/** What a chip says and how it looks, from the question; pure, for the tests. */
export function questionChip(q: QuestionInfo): { colour: string; mark: string; meaning: string; label: string; state: string | null; title: string } {
  const title = deskQuestion(q).title;
  const state = q.status === 'open' ? null : q.status === 'withdrawn' ? 'withdrawn' : 'answered';
  const c = q.status === 'open' ? mark('warn') : q.status === 'answered' ? mark('ok') : mark('skip');
  return {
    colour: q.status === 'open' ? 'warn' : 'skip',
    mark: c.mark,
    meaning: q.status === 'open' ? 'open' : state!,
    label: `#${q.id} ${cut(title)}`,
    state,
    title: `Question #${q.id}: ${plainColours(title).replace(/\s+/g, ' ').trim()}${state ? ` (${state})` : ' (open)'}`,
  };
}

/** The element `ledung-q` (colours.ts): its number in data-q, its plain text as children. */
export function QuestionRef({ node, children }: { node?: { properties?: Record<string, unknown> }; children?: ReactNode }) {
  const refs = useContext(QuestionRefsContext);
  const writer = useContext(QuestionRefWriter);
  const id = Number(node?.properties?.dataQ);
  const ok = Number.isSafeInteger(id) && id > 0;
  const q = refs && ok ? refs.get(id) : null;
  useEffect(() => { if (refs && ok && q === undefined) refs.load(id); }, [refs, ok, id, q === undefined]);
  if (!refs || !q || !refs.visible(q, writer)) return h('span', { className: 'q-ref-plain' }, ok ? questionRefPlain(id) : children);
  const chip = questionChip(q);
  const onClick = (e: MouseEvent) => {
    // A plain click opens it here; Ctrl, ⌘, Shift or the middle button keep the browser's own (a new tab).
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    refs.open(id);
  };
  return h('a', { className: `c-chip q-ref c-${chip.colour}${chip.state ? ' q-ref-closed' : ''}`, href: `#/waiting/q/${id}`, title: chip.title, onClick },
    h('span', { className: 'c-mark', title: chip.meaning }, chip.mark),
    h('span', { className: 'q-ref-label' }, chip.label),
    chip.state && h('span', { className: 'q-ref-state' }, ` · ${chip.state}`));
}
