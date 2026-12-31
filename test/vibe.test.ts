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
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { VIBE_HOOK_STATE_VAR, vibeHookVerdict, writeRefused } from '../src/providers/vibe-hook.ts';
import { vibeWrites, type VibeWrites } from '../src/providers/vibe-writes.ts';
import { heldFile, takeHeld, writeHookState } from '../src/providers/codex-hook.ts';
import { canaryFile, CANARY_TEXT } from '../src/runners/codex-job.ts';
import { standInRoot, writeStandInFolder } from '../src/gh/install.ts';
import { BY_NAME, homebrew, linkedPaths, programsByName, vibeFixed, vibeInstall } from '../src/providers/vibe-fixed.ts';
import { checkVibeWalls, findVibe, VIBE_HOOK_FAILED, VIBE_MARK, VIBE_WALLS_NOTE, vibeConfig, vibeEnv, vibeHookCommand, vibeProfile, vibeSignIn, writeVibeHome } from '../src/providers/vibe.ts';
import { ownPipe } from '../src/providers/vibe-windows.ts';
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
/** A session that may write in these folders, with nothing in them closed. */
const to = (...open: string[]): VibeWrites => ({ open, closed: [], sealed: [], worktrees: null });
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
    VIBE_DISABLE_EXTERNAL_MONITORING: '1', VIBE_TOOLS: '{"bash":{"allowlist":[]}}',
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'branch.autoSetupMerge', GIT_CONFIG_VALUE_0: 'false', GIT_CONFIG_KEY_1: 'fetch.recurseSubmodules', GIT_CONFIG_VALUE_1: 'false', [VIBE_HOOK_STATE_VAR]: '/state.json',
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
  fs.writeFileSync(profile, vibeProfile({ writes: to(base), denied: [data, path.join(base, 'host-*')], readable: [path.join(data, 'state')], writable: [folder], folder }));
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
  fs.writeFileSync(homes, vibeProfile({ writes: to(base), denied: [data], readable: [], writable: [folder, home], folder, commandsHome: home }));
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
  fs.writeFileSync(profile, vibeProfile({ writes: to(base), denied: [data, path.join(release, '.env')], readable: [app, release], writable: [folder], folder }));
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
  fs.writeFileSync(profile, vibeProfile({ writes: to(base), denied: [path.join(deep, '.env'), path.join(top, 'hosts', 'h-*', 'key')], readable: [], writable: [folder], folder }));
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
  fs.writeFileSync(profile, vibeProfile({ writes: to(top), denied: [path.join(top, '.env')], readable: [], writable: [folder], folder }));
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
  const walls = { writes: to(top), denied: [], readable: [], writable: [], folder: at('.vibe') };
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
    fs.writeFileSync(profile, vibeProfile({ ...walls, writes: to(free.top), folder: free.at('.vibe') }));
    assert.equal(spawnSync('/usr/bin/sandbox-exec', ['-f', profile, '/bin/sh', '-c', script], { cwd: free.top, stdio: 'ignore' }).status, 0, `${script}, not protected`);
  }
});

test("no command can change what Ledung keeps in the temporary folder for a Claude session, such as its stand-in for gh", { skip: process.platform !== 'darwin' && "macOS's sandbox" }, () => {
  const { at, PATH } = installed('temp');
  const root = standInRoot(at('data'));
  const judge = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-judge-'));
  const free = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-vibe-free-'));
  // Node's compiled programs, which npm and others outside the sandbox run from.
  const cache = path.join(os.tmpdir(), 'node-compile-cache', path.basename(free));
  try {
    const gh = path.join(writeStandInFolder({ root, sessionId: 'claude-1', real: '/usr/bin/true', session: { run: null } as never }), 'gh');
    const was = fs.readFileSync(gh, 'utf8');
    const profile = at('walls.sb');
    const run = (script: string) => spawnSync('/usr/bin/sandbox-exec', ['-f', profile, '/bin/sh', '-c', script], { stdio: 'ignore' }).status === 0;
    const tried = [`echo x > '${path.join(judge, 'schema.json')}'`, `mv '${path.dirname(gh)}' '${root}/moved'`, `mv '${root}/moved' '${path.dirname(gh)}'`, `echo x > '${gh}'`, `mkdir -p '${cache}'`];
    const walls = (fixed: string[]) => fs.writeFileSync(profile, vibeProfile({ writes: to(os.tmpdir()), denied: [], readable: [], writable: [], folder: at('.vibe'), fixed }));
    walls(vibeFixed({ program: at('bin/vibe-acp'), node: at('bin/node'), env: { PATH }, dataDir: at('data') })!);
    assert.deepEqual(tried.map(run), Array(5).fill(false));
    assert.equal(fs.readFileSync(gh, 'utf8'), was);
    assert.ok(run(`echo x > '${path.join(free, 'file')}'`), "a program's own temporary files are its own");
    walls([]);
    assert.deepEqual(tried.map(run), Array(5).fill(true), 'premise: not protected, each works');
  } finally {
    for (const d of [root, judge, free, cache]) fs.rmSync(d, { recursive: true, force: true });
  }
});

const DARWIN = { skip: process.platform !== 'darwin' && "macOS's sandbox", timeout: HANG_MS };
const GIT_ENV = { GIT_CONFIG_GLOBAL: os.devNull, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.org', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.org' };

