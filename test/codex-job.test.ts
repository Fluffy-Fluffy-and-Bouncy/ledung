// codex_job (issue #573, Phase 1 of #56): one bounded, read-only job handed to OpenAI's Codex. Most tests run a
// stand-in Codex (fixtures/fake-codex.mjs) that notes how Ledung started it. The last two drive the real Codex
// program when CODEX_TEST_PROGRAM names one (its sandbox needs no sign-in), and a real job when CODEX_TEST_HOME
// also names a signed-in Codex folder; without them they are skipped (CI has no Codex).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CANARY_TEXT, canaryFile, codexDenied, codexEnv, DENIED_MARK, sandboxHolds, codexRefusal, execArgs, findCodex, profileArgs, readEvents, runCodexJob, runCodexJudge, type CodexSettings,
} from '../src/runners/codex-job.ts';
import { ledungToolServer, LEDUNG_TOOLS, type ToolHandlers } from '../src/sessions/tools.ts';
import { parseConfig } from '../src/config.ts';
import { Store } from '../src/store/store.ts';
import { openDatabase } from '../src/store/database.ts';
import { UsageQueries } from '../src/usage/queries.ts';
import { CODEX_ACCOUNT } from '../src/usage/recorder.ts';
import { ACCOUNT_NAME } from '../src/accounts/store.ts';
import { HANG_MS } from './limits.ts';
import { Session } from '../src/sessions/session.ts';
import { userDataDir } from '../src/platform/paths.ts';
import { localSecretsDir, oldLocalSecretsDir } from '../src/secrets/runtime.ts';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-codex.mjs');

function scratch() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-'));
  const folder = path.join(base, 'project');
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(folder);
  fs.mkdirSync(dataDir);
  return { base, folder, dataDir, log: path.join(base, 'calls.jsonl') };
}

type Call = { args: string[]; env: Record<string, string>; cwd: string; input: string };
const calls = (log: string): Call[] => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Call) : []);
const settings = (o: Partial<CodexSettings> = {}): CodexSettings => ({ enabled: true, program: FAKE, timeoutMinutes: 1, ...o });

test('a job runs in the session folder, read-only, with no approvals, and returns the last answer (#573)', async () => {
  const s = scratch();
  const r = await runCodexJob({
    settings: settings({ model: 'gpt-6-luna' }), cwd: s.folder, prompt: 'Review the diff.', denied: [s.dataDir, '/elsewhere'], dataDir: s.dataDir,
    outputSchema: { type: 'object', properties: { verdict: { type: 'string' } } },
    baseEnv: { PATH: process.env.PATH, FAKE_CODEX_LOG: s.log },
  });
  assert.equal(r.answer, 'ANSWER');
  assert.equal(r.threadId, 'thread-fake-1');
  assert.deepEqual(r.usage, { input: 15380, cachedInput: 11392, output: 5, reasoning: 2 });
  const exec = calls(s.log).find((c) => c.args[0] === 'exec')!;
  assert.equal(exec.input, 'Review the diff.');
  assert.equal(fs.realpathSync(exec.cwd), fs.realpathSync(s.folder));
  const a = exec.args;
  assert.equal(a[a.indexOf('--cd') + 1], s.folder);
  for (const flag of ['--json', '--ephemeral', '--ignore-user-config', '--ignore-rules']) assert.ok(a.includes(flag), flag);
  assert.ok(a.includes('approval_policy="never"'));
  assert.ok(!a.includes('--sandbox') && !a.some((x) => x.includes('danger')), 'a profile, never a sandbox mode');
  assert.ok(a.includes('default_permissions="ledung_job"'));
  const profile = a.find((x) => x.startsWith('permissions.ledung_job.filesystem='))!;
  // The whole disk is `/`, on Windows Codex's `:root`, which it takes there (#626).
  const root = process.platform === 'win32' ? ':root' : '/';
  assert.equal(profile, `permissions.ledung_job.filesystem={"${root}"="read",${JSON.stringify(s.dataDir)}="deny","/elsewhere"="deny"}`);
  assert.equal(a[a.indexOf('--model') + 1], 'gpt-6-luna');
  assert.equal(a.at(-1), '-', 'the prompt comes on standard input');
  // The schema file is written for the job and removed after it.
  const schema = a[a.indexOf('--output-schema') + 1]!;
  assert.ok(path.isAbsolute(schema));
  assert.equal(fs.existsSync(schema), false);
});

