// A manager's own pending prompt froze its turn and its inbox (issue #308): Claude Code waits on a permission prompt
// before the tool runs, and Ledung hands a session its messages only between turns, never while a prompt is open
// (deliver() returns while one is pending; research for #262, §3). #262 ended that for a manager's own shell call that
// away mode holds. Martin 2026-11-13, Ledung question #2183 "a — Fix both kinds": a manager's own AskUserQuestion or
// ExitPlanMode is declined at once, pointing at ask_user; its own settings change and sensitive non-shell call return
// at once as a question to Martin, and on Allow once its exact retry goes through once. Workers' prompts stay as today.
// Driven through the same entry points Claude Code calls (the PreToolUse hook and canUseTool); nothing here comes from
// running the new code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { Management } from '../src/sessions/management.ts';
import { Session } from '../src/sessions/session.ts';
import { Away } from '../src/sessions/away.ts';
import { Orders } from '../src/sessions/orders.ts';
import { askedQuestion } from '../src/sessions/tools.ts';
import { recordAllowAlways, refusalAnswerText } from '../src/sessions/refusals.ts';

const clock = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
/** Two hours ahead of the real clock, so the away period never runs out during a test. */
const later = () => clock(Date.now() + 2 * 3600_000);

/** A sensitive MCP tool and a sensitive file, by the project's lists; and merges, a sensitive command. */
const PROD = 'mcp__prod__run';
const SECRET = { file_path: 'secrets/key.txt', old_string: 'a', new_string: 'b' };
const MERGE = 'gh pr merge 12 -R o/r --merge';
const SETTINGS = 'mcp__ledung__set_project_settings';

type Result = { behavior: string; message?: string; updatedInput?: Record<string, unknown> };

/** `ownRepo`: the project's git remote is GitHub's o/r, so a merge on the person's answer could run there. */
function setup(o: { ownRepo?: boolean } = {}) {
  const store = new Store(openDatabase(':memory:'));
  const management = new Management({
    store, userName: 'Martin', publish: () => {}, wake: () => {}, resume: async () => {},
    startSession: async () => { throw new Error('not used'); },
    stopSession: async () => {}, archiveSession: () => {}, projectNames: () => ['p'], decidePermission: () => true,
    machine: () => ({ at: 0, cpus: 8, cores: 1, memTotal: 16e9, memUsed: 8e9, docker: null, sessions: {}, working: 1, line: [] }),
    setPriority: () => {}, setPaused: () => {}, handoffProblem: () => null, shotPath: (_id, file) => file,
    projects: () => [], addProject: () => { throw new Error('not used'); }, createProject: async () => { throw new Error('not used'); },
    ensureManager: async () => { throw new Error('not used'); },
  });
  const away = new Away(store, () => {});
  const orders = new Orders({ store, userName: 'Martin', publish: () => {}, tierOf: () => undefined, tell: () => {} });
  const make = (id: string, role: 'manager' | undefined, parentId: string | null) => {
    store.createSession({ id, project: 'p', runner: 'local', title: role ? 'Manager: p' : 'Worker', parentId, permissionMode: 'default', ...(role ? { role } : {}) });
    const pushed: string[] = [];
    const session = new Session({
      info: store.getSession(id)!, store, publish: () => {}, userName: 'Martin', management, away, orders, devShip: null,
      runner: { cwd: '.', currentBranch: async () => null, ...(o.ownRepo ? { gitState: async () => ({ head: 'main', config: 'remote.origin.url https://github.com/o/r.git', refs: '' }) } : {}) } as never,
      sensitive: { commandPatterns: [String.raw`\bgh\s+pr\s+merge\b`], pathPatterns: ['secrets/'], mcpTools: [PROD] },
      gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    });
    const s = session as unknown as { q: unknown; onMessage(m: unknown): void; input: { push(t: string): void } };
    s.q = {};
    s.input = { push: (t: string) => pushed.push(t) };
    store.updateSession(id, { status: 'running' });
    const pre = async () => (await session.claudeOptions({ onLine: () => {}, onStderr: () => {} })).hooks!.PreToolUse![0]!.hooks[0]!;
    return {
      pushed,
      /** canUseTool's path: the permission step Claude Code reaches after the hook's "ask". */
      call: (toolName: string, input: Record<string, unknown>, o: { toolUseID?: string; agentID?: string; requestId?: string } = {}) => (session as unknown as {
        onPermission(t: string, i: Record<string, unknown>, o: object): Promise<Result>;
      }).onPermission(toolName, input, { signal: new AbortController().signal, ...o }),
      /** Ledung's PreToolUse answer: allow, ask, deny, or none (left to Claude Code). */
      hook: async (toolName: string, input: Record<string, unknown>, toolUseId: string, extra: Record<string, unknown> = {}) => {
        const out = await (await pre())({ hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: input, ...extra } as never, toolUseId, { signal: new AbortController().signal }) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
        return { decision: out.hookSpecificOutput?.permissionDecision ?? 'none', reason: out.hookSpecificOutput?.permissionDecisionReason ?? '' };
      },
      /** The end of a turn, as Claude Code's stream gives it. */
      turnEnds: () => s.onMessage({ type: 'result', subtype: 'success', num_turns: 1, result: '', session_id: 'x', total_cost_usd: 0, usage: {} }),
    };
  };
  const mgr = make('mgr', 'manager', null);
  const worker = make('w', undefined, 'mgr');
  const asked = () => store.listQuestions(100).filter((q) => q.details?.refusal?.held === 'prompt');
  const settle = <T>(p: Promise<T>) => Promise.race([p, new Promise<'waiting'>((r) => setTimeout(() => r('waiting'), 50))]);
  return { store, away, orders, mgr, worker, asked, settle };
}

