// Animated shots (issue #552): a question's screenshots and a review's evidence take a GIF or WebP, checked by their
// first bytes as a PNG or JPEG is, and kept as they came, so a clip still plays on the question page; a PNG is still
// kept as WebP; the file viewer stays PNG and JPEG (decision 2026-10-14); the tool's words name the new kinds.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { parseConfig } from '../src/config.ts';
import type { Management } from '../src/sessions/management.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { Session } from '../src/sessions/session.ts';
import { LEDUNG_SERVER } from '../src/sessions/tools.ts';
import { isWebp } from '../src/sessions/webp.ts';
import { keepCopy, readCopy } from '../src/sessions/container-files.ts';
import { readEvidence } from '../src/board/attachments.ts';
import { runCappedBytes } from '../src/sessions/git-read.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-animated-'));
after(() => removeTemp(base));
const fixture = (name: string) => fs.readFileSync(fileURLToPath(new URL(`./fixtures/animated/${name}`, import.meta.url)));
// Made for these tests: 8 × 8, red then blue, looping. The GIF has 4 frames, the WebP 3 (ANMF chunks).
const GIF = fixture('blink.gif');
const WEBP = fixture('blink.webp');
// A real dark-mode screenshot of Ledung, committed with an earlier step: the still PNG that is still converted.
const PNG = fs.readFileSync(fileURLToPath(new URL('../docs/steps/pinned-message-226/menu-wide-after-dark.png', import.meta.url)));
const folderOf = (project: string) => crypto.createHash('sha256').update(project).digest('hex').slice(0, 16);
const hashOf = (ref: string) => /^(?:container|kept):([0-9a-f]{32})\//.exec(ref)![1]!;
const gifFrames = (b: Buffer) => b.toString('latin1').split('\x21\xf9\x04').length - 1;
const webpFrames = (b: Buffer) => b.toString('latin1').split('ANMF').length - 1;

test('the fixtures are animated: a GIF of several frames and an animated WebP', () => {
  assert.equal(GIF.toString('latin1', 0, 6), 'GIF89a');
  assert.equal(gifFrames(GIF), 4);
  assert.equal(isWebp(WEBP), true);
  assert.ok(WEBP.toString('latin1').includes('ANIM'), 'an animation chunk');
  assert.equal(webpFrames(WEBP), 3);
});

function session(store: Store, manager: SessionManager, id: string, project: string, root: string) {
  const info = store.createSession({ id, project, runner: 'local', title: 'Worker', parentId: null, permissionMode: 'default' });
  return new Session({
    info, store, publish: () => {}, userName: 'Simon', management: (manager as unknown as { management: Management }).management,
    runner: { cwd: root, currentBranch: async () => null } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
  });
}

/** The real chain for a local project: ask_user → Management → the session manager → the store. */
function chain(root: string) {
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ userName: 'Simon', projects: [{ name: 'p', runner: 'local', path: root }] }), store, () => {}));
  const copies = path.join(base, `copies-${crypto.randomUUID()}`);
  manager.containerCopiesDir = () => copies;
  return { store, manager, copies, session: session(store, manager, 's', 'p', root) };
}

type AskTool = { inputSchema: z.ZodType; handler(a: unknown, extra: unknown): Promise<{ content: { text: string }[]; isError?: boolean }> };
async function askTool(s: Session): Promise<AskTool> {
  const options = await s.claudeOptions({ onLine: () => {}, onStderr: () => {} });
  return (options.mcpServers![LEDUNG_SERVER] as unknown as { instance: { _registeredTools: Record<string, AskTool> } }).instance._registeredTools.ask_user!;
}

function project(name: string): string {
  const root = path.join(base, name);
  fs.mkdirSync(path.join(root, 'clips'), { recursive: true });
  fs.writeFileSync(path.join(root, 'clips', 'walk.gif'), GIF);
  fs.writeFileSync(path.join(root, 'clips', 'walk.webp'), WEBP);
  fs.writeFileSync(path.join(root, 'clips', 'menu.png'), PNG);
  return root;
}

