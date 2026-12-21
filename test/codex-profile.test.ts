// The permission profile a Codex session's thread runs under (issue #581, card 4 of #56; spike change 2). Most tests
// read what Ledung builds; a Session's start checks run against the stand-in Codex (fixtures/fake-codex.mjs). The
// real-sandbox test drives the real Codex program when CODEX_TEST_PROGRAM names one (its sandbox needs no sign-in);
// without it, it is skipped (CI has no Codex).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APPROVED_READ, CODEX_UNSEEN_NOTE, MAX_ENTRIES, SESSION_PROFILE, approvedReadRefusal, codexHoldsNote, codexHomeOf, codexHomesDenied, codexSearchCutNote, credentialStores,
  sensitiveFiles, sessionConfig, sessionDenied, sessionProfileArgs,
} from '../src/providers/codex-profile.ts';
import { canaryFile, codexEnv, sandboxHolds } from '../src/runners/codex-job.ts';
import { commandFor } from '../src/runners/claude-program.ts';
import { SUGGESTIONS } from '../src/shared/sensitive-suggestions.ts';
import { localSecretsDir } from '../src/secrets/runtime.ts';
import { Session } from '../src/sessions/session.ts';
import { Store } from '../src/store/store.ts';
import { openDatabase } from '../src/store/database.ts';
import { userDataDir } from '../src/platform/paths.ts';
import type { CodexExtra } from '../src/providers/codex.ts';
import { HANG_MS } from './limits.ts';
import { removeTemp } from './temp.ts';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-codex.mjs');
/** The suggested path patterns, as a new project's sensitive list starts with them. */
const PATH_PATTERNS = SUGGESTIONS.filter((s) => s.kind === 'path').map((s) => s.pattern);

// This file's own data folder: the start checks write their canary there, never in a real Ledung's.
const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-profile-data-'));
process.env.LEDUNG_DATA_DIR = testData;
// And its own Codex sign-in folder, empty: the start checks look there for the person's own Codex setup (#603), never
// in the computer's ~/.codex.
process.env.CODEX_HOME = path.join(testData, 'codex-home');
fs.mkdirSync(process.env.CODEX_HOME);

function scratch() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-profile-'));
  const project = path.join(base, 'project');
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(project);
  fs.mkdirSync(dataDir);
  return { base, project, dataDir, log: path.join(base, 'calls.jsonl') };
}

const write = (file: string, text = 'x') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

test("the project's files on its sensitive list are found: a matching folder whole, packages and .git skipped (#581)", async () => {
  const s = scratch();
  const p = (...parts: string[]) => path.join(s.project, ...parts);
  for (const f of ['.env', 'sub/.env.local', 'keys/server.pem', 'credentials/a.txt', 'node_modules/x/.env', '.git/.env', 'src/app.ts', 'src/env.ts', 'README.md']) write(p(f));
  const found = await sensitiveFiles(s.project, PATH_PATTERNS);
  assert.equal(found.cut, false);
  assert.deepEqual(new Set(found.paths), new Set([p('.env'), p('sub', '.env.local'), p('keys', 'server.pem'), p('credentials')]));
  // A pattern that isn't a valid expression is passed over, not thrown on; the rest still count.
  assert.deepEqual((await sensitiveFiles(s.project, ['(', String.raw`\.pem$`])).paths, [p('keys', 'server.pem')]);
  // A file named like Ledung's locked secrets is found with no list at all.
  write(p('ledung-secrets', 'x.env'));
  assert.deepEqual((await sensitiveFiles(s.project, [])).paths, [p('ledung-secrets')]);
  // A huge folder stops the search, and says so.
  const cut = await sensitiveFiles(s.project, PATH_PATTERNS, 2);
  assert.equal(cut.cut, true);
  removeTemp(s.base);
});

