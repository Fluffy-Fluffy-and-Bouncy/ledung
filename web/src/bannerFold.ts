/**
 * The words of the folded banners' line on a phone (issue #692): the first banner's text on one line, with how many
 * more there are. Kept apart from the component so the core's tests can read it (they have no DOM).
 */
export function foldLine(first: string, count: number): string {
  const text = first.replace(/\s+/g, ' ').trim();
  return count > 1 ? `${text} · and ${count - 1} more` : text;
}
