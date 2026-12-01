import type { QuestionInfo } from '../../src/shared/protocol.ts';

/**
 * The pictures a question carries, as Waiting for you's screenshot chip counts them (issue #535): its screenshots to
 * judge and its review's image evidence, in one count. Evidence counts as a picture unless Ledung found it to be text,
 * as the review page shows it (an older review's evidence has no kind and is shown as an image).
 */
export function pictureCount(q: Pick<QuestionInfo, 'shots' | 'details'>): number {
  const evidence = q.details?.review?.evidence ?? [];
  return (q.shots?.length ?? 0) + evidence.filter((e) => e.kind !== 'text').length;
}

/** The chip's text, "3 screenshots", or null when the question carries no pictures. */
export function pictureChip(q: Pick<QuestionInfo, 'shots' | 'details'>): string | null {
  const n = pictureCount(q);
  return n ? `${n} screenshot${n === 1 ? '' : 's'}` : null;
}
