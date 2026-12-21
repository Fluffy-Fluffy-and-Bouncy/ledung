// Issue #754: a Codex session on Windows after the person followed Ledung's sandbox message once. Codex's interactive
// run saved its sandbox mode in config.toml beside its screen's display state and a folder trust line, and Ledung
// refused that file as the person's own setup. Proven here from the reporter's own file, word for word:
// - the file Codex's setup writes no longer stops a session, and its trusted folders are marked untrusted for it;
// - hooks, MCP servers, approvals and unknown keys are still refused;
// - Ledung's sandbox message is written for PowerShell (`codex.cmd`, `$env:CODEX_HOME`);
// - a start that is refused names every problem it can see, and never says to resume what has no thread to resume.
// What a trust line does in a real Codex, and that the flag undoes it, is in codex-trust-real.test.ts.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { APPROVED_READ, codexSetupOnly, codexStartRefusal, codexTrustedFolders, codexUserConfig, untrustArgs, windowsSandboxOnly } from '../src/providers/codex-profile.ts';
import { codexProvider, type CodexExtra } from '../src/providers/codex.ts';
import { PromptQueue, type AgentStart } from '../src/providers/provider.ts';
import { elevatedSandboxHelp, savedWindowsSandbox } from '../src/runners/codex-job.ts';
import type { LaunchInput } from '../src/runners/runner.ts';
import { Session } from '../src/sessions/session.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { removeTemp } from './temp.ts';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-codex.mjs');

// This file's own data folder (the start checks write their canary there) and an empty sign-in folder of Codex's own,
// so nothing here reads the computer's ~/.codex.
const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-setup-data-'));
process.env.LEDUNG_DATA_DIR = testData;
process.env.CODEX_HOME = path.join(testData, 'codex-home');
fs.mkdirSync(process.env.CODEX_HOME);
const temps: string[] = [testData];
after(() => temps.forEach(removeTemp));

function scratch() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-setup-'));
  temps.push(base);
  const project = path.join(base, 'project');
  const home = path.join(base, 'codex-home');
  fs.mkdirSync(project);
  fs.mkdirSync(home);
  return { base, project, home, log: path.join(base, 'calls.jsonl') };
}

/** The config.toml from #754's report, word for word, as Codex 0.177.4 wrote it during its Windows sandbox setup. */
const REPORTED = [
  '[tui]',
  'screen_reader_detection_done = true',
  '',
  '[tui.model_availability_nux]',
  '"gpt-6.1-sol" = 1',
  '',
  "[projects.'c:\\users\\USERNAME']",
  'trust_level = "trusted"',
  '',
  '[windows]',
  'sandbox = "elevated"',
  '',
].join('\n');

test("#754: the config.toml Codex's Windows sandbox setup wrote is not the person's own setup; its sandbox mode is read and its trusted folder found", () => {
  const s = scratch();
  const config = path.join(s.home, 'config.toml');
  for (const text of [REPORTED, REPORTED.replace(/\n/g, '\r\n')]) {
    fs.writeFileSync(config, text);
    assert.deepEqual(codexSetupOnly(config), { trusted: ['c:\\users\\USERNAME'] });
    assert.equal(windowsSandboxOnly(config), true);
    assert.deepEqual(codexUserConfig(s.home), [], 'not refused');
    assert.deepEqual(codexTrustedFolders(s.home), ['c:\\users\\USERNAME']);
    assert.equal(savedWindowsSandbox(s.home), 'elevated', 'the mode a job runs with is still read from it');
  }
});

