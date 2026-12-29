// "What this does" on questions about a call (issue #891): which questions get one, what the model is sent, the text
// kept with the question and made once, taken up after a restart, and where the page draws it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { BOARD_PROPOSAL_TOOL } from '../src/projects/board-proposal.ts';
import type { Runner } from '../src/runners/runner.ts';
import { Secrets } from '../src/secrets/secrets.ts';
import { Explainer, explainPrompt, parseExplanation } from '../src/sessions/explain.ts';
import { requestText } from '../src/sessions/management.ts';
import { refusalQuestion, SANDBOX_NETWORK } from '../src/sessions/refusals.ts';
import type { SideChatLaunch } from '../src/sessions/side-chat.ts';
import { REQUEST_ANSWERS, splitAtCall } from '../src/shared/explained-call.ts';
import type { QuestionInfo, ServerEvent } from '../src/shared/protocol.ts';
import { deskQuestion, lightQuestion, type RefusalDetails } from '../src/shared/questions.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';

const RULE = 'terraform apply or destroy';
const COMMAND = 'terraform apply -input=false -no-color tfplan';
const GOOD = JSON.stringify({ does: ["Applies the changes saved in tfplan; the command doesn't show what they are."], why: 'It applies.', undo: "Can't be told from the command." });

function setup() {
  const store = new Store(openDatabase(':memory:'));
  store.createSession({ id: 'boss', project: 'p', runner: 'local', title: 'Lead', parentId: null, permissionMode: 'default', role: 'manager' });
  store.createSession({ id: 'worker', project: 'p', runner: 'local', title: 'Build', parentId: 'boss', permissionMode: 'default' });
  return store;
}

const refusal = (over: Partial<RefusalDetails> = {}): RefusalDetails => ({
  toolName: 'Bash', input: { command: COMMAND, description: 'Apply the plan' }, reason: RULE, toolUseId: 't1', held: 'prompt', sensitiveRule: RULE, always: 'sensitive', ...over,
});
function askRefusal(store: Store, over: Partial<RefusalDetails> = {}): QuestionInfo {
  const made = refusalQuestion(refusal(over), { title: 'Lead', project: 'p' }, 'Process');
  return store.createQuestion({ sessionId: 'boss', question: made.question, options: made.options, addressedTo: 'user', details: made.details });
}
function askRequest(store: Store, sensitive: string | null = RULE, reason: string | null = null): QuestionInfo {
  const p = store.createPermission({ id: `req-${Math.random()}`, sessionId: 'worker', toolName: 'Bash', input: { command: 'bash deploy.sh' }, title: 'Deploy', reason, sensitive, addressedTo: 'boss' });
  return store.createQuestion({
    sessionId: 'boss', options: ['Allow once', 'Deny'], addressedTo: 'user', aboutRequest: p.id, details: { tier: 'Process' },
    question: `**Session "Build" asks**\n\n${requestText(p)}\n\n${REQUEST_ANSWERS} Any other answer denies it.`,
  });
}

type Call = { options: Options; prompt: string };
/** A stand-in for the SDK's query, as in explain.test.ts. */
function standIn(calls: Call[], answer: () => Promise<string>) {
  return ((args: { prompt: AsyncIterable<any>; options: Options }) => {
    async function* run() {
      const first = await args.prompt[Symbol.asyncIterator]().next();
      calls.push({ options: args.options, prompt: String(first.value?.message?.content ?? '') });
      yield { type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: await answer() };
    }
    return Object.assign(run(), { close: () => {} });
  }) as never;
}
function explainer(store: Store, query: unknown, events: ServerEvent[] = [], sessions: string[] = [], blank = (s: string) => s) {
  const runner = { kind: 'local', cwd: path.resolve('/work/proj'), launchSpec: () => { throw new Error('no host in a test'); } } as unknown as Runner;
  return new Explainer({
    store, publish: (e) => events.push(e), query: query as never, blank,
    connect: (() => { throw new Error('no host in a test'); }) as never,
    launchFor: async (sessionId): Promise<SideChatLaunch> => {
      sessions.push(sessionId);
      return { runner, env: {}, facts: { sessionId, project: 'p', role: 'session', team: null, branch: null }, contextTokens: null, model: 'opus' };
    },
  });
}
const settle = () => new Promise((r) => setTimeout(r, 10));
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await settle();
  assert.ok(check(), 'it happened in time');
}

