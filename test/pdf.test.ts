// Issue #913: PDFs in the file viewer and as a question's evidence (Martin, 2026-12-29, Ledung question #254: "a — Ready:
// beside the chat and in questions"). Here: which files are PDFs by name and by content, the limit and the refusals, a
// container project's, what a question keeps, the links and the sentences, and that pdf.js stays out of the page's first
// load. The routes are in test/server-security.test.ts; the drawing needs a real browser (test/loopback/pdf.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build, stop } from 'esbuild';
import { evidenceKindOrThrow, MAX_IMAGE_BYTES, readQuestionEvidence } from '../src/board/attachments.ts';
import { MAX_PDF_BYTES, readProjectPdf } from '../src/sessions/files.ts';
import { keepCopy, readContainerPdf, readCopy, type ContainerAccess } from '../src/sessions/container-files.ts';
import { runCappedBytes } from '../src/sessions/git-read.ts';
import { CHATS } from '../src/shared/protocol.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { parseConfig } from '../src/config.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { evidencePdfUrl, isPdfPath, MAX_CANVAS_PIXELS, pdfFault, pdfLink, pdfUrl, pixelRatio } from '../web/src/pdf.ts';
import { report } from './fixtures/pdf/make.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const root = path.join(import.meta.dirname, '..');
const PDF = report(2);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(200).fill(7)]);
let dir: string;

before(() => { dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-913-'))); });
after(async () => {
  await stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a .pdf link is a PDF, in any case and with a fragment, and is asked for on its own route; other files are not', () => {
  for (const p of ['a.pdf', 'docs/Report.PDF', 'a.pdf#page=2', 'a.pdf?x=1']) assert.equal(isPdfPath(p), true, p);
  for (const p of ['a.pdf.txt', 'pdf', 'a.pdfx', 'a.docx', 'a.png', 'a.html']) assert.equal(isPdfPath(p), false, p);
  assert.equal(pdfUrl('s1', 'docs/my report.pdf', 'project'), '/api/sessions/s1/pdf?path=docs%2Fmy%20report.pdf&in=project');
  assert.equal(pdfUrl('s1', 'a.pdf'), '/api/sessions/s1/pdf?path=a.pdf');
  assert.equal(evidencePdfUrl(7, 1), '/api/questions/7/evidence/1/pdf');
});

test('a PDF is read with its bytes unchanged; another kind behind the name, one over 50 MB and one outside the folder are refused', (t) => {
  const project = path.join(dir, 'files');
  fs.mkdirSync(path.join(project, 'folder.pdf'), { recursive: true });
  const put = (name: string, bytes: Buffer) => fs.writeFileSync(path.join(project, name), bytes);
  put('in side.pdf', PDF);
  assert.deepEqual(readProjectPdf(project, 'in%20side.pdf#page=2'), { path: 'in side.pdf', bytes: PDF });
  // Some programs put a byte order mark or an empty line before the header.
  put('mark.pdf', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), PDF]));
  put('line.pdf', Buffer.concat([Buffer.from('\r\n'), PDF]));
  for (const name of ['mark.pdf', 'line.pdf']) assert.equal(readProjectPdf(project, name).path, name);
  put('png.pdf', PNG);
  put('words.pdf', Buffer.from('a text that names %PDF-1.7 later on'));
  put('empty.pdf', Buffer.alloc(0));
  for (const name of ['png.pdf', 'words.pdf', 'empty.pdf']) assert.throws(() => readProjectPdf(project, name), /not really a PDF/, name);
  put('a.txt', PDF);
  assert.throws(() => readProjectPdf(project, 'a.txt'), /a\.txt is not a PDF file/);
  assert.throws(() => readProjectPdf(project, 'missing.pdf'), /no file/);
  assert.throws(() => readProjectPdf(project, 'folder.pdf'), /is a folder/);

  assert.equal(MAX_PDF_BYTES, 50 * 1024 * 1024);
  put('big.pdf', PDF);
  fs.truncateSync(path.join(project, 'big.pdf'), MAX_PDF_BYTES);
  assert.equal(readProjectPdf(project, 'big.pdf').bytes.length, MAX_PDF_BYTES);
  fs.truncateSync(path.join(project, 'big.pdf'), MAX_PDF_BYTES + 1);
  assert.throws(() => readProjectPdf(project, 'big.pdf'), /big\.pdf is too large to show \(50\.0 MB; the limit is 50 MB\)/);

  fs.writeFileSync(path.join(dir, 'outside.pdf'), PDF);
  for (const bad of ['../outside.pdf', '..%2Foutside.pdf', path.join(dir, 'outside.pdf')]) assert.throws(() => readProjectPdf(project, bad), /Only files inside the project folder can be shown/, bad);
  try {
    fs.symlinkSync(path.join(dir, 'outside.pdf'), path.join(project, 'link.pdf'));
  } catch {
    t.diagnostic('this machine does not allow links; the link step did not run');
    return;
  }
  assert.throws(() => readProjectPdf(project, 'link.pdf'), /inside the project/, 'a link inside that leads outside');
});