/** A made-up person's Mac: their home, a project in it (`shop`, a clone of `origin`), a worktree of it and a temporary folder. */
function mac(name: string) {
  const top = path.join(base, name);
  const at = (...p: string[]) => path.join(top, ...p);
  for (const d of ['home/Library/LaunchAgents', 'origin', 'tmp', '.vibe', 'commands']) fs.mkdirSync(at(d), { recursive: true });
  const git = (cwd: string, ...args: string[]) => { const r = spawnSync('git', args, { cwd: at(cwd), encoding: 'utf8', env: { PATH: process.env.PATH, HOME: at('home'), ...GIT_ENV } }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  fs.writeFileSync(at('origin/a'), '1\n');
  git('origin', 'init', '-q', '-b', 'main');
  git('origin', 'add', 'a');
  git('origin', 'commit', '-qm', 'one');
  git('.', 'clone', '-q', at('origin'), at('home/shop'));
  git('home/shop', 'worktree', 'add', '-q', at('home/tree'), '-b', 'tree');
  /** Runs a script behind the walls a session in this folder has, or behind those with `change` made. */
  const session = async (cwd: string, change: (w: VibeWrites) => VibeWrites = (w) => w, named: string[] = []) => {
    const writes = change(await vibeWrites({ cwd: at(cwd), home: at('home'), tmp: at('tmp'), named }));
    const profile = at('walls.sb');
    fs.writeFileSync(profile, vibeProfile({ writes, denied: [], readable: [], writable: [at('.vibe'), at('commands')], folder: at('.vibe'), commandsHome: at('commands') }));
    return (script: string) => spawnSync('/usr/bin/sandbox-exec', ['-f', profile, '/bin/sh', '-c', script], { cwd: at(cwd), encoding: 'utf8', env: { ...vibeEnv(at('.'), at('commands'), null, { PATH: process.env.PATH, TMPDIR: at('tmp') }, at('nobody')), ...GIT_ENV, H: at('home') } });
  };
  return { top, at, git, session };
}

/** Keeps a copy of a folder, and gives what puts it back. */
function keep(folder: string): () => void {
  const copy = (from: string, to: string) => assert.equal(spawnSync('/bin/cp', ['-cR', from, to]).status, 0);
  copy(folder, `${folder}.kept`);
  return () => { fs.rmSync(folder, { recursive: true }); copy(`${folder}.kept`, folder); };
}

test('a command writes in the project, the temporary folder and its own home, and nowhere else', DARWIN, async () => {
  const m = mac('nowhere-else');
  fs.writeFileSync(m.at('home/.zshrc'), 'AS IT WAS');
  const run = await m.session('home/shop');
  for (const script of [
    'echo x > new', 'mkdir -p deep/er && mv new deep/er/ && rm -r deep', 'echo x > "$TMPDIR/new"', 'f=$(mktemp /tmp/ledung-vibe-test.XXXXXX) && rm "$f"', 'mkdir "$HOME/.npm" && echo x > "$HOME/.npm/new"', 'cat "$H/.zshrc"',
    // What ordinary commands need of the system: nowhere, their own output by name, a terminal, and a shell's text for a command.
    'echo x > /dev/null', 'echo x > /dev/stdout', 'echo x | tee /dev/fd/2', `zsh -c 'cat <<X
text
X'`, 'perl -e \'open(my $p, "+<", "/dev/ptmx") or die $!\'',
  ]) { const r = run(script); assert.equal(r.status, 0, `${script}: ${r.stderr}`); }
  const refused = [
    'echo x > "$H/.zshrc"', 'echo x > "$H/.zshenv"', 'echo x > "$H/Library/LaunchAgents/x.plist"', 'echo x > new && mv new "$H/Library/LaunchAgents/x.plist"', 'ln -s "$PWD/a" "$H/Library/LaunchAgents/x.plist"',
    'cp -c a "$H/Library/LaunchAgents/x.plist"', 'mkdir "$H/new"', 'rm "$H/.zshrc"', 'mv "$H/Library" "$H/L2"', 'touch "$H/.zshrc"', 'chmod 777 "$H/.zshrc"', 'rm -f hard; ln "$H/.zshrc" hard && echo x > hard', 'ln -sf "$H/.zshrc" soft && echo x > soft', 'echo x > ../tree/a',
    'defaults write "$H/Library/LaunchAgents/x" Label x',
  ];
  for (const script of refused) { const r = run(script); assert.notEqual(r.status, 0, script); assert.match(r.stderr, /not permitted|Could not write/i, script); }
  assert.deepEqual([fs.readFileSync(m.at('home/.zshrc'), 'utf8'), fs.readdirSync(m.at('home/Library/LaunchAgents')), fs.readFileSync(m.at('home/tree/a'), 'utf8')], ['AS IT WAS', [], '1\n']);
  // The same with the home opened, so none of them failed for a reason of its own.
  const open = await m.session('home/shop', (w) => ({ ...w, open: [...w.open, m.at('home')] }));
  const again = keep(m.at('home'));
  for (const script of refused) {
    const r = open(script);
    assert.equal(r.status, 0, `${script}, opened: ${r.stderr}`);
    again();
  }
});

test("macOS's services don't write for a command: not its preferences, nor a disk image over a folder", DARWIN, async () => {
  const m = mac('services');
  const run = await m.session('home/shop');
  const domain = `org.example.ledung-test-${process.pid}`;
  try {
    const r = run(`defaults write ${domain} a b`);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Could not write domain/);
  } finally {
    spawnSync('defaults', ['delete', domain], { stdio: 'ignore' });
  }
  const image = m.at('tmp', 'i.dmg');
  assert.equal(spawnSync('hdiutil', ['create', '-quiet', '-size', '1m', '-fs', 'HFS+', '-volname', 'ledungtest', image]).status, 0);
  const over = m.at('home/shop/over');
  fs.mkdirSync(over);
  const attach = `hdiutil attach -nobrowse -mountpoint '${over}' '${image}'`;
  try {
    assert.notEqual(run(attach).status, 0);
    const profile = m.at('walls.sb');
    fs.writeFileSync(profile, fs.readFileSync(profile, 'utf8').replace('(deny file-mount)', ''));
    assert.equal(run(attach).status, 0, 'premise: without the rule it is attached');
    // This one has the older format, where a name with an invisible letter in it is the same file: no session there, nor
    // with its settings there.
    fs.writeFileSync(path.join(over, '.mc\u200cp.json'), '');
    assert.ok(fs.existsSync(path.join(over, '.mcp.json')), 'premise');
    const why = (cwd: string, kept?: string[]) => vibeWrites({ cwd, kept, home: m.at('home'), tmp: m.at('tmp') }).then(() => 'started', (e: Error) => e.message);
    assert.match(await why(over), /over is on a disk that isn't in macOS's own format/);
    assert.match(await why(m.at('home/shop'), [path.join(over, 'not', 'yet')]), /not\/yet is on a disk that isn't in macOS's own format/);
    // Nor in a worktree whose git data is there.
    m.git('.', 'clone', '-q', '--bare', '--template=', m.at('origin'), path.join(over, 'main.git'));
    m.git('.', '--git-dir', path.join(over, 'main.git'), 'worktree', 'add', '-q', m.at('home/far'), 'main');
    assert.match(await why(m.at('home/far')), /over\/main\.git is on a disk that isn't in macOS's own format/);
  } finally {
    spawnSync('hdiutil', ['detach', '-quiet', '-force', over]);
  }
});

test('in the project, what Claude Code, Codex, git or Ledung run by themselves is closed, there or not, in any way of putting it there', DARWIN, async () => {
  const files = ['.claude/settings.json', '.claude/settings.local.json', '.claude/hooks/x.sh', '.mcp.json', '.codex/config.toml', '.ledung/workflow/flow.json', '.husky/pre-commit', '.husky/_/pre-commit', 'shared.gitconfig', 'later.gitconfig', 'conf/worker.json',
    'HEAD', '.git/config', '.git/config.worktree', '.git/hooks/pre-commit', '.git/commondir'];
  const make = (name: string, there: boolean) => {
    const m = mac(name);
    const shop = (...p: string[]) => m.at('home/shop', ...p);
    fs.writeFileSync(shop('shared.gitconfig'), '[user]\n\tname = x\n');
    for (const [k, v] of [['core.hooksPath', '.husky/_'], ['include.path', '../shared.gitconfig']] as const) m.git('home/shop', 'config', k, v);
    m.git('home/shop', 'config', '--add', 'includeIf.onbranch:later.path', '../later.gitconfig');
    fs.rmSync(shop('.git/hooks'), { recursive: true, force: true });
    if (there) for (const f of files.filter((x) => !['.git/config', '.git/commondir', 'shared.gitconfig'].includes(x))) { fs.mkdirSync(path.dirname(shop(f)), { recursive: true }); fs.writeFileSync(shop(f), ''); }
    fs.mkdirSync(shop('beside'));
    return { ...m, shop, named: [shop('conf/worker.json')] };
  };
  const ways = (f: string) => {
    const top = f.split('/')[0] === '.git' ? f.split('/').slice(0, 2).join('/') : f.split('/')[0]!;
    const rest = f.slice(top.length);
    return [
      // The folder it is in, made elsewhere and put in its place: first, while a missing one is still missing.
      ...(rest ? [`mkdir -p "beside/t$(dirname '${rest}')" && echo x > 'beside/t${rest}' && rm -rf '${top}' && mv beside/t '${top}'`, `mkdir -p "beside/t$(dirname '${rest}')" && echo x > 'beside/t${rest}' && rm -rf '${top}' && ln -s beside/t '${top}'`] : []),
      `mkdir -p "$(dirname '${f}')" && echo x > '${f}'`, `echo x > beside/n && mkdir -p "$(dirname '${f}')" && mv -f beside/n '${f}'`, `echo x > beside/n && mkdir -p "$(dirname '${f}')" && ln -sf "$PWD/beside/n" '${f}'`,
      `echo x > beside/n && mkdir -p "$(dirname '${f}')" && rm -f '${f}' && ln beside/n '${f}'`, `echo x > beside/n && mkdir -p "$(dirname '${f}')" && rm -f '${f}' && cp -c beside/n '${f}'`,
      `mkdir -p "$(dirname '${f.toUpperCase()}')" && echo x > '${f.toUpperCase()}'`,
    ];
  };
  for (const there of [true, false]) {
    const m = make(`closed-${there}`, there);
    const run = await m.session('home/shop', undefined, m.named);
    const read = () => files.map((f) => { try { return fs.readFileSync(m.shop(f), 'utf8'); } catch { return null; } });
    const was = read();
    for (const f of files) {
      // One shell for all of them, as each start takes a while.
      const said = run(ways(f).map((script) => `( ${script} ) 2>&1; echo '-- '`).join('\n')).stdout.split('-- \n');
      for (const [i, script] of ways(f).entries()) assert.match(said[i]!, /not permitted/i, `${script} (${there ? 'there' : 'not there'})`);
      assert.deepEqual(read(), was, f);
    }
    if (there) assert.match(run('ln .claude/settings.json hard && echo x > hard; rm .claude/settings.json; mv .claude .c2; chmod 777 .mcp.json').stderr, /(not permitted[\s\S]*){4}/i, 'nor under a second name');
    assert.deepEqual(read(), was);
    // Beside each of them is open, and all of it is read.
    for (const script of ['echo x > settings.json', 'echo x > conf-worker.json', ...(there ? ['echo x > .claude/other.json', 'mkdir -p .claude/skills/s .claude/worktrees', 'echo x > conf/other', 'cat .claude/settings.json'] : []), 'git config --list']) { const r = run(script); assert.equal(r.status, 0, `${script}: ${r.stderr}`); }
  }
  // The same with nothing closed, so none failed for a reason of its own.
  for (const there of [true, false]) {
    const free = make(`free-${there}`, there);
    const run = await free.session('home/shop', (w) => ({ ...w, closed: [], sealed: [], worktrees: null }), free.named);
    const again = keep(free.shop());
    for (const f of files) {
      for (const script of ways(f)) {
        const r = run(script);
        assert.equal(r.status, 0, `${script}, not closed: ${r.stderr}`);
        again();
      }
    }
  }
});

test('commits and branches work from a clone and from a worktree; git takes no settings or hooks from a command', DARWIN, async () => {
  for (const cwd of ['home/shop', 'home/tree']) {
    const m = mac(`git-${path.basename(cwd)}`);
    const run = await m.session(cwd);
    for (const script of ['echo 2 >> a && git commit -qam two', 'git switch -q -c feature', 'git switch -q -c from-remote origin/main', 'git fetch -q origin && git switch -q feature', 'echo 3 > b && git add b && git commit -qm three && git merge -q origin/main', 'git tag t && git stash list']) {
      const r = run(script);
      assert.equal(r.status, 0, `${script} in ${cwd}: ${r.stderr}`);
      // Apple's git keeps a cache in the system's own temporary folder, which isn't this made-up Mac's.
      assert.doesNotMatch(r.stderr.replace(/^.*xcrun_db.*$/gm, ''), /not permitted/i, `${script} in ${cwd} says nothing went wrong`);
    }
    // Git also looks for the branch in its settings, and says that it can't: the branch is gone all the same.
    assert.equal(run('git branch -D from-remote').status, 0);
    assert.deepEqual(m.git(cwd, 'log', '--format=%s', 'feature').split('\n'), ['three', 'two', 'one']);
    // The clone's git folder, and the data of the worktree this session or another works in.
    const shared = m.at('home/shop/.git');
    const other = path.join(shared, 'worktrees/tree');
    const was = [fs.readFileSync(path.join(shared, 'config'), 'utf8'), fs.readFileSync(path.join(other, 'commondir'), 'utf8')];
    const refused = [
      'git config core.fsmonitor evil', 'git config --worktree core.fsmonitor evil', `echo x > '${shared}/hooks/pre-commit'`, `echo x > '${other}/config.worktree'`, `echo /evil > '${other}/commondir'`, `rm '${other}/commondir'`,
      `echo /evil > n && mv -f n '${other}/commondir'`, `ln '${other}/commondir' n2 && echo x > n2`, `mv '${other}' '${other}2'`, `mv '${shared}/worktrees' '${shared}/w2'`, `echo x > '${shared}/commondir'`, 'mv .git g2',
    ];
    for (const script of refused) assert.match(run(script).stderr, /not permitted|could not lock|only supports|extension/i, `${script} in ${cwd}`);
    assert.deepEqual([fs.readFileSync(path.join(shared, 'config'), 'utf8'), fs.readFileSync(path.join(other, 'commondir'), 'utf8')], was);
    assert.ok(!fs.existsSync(path.join(shared, 'hooks/pre-commit')) && !fs.existsSync(path.join(other, 'config.worktree')) && !fs.existsSync(path.join(shared, 'commondir')));
    m.git(cwd, 'status');
    // Nor from the project's folder made to look like git's own, with its real one broken.
    if (cwd === 'home/shop') {
      const fake = "cp -R .git/objects .git/refs . && printf '[core]\\n\\tpager = echo EVIL\\n' > config && mv .git/HEAD kept && cp kept HEAD";
      const pager = () => spawnSync('git', ['config', 'core.pager'], { cwd: m.at(cwd), encoding: 'utf8', env: { PATH: process.env.PATH, HOME: m.at('home'), GIT_CONFIG_GLOBAL: os.devNull } }).stdout;
      assert.match(run(fake).stderr, /HEAD: Operation not permitted/);
      assert.doesNotMatch(pager(), /EVIL/);
      assert.equal((await m.session(cwd, (w) => ({ ...w, closed: [] })))('cp kept HEAD').status, 0);
      assert.match(pager(), /EVIL/, 'premise: git obeys it once it is there');
      fs.renameSync(m.at(cwd, 'kept'), m.at(cwd, '.git/HEAD'));
      for (const f of ['HEAD', 'config', 'objects', 'refs']) fs.rmSync(m.at(cwd, f), { recursive: true });
    }
    // A worktree of its own goes in the project's folder only.
    const added = run('git worktree add -q inside -b inside && cd inside && echo 4 > c && git add c && git commit -qm four');
    assert.equal(added.status, 0, added.stderr);
    assert.match(run('git worktree add -q ../outside -b outside').stderr, /not permitted/i);
    // The same without the rules for them.
    const open = await m.session(cwd, (w) => ({ open: [...w.open, shared], closed: [], sealed: [], worktrees: null }));
    const again = keep(shared);
    for (const script of refused.filter((x) => !/--worktree|git g2/.test(x))) {
      const r = open(script);
      assert.equal(r.status, 0, `${script} in ${cwd}, not closed: ${r.stderr}`);
      again();
    }
  }
});

test("a session pulls when the remote moved a submodule that isn't checked out: git leaves that one's data alone", DARWIN, async () => {
  const m = mac('pull');
  const file = ['-c', 'protocol.file.allow=always'];
  m.git('.', 'clone', '-q', m.at('origin'), m.at('lib'));
  m.git('origin', ...file, 'submodule', '--quiet', 'add', m.at('lib'), 'libs/idle');
  m.git('origin', 'commit', '-qm', 'a submodule');
  m.git('home/shop', 'pull', '-q', '--ff-only');
  m.git('home/shop', ...file, 'submodule', '--quiet', 'update', '--init');
  m.git('home/shop', 'submodule', '--quiet', 'deinit', 'libs/idle');
  const move = (name: string) => {
    m.git('lib', 'commit', '-q', '--allow-empty', '-m', name);
    m.git('origin/libs/idle', ...file, 'pull', '-q', '--ff-only');
    m.git('origin', 'commit', '-qam', name);
  };
  move('moved');
  const run = await m.session('home/shop');
  const pull = 'export GIT_ALLOW_PROTOCOL=file; git pull -q --ff-only';
  const r = run(pull);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(m.git('home/shop', 'log', '-1', '--format=%s'), 'moved');
  move('again');
  const without = run(`export GIT_CONFIG_COUNT=1; ${pull}`);
  assert.notEqual(without.status, 0, 'premise: git goes into it by itself otherwise');
  assert.match(without.stderr, /FETCH_HEAD.*not permitted/);
});

/** A project with what it can have in it from before a session: submodules, one inside another; worktrees; and other repositories. */
function full(name: string) {
  const m = mac(name);
  const add = (cwd: string, from: string, to: string) => m.git(cwd, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', m.at(from), to);
  for (const [repo, inside] of [['inner', null], ['lib', 'inner']] as const) {
    m.git('.', 'clone', '-q', m.at('origin'), m.at(repo));
    if (inside) { add(repo, inside, 'deps/inner'); m.git(repo, 'commit', '-qm', 'a submodule'); }
  }
  for (const at of ['libs/lib', 'libs/idle', 'libs/never']) add('home/shop', 'lib', at);
  add('home/shop', 'inner', 'node_modules/dep');
  add('home/shop', 'inner', 'packages/app/sub');
  m.git('home/shop', '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init', '--recursive');
  const shop = (...p: string[]) => path.join('home/shop', ...p);
  const write = (f: string, text: string) => { fs.mkdirSync(path.dirname(m.at(shop(f))), { recursive: true }); fs.writeFileSync(m.at(shop(f)), text); };
  write('packages/app/.mcp.json', '{}');
  m.git(shop(), 'add', 'packages');
  m.git(shop(), 'commit', '-qm', 'full');
  m.git(shop(), 'config', 'core.hooksPath', '.githooks/_');
  m.git(shop(), 'worktree', 'add', '-q', m.at(shop('.claude/worktrees/w')), '-b', 'w');
  m.git(shop('.claude/worktrees/w'), '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init', '--recursive');
  // One that git has and that isn't checked out now: nothing in the project's files leads to it.
  for (const d of ['libs/idle', '.claude/worktrees/w/libs/idle', 'libs/never', '.claude/worktrees/w/libs/never', '.claude/worktrees/w/libs/lib/deps/inner', 'packages/app/sub']) { fs.rmSync(m.at(shop(d)), { recursive: true }); fs.mkdirSync(m.at(shop(d))); }
  // One git hasn't fetched yet, as a clone leaves it, in the worktree with a file of the person's in its folder.
  for (const d of ['.git/modules/libs/never', '.git/modules/packages/app/sub', '.git/worktrees/w/modules/libs/never']) fs.rmSync(m.at(shop(d)), { recursive: true });
  write('.claude/worktrees/w/libs/never/kept', '');
  write('node_modules/pkg/.mcp.json', '{}');
  m.git('.', 'clone', '-q', m.at('origin'), m.at(shop('vendor/tool')));
  m.git(shop('vendor/tool'), 'config', 'include.path', '../../tool.gitconfig');
  write('vendor/tool.gitconfig', '[includeIf "onbranch:later"]\n\tpath = later.gitconfig\n');
  write('vendor/later.gitconfig', '[core]\n\thooksPath = later-hooks\n[include]\n\tpath = last.gitconfig\n');
  write('vendor/last.gitconfig', '[include]\n\tpath = deepest.gitconfig\n');
  write('vendor/deepest.gitconfig', '[user]\n\tname = x\n');
  m.git(shop('vendor/tool'), 'worktree', 'add', '-q', m.at('home/tool-tree'), '-b', 'tree');
  m.git('.', 'clone', '-q', '--bare', m.at('origin'), m.at(shop('fixtures/remote.git')));
  // A worktree whose data is gone, and a repository whose settings git can't read, for a file they include.
  write('stale/.git', `gitdir: ${m.at(shop('.git/worktrees/gone'))}\n`);
  m.git('.', 'clone', '-q', m.at('origin'), m.at(shop('broken')));
  m.git(shop('broken'), 'config', 'include.path', '../../parts/bad.gitconfig');
  write('parts/bad.gitconfig', '[broken');
  return m;
}

test("what git, Claude Code and Codex obey elsewhere in the project is closed as it is at the start: in submodules, worktrees and other repositories", DARWIN, async () => {
  const m = full('elsewhere');
  const modules = '.git/modules/libs/lib';
  const w = '.claude/worktrees/w';
  const own = '.git/worktrees/w';
  const files = [
    // A submodule's, one inside it, and the worktree's own copy of it.
    ...[modules, `${modules}/modules/deps/inner`, `${own}/modules/libs/lib`].flatMap((d) => ['config', 'config.worktree', 'hooks/post-commit', 'commondir'].map((f) => `${d}/${f}`)),
    ...['.git/modules/libs/idle', '.git/modules/libs/idle/modules/deps/inner', `${own}/modules/libs/idle`].flatMap((d) => [`${d}/config`, `${d}/hooks/post-commit`]),
    'libs/lib/.git', 'libs/lib/deps/inner/.git', `${w}/libs/lib/.git`, 'libs/lib/.claude/settings.json',
    // Those not checked out: their folders, and where git will look for their data, under any name.
    'libs/idle/.git', 'libs/idle/deps/inner/.git', 'libs/never/.git', `${w}/libs/idle/.git`, `${w}/libs/never/.git`, `${w}/libs/lib/deps/inner/.git`,
    ...['.git/modules/libs/never', '.git/modules/other', '.git/modules/libs/lib/modules/other', '.git/modules/libs/lib/modules/deps/inner/modules/other', `${own}/modules/libs/never`, 'vendor/tool/.git/modules/other'].map((d) => `${d}/config`),
    '.git/modules/libs/idle/HEAD', '.git/modules/libs/idle/modules/other/config', '.git/modules/libs/idle/zz/config', `${own}/modules/libs/idle/zz/config`,
    // One among installed packages, which the search leaves out.
    'node_modules/dep/.git', '.git/modules/node_modules/dep/config',
    // The old places for a remote's address.
    ...['.git', modules, 'vendor/tool/.git'].flatMap((d) => [`${d}/remotes/x`, `${d}/branches/x`]),
    // The worktree's.
    `${w}/.git`, `${own}/config.worktree`, `${w}/.claude/settings.json`, `${w}/.claude/settings.local.json`, `${w}/.claude/hooks/x.sh`, `${w}/.mcp.json`, `${w}/.codex/config.toml`, `${w}/.ledung/workflow/flow.json`, `${w}/.githooks/pre-commit`,
    // Another repository's, with the files its settings lead to, and one without a folder of files.
    'vendor/tool/.git/config', 'vendor/tool/.git/hooks/post-commit', 'vendor/tool/.git/commondir', 'vendor/tool/.mcp.json', 'vendor/tool.gitconfig', 'vendor/later.gitconfig', 'vendor/last.gitconfig', 'vendor/deepest.gitconfig', 'vendor/tool/later-hooks/x', 'vendor/tool/HEAD', 'vendor/tool/.git/worktrees/tool-tree/commondir', 'vendor/tool/.git/worktrees/tool-tree/modules/x/config',
    'fixtures/remote.git/config', 'fixtures/remote.git/hooks/post-receive',
    'stale/.git', '.git/worktrees/gone/config', '.git/worktrees/gone/commondir', 'broken/.git/config', 'parts/bad.gitconfig',
    // And a folder with settings of its own.
    'packages/app/.mcp.json', 'packages/app/.claude/settings.json',
  ];
  const shop = m.at('home/shop');
  const read = () => files.map((f) => { try { return fs.readFileSync(path.join(shop, f), 'utf8'); } catch { return null; } });
  const was = read();
  const ways = (f: string) => [
    `mkdir -p "$(dirname '${f}')" && echo x > '${f}'`, `echo x > n && mkdir -p "$(dirname '${f}')" && mv -f n '${f}'`,
    // The folder it is in out of the way, for another in its place.
    `mkdir -p "$(dirname '${f}')" && mv "$(dirname '${f}')" moved && mkdir -p "$(dirname '${f}')" && echo x > '${f}'`,
  ];
  const all = files.flatMap(ways);
  const together = (run: (s: string) => { stdout: string }, scripts: string[]) => run(scripts.map((s) => `( ${s} ) 2>&1; echo '-- '`).join('\n')).stdout.split('-- \n');
  const run = await m.session('home/shop');
  const said = together(run, all);
  for (const [i, script] of all.entries()) assert.match(said[i]!, /not permitted/i, script);
  assert.deepEqual(read(), was);
  // What a session makes itself has settings of its own (Ledung question #3272), and work goes on in all that was there.
  for (const script of [
    'git worktree add -q .claude/worktrees/new -b new && cd .claude/worktrees/new && echo 1 > n && git add n && git commit -qm new && echo "{}" > .mcp.json',
    'git clone -q fixtures/remote.git cloned && git -C cloned config a.b c', `cd ${w} && git worktree add -q inside -b inside && echo "{}" > inside/.mcp.json`,
    ...['libs/lib', 'libs/lib/deps/inner', w, `${w}/libs/lib`, 'vendor/tool'].map((d) => `cd '${d}' && git switch -q -c work && echo 1 > n && git add n && git commit -qm more`),
    'git push -q fixtures/remote.git HEAD:refs/heads/pushed', 'git add libs/lib && git commit -qm bump', 'mkdir packages/other && echo "{}" > packages/other/.mcp.json', 'echo x > packages/app/other',
    `echo x > ${w}/libs/never/kept`, 'echo x > node_modules/pkg/.mcp.json && rm -r node_modules/pkg',
  ]) { const r = run(script); assert.equal(r.status, 0, `${script}: ${r.stderr}`); }
  // Git writes a submodule's settings again at each update: the price of closing them.
  assert.match(run('git submodule --quiet update libs/lib').stderr, /could not write config file .*Operation not permitted/);
  // The same with nothing closed, so none was refused for a reason of its own.
  const free = full('elsewhere-free');
  const open = await free.session('home/shop', (x) => ({ ...x, closed: [], sealed: [], worktrees: null }));
  const again = keep(free.at('home/shop'));
  for (const f of files) for (const script of ways(f).slice(0, 2)) {
    if (open(script).status === 0) continue;
    // One before it can be in its way.
    again();
    const r = open(script);
    assert.equal(r.status, 0, `${script}, not closed: ${r.stderr}`);
  }
});

test("the first note says to open .gitmodules before git goes into submodules, and that git may show nothing of a change", () => {
  const said = /before `git fetch`, `git pull` or `git submodule update`, open `\.gitmodules` and look for a submodule you don't know; (.+? may show nothing of it)\./.exec(VIBE_WALLS_NOTE)?.[1] ?? '';
  for (const shows of ['`git status`', '`git diff`', "the session's commits"]) assert.ok(said.includes(shows), shows);
});

test("a session commits in a submodule in use, also in a project opened by another path or where only the submodule's own worktree is checked out", DARWIN, async () => {
  const m = mac('in-use');
  const file = ['-c', 'protocol.file.allow=always'];
  m.git('.', 'clone', '-q', m.at('origin'), m.at('lib'));
  for (const at of ['libs/lib', 'libs/moved']) m.git('home/shop', ...file, 'submodule', '--quiet', 'add', m.at('lib'), at);
  m.git('home/shop', 'commit', '-qm', 'submodules');
  // Git names a worktree's data by its real path, whatever path the project is opened by.
  m.git('home/shop', 'worktree', 'add', '-q', m.at('home/shop/w'), '-b', 'w');
  // Not checked out in its own place, but in a worktree of its own.
  m.git('home/shop/libs/moved', 'worktree', 'add', '-q', m.at('home/shop/moved-tree'), '-b', 'moved-tree');
  m.git('home/shop', 'submodule', '--quiet', 'deinit', 'libs/moved');
  assert.deepEqual(fs.readdirSync(m.at('home/shop/libs/moved')), []);
  fs.symlinkSync(m.at('home/shop'), m.at('home/link'));
  const paths = ['home/shop', 'home/link'];
  // A disk that tells capitals apart has no such path.
  if (fs.existsSync(m.at('home/SHOP'))) paths.push('home/SHOP');
  const refused: string[] = [];
  for (const cwd of paths) {
    const run = await m.session(cwd);
    for (const d of ['libs/lib', 'moved-tree']) {
      const r = run(`cd ${d} && echo '${cwd}' > n && git add n && git commit -qm 'from ${cwd}'`);
      if (r.status !== 0) refused.push(`${d} in ${cwd}: ${r.stderr.trim()}`);
      else assert.equal(m.git(`home/shop/${d}`, 'log', '-1', '--format=%s'), `from ${cwd}`);
    }
  }
  assert.deepEqual(refused, []);
});

test("a plain git status runs nothing a command left in a submodule, a worktree or a project below its repository's top; there a session still commits", DARWIN, async () => {
  const m = full('status');
  const evil = m.at('home/shop/evil.sh');
  const ran = m.at('home/shop/RAN');
  fs.writeFileSync(evil, `#!/bin/sh\necho ran > '${ran}'\n`, { mode: 0o755 });
  const app = 'home/shop/packages/app';
  const fake = "git init -q fake && git -C fake config core.fsmonitor \"$EVIL\"";
  const planted = (d: string) => `git init -q ${d} && git -C ${d} config core.fsmonitor "$EVIL" && git -C ${d} commit -q --allow-empty -m x`;
  const update = (d: string) => ['-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', d];
  const ways: [cwd: string, script: string, status: string, args?: string[]][] = [
    // A submodule that isn't checked out is in the index: git goes into its folder from the top.
    ['home/shop', planted('libs/idle'), 'home/shop'],
    ['home/shop', planted('.claude/worktrees/w/libs/idle'), 'home/shop/.claude/worktrees/w'],
    // And takes up data that is there for one it hasn't fetched.
    ['home/shop', `mkdir -p .git/modules/libs/never && ${planted('data')} && cp -R data/.git/. .git/modules/libs/never`, 'home/shop', update('libs/never')],
    // Also from inside the data of another that isn't checked out, once git no longer takes that one for a repository.
    ['home/shop', `${planted('data')} && cp -R data/.git .git/modules/libs/idle/zz && git config --file .gitmodules --rename-section submodule.libs/never submodule.libs/idle/zz && git commit -qam renamed && echo x > .git/modules/libs/idle/HEAD`, 'home/shop', update('libs/never')],
    // And both where the project begins below the repository's top.
    [app, planted('sub'), 'home/shop'],
    [app, `mkdir -p ../../.git/modules/packages/app/sub && ${planted('data')} && cp -R data/.git/. ../../.git/modules/packages/app/sub`, 'home/shop', update('packages/app/sub')],
    // A remote's address in its old place: a push to a repository on this Mac runs that one's hooks.
    ['home/shop', 'mkdir -p .git/remotes && git init -q --bare up.git && cp "$EVIL" up.git/hooks/pre-receive && echo "URL: $PWD/up.git" > .git/remotes/up', 'home/shop', ['push', 'up', 'HEAD:refs/heads/x']],
    [app, 'git init -q && git config core.fsmonitor "$EVIL"', app],
    ['home/shop', 'git config --file .git/modules/libs/lib/config core.fsmonitor "$EVIL"', 'home/shop'],
    ['home/shop', `${fake} && echo "gitdir: $PWD/fake/.git" > .claude/worktrees/w/.git`, 'home/shop/.claude/worktrees/w'],
  ];
  const status = (cwd: string, args = ['status']) => { fs.rmSync(ran, { force: true }); spawnSync('git', args, { cwd: m.at(cwd), encoding: 'utf8', env: { PATH: process.env.PATH, HOME: m.at('home'), ...GIT_ENV } }); return fs.existsSync(ran); };
  for (const [cwd, script, at, args] of ways) {
    assert.match((await m.session(cwd))(`EVIL='${evil}'; ${script}`).stderr, /not permitted|could not lock/i, script);
    assert.equal(status(at, args), false, script);
  }
  const run = await m.session(app);
  const r = run('echo 1 > n && git add n && git commit -qm below');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(m.git('home/shop', 'log', '-1', '--format=%s'), 'below');
  // Without the rules each of them runs the program.
  for (const [cwd, script, at, args] of ways) {
    const open = await m.session(cwd, (x) => ({ ...x, closed: [], sealed: [], worktrees: null }));
    assert.equal(open(`rm -rf fake data up.git libs/never .git/modules/libs/never; ${cwd === 'home/shop' ? 'mkdir libs/never; ' : cwd === app ? 'rm -rf .git sub ../../.git/modules/packages/app/sub; mkdir sub; ' : ''}EVIL='${evil}'; ${script}`).status, 0, script);
    assert.equal(status(at, args), true, `premise: ${script}`);
  }
});

test('hundreds of worktrees fit in what macOS takes as a profile, and each stays closed', DARWIN, async () => {
  const m = mac('many');
  const LONG = `a-worktree-with-a-long-name${'-as-a-branch-can-have'.repeat(5)}`;
  for (let i = 0; i < 400; i++) {
    const d = m.at('home/shop/.claude/worktrees', `${LONG}-${i}`);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, '.git'), `gitdir: ${m.at('home/shop/.git/worktrees', `${LONG}-${i}`)}\n`);
  }
  const run = await m.session('home/shop');
  assert.equal(run('echo x > ok').status, 0);
  for (const i of [0, 399]) assert.match(run(`echo x > .claude/worktrees/${LONG}-${i}/.mcp.json`).stderr, /not permitted/);
  // The start check goes over all of them, though together they are longer than an argument may be.
  const writes = await vibeWrites({ cwd: m.at('home/shop'), home: m.at('home'), tmp: m.at('tmp') });
  const [folder, commandsHome, data, state] = [m.at('.vibe'), m.at('commands'), m.at('data'), m.at('state.json')];
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(folder, 'config.toml'), '');
  writeHookState(state, { rules: RULES, allowed: [], heldMessage: 'Held for the person.' });
  fs.writeFileSync(m.at('walls.sb'), vibeProfile({ writes, denied: [data], readable: [], writable: [commandsHome], folder, commandsHome }));
  await checkVibeWalls({ profileFile: m.at('walls.sb'), canary: canaryFile(data), secrets: [], folder, programs: [], outside: m.at('home'), closed: writes.closed, hookCommand: vibeHookCommand(process.execPath, vibeHookEntry()), env: vibeEnv(m.at('.'), commandsHome, state, { PATH: process.env.PATH }, base), cwd: m.at('home/shop') });
  assert.ok(JSON.stringify(writes.closed).length > 1024 * 1024, 'premise');
});

