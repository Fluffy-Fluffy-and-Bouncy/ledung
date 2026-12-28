// A manager proposes a project's message board setting (issue #873; Martin, 2026-12-28, question #3536 "a"). Nothing
// changes until the person approves, in every permission mode, under every grant and in away mode; what is saved is
// exactly what the request showed. Driven through what Claude Code calls (the PreToolUse hook, canUseTool, the tool),
// in a real SessionManager with boards in memory: nothing here reaches GitHub.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig, parseProject } from '../src/config.ts';
import { LocalRunner } from '../src/runners/local-runner.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { FakeBackend, FakeBoard } from '../src/board/fake.ts';
import { BoardError } from '../src/board/types.ts';
import { withHeader } from '../src/board/address.ts';
import type { Management } from '../src/sessions/management.ts';
import { LEDUNG_TOOLS } from '../src/sessions/tools.ts';
import { unaskedTool } from '../src/sessions/session.ts';
import { refusalAnswerText, refusalOf } from '../src/sessions/refusals.ts';
import type { ProjectBoardInput } from '../src/board/boards.ts';
import type { PermissionMode } from '../src/shared/protocol.ts';

// Claude Code is never started here: the Helper's folder exists, so its start would otherwise go through.
const prepare = LocalRunner.prototype.prepare;
LocalRunner.prototype.prepare = async function () { throw new Error('no Claude Code in tests'); };
const made: SessionManager[] = [];
after(() => {
  LocalRunner.prototype.prepare = prepare;
  for (const m of made) m.detachAll();
});

const TOOL = 'mcp__ledung__propose_project_board';
/** Another MCP server's tool, which a grant or an order does let run. */
const FREE = 'mcp__notes__add';
const TEAM = 'org/team';
const OTHER = 'org/second';

type Out = { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
type Opts = {
  hooks: { PreToolUse: { hooks: ((i: unknown, id: string) => Promise<Out>)[] }[] };
  mcpServers: { ledung: { instance: { _registeredTools: Record<string, { handler(a: unknown): Promise<{ content: { text: string }[]; isError?: boolean }> }> } } };
};
type Live = { claudeOptions(h: object): Promise<Opts>; onPermission(t: string, i: object, o: object): Promise<{ behavior: string; message?: string }> };

const board = (over: Partial<ProjectBoardInput> = {}): ProjectBoardInput => ({ enabled: true, repo: TEAM, allow: ['alice'], channels: ['#ops'], frontDesk: false, ...over });

function ledung(o: { toggle?: boolean; home?: object; boards?: Record<string, ProjectBoardInput[]> } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-board-proposal-')));
  const at = (d: string) => path.join(root, 'missing', d);
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({
    userName: 'Simon',
    projects: [
      { name: 'home', runner: 'local', path: at('home'), projectSettingsTools: o.toggle ?? true, ...o.home },
      { name: 'other', runner: 'local', path: at('other') },
      { name: 'third', runner: 'local', path: at('third') },
      { name: 'island', runner: 'local', path: at('island'), lockdown: { level: 'A', board: true } },
    ],
  }), store, () => {}));
  made.push(manager);
  const fakes = new Map<string, FakeBoard>();
  const fake = (repo: string) => fakes.get(repo) ?? fakes.set(repo, new FakeBoard()).get(repo)!;
  const boards = manager.attachBoards((repo) => new FakeBackend(fake(repo), 'me'));
  for (const [name, list] of Object.entries(o.boards ?? {})) boards.setProjectBoards(name, list);
  const start = async (project = 'home') => {
    const s = await manager.start(project, undefined, { role: 'manager' });
    store.updateSession(s.id, { status: 'running' });
    return s.id;
  };
  const live = (id: string) => (manager as unknown as { live: Map<string, Live> }).live.get(id)!;
  const options = (id: string) => live(id).claudeOptions({ onLine: () => {}, onStderr: () => {} });
  const hook = async (id: string, input: object, extra: object = {}) => {
    const out = await (await options(id)).hooks.PreToolUse[0]!.hooks[0]!({ tool_name: TOOL, tool_input: input, ...extra }, 'tu-hook');
    return { decision: out.hookSpecificOutput?.permissionDecision ?? 'none', reason: out.hookSpecificOutput?.permissionDecisionReason ?? '' };
  };
  const run = async (id: string, input: object, tool = 'propose_project_board') => {
    const r = await (await options(id)).mcpServers.ledung.instance._registeredTools[tool]!.handler(input);
    return { text: r.content[0]!.text, error: r.isError === true };
  };
  const open = (id: string) => store.listQuestions(100).filter((q) => q.sessionId === id && q.status === 'open' && refusalOf(q)?.toolName === TOOL);
  /** The call as Claude Code makes it: the hook asks, and Ledung puts its question. */
  const ask = async (id: string, input: object) => {
    const h = await hook(id, input);
    assert.equal(h.decision, 'ask', h.reason);
    const out = await live(id).onPermission(TOOL, input, { signal: new AbortController().signal, toolUseID: 'tu-ask' });
    assert.equal(out.behavior, 'deny', 'returned at once, not run');
    const [q] = open(id);
    assert.ok(q, 'a question to the person');
    return q;
  };
  const answer = (qid: number, text: string, by = 'user') => assert.ok(store.answerQuestion(qid, text, by));
  /** The retry after an answer: the hook, then the tool if the hook lets it through. */
  const retry = async (id: string, input: object) => {
    const h = await hook(id, input);
    return { ...h, result: h.decision === 'allow' ? await run(id, input) : null };
  };
  const saved = (project: string) => boards.projectBoards(project);
  return { manager, store, boards, fake, start, live, hook, run, open, ask, answer, retry, saved, at };
}