test('each of the four kinds is explained, with what stopped it (#891 Done 1)', async () => {
  const cases: [string, (s: Store) => QuestionInfo, RegExp[], string][] = [
    ['asked instead of a prompt', (s) => askRefusal(s), [/safety rule it matched: "terraform apply or destroy"/, /"Apply the plan"/], 'boss'],
    ['held by away mode', (s) => askRefusal(s, { held: 'away', reason: 'not allowed while away' }), [/away mode held it, giving this reason: "not allowed while away"/, /terraform apply or destroy/], 'boss'],
    ['refused by the classifier', (s) => askRefusal(s, { held: undefined, sensitiveRule: undefined, always: 'plain', reason: 'Applies infrastructure unseen' }), [/classifier\) refused it, giving this reason: "Applies infrastructure unseen"/, /"why": what the reason it was stopped for means/], 'boss'],
    ["a manager's question about a session's request", (s) => askRequest(s), [/bash deploy\.sh/, /terraform apply or destroy/], 'worker'],
    ['the same for a request on no sensitive rule', (s) => askRequest(s, null, 'Outside the folder'), [/Why it needs the person: "Outside the folder"/], 'worker'],
  ];
  for (const [what, ask, sent, of] of cases) {
    const store = setup();
    const calls: Call[] = [];
    const events: ServerEvent[] = [];
    const sessions: string[] = [];
    const q = ask(store);
    explainer(store, standIn(calls, async () => GOOD), events, sessions).seenQuestion(q);
    assert.equal(store.getQuestion(q.id)!.explanation?.state, 'writing', what);
    await until(() => store.getQuestion(q.id)!.explanation?.state === 'done');
    assert.deepEqual(store.getQuestion(q.id)!.explanation, parseExplanation(GOOD), what);
    assert.deepEqual(events.map((e) => e.type === 'question' && e.question.explanation?.state), ['writing', 'done'], what);
    for (const re of sent) assert.match(calls[0]!.prompt, re, what);
    if (what === 'refused by the classifier') assert.doesNotMatch(calls[0]!.prompt, /safety rule it matched/);
    assert.deepEqual(calls[0]!.options.tools, [], what);
    assert.deepEqual(sessions, [of], `${what}: on the account and place of the session whose call it is`);
  }
});

test('ordinary questions, board proposals and sandbox network requests make no model call (#891 Done 7)', async () => {
  const store = setup();
  const calls: Call[] = [];
  const e = explainer(store, standIn(calls, async () => GOOD));
  const asked = [
    store.createQuestion({ sessionId: 'worker', question: 'Which colour?', options: ['Red', 'Blue'], addressedTo: 'user', details: { tier: 'Process' } }),
    store.createQuestion({ sessionId: 'worker', question: 'Run it?', options: null, addressedTo: 'user', details: { orderCommand: { command: 'git push', match: 'exact', confirm: 'Confirm order' } } }),
    askRefusal(store, { toolName: BOARD_PROPOSAL_TOOL, input: { project: 'p', repo: 'a/b' } }),
    askRefusal(store, { toolName: SANDBOX_NETWORK, input: { host: 'example.com' } }),
  ];
  for (const q of asked) e.seenQuestion(q);
  const closed = askRefusal(store);
  store.withdrawQuestion(closed.id, 'moved on');
  e.seenQuestion(store.getQuestion(closed.id)!);
  await settle();
  assert.equal(calls.length, 0);
  for (const q of [...asked, closed]) assert.equal(store.getQuestion(q.id)!.explanation, undefined);
});

test('it is answered while still being explained, made once, and kept beside rewritten details (#891 Done 2, 3)', async () => {
  const store = setup();
  const calls: Call[] = [];
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const e = explainer(store, standIn(calls, async () => { await held; return GOOD; }));
  const q = askRefusal(store);
  e.seenQuestion(q);
  e.seenQuestion(store.getQuestion(q.id)!);
  await until(() => calls.length === 1);
  store.setQuestionDetails(q.id, { ...q.details, refusal: { ...q.details!.refusal!, movedOn: 1 } });
  assert.ok(store.answerQuestion(q.id, 'Allow once', 'user'));
  release();
  await until(() => store.getQuestion(q.id)!.explanation?.state === 'done');
  assert.equal(store.getQuestion(q.id)!.answer, 'Allow once');
  assert.equal(store.getQuestion(q.id)!.details!.refusal!.movedOn, 1);
  e.seenQuestion({ ...store.getQuestion(q.id)!, status: 'open' });
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(lightQuestion(store.getQuestion(q.id)!).explanation, undefined, 'the history list does not carry it');
});