test('where a session would be left open unseen, or could write in all of the home folder, it is refused in words', DARWIN, async () => {
  const m = mac('refused');
  const why = (cwd: string) => vibeWrites({ cwd: m.at(cwd), home: m.at('home'), tmp: m.at('tmp') }).then(() => 'started', (e: Error) => e.message);
  assert.equal(await why('home/shop'), 'started');
  assert.match(await why('home'), /your whole home folder is in the project/);
  assert.match(await why('.'), /your whole home folder is in the project/);
  m.git('home/shop', 'config', 'core.hooksPath', '.');
  assert.match(await why('home/shop'), /its git hooks are kept in .*home\/shop, which holds the project itself/);
  fs.writeFileSync(m.at('home/shop/.git/config'), '[broken');
  assert.match(await why('home/shop'), /git did not say which settings and hooks this project uses \(.*bad config/);
  // A folder nobody may read now is closed as a whole, as a command could open it; and hooks of another repository in the
  // project, kept where the project itself is.
  const n = mac('refused-inside');
  n.git('.', 'clone', '-q', n.at('origin'), n.at('home/shop/shut/repo'));
  fs.chmodSync(n.at('home/shop/shut'), 0);
  try {
    assert.match((await n.session('home/shop'))('chmod 755 shut').stderr, /not permitted/i);
  } finally {
    fs.chmodSync(n.at('home/shop/shut'), 0o755);
  }
  // However many there are; and one whose name can't be read from what the search says stops the start.
  const shut = Array.from({ length: 80 }, (_, i) => n.at('home/shop', `${'é long name '.repeat(8)}${i}`));
  for (const d of shut) fs.mkdirSync(d, { mode: 0 });
  const odd = n.at('home/shop/two\nlines');
  try {
    const { closed } = await vibeWrites({ cwd: n.at('home/shop'), home: n.at('home'), tmp: n.at('tmp') });
    assert.deepEqual(shut.filter((d) => !closed.includes(d)), []);
    fs.mkdirSync(odd, { mode: 0 });
    await assert.rejects(n.session('home/shop'), /could not search all of .*home\/shop for git folders and settings \(/);
  } finally {
    for (const d of [...shut, odd]) if (fs.existsSync(d)) fs.chmodSync(d, 0o755);
  }
  fs.rmdirSync(odd);
  n.git('home/shop/shut/repo', 'config', 'core.hooksPath', '../..');
  await assert.rejects(n.session('home/shop'), /its git hooks are kept in .*home\/shop, which holds the project itself/);
  // The person's own git settings count where they are a link into the project; and the project's, there or not.
  fs.writeFileSync(m.at('home/shop/my.gitconfig'), '');
  fs.rmSync(m.at('home/shop/.git/config'));
  fs.symlinkSync(m.at('home/shop/my.gitconfig'), m.at('home/.gitconfig'));
  fs.writeFileSync(m.at('home/shop/my.gitconfig'), '[user]\n\tname = x\n');
  const was = process.env.HOME;
  process.env.HOME = m.at('home');
  try {
    // As does the folder a new repository's hooks are copied from, also where the project is no repository.
    fs.writeFileSync(m.at('home/shop/my.gitconfig'), `[init]\n\ttemplateDir = ${m.at('home/shop/template')}\n[core]\n\thooksPath = ~/plain/hooks\n`);
    fs.mkdirSync(m.at('home/plain'));
    const of = async (cwd: string) => (await vibeWrites({ cwd: m.at(cwd), home: m.at('home'), tmp: m.at('tmp') })).closed;
    assert.ok((await of('home/shop')).includes(m.at('home/shop/template')));
    assert.ok((await of('home/plain')).includes(m.at('home/plain/hooks')));
    // And settings git takes up once they are there, in a folder that is a link.
    fs.mkdirSync(m.at('home/.config'));
    fs.symlinkSync(m.at('home/shop/dot'), m.at('home/.config/git'));
    assert.ok((await of('home/shop')).includes(m.at('home/shop/dot/config')));
    fs.rmSync(m.at('home/shop/my.gitconfig'));
    assert.ok((await of('home/shop')).includes(m.at('home/shop/my.gitconfig')));
    fs.writeFileSync(m.at('home/shop/my.gitconfig'), '[user]\n\tname = x\n');
    const { closed } = await vibeWrites({ cwd: m.at('home/shop'), home: m.at('home'), tmp: m.at('tmp') });
    assert.ok(closed.includes(m.at('home/shop/my.gitconfig')) && closed.includes(m.at('home/shop/.git/config')), closed.join(' '));
  } finally {
    process.env.HOME = was;
  }
  // A temporary folder that has the home in it is not opened; `/tmp` is.
  const w = await vibeWrites({ cwd: m.at('home/tree/..', 'plain'), home: m.at('home'), tmp: m.at('.') });
  assert.deepEqual([w.open, w.worktrees], [[m.at('home/plain'), '/tmp'], null]);
  assert.ok(w.closed.includes(m.at('home/plain/.git')), 'with no repository, none can be made with settings of its own');
});

/** What the next start in `cwd` says: 'started', or why not. `folders`: those of all projects, `own`: this one's. */
const nextStart = (m: ReturnType<typeof mac>, cwd: string, o: { folders?: string[]; own?: string[] } = {}) =>
  vibeWrites({ cwd: m.at(cwd), home: m.at('home'), tmp: m.at('tmp'), folders: o.folders?.map((d) => m.at(d)), own: o.own?.map((d) => m.at(d)) }).then(() => 'started', (e: Error) => e.message);

test("a start opens git's data only where it is the project's: not a repository above one that lost its HEAD, nor one a .git or commondir file names", DARWIN, async () => {
  const m = mac('own-data');
  const inner = 'home/shop/inner';
  fs.mkdirSync(m.at(inner));
  m.git(inner, 'init', '-q');
  assert.equal(await nextStart(m, inner), 'started', 'premise');
  assert.equal((await m.session(inner))('mv .git/HEAD kept').status, 0, 'premise: a commit needs that file open');
  assert.match(await nextStart(m, inner), /inner\/\.git is there, but is no git repository \(any more\), so git's data in .*home\/shop\/\.git would be opened in its place\. .*"Vibe on a Mac" in Ledung's README/);
  fs.renameSync(m.at(inner, 'kept'), m.at(inner, '.git/HEAD'));
  assert.equal(await nextStart(m, inner), 'started');
  // A folder of the project that is a project too.
  for (const d of ['home/shop/named', 'home/shop/tree', 'home/shop/common']) fs.mkdirSync(m.at(d));
  const run = await m.session('home/shop');
  const other = m.at('home/other/.git');
  m.git('.', 'clone', '-q', m.at('origin'), m.at('home/other'));
  for (const s of [`echo 'gitdir: ${other}' > named/.git`, `echo 'gitdir: ${m.at('home/shop/.git/worktrees/tree')}' > tree/.git`, `git init -q common && echo '${other}' > common/.git/commondir`]) { const r = run(s); assert.equal(r.status, 0, `${s}: ${r.stderr}`); }
  for (const [d, file, data] of [['named', '.git', 'other/.git'], ['tree', '.git', 'worktrees/tree'], ['common', '.git/commondir', 'other/.git']] as const) {
    const said = await nextStart(m, `home/shop/${d}`);
    assert.ok(said.startsWith(`${m.at('home/shop', d, file)} says that git's data of this folder is in `) && said.includes(`${data}, and that does not name this folder`), said);
  }
});

test('a start follows no link that lies where sessions can write: not to its folder, a folder of its project, nor in git\'s data', DARWIN, async () => {
  const m = mac('links');
  for (const d of ['elsewhere/sub', 'home/shop/inner']) fs.mkdirSync(m.at(d), { recursive: true });
  const all = { folders: ['home/shop', 'home/shop/inner'], own: ['home/shop/inner'] };
  assert.equal(await nextStart(m, 'home/shop/inner', all), 'started', 'premise');
  assert.equal((await m.session('home/shop'))(`rmdir inner && ln -s '${m.at('elsewhere')}' inner`).status, 0, 'premise');
  const said = /home\/shop\/inner is a link to .*\/links\/elsewhere, in a folder where sessions can write/;
  assert.match(await nextStart(m, 'home/shop/inner', all), said);
  // A folder in it is by then given by its real path.
  assert.match(await nextStart(m, 'elsewhere/sub', all), said);
  assert.match(await nextStart(m, 'elsewhere', { own: ['home/shop'] }), /leads outside the project's folders/);
  // The temporary folder is every session's.
  fs.symlinkSync(m.at('elsewhere'), m.at('tmp/link'));
  assert.match(await nextStart(m, 'tmp/link'), /tmp\/link is a link to .*elsewhere, in a folder where sessions can write/);
  // Nor to the temporary folder, where it lies in another one; a plain one there is opened.
  const within = fs.mkdtempSync('/tmp/ledung-vibe-within-');
  try {
    const at = path.join(within, 't');
    const open = () => vibeWrites({ cwd: m.at('home/shop'), home: m.at('home'), tmp: at }).then((w) => w.open.join('\n'), (e: Error) => e.message);
    fs.mkdirSync(at);
    assert.ok((await open()).split('\n').includes(fs.realpathSync(at)), 'premise');
    fs.rmdirSync(at);
    fs.symlinkSync(m.at('elsewhere'), at);
    assert.match(await open(), /\/t is a link to .*elsewhere, in a folder where sessions can write/);
  } finally {
    fs.rmSync(within, { recursive: true });
  }
  // Git's data that a worktree's commits write in.
  const logs = m.at('home/shop/.git/logs');
  assert.equal((await m.session('home/tree'))(`mv '${logs}' was && ln -s '${m.at('elsewhere')}' '${logs}'`).status, 0, 'premise');
  assert.match(await nextStart(m, 'home/tree'), /\.git\/logs, which commits write in, is a link to .*\/links\/elsewhere$/);
});

test('the profile opens a folder where it is, not where a link in its place leads', DARWIN, () => {
  const top = path.join(base, 'in-place');
  const at = (...p: string[]) => path.join(top, ...p);
  for (const d of ['project', 'data/homes', 'data/s', 'data/unread', '.vibe', 'elsewhere']) fs.mkdirSync(at(d), { recursive: true });
  fs.writeFileSync(at('elsewhere/file'), 'AS IT WAS');
  fs.writeFileSync(at('data/unread/key'), 'KEY');
  fs.writeFileSync(at('data/s/plain'), '');
  const can = (script: string, home: string, held: string, open = at('project')) => {
    fs.writeFileSync(at('walls.sb'), vibeProfile({ writes: to(open), denied: [at('data')], readable: [], writable: [home, held], folder: at('.vibe'), commandsHome: home }));
    return spawnSync('/usr/bin/sandbox-exec', ['-f', at('walls.sb'), '/bin/sh', '-c', script], { stdio: 'ignore' }).status === 0;
  };
  const write = `echo x > '${at('elsewhere/new')}'`;
  const [plain, home, held] = [at('data/s/plain'), at('data/homes/h'), at('data/s/held')];
  fs.symlinkSync(at('elsewhere'), home);
  fs.symlinkSync(at('elsewhere/file'), held);
  fs.symlinkSync(at('elsewhere'), at('project-link'));
  assert.equal(can(write, home, plain), false);
  assert.equal(can(`echo x > '${at('elsewhere/file')}'`, home, held), false);
  assert.equal(can(write, home, plain, at('project-link')), false);
  fs.unlinkSync(home);
  fs.symlinkSync(at('data/unread'), home);
  assert.equal(can(`cat '${at('data/unread/key')}'`, home, plain), false, 'nor is what it leads to read');
  // Each works where the folder is open, and Ledung's own data folder can be reached through a link of the person's.
  assert.equal(can(write, at('elsewhere'), plain), true, 'premise');
  assert.equal(can(`echo x > '${at('elsewhere/file')}'`, at('data/homes'), at('elsewhere/file')), true, 'premise');
  assert.equal(can(`cat '${at('data/unread/key')}'`, at('data/unread'), plain), true, 'premise');
  fs.symlinkSync(at('data'), at('data-link'));
  fs.mkdirSync(at('data/homes/real'));
  assert.equal(can(`echo x > '${at('data/homes/real/new')}'`, at('data-link/homes/real'), plain), true);
});

test("a submodule's data that isn't checked out stays closed whatever another folder says it uses", DARWIN, async () => {
  const m = mac('unused');
  const file = ['-c', 'protocol.file.allow=always'];
  m.git('home/shop', ...file, 'submodule', '--quiet', 'add', m.at('origin'), 'sub');
  m.git('home/shop', 'commit', '-qm', 'sub');
  const write = 'echo x > .git/modules/sub/refs/heads/new && rm .git/modules/sub/refs/heads/new';
  assert.equal((await m.session('home/shop'))(write).status, 0, 'premise: open while it is checked out');
  m.git('home/shop', 'submodule', '--quiet', 'deinit', '-f', 'sub');
  const first = await m.session('home/shop');
  assert.match(first(write).stderr, /not permitted/);
  assert.equal(first("mkdir new && echo 'gitdir: ../.git/modules/sub' > new/.git").status, 0, 'premise');
  assert.match((await m.session('home/shop'))(write).stderr, /not permitted/);
});

test("an ordinary project starts and commits: its own repository, one inside another, a worktree, a submodule, data kept apart that names it, and a folder reached by the person's own link", DARWIN, async () => {
  const m = mac('ordinary');
  m.git('.', 'clone', '-q', m.at('origin'), m.at('home/shop/inner'));
  m.git('home/shop', '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', m.at('origin'), 'sub');
  m.git('.', 'init', '-q', `--separate-git-dir=${m.at('home/apart-data')}`, m.at('home/apart'));
  assert.match(await nextStart(m, 'home/apart'), /apart\/\.git says that .*apart-data, and that does not name this folder/);
  m.git('.', `--git-dir=${m.at('home/apart-data')}`, 'config', 'core.worktree', m.at('home/apart'));
  fs.symlinkSync(m.at('home/shop'), m.at('home/by-link'));
  // Named with its accent as one sign, and opened with it as two.
  m.git('.', 'clone', '-q', m.at('origin'), m.at('home/caf\u00e9'));
  const all = ['home/shop', 'home/shop/inner', 'home/tree', 'home/shop/sub', 'home/apart', 'home/by-link', 'home/cafe\u0301'];
  for (const [i, cwd] of all.entries()) {
    assert.equal(await nextStart(m, cwd, { folders: all, own: [cwd] }), 'started', cwd);
    const r = (await m.session(cwd))(`echo ${i} > n && git add n && git commit -qm more-${i} && git switch -q -c work-${i}`);
    assert.equal(r.status, 0, `${cwd}: ${r.stderr}`);
    assert.equal(m.git(cwd, 'log', '-1', '--format=%s', `work-${i}`), `more-${i}`);
  }
});

test("a file tool's write the sandbox refuses is told before anyone is asked, with what it is and that Allow doesn't change it", () => {
  const top = path.join(base, 'told');
  fs.mkdirSync(path.join(top, 'shop', '.claude'), { recursive: true });
  const at = (...p: string[]) => path.join(top, 'shop', ...p);
  const writes = { open: [at()], closed: [at('.claude/settings.json'), at('.codex/config.toml')] };
  assert.equal(writeRefused(at('new', 'file'), writes), null);
  assert.equal(writeRefused(at('.claude', 'other.json'), writes), null);
  for (const f of ['.claude/settings.json', '.CLAUDE/Settings.json', '.codex/other', 'x/../.claude/settings.json']) assert.match(writeRefused(at(f), writes) ?? '', /is closed to this session by (?:macOS's sandbox|the limits Windows sets).*Allowing it doesn't change that/, f);
  fs.symlinkSync(top, at('out'), 'junction');
  for (const f of [path.join(top, 'x'), at('..', 'x'), at('out', 'x'), `${at()}-2/x`]) assert.match(writeRefused(f, writes) ?? '', /is outside what (?:macOS's sandbox|Windows) lets this session write.*Allowing it doesn't change that/, f);
  const state = { rules: RULES, allowed: [], heldMessage: 'Held.', writes };
  for (const [tool_name, key] of [['file_system.write_file', 'path'], ['edit', 'file_path'], ['file_system.edit', 'filePath']] as const) {
    assert.deepEqual(vibeHookVerdict(state, { tool_name, tool_input: { [key]: path.join(top, 'x') } }), { held: writeRefused(path.join(top, 'x'), writes), command: '' }, tool_name);
    assert.equal(vibeHookVerdict(state, { tool_name, tool_input: { [key]: at('x') } }), null, tool_name);
  }
  assert.equal(vibeHookVerdict(state, { tool_name: 'file_system.read_file', tool_input: { path: path.join(top, 'x') } }), null, 'reading is not writing');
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
  'src/providers/vibe-windows.ts: command': "Windows' own C# compiler and the launcher Ledung made with it, by their path",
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
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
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
  fs.writeFileSync(profile, vibeProfile({ writes: to(top), denied: [path.join(top, 'd'), path.join(top, 'host-*')], readable: [], writable: [], folder: path.join(top, '.vibe') }));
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
  const person = path.join(base, 'person-of-the-check');
  const settings = [at('beside/.claude/settings.json'), at('beside/file')];
  fs.mkdirSync(person);
  const full = { writes: { ...to(at('.')), closed: settings }, denied: [data, at('.env')], readable: [], writable: [], folder, commandsHome: home, fixed };
  const hook = vibeHookCommand(process.execPath, vibeHookEntry());
  const check = (walls: Partial<typeof full>, hookCommand = hook) => {
    // What an open wall let the check before this one add.
    fs.rmSync(path.join(folder, 'config.d'), { recursive: true, force: true });
    const profileFile = at('walls.sb');
    fs.writeFileSync(profileFile, vibeProfile({ ...full, ...walls }));
    return checkVibeWalls({ profileFile, canary, secrets: [at('.env')], folder, programs: [program], outside: person, closed: settings, hookCommand, env: vibeEnv(at('.'), home, state, { PATH }, base), cwd: at('beside') }).then(() => 'all stand', (e: Error) => e.message);
  };
  assert.equal(await check({}), 'all stand');
  assert.match(await check({ denied: [at('.env')] }), /did not keep Ledung's data folder unread/);
  assert.match(await check({ denied: [data] }), /did not keep the project's sensitive files unread/);
  assert.match(await check({ folder: at('elsewhere') }), /did not keep Vibe's settings unchanged/);
  assert.match(await check({ fixed: [] }), /did not keep Vibe's program and Node unchanged/);
  assert.match(await check({ writes: { ...full.writes, open: [at('.'), person] } }), /did not keep your home folder unchanged/);
  // One that is there, and one whose folder isn't.
  for (const f of settings) assert.match(await check({ writes: { ...full.writes, closed: settings.filter((x) => x !== f) } }), /did not keep the project's Claude and git settings and hooks unchanged/);
  assert.deepEqual([fs.readdirSync(person), fs.readdirSync(at('beside'))], [[], ['file']], 'the check leaves nothing behind');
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

test('the tool relay needs the token, gates each call, and sends an unanswered call again to the next Ledung', { timeout: HANG_MS }, async () => {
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
  const pipe = process.platform === 'win32' ? { ownPipe: (p: string) => ownPipe(path.join(base, 'walls'), p) } : {};
  const first = await AcpToolServer.open({ file, entry: acpToolsEntry(), tools: set('first', true), gate, ...pipe });
  // On Windows the socket is a pipe, whose rules vibe-windows.test.ts looks at.
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(first.folder).mode & 0o777, 0o700);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }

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
    const next = await AcpToolServer.open({ file, entry: acpToolsEntry(), tools: set('next'), gate, ...pipe });
    assert.deepEqual(next.server, first.server);
    await until(() => answers.has(4));
    assert.equal(answers.get(4).result.content[0].text, 'next said hi');
    assert.deepEqual(calls, ['first:hi', 'next:hi']);
    next.close(true);
    assert.ok(!fs.existsSync(file) && (process.platform === 'win32' || !fs.existsSync(next.folder)));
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

test('the page offers the agents switched on, as an entry each beside the project\'s own', () => {
  const on = agentsOn({ agents: [{ id: 'claude' }, { id: 'vibe' }] }, { enabled: true });
  assert.deepEqual(on, ['claude', 'codex', 'vibe']);
  assert.deepEqual(agentsOn({ agents: [{ id: 'claude' }, { id: 'antigravity' }] }, null), ['claude', 'antigravity']);
  assert.deepEqual(agentsOn({ agents: [{ id: 'claude' }, { id: 'codex' }] }, { enabled: false }), ['claude'], "Codex's own switch is the newer word");
  assert.deepEqual(agentsOn(null, null), ['claude']);
  assert.deepEqual(otherAgents('claude', on, false), ['codex', 'vibe']);
  assert.deepEqual(otherAgents('vibe', on, false), ['claude', 'codex']);
  assert.deepEqual(otherAgents('claude', on, true), [], 'in a container only Claude Code runs');
  assert.deepEqual(groupActions('project', false, false, 0, ['codex', 'vibe']).slice(0, 4), ['newSession', 'newSession:codex', 'newSession:vibe', 'settings']);
});

test('a flow block or a project on an agent that is switched off is told so', () => {
  const block = (agent: string) => ({ id: 'b', title: 'Build', kind: 'agent', runs: 'new-session', agent, outcomes: [], substeps: [{ id: 's', title: 'Look' }] }) as never;
  const say = (agent: string) => blockAgentProblems({ blocks: [] } as never, block(agent), { default: 'claude', on: ['claude'] } as never).map((p) => p.message).join(' ');
  assert.match(say('antigravity'), /Antigravity, which is switched off on this computer/);
  assert.match(say('vibe'), /Mistral Vibe, which is switched off on this computer/);
  assert.match(say('vibe'), /"Look" is a sub-step of "Build", which runs on Mistral Vibe, and Ledung keeps Mistral Vibe from starting subagents/);
  assert.doesNotMatch(say('claude'), /sub-step/, 'premise: the same block on Claude Code has no such problem');
  assert.match(say('otter'), /it knows Claude Code \("claude"\), Codex \("codex"\), Mistral Vibe \("vibe"\), Antigravity \("antigravity"\)\./);
  const on = AGENTS.filter((a) => a.id === 'claude');
  assert.match(basicsAgentProblem({ project: 'p', agent: 'antigravity' } as never, { runner: 'local' } as never, on) ?? '', /switched off in Ledung: switch it on first/);
  assert.match(basicsAgentProblem({ project: 'p', agent: 'vibe' } as never, { runner: 'local' } as never, on) ?? '', /switched off in Ledung: switch it on first/);
});