const msg = (r: Result | 'waiting') => (r === 'waiting' ? '' : r.message ?? '');

test("#308: a manager's own AskUserQuestion and ExitPlanMode are declined at once, pointing at ask_user, present or away; a worker's stay prompts", async () => {
  const t = setup();
  for (const awayNow of [false, true]) {
    if (awayNow) t.away.start(later(), ['merge']);
    const q = await t.settle(t.mgr.call('AskUserQuestion', { questions: [{ question: 'Merge?', options: [{ label: 'Yes' }, { label: 'No' }] }] }, { toolUseID: `ask-${awayNow}` }));
    assert.equal(q !== 'waiting' && q.behavior, 'deny', 'returned at once');
    assert.match(msg(q), /Ledung declined AskUserQuestion/);
    assert.match(msg(q), /ask_user \(mcp__ledung__ask_user\)/);
    const plan = await t.settle(t.mgr.call('ExitPlanMode', { plan: 'Do it' }, { toolUseID: `plan-${awayNow}` }));
    assert.equal(plan !== 'waiting' && plan.behavior, 'deny');
    assert.match(msg(plan), /Ledung declined ExitPlanMode.*ask_user/);
    assert.equal(t.store.pendingPermissions().length, 0, 'no prompt');
    assert.notEqual(t.store.getSession('mgr')!.status, 'waiting');
    if (awayNow) t.away.stop();
  }
  // The positive branch: the same calls from a worker are prompts, to its manager, as before.
  assert.equal(await t.settle(t.worker.call('AskUserQuestion', { questions: [] }, { toolUseID: 'w-ask' })), 'waiting');
  assert.equal(await t.settle(t.worker.call('ExitPlanMode', { plan: 'x' }, { toolUseID: 'w-plan' })), 'waiting');
  assert.equal(t.store.pendingPermissions().filter((p) => p.sessionId === 'w').length, 2);
  assert.equal(t.store.listQuestions(100).length, 0, 'no question for any of them');
});

