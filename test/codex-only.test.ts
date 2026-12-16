// Ledung for someone who has only Codex (issue #612): no Claude Code on the computer, Codex installed and signed in.
// The real manager, store, session and session host; Codex is the stand-in of test/fixtures/fake-codex.mjs, which
// answers a thread and a turn as Codex 0.175.0's app-server does; Claude Code is a path where there is none.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedSettings, parseConfig, parseProject } from '../src/config.ts';
import { SessionManager, UserError } from '../src/sessions/manager.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { CODEX_NEWEST, CODEX_VERSIONS } from '../src/providers/codex-versions.ts';
import { settingsOf, toApi } from '../web/src/projects/projectSettings.ts';
import type { ProjectInfo } from '../src/shared/protocol.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { WAIT_MS } from './limits.ts';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-codex.mjs');
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-only-')));
// Never the person's own folders: the data folder, the home folder and Codex's sign-in folder are this test's.
const home = path.join(base, 'home');
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.LEDUNG_DATA_DIR = path.join(base, 'data');
fs.mkdirSync(process.env.LEDUNG_DATA_DIR, { recursive: true });
const made: { manager: SessionManager; ids: string[] }[] = [];
after(async () => {
  for (const m of made) {
    for (const id of m.ids) await m.manager.stop(id).catch(() => {});
    m.manager.detachAll();
  }
  removeTemp(base);
});

let n = 0;
/** A Ledung with no Claude Code (a path where there is none), the stand-in Codex, and a config file the setup writes. */
function ledung(codex: Record<string, unknown> = {}) {
  const root = path.join(base, `l${n++}`);
  const shop = path.join(root, 'roots', 'shop');
  fs.mkdirSync(shop, { recursive: true });
  const codexHome = path.join(root, 'codex-home');
  fs.mkdirSync(codexHome);
  const file = path.join(root, 'config.json');
  const config = { port: 4397, browseRoots: [path.join(root, 'roots')], claudeExecutable: path.join(root, 'no-claude-here', 'claude'), codex: { program: FAKE, home: codexHome, ...codex } };
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig(config), store, () => {}));
  // No Claude Code here, so nothing for its sign-in check to find: signed out, as the real check says without a program.
  manager.checkSignInWith = async () => ({ state: 'out', method: null, detail: null, checkedAt: 0 });
  const entry = { manager, ids: [] as string[] };
  made.push(entry);
  manager.setConfigWriter({ file, reload: () => {
    const next = parseConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
    manager.applyConfig({ ...next, userName: manager.currentConfig.userName }, changedSettings(manager.currentConfig, next));
  } });
  return { manager, store, file, shop, root, started: (id: string) => entry.ids.push(id) };
}

