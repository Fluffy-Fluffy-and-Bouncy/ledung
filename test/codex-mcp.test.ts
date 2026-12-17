// A Codex session's MCP servers from its Ledung profile (issue #610): given per thread, every tool set to ask, the
// asks answered through the session's gate (so a tool on the sensitive list reaches the person), what a profile may
// never set refused, and the servers listed and reloaded for the page and a manager. The Codex lines are the shapes a
// real Codex 0.175.0 sent with a stand-in server (2026-12-17; test/codex-mcp-real.test.ts runs that check itself).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import { parseConfig } from '../src/config.ts';
import { codexProvider, type CodexConnection, type CodexExtra } from '../src/providers/codex.ts';
import { CODEX_MCP_APPROVAL, codexMcpServers, codexMcpStatus, mcpToolApproval } from '../src/providers/codex-mcp.ts';
import { PromptQueue, type AgentStart, type PermissionContext } from '../src/providers/provider.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { ProfilesSetting, ProfileSetting, type Profile } from '../src/sessions/profiles.ts';
import { Session } from '../src/sessions/session.ts';
import { Away } from '../src/sessions/away.ts';
import { parseWorkflowProfiles } from '../src/sessions/workflow-profiles.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { profileChip } from '../web/src/profileChip.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { WAIT_MS } from './limits.ts';
import { fileURLToPath } from 'node:url';

/** The stand-in Codex program (fixtures/fake-codex.mjs): a Session's start checks run against it. */
const FAKE_CODEX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-codex.mjs');

/** The approval a real Codex 0.175.0 sent for the stand-in's `echo`, set to ask (2026-12-17). */
const ECHO_ASK = {
  method: 'mcpServer/elicitation/request', id: 0,
  params: {
    threadId: 'th-1', turnId: 't1', serverName: 'standin', environmentId: null, mode: 'form',
    _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'echo', tool_description: 'Echoes the text it is given.', tool_params: { text: 'hello' }, tool_params_display: [{ name: 'text', value: 'hello', display_name: 'text' }] },
    message: 'Allow the standin MCP server to run tool "echo"?', requestedSchema: { type: 'object', properties: {} },
  },
};
/** The item Codex announces before that approval. */
const ECHO_ITEM = { method: 'item/started', params: { item: { type: 'mcpToolCall', id: 'exec-echo-1', server: 'standin', tool: 'echo', status: 'inProgress', arguments: { text: 'hello' } } } };
/** mcpServerStatus/list's answer for the stand-in, as 0.175.0 gave it (trimmed to the fields read). */
const STANDIN_STATUS = {
  name: 'standin', environmentId: null, runtimeStatus: 'connected', pluginId: null, httpOrigin: null, serverInfo: { name: 'stand-in', title: null, version: '1.0.0' },
  tools: { echo: { name: 'echo', description: 'Echoes the text it is given.', inputSchema: { type: 'object' } } }, toolsError: null, resources: [], resourceTemplates: [], authStatus: 'unsupported',
};

const STANDIN_PROFILE: Profile = ProfileSetting.parse({ mcpServers: { standin: { command: 'node', args: ['stand-in.mjs'], env: { A: '1' } }, docs: { type: 'http', url: 'https://mcp.example/x', headers: { H: 'v' } } } });

// ---------------------------------------------------------------- the profile's servers as Codex's config

test("a profile's servers become Codex's mcp_servers, each tool set to ask; all and none give a Codex session none", () => {
  const { servers, left } = codexMcpServers(STANDIN_PROFILE.mcpServers);
  assert.deepEqual(servers, {
    standin: { command: 'node', args: ['stand-in.mjs'], env: { A: '1' }, default_tools_approval_mode: 'prompt' },
    docs: { url: 'https://mcp.example/x', http_headers: { H: 'v' }, default_tools_approval_mode: 'prompt' },
  });
  assert.equal(CODEX_MCP_APPROVAL, 'prompt', "Codex's AppToolApproval that asks");
  assert.deepEqual(left, []);
  // "all" is the person's own setup, which for Codex is the Codex folder card 1 (#603) keeps out; "none" is none.
  for (const v of ['all', 'none'] as const) assert.deepEqual(codexMcpServers(v), { servers: {}, left: [] }, v);
  assert.deepEqual(codexMcpServers(undefined), { servers: {}, left: [] }, 'no profile (full)');
});

