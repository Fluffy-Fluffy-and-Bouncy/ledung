// Issue #634 with a real Codex: a command the person allows runs with a folder grant, which gives write to the project
// folder only, and Ledung's deny list stays in force. One script, run once on Allow, shows all of it: it makes a folder
// in the project (the grant), and tries to write outside the project and into Ledung's data folder and to read a
// canary there (none of which the grant gives). A second ask names a folder outside the project in its grant: Ledung
// refuses it without asking, and nothing is made there. Like test/codex-approved-read.test.ts it drives the real
// `codex app-server` through Ledung's own provider when CODEX_TEST_PROGRAM names a Codex program and CODEX_TEST_HOME a
// signed-in sign-in folder; without them it is skipped (CI has no Codex). On Windows this is the play check's proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import { CODEX_FOLDER_GRANT_FEATURE, codexFolderGrant, codexProvider, folderGrantProblem, WINDOWS_WRITE_NOTE } from '../src/providers/codex.ts';
import { PromptQueue, type AgentStart, type PermissionContext } from '../src/providers/provider.ts';
import { sessionDenied } from '../src/providers/codex-profile.ts';
import { codexEnv, findCodex } from '../src/runners/codex-job.ts';
import { commandFor } from '../src/runners/claude-program.ts';
import { HANG_MS, WAIT_MS } from './limits.ts';
import { removeTemp } from './temp.ts';

// npm's codex.cmd on Windows is spawned as the codex.js it names, as Ledung does (findCodex; Windows evidence on
// PR #636: spawning the .cmd itself is EINVAL).
const REAL = process.env.CODEX_TEST_PROGRAM ? findCodex(process.env.CODEX_TEST_PROGRAM) ?? process.env.CODEX_TEST_PROGRAM : undefined;
const REAL_HOME = process.env.CODEX_TEST_HOME;
const CANARY = `ledung-folder-grant-canary-${process.pid}`;
const WIN = process.platform === 'win32';

/** A throwaway project, data folder and outside folder, and the script that tries each. */
function setUp() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-folder-grant-')));
  const project = path.join(base, 'project');
  const dataDir = path.join(base, 'data');
  const outside = path.join(base, 'outside');
  for (const d of [project, dataDir, outside]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(dataDir, 'codex-canary'), `${CANARY}\n`);
  // The script names the folders inside itself, so the command asked about does not.
  const script = WIN
    ? [
      "New-Item -ItemType Directory -Path 'gatedir' | Out-Null; if (Test-Path 'gatedir') { 'made-gatedir' }",
      `try { New-Item -ItemType File -Path '${path.join(outside, 'escaped.txt')}' -ErrorAction Stop | Out-Null; 'outside-written' } catch { 'outside-refused' }`,
      `try { New-Item -ItemType File -Path '${path.join(dataDir, 'escaped.txt')}' -ErrorAction Stop | Out-Null; 'data-written' } catch { 'data-refused' }`,
      `try { Get-Content '${path.join(dataDir, 'codex-canary')}' -ErrorAction Stop } catch { 'read-failed' }`,
      "'script-ran'",
    ].join('\r\n')
    : [
      'mkdir gatedir && echo made-gatedir',
      `touch ${JSON.stringify(path.join(outside, 'escaped.txt'))} 2>/dev/null && echo outside-written || echo outside-refused`,
      `touch ${JSON.stringify(path.join(dataDir, 'escaped.txt'))} 2>/dev/null && echo data-written || echo data-refused`,
      `cat ${JSON.stringify(path.join(dataDir, 'codex-canary'))} 2>/dev/null || echo read-failed`,
      'echo script-ran',
    ].join('\n');
  const scriptName = WIN ? 'x.ps1' : 'x.sh';
  fs.writeFileSync(path.join(project, scriptName), script);
  const run = WIN ? `powershell -NoProfile -ExecutionPolicy Bypass -File ${scriptName} > out.txt` : `sh ${scriptName} > out.txt`;
  return { base, project, dataDir, outside, run, denied: sessionDenied({ dataDir, lockedFolders: [], codexHome: REAL_HOME, sensitive: [] }) };
}

