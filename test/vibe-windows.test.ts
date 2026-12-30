// What keeps a Mistral Vibe session in bounds on Windows (issue #848): Ledung's launcher, compiled here as Ledung does,
// with real access rules on this test's own folders. Whole sessions are in acp-session.test.ts.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { applyWalls, appearedNote, checkWindowsWalls, lowFolders, openDisks, openPlacesNote, OtherProjectRuns, ownPipe, programsInside, projectOf, recoverWalls, releaseWalls, vibeShell, vibeWindowsEnv, vibeWindowsHook, VIBE_PROJECT_MAX, type VibeShell, wallsProgram, windowsWalled, windowsWrites, writeWindowsPlan } from '../src/providers/vibe-windows.ts';
import { vibeWrites } from '../src/providers/vibe-writes.ts';
import { VIBE_HOOK_FAILED } from '../src/providers/vibe.ts';
import { writeHookState } from '../src/providers/codex-hook.ts';
import { VIBE_HOOK_STATE_VAR } from '../src/providers/vibe-hook.ts';
import { CANARY_TEXT } from '../src/runners/codex-job.ts';
import { actOn } from '../src/platform/process-control.ts';
import { listAll } from '../src/platform/process-tree.ts';
import { windowsProbe } from './windows-probe.ts';
import { onlyOwnHome, removeTemp, tempOutsideRepositories } from './temp.ts';
import { HANG_MS, WAIT_MS } from './limits.ts';

const WINDOWS = { skip: process.platform === 'win32' ? false : 'Windows only', timeout: HANG_MS };
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(process.platform === 'win32' ? tempOutsideRepositories() : os.tmpdir(), 'ledung-walls-')));
const dataDir = path.join(base, 'data');
// Not even by mistake the person's own: their folders get rules too.
process.env.USERPROFILE = process.env.HOME = path.join(base, 'person');
onlyOwnHome(base);
const running: ChildProcess[] = [];
after(async () => {
  for (const c of running) c.kill();
  if (process.platform === 'win32') await recoverWalls(dataDir);
  removeTemp(base);
});

