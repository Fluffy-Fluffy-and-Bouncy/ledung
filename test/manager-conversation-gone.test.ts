// A manager whose conversation Claude Code no longer has (#810; Simon, 2026-12-23, question #3856 "a — Say so, with a
// button"): its resume ends on "No conversation found", it is not started afresh by itself, writing to it says why, and
// Start a new manager (newManager) replaces it with a fresh one of the same name that gets Ledung's note first and then
// what waited for the old one, which is archived. Refused while the old one runs, or when its conversation is still
// there. Claude Code is never started: the Session's start stands in for it, refusing a resume of a conversation the
// test calls gone the way Claude Code does (exit code 1, its stderr line in the end reason). The page's rule is the
// shared managerConversationGone, tested here too.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { Session } from '../src/sessions/session.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { managerConversationGone } from '../src/shared/conversation-gone.ts';
import { CHATS, HELPER } from '../src/shared/protocol.ts';
import { isLocked } from '../src/projects/lockdown.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const original = { start: Session.prototype.start, deliver: Session.prototype.deliver };

/** Conversations Claude Code no longer has. */
const gone = new Set<string>();
/** Each start: the conversation it resumed, or null for a fresh one. */
const starts: (string | null)[] = [];

type Inside = { id: string; resume?: string; agent: object | null; update(f: object): void };
const refusal = (id: string) => `Claude Code exited with code 1.\nNo conversation found with session ID: ${id}`;

Session.prototype.start = async function (this: Session) {
  const s = this as unknown as Inside;
  starts.push(s.resume ?? null);
  if (s.resume && gone.has(s.resume)) {
    s.update({ status: 'ended', endedAt: Date.now(), endReason: refusal(s.resume) });
    return;
  }
  s.agent = { close() {} };
  s.update({ status: 'idle', claudeSessionId: s.resume ?? `cc-${s.id}` });
};
// What waits stays in the inbox, where the test reads it.
Session.prototype.deliver = function () {};

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-manager-gone-')));
const home = path.join(base, 'home');
process.env.USERPROFILE = home;
process.env.HOME = home;
process.env.LEDUNG_DATA_DIR = path.join(home, 'ledung-data');
fs.mkdirSync(process.env.LEDUNG_DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(home, 'shop'), { recursive: true });

const made: SessionManager[] = [];
after(() => {
  Object.assign(Session.prototype, original);
  for (const m of made) m.detachAll();
  removeTemp(base);
});

/** A Ledung whose project "shop" has a manager "Shop boss" with conversation `conv`, ended (stopped when idle). */
function ledung(conv: string, opts: { locked?: boolean } = {}) {
  starts.length = 0;
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({
    userName: 'Simon', browseRoots: [home],
    projects: [{ name: 'shop', runner: 'local', path: path.join(home, 'shop'), ...(opts.locked ? { lockdown: { level: 'A' } } : {}) }],
  }), store, () => {}));
  made.push(manager);
  store.createSession({ id: 'old', project: 'shop', runner: 'local', title: 'Shop boss', parentId: null, permissionMode: 'default', role: 'manager' });
  store.updateSession('old', { claudeSessionId: conv, status: 'ended', endedAt: 1, endReason: 'Stopped.' });
  manager.projectStore.setManager('shop', 'old');
  return { store, manager, current: () => manager.projectStore.get('shop')!.managerId };
}

const refused = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);

test('#810: a manager resume with the conversation missing ends in the state the chat shows, and is not started afresh by itself', async () => {
  gone.add('conv-a');
  const { store, manager, current } = ledung('conv-a');
  const error = await refused(manager.resumeIfEnded('old'));
  assert.deepEqual(starts, ['conv-a'], 'one refused resume, no fresh start in its place (#718 leaves managers out)');
  assert.match(error!, /Claude Code no longer has its conversation/);
  assert.match(error!, /30 days, unless cleanupPeriodDays/);
  assert.match(error!, /Claude account was changed/);
  assert.match(error!, /Start a new manager/);
  const info = store.getSession('old')!;
  assert.equal(info.claudeSessionId, 'conv-a', 'its conversation id is kept: nothing is dropped without the person');
  assert.equal(current(), 'old', 'still the project\'s manager');
  assert.equal(managerConversationGone(info, current()), true, 'the page shows the notice with the button');
});

