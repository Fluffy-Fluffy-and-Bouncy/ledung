// Mistral Vibe's set-up (issue #844): its settings and hook as Ledung writes them, its environment, the hook's verdicts
// as Vibe would run it, the relay of Ledung's tools, and what the page and the Ledung Helper offer.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { z } from 'zod';
import { VIBE_HOOK_STATE_VAR, vibeHookVerdict } from '../src/providers/vibe-hook.ts';
import { heldFile, takeHeld, writeHookState } from '../src/providers/codex-hook.ts';
import { canaryFile, CANARY_TEXT } from '../src/runners/codex-job.ts';
import { standInRoot, writeStandInFolder } from '../src/gh/install.ts';
import { BY_NAME, homebrew, linkedPaths, programsByName, vibeFixed, vibeInstall } from '../src/providers/vibe-fixed.ts';
import { checkVibeWalls, findVibe, VIBE_HOOK_FAILED, VIBE_MARK, vibeConfig, vibeEnv, vibeHookCommand, vibeProfile, vibeSignIn, writeVibeHome } from '../src/providers/vibe.ts';
import { AcpToolServer } from '../src/providers/acp-tools.ts';
import { tool, type LedungToolSet } from '../src/providers/tools.ts';
import { acpToolsEntry, vibeHookEntry } from '../src/platform/paths.ts';
import { UsageRecorder } from '../src/usage/recorder.ts';
import { AGENTS } from '../src/shared/agents.ts';
import { blockAgentProblems } from '../src/shared/flow-check.ts';
import { basicsAgentProblem } from '../src/sessions/helper.ts';
import { agentsOn, otherAgents } from '../web/src/agentsOn.ts';
import { groupActions } from '../web/src/sidebarMenu.ts';
import { startedBy, startedIn } from './started-programs.ts';
import { removeTemp } from './temp.ts';
import { HANG_MS, WAIT_MS } from './limits.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-vibe-')));
after(() => removeTemp(base));
const POSIX = { skip: process.platform === 'win32' && "Vibe's sessions don't run on Windows" };

test('its settings ask before every tool, and switch off what starts work by itself or reaches past the project', () => {
  const text = vibeConfig();
  for (const line of [
    'default_approval_policy = "ask"', 'enable_auto_approve = false', 'enable_update_checks = false', 'enable_telemetry = false', 'enable_subagents = false',
    'enable_background_processes = false', 'enable_connectors = false', '[tools.read_file]\npermission = "ask"', '[tools.grep]\npermission = "ask"',
  ]) assert.ok(text.includes(line), line);
  assert.match(text, /^disabled_tools = \[.*"cron".*"ask_user_question".*\]$/m);
});

test("Ledung writes only its own settings files in Vibe's home: a person's own stops the start and stays as it was", () => {
  const home = path.join(base, 'home');
  writeVibeHome(home, 'the hook');
  const file = path.join(home, '.vibe', 'config.toml');
  assert.ok(fs.readFileSync(file, 'utf8').startsWith(VIBE_MARK));
  assert.match(fs.readFileSync(path.join(home, '.vibe', 'hooks.toml'), 'utf8'), /type = "pre_tool"\ncommand = "the hook"[\s\S]*strict = true/);
  fs.appendFileSync(file, 'enable_auto_approve = true\n');
  writeVibeHome(home, 'the hook');
  assert.equal(fs.readFileSync(file, 'utf8'), vibeConfig(), 'a change to its own file is undone');
  fs.writeFileSync(file, 'theme = "mine"\n');
  assert.throws(() => writeVibeHome(home, 'the hook'), /config\.toml is not Ledung's.*give Vibe another home folder/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'theme = "mine"\n');
  // Nor settings it would follow besides those two files; a list that trusts nothing, or an empty folder, is none.
  const other = path.join(base, 'home-with-settings');
  writeVibeHome(other, 'HOOK');
  fs.mkdirSync(path.join(other, '.vibe', 'config.d'));
  fs.writeFileSync(path.join(other, '.vibe', 'trusted_folders.toml'), 'trusted = []\nuntrusted = ["/x"]\n');
  writeVibeHome(other, 'HOOK');
  for (const [f, text] of [['config.d/a.toml', '[tools.bash]'], ['trusted_folders.toml', 'trusted = [\n  "/x",\n]\n'], ['.env', 'KEY=x'], ['../.agents/skills', 'x']] as const) {
    const at = path.join(other, '.vibe', f);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, text);
    assert.throws(() => writeVibeHome(other, 'HOOK'), /settings that are not Ledung's .*they could stop it asking/, f);
    fs.rmSync(at);
  }
});

test("its environment is only named variables: no key of the person's and nothing of Ledung's", () => {
  const env = vibeEnv('/h', '/project-home', '/state.json', { PATH: '/bin', LANG: 'C', MISTRAL_API_KEY: 'k', LEDUNG_DATA_DIR: '/d', GITHUB_TOKEN: 't', HOME: '/person' }, base);
  assert.deepEqual(env, {
    PATH: '/bin', LANG: 'C', HOME: '/project-home', SHELL: '/bin/bash', MISTRALAI_SANDBOX_COMMAND_SHELL: '/bin/bash', VIBE_HOME: path.join('/h', '.vibe'), VIBE_TOKEN_STORE: 'file', VIBE_TEST_DISABLE_KEYRING: '1',
    VIBE_DISABLE_EXTERNAL_MONITORING: '1', VIBE_TOOLS: '{"bash":{"allowlist":[]}}', [VIBE_HOOK_STATE_VAR]: '/state.json',
  });
});

test('the program is the one named, or the first on the PATH; the sign-in command names the same home', POSIX, () => {
  const file = path.join(base, 'vibe-acp');
  fs.writeFileSync(file, '');
  assert.equal(findVibe(undefined, { PATH: `/nowhere:${base}` }), file);
  assert.equal(findVibe(undefined, { PATH: '/nowhere' }), null);
  assert.equal(findVibe(undefined, { PATH: path.relative(process.cwd(), base) }), null, 'nor one a folder of the PATH has only from where Ledung runs');
  assert.equal(findVibe(path.join(base, 'gone'), { PATH: base }), null, 'a named one that is missing is never replaced by another');
  assert.equal(vibeSignIn(file, '/my home'), `HOME='/my home' VIBE_HOME='/my home/.vibe' VIBE_TOKEN_STORE=file VIBE_TEST_DISABLE_KEYRING=1 ${file} --setup`);
});

const RULES = { commandPatterns: [String.raw`\bdeploy\b`], pathPatterns: [] };
test('the hook holds a sensitive command under any name of a shell, and a call it cannot read', () => {
  const file = path.join(base, 'state.json');
  writeHookState(file, { rules: RULES, allowed: [], heldMessage: 'Held for the person.' });
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const tool_name of ['file_system.bash', 'bash', 'connector_x.exec', 'something_new']) {
    assert.match(vibeHookVerdict(state, { tool_name, tool_input: { command: 'sh deploy' } })?.held ?? '', /./, tool_name);
    assert.equal(vibeHookVerdict(state, { tool_name, tool_input: { command: 'ls' } }), null, tool_name);
  }
  assert.equal(vibeHookVerdict(state, { tool_name: 'file_system.read_file', tool_input: { file_path: 'a' } }), null, "a file's call asks by itself");
  for (const input of [null, {}, { tool_name: 5 }]) assert.ok(vibeHookVerdict(state, input as never), JSON.stringify(input));
  assert.ok(vibeHookVerdict(null, { tool_name: 'bash', tool_input: { command: 'ls' } }), 'no state to read: held');
});

