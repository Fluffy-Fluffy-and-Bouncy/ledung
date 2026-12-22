// Question links (issue #782): `:q[N]` in a session's Markdown becomes a chip that opens the question; the parser, the
// plain-text form, the chip for each state, the unknown and locked cases, and the instruction line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { QUESTION_REF_TAG, remarkColours } from '../web/src/colours.ts';
import { QuestionRef, QuestionRefsContext, QuestionRefWriter, type QuestionRefs } from '../web/src/questionRef.ts';
import { canShow } from '../web/src/useQuestionRefs.ts';
import { plainColours, questionRefInstruction } from '../src/shared/chat-colours.ts';
import { instructions, type ToolHandlers } from '../src/sessions/tools.ts';
import type { QuestionInfo } from '../src/shared/protocol.ts';
import os from 'node:os';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { parseConfig } from '../src/config.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const COMPONENTS = { [QUESTION_REF_TAG]: QuestionRef } as Components;
const md = (text: string) => createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, remarkColours], components: COMPONENTS }, text);
const bare = (text: string) => renderToStaticMarkup(md(text));
/** Rendered as the page does: with what the page knows, in a text written by `writer`. */
const page = (text: string, refs: QuestionRefs, writer?: string) =>
  renderToStaticMarkup(createElement(QuestionRefsContext.Provider, { value: refs }, createElement(QuestionRefWriter.Provider, { value: writer }, md(text) as ReactNode)));

const question = (id: number, over: Partial<QuestionInfo> = {}): QuestionInfo => ({
  id, sessionId: 's-open', askedAt: 1, question: 'Which layout?', options: null, addressedTo: 'user', status: 'open', answer: null, answeredAt: null,
  answeredBy: null, aboutQuestion: null, forwardedFrom: null, aboutRequest: null, shots: null, deliveredAt: null, withdrawnReason: null,
  details: { title: 'Pick the sidebar layout' }, ...over,
} as QuestionInfo);

/** The page's lookups over a fixed list: sessions s-open (project open) and s-locked, s-locked-2 (project island, locked). */
function refs(list: QuestionInfo[], opened: number[] = []): QuestionRefs {
  const project: Record<string, string> = { 's-open': 'open', 's-locked': 'island', 's-locked-2': 'island' };
  return {
    get: (id) => list.find((q) => q.id === id) ?? null,
    load: () => {},
    open: (id) => opened.push(id),
    visible: (q, writer) => canShow(q, writer, (id) => project[id], (name) => name === 'island'),
  };
}

