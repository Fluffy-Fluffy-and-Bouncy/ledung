// Is Claude Code signed in (issue #333)? On start and when an account is added Ledung asks Claude Code's
// own `claude auth status`, which spends no tokens; signed out, the page's banner and a session start say
// how to sign in, and a check that can't run refuses nothing. The answers below are what Claude Code
// 2.1.304 printed on 2026-10-27: signed in with an account (exit 0), with an empty login folder (exit 1).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkContainerSignIn, checkSignIn, claudeCall, commandClaude, containerSignInHelp, readAuthStatus, sdkClaudeBinary, shQuote, psQuote, signInCommand, signInHelp, signInTerminalCommand, type RunCommand, type SignIn, type SignInContext } from '../src/accounts/signin.ts';
import { firstLine, hasSteps, readSteps, stepsText } from '../src/shared/setup-steps.ts';
import { parseConfig } from '../src/config.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const SIGNED_IN = '{\n  "loggedIn": true,\n  "authMethod": "claude.ai",\n  "apiProvider": "firstParty",\n  "subscriptionType": "max"\n}\n';
const SIGNED_OUT = '{\n  "loggedIn": false,\n  "authMethod": "none",\n  "apiProvider": "firstParty"\n}\n';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-signin-')));
// Ledung's data folder (account tokens) is the test's own.
process.env.LEDUNG_DATA_DIR = path.join(base, 'data');
fs.mkdirSync(process.env.LEDUNG_DATA_DIR, { recursive: true });
const made: SessionManager[] = [];
after(() => {
  for (const m of made) m.detachAll();
  removeTemp(base);
});

test("Claude Code's answer: signed in, signed out, and no answer", () => {
  assert.deepEqual({ ...readAuthStatus({ code: 0, stdout: SIGNED_IN }), checkedAt: 0 }, { state: 'in', method: 'claude.ai', detail: null, checkedAt: 0 });
  assert.deepEqual({ ...readAuthStatus({ code: 1, stdout: SIGNED_OUT }), checkedAt: 0 }, { state: 'out', method: null, detail: null, checkedAt: 0 });
  // An older Claude Code without the command prints its usage, not JSON: unknown, never signed out.
  assert.equal(readAuthStatus({ code: 1, stdout: "error: unknown command 'auth'" }).state, 'unknown');
  assert.equal(readAuthStatus({ code: 0, stdout: '{"apiProvider":"firstParty"}' }).state, 'unknown');
  const failed = readAuthStatus({ code: null, stdout: '', error: 'Claude Code did not answer within 15 s' });
  assert.equal(failed.state, 'unknown');
  assert.equal(failed.detail, 'Claude Code did not answer within 15 s');
});

test('the check runs auth status with the session environment, and a check that fails is unknown', async () => {
  const calls: { command: string; args: string[]; env: Record<string, string> }[] = [];
  const answer = (r: Awaited<ReturnType<RunCommand>>): RunCommand => async (command, args, env) => {
    calls.push({ command, args, env });
    return r;
  };
  const env = { CLAUDE_CONFIG_DIR: '/x' };
  assert.equal((await checkSignIn(env, { binary: '/sdk/claude', run: answer({ code: 0, stdout: SIGNED_IN }) })).state, 'in');
  assert.deepEqual(calls[0], { command: '/sdk/claude', args: ['auth', 'status', '--json'], env });
  assert.equal((await checkSignIn(env, { binary: '/sdk/claude', run: answer({ code: 1, stdout: SIGNED_OUT }) })).state, 'out');
  const timedOut = await checkSignIn(env, { binary: '/sdk/claude', run: answer({ code: null, stdout: '', error: 'Claude Code did not answer within 15 s' }) });
  assert.equal(timedOut.state, 'unknown');
  const missing = await checkSignIn(env, { binary: null, run: answer({ code: 0, stdout: SIGNED_IN }) });
  assert.equal(missing.state, 'unknown', 'no Claude Code installed for this platform');
  assert.match(missing.detail ?? '', /not installed/);
  assert.equal(calls.length, 3, 'nothing is run without a binary');
  // A session's start: its settings go before the command, which has no option of its own for them.
  const where = { cwd: '/project', settings: { apiKeyHelper: 'get-key' } };
  let ran: unknown[] = [];
  await checkSignIn(env, { binary: '/sdk/claude', where, run: async (...a) => { ran = a; return { code: 0, stdout: SIGNED_IN }; } });
  assert.deepEqual(ran, ['/sdk/claude', ['--settings', '{"apiKeyHelper":"get-key"}', 'auth', 'status', '--json'], env, 15000, '/project']);
});