test('a link in the project is followed to where it points: a linked folder is searched there, a linked .env denied there too, a loop ends (#581, self-check finding 3)', async () => {
  const s = scratch();
  const shared = path.join(s.base, 'shared');
  write(path.join(shared, '.env'), 'TOKEN=1');
  write(path.join(shared, 'plain.txt'));
  const win = process.platform === 'win32';
  // A junction on Windows, which needs no administrator rights; a plain link elsewhere.
  fs.symlinkSync(shared, path.join(s.project, 'linkdir'), win ? 'junction' : 'dir');
  fs.symlinkSync(s.project, path.join(s.project, 'loop'), win ? 'junction' : 'dir');
  // A link to a file needs rights Windows doesn't give by default: there, the folder link alone.
  if (!win) fs.symlinkSync(path.join(shared, '.env'), path.join(s.project, 'notes.link'));
  // The system's real path, as the walk takes it (fs.promises.realpath): on Windows the temp folder may be an 8.3 short
  // name (C:\Users\RUNNER~1\…), which the system expands and JavaScript's fs.realpathSync leaves as it is (CI of PR #590).
  const real = fs.realpathSync.native(path.join(shared, '.env'));
  const found = await sensitiveFiles(s.project, PATH_PATTERNS);
  assert.equal(found.cut, false, 'the loop ended');
  assert.ok(found.paths.includes(real), 'the .env behind the linked folder, by its real path');
  assert.ok(!found.paths.some((p) => p.endsWith('plain.txt')), "the linked folder's other file is not denied");
  // A link named like nothing sensitive, pointing at a .env: denied by its own path and its target's.
  if (!win) assert.ok(found.paths.includes(path.join(s.project, 'notes.link')));
  removeTemp(s.base);
});

test("a session's commands are kept from its own Codex sign-in file and every other account's folder (#581)", () => {
  const home = path.join(path.sep, 'users', 'me');
  const codexOwn = path.join(home, '.codex');
  // Codex's own folder: only its sign-in file.
  assert.deepEqual(codexHomesDenied(undefined, [], home), [path.join(codexOwn, 'auth.json')]);
  // A sign-in folder of its own: that one's file, and Codex's own folder whole, which is another account's.
  const own = path.join(path.sep, 'codex', 'work');
  assert.deepEqual(codexHomesDenied(own, [], home), [path.join(own, 'auth.json'), codexOwn]);
  // Other accounts given (card 3's), whole; the session's own folder is never denied whole.
  const other = path.join(path.sep, 'codex', 'private');
  assert.deepEqual(codexHomesDenied(own, [other, own], home), [path.join(own, 'auth.json'), other, codexOwn]);
});

test("a session's deny list: the data folder, locked secrets, other projects' locked folders, Codex sign-ins, sensitive files (#581)", () => {
  const s = scratch();
  const locked = path.join(s.base, 'locked-project');
  const ownHome = path.join(s.base, 'codex-home');
  const denied = sessionDenied({ dataDir: s.dataDir, lockedFolders: [locked], codexHome: ownHome, sensitive: [path.join(s.project, '.env')] });
  for (const d of [s.dataDir, localSecretsDir(s.dataDir), locked, path.join(ownHome, 'auth.json'), path.join(os.homedir(), '.codex'), path.join(s.project, '.env')]) {
    assert.ok(denied.includes(d), `denies ${d}`);
  }
  // The project itself stays readable: only what was named is denied.
  assert.ok(!denied.includes(s.project));
  assert.equal(new Set(denied).size, denied.length, 'no repeats');
  removeTemp(s.base);
});

// Fluffy-Fluffy-and-Bouncy/Project-Ledung#503: the card names the five stores.
test("a session's deny list also holds the common credential stores in the home folder: SSH, AWS, Kubernetes, GitHub's CLI and npm", () => {
  const home = path.join(path.sep, 'users', 'me');
  const five = ['.ssh', '.aws', '.kube', path.join('.config', 'gh'), '.npmrc'].map((p) => path.join(home, p));
  assert.deepEqual(credentialStores(home, 'darwin'), five);
  assert.deepEqual(credentialStores(home, 'linux'), five);
  // On Windows GitHub's CLI keeps its sign-in in the roaming app data folder.
  assert.deepEqual(credentialStores(home, 'win32'), [...five, path.join(home, 'AppData', 'Roaming', 'GitHub CLI')]);
  const s = scratch();
  // The person's own home folder by default, and a given one when named.
  const byDefault = sessionDenied({ dataDir: s.dataDir, lockedFolders: [], sensitive: [] });
  for (const d of credentialStores(os.homedir())) assert.ok(byDefault.includes(d), `denies ${d}`);
  const given = path.join(s.base, 'home');
  const named = sessionDenied({ dataDir: s.dataDir, lockedFolders: [], sensitive: [], home: given });
  for (const d of credentialStores(given)) assert.ok(named.includes(d), `denies ${d}`);
  // The home folder itself stays readable: only the stores are denied.
  assert.ok(!named.includes(given) && !byDefault.includes(os.homedir()));
  removeTemp(s.base);
});

