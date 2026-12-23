// Marking a spot on a 3D model (issue #800; Martin, 2026-12-23): the line a marked spot puts in the message box, and
// putting it there and taking it out again. No three.js here: the message box uses it too.

/** What the file viewer needs of the message box beside it. */
export interface SpotBox {
  /** Puts `line` in the box as a line of its own, at the cursor. Nothing is sent. */
  put(line: string): void;
  /** Takes `line` out again, if it is still there as it was put. */
  take(line: string): void;
  /** Why the box takes no text now; null: it does. */
  closed: string | null;
}

/** A marked spot, in the file's own axes and unit. */
export interface Spot {
  at: readonly [number, number, number];
  /** The way the surface there faces, when that is along one of the file's axes: "up, +z", "-x". */
  facing: string | null;
  /** The part's name in the file, when it gives one. */
  part: string | null;
  /** On the face of a cut (issue #801): in the middle of the part, where the file has no surface. */
  inside?: boolean;
}

/** "x 12.40, y -3.00, z 6.00": to about a thousandth of the model's longest side, `longest`. */
export function spotWords(at: Spot['at'], longest: number): string {
  const digits = Math.min(Math.max(Math.ceil(3 - Math.log10(longest || 1)), 0), 12);
  // Rounded first, so nothing reads "-0.00".
  return at.map((v, i) => `${'xyz'[i]} ${(Number(v.toFixed(digits)) || 0).toFixed(digits)}`).join(', ');
}

/** The line for the message: `parts/gear.stl at x 12.40, y -3.00, z 6.00 mm (on a face pointing up, +z)`. */
export function spotLine(path: string, folder: 'session' | 'project' | undefined, spot: Spot, unit: string | null, longest: number): string {
  // A name is the file's own text: kept to one short line.
  const part = spot.part?.replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, 80);
  const more = [part && `part "${part}"`, spot.facing && `on a face pointing ${spot.facing}`, spot.inside && 'inside the solid', !unit && 'the file gives no unit'].filter(Boolean).join('; ');
  // A session in a folder of its own would look for the path there.
  return `${path}${folder === 'project' ? ' in the project folder' : ''} at ${spotWords(spot.at, longest)}${unit ? ` ${unit}` : ''}${more ? ` (${more})` : ''}`;
}

/** `line` put into `text` at `at` (past the end: the end) as a line of its own; `caret` is the start of the line after it. */
export function putLine(text: string, at: number, line: string): { text: string; caret: number } {
  const before = text.slice(0, at);
  const after = text.slice(before.length);
  const head = `${before}${before && !before.endsWith('\n') ? '\n' : ''}${line}\n`;
  return { text: head + (after.startsWith('\n') ? after.slice(1) : after), caret: head.length };
}

/** `text` without its last line that is exactly `line`, and where `caret` is then; as it was when there is none. */
export function takeLine(text: string, caret: number, line: string): { text: string; caret: number } {
  const lines = text.split('\n');
  const n = lines.lastIndexOf(line);
  if (n < 0) return { text, caret };
  const start = lines.slice(0, n).reduce((sum, l) => sum + l.length + 1, 0);
  const end = Math.min(start + line.length + 1, text.length);
  return { text: text.slice(0, start) + text.slice(end), caret: caret >= end ? caret - (end - start) : Math.min(caret, start) };
}
