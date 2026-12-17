// A Codex session's usage, account and choices (issue #580, card 3 of #56): its tokens are recorded against it as
// Codex's, its plan windows are named by their length, a usage stop on the Codex account holds it (and only it), the
// Codex account is a CODEX_HOME folder of Ledung's own, and a manager can start one. The Codex lines are the shapes
// the spike recorded (docs/steps/codex-spike.md Q4) and Codex 0.175.0's protocol (`codex app-server generate-ts`).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.ts';
import { CodexAccounts, codexLoginCommands } from '../src/accounts/codex-account.ts';
import { CODEX_INTERNAL_TYPES, codexMessage } from '../src/providers/codex.ts';
import { SessionManager, UserError } from '../src/sessions/manager.ts';
import { Session } from '../src/sessions/session.ts';
import { Away } from '../src/sessions/away.ts';
import { CODEX_ACCOUNT } from '../src/shared/protocol.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { codexLimits, UsageRecorder, usageAccount, windowKind } from '../src/usage/recorder.ts';
import { removeTemp } from './temp.ts';
import { windowKindLabel, windowKindMs } from '../web/src/usage/windowKind.ts';
import { effortChoices, modelChoices } from '../web/src/sidebarMenu.ts';
import { stripAccount } from '../web/src/limitAccount.ts';
import { showsMcp } from '../web/src/sessionMenu.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

/** The spike's account/rateLimits/read answer (Q4), as Codex 0.175.0 gives it, with the multi-limit view. */
const SPIKE_SNAPSHOT = {
  limitId: 'codex', primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1796923796 }, secondary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: 1797510596 },
  credits: { hasCredits: false, unlimited: false, balance: '0' }, planType: 'plus', rateLimitReachedType: null,
};
/** The spike's one-word turn's thread/tokenUsage/updated (Q4). */
const SPIKE_TOKENS = {
  threadId: 'th-1', turnId: 'tu-1',
  tokenUsage: {
    total: { totalTokens: 15385, inputTokens: 15380, cachedInputTokens: 11392, cacheWriteInputTokens: 0, outputTokens: 5, reasoningOutputTokens: 0 },
    last: { totalTokens: 15385, inputTokens: 15380, cachedInputTokens: 11392, cacheWriteInputTokens: 0, outputTokens: 5, reasoningOutputTokens: 0 },
    modelContextWindow: 258400,
  },
};
const FACTS = { sessionId: 's1', project: 'p', role: 'session' as const, team: null, branch: null, account: CODEX_ACCOUNT };

test("Codex's usage lines become Ledung's own lines, which are never stored or shown; the start's answers too", () => {
  const usage = codexMessage({ method: 'thread/tokenUsage/updated', params: SPIKE_TOKENS }, 'ledung')!;
  assert.equal(usage.type, 'codex_usage');
  assert.deepEqual(usage.tokenUsage, SPIKE_TOKENS.tokenUsage);
  const update = codexMessage({ method: 'account/rateLimits/updated', params: { rateLimits: SPIKE_SNAPSHOT } }, 'ledung')!;
  assert.deepEqual(update, { type: 'codex_rate_limits', snapshots: [SPIKE_SNAPSHOT] });
  // The read's answer: every metered limit when it lists them, else its single view.
  const other = { ...SPIKE_SNAPSHOT, limitId: 'other' };
  assert.deepEqual(codexMessage({ id: 'x', result: { rateLimits: SPIKE_SNAPSHOT, rateLimitsByLimitId: { codex: SPIKE_SNAPSHOT, other } } }, 'ledung'), { type: 'codex_rate_limits', snapshots: [SPIKE_SNAPSHOT, other] });
  assert.deepEqual(codexMessage({ id: 'x', result: { rateLimits: SPIKE_SNAPSHOT, rateLimitsByLimitId: null } }, 'ledung'), { type: 'codex_rate_limits', snapshots: [SPIKE_SNAPSHOT] });
  // model/list: the shown models, with the efforts Ledung passes ("none" is no level of Codex's that Ledung sends).
  const models = codexMessage({ id: 'y', result: { nextCursor: null, data: [
    { model: 'gpt-6-luna', displayName: 'GPT-6 Luna', hidden: false, isDefault: false, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'none' }] },
    { model: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol', hidden: false, isDefault: true, defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'high' }, { reasoningEffort: 'xhigh' }] },
    { model: 'secret', displayName: 'Hidden', hidden: true, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [] },
  ] } }, 'ledung')!;
  assert.deepEqual(models, { type: 'codex_models', models: [
    { id: 'gpt-6-luna', name: 'GPT-6 Luna', isDefault: false, efforts: ['low', 'medium'], defaultEffort: 'medium' },
    { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', isDefault: true, efforts: ['high', 'xhigh'], defaultEffort: 'high' },
  ] });
  for (const m of [usage, update, models]) assert.ok(CODEX_INTERNAL_TYPES.has(String(m.type)));
  assert.equal(codexMessage({ id: 'y', result: { nextCursor: null, data: [] } }, 'ledung'), null, 'an empty list keeps the one known (self-check finding 4)');
  // A thread's start is still the session's init, not mistaken for a model list or limits.
  assert.equal(codexMessage({ id: 'z', result: { thread: { id: 'th-1' }, model: 'gpt-6-luna' } }, 'ledung')!.subtype, 'init');
});

