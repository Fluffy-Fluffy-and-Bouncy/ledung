// Issue #693: on an iPhone, typing a note on a question made the question jump up and down. Martin, Ledung question
// #2647 (2026-12-16 22:05): "it scrolla the question (jump around) a lot when i type!!". Three things moved the page on
// a keystroke, each driven here the way the browser drives it:
// 1. the keyboard follower undid every pan iOS sends while typing (iOS moves the page to the caret on each key);
// 2. growing the note first set it back to one line, and a question scrolled near its end was pulled back;
// 3. the room kept for the bar (scroll-padding) holds the caret itself, so a caret reveal moved the question.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { followKeyboard, type FocusedElement } from '../web/src/phoneKeyboard.ts';
import { growNote } from '../web/src/noteGrow.ts';

/** A field whose ancestors have the given classes, nearest first; `closest` reads ".class tag" as the DOM does. */
function field(tagName: string, ancestors: string[]): FocusedElement {
  return {
    tagName,
    closest(selector: string) {
      const [anc, tag] = selector.split(/\s+/);
      return tag?.toUpperCase() === tagName && anc?.startsWith('.') && ancestors.includes(anc.slice(1)) ? this : null;
    },
  };
}

const note = field('TEXTAREA', ['req-bar-row', 'req-bar-card', 'req-bar', 'req', 'desk', 'request-view']);
const composer = field('TEXTAREA', ['composer', 'main', 'app']);

/** An iPhone 390×844 with a touch screen, as followKeyboard sees it: its events, timers and scrolls, all by hand. */
function iphone() {
  const vvListeners: Record<string, () => void> = {};
  const docListeners: Record<string, () => void> = {};
  // Each timer with when it is due, from the tap, so they run in time order as the browser runs them.
  const timers: { f: () => void; at: number }[] = [];
  let now = 0;
  const scrolled: number[][] = [];
  const vv = { height: 844, scale: 1, offsetTop: 0, addEventListener: (t: string, f: () => void) => { vvListeners[t] = f; } };
  const win = {
    visualViewport: vv,
    scrollY: 0,
    scrollTo: (x: number, y: number) => { scrolled.push([x, y]); win.scrollY = y; vv.offsetTop = 0; },
    matchMedia: (q: string) => ({ matches: q === '(pointer: coarse)' }),
    addEventListener: () => {},
    setTimeout: (f: () => void, ms: number) => { timers.push({ f, at: now + ms }); },
    document: {
      activeElement: { tagName: 'BODY' } as FocusedElement | null,
      addEventListener: (t: string, f: () => void) => { docListeners[t] = f; },
      documentElement: { clientHeight: 844, style: { setProperty: () => {}, removeProperty: () => {} }, classList: { toggle: () => {} } },
    },
  };
  followKeyboard(win);
  /** A tap in `el`: the focus moves, then the keyboard comes up and iOS pans the page 200 px to show the box. */
  const open = (el: FocusedElement) => {
    win.document.activeElement = el;
    docListeners.focusin!();
    vv.height = 508; vv.offsetTop = 200;
    vvListeners.resize!();
  };
  /** Time passes to `ms`: every timer due by then runs, earliest first. */
  const until = (ms: number) => {
    for (let t; (t = timers.filter((x) => x.at <= ms).sort((a, b) => a.at - b.at)[0]); ) {
      timers.splice(timers.indexOf(t), 1);
      now = t.at;
      t.f();
    }
    now = ms;
  };
  /** The keyboard's animation has ended: every timer that was waiting runs. */
  const settled = () => until(10_000);
  /** A key: iOS moves the visible part to the caret, a few px, and tells the page with a scroll. */
  const key = (pan: number) => { vv.offsetTop = pan; vvListeners.scroll!(); };
  return { open, settled, until, key, scrolled, vv };
}

test('typing a note on an iPhone: the pans iOS sends on each key are left alone, so the question does not jump', () => {
  const p = iphone();
  p.open(note);
  assert.deepEqual(p.scrolled, [[0, 0]], 'the keyboard coming up still brings the page back to the top (#174)');
  p.settled();
  const before = p.scrolled.length;
  for (const pan of [24, 31, 24, 52, 24]) p.key(pan);
  assert.equal(p.scrolled.length, before, 'no scroll from the page on any of the five keys');
  assert.equal(p.vv.offsetTop, 24, 'the page stays where iOS left it, not snapped back and forth');
});

