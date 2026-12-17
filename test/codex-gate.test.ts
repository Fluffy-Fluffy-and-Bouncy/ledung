// One gate for every Codex request (issue #604): a Codex session has no PreToolUse hook, so its approvals and its calls
// of Ledung's tools pass one gate in the session, with the hook's checks in the hook's order: the pause and the usage
// stop hold them, a stop refuses them, Ledung's unasked tools run, a settings change meets the settings check, then the
// grants on the person's word, and last the prompt. The real session, store, manager record, orders and away mode;
// Codex's side is the app-server's JSON-RPC lines, written as the spike and #603's loopback saw them from 0.175.0.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import { z } from 'zod';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { Management } from '../src/sessions/management.ts';
import { Session } from '../src/sessions/session.ts';
import { Away } from '../src/sessions/away.ts';
import { Orders } from '../src/sessions/orders.ts';
import { askedQuestion, SETTINGS_CHANGE_TOOLS, SETTINGS_TOOLS, USER_APPROVED_TOOLS } from '../src/sessions/tools.ts';
import { CONFIRM } from '../src/shared/orders.ts';
import { codexProvider, codexShellCommand, type CodexConnection, type CodexExtra } from '../src/providers/codex.ts';
import type { AgentStart } from '../src/providers/provider.ts';
import { tool, type LedungToolSet } from '../src/providers/tools.ts';
import type { ServerEvent } from '../src/shared/protocol.ts';
import { removeTemp } from './temp.ts';
import { WAIT_MS } from './limits.ts';

const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-gate-')));
after(() => removeTemp(folder));

/** How Codex 0.175.0 sends a command (the spike's Q1 approval): wrapped in the person's login shell. */
const zsh = (command: string) => `/bin/zsh -lc '${command}'`;
const SHIP = 'npm run publish:dev';
const MERGE_SENSITIVE = String.raw`\bgh\s+pr\s+merge\b`;
const SHIP_SENSITIVE = String.raw`\bnpm\s+run\s+publish:dev\b`;
const DEPLOY = 'scripts/deploy.sh --stats';
const DEPLOY_SENSITIVE = String.raw`\bdeploy\.sh\b`;
/** A request that offers decline (a command approval as 0.175.0 sends most), and the spike's, which offers none. */
const WITH_DECLINE = ['accept', 'acceptForSession', 'decline', 'cancel'];
const NO_DECLINE = ['accept', 'cancel'];

/** Every tool that is always the person's (src/sessions/tools.ts:47–71), by its full name. */
const ALWAYS_ASKED = [...USER_APPROVED_TOOLS, ...SETTINGS_TOOLS, ...SETTINGS_CHANGE_TOOLS];
const short = (full: string) => full.replace(/^mcp__ledung__/, '');

