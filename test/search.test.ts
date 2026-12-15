// Issue #446: search a whole session's conversation. The server scans the session's stored messages on demand; the text
// it matches is the text the chat draws; a hit's jump loads the conversation back to it and lands on its item.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { RESULT_LIMIT } from '../src/store/trim.ts';
import { checkTerm, MAX_HITS, searchSession, SLICE, TIME_BUDGET_MS } from '../src/sessions/search.ts';
import { findFolded, messageText, type SearchAnswer } from '../src/shared/message-text.ts';
import type { StoredMessage } from '../src/shared/protocol.ts';
import { OpenSession } from '../web/src/openSession.ts';
import { PAGE } from '../web/src/catchUp.ts';
import { progressLine, SearchRun, type SearchView } from '../web/src/chatSearch.ts';
import { focusedItem, messageFromHash, messageHash } from '../web/src/conversation.ts';
import { isSearchKey, isToolCallsKey } from '../web/src/sessionMenu.ts';
import { removeTemp } from './temp.ts';

const assistant = (content: unknown[], parent: string | null = null) =>
  ({ type: 'assistant', parent_tool_use_id: parent, message: { id: `m${Math.random()}`, model: 'claude-haiku-5-5', content, usage: { input_tokens: 1, output_tokens: 1 } } });
const toolResult = (id: string, content: unknown) =>
  ({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } });

function newStore(): Store {
  const store = new Store(openDatabase(':memory:'));
  for (const id of ['s', 'other']) store.createSession({ id, project: 'p', runner: 'local', title: id, parentId: null, permissionMode: 'default' });
  return store;
}

/** One message of every kind the search reads, each with its own word, and the word each kind is found by. */
function everyKind(store: Store) {
  let seq = 0;
  const host = (data: unknown) => store.addHostLine('s', ++seq, Date.now(), data)!;
  const ids: Record<string, number> = {};
  ids.you = store.addMessage('s', 'user', { text: 'my wordyou here' }).id;
  ids.ledung = store.addMessage('s', 'user', { text: 'delivered wordledung', from: 'ledung', context: 'attached wordcontext' }).id;
  ids.event = store.addMessage('s', 'event', { text: 'an wordevent happened' }).id;
  ids.shell = store.addMessage('s', 'shell', { command: 'echo wordshellcmd', shell: 'bash', cwd: '/x', stdout: 'wordshellout', stderr: '', exitCode: 0, cut: null, truncated: false, durationMs: 1, sentToClaude: true }).id;
  ids.reply = host(assistant([{ type: 'text', text: 'the wordreply text' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'run wordtoolinput' } }])).id;
  ids.output = host(toolResult('t1', 'printed wordoutput')).id;
  ids.subagent = host(assistant([{ type: 'text', text: 'a wordsubagent says' }], 't1')).id;
  ids.permission = store.addMessage('s', 'permission', { permissionId: 'p1', toolName: 'Write', input: { file_path: 'wordpermission.txt' } }).id;
  ids.helper = store.addMessage('s', 'reply', { text: 'the wordhelper answer', card: null }).id;
  return ids;
}

const ALWAYS = ['wordyou', 'wordledung', 'wordcontext', 'wordevent', 'wordshellcmd', 'wordshellout', 'wordreply', 'wordhelper'];
const TOOLS = ['wordtoolinput', 'wordoutput', 'wordsubagent', 'wordpermission'];

test('the text searched is the text a message shows: the technical parts only with tools, never a field name', () => {
  const store = newStore();
  everyKind(store);
  const all = store.listMessages('s');
  const words = (tools: boolean) => all.flatMap((m) => messageText(m, tools)).map((p) => p.text).join('\n');
  for (const w of ALWAYS) assert.ok(words(false).includes(w), `${w} without tools`);
  for (const w of TOOLS) {
    assert.ok(!words(false).includes(w), `${w} not without tools`);
    assert.ok(words(true).includes(w), `${w} with tools`);
  }
  // A stored field name and a tool id are in the JSON, not in the text shown.
  for (const w of ['parent_tool_use_id', 'tool_use_id', 't1']) assert.ok(!words(true).split(/\W+/).includes(w), w);
});