test("a Codex call is recorded as Codex's, cached input apart, once however often the host replays it", () => {
  const rec = new UsageRecorder();
  rec.feed({ type: 'system', subtype: 'init', session_id: 'th-1', model: 'gpt-6-luna', provider: 'codex' }, 1, FACTS);
  rec.startTurn('user');
  const out = rec.feed({ type: 'codex_usage', ...SPIKE_TOKENS }, 1000, FACTS);
  // 15,380 input of which 11,392 cached (spike Q4): 3,988 new input, the rest a cache read.
  assert.deepEqual({ ...out.usage, machine: undefined }, {
    sessionId: 's1', messageId: 'codex:th-1:15385', at: 1000, model: 'codex/gpt-6-luna', input: 3988, cacheRead: 11392, cacheWrite: 0, output: 5,
    thinking: null, cost: null, project: 'p', role: 'session', team: null, subagent: null, branch: null, account: CODEX_ACCOUNT, trigger: 'user', kind: 'codex', machine: undefined,
  });
  assert.deepEqual(out.context, { tokens: 15380, window: 258400 }, "the call's whole input is the context, in Codex's window");
  assert.equal(rec.feed({ type: 'codex_usage', ...SPIKE_TOKENS }, 2000, FACTS).usage!.messageId, 'codex:th-1:15385', 'a replayed line is the same call');
  const next = { ...SPIKE_TOKENS, tokenUsage: { ...SPIKE_TOKENS.tokenUsage, total: { ...SPIKE_TOKENS.tokenUsage.total, totalTokens: 30000 }, last: { ...SPIKE_TOKENS.tokenUsage.last, reasoningOutputTokens: 40, outputTokens: 60 } } };
  const second = rec.feed({ type: 'codex_usage', ...next }, 3000, FACTS).usage!;
  assert.equal(second.messageId, 'codex:th-1:30000', 'the next call is another record');
  assert.equal(second.thinking, 40);
  // After a model change, and in a reattached session that saw no init, the session's model (self-check finding 1).
  assert.equal(rec.feed({ type: 'codex_usage', ...SPIKE_TOKENS }, 4000, { ...FACTS, codexModel: 'gpt-6.2-sol' }).usage!.model, 'codex/gpt-6.2-sol');
  assert.equal(new UsageRecorder().feed({ type: 'codex_usage', ...SPIKE_TOKENS }, 4000, { ...FACTS, codexModel: 'gpt-6-luna' }).usage!.model, 'codex/gpt-6-luna');
  assert.equal(new UsageRecorder().feed({ type: 'codex_usage', ...SPIKE_TOKENS }, 4000, FACTS).usage!.model, 'codex/default');
});