test('#754: display state and folder trust are accepted in the forms Codex writes; anything else in config.toml is still refused', () => {
  const s = scratch();
  const config = path.join(s.home, 'config.toml');
  const accepted: [string, string[]][] = [
    ['[tui]\nscreen_reader_detection_done = true\n', []],
    ['[tui.model_availability_nux]\n"gpt-6.1-sol" = 1\n\'other\' = 2.5\nname = "x" # a comment\n', []],
    ['[projects."C:\\\\Users\\\\me\\\\work"]\ntrust_level = "trusted"\n', ['C:\\Users\\me\\work']],
    ["[projects.'/home/me/a']\ntrust_level = 'trusted'\n[projects.'/home/me/b']\ntrust_level = \"untrusted\"\n", ['/home/me/a']],
    ['[projects.plain]\ntrust_level = "trusted"\n', ['plain']],
  ];
  for (const [text, trusted] of accepted) {
    fs.writeFileSync(config, text);
    assert.deepEqual(codexSetupOnly(config), { trusted }, text);
    assert.deepEqual(codexUserConfig(s.home), [], text);
  }
  for (const own of [
    // Hooks, MCP servers and approval settings, beside the accepted file, as before.
    `${REPORTED}[mcp_servers.x]\ncommand = "x"\n`,
    `${REPORTED}[hooks]\nPreToolUse = []\n`,
    `approval_policy = "never"\n${REPORTED}`,
    `approvals_reviewer = "auto_review"\n${REPORTED}`,
    // An unknown table or key, anywhere.
    '[notice]\nhide_full_access_warning = true\n',
    '[projects.\'/a\']\ntrust_level = "trusted"\nsandbox_mode = "danger-full-access"\n',
    '[projects.\'/a\'.extra]\ntrust_level = "trusted"\n',
    '[projects.\'/a\']\ntrust_level = "full"\n',
    'projects = { "/a" = { trust_level = "trusted" } }\n',
    '[tui.a.b]\nx = 1\n',
    '[tui]\nnotifications = ["x"]\n',
    '[tui]\nx = { a = 1 }\n',
    'model = "gpt-6.1-sol"\n',
  ]) {
    fs.writeFileSync(config, own);
    assert.equal(codexSetupOnly(config), null, own);
    assert.deepEqual(codexUserConfig(s.home), [config], own);
    assert.deepEqual(codexTrustedFolders(s.home), [], 'a refused file gives no folders to mark');
  }
});

test("#754: the app-server's flag marks each trusted folder untrusted, the folder as a TOML string; none when none is trusted", () => {
  assert.deepEqual(untrustArgs([]), []);
  // A TOML basic string doubles each backslash, so Codex reads the same key as the config's literal 'c:\users\USERNAME'.
  assert.deepEqual(untrustArgs(['c:\\users\\USERNAME']), ['-c', 'projects={"c:\\\\users\\\\USERNAME"={trust_level="untrusted"}}']);
  assert.deepEqual(untrustArgs(['/a', '/b c']), ['-c', 'projects={"/a"={trust_level="untrusted"},"/b c"={trust_level="untrusted"}}']);
});

/** A Codex session as codex-profile.test.ts makes one, on `platform` as far as its checks go. */
function codexSession(o: { project: string; home: string; platform?: NodeJS.Platform; resume?: string }) {
  const store = new Store(openDatabase(':memory:'));
  const info = store.createSession({ id: 's', project: 'p', runner: 'local', title: 'S', parentId: null, permissionMode: 'default', role: 'session', provider: 'codex' });
  const session = new Session({
    info, store, publish: () => {}, userName: 'Simon',
    management: { managerOf: () => null, questionTiers: () => [] } as never,
    runner: { kind: 'local', cwd: o.project, prepare: async () => {}, currentBranch: async () => null, launchSpec: () => ({}) } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    airgap: null,
    ...(o.resume ? { resume: o.resume } : {}),
    sensitive: { pathPatterns: [] },
    approvedRead: { platform: o.platform ?? process.platform, proofs: APPROVED_READ },
    codex: { settings: () => ({ enabled: true, program: FAKE, timeoutMinutes: 1, home: o.home }), lockedFolders: () => [] },
  });
  const internal = session as unknown as { codexPreflight(): Promise<void>; codexStart(h: unknown): Promise<{ extra: CodexExtra }> };
  return { store, session, internal };
}