test("a GIF and an animated WebP are taken as screenshots and as review evidence, kept byte for byte, and served as they are", async () => {
  const root = project('local');
  const { store, manager, session: s, copies } = chain(root);
  const ask = await askTool(s);
  const shots = await ask.handler({
    question: 'Judge the walk', tier: 'Process',
    screenshots: [{ file: 'clips/walk.gif', look_for: 'the walk' }, { file: 'clips/walk.webp', look_for: 'the walk' }, { file: 'clips/menu.png', look_for: 'the menu' }],
  }, {});
  assert.equal(shots.isError, undefined, shots.content[0]!.text);
  const review = await ask.handler({
    title: 'T', tier: 'Process',
    review: { solving: 's', done: 'd', evidence: [{ file: 'clips/walk.gif', caption: 'GIF' }, { file: 'clips/walk.webp', caption: 'WebP' }] },
  }, {});
  assert.equal(review.isError, undefined, review.content[0]!.text);

  const [first, second] = store.listQuestions();
  const [gifRef, webpRef, pngRef] = first!.shots!.map((x) => x.path) as [string, string, string];
  assert.match(gifRef, /^kept:[0-9a-f]{32}\/clips\/walk\.gif$/);
  assert.match(webpRef, /^kept:[0-9a-f]{32}\/clips\/walk\.webp$/);
  const kept = (ref: string) => fs.readFileSync(path.join(copies, folderOf('p'), hashOf(ref)));
  // Kept as they came: every frame there, never decoded to one still.
  assert.ok(kept(gifRef).equals(GIF), 'the GIF kept byte for byte');
  assert.ok(kept(webpRef).equals(WEBP), 'the animated WebP kept byte for byte');
  assert.equal(gifFrames(kept(gifRef)), 4);
  assert.equal(webpFrames(kept(webpRef)), 3);
  // Positive branch of the conversion: a still PNG in the same question is still kept as WebP (issue #306).
  assert.equal(isWebp(kept(pngRef)), true, 'the PNG became WebP');
  assert.ok(!kept(pngRef).equals(PNG));

  // Evidence: the same files, with their image kind, kept the same way (the same bytes, so the same copy).
  const evidence = second!.details!.evidenceFiles!;
  assert.deepEqual(evidence.map((e) => e.kind), ['image', 'image']);
  assert.equal(evidence[0]!.file, gifRef);
  assert.equal(evidence[1]!.file, webpRef);

  // The page's image route serves them with the type of their first bytes, once the folder is gone too.
  fs.rmSync(path.join(root, 'clips'), { recursive: true, force: true });
  const gif = await manager.readImage('s', gifRef);
  assert.equal(gif.type, 'image/gif');
  assert.ok(gif.bytes.equals(GIF));
  const webp = await manager.readImage('s', webpRef);
  assert.equal(webp.type, 'image/webp');
  assert.ok(webp.bytes.equals(WEBP));
  assert.equal((await manager.readImage('s', pngRef)).type, 'image/webp');
});