test('plan windows are named by their length, not by primary or secondary; a sparse update records only what it has', () => {
  const at = 5;
  const limits = codexLimits([SPIKE_SNAPSHOT], at, CODEX_ACCOUNT);
  assert.deepEqual(limits.map((l) => [l.kind, l.utilization, l.resetsAt, l.status, l.account]), [
    ['five_hour', 0.01, 1796923796000, 'allowed', CODEX_ACCOUNT],
    ['seven_day', 0, 1797510596000, 'allowed', CODEX_ACCOUNT],
  ]);
  // Swapped places: the same kinds by length.
  assert.deepEqual(codexLimits([{ ...SPIKE_SNAPSHOT, primary: SPIKE_SNAPSHOT.secondary, secondary: SPIKE_SNAPSHOT.primary }], at, CODEX_ACCOUNT).map((l) => l.kind), ['seven_day', 'five_hour']);
  assert.deepEqual([windowKind(300), windowKind(10_080), windowKind(4320), windowKind(720), windowKind(90)], ['five_hour', 'seven_day', '3_day', '12_hour', '90_minute']);
  assert.deepEqual(codexLimits([{ limitId: 'codex', primary: null, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: null } }], at, CODEX_ACCOUNT).map((l) => [l.kind, l.utilization]), [['seven_day', 0.4]]);
  assert.deepEqual(codexLimits([{ limitId: 'Other Pool', primary: { usedPercent: 2, windowDurationMins: 300, resetsAt: null } }], at, CODEX_ACCOUNT).map((l) => l.kind), ['other_pool_five_hour'], 'another limit kept apart');
  // Reached: the full window is the one that stops work.
  const reached = codexLimits([{ ...SPIKE_SNAPSHOT, primary: { ...SPIKE_SNAPSHOT.primary, usedPercent: 100 }, rateLimitReachedType: 'rate_limit_reached' }], at, CODEX_ACCOUNT);
  assert.deepEqual(reached.map((l) => l.status), ['rejected', 'allowed']);
  // Through the recorder, on the account the session's facts name.
  assert.deepEqual(new UsageRecorder().feed({ type: 'codex_rate_limits', snapshots: [SPIKE_SNAPSHOT] }, at, FACTS).limits!.map((l) => l.kind), ['five_hour', 'seven_day']);
});

test("a Codex session's usage account is the Codex account, whatever its project's Claude account", () => {
  assert.equal(usageAccount({ provider: 'codex', account: 'work' }), CODEX_ACCOUNT);
  assert.equal(usageAccount({ provider: 'claude', account: 'work' }), 'work');
  assert.equal(usageAccount({ account: null }), 'default');
});

test('the Codex account: one folder of its own in the data folder, forgotten without deleting it; the config\'s home wins', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-account-'));
  try {
    const store = new Store(openDatabase(':memory:'));
    const accounts = new CodexAccounts(store, dir);
    assert.equal(accounts.get(), null);
    assert.equal(accounts.home(undefined), undefined, "none: Codex's own");
    const a = accounts.add();
    assert.equal(a.folder, path.join(dir, 'codex-account'));
    assert.ok(fs.statSync(a.folder).isDirectory(), 'its folder is made');
    assert.throws(() => accounts.add(), /one OpenAI sign-in per computer/);
    assert.equal(accounts.home(undefined), a.folder);
    assert.equal(accounts.home('/elsewhere'), '/elsewhere', "the config's codex.home wins");
    accounts.remove();
    assert.equal(accounts.get(), null);
    assert.ok(fs.existsSync(a.folder), 'the folder, and any sign-in in it, stays');
    assert.equal(accounts.setModels([{ id: 'm', name: 'M', isDefault: true, efforts: [], defaultEffort: null }]), true);
    assert.equal(accounts.setModels([{ id: 'm', name: 'M', isDefault: true, efforts: [], defaultEffort: null }]), false, 'unchanged');
    assert.deepEqual(accounts.models().map((m) => m.id), ['m']);
  } finally {
    removeTemp(dir);
  }
  // The sign-in commands quote the folder for each shell.
  assert.deepEqual(codexLoginCommands("/x/it's here"), { shell: "CODEX_HOME='/x/it'\\''s here' codex login --device-auth", powershell: "$env:CODEX_HOME = '/x/it''s here'; codex login --device-auth" });
});

let store: Store;
let manager: SessionManager;
let projectRoot: string;
let internals: { live: Map<string, Session>; management: ConstructorParameters<typeof Session>[0]['management']; gate: ConstructorParameters<typeof Session>[0]['gate'] };

before(() => {
  projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-usage-'));
  store = new Store(openDatabase(':memory:'));
  manager = refuseRealSignInStores(new SessionManager(parseConfig({ port: 4399, projects: [{ name: 'p', runner: 'local', path: projectRoot }], codex: { enabled: true } }), store, () => {}));
  internals = manager as unknown as typeof internals;
  // The Codex account's folder in a folder of the test's, never the data folder of whatever Ledung runs the tests.
  (manager as unknown as { codexAccounts: CodexAccounts }).codexAccounts = new CodexAccounts(store, path.join(projectRoot, 'data'));
});