async function withFake<T>(o: { log: string; mode?: string; version?: string }, f: () => Promise<T>): Promise<T> {
  const was = { log: process.env.FAKE_CODEX_LOG, mode: process.env.FAKE_CODEX_MODE, version: process.env.FAKE_CODEX_VERSION };
  process.env.FAKE_CODEX_LOG = o.log;
  process.env.FAKE_CODEX_MODE = o.mode ?? 'ok';
  if (o.version) process.env.FAKE_CODEX_VERSION = o.version;
  else delete process.env.FAKE_CODEX_VERSION;
  try {
    return await f();
  } finally {
    for (const [k, v] of [['FAKE_CODEX_LOG', was.log], ['FAKE_CODEX_MODE', was.mode], ['FAKE_CODEX_VERSION', was.version]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const calls = (log: string): string[] => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { args: string[] }).args[0]!) : []);
const events = (store: Store) => store.listMessages('s').filter((m) => m.kind === 'event').map((m) => `${(m.data as { text?: string }).text}`);

test("#754: a Codex session starts beside the reported config.toml, its app-server told to mark the trusted folder untrusted, and the transcript says so", async () => {
  const s = scratch();
  fs.writeFileSync(path.join(s.home, 'config.toml'), REPORTED);
  const { store, internal } = codexSession({ project: s.project, home: s.home });
  await withFake({ log: s.log }, () => internal.codexPreflight());
  // The hook's trust read from the app-server last, as every session's start does since Fluffy-Fluffy-and-Bouncy/Project-Ledung#503.
  assert.deepEqual(calls(s.log), ['--version', 'login', 'sandbox', 'app-server'], 'every start check ran, and passed');
  // The sandbox check runs under the session's own config: the same flag (self-check finding 1).
  const sandboxArgs = (log: string) => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { args: string[] }).args).find((a) => a[0] === 'sandbox')!;
  assert.ok(sandboxArgs(s.log).includes('projects={"c:\\\\users\\\\USERNAME"={trust_level="untrusted"}}'), JSON.stringify(sandboxArgs(s.log)));
  const { extra } = await internal.codexStart({});
  assert.deepEqual(extra.configArgs, ['-c', 'projects={"c:\\\\users\\\\USERNAME"={trust_level="untrusted"}}']);
  assert.ok(events(store).some((t) => t.includes("Codex's config trusts c:\\users\\USERNAME. Ledung marks it untrusted for this session")), events(store).join('\n'));
  // The positive branch's other side: with no trust line, no flag and no note.
  fs.writeFileSync(path.join(s.home, 'config.toml'), '[windows]\nsandbox = "elevated"\n');
  const plain = codexSession({ project: s.project, home: s.home });
  fs.rmSync(s.log, { force: true });
  await withFake({ log: s.log }, () => plain.internal.codexPreflight());
  assert.ok(!sandboxArgs(s.log).some((a) => a.startsWith('projects=')), 'no trust flag when nothing is trusted');
  assert.deepEqual((await plain.internal.codexStart({})).extra.configArgs, []);
  assert.ok(!events(plain.store).some((t) => t.includes('trusts')));
});

test("#754: Codex's app-server is started with the session's config flags, before the hook's", async () => {
  const host = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => true, stop: () => {} });
  let launched: LaunchInput | null = null;
  const start: AgentStart = {
    cwd: '/w', permissionMode: 'default', env: {}, prompts: new PromptQueue(), tools: { name: 'ledung', instructions: '', tools: [] },
    launch: (o) => { launched = o; return host as never; },
    onPermission: async () => ({ behavior: 'allow' }),
  };
  const flags = untrustArgs(['/a']);
  await codexProvider.start(start, { program: '/opt/codex', denied: [], platform: 'darwin', configArgs: flags, hook: { args: ['-c', 'hooks.x=1'], env: {}, command: 'h', held: () => {} } });
  assert.deepEqual(launched!.args, ['app-server', ...flags, '-c', 'hooks.x=1']);
  host.emit('error', new Error('test over'));
});