test('the search finds each kind, newest first, only in the session asked, and the tools box adds the technical ones', async () => {
  const store = newStore();
  const ids = everyKind(store);
  store.addMessage('other', 'user', { text: 'wordyou in another session' });
  const find = async (q: string, tools: boolean) => (await searchSession(store, 's', q, { tools })).hits;
  for (const w of ALWAYS) {
    const hits = await find(w, false);
    assert.equal(hits.length, 1, w);
  }
  for (const w of TOOLS) {
    assert.deepEqual(await find(w, false), [], `${w} without tools`);
    const [hit] = await find(w, true);
    assert.ok(hit, `${w} with tools`);
    assert.equal(hit.technical, true, w);
  }
  // Where each hit is, and the message it jumps to: a tool's output jumps to the output's own message.
  const at = async (w: string) => (await find(w, true))[0]!;
  assert.deepEqual([(await at('wordyou')).where, (await at('wordyou')).messageId], ['you', ids.you]);
  assert.equal((await at('wordledung')).where, 'ledung');
  assert.equal((await at('wordcontext')).where, 'ledung');
  assert.equal((await at('wordshellout')).where, 'shell');
  assert.deepEqual([(await at('wordtoolinput')).where, (await at('wordtoolinput')).tool], ['tool', 'Bash']);
  assert.deepEqual([(await at('wordoutput')).where, (await at('wordoutput')).messageId], ['output', ids.output]);
  assert.equal((await at('wordsubagent')).where, 'subagent');
  assert.deepEqual([(await at('wordpermission')).where, (await at('wordpermission')).tool], ['tool', 'Write']);
  // A term in every message: newest first, one hit per part it is in.
  const every = await find('word', true);
  const order = every.map((h) => h.messageId);
  assert.deepEqual(order, [...order].sort((a, b) => b - a));
  assert.equal(every.length, ALWAYS.length + TOOLS.length - 1, 'the shell command and its output are one part');
  // A field name of the stored JSON is no hit, though SQLite's first pass picks the rows that hold it.
  assert.deepEqual(await find('parent_tool_use_id', true), []);
  // Nothing of the other session, though it holds the word.
  assert.ok(every.every((h) => Object.values(ids).includes(h.messageId)));
});

test('a term with a quote, a backslash or a capital beyond ASCII is found, letter case aside, and marked where it is', async () => {
  const store = newStore();
  const quote = store.addMessage('s', 'user', { text: 'She said "Hi there" twice' }).id;
  const slash = store.addMessage('s', 'user', { text: 'open C:\\Users\\Ada\\notes.txt now' }).id;
  const nordic = store.addMessage('s', 'user', { text: 'ÅSA ÄR HÄR idag' }).id;
  store.addMessage('s', 'user', { text: 'nothing to see' });
  const cases: [string, number][] = [['"hi there"', quote], ['c:\\users\\ada', slash], ['åsa är', nordic], ['Åsa', nordic], ['HÄR', nordic]];
  for (const [q, id] of cases) {
    const { hits } = await searchSession(store, 's', q, { tools: false });
    assert.deepEqual(hits.map((h) => h.messageId), [id], q);
    const h = hits[0]!;
    assert.equal(h.snippet.slice(h.match[0], h.match[0] + h.match[1]).toLowerCase(), q.toLowerCase(), q);
  }
  // A capital whose lower case is longer ("İ" is two characters lowered) still marks the right characters: the
  // source's "İstanbul", from index 1, 8 characters.
  assert.deepEqual(findFolded('xİstanbul', 'i̇stanbul'), [1, 8]);
  assert.equal(findFolded('abc', 'zz'), null);
});

test('an answer stops at 50 hits and goes on from `next` until the whole conversation is searched', async () => {
  const store = newStore();
  const ids: number[] = [];
  for (let i = 0; i < 130; i++) {
    ids.push(store.addMessage('s', 'event', { text: `needle ${i}` }).id);
    store.addMessage('s', 'event', { text: `hay ${i}` });
  }
  const seen: number[] = [];
  let before: number | null = null, answers = 0;
  for (;;) {
    const a: SearchAnswer = await searchSession(store, 's', 'needle', { tools: false, before });
    answers++;
    assert.ok(a.hits.length <= MAX_HITS);
    assert.equal(a.of, 260);
    seen.push(...a.hits.map((h) => h.messageId));
    if (a.next === null) break;
    before = a.next;
  }
  assert.equal(answers, 3);
  assert.deepEqual(seen, [...ids].reverse(), 'every hit once, newest first');
});

