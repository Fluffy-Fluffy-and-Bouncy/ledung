import type { QuestionInfo } from '../../src/shared/protocol.ts';
import { evidenceFiles } from '../../src/shared/questions.ts';

/**
 * The pictures a question carries, as Waiting for you's screenshot chip counts them (issue #535): its screenshots to
 * judge and its image evidence (any question's since #576), in one count. Evidence counts as a picture unless Ledung found
 * it to be text, audio or video, as the page shows it (an older review's evidence has no kind and is shown as an image).
 */
export function pictureCount(q: Pick<QuestionInfo, 'shots' | 'details'>): number {
  const evidence = evidenceFiles(q.details);
  return (q.shots?.length ?? 0) + evidence.filter((e) => !e.kind || e.kind === 'image').length;
}

/** The chip's text, "3 screenshots", or null when the question carries no pictures. */
export function pictureChip(q: Pick<QuestionInfo, 'shots' | 'details'>): string | null {
  const n = pictureCount(q);
  return n ? `${n} screenshot${n === 1 ? '' : 's'}` : null;
}