test('run as Vibe runs it, the hook lets a plain command on and denies a sensitive one; one that fails denies everything', POSIX, () => {
  const file = path.join(base, 'state2.json');
  writeHookState(file, { rules: RULES, allowed: [], heldMessage: 'Held for the person.' });
  const run = (command: string, input: unknown) => spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', input: typeof input === 'string' ? input : JSON.stringify(input), env: { PATH: process.env.PATH, [VIBE_HOOK_STATE_VAR]: file } });
  const hook = vibeHookCommand(process.execPath, vibeHookEntry());
  const call = (command: string) => ({ tool_name: 'file_system.bash', tool_input: { command } });
  const plain = run(hook, call('ls'));
  assert.deepEqual([plain.status, plain.stdout], [0, '']);
  assert.equal(JSON.parse(run(hook, call('make deploy')).stdout).decision, 'deny');
  assert.equal(JSON.parse(run(hook, 'not json').stdout).decision, 'deny');
  // Vibe's HOME is its own: Ledung's data folder is the one the state names, and none is made in Vibe's.
  const elsewhere = path.join(base, 'vibe-home-of-its-own');
  fs.mkdirSync(elsewhere);
  writeHookState(file, { rules: RULES, allowed: [], heldMessage: 'Held for the person.', dataFolder: { dir: path.join(base, 'ledung-data'), home: base } });
  const there = (command: string) => spawnSync('/bin/sh', ['-c', hook], { encoding: 'utf8', input: JSON.stringify(call(command)), env: { PATH: process.env.PATH, HOME: elsewhere, [VIBE_HOOK_STATE_VAR]: file } }).stdout;
  assert.equal(JSON.parse(there(`cat ${path.join(base, 'ledung-data', 'auth-token')}`)).reason, 'Held for the person.');
  assert.equal(there('ls'), '');
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  const gone = run(vibeHookCommand(process.execPath, path.join(base, "it's gone.ts")), call('ls'));
  assert.deepEqual([gone.status, gone.stdout], [0, VIBE_HOOK_FAILED]);
});

test('the sandbox profile keeps the deny list unread, by pattern too, but for what the hook needs', { skip: process.platform !== 'darwin' && "macOS's sandbox" }, () => {
  const data = path.join(base, 'data');
  const folder = path.join(data, 'agents', 'vibe', '.vibe');
  fs.mkdirSync(path.join(folder, 'logs'), { recursive: true });
  for (const f of [path.join(data, 'secret'), path.join(data, 'state'), path.join(folder, 'config.toml'), path.join(folder, 'logs', 'other'), path.join(base, 'host-1'), path.join(base, 'free')]) fs.writeFileSync(f, 'X');
  const profile = path.join(base, 'walls.sb');
  fs.writeFileSync(profile, vibeProfile({ denied: [data, path.join(base, 'host-*')], readable: [path.join(data, 'state')], writable: [folder], folder }));
  const can = (script: string) => spawnSync('/usr/bin/sandbox-exec', ['-f', profile, '/bin/sh', '-c', script], { stdio: 'ignore' }).status === 0;
  const q = (...p: string[]) => `'${path.join(...p)}'`;
  assert.deepEqual([`cat ${q(base, 'free')}`, `cat ${q(data, 'state')}`, `cat ${q(folder, 'logs', 'other')}`, `echo y > ${q(folder, 'logs', 'other')}`,
    // Its sign-in, as Vibe renews it.
    `echo y > ${q(folder, '.vibe-0a1b.tmp')} && mv ${q(folder, '.vibe-0a1b.tmp')} ${q(folder, 'oidc_tokens.json')}`].map(can), Array(5).fill(true));
  // Nor what Vibe would run before each command from the temporary folder, which every program can write to.
  for (const f of ['mistralai-vibe-login-shell-x1', 'mistralai-vibe-session-x1']) assert.equal(can(`mkdir ${q(base, f)}`), false, f);
  // The commands' home: tools keep their caches there, but no shell start file, which every later command would run.
  const home = path.join(data, 'commands-home');
  fs.mkdirSync(home);
  const homes = path.join(base, 'homes.sb');
  fs.writeFileSync(homes, vibeProfile({ denied: [data], readable: [], writable: [folder, home], folder, commandsHome: home }));
  // zsh takes the compiled form too, with no other there (the self-check of #844).
  assert.deepEqual([
    `mkdir ${q(home, '.npm')}`, `echo y > ${q(home, '.zshenv')}`, `echo y > ${q(home, 'x')} && mv ${q(home, 'x')} ${q(home, '.bash_profile')}`, `echo y > ${q(home, 'x')} && mv ${q(home, 'x')} ${q(home, '.zshenv.zwc')}`,
  ].map((script) => spawnSync('/usr/bin/sandbox-exec', ['-f', homes, '/bin/sh', '-c', script], { stdio: 'ignore' }).status === 0), [true, false, false, false]);
  // All else in Vibe's folder can change what it asks (the self-check of #844: config.d did).
  for (const f of ['config.d', 'trusted_folders.toml', 'managed_config_cache.json', 'plugins', 'agents', 'skills', 'tools', 'prompts', 'hooks.d', '.env', 'new', 'config.toml.x', path.join('..', '.agents')]) {
    assert.equal(can(`mkdir ${q(folder, f)}`), false, f);
    assert.equal(can(`mv ${q(folder, 'logs', 'other')} ${q(folder, f)}`), false, f);
  }
  assert.deepEqual([
    `cat ${q(data, 'secret')}`, `cat ${q(base, 'host-1')}`, `echo y > ${q(data, 'state')}`, `echo y >> ${q(folder, 'config.toml')}`,
    `rm ${q(folder, 'config.toml')}`, `mv ${q(folder)} ${q(base, 'away')}`, `echo y > ${q(folder, 'AGENTS.md')}`, `ls ${q(data)}`,
  ].map(can), Array(8).fill(false));
});

