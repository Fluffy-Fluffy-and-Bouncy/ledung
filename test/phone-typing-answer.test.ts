// Issue #690: on a phone, typing a note on a question gives the question the screen. While a touch keyboard types in the
// answer bar's note box, the root carries `typing-answer`, and on a phone-width screen the computer tabs, every banner,
// "← List" and the question's header are hidden and the answer bar is one row. With a mouse, wider, or once the focus
// leaves the note, nothing changes (Martin, Ledung question #2638, 21:05: "a — Ready: hide the page's controls while
// typing").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { followKeyboard, TYPING_ANSWER, typingAnswer, type FocusedElement } from '../web/src/phoneKeyboard.ts';

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const css = read('web/src/styles.css').replace(/\/\*[\s\S]*?\*\//g, '');

/**
 * A field as the DOM gives it: its tag, and the classes of itself and its ancestors, nearest first. `closest` answers
 * a descendant selector of the form `.class tag` the way the DOM does: the element is the tag, an ancestor has the class.
 */
function field(tagName: string, ancestors: string[], extra: Partial<FocusedElement> = {}): FocusedElement {
  return {
    tagName,
    ...extra,
    closest(selector: string) {
      const [anc, tag] = selector.split(/\s+/);
      if (!anc?.startsWith('.') || !tag) throw new Error(`fake closest reads only ".class tag", got ${selector}`);
      return tag.toUpperCase() === tagName.toUpperCase() && ancestors.includes(anc.slice(1)) ? this : null;
    },
  };
}

// The answer bar's note box (RequestPage: textarea inside .req-bar-row inside .req-bar-card inside .req-bar).
const note = field('TEXTAREA', ['req-bar-row', 'req-bar-card', 'req-bar', 'req', 'desk', 'request-view', 'main', 'app', 'page']);
// The session's message box, and a question's own "Other" answer box in the page: neither is the note.
const composer = field('TEXTAREA', ['composer', 'main', 'app', 'page']);
const otherBox = field('TEXTAREA', ['opts-block', 'req-blocks', 'req', 'desk', 'request-view', 'main', 'app', 'page']);
// Send answer, in the bar but no keyboard.
const send = field('BUTTON', ['req-bar-send', 'req-bar-row', 'req-bar-card', 'req-bar']);

test('typing counts only for the note box in the answer bar, on a touch screen', () => {
  assert.equal(typingAnswer(note, true), true, 'the note box with a touch keyboard');
  assert.equal(typingAnswer(note, false), false, 'with a mouse a focused field is no keyboard');
  assert.equal(typingAnswer(composer, true), false, "the session's message box is not a question's note");
  assert.equal(typingAnswer(otherBox, true), false, 'a box in the question itself, not the bar');
  assert.equal(typingAnswer(send, true), false, 'Send answer has the focus: no keyboard');
  assert.equal(typingAnswer(field('TEXTAREA', ['req-bar'], { readOnly: true }), true), false, 'a read-only note');
  assert.equal(typingAnswer(null, true), false);
});

/** A phone (or with touch false, a laptop) as followKeyboard sees it, with the root's classes kept. */
function device(touch: boolean) {
  const docListeners: Record<string, () => void> = {};
  const timers: (() => void)[] = [];
  const classes = new Set<string>();
  const vv = { height: 844, scale: 1, offsetTop: 0, addEventListener: () => {} };
  const win = {
    visualViewport: vv,
    scrollY: 0,
    scrollTo: () => {},
    matchMedia: (q: string) => ({ matches: q === '(pointer: coarse)' && touch }),
    addEventListener: () => {},
    setTimeout: (f: () => void) => { timers.push(f); },
    document: {
      activeElement: { tagName: 'BODY' } as FocusedElement | null,
      addEventListener: (t: string, f: () => void) => { docListeners[t] = f; },
      documentElement: {
        clientHeight: 844,
        style: { setProperty: () => {}, removeProperty: () => {} },
        classList: { toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)) },
      },
    },
  };
  /** The focus moves to `el`, as the browser reports it: focusout, focusin, then the timers that are due. */
  const focus = (el: FocusedElement | null) => {
    docListeners.focusout?.();
    win.document.activeElement = el;
    docListeners.focusin?.();
    for (const f of timers.splice(0)) f();
  };
  followKeyboard(win);
  return { classes, focus };
}

