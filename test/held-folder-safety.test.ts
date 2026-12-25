// What Ledung decides while a folder doesn't answer (issue #840, self-check of PR #841): a check that can't be made
// refuses, it never passes; a file replaced while it is read is never sent as a mix; and what waited for the folder goes
// on by itself when it answers.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseConfig } from '../src/config.ts';
import { folderFs, startFolderHelpers, stopFolderHelpers } from '../src/platform/folder-fs.ts';
import { LocalRunner } from '../src/runners/local-runner.ts';
import { flowPlaces, sharedFolderOf } from '../src/sessions/flow-files.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { localWorktreeHost, makeWorktree } from '../src/sessions/run-worktrees.ts';
import { realPathOrNull, sideChatToolProblem } from '../src/sessions/side-chat.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import type { HeldFolder } from '../src/shared/protocol.ts';
import { HANG_MS, WAIT_MS } from './limits.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { removeTemp } from './temp.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-held-safety-')));
const held = path.join(base, 'held');
const well = path.join(base, 'well');
const blocked = path.join(base, 'blocked-now');
const LINK = process.platform === 'win32' ? 'junction' : 'dir';
const ENV = ['BLOCKED_DIR', 'BLOCKED_WHILE', 'BLOCKED_SEEN', 'NODE_OPTIONS', 'HOME', 'USERPROFILE', 'LEDUNG_DATA_DIR'];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

before(() => {
  for (const d of [held, well, path.join(base, 'data')]) fs.mkdirSync(d);
  const fixture = pathToFileURL(path.join(import.meta.dirname, 'fixtures', 'blocked-folder.ts')).href;
  // Loaded in the helpers this test starts, never in the test itself.
  Object.assign(process.env, { BLOCKED_DIR: held, BLOCKED_WHILE: blocked, BLOCKED_SEEN: path.join(base, 'seen.txt'), NODE_OPTIONS: `--import=${fixture}`, HOME: base, USERPROFILE: base, LEDUNG_DATA_DIR: path.join(base, 'data') });
});
afterEach(() => {
  fs.rmSync(blocked, { force: true });
  stopFolderHelpers();
});
after(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  removeTemp(base);
});

const helpers = async (onChange?: (h: HeldFolder[]) => void) => assert.equal(await startFolderHelpers({ roots: () => [held, well], onChange }), true);

test('a side chat reads nothing it can\'t check: a link out of a held folder is refused as before the hold', { timeout: HANG_MS }, async () => {
  fs.mkdirSync(path.join(base, 'outside'));
  fs.writeFileSync(path.join(base, 'outside', 's.txt'), 'secret');
  fs.writeFileSync(path.join(held, 'own.txt'), 'own');
  fs.symlinkSync(path.join(base, 'outside'), path.join(held, 'link'), LINK);
  await helpers();
  const ask = (f: string) => sideChatToolProblem('Read', { file_path: f }, held, realPathOrNull);
  assert.equal(ask('own.txt'), null);
  assert.match(ask(path.join('link', 's.txt'))!, /only inside/);
  fs.writeFileSync(blocked, '');
  assert.match(ask(path.join('link', 's.txt'))!, /is not answering/);
});

test("a flow is not saved while it can't be told whether it is a shared workflow's; it is still read", { timeout: HANG_MS }, async () => {
  const project = path.join(well, 'project');
  const flows = path.join(project, '.ledung', 'workflow');
  fs.mkdirSync(flows, { recursive: true });
  fs.writeFileSync(path.join(flows, 'flow.json'), '{}');
  const shared = path.join(held, 'shared');
  fs.mkdirSync(path.join(shared, '.ledung'), { recursive: true });
  // The shared workflow's flow folder leads into the project's: saving there would change every follower's flow.
  fs.symlinkSync(flows, path.join(shared, '.ledung', 'workflow'), LINK);
  const config = parseConfig({ browseRoots: [base], projects: [{ name: 'p', runner: 'local', path: project }] });
  const workflows = [{ name: 'team', folder: shared }] as unknown as Parameters<typeof sharedFolderOf>[1];
  const places = () => flowPlaces(config.projects[0]!, undefined, undefined, workflows);
  await helpers();
  assert.equal(sharedFolderOf(project, workflows)?.name, 'team');
  assert.ok(places()[0]!.readOnly);
  fs.writeFileSync(blocked, '');
  const place = places()[0]!;
  assert.deepEqual((await place.read(['flow.json'])).get('flow.json'), { text: '{}' });
  await assert.rejects(async () => place.write!([{ path: 'flow.json', text: '{"x":1}' }] as never), /is not answering/);
  assert.equal(fs.readFileSync(path.join(flows, 'flow.json'), 'utf8'), '{}');
});

