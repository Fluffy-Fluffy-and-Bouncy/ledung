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
    // A sensitive prompt's explanation (#730) would start a real Claude Code: not this test's subject.
    (manager as unknown as { explainPermission: () => void }).explainPermission = () => {};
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

const say = (s: string) => fs.writeSync(1, `MEASURE ${s}\n`);
let session: Record<string, string> = {};
const own = Object.fromEntries(Object.entries({ ...process.env }).filter(([, v]) => v !== undefined)) as Record<string, string>;
test('MEASURE 896: the steps of a stop', ONLY_WINDOWS, async () => {
  const l = ledung();
  const s = await start(l.manager, 'hello');
  await idle(l.store, s.id);
  session = { ...(l.manager as any).live.get(s.id).acpWindows.env };
  const at = Date.now();
  await l.manager.stop(s.id);
  say(`stop took ${Date.now() - at} ms`);
  await new Promise((r) => setTimeout(r, 12000));
  const lines: [number, string][] = [];
  for (const f of fs.readdirSync(process.env.LEDUNG_DATA_DIR!, { recursive: true, encoding: 'utf8' }).filter((f) => f.includes(s.id) && f.endsWith('.log'))) for (const x of fs.readFileSync(path.join(process.env.LEDUNG_DATA_DIR!, f), 'utf8').split('\n')) { const m = /^(\S+Z) (.*)$/.exec(x); if (m) lines.push([Date.parse(m[1]!) - at, m[2]!]); }
  for (const [ms, x] of lines.sort((a, b) => a[0] - b[0])) say(`  ${ms} ${x}`);
  say(`  session PATH ${session.PATH}`);
});
const step = `$w=[Diagnostics.Stopwatch]::StartNew(); $up=[int]([DateTime]::Now-[Diagnostics.Process]::GetCurrentProcess().StartTime).TotalMilliseconds; Import-Module "$PSHOME\\Modules\\CimCmdlets\\CimCmdlets.psd1"; $i=$w.ElapsedMilliseconds; $l=Get-CimInstance Win32_Process; $q=$w.ElapsedMilliseconds; $n=0; $l | ForEach-Object { $n++; $null="$($_.CreationDate.ToFileTimeUtc())" }; "started $up, import $i, query $q, done $($w.ElapsedMilliseconds), $n processes"`;
const wmi = `$w=[Diagnostics.Stopwatch]::StartNew(); $n=([wmisearcher]'SELECT ProcessId,ParentProcessId,CreationDate,Name FROM Win32_Process').Get().Count; "query $($w.ElapsedMilliseconds), $n processes"`;
const old = `$w=[Diagnostics.Stopwatch]::StartNew(); $n=@(Get-CimInstance Win32_Process).Count; "searched and query $($w.ElapsedMilliseconds), $n processes"`;
// One at a time, as the host's.
const parts: [string, () => Record<string, string>, string][] = [
  ['session empty script', () => session, '1'], ['session steps', () => session, step], ['session wmisearcher', () => session, wmi],
  ['own empty script', () => own, '1'], ['own steps', () => own, step], ['own wmisearcher', () => own, wmi],
  ['session + own LOCALAPPDATA', () => ({ ...session, LOCALAPPDATA: own.LOCALAPPDATA! }), step], ['session + own USERPROFILE', () => ({ ...session, USERPROFILE: own.USERPROFILE! }), step], ['session + own PATH', () => ({ ...session, PATH: own.PATH ?? own.Path ?? '' }), step],
  ['session as main has it', () => session, old], ['own as main has it', () => own, old], ['modules', () => own, '$env:PSModulePath -split ";" | ForEach-Object { "$_ $(@(Get-ChildItem $_ -ErrorAction SilentlyContinue).Count)" }'],
];
for (const [name, env, script] of parts) test(`MEASURE 896: ${name}`, ONLY_WINDOWS, () => {
  const t = Date.now();
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: env(), windowsHide: true, encoding: 'utf8', timeout: HANG_MS });
  say(`  ${name}: ${Date.now() - t} ms · ${`${r.stdout}${r.stderr}`.trim().replace(/\s*\r?\n\s*/g, ' | ').slice(0, 300)}`);
});
