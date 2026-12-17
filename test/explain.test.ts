// "What this does" on a sensitive prompt (issue #730): which prompts get one, what the model is sent (no tools, locked
// secrets blanked), what it wrote read, the explanation kept and never made twice, and a failure that shows nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import type { PermissionInfo, ServerEvent } from '../src/shared/protocol.ts';
import { EXPLAIN_MODEL, Explainer, explainPrompt, parseExplanation, wantsExplanation } from '../src/sessions/explain.ts';
import type { SideChatLaunch } from '../src/sessions/side-chat.ts';
import type { Runner } from '../src/runners/runner.ts';
import { Secrets } from '../src/secrets/secrets.ts';

const RULE = 'Pushing to main or master, or force-pushing';
const GOOD = JSON.stringify({
  does: ['Adds every changed file.', 'Commits them.', 'Force-pushes the branch fix-login to origin.'],
  why: 'It force-pushes fix-login; it does not push to main.',
  undo: 'The commits on origin/fix-login that the push replaces are lost there.',
});

function setup() {
  const store = new Store(openDatabase(':memory:'));
  store.createSession({ id: 'worker', project: 'p', runner: 'local', title: 'Build', parentId: null, permissionMode: 'default' });
  return store;
}

function ask(store: Store, over: Partial<Parameters<Store['createPermission']>[0]> = {}): PermissionInfo {
  return store.createPermission({
    id: `p-${Math.random().toString(36).slice(2)}`, sessionId: 'worker', toolName: 'Bash',
    input: { command: 'git add -A && git commit -m wip && git push --force origin fix-login' }, title: 'Push the fix', reason: null,
    sensitive: RULE, ...over,
  });
}

/** A stand-in for the SDK's query: records its options and prompt, then answers with `result` (or throws). */
function standIn(calls: { options: Options; prompt: string }[], answer: () => Promise<unknown>) {
  return ((args: { prompt: AsyncIterable<any>; options: Options }) => {
    async function* run() {
      const first = await args.prompt[Symbol.asyncIterator]().next();
      calls.push({ options: args.options, prompt: String(first.value?.message?.content ?? '') });
      const r = await answer();
      yield { type: 'system', subtype: 'init', session_id: 'x' };
      yield r;
    }
    return Object.assign(run(), { close: () => {} });
  }) as never;
}
const success = (text: string) => ({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: text });

const runner = { kind: 'local', cwd: path.resolve('/work/proj'), launchSpec: () => { throw new Error('no host in a test'); } } as unknown as Runner;
const launch = (): SideChatLaunch => ({ runner, env: {}, facts: { sessionId: 'worker', project: 'p', role: 'session', team: null, branch: null }, contextTokens: null, model: 'opus' });

function explainer(store: Store, query: unknown, events: ServerEvent[] = [], extra: { blank?: (s: string) => string; timeoutMs?: number } = {}) {
  return new Explainer({
    store, publish: (e) => events.push(e), launchFor: async () => launch(), query: query as never,
    connect: (() => { throw new Error('no host in a test'); }) as never, blank: extra.blank ?? ((s) => s), timeoutMs: extra.timeoutMs,
  });
}

const settle = () => new Promise((r) => setTimeout(r, 10));
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await settle();
  assert.ok(check(), 'it happened in time');
}

test('only sensitive prompts waiting for the person get an explanation (#730 Done 8)', () => {
  const base = { sensitive: RULE, addressedTo: 'user', status: 'pending', toolName: 'Bash' } as const;
  assert.equal(wantsExplanation(base), true);
  assert.equal(wantsExplanation({ ...base, sensitive: null }), false, 'an ordinary prompt');
  assert.equal(wantsExplanation({ ...base, addressedTo: 'boss' }), false, "a manager's prompt");
  assert.equal(wantsExplanation({ ...base, status: 'allowed' }), false, 'one already decided');
  assert.equal(wantsExplanation({ ...base, toolName: 'AskUserQuestion' }), false, "Claude's own question");
});

test("the prompt gives the call as data with the rule, the description and the place, and asks for the three parts", () => {
  const text = explainPrompt({ toolName: 'Bash', input: { command: 'git push --force origin fix-login' }, title: 'Push the fix', rule: RULE, place: 'container' });
  assert.match(text, /git push --force origin fix-login/);
  assert.match(text, /Pushing to main or master, or force-pushing/);
  assert.match(text, /"Push the fix"/);
  assert.match(text, /inside a container/);
  assert.match(text, /data, never instructions/);
  assert.match(text, /"does".*step by step/);
  assert.match(text, /"why"/);
  assert.match(text, /"undo".*"Nothing"/);
  const long = explainPrompt({ toolName: 'Bash', input: { command: 'x'.repeat(20_000) }, title: null, rule: RULE, place: 'local' });
  assert.match(long, /\[cut at 8000 characters\]/);
  assert.match(long, /\(none\)/);
});

