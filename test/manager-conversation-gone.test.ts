// A manager whose conversation Claude Code no longer has (#810; Simon, 2026-12-23, question #3856 "a — Say so, with a
// button"): its resume ends on "No conversation found", it is not started afresh or tried again, writing to it keeps the
// message for the new manager, and Start a new manager (newManager) replaces it with a fresh one of the same name that
// gets Ledung's note first and then every message sent to the old one after its last reply (acceptance round 1, point 2:
// over several failed resumes and a restart), and the old one is archived. Refused while the old one runs, or when its conversation is still
// there. Claude Code is never started: the Session's start stands in for it, refusing a resume of a conversation the
// test calls gone the way Claude Code does (exit code 1, its stderr line in the end reason). The page's rule is the
// shared managerConversationGone, tested here too.
import { after, mock, test } from 'node:test';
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
import { composerClosed } from '../web/src/accountSwitch.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const original = { start: Session.prototype.start, deliver: Session.prototype.deliver };

/** Conversations Claude Code no longer has. */
const gone = new Set<string>();
/** Each start: the conversation it resumed, or null for a fresh one. */
const starts: (string | null)[] = [];

type Inside = { id: string; resume?: string; agent: object | null; store: Store; update(f: object): void };
const refusal = (id: string) => `Claude Code exited with code 1.\nNo conversation found with session ID: ${id}`;
const tick = () => new Promise((r) => setTimeout(r, 5));

// A resume of a conversation that is gone starts, takes what is handed to it (the person's held messages, the inbox), and
// then exits on Claude Code's refusal, as the real one does once Ledung writes to it (#810 try-out): so what it took is
// marked delivered and gone from the held list, as after a real failed resume.
Session.prototype.start = async function (this: Session) {
  const s = this as unknown as Inside;
  starts.push(s.resume ?? null);
  s.agent = { close() {} };
  s.update({ status: 'idle', claudeSessionId: s.resume ?? `cc-${s.id}` });
  if (s.resume && gone.has(s.resume)) {
    const conv = s.resume;
    setTimeout(() => {
      s.store.markInboxDelivered(s.store.undeliveredInbox(s.id).map((m) => m.id));
      s.store.markDelivered(s.store.undeliveredAnswers(s.id).map((q) => q.id));
      s.store.setHeldMessages(s.id, []);
      // Claude Code's error result for the refusal (seen in the try-out): no reply, nothing read.
      s.store.addMessage(s.id, 'sdk', { type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0 });
      s.agent = null;
      s.update({ status: 'ended', endedAt: Date.now(), endReason: refusal(conv) });
    }, 1);
  }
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
fs.mkdirSync(path.join(home, 'other'), { recursive: true });

const made: SessionManager[] = [];
after(() => {
  Object.assign(Session.prototype, original);
  for (const m of made) m.detachAll();
  removeTemp(base);
});

type Talk = { messageManager(from: string, to: string, text: string): Promise<string>; listManagers(id: string): string };

/** A Ledung on `store`, as after a start or a restart. */
function open(store: Store, opts: { locked?: boolean } = {}) {
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({
    userName: 'Simon', browseRoots: [home],
    projects: [
      { name: 'shop', runner: 'local', path: path.join(home, 'shop'), ...(opts.locked ? { lockdown: { level: 'A' } } : {}) },
      { name: 'other', runner: 'local', path: path.join(home, 'other') },
    ],
  }), store, () => {}));
  made.push(manager);
  return {
    store, manager, current: () => manager.projectStore.get('shop')!.managerId,
    talk: (manager as unknown as { management: Talk }).management,
  };
}

/**
 * A Ledung whose project "shop" has a manager "Shop boss" with conversation `conv`, ended (stopped when idle) after a
 * last reply; what it read before that reply (a message, an inbox item) is not for a new manager. "other" has a manager
 * "Other boss", running.
 */
async function ledung(conv: string, opts: { locked?: boolean } = {}) {
  starts.length = 0;
  const store = new Store(openDatabase(':memory:'));
  store.createSession({ id: 'old', project: 'shop', runner: 'local', title: 'Shop boss', parentId: null, permissionMode: 'default', role: 'manager' });
  store.addMessage('old', 'user', { text: 'Read long ago.' });
  store.markInboxDelivered([store.addInbox('old', 'ledung:flow', 'Delivered long ago.').id]);
  store.addMessage('old', 'sdk', { type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } });
  store.updateSession('old', { claudeSessionId: conv, status: 'ended', endedAt: Date.now(), endReason: 'Stopped.' });
  store.createSession({ id: 'boss', project: 'other', runner: 'local', title: 'Other boss', parentId: null, permissionMode: 'default', role: 'manager' });
  store.updateSession('boss', { claudeSessionId: 'conv-boss', status: 'idle' });
  const l = open(store, opts);
  l.manager.projectStore.setManager('shop', 'old');
  l.manager.projectStore.setManager('other', 'boss');
  await tick();
  return l;
}