test('the pan iOS makes while the keyboard is still coming up is undone, in the note as before', () => {
  const p = iphone();
  p.open(note);
  // iOS reports the pan after the resize, as a scroll, while the keyboard is still settling.
  p.key(180);
  assert.deepEqual(p.scrolled, [[0, 0], [0, 0]]);
});

test("the settled measurement, 400 ms after the tap, still undoes a pan iOS made without telling; a key after it doesn't", () => {
  const p = iphone();
  p.open(note);
  p.until(1);
  // iOS's keyboard animation pans the page and the page hears nothing until the measurement once it has settled.
  p.vv.offsetTop = 120;
  p.until(400);
  assert.deepEqual(p.scrolled, [[0, 0], [0, 0]], 'the settled measurement is still part of the keyboard coming up');
  p.until(401);
  p.key(24);
  assert.equal(p.scrolled.length, 2, 'past the settle time a pan is a key, left alone');
});

test("other text boxes keep the old behaviour: every pan with the keyboard up is undone (the issue's scope)", () => {
  const p = iphone();
  p.open(composer);
  p.settled();
  for (const pan of [24, 31, 24]) p.key(pan);
  // The same keys reach the scroll here, so the probe in the first test could see one.
  assert.equal(p.scrolled.length, 1 + 3, 'the opening pan and each of the three');
});

/**
 * The question's scroll area with the answer bar at its end, as a browser lays it out: the question is 1200 px, the
 * area shows 400 px, and the note's height adds to what can be scrolled. Like a browser, it pulls a scroll position
 * that is past the end back to the end, at once, when the content gets shorter.
 */
function questionWithNote(lines: number) {
  const LINE = 20, PAD = 14, ONE_LINE = 42, QUESTION = 1200, SHOWN = 400;
  let height = '';
  let value = Array.from({ length: lines }, (_, i) => `line ${i + 1}`).join('\n');
  const boxHeight = () => (height === '' ? ONE_LINE : height === 'auto' ? LINE + PAD : parseFloat(height));
  const max = () => QUESTION + boxHeight() - SHOWN;
  let top = 0;
  const area = {
    get scrollTop() { return Math.min(top, max()); },
    set scrollTop(v: number) { top = Math.max(0, Math.min(v, max())); },
  };
  const box = {
    get value() { return value; },
    set value(v: string) { value = v; },
    get scrollHeight() { return Math.max(value.split('\n').length * LINE + PAD, boxHeight()); },
    style: {
      get height() { return height; },
      // Setting the height lays the page out again, as reading it back would: the area clamps there and then.
      set height(v: string) { height = v; top = area.scrollTop; },
    },
  };
  growNote(box, area);
  area.scrollTop = 1e9;
  return { box, area, max };
}

test('a key in a note of a few lines does not move a question scrolled to its end', () => {
  const q = questionWithNote(3);
  const end = q.area.scrollTop;
  assert.equal(end, 1200 + (3 * 20 + 14 + 2) - 400, 'the area is at its end, with the note three lines tall');
  q.box.value += 'x';
  growNote(q.box, q.area);
  assert.equal(q.area.scrollTop, end, 'a letter on the same line: the question stays put');
  q.box.value += '\nfour';
  growNote(q.box, q.area);
  assert.equal(q.area.scrollTop, end, 'a new line: the note grows, the question stays put');
  assert.equal(q.box.style.height, `${4 * 20 + 14 + 2}px`);
});

test('the measuring step does pull the area back: without the kept place, the question would move', () => {
  // The premise behind the test above: the model clamps as a browser does, so a growNote that forgot the place fails.
  const q = questionWithNote(3);
  const end = q.area.scrollTop;
  q.box.style.height = '';
  assert.ok(q.area.scrollTop < end, `one line tall for a moment, the area is pulled back from ${end} to ${q.area.scrollTop}`);
  // And a note that hits the cap stops growing there.
  const long = questionWithNote(12);
  assert.equal(long.box.style.height, '168px', 'about seven lines, the cap #682 set');
});

const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

test('while typing in the note on a phone, the scroll area keeps no room for the bar the caret is in', () => {
  // phone-typing-answer.test.ts already holds every typing-answer rule to the phone-width block.
  assert.ok(css.includes('.typing-answer .request-view .desk { scroll-padding-bottom: 0; }'));
  // Outside typing the room stays, so a part jumped to never lands under the bar (#682).
  assert.match(css, /\n\.request-view \.desk \{ scroll-padding-bottom: calc\(var\(--req-bar-h, 0px\) \+ 0\.5rem\); \}/);
});
