import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';

function freshStore(): Store {
  return new Store(openDatabase(':memory:'));
}

test('a status that changes restarts its clock; the same status again keeps it (issue #265)', () => {
  const store = freshStore();
  const before = Date.now();
  const s = store.createSession({ id: 's1', project: 'p', runner: 'local', title: 'New session', parentId: null, permissionMode: 'default' });
  assert.equal(s.statusSince, s.createdAt, 'a new session has been starting since it was made');
  store.database.prepare('UPDATE sessions SET status_since = 5 WHERE id = ?').run('s1');
  store.updateSession('s1', { status: 'starting', title: 'x' });
  assert.equal(store.getSession('s1')!.statusSince, 5, 'same status: the clock goes on');
  store.updateSession('s1', { title: 'y' });
  assert.equal(store.getSession('s1')!.statusSince, 5, 'no status given: the clock goes on');
  store.updateSession('s1', { status: 'running' });
  assert.ok(store.getSession('s1')!.statusSince! >= before, 'a new status: the clock restarts');
  store.database.prepare('UPDATE sessions SET status_since = 5 WHERE id = ?').run('s1');
  store.markUnfinishedSessionsEnded('Ledung stopped');
  const ended = store.getSession('s1')!;
  assert.equal(ended.statusSince, ended.endedAt, 'ended by the sweep: since then');
});

test('the latest user message time, for the time line (issue #265)', () => {
  const store = freshStore();
  store.createSession({ id: 's1', project: 'p', runner: 'local', title: 'New session', parentId: null, permissionMode: 'default' });
  assert.equal(store.lastUserMessageAt('s1'), null);
  const first = store.addMessage('s1', 'user', { text: 'hi' });
  store.addMessage('s1', 'event', { text: 'later, not a prompt' });
  assert.equal(store.lastUserMessageAt('s1'), first.at);
});

test('stores sessions and their messages in order, with paging', () => {
  const store = freshStore();
  store.createSession({ id: 's1', project: 'p', runner: 'local', title: 'New session', parentId: null, permissionMode: 'default' });
  for (let i = 0; i < 5; i++) store.addMessage('s1', 'user', { text: `m${i}` });
  const last3 = store.listMessages('s1', { limit: 3 });
  assert.deepEqual(last3.map((m) => m.data.text), ['m2', 'm3', 'm4']);
  const before = store.listMessages('s1', { beforeId: last3[0]!.id, limit: 10 });
  assert.deepEqual(before.map((m) => m.data.text), ['m0', 'm1']);
});

test('pages forward from a message, oldest first, for a reconnect (issue #178)', () => {
  const store = freshStore();
  store.createSession({ id: 's1', project: 'p', runner: 'local', title: 'New session', parentId: null, permissionMode: 'default' });
  store.createSession({ id: 's2', project: 'p', runner: 'local', title: 'Other', parentId: null, permissionMode: 'default' });
  const ids = [0, 1, 2, 3, 4].map((i) => store.addMessage('s1', 'user', { text: `m${i}` }).id);
  store.addMessage('s2', 'user', { text: 'elsewhere' });
  assert.deepEqual(store.listMessages('s1', { afterId: ids[1], limit: 2 }).map((m) => m.data.text), ['m2', 'm3']);
  assert.deepEqual(store.listMessages('s1', { afterId: ids[3] }).map((m) => m.data.text), ['m4']);
  assert.deepEqual(store.listMessages('s1', { afterId: ids[4] }), []);
});

test('updates only the given session fields', () => {
  const store = freshStore();
  store.createSession({ id: 's1', project: 'p', runner: 'docker', title: 'New session', parentId: null, permissionMode: 'default' });
  store.updateSession('s1', { status: 'idle', claudeSessionId: 'abc' });
  const s = store.getSession('s1')!;
  assert.equal(s.status, 'idle');
  assert.equal(s.claudeSessionId, 'abc');
  assert.equal(s.title, 'New session');
});