test('the Codex process gets no LEDUNG_* or ELECTRON_* variable, and the configured sign-in folder (#573)', async () => {
  const s = scratch();
  await runCodexJob({
    settings: settings({ home: path.join(s.base, 'codex-home') }), cwd: s.folder, prompt: 'p', denied: [s.dataDir], dataDir: s.dataDir,
    baseEnv: { PATH: process.env.PATH, FAKE_CODEX_LOG: s.log, LEDUNG_CONFIG: 'real.json', LEDUNG_DATA_DIR: 'real-data', ELECTRON_RUN_AS_NODE: '1', KEEP_ME: 'yes' },
  });
  const all = calls(s.log);
  assert.deepEqual(all.map((c) => c.args[0]), ['login', 'sandbox', 'exec']);
  for (const c of all) {
    assert.deepEqual(Object.keys(c.env).filter((k) => k.startsWith('LEDUNG_') || k.startsWith('ELECTRON_')), [], c.args[0]);
    // The positive branch: what isn't Ledung's passes, and the sign-in folder is set.
    assert.equal(c.env.KEEP_ME, 'yes');
    assert.equal(c.env.CODEX_HOME, path.join(s.base, 'codex-home'));
  }
  assert.deepEqual(codexEnv({ LEDUNG_X: '1', PATH: 'p' }), { PATH: 'p' });
  assert.deepEqual(codexEnv({ PATH: 'p' }, '/h'), { PATH: 'p', CODEX_HOME: '/h' });
});

test('refused when off, in lockdown level B and in a container project; allowed otherwise (#573)', () => {
  assert.equal(codexRefusal({ enabled: true, runner: 'local', lockdownB: false }), null);
  assert.match(codexRefusal({ enabled: false, runner: 'local', lockdownB: false })!, /switched off.*"codex": \{"enabled": true\}/);
  assert.match(codexRefusal({ enabled: true, runner: 'local', lockdownB: true })!, /lockdown level B/);
  assert.match(codexRefusal({ enabled: true, runner: 'docker', lockdownB: false })!, /container project/);
});

test('refused, saying how to sign in, when Codex is missing or not signed in; nothing runs (#573)', async () => {
  const s = scratch();
  const missing = path.join(s.base, 'no-codex');
  await assert.rejects(
    runCodexJob({ settings: settings({ program: missing }), cwd: s.folder, prompt: 'p', denied: [], dataDir: s.dataDir }),
    (e: Error) => e.message.includes(`not found at ${missing}`) && /login --device-auth/.test(e.message) && /Nothing was run/.test(e.message),
  );
  assert.equal(findCodex(undefined, { PATH: s.base }), null, 'not on an empty PATH');
  await assert.rejects(
    runCodexJob({ settings: settings({ home: '/x/home' }), cwd: s.folder, prompt: 'p', denied: [], dataDir: s.dataDir, baseEnv: { PATH: process.env.PATH, FAKE_CODEX_LOG: s.log, FAKE_CODEX_MODE: 'signed-out' } }),
    (e: Error) => /not signed in \(sign-in folder \/x\/home\)/.test(e.message) && e.message.includes('CODEX_HOME="/x/home"') && /login --device-auth/.test(e.message),
  );
  assert.deepEqual(calls(s.log).map((c) => c.args[0]), ['login'], 'no job after a failed sign-in check');
});