test("the SDK's own Claude Code answers: an empty login folder is signed out, a token signs it in", async () => {
  const binary = sdkClaudeBinary();
  assert.ok(binary && fs.existsSync(binary), `the SDK's Claude Code is installed (${binary})`);
  // No login of the computer's reaches it: its own empty folder, and no token or key in the environment.
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(CLAUDE|ANTHROPIC)_/.test(k)) env[k] = v;
  env.CLAUDE_CONFIG_DIR = path.join(base, 'empty-login');
  fs.mkdirSync(env.CLAUDE_CONFIG_DIR);
  const out = await checkSignIn(env);
  assert.equal(out.state, 'out', JSON.stringify(out));
  const token = await checkSignIn({ ...env, CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-not-a-real-token-for-tests' });
  assert.deepEqual([token.state, token.method], ['in', 'oauth_token']);

  // A project's own settings sign its sessions in (review of #333, point 3): asked in that folder, it is
  // signed in, and so is a session given the same key in the settings Ledung passes.
  const project = path.join(base, 'helper-project');
  fs.mkdirSync(path.join(project, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(project, '.claude', 'settings.local.json'), JSON.stringify({ apiKeyHelper: 'echo sk-ant-api03-not-real' }));
  const inProject = await checkSignIn(env, { where: { cwd: project } });
  assert.deepEqual([inProject.state, inProject.method], ['in', 'api_key_helper'], JSON.stringify(inProject));
  const withSettings = await checkSignIn(env, { where: { cwd: base, settings: { apiKeyHelper: 'echo sk-ant-api03-not-real' } } });
  assert.deepEqual([withSettings.state, withSettings.method], ['in', 'api_key_helper'], JSON.stringify(withSettings));
  assert.equal((await checkSignIn(env, { where: { cwd: base } })).state, 'out', 'elsewhere, without them, it is not');
});

/** The commands of a help text's steps, in order, and its steps' words (#550: each command on a line of its own). */
function commandsOf(help: string): string[] {
  return readSteps(help).flatMap((p) => ('steps' in p ? p.steps.flatMap((s) => s.commands) : 'command' in p ? [p.command] : []));
}
function wordsOf(help: string): string[] {
  return readSteps(help).flatMap((p) => ('steps' in p ? p.steps.map((s) => s.text) : 'text' in p ? [p.text] : []));
}

test('the help says how to sign in for each kind of account, as numbered steps with each command on its own line (#550)', () => {
  const mac = { program: '/Users/you/.local/bin/claude', app: false };
  const win = { program: 'C:\\Users\\you\\.local\\bin\\claude.exe', app: false };
  // Claude Code by its full path: ~/.local/bin is often not on a terminal's PATH (#550). First into a folder whose trust
  // is harmless (Claude Code asks, with "No, exit" chosen: board thread 38), then Claude Code, then /login on its own.
  const own = signInHelp({ name: 'default', kind: 'default' }, mac, 'darwin');
  assert.deepEqual(commandsOf(own), ['mkdir -p ~/.claude && cd ~/.claude', "'/Users/you/.local/bin/claude'", '/login'], own);
  assert.match(wordsOf(own).join('\n'), /trust the folder, choose Yes[\s\S]*In Claude Code, type:[\s\S]*ANTHROPIC_API_KEY/);
  assert.match(own, /^Claude Code is not signed in on this computer\. To sign in:\n1\. Open a terminal and go to/);
  assert.deepEqual(commandsOf(signInHelp({ name: 'default', kind: 'default' }, win, 'win32')), ['cd (mkdir -Force ~\\.claude)', "& 'C:\\Users\\you\\.local\\bin\\claude.exe'", '/login']);
  // A sign-in folder's sign-in starts in that folder, in the shell's own way of setting the sign-in folder (#342).
  const home = signInHelp({ name: 'home', kind: 'folder', configDir: 'C:\\logins\\home' }, win, 'win32');
  assert.match(home, /"home".*\n1\. Open PowerShell/);
  assert.deepEqual(commandsOf(home), ["cd 'C:\\logins\\home'", "$env:CLAUDE_SECURESTORAGE_CONFIG_DIR='C:\\logins\\home'; & 'C:\\Users\\you\\.local\\bin\\claude.exe'", '/login']);
  assert.deepEqual(commandsOf(signInHelp({ name: 'home', kind: 'folder', configDir: '/logins/home' }, mac, 'darwin')), ["cd '/logins/home'", "CLAUDE_SECURESTORAGE_CONFIG_DIR='/logins/home' '/Users/you/.local/bin/claude'", '/login']);
  // No command inside a sentence, and no /login in a shell command.
  for (const help of [own, home]) {
    assert.ok(wordsOf(help).every((w) => !w.includes('`') && !w.includes('claude.exe') && !w.includes("'/")), help);
    assert.ok(commandsOf(help).filter((c) => c !== '/login').every((c) => !c.includes('/login')));
  }
  // No other way in: Ledung never points at a token, not even one of the user's own (#342).
  assert.ok(!signInHelp({ name: 'home', kind: 'folder', configDir: '/logins/home' }, mac, 'linux').includes('CLAUDE_CODE_OAUTH_TOKEN'));
  // With only the desktop app's copy, or none: how to install, and no command that would not find Claude Code (#550).
  const app = signInHelp({ name: 'home', kind: 'folder', configDir: '/logins/home' }, { program: null, app: true }, 'darwin');
  assert.match(app, /desktop app's own copy/);
  assert.deepEqual(commandsOf(app), ['curl -fsSL https://claude.ai/install.sh | bash', `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc`]);
  assert.match(wordsOf(app).at(-1)!, /Check again/);
  assert.ok(!app.includes('CLAUDE_SECURESTORAGE_CONFIG_DIR') && !app.includes('/login'));
  const none = signInHelp({ name: 'default', kind: 'default' }, { program: null, app: false }, 'win32');
  assert.match(none, /not installed.*\n1\. Open PowerShell and run the installer:/);
  assert.deepEqual(commandsOf(none), ['irm https://claude.ai/install.ps1 | iex']);
  assert.ok(!none.includes('zshrc'));
  // In a container: Claude Code's /login there, in the account's folder in the container user's home.
  const inBox = containerSignInHelp('work', { container: 'devbox', user: 'dev' }, '~/.ledung-accounts/work');
  assert.match(inBox, /"work".*inside the container "devbox"/);
  assert.deepEqual(commandsOf(inBox), ["docker exec -it -u dev devbox sh -c 'CLAUDE_SECURESTORAGE_CONFIG_DIR=$HOME/.ledung-accounts/work exec claude'", '/login']);
  assert.ok(!inBox.includes('"$HOME'), 'no double quotes in the command: PowerShell 5.1 drops them');
  // Two places' help joined are two lists of steps, each from 1.
  assert.equal(readSteps(`${home}\n${inBox}`).filter((p) => 'steps' in p).length, 2);
});

test('"Open a terminal for me" goes to the folder first, then starts Claude Code; a missing folder does not stop it (#550)', () => {
  // ~/.claude made first: a fresh install may have none, and Claude Code would start in the home folder (acceptance round 4).
  assert.equal(signInTerminalCommand(null, '/Users/you/.local/bin/claude', 'darwin'), "mkdir -p ~/.claude && cd ~/.claude; '/Users/you/.local/bin/claude'");
  assert.equal(signInTerminalCommand(null, 'C:\\c.exe', 'win32'), "cd (mkdir -Force ~\\.claude); & 'C:\\c.exe'");
  assert.equal(signInTerminalCommand('C:\\it\'s', 'C:\\c.exe', 'win32'), "cd 'C:\\it''s'; $env:CLAUDE_SECURESTORAGE_CONFIG_DIR='C:\\it''s'; & 'C:\\c.exe'");
});

test('the steps read back as written: sentences, steps and their commands, a text without steps as it is (#550)', () => {
  const text = stepsText('Intro.', [{ text: 'Do this:', command: 'run it' }, { text: 'Then type:', command: '/login' }, { text: 'Done.' }], 'After.');
  assert.equal(text, 'Intro.\n1. Do this:\n    run it\n2. Then type:\n    /login\n3. Done.\nAfter.');
  assert.deepEqual(readSteps(text), [
    { text: 'Intro.' },
    { steps: [{ text: 'Do this:', commands: ['run it'] }, { text: 'Then type:', commands: ['/login'] }, { text: 'Done.', commands: [] }] },
    { text: 'After.' },
  ]);
  assert.ok(hasSteps(text));
  assert.ok(!hasSteps('Could not start: there is no Claude Code. Install it from x.'));
  assert.deepEqual(readSteps('Could not start: The account "w" is not signed in.\n1. Go:\n    cd x'), [{ text: 'Could not start: The account "w" is not signed in.' }, { steps: [{ text: 'Go:', commands: ['cd x'] }] }]);
});

/** A stand-in Claude Code, so the texts don't depend on whether this computer (or CI's) has one installed. */
const STAND_IN = path.join(base, 'bin', 'claude');

function ledung(projects: object[] = [], claude: string | null = STAND_IN) {
  const folder = path.join(base, `project-${made.length}`);
  fs.mkdirSync(folder);
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ userName: 'Simon', projects: [{ name: 'p', runner: 'local', path: folder }, ...projects] }), new Store(openDatabase(':memory:')), () => {}));
  made.push(manager);
  const found = claude ? { kind: 'installed' as const, path: claude, version: '2.1.300' } : null;
  manager.chooseClaudeWith = async (setting) => ({ setting, required: '2.1.300', bundled: null, installed: found, program: found, problem: found ? null : 'Claude Code was not found', warning: null, canUpdate: false });
  const seen: Record<string, string>[] = [];
  const places: (SignInContext | undefined)[] = [];
  let answer: SignIn['state'] | Error = 'in';
  manager.checkSignInWith = async (env, where) => {
    seen.push(env);
    places.push(where);
    if (answer instanceof Error) throw answer;
    return { state: answer, method: answer === 'in' ? 'claude.ai' : null, detail: null, checkedAt: Date.now() };
  };
  return { manager, folder, seen, places, answer: (a: typeof answer) => { answer = a; } };
}