test('a question answered or withdrawn while it waits in line makes no model call; prompts and questions share the line', async () => {
  const store = setup();
  const calls: Call[] = [];
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const e = explainer(store, standIn(calls, async () => { await held; return GOOD; }));
  const prompt = store.createPermission({ id: 'prompt-1', sessionId: 'worker', toolName: 'Bash', input: { command: COMMAND }, title: null, reason: null, sensitive: RULE });
  e.seen(prompt);
  const [one, two, answered, withdrawn] = ['a', 'b', 'c', 'd'].map((x) => askRefusal(store, { input: { command: `terraform apply ${x}` } })) as [QuestionInfo, QuestionInfo, QuestionInfo, QuestionInfo];
  for (const q of [one, two, answered, withdrawn]) e.seenQuestion(q);
  await until(() => calls.length === 3);
  assert.ok(store.answerQuestion(answered.id, 'Deny', 'user'));
  assert.ok(store.withdrawQuestion(withdrawn.id, 'moved on'));
  release();
  await until(() => [answered, withdrawn].every((q) => store.getQuestion(q.id)!.explanation?.state === 'failed'));
  await until(() => [one, two].every((q) => store.getQuestion(q.id)!.explanation?.state === 'done'));
  assert.equal(calls.length, 3);
});

test('a failed call leaves "No explanation" and an open question (#891 Done 5)', async () => {
  const store = setup();
  const q = askRefusal(store);
  explainer(store, standIn([], async () => { throw new Error('not logged in'); })).seenQuestion(q);
  await until(() => store.getQuestion(q.id)!.explanation?.state === 'failed');
  assert.deepEqual(store.getQuestion(q.id)!.explanation, { state: 'failed' });
  assert.equal(store.getQuestion(q.id)!.status, 'open');
});

test('an explanation a restart cut off is written at the next start; a closed question gets none', async () => {
  const store = setup();
  const calls: Call[] = [];
  const first = explainer(store, standIn(calls, () => new Promise(() => {})));
  const open = askRefusal(store);
  const closed = askRefusal(store, { input: { command: 'terraform destroy' } });
  first.seenQuestion(open);
  first.seenQuestion(closed);
  await until(() => calls.length === 2);
  first.stopAll();
  store.withdrawQuestion(closed.id, 'moved on');
  await settle();
  assert.equal(store.getQuestion(open.id)!.explanation?.state, 'writing');
  explainer(store, standIn(calls, async () => GOOD)).resumeQuestions();
  await until(() => store.getQuestion(open.id)!.explanation?.state === 'done');
  assert.equal(store.getQuestion(closed.id)!.explanation?.state, 'failed');
  assert.equal(calls.length, 3);
});

test("a locked secret's value is neither sent nor shown (#891 Done 6)", async () => {
  const store = setup();
  const secrets = Secrets.memory();
  await secrets.add({ sessionId: 'boss', project: 'p' }, 'deploy-token', 'tok-9f8e7d6c5b', 'session');
  store.setBlanker({ text: (s) => secrets.blank(s), deep: (d) => secrets.blankDeep(d) });
  const calls: Call[] = [];
  const echo = JSON.stringify({ does: ['Uses tok-9f8e7d6c5b.'], why: 'It applies.', undo: 'Nothing' });
  const q = askRefusal(store, { input: { command: 'TOKEN=tok-9f8e7d6c5b terraform apply tfplan' }, reason: 'It carries tok-9f8e7d6c5b' });
  explainer(store, standIn(calls, async () => echo), [], [], (s) => secrets.blank(s)).seenQuestion(q);
  await until(() => store.getQuestion(q.id)!.explanation?.state === 'done');
  assert.doesNotMatch(calls[0]!.prompt, /tok-9f8e7d6c5b/);
  const kept = store.getQuestion(q.id)!;
  assert.doesNotMatch(JSON.stringify(kept), /tok-9f8e7d6c5b/);
  assert.match(splitAtCall(kept, kept.question)[1], /^\*\*Why it comes to you/, 'the call is still found with its value blanked');
});

