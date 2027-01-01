// File access through the helpers (issue #840): the same answers as node:fs, a folder that doesn't answer held apart from
// one that is only slow, and none of Ledung's modules reading a project folder any other way.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { driveOf, folderFs, FolderHeldError, heldFolders, placeOf, startFolderHelpers, stopFolderHelpers } from '../src/platform/folder-fs.ts';
import { readProjectFile } from '../src/sessions/files.ts';
import { readWorkflowNudges } from '../src/sessions/workflow-nudges.ts';
import { readStartReadingFile } from '../src/sessions/start-reading.ts';
import { checkFolder } from '../src/sessions/workflow.ts';
import type { HeldFolder } from '../src/shared/protocol.ts';
import { heldFolderText } from '../web/src/heldFolder.ts';
import { removeTemp } from './temp.ts';
import { HANG_MS, WAIT_MS } from './limits.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-folder-fs-')));
const held = path.join(base, 'held');
const well = path.join(base, 'well');
const blocked = path.join(base, 'blocked-now');
const seen = path.join(base, 'seen.txt');
const fixture = pathToFileURL(path.join(import.meta.dirname, 'fixtures', 'blocked-folder.ts')).href;
const saved = { ...process.env };

before(() => {
  for (const d of [held, well]) {
    fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, 'a.txt'), 'hello');
  }
  fs.writeFileSync(seen, '');
  // The stand-in is loaded in the helpers this test starts, never in the test itself.
  Object.assign(process.env, { BLOCKED_DIR: held, BLOCKED_WHILE: blocked, BLOCKED_SEEN: seen, NODE_OPTIONS: `--import=${fixture}` });
});
afterEach(() => {
  fs.rmSync(blocked, { force: true });
  stopFolderHelpers();
});
after(() => {
  for (const k of ['BLOCKED_DIR', 'BLOCKED_WHILE', 'BLOCKED_SEEN', 'NODE_OPTIONS']) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  removeTemp(base);
});