test('signed out: the banner says how, and a session start explains it instead of starting', async () => {
  const { manager, folder, seen, places, answer } = ledung();
  answer('out');
  await manager.checkSignIns();
  assert.ok(places.length === 1 && places[0] === undefined, "the banner's check is about the account, not a project");
  assert.deepEqual(manager.accountsEvent().signedOut?.map((s) => s.account), ['default']);
  // The Claude Code found, by its full path (#550).
  assert.ok(manager.signedOut()[0]!.help.includes(STAND_IN), manager.signedOut()[0]!.help);
  assert.deepEqual(commandsOf(manager.signedOut()[0]!.help).slice(1), [process.platform === 'win32' ? `& '${STAND_IN}'` : `'${STAND_IN}'`, '/login']);
  assert.ok(seen.every((env) => !Object.keys(env).some((k) => k.startsWith('LEDUNG_'))), "Ledung's own settings never reach the check");

  const session = await manager.start('p');
  const ended = manager.sessions().find((s) => s.id === session.id)!;
  assert.equal(ended.status, 'ended');
  assert.match(ended.endReason ?? '', /not signed in/);
  assert.ok(commandsOf(ended.endReason ?? '').includes('/login'), 'the refused start says how, as steps');
  assert.equal(places.at(-1)?.cwd, folder, "the start's check is asked in the session's folder");
  assert.deepEqual(places.at(-1)?.settings, {}, 'with the settings it gets: none here');

  // Signed in where the session runs (a project's own key): the start goes on. Its answer is the
  // project's, so the account's banner stays until Check again.
  answer('in');
  assert.equal(await manager.signInRefusal('default', { cwd: folder }), null);
  assert.deepEqual(manager.signedOut().map((s) => s.account), ['default']);
  await manager.checkSignIns();
  assert.deepEqual(manager.signedOut(), []);
});