test('a permission can be decided only once', () => {
  const store = freshStore();
  store.createSession({ id: 's1', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default' });
  store.createPermission({ id: 'p1', sessionId: 's1', toolName: 'Bash', input: { command: 'ls' }, title: null, reason: null });
  assert.equal(store.pendingPermissions().length, 1);
  assert.equal(store.decidePermission('p1', 'allowed', 'simon', null), true);
  assert.equal(store.decidePermission('p1', 'denied', 'simon', 'no'), false);
  assert.equal(store.getPermission('p1')!.status, 'allowed');
  assert.equal(store.pendingPermissions().length, 0);
});

test('after a crash, unfinished sessions are marked ended and their prompts cancelled', () => {
  const store = freshStore();
  store.createSession({ id: 's1', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default' });
  store.createSession({ id: 's2', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default' });
  store.updateSession('s2', { status: 'ended' });
  store.createPermission({ id: 'p1', sessionId: 's1', toolName: 'Bash', input: {}, title: null, reason: null });
  assert.equal(store.markUnfinishedSessionsEnded('crash'), 1);
  assert.equal(store.getSession('s1')!.status, 'ended');
  assert.equal(store.getSession('s1')!.endReason, 'crash');
  assert.equal(store.getPermission('p1')!.status, 'cancelled');
});

test('remembers each session\'s permission mode', () => {
  const store = freshStore();
  store.createSession({ id: 's1', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'auto' });
  assert.equal(store.getSession('s1')!.permissionMode, 'auto');
  store.updateSession('s1', { permissionMode: 'plan' });
  assert.equal(store.getSession('s1')!.permissionMode, 'plan');
});

test('questions: numbered, answered once, waiting until delivered', () => {
  const store = freshStore();
  store.createSession({ id: 's1', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default' });
  const a = store.createQuestion({ sessionId: 's1', question: 'Tabs or spaces?', options: ['tabs', 'spaces'], addressedTo: 'user' });
  const b = store.createQuestion({ sessionId: 's1', question: 'Ship it?', options: null, addressedTo: 'user' });
  assert.equal(b.id, a.id + 1);
  assert.deepEqual(store.getQuestion(a.id)!.options, ['tabs', 'spaces']);
  assert.deepEqual(store.listQuestions().filter((q) => q.status === 'open').map((q) => q.id), [a.id, b.id]);

  assert.equal(store.answerQuestion(a.id, 'spaces', 'user'), true);
  assert.equal(store.answerQuestion(a.id, 'tabs', 'user'), false, 'an answered question cannot be answered again');
  assert.equal(store.getQuestion(a.id)!.answer, 'spaces');
  assert.equal(store.getQuestion(a.id)!.answeredBy, 'user');
  assert.deepEqual(store.undeliveredAnswers('s1').map((q) => q.id), [a.id]);
  store.markDelivered([a.id]);
  assert.deepEqual(store.undeliveredAnswers('s1'), []);
  assert.ok(store.getQuestion(a.id)!.deliveredAt);

  assert.equal(store.withdrawQuestion(b.id, 'No longer needed.'), true);
  assert.equal(store.answerQuestion(b.id, 'yes', 'user'), false, 'a withdrawn question cannot be answered');
  assert.equal(store.getQuestion(b.id)!.status, 'withdrawn');
});

test("keeps the model a session was started with, apart from the model Claude Code reports", () => {
  const store = freshStore();
  store.createSession({ id: 's1', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default', requestedModel: 'sonnet' });
  store.createSession({ id: 's2', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default' });
  store.updateSession('s1', { model: 'claude-sonnet-5-5' });
  assert.equal(store.getSession('s1')!.requestedModel, 'sonnet');
  assert.equal(store.getSession('s1')!.model, 'claude-sonnet-5-5');
  assert.equal(store.getSession('s2')!.requestedModel, null);
});

test('last reply: the short line after ask_user shows the question instead', () => {
  const store = freshStore();
  store.createSession({ id: 's1', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default' });
  const say = (content: unknown[]) => store.addMessage('s1', 'sdk', { type: 'assistant', message: { content } });
  say([{ type: 'text', text: 'Looking into it.' }]);
  say([{ type: 'tool_use', id: 'a', name: 'mcp__ledung__ask_user', input: { question: 'Release now?' } }]);
  say([{ type: 'text', text: 'Waiting for your answer.' }]);
  assert.equal(store.lastReply('s1')!.text, 'Release now?');
  // After the answer, the next turn's short reply is a real reply.
  store.addMessage('s1', 'user', { text: 'yes' });
  say([{ type: 'text', text: 'Done.' }]);
  assert.equal(store.lastReply('s1')!.text, 'Done.');
});

test("#232: the word hooks' queries read one session's user messages since a time, and its refusal questions, nothing else", () => {
  const store = new Store(openDatabase(':memory:'));
  for (const id of ['s1', 's2']) store.createSession({ id, project: 'p', runner: 'local', title: id, parentId: null, permissionMode: 'default' });
  const t0 = Date.parse('2026-11-10T12:00:00Z');
  store.addMessage('s1', 'user', { text: 'old' }, t0 - 1);
  const a = store.addMessage('s1', 'user', { text: 'first' }, t0 + 1);
  store.addMessage('s1', 'sdk', { type: 'assistant' }, t0 + 2);
  store.addMessage('s1', 'event', { text: 'note' }, t0 + 3);
  store.addMessage('s2', 'user', { text: "another session's" }, t0 + 4);
  const b = store.addMessage('s1', 'user', { text: 'second', from: 'ledung' }, t0 + 5);
  // Only s1's user messages after t0, oldest first; a delivery is a user message too, which the hooks then leave out by `from`.
  assert.deepEqual(store.userMessagesSince('s1', t0).map((m) => m.id), [a.id, b.id]);
  assert.deepEqual(store.userMessagesSince('s2', t0).map((m) => m.data.text), ["another session's"]);
  assert.deepEqual(store.userMessagesSince('s1', t0 + 5), [], 'since is exclusive, as the hooks compared');

  const refusal = (toolUseId: string) => ({ title: 'Refused', issue: 'x', rank: 0, refusal: { toolName: 'Bash', input: { command: 'ls' }, reason: 'r', toolUseId } });
  const plain = store.createQuestion({ sessionId: 's1', question: 'plain', options: null, addressedTo: 'user' });
  const closed = store.createQuestion({ sessionId: 's1', question: 'r1', options: null, addressedTo: 'user', details: refusal('t1') as never });
  store.answerQuestion(closed.id, 'Deny', 'user');
  const open1 = store.createQuestion({ sessionId: 's1', question: 'r2', options: null, addressedTo: 'user', details: refusal('t2') as never });
  const open2 = store.createQuestion({ sessionId: 's1', question: 'r3', options: null, addressedTo: 'user', details: refusal('t3') as never });
  store.createQuestion({ sessionId: 's2', question: 'theirs', options: null, addressedTo: 'user', details: refusal('t4') as never });
  // s1's refusal questions only, open ones first (oldest first), then the rest; never the plain question or s2's.
  const got = store.refusalQuestions('s1');
  assert.deepEqual(got.map((q) => q.id), [open1.id, open2.id, closed.id]);
  assert.ok(!got.some((q) => q.id === plain.id));
  assert.equal(got[2]!.details!.refusal!.toolUseId, 't1');
});

test('#810: messages and inbox items saved in the same millisecond keep the order they were saved in', () => {
  const store = freshStore();
  store.createSession({ id: 's1', project: 'p', runner: 'local', title: 'New session', parentId: null, permissionMode: 'default' });
  const frozen = Date.now();
  const clock = mock.method(Date, 'now', () => frozen);
  try {
    const a = store.addMessage('s1', 'user', { text: 'first' });
    const b = store.addInbox('s1', 'manager:boss', 'second');
    const c = store.addMessage('s1', 'user', { text: 'third' });
    const d = store.addInbox('s1', 'ledung', 'fourth');
    assert.ok(a.at < b.createdAt && b.createdAt < c.at && c.at < d.createdAt, 'each after the one before, across both tables');
    assert.ok(a.at >= frozen, 'never earlier than now');
  } finally {
    clock.mock.restore();
  }
});
