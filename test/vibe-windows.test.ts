// What keeps a Mistral Vibe session in bounds on Windows (issue #848): Ledung's launcher, compiled here as Ledung does,
// with real access rules on this test's own folders. Whole sessions are in acp-session.test.ts.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { applyWalls, appearedNote, lowFolders, openDisks, openPlacesNote, ownPipe, programsInside, recoverWalls, releaseWalls, vibeShell, vibeWindowsEnv, vibeWindowsHook, VIBE_PROJECT_MAX, type VibeShell, wallsProgram, windowsWalled, windowsWrites, writeWindowsPlan } from '../src/providers/vibe-windows.ts';
import { vibeWrites } from '../src/providers/vibe-writes.ts';
import { VIBE_HOOK_FAILED } from '../src/providers/vibe.ts';
import { writeHookState } from '../src/providers/codex-hook.ts';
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
const NODE_ONLY: VibeShell = { kind: 'powershell', path: [path.dirname(process.execPath)] };

let n = 0;
/** A project with its plan, as a session's start makes it. */
async function project(o: { cwd?: string; denied?: string[]; named?: string[]; low?: string[]; data?: string } = {}) {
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
    dataDir, cwd, writes: await vibeWrites({ cwd, named: o.named, home: path.join(base, 'person') }), denied: (o.denied ?? []).map((f) => path.resolve(cwd, f)), home, commandsHome: own('homes'), temp: own('temp'), stateFile, readable: [process.execPath], fixed: [], low: o.low ?? [],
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
    const pid = Number(await new Promise<string>((resolve) => child.stdout!.once('data', (d) => resolve(String(d)))));
    return { child, pid, gone: new Promise<void>((resolve) => child.once('exit', () => resolve())) };
  };
  return { cwd, at, id, exe, plan, made, write, inside, stays, env, own };
}
const J = JSON.stringify;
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
  await recoverWalls(dataDir);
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
    return Number(await new Promise<string>((resolve) => child.stdout!.once('data', (d) => resolve(String(d)))));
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

test("the person's folders that Windows opens to such programs are closed to every session while it runs, and theirs as before after", WINDOWS, async () => {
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
  assert.deepEqual(await applyWalls(c.exe, c.plan, c.id), [stuck]);
  assert.deepEqual(c.inside(tries), shut);
  await releaseWalls(c.exe, c.plan, c.id);
  assert.deepEqual([...files, stuck].map(rules), [...before, was]);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'agents', 'windows', 'rules')), ['common'], 'nothing is left to put back');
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
    const who = () => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$p=New-Object IO.Pipes.NamedPipeClientStream('.','${pipe.slice(9)}','InOut');$p.Connect(5000);$p.GetAccessControl().GetSecurityDescriptorSddlForm('Access')`], { encoding: 'utf8', windowsHide: true });
    const first = who();
    assert.match(first.stdout, /;;;WD\)/, `premise: Node lets everyone read a pipe (${first.stderr})`);
    await ownPipe(dataDir, pipe);
    const then = who().stdout.trim();
    assert.match(then, /^D:P\(A;;FA;;;S-1-5-21-[\d-]+\)$/, 'one rule, for one user');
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
  const copies = () => fs.readdirSync(path.join(dataDir, 'agents', 'windows', 'git')).length;
  const user = put(path.join(dataDir, 'agents', 'windows', 'rules', 'running', 'one.user'), 'x');
  put(path.join(git, 'cmd', 'git.exe'), 'UPDATED');
  await made('bash');
  assert.equal(copies(), 2);
  fs.rmSync(path.dirname(user), { recursive: true });
  put(path.join(git, 'cmd', 'git.exe'), 'UPDATED AGAIN');
  await made('bash');
  assert.equal(copies(), 1);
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
