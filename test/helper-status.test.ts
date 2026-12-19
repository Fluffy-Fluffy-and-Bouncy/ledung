// The Ledung Helper reads why a project's manager isn't running and starts it (#758): project_status names the end
// reason, an account not signed in (by name, with the sign-in step) or a start error, with when it ended, and Ledung's
// own status lines about starts and ends; never a locked project's, never conversation text, never a secret.
// start_manager starts the manager afresh on the person's approval card. Claude Code is never started: the runner's
// preparation and program are the test's own, and the sign-in check answers as the test says (as manager-ended-early).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.ts';
import { LocalRunner } from '../src/runners/local-runner.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { Session } from '../src/sessions/session.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { isStatusLine, projectStatusText, shownTime, withoutSecrets } from '../src/sessions/helper-status.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const original = {
  prepare: LocalRunner.prototype.prepare, claudeProgram: LocalRunner.prototype.claudeProgram,
  start: Session.prototype.start, deliver: Session.prototype.deliver,
};
LocalRunner.prototype.prepare = async function () {};
// No Claude Code is looked for: a start the sign-in check lets through ends on this, after the sign-in check.
LocalRunner.prototype.claudeProgram = async function () { return { program: null, problem: 'no Claude Code in tests' } as never; };
Session.prototype.deliver = function () {};

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-helper-status-')));
const home = path.join(base, 'home');
process.env.USERPROFILE = home;
process.env.HOME = home;
process.env.LEDUNG_DATA_DIR = path.join(home, 'ledung-data');
fs.mkdirSync(process.env.LEDUNG_DATA_DIR, { recursive: true });
for (const n of ['gen', 'vault']) fs.mkdirSync(path.join(home, n), { recursive: true });

const made: SessionManager[] = [];
after(() => {
  Object.assign(LocalRunner.prototype, { prepare: original.prepare, claudeProgram: original.claudeProgram });
  Object.assign(Session.prototype, { start: original.start, deliver: original.deliver });
  for (const m of made) m.detachAll();
  removeTemp(base);
});

type Hook = (input: unknown, id: string) => Promise<{ hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }>;
type Tool = { handler(a: unknown): Promise<{ content: { text: string }[]; isError?: boolean }> };
type Opts = { hooks?: { PreToolUse?: { hooks: Hook[] }[] }; mcpServers?: Record<string, { instance: { _registeredTools: Record<string, Tool> } }> };

async function ledung(extra: object[] = []) {
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({
    userName: 'Simon', browseRoots: [home],
    projects: [
      { name: 'gen', runner: 'local', path: path.join(home, 'gen') },
      { name: 'vault', runner: 'local', path: path.join(home, 'vault'), lockdown: { level: 'A' } },
      ...extra,
    ],
  }), store, () => {}));
  made.push(manager);
  const signIn = { state: 'out' as 'in' | 'out' };
  manager.checkSignInWith = async () => ({ state: signIn.state, method: signIn.state === 'in' ? 'claude.ai' : null, detail: null, checkedAt: 0 });
  manager.signOutWith = async () => {};
  await manager.openHelper().catch(() => {});
  const id = manager.helperInfo().sessionId!;
  const live = (manager as unknown as { live: Map<string, { claudeOptions(h: object): Promise<Opts> }> }).live.get(id)!;
  const options = () => live.claudeOptions({ onLine: () => {}, onStderr: () => {} });
  const run = async (tool: string, input: Record<string, unknown>) => {
    const r = await (await options()).mcpServers!.ledung!.instance._registeredTools[tool]!.handler(input);
    return { text: r.content[0]!.text, error: r.isError === true };
  };
  const hook = async (tool: string, input: Record<string, unknown>) => {
    const out = await (await options()).hooks!.PreToolUse![0]!.hooks[0]!({ tool_name: `mcp__ledung__${tool}`, tool_input: input }, 'tu');
    return { decision: out.hookSpecificOutput?.permissionDecision ?? null, reason: out.hookSpecificOutput?.permissionDecisionReason ?? '' };
  };
  return { store, manager, signIn, run, hook };
}

// --- What a line may carry -------------------------------------------------------------------------------

test('#758: only Ledung\'s lifecycle lines are status lines; a call allowed, a grant or a question is not', () => {
  for (const line of [
    'Could not start: The computer\'s own login is not signed in; the notice at the top of the page says how to sign in.',
    'Session started.', 'Session resumed.', 'Claude Code exited with code 1.', 'Stopped by Simon.',
    'Could not reconnect after Restart Ledung: pipe gone', 'Now on the account "work".',
  ]) assert.ok(isStatusLine(line), line);
  for (const line of [
    'Allowed under a grant from Simon: git push origin agent/x', 'Merge of #12 allowed: Simon said "merge it".',
    'Settings change allowed once: relay', 'Ledung asked Simon question #4 about a board post it holds.', 'Priority set to high by Simon.',
  ]) assert.ok(!isStatusLine(line), line);
  assert.ok(!isStatusLine(undefined) && !isStatusLine({ text: 'Session started.' }));
});

