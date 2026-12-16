// A session's HTML page on Ledung's page (issue #683): the file viewer and a question's evidence put it only in a frame
// sandboxed with scripts alone, never allow-same-origin (which would give the page Ledung's origin, its cookies and
// API), and load it only from the routes that send the page's own sandbox headers (test/server-security.test.ts).
// The components are .tsx, which Node does not run here, so they are checked by their source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { evidencePageUrl, isPagePath, PAGE_SANDBOX, pageUrl } from '../web/src/pages.ts';
import { appDir } from '../src/platform/paths.ts';

const web = path.join(appDir(), 'web', 'src');
const source = (rel: string): string => fs.readFileSync(path.join(web, rel), 'utf8');
/** The code without its comments, which name allow-same-origin to say it is never given. */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
/** Every web/src file, as its path relative to web/src and its text. */
function webFiles(dir = web): { rel: string; text: string }[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return webFiles(full);
    return /\.(ts|tsx)$/.test(e.name) ? [{ rel: path.relative(web, full).split(path.sep).join('/'), text: fs.readFileSync(full, 'utf8') }] : [];
  });
}

test('an .html or .htm link is a page; other files are not', () => {
  for (const p of ['mock.html', 'docs/Report.HTM', 'a/b.html#top', 'x.html?v=2']) assert.equal(isPagePath(p), true, p);
  for (const p of ['notes.md', 'a.htmlx', 'html', 'page.xhtml', 'shot.png', 'a.svg']) assert.equal(isPagePath(p), false, p);
});

test('the routes a page is loaded from: the session file, with the Files pane folder, and a question entry by its place', () => {
  assert.equal(pageUrl('s1', 'docs/mock page.html'), '/api/sessions/s1/page?path=docs%2Fmock%20page.html');
  assert.equal(pageUrl('s1', 'a.html', 'project'), '/api/sessions/s1/page?path=a.html&in=project');
  assert.equal(evidencePageUrl(7, 1), '/api/questions/7/evidence/1/page');
});

test('the sandbox is scripts only, and the one frame for pages uses it', () => {
  assert.deepEqual(PAGE_SANDBOX.split(/\s+/), ['allow-scripts']);
  const frame = source('components/ProjectPage.tsx');
  const iframes = [...frame.matchAll(/<iframe\b[\s\S]*?\/>/g)].map((m) => m[0]);
  assert.equal(iframes.length, 1, 'one frame');
  assert.match(iframes[0]!, /\bsandbox=\{PAGE_SANDBOX\}/);
  assert.match(iframes[0]!, /\bsrc=\{props\.src\}/);
  assert.ok(!/allow-same-origin/.test(code(frame)), 'no allow-same-origin anywhere in its code');
});

test('only the page frame loads the page routes, and nothing on the page grants allow-same-origin', () => {
  const files = webFiles();
  assert.ok(files.length > 20, 'the page source was found');
  for (const f of files) {
    if (f.rel === 'pages.ts') continue;
    // The routes are built only by pages.ts; a file that names one itself could frame it without the sandbox.
    assert.ok(!/\/page\?path=|evidence\/\$\{[^}]+\}\/page/.test(f.text), `${f.rel} builds a page route itself`);
    assert.ok(!/allow-same-origin/.test(code(f.text)), `${f.rel} grants allow-same-origin`);
  }
  // The positive side: the file viewer and the evidence block do show pages, through the frame.
  const viewer = source('components/FileViewer.tsx');
  assert.match(viewer, /<PageFrame [^>]*src=\{pageUrl\(props\.sessionId, link, props\.folder\)\}/);
  const evidence = source('components/EvidenceBlock.tsx');
  assert.match(evidence, /if \(e\.kind === 'html'\) return 'page';/);
  assert.match(evidence, /<PageFrame src=\{evidencePageUrl\(q\.id, n\)\}/);
  const users = files.filter((f) => /<PageFrame\b/.test(f.text)).map((f) => f.rel).sort();
  assert.deepEqual(users, ['components/EvidenceBlock.tsx', 'components/FileViewer.tsx']);
});