after(() => removeTemp(projectRoot));

function codexSession(id: string, provider: 'codex' | 'claude' = 'codex'): Session {
  const info = store.createSession({ id, project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default', role: 'session', provider });
  const session = new Session({
    info, store, publish: () => {}, userName: 'Simon', management: internals.management,
    away: new Away(store, () => {}),
    runner: { cwd: projectRoot, currentBranch: async () => null, launchSpec: () => ({}) } as never,
    gate: internals.gate,
    defaultModel: 'opus',
    codex: { settings: () => manager.codexSettings(), lockedFolders: () => [] },
  });
  internals.live.set(id, session);
  return session;
}

test("a Codex session's host lines: its tokens recorded as Codex's against it, its windows under the Codex account, nothing of them stored as messages; models reach the page's lists", () => {
  const s = codexSession('u1');
  const line = (seq: number, m: unknown) => (s as unknown as { onHostLine(seq: number, at: number, json: string): void }).onHostLine(seq, 1000 + seq, JSON.stringify(m));
  line(1, { id: 'a', result: { thread: { id: 'th-u1' }, model: 'gpt-6-luna' } });
  line(2, { method: 'thread/tokenUsage/updated', params: { ...SPIKE_TOKENS, threadId: 'th-u1' } });
  line(3, { method: 'account/rateLimits/updated', params: { rateLimits: SPIKE_SNAPSHOT } });
  line(4, { id: 'b', result: { nextCursor: null, data: [{ model: 'gpt-6-luna', displayName: 'GPT-6 Luna', hidden: false, isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] }] } });
  const rows = store.database.prepare("SELECT account, kind, model, input, cache_read FROM usage WHERE session_id = 'u1'").all() as Record<string, unknown>[];
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ account: CODEX_ACCOUNT, kind: 'codex', model: 'codex/gpt-6-luna', input: 3988, cache_read: 11392 }]);
  const limits = store.latestLimits().filter((l) => l.account === CODEX_ACCOUNT);
  assert.deepEqual(limits.map((l) => [l.kind, l.utilization]), [['five_hour', 0.01], ['seven_day', 0]]);
  const stored = store.listMessages('u1', { limit: 50 }).map((m) => (m.data as { type?: string } | null)?.type);
  assert.ok(stored.includes('system'), 'the init is stored: the probe finds what is there');
  assert.ok(!stored.some((t) => CODEX_INTERNAL_TYPES.has(String(t))), `no usage, limits or models line stored: ${stored.join(', ')}`);
  assert.equal(store.getSession('u1')!.contextWindow, 258400);
  assert.deepEqual(manager.codexStatus().models.map((m) => m.id), ['gpt-6-luna']);
});

test("a reattached Codex session's calls are recorded under the model it runs, with no init line seen", () => {
  const s = codexSession('r1');
  store.updateSession('r1', { model: 'gpt-6.2-sol' });
  (s as unknown as { onHostLine(seq: number, at: number, json: string): void }).onHostLine(7, 2000, JSON.stringify({ method: 'thread/tokenUsage/updated', params: { ...SPIKE_TOKENS, threadId: 'th-r1' } }));
  const rows = store.database.prepare("SELECT model FROM usage WHERE session_id = 'r1'").all() as { model: string }[];
  assert.deepEqual(rows.map((r) => r.model), ['codex/gpt-6.2-sol']);
});

test("a live Codex session changed back to the default notes the model Codex now runs, as no init line says it (self-check round 2)", async () => {
  const s = codexSession('d1');
  store.updateSession('d1', { model: 'gpt-6.2-sol', requestedModel: 'gpt-6.2-sol' });
  const switched: string[] = [];
  (s as unknown as { agent: unknown }).agent = { setModel: async (m: string) => { switched.push(m); } };
  const codex = (manager as unknown as { config: { codex: { model?: string } } }).config.codex;
  codex.model = 'gpt-6-luna';
  try {
    await s.setModel(null, 'user');
  } finally {
    delete codex.model;
  }
  assert.deepEqual(switched, ['gpt-6-luna'], 'Codex was switched to the configured default');
  assert.equal(store.getSession('d1')!.model, 'gpt-6-luna', 'and the session says so');
});

