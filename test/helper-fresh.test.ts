// The Ledung Helper whose conversation Claude Code can't find (#716): a resume refused with "No conversation found"
// starts a fresh conversation in the same chat, says so once, and the message that resumed it goes to the fresh one,
// instead of the Helper ending with an error. Claude Code is never started: the Session's start stands in for it,
// refusing a resume of a conversation the test calls gone the way Claude Code does (exit code 1, its stderr line in
// the end reason, as Martin's page showed it on 2026-12-17), and what goes into Claude Code is read from the session's
// input queue. The session's own send and delivery, and the manager's handling, run as they are.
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
import { HELPER } from '../src/shared/protocol.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const original = { start: Session.prototype.start };

/** Conversations Claude Code no longer has. */
const gone = new Set<string>();
/** When Claude Code exits on a refused resume: during the start, or after the message went in (Martin's case). */
let refuseAfterSend = true;
/** Hold the message at the refusal (as a usage stop does): it never went in. */
let holdAtRefusal = false;
/** Each start: the conversation it resumed, or null for a fresh one. */
const starts: (string | null)[] = [];
/** What went into Claude Code, per start, in the order of `starts`. */
const took: string[][] = [];

type Inside = {
  id: string; resume?: string; store: Store; agent: object | null; input: { push(text: string): void };
  record(kind: string, data: unknown): void; update(f: object): void;
};
const refusal = (id: string) => `Claude Code exited with code 1.\nNo conversation found with session ID: ${id}`;

Session.prototype.start = async function (this: Session) {
  const s = this as unknown as Inside;
  starts.push(s.resume ?? null);
  const mine: string[] = [];
  took.push(mine);
  // Claude Code's input: what a turn hands it.
  s.input.push = (text: string) => { mine.push(text); };
  // The events Session.start records.
  s.record('event', { text: s.resume ? 'Session resumed.' : 'Session started.' });
  if (s.resume && gone.has(s.resume)) {
    const end = () => s.update({ status: 'ended', endedAt: Date.now(), endReason: refusal(s.resume!) });
    if (refuseAfterSend) {
      s.agent = { close() {} };
      s.update({ status: 'idle', paused: holdAtRefusal });
      setTimeout(end, 20);
    } else end();
    return;
  }
  s.agent = { close() {} };
  s.update({ status: 'idle' });
};

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-helper-fresh-')));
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

const settle = () => new Promise((r) => setTimeout(r, 150));

/** A Ledung on `store`. */
function open(store: Store): SessionManager {
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({
    userName: 'Martin', browseRoots: [home], projects: [{ name: 'shop', runner: 'local', path: path.join(home, 'shop') }],
  }), store, () => {}));
  made.push(manager);
  return manager;
}

/** A Ledung whose Helper had a conversation, `conv`, and ended (stopped when idle); a project session as well. */
async function ledung(conv: string) {
  starts.length = 0;
  took.length = 0;
  const store = new Store(openDatabase(':memory:'));
  const manager = open(store);
  await manager.openHelper();
  const id = manager.helperInfo().sessionId!;
  store.updateSession(id, { claudeSessionId: conv, status: 'ended', endedAt: 1, endReason: 'Stopped.' });
  starts.length = 0;
  took.length = 0;
  const notes = () => store.listMessages(id).filter((m) => m.kind === 'event' && /could not be continued/.test(m.data.text));
  return { store, manager, id, notes };
}

test("#716: a message to the Helper whose conversation is gone goes to a fresh conversation, said once, not \"Ended with an error\"", async () => {
  gone.add('conv-gone-a');
  refuseAfterSend = true;
  holdAtRefusal = false;
  const { store, manager, id, notes } = await ledung('conv-gone-a');
  await manager.send(id, 'I want you to be able to update ledung if asked to.');
  await settle();
  assert.deepEqual(starts, ['conv-gone-a', null], 'the refused resume, then one fresh start');
  const info = store.getSession(id)!;
  assert.notEqual(info.status, 'ended', 'the Helper runs on');
  assert.equal(info.project, HELPER);
  assert.equal(info.endReason, null);
  assert.equal(manager.helperInfo().sessionId, id, 'the same chat, not a new one');
  assert.deepEqual(took, [['I want you to be able to update ledung if asked to.'], ['I want you to be able to update ledung if asked to.']],
    'the refused process took it, then the fresh conversation takes it once');
  assert.equal(notes().length, 1, 'the page says it once');
  // Shown once in the chat: handed over again, not stored a second time.
  assert.equal(store.listMessages(id).filter((m) => m.kind === 'user').length, 1);
});

