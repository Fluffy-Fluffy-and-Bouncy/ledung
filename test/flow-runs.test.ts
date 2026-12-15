// Workflow part 3a (docs/steps/workflow-follow.md): runs. The step logic (the counted outcome on its Nth time, the
// plain one otherwise, an ending), the run engine on Ledung's example flow with a real database, who may move a run,
// the tools only where a flow is followed, the manager's line, and a project rename taking its runs along.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { removeTemp } from './temp.ts';
import { localWorktreeHost, makeWorktree, removeWorktree } from '../src/sessions/run-worktrees.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { parseProject } from '../src/config.ts';
import { ProjectStore } from '../src/projects/store.ts';
import { flowInstructions, flowPlaces, FOLLOW_LINE, readFlows } from '../src/sessions/flow-files.ts';
import { decideStep, countBadge } from '../src/shared/flow-run.ts';
import { checkFlow, checkFlowCalls, parseFlow, uncheckedHints } from '../src/shared/flow-check.ts';
import { answerWord, FlowRuns, LATE_HEAD, lastReplyOf, WRITE_UP_MINUTES, type BlockSessionStart, type FlowRunsPorts } from '../src/sessions/flow-runs.ts';
import type { WorktreeHost } from '../src/sessions/run-worktrees.ts';
import { readCheck } from '../src/sessions/outcome-check.ts';
import { RunStore, runNumber } from '../src/sessions/run-store.ts';
import { ledungToolServer, type RunHandlers, type ToolHandlers } from '../src/sessions/tools.ts';
import type { SessionInfo } from '../src/shared/protocol.ts';
import { movingAnswer, requestAnswer } from '../src/shared/requests.ts';
import { optionAnswer } from '../src/shared/questions.ts';

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'flow-ledung');
const project = parseProject({ name: 'shop', runner: 'local', path: FIXTURE });

async function example() {
  const read = await readFlows(flowPlaces(project, undefined));
  assert.ok(read);
  return read;
}

test('part 3a: a step takes the counted outcome on its Nth time and the plain one otherwise', async () => {
  const main = (await example()).flows.get('main')!;
  const counts: Record<string, number> = {};
  const go = (word: string) => {
    const d = decideStep(main, 'code-review', word, counts);
    counts[word.trim().toLowerCase()] = d.n;
    return d.kind === 'move' ? d.to : `end ${d.word}`;
  };
  // Letter case and spaces at the ends aside, as the manager writes the word.
  assert.equal(go('Changes requested'), 'fix');
  assert.equal(go(' changes REQUESTED '), 'fix');
  assert.equal(go('Changes requested'), 'decide');
  // After the counted one, the plain one again (the counted outcome is taken once each time the count is reached).
  assert.equal(go('Changes requested'), 'fix');
  assert.equal(go('Approved'), 'functional-review');
  assert.throws(() => decideStep(main, 'code-review', 'Looks good', {}), /"Looks good" is not an outcome of "Code review"; its outcomes: "Approved" → Functional review/);
  // A block with no outcomes ends the flow with its title (#447); an outcome with "end" with its word.
  assert.deepEqual(decideStep(main, 'merge', 'done', {}), { kind: 'end', word: 'Merge + release', n: 1, outcome: null });
  const asset = decideStep(main, 'asset', 'rejected', {});
  assert.equal(asset.kind, 'end');
  assert.equal(asset.kind === 'end' && asset.word, 'Rejected');
  assert.equal(countBadge({ counts: { 'code-review': { 'changes requested': 2 } } }, 'code-review', { word: 'Changes requested', times: 3 }), 'Changes requested 2 of 3');
  assert.equal(countBadge({ counts: {} }, 'code-review', { word: 'Changes requested', times: 3 }), null);
});

test('part 3a: a counted word with no plain one says the flow has nothing for that time', async () => {
  const flow = { version: 1 as const, blocks: [{ id: 'a', kind: 'work' as const, title: 'A', outcomes: [{ word: 'Failed', times: 2, to: 'b' }] }, { id: 'b', kind: 'work' as const, title: 'B' }], overlays: [], frames: [] };
  assert.throws(() => decideStep(flow, 'a', 'Failed', {}), /only on its 2nd time, and this is its 1st/);
  assert.equal(decideStep(flow, 'a', 'Failed', { failed: 1 }).kind, 'move');
});

/** A run engine on the example flow with a real database, a manager and one of its sessions. */
async function engine(opts: { following?: boolean; flows?: Awaited<ReturnType<typeof example>>; host?: WorktreeHost | null; setup?: string } = {}) {
  const store = new Store(openDatabase(':memory:'));
  const flows = opts.flows ?? await example();
  const told: { id: string; text: string }[] = [];
  const changed: string[] = [];
  const mk = (id: string, role: 'manager' | 'session', title: string) => store.createSession({ id, project: 'shop', runner: 'local', title, parentId: null, permissionMode: 'default', role });
  mk('manager-1', 'manager', 'Manager: shop');
  mk('session-1', 'session', 'Helper');
  mk('session-2', 'session', 'Other');
  let clock = 1_000_000;
  const started: BlockSessionStart[] = [];
  const continued: { id: string; text: string }[] = [];
  const replies = new Map<string, string>();
  const withdrawn: number[] = [];
  const stopped: string[] = [];
  const archived: string[] = [];
  let made = 0;
  const ports: FlowRunsPorts = {
    runs: new RunStore(store.database),
    getSession: (id) => store.getSession(id),
    managerOf: () => 'manager-1',
    flows: async () => flows,
    following: () => opts.following ?? true,
    tell: (id, text) => told.push({ id, text }),
    changed: (p) => changed.push(p),
    startSession: async (b) => {
      started.push(b);
      const s = store.createSession({ id: `block-${++made}`, project: b.project, runner: 'local', title: b.title, parentId: b.coordinator, permissionMode: 'default', requestedModel: b.model ?? null, profile: b.profile ?? 'full', workDir: b.cwd ?? null });
      // Between turns, as a real session is once it has done its step.
      store.updateSession(s.id, { runBlock: b.runBlock, status: 'idle' });
      return store.getSession(s.id)!;
    },
    continueSession: async (id, text, runBlock) => {
      continued.push({ id, text });
      store.updateSession(id, { runBlock });
    },
    lastReply: (id) => replies.get(id) ?? '',
    ask: (a) => store.createQuestion({ sessionId: a.coordinator, question: a.question, options: a.options, addressedTo: 'user', details: a.details }),
    markDelivered: (id) => store.markDelivered([id]),
    withdraw: (id, reason) => {
      withdrawn.push(id);
      store.withdrawQuestion(id, reason);
    },
    stopSession: async (id, reason) => {
      stopped.push(id);
      store.updateSession(id, { status: 'ended', endReason: reason });
    },
    archiveSession: (id) => {
      archived.push(id);
      store.updateSession(id, { archivedAt: Date.now() });
    },
    waitsOnPerson: (id) => store.openQuestionCount(id) > 0,
    worktreeHost: () => opts.host ?? null,
    worktreeSetup: () => opts.setup,
    sessionsOf: (_p, run) => store.listSessions().filter((x) => x.runBlock?.run === run).map((x) => x.id),
    workingIn: (_p, folder) => store.listSessions().filter((x) => x.status !== 'ended' && x.workDir === folder).map((x) => x.title),
    tiers: () => ['Blocks a finished PR', 'Process'],
    userName: 'Simon',
    now: () => (clock += 1000),
  };
  /** The person answers a question, as the page's answer does. */
  const answer = async (id: number, text: string) => {
    store.answerQuestion(id, text, 'user');
    await runs.onAnswered(store.getQuestion(id)!);
  };
  const runs = new FlowRuns(ports);
  /** Ten minutes pass with no write-up, and Ledung's minute check runs (#291). */
  const late = async () => {
    clock += WRITE_UP_MINUTES * 60_000;
    await runs.overdue();
  };
  /** A session calls the real ask_user tool, as a manager writing up a person step does (#291). */
  const askUser = async (caller: string, input: Record<string, unknown>, attaching?: () => Promise<void>) => {
    const h: ToolHandlers = {
      userName: 'Simon', role: store.getSession(caller)!.role, asksWhom: 'Simon',
      // Fetching the sources it attaches, held open by a test that wants something to happen meanwhile.
      ...(attaching ? { attach: async () => { await attaching(); return []; } } : {}),
      ask: (question, options, _about, _request, details) => store.createQuestion({ sessionId: caller, question, options, addressedTo: 'user', details: details ?? null }),
      withdraw: () => '',
      runs: {
        step: (a) => runs.step(caller, a), status: (r) => runs.status(caller, r),
        writeUp: (a) => runs.writeUp(caller, a), writeUpAsked: (q) => runs.writeUpAsked(q),
      },
    };
    const tool = (ledungToolServer(h).instance as unknown as { _registeredTools: Record<string, { handler(i: unknown): Promise<{ content: { text: string }[]; isError?: boolean }> }> })._registeredTools.ask_user!;
    const r = await tool.handler(input);
    return { text: r.content[0]!.text, error: !!r.isError };
  };
  return { runs, ports, store, told, changed, started, continued, replies, withdrawn, stopped, archived, answer, late, askUser };
}

test('part 3a: a run started by the manager moves through the example flow, the 3rd "Changes requested" taking the counted outcome', async () => {
  const { runs, ports, changed } = await engine();
  const started = await runs.start('manager-1', { title: 'Fix the cart total', ref: '#142' });
  assert.match(started, /^Started run-1 "Fix the cart total" \(#142\) in the flow "Ledung's own process"\. At "Issue" \(issue\): your own step\.\n\nThe brief \(briefs\/issue\.md\):/);
  assert.match(started, /"Ready" → Build; "Needs an asset" → Make the asset/);
  assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'Ready' }), /goes to "Build"\. At "Build" \(build\): Ledung started session "Build: Fix the cart total" \(block-1\) with model opus, profile full\. Ledung tells you when it finishes a turn\./);
  await runs.step('manager-1', { run: 'run-1', outcome: 'PR opened', note: 'PR #143' });
  for (const round of [1, 2]) {
    assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'Changes requested' }), /goes to "Fix"/, `round ${round}`);
    assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'Fixed', block: 'fix' }), /goes to "Code review"/);
  }
  const third = await runs.step('manager-1', { run: 'run-1', outcome: 'changes requested' });
  assert.match(third, /Recorded "Changes requested" for "Code review" \(its 3rd time\): run-1 "Fix the cart total" \(#142\) goes to "Person decides"\. At "Person decides" \(decide\), a person's step: Simon decides\. Ledung has asked nothing/);
  const run = ports.runs.get('run-1')!;
  // Taken its last counted time, the word's count starts again (review of 3a).
  assert.deepEqual(run.counts['code-review'], { 'changes requested': 0 });
  assert.deepEqual(run.counts.fix, { fixed: 2 });
  assert.equal(run.at, 'decide');
  assert.equal(run.history.length, 7);
  assert.deepEqual({ ...run.history[1], at: 0 }, { block: 'build', word: 'PR opened', n: 1, to: 'code-review', by: 'manager "Manager: shop"', at: 0, note: 'PR #143' });
  assert.ok(changed.length >= 8 && changed.every((p) => p === 'shop'));
  // The person sends it back; the next three rounds go as the first three did: the limit holds every time round.
  await runs.step('manager-1', { run: 'run-1', outcome: 'Fix again' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Fixed' });
  for (const round of [4, 5]) {
    assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'Changes requested' }), /goes to "Fix"/, `round ${round}`);
    await runs.step('manager-1', { run: 'run-1', outcome: 'Fixed' });
  }
  assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'Changes requested' }), /\(its 3rd time\): .* goes to "Person decides"/);
  // On to the end: the block with no outcomes ends the run with its title.
  await runs.step('manager-1', { run: 'run-1', outcome: 'Go on' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Accepted' });
  assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'Merged' }), /has ended: "Merge \+ release"/);
  const ended = ports.runs.get('run-1')!;
  assert.equal(ended.state, 'ended');
  assert.equal(ended.ending, 'Merge + release');
  assert.equal(ended.at, null);
  await assert.rejects(runs.step('manager-1', { run: 'run-1', outcome: 'Accepted' }), /has ended \(Merge \+ release\)/);
});

test('part 3a: nothing is recorded for a word the block lacks, or a report on a block the run has left', async () => {
  const { runs, ports } = await engine();
  await runs.start('manager-1', { title: 'One' });
  await assert.rejects(runs.step('manager-1', { run: 'run-1', outcome: 'Shipped' }), /"Shipped" is not an outcome of "Issue".*Nothing was recorded\./);
  await assert.rejects(runs.step('manager-1', { run: 'run-1', outcome: 'Ready', block: 'build' }), /is at "Issue" \(issue\), not "build": nothing was recorded/);
  assert.equal(ports.runs.get('run-1')!.history.length, 0);
  // By its title too.
  assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'Ready', block: 'Issue' }), /goes to "Build"/);
});

