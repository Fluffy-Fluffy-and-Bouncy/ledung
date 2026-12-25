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
import { overlapProblem } from '../src/projects/lockdown.ts';
import { sensitiveFiles } from '../src/providers/codex-profile.ts';
import { LocalRunner } from '../src/runners/local-runner.ts';
import { flowPlaces, sharedFolderOf } from '../src/sessions/flow-files.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { localWorktreeHost, makeWorktree } from '../src/sessions/run-worktrees.ts';
import { realPathOrNull, sideChatToolProblem } from '../src/sessions/side-chat.ts';
import { projectSkills } from '../src/sessions/project-skills.ts';
import { readInsideProject, readStartReadingFile, sessionStartText } from '../src/sessions/start-reading.ts';
import { listTree } from '../src/sessions/tree.ts';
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

test('a list of secret files is refused, not shortened, while a linked folder is held', { timeout: HANG_MS }, async () => {
  const project = path.join(well, 'secrets');
  const linked = path.join(held, 'secrets');
  for (const d of [project, linked]) {
    fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, '.env'), 'A=1');
  }
  fs.symlinkSync(linked, path.join(project, 'link'), LINK);
  await helpers();
  const patterns = [String.raw`(^|[\\/])\.env$`];
  // The linked one by the system's real path: on Windows the temp folder may have a short name (C:\\Users\\RUNNER~1).
  const there = fs.realpathSync.native(path.join(linked, '.env'));
  assert.deepEqual((await sensitiveFiles(project, patterns)).paths.sort(), [there, path.join(project, '.env')].sort());
  fs.writeFileSync(blocked, '');
  await assert.rejects(sensitiveFiles(project, patterns), /is not answering/);
});

test("a locked project's folder stays refused while the link it is set up through can't be followed", { timeout: HANG_MS }, async () => {
  const real = path.join(well, 'locked');
  fs.mkdirSync(path.join(real, 'inner'), { recursive: true });
  const link = path.join(held, 'locked');
  fs.symlinkSync(real, link, LINK);
  await helpers();
  const refused = /is inside the locked project "secret"/;
  assert.match(overlapProblem(path.join(real, 'inner'), 'secret', [link])!, refused);
  fs.writeFileSync(blocked, '');
  assert.match(overlapProblem(path.join(real, 'inner'), 'secret', [link])!, refused);
  assert.equal(overlapProblem(path.join(well, 'other'), 'secret', [link]), null, 'and nothing else is');
});