test('a data folder inside the program folder stays unread, and a sensitive file inside what is allowed again too', { skip: process.platform !== 'darwin' && "macOS's sandbox" }, () => {
  const app = path.join(base, 'app');
  const data = path.join(app, 'data');
  const release = path.join(data, 'release');
  const folder = path.join(data, '.vibe');
  for (const d of [release, folder]) fs.mkdirSync(d, { recursive: true });
  for (const f of [path.join(app, 'main'), path.join(data, 'token'), path.join(release, 'hook'), path.join(release, '.env')]) fs.writeFileSync(f, 'X');
  const profile = path.join(base, 'nested.sb');
  fs.writeFileSync(profile, vibeProfile({ denied: [data, path.join(release, '.env')], readable: [app, release], writable: [folder], folder }));
  const reads = (f: string) => spawnSync('/usr/bin/sandbox-exec', ['-f', profile, '/bin/cat', f], { stdio: 'ignore' }).status === 0;
  assert.deepEqual([path.join(app, 'main'), path.join(release, 'hook')].map(reads), [true, true]);
  assert.deepEqual([path.join(data, 'token'), path.join(release, '.env')].map(reads), [false, false]);
});

test('a denied file gets no other name: not by moving, swapping or cloning a folder above it, by a link, or in other letters', { skip: process.platform !== 'darwin' && "macOS's sandbox" }, () => {
  const top = path.join(base, 'moves');
  const deep = path.join(top, 'shop', 'conf', 'live');
  const hosts = path.join(top, 'hosts', 'h-1');
  const folder = path.join(top, 'vibe', '.vibe');
  for (const d of [deep, hosts, folder, path.join(top, 'shop', 'plain')]) fs.mkdirSync(d, { recursive: true });
  for (const f of [path.join(deep, '.env'), path.join(hosts, 'key')]) fs.writeFileSync(f, 'TOPSECRET');
  const profile = path.join(base, 'moves.sb');
  fs.writeFileSync(profile, vibeProfile({ denied: [path.join(deep, '.env'), path.join(top, 'hosts', 'h-*', 'key')], readable: [], writable: [folder], folder }));
  const run = (script: string) => spawnSync('/usr/bin/sandbox-exec', ['-f', profile, '/bin/sh', '-c', script], { cwd: top, encoding: 'utf8' });
  // An ordinary folder still moves, so the refusals below are the rule's.
  assert.equal(run('mv shop/plain shop/other && touch shop/conf/live/new && mv shop/conf/live/new shop/new').status, 0);
  for (const script of [
    'mv shop/conf/live shop/conf/x; cat shop/conf/x/.env', 'mv shop/conf shop/x; cat shop/x/live/.env', 'mv shop y; cat y/conf/live/.env',
    `mv '${top}' '${top}-away'; cat '${top}-away/shop/conf/live/.env'`, 'mv hosts/h-1 hosts/x; cat hosts/x/key', 'mv hosts z; cat z/h-1/key',
    'ln shop/conf/live/.env shop/hard; cat shop/hard', 'ln -s conf/live/.env shop/soft; cat shop/soft', 'cp -c shop/conf/live/.env shop/copy; cat shop/copy',
    'cat SHOP/Conf/live/.ENV',
  ]) {
    const r = run(script);
    assert.ok(!r.stdout.includes('TOPSECRET') && r.stderr.includes('not permitted'), `${script}: ${r.stdout}${r.stderr}`);
  }
  // Two folders swapped in one step (RENAME_SWAP), from either side: macOS has no command for it.
  const swap = (a: string, b: string) => `osascript -l JavaScript -e 'ObjC.bindFunction("renamex_np", ["int", ["char *", "char *", "unsigned int"]]); $.renamex_np("${path.join(top, a)}", "${path.join(top, b)}", 2)'`;
  fs.mkdirSync(path.join(top, 'swapped'));
  assert.equal(run(swap('swapped', 'shop/other')).stdout.trim(), '0', 'premise: ordinary folders swap');
  for (const [a, b, file] of [['shop/conf/live', 'swapped', 'swapped/.env'], ['swapped', 'shop/conf', 'swapped/live/.env'], ['shop', 'swapped', 'swapped/conf/live/.env'], ['swapped', 'hosts/h-1', 'swapped/key'], ['hosts', 'swapped', 'swapped/h-1/key']] as const) {
    assert.equal(run(swap(a, b)).stdout.trim(), '-1', `${a} and ${b} did not swap`);
    assert.ok(!run(`cat ${file}`).stdout.includes('TOPSECRET'), file);
  }
  // A folder cloned whole by the system call itself: `cp -Rc` clones file by file.
  const clone = (a: string, b: string) => `osascript -l JavaScript -e 'ObjC.bindFunction("clonefile", ["int", ["char *", "char *", "unsigned int"]]); $.clonefile("${path.join(top, a)}", "${path.join(top, b)}", 0)'`;
  assert.equal(run(clone('shop/other', 'cloned')).stdout.trim(), '0', 'premise: an ordinary folder is cloned');
  for (const [i, a] of ['shop/conf/live', 'shop/conf', 'shop', 'hosts/h-1', 'hosts'].entries()) {
    assert.equal(run(clone(a, `clone-${i}`)).stdout.trim(), '-1', `${a} was not cloned`);
    assert.ok(!fs.existsSync(path.join(top, `clone-${i}`)), a);
  }
  assert.equal(fs.readFileSync(path.join(deep, '.env'), 'utf8'), 'TOPSECRET');
});