test('part 3a: any session may start a run and coordinates it; the manager may move it too, another session may not', async () => {
  const { runs, ports } = await engine();
  assert.match(await runs.start('session-1', { title: 'Asset only', flow: 'Asset' }), /in the flow "Asset"/);
  const run = ports.runs.get('run-1')!;
  assert.equal(run.coordinator, 'session-1');
  assert.equal(run.flow, 'asset');
  await assert.rejects(runs.step('session-2', { run: 'run-1', outcome: 'Done' }), /coordinated by session "Helper", not by you/);
  await runs.step('manager-1', { run: 'run-1', outcome: 'Done' });
  await assert.rejects(runs.start('manager-1', { title: 'x', flow: 'nope' }), /There is no flow "nope"; the project's flows: main \("Ledung's own process"\), asset \("Asset"\)/);
  assert.match(await runs.step('session-1', { run: 'run-1', outcome: 'dropped by Simon', stop: true }), /is stopped at "Review the asset": dropped by Simon/);
  assert.equal(ports.runs.get('run-1')!.state, 'stopped');
  const status = await runs.status('manager-1');
  assert.match(status, /- run-1 "Asset only", flow "Asset": stopped \(dropped by Simon\)/);
  assert.match(await runs.status('manager-1', 'run-1'), /Counts: Produce: "done" ×1\.\nSessions: Produce: block-1\.\nHistory:\n- .* Produce: "Done" by manager "Manager: shop" → Review the asset\n- .* Review the asset: "stopped" by session "Helper" → end/);
});

test('part 3a: a run needs a title; a removed project stops its open runs', async () => {
  const { runs, ports } = await engine();
  await assert.rejects(runs.start('manager-1', { title: '  ' }), /Give the run a title/);
  await runs.start('manager-1', { title: 'Open one' });
  await runs.start('manager-1', { title: 'Ended one', flow: 'asset' });
  await runs.step('manager-1', { run: 'run-2', outcome: 'x', stop: true });
  runs.stopProject('shop', 'the project "shop" was removed');
  assert.deepEqual(ports.runs.list('shop').map((r) => [r.id, r.state, r.ending]), [['run-1', 'stopped', 'the project "shop" was removed'], ['run-2', 'stopped', 'x']]);
});

test('part 3a: following switched off, the tools say so and no run starts', async () => {
  const { runs, ports } = await engine({ following: false });
  await assert.rejects(runs.start('manager-1', { title: 'x' }), /Following the workflow is switched off for shop/);
  assert.equal(ports.runs.list('shop').length, 0);
});

test('part 3a: run ids are Ledung\'s own numbers', () => {
  assert.equal(runNumber('run-12'), 12);
  assert.equal(runNumber('12'), 12);
  assert.equal(runNumber('RUN-3 '), 3);
  assert.equal(runNumber('build'), null);
});

const toolNames = (h: ToolHandlers) => Object.keys((ledungToolServer(h).instance as unknown as { _registeredTools: Record<string, unknown> })._registeredTools);

test('part 3a: the run tools exist only for a session given them, with short descriptions', () => {
  const base: ToolHandlers = { userName: 'Simon', role: 'session', asksWhom: 'Simon', ask: () => { throw new Error('not called'); }, withdraw: () => '' };
  assert.deepEqual(toolNames(base).filter((t) => t.startsWith('flow_')), []);
  const runs: RunHandlers = { start: async () => 'started', step: async () => 'stepped', status: async () => 'status' };
  assert.deepEqual(toolNames({ ...base, runs }).filter((t) => t.startsWith('flow_')), ['flow_start', 'flow_step', 'flow_status']);
  // Only a manager routes work in; another session starts a run when the person asks it.
  const described = (role: 'manager' | 'session') => (ledungToolServer({ ...base, role, runs }).instance as unknown as { _registeredTools: Record<string, { description?: string }> })._registeredTools.flow_start!.description!;
  assert.match(described('session'), /only when Simon asks you to run the workflow/);
  assert.match(described('manager'), /when you route work in, or Simon asks to run the workflow/);
  const tools = (ledungToolServer({ ...base, runs }).instance as unknown as { _registeredTools: Record<string, { description?: string }> })._registeredTools;
  for (const t of ['flow_start', 'flow_step', 'flow_status']) assert.ok(tools[t]!.description!.length < 260, `${t} is short`);
});

test("part 3a: the manager's line names the run tools only when Ledung follows the flow", async () => {
  const places = flowPlaces(project, undefined);
  const plain = (await flowInstructions(places))!;
  const following = (await flowInstructions(places, true))!;
  assert.ok(!plain.includes('flow_start'));
  assert.equal(following, `${plain} ${FOLLOW_LINE}`);
  assert.ok(FOLLOW_LINE.length < 240);
});

test('part 3a: a project renamed takes its runs along', () => {
  const store = new Store(openDatabase(':memory:'));
  const projects = new ProjectStore(store.database);
  projects.add(project);
  const runs = new RunStore(store.database);
  runs.create({ project: 'shop', title: 'x', ref: null, flow: 'main', at: 'issue', coordinator: 'm', parent: null, now: 1 });
  projects.rename('shop', 'store');
  assert.equal(runs.list('shop').length, 0);
  assert.equal(runs.list('store').length, 1);
});

test('part 3a: a session remembers the run and block it serves', () => {
  const store = new Store(openDatabase(':memory:'));
  const s = store.createSession({ id: 's1', project: 'shop', runner: 'local', title: 'Build', parentId: null, permissionMode: 'default' });
  assert.equal(s.runBlock, null);
  store.updateSession('s1', { runBlock: { run: 'run-1', block: 'build' } });
  assert.deepEqual((store.getSession('s1') as SessionInfo).runBlock, { run: 'run-1', block: 'build' });
});

test('part 3b: blocks act: Build gets a new session with its settings, Fix continues it, the person answers move the run', async () => {
  const { runs, ports, store, told, started, continued, replies, withdrawn, answer, askUser } = await engine();
  await runs.start('manager-1', { title: 'Fix the cart total', ref: '#142' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Ready', note: 'The total adds VAT twice.' });
  // Build: a new session under the coordinator, with the block's model, its brief, sub-steps, the handoff and the words.
  assert.equal(started.length, 1);
  const build = started[0]!;
  assert.deepEqual({ ...build, task: '' }, { project: 'shop', coordinator: 'manager-1', title: 'Build: Fix the cart total', task: '', model: 'opus', profile: undefined, runBlock: { run: 'run-1', block: 'build', runTitle: 'Fix the cart total', blockTitle: 'Build', flow: 'main' } });
  assert.match(build.task, /^You run "Build" \(block build\) of run-1 "Fix the cart total" \(#142\), in the flow "Ledung's own process"\. .*manager "Manager: shop" coordinates the run\./);
  assert.match(build.task, /The brief \(briefs\/builder\.md\):\n\n/);
  assert.match(build.task, /Start these subagents, in order:\n- Self-review \(check, when done, model sonnet, brief briefs\/reviewer\.md in [^)]+[\\/]\.ledung[\\/]workflow\): "No findings" → done, "Findings" → owner, "Findings" \(3rd time\) → report/);
  assert.match(build.task, /What "Issue" handed on:\n\nThe total adds VAT twice\./);
  assert.match(build.task, /end your report with how it went, one of: "PR opened"\./);
  assert.deepEqual(store.getSession('block-1')!.runBlock, { run: 'run-1', block: 'build', runTitle: 'Fix the cart total', blockTitle: 'Build', flow: 'main' });
  // The session's last reply is the handoff when the coordinator gives no note.
  replies.set('block-1', 'PR #143 is open.');
  await runs.step('manager-1', { run: 'run-1', outcome: 'PR opened' });
  assert.equal(started[1]!.title, 'Code review: Fix the cart total');
  assert.match(started[1]!.task, /What "Build" handed on:\n\nPR #143 is open\./);
  // Fix continues Build's session: the same session gets the step, and the run notes it.
  assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'Changes requested', note: 'Round the total.' }), /Ledung gave it to session "Build: Fix the cart total" \(block-1\), which ran "Build"/);
  assert.equal(continued.length, 1);
  assert.equal(continued[0]!.id, 'block-1');
  assert.match(continued[0]!.text, /^You run "Fix" \(block fix\) of run-1/);
  assert.deepEqual(store.getSession('block-1')!.runBlock, { run: 'run-1', block: 'fix', runTitle: 'Fix the cart total', blockTitle: 'Fix', flow: 'main' });
  assert.equal(ports.runs.get('run-1')!.sessions.fix, 'block-1');
  // Back to Code review: a new-session block starts a session each time it is reached.
  await runs.step('manager-1', { run: 'run-1', outcome: 'Fixed' });
  assert.equal(started.length, 3);
  // The 3rd "Changes requested" hands "Person decides" to the manager (#351): nothing is asked until it asks.
  await runs.step('manager-1', { run: 'run-1', outcome: 'Changes requested' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Fixed' });
  const third = await runs.step('manager-1', { run: 'run-1', outcome: 'Changes requested' });
  assert.match(third, /Ledung has asked nothing: write the question yourself and ask it now with ask_user, giving run "run-1" and block "decide"/);
  assert.equal(store.listQuestions().length, 0);
  // The manager asks it, giving a PR tier: the step's tier wins (#351), as a question step is no finished PR.
  const asked = await askUser('manager-1', {
    run: 'run-1', block: 'decide', tier: 'Blocks a finished PR', refs: ['#142'], title: 'Code review: go on or fix again?', issue: 'Three rounds.',
    options: [{ key: 'a', text: '**Go on**', outcome: 'Go on' }, { key: 'b', text: '**Fix again**', outcome: 'Fix again' }],
  });
  assert.equal(asked.error, false, asked.text);
  const q = store.getQuestion(1)!;
  assert.equal(q.addressedTo, 'user');
  assert.equal(q.sessionId, 'manager-1');
  assert.deepEqual(q.details!.run, { run: 'run-1', block: 'decide', runTitle: 'Fix the cart total', blockTitle: 'Person decides', flow: 'main', writeUp: true });
  assert.deepEqual(q.details!.refs, ['#142']);
  assert.equal(q.details!.tier, 'Process');
  assert.equal(ports.runs.get('run-1')!.state, 'waiting');
  assert.equal(ports.runs.get('run-1')!.question, 1);
  // Simon answers: the run moves by itself, the coordinator is told, and the answer isn't delivered again as a plain one.
  await answer(1, 'a — Go on');
  let run = ports.runs.get('run-1')!;
  assert.equal(run.at, 'functional-review');
  assert.equal(run.history.at(-1)!.by, 'Simon');
  assert.ok(store.getQuestion(1)!.deliveredAt);
  assert.match(told.at(-1)!.text, /^Ledung: Simon answered "Person decides" of run-1 "Fix the cart total" \(#142\) \(question #1\): a — Go on\n\nRecorded "Go on" .* goes to "Functional review"\. At "Functional review" \(functional-review\), a person's step: Simon decides\. Ledung has asked nothing/);
  // The functional review is a review page, under the first tier; "Changes needed:" takes the "Changes needed" outcome, the note handed on.
  assert.equal((await askUser('manager-1', { run: 'run-1', block: 'functional-review', tier: 'Process', title: 'Sign off the cart total', review: { solving: 'The total.', done: 'Rounded.' } })).error, false);
  const review = store.getQuestion(2)!;
  assert.equal(review.details!.tier, 'Blocks a finished PR');
  await answer(2, 'Changes needed: the total is still off by a cent.');
  run = ports.runs.get('run-1')!;
  assert.equal(run.at, 'fix');
  assert.equal(run.history.at(-1)!.note, 'the total is still off by a cent.');
  assert.match(continued.at(-1)!.text, /What "Functional review" handed on:\n\nthe total is still off by a cent\./);
  // The manager reports a person block itself (the person's word in chat): the open question is withdrawn.
  await runs.step('manager-1', { run: 'run-1', outcome: 'Fixed' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Approved' });
  await askUser('manager-1', { run: 'run-1', block: 'functional-review', title: 'Sign off again', review: { solving: 'The total.', done: 'Rounded to the cent.' } });
  const open = ports.runs.get('run-1')!.question!;
  await runs.step('manager-1', { run: 'run-1', outcome: 'Accepted' });
  assert.deepEqual(withdrawn, [open]);
  assert.equal(store.getQuestion(open)!.status, 'withdrawn');
  // No lock (#1183), but the person reads why their question went (final review of part 3, finding 5).
  assert.match(store.getQuestion(open)!.withdrawnReason!, /manager "Manager: shop" reported "Accepted" for "Functional review" of run-1 instead of waiting for your answer/);
  assert.equal(ports.runs.get('run-1')!.at, 'merge');
});

test(`part 3b: a Run flow block runs its flow as a child run; the way that ends is the block's outcome`, async () => {
  const { runs, ports, store, started, answer, told, late } = await engine();
  await runs.start('manager-1', { title: 'New logo' });
  const at = await runs.step('manager-1', { run: 'run-1', outcome: 'Needs an asset' });
  assert.match(at, /At "Make the asset" \(asset\): Ledung started run-2 in the flow "Asset" for it, and run-1 waits; the way run-2 ends is "Make the asset"'s outcome\.\n\nrun-2: At "Produce" \(produce\): Ledung started session "Produce: New logo"/);
  assert.equal(started[0]!.model, 'sonnet');
  const child = ports.runs.get('run-2')!;
  assert.deepEqual(child.parent, { run: 'run-1', block: 'asset' });
  assert.equal(child.coordinator, 'manager-1');
  assert.equal(ports.runs.get('run-1')!.state, 'waiting');
  await runs.step('manager-1', { run: 'run-2', outcome: 'Done', note: 'logo.svg' });
  // The asset review has no "Accepted": Accepted takes its first outcome, Ready, which ends the child; the parent goes on.
  // Asked by Ledung's own card here, no write-up having come (#351).
  await late();
  const q = ports.runs.get('run-2')!.question!;
  await answer(q, 'Accepted.');
  assert.equal(ports.runs.get('run-2')!.state, 'ended');
  assert.equal(ports.runs.get('run-2')!.ending, 'Ready');
  const parent = ports.runs.get('run-1')!;
  assert.equal(parent.at, 'build');
  assert.equal(parent.state, 'running');
  assert.equal(parent.history.at(-1)!.by, 'the flow "Asset" (run-2)');
  assert.equal(parent.history.at(-1)!.word, 'Ready');
  assert.match(told.at(-1)!.text, /run-2 "New logo" has ended: "Ready"\. Its sessions: 1 archived\. It was run by "Make the asset" of run-1 "New logo": Recorded "Ready" for "Make the asset": run-1 "New logo" goes to "Build"\. At "Build" \(build\): Ledung started session/);
  assert.equal(store.getSession('block-2')!.title, 'Build: New logo');
});

test('part 3b: an answer that is none of the words is left for the coordinator; a session coordinator hears of block turns', async () => {
  const { runs, ports, answer, told, late } = await engine();
  await runs.start('session-1', { title: 'Decide', flow: 'asset' });
  await runs.step('session-1', { run: 'run-1', outcome: 'Done' });
  await late();
  const q = ports.runs.get('run-1')!.question!;
  await answer(q, 'Let me think about the colours first');
  assert.equal(ports.runs.get('run-1')!.at, 'review');
  assert.equal(ports.runs.get('run-1')!.question, null);
  assert.match(told.at(-1)!.text, /with an answer that is none of its outcomes: read it and report the outcome with flow_step/);
  assert.equal(told.at(-1)!.id, 'session-1');
  // The produce session's turn: its coordinator is a session, not its manager, so Ledung tells it.
  await runs.step('session-1', { run: 'run-1', outcome: 'Changes needed' });
  const s = ports.runs.get('run-1')!.sessions.produce!;
  runs.onSessionTurn(s, 'Done: logo-2.svg');
  assert.equal(told.at(-1)!.id, 'session-1');
  assert.match(told.at(-1)!.text, /^Ledung: session "Produce: Decide" \(block-\d\), which runs "produce" of run-1 "Decide", finished a turn\. Its last reply began:\n\nDone: logo-2\.svg/);
});

test(`part 3b: the words a person's answer gives`, () => {
  const review = { id: 'r', kind: 'person' as const, title: 'R', ask: 'review' as const, outcomes: [{ word: 'Accepted', to: 'm' }, { word: 'Changes needed', to: 'f' }] };
  assert.equal(answerWord(review, 'Accepted.'), 'Accepted');
  assert.equal(answerWord(review, 'Accepted.\n\nNice.'), 'Accepted');
  assert.equal(answerWord(review, 'Changes needed: the colour'), 'Changes needed');
  const other = { ...review, outcomes: [{ word: 'Ready', end: true as const }, { word: 'Rejected', end: true as const }] };
  assert.equal(answerWord(other, 'Accepted.'), 'Ready');
  assert.equal(answerWord(other, 'Changes needed: x'), 'Rejected');
  const question = { id: 'q', kind: 'person' as const, title: 'Q', ask: 'question' as const, outcomes: [{ word: 'Go on', to: 'a' }, { word: 'Go on later', to: 'b' }, { word: 'Fix again', to: 'c' }] };
  assert.equal(answerWord(question, 'go on.'), 'Go on');
  // Only the word itself: more than that is the coordinator's to read (review of 3b).
  assert.equal(answerWord(question, 'Go on later, after lunch'), null);
  assert.equal(answerWord(question, 'go on later!'), 'Go on later');
  assert.equal(answerWord(question, 'Gone'), null);
  assert.equal(answerWord(question, 'Accepted.'), null);
});

// --- #291: Settings → Questions at a workflow step. Ledung's card (the default) is every test above; the manager's
// full write-up is chosen in the tests below. ------------------------------------------------------------------------

/** A run of the example flow taken to "Person decides" (decide), Code review's last reply its handoff. */
async function toDecide(e: Awaited<ReturnType<typeof engine>>): Promise<string> {
  await e.runs.start('manager-1', { title: 'Fix the cart total', ref: '#142' });
  for (const w of ['Ready', 'PR opened', 'Changes requested', 'Fixed', 'Changes requested', 'Fixed']) await e.runs.step('manager-1', { run: 'run-1', outcome: w });
  e.replies.set(e.ports.runs.get('run-1')!.sessions['code-review']!, 'Two findings still open: rounding, and the VAT line.');
  return e.runs.step('manager-1', { run: 'run-1', outcome: 'Changes requested' });
}

test('#351: a person step asks nothing until the manager does, nor the minute check before 10 minutes; a stored #291 setting is ignored', async () => {
  const e = await engine();
  // A Ledung that had chosen "card" under the old setting (#291): the value stays in its data and means nothing now.
  e.store.setMeta('step-questions', 'card');
  const third = await toDecide(e);
  assert.match(third, /a person's step: Simon decides\. Ledung has asked nothing/);
  assert.equal(e.ports.runs.get('run-1')!.question, null);
  assert.equal(e.ports.runs.get('run-1')!.state, 'waiting');
  // Before the 10 minutes, the minute check asks nothing.
  await e.runs.overdue();
  assert.equal(e.store.listQuestions().length, 0);
  const asked = await e.askUser('manager-1', { run: 'run-1', block: 'decide', tier: 'Process', issue: 'Why.', options: ['Go on (recommended)', 'Fix again'] });
  assert.equal(asked.error, false, asked.text);
  assert.equal(e.ports.runs.get('run-1')!.question, 1);
  // No late card on top of it.
  await e.late();
  assert.equal(e.store.listQuestions().length, 1);
  await e.answer(1, 'Fix again');
  assert.equal(e.ports.runs.get('run-1')!.at, 'fix');
});

test("#351: the step says the tier: a question's fallback goes under the second tier with its words and no brief; a block's own tier wins", async () => {
  const e = await engine();
  await toDecide(e);
  await e.late();
  const card = e.store.getQuestion(e.ports.runs.get('run-1')!.question!)!;
  assert.equal(card.details!.tier, 'Process');
  assert.deepEqual(card.options, ['Go on', 'Fix again']);
  assert.match(card.details!.issue!, /^\*\*The manager gave no write-up for this step\.\*\* Ledung wrote this card/);
  assert.match(card.details!.issue!, /"Code review" handed on:\n\nTwo findings still open: rounding, and the VAT line\./);
  // The brief is there for the manager, and never on Ledung's card.
  assert.match((await (await example()).text('briefs/decide.md')) ?? '', /Two review rounds ended without a pass/);
  assert.doesNotMatch(JSON.stringify(card), /Two review rounds ended without a pass|briefs\/decide/);
  // A person block naming its tier, in any case: the manager is told it, and it is the tier whatever the manager gives.
  const flows = await phases();
  const named = parseFlow(JSON.stringify({ ...PHASES, blocks: PHASES.blocks.map((b) => (b.id === 'owner' ? { ...b, tier: 'blocks a finished pr' } : b)) }));
  assert.deepEqual(named.problems, []);
  flows.flows.set('main', named.flow!);
  const f = await engine({ flows });
  await f.runs.start('manager-1', { title: 'Speed up the cart' });
  for (const w of ['Pushed', 'Green', 'Approved']) await f.runs.step('manager-1', { run: 'run-1', outcome: w });
  assert.match(await f.runs.step('manager-1', { run: 'run-2', outcome: 'Polished' }), /It is filed under the tier "Blocks a finished PR", the step's/);
  const asked = await f.askUser('manager-1', { run: 'run-1', block: 'owner', tier: 'Process', issue: 'Ship?', options: ['Ship it', 'Not yet'] });
  assert.equal(asked.error, false, asked.text);
  assert.equal(f.store.getQuestion(f.ports.runs.get('run-1')!.question!)!.details!.tier, 'Blocks a finished PR');
});

test('#291/#351 write-up: Ledung hands the step to the manager, which asks it as written; the answer moves the run (a question and a review)', async () => {
  const e = await engine();
  const { runs, ports, store, told, continued, answer, askUser } = e;
  // Reaching "Person decides": no question; the manager is told how to ask, with the words its answer must lead to,
  // what a write-up holds, the handoff, and the brief for itself.
  const third = await toDecide(e);
  assert.match(third, /At "Person decides" \(decide\), a person's step: Simon decides\. Ledung has asked nothing: write the question yourself and ask it now with ask_user, giving run "run-1" and block "decide"\. Simon's answer then moves the run by itself/);
  assert.match(third, /each option's outcome one of the block's words: "Go on" → Functional review; "Fix again" → Fix\./);
  assert.match(third, /It is filed under the tier "Process", the step's/);
  // Ledung's own quality floor (#351, point 5): self-contained, plain words, evidence where it helps, nothing meant for the manager.
  assert.match(third, /in plain words: self-contained .*what was done, the evidence .*attach files or sources where they help.*the options with their cost, your recommendation as an opinion, and other sessions' views.*Nothing meant for you goes in it/);
  assert.match(third, /If you have not asked within 10 minutes, Ledung asks Simon its own short card instead, headed as Ledung's/);
  assert.match(third, /"Code review" handed on:\n\nTwo findings still open: rounding, and the VAT line\./);
  assert.match(third, /For you, not for Simon: The brief \(briefs\/decide\.md\):\n\n# Person decides\n\nTwo review rounds ended without a pass\./);
  assert.equal(store.listQuestions().length, 0);
  assert.equal(ports.runs.get('run-1')!.state, 'waiting');
  assert.equal(ports.runs.get('run-1')!.question, null);
  const write = {
    run: 'run-1', block: 'decide', tier: 'Blocks a finished PR', refs: ['#142'], title: 'Cart total: a 4th review round, or on?',
    issue: 'The cart adds VAT twice (#142). Three review rounds ended with rounding still open.',
    evidence: 'npm run check: 0. Reviewer round 3: two findings.',
    options: [
      { key: 'a', text: '**Go on** to your sign-off: rounding is filed apart.', cost: 'none now', outcome: 'go on' },
      { key: 'b', text: '**Fix again**: one more round on rounding.', cost: 'about 30 min', outcome: 'Fix again' },
    ],
    opinions: [{ who: 'Manager', pick: 'a', why: 'Rounding is a separate bug.' }, { who: 'Code reviewer', pick: 'b', why: 'It is in the same function.' }],
  };
  const asked = await askUser('manager-1', write);
  assert.equal(asked.error, false, asked.text);
  assert.match(asked.text, /^Question #1, "Person decides" of run-1, is recorded and has gone to Simon\. .*Simon's answer moves the run by itself/);
  const q = store.getQuestion(1)!;
  assert.equal(q.sessionId, 'manager-1');
  assert.equal(q.details!.issue, write.issue);
  assert.equal(q.details!.evidence, write.evidence);
  // Stored in blocks (#509): the options and opinions are the question's own decision's.
  assert.equal(q.details!.options, undefined);
  assert.deepEqual(q.details!.decisions!.map((x) => x.key), ['']);
  assert.deepEqual(q.details!.decisions![0]!.opinions, write.opinions);
  // Each outcome in the flow's own spelling; the brief (process text, present in the reply above) nowhere on the question.
  assert.deepEqual(q.details!.decisions![0]!.options.map((o) => [o.key, o.outcome]), [['a', 'Go on'], ['b', 'Fix again']]);
  assert.doesNotMatch(JSON.stringify(q), /Two review rounds ended without a pass/);
  assert.deepEqual(q.details!.run, { run: 'run-1', block: 'decide', runTitle: 'Fix the cart total', blockTitle: 'Person decides', flow: 'main', writeUp: true });
  assert.equal(ports.runs.get('run-1')!.question, 1);
  // Asked once: a second write-up of the same step is refused.
  assert.match((await askUser('manager-1', write)).text, /"Person decides" of run-1 "Fix the cart total" \(#142\) is already asked, as question #1/);
  // Simon picks an option and adds a note: the run moves by itself, the coordinator is told, and the answer isn't
  // delivered again as a plain one.
  await answer(1, 'a — Go on\n\nNote: file the rounding.');
  let run = ports.runs.get('run-1')!;
  assert.equal(run.at, 'functional-review');
  assert.equal(run.history.at(-1)!.word, 'Go on');
  assert.equal(run.history.at(-1)!.by, 'Simon');
  assert.ok(store.getQuestion(1)!.deliveredAt);
  assert.match(told.at(-1)!.text, /^Ledung: Simon answered "Person decides" of run-1 "Fix the cart total" \(#142\) \(question #1\): a — Go on\n\nNote: file the rounding\.\n\nRecorded "Go on" .* goes to "Functional review"\. At "Functional review" \(functional-review\), a person's step: Simon decides\. Ledung has asked nothing/);
  assert.match(told.at(-1)!.text, /Ask it as a review .*"Accepted\." takes "Accepted", "Changes needed: …" takes "Changes needed"\./);
  // The functional review is a review: a question there is refused, a review asked as written; "Changes needed:" takes
  // the "Changes needed" outcome, the note handed on.
  assert.match((await askUser('manager-1', { ...write, block: 'functional-review' })).text, /"Functional review" is a review step: add a sign-off \(review, .* or sign_off: true\)/);
  const signOff = await askUser('manager-1', {
    run: 'run-1', block: 'Functional review', tier: 'Blocks a finished PR', title: 'Cart total',
    review: { solving: 'The cart added VAT twice.', done: 'VAT is added once; rounding filed as #150.' },
  });
  assert.match(signOff.text, /^Review #2, "Functional review" of run-1/);
  const review = store.getQuestion(2)!;
  assert.equal(review.details!.review!.solving, 'The cart added VAT twice.');
  assert.equal(review.details!.run!.block, 'functional-review');
  await answer(2, 'Changes needed: the total is still off by a cent.');
  run = ports.runs.get('run-1')!;
  assert.equal(run.at, 'fix');
  assert.equal(run.history.at(-1)!.note, 'the total is still off by a cent.');
  assert.match(continued.at(-1)!.text, /What "Functional review" handed on:\n\nthe total is still off by a cent\./);
});

test(`#291 write-up: an option leads to its outcome, with or without the page's note; "Other" text stays the coordinator's; the card answers as before`, () => {
  const question = { id: 'q', kind: 'person' as const, title: 'Q', ask: 'question' as const, outcomes: [{ word: 'Merge', end: true as const }, { word: 'Fix', to: 'f' }] };
  const options = [
    { key: 'a', text: '**Merge now**: the PR is green.', outcome: 'Merge' },
    { key: 'b', text: '**Hold it** for one more round.', outcome: 'Fix' },
  ];
  assert.equal(answerWord(question, 'a — Merge now', options), 'Merge');
  assert.equal(answerWord(question, 'b — Hold it\n\nNote: the colour first.', options), 'Fix');
  // Typed text that is no button: none, even when it names an option.
  assert.equal(answerWord(question, 'a — Merge now, but after lunch', options), null);
  assert.equal(answerWord(question, 'Hold it', options), null);
  // A write-up with plain labels (no option objects): the word, marked recommended or with a note.
  assert.equal(answerWord(question, 'Merge (recommended)', []), 'Merge');
  assert.equal(answerWord(question, 'Fix\n\nNote: rounding.', []), 'Fix');
  // Ledung's card (no write-up): exactly as before #291, the word alone.
  assert.equal(answerWord(question, 'a — Merge now'), null);
  assert.equal(answerWord(question, 'Fix\n\nNote: rounding.'), null);
  assert.equal(answerWord(question, 'Fix'), 'Fix');
});

test('#291 write-up: ask_user at a person step is refused for a wrong run, block or outcome, with the valid ones named', async () => {
  const { runs, ports, store, askUser } = await engine();
  await runs.start('manager-1', { title: 'Cart', ref: '#142' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Ready' });
  const base = { tier: 'Process', issue: 'Why.', options: [{ key: 'a', text: '**On**', outcome: 'Go on' }, { key: 'b', text: '**Again**', outcome: 'Fix again' }] };
  // The run is at Build, no person's step.
  assert.match((await askUser('manager-1', { ...base, run: 'run-1', block: 'decide' })).text, /run-1 "Cart" \(#142\) is at "Build", which is no person's step waiting for a write-up\. No run of yours waits for a write-up now\. Nothing was asked\./);
  for (const w of ['PR opened', 'Changes requested', 'Fixed', 'Changes requested', 'Fixed', 'Changes requested']) await runs.step('manager-1', { run: 'run-1', outcome: w });
  assert.equal(ports.runs.get('run-1')!.at, 'decide');
  const refused = async (input: Record<string, unknown>, why: RegExp) => {
    const r = await askUser('manager-1', { ...base, ...input });
    assert.equal(r.error, true, r.text);
    assert.match(r.text, why);
  };
  await refused({ run: 'run-9', block: 'decide' }, /There is no run "run-9" in your project; flow_status lists them\. Runs waiting for your write-up: run-1 at block "decide"\. Nothing was asked\./);
  await refused({ run: 'run-1', block: 'merge' }, /is at "Person decides" \(block decide\), not "merge"\. Nothing was asked\./);
  await refused({ run: 'run-1' }, /Give both run and block/);
  await refused({ run: 'run-1', block: 'decide', options: [{ key: 'a', text: '**On**', outcome: 'Ship it' }, { key: 'b', text: '**Again**', outcome: 'Fix again' }] },
    /Option "a" leads to "Ship it", which is no outcome of "Person decides": .*The block's outcomes: "Go on" → Functional review; "Fix again" → Fix\. Nothing was asked\./);
  await refused({ run: 'run-1', block: 'decide', options: [{ key: 'a', text: '**On**' }, { key: 'b', text: '**Again**', outcome: 'Fix again' }] }, /Option "a" has no outcome/);
  await refused({ run: 'run-1', block: 'decide', options: ['Go on', 'Later'] }, /Option 2, "Later", is not one of the block's outcome words/);
  await refused({ run: 'run-1', block: 'decide', options: undefined }, /Give options, each leading to one of the block's outcomes/);
  await refused({ run: 'run-1', block: 'decide', review: { solving: 's', done: 'd' }, options: undefined, issue: undefined, title: 'T' }, /"Person decides" is a question step: one decision moves the run, so leave out the sign-off/);
  // Another session is not its coordinator.
  assert.match((await askUser('session-2', { ...base, run: 'run-1', block: 'decide' })).text, /run-1 "Cart" \(#142\) is coordinated by manager "Manager: shop", not by you\./);
  // An outcome without a run is refused, so a manager never thinks an ordinary question moves a run.
  assert.match((await askUser('manager-1', base)).text, /An option's outcome goes with run and block/);
  assert.equal(store.listQuestions().length, 0);
  assert.equal(ports.runs.get('run-1')!.question, null);
  // Plain labels that are the block's words are taken as they are.
  const plain = await askUser('manager-1', { run: 'run-1', block: 'decide', tier: 'Process', issue: 'Why.', options: ['Go on (recommended)', 'Fix again'] });
  assert.equal(plain.error, false, plain.text);
  assert.deepEqual(store.getQuestion(1)!.options, ['Go on (recommended)', 'Fix again']);
});

test('#291 write-up: none within 10 minutes: Ledung asks its own card, headed so, without the brief, linked to the run', async () => {
  const { runs, ports, store, told, answer, late, askUser } = await engine();
  await runs.start('manager-1', { title: 'Logo', ref: '#7', flow: 'asset' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Done', note: 'logo.svg is in the PR.' });
  // Before the 10 minutes: nothing.
  await runs.overdue();
  assert.equal(store.listQuestions().length, 0);
  await late();
  const run = ports.runs.get('run-1')!;
  assert.equal(run.state, 'waiting');
  const card = store.getQuestion(run.question!)!;
  assert.equal(card.addressedTo, 'user');
  assert.equal(card.sessionId, 'manager-1');
  assert.equal(card.details!.title, `${LATE_HEAD}: Review the asset, Logo`);
  assert.match(card.details!.review!.solving, /^\*\*The manager gave no write-up for this step\.\*\* Ledung wrote this card from the run alone/);
  assert.equal(card.details!.review!.done, 'Produce: logo.svg is in the PR.');
  // A review's fallback is a review, under the first tier (#351).
  assert.equal(card.details!.tier, 'Blocks a finished PR');
  assert.equal(card.options, null);
  assert.deepEqual(card.details!.run, { run: 'run-1', block: 'review', runTitle: 'Logo', blockTitle: 'Review the asset', flow: 'asset' });
  assert.deepEqual(card.details!.refs, ['#7']);
  // Linked as a write-up is; the coordinator told, and its own write-up now refused.
  assert.match(told.at(-1)!.text, /^Ledung: no write-up came for "Review the asset" of run-1 "Logo" \(#7\) within 10 minutes, so Ledung asked Simon its own card, review #1\./);
  assert.match((await askUser('manager-1', { run: 'run-1', block: 'review', tier: 'Process', title: 'T', review: { solving: 's', done: 'd' } })).text, /already asked, as question #1/);
  // Only once: a later minute asks nothing more.
  await late();
  assert.equal(store.listQuestions().length, 1);
  await answer(card.id, 'Accepted.');
  assert.equal(ports.runs.get('run-1')!.state, 'ended');
});

test('#291 write-up: the late card leaves the block brief out, and a write-up linked while the check reads the flow keeps its place', async () => {
  const e = await engine();
  await e.runs.start('manager-1', { title: 'Cart' });
  for (const w of ['Ready', 'PR opened', 'Approved']) await e.runs.step('manager-1', { run: 'run-1', outcome: w });
  assert.equal(e.ports.runs.get('run-1')!.at, 'functional-review');
  await e.late();
  // The brief is really there, and not on Ledung's card.
  assert.match((await (await example()).text('briefs/functional-review.md')) ?? '', /The person's own sign-off/);
  const card = e.store.getQuestion(e.ports.runs.get('run-1')!.question!)!;
  assert.match(card.details!.title!, /^The manager gave no write-up for this step: Functional review, Cart$/);
  assert.doesNotMatch(JSON.stringify(card), /The person's own sign-off/);
  // A second run: the manager's write-up is linked while the minute check waits for the flow files (self-check, 4).
  await e.runs.start('manager-1', { title: 'Cart 2' });
  for (const w of ['Ready', 'PR opened', 'Approved']) await e.runs.step('manager-1', { run: 'run-2', outcome: w });
  const reading = e.ports.flows;
  let release!: () => void;
  let first = true;
  // Only the minute check's read waits; the write-up's own read of the flow goes through.
  e.ports.flows = async (p) => {
    if (first) {
      first = false;
      await new Promise<void>((r) => { release = r; });
    }
    return reading(p);
  };
  const checking = e.late();
  await new Promise((r) => setImmediate(r));
  const asked = await e.askUser('manager-1', { run: 'run-2', block: 'functional-review', tier: 'Process', title: 'Cart 2', review: { solving: 's', done: 'd' } });
  assert.equal(asked.error, false, asked.text);
  const mine = e.ports.runs.get('run-2')!.question!;
  release();
  await checking;
  assert.equal(e.ports.runs.get('run-2')!.question, mine);
  assert.equal(e.store.listQuestions().filter((q) => q.details?.run?.run === 'run-2').length, 1);
  // The other way round: the late card lands while the write-up fetches its sources; the write-up is withdrawn and its
  // asker told, and the run keeps the card.
  await e.runs.start('manager-1', { title: 'Cart 3' });
  for (const w of ['Ready', 'PR opened', 'Approved']) await e.runs.step('manager-1', { run: 'run-3', outcome: w });
  let open!: () => void;
  const fetched = new Promise<void>((r) => { open = r; });
  const writing = e.askUser('manager-1', { run: 'run-3', block: 'functional-review', tier: 'Process', title: 'Cart 3', review: { solving: 's', done: 'd' }, sources: [{ question: 1 }] }, () => fetched);
  await new Promise((r) => setImmediate(r));
  await e.late();
  const card3 = e.ports.runs.get('run-3')!.question!;
  assert.match(e.store.getQuestion(card3)!.details!.title!, /^The manager gave no write-up for this step/);
  open();
  const late3 = await writing;
  assert.equal(late3.error, true);
  assert.match(late3.text, /^run-3 "Cart 3" moved on while question #\d+ was being asked, so it is withdrawn/);
  const theirs = e.store.listQuestions().find((q) => q.details?.run?.run === 'run-3' && q.id !== card3)!;
  assert.equal(theirs.status, 'withdrawn');
  assert.equal(e.ports.runs.get('run-3')!.question, card3);
});

test('#291 write-up: an answer that is none of its outcomes goes to the manager, and the run waits', async () => {
  const e = await engine();
  await toDecide(e);
  const asked = await e.askUser('manager-1', { run: 'run-1', block: 'decide', tier: 'Process', issue: 'Why.', options: [{ key: 'a', text: '**On**', outcome: 'Go on' }, { key: 'b', text: '**Again**', outcome: 'Fix again' }] });
  assert.equal(asked.error, false, asked.text);
  // Typed "Other" text (a button press moving the run is the "Ledung hands the step" test's).
  await e.answer(1, 'Let me look at the rounding first');
  const run = e.ports.runs.get('run-1')!;
  assert.deepEqual([run.at, run.state, run.question], ['decide', 'running', null]);
  assert.equal(e.told.at(-1)!.id, 'manager-1');
  assert.match(e.told.at(-1)!.text, /with an answer that is none of its outcomes: read it and report the outcome with flow_step\..*\n\nThe answer:\n\nLet me look at the rounding first$/s);
  await e.runs.step('manager-1', { run: 'run-1', outcome: 'Go on' });
  assert.equal(e.ports.runs.get('run-1')!.at, 'functional-review');
});

test(`part 3b: a session's last reply is its last text of its own, not a subagent's`, () => {
  const m = (id: number, data: unknown) => ({ id, sessionId: 's', at: id, kind: 'sdk' as const, data });
  const reply = lastReplyOf([
    m(1, { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'First.' }] } }),
    m(2, { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'PR #143 is open.' }, { type: 'tool_use', name: 'x' }] } }),
    m(3, { type: 'assistant', parent_tool_use_id: 'tool-1', message: { content: [{ type: 'text', text: 'A subagent.' }] } }),
  ] as never);
  assert.equal(reply, 'PR #143 is open.');
});

test('part 3b review: the answer is delivered at once, only in the run note; a withdrawn person question goes back to the coordinator', async () => {
  const { runs, ports, store, answer, told, askUser, late } = await engine();
  await runs.start('manager-1', { title: 'Logo', flow: 'asset' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Done' });
  await askUser('manager-1', { run: 'run-1', block: 'review', title: 'The logo', review: { solving: 'A logo.', done: 'logo.svg' } });
  const q = ports.runs.get('run-1')!.question!;
  store.answerQuestion(q, 'Accepted.', 'user');
  const moving = runs.onAnswered(store.getQuestion(q)!);
  // Before the run has moved, the plain answer is already out of the coordinator's way.
  assert.deepEqual(store.undeliveredAnswers('manager-1'), []);
  await moving;
  assert.equal(ports.runs.get('run-1')!.state, 'ended');
  // An answer none of the words is still said in full in the note, as it no longer arrives on its own.
  await runs.start('manager-1', { title: 'Logo 2', flow: 'asset' });
  await runs.step('manager-1', { run: 'run-2', outcome: 'Done' });
  await late();
  await answer(ports.runs.get('run-2')!.question!, 'Make it bluer first');
  assert.match(told.at(-1)!.text, /The answer:\n\nMake it bluer first$/);
  // Withdrawn on the page: the run is running again and its coordinator told.
  await runs.step('manager-1', { run: 'run-2', outcome: 'Changes needed' });
  await runs.step('manager-1', { run: 'run-2', outcome: 'Done' });
  await late();
  const again = store.getQuestion(ports.runs.get('run-2')!.question!)!;
  store.withdrawQuestion(again.id, 'Withdrawn by Simon.');
  runs.onWithdrawn(store.getQuestion(again.id)!);
  assert.equal(ports.runs.get('run-2')!.state, 'running');
  assert.equal(ports.runs.get('run-2')!.question, null);
  assert.match(told.at(-1)!.text, /Simon withdrew question #\d+, "review" of run-2 "Logo 2": report that block's outcome yourself with flow_step/);
});

test('part 3b review: a session that could not start is said; a block reached again stops its earlier session', async () => {
  const { runs, ports, stopped } = await engine();
  const failing = ports.startSession;
  ports.startSession = async () => { throw new Error('the session could not start: no Claude Code.'); };
  await runs.start('manager-1', { title: 'One' });
  assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'Ready' }), /At "Build" \(build\), but Ledung could not do it: the session could not start: no Claude Code\. Do the step yourself, or stop the run\./);
  ports.startSession = failing;
  await runs.start('manager-1', { title: 'Two' });
  await runs.step('manager-1', { run: 'run-2', outcome: 'Ready' });
  await runs.step('manager-1', { run: 'run-2', outcome: 'PR opened' });
  const firstReview = ports.runs.get('run-2')!.sessions['code-review']!;
  await runs.step('manager-1', { run: 'run-2', outcome: 'Changes requested' });
  await runs.step('manager-1', { run: 'run-2', outcome: 'Fixed' });
  // A new reviewer for the second round; the first one is stopped, and Build's session (continued by Fix) is not.
  assert.deepEqual(stopped, [firstReview]);
  assert.notEqual(ports.runs.get('run-2')!.sessions['code-review'], firstReview);
});

test('part 3b review: stopping a run stops its child runs; a child stopped leaves its parent said to be waiting', async () => {
  const { runs, ports } = await engine();
  await runs.start('manager-1', { title: 'Logo' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Needs an asset' });
  assert.match(await runs.step('manager-1', { run: 'run-2', outcome: 'gave up', stop: true }), /run-1 "Logo" still waits at "asset" for it: report that block's outcome with flow_step, or stop it\./);
  await runs.step('manager-1', { run: 'run-1', outcome: 'Needs an asset', stop: true });
  await runs.start('manager-1', { title: 'Logo 2' });
  await runs.step('manager-1', { run: 'run-3', outcome: 'Needs an asset' });
  await runs.step('manager-1', { run: 'run-3', outcome: 'dropped', stop: true });
  assert.equal(ports.runs.get('run-4')!.state, 'stopped');
  assert.equal(ports.runs.get('run-4')!.ending, 'run-3, which it ran for, was stopped');
});

test('part 3b review: a person block answered with its word alone passes on what it was handed', async () => {
  const { runs, ports, replies, answer, told, late } = await engine();
  await runs.start('manager-1', { title: 'Cart' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Ready' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'PR opened' });
  replies.set(ports.runs.get('run-1')!.sessions['code-review']!, 'Approved: PR #143 reads well.');
  await runs.step('manager-1', { run: 'run-1', outcome: 'Approved' });
  await late();
  await answer(ports.runs.get('run-1')!.question!, 'Accepted.');
  assert.equal(ports.runs.get('run-1')!.at, 'merge');
  assert.match(told.at(-1)!.text, /At "Merge \+ release" \(merge\): your own step\.\n\n"Code review" handed on:\n\nApproved: PR #143 reads well\./);
});

// --- Part 3d: the four format additions, each drawn (the format and its checks), checked and followed. -----------------

/** A test flow with all four: a sign-off by the owner, a wait for CI, four reviewers at once, a phase in the caller's session. */
const PHASES = {
  version: 1, title: 'Phases', start: 'build',
  blocks: [
    { id: 'build', kind: 'work', title: 'Build', runs: 'new-session', model: 'sonnet', outcomes: [{ word: 'Pushed', to: 'ci' }] },
    { id: 'ci', kind: 'wait', title: 'CI', brief: 'briefs/ci.md', outcomes: [{ word: 'Green', to: 'review' }, { word: 'Red', to: 'build' }, { word: 'Red', times: 3, to: 'owner' }] },
    { id: 'review', kind: 'check', title: 'Review', runs: 'new-session', parallel: true, substeps: [
      { id: 'sec', kind: 'check', title: 'Security', when: 'start' }, { id: 'perf', kind: 'check', title: 'Speed', when: 'start' },
    ], outcomes: [{ word: 'Approved', to: 'polish' }] },
    { id: 'polish', kind: 'flow', title: 'Polish', flow: 'polish', session: 'caller', outcomes: [{ word: 'Polished', to: 'owner' }] },
    { id: 'owner', kind: 'person', title: 'Owner signs off', ask: 'question', person: 'the owner', outcomes: [{ word: 'Ship it', end: true }, { word: 'Not yet', to: 'build' }] },
  ],
};
const POLISH = {
  version: 1, title: 'Polish',
  blocks: [{ id: 'tidy', kind: 'work', title: 'Tidy', runs: 'new-session', outcomes: [{ word: 'Polished', end: true }] }],
};

test('part 3d: the format: person, a wait block, parallel sub-steps and a Run flow block in the caller\'s session read and pass the checks', () => {
  const parsed = parseFlow(JSON.stringify(PHASES));
  assert.deepEqual(parsed.problems, []);
  const flow = parsed.flow!;
  assert.equal(flow.blocks[1]!.kind, 'wait');
  assert.equal(flow.blocks[2]!.parallel, true);
  assert.equal(flow.blocks[3]!.session, 'caller');
  assert.equal(flow.blocks[4]!.person, 'the owner');
  const problems = checkFlow(flow, () => true);
  assert.deepEqual(problems.filter((p) => !p.hint), []);
  const calls = checkFlowCalls(new Map([['main', flow], ['polish', parseFlow(JSON.stringify(POLISH)).flow!]]));
  assert.deepEqual(calls.get('main'), []);
});

test('part 3d: the checks: each field only where it means something', () => {
  const bad = parseFlow(JSON.stringify({
    version: 1,
    blocks: [
      { id: 'a', kind: 'work', title: 'A', runs: 'manager', person: 'the owner', tier: 'Process', session: 'caller', parallel: true, outcomes: [{ word: 'Go', to: 'w' }] },
      { id: 'w', kind: 'wait', title: 'W', runs: 'manager', model: 'opus', outcomes: [{ word: 'Done', to: 'f' }] },
      { id: 'f', kind: 'flow', title: 'F', flow: 'main', parallel: true },
      { id: 'one', kind: 'work', title: 'One', runs: 'manager', parallel: true, substeps: [{ id: 's', kind: 'check', title: 'S' }] },
    ],
  })).flow!;
  const said = checkFlow(bad, () => true).map((p) => `${p.at}${p.hint ? ' (hint)' : ''}`);
  for (const at of ['blocks.a.person', 'blocks.a.tier', 'blocks.a.session', 'blocks.a.parallel', 'blocks.w.runs', 'blocks.w.model', 'blocks.f.parallel', 'blocks.one.parallel (hint)']) {
    assert.ok(said.includes(at), `${at} in ${said.join(', ')}`);
  }
  // A field of the wrong shape is said and the flow doesn't read.
  assert.match(parseFlow(JSON.stringify({ version: 1, blocks: [{ id: 'f', kind: 'flow', title: 'F', flow: 'x', session: 'own' }] })).problems[0]!.message, /is "caller"/);
});

async function phases() {
  const main = parseFlow(JSON.stringify(PHASES)).flow!;
  const polish = parseFlow(JSON.stringify(POLISH)).flow!;
  return {
    folder: '/work/.ledung/workflow', flows: new Map([['main', main], ['polish', polish]]), titles: new Map([['main', 'Phases'], ['polish', 'Polish']]),
    text: async (f: string) => (f === 'briefs/ci.md' ? 'Wait for the CI run on the PR.' : null),
  };
}

test('part 3d: followed: a wait waits, sub-steps at once, the caller\'s session goes on in the called flow, the owner\'s call is said', async () => {
  const { runs, ports, store, started, continued, answer, late } = await engine({ flows: await phases() });
  await runs.start('manager-1', { title: 'Speed up the cart' });
  assert.equal(started[0]!.title, 'Build: Speed up the cart');
  // The wait: the run waits there, with what it waits for, until the coordinator reports how it came out.
  const waiting = await runs.step('manager-1', { run: 'run-1', outcome: 'Pushed', note: 'PR #7' });
  assert.match(waiting, /At "CI" \(ci\), a wait: run-1 waits there \(the workflow page shows how long\) until you report how it came out\.\n\n"Build" handed on:\n\nPR #7\n\nThe brief \(briefs\/ci\.md\):\n\nWait for the CI run on the PR\./);
  assert.equal(ports.runs.get('run-1')!.state, 'waiting');
  // Counted at a wait like anywhere: red goes back to Build.
  await runs.step('manager-1', { run: 'run-1', outcome: 'Red' });
  assert.equal(ports.runs.get('run-1')!.state, 'running');
  await runs.step('manager-1', { run: 'run-1', outcome: 'Pushed' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Green' });
  // Parallel sub-steps: the review session starts them all at once and merges the results.
  assert.match(started.at(-1)!.task, /Start these subagents all at once, in parallel, and merge their results into one report:\n- Security \(check, when start\)\n- Speed \(check, when start\)/);
  const builder = ports.runs.get('run-1')!.sessions.build!;
  // The Run flow block hands the caller's session to Polish, whose Tidy continues it: the latest work step's (Build's),
  // never the reviewer's (review of 3d).
  const polish = await runs.step('manager-1', { run: 'run-1', outcome: 'Approved' });
  assert.match(polish, new RegExp(`It goes on in the caller's session ${builder}\\.\\n\\nrun-2: At "Tidy" \\(tidy\\): Ledung gave it to session "Build: Speed up the cart" \\(${builder}\\), the caller's session this flow was handed`));
  assert.equal(continued.at(-1)!.id, builder);
  assert.equal(ports.runs.get('run-2')!.sessions.tidy, builder);
  assert.match(await runs.status('manager-1', 'run-2'), new RegExp(`Sessions: handed by its caller: ${builder}; Tidy: ${builder}\\.`));
  const before = started.length;
  // Polish ends; the owner is asked, the question saying whose call it is.
  const owner = await runs.step('manager-1', { run: 'run-2', outcome: 'Polished' });
  assert.equal(started.length, before);
  assert.match(owner, /a person's step: Simon decides\. It is the owner's call; Simon is asked all the same\./);
  await late();
  const q = store.getQuestion(ports.runs.get('run-1')!.question!)!;
  assert.equal(q.details!.run!.person, 'the owner');
  assert.match(q.details!.issue!, /It is the owner's call\./);
  await answer(q.id, 'Ship it');
  assert.equal(ports.runs.get('run-1')!.state, 'ended');
  assert.equal(ports.runs.get('run-1')!.ending, 'Ship it');
});

test('#291: a run waiting at a wait or a Run flow block gets no late card; one at a person step does', async () => {
  // Test review of PR #294, finding 1: those runs wait with no question too.
  const { runs, ports, store, late } = await engine({ flows: await phases() });
  await runs.start('manager-1', { title: 'Speed up the cart' });
  // At the CI wait, more than 10 minutes.
  await runs.step('manager-1', { run: 'run-1', outcome: 'Pushed' });
  assert.deepEqual([ports.runs.get('run-1')!.at, ports.runs.get('run-1')!.state], ['ci', 'waiting']);
  await late();
  assert.equal(store.listQuestions().length, 0, 'a wait');
  assert.equal(ports.runs.get('run-1')!.question, null);
  // At Polish, a Run flow block, waiting for its child run, more than 10 minutes.
  for (const w of ['Green', 'Approved']) await runs.step('manager-1', { run: 'run-1', outcome: w });
  assert.deepEqual([ports.runs.get('run-1')!.at, ports.runs.get('run-1')!.state], ['polish', 'waiting']);
  await late();
  assert.equal(store.listQuestions().length, 0, 'a Run flow block');
  assert.equal(ports.runs.get('run-1')!.question, null);
  // The person step after it: the same check asks its card.
  await runs.step('manager-1', { run: 'run-2', outcome: 'Polished' });
  assert.equal(ports.runs.get('run-1')!.at, 'owner');
  assert.equal(store.listQuestions().length, 0);
  await late();
  assert.equal(store.listQuestions().length, 1);
  assert.equal(ports.runs.get('run-1')!.question, store.listQuestions()[0]!.id);
});

test('part 3c review: the page gets every open run and only the latest others', () => {
  const store = new Store(openDatabase(':memory:'));
  const runs = new RunStore(store.database);
  for (let i = 0; i < 40; i++) {
    const r = runs.create({ project: 'shop', title: `done ${i}`, ref: null, flow: 'main', at: 'issue', coordinator: 'm', parent: null, now: i });
    runs.update(r.id, { state: 'ended', ending: 'x' }, 100 + i);
  }
  runs.create({ project: 'shop', title: 'open 1', ref: null, flow: 'main', at: 'issue', coordinator: 'm', parent: null, now: 1 });
  runs.create({ project: 'shop', title: 'open 2', ref: null, flow: 'main', at: 'issue', coordinator: 'm', parent: null, now: 2 });
  const page = runs.forPage('shop');
  assert.equal(page.length, 32);
  assert.deepEqual(page.filter((r) => r.state === 'running').map((r) => r.title).sort(), ['open 1', 'open 2']);
  assert.ok(page.some((r) => r.title === 'done 39') && !page.some((r) => r.title === 'done 0'));
});

test(`part 3d review: a check in a flow handed the caller's session starts its own; a session a child run uses is never stopped`, async () => {
  const main = parseFlow(JSON.stringify({
    version: 1, start: 'build',
    blocks: [
      { id: 'build', kind: 'work', title: 'Build', runs: 'new-session', outcomes: [{ word: 'Done', to: 'phase' }] },
      { id: 'phase', kind: 'flow', title: 'Phase', flow: 'loop', session: 'caller', outcomes: [{ word: 'Ok', to: 'build' }] },
    ],
  })).flow!;
  const loop = parseFlow(JSON.stringify({
    version: 1,
    blocks: [
      { id: 'tidy', kind: 'work', title: 'Tidy', runs: 'new-session', outcomes: [{ word: 'Done', to: 'review' }] },
      { id: 'review', kind: 'check', title: 'Review', runs: 'new-session', outcomes: [{ word: 'Ok', end: true }] },
    ],
  })).flow!;
  const { runs, ports, started, stopped } = await engine({ flows: { folder: '/w', flows: new Map([['main', main], ['loop', loop]]), titles: new Map([['main', 'Main'], ['loop', 'Loop']]), text: async () => null } });
  await runs.start('manager-1', { title: 'Cart' });
  const builder = ports.runs.get('run-1')!.sessions.build!;
  await runs.step('manager-1', { run: 'run-1', outcome: 'Done' });
  assert.equal(ports.runs.get('run-2')!.sessions.tidy, builder);
  // The check in the called flow is a new session of its own, not the builder's.
  await runs.step('manager-1', { run: 'run-2', outcome: 'Done' });
  assert.equal(started.length, 2);
  assert.notEqual(ports.runs.get('run-2')!.sessions.review, builder);
  // The coordinator reports the Run flow block itself while the child is open, and Build is reached again: the
  // builder's session, which the open child was handed, is not stopped.
  await runs.step('manager-1', { run: 'run-1', outcome: 'Ok' });
  assert.equal(ports.runs.get('run-1')!.at, 'build');
  assert.ok(!stopped.includes(builder));
});

// --- Part 3f (docs/steps/workflow-fit.md, Simon 2026-11-03, question #1593) ----------------------------------------------

/** A flow for 3f: Build (new session) → Review (one at a time) → Fix (continues Build, compacted first) → done. */
const F3 = {
  version: 1, title: 'Small', limit: 2,
  blocks: [
    { id: 'build', kind: 'work', title: 'Build', runs: 'new-session', outcomes: [{ word: 'Done', to: 'review' }] },
    { id: 'review', kind: 'check', title: 'Review', runs: 'new-session', limit: 1, outcomes: [{ word: 'Merged', end: true }, { word: 'Rejected', end: true }, { word: 'Changes', to: 'fix' }, { word: 'Changes', times: 3, to: 'fix-person' }] },
    { id: 'fix-person', kind: 'person', title: 'Decide', ask: 'question', outcomes: [{ word: 'Fix', to: 'fix' }, { word: 'Drop', end: true }] },
    { id: 'fix', kind: 'work', title: 'Fix', runs: 'continue', continues: 'build', context: 'compact', outcomes: [{ word: 'Fixed', to: 'review' }] },
  ],
};
const flowsOf3 = (raw: Record<string, unknown>) => {
  const flow = parseFlow(JSON.stringify(raw)).flow!;
  return { folder: '/w', flows: new Map([['main', flow]]), titles: new Map([['main', flow.title ?? 'main']]), text: async () => null };
};

test('part 3f: the format: worktree, limit, tidy and oneRunPerRef on a flow, limit and context on a block, checked', () => {
  const ok = parseFlow(JSON.stringify({ ...F3, worktree: { base: 'main', branch: 'run/{id}-{ref}', remove: { on: ['Merged'] } }, tidy: { sessions: 'stop', on: ['Merged', 'Stopped'] }, oneRunPerRef: false }));
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(checkFlow(ok.flow!, () => true).filter((p) => !p.hint), []);
  const bad = parseFlow(JSON.stringify({
    ...F3, worktree: { branch: 'runs/x', remove: { on: ['Shipped'] } }, tidy: { sessions: 'archive', on: ['Nope'] },
    blocks: [{ ...F3.blocks[0], context: 'clear' }, ...F3.blocks.slice(1)],
  })).flow!;
  const said = checkFlow(bad, () => true).map((p) => `${p.at}: ${p.message}`);
  assert.ok(said.some((m) => m.startsWith('worktree.branch: "runs/x" must have {id}')));
  assert.ok(said.some((m) => m.startsWith('worktree.remove.on: "Shipped" is not a way the flow ends: it ends with "Merged", "Rejected", "Drop", "Stopped"')));
  assert.ok(said.some((m) => m.startsWith('tidy.on: "Nope"')));
  assert.ok(said.some((m) => m.startsWith('blocks.build.context:')));
  assert.match(parseFlow(JSON.stringify({ ...F3, worktree: { remove: 'always' } })).problems[0]!.message, /is "never" or \{ "on"/);
  assert.match(parseFlow(JSON.stringify({ ...F3, worktree: { bas: 'main' } })).problems.map((p) => p.at).join(), /worktree\.bas/);
});

test('part 3f: at most N runs at once: the others wait in line and start when one ends; start anyway goes past', async () => {
  const { runs, ports, started, told } = await engine({ flows: flowsOf3(F3) });
  for (const n of [1, 2]) assert.match(await runs.start('manager-1', { title: `Issue ${n}`, ref: `#${n}` }), /At "Build" \(build\): Ledung started session/);
  assert.match(await runs.start('manager-1', { title: 'Issue 3', ref: '#3' }), /The flow takes 2 at once, so it is queued, number 1 in line: Ledung starts it when one ends, and tells you\. Simon can start it anyway from the Runs list\./);
  assert.match(await runs.start('manager-1', { title: 'Issue 4', ref: '#4' }), /queued, number 2 in line/);
  assert.equal(started.length, 2);
  assert.deepEqual(ports.runs.list('shop').map((r) => [r.id, r.state, r.queue]).sort(), [['run-1', 'running', null], ['run-2', 'running', null], ['run-3', 'queued', 'flow'], ['run-4', 'queued', 'flow']]);
  assert.match(await runs.status('manager-1'), /run-3 "Issue 3" \(#3\), flow "Small": queued to start, number 1 in line/);
  await assert.rejects(runs.step('manager-1', { run: 'run-3', outcome: 'Done' }), /is in line .*: it has no step to report yet/);
  // Review takes one at a time: run-2 waits before it while run-1 is there.
  await runs.step('manager-1', { run: 'run-1', outcome: 'Done' });
  assert.match(await runs.step('manager-1', { run: 'run-2', outcome: 'Done' }), /"Review" \(review\) takes 1 at once, so run-2 waits before it, number 1 in line/);
  assert.equal(ports.runs.get('run-2')!.queue, 'block');
  // run-1 ends: run-2 goes into Review, and run-3 starts; their coordinator is told.
  await runs.step('manager-1', { run: 'run-1', outcome: 'Merged' });
  assert.equal(ports.runs.get('run-2')!.at, 'review');
  assert.equal(ports.runs.get('run-2')!.state, 'running');
  assert.equal(ports.runs.get('run-3')!.state, 'running');
  assert.equal(ports.runs.get('run-4')!.state, 'queued');
  assert.ok(told.some((t) => /^Ledung: run-2 "Issue 2" \(#2\) is out of line\. At "Review"/.test(t.text)));
  assert.ok(told.some((t) => /^Ledung: run-3 "Issue 3" \(#3\) is out of line\. At "Build"/.test(t.text)));
  // The person starts run-4 anyway.
  assert.match(await runs.startAnyway('shop', 'run-4', 'Simon'), /At "Build" \(build\): Ledung started session/);
  assert.equal(ports.runs.get('run-4')!.state, 'running');
  await assert.rejects(runs.startAnyway('shop', 'run-4', 'Simon'), /is not in line/);
});

test('part 3f: one run per ref: a second is refused unless again, or the flow allows it', async () => {
  const { runs } = await engine({ flows: flowsOf3({ ...F3, limit: undefined }) });
  await runs.start('manager-1', { title: 'Cart', ref: '#142' });
  await assert.rejects(runs.start('manager-1', { title: 'Cart again', ref: ' #142 ' }), /run-1 "Cart" \(#142\) is already under way for #142 \(at "Build".*\): report on it, or start another with again: true\./);
  assert.match(await runs.start('manager-1', { title: 'Cart again', ref: '#142', again: true }), /Started run-2/);
  const allows = await engine({ flows: flowsOf3({ ...F3, limit: undefined, oneRunPerRef: false }) });
  await allows.runs.start('manager-1', { title: 'Cart', ref: '#142' });
  assert.match(await allows.runs.start('manager-1', { title: 'Cart 2', ref: '#142' }), /Started run-2/);
});

test('part 3f: tidy at the end: archived by default, stopped or kept as the flow says, per ending', async () => {
  const a = await engine({ flows: flowsOf3({ ...F3, limit: undefined }) });
  await a.runs.start('manager-1', { title: 'One' });
  await a.runs.step('manager-1', { run: 'run-1', outcome: 'Done' });
  assert.match(await a.runs.step('manager-1', { run: 'run-1', outcome: 'Merged' }), /has ended: "Merged"\. Its sessions: 2 archived\./);
  assert.deepEqual(a.archived.sort(), ['block-1', 'block-2']);
  // A block visited twice had a session each time: the first was archived when the second took over (#402), the
  // rest at the end.
  const twice = await engine({ flows: flowsOf3({ ...F3, limit: undefined }) });
  await twice.runs.start('manager-1', { title: 'Two' });
  for (const outcome of ['Done', 'Changes', 'Fixed']) await twice.runs.step('manager-1', { run: 'run-1', outcome });
  assert.deepEqual(twice.archived, ['block-2']);
  assert.match(await twice.runs.step('manager-1', { run: 'run-1', outcome: 'Merged' }), /Its sessions: 2 archived\./);
  assert.deepEqual(twice.archived.sort(), ['block-1', 'block-2', 'block-3']);
  const stop = await engine({ flows: flowsOf3({ ...F3, limit: undefined, tidy: 'stop' }) });
  await stop.runs.start('manager-1', { title: 'One' });
  assert.match(await stop.runs.step('manager-1', { run: 'run-1', outcome: 'x', stop: true }), /Its sessions: 1 stopped\./);
  assert.deepEqual(stop.archived, []);
  const keep = await engine({ flows: flowsOf3({ ...F3, limit: undefined, tidy: { sessions: 'archive', on: ['Merged'] } }) });
  await keep.runs.start('manager-1', { title: 'One' });
  await keep.runs.step('manager-1', { run: 'run-1', outcome: 'Done' });
  assert.doesNotMatch(await keep.runs.step('manager-1', { run: 'run-1', outcome: 'Rejected' }), /Its sessions/);
  assert.deepEqual(keep.archived, []);
});

test('part 3f: a fresh context on a continued step: the session is compacted first, the step its note', async () => {
  const { runs, ports } = await engine({ flows: flowsOf3({ ...F3, limit: undefined }) });
  const fresh: unknown[] = [];
  const plain = ports.continueSession;
  ports.continueSession = async (id, text, runBlock, f) => { fresh.push(f ?? null); return plain(id, text, runBlock); };
  await runs.start('manager-1', { title: 'One' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Done' });
  assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'Changes' }), /Ledung gave it to session "Build: One" \(block-1\), which ran "Build", compacted first/);
  assert.deepEqual(fresh, [{ context: 'compact', by: 'manager-1' }]);
});

/** A git repository with one commit on main, for worktrees. */
function gitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-wt-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { windowsHide: true, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git('add', '.'); git('commit', '-qm', 'one');
  return dir;
}
const nodeShell = (dir: string) => localWorktreeHost(dir, (command, cwd) => ({ command: process.execPath, args: ['-e', command], cwd, env: { ...process.env } as Record<string, string> }));

test('part 3f: a worktree per run: made from the base, set up, kept out of git\'s view, removed only when safe', async () => {
  const dir = gitRepo();
  const host = nodeShell(dir);
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { windowsHide: true, stdio: 'pipe' }).toString().trim();
  const made = await makeWorktree(host, { id: 'run-7', ref: '#142' }, { branch: 'run/{id}-{ref}' }, "require('fs').writeFileSync('setup.txt', 'ok')");
  assert.equal(made.setupProblem, null);
  assert.deepEqual({ ...made.worktree, path: path.relative(dir, made.worktree.path) }, { path: path.join('.ledung', 'worktrees', 'run-7'), branch: 'run/run-7-142', base: 'main', own: true });
  assert.equal(fs.readFileSync(path.join(made.worktree.path, 'setup.txt'), 'utf8'), 'ok');
  assert.equal(git(dir, 'status', '--porcelain'), '', 'the main checkout sees nothing of it');
  // Not safe: an uncommitted file (the setup's own counts), then a commit neither merged nor pushed.
  assert.match((await removeWorktree(host, made.worktree) as { kept: string }).kept, /changes that are not committed \(1 file\)/);
  git(made.worktree.path, 'add', '.'); git(made.worktree.path, 'commit', '-qm', 'work');
  assert.match((await removeWorktree(host, made.worktree) as { kept: string }).kept, /neither merged into main nor pushed/);
  // Merged into its base: removed, and its branch with it.
  git(dir, 'merge', '-q', '--ff-only', 'run/run-7-142');
  assert.deepEqual(await removeWorktree(host, made.worktree), { removed: true });
  assert.equal(fs.existsSync(made.worktree.path), false);
  assert.equal(git(dir, 'branch', '--list', 'run/run-7-142'), '');
  // Review of 3f: a detached HEAD, or an ignored file it didn't have, keeps it; a base that isn't there is refused.
  const d = await makeWorktree(host, { id: 'run-10', ref: null }, {}, undefined);
  git(d.worktree.path, 'checkout', '-q', '--detach');
  assert.match((await removeWorktree(host, d.worktree) as { kept: string }).kept, /HEAD is not on its branch run\/run-10/);
  git(d.worktree.path, 'checkout', '-q', 'run/run-10');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.env\n');
  git(dir, 'add', '.gitignore'); git(dir, 'commit', '-qm', 'ignore');
  const e = await makeWorktree(host, { id: 'run-11', ref: null }, {}, undefined);
  fs.writeFileSync(path.join(e.worktree.path, '.env'), 'SECRET=1');
  assert.match((await removeWorktree(host, e.worktree) as { kept: string }).kept, /ignored files it didn't have when it was made \(\.env\)/);
  await assert.rejects(makeWorktree(host, { id: 'run-12', ref: null }, { base: 'nope' }, undefined), /no branch or commit "nope"/);
  // A setup command that fails leaves the worktree, said; a branch name git refuses is refused.
  const failed = await makeWorktree(host, { id: 'run-8', ref: null }, {}, 'process.exit(3)');
  assert.match(failed.setupProblem!, /exit code 3/);
  assert.equal(failed.worktree.branch, 'run/run-8');
  await assert.rejects(makeWorktree(host, { id: 'run-9', ref: null }, { branch: 'bad..{id}' }, undefined));
  removeTemp(dir);
});

test("audit L15: Ledung's git in a run's worktree starts none of the programs the repository's config names", async () => {
  const dir = gitRepo();
  // Markers outside the repository, so writing them changes nothing git looks at.
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-wt-markers-'));
  const slash = (p: string) => p.split(path.sep).join('/');
  const marker = (n: string) => slash(path.join(out, n));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { windowsHide: true, stdio: 'pipe' }).toString().trim();
  git(dir, 'config', 'core.fsmonitor', `sh -c 'echo x > "${marker('m-fsmonitor')}"'`);
  const hooks = path.join(out, 'hooks');
  fs.mkdirSync(hooks);
  for (const h of ['post-checkout', 'reference-transaction']) fs.writeFileSync(path.join(hooks, h), `#!/bin/sh\necho x > "${marker(`m-${h}`)}"\n`, { mode: 0o755 });
  git(dir, 'config', 'core.hooksPath', slash(hooks));
  const markers = () => fs.readdirSync(out).filter((f) => f.startsWith('m-')).sort();
  const clear = () => { for (const f of markers()) fs.rmSync(path.join(out, f)); };
  // The positive branch: plain git does start them here, so none below means the switches held.
  execFileSync('git', ['-C', dir, 'worktree', 'add', '-q', '-b', 'plain', path.join(out, 'plain')], { windowsHide: true, stdio: 'pipe' });
  execFileSync('git', ['-C', path.join(out, 'plain'), 'status', '--porcelain'], { windowsHide: true, stdio: 'pipe' });
  assert.deepEqual(markers(), ['m-fsmonitor', 'm-post-checkout', 'm-reference-transaction'], 'plain git ran all three');
  clear();
  const host = nodeShell(dir);
  const made = await makeWorktree(host, { id: 'run-1', ref: null }, {}, undefined);
  assert.equal(fs.existsSync(path.join(made.worktree.path, 'a.txt')), true, 'the worktree is made all the same');
  assert.deepEqual(markers(), [], 'none while making it');
  git(dir, 'merge', '-q', '--ff-only', 'run/run-1');
  clear(); // that merge was the test's own plain git
  assert.deepEqual(await removeWorktree(host, made.worktree), { removed: true }, 'status, remove and branch -d all ran');
  assert.deepEqual(markers(), [], 'no hook and no fsmonitor ran');
  removeTemp(dir);
  removeTemp(out);
});

test('part 3f: a run gets its worktree, its sessions work there, and it goes when the run ends safely', async () => {
  const dir = gitRepo();
  const { runs, ports, started, store } = await engine({ flows: flowsOf3({ ...F3, limit: undefined, worktree: { remove: { on: ['Merged'] } } }), host: nodeShell(dir) });
  assert.match(await runs.start('manager-1', { title: 'One', ref: '#1' }), /Ledung made its worktree .*run-1 on branch run\/run-1, from main; its sessions work there\./);
  const wt = ports.runs.get('run-1')!.worktree!;
  assert.equal(started[0]!.cwd, wt.path);
  assert.match(started[0]!.task, /The run has its own git worktree, .*run-1, on branch run\/run-1 \(from main\): work and commit there/);
  // Rejected: the flow removes worktrees only on Merged, so it stays.
  await runs.step('manager-1', { run: 'run-1', outcome: 'Done' });
  assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'Rejected' }), /Its worktree .* stays: the flow removes it only on "Merged"\./);
  assert.ok(fs.existsSync(wt.path));
  // Merged with nothing new: removed.
  await runs.start('manager-1', { title: 'Two', ref: '#2' });
  await runs.step('manager-1', { run: 'run-2', outcome: 'Done' });
  assert.match(await runs.step('manager-1', { run: 'run-2', outcome: 'Merged' }), /Its worktree .*run-2 is removed\./);
  assert.equal(ports.runs.get('run-2')!.worktree, null);
  // A session still working in it: kept, whatever its tidying did (review of 3f).
  await runs.start('manager-1', { title: 'Four', ref: '#4' });
  await runs.step('manager-1', { run: 'run-3', outcome: 'Done' });
  store.updateSession(store.listSessions().find((x) => x.title === 'Review: Four')!.id, { status: 'running' });
  assert.match(await runs.step('manager-1', { run: 'run-3', outcome: 'Merged' }), /Its worktree .*run-3 is kept: "Review: Four" still works in it\./);
  // Merged with uncommitted work: kept, with why.
  await runs.start('manager-1', { title: 'Three', ref: '#3' });
  fs.writeFileSync(path.join(ports.runs.get('run-4')!.worktree!.path, 'wip.txt'), 'x');
  await runs.step('manager-1', { run: 'run-4', outcome: 'Done' });
  assert.match(await runs.step('manager-1', { run: 'run-4', outcome: 'Merged' }), /Its worktree .*run-4 is kept: it has changes that are not committed \(1 file\)\. Deal with that, then remove it/);
  removeTemp(dir);
});

// The final review of part 3 (2026-11-04): a block's session starts no runs, a coordinator gone for good hands its run
// to the manager, the person can stop a run, an answer that comes after the run moved still reaches the coordinator,
// Start anyway refuses a block that is gone, and a run whose worktree git refuses is held, not run in the project folder.
test('final review of part 3: who may start runs, who is told, and runs held rather than run elsewhere', async () => {
  const e = await engine({ flows: flowsOf3({ ...F3, limit: undefined }) });
  await e.runs.start('manager-1', { title: 'One', ref: '#1' });
  await assert.rejects(e.runs.start('block-1', { title: 'More work' }), /a block's session starts no runs/);
  // A run a plain session coordinates: archived, the run goes to the manager, which is told.
  await e.runs.start('session-1', { title: 'Two', ref: '#2' });
  assert.equal(e.ports.runs.get('run-2')!.coordinator, 'session-1');
  e.store.updateSession('session-1', { archivedAt: Date.now() });
  assert.match(await e.runs.stopByPerson('shop', 'run-2', 'Simon'), /run-2 "Two" \(#2\) is stopped at "Build": stopped by Simon from the Runs list\./);
  assert.equal(e.ports.runs.get('run-2')!.state, 'stopped');
  assert.equal(e.ports.runs.get('run-2')!.coordinator, 'manager-1');
  assert.equal(e.told.at(-1)!.id, 'manager-1');
  assert.match(e.told.at(-1)!.text, /^Ledung: run-2 "Two" \(#2\) was coordinated by "Helper", which is archived, so you coordinate it now\.\n\nLedung: run-2 "Two" \(#2\) is stopped/);
  await assert.rejects(e.runs.stopByPerson('shop', 'run-2', 'Simon'), /been stopped already/);
  // An answer that comes after the coordinator moved the run: still told, nothing recorded from it.
  for (const outcome of ['Done', 'Changes', 'Fixed', 'Changes', 'Fixed', 'Changes']) await e.runs.step('manager-1', { run: 'run-1', outcome });
  await e.late();
  const q = e.ports.runs.get('run-1')!.question!;
  assert.ok(q);
  const stepped = e.runs.step('manager-1', { run: 'run-1', outcome: 'Fix' });
  e.store.answerQuestion(q, 'Drop', 'user');
  const answered = e.runs.onAnswered(e.store.getQuestion(q)!);
  await stepped;
  await answered;
  assert.equal(e.ports.runs.get('run-1')!.at, 'fix');
  assert.equal(e.told.at(-1)!.text, `Ledung: Simon answered question #${q} of run-1 "One" (#1), but the run had already moved on, so nothing was recorded from it. Read it, and act on it if it changes anything.\n\nThe answer:\n\nDrop`);
});

test('final review of part 3: Start anyway refuses a block that is gone; a worktree git refuses holds the run in line', async () => {
  const flows = flowsOf3(F3);
  const e = await engine({ flows });
  for (const n of [1, 2]) await e.runs.start('manager-1', { title: `Issue ${n}`, ref: `#${n}` });
  await e.runs.step('manager-1', { run: 'run-1', outcome: 'Done' });
  await e.runs.step('manager-1', { run: 'run-2', outcome: 'Done' });
  assert.equal(e.ports.runs.get('run-2')!.queue, 'block');
  const flow = flows.flows.get('main')!;
  flow.blocks = flow.blocks.map((b) => (b.id === 'review' ? { ...b, id: 'check' } : b));
  await assert.rejects(e.runs.startAnyway('shop', 'run-2', 'Simon'), /waits before "review", which is no block of its flow any more/);
  // git refuses the worktree: held in line at its start, no session started, said; Start anyway tries it again.
  const refusing: WorktreeHost = { root: '/p', join: (...p) => path.join(...p), git: async () => { throw new Error('not a git repository'); }, exclude: async () => {}, shell: () => { throw new Error('no shell'); } };
  const w = await engine({ flows: flowsOf3({ ...F3, limit: undefined, worktree: {} }), host: refusing });
  assert.match(await w.runs.start('manager-1', { title: 'Three', ref: '#3' }), /Ledung could not make its worktree: not a git repository run-1 "Three" \(#3\) is held in line at its start, with no session started/);
  assert.deepEqual([w.ports.runs.get('run-1')!.state, w.ports.runs.get('run-1')!.queue], ['queued', 'flow']);
  assert.equal(w.started.length, 0);
  await assert.rejects(w.runs.startAnyway('shop', 'run-1', 'Simon'), /could not make its worktree/);
  assert.equal(w.started.length, 0);
});

test('ledung#111: a "folder:" brief too long to give is pointed at in the folder the workflow folder is in', async () => {
  const flow = parseFlow(JSON.stringify({ version: 1, blocks: [{ id: 'plan', kind: 'work', title: 'Plan', runs: 'manager', brief: 'folder:process/briefs/plan.md', outcomes: [{ word: 'Done', end: true }] }] })).flow!;
  const flows = { folder: '/team/.ledung/workflow', flows: new Map([['main', flow]]), titles: new Map([['main', 'Team']]), text: async () => 'x'.repeat(7000) };
  const { runs } = await engine({ flows });
  assert.match(await runs.start('manager-1', { title: 'Port it' }), /The brief: read process\/briefs\/plan\.md in \/team\./);
});

test('ledung#142: a sub-step brief is named where it is, a plain one in the workflow folder and a "folder:" one in the folder that is in', async () => {
  const flow = parseFlow(JSON.stringify({ version: 1, blocks: [{ id: 'review', kind: 'check', title: 'Review', runs: 'manager', substeps: [
    { id: 'code', kind: 'check', title: 'Code', brief: 'briefs/reviewer.md' },
    { id: 'security', kind: 'check', title: 'Security', when: 'start', brief: 'folder:process/briefs/security.md' },
  ], outcomes: [{ word: 'Done', end: true }] }] })).flow!;
  // Premise: the flow keeps both kinds as written, the "folder:" one with its prefix.
  assert.deepEqual(flow.blocks[0]!.substeps!.map((s) => s.brief), ['briefs/reviewer.md', 'folder:process/briefs/security.md']);
  const flows = { folder: '/team/.ledung/workflow', flows: new Map([['main', flow]]), titles: new Map([['main', 'Team']]), text: async () => null };
  const { runs } = await engine({ flows });
  const said = await runs.start('manager-1', { title: 'Check it' });
  assert.match(said, /\n- Code \(check, when done, brief briefs\/reviewer\.md in \/team\/\.ledung\/workflow\)\n/);
  assert.match(said, /\n- Security \(check, when start, brief process\/briefs\/security\.md in \/team\)/);
  // No "folder:" prefix reaches the subagent; the file it names does (the positive branch of the same probe).
  const lines = said.split('\n').filter((l) => l.startsWith('- '));
  assert.equal(lines.length, 2);
  assert.ok(lines.some((l) => l.includes('process/briefs/security.md')));
  assert.ok(!lines.some((l) => l.includes('folder:')));
});

// #193: a fork starts every branch at once, and the join waits for each. Shaped as the flow the issue was found in:
// Build → fork "Both reviews" → Code review and Test review → join "Both approved"; findings go to Route, then Fix.
const FORKED = {
  version: 1, title: 'Reviews at once', start: 'build',
  blocks: [
    { id: 'build', kind: 'work', title: 'Build', runs: 'new-session', outcomes: [{ word: 'PR opened', to: 'fork' }] },
    { id: 'fork', kind: 'fork', title: 'Both reviews', outcomes: [{ word: 'Code', to: 'code-review' }, { word: 'Tests', to: 'test-review' }] },
    { id: 'code-review', kind: 'check', title: 'Code review', runs: 'new-session', outcomes: [{ word: 'Approved', to: 'join' }, { word: 'Changes requested', to: 'route' }, { word: 'Reject', end: true }] },
    { id: 'test-review', kind: 'check', title: 'Test review', runs: 'new-session', outcomes: [{ word: 'Tests hold', to: 'join' }, { word: 'Needs better test', to: 'route' }] },
    { id: 'route', kind: 'check', title: 'Route', runs: 'manager', outcomes: [{ word: 'Needs fixes', to: 'fix' }] },
    { id: 'fix', kind: 'work', title: 'Fix', runs: 'continue', continues: 'build', outcomes: [{ word: 'PR updated', to: 'fork' }, { word: 'Test fix', to: 'test-review' }] },
    { id: 'join', kind: 'join', title: 'Both approved', outcomes: [{ word: 'Both approved', to: 'merge' }] },
    { id: 'merge', kind: 'work', title: 'Merge', runs: 'manager', outcomes: [{ word: 'Merged', end: true }] },
  ],
};

async function forked(join?: object) {
  const flow = parseFlow(JSON.stringify(join ? { ...FORKED, blocks: FORKED.blocks.map((b) => (b.id === 'join' ? { ...b, ...join } : b)) } : FORKED)).flow;
  assert.ok(flow);
  return { folder: '/work/.ledung/workflow', flows: new Map([['main', flow]]), titles: new Map([['main', 'Reviews at once']]), text: async () => null };
}

test('#193: at a fork Ledung starts every branch at once, flow_status shows each, a branch steps while the other runs, and the join waits for both', async () => {
  const { runs, ports, started, replies } = await engine({ flows: await forked() });
  await runs.start('manager-1', { title: 'Fix the cart', ref: '#7' });
  const at = await runs.step('manager-1', { run: 'run-1', outcome: 'PR opened', note: 'PR #8' });
  // Both branches' sessions, at once, from one step; each told which branch it is and given what Build handed on.
  assert.deepEqual(started.map((s) => s.title), ['Build: Fix the cart', 'Code review: Fix the cart', 'Test review: Fix the cart']);
  assert.match(at, /At "Both reviews" \(fork\), a fork: Ledung started every branch at once\.\n- "Code" at "Code review" \(code-review\): Ledung started session "Code review: Fix the cart"[^\n]*\n- "Tests" at "Test review" \(test-review\): Ledung started session "Test review: Fix the cart"/);
  assert.match(started[1]!.task, /This is the "Code" branch of the fork "Both reviews": its other branches \("Tests" at "Test review"\) run at the same time/);
  assert.match(started[2]!.task, /What "Build" handed on:\n\nPR #8/);
  const run = ports.runs.get('run-1')!;
  assert.deepEqual(run.fork!.branches.map((b) => [b.word, b.at, b.joined]), [['Code', 'code-review', false], ['Tests', 'test-review', false]]);
  assert.equal(run.sessions['code-review'], 'block-2');
  assert.equal(run.sessions['test-review'], 'block-3');
  // flow_status: every position the run holds.
  assert.match(await runs.status('manager-1', 'run-1'), /in the fork "Both reviews", with a branch at each of: "Code" at "Code review" since [^;]+; "Tests" at "Test review" since/);
  assert.match(await runs.status('manager-1'), /run-1 "Fix the cart" \(#7\), flow "Reviews at once": in the fork "Both reviews", with a branch at each of: "Code" at "Code review"/);
  // Several branches out: the block must be named; the fork itself is not reported on.
  await assert.rejects(runs.step('manager-1', { run: 'run-1', outcome: 'Tests hold' }), /at several blocks at once: give the block you report on\. Its branches: "Code" at "Code review" \(code-review\), "Tests" at "Test review" \(test-review\)\. Nothing was recorded\./);
  await assert.rejects(runs.step('manager-1', { run: 'run-1', outcome: 'Code', block: 'fork' }), /Ledung started every branch of the fork "Both reviews" itself/);
  // The second branch's step is accepted while the first still runs; the join waits for the other.
  replies.set('block-3', 'The cart test fails without the fix.');
  const tests = await runs.step('manager-1', { run: 'run-1', outcome: 'Tests hold', block: 'Test review' });
  assert.match(tests, /Recorded "Tests hold" for "Test review", the "Tests" branch: it has reached the join "Both approved", which waits for "Code" \(at "Code review"\)\./);
  const waiting = ports.runs.get('run-1')!;
  assert.equal(waiting.at, 'fork');
  assert.equal(waiting.state, 'running');
  assert.deepEqual(waiting.fork!.branches.map((b) => [b.word, b.at, b.joined]), [['Code', 'code-review', false], ['Tests', 'join', true]]);
  assert.match(await runs.status('manager-1', 'run-1'), /"Tests" waiting at the join "Both approved"/);
  // A report for the block that branch has left, or for the branch at the join, records nothing.
  await assert.rejects(runs.step('manager-1', { run: 'run-1', outcome: 'Tests hold', block: 'test-review' }), /No branch of run-1 "Fix the cart" \(#7\) is at "test-review"\. Its branches: "Code" at "Code review" \(code-review\), "Tests" waits at the join "Both approved"\. Nothing was recorded\./);
  await assert.rejects(runs.step('manager-1', { run: 'run-1', outcome: 'Both approved', block: 'Tests' }), /The "Tests" branch of run-1 "Fix the cart" \(#7\) has reached the join "Both approved" and waits there for the others/);
  assert.equal(ports.runs.get('run-1')!.history.length, waiting.history.length);
  // The last branch in: the join moves on, with each branch's outcome; its one way on is taken.
  const code = await runs.step('manager-1', { run: 'run-1', outcome: 'Approved', block: 'code-review', note: 'No findings.' });
  assert.match(code, /every branch has reached the join "Both approved"\. Each branch's outcome:\n- "Code": Approved: No findings\.\n- "Tests": Tests hold: The cart test fails without the fix\.\n\nIt has one way on, so Ledung took it: Recorded "Both approved" for "Both approved": run-1 "Fix the cart" \(#7\) goes to "Merge"\./);
  const merged = ports.runs.get('run-1')!;
  assert.equal(merged.at, 'merge');
  assert.equal(merged.fork, null);
  assert.deepEqual(merged.history.map((h) => [h.block, h.word, h.branch ?? '', h.to]), [
    ['build', 'PR opened', '', 'fork'], ['fork', 'Code', 'Code', 'code-review'], ['fork', 'Tests', 'Tests', 'test-review'],
    ['test-review', 'Tests hold', 'Tests', 'join'], ['code-review', 'Approved', 'Code', 'join'], ['join', 'Both approved', '', 'merge'],
  ]);
  assert.match(merged.history.at(-1)!.by, /every branch in/);
  // One position again: a step needs no block.
  assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'Merged' }), /has ended: "Merged"/);
});

test('#193: a branch with findings goes on alone while the other waits at the join; back at the fork every branch starts afresh', async () => {
  const { runs, ports, started, continued } = await engine({ flows: await forked() });
  await runs.start('manager-1', { title: 'Fix the cart' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'PR opened' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Approved', block: 'code-review' });
  // The test review's findings: that branch goes to Route, the coordinator's own step; the code branch keeps waiting.
  const route = await runs.step('manager-1', { run: 'run-1', outcome: 'Needs better test', block: 'test-review' });
  assert.match(route, /the "Tests" branch: the branch goes to "Route"\. "Tests" at "Route" \(route\): your own step\./);
  assert.deepEqual(ports.runs.get('run-1')!.fork!.branches.map((b) => [b.word, b.at, b.joined]), [['Code', 'join', true], ['Tests', 'route', false]]);
  // Only one branch out: its step needs no block.
  await runs.step('manager-1', { run: 'run-1', outcome: 'Needs fixes' });
  assert.equal(continued.at(-1)!.id, 'block-1');
  // The fix asked for the test review only: that one runs again, and the join takes both.
  await runs.step('manager-1', { run: 'run-1', outcome: 'Test fix' });
  assert.equal(started.at(-1)!.title, 'Test review: Fix the cart');
  const both = await runs.step('manager-1', { run: 'run-1', outcome: 'Tests hold' });
  assert.match(both, /Each branch's outcome:\n- "Code": Approved[^\n]*\n- "Tests": Tests hold/);
  assert.equal(ports.runs.get('run-1')!.at, 'merge');

  // A second run: findings from the code review, the fix goes back to the fork, and both reviews start again.
  await runs.start('manager-1', { title: 'Fix the till' });
  await runs.step('manager-1', { run: 'run-2', outcome: 'PR opened' });
  const before = started.length;
  await runs.step('manager-1', { run: 'run-2', outcome: 'Changes requested', block: 'code-review' });
  await runs.step('manager-1', { run: 'run-2', outcome: 'Needs fixes', block: 'route' });
  const again = await runs.step('manager-1', { run: 'run-2', outcome: 'PR updated', block: 'fix' });
  assert.match(again, /goes to "Both reviews"\. Its other branches \("Tests" at "Test review"\) are dropped: the fork starts every branch afresh\. At "Both reviews" \(fork\), a fork: Ledung started every branch at once\./);
  assert.deepEqual(started.slice(before).map((s) => s.title), ['Code review: Fix the till', 'Test review: Fix the till']);
  assert.deepEqual(ports.runs.get('run-2')!.fork!.branches.map((b) => [b.word, b.at, b.joined]), [['Code', 'code-review', false], ['Tests', 'test-review', false]]);
});

test("#193: two branches meeting at one block go on as one; a branch that ends the flow ends the run; a join with a choice is the coordinator's", async () => {
  const { runs, ports, started } = await engine({ flows: await forked({ outcomes: [{ word: 'Merge', to: 'merge' }, { word: 'Hold', end: true }] }) });
  await runs.start('manager-1', { title: 'Fix the cart' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'PR opened' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Changes requested', block: 'code-review' });
  const met = await runs.step('manager-1', { run: 'run-1', outcome: 'Needs better test', block: 'test-review' });
  assert.match(met, /it goes to "Route", where the "Code" branch already is, so the two go on as one there, as "Code"; nothing more was started\./);
  assert.deepEqual(ports.runs.get('run-1')!.fork!.branches.map((b) => [b.word, b.at]), [['Code', 'route']]);
  // Back through the fork, both in: the join has two ways on, so the coordinator is told each branch's outcome and picks.
  await runs.step('manager-1', { run: 'run-1', outcome: 'Needs fixes' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'PR updated' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Approved', block: 'code-review' });
  const choice = await runs.step('manager-1', { run: 'run-1', outcome: 'Tests hold', block: 'test-review' });
  assert.match(choice, /Each branch's outcome:\n- "Code": Approved\n- "Tests": Tests hold\n\nAt "Both approved" \(join\): a step for you to see through\.[\s\S]*Its outcomes: "Merge" → Merge; "Hold" ends the flow\./);
  const atJoin = ports.runs.get('run-1')!;
  assert.equal(atJoin.at, 'join');
  assert.equal(atJoin.fork, null);
  assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'Hold' }), /has ended: "Hold"/);

  // A branch whose outcome ends the flow ends the whole run, the other branch with it.
  await runs.start('manager-1', { title: 'Fix the till' });
  await runs.step('manager-1', { run: 'run-2', outcome: 'PR opened' });
  const n = started.length;
  assert.match(await runs.step('manager-1', { run: 'run-2', outcome: 'Reject', block: 'code-review' }), /run-2 "Fix the till" has ended: "Reject"/);
  const ended = ports.runs.get('run-2')!;
  assert.equal(ended.state, 'ended');
  assert.equal(ended.fork, null);
  assert.equal(started.length, n);
});

test('#193 self-check: a join whose way on is not drawn yet keeps the branch step and says so; a fork with only joins to go to is the coordinator\'s', async () => {
  // The join's one outcome leads nowhere yet: the last branch's step is recorded, and the run waits at the join.
  const { runs, ports } = await engine({ flows: await forked({ outcomes: [{ word: 'Both approved' }] }) });
  await runs.start('manager-1', { title: 'Fix the cart' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'PR opened' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Tests hold', block: 'test-review' });
  const last = await runs.step('manager-1', { run: 'run-1', outcome: 'Approved', block: 'code-review' });
  assert.match(last, /Ledung could not take the join's way on: "Both approved" of "Both approved" leads nowhere yet[^\n]* The run is at "Both approved": report its outcome yourself/);
  assert.doesNotMatch(last, /Nothing was recorded/);
  const run = ports.runs.get('run-1')!;
  assert.equal(run.at, 'join');
  assert.equal(run.fork, null);
  assert.deepEqual(run.history.at(-1)!.block, 'code-review');

  // Every fork outcome goes straight to the join: no branch to start, so the fork is the coordinator's step as before.
  const only = await forked();
  only.flows.get('main')!.blocks.find((b) => b.id === 'fork')!.outcomes = [{ word: 'Code', to: 'join' }, { word: 'Tests', to: 'join' }];
  const e = await engine({ flows: only });
  await e.runs.start('manager-1', { title: 'Fix the cart' });
  const at = await e.runs.step('manager-1', { run: 'run-1', outcome: 'PR opened' });
  assert.match(at, /At "Both reviews" \(fork\): a step for you to see through\./);
  assert.equal(e.ports.runs.get('run-1')!.fork, null);
  // Positive branch of the same probe: a fork with somewhere to go does start its branches.
  const both = await engine({ flows: await forked() });
  await both.runs.start('manager-1', { title: 'Fix the cart' });
  assert.match(await both.runs.step('manager-1', { run: 'run-1', outcome: 'PR opened' }), /a fork: Ledung started every branch at once/);
  assert.match(await e.runs.step('manager-1', { run: 'run-1', outcome: 'Code' }), /goes to "Both approved"/);
});

test('#402: a new session taking a block archives the one it replaces at once, said to the coordinator; the run lists it', async () => {
  const e = await engine({ flows: flowsOf3({ ...F3, limit: undefined }) });
  await e.runs.start('manager-1', { title: 'Rounds' });
  await e.runs.step('manager-1', { run: 'run-1', outcome: 'Done' });
  await e.runs.step('manager-1', { run: 'run-1', outcome: 'Changes' });
  const said = await e.runs.step('manager-1', { run: 'run-1', outcome: 'Fixed' });
  // The first reviewer: stopped with a reason that says it is archived (the coordinator's "ended" note), then archived.
  assert.deepEqual(e.stopped, ['block-2']);
  assert.match(e.store.getSession('block-2')!.endReason!, /^A new session took "Review" of run-1; it is archived \(nothing is deleted; a message to it resumes it\)\.$/);
  assert.deepEqual(e.archived, ['block-2']);
  assert.match(said, /Ledung started session "Review: Rounds" \(block-3\) with profile full; the session it replaces, "Review: Rounds" \(block-2\), is archived/);
  // Nothing deleted: the session is there, and flow_status names it among the earlier rounds'.
  assert.ok(e.store.getSession('block-2'));
  assert.match(await e.runs.status('manager-1', 'run-1'), /Earlier rounds' sessions: Review: block-2 \(archived\); read_session reads one, send_message resumes it\./);
  assert.deepEqual(e.ports.runs.get('run-1')!.retired, ['block-2']);
});

test('#402: a replaced session that is mid-turn or waits on the person is stopped as before but never archived; the end tidies it', async () => {
  for (const kind of ['running', 'question'] as const) {
    const e = await engine({ flows: flowsOf3({ ...F3, limit: undefined }) });
    await e.runs.start('manager-1', { title: 'Busy' });
    await e.runs.step('manager-1', { run: 'run-1', outcome: 'Done' });
    if (kind === 'running') e.store.updateSession('block-2', { status: 'running' });
    else e.store.createQuestion({ sessionId: 'block-2', question: 'Which?', options: null, addressedTo: 'user', details: null });
    await e.runs.step('manager-1', { run: 'run-1', outcome: 'Changes' });
    const said = await e.runs.step('manager-1', { run: 'run-1', outcome: 'Fixed' });
    assert.deepEqual(e.stopped, ['block-2'], kind);
    assert.equal(e.store.getSession('block-2')!.endReason, 'A new session took "Review" of run-1.', kind);
    assert.deepEqual(e.archived, [], kind);
    assert.doesNotMatch(said, /is archived/, kind);
    assert.deepEqual(e.ports.runs.get('run-1')!.retired, [], kind);
  }
});

test('#402: one the coordinator resumed since is not archived again at the end; the current ones are, as before', async () => {
  const e = await engine({ flows: flowsOf3({ ...F3, limit: undefined }) });
  await e.runs.start('manager-1', { title: 'Resumed' });
  for (const outcome of ['Done', 'Changes', 'Fixed']) await e.runs.step('manager-1', { run: 'run-1', outcome });
  // A message to it resumes and unarchives it (resumeIfEnded in manager.ts); here it is idle again.
  e.store.updateSession('block-2', { archivedAt: null, status: 'idle' });
  assert.match(await e.runs.step('manager-1', { run: 'run-1', outcome: 'Merged' }), /Its sessions: 2 archived\./);
  assert.deepEqual([e.archived[0], e.archived.slice(1).sort()], ['block-2', ['block-1', 'block-3']]);
  assert.equal(e.store.getSession('block-2')!.archivedAt, null);
  assert.equal(e.store.getSession('block-2')!.status, 'idle');
});

test('#402: a flow that keeps or only stops its sessions has none archived when a new session takes a block', async () => {
  for (const tidy of ['keep', 'stop'] as const) {
    const e = await engine({ flows: flowsOf3({ ...F3, limit: undefined, tidy }) });
    await e.runs.start('manager-1', { title: 'Kept' });
    for (const outcome of ['Done', 'Changes', 'Fixed']) await e.runs.step('manager-1', { run: 'run-1', outcome });
    assert.deepEqual(e.stopped, ['block-2'], tidy);
    assert.deepEqual(e.archived, [], tidy);
  }
});

test('#502 requests at run steps: exactly one block moves the run, by its stored part; the rest reaches the coordinator', async () => {
  const e = await engine();
  const { ports, store, told, askUser, runs } = e;
  await toDecide(e);
  const base = { run: 'run-1', block: 'decide', tier: 'Process', title: 'Cart total: on, and two follow-ups', issue: 'Three rounds; rounding still open.' };
  const moving = { key: 'next', title: 'Go on or fix again?', options: [{ key: 'a', text: '**Go on**', outcome: 'Go on' }, { key: 'b', text: '**Fix again**', outcome: 'Fix again' }] };
  const info = { key: 'rounding', title: 'File rounding apart?', options: [{ key: 'a', text: '**File it**' }, { key: 'b', text: '**Leave it**' }] };
  // None, or two, decisions with outcomes: refused before anything is stored (D6).
  assert.match((await askUser('manager-1', { ...base, decisions: [{ ...info, key: 'x' }, info] })).text, /At a question step one decision moves the run/);
  assert.match((await askUser('manager-1', { ...base, decisions: [moving, { ...moving, key: 'again' }] })).text, /Only one decision may move the run, but "next" and "again"/);
  assert.equal(store.listQuestions().length, 0);
  const asked = await askUser('manager-1', { ...base, decisions: [info, moving] });
  assert.equal(asked.error, false, asked.text);
  assert.match(asked.text, /^Request #1, "Person decides" of run-1/);
  const q = store.getQuestion(1)!;
  assert.deepEqual(q.details!.decisions!.map((x) => x.key), ['rounding', 'next']);
  // The moving decision's outcomes in the flow's own spelling, from the run's check.
  assert.deepEqual(q.details!.decisions![1]!.options.map((o) => o.outcome), ['Go on', 'Fix again']);
  // Simon answers on the request page: the run moves by "next", read from the parts, not the text.
  const built = requestAnswer(q, { decisions: [{ key: 'rounding', pick: 'b' }, { key: 'next', pick: 'b' }], note: 'One more round.' }, 'Simon');
  assert.ok('answer' in built);
  store.answerQuestion(1, built.answer, 'user', null, false, built.parts);
  await runs.onAnswered(store.getQuestion(1)!);
  const run = ports.runs.get('run-1')!;
  assert.equal(run.at, 'fix');
  assert.equal(run.history.at(-1)!.word, 'Fix again');
  // The whole answer goes on: the other decision and the note are the coordinator's to read.
  assert.match(told.at(-1)!.text, /Decision rounding — File rounding apart\?: b — Leave it/);
  assert.match(run.history.at(-1)!.note ?? '', /Simon's note: One more round\./);
});

test('#502/#576 at a question step a sign-off is refused; screenshots beside one deciding decision, or beside the own options, move the run by the pick', async () => {
  const e = await engine();
  const { ports, store, askUser, runs } = e;
  await toDecide(e);
  const base = { run: 'run-1', block: 'decide', tier: 'Process', title: 'Cart total', issue: 'Round three.' };
  const moving = { key: 'next', title: 'Go on or fix again?', options: [{ key: 'a', text: '**Go on**', outcome: 'Go on' }, { key: 'b', text: '**Fix again**', outcome: 'Fix again' }] };
  const shot = { file: 'a.png', look_for: 'the total' };
  // Code review of PR #504, finding 1: a sign-off beside the deciding decision passed, and its "Accepted." then held the run.
  assert.match((await askUser('manager-1', { ...base, sign_off: true, decisions: [moving] })).text, /^With a sign-off the sign-off moves the run \(a review step\): decision "next" gives its options outcomes/);
  // Without outcomes the sign-off reaches writeUp, which says what a question step needs (rule 13 of #576).
  assert.match((await askUser('manager-1', { ...base, sign_off: true, options: [{ key: 'a', text: 'A' }, { key: 'b', text: 'B' }] })).text, /is a question step: one decision moves the run, so leave out the sign-off/);
  assert.equal(store.listQuestions().length, 0, 'nothing stored');
  const asked = await askUser('manager-1', { ...base, screenshots: [shot], decisions: [moving] });
  assert.equal(asked.error, false, asked.text);
  const q = store.getQuestion(1)!;
  const built = requestAnswer(q, { decisions: [{ key: 'next', pick: 'b' }] }, 'Simon');
  assert.ok('answer' in built, JSON.stringify(built));
  store.answerQuestion(1, built.answer, 'user', null, false, built.parts);
  await runs.onAnswered(store.getQuestion(1)!);
  assert.equal(ports.runs.get('run-1')!.at, 'fix');
  assert.equal(ports.runs.get('run-1')!.history.at(-1)!.word, 'Fix again');
  // One stored before the refusal (or written by hand) with both: the decision moves it, never the sign-off's verdict.
  assert.deepEqual(movingAnswer({ details: { ...q.details!, signOff: true }, answerParts: { signOff: { verdict: 'accept' }, decisions: [{ key: 'next', pick: 'b' }] } }),
    { answer: optionAnswer(moving.options[1]!), options: q.details!.decisions![0]!.options });
});

test('#576 at a question step screenshots beside the own options make one request; the own pick moves the run', async () => {
  const e = await engine();
  const { ports, store, askUser, runs } = e;
  await toDecide(e);
  const options = [{ key: 'a', text: '**Go on**', outcome: 'Go on' }, { key: 'b', text: '**Fix again**', outcome: 'Fix again' }];
  // Rule 15 of #576: top-level outcome options beside screenshots are the own decision, answered beside the verdicts.
  const asked = await askUser('manager-1', { run: 'run-1', block: 'decide', tier: 'Process', title: 'Cart total', issue: 'Round three.', screenshots: [{ file: 'a.png', look_for: 'the total' }], options });
  assert.equal(asked.error, false, asked.text);
  // The test harness keeps no shots, so they are put back on the stored question for the answer below.
  const q = store.getQuestion(1)!;
  assert.equal(q.details!.v, 2);
  const built = requestAnswer({ ...q, shots: [{ path: 'a.png', group: 'g', lookFor: 'x', doneWhen: null, facts: [], opinions: [] }] }, { decisions: [{ key: '', pick: 'b' }], shots: [{ verdict: 'fail', note: 'cut off' }] }, 'Simon');
  assert.ok('answer' in built, JSON.stringify(built));
  assert.match(built.answer, /^Answer to request #1 "Cart total" \(2 parts\)\n\nQuestion — Cart total: b — Fix again\nScreenshot verdicts:/);
  store.answerQuestion(1, built.answer, 'user', null, false, built.parts);
  await runs.onAnswered(store.getQuestion(1)!);
  assert.equal(ports.runs.get('run-1')!.at, 'fix', 'moved by the pick, not by the answer text');
});

test('#576 at a question step plain outcome words beside screenshots move the run by the pick (review of PR #577, finding 1)', async () => {
  const e = await engine();
  const { ports, store, askUser, runs } = e;
  await toDecide(e);
  const asked = await askUser('manager-1', { run: 'run-1', block: 'decide', tier: 'Process', title: 'Cart total', issue: 'Round three.', screenshots: [{ file: 'a.png', look_for: 'the total' }], options: ['Go on (recommended)', 'Fix again'] });
  assert.equal(asked.error, false, asked.text);
  const q = store.getQuestion(1)!;
  assert.equal(q.details!.v, 2);
  const own = q.details!.decisions![0]!;
  assert.equal(own.key, '');
  assert.deepEqual(own.options.map((o) => [o.key, o.text, o.outcome]), [['1', 'Go on', 'Go on'], ['2', 'Fix again', 'Fix again']]);
  assert.deepEqual(own.opinions, [{ who: '', pick: '1' }], '"(recommended)" stays the asker\'s pick');
  const built = requestAnswer({ ...q, shots: [{ path: 'a.png', group: 'g', lookFor: 'x', doneWhen: null, facts: [], opinions: [] }] }, { decisions: [{ key: '', pick: '2' }], shots: [{ verdict: 'fail', note: 'cut off' }] }, 'Simon');
  assert.ok('answer' in built, JSON.stringify(built));
  assert.match(built.answer, /^Answer to request #1 "Cart total" \(2 parts\)\n\nQuestion — Cart total: Fix again\nScreenshot verdicts:/);
  store.answerQuestion(1, built.answer, 'user', null, false, built.parts);
  await runs.onAnswered(store.getQuestion(1)!);
  const run = ports.runs.get('run-1')!;
  assert.equal(run.at, 'fix', 'moved by the pick, not by the answer text');
  assert.equal(run.history.at(-1)!.word, 'Fix again');
});

test('#576 sign_off without review moves a review step, and options beside it are information', async () => {
  const e = await engine();
  const { ports, store, askUser, runs } = e;
  await toDecide(e);
  await askUser('manager-1', { run: 'run-1', block: 'decide', tier: 'Process', title: 'On?', issue: 'i', options: [{ key: 'a', text: '**Go on**', outcome: 'Go on' }, { key: 'b', text: '**Fix again**', outcome: 'Fix again' }] });
  await e.answer(1, 'a — Go on');
  assert.equal(ports.runs.get('run-1')!.at, 'functional-review');
  // Rule 14 of #576: sign_off moves a review step like review does; options with outcomes there are still refused.
  const outcomes = await askUser('manager-1', { run: 'run-1', block: 'functional-review', tier: 'Process', title: 'Cart total', sign_off: true, options: [{ key: 'a', text: 'A', outcome: 'Accepted' }, { key: 'b', text: 'B' }] });
  assert.match(outcomes.text, /^With a sign-off the sign-off moves the run \(a review step\): your options give its options outcomes/);
  const asked = await askUser('manager-1', { run: 'run-1', block: 'functional-review', tier: 'Process', title: 'Cart total', sign_off: true, options: [{ key: 'a', text: '**Today**' }, { key: 'b', text: '**Tomorrow**' }] });
  assert.equal(asked.error, false, asked.text);
  const q = store.getQuestion(2)!;
  const built = requestAnswer(q, { signOff: { verdict: 'changes', note: 'The total is cut off.' }, decisions: [{ key: '', pick: 'a' }] }, 'Simon');
  assert.ok('answer' in built, JSON.stringify(built));
  assert.match(built.answer, /\nSign-off: Changes needed: The total is cut off\.\nQuestion — Cart total: a — Today$/);
  store.answerQuestion(2, built.answer, 'user', null, false, built.parts);
  await runs.onAnswered(store.getQuestion(2)!);
  assert.equal(ports.runs.get('run-1')!.history.at(-1)!.word, 'Changes needed');
});

test('#502 a review step may carry decisions and screenshots; its sign-off moves the run, a decision with outcomes is refused', async () => {
  const e = await engine();
  const { ports, store, askUser, runs } = e;
  await toDecide(e);
  // The decide step first, as a plain write-up.
  await askUser('manager-1', { run: 'run-1', block: 'decide', tier: 'Process', title: 'On?', issue: 'i', options: [{ key: 'a', text: '**Go on**', outcome: 'Go on' }, { key: 'b', text: '**Fix again**', outcome: 'Fix again' }] });
  await e.answer(1, 'a — Go on');
  assert.equal(ports.runs.get('run-1')!.at, 'functional-review');
  const review = { run: 'run-1', block: 'functional-review', tier: 'Blocks a finished PR', title: 'Cart total', review: { solving: 'VAT twice.', done: 'Once now.' } };
  const withOutcome = await askUser('manager-1', { ...review, decisions: [{ key: 'd1', title: 'Ship?', options: [{ key: 'a', text: 'A', outcome: 'Accepted' }, { key: 'b', text: 'B' }] }] });
  assert.match(withOutcome.text, /^With a sign-off the sign-off moves the run \(a review step\)/);
  const asked = await askUser('manager-1', {
    ...review, opinions: [{ who: 'Manager', why: 'Checked at 390 px.' }],
    decisions: [{ key: 'd1', title: 'Release today?', options: [{ key: 'a', text: '**Today**' }, { key: 'b', text: '**Tomorrow**' }] }],
    screenshots: [{ file: 'a.png', look_for: 'the total' }],
  });
  assert.equal(asked.error, false, asked.text);
  const q = store.getQuestion(2)!;
  // The test harness keeps no shots; the parts here are the sign-off and the decision.
  const built = requestAnswer(q, { signOff: { verdict: 'accept' }, decisions: [{ key: 'd1', pick: 'b' }] }, 'Simon');
  assert.ok('answer' in built, JSON.stringify(built));
  assert.match(built.answer, /^Answer to request #2 "Cart total" \(2 parts\)\n\nSign-off: Accepted\.\nDecision d1 — Release today\?: b — Tomorrow$/);
  store.answerQuestion(2, built.answer, 'user', null, false, built.parts);
  await runs.onAnswered(store.getQuestion(2)!);
  assert.equal(ports.runs.get('run-1')!.history.at(-1)!.word, 'Accepted');
});

test("issue #548: a block's step reported tells Ledung the block was left, so its sessions' refused-call questions close", async () => {
  const { runs, ports } = await engine();
  const left: string[][] = [];
  ports.blockLeft = (project, run, block, reason) => left.push([project, run, block, reason]);
  await runs.start('manager-1', { title: 'Fix the cart total', ref: '#142' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Ready' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'PR opened', note: 'PR #143' });
  assert.deepEqual(left.map((l) => l.slice(0, 3)), [['shop', 'run-1', 'issue'], ['shop', 'run-1', 'build']]);
  assert.match(left[1]![3]!, /^No longer needed: "Build" of run-1 ended \("PR opened"\)\.$/);
});

// --- #497: an outcome Ledung refuses unless the project's check passes --------------------------------------------

/**
 * A flow whose "Merged" is checked by "play-check" (#497, design B): Build → Merge, which ends on "Merged" or sends the
 * work to a play check; and a second flow "ask" whose person block's "Go" names a check too.
 */
function checkedFlows() {
  const main = parseFlow(JSON.stringify({
    version: 1, title: 'Checked',
    blocks: [
      { id: 'build', kind: 'work', title: 'Build', runs: 'manager', outcomes: [{ word: 'PR opened', to: 'merge' }] },
      { id: 'merge', kind: 'work', title: 'Merge', runs: 'manager', outcomes: [
        { word: 'Merged', end: true, check: { name: 'play-check', pass: 'play check: not needed', else: 'Needs a play check' } },
        { word: 'Needs a play check', to: 'play' },
      ] },
      { id: 'play', kind: 'work', title: 'Play check', runs: 'manager', outcomes: [{ word: 'Held', end: true }] },
    ],
  }));
  const ask = parseFlow(JSON.stringify({
    version: 1, title: 'Ask',
    blocks: [{ id: 'decide', kind: 'person', title: 'Decide', ask: 'question', outcomes: [{ word: 'Go', end: true, check: { name: 'play-check' } }, { word: 'Back', end: true }] }],
  }), 'flows/ask.json');
  assert.ok(main.flow && ask.flow, JSON.stringify([...main.problems, ...ask.problems]));
  assert.deepEqual([...main.problems, ...ask.problems], [], 'the format takes "check"');
  return { folder: FIXTURE, flows: new Map([['main', main.flow], ['ask', ask.flow]]), titles: new Map([['main', 'Checked'], ['ask', 'Ask']]), text: async () => null };
}

/**
 * A project host whose shell runs the command as Node code, so the tests run the same on every computer: the command
 * text as the setting has it, the run's folder, and the FLOW_* values added to the environment, as the real host does.
 */
function nodeHost(root: string) {
  const calls: { command: string; cwd: string; env: Record<string, string> }[] = [];
  const host: WorktreeHost = {
    root, join: (...p) => path.join(...p), git: async () => '', exclude: async () => {},
    shell: (command, cwd, env = {}) => {
      calls.push({ command, cwd, env });
      return { command: process.execPath, args: ['-e', command], cwd, env: { ...process.env as Record<string, string>, ...env } };
    },
  };
  return { host, calls };
}

/** An engine on the checked flows, with a project command per check name (none: no command). */
async function checkedEngine(commands: Record<string, { command: string; timeoutSeconds?: number }>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-check-'));
  const e = await engine({ flows: checkedFlows() as never });
  const { host, calls } = nodeHost(root);
  e.ports.worktreeHost = () => host;
  e.ports.flowCheck = (_p, name) => commands[name];
  const toMerge = async (run = 'run-1') => {
    await e.runs.step('manager-1', { run, outcome: 'PR opened' });
    assert.equal(e.ports.runs.get(run)!.at, 'merge');
  };
  return { ...e, root, calls, toMerge, done: () => removeTemp(root) };
}

const SAYS = (line: string, code = 0) => `console.log(${JSON.stringify(line)}); process.exit(${code})`;

test('#497: the format takes a check on an outcome, and the checks say when its name is no id or "else" is no outcome of the block', () => {
  const flow = (outcomes: unknown[], kind = 'work') => {
    const p = parseFlow(JSON.stringify({ version: 1, blocks: [{ id: 'm', kind, title: 'Merge', ...(kind === 'person' ? { ask: 'question' } : { runs: 'manager' }), outcomes }] }));
    assert.ok(p.flow, `the file still loads: ${JSON.stringify(p.problems)}`);
    return { parsed: p, problems: checkFlow(p.flow, () => true) };
  };
  const good = flow([{ word: 'Merged', end: true, check: { name: 'play-check', pass: 'ok', else: 'needs a play check' } }, { word: 'Needs a play check', end: true }]);
  assert.deepEqual(good.parsed.flow!.blocks[0]!.outcomes![0]!.check, { name: 'play-check', pass: 'ok', else: 'needs a play check' });
  assert.deepEqual(good.problems, [], 'an "else" matched as an outcome word is, letter case aside');
  const bad = flow([{ word: 'Merged', end: true, check: { name: 'Play Check', else: 'Nope' } }, { word: 'Held', end: true }]);
  assert.deepEqual(bad.problems.map((p) => [p.at, !!p.hint]), [['blocks.m.outcomes.1.check.name', false], ['blocks.m.outcomes.1.check.else', false]]);
  assert.match(bad.problems[0]!.message, /needs a name of lower case letters, digits and "-"/);
  assert.match(bad.problems[1]!.message, /names "Nope" to report when its check says no, but that is no other outcome of "Merge"/);
  // "else" may not name the checked outcome itself.
  assert.match(flow([{ word: 'Merged', end: true, check: { name: 'c', else: 'Merged' } }]).problems.map((p) => p.message).join(' '), /no other outcome/);
  // A field of the check this Ledung doesn't know is said and left out; a check that isn't an object is the format's.
  const typo = parseFlow(JSON.stringify({ version: 1, blocks: [{ id: 'm', kind: 'work', title: 'M', outcomes: [{ word: 'X', end: true, check: { name: 'c', run: 'rm -rf /' } }] }] }));
  assert.deepEqual(typo.problems.map((p) => p.at), ['blocks.m.outcomes.1.check.run']);
  assert.deepEqual(typo.flow!.blocks[0]!.outcomes![0]!.check, { name: 'c' }, 'no command is ever read from the flow');
  assert.equal(parseFlow(JSON.stringify({ version: 1, blocks: [{ id: 'm', kind: 'work', title: 'M', outcomes: [{ word: 'X', end: true, check: 'play-check' }] }] })).flow, null);
  // On a person block: a hint that the person's answer is never checked.
  const person = flow([{ word: 'Go', end: true, check: { name: 'c' } }], 'person');
  assert.deepEqual(person.problems.map((p) => [p.at, p.hint]), [['blocks.m.outcomes.1.check', true]]);
  assert.match(person.problems[0]!.message, /the person's own answer is never checked/);
});

test('#497: a check with an empty or over-long name, or an empty pass, still loads and the checks say so', () => {
  const load = (check: unknown) => {
    const p = parseFlow(JSON.stringify({ version: 1, blocks: [{ id: 'm', kind: 'work', title: 'M', runs: 'manager', outcomes: [{ word: 'X', end: true, check }, { word: 'Y', end: true }] }] }));
    assert.ok(p.flow, `the file still loads: ${JSON.stringify(p.problems)}`);
    return checkFlow(p.flow, () => true).filter((x) => !x.hint).map((x) => x.at);
  };
  assert.deepEqual(load({ name: '' }), ['blocks.m.outcomes.1.check.name']);
  assert.deepEqual(load({ name: 'a'.repeat(60) }), ['blocks.m.outcomes.1.check.name']);
  assert.deepEqual(load({ name: 'ok', pass: '' }), ['blocks.m.outcomes.1.check.pass']);
  assert.deepEqual(load({ name: 'ok', else: '' }), ['blocks.m.outcomes.1.check.else']);
  assert.deepEqual(load({ name: 'ok', pass: 'p'.repeat(300), else: 'Y' }), [], 'a long pass text is no fault');
});

test('#497: a pass line on the output is found however much the check writes to its error stream', () => {
  const warnings = Array.from({ length: 400 }, (_, i) => `warning ${i}: something deprecated`).join('\n');
  const r = readCheck({ stdout: 'building\nplay check: not needed — test\n', stderr: warnings, exitCode: 1, cut: null }, 'play check: not needed');
  assert.equal(r.passed, true);
  assert.deepEqual(r.lines, ['play check: not needed — test']);
  // And the same output without the line says no, quoting its last lines.
  const no = readCheck({ stdout: 'building\n', stderr: warnings, exitCode: 1, cut: null }, 'play check: not needed');
  assert.equal(no.passed, false);
  assert.deepEqual(no.lines, ['warning 394: something deprecated', 'warning 395: something deprecated', 'warning 396: something deprecated', 'warning 397: something deprecated', 'warning 398: something deprecated', 'warning 399: something deprecated']);
});

test('#497: the workflow page hints at a check the project has no command for, and not at one it has', () => {
  const main = checkedFlows().flows.get('main')!;
  const none = uncheckedHints(main, new Set());
  assert.deepEqual(none.map((p) => [p.at, p.hint]), [['blocks.merge.outcomes.1.check', true]]);
  assert.match(none[0]!.message, /"Merged" of "Merge" names the check "play-check", but this project has no command for it .* so Ledung takes it unchecked/);
  assert.deepEqual(uncheckedHints(main, new Set(['play-check'])), []);
});

test('#497: a passing check takes the step, runs in the run\'s folder with FLOW_* values and none of them in the command, and the history says it passed', async () => {
  const command = 'console.log("building…"); console.log("  play check: not needed — " + [process.env.FLOW_RUN, process.env.FLOW_REF, process.env.FLOW_OUTCOME, process.env.FLOW_BLOCK, process.env.FLOW_NAME, process.env.FLOW_NOTE].join("|"))';
  const e = await checkedEngine({ 'play-check': { command } });
  try {
    // A ref and note a shell would read as commands: they only ever reach the check as values.
    await e.runs.start('manager-1', { title: 'Fix the cart', ref: '#142 $(touch x)' });
    await e.toMerge();
    const reply = await e.runs.step('manager-1', { run: 'run-1', outcome: 'merged', note: 'PR #143; rm -rf ~' });
    assert.match(reply, /^Its check "play-check" passed \(play check: not needed — run-1\|#142 \$\(touch x\)\|Merged\|merge\|main\|PR #143; rm -rf ~\)\. Recorded "Merged" for "Merge"\. run-1 .* has ended: "Merged"/);
    assert.equal(e.calls.length, 1);
    assert.equal(e.calls[0]!.command, command, 'the command exactly as the setting has it');
    assert.equal(e.calls[0]!.cwd, e.root, 'the project folder, the run having no worktree');
    assert.equal(e.calls[0]!.env.FLOW_TITLE, 'Fix the cart');
    const run = e.ports.runs.get('run-1')!;
    assert.equal(run.state, 'ended');
    assert.deepEqual(run.history.at(-1)!.check, { name: 'play-check', result: 'passed' });
    assert.equal(run.history.at(-1)!.by, 'manager "Manager: shop"');
    assert.equal(run.refused ?? null, null);
  } finally {
    e.done();
  }
});

test('#497: a failing check moves nothing, quotes at most six lines, names the else outcome, and the Runs list has the refusal', async () => {
  const lines = Array.from({ length: 8 }, (_, i) => `line ${i + 1}`);
  const e = await checkedEngine({ 'play-check': { command: `${lines.map((l) => `console.log(${JSON.stringify(l)})`).join(';')}; console.log("play check: needed — the PR has Try it steps"); process.exit(1)` } });
  try {
    await e.runs.start('manager-1', { title: 'Fix the cart', ref: '#142' });
    await e.toMerge();
    const before = e.ports.runs.get('run-1')!;
    const changes = e.changed.length;
    await assert.rejects(e.runs.step('manager-1', { run: 'run-1', outcome: 'Merged', note: 'PR #143' }), (err: Error) => {
      assert.match(err.message, /^Ledung did not take "Merged" for "Merge" of run-1 "Fix the cart" \(#142\): its check "play-check" says no \(exit code 1\):\n {2}line 4\n {2}line 5\n {2}line 6\n {2}line 7\n {2}line 8\n {2}play check: needed — the PR has Try it steps\n\nNothing was recorded; the run stays at "Merge"\. Report "Needs a play check" instead, or ask Simon, who can take "Merged" anyway from the Runs list\.$/);
      assert.doesNotMatch(err.message, /line 3/, 'six lines at most');
      return true;
    });
    const run = e.ports.runs.get('run-1')!;
    assert.equal(run.at, 'merge');
    assert.equal(run.state, before.state);
    assert.deepEqual(run.history, before.history, 'nothing recorded');
    assert.deepEqual(run.counts, before.counts, 'nothing counted');
    assert.deepEqual({ ...run.refused!, at: 0 }, {
      block: 'merge', word: 'Merged', note: 'PR #143', check: 'play-check', why: 'failed', instead: 'Needs a play check', by: 'manager "Manager: shop"', at: 0,
      lines: ['line 4', 'line 5', 'line 6', 'line 7', 'line 8', 'play check: needed — the PR has Try it steps'],
    });
    assert.ok(e.changed.length > changes, 'the page is told');
    // The flow's own answer goes through, unchecked, and the refusal is over.
    assert.match(await e.runs.step('manager-1', { run: 'run-1', outcome: 'Needs a play check' }), /goes to "Play check"/);
    assert.equal(e.ports.runs.get('run-1')!.refused, null);
    assert.equal(e.calls.length, 1, 'only the checked outcome ran the check');
  } finally {
    e.done();
  }
});

test('#497: a check passes on exit code 0 when it names no line, and says no on another', async () => {
  for (const [code, passed] of [[0, true], [3, false]] as const) {
    const e = await checkedEngine({ 'play-check': { command: SAYS('done', code) } });
    try {
      const flows = checkedFlows();
      delete flows.flows.get('main')!.blocks[1]!.outcomes![0]!.check!.pass;
      e.ports.flows = async () => flows as never;
      await e.runs.start('manager-1', { title: 'T' });
      await e.toMerge();
      const step = e.runs.step('manager-1', { run: 'run-1', outcome: 'Merged' });
      if (passed) assert.match(await step, /^Its check "play-check" passed \(done\)\./);
      else await assert.rejects(step, /says no \(exit code 3\):\n {2}done\n/);
    } finally {
      e.done();
    }
  }
});

test('#497: a check that times out is ended with everything it started, and refused saying so; one that cannot start is refused saying that', async () => {
  const markDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-check-mark-'));
  const marker = path.join(markDir, 'left-behind');
  // It starts a process of its own that would write the marker later, then hangs.
  const hang = `require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(`setTimeout(() => require("fs").writeFileSync(${JSON.stringify(marker)}, "x"), 2500)`)}], { stdio: "ignore" }); console.log("waiting for CI"); setInterval(() => {}, 1000)`;
  const e = await checkedEngine({ 'play-check': { command: hang, timeoutSeconds: 1 } });
  try {
    await e.runs.start('manager-1', { title: 'T' });
    await e.toMerge();
    await assert.rejects(e.runs.step('manager-1', { run: 'run-1', outcome: 'Merged' }), /its check "play-check" did not answer within 1 s and was stopped, with everything it started:\n {2}waiting for CI\n/);
    assert.equal(e.ports.runs.get('run-1')!.refused!.why, 'timeout');
    assert.equal(e.ports.runs.get('run-1')!.at, 'merge');
    await new Promise((r) => setTimeout(r, 3000));
    assert.equal(fs.existsSync(marker), false, 'what the check started was ended too');
    // A program that isn't there: the shell can't be started at all.
    e.ports.worktreeHost = () => ({ ...nodeHost(e.root).host, shell: () => ({ command: path.join(e.root, 'no-such-program'), args: [], env: {} }) });
    await assert.rejects(e.runs.step('manager-1', { run: 'run-1', outcome: 'Merged' }), /its check "play-check" could not start/);
    assert.equal(e.ports.runs.get('run-1')!.refused!.why, 'start');
    // No project to run it in: refused the same way, never taken.
    e.ports.worktreeHost = () => null;
    await assert.rejects(e.runs.step('manager-1', { run: 'run-1', outcome: 'Merged' }), /could not start:\n {2}the project is not there/);
    assert.equal(e.ports.runs.get('run-1')!.state, 'running');
  } finally {
    e.done();
    removeTemp(markDir);
  }
});

test('#497: a project with no command for the check takes the step, and the reply and history say it was not checked', async () => {
  const e = await checkedEngine({});
  try {
    await e.runs.start('manager-1', { title: 'T' });
    await e.toMerge();
    const reply = await e.runs.step('manager-1', { run: 'run-1', outcome: 'Merged' });
    assert.match(reply, /^Not checked: the outcome names the check "play-check", and shop has no command for it \(project → Workflow → Outcome checks\)\. Recorded "Merged" for "Merge"\./);
    assert.deepEqual(e.ports.runs.get('run-1')!.history.at(-1)!.check, { name: 'play-check', result: 'unchecked' });
    assert.equal(e.ports.runs.get('run-1')!.state, 'ended');
    assert.equal(e.calls.length, 0, 'nothing ran');
    // The same step with a command set does run it: the absence above is the missing setting's.
    e.ports.flowCheck = () => ({ command: SAYS('play check: not needed') });
    await e.runs.start('manager-1', { title: 'T2' });
    await e.toMerge('run-2');
    assert.match(await e.runs.step('manager-1', { run: 'run-2', outcome: 'Merged' }), /^Its check "play-check" passed/);
    assert.equal(e.calls.length, 1);
  } finally {
    e.done();
  }
});

test("#497: the person's answer at a person block is never checked; a session reporting the same outcome is", async () => {
  const e = await checkedEngine({ 'play-check': { command: SAYS('no', 1) } });
  try {
    await e.runs.start('manager-1', { title: 'Ask it', flow: 'ask' });
    const asked = await e.askUser('manager-1', {
      run: 'run-1', block: 'decide', tier: 'Process', title: 'Go?', issue: 'Go or back.',
      options: [{ key: 'a', text: '**Go**', outcome: 'Go' }, { key: 'b', text: '**Back**', outcome: 'Back' }],
    });
    assert.equal(asked.error, false, asked.text);
    await e.answer(1, 'a — Go');
    const run = e.ports.runs.get('run-1')!;
    assert.equal(run.state, 'ended');
    assert.equal(run.ending, 'Go');
    assert.equal(run.history.at(-1)!.by, 'Simon');
    assert.equal(run.history.at(-1)!.check, undefined);
    assert.equal(e.calls.length, 0, 'no check ran for the answer');
    // The manager reporting "Go" at the same block instead is a session's word: checked, and refused.
    await e.runs.start('manager-1', { title: 'Ask again', flow: 'ask' });
    await assert.rejects(e.runs.step('manager-1', { run: 'run-2', outcome: 'Go' }), /its check "play-check" says no/);
    assert.equal(e.calls.length, 1);
    assert.equal(e.ports.runs.get('run-2')!.state, 'waiting');
  } finally {
    e.done();
  }
});

test('#497: Take anyway applies a refused step with the person\'s name, and is refused when there is nothing to take; no session tool does it', async () => {
  const e = await checkedEngine({ 'play-check': { command: SAYS('play check: needed — test', 1) } });
  try {
    await e.runs.start('manager-1', { title: 'T', ref: '#9' });
    await e.toMerge();
    await assert.rejects(e.runs.takeAnyway('shop', 'run-1', 'Simon'), /run-1 "T" \(#9\) has no refused step to take\./);
    await assert.rejects(e.runs.step('manager-1', { run: 'run-1', outcome: 'Merged', note: 'PR #5' }), /did not take "Merged"/);
    const told = e.told.length;
    const text = await e.runs.takeAnyway('shop', 'run-1', 'Simon');
    assert.match(text, /^Recorded "Merged" for "Merge"\. run-1 "T" \(#9\) has ended: "Merged"/);
    const run = e.ports.runs.get('run-1')!;
    assert.equal(run.state, 'ended');
    assert.deepEqual({ ...run.history.at(-1)!, at: 0 }, { block: 'merge', word: 'Merged', n: 1, to: null, by: 'Simon', at: 0, note: 'PR #5', check: { name: 'play-check', result: 'anyway' } });
    assert.equal(e.calls.length, 1, 'taking it anyway runs no check');
    assert.match(e.told.slice(told).map((t) => t.text).join('\n'), /Ledung: Simon took "Merged" for "Merge" of run-1 "T" \(#9\) anyway, past its check "play-check"\./);
    await assert.rejects(e.runs.takeAnyway('shop', 'run-1', 'Simon'), /has no refused step to take/);
    // The session tools have no way to it: no tool of that name, and flow_step takes no such field.
    const handlers = { userName: 'Simon', role: 'manager', asksWhom: 'Simon', ask: () => { throw new Error('unused'); }, withdraw: () => '', runs: { step: async () => '', status: async () => '' } };
    const tools = (ledungToolServer(handlers as unknown as ToolHandlers).instance as unknown as { _registeredTools: Record<string, { inputSchema?: unknown }> })._registeredTools;
    assert.ok(tools.flow_step, 'flow_step is there');
    assert.deepEqual(Object.keys(tools).filter((n) => /anyway|take/i.test(n)), []);
    assert.doesNotMatch(JSON.stringify(Object.keys((tools.flow_step!.inputSchema as { shape?: object } | undefined)?.shape ?? {})), /anyway|take|force|skip/i);
  } finally {
    e.done();
  }
});

test("#497: in a fork, a sibling branch's step while a check runs doesn't throw that check's result away", async () => {
  const parsed = parseFlow(JSON.stringify({
    version: 1, title: 'Forked',
    blocks: [
      { id: 'split', kind: 'fork', title: 'Split', outcomes: [{ word: 'Code', to: 'code' }, { word: 'Docs', to: 'docs' }] },
      { id: 'code', kind: 'work', title: 'Code', runs: 'manager', outcomes: [{ word: 'Merged', to: 'join', check: { name: 'play-check', pass: 'play check: not needed' } }] },
      { id: 'docs', kind: 'work', title: 'Docs', runs: 'manager', outcomes: [{ word: 'Written', to: 'join' }] },
      { id: 'join', kind: 'join', title: 'Join', outcomes: [{ word: 'Done', end: true }] },
    ],
  }));
  assert.ok(parsed.flow, JSON.stringify(parsed.problems));
  const e = await checkedEngine({ 'play-check': { command: 'setTimeout(() => console.log("play check: not needed"), 1500)' } });
  try {
    e.ports.flows = async () => ({ folder: FIXTURE, flows: new Map([['main', parsed.flow!]]), titles: new Map([['main', 'Forked']]), text: async () => null }) as never;
    await e.runs.start('manager-1', { title: 'Both' });
    assert.ok(e.ports.runs.get('run-1')!.fork, 'the run is in the fork');
    const checking = e.runs.step('manager-1', { run: 'run-1', outcome: 'Merged', block: 'code' });
    await new Promise((r) => setTimeout(r, 200));
    // The other branch steps while the Code branch's check runs.
    await e.runs.step('manager-1', { run: 'run-1', outcome: 'Written', block: 'docs' });
    assert.match(await checking, /^Its check "play-check" passed \(play check: not needed\)\. Recorded "Merged" for "Code"/);
    const run = e.ports.runs.get('run-1')!;
    // Each branch's arrival is in the history too ("Code", "Docs"); after it, the two steps in the order they landed.
    assert.deepEqual(run.history.filter((h) => h.branch).map((h) => [h.branch, h.word, h.check?.result ?? null]), [['Code', 'Code', null], ['Docs', 'Docs', null], ['Docs', 'Written', null], ['Code', 'Merged', 'passed']]);
  } finally {
    e.done();
  }
});

test('#497: a check that runs a while holds no other run of the project, and a run that moved meanwhile has nothing recorded', async () => {
  const slow = 'setTimeout(() => { console.log("play check: not needed"); }, 1500)';
  const e = await checkedEngine({ 'play-check': { command: slow } });
  try {
    await e.runs.start('manager-1', { title: 'One' });
    await e.toMerge('run-1');
    await e.runs.start('manager-1', { title: 'Two' });
    const order: string[] = [];
    const checking = e.runs.step('manager-1', { run: 'run-1', outcome: 'Merged' }).finally(() => order.push('run-1'));
    // While run-1's check runs: run-2 moves, and run-1 itself is moved by another report.
    await new Promise((r) => setTimeout(r, 200));
    await e.runs.step('manager-1', { run: 'run-2', outcome: 'PR opened' }).then(() => order.push('run-2'));
    assert.deepEqual(order, ['run-2'], "run-2's step did not wait for run-1's check");
    await e.runs.step('manager-1', { run: 'run-1', outcome: 'Needs a play check' });
    await assert.rejects(checking, /run-1 "One" moved on while the check "play-check" of "Merged" ran \(at "Play check" since .*\): nothing was recorded\./);
    const run = e.ports.runs.get('run-1')!;
    assert.equal(run.at, 'play');
    assert.equal(run.history.length, 2, 'the check passed, but its step was not recorded over the one taken meanwhile');
    assert.equal(run.refused ?? null, null);
  } finally {
    e.done();
  }
});

// --- #600: the Ledung Helper reads a project's runs and starts one for the person -----------------------

test('#600: a run the Helper starts for the person is coordinated by the manager, which is told what to do there', async () => {
  const { runs, ports, told } = await engine();
  const out = await runs.startForPerson('shop', { title: 'Fix the cart total', ref: '#142' });
  assert.match(out, /^Started run-1 "Fix the cart total" \(#142\) in the flow "Ledung's own process": at "Issue" since [^.]+\. Its manager "Manager: shop" coordinates it and was told what to do there\. It waits on its coordinator, manager "Manager: shop", who does "Issue" or sees it through\.$/);
  assert.equal(ports.runs.get('run-1')!.coordinator, 'manager-1');
  // The manager gets what flow_start would have told it: the first block's brief and outcomes.
  assert.equal(told.length, 1);
  assert.equal(told[0]!.id, 'manager-1');
  assert.match(told[0]!.text, /^Ledung: Simon started run-1 "Fix the cart total" \(#142\) through the Ledung Helper, and you coordinate it\. Started run-1 .* At "Issue" \(issue\): your own step\./);
  assert.match(told[0]!.text, /"Ready" → Build/);
  // One run per ref holds for it as for flow_start.
  await assert.rejects(runs.startForPerson('shop', { title: 'Again', ref: '#142' }), /run-1 "Fix the cart total" \(#142\) is already under way for #142/);
});

test('#600: with no manager to coordinate it, the Helper starts no run', async () => {
  const e = await engine();
  e.ports.managerOf = () => null;
  await assert.rejects(e.runs.startForPerson('shop', { title: 'One' }), /shop has no manager to coordinate a run/);
  e.ports.managerOf = () => 'manager-1';
  e.store.updateSession('manager-1', { archivedAt: Date.now() });
  await assert.rejects(e.runs.startForPerson('shop', { title: 'One' }), /shop has no manager to coordinate a run/);
  assert.equal(e.ports.runs.list('shop', { limit: 10 }).length, 0);
});

test('#600: a run whose flow has a session block starts sessions; one with only the manager\'s and the person\'s steps does not', async () => {
  const { runs } = await engine();
  assert.equal(await runs.startsSessions('shop'), true, 'the main flow builds in a new session');
  assert.equal(await runs.startsSessions('shop', 'Asset'), true, 'the asset flow produces in one');
  const read = await example();
  const calm = parseFlow(JSON.stringify({ version: 1, title: 'Calm', blocks: [
    { id: 'plan', kind: 'work', title: 'Plan', runs: 'manager', outcomes: [{ word: 'Ready', to: 'sign' }] },
    { id: 'sign', kind: 'person', title: 'Sign off', ask: 'question', outcomes: [{ word: 'Yes', end: true }] },
  ] })).flow!;
  // A Run flow block counts what the flow it runs starts.
  const caller = parseFlow(JSON.stringify({ version: 1, title: 'Caller', blocks: [
    { id: 'go', kind: 'flow', title: 'Go', flow: 'asset', outcomes: [{ word: 'Done', end: true }] },
  ] })).flow!;
  const flows = { ...read, flows: new Map([['main', calm], ['caller', caller], ['asset', read.flows.get('asset')!]]), titles: new Map([['main', 'Calm'], ['caller', 'Caller'], ['asset', 'Asset']]) };
  const e = await engine({ flows });
  assert.equal(await e.runs.startsSessions('shop'), false);
  assert.equal(await e.runs.startsSessions('shop', 'Caller'), true);
  await assert.rejects(e.runs.startsSessions('shop', 'nope'), /There is no flow "nope"/);
});

test('#600: workflow_runs lists a project\'s runs and says in plain words what one waits on: a session, the person, their answer', async () => {
  const { runs, store, askUser } = await engine();
  assert.equal(await runs.statusForPerson('shop'), 'No runs in "shop" yet; start_run starts one.');
  await runs.startForPerson('shop', { title: 'Fix the cart total', ref: '#142' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Ready' });
  assert.match(await runs.statusForPerson('shop'), /^- run-1 "Fix the cart total" \(#142\), flow "Ledung's own process": at "Build" since /);
  // The block's session between turns: its report is the manager's to judge.
  let one = await runs.statusForPerson('shop', 'run-1');
  assert.match(one, /^run-1 "Fix the cart total" \(#142\) in the flow "Ledung's own process", coordinated by manager "Manager: shop": at "Build" since [^\n]+\.\nIt waits on manager "Manager: shop": session "Build: Fix the cart total" has finished its turn at "Build", and manager "Manager: shop" reports its outcome\.\n/);
  assert.match(one, /History:\n- .* Issue: "Ready" by manager "Manager: shop" → Build/);
  // At work.
  store.updateSession('block-1', { status: 'running' });
  assert.match(await runs.statusForPerson('shop', 'run-1'), /\nIt waits on session "Build: Fix the cart total", at work on "Build"\.\n/);
  // Waiting on the person itself (a question or permission of its own).
  store.updateSession('block-1', { status: 'waiting' });
  assert.match(await runs.statusForPerson('shop', 'run-1'), /\nIt waits on session "Build: Fix the cart total", which waits on Simon \(a question or a permission of its own\), at "Build"\.\n/);
  // A person step: the manager writes the question first; once asked, the person's answer moves it.
  await runs.step('manager-1', { run: 'run-1', outcome: 'PR opened' });
  await runs.step('manager-1', { run: 'run-1', outcome: 'Approved' });
  one = await runs.statusForPerson('shop', 'run-1');
  assert.match(one, /: waiting "Functional review" since [^\n]+\.\nIt waits on Simon's decision at the person step "Functional review": manager "Manager: shop" writes the question first, and Ledung asks its own card after 10 minutes\.\n/);
  assert.equal((await askUser('manager-1', { run: 'run-1', block: 'functional-review', title: 'Sign off the cart total', review: { solving: 'The total.', done: 'Rounded.' } })).error, false);
  assert.match(await runs.statusForPerson('shop', 'run-1'), /\nIt waits on Simon's answer to question #1 \(the person step "Functional review"\); the answer moves the run by itself\.\n/);
  // The manager's own flow_status says it too, and names the run tools the Helper has none of.
  assert.match(await runs.status('manager-1', 'run-1'), /\nIt waits on Simon's answer to question #1/);
  // Another project's run is not found under this one's name.
  await assert.rejects(runs.statusForPerson('other', 'run-1'), /There is no run "run-1" in "other"\./);
});

test('#600: an ended run waits on nothing, and the Helper\'s view names no tool it lacks', async () => {
  const { runs, store } = await engine();
  await runs.startForPerson('shop', { title: 'Asset only', flow: 'Asset' });
  // An earlier round's session, archived: the manager is pointed at read_session, the Helper is not.
  store.updateSession('block-1', { archivedAt: Date.now() });
  store.createSession({ id: 'block-9', project: 'shop', runner: 'local', title: 'Old', parentId: 'manager-1', permissionMode: 'default', role: 'session' });
  store.updateSession('block-9', { runBlock: { run: 'run-1', block: 'produce' } });
  const helperView = await runs.statusForPerson('shop', 'run-1');
  assert.match(helperView, /Earlier rounds' sessions: Produce: block-9\./);
  assert.doesNotMatch(helperView, /read_session|send_message/);
  assert.match(await runs.status('manager-1', 'run-1'), /Earlier rounds' sessions: Produce: block-9; read_session reads one, send_message resumes it\./);
  await runs.step('manager-1', { run: 'run-1', outcome: 'dropped', stop: true });
  const stopped = await runs.statusForPerson('shop', 'run-1');
  assert.match(stopped, /: stopped \(dropped\)\./);
  assert.doesNotMatch(stopped, /It waits on/);
});