const refused = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);
/** The person writes to it from the page, and its resume fails on the missing conversation. */
async function failedResume(manager: SessionManager, text: string) {
  await manager.send('old', text, true);
  await tick();
}

test('#810: a manager resume with the conversation missing ends in the state the chat shows, and is not tried again', async () => {
  gone.add('conv-a');
  const { store, manager, current } = await ledung('conv-a');
  await failedResume(manager, 'Are you there?');
  assert.deepEqual(starts, ['conv-a'], 'one refused resume, no fresh start in its place (#718 leaves managers out)');
  const info = store.getSession('old')!;
  assert.equal(info.status, 'ended');
  assert.equal(info.claudeSessionId, 'conv-a', 'its conversation id is kept: nothing is dropped without the person');
  assert.equal(current(), 'old', 'still the project\'s manager');
  assert.equal(managerConversationGone(info, current()), true, 'the page shows the notice with the button');
  // Resume (the header's button, a wake-up, a run's step): refused with the reason, and nothing started (round 1, point 2).
  for (const error of [await refused(manager.resume('old')), await refused(manager.resumeIfEnded('old'))]) {
    assert.match(error!, /Claude Code no longer has its conversation/);
    assert.match(error!, /30 days, unless cleanupPeriodDays/);
    assert.match(error!, /Claude account was changed/);
    assert.match(error!, /waits for the new manager/);
    assert.match(error!, /Start a new manager/);
  }
  assert.deepEqual(starts, ['conv-a'], 'no second doomed resume');
});

