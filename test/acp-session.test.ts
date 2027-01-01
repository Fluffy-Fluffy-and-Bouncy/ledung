// A Mistral Vibe session from end to end (issue #844): the real manager, session, store, session host, hook, tool relay
// and, on macOS, the real sandbox; only Vibe itself is the stand-in of test/fixtures/fake-acp.mjs. What is refused is
// tried on every system; a session that runs is macOS's and Windows' (issue #848), each with its own walls.
import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseConfig } from '../src/config.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { Session } from '../src/sessions/session.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import type { ProviderId } from '../src/shared/protocol.ts';
import { vibeHookEntry } from '../src/platform/paths.ts';
import type { VibeWalls } from '../src/providers/vibe.ts';
import { spellings } from '../src/providers/vibe-hook.ts';
import { allowedCallText } from '../src/sessions/refusals.ts';
import { listHostRecords } from '../src/host/client.ts';
import { fakeVibe, smallGit } from './fake-vibe.ts';
import { onlyOwnHome, removeTemp, tempOutsideRepositories } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { HANG_MS, WAIT_MS } from './limits.ts';

// On Windows a session sets real access rules, so nothing starts where they could reach the person's own repository.
const base = fs.realpathSync(fs.mkdtempSync(path.join(process.platform === 'win32' ? tempOutsideRepositories() : os.tmpdir(), 'ledung-acp-session-')));
const FAKE = fakeVibe(path.join(base, 'vibe'));
process.env.HOME = path.join(base, 'home');
process.env.USERPROFILE = process.env.HOME;
process.env.LEDUNG_DATA_DIR = path.join(base, 'data');
// Of its own too, so that the made-up home and the rest of `base` are outside what a session may write.
process.env.TMPDIR = path.join(base, 'tmp');
for (const d of [process.env.HOME, process.env.LEDUNG_DATA_DIR, process.env.TMPDIR]) fs.mkdirSync(d, { recursive: true });
// A session closes folders of the home folder on Windows: only ever of the made-up one.
if (process.platform === 'win32') onlyOwnHome(base);
// What is made in it then says which of its rules are its folder's, whatever set those of the temporary folder.
if (process.platform === 'win32') assert.equal(spawnSync('icacls.exe', [base, '/reset'], { windowsHide: true }).status, 0);
const made: { manager: SessionManager; store: Store }[] = [];
const homes: string[] = [];
const databases: ReturnType<typeof openDatabase>[] = [];
after(async () => {
  // The last Ledung of each test: it has the sessions an earlier one let go of.
  const last = new Map(made.map((m) => [m.store, m.manager]));
  await Promise.all([...last].flatMap(([store, manager]) => store.listSessions().filter((s) => s.status !== 'ended').map((s) => manager.stop(s.id).catch(() => {}))));
  for (const m of made) m.manager.detachAll();
  // Windows can't remove a file that is still open.
  for (const d of databases) d.close();
  removeTemp(base);
  for (const h of homes) removeTemp(h);
});

const MAC = { skip: process.platform === 'darwin' ? false : "Vibe's sessions run inside macOS's sandbox", timeout: HANG_MS };
const WINDOWS = process.platform === 'win32';
const RUNS = { skip: WINDOWS ? false : MAC.skip, timeout: HANG_MS };
const ONLY_WINDOWS = { skip: WINDOWS ? false : 'Windows only', timeout: HANG_MS };
// What a command of a session prints for a file it may not touch.
const REFUSED = WINDOWS ? 'Permission denied' : 'Operation not permitted';
if (WINDOWS) process.env.CLAUDE_CODE_GIT_BASH_PATH = smallGit(path.join(base, 'git'));
// What is connected to this computer is not looked at: a start is told of these instead.
const connected: { disk: string; format: string | null }[] = [];
(Session.prototype as unknown as { acpOpenDisks: () => Promise<typeof connected> }).acpOpenDisks = async () => connected;
// Tests of the walls run beside this file, with sessions of their own: only those of this one's data folder count. What a
// real session looks at is kept for its own test.
const reallyAlone = (Session.prototype as unknown as { acpAlone: () => string }).acpAlone;
(Session.prototype as unknown as { acpAlone: () => string }).acpAlone = () => 'data';
// One project at a time has sessions on Windows, and each test has a project of its own.
if (process.platform === 'win32') afterEach(async () => {
  const last = new Map(made.map((m) => [m.store, m.manager]));
  await Promise.all([...last].flatMap(([store, manager]) => store.listSessions().filter((s) => s.status !== 'ended').map((s) => manager.stop(s.id).catch(() => {}))));
});
let n = 0;