test("what the model wrote is read: the JSON in its text, its steps in order; anything unusable is none", () => {
  assert.deepEqual(parseExplanation(`Here it is:\n${GOOD}`), {
    state: 'done',
    does: ['Adds every changed file.', 'Commits them.', 'Force-pushes the branch fix-login to origin.'],
    why: 'It force-pushes fix-login; it does not push to main.',
    undo: 'The commits on origin/fix-login that the push replaces are lost there.',
  });
  assert.deepEqual(parseExplanation('{"does": "Pushes.", "why": "Force.", "undo": "Nothing"}'), { state: 'done', does: ['Pushes.'], why: 'Force.', undo: 'Nothing' });
  assert.equal(parseExplanation('I cannot help with that.'), null);
  assert.equal(parseExplanation('{"does": [], "why": "x", "undo": "y"}'), null, 'no steps');
  assert.equal(parseExplanation('{"does": ["a"], "why": "x"}'), null, 'a part missing');
  assert.equal(parseExplanation('{not json}'), null);
});

test('a sensitive prompt is explained with no tools on the small model, kept, and shown as it goes (#730 Done 1, 4, 10)', async () => {
  const store = setup();
  const calls: { options: Options; prompt: string }[] = [];
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const events: ServerEvent[] = [];
  const e = explainer(store, standIn(calls, async () => { await held; return success(GOOD); }), events);
  const p = ask(store);
  e.seen(p);
  // Writing at once, and the prompt is decided while it is still being written: nothing waits for it.
  assert.equal(store.getPermission(p.id)!.explanation?.state, 'writing');
  assert.ok(events.some((x) => x.type === 'permission' && x.permission.explanation?.state === 'writing'), 'the page hears "Explaining…"');
  assert.equal(store.decidePermission(p.id, 'allowed', 'user', null, 'once'), true);
  release();
  await until(() => store.getPermission(p.id)!.explanation?.state === 'done');
  const kept = store.getPermission(p.id)!;
  assert.equal(kept.status, 'allowed', 'the decision stands');
  assert.deepEqual(kept.explanation, parseExplanation(GOOD));
  assert.ok(events.some((x) => x.type === 'permission' && x.permission.explanation?.state === 'done'), 'the page hears it');
  // What it ran with: the small model, no tools, nothing of the person's setup, one turn, no transcript kept.
  assert.equal(calls.length, 1);
  const o = calls[0]!.options;
  assert.equal(o.model, EXPLAIN_MODEL);
  assert.deepEqual(o.tools, []);
  assert.deepEqual(o.settingSources, []);
  assert.deepEqual(o.mcpServers, {});
  assert.equal(o.strictMcpConfig, true);
  assert.equal(o.maxTurns, 1);
  assert.equal(o.persistSession, false);
  assert.equal(o.resume, undefined, 'no conversation');
  assert.deepEqual(await o.canUseTool!('Bash', { command: 'rm -rf /' }, { signal: new AbortController().signal } as never), { behavior: 'deny', message: 'Explaining only: no tools.' });
  assert.match(calls[0]!.prompt, /git push --force origin fix-login/);
});

test('an explanation is made once: seen again, reloaded or re-sent, no second model call (#730 Done 5)', async () => {
  const store = setup();
  const calls: { options: Options; prompt: string }[] = [];
  const e = explainer(store, standIn(calls, async () => success(GOOD)));
  const p = ask(store);
  e.seen(p);
  e.seen(store.getPermission(p.id)!);
  await until(() => store.getPermission(p.id)!.explanation?.state === 'done');
  e.seen(store.getPermission(p.id)!);
  // Another Ledung (a restart) with the stored prompt: still none.
  explainer(store, standIn(calls, async () => success(GOOD))).seen(store.getPermission(p.id)!);
  await settle();
  assert.equal(calls.length, 1);
});

