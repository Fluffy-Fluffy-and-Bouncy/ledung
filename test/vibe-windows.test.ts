// What keeps a Mistral Vibe session in bounds on Windows (issue #848): Ledung's launcher, compiled here as Ledung does,
// with real access rules on this test's own folders. Whole sessions are in acp-session.test.ts.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { applyWalls, appearedNote, ownPipe, recoverWalls, releaseWalls, vibeShell, vibeWindowsEnv, vibeWindowsHook, type VibeShell, wallsProgram, windowsWalled, windowsWrites, writeWindowsPlan } from '../src/providers/vibe-windows.ts';
import { vibeWrites } from '../src/providers/vibe-writes.ts';
import { VIBE_HOOK_FAILED } from '../src/providers/vibe.ts';
import { removeTemp, tempOutsideRepositories } from './temp.ts';
import { HANG_MS, WAIT_MS } from './limits.ts';

const WINDOWS = { skip: process.platform === 'win32' ? false : 'Windows only', timeout: HANG_MS };
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(process.platform === 'win32' ? tempOutsideRepositories() : os.tmpdir(), 'ledung-walls-')));
const dataDir = path.join(base, 'data');
const running: ChildProcess[] = [];
after(async () => {
  for (const c of running) c.kill();
  if (process.platform === 'win32') await recoverWalls(dataDir);
  removeTemp(base);
});