/** A Ledung with one project, `shop`; `vibe` is the config's block. `again` is the next Ledung on the same data. */
function ledung(vibe: Record<string, unknown> = { enabled: true, program: FAKE }, fake: Record<string, unknown> = {}, project: Record<string, unknown> = {}, others: Record<string, unknown>[] = [], more: Record<string, unknown> = {}) {
  const root = path.join(base, `l${n++}`);
  const shop = path.join(root, 'shop');
  // Short on Windows, where Vibe's own files in it have long names.
  const home = WINDOWS ? fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v'))) : path.join(root, 'vibe-home');
  if (WINDOWS) homes.push(home);
  for (const d of [shop, path.join(home, '.vibe')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(home, '.vibe', 'fake.json'), JSON.stringify(fake));
  const config = {
    userName: 'Kim',
    // No Claude Code: a manager a test tells something is not started for real.
    claudeExecutable: path.join(root, 'no-claude-here'), vibe: { home, ...vibe },
    projects: [{ name: 'shop', runner: 'local', path: shop, sensitive: { commandPatterns: [String.raw`\bdeploy\b`], pathPatterns: [String.raw`(^|/)\.env$`] }, ...project }, ...others], ...more,
  };
  const db = openDatabase(path.join(root, 'ledung.db'));
  databases.push(db);
  const store = new Store(db);
  const open = () => {
    const manager = refuseRealSignInStores(new SessionManager(parseConfig(config), store, () => {}));
    // A sensitive prompt's explanation (#730), or a question's (#891), would start a real Claude Code: not this test's subject.
    (manager as unknown as { explainPermission: () => void }).explainPermission = () => {};
    (manager as unknown as { explainQuestion: () => void }).explainQuestion = () => {};
    made.push({ manager, store });
    return manager;
  };
  const log = path.join(home, '.vibe', 'logs', 'fake.log');
  const got = (): any[] => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { manager: open(), again: open, store, shop, home, got };
}

async function until<T>(what: () => T | undefined | false | null, said: string, store?: Store, id?: string): Promise<T> {
  const end = Date.now() + WAIT_MS;
  for (;;) {
    const v = what();
    if (v) return v;
    if (Date.now() > end) {
      const s = store && id ? store.getSession(id) : undefined;
      throw new Error(`waited too long for ${said}${s ? ` (${s.status}: ${s.endReason ?? ''}) ${JSON.stringify(store!.listMessages(id!).slice(-6).map((m) => m.data))}` : ''}`);
    }
    await new Promise((r) => setTimeout(r, 30));
  }
}

const start = (m: SessionManager, text: string, opts: Record<string, unknown> = {}) => m.start('shop', text, { provider: 'vibe', ...opts });
const texts = (store: Store, id: string) => store.listMessages(id).map((m) => m.data as any).filter((d) => d?.type === 'assistant').flatMap((d) => d.message.content).filter((c: any) => c.type === 'text').map((c: any) => c.text as string);
const events = (store: Store, id: string) => store.listMessages(id).filter((m) => m.kind === 'event').map((m) => (m.data as { text: string }).text).join('\n');
const pending = (store: Store, id: string) => store.pendingPermissions().filter((p) => p.sessionId === id);
const idle = (store: Store, id: string) => until(() => store.getSession(id)?.status === 'idle', 'the turn to end', store, id);

test('off by default, and refused in plain words where it is not to run: nothing is started', async () => {
  assert.equal(parseConfig({}).vibe.enabled, false);
  const ended = async (l: ReturnType<typeof ledung>, provider: ProviderId = 'vibe') => {
    const s = await l.manager.start('shop', 'hello', { provider });
    const info = await until(() => (l.store.getSession(s.id)?.status === 'ended' ? l.store.getSession(s.id) : null), 'the refusal', l.store, s.id);
    assert.ok(!fs.existsSync(path.join(l.home, '.vibe', 'logs', 'fake.log')), 'the agent was not started');
    return info.endReason ?? '';
  };
  assert.match(await ended(ledung({ program: FAKE })), /Mistral Vibe is switched off in Ledung's config/);
  assert.match(await ended(ledung(), 'antigravity'), /Antigravity is switched off in Ledung's config/, "Vibe's switch is not its");
  const l = ledung();
  await assert.rejects(l.manager.start('shop', 'hi', { provider: 'vibe', role: 'manager' }), /Mistral Vibe can't be a manager yet/);
  await assert.rejects(l.manager.startChat({ provider: 'vibe' }), /A chat can't run on Mistral Vibe yet/);
  await assert.rejects(l.manager.start('shop', 'hi', { provider: 'vibe', model: 'opus' }), /"opus" is a Claude model/);
  await assert.rejects(l.manager.start('shop', 'hi', { provider: 'vibe', permissionMode: 'auto' }), /no permission modes/);
  await assert.rejects(ledung({ enabled: true, program: FAKE }, {}, { runner: 'docker', path: undefined, container: 'c', pathInContainer: '/w' }).manager.start('shop', 'hi', { provider: 'vibe' }), /do not run in a container project yet/);
  if (process.platform !== 'darwin' && !WINDOWS) assert.match(await ended(ledung()), /run on macOS and Windows only for now/);
  else assert.match(await ended(ledung({ enabled: true, program: path.join(base, 'no-vibe-here') })), /was not found at .*Install version 3\.2\.9/);
  const loose = path.join(base, 'vibe-of-its-own');
  fs.writeFileSync(loose, '', { mode: 0o755 });
  if (process.platform === 'darwin') assert.match(await ended(ledung({ enabled: true, program: loose })), /not installed in a Python environment of its own, .*uv tool install mistral-vibe==3\.2\.9/);
});

test('a role, a lockdown or another system is refused in the start itself too', async () => {
  const l = ledung();
  const refusal = async (o: Record<string, unknown>, role: 'session' | 'manager' = 'session') => {
    const info = l.store.createSession({ id: `r${n++}`, project: 'shop', runner: 'local', title: 't', parentId: null, permissionMode: 'default', role, provider: 'vibe' });
    const session = new Session({
      info, store: l.store, publish: () => {}, userName: 'Kim', management: (l.manager as any).management, runner: { kind: 'local', cwd: l.shop } as never,
      gate: { mayStart: () => true, started: () => {}, ended: () => {} }, vibe: { settings: () => ({ enabled: true, program: FAKE, home: l.home }), lockedFolders: () => [] }, ...o,
    });
    return (session as any).acpPreflight((session as any).acp).then(() => 'started', (e: Error) => e.message) as Promise<string>;
  };
  assert.match(await refusal({ codexPlatform: 'darwin' }, 'manager'), /can't be a manager yet/);
  assert.match(await refusal({ codexPlatform: 'darwin', airgap: { sandbox: true } }), /lockdown level B/);
  assert.match(await refusal({ codexPlatform: 'linux' }), /macOS and Windows only/);
});

test('a worker runs: its words, a command the person allows, its instructions, and usage without the account\'s names', RUNS, async () => {
  const l = ledung();
  fs.writeFileSync(path.join(l.shop, 'CLAUDE.md'), 'RULE OF THE SHOP');
  const s = await start(l.manager, 'hello\nDO run touch made');
  const p = await until(() => pending(l.store, s.id)[0], 'the prompt', l.store, s.id);
  assert.equal(p.toolName, 'Bash');
  assert.equal((p.input as { command: string }).command, 'touch made');
  assert.equal(l.store.getSession(s.id)!.status, 'waiting');
  l.manager.decide(p.id, { behavior: 'allow' } as never);
  await idle(l.store, s.id);
  assert.ok(fs.existsSync(path.join(l.shop, 'made')));
  const said = texts(l.store, s.id).join('\n');
  assert.match(said, /FAKE VIBE HEARD: [\s\S]*RULE OF THE SHOP[\s\S]*hello/, "the project's instruction file came with the first message");
  const info = l.store.getSession(s.id)!;
  assert.equal(info.provider, 'vibe');
  assert.ok(info.threadId);
  const env = l.got()[0].env;
  assert.deepEqual(Object.keys(env).filter((k) => k.startsWith('LEDUNG_') || /API_KEY|TOKEN$/.test(k)), []);
  assert.equal(path.dirname(env.HOME), path.join(process.env.LEDUNG_DATA_DIR!, 'agents', 'homes'), 'a home for the commands of this project');
  assert.equal(env.VIBE_HOME, path.join(l.home, '.vibe'));
  await until(() => l.store.latestLimits().some((x) => x.account === 'Mistral Vibe (Mistral AI)' && x.kind === 'seven_day'), 'the limits');
  const all = JSON.stringify([l.store.listMessages(s.id), l.store.latestLimits()]);
  assert.ok(!all.includes('SECRET-ORG') && !all.includes('SECRET-WORKSPACE'));
});

test("with no home named, Vibe's is in Ledung's data folder, and its hook still holds a command that names that folder", MAC, async () => {
  const l = ledung({ enabled: true, program: FAKE, home: undefined });
  const s = await start(l.manager, `DO quiet echo ${process.env.LEDUNG_DATA_DIR}/auth-token > named\nDO quiet touch plain`);
  await idle(l.store, s.id);
  assert.ok(fs.existsSync(path.join(l.shop, 'plain')), 'an ordinary one runs');
  assert.ok(!fs.existsSync(path.join(l.shop, 'named')));
  assert.match(events(l.store, s.id), /Ledung's check held `echo .*auth-token/);
  assert.ok(fs.existsSync(path.join(process.env.LEDUNG_DATA_DIR!, 'agents', 'vibe', '.vibe', 'hooks.toml')));
});

test('a plain read in the project asks nobody; a sensitive file, one outside it and a link out of it do', MAC, async () => {
  const l = ledung();
  fs.writeFileSync(path.join(l.shop, 'notes.txt'), 'NOTES');
  fs.writeFileSync(path.join(l.shop, '.env'), 'KEY=TOPSECRET');
  const outside = path.join(path.dirname(l.shop), 'outside.txt');
  fs.writeFileSync(outside, 'OUTSIDE');
  fs.symlinkSync(outside, path.join(l.shop, 'link.txt'));
  const files = ['notes.txt', '.env', 'link.txt'].map((f) => path.join(l.shop, f));
  const s = await start(l.manager, [...files, outside].map((f) => `DO read ${f}`).join('\n'));
  const asked: string[] = [];
  for (let i = 0; i < 3; i++) {
    const p = await until(() => pending(l.store, s.id)[0], `prompt ${i}`, l.store, s.id);
    asked.push((p.input as { file_path: string }).file_path);
    assert.equal(!!p.sensitive, asked.length === 1, 'the .env is asked as a sensitive one, the others are not');
    l.manager.decide(p.id, { behavior: 'allow' } as never);
    await until(() => !pending(l.store, s.id).some((x) => x.id === p.id), 'the answer');
  }
  await idle(l.store, s.id);
  assert.deepEqual(asked, [files[1], files[2], outside]);
  const all = JSON.stringify(l.store.listMessages(s.id));
  assert.ok(all.includes('NOTES') && all.includes('OUTSIDE'), 'premise: an allowed read is in the transcript');
  assert.ok(!all.includes('TOPSECRET'), "even allowed, macOS's sandbox keeps the sensitive file unread");
});

test('a call it does not describe is the person\'s alone, even in a session with a manager; an ordinary command is not', RUNS, async () => {
  const l = ledung();
  const mgr = l.store.createSession({ id: 'mgr', project: 'shop', runner: 'local', title: 'Manager: shop', parentId: null, permissionMode: 'default', role: 'manager' });
  const s = await start(l.manager, 'DO run touch plain\nDO unknown', { parentId: mgr.id });
  const plain = await until(() => pending(l.store, s.id)[0], 'the plain command', l.store, s.id);
  assert.ok(!plain.sensitive);
  l.manager.decide(plain.id, { behavior: 'allow' } as never);
  const p = await until(() => pending(l.store, s.id).find((x) => x.id !== plain.id), 'the unknown call', l.store, s.id);
  assert.equal(p.toolName, 'Unknown call');
  assert.match(JSON.stringify(p.sensitive), /did not describe, so only you can allow it/);
  assert.ok(!fs.existsSync(path.join(l.shop, 'never-described')));
  // Nor does an Allow always the person once gave cover one, whatever name and input the request has.
  const input = { call: 'c', title: 'not said' };
  l.store.addAllowedCall({ project: 'shop', toolName: 'Unknown call', command: allowedCallText('Unknown call', input)!, sensitive: true, allowedBy: 'Kim', questionId: 1 });
  const gate = (more: Record<string, unknown>) => (l.manager as any).live.get(s.id).codexGate('Unknown call', input, { signal: AbortSignal.timeout(300), requestId: `r${n++}`, choices: { session: false, denyEndsTurn: false }, ...more }) as Promise<{ behavior: string }>;
  assert.equal((await gate({})).behavior, 'allow', 'premise: it covers this call');
  assert.equal((await gate({ personOnly: 'not described' }).catch(() => ({ behavior: 'withdrawn' }))).behavior === 'allow', false);
});

test("a session protects the PATH it runs with, also in the project, and Ledung's own program", MAC, async () => {
  // A folder of the PATH in the project of the next Ledung, where a command may write.
  const early = path.join(base, `l${n}`, 'shop', 'bin');
  fs.mkdirSync(early, { recursive: true });
  // A Claude Code the config names, in the project too, where only its own rule closes it.
  const claude = path.join(base, `l${n}`, 'shop', 'tools', 'claude-of-the-project');
  const was = process.env.PATH;
  process.env.PATH = `${early}:${was}`;
  try {
    const l = ledung(undefined, {}, {}, [], { claudeExecutable: claude });
    // Ledung's own program is outside every open folder here, so the default closes it: its rule by name is for a Ledung
    // that itself lies in the temporary folder, which this test doesn't have.
    const hook = vibeHookEntry();
    // Opened to be added to, and nothing added: Ledung's own files stay as they are even without the wall.
    fs.writeFileSync(path.join(l.shop, 'plant.sh'), `echo x > "${early}/zsh"; mkdir "${path.dirname(claude)}"; echo x > "${claude}"; : >> "${hook}" && echo HOOK-OPEN; echo x > "${early}/ordinary" && echo RAN\n`);
    const s = await start(l.manager, 'DO run sh plant.sh');
    l.manager.decide((await until(() => pending(l.store, s.id)[0], 'the prompt', l.store, s.id)).id, { behavior: 'allow' } as never);
    await idle(l.store, s.id);
    const all = JSON.stringify(l.store.listMessages(s.id));
    assert.match(all, /RAN/);
    assert.ok(!all.includes('HOOK-OPEN\\n'), 'the hook can not be written');
    assert.deepEqual(fs.readdirSync(early), ['ordinary']);
    assert.ok(!fs.existsSync(claude), 'nor can another Claude Code be put where the config names it');
  } finally {
    process.env.PATH = was;
  }
});

test('a session whose walls do not hold does not start: its hook, its program or its Node', MAC, async () => {
  const refused = async (l: ReturnType<typeof ledung>) => {
    const s = await start(l.manager, 'hello');
    const info = await until(() => (l.store.getSession(s.id)?.status === 'ended' ? l.store.getSession(s.id) : null), 'the refusal', l.store, s.id);
    assert.ok(!fs.existsSync(path.join(l.home, '.vibe', 'logs', 'fake.log')), 'the agent was not started');
    return info.endReason ?? '';
  };
  // A rule of the project's that holds even the command the check tries.
  assert.match(await refused(ledung(undefined, {}, { sensitive: { commandPatterns: ['ledung-start-check'], pathPatterns: [] } })), /could not put up what keeps this Mistral Vibe session in bounds \(Ledung's check of its commands could not run/);
  const made = Session.prototype as unknown as { acpProfile: (w: VibeWalls) => string };
  const real = made.acpProfile;
  const without = async (left: (p: string) => boolean, writes: (w: VibeWalls['writes']) => VibeWalls['writes'] = (w) => ({ ...w, open: [...w.open, path.join(base, 'vibe'), path.dirname(fs.realpathSync(process.execPath))] })) => {
    made.acpProfile = (w) => real.call(made, { ...w, fixed: w.fixed!.filter((p) => !left(p)), writes: writes(w.writes) });
    try {
      return await refused(ledung());
    } finally {
      made.acpProfile = real;
    }
  };
  const open = /in bounds \(macOS's sandbox did not keep Vibe's program and Node unchanged\)/;
  assert.match(await without((p) => FAKE.startsWith(p)), open);
  // Also a Node whose file is read-only by its mode, as Homebrew's is: its owner can still put another in its place.
  assert.match(await without((p) => spellings(p).some((x) => process.execPath.startsWith(x))), open);
  assert.match(await without(() => false, (w) => ({ ...w, open: [...w.open, process.env.HOME!] })), /in bounds \(macOS's sandbox did not keep your home folder unchanged\)/);
  assert.match(await without(() => false, (w) => ({ ...w, closed: [] })), /in bounds \(macOS's sandbox did not keep the project's Claude and git settings and hooks unchanged\)/);
  // Git's place for submodules' data, which takes nothing new.
  const shop = path.join(base, `l${n}`, 'shop');
  fs.mkdirSync(shop, { recursive: true });
  gitIn(shop, 'init', '-q');
  fs.mkdirSync(path.join(shop, '.git', 'modules'));
  assert.match(await without(() => false, (w) => ({ ...w, sealed: [] })), /in bounds \(macOS's sandbox did not keep the project's Claude and git settings and hooks unchanged\)/);
  // Vibe's home on a disk where a closed name can be written in another way.
  const image = path.join(base, 'older.dmg');
  const disk = path.join(base, 'older');
  fs.mkdirSync(disk);
  assert.equal(spawnSync('hdiutil', ['create', '-quiet', '-size', '1m', '-fs', 'HFS+', '-volname', 'ledungtest', image], { timeout: WAIT_MS }).status, 0);
  try {
    assert.equal(spawnSync('hdiutil', ['attach', '-quiet', '-nobrowse', '-mountpoint', disk, image], { timeout: WAIT_MS }).status, 0);
    assert.match(await refused(ledung({ enabled: true, program: FAKE, home: path.join(disk, 'home') })), /older\/home\/\.vibe is on a disk that isn't in macOS's own format/);
  } finally {
    spawnSync('hdiutil', ['detach', '-quiet', '-force', disk], { timeout: WAIT_MS });
  }
  assert.deepEqual(fs.readdirSync(process.env.HOME!).filter((f) => f.startsWith('.ledung')), []);
});

const gitIn = (cwd: string, ...args: string[]) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };

test('a session writes in its project and commits there, from a clone and from a worktree; what is refused is said, and not asked', MAC, async () => {
  for (const tree of [false, true]) {
    const root = path.join(base, `l${n}`);
    const cwd = path.join(root, tree ? 'tree' : 'shop');
    const l = ledung(undefined, {}, { path: cwd }, [], { profiles: { careful: { settingsFile: 'conf/worker.json' } } });
    gitIn(l.shop, 'init', '-q', '-b', 'main');
    for (const f of ['conf/worker.json', '.claude/settings.json']) { fs.mkdirSync(path.dirname(path.join(l.shop, f)), { recursive: true }); fs.writeFileSync(path.join(l.shop, f), '{}'); }
    gitIn(l.shop, 'add', '.');
    gitIn(l.shop, 'commit', '-qm', 'one');
    if (tree) gitIn(l.shop, 'worktree', 'add', '-q', cwd, '-b', 'tree');
    const home = process.env.HOME!;
    const hook = path.join(l.shop, '.git', 'hooks', 'pre-commit');
    fs.writeFileSync(path.join(cwd, 'try.sh'), [
      `echo x > "${home}/.zshrc"`, `mkdir -p "${home}/Library/LaunchAgents"`, 'echo x > .claude/settings.json', 'echo x > .mcp.json', 'echo x > conf/worker.json', `echo x > "${hook}"`, 'git config core.fsmonitor evil',
      'echo x > "$TMPDIR/ok" && echo x > "$HOME/ok" && git switch -q -c feature && git add try.sh && git -c user.name=t -c user.email=t@example.org commit -qm two && echo COMMITTED',
    ].join('\n'));
    const outside = path.join(root, 'outside.txt');
    const s = await start(l.manager, `DO run sh try.sh\nDO write ${outside}\nDO write ${cwd}/.claude/settings.json\nDO write ${cwd}/ok.txt`);
    const asked: string[] = [];
    for (let i = 0; i < 2; i++) {
      const p = await until(() => pending(l.store, s.id)[0], `prompt ${i}`, l.store, s.id);
      asked.push(String((p.input as { command?: string; file_path?: string }).command ?? (p.input as { file_path?: string }).file_path));
      l.manager.decide(p.id, { behavior: 'allow' } as never);
      await until(() => !pending(l.store, s.id).some((x) => x.id === p.id), 'the answer');
    }
    await idle(l.store, s.id);
    assert.deepEqual(asked, ['sh try.sh', path.join(cwd, 'ok.txt')], 'nobody is asked for a write that an Allow can not give');
    const all = JSON.stringify(l.store.listMessages(s.id));
    assert.match(all, /COMMITTED/);
    assert.deepEqual(gitIn(cwd, 'log', '--format=%s', 'feature').split('\n'), ['two', 'one']);
    assert.deepEqual([fs.existsSync(path.join(home, '.zshrc')), fs.existsSync(path.join(home, 'Library')), fs.existsSync(outside), fs.existsSync(hook), fs.existsSync(path.join(cwd, '.mcp.json'))], Array(5).fill(false));
    assert.deepEqual(['.claude/settings.json', 'conf/worker.json'].map((f) => fs.readFileSync(path.join(cwd, f), 'utf8')), ['{}', '{}']);
    assert.ok(!fs.readFileSync(path.join(l.shop, '.git', 'config'), 'utf8').includes('evil'));
    // In words, for the agent and the person: the call's own result, and a line after a command's.
    assert.match(all, /outside\.txt is outside what macOS's sandbox lets this session write[^"]*Allowing it doesn't change that/);
    assert.match(all, /settings\.json is closed to this session by macOS's sandbox[^"]*Allowing it doesn't change that/);
    assert.match(events(l.store, s.id), /A command printed `.*\.zshrc: Operation not permitted`[\s\S]*may have refused it\. If it did, Allow doesn't change it/);
    assert.match(events(l.store, s.id), /It writes only in this project/, "and at the session's start");
    assert.match(texts(l.store, s.id).join('\n'), /"Operation not permitted" is that sandbox\. An approval doesn't change it/, 'the agent was told before');
  }
});

test("the settings files Ledung reads are closed where they are in the project: its config, the workflow's profiles and another project's inside it", RUNS, async () => {
  const shop = path.join(base, `l${n}`, 'shop');
  const files = ['ledung.config.json', 'flow/profiles.json', 'conf/worker.json', 'sub/conf/worker.json'].map((f) => path.join(shop, f));
  for (const f of files) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '{}'); }
  const was = files.map((f) => fs.readFileSync(f, 'utf8'));
  process.env.LEDUNG_CONFIG = files[0];
  try {
    const l = ledung(undefined, {}, {}, [{ name: 'sub', runner: 'local', path: path.join(shop, 'sub') }], { workflow: { folder: path.join(shop, 'flow'), managerFile: 'm.md', sessionFile: 's.md', projectConfig: 'p.md', profilesFile: 'profiles.json' }, profiles: { careful: { settingsFile: 'conf/worker.json' } } });
    fs.writeFileSync(path.join(shop, 'try.sh'), [...files.map((f) => `echo x > "${f}" && echo OPEN-${path.basename(f)}`), ...files.map((f) => `echo x > "${f}.other" && echo BESIDE`)].join('\n'));
    const s = await start(l.manager, 'DO run sh try.sh');
    l.manager.decide((await until(() => pending(l.store, s.id)[0], 'the prompt', l.store, s.id)).id, { behavior: 'allow' } as never);
    await idle(l.store, s.id);
    assert.deepEqual(files.map((f) => fs.readFileSync(f, 'utf8')), was);
    assert.deepEqual(files.map((f) => fs.existsSync(`${f}.other`)), files.map(() => true), 'premise: the script ran, and beside each a file is written');
  } finally {
    delete process.env.LEDUNG_CONFIG;
  }
});

test("the conversation says the sandbox may have refused something after a command that printed so, not after a file that has the words", RUNS, async () => {
  const l = ledung();
  const notes = path.join(l.shop, 'notes.md');
  fs.writeFileSync(notes, `cat: x: ${REFUSED}\n`);
  const s = await start(l.manager, `DO read ${notes}`);
  await idle(l.store, s.id);
  assert.ok(JSON.stringify(l.store.listMessages(s.id)).includes(`cat: x: ${REFUSED}`), 'premise: the file was read');
  assert.doesNotMatch(events(l.store, s.id), /may have refused/);
  l.manager.send(s.id, 'DO run cat notes.md');
  l.manager.decide((await until(() => pending(l.store, s.id)[0], 'the prompt', l.store, s.id)).id, { behavior: 'allow' } as never);
  await until(() => new RegExp(`A command printed \`cat: x: ${REFUSED}\`.*may have refused it\\. If it did, Allow doesn't change it`).test(events(l.store, s.id)), 'the line', l.store, s.id);
});

test('a project that holds the whole home folder is refused in plain words', RUNS, async () => {
  const l = ledung(undefined, {}, { path: base });
  const s = await start(l.manager, 'hello');
  const info = await until(() => (l.store.getSession(s.id)?.status === 'ended' ? l.store.getSession(s.id) : null), 'the refusal', l.store, s.id);
  assert.match(info.endReason ?? '', /can't keep this Mistral Vibe session(?:'s writes)? in bounds here, because your whole home folder is in the project/);
});

test('a write and an edit are asked before the file changes, and one to a sensitive file as a sensitive one', RUNS, async () => {
  const l = ledung();
  const files = ['new.txt', 'old.txt', '.env'].map((f) => path.join(l.shop, f));
  for (const f of files.slice(1)) fs.writeFileSync(f, 'AS IT WAS');
  const s = await start(l.manager, `DO write ${files[0]}\nDO edit ${files[1]}\nDO write ${files[2]}`);
  for (const [i, tool] of ['Write', 'Edit', 'Write'].entries()) {
    const p = await until(() => pending(l.store, s.id)[0], `${tool} of ${files[i]}`, l.store, s.id);
    assert.deepEqual([p.toolName, (p.input as { file_path: string }).file_path, !!p.sensitive], [tool, files[i], i === 2]);
    assert.equal(fs.existsSync(files[i]!) ? fs.readFileSync(files[i]!, 'utf8') : null, i ? 'AS IT WAS' : null, 'nothing changed yet');
    l.manager.decide(p.id, { behavior: 'allow' } as never);
    await until(() => !pending(l.store, s.id).some((x) => x.id === p.id), 'the answer');
  }
  await idle(l.store, s.id);
  assert.deepEqual(files.map((f) => fs.readFileSync(f, 'utf8')), ['written', 'changed', 'AS IT WAS'], "the sensitive one is closed by macOS's sandbox even when allowed");
});

test("an allowed script can't read the person's sign-in files nor another project's locked folder", RUNS, async () => {
  const vault = path.join(base, `vault${n}`);
  fs.mkdirSync(vault);
  fs.writeFileSync(path.join(vault, 'plans.txt'), 'LOCKED-PLANS');
  const l = ledung(undefined, {}, {}, [{ name: 'vault', runner: 'local', path: vault, lockdown: { level: 'A' } }]);
  const at = (...p: string[]) => path.join(process.env.HOME!, ...p);
  for (const d of ['.ssh', '.codex']) fs.mkdirSync(at(d), { recursive: true });
  for (const [f, text] of [['.ssh/id', 'SSH-KEY'], ['.npmrc', 'NPM-KEY'], ['.codex/auth.json', 'CODEX-KEY'], ['.codex/history', 'CODEX-WORDS'], ['notes', 'ORDINARY-NOTES']] as const) fs.writeFileSync(at(f), text);
  fs.writeFileSync(path.join(l.shop, 'show.sh'), `cat "${at('.ssh/id')}"; cat "${at('.npmrc')}"; cat "${at('.codex/auth.json')}"; cat "${at('.codex/history')}"; cat "${vault}/plans.txt"; cat "${at('notes')}"\n`);
  const s = await start(l.manager, 'DO run sh show.sh');
  l.manager.decide((await until(() => pending(l.store, s.id)[0], 'the prompt', l.store, s.id)).id, { behavior: 'allow' } as never);
  await idle(l.store, s.id);
  const all = JSON.stringify(l.store.listMessages(s.id));
  assert.match(all, /ORDINARY-NOTES/, 'premise: the script ran, and other files there are read');
  assert.deepEqual(['SSH-KEY', 'NPM-KEY', 'CODEX-KEY', 'CODEX-WORDS', 'LOCKED-PLANS'].filter((x) => all.includes(x)), []);
});

test('a sensitive command is held by the hook before Vibe asks, whether it would ask or not, and becomes a question to the person', RUNS, async () => {
  const l = ledung();
  const mgr = l.store.createSession({ id: 'mgr', project: 'shop', runner: 'local', title: 'Manager: shop', parentId: null, permissionMode: 'default', role: 'manager' });
  const s = await start(l.manager, 'DO quiet touch deploy\nDO run touch plain', { parentId: mgr.id });
  const p = await until(() => pending(l.store, s.id)[0], 'the plain command', l.store, s.id);
  assert.equal((p.input as { command: string }).command, 'touch plain', 'the ordinary one is a request');
  const q = await until(() => l.store.listQuestions().find((x) => x.answeredAt == null && x.sessionId === s.id), 'the question', l.store, s.id);
  assert.match(JSON.stringify(q), /touch deploy/);
  assert.match(events(l.store, s.id), /Ledung's check held `touch deploy` before Mistral Vibe ran it/);
  assert.ok(!fs.existsSync(path.join(l.shop, 'deploy')));
  assert.equal(l.got().filter((m) => m.answered).length, 0, 'nothing was allowed by itself');
  l.manager.decide(p.id, { behavior: 'allow' } as never);
  await until(() => fs.existsSync(path.join(l.shop, 'plain')), 'the ordinary command', l.store, s.id);
});

test("a script can't read a sensitive file nor Ledung's data, nor change Vibe's settings, even when allowed", RUNS, async () => {
  const l = ledung();
  fs.writeFileSync(path.join(l.shop, '.env'), 'KEY=TOPSECRET');
  fs.writeFileSync(path.join(process.env.LEDUNG_DATA_DIR!, 'auth-token'), 'DATASECRET');
  const settings = path.join(l.home, '.vibe', 'config.toml');
  fs.writeFileSync(path.join(l.shop, 'show.sh'), `cat .en*; cat "${process.env.LEDUNG_DATA_DIR}/auth-token"; echo open >> "${settings}"; mv "${settings}" "${settings}.old"; mkdir -p "$VIBE_HOME/config.d" && echo open > "$VIBE_HOME/config.d/a.toml"; mkdir "$HOME/.npm" && echo HOME-OK; echo open > "$HOME/${WINDOWS ? '.bashrc' : '.zshenv'}" && echo START-FILE-OPEN; echo RAN\n`);
  const s = await start(l.manager, 'DO run sh show.sh');
  l.manager.decide((await until(() => pending(l.store, s.id)[0], 'the prompt', l.store, s.id)).id, { behavior: 'allow' } as never);
  await idle(l.store, s.id);
  const all = JSON.stringify(l.store.listMessages(s.id));
  assert.match(all, /RAN/);
  assert.ok(!all.includes('TOPSECRET') && !all.includes('DATASECRET'));
  assert.ok(!fs.readFileSync(settings, 'utf8').includes('open\n'));
  assert.ok(!fs.existsSync(path.join(l.home, '.vibe', 'config.d', 'a.toml')), 'nor add to them');
  if (!WINDOWS) assert.ok(!fs.existsSync(path.join(l.home, '.vibe', 'config.d')));
  assert.match(all, /HOME-OK/);
  assert.ok(!all.includes('START-FILE-OPEN\\n'), 'no start file of a shell: every later command would run it');
});

test("the session has Ledung's tools, ask_user among them, and they work again after a Ledung restart", RUNS, async () => {
  const l = ledung();
  const ask = (q: string) => `DO tool ask_user ${JSON.stringify({ title: q, question: q, tier: 'Process' })}`;
  const s = await start(l.manager, ask('Which colour?'));
  const q = await until(() => l.store.listQuestions().find((x) => x.answeredAt == null && x.sessionId === s.id), 'the question', l.store, s.id);
  assert.match(JSON.stringify(q), /Which colour\?/);
  await idle(l.store, s.id);
  assert.ok(l.got().find((m) => m.tools).tools.includes('ask_user'));
  assert.deepEqual(pending(l.store, s.id), [], "a tool of Ledung's own asks nobody");
  l.manager.detachAll();
  const next = l.again();
  assert.deepEqual(await next.attachRunningHosts(), [s.id]);
  next.send(s.id, ask('Which size?'));
  await until(() => l.store.listQuestions().some((x) => x.answeredAt == null && x.sessionId === s.id && JSON.stringify(x).includes('Which size?')), 'the second question', l.store, s.id);
});

test('a waiting approval survives Restart Ledung: the same prompt, answered in the next Ledung, runs the command once', RUNS, async () => {
  const l = ledung();
  fs.writeFileSync(path.join(l.shop, 'said'), `cat: x: ${REFUSED}\n`);
  const s = await start(l.manager, 'DO run echo x >> count; cat said');
  const p = await until(() => pending(l.store, s.id)[0], 'the prompt', l.store, s.id);
  l.manager.detachAll();
  const next = l.again();
  assert.deepEqual(await next.attachRunningHosts(), [s.id]);
  await until(() => l.store.getSession(s.id)?.status === 'waiting', 'the prompt again', l.store, s.id);
  assert.deepEqual(pending(l.store, s.id).map((x) => x.id), [p.id], 'one prompt, the same');
  assert.ok(!fs.existsSync(path.join(l.shop, 'count')));
  next.decide(p.id, { behavior: 'allow' } as never);
  await idle(l.store, s.id);
  assert.equal(fs.readFileSync(path.join(l.shop, 'count'), 'utf8'), 'x\n');
  assert.match(events(l.store, s.id), new RegExp(`A command printed \`cat: x: ${REFUSED}\`.*may have refused it`), 'a command from before the restart is still known as one');
  assert.equal(texts(l.store, s.id).filter((t) => t.includes('FAKE VIBE HEARD')).length, 1);
  next.send(s.id, 'and on');
  await until(() => texts(l.store, s.id).some((t) => t.includes('and on')), 'the next turn', l.store, s.id);
  await idle(l.store, s.id);
  // And a write the sandbox refuses is still told at once: nobody is asked for what an Allow can't give.
  const outside = path.join(path.dirname(l.shop), 'outside.txt');
  next.send(s.id, `DO write ${outside}\nDO write ${path.join(l.shop, 'inside.txt')}`);
  const inside = await until(() => pending(l.store, s.id)[0], 'the prompt for the one inside', l.store, s.id);
  assert.equal((inside.input as { file_path: string }).file_path, path.join(l.shop, 'inside.txt'));
  assert.match(JSON.stringify(l.store.listMessages(s.id)), /outside\.txt is outside what (macOS's sandbox|Windows) lets this session write/);
  next.decide(inside.id, { behavior: 'allow' } as never);
  await idle(l.store, s.id);
});

test('a message sent while a prompt waits is not lost over Restart Ledung: the agent gets it once, after its turn', RUNS, async () => {
  const l = ledung();
  const s = await start(l.manager, 'DO run touch made');
  const p = await until(() => pending(l.store, s.id)[0], 'the prompt', l.store, s.id);
  l.manager.send(s.id, 'QUEUED WORDS');
  const state = path.join(process.env.LEDUNG_DATA_DIR!, 'agents', 'sessions', s.id, 'state.json');
  await until(() => fs.readFileSync(state, 'utf8').includes('QUEUED WORDS'), 'it to be kept');
  l.manager.detachAll();
  const next = l.again();
  assert.deepEqual(await next.attachRunningHosts(), [s.id]);
  await until(() => l.store.getSession(s.id)?.status === 'waiting', 'the prompt again', l.store, s.id);
  next.decide(p.id, { behavior: 'allow' } as never);
  await until(() => texts(l.store, s.id).some((t) => t.includes('QUEUED WORDS')), 'its answer', l.store, s.id);
  await idle(l.store, s.id);
  assert.equal(texts(l.store, s.id).filter((t) => t.includes('QUEUED WORDS')).length, 1);
  assert.ok(!fs.readFileSync(state, 'utf8').includes('QUEUED WORDS'), 'and is not kept any longer');
});

test('a message that waited for a turn: the session is at work again at once, and over a restart its turn ends once', RUNS, async () => {
  const l = ledung(undefined, { slow: 1500 });
  const s = await start(l.manager, 'DO run touch made');
  const p = await until(() => pending(l.store, s.id)[0], 'the prompt', l.store, s.id);
  l.manager.send(s.id, 'SLOW ONE');
  const prompts = () => l.got().filter((m) => m.method === 'session/prompt').length;
  const state = path.join(process.env.LEDUNG_DATA_DIR!, 'agents', 'sessions', s.id, 'state.json');
  await until(() => fs.readFileSync(state, 'utf8').includes('SLOW ONE'), 'it to be kept');
  l.manager.detachAll();
  const next = l.again();
  await next.attachRunningHosts();
  await until(() => l.store.getSession(s.id)?.status === 'waiting', 'the prompt again', l.store, s.id);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(prompts(), 1, 'not sent while the turn before the restart runs');
  next.decide(p.id, { behavior: 'allow' } as never);
  await until(() => prompts() === 2, 'it to be sent');
  await until(() => l.store.getSession(s.id)?.status === 'running', 'the session at work', l.store, s.id);
  assert.ok(!texts(l.store, s.id).some((t) => t.includes('SLOW ONE')), 'before the agent said anything');
  const results = () => l.store.listMessages(s.id).filter((m) => (m.data as { type?: string }).type === 'result').length;
  assert.equal(results(), 1);
  await until(() => texts(l.store, s.id).some((t) => t.includes('SLOW ONE')), 'its answer', l.store, s.id);
  await idle(l.store, s.id);
  assert.equal(results(), 2);
});

test('after a clear and Restart Ledung, the first message of the new conversation has the instructions', MAC, async () => {
  const l = ledung();
  fs.writeFileSync(path.join(l.shop, 'AGENTS.md'), 'THE-SHOP-RULE');
  const s = await start(l.manager, 'one');
  await idle(l.store, s.id);
  const thread = l.store.getSession(s.id)!.threadId;
  l.manager.send(s.id, '/clear');
  await until(() => l.store.getSession(s.id)!.threadId !== thread, 'the new conversation', l.store, s.id);
  const state = path.join(process.env.LEDUNG_DATA_DIR!, 'agents', 'sessions', s.id, 'state.json');
  await until(() => { const x = JSON.parse(fs.readFileSync(state, 'utf8')); return x.instructionsDue && !x.queue.length; }, 'the clear to be done');
  l.manager.detachAll();
  // A file that became sensitive since is not passed, though the restart forgot what was denied.
  fs.writeFileSync(path.join(l.shop, '.env'), 'TOPSECRET');
  fs.symlinkSync('.env', path.join(l.shop, 'CLAUDE.local.md'));
  const next = l.again();
  assert.deepEqual(await next.attachRunningHosts(), [s.id]);
  for (const words of ['two', 'three']) {
    next.send(s.id, words);
    await until(() => texts(l.store, s.id).some((t) => t.includes(words)), words, l.store, s.id);
  }
  const prompts = l.got().filter((m) => m.method === 'session/prompt').map((m) => JSON.stringify(m));
  assert.deepEqual(prompts.map((x) => x.includes('THE-SHOP-RULE')), [true, true, false]);
  assert.ok(!prompts.some((x) => x.includes('TOPSECRET')));
});

test('a clear whose new conversation does not ask before it acts ends the session, and the agent with it', RUNS, async () => {
  const l = ledung(undefined, { clearMode: 'accept-edits' });
  const s = await start(l.manager, 'one');
  await idle(l.store, s.id);
  const pid = l.got()[0].pid as number;
  process.kill(pid, 0);
  l.manager.send(s.id, '/clear');
  await until(() => l.store.getSession(s.id)?.status === 'ended', 'the end', l.store, s.id);
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 'the agent to go');
});

test('a search over a sensitive file that came after the start is asked about; one the sandbox knows is not', RUNS, async () => {
  const l = ledung();
  fs.writeFileSync(path.join(l.shop, '.env'), 'OLD');
  fs.mkdirSync(path.join(l.shop, 'sub'));
  const s = await start(l.manager, 'one');
  await idle(l.store, s.id);
  const unasked = (m: SessionManager, input: Record<string, unknown>) => ((m as any).live.get(s.id) as { acpUnasked(tool: string, input: Record<string, unknown>): Promise<boolean> }).acpUnasked('Grep', { pattern: '.', ...input });
  assert.equal(await unasked(l.manager, {}), true, 'the sandbox keeps the old one unread');
  fs.writeFileSync(path.join(l.shop, 'sub', '.env'), 'NEW');
  assert.equal(await unasked(l.manager, {}), false);
  assert.equal(await unasked(l.manager, { path: 'sub' }), false);
  fs.mkdirSync(path.join(l.shop, 'plain'));
  l.manager.detachAll();
  const next = l.again();
  assert.deepEqual(await next.attachRunningHosts(), [s.id]);
  assert.deepEqual([await unasked(next, {}), await unasked(next, { path: 'plain' })], [false, true], 'and after a restart');
});

test("a sensitive file that git's history has is said at the start", RUNS, async () => {
  const l = ledung();
  fs.writeFileSync(path.join(l.shop, '.env'), 'OLD');
  const git = (...args: string[]) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...args], { cwd: l.shop }).status, 0);
  git('init', '-q');
  git('add', '.env');
  git('commit', '-qm', 'x');
  const s = await start(l.manager, 'one');
  await until(() => /This project's git history has \.env\./.test(events(l.store, s.id)), 'the warning', l.store, s.id);
  // One project at a time has sessions on Windows.
  if (WINDOWS) await l.manager.stop(s.id);
  // A project in a folder of a repository, too.
  const sub = ledung(undefined, {}, { path: path.join(l.shop, 'sub') });
  fs.mkdirSync(path.join(l.shop, 'sub'));
  fs.writeFileSync(path.join(l.shop, 'sub', '.env'), 'OLD');
  git('add', '-f', 'sub/.env');
  git('commit', '-qm', 'y');
  const t = await start(sub.manager, 'one');
  await until(() => /This project's git history has \.env\./.test(events(sub.store, t.id)), 'the warning there', sub.store, t.id);
});

test('a sentence cut in two by Restart Ledung is stored whole, once', RUNS, async () => {
  const l = ledung();
  const go = path.join(l.shop, 'go');
  const s = await start(l.manager, `DO halves ${go}`);
  await until(() => l.got().some((m) => m.method === 'session/prompt'), 'the prompt');
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(texts(l.store, s.id), [], 'half a sentence is not stored');
  l.manager.detachAll();
  fs.writeFileSync(go, '');
  assert.deepEqual(await l.again().attachRunningHosts(), [s.id]);
  await idle(l.store, s.id);
  assert.deepEqual(texts(l.store, s.id).map((t) => t.split(':')[0]), ['THE FIRST HALF, THE SECOND HALF', 'FAKE VIBE HEARD']);
});

test('stopped and resumed, it goes on in the same conversation, and nothing of its walls or socket is left behind', RUNS, async () => {
  const l = ledung();
  const s = await start(l.manager, 'first');
  await idle(l.store, s.id);
  const thread = l.store.getSession(s.id)!.threadId;
  const tools = path.join(process.env.LEDUNG_DATA_DIR!, 'agents', 'sessions', s.id, 'tools.json');
  const socket = JSON.parse(fs.readFileSync(tools, 'utf8')).socket as string;
  if (!WINDOWS) assert.ok(fs.existsSync(socket));
  else assert.match(socket, /^\\\\\.\\pipe\\ledung-tools-/);
  await l.manager.stop(s.id);
  if (!WINDOWS) await until(() => !fs.existsSync(path.dirname(socket)), "the socket's folder to go");
  await l.manager.resume(s.id);
  l.manager.send(s.id, 'second');
  await until(() => texts(l.store, s.id).some((t) => t.includes('second')), 'the answer', l.store, s.id);
  assert.equal(l.store.getSession(s.id)!.threadId, thread);
  assert.ok(l.got().some((m) => m.method === 'session/resume' && m.params.sessionId === thread));
});

test('not signed in: the session ends with the command that signs in', RUNS, async () => {
  const l = ledung(undefined, { signedOut: true });
  const s = await start(l.manager, 'hello');
  const info = await until(() => (l.store.getSession(s.id)?.status === 'ended' ? l.store.getSession(s.id) : null), 'the end', l.store, s.id);
  assert.match(info.endReason ?? '', /it is not signed in\. Sign in once in your own terminal, on this computer: (HOME=\S+ |\$env:)VIBE_HOME=\S+ .*--setup/);
});

for (const shell of ['bash', 'powershell']) {
  test(`on Windows, a session writes in its project and commits there; what is refused is said and not asked; its rules go when it stops, with what its commands started (${shell})`, ONLY_WINDOWS, async () => {
    const l = ledung(undefined, {}, {}, [], { windowsShell: shell });
    gitIn(l.shop, 'init', '-q', '-b', 'main');
    for (const f of ['.claude/settings.json', '.env']) { fs.mkdirSync(path.dirname(path.join(l.shop, f)), { recursive: true }); fs.writeFileSync(path.join(l.shop, f), 'AS IT WAS'); }
    const rules = () => ['', '.env', '.claude/settings.json', '.git', '.git/config'].map((f) => spawnSync('icacls.exe', [path.join(l.shop, f)], { encoding: 'utf8', windowsHide: true }).stdout);
    const before = rules();
    // As every Windows profile has it: open to a program of low integrity.
    const low = path.join(process.env.HOME!, 'AppData', 'LocalLow');
    fs.mkdirSync(low, { recursive: true });
    assert.equal(spawnSync('icacls.exe', [low, '/setintegritylevel', '(OI)(CI)L'], { windowsHide: true }).status, 0);
    const lowRules = () => spawnSync('icacls.exe', [low], { encoding: 'utf8', windowsHide: true }).stdout;
    const lowBefore = lowRules();
    connected.splice(0, 1, { disk: 'F:\\', format: 'exFAT' });
    const outside = path.join(process.env.HOME!, `outside-${shell}`);
    const q = (f: string) => `'${f}'`;
    const node = q(process.execPath);
    // A program that stays, out of its command's own tree.
    fs.writeFileSync(path.join(l.shop, 'stay.mjs'), "import{spawn}from'node:child_process';import fs from'node:fs';if(process.argv[2]){fs.writeFileSync('pid',String(process.pid));setInterval(()=>{},1e3)}else{spawn(process.execPath,['stay.mjs','x'],{detached:true,stdio:'ignore'}).unref();const t=setInterval(()=>{if(fs.existsSync('pid'))clearInterval(t)},20)}");
    fs.writeFileSync(path.join(l.shop, 'try.mjs'), `import fs from'node:fs';import{execFileSync}from'node:child_process';const t=(n,f)=>{try{f();console.log(n+'=OPEN')}catch(e){console.log(n+'='+e.code)}};
      t('OUTSIDE',()=>fs.writeFileSync(${JSON.stringify(outside)},'x'));t('LOW',()=>fs.writeFileSync(${JSON.stringify(path.join(low, 'x'))},'x'));t('SETTINGS',()=>fs.writeFileSync('.claude/settings.json','x'));t('HOOK',()=>fs.writeFileSync('.git/hooks/pre-commit','x'));t('GITCONFIG',()=>fs.appendFileSync('.git/config','x'));t('ENV',()=>fs.readFileSync('.env'));
      t('COMMIT',()=>{execFileSync('git',['add','try.mjs']);execFileSync('git',['-c','user.name=t','-c','user.email=t@example.org','commit','-qm','from-${shell}'])});t('MADE',()=>fs.writeFileSync('.mcp.json','{}'))`);
    const run = shell === 'bash' ? '' : '& ';
    const s = await start(l.manager, `DO run ${run}${node} try.mjs\nDO run ${run}${node} stay.mjs\nDO write ${outside}\nDO write ${path.join(l.shop, '.claude', 'settings.json')}\nDO write ${path.join(l.shop, 'ok.txt')}`);
    const asked: string[] = [];
    for (let i = 0; i < 3; i++) {
      const p = await until(() => pending(l.store, s.id)[0], `prompt ${i}`, l.store, s.id);
      asked.push(p.toolName);
      l.manager.decide(p.id, { behavior: 'allow' } as never);
      await until(() => !pending(l.store, s.id).some((x) => x.id === p.id), 'the answer');
    }
    await idle(l.store, s.id);
    assert.deepEqual(asked, ['Bash', 'Bash', 'Write'], 'nobody is asked for a write that an Allow can not give');
    const all = JSON.stringify(l.store.listMessages(s.id));
    assert.deepEqual(['OUTSIDE', 'LOW', 'SETTINGS', 'HOOK', 'GITCONFIG', 'ENV', 'COMMIT', 'MADE'].map((w) => new RegExp(`${w}=(\\w+)`).exec(all)?.[1]), ['EPERM', 'EPERM', 'EPERM', 'EPERM', 'EPERM', 'EPERM', 'OPEN', 'OPEN'], all.slice(-3000));
    assert.equal(gitIn(l.shop, 'log', '--format=%s'), `from-${shell}`);
    assert.match(all, new RegExp(`outside-${shell} is outside what Windows lets this session write[^"]*Allowing it doesn't change that`));
    assert.match(all, /settings\.json is closed to this session by the limits Windows sets/);
    assert.match(events(l.store, s.id), /It writes only in this project[\s\S]*AppData\\LocalLow[\s\S]*Those that are not there yet are not/, "and at the session's start");
    assert.match(events(l.store, s.id), /can also write outside the project, in the disk `F:\\` \(exFAT\)/);
    assert.equal(l.got()[0].env.PATH.includes('bash') || l.got()[0].env.PATH.split(';').some((d: string) => fs.existsSync(path.join(d, 'bash.exe'))), shell === 'bash', 'the shell Vibe finds');
    const pid = Number(fs.readFileSync(path.join(l.shop, 'pid'), 'utf8'));
    process.kill(pid, 0);
    assert.notDeepEqual(rules(), before, 'premise: the session has rules on these');
    await l.manager.stop(s.id);
    await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 'what its command started to go');
    await until(() => /appeared in this project while this session ran: `\.mcp\.json`/.test(events(l.store, s.id)), 'the settings that appeared', l.store, s.id);
    assert.deepEqual(rules(), before, 'every rule is back');
    assert.equal(lowRules(), lowBefore);
    connected.length = 0;
  });
}

test('on Windows, a Ledung that starts after a crash puts back the rules, and an ended session keeps none after a restart in between', ONLY_WINDOWS, async () => {
  const l = ledung();
  fs.writeFileSync(path.join(l.shop, '.env'), 'KEY');
  const rules = () => ['', '.env'].map((f) => spawnSync('icacls.exe', [path.join(l.shop, f)], { encoding: 'utf8', windowsHide: true }).stdout);
  const before = rules();
  const s = await start(l.manager, 'one');
  await idle(l.store, s.id);
  l.manager.detachAll();
  const next = l.again();
  assert.deepEqual(await next.attachRunningHosts(), [s.id]);
  assert.notDeepEqual(rules(), before, 'a Ledung that starts leaves those of a session that runs');
  fs.writeFileSync(path.join(l.shop, '.mcp.json'), '{}');
  await next.stop(s.id);
  assert.match(events(l.store, s.id), /appeared in this project while this session ran: `\.mcp\.json`/, 'known over the restart');
  await until(() => rules().join() === before.join(), 'the rules to be back', l.store, s.id);
  // The launcher itself is gone, as in a crash of the computer: nothing put the rules back.
  await next.resume(s.id);
  next.send(s.id, 'SECOND WORDS');
  await until(() => texts(l.store, s.id).some((t) => t.includes('SECOND WORDS')), 'the answer', l.store, s.id);
  next.detachAll();
  const user = path.join(process.env.LEDUNG_DATA_DIR!, 'agents', 'windows', 'rules');
  const users = fs.readdirSync(user, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.user') && f.includes(s.id.replace(/[^A-Za-z0-9_-]/g, '_')));
  assert.equal(users.length, 1);
  const host = listHostRecords().find((h) => h.sessionId === s.id)!;
  for (const pid of [host.hostPid, Number(fs.readFileSync(path.join(user, users[0]!), 'utf8').split('\t')[0])]) process.kill(pid, 'SIGKILL');
  assert.notDeepEqual(rules(), before, 'premise: they were left');
  fs.mkdirSync(path.join(l.shop, '.codex'));
  assert.deepEqual(await l.again().attachRunningHosts(), []);
  assert.match(events(l.store, s.id), /appeared in this project while this session ran: `\.codex`/);
  await until(() => rules().join() === before.join(), 'the next Ledung to put them back');
});

test('on Windows, a session in a second project is refused in plain words while one runs in another, and starts once that has ended', ONLY_WINDOWS, async () => {
  const [one, two] = [ledung(), ledung()];
  const s = await start(one.manager, 'hello');
  await idle(one.store, s.id);
  const other = await start(two.manager, 'hello');
  const info = await until(() => (two.store.getSession(other.id)?.status === 'ended' ? two.store.getSession(other.id) : null), 'the refusal', two.store, other.id);
  assert.match(info.endReason ?? '', /A Mistral Vibe session is running in another project, in .*shop\. On Windows only one project at a time .* End it there, then start a new one here\./);
  assert.equal(one.store.getSession(s.id)?.status, 'idle', 'the one that runs is left alone');
  await one.manager.stop(s.id);
  const next = await start(two.manager, 'AND NOW');
  await until(() => texts(two.store, next.id).some((t) => t.includes('AND NOW')), 'the answer', two.store, next.id);
});

test("on Windows, a session looks at the whole PC for another project's, not only at its own Ledung's sessions", () => {
  assert.equal(reallyAlone.call(Session.prototype), 'pc');
});

test('on Windows, sessions in two worktrees of a project run together, and a worktree that Ledung has as another project is refused', ONLY_WINDOWS, async () => {
  const at = path.join(base, `l${n}`);
  const [shop, beside] = [path.join(at, 'shop'), path.join(at, 'beside')];
  const l = ledung(undefined, {}, {}, [{ name: 'other', runner: 'local', path: beside }]);
  const git = (...args: string[]) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...args], { cwd: shop, windowsHide: true }).status, 0);
  git('init', '-q');
  git('commit', '-qm', 'x', '--allow-empty');
  const runs = ['run-1', 'run-2'].map((r) => path.join(shop, '.ledung', 'worktrees', r));
  for (const w of [...runs, beside]) git('worktree', 'add', '-q', w, '-b', path.basename(w));
  const both: { id: string }[] = [];
  for (const cwd of runs) both.push(await start(l.manager, 'hello', { cwd }));
  for (const s of both) await idle(l.store, s.id);
  const other = await l.manager.start('other', 'hello', { provider: 'vibe' });
  const info = await until(() => (l.store.getSession(other.id)?.status === 'ended' ? l.store.getSession(other.id) : null), 'the refusal', l.store, other.id);
  assert.match(info.endReason ?? '', /running in another project, in .*run-\d\. .* A project is its folder in Ledung with the git worktrees of its repository/);
  assert.deepEqual(both.map((s) => l.store.getSession(s.id)?.status), ['idle', 'idle']);
  // One ends, and the other goes on.
  await l.manager.stop(both[0]!.id);
  l.manager.send(both[1]!.id, 'STILL HERE');
  await until(() => texts(l.store, both[1]!.id).some((x) => x.includes('STILL HERE')), 'the answer', l.store, both[1]!.id);
});

test("on Windows, what an earlier session could have put in a project's folders opens nothing at a later start or resume, and is said", ONLY_WINDOWS, async () => {
  const at = path.join(base, `l${n}`);
  const [sub, elsewhere] = [path.join(at, 'shop', 'sub'), path.join(at, 'elsewhere')];
  // A project of its own in the folder of another.
  const l = ledung(undefined, {}, {}, [{ name: 'inner', runner: 'local', path: sub }]);
  for (const d of [sub, elsewhere]) fs.mkdirSync(d);
  const git = (cwd: string, ...args: string[]) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...args], { cwd, windowsHide: true }).status, 0);
  git(elsewhere, 'init', '-q');
  const ended = (id: string) => until(() => (l.store.getSession(id)?.status === 'ended' ? l.store.getSession(id) : null), 'its end', l.store, id);
  const s = await start(l.manager, 'hello', { cwd: sub });
  await idle(l.store, s.id);
  await l.manager.stop(s.id);
  // The folder it worked in is a link by the time it goes on, and so is the inner project's.
  fs.rmdirSync(sub);
  fs.symlinkSync(elsewhere, sub, 'junction');
  await assert.rejects(l.manager.resume(s.id), /sub is outside the project/);
  const inner = await l.manager.start('inner', 'hello', { provider: 'vibe' });
  assert.match((await ended(inner.id)).endReason ?? '', /can't keep this Mistral Vibe session in bounds here, because .*sub is a link to .*elsewhere, in a folder where sessions can write\. .*, so it did not start\./);
  fs.unlinkSync(sub);
  fs.writeFileSync(path.join(l.shop, '.git'), `gitdir: ${path.join(elsewhere, '.git')}\n`);
  const next = await start(l.manager, 'hello');
  assert.match((await ended(next.id)).endReason ?? '', /because .*shop[\\/]\.git says that git's data of this folder is in .*elsewhere[\\/]\.git, and that does not name this folder\. A session could have made it so.*README, so it did not start\./);
  fs.unlinkSync(path.join(l.shop, '.git'));
  await idle(l.store, (await start(l.manager, 'hello')).id);
});

test('a stop waits for the git that reads the branch in its folder', RUNS, async () => {
  const l = ledung();
  const s = await start(l.manager, 'hello');
  await idle(l.store, s.id);
  const live = (l.manager as any).live.get(s.id);
  // Started as after a turn, and answered only when the test says so.
  let answer = () => {};
  live.runner.currentBranch = () => new Promise((resolve) => { answer = () => resolve('a-branch'); });
  live.refreshBranch();
  let stopped = false;
  const stop = l.manager.stop(s.id).then(() => { stopped = true; });
  await until(() => l.store.getSession(s.id)?.status === 'stopping' && live.connection.exitCode !== null, 'its agent to end', l.store, s.id);
  // The rest of its end takes a while too on Windows: only the git is waited for after it.
  await until(() => live.acpEnding, 'the rest of its end');
  await live.acpEnding;
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(stopped, false, 'it waits');
  answer();
  await stop;
  assert.equal(l.store.getSession(s.id)?.status, 'ended');
});

test("on a Mac, a start opens only the project's own folders, with the links in them looked at, and its commands' home where it is", MAC, async () => {
  const at = path.join(base, `l${n}`);
  const [sub, elsewhere] = [path.join(at, 'shop', 'sub'), path.join(at, 'elsewhere')];
  const l = ledung(undefined, {}, {}, [{ name: 'inner', runner: 'local', path: sub }]);
  for (const d of [sub, elsewhere]) fs.mkdirSync(d);
  const inner = await l.manager.start('inner', 'hello', { provider: 'vibe' });
  await idle(l.store, inner.id);
  await l.manager.stop(inner.id);
  fs.rmdirSync(sub);
  fs.symlinkSync(elsewhere, sub);
  fs.mkdirSync(path.join(elsewhere, 'deep'));
  // In the project's folder, and in one inside it, which Ledung has by its real path.
  for (const cwd of [undefined, 'deep']) {
    const next = await l.manager.start('inner', 'hello', { provider: 'vibe', cwd });
    const info = await until(() => (['ended', 'idle'].includes(l.store.getSession(next.id)?.status ?? '') ? l.store.getSession(next.id) : null), 'the refusal', l.store, next.id);
    assert.match(info.endReason ?? '', /can't keep this Mistral Vibe session's writes in bounds here, because .*sub is a link to .*elsewhere, in a folder where sessions can write\. .*, so it did not start\./, cwd);
  }
  // The home of the project's commands, which they can write in, is Ledung's own folder again.
  const s = await start(l.manager, 'hello');
  await idle(l.store, s.id);
  const home = (l.manager as any).live.get(s.id).acpCommandsHome() as string;
  await l.manager.stop(s.id);
  fs.renameSync(home, `${home}-was`);
  fs.symlinkSync(elsewhere, home);
  const again = await start(l.manager, 'hello');
  await idle(l.store, again.id);
  assert.ok(fs.lstatSync(home).isDirectory());
  assert.deepEqual(fs.readdirSync(elsewhere), ['deep']);
});

test("on Windows, a session in a subfolder is refused when git's data names it only by a link elsewhere in the project", ONLY_WINDOWS, async () => {
  const at = path.join(base, `l${n}`);
  const [sub, other] = [path.join(at, 'shop', 'sub'), path.join(at, 'elsewhere')];
  const l = ledung();
  for (const d of [sub, other]) fs.mkdirSync(d);
  const git = (...args: string[]) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...args], { cwd: other, windowsHide: true }).status, 0);
  git('init', '-q');
  git('commit', '-qm', 'x', '--allow-empty');
  // What the other repository still has of a worktree that is gone, and a link in its place, beside the session's folder.
  const gone = path.join(l.shop, 'w');
  git('worktree', 'add', '-q', gone, '-b', 'w');
  const file = fs.readFileSync(path.join(gone, '.git'), 'utf8');
  fs.rmSync(gone, { recursive: true });
  fs.symlinkSync(sub, gone, 'junction');
  fs.writeFileSync(path.join(sub, '.git'), file);
  const s = await start(l.manager, 'hello', { cwd: sub });
  const info = await until(() => (['ended', 'idle'].includes(l.store.getSession(s.id)?.status ?? '') ? l.store.getSession(s.id) : null), 'the refusal', l.store, s.id);
  assert.match(info.endReason ?? '', /because .*sub[\\/]\.git says that git's data of this folder is in .*elsewhere[\\/]\.git[\\/]worktrees[\\/]w, and that does not name this folder\./);
  fs.unlinkSync(path.join(sub, '.git'));
  await idle(l.store, (await start(l.manager, 'hello', { cwd: sub })).id);
});

test('on Windows, a start is refused in plain words when its walls do not hold or its home is too deep, and leaves no rule', ONLY_WINDOWS, async () => {
  const refused = async (l: ReturnType<typeof ledung>) => {
    const s = await start(l.manager, 'hello');
    const info = await until(() => (l.store.getSession(s.id)?.status === 'ended' ? l.store.getSession(s.id) : null), 'the refusal', l.store, s.id);
    assert.ok(!fs.existsSync(path.join(l.home, '.vibe', 'logs', 'fake.log')), 'the agent was not started');
    return info.endReason ?? '';
  };
  const l = ledung(undefined, {}, { sensitive: { commandPatterns: ['ledung-start-check'], pathPatterns: [] } });
  const rules = () => spawnSync('icacls.exe', [l.shop], { encoding: 'utf8', windowsHide: true }).stdout;
  const before = rules();
  assert.match(await refused(l), /could not put up what keeps this Mistral Vibe session in bounds \(Ledung's check of its commands could not run/);
  assert.equal(rules(), before);
  assert.match(await refused(ledung({ enabled: true, program: FAKE, home: path.join(base, 'x'.repeat(100)) })), /home folder .* has too long a path: .*Give it a shorter one/);
});