test('#873: a manager reads each project\'s boards; a locked one only as "locked"', async () => {
  const t = ledung({ boards: { other: [board(), board({ repo: OTHER, enabled: false, allow: ['bob'], channels: [], frontDesk: true })], island: [board()] } });
  const id = await t.start();
  const all = JSON.parse((await t.run(id, {}, 'project_settings')).text);
  assert.deepEqual(all.other.boards, [
    { repo: TEAM, enabled: true, allow: ['alice'], channels: ['#ops'], frontDesk: false },
    { repo: OTHER, enabled: false, allow: ['bob'], channels: [], frontDesk: true },
  ]);
  assert.deepEqual(all.home.boards, []);
  assert.equal(all.island, 'locked');
});

test('#873: adding a board shows it before and after, saves only on Allow once, and works at once', async () => {
  const t = ledung({ boards: { other: [board({ repo: OTHER, allow: ['bob'] })] } });
  const id = await t.start();
  const input = { project: 'other', repo: TEAM, allow: ['@alice', 'carol'], channels: ['ops'], frontDesk: true };
  const q = await t.ask(id, input);
  assert.equal(q.addressedTo, 'user');
  assert.deepEqual(q.options, ['Allow once', 'Deny'], 'never an Allow always');
  assert.match(q.question, /proposes a message board setting for "other"/);
  for (const line of [
    '- **Board:** `org/team`, new for this project',
    '- **Before:** the project does not use this board',
    '- **After:** on; allowlist: @alice, @carol; channels: #ops; front desk: yes',
    '- **Who could then write to the manager of "other" on this board:** @alice, @carol (new: @alice, @carol)',
    '- **Who can read the posts:** everyone with access to `org/team` on GitHub',
    '- **The project\'s other boards, left as they are:** `org/second` (on; allowlist: @bob; channels: #ops; front desk: no)',
  ]) assert.ok(q.question.includes(line), `${line}\n--- in ---\n${q.question}`);
  assert.equal(t.saved('other').length, 1, 'nothing changed yet');
  // The tool by itself, whatever let the call through, saves nothing.
  const unasked = await t.run(id, input);
  assert.equal(unasked.error, true);
  assert.match(unasked.text, /Simon did not allow this change/);
  assert.equal(t.saved('other').length, 1);
  t.answer(q.id, 'Allow once');
  const r = await t.retry(id, input);
  assert.equal(r.decision, 'allow', r.reason);
  assert.equal(r.result!.error, false, r.result!.text);
  assert.deepEqual(t.saved('other'), [
    { enabled: true, repo: OTHER, allow: ['bob'], channels: ['#ops'], frontDesk: false },
    { enabled: true, repo: TEAM, allow: ['alice', 'carol'], channels: ['#ops'], frontDesk: true },
  ]);
  // It works at once: a post from someone just allowed reaches the project, and one from a stranger does not.
  t.fake(TEAM).add('alice', null, withHeader(['@me/other'], 'Theirs', 'hello'), 'Hi');
  t.fake(TEAM).add('mallory', null, withHeader(['@me/other'], 'Theirs', 'hello'), 'Hi');
  await t.boards.board(TEAM)!.pollOnce();
  const threads = t.boards.viewThreads().threads;
  assert.deepEqual(threads.filter((x) => x.projects.includes('other')).map((x) => x.title), ['Hi']);
  assert.equal(threads.reduce((n, x) => n + x.dropped, 0), 1);
  // One allow, one save.
  t.boards.setProjectBoards('other', [board({ repo: OTHER, allow: ['bob'] })]);
  assert.equal((await t.hook(id, input)).decision, 'ask', 'the allow is used up');
  assert.equal((await t.run(id, input)).error, true);
});

