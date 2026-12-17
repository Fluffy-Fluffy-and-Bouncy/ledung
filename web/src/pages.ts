// A session's HTML page on Ledung's page (issue #683): which links are pages, the routes that send one with its own
// sandbox headers (pageHeaders in src/server/security.ts), and the sandbox its frame gets (ProjectPage.tsx).

export const isPagePath = (path: string): boolean => /\.html?$/i.test(path.replace(/[?#].*$/, ''));

export const pageUrl = (sessionId: string, path: string, folder?: 'session' | 'project'): string =>
  `/api/sessions/${sessionId}/page?path=${encodeURIComponent(path)}${folder ? `&in=${folder}` : ''}`;

/** A question's page evidence: only a file the question lists as a page, by its place in the list. */
export const evidencePageUrl = (questionId: number, n: number): string => `/api/questions/${questionId}/evidence/${n}/page`;

/** The sandbox a page's frame gets: scripts only. Never allow-same-origin, which would hand the page Ledung's origin. */
export const PAGE_SANDBOX = 'allow-scripts';

/** The width "Phone width" shows a page at: a common phone's, in CSS pixels. */
export const PHONE_WIDTH = 390;