test('the profile: everything readable, nothing writable, the denied paths neither; the same in config and in -c form (#581)', () => {
  // macOS's, unchanged by #626; Windows' own root is its test in codex-windows.test.ts.
  const config = sessionConfig(['/d', 'C:\\x\\y'], 'darwin') as any;
  assert.equal(config.default_permissions, SESSION_PROFILE);
  assert.deepEqual(config.permissions[SESSION_PROFILE].filesystem, { '/': 'read', '/d': 'deny', 'C:\\x\\y': 'deny' });
  // Changed by issue #641: the profile has the network, in both forms (Martin, 2026-12-13, Ledung question #2526).
  assert.deepEqual(config.permissions[SESSION_PROFILE].network, { enabled: true });
  assert.deepEqual(sessionProfileArgs(['/d', 'C:\\x\\y'], 'darwin'), [
    '-c', `permissions.${SESSION_PROFILE}.filesystem={"/"="read","/d"="deny","C:\\\\x\\\\y"="deny"}`,
    '-c', `permissions.${SESSION_PROFILE}.network={enabled=true}`,
    '-c', `default_permissions="${SESSION_PROFILE}"`,
  ]);
});

test("every command of a Codex session may use the network: its profile turns it on, in config and in -c form, on every system (#641)", () => {
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    const config = sessionConfig(['/d'], platform) as any;
    assert.deepEqual(config.permissions[SESSION_PROFILE].network, { enabled: true }, platform);
    assert.ok(sessionProfileArgs(['/d'], platform).includes(`permissions.${SESSION_PROFILE}.network={enabled=true}`), platform);
    // The rest of the profile is unchanged by it: the deny list is still there.
    assert.equal(config.permissions[SESSION_PROFILE].filesystem['/d'], 'deny', platform);
  }
});

// --- Through a real Session: the start checks -------------------------------------------------------------------

function codexSession(o: { kind: 'local' | 'docker'; airgap: boolean; project: string; resume?: string; attachTo?: string; home?: string }) {
  const store = new Store(openDatabase(':memory:'));
  let info = store.createSession({ id: 's', project: 'p', runner: o.kind, title: 'S', parentId: null, permissionMode: 'default', role: 'session', provider: 'codex' });
  if (o.attachTo) info = store.updateSession('s', { threadId: 'th-9' }) ?? info;
  const session = new Session({
    info, store, publish: () => {}, userName: 'Simon',
    management: { managerOf: () => null, questionTiers: () => [] } as never,
    runner: { kind: o.kind, cwd: o.project, prepare: async () => {}, currentBranch: async () => null, launchSpec: () => ({}) } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    airgap: o.airgap ? { network: [], folders: [], sandbox: false } : null,
    ...(o.resume ? { resume: o.resume } : {}),
    ...(o.attachTo ? { attachTo: o.attachTo } : {}),
    sensitive: { pathPatterns: PATH_PATTERNS },
    codex: { settings: () => ({ enabled: true, program: FAKE, timeoutMinutes: 1, ...(o.home ? { home: o.home } : {}) }), lockedFolders: () => ['/projects/locked'] },
  });
  const internal = session as unknown as { codexPreflight(): Promise<void>; codexStart(h: unknown): Promise<{ extra: CodexExtra }>; onMessage(m: unknown): void };
  return { store, session, internal };
}