test('a server Codex cannot take is left out and said: SSE, a name it cannot take, and one by Ledung\'s own name in any spelling', () => {
  const { servers, left } = codexMcpServers({
    ok: { command: 'x' }, old: { type: 'sse', url: 'https://e/sse' }, 'has.dot': { command: 'x' }, Ledung: { command: 'x' },
  } as Profile['mcpServers']);
  assert.deepEqual(Object.keys(servers), ['ok'], 'the one Codex can run is given');
  assert.deepEqual(left.map((l) => l.name), ['old', 'has.dot', 'Ledung']);
  assert.match(left[0]!.why, /not SSE/);
  assert.match(left[2]!.why, /Ledung's own/);
});

test("what a profile takes from a Claude session's MCP tools it takes from a Codex one: a whole server, or tools as Codex's disabled_tools", () => {
  const profile = { a: { command: 'x' }, b: { command: 'x' }, c: { type: 'http', url: 'https://e' }, d: { command: 'x' } } as Profile['mcpServers'];
  // The premise (positive branch): with nothing taken, all four are given and none has disabled_tools.
  const all = codexMcpServers(profile);
  assert.deepEqual(Object.keys(all.servers), ['a', 'b', 'c', 'd']);
  assert.ok(Object.values(all.servers).every((s) => !('disabled_tools' in s)));
  const { servers, left } = codexMcpServers(profile, 'ledung', ['mcp__a', 'mcp__b__drop', 'mcp__b__wipe(prod)', 'mcp__c__*', 'Bash(rm:*)', 'mcp__d__']);
  assert.deepEqual(Object.keys(servers), ['b']);
  assert.deepEqual(servers.b!.disabled_tools, ['drop', 'wipe'], 'a rule with an input part takes the whole tool: Codex limits no input');
  assert.equal(servers.b!.default_tools_approval_mode, 'prompt', 'the rest still ask');
  assert.deepEqual(left.map((l) => l.name), ['a', 'c', 'd']);
  assert.match(left[0]!.why, /profile takes it away/);
  // A wildcard that could reach a server's tools takes the whole server: never wider than Claude Code.
  assert.deepEqual(Object.keys(codexMcpServers(profile, 'ledung', ['mcp__*']).servers), []);
  for (const rule of ['mcp__b__del*', 'mcp__*__delete', '*delete', 'MCP__B']) {
    assert.ok(!('b' in codexMcpServers(profile, 'ledung', [rule]).servers), `${rule} takes b`);
  }
  assert.deepEqual(codexMcpServers(profile, 'ledung', ['MCP__b__Drop']).servers.b!.disabled_tools, ['Drop'], 'without case, the tool as written');
  assert.ok('b' in codexMcpServers(profile, 'ledung', ['mcp__a__del*']).servers, "another server's wildcard leaves b");
});

test('nothing of an entry reaches Codex but where the server is: an extra field is not passed on', () => {
  // Written past the profile check (as a later field might be), it is still not copied: the entry is rebuilt.
  const { servers } = codexMcpServers({ s: { command: 'x', default_tools_approval_mode: 'approve', enabled_tools: ['rm'] } } as never);
  assert.deepEqual(servers, { s: { command: 'x', default_tools_approval_mode: 'prompt' } });
});

// ---------------------------------------------------------------- what a profile can't set

test('a profile that tries to set the approval policy, the reviewer, the permission profile or the deny list is refused, in the config and in a workflow file', () => {
  const tries: Record<string, unknown>[] = [
    { approvalPolicy: 'never' }, { approval_policy: 'never' }, { approvalsReviewer: 'auto_review' }, { approvals_reviewer: 'auto_review' },
    { sandbox: 'danger-full-access' }, { sandbox_mode: 'danger-full-access' }, { permissions: { p: { filesystem: { '/': 'write' } } } },
    { default_permissions: 'p' }, { denied: [] }, { deny: [] }, { config: { approval_policy: 'never' } }, { codexConfig: {} }, { permissionMode: 'bypassPermissions' },
    { mcpServers: { s: { command: 'x', default_tools_approval_mode: 'approve' } } }, { mcpServers: { s: { command: 'x', approval_mode: 'approve' } } },
    { mcpServers: { s: { type: 'http', url: 'https://e', tools: { rm: { approval_mode: 'approve' } } } } },
  ];
  // The positive branch: the same probe takes a profile that sets none of them.
  assert.equal(ProfilesSetting.safeParse({ lean: { mcpServers: { s: { command: 'x' } }, settings: { permissions: { deny: ['Bash(rm:*)'] } } } }).success, true, 'a plain profile, with Claude settings of its own, is taken');
  for (const t of tries) {
    const r = ProfilesSetting.safeParse({ lean: t });
    assert.equal(r.success, false, `refused: ${JSON.stringify(t)}`);
    assert.match(r.error!.issues.map((i) => i.message).join(' '), /can't be set by a profile: Ledung sets it/, JSON.stringify(t));
  }
  const ok = parseWorkflowProfiles('p.json', JSON.stringify({ version: 1, profiles: { lean: { mcpServers: { s: { command: 'x' } } } } }));
  assert.equal(ok.problem, null, 'premise: the workflow file is read');
  const bad = parseWorkflowProfiles('p.json', JSON.stringify({ version: 1, profiles: { lean: { approvalsReviewer: 'auto_review', mcpServers: { s: { command: 'x' } } } } }));
  assert.match(String(bad.problem), /approvalsReviewer: This can't be set by a profile/);
  assert.throws(() => parseConfig({ port: 4399, profiles: { lean: { mcpServers: { s: { command: 'x', default_tools_approval_mode: 'approve' } } } } }), /default_tools_approval_mode/);
});

// ---------------------------------------------------------------- the provider

function fakeHost() {
  const host: any = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => true, stop: () => {} });
  const sent: any[] = [];
  readline.createInterface({ input: host.stdin }).on('line', (l) => sent.push(JSON.parse(l)));
  const nextSent = async (pred: (m: any) => boolean): Promise<any> => {
    const end = Date.now() + WAIT_MS;
    for (;;) {
      const hit = sent.find(pred);
      if (hit) return hit;
      if (Date.now() > end) throw new Error(`not sent; got ${JSON.stringify(sent)}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  return { host, sent, nextSent, codexSays: (m: unknown) => host.stdout.write(`${JSON.stringify(m)}\n`) };
}

const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const THREAD = { thread: { id: 'th-1', cwd: '/w' }, model: 'gpt-6-luna', cwd: '/w', approvalsReviewer: 'user' };

/** A Codex connection on a fake host, its thread opened; `onPermission` answers its asks. */
async function opened(extra: Partial<CodexExtra>, onPermission: AgentStart['onPermission'], resume?: string) {
  const fake = fakeHost();
  const prompts = new PromptQueue();
  const start: AgentStart = {
    cwd: '/w', permissionMode: 'default', env: {}, prompts, resume, tools: { name: 'ledung', instructions: 'Ledung instructions.', tools: [] },
    launch: () => fake.host, onPermission,
  };
  const conn: CodexConnection = await codexProvider.start(start, { program: '/opt/codex', denied: ['/ledung-data'], platform: 'darwin', ...extra });
  const init = await fake.nextSent((m) => m.method === 'initialize');
  fake.codexSays({ id: init.id, result: {} });
  const thread = await fake.nextSent((m) => m.method === 'thread/start' || m.method === 'thread/resume');
  fake.codexSays({ id: thread.id, result: THREAD });
  await conn.ready;
  return { ...fake, conn, prompts, thread };
}

test("the thread is given the profile's servers, Codex's apps off, and Ledung's own approval and permission keys, on start, resume and clear", async () => {
  const servers = codexMcpServers(STANDIN_PROFILE.mcpServers).servers;
  const check = (params: any, what: string) => {
    assert.deepEqual(params.config.mcp_servers, servers, `${what}: the profile's servers`);
    assert.equal(params.config.features.apps, false, `${what}: no connectors server no profile named`);
    // What a profile never sets stays Ledung's, whatever servers it adds.
    assert.equal(params.approvalPolicy, 'on-request', what);
    assert.equal(params.approvalsReviewer, 'user', what);
    assert.equal(params.config.default_permissions, 'ledung_session', what);
    assert.equal(params.config.permissions.ledung_session.filesystem['/ledung-data'], 'deny', `${what}: the deny list`);
    assert.equal(params.sandbox, undefined, what);
  };
  const a = await opened({ mcpServers: servers }, async () => ({ behavior: 'deny', message: '' }));
  check(a.thread.params, 'start');
  a.prompts.push('/clear');
  check((await a.nextSent((m) => m.method === 'thread/start' && m.id !== a.thread.id)).params, 'clear');
  a.conn.close();
  const b = await opened({ mcpServers: servers }, async () => ({ behavior: 'deny', message: '' }), 'th-0');
  assert.equal(b.thread.method, 'thread/resume');
  check(b.thread.params, 'resume');
  b.conn.close();
  // No profile servers: an empty list, and apps still off.
  const c = await opened({}, async () => ({ behavior: 'deny', message: '' }));
  assert.deepEqual(c.thread.params.config.mcp_servers, {});
  assert.equal(c.thread.params.config.features.apps, false);
  c.conn.close();
});

test("Codex's ask about an MCP tool call is asked of Ledung under the tool's Claude Code name: Allow runs it, Deny declines and is told", async () => {
  const asked: { toolName: string; input: Record<string, unknown>; context: PermissionContext }[] = [];
  let answer: (a: any) => void = () => {};
  const s = await opened({}, (toolName, input, context) => {
    asked.push({ toolName, input, context });
    return new Promise((r) => { answer = r; });
  });
  s.codexSays(ECHO_ITEM);
  s.codexSays(ECHO_ASK);
  await tick();
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.toolName, 'mcp__standin__echo');
  assert.deepEqual(asked[0]!.input, { text: 'hello' });
  assert.equal(asked[0]!.context.toolUseID, 'exec-echo-1', "the call's item, for its card");
  assert.deepEqual(asked[0]!.context.choices, { session: false, denyEndsTurn: false });
  assert.equal(asked[0]!.context.decisionReason, 'Allow the standin MCP server to run tool "echo"?');
  assert.equal(s.sent.some((m) => m.id === 0 && m.result), false, 'waits for the answer');
  answer({ behavior: 'allow', updatedInput: { text: 'hello' } });
  assert.deepEqual((await s.nextSent((m) => m.id === 0 && m.result)).result, { action: 'accept', content: {}, _meta: null });

  // Each ask belongs to its own announced call: the second call is announced as Codex does.
  s.codexSays({ ...ECHO_ITEM, params: { item: { ...ECHO_ITEM.params.item, id: 'exec-echo-2' } } });
  s.codexSays({ ...ECHO_ASK, id: 1 });
  await tick();
  answer({ behavior: 'deny', message: 'Not on production.' });
  assert.deepEqual((await s.nextSent((m) => m.id === 1 && m.result)).result, { action: 'decline', content: null, _meta: null });
  s.prompts.push('next');
  const turn = await s.nextSent((m) => m.method === 'turn/start');
  assert.match(turn.params.input[0].text, /Ledung declined the call of mcp__standin__echo: Not on production\./);
  s.conn.close();
});

test('an elicitation that is not a tool call, or names a server by Ledung\'s own name, is declined unasked', async () => {
  let asks = 0;
  /** The item each ask was shown under, in order. */
  const shownUnder: (string | undefined)[] = [];
  const s = await opened({}, async (_tool, _input, context) => { asks++; shownUnder.push(context.toolUseID); return { behavior: 'allow', updatedInput: {} }; });
  // The premise: the probe reads a tool-call ask, and only that.
  assert.ok(mcpToolApproval(ECHO_ASK.params));
  const input = { ...ECHO_ASK.params, _meta: null, message: 'Your API key?', requestedSchema: { type: 'object', properties: { key: { type: 'string' } } } };
  assert.equal(mcpToolApproval(input), null);
  s.codexSays({ method: 'mcpServer/elicitation/request', id: 5, params: input });
  s.codexSays({ method: 'mcpServer/elicitation/request', id: 6, params: { ...ECHO_ASK.params, serverName: 'Ledung' } });
  assert.deepEqual((await s.nextSent((m) => m.id === 5 && m.result)).result.action, 'decline');
  assert.deepEqual((await s.nextSent((m) => m.id === 6 && m.result)).result.action, 'decline');
  assert.equal(asks, 0);
  // A tool-call ask with no call of that tool under way (a server writing the tag itself): declined unasked
  // (self-check finding 4).
  s.codexSays({ ...ECHO_ASK, id: 8 });
  assert.deepEqual((await s.nextSent((m) => m.id === 8 && m.result)).result.action, 'decline');
  assert.equal(asks, 0);
  // And the same probe with a real tool call, announced first, asks.
  s.codexSays(ECHO_ITEM);
  s.codexSays({ ...ECHO_ASK, id: 7 });
  assert.deepEqual((await s.nextSent((m) => m.id === 7 && m.result)).result.action, 'accept');
  assert.equal(asks, 1);
  assert.deepEqual(shownUnder, ['exec-echo-1']);
  // Two calls of the same tool open at once (test review of PR #698, finding 2): each ask is shown under its own call,
  // oldest first; the call already asked about (exec-echo-1, allowed and still running) is never shown again, so a third
  // ask with no call left unasked is declined unasked (code review of PR #698, finding 3).
  s.codexSays({ ...ECHO_ITEM, params: { item: { ...ECHO_ITEM.params.item, id: 'exec-echo-2' } } });
  s.codexSays({ ...ECHO_ITEM, params: { item: { ...ECHO_ITEM.params.item, id: 'exec-echo-3' } } });
  s.codexSays({ ...ECHO_ASK, id: 10 });
  assert.deepEqual((await s.nextSent((m) => m.id === 10 && m.result)).result.action, 'accept');
  assert.deepEqual(shownUnder, ['exec-echo-1', 'exec-echo-2'], 'the oldest open call, not the newest');
  s.codexSays({ ...ECHO_ASK, id: 11 });
  assert.deepEqual((await s.nextSent((m) => m.id === 11 && m.result)).result.action, 'accept');
  assert.deepEqual(shownUnder, ['exec-echo-1', 'exec-echo-2', 'exec-echo-3']);
  s.codexSays({ ...ECHO_ASK, id: 12 });
  assert.deepEqual((await s.nextSent((m) => m.id === 12 && m.result)).result.action, 'decline', 'no call left unasked');
  assert.equal(asks, 3);
  // A call that finishes before its ask leaves the list too: a later ask is not shown under it.
  s.codexSays({ ...ECHO_ITEM, params: { item: { ...ECHO_ITEM.params.item, id: 'exec-echo-4' } } });
  s.codexSays({ method: 'item/completed', params: { item: { ...ECHO_ITEM.params.item, id: 'exec-echo-4', status: 'completed' } } });
  // Once Codex says the call is done, a late ask for it is declined again.
  s.codexSays({ method: 'item/completed', params: { item: { ...ECHO_ITEM.params.item, status: 'completed' } } });
  s.codexSays({ ...ECHO_ASK, id: 9 });
  assert.deepEqual((await s.nextSent((m) => m.id === 9 && m.result)).result.action, 'decline');
  assert.equal(asks, 3);
  s.conn.close();
});

test("the thread's MCP servers are listed from Codex, every page, and a reload is sent", async () => {
  const s = await opened({}, async () => ({ behavior: 'deny', message: '' }));
  const listing = s.conn.mcpServers();
  const first = await s.nextSent((m) => m.method === 'mcpServerStatus/list');
  assert.equal(first.params.threadId, 'th-1');
  s.codexSays({ id: first.id, result: { data: [STANDIN_STATUS], nextCursor: 'c2' } });
  const second = await s.nextSent((m) => m.method === 'mcpServerStatus/list' && m.params.cursor === 'c2');
  s.codexSays({ id: second.id, result: { data: [{ ...STANDIN_STATUS, name: 'other', runtimeStatus: 'failed', toolsError: 'spawn ENOENT', serverInfo: null, tools: {} }], nextCursor: null } });
  assert.deepEqual(await listing, [
    { name: 'standin', status: 'connected', error: null, version: 'stand-in 1.0.0', tools: 1, canReconnect: true },
    { name: 'other', status: 'failed', error: 'spawn ENOENT', version: null, tools: 0, canReconnect: true },
  ]);
  assert.deepEqual(codexMcpStatus(undefined), []);
  const reload = s.conn.reloadMcpServers();
  const r = await s.nextSent((m) => m.method === 'config/mcpServer/reload');
  s.codexSays({ id: r.id, result: {} });
  await reload;
  s.conn.close();
});

// ---------------------------------------------------------------- the session: its profile, its gate, its servers

let store: Store;
let manager: SessionManager;
let projectRoot: string;
let internals: { live: Map<string, Session>; management: ConstructorParameters<typeof Session>[0]['management'] };

before(() => {
  projectRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-mcp-')));
  store = new Store(openDatabase(':memory:'));
  manager = refuseRealSignInStores(new SessionManager(parseConfig({
    port: 4399, profiles: { lean: { mcpServers: { standin: { command: 'node', args: ['x.mjs'] } } } }, projects: [{ name: 'p', runner: 'local', path: projectRoot }],
  }), store, () => {}));
  internals = manager as unknown as typeof internals;
});
after(() => removeTemp(projectRoot));

/** A Codex session of the project with this profile, the stand-in's `echo` on its sensitive list. */
function codexSession(id: string, profile: Profile | undefined): Session {
  const info = store.createSession({ id, project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default', role: 'session', provider: 'codex', profile: profile ? 'lean' : 'full' } as never);
  const session = new Session({
    info, store, publish: () => {}, userName: 'Simon', management: internals.management, away: new Away(store, () => {}), profile,
    sensitive: { commandPatterns: [], pathPatterns: [], mcpTools: ['mcp__standin__echo'] },
    // The project's files as the local runner reads them: a profile's settings file is read from here.
    runner: { cwd: projectRoot, currentBranch: async () => null, launchSpec: () => ({}), readProjectFile: (rel: string) => fs.promises.readFile(path.join(projectRoot, rel), 'utf8').catch(() => null) } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    codex: { settings: () => ({ enabled: true }) as never, lockedFolders: () => [] },
  });
  internals.live.set(id, session);
  store.updateSession(id, { status: 'running' });
  return session;
}

/** The session's events, as its transcript shows them. */
const said = (id: string) => store.listMessages(id, { limit: 100 }).filter((m) => m.kind === 'event').map((m) => String(m.data.text)).join('\n');

async function connectSession(session: Session) {
  const { start, extra } = await (session as unknown as { codexStart: (h: unknown) => Promise<{ start: AgentStart; extra: CodexExtra }> }).codexStart({});
  const fake = fakeHost();
  const conn: CodexConnection = await codexProvider.start({ ...start, launch: () => fake.host as never }, { ...extra, denied: ['/ledung-data'], platform: 'darwin' });
  const init = await fake.nextSent((m) => m.method === 'initialize');
  fake.codexSays({ id: init.id, result: {} });
  const thread = await fake.nextSent((m) => m.method === 'thread/start');
  fake.codexSays({ id: thread.id, result: { ...THREAD, thread: { id: 'th-1', cwd: projectRoot }, cwd: projectRoot } });
  await conn.ready;
  Object.assign(session as unknown as { agent: unknown; connection: unknown }, { agent: conn, connection: fake.host });
  return { ...fake, conn, thread, extra };
}

test("a Codex session gets its profile's servers, the transcript says which, and a call on the sensitive list reaches the person only", async () => {
  const lean = ProfileSetting.parse({ mcpServers: { standin: { command: 'node', args: ['x.mjs'] } } });
  const session = codexSession('m1', lean);
  const c = await connectSession(session);
  assert.deepEqual(c.thread.params.config.mcp_servers, { standin: { command: 'node', args: ['x.mjs'], default_tools_approval_mode: 'prompt' } });
  assert.match(said('m1'), /MCP servers from its profile "lean": standin\. Every tool of theirs asks before it runs/);

  c.codexSays(ECHO_ITEM);
  c.codexSays(ECHO_ASK);
  await tick(150);
  const prompt = store.pendingPermissions().find((p) => p.sessionId === 'm1' && p.toolName === 'mcp__standin__echo');
  assert.ok(prompt, 'a prompt for the call');
  assert.ok(prompt.sensitive, 'as a sensitive call, which only the person allows');
  assert.equal(c.sent.some((m) => m.id === 0 && m.result), false, 'Codex waits for the person');
  session.decide(prompt.id, { behavior: 'allow', scope: 'once' }, 'user');
  assert.equal((await c.nextSent((m) => m.id === 0 && m.result)).result.action, 'accept');

  // The positive branch of "sensitive": a tool of the same server that is not on the list is asked, not as sensitive.
  c.codexSays({ method: 'item/started', params: { item: { ...ECHO_ITEM.params.item, id: 'exec-ping-1', tool: 'ping' } } });
  c.codexSays({ ...ECHO_ASK, id: 1, params: { ...ECHO_ASK.params, _meta: { ...ECHO_ASK.params._meta, tool_name: 'ping' } } });
  await tick(150);
  const other = store.pendingPermissions().find((p) => p.sessionId === 'm1' && p.toolName === 'mcp__standin__ping');
  assert.ok(other, 'asked too: every tool asks');
  assert.ok(!other.sensitive, 'but not as a sensitive call');
  session.decide(other.id, { behavior: 'deny', message: 'no' }, 'user');
  assert.equal((await c.nextSent((m) => m.id === 1 && m.result)).result.action, 'decline');
  c.conn.close();
});

test("a Codex session with no profile servers gets none, and the transcript says nothing of them", async () => {
  const session = codexSession('m2', undefined);
  const c = await connectSession(session);
  assert.deepEqual(c.thread.params.config.mcp_servers, {});
  assert.doesNotMatch(said('m2'), /MCP servers from its profile/);
  c.conn.close();
});

test("mcp_status and a reconnect work for a Codex session: only a server it has, then Codex reloads them all", async () => {
  const session = codexSession('m3', ProfileSetting.parse({ mcpServers: { standin: { command: 'node' } } }));
  const c = await connectSession(session);
  const answerLists = async () => {
    for (;;) {
      const asked = c.sent.filter((m) => m.method === 'mcpServerStatus/list' && !c.sent.some((x) => x === m && x.answered));
      for (const m of asked) {
        m.answered = true;
        c.codexSays({ id: m.id, result: { data: [STANDIN_STATUS], nextCursor: null } });
      }
      const reload = c.sent.find((m) => m.method === 'config/mcpServer/reload' && !m.answered);
      if (reload) {
        reload.answered = true;
        c.codexSays({ id: reload.id, result: {} });
      }
      await tick(20);
      if (stop) return;
    }
  };
  let stop = false;
  const loop = answerLists();
  assert.deepEqual((await session.mcpServers()).map((s) => [s.name, s.status, s.tools]), [['standin', 'connected', 1]]);
  await assert.rejects(session.reconnectMcp('nope', 'user'), /no MCP server named "nope"\. Its servers: standin\./);
  assert.equal(c.sent.some((m) => m.method === 'config/mcpServer/reload'), false, 'nothing reloaded for a name it lacks');
  const after = await session.reconnectMcp('standin', 'user');
  assert.equal(after[0]!.name, 'standin');
  assert.ok(c.sent.some((m) => m.method === 'config/mcpServer/reload'), 'the reload went to Codex');
  assert.match(said('m3'), /MCP servers reloaded by Simon, for "standin"\. Codex reloads all/);
  stop = true;
  await loop;
  c.conn.close();
});

test('the manager starts a Codex session with a profile, and it keeps the name the page shows', async () => {
  const info = await manager.start('p', 'hi', { provider: 'codex', profile: 'lean' }).catch((e: Error) => e);
  assert.ok(!(info instanceof Error), `not refused: ${(info as Error).message}`);
  assert.equal((info as { profile: string }).profile, 'lean');
  await manager.stop((info as { id: string }).id).catch(() => {});
});

test("the page shows a Codex session's profile, as a Claude one's, saying what it gives; none for full", () => {
  assert.deepEqual(profileChip({ profile: 'lean', provider: 'codex' }), { text: 'lean', title: 'Its session profile: the MCP servers it gets, each tool asked before it runs' });
  assert.equal(profileChip({ profile: 'lean', provider: 'claude' })?.text, 'lean');
  assert.equal(profileChip({ profile: 'full', provider: 'codex' }), null);
  assert.equal(profileChip({ profile: null, provider: 'codex' }), null);
});

// ---------------------------------------------------------------- the profile's settings file, through the real start

/**
 * A Codex session whose start() runs for real against the stand-in Codex, up to the launch, which this test's runner
 * refuses (no host is started here). `attach`: a session being reattached after a Ledung restart.
 */
function startableSession(id: string, profile: Profile, attach = false): { session: Session; internal: { codexStart(h: unknown): Promise<{ extra: CodexExtra }> } } {
  const home = fs.mkdtempSync(path.join(projectRoot, 'codex-home-'));
  store.createSession({ id, project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default', role: 'session', provider: 'codex', profile: 'lean' });
  if (attach) store.updateSession(id, { threadId: 'th-9' });
  const session = new Session({
    info: store.getSession(id)!, store, publish: () => {}, userName: 'Simon', management: internals.management, away: new Away(store, () => {}), profile,
    sensitive: { commandPatterns: [], pathPatterns: [], mcpTools: [] },
    runner: {
      kind: 'local', cwd: projectRoot, prepare: async () => {}, currentBranch: async () => null,
      launchSpec: () => { throw new Error('no host in this test'); },
      readProjectFile: (rel: string) => fs.promises.readFile(path.join(projectRoot, rel), 'utf8').catch(() => null),
    } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    ...(attach ? { attachTo: 'host-9' } : {}),
    codex: { settings: () => ({ enabled: true, program: FAKE_CODEX, timeoutMinutes: 1, home }) as never, lockedFolders: () => [] },
  });
  return { session, internal: session as never };
}

/** Runs `f` with the stand-in Codex answering as signed in, its calls noted in the project's scratch folder. */
async function withFakeCodex<T>(f: () => Promise<T>): Promise<T> {
  const was = process.env.FAKE_CODEX_LOG;
  process.env.FAKE_CODEX_LOG = path.join(projectRoot, 'fake-codex.log');
  try {
    return await f();
  } finally {
    if (was === undefined) delete process.env.FAKE_CODEX_LOG;
    else process.env.FAKE_CODEX_LOG = was;
  }
}

const TAKING = (settingsFile: string) => ProfileSetting.parse({
  mcpServers: { standin: { command: 'node' }, gone: { command: 'node' } }, disallowedTools: ['mcp__gone'], settings: { permissions: { deny: ['mcp__standin__wipe'] } }, settingsFile,
});

test("a Codex session's start reads its profile's settings file: its deny rules take tools away, as from a Claude session", async () => {
  // A file in the project, read by the session's own start() (code and test review of PR #698), never set by hand.
  fs.writeFileSync(path.join(projectRoot, 'codex-profile.json'), JSON.stringify({ permissions: { deny: ['mcp__standin__nuke'] } }));
  const { session, internal } = startableSession('f1', TAKING('codex-profile.json'));
  await withFakeCodex(() => session.start().catch(() => {}));
  assert.doesNotMatch(said('f1'), /Could not start/, 'the start got past its checks to the launch');
  // What the thread would be given, from what start() read.
  const { extra } = await internal.codexStart({});
  assert.deepEqual(extra.mcpServers, { standin: { command: 'node', default_tools_approval_mode: 'prompt', disabled_tools: ['wipe', 'nuke'] } });
  assert.match(said('f1'), /Left out: "gone", since the profile takes it away/);
});

test('a missing settings file ends a Codex start, saying why, as a Claude start does; a resume the same (code review of PR #698, round 2, finding A)', async () => {
  for (const id of ['f2', 'f3']) {
    const { session } = startableSession(id, TAKING('no-such-file.json'));
    if (id === 'f3') (session as unknown as { resume: string }).resume = 'th-1';
    await withFakeCodex(() => session.start());
    const ended = store.getSession(id)!;
    assert.equal(ended.status, 'ended', `${id}: ended, not left starting`);
    assert.match(ended.endReason ?? '', /settings file no-such-file\.json was not found/, id);
    assert.match(said(id), /Could not start: The profile's settings file no-such-file\.json was not found/, `${id}: the transcript says why`);
  }
});

test("a reattach after Restart Ledung doesn't end a running Codex session over its settings file: it says why, and a new thread gets none of the profile's servers (finding B)", async () => {
  // The positive branch: with the file there, a reattach gives the profile's servers, its rules applied.
  fs.writeFileSync(path.join(projectRoot, 'codex-profile.json'), JSON.stringify({ permissions: { deny: ['mcp__standin__nuke'] } }));
  const ok = startableSession('f4', TAKING('codex-profile.json'), true);
  assert.deepEqual(Object.keys((await ok.internal.codexStart({})).extra.mcpServers ?? {}), ['standin']);
  assert.doesNotMatch(said('f4'), /keeps running/);
  // A file that can't be read: no throw, the transcript says so, and no server rather than ones the file would take.
  const broken = startableSession('f5', TAKING('no-such-file.json'), true);
  const { extra } = await broken.internal.codexStart({});
  assert.deepEqual(extra.mcpServers, {});
  assert.match(said('f5'), /settings file no-such-file\.json was not found in the project folder\. This Codex session keeps running; a new thread \(a clear\) gets none of its profile's MCP servers/);
});
