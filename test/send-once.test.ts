// A send the page repeats because no answer came (issue #922): the server's and the page's halves by themselves.
import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { SendOnce } from '../src/sessions/send-once.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { api, connectionClosed, connectionHello, OPEN_PAGE_ONLY, SLOW_COMPUTER } from '../web/src/api.ts';

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const realFetch = globalThis.fetch;
afterEach(() => {
  mock.timers.reset();
  globalThis.fetch = realFetch;
  connectionClosed();
});

test('a repeat while the first is still on its way waits for it, and one after it sends nothing', async () => {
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
  await new SendOnce(new Store(db)).once('s', A, async () => { sent++; });
  await new SendOnce(new Store(db)).once('s', A, async () => { sent++; });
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
  const failed = assert.rejects(api.send('m1', 'hello'), { message: SLOW_COMPUTER });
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

test('after no answer, a changed text is a new message', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  connectionHello('key');
  const lost = page(fails);
  const failed = assert.rejects(api.send('m2', 'hello'), { message: SLOW_COMPUTER });
  await pass(31_000);
  await failed;
  const sent = page(ok);
  await api.send('m2', 'hello there');
  assert.notEqual(sent[0]!.sendId, lost[0]!.sendId);
});

test('no live connection in all that time: the page says the computer is slow, not that it is the wrong page', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  page(async () => new Response(JSON.stringify({ error: `${OPEN_PAGE_ONLY}: it can allow a sensitive call.` }), { status: 403 }));
  const failed = assert.rejects(api.send('m3', 'hello'), { message: SLOW_COMPUTER });
  await pass(62_000);
  await failed;
});

test('a refusal is shown at once and never sent again', async () => {
  connectionHello('key');
  const sent = page(async () => new Response(JSON.stringify({ error: 'The message is empty.' }), { status: 400 }));
  await assert.rejects(api.send('m4', ' '), /The message is empty/);
  assert.equal(sent.length, 1);
});