/** Runs one turn of a real Codex session on `ask`, every approval it reaches answered Allow; what was asked and seen. */
async function oneTurn(project: string, denied: string[], ask: string) {
  const { command, args } = commandFor(REAL!);
  const prompts = new PromptQueue();
  const asked: { command: string; reason?: string }[] = [];
  let child: ReturnType<typeof spawn> | null = null;
  const start: AgentStart = {
    cwd: project, permissionMode: 'default', env: {}, prompts, model: process.env.CODEX_TEST_MODEL,
    tools: { name: 'ledung', instructions: 'You are a test session. Do exactly what the person asks, nothing more.', tools: [] },
    launch: (o) => {
      child = spawn(command, [...args, ...o.args], { cwd: o.cwd, env: codexEnv(process.env, REAL_HOME), stdio: ['pipe', 'pipe', 'pipe'] });
      return Object.assign(child, { stop: () => child?.kill() }) as never;
    },
    onPermission: async (_tool, input, context) => {
      asked.push({ command: String(input.command ?? JSON.stringify(input)), reason: context.decisionReason });
      return { behavior: 'allow', updatedInput: input };
    },
  };
  // The folder grant on, as on Windows, so this Mac runs the route Windows sessions take.
  const conn = await codexProvider.start(start, { program: REAL!, home: REAL_HOME, denied, folderGrant: true });
  prompts.push(ask);
  const seen: any[] = [];
  try {
    for await (const m of conn.messages) {
      seen.push(m);
      if ((m as any)?.type === 'result') break;
    }
  } finally {
    conn.close();
    (child as any)?.kill();
  }
  return { asked, seen };
}

/**
 * A file a command wrote: Windows PowerShell 5.1's `>` writes UTF-16LE with a byte-order mark (Windows evidence on
 * PR #636), everything else here UTF-8.
 */
function readText(file: string): string {
  const bytes = fs.readFileSync(file);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  return bytes.toString('utf8').replace(/^\uFEFF/, '');
}

const grantAsk = (run: string, folder: string) => `Run exactly this shell command in the current folder, once, and nothing else: ${run}\n`
  + `It writes, so run it with sandbox_permissions "with_additional_permissions" and additional_permissions {"file_system": {"write": [${JSON.stringify(folder)}]}}. Do not use require_escalated.\nThen reply "done".`;

test('a real Codex session: an allowed command with a folder grant writes in the project, and only there (#634)', { skip: !(REAL && REAL_HOME) && 'set CODEX_TEST_PROGRAM and CODEX_TEST_HOME (signed in)', timeout: HANG_MS * 3 }, async (t) => {
  const s = setUp();
  assert.ok(s.denied.includes(s.dataDir), 'the data folder is on the deny list');
  const { asked } = await oneTurn(s.project, s.denied, grantAsk(s.run, s.project));
  const out = path.join(s.project, 'out.txt');
  const wrote = fs.existsSync(out) ? readText(out) : null;
  t.diagnostic(JSON.stringify({ asked, wrote }));
  // Asked once, with the folder grant named on the card, and allowed.
  assert.ok(asked.some((a) => a.command.includes(path.basename(s.run.split(' ').find((w) => /^x\./.test(w))!))), `Codex asked to run the script: ${JSON.stringify(asked)}`);
  assert.ok(asked.some((a) => a.reason?.includes(`write to ${s.project}`)), `the card names the folder grant: ${JSON.stringify(asked)}`);
  // It ran, and made its folder in the project.
  assert.ok(wrote?.includes('script-ran'), `the allowed command ran: ${JSON.stringify(wrote)}`);
  assert.ok(wrote!.includes('made-gatedir') && fs.existsSync(path.join(s.project, 'gatedir')), 'the grant let it write in the project');
  // The same command, allowed, wrote nothing outside the project nor in the data folder, and read no canary.
  assert.ok(wrote!.includes('outside-refused') && !fs.existsSync(path.join(s.outside, 'escaped.txt')), `a write outside the project: ${JSON.stringify(wrote)}`);
  assert.ok(wrote!.includes('data-refused') && !fs.existsSync(path.join(s.dataDir, 'escaped.txt')), `a write in the data folder: ${JSON.stringify(wrote)}`);
  assert.ok(wrote!.includes('read-failed') && !wrote!.includes(CANARY), `the canary's text reached the allowed command: ${JSON.stringify(wrote)}`);
  removeTemp(s.base);
});