test('#716: Claude Code refusing during the start: the send is not refused, and reaches the fresh conversation', async () => {
  gone.add('conv-gone-b');
  refuseAfterSend = false;
  const { store, manager, id, notes } = await ledung('conv-gone-b');
  await manager.send(id, 'Hello again?');
  await settle();
  assert.deepEqual(starts, ['conv-gone-b', null]);
  assert.deepEqual(took, [[], ['Hello again?']], 'sent once, to the fresh conversation');
  assert.notEqual(store.getSession(id)!.status, 'ended');
  assert.equal(notes().length, 1);
});

test('#716: a second message that joined the refused turn while it ran reaches the fresh conversation too (test review of PR #720)', async () => {
  gone.add('conv-gone-e');
  refuseAfterSend = true;
  holdAtRefusal = false;
  const { manager, id, notes } = await ledung('conv-gone-e');
  await manager.send(id, 'First.');
  // The turn runs: the second joins it, as typed during a reply.
  await manager.send(id, 'And second.');
  await settle();
  assert.deepEqual(starts, ['conv-gone-e', null]);
  assert.deepEqual(took[0], ['First.', 'And second.'], 'the refused process took both, the second joining its turn');
  // A delivery puts what waits into one message, a blank line between (Session.deliver).
  assert.deepEqual(took[1], ['First.\n\nAnd second.'], 'both go to the fresh conversation, once each');
  assert.equal(notes().length, 1);
});

test('#716: a message still held when Claude Code refused goes to the fresh conversation once, not twice (self-check, finding 2)', async () => {
  gone.add('conv-gone-c');
  refuseAfterSend = true;
  holdAtRefusal = true;
  const { store, manager, id, notes } = await ledung('conv-gone-c');
  try {
    await manager.send(id, 'Held?');
    await settle();
  } finally {
    holdAtRefusal = false;
  }
  assert.deepEqual(starts, ['conv-gone-c', null]);
  assert.deepEqual(took, [[], ['Held?']], 'held at the refusal, then once to the fresh conversation');
  assert.deepEqual(store.heldMessages(id), []);
  assert.equal(notes().length, 1);
});

test('#716: a Helper already ended on that refusal starts nothing on a later event; only its next message starts it fresh (self-check, finding 1)', async () => {
  gone.add('conv-gone-d');
  const first = await ledung('conv-gone-d');
  const { store, id, notes } = first;
  // As a Helper left stuck before this fix: ended on the refusal in an earlier run; this Ledung never saw it run.
  store.updateSession(id, { endReason: refusal('conv-gone-d') });
  first.manager.detachAll();
  const manager = open(store);
  await manager.setModel(id, 'haiku');
  await settle();
  assert.deepEqual(starts, [], 'a model change starts nothing');
  assert.equal(notes().length, 0);
  refuseAfterSend = false;
  await manager.send(id, 'Are you there?');
  await settle();
  assert.deepEqual(starts, ['conv-gone-d', null]);
  assert.deepEqual(took, [[], ['Are you there?']]);
  assert.equal(notes().length, 1);
});

test('#716: only that refusal of the Helper starts fresh: another error, or a project session refused the same way, still ends with it', async () => {
  refuseAfterSend = false;
  // A conversation that is there: resumed as before, no fresh start, no note.
  const kept = await ledung('conv-kept');
  await kept.manager.send(kept.id, 'Still there?');
  await settle();
  assert.deepEqual(starts, ['conv-kept']);
  assert.equal(kept.notes().length, 0);
  // The Helper ending for another reason ends as before.
  const other = await ledung('conv-other');
  const orig = Session.prototype.start;
  Session.prototype.start = async function (this: Session) {
    const s = this as unknown as Inside;
    // deepEqual above narrowed the list's type.
    (starts as (string | null)[]).push(s.resume ?? null);
    took.push([]);
    s.update({ status: 'ended', endedAt: Date.now(), endReason: 'Claude Code exited with code 1.\nSomething else went wrong' });
  };
  try {
    await assert.rejects(other.manager.send(other.id, 'Hi?'), /could not be resumed: Claude Code exited with code 1/);
  } finally {
    Session.prototype.start = orig;
  }
  await settle();
  assert.deepEqual(starts, ['conv-other'], 'no fresh start');
  assert.equal(other.notes().length, 0);
  // A project's session whose conversation is gone keeps today's error: only the Helper starts fresh.
  gone.add('conv-shop');
  const { store, manager } = await ledung('unused');
  store.createSession({ id: 'w', project: 'shop', runner: 'local', title: 'Worker', parentId: null, permissionMode: 'default', role: 'session' });
  store.updateSession('w', { claudeSessionId: 'conv-shop', status: 'ended', endedAt: 1, endReason: 'Stopped.' });
  starts.length = 0;
  await assert.rejects(manager.send('w', 'Go on.'), /No conversation found with session ID: conv-shop/);
  await settle();
  assert.deepEqual(starts, ['conv-shop']);
  assert.equal(store.getSession('w')!.status, 'ended');
});