test("a start-reading list says what a held project's folder leaves out, and its skills are not called none", { timeout: HANG_MS }, async () => {
  const folder = path.join(well, 'workflow');
  const project = path.join(held, 'listed');
  fs.mkdirSync(folder);
  fs.mkdirSync(path.join(project, '.claude', 'skills', 'one'), { recursive: true });
  fs.writeFileSync(path.join(project, '.claude', 'skills', 'one', 'SKILL.md'), 'x');
  fs.writeFileSync(path.join(project, 'CONFIG.md'), '');
  fs.writeFileSync(path.join(project, 'NOTES.md'), 'notes');
  const file = path.join(folder, 'list.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, session: { read: ['worker.md'], projectFiles: [{ path: 'NOTES.md' }] } }));
  const start = () => sessionStartText({ file, folder, projectFolder: project, projectConfig: path.join(project, 'CONFIG.md'), local: true }, { role: 'session', title: 'x' }, (f) => readInsideProject(project, f));
  await helpers();
  const whole = await start();
  assert.match(whole!, /worker\.md/);
  assert.match(whole!, /NOTES\.md/);
  assert.doesNotMatch(whole!, /can't be read now/);
  assert.deepEqual((await projectSkills(project)).claude.map((s) => s.name), ['one']);
  fs.writeFileSync(blocked, '');
  const short = await start();
  assert.match(short!, /worker\.md/, 'what can be read is still named');
  assert.doesNotMatch(short!, /NOTES\.md/);
  assert.match(short!, /can't be read now\. .*is not answering/);
  await assert.rejects(projectSkills(project), /is not answering/);
});

/** A Ledung whose sessions start as far as asking their folder: there is no Claude Code here to go on with. */
async function withManagers(projects: Record<string, string>, workflows: object[], profile: string | null, run: (t: { manager: SessionManager; store: Store; tried: string[]; record: () => string[] }) => Promise<void>): Promise<void> {
  const tried: string[] = [];
  const prepare = LocalRunner.prototype.prepare;
  LocalRunner.prototype.prepare = async function (this: LocalRunner) {
    await folderFs.answers(this.cwd);
    tried.push(path.basename(this.cwd));
    throw new Error('no Claude Code in tests');
  };
  const store = new Store(openDatabase(':memory:'));
  const config = parseConfig({ browseRoots: [base], workflows, projects: Object.entries(projects).map(([name, p]) => ({ name, runner: 'local', path: p })) });
  const manager = refuseRealSignInStores(new SessionManager(config, store, () => {}));
  try {
    for (const name of Object.keys(projects)) {
      store.createSession({ id: `m-${name}`, project: name, runner: 'local', title: name, parentId: null, permissionMode: 'default', role: 'manager', profile });
      store.updateSession(`m-${name}`, { status: 'running', claudeSessionId: `cc-${name}` });
      manager.projectStore.setManager(name, `m-${name}`);
    }
    await helpers((h) => manager.setHeldFolders(h));
    await run({ manager, store, tried, record: () => JSON.parse(store.getMeta('managers-at-stop')!) as string[] });
  } finally {
    LocalRunner.prototype.prepare = prepare;
    manager.detachAll();
  }
}

async function until(what: string, ok: () => boolean): Promise<void> {
  for (const end = Date.now() + WAIT_MS; !ok();) {
    assert.ok(Date.now() < end, what);
    await new Promise((r) => setTimeout(r, 50));
  }
}

test('a manager whose folder is held at start waits for it, across a restart too, and is resumed once it answers', { timeout: HANG_MS }, async () => {
  await withManagers({ held, well }, [], null, async ({ manager, store, tried, record }) => {
    fs.writeFileSync(blocked, '');
    const found = manager.managersRunningAtStop([]);
    store.markUnfinishedSessionsEnded('Ledung stopped.');
    await manager.resumeManagersAtStart(found);
    assert.deepEqual(tried, ['well'], 'the other one is not kept waiting');
    assert.equal(store.getSession('m-held')!.status, 'ended');
    // Ledung or the computer restarted meanwhile: the next start finds it, and only it.
    assert.deepEqual(record(), ['m-held']);
    const said = () => store.listMessages('m-held').filter((m) => /by itself when its folder answers/.test(String(m.data?.text))).length;
    assert.equal(said(), 1);
    // One that never got a conversation can't be resumed at all: nothing is promised.
    store.createSession({ id: 'w-early', project: 'held', runner: 'local', title: 'early', parentId: null, permissionMode: 'default' });
    store.updateSession('w-early', { status: 'ended' });
    await assert.rejects(manager.resume('w-early'), /before it got going/);
    assert.deepEqual(store.listMessages('w-early'), []);
    fs.rmSync(blocked);
    await until('resumed by itself', () => tried.includes('held'));
    assert.deepEqual(tried, ['well', 'held']);
    assert.deepEqual(record(), [], 'and the record is spent');
  });
});

test("a manager refused because its workflow's folder is held waits for that one", { timeout: HANG_MS }, async () => {
  const folder = path.join(held, 'process');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'profiles.json'), JSON.stringify({ version: 1, profiles: { lean: {} } }));
  await withManagers({ well }, [{ name: 'team', folder, managerFile: 'lead.md', sessionFile: 'worker.md', projectConfig: 'cfg.md', profilesFile: 'profiles.json' }], 'lean', async ({ manager, store, tried, record }) => {
    fs.writeFileSync(blocked, '');
    const found = manager.managersRunningAtStop([]);
    store.markUnfinishedSessionsEnded('Ledung stopped.');
    await manager.resumeManagersAtStart(found);
    assert.deepEqual(tried, [], 'refused before its own folder is asked');
    assert.equal(store.getSession('m-well')!.status, 'ended', 'not left as if it were starting');
    assert.deepEqual(record(), ['m-well']);
    fs.rmSync(blocked);
    await until('resumed by itself', () => (tried as string[]).includes('well'));
  });
});

test('Ledung stopped while managers are still coming back leaves them all for the next start', { timeout: HANG_MS }, async () => {
  await withManagers({ well }, [], null, async ({ manager, store, record }) => {
    const found = manager.managersRunningAtStop([]);
    store.markUnfinishedSessionsEnded('Ledung stopped.');
    let go = () => {};
    const gate = new Promise<void>((r) => { go = r; });
    (manager as unknown as { startResumed(id: string): Promise<unknown> }).startResumed = async (id: string) => { await gate; return store.getSession(id); };
    // One that is up already when Ledung is stopped.
    store.createSession({ id: 'm-up', project: 'well', runner: 'local', title: 'up', parentId: null, permissionMode: 'default', role: 'manager' });
    store.updateSession('m-up', { status: 'idle' });
    (manager as unknown as { live: Map<string, unknown> }).live.set('m-up', { get info() { return store.getSession('m-up')!; }, detach: () => {}, stop: async () => { go(); await coming; } });
    const coming = manager.resumeManagersAtStart(found);
    await manager.shutdown();
    assert.deepEqual(record().sort(), ['m-up', 'm-well'], 'what the stop wrote stays');
  });
});

test('one link that never answers is left out of its folder\'s list; the rest is shown', { timeout: HANG_MS }, async () => {
  const folder = path.join(well, 'listed');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'a.md'), 'a');
  fs.symlinkSync(held, path.join(folder, 'dead'), LINK);
  // The stand-in goes by the path asked for: this one is the drive the link leads to, dead by itself.
  process.env.BLOCKED_DIR = path.join(folder, 'dead');
  try {
    assert.equal(await startFolderHelpers({ roots: () => [held, well], times: { readMs: 1000 } }), true);
    fs.writeFileSync(blocked, '');
    assert.deepEqual((await listTree(well, 'listed', { refused: [], hiddenFrom: [] })).entries.map((e) => e.name), ['a.md']);
    assert.match(readStartReadingFile(path.join(folder, 'dead')).problem!, /can't be read now/);
  } finally {
    process.env.BLOCKED_DIR = held;
  }
});
