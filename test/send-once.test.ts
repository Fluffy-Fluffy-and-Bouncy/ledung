// A send the page repeats because no answer came (issue #922): the server's and the page's halves by themselves.
import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { SendOnce } from '../src/sessions/send-once.ts';
import { HANG_MS } from './limits.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { ALREADY_ARRIVED, api, connectionClosed, connectionHello, OPEN_PAGE_ONLY, NOT_ANSWERED } from '../web/src/api.ts';

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const realFetch = globalThis.fetch;
afterEach(() => {
  mock.timers.reset();
  globalThis.fetch = realFetch;
  connectionClosed();
});

test('a repeat while the first is still on its way waits for it, and one after it sends nothing', { timeout: HANG_MS }, async () => {
  const once = new SendOnce(new Store(openDatabase(':memory:')));
  let sent = 0;
  let finish = () => {};
  const send = () => { sent++; return new Promise<void>((r) => { finish = r; }); };
  const first = once.once('s', A, send);
  const repeat = once.once('s', A, send);
  finish();
  await Promise.all([first, repeat]);
  await once.once('s', A, send);
  assert.equal(sent, 1);
  // Another id, and the same id to another session, are other messages.
  const others = [once.once('s', B, async () => { sent++; }), once.once('t', A, async () => { sent++; })];
  await Promise.all(others);
  assert.equal(sent, 3);
});

test('a repeat after Ledung restarted sends nothing either', async () => {
  const db = openDatabase(':memory:');
  let sent = 0;
  assert.equal(await new SendOnce(new Store(db)).once('s', A, async () => { sent++; }), false);
  assert.equal(await new SendOnce(new Store(db)).once('s', A, async () => { sent++; }), true);
  assert.equal(sent, 1);
});

test('a refused send is not remembered: it can go again', async () => {
  const once = new SendOnce(new Store(openDatabase(':memory:')));
  await assert.rejects(once.once('s', A, async () => { throw new Error('refused'); }), /refused/);
  let sent = 0;
  await once.once('s', A, async () => { sent++; });
  assert.equal(sent, 1);
});

/** Lets timers and what waits on them run for `ms`, without waiting. */
async function pass(ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 250) {
    mock.timers.tick(250);
    for (let i = 0; i < 10; i++) await Promise.resolve();
  }
}

type Sent = { text: string; sendId: string };
function page(answer: () => Promise<Response>): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = (async (_url: string, init: { body: string }) => { sent.push(JSON.parse(init.body)); return answer(); }) as unknown as typeof fetch;
  return sent;
}
const ok = async () => new Response('{}');
const fails = async () => { throw new TypeError('Failed to fetch'); };

test('no answer for half a minute: the page says the computer is slow, and the same text sent again keeps its id', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  connectionHello('key');
  const lost = page(fails);
  const failed = assert.rejects(api.send('m1', 'hello'), { message: NOT_ANSWERED });
  await pass(31_000);
  await failed;
  assert.ok(lost.length > 1);
  assert.equal(new Set(lost.map((s) => s.sendId)).size, 1);

  const sent = page(ok);
  await api.send('m1', 'hello');
  await api.send('m1', 'hello');
  assert.equal(sent[0]!.sendId, lost[0]!.sendId);
  assert.notEqual(sent[1]!.sendId, sent[0]!.sendId, 'once it arrived, the same words are a new message');
});

/** A message to `session` that got no answer; its id. */
async function lose(session: string, text: string): Promise<string> {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  connectionHello('key');
  const lost = page(fails);
  const failed = assert.rejects(api.send(session, text), { message: NOT_ANSWERED });
  await pass(31_000);
  await failed;
  return lost[0]!.sendId;
}

test('sent again after it had arrived: the page says so, and the next Send is a new message', async () => {
  const id = await lose('m5', 'continue');
  const sent = page(async () => new Response(JSON.stringify({ already: true })));
  await assert.rejects(api.send('m5', 'continue'), { message: ALREADY_ARRIVED });
  const next = page(ok);
  await api.send('m5', 'continue');
  assert.equal(sent[0]!.sendId, id);
  assert.notEqual(next[0]!.sendId, id);
});