test("a usage stop on the Codex account holds Codex jobs too: refused with what holds them; without it they go on (self-check finding 2)", async () => {
  const s = codexSession('j1', 'claude');
  const job = () => (s as unknown as { codexJob(a: { prompt: string }): Promise<string> }).codexJob({ prompt: 'hi' });
  store.addLimit({ account: CODEX_ACCOUNT, at: Date.now(), kind: 'seven_day', status: 'allowed', utilization: 0.99, resetsAt: Date.now() + 3_600_000, data: {} });
  manager.setUsageStop(CODEX_ACCOUNT, 'seven_day', 98);
  await assert.rejects(job(), /usage stop holds Codex work \(seven day at 98%\)/);
  manager.setUsageStop(CODEX_ACCOUNT, 'seven_day', null);
  // Without the stop the job gets past it (to Codex itself, which a test never runs: the program can't be found).
  ((manager as unknown as { config: { codex: { program?: string } } }).config.codex).program = path.join(projectRoot, 'no-such-codex');
  await assert.rejects(job(), (e: Error) => !/usage stop/.test(e.message));
  delete ((manager as unknown as { config: { codex: { program?: string } } }).config.codex).program;
});

test('a usage stop on the Codex account holds Codex sessions and not Claude ones; one on the Claude account the reverse', () => {
  codexSession('h1');
  codexSession('h2', 'claude');
  store.addLimit({ account: CODEX_ACCOUNT, at: Date.now(), kind: 'five_hour', status: 'allowed', utilization: 0.97, resetsAt: Date.now() + 3_600_000, data: {} });
  store.addLimit({ account: 'default', at: Date.now(), kind: 'five_hour', status: 'allowed', utilization: 0.5, resetsAt: Date.now() + 3_600_000, data: {} });
  manager.setUsageStop(CODEX_ACCOUNT, 'five_hour', 95);
  assert.equal(manager.usageHold('h1')?.account, CODEX_ACCOUNT, 'the Codex session is held');
  assert.equal(manager.usageHold('h2'), undefined, 'the Claude session is not');
  manager.setUsageStop(CODEX_ACCOUNT, 'five_hour', null);
  manager.setUsageStop('default', 'five_hour', 40);
  assert.equal(manager.usageHold('h2')?.account, 'default');
  assert.equal(manager.usageHold('h1'), undefined, "the Claude account's stop doesn't hold Codex");
  manager.setUsageStop('default', 'five_hour', null);
});

test("a Codex session's model is one of Codex's own; its effort one Codex has; Claude-only choices are refused at the start", async () => {
  codexSession('m1');
  manager.noteCodexModels([{ id: 'gpt-6-luna', name: 'GPT-6 Luna', isDefault: true, efforts: ['low', 'high'], defaultEffort: 'low' }]);
  store.updateSession('m1', { status: 'ended' });
  assert.equal((await manager.setModel('m1', 'gpt-6-luna')).requestedModel, 'gpt-6-luna');
  await assert.rejects(manager.setModel('m1', 'gpt-unknown'), (e: Error) => e instanceof UserError && /gpt-6-luna/.test(e.message));
  await assert.rejects(manager.setModel('m1', 'opus'), (e: Error) => e instanceof UserError);
  await assert.rejects(manager.setEffort('m1', 'max'), (e: Error) => e instanceof UserError && /no "max"/.test(e.message));
  assert.equal((await manager.setEffort('m1', 'high')).requestedEffort, 'high');
  // Only an effort its model takes (self-check finding 3).
  await assert.rejects(manager.setEffort('m1', 'medium'), (e: Error) => e instanceof UserError && /GPT-6 Luna takes low, high/.test(e.message));
  // At the start: a Claude model or a permission mode is Claude Code's. Changed by issue #610: a profile is taken, and
  // checked as any session's (this config defines no "lean").
  await assert.rejects(manager.start('p', 'x', { provider: 'codex', profile: 'lean' }), /no session profile named "lean"/);
  await assert.rejects(manager.start('p', 'x', { provider: 'codex', model: 'sonnet' }), /is a Claude model/);
  await assert.rejects(manager.start('p', 'x', { provider: 'codex', permissionMode: 'acceptEdits' }), /no permission modes/);
});

test("a manager's start_session can start a Codex session: the provider reaches the start", async () => {
  store.createSession({ id: 'mgr1', project: 'p', runner: 'local', title: 'm', parentId: null, permissionMode: 'default', role: 'manager' });
  // Refused for what only a Codex start refuses: the provider got there.
  await assert.rejects(internals.management.startSession('mgr1', { task: 'x', provider: 'codex', model: 'sonnet' }), /is a Claude model/);
});