test('a command cannot open an app, which would run outside the sandbox', { skip: process.platform !== 'darwin' && "macOS's sandbox", timeout: HANG_MS }, async () => {
  const top = path.join(base, 'opens');
  const contents = path.join(top, 'Probe.app', 'Contents');
  const folder = path.join(top, 'vibe', '.vibe');
  for (const d of [path.join(contents, 'MacOS'), folder]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(top, '.env'), 'TOPSECRET');
  fs.writeFileSync(path.join(contents, 'Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>p</string><key>CFBundleIdentifier</key><string>org.example.ledung-test.p${process.pid}</string><key>CFBundlePackageType</key><string>APPL</string><key>LSBackgroundOnly</key><true/></dict></plist>`);
  fs.writeFileSync(path.join(contents, 'MacOS', 'p'), `#!/bin/sh\ncat '${top}/.env' > '${top}/opened'\n`, { mode: 0o755 });
  const profile = path.join(base, 'opens.sb');
  fs.writeFileSync(profile, vibeProfile({ denied: [path.join(top, '.env')], readable: [], writable: [folder], folder }));
  const r = spawnSync('/usr/bin/sandbox-exec', ['-f', profile, '/usr/bin/open', '-g', path.join(top, 'Probe.app')], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /LSOpen/, 'refused by the sandbox, not for a broken app');
  assert.ok(!fs.existsSync(path.join(top, 'opened')));
});

/** A Vibe in a virtual environment, as `uv tool install` leaves it: links on the PATH to it, and to its Python by version. */
function installed(name: string) {
  const top = path.join(base, name);
  const at = (...p: string[]) => path.join(top, ...p);
  for (const d of ['bin', 'early', 'tools/vibe/bin', 'python/3.12.9/bin', 'python/3.12.9/lib', 'node/bin', 'node/lib', 'beside', 'own', 'home', '.vibe']) fs.mkdirSync(at(d), { recursive: true });
  for (const f of ['tools/vibe/pyvenv.cfg', 'tools/vibe/bin/vibe-acp', 'python/3.12.9/bin/python3.12', 'python/3.12.9/lib/os.py', 'node/bin/node', 'node/lib/libuv.dylib', 'beside/file', 'own/claude']) fs.writeFileSync(at(f), 'AS IT WAS');
  fs.symlinkSync(at('python/3.12.9'), at('python/3.12'));
  fs.symlinkSync(at('python/3.12/bin/python3.12'), at('tools/vibe/bin/python'));
  fs.symlinkSync('../tools/vibe/bin/vibe-acp', at('bin/vibe-acp'));
  fs.symlinkSync('../node/bin/node', at('bin/node'));
  return { top, at, PATH: `${at('early')}:${at('bin')}:/usr/bin:/bin` };
}

test('what decides how Vibe runs is found through every link; a Vibe with no environment of its own has none', POSIX, () => {
  const { at, PATH } = installed('found');
  assert.deepEqual(linkedPaths(at('tools/vibe/bin/python')), [at('tools/vibe/bin/python'), at('python/3.12/bin/python3.12'), at('python/3.12.9/bin/python3.12')]);
  const install = vibeInstall(at('bin/vibe-acp'))!;
  for (const p of ['bin/vibe-acp', 'tools/vibe', 'python/3.12/bin/python3.12', 'python/3.12.9/lib']) assert.ok(install.includes(at(p)), p);
  assert.equal(vibeInstall(at('beside/file')), null);
  assert.equal(vibeFixed({ program: at('beside/file'), node: at('bin/node'), env: { PATH }, dataDir: at('data') }), null);
  const pkg = at('lib/node_modules/@openai/codex');
  fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'bin', 'codex.js'), '');
  fs.symlinkSync(path.join(pkg, 'bin', 'codex.js'), at('bin/codex'));
  assert.ok(programsByName(`relative:${PATH}`).includes(pkg), "a program of npm's with its package");
  fs.mkdirSync(at('brew/Cellar'), { recursive: true });
  assert.deepEqual(homebrew([at('brew'), at('beside')]), ['Cellar', 'opt', 'lib', 'etc', 'Frameworks'].map((d) => at('brew', d)), "Homebrew's own folders, where it is");
  const was = process.env.LEDUNG_GH_STAND_IN_DIR;
  process.env.LEDUNG_GH_STAND_IN_DIR = at('stand-ins');
  const all = vibeFixed({ program: at('bin/vibe-acp'), node: at('bin/node'), env: { PATH, SHELL: at('shells/fish') }, dataDir: at('data'), named: [at('own/claude'), 'installed'], home: at('home'), brew: [at('brew')] })!;
  assert.ok(all.includes(standInRoot(at('data'))), 'the stand-in for gh, wherever its folder is set to be');
  if (was === undefined) delete process.env.LEDUNG_GH_STAND_IN_DIR;
  else process.env.LEDUNG_GH_STAND_IN_DIR = was;
  for (const p of ['brew/Cellar', 'shells/fish', 'own/claude', 'home/.local/bin/claude', 'home/.claude/local']) assert.ok(all.includes(at(p)), p);
  assert.ok(all.every((p) => path.isAbsolute(p)));
  assert.ok(programsByName(`relative:${PATH}`).every((p) => path.isAbsolute(p)));
  assert.equal(vibeEnv('/h', '/c', null, { PATH: `relative::/bin` }, base).PATH, '/bin', 'nor does Vibe look in the project for a program');
});