test('another message in between does not lose the id of the one that got no answer', async () => {
  const id = await lose('m6', 'hello');
  const sent = page(ok);
  await api.send('m6', '/compact');
  await api.send('m6', 'hello');
  assert.deepEqual([sent[0]!.sendId === id, sent[1]!.sendId === id], [false, true]);
});

test('the id of a message that got no answer is in the tab\'s storage, so a reload keeps it', async () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const kept = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } });
  try {
    const id = await lose('m7', 'hello');
    const stored = [...kept.values()].join();
    assert.ok(stored.includes(id), 'the id is there');
    assert.ok(!stored.includes('hello'), 'the text is not: a secret in it may be locked later (#468)');
    // A reloaded page is the module read afresh, with the same tab's storage.
    const reloaded = await import(new URL('../web/src/api.ts?reloaded', import.meta.url).href) as { api: typeof api; connectionHello: typeof connectionHello };
    reloaded.connectionHello('key');
    const sent = page(ok);
    await reloaded.api.send('m7', 'hello');
    assert.equal(sent[0]!.sendId, id);
  } finally {
    if (real) Object.defineProperty(globalThis, 'sessionStorage', real);
    else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  }
});

const refused = (error: string, status = 403) => async () => new Response(JSON.stringify({ error }), { status });
const LOCKED = 'This device is locked: unlock it with its passkey to make changes from here.';

test('no answer, then a refusal: the message may have arrived, so the next Send keeps its id', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  connectionHello('key');
  let tries = 0;
  const first = page(() => (++tries === 1 ? fails() : refused(LOCKED)()));
  const failed = assert.rejects(api.send('m8', 'hello'), { message: LOCKED });
  await pass(2000);
  await failed;
  assert.equal(first.length, 2);
  const sent = page(ok);
  await api.send('m8', 'hello');
  assert.equal(sent[0]!.sendId, first[0]!.sendId);
});

test('a message remembered as unanswered keeps its id through a refused Send', async () => {
  const id = await lose('m9', 'hello');
  page(refused(LOCKED));
  await assert.rejects(api.send('m9', 'hello'), { message: LOCKED });
  const sent = page(ok);
  await api.send('m9', 'hello');
  await api.send('m9', 'hello');
  assert.deepEqual([sent[0]!.sendId === id, sent[1]!.sendId === id], [true, false], 'until it arrived');
});

test("a gateway's page for a Ledung it can't reach is no answer: it goes again with the same id", async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  connectionHello('key');
  let tries = 0;
  const sent = page(async () => (++tries === 1 ? new Response('<!doctype html><title>Offline</title>', { status: 503, headers: { 'Content-Type': 'text/html' } }) : new Response('{}')));
  const sending = api.send('m10', 'hello');
  await pass(2000);
  await sending;
  assert.equal(sent.length, 2);
  assert.equal(sent[1]!.sendId, sent[0]!.sendId);
});

test("a 503 with Ledung's own words is shown at once and not sent again", async () => {
  connectionHello('key');
  const sent = page(refused('Docker does not answer.', 503));
  await assert.rejects(api.send('m11', 'hello'), { message: 'Docker does not answer.' });
  assert.equal(sent.length, 1);
});

test('after no answer, a changed text is a new message', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  connectionHello('key');
  const lost = page(fails);
  const failed = assert.rejects(api.send('m2', 'hello'), { message: NOT_ANSWERED });
  await pass(31_000);
  await failed;
  const sent = page(ok);
  await api.send('m2', 'hello there');
  assert.notEqual(sent[0]!.sendId, lost[0]!.sendId);
});

test('no live connection in all that time: the page says the computer is slow, not that it is the wrong page', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  page(async () => new Response(JSON.stringify({ error: `${OPEN_PAGE_ONLY}: it can allow a sensitive call.` }), { status: 403 }));
  const failed = assert.rejects(api.send('m3', 'hello'), { message: NOT_ANSWERED });
  await pass(62_000);
  await failed;
});

test('a refusal is shown at once and never sent again', async () => {
  connectionHello('key');
  const sent = page(async () => new Response(JSON.stringify({ error: 'The message is empty.' }), { status: 400 }));
  await assert.rejects(api.send('m4', ' '), /The message is empty/);
  assert.equal(sent.length, 1);
});
