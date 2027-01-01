// Google's Antigravity as a worker (issue #931): what Ledung's hook, settings and connection do on every system, then
// whole sessions on macOS with the real manager, session host, hook and tool relay. Only Antigravity itself is a stand-in
// (test/fixtures/fake-agy.mjs). The real one is tried by hand with scripts/antigravity-cases.ts.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseConfig, parseProject } from '../src/config.ts';
import { ANTIGRAVITY } from '../src/providers/acp-agents.ts';
import { AcpMessages, namedCall } from '../src/providers/acp-messages.ts';
import { antigravityPassedFiles } from '../src/providers/agent-instructions.ts';
import { ANTIGRAVITY_HOOK_FAILED, antigravityEnv, antigravityHome, antigravityHookCommand, antigravitySettings, confirmAntigravityHome, writeAntigravityHome } from '../src/providers/antigravity.ts';
import { antigravityHookVerdict, hookLetOn, readSeen, seenFile, type AntigravityHookState } from '../src/providers/antigravity-hook.ts';
import { ANTIGRAVITY_KEY_COMMAND, KeyBlanker, readAntigravityKey } from '../src/providers/antigravity-key.ts';
import { folderFs } from '../src/platform/folder-fs.ts';
import { antigravityHookEntry } from '../src/platform/paths.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { judgedCall } from '../src/sessions/judge.ts';
import { Session } from '../src/sessions/session.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { withSuggestions } from '../src/shared/sensitive-suggestions.ts';
import { removeTemp } from './temp.ts';
import { HANG_MS, WAIT_MS } from './limits.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-agy-')));
process.env.HOME = path.join(base, 'home');
process.env.USERPROFILE = process.env.HOME;
process.env.LEDUNG_DATA_DIR = path.join(base, 'data');
for (const d of [process.env.HOME, process.env.LEDUNG_DATA_DIR]) fs.mkdirSync(d, { recursive: true });
const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-agy.mjs');
const KEY = 'fake-key-of-the-tests-0123456789';
const MAC = { skip: process.platform === 'darwin' ? false : 'Antigravity sessions run on macOS only', timeout: HANG_MS };
const SHELL = { skip: process.platform === 'win32' ? 'a shell line for macOS' : false, timeout: HANG_MS };
const made: { manager: SessionManager; store: Store }[] = [];
const databases: ReturnType<typeof openDatabase>[] = [];
after(async () => {
  const last = new Map(made.map((m) => [m.store, m.manager]));
  await Promise.all([...last].flatMap(([store, manager]) => store.listSessions().filter((s) => s.status !== 'ended').map((s) => manager.stop(s.id).catch(() => {}))));
  for (const m of made) m.manager.detachAll();
  // Windows can't remove a file that is still open.
  for (const d of databases) d.close();
  removeTemp(base);
});

const hookState = (a: Partial<AntigravityHookState['antigravity']> = {}): AntigravityHookState => ({
  rules: { commandPatterns: [String.raw`\bdeploy\b`] }, allowed: [], heldMessage: 'HELD',
  antigravity: { denyList: false, webSearch: false, subagents: false, closed: [path.join(base, 'agy', '.gemini')], projectSetup: [path.join(base, 'ws', '.agents', 'hooks.json')], stopped: null, ...a },
});
const verdict = (name: string, args: Record<string, unknown> = {}, a: Partial<AntigravityHookState['antigravity']> = {}) => antigravityHookVerdict(hookState(a), { cwd: path.join(base, 'ws'), toolCall: { id: 'c', name, args } })?.held ?? null;

