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

test('MEASURE 896: the steps of a stop', { skip: !WINDOWS, timeout: 600_000 }, async () => {
  const { spawn } = await import('node:child_process');
  const out = (s: string) => fs.writeSync(1, `MEASURE ${s}\n`);
  const l = ledung();
  for (let i = 0; i < 2; i++) {
    const s = await start(l.manager, 'hello');
    await idle(l.store, s.id);
    const env = { ...(l.manager as any).live.get(s.id).acpWindows.env } as Record<string, string>;
    const at = Date.now();
    await l.manager.stop(s.id);
    out(`stop ${i} took ${Date.now() - at} ms`);
    await new Promise((r) => setTimeout(r, 15000));
    const lines: [number, string][] = [];
    for (const f of fs.readdirSync(process.env.LEDUNG_DATA_DIR!, { recursive: true, encoding: 'utf8' }).filter((f) => f.includes(s.id) && f.endsWith('.log'))) for (const x of fs.readFileSync(path.join(process.env.LEDUNG_DATA_DIR!, f), 'utf8').split('\n')) { const m = /^(\S+Z) (.*)$/.exec(x); if (m) lines.push([Date.parse(m[1]!) - at, m[2]!]); }
    for (const [ms, x] of lines.sort((a, b) => a[0] - b[0])) out(`  ${ms} ${x}`);
    if (i) break;
    // One listing at a time, as the host's, taken apart.
    const time = async (name: string, e: Record<string, string>, script: string, program = 'powershell.exe', args = ['-NoProfile', '-NonInteractive', '-Command', script]) => {
      const t = Date.now();
      const said = await new Promise<string>((resolve) => { const c = spawn(program, args, { env: e, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { o += d; }); const k = setTimeout(() => c.kill(), 60_000); c.on('close', () => { clearTimeout(k); resolve(o); }); c.on('error', (x) => resolve(String(x))); });
      out(`  ${name}: ${Date.now() - t} ms · ${said.trim().replace(/\s*\r?\n\s*/g, ' | ').slice(0, 300)}`);
    };
    const own = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
    const step = `$w=[Diagnostics.Stopwatch]::StartNew(); $up=[int]([DateTime]::Now-[Diagnostics.Process]::GetCurrentProcess().StartTime).TotalMilliseconds; Import-Module "$PSHOME\\Modules\\CimCmdlets\\CimCmdlets.psd1"; $i=$w.ElapsedMilliseconds; $l=Get-CimInstance Win32_Process; $q=$w.ElapsedMilliseconds; $n=0; $l | ForEach-Object { $n++; $null="$($_.CreationDate.ToFileTimeUtc())" }; "started $up, import $i, query $q, done $($w.ElapsedMilliseconds), $n processes"`;
    const wmi = `$w=[Diagnostics.Stopwatch]::StartNew(); $n=([wmisearcher]'SELECT ProcessId,ParentProcessId,CreationDate,Name FROM Win32_Process').Get().Count; "query $($w.ElapsedMilliseconds), $n processes"`;
    for (const [who, e] of [['session', env], ['own', own]] as const) {
      await time(`${who} empty script`, e, '1');
      await time(`${who} steps`, e, step);
      await time(`${who} wmisearcher`, e, wmi);
    }
    await time('session + own LOCALAPPDATA', { ...env, LOCALAPPDATA: own.LOCALAPPDATA! }, step);
    await time('session + own USERPROFILE', { ...env, USERPROFILE: own.USERPROFILE! }, step);
    await time('session + own TEMP', { ...env, TEMP: os.tmpdir(), TMP: os.tmpdir() }, step);
    await time('session + own PATH', { ...env, PATH: own.PATH ?? own.Path ?? '' }, step);
    await time('session tasklist', env, '', path.join(process.env.SystemRoot!, 'System32', 'tasklist.exe'), ['/FO', 'CSV', '/NH']);
    await time('modules', own, '$env:PSModulePath -split ";" | ForEach-Object { "$_ $(@(Get-ChildItem $_ -ErrorAction SilentlyContinue).Count)" }');
    out(`  session PATH ${env.PATH}`);
  }
});
