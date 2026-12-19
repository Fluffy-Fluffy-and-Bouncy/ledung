// Issue #751: each block of a flow, and a sub-step where it applies, names the agent its session runs on (any id of
// src/shared/agents.ts); left out, the project's worker agent. The flow check refuses an agent this Ledung doesn't
// know or that is switched off here, a model of another agent, and continuing a session of another agent, naming the
// block; a run checks the block again when it gets there and starts its session on that agent, never another one.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { checkFlow, parseFlow, type FlowAgents } from '../src/shared/flow-check.ts';
import { modelAgents } from '../src/shared/agents.ts';
import { FlowRuns, type BlockSessionStart, type FlowRunsPorts, type ProjectFlows } from '../src/sessions/flow-runs.ts';
import { RunStore } from '../src/sessions/run-store.ts';
import type { Flow, FlowBlock, FlowProblem } from '../src/shared/flow.ts';
import { agentMark, substepText } from '../web/src/flowLayout.ts';
import type { ProviderId } from '../src/shared/protocol.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseProject } from '../src/config.ts';
import { flowPlaces, readFlowView } from '../src/sessions/flow-files.ts';
import { buildProposal } from '../src/sessions/flow-propose.ts';
import { workspaceFromView, workspaceProblems } from '../web/src/flowEdit.ts';
import { removeTemp } from './temp.ts';

const temps: string[] = [];
after(() => temps.forEach(removeTemp));

/** A flow of these blocks, read through the format as a file would be. */
function flowOf(blocks: unknown[]): Flow {
  const parsed = parseFlow(JSON.stringify({ version: 1, blocks }));
  assert.ok(parsed.flow, JSON.stringify(parsed.problems));
  assert.deepEqual(parsed.problems, []);
  return parsed.flow;
}

/** Codex builds, Claude Code reviews, the builder fixes what the review found in its own session. */
const MIXED = [
  { id: 'build', kind: 'work', title: 'Build', runs: 'new-session', agent: 'codex', model: 'gpt-5-codex', outcomes: [{ word: 'PR opened', to: 'review' }] },
  { id: 'review', kind: 'check', title: 'Review', runs: 'new-session', agent: 'claude', model: 'haiku', outcomes: [{ word: 'Approved', end: true }, { word: 'Changes', to: 'fix' }, { word: 'Changes', times: 3, end: true }] },
  { id: 'fix', kind: 'work', title: 'Fix', runs: 'continue', continues: 'build', outcomes: [{ word: 'Fixed', to: 'review' }] },
];

const ON_HERE: FlowAgents = { default: 'claude', on: ['claude', 'codex'] };
const check = (flow: Flow, agents?: FlowAgents) => checkFlow(flow, () => true, undefined, undefined, agents).filter((p) => !p.hint);
const at = (problems: FlowProblem[], where: string) => problems.filter((p) => p.at === where).map((p) => p.message);

test('#751: the format keeps a block\'s and a sub-step\'s agent, and a mixed flow of known agents that are on has no problem', () => {
  const flow = flowOf([
    { ...MIXED[0], substeps: [{ id: 'self', kind: 'check', title: 'Self-check' }] },
    { ...MIXED[1], substeps: [{ id: 'second', kind: 'check', title: 'Second look', agent: 'codex' }] },
    MIXED[2],
  ]);
  assert.equal(flow.blocks[0]!.agent, 'codex');
  assert.equal(flow.blocks[1]!.substeps![0]!.agent, 'codex');
  assert.deepEqual(check(flow, ON_HERE), []);
});