test('#758: a secret in a reason is masked; ordinary words, paths and session ids are kept', () => {
  const key = 'sk-ant-api03-Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0LzXcVbNm';
  const ghp = 'ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
  for (const [raw, secret] of [
    [`Claude Code exited with code 1.\nANTHROPIC_API_KEY=${key}`, key],
    ['Authorization: Bearer abc.def-123456789', 'abc.def-123456789'],
    [`fatal: could not read from remote ${ghp}`, ghp],
    ['--password "hunter2 again"', 'hunter2'],
    ['Claude Code said {"api_key":"abc123secret","x":1}', 'abc123secret'],
    ['AUTH_TOKEN=tok-77 and apikey: zz9', 'tok-77'],
  ] as const) {
    const out = withoutSecrets(raw);
    assert.ok(!out.includes(secret), `${raw} → ${out}`);
    assert.match(out, /•••/, out);
  }
  for (const kept of ['Your API key expired; sign in again.', 'Authentication: failed for account work', 'Keychain: could not read item', 'Author: Simon']) {
    assert.equal(withoutSecrets(kept), kept, 'words, not secret names');
  }
  const plain = 'Could not start: the folder /Volumes/dev/projects/some-long-project-name-here is missing (session 0f8fad5b-d9cb-469f-a165-70867728950e).';
  assert.equal(withoutSecrets(plain), plain, 'nothing secret: unchanged');
  assert.equal(withoutSecrets('a\n  b'), 'a b', 'one line');
  assert.equal(withoutSecrets('x'.repeat(1000)).length, 400, 'cut short');
});

// --- In a Ledung ---------------------------------------------------------------------------------------------

test('#758: asked why a manager isn\'t running, the Helper reads the login not signed in, the sign-in step, the start error and when it ended', async () => {
  const t = await ledung();
  // The case of the issue: started with the computer's own login signed out, so it ended at once.
  await t.manager.checkSignIns();
  await t.manager.ensureManager('gen');
  const dead = t.manager.projectStore.get('gen')!.managerId!;
  assert.equal(t.store.getSession(dead)!.status, 'ended');
  // What was said in it, and an event that quotes a command, never reach the Helper.
  t.store.addMessage(dead, 'user', { text: 'CONVERSATION-TEXT from Simon' });
  t.store.addMessage(dead, 'event', { text: 'Allowed under a grant from Simon: deploy --token CMD-SECRET' });

  // Its end pinned well away from its start, so the time shown is the end's and nothing else's (test review, finding 2).
  const endedAt = Date.UTC(2026, 10, 3, 7, 41);
  t.store.updateSession(dead, { endedAt });
  const r = await t.run('project_status', { project: 'gen' });
  assert.equal(r.error, false, r.text);
  assert.ok(r.text.includes(`): ended ${shownTime(endedAt)} (it never got going, so it cannot be resumed)\n`), r.text);
  assert.match(r.text, /^Manager "Manager: gen" \([^)]+\): ended \d{4}-\d\d-\d\d \d\d:\d\d \(it never got going, so it cannot be resumed\)$/m, 'its state and when it ended');
  assert.match(r.text, /^Why: It ended before it got going.*The computer's own login is not signed in here\. Sign it in under Settings → Claude & usage → Accounts/m, 'the login by name, with the sign-in step');
  assert.match(r.text, /^ {2}\d{4}-\d\d-\d\d \d\d:\d\d Could not start: Claude Code is not signed in/m, 'the start error as a status line');
  assert.match(r.text, /^Account: the computer's own login, not signed in at the last check\./m, 'the sign-in now, from the page\'s own check');
  assert.doesNotMatch(r.text, /CONVERSATION-TEXT|CMD-SECRET|Allowed under a grant/, 'no conversation text, no other event');
});

test('#758: a locked project is never read, and its manager is never started; one that can start is asked of the person', async () => {
  const t = await ledung();
  const read = await t.run('project_status', { project: 'vault' });
  assert.equal(read.error, true);
  assert.match(read.text, /"vault" is locked/);
  const locked = await t.hook('start_manager', { project: 'vault' });
  assert.equal(locked.decision, 'deny');
  assert.match(locked.reason, /"vault" is locked/);
  const ran = await t.run('start_manager', { project: 'vault' });
  assert.equal(ran.error, true, 'the tool refuses it too');
  assert.equal(t.manager.projectStore.get('vault')!.managerId ?? null, null, 'nothing started');
  // The positive branch: an unlocked project's start is put to the person, never let through.
  const open = await t.hook('start_manager', { project: 'gen' });
  assert.equal(open.decision, 'ask', open.reason);
  assert.equal((await t.hook('project_status', { project: 'gen' })).decision, null, 'reading is unasked');
});