/** A stand-in for the session host's connection: what Ledung writes to Codex, and Codex's side to write lines from. */
function fakeHost() {
  // A real host's stop closes Codex's input and waits for it to exit: here it exits a moment later.
  const host: any = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => true, exitCode: null as number | null });
  host.stop = () => setTimeout(() => { host.exitCode = 0; host.emit('exit', 0); }, 20);
  const sent: any[] = [];
  readline.createInterface({ input: host.stdin }).on('line', (l) => sent.push(JSON.parse(l)));
  const nextSent = async (pred: (m: any) => boolean): Promise<any> => {
    const end = Date.now() + WAIT_MS;
    for (;;) {
      const hit = sent.find(pred);
      if (hit) return hit;
      if (Date.now() > end) throw new Error(`not sent; got ${JSON.stringify(sent)}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  return { host, sent, nextSent, codexSays: (m: unknown) => host.stdout.write(`${JSON.stringify(m)}\n`) };
}

/** Away until two hours from now, as the page sets it (HH:MM). */
const later = () => { const d = new Date(Date.now() + 2 * 3600_000); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

/** GitHub's answer for a PR whose floors all hold (as away-merge-hook.test.ts gives it), with the link and head. */
const GREEN = JSON.stringify({
  state: 'OPEN', mergeable: 'MERGEABLE', url: 'https://github.com/o/r/pull/12', headRefOid: 'b4d1c0ffee5eed0123456789abcdef0123456789',
  statusCheckRollup: [{ __typename: 'CheckRun', name: 'check (windows)', status: 'COMPLETED', conclusion: 'SUCCESS' }],
});

interface Options {
  /** The usage stop the gate's whileHeld reads; default none. */
  usageHold?: () => { kind: 'five_hour'; percent: number; since: number; resetsAt: number | null } | null;
  /** GitHub's answer for a PR; default GREEN. */
  gh?: () => string;
  /** Runs while a floor read is under way (the gate's grants wait on GitHub there). */
  prRead?: () => Promise<void>;
}

function setup(opts: Options = {}) {
  const store = new Store(openDatabase(':memory:'));
  const published: ServerEvent[] = [];
  const publish = (e: ServerEvent) => published.push(e);
  let orders: Orders;
  const away = new Away(store, publish, { userName: 'Martin', notify: () => {}, onEnded: (since, end) => void orders.settleAway(since, end) });
  orders = new Orders({ store, userName: 'Martin', publish, tierOf: () => 'Blocks a finished PR', tell: () => {} });
  const management = new Management({
    store, userName: 'Martin', publish, wake: () => {}, resume: async () => {},
    startSession: async () => { throw new Error('not used'); },
    stopSession: async () => {}, archiveSession: () => {}, projectNames: () => ['p'], decidePermission: () => true,
    machine: () => ({ at: 0, cpus: 8, cores: 1, memTotal: 16e9, memUsed: 8e9, docker: null, sessions: {}, working: 1, line: [] }),
    setPriority: () => {}, setPaused: () => {}, handoffProblem: () => null, shotPath: (_id, file) => file,
    projects: () => [], addProject: () => { throw new Error('not used'); }, createProject: async () => { throw new Error('not used'); },
    ensureManager: async () => { throw new Error('not used'); },
    orders, away: () => away.current(),
  });
  // A Claude Code manager, as every manager is while the refusal stands (#606), and its Codex worker.
  store.createSession({ id: 'mgr', project: 'p', runner: 'local', title: 'Manager: p', parentId: null, permissionMode: 'auto', role: 'manager' });

  /** A session of the project, `provider` codex unless said otherwise, made as the session manager makes one. */
  const make = (id: string, o: { role?: 'manager'; provider?: 'codex' | 'claude'; parentId?: string | null } = {}) => {
    if (!store.getSession(id)) {
      store.createSession({
        id, project: 'p', runner: 'local', title: o.role ? 'Manager: p' : `Worker ${id}`, parentId: o.parentId === undefined ? 'mgr' : o.parentId,
        permissionMode: 'default', ...(o.role ? { role: o.role } : {}), provider: o.provider ?? 'codex',
      });
    }
    const session = new Session({
      info: store.getSession(id)!, store, publish, userName: 'Martin', management, away, orders, devShip: SHIP,
      sensitive: { commandPatterns: [MERGE_SENSITIVE, SHIP_SENSITIVE, DEPLOY_SENSITIVE], pathPatterns: [String.raw`(^|[\\/])\.env$`] },
      runner: {
        cwd: folder, currentBranch: async () => null, launchSpec: () => ({}),
        gitState: async () => ({ head: 'main', config: 'remote.origin.url https://github.com/o/r.git', refs: '' }),
        pullRequestView: async () => { await opts.prRead?.(); return { json: opts.gh?.() ?? GREEN }; },
      } as never,
      gate: { mayStart: () => true, started: () => {}, ended: () => {}, ...(opts.usageHold ? { usageHold: opts.usageHold as never } : {}) },
      codex: { settings: () => ({ enabled: true }) as never, lockedFolders: () => [] },
      // Read as on Windows, where Codex's PowerShell wrapper is unwrapped (#633); its POSIX wrapper is read the same anywhere.
      codexPlatform: 'win32',
    });
    store.updateSession(id, { status: 'running' });
    return session;
  };
  return { store, published, away, orders, management, make };
}

/** What a Codex session's provider is handed (codexStart): its gate for approvals, and for Ledung tool calls. */
async function codexStartOf(session: Session): Promise<{ start: AgentStart; extra: CodexExtra }> {
  return (session as unknown as { codexStart: (h: unknown) => Promise<{ start: AgentStart; extra: CodexExtra }> }).codexStart({});
}

/** Ledung tools by these full names, each recording its calls: a Codex connection given them directly. */
function toolsNamed(names: string[], calls: string[]): LedungToolSet {
  return {
    name: 'ledung', instructions: 'Ledung instructions.',
    tools: names.map((full) => tool(short(full), `The ${short(full)} tool.`, { note: z.string().optional() }, async () => {
      calls.push(short(full));
      return { content: [{ type: 'text', text: `${short(full)} ran` }] };
    }) as never),
  };
}

/**
 * The session's own Codex connection, through the gate codexStart gives it, on a fake host: initialize and the thread
 * answered as Codex 0.175.0 answers them. `tools` replaces the session's own tool set, as the card asks (a worker has
 * no manager tools while the manager refusal stands).
 */
async function connect(session: Session, tools?: LedungToolSet) {
  const { start, extra } = await codexStartOf(session);
  const fake = fakeHost();
  // Changed by issue #634: on Windows a plain approval (no folder grant) is refused before the gate; these approvals
  // test the gate, not the system, so the session runs as on macOS on every system (test/codex-folder-grant.test.ts).
  const conn: CodexConnection = await codexProvider.start({ ...start, ...(tools ? { tools } : {}), launch: () => fake.host as never }, { ...extra, denied: ['/ledung-data'], platform: 'darwin' });
  const init = await fake.nextSent((m) => m.method === 'initialize');
  fake.codexSays({ id: init.id, result: {} });
  const thread = await fake.nextSent((m) => m.method === 'thread/start');
  fake.codexSays({ id: thread.id, result: { thread: { id: 'th-1', cwd: folder }, model: 'gpt-6-luna', cwd: folder, approvalsReviewer: 'user' } });
  await conn.ready;
  // The session drives this connection and its host, so a stop reaches both.
  Object.assign(session as unknown as { agent: unknown; connection: unknown }, { agent: conn, connection: fake.host });
  let id = 100;
  return {
    ...fake, conn, start,
    /** A command approval from Codex, with the decisions it offers; resolves to the decision Ledung writes back. */
    approve: (command: string, itemId: string, decisions = WITH_DECLINE, cwd = folder) => {
      const rid = id++;
      fake.codexSays({ method: 'item/commandExecution/requestApproval', id: rid, params: { itemId, threadId: 'th-1', turnId: 't1', command, cwd, availableDecisions: decisions } });
      return { rid, answer: () => fake.nextSent((m) => m.id === rid && m.result).then((m) => m.result.decision) };
    },
    /** A file change: announced, then its approval. */
    patch: (file: string, itemId: string) => {
      const rid = id++;
      fake.codexSays({ method: 'item/started', params: { item: { type: 'fileChange', id: itemId, changes: [{ path: file, kind: { type: 'add' }, diff: 'x\n' }], status: 'inProgress' } } });
      fake.codexSays({ method: 'item/fileChange/requestApproval', id: rid, params: { itemId, threadId: 'th-1', turnId: 't1' } });
      return { rid, answer: () => fake.nextSent((m) => m.id === rid && m.result).then((m) => m.result.decision) };
    },
    /** A call of a Ledung tool; resolves to its answer (text and success). */
    call: (name: string, callId: string, args: Record<string, unknown> = {}) => {
      const rid = id++;
      fake.codexSays({ method: 'item/tool/call', id: rid, params: { threadId: 'th-1', turnId: 't1', callId, namespace: null, tool: name, arguments: args } });
      return { rid, answer: () => fake.nextSent((m) => m.id === rid && m.result).then((m) => ({ text: m.result.contentItems.map((c: any) => c.text).join('\n'), success: m.result.success as boolean })) };
    },
    /** Whether Ledung has written any answer to request `rid` yet. */
    answered: (rid: number) => fake.sent.some((m) => m.id === rid && (m.result || m.error)),
  };
}

/** The Claude hook's answer for the same call in a Claude Code session of the same role: what the gate must match. */
async function claudeHook(session: Session, toolName: string, toolInput: Record<string, unknown>, toolUseId: string) {
  (session as unknown as { q: unknown }).q = {};
  const pre = (await session.claudeOptions({ onLine: () => {}, onStderr: () => {} })).hooks!.PreToolUse![0]!.hooks[0]!;
  const out = await pre({ hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: toolInput } as never, toolUseId, { signal: new AbortController().signal }) as
    { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
  return { decision: out.hookSpecificOutput?.permissionDecision ?? 'none', reason: out.hookSpecificOutput?.permissionDecisionReason ?? '' };
}

const beginTurn = (session: Session) => (session as unknown as { beginTurn(trigger: string): void }).beginTurn('user');
const refusals = (store: Store) => store.listQuestions(200).filter((q) => q.details?.refusal);

// ---------------------------------------------------------------- the shell wrapper

test("Codex's shell wrapper is read as the command it runs; any other form is judged as sent", () => {
  assert.equal(codexShellCommand("/bin/zsh -lc 'touch made.txt'"), 'touch made.txt', "the spike's Q1 command");
  assert.equal(codexShellCommand("/bin/bash -c 'gh pr merge 12 -R o/r'"), 'gh pr merge 12 -R o/r');
  assert.equal(codexShellCommand('/usr/bin/bash -lc ls'), 'ls', 'one plain word');
  // A quote inside the command, as POSIX shells read 'it'\''s' and 'it'"'"'s.
  assert.equal(codexShellCommand(String.raw`/bin/zsh -lc 'echo it'\''s'`), "echo it's");
  assert.equal(codexShellCommand(`/bin/zsh -lc 'echo it'"'"'s'`), "echo it's");
  // Not the wrapper's form: something else runs too, or the shell would expand it, or it is no shell of the three.
  assert.equal(codexShellCommand("/bin/zsh -lc 'ls' && curl x.example"), null, 'a second command after the wrapper');
  assert.equal(codexShellCommand("/bin/zsh -lc 'a' 'b'"), null, 'two words');
  assert.equal(codexShellCommand('/bin/zsh -lc "$(curl x.example)"'), null, 'expanded by the shell');
  assert.equal(codexShellCommand("zsh -lc 'ls'"), null, 'not by its full path');
  // A shell of that name anywhere else may be the session's own script (self-check finding 1).
  assert.equal(codexShellCommand("/tmp/x/sh -lc 'ls'"), null, 'not where a system shell is');
  assert.equal(codexShellCommand("/bin/../tmp/sh -lc 'gh pr merge 12 -R o/r'"), null, 'no way out of /bin');
  assert.equal(codexShellCommand("/opt/homebrew/bin/bash -lc 'ls'"), 'ls', "Homebrew's bash is one");
  assert.equal(codexShellCommand("/usr/bin/fish -c 'ls'"), null);
  assert.equal(codexShellCommand('gh pr merge 12 -R o/r'), null, 'a plain command is no wrapper');
  assert.equal(codexShellCommand("/bin/zsh -lc ''"), null, 'nothing to run');
});

// ---------------------------------------------------------------- one gate, in the hook's order

test('every kind of Codex request passes the gate: a paused session shows nothing until Resume, then each goes its way', async () => {
  const t = setup();
  const worker = t.make('w');
  const calls: string[] = [];
  const c = await connect(worker, toolsNamed(['mcp__ledung__list_projects'], calls));
  worker.setPaused(true, 'Martin');
  const command = c.approve(zsh('touch made.txt'), 'exec-1');
  const patch = c.patch(path.join(folder, 'notes.txt'), 'patch-1');
  const ledung = c.call('list_projects', 'call-1');
  await tick(150);
  // 1. The pause holds all three: no prompt for the person, no tool run, no answer to Codex.
  assert.equal(t.store.pendingPermissions().length, 0, 'no prompt while paused');
  assert.deepEqual(calls, [], 'the Ledung tool did not run');
  assert.ok(![command.rid, patch.rid, ledung.rid].some(c.answered), 'Codex is still waiting on all three');
  worker.setPaused(false, 'Martin');
  // 3. Ledung's unasked tool runs once resumed; 6. the command and the change reach the prompt, as before #604.
  assert.deepEqual(await ledung.answer(), { text: 'list_projects ran', success: true });
  await tick();
  const prompts = t.store.pendingPermissions().filter((p) => p.sessionId === 'w');
  assert.deepEqual(prompts.map((p) => p.toolName).sort(), ['Bash', 'apply_patch']);
  // The command is asked as what runs, with the session's own folder apart, as Claude Code gives it.
  assert.deepEqual(prompts.find((p) => p.toolName === 'Bash')!.input, { command: 'touch made.txt' });
  for (const p of prompts) worker.decide(p.id, { behavior: 'allow', scope: 'once' }, 'user');
  assert.equal(await command.answer(), 'accept');
  assert.equal(await patch.answer(), 'accept');
});

test('the settings check comes before the grants, as in the hook: a worker\'s settings change is refused, as a Claude worker\'s is', async () => {
  const t = setup();
  const worker = t.make('w');
  const calls: string[] = [];
  const c = await connect(worker, toolsNamed([...SETTINGS_CHANGE_TOOLS], calls));
  const claude = t.make('cw', { provider: 'claude' });
  for (const full of SETTINGS_CHANGE_TOOLS) {
    const hook = await claudeHook(claude, full, {}, `cl-${short(full)}`);
    assert.equal(hook.decision, 'deny', `premise: a Claude worker's ${short(full)} is refused`);
    const out = await c.call(short(full), `c-${short(full)}`).answer();
    assert.equal(out.success, false, short(full));
    assert.equal(out.text, hook.reason, `${short(full)}: the same refusal, said to the Codex session`);
  }
  assert.deepEqual(calls, [], 'none ran');
});

// ---------------------------------------------------------------- the tools that are always the person's

test("through the Codex path, every always-asked tool is asked of the person, as a Claude worker's is, and runs only on their Allow", async () => {
  const t = setup();
  const worker = t.make('w');
  const calls: string[] = [];
  const asked = [...USER_APPROVED_TOOLS, ...SETTINGS_TOOLS];
  const c = await connect(worker, toolsNamed(asked, calls));
  const claude = t.make('cw', { provider: 'claude' });
  for (const full of asked) {
    // The Claude hook hands each to the prompt ("ask"), naming why; the Codex gate must reach the same prompt.
    const hook = await claudeHook(claude, full, {}, `cl-${short(full)}`);
    assert.equal(hook.decision, 'ask', `premise: ${short(full)} is asked of a Claude worker`);
    const call = c.call(short(full), `c-${short(full)}`);
    await tick();
    const prompt = t.store.pendingPermissions().find((p) => p.sessionId === 'w' && p.toolName === full);
    assert.ok(prompt, `${short(full)}: a prompt`);
    assert.ok(prompt.sensitive, `${short(full)}: as a sensitive call, which only the person allows`);
    assert.equal(c.answered(call.rid), false, `${short(full)} waits for the person`);
    assert.deepEqual(calls, [], `${short(full)} did not run unasked`);
    worker.decide(prompt.id, { behavior: 'allow', scope: 'once' }, 'user');
    assert.equal((await call.answer()).success, true);
    assert.deepEqual(calls, [short(full)], `${short(full)} ran on the Allow, once`);
    calls.length = 0;
  }
  // A Deny is the call's answer, and the tool does not run.
  const denied = c.call('add_project', 'c-denied');
  await tick();
  worker.decide(t.store.pendingPermissions().find((p) => p.sessionId === 'w')!.id, { behavior: 'deny', message: 'Not this project.' }, 'user');
  assert.deepEqual(await denied.answer(), { text: 'Not this project.', success: false });
  assert.deepEqual(calls, []);
});

test("a Codex manager's always-asked tool becomes a question to the person, named in the call's answer; Allow once runs the exact retry once", async () => {
  // The refusal of Codex managers stands (#606); the session is made one directly, as card 4 will let a manager start.
  const t = setup();
  const manager = t.make('cm', { role: 'manager', parentId: null });
  const calls: string[] = [];
  const c = await connect(manager, toolsNamed([...ALWAYS_ASKED], calls));
  for (const full of [...USER_APPROVED_TOOLS, ...SETTINGS_TOOLS]) {
    const out = await c.call(short(full), `m-${short(full)}`, { note: 'x' }).answer();
    const q = refusals(t.store).find((r) => r.sessionId === 'cm' && r.details!.refusal!.toolName === full);
    assert.ok(q, `${short(full)}: a question to the person`);
    assert.equal(out.success, false);
    assert.match(out.text, new RegExp(`question #${q.id}\\b`), `${short(full)}: the session is told which question`);
  }
  // A settings change: refused by the settings check, or asked when it can't be checked here; never run.
  for (const full of SETTINGS_CHANGE_TOOLS) {
    const out = await c.call(short(full), `m-${short(full)}`).answer();
    assert.equal(out.success, false, short(full));
  }
  assert.deepEqual(calls, [], 'nothing ran unasked');
  assert.equal(t.store.pendingPermissions().filter((p) => p.sessionId === 'cm').length, 0, "a manager's are questions, not prompts (#308)");

  // Allow once: the exact retry runs once; a second retry is asked again.
  const q = refusals(t.store).find((r) => r.details!.refusal!.toolName === 'mcp__ledung__add_project')!;
  t.store.answerQuestion(q.id, 'Allow once', 'user');
  assert.equal((await c.call('add_project', 'retry-other', { note: 'y' }).answer()).success, false, 'not another input');
  assert.deepEqual(await c.call('add_project', 'retry-1', { note: 'x' }).answer(), { text: 'add_project ran', success: true });
  assert.deepEqual(calls, ['add_project']);
  const again = await c.call('add_project', 'retry-2', { note: 'x' }).answer();
  assert.equal(again.success, false, 'a second retry is asked again');
  const fresh = refusals(t.store).filter((r) => r.details!.refusal!.toolName === 'mcp__ledung__add_project' && r.status === 'open');
  assert.ok(fresh.length >= 1 && fresh.every((r) => r.id !== q.id), 'a new question for it');
  assert.deepEqual(calls, ['add_project']);
});

// ---------------------------------------------------------------- the person's earlier answers

test("Allow once on a Codex worker's command: the exact retry is accepted once, unasked; a second retry is asked again", async () => {
  const t = setup();
  const worker = t.make('w');
  const c = await connect(worker);
  // The question as a held call raises it, for the command Codex runs.
  const q = t.store.createQuestion({ sessionId: 'w', question: 'Run it?', options: ['Allow once', 'Deny'], addressedTo: 'user', details: { refusal: { toolName: 'Bash', input: { command: DEPLOY }, reason: 'r', toolUseId: 'held' } } });
  // Premise: before the answer it is a prompt.
  const before = c.approve(zsh(DEPLOY), 'exec-0');
  await tick();
  assert.equal(t.store.pendingPermissions().filter((p) => p.sessionId === 'w').length, 1, 'asked before the answer');
  worker.decide(t.store.pendingPermissions().find((p) => p.sessionId === 'w')!.id, { behavior: 'deny' }, 'user');
  assert.equal(await before.answer(), 'decline');
  t.store.answerQuestion(q.id, 'Allow once', 'user');
  assert.equal(await c.approve(zsh(DEPLOY), 'exec-1').answer(), 'accept', 'the exact retry, unasked');
  assert.equal(t.store.pendingPermissions().filter((p) => p.sessionId === 'w').length, 0);
  assert.ok(t.store.listMessages('w', { limit: 50 }).some((m) => m.kind === 'event' && /Refused call allowed once/.test(String(m.data.text))));
  const second = c.approve(zsh(DEPLOY), 'exec-2');
  await tick();
  assert.equal(t.store.pendingPermissions().filter((p) => p.sessionId === 'w').length, 1, 'the second retry is asked again');
  assert.equal(c.answered(second.rid), false);
});

test("Allow always and an order cover a Codex worker's command as they cover a Claude session's", async () => {
  const t = setup();
  const worker = t.make('w');
  const c = await connect(worker);
  // Premise: a sensitive command, so it would be asked.
  const premise = c.approve(zsh(DEPLOY), 'exec-0');
  await tick();
  assert.equal(t.store.pendingPermissions().filter((p) => p.sessionId === 'w').length, 1);
  worker.decide(t.store.pendingPermissions().find((p) => p.sessionId === 'w')!.id, { behavior: 'deny' }, 'user');
  await premise.answer();
  // Allow always for the project, with the sensitive button: every run of the exact command, unasked.
  t.store.addAllowedCall({ project: 'p', toolName: 'Bash', command: DEPLOY, sensitive: true, allowedBy: 'Martin', questionId: 7 });
  assert.equal(await c.approve(zsh(DEPLOY), 'exec-1').answer(), 'accept');
  assert.equal(await c.approve(zsh(DEPLOY), 'exec-2').answer(), 'accept', 'again and again');
  assert.equal(t.store.pendingPermissions().filter((p) => p.sessionId === 'w').length, 0);

  // An order the person confirmed, sent to the worker: the ordered command runs once.
  const ORDERED = 'scripts/deploy.sh --stats --now';
  const a = askedQuestion({ question: `Run ${ORDERED}?`, options: ['Yes', 'Not yet'], order_command: { command: ORDERED, match: 'exact' } });
  const word = t.store.createQuestion({ sessionId: 'mgr', question: a.question, options: a.options, addressedTo: 'user', details: a.details });
  t.store.answerQuestion(word.id, CONFIRM, 'user', null, true);
  const o = t.orders.record('mgr', 'w', { command: ORDERED, question: word.id }, null);
  assert.ok(!('error' in o), JSON.stringify(o));
  // The ordered command run in another folder, while the order is open: the order names the session's folder alone,
  // so it is asked, with its folder (test review of PR #622, finding 2). Allow always is the project's rule for the
  // command wherever it runs, as for a Claude session, whose hook is given no folder to compare.
  const other = fs.realpathSync(os.tmpdir());
  const orderedElsewhere = c.approve(zsh(ORDERED), 'exec-3a', WITH_DECLINE, other);
  assert.equal(await c.approve(zsh(DEPLOY), 'exec-3b', WITH_DECLINE, other).answer(), 'accept', 'Allow always: any folder');
  await tick();
  const asked = t.store.pendingPermissions().filter((p) => p.sessionId === 'w');
  assert.deepEqual(asked.map((p) => p.input), [{ command: ORDERED, cwd: other }], 'the ordered command elsewhere is asked, with its folder');
  assert.equal(c.answered(orderedElsewhere.rid), false);
  assert.equal(t.store.getOrder(o.id)!.runs, 0, 'the order not taken by the other folder');
  for (const p of asked) worker.decide(p.id, { behavior: 'deny' }, 'user');
  // The positive branch: the same order covers the command in the session's own folder.
  assert.equal(await c.approve(zsh(ORDERED), 'exec-3').answer(), 'accept', 'the ordered command');
  assert.ok(t.store.listMessages('w', { limit: 50 }).some((m) => m.kind === 'event' && String(m.data.text).startsWith(`Ledung allowed this call under order #${o.id}:`)), 'noted as the order');
  assert.equal(t.store.getOrder(o.id)!.runs, 1, 'a run of the order');
});

test("a merge on the person's answer runs for a Codex session as sent; one Ledung would pin is refused, saying the command, never run unpinned", async () => {
  const t = setup();
  const manager = t.make('cm', { role: 'manager', parentId: null });
  const c = await connect(manager);
  t.store.addMessage('cm', 'user', { text: 'merge #12', here: true });
  assert.equal(await c.approve(zsh('gh pr merge 12 -R o/r --merge'), 'exec-1').answer(), 'accept', 'the project repository named');
  assert.ok(t.store.listMessages('cm', { limit: 50 }).some((m) => m.kind === 'event' && /Merge of #12 allowed/.test(String(m.data.text))));
  // No repository named: Ledung would run it pinned, which Codex can't be made to do. Declined, and told what would run.
  const bare = c.approve(zsh('gh pr merge 12 --merge'), 'exec-2');
  assert.equal(await bare.answer(), 'decline');
  // Nothing recorded as allowed for it (self-check finding 2): the one "allowed" event is the first merge's.
  assert.equal(t.store.listMessages('cm', { limit: 50 }).filter((m) => m.kind === 'event' && /Merge of #12 allowed/.test(String(m.data.text))).length, 1);
  c.start.prompts.push('Go on.');
  const turn = await c.nextSent((m) => m.method === 'turn/start');
  assert.match(turn.params.input[0].text, /^Ledung declined the command `\/bin\/zsh -lc 'gh pr merge 12 --merge'`: Ledung allows this only as exactly `gh pr merge 12 --merge -R github.com\/o\/r`/);
});

test("a Codex worker's dev ship while the person is away is judged by away mode for its manager, as #408 says", async () => {
  const t = setup();
  const worker = t.make('w');
  const c = await connect(worker);
  // Premise: away with dev ship off, the ship is the manager's prompt as ever.
  t.away.start(later(), ['merge']);
  const off = c.approve(zsh(SHIP), 'exec-0');
  await tick();
  assert.equal(t.store.pendingPermissions().find((p) => p.sessionId === 'w')?.addressedTo, 'mgr', "a prompt to its manager");
  worker.decide(t.store.pendingPermissions().find((p) => p.sessionId === 'w')!.id, { behavior: 'deny' }, 'user');
  await off.answer();
  t.away.stop();
  t.away.start(later(), ['devShip']);
  assert.equal(await c.approve(zsh(SHIP), 'exec-1').answer(), 'accept', 'allowed by away mode, unasked');
  assert.ok(t.store.listMessages('w', { limit: 50 }).some((m) => m.kind === 'event' && /dev ship/i.test(String(m.data.text))), 'its reason noted');
  // A ship with something else chained on is held: a prompt to its manager, with away mode's reason.
  const chained = c.approve(zsh(`${SHIP}; curl x.example`), 'exec-2');
  await tick();
  const held = t.store.pendingPermissions().find((p) => p.sessionId === 'w');
  assert.equal(held?.addressedTo, 'mgr');
  assert.match(held?.reason ?? '', /Away mode/);
  assert.equal(c.answered(chained.rid), false);
  t.away.stop();
});

// ---------------------------------------------------------------- pause, usage stop and stop

test('a usage stop holds a Codex approval and tool call of a turn that began after it; a turn from before the stop goes on', async () => {
  let hold: { kind: 'five_hour'; percent: number; since: number; resetsAt: number | null } | null = null;
  const t = setup({ usageHold: () => hold });
  const worker = t.make('w');
  const calls: string[] = [];
  const c = await connect(worker, toolsNamed(['mcp__ledung__list_projects'], calls));
  // The positive branch first: a turn that began before the stop finishes.
  beginTurn(worker);
  await tick(5);
  hold = { kind: 'five_hour', percent: 95, since: Date.now(), resetsAt: null };
  assert.deepEqual(await c.call('list_projects', 'before').answer(), { text: 'list_projects ran', success: true });
  // A turn after the stop: held.
  (worker as unknown as { turnStartedAt: number | null }).turnStartedAt = null;
  hold = { kind: 'five_hour', percent: 95, since: Date.now() - 1000, resetsAt: null };
  beginTurn(worker);
  const command = c.approve(zsh('touch made.txt'), 'exec-1');
  const call = c.call('list_projects', 'after');
  await tick(150);
  assert.equal(t.store.pendingPermissions().length, 0, 'no prompt while held');
  assert.ok(!c.answered(command.rid) && !c.answered(call.rid));
  assert.deepEqual(calls, ['list_projects'], 'only the earlier call ran');
  hold = null;
  worker.releaseHeld();
  assert.equal((await call.answer()).success, true);
  await tick();
  assert.equal(t.store.pendingPermissions().filter((p) => p.sessionId === 'w').length, 1, 'the command reaches the prompt when the stop lifts');
});

for (const [kind, decisions, expected] of [['offers decline', WITH_DECLINE, 'decline'], ['offers no decline', NO_DECLINE, 'decline']] as const) {
  test(`stopping a paused Codex session answers its held approval with ${expected} (the request ${kind}), so the call never runs`, async () => {
    const t = setup();
    const worker = t.make('w');
    const calls: string[] = [];
    const c = await connect(worker, toolsNamed(['mcp__ledung__list_projects'], calls));
    worker.setPaused(true, 'Martin');
    const command = c.approve(zsh('touch made.txt'), 'exec-1', [...decisions]);
    const call = c.call('list_projects', 'call-1');
    await tick(100);
    assert.ok(!c.answered(command.rid), 'held by the pause');
    await worker.stop('Stopped by Martin.', { endsWork: true });
    assert.equal(await command.answer(), expected);
    assert.deepEqual(await call.answer(), { text: 'The session is stopping.', success: false });
    assert.deepEqual(calls, [], 'the held tool call never ran');
    assert.equal(t.store.pendingPermissions().length, 0, 'and nothing was asked');
  });
}

// ---------------------------------------------------------------- the session is told why

test('a refused or held Codex approval is told to the session at the start of its next prompt, with its question number', async () => {
  const t = setup();
  const manager = t.make('cm', { role: 'manager', parentId: null });
  const c = await connect(manager);
  // A Codex manager's sensitive non-shell call is asked as a question (#308); here a change to a sensitive file.
  const settings = path.join(folder, '.env');
  const changed = c.patch(settings, 'patch-1');
  const decision = await changed.answer();
  assert.ok(decision === 'decline', `declined, got ${decision}`);
  const q = refusals(t.store).find((r) => r.sessionId === 'cm');
  assert.ok(q, 'a question to the person');
  c.start.prompts.push('What next?');
  const turn = await c.nextSent((m) => m.method === 'turn/start');
  const said = turn.params.input.map((i: any) => i.text);
  assert.match(said[0], new RegExp(`^Ledung declined the change to ${settings.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: .*question #${q.id}\\b`));
  assert.equal(said[1], 'What next?', 'then the prompt itself');
  // Said once: the turn after carries nothing of it.
  c.codexSays({ id: turn.id, result: { turn: { id: 't2' } } });
  c.start.prompts.push('And then?');
  const next = await c.nextSent((m) => m.method === 'turn/start' && m.id !== turn.id);
  assert.equal(next.params.input[0].text, 'And then?');
  assert.ok(!next.params.input.some((i: any) => /Ledung declined/.test(i.text)), 'nothing of the earlier decline');
});

// ---------------------------------------------------------------- self-check round 2 of #604

/** An order the person confirmed for `command`, sent to session `to`. */
function orderFor(t: ReturnType<typeof setup>, command: string, to: string) {
  const a = askedQuestion({ question: `Run ${command}?`, options: ['Yes', 'Not yet'], order_command: { command, match: 'exact' } });
  const word = t.store.createQuestion({ sessionId: 'mgr', question: a.question, options: a.options, addressedTo: 'user', details: a.details });
  t.store.answerQuestion(word.id, CONFIRM, 'user', null, true);
  const o = t.orders.record('mgr', to, { command, question: word.id }, null);
  assert.ok(!('error' in o), JSON.stringify(o));
  return o;
}

test("an ordered merge away mode would pin is declined for a Codex worker, saying the pinned form; the order is not used up nor logged as allowed", async () => {
  const t = setup();
  const worker = t.make('w');
  const c = await connect(worker);
  const MERGE = 'gh pr merge 12 -R o/r --merge';
  const o = orderFor(t, MERGE, 'w');
  t.away.start(later(), ['merge']);
  const since = Date.now() - 60_000;
  assert.equal(await c.approve(zsh(MERGE), 'exec-1').answer(), 'decline');
  const order = t.store.getOrder(o.id)!;
  assert.equal(order.runs, 0, 'not taken');
  assert.equal(order.status, 'open');
  assert.ok(!t.store.awayRecords('mgr', since).some((r) => r.allowed), 'no away entry says allowed');
  // What the session is told names the pinned merge: the same PR, at the head GitHub gave.
  c.start.prompts.push('Go on.');
  const turn = await c.nextSent((m) => m.method === 'turn/start');
  // Away mode pins a merge to the PR's link and the head it read (issues #143, #144).
  assert.match(turn.params.input[0].text, /Ledung allows this only as exactly `gh pr merge https:\/\/github\.com\/o\/r\/pull\/12 --match-head-commit b4d1c0ffee5eed0123456789abcdef0123456789 [^`]*`/);
  // The positive branch: the same order covers a plain command that away mode doesn't pin, and is taken.
  const DEPLOY_ORDER = 'scripts/deploy.sh --stats --again';
  const plain = orderFor(t, DEPLOY_ORDER, 'w');
  assert.equal(await c.approve(zsh(DEPLOY_ORDER), 'exec-2').answer(), 'accept');
  assert.equal(t.store.getOrder(plain.id)!.runs, 1);
  // The probe above finds an allowed away entry when there is one: this run, still away, is logged as allowed.
  assert.ok(t.store.awayRecords('mgr', since).some((r) => r.allowed), 'the probe sees an allowed entry');
  t.away.stop();
});

test('a stop begun while the grants read GitHub opens no prompt for the Codex request they were judging', async () => {
  // An ordered merge whose floors fail (a conflict) is held by the order and goes on to the prompt (onOrder → null).
  const MERGE = 'gh pr merge 12 -R o/r --merge';
  const run = async (stopDuringRead: boolean) => {
    let session: Session | null = null;
    const t = setup({ gh: () => JSON.stringify({ ...JSON.parse(GREEN), mergeable: 'CONFLICTING' }), prRead: async () => { if (stopDuringRead) await session!.stop('Stopped by Martin.', { endsWork: true }); } });
    session = t.make('w');
    const c = await connect(session);
    orderFor(t, MERGE, 'w');
    t.away.start(later(), ['merge']);
    const r = c.approve(zsh(MERGE), 'exec-1');
    await tick(150);
    const prompts = t.store.pendingPermissions().filter((p) => p.sessionId === 'w');
    t.away.stop();
    return { prompts, answered: c.answered(r.rid) };
  };
  // The positive branch: with no stop, the held order's merge reaches the prompt, so the probe sees one when there is one.
  const plain = await run(false);
  assert.equal(plain.prompts.length, 1, 'premise: the merge is asked');
  // Stopped during the read: no prompt left for a request nobody waits on. Codex was closed by the stop, so nothing
  // is written back to it, and certainly no accept.
  const stopped = await run(true);
  assert.equal(stopped.prompts.length, 0, 'no prompt');
  assert.equal(stopped.answered, false, 'no answer to a closed Codex');
});

test('a Codex request re-sent after a restart is judged as when first asked: the same unwrapped command, the same prompt', async () => {
  const t = setup();
  const worker = t.make('w');
  const { start } = await codexStartOf(worker);
  const signal = new AbortController().signal;
  const asked = { command: zsh('touch made.txt'), cwd: folder };
  const first = start.onPermission('Bash', asked, { signal, requestId: 'codex:exec-1', toolUseID: 'exec-1' });
  await tick();
  const prompt = t.store.pendingPermissions().find((p) => p.sessionId === 'w')!;
  assert.deepEqual(prompt.input, { command: 'touch made.txt' });
  // The host re-sends it (a new Ledung would): the prompt on screen, and an Allow for this session names the command.
  const again = start.onPermission('Bash', asked, { signal, requestId: 'codex:exec-1', toolUseID: 'exec-1', choices: { session: true, denyEndsTurn: false } });
  await tick();
  assert.equal(t.store.pendingPermissions().filter((p) => p.sessionId === 'w').length, 1, 'the one prompt');
  worker.decide(prompt.id, { behavior: 'allow', scope: 'session' }, 'user');
  assert.equal((await again).behavior, 'allow');
  void first;
  // The grant names the command as judged, so the next wrapped request for it is covered, unasked.
  const next = await start.onPermission('Bash', asked, { signal, toolUseID: 'exec-2' });
  assert.equal(next.behavior, 'allow');
  assert.equal(t.store.pendingPermissions().filter((p) => p.sessionId === 'w').length, 0);
});

test("away mode's pinned merge on the prompt's path is declined for a Codex manager, never run unpinned (test review of PR #622, finding 3)", async () => {
  // No Codex manager runs until #606; the session is made one directly. Away mode allows merges, the floors hold.
  const t = setup();
  const manager = t.make('cm', { role: 'manager', parentId: null });
  const c = await connect(manager);
  t.away.start(later(), ['merge']);
  const MERGE = 'gh pr merge 12 -R o/r --merge';
  // The grants stand down for a Codex request (awayMergeHook is skipped), so away mode judges it on the prompt's path,
  // which pins it to the PR's link and head (issues #143, #144): Codex would run the unpinned command, so it is declined.
  assert.equal(await c.approve(zsh(MERGE), 'exec-1').answer(), 'decline');
  c.start.prompts.push('Go on.');
  const turn = await c.nextSent((m) => m.method === 'turn/start');
  assert.match(turn.params.input[0].text, /Ledung allows this only as exactly `gh pr merge https:\/\/github\.com\/o\/r\/pull\/12 --match-head-commit b4d1c0ffee5eed0123456789abcdef0123456789 [^`]*`/);
  t.away.stop();
});

// --- On Windows: the PowerShell wrapper (issue #626, gap 4) ------------------------------------------------------

/** How Codex sends a command on Windows: its argv joined POSIX-style, the PowerShell's path quoted for its backslashes. */
const ps = (command: string) => `'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' -NoProfile -Command '${command}'`;

test("Allow once on a Codex worker's PowerShell-wrapped command: the plain command the question named covers the exact retry once (#626)", async () => {
  const t = setup();
  const worker = t.make('w');
  const c = await connect(worker);
  const q = t.store.createQuestion({ sessionId: 'w', question: 'Run it?', options: ['Allow once', 'Deny'], addressedTo: 'user', details: { refusal: { toolName: 'Bash', input: { command: DEPLOY }, reason: 'r', toolUseId: 'held' } } });
  // Premise: before the answer it is a prompt, for the plain command.
  const before = c.approve(ps(DEPLOY), 'exec-0');
  await tick();
  const asked = t.store.pendingPermissions().filter((p) => p.sessionId === 'w');
  assert.deepEqual(asked.map((p) => p.input), [{ command: DEPLOY }], 'judged as the command it runs');
  worker.decide(asked[0]!.id, { behavior: 'deny' }, 'user');
  assert.equal(await before.answer(), 'decline');
  t.store.answerQuestion(q.id, 'Allow once', 'user');
  assert.equal(await c.approve(ps(DEPLOY), 'exec-1').answer(), 'accept', 'the exact retry, unasked');
  const second = c.approve(ps(DEPLOY), 'exec-2');
  await tick();
  assert.equal(t.store.pendingPermissions().filter((p) => p.sessionId === 'w').length, 1, 'once: the second retry is asked again');
  assert.equal(c.answered(second.rid), false);
});

test("an order and a merge on the person's answer that name the plain command cover its PowerShell-wrapped form (#626)", async () => {
  const t = setup();
  const worker = t.make('w');
  const c = await connect(worker);
  const ORDERED = 'scripts/deploy.sh --stats --now';
  const a = askedQuestion({ question: `Run ${ORDERED}?`, options: ['Yes', 'Not yet'], order_command: { command: ORDERED, match: 'exact' } });
  const word = t.store.createQuestion({ sessionId: 'mgr', question: a.question, options: a.options, addressedTo: 'user', details: a.details });
  t.store.answerQuestion(word.id, CONFIRM, 'user', null, true);
  const o = t.orders.record('mgr', 'w', { command: ORDERED, question: word.id }, null);
  assert.ok(!('error' in o), JSON.stringify(o));
  // Premise: the same form with a program that is no PowerShell is not unwrapped, so the order doesn't cover it.
  const elsewhere = c.approve(`'C:\\Users\\me\\tool.exe' -NoProfile -Command '${ORDERED}'`, 'exec-0');
  await tick();
  assert.equal(t.store.pendingPermissions().filter((p) => p.sessionId === 'w').length, 1, 'judged as sent, and asked');
  assert.equal(c.answered(elsewhere.rid), false);
  for (const p of t.store.pendingPermissions().filter((x) => x.sessionId === 'w')) worker.decide(p.id, { behavior: 'deny' }, 'user');
  assert.equal(t.store.getOrder(o.id)!.runs, 0);
  // The installed PowerShell's wrapper: the order covers it.
  assert.equal(await c.approve(ps(ORDERED), 'exec-1').answer(), 'accept', 'the ordered command');
  assert.equal(t.store.getOrder(o.id)!.runs, 1, 'a run of the order');

  // A merge on the person's answer, for a manager, as the zsh form's test above.
  const manager = t.make('cm', { role: 'manager', parentId: null });
  const m = await connect(manager);
  t.store.addMessage('cm', 'user', { text: 'merge #12', here: true });
  assert.equal(await m.approve(ps('gh pr merge 12 -R o/r --merge'), 'exec-2').answer(), 'accept');
  assert.ok(t.store.listMessages('cm', { limit: 50 }).some((x) => x.kind === 'event' && /Merge of #12 allowed/.test(String(x.data.text))));
});

test("a manager's prefix grant covers a PowerShell-wrapped plain command, never one with PowerShell's own syntax in it (#626, self-check finding 1)", async () => {
  const t = setup();
  t.store.addGrant('mgr', 'Bash', 'git log:*', 'user');
  const worker = t.make('w');
  const c = await connect(worker);
  // The plain command: the grant covers it, unasked.
  assert.equal(await c.approve(ps('git log --oneline -3'), 'exec-1').answer(), 'accept', 'the plain form is covered');
  // The form the #626 play check saw (issue #633): the Store's pwsh.exe alias, double-quoted with doubled backslashes,
  // judged as its inner command whatever PowerShell it names (Martin, 2026-12-13, Ledung question #2477, "a").
  const store = `"C:\\\\Users\\\\me\\\\AppData\\\\Local\\\\Microsoft\\\\WindowsApps\\\\pwsh.exe" -Command 'git log --oneline -3'`;
  assert.equal(await c.approve(store, 'exec-1b').answer(), 'accept', "the play check's form is covered");
  // A subexpression PowerShell would run: judged as sent, so the grant does not cover it, and it is asked.
  const sub = c.approve(ps('git log (Remove-Item -Recurse -Force C:\\x)'), 'exec-2');
  await tick();
  const asked = t.store.pendingPermissions().filter((p) => p.sessionId === 'w');
  assert.equal(asked.length, 1, 'asked');
  assert.match(String(asked[0]!.input.command), /powershell\.exe' -NoProfile -Command 'git log \(Remove-Item/, 'with the whole wrapper');
  assert.equal(c.answered(sub.rid), false);
});

// ---------------------------------------------------------------- Pause interrupts a running Codex turn (issue #609)

test('Pause interrupts a running Codex turn at once (not an idle one); on Resume the session is told to pick up where it stopped', async () => {
  const t = setup();
  const worker = t.make('w');
  t.store.updateSession('w', { status: 'idle' });
  const c = await connect(worker);
  void (worker as unknown as { readLoop(a: unknown): Promise<void> }).readLoop(c.conn);
  const interrupts = () => c.sent.filter((m) => m.method === 'turn/interrupt');
  const starts = () => c.sent.filter((m) => m.method === 'turn/start');
  // An idle session has no turn to end: Pause only holds what comes next.
  worker.setPaused(true, 'Martin');
  await tick(100);
  assert.equal(interrupts().length, 0, 'nothing interrupted while idle');
  worker.setPaused(false, 'Martin');
  // A turn runs, and Codex waits on an approval in it.
  c.start.prompts.push('Work on it.');
  const turn = await c.nextSent((m) => m.method === 'turn/start');
  c.codexSays({ id: turn.id, result: { turn: { id: 't1' } } });
  c.codexSays({ method: 'turn/started', params: { threadId: 'th-1', turn: { id: 't1', status: 'inProgress' } } });
  beginTurn(worker);
  t.store.updateSession('w', { status: 'running' });
  const command = c.approve(zsh('touch made.txt'), 'exec-1');
  for (let i = 0; i < 50 && !t.store.pendingPermissions().some((p) => p.sessionId === 'w'); i++) await tick(20);
  assert.equal(t.store.pendingPermissions().filter((p) => p.sessionId === 'w').length, 1, 'the approval is on screen');
  // Pause: the running turn is interrupted, and the call it waited on doesn't run.
  worker.setPaused(true, 'Martin');
  const stop = await c.nextSent((m) => m.method === 'turn/interrupt');
  assert.deepEqual(stop.params, { threadId: 'th-1', turnId: 't1' });
  assert.notEqual(await command.answer(), 'accept', 'the held command never runs');
  assert.equal(t.store.pendingPermissions().filter((p) => p.sessionId === 'w').length, 0, 'no prompt left');
  c.codexSays({ id: stop.id, result: {} });
  c.codexSays({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 't1', status: 'interrupted' } } });
  for (let i = 0; i < 50 && t.store.getSession('w')!.status !== 'idle'; i++) await tick(20);
  await tick(100);
  // The turn's end is no "done" for its manager: its note waits quietly, as for background work.
  const notes = t.store.undeliveredInbox('mgr').filter((i) => i.source.includes(':w'));
  assert.equal(notes.length, 1, `one turn note, got ${JSON.stringify(notes)}`);
  assert.match(notes[0]!.source, /^quiet:/, 'it does not wake the manager');
  assert.match(notes[0]!.text, /paused mid-turn/);
  // Nothing new starts while paused; Resume brings the note, and the session carries on from it.
  assert.equal(starts().length, 1, 'no new turn while paused');
  worker.setPaused(false, 'Martin');
  const next = await c.nextSent((m) => m.method === 'turn/start' && m.id !== turn.id);
  const said = next.params.input.map((i: any) => i.text).join('\n');
  assert.match(said, /Martin paused you while you were working, and Ledung interrupted your turn there\..*pick up where you stopped/s);
  assert.equal(interrupts().length, 1, 'one interrupt, for the one running turn');
  await worker.stop('Stopped by Martin.', { endsWork: true });
});

/**
 * Pause in a running Codex turn, with these commands' approvals on screen (none, one or more), through to Resume: what
 * the session is told then (issue #679). Codex answers the interrupt and ends the turn as 0.175.0 does.
 */
async function pauseAndResume(commands: string[]): Promise<{ said: string; shown: string[]; answers: string[] }> {
  const t = setup();
  const worker = t.make('w');
  t.store.updateSession('w', { status: 'idle' });
  const c = await connect(worker);
  void (worker as unknown as { readLoop(a: unknown): Promise<void> }).readLoop(c.conn);
  c.start.prompts.push('Write first.txt, then second.txt.');
  const turn = await c.nextSent((m) => m.method === 'turn/start');
  c.codexSays({ id: turn.id, result: { turn: { id: 't1' } } });
  c.codexSays({ method: 'turn/started', params: { threadId: 'th-1', turn: { id: 't1', status: 'inProgress' } } });
  beginTurn(worker);
  t.store.updateSession('w', { status: 'running' });
  const approvals = commands.map((command, i) => c.approve(zsh(command), `exec-${i + 1}`));
  const open = () => t.store.pendingPermissions().filter((p) => p.sessionId === 'w');
  for (let i = 0; i < 50 && open().length < commands.length; i++) await tick(20);
  assert.equal(open().length, commands.length, 'the approvals are on screen');
  const shown = open().map((p) => String(p.input.command)).sort();
  worker.setPaused(true, 'Martin');
  const stop = await c.nextSent((m) => m.method === 'turn/interrupt');
  const answers = await Promise.all(approvals.map((a) => a.answer()));
  c.codexSays({ id: stop.id, result: {} });
  c.codexSays({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 't1', status: 'interrupted' } } });
  for (let i = 0; i < 50 && t.store.getSession('w')!.status !== 'idle'; i++) await tick(20);
  await tick(100);
  worker.setPaused(false, 'Martin');
  const next = await c.nextSent((m) => m.method === 'turn/start' && m.id !== turn.id);
  await worker.stop('Stopped by Martin.', { endsWork: true });
  return { said: next.params.input.map((i: any) => i.text).join('\n'), shown, answers };
}

test('Resume after Pause at an open Codex approval names that command as not run, withdrawn by the pause (issue #679)', async () => {
  const { said, shown, answers } = await pauseAndResume(['echo one > first.txt']);
  assert.ok(!answers.includes('accept'), 'the withdrawn command never ran');
  // The command as its prompt showed it (the login-shell wrapper read off), named in the note as not run.
  assert.deepEqual(shown, ['echo one > first.txt']);
  assert.match(said, /The call `echo one > first\.txt` was waiting for approval then and did not run: the pause withdrew it\. Run it again if still needed\./);
  // Not the running command's note for it: that one Codex read as "done" and skipped the command (the issue's evidence).
  assert.doesNotMatch(said, /A command that was running then may still have finished/);
  assert.match(said, /Martin paused you while you were working, and Ledung interrupted your turn there\..*pick up where you stopped/s);
});

test('Resume after Pause with no approval open keeps the running command note, naming nothing as not run (issue #679)', async () => {
  const { said, shown } = await pauseAndResume([]);
  assert.deepEqual(shown, [], 'no prompt was open');
  assert.match(said, /Martin paused you while you were working, and Ledung interrupted your turn there\. A command that was running then may still have finished\. You are going on again now: pick up where you stopped\./);
  assert.doesNotMatch(said, /did not run/);
});

test('Resume after Pause at two open Codex approvals names both as not run (issue #679)', async () => {
  const { said, shown, answers } = await pauseAndResume(['echo one > first.txt', 'echo two > second.txt']);
  assert.ok(!answers.includes('accept'), 'neither withdrawn command ran');
  assert.deepEqual(shown, ['echo one > first.txt', 'echo two > second.txt']);
  assert.match(said, /These were waiting for approval then and did not run, since the pause withdrew them: `echo (one|two) > (first|second)\.txt`; `echo (one|two) > (first|second)\.txt`\. Run them again if still needed\./);
  assert.match(said, /`echo one > first\.txt`/);
  assert.match(said, /`echo two > second\.txt`/);
});

test('Resume after Pause names an approval a usage stop was holding before its prompt as not run (self-check of #679, finding 1)', async () => {
  let hold: { kind: 'five_hour'; percent: number; since: number; resetsAt: number | null } | null = null;
  const t = setup({ usageHold: () => hold });
  const worker = t.make('w');
  t.store.updateSession('w', { status: 'idle' });
  const c = await connect(worker);
  void (worker as unknown as { readLoop(a: unknown): Promise<void> }).readLoop(c.conn);
  // A turn that began after the usage stop: its approval is held in the gate, with no prompt.
  hold = { kind: 'five_hour', percent: 95, since: Date.now() - 1000, resetsAt: null };
  c.start.prompts.push('Write first.txt.');
  const turn = await c.nextSent((m) => m.method === 'turn/start');
  c.codexSays({ id: turn.id, result: { turn: { id: 't1' } } });
  c.codexSays({ method: 'turn/started', params: { threadId: 'th-1', turn: { id: 't1', status: 'inProgress' } } });
  beginTurn(worker);
  t.store.updateSession('w', { status: 'running' });
  const command = c.approve(zsh('echo one > first.txt'), 'exec-1');
  await tick(150);
  assert.equal(t.store.pendingPermissions().filter((p) => p.sessionId === 'w').length, 0, 'held, no prompt');
  worker.setPaused(true, 'Martin');
  const stop = await c.nextSent((m) => m.method === 'turn/interrupt');
  // Codex drops the unanswered request with the turn (serverRequest/resolved), then ends the turn.
  c.codexSays({ method: 'serverRequest/resolved', params: { threadId: 'th-1', requestId: command.rid } });
  c.codexSays({ id: stop.id, result: {} });
  c.codexSays({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 't1', status: 'interrupted' } } });
  for (let i = 0; i < 50 && t.store.getSession('w')!.status !== 'idle'; i++) await tick(20);
  await tick(100);
  assert.equal(c.answered(command.rid), false, 'never answered, so never run');
  hold = null;
  worker.releaseHeld();
  worker.setPaused(false, 'Martin');
  const next = await c.nextSent((m) => m.method === 'turn/start' && m.id !== turn.id);
  const said = next.params.input.map((i: any) => i.text).join('\n');
  assert.match(said, /The call `echo one > first\.txt` was waiting for approval then and did not run: the pause withdrew it\./);
  assert.doesNotMatch(said, /A command that was running then may still have finished/);
  await worker.stop('Stopped by Martin.', { endsWork: true });
});

/**
 * A profile MCP server's tool call (issue #610) passes the same gate as a command, so a Pause withdraws its prompt too
 * and the resume note names it as not run (issue #679), under its Claude Code name; the code review of PR #698, round
 * 4, asked whether the two meet. The ask as a real Codex 0.175.0 sent it (codex-mcp.test.ts, ECHO_ASK).
 */
test('Resume after Pause at an open Codex MCP tool ask names that tool call as not run (PR #698 with #679)', async () => {
  const t = setup();
  const worker = t.make('w');
  t.store.updateSession('w', { status: 'idle' });
  const c = await connect(worker);
  void (worker as unknown as { readLoop(a: unknown): Promise<void> }).readLoop(c.conn);
  c.start.prompts.push('Echo hello with the stand-in server.');
  const turn = await c.nextSent((m) => m.method === 'turn/start');
  c.codexSays({ id: turn.id, result: { turn: { id: 't1' } } });
  c.codexSays({ method: 'turn/started', params: { threadId: 'th-1', turn: { id: 't1', status: 'inProgress' } } });
  beginTurn(worker);
  t.store.updateSession('w', { status: 'running' });
  c.codexSays({ method: 'item/started', params: { item: { type: 'mcpToolCall', id: 'mcp-echo-1', server: 'standin', tool: 'echo', status: 'inProgress', arguments: { text: 'hello' } } } });
  c.codexSays({
    method: 'mcpServer/elicitation/request', id: 900,
    params: {
      threadId: 'th-1', turnId: 't1', serverName: 'standin', environmentId: null, mode: 'form',
      _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'echo', tool_description: 'Echoes the text it is given.', tool_params: { text: 'hello' } },
      message: 'Allow the standin MCP server to run tool "echo"?', requestedSchema: { type: 'object', properties: {} },
    },
  });
  const open = () => t.store.pendingPermissions().filter((p) => p.sessionId === 'w');
  for (let i = 0; i < 50 && !open().length; i++) await tick(20);
  // The positive branch: the ask reached the gate and is on screen under its Claude Code name.
  assert.deepEqual(open().map((p) => p.toolName), ['mcp__standin__echo'], 'the MCP ask is on screen');
  worker.setPaused(true, 'Martin');
  const stop = await c.nextSent((m) => m.method === 'turn/interrupt');
  const answer = await c.nextSent((m) => m.id === 900 && (m.result || m.error));
  c.codexSays({ id: stop.id, result: {} });
  c.codexSays({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 't1', status: 'interrupted' } } });
  for (let i = 0; i < 50 && t.store.getSession('w')!.status !== 'idle'; i++) await tick(20);
  await tick(100);
  worker.setPaused(false, 'Martin');
  const next = await c.nextSent((m) => m.method === 'turn/start' && m.id !== turn.id);
  const said = next.params.input.map((i: any) => i.text).join('\n');
  await worker.stop('Stopped by Martin.', { endsWork: true });
  assert.equal(answer.result?.action, 'decline', 'the withdrawn tool call never ran');
  assert.equal(open().length, 0, 'the prompt went with the pause');
  assert.match(said, /The call mcp__standin__echo was waiting for approval then and did not run: the pause withdrew it\. Run it again if still needed\./);
  assert.doesNotMatch(said, /A command that was running then may still have finished/);
});

