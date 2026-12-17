// Issue #692 (#690 option (b)): a smaller phone header all the time. On a phone the banners fold to one line you can
// tap, and a question's header in Waiting for you is one row: "← List", ←, "N of M waiting", →, the conversation and
// Close, with no "Waiting for you" title, no "← Queue" and no separate "← List" bar. Off a phone nothing changes
// (Martin, Ledung question #2641, 21:45: "a — Build (b) too, as mocked").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { foldLine } from '../web/src/bannerFold.ts';

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const css = read('web/src/styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
const PHONE = '(max-width: 760px)';

/** Every `@media <condition> { … }` body, braces balanced. */
function mediaBodies(condition: string): string[] {
  const bodies = [];
  const head = `@media ${condition}`;
  for (let at = css.indexOf(head); at >= 0; at = css.indexOf(head, at + 1)) {
    const open = css.indexOf('{', at);
    let depth = 0;
    for (let i = open; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) { bodies.push(css.slice(open + 1, i)); break; }
    }
  }
  return bodies;
}

/** The CSS outside every `@media` block: what holds at any width. */
function outsideMedia(): string {
  let text = css;
  for (const cond of [...new Set([...css.matchAll(/@media ([^{]+)\{/g)].map((m) => m[1]!.trim()))]) {
    for (const body of mediaBodies(cond)) text = text.replace(body, '');
  }
  return text;
}

/** The value of `property` for `selector`, alone or in a plain selector list; the last one wins. */
function valueFor(text: string, selector: string, property: string): string | undefined {
  let value: string | undefined;
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (m[1] ?? '').split(',').map((s) => s.trim().replace(/\s+/g, ' '));
    if (!selectors.includes(selector)) continue;
    const d = (m[2] ?? '').match(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`));
    if (d?.[1]) value = d[1].trim();
  }
  return value;
}

const phone = () => mediaBodies(PHONE).join('\n');
const QHEAD = '.desk-head:has(> .head-to-list)';

test('the folded line says the first banner and how many more there are', () => {
  assert.equal(foldLine('Ledung can run as an app, in a window of its own.', 3), 'Ledung can run as an app, in a window of its own. · and 2 more');
  assert.equal(foldLine('Ledung was updated — reload', 1), 'Ledung was updated — reload', 'one banner: no "and 0 more"');
  assert.equal(foldLine('  Step 1:\n   run   this ', 2), 'Step 1: run this · and 1 more', 'one line, whatever the banner wraps');
});

test('every banner on the page goes through the fold, in both places the page draws them', () => {
  const app = read('web/src/App.tsx');
  const banners = app.match(/const banners = \(\s*<BannerFold>([\s\S]*?)<\/BannerFold>\s*\);/);
  assert.ok(banners, 'the banners are drawn inside <BannerFold>');
  // The first and the last banner the page has: the update line and the red error.
  assert.match(banners[1]!, /Ledung was updated — reload/);
  assert.match(banners[1]!, /className="banner error"/);
  assert.match(app, /<div className="phone-banners">\{banners\}<\/div>/, 'above the list on a phone');
  assert.match(app, /<main className="main">\s*\{banners\}/, 'above every pane');
  const fold = read('web/src/components/BannerFold.tsx');
  assert.match(fold, /<button className="banner-fold-line" aria-expanded=\{open\} onClick=\{\(\) => setOpen\(!open\)\}>/, 'one tap opens, the next closes');
  assert.match(fold, /\{line\.count > 0 && \(/, 'with no banner there is no line');
});

test('on a phone the banners are one line until it is tapped, and the line is a 44 px button', () => {
  assert.equal(valueFor(phone(), '.banner-fold:not(.open) > .banner-fold-body', 'display'), 'none', 'folded: the banners hidden');
  assert.equal(valueFor(phone(), '.banner-fold-body', 'display'), 'block', 'open: the banners shown');
  assert.equal(valueFor(phone(), '.banner-fold-line', 'display'), 'flex');
  assert.equal(valueFor(phone(), '.banner-fold-line', 'min-height'), '44px');
  assert.equal(valueFor(phone(), '.banner-fold-first', 'text-overflow'), 'ellipsis', 'the first banner cut to one line');
  assert.equal(valueFor(phone(), '.typing-answer .banner-fold', 'display'), 'none', "#690 (a): hidden while typing");
});

test('off a phone the fold adds no box and no line: the banners show as before', () => {
  const any = outsideMedia();
  assert.equal(valueFor(any, '.banner-fold', 'display'), 'contents');
  assert.equal(valueFor(any, '.banner-fold-body', 'display'), 'contents');
  assert.equal(valueFor(any, '.banner-fold-line', 'display'), 'none');
  assert.equal(valueFor(any, '.desk-head > .head-to-list', 'display'), 'none', 'the header\'s "← List" is a phone\'s only');
});

test('on a phone a question\'s header is one row: ← List, ←, N of M waiting, →, conversation, Close', () => {
  const wv = read('web/src/components/WaitingView.tsx');
  assert.match(wv, /\{conv && props\.onList && <button className="head-to-list" onClick=\{props\.onList\}>← List<\/button>\}/, 'only a question\'s header has it');
  assert.match(read('web/src/App.tsx'), /onList=\{toList\}/, 'the same ← List as the phone bar');
  const p = phone();
  assert.equal(valueFor(p, `${QHEAD} h2`, 'display'), 'none', 'no "Waiting for you" title');
  assert.equal(valueFor(p, `${QHEAD} .qbar > button:first-child`, 'display'), 'none', 'no "← Queue"');
  assert.equal(valueFor(p, '.main:has(.desk-head > .head-to-list) > .phone-bar', 'display'), 'none', 'no separate ← List bar');
  // The order in the row.
  const order = [
    ['.desk-head > .head-to-list', '1'],
    [`${QHEAD} .qbar > button:nth-child(2)`, '2'],
    [`${QHEAD} .head-text > .muted`, '3'],
    [`${QHEAD} .qbar > button:nth-child(3)`, '4'],
    [`${QHEAD} > button.conv`, '5'],
    [`${QHEAD} > button.icon:last-child`, '6'],
  ];
  for (const [sel, n] of order) assert.equal(valueFor(p, sel!, 'order'), n, sel);
  assert.equal(valueFor(p, `${QHEAD} button`, 'min-height'), '44px', 'every button 44 px tall');
  assert.equal(valueFor(p, `${QHEAD} .head-text > .muted`, 'text-overflow'), 'ellipsis', 'a long "Manager … is handling it" stays on the row');
  // ← Queue, ← and → in that order, which the nth-child rules count on, in all three question pages.
  const qbar = /<div className="qbar">\s*<button onClick=\{\(\) => props\.onOpenQuestion\(null\)\}>← Queue<\/button>\s*<button disabled=\{idx <= 0\}[^\n]*?>←<\/button>\s*<button disabled=\{idx < 0 \|\| idx >= list\.length - 1\}[^\n]*?>→<\/button>/g;
  assert.equal([...wv.matchAll(qbar)].length, 2, 'QuestionPage and ReviewPage');
  assert.equal([...read('web/src/components/RequestPage.tsx').matchAll(qbar)].length, 1, 'RequestPage');
});