test('#754: a refused Codex start names every problem it can see at once, and runs nothing of the person\'s own setup', async () => {
  const s = scratch();
  fs.writeFileSync(path.join(s.home, 'config.toml'), '[mcp_servers.x]\ncommand = "x"\n');
  // An untested version, the person's own config, and on Windows no sandbox mode saved: the reporter's three rounds.
  const { internal } = codexSession({ project: s.project, home: s.home, platform: 'win32' });
  await assert.rejects(withFake({ log: s.log, version: '0.176.0' }, () => internal.codexPreflight()), (e: Error) => {
    assert.match(e.message, /^Ledung found 3 problems with Codex on this computer\. Fix them all, then start a new Codex session/);
    assert.match(e.message, /\n1\. Codex sessions need Codex .*this one is 0\.176\.0/);
    assert.match(e.message, /\n2\. Codex's own setup in its sign-in folder .* \(config\.toml\)/);
    assert.match(e.message, /\n3\. Codex needs its elevated Windows sandbox/);
    assert.doesNotMatch(e.message, /resume this session/);
    return true;
  });
  // Only its version was asked: no sign-in on an untested version, and no sandbox run with the person's config there.
  assert.deepEqual(calls(s.log), ['--version']);
  // A tested version, signed out, with the person's config: both named; still no sandbox run. Off Windows, so the
  // Windows sandbox guess (a third problem there, as above) is not part of it (#754's Windows evidence on PR #756).
  fs.rmSync(s.log, { force: true });
  await assert.rejects(withFake({ log: s.log, mode: 'signed-out' }, () => codexSession({ project: s.project, home: s.home, platform: 'linux' }).internal.codexPreflight()), (e: Error) => {
    assert.match(e.message, /^Ledung found 2 problems/);
    assert.match(e.message, /\n1\. Codex is not signed in \(sign-in folder .*\)\. Sign in on this computer with/);
    assert.match(e.message, /\n2\. Codex's own setup in its sign-in folder/);
    return true;
  });
  assert.deepEqual(calls(s.log), ['--version', 'login']);
  // The positive branch of the Windows guess: a sign-in folder with a sandbox mode saved is not said to lack one.
  fs.writeFileSync(path.join(s.home, 'config.toml'), '[windows]\nsandbox = "elevated"\n[mcp_servers.x]\ncommand = "x"\n');
  await assert.rejects(withFake({ log: s.log, version: '0.176.0' }, () => codexSession({ project: s.project, home: s.home, platform: 'win32' }).internal.codexPreflight()), (e: Error) => {
    assert.match(e.message, /^Ledung found 2 problems/);
    assert.doesNotMatch(e.message, /elevated Windows sandbox/);
    return true;
  });
});

test('#754: a refused new Codex start says to start a new session, since it has no thread to resume; a refused resume says to resume', async () => {
  const s = scratch();
  // The sandbox's own check, run and failed as on Windows without its elevated sandbox: one problem.
  const fresh = codexSession({ project: s.project, home: s.home });
  await withFake({ log: s.log, mode: 'unelevated' }, () => fresh.session.start());
  const ended = fresh.store.getSession('s')!;
  assert.equal(ended.status, 'ended');
  assert.match(ended.endReason ?? '', /^Codex needs its elevated Windows sandbox .*Then start a new Codex session: this one ended before Codex started, so it can't be resumed\.$/s);
  assert.doesNotMatch(ended.endReason ?? '', /resume this session/);
  const resumed = codexSession({ project: s.project, home: s.home, resume: 'th-1' });
  await assert.rejects(withFake({ log: s.log, mode: 'unelevated' }, () => resumed.internal.codexPreflight()), /Then resume this session\.$/);
  assert.equal(codexStartRefusal(['A.', 'B.'], true), 'Ledung found 2 problems with Codex on this computer. Fix them all, then resume this session.\n1. A.\n2. B.');
});

test("#754: Ledung's sandbox message is written for PowerShell: codex.cmd, and the sign-in folder set as PowerShell sets it", () => {
  const help = elevatedSandboxHelp('Codex sessions', 'C:\\Users\\me\\codex-ledung');
  assert.ok(help.includes('in PowerShell, run `$env:CODEX_HOME = "C:\\Users\\me\\codex-ledung"`, then `codex.cmd`'), help);
  assert.ok(elevatedSandboxHelp('Codex jobs').includes('in PowerShell, run `codex.cmd`'), 'with no folder of its own, codex.cmd alone');
  assert.match(help, /administrator prompt/);
});
