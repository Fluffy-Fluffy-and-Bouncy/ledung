// Colour in sessions' messages (issue #537, docs/steps/chat-colours.md): the renderer plugin (part 1), the plain-text
// form (part 3), and the instructions and switch (part 4), which read one list so they can't drift apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { remarkColours } from '../web/src/colours.ts';
import { BOX_KINDS, CHAT_COLOURS, colourInstructions, plainColours } from '../src/shared/chat-colours.ts';
import { instructions, type ToolHandlers } from '../src/sessions/tools.ts';
import { parseProject } from '../src/config.ts';
import { emptySettings, settingsOf, toApi } from '../web/src/projects/projectSettings.ts';
import type { ProjectInfo } from '../src/shared/protocol.ts';

const html = (md: string) => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, remarkColours] }, md));
const plain = (md: string) => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, md));
const AFTER = fs.readFileSync(path.join(import.meta.dirname, '..', 'docs', 'steps', 'chat-colours', 'message-after.md'), 'utf8');

/** Every class in the output is one the stylesheet knows; no style attribute anywhere. */
function onlyKnownMarkup(out: string) {
  assert.ok(!/<[^>]*\sstyle=/.test(out), 'no style attribute');
  const known = new Set(['c-mark', 'c-hl', 'c-chip', 'c-box', 'c-box-title', ...CHAT_COLOURS.map((c) => `c-${c.name}`)]);
  for (const m of out.matchAll(/<[^>]*\sclass="([^"]*)"/g)) for (const c of m[1]!.split(' ')) assert.ok(known.has(c), `unknown class ${c}`);
}

test('every name renders as a chip and as a highlight, with its marker in front of the words', () => {
  for (const c of CHAT_COLOURS) {
    const title = c.meaning ? ` title="${c.meaning}"` : '';
    assert.equal(html(`a :${c.name}[two words] b`), `<p>a <span class="c-chip c-${c.name}"><span class="c-mark"${title}>${c.mark}</span>two words</span> b</p>`);
    assert.equal(html(`a :hl-${c.name}[two words] b`), `<p>a <span class="c-hl c-${c.name}"><span class="c-mark"${title}>${c.mark}</span>two words</span> b</p>`);
  }
});