async function until(what: string, ok: () => boolean): Promise<void> {
  for (const end = Date.now() + WAIT_MS; !ok();) {
    if (Date.now() > end) throw new Error(`${what} did not happen`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** What one call gives, as plain values: its result, or its error's code. */
const outcome = (f: () => unknown): unknown => {
  try {
    return f() ?? null;
  } catch (e) {
    return { code: (e as NodeJS.ErrnoException).code };
  }
};

test('through the helpers every call gives what node:fs gives, errors and bytes included', { timeout: HANG_MS }, async () => {
  assert.equal(await startFolderHelpers({ roots: () => [held, well] }), true);
  const at = (n: string) => path.join(well, n);
  const bytes = crypto.randomBytes(700_000);
  folderFs.writeFileSync(at('b.bin'), bytes, { flag: 'wx' });
  assert.deepEqual(fs.readFileSync(at('b.bin')), bytes);
  const reads: [string, () => unknown, () => unknown][] = [
    ['read', () => folderFs.readFileSync(at('b.bin')), () => fs.readFileSync(at('b.bin'))],
    ['text', () => folderFs.readFileSync(at('a.txt'), 'utf8'), () => fs.readFileSync(at('a.txt'), 'utf8')],
    ['missing', () => folderFs.readFileSync(at('no')), () => fs.readFileSync(at('no'))],
    ['a folder read', () => folderFs.readFileSync(well), () => fs.readFileSync(well)],
    ['names', () => folderFs.readdirSync(well), () => fs.readdirSync(well)],
    ['entries', () => folderFs.readdirSync(base, { withFileTypes: true }).map((e) => [e.name, e.isDirectory(), e.isFile()]), () => fs.readdirSync(base, { withFileTypes: true }).map((e) => [e.name, e.isDirectory(), e.isFile()])],
    ['real path', () => folderFs.realpathSync.native(at('a.txt')), () => fs.realpathSync.native(at('a.txt'))],
    ['exists', () => [folderFs.existsSync(well), folderFs.existsSync(at('no'))], () => [fs.existsSync(well), fs.existsSync(at('no'))]],
    ['stat', () => { const s = folderFs.statSync(at('b.bin')); return [s.size, s.mtimeMs, s.ino, s.isFile(), s.isDirectory()]; }, () => { const s = fs.statSync(at('b.bin')); return [s.size, s.mtimeMs, s.ino, s.isFile(), s.isDirectory()]; }],
    ['over a file', () => folderFs.writeFileSync(at('a.txt'), 'x', { flag: 'wx' }), () => fs.writeFileSync(at('a.txt'), 'x', { flag: 'wx' })],
    ['a folder made twice', () => folderFs.mkdirSync(well), () => fs.mkdirSync(well)],
  ];
  for (const [name, ours, nodes] of reads) assert.deepEqual(outcome(ours), outcome(nodes), name);
  assert.equal((outcome(() => folderFs.readFileSync(at('no'))) as { code: string }).code, 'ENOENT');
  assert.deepEqual(folderFs.hashSync(at('b.bin')), { size: bytes.length, sha: crypto.createHash('sha256').update(bytes).digest('hex') });
  assert.deepEqual(folderFs.headSync(at('b.bin'), 10), { size: bytes.length, bytes: bytes.subarray(0, 10) });
  // A range as a video's player asks for it, both ends included; more than one part long.
  const parts: Buffer[] = [];
  for await (const c of folderFs.createReadStream(at('b.bin'), { start: 5, end: 600_000 })) parts.push(c as Buffer);
  assert.deepEqual(Buffer.concat(parts), bytes.subarray(5, 600_001));
  folderFs.linkSync(at('a.txt'), at('l.txt'));
  folderFs.renameSync(at('l.txt'), at('m.txt'));
  folderFs.appendFileSync(at('m.txt'), '!');
  assert.equal(fs.readFileSync(at('a.txt'), 'utf8'), 'hello!');
  folderFs.writeFileSync(at('a.txt'), 'hello');
  for (const n of ['m.txt', 'b.bin']) folderFs.rmSync(at(n));
  assert.deepEqual(fs.readdirSync(well), ['a.txt']);
});

test('calls in a row are made by the same helpers: none is started for each', { timeout: HANG_MS }, async () => {
  assert.equal(await startFolderHelpers({ roots: () => [well] }), true);
  // A start of Node takes some 100 ms and a call well under one, so a start per call would take half a minute.
  const from = Date.now();
  for (let i = 0; i < 300; i++) folderFs.statSync(well);
  await Promise.all(Array.from({ length: 100 }, () => folderFs.promises.stat(well)));
  assert.ok(Date.now() - from < 10_000, `400 calls took ${Date.now() - from} ms`);
});

test('a held folder costs one short wait, says what it is, leaves the others alone, and comes back by itself', { timeout: HANG_MS }, async () => {
  const told: HeldFolder[][] = [];
  const start = async () => assert.equal(await startFolderHelpers({ roots: () => [held, well], onChange: (h) => told.push(h), times: { slowMs: 200, probeMs: 300, retryMs: 100 } }), true);
  await start();
  // Read while it answers, so what is known of it can be told from what is not there.
  const nudges = path.join(held, 'nudges.json');
  fs.writeFileSync(nudges, JSON.stringify({ version: 1, nudges: [{ role: 'manager', contextAtLeast: 1, text: 'Clear yourself.' }] }));
  assert.equal(readWorkflowNudges(nudges).problem, null);
  assert.equal(checkFolder({ projectConfig: 'a.txt' } as never, held, undefined, () => true).exists, true);
  // New helpers: on a busy computer one of those reads may have been slow, and a look at the folder begun for it could
  // still be waiting. It would find the folder held in what is left of its own time, not after the read below.
  stopFolderHelpers();
  await start();
  // Two calls at once, elsewhere: both helpers are there afterwards, so the read below waits for the folder alone.
  await Promise.all([folderFs.answers(well), folderFs.answers(well)]);

  fs.writeFileSync(blocked, '');
  const from = Date.now();
  assert.throws(() => folderFs.readFileSync(path.join(held, 'a.txt')), (e: Error) => e instanceof FolderHeldError && e.folder === held);
  assert.ok(Date.now() - from >= 500, 'only after the call and the look at its folder both went unanswered');
  assert.deepEqual(heldFolders().map((h) => h.folder), [held]);
  assert.ok(Math.abs(heldFolders()[0]!.since - from) < 400, 'since the call that found it');
  assert.equal(folderFs.readFileSync(path.join(well, 'a.txt'), 'utf8'), 'hello');
  await assert.rejects(folderFs.answers(held), FolderHeldError);
  await folderFs.answers(well);

  // Nothing reads "held" as "not there".
  assert.throws(() => readProjectFile(held, 'a.txt'), /is not answering/);
  assert.throws(() => readProjectFile(well, 'no.txt'), /There is no file no\.txt/);
  const known = readWorkflowNudges(nudges);
  assert.deepEqual(known.problem === null && known.nudges.map((n) => n.text), ['Clear yourself.']);
  const list = readStartReadingFile(path.join(held, 'start.json'));
  assert.match('problem' in list ? String(list.problem) : '', /can't be read now: .*is not answering/);
  assert.equal(checkFolder({ projectConfig: 'a.txt' } as never, held, undefined, () => true).exists, null);

  fs.rmSync(blocked);
  await until('the folder coming back', () => heldFolders().length === 0);
  assert.equal(folderFs.readFileSync(path.join(held, 'a.txt'), 'utf8'), 'hello');
  assert.deepEqual(told.map((h) => h.map((x) => x.folder)), [[held], []]);
});

test('one thing that never answers in a folder that does is given up alone', { timeout: HANG_MS, skip: process.platform === 'win32' && 'no named pipes in folders on Windows' }, async () => {
  assert.equal(await startFolderHelpers({ roots: () => [well], times: { slowMs: 100, probeMs: WAIT_MS, readMs: 400 } }), true);
  // Opening a pipe nobody writes to waits for ever: slow, but its folder is fine.
  const pipe = path.join(well, 'pipe');
  assert.equal(spawnSync('mkfifo', [pipe], { env: saved as NodeJS.ProcessEnv }).status, 0);
  try {
    assert.throws(() => folderFs.readFileSync(pipe), { code: 'ETIMEDOUT' });
    assert.deepEqual(heldFolders(), []);
    assert.equal(folderFs.readFileSync(path.join(well, 'a.txt'), 'utf8'), 'hello');
  } finally {
    fs.rmSync(pipe);
  }
});

test('what is held together: a drive, a folder macOS guards, or the nearest folder Ledung knows', () => {
  const mac = (p: string) => driveOf(p, 'darwin', '/Users/me');
  assert.equal(mac('/Volumes/dev/projects/a/b.ts'), '/Volumes/dev');
  assert.equal(mac('/Users/me/Documents/x/y'), '/Users/me/Documents');
  assert.equal(mac('/Users/me/Documentsx/y'), null);
  assert.equal(mac('/Users/me/code/y'), null);
  assert.equal(driveOf('/mnt/nas/a', 'linux', '/home/me'), '/mnt/nas');
  assert.equal(driveOf('/home/me/a', 'linux', '/home/me'), null);
  assert.equal(driveOf('d:\\work\\a', 'win32', 'C:\\Users\\me', 'C:'), 'D:\\');
  assert.equal(driveOf('C:\\work\\a', 'win32', 'C:\\Users\\me', 'C:'), null);
  assert.equal(driveOf('\\\\nas\\share\\a\\b', 'win32', 'C:\\Users\\me', 'C:'), '\\\\nas\\share');
  // The temp folder is on no such drive on any of them (CI's Windows may have it on another drive than C:).
  if (driveOf(well) === null) {
    assert.deepEqual(placeOf(path.join(well, 'sub', 'a.txt'), [base, well]), { key: well, folder: path.join(well, 'sub') });
    assert.deepEqual(placeOf(well, [well]), { key: well, folder: well });
  }
});

test('the stand-in sees what a core does in the held folder, so an empty record means it did nothing', { timeout: HANG_MS }, async () => {
  const main = path.join(base, 'main.ts');
  fs.writeFileSync(main, "import fs from 'node:fs';\nfs.statSync(process.env.BLOCKED_DIR);\n");
  fs.writeFileSync(blocked, '');
  const core = spawn(process.execPath, [main], { env: process.env, stdio: 'ignore' });
  const gone = new Promise<number | null>((r) => core.once('exit', r));
  await until('the record', () => fs.readFileSync(seen, 'utf8') !== '');
  assert.match(fs.readFileSync(seen, 'utf8'), /^main thread: statSync /);
  assert.equal(core.exitCode, null, 'and it is held there');
  fs.rmSync(blocked);
  assert.equal(await gone, 0, 'until the folder answers');
  fs.writeFileSync(seen, '');
});

test('the banner names the folder, the time and what to do, for the system Ledung runs on', () => {
  const mac = heldFolderText({ folder: '/Volumes/dev', since: 0, platform: 'darwin' }, () => '03:10');
  assert.match(mac, /^\/Volumes\/dev has not answered since 03:10: macOS is holding file access there\./);
  assert.match(mac, /everything else works/);
  assert.match(mac, /What to do: .*restart the Mac/);
  const pc = heldFolderText({ folder: 'D:\\', since: 0, platform: 'win32' }, () => '03:10');
  assert.ok(!pc.includes('macOS') && !pc.includes('the Mac'), pc);
  const app = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'src', 'App.tsx'), 'utf8');
  assert.match(app, /ledung\.heldFolders\.map\(/);
});

/** The modules that use node:fs themselves, by what of Ledung's own they read: never a folder a project or a workflow is in. */
const OWN_FILES: Record<string, string[]> = {
  "the table every call goes through, and the constants beside it": ['platform/folder-ops.ts', 'platform/folder-fs.ts'],
  "the data folder, the config and the folders beside them": [
    'accounts/about-file.ts', 'accounts/codex-account.ts', 'accounts/signin-store.ts', 'accounts/store.ts', 'board/attachments.ts', 'board/board.ts',
    'config-watch.ts', 'config-write.ts', 'config.ts', 'host/client.ts', 'main.ts', 'platform/exercised.ts', 'platform/not-answering.ts', 'platform/paths.ts',
    'platform/running.ts', 'platform/safe-write.ts', 'remote/admin.ts', 'remote/link.ts', 'remote/linked-files.ts', 'remote/linked-outbox.ts',
    'remote/linked.ts', 'remote/stream-kinds.ts', 'secrets/live.ts', 'secrets/runtime.ts', 'secrets/vault.ts', 'server/acme.ts', 'server/push.ts',
    'server/security.ts', 'server/tunnel-tls.ts', 'sessions/boundary.ts', 'sessions/chat-images.ts', 'sessions/container-files.ts',
    'sessions/explain.ts', 'sessions/outbox.ts', 'sessions/side-chat.ts', 'store/trim.ts', 'usage/publisher.ts',
  ],
  "Ledung's program, the page and its plugins": ['server/server.ts', 'server/source.ts', 'server/static-files.ts', 'sessions/webp.ts', 'update/launcher.ts', 'update/updater.ts'],
  "programs, shortcuts and the system's own files": [
    'platform/background.ts', 'platform/desktop-app.ts', 'platform/gpu.ts', 'platform/memory.ts', 'platform/process-control.ts', 'platform/shortcuts.ts',
    'platform/tray.ts', 'runners/claude-program.ts', 'runners/shell-run.ts',
  ],
  "processes of their own, outside the core": ['gh/install.ts', 'gh/stand-in.ts', 'host/host.ts', 'host/protocol.ts', 'providers/antigravity-hook-main.ts', 'providers/antigravity-hook.ts', 'providers/codex-hook-main.ts', 'providers/codex-hook.ts', 'providers/vibe-hook-main.ts'],
  "Vibe's home folder, which is Ledung's, and its sessions' tool sockets": ['providers/acp-tools.ts', 'providers/vibe.ts', 'providers/vibe-hook.ts'],
  "an Antigravity session's home folder, which is Ledung's, and the PATH's folders": ['providers/antigravity.ts'],
  "Ledung's own program and folders for a Vibe session on Windows, and Git's to copy; the project's side goes through folderFs": ['providers/vibe-windows.ts'],
  "the links to installed programs, in the PATH's folders and where they are installed": ['providers/vibe-fixed.ts'],
  "Claude Code's and Codex's folders in the home folder; the project's side of each goes through folderFs": [
    'providers/codex-profile.ts', 'runners/codex-job.ts', 'runners/local-runner.ts', 'sessions/conversation-copy.ts',
  ],
  "a session's copies and temp files; the project's side of each goes through folderFs": ['projects/lockdown.ts', 'sessions/manager.ts', 'sessions/project-skills.ts', 'sessions/session.ts'],
};

test('no module of the core reads files past the helpers unless it is named here with what it reads', () => {
  const src = path.join(import.meta.dirname, '..', 'src');
  const using = (fs.readdirSync(src, { recursive: true }) as string[]).map((f) => f.split(path.sep).join('/')).filter((f) => f.endsWith('.ts'))
    .filter((f) => /from 'node:fs(?:\/promises)?'/.test(fs.readFileSync(path.join(src, f), 'utf8'))).sort();
  assert.ok(using.includes('platform/folder-ops.ts'), 'the search finds them');
  assert.deepEqual(using, Object.values(OWN_FILES).flat().sort(), 'a module that reads a project, session or workflow folder uses folderFs (src/platform/folder-fs.ts, issue #840); one that reads only Ledung\'s own files is added here with what they are');
});