test('a long conversation is scanned in slices within the time budget, handing back where it got to', async () => {
  const store = newStore();
  for (let i = 0; i < SLICE * 2 + 500; i++) store.addMessage('s', 'event', { text: i === 3 ? 'the oldest find' : `line ${i}` });
  // A clock that moves past the budget with every slice: each answer scans one slice.
  let t = 0;
  const now = () => (t += TIME_BUDGET_MS);
  const answers: SearchAnswer[] = [];
  let before: number | null = null;
  do {
    const a = await searchSession(store, 's', 'oldest find', { tools: false, before, now });
    answers.push(a);
    before = a.next;
  } while (before !== null);
  assert.deepEqual(answers.map((a) => a.scanned), [SLICE, SLICE, 500]);
  assert.deepEqual(answers.map((a) => a.hits.length), [0, 0, 1]);
  assert.ok(answers.every((a) => typeof a.longestHoldMs === 'number'));
  // The page's line while it runs, and once it is done.
  const v: SearchView = { term: 'x', tools: false, hits: [], scanned: SLICE, of: SLICE * 2 + 500, cut: false, running: true, next: 1, error: null };
  assert.equal(progressLine(v), 'Searching… 2,000 of 4,500 messages');
  assert.equal(progressLine({ ...v, running: false, next: null, scanned: 4500 }), 'No matches in this conversation');
});

test('a stored cut tool result is said, with the tools box only', async () => {
  const store = newStore();
  store.addHostLine('s', 1, 1, assistant([{ type: 'tool_use', id: 'big', name: 'Bash', input: { command: 'cat log' } }]));
  store.addHostLine('s', 2, 2, toolResult('big', 'y'.repeat(RESULT_LIMIT + 10)));
  store.addMessage('s', 'event', { text: 'found here' });
  assert.equal((await searchSession(store, 's', 'found', { tools: true })).cut, true);
  assert.equal((await searchSession(store, 's', 'found', { tools: false })).cut, false);
  // A session with nothing cut says nothing.
  const clean = newStore();
  clean.addHostLine('s', 1, 1, toolResult('t', 'short'));
  assert.equal((await searchSession(clean, 's', 'short', { tools: true })).cut, false);
});

test('a term is 2 to 200 characters', () => {
  assert.throws(() => checkTerm(null), /at least 2/);
  assert.throws(() => checkTerm(' a '), /at least 2/);
  assert.throws(() => checkTerm('a'.repeat(201)), /at most 200/);
  assert.equal(checkTerm('ab'), 'ab');
  assert.equal(checkTerm('a'.repeat(200)).length, 200);
});

test('listMessages from a message up to another, and the count between them', () => {
  const store = newStore();
  const ids = Array.from({ length: 30 }, (_, i) => store.addMessage('s', 'event', { text: `e${i}` }).id);
  store.addMessage('other', 'event', { text: 'not this one' });
  assert.deepEqual(store.listMessages('s', { fromId: ids[5], beforeId: ids[20] }).map((m) => m.id), ids.slice(5, 20));
  // The newest `limit` of the range, oldest first, so a long one is asked again before its oldest.
  assert.deepEqual(store.listMessages('s', { fromId: ids[5], beforeId: ids[20], limit: 4 }).map((m) => m.id), ids.slice(16, 20));
  assert.equal(store.countMessages('s', { fromId: ids[5], beforeId: ids[20] }), 15);
  assert.equal(store.countMessages('s'), 30);
  assert.equal(store.countMessages('other'), 1);
});

const stored = (id: number): StoredMessage => ({ id, sessionId: 's', at: id, kind: 'event', data: { text: `e${id}` } });

test('a jump to a far message loads back to it in one redraw, a page before it with it, and keeps one unbroken stretch', async () => {
  const all = Array.from({ length: 12000 }, (_, i) => stored(i + 1));
  const ranges: [number, number][] = [];
  const views: number[][] = [];
  const open = new OpenSession({
    send: () => {},
    messages: async () => all.slice(-PAGE),
    messagesBefore: async (_s, before) => all.filter((m) => m.id < before).slice(-PAGE),
    messagesFrom: async (_s, before, from) => {
      ranges.push([from, before]);
      return all.filter((m) => m.id >= from && m.id < before).slice(-5000);
    },
    messagesAfter: async () => [],
    waitingLines: async () => [],
    changed: (v) => views.push(v.messages.map((m) => m.id)),
  });
  open.open('s');
  await new Promise((r) => setTimeout(r, 0));
  const before = views.length;
  assert.equal(views.at(-1)![0], 11501);
  assert.equal(await open.loadBackTo(1000), true);
  // Asked in answers of at most 5000, newest first, until the target was in.
  assert.deepEqual(ranges, [[1000, 11501], [1000, 6501], [1000, 1501]]);
  assert.equal(views.length - before, 1, 'one redraw');
  const shown = views.at(-1)!;
  assert.equal(shown[0], 500, 'a page before the target');
  assert.deepEqual(shown, Array.from({ length: 12000 - 499 }, (_, i) => i + 500), 'one unbroken stretch');
  // Already loaded: nothing is asked.
  assert.equal(await open.loadBackTo(600), true);
  assert.equal(ranges.length, 3);
});

