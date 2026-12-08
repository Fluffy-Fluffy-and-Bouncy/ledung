// A manager that ends before Claude Code gives it a session id (issue #514): start_manager answers with why it ended
// (an account that is not signed in by name, with the sign-in step under Settings → Claude & usage), not "This
// session never got far enough to be resumed.", and the message meant for it waits for the fresh manager the next
// start_manager starts. Claude Code is never started: the runner's preparation and program are the test's own, and
// the sign-in check answers as the test says. The expected words follow from the issue's Done bullets.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig, type ProjectConfig } from '../src/config.ts';
import { LocalRunner } from '../src/runners/local-runner.ts';
import { Management } from '../src/sessions/management.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { Session } from '../src/sessions/session.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const original = {
  prepare: LocalRunner.prototype.prepare, claudeProgram: LocalRunner.prototype.claudeProgram,
  start: Session.prototype.start, deliver: Session.prototype.deliver,
};
/** What the runner's preparation does: nothing, or throws as a start that fails for another reason. */
let prepareFails: string | null = null;
LocalRunner.prototype.prepare = async function () { if (prepareFails) throw new Error(prepareFails); };
// No Claude Code is looked for: a start the sign-in check lets through ends on this, after the sign-in check.
LocalRunner.prototype.claudeProgram = async function () { return { program: null, problem: 'no Claude Code in tests' } as never; };
Session.prototype.deliver = function () {};

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-ended-early-')));
const home = path.join(base, 'home');
process.env.USERPROFILE = home;
process.env.HOME = home;
process.env.LEDUNG_DATA_DIR = path.join(home, 'ledung-data');
fs.mkdirSync(process.env.LEDUNG_DATA_DIR, { recursive: true });
for (const n of ['gen', 'boss']) fs.mkdirSync(path.join(home, n), { recursive: true });

const made: SessionManager[] = [];
after(() => {
  Object.assign(LocalRunner.prototype, { prepare: original.prepare, claudeProgram: original.claudeProgram });
  Object.assign(Session.prototype, { start: original.start, deliver: original.deliver });
  for (const m of made) m.detachAll();
  removeTemp(base);
});

const OLD = /never got far enough/;

function ledung(signedIn: 'in' | 'out') {
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({
    userName: 'Simon', browseRoots: [home],
    projects: ['gen', 'boss'].map((n) => ({ name: n, runner: 'local', path: path.join(home, n) })),
  }), store, () => {}));
  made.push(manager);
  const signIn = { state: signedIn };
  manager.checkSignInWith = async () => ({ state: signIn.state, method: signIn.state === 'in' ? 'claude.ai' : null, detail: null, checkedAt: 0 });
  manager.signOutWith = async () => {};
  // The manager that calls start_manager: another project's, idle, not live here.
  store.createSession({ id: 'boss', project: 'boss', runner: 'local', title: 'Manager: boss', parentId: null, permissionMode: 'default', role: 'manager' });
  store.updateSession('boss', { status: 'idle', claudeSessionId: 'cc-boss' });
  manager.projectStore.setManager('boss', 'boss');
  const management = (manager as unknown as { management: Management }).management;
  const startManager = (text: string) => management.startManager('boss', 'gen', text).then((ok) => ({ ok, error: null as string | null }), (e: Error) => ({ ok: null as string | null, error: e.message }));
  return { store, manager, management, signIn, startManager };
}

test('#514: start_manager for a manager refused because the computer\'s own login is not signed in names the login and the sign-in step', async () => {
  const t = ledung('out');
  const r = await t.startManager('Hello gen.');
  assert.equal(r.ok, null, 'start_manager does not say the manager runs');
  assert.match(r.error!, /The computer's own login is not signed in here\./);
  assert.match(r.error!, /Settings → Claude & usage → Accounts/);
  assert.doesNotMatch(r.error!, OLD);
  // The case the issue is about: the manager start_manager started ended with no session id.
  const dead = t.manager.projectStore.get('gen')!.managerId!;
  assert.equal(t.store.getSession(dead)!.status, 'ended');
  assert.equal(t.store.getSession(dead)!.claudeSessionId, null, 'it never got a session id');
});

test('#514: an added account that is not signed in is named by its name', async () => {
  const t = ledung('out');
  t.manager.addAccount({ name: 'work', kind: 'folder' });
  const gen = t.manager.projectStore.get('gen')!.config;
  t.manager.updateProject('gen', { ...gen, account: 'work' } as ProjectConfig);
  const r = await t.startManager('Hello gen.');
  assert.match(r.error!, /The account "work" is not signed in here\. Sign it in under Settings → Claude & usage → Accounts/);
  assert.doesNotMatch(r.error!, OLD);
});

test('#514: a manager that ended at once for another reason: the caller hears that reason, with no sign-in advice', async () => {
  const t = ledung('in');
  prepareFails = 'the project folder is on a disk that is not there';
  try {
    const r = await t.startManager('Hello gen.');
    assert.match(r.error!, /ended before it got going.*it ended with: the project folder is on a disk that is not there/s);
    assert.doesNotMatch(r.error!, /signed in|Settings → Claude & usage/);
    assert.doesNotMatch(r.error!, OLD);
  } finally {
    prepareFails = null;
  }
});

test('#514: the message is kept, and the next start_manager after the sign-in starts a fresh manager that gets it', async () => {
  const t = ledung('out');
  const first = await t.startManager('First, from boss.');
  assert.match(first.error!, /It is kept for the session.*Once that is fixed, start_manager for "gen" starts a fresh manager, which gets what waits for this one\./s);
  const dead = t.manager.projectStore.get('gen')!.managerId!;
  assert.ok(t.store.undeliveredInbox(dead).some((i) => /First, from boss\./.test(i.text)), 'kept on the dead manager meanwhile');

  // Signed in now: a start goes on (Claude Code's own start is the test's, as it would run).
  t.signIn.state = 'in';
  Session.prototype.start = async function (this: Session) {
    (this as unknown as { store: Store }).store.updateSession(this.id, { status: 'idle', claudeSessionId: `cc-${this.id}` });
  };
  try {
    const second = await t.startManager('Second, from boss.');
    assert.equal(second.error, null, second.error ?? '');
    const fresh = t.manager.projectStore.get('gen')!.managerId!;
    assert.notEqual(fresh, dead, 'a fresh manager, not a resume of the dead one');
    assert.match(second.ok!, new RegExp(`\\(${fresh}\\) of "gen" runs and gets your message`));
    const waiting = t.store.undeliveredInbox(fresh).map((i) => i.text);
    assert.equal(waiting.length, 2, 'both messages wait for it');
    assert.match(waiting[0]!, /First, from boss\./, 'the kept one first');
    assert.match(waiting[1]!, /Second, from boss\./);
    assert.ok(waiting.every((w) => /^Message from manager "Manager: boss" \(boss\)/.test(w)), 'still marked as the sender\'s');
    assert.deepEqual(t.store.undeliveredInbox(dead), [], 'nothing left on the dead one');
  } finally {
    Session.prototype.start = original.start;
  }
});
