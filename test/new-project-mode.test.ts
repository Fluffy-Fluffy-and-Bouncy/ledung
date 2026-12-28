// New projects start in Auto (issue #859; Martin, 2026-12-28: "Auto mode should be the standard when starting new
// projects", Ledung question #3485: "a — Auto for everyone, no new setting"), whichever way they are made; a mode given
// wins, Ask included; a project from before with no mode stored stays in Ask. No agent is ever started: the local
// runner's prepare refuses.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig, parseProject, type ProjectConfig } from '../src/config.ts';
import { LocalRunner } from '../src/runners/local-runner.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { Management } from '../src/sessions/management.ts';
import { Session } from '../src/sessions/session.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import type { PermissionMode, ProjectInfo } from '../src/shared/protocol.ts';
import { helperApprovalText } from '../web/src/helper/helperNav.ts';
import { changedFields, emptySettings, settingsOf, toApi } from '../web/src/projects/projectSettings.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const prepare = LocalRunner.prototype.prepare;
LocalRunner.prototype.prepare = async function () { throw new Error('no agent in tests'); };
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-new-project-mode-')));
const made: SessionManager[] = [];
after(async () => {
  for (const m of made) await m.shutdown().catch(() => {});
  LocalRunner.prototype.prepare = prepare;
  await removeTemp(base);
});

type Inner = { projectStore: { add(c: ProjectConfig): unknown; get(n: string): { config: ProjectConfig } }; management: Management };

function ledung(config: Record<string, unknown> = {}) {
  const root = fs.mkdtempSync(path.join(base, 'l-'));
  const at = (name: string) => {
    const folder = path.join(root, name);
    fs.mkdirSync(folder, { recursive: true });
    return folder;
  };
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ browseRoots: [root], projectsFolder: root, idleStopMinutes: 0, ...config }), store, () => {}));
  made.push(manager);
  const inner = manager as unknown as Inner;
  const info = (name: string): ProjectInfo => manager.projects().find((p) => p.name === name)!;
  /** The mode its manager and a session of it really start in. */
  const starts = async (name: string) => ({
    manager: (await manager.start(name, undefined, { role: 'manager' })).permissionMode,
    session: (await manager.start(name, undefined, { provider: 'claude' })).permissionMode,
  });
  /** A project as an older Ledung left it in the database: no mode stored. */
  const older = (name: string) => inner.projectStore.add(parseProject({ name, runner: 'local', path: at(name) }));
  store.createSession({ id: 'asker', project: 'elsewhere', runner: 'local', title: 'Manager: elsewhere', parentId: null, permissionMode: 'auto', role: 'manager' });
  return { manager, inner, info, starts, older, at };
}

const BOTH = (mode: PermissionMode) => ({ manager: mode, session: mode });

test("a project from the page's form starts in Auto unless another mode is picked; Ask picked is Ask", async () => {
  const { manager, info, starts, at } = ledung();
  assert.equal(emptySettings().permissionMode, 'auto', 'the form shows Auto from the start');
  manager.addProject({ ...toApi(emptySettings('plain'), null), runner: 'local', path: at('plain') } as never);
  assert.equal(info('plain').permissionMode, 'auto');
  assert.deepEqual(await starts('plain'), BOTH('auto'));
  for (const mode of ['default', 'acceptEdits', 'plan'] as const) {
    manager.addProject({ ...toApi({ ...emptySettings(mode), permissionMode: mode }, null), runner: 'local', path: at(mode) } as never);
    assert.equal(info(mode).permissionMode, mode);
    assert.deepEqual(await starts(mode), BOTH(mode));
  }
  // The form's third way: a new folder.
  for (const [name, mode] of [['fresh', 'auto'], ['fresh-ask', 'default']] as const) {
    await manager.createProject({ github: false, settings: toApi({ ...emptySettings(name), permissionMode: mode }, null) as never });
    assert.deepEqual(await starts(name), BOTH(mode), name);
  }
});

test("a manager's and the Ledung Helper's add_project and create_project: Auto with no mode given, else the mode given", async () => {
  // The Helper's two tools end in the same two calls as a manager's (Management.addProject and createProject).
  const { inner, starts, at } = ledung();
  const m = inner.management;
  await m.addProject('asker', { name: 'added', folder: at('added') });
  await m.addProject('asker', { name: 'added-ask', folder: at('added-ask'), permissionMode: 'default' });
  await m.createProject('asker', { name: 'created' });
  await m.createProject('asker', { name: 'created-ask', permissionMode: 'default' });
  assert.deepEqual(await starts('added'), BOTH('auto'));
  assert.deepEqual(await starts('added-ask'), BOTH('default'));
  assert.deepEqual(await starts('created'), BOTH('auto'));
  assert.deepEqual(await starts('created-ask'), BOTH('default'));
});

test('a project from before with no mode stored stays in Ask: started, shown in its settings and saved from them', async () => {
  const { manager, info, starts, older } = ledung();
  older('old');
  assert.equal(info('old').permissionMode, null, 'premise: none stored');
  assert.deepEqual(await starts('old'), BOTH('default'));
  const shown = settingsOf(info('old'));
  assert.equal(shown.permissionMode, 'default', 'its settings show Ask');
  assert.deepEqual(changedFields(shown, settingsOf(info('old'))), [], 'nothing unsaved by just opening them');
  // Saving something else leaves it in Ask.
  manager.updateProject('old', toApi({ ...shown, model: 'haiku' }, info('old')) as never);
  assert.equal(info('old').model, 'haiku', 'premise: saved');
  assert.equal(settingsOf(info('old')).permissionMode, 'default');
  assert.equal((await manager.start('old', undefined, { provider: 'claude' })).permissionMode, 'default');
});