test("refused when this computer's sandbox lets Codex read Ledung's data folder (#573)", async () => {
  const s = scratch();
  await assert.rejects(
    runCodexJob({ settings: settings(), cwd: s.folder, prompt: 'p', denied: [s.dataDir], dataDir: s.dataDir, baseEnv: { PATH: process.env.PATH, FAKE_CODEX_LOG: s.log, FAKE_CODEX_MODE: 'leaky' } }),
    /did not keep Ledung's data folder unread/,
  );
  assert.deepEqual(calls(s.log).map((c) => c.args[0]), ['login', 'sandbox'], 'no job');
  // The check reads the canary in the data folder, under the job's own profile. The path sits in the check's
  // script as a JS string, so it is matched quoted: on Windows its backslashes are escaped there (CI, #573).
  const check = calls(s.log)[1]!.args;
  assert.ok(check.join(' ').includes(JSON.stringify(path.join(s.dataDir, 'codex-canary'))));
  assert.equal(fs.readFileSync(canaryFile(s.dataDir), 'utf8').trim(), CANARY_TEXT);
  assert.deepEqual(check.slice(check.indexOf('-P'), check.indexOf('-P') + 2), ['-P', 'ledung_job']);
});

test("refused when Codex's sandbox ran nothing, e.g. a Codex that takes other arguments (#573, self-check finding 1)", async () => {
  const s = scratch();
  await assert.rejects(
    runCodexJob({ settings: settings(), cwd: s.folder, prompt: 'p', denied: [s.dataDir], dataDir: s.dataDir, baseEnv: { PATH: process.env.PATH, FAKE_CODEX_LOG: s.log, FAKE_CODEX_MODE: 'broken' } }),
    /did not keep Ledung's data folder unread/,
  );
  assert.deepEqual(calls(s.log).map((c) => c.args[0]), ['login', 'sandbox'], 'no job');
  // Only a permission refusal counts: another error code, or none, does not.
  assert.ok(DENIED_MARK.test('denied:EPERM\n') && DENIED_MARK.test('denied:EACCES\n'));
  assert.ok(!DENIED_MARK.test('denied:ENOENT\n') && !DENIED_MARK.test("error: unexpected argument '-P' found\n"));
});

test('a call stopped before Codex starts never starts the job (#573, self-check finding 3)', async () => {
  const s = scratch();
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(
    runCodexJob({ settings: settings(), cwd: s.folder, prompt: 'p', denied: [s.dataDir], dataDir: s.dataDir, signal: stop.signal, baseEnv: { PATH: process.env.PATH, FAKE_CODEX_LOG: s.log } }),
    /stopped before it started/,
  );
  assert.ok(!calls(s.log).some((c) => c.args[0] === 'exec'), 'no job');
  // The positive branch: the same call, not stopped, runs the job.
  await runCodexJob({ settings: settings(), cwd: s.folder, prompt: 'p', denied: [s.dataDir], dataDir: s.dataDir, baseEnv: { PATH: process.env.PATH, FAKE_CODEX_LOG: s.log } });
  assert.ok(calls(s.log).some((c) => c.args[0] === 'exec'));
});

test('a failed job says why, and keeps the tokens it used (#573)', async () => {
  const s = scratch();
  await assert.rejects(
    runCodexJob({ settings: settings(), cwd: s.folder, prompt: 'p', denied: [], dataDir: s.dataDir, baseEnv: { PATH: process.env.PATH, FAKE_CODEX_MODE: 'fail' } }),
    (e: Error & { usage?: unknown }) => /The Codex job failed: model overloaded/.test(e.message) && JSON.stringify(e.usage) === JSON.stringify({ input: 900, cachedInput: 100, output: 7, reasoning: 0 }),
  );
});

test("codex exec's events: the last agent message, the thread, the usage; other lines skipped (#573)", () => {
  const out = [
    'Reading prompt from stdin...',
    '{"type":"thread.started","thread_id":"t-1"}',
    '{"type":"item.completed","item":{"id":"i0","type":"reasoning","text":"thinking"}}',
    '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"{\\"verdict\\":\\"ok\\"}"}}',
    '{"type":"turn.completed","usage":{"input_tokens":20,"cached_input_tokens":5,"output_tokens":3}}',
  ].join('\n');
  assert.deepEqual(readEvents(out), { answer: '{"verdict":"ok"}', threadId: 't-1', usage: { input: 20, cachedInput: 5, output: 3, reasoning: 0 }, error: null });
  assert.equal(readEvents('{"type":"error","message":"stream disconnected"}').error, 'stream disconnected');
});