test('a project\'s manager can be started on Codex: the refusal of Codex managers is gone (#606)', async () => {
  // Refused for what only a Codex start refuses, so the manager start got past where it was refused before.
  await assert.rejects(manager.start('p', 'x', { role: 'manager', provider: 'codex', model: 'sonnet' }), /is a Claude model/);
});

test("the page's Start manager passes its agent choice on to the manager's start; left out, Claude Code", async () => {
  // What reaches the start is the subject, so the start itself is a recorder here, restored after.
  const seen: unknown[] = [];
  const m = manager as unknown as { start: (...a: unknown[]) => Promise<never> };
  const real = m.start;
  m.start = async (...a: unknown[]) => { seen.push(a[2]); throw new Error('recorded'); };
  try {
    await assert.rejects(manager.messageManager('p', 'Start, please.', true, 'codex'), /recorded/);
    await assert.rejects(manager.messageManager('p', 'Start, please.', true), /recorded/);
  } finally {
    m.start = real;
  }
  assert.deepEqual(seen, [{ role: 'manager', here: true, provider: 'codex' }, { role: 'manager', here: true }]);
});

test('the Codex account in the manager: added, used as CODEX_HOME by sessions and jobs, then forgotten', () => {
  const before = manager.codexStatus();
  assert.equal(before.enabled, true);
  if (before.account) manager.removeCodexAccount();
  assert.equal(manager.codexSettings().home, undefined);
  const added = manager.addCodexAccount();
  assert.ok(added.account && added.login?.shell.includes(added.account.folder));
  assert.ok(added.account.folder.startsWith(projectRoot), "made in the test's own folder");
  assert.equal(manager.codexSettings().home, added.account!.folder, 'sessions and jobs run with its folder');
  assert.throws(() => manager.addCodexAccount(), (e: Error) => e instanceof UserError);
  assert.equal(manager.removeCodexAccount().account, null);
  assert.equal(manager.codexSettings().home, undefined);
});

test("the page: a Codex session's own model and effort lists, its plan windows in the strip, generic windows named, no MCP block", () => {
  const models = [
    { id: 'gpt-6-luna', name: 'GPT-6 Luna', isDefault: false, efforts: ['low', 'medium'], defaultEffort: 'medium' },
    { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', isDefault: true, efforts: ['high', 'xhigh'], defaultEffort: 'high' },
  ];
  assert.deepEqual(modelChoices(null, models).map((c) => c.model), [null, 'gpt-6-luna', 'gpt-6.2-sol'], "Codex's default, then its models");
  assert.deepEqual(modelChoices(null, []).map((c) => c.model), [null], "none known yet: Codex's default only");
  assert.ok(modelChoices(null).some((c) => c.model === 'opus'), "a Claude session keeps Claude Code's names");
  assert.ok(!modelChoices(null, models).some((c) => c.model === 'opus'));
  assert.deepEqual(effortChoices({ models, model: 'gpt-6-luna' }).map((c) => c.effort).filter(Boolean), ['low', 'medium'], "the chosen model's efforts");
  assert.deepEqual(effortChoices({ models, model: null }).map((c) => c.effort).filter(Boolean), ['high', 'xhigh'], "Codex's default model's");
  assert.ok(effortChoices().some((c) => c.effort === 'max'), 'Claude keeps max');
  assert.ok(!effortChoices({ models: [], model: null }).some((c) => c.effort === 'max'), 'Codex has no max');
  const sessions = [{ id: 'cx', project: 'p', provider: 'codex' as const }, { id: 'cl', project: 'p', provider: 'claude' as const }];
  const projects = [{ name: 'p', account: 'work' }];
  assert.deepEqual(stripAccount('cx', sessions, projects, null), { account: CODEX_ACCOUNT, remember: false });
  assert.deepEqual(stripAccount('cl', sessions, projects, null), { account: 'work', remember: true });
  assert.deepEqual([windowKindLabel('3_day'), windowKindLabel('other_5_hour'), windowKindLabel('five_hour')], ['3-day', 'other 5-hour', null]);
  assert.equal(windowKindMs('12_hour'), 12 * 3_600_000);
  const live = { status: 'idle', role: 'session' } as const;
  assert.equal(showsMcp({ ...live, provider: 'codex' } as never), false);
  assert.equal(showsMcp({ ...live, provider: 'claude' } as never), true);
});