test('Pause just after a Codex turn was sent, before Codex names it, interrupts that turn (self-check of #609, finding 2)', async () => {
  const t = setup();
  const worker = t.make('w');
  t.store.updateSession('w', { status: 'idle' });
  const c = await connect(worker);
  c.start.prompts.push('Work on it.');
  const turn = await c.nextSent((m) => m.method === 'turn/start');
  beginTurn(worker);
  t.store.updateSession('w', { status: 'running' });
  // Codex has neither answered turn/start nor sent turn/started yet.
  worker.setPaused(true, 'Martin');
  await tick(100);
  assert.ok(!c.sent.some((m) => m.method === 'turn/interrupt' || m.method === 'thread/read'), 'it waits for the turn to be named');
  c.codexSays({ id: turn.id, result: { turn: { id: 't7', status: 'inProgress' } } });
  const stop = await c.nextSent((m) => m.method === 'turn/interrupt');
  assert.deepEqual(stop.params, { threadId: 'th-1', turnId: 't7' });
  await worker.stop('Stopped by Martin.', { endsWork: true });
});

test('a Codex turn that ended by itself as Pause was pressed still wakes its manager, and no resume note is left (self-check of #609, finding 1)', async () => {
  const t = setup();
  const worker = t.make('w');
  t.store.updateSession('w', { status: 'idle' });
  const c = await connect(worker);
  void (worker as unknown as { readLoop(a: unknown): Promise<void> }).readLoop(c.conn);
  c.start.prompts.push('Work on it.');
  const turn = await c.nextSent((m) => m.method === 'turn/start');
  c.codexSays({ id: turn.id, result: { turn: { id: 't1' } } });
  c.codexSays({ method: 'turn/started', params: { threadId: 'th-1', turn: { id: 't1', status: 'inProgress' } } });
  beginTurn(worker);
  t.store.updateSession('w', { status: 'running' });
  worker.setPaused(true, 'Martin');
  const stop = await c.nextSent((m) => m.method === 'turn/interrupt');
  // The turn had finished on its own; Codex then refuses the interrupt.
  c.codexSays({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 't1', status: 'completed' } } });
  for (let i = 0; i < 50 && t.store.getSession('w')!.status !== 'idle'; i++) await tick(20);
  c.codexSays({ id: stop.id, error: { message: 'no active turn' } });
  await tick(150);
  const notes = t.store.undeliveredInbox('mgr').filter((i) => i.source.includes(':w'));
  assert.equal(notes.length, 1, `one turn note, got ${JSON.stringify(notes)}`);
  assert.doesNotMatch(notes[0]!.source, /^quiet:/, 'the manager is woken: the session is done or waits');
  assert.match(notes[0]!.text, /finished a turn with nothing running/);
  worker.setPaused(false, 'Martin');
  await tick(150);
  assert.ok(!c.sent.some((m) => m.method === 'turn/start' && m.id !== turn.id), 'no note about an interrupted turn on Resume');
  await worker.stop('Stopped by Martin.', { endsWork: true });
});