test('signed out with no Claude Code installed: the banner and a refused start say how to install it (#550)', async () => {
  const { manager, answer } = ledung([], null);
  answer('out');
  await manager.checkSignIns();
  const help = manager.signedOut()[0]!.help;
  assert.match(help, /^Claude Code is not signed in on this computer\.\nClaude Code is not installed on this computer\. To install it:\n1\. /, help);
  assert.ok(commandsOf(help)[0]!.includes('https://claude.ai/install'), help);
  assert.ok(!help.includes('/login'), 'no command to run: there is no Claude Code to start');
  assert.equal(manager.signedOut()[0]!.terminal, undefined);
  assert.equal(manager.accountsEvent().signInCommands?.defaultCommand, null);
  const session = await manager.start('p');
  const ended = manager.sessions().find((s) => s.id === session.id)!;
  assert.equal(ended.status, 'ended');
  assert.match(ended.endReason ?? '', /not installed[\s\S]*run the installer/);
});

test("a start that would work is not refused: the project's own settings sign it in (review of #333, point 3)", async () => {
  // The real check, with no login of the computer's: an empty login folder, no token or key.
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC)_/.test(k)) delete process.env[k];
  process.env.CLAUDE_CONFIG_DIR = path.join(base, 'empty-login-2');
  fs.mkdirSync(process.env.CLAUDE_CONFIG_DIR);
  const { manager, folder } = ledung();
  manager.checkSignInWith = (env, where) => checkSignIn(env, { where });
  const plain = await manager.signInRefusal('default', { cwd: folder });
  assert.ok(plain && 'refuse' in plain && /not signed in/.test(plain.refuse), 'a plain project is refused');
  fs.mkdirSync(path.join(folder, '.claude'));
  fs.writeFileSync(path.join(folder, '.claude', 'settings.json'), JSON.stringify({ apiKeyHelper: 'echo sk-ant-api03-not-real' }));
  assert.equal(await manager.signInRefusal('default', { cwd: folder }), null, 'its own apiKeyHelper signs it in');
  fs.rmSync(path.join(folder, '.claude'), { recursive: true });
  assert.equal(await manager.signInRefusal('default', { cwd: folder, settings: { env: { ANTHROPIC_API_KEY: 'sk-ant-api03-not-real' } } }), null, 'so does a key in the settings Ledung gives it');
});