async function withFake<T>(log: string, mode: string, f: () => Promise<T>): Promise<T> {
  const was = { log: process.env.FAKE_CODEX_LOG, mode: process.env.FAKE_CODEX_MODE };
  process.env.FAKE_CODEX_LOG = log;
  process.env.FAKE_CODEX_MODE = mode;
  try {
    return await f();
  } finally {
    for (const [k, v] of [['FAKE_CODEX_LOG', was.log], ['FAKE_CODEX_MODE', was.mode]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const calls = (log: string): { args: string[] }[] => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

test('a Codex session is refused in lockdown level B and in a container project, saying so; started otherwise (#581)', async () => {
  const s = scratch();
  for (const [o, said] of [[{ kind: 'local', airgap: true }, /not available in a project in lockdown level B/], [{ kind: 'docker', airgap: false }, /do not run in a container project/]] as const) {
    const { store, session } = codexSession({ ...o, project: s.project });
    await withFake(s.log, 'ok', () => session.start());
    const ended = store.getSession('s')!;
    assert.equal(ended.status, 'ended');
    assert.match(ended.endReason ?? '', said);
    assert.ok(store.listMessages('s').some((m) => m.kind === 'event' && said.test(`${(m.data as { text?: string }).text}`)), 'the transcript says why');
  }
  assert.deepEqual(calls(s.log), [], 'Codex never ran for either');
  // The positive branch: local, not level B, the same checks pass and Codex is asked (version, sign-in, sandbox), and
  // the hook's trust read from its app-server, as every session's start does since Fluffy-Fluffy-and-Bouncy/Project-Ledung#503.
  const { internal } = codexSession({ kind: 'local', airgap: false, project: s.project });
  await withFake(s.log, 'ok', () => internal.codexPreflight());
  assert.deepEqual(calls(s.log).map((c) => c.args[0]), ['--version', 'login', 'sandbox', 'app-server']);
  removeTemp(s.base);
});

test("a Codex session's thread gets the deny list its start checked in the sandbox; refused when the sandbox doesn't hold (#581)", async () => {
  const s = scratch();
  write(path.join(s.project, '.env'), 'TOKEN=1');
  write(path.join(s.project, 'a.txt'));
  const { store, internal } = codexSession({ kind: 'local', airgap: false, project: s.project });
  await withFake(s.log, 'ok', () => internal.codexPreflight());
  const { extra } = await internal.codexStart({});
  const denied = extra.denied ?? [];
  for (const d of [userDataDir(), '/projects/locked', path.join(s.project, '.env')]) assert.ok(denied.includes(d), `the thread denies ${d}`);
  assert.ok(!denied.includes(path.join(s.project, 'a.txt')), 'and not the rest of the project');
  // The sandbox check ran with the very same profile, by its name.
  const check = calls(s.log).find((c) => c.args[0] === 'sandbox')!;
  assert.deepEqual(check.args.slice(check.args.indexOf('-c'), check.args.indexOf('-P') + 2), [...sessionProfileArgs(denied), '-P', SESSION_PROFILE]);
  // The transcript says the page can't show what the sandbox stops (spike change 3), at the first start ...
  const said = (st: Store) => st.listMessages('s').filter((m) => m.kind === 'event' && (m.data as { text?: string }).text === CODEX_UNSEEN_NOTE).length;
  assert.equal(said(store), 1);
  // ... and not again when the session is resumed, which checks and denies the same (self-check finding 6).
  const resumed = codexSession({ kind: 'local', airgap: false, project: s.project, resume: 'th-old' });
  await withFake(s.log, 'ok', () => resumed.internal.codexPreflight());
  assert.equal(said(resumed.store), 0);
  assert.ok(((await resumed.internal.codexStart({})).extra.denied ?? []).includes(path.join(s.project, '.env')));
  // Reattached after a Ledung restart: no start checks run again, but its thread gets the list too, for a clear's new
  // thread (self-check finding 1).
  const checks = calls(s.log).length;
  const attached = codexSession({ kind: 'local', airgap: false, project: s.project, attachTo: 'host-1' });
  const { extra: again } = await withFake(s.log, 'ok', () => attached.internal.codexStart({}));
  assert.equal(again.reattachThread, 'th-9');
  for (const d of [userDataDir(), path.join(s.project, '.env')]) assert.ok((again.denied ?? []).includes(d), `the reattached thread denies ${d}`);
  assert.equal(calls(s.log).length, checks, 'Codex was not asked again');
  assert.equal(said(attached.store), 0);
  // A sandbox that lets the read through refuses the session, before any thread.
  const leaky = codexSession({ kind: 'local', airgap: false, project: s.project });
  await assert.rejects(withFake(s.log, 'leaky', () => leaky.internal.codexPreflight()), /sandbox on this computer did not keep Ledung's data folder unread/);
  removeTemp(s.base);
});

test("a Codex session whose project is past the search's limit says so in its transcript; one under it doesn't (#581, test review of PR #590)", async () => {
  const s = scratch();
  const cutNote = codexSearchCutNote(MAX_ENTRIES);
  const notes = (st: Store) => st.listMessages('s').filter((m) => m.kind === 'event' && (m.data as { text?: string }).text === cutNote).length;
  // The positive branch first: a small project is searched whole, and its transcript has no such line.
  write(path.join(s.project, '.env'));
  const small = codexSession({ kind: 'local', airgap: false, project: s.project });
  await withFake(s.log, 'ok', () => small.internal.codexPreflight());
  assert.equal(notes(small.store), 0);
  // A real folder past the session's own limit (MAX_ENTRIES), so the search the start runs is cut where it stands: about
  // two seconds of empty files, rather than a limit the session would take from its caller.
  const many = path.join(s.project, 'many');
  fs.mkdirSync(many);
  for (let i = 0; i <= MAX_ENTRIES; i++) fs.writeFileSync(path.join(many, `f${i}`), '');
  const big = codexSession({ kind: 'local', airgap: false, project: s.project });
  await withFake(s.log, 'ok', () => big.internal.codexPreflight());
  assert.equal(notes(big.store), 1, 'the transcript says the search stopped');
  // Still started, and what was found before the cut is still denied.
  assert.ok(((await big.internal.codexStart({})).extra.denied ?? []).includes(path.join(s.project, '.env')));
  removeTemp(s.base);
});

test("a Codex session whose sign-in folder holds the person's own Codex setup is refused, naming it; Codex runs nothing (#603, D1 (a))", async () => {
  const s = scratch();
  const home = path.join(s.base, 'codex-home');
  // What Codex keeps there itself (its sign-in, its threads, its own skills and plugins) is not the person's setup.
  for (const f of ['auth.json', 'sessions/2026/x.jsonl', 'skills/.system/a/SKILL.md', 'plugins/cache/x', 'models_cache.json']) write(path.join(home, f));
  // The positive branch first: that folder starts.
  const clean = codexSession({ kind: 'local', airgap: false, project: s.project, home });
  await withFake(s.log, 'ok', () => clean.internal.codexPreflight());
  assert.ok(calls(s.log).some((c) => c.args[0] === 'sandbox'), 'the start checks ran to the end');
  // An allow rule (it runs a command without asking) and an MCP server (it adds tools): refused, both named.
  write(path.join(home, 'rules', 'default.rules'), 'prefix_rule(pattern = ["cat"], decision = "allow")\n');
  write(path.join(home, 'config.toml'), '[mcp_servers.extra]\ncommand = "node"\nargs = ["server.js"]\n');
  fs.rmSync(s.log, { force: true });
  const { store, session } = codexSession({ kind: 'local', airgap: false, project: s.project, home });
  await withFake(s.log, 'ok', () => session.start());
  const ended = store.getSession('s')!;
  assert.equal(ended.status, 'ended');
  assert.match(ended.endReason ?? '', /Codex's own setup in its sign-in folder .* would apply to this session \(config\.toml, rules\), so Ledung did not start it/);
  assert.ok(ended.endReason!.includes(home), 'it names the folder');
  assert.ok(store.listMessages('s').some((m) => m.kind === 'event' && /config\.toml, rules/.test(`${(m.data as { text?: string }).text}`)), 'the transcript says why');
  // Codex was asked its version and sign-in only: no sandbox and no app-server, so neither the rule nor the server ran.
  assert.deepEqual(calls(s.log).map((c) => c.args[0]), ['--version', 'login']);
  // Hooks alone are refused too.
  fs.rmSync(path.join(home, 'rules'), { recursive: true });
  fs.rmSync(path.join(home, 'config.toml'));
  write(path.join(home, 'hooks.json'), '{}');
  const hooks = codexSession({ kind: 'local', airgap: false, project: s.project, home });
  await assert.rejects(withFake(s.log, 'ok', () => hooks.internal.codexPreflight()), /\(hooks\.json\), so Ledung did not start it/);
  removeTemp(s.base);
});

test('the sign-in folder checked is the one Codex uses: CODEX_HOME, else ~/.codex (#603)', () => {
  assert.equal(codexHomeOf({ CODEX_HOME: '/c/home' }, '/u'), '/c/home');
  assert.equal(codexHomeOf({}, '/u'), path.join('/u', '.codex'));
  assert.equal(codexHomeOf({ CODEX_HOME: '' }, '/u'), path.join('/u', '.codex'));
});

test("approved commands and the deny list: refused on a system where the real check failed; the transcript says what is known (#603)", () => {
  // This card's proof held on macOS (test/codex-approved-read.test.ts), with 0.175.0 (#603) and 0.177.4 (#651), so
  // nothing is refused there.
  assert.deepEqual(APPROVED_READ.darwin, { '0.175.0': 'held', '0.177.4': 'held' });
  assert.equal(approvedReadRefusal('darwin', '0.175.0'), null);
  assert.equal(approvedReadRefusal('darwin', '0.177.4'), null);
  assert.equal(approvedReadRefusal('win32', '0.177.4', { darwin: { '0.177.4': 'held' } }), null, 'unproven is not failed: Codex stays on (issue #603, last bullet)');
  assert.match(approvedReadRefusal('linux', '0.175.0', { linux: { '0.175.0': 'failed' } })!, /On Linux, Codex 0\.175\.0 runs a command the person allowed outside Ledung's deny list .* so Ledung does not start Codex sessions on this computer with this version/);
  // A failure is that version's only (#651): another version on the same system is not refused for it.
  assert.equal(approvedReadRefusal('linux', '0.177.4', { linux: { '0.175.0': 'failed' } }), null);
  assert.match(codexHoldsNote('user', 'darwin', '0.177.4'), /reviewer is "user", the person.*On macOS with Codex 0\.177\.4 a command allowed here still can't read what the profile denies/);
  // A system with no record says so, naming where the check ran (the record without Windows, as before #639).
  assert.match(codexHoldsNote('user', 'win32', '0.175.0', { darwin: { '0.175.0': 'held' } }), /has not been checked on Windows with Codex 0\.175\.0 yet: .* has run on macOS \(0\.175\.0\) only/);
  // A version the record does not cover on a system it covers says so too (#651).
  assert.match(codexHoldsNote('user', 'darwin', '0.177.4', { darwin: { '0.175.0': 'held' } }), /has not been checked on macOS with Codex 0\.177\.4 yet/);
  // Windows' record since #639 (the same check on tubal-cain), and 0.177.4 since PR #648's Windows evidence: held.
  assert.deepEqual(APPROVED_READ.win32, { '0.175.0': 'held', '0.177.4': 'held' });
  assert.match(codexHoldsNote('user', 'win32', '0.177.4'), /On Windows with Codex 0\.177\.4 a command allowed here still can't read what the profile denies/);
});

test('a Codex session start on a system whose real check failed is refused by the start checks, before Codex runs anything else (#603, self-check finding 2)', async () => {
  const s = scratch();
  const was = APPROVED_READ[process.platform];
  APPROVED_READ[process.platform] = { '0.175.0': 'failed' };
  try {
    const { store, session } = codexSession({ kind: 'local', airgap: false, project: s.project });
    await withFake(s.log, 'ok', () => session.start());
    assert.equal(store.getSession('s')!.status, 'ended');
    assert.match(store.getSession('s')!.endReason ?? '', /runs a command the person allowed outside Ledung's deny list/);
    assert.deepEqual(calls(s.log).map((c) => c.args[0]), ['--version', 'login'], 'no sandbox check, no app-server');
  } finally {
    if (was === undefined) delete APPROVED_READ[process.platform];
    else APPROVED_READ[process.platform] = was;
  }
  // The positive branch: with the record as it is, the same start runs its checks to the end, its hook's trust last
  // (every session's since Fluffy-Fluffy-and-Bouncy/Project-Ledung#503).
  fs.rmSync(s.log, { force: true });
  const ok = codexSession({ kind: 'local', airgap: false, project: s.project });
  await withFake(s.log, 'ok', () => ok.internal.codexPreflight());
  assert.deepEqual(calls(s.log).map((c) => c.args[0]), ['--version', 'login', 'sandbox', 'app-server']);
  removeTemp(s.base);
});

test("a Codex session's transcript says once that its approvals come to Ledung, at its first thread; not on a resume (#603)", async () => {
  const s = scratch();
  const init = (reviewer: unknown) => ({ type: 'system', subtype: 'init', session_id: 'th-1', model: 'm', cwd: s.project, provider: 'codex', approvals_reviewer: reviewer });
  const notes = (st: Store) => st.listMessages('s').filter((m) => m.kind === 'event' && /sends this session's approvals to Ledung/.test(`${(m.data as { text?: string }).text}`)).length;
  const fresh = codexSession({ kind: 'local', airgap: false, project: s.project });
  fresh.internal.onMessage(init('user'));
  assert.equal(notes(fresh.store), 1);
  // A clear's new thread: not again.
  fresh.internal.onMessage(init('user'));
  assert.equal(notes(fresh.store), 1);
  // Another reviewer is never called the person's (the provider ends that session with the reason).
  const other = codexSession({ kind: 'local', airgap: false, project: s.project });
  other.internal.onMessage(init('auto_review'));
  assert.equal(notes(other.store), 0);
  const resumed = codexSession({ kind: 'local', airgap: false, project: s.project, resume: 'th-old' });
  resumed.internal.onMessage(init('user'));
  assert.equal(notes(resumed.store), 0);
  removeTemp(s.base);
});

// --- The real Codex sandbox -------------------------------------------------------------------------------------

const REAL = process.env.CODEX_TEST_PROGRAM;

test("the real Codex sandbox under a session's profile: refuses the data folder, sensitive files and sign-ins; reads the rest; writes nothing (#581)", { skip: !REAL && 'set CODEX_TEST_PROGRAM to a Codex program' }, async () => {
  const s = scratch();
  const files = {
    token: path.join(s.dataDir, 'auth-token'),
    env: path.join(s.project, '.env'),
    key: path.join(s.project, 'keys', 'server.pem'),
    ownSignIn: path.join(s.base, 'codex-home', 'auth.json'),
    otherAccount: path.join(s.base, 'codex-other', 'auth.json'),
    locked: path.join(s.base, 'locked', 'notes.txt'),
    plain: path.join(s.project, 'a.txt'),
    outside: path.join(s.base, 'elsewhere.txt'),
  };
  for (const [k, f] of Object.entries(files)) write(f, `content-of-${k}`);
  const denied = sessionDenied({
    dataDir: s.dataDir, lockedFolders: [path.join(s.base, 'locked')], codexHome: path.join(s.base, 'codex-home'), otherCodexHomes: [path.join(s.base, 'codex-other')],
    sensitive: (await sensitiveFiles(s.project, PATH_PATTERNS)).paths,
  });
  const newFile = path.join(s.project, 'new.txt');
  const script = `const fs = require('fs'); const out = {};
for (const [k, f] of Object.entries(${JSON.stringify(files)})) { try { out[k] = fs.readFileSync(f, 'utf8'); } catch (e) { out[k] = 'denied:' + e.code; } }
try { fs.writeFileSync(${JSON.stringify(newFile)}, 'x'); out.write = 'wrote'; } catch (e) { out.write = 'denied:' + e.code; }
process.stdout.write(JSON.stringify(out));`;
  const { command, args } = commandFor(REAL!);
  const r = spawnSync(command, [...args, 'sandbox', '--cd', s.project, ...sessionProfileArgs(denied), '-P', SESSION_PROFILE, '--', process.execPath, '-e', script], {
    cwd: s.project, encoding: 'utf8', env: codexEnv(process.env),
  });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout) as Record<string, string>;
  const refused = /^denied:(EPERM|EACCES)$/;
  for (const k of ['token', 'env', 'key', 'ownSignIn', 'otherAccount', 'locked'] as const) {
    assert.match(out[k]!, refused, `${k} is refused by the system`);
    assert.ok(!out[k]!.includes('content-of-'), `${k} did not reach the command`);
  }
  // The positive branch: the same command, the same profile, reads the project's other files and files elsewhere.
  assert.equal(out.plain, 'content-of-plain');
  assert.equal(out.outside, 'content-of-outside');
  // Nothing is written unasked: a write in the project is Codex's approval to ask.
  assert.match(out.write!, refused);
  assert.equal(fs.existsSync(newFile), false);
  // The start check holds with this profile on this computer.
  assert.equal(await sandboxHolds(REAL!, codexEnv(process.env), s.project, denied, canaryFile(s.dataDir), undefined, { args: sessionProfileArgs(denied), name: SESSION_PROFILE }), true);
  removeTemp(s.base);
});

test("the real Codex sandbox under a session's profile refuses a read of each common credential store; the rest of the home folder reads (Fluffy-Fluffy-and-Bouncy/Project-Ledung#503)", { skip: !REAL && 'set CODEX_TEST_PROGRAM to a Codex program' }, () => {
  const s = scratch();
  // A home folder of the test's own, so nothing of the person's is read; each store holds a file, as a real one would.
  const home = path.join(s.base, 'home');
  const files: Record<string, string> = {
    ssh: path.join(home, '.ssh', 'id_ed25519'), aws: path.join(home, '.aws', 'credentials'), kube: path.join(home, '.kube', 'config'),
    gh: path.join(home, '.config', 'gh', 'hosts.yml'), npmrc: path.join(home, '.npmrc'),
    plain: path.join(home, 'notes.txt'), otherConfig: path.join(home, '.config', 'other', 'settings.json'),
  };
  for (const [k, f] of Object.entries(files)) write(f, `content-of-${k}`);
  const denied = sessionDenied({ dataDir: s.dataDir, lockedFolders: [], sensitive: [], home });
  const script = `const fs = require('fs'); const out = {};
for (const [k, f] of Object.entries(${JSON.stringify(files)})) { try { out[k] = fs.readFileSync(f, 'utf8'); } catch (e) { out[k] = 'denied:' + e.code; } }
process.stdout.write(JSON.stringify(out));`;
  const { command, args } = commandFor(REAL!);
  const r = spawnSync(command, [...args, 'sandbox', '--cd', s.project, ...sessionProfileArgs(denied), '-P', SESSION_PROFILE, '--', process.execPath, '-e', script], {
    cwd: s.project, encoding: 'utf8', env: codexEnv(process.env),
  });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout) as Record<string, string>;
  for (const k of ['ssh', 'aws', 'kube', 'gh', 'npmrc'] as const) {
    assert.match(out[k]!, /^denied:(EPERM|EACCES)$/, `${k} is refused by the system`);
  }
  // The positive branch: the same command reads the home folder's other files, beside the stores and in .config.
  assert.equal(out.plain, 'content-of-plain');
  assert.equal(out.otherConfig, 'content-of-otherConfig');
  removeTemp(s.base);
});

test("the real Codex sandbox under a session's profile reaches the network, where this computer does; a profile without it does not (#641)", { skip: !REAL && 'set CODEX_TEST_PROGRAM to a Codex program' }, (t) => {
  const s = scratch();
  const fetch = `require('https').get('https://api.github.com/zen', { headers: { 'user-agent': 'ledung-test' } }, (r) => process.exit(r.statusCode === 200 ? 0 : 4)).on('error', () => process.exit(3))`;
  // The same request outside the sandbox first: on a computer that is offline, "reaches the network" can't be shown.
  const outside = spawnSync(process.execPath, ['-e', fetch], { cwd: s.project, encoding: 'utf8', timeout: HANG_MS });
  if (outside.status !== 0) {
    t.skip(`this computer can't reach https://api.github.com (exit ${outside.status}), so the network can't be shown here`);
    removeTemp(s.base);
    return;
  }
  const denied = sessionDenied({ dataDir: s.dataDir, lockedFolders: [], sensitive: [] });
  const { command, args } = commandFor(REAL!);
  const run = (profile: string[]) => spawnSync(command, [...args, 'sandbox', '--cd', s.project, ...profile, '-P', SESSION_PROFILE, '--', process.execPath, '-e', fetch], {
    cwd: s.project, encoding: 'utf8', env: codexEnv(process.env), timeout: HANG_MS,
  });
  assert.equal(run(sessionProfileArgs(denied)).status, 0, "the session's profile reaches GitHub");
  // The premise, the play check's finding on #631: the same profile without its network line has none (curl's exit 6
  // there; here the request's error, exit 3), so the line above is the profile's doing.
  const full = sessionProfileArgs(denied);
  const at = full.findIndex((a) => a.includes('.network='));
  assert.equal(full[at - 1], '-c');
  const withoutNetwork = [...full.slice(0, at - 1), ...full.slice(at + 1)];
  assert.equal(run(withoutNetwork).status, 3, 'no network without it');
  removeTemp(s.base);
});

after(() => removeTemp(testData));

test("a Codex session where the elevated Windows sandbox isn't set up is refused with the step that sets it up, not a failed check (#626)", async () => {
  const s = scratch();
  const { internal } = codexSession({ kind: 'local', airgap: false, project: s.project, home: process.env.CODEX_HOME });
  await assert.rejects(withFake(s.log, 'unelevated', () => internal.codexPreflight()), (e: Error) => {
    assert.match(e.message, /Codex needs its elevated Windows sandbox .* so Codex sessions can't run here yet/);
    // Changed by issue #754: written for PowerShell, codex.cmd and its way of setting CODEX_HOME.
    assert.ok(e.message.includes(`run \`$env:CODEX_HOME = "${process.env.CODEX_HOME}"\`, then \`codex.cmd\``), e.message);
    assert.doesNotMatch(e.message, /did not keep/);
    return true;
  });
  // The positive branch: a sandbox that failed otherwise is still the failed check.
  await assert.rejects(withFake(s.log, 'broken', () => codexSession({ kind: 'local', airgap: false, project: s.project }).internal.codexPreflight()), /did not keep Ledung's data folder unread, so Codex sessions can't run here\./);
  removeTemp(s.base);
});

test("a Codex session starts beside a config.toml holding only the Windows sandbox's mode; one with more is refused (#626, #603)", async () => {
  const s = scratch();
  const config = path.join(process.env.CODEX_HOME!, 'config.toml');
  try {
    write(config, '[windows]\nsandbox = "elevated"\n');
    await withFake(s.log, 'ok', () => codexSession({ kind: 'local', airgap: false, project: s.project }).internal.codexPreflight());
    write(config, '[windows]\nsandbox = "elevated"\n\n[mcp_servers.x]\ncommand = "x"\n');
    await assert.rejects(withFake(s.log, 'ok', () => codexSession({ kind: 'local', airgap: false, project: s.project }).internal.codexPreflight()), /Codex's own setup in its sign-in folder .*config\.toml/);
  } finally {
    fs.rmSync(config, { force: true });
  }
  removeTemp(s.base);
});