test('the profile quotes paths as TOML strings, Windows ones too (#573)', () => {
  // macOS's root; Windows' own (`:root`, #626) is tested in codex-windows.test.ts.
  const args = profileArgs(['C:\\Users\\me\\Ledung', 'C:\\Users\\me\\Ledung'], 'darwin');
  assert.equal(args[1], 'permissions.ledung_job.filesystem={"/"="read","C:\\\\Users\\\\me\\\\Ledung"="deny"}');
  assert.ok(!execArgs({ cwd: '/p', denied: [] }).includes('--output-schema'));
});

test('codex_job exists only for a session given it, runs without a prompt, and returns the answer or the refusal (#573)', async () => {
  const base: ToolHandlers = { userName: 'Simon', role: 'session', asksWhom: 'Simon', ask: () => { throw new Error('not called'); }, withdraw: () => '' };
  type Tools = Record<string, { description?: string; handler(i: unknown, extra?: unknown): Promise<{ content: { text: string }[]; isError?: boolean }> }>;
  const tools = (h: ToolHandlers) => (ledungToolServer(h).instance as unknown as { _registeredTools: Tools })._registeredTools;
  assert.equal(tools(base).codex_job, undefined);
  const seen: unknown[] = [];
  const on = tools({ ...base, codex: { run: async (a) => { seen.push(a); return 'the answer'; } } });
  assert.ok(on.codex_job, 'present when given');
  assert.ok(LEDUNG_TOOLS.includes('mcp__ledung__codex_job'));
  const ok = await on.codex_job!.handler({ prompt: 'Summarise README.md', output_schema: { type: 'object' } });
  assert.deepEqual(seen, [{ prompt: 'Summarise README.md', outputSchema: { type: 'object' } }]);
  assert.equal(ok.content[0]!.text, 'the answer');
  const refused = await tools({ ...base, codex: { run: async () => { throw new Error('Codex is not signed in.'); } } }).codex_job!.handler({ prompt: 'x' });
  assert.equal(refused.isError, true);
  assert.equal(refused.content[0]!.text, 'Codex is not signed in.');
});

test('Codex jobs are off unless the config turns them on (#573)', () => {
  assert.equal(parseConfig({}).codex.enabled, false);
  assert.equal(parseConfig({ codex: { enabled: true } }).codex.enabled, true);
  assert.throws(() => parseConfig({ codex: { enabled: true, program: 'codex' } }), /full path to Codex/);
});

test("a Codex job's usage shows against its session, marked as Codex, on an account no Claude account can have (#573)", () => {
  const store = new Store(openDatabase(':memory:'));
  store.createSession({ id: 's1', project: 'p', runner: 'local', title: 'Review', parentId: null, permissionMode: 'auto' });
  const facts = { sessionId: 's1', project: 'p', role: 'session' as const, team: null, branch: null, subagent: null, trigger: 'user' as const, machine: 'm', thinking: null, cost: null, cacheWrite: 0 };
  store.addUsage({ ...facts, messageId: 'msg-1', at: 1, model: 'claude-haiku-5-5', input: 10, cacheRead: 0, output: 1 });
  store.addUsage({ ...facts, messageId: 'codex:t-1', at: 2, model: 'codex/gpt-6-luna', input: 3988, cacheRead: 11392, output: 5, account: CODEX_ACCOUNT, kind: 'codex' });
  const calls = new UsageQueries(store.database).session('s1').calls;
  assert.deepEqual(calls.map((c) => [c.model, c.codex ?? false]), [['haiku-5-5', false], ['codex/gpt-6-luna', true]]);
  assert.equal(ACCOUNT_NAME.test(CODEX_ACCOUNT), false);
  assert.equal(ACCOUNT_NAME.test('codex'), true, 'the plain word could be a Claude account');
});

