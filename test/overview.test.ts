// The overview every page asks for every 20 s (issue #922): what was read is kept, so asking again reads only the
// sessions something was stored for, and a long read lets others get their turn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { OverviewReader } from '../src/usage/overview.ts';
import { UsageQueries } from '../src/usage/queries.ts';

const NOON = new Date(2026, 11, 30, 12).getTime();
const DAY = 24 * 3600 * 1000;

function setup(sessions: string[]) {
  const store = new Store(openDatabase(':memory:'));
  for (const id of sessions) store.createSession({ id, project: 'p', runner: 'local', title: id, parentId: null, permissionMode: 'default' });
  const usage = new UsageQueries(store.database);
  // Which sessions were read, noted on the way to the real reads.
  const read: string[] = [];
  const lastReply = store.lastReply.bind(store);
  store.lastReply = (id) => { read.push(id); return lastReply(id); };
  const clock = { now: NOON };
  return { store, usage, read, clock, reader: new OverviewReader(store, usage, { now: () => clock.now }) };
}

const reply = (store: Store, id: string, seq: number, text: string) =>
  store.addHostLine(id, seq, NOON, { type: 'assistant', message: { content: [{ type: 'text', text }] } });
const call = (store: Store, id: string, messageId: string, output: number, at = NOON) => store.addUsage({
  sessionId: id, messageId, at, model: 'claude-haiku-4-5', input: 10, cacheWrite: 0, cacheRead: 0, output, thinking: null, cost: 0.5,
  project: 'p', role: 'session', team: null, subagent: null, branch: null, trigger: 'user', machine: 'pc',
});

test('asked again, only the sessions something was stored for are read again (#922)', async () => {
  const { store, read, reader } = setup(['a', 'b', 'c']);
  reply(store, 'a', 1, 'First.');
  await reader.read();
  assert.deepEqual(read.splice(0), ['a', 'b', 'c']);
  await reader.read();
  assert.deepEqual(read, []);

  reply(store, 'a', 2, 'Second.');
  assert.equal((await reader.read()).sessions.a!.lastReply, 'Second.');
  assert.deepEqual(read.splice(0), ['a']);

  store.addMessage('b', 'user', { text: 'hello' });
  await reader.read();
  assert.deepEqual(read, ['b']);
});

test('a model call stored, and one recorded again with more, shows at once (#922)', async () => {
  const { store, reader } = setup(['a', 'b']);
  assert.equal((await reader.read()).sessions.a!.total, 0);
  call(store, 'a', 'm1', 40);
  assert.deepEqual((await reader.read()).sessions.a, { today: 50, total: 50, costTotal: 0.5, calls: 1, unpriced: 0, lastReply: null, lastReplyAt: null });
  call(store, 'a', 'm1', 90);
  const o = await reader.read();
  assert.equal(o.sessions.a!.total, 100);
  assert.equal(o.todayTokens, 100);
});

test('at midnight today starts at nothing, and the totals stay (#922)', async () => {
  const { store, clock, reader } = setup(['a']);
  call(store, 'a', 'm1', 40);
  assert.equal((await reader.read()).todayTokens, 50);
  clock.now += DAY;
  const o = await reader.read();
  assert.deepEqual([o.todayTokens, o.sessions.a!.today, o.sessions.a!.total], [0, 0, 50]);
});

test('its figures are the ones perSession and todayTotal count (#922)', async () => {
  const { store, usage } = setup(['a', 'b', 'c']);
  // On the real clock, which perSession and todayTotal use.
  const now = Date.now();
  call(store, 'a', 'm1', 40, now);
  call(store, 'a', 'm2', 7, now - 3 * DAY);
  call(store, 'b', 'm3', 5, now - 3 * DAY);
  const o = await new OverviewReader(store, usage).read();
  for (const [id, per] of Object.entries(usage.perSession())) {
    const { lastReply: _, lastReplyAt: __, ...totals } = o.sessions[id]!;
    assert.deepEqual(totals, per, id);
  }
  assert.equal(o.sessions.c!.calls, 0);
  assert.equal(o.todayTokens, usage.todayTotal());
});

test('an ended session shows its last reply only when it called a model (#922)', async () => {
  const { store, reader } = setup(['ran', 'never']);
  for (const id of ['ran', 'never']) {
    reply(store, id, 1, 'Done.');
    store.updateSession(id, { status: 'ended' });
  }
  call(store, 'ran', 'm1', 40);
  const o = await reader.read();
  assert.deepEqual([o.sessions.ran!.lastReply, o.sessions.never!.lastReply], ['Done.', null]);
});

test('others get their turn during a long read, and windows that ask meanwhile share it (#922)', async () => {
  const ids = Array.from({ length: 50 }, (_, i) => `s${i}`);
  const { store, usage, read } = setup(ids);
  // A slice of no time at all: a turn for the others after every session.
  const reader = new OverviewReader(store, usage, { now: () => NOON, sliceMs: 0 });
  let turns = 0;
  let going = true;
  const other = () => { if (going) { turns++; setImmediate(other); } };
  setImmediate(other);
  const [one, two] = await Promise.all([reader.read(), reader.read()]);
  going = false;
  assert.ok(turns >= ids.length - 1, `${turns} turns`);
  assert.equal(one, two);
  assert.deepEqual(read, ids);
});