test('a check that fails refuses nothing and shows no banner: the start goes on with a warning', async () => {
  const { manager, answer } = ledung();
  answer(new Error('spawn EACCES'));
  await manager.checkSignIns();
  assert.deepEqual(manager.signedOut(), []);
  assert.deepEqual(await manager.signInRefusal('default', { cwd: base }), { warn: 'Ledung could not check that Claude Code is signed in (spawn EACCES); starting anyway.' });
  answer('unknown');
  const unsure = await manager.signInRefusal('default', { cwd: base });
  assert.ok(unsure && 'warn' in unsure, 'warned, not refused');
  assert.deepEqual(manager.signedOut(), []);
});

test("an added account is checked with its own login; the computer's own only while something uses it", async () => {
  const { manager, seen, answer } = ledung();
  answer('out');
  await manager.claudeCodeView();
  const added = manager.addAccount({ name: 'work' });
  await new Promise((r) => setImmediate(r));
  assert.equal(seen.at(-1)?.CLAUDE_SECURESTORAGE_CONFIG_DIR, added.configDir, 'checked when added, with its own sign-in folder');
  assert.equal(seen.at(-1)?.CLAUDE_CODE_OAUTH_TOKEN, undefined, 'with no token');
  assert.deepEqual(manager.signedOut().map((s) => s.account), ['work']);
  assert.match(manager.signedOut()[0]!.help, /"work" is not signed in/);
  assert.deepEqual(commandsOf(manager.signedOut()[0]!.help).at(-1), '/login');

  await manager.checkSignIns();
  assert.deepEqual(manager.signedOut().map((s) => s.account), ['default', 'work']);
  // Chats and Add project on the account, and the project moved to it: nothing uses the computer's login.
  manager.setAccountChoices({ chats: 'work', newProjects: 'work' });
  assert.deepEqual(manager.signedOut().map((s) => s.account), ['default', 'work'], 'project p still has no account');
  await manager.removeProject('p');
  assert.deepEqual(manager.signedOut().map((s) => s.account), ['work']);
});