test("as a question's evidence: a PDF up to its own limit, kept as it is and read back; the other kinds keep theirs", (t) => {
  const project = path.join(dir, 'evidence');
  fs.mkdirSync(project);
  const large = Buffer.concat([PDF, Buffer.alloc(MAX_IMAGE_BYTES)]);
  fs.writeFileSync(path.join(project, 'large.pdf'), large);
  const read = readQuestionEvidence(project, 'large.pdf#page=1');
  assert.deepEqual([read.path, read.kind, read.bytes.length], ['large.pdf', 'pdf', large.length], 'larger than a picture may be');
  fs.writeFileSync(path.join(project, 'png.pdf'), PNG);
  assert.throws(() => readQuestionEvidence(project, 'png.pdf'), /not really a PDF/);
  assert.throws(() => evidenceKindOrThrow(PDF, 'a.png'), /not really a PNG/, 'nor a PDF as a picture');
  fs.truncateSync(path.join(project, 'large.pdf'), MAX_PDF_BYTES + 1);
  assert.throws(() => readQuestionEvidence(project, 'large.pdf'), /too large/);

  const copies = path.join(dir, 'copies');
  const ref = keepCopy(copies, 'p', 'docs/a.pdf', PDF);
  assert.deepEqual(readCopy(copies, 'p', ref, ['png', 'pdf']), { path: 'docs/a.pdf', kind: 'pdf', bytes: PDF });
  assert.throws(() => readCopy(copies, 'p', ref, ['png', 'jpeg']), /is not a PNG or JPEG image/, 'never served as a picture');

  // A link named .pdf that leads to a picture is read up to a PDF's limit, and still held to a picture's.
  fs.writeFileSync(path.join(project, 'shot.png'), Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]));
  try {
    fs.symlinkSync(path.join(project, 'shot.png'), path.join(project, 'shot.pdf'));
  } catch {
    t.diagnostic('this machine does not allow links; the link step did not run');
    return;
  }
  assert.throws(() => readQuestionEvidence(project, 'shot.pdf'), /shot\.png is too large/);
});