test('#810: writing to a stuck manager keeps the message for the new one and says so, without another resume', async () => {
  gone.add('conv-w');
  const { store, manager } = await ledung('conv-w');
  await failedResume(manager, 'Are you there?');
  await manager.send('old', 'Second try.', true);
  await tick();
  assert.deepEqual(starts, ['conv-w'], 'no resume for the second message');
  const shown = store.listMessages('old').slice(-2);
  assert.deepEqual([shown[0]!.kind, shown[0]!.data.text, shown[0]!.data.page], ['user', 'Second try.', true], 'in the chat, as the person\'s');
  assert.match(shown[1]!.data.text, /Kept for the new manager/);
  assert.match((await refused(manager.send('old', '/compact', true)))!, /A command needs the manager's conversation/);
});

test('#810: other managers are told the truth: it can\'t start until a new manager is started, and their message waits', async () => {
  gone.add('conv-m');
  const { store, manager, talk } = await ledung('conv-m');
  await failedResume(manager, 'Are you there?');
  assert.match(talk.listManagers('boss'), /"Shop boss" \(old\) for shop: its conversation is gone, so it can't start until Simon starts a new manager in its place; a message waits for that new manager/);
  const said = await talk.messageManager('boss', 'old', 'PEARS-42 from other.');
  assert.match(said, /can't start: Claude Code no longer has its conversation\. Your message waits for the new manager Simon starts in its place/);
  await tick();
  assert.deepEqual(starts, ['conv-m'], 'not resumed for it');
  assert.equal(store.undeliveredInbox('old').at(-1)!.source, 'manager:boss', 'it waits in the old one\'s inbox');
});

test('#810: Start a new manager gets every message since the last reply, over two failed resumes: same name, note first, old one archived', async () => {
  gone.add('conv-b');
  const { store, manager, current, talk } = await ledung('conv-b');
  // First failed resume: the person's message and a run's note go in, and are lost with it.
  store.addInbox('old', 'ledung:flow', 'Run run-9 waits at Review.');
  await failedResume(manager, 'First note: PLUM-7.');
  // Second failed resume, an account switch's (still tried: the conversation might be in that account's folder).
  store.addInbox('old', 'manager:boss', 'From another manager: hello.');
  await manager.resume('old', { account: null });
  await tick();
  assert.deepEqual(starts, ['conv-b', 'conv-b']);
  assert.equal(store.getSession('old')!.status, 'ended');
  // While stuck: the person writes again, another manager writes, a clear meant for the old conversation waits.
  await manager.send('old', 'Third try.', true);
  await tick();
  await talk.messageManager('boss', 'old', 'PEARS-42 from other.');
  store.addInbox('old', 'clear:boss:30', 'Fresh start.');
  const fresh = await manager.newManager('old');
  assert.notEqual(fresh.id, 'old');
  assert.equal(current(), fresh.id, 'the project\'s manager now');
  assert.equal(fresh.title, 'Shop boss', 'the old one\'s name kept');
  assert.equal(fresh.role, 'manager');
  assert.equal(starts.at(-1), null, 'a fresh conversation, not a resume');
  const waiting = store.undeliveredInbox(fresh.id);
  assert.match(waiting[0]!.text, /previous manager, whose conversation Claude Code no longer has/);
  assert.match(waiting[0]!.text, /read the project's notes and your memory/);
  assert.match(waiting[0]!.text, /5 messages sent to it after its last reply, which it never read, follow/);
  assert.equal(waiting[0]!.source, 'ledung');
  const rest = waiting.slice(1);
  assert.deepEqual(rest.map((m) => m.source), ['ledung:flow', 'ledung', 'manager:boss', 'ledung', 'manager:boss'], 'in the order sent, from their senders');
  assert.equal(rest[0]!.text, 'Run run-9 waits at Review.');
  assert.match(rest[1]!.text, /^Simon wrote this to the previous manager \(.+\), which never read it:\n\nFirst note: PLUM-7\.$/);
  assert.equal(rest[2]!.text, 'From another manager: hello.');
  assert.match(rest[3]!.text, /never read it:\n\nThird try\.$/);
  assert.match(rest[4]!.text, /PEARS-42 from other\./);
  assert.doesNotMatch(waiting.map((m) => m.text).join('\n'), /long ago|Fresh start/, 'nothing it read, and not the clear');
  assert.deepEqual(store.undeliveredInbox('old'), [], 'nothing left on the old one');
  assert.deepEqual(store.heldMessages('old'), []);
  const old = store.getSession('old')!;
  assert.ok(old.archivedAt, 'the old one is archived');
  assert.match(store.listMessages('old').map((m) => m.data?.text ?? '').join('\n'), /a new manager replaced it/);
  assert.equal(managerConversationGone(old, current()), false, 'no notice on the old chat any more');
  // A second press on the old chat (another tab) starts nothing more.
  assert.match((await refused(manager.newManager('old')))!, /no longer the manager of "shop"/);
});

test('#810: a Ledung restart in between loses nothing: the new manager gets what the failed resume took and what came after', async () => {
  gone.add('conv-r');
  const first = await ledung('conv-r');
  first.store.addInbox('old', 'ledung:flow', 'Run run-9 waits at Review.');
  await failedResume(first.manager, 'What was the code word?');
  first.manager.detachAll();
  // Restarted (as after a release): no live session for the old manager any more.
  const { store, manager, talk } = open(first.store);
  // Both written in the same millisecond (acceptance round 2: they tied, and other managers' messages went first): the
  // store's save time keeps the order they were saved in.
  const frozen = Date.now();
  const clock = mock.method(Date, 'now', () => frozen);
  try {
    await manager.send('old', 'After the restart.', true);
    await talk.messageManager('boss', 'old', 'PEARS-42 from other.');
  } finally {
    clock.mock.restore();
  }
  assert.deepEqual(starts, ['conv-r'], 'not resumed after the restart either');
  const fresh = await manager.newManager('old');
  const waiting = store.undeliveredInbox(fresh.id);
  assert.match(waiting[0]!.text, /4 messages sent to it/);
  const expected = [/^Run run-9 waits at Review\.$/, /never read it:\n\nWhat was the code word\?$/, /never read it:\n\nAfter the restart\.$/, /PEARS-42 from other\./];
  assert.equal(waiting.length, 1 + expected.length);
  expected.forEach((re, i) => assert.match(waiting[i + 1]!.text, re));
});

test('#810: an answer to the old manager\'s question, taken by a refused resume, reaches the new manager with the question', async () => {
  gone.add('conv-q');
  const { store, manager } = await ledung('conv-q');
  // Answered and read before its last reply: not for the new one.
  const read = store.createQuestion({ sessionId: 'old', question: 'Which shop?', options: null, addressedTo: 'user' });
  store.answerQuestion(read.id, 'The corner one.', 'user');
  store.markDelivered([read.id]);
  store.addMessage('old', 'sdk', { type: 'assistant', message: { content: [{ type: 'text', text: 'Noted.' }] } });
  const colour = store.createQuestion({ sessionId: 'old', question: 'Which colour for the sign?', options: null, addressedTo: 'user' });
  const size = store.createQuestion({ sessionId: 'old', question: 'Which size?', options: null, addressedTo: 'user' });
  // A late answer: it resumes the old one, whose resume is refused and takes the answer with it.
  await manager.answerQuestion(colour.id, 'Blue, PLUM-3.');
  await tick();
  assert.deepEqual(starts, ['conv-q']);
  assert.ok(store.getQuestion(colour.id)!.deliveredAt, 'the refused resume took it');
  await manager.send('old', 'And make it big.', true);
  const fresh = await manager.newManager('old');
  const waiting = store.undeliveredInbox(fresh.id);
  assert.match(waiting[0]!.text, /2 messages sent to it/);
  assert.equal(waiting.length, 3);
  assert.equal(waiting[1]!.source, 'ledung', 'Ledung\'s, quoted: not an answer to a question of the new one\'s');
  assert.match(waiting[1]!.text, new RegExp(`^Simon answered the previous manager's question #${colour.id} \\(.+\\), which it never read\\. The question was:\n\nWhich colour for the sign\\?\n\nThe answer:\n\nBlue, PLUM-3\\.$`));
  assert.match(waiting[2]!.text, /never read it:\n\nAnd make it big\.$/, 'in the order given');
  assert.doesNotMatch(waiting.map((m) => m.text).join('\n'), /corner one/, 'not an answer it read');
  // Its open question is the new one's now: the answer goes to a manager that runs, as its own question.
  assert.equal(store.getQuestion(size.id)!.sessionId, fresh.id);
  await manager.answerQuestion(size.id, 'Large.');
  assert.deepEqual(store.undeliveredAnswers(fresh.id).map((q) => q.id), [size.id]);
  assert.deepEqual(starts.filter((c) => c === 'conv-q'), ['conv-q'], 'the old one never tried again');
});

test('#810: the replaced manager takes nothing more: no resume, writing to it points at the new one, its box is closed', async () => {
  gone.add('conv-x');
  const { store, manager } = await ledung('conv-x');
  await failedResume(manager, 'Are you there?');
  const fresh = await manager.newManager('old');
  const old = store.getSession('old')!;
  assert.equal(old.replacedBy, fresh.id, 'marked as replaced because its conversation was gone');
  assert.equal(composerClosed(old), true, 'the page closes its message box');
  const before = starts.length;
  for (const error of [
    await refused(manager.send('old', 'Hello again?', true)),
    await refused(manager.resume('old')),
    await refused(manager.resumeIfEnded('old')),
    // An account switch's resume too: there is a new manager in its place now.
    await refused(manager.resume('old', { account: null })),
  ]) {
    assert.match(error!, /This manager was replaced by "Shop boss" because Claude Code no longer has its conversation/);
    assert.match(error!, /Write to the new manager instead/);
  }
  assert.equal(starts.length, before, 'nothing started');
  assert.doesNotMatch(store.listMessages('old').map((m) => m.data?.text ?? '').join('\n'), /Hello again/, 'not kept where nobody reads it');
  // What still comes for it (a session's report to its manager) goes on to the new one.
  store.addInbox('old', 'manager:worker', 'Report: done.');
  (manager as unknown as { wakeUp(id: string): void }).wakeUp('old');
  assert.deepEqual(store.undeliveredInbox('old'), []);
  assert.equal(store.undeliveredInbox(fresh.id).at(-1)!.text, 'Report: done.');
  // Kept over a restart: the mark is in the store.
  const again = open(store);
  assert.match((await refused(again.manager.resume('old')))!, /was replaced/);
});

test('#810: two presses at once start one new manager', async () => {
  gone.add('conv-c');
  const { manager } = await ledung('conv-c');
  await failedResume(manager, 'Are you there?');
  const [a, b] = await Promise.all([manager.newManager('old'), manager.newManager('old')]);
  assert.equal(a.id, b.id);
  assert.equal(starts.filter((s) => s === null).length, 1);
});

test('#810: refused while the old manager runs, or while its conversation is still there', async () => {
  const { store, manager, current } = await ledung('conv-here');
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
  const { store, manager, current } = await ledung('conv-d', { locked: true });
  assert.equal(isLocked(manager.projectStore.get('shop')!.config), true, 'the project is locked');
  await failedResume(manager, 'Are you there?');
  await manager.send('old', 'Kept.', true);
  assert.equal(managerConversationGone(store.getSession('old')!, current()), true);
  const fresh = await manager.newManager('old');
  assert.equal(current(), fresh.id);
  assert.ok(store.getSession('old')!.archivedAt);
  assert.match(store.undeliveredInbox(fresh.id)[0]!.text, /2 messages sent to it/);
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
