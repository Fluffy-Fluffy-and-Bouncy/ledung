// The last tool call of a session, read a little at a time and only once (issue #929): the pull request poll looks it up
// for every live session every 3 minutes, and read each one's whole history on the main thread to find it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { PullRequestPoller } from '../src/sessions/pr-poll.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';

const MOVES = ['EnterWorktree', 'ExitWorktree'];
const FILLER = 3000;

function world() {
  const db = openDatabase(':memory:');
  /** Messages handed out by every query on the messages, and the most by one of them. */
  const read = { rows: 0, most: 0 };
  const counting = new Proxy(db, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key !== 'prepare') return typeof value === 'function' ? value.bind(target) : value;
      return (sql: string) => {
        const statement = target.prepare(sql);
        if (!/\bFROM messages\b/.test(sql)) return statement;
        const count = (n: number) => { read.rows += n; read.most = Math.max(read.most, n); };
        return new Proxy(statement, {
          get(s, k) {
            if (k === 'all') return (...args: never[]) => { const rows = s.all(...args); count(rows.length); return rows; };
            const v = Reflect.get(s, k, s);
            return typeof v === 'function' ? v.bind(s) : v;
          },
        });
      };
    },
  }) as DatabaseSync;
  const store = new Store(counting);
  const session = (id: string) => store.createSession({ id, project: 'p', runner: 'local', title: id, parentId: null, permissionMode: 'default' });
  session('s');
  let n = 0;
  const call = (name: string, input: Record<string, unknown> = {}, parent: string | null = null, id = 's') => {
    const use = `toolu_${++n}`;
    store.addMessage(id, 'sdk', { type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id: use, name, input }] } });
    return use;
  };
  const answer = (use: string, content: unknown, isError = false, id = 's') =>
    store.addMessage(id, 'sdk', { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: use, content, is_error: isError }] } });
  const filler = (count = FILLER, id = 's') => { for (let i = 0; i < count; i++) store.addMessage(id, 'sdk', { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'working' }] } }); };
  return { store, session, call, answer, filler, read, last: () => store.lastToolCall('s', MOVES) };
}

test('#929: a call far back in a long history is found, and looking again reads only what was stored since', () => {
  const w = world();
  w.answer(w.call('EnterWorktree', { name: 'x' }), 'in x');
  w.filler();
  const found = { name: 'EnterWorktree', input: { name: 'x' }, result: 'in x' };
  assert.deepEqual(w.last(), found);
  assert.ok(w.read.rows >= FILLER, 'the first look read the history, so the count works');
  w.read.rows = 0;
  assert.deepEqual(w.last(), found);
  assert.equal(w.read.rows, 0, 'nothing new, nothing read');
  w.filler(5);
  assert.deepEqual(w.last(), found);
  assert.equal(w.read.rows, 5);
});

test('#929: a session that never made the call is read once too', () => {
  const w = world();
  w.filler();
  assert.equal(w.last(), null);
  assert.ok(w.read.rows >= FILLER);
  w.read.rows = 0;
  assert.equal(w.last(), null);
  assert.equal(w.read.rows, 0);
  w.answer(w.call('EnterWorktree', { name: 'late' }), 'in late');
  assert.equal(w.last()?.result, 'in late', 'and one made later is seen');
});

test('#929: a call looked up before its answer came gets the answer, or is dropped when it was refused', () => {
  const w = world();
  w.answer(w.call('EnterWorktree', { name: 'x' }), [{ type: 'text', text: 'in' }, { type: 'text', text: 'x' }]);
  assert.equal(w.last()?.result, 'in\nx');
  const refused = w.call('ExitWorktree');
  assert.deepEqual(w.last(), { name: 'ExitWorktree', input: {}, result: null }, 'no answer yet');
  w.answer(refused, 'Confirm first.', true);
  assert.equal(w.last()?.result, 'in\nx', 'refused: the one before it counts');
  const out = w.call('ExitWorktree');
  assert.equal(w.last()?.result, null);
  w.filler(300);
  w.answer(out, 'Exited.');
  assert.deepEqual(w.last(), { name: 'ExitWorktree', input: {}, result: 'Exited.' });
});

test("#929: a subagent's call and other tools don't count, and sessions are kept apart", () => {
  const w = world();
  w.session('other');
  w.answer(w.call('EnterWorktree', { name: 'mine' }), 'in mine');
  w.answer(w.call('EnterWorktree', { name: 'sub' }, 'toolu_parent'), 'in sub');
  w.answer(w.call('Edit', { file_path: 'EnterWorktree' }), 'done');
  w.answer(w.call('ExitWorktree', {}, null, 'other'), 'Exited.', false, 'other');
  assert.equal(w.last()?.result, 'in mine');
  assert.equal(w.store.lastToolCall('other', MOVES)?.name, 'ExitWorktree');
});

test('#929: long histories are read a little at a time, one after the other, and others get their turn', async () => {
  const w = world();
  w.session('two');
  w.answer(w.call('EnterWorktree', { name: 'x' }), 'in x');
  w.filler();
  w.filler(FILLER, 'two');
  let turns = 0;
  let going = true;
  const others = (async () => { while (going) { turns++; await new Promise((r) => setImmediate(r)); } })();
  try {
    await Promise.all([w.store.readToolCalls('s', MOVES), w.store.readToolCalls('two', MOVES)]);
  } finally {
    going = false;
    await others;
  }
  assert.ok(w.read.rows >= 2 * FILLER, 'both were read');
  assert.ok(w.read.most <= 50, `at most 50 messages in one go, not ${w.read.most}`);
  assert.ok(turns >= (2 * FILLER) / 50, `others had ${turns} turns`);
  w.read.rows = 0;
  assert.equal(w.last()?.result, 'in x');
  assert.equal(w.store.lastToolCall('two', MOVES), null);
  assert.equal(w.read.rows, 0, 'the look after it reads nothing more');
});

test('#929: the poll gives others a turn between two sessions, and one that fails ends only its round', async () => {
  let turn = 0;
  let going = true;
  const others = (async () => { while (going) { turn++; await new Promise((r) => setImmediate(r)); } })();
  const at: number[] = [];
  const poller = new PullRequestPoller({ show: () => {}, onBudget: () => {}, schedule: () => () => {} });
  const source = (fails: boolean) => ({
    ghScope: 'local',
    gitState: async () => { at.push(turn); if (fails) throw new Error('no git'); return null; },
    ghApi: async () => ({ ok: false as const, stdout: '', error: '' }),
  });
  for (let i = 0; i < 5; i++) poller.watch(`s${i}`, source(i === 0));
  const said = console.error;
  const errors: string[] = [];
  console.error = (line: string) => { errors.push(line); };
  try {
    await poller.run('all');
  } finally {
    console.error = said;
    going = false;
    await others;
  }
  assert.equal(new Set(at).size, 5, `each session in a turn of its own: ${at}`);
  assert.deepEqual(errors, ['Pull request poll: no git']);
});
