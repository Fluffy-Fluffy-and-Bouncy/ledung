/**
 * The answer bar's note grows with what is typed (issue #682) without moving the question (issue #693).
 */

/** The parts of the note box growNote uses (the core's type check, which runs the tests, has no DOM types). */
export interface NoteBox {
  value: string;
  scrollHeight: number;
  style: { height: string };
}

/** The parts of the question's scroll area growNote keeps. */
export interface ScrollArea {
  scrollTop: number;
}

/** About seven lines; past that the note scrolls inside itself. */
export const NOTE_MAX_PX = 168;

/**
 * Sizes the note to its text: one line when empty, then as tall as the text up to NOTE_MAX_PX. To measure, the box is
 * first set back to one line, and for that moment the question is that much shorter: a question scrolled near its end
 * is pulled back by the browser, and it stayed there once the box grew again, so with a note of a few lines the
 * question moved on every key (#693). So the scroll area's place is put back once the box has its height.
 */
export function growNote(el: NoteBox | null, area: ScrollArea | null): void {
  if (!el) return;
  const top = area?.scrollTop;
  el.style.height = '';
  if (el.value) {
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, NOTE_MAX_PX)}px`;
  }
  if (area && top !== undefined && area.scrollTop !== top) area.scrollTop = top;
}