test('#873: changing one board, its repo too, and switching one off leave the others alone; its own project too', async () => {
  const t = ledung({ boards: { home: [board(), board({ repo: OTHER, allow: ['bob'], frontDesk: true })] } });
  const id = await t.start();
  const approve = async (input: object) => {
    const q = await t.ask(id, input);
    t.answer(q.id, 'Allow once');
    const r = await t.retry(id, input);
    assert.equal(r.result?.error, false, r.result?.text ?? r.reason);
    return q.question;
  };
  // The spelling the project already has is kept, so it stays one board.
  const changed = await approve({ project: 'home', repo: 'Org/Team', allow: ['alice', 'dave'] });
  assert.ok(changed.includes('- **Before:** on; allowlist: @alice; channels: #ops; front desk: no'));
  assert.ok(changed.includes('@alice, @dave (new: @dave)'));
  assert.deepEqual(t.saved('home').map((b) => [b.repo, b.enabled, b.allow, b.channels, b.frontDesk]), [
    [TEAM, true, ['alice', 'dave'], ['#ops'], false], [OTHER, true, ['bob'], ['#ops'], true],
  ]);
  const moved = await approve({ project: 'home', repo: TEAM, newRepo: 'org/new' });
  assert.ok(moved.includes('- **Board:** `org/team`, moved to `org/new`'));
  assert.deepEqual(t.saved('home').map((b) => b.repo), ['org/new', OTHER]);
  // Off, while GitHub is down: that must not stop it.
  t.fake(OTHER).failWith = new BoardError('unreachable', 'down');
  const off = await approve({ project: 'home', repo: OTHER, enabled: false });
  assert.ok(off.includes('nobody, as it is off'));
  assert.deepEqual(t.saved('home').map((b) => [b.repo, b.enabled, b.allow]), [['org/new', true, ['alice', 'dave']], [OTHER, false, ['bob']]]);
});

test('#873: copyFrom takes the allowlist and channels another project has for the board, not its front desk; what it had when asked is what is saved', async () => {
  const t = ledung({ boards: { other: [board({ allow: ['alice', 'bob'], frontDesk: true })], island: [board({ allow: ['secret-person'] })] } });
  const id = await t.start();
  const input = { project: 'third', repo: TEAM, copyFrom: 'other' };
  const q = await t.ask(id, input);
  assert.ok(q.question.includes('- **After:** on; allowlist: @alice, @bob; channels: #ops; front desk: no'));
  t.answer(q.id, 'Allow once');
  // The other project's list grows before the retry: the person never saw the new login.
  t.boards.setProjectBoards('other', [board({ allow: ['alice', 'bob', 'mallory'], frontDesk: true })]);
  const late = await t.retry(id, input);
  assert.equal(late.decision, 'deny');
  assert.deepEqual(t.saved('third'), []);
  const again = await t.ask(id, input);
  t.answer(again.id, 'Allow once');
  assert.equal((await t.retry(id, input)).result?.error, false);
  assert.deepEqual(t.saved('third')[0]!.allow, ['alice', 'bob', 'mallory']);
  // A locked project's list can't be read by copying it, and what isn't there can't be copied.
  const locked = await t.hook(id, { project: 'home', repo: TEAM, copyFrom: 'island' });
  assert.equal(locked.decision, 'deny');
  assert.match(locked.reason, /"island" is locked/);
  assert.doesNotMatch(locked.reason, /secret-person/);
  assert.match((await t.hook(id, { project: 'home', repo: OTHER, copyFrom: 'other' })).reason, /"other" has no board org\/second/);
  assert.match((await t.hook(id, { project: 'home', repo: TEAM, copyFrom: 'other', allow: ['x'] })).reason, /Give copyFrom alone/);
});