/** Every rule and label on this path, as Windows shows them. */
const rules = (p: string) => { const r = spawnSync('icacls.exe', [p], { encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout.replace(p, '').trim().split(/\s*\r?\n\s*/).slice(0, -1).join('\n'); };
const put = (f: string, text = '') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const NODE_ONLY: VibeShell = { kind: 'powershell', path: [path.dirname(process.execPath)] };

let n = 0;
/** A project with its plan, as a session's start makes it. */
async function project(o: { cwd?: string; denied?: string[]; named?: string[] } = {}) {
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
    dataDir, cwd, writes: await vibeWrites({ cwd, named: o.named, home: path.join(base, 'person') }), denied: (o.denied ?? []).map((f) => path.resolve(cwd, f)), home, commandsHome: own('homes'), temp: own('temp'), stateFile, readable: [process.execPath], fixed: [],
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
    t('home',()=>fs.writeFileSync(process.env.USERPROFILE+'/a','x'));t('start file',()=>fs.writeFileSync(process.env.USERPROFILE+'/.bashrc','x'));t('temp',()=>{fs.writeFileSync(process.env.TEMP+'/a','x');fs.renameSync(process.env.TEMP+'/a','from-temp')});
    const icacls=(...a)=>{if(require('child_process').spawnSync(process.env.SystemRoot+'/System32/icacls.exe',a).status!==0)throw Object.assign(new Error(),{code:'REFUSED'})};
    t('rules shown',()=>icacls('src/a.txt'));t('rules',()=>icacls('.claude/settings.json','/reset'));t('rules of the project',()=>icacls('.','/grant','*S-1-1-0:F'));t('rules of its own file',()=>icacls('new.txt','/setintegritylevel','M'))`);
  assert.deepEqual(got, {
    new: 'open', change: 'open', delete: 'open', settings: 'EPERM', 'settings gone': 'EPERM', 'settings moved': 'EPERM', 'folder moved': 'EPERM', codex: 'EPERM', 'project moved': got['project moved'],
    read: 'open', outside: 'EPERM', 'outside new': 'EPERM', env: 'EPERM', 'env below': 'EPERM', 'env by its folder': 'EPERM',
    data: 'EPERM', plan: 'EPERM', 'vibe settings': 'EPERM', log: 'open', home: 'open', 'start file': 'EPERM', temp: 'open',
    'rules shown': 'open', rules: 'REFUSED', 'rules of the project': 'REFUSED', 'rules of its own file': 'REFUSED',
  });
  assert.match(got['project moved']!, /^(EPERM|EBUSY)$/);
  // The person's own programs, this one among them, meanwhile.
  assert.equal(fs.readFileSync(path.join(cwd, '.env'), 'utf8'), 'AS IT WAS');
  fs.appendFileSync(path.join(cwd, '.claude', 'settings.json'), ', MINE');
  await releaseWalls(p.exe, p.plan, p.id);
  // Moved by the session, the denied file kept its rule on the way, and lost it at the end too; so did what the session made.
  fs.renameSync(path.join(cwd, 'sub2'), path.join(cwd, 'sub'));
  assert.deepEqual(files.map(rules), before, 'every rule is as it was');
  assert.equal(rules(p.at('new.txt')), rules(put(p.at('mine.txt'))));
  assert.equal(rules(p.at('from-temp')), rules(p.at('mine.txt')), 'also one it made in its temporary folder');
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'agents', 'windows', 'rules')), ['common']);
});

test('a file that takes no rules from its folder, as a private key, is unread and closed with it, and has its own rules back after', WINDOWS, async () => {
  const p = await project();
  const files = [path.join(base, 'keys', 'id_test'), path.join(base, 'keys', 'below', 'other'), p.at('.claude', 'hooks', 'run.cmd'), path.join(dataDir, 'token')];
  for (const f of files) {
    put(f, 'AS IT WAS');
    assert.equal(spawnSync('icacls.exe', [f, '/inheritance:r', '/grant:r', `${process.env.USERDOMAIN}\\${process.env.USERNAME}:F`], { windowsHide: true }).status, 0);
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
  const before = [a.cwd, b.cwd].map(rules);
  const [first, second] = [await a.stays('a'), await b.stays('b')];
  const tries = (to: typeof a) => `t('own',()=>fs.writeFileSync('own','x'));t('other',()=>fs.writeFileSync(${J(to.at('from-another'))},'x'))`;
  assert.deepEqual(a.inside(tries(b)), { own: 'open', other: 'EPERM' });
  assert.deepEqual(b.inside(tries(a)), { own: 'open', other: 'EPERM' });
  const sub = await project({ cwd: a.at('sub') });
  const third = await sub.stays('sub');
  assert.deepEqual(sub.inside(tries(a)), { own: 'open', other: 'EPERM' }, "from inside, not in the rest of it");
  assert.deepEqual(a.inside("t('below',()=>fs.writeFileSync('sub/x','x'))"), { below: 'open' });
  second.child.kill('SIGKILL'); await second.gone;
  await recoverWalls(dataDir);
  assert.equal(rules(b.cwd), before[1], 'an ended one keeps no rule of those that still run');
  assert.deepEqual(a.inside(tries(b)), { own: 'open', other: 'EPERM' }, 'and is closed to them all the same');
  for (const s of [third, first]) { s.child.kill('SIGKILL'); await s.gone; }
  await recoverWalls(dataDir);
  assert.deepEqual([a.cwd, b.cwd].map(rules), before);
});

test('two worktrees of one repository at once: the first to end leaves the git data they share open to the other, the last puts it back', WINDOWS, async () => {
  const main = path.join(base, 'shared');
  const git = (cwd: string, ...args: string[]) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], { cwd, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stdout + r.stderr); };
  put(path.join(main, 'a.txt'));
  git(main, 'init', '-q', '-b', 'main'); git(main, 'add', '.'); git(main, 'commit', '-qm', 'x');
  for (const w of ['one', 'two']) git(main, 'worktree', 'add', '-q', path.join(base, w), '-b', w);
  const objects = path.join(main, '.git', 'objects');
  const [one, two] = [await project({ cwd: path.join(base, 'one') }), await project({ cwd: path.join(base, 'two') })];
  assert.ok(one.made.open.includes(objects) && two.made.open.includes(objects), 'premise: both write there');
  const at = [objects, path.join(main, '.git'), one.cwd, two.cwd];
  const before = at.map(rules);
  const [first, second] = [await one.stays('one'), await two.stays('two')];
  const write = `t('shared',()=>fs.writeFileSync(${J(path.join(objects, 'x'))},'x'))`;
  assert.deepEqual([one.inside(write), two.inside(write)], [{ shared: 'open' }, { shared: 'open' }]);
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
  // The project itself that deep, and a session there.
  const d = await project({ cwd: path.dirname(deep) });
  await applyWalls(d.exe, d.plan, d.id);
  await releaseWalls(d.exe, d.plan, d.id);
  assert.ok(d.cwd.length > 260);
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