test('notation works in lists, headings, tables and next to each other, and wraps bold and code words', () => {
  assert.match(html('- :ok[merged] **The signature**'), /<li><span class="c-chip c-ok">.*merged<\/span> <strong>The signature<\/strong><\/li>/);
  assert.match(html('## :warn[go]'), /<h2><span class="c-chip c-warn">/);
  assert.match(html('| a |\n|---|\n| :bad[x] |'), /<td><span class="c-chip c-bad">/);
  const two = html(':ok[a]:bad[b]');
  assert.match(two, /c-ok.*a<\/span><span class="c-chip c-bad">.*b<\/span>/);
  assert.equal(html('see :hl-bad[**wrong** today] now'), '<p>see <span class="c-hl c-bad"><span class="c-mark" title="problem">✕\uFE0E</span><strong>wrong</strong> today</span> now</p>');
  assert.match(html(':ok[**merged**] and :info[`x`]'), /<span class="c-chip c-ok"><span[^>]*>✓<\/span><strong>merged<\/strong><\/span> and <span class="c-chip c-info"><span[^>]*>i<\/span><code>x<\/code><\/span>/);
  assert.match(html(':ok[a] then :warn[**b**]'), /c-ok.*c-warn"><span[^>]*>!<\/span><strong>b<\/strong><\/span><\/p>$/);
});

test('plain words between formatted words stay inside the chip (acceptance round 1)', () => {
  const mark = (t: string, m: string) => `<span class="c-mark" title="${t}">${m}</span>`;
  assert.equal(html(':ok[**merged** into `main`]'), `<p><span class="c-chip c-ok">${mark('done', '✓')}<strong>merged</strong> into <code>main</code></span></p>`);
  assert.equal(html(':hl-warn[see **this** and **that**] now'), `<p><span class="c-hl c-warn">${mark('attention', '!')}see <strong>this</strong> and <strong>that</strong></span> now</p>`);
  assert.equal(html('a :ok[**b** c *d* e `f`] g'), `<p>a <span class="c-chip c-ok">${mark('done', '✓')}<strong>b</strong> c <em>d</em> e <code>f</code></span> g</p>`);
  // Unclosed or stopped by a bracket or a line break after formatted words: stays as written.
  for (const md of [':ok[**a** b **c**', ':ok[**a** b [c] d]', ':ok[**a** b\nc]', ':ok[**a** b \\]']) assert.equal(html(md), plain(md), md);
});

test('an escaped bracket inside the words is a bracket, not the end', () => {
  assert.equal(html(':ok[a\\]b]'), '<p><span class="c-chip c-ok"><span class="c-mark" title="done">✓</span>a]b</span></p>');
  assert.equal(html(':bad[x\\[1\\] **y**]'), '<p><span class="c-chip c-bad"><span class="c-mark" title="problem">✕\uFE0E</span>x[1] <strong>y</strong></span></p>');
});

test('escapes still count in the text after formatted words and after a box title (acceptance round 2)', () => {
  const ok = (words: string) => `<span class="c-chip c-ok"><span class="c-mark" title="done">✓</span>${words}</span>`;
  assert.equal(html(':ok[**a**] :ok[b \\] c]'), `<p>${ok('<strong>a</strong>')} ${ok('b ] c')}</p>`);
  assert.equal(html(':ok[**a** b] \\:ok[c]'), `<p>${ok('<strong>a</strong> b')} :ok[c]</p>`);
  assert.equal(html(':ok[**a** b] and :ok[x **y**] then :ok[z \\] w]'), `<p>${ok('<strong>a</strong> b')} and ${ok('x <strong>y</strong>')} then ${ok('z ] w')}</p>`);
  assert.ok(html('> [!NOTE]\n> :ok[b \\] c] and \\:ok[d]').includes(`${ok('b ] c')} and :ok[d]`));
});

test('question, review and decision titles show the plain form, never raw notation (acceptance round 2)', () => {
  const src = (f: string) => fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'src', 'components', f), 'utf8');
  const spots: [string, string[]][] = [
    ['RequestPage.tsx', ['<h3>{plainColours(v.title)}</h3>', '${plainColours(x.title)}` : plainColours(x.title)', 'ariaLabel={plainColours(x.title)}', 'title={plainColours(v.title)}', "'Your pick' : plainColours(x.title)"]],
    ['WaitingView.tsx', ['{plainColours(v.title)}{disagree', '<h3>{plainColours(v.title)}</h3>']],
    ['QuestionCard.tsx', ['{plainColours(review.title || deskQuestion(q).title)}']],
    ['RefersTo.tsx', ['{plainColours(v.title)}</h5>']],
    ['FilesPane.tsx', ['plainColours(review.details.title)']],
    ['PermissionCard.tsx', ['{plainColours(q.question)}']],
  ];
  for (const [file, uses] of spots) for (const u of uses) assert.ok(src(file).includes(u), `${file}: ${u}`);
  // No title is shown as written anywhere else in these files.
  for (const [file] of spots) assert.doesNotMatch(src(file), /[>{ ]\{(v|x)\.title\}|<h\d[^>]*>\{[^}]*\.title\}/, file);
  assert.equal(plainColours('Notify :ok[test]'), 'Notify ✓ test');
});

test('a chip never wraps inside; a table too wide for its bubble scrolls (acceptance round 1)', () => {
  const css = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'src', 'styles.css'), 'utf8');
  assert.match(/\n\.c-chip \{([^}]*)\}/.exec(css)![1]!, /white-space: nowrap;/);
  assert.match(/\n\.markdown table \{([^}]*)\}/.exec(css)![1]!, /overflow-x: auto;/);
});

