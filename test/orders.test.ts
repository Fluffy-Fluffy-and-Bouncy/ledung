// Orders on record (issue #105): a manager attaches the person's order to start_session or send_message; Ledung checks
// the words against its own record, shows the order, and its PreToolUse hook lets exactly the ordered command run in the
// manager and the session it went to. Away mode's "ordered" kind and the end of an away period are covered too. The
// session's hooks are called as Claude Code calls them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { buildDelivery, Management } from '../src/sessions/management.ts';
import { Session } from '../src/sessions/session.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { parseConfig } from '../src/config.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { LocalRunner } from '../src/runners/local-runner.ts';
import { Away, formatLog } from '../src/sessions/away.ts';
import { commandProblem, covers, mcpProblem, orderedCall, Orders } from '../src/sessions/orders.ts';
import { askedQuestion } from '../src/sessions/tools.ts';
import { deskQuestion } from '../src/shared/questions.ts';
import { CANCEL, CONFIRM, confirmAnswer, confirmedPlaces, DROP, KEEP, statusText } from '../src/shared/orders.ts';
import { waitingLists } from '../web/src/waitingLists.ts';
import type { AwayKind, ServerEvent } from '../src/shared/protocol.ts';

const DEPLOY = 'scripts/deploy.sh --stats';
const PUSH_MAIN = 'git push --force origin main';
const HOUR = 3600_000;

function setup() {
  const store = new Store(openDatabase(':memory:'));
  const published: ServerEvent[] = [];
  const told: { id: string; text: string }[] = [];
  const publish = (e: ServerEvent) => published.push(e);
  // The order record and away mode, wired as the session manager wires them.
  let orders: Orders;
  const away = new Away(store, publish, { userName: 'Simon', notify: () => {}, onEnded: (since, end) => void orders.settleAway(since, end) });
  orders = new Orders({ store, userName: 'Simon', publish, tierOf: () => 'Blocks a finished PR', tell: (id, text) => told.push({ id, text }) });
  const tasks: string[] = [];
  let next = 0;
  /** Set: the next start ends at once, as one with no Claude Code does. */
  const starts = { end: false };
  const management = new Management({
    store, userName: 'Simon', publish, wake: () => {}, resume: async () => {},
    startSession: async (project, task, opts) => {
      // What the session gets, composed as SessionManager.start composes it; the task itself is kept for the title.
      tasks.push(`${opts.before ? `${opts.before}\n\n` : ''}Your task, from your manager "Manager":\n\n${task}`);
      const info = store.createSession({ id: `w${++next}`, project, runner: 'local', title: `Worker ${next}`, parentId: opts.parentId, permissionMode: 'auto' });
      return starts.end ? { ...info, status: 'ended' as const, endReason: 'There is no Claude Code to start.' } : info;
    },
    stopSession: async () => {}, archiveSession: () => {}, projectNames: () => ['p'], decidePermission: () => true,
    machine: () => ({ at: 0, cpus: 8, cores: 1, memTotal: 16e9, memUsed: 8e9, docker: null, sessions: {}, working: 1, line: [] }),
    setPriority: () => {}, setPaused: () => {},
    projects: () => [], addProject: () => { throw new Error('not used'); }, createProject: async () => { throw new Error('not used'); },
    ensureManager: async () => { throw new Error('not used'); },
    handoffProblem: () => null, shotPath: (_id, file) => file,
    orders, away: () => away.current(),
  });
  store.createSession({ id: 'mgr', project: 'p', runner: 'local', title: 'Manager', parentId: null, permissionMode: 'auto', role: 'manager' });
  store.createSession({ id: 'mgr2', project: 'p', runner: 'local', title: 'Other manager', parentId: null, permissionMode: 'auto', role: 'manager' });
  /** A question of `asker` the person answered, here (on this computer) or through the public name (`here: false`). */
  const answered = (answer: string, opts: { asker?: string; here?: boolean; forwarded?: number | null; at?: number } = {}) => {
    const q = store.createQuestion({ sessionId: opts.asker ?? 'mgr', question: 'Publish the stats?', options: ['Yes, publish', 'Not yet'], addressedTo: 'user' });
    store.answerQuestion(q.id, answer, 'user', opts.forwarded ?? null, opts.here ?? true);
    if (opts.at !== undefined) store.database.prepare('UPDATE questions SET answered_at = ? WHERE id = ?').run(opts.at, q.id);
    return q.id;
  };
  /**
   * A question of the manager's that showed the person this exact command (order_command), as ask_user makes it, answered
   * with Ledung's own Confirm order option: the source of an order in force at once (Martin 2026-11-03, Ledung question
   * #1290 "a"; review round 2 of PR #107, finding 1).
   */
  const agreed = (command: string, answer: string = CONFIRM, match: 'exact' | 'pattern' = 'exact') => {
    const a = askedQuestion({ question: `Run ${command}?`, options: ['Yes, publish', 'Not yet'], order_command: { command, match } });
    const q = store.createQuestion({ sessionId: 'mgr', question: a.question, options: a.options, addressedTo: 'user', details: a.details });
    store.answerQuestion(q.id, answer, 'user', null, true);
    return q.id;
  };
  /** Ledung's question to confirm a proposed order. */
  const confirmQ = (orderId: number) => store.listQuestions(200).find((q) => q.details?.order?.orderId === orderId && q.details.order.confirm)!;
  /** The person's answer to it, on the page. */
  const confirm = (orderId: number, answer: string = CONFIRM) => {
    const q = confirmQ(orderId);
    store.answerQuestion(q.id, answer, 'user', null, true);
    orders.answered(store.getQuestion(q.id)!);
  };
  /** What GitHub says of a PR, for away mode's floors. */
  const github = { json: JSON.stringify({ state: 'OPEN', mergeable: 'MERGEABLE', statusCheckRollup: [] }) };
  /** Words the person typed into the manager: on this computer's page (here) unless told otherwise, and with no `from`. */
  const typed = (text: string, at = Date.now(), data: Record<string, unknown> = { here: true, page: true }) => store.addMessage('mgr', 'user', { text, ...data }, at);
  /** `runner`: more of what the session's runner answers, such as the project's git remote. */
  const hooksOf = async (id: string, runner: Record<string, unknown> = {}) => {
    const session = new Session({
      info: store.getSession(id)!, store, userName: 'Simon', management, away, orders,
      publish, runner: { cwd: '.', currentBranch: async () => null, pullRequestView: async () => ({ json: github.json }), ...runner } as never,
      gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    });
    (session as unknown as { q: unknown }).q = {};
    const o = await session.claudeOptions({ onLine: () => {}, onStderr: () => {} });
    const pre = o.hooks!.PreToolUse![0]!.hooks[0]!;
    const post = o.hooks!.PostToolUse![0]!.hooks[0]!;
    const failure = o.hooks!.PostToolUseFailure![0]!.hooks[0]!;
    const signal = { signal: new AbortController().signal };
    return {
      /** Ledung's PreToolUse answer for a Bash call: 'allow', or null when it doesn't allow it itself. */
      /** hookExtra: more of the hook's own input, such as a subagent's agent_id. */
      decide: async (command: string, toolUseId: string, extra: Record<string, unknown> = {}, hookExtra: Record<string, unknown> = {}) => {
        const out = await pre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command, description: 'Run it', ...extra }, ...hookExtra } as never, toolUseId, signal) as { hookSpecificOutput?: { permissionDecision?: string } };
        return out.hookSpecificOutput?.permissionDecision === 'allow' ? 'allow' : null;
      },
      /** Ledung's PreToolUse answer for any tool's call, such as an MCP tool's (issue #736): 'allow', or null. */
      decideTool: async (toolName: string, toolInput: Record<string, unknown>, toolUseId: string) => {
        const out = await pre({ hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: toolInput } as never, toolUseId, signal) as { hookSpecificOutput?: { permissionDecision?: string } };
        return out.hookSpecificOutput?.permissionDecision === 'allow' ? 'allow' : null;
      },
      /** The input Claude Code runs instead of the one sent, when the hook gives one (issues #143, #144). */
      updated: async (command: string, toolUseId: string) => {
        const out = await pre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command, description: 'Run it' } } as never, toolUseId, signal) as { hookSpecificOutput?: { updatedInput?: Record<string, unknown> } };
        return out.hookSpecificOutput?.updatedInput;
      },
      /** The call ended well: the note after it. */
      ran: async (toolUseId: string) => {
        const out = await post({ hook_event_name: 'PostToolUse', tool_use_id: toolUseId } as never, toolUseId, signal) as { hookSpecificOutput?: { additionalContext?: string } };
        return out.hookSpecificOutput?.additionalContext ?? null;
      },
      failed: async (toolUseId: string, error: string) => {
        await failure({ hook_event_name: 'PostToolUseFailure', tool_use_id: toolUseId, error } as never, toolUseId, signal);
      },
      /** The session ended (both of its end paths call this), with whatever runs were under way. */
      ended: () => (session as unknown as { orderRunsLost(): void }).orderRunsLost(),
    };
  };
  const goAway = (allow: AwayKind[]) => away.start('23:59', allow);
  return { store, management, orders, away, published, told, tasks, starts, answered, agreed, confirmQ, confirm, github, typed, hooksOf, goAway };
}