test("a container's sign-in is asked of Claude Code in the container, about the account's folder there (#342)", async () => {
  let ran: unknown[] = [];
  const found = await checkContainerSignIn({ container: 'devbox', user: 'dev' }, '~/.ledung-accounts/work', { run: async (...a) => { ran = a; return { code: 1, stdout: SIGNED_OUT }; } });
  assert.equal(found.state, 'out');
  assert.equal(ran[0], 'docker');
  assert.deepEqual((ran[1] as string[]).slice(0, 6), ['exec', '-u', 'dev', 'devbox', 'sh', '-c']);
  // The container's own token and key are left out, so the answer is about the folder.
  assert.equal((ran[1] as string[])[6], 'CLAUDE_SECURESTORAGE_CONFIG_DIR="$HOME/.ledung-accounts/work" exec env -u ANTHROPIC_API_KEY -u CLAUDE_CODE_OAUTH_TOKEN claude auth status --json');
  const stopped = await checkContainerSignIn({ container: 'devbox' }, '/logins/work', { run: async () => ({ code: 1, stdout: '' }) });
  assert.equal(stopped.state, 'unknown', 'a stopped container refuses nothing');
});

test('a container project may use a login-folder account, and its start is refused when the folder there is signed out', async () => {
  const { manager } = ledung([{ name: 'c', runner: 'docker', container: 'devbox', pathInContainer: '/work' }]);
  manager.addAccount({ name: 'box' });
  manager.updateProject('c', { name: 'c', runner: 'docker', container: 'devbox', pathInContainer: '/work', account: 'box' } as never);
  manager.checkContainerSignInWith = async () => ({ state: 'out', method: null, detail: null, checkedAt: 0 });
  const refused = await manager.containerSignInRefusal('box', { container: 'devbox' });
  assert.ok(refused && 'refuse' in refused && /inside the container "devbox"/.test(refused.refuse), JSON.stringify(refused));
  // Signed in there; a new, empty sign-in folder is not (a Claude Code that keeps sign-ins per folder, R2-I1).
  manager.checkContainerSignInWith = async (_place, folder) => folder === null ? { state: 'out', method: null, detail: null, checkedAt: 0 } : { state: 'in', method: 'claude.ai', detail: null, checkedAt: 0 };
  assert.equal(await manager.containerSignInRefusal('box', { container: 'devbox' }), null);
});