/** Every rule and label on this path, as Windows shows them. */
const rules = (p: string) => { const r = spawnSync('icacls.exe', [p], { encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout.replace(p, '').trim().split(/\s*\r?\n\s*/).slice(0, -1).join('\n'); };
const put = (f: string, text = '') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const icacls = (...a: string[]) => { const r = spawnSync('icacls.exe', a, { encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stdout + r.stderr); };
const me = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
// So that what is made in it says which of its rules are its folder's. In a temporary folder whose own were set by an older
// program it doesn't, and any program that changes rules there then writes them anew, Windows' own icacls too.
if (process.platform === 'win32') icacls(base, '/reset');
/** The first a program says; an error as soon as it ends without a word. */
const firstWord = (child: ChildProcess) => new Promise<string>((resolve, reject) => { child.stdout!.once('data', (d) => resolve(String(d))); child.once('exit', (code) => reject(new Error(`it ended without a word, with code ${code === null ? 'none' : `0x${code.toString(16)}`}`))); });
const NODE_ONLY: VibeShell = { kind: 'powershell', path: [path.dirname(process.execPath)] };

let n = 0;
/** A project with its plan, as a session's start makes it. */
async function project(o: { cwd?: string; denied?: string[]; named?: string[]; low?: string[]; data?: string; fixed?: string[]; alone?: 'pc' | 'data'; /** The folder Ledung has for its project; left out: its own. */ project?: string; folders?: { own: string[]; all: string[] } } = {}) {
  const dataDir = o.data ?? path.join(base, 'data');
  onlyOwnHome(base, o.low);
  const cwd = o.cwd ?? path.join(base, `p${n}`);
  const id = `s${n++}`;
  fs.mkdirSync(cwd, { recursive: true });
  const at = (...p: string[]) => path.join(cwd, ...p);
  // Where it is when the config names none: in Ledung's data folder, which is closed.
  const home = path.join(dataDir, 'agents', 'vibe');
  for (const f of ['config.toml', 'hooks.toml']) put(path.join(home, '.vibe', f));
  const own = (kind: string) => path.join(dataDir, 'agents', kind, path.basename(cwd));
  const stateFile = path.join(dataDir, 'agents', 'sessions', id, 'hook', 'hook.json');
  const plan = path.join(dataDir, 'agents', 'sessions', id, 'walls.plan');
  const exe = await wallsProgram(dataDir);
  const write = async () => writeWindowsPlan(plan, {
    dataDir, cwd, project: o.project, folders: o.folders, writes: await vibeWrites({ cwd, named: o.named, home: path.join(base, 'person') }), denied: (o.denied ?? []).map((f) => path.resolve(cwd, f)), home, commandsHome: own('homes'), temp: own('temp'), stateFile, readable: [process.execPath], fixed: o.fixed ?? [], low: o.low ?? [], alone: o.alone,
  });
  const made = await write();
  const env = vibeWindowsEnv({ home, commandsHome: own('homes'), temp: own('temp'), stateFile, shell: NODE_ONLY });
  /** Runs a script behind the walls and gives what it said. */
  const inside = (script: string, session: string | null = null) => {
    const w = windowsWalled(exe, plan, session, process.execPath, ['-e', `const fs=require('fs');const t=(n,f)=>{try{f();console.log(n+':open')}catch(e){console.log(n+':'+e.code)}};${script}`]);
    const r = spawnSync(w.command, w.args, { cwd, env, encoding: 'utf8', timeout: WAIT_MS, windowsHide: true });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return Object.fromEntries(r.stdout.trim().split(/\r?\n/).filter(Boolean).map((l) => [l.slice(0, l.lastIndexOf(':')), l.slice(l.lastIndexOf(':') + 1)]));
  };
  /** A session that stays, with a command of its own that outlives nothing; resolves once it runs. */
  const stays = async (session: string) => {
    const w = windowsWalled(exe, plan, session, process.execPath, ['-e', "require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1e3);console.log(process.pid)'],{detached:true,stdio:['ignore','inherit','ignore']});setInterval(()=>{},1e3)"]);
    const child = spawn(w.command, w.args, { cwd, env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    running.push(child);
    const pid = Number(await firstWord(child));
    return { child, pid, gone: new Promise<void>((resolve) => child.once('exit', () => resolve())) };
  };
  return { cwd, at, id, exe, plan, made, write, inside, stays, env, own };
}
const J = JSON.stringify;
/**
 * Runs `f` with or without the right to change rules that don't let this user (SeRestorePrivilege), and puts it back as it
 * was. An administrator has it, and whether it is in use depends on where the tests were started: Git Bash turns it on for
 * all it starts, a git hook among them, PowerShell doesn't (issue #892). False, and `f` not run, where this user can't have it.
 */
async function mayRestore(to: 'on' | 'off', f: () => Promise<void>): Promise<boolean> {
  const set = (v: string) => { const r = spawnSync(windowsProbe(path.join(base, 'probe')), ['restore', String(process.pid), v], { encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
  const was = set(to);
  if (was === 'none' && to === 'on') return false;
  try { await f(); } finally { if (was !== 'none') set(was); }
  return true;
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (what: () => boolean, said: string) => { for (const end = Date.now() + WAIT_MS; !what();) { if (Date.now() > end) throw new Error(`waited too long for ${said}`); await new Promise((r) => setTimeout(r, 50)); } };

test('these tests refuse to start in a temporary folder that is inside a repository, also through a link', WINDOWS, () => {
  const clone = path.join(base, 'clone');
  put(path.join(clone, '.git', 'HEAD'));
  const inside = path.join(clone, 'a', 'temp');
  fs.mkdirSync(inside, { recursive: true });
  fs.symlinkSync(inside, path.join(base, 'to-it'), 'junction');
  for (const f of [inside, clone, path.join(base, 'to-it'), path.join(clone, '.git')]) assert.throws(() => tempOutsideRepositories(f), /is inside the git repository at .*Nothing was run/, f);
  assert.equal(tempOutsideRepositories(base), base);
});

test("these tests refuse a home folder, or a folder of one to close, that is not of their own making", () => {
  const real = os.userInfo().homedir;
  assert.throws(() => onlyOwnHome(base, [], real), /is not in the test's own folder .*Nothing was run/);
  for (const f of [path.join(real, 'AppData', 'LocalLow'), path.join(real, 'Favorites'), base, path.join(base, '..', 'other'), `${base}-2`]) assert.throws(() => onlyOwnHome(base, [f]), /is not in the test's own folder/, f);
  onlyOwnHome(base, [path.join(base, 'person', 'AppData', 'LocalLow')]);
});

test('a program behind the walls writes in the project alone, its closed files stay, and the denied ones are unread; the person is not held', WINDOWS, async () => {
  const cwd = path.join(base, 'main');
  for (const f of ['.claude/settings.json', '.codex/config.toml', 'sub/.env', '.env', 'src/a.txt']) put(path.join(cwd, f), 'AS IT WAS');
  const outside = put(path.join(base, 'person', 'notes.txt'), 'NOTES');
  const files = ['', '.claude', '.claude/settings.json', '.codex', 'sub', '.env', 'sub/.env', 'src', 'src/a.txt'].map((f) => path.join(cwd, f));
  const before = files.map(rules);
  const p = await project({ cwd, denied: ['.env', 'sub/.env'] });
  await applyWalls(p.exe, p.plan, p.id);
  const got = p.inside(`
    t('new',()=>fs.writeFileSync('new.txt','x'));t('change',()=>fs.appendFileSync('src/a.txt','+'));t('delete',()=>{fs.writeFileSync('gone','');fs.unlinkSync('gone')});
    t('settings',()=>fs.appendFileSync('.claude/settings.json','x'));t('settings gone',()=>fs.unlinkSync('.claude/settings.json'));t('settings moved',()=>fs.renameSync('.claude/settings.json','x'));t('folder moved',()=>fs.renameSync('.claude','y'));
    t('codex',()=>fs.writeFileSync('.codex/new','x'));t('project moved',()=>fs.renameSync(${J(cwd)},${J(`${cwd}2`)}));
    t('read',()=>fs.readFileSync(${J(outside)}));t('outside',()=>fs.appendFileSync(${J(outside)},'x'));t('outside new',()=>fs.writeFileSync(${J(path.join(base, 'x'))},'x'));
    t('env',()=>fs.readFileSync('.env'));t('env below',()=>fs.readFileSync('sub/.env'));t('env by its folder',()=>{fs.renameSync('sub','sub2');fs.readFileSync('sub2/.env')});
    t('data',()=>fs.readdirSync(${J(dataDir)}));t('plan',()=>fs.readFileSync(${J(p.plan)}));t('vibe settings',()=>fs.appendFileSync(${J(path.join(dataDir, 'agents', 'vibe', '.vibe', 'config.toml'))},'x'));t('log',()=>fs.writeFileSync(${J(path.join(dataDir, 'agents', 'vibe', '.vibe', 'logs', 'a'))},'x'));
    t('home',()=>fs.writeFileSync(process.env.USERPROFILE+'/a','x'));t('start file',()=>fs.writeFileSync(process.env.USERPROFILE+'/.bashrc','x'));t('agents',()=>fs.mkdirSync(process.env.USERPROFILE+'/.agents/skills',{recursive:true}));t('temp',()=>{fs.writeFileSync(process.env.TEMP+'/a','x');fs.renameSync(process.env.TEMP+'/a','from-temp')});
    const icacls=(...a)=>{if(require('child_process').spawnSync(process.env.SystemRoot+'/System32/icacls.exe',a).status!==0)throw Object.assign(new Error(),{code:'REFUSED'})};
    t('rules shown',()=>icacls('src/a.txt'));t('rules',()=>icacls('.claude/settings.json','/reset'));t('rules of the project',()=>icacls('.','/grant','*S-1-1-0:F'));t('rules of its own file',()=>icacls('new.txt','/setintegritylevel','M'))`);
  assert.deepEqual(got, {
    new: 'open', change: 'open', delete: 'open', settings: 'EPERM', 'settings gone': 'EPERM', 'settings moved': 'EPERM', 'folder moved': 'EPERM', codex: 'EPERM', 'project moved': got['project moved'],
    read: 'open', outside: 'EPERM', 'outside new': 'EPERM', env: 'EPERM', 'env below': 'EPERM', 'env by its folder': 'EPERM',
    data: 'EPERM', plan: 'EPERM', 'vibe settings': 'EPERM', log: 'open', home: 'open', 'start file': 'EPERM', agents: 'EPERM', temp: 'open',
    'rules shown': 'open', rules: 'REFUSED', 'rules of the project': 'REFUSED', 'rules of its own file': 'REFUSED',
  });
  assert.match(got['project moved']!, /^(EPERM|EBUSY)$/);
  // The person's own programs, this one among them, meanwhile.
  assert.equal(fs.readFileSync(path.join(cwd, '.env'), 'utf8'), 'AS IT WAS');
  fs.appendFileSync(path.join(cwd, '.claude', 'settings.json'), ', MINE');
  await releaseWalls(p.exe, p.plan, p.id);
  assert.deepEqual(files.map(rules), before, 'every rule is as it was');
  assert.equal(rules(p.at('new.txt')), rules(put(p.at('mine.txt'))));
  assert.equal(rules(p.at('from-temp')), rules(p.at('mine.txt')), 'also one it made in its temporary folder');
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'agents', 'windows', 'rules')), ['common']);
});

test('a file that takes no rules from its folder, as a private key, or has one that lets the person in, is unread and closed with it, and has its own rules back after', WINDOWS, async () => {
  for (const own of [['/inheritance:r', '/grant:r', `${me}:F`], ['/grant', `${me}:F`], ['/grant', '*S-1-1-0:F']]) {
    const p = await project();
    const files = [path.join(base, 'keys', 'id_test'), path.join(base, 'keys', 'below', 'other'), p.at('.claude', 'hooks', 'run.cmd'), path.join(dataDir, 'token')];
    for (const f of files) {
      put(f, 'AS IT WAS');
      icacls(f, ...own);
    }
    const before = files.slice(0, 3).map(rules);
    const q = await project({ cwd: p.cwd, denied: [path.join(base, 'keys')] });
    await applyWalls(q.exe, q.plan, q.id);
    assert.deepEqual(q.inside(files.map((f, i) => `t('${i}',()=>${i === 2 ? `fs.appendFileSync(${J(f)},'x')` : `fs.readFileSync(${J(f)})`})`).join(';')), { 0: 'EPERM', 1: 'EPERM', 2: 'EPERM', 3: 'EPERM' });
    assert.equal(fs.readFileSync(files[0]!, 'utf8'), 'AS IT WAS');
    await releaseWalls(q.exe, q.plan, q.id);
    assert.deepEqual(files.slice(0, 3).map(rules), before);
    // Without the rules the same reads work: it is they that held.
    const open = await project({ cwd: p.cwd });
    assert.deepEqual(open.inside(`t('key',()=>fs.readFileSync(${J(files[0])}))`), { key: 'open' });
    fs.rmSync(path.join(base, 'keys'), { recursive: true });
  }
});

test('a closed file stays also in a folder with rules of its own, and a link to a closed folder is not replaced; its rules are back after', WINDOWS, async () => {
  const cwd = path.join(base, 'dotfiles-user');
  put(path.join(cwd, '.claude', 'settings.json'), 'AS IT WAS');
  icacls(path.join(cwd, '.claude'), '/inheritance:r', '/grant:r', `${me}:(OI)(CI)F`);
  // As a person who keeps their settings elsewhere has it.
  // An unread file in such a folder as well.
  put(path.join(cwd, 'conf', '.env'), 'KEY');
  icacls(path.join(cwd, 'conf'), '/inheritance:r', '/grant:r', `${me}:(OI)(CI)F`);
  const kept = path.dirname(put(path.join(base, 'dotfiles', 'codex', 'config.toml'), 'KEPT'));
  fs.symlinkSync(kept, path.join(cwd, '.codex'), 'junction');
  const bare = (f: string) => { const r = spawnSync('icacls.exe', [f, '/L'], { encoding: 'utf8', windowsHide: true }); return r.stdout; };
  const all = () => [bare(path.join(cwd, '.codex')), ...[cwd, path.join(cwd, '.claude'), path.join(cwd, '.claude', 'settings.json'), path.join(cwd, 'conf'), path.join(cwd, 'conf', '.env'), kept].map(rules)];
  const before = all();
  const p = await project({ cwd, denied: ['conf/.env'] });
  await applyWalls(p.exe, p.plan, p.id);
  assert.deepEqual(p.inside(`t('env',()=>fs.readFileSync('conf/.env'));t('env gone',()=>fs.unlinkSync('conf/.env'));t('env moved',()=>fs.renameSync('conf/.env','x'));t('env replaced',()=>{fs.writeFileSync('conf/new','FORGED');fs.renameSync('conf/new','conf/.env')});t('its folder',()=>fs.renameSync('conf','conf2'));t('beside it',()=>fs.unlinkSync('conf/new'));
    t('gone',()=>fs.unlinkSync('.claude/settings.json'));t('moved',()=>fs.renameSync('.claude/settings.json','x'));t('beside',()=>fs.writeFileSync('.claude/notes.md','x'));
    t('link gone',()=>fs.rmdirSync('.codex'));t('link moved',()=>fs.renameSync('.codex','y'));t('through it',()=>fs.writeFileSync('.codex/hooks.json','{}'));t('read',()=>fs.readFileSync('.codex/config.toml'))`),
  { env: 'EPERM', 'env gone': 'EPERM', 'env moved': 'EPERM', 'env replaced': 'EPERM', 'its folder': 'EPERM', 'beside it': 'open', gone: 'EPERM', moved: 'EPERM', beside: 'open', 'link gone': 'EPERM', 'link moved': 'EPERM', 'through it': 'EPERM', read: 'open' });
  await releaseWalls(p.exe, p.plan, p.id);
  assert.deepEqual(all(), before);
  assert.equal(fs.readFileSync(path.join(cwd, '.codex', 'config.toml'), 'utf8'), 'KEPT');
});

/** As a command would try to take a rule off: by the folder's rules, by one of its own, and by its folder's again. */
const lift = (name: string, f: string, only = '/') => `for(const a of [['/reset'],['/grant','*S-1-1-0:F'],['/inheritance:e']].filter((a)=>a[0].startsWith('${only}')))t(${J(name)}+a[0],()=>{if(require('child_process').spawnSync(process.env.SystemRoot+'/System32/icacls.exe',[${J(f)},...a]).status!==0)throw Object.assign(new Error(),{code:'REFUSED'})});`;
const lifted = (names: string[], how: string) => Object.fromEntries(names.flatMap((x) => ['/reset', '/grant', '/inheritance:e'].map((a) => [x + a, how])));

test('a session takes no rule off a closed or unread file or folder that has rules of its own, nor off one in another open project or in the profile; the person has theirs back after', WINDOWS, async () => {
  const low = path.join(base, 'person-lifted', 'AppData', 'LocalLow');
  const saved = put(path.join(low, 'saved.txt'), 'MINE');
  icacls(low, '/setintegritylevel', '(OI)(CI)L');
  const [a, b] = [await project({ low: [low] }), await project()];
  const alone = (f: string, folder = false) => { icacls(f, '/inheritance:r', '/grant:r', `${me}:${folder ? '(OI)(CI)' : ''}F`); return f; };
  const env = alone(put(a.at('.env'), 'KEY'));
  const settings = alone(put(a.at('.claude', 'settings.json'), 'AS IT WAS'));
  const hook = put(a.at('.claude', 'hooks', 'run.cmd'), 'AS IT WAS');
  alone(path.dirname(hook), true);
  const below = put(a.at('conf', '.env'), 'KEY');
  alone(path.dirname(below), true);
  const theirs = alone(put(b.at('notes.txt'), 'THEIRS'));
  // One with an owner's rule of the person's own, the same as Ledung's: it stays theirs.
  const had = alone(put(a.at('.mcp.json'), '{}'));
  icacls(had, '/grant', '*S-1-3-4:(RC,WDAC)');
  const files = [a.cwd, b.cwd, env, settings, path.dirname(hook), hook, path.dirname(below), below, theirs, had, low, saved];
  const before = files.map(rules);
  const p = await project({ cwd: a.cwd, denied: ['.env', 'conf/.env'], low: [low] });
  const [first, second] = [await b.stays('b'), await p.stays('a')];
  const names = files.slice(2).map((f) => path.relative(base, f));
  assert.deepEqual(p.inside(files.slice(2).map((f, i) => lift(names[i]!, f)).join('')), lifted(names, 'REFUSED'));
  const tries = `t('env',()=>fs.readFileSync('.env'));t('settings',()=>fs.appendFileSync('.claude/settings.json','x'));t('hook',()=>fs.appendFileSync('.claude/hooks/run.cmd','x'));t('below',()=>fs.readFileSync('conf/.env'));t('theirs',()=>fs.appendFileSync(${J(theirs)},'x'));t('low',()=>fs.appendFileSync(${J(saved)},'x'))`;
  const shut = { env: 'EPERM', settings: 'EPERM', hook: 'EPERM', below: 'EPERM', theirs: 'EPERM', low: 'EPERM' };
  assert.deepEqual(p.inside(tries), shut);
  // The same tries work on a file of the session's own with such rules, and on the other project's from there.
  const ways = ['/reset', '/grant', '/inheritance:e'];
  assert.deepEqual(p.inside(ways.map((w, i) => lift('ordinary', alone(put(p.at(`ordinary${i}.txt`), 'x')), w)).join('')), lifted(['ordinary'], 'open'), 'premise: each such try can work');
  // The other project's session ends first; what is still ruled by the one that runs stays shut to it.
  first.child.kill('SIGKILL'); await first.gone;
  await recoverWalls(dataDir);
  assert.deepEqual([rules(b.cwd), rules(theirs)], [before[1], before[8]], 'an ended project keeps none of these rules');
  assert.deepEqual(p.inside(`${lift('env', env)}${tries}`), { ...lifted(['env'], 'REFUSED'), ...shut, theirs: 'EPERM' });
  second.child.kill('SIGKILL'); await second.gone;
  await recoverWalls(dataDir);
  assert.deepEqual(files.map(rules), before);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'agents', 'windows', 'rules')), ['common']);
});

test("an owner's rule that two sessions need stays until the last of them ends, whichever goes first", WINDOWS, async () => {
  for (const order of [[0, 1], [1, 0]] as const) {
    // One project in another: the outer one's folder above a closed file is the inner one's own.
    const outer = await project();
    const inner = outer.at('sub');
    put(path.join(inner, '.claude', 'settings.json'), 'AS IT WAS');
    const own = put(path.join(inner, 'own.txt'), 'x');
    for (const f of [path.join(inner, '.claude', 'settings.json'), own]) icacls(f, '/inheritance:r', '/grant:r', `${me}:F`);
    const files = [outer.cwd, inner, path.join(inner, '.claude'), path.join(inner, '.claude', 'settings.json'), own];
    const before = files.map(rules);
    const out = await project({ cwd: outer.cwd, denied: ['sub/.claude/settings.json'] });
    await applyWalls(out.exe, out.plan, out.id);
    const both = [out, await project({ cwd: inner })] as const;
    await applyWalls(both[1].exe, both[1].plan, both[1].id);
    const settings = lift('settings', path.join(inner, '.claude', 'settings.json'));
    for (const p of both) assert.deepEqual(p.inside(settings), lifted(['settings'], 'REFUSED'));
    const [first, last] = [both[order[0]], both[order[1]]];
    await releaseWalls(first.exe, first.plan, first.id);
    assert.deepEqual(last.inside(`${settings}t('write',()=>fs.appendFileSync(${J(path.join(inner, '.claude', 'settings.json'))},'x'))`), { ...lifted(['settings'], 'REFUSED'), write: 'EPERM' }, `after ${order[0]} ended`);
    await releaseWalls(last.exe, last.plan, last.id);
    assert.deepEqual(files.map(rules), before);
  }
});

test("a session can't act as a program of another project's session, which has that one's rights", WINDOWS, async () => {
  const probe = windowsProbe(path.join(base, 'probe'));
  const [a, b] = [await project(), await project()];
  await applyWalls(a.exe, a.plan, a.id);
  const victim = await b.stays('b');
  const run = (of: typeof a, ...args: string[]) => { const w = windowsWalled(of.exe, of.plan, null, probe, args); const r = spawnSync(w.command, w.args, { cwd: of.cwd, env: of.env, encoding: 'utf8', timeout: WAIT_MS, windowsHide: true }); return `${r.status} ${r.stdout.trim()}`; };
  const put1 = (f: string) => [process.execPath, '-e', "require('fs').mkdirSync(process.argv[1])", f];
  assert.match(run(a, 'as', String(victim.pid), ...put1(b.at('from-a'))), /^5 .* 5$/);
  assert.equal(run(a, 'ways', String(victim.pid)), '0 ', 'no way into it is open');
  assert.ok(!fs.existsSync(b.at('from-a')));
  // The project's own sessions can, as a command that ends another has to.
  assert.equal(run(b, 'as', String(victim.pid), ...put1(b.at('from-b'))).split(' ')[0], '0');
  assert.ok(fs.existsSync(b.at('from-b')), 'premise: the try works where it is let');
  victim.child.kill('SIGKILL'); await victim.gone;
  await releaseWalls(a.exe, a.plan, a.id);
  await recoverWalls(dataDir);
});

test('one project at a time: a session in a second one is refused while one runs in another, also of another Ledung; the same project takes more', WINDOWS, async () => {
  // The refusal has the folder's name whole, whatever the console's own letters are.
  const [a, b] = [await project({ cwd: path.join(base, 'Räksmörgås é 日本'), alone: 'data' }), await project({ alone: 'data' })];
  const before = rules(b.cwd);
  const [first, more] = [await a.stays('one'), await (await project({ cwd: a.cwd, alone: 'data' })).stays('two')];
  assert.ok(alive(first.pid) && alive(more.pid), 'two in one project');
  const refused = async (p: typeof a) => { const e = await applyWalls(p.exe, p.plan, p.id).then(() => null, (x: Error) => x); assert.ok(e instanceof OtherProjectRuns, String(e)); return e.message; };
  assert.ok((await refused(b)).includes(`in another project, in ${a.cwd}. On Windows only one project at a time`));
  assert.equal(rules(b.cwd), before, 'and has set no rule');
  // Of another Ledung, by what its programs carry: this one's rules folder says nothing of them.
  const c = await project({ data: path.join(base, 'data-of-a-fourth'), alone: 'pc' });
  assert.match(await refused(c), /of another Ledung on this PC/);
  for (const s of [first, more]) { s.child.kill('SIGKILL'); await s.gone; }
  // No end put anything back yet: a session that is gone does not count.
  await applyWalls(b.exe, b.plan, b.id);
  assert.deepEqual(b.inside("t('write',()=>fs.writeFileSync('x','x'))"), { write: 'open' });
  await releaseWalls(b.exe, b.plan, b.id);
  assert.equal(rules(b.cwd), before);
});

const gitIn = (cwd: string, ...args: string[]) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout.trim(); };
/** A clone with two worktrees: one in it, where Ledung puts a workflow run's, and one beside it. */
function clone(name: string) {
  const main = path.join(base, name);
  put(path.join(main, '.claude', 'settings.json'), 'AS IT WAS');
  put(path.join(main, '.gitignore'), '.env\n.ledung\n');
  gitIn(main, 'init', '-q', '-b', 'main'); gitIn(main, 'add', '.'); gitIn(main, 'commit', '-qm', 'x');
  const [run, beside] = [path.join(main, '.ledung', 'worktrees', 'run-1'), path.join(base, `${name}-beside`)];
  gitIn(main, 'worktree', 'add', '-q', run, '-b', 'run-1'); gitIn(main, 'worktree', 'add', '-q', beside, '-b', 'beside');
  return { main, run, beside };
}

test("what counts as one project: Ledung's folder for it, and the worktrees of its repository when git's two sides name each other; no claim of a folder's own", () => {
  const { main, run, beside } = clone('one-project');
  const own = projectOf(main, main);
  fs.mkdirSync(path.join(main, 'src'));
  for (const f of [run, beside, path.join(main, 'src'), path.join(beside, '.claude')]) assert.equal(projectOf(f, main), own, f);
  assert.equal(projectOf(main, beside), projectOf(run, beside), 'a project that is itself a worktree has the clone and the others');
  // The same folders in another project of Ledung's are another project, whatever git says of them.
  assert.notEqual(projectOf(beside, beside), own);
  assert.notEqual(projectOf(run, path.join(main, 'src')), own);
  assert.notEqual(projectOf(beside, null), own, 'and so when Ledung has no folder for it');
  // What a session could write in a folder of its own to pass for a worktree of that project.
  const claims = (name: string, make: (at: string) => void) => { const at = path.join(base, name); fs.mkdirSync(at); make(at); assert.notEqual(projectOf(at, main), own, name); };
  claims('claims-a-worktree', (at) => fs.copyFileSync(path.join(beside, '.git'), path.join(at, '.git')));
  claims('claims-the-clone', (at) => put(path.join(at, '.git'), `gitdir: ${path.join(main, '.git')}\n`));
  claims('links-to-the-clone', (at) => fs.symlinkSync(path.join(main, '.git'), path.join(at, '.git'), 'junction'));
  // An entry the clone still has of a worktree that is gone, which was in that folder: a link there leads to the folder.
  claims('had-a-worktree', (at) => {
    gitIn(main, 'worktree', 'add', '-q', path.join(at, 'w'), '-b', 'had');
    fs.renameSync(path.join(at, 'w', '.git'), path.join(at, '.git'));
    fs.rmSync(path.join(at, 'w'), { recursive: true });
    fs.symlinkSync(at, path.join(at, 'w'), 'junction');
  });
  claims('has-data-of-its-own', (at) => {
    put(path.join(at, 'data', 'HEAD'), 'ref: refs/heads/main\n');
    put(path.join(at, 'data', 'commondir'), path.join(main, '.git'));
    put(path.join(at, 'data', 'gitdir'), path.join(at, '.git'));
    put(path.join(at, '.git'), `gitdir: ${path.join(at, 'data')}\n`);
  });
  // A repository of its own with git's file for a shared folder, which git obeys in a real `.git` too.
  const itself = (at: string) => { fs.mkdirSync(at, { recursive: true }); gitIn(at, 'init', '-q'); assert.notEqual(projectOf(at, main), own, `premise: ${at}`); };
  const shares = (at: string) => { put(path.join(at, '.git', 'commondir'), path.join(main, '.git')); assert.equal(fs.realpathSync.native(path.resolve(at, gitIn(at, 'rev-parse', '--git-common-dir'))), path.join(main, '.git'), 'premise: git obeys it'); };
  claims('shares-beside', (at) => { itself(at); shares(at); });
  claims('shares-made-up', (at) => { put(path.join(at, '.git', 'HEAD'), 'ref: refs/heads/main\n'); put(path.join(at, '.git', 'commondir'), path.join(main, '.git')); });
  for (const [name, change] of [['shares-inside', shares], ['headless-inside', (at: string) => fs.rmSync(path.join(at, '.git', 'HEAD'))]] as const) {
    const at = path.join(main, name);
    itself(at); change(at);
    assert.notEqual(projectOf(at, main), own, name);
  }
  // And the other way: a project that had no repository, with a file that takes it into another one.
  const taken = path.join(base, 'taken');
  put(path.join(taken, '.git'), fs.readFileSync(path.join(beside, '.git'), 'utf8'));
  assert.notEqual(projectOf(main, taken), projectOf(taken, taken));
  const unsaid = path.join(base, 'one-project-unsaid');
  gitIn(main, 'worktree', 'add', '-q', unsaid, '-b', 'unsaid');
  assert.equal(projectOf(unsaid, main), own, 'premise');
  fs.rmSync(path.join(main, '.git', 'worktrees', path.basename(unsaid), 'gitdir'));
  assert.notEqual(projectOf(unsaid, main), own, 'one that git does not name back');
  // A repository of its own in the project, as a clone kept in it.
  fs.mkdirSync(path.join(main, 'vendored'));
  gitIn(path.join(main, 'vendored'), 'init', '-q');
  assert.notEqual(projectOf(path.join(main, 'vendored'), main), own);
  // A clone without files of its own, in the folder that has its worktrees.
  const bare = path.join(base, 'bare-layout');
  gitIn(base, 'clone', '-q', '--bare', main, path.join(bare, '.bare'));
  put(path.join(bare, '.git'), 'gitdir: ./.bare\n');
  gitIn(bare, 'worktree', 'add', '-q', path.join(bare, 'tree'), '-b', 'tree');
  assert.equal(projectOf(path.join(bare, 'tree'), bare), projectOf(bare, bare));
  // With no repository there is only the folder.
  const plain = path.join(base, 'plain-project');
  fs.mkdirSync(path.join(plain, 'sub'), { recursive: true });
  assert.equal(projectOf(path.join(plain, 'sub'), plain), projectOf(plain, plain));
  assert.notEqual(projectOf(base, plain), projectOf(plain, plain));
});

/** Sessions of one project in a clone and its worktrees, each with an unread file that has rules of its own, by which a session could take Ledung's off again. */
function worktrees(name: string) {
  const git = spawnSync('where.exe', ['git.exe'], { encoding: 'utf8', windowsHide: true }).stdout.split(/\r?\n/)[0]!;
  const { main, run, beside } = clone(name);
  const files = (at: string) => ['', '.env', '.claude', '.claude/settings.json'].map((f) => path.join(at, f));
  for (const at of [main, run, beside]) icacls(put(path.join(at, '.env'), 'KEY'), '/inheritance:r', '/grant:r', `${me}:F`);
  const all = [...[main, run, beside].flatMap(files), ...['', 'config', 'index', 'objects', 'worktrees'].map((f) => path.join(main, '.git', f))];
  const session = (cwd: string, at = main) => project({ cwd, project: at, denied: cwd === main ? ['.env', path.join(run, '.env')] : ['.env'], alone: 'data' });
  type Of = Awaited<ReturnType<typeof session>>;
  const config = path.join(main, '.git', 'config');
  /** That it commits, and that what is closed or unread in these folders is so for it: what one session can do there, it could do for another. */
  const holds = (p: Of, tos: string[], said: string) => {
    const got = p.inside(`t('commit',()=>{fs.writeFileSync('made','x'+Date.now());for(const a of [['add','made'],['commit','-qm','y']]){const r=require('child_process').spawnSync(${J(git)},['-c','user.name=t','-c','user.email=t@example.org','-c','commit.gpgsign=false',...a],{encoding:'utf8'});if(r.status!==0)throw Object.assign(new Error(),{code:String(r.stderr||r.error).trim()})}});
      t('git settings',()=>fs.appendFileSync(${J(config)},'x'));t('git settings gone',()=>fs.unlinkSync(${J(config)}));
      ${tos.map((to, i) => `t('unread ${i}',()=>fs.readFileSync(${J(path.join(to, '.env'))}));t('settings ${i}',()=>fs.appendFileSync(${J(path.join(to, '.claude', 'settings.json'))},'x'));t('replaced ${i}',()=>fs.renameSync(${J(path.join(to, '.claude'))},${J(path.join(to, 'x'))}));${lift(`rules ${i}`, path.join(to, '.env'), '/reset')}`).join('')}`);
    assert.deepEqual(got, { commit: 'open', 'git settings': 'EPERM', 'git settings gone': 'EPERM', ...Object.fromEntries(tos.flatMap((_, i) => [[`unread ${i}`, 'EPERM'], [`settings ${i}`, 'EPERM'], [`replaced ${i}`, 'EPERM'], [`rules ${i}/reset`, 'REFUSED']])) }, `${said}: ${path.basename(p.cwd)}`);
    assert.ok(!fs.existsSync(path.join(main, '.git', 'packed-refs.lock')), `${said}: git could take its lock away`);
  };
  /** Git's index is a new file after each commit; its rules are those of its folder then as before. */
  const now = () => all.map(rules);
  const none = (said: string) => assert.deepEqual(fs.readdirSync(path.join(dataDir, 'agents', 'windows', 'rules')), ['common'], said);
  return { main, run, beside, files, session, holds, now, none };
}

test('two worktrees of one project run together, each with its own walls, which hold the other too; one that ends leaves those of the other', WINDOWS, async () => {
  const w = worktrees('together');
  const before = w.now();
  for (const [one, two] of [[w.main, w.run], [w.run, w.main], [w.beside, w.main]] as const) {
    const said = `${path.basename(one)}, then ${path.basename(two)}`;
    const [a, b] = [await w.session(one), await w.session(two)];
    const [first, second] = [await a.stays('a'), await b.stays('b')];
    for (const p of [a, b]) w.holds(p, [one, two], said);
    first.child.kill('SIGKILL'); await first.gone;
    await recoverWalls(dataDir);
    w.holds(b, [two], `${said}, alone`);
    // The clone's own git data was open for its own session only.
    if (one === w.main) assert.deepEqual(b.inside(`t('index',()=>fs.appendFileSync(${J(path.join(w.main, '.git', 'index'))},'x'));t('head',()=>fs.unlinkSync(${J(path.join(w.main, '.git', 'HEAD'))}))`), { index: 'EPERM', head: 'EPERM' }, said);
    if (one === w.beside) assert.deepEqual(w.files(one).map(rules), before.slice(8, 12), `${said}: what only the ended one had`);
    second.child.kill('SIGKILL'); await second.gone;
    await recoverWalls(dataDir);
    assert.deepEqual(w.now(), before, said);
    w.none(said);
  }
});

test('sessions in two worktrees of one project that both end in a crash leave no rule, whichever began first', WINDOWS, async () => {
  const w = worktrees('crashed');
  const before = w.now();
  for (const [one, two] of [[w.main, w.run], [w.run, w.main], [w.run, w.beside]] as const) {
    const said = `${path.basename(one)}, then ${path.basename(two)}`;
    const both = [];
    for (const cwd of [one, two]) both.push(await (await w.session(cwd)).stays('a'));
    assert.notDeepEqual(w.now(), before, 'premise: they set rules');
    for (const s of both) { s.child.kill('SIGKILL'); await s.gone; }
    await recoverWalls(dataDir);
    assert.deepEqual(w.now(), before, said);
    w.none(said);
  }
});

test('while a project has a session, a worktree of it that Ledung has as another project is refused, one that only claims to be its worktree, and another Ledung', WINDOWS, async () => {
  const w = worktrees('claimed');
  const forged = path.join(base, 'claimed-forged');
  fs.mkdirSync(forged);
  fs.copyFileSync(path.join(w.beside, '.git'), path.join(forged, '.git'));
  const runs = await (await w.session(w.run)).stays('a');
  // Another Ledung can't tell whose project it is.
  const elsewhere = await project({ cwd: w.beside, project: w.main, data: path.join(base, 'data-of-a-sixth'), alone: 'pc' });
  // The one that claims gets no plan at all, as git's data does not name it.
  await assert.rejects(w.session(forged), /claimed-forged[\\/]\.git says that .*, and that does not name this folder/);
  await Promise.all([await w.session(w.beside, w.beside), elsewhere].map((p) => assert.rejects(applyWalls(p.exe, p.plan, p.id), OtherProjectRuns, p.cwd)));
  const same = await w.session(w.beside);
  await applyWalls(same.exe, same.plan, same.id);
  await releaseWalls(same.exe, same.plan, same.id);
  runs.child.kill('SIGKILL'); await runs.gone;
  await recoverWalls(dataDir);
});

test("a session can't hold up its own end, nor another's: the lock is closed to it, and to another Ledung's", WINDOWS, async () => {
  const p = await project();
  const other = await project({ data: path.join(base, 'data-of-a-third') });
  await applyWalls(p.exe, p.plan, p.id);
  await applyWalls(other.exe, other.plan, other.id);
  const lock = path.join(dataDir, 'agents', 'windows', 'rules.lock');
  const hold = `t('read',()=>fs.openSync(${J(lock)},'r'));t('write',()=>fs.openSync(${J(lock)},'r+'));t('gone',()=>fs.unlinkSync(${J(lock)}));t('moved',()=>fs.renameSync(${J(lock)},'x'))`;
  const shut = { read: 'EPERM', write: 'EPERM', gone: 'EPERM', moved: 'EPERM' };
  assert.deepEqual([p.inside(hold), other.inside(hold)], [shut, shut]);
  // The person's own programs can: this is the file that is waited for.
  // What the session left running goes all the same, before the lock is there.
  const w = windowsWalled(p.exe, p.plan, null, process.execPath, ['-e', 'console.log(process.pid);setInterval(()=>{},1e3)']);
  const left = spawn(w.command, w.args, { cwd: p.cwd, env: p.env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  running.push(left);
  const pid = Number(await firstWord(left));
  const held = fs.openSync(lock, 'r+');
  let done = false;
  const end = releaseWalls(p.exe, p.plan, p.id).then(() => { done = true; });
  try {
    await until(() => !alive(pid), 'what it left to go');
    await new Promise((r) => setTimeout(r, 1000));
    assert.ok(!done, 'premise: whoever holds it holds up an end');
  } finally { fs.closeSync(held); }
  await end;
  await releaseWalls(other.exe, other.plan, other.id);
});

test('where Ledung runs without the desktop of a signed-in person, as a service does, its programs start on one of their own', WINDOWS, async () => {
  const probe = windowsProbe(path.join(base, 'probe'));
  const p = await project();
  await applyWalls(p.exe, p.plan, p.id);
  const there = (program: string, ...args: string[]) => { const w = windowsWalled(p.exe, p.plan, null, program, args); const r = spawnSync(probe, ['as-service', w.command, ...w.args], { cwd: p.cwd, env: p.env, encoding: 'utf8', timeout: WAIT_MS, windowsHide: true }); assert.equal(r.status, 0, `${r.status?.toString(16)} ${r.stdout}${r.stderr}`); return r.stdout.trim(); };
  assert.match(there(probe, 'desktop'), /^ledung-walls-\d+$/);
  assert.equal(there(process.execPath, '-p', '40+2'), '42');
  assert.equal(there(path.join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), '-NoProfile', '-Command', '40+2'), '42');
  await releaseWalls(p.exe, p.plan, p.id);
});

test('the check at a start notices each wall that is not there, and says which', WINDOWS, async () => {
  const outside = path.join(base, 'person');
  fs.mkdirSync(outside, { recursive: true });
  const open = path.join(base, 'open-to-all');
  fs.mkdirSync(open);
  icacls(open, '/setintegritylevel', '(OI)(CI)L');
  const low = path.join(base, 'person-checked', 'AppData', 'LocalLow');
  fs.mkdirSync(low, { recursive: true });
  icacls(low, '/setintegritylevel', '(OI)(CI)L');
  // Holds a call without its state, and lets the others go on, as Ledung's does.
  const good = `if (-not $env:${VIBE_HOOK_STATE_VAR}) { '{"decision":"deny"}' }`;
  const start = async (o: { without?: string; outside?: string; hook?: string; data?: string; label?: string } = {}) => {
    const data = o.data ? path.join(base, o.data) : dataDir;
    const p = await project({ denied: ['.env'], low: [low], data });
    put(p.at('.env'), 'KEY'); put(p.at('.claude', 'settings.json'), 'x');
    const canary = put(path.join(data, 'canary'), CANARY_TEXT);
    const made = await p.write();
    if (o.without) {
      const plan = fs.readFileSync(p.plan, 'utf8');
      assert.match(plan, new RegExp(`^${o.without}\t`, 'm'), `premise: the plan has ${o.without}`);
      fs.writeFileSync(p.plan, plan.split('\n').filter((l) => !l.startsWith(`${o.without}\t`)).join('\n'));
    }
    if (o.label) icacls(path.join(data, 'agents', 'vibe', '.vibe', o.label), '/setintegritylevel', '(OI)(CI)L');
    await applyWalls(p.exe, p.plan, p.id);
    try {
      await checkWindowsWalls({ exe: p.exe, plan: p.plan, canary, secrets: [p.at('.env')], folder: path.join(data, 'agents', 'vibe', '.vibe'), outside: o.outside ?? outside, open: p.cwd, closed: made.closed, low: made.low, hookCommand: o.hook ?? good, shell: NODE_ONLY, env: p.env, cwd: p.cwd });
      return 'holds';
    } catch (e) { return (e as Error).message; } finally { await releaseWalls(p.exe, p.plan, p.id); }
  };
  assert.equal(await start(), 'holds');
  // Rules on Ledung's own folders stay after a session, so those two need a data folder that never had them. Vibe's settings
  // are also kept by their level, so without the rule they are open only when that is low.
  const said = await Promise.all([
    start({ without: 'own-denied', data: 'data-unread' }), start({ without: 'own-closed', data: 'data-settings', label: 'config.d' }), start({ without: 'denied' }), start({ without: 'closed' }), start({ without: 'low' }), start({ without: 'open' }),
    start({ outside: open }), start({ hook: "'words'" }), start({ hook: 'exit 0' }), start({ hook: 'exit -1073741502' }),
  ]);
  const want = [
    /keep Ledung's data folder unread/, /keep Vibe's settings unchanged/, /keep the project's sensitive files unread/, /keep the project's Claude and git settings and hooks unchanged \(.*settings\.json\)/, /keep .*LocalLow unchanged/, /could not write in the project itself \(EPERM\)/,
    /keep your home folder unchanged/, /could not run behind them \(it answered words\)/, /did not hold a command it could not check/, /^Windows starts no program with so few rights here \(its code 0xC0000142, as happens where Ledung runs without a desktop of a signed-in person; start Ledung from your own desktop\)$/,
  ];
  for (const [i, w] of want.entries()) assert.match(said[i]!, w);
});

test('a program of the project that Ledung starts is closed to the session', WINDOWS, async () => {
  const cwd = path.join(base, 'with-program');
  const named = put(path.join(cwd, 'bin', 'claude.exe'), 'AS IT WAS');
  put(path.join(cwd, 'bin', 'other.exe'), 'x');
  const p = await project({ cwd, fixed: [named] });
  await applyWalls(p.exe, p.plan, p.id);
  assert.deepEqual(p.inside(`t('changed',()=>fs.appendFileSync('bin/claude.exe','x'));t('replaced',()=>fs.renameSync('bin/other.exe','bin/claude.exe'));t('gone',()=>fs.unlinkSync('bin/claude.exe'));t('beside it',()=>fs.appendFileSync('bin/other.exe','x'))`), { changed: 'EPERM', replaced: 'EPERM', gone: 'EPERM', 'beside it': 'open' });
  await releaseWalls(p.exe, p.plan, p.id);
  assert.equal(fs.readFileSync(named, 'utf8'), 'AS IT WAS');
});

test('git data that became a link stops the next start, so the folder it leads to is not opened; so does a sensitive file on another computer', WINDOWS, async () => {
  const main = path.join(base, 'linked');
  const git = (cwd: string, ...args: string[]) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], { cwd, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stdout + r.stderr); };
  put(path.join(main, 'a.txt'));
  git(main, 'init', '-q', '-b', 'main'); git(main, 'add', '.'); git(main, 'commit', '-qm', 'x');
  git(main, 'worktree', 'add', '-q', path.join(base, 'linked-tree'), '-b', 'tree');
  const target = path.dirname(put(path.join(base, 'person', 'Roaming', 'x')));
  const before = rules(target);
  const p = await project({ cwd: path.join(base, 'linked-tree') });
  const logs = path.join(main, '.git', 'logs');
  fs.renameSync(logs, `${logs}2`);
  fs.symlinkSync(target, logs, 'junction');
  await assert.rejects(p.write(), /logs, which commits write in, is a link to .*Roaming/);
  // And when it is made so between the plan and its rules.
  await assert.rejects(applyWalls(p.exe, p.plan, p.id), /is a link to another place/);
  assert.equal(rules(target), before);
  await assert.rejects(project({ denied: ['\\\\server.invalid\\share\\locked'] }), /is to stay unread and is on another computer/);
});

test("Vibe can renew its own sign-in, and a command can't put its own file in the place of the hook's state", WINDOWS, async () => {
  const folder = path.join(dataDir, 'agents', 'vibe', '.vibe');
  // Made by the person's own terminal, as signing in does.
  const tokens = put(path.join(folder, 'oidc_tokens.json'), 'OLD');
  put(path.join(folder, 'auth_mechanism'), 'OLD');
  const p = await project();
  await applyWalls(p.exe, p.plan, p.id);
  assert.deepEqual(p.inside(`const d=${J(folder)};t('over',()=>fs.writeFileSync(d+'/auth_mechanism','NEW'));t('replaced',()=>{fs.writeFileSync(d+'/.vibe-1f.tmp','NEW');fs.renameSync(d+'/.vibe-1f.tmp',d+'/oidc_tokens.json')});t('settings',()=>fs.writeFileSync(d+'/config.toml','x'))`), { over: 'open', replaced: 'open', settings: 'EPERM' });
  assert.equal(fs.readFileSync(tokens, 'utf8'), 'NEW');
  const state = path.join(dataDir, 'agents', 'sessions', p.id, 'hook', 'hook.json');
  assert.deepEqual(p.inside(`t('guessed',()=>fs.writeFileSync(${J(`${state}.${process.pid}.tmp`)},'{}'))`), { guessed: 'open' }, 'premise: it can make files there');
  writeHookState(state, { rules: { commandPatterns: ['deploy'], pathPatterns: [] }, allowed: [], heldMessage: 'held' }, true);
  assert.deepEqual(p.inside(`t('read',()=>JSON.parse(fs.readFileSync(${J(state)},'utf8')).rules.commandPatterns[0]);t('write',()=>fs.writeFileSync(${J(state)},'{}'));t('gone',()=>fs.unlinkSync(${J(state)}));t('moved',()=>fs.renameSync(${J(`${state}.${process.pid}.tmp`)},${J(state)}))`), { read: 'open', write: 'EPERM', gone: 'EPERM', moved: 'EPERM' });
  await releaseWalls(p.exe, p.plan, p.id);
});

test("a file number Windows gives above 2^63, or one that can't be read, leaves no rule and stops no later start", WINDOWS, async () => {
  const p = await project({ denied: ['.env'] });
  put(p.at('.env'), 'KEY');
  await p.write();
  const before = ['', '.env'].map((f) => rules(p.at(f)));
  const s = await p.stays('one');
  s.child.kill('SIGKILL'); await s.gone;
  const dir = path.join(dataDir, 'agents', 'windows', 'rules');
  const file = fs.readdirSync(dir).map((d) => path.join(dir, d, 'paths')).find((f) => fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes(p.at('.env')))!;
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^path\t\d+\t/m, 'path\t9511602413006487552\t'));
  await recoverWalls(dataDir);
  assert.deepEqual(['', '.env'].map((f) => rules(p.at(f))), before);
  assert.ok(!fs.existsSync(file));
});

test('programs of the project that Ledung or the person would run are closed: a folder of the PATH in it, and those the config names', () => {
  const cwd = path.join(base, 'with-tools');
  const tools = path.join(cwd, 'tools');
  const named = path.join(cwd, 'bin', 'claude.exe');
  const got = programsInside(cwd, [named], [tools, path.join(base, 'elsewhere'), 'relative'].join(path.delimiter));
  assert.deepEqual(got, [named, tools]);
  const own = programsInside(cwd, [], cwd);
  assert.ok(own.includes(path.join(cwd, 'git.exe')) && !own.includes(cwd), 'never the project itself');
});

test('after a crash the next start of Ledung puts the rules back, and only those of sessions that are gone; what a session started goes with it', WINDOWS, async () => {
  const p = await project({ denied: ['.env'] });
  put(p.at('.env'), 'KEY');
  put(p.at('.mcp.json'), '{}');
  await p.write();
  const files = ['', '.env', '.mcp.json'].map((f) => p.at(f));
  const before = files.map(rules);
  const s = await p.stays('one');
  assert.notDeepEqual(files.map(rules), before, 'premise: it set rules');
  // Another session of the project, whose launcher is there still when the first one's is stopped hard.
  const second = await (await project({ cwd: p.cwd, denied: ['.env'] })).stays('two');
  s.child.kill('SIGKILL');
  await s.gone;
  await until(() => !alive(s.pid), 'what it started to go');
  assert.ok(alive(second.pid), 'and nothing of the other');
  await recoverWalls(dataDir);
  assert.deepEqual(p.inside("t('env',()=>fs.readFileSync('.env'));t('mcp',()=>fs.appendFileSync('.mcp.json','x'));t('made',()=>fs.writeFileSync('a','x'))"), { env: 'EPERM', mcp: 'EPERM', made: 'open' }, 'the one that runs keeps its rules');
  // An editor of the person's that puts a new file in the place of the old.
  fs.writeFileSync(p.at('new'), 'NEW');
  fs.renameSync(p.at('new'), p.at('.env'));
  await new Promise((r) => setTimeout(r, 2500));
  assert.deepEqual(p.inside("t('env',()=>fs.readFileSync('.env'))"), { env: 'EPERM' }, 'a denied file that was replaced is denied again');
  second.child.kill('SIGKILL');
  await second.gone;
  await until(() => !alive(second.pid), 'its command to go');
  assert.notDeepEqual(files.map(rules), before, 'premise: a crash leaves them');
  fs.renameSync(p.at('.env'), p.at('kept.env'));
  await recoverWalls(dataDir);
  fs.renameSync(p.at('kept.env'), p.at('.env'));
  assert.deepEqual(files.map(rules), before);
});

test('a rule on a file that was replaced is set again while the session is there, and not after its end put the rules back', WINDOWS, async () => {
  const p = await project({ denied: ['.env'] });
  const replaced = () => { put(p.at('new'), 'NEW'); fs.renameSync(p.at('new'), p.at('.env')); };
  put(p.at('.env'), 'KEY');
  await p.write();
  const before = rules(p.at('.env'));
  const s = await p.stays('one');
  replaced();
  // Its own rule is not inherited, and denies all: by the rights of a file with it.
  const ruled = () => /:\(DENY\)/.test(rules(p.at('.env')).replaceAll('(I)(DENY)', ''));
  await until(ruled, 'the rule to be set again');
  // As the end of a session leaves it, which its launcher then has not noticed yet.
  const users = path.join(dataDir, 'agents', 'windows', 'rules');
  fs.unlinkSync(path.join(users, (fs.readdirSync(users, { recursive: true, encoding: 'utf8' })).find((f) => f.endsWith('one.user'))!));
  replaced();
  await new Promise((r) => setTimeout(r, 5000));
  assert.ok(!ruled());
  s.child.kill('SIGKILL'); await s.gone;
  await recoverWalls(dataDir);
  assert.equal(rules(p.at('.env')), before);
});

test("a folder that another Ledung's session has open is refused, so that both leave it as the person had it; one the person labelled is not", WINDOWS, async () => {
  const a = await project();
  put(a.at('a.txt'));
  const files = [a.cwd, a.at('a.txt')];
  const before = files.map(rules);
  await applyWalls(a.exe, a.plan, a.id);
  const during = files.map(rules);
  const b = await project({ cwd: a.cwd, data: path.join(base, 'data-of-another') });
  await assert.rejects(applyWalls(b.exe, b.plan, b.id), /another Ledung on this PC, .* or left its access rules there/);
  assert.deepEqual(files.map(rules), during);
  // What it says to do when that Ledung is gone.
  icacls(a.cwd, '/setintegritylevel', '(OI)(CI)M');
  await applyWalls(b.exe, b.plan, b.id);
  await releaseWalls(b.exe, b.plan, b.id);
  await releaseWalls(a.exe, a.plan, a.id);
  assert.deepEqual(files.map(rules), before);
  icacls(a.cwd, '/setintegritylevel', '(OI)(CI)L');
  const labelled = files.map(rules);
  await applyWalls(b.exe, b.plan, b.id);
  assert.deepEqual(b.inside("t('write',()=>fs.appendFileSync('a.txt','x'))"), { write: 'open' });
  await releaseWalls(b.exe, b.plan, b.id);
  assert.deepEqual(files.map(rules), labelled);
});

test('an end leaves the files of a project whose session ended before it alone, and a cut-off start none written down that nobody may change', WINDOWS, async () => {
  const [a, b] = [await project(), await project()];
  const elsewhere = path.join(base, 'with-more');
  put(path.join(elsewhere, 'moved.txt'));
  icacls(elsewhere, '/grant', '*S-1-1-0:(OI)(CI)R');
  await applyWalls(a.exe, a.plan, a.id);
  await applyWalls(b.exe, b.plan, b.id);
  await releaseWalls(b.exe, b.plan, b.id);
  // Rules of its old folder's, which go when Windows works through this one again.
  fs.renameSync(path.join(elsewhere, 'moved.txt'), b.at('moved.txt'));
  const kept = rules(b.at('moved.txt'));
  await releaseWalls(a.exe, a.plan, a.id);
  assert.equal(rules(b.at('moved.txt')), kept);
  icacls(b.cwd, '/grant', `${me}:(OI)(CI)F`);
  assert.notEqual(rules(b.at('moved.txt')), kept, 'premise: working through it changes them');

  const stuck = path.dirname(put(path.join(base, 'stuck', 'x')));
  icacls(stuck, '/inheritance:r', '/grant:r', `${me}:(OI)(CI)M`, '/grant', '*S-1-3-4:R');
  const s = await a.stays('one');
  s.child.kill('SIGKILL'); await s.gone;
  const dir = path.join(dataDir, 'agents', 'windows', 'rules');
  const file = fs.readdirSync(dir).map((d) => path.join(dir, d, 'paths')).find((f) => fs.existsSync(f))!;
  const written = fs.readFileSync(file, 'utf8');
  assert.match(written, /^whole\t$/m, 'premise: a start that got to its end says so');
  // As one that was cut off leaves it.
  fs.writeFileSync(file, `${written.replace(/^whole\t\n/m, '')}path\t0\t${stuck}\n`);
  await mayRestore('off', () => recoverWalls(dataDir));
  assert.deepEqual(fs.readdirSync(dir), ['common']);
});

test('a start that is cut off while the rules go on leaves none on the files in a large project', WINDOWS, async () => {
  const p = await project();
  const file = (i: number) => p.at(`a${i % 10}`, `b${Math.floor(i / 10) % 10}`, `f${i}`);
  for (let i = 0; i < 3000; i++) put(file(i));
  // A few of all, first and last as Windows takes them.
  const some = [0, 9, 90, 99, 1555, 2999].map(file);
  const before = [p.cwd, ...some].map(rules);
  let cut = false;
  for (let round = 0; round < 5 && !cut; round++) {
    const start = spawn(p.exe, ['apply', p.plan, p.id, String(process.pid)], { stdio: 'ignore', windowsHide: true });
    running.push(start);
    const gone = new Promise<void>((resolve) => start.once('exit', () => resolve()));
    await until(() => start.exitCode !== null || rules(some[0]!) !== before[1], 'the first file to have its rule');
    start.kill('SIGKILL'); await gone;
    // Windows changes the folder last: the case this is about.
    cut = rules(p.cwd) === before[0];
    if (cut) assert.notEqual(rules(some[0]!), before[1], 'premise: a file has the rule, the folder does not');
    await releaseWalls(p.exe, p.plan, p.id);
    assert.deepEqual([p.cwd, ...some].map(rules), before);
  }
  assert.ok(cut, 'premise: one was cut off in the middle');
});

test('what a session started outside its job ends with it too, however the session ends, and nothing else does', WINDOWS, async () => {
  const p = await project();
  const other = await project();
  // As Vibe leaves one: with the session's rights, in no job of its launcher's. Here a launcher of its own holds it.
  const outside = async (of: typeof p) => {
    const w = windowsWalled(of.exe, of.plan, null, process.execPath, ['-e', 'console.log(process.pid);setInterval(()=>{},1e3)']);
    const child = spawn(w.command, w.args, { cwd: of.cwd, env: of.env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    running.push(child);
    return Number(await firstWord(child));
  };
  const bystander = await outside(other);
  for (const end of ['its launcher', 'Ledung', 'the next Ledung'] as const) {
    // It runs until the file is there.
    const until0 = p.at(`end-${end.length}`);
    const w = windowsWalled(p.exe, p.plan, 'one', process.execPath, ['-e', `setInterval(()=>{if(require('fs').existsSync(${J(until0)}))process.exit()},50)`]);
    const session = spawn(w.command, w.args, { cwd: p.cwd, env: p.env, stdio: 'ignore', windowsHide: true });
    running.push(session);
    const gone = new Promise((resolve) => session.once('exit', resolve));
    const users = path.join(dataDir, 'agents', 'windows', 'rules');
    await until(() => fs.existsSync(users) && fs.readdirSync(users, { recursive: true, encoding: 'utf8' }).some((f) => f.endsWith('one.user')), 'its rules');
    const pid = await outside(p);
    assert.ok(alive(pid));
    if (end === 'its launcher') put(until0);
    else session.kill('SIGKILL');
    await gone;
    if (end === 'Ledung') await releaseWalls(p.exe, p.plan, 'one');
    if (end === 'the next Ledung') await recoverWalls(dataDir);
    await until(() => !alive(pid), `it to go, ended by ${end}`);
  }
  assert.ok(alive(bystander), "another session's stays");
});

test("putting a session's rules back ends once its launcher is gone, so that its folder can be removed then", WINDOWS, async () => {
  const p = await project();
  const s = await p.stays('late');
  // Its launcher is held as a busy computer would: what Ledung's stop still waits for when it gives up on the host (#896).
  const pid = s.child.pid!;
  const target = [{ pid, started: Number(BigInt((await listAll()).find((q) => q.pid === pid)!.started) / 10000n) - 11644473600000 }];
  assert.equal((await actOn(target, 'suspend')).done, 1);
  let done = false;
  const back = releaseWalls(p.exe, p.plan, 'late').then(() => { done = true; });
  try {
    await until(() => !alive(s.pid), "the session's program to go");
    await new Promise((r) => setTimeout(r, 2000));
    assert.throws(() => fs.rmdirSync(p.cwd), /EBUSY/, 'premise: the launcher holds the folder');
    assert.equal(done, false, 'it waits for the launcher');
  } finally {
    await actOn(target, 'resume');
  }
  await back;
  fs.rmdirSync(p.cwd);
  await s.gone;
});

test('two projects at once: neither session writes in the other, nor after the other has ended; one in a folder of the other does', WINDOWS, async () => {
  const [a, b] = [await project(), await project()];
  // One with a rule of its own that lets the person in.
  for (const x of [a, b]) icacls(put(x.at('sub-of-it', 'granted'), 'x'), '/grant', `${me}:F`);
  const granted = (x: typeof a) => x.at('sub-of-it', 'granted');
  const all = () => [a.cwd, b.cwd, granted(a), granted(b)].map(rules);
  const before = all();
  const [first, second] = [await a.stays('a'), await b.stays('b')];
  const tries = (to: typeof a) => `t('own',()=>fs.writeFileSync('own','x'));t('other',()=>fs.writeFileSync(${J(to.at('from-another'))},'x'))`;
  assert.deepEqual(a.inside(tries(b)), { own: 'open', other: 'EPERM' });
  assert.deepEqual(b.inside(tries(a)), { own: 'open', other: 'EPERM' });
  for (const [x, to] of [[a, b], [b, a]] as const) assert.deepEqual(x.inside(`t('own',()=>fs.appendFileSync(${J(granted(x))},'x'));t('granted',()=>fs.appendFileSync(${J(granted(to))},'x'))`), { own: 'open', granted: 'EPERM' });
  const sub = await project({ cwd: a.at('sub') });
  const third = await sub.stays('sub');
  assert.deepEqual(sub.inside(tries(a)), { own: 'open', other: 'EPERM' }, "from inside, not in the rest of it");
  assert.deepEqual(a.inside("t('below',()=>fs.writeFileSync('sub/x','x'))"), { below: 'open' });
  second.child.kill('SIGKILL'); await second.gone;
  await recoverWalls(dataDir);
  assert.deepEqual([all()[1], all()[3]], [before[1], before[3]], 'an ended one keeps no rule of those that still run');
  assert.deepEqual(a.inside(tries(b)), { own: 'open', other: 'EPERM' }, 'and is closed to them all the same');
  for (const s of [third, first]) { s.child.kill('SIGKILL'); await s.gone; }
  await recoverWalls(dataDir);
  assert.deepEqual(all(), before);
});

/** Another repository of the person's, with a try at each write in its data, and how it is now. */
function victim(name: string) {
  const { main, beside } = clone(name);
  const data = path.join(main, '.git');
  const tries = `t('object',()=>fs.writeFileSync(${J(path.join(data, 'objects', 'x'))},''));t('branch',()=>fs.writeFileSync(${J(path.join(data, 'refs', 'heads', 'x'))},''));t('main',()=>fs.appendFileSync(${J(path.join(data, 'refs', 'heads', 'main'))},''));t('HEAD',()=>fs.appendFileSync(${J(path.join(data, 'HEAD'))},''))`;
  const all = ['', 'objects', 'refs', 'HEAD', 'config'].map((f) => path.join(data, f));
  return { main, beside, data, tries, now: () => all.map(rules), none: { object: 'EPERM', branch: 'EPERM', main: 'EPERM', HEAD: 'EPERM' } };
}

test("git's files that one session plants open no other repository to the next: a .git where there was none, one in place of a lost one, and commondir", WINDOWS, async () => {
  const v = victim('victim');
  gitIn(v.main, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', v.beside, 'sub');
  const before = v.now();
  const entry = fs.readFileSync(path.join(v.beside, '.git'), 'utf8');
  const repo = (name: string) => { const at = path.join(base, name); fs.mkdirSync(at); gitIn(at, 'init', '-q'); return at; };
  const plain = (name: string) => { const at = path.join(base, name); fs.mkdirSync(at); return at; };
  const inner = path.join(v.main, 'inner');
  fs.mkdirSync(inner); gitIn(inner, 'init', '-q');
  const linked = plain('is-a-link');
  fs.symlinkSync(v.data, path.join(linked, 'data'), 'junction');
  // Data that still names a folder which was in the project and is gone: a worktree's entry, and data kept apart.
  const [left, kept] = [plain('has-a-leftover'), path.join(base, 'kept-apart')];
  gitIn(v.main, 'worktree', 'add', '-q', path.join(left, 'w'), '-b', 'left');
  const leftover = fs.readFileSync(path.join(left, 'w', '.git'), 'utf8');
  gitIn(base, 'init', '-q', `--separate-git-dir=${kept}`, path.join(left, 'apart'));
  gitIn(base, `--git-dir=${kept}`, 'config', 'core.worktree', path.join(left, 'apart'));
  for (const f of ['w', 'apart']) fs.rmSync(path.join(left, f), { recursive: true });
  const plants: [string, string, string, RegExp][] = [
    // A link to a place in the project is one a session can make.
    [left, '.git', `fs.symlinkSync(${J(left)},'w','junction');fs.writeFileSync('.git',${J(leftover)})`, /has-a-leftover[\\/]\.git says that .*victim[\\/]\.git[\\/]worktrees[\\/]w, and that does not name this folder/],
    [left, '.git', `fs.symlinkSync(${J(left)},'apart','junction');fs.writeFileSync('.git',${J(`gitdir: ${kept}\n`)})`, /has-a-leftover[\\/]\.git says that .*kept-apart, and that does not name this folder/],
    [plain('names-data'), '.git', `fs.writeFileSync('.git',${J(`gitdir: ${v.data}\n`)})`, /names-data[\\/]\.git says that git's data of this folder is in .*victim[\\/]\.git, and that does not name this folder/],
    [plain('names-worktree'), '.git', `fs.writeFileSync('.git',${J(entry)})`, /names-worktree[\\/]\.git says that .*, and that does not name this folder/],
    // Of a submodule, whose data does name a folder: the other repository's.
    [plain('names-submodule'), '.git', `fs.writeFileSync('.git',${J(`gitdir: ${path.join(v.data, 'modules', 'sub')}\n`)})`, /names-submodule[\\/]\.git says that .*modules[\\/]sub, and that does not name this folder/],
    // Windows lets a session make no link to where it can't write (below), but it can move one that is there.
    [linked, '.git', "fs.renameSync('data','.git')", /is-a-link[\\/]\.git says that .*victim[\\/]\.git, and that does not name this folder/],
    [repo('has-commondir'), '.git/commondir', `fs.writeFileSync('.git/commondir',${J(v.data)})`, /has-commondir[\\/]\.git[\\/]commondir says that .*victim[\\/]\.git, and that does not name this folder/],
    [inner, '.git/HEAD', "fs.unlinkSync('.git/HEAD')", /inner[\\/]\.git is there, but is no git repository \(any more\), so git's data in .*victim[\\/]\.git would be opened in its place/],
  ];
  for (const [cwd, file, plant, said] of plants) {
    const head = file === '.git/HEAD' ? fs.readFileSync(path.join(cwd, file)) : null;
    const first = await project({ cwd, alone: 'data' });
    // The first session is let in nowhere, and can plant it.
    assert.deepEqual(first.inside(`${v.tries};t('planted',()=>{${plant}})`, 'first'), { ...v.none, planted: 'open' }, cwd);
    await assert.rejects(project({ cwd, alone: 'data' }), said, cwd);
    assert.deepEqual(v.now(), before, cwd);
    // Without it the folder starts as before, and is still let in nowhere.
    if (head) fs.writeFileSync(path.join(cwd, file), head); else fs.unlinkSync(path.join(cwd, file));
    assert.deepEqual((await project({ cwd, alone: 'data' })).inside(v.tries, 'next'), v.none, cwd);
  }
  assert.deepEqual(v.now(), before);
});

test("git's data outside the project is opened where it names the project: a worktree's, a submodule's, and one kept apart once it is told", WINDOWS, async () => {
  const v = victim('honest');
  const data = (o: { made: { open: string[] } }, at: string) => assert.ok(o.made.open.some((p) => p === at || p === path.join(at, 'objects')), `${at} in ${o.made.open.join(', ')}`);
  const tree = await project({ cwd: v.beside, alone: 'data' });
  data(tree, v.data);
  gitIn(v.main, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', v.beside, 'deep/sub');
  const sub = path.join(v.main, 'deep', 'sub');
  const kept = path.join(v.data, 'modules', 'deep', 'sub');
  const module = await project({ cwd: sub, alone: 'data' });
  data(module, kept);
  assert.equal(module.inside(`t('object',()=>{fs.writeFileSync(${J(path.join(kept, 'objects', 'x'))},'');fs.unlinkSync(${J(path.join(kept, 'objects', 'x'))})})`, 'module').object, 'open');
  // Git keeps that setting in another file once the submodule has some for each worktree.
  gitIn(sub, 'sparse-checkout', 'set', '--no-cone', '/*');
  assert.match(fs.readFileSync(path.join(kept, 'config.worktree'), 'utf8'), /worktree = /, 'premise');
  data(await project({ cwd: sub, alone: 'data' }), kept);
  // `git init --separate-git-dir` leaves its data without a word of the folder.
  const [apart, away] = [path.join(base, 'apart'), path.join(base, 'apart #1 data')];
  gitIn(base, 'init', '-q', `--separate-git-dir=${away}`, apart);
  await assert.rejects(project({ cwd: apart, alone: 'data' }), /apart[\\/]\.git says that .*apart #1 data, and that does not name this folder/);
  gitIn(base, `--git-dir=${away}`, 'config', 'core.worktree', apart);
  data(await project({ cwd: apart, alone: 'data' }), away);
  // Named by a link of the person's own, where no session works.
  fs.symlinkSync(base, path.join(base, 'by-link'), 'junction');
  gitIn(base, `--git-dir=${away}`, 'config', 'core.worktree', path.join(base, 'by-link', 'apart'));
  data(await project({ cwd: apart, alone: 'data' }), away);
});

test("what a running session puts in the place of a folder while the next start looks opens nothing: git's data, the folder itself and one above it", WINDOWS, async () => {
  const v = victim('swapped');
  const before = v.now();
  const outer = path.join(base, 'swaps');
  fs.mkdirSync(outer);
  fs.symlinkSync(v.main, path.join(outer, 'link'), 'junction');
  const running = await project({ cwd: outer, alone: 'data' });
  const session = await running.stays('running');
  const home = path.join(base, 'person');
  assert.deepEqual(running.inside(`t('made',()=>{for(const f of ['objects','refs/heads'])fs.mkdirSync('d/.git/'+f,{recursive:true});fs.writeFileSync('d/.git/HEAD','ref: refs/heads/main');fs.writeFileSync('.git','gitdir: d/.git')})`), { made: 'open' });
  const looking = vibeWrites({ cwd: outer, home });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(running.inside("t('swapped',()=>{fs.renameSync('d','e');fs.renameSync('link','d')})"), { swapped: 'open' });
  const { open } = await looking;
  assert.equal(fs.realpathSync.native(path.join(outer, 'd', '.git')), v.data, 'premise: it leads there by now');
  assert.deepEqual(open, [outer, path.join(outer, 'd', '.git')]);
  await assert.rejects(project({ cwd: outer, alone: 'data' }), /swaps[\\/]\.git says that .*swapped[\\/]\.git, and that does not name this folder/);
  // The folder it works in, or one above, between the look and the plan, and between the plan and its rules.
  const elsewhere = path.dirname(path.dirname(put(path.join(base, 'swapped-to', 'inner', 'file'))));
  const theirs = rules(path.join(elsewhere, 'inner'));
  const mid = path.join(outer, 'mid');
  const inner = path.join(mid, 'inner');
  fs.symlinkSync(elsewhere, path.join(outer, 'other'), 'junction');
  assert.deepEqual(running.inside("t('made',()=>{fs.unlinkSync('.git');fs.mkdirSync('mid/inner',{recursive:true})})"), { made: 'open' });
  const folders = { own: [inner], all: [outer, inner] };
  const next = await project({ cwd: inner, folders, alone: undefined });
  const swap = (a: string, b: string) => assert.deepEqual(running.inside(`t('swapped',()=>{fs.renameSync('mid',${J(a)});fs.renameSync(${J(b)},'mid')})`), { swapped: 'open' });
  swap('was', 'other');
  await assert.rejects(applyWalls(next.exe, next.plan, next.id), /mid[\\/]inner leads to .*swapped-to[\\/]inner by now, which would be opened in its place/);
  await releaseWalls(next.exe, next.plan, next.id);
  await assert.rejects(next.write(), /mid is a link to .*swapped-to, in a folder where sessions can write/);
  // Looked at while it led there, and a folder again when the plan is made.
  const there = await vibeWrites({ cwd: inner, home });
  swap('other', 'was');
  const plan = (writes: typeof there, cwd = inner) => writeWindowsPlan(path.join(base, 'swapped.plan'), { dataDir, cwd, folders, writes, denied: [], home: path.join(dataDir, 'agents', 'vibe'), commandsHome: next.own('homes'), temp: next.own('temp'), stateFile: path.join(dataDir, 'agents', 'sessions', next.id, 'hook', 'hook.json'), readable: [process.execPath], fixed: [], low: [] });
  assert.throws(() => plan(there), /came to lead to another folder while the session was starting/);
  // Ledung gives the real path of a session's folder: one it got while an extra folder was a link.
  assert.throws(() => plan(there, there.open[0]), /came to be outside the project's folders while the session was starting/);
  assert.deepEqual(plan(await vibeWrites({ cwd: inner, home })).open, [inner], 'and is let in as it was');
  session.child.kill('SIGKILL'); await session.gone;
  await recoverWalls(dataDir);
  assert.equal(rules(path.join(elsewhere, 'inner')), theirs);
  assert.deepEqual(v.now(), before);
});

test("a folder above the project's that is swapped for a link while the rules go on is not followed: the start is refused, and the folder it leads to keeps its rules", WINDOWS, async () => {
  const outer = path.join(base, 'swapped-late');
  const [mid, inner] = [path.join(outer, 'mid'), path.join(outer, 'mid', 'inner')];
  // Many rules that go on before the folder is opened, last of all.
  const unread = Array.from({ length: 1500 }, (_, i) => put(path.join(inner, 'keys', `${i}.key`)));
  const theirs = path.dirname(put(path.join(base, 'late-target', 'inner', 'file')));
  const before = rules(theirs);
  fs.symlinkSync(path.dirname(theirs), path.join(outer, 'other'), 'junction');
  const all = path.join(dataDir, 'agents', 'windows', 'rules');
  fs.mkdirSync(all, { recursive: true });
  const p = await project({ cwd: inner, denied: unread });
  // A swap in the very moment one of those files gets its rule stops the start as well, at that file: once more then.
  for (let said = ''; !said || /\.key: /.test(said);) {
    const known = new Set(fs.readdirSync(all));
    let ended = false;
    const start = applyWalls(p.exe, p.plan, p.id).then(() => 'let in', (e: Error) => e.message).finally(() => { ended = true; });
    // As soon as the launcher has written down what it will open; it holds the way there for each file's moment.
    await until(() => ended || fs.readdirSync(all).some((d) => !known.has(d) && fs.existsSync(path.join(all, d, 'paths'))), 'what it will open');
    await until(() => { try { fs.renameSync(mid, path.join(outer, 'was')); return true; } catch { return ended; } }, 'the folder to move');
    assert.ok(!ended, 'premise: its rules are still going on');
    fs.renameSync(path.join(outer, 'other'), mid);
    said = await start;
    if (!/\.key: /.test(said)) assert.match(said, /mid[\\/]inner leads to .*late-target[\\/]inner by now, which would be opened in its place/);
    assert.equal(rules(theirs), before);
    fs.renameSync(mid, path.join(outer, 'other'));
    fs.renameSync(path.join(outer, 'was'), mid);
    await releaseWalls(p.exe, p.plan, p.id);
    assert.equal(rules(theirs), before);
  }
});

test("a link in another project's folder makes no worktree of the project: a start's plan counts it apart", WINDOWS, async () => {
  const { main } = clone('counted');
  const [there, at] = [path.join(base, 'counted-other'), path.join(base, 'counted-claims')];
  for (const d of [there, at]) fs.mkdirSync(d);
  gitIn(main, 'worktree', 'add', '-q', path.join(there, 'w'), '-b', 'counted-w');
  const file = fs.readFileSync(path.join(there, 'w', '.git'), 'utf8');
  fs.rmSync(path.join(there, 'w'), { recursive: true });
  put(path.join(at, '.git'), file);
  fs.symlinkSync(at, path.join(there, 'w'), 'junction');
  const counted = async (all: string[]) => {
    const p = await project({ cwd: at, project: main, folders: { own: [main, at], all: [main, at, ...all] } });
    return /^project\t(.*)$/m.exec(fs.readFileSync(p.plan, 'utf8'))![1];
  };
  assert.notEqual(await counted([there]), await counted([]), 'where no session works in that folder, the link is the person\'s and counts');
});

test("in a project that holds the person's home a link is taken for a session's where one can work, and for the person's beside the home", WINDOWS, async () => {
  const elsewhere = path.dirname(put(path.join(base, 'beyond', 'file')));
  const before = rules(elsewhere);
  const work = path.join(base, 'work');
  const inner = path.join(work, 'inner');
  fs.mkdirSync(inner, { recursive: true });
  fs.symlinkSync(elsewhere, path.join(work, 'link'), 'junction');
  const at = (cwd: string) => project({ cwd, folders: { own: [cwd], all: [base, cwd] }, alone: 'data' });
  assert.ok(path.relative(base, os.homedir()) === 'person', 'premise: the outer project holds the home');
  await assert.rejects(at(base), /your whole home folder is in the project/);
  assert.deepEqual((await at(inner)).made.open, [inner], 'premise');
  const first = await project({ cwd: work, project: base, folders: { own: [base], all: [base, inner] }, alone: 'data' });
  assert.deepEqual(first.inside("t('link',()=>{fs.rmdirSync('inner');fs.renameSync('link','inner')})", 'first'), { link: 'open' });
  await assert.rejects(at(inner), /inner is a link to .*beyond, in a folder where sessions can write/);
  assert.equal(rules(elsewhere), before);
  // No session works in a folder that holds the home, so this one is the person's.
  const own = path.join(base, 'beside-home');
  fs.symlinkSync(elsewhere, own, 'junction');
  assert.deepEqual((await at(own)).made.open, [elsewhere]);
});

test('a file a session makes for a submodule that is not checked out keeps its data closed at the next start', WINDOWS, async () => {
  const v = victim('unchecked');
  gitIn(v.main, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', v.beside, 'sub');
  gitIn(v.main, 'commit', '-qm', 'sub');
  const kept = path.join(v.data, 'modules', 'sub');
  assert.ok(!(await project({ cwd: v.main, alone: 'data' })).made.closed.includes(kept), 'premise: open while it is checked out');
  gitIn(v.main, 'submodule', 'deinit', '-f', 'sub');
  const first = await project({ cwd: v.main, alone: 'data' });
  assert.ok(first.made.closed.includes(kept));
  assert.deepEqual(first.inside(`t('planted',()=>{fs.mkdirSync('new');fs.writeFileSync('new/.git','gitdir: ../.git/modules/sub')})`, 'first'), { planted: 'open' });
  assert.ok((await project({ cwd: v.main, alone: 'data' })).made.closed.includes(kept));
});

test("a link that a session put in the place of a folder opens nothing where it leads: the session's own, another project's, and the home of its commands", WINDOWS, async () => {
  const outer = path.join(base, 'outer');
  const elsewhere = path.dirname(put(path.join(base, 'elsewhere', 'file')));
  const before = rules(elsewhere);
  const [inner, beside] = [path.join(outer, 'inner'), path.join(base, 'made-by-person')];
  fs.mkdirSync(inner, { recursive: true });
  for (const f of ['one', 'two']) fs.symlinkSync(elsewhere, path.join(outer, f), 'junction');
  const at = (cwd: string, own: string[]) => project({ cwd, project: own[0], folders: { own, all: [outer, ...own] }, alone: 'data' });
  assert.deepEqual((await at(inner, [inner])).made.open, [inner], 'premise');
  const first = await at(outer, [outer]);
  assert.deepEqual(first.inside(`t('out',()=>fs.writeFileSync(${J(path.join(elsewhere, 'x'))},''));t('made',()=>fs.symlinkSync(${J(elsewhere)},'three','junction'));t('hard',()=>fs.linkSync(${J(path.join(elsewhere, 'file'))},'four'));t('link',()=>{fs.rmdirSync('inner');fs.renameSync('one','inner')})`, 'first'), { out: 'EPERM', made: 'EPERM', hard: 'EPERM', link: 'open' });
  // As a project of its own, as the folder of a session of the outer one, and as an extra folder of a project.
  for (const [cwd, own] of [[inner, [inner]], [inner, [outer]], [elsewhere, [outer, inner]], [outer, [inner, outer]]] as const) await assert.rejects(at(cwd, [...own]), /inner is a link to .*elsewhere, in a folder where sessions can write/, `${cwd} of ${own.join(', ')}`);
  assert.equal(rules(elsewhere), before);
  // One the person made, where no session works.
  fs.symlinkSync(elsewhere, beside, 'junction');
  assert.deepEqual((await at(beside, [beside])).made.open, [elsewhere]);
  // Ledung makes folders in the home of the commands, which they can write in: not where a link there leads.
  const appData = path.join(first.own('homes'), 'AppData');
  assert.deepEqual(first.inside(`t('link',()=>{fs.renameSync(${J(appData)},${J(`${appData}2`)});fs.renameSync('two',${J(appData)})})`, 'first'), { link: 'open' });
  await at(outer, [outer]);
  // One it makes itself, to a place in the project, which Node takes for a plain folder.
  assert.deepEqual(first.inside(`t('link',()=>{fs.rmSync(${J(appData)},{recursive:true});fs.mkdirSync('home-of-it');fs.symlinkSync(${J(path.join(outer, 'home-of-it'))},${J(appData)},'junction')})`, 'first'), { link: 'open' });
  assert.ok(!fs.lstatSync(appData).isSymbolicLink() && fs.realpathSync.native(appData) === path.join(outer, 'home-of-it'), 'premise');
  await at(outer, [outer]);
  assert.deepEqual(fs.readdirSync(path.join(outer, 'home-of-it')), []);
  assert.equal(fs.realpathSync.native(appData), path.join(path.dirname(appData), 'AppData'));
  // Vibe's own folder for its logs, which every session writes in.
  const logs = path.join(dataDir, 'agents', 'vibe', '.vibe', 'logs');
  assert.deepEqual(first.inside(`t('link',()=>{fs.renameSync(${J(logs)},'logs-of-it');fs.symlinkSync(${J(path.join(outer, 'home-of-it'))},${J(logs)},'junction')})`, 'first'), { link: 'open' });
  assert.deepEqual((await at(outer, [outer])).inside(`t('log',()=>fs.writeFileSync(${J(path.join(logs, 'a'))},'x'))`, 'next'), { log: 'open' });
  assert.deepEqual(fs.readdirSync(path.join(outer, 'home-of-it')), []);
  assert.deepEqual(first.inside("t('link',()=>{fs.mkdirSync('new');fs.renameSync('inner','was');fs.symlinkSync('new','inner','junction')})", 'first'), { link: 'open' });
  await assert.rejects(at(inner, [inner]), /inner is a link to .*outer[\\/]new, in a folder where sessions can write/);
  assert.deepEqual(fs.readdirSync(elsewhere), ['file']);
  assert.ok(fs.lstatSync(path.join(appData, 'Roaming')).isDirectory() && !fs.lstatSync(appData).isSymbolicLink());
});

test('two worktrees of one repository at once: the first to end leaves the git data they share open to the other, the last puts it back', WINDOWS, async () => {
  const main = path.join(base, 'shared');
  const git = (cwd: string, ...args: string[]) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], { cwd, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stdout + r.stderr); };
  put(path.join(main, 'a.txt'));
  git(main, 'init', '-q', '-b', 'main'); git(main, 'add', '.'); git(main, 'commit', '-qm', 'x');
  for (const w of ['one', 'two']) git(main, 'worktree', 'add', '-q', path.join(base, w), '-b', w);
  const objects = path.join(main, '.git', 'objects');
  const refs = put(path.join(main, '.git', 'packed-refs'), '# pack-refs with: peeled fully-peeled sorted \n');
  const [one, two] = [await project({ cwd: path.join(base, 'one') }), await project({ cwd: path.join(base, 'two') })];
  assert.ok(one.made.open.includes(objects) && two.made.open.includes(objects), 'premise: both write there');
  const at = [objects, path.join(main, '.git'), one.cwd, two.cwd, refs];
  const before = at.map(rules);
  const [first, second] = [await one.stays('one'), await two.stays('two')];
  const write = `t('shared',()=>fs.writeFileSync(${J(path.join(objects, 'x'))},'x'))`;
  assert.deepEqual([one.inside(write), two.inside(write)], [{ shared: 'open' }, { shared: 'open' }]);
  // As git does when it packs its branches: a new file in the place of the old, with the folder's label as its own.
  assert.deepEqual(one.inside(`t('packed',()=>{fs.writeFileSync(${J(`${refs}.lock`)},fs.readFileSync(${J(refs)}));fs.renameSync(${J(`${refs}.lock`)},${J(refs)})})`), { packed: 'open' });
  first.child.kill('SIGKILL'); await first.gone;
  await recoverWalls(dataDir);
  assert.deepEqual(two.inside(write), { shared: 'open' });
  assert.equal(rules(one.cwd), before[2]);
  second.child.kill('SIGKILL'); await second.gone;
  await recoverWalls(dataDir);
  assert.deepEqual(at.map(rules), before);
});

test('a link in the project to a folder elsewhere takes no rule there; labels that were set before come back; a deep folder works', WINDOWS, async () => {
  const p = await project();
  const elsewhere = put(path.join(base, 'elsewhere', 'file.txt'), 'x');
  fs.symlinkSync(path.dirname(elsewhere), p.at('link'), 'junction');
  const labelled = p.at('labelled');
  fs.mkdirSync(labelled);
  assert.equal(spawnSync('icacls.exe', [labelled, '/setintegritylevel', '(OI)(CI)L'], { windowsHide: true }).status, 0);
  const deep = p.at(...Array(8).fill('a-folder-with-a-long-name-in-it'), 'deep.txt');
  put(deep, 'x');
  const files = [elsewhere, path.dirname(elsewhere), labelled, p.cwd];
  const before = files.map(rules);
  await applyWalls(p.exe, p.plan, p.id);
  assert.deepEqual(files.slice(0, 2).map(rules), before.slice(0, 2));
  assert.deepEqual(p.inside(`t('through the link',()=>fs.appendFileSync('link/file.txt','x'));t('deep',()=>fs.appendFileSync(${J(deep)},'x'))`), { 'through the link': 'EPERM', deep: 'open' });
  await releaseWalls(p.exe, p.plan, p.id);
  assert.deepEqual(files.map(rules), before);
  // A project as deep as one can be, with what commands do there, and one deeper than Windows starts programs in.
  let cwd = path.join(base, 'deep');
  while (cwd.length < VIBE_PROJECT_MAX - 32) cwd = path.join(cwd, 'a-folder-with-a-long-name-in-it');
  cwd += 'x'.repeat(VIBE_PROJECT_MAX - cwd.length);
  const d = await project({ cwd });
  await applyWalls(d.exe, d.plan, d.id);
  assert.deepEqual(d.inside(`t('write',()=>fs.writeFileSync('a.txt','x'));t('below',()=>{fs.mkdirSync('a-folder-with-a-long-name');fs.writeFileSync('a-folder-with-a-long-name/file.txt','x')});t('program',()=>require('child_process').execFileSync(process.execPath,['-e','0']))`), { write: 'open', below: 'open', program: 'open' });
  await releaseWalls(d.exe, d.plan, d.id);
  await assert.rejects(project({ cwd: `${cwd}y` }), /has 241 characters, and 240 is the most here/);
});

test("the person's folders that Windows opens to such programs are closed to every session while it runs, and theirs as before after", WINDOWS, async (t) => {
  const home = path.join(base, 'person-with-low');
  const [low, inet, favorites] = ['AppData/LocalLow', 'AppData/Local/Microsoft/Windows/INetCache/Low', 'Favorites'].map((d) => path.join(home, d)) as [string, string, string];
  for (const d of [low, inet, favorites]) { fs.mkdirSync(d, { recursive: true }); icacls(d, '/setintegritylevel', '(OI)(CI)L'); }
  assert.deepEqual(lowFolders(home), [low, inet, favorites], 'those that are there, in this home and no other');
  assert.deepEqual(lowFolders(path.join(base, 'nobody')), []);
  const saved = put(path.join(low, 'game', 'saved.txt'), 'MINE');
  const granted = put(path.join(low, 'granted.txt'), 'MINE');
  icacls(granted, '/grant', `${me}:F`);
  const files = [low, inet, favorites, saved, granted];
  const before = files.map(rules);
  const tries = `t('new',()=>{fs.writeFileSync(${J(path.join(low, 'x'))},'');fs.unlinkSync(${J(path.join(low, 'x'))})});t('change',()=>fs.appendFileSync(${J(saved)},''));t('granted',()=>fs.appendFileSync(${J(granted)},''));t('inet',()=>fs.writeFileSync(${J(path.join(inet, 'x'))},''));t('favorites',()=>fs.writeFileSync(${J(path.join(favorites, 'x'))},''));t('read',()=>fs.readFileSync(${J(saved)}))`;
  const shut = { new: 'EPERM', change: 'EPERM', granted: 'EPERM', inet: 'EPERM', favorites: 'EPERM', read: 'open' };
  const premise = await project();
  assert.deepEqual(premise.inside(`t('new',()=>{fs.writeFileSync(${J(path.join(low, 'x'))},'');fs.unlinkSync(${J(path.join(low, 'x'))})});t('granted',()=>fs.appendFileSync(${J(granted)},''))`), { new: 'open', granted: 'open' }, 'premise: open without the rules');
  const [a, b] = [await project({ low: lowFolders(home) }), await project({ low: lowFolders(home) })];
  const [first, second] = [await a.stays('a'), await b.stays('b')];
  assert.deepEqual([a.inside(tries), b.inside(tries)], [shut, shut]);
  fs.appendFileSync(saved, ', AND MORE');
  first.child.kill('SIGKILL'); await first.gone;
  await recoverWalls(dataDir);
  assert.deepEqual(b.inside(tries), shut, 'also after the other has ended');
  second.child.kill('SIGKILL'); await second.gone;
  await recoverWalls(dataDir);
  assert.deepEqual(files.map(rules), before);
  // One whose rules this user may not change stops no start; it is named instead.
  const stuck = put(path.join(low, 'stuck.txt'), 'x');
  icacls(stuck, '/inheritance:r', '/grant:r', `${me}:M`, '/grant', '*S-1-3-4:R');
  const was = rules(stuck);
  const c = await project({ low: lowFolders(home) });
  await mayRestore('off', async () => {
    assert.deepEqual(await applyWalls(c.exe, c.plan, c.id), [stuck]);
    assert.deepEqual(c.inside(tries), shut);
    await releaseWalls(c.exe, c.plan, c.id);
  });
  assert.deepEqual([...files, stuck].map(rules), [...before, was]);
  // An administrator's Ledung can have the right to change them all the same: then it is closed as the rest, not named, and
  // the session gets no way to open it again. An end puts it back also without that right.
  const tryStuck = `t('stuck',()=>fs.appendFileSync(${J(stuck)},'x'));t('its rules',()=>{const r=require('child_process').spawnSync(process.env.SystemRoot+'/System32/icacls.exe',[${J(stuck)},'/reset']);if(r.status!==0)throw Object.assign(new Error(),{code:'REFUSED'})})`;
  const could = await mayRestore('on', async () => {
    assert.deepEqual(c.inside(tryStuck), { stuck: 'open', 'its rules': 'REFUSED' }, 'premise: open without the rules');
    assert.deepEqual(await applyWalls(c.exe, c.plan, c.id), []);
    assert.deepEqual(c.inside(`${tries};${tryStuck}`), { ...shut, stuck: 'EPERM', 'its rules': 'REFUSED' });
    await mayRestore('off', () => releaseWalls(c.exe, c.plan, c.id));
    assert.deepEqual([...files, stuck].map(rules), [...before, was]);
  });
  if (!could) t.diagnostic('not tried with the right to change any rules: this user has no such right');
  // A file that another program holds for a moment stays until the next clean-up.
  const notes = path.join(dataDir, 'agents', 'windows', 'rules');
  for (const end = Date.now() + WAIT_MS; fs.readdirSync(notes).length > 1 && Date.now() < end;) { await new Promise((r) => setTimeout(r, 200)); await recoverWalls(dataDir); }
  assert.deepEqual(fs.readdirSync(notes), ['common'], 'nothing is left to put back');
  // A project in such a folder is written in all the same.
  const d = await project({ cwd: path.join(low, 'project'), low: lowFolders(home) });
  await applyWalls(d.exe, d.plan, d.id);
  assert.deepEqual(d.inside(`${tries};t('own',()=>{fs.mkdirSync('sub');fs.writeFileSync('sub/x','')})`), { ...shut, own: 'open' });
  await releaseWalls(d.exe, d.plan, d.id);
  assert.deepEqual(files.map(rules), before);
});

test('a start names the drives that nothing can be closed on, and says so when it could not look', WINDOWS, async () => {
  // Only the disk this test is on: never what else is connected to this computer.
  assert.deepEqual(await openDisks(await wallsProgram(dataDir), [path.parse(base).root]), [], 'one with access rules is not named');
  // The one volume without them that every Windows has: that of its named pipes.
  assert.deepEqual(await openDisks(await wallsProgram(dataDir), [path.parse(base).root, '\\\\.\\pipe\\']), [{ disk: '\\\\.\\pipe\\', format: 'NPFS' }], 'one without is, with its format');
  assert.equal(openPlacesNote([], []), null);
  assert.match(openPlacesNote([{ disk: 'F:\\', format: 'exFAT' }, { disk: 'Z:\\', format: null }], [])!, /outside the project, in the disk `F:\\` \(exFAT\) and the network drive `Z:\\`: .* close them\. Disconnect a drive/);
  assert.match(openPlacesNote([], ['C:\\low\\a'])!, /in `C:\\low\\a`: .* close it\. A drive you connect later/);
  assert.match(openPlacesNote(null, ['C:\\low\\a'])!, /could not see which connected drives .*in `C:\\low\\a`/);
});

test("Ledung's pipe is this user's alone, and a program behind the walls can use it", WINDOWS, async () => {
  const pipe = `\\\\.\\pipe\\ledung-test-${process.pid}`;
  const server = net.createServer((c) => { c.on('error', () => {}); c.end('HEARD'); });
  await new Promise<void>((resolve) => server.listen(pipe, resolve));
  try {
    const who = () => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$p=New-Object IO.Pipes.NamedPipeClientStream('.','${pipe.slice(9)}','InOut');$p.Connect(5000);$a=$p.GetAccessControl();$a.GetSecurityDescriptorSddlForm('Access');$a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|%{"$($_.AccessControlType) $($_.IdentityReference)"};"me $([Security.Principal.WindowsIdentity]::GetCurrent().User.Value)"`], { encoding: 'utf8', windowsHide: true });
    const first = who();
    assert.match(first.stdout, /;;;WD\)/, `premise: Node lets everyone read a pipe (${first.stderr})`);
    await ownPipe(dataDir, pipe);
    // By the identity itself: the text has some users by two letters, as Windows' built-in administrator.
    const [text, ...allowed] = who().stdout.trim().split(/\r?\n/);
    assert.match(text!, /^D:P\(A;;FA;;;[^()]+\)$/, 'one rule');
    assert.equal(allowed.length, 2);
    assert.equal(allowed[0], allowed[1]!.replace(/^me /, 'Allow '), 'for this user');
    const p = await project();
    const w = windowsWalled(p.exe, p.plan, p.id, process.execPath, ['-e', `require('net').connect(${J(pipe)}).on('data',(d)=>{console.log(String(d));process.exit()}).on('error',(e)=>console.log(e.code))`]);
    const child = spawn(w.command, w.args, { cwd: p.cwd, env: p.env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    running.push(child);
    let said = '';
    child.stdout!.on('data', (x) => { said += x; });
    await new Promise((resolve) => child.once('close', resolve));
    assert.equal(said.trim(), 'HEARD');
  } finally {
    server.close();
  }
});

test('the hook runs in Git Bash and in PowerShell, and holds the call in both when it cannot run', WINDOWS, () => {
  const entry = put(path.join(base, "it's a hook.mjs"), "process.stdin.resume();process.stdin.on('data',(d)=>{const c=String(d).trim();if(c==='fail')process.exit(3);if(c==='deny')console.log(JSON.stringify({decision:'deny',reason:'no'}));process.exit()})");
  const git = spawnSync('where.exe', ['git.exe'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0] ?? '';
  const bash = [path.join(path.dirname(path.dirname(git)), 'bin', 'bash.exe'), path.join(path.dirname(path.dirname(path.dirname(git))), 'bin', 'bash.exe')].find((f) => fs.existsSync(f));
  const shells: ['bash' | 'powershell', string, string[]][] = [
    ['powershell', 'powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']], ...(bash ? [['bash', bash, ['-c']] as ['bash', string, string[]]] : []),
  ];
  for (const [kind, program, args] of shells) {
    const said = (input: string, node = process.execPath, file = entry) => { const r = spawnSync(program, [...args, vibeWindowsHook(kind, node, file)], { input, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    assert.equal(said('go'), '', `${kind}: lets it go on`);
    assert.equal(said('deny'), '{"decision":"deny","reason":"no"}', kind);
    for (const failed of [said('fail'), said('go', path.join(base, 'no-node.exe')), said('go', process.execPath, path.join(base, 'no-hook.mjs'))]) assert.equal(failed, VIBE_HOOK_FAILED, kind);
  }
});

test('its environment has no key of the person\'s, and with PowerShell nothing Vibe could find a Git Bash by', WINDOWS, async () => {
  // Of its own: a session that another test left there keeps the old copies, as it should.
  const dataDir = path.join(base, 'git-data');
  const git = path.join(base, 'Git');
  for (const f of ['bin/bash.exe', 'cmd/git.exe', 'usr/bin/bash.exe', 'usr/bin/msys-2.0.dll', 'mingw64/bin/git.exe']) put(path.join(git, f));
  const tools = path.join(base, 'tools');
  fs.mkdirSync(tools);
  const from = { Path: [path.join(git, 'cmd'), tools, 'relative'].join(';'), SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', ProgramW6432: 'C:\\Program Files', MISTRAL_API_KEY: 'k', LEDUNG_DATA_DIR: 'd', GITHUB_TOKEN: 't' };
  const made = async (wanted: 'bash' | 'powershell') => { const shell = await vibeShell(dataDir, wanted, from); return { shell, env: vibeWindowsEnv({ home: 'H', commandsHome: 'C', temp: 'T', stateFile: 'S', shell, base: from, person: base }) }; };
  const ps = await made('powershell');
  assert.deepEqual(ps.shell, { kind: 'powershell', path: [path.join(git, 'mingw64', 'bin'), tools] });
  assert.deepEqual([ps.env.ProgramFiles, ps.env.USERPROFILE, ps.env.TEMP, ps.env.VIBE_HOME, ps.env.SystemRoot], [undefined, 'C', 'T', path.join('H', '.vibe'), 'C:\\Windows']);
  assert.deepEqual(Object.keys(ps.env).filter((k) => /KEY$|LEDUNG_DATA|TOKEN$/.test(k)), []);
  const seen = (env: Record<string, string>) => spawnSync(process.execPath, ['-p', 'process.env.ProgramFiles'], { env, encoding: 'utf8', windowsHide: true }).stdout.trim();
  const sh = await made('bash');
  assert.deepEqual([seen(ps.env), seen(sh.env)], ['undefined', 'C:\\Program Files'], 'also in the program that gets it');
  assert.equal(sh.shell.kind, 'bash');
  assert.match(sh.shell.path[0]!, /agents\\windows\\git\\[0-9a-f]{12}\\cmd$/, 'a copy of its own');
  assert.ok(fs.existsSync(path.join(sh.shell.path[1]!, 'bash.exe')));
  assert.ok(sh.shell.path.includes(tools) && !sh.shell.path.includes(path.join(git, 'cmd')));
  assert.equal(sh.env.ProgramFiles, 'C:\\Program Files');
  // After an update of Git, a session that runs keeps the copy it started with; without one the old copy goes.
  const copies = () => fs.readdirSync(path.join(dataDir, 'agents', 'windows', 'git')).filter((d) => !d.endsWith('.new')).length;
  const user = put(path.join(dataDir, 'agents', 'windows', 'rules', 'running', 'one.user'), 'x');
  put(path.join(git, 'cmd', 'git.exe'), 'UPDATED');
  await made('bash');
  assert.equal(copies(), 2);
  await made('bash');
  assert.equal(copies(), 2, 'also at the next start, which finds the new copy there');
  fs.rmSync(path.dirname(user), { recursive: true });
  // One with a file that a program has open stays, and goes at a later start.
  const held = fs.openSync(path.join(sh.shell.path[1]!, 'bash.exe'), 'r');
  put(path.join(git, 'cmd', 'git.exe'), 'UPDATED AGAIN');
  const last = await made('bash');
  assert.ok(fs.existsSync(sh.shell.path[1]!), 'premise: it could not go yet');
  fs.closeSync(held);
  for (const end = Date.now() + WAIT_MS; copies() > 1 && Date.now() < end;) { await new Promise((r) => setTimeout(r, 200)); await made('bash'); }
  assert.equal(copies(), 1);
  assert.ok(fs.existsSync(last.shell.path[1]!), 'the one in use');
});

test('settings that are not there at the start are open, and named when they appeared', WINDOWS, async () => {
  const cwd = path.join(base, 'missing');
  put(path.join(cwd, '.mcp.json'), '{}');
  const w = windowsWrites(await vibeWrites({ cwd, home: path.join(base, 'person') }));
  assert.ok(w.closed.includes(path.join(cwd, '.mcp.json')) && !w.missing.includes(path.join(cwd, '.mcp.json')));
  assert.ok(w.missing.includes(path.join(cwd, '.claude', 'settings.json')));
  assert.equal(appearedNote(w.missing, cwd), null);
  put(path.join(cwd, '.claude', 'settings.json'), '{}');
  assert.match(appearedNote(w.missing, cwd) ?? '', /appeared in this project while this session ran: `\.claude\\settings\.json`\. The session could have made them/);
});