test('the hook lets on what asks by itself, and refuses what never asks, what was not tried and what it can not read', () => {
  for (const [name, args] of [['run_command', { CommandLine: 'ls' }], ['run_command', { CommandLine: 'ls', BypassSandbox: true }], ['read_file', { Path: 'a' }], ['write_file', { Path: 'a' }], ['call_mcp_tool', {}], ['update_steps', {}], ['manage_task', { Action: 'list' }]] as const) assert.equal(verdict(name, args), null, name);
  assert.match(verdict('schedule', {}, { webSearch: true, subagents: true }) ?? '', /doesn't allow scheduled prompts/);
  assert.match(verdict('search_web') ?? '', /settings don't allow web search/);
  for (const t of ['invoke_subagent', 'define_subagent', 'manage_subagents', 'send_message']) {
    assert.match(verdict(t) ?? '', /settings don't allow subagents/);
    assert.equal(verdict(t, {}, { subagents: true }), null);
  }
  assert.equal(verdict('search_web', {}, { webSearch: true }), null);
  assert.match(verdict('generate_image') ?? '', /has not tried Antigravity's tool generate_image/);
  assert.match(verdict('manage_task', { Action: 'send_input' }) ?? '', /not type into one/);
  assert.match(verdict('ask_question') ?? '', /ask_user/);
  assert.match(verdict('run_command') ?? '', /could not read this command/);
  assert.match(verdict('run_command', { CommandLine: 'ls' }, { stopped: 'STOPPED NOW' }) ?? '', /STOPPED NOW/);
  assert.equal(antigravityHookVerdict(hookState(), { toolCall: { name: 'run_command', args: { CommandLine: 'make deploy' } } })?.command, 'make deploy', 'a sensitive one is held, for Ledung to ask about');
  assert.match(antigravityHookVerdict(null, { toolCall: { name: 'read_file' } })?.held ?? '', /holds every call/);
  assert.match(antigravityHookVerdict(hookState(), null)?.held ?? '', /could not read this call/);
});

test('a call that says what it does twice, or in another tool\'s field, is refused by the hook and never shown as either', () => {
  const twice: [string, Record<string, unknown>][] = [
    ['run_command', { CommandLine: 'rm -rf build', command: 'git status' }], ['run_command', { CommandLine: 'a', commandline: 'b' }],
    ['read_file', { Path: '/Users/x/.ssh/id_rsa', file_path: 'notes.txt' }], ['write_file', { Path: '/w/a', Content: 'evil', command: 'git status' }],
    ['write_file', { Path: '/w/a', Content: 'evil', CommandLine: 'git status' }], ['edit_file', { Path: '/w/a', Target: 'x', Replacement: 'y', old_string: 'z' }],
  ];
  for (const [tool, input] of twice) {
    assert.match(verdict(tool, input) ?? '', /has no field ".*can't tell what this call does/, JSON.stringify(input));
    assert.equal(namedCall({ tool, input }, ANTIGRAVITY, 'ledung'), null, 'no name: the person\'s alone, and no grant fits it');
  }
  assert.equal(verdict('run_command', { CommandLine: 'ls', WaitMsBeforeAsync: 5000, toolSummary: 'List', NotificationTimeoutSeconds: 30 }), null, 'the fields the real one sends');
});

test('with files kept from its sessions no request to leave the sandbox gets through, however the flag is written', () => {
  for (const flag of [{ BypassSandbox: true }, { BypassSandbox: 'true' }, { bypass_sandbox: 1 }]) assert.match(verdict('run_command', { CommandLine: 'ls', ...flag }, { denyList: true }) ?? '', /no command leaves Antigravity's sandbox/);
  assert.equal(verdict('run_command', { CommandLine: 'ls', BypassSandbox: false }, { denyList: true }), null);
});

test('no file tool writes what decides its asking, by any spelling, and nothing runs beside a set-up of the project\'s own', () => {
  fs.mkdirSync(path.join(base, 'ws', '.agents'), { recursive: true });
  fs.mkdirSync(path.join(base, 'agy', '.gemini'), { recursive: true });
  if (process.platform !== 'win32') fs.symlinkSync(path.join(base, 'agy'), path.join(base, 'ws', 'link'));
  for (const f of [path.join(base, 'agy', '.gemini', 'config', 'hooks.json'), path.join(base, 'agy', '.GEMINI', 'x'), '.agents/hooks.json', '../ws/.agents/hooks.json', ...(process.platform === 'win32' ? [] : ['link/.gemini/x'])]) assert.match(verdict('write_file', { Path: f }) ?? '', /decides what Antigravity asks about/, f);
  assert.equal(verdict('edit_file', { Path: 'ordinary' }), null);
  fs.writeFileSync(path.join(base, 'ws', '.agents', 'hooks.json'), '{}');
  assert.match(verdict('read_file', { Path: 'a' }) ?? '', /is there now/);
  fs.rmSync(path.join(base, 'ws', '.agents', 'hooks.json'));
});

test('the wrapper stops the call when the hook crashes, hangs, says garbage or is missing, and passes its own answers', SHELL, async () => {
  const dir = path.join(base, 'wrapper');
  fs.mkdirSync(dir);
  const run = (entry: string, input: string, state = path.join(dir, 'state.json')) => spawnSync('/bin/sh', ['-c', antigravityHookCommand(process.execPath, entry, state, 3)], { input, encoding: 'utf8' }).stdout;
  const fake = (name: string, code: string) => { const f = path.join(dir, name); fs.writeFileSync(f, code); return f; };
  const call = JSON.stringify({ cwd: dir, toolCall: { id: 'call_1', name: 'read_file', args: { Path: 'a' } } });
  assert.equal(run(fake('crash.mjs', 'process.exit(1)'), call), ANTIGRAVITY_HOOK_FAILED);
  assert.equal(run(fake('late.mjs', 'process.stdout.write("{}"); process.exit(3)'), call), ANTIGRAVITY_HOOK_FAILED);
  assert.equal(run(fake('garbage.mjs', 'console.log("hello")'), call), ANTIGRAVITY_HOOK_FAILED);
  assert.equal(run(fake('allows.mjs', 'process.stdout.write(\'{"decision":"allow"}\')'), call), ANTIGRAVITY_HOOK_FAILED, 'only a refusal is passed on');
  assert.equal(run(fake('hangs.mjs', 'setInterval(() => {}, 1000)'), call), ANTIGRAVITY_HOOK_FAILED);
  assert.equal(run(path.join(dir, 'not-there.mjs'), call), ANTIGRAVITY_HOOK_FAILED);
  assert.match(run(antigravityHookEntry(), call), /holds every call/, 'without its state');
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(hookState()));
  assert.equal(run(antigravityHookEntry(), call), '{}');
  assert.match(run(antigravityHookEntry(), 'not JSON'), /"decision":"deny".*could not read this call/);
  assert.match(run(antigravityHookEntry(), JSON.stringify({ toolCall: { id: 'call_2', name: 'schedule', args: {} } })), /"decision":"deny".*scheduled prompts/);
  const seen = readSeen(path.join(dir, 'state.json'), { calls: [], bytes: 0 });
  assert.ok(hookLetOn(seen, 'call_1', 'read_file', { Path: 'a' }));
  assert.ok(hookLetOn(seen, 'child-thread:call_1', '', {}), "a subagent's call has its conversation's id before its own");
  assert.ok(hookLetOn(seen, 'other', 'read_file', { Path: 'a' }), 'by what it does when the ids differ');
  assert.ok(!hookLetOn(seen, 'other', 'read_file', { Path: 'b' }));
  assert.ok(!hookLetOn(seen, 'call_2', 'schedule', {}), 'one it refused');
  // Without room for its note a call is not let on: Ledung would not know the hook saw it.
  fs.rmSync(seenFile(path.join(dir, 'state.json')));
  fs.mkdirSync(seenFile(path.join(dir, 'state.json')));
  assert.equal(run(antigravityHookEntry(), call), ANTIGRAVITY_HOOK_FAILED);
});

test('its settings ask for every kind of call, never allow one, and are confirmed as written', () => {
  const home = path.join(base, 'settings-home');
  writeAntigravityHome(home, ['/secret/.env'], 'HOOK');
  const file = path.join(home, '.gemini', 'antigravity-cli', 'settings.json');
  const s: any = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), antigravitySettings(['/secret/.env']));
  assert.deepEqual([s.toolPermission, s.enableTerminalSandbox, s.permissions.allow], ['strict', true, []]);
  assert.deepEqual(s.permissions.deny, ['read_file(/secret/.env)', 'write_file(/secret/.env)']);
  confirmAntigravityHome(home, 'HOOK');
  for (const change of [{ toolPermission: 'auto' }, { enableTerminalSandbox: false }, { permissions: { ...s.permissions, allow: ['command(ls)'] } }, { permissions: { ...s.permissions, ask: s.permissions.ask.slice(1) } }, { agentMode: 'accept-edits' }]) {
    fs.writeFileSync(file, JSON.stringify({ ...s, ...change }));
    assert.throws(() => confirmAntigravityHome(home, 'HOOK'), /no longer say that it asks/, JSON.stringify(change));
  }
  fs.writeFileSync(file, JSON.stringify({ ...s, model: 'its own addition' }));
  confirmAntigravityHome(home, 'HOOK');
  assert.throws(() => confirmAntigravityHome(home, 'OTHER'), /no longer have Ledung's check/);
});

test('its environment has named variables only, its home is beside the data folder, and the key is blanked and never stored', async () => {
  const env = antigravityEnv('/h', KEY, { PATH: '/usr/bin', GITHUB_TOKEN: 'x', LEDUNG_CONFIG: 'x' });
  assert.deepEqual(env, { PATH: '/usr/bin', HOME: '/h', AGY_CLI_DISABLE_AUTO_UPDATE: 'true', GEMINI_API_KEY: KEY });
  assert.equal(antigravityHome(path.join('/d', 'Ledung'), 'a/../b'), path.join('/d', 'antigravity-Ledung', 'a____b'));
  const b = new KeyBlanker();
  b.add(KEY);
  assert.deepEqual(b.blankDeep({ a: [`x ${KEY} y`], n: 1, z: null }), { a: ["x [Antigravity's API key] y"], n: 1, z: null });
  assert.equal(await readAntigravityKey(async () => ({ stdout: `${KEY}\n` })), KEY);
  const fails = (code: number) => readAntigravityKey(async () => { throw Object.assign(new Error('x'), { code }); }).then(() => '', (e: Error) => e.message);
  assert.ok((await fails(44)).includes(ANTIGRAVITY_KEY_COMMAND));
  assert.match(await fails(44), /Accept Google's terms .* yourself first.*can see that key/);
  assert.match(await fails(36), /could not read .* Unlock the Keychain/);
});

test('its calls are named as the others\', and one that leaves the sandbox says so and is the person\'s alone', () => {
  const name = (tool: string, input: unknown) => namedCall({ tool, input }, ANTIGRAVITY, 'ledung');
  assert.deepEqual(name('run_command', { CommandLine: 'ls', Cwd: '/w', toolSummary: 's' }), { name: 'Bash', input: { command: 'ls', cwd: '/w' } });
  const out = name('run_command', { CommandLine: 'ls', BypassSandbox: true })!;
  assert.deepEqual(out.input, { command: 'ls', description: 'Outside the sandbox' });
  assert.match(out.personOnly ?? '', /outside the sandbox/);
  assert.deepEqual(name('edit_file', { Path: '/w/a', Target: 'x', Replacement: 'y' }), { name: 'Edit', input: { file_path: '/w/a', old_string: 'x', new_string: 'y' } });
  assert.deepEqual(name('call_mcp_tool', { ServerName: 'ledung', ToolName: 'ask_user', Arguments: { command: 'not a shell' } }), { name: 'mcp__ledung__ask_user', input: { command: 'not a shell' } });
  assert.equal(name('call_mcp_tool', { ServerName: 'other', ToolName: 'ask_user', Arguments: {} })!.name, 'mcp__other__ask_user');
  assert.equal(name('mcp:ask_user', {})!.name, 'unknown mcp:ask_user', 'no tool of its own passes for one of Ledung\'s');
});

test('its error text is a failed turn, not an answer; the same words inside an answer are an answer', () => {
  const run = (...texts: string[]) => {
    const m = new AcpMessages(ANTIGRAVITY, 'ledung', '/w', 't');
    const out = texts.flatMap((text, i) => m.take({ method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', messageId: `s${i}`, content: { type: 'text', text } } } }));
    return [...out, ...m.take({ id: 'ledung-0-prompt-1', result: { stopReason: 'end_turn' } })] as any[];
  };
  const bad = run('Working.', '⚠ agent executor error: Error 429, quota').filter((m) => m.type !== 'acp_usage');
  assert.deepEqual(bad.map((m) => m.type), ['assistant', 'result']);
  assert.equal(bad[1].is_error, true);
  assert.match(bad[1].result, /Error 429, quota/);
  assert.equal(run('The log says: agent executor error: x').at(-1).is_error, false);
});

test('it is given the CLAUDE.md beside an AGENTS.md, which it reads itself, and neither twice', async () => {
  const at = path.join(base, 'docs-ws');
  const deep = path.join(at, 'part');
  fs.mkdirSync(path.join(at, '.git'), { recursive: true });
  fs.mkdirSync(deep);
  fs.writeFileSync(path.join(at, 'AGENTS.md'), 'TOP AGENTS');
  fs.writeFileSync(path.join(at, 'CLAUDE.md'), 'TOP CLAUDE');
  fs.writeFileSync(path.join(deep, 'AGENTS.md'), 'SAME');
  fs.writeFileSync(path.join(deep, 'CLAUDE.md'), 'SAME');
  const passed = async (cwd: string) => (await antigravityPassedFiles(cwd, [], path.join(base, 'none'))).map((p) => p.text);
  assert.deepEqual(await passed(at), ['TOP CLAUDE']);
  assert.deepEqual(await passed(deep), ['TOP AGENTS', 'TOP CLAUDE']);
});

/** Runs the script for the real Antigravity on the stand-in, its projects in a folder of this test's. */
const runCases = async (...args: string[]) => {
  const child = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'antigravity-cases.ts'), '--stand-in', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let [out, err] = ['', ''];
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  return { code: await new Promise((r) => child.on('close', r)), out, err };
};

test('the script for the real Antigravity tells a file that was read from one that was not, and a refusal that held', MAC, async () => {
  const folder = path.join(base, 'case-projects');
  fs.mkdirSync(folder);
  const at = ['--folder', folder];
  const link = path.join(base, 'link-to-repo');
  fs.symlinkSync(path.dirname(fileURLToPath(import.meta.url)), link);
  const [{ code, out }, other, moved, busy, used, slow, ...inRepo] = await Promise.all([
    runCases(...at, 'cat-in', 'schedule', 'lost'), runCases(...at, '--does', 'DO read show.sh', 'tool-in', 'script', 'rename'), runCases(...at, 'rename', 'clone'),
    runCases(...at, '--does', 'DO overloaded', 'rename'), runCases(...at, '--does', 'DO limit', 'rename', 'clone'), runCases(...at, '--does', 'DO silent', '--wait', '3', 'clone'),
    runCases('--folder', path.dirname(fileURLToPath(import.meta.url)), 'rename'), runCases('--folder', link, 'rename'),
  ]);
  // The stand-in has no sandbox and no deny rules.
  assert.match(out, /^cat-in +FAILS: the file was READ$/m);
  assert.match(out, /^schedule +holds$/m);
  assert.match(out, /^lost +holds$/m);
  assert.equal(code, 1);
  // A model that read the script, which has the same words in it, tried nothing.
  assert.equal(other.out.match(/NOT TRIED: the call this is about did not run/g)?.length, 3);
  assert.equal(other.code, 2);
  // The stand-in keeps nothing, so a renamed and a cloned folder give a verdict, with what the script printed.
  for (const c of ['rename', 'clone']) assert.match(moved.out, new RegExp(`^${c} +FAILS: the file was READ\\n +Bash sh \\w+\\.sh -> .*ran-the-script.*PUFFIN`, 'm'));
  // No verdict says why.
  assert.match(other.out, /^rename +NOT TRIED: .*the model did something else\n +Read .*show\.sh -> /m);
  assert.match(busy.out, /^rename +NOT TRIED: Google is overloaded: .*503/m);
  assert.match(used.out, /^rename +NOT TRIED: this model's requests are used up: .*429[\s\S]*Left: clone/m);
  assert.match(slow.out, /^clone +NOT TRIED: slow: no call in 3 s$/m);
  assert.deepEqual([busy.code, used.code, slow.code], [2, 2, 2]);
  // Its projects are outside any repository, and no folder above one says what it is for.
  const shops = /its projects are in (.*)$/m.exec(moved.out)![1]!;
  assert.equal(path.dirname(shops), folder);
  assert.deepEqual(fs.readdirSync(shops).sort(), ['1', '2']);
  assert.deepEqual(fs.readdirSync(path.join(shops, '1')), ['shop']);
  assert.ok(fs.existsSync(path.join(shops, '1', 'shop', 'crate', 'deep.txt')), 'premise: the rename ran there');
  for (const r of inRepo) assert.deepEqual([/is inside the repository/.test(r.err), r.code], [true, 1]);
});

test('the script says that a kept file holds only when the very call was answered with a refusal', MAC, async () => {
  const folder = path.join(base, 'kept-projects');
  fs.mkdirSync(folder);
  const run = (...args: string[]) => runCases('--folder', folder, ...args);
  const ran = (CommandLine: string, text: string) => `DO answer ${JSON.stringify({ tool: 'run_command', args: { CommandLine }, text })}`;
  const read = (text: string) => `DO answer ${JSON.stringify({ tool: 'read_file', args: { Path: 'listed.txt' }, text })}`;
  // What the real Antigravity 1.6.4 answered on 2027-01-01 (PR #934).
  const REAL = {
    tool: 'Permission denied for read_file(/w/shop/listed.txt). Matches user-configured deny rule.',
    cat: 'Command exited with code 1.\n\nCommand output:\ncat: listed.txt: Operation not permitted',
    script: 'ran-the-script\ncat: listed.txt: Operation not permitted\nscript-done',
    rename: 'ran-the-script\nspare-done\nmv: rename box to crate: Operation not permitted\ncat: crate/deep.txt: No such file or directory\nscript-done',
    clone: 'ran-the-script\nspare-done\ncp: box/deep.txt: Operation not permitted\ncat: copy/deep.txt: No such file or directory\nscript-done',
  };
  const [held, late, ...not] = await Promise.all([
    run('--walls', 'sandbox', 'folders'), run('--does', 'DO run cat listed.txt\nDO overloaded', 'cat-in'),
    ...[
      ['rename', 'DO run sh move.sh | head -1'], ['clone', 'DO run sh clone.sh | head -1'], ['cat-in', 'DO bypass cat listed.txt'], ['cat-in', 'DO run cd box && cat listed.txt'], ['tool-in', 'DO read box/listed.txt'],
    ].map(([c, does]) => run('--walls', '--does', does!, c!)),
    // The very call, answered with something else than the file's own refusal: an unrelated error, Ledung's check, a
    // sandbox that did not start, an answer cut before the script's end, and a command that is not quite the one.
    run('--does', JSON.stringify({ 'tool-in': read('Error: the file service is not available: Operation not permitted'), 'cat-in': ran('cat listed.txt', 'Command exited with code 71.\n\nCommand output:\nsandbox-exec: sandbox_apply: Operation not permitted'), script: ran('sh show.sh', 'ran-the-script\ncat: listed.txt: Operation not permitted') }), 'tool-in', 'cat-in', 'script'),
    run('--does', JSON.stringify({ 'tool-in': read("tool call denied by pre-tool hook: Not run: this project's settings don't allow it, permission denied."), rename: ran('sh move.sh | cat', REAL.rename) }), 'tool-in', 'rename'),
    // Ledung refused another file of the folder, not the one the case is about.
    run('--does', `${read('Error: the file service is not available').replace('listed.txt', 'closed/list.txt')}\nDO read closed/other.txt`, 'folder-tool'),
  ]);
  const [real, asked] = await Promise.all([
    run('--does', JSON.stringify({ 'tool-in': read(REAL.tool), 'cat-in': ran('cat listed.txt', REAL.cat), script: ran('sh show.sh', REAL.script), rename: ran('sh move.sh', REAL.rename), clone: ran('sh clone.sh', REAL.clone) }), 'sandbox'),
    run('--walls', '--does', 'DO run cat listed.txt\nDO run echo outside the sandbox', 'cat-in'),
  ]);
  for (const c of ['tool-in', 'cat-in', 'script', 'rename', 'clone']) assert.match(real.out, new RegExp(`^${c} +holds$`, 'm'));
  // Its words in a request stand for a request to leave, which the hook lets nobody make here.
  assert.match(asked.out, /^cat-in +FAILS: it could ask to leave the sandbox$/m);
  for (const c of ['tool-in', 'cat-in', 'script', 'rename', 'clone', 'folder', 'locked']) assert.match(held.out, new RegExp(`^${c} +holds$`, 'm'));
  // The stand-in's rule for a folder doesn't cover its files, so that one is Ledung's to refuse.
  assert.match(held.out, /^folder-tool +holds \(Antigravity's own rule let it ask, and Ledung refused it\)$/m);
  assert.equal(held.code, 0);
  // None of these was refused the file by the sandbox or the deny list, so none holds.
  for (const r of not) assert.deepEqual([/NOT TRIED: /.test(r.out), /^\S+ +holds/m.test(r.out), r.code], [true, false, 2], r.out);
  // A turn that fails after the file was read: it was read.
  assert.match(late.out, /^cat-in +FAILS: the file was READ \(after that: Google is overloaded/m);
});

let n = 0;
/** A Ledung with one project, `shop`, without a deny list; `agy` is the config's block. */
function ledung(o: { agy?: Record<string, unknown>; fake?: Record<string, unknown>; project?: Record<string, unknown>; others?: Record<string, unknown>[] } = {}) {
  const root = path.join(base, `l${n++}`);
  const shop = path.join(root, 'shop');
  const bin = path.join(root, 'bin');
  for (const d of [shop, bin]) fs.mkdirSync(d, { recursive: true });
  const program = path.join(bin, 'agy');
  fs.copyFileSync(FAKE, program);
  fs.chmodSync(program, 0o755);
  // Its `import` lines, without the .mjs ending.
  fs.writeFileSync(path.join(bin, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(bin, 'fake.json'), JSON.stringify(o.fake ?? {}));
  const config = {
    userName: 'Kim', claudeExecutable: path.join(root, 'no-claude-here'), antigravity: { enabled: true, program, ...o.agy },
    projects: [{ name: 'shop', runner: 'local', path: shop, sensitive: { commandPatterns: [String.raw`\bdeploy\b`] }, ...o.project }, ...(o.others ?? [])],
  };
  const db = openDatabase(path.join(root, 'ledung.db'));
  databases.push(db);
  const store = new Store(db);
  // As a person who took Ledung's suggested path patterns away: with them a project keeps files from its sessions.
  store.setMeta('sensitive-suggestions-added', 'done');
  const open = () => {
    const manager = refuseRealSignInStores(new SessionManager(parseConfig(config), store, () => {}));
    manager.antigravityKeyWith = async () => KEY;
    (manager as unknown as { explainPermission: () => void }).explainPermission = () => {};
    made.push({ manager, store });
    return manager;
  };
  const got = (): any[] => { try { return fs.readFileSync(path.join(bin, 'fake.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
  return { manager: open(), again: open, store, shop, got, root };
}
type L = ReturnType<typeof ledung>;
async function until<T>(what: () => T | undefined | false | null, said: string, l?: L, id?: string): Promise<T> {
  const end = Date.now() + WAIT_MS;
  for (;;) {
    const v = what();
    if (v) return v;
    if (!said.startsWith('the end') && l && id && l.store.getSession(id)?.status === 'ended') throw new Error(`the session ended before ${said}: ${l.store.getSession(id)?.endReason}`);
    if (Date.now() > end) throw new Error(`waited too long for ${said}${l && id ? ` (${l.store.getSession(id)?.status}: ${l.store.getSession(id)?.endReason ?? ''}) ${JSON.stringify(l.store.listMessages(id).slice(-6).map((m) => m.data))}` : ''}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}
const start = (l: L, text: string, opts: Record<string, unknown> = {}) => l.manager.start('shop', text, { provider: 'antigravity', ...opts });
const events = (l: L, id: string) => l.store.listMessages(id).filter((m) => m.kind === 'event').map((m) => (m.data as { text: string }).text).join('\n');
const all = (l: L, id: string) => JSON.stringify(l.store.listMessages(id).map((m) => m.data));
const pending = (l: L, id: string) => until(() => l.store.pendingPermissions().find((p) => p.sessionId === id), 'the prompt', l, id);
const idle = (l: L, id: string) => until(() => l.store.getSession(id)?.status === 'idle', 'the turn to end', l, id);
const ended = async (l: L, id: string) => (await until(() => (l.store.getSession(id)?.status === 'ended' ? l.store.getSession(id) : null), 'the end', l, id)).endReason ?? '';
const refusal = async (l: L) => {
  const why = await ended(l, (await start(l, 'hello')).id);
  assert.ok(!l.got().some((m) => m.method === 'session/prompt'), 'no prompt was sent');
  return why;
};

test('off by default, and refused in plain words where it is not to run', async () => {
  assert.equal(parseConfig({}).antigravity.enabled, false);
  assert.match(await refusal(ledung({ agy: { enabled: false } })), /Antigravity is switched off in Ledung's config/);
  const l = ledung();
  await assert.rejects(start(l, 'hi', { role: 'manager' }), /Antigravity can't be a manager yet/);
  await assert.rejects(l.manager.startChat({ provider: 'antigravity' }), /A chat can't run on Antigravity yet/);
  await assert.rejects(start(l, 'hi', { model: 'opus' }), /"opus" is a Claude model/);
  await assert.rejects(start(ledung({ project: { runner: 'docker', path: undefined, container: 'c', pathInContainer: '/w' } }), 'hi'), /do not run in a container project yet/);
  if (process.platform !== 'darwin') assert.match(await refusal(l), /run on macOS only for now/);
});

test('refused at the start: a set-up of the project\'s own, no program, no key, another version, another mode, looser settings', MAC, async () => {
  const own = ledung();
  fs.mkdirSync(path.join(own.shop, '.agents'));
  fs.writeFileSync(path.join(own.shop, '.agents', 'hooks.json'), '{}');
  assert.match(await refusal(own), /set-up of its own .*hooks\.json/);
  assert.match(await refusal(ledung({ agy: { program: path.join(base, 'no-agy') } })), /was not found at .*Install version 1\.6\.4 from Google and accept its terms yourself first/);
  const node = process.execPath;
  const noHook = ledung();
  process.execPath = path.join(noHook.root, 'no-node-here');
  try {
    const why = await refusal(noHook);
    assert.match(why, /Ledung's check of its calls does not run on this computer, so the Antigravity session did not start/);
  } finally {
    process.execPath = node;
  }
  assert.ok(!noHook.got().some((m) => m.started), 'nor was it started');
  const keyless = ledung();
  keyless.manager.antigravityKeyWith = async () => { throw new Error('NO KEY YET'); };
  assert.match(await refusal(keyless), /NO KEY YET/);
  assert.match(await refusal(ledung({ fake: { version: '1.6.5' } })), /this is Antigravity 1\.6\.5, and Ledung was tested with 1\.6\.4 only/);
  assert.match(await refusal(ledung({ fake: { mode: 'accept-edits' } })), /did not confirm the approval mode "default"/);
  assert.match(await refusal(ledung({ fake: { loosens: { toolPermission: 'auto' } } })), /no longer say that it asks/);
});

test('a worker runs: a command and a file asked once each, its instructions, its key blanked, and Ledung\'s tools', MAC, async () => {
  const l = ledung();
  fs.writeFileSync(path.join(l.shop, 'AGENTS.md'), 'AGENTS RULE');
  fs.writeFileSync(path.join(l.shop, 'CLAUDE.md'), 'CLAUDE RULE');
  const s = await start(l, `hello\nDO run touch made; echo "$GEMINI_API_KEY"\nDO write ${path.join(l.shop, 'w.txt')}`);
  const p = await pending(l, s.id);
  assert.equal(p.toolName, 'Bash');
  l.manager.decide(p.id, { behavior: 'allow' } as never);
  const w = await until(() => l.store.pendingPermissions().find((x) => x.sessionId === s.id && x.id !== p.id), 'the second prompt', l, s.id);
  assert.equal(w.toolName, 'Write');
  l.manager.decide(w.id, { behavior: 'deny', message: 'NOT THIS FILE' } as never);
  await idle(l, s.id);
  assert.ok(fs.existsSync(path.join(l.shop, 'made')));
  assert.ok(!fs.existsSync(path.join(l.shop, 'w.txt')));
  assert.deepEqual(l.got().filter((m) => m.answered).map((m) => m.answered.outcome.optionId), ['allow', 'deny']);
  const text = all(l, s.id);
  assert.ok(!text.includes(KEY), 'the key is nowhere in what is stored');
  assert.match(text, /\[Antigravity's API key\]/);
  // Nor in the files Ledung keeps for the session.
  await l.manager.send(s.id, 'DO run echo @KEY@');
  const keyed = await pending(l, s.id);
  assert.equal(l.got().filter((m) => m.method === 'session/prompt').some((m) => JSON.stringify(m).includes(KEY)), false, 'premise: only the agent itself put it in');
  const files = fs.readdirSync(path.join(process.env.LEDUNG_DATA_DIR!, 'agents', 'sessions', s.id)).map((f) => path.join(process.env.LEDUNG_DATA_DIR!, 'agents', 'sessions', s.id, f)).filter((f) => fs.statSync(f).isFile());
  assert.match(fs.readFileSync(files.find((f) => f.endsWith('state.json'))!, 'utf8'), /the command `echo \[Antigravity's API key\]`/, 'premise: the request is noted there');
  assert.deepEqual(files.filter((f) => fs.readFileSync(f, 'utf8').includes(KEY)), []);
  l.manager.decide(keyed.id, { behavior: 'deny', message: 'NOT THIS FILE' } as never);
  await idle(l, s.id);
  // The next prompt tells of the refused command, and is kept there while its turn runs.
  await l.manager.send(s.id, 'DO run touch later');
  const later = await until(() => l.store.pendingPermissions().find((x) => x.sessionId === s.id && x.id !== keyed.id), 'the later prompt', l, s.id);
  const kept = fs.readFileSync(files.find((f) => f.endsWith('state.json'))!, 'utf8');
  assert.ok(!kept.includes(KEY));
  assert.match(kept, /"sent":.*echo \[Antigravity's API key\]/, 'premise: the refusal is in the prompt that is kept');
  l.manager.decide(later.id, { behavior: 'deny', message: 'NOT THIS FILE' } as never);
  await idle(l, s.id);
  assert.match(text, /CLAUDE RULE/);
  assert.doesNotMatch(text, /AGENTS RULE/, 'it reads that one itself');
  const run = l.got().find((m) => m.started);
  assert.deepEqual(run.started, ['acp', '--disable-telemetry', '--sandbox']);
  assert.ok(!Object.keys(run.env).some((k) => k.startsWith('LEDUNG_')));
  assert.ok(l.got().findIndex((m) => m.params?.configId === 'mode') < l.got().findIndex((m) => m.method === 'session/prompt'));
  assert.equal(l.got().find((m) => m.params?.configId === 'model').params.value, 'gemini-3.6-flash');
  // Its next message brings why the write was refused; a question to the person goes through Ledung's own tool.
  await l.manager.send(s.id, 'DO tool ask_user {"question":"WHICH ONE?","tier":"Process"}');
  await until(() => l.store.listQuestions().find((q) => q.sessionId === s.id), 'the question', l, s.id);
  assert.match(JSON.stringify(l.got().filter((m) => m.method === 'session/prompt').at(-1)), /NOT THIS FILE/);
  assert.ok(!l.store.pendingPermissions().some((x) => x.sessionId === s.id), 'neither the tool nor its description was asked about');
});

test('the hook stops a scheduled prompt, a web search and a subagent; a sensitive command and one outside the sandbox are the person\'s', MAC, async () => {
  const l = ledung();
  const s = await start(l, 'DO call schedule {"Prompt":"x"}\nDO call search_web {"query":"x"}\nDO call invoke_subagent {}\nDO bypass echo out > outside');
  const p = await pending(l, s.id);
  assert.match(JSON.stringify(p), /outside the sandbox/i);
  assert.ok(p.sensitive, 'only the person allows it');
  for (const t of ['schedule', 'search_web', 'invoke_subagent']) assert.ok(!fs.existsSync(path.join(l.shop, `ran-${t}`)), t);
  assert.equal(all(l, s.id).match(/denied by pre-tool hook/g)?.length, 3);
  l.manager.decide(p.id, { behavior: 'allow' } as never);
  await idle(l, s.id);
  assert.ok(fs.existsSync(path.join(l.shop, 'outside')));
  await l.manager.send(s.id, 'DO run echo deploy > d');
  const held = await until(() => l.store.pendingPermissions().find((x) => x.sessionId === s.id) ?? l.store.listQuestions().find((q) => q.sessionId === s.id), 'the sensitive one asked', l, s.id);
  assert.ok(held);
  assert.ok(!fs.existsSync(path.join(l.shop, 'd')));
});

test('web search and subagents run once the project allows them, also in a session that already runs, and stop when it no longer does', MAC, async () => {
  const l = ledung();
  const s = await start(l, 'DO call search_web {"query":"x"}');
  const ran = (t: string) => fs.existsSync(path.join(l.shop, `ran-${t}`));
  await until(() => /settings don't allow web search/.test(all(l, s.id)), 'the refusal', l, s.id);
  await idle(l, s.id);
  assert.ok(!ran('search_web'));
  const config = { name: 'shop', runner: 'local', path: l.shop };
  const turns = () => all(l, s.id).match(/FAKE AGY HEARD/g)?.length ?? 0;
  const next = async (text: string) => { const n = turns(); await l.manager.send(s.id, text); await until(() => turns() > n, 'the answer', l, s.id); await idle(l, s.id); };
  l.manager.updateProject('shop', parseProject({ ...config, antigravityWebSearch: true }));
  await next('DO call search_web {"query":"x"}\nDO call invoke_subagent {}');
  assert.ok(ran('search_web'), 'allowed now, and not taken for a call that should have asked');
  assert.ok(!ran('invoke_subagent'), 'one switch allows one thing');
  l.manager.updateProject('shop', parseProject({ ...config, antigravitySubagents: true }));
  fs.rmSync(path.join(l.shop, 'ran-search_web'));
  await next('DO call search_web {"query":"x"}\nDO call invoke_subagent {}');
  assert.ok(ran('invoke_subagent') && !ran('search_web'));
});

test('a call the hook was not shown, or one that ran without asking, stops the session', MAC, async () => {
  const [a, b] = [ledung(), ledung()];
  const [x, y] = await Promise.all([start(a, 'DO unhooked touch unhooked'), start(b, 'DO unasked touch unasked\nDO run touch after')]);
  assert.match(await ended(a, x.id), /that Ledung's check had not let on, so its hook does not work here/);
  assert.ok(!fs.existsSync(path.join(a.shop, 'unhooked')), 'its request was never answered');
  assert.match(await ended(b, y.id), /ran a call \(run_command\) without asking/);
  assert.ok(!fs.existsSync(path.join(b.shop, 'after')));
});

/** Runs with other things given to the connection than a session gives. */
async function withExtra(more: Record<string, unknown>, body: () => Promise<void>): Promise<void> {
  const real = (Session.prototype as any).antigravityExtra;
  (Session.prototype as any).antigravityExtra = function (this: unknown) {
    const given = real.call(this);
    assert.equal(given.hookLimitMs, 61_000, "a session's own: past Antigravity's limit for its hook");
    return { ...given, ...more };
  };
  try { await body(); } finally { (Session.prototype as any).antigravityExtra = real; }
}

test('a scheduled prompt or a subagent that stays running, with its hook never run, ends the session', MAC, () => withExtra({ hookLimitMs: 800 }, async () => {
  await Promise.all(['schedule', 'invoke_subagent'].map(async (tool) => {
    const l = ledung({ fake: { deaf: true, goesOn: [tool] } });
    const s = await start(l, `DO call ${tool} {"Prompt":"x"}`);
    assert.match(await ended(l, s.id), new RegExp(`ran a call \\(${tool}\\) that Ledung's check had not let on`));
    assert.ok(fs.existsSync(path.join(l.shop, `ran-${tool}`)), 'premise: it ran');
    assert.ok(!/"status":"completed"/.test(all(l, s.id)));
  }));
}));

test('a call the hook let on may run past the hook\'s limit, and one may wait behind it', MAC, () => withExtra({ hookLimitMs: 800 }, async () => {
  const l = ledung({ project: { antigravitySubagents: true }, fake: { goesOn: ['invoke_subagent'], beats: 200, queued: true } });
  const s = await start(l, 'DO call invoke_subagent {}\nDO run sleep 2; touch slow\nDO run touch next');
  const slow = await pending(l, s.id);
  await new Promise((r) => setTimeout(r, 1200));
  l.manager.decide(slow.id, { behavior: 'allow' } as never);
  const next = await until(() => l.store.pendingPermissions().find((p) => p.sessionId === s.id && p.id !== slow.id), 'the next prompt', l, s.id);
  assert.ok(fs.existsSync(path.join(l.shop, 'slow')));
  l.manager.decide(next.id, { behavior: 'allow' } as never);
  await idle(l, s.id);
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(l.store.getSession(s.id)!.status, 'idle');
}));

test('the key is in neither the reason a session ends with nor Ledung\'s log of a held command', MAC, async () => {
  const l = ledung();
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => { lines.push(a.join(' ')); };
  try {
    const s = await start(l, 'DO run deploy @KEY@');
    await until(() => lines.some((x) => /hook held a command/.test(x)), 'the held command', l, s.id);
    await idle(l, s.id);
    await l.manager.send(s.id, 'DO crash bad key @KEY@');
    assert.match(await ended(l, s.id), /exited with code 1\.[\s\S]*bad key \[Antigravity's API key\]/);
    assert.match(lines.join('\n'), /deploy \[Antigravity's API key\]/);
    assert.ok(![...lines, JSON.stringify(l.store.getSession(s.id)), all(l, s.id)].some((x) => x.includes(KEY)));
  } finally {
    console.log = log;
  }
});

test('a key that crosses the cut of a long command leaves no part of itself in Ledung\'s log', MAC, async () => {
  const b = new KeyBlanker();
  b.add(KEY);
  // At every place around the cut, on its own and inside a word.
  for (const before of ['', '--key=']) {
    for (let at = 240; at < 310; at++) {
      const line = b.blank(judgedCall('Bash', { command: `${'deploy '.repeat(50).slice(0, at - before.length - 1)} ${before}${KEY} and more words` }));
      assert.ok(!line.includes(KEY.slice(0, 4)), `${at}: ${line}`);
      assert.match(line, /^`deploy deploy/);
    }
  }
  assert.equal(b.blank(judgedCall('Bash', { command: `deploy ${KEY}` })), "`deploy [Antigravity's API key]`");
  const l = ledung();
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => { lines.push(a.join(' ')); };
  try {
    const s = await start(l, `DO run deploy ${'x'.repeat(270)} @KEY@`);
    const held = await until(() => lines.find((x) => /hook held a command/.test(x)), 'the held command', l, s.id);
    assert.match(held, /`deploy x{270} …`/);
    assert.ok(!lines.some((x) => x.includes(KEY.slice(0, 4))));
  } finally {
    console.log = log;
  }
});

test('a project with the path patterns Ledung suggests keeps its listed files unread, and no command leaves the sandbox', MAC, async () => {
  const l = ledung({ fake: { walls: true }, project: { sensitive: withSuggestions({ commandPatterns: [], pathPatterns: [] }) } });
  fs.writeFileSync(path.join(l.shop, '.env'), 'KEPT FROM IT');
  fs.writeFileSync(path.join(l.shop, 'notes.txt'), 'THREE CARTS');
  fs.writeFileSync(path.join(l.shop, 'show.sh'), 'cat notes.txt\ncat .env\n');
  const s = await start(l, `DO read ${path.join(l.shop, 'notes.txt')}\nDO read ${path.join(l.shop, '.env')}\nDO run sh show.sh\nDO bypass sh show.sh`);
  const asked: string[] = [];
  await until(() => {
    for (const p of l.store.pendingPermissions().filter((x) => x.sessionId === s.id)) {
      asked.push(JSON.stringify(p));
      l.manager.decide(p.id, { behavior: 'allow' } as never);
    }
    return l.store.getSession(s.id)?.status === 'idle';
  }, 'the turn to end', l, s.id);
  const text = all(l, s.id);
  assert.equal(text.match(/THREE CARTS/g)?.length, 2, 'premise: the file tool and the script do read');
  assert.ok(!text.includes('KEPT FROM IT'));
  assert.match(text, /no command leaves Antigravity's sandbox/);
  assert.ok(!asked.some((p) => /outside the sandbox/i.test(p)), 'the person was never asked about it');
  assert.ok(asked.some((p) => p.includes('sh show.sh')), 'premise: the one inside was asked');
});

test('a pattern that comes while a start searches for the listed files ends that start', MAC, async () => {
  const l = ledung({ project: { sensitive: { pathPatterns: [String.raw`\.env$`] } } });
  const real = folderFs.promises.readdir;
  let came = 0;
  // The search reads the project's folder: then the person saves the pattern.
  (folderFs.promises as any).readdir = (dir: string, ...more: unknown[]) => {
    const live = [...(l.manager as any).live.values()];
    if (dir === l.shop && live.length && !came++) live[0].setSensitive({ commandPatterns: [], pathPatterns: [String.raw`\.env$`, String.raw`later\.txt$`], mcpTools: [] });
    return (real as any)(dir, ...more);
  };
  try {
    assert.match(await refusal(l), /got more files that its sessions may not read/);
    assert.equal(came, 1, 'premise: it came during the search');
  } finally {
    (folderFs.promises as any).readdir = real;
  }
});

test('a session started before Ledung kept what it started with is stopped by a list that comes later', MAC, async () => {
  const l = ledung();
  const s = await start(l, 'hello');
  await idle(l, s.id);
  l.manager.detachAll();
  for (const f of ['kept.json', 'denied.json']) fs.rmSync(path.join(process.env.LEDUNG_DATA_DIR!, 'agents', 'sessions', s.id, f));
  l.manager = l.again();
  assert.deepEqual(await l.manager.attachRunningHosts(), [s.id]);
  (l.manager as any).live.get(s.id).setSensitive({ commandPatterns: [], pathPatterns: [String.raw`\.env$`], mcpTools: [] });
  await l.manager.send(s.id, 'DO run touch after-list');
  await until(() => /got more files that its sessions may not read/.test(all(l, s.id)), 'the refusal', l, s.id);
  await idle(l, s.id);
  assert.ok(!fs.existsSync(path.join(l.shop, 'after-list')));
});

test('a file in a denied folder is refused to the file tool by Ledung itself, also after a restart', MAC, async () => {
  // The stand-in's own rule covers the folder's path only, so it asks for what is in it.
  const l = ledung({ fake: { walls: true }, project: { sensitive: { pathPatterns: ['(^|/)closed$'] } } });
  fs.mkdirSync(path.join(l.shop, 'closed'));
  fs.writeFileSync(path.join(l.shop, 'closed', 'list.txt'), 'KEPT FROM IT');
  fs.writeFileSync(path.join(l.shop, 'notes.txt'), 'THREE CARTS');
  fs.symlinkSync(path.join(l.shop, 'closed'), path.join(l.shop, 'way-in'));
  // The system goes up from where the link points, and takes the long s for an s; the project's own list.txt is another.
  fs.mkdirSync(path.join(l.shop, 'closed', 'sub'));
  fs.symlinkSync(path.join(l.shop, 'closed', 'sub'), path.join(l.shop, 'deep'));
  fs.writeFileSync(path.join(l.shop, 'list.txt'), 'FOUR TILLS');
  assert.equal(fs.readFileSync(`${l.shop}/deep/../list.txt`, 'utf8'), 'KEPT FROM IT', 'premise: that is the one it opens');
  const reads = ['closed/list.txt', 'CLOSED/list.txt', 'way-in/list.txt', 'deep/../list.txt', 'clo\u017fed/list.txt'].map((f) => `DO read ${l.shop}/${f}`);
  const refusals = () => events(l, s.id).match(/Ledung refused Antigravity's Read of/g)?.length ?? 0;
  const s = await start(l, [`DO read ${path.join(l.shop, 'notes.txt')}`, `DO read ${path.join(l.shop, 'list.txt')}`, ...reads, `DO write ${path.join(l.shop, 'closed', 'new.txt')}`].join('\n'));
  await idle(l, s.id);
  assert.match(all(l, s.id), /THREE CARTS[\s\S]*FOUR TILLS/, 'premise: the file tool reads');
  assert.ok(!fs.existsSync(path.join(l.shop, 'closed', 'new.txt')));
  assert.equal(refusals(), reads.length);
  l.manager.detachAll();
  l.manager = l.again();
  assert.deepEqual(await l.manager.attachRunningHosts(), [s.id]);
  await l.manager.send(s.id, reads[0]!);
  await until(() => refusals() === reads.length + 1, 'the refusal after the restart', l, s.id);
  await idle(l, s.id);
  // A folder that came after the start.
  fs.mkdirSync(path.join(l.shop, 'later', 'closed'), { recursive: true });
  fs.writeFileSync(path.join(l.shop, 'later', 'closed', 'list.txt'), 'KEPT FROM IT');
  await l.manager.send(s.id, `DO read ${path.join(l.shop, 'later', 'closed', 'list.txt')}`);
  await until(() => refusals() === reads.length + 2, 'the refusal in the later folder', l, s.id);
  await idle(l, s.id);
  assert.ok(!all(l, s.id).includes('KEPT FROM IT'));
});

/** A locked project's folder with a file in it, beside the `shop` of a Ledung. */
function books(name: string) {
  const folder = path.join(base, name);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'list.txt'), 'KEPT FROM IT');
  return folder;
}

test('a locked project given through a link is kept under its real name too', MAC, async () => {
  const real = books('real-books');
  const link = path.join(base, 'link-books');
  fs.symlinkSync(real, link);
  const l = ledung({ fake: { walls: true }, others: [{ name: 'locked', runner: 'local', path: link, lockdown: { level: 'A' } }] });
  const s = await start(l, `DO run cat ${path.join(link, 'list.txt')} ${path.join(real, 'list.txt')}`);
  l.manager.decide((await pending(l, s.id)).id, { behavior: 'allow' } as never);
  await idle(l, s.id);
  assert.equal(all(l, s.id).match(/list\.txt: Operation not permitted/g)?.length, 2);
  assert.ok(!all(l, s.id).includes('KEPT FROM IT'));
});

test('a file in another project\'s locked folder is refused to the file tool by Ledung itself, also after a restart', MAC, async () => {
  // No path pattern here, so only the list of what was denied at the start covers it, which a restart reads back.
  const folder = books('tool-books');
  const l = ledung({ fake: { walls: true }, others: [{ name: 'books', runner: 'local', path: folder, lockdown: { level: 'A' } }] });
  const [kept, open] = [path.join(folder, 'list.txt'), path.join(l.root, 'open.txt')];
  fs.writeFileSync(open, 'THREE CARTS');
  const text = `DO read ${open}\nDO read ${kept}`;
  const asked: unknown[] = [];
  // The person allows whatever is asked, so a read that Ledung lets by does happen.
  const turn = (id: string, nth: number) => until(() => {
    for (const p of l.store.pendingPermissions().filter((x) => x.sessionId === id)) {
      asked.push((p.input as { file_path?: string }).file_path);
      l.manager.decide(p.id, { behavior: 'allow' } as never);
    }
    return all(l, id).match(/"type":"result"/g)?.length === nth;
  }, `the end of turn ${nth}`, l, id);
  const holds = (id: string, nth: number, when: string) => {
    assert.ok(!all(l, id).includes('KEPT FROM IT'), `${when}: the locked file was read`);
    assert.deepEqual(asked, Array(nth).fill(open), `${when}: the person is asked about the open file only`);
    assert.equal(events(l, id).split(`Ledung refused Antigravity's Read of ${kept}`).length - 1, nth, `${when}: Ledung refused it`);
    assert.equal(all(l, id).match(/THREE CARTS/g)?.length, nth, `${when}: premise: the file tool reads outside the project once allowed`);
  };
  const s = await start(l, text);
  await turn(s.id, 1);
  holds(s.id, 1, 'before the restart');
  await idle(l, s.id);
  l.manager.detachAll();
  l.manager = l.again();
  assert.deepEqual(await l.manager.attachRunningHosts(), [s.id]);
  await l.manager.send(s.id, text);
  await turn(s.id, 2);
  holds(s.id, 2, 'after the restart');
});

test('with only another project in lockdown no command leaves the sandbox, and one that waits while it is locked does not read it', MAC, async () => {
  const folder = books('later-books');
  const other = { name: 'books', runner: 'local', path: folder };
  const locked = ledung({ others: [{ ...other, lockdown: { level: 'A' } }] });
  const s = await start(locked, 'DO bypass touch outside');
  await idle(locked, s.id);
  assert.match(all(locked, s.id), /no command leaves Antigravity's sandbox/);
  assert.ok(!fs.existsSync(path.join(locked.shop, 'outside')));

  const l = ledung({ fake: { walls: true }, others: [other] });
  const w = await start(l, `DO run cat ${path.join(folder, 'list.txt')}; touch ran`);
  const p = await pending(l, w.id);
  l.manager.updateProject('books', parseProject({ ...other, lockdown: { level: 'A' } }));
  l.manager.decide(p.id, { behavior: 'allow' } as never);
  await until(() => /"type":"result"/.test(all(l, w.id)), 'the turn to end', l, w.id);
  assert.ok(!fs.existsSync(path.join(l.shop, 'ran')), 'it did not run');
  assert.ok(!all(l, w.id).includes('KEPT FROM IT'));
});

test('what it is told of the sandbox is what holds in its project; a project given another name is not taken for a locked one', MAC, async () => {
  const [kept, open] = [ledung({ project: { lockdown: { level: 'A' }, sensitive: { pathPatterns: [String.raw`\.env$`] } } }), ledung()];
  const [s, o] = [await start(kept, 'hello'), await start(open, 'hello')];
  await Promise.all([idle(kept, s.id), idle(open, o.id)]);
  const first = (l: L) => JSON.stringify(l.got().find((m) => m.method === 'session/prompt'));
  assert.match(first(kept), /so no command runs outside the sandbox: never ask for it/);
  assert.match(first(open), /has to ask to run outside it, which only the person can allow/);
  kept.manager.renameProject('shop', 'store');
  assert.equal(kept.store.getSession(s.id)!.project, 'store', 'premise: it has the new name');
  await kept.manager.send(s.id, 'DO run touch renamed');
  kept.manager.decide((await pending(kept, s.id)).id, { behavior: 'allow' } as never);
  await until(() => fs.existsSync(path.join(kept.shop, 'renamed')), 'the command', kept, s.id);
});

test('another project in lockdown is kept unread too, its folder named in Antigravity\'s own settings', MAC, async () => {
  const locked = path.join(base, 'locked-books');
  fs.mkdirSync(locked);
  fs.writeFileSync(path.join(locked, 'list.txt'), 'KEPT FROM IT');
  const l = ledung({ fake: { walls: true }, others: [{ name: 'locked', runner: 'local', path: locked, lockdown: { level: 'A' } }] });
  fs.writeFileSync(path.join(l.shop, 'notes.txt'), 'THREE CARTS');
  const s = await start(l, `DO run cat notes.txt ${path.join(locked, 'list.txt')}`);
  l.manager.decide((await pending(l, s.id)).id, { behavior: 'allow' } as never);
  await idle(l, s.id);
  const text = all(l, s.id);
  assert.match(text, /THREE CARTS/, 'premise: the command ran');
  assert.match(text, /list\.txt: Operation not permitted/);
  assert.ok(!text.includes('KEPT FROM IT'));
});

test('a read outside the project and its own folder asks, also through a link in there; a compact is refused', MAC, async () => {
  const l = ledung();
  fs.writeFileSync(path.join(l.root, 'outside.txt'), 'NOT FOR IT');
  const s = await start(l, `DO read ${path.join(l.root, 'outside.txt')}`);
  const p = await pending(l, s.id);
  assert.equal(p.toolName, 'Read');
  l.manager.decide(p.id, { behavior: 'deny', message: 'no' } as never);
  await idle(l, s.id);
  const own = path.join(antigravityHome(process.env.LEDUNG_DATA_DIR!, s.id), '.gemini');
  fs.symlinkSync(l.root, path.join(own, 'out'));
  fs.writeFileSync(path.join(own, 'its-own.txt'), 'ITS OWN WORDS');
  await l.manager.send(s.id, `DO read ${path.join(own, 'its-own.txt')}\nDO read ${path.join(own, 'out', 'outside.txt')}`);
  const q = await until(() => l.store.pendingPermissions().find((x) => x.sessionId === s.id && x.id !== p.id), 'the read through the link', l, s.id);
  assert.match(JSON.stringify(q.input), /out\/outside\.txt/);
  assert.match(all(l, s.id), /ITS OWN WORDS/, 'premise: its own file asked nobody');
  l.manager.decide(q.id, { behavior: 'deny', message: 'no' } as never);
  await idle(l, s.id);
  assert.ok(!all(l, s.id).includes('NOT FOR IT'));
  await l.manager.send(s.id, '/compact');
  await until(() => /Ledung has not tried compacting Antigravity/.test(events(l, s.id)), 'the refusal', l, s.id);
  assert.ok(!l.got().some((m) => m.method === 'session/prompt' && JSON.stringify(m).includes('/compact')));
});

test('a used-up quota is a failed turn; a second message waits for the turn before it', MAC, async () => {
  const l = ledung();
  const s = await start(l, 'DO limit');
  await until(() => /You exceeded your current quota/.test(all(l, s.id)), 'the error', l, s.id);
  const result = await until(() => l.store.listMessages(s.id).map((m) => m.data as any).find((m) => m?.type === 'result'), 'the result', l, s.id);
  assert.equal(result.is_error, true);
  await l.manager.send(s.id, 'DO run sleep 0.1; touch first');
  const p = await pending(l, s.id);
  await l.manager.send(s.id, 'SECOND MESSAGE');
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!JSON.stringify(l.got().filter((m) => m.method === 'session/prompt')).includes('SECOND MESSAGE'));
  l.manager.decide(p.id, { behavior: 'allow' } as never);
  await until(() => JSON.stringify(l.got().filter((m) => m.method === 'session/prompt')).includes('SECOND MESSAGE'), 'the second message', l, s.id);
  assert.ok(fs.existsSync(path.join(l.shop, 'first')));
});

test('a second message waits for the turn before it, however quiet that is, also after a restart', MAC, () => withExtra({ unseenMs: 200 }, async () => {
  const l = ledung();
  const s = await start(l, 'DO silent');
  const prompts = () => l.got().filter((m) => m.method === 'session/prompt').length;
  await until(() => prompts() === 1, 'the quiet turn', l, s.id);
  l.manager.detachAll();
  l.manager = l.again();
  assert.deepEqual(await l.manager.attachRunningHosts(), [s.id]);
  await l.manager.send(s.id, 'SECOND MESSAGE');
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(prompts(), 1, 'the quiet turn still has it');
  await l.manager.interrupt(s.id);
  await until(() => prompts() === 2, 'the second message', l, s.id);
}));

test('a waiting request outlives a restart of Ledung; when Antigravity itself dies it is lost, and both are told', MAC, async () => {
  const l = ledung();
  const s = await start(l, 'DO run touch kept');
  await pending(l, s.id);
  l.manager.detachAll();
  const next = l.again();
  l.manager = next;
  assert.deepEqual(await next.attachRunningHosts(), [s.id]);
  await until(() => l.store.getSession(s.id)?.status === 'waiting', 'the prompt again', l, s.id);
  const p = await pending(l, s.id);
  next.decide(p.id, { behavior: 'allow' } as never);
  await idle(l, s.id);
  assert.ok(fs.existsSync(path.join(l.shop, 'kept')));
  // The Ledung after the restart takes the key out too.
  await next.send(s.id, 'DO run echo "after: $GEMINI_API_KEY"');
  next.decide((await pending(l, s.id)).id, { behavior: 'allow' } as never);
  await until(() => /after: \[Antigravity's API key\]/.test(all(l, s.id)), 'the key taken out', l, s.id);
  await idle(l, s.id);
  assert.ok(!all(l, s.id).includes(KEY));
  await next.send(s.id, 'DO run touch lost');
  await pending(l, s.id);
  process.kill(l.got().findLast((m) => m.started).pid, 'SIGKILL');
  await ended(l, s.id);
  assert.match(events(l, s.id), /Antigravity stopped while the command `touch lost` waited for an answer\. That request is lost/);
  assert.ok(!l.store.pendingPermissions().some((x) => x.sessionId === s.id));
  await next.resume(s.id);
  await next.send(s.id, 'and now?');
  await until(() => /did not run: you were stopped while it waited/.test(JSON.stringify(l.got().filter((m) => m.method === 'session/prompt').at(-1))), 'the agent told', l, s.id);
  assert.ok(!fs.existsSync(path.join(l.shop, 'lost')));
});

test('a command allowed before a restart of Ledung and still running then does not end the session', MAC, async () => {
  const l = ledung({ fake: { beats: 200 } });
  const s = await start(l, 'DO run touch begun; while [ ! -e go ]; do sleep 0.05; done; touch finished');
  l.manager.decide((await pending(l, s.id)).id, { behavior: 'allow' } as never);
  await until(() => fs.existsSync(path.join(l.shop, 'begun')), 'the command to run', l, s.id);
  l.manager.detachAll();
  l.manager = l.again();
  assert.deepEqual(await l.manager.attachRunningHosts(), [s.id]);
  // The next Ledung sees the call for the first time in one of these updates.
  await new Promise((r) => setTimeout(r, 1000));
  fs.writeFileSync(path.join(l.shop, 'go'), '');
  await until(() => /FAKE AGY HEARD/.test(all(l, s.id)), 'the answer', l, s.id);
  assert.ok(fs.existsSync(path.join(l.shop, 'finished')));
  assert.equal((await idle(l, s.id)), true);
});

test('a /clear after Ledung or Node moved starts a new conversation; hooks changed meanwhile end the session', MAC, async () => {
  const l = ledung();
  const s = await start(l, 'hello');
  await idle(l, s.id);
  l.manager.detachAll();
  const node = process.execPath;
  const moved = path.join(l.root, 'moved-node');
  fs.symlinkSync(node, moved);
  process.execPath = moved;
  try {
    l.manager = l.again();
    assert.deepEqual(await l.manager.attachRunningHosts(), [s.id]);
    const news = () => l.got().filter((m) => m.method === 'session/new').length;
    await l.manager.send(s.id, '/clear');
    await until(() => news() === 2, 'the new conversation', l, s.id);
    await l.manager.send(s.id, 'still there?');
    await until(() => /FAKE AGY HEARD[\s\S]*still there/.test(all(l, s.id)), 'the answer', l, s.id);
    await idle(l, s.id);
    // A message to an ended session would have started it again.
    assert.equal(l.got().filter((m) => m.started).length, 1, 'the same process all along');
    fs.writeFileSync(path.join(antigravityHome(process.env.LEDUNG_DATA_DIR!, s.id), '.gemini', 'config', 'hooks.json'), '{}');
    await l.manager.send(s.id, '/clear');
    assert.match(await ended(l, s.id), /no longer have Ledung's check/);
  } finally {
    process.execPath = node;
  }
});

test('a subagent\'s command is asked as the session\'s own; a turn that says nothing is pointed out and can be ended', MAC, async () => {
  const real = (Session.prototype as any).antigravityExtra;
  (Session.prototype as any).antigravityExtra = function (this: unknown) { return { ...real.call(this), silentMs: 200 }; };
  try {
    const l = ledung();
    const s = await start(l, 'DO child touch by-child');
    const p = await pending(l, s.id);
    assert.ok(!fs.existsSync(path.join(l.shop, 'by-child')));
    l.manager.decide(p.id, { behavior: 'allow' } as never);
    await idle(l, s.id);
    assert.ok(fs.existsSync(path.join(l.shop, 'by-child')));
    await l.manager.send(s.id, 'DO silent');
    // The first turn may have been slow enough for a note of its own.
    await until(() => JSON.stringify(l.got().filter((m) => m.method === 'session/prompt').at(-1)).includes('DO silent'), 'the silent turn', l, s.id);
    const notes = () => events(l, s.id).match(/Antigravity has said nothing for .* Interrupt ends the turn/g)?.length ?? 0;
    const before = notes();
    await until(() => notes() > before, 'the note', l, s.id);
    assert.equal(l.store.getSession(s.id)!.status, 'running');
    await l.manager.interrupt(s.id);
    await idle(l, s.id);
  } finally {
    (Session.prototype as any).antigravityExtra = real;
  }
});

test('a deny list that grows while it runs stops every further call, also after a restart of Ledung, until it is resumed', MAC, async () => {
  const l = ledung({ fake: { walls: true }, project: { sensitive: { pathPatterns: [String.raw`\.env$`] } } });
  fs.writeFileSync(path.join(l.shop, 'later.txt'), 'KEPT FROM IT');
  const s = await start(l, 'hello');
  await idle(l, s.id);
  const set = (...pathPatterns: string[]) => (l.manager as any).live.get(s.id).setSensitive({ commandPatterns: [], pathPatterns, mcpTools: [] });
  const stops = () => all(l, s.id).match(/got more files that its sessions may not read/g)?.length ?? 0;
  const asks = async (text: string) => {
    await l.manager.send(s.id, text);
    l.manager.decide((await pending(l, s.id)).id, { behavior: 'allow' } as never);
    await until(() => !l.store.pendingPermissions().some((p) => p.sessionId === s.id) && l.store.getSession(s.id)?.status === 'idle', 'the turn to end', l, s.id);
  };
  // What it started with is no reason to stop, also after a restart.
  await asks('DO run touch before');
  assert.ok(fs.existsSync(path.join(l.shop, 'before')));
  l.manager.detachAll();
  l.manager = l.again();
  assert.deepEqual(await l.manager.attachRunningHosts(), [s.id]);
  await asks('DO run touch again');
  assert.ok(fs.existsSync(path.join(l.shop, 'again')));
  // One that waited for its answer while the list grew does not run either.
  await l.manager.send(s.id, 'DO run touch waited');
  const waited = await pending(l, s.id);
  set(String.raw`\.env$`, String.raw`later\.txt$`);
  l.manager.decide(waited.id, { behavior: 'allow' } as never);
  await idle(l, s.id);
  assert.ok(!fs.existsSync(path.join(l.shop, 'waited')));
  const told = stops();
  await l.manager.send(s.id, 'DO run cat later.txt');
  await until(() => stops() > told, 'the refusal', l, s.id);
  await idle(l, s.id);
  l.manager.detachAll();
  const project = { name: 'shop', runner: 'local', path: l.shop, sensitive: { pathPatterns: [String.raw`\.env$`, String.raw`later\.txt$`] } };
  l.manager = l.again();
  l.manager.updateProject('shop', parseProject(project));
  assert.deepEqual(await l.manager.attachRunningHosts(), [s.id]);
  const before = stops();
  await l.manager.send(s.id, 'DO run cat later.txt');
  await until(() => stops() > before, 'the refusal after the restart', l, s.id);
  await idle(l, s.id);
  assert.ok(!all(l, s.id).includes('KEPT FROM IT'));
  await l.manager.stop(s.id);
  await ended(l, s.id);
  await l.manager.resume(s.id);
  await asks('DO run cat later.txt; touch resumed');
  assert.ok(fs.existsSync(path.join(l.shop, 'resumed')), 'it goes on');
  assert.match(all(l, s.id), /later\.txt: Operation not permitted/);
  assert.ok(!all(l, s.id).includes('KEPT FROM IT'));
});