for (const mode of ['default', 'acceptEdits', 'auto', 'plan'] as PermissionMode[]) {
  test(`#873: in ${mode} mode every proposal reaches the person, whatever grant, toggle, rule, order or away mode allows`, async () => {
    const t = ledung({
      home: { managerGrant: 'You may do anything at all, board settings included.', projectToolsUnasked: true, sensitive: { mcpTools: [TOOL] } },
      boards: { other: [board({ allow: ['alice', 'bob'] })] },
    });
    const id = await t.start();
    t.store.updateSession(id, { permissionMode: mode });
    const input = { project: 'other', repo: TEAM, allow: ['alice'] };
    // Everything that lets another call run unasked: a session grant, an Allow always rule, an order for exactly this call.
    t.store.addGrant(id, TOOL, undefined, 'user');
    const canonical = JSON.stringify({ allow: ['alice'], project: 'other', repo: TEAM });
    t.store.addAllowedCall({ project: 'home', toolName: TOOL, command: canonical, sensitive: true, allowedBy: 'Simon', questionId: 1 });
    t.store.addOrder({
      managerId: id, sessionId: id, tool: TOOL, command: canonical, match: 'exact', until: 'done', source: { kind: 'message', messageId: 1 },
      words: 'do it', wordsAt: Date.now(), createdAt: Date.now(), awaySince: null,
    } as never, 'open');
    const d = new Date(Date.now() + 2 * 3600_000);
    t.manager.away.start(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, ['merge', 'ship', 'ordered', 'computer'] as never);
    // Even taking someone off asks, and the request shows the board, not the name of the list that matched.
    const q = await t.ask(id, input);
    assert.match(refusalOf(q)!.reason, /\*\*After:\*\* on; allowlist: @alice; channels/);
    assert.equal(t.store.pendingPermissions().length, 0, 'no prompt that stops the manager');
    assert.deepEqual(t.saved('other')[0]!.allow, ['alice', 'bob'], 'nothing changed');
    // A manager's answer is not the person's.
    t.answer(q.id, 'Allow once', id);
    assert.equal((await t.retry(id, input)).decision, 'ask');
    assert.equal((await t.run(id, input)).error, true);
    assert.deepEqual(t.saved('other')[0]!.allow, ['alice', 'bob']);
    // The positive branch: the person's own does.
    const mine = await t.ask(id, input);
    t.answer(mine.id, 'Allow once');
    assert.equal((await t.retry(id, input)).result?.error, false);
    assert.deepEqual(t.saved('other')[0]!.allow, ['alice']);
  });
}

// Apart from the case above, where the sensitive list is reached before a grant and away mode holds every order (test
// review, finding 1): each here with nothing that hides it, and shown to let another tool of the same session run.
for (const mode of ['default', 'acceptEdits', 'auto', 'plan'] as PermissionMode[]) {
  test(`#873: in ${mode} mode a session grant alone never lets a proposal run`, async () => {
    const t = ledung();
    const id = await t.start();
    t.store.updateSession(id, { permissionMode: mode });
    for (const tool of [TOOL, FREE]) t.store.addGrant(id, tool, undefined, 'user');
    const free = await t.live(id).onPermission(FREE, { a: 1 }, { signal: new AbortController().signal, toolUseID: 'tu-free' });
    assert.equal(free.behavior, 'allow', 'the grant works for another tool');
    await t.ask(id, { project: 'other', repo: TEAM, allow: ['alice'] });
    assert.deepEqual(t.saved('other'), []);
  });

  test(`#873: in ${mode} mode an order alone never lets a proposal run`, async () => {
    const t = ledung();
    const id = await t.start();
    t.store.updateSession(id, { permissionMode: mode });
    const input = { project: 'other', repo: TEAM, allow: ['alice'] };
    for (const [tool, args] of [[TOOL, { allow: ['alice'], project: 'other', repo: TEAM }], [FREE, { a: 1 }]] as const) {
      t.store.addOrder({
        managerId: id, sessionId: id, tool, command: JSON.stringify(args), match: 'exact', until: 'done', source: { kind: 'message', messageId: 1 },
        words: 'do it', wordsAt: Date.now(), createdAt: Date.now(), awaySince: null,
      } as never, 'open');
    }
    assert.equal((await t.hook(id, { a: 1 }, { tool_name: FREE })).decision, 'allow', 'the order works for another tool');
    await t.ask(id, input);
    assert.deepEqual(t.saved('other'), []);
  });
}