test('every GitHub alert becomes a box with its fixed title; any other quote stays a quote', () => {
  for (const [kind, k] of Object.entries(BOX_KINDS)) {
    const out = html(`> [!${kind}]\n> A **whole** paragraph.`);
    const c = CHAT_COLOURS.find((x) => x.name === k.colour)!;
    assert.equal(out, `<div class="c-box c-${k.colour}">\n<p class="c-box-title"><span class="c-mark" title="${c.meaning}">${c.mark}</span>${k.title}</p>\n<p>A <strong>whole</strong> paragraph.</p>\n</div>`);
  }
  assert.match(html('> [!warning]\n> lower case too'), /^<div class="c-box c-warn">/);
  assert.match(html('> [!IMPORTANT]\n>\n> - a list\n> - b'), /^<div class="c-box c-warn">\n<p class="c-box-title">.*<ul>/s);
  for (const md of ['> [!DONE]\n> unknown', '> [!NOTE] My own title\n> text', '> text\n> [!NOTE]', '> \\[!NOTE]\n> escaped']) {
    assert.equal(html(md), plain(md), md);
  }
});

test('unknown or malformed notation, code and escapes stay exactly as written', () => {
  for (const md of [
    ':green[unknown name]', ':ok [space]', ':OK[capitals]', '`:ok[in code]`', '```\n:ok[in a block]\n```', 'time 10:30[x]', 'a:ok[glued]',
    'a::ok[two colons]', '\\:ok[escaped]', ':ok\\[escaped bracket]', ':ok[unclosed', ':ok[]', ':ok[a [nested] b]', ':ok[two\nlines]',
    ':ok[<span style="color:red">x</span>]', '<span class="c-chip c-ok">x</span>', ':hl-[x]', ':hl-green[x]', ':ok[**bold** then text',
  ]) {
    assert.equal(html(md), plain(md), md);
  }
});

test('nothing a session writes becomes a style, a class or a title; HTML stays text', () => {
  const out = html(':ok[<b onclick="x">hi</b>] :hl-warn[" class="evil] <div style="color:red">x</div> > [!NOTE]');
  onlyKnownMarkup(out);
  assert.ok(!out.includes('<b'), 'no HTML from the words');
  assert.ok(out.includes('&lt;b onclick'), 'shown as text');
  onlyKnownMarkup(html(AFTER));
});