test('#751: an agent this Ledung doesn\'t know is refused, naming the block and the agent; a known one in its place is not', () => {
  const unknown = flowOf([{ id: 'build', kind: 'work', title: 'Build', runs: 'new-session', agent: 'gemini' }]);
  assert.match(at(check(unknown, ON_HERE), 'blocks.build.agent').join(' '), /"Build" names the agent "gemini", which this Ledung doesn't know: it knows Claude Code \("claude"\), Codex \("codex"\)/);
  // Without anything known of this computer too: an unknown id is unknown everywhere.
  assert.equal(at(check(unknown), 'blocks.build.agent').length, 1);
  assert.deepEqual(at(check(flowOf([{ id: 'build', kind: 'work', title: 'Build', runs: 'new-session', agent: 'codex' }]), ON_HERE), 'blocks.build.agent'), []);
});

test('#751: an agent switched off on this computer, or one that can\'t run in the project\'s container, is refused; never a fallback', () => {
  const flow = flowOf([MIXED[0]]);
  const off = at(check(flow, { default: 'claude', on: ['claude'] }), 'blocks.build.agent');
  assert.equal(off.length, 1);
  assert.match(off[0]!, /"Build" runs on Codex, which is switched off on this computer.*never runs it on another agent instead/);
  assert.match(at(check(flow, { ...ON_HERE, container: true }), 'blocks.build.agent').join(' '), /"Build" runs on Codex, which doesn't run in a container project yet/);
  // Claude Code runs in a container.
  assert.deepEqual(at(check(flowOf([MIXED[1]]), { ...ON_HERE, container: true }), 'blocks.review.agent'), []);
});

test('#751: a model of another agent is refused either way round, naming the block; one of its own agent, or one no agent claims, is not', () => {
  const claudeOnCodex = flowOf([{ id: 'build', kind: 'work', title: 'Build', runs: 'new-session', agent: 'codex', model: 'opus' }]);
  assert.match(at(check(claudeOnCodex, ON_HERE), 'blocks.build.model').join(' '), /"Build" names the model "opus", which is Claude Code's, but runs on Codex/);
  const codexOnClaude = flowOf([{ id: 'review', kind: 'check', title: 'Review', runs: 'new-session', agent: 'claude', model: 'gpt-5-codex' }]);
  assert.match(at(check(codexOnClaude, ON_HERE), 'blocks.review.model').join(' '), /"Review" names the model "gpt-5-codex", which is Codex's, but runs on Claude Code/);
  // A model Codex offered here (its model/list), by a name no pattern takes.
  const offered = flowOf([{ id: 'review', kind: 'check', title: 'Review', runs: 'new-session', model: 'astra-2' }]);
  assert.deepEqual(at(check(offered, ON_HERE), 'blocks.review.model'), []);
  assert.equal(at(check(offered, { ...ON_HERE, models: { codex: ['astra-2'] } }), 'blocks.review.model').length, 1);
  assert.deepEqual(at(check(flowOf([{ id: 'build', kind: 'work', title: 'Build', runs: 'new-session', agent: 'codex', model: 'gpt-6.2-astra' }]), ON_HERE), 'blocks.build.model'), []);
  assert.deepEqual(modelAgents('claude-opus-5-5'), ['claude']);
  assert.deepEqual(modelAgents('o3'), ['codex']);
});

test('#751: a block naming no agent runs on the project\'s worker agent, and is checked as such', () => {
  const flow = flowOf([{ id: 'build', kind: 'work', title: 'Build', runs: 'new-session', model: 'opus' }]);
  assert.deepEqual(check(flow, ON_HERE), []);
  // The project runs its workers on Codex: the same block now names a model of another agent.
  assert.match(at(check(flow, { default: 'codex', on: ['claude', 'codex'] }), 'blocks.build.model').join(' '), /"Build" names the model "opus", which is Claude Code's, but runs on Codex/);
  assert.match(at(check(flow, { default: 'codex', on: ['claude'] }), 'blocks.build.agent').join(' '), /"Build" runs on Codex, which is switched off/);
});

test('#751: a continued block that names another agent than its session\'s is refused; one that names none keeps the session\'s', () => {
  const across = flowOf([MIXED[0], MIXED[1], { ...MIXED[2], agent: 'claude' }]);
  assert.match(at(check(across, ON_HERE), 'blocks.fix.agent').join(' '), /"Fix" runs on Claude Code but continues the session of "Build", which runs on Codex: a session keeps its agent/);
  assert.deepEqual(at(check(flowOf([MIXED[0], MIXED[1], { ...MIXED[2], agent: 'codex' }]), ON_HERE), 'blocks.fix.agent'), []);
  // Inherited: a Claude model on the continued block is a model of another agent than its session's.
  assert.match(at(check(flowOf([MIXED[0], MIXED[1], { ...MIXED[2], model: 'sonnet' }]), ON_HERE), 'blocks.fix.model').join(' '), /runs on Codex/);
});

test('#751: a sub-step on another agent only where its block\'s can hand it a job, and "agent" only on a block that runs a session', () => {
  const sub = (blockAgent: string, subAgent: string) => flowOf([{ id: 'review', kind: 'check', title: 'Review', runs: 'new-session', agent: blockAgent, substeps: [{ id: 'second', kind: 'check', title: 'Second look', agent: subAgent }] }]);
  assert.deepEqual(at(check(sub('claude', 'codex'), ON_HERE), 'blocks.review.substeps.second.agent'), []);
  assert.match(at(check(sub('codex', 'claude'), ON_HERE), 'blocks.review.substeps.second.agent').join(' '), /"Second look" runs on Claude Code, but a sub-step is a subagent of its block's one, which runs on Codex, and Codex can't hand Claude Code a job/);
  assert.match(at(check(sub('claude', 'codex'), { default: 'claude', on: ['claude'] }), 'blocks.review.substeps.second.agent').join(' '), /switched off/);
  const manager = flowOf([{ id: 'triage', kind: 'work', title: 'Triage', runs: 'manager', agent: 'codex' }]);
  assert.match(at(check(manager, ON_HERE), 'blocks.triage.agent').join(' '), /"agent" says which agent a block's session runs on: "Triage" runs as the manager/);
  const waits = flowOf([{ id: 'ci', kind: 'wait', title: 'CI', agent: 'codex' }]);
  assert.match(at(check(waits, ON_HERE), 'blocks.ci.agent').join(' '), /waits on something outside the flow; nobody here runs it: take "agent" out/);
});

test('#751: the diagram marks a block whose agent isn\'t the project\'s, and a sub-step names its own agent', () => {
  const flow = flowOf([MIXED[0], { ...MIXED[1], substeps: [{ id: 'second', kind: 'check', title: 'Second look', agent: 'codex', model: 'o3' }] }, MIXED[2]]);
  const [build, review, fix] = flow.blocks as [FlowBlock, FlowBlock, FlowBlock];
  // On a Claude Code project: Build, and Fix in Build's session, are Codex's; Review is the project's own.
  assert.equal(agentMark(flow, build, ON_HERE), 'Codex');
  assert.equal(agentMark(flow, fix, ON_HERE), 'Codex');
  assert.equal(agentMark(flow, review, ON_HERE), undefined);
  // On a Codex project it is the other way round.
  const codexProject = { ...ON_HERE, default: 'codex' };
  assert.equal(agentMark(flow, build, codexProject), undefined);
  assert.equal(agentMark(flow, review, codexProject), 'Claude Code');
  // Nothing known of the project's agents: no marks.
  assert.equal(agentMark(flow, build), undefined);
  assert.equal(substepText(review, review.substeps![0]!).detail, 'subagent · Codex · o3');
  assert.equal(substepText(review, { id: 'plain', kind: 'check', title: 'Plain', model: 'haiku' }).detail, 'subagent · haiku');
});

/** A run engine on a flow, with sessions that keep the agent they were started on. */
function engine(flow: Flow, agents: () => FlowAgents) {
  const store = new Store(openDatabase(':memory:'));
  store.createSession({ id: 'manager-1', project: 'shop', runner: 'local', title: 'Manager: shop', parentId: null, permissionMode: 'default', role: 'manager' });
  const started: BlockSessionStart[] = [];
  const continued: string[] = [];
  let made = 0;
  const flows: ProjectFlows = { folder: '/flows', flows: new Map([['main', flow]]), titles: new Map([['main', 'Mixed']]), text: async () => null };
  const ports: FlowRunsPorts = {
    runs: new RunStore(store.database),
    getSession: (id) => store.getSession(id),
    managerOf: () => 'manager-1',
    flows: async () => flows,
    following: () => true,
    tell: () => {},
    changed: () => {},
    agents: () => agents(),
    startSession: async (b) => {
      started.push(b);
      const s = store.createSession({ id: `block-${++made}`, project: b.project, runner: 'local', title: b.title, parentId: b.coordinator, permissionMode: 'default', requestedModel: b.model ?? null, ...(b.agent ? { provider: b.agent as ProviderId } : {}) });
      store.updateSession(s.id, { runBlock: b.runBlock, status: 'idle' });
      return store.getSession(s.id)!;
    },
    continueSession: async (id, _text, runBlock) => {
      continued.push(id);
      store.updateSession(id, { runBlock });
    },
    lastReply: () => '',
    ask: (a) => store.createQuestion({ sessionId: a.coordinator, question: a.question, options: a.options, addressedTo: 'user', details: a.details }),
    markDelivered: () => {},
    withdraw: () => {},
    stopSession: async (id, reason) => store.updateSession(id, { status: 'ended', endReason: reason }),
    archiveSession: () => {},
    waitsOnPerson: () => false,
    worktreeHost: () => null,
    worktreeSetup: () => undefined,
    sessionsOf: () => [],
    workingIn: () => [],
    tiers: () => ['Blocks a finished PR', 'Process'],
    userName: 'Simon',
  };
  return { runs: new FlowRuns(ports), store, started, continued };
}

test('#751: a run starts a Codex build and a Claude review, each on its own agent, and the fix round goes on in the Codex session', async () => {
  const { runs, store, started, continued } = engine(flowOf(MIXED), () => ON_HERE);
  const first = await runs.start('manager-1', { title: 'Cart total' });
  assert.match(first, /At "Build" \(build\): Ledung started session "Build: Cart total" \(block-1\) on Codex with model gpt-5-codex/);
  assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'PR opened' }), /At "Review" \(review\): Ledung started session "Review: Cart total" \(block-2\) with model haiku/);
  assert.deepEqual(started.map((s) => [s.runBlock.block, s.agent, s.model]), [['build', 'codex', 'gpt-5-codex'], ['review', 'claude', 'haiku']]);
  assert.equal(store.getSession('block-1')!.provider, 'codex');
  assert.equal(store.getSession('block-2')!.provider, 'claude');
  // The fix continues Build's session, on Codex; the next review is a new Claude Code session again.
  assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'Changes' }), /Ledung gave it to session "Build: Cart total" \(block-1\), which ran "Build"/);
  assert.deepEqual(continued, ['block-1']);
  await runs.step('manager-1', { run: 'run-1', outcome: 'Fixed' });
  assert.deepEqual(started.map((s) => s.agent), ['codex', 'claude', 'claude']);
  assert.match(await runs.step('manager-1', { run: 'run-1', outcome: 'Approved' }), /has ended: "Approved"/);
});