test('on a phone the root carries typing-answer while the note has the focus, and loses it when the focus goes', () => {
  const p = device(true);
  assert.equal(p.classes.has(TYPING_ANSWER), false, 'nothing at the start');
  p.focus(note);
  assert.equal(p.classes.has(TYPING_ANSWER), true, 'the keyboard is up in the note');
  // iOS's ✓ above the keyboard takes the focus away from the field; so does a tap on an option.
  p.focus(null);
  assert.equal(p.classes.has(TYPING_ANSWER), false, 'the keyboard closed: the page is as before');
  p.focus(note);
  p.focus(composer);
  assert.equal(p.classes.has(TYPING_ANSWER), false, "typing in the session's message box keeps the page as it is");
});

test('with a mouse the root never carries typing-answer, even with the note focused', () => {
  const laptop = device(false);
  laptop.focus(note);
  assert.equal(laptop.classes.has(TYPING_ANSWER), false);
  // The same steps on a touch screen do set it, so the probe above reached the class at all.
  const phone = device(true);
  phone.focus(note);
  assert.equal(phone.classes.has(TYPING_ANSWER), true);
});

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

/** The value of `property` for `selector`, alone or in a selector list; the last one wins. */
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

const portrait = () => mediaBodies('(max-width: 760px)').join('\n');

test('on a phone, typing hides the tabs, every banner, "← List" and both header rows', () => {
  const t = `.${TYPING_ANSWER}`;
  for (const sel of ['.ctabs', '.banner', '.phone-bar', '.request-view > .desk-head']) {
    assert.equal(valueFor(portrait(), `${t} ${sel}`, 'display'), 'none', sel);
  }
  // Those are the elements the page draws: the tabs, the banners, the phone's ← List bar and the question's header,
  // whose title, counter, ← Queue and arrows are all inside it.
  assert.match(read('web/src/components/ComputerTabs.tsx'), /<nav className="ctabs"/);
  assert.match(read('web/src/App.tsx'), /<div className="phone-bar"><button className="phone-back" onClick=\{toList\}>← List<\/button><\/div>/);
  const page = read('web/src/components/RequestPage.tsx');
  assert.match(page, /<div className="waiting-view desk-view request-view">\s*\{header\(posText, \(\s*<div className="qbar">\s*<button onClick=\{\(\) => props\.onOpenQuestion\(null\)\}>← Queue<\/button>/);
  assert.match(read('web/src/components/WaitingView.tsx'), /<header className="desk-head">[\s\S]*?<h2>Waiting for you<\/h2>/);
});

test('while typing the answer bar is one row: the note, a small "needs N more" and Send; a save error still shows', () => {
  const t = `.${TYPING_ANSWER}`;
  assert.equal(valueFor(portrait(), `${t} .req-bar-top:not(:has(.error))`, 'display'), 'none', 'the checklist row');
  assert.equal(valueFor(portrait(), `${t} .req-left-top`, 'display'), 'none');
  assert.equal(valueFor(portrait(), `${t} .req-more`, 'display'), 'none', '"…" leaves the note its width');
  assert.equal(valueFor(portrait(), `${t} .req-left-send`, 'display'), 'inline', '"needs N more" beside Send');
  // The note and Send are in the bar's one row, and the count sits beside Send there.
  const page = read('web/src/components/RequestPage.tsx');
  assert.match(page, /<div className="req-bar-row">\s*<textarea [^\n]*\n\s*<div className="req-bar-send">\s*\{left\.length > 0 && <span className="muted req-left req-left-send">needs \{left\.length\} more<\/span>\}\s*<button className="primary"/);
  // The note box phoneKeyboard.ts looks for is the bar's own textarea.
  assert.match(page, /<div ref=\{barRef\} className="req-bar" role="group" aria-label="Your answer">/);
});

test('typing-answer is a phone-width rule only, with no orientation in it: wider nothing changes', () => {
  assert.ok(portrait().includes(`.${TYPING_ANSWER}`), 'the phone rules are there');
  // Android's keyboard shrinks the layout itself (phoneKeyboard.ts), so an upright phone reads as landscape while
  // typing: a rule tied to orientation would switch off exactly then.
  const tiedToOrientation = /@media[^{]*orientation[^{]*\{[^}]*typing-answer/;
  assert.equal(tiedToOrientation.test(css), false, 'no orientation condition on the rules');
  // The probe finds the rule this PR first had, so the line above can fail.
  assert.equal(tiedToOrientation.test('@media (max-width: 760px) and (orientation: portrait) { .typing-answer .ctabs { display: none; } }'), true);
  const outside = mediaBodies('(max-width: 760px)').reduce((text, body) => text.replace(body, ''), css);
  assert.equal(outside.includes(`.${TYPING_ANSWER}`), false);
});