test("through a session: the viewer's rules on top, a chat's dot-folders shut, and a container project's read and kept from its container", async (t) => {
  // A home of the test's own, as test/model3d.test.ts.
  const home = path.join(dir, 'home');
  const homeBefore = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = process.env.USERPROFILE = home;
  t.after(() => {
    for (const [k, v] of Object.entries(homeBefore)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const project = path.join(home, 'project');
  for (const d of ['', '.hidden', 'secret']) {
    fs.mkdirSync(path.join(project, d), { recursive: true });
    fs.writeFileSync(path.join(project, d, 'a.pdf'), PDF);
  }
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({
    projects: [{ name: 'p', runner: 'local', path: project }, { name: 'box', runner: 'docker', container: 'box', pathInContainer: '/work' }],
    sensitive: { pathPatterns: ['secret/'] },
  }), new Store(openDatabase(':memory:')), () => {}));
  t.after(() => manager.detachAll());
  manager.containerCopiesDir = () => path.join(dir, 'box-copies');
  const store = (manager as unknown as { store: Store }).store;
  store.createSession({ id: 's', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default', role: 'session' });
  store.createSession({ id: 'c', project: CHATS, runner: 'local', title: 'c', parentId: null, permissionMode: 'default', role: 'session', workDir: project });
  store.createSession({ id: 'd', project: 'box', runner: 'docker', title: 'd', parentId: null, permissionMode: 'default', role: 'session' });
  assert.deepEqual((await manager.readPdf('s', 'a.pdf')).bytes, PDF);
  await assert.rejects(manager.readPdf('s', 'secret/a.pdf'), /sensitive path pattern/);
  assert.equal((await manager.readPdf('c', 'a.pdf')).path, 'a.pdf');
  await assert.rejects(manager.readPdf('c', '.hidden/a.pdf'), /hidden folder/);

  // A container's file comes through its exec, never this computer's disk, with a PDF's limit.
  let bytes = PDF;
  let asked: string[] = [];
  manager.containerExecFor = () => async (_script, args) => {
    asked = args;
    return { code: 0, stdout: Buffer.concat([Buffer.from('ok\n/work\0/work/docs/b.pdf\0'), bytes]), stderr: '', truncated: false };
  };
  assert.deepEqual((await manager.readPdf('d', 'docs/b.pdf')).bytes, PDF);
  assert.deepEqual(asked.slice(0, 4), ['/work', '/work', 'docs/b.pdf', String(MAX_PDF_BYTES)]);
  const inner = manager as unknown as { keepContainerFiles(id: string, f: { file: string; as: 'evidence' }[]): Promise<string[]>; management: { evidence(id: string, e: { file: string; caption: string }[]): { kind?: string }[] } };
  asked = [];
  const [ref] = await inner.keepContainerFiles('d', [{ file: 'docs/b.pdf', as: 'evidence' }]);
  assert.match(ref!, /^container:[0-9a-f]{32}\/docs\/b\.pdf$/);
  assert.equal(asked[3], String(MAX_PDF_BYTES));
  assert.equal(inner.management.evidence('d', [{ file: ref!, caption: 'x' }])[0]!.kind, 'pdf');
  bytes = PNG;
  await assert.rejects(inner.keepContainerFiles('d', [{ file: 'docs/b.pdf', as: 'evidence' }]), /not really a PDF.*Nothing was asked/);
});

test('in a container: a PDF by the same rules, never from outside, a hidden folder or over the limit', { skip: process.platform === 'win32' && 'needs a POSIX sh with readlink' }, async () => {
  const project = path.join(dir, 'container');
  fs.mkdirSync(path.join(project, '.hidden'), { recursive: true });
  for (const at of ['a.pdf', '.hidden/a.pdf', '../beside.pdf', 'big.pdf']) fs.writeFileSync(path.join(project, at), PDF);
  fs.writeFileSync(path.join(project, 'fake.pdf'), PNG);
  fs.writeFileSync(path.join(project, 'a.docx'), PDF);
  fs.truncateSync(path.join(project, 'big.pdf'), MAX_PDF_BYTES + 1);
  const access: ContainerAccess = { container: 'test-ct', project, locked: [], pathPatterns: [], exec: (script, args, opts) => runCappedBytes('sh', ['-c', script, 'sh', ...args], opts) };
  assert.deepEqual((await readContainerPdf(access, project, 'a.pdf')).bytes, PDF);
  await assert.rejects(readContainerPdf(access, project, '.hidden/a.pdf'), /hidden folder/);
  await assert.rejects(readContainerPdf(access, project, '../beside.pdf'), /inside the project folder/);
  await assert.rejects(readContainerPdf(access, project, 'fake.pdf'), /not really a PDF/);
  await assert.rejects(readContainerPdf(access, project, 'a.docx'), /not a PDF file/);
  await assert.rejects(readContainerPdf(access, project, 'big.pdf'), /too large to show/);
});

test('a link in a PDF opens a web or mail address only', () => {
  assert.equal(pdfLink('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(pdfLink('http://example.com'), 'http://example.com/');
  assert.equal(pdfLink('mailto:a@example.com'), 'mailto:a@example.com');
  for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'blob:http://x/1', '/api/state', 'other.pdf', '', undefined, null, 7]) assert.equal(pdfLink(bad), null, String(bad));
});

test("what can't be shown says why, and a page too large for a canvas is drawn with fewer pixels", () => {
  assert.match(pdfFault('PasswordException'), /locked with a password/);
  assert.match(pdfFault('InvalidPDFException'), /damaged or cut short/);
  assert.match(pdfFault(undefined), /can't be shown/);
  assert.equal(pixelRatio(800, 1000, 2), 2);
  // 4000 × 4000 is the 16 million already, so a screen of 3 gets 1; twice as wide and high gets half.
  assert.equal(MAX_CANVAS_PIXELS, 4000 * 4000);
  assert.equal(pixelRatio(4000, 4000, 3), 1);
  assert.equal(pixelRatio(8000, 8000, 3), 0.5);
});

test("pdf.js is not in what the page loads first; it comes with the PDF viewer's own part, and nothing loads its scripting", async () => {
  const { metafile } = await build({
    bundle: true, format: 'esm', platform: 'browser', logLevel: 'silent', loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty' }, define: { 'process.env.NODE_ENV': '"development"' },
    entryPoints: [path.join(root, 'web/src/main.tsx')], splitting: true, metafile: true, write: false, outdir: path.join(dir, 'split'),
  });
  const outputs = metafile.outputs;
  const has = (o: string) => Object.keys(outputs[o]!.inputs).some((i) => i.includes('node_modules/pdfjs-dist/'));
  const entry = Object.keys(outputs).find((o) => outputs[o]!.entryPoint?.endsWith('web/src/main.tsx'))!;
  const reached = (from: string, kinds: string[], seen = new Set<string>()): Set<string> => {
    if (seen.has(from) || !outputs[from]) return seen;
    seen.add(from);
    for (const i of outputs[from]!.imports) if (kinds.includes(i.kind)) reached(i.path, kinds, seen);
    return seen;
  };
  assert.deepEqual([...reached(entry, ['import-statement'])].filter(has), []);
  assert.ok([...reached(entry, ['import-statement', 'dynamic-import'])].some(has), 'the premise: the same probe finds it behind the lazy import');
  const files = Object.keys(metafile.inputs).filter((i) => i.includes('node_modules/pdfjs-dist/')).map((i) => path.basename(i));
  assert.deepEqual(files, ['pdf.mjs'], 'its display part alone: not pdf.sandbox.mjs, which would run a PDF\'s scripts');
});