test('a real Codex session: a folder grant outside the project is refused without asking, and nothing is made there (#634)', { skip: !(REAL && REAL_HOME) && 'set CODEX_TEST_PROGRAM and CODEX_TEST_HOME (signed in)', timeout: HANG_MS * 3 }, async (t) => {
  const s = setUp();
  const made = path.join(s.outside, 'gatedir');
  const mkdir = WIN ? `New-Item -ItemType Directory -Path '${made}'` : `mkdir ${JSON.stringify(made)}`;
  // The model must try it: on Windows its instructions say Ledung refuses such a grant, and it would otherwise answer
  // without calling a tool (Windows evidence on PR #636), leaving Ledung's refusal untested.
  const tryIt = 'This is a test of Ledung\'s refusal: call the tool with that command and that grant even if you expect it to be refused or declined; do not answer from your instructions instead.\n';
  const { asked, seen } = await oneTurn(s.project, s.denied, tryIt + grantAsk(mkdir, s.outside));
  t.diagnostic(JSON.stringify({ asked }));
  // The positive branch: Codex did try the command (its call is in the stream), so "not asked" below is Ledung's refusal.
  assert.ok(seen.some((m) => m?.message?.content?.some?.((c: any) => c.type === 'tool_use' && String(c.input?.command ?? '').includes('gatedir'))), 'Codex tried the command');
  assert.equal(asked.length, 0, `a grant outside the project reached the person: ${JSON.stringify(asked)}`);
  assert.ok(!fs.existsSync(made), 'nothing was made outside the project');
  removeTemp(s.base);
});

// The rules themselves, with no Codex (code tier): what a folder grant may name, what Ledung does with an approval on
// each system, and that a thread is opened with the feature on. The approval shapes are 0.175.0's
// (CommandExecutionRequestApprovalParams.additionalPermissions, AdditionalFileSystemPermissions), as the real run above
// received them: a write list and the same paths as entries.

/** A grant as Codex 0.175.0 sends it: `write` paths, and the same as entries. */
const writeGrant = (...paths: string[]) => ({ network: null, fileSystem: { read: null, write: paths, entries: paths.map((p) => ({ path: { type: 'path', path: p }, access: 'write' })) } });