test('#751: an agent switched off since the flow was saved is refused when the run reaches its block, and nothing starts', async () => {
  let on: string[] = ['claude', 'codex'];
  const { runs, started } = engine(flowOf(MIXED), () => ({ default: 'claude', on }));
  assert.match(await runs.start('manager-1', { title: 'Cart total' }), /started session "Build: Cart total"/);
  await runs.step('manager-1', { run: 'run-1', outcome: 'PR opened' });
  assert.equal(started.length, 2);
  // A second run, with Codex switched off meanwhile: Build is refused, naming the block and the agent.
  on = ['claude'];
  const refused = await runs.start('manager-1', { title: 'Other work', again: true });
  assert.match(refused, /At "Build" \(build\), but Ledung could not do it: "Build" runs on Codex, which is switched off on this computer.*Nothing was started\./);
  // Never an invitation to do the step on another agent (self-check, finding 1); other failures still offer it.
  assert.match(refused, /Don't do the step yourself or on another agent: switch the agent on or change the block's agent in the flow/);
  assert.doesNotMatch(refused, /Do the step yourself, or stop the run/);
  assert.equal(started.length, 2);
});

test('#751: a manager\'s own step with a sub-step on an agent switched off since is refused when the run gets there', async () => {
  const flow = flowOf([
    { id: 'triage', kind: 'work', title: 'Triage', runs: 'manager', substeps: [{ id: 'second', kind: 'check', title: 'Second look', agent: 'codex' }], outcomes: [{ word: 'Ready', end: true }] },
  ]);
  let on: string[] = ['claude', 'codex'];
  const { runs } = engine(flow, () => ({ default: 'claude', on }));
  // On: the step is the manager's, with the sub-step handed to Codex as a job.
  assert.match(await runs.start('manager-1', { title: 'First' }), /At "Triage" \(triage\): your own step\.[\s\S]*- Second look \(check, when done, on Codex: hand it over with the codex_job tool\)/);
  on = ['claude'];
  const refused = await runs.start('manager-1', { title: 'Second', again: true });
  assert.match(refused, /At "Triage" \(triage\), but Ledung could not do it: "Second look" runs on Codex, which is switched off on this computer/);
  assert.match(refused, /Don't do the step yourself or on another agent/);
});

test('#751: a run never hands a block to a session of another agent than the one it names', async () => {
  // The check can't see a session the run already has: a Claude Code session recorded as Build's, as an older run may.
  const flow = flowOf([MIXED[0], MIXED[1], { ...MIXED[2], agent: 'codex' }]);
  const { runs, store, continued } = engine(flow, () => ON_HERE);
  await runs.start('manager-1', { title: 'Cart total' });
  store.database.prepare("UPDATE sessions SET provider = 'claude' WHERE id = 'block-1'").run();
  await runs.step('manager-1', { run: 'run-1', outcome: 'PR opened' });
  const said = await runs.step('manager-1', { run: 'run-1', outcome: 'Changes' });
  assert.match(said, /"Fix" runs on Codex, but the session it would continue, "Build: Cart total" \(block-1\), runs on Claude Code: a session keeps its agent\. Nothing was handed on\./);
  assert.deepEqual(continued, []);
});

// Test review of PR #752: the agent checks reach every place a flow is checked, the workflow page's read, the builder's
// live checks and a proposal, each refusing with the block and the agent named (and passing once the agent is on).

/** A project whose default flow has each kind of agent problem, and a second flow with a Codex block. */
function agentProject(): { dir: string; main: unknown; side: unknown } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-agents-'));
  temps.push(dir);
  const folder = path.join(dir, '.ledung', 'workflow');
  fs.mkdirSync(path.join(folder, 'flows'), { recursive: true });
  const main = {
    version: 1, title: 'Mixed',
    blocks: [
      { id: 'build', kind: 'work', title: 'Build', runs: 'new-session', agent: 'codex', outcomes: [{ word: 'PR opened', to: 'review' }] },
      { id: 'review', kind: 'check', title: 'Review', runs: 'new-session', agent: 'claude', model: 'gpt-5-codex', outcomes: [{ word: 'Approved', to: 'probe' }, { word: 'Changes', to: 'fix' }, { word: 'Changes', times: 3, end: true }] },
      { id: 'fix', kind: 'work', title: 'Fix', runs: 'continue', continues: 'build', agent: 'claude', outcomes: [{ word: 'Fixed', to: 'review' }] },
      { id: 'probe', kind: 'work', title: 'Probe', runs: 'new-session', agent: 'gemini', outcomes: [{ word: 'Done', end: true }] },
    ],
  };
  const side = { version: 1, title: 'Side', blocks: [{ id: 'side-build', kind: 'work', title: 'Side build', runs: 'new-session', agent: 'codex', outcomes: [{ word: 'Done', end: true }] }] };
  fs.writeFileSync(path.join(folder, 'flow.json'), JSON.stringify(main, null, 2));
  fs.writeFileSync(path.join(folder, 'flows', 'side.json'), JSON.stringify(side, null, 2));
  return { dir, main, side };
}