test('loads of earlier messages that overlap (a second hit, Load earlier) show every message once (self-check of #446)', async () => {
  const all = Array.from({ length: 3000 }, (_, i) => stored(i + 1));
  // Every read answers a little later, so all three loads are asked before any answer is back.
  const slow = <T>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), 5));
  const views: number[][] = [];
  const open = new OpenSession({
    send: () => {},
    messages: async () => all.slice(-PAGE),
    messagesBefore: (_s, before) => slow(all.filter((m) => m.id < before).slice(-PAGE)),
    messagesFrom: (_s, before, from) => slow(all.filter((m) => m.id >= from && m.id < before).slice(-5000)),
    messagesAfter: async () => [],
    waitingLines: async () => [],
    changed: (v) => views.push(v.messages.map((m) => m.id)),
  });
  open.open('s');
  await new Promise((r) => setTimeout(r, 0));
  // Two far jumps and a Load earlier, all asked before any answer is back.
  await Promise.all([open.loadBackTo(1500), open.loadEarlier(), open.loadBackTo(1200)]);
  const shown = views.at(-1)!;
  assert.equal(new Set(shown).size, shown.length, 'no message twice');
  assert.deepEqual(shown, [...shown].sort((a, b) => a - b), 'in order');
  assert.equal(shown.at(-1), 3000);
  // Back past the last target with a page before it: 1200 − 500 = 700 at the latest.
  assert.ok(shown[0]! <= 700, `starts at ${shown[0]}`);
  assert.deepEqual(shown, Array.from({ length: 3001 - shown[0]! }, (_, i) => i + shown[0]!), 'one unbroken stretch');
});

test('a new term drops the old answers, even one still on its way; the run asks on with next by itself', async () => {
  const waiting: Array<() => void> = [];
  const asked: string[] = [];
  const views: SearchView[] = [];
  const answer = (hits: number[], next: number | null): SearchAnswer =>
    ({ hits: hits.map((id) => ({ messageId: id, at: id, where: 'you', technical: false, snippet: 'x', match: [0, 1] })), next, scanned: 10, of: 30, cut: false, longestHoldMs: 1 });
  const run = new SearchRun(async (q, _tools, before) => {
    asked.push(`${q}@${before}`);
    if (q === 'old') await new Promise<void>((r) => waiting.push(r));
    return q === 'old' ? answer([99], null) : before === null ? answer([30, 25], 20) : before === 20 ? answer([15], 10) : answer([5], null);
  }, (v) => views.push(v));
  const old = run.start('old', false);
  const fresh = run.start('new', false);
  await fresh;
  waiting.forEach((r) => r());
  await old;
  const last = views.at(-1)!;
  assert.deepEqual(last.hits.map((h) => h.messageId), [30, 25, 15, 5]);
  assert.equal(last.term, 'new');
  assert.equal(last.running, false);
  assert.equal(last.scanned, 30);
  assert.deepEqual(asked, ['old@null', 'new@null', 'new@20', 'new@10']);
  assert.ok(!views.some((v) => v.term === 'new' && v.hits.some((h) => h.messageId === 99)), 'the old answer is not shown');
  // The old term's answer did arrive and was dropped: it would have shown 99 under "old".
  assert.ok(!views.some((v) => v.hits.some((h) => h.messageId === 99)));
  assert.equal(asked.filter((a) => a.startsWith('old')).length, 1, 'the old one was asked');
  // Under two characters: no ask, no hits.
  await run.start('n', false);
  assert.equal(asked.length, 4);
  assert.deepEqual(views.at(-1)!.hits, []);
});