test("the mock-up's message renders its chips, highlights, key and boxes", () => {
  const out = html(AFTER);
  for (const c of ['c-chip c-ok', 'c-hl c-warn', 'c-chip c-info', 'c-chip c-violet', 'c-chip c-teal', 'c-hl c-bad', 'c-chip c-skip', 'c-box c-warn', 'c-box c-ok']) {
    assert.ok(out.includes(`class="${c}"`), c);
  }
  assert.ok(!/:(hl-)?(ok|warn|bad|info|skip|violet|teal|pink)\[/.test(out.replace(/<code>.*?<\/code>/g, '')), 'no notation left as text');
});

test('the plain-text form shows marker and words, and box lines as their titles (notifications, excerpts)', () => {
  const p = plainColours(AFTER);
  assert.ok(p.includes('- ✓ merged **The signature, all four parts:**'));
  assert.ok(p.includes('Parts 1–2 are in Martin\'s dev 5.4; ! parts 3–4 aren\'t in a dev build yet.'));
  assert.ok(p.includes('**Waiting for your go** · ◆ small fix ready to build, ▲ design first needs a design'));
  assert.ok(p.includes(':hl-bad') === false && p.includes('✕\uFE0E wrong today'));
  assert.ok(p.includes('> ! Important\n> **For you to do or decide**'));
  assert.ok(p.includes('> ✓ Tip\n> My suggestion'));
  assert.ok(!/:(hl-)?(ok|warn|bad|info|skip|violet|teal|pink)\[|\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/.test(p), 'no notation left');
  assert.equal(plainColours(':ok[**merged** into `main`] :hl-warn[see **this** and **that**] :ok[a\\]b]'), '✓ **merged** into `main` ! see **this** and **that** ✓ a\\]b');
  assert.equal(plainColours('`:ok[code]` and :ok[x]\n```\n:ok[fenced]\n```\n10:30[x] :green[y]'), '`:ok[code]` and ✓ x\n```\n:ok[fenced]\n```\n10:30[x] :green[y]');
});

const handlers = (colours?: boolean): ToolHandlers => ({
  userName: 'Simon', role: 'session', asksWhom: 'Simon', colours,
  ask: () => { throw new Error('not called'); }, withdraw: () => '',
});

test("every session is taught the notation by default; a project with colours off teaches none", () => {
  const lines = colourInstructions();
  assert.equal(lines.length, 3);
  for (const on of [handlers(), handlers(true)]) for (const l of lines) assert.ok(instructions(on).includes(l));
  const off = instructions(handlers(false));
  assert.ok(!off.includes(':ok[') && !off.includes('[!NOTE]') && !/colour/i.test(off));
  // The design's exact first line, as approved.
  assert.equal(lines[0], 'Ledung shows colour in your messages, questions and reviews. Use it sparingly, for status and what must not be missed, never decoration; colour never replaces the words.');
  assert.ok(lines[1]!.startsWith('Chips (short labels): :ok[merged] done or good, :warn[your go] needs attention, :bad[CI failing] problem or risk, :info[building] information, :skip[parked] unimportant or skipped. Highlight words in a sentence: :hl-ok[…], :hl-warn[…]'));
  assert.ok(lines[2]!.startsWith('Free colours with no fixed meaning: :violet[…], :teal[…], :pink[…] and :hl-violet[…] etc.;'));
});

test('every name in the instructions is one the plugin knows, and every name the plugin knows is taught', () => {
  const text = colourInstructions().join('\n');
  const taught = new Set([...text.matchAll(/:(?:hl-)?([a-z]+)\[/g)].map((m) => m[1]!));
  assert.deepEqual([...taught].sort(), CHAT_COLOURS.map((c) => c.name).sort());
  for (const name of taught) assert.notEqual(html(`:${name}[x]`), plain(`:${name}[x]`), name);
  const kinds = new Set([...text.matchAll(/\[!([A-Z]+)\]/g)].map((m) => m[1]!));
  assert.deepEqual([...kinds].sort(), Object.keys(BOX_KINDS).sort());
  for (const k of kinds) assert.match(html(`> [!${k}]\n> x`), /^<div class="c-box/);
  // Every status name has its chip and highlight in the instructions; the free ones are named as chips.
  for (const c of CHAT_COLOURS) assert.ok(text.includes(`:${c.name}[`), c.name);
});

test('the project switch: none means on, only off is stored, and the page reads and writes it', () => {
  assert.equal(parseProject({ name: 'p', runner: 'local', path: '/x' }).chatColours, undefined);
  assert.equal(parseProject({ name: 'p', runner: 'local', path: '/x', chatColours: false }).chatColours, false);
  assert.equal(emptySettings('p').chatColours, true);
  assert.equal('chatColours' in toApi(emptySettings('p'), null), false);
  assert.equal(toApi({ ...emptySettings('p'), chatColours: false }, null).chatColours, false);
  const info = (chatColours?: boolean) => ({ name: 'p', account: null, model: null, managerModel: null, permissionMode: null, managerGrant: null, projectToolsUnasked: false, profiles: { manager: null, session: null }, skills: {}, sensitive: { commandPatterns: [], pathPatterns: [], mcpTools: [] }, devShipCommand: null, tickets: null, questionTiers: ['a'], extraFolders: [], workflow: null, lockdown: { level: 'off', board: false, remoteControl: false }, chatColours }) as unknown as ProjectInfo;
  assert.equal(settingsOf(info(undefined)).chatColours, true);
  assert.equal(settingsOf(info(true)).chatColours, true);
  assert.equal(settingsOf(info(false)).chatColours, false);
});