test('a GIF or WebP that is not one is refused, and the refusals name the kinds taken', async () => {
  const root = project('refused');
  fs.writeFileSync(path.join(root, 'clips', 'fake.gif'), PNG);
  fs.writeFileSync(path.join(root, 'clips', 'fake.webp'), GIF);
  fs.writeFileSync(path.join(root, 'clips', 'walk.bmp'), Buffer.from('BM not taken'));
  const { store, session: s } = chain(root);
  const ask = await askTool(s);
  const shot = async (file: string) => (await ask.handler({ question: 'Judge', tier: 'Process', screenshots: [{ file, look_for: 'x' }] }, {}));
  const evidence = async (file: string) => (await ask.handler({ title: 'T', tier: 'Process', review: { solving: 's', done: 'd', evidence: [{ file, caption: 'c' }] } }, {}));

  for (const [ask1, what] of [[shot, 'Screenshot'], [evidence, 'Evidence']] as const) {
    const fakeGif = await ask1('clips/fake.gif');
    assert.equal(fakeGif.isError, true);
    assert.match(fakeGif.content[0]!.text, new RegExp(`${what} 1 \\(clips/fake\\.gif\\) can't be attached: clips/fake\\.gif is not really a GIF image`));
    const fakeWebp = await ask1('clips/fake.webp');
    assert.equal(fakeWebp.isError, true);
    assert.match(fakeWebp.content[0]!.text, /clips\/fake\.webp is not really a WebP image/);
  }
  const bmpShot = await shot('clips/walk.bmp');
  assert.match(bmpShot.content[0]!.text, /clips\/walk\.bmp is not a PNG, JPEG, GIF or WebP image\./);
  const bmpEvidence = await evidence('clips/walk.bmp');
  // One plain sentence: "can't be attached" once, and audio and video named (issue #576, acceptance round 1, point 5).
  assert.match(bmpEvidence.content[0]!.text, /^Evidence 1 \(clips\/walk\.bmp\) can't be attached: clips\/walk\.bmp is none of the kinds evidence takes: a PNG, JPEG, GIF or WebP image; a \.txt, \.log or \.md text file; audio \(WAV, MP3, Ogg, Opus, FLAC, M4A, AAC\); or video \(MP4, M4V, MOV, WebM, OGV\)\. Nothing was asked\.$/);
  assert.equal(store.listQuestions().length, 0, 'nothing was asked');

  // Positive branch: the real ones in the same folder are taken.
  const ok = await shot('clips/walk.gif');
  assert.equal(ok.isError, undefined, ok.content[0]!.text);
  assert.equal(store.listQuestions().length, 1);
});

test("the tool's words name GIF and WebP for screenshots and evidence", async () => {
  const { session: s } = chain(project('words'));
  const schema = JSON.stringify(z.toJSONSchema((await askTool(s)).inputSchema));
  const files = [...schema.matchAll(/"file":\{[^}]*"description":"([^"]*)"/g)].map((m) => m[1]!);
  // A screenshot file, and an evidence file in evidence.files and in review.evidence, its older form (#576).
  assert.equal(files.length, 3, 'a screenshot file and an evidence file, twice');
  for (const d of files) assert.match(d, /PNG, JPEG, GIF or WebP/);
});

test('the file viewer still shows PNG and JPEG only (decision 2026-10-14); a board post still takes PNG and JPEG only', async () => {
  const root = project('viewer');
  const { manager } = chain(root);
  await assert.rejects(manager.readImage('s', 'clips/walk.gif'), /clips\/walk\.gif is not a PNG or JPEG image\./);
  await assert.rejects(manager.readImage('s', 'clips/walk.webp'), /is not a PNG or JPEG image\./);
  // Positive branch: the viewer reads a PNG from the same folder.
  assert.equal((await manager.readImage('s', 'clips/menu.png')).type, 'image/png');
  // A board post's evidence: unchanged.
  assert.throws(() => readEvidence(root, 'clips/walk.gif'), /can't be attached: only PNG and JPEG images/);
  assert.equal(readEvidence(root, 'clips/menu.png').kind, 'png');
});

test('a kept GIF or WebP counts only where its kinds take it', () => {
  const dir = path.join(base, 'kinds');
  const gif = keepCopy(dir, 'p', 'clips/walk.gif', GIF, 'kept:');
  const webp = keepCopy(dir, 'p', 'clips/walk.webp', WEBP, 'kept:');
  assert.equal(readCopy(dir, 'p', gif, ['png', 'jpeg', 'gif', 'webp']).kind, 'gif');
  assert.equal(readCopy(dir, 'p', webp, ['png', 'jpeg', 'gif', 'webp']).kind, 'webp');
  assert.throws(() => readCopy(dir, 'p', gif, ['png', 'jpeg']), /clips\/walk\.gif is not a PNG or JPEG image\./);
  assert.throws(() => readCopy(dir, 'p', webp, ['png', 'jpeg', 'text']), /is not a PNG or JPEG image or a \.txt/);
  // Named as the other kind: refused even where both are taken.
  assert.throws(() => readCopy(dir, 'p', gif.replace('walk.gif', 'walk.webp'), ['gif', 'webp']), /is not a PNG, JPEG, GIF or WebP image/);
});

// A container project (issue #122): its files read through a fake runner that runs the container's scripts in a local
// sh, as question-copies.test.ts does.
const hasSh = spawnSync('sh', ['-c', 'readlink -f . && head -c 1 /dev/null'], { windowsHide: true }).status === 0;
test("a container project's GIF and WebP are kept as they came, for a shot and for evidence", { skip: !hasSh && 'no sh with readlink here' }, async () => {
  const root = project('box');
  const long = fs.realpathSync.native(root);
  const posix = (process.platform === 'win32' ? long.replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`) : long).replaceAll('\\', '/');
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ userName: 'Simon', projects: [{ name: 'ct', runner: 'docker', container: 'test-ct', pathInContainer: posix }] }), store, () => {}));
  manager.containerExecFor = () => (script, args, opts) => runCappedBytes('sh', ['-c', script, 'sh', ...args], opts);
  const copies = path.join(base, 'box-copies');
  manager.containerCopiesDir = () => copies;
  const info = store.createSession({ id: 'c', project: 'ct', runner: 'docker', title: 'Worker', parentId: null, permissionMode: 'default' });
  const s = new Session({
    info, store, publish: () => {}, userName: 'Simon', management: (manager as unknown as { management: Management }).management,
    runner: { cwd: posix, currentBranch: async () => null } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
  });
  const ask = await askTool(s);
  const asked = await ask.handler({ question: 'Judge', tier: 'Process', screenshots: [{ file: 'clips/walk.gif', look_for: 'x' }, { file: 'clips/walk.webp', look_for: 'x' }] }, {});
  assert.equal(asked.isError, undefined, asked.content[0]!.text);
  const review = await ask.handler({ title: 'T', tier: 'Process', review: { solving: 's', done: 'd', evidence: [{ file: 'clips/walk.webp', caption: 'c' }] } }, {});
  assert.equal(review.isError, undefined, review.content[0]!.text);
  const [first, second] = store.listQuestions();
  const [gifRef, webpRef] = first!.shots!.map((x) => x.path) as [string, string];
  assert.match(gifRef, /^container:[0-9a-f]{32}\/clips\/walk\.gif$/);
  const kept = (ref: string) => fs.readFileSync(path.join(copies, folderOf('ct'), hashOf(ref)));
  assert.ok(kept(gifRef).equals(GIF));
  assert.ok(kept(webpRef).equals(WEBP));
  assert.equal(second!.details!.evidenceFiles![0]!.file, webpRef, 'the evidence is the same copy');
  assert.equal((await manager.readImage('c', gifRef)).type, 'image/gif');
  // Refused in the container as on the disk.
  fs.writeFileSync(path.join(root, 'clips', 'fake.gif'), PNG);
  const fake = await ask.handler({ question: 'Judge', tier: 'Process', screenshots: [{ file: 'clips/fake.gif', look_for: 'x' }] }, {});
  assert.match(fake.content[0]!.text, /is not really a GIF image/);
});