test('the address of a hit in a tool call, the item a jump lands on, and the search key', () => {
  assert.equal(messageHash('abc-1', 42, true), '#/s/abc-1/m/42/t');
  assert.deepEqual(messageFromHash('#/s/abc-1/m/42/t'), { sessionId: 'abc-1', messageId: 42, tool: true });
  assert.deepEqual(messageFromHash('#/s/abc-1/m/42'), { sessionId: 'abc-1', messageId: 42 });
  type It = { mids?: number[]; type: string };
  const items: It[] = [{ type: 'user', mids: [1] }, { type: 'assistant', mids: [2] }, { type: 'tool', mids: [2, 3] }, { type: 'note' }];
  const isTool = (it: It) => it.type === 'tool';
  const all = () => true;
  assert.equal(focusedItem(items, 2, false, isTool, all), 1, 'the message, from its first item');
  assert.equal(focusedItem(items, 2, true, isTool, all), 2, 'a hit in its tool call lands on the call');
  assert.equal(focusedItem(items, 3, false, isTool, all), 2, 'its output lands on its call');
  assert.equal(focusedItem(items, 2, false, isTool, (i) => i !== 1), 2, 'the first that is drawn');
  assert.equal(focusedItem(items, 9, false, isTool, all), -1, 'not loaded');
  const key = (k: Partial<Parameters<typeof isSearchKey>[0]>) => ({ key: 'F', code: 'KeyF', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true, isComposing: false, ...k });
  assert.equal(isSearchKey(key({})), true);
  assert.equal(isSearchKey(key({ key: 'а', code: 'KeyF' })), true, 'a layout with no Latin letter: by the key');
  // Ctrl+F and ⌘F stay the browser's and the find bar's; Ctrl+Shift+O is not the tool calls' key either.
  assert.equal(isSearchKey(key({ shiftKey: false, key: 'f' })), false);
  assert.equal(isSearchKey(key({ ctrlKey: false, metaKey: true })), false);
  assert.equal(isToolCallsKey(key({ key: 'F' })), false);
});

test('the chat marks the item a jump lands on, for every kind of message, and a tool hit lands on its call', async () => {
  const { build, stop } = await import('esbuild');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-search-page-'));
  const { Window } = await import('happy-dom');
  const win = new Window({ url: 'http://127.0.0.1:4396/' });
  try {
    const out = path.join(dir, 'page.mjs');
    await build({
      stdin: {
        contents: "export { MessageList } from './web/src/components/MessageList.tsx'; export { createElement } from 'react'; export { renderToStaticMarkup } from 'react-dom/server.browser';",
        resolveDir: path.join(import.meta.dirname, '..'), loader: 'ts',
      },
      bundle: true, format: 'esm', platform: 'browser', outfile: out, logLevel: 'silent',
      loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' },
    });
    for (const key of ['window', 'document', 'localStorage', 'location', 'matchMedia', 'navigator']) {
      Object.defineProperty(globalThis, key, { value: (win as any)[key], configurable: true, writable: true });
    }
    (globalThis as any).MessageChannel = class {
      port1: { onmessage: ((e: unknown) => void) | null } = { onmessage: null };
      port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.({})) };
    };
    const page = await import(pathToFileURL(out).href);
    const store = newStore();
    const ids = everyKind(store);
    const messages = store.listMessages('s');
    const render = (focusMessage: number | null, showTechnical: boolean, focusTool = false): string =>
      page.renderToStaticMarkup(page.createElement(page.MessageList, {
        messages, permissions: {}, showTechnical, hasEarlier: false, onLoadEarlier: () => {}, questions: {}, userName: 'Ada', sessionId: 's', focusMessage, focusTool,
      }));
    /** What the mark holds: the text from the mark's start up to where the next item would start. */
    const marked = (html: string) => {
      const at = html.indexOf('<div class="mc-focus">');
      return at < 0 ? null : html.slice(at, at + 900);
    };
    // Every word the search finds is drawn by the chat with tool calls shown; the technical ones only then.
    const shownAll = render(null, true), shownPlain = render(null, false);
    for (const w of [...ALWAYS, ...TOOLS]) assert.ok(shownAll.includes(w), `${w} drawn with tool calls`);
    for (const w of TOOLS) assert.ok(!shownPlain.includes(w), `${w} not drawn without tool calls`);
    assert.ok(!shownAll.includes('mc-focus'), 'no jump, no mark');
    // A jump lands on the item of each kind, not only a reply.
    const lands: [number, string, boolean][] = [
      [ids.you!, 'wordyou', false], [ids.ledung!, 'wordledung', false], [ids.event!, 'wordevent', false], [ids.shell!, 'wordshellcmd', false],
      [ids.reply!, 'wordreply', false], [ids.helper!, 'wordhelper', false], [ids.permission!, 'wordpermission', true], [ids.subagent!, 'wordsubagent', true],
    ];
    for (const [id, word, technical] of lands) {
      const m = marked(render(id, true, technical));
      assert.ok(m, `marked for ${word}`);
      assert.match(m!.slice(0, 600), new RegExp(word), word);
    }
    // A hit in a tool call lands on the call, not the reply text of the same message; its output's hit lands there too.
    for (const [id, tool] of [[ids.reply!, true], [ids.output!, false]] as const) {
      const m = marked(render(id, true, tool))!;
      assert.match(m, /^<div class="mc-focus"><details class="tool/, `${id}`);
      assert.match(m, /wordtoolinput/);
    }
  } finally {
    await win.happyDOM.close();
    await stop();
    removeTemp(dir);
  }
});