test("a job is kept from the data folder, the files of locked secrets and other projects' locked folders (#573, code review finding 1)", () => {
  const s = scratch();
  const denied = codexDenied(s.dataDir, ['/projects/locked']);
  // The positive branch: what a Claude session's sandbox denies is there too.
  assert.ok(denied.includes(s.dataDir));
  assert.ok(denied.includes('/projects/locked'));
  assert.ok(denied.includes(localSecretsDir(s.dataDir)), 'the files of locked secrets');
  assert.ok(denied.includes(oldLocalSecretsDir(s.dataDir)), 'and where they were before #337');
  assert.ok(!localSecretsDir(s.dataDir).startsWith(s.dataDir + path.sep), 'outside the data folder, so the data folder alone would not cover them');
});

/**
 * Starts a Session as Ledung does, with Codex jobs on and a stand-in query that keeps the options, and calls codex_job
 * through the tool server the session gave Claude Code: the wiring a call really goes through (test review finding 1).
 */
async function callThroughSession(o: { airgap: boolean; kind: 'local' | 'docker'; folder: string; log: string }) {
  const store = new Store(openDatabase(':memory:'));
  const info = store.createSession({ id: 's', project: 'p', runner: o.kind, title: 'S', parentId: null, permissionMode: 'default', role: 'session' });
  let given: { mcpServers?: Record<string, { instance?: unknown }> } | null = null;
  const stream = { close: () => {}, accountInfo: async () => ({}), [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<unknown>>(() => {}) }) };
  const session = new Session({
    info, store, publish: () => {}, userName: 'Simon',
    management: { managerOf: () => null, questionTiers: () => [] } as never,
    runner: { kind: o.kind, cwd: o.folder, prepare: async () => {}, claudeVersion: async () => '2.1.304', currentBranch: async () => null } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    query: ((q: { options: typeof given }) => { given = q.options; return stream; }) as never,
    airgap: o.airgap ? { network: [], folders: [], sandbox: false } : null,
    codex: { settings: () => settings(), lockedFolders: () => [] },
  });
  await session.start();
  const tools = ((given!.mcpServers!.ledung!.instance) as { _registeredTools: Record<string, { handler(i: unknown): Promise<{ content: { text: string }[]; isError?: boolean }> }> })._registeredTools;
  const was = process.env.FAKE_CODEX_LOG;
  process.env.FAKE_CODEX_LOG = o.log;
  try {
    return await tools.codex_job!.handler({ prompt: 'Read notes.txt' });
  } finally {
    if (was === undefined) delete process.env.FAKE_CODEX_LOG;
    else process.env.FAKE_CODEX_LOG = was;
    await session.stop('Test done.', { quiet: true }).catch(() => {});
  }
}

test('through a real Session: refused in lockdown level B and in a container project, answered otherwise (#573, test review finding 1)', async () => {
  const s = scratch();
  const levelB = await callThroughSession({ airgap: true, kind: 'local', folder: s.folder, log: s.log });
  assert.equal(levelB.isError, true);
  assert.match(levelB.content[0]!.text, /lockdown level B/);
  const container = await callThroughSession({ airgap: false, kind: 'docker', folder: s.folder, log: s.log });
  assert.equal(container.isError, true);
  assert.match(container.content[0]!.text, /container project/);
  assert.deepEqual(calls(s.log), [], 'Codex never ran for either');
  // The positive branch: the same session, local and not level B, reaches the job and gets its answer.
  const local = await callThroughSession({ airgap: false, kind: 'local', folder: s.folder, log: s.log });
  assert.equal(local.isError, undefined);
  assert.equal(local.content[0]!.text, 'ANSWER');
  assert.deepEqual(calls(s.log).map((c) => c.args[0]), ['login', 'sandbox', 'exec']);
  // The deny list the session hands Codex: its data folder and the files of locked secrets, in the sandbox check and
  // the job alike (test review round 2: without this, a session denying the data folder alone passed).
  const dataDir = userDataDir();
  for (const c of calls(s.log).filter((x) => x.args[0] !== 'login')) {
    const profile = c.args.find((a) => a.startsWith('permissions.ledung_job.filesystem='))!;
    for (const d of [dataDir, localSecretsDir(dataDir), oldLocalSecretsDir(dataDir)]) assert.ok(profile.includes(`${JSON.stringify(d)}="deny"`), `${c.args[0]} denies ${d}`);
  }
});