/** Waits until the session has an assistant message with this text, and returns every text it has. */
async function replyIn(store: Store, id: string, text: string): Promise<string[]> {
  const end = Date.now() + WAIT_MS;
  for (;;) {
    const said = store.listMessages(id).map((m) => JSON.stringify(m.data));
    if (said.some((s) => s.includes(text))) return said;
    if (Date.now() > end) throw new Error(`no "${text}" in ${id}; it has ${JSON.stringify(said.slice(-6))} (status ${store.getSession(id)?.status}, ${store.getSession(id)?.endReason ?? ''})`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

test('with only Codex, a person goes from the Welcome screen to a running Codex session in a project, without Claude Code or the Helper', async () => {
  const { manager, store, file, shop, started } = ledung();
  assert.equal(manager.helperInfo().setup.phase, 'welcome', 'a brand-new Ledung starts with the Welcome');
  assert.equal((await manager.setupAction('welcome')).setup.phase, 'claude');

  // The check names both agents. Codex is found, on a tested version and signed in, but still off in the config.
  const before = await manager.agentsCheck();
  assert.match(before.claude.problem ?? '', /Claude Code/);
  assert.deepEqual({ on: before.codex.on, problem: before.codex.problem, version: before.codex.version, signIn: before.codex.signIn }, { on: false, problem: null, version: '0.175.0', signIn: 'in' });
  assert.deepEqual(before.ready, [], 'no agent is ready while Codex is off');
  await assert.rejects(manager.setupAction('forms'), /No agent is ready/);

  // Switch Codex on: the person's press writes the config file, as its own editor would.
  await manager.setupAction('codex-on');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).codex.enabled, true);
  const after = await manager.agentsCheck();
  assert.deepEqual(after.ready, ['codex'], 'the check passes with Codex alone, and says so');

  // The Helper needs Claude Code: its start is refused, and the setup goes on with the page's forms, no helper made.
  await assert.rejects(manager.setupAction('claude'), (e: Error) => e instanceof UserError && /Claude Code/.test(e.message));
  const forms = await manager.setupAction('forms');
  assert.equal(forms.setup.phase, 'forms');
  assert.equal(forms.sessionId, null, 'no Ledung Helper conversation was started');
  assert.equal(store.listSessions().length, 0);

  // The steps as forms: the name, the accounts, then the project the page's Add project form adds.
  assert.equal((await manager.setupAction('name', { name: 'Ada' })).userName, 'Ada');
  await manager.setupAction('mark', { step: 'accounts', mark: 'done' });
  const project = manager.addProject(parseProject({ name: 'shop', runner: 'local', path: shop }));
  assert.equal(project.agent, 'codex', 'a new project defaults to Codex when Codex is the only agent here');
  const view = manager.helperInfo().setup;
  assert.equal(view.project, 'shop', 'the setup follows the project the form added');
  assert.equal(view.steps.find((s) => s.id === 'project')!.state, 'done');
  assert.equal(view.current, 'basics');

  // A session started without naming an agent runs on the project's: Codex, and it answers.
  const info = await manager.start('shop', 'hello from the setup');
  started(info.id);
  assert.equal(info.provider, 'codex');
  const said = await replyIn(store, info.id, 'FAKE CODEX HEARD: hello from the setup');
  assert.ok(!said.some((s) => /Could not start/.test(s)), 'it started');
});

test('a new project defaults to Codex only when Codex is on and Claude Code is missing; otherwise it names no agent (Claude Code)', async () => {
  const { manager, root } = ledung({ enabled: true });
  const folder = (name: string) => {
    const f = path.join(root, 'roots', name);
    fs.mkdirSync(f, { recursive: true });
    return f;
  };
  // Before any look for Claude Code, Ledung takes it as there: nothing changes for a computer with Claude Code.
  assert.equal(manager.addProject(parseProject({ name: 'early', runner: 'local', path: folder('early') })).agent ?? null, null);
  await manager.agentsCheck();
  assert.equal(manager.addProject(parseProject({ name: 'late', runner: 'local', path: folder('late') })).agent, 'codex');
  // A project that names its agent keeps it.
  assert.equal(manager.addProject(parseProject({ name: 'named', runner: 'local', path: folder('named'), agent: 'claude' })).agent, 'claude');

  // Claude Code found, Codex on, after a look (self-check finding 4): new projects stay on Claude Code; so they do
  // with a Claude Code that is too old, which is still the person's (a stand-in printing its version).
  for (const [label, version] of [['runnable', '99.0.0'], ['too old', '0.0.1']] as const) {
    const script = path.join(root, `claude-${version}.mjs`);
    fs.writeFileSync(script, `process.stdout.write('${version} (Claude Code)\\n');\n`);
    // On Windows Ledung takes a JavaScript `claude` only through an npm shim (claude-program.ts programOf), as
    // test/account-token.test.ts writes one; elsewhere the script itself, which runs with Node.
    const claude = process.platform === 'win32' ? path.join(root, `claude-${version}.cmd`) : script;
    if (claude !== script) fs.writeFileSync(claude, `@"%~dp0\\claude-${version}.mjs" %*\r\n`);
    const withClaude = ledung({ enabled: true });
    withClaude.manager.applyConfig({ ...withClaude.manager.currentConfig, claudeExecutable: claude }, ['claudeExecutable']);
    const check = await withClaude.manager.agentsCheck();
    assert.equal(!!check.claude.problem, label === 'too old', `${label}: ${check.claude.problem}`);
    assert.equal(withClaude.manager.addProject(parseProject({ name: `kept-${version}`, runner: 'local', path: withClaude.shop })).agent ?? null, null, label);
  }

  // With Codex off, no project defaults to it, even without Claude Code.
  const off = ledung({ enabled: false });
  await off.manager.agentsCheck();
  assert.equal(off.manager.addProject(parseProject({ name: 'plain', runner: 'local', path: off.shop })).agent ?? null, null);
});

test('the setup\'s Codex check says what a Codex session\'s start would: not found with the install command, an untested version with the tested list, signed out with the login', async () => {
  const missing = ledung({ enabled: true, program: path.join(base, 'no-codex-here') });
  const none = await missing.manager.codexCheck();
  assert.match(none.problem ?? '', /Codex was not found at /);
  assert.ok((none.problem ?? '').includes(`npm install -g @openai/codex@${CODEX_NEWEST}`), 'the install names the newest tested version');

  const { manager } = ledung({ enabled: true });
  const was = { version: process.env.FAKE_CODEX_VERSION, mode: process.env.FAKE_CODEX_MODE };
  try {
    process.env.FAKE_CODEX_VERSION = '0.170.1';
    const old = await manager.codexCheck();
    assert.equal(old.version, '0.170.1');
    assert.ok((old.problem ?? '').includes(`Codex sessions need Codex ${CODEX_VERSIONS.join(' or ')}`), old.problem ?? '');
    assert.deepEqual((await manager.agentsCheck()).ready, [], 'an untested version is not ready');
    // Every tested version is accepted.
    for (const v of CODEX_VERSIONS) {
      process.env.FAKE_CODEX_VERSION = v;
      assert.equal((await manager.codexCheck()).problem, null, v);
    }
    process.env.FAKE_CODEX_MODE = 'signed-out';
    const out = await manager.codexCheck();
    assert.equal(out.signIn, 'out');
    assert.match(out.help ?? '', /^Codex is not signed in/);
    assert.match(out.help ?? '', /CODEX_HOME=".*codex-home" codex login|CODEX_HOME=".*codex-home" ".*fake-codex\.mjs" login/);
    assert.deepEqual((await manager.agentsCheck()).ready, [], 'signed out is not ready');
  } finally {
    for (const [k, v] of [['FAKE_CODEX_VERSION', was.version], ['FAKE_CODEX_MODE', was.mode]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('a chat runs on Codex when asked, and refuses what only Claude Code has', async () => {
  const { manager, store, started, shop } = ledung({ enabled: true });
  // Changed by issue #610: a Codex chat takes a profile (its MCP servers), so a profile is no longer refused here.
  await assert.rejects(manager.startChat({ provider: 'codex', model: 'opus' }), /is a Claude model/);
  await assert.rejects(manager.startChat({ provider: 'codex', permissionMode: 'auto' }), /no permission modes/);
  await assert.rejects(manager.startChat({ provider: 'codex', account: 'work' }), /Codex account, not a Claude one/);
  assert.equal(store.listSessions().length, 0, 'nothing was made for a refused chat');
  const chat = await manager.startChat({ provider: 'codex', folder: shop, text: 'hello chat' });
  started(chat.id);
  assert.equal(chat.provider, 'codex');
  assert.equal(chat.permissionMode, 'default');
  await replyIn(store, chat.id, 'FAKE CODEX HEARD: hello chat');
  // Premise: a chat that names no agent is Claude Code's, as before.
  const claude = await manager.startChat({ folder: shop });
  started(claude.id);
  assert.equal(claude.provider ?? 'claude', 'claude');
});

test("a project's settings form keeps its agent, and moving it back to Claude Code stores none", () => {
  const p = { name: 'shop', agent: 'codex', profiles: {}, skills: {}, sensitive: { commandPatterns: [], pathPatterns: [], mcpTools: [] }, questionTiers: [], extraFolders: [], lockdown: { level: 'off', board: false, remoteControl: false } } as unknown as ProjectInfo;
  const s = settingsOf(p);
  assert.equal(s.agent, 'codex');
  assert.equal(toApi(s, p).agent, 'codex');
  assert.equal('agent' in toApi({ ...s, agent: '' }, p), false, 'Claude Code, the default, is stored as nothing');
  assert.equal(toApi({ ...settingsOf({ ...p, agent: null } as ProjectInfo), agent: 'codex' }, p).agent, 'codex', 'a project moved to Codex in the form');
});