test('the model is told to say what the command does not show, for prompts too (#891 Done 4)', () => {
  const text = explainPrompt({ toolName: 'Bash', input: { command: 'terraform apply tfplan' }, title: null, rule: RULE, place: 'local' });
  assert.match(text, /You see only the action, not the files, scripts, saved plans/);
  assert.match(text, /never guess its contents/);
  assert.match(text, /Applies the changes saved in the file tfplan; the command doesn't show what they are/);
});

test('the text splits right after the call, whatever the call or a note holds', () => {
  const store = setup();
  for (const over of [{}, { held: 'away' as const }, { held: undefined }, { byHand: 'retried' as const, held: undefined }, { toolName: 'mcp__weather__get', input: {} }, { toolName: 'Edit', input: { file_path: '/a', old_string: '```', new_string: 'x' } }]) {
    const q = askRefusal(store, over);
    for (const text of [q.question, deskQuestion(q).issue]) {
      const [call, rest] = splitAtCall(q, text);
      assert.match(rest, /^\*\*(Why it comes to you|Away mode's reason|The classifier's reason):\*\*/, JSON.stringify(over));
      assert.ok(call.length > 20);
    }
  }
  const about = { details: null, aboutRequest: 'r' };
  const wrap = (body: string, note = '') => `**Session "B" asks**\n\n${body}\n\n${REQUEST_ANSWERS} Any other answer denies it.${note}`;
  for (const command of ['bash deploy.sh', '', `echo '\n\n${REQUEST_ANSWERS} x'`, 'cat <<X\n```\nhi\n```\nX']) {
    const body = requestText({ toolName: 'Bash', input: { command }, sensitive: RULE });
    const [call, rest] = splitAtCall(about, wrap(body, '\n\n```\nnote\n```\n'));
    assert.ok(call.endsWith(body), command);
    assert.ok(rest.startsWith(REQUEST_ANSWERS), command);
  }
  const bare = splitAtCall(about, wrap('Tool Ledung · release, without input.', '\n\nNote:\n\n```\nx\n```\n'));
  assert.ok(bare[0].endsWith('without input.'));
  assert.deepEqual(splitAtCall(about, 'no call here'), ['no call here', '']);
});

test('an ordinary question is drawn as before; a call question has the explanation between the call and the rest', async () => {
  // Bundled as the page is: Node runs no .tsx.
  const { build, stop } = await import('esbuild');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { pathToFileURL } = await import('node:url');
  const root = path.join(import.meta.dirname, '..');
  const dir = mkdtempSync(path.join(tmpdir(), 'ledung-explained-'));
  // As in typing-renders.test.ts: a MessageChannel that lets Node exit.
  const channel = globalThis.MessageChannel;
  (globalThis as any).MessageChannel = class {
    port1: { onmessage: ((e: unknown) => void) | null } = { onmessage: null };
    port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.({})) };
  };
  try {
    const out = path.join(dir, 'page.mjs');
    await build({
      stdin: { contents: "export { ExplainedText } from './web/src/components/Explanation.tsx'; export { createElement } from 'react'; export { renderToStaticMarkup } from 'react-dom/server.browser';", resolveDir: root, loader: 'ts' },
      bundle: true, format: 'esm', platform: 'browser', outfile: out, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent',
    });
    const page = await import(pathToFileURL(out).href);
    const draw = (q: QuestionInfo) => page.renderToStaticMarkup(page.createElement(page.ExplainedText, { question: q, text: q.question, render: (t: string) => page.createElement('i', null, t) })) as string;
    const store = setup();
    const q = askRefusal(store);
    const plain = renderToStaticMarkup(createElement('i', null, q.question));
    assert.equal(draw(q), plain, 'none asked for');
    assert.match(draw({ ...q, explanation: { state: 'writing' } }), /tfplan\n```<\/i><p class="explain muted" aria-live="polite">Explaining…<\/p><i>\*\*Why it comes/);
    assert.match(draw({ ...q, explanation: { state: 'failed' } }), /<p class="explain muted">No explanation<\/p>/);
    const done = parseExplanation(GOOD)!;
    assert.match(draw({ ...q, explanation: done }), /What this does.*Why it&#x27;s flagged.*What can&#x27;t be undone/);
    assert.equal(draw({ ...q, status: 'answered', explanation: { state: 'writing' } }), plain, 'closed: nothing is being decided');
    assert.match(draw({ ...q, status: 'answered', explanation: done }), /What this does/);
  } finally {
    globalThis.MessageChannel = channel;
    await stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