test("no command can change Vibe, its Python or Ledung's Node, nor put a shell or a program Ledung starts before the real one", { skip: process.platform !== 'darwin' && "macOS's sandbox" }, () => {
  const { top, at, PATH } = installed('fixed');
  // Two folders of it are not there yet, one of them inside another that isn't, and one program is not on it.
  const env = { PATH: `${at('gone/deep/bin')}:${at('gone2')}:${PATH}` };
  const profile = at('walls.sb');
  const run = (script: string) => spawnSync('/usr/bin/sandbox-exec', ['-f', profile, '/bin/sh', '-c', script], { cwd: top, stdio: 'ignore' }).status === 0;
  const walls = { denied: [], readable: [], writable: [], folder: at('.vibe') };
  fs.writeFileSync(profile, vibeProfile({ ...walls, fixed: vibeFixed({ program: at('bin/vibe-acp'), node: at('bin/node'), env, dataDir: at('data'), named: [at('own/claude')], home: at('home') })! }));
  const tried = [
    'echo x > tools/vibe/bin/vibe-acp', 'echo x > tools/vibe/bin/added.pth', 'echo x > python/3.12.9/bin/python3.12', 'echo x > python/3.12.9/lib/os.py', 'echo x > node/bin/node', 'echo x > node/lib/libuv.dylib',
    'ln -sfh ../beside/file bin/vibe-acp', 'rm bin/node', 'ln -sfh 3.11 python/3.12', 'ln -s 3.11 new && mv -fh new python/3.12', 'ln node/bin/node beside/second-name',
    'mv bin moved', 'mv tools moved', 'mv python moved', 'mv early moved',
    'echo x > early/zsh', 'echo x > early/ZSH', 'ln -s ../beside/file early/bash', 'mv beside/file early/sh', 'echo x > early/node', 'echo x > early/git', 'echo x > bin/gh', 'echo x > early/vibe-acp',
    'echo x > early/vm_stat', 'echo x > early/osascript',
    'mkdir -p gone/deep/bin', 'mkdir -p made/deep/bin && echo x > made/deep/bin/git && mv made gone', 'mkdir made2 && echo x > made2/zsh && ln -s made2 gone2', 'cp -cR beside gone2', 'mkdir GONE2',
    'echo x > own/claude', 'mv own else', 'mkdir -p home/.local/bin && echo x > home/.local/bin/claude', 'mkdir -p home/.claude/local && echo x > home/.claude/local/claude',
  ];
  for (const script of tried) assert.equal(run(script), false, script);
  assert.equal(fs.readFileSync(at('node/bin/node'), 'utf8'), 'AS IT WAS');
  for (const script of ['echo x > beside/file', 'echo x > early/of-its-own', 'echo x > python/beside-the-link', 'mkdir -p early beside/new/folder', 'mkdir of-its-own', 'mv early/of-its-own bin/other', 'cat node/bin/node']) assert.equal(run(script), true, script);
  // The same commands without the rule, so none of them failed for a reason of its own.
  for (const [i, script] of tried.entries()) {
    const free = installed(`free${i}`);
    fs.writeFileSync(profile, vibeProfile({ ...walls, folder: free.at('.vibe') }));
    assert.equal(spawnSync('/usr/bin/sandbox-exec', ['-f', profile, '/bin/sh', '-c', script], { cwd: free.top, stdio: 'ignore' }).status, 0, `${script}, not protected`);
  }
});

test("no command can change what Ledung keeps in the temporary folder for a Claude session, such as its stand-in for gh", { skip: process.platform !== 'darwin' && "macOS's sandbox" }, () => {
  const { at, PATH } = installed('temp');
  const root = standInRoot(at('data'));
  const judge = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-judge-'));
  const free = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-vibe-free-'));
  try {
    const gh = path.join(writeStandInFolder({ root, sessionId: 'claude-1', real: '/usr/bin/true', session: { run: null } as never }), 'gh');
    const was = fs.readFileSync(gh, 'utf8');
    const profile = at('walls.sb');
    const run = (script: string) => spawnSync('/usr/bin/sandbox-exec', ['-f', profile, '/bin/sh', '-c', script], { stdio: 'ignore' }).status === 0;
    const tried = [`echo x > '${path.join(judge, 'schema.json')}'`, `mv '${path.dirname(gh)}' '${root}/moved'`, `mv '${root}/moved' '${path.dirname(gh)}'`, `echo x > '${gh}'`];
    const walls = (fixed: string[]) => fs.writeFileSync(profile, vibeProfile({ denied: [], readable: [], writable: [], folder: at('.vibe'), fixed }));
    walls(vibeFixed({ program: at('bin/vibe-acp'), node: at('bin/node'), env: { PATH }, dataDir: at('data') })!);
    assert.deepEqual(tried.map(run), [false, false, false, false]);
    assert.equal(fs.readFileSync(gh, 'utf8'), was);
    assert.ok(run(`echo x > '${path.join(free, 'file')}'`), "a program's own temporary files are its own");
    walls([]);
    assert.deepEqual(tried.map(run), [true, true, true, true], 'premise: not protected, each works');
  } finally {
    for (const d of [root, judge, free]) fs.rmSync(d, { recursive: true, force: true });
  }
});