test("start_session and send_message take an order on the person's own word; any other source is refused, with the reason", async () => {
  const t = setup();
  t.store.createSession({ id: 'w0', project: 'p', runner: 'local', title: 'Worker 0', parentId: 'mgr', permissionMode: 'auto' });
  const refused = async (source: object, why: RegExp) => {
    await assert.rejects(t.management.sendMessage('mgr', 'w0', 'Deploy.', { command: DEPLOY, ...source }), why);
  };
  await refused({ question: t.answered('Yes, publish', { asker: 'mgr2' }) }, /not one of your own questions; give the number of a question you asked the person with ask_user/);
  const original = t.answered('Yes, publish');
  await refused({ question: t.answered('Yes, publish', { forwarded: original }) }, new RegExp(`passing on the answer to question #${original}, not by the person themself; give that question if it is yours, or ask the person`));
  // A manager's own answer to its question (answer_question): not the person's.
  const byManager = t.store.createQuestion({ sessionId: 'mgr', question: 'Publish?', options: null, addressedTo: 'user' });
  t.store.answerQuestion(byManager.id, 'Yes, publish', 'mgr2', null, true);
  await refused({ question: byManager.id }, /not answered by the person themself \(a manager answered it\); ask the person/);
  await refused({ question: t.answered('Yes, publish', { at: Date.now() - 3 * 24 * HOUR }) }, /more than two days old; ask the person again/);
  const open = t.store.createQuestion({ sessionId: 'mgr', question: 'Publish?', options: null, addressedTo: 'user' });
  await refused({ question: open.id }, /has no answer yet; wait for the person's answer/);
  const gone = t.store.createQuestion({ sessionId: 'mgr', question: 'Publish?', options: null, addressedTo: 'user' });
  t.store.database.prepare("UPDATE questions SET status = 'withdrawn' WHERE id = ?").run(gone.id);
  await refused({ question: gone.id }, /has no answer \(it was withdrawn or closed\); ask the person again/);
  // Ledung's own questions about one call (test review F2): the person's "Allow once" to a refused call, a keep-it answer.
  for (const details of [
    { refusal: { toolName: 'Bash', input: { command: DEPLOY }, reason: 'r', toolUseId: 'r1' } },
    { order: { orderId: 7 } },
  ]) {
    const lq = t.store.createQuestion({ sessionId: 'mgr', question: 'Ledung asks', options: ['Allow once', 'Deny'], addressedTo: 'user', details });
    t.store.answerQuestion(lq.id, 'Allow once', 'user', null, true);
    await refused({ question: lq.id }, /about a single request, not an order/);
  }
  // No page mark: sent by Ledung for them, as the New project task or line comments (or typed through the public name before #765 kept that).
  t.typed('publish the stats now', Date.now(), {});
  await refused({ typed: { words: 'publish the stats now', at: new Date().toISOString() } }, /not on record as typed by the person on a page .*; ask the person with ask_user instead/);
  t.typed('publish the stats', Date.now(), { here: true, page: true, from: 'ledung' });
  await refused({ typed: { words: 'publish the stats', at: new Date().toISOString() } }, /delivered to you \(from ledung\), not typed by the person; only what they typed to you counts/);
  await refused({}, /exactly one of/);
  await refused({ typed: { words: 'ok', at: '12:00' } }, /give the person's typed words, as they typed them/);
  await refused({ typed: { words: 'publish the stats', at: 'tonight' } }, /"tonight" is not a time; give it as HH:MM, as the message shows it/);
  // Nothing of a refused order reaches the session or the page.
  assert.equal(t.store.undeliveredInbox('w0').length, 0);
  assert.deepEqual(t.orders.list(), []);

  // The person's own words: an answer given here, to this manager's question; or what they typed here, at that time.
  const q = t.answered('Yes, publish');
  const started = await t.management.startSession('mgr', { task: 'Run the deploy.', order: { command: DEPLOY, question: q } });
  assert.match(started, /Order #1 proposed \(answer to question #\d+, \d\d:\d\d\): it allows nothing until Simon confirms this exact command/);
  assert.ok(t.tasks[0]!.startsWith('Yes, publish\n\n— Simon\'s own words (answer to question #'), 'the task starts with the words verbatim');
  assert.ok(t.tasks[0]!.endsWith('Run the deploy.'));
  const at = Date.now() - 5 * 60_000;
  t.typed('Please deploy the stats tonight, then go to bed.', at);
  const hhmm = `${String(new Date(at).getHours()).padStart(2, '0')}:${String(new Date(at).getMinutes()).padStart(2, '0')}`;
  // Each check that ties typed words to the person's message, refused beside the accepted order below (test review F1):
  // words that aren't in the message; the right words at a minute they weren't typed; a message older than two days.
  await refused({ typed: { words: 'deploy everything to production', at: hhmm } }, new RegExp(`the person's message at ${hhmm} does not have those words; quote them as they typed them`));
  await refused({ typed: { words: 'deploy the stats tonight', at: new Date(at - 7 * 60_000).toISOString() } }, new RegExp(`typed those words at ${hhmm}, not at .*; give the time the message shows`));
  const old = Date.now() - 3 * 24 * HOUR;
  t.typed('Publish the old stats, please.', old);
  await refused({ typed: { words: 'Publish the old stats', at: new Date(old).toISOString() } }, /no message the person typed to you at .*, in the last two days, has those words/);
  assert.deepEqual(t.orders.list().map((o) => o.id), [1], 'none of them recorded');
  const sent = await t.management.sendMessage('mgr', 'w0', 'Deploy.', { command: DEPLOY, typed: { words: 'deploy the stats tonight', at: hhmm } });
  assert.match(sent, /Order #2 proposed \(typed to the manager, \d\d:\d\d\)/);
  assert.ok(t.store.undeliveredInbox('w0')[0]!.text.startsWith('Please deploy the stats tonight, then go to bed.\n\n— Simon'), 'the message starts with the whole message verbatim');
  const page = t.orders.list();
  assert.deepEqual(page.map((o) => [o.id, o.sessionId, o.project, o.words, o.status]), [[2, 'w0', 'p', 'Please deploy the stats tonight, then go to bed.', 'waiting'], [1, 'w1', 'p', 'Yes, publish', 'waiting']]);
});

test("a typed order records and quotes the person's whole message, never the manager's piece of it", async () => {
  // Review of PR #107, finding 2: a piece can drop the "Do not" in front of what the person said.
  const t = setup();
  const said = 'Do not deploy the stats to production yet.\nWait for my word.';
  t.typed(said);
  await t.management.startSession('mgr', { task: 'Deploy.', order: { command: DEPLOY, typed: { words: 'deploy the stats to production', at: new Date().toISOString() } } });
  const o = t.store.getOrder(1)!;
  assert.equal(o.words, said, 'the record holds the whole message');
  assert.ok(t.tasks[0]!.startsWith(`${said}\n\n— Simon's own words (typed to the manager`), 'the task starts with the whole message');
  assert.equal(t.orders.list()[0]!.words, said, 'the page shows the whole message');
  assert.match(t.confirmQ(1).question, /> Do not deploy the stats to production yet\.\n> Wait for my word\./, 'and so does the question that confirms it');
  t.confirm(1);
  const worker = await t.hooksOf('w1');
  assert.equal(await worker.decide(DEPLOY, 'a'), 'allow');
  assert.match((await worker.ran('a'))!, /Simon's own words, "Do not deploy the stats to production yet\. Wait for my word\." \(typed to the manager/, 'the note quotes the whole message');
});

test('a pattern must name its program plainly and can only cover one plain command', () => {
  assert.match(commandProblem('*', 'pattern')!, /start with the program/);
  assert.match(commandProblem('gh *', 'pattern')!, /start with the program/);
  assert.match(commandProblem('npm run deploy', 'pattern')!, /needs a `\*`/);
  assert.match(commandProblem('scripts/deploy.sh --env * && rm -rf x', 'pattern')!, /one plain command/);
  assert.equal(commandProblem('scripts/deploy.sh --env *', 'pattern'), null);
  assert.equal(commandProblem('cd site && ./deploy.sh', 'exact'), null);
  const p = { command: 'scripts/deploy.sh --env *', match: 'pattern' as const };
  assert.equal(covers(p, 'Bash', { command: 'scripts/deploy.sh --env prod' }), true);
  assert.equal(covers(p, 'Bash', { command: 'scripts/deploy.sh --env prod && rm -rf /' }), false, 'chained');
  assert.equal(covers(p, 'Bash', { command: 'scripts/deploy.sh --env prod; rm -rf /' }), false, 'chained');
  assert.equal(covers(p, 'Bash', { command: 'scripts/deploy.sh --env $(cat x)' }), false, 'computed');
  assert.equal(covers(p, 'Bash', { command: 'other.sh --env prod' }), false);
  const e = { command: DEPLOY, match: 'exact' as const };
  assert.equal(covers(e, 'Bash', { command: ` ${DEPLOY} `, description: 'x', run_in_background: true }), true);
  assert.equal(covers(e, 'PowerShell', { command: DEPLOY }), true);
  assert.equal(covers(e, 'Bash', { command: `${DEPLOY} && echo done` }), false);
  assert.equal(covers(e, 'Bash', { command: DEPLOY, dangerouslyDisableSandbox: true }), false, 'another call');
  assert.equal(covers(e, 'Write', { command: DEPLOY }), false);
});

test('the ordered command runs without a prompt in the session and in its manager, with a note quoting the words; nothing else does', async () => {
  const t = setup();
  const q = t.agreed(DEPLOY);
  await t.management.startSession('mgr', { task: 'Deploy.', order: { command: DEPLOY, question: q, until: 'done' } });
  const worker = await t.hooksOf('w1');
  // The premise: without the order, nothing lets this through (positive branch of the absence asserts below).
  assert.equal(await worker.decide(`${DEPLOY} && rm -rf /`, 'c0'), null, 'a chained one is not covered');
  assert.equal(await worker.decide('scripts/deploy.sh --all', 'c1'), null, 'another command is not covered');
  assert.equal(await worker.decide(DEPLOY, 'c2'), 'allow');
  const note = await worker.ran('c2');
  assert.match(note!, /under order #1: Simon's own words, "Confirm order" \(answer to question #\d+, \d\d:\d\d\)/);
  const manager = await t.hooksOf('mgr');
  assert.equal(await manager.decide(DEPLOY, 'm1'), 'allow', 'in the manager too');
  // Another session of the same manager is not covered.
  t.store.createSession({ id: 'w9', project: 'p', runner: 'local', title: 'Other', parentId: 'mgr', permissionMode: 'auto' });
  assert.equal(await (await t.hooksOf('w9')).decide(DEPLOY, 'o1'), null);
  // Cancelled on the page: nothing is allowed any more, and the manager and the session are told.
  const cancelled = t.orders.cancel(1);
  assert.equal(cancelled.status, 'dropped');
  assert.match(statusText(cancelled, 'Simon'), /^dropped on Simon's word \d\d:\d\d$/);
  assert.equal(await worker.decide(DEPLOY, 'c3'), null);
  assert.equal(await manager.decide(DEPLOY, 'm2'), null);
  assert.deepEqual(t.told.map((x) => x.id), ['mgr', 'w1']);
  assert.match(t.told[0]!.text, /Simon cancelled order #1 on the page/);
  assert.ok(t.published.some((e) => e.type === 'orders' && e.orders[0]?.status === 'dropped'), 'the page hears of it');
});

test('start_session: a refused order starts no session; an order whose session could not start is discarded', async () => {
  // Test review F3.
  const t = setup();
  await assert.rejects(t.management.startSession('mgr', { task: 'Deploy.', order: { command: DEPLOY, question: 999 } }), /not one of your own questions/);
  assert.equal(t.tasks.length, 0, 'nothing started');
  t.starts.end = true;
  await assert.rejects(t.management.startSession('mgr', { task: 'Deploy.', order: { command: DEPLOY, question: t.answered('Yes, publish') } }), /could not start/);
  assert.equal(t.tasks.length, 1, 'the start was tried');
  assert.equal(t.store.getOrder(1), undefined, 'and its order discarded');
  // The positive branch: a start that comes up keeps its order.
  t.starts.end = false;
  await t.management.startSession('mgr', { task: 'Deploy.', order: { command: DEPLOY, question: t.agreed(DEPLOY) } });
  assert.equal(t.store.getOrder(2)?.sessionId, 'w2');
});

test('an order allows nothing while its session is still starting, in the manager either', async () => {
  // Review of PR #107, finding 5: start_session records the order before the session exists.
  const t = setup();
  const o = t.orders.record('mgr', null, { command: DEPLOY, question: t.agreed(DEPLOY) }, null);
  assert.ok(!('error' in o));
  const manager = await t.hooksOf('mgr');
  assert.equal(await manager.decide(DEPLOY, 'm1'), null, 'not yet: no session');
  t.store.createSession({ id: 'w5', project: 'p', runner: 'local', title: 'Worker 5', parentId: 'mgr', permissionMode: 'auto' });
  t.orders.attach(o.id, 'w5');
  assert.equal(await manager.decide(DEPLOY, 'm2'), 'allow', 'once the session is there');
});

test('a once-order runs once: done after it ran; given back with its error when it failed', async () => {
  const t = setup();
  await t.management.startSession('mgr', { task: 'Deploy.', order: { command: DEPLOY, question: t.agreed(DEPLOY) } });
  const worker = await t.hooksOf('w1');
  assert.equal(await worker.decide(DEPLOY, 'a'), 'allow');
  assert.equal(await worker.decide(DEPLOY, 'b'), null, 'taken while the first run is under way');
  await worker.failed('a', 'exit code 1: no network');
  assert.equal(t.store.getOrder(1)!.note, 'exit code 1: no network');
  assert.equal(t.store.getOrder(1)!.status, 'open');
  assert.equal(await worker.decide(DEPLOY, 'c'), 'allow', 'given back after the failure');
  await worker.ran('c');
  assert.equal(t.store.getOrder(1)!.status, 'done');
  assert.equal(await worker.decide(DEPLOY, 'd'), null, 'done: used up');
});

test("#150: a subagent's identical call is not covered by the order and does not use up a once-order; the session's own still runs", async () => {
  const t = setup();
  await t.management.startSession('mgr', { task: 'Deploy.', order: { command: DEPLOY, question: t.agreed(DEPLOY) } });
  const worker = await t.hooksOf('w1');
  const sub = { agent_id: 'agent-1' };
  assert.equal(await worker.decide(DEPLOY, 'sub-1', {}, sub), null, "a subagent's call: not allowed");
  const order = t.store.getOrder(1)!;
  assert.deepEqual([order.status, order.runs, order.note], ['open', 0, null], 'not taken');
  // In the manager as well.
  const manager = await t.hooksOf('mgr');
  assert.equal(await manager.decide(DEPLOY, 'msub', {}, sub), null, 'a subagent of the manager: not allowed');
  // The positive branch: the session's own call still runs, once.
  assert.equal(await worker.decide(DEPLOY, 'own'), 'allow', "the session's own call");
  await worker.ran('own');
  assert.equal(t.store.getOrder(1)!.status, 'done');
  // An order recorded while away, with the kind off: a subagent's call does not refuse it; it is not the subagent's to
  // settle (test review of PR #166, finding 1: recorded before the away period, the refusal branch is never reached).
  t.goAway(['merge']);
  await t.management.startSession('mgr', { task: 'Deploy again.', order: { command: DEPLOY, question: t.agreed(DEPLOY) } });
  const second = await t.hooksOf('w2');
  assert.equal(await second.decide(DEPLOY, 'sub-away', {}, sub), null, "a subagent's call while away: not allowed");
  const held = t.store.getOrder(2)!;
  assert.deepEqual([held.status, held.runs, held.note], ['open', 0, null], 'not refused by the subagent');
  // The positive branch: the session's own call is held and does refuse it.
  assert.equal(await second.decide(DEPLOY, 'own-away'), null, "the session's own call while away: held");
  assert.equal(t.store.getOrder(2)!.status, 'refused');
  assert.match(t.store.getOrder(2)!.note!, /order #2 was recorded while Simon was away/);
  t.away.stop();
});

test("a once-order whose run never reported back (a restart, the session's end) waits on the person's word, with why", async () => {
  // Review of PR #107, finding 4: otherwise it stays taken, reads open, and never runs again.
  const t = setup();
  await t.management.startSession('mgr', { task: 'Deploy.', order: { command: DEPLOY, question: t.agreed(DEPLOY) } });
  await t.management.startSession('mgr', { task: 'Build.', order: { command: 'scripts/build.sh', question: t.agreed('scripts/build.sh') } });
  assert.deepEqual(t.orders.recover(), [], 'nothing under way, nothing asked');
  const w1 = await t.hooksOf('w1');
  assert.equal(await w1.decide(DEPLOY, 'a'), 'allow');
  // Ledung restarts while it runs: the new Ledung asks.
  const [q] = t.orders.recover();
  assert.match(q!.question, /Order #1's run never reported back: keep it\?/);
  assert.match(q!.question, /Its run never reported back: Ledung restarted while it ran\. It may have run\./);
  assert.equal(t.store.getOrder(1)!.status, 'waiting');
  assert.equal(await (await t.hooksOf('w1')).decide(DEPLOY, 'b'), null, 'waiting allows nothing');
  t.store.answerQuestion(q!.id, KEEP, 'user', null, true);
  t.orders.answered(t.store.getQuestion(q!.id)!);
  assert.equal(await (await t.hooksOf('w1')).decide(DEPLOY, 'c'), 'allow', 'kept: it may run again');
  // The session ends while its ordered run is under way.
  const w2 = await t.hooksOf('w2');
  assert.equal(await w2.decide('scripts/build.sh', 'd'), 'allow');
  w2.ended();
  assert.equal(t.store.getOrder(2)!.status, 'waiting');
  assert.match(t.store.getOrder(2)!.note!, /the session ended before its run reported back/);
});

test('an until-done order holds until the manager marks it done', async () => {
  const t = setup();
  await t.management.startSession('mgr', { task: 'Deploy.', order: { command: DEPLOY, question: t.agreed(DEPLOY), until: 'done' } });
  const worker = await t.hooksOf('w1');
  assert.equal(await worker.decide(DEPLOY, 'a'), 'allow');
  await worker.ran('a');
  assert.equal(await worker.decide(DEPLOY, 'b'), 'allow');
  assert.match(t.management.orderDone('mgr2', 1), /not one of yours/);
  assert.match(t.management.orderDone('mgr', 1), /done/);
  assert.equal(await worker.decide(DEPLOY, 'c'), null);
});

test('away kind "ordered": on, an order from the away period runs and away_log lists it; off, it is held and reads refused', async () => {
  for (const kind of [true, false]) {
    const t = setup();
    t.goAway(kind ? ['merge', 'ordered'] : ['merge']);
    await t.management.startSession('mgr', { task: 'Deploy.', order: { command: DEPLOY, question: t.agreed(DEPLOY) } });
    assert.notEqual(t.store.getOrder(1)!.awaySince, null, 'recorded during the away period');
    const worker = await t.hooksOf('w1');
    const log = formatLog(t.away.log('mgr'), t.away.current(), 'Simon');
    assert.match(log, /No sensitive call/, 'nothing logged before the call');
    const decided = await worker.decide(DEPLOY, 'a');
    const after = formatLog(t.away.log('mgr'), t.away.current(), 'Simon');
    if (kind) {
      assert.equal(decided, 'allow');
      assert.match(after, /ALLOWED · ordered/);
      assert.match(after, /Allowed by order #1: Simon's own words, "Confirm order" \(run by its session "Worker 1"\)/);
      assert.equal(t.store.getOrder(1)!.status, 'open');
    } else {
      assert.equal(decided, null);
      assert.match(after, /HELD · ordered/);
      assert.equal(t.store.getOrder(1)!.status, 'refused');
      assert.match(statusText(t.store.getOrder(1)!, 'Simon'), /^refused: held for Simon: order #1 was recorded while Simon was away/);
    }
  }
});

test('an order recorded before the person left still runs while they are away, with the kind off', async () => {
  const t = setup();
  await t.management.startSession('mgr', { task: 'Deploy.', order: { command: DEPLOY, question: t.agreed(DEPLOY) } });
  t.goAway(['merge']);
  const worker = await t.hooksOf('w1');
  assert.equal(await worker.decide(DEPLOY, 'a'), 'allow');
  assert.match(formatLog(t.away.log('mgr'), t.away.current(), 'Simon'), /ALLOWED · ordered/, 'and away_log has it');
});

test('at the end of away, every order from the period that is not done asks "keep it?" first; Keep puts it back, Drop ends it', async () => {
  const t = setup();
  t.goAway(['ordered']);
  for (const command of ['scripts/a.sh', 'scripts/b.sh', 'scripts/c.sh']) {
    await t.management.startSession('mgr', { task: 'Go.', order: { command, question: t.agreed(command) } });
  }
  const w1 = await t.hooksOf('w1');
  assert.equal(await w1.decide('scripts/a.sh', 'a'), 'allow');
  await w1.ran('a');
  const w2 = await t.hooksOf('w2');
  assert.equal(await w2.decide('scripts/b.sh', 'b'), 'allow');
  await w2.failed('b', 'exit code 2: denied by the server');
  const ordinary = t.store.createQuestion({ sessionId: 'mgr', question: 'Which colour?', options: null, addressedTo: 'user', details: { tier: 'Blocks a finished PR', rank: 0 } });
  assert.equal(t.store.listQuestions(100).filter((q) => q.details?.order).length, 0, 'nothing asked while away');
  t.away.end();
  const keep = t.store.listQuestions(100).filter((q) => q.details?.order);
  // Done (a) is shown as done; b failed and c never ran: each asks.
  assert.deepEqual(keep.map((q) => q.details!.order!.orderId).sort(), [2, 3]);
  assert.equal(t.store.getOrder(1)!.status, 'done');
  assert.deepEqual([2, 3].map((id) => t.store.getOrder(id)!.status), ['waiting', 'waiting']);
  const b = keep.find((q) => q.details!.order!.orderId === 2)!;
  assert.deepEqual(b.options, [KEEP, DROP]);
  assert.match(b.question, /Not done\.\*\* The last problem: exit code 2: denied by the server\./);
  assert.match(statusText(t.store.getOrder(2)!, 'Simon'), new RegExp(`^waiting on your word \\(Ledung question #${b.id}\\)$`));
  // First in Waiting for you, ahead of the manager's own question of the same tier and rank.
  const lists = waitingLists(t.store.listQuestions(100), () => 'p', () => ['Blocks a finished PR'], () => true, ['Blocks a finished PR']);
  assert.deepEqual(lists.forYou.slice(0, 2).map((i) => !!i.q.details?.order), [true, true]);
  assert.equal(lists.forYou[2]!.q.id, ordinary.id);
  // Waiting allows nothing.
  assert.equal(await w2.decide('scripts/b.sh', 'b2'), null);
  // Keep: open again, and it runs; the manager is told.
  t.store.answerQuestion(b.id, KEEP, 'user', null, true);
  t.orders.answered(t.store.getQuestion(b.id)!);
  assert.equal(t.store.getOrder(2)!.status, 'open');
  assert.equal(await w2.decide('scripts/b.sh', 'b3'), 'allow');
  const told = buildDelivery('Simon', [t.store.getQuestion(b.id)!], [], () => 'x', (id) => t.store.getOrder(id));
  assert.match(told.userText, /Simon answered Ledung's question #\d+ about order #2: keep it\. Order #2 is open again and is your top item/);
  // Drop: ended.
  const c = keep.find((q) => q.details!.order!.orderId === 3)!;
  t.store.answerQuestion(c.id, DROP, 'user', null, true);
  t.orders.answered(t.store.getQuestion(c.id)!);
  assert.equal(t.store.getOrder(3)!.status, 'dropped');
  assert.equal(await (await t.hooksOf('w3')).decide('scripts/c.sh', 'c1'), null);
  // Settled once: Back again, or a restart, asks nothing more.
  t.away.begin();
  assert.equal(t.store.listQuestions(100).filter((q) => q.details?.order).length, 2);
});

test('a period that ran out while Ledung was stopped is settled at the next start', async () => {
  const t = setup();
  t.goAway(['ordered']);
  await t.management.startSession('mgr', { task: 'Go.', order: { command: DEPLOY, question: t.agreed(DEPLOY) } });
  t.away.stop();
  // The period's end passes with nothing running: wind its time back, then start again.
  const meta = JSON.parse(t.store.getMeta('away')!);
  t.store.setMeta('away', JSON.stringify({ ...meta, since: meta.since - 2000, until: Date.now() - 1000 }));
  t.store.database.prepare('UPDATE orders SET created_at = ?').run(Date.now() - 1500);
  assert.equal(t.store.listQuestions(100).filter((q) => q.details?.order).length, 0);
  t.away.begin();
  t.away.stop();
  assert.equal(t.store.listQuestions(100).filter((q) => q.details?.order).length, 1);
});

test('words alone only propose an order: it allows nothing until the person confirms the exact command on the page', async () => {
  // Review of PR #107, finding 1 (its R1 and R3); Martin 2026-11-03, Ledung question #1290 "a".
  const t = setup();
  t.store.createSession({ id: 'w0', project: 'p', runner: 'local', title: 'Worker 0', parentId: 'mgr', permissionMode: 'auto' });
  const PUSH = 'git push --force origin main';
  const at = Date.now();
  t.typed('thanks, looks good to me', at);
  const sent = await t.management.sendMessage('mgr', 'w0', 'Push it.', { command: PUSH, typed: { words: 'looks good', at: new Date(at).toISOString() } });
  assert.match(sent, /Order #1 proposed/);
  assert.match(t.store.undeliveredInbox('w0')[0]!.text, /proposed as order #1\. It allows nothing until Simon confirms this exact command on the page/);
  const worker = await t.hooksOf('w0');
  const manager = await t.hooksOf('mgr');
  assert.equal(await worker.decide(PUSH, 'a'), null, 'proposed: nothing in the session');
  assert.equal(await manager.decide(PUSH, 'm1'), null, 'nor in the manager');
  // One plain answer proposes as many as the manager likes; each is asked on its own (R3).
  const q = t.answered('Not yet');
  for (const command of ['rm -rf build', 'gh pr merge 5 --admin']) await t.management.sendMessage('mgr', 'w0', 'Go.', { command, question: q });
  assert.deepEqual(t.orders.list().map((o) => o.status), ['waiting', 'waiting', 'waiting']);
  // The question shows the exact command, the whole message, the session and the manager, first in Waiting for you.
  const cq = t.confirmQ(1);
  assert.deepEqual(cq.options, [CONFIRM, CANCEL]);
  assert.match(cq.question, /Your manager "Manager" proposes an order for its session "Worker 0", resting on your own words \(typed to the manager/);
  assert.match(cq.question, /> thanks, looks good to me/);
  assert.match(cq.question, /```\ngit push --force origin main\n```/);
  t.store.createQuestion({ sessionId: 'mgr', question: 'Which colour?', options: null, addressedTo: 'user', details: { tier: 'Blocks a finished PR', rank: 0 } });
  const lists = waitingLists(t.store.listQuestions(100), () => 'p', () => ['Blocks a finished PR'], () => true, ['Blocks a finished PR']);
  assert.deepEqual(lists.forYou.map((i) => !!i.q.details?.order?.confirm), [true, true, true, false]);
  // Only the person's own answer confirms: not a manager's, not one passed on.
  for (const by of [{ answeredBy: 'manager' as const, forwardedFrom: null }, { answeredBy: 'user' as const, forwardedFrom: 99 }]) {
    t.orders.answered({ ...cq, status: 'answered', answer: CONFIRM, ...by });
  }
  assert.equal(t.store.getOrder(1)!.status, 'waiting');
  assert.equal(await worker.decide(PUSH, 'b'), null);
  // The person confirms: exactly that command runs, nothing chained; the session is told.
  t.confirm(1);
  assert.equal(t.store.getOrder(1)!.status, 'open');
  assert.equal(await worker.decide(`${PUSH} && rm -rf /`, 'c'), null);
  assert.equal(await worker.decide(PUSH, 'd'), 'allow');
  assert.match(t.told.find((x) => x.id === 'w0')!.text, /Simon confirmed order #1 on the page/);
  const told = buildDelivery('Simon', [t.store.getQuestion(cq.id)!], [], () => 'x', (id) => t.store.getOrder(id));
  assert.match(told.userText, /about order #1: confirmed\. Order #1 is in force/);
  // Cancel drops one; it never runs.
  t.confirm(2, CANCEL);
  assert.equal(t.store.getOrder(2)!.status, 'dropped');
  assert.equal(await worker.decide('rm -rf build', 'e'), null);
  // The page's Cancel order drops a proposed one too; a Confirm after it no longer puts it in force (test review round 2, F2).
  assert.equal(t.store.getOrder(3)!.status, 'waiting');
  assert.equal(t.orders.cancel(3).status, 'dropped');
  t.confirm(3);
  assert.equal(t.store.getOrder(3)!.status, 'dropped');
  assert.equal(await worker.decide('gh pr merge 5 --admin', 'f'), null);
});

test("an ask_user answer confirms only when its question showed that exact command and the person picked Ledung's own Confirm order", async () => {
  // Martin 2026-11-03, Ledung question #1290 "a": "An ask_user answer whose question already showed that exact command counts as the confirm."
  // Ledung adds the confirming option itself, last; the manager's own options never confirm (review round 2 of PR #107, finding 1).
  const asked = askedQuestion({ question: 'Deploy the stats?', options: ['Yes, deploy', 'No'], tier: 'x', order_command: { command: DEPLOY } });
  assert.deepEqual(asked.options, ['Yes, deploy', 'No', CONFIRM]);
  assert.deepEqual(asked.details!.orderCommand, { command: DEPLOY, match: 'exact', confirm: CONFIRM });
  assert.match(asked.question, /answering "Confirm order" confirms an order that lets exactly this command run without a prompt:\n\n```\nscripts\/deploy\.sh --stats\n```$/);
  const keyed = askedQuestion({ question: 'Force-push main?', options: [{ key: 'a', text: '**No, do not push**' }, { key: 'b', text: 'Yes' }], order_command: { command: PUSH_MAIN } });
  assert.deepEqual(keyed.options, ['a — No, do not push', 'b — Yes', 'ok — Confirm order']);
  assert.equal(keyed.details!.orderCommand!.confirm, 'ok — Confirm order');
  // No option of the manager's may pass for Ledung's: not its words, not its key.
  assert.throws(() => askedQuestion({ question: 'Deploy?', options: ['No', 'confirm order'], order_command: { command: DEPLOY } }), /Ledung's own option/);
  assert.throws(() => askedQuestion({ question: 'Deploy?', options: [{ key: 'a', text: '**Confirm order**: no, wait' }], order_command: { command: DEPLOY } }), /Ledung's own option/);
  assert.throws(() => askedQuestion({ question: 'Deploy?', options: [{ key: 'ok', text: 'No' }], order_command: { command: DEPLOY } }), /the key "ok" is for Ledung's own/);
  assert.throws(() => askedQuestion({ question: 'Deploy?', options: ['Yes', 'No'], order_command: { command: '*', match: 'pattern' } }), /start with the program/);

  const t = setup();
  t.store.createSession({ id: 'w0', project: 'p', runner: 'local', title: 'Worker 0', parentId: 'mgr', permissionMode: 'auto' });
  const send = (question: number, command = DEPLOY, match?: 'exact' | 'pattern') => t.management.sendMessage('mgr', 'w0', 'Deploy.', { command, question, ...(match ? { match } : {}) });
  // A pick of the manager's own option, even a "Yes", never confirms; nor does another command or another match.
  await assert.rejects(send(t.agreed(DEPLOY, 'Yes, publish')), /did not pick Ledung's "Confirm order" in question #\d+, so it does not confirm the order/);
  await assert.rejects(send(t.agreed(DEPLOY, 'Not yet')), /did not pick Ledung's "Confirm order"/);
  await assert.rejects(send(t.agreed('scripts/other.sh')), /showed the person another command \(exact: scripts\/other\.sh\); order exactly that, or ask again with the new one/);
  // An exact command with a literal * confirmed as exact can't come back as a pattern (test review round 2, F1).
  await assert.rejects(send(t.agreed('rm build/*'), 'rm build/*', 'pattern'), /showed the person another command \(exact: rm build\/\*\)/);
  // The review's case: a "No, do not push" option the manager named as the confirm, on a question stored that way.
  const no = t.store.createQuestion({ sessionId: 'mgr', question: 'Force-push main?', options: ['a — No, do not push', 'b — Yes'], addressedTo: 'user', details: { orderCommand: { command: PUSH_MAIN, match: 'exact', confirm: 'a — No, do not push' } } });
  t.store.answerQuestion(no.id, 'a — No, do not push', 'user', null, true);
  await assert.rejects(send(no.id, PUSH_MAIN), /did not pick Ledung's "Confirm order"/);
  assert.equal(t.orders.list().length, 0);
  // Ledung's Confirm order on the keyed question puts exactly that command in force.
  const ok = t.store.createQuestion({ sessionId: 'mgr', question: keyed.question, options: keyed.options, addressedTo: 'user', details: keyed.details });
  t.store.answerQuestion(ok.id, 'ok — Confirm order', 'user', null, true);
  assert.match(await send(ok.id, PUSH_MAIN), /Order #1 recorded \(answer to question #\d+, \d\d:\d\d, where Simon confirmed this exact command\)/);
  // The exact command, picked: in force at once, with no confirm question.
  const yes = t.agreed(DEPLOY);
  assert.match(await send(yes), /Order #2 recorded \(answer to question #\d+, \d\d:\d\d, where Simon confirmed this exact command\)/);
  assert.equal(t.store.getOrder(2)!.status, 'open');
  assert.equal(t.confirmQ(2), undefined);
  assert.equal(await (await t.hooksOf('w0')).decide(DEPLOY, 'a'), 'allow');
  // The exact text with the * also confirms as exact, so the refusal above is about the match alone.
  assert.match(await send(t.agreed('rm build/*'), 'rm build/*'), /Order #3 recorded/);
  // It backs that one order only.
  await assert.rejects(send(yes), /question #\d+ has already confirmed order #2; ask again for another/);
  // A question without the command only proposes.
  await send(t.answered('Yes, publish'));
  assert.equal(t.store.getOrder(4)!.status, 'waiting');
  assert.ok(t.confirmQ(4));
});

test('#143, #144: an ordered merge checked while away runs pinned to the PR read and its head; one ordered while present runs as sent', async () => {
  const MERGE = 'gh pr merge 9 -R o/r --squash';
  const HEAD = '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432';
  const green = JSON.stringify({ state: 'OPEN', mergeable: 'MERGEABLE', statusCheckRollup: [], url: 'https://github.com/o/r/pull/9', headRefOid: HEAD });
  const t = setup();
  t.goAway(['ordered']);
  t.github.json = green;
  await t.management.startSession('mgr', { task: 'Merge.', order: { command: MERGE, question: t.agreed(MERGE) } });
  assert.deepEqual(await (await t.hooksOf('w1')).updated(MERGE, 'a'), { command: `gh pr merge https://github.com/o/r/pull/9 --match-head-commit ${HEAD} -R o/r --squash`, description: 'Run it' });
  // Present: no floors are read, and the order runs exactly as the person agreed it.
  const here = setup();
  here.github.json = green;
  await here.management.startSession('mgr', { task: 'Merge.', order: { command: MERGE, question: here.agreed(MERGE) } });
  assert.equal(await (await here.hooksOf('w1')).updated(MERGE, 'h'), undefined);
  t.away.stop();
});

test('#149: an ordered merge allowed while away is recorded with the pinned command that ran and the repository of its link', async () => {
  const MERGE = 'gh pr merge 9 -R owner/repo --squash';
  const HEAD = '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432';
  const RAN = `gh pr merge https://github.com/Owner/Repo/pull/9 --match-head-commit ${HEAD} -R owner/repo --squash`;
  const t = setup();
  t.goAway(['ordered']);
  t.github.json = JSON.stringify({ state: 'OPEN', mergeable: 'MERGEABLE', statusCheckRollup: [], url: 'https://github.com/Owner/Repo/pull/9', headRefOid: HEAD });
  await t.management.startSession('mgr', { task: 'Merge.', order: { command: MERGE, question: t.agreed(MERGE) } });
  assert.equal((await (await t.hooksOf('w1')).updated(MERGE, 'a'))?.command, RAN, 'premise: this is the command that runs');
  const [r] = t.away.log('mgr').records;
  assert.deepEqual([r!.kind, r!.allowed, r!.repo, r!.command], ['ordered', true, 'Owner/Repo', RAN]);
  assert.ok(formatLog(t.away.log('mgr'), t.away.current(), 'Simon').includes(`ALLOWED · ordered · PR #9 (Owner/Repo)\n  command: ${RAN}\n`));
  t.away.stop();
});

test('while the person is away, an ordered merge still passes the floors: the order replaces the ask, not the checks', async () => {
  // Spec-gap 3 of the review of PR #107; Martin 2026-11-03, Ledung question #1290 (no note on the floors: they apply).
  const MERGE = 'gh pr merge 9 -R o/r --squash';
  const ADMIN = 'gh pr merge 5 --admin';
  const failing = JSON.stringify({ state: 'OPEN', mergeable: 'MERGEABLE', statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'FAILURE' }] });
  // With the link and head the floors ask for since issues #143 and #144.
  const green = JSON.stringify({ state: 'OPEN', mergeable: 'MERGEABLE', statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }], url: 'https://github.com/o/r/pull/9', headRefOid: '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432' });
  // Here: the person is present and ordered it; away mode's floors are not asked.
  const here = setup();
  here.github.json = failing;
  await here.management.startSession('mgr', { task: 'Merge.', order: { command: MERGE, question: here.agreed(MERGE) } });
  assert.equal(await (await here.hooksOf('w1')).decide(MERGE, 'h'), 'allow');

  const t = setup();
  t.goAway(['ordered']);
  await t.management.startSession('mgr', { task: 'Merge.', order: { command: MERGE, question: t.agreed(MERGE) } });
  await t.management.startSession('mgr', { task: 'Merge.', order: { command: ADMIN, question: t.agreed(ADMIN) } });
  const w1 = await t.hooksOf('w1');
  t.github.json = failing;
  assert.equal(await w1.decide(MERGE, 'a'), null, 'a failing check holds it');
  assert.match(statusText(t.store.getOrder(1)!, 'Simon'), /^refused: held for Simon: failing checks: check \(order #1\)$/);
  let log = formatLog(t.away.log('mgr'), t.away.current(), 'Simon');
  assert.match(log, /HELD · ordered/);
  assert.match(log, /FAIL failing checks: check/);
  t.github.json = green;
  assert.equal(await w1.decide(MERGE, 'b'), 'allow', 'green: it runs');
  log = formatLog(t.away.log('mgr'), t.away.current(), 'Simon');
  assert.match(log, /ALLOWED · ordered/);
  assert.match(log, /Allowed by order #1: Simon's own words, "Confirm order"; PR #9 open, mergeable, no failing checks, 1 check green/);
  // A merge away mode can't check is held: a floor fails closed.
  assert.equal(await (await t.hooksOf('w2')).decide(ADMIN, 'c'), null);
  assert.match(t.store.getOrder(2)!.note!, /away mode can't check this merge's floors: away mode does not let --admin through/);
});

// Issue #736: an order for an MCP tool call, the tool's full name and its arguments, exactly or as a narrow pattern.
const PLAN = 'mcp__sites__deploy_plan';
const APPLY = 'mcp__sites__deploy_apply';
const SITE = { site: 'example.org', dir: 'dist/site', dry_run: false };

test('#736: an MCP order is the tool named in full and its arguments; a pattern varies only text values that start plain', () => {
  // Refused: no full MCP name, Ledung's own tools, no arguments object, both forms, a pattern with no * or one that starts with *.
  assert.match(mcpProblem('deploy_plan', {}, 'exact')!, /not an MCP tool's full name/);
  assert.match(mcpProblem('mcp__sites__*', {}, 'exact')!, /not an MCP tool's full name/);
  assert.match(mcpProblem('mcp__ledung__start_session', {}, 'exact')!, /Ledung's own tools/);
  assert.match(mcpProblem(PLAN, ['example.org'], 'exact')!, /as an object/);
  assert.match(mcpProblem(PLAN, undefined, 'exact')!, /as an object/);
  assert.match(mcpProblem(PLAN, { site: 'example.org' }, 'pattern')!, /needs a `\*` in a text value/);
  assert.match(mcpProblem(PLAN, { site: '*' }, 'pattern')!, /start with plain text/);
  assert.match(mcpProblem(PLAN, { site: '*.org' }, 'pattern')!, /start with plain text/);
  assert.match(mcpProblem(PLAN, { site: ' *' }, 'pattern')!, /start with plain text/);
  assert.match(mcpProblem(PLAN, { site: 'x'.repeat(4001) }, 'exact')!, /longer than 4000/);
  assert.equal(mcpProblem(PLAN, {}, 'exact'), null);
  assert.equal(mcpProblem(PLAN, { site: 'example.org', dir: 'dist/*' }, 'pattern'), null);
  assert.match((orderedCall({ command: 'ls', tool: PLAN, arguments: {} }, 'exact') as { error: string }).error, /not both/);
  assert.match((orderedCall({ command: 'ls', arguments: {} }, 'exact') as { error: string }).error, /Arguments go with tool/);
  // Stored with sorted keys, so the same arguments in another order are the same order.
  assert.deepEqual(orderedCall({ tool: PLAN, arguments: { site: 'a', dir: 'b' } }, 'exact'), { tool: PLAN, command: '{"dir":"b","site":"a"}' });
  assert.deepEqual(orderedCall({ command: ' ls -la ' }, 'exact'), { tool: null, command: 'ls -la' });

  const exact = { tool: PLAN, command: (orderedCall({ tool: PLAN, arguments: SITE }, 'exact') as { command: string }).command, match: 'exact' as const };
  assert.equal(covers(exact, PLAN, { ...SITE }), true);
  assert.equal(covers(exact, PLAN, { dir: 'dist/site', dry_run: false, site: 'example.org' }), true, 'keys in another order');
  assert.equal(covers(exact, PLAN, { ...SITE, site: 'other.org' }), false, 'another value');
  assert.equal(covers(exact, PLAN, { ...SITE, dry_run: true }), false, 'another non-text value');
  assert.equal(covers(exact, PLAN, { ...SITE, force: true }), false, 'an argument the order does not name');
  assert.equal(covers(exact, PLAN, { site: 'example.org', dir: 'dist/site' }), false, 'an argument missing');
  assert.equal(covers(exact, APPLY, { ...SITE }), false, 'another tool of the same server');
  assert.equal(covers(exact, 'Bash', { command: 'deploy' }), false, 'a shell call');

  const pattern = { tool: APPLY, command: (orderedCall({ tool: APPLY, arguments: { site: 'example.org', plan: 'plan-*', opts: { tag: 'v*' } } }, 'pattern') as { command: string }).command, match: 'pattern' as const };
  assert.equal(covers(pattern, APPLY, { site: 'example.org', plan: 'plan-42', opts: { tag: 'v*' } }), true);
  assert.equal(covers(pattern, APPLY, { site: 'example.org', plan: 'plan-', opts: { tag: 'v*' } }), true, '* may stand for no text, as in a shell pattern');
  assert.equal(covers(pattern, APPLY, { site: 'example.org', plan: 'other-42', opts: { tag: 'v*' } }), false, 'the plain start must match');
  assert.equal(covers(pattern, APPLY, { site: 'example.org', plan: 'plan-1\nplan-2', opts: { tag: 'v*' } }), false, '* is one line');
  assert.equal(covers(pattern, APPLY, { site: 'example.org', plan: 42, opts: { tag: 'v*' } }), false, 'not text');
  assert.equal(covers(pattern, APPLY, { site: 'other.org', plan: 'plan-42', opts: { tag: 'v*' } }), false, 'a plain value stays exact');
  assert.equal(covers(pattern, APPLY, { site: 'example.org', plan: 'plan-42', opts: { tag: 'v9' } }), false, '* in a nested value is plain text');
  assert.equal(covers(pattern, APPLY, { site: 'example.org', plan: 'plan-42', opts: { tag: 'v*' }, force: true }), false, 'an extra argument');
  assert.equal(covers(pattern, APPLY, { site: 'example.org', opts: { tag: 'v*' } }), false, 'a missing argument');
  // A shell order is untouched by the new field: tool null reads as before.
  assert.equal(covers({ tool: null, command: DEPLOY, match: 'exact' }, 'Bash', { command: DEPLOY }), true);
  assert.equal(covers({ tool: null, command: DEPLOY, match: 'exact' }, PLAN, { command: DEPLOY }), false);
});

test('#736: an ordered MCP call runs without a prompt in the session and its manager; other arguments or another tool still do not', async () => {
  const t = setup();
  const asked = askedQuestion({ question: 'Upload the site?', options: ['Yes', 'No'], order_command: { tool: PLAN, arguments: SITE } });
  assert.deepEqual(asked.details!.orderCommand, { tool: PLAN, command: '{"dir":"dist/site","dry_run":false,"site":"example.org"}', match: 'exact', confirm: CONFIRM });
  // The question shows the tool and its arguments, laid out, as it shows a command.
  assert.match(asked.question, /lets exactly this call of the tool `mcp__sites__deploy_plan`, with exactly these arguments run without a prompt:\n\n```\nmcp__sites__deploy_plan\n\{\n {2}"dir": "dist\/site",\n {2}"dry_run": false,\n {2}"site": "example\.org"\n\}\n```$/);
  assert.throws(() => askedQuestion({ question: 'Upload?', options: ['Yes', 'No'], order_command: { tool: 'mcp__ledung__start_session', arguments: {} } }), /Ledung's own tools/);
  const q = t.store.createQuestion({ sessionId: 'mgr', question: asked.question, options: asked.options, addressedTo: 'user', details: asked.details });
  t.store.answerQuestion(q.id, CONFIRM, 'user', null, true);
  // The confirmed question binds the call: not the same tool with other arguments, not another tool.
  await assert.rejects(t.management.startSession('mgr', { task: 'Upload.', order: { tool: PLAN, arguments: { ...SITE, site: 'other.org' }, question: q.id } }), /showed the person another call \(exact: mcp__sites__deploy_plan /);
  await assert.rejects(t.management.startSession('mgr', { task: 'Upload.', order: { tool: APPLY, arguments: SITE, question: q.id } }), /showed the person another call/);
  // Keys in another order are the same call.
  const started = await t.management.startSession('mgr', { task: 'Upload.', order: { tool: PLAN, arguments: { site: 'example.org', dry_run: false, dir: 'dist/site' }, question: q.id } });
  assert.match(started, /Order #1 recorded \(answer to question #\d+, \d\d:\d\d, where Simon confirmed this exact call\)/);
  assert.equal(t.store.getOrder(1)!.tool, PLAN);
  assert.match(t.tasks[0]!, /confirmed this exact call, recorded as order #1\. It allows exactly this call of the tool `mcp__sites__deploy_plan`/);
  assert.match(t.tasks[0]!, /Any other call, or this tool with other arguments, is asked as usual\./);
  const worker = await t.hooksOf('w1');
  // Not covered: other arguments, an extra one, another tool, a shell call.
  assert.equal(await worker.decideTool(PLAN, { ...SITE, site: 'other.org' }, 'a1'), null);
  assert.equal(await worker.decideTool(PLAN, { ...SITE, force: true }, 'a2'), null);
  assert.equal(await worker.decideTool(APPLY, { ...SITE }, 'a3'), null);
  assert.equal(await worker.decide('mcp__sites__deploy_plan', 'a4'), null);
  // The ordered call: allowed, with the note that quotes the words.
  assert.equal(await worker.decideTool(PLAN, { ...SITE }, 'a5'), 'allow');
  assert.match((await worker.ran('a5'))!, /under order #1: Simon's own words/);
  assert.equal(t.store.getOrder(1)!.status, 'done', 'a once-order is done after it ran');
  assert.equal(await worker.decideTool(PLAN, { ...SITE }, 'a6'), null, 'used up');
  // The order page's record shows the call laid out.
  assert.ok(t.published.some((e) => e.type === 'orders' && e.orders[0]?.tool === PLAN));
});

test('#736: an MCP once-order that failed stays in force; an until-done pattern order covers its calls in the manager until marked done', async () => {
  const t = setup();
  const ask = (order_command: { tool: string; arguments: Record<string, unknown>; match?: 'exact' | 'pattern' }) => {
    const a = askedQuestion({ question: 'Upload?', options: ['Yes', 'No'], order_command });
    const q = t.store.createQuestion({ sessionId: 'mgr', question: a.question, options: a.options, addressedTo: 'user', details: a.details });
    t.store.answerQuestion(q.id, CONFIRM, 'user', null, true);
    return q.id;
  };
  await t.management.startSession('mgr', { task: 'Plan.', order: { tool: PLAN, arguments: SITE, question: ask({ tool: PLAN, arguments: SITE }) } });
  const worker = await t.hooksOf('w1');
  assert.equal(await worker.decideTool(PLAN, { ...SITE }, 'b1'), 'allow');
  await worker.failed('b1', 'the server did not answer');
  assert.equal(t.store.getOrder(1)!.status, 'open');
  assert.equal(t.store.getOrder(1)!.note, 'the server did not answer');
  assert.equal(await worker.decideTool(PLAN, { ...SITE }, 'b2'), 'allow', 'given back after the failure');

  const applyArgs = { site: 'example.org', plan: 'plan-*' };
  await t.management.sendMessage('mgr', 'w1', 'Apply.', { tool: APPLY, arguments: applyArgs, match: 'pattern', until: 'done', question: ask({ tool: APPLY, arguments: applyArgs, match: 'pattern' }) });
  const manager = await t.hooksOf('mgr');
  assert.equal(await manager.decideTool(APPLY, { site: 'example.org', plan: 'plan-7' }, 'c1'), 'allow');
  assert.equal(await manager.decideTool(APPLY, { site: 'example.org', plan: 'plan-8' }, 'c2'), 'allow', 'until done: again');
  assert.equal(await manager.decideTool(APPLY, { site: 'other.org', plan: 'plan-8' }, 'c3'), null);
  assert.match(t.management.orderDone('mgr', 2), /Order #2 is done/);
  assert.equal(await manager.decideTool(APPLY, { site: 'example.org', plan: 'plan-9' }, 'c4'), null, 'done: nothing more');
});

test('#736: words alone propose an MCP order; the confirm question shows the tool and its arguments', async () => {
  const t = setup();
  t.store.createSession({ id: 'w0', project: 'p', runner: 'local', title: 'Worker 0', parentId: 'mgr', permissionMode: 'auto' });
  const sent = await t.management.sendMessage('mgr', 'w0', 'Plan it.', { tool: PLAN, arguments: SITE, question: t.answered('Yes, publish') });
  assert.match(sent, /Order #1 proposed .*until Simon confirms this exact call/);
  const worker = await t.hooksOf('w0');
  assert.equal(await worker.decideTool(PLAN, { ...SITE }, 'd1'), null, 'proposed: allows nothing');
  const cq = t.confirmQ(1);
  assert.match(cq.question, /Confirmed, it lets exactly this call of the tool `mcp__sites__deploy_plan`, with exactly these arguments run without a prompt in "Worker 0"/);
  assert.match(cq.question, /```\nmcp__sites__deploy_plan\n\{\n {2}"dir": "dist\/site",/);
  t.confirm(1);
  assert.equal(await worker.decideTool(PLAN, { ...SITE }, 'd2'), 'allow');
});

test('#736: while the person is away, an MCP order is held and asked as before, whatever away mode allows; back, it runs', async () => {
  const t = setup();
  const a = askedQuestion({ question: 'Upload?', options: ['Yes', 'No'], order_command: { tool: PLAN, arguments: SITE } });
  const q = t.store.createQuestion({ sessionId: 'mgr', question: a.question, options: a.options, addressedTo: 'user', details: a.details });
  t.store.answerQuestion(q.id, CONFIRM, 'user', null, true);
  await t.management.startSession('mgr', { task: 'Plan.', order: { tool: PLAN, arguments: SITE, question: q.id, until: 'done' } });
  // Recorded before the period: in the same millisecond it would count as the period's own.
  await new Promise((r) => setTimeout(r, 5));
  t.goAway(['merge', 'ordered']);
  const worker = await t.hooksOf('w1');
  assert.equal(await worker.decideTool(PLAN, { ...SITE }, 'e1'), null, 'held while away, even with "ordered" allowed');
  const log = formatLog(t.away.log('mgr'), t.away.current(), 'Simon');
  assert.match(log, /HELD · ordered/);
  assert.match(log, /mcp__sites__deploy_plan \{"dir":"dist\/site","dry_run":false,"site":"example\.org"\}/);
  assert.match(statusText(t.store.getOrder(1)!, 'Simon'), /^refused: held for Simon: order #1 is for an MCP call/);
  // Back: the order (still in force, refused) lets the call through again.
  t.away.end();
  assert.equal(t.store.getOrder(1)!.status, 'refused', 'recorded before the away period: no keep-it question at its end');
  assert.equal(await worker.decideTool(PLAN, { ...SITE }, 'e2'), 'allow');
});

// Issue #765 (Martin 2026-12-20, Ledung question #2866 "a"): an answer or typed words given on a page signed in through
// the public name back an order as words given here do; a Settings action on the person's word (#263) still takes words
// given on this computer only.
test('#765: an answer and typed words given through the public name back an order; they still move no Settings action', async () => {
  const t = setup();
  t.store.createSession({ id: 'w0', project: 'p', runner: 'local', title: 'Worker 0', parentId: 'mgr', permissionMode: 'auto' });
  // The manager itself, started on a stream that never ends, so the person's words reach it through Session.send
  // as the server's message route hands them on ('public' through the public name, true on this computer's page).
  const mgr = new Session({
    info: t.store.getSession('mgr')!, store: t.store, userName: 'Simon', management: t.management, away: t.away, orders: t.orders,
    publish: () => {}, runner: new LocalRunner({ name: 'p', runner: 'local', path: os.tmpdir() } as never),
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    query: (() => ({ accountInfo: async () => ({}), [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) })) as never,
  });
  await mgr.start();
  const hooks = await t.hooksOf('mgr');
  const linkCode = () => hooks.decideTool('mcp__ledung__link_code', {}, `lc${Math.random()}`);

  // Typed through the public name: recorded on the page but not here, and it backs a typed order.
  mgr.send('Please deploy the stats tonight.', 'public');
  const msg = t.store.userMessagesSince('mgr', 0).at(-1)!;
  assert.deepEqual([msg.data.page, msg.data.here], [true, undefined], 'on the page, not here');
  const hhmm = (ms: number) => `${String(new Date(ms).getHours()).padStart(2, '0')}:${String(new Date(ms).getMinutes()).padStart(2, '0')}`;
  const typedOrder = await t.management.sendMessage('mgr', 'w0', 'Deploy.', { command: DEPLOY, typed: { words: 'deploy the stats tonight', at: hhmm(msg.at) } });
  assert.match(typedOrder, /Order #1 proposed \(typed to the manager, \d\d:\d\d\)/);

  // An answer given through the public name (not here) to the manager's own question backs an order too, and so does
  // one that confirms the exact command; the other checks still hold for it (the forwarded one, above, is refused).
  const remote = t.answered('Yes, publish', { here: false });
  assert.equal(t.store.answeredHere(remote), false, 'not answered here');
  assert.match(await t.management.sendMessage('mgr', 'w0', 'Deploy.', { command: DEPLOY, question: remote }), /Order #2 proposed \(answer to question #\d+/);
  const confirmQ = askedQuestion({ question: `Run ${PUSH_MAIN}?`, options: ['Yes'], order_command: { command: PUSH_MAIN, match: 'exact' } });
  const cq = t.store.createQuestion({ sessionId: 'mgr', question: confirmQ.question, options: confirmQ.options, addressedTo: 'user', details: confirmQ.details });
  t.store.answerQuestion(cq.id, CONFIRM, 'user', null, false);
  assert.match(await t.management.sendMessage('mgr', 'w0', 'Push.', { command: PUSH_MAIN, question: cq.id }), /Order #3 recorded \(answer to question #\d+, \d\d:\d\d, where Simon confirmed this exact command\)/);
  assert.deepEqual(t.orders.list().map((o) => o.id).sort(), [1, 2, 3]);

  // The Settings rule is unchanged: the same kind of words typed through the public name don't allow a link code ...
  mgr.send('Make a link code.', 'public');
  assert.equal(await linkCode(), null, 'typed through the public name: asked');
  // ... and the same words typed on this computer's page do (the positive branch of that probe).
  mgr.send('Make a link code.', true);
  const here = t.store.userMessagesSince('mgr', 0).at(-1)!;
  assert.deepEqual([here.data.page, here.data.here], [true, true]);
  assert.equal(await linkCode(), 'allow', 'typed on this computer: allowed');
});

// --- Several exact commands on one question (issue #815) ---------------------------------------------------------

const NIGHT = ['scripts/publish.sh --release 12', 'scripts/deploy.sh --site one', 'scripts/deploy.sh --site two', 'scripts/deploy.sh --site three'];

/** A manager's question with order_commands, as ask_user makes it, answered as the page answers it. */
function askNight(t: ReturnType<typeof setup>, answer: string | null, commands: NonNullable<Parameters<typeof askedQuestion>[0]['order_commands']> = NIGHT.map((command) => ({ command })), by: { answeredBy?: string; forwarded?: number; question?: string } = {}) {
  const a = askedQuestion({ question: by.question ?? 'Run these tonight, each once its review passes?', options: ['Not tonight'], tier: 'Process', order_commands: commands });
  const q = t.store.createQuestion({ sessionId: 'mgr', question: a.question, options: a.options, addressedTo: 'user', details: a.details });
  if (answer !== null) {
    t.store.answerQuestion(q.id, answer, by.answeredBy ?? 'user', by.forwarded ?? null, false);
    t.orders.answered(t.store.getQuestion(q.id)!, t.away.current());
  }
  return t.store.getQuestion(q.id)!;
}

/** What the manager is told with the answer, as its session composes it. */
const toldManager = (t: ReturnType<typeof setup>, id: number) =>
  buildDelivery('Simon', [t.store.getQuestion(id)!], [], () => 'x', (o) => t.store.getOrder(o), (q) => t.store.ordersFromQuestion(q.id));

test('#815: order_commands shows every command in full and adds one Confirm order of Ledung\'s own', () => {
  const long = `scripts/deploy.sh --note "${'x'.repeat(1500)}"`;
  const a = askedQuestion({ question: 'Tonight?', options: ['No'], order_commands: [{ command: DEPLOY }, { command: long, until: 'done' }, { tool: APPLY, arguments: SITE }] });
  assert.deepEqual(a.options, ['No', CONFIRM]);
  assert.deepEqual(a.details!.orderCommands, {
    confirm: CONFIRM,
    list: [
      { command: DEPLOY, match: 'exact', until: 'once' }, { command: long, match: 'exact', until: 'done' },
      { tool: APPLY, command: '{"dir":"dist/site","dry_run":false,"site":"example.org"}', match: 'exact', until: 'once' },
    ],
  });
  // The chat and a phone's notification read the same text: each command whole, numbered, with how long it holds.
  assert.match(a.question, /\*\*1\.\*\* Exactly this command, once:\n\n```\nscripts\/deploy\.sh --stats\n```/);
  assert.match(a.question, /\*\*2\.\*\* Exactly this command, until the manager marks it done:/);
  assert.ok(a.question.includes(long));
  assert.ok(a.question.includes(APPLY));

  // The page shows the commands in a section of their own, so its issue is the manager's words alone.
  assert.equal(deskQuestion({ ...a, aboutRequest: null }).issue, 'Tonight?');
  const keyed = askedQuestion({ title: 'Tonight', issue: 'Both are reviewed.', options: [{ key: 'a', text: 'No' }], order_commands: [{ command: DEPLOY }] });
  assert.equal(deskQuestion({ ...keyed, aboutRequest: null }).issue, 'Both are reviewed.');
  assert.ok(keyed.question.includes(DEPLOY), 'while the text the chat shows keeps them');

  const ask = (extra: object) => () => askedQuestion({ question: 'Tonight?', options: ['No'], order_commands: [{ command: DEPLOY }], ...extra });
  assert.doesNotThrow(ask({}), 'the premise: the same call without the fault is asked');
  assert.throws(ask({ order_commands: [] }), /give 1 to 10 commands/);
  assert.throws(ask({ order_commands: Array.from({ length: 11 }, (_, i) => ({ command: `run ${i}` })) }), /give 1 to 10 commands; this has 11/);
  assert.throws(ask({ order_commands: [{ command: DEPLOY }, { command: ` ${DEPLOY} ` }] }), /order_commands\[1\]: the same as an earlier one/);
  assert.throws(ask({ order_commands: [{ command: DEPLOY }, { command: '*', match: 'pattern' }] }), /order_commands\[1\]: A pattern must start with the program/);
  assert.throws(ask({ options: ['Confirm order: all'] }), /Ledung's own option/);
  assert.throws(ask({ order_command: { command: DEPLOY } }), /not both/);
  assert.throws(ask({ sign_off: true }), /^Error: order_commands goes on a question with only its own options/);
  assert.throws(ask({ options: undefined, decisions: [{ key: 'd1', title: 'Go?', options: [{ key: 'a', text: 'Yes' }, { key: 'b', text: 'No' }] }] }), /only its own options/);
});

test('#815: an answer names the commands it confirms; anything that only looks like it names none', () => {
  assert.equal(confirmAnswer(CONFIRM, [0, 1, 2], 3), CONFIRM);
  assert.equal(confirmAnswer(CONFIRM, [0, 2], 3), 'Confirm order: 1, 3 of 3');
  for (const places of [[0], [1, 2], [0, 1, 2]]) {
    for (const confirm of [CONFIRM, 'ok — Confirm order']) {
      assert.deepEqual(confirmedPlaces(confirmAnswer(confirm, places, 3), confirm, 3), places);
      assert.deepEqual(confirmedPlaces(`${confirmAnswer(confirm, places, 3)}\n\nNote: not before 2`, confirm, 3), places);
    }
  }
  for (const no of [null, '', 'Yes, all four', 'Confirm orders', 'Confirm order, but not 2', 'Confirm order: 4 of 3', 'Confirm order: 0 of 3', 'Confirm order: 1 of 4', 'Confirm order: 2, 1 of 3', 'Confirm order: 1, 1 of 3', 'Confirm order: 1, 2', 'Confirm order: none of 3', 'No. Confirm order']) {
    assert.deepEqual(confirmedPlaces(no, CONFIRM, 3), [], String(no));
  }
});

test('#815: one confirm puts every command in force in the manager that asked, with no session to carry it; each runs once, and nothing else does', async () => {
  const t = setup();
  t.store.createSession({ id: 'w0', project: 'p', runner: 'local', title: 'Worker 0', parentId: 'mgr', permissionMode: 'auto' });
  const manager = await t.hooksOf('mgr');
  const asked = askNight(t, null);
  assert.equal(await manager.decide(NIGHT[0]!, 'before'), null, 'asked is not confirmed');
  t.store.answerQuestion(asked.id, CONFIRM, 'user', null, false);
  t.orders.answered(t.store.getQuestion(asked.id)!, null);
  assert.deepEqual(t.store.ordersFromQuestion(asked.id).map((o) => [o.command, o.status, o.managerId, o.sessionId, o.until, o.words]), NIGHT.map((c) => [c, 'open', 'mgr', 'mgr', 'once', CONFIRM]));
  assert.ok(t.published.some((e) => e.type === 'orders' && e.orders.length === 4), 'the page shows them');
  // Told twice (a restart, a repeated event): still one order each.
  t.orders.answered(t.store.getQuestion(asked.id)!, null);
  assert.equal(t.orders.list().length, 4);
  for (const [i, command] of NIGHT.entries()) {
    assert.equal(await manager.decide(`${command} && rm -rf build`, `x${i}`), null);
    assert.equal(await manager.decide(command, `s${i}`, {}, { agent_id: 'a1' }), null, "a subagent's call is not covered");
    assert.equal(await manager.decide(command, `r${i}`), 'allow');
    assert.match((await manager.ran(`r${i}`))!, new RegExp(`under order #${i + 1}: Simon's own words, "Confirm order" \\(answer to question #${asked.id}`));
    assert.equal(await manager.decide(command, `again${i}`), null, 'once');
  }
  assert.equal(await manager.decide('scripts/deploy.sh --site four', 'other'), null);
  // Another manager and a session of this one have nothing from it.
  const second = askNight(t, CONFIRM);
  assert.equal(await (await t.hooksOf('mgr2')).decide(NIGHT[1]!, 'm2'), null);
  assert.equal(await (await t.hooksOf('w0')).decide(NIGHT[1]!, 'w'), null);
  assert.equal(await manager.decide(NIGHT[1]!, 'mine'), 'allow');
  // The page's Cancel order takes one back.
  t.orders.cancel(t.store.ordersFromQuestion(second.id)[2]!.id);
  assert.equal(await manager.decide(NIGHT[2]!, 'cancelled'), null);
  assert.equal(await manager.decide(NIGHT[3]!, 'kept'), 'allow');
});

test('#815: commands the person left out, and every answer but Ledung\'s own option from the person, allow nothing', async () => {
  const t = setup();
  const manager = await t.hooksOf('mgr');
  const some = askNight(t, confirmAnswer(CONFIRM, [0, 2], 4));
  assert.deepEqual(t.store.ordersFromQuestion(some.id).map((o) => o.command), [NIGHT[0], NIGHT[2]]);
  assert.equal(await manager.decide(NIGHT[1]!, 'a'), null);
  assert.equal(await manager.decide(NIGHT[2]!, 'b'), 'allow');
  const told = toldManager(t, some.id).context;
  assert.match(told, /Ledung put 2 orders in force from Simon's answer/);
  assert.match(told, /Order #1 allows exactly this command to run without a prompt, in you, once:\n\n```\nscripts\/publish\.sh --release 12\n```/);
  assert.match(told, /Simon left out 2 of the 4 commands shown: they are not allowed\./);

  for (const [answer, by] of [
    ['Yes, all four, when their reviews pass', {}], ['Not tonight', {}], ['Confirm order: 1, 9 of 4', {}],
    [CONFIRM, { answeredBy: 'mgr2' }], [CONFIRM, { forwarded: 99 }],
  ] as const) {
    const q = askNight(t, answer, undefined, by);
    assert.deepEqual(t.store.ordersFromQuestion(q.id), [], `${answer} ${JSON.stringify(by)}`);
  }
  assert.equal(await manager.decide(NIGHT[3]!, 'c'), null);
  // A confirm the manager wrote itself is not Ledung's.
  const own = t.store.createQuestion({ sessionId: 'mgr', question: '?', options: ['Yes'], addressedTo: 'user', details: { orderCommands: { confirm: 'Yes', list: [{ command: NIGHT[3]!, match: 'exact', until: 'once' }] } } });
  t.store.answerQuestion(own.id, 'Yes', 'user', null, false);
  t.orders.answered(t.store.getQuestion(own.id)!, null);
  assert.equal(await manager.decide(NIGHT[3]!, 'd'), null);
  // The same command, confirmed properly, runs.
  askNight(t, CONFIRM);
  assert.equal(await manager.decide(NIGHT[3]!, 'e'), 'allow');
});

test('#815: a yes in words allows nothing, and the manager is told so with the way to ask; a session is not', () => {
  const t = setup();
  const yes = t.answered('Yes, all four, when their reviews and trial runs pass');
  const told = toldManager(t, yes);
  assert.match(told.context, /puts no order in force: a yes in words lets no command past auto mode/);
  assert.match(told.context, /ask with ask_user's order_commands/);
  assert.match(told.userText, /Yes, all four, when their reviews and trial runs pass/);
  assert.doesNotMatch(told.userText, /order/, "Ledung's words are never the person's");
  // Confirmed, but the away time ended before the answer went in: said as it is, not as run or cancelled.
  t.goAway(['ordered']);
  const late = askNight(t, CONFIRM, [{ command: DEPLOY }]);
  t.away.end();
  assert.match(toldManager(t, late.id).context, /None of the commands Simon confirmed in question #\d+ is in force now: order #1 is waiting on Simon's word/);
  // The commands shown, but another option picked.
  assert.match(toldManager(t, askNight(t, 'Not tonight').id).context, /did not pick Ledung's "Confirm order", so none of the commands it showed is in force/);
  const session = buildDelivery('Simon', [t.store.getQuestion(yes)!], [], () => 'x', () => undefined, () => null);
  assert.match(session.context, /is Simon's own/);
  assert.doesNotMatch(session.context, /order_commands/);
});

test('#815: while the person is away the commands follow the rules for orders: "ordered", the merge floors, away_log, keep it?', async () => {
  const merge = 'gh pr merge 5 -R o/r --squash';
  const call = { tool: APPLY, arguments: SITE };
  // Confirmed before they left: runs with the kind off, as any order from before.
  const before = setup();
  askNight(before, CONFIRM);
  before.goAway(['merge']);
  assert.equal(await (await before.hooksOf('mgr')).decide(NIGHT[0]!, 'a'), 'allow');
  // Confirmed from the phone while away: only when away mode allows "ordered".
  for (const kind of [true, false]) {
    const t = setup();
    t.goAway(kind ? ['ordered'] : ['merge']);
    askNight(t, CONFIRM, [{ command: NIGHT[0]! }, { command: NIGHT[1]! }, { command: merge }, call]);
    const manager = await t.hooksOf('mgr');
    assert.equal(await manager.decide(NIGHT[0]!, 'a'), kind ? 'allow' : null);
    if (!kind) {
      assert.equal(t.store.getOrder(1)!.status, 'refused');
      continue;
    }
    await manager.ran('a');
    t.github.json = JSON.stringify({ state: 'OPEN', mergeable: 'CONFLICTING', statusCheckRollup: [] });
    assert.equal(await manager.decide(merge, 'm1'), null, 'a merge that conflicts is held');
    // With the link and head the floors ask for (issues #143, #144).
    t.github.json = JSON.stringify({ state: 'OPEN', mergeable: 'MERGEABLE', statusCheckRollup: [], url: 'https://github.com/o/r/pull/5', headRefOid: '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432' });
    assert.equal(await manager.decide(merge, 'm2'), 'allow');
    await manager.ran('m2');
    assert.equal(await manager.decideTool(APPLY, SITE, 'p'), null, 'an MCP call waits until they are back');
    const log = formatLog(t.away.log('mgr'), t.away.current(), 'Simon');
    assert.match(log, /ALLOWED · ordered[^\n]*\n?[^\n]*scripts\/publish\.sh --release 12/);
    assert.match(log, /Allowed by order #3/);
    t.away.end();
    const keep = t.store.listQuestions(100).filter((q) => q.details?.order).map((q) => q.details!.order!.orderId).sort();
    assert.deepEqual(keep, [2, 4], 'the two not done ask whether they stay');
  }
});

test('#815: a confirmed command can be handed to a session as the same order: one run wherever it runs; a start that fails leaves it the manager\'s', async () => {
  const t = setup();
  t.store.createSession({ id: 'w0', project: 'p', runner: 'local', title: 'Worker 0', parentId: 'mgr', permissionMode: 'auto' });
  const q = askNight(t, confirmAnswer(CONFIRM, [0, 1], 3), [{ command: NIGHT[0]! }, { command: NIGHT[1]!, until: 'done' }, { command: NIGHT[2]! }]).id;
  const manager = await t.hooksOf('mgr');
  const send = (command: string, extra: object = {}) => t.management.sendMessage('mgr', 'w0', 'Go.', { command, question: q, ...extra });
  t.starts.end = true;
  await assert.rejects(t.management.startSession('mgr', { task: 'Publish.', order: { command: NIGHT[0]!, question: q } }), /could not start/);
  assert.equal(t.store.getOrder(1)!.sessionId, 'mgr', 'still in force in the manager');
  assert.match(await send(NIGHT[0]!), /Order #1 recorded/);
  const worker = await t.hooksOf('w0');
  assert.equal(await worker.decide(NIGHT[0]!, 'a'), 'allow');
  await worker.ran('a');
  assert.equal(await manager.decide(NIGHT[0]!, 'b'), null, 'the one run is used');
  await assert.rejects(send(NIGHT[0]!), /has already confirmed order #1/);
  // How long it holds is what the person saw; what they left out or never saw is refused.
  await assert.rejects(send(NIGHT[1]!, { until: 'once' }), /confirmed order #2 as "until": "done"/);
  assert.match(await send(NIGHT[1]!), /Order #2 recorded/);
  assert.equal(t.store.getOrder(2)!.until, 'done');
  await assert.rejects(send(NIGHT[2]!), /the person did not confirm this command in question/);
  await assert.rejects(send(NIGHT[3]!), /did not show the person this command/);
  assert.equal(t.orders.list().length, 2);
});

test('#815: a single order_command, once confirmed, runs in the manager too, and can still go to a session', async () => {
  const t = setup();
  t.store.createSession({ id: 'w0', project: 'p', runner: 'local', title: 'Worker 0', parentId: 'mgr', permissionMode: 'auto' });
  const a = t.agreed(DEPLOY);
  t.orders.answered(t.store.getQuestion(a)!, null);
  assert.equal(await (await t.hooksOf('mgr')).decide(DEPLOY, 'a'), 'allow');
  const b = t.agreed(PUSH_MAIN);
  // The page said once, so the manager can't make it more.
  t.orders.answered(t.store.getQuestion(b)!, null);
  await assert.rejects(t.management.sendMessage('mgr', 'w0', 'Go.', { command: PUSH_MAIN, question: b, until: 'done' }), /confirmed order #2 as "until": "once"/);
  t.orders.answered(t.store.getQuestion(b)!, null);
  assert.match(await t.management.sendMessage('mgr', 'w0', 'Go.', { command: PUSH_MAIN, question: b }), /Order #2 recorded/);
  assert.equal(t.store.getOrder(2)!.until, 'once');
  assert.equal(await (await t.hooksOf('w0')).decide(PUSH_MAIN, 'b'), 'allow');
});

test('#815: a once-order still running does not hold up another that covers the same command', async () => {
  const t = setup();
  askNight(t, CONFIRM, [{ command: 'scripts/deploy.sh --site *', match: 'pattern' }, { command: NIGHT[1]! }]);
  const manager = await t.hooksOf('mgr');
  assert.equal(await manager.decide(NIGHT[1]!, 'a'), 'allow');
  assert.equal(t.store.getOrder(2)!.runs, 1, 'the exact order first, so the pattern is left for another');
  assert.equal(await manager.decide(NIGHT[2]!, 'b'), 'allow');
  assert.equal(await manager.decide(NIGHT[3]!, 'c'), null, 'both are running');
});

test('#815: on a question that shows commands only the ticks decide a merge, never the word "merge" in the note', async () => {
  // Code review of PR #821, Critical 1: the older rule for a merge the person said yes to read the same answer first.
  const MERGE = 'gh pr merge 5 -R o/r --squash';
  const NOTE = "\n\nNote: I'll merge PR 5 myself in the morning";
  const origin = { gitState: async () => ({ head: 'main', config: 'remote.origin.url https://github.com/o/r.git', refs: '' }) };
  const conflicting = JSON.stringify({ state: 'OPEN', mergeable: 'CONFLICTING', statusCheckRollup: [], url: 'https://github.com/o/r/pull/5', headRefOid: '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432' });
  const both = [{ command: DEPLOY }, { command: MERGE }];
  // The older rule reads only a question whose own words name the PR.
  const question = { question: 'Deploy, and merge PR 5?' };
  // The premise: an ordinary question's yes to the merge is still allowed here, so the refusals below are the ticks'.
  const plain = setup();
  const yes = plain.store.createQuestion({ sessionId: 'mgr', question: 'Merge PR 5?', options: null, addressedTo: 'user' });
  plain.store.answerQuestion(yes.id, 'Yes, merge it', 'user', null, false);
  assert.equal(await (await plain.hooksOf('mgr', origin)).decide(MERGE, 'p'), 'allow');

  for (const away of [false, true]) {
    const t = setup();
    if (away) t.goAway(['ordered']);
    t.github.json = conflicting;
    const manager = await t.hooksOf('mgr', origin);
    const left = askNight(t, `${confirmAnswer(CONFIRM, [0], 2)}${NOTE}`, both, question);
    assert.deepEqual(t.store.ordersFromQuestion(left.id).map((o) => o.command), [DEPLOY]);
    assert.equal(await manager.decide(MERGE, 'u'), null, `unticked, ${away ? 'away' : 'here'}`);
    assert.equal(await manager.decide(DEPLOY, 'd'), 'allow', 'the ticked one runs');
  }
  // Ticked, with the same note: away mode's floors still hold it, and what runs is the order.
  const t = setup();
  t.goAway(['ordered']);
  t.github.json = conflicting;
  const manager = await t.hooksOf('mgr', origin);
  askNight(t, `${CONFIRM}${NOTE}`, both, question);
  assert.equal(await manager.decide(MERGE, 'a'), null, 'a failing floor holds it');
  assert.match(t.store.getOrder(2)!.note!, /order #2/);
  t.github.json = conflicting.replace('CONFLICTING', 'MERGEABLE');
  assert.equal(await manager.decide(MERGE, 'b'), 'allow');
  assert.equal(t.store.getOrder(2)!.runs, 1);
  // The single order_command's question too.
  const one = setup();
  const a = one.agreed(MERGE, `Leave it${NOTE}`);
  one.store.database.prepare("UPDATE questions SET question = 'Merge PR 5? ' || question WHERE id = ?").run(a);
  assert.equal(await (await one.hooksOf('mgr', origin)).decide(MERGE, 'o'), null);
});

// Issue #822: Ledung's own questions name PRs and orders by number, and a note on their answer may say "merge".
const ORIGIN = { gitState: async () => ({ head: 'main', config: 'remote.origin.url https://github.com/o/r.git', refs: '' }) };
const prView = (mergeable: string) => JSON.stringify({ state: 'OPEN', mergeable, statusCheckRollup: [], url: 'https://github.com/o/r/pull/5', headRefOid: '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432' });
const MERGE_5 = 'gh pr merge 5 -R o/r --squash';
/** The premise: an ordinary question's yes to merging this PR lets the merge through here, so a refusal is not the setup's. */
async function plainYes(t: ReturnType<typeof setup>, pr: number, command: string): Promise<void> {
  const yes = t.store.createQuestion({ sessionId: 'mgr', question: `Merge PR ${pr}?`, options: null, addressedTo: 'user' });
  t.store.answerQuestion(yes.id, 'Yes, merge it', 'user', null, false);
  assert.equal(await (await t.hooksOf('mgr', ORIGIN)).decide(command, `plain-${pr}`), 'allow', "an ordinary question's yes");
}
/** An ordered merge of PR #5 held while away because it conflicts, and Ledung's "keep it?" question about it. */
async function heldMerge() {
  const t = setup();
  t.goAway(['ordered']);
  t.github.json = prView('CONFLICTING');
  await t.management.startSession('mgr', { task: 'Merge.', order: { command: MERGE_5, question: t.agreed(MERGE_5) } });
  const manager = await t.hooksOf('mgr', ORIGIN);
  assert.equal(await manager.decide(MERGE_5, 'held'), null);
  t.away.end();
  const keep = t.store.listQuestions(100).find((q) => q.details?.order)!;
  assert.match(keep.question, /PR #5/);
  const answer = (text: string) => {
    t.store.answerQuestion(keep.id, text, 'user', null, true);
    t.orders.answered(t.store.getQuestion(keep.id)!);
  };
  return { t, manager, answer };
}

test('#822: "Drop it" with a note that mentions merging the PR does not let the merge through', async () => {
  const { t, manager, answer } = await heldMerge();
  answer(`${DROP}\n\nNote: I'll merge PR 5 myself`);
  assert.equal(t.store.getOrder(1)!.status, 'dropped');
  assert.equal(await manager.decide(MERGE_5, 'after'), null);
  await plainYes(t, 5, MERGE_5);
});

test('#822: "Keep it" with such a note runs the merge as the order, under its floors, once', async () => {
  const { t, manager, answer } = await heldMerge();
  answer(`${KEEP}\n\nNote: merge PR 5 when it is green`);
  assert.equal(t.store.getOrder(1)!.status, 'open');
  t.goAway(['ordered']);
  assert.equal(await manager.decide(MERGE_5, 'k1'), null, 'the conflict still holds it');
  t.github.json = prView('MERGEABLE');
  assert.equal(await manager.decide(MERGE_5, 'k2'), 'allow');
  assert.match((await manager.ran('k2'))!, /under order #1/);
  assert.equal(t.store.getOrder(1)!.status, 'done');
  assert.equal(await manager.decide(MERGE_5, 'k3'), null, 'the order is used up, and the note is no second yes');
});

test("#822: Confirm order with such a note allows the order's command, not another merge; an order's number is no PR's", async () => {
  const t = setup();
  // Order #1 is a deploy; PR #1 only shares its number.
  t.typed('deploy the stats tonight');
  const at = new Date();
  const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  await t.management.startSession('mgr', { task: 'Deploy.', order: { command: DEPLOY, typed: { at: hhmm, words: 'deploy the stats tonight' } } as never });
  assert.match(t.confirmQ(1).question, /order #1/i);
  t.confirm(1, `${CONFIRM}\n\nNote: then merge the rest`);
  assert.equal(t.store.getOrder(1)!.status, 'open');
  const manager = await t.hooksOf('mgr', ORIGIN);
  const MERGE_1 = 'gh pr merge 1 -R o/r --squash';
  assert.equal(await manager.decide(MERGE_1, 'm'), null);
  assert.equal(await manager.decide(DEPLOY, 'd'), 'allow', 'the confirmed order runs');
  await plainYes(t, 1, MERGE_1);
});

test("#822: nor do the person's words on a permission request they deny, or on a workflow proposal", async () => {
  // As their pages send them: the reason typed to deny a request, and a review's Changes needed.
  for (const [answer, own] of [
    ["I'll merge PR 5 myself", { aboutRequest: 'req-1' }],
    ["Changes needed: I'll merge PR 5 myself", { details: { title: 'Change the flow for PR #5?', issue: 'It does.', flowProposal: 1 } }],
  ] as const) {
    const t = setup();
    const q = t.store.createQuestion({ sessionId: 'mgr', question: 'Allow this for PR #5?', options: null, addressedTo: 'user', ...own });
    t.store.answerQuestion(q.id, answer, 'user', null, true);
    assert.equal(await (await t.hooksOf('mgr', ORIGIN)).decide(MERGE_5, 'r'), null, Object.keys(own)[0]);
    await plainYes(t, 5, MERGE_5);
  }
});

test('#815: an answer given on the page while away belongs to that away time: held without "ordered", run with it', async () => {
  // Test review of PR #821, finding 1: through SessionManager.answerQuestion, the path a real answer takes.
  for (const ordered of [false, true]) {
    const store = new Store(openDatabase(':memory:'));
    const manager = refuseRealSignInStores(new SessionManager(parseConfig({ userName: 'Simon' }), store, () => {}));
    // Nothing runs here: resuming the session would start Claude Code.
    (manager as unknown as { resumeIfEnded(id: string): Promise<void> }).resumeIfEnded = async () => {};
    const info = store.createSession({ id: 'mgr', project: 'p', runner: 'local', title: 'Manager', parentId: null, permissionMode: 'auto', role: 'manager' });
    try {
      const away = manager.setAway('23:59', ordered ? ['ordered'] : ['merge']);
      const a = askedQuestion({ question: 'Tonight?', options: ['No'], order_commands: [{ command: DEPLOY }] });
      const q = store.createQuestion({ sessionId: 'mgr', question: a.question, options: a.options, addressedTo: 'user', details: a.details });
      await manager.answerQuestion(q.id, CONFIRM);
      const [order] = store.ordersFromQuestion(q.id);
      assert.equal(order!.awaySince, away.since);
      const session = new Session({
        info, store, publish: () => {}, userName: 'Simon', management: (manager as unknown as { management: Management }).management, away: manager.away, orders: manager.orders,
        runner: { cwd: '.', currentBranch: async () => null } as never, gate: { mayStart: () => true, started: () => {}, ended: () => {} },
      });
      (session as unknown as { q: unknown }).q = {};
      const pre = (await session.claudeOptions({ onLine: () => {}, onStderr: () => {} })).hooks!.PreToolUse![0]!.hooks[0]!;
      const out = await pre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: DEPLOY } } as never, 'a', { signal: new AbortController().signal }) as { hookSpecificOutput?: { permissionDecision?: string } };
      assert.equal(out.hookSpecificOutput?.permissionDecision === 'allow', ordered);
      assert.equal(store.getOrder(order!.id)!.status, ordered ? 'open' : 'refused');
    } finally {
      manager.away.stop();
    }
  }
});