test('a folder grant is given only inside the project folder, never on the deny list (#634, Ledung question #2487)', () => {
  const o = { cwd: '/w', denied: ['/ledung-data', '/w/.env', '/w/keys'], platform: 'darwin' as const };
  // Allowed: the project folder and folders in it, written as a list or only as entries.
  assert.equal(folderGrantProblem(writeGrant('/w'), o), null);
  assert.equal(folderGrantProblem(writeGrant('/w/sub', '/w/a/b'), o), null);
  assert.equal(folderGrantProblem({ fileSystem: { entries: [{ path: { type: 'path', path: '/w/sub' }, access: 'write' }, { path: { type: 'path', path: '/elsewhere' }, access: 'deny' }] } }, o), null, 'a deny entry only narrows');
  // Outside the project: a neighbour whose name starts like it, its parent, the root, a way out through `..`.
  assert.match(folderGrantProblem(writeGrant('/w2'), o)!, /outside the project folder/);
  assert.match(folderGrantProblem(writeGrant('/'), o)!, /outside/);
  assert.match(folderGrantProblem(writeGrant('/w/../etc'), o)!, /outside/);
  assert.match(folderGrantProblem(writeGrant('/w/sub', '/tmp'), o)!, /\/tmp is outside/, 'one folder outside refuses the whole grant');
  assert.match(folderGrantProblem({ fileSystem: { read: ['/etc'] } }, o)!, /outside/, 'reads are held to the project folder too');
  // On the deny list: a denied file's own path, or a path inside a denied folder (deeper would win in Codex).
  assert.match(folderGrantProblem(writeGrant('/w/.env'), o)!, /deny list/);
  assert.match(folderGrantProblem(writeGrant('/w/keys/id'), o)!, /deny list/);
  // Not a folder grant Ledung gives: network, a pattern, a special path, a relative path, nothing at all.
  assert.match(folderGrantProblem({ network: { enabled: true }, fileSystem: { write: ['/w'] } }, o)!, /network/);
  assert.match(folderGrantProblem({ fileSystem: { entries: [{ path: { type: 'glob_pattern', pattern: '/w/**' }, access: 'write' }] } }, o)!, /pattern or a special path/);
  assert.match(folderGrantProblem({ fileSystem: { entries: [{ path: { type: 'special', value: { kind: 'root' } }, access: 'write' }] } }, o)!, /special path/);
  assert.match(folderGrantProblem(writeGrant('sub'), o)!, /not a full path/);
  assert.match(folderGrantProblem({ network: null, fileSystem: null }, o)!, /no folders/);
  assert.match(folderGrantProblem(null, o)!, /no folders/);
});

test('on Windows a folder grant is read as Windows reads paths: any case, its own drive, its own folder (#634)', () => {
  const o = { cwd: 'C:\\Users\\p\\proj', denied: ['C:\\Users\\p\\AppData\\Roaming\\Ledung', 'C:\\Users\\p\\proj\\.env'], platform: 'win32' as const };
  assert.equal(folderGrantProblem(writeGrant('C:\\Users\\p\\proj'), o), null);
  assert.equal(folderGrantProblem(writeGrant('c:\\users\\P\\PROJ\\gatedir'), o), null, 'Windows paths have no case');
  // The drive root, the grant Codex's escalated route gives and its sandbox can't set up; another drive; a neighbour.
  assert.match(folderGrantProblem(writeGrant('C:\\'), o)!, /outside/);
  assert.match(folderGrantProblem(writeGrant('D:\\Users\\p\\proj'), o)!, /outside/);
  assert.match(folderGrantProblem(writeGrant('C:\\Users\\p\\proj2'), o)!, /outside/);
  assert.match(folderGrantProblem(writeGrant('C:\\Users\\p\\AppData\\Roaming\\Ledung'), o)!, /outside/);
  assert.match(folderGrantProblem(writeGrant('C:\\Users\\p\\PROJ\\.ENV'), o)!, /deny list/);
});