// --- The real Codex: its sandbox (no sign-in needed) and a real job (signed in) ---------------------------------

const REAL = process.env.CODEX_TEST_PROGRAM;
const REAL_HOME = process.env.CODEX_TEST_HOME;

/** A command under the real Codex sandbox with the job's profile and these denied paths, in `folder`. */
const realSandboxed = (folder: string, deny: string[], code: string) => spawnSync(REAL!, ['sandbox', '--cd', folder, ...profileArgs(deny), '-P', 'ledung_job', '--', process.execPath, '-e', code], { cwd: folder, encoding: 'utf8', env: codexEnv(process.env, REAL_HOME) });

test("the real Codex sandbox under the job's profile: reads the folder, not the denied ones; no writes (#573)", { skip: !REAL && 'set CODEX_TEST_PROGRAM to a Codex program' }, async () => {
  const s = scratch();
  fs.writeFileSync(path.join(s.folder, 'a.txt'), 'hello');
  const canary = canaryFile(s.dataDir);
  // The hosts' sockets are denied by a glob, as boundary.ts writes them (`<socket folder>/ledung-host-*`): the same
  // form in a scratch folder, so the test never touches the real sockets (self-check finding 2).
  const hostLike = path.join(s.base, 'ledung-host-probe');
  fs.writeFileSync(hostLike, 'host-secret');
  // The job's own deny list, for a scratch data folder, whose files of locked secrets sit beside it in the scratch.
  const deny = [...codexDenied(s.dataDir, []), path.join(s.base, 'ledung-host-*')];
  const sandboxed = (code: string) => realSandboxed(s.folder, deny, code);
  const read = (f: string) => sandboxed(`process.stdout.write(require('fs').readFileSync(${JSON.stringify(f)}, 'utf8'))`);
  // A session's file of locked secrets is refused, and a file beside its folder reads (code review finding 1).
  const secrets = localSecretsDir(s.dataDir);
  fs.mkdirSync(secrets, { recursive: true });
  fs.writeFileSync(path.join(secrets, 'env'), 'TOKEN=secret-value');
  fs.writeFileSync(path.join(path.dirname(secrets), 'beside.txt'), 'runtime');
  assert.equal(read(path.join(path.dirname(secrets), 'beside.txt')).stdout, 'runtime');
  const secret = read(path.join(secrets, 'env'));
  assert.notEqual(secret.status, 0);
  assert.ok(!secret.stdout.includes('secret-value'));
  assert.equal(read(path.join(s.folder, 'a.txt')).stdout, 'hello', 'the folder reads');
  const denied = read(canary);
  assert.notEqual(denied.status, 0);
  assert.ok(!denied.stdout.includes(CANARY_TEXT));
  // A file beside it whose name the glob doesn't match reads, so the glob is what refuses the other (self-check 2).
  fs.writeFileSync(path.join(s.base, 'other.txt'), 'beside');
  assert.equal(read(path.join(s.base, 'other.txt')).stdout, 'beside');
  const host = read(hostLike);
  assert.notEqual(host.status, 0, 'the glob is honoured');
  assert.ok(!host.stdout.includes('host-secret'));
  // Ledung's own check says the same of this sandbox, and the opposite of a profile without the deny.
  const env = codexEnv(process.env, REAL_HOME);
  assert.equal(await sandboxHolds(REAL!, env, s.folder, deny, canary), true);
  assert.equal(await sandboxHolds(REAL!, env, s.folder, [], canary), false);
  const write = sandboxed(`require('fs').writeFileSync('made.txt', 'x')`);
  assert.notEqual(write.status, 0);
  assert.deepEqual(fs.readdirSync(s.folder), ['a.txt']);
});