test('null in set_project_settings is Ask, for a project made in Auto too: a save never brings Auto back', async () => {
  const { inner, manager, starts, at } = ledung();
  manager.addProject({ name: 'shop', runner: 'local', path: at('shop') } as never);
  assert.equal(inner.projectStore.get('shop').config.permissionMode, 'auto', 'premise');
  // A manager whose project has the settings tools; a stricter mode is saved unasked.
  manager.addProject({ name: 'lead', runner: 'local', path: at('lead'), projectSettingsTools: true } as never);
  const lead = await manager.start('lead', undefined, { role: 'manager' });
  assert.match(inner.management.setProjectSettings(lead.id, { project: 'shop', permissionMode: null }), /^Saved permissionMode for "shop"/);
  // Ask as the page stores it is the same Ask: nothing to change.
  manager.addProject({ name: 'asks', runner: 'local', path: at('asks'), permissionMode: 'default' } as never);
  assert.match(inner.management.setProjectSettings(lead.id, { project: 'asks', permissionMode: null }), /^Nothing to change/);
  assert.deepEqual(await starts('shop'), BOTH('default'));
});

test('a new project whose workers run on an agent without permission modes is made in Auto, and they start, asking everything', async () => {
  for (const agent of ['codex', 'vibe'] as const) {
    const { manager, info, at } = ledung({ [agent]: { enabled: true } });
    manager.addProject({ name: 'shop', runner: 'local', path: at('shop'), agent } as never);
    assert.equal(info('shop').permissionMode, 'auto', agent);
    const worker = await manager.start('shop');
    assert.equal(worker.provider, agent, 'premise: its worker runs on it');
    assert.equal(worker.permissionMode, 'default', `${agent}: never recorded as Auto`);
    assert.equal((await manager.start('shop', undefined, { role: 'manager' })).permissionMode, 'auto', 'its Claude Code manager is in Auto');
  }
});

test('list_projects names every mode, Ask too', async () => {
  const { inner, older, at } = ledung();
  older('old');
  await inner.management.addProject('asker', { name: 'new', folder: at('new') });
  await inner.management.addProject('asker', { name: 'careful', folder: at('careful'), permissionMode: 'acceptEdits' });
  const out = inner.management.listProjects('asker').split('\n');
  assert.match(out.find((l) => l.startsWith('- "old"'))!, /; mode default \(Ask\); no manager yet$/);
  assert.match(out.find((l) => l.startsWith('- "new"'))!, /; mode auto; no manager yet$/);
  assert.match(out.find((l) => l.startsWith('- "careful"'))!, /; mode acceptEdits; no manager yet$/);
});

test("the approval of a manager's new project names the mode it starts in, given or not; another project tool's names none", async () => {
  const store = new Store(openDatabase(':memory:'));
  store.createSession({ id: 'mgr', project: 'p', runner: 'local', title: 'Manager: p', parentId: null, permissionMode: 'auto', role: 'manager' });
  const session = new Session({
    info: store.getSession('mgr')!, store, publish: () => {}, userName: 'Martin', management: new Management({ store, userName: 'Martin', projects: () => [] } as never),
    runner: { cwd: '.' } as never, gate: { mayStart: () => true, started: () => {}, ended: () => {} },
  } as never);
  const ask = async (tool: string, input: Record<string, unknown>) => {
    const answer = await (session as unknown as { onPermission(t: string, i: object, o: object): Promise<{ behavior: string }> })
      .onPermission(`mcp__ledung__${tool}`, input, { signal: new AbortController().signal, toolUseID: `${tool}-${JSON.stringify(input)}` });
    assert.equal(answer.behavior, 'deny', 'asked of the person, not run');
    return store.listQuestions(100).sort((a, b) => b.id - a.id)[0]!.question;
  };
  assert.match(await ask('create_project', { name: 'a' }), /always yours to approve; the new project starts in Auto/);
  assert.match(await ask('add_project', { name: 'b', folder: '/b' }), /always yours to approve; the new project starts in Auto/);
  assert.match(await ask('create_project', { name: 'c', permission_mode: 'default' }), /the new project starts in Ask/);
  assert.match(await ask('add_project', { name: 'd', folder: '/d', permission_mode: 'plan' }), /the new project starts in Plan/);
  const stop = await ask('stop_manager', { project: 'q' });
  assert.match(stop, /always yours to approve/, 'premise: asked the same way');
  assert.doesNotMatch(stop, /starts in/);
});

test("the Ledung Helper's card for a new project names the mode, given or not", () => {
  const lines = (tool: string, input: Record<string, unknown>) => helperApprovalText(`mcp__ledung__${tool}`, input, null)!.lines;
  assert.ok(lines('add_project', { name: 'shop', folder: '/shop' }).includes('Permission mode: Auto'));
  assert.ok(lines('create_project', { name: 'shop' }).includes('Permission mode: Auto'));
  assert.ok(lines('create_project', { name: 'shop', permission_mode: 'default' }).includes('Permission mode: Ask'));
});