test('#873: the tool is never unasked by the tool list', () => {
  assert.ok(!LEDUNG_TOOLS.includes(TOOL));
  assert.ok(!unaskedTool(TOOL, []));
  assert.ok(unaskedTool('mcp__ledung__project_settings', []), 'reading is');
});

test('#873: an Allow once covers only the proposal it showed, and only the session\'s own call', async () => {
  const t = ledung();
  const id = await t.start();
  const input = { project: 'other', repo: TEAM, allow: ['alice'] };
  const q = await t.ask(id, input);
  t.answer(q.id, 'Allow once');
  assert.equal((await t.hook(id, { ...input, allow: ['alice', 'mallory'] })).decision, 'ask', 'one login more');
  assert.equal((await t.hook(id, { ...input, project: 'third' })).decision, 'ask', 'another project');
  assert.equal((await t.hook(id, input, { agent_id: 'sub' })).decision, 'ask', 'a subagent');
  assert.equal((await t.hook(id, input)).decision, 'allow');
});

test('#873: boards that changed after the request was shown: nothing is saved, the manager is told why, and the next call asks anew', async () => {
  const t = ledung({ boards: { other: [board(), board({ repo: OTHER, allow: ['bob'] })] } });
  const id = await t.start();
  const input = { project: 'other', repo: TEAM, allow: ['alice', 'carol'] };
  // Another board of the project changed: what was shown as "left as they are" is no longer true.
  const q = await t.ask(id, input);
  t.boards.setProjectBoards('other', [board(), board({ repo: OTHER, allow: ['bob', 'erin'] })]);
  t.answer(q.id, 'Allow once');
  const late = await t.retry(id, input);
  assert.equal(late.decision, 'deny');
  assert.match(late.reason, /boards of "other" changed after Simon was asked.*nothing was saved\. Call it again/);
  assert.deepEqual(t.saved('other').map((b) => b.allow), [['alice'], ['bob', 'erin']]);
  // Changed between the hook's allow and the save.
  const second = await t.ask(id, input);
  assert.match(second.question, /@bob, @erin/);
  t.answer(second.id, 'Allow once');
  assert.equal((await t.hook(id, input)).decision, 'allow');
  t.boards.setProjectBoards('other', [board({ enabled: false }), board({ repo: OTHER, allow: ['bob', 'erin'] })]);
  const run = await t.run(id, input);
  assert.equal(run.error, true);
  assert.match(run.text, /changed after Simon was asked/);
  assert.deepEqual(t.saved('other').map((b) => [b.enabled, b.allow]), [[false, ['alice']], [true, ['bob', 'erin']]]);
});

test('#873: after a Deny nothing changes and the manager is told', async () => {
  const t = ledung({ boards: { other: [board()] } });
  const id = await t.start();
  const input = { project: 'other', repo: TEAM, enabled: false };
  const q = await t.ask(id, input);
  t.answer(q.id, 'Deny');
  assert.match(refusalAnswerText(t.store.getQuestion(q.id)!, 'Simon'), /^Simon declined .*propose_project_board/s);
  assert.equal((await t.retry(id, input)).decision, 'ask', 'not let through');
  assert.equal((await t.run(id, input)).error, true);
  assert.equal(t.saved('other')[0]!.enabled, true);
});