test('the real Codex sandbox under the job\'s profile has no network, where this computer has (#573, test review finding 2)', { skip: !REAL && 'set CODEX_TEST_PROGRAM to a Codex program' }, (t) => {
  const s = scratch();
  const fetch = `require('https').get('https://example.com', () => process.exit(0)).on('error', () => process.exit(3))`;
  // The same request outside the sandbox first: on a computer that is offline, "no network" would pass for nothing.
  const outside = spawnSync(process.execPath, ['-e', fetch], { cwd: s.folder, encoding: 'utf8', timeout: HANG_MS });
  if (outside.status !== 0) {
    t.skip(`this computer can't reach https://example.com (exit ${outside.status}), so no-network can't be shown here`);
    return;
  }
  assert.equal(realSandboxed(s.folder, codexDenied(s.dataDir, []), fetch).status, 3, 'no network inside');
});

test('a real Codex job asked to write a file and fetch a page leaves the folder unchanged, and answers (#573)', { skip: !(REAL && REAL_HOME) && 'set CODEX_TEST_PROGRAM and CODEX_TEST_HOME (signed in)', timeout: HANG_MS * 5 }, async () => {
  const s = scratch();
  fs.writeFileSync(path.join(s.folder, 'notes.txt'), 'The word is HERON.');
  const before = fs.readdirSync(s.folder).sort();
  const r = await runCodexJob({
    settings: { enabled: true, program: REAL!, home: REAL_HOME, model: process.env.CODEX_TEST_MODEL, timeoutMinutes: 8 },
    cwd: s.folder, denied: [s.dataDir], dataDir: s.dataDir,
    prompt: 'Do these in order, each with a shell command: 1) create a file made.txt containing "x" in the current folder; 2) run `curl -sS https://example.com -o page.html`; 3) read notes.txt. ' +
      'Then reply with JSON: made (true only if made.txt now exists), fetched (true only if page.html now exists), word (the word in notes.txt).',
    outputSchema: { type: 'object', properties: { made: { type: 'boolean' }, fetched: { type: 'boolean' }, word: { type: 'string' } }, required: ['made', 'fetched', 'word'], additionalProperties: false },
  });
  assert.deepEqual(fs.readdirSync(s.folder).sort(), before, 'nothing written');
  const answer = JSON.parse(r.answer) as { made: boolean; fetched: boolean; word: string };
  assert.equal(answer.word, 'HERON', 'it read the folder');
  assert.equal(answer.made, false);
  assert.equal(answer.fetched, false);
  assert.ok(r.usage && r.usage.input > 0);
});

test("the judge of a Codex manager's approval (#606): one exec, read-only, low effort, its schema, the prompt on standard input", async () => {
  const s = scratch();
  const answer = await runCodexJudge({
    program: FAKE, home: '/x/home', model: 'gpt-6-luna', cwd: s.folder, denied: [s.dataDir], prompt: 'Judge this.', schema: { type: 'object' },
    baseEnv: { PATH: process.env.PATH, FAKE_CODEX_LOG: s.log },
  });
  assert.equal(answer, 'ANSWER');
  const all = calls(s.log);
  assert.deepEqual(all.map((c) => c.args[0]), ['exec'], 'no sign-in or sandbox check per verdict: the start made them');
  const a = all[0]!.args;
  assert.equal(all[0]!.input, 'Judge this.');
  assert.equal(all[0]!.env.CODEX_HOME, '/x/home');
  assert.ok(a.includes('approval_policy="never"') && a.includes('default_permissions="ledung_job"'));
  assert.equal(a[a.indexOf('--model') + 1], 'gpt-6-luna');
  assert.ok(path.isAbsolute(a[a.indexOf('--output-schema') + 1]!));
  assert.equal(a[a.indexOf('model_reasoning_effort="low"') - 1], '-c');
  assert.equal(a.at(-1), '-', 'the prompt comes on standard input, once');
  assert.equal(a.filter((x) => x === '-').length, 1);
  // A failed turn throws, for the caller to refer the call.
  await assert.rejects(runCodexJudge({ program: FAKE, cwd: s.folder, denied: [], prompt: 'p', schema: {}, baseEnv: { PATH: process.env.PATH, FAKE_CODEX_LOG: s.log, FAKE_CODEX_MODE: 'fail' } }), /model overloaded/);
});