test('sign-in commands quote paths with spaces and quotes for each shell, and start a JavaScript Claude Code with Node (#550)', () => {
  assert.equal(shQuote("/Users/Jo O'Neil/x"), `'/Users/Jo O'\\''Neil/x'`);
  assert.equal(psQuote("C:\\Users\\Jo O'Neil\\x"), "'C:\\Users\\Jo O''Neil\\x'");
  assert.equal(psQuote('C:\\$x`y'), "'C:\\$x`y'", 'nothing in single quotes is expanded');
  const mac = signInCommand('/Users/Jo Smith/Library/Application Support/Ledung/accounts/work', '/Users/Jo Smith/.local/bin/claude', 'darwin');
  assert.equal(mac, "CLAUDE_SECURESTORAGE_CONFIG_DIR='/Users/Jo Smith/Library/Application Support/Ledung/accounts/work' '/Users/Jo Smith/.local/bin/claude'");
  const win = signInCommand('C:\\Users\\Jo Smith\\AppData\\Roaming\\Ledung\\accounts\\work', 'C:\\Users\\Jo Smith\\.local\\bin\\claude.exe', 'win32');
  assert.equal(win, "$env:CLAUDE_SECURESTORAGE_CONFIG_DIR='C:\\Users\\Jo Smith\\AppData\\Roaming\\Ledung\\accounts\\work'; & 'C:\\Users\\Jo Smith\\.local\\bin\\claude.exe'");
  assert.equal(signInCommand(null, '/opt/claude', 'linux'), "'/opt/claude'", "the computer's own login: no sign-in folder");
  assert.equal(claudeCall('/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js', 'darwin'), `${shQuote(process.execPath)} '/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js'`);
  // The desktop app's copy is never what a command starts; the one found though too old still is (it signs in).
  assert.deepEqual(commandClaude({ program: { kind: 'installed', path: '/a/claude', version: '2.1.300', app: true }, installed: { kind: 'installed', path: '/a/claude', version: '2.1.300', app: true } }), { program: null, app: true });
  assert.deepEqual(commandClaude({ program: null, installed: { kind: 'installed', path: '/b/claude', version: '2.0.1' } }), { program: '/b/claude', app: false });
  assert.deepEqual(commandClaude(null), { program: null, app: false });
});

test("the first start's check and the banner: the desktop app's copy is not 'found', and a real one gets a command and a terminal (#550)", async () => {
  const { manager, answer } = ledung();
  const info = (p: string, app: boolean) => ({ kind: 'installed' as const, path: p, version: '2.1.300', ...(app ? { app: true as const } : {}) });
  const choose = (i: ReturnType<typeof info>) => async (setting: string) => ({ setting, required: '2.1.300', bundled: null, installed: i, program: i, problem: null, warning: null, canUpdate: !i.app });
  answer('out');
  manager.chooseClaudeWith = choose(info(path.join(base, 'Claude', 'claude-code', '2.1.300', 'claude'), true));
  const app = await manager.claudeCheck();
  assert.equal(app.app, true);
  assert.match(app.installHelp ?? '', /desktop app's own copy.*Install Claude Code/);
  assert.equal(app.terminal, null, 'no terminal: there is no command to run');
  assert.ok(!app.help!.includes('/login') && /Install Claude Code/.test(app.help!), app.help!);
  assert.equal(manager.accountsEvent().signInCommands?.defaultCommand, null);
  assert.equal(manager.signedOut()[0]!.terminal, undefined);

  const program = path.join(base, 'my bin', 'claude');
  manager.chooseClaudeWith = choose(info(program, false));
  const real = await manager.claudeCheck();
  assert.equal(real.app, false);
  assert.equal(real.installHelp, null);
  assert.ok(real.help!.includes(program) && real.help!.includes('/login'));
  const here = process.platform === 'darwin' || process.platform === 'win32';
  assert.equal(real.terminal, here ? 'default' : null);
  assert.equal(manager.signedOut()[0]!.terminal, here ? true : undefined);
  assert.ok(manager.accountsEvent().signInCommands!.defaultCommand!.includes(program));
});

test("a one-line place shows the help's first sentence, without the lead-in to its steps (#550)", () => {
  assert.equal(firstLine('Claude Code is not signed in on this computer. To sign in:\n1. Open a terminal:\n    cd x'), 'Claude Code is not signed in on this computer.');
  assert.equal(firstLine('exited with code 1'), 'exited with code 1');
  assert.equal(firstLine('Stopped: see Settings → Config file: here.'), 'Stopped: see Settings → Config file: here.');
});