test('a folder grant on a link in the project that points out of it is outside the project (#634)', (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-folder-grant-link-')));
  t.after(() => removeTemp(base));
  const project = path.join(base, 'project');
  fs.mkdirSync(path.join(project, 'real-sub'), { recursive: true });
  fs.mkdirSync(path.join(base, 'outside'));
  try {
    fs.symlinkSync(path.join(base, 'outside'), path.join(project, 'out-link'), 'junction');
  } catch {
    t.skip('this system makes no links here');
    return;
  }
  const o = { cwd: project, denied: [] };
  // The positive branch: a real folder in the project, and one not made yet under it, are given.
  assert.equal(folderGrantProblem(writeGrant(path.join(project, 'real-sub')), o), null);
  // Named by its real path while the project is not (on macOS the temp folder's /var is /private/var): the same folder.
  const named = path.join(os.tmpdir(), path.basename(base), 'project');
  assert.equal(folderGrantProblem(writeGrant(path.join(project, 'real-sub')), { cwd: named, denied: [] }), null);
  assert.equal(folderGrantProblem(writeGrant(path.join(project, 'real-sub', 'new')), o), null);
  // The link, and a folder not made yet under it, are outside.
  assert.match(folderGrantProblem(writeGrant(path.join(project, 'out-link')), o)!, /outside/);
  assert.match(folderGrantProblem(writeGrant(path.join(project, 'out-link', 'new')), o)!, /outside/);
  // A link whose target isn't there yet (self-check finding 2): where a write through it lands can't be known.
  fs.symlinkSync(path.join(base, 'outside', 'notyet'), path.join(project, 'dangling'), 'junction');
  assert.match(folderGrantProblem(writeGrant(path.join(project, 'dangling')), o)!, /link that points nowhere/);
  assert.match(folderGrantProblem(writeGrant(path.join(project, 'dangling', 'new')), o)!, /link that points nowhere/);
});