test('a file replaced while it is read ends the stream; one left alone comes whole', { timeout: HANG_MS }, async () => {
  const file = path.join(well, 'big.bin');
  fs.writeFileSync(file, Buffer.alloc(1024 * 1024, 'a'));
  await helpers();
  const read = async (afterFirst: () => void) => {
    let size = 0;
    for await (const part of folderFs.createReadStream(file) as AsyncIterable<Buffer>) {
      if (!size) afterFirst();
      size += part.length;
    }
    return size;
  };
  assert.equal(await read(() => {}), 1024 * 1024);
  await assert.rejects(read(() => {
    fs.writeFileSync(`${file}.new`, Buffer.alloc(1024 * 1024, 'b'));
    fs.renameSync(`${file}.new`, file);
  }), /replaced while it was read/);
});

test("a run whose worktree is made keeps it when its setup command can't start there", { timeout: HANG_MS }, async () => {
  const repo = path.join(held, 'repo');
  fs.mkdirSync(repo);
  const env = { ...process.env, NODE_OPTIONS: '' };
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { env, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  await helpers();
  const host = localWorktreeHost(repo, (command, cwd) => {
    // The folder stops answering between git's part and the setup command.
    fs.writeFileSync(blocked, '');
    return { command, args: [], cwd, env: {} } as never;
  });
  const made = await makeWorktree(host, { id: 'run-1', ref: null }, {} as never, 'npm install');
  assert.match(made.setupProblem!, /is not answering/);
  assert.ok(fs.existsSync(made.worktree.path));
});

test('a manager whose folder is held at start waits for it, across a restart too, and is resumed once it answers', { timeout: HANG_MS }, async () => {
  const tried: string[] = [];
  const prepare = LocalRunner.prototype.prepare;
  // The real start asks the folder first; this test has no Claude Code to go on with.
  LocalRunner.prototype.prepare = async function (this: LocalRunner) {
    await folderFs.answers(this.cwd);
    tried.push(path.basename(this.cwd));
    throw new Error('no Claude Code in tests');
  };
  const store = new Store(openDatabase(':memory:'));
  const config = parseConfig({ browseRoots: [base], projects: [['held', held], ['well', well]].map(([name, p]) => ({ name, runner: 'local', path: p })) });
  const manager = refuseRealSignInStores(new SessionManager(config, store, () => {}));
  try {
    for (const name of ['held', 'well']) {
      store.createSession({ id: `m-${name}`, project: name, runner: 'local', title: name, parentId: null, permissionMode: 'default', role: 'manager' });
      store.updateSession(`m-${name}`, { status: 'running', claudeSessionId: `cc-${name}` });
      manager.projectStore.setManager(name, `m-${name}`);
    }
    await helpers((h) => manager.setHeldFolders(h));
    fs.writeFileSync(blocked, '');
    const found = manager.managersRunningAtStop([]);
    store.markUnfinishedSessionsEnded('Ledung stopped.');
    await manager.resumeManagersAtStart(found);
    assert.deepEqual(tried, ['well'], 'the other one is not kept waiting');
    assert.equal(store.getSession('m-held')!.status, 'ended');
    // Ledung or the computer restarted meanwhile: the next start finds it, and only it.
    assert.deepEqual(JSON.parse(store.getMeta('managers-at-stop')!), ['m-held']);
    fs.rmSync(blocked);
    for (const end = Date.now() + WAIT_MS; !tried.includes('held');) {
      assert.ok(Date.now() < end, 'resumed by itself');
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.deepEqual(tried, ['well', 'held']);
    assert.deepEqual(JSON.parse(store.getMeta('managers-at-stop')!), [], 'and the record is spent');
  } finally {
    LocalRunner.prototype.prepare = prepare;
    manager.detachAll();
  }
});