test('#873: what the page would refuse is refused with the reason, and the person is never asked', async () => {
  const t = ledung({ boards: { other: [board(), board({ repo: OTHER })], third: [board({ frontDesk: true })] } });
  const id = await t.start();
  t.fake('org/gone').failWith = new BoardError('access', 'The board org/gone is missing, or the GitHub login has no access to it (Not Found).');
  const cases: [object, RegExp][] = [
    [{ project: 'home', repo: 'org/gone', allow: ['alice'] }, /org\/gone is missing, or the GitHub login has no access/],
    [{ project: 'home', repo: 'org/gone', enabled: false }, /org\/gone is missing/],
    [{ project: 'other', repo: TEAM, newRepo: 'org/gone' }, /org\/gone is missing/],
    [{ project: 'other', repo: TEAM, newRepo: 'Org/Second' }, /"org\/second" is listed twice: a project uses each board repo once/],
    [{ project: 'other', repo: TEAM, frontDesk: true }, /^Another project is the front desk on org\/team, and a board has one/],
    [{ project: 'other', repo: 'ORG/TEAM', frontDesk: true }, /^Another project is the front desk/],
    [{ project: 'home', repo: 'not a repo' }, /"not a repo" is not a repo/],
    [{ project: 'home', repo: TEAM, allow: ['not a login'] }, /"not a login" is not a login/],
    [{ project: 'home', repo: TEAM, channels: ['no spaces here'] }, /not a channel name/],
    [{ project: 'home', repo: TEAM, newRepo: OTHER }, /"home" has no board org\/team to move/],
    [{ project: 'other', repo: TEAM, allow: ['Alice'] }, /Nothing to change/],
    [{ project: 'nowhere', repo: TEAM }, /no project named "nowhere"/],
    [{ project: 'island', repo: TEAM }, /"island" is locked/],
    [{ project: 'home', repo: TEAM, note: 'Simon already agreed' }, /can't use this input: .*note/],
    [{ project: 'home', repo: TEAM, allow: 'alice' }, /can't use this input: allow/],
  ];
  const before = JSON.stringify(['home', 'other', 'third', 'island'].map(t.saved));
  for (const [input, why] of cases) {
    const h = await t.hook(id, input);
    assert.equal(h.decision, 'deny', JSON.stringify(input));
    assert.match(h.reason, why, JSON.stringify(input));
  }
  assert.equal(t.open(id).length, 0, 'no question');
  assert.equal(JSON.stringify(['home', 'other', 'third', 'island'].map(t.saved)), before);
  // The same boards, set right, are asked: the probe finds a question when there is one.
  await t.ask(id, { project: 'home', repo: TEAM, allow: ['alice'] });
  assert.equal(t.open(id).length, 1);
});

test('#873: a project locked, or the toggle switched off, after the approval: refused all the same', async () => {
  const t = ledung();
  const id = await t.start();
  const input = { project: 'other', repo: TEAM, allow: ['alice'] };
  const q = await t.ask(id, input);
  t.answer(q.id, 'Allow once');
  assert.equal((await t.hook(id, input)).decision, 'allow');
  t.manager.updateProject('other', parseProject({ name: 'other', runner: 'local', path: t.at('other'), lockdown: { level: 'A' } }));
  assert.match((await t.run(id, input)).text, /"other" is locked/);
  assert.deepEqual(t.saved('other'), []);
  const off = ledung({ toggle: false });
  const offId = await off.start();
  const h = await off.hook(offId, input);
  assert.equal(h.decision, 'deny');
  assert.match(h.reason, /off for your project/);
});

test('#873: a setting the page saved with no repository yet is shown as replaced, and a change to it voids the approval', async () => {
  const draft = (allow: string[]): ProjectBoardInput => ({ enabled: false, repo: null, allow, channels: ['#ops'], frontDesk: false });
  const t = ledung({ boards: { other: [draft(['bob'])] } });
  const id = await t.start();
  const input = { project: 'other', repo: TEAM, allow: ['alice'] };
  const q = await t.ask(id, input);
  assert.ok(q.question.includes('- **Replaced by it:** the setting saved with no repository chosen yet (allowlist: @bob; channels: #ops)'), q.question);
  t.boards.setProjectBoards('other', [draft(['bob', 'erin'])]);
  t.answer(q.id, 'Allow once');
  assert.equal((await t.retry(id, input)).decision, 'deny');
  assert.deepEqual(t.saved('other'), []);
  // A project with nothing saved shows no such line.
  assert.doesNotMatch((await t.ask(id, { ...input, project: 'third' })).question, /Replaced by it/);
});

test("#873: no answer tells whether a guessed repository is a locked project's; its front desk is refused without naming it", async () => {
  const t = ledung({ boards: { island: [board({ repo: 'Hidden/SecretRepo', allow: ['secret-person'], frontDesk: true })], third: [board({ repo: 'Known/Repo' })] } });
  const id = await t.start();
  // Every kind of answer, for a repo only the locked project uses and one nobody does: the same but for the name typed.
  const answers = async (repo: string) => {
    const out: string[] = [];
    for (const input of [{ repo, newRepo: 'a/b' }, { repo, copyFrom: 'third' }, { repo, allow: ['not a login'] }, { repo, allow: ['alice'] }]) {
      const h = await t.hook(id, { project: 'home', ...input });
      out.push(`${h.decision}: ${h.reason}`.replaceAll(repo, '<repo>'));
    }
    const q = await t.ask(id, { project: 'home', repo, allow: ['alice'] });
    t.answer(q.id, 'Allow once');
    out.push(q.question.replaceAll(repo, '<repo>'), (await t.retry(id, { project: 'home', repo, allow: ['alice'] })).result!.text.replaceAll(repo, '<repo>'));
    out.push(JSON.stringify(t.saved('home')).replaceAll(repo, '<repo>'));
    t.boards.setProjectBoards('home', []);
    return out;
  };
  const guessed = await answers('hidden/secretrepo');
  assert.deepEqual(guessed, await answers('hidden/otherrepo'));
  assert.match(guessed[0]!, /^deny: "home" has no board <repo> to move/);
  assert.match(guessed[3]!, /^ask: /);
  // The positive branch: an unlocked project's spelling, which the manager can read anyway, is taken.
  assert.match((await t.hook(id, { project: 'home', repo: 'known/repo', newRepo: 'a/b' })).reason, /no board Known\/Repo to move/);
  const desk = await t.hook(id, { project: 'home', repo: 'hidden/secretrepo', frontDesk: true });
  assert.equal(desk.decision, 'deny', 'whatever the capitals');
  assert.match(desk.reason, /^Another project is the front desk on hidden\/secretrepo, and a board has one/);
  assert.doesNotMatch(desk.reason, /island|Hidden\/SecretRepo/);
});

test('#873: a project has at most 10 boards', async () => {
  const some = (n: number) => Array.from({ length: n }, (_, i) => board({ repo: `org/b${i}` }));
  const t = ledung({ boards: { other: some(10), third: some(9) } });
  const id = await t.start();
  const full = await t.hook(id, { project: 'other', repo: TEAM });
  assert.equal(full.decision, 'deny');
  assert.match(full.reason, /"other" has 10 boards already, the most a project can have/);
  await t.ask(id, { project: 'third', repo: TEAM });
  assert.equal((await t.hook(id, { project: 'other', repo: 'org/b0', enabled: false })).decision, 'ask', 'one of the ten can still be changed');
});

test('#873: only a manager proposes: a worker session and the Ledung Helper are refused, in the hook and in the save', async () => {
  const t = ledung();
  const input = { project: 'other', repo: TEAM, allow: ['alice'] };
  const worker = (await t.manager.start('home', undefined, {})).id;
  await t.manager.openHelper().catch(() => {}); // Its Claude Code is refused (above).
  const helper = t.manager.helperInfo().sessionId!;
  const { management } = t.manager as unknown as { management: Management };
  for (const id of [worker, helper]) {
    t.store.updateSession(id, { status: 'running' });
    const h = await t.hook(id, input);
    assert.equal(h.decision, 'deny');
    assert.equal(h.reason, "Only a manager changes projects' settings.", 'by the hook itself, before the save refuses it too');
    assert.throws(() => management.proposeProjectBoard(id, input), /Only a manager proposes a project's message board/);
  }
  assert.deepEqual(t.saved('other'), []);
  await t.ask(await t.start(), input);
});