test("#308: a manager's own sensitive non-shell call and settings change return at once as a question to Martin, with the rule a prompt would have shown", async () => {
  const t = setup();
  for (const [toolName, input, rule] of [
    [PROD, { sql: 'select 1' }, /mcp__prod__run/],
    ['Edit', SECRET, /secrets\//],
    [SETTINGS, { project: 'p', managerGrant: 'anything' }, /settings/],
  ] as const) {
    const out = await t.settle(t.mgr.call(toolName, { ...input }, { toolUseID: `${toolName}-1` }));
    assert.equal(out !== 'waiting' && out.behavior, 'deny', `${toolName}: returned at once`);
    const q = t.asked().find((x) => x.details!.refusal!.toolName === toolName)!;
    assert.ok(q, `${toolName}: a question`);
    assert.equal(q.addressedTo, 'user');
    assert.equal(q.status, 'open');
    assert.match(q.details!.refusal!.reason, rule);
    assert.match(q.question, /needs your allow/);
    assert.match(msg(out), new RegExp(`^Waiting for Martin's allow as Ledung question #${q.id}; this call did not run`));
    assert.doesNotMatch(msg(out), /^Permission for this action was denied/, 'never read as a classifier refusal');
    // Allow always names an exact shell command: a non-shell call is offered Allow once and Deny (as for #225).
    assert.deepEqual(q.options, ['Allow once', 'Deny']);
  }
  assert.equal(t.store.pendingPermissions().length, 0, 'no prompt');
  assert.notEqual(t.store.getSession('mgr')!.status, 'waiting');
});

test('#308: messages reach the manager while each of these questions is open; before, the prompt held them', async () => {
  for (const [toolName, input] of [
    ['AskUserQuestion', { questions: [] }],
    ['ExitPlanMode', { plan: 'x' }],
    [PROD, { sql: 'select 1' }],
    ['Edit', SECRET],
    [SETTINGS, { project: 'p', managerGrant: 'anything' }],
  ] as const) {
    const t = setup();
    t.store.addInbox('mgr', 'manager:w', 'Worker finished: PR #12 is ready.');
    const out = await t.settle(t.mgr.call(toolName, { ...input }, { toolUseID: 'x' }));
    assert.equal(out !== 'waiting' && out.behavior, 'deny', `${toolName}: returned at once`);
    assert.equal(t.mgr.pushed.length, 0, 'nothing pushed in the middle of the turn');
    t.mgr.turnEnds();
    assert.equal(t.store.undeliveredInbox('mgr').length, 0, `${toolName}: the worker's report was delivered`);
    assert.equal(t.mgr.pushed.length, 1);
    // The question, where there is one, is still open: the inbox did not wait for Martin's answer.
    for (const q of t.asked()) assert.equal(q.status, 'open');
  }
  // The positive branch: a worker's prompt still holds its own inbox, as before.
  const t = setup();
  t.store.addInbox('w', 'manager:mgr', 'Carry on.');
  assert.equal(await t.settle(t.worker.call(PROD, { sql: 'select 1' }, { toolUseID: 'y' })), 'waiting');
  t.worker.turnEnds();
  assert.equal(t.store.undeliveredInbox('w').length, 1, "a worker's prompt still holds its inbox");
});

test("#308: Martin's Allow once lets the manager's exact retry through once; a changed call, a second retry or a subagent's call is not", async () => {
  const t = setup();
  await t.settle(t.mgr.call(PROD, { sql: 'select 1' }, { toolUseID: 'p-1' }));
  const [q] = t.asked();
  assert.notEqual((await t.mgr.hook(PROD, { sql: 'select 1' }, 'early')).decision, 'allow', 'not before Martin answers');
  assert.ok(t.store.answerQuestion(q!.id, 'Allow once', 'user'));
  assert.notEqual((await t.mgr.hook(PROD, { sql: 'drop table x' }, 'changed')).decision, 'allow', 'another call: not covered');
  assert.notEqual((await t.mgr.hook(PROD, { sql: 'select 1' }, 'sub', { agent_id: 'agent-1' })).decision, 'allow', "a subagent's identical call");
  const retry = await t.mgr.hook(PROD, { sql: 'select 1' }, 'retry');
  assert.equal(retry.decision, 'allow', 'the exact retry');
  assert.match(retry.reason, new RegExp(`question #${q!.id}`));
  assert.notEqual((await t.mgr.hook(PROD, { sql: 'select 1' }, 'again')).decision, 'allow', 'a second run');
  // Claude Code still bringing the let-through retry to the permission step: allowed on that answer, not asked again.
  assert.deepEqual(await t.settle(t.mgr.call(PROD, { sql: 'select 1' }, { toolUseID: 'retry' })), { behavior: 'allow', updatedInput: { sql: 'select 1' } });
  assert.equal(t.asked().length, 1, 'no new question');
  // The positive branch: the same call under an id no answer let through is asked again, as a new question.
  assert.equal((await t.settle(t.mgr.call(PROD, { sql: 'select 1' }, { toolUseID: 'later' })) as Result).behavior, 'deny');
  assert.equal(t.asked().length, 2);
});

test("#308: Deny grants nothing, a repeat while the question is open makes no second one, and the answers say what they mean", async () => {
  const t = setup();
  await t.settle(t.mgr.call('Edit', SECRET, { toolUseID: 'e-1' }));
  const [q] = t.asked();
  const again = await t.settle(t.mgr.call('Edit', SECRET, { toolUseID: 'e-2' }));
  assert.match(msg(again), new RegExp(`^Still waiting for Martin's allow as Ledung question #${q!.id}, which is still open`));
  assert.equal(t.asked().length, 1, 'no second question');
  t.store.answerQuestion(q!.id, 'Deny', 'user');
  assert.notEqual((await t.mgr.hook('Edit', SECRET, 'after-deny')).decision, 'allow');
  assert.match(refusalAnswerText(t.store.getQuestion(q!.id)!, 'Martin'), /^Martin declined the call Ledung asked them about/);
  // The positive branch: another such call is its own question, and its Allow once says to retry if still needed.
  await t.settle(t.mgr.call('Edit', { ...SECRET, new_string: 'c' }, { toolUseID: 'e-3' }));
  const other = t.asked().find((x) => x.id !== q!.id)!;
  t.store.answerQuestion(other.id, 'Allow once', 'user');
  const yes = refusalAnswerText(t.store.getQuestion(other.id)!, 'Martin');
  assert.match(yes, /^Martin allowed, once, the call Ledung asked them about/);
  assert.match(yes, /If it is still needed, retry exactly this call now, one time, unchanged/);
  assert.doesNotMatch(yes, /classifier|away mode/);
});

test("#308: what keeps the prompt: a worker's call, a shell one too, and a re-sent request", async () => {
  const t = setup();
  assert.equal(await t.settle(t.worker.call(PROD, { sql: 'select 1' }, { toolUseID: 'w' })), 'waiting', "a worker's sensitive call");
  assert.equal(await t.settle(t.worker.call('Bash', { command: MERGE }, { toolUseID: 'b' })), 'waiting', "a worker's sensitive shell command (#820 is the manager's own only)");
  // A manager's prompt from before the update, which the host re-sends after the restart: the one on screen stays.
  t.store.createPermission({ id: 'old', sessionId: 'mgr', toolName: PROD, input: { sql: 'select 1' }, title: null, reason: null, requestId: 'req-1', sensitive: 'mcp__prod__run' });
  assert.equal(await t.settle(t.mgr.call(PROD, { sql: 'select 1' }, { toolUseID: 'r', requestId: 'req-1' })), 'waiting', 'a re-sent request');
  assert.equal(t.asked().length, 0, 'no question for any of them');
  assert.deepEqual(t.store.pendingPermissions().map((p) => p.sessionId).sort(), ['mgr', 'w', 'w']);
  // The positive branch on the same sessions: the manager's own new call is a question, at once.
  assert.equal((await t.settle(t.mgr.call(PROD, { sql: 'select 1' }, { toolUseID: 'n' })) as Result).behavior, 'deny');
  assert.equal(t.asked().length, 1);
});

// --- A manager's ordinary calls (issue #816) -------------------------------------------------------------
// The issue's evidence: in Ask mode, a line appended to its own notes with Bash, and a file read outside its folder,
// each stopped a manager's turn and inbox for a whole night.

const NOTE = { command: 'echo done >> notes.md', description: 'Append to notes' };
const OUTSIDE = { file_path: '/elsewhere/process.md' };

test("#816: a manager's own ordinary call returns at once as a question, present or away, and messages reach it meanwhile", async () => {
  for (const awayNow of [false, true]) for (const [toolName, input] of [['Bash', NOTE], ['Read', OUTSIDE]] as const) {
    const t = setup();
    if (awayNow) t.away.start(later(), ['merge']);
    t.store.addInbox('mgr', 'manager:w', 'Worker finished: PR #12 is ready.');
    const out = await t.settle(t.mgr.call(toolName, { ...input }, { toolUseID: 'x' }));
    assert.equal(out !== 'waiting' && out.behavior, 'deny', `${toolName}, away ${awayNow}: returned at once`);
    assert.equal(t.store.pendingPermissions().length, 0, 'no prompt');
    assert.notEqual(t.store.getSession('mgr')!.status, 'waiting');
    const [q] = t.asked();
    assert.equal(q!.addressedTo, 'user');
    assert.deepEqual(q!.options, ['Allow once', 'Allow always', 'Deny']);
    assert.match(q!.details!.refusal!.reason, /permission mode is Ask/);
    assert.match(msg(out), new RegExp(`^Waiting for Martin's allow as Ledung question #${q!.id}; this call did not run`));
    t.mgr.turnEnds();
    assert.equal(t.mgr.pushed.length, 1, 'the message was delivered');
    assert.equal(t.store.undeliveredInbox('mgr').length, 0);
    assert.equal(t.store.getQuestion(q!.id)!.status, 'open', 'while the question is still open');
  }
  // The positive branch: a worker's same call is still a prompt, to its manager.
  const t = setup();
  assert.equal(await t.settle(t.worker.call('Bash', NOTE, { toolUseID: 'w' })), 'waiting');
  assert.deepEqual(t.store.pendingPermissions().map((p) => [p.sessionId, p.addressedTo]), [['w', 'mgr']]);
  assert.equal(t.asked().length, 0);
});

test("#816: Allow once lets the manager's exact ordinary retry through once, also when Claude Code asks for it again", async () => {
  for (const [toolName, input, changed] of [['Bash', NOTE, { command: 'echo done >> notes.md; rm x' }], ['Read', OUTSIDE, { file_path: '/elsewhere/other.md' }]] as const) {
    const t = setup();
    await t.settle(t.mgr.call(toolName, { ...input }, { toolUseID: '1' }));
    const [q] = t.asked();
    assert.notEqual((await t.mgr.hook(toolName, { ...input }, 'early')).decision, 'allow', 'not before the answer');
    t.store.answerQuestion(q!.id, 'Allow once', 'user');
    assert.notEqual((await t.mgr.hook(toolName, { ...changed }, 'changed')).decision, 'allow', 'another call');
    assert.equal((await t.mgr.hook(toolName, { ...input }, 'retry')).decision, 'allow', `${toolName}: the exact retry`);
    assert.deepEqual(await t.settle(t.mgr.call(toolName, { ...input }, { toolUseID: 'retry' })), { behavior: 'allow', updatedInput: input });
    assert.notEqual((await t.mgr.hook(toolName, { ...input }, 'again')).decision, 'allow', 'a second run');
    assert.equal(t.asked().length, 1);
  }
});

test('#816: Allow always covers exactly this call, a non-shell one too, until it is on the sensitive list', async () => {
  const t = setup();
  for (const [toolName, input] of [['Bash', NOTE], ['Read', OUTSIDE]] as const) {
    await t.settle(t.mgr.call(toolName, { ...input }, { toolUseID: toolName }));
    const q = t.asked().find((x) => x.details!.refusal!.toolName === toolName)!;
    t.store.answerQuestion(q.id, 'Allow always', 'user');
    assert.equal(recordAllowAlways(t.store, t.store.getQuestion(q.id)!, 'Martin'), true);
    for (const id of ['a', 'b']) assert.equal((await t.mgr.hook(toolName, { ...input }, `${toolName}-${id}`)).decision, 'allow', `${toolName}: every time`);
  }
  assert.notEqual((await t.mgr.hook('Read', { ...OUTSIDE, limit: 5 }, 'other')).decision, 'allow', 'another input');
  assert.notEqual((await t.mgr.hook('Edit', { ...OUTSIDE }, 'tool')).decision, 'allow', 'another tool');
  // A plain rule never lets a call past the sensitive list: such a call still reaches the person.
  t.store.addAllowedCall({ project: 'p', toolName: PROD, command: '{"sql":"select 1"}', sensitive: false, allowedBy: 'Martin', questionId: 1 });
  assert.equal((await t.mgr.hook(PROD, { sql: 'select 1' }, 'prod')).decision, 'ask');
});

test("#816: a subagent's ordinary call is told apart: only a subagent's retry is let through, and the manager is told so", async () => {
  const t = setup();
  await t.settle(t.mgr.call('Bash', NOTE, { toolUseID: 's', agentID: 'agent-1' }));
  const [q] = t.asked();
  t.store.answerQuestion(q!.id, 'Allow once', 'user');
  assert.match(refusalAnswerText(t.store.getQuestion(q!.id)!, 'Martin'), /only a subagent's retry is let through/);
  assert.notEqual((await t.mgr.hook('Bash', NOTE, 'own')).decision, 'allow');
  assert.equal((await t.mgr.hook('Bash', NOTE, 'sub', { agent_id: 'agent-2' })).decision, 'allow');
});

test("#816: a manager's ordinary prompt the host re-sends after a restart stays the prompt on screen", async () => {
  const t = setup();
  t.store.createPermission({ id: 'old', sessionId: 'mgr', toolName: 'Bash', input: NOTE, title: null, reason: null, requestId: 'req-1', sensitive: null });
  assert.equal(await t.settle(t.mgr.call('Bash', NOTE, { toolUseID: 'r', requestId: 'req-1' })), 'waiting');
  assert.equal(t.asked().length, 0);
});

// A sandboxed command's network access: Claude Code asks it (`SandboxNetworkAccess`, input `host`) with no PreToolUse
// hook before it (seen on Claude Code 2.1.356, code review of PR #819), so its answer must be found at the request.
const NET = 'SandboxNetworkAccess';

test('#816: with no hook call before it, Allow once lets the same call through once, under a new id, and the third is asked', async () => {
  const t = setup();
  const first = await t.settle(t.mgr.call(NET, { host: 'example.com' }, { toolUseID: 'n1' }));
  assert.match(msg(first), /run the command that needed the network again/);
  // The command's output says only "user denied": the manager is told of the open question by message, once per question.
  const told = () => t.store.undeliveredInbox('mgr').map((m) => m.text);
  assert.equal(told().length, 1);
  assert.match(told()[0]!, /network access to example\.com was not refused by Martin.*question #\d+/);
  const [q] = t.asked();
  assert.deepEqual(q!.options, ['Allow once', 'Allow always', 'Deny']);
  assert.equal((await t.settle(t.mgr.call(NET, { host: 'example.com' }, { toolUseID: 'n2' })) as Result).behavior, 'deny', 'not before the answer');
  assert.equal(told().length, 1, 'the same call again: no second message');
  t.store.answerQuestion(q!.id, 'Allow once', 'user');
  assert.match(refusalAnswerText(t.store.getQuestion(q!.id)!, 'Martin'), /allowed once the network access .*example\.com.*run the command that needed it again/s);
  assert.equal((await t.settle(t.mgr.call(NET, { host: 'other.com' }, { toolUseID: 'n3' })) as Result).behavior, 'deny', 'another host');
  assert.deepEqual(await t.settle(t.mgr.call(NET, { host: 'example.com' }, { toolUseID: 'n4' })), { behavior: 'allow', updatedInput: { host: 'example.com' } });
  assert.equal((await t.settle(t.mgr.call(NET, { host: 'example.com' }, { toolUseID: 'n5' })) as Result).behavior, 'deny', 'the third is asked');
  assert.equal(t.asked().filter((x) => x.details!.refusal!.input.host === 'example.com').length, 2);
});

test('#816: with no hook call before it, Allow always lets the same call through every time, another host is asked, and a sensitive call with only a plain rule too', async () => {
  const t = setup();
  await t.settle(t.mgr.call(NET, { host: 'example.com' }, { toolUseID: 'n1' }));
  const q = t.store.getQuestion(t.asked()[0]!.id)!;
  // A worker's same call before the person's answer: a prompt to its manager.
  assert.equal(await t.settle(t.worker.call(NET, { host: 'example.com' }, { toolUseID: 'w1' })), 'waiting');
  t.store.answerQuestion(q.id, 'Allow always', 'user');
  assert.equal(recordAllowAlways(t.store, t.store.getQuestion(q.id)!, 'Martin'), true);
  assert.match(refusalAnswerText(t.store.getQuestion(q.id)!, 'Martin'), /allowed always the network access .*every session of this project/s);
  for (const id of ['n2', 'n3']) assert.equal((await t.settle(t.mgr.call(NET, { host: 'example.com' }, { toolUseID: id })) as Result).behavior, 'allow', id);
  assert.equal((await t.settle(t.worker.call(NET, { host: 'example.com' }, { toolUseID: 'w2' })) as Result).behavior, 'allow', "a worker's too: every session of the project");
  assert.equal((await t.settle(t.mgr.call(NET, { host: 'other.com' }, { toolUseID: 'n4' })) as Result).behavior, 'deny', 'another host');
  assert.equal(t.asked().length, 2);
  // Sensitive, with only a plain rule: still the person's, a worker's still a prompt.
  t.store.addAllowedCall({ project: 'p', toolName: PROD, command: '{"sql":"select 1"}', sensitive: false, allowedBy: 'Martin', questionId: q.id });
  assert.equal((await t.settle(t.mgr.call(PROD, { sql: 'select 1' }, { toolUseID: 's1' })) as Result).behavior, 'deny');
  assert.equal(await t.settle(t.worker.call(PROD, { sql: 'select 1' }, { toolUseID: 's2' })), 'waiting');
  assert.equal(t.asked().length, 3);
});

test("#816: an answer on a command does not cover its network access asked under the command's own id", async () => {
  const t = setup();
  await t.settle(t.mgr.call('Bash', NOTE, { toolUseID: 'b1' }));
  t.store.answerQuestion(t.asked()[0]!.id, 'Allow once', 'user');
  assert.equal((await t.mgr.hook('Bash', NOTE, 'b2')).decision, 'allow');
  assert.equal((await t.settle(t.mgr.call(NET, { host: 'example.com' }, { toolUseID: 'b2' })) as Result).behavior, 'deny');
  assert.equal((await t.settle(t.mgr.call('Bash', NOTE, { toolUseID: 'b2' })) as Result).behavior, 'allow', 'the command itself is');
});

test("#816: a network question closed before the turn ends brings no 'still waiting': only the answer is delivered", async () => {
  const delivered = (t: ReturnType<typeof setup>) => t.store.listMessages('mgr', { limit: 50 }).filter((m) => m.kind === 'user').map((m) => `${m.data.text}\n${m.data.context ?? ''}`);
  for (const [answer, says] of [['Allow once', /allowed once the network access/], ['Allow always', /allowed always the network access/], ['Deny', /declined the call/]] as const) {
    const t = setup();
    // Another question's notice, still open, and an ordinary message: both stay.
    await t.settle(t.mgr.call(NET, { host: 'open.com' }, { toolUseID: 'o' }));
    await t.settle(t.mgr.call(NET, { host: 'example.com' }, { toolUseID: 'n' }));
    t.store.addInbox('mgr', 'manager:w', 'Worker finished.');
    const q = t.asked().find((x) => x.details!.refusal!.input.host === 'example.com')!;
    assert.ok(t.store.undeliveredInbox('mgr').some((i) => i.text.includes(`question #${q.id};`)), 'queued while it is open');
    t.store.answerQuestion(q.id, answer, 'user');
    t.mgr.turnEnds();
    const [got, ...more] = delivered(t);
    assert.equal(more.length, 0);
    assert.match(got!, says, answer);
    assert.doesNotMatch(got!, new RegExp(`Waiting for Martin's allow as Ledung question #${q.id}\\b`), answer);
    assert.doesNotMatch(got!, /network access to example\.com was not refused/, answer);
    assert.match(got!, /network access to open\.com was not refused by Martin/, 'the open one is still told');
    assert.match(got!, /Worker finished/);
  }
  // Withdrawn before the turn ends: nothing at all.
  const t = setup();
  await t.settle(t.mgr.call(NET, { host: 'example.com' }, { toolUseID: 'n' }));
  assert.equal(t.store.undeliveredInbox('mgr').length, 1);
  t.store.withdrawQuestion(t.asked()[0]!.id, 'No longer needed.');
  t.mgr.turnEnds();
  assert.equal(delivered(t).length, 0);
  // The positive branch: still open when the turn ends, it is delivered.
  const o = setup();
  await o.settle(o.mgr.call(NET, { host: 'example.com' }, { toolUseID: 'n' }));
  o.mgr.turnEnds();
  assert.match(delivered(o)[0]!, /Waiting for Martin's allow as Ledung question #\d+/);
});

test('#816: Allow once on a sensitive non-shell call that comes with no hook before it lets it through once', async () => {
  const t = setup();
  const call = async (toolUseID: string) => (await t.settle(t.mgr.call(PROD, { sql: 'select 1' }, { toolUseID })) as Result).behavior;
  assert.equal(await call('1'), 'deny');
  t.store.answerQuestion(t.asked()[0]!.id, 'Allow once', 'user');
  assert.equal(await call('2'), 'allow');
  assert.equal(await call('3'), 'deny');
  assert.equal(t.asked().length, 2, 'the third is a new question');
});

// --- A manager's sensitive shell command while Martin is not marked away (issue #820) --------------------
// The issue: such a command opened a prompt that held the manager's turn and inbox; going to bed without setting Away
// left it there all night. Its Done list: a question at once, the command run only on the answer, exactly it, once.

test("#820: not away, a manager's own sensitive shell command returns at once as a question, and messages reach it meanwhile", async () => {
  for (const toolName of ['Bash', 'PowerShell']) for (const back of [false, true]) {
    const t = setup();
    // Never away, or back from it.
    if (back) { t.away.start(later(), ['merge']); t.away.end(); }
    t.store.addInbox('mgr', 'manager:w', 'Worker finished: PR #12 is ready.');
    assert.equal((await t.mgr.hook(toolName, { command: MERGE }, 'x')).decision, 'ask', 'the premise: on the sensitive list');
    const out = await t.settle(t.mgr.call(toolName, { command: MERGE }, { toolUseID: 'x' }));
    assert.equal(out !== 'waiting' && out.behavior, 'deny', `${toolName}: returned at once, not run`);
    assert.equal(t.store.pendingPermissions().length, 0, 'no prompt');
    assert.notEqual(t.store.getSession('mgr')!.status, 'waiting');
    const [q] = t.asked();
    assert.equal(q!.addressedTo, 'user');
    assert.equal(q!.details!.refusal!.toolName, toolName);
    assert.deepEqual(q!.options, ['Allow once', 'Allow always, though sensitive', 'Deny']);
    assert.match(q!.question, /gh pr merge 12 -R o\/r --merge/, 'the whole command is shown');
    assert.match(msg(out), new RegExp(`^Waiting for Martin's allow as Ledung question #${q!.id}; this call did not run`));
    assert.doesNotMatch(msg(out), /away mode/i);
    t.mgr.turnEnds();
    assert.equal(t.mgr.pushed.length, 1, 'the message was delivered');
    assert.equal(t.store.undeliveredInbox('mgr').length, 0);
    assert.equal(t.store.getQuestion(q!.id)!.status, 'open', 'while the question is still open');
    // The same command again raises no second question.
    assert.match(msg(await t.settle(t.mgr.call(toolName, { command: MERGE }, { toolUseID: 'y' }))), /^Still waiting for Martin's allow/);
    assert.equal(t.asked().length, 1);
    t.away.stop();
  }
});

test('#820: Allow once lets exactly that command through once, also when Claude Code asks for it again', async () => {
  const t = setup();
  const merge = { command: MERGE };
  await t.settle(t.mgr.call('Bash', merge, { toolUseID: '1' }));
  const [q] = t.asked();
  assert.equal((await t.mgr.hook('Bash', merge, 'early')).decision, 'ask', 'not before the answer');
  t.store.answerQuestion(q!.id, 'Allow once', 'user');
  for (const command of ['gh pr merge 13 -R o/r --merge', `${MERGE} --admin`, `${MERGE} && echo done`]) {
    assert.equal((await t.mgr.hook('Bash', { command }, command)).decision, 'ask', `another command: ${command}`);
  }
  assert.equal((await t.mgr.hook('PowerShell', merge, 'ps')).decision, 'ask', 'another shell');
  assert.equal((await t.mgr.hook('Bash', merge, 'sub', { agent_id: 'agent-1' })).decision, 'ask', "a subagent's");
  assert.equal((await t.mgr.hook('Bash', merge, 'retry')).decision, 'allow', 'the exact retry');
  assert.deepEqual(await t.settle(t.mgr.call('Bash', merge, { toolUseID: 'retry' })), { behavior: 'allow', updatedInput: merge });
  assert.equal(t.asked().length, 1);
  assert.equal((await t.mgr.hook('Bash', merge, 'again')).decision, 'ask', 'a second run');
  assert.equal((await t.settle(t.mgr.call('Bash', merge, { toolUseID: 'again' })) as Result).behavior, 'deny');
  assert.equal(t.asked().length, 2, 'is a new question');
});

test("#820: a note on the answer never widens it: after Allow once or Deny with 'merge' in the note, no other merge of that PR runs", async () => {
  const link = 'gh pr merge https://github.com/o/r/pull/12 --merge';
  const other = { command: 'gh pr merge 12 -R o/r --squash' };
  for (const held of ['prompt', 'away']) for (const [answer, retry] of [['Allow once\n\nNote: merge it', 'allow'], ['Deny\n\nNote: I will merge it myself', 'ask']] as const) {
    const t = setup({ ownRepo: true });
    // Held by away mode, which allows no merge here: the same rule for its question.
    if (held === 'away') t.away.start(later(), ['devShip']);
    await t.settle(t.mgr.call('Bash', { command: link }, { toolUseID: '1' }));
    const [q] = t.store.refusalQuestions('mgr');
    assert.equal(q!.details!.refusal!.held, held);
    t.away.end();
    t.store.answerQuestion(q!.id, answer, 'user');
    assert.equal((await t.mgr.hook('Bash', other, 'other')).decision, 'ask', `${answer}: another form of the merge`);
    assert.equal((await t.mgr.hook('Bash', { command: link }, 'retry')).decision, retry, `${answer}: the exact command`);
    assert.equal((await t.mgr.hook('Bash', { command: link }, 'again')).decision, 'ask', `${answer}: a second run`);
    // The positive branch: the same words on the manager's own question about the PR do let that merge through.
    const own = t.store.createQuestion({ sessionId: 'mgr', question: 'PR #12 is ready. Merge it?', options: [], addressedTo: 'user' });
    t.store.answerQuestion(own.id, 'merge it', 'user');
    assert.equal((await t.mgr.hook('Bash', other, 'own')).decision, 'allow');
    t.away.stop();
  }
});

test('#820: a sensitive command an order let through is not asked when Claude Code brings it again; any other is', async () => {
  const t = setup();
  const a = askedQuestion({ question: 'Tonight?', options: ['Not yet', 'Ask me later'], order_commands: [{ command: MERGE }] });
  const q = t.store.createQuestion({ sessionId: 'mgr', question: a.question, options: a.options, addressedTo: 'user', details: a.details });
  t.store.answerQuestion(q.id, 'Confirm order', 'user', null, true);
  t.orders.answered(t.store.getQuestion(q.id)!);
  assert.equal((await t.mgr.hook('Bash', { command: MERGE }, 'o1')).decision, 'allow', 'the order');
  assert.deepEqual(await t.settle(t.mgr.call('Bash', { command: MERGE }, { toolUseID: 'o1' })), { behavior: 'allow', updatedInput: { command: MERGE } });
  assert.equal(t.asked().length, 0);
  assert.equal((await t.settle(t.mgr.call('Bash', { command: MERGE }, { toolUseID: 'o2' })) as Result).behavior, 'deny', 'under an id no order let through');
  assert.equal(t.asked().length, 1);
});

test("#820: a manager's sensitive shell prompt from before the update, re-sent after a restart, stays the prompt on screen", async () => {
  const t = setup();
  t.store.createPermission({ id: 'old', sessionId: 'mgr', toolName: 'Bash', input: { command: MERGE }, title: null, reason: null, requestId: 'req-1', sensitive: 'gh pr merge' });
  assert.equal(await t.settle(t.mgr.call('Bash', { command: MERGE }, { toolUseID: 'r', requestId: 'req-1' })), 'waiting');
  assert.equal(t.asked().length, 0);
  assert.equal(t.store.pendingPermissions().length, 1);
});

// --- With orders (issue #815) ----------------------------------------------------------------------------

test('#815 with #816: a confirmed command runs unasked, also when Claude Code asks for it again; any other call is a question, and its answer puts no order in force', async () => {
  const t = setup();
  const a = askedQuestion({ question: 'Tonight?', options: ['Not yet', 'Ask me later'], order_commands: [{ command: 'npm run ship' }, { command: 'npm run docs' }] });
  const q = t.store.createQuestion({ sessionId: 'mgr', question: a.question, options: a.options, addressedTo: 'user', details: a.details });
  t.store.answerQuestion(q.id, 'Confirm order', 'user', null, true);
  t.orders.answered(t.store.getQuestion(q.id)!);
  const [ship] = t.store.ordersFromQuestion(q.id);
  assert.equal(ship!.command, 'npm run ship');

  assert.equal((await t.mgr.hook('Bash', { command: 'npm run ship' }, 'o1')).decision, 'allow', 'the order');
  // Claude Code's own checks may still bring it to the permission step: allowed on the order, not asked.
  assert.deepEqual(await t.settle(t.mgr.call('Bash', { command: 'npm run ship' }, { toolUseID: 'o1' })), { behavior: 'allow', updatedInput: { command: 'npm run ship' } });
  assert.equal(t.asked().length, 0);
  // The order covers its command only: not its network access under the same id, nor another command.
  assert.equal((await t.settle(t.mgr.call(NET, { host: 'example.com' }, { toolUseID: 'o1' })) as Result).behavior, 'deny');
  assert.equal((await t.settle(t.mgr.call('Bash', NOTE, { toolUseID: 'n1' })) as Result).behavior, 'deny');
  assert.equal(t.asked().length, 2);

  // Allow once beside the orders: it works as ever, gives no order, and the manager is not told that it allows nothing.
  const note = t.asked().find((x) => x.details!.refusal!.toolName === 'Bash')!;
  t.store.answerQuestion(note.id, 'Allow once', 'user', null, true);
  t.orders.answered(t.store.getQuestion(note.id)!);
  assert.equal(t.store.ordersFromQuestion(note.id).length, 0);
  t.mgr.turnEnds();
  const got = t.store.listMessages('mgr', { limit: 50 }).filter((m) => m.kind === 'user').map((m) => `${m.data.text}\n${m.data.context ?? ''}`).join('\n');
  // The premise: the confirmed question's answer does carry the line about orders.
  assert.match(got, /Ledung put 2 orders in force/);
  assert.match(got, /Martin allowed, once, the call Ledung asked them about/);
  assert.doesNotMatch(got, new RegExp(`question #${note.id} puts no order in force`));
  assert.equal((await t.mgr.hook('Bash', NOTE, 'n2')).decision, 'allow', 'the exact retry');
  assert.equal((await t.mgr.hook('Bash', { command: 'npm run docs' }, 'o2')).decision, 'allow', 'the other order still stands');
});
