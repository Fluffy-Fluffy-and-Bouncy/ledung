// PDF files on Ledung's page (issue #913): which links are PDFs, the routes their bytes come from, and what is said when
// one can't be shown. Kept apart from the viewer (pdfScene.ts), which brings pdf.js and loads only when a PDF opens.

export const isPdfPath = (path: string): boolean => /\.pdf$/i.test(path.replace(/[?#].*$/, ''));

export const pdfUrl = (sessionId: string, path: string, folder?: 'session' | 'project'): string =>
  `/api/sessions/${sessionId}/pdf?path=${encodeURIComponent(path)}${folder ? `&in=${folder}` : ''}`;

/** A question's PDF evidence: only a file the question lists as one, by its place in the list. */
export const evidencePdfUrl = (questionId: number, n: number): string => `/api/questions/${questionId}/evidence/${n}/pdf`;

/** A problem with the sentence the person reads. */
export class PdfProblem extends Error {}

/** The sentence for what pdf.js threw while it opened a file, by the error's name. */
export function pdfFault(name: string | undefined): string {
  if (name === 'PasswordException') return "This PDF is locked with a password, so it can't be shown here.";
  if (name === 'InvalidPDFException') return "This PDF can't be shown: it is damaged or cut short.";
  return "This PDF can't be shown: something in it could not be read.";
}

/**
 * The address a link in a PDF opens, or null when it opens none: a web or mail address only, never a script, a file or
 * an address inside Ledung's own page.
 */
export function pdfLink(address: unknown): string | null {
  if (typeof address !== 'string') return null;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null;
}

/** The zoom's steps and ends, as a page's size on the screen against its own (1: 100 %). */
export const ZOOM_STEP = 1.25;
export const zoomWithin = (scale: number): number => Math.min(5, Math.max(0.1, scale));

/** How many pixels of canvas a page gets per CSS pixel: the screen's, less for a page so large that a phone would refuse it. */
export const MAX_CANVAS_PIXELS = 16_000_000;
export const pixelRatio = (width: number, height: number, screen: number): number =>
  Math.min(screen, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));