test('the parser: :q[N] where the colon starts a word, not escaped, not in code or a link', () => {
  assert.equal(bare('Look at :q[12] first.'), `<p>Look at <span class="q-ref-plain">question #12</span> first.</p>`);
  // Escaped, in code, glued to a word, empty or not a number: stays as written.
  assert.equal(bare('\\:q[12] `:q[3]` a:q[4] :q[] :q[x1] ::q[5]'), '<p>:q[12] <code>:q[3]</code> a:q[4] :q[] :q[x1] ::q[5]</p>');
  assert.equal(bare('[see :q[7]](https://example.com)'), '<p><a href="https://example.com">see :q[7]</a></p>');
  // Next to each other, beside colour chips, in a list, a table and a box; leading zeros dropped.
  assert.match(bare(':q[5]:q[006] and :ok[done]'), /question #5<\/span><span class="q-ref-plain">question #6<\/span> and <span class="c-chip c-ok">/);
  assert.match(bare('- :q[1]\n\n| a |\n|---|\n| :q[2] |\n\n> [!NOTE]\n> :q[3]'), /<li><span class="q-ref-plain">question #1.*<td><span class="q-ref-plain">question #2.*c-box.*question #3/s);
});

test('#N on its own is untouched (Done looks like 5)', () => {
  assert.equal(bare('Ticket #12 and PR #13'), '<p>Ticket #12 and PR #13</p>');
});

test('the plain-text form says "question #N"; in code it stays as written', () => {
  assert.equal(plainColours('Look at :q[12] and :ok[done]'), 'Look at question #12 and ✓ done');
  assert.equal(plainColours('`:q[12]` \\:q[3]'), '`:q[12]` \\:q[3]');
});

test('an open question: a chip with its number, title and the attention look, linking to it (Done looks like 1, 2)', () => {
  const out = page('Look at :q[12] first, it is important.', refs([question(12)]), 's-open');
  assert.equal(out, '<p>Look at <a class="c-chip q-ref c-warn" href="#/waiting/q/12" title="Question #12: Pick the sidebar layout (open)">'
    + '<span class="c-mark" title="open">!</span><span class="q-ref-label">#12 Pick the sidebar layout</span></a> first, it is important.</p>');
});

test('answered and withdrawn: muted, saying so (Done looks like 2)', () => {
  const answered = page(':q[12]', refs([question(12, { status: 'answered', answer: 'A', answeredAt: 2, answeredBy: 'user' })]));
  assert.match(answered, /class="c-chip q-ref c-skip q-ref-closed".*<span class="c-mark" title="answered">✓<\/span>.*#12 Pick the sidebar layout.*<span class="q-ref-state"> · answered<\/span>/);
  const withdrawn = page(':q[12]', refs([question(12, { status: 'withdrawn', answeredAt: 2 })]));
  assert.match(withdrawn, /c-skip q-ref-closed.*title="withdrawn">–<\/span>.*· withdrawn/);
});

test('a long title is cut short; the chip keeps colour notation in the title out', () => {
  const long = question(4, { details: { title: `:ok[Ready] ${'word '.repeat(30)}` } });
  const out = page(':q[4]', refs([long]));
  const label = /<span class="q-ref-label">([^<]*)<\/span>/.exec(out)![1]!;
  assert.ok(label.startsWith('#4 ✓ Ready word') && label.endsWith('…') && label.length <= 64, label);
});

test('unknown, or a locked project seen from elsewhere: plain "question #N", no title, no link (Done looks like 4)', () => {
  const list = [question(12), question(30, { sessionId: 's-locked', details: { title: 'Secret island plan' } })];
  for (const [text, writer] of [[':q[99]', 's-open'], [':q[30]', 's-open'], [':q[30]', undefined]] as const) {
    const out = page(text, refs(list), writer);
    assert.equal(out, `<p><span class="q-ref-plain">question #${text.slice(3, -1)}</span></p>`, `${text} from ${writer}`);
    assert.ok(!out.includes('Secret') && !out.includes('href'));
  }
  // In its own project's texts, a locked project's question links as any other.
  assert.match(page(':q[30]', refs(list), 's-locked-2'), /<a class="c-chip q-ref c-warn" href="#\/waiting\/q\/30".*Secret island plan/);
  // With nothing to look it up in (a text outside the page's provider): plain.
  assert.equal(bare(':q[12]'), '<p><span class="q-ref-plain">question #12</span></p>');
});

test('canShow: a locked project is held back from other projects; an unknown project fails closed', () => {
  const projectOf = (id: string) => ({ a: 'one', b: 'island', c: 'island' } as Record<string, string>)[id];
  const locked = (p: string) => p === 'island';
  assert.equal(canShow(question(1, { sessionId: 'a' }), undefined, projectOf, locked), true);
  assert.equal(canShow(question(1, { sessionId: 'b' }), 'a', projectOf, locked), false);
  assert.equal(canShow(question(1, { sessionId: 'b' }), undefined, projectOf, locked), false);
  assert.equal(canShow(question(1, { sessionId: 'b' }), 'c', projectOf, locked), true);
  // A session the page doesn't have: the project the server sent with the question decides (code review of PR #783, finding 1).
  assert.equal(canShow(question(1, { sessionId: 'old', project: 'island' }), 'a', projectOf, locked), false);
  assert.equal(canShow(question(1, { sessionId: 'old', project: 'island' }), 'c', projectOf, locked), true);
  assert.equal(canShow(question(1, { sessionId: 'old', project: 'one' }), 'a', projectOf, locked), true);
  // Neither the page nor the server knows it: plain, never the title.
  assert.equal(canShow(question(1, { sessionId: 'gone' }), 'a', projectOf, locked), false);
  assert.equal(canShow(question(1, { sessionId: 'gone', project: null }), 'a', projectOf, locked), false);
});

test('an old question of a locked project, its session archived and not on the page, shows no title in another project (review finding 1)', () => {
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ userName: 'Simon', projects: [
    { name: 'one', runner: 'local', path: os.tmpdir() }, { name: 'island', runner: 'local', path: os.tmpdir() },
  ] }), store, () => {}));
  store.createSession({ id: 'old-island', project: 'island', runner: 'local', title: 'old', parentId: null, permissionMode: 'default' });
  store.updateSession('old-island', { archivedAt: 1 });
  const asked = store.createQuestion({ sessionId: 'old-island', question: 'Secret island plan?', options: null, addressedTo: 'user' });
  store.answerQuestion(asked.id, 'yes', 'user');
  // What the page's link reads (GET /api/questions/:id) carries the asking session's project.
  const read = manager.question(asked.id);
  assert.equal(read.project, 'island');
  // The page knows only sessions in project one (and a live island one); the old session is not among them.
  const project: Record<string, string> = { 's-one': 'one', 's-island': 'island' };
  const lookups: QuestionRefs = {
    get: (id) => (id === asked.id ? read : null), load: () => {}, open: () => {},
    visible: (q, writer) => canShow(q, writer, (id) => project[id], (name) => name === 'island'),
  };
  const elsewhere = page(`:q[${asked.id}]`, lookups, 's-one');
  assert.equal(elsewhere, `<p><span class="q-ref-plain">question #${asked.id}</span></p>`);
  assert.ok(!elsewhere.includes('Secret'));
  // Read without the project (an older server, or the session row gone): still plain.
  assert.ok(!page(`:q[${asked.id}]`, { ...lookups, get: () => ({ ...read, project: null }) }, 's-one').includes('Secret'));
  // In island's own texts it links as any other.
  assert.match(page(`:q[${asked.id}]`, lookups, 's-island'), /class="c-chip q-ref c-skip q-ref-closed".*Secret island plan/);
});

test('Ledung tells managers and chats about :q[N], with colours on or off (Done looks like 6)', () => {
  const line = questionRefInstruction('Simon');
  assert.equal(line, 'Write :q[N] to link Simon to question N; #N stays a ticket.');
  const handlers = (colours?: boolean, role: 'session' | 'manager' = 'session'): ToolHandlers => ({
    userName: 'Simon', role, asksWhom: role === 'manager' ? 'Simon' : 'your manager', colours,
    ask: () => { throw new Error('not called'); }, withdraw: () => '',
  } as unknown as ToolHandlers);
  // A chat talks to the person (it asks Simon); a managed session writes to its manager, and its room is used up (#32).
  const chat = { ...handlers(), asksWhom: 'Simon' } as ToolHandlers;
  for (const h of [chat, { ...chat, colours: false }, handlers(undefined, 'manager'), handlers(false, 'manager')]) assert.ok(instructions(h).includes(line));
  assert.ok(!instructions(handlers()).includes(':q['));
});