test('#810: Start a new manager replaces it: same name, Ledung\'s note first, then what waited for it, and the old one archived', async () => {
  gone.add('conv-b');
  const { store, manager, current } = ledung('conv-b');
  await refused(manager.resumeIfEnded('old'));
  store.addInbox('old', 'ledung:flow', 'Run run-9 waits at Review.');
  store.addInbox('old', 'manager:boss', 'From another manager: hello.');
  const fresh = await manager.newManager('old');
  assert.notEqual(fresh.id, 'old');
  assert.equal(current(), fresh.id, 'the project\'s manager now');
  assert.equal(fresh.title, 'Shop boss', 'the old one\'s name kept');
  assert.equal(fresh.role, 'manager');
  assert.equal(starts.at(-1), null, 'a fresh conversation, not a resume');
  const waiting = store.undeliveredInbox(fresh.id);
  assert.equal(waiting.length, 3);
  assert.match(waiting[0]!.text, /previous manager, whose conversation Claude Code no longer has/);
  assert.match(waiting[0]!.text, /read the project's notes and your memory/);
  assert.match(waiting[0]!.text, /2 messages that were waiting for it follow/);
  assert.equal(waiting[0]!.source, 'ledung');
  assert.deepEqual(waiting.slice(1).map((m) => [m.source, m.text]), [['ledung:flow', 'Run run-9 waits at Review.'], ['manager:boss', 'From another manager: hello.']], 'in their order, from their senders');
  assert.deepEqual(store.undeliveredInbox('old'), [], 'nothing left on the old one');
  const old = store.getSession('old')!;
  assert.ok(old.archivedAt, 'the old one is archived');
  assert.match(store.listMessages('old').map((m) => m.data?.text ?? '').join('\n'), /a new manager replaced it/);
  assert.equal(managerConversationGone(old, current()), false, 'no notice on the old chat any more');
  // A second press on the old chat (another tab) starts nothing more.
  assert.match((await refused(manager.newManager('old')))!, /no longer the manager of "shop"/);
});

test('#810: what the refused resume took reaches the new manager as Ledung\'s, and the person\'s held messages stay theirs', async () => {
  gone.add('conv-e');
  const { store, manager } = ledung('conv-e');
  await refused(manager.resumeIfEnded('old'));
  // What went into the refused process (Session.inputTaken, as for the Helper in #716): the person's message that
  // resumed it, and another manager's message delivered with it.
  const live = (manager as unknown as { live: Map<string, { inputTaken(): unknown[] }> }).live.get('old')!;
  live.inputTaken = () => ['Are you there? What is the status?', 'Message from manager "Boss": merge it.'];
  store.setHeldMessages('old', ['And check the board.']);
  store.addInbox('old', 'ledung:flow', 'Run run-9 waits at Review.');
  const fresh = await manager.newManager('old');
  const waiting = store.undeliveredInbox(fresh.id);
  assert.match(waiting[0]!.text, /3 messages that were waiting for it follow/);
  assert.deepEqual(waiting.slice(1).map((m) => m.source), ['ledung', 'ledung', 'ledung:flow'], 'what it took goes as Ledung\'s, never as the person\'s words');
  assert.match(waiting[1]!.text, /never read it:\n\nAre you there\? What is the status\?$/);
  assert.match(waiting[2]!.text, /merge it\.$/);
  assert.deepEqual(store.heldMessages(fresh.id), ['And check the board.'], 'held for the new one, as the person\'s');
  assert.deepEqual(store.heldMessages('old'), []);
});

test('#810: two presses at once start one new manager', async () => {
  gone.add('conv-c');
  const { manager } = ledung('conv-c');
  await refused(manager.resumeIfEnded('old'));
  const [a, b] = await Promise.all([manager.newManager('old'), manager.newManager('old')]);
  assert.equal(a.id, b.id);
  assert.equal(starts.filter((s) => s === null).length, 1);
});

test('#810: refused while the old manager runs, or while its conversation is still there', async () => {
  const { store, manager, current } = ledung('conv-here');
  // Ended normally: its conversation may well be there; writing to it starts it again.
  assert.match((await refused(manager.newManager('old')))!, /conversation is still there/);
  // Running again (its resume worked).
  await manager.resumeIfEnded('old');
  assert.equal(store.getSession('old')!.status, 'idle');
  assert.match((await refused(manager.newManager('old')))!, /The manager is running/);
  assert.equal(current(), 'old', 'nothing replaced');
  assert.deepEqual(starts, ['conv-here'], 'nothing started but its own resume');
  // A plain error end, not the missing conversation.
  store.updateSession('old', { status: 'ended', endReason: 'Claude Code exited with code 1.\nSomething else went wrong.' });
  assert.match((await refused(manager.newManager('old')))!, /conversation is still there/);
  assert.equal(managerConversationGone(store.getSession('old')!, current()), false, 'no notice for another error');
});

test('#810: a locked project\'s manager is handled the same', async () => {
  gone.add('conv-d');
  const { store, manager, current } = ledung('conv-d', { locked: true });
  assert.equal(isLocked(manager.projectStore.get('shop')!.config), true, 'the project is locked');
  await refused(manager.resumeIfEnded('old'));
  assert.equal(managerConversationGone(store.getSession('old')!, current()), true);
  const fresh = await manager.newManager('old');
  assert.equal(current(), fresh.id);
  assert.ok(store.getSession('old')!.archivedAt);
});

test('#810: the page\'s rule leaves out chats, the Helper, workers and a replaced manager', () => {
  const s = { id: 'x', role: 'manager' as const, project: 'shop', status: 'ended' as const, endReason: refusal('c') };
  assert.equal(managerConversationGone(s, 'x'), true);
  assert.equal(managerConversationGone({ ...s, project: CHATS }, 'x'), false);
  assert.equal(managerConversationGone({ ...s, project: HELPER }, 'x'), false);
  assert.equal(managerConversationGone({ ...s, role: 'session' }, 'x'), false);
  assert.equal(managerConversationGone(s, 'y'), false, 'another is the project\'s manager');
  assert.equal(managerConversationGone({ ...s, status: 'idle' }, 'x'), false);
});