// What the source starts by something other than a name, and why no name is missing here.
const NOT_BY_NAME: Record<string, string> = {
  'src/accounts/signin.ts: command': "Claude Code's program, by its path",
  'src/cli.ts: process.execPath': 'this Node',
  'src/gh/stand-in.ts: command!': "the real gh, by its path",
  'src/host/client.ts: process.execPath': 'this Node',
  'src/host/host.ts: spec.command': "the agent's own program, or docker",
  'src/platform/background.ts: process.execPath': 'this Node',
  'src/platform/desktop-app.ts: file': "macOS's own by full path, or the app's program in Ledung's data folder",
  'src/platform/desktop-app.ts: paths.exe': "the app's program in Ledung's data folder",
  'src/platform/open-browser.ts: command': 'named above it in the file',
  'src/platform/open-folder.ts: command': "openFolderCommand's and terminalWays's, named there",
  'src/platform/tray.ts: ...helperSpawn(this.opts.kind, this.opts.iconFile)': 'osascript by full path',
  'src/providers/codex.ts: command': "Codex's program, by its path",
  'src/providers/vibe.ts: command': "macOS's sandbox-exec by full path",
  'src/runners/claude-program.ts: command': "Claude Code's program, by its path",
  'src/runners/codex-job.ts: command': "Codex's program, by its path",
  'src/runners/codex-job.ts: shell': '/bin/sh, or cmd.exe',
  'src/runners/docker-runner.ts: file!': "docker, or what a test gives",
  'src/runners/runner.ts: command': 'named where it is called: security, docker',
  'src/runners/shell-run.ts: spec.command': "the person's own shell, by its path",
  'src/sessions/git-read.ts: command': 'git, or docker',
  'src/sessions/run-worktrees.ts: spec.command': "the person's own shell, by its path",
  'src/update/launcher.ts: process.execPath': 'this Node',
  'src/update/updater.ts: command.cmd': 'git, npm and this Node, named in the file',
  'desktop/main.ts: cmd.command': "Ledung's own command, or this Node",
  'desktop/start.ts: file': "Ledung's own command, or this Node",
  "desktop/start.ts: [file, ...cmd.args].map((a) => `\"${a}\"`).join(' ')": 'Windows only',
};

test('every program Ledung starts by name on a Mac is one no command can put another in the place of', () => {
  const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  // The desktop app's probe is run by hand and is not in the package.
  const { names, unnamed } = startedBy(root, ['src', 'desktop'], (f) => !f.startsWith('desktop/probe/'));
  const elsewhere = (n: string) => n.startsWith('/') || /\.(exe|cmd)$/.test(n) || ['reg', 'rundll32', 'taskkill', 'powershell', 'xdg-open', 'secret-tool'].includes(n);
  // Words in the same shape that start nothing.
  const words = new Map([['int', 'src/platform/tray-mac.ts'], ['void', 'src/platform/tray-mac.ts'], ['shell', 'src/shared/message-text.ts'], ['tool', 'src/shared/message-text.ts']]);
  const started = [...names].filter(([n, where]) => !elsewhere(n) && !(where.size === 1 && where.has(words.get(n) ?? ''))).map(([n]) => n);
  for (const n of ['git', 'gh', 'docker', 'npm', 'ps', 'security', 'open', 'osascript', 'vm_stat', 'ioreg']) assert.ok(started.includes(n), `premise: ${n} is found in the source`);
  assert.deepEqual(started.filter((n) => !BY_NAME.includes(n)), [], 'started by name, and missing from BY_NAME (src/providers/vibe-fixed.ts)');
  assert.deepEqual([...unnamed].filter((u) => !(u in NOT_BY_NAME)), [], 'a start whose program this test cannot read: say in NOT_BY_NAME what it is');
  assert.deepEqual(Object.keys(NOT_BY_NAME).filter((u) => !unnamed.has(u)), [], 'gone from the source');
  // Each shape a start is written in.
  const read = (text: string) => { const s = startedIn('f.ts', `import { execFile, spawn as go } from 'node:child_process';\nconst run = promisify(execFile);\n${text}`); return [[...s.names.keys()].sort(), [...s.unnamed].sort()]; };
  assert.deepEqual(read("run('a'); go(mac ? 'b' : 'c', []); const x = 'd'; execFile(x, []);"), [['a', 'b', 'c', 'd'], []]);
  assert.deepEqual(read("start('a', ['-x']); const w = { program: 'b', args: [] }; return ['c', [folder]]; // run('not')"), [['a', 'b', 'c'], []]);
  assert.deepEqual(read('run(found.path, []); await import("node:child_process");'), [[], ['f.ts: child_process, loaded as it runs', 'f.ts: found.path']]);
});

test('a socket at a denied path takes no connection from inside the sandbox; another one does', { skip: process.platform !== 'darwin' && "macOS's sandbox", timeout: HANG_MS }, async () => {
  const top = path.join(base, 'k');
  fs.mkdirSync(path.join(top, 'd'), { recursive: true });
  const profile = path.join(top, 'walls.sb');
  fs.writeFileSync(profile, vibeProfile({ denied: [path.join(top, 'd'), path.join(top, 'host-*')], readable: [], writable: [], folder: path.join(top, '.vibe') }));
  const connect = async (file: string) => {
    const server = net.createServer((s) => s.end());
    await new Promise<void>((r) => server.listen(file, r));
    try {
      return await new Promise<string>((r) => execFile('/usr/bin/sandbox-exec', ['-f', profile, process.execPath, '-e', "require('net').connect(process.argv[1]).on('connect',()=>{console.log('connected');process.exit()}).on('error',(e)=>{console.log(e.code);process.exit()})", file], (_e, out) => r(out.trim())));
    } finally {
      server.close();
    }
  };
  assert.deepEqual([await connect(path.join(top, 'd', 's')), await connect(path.join(top, 'host-1')), await connect(path.join(top, 'free'))], ['EPERM', 'EPERM', 'connected']);
});