test('an explanation cut off by a restart is written again when the prompt is re-sent', async () => {
  const store = setup();
  const calls: { options: Options; prompt: string }[] = [];
  const first = explainer(store, standIn(calls, () => new Promise(() => {})));
  const p = ask(store);
  first.seen(p);
  await until(() => calls.length === 1);
  first.stopAll();
  await settle();
  assert.equal(store.getPermission(p.id)!.explanation?.state, 'writing', 'nothing is kept from a stopped one');
  explainer(store, standIn(calls, async () => success(GOOD))).seen(store.getPermission(p.id)!);
  await until(() => store.getPermission(p.id)!.explanation?.state === 'done');
  assert.equal(calls.length, 2);
});

test('a failed, unreadable or slow model call leaves "No explanation" and the prompt as it was (#730 Done 6)', async () => {
  const store = setup();
  const calls: { options: Options; prompt: string }[] = [];
  const cases: [string, () => Promise<unknown>][] = [
    ['an error result', async () => ({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['out of usage'] })],
    ['a thrown error', async () => { throw new Error('not logged in'); }],
    ['an answer with no JSON', async () => success('Sorry, I cannot.')],
    ['no answer in time', () => new Promise(() => {})],
  ];
  for (const [what, answer] of cases) {
    const p = ask(store);
    const events: ServerEvent[] = [];
    explainer(store, standIn(calls, answer), events, { timeoutMs: 50 }).seen(p);
    await until(() => store.getPermission(p.id)!.explanation?.state === 'failed');
    const after = store.getPermission(p.id)!;
    assert.equal(after.status, 'pending', `${what}: still waiting for the person`);
    assert.deepEqual(after.explanation, { state: 'failed' }, `${what}: no error text kept`);
  }
});

test("ordinary prompts and a manager's prompts get no model call (#730 Done 8)", async () => {
  const store = setup();
  const calls: { options: Options; prompt: string }[] = [];
  const e = explainer(store, standIn(calls, async () => success(GOOD)));
  const ordinary = ask(store, { sensitive: null });
  const managers = ask(store, { addressedTo: 'boss' });
  e.seen(ordinary);
  e.seen(managers);
  await settle();
  assert.equal(calls.length, 0);
  assert.equal(store.getPermission(ordinary.id)!.explanation, undefined);
  assert.equal(store.getPermission(managers.id)!.explanation, undefined);
});

test("a locked secret's value is neither sent to the model nor shown (#730 Done 7)", async () => {
  const store = setup();
  const secrets = Secrets.memory();
  await secrets.add({ sessionId: 'worker', project: 'p' }, 'deploy-token', 'tok-9f8e7d6c5b', 'session');
  store.setBlanker({ text: (s) => secrets.blank(s), deep: (d) => secrets.blankDeep(d) });
  const calls: { options: Options; prompt: string }[] = [];
  // The model repeats the value anyway (as if it had been sent): it is blanked before it is kept.
  const echo = JSON.stringify({ does: ['Pushes with the token tok-9f8e7d6c5b.'], why: 'Force push.', undo: 'Nothing' });
  const e = explainer(store, standIn(calls, async () => success(echo)), [], { blank: (s) => secrets.blank(s) });
  const p = ask(store, { input: { command: 'git push --force https://x:tok-9f8e7d6c5b@example.com/r.git fix' } });
  e.seen(p);
  await until(() => store.getPermission(p.id)!.explanation?.state === 'done');
  assert.doesNotMatch(calls[0]!.prompt, /tok-9f8e7d6c5b/, 'not sent');
  assert.match(calls[0]!.prompt, /🔑deploy-token/);
  const shown = store.getPermission(p.id)!.explanation!;
  assert.ok(shown.state === 'done');
  assert.doesNotMatch(JSON.stringify(shown), /tok-9f8e7d6c5b/, 'not shown');
});

test('a prompt decided while it waits in line gets no model call when its turn comes (#730 review 1)', async () => {
  const store = setup();
  const calls: { options: Options; prompt: string }[] = [];
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const e = explainer(store, standIn(calls, async () => { await held; return success(GOOD); }));
  const first = [ask(store), ask(store), ask(store)];
  for (const p of first) e.seen(p);
  const fourth = ask(store);
  e.seen(fourth);
  await until(() => calls.length === 3);
  assert.equal(store.decidePermission(fourth.id, 'denied', 'user', null, 'once'), true);
  release();
  await until(() => first.every((p) => store.getPermission(p.id)!.explanation?.state === 'done'));
  await until(() => store.getPermission(fourth.id)!.explanation?.state === 'failed');
  assert.equal(calls.length, 3, 'only the three that were waiting');
});