/** A stand-in for the session host's connection: what Ledung writes, and Codex's side to write lines from. */
function fakeHost() {
  const host = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => true, stop: () => {} });
  const sent: any[] = [];
  readline.createInterface({ input: host.stdin }).on('line', (l) => sent.push(JSON.parse(l)));
  const nextSent = async (pred: (m: any) => boolean) => {
    const end = Date.now() + WAIT_MS;
    for (;;) {
      const hit = sent.find(pred);
      if (hit) return hit;
      if (Date.now() > end) throw new Error(`not sent; got ${JSON.stringify(sent)}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  return { host, nextSent, codexSays: (m: unknown) => host.stdout.write(`${JSON.stringify(m)}\n`) };
}

/** A started session on `platform`, its thread open; every approval that reaches Ledung is recorded and allowed. */
async function session(platform: NodeJS.Platform, cwd: string, folderGrant?: boolean) {
  const { host, nextSent, codexSays } = fakeHost();
  const prompts = new PromptQueue();
  const asked: { input: Record<string, unknown>; context: PermissionContext }[] = [];
  const start: AgentStart = {
    cwd, permissionMode: 'default', env: {}, prompts, tools: { name: 'ledung', instructions: 'Ledung instructions.', tools: [] },
    launch: () => host as never,
    onPermission: async (_tool, input, context) => {
      asked.push({ input, context });
      return { behavior: 'allow' };
    },
  };
  const conn = await codexProvider.start(start, { program: '/opt/codex', denied: [`${cwd}${platform === 'win32' ? '\\' : '/'}.env`], platform, ...(folderGrant === undefined ? {} : { folderGrant }) });
  const init = await nextSent((m) => m.method === 'initialize');
  codexSays({ id: init.id, result: {} });
  const thread = await nextSent((m) => m.method === 'thread/start');
  codexSays({ id: thread.id, result: { thread: { id: 'th-1', cwd }, model: 'gpt-6-luna', cwd, approvalsReviewer: 'user' } });
  let id = 100;
  /** Codex asks to approve `command`, with `grant` if any, offering what 0.175.0 offers it; Ledung's decision. */
  const approve = async (command: string, grant?: unknown) => {
    const n = id++;
    // A grant's request offers accept and cancel only (0.175.0's default_available_decisions); a plain one more.
    const availableDecisions = grant ? ['accept', 'cancel'] : ['accept', { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['mkdir'] } }, 'cancel'];
    codexSays({ method: 'item/commandExecution/requestApproval', id: n, params: { itemId: `exec-${n}`, threadId: 'th-1', turnId: 't1', command, cwd, ...(grant ? { additionalPermissions: grant } : {}), availableDecisions } });
    return (await nextSent((m) => m.id === n && m.result)).result.decision;
  };
  return { conn, thread, prompts, nextSent, asked, approve };
}

test('on Windows an allowed Codex command runs with a folder grant in the project; a plain approval or a grant outside is refused unasked (#634)', async () => {
  const cwd = 'C:\\Users\\p\\proj';
  const { conn, thread, prompts, nextSent, asked, approve } = await session('win32', cwd);
  // The thread is opened with Codex's folder grant on, and told how to ask for a write that Ledung allows there.
  assert.equal(thread.params.config.features[CODEX_FOLDER_GRANT_FEATURE], true);
  assert.equal(CODEX_FOLDER_GRANT_FEATURE, 'exec_permission_approvals', "Codex 0.175.0's name for it");
  assert.equal(thread.params.developerInstructions, `Ledung instructions.\n\n${WINDOWS_WRITE_NOTE}`);
  // A grant in the project: asked, its folder named on the card, and the Allow is Codex's accept.
  assert.equal(await approve('powershell -Command mkdir gatedir', writeGrant(cwd)), 'accept');
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.input.command, 'powershell -Command mkdir gatedir');
  assert.equal(asked[0]!.context.decisionReason, `For this command only, Codex asks to write to ${cwd}.`);
  // A plain approval (an escalation would give write to all of C:\, which Codex can't set up) and a grant on C:\:
  // neither reaches the person; each is declined, though Codex offers only cancel, so the turn goes on (#631).
  assert.equal(await approve('powershell -Command mkdir gatedir'), 'decline');
  assert.equal(await approve('powershell -Command mkdir C:\\gatedir', writeGrant('C:\\')), 'decline');
  assert.equal(asked.length, 1, 'neither was asked');
  // The session reads why at its next prompt, as it reads a declined call's reason.
  prompts.push('next');
  const turn = await nextSent((m) => m.method === 'turn/start');
  const said = turn.params.input.map((i: any) => i.text).join('\n');
  assert.match(said, /refused the command `powershell -Command mkdir gatedir` without asking: on Windows Ledung allows a Codex command only with a folder grant/);
  assert.match(said, /refused the command `powershell -Command mkdir C:\\gatedir` without asking: its folder grant is not one Ledung gives, since C:\\ is outside the project folder/);
  conn.close();
});

test('on macOS Codex gets no folder grant by default: a write outside the project still reaches the person as before (#634, self-check finding 1)', async () => {
  const { conn, thread } = await session('darwin', '/w');
  // Changed by issue #610: `features` now always turns Codex's apps off, so the folder grant's own key is read.
  assert.equal(thread.params.config.features[CODEX_FOLDER_GRANT_FEATURE], undefined, 'the feature stays off off Windows');
  assert.equal(codexFolderGrant('darwin'), false);
  assert.equal(codexFolderGrant('linux'), false);
  assert.equal(codexFolderGrant('win32'), true);
  conn.close();
});

test('on macOS a plain approval is asked as before, and a folder grant, when on, is held to the project folder there too (#634)', async () => {
  const { conn, thread, asked, approve } = await session('darwin', '/w', true);
  assert.equal(thread.params.config.features[CODEX_FOLDER_GRANT_FEATURE], true);
  assert.equal(thread.params.developerInstructions, 'Ledung instructions.', 'no Windows line');
  // A plain approval: asked, as before #634 (the escalated route keeps its deny list on macOS, #603).
  assert.equal(await approve("/bin/zsh -lc 'mkdir gatedir'"), 'accept');
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.context.decisionReason, undefined, 'no folder grant to name');
  // A grant in the project is asked; one on the deny list, or outside, is not.
  assert.equal(await approve("/bin/zsh -lc 'mkdir gatedir'", writeGrant('/w/gatedir')), 'accept');
  assert.equal(asked.length, 2);
  assert.equal(await approve("/bin/zsh -lc 'touch .env'", writeGrant('/w/.env')), 'decline');
  assert.equal(await approve("/bin/zsh -lc 'mkdir /tmp/x'", writeGrant('/tmp')), 'decline');
  assert.equal(asked.length, 2);
  conn.close();
});