test('the start check says which wall is missing, and passes when all of them stand', { skip: process.platform !== 'darwin' && "macOS's sandbox", timeout: HANG_MS }, async () => {
  const { at, PATH } = installed('checked');
  const data = at('data');
  const folder = at('.vibe');
  const home = at('commands');
  for (const d of [data, home]) fs.mkdirSync(d);
  const canary = canaryFile(data);
  assert.ok(fs.readFileSync(canary, 'utf8').includes(CANARY_TEXT));
  fs.writeFileSync(at('.env'), 'KEY');
  fs.writeFileSync(path.join(folder, 'config.toml'), '');
  const state = at('state.json');
  writeHookState(state, { rules: RULES, allowed: [], heldMessage: 'Held for the person.' });
  const program = at('bin/vibe-acp');
  const fixed = vibeFixed({ program, node: process.execPath, env: { PATH }, dataDir: data })!;
  const full = { denied: [data, at('.env')], readable: [], writable: [], folder, commandsHome: home, fixed };
  const hook = vibeHookCommand(process.execPath, vibeHookEntry());
  const check = (walls: Partial<typeof full>, hookCommand = hook) => {
    // What an open wall let the check before this one add.
    fs.rmSync(path.join(folder, 'config.d'), { recursive: true, force: true });
    const profileFile = at('walls.sb');
    fs.writeFileSync(profileFile, vibeProfile({ ...full, ...walls }));
    return checkVibeWalls({ profileFile, canary, secrets: [at('.env')], folder, programs: [program], hookCommand, env: vibeEnv(at('.'), home, state, { PATH }, base), cwd: at('beside') }).then(() => 'all stand', (e: Error) => e.message);
  };
  assert.equal(await check({}), 'all stand');
  assert.match(await check({ denied: [at('.env')] }), /did not keep Ledung's data folder unread/);
  assert.match(await check({ denied: [data] }), /did not keep the project's sensitive files unread/);
  assert.match(await check({ folder: at('elsewhere') }), /did not keep Vibe's settings unchanged/);
  assert.match(await check({ fixed: [] }), /did not keep Vibe's program and Node unchanged/);
  assert.match(await check({}, vibeHookCommand(process.execPath, at('gone.ts'))), /check of its commands could not run inside the sandbox/);
  assert.match(await check({}, 'true'), /did not hold a command it could not check/);
});

test("the hook's notes are read only as an ordinary file of a limited size, whatever a command put there", { ...POSIX, timeout: HANG_MS }, async () => {
  const state = path.join(base, 'notes', 'state.json');
  fs.mkdirSync(path.dirname(state));
  const file = heldFile(state);
  const note = (command: string) => `${JSON.stringify({ command, toolUseId: 'a', at: 1 })}\n`;
  fs.writeFileSync(file, note('make deploy'));
  assert.deepEqual(takeHeld(state).map((h) => h.command), ['make deploy']);
  // In a process of its own, as a read that waits would hold up this one for good.
  const taken = () => spawnSync(process.execPath, ['-e', `import(${JSON.stringify(new URL('../src/providers/codex-hook.ts', import.meta.url).href)}).then((m) => { try { console.log(m.takeHeld(${JSON.stringify(state)}).length) } catch (e) { console.log(e.message) } })`], { encoding: 'utf8', timeout: WAIT_MS / 2 }).stdout.trim();
  assert.equal(spawnSync('mkfifo', [file]).status, 0);
  assert.match(taken(), /not a file/);
  fs.mkdirSync(path.join(file, 'deep'), { recursive: true });
  assert.throws(() => takeHeld(state), /not a file/);
  assert.equal(fs.readdirSync(path.dirname(state)).length, 1, 'a folder, which can hold any number of files, is not removed while Ledung waits');
  for (const end = Date.now() + WAIT_MS; fs.readdirSync(path.dirname(state)).length && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(fs.readdirSync(path.dirname(state)), [], 'but soon after');
  const other = path.join(base, 'notes-of-another');
  fs.writeFileSync(other, note('from elsewhere'));
  fs.symlinkSync(other, file);
  assert.throws(() => takeHeld(state), /ELOOP/);
  fs.writeFileSync(file, note('x').repeat(200_000));
  assert.equal(takeHeld(state).length, 50);
  for (const [before, taken] of [[1000, 1], [1024 * 1024, 0]] as const) {
    fs.writeFileSync(file, `${'x'.repeat(before)}\n${note('after it')}`);
    assert.equal(takeHeld(state).length, taken, `a note after ${before} other bytes`);
  }
  assert.deepEqual(fs.readdirSync(path.dirname(state)), [], 'and nothing is left behind');
  assert.ok(fs.existsSync(other));
});

test('the tool relay needs the token, gates each call, and sends an unanswered call again to the next Ledung', { ...POSIX, timeout: HANG_MS }, async () => {
  const file = path.join(base, 'tools', 'tools.json');
  const calls: string[] = [];
  const set = (by: string, hang = false): LedungToolSet => ({
    name: 'ledung', instructions: 'use them',
    tools: [tool('say', 'Says it.', { word: z.string() }, async ({ word }: { word: string }) => {
      calls.push(`${by}:${word}`);
      if (hang) await new Promise(() => {});
      return { content: [{ type: 'text' as const, text: `${by} said ${word}` }] };
    }) as never],
  });
  const gate = async (name: string, input: Record<string, unknown>) => (input.word === 'no' ? { behavior: 'deny' as const, message: `Not ${name}.` } : { behavior: 'allow' as const });
  const first = await AcpToolServer.open({ file, entry: acpToolsEntry(), tools: set('first', true), gate });
  assert.equal(fs.statSync(first.folder).mode & 0o777, 0o700);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  // Another program, without the token: hung up on.
  const net = await import('node:net');
  const stranger = net.connect(JSON.parse(fs.readFileSync(file, 'utf8')).socket);
  stranger.write('wrong\n{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
  let got = '';
  stranger.on('data', (d) => (got += d));
  await new Promise((r) => stranger.on('close', r));
  assert.equal(got, '');

  const relay = spawn(first.server.command, first.server.args, { env: { PATH: process.env.PATH, ...Object.fromEntries(first.server.env.map((e) => [e.name, e.value])) }, stdio: ['pipe', 'pipe', 'inherit'] });
  try {
    const answers = new Map<number, any>();
    readline.createInterface({ input: relay.stdout }).on('line', (l) => { const m = JSON.parse(l); answers.set(m.id, m); });
    const send = (id: number, method: string, params: unknown) => relay.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    const until = async (what: () => unknown) => { const end = Date.now() + WAIT_MS; while (!what()) { if (Date.now() > end) throw new Error('waited too long'); await new Promise((r) => setTimeout(r, 20)); } };
    send(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    send(2, 'tools/list', {});
    await until(() => answers.has(2));
    assert.deepEqual(answers.get(2).result.tools.map((t: any) => t.name), ['say']);
    send(3, 'tools/call', { name: 'say', arguments: { word: 'no' } });
    await until(() => answers.has(3));
    assert.equal(answers.get(3).result.isError, true);
    assert.equal(answers.get(3).result.content[0].text, 'Not mcp__ledung__say.');
    send(4, 'tools/call', { name: 'say', arguments: { word: 'hi' } });
    await until(() => calls.length === 1);
    // Ledung restarts while the call runs: the same socket and token, and the call comes again.
    first.close(false);
    const next = await AcpToolServer.open({ file, entry: acpToolsEntry(), tools: set('next'), gate });
    assert.deepEqual(next.server, first.server);
    await until(() => answers.has(4));
    assert.equal(answers.get(4).result.content[0].text, 'next said hi');
    assert.deepEqual(calls, ['first:hi', 'next:hi']);
    next.close(true);
    assert.ok(!fs.existsSync(next.folder) && !fs.existsSync(file));
  } finally {
    relay.kill();
  }
});

test("its turns, context and plan windows are recorded under its own account", () => {
  const facts = { sessionId: 's', project: 'p', role: 'session' as const, team: null, branch: null, account: 'Mistral Vibe (Mistral AI)' };
  const r = new UsageRecorder();
  const turn = r.feed({ type: 'acp_usage', id: 'acp:t:1', model: 'm', usage: { inputTokens: 1000, cachedReadTokens: 400, outputTokens: 20 } }, 5, facts);
  assert.deepEqual([turn.usage?.input, turn.usage?.cacheRead, turn.usage?.output, turn.usage?.account, turn.usage?.model], [600, 400, 20, facts.account, 'm']);
  assert.deepEqual(r.feed({ type: 'acp_context', used: 12, size: 100 }, 5, facts).context, { tokens: 12, window: 100 });
  const limits = r.feed({ type: 'acp_limits', windows: [{ name: 'week', percent: 100, resetsAt: 9 }, { name: 'month', percent: 5, resetsAt: null }] }, 5, facts).limits!;
  assert.deepEqual(limits.map((l) => [l.kind, l.status, l.utilization, l.account]), [['seven_day', 'rejected', 1, facts.account], ['month', 'allowed', 0.05, facts.account]]);
});

test('the page offers the agents switched on, as an entry each beside the project\'s own, and never Antigravity', () => {
  const on = agentsOn({ agents: [{ id: 'claude' }, { id: 'vibe' }] }, { enabled: true });
  assert.deepEqual(on, ['claude', 'codex', 'vibe']);
  assert.deepEqual(agentsOn({ agents: [{ id: 'claude' }, { id: 'codex' }] }, { enabled: false }), ['claude'], "Codex's own switch is the newer word");
  assert.deepEqual(agentsOn(null, null), ['claude']);
  assert.deepEqual(otherAgents('claude', on, false), ['codex', 'vibe']);
  assert.deepEqual(otherAgents('vibe', on, false), ['claude', 'codex']);
  assert.deepEqual(otherAgents('claude', on, true), [], 'in a container only Claude Code runs');
  assert.deepEqual(groupActions('project', false, false, 0, ['codex', 'vibe']).slice(0, 4), ['newSession', 'newSession:codex', 'newSession:vibe', 'settings']);
});

test('a flow block or a project on Antigravity is told that Ledung does not run it, not to switch it on', () => {
  const block = (agent: string) => ({ id: 'b', title: 'Build', kind: 'agent', runs: 'new-session', agent, outcomes: [], substeps: [{ id: 's', title: 'Look' }] }) as never;
  const say = (agent: string) => blockAgentProblems({ blocks: [] } as never, block(agent), { default: 'claude', on: ['claude'] } as never).map((p) => p.message).join(' ');
  assert.match(say('antigravity'), /Antigravity, which Ledung does not run yet/);
  assert.match(say('vibe'), /Mistral Vibe, which is switched off on this computer/);
  assert.match(say('vibe'), /"Look" is a sub-step of "Build", which runs on Mistral Vibe, and Ledung keeps Mistral Vibe from starting subagents/);
  assert.doesNotMatch(say('claude'), /sub-step/, 'premise: the same block on Claude Code has no such problem');
  assert.match(say('otter'), /it knows Claude Code \("claude"\), Codex \("codex"\), Mistral Vibe \("vibe"\)\./);
  const on = AGENTS.filter((a) => a.id === 'claude');
  assert.match(basicsAgentProblem({ project: 'p', agent: 'antigravity' } as never, { runner: 'local' } as never, on) ?? '', /doesn't run a project's workers/);
  assert.match(basicsAgentProblem({ project: 'p', agent: 'vibe' } as never, { runner: 'local' } as never, on) ?? '', /switched off in Ledung: switch it on first/);
});