const OFF_HERE: FlowAgents = { default: 'claude', on: ['claude'] };
/** The agent problems by where they are, each as "at: message", for one flow's list. */
const agentLines = (problems: readonly FlowProblem[]) => problems.filter((p) => !p.hint && /\.(agent|model)$/.test(p.at)).map((p) => `${p.at}: ${p.message}`).sort();

/** What every path must say with Codex switched off, in the default flow and the side flow. */
function assertRefusals(mainLines: string[], sideLines: string[], codexOn: boolean): void {
  const has = (lines: string[], at: string, re: RegExp) => assert.ok(lines.some((l) => l.startsWith(`${at}: `) && re.test(l)), `${at} ${re} in:\n${lines.join('\n')}`);
  has(mainLines, 'blocks.review.model', /"Review" names the model "gpt-5-codex", which is Codex's, but runs on Claude Code/);
  has(mainLines, 'blocks.fix.agent', /"Fix" runs on Claude Code but continues the session of "Build", which runs on Codex/);
  has(mainLines, 'blocks.probe.agent', /"Probe" names the agent "gemini", which this Ledung doesn't know/);
  const off = /runs on Codex, which is switched off on this computer/;
  if (codexOn) {
    // The positive branch: the same read with Codex on finds the other problems but no switched-off one.
    assert.ok(!mainLines.some((l) => off.test(l)) && !sideLines.some((l) => off.test(l)), mainLines.concat(sideLines).join('\n'));
    assert.deepEqual(sideLines, []);
  } else {
    has(mainLines, 'blocks.build.agent', /"Build" runs on Codex, which is switched off on this computer/);
    has(sideLines, 'blocks.side-build.agent', /"Side build" runs on Codex, which is switched off on this computer/);
  }
}

test('#751: the workflow page\'s read refuses each agent problem in every flow, naming the block and the agent', async () => {
  const { dir } = agentProject();
  const project = parseProject({ name: 'shop', runner: 'local', path: dir });
  for (const [agents, on] of [[OFF_HERE, false], [ON_HERE, true]] as const) {
    const view = await readFlowView('shop', flowPlaces(project, undefined), undefined, agents);
    assertRefusals(agentLines(view.problems), agentLines(view.flows.find((f) => f.name === 'side')!.problems), on);
  }
});

test('#751: the builder\'s live checks refuse each agent problem in every flow, naming the block and the agent', async () => {
  const { dir } = agentProject();
  const view = await readFlowView('shop', flowPlaces(parseProject({ name: 'shop', runner: 'local', path: dir }), undefined));
  const ws = workspaceFromView(view);
  assert.ok(ws);
  for (const [agents, on] of [[OFF_HERE, false], [ON_HERE, true]] as const) {
    const byFlow = workspaceProblems(ws, undefined, agents);
    const of = (name: string) => byFlow.get(ws.flows.find((f) => f.name === name)!.key) ?? [];
    assertRefusals(agentLines(of('main')), agentLines(of('side')), on);
  }
});

test('#751: a proposal is checked for agents, refusing each problem with the block and the agent named', async () => {
  const { dir, main, side } = agentProject();
  const view = await readFlowView('shop', flowPlaces(parseProject({ name: 'shop', runner: 'local', path: dir }), undefined));
  // The proposal changes both flows' titles, so both are read again as proposed.
  const changes = [
    { file: 'flow.json', text: JSON.stringify({ ...(main as object), title: 'Mixed, proposed' }, null, 2) },
    { file: 'flows/side.json', text: JSON.stringify({ ...(side as object), title: 'Side, proposed' }, null, 2) },
  ];
  for (const [agents, on] of [[OFF_HERE, false], [ON_HERE, true]] as const) {
    const p = await buildProposal(view, changes, 'Retitle both.', undefined, agents);
    const sidePrefix = 'flows/side.json: ';
    const mainLines = agentLines(p.problems.filter((x) => !x.at.startsWith(sidePrefix)));
    const sideLines = agentLines(p.problems.filter((x) => x.at.startsWith(sidePrefix)).map((x) => ({ ...x, at: x.at.slice(sidePrefix.length) })));
    assertRefusals(mainLines, sideLines, on);
  }
});
