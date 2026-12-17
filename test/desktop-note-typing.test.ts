// Issue #704: on a computer, typing a note in a question's answer bar scrolled the question. Martin, 2026-12-17 08:48:
// "when writing in WFY notes, we fixed that we scrolled on the phone. but now we scroll on the computer instead".
// Reproduced in headless Chrome at 1440×900 with a mouse: the window stayed at 0 and the question's scroll area moved
// on every key (817 → 1202 → 1278 → 1753 px) until it reached its end. The area keeps the bar's height free at its
// bottom (scroll-padding, #682); the caret is in the bar, so it always lies in that room, and the browser scrolled to
// bring it clear. #693 took the room away only under `typing-answer`, which phoneKeyboard.ts sets on a touch screen
// alone, inside the phone-width block. So the room must go whenever the note has the focus, at any width and pointer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Every style rule with its selector, its declarations and the @-blocks it sits in, outermost first. */
function rules(text: string): { selector: string; body: string; within: string[] }[] {
  const out: { selector: string; body: string; within: string[] }[] = [];
  const within: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{') {
      const head = text.slice(start, i).trim();
      if (head.startsWith('@')) {
        within.push(head);
        start = i + 1;
      } else {
        const end = text.indexOf('}', i);
        out.push({ selector: head, body: text.slice(i + 1, end), within: [...within] });
        i = end;
        start = i + 1;
      }
    } else if (c === '}') {
      within.pop();
      start = i + 1;
    } else if (c === ';' && text.slice(start, i).trim().startsWith('@')) start = i + 1; // @import and the like
  }
  return out;
}

/** The rules that set the question's scroll area's bottom room, each selector alone (a list is split). */
const deskRoom = rules(css).flatMap((r) =>
  r.selector.split(',').map((s) => s.trim())
    .filter((s) => /\.request-view \.desk(?![-\w])/.test(s) && /scroll-padding-bottom\s*:/.test(r.body))
    .map((s) => ({ selector: s, value: r.body.match(/scroll-padding-bottom\s*:\s*([^;]+)/)![1]!.trim(), within: r.within })),
);

test("the scroll area keeps the bar's room in general (#682), and the same probe finds the phone rule of #693", () => {
  // The positive branch for the probe below: it reads rules at the top level and inside @media.
  assert.ok(deskRoom.some((r) => r.within.length === 0 && r.selector === '.request-view .desk' && r.value.includes('--req-bar-h')));
  assert.ok(deskRoom.some((r) => r.within.some((w) => w.includes('max-width')) && r.selector.includes('.typing-answer') && r.value === '0'));
});

test('on a computer, the room under the bar goes while the note has the focus, so a key does not move the question', () => {
  const desktop = deskRoom.filter((r) =>
    r.value === '0' &&
    r.within.length === 0 && // not only at a phone's width
    !r.selector.includes('.typing-answer') && // not only with a touch screen (phoneKeyboard.ts, typingAnswer)
    /:has\(\.req-bar textarea:focus(-visible)?\)/.test(r.selector)); // keyed to the note, the field the caret is in
  assert.equal(desktop.length, 1, `one rule clears the room for the focused note at every width: ${JSON.stringify(deskRoom)}`);
  // It outranks the general rule whatever their order: the general one is (0,2,0).
  assert.ok(desktop[0]!.selector.startsWith('.request-view .desk:has('), desktop[0]!.selector);
});