test('#758: with the login signed in, start_manager starts a fresh manager that gets what waited; then it runs and is not started twice', async () => {
  const t = await ledung();
  const first = await t.run('start_manager', { project: 'gen' });
  assert.equal(first.error, true, 'signed out: it does not start');
  assert.match(first.text, /did not start\. It ended before it got going.*The computer's own login is not signed in here/s);
  const dead = t.manager.projectStore.get('gen')!.managerId!;
  t.store.addInbox(dead, 'ledung', 'Waiting for the manager of gen.');

  t.signIn.state = 'in';
  Session.prototype.start = async function (this: Session) {
    (this as unknown as { store: Store }).store.updateSession(this.id, { status: 'idle', claudeSessionId: `cc-${this.id}` });
  };
  try {
    const second = await t.run('start_manager', { project: 'gen' });
    assert.equal(second.error, false, second.text);
    const fresh = t.manager.projectStore.get('gen')!.managerId!;
    assert.notEqual(fresh, dead, 'afresh, not a resume of the one that never got going');
    assert.match(second.text, new RegExp(`^Started manager "Manager: gen" \\(${fresh}\\) of "gen"; it is idle\\.`));
    assert.ok(t.store.undeliveredInbox(fresh).some((i) => /Waiting for the manager of gen\./.test(i.text)), 'what waited goes to it');
    const again = await t.hook('start_manager', { project: 'gen' });
    assert.equal(again.decision, 'deny');
    assert.match(again.reason, /already runs \(idle\)/);
    await t.manager.checkSignIns();
    const status = await t.run('project_status', { project: 'gen' });
    assert.match(status.text, /^Account: the computer's own login, signed in at the last check\.$/m);
    assert.match(status.text, new RegExp(`^Manager "Manager: gen" \\(${fresh}\\): idle$`, 'm'));
  } finally {
    Session.prototype.start = original.start;
  }
});

test('#758: a session\'s end reason is read with its secrets masked', async () => {
  const t = await ledung();
  const key = 'sk-ant-api03-Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0LzXcVbNm';
  t.store.createSession({ id: 'w1', project: 'gen', runner: 'local', title: 'Build: cart', parentId: null, permissionMode: 'default', role: 'session' });
  // A title taken from a first message, as Ledung names a new session (code review, finding 1).
  t.store.createSession({ id: 'w2', project: 'gen', runner: 'local', title: 'deploy with token=ghp_TitleSecret99 to staging', parentId: null, permissionMode: 'default', role: 'session' });
  t.store.updateSession('w1', { status: 'ended', endedAt: Date.now(), endReason: `Claude Code exited with code 1.\nANTHROPIC_API_KEY=${key}` });
  t.store.addMessage('w1', 'event', { text: `Claude Code exited with code 1.\nANTHROPIC_API_KEY=${key}` });
  const r = await t.run('project_status', { project: 'gen' });
  assert.match(r.text, /^- "Build: cart" \(w1\): ended \d{4}-\d\d-\d\d \d\d:\d\d: Claude Code exited with code 1\. ANTHROPIC_API_KEY=••• \(it never got going, so it cannot be resumed\)$/m);
  assert.match(r.text, /^ {4}\d{4}-\d\d-\d\d \d\d:\d\d Claude Code exited with code 1\. ANTHROPIC_API_KEY=•••$/m, 'its status line, masked too');
  assert.ok(!r.text.includes(key), r.text);
  assert.match(r.text, /^- "deploy with token=••• to staging" \(w2\): /m, 'a title is masked too');
  assert.ok(!r.text.includes('ghp_TitleSecret99'), r.text);
});

test('#758: a sign-in never checked is said so, and a replaced manager among the sessions is named as an earlier one', () => {
  const at = Date.UTC(2026, 11, 19, 12, 0);
  const text = projectStatusText({
    project: 'gen', account: 'work', signIn: { state: 'unknown' }, endedEarly: null, manager: null,
    sessions: [
      { id: 'm0', title: 'Manager: gen', role: 'manager', status: 'ended', account: 'work', endedAt: at, endReason: 'Stopped by Simon.', neverGotGoing: false, lines: [] },
      { id: 'w1', title: 'Build: cart', role: 'session', status: 'idle', account: 'work', endedAt: null, endReason: null, neverGotGoing: false, lines: [] },
    ],
  });
  assert.match(text, /^Account: the account "work", its sign-in not checked yet\.$/m);
  assert.match(text, /^- an earlier manager, "Manager: gen" \(m0\): ended .*: Stopped by Simon\.$/m);
  assert.match(text, /^- "Build: cart" \(w1\): idle$/m, 'a worker is not called a manager');
});

test('#758: a manager that ended after a conversation is said to resume, and start_manager resumes it under the same id', async () => {
  const t = await ledung();
  t.signIn.state = 'in';
  const endedAt = Date.UTC(2026, 10, 4, 9, 15);
  t.store.createSession({ id: 'mgr', project: 'gen', runner: 'local', title: 'Manager: gen', parentId: null, permissionMode: 'default', role: 'manager' });
  t.store.updateSession('mgr', { status: 'ended', claudeSessionId: 'cc-mgr', endedAt, endReason: 'Stopped by Simon.' });
  t.manager.projectStore.setManager('gen', 'mgr');
  const status = await t.run('project_status', { project: 'gen' });
  assert.match(status.text, new RegExp(`^Manager "Manager: gen" \\(mgr\\): ended ${shownTime(endedAt)}: Stopped by Simon\\.$`, 'm'), status.text);
  assert.match(status.text, /^It can be started again with start_manager, which resumes it\.$/m);
  assert.doesNotMatch(status.text, /never got going/, 'it had a conversation');

  let resumedWith: string | undefined;
  Session.prototype.start = async function (this: Session) {
    resumedWith = (this as unknown as { resume?: string }).resume;
    (this as unknown as { store: Store }).store.updateSession(this.id, { status: 'idle' });
  };
  try {
    const r = await t.run('start_manager', { project: 'gen' });
    assert.equal(r.error, false, r.text);
    assert.equal(r.text, 'Started manager "Manager: gen" (mgr) of "gen", resuming its conversation; it is idle.');
    assert.equal(t.manager.projectStore.get('gen')!.managerId, 'mgr', 'the same manager, not a fresh one');
    assert.equal(resumedWith, 'cc-mgr', 'its own conversation');
  } finally {
    Session.prototype.start = original.start;
  }
});

test('#758: a container project with no account is said to run on the container\'s own login, not the computer\'s', () => {
  const base = { project: 'box', account: null, endedEarly: null, manager: null, sessions: [] };
  const box = projectStatusText({ ...base, signIn: { state: 'container' } });
  assert.match(box, /^Account: the container's own login, checked in the container when a session starts/m);
  assert.doesNotMatch(box, /computer's own login/);
  // The positive branch: a project on this computer is still the computer's own login.
  assert.match(projectStatusText({ ...base, signIn: { state: 'in' } }), /^Account: the computer's own login, signed in at the last check\.$/m);
});

test('#758: a start_manager that fails says why with its secrets masked, as project_status does', async () => {
  const t = await ledung();
  t.signIn.state = 'in';
  const key = 'sk-ant-api03-Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0LzXcVbNm';
  t.store.createSession({ id: 'mgr', project: 'gen', runner: 'local', title: 'Manager: gen', parentId: null, permissionMode: 'default', role: 'manager' });
  t.store.updateSession('mgr', { status: 'ended', claudeSessionId: 'cc-mgr', endedAt: Date.now(), endReason: 'Stopped by Simon.' });
  t.manager.projectStore.setManager('gen', 'mgr');
  // Its resume ends at once, with a program's output that holds a key.
  Session.prototype.start = async function (this: Session) {
    (this as unknown as { store: Store }).store.updateSession(this.id, { status: 'ended', endedAt: Date.now(), endReason: `Claude Code exited with code 1.\nANTHROPIC_API_KEY=${key}` });
  };
  try {
    const r = await t.run('start_manager', { project: 'gen' });
    assert.equal(r.error, true, r.text);
    assert.match(r.text, /^Manager "Manager: gen" of "gen" did not start\. It ended with: Claude Code exited with code 1\. ANTHROPIC_API_KEY=•••$/, r.text);
    assert.ok(!r.text.includes(key), r.text);
  } finally {
    Session.prototype.start = original.start;
  }
});

test('#758: in a Ledung, a container project with no account is read as on the container\'s own login', async () => {
  const t = await ledung([{ name: 'box', runner: 'docker', container: 'test-box', pathInContainer: '/work' }]);
  await t.manager.checkSignIns();
  const box = await t.run('project_status', { project: 'box' });
  assert.equal(box.error, false, box.text);
  assert.match(box.text, /^Account: the container's own login, checked in the container when a session starts/m, box.text);
  // The positive branch, in the same Ledung: a project on this computer reads the computer's own login and its check.
  const gen = await t.run('project_status', { project: 'gen' });
  assert.match(gen.text, /^Account: the computer's own login, not signed in at the last check\./m, gen.text);
});
