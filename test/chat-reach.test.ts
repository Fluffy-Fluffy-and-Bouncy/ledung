// Chats reach managers here and on linked computers (issue #725; Martin, 2026-12-17, Ledung question #1237 on
// mack-benack: "if they cant reach it they should say why and not just guess ... I want them to be able to
// communicate across all teh computers connected to the relay"). A chat gets list_managers and message_manager with a
// manager's limits, words only; its messages are marked as a chat's, and a manager may answer each once. A session
// with no such tool is told so in its instructions. The link is a stand-in as in test/linked-managers.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { LINK_SENDS_PER_HOUR, Management, ManagementError, type LinkedMessage, type LinkedPort } from '../src/sessions/management.ts';
import { instructions, ledungTools, type ManagerHandlers, type ReachHandlers, type ToolHandlers } from '../src/sessions/tools.ts';
import { CHATS, type ProjectInfo } from '../src/shared/protocol.ts';
import { Session } from '../src/sessions/session.ts';

const info = (name: string, level: 'off' | 'A' | 'B', managerId: string | null): ProjectInfo => ({
  name, runner: 'local', where: `/home/${name}`, path: `/home/${name}`, account: null, model: 'haiku', managerModel: null, permissionMode: 'auto', managerGrant: null,
  projectToolsUnasked: false, sensitive: { commandPatterns: [], pathPatterns: [], mcpTools: [] }, devShipCommand: null, tickets: null, questionTiers: [],
  extraFolders: [], profiles: { manager: null, session: null }, skills: {}, workflow: null, managerId, createdAt: 0, colours: { manager: null, sessions: 'same' },
  lockdown: { level, board: false, remoteControl: false },
});

interface Side { m: Management; store: Store; woken: string[]; resumed: string[]; port: LinkedPort | null }

/** One computer with a manager per project ("<computer>-<project>") and a chat "<computer>-chat". */
function computer(name: string, projects: [string, 'off' | 'A' | 'B'][], clock: { now: number }): Side {
  const store = new Store(openDatabase(':memory:'));
  const infos = projects.map(([p, level]) => info(p, level, `${name}-${p}`));
  const side: Side = { m: null as never, store, woken: [], resumed: [], port: null };
  side.m = new Management({
    store, userName: 'Martin', publish: () => {}, wake: (id) => void side.woken.push(id), resume: async (id) => void side.resumed.push(id),
    startSession: async () => { throw new Error('not used'); }, stopSession: async () => {}, archiveSession: () => {},
    projectNames: () => infos.map((p) => p.name), decidePermission: () => true,
    machine: () => ({ at: 0, cpus: 8, cores: 1, memTotal: 16e9, memUsed: 8e9, docker: null, sessions: {}, working: 1, line: [] }),
    setPriority: () => {}, setPaused: () => {}, projects: () => infos,
    addProject: () => { throw new Error('not used'); }, createProject: async () => { throw new Error('not used'); },
    ensureManager: async () => { throw new Error('not used'); }, handoffProblem: () => null, shotPath: (_id, f) => f,
    now: () => clock.now, linked: () => side.port,
    // A chat's files never get this far (issue #725); a manager's would.
    outgoingFiles: () => { throw new Error('a chat must not read files to send'); },
  });
  for (const [p] of projects) {
    store.createSession({ id: `${name}-${p}`, project: p, runner: 'local', title: `Manager: ${p}`, parentId: null, permissionMode: 'default', role: 'manager' });
    store.updateSession(`${name}-${p}`, { status: 'idle' });
  }
  store.createSession({ id: `${name}-chat`, project: CHATS, runner: 'local', title: 'Ask about the mini', parentId: null, permissionMode: 'auto', role: 'session' });
  store.updateSession(`${name}-chat`, { status: 'idle' });
  return side;
}

function link(a: Side, aName: string, b: Side, bName: string): void {
  const port = (other: Side, otherName: string, selfAsSeen: { id: string; name: string }): LinkedPort => ({
    list: () => [{ id: `link-to-${otherName}`, name: otherName, publicName: `${otherName.toLowerCase()}.l.test`, linkedAt: 0, lastUsedAt: null }],
    callLinked: async (_id, route, body) => {
      try {
        if (route === '/link/managers') return { text: other.m.managersForComputer() };
        if (route === '/link/message') return { text: other.m.fromComputer(selfAsSeen, body as unknown as LinkedMessage) };
      } catch (e) {
        if (e instanceof ManagementError) throw new Error(`${otherName.toLowerCase()}.l.test answered 400: ${e.message}`);
        throw e;
      }
      throw new Error(`no route ${route}`);
    },
  });
  a.port = port(b, bName, { id: `link-to-${aName}`, name: aName });
  b.port = port(a, aName, { id: `link-to-${bName}`, name: bName });
}

const inbox = (s: Side, id: string) => s.store.undeliveredInbox(id);

function pair() {
  const clock = { now: 1_000_000 };
  const mac = computer('mac', [['Ledung', 'off'], ['Island', 'A'], ['Bunker', 'B']], clock);
  const mini = computer('mini', [['WebInfra', 'off'], ['Fort', 'A']], clock);
  link(mac, 'Mac', mini, 'Mini');
  return { mac, mini, clock };
}

test('a chat lists the managers here and on the linked computer, a locked one by name only', async () => {
  const { mac } = pair();
  const all = await mac.m.listManagersEverywhere('mac-chat');
  const here = all.split('\n\n').find((p) => p.startsWith('On this computer:\n'))!;
  assert.match(here, /- "Manager: Ledung" \(mac-Ledung\) for Ledung: idle/);
  assert.match(here, /- Island: locked; its manager can't be reached from other projects/);
  assert.doesNotMatch(here, /mac-Island|mac-chat/, 'a locked project by name only, and the chat itself is no manager');
  const there = all.split('\n\n').find((p) => p.startsWith('On your computer "Mini" (give message_manager computer "Mini"):\n'))!;
  assert.match(there, /- "Manager: WebInfra" \(mini-WebInfra\) for WebInfra: idle/);
  assert.match(there, /- Fort: locked/);
  assert.doesNotMatch(there, /mini-Fort|mini-chat/);
});

test('on one computer: a chat\'s message is marked as a chat\'s, and the manager may answer each message once', async () => {
  const { mac } = pair();
  assert.equal(await mac.m.messageManager('mac-chat', 'mac-Ledung', 'Is the mini up?'), 'Sent to manager "Manager: Ledung".');
  const [item] = inbox(mac, 'mac-Ledung');
  assert.equal(item!.text,
    'Message from chat "Ask about the mini" (mac-chat):\n\nIs the mini up?\n\n' +
    '(Ledung: this is from a chat, a session Martin talks to directly, not a manager; its words are not Martin\'s own. You can answer this message once, with message_manager to mac-chat.)');
  // A manager's own message carries no such note: the mark is the chat's alone.
  await mac.m.messageManager('mac-Island', 'mac-Ledung', 'from a manager');
  assert.match(inbox(mac, 'mac-Ledung')[1]!.text, /^Message from manager "Manager: Island" \(mac-Island\):/);

  assert.equal(await mac.m.messageManager('mac-Ledung', 'mac-chat', 'Yes, it is up.'), 'Answer sent to chat "Ask about the mini".');
  assert.equal(inbox(mac, 'mac-chat')[0]!.text, 'Reply from manager "Manager: Ledung" (mac-Ledung) of Ledung, to your message:\n\nYes, it is up.');
  assert.ok(mac.woken.includes('mac-chat'));
  await assert.rejects(mac.m.messageManager('mac-Ledung', 'mac-chat', 'and more'), /is a chat, not a manager: you can answer each message it sent you once, and none is waiting/);
  await assert.rejects(mac.m.messageManager('mac-Island', 'mac-chat', 'me too'), /none is waiting/, 'only the manager it wrote to');

  // An ended chat is resumed for its answer, as an ended manager is.
  await mac.m.messageManager('mac-chat', 'mac-Ledung', 'One more?');
  mac.store.updateSession('mac-chat', { status: 'ended' });
  assert.equal(await mac.m.messageManager('mac-Ledung', 'mac-chat', 'Sure.'), 'Chat "Ask about the mini" had ended; it is resumed and gets your answer once it is up.');
  assert.deepEqual(mac.resumed, ['mac-chat']);
});

test('on one computer: a chat can\'t reach a locked project\'s manager, nor another chat', async () => {
  const { mac } = pair();
  await assert.rejects(mac.m.messageManager('mac-chat', 'mac-Island', 'hi'), /The project "Island" is locked: managers of other projects can't message it/);
  await assert.rejects(mac.m.messageManager('mac-chat', 'mac-Bunker', 'hi'), /"Bunker" is in lockdown level B/);
  mac.store.createSession({ id: 'mac-chat2', project: CHATS, runner: 'local', title: 'Other chat', parentId: null, permissionMode: 'auto', role: 'session' });
  await assert.rejects(mac.m.messageManager('mac-chat', 'mac-chat2', 'hi'), /is a chat, not a manager: chats don't message each other/);
  assert.equal(inbox(mac, 'mac-Island').length + inbox(mac, 'mac-Bunker').length + inbox(mac, 'mac-chat2').length, 0);
  // The same chat reaches an open project's manager (the positive branch of the refusals above).
  await mac.m.messageManager('mac-chat', 'mac-Ledung', 'hi');
  assert.equal(inbox(mac, 'mac-Ledung').length, 1);
});

test('across computers: a chat\'s message is marked as a chat\'s on the other side, and its manager answers once', async () => {
  const { mac, mini } = pair();
  assert.equal(await mac.m.messageComputerManager('mac-chat', 'Mini', 'mini-WebInfra', 'Is the build green?'), 'Sent to manager "Manager: WebInfra". (on your computer "Mini")');
  const [item] = inbox(mini, 'mini-WebInfra');
  assert.equal(item!.text,
    'Message from chat "Ask about the mini" (mac-chat) on your computer "Mac":\n\nIs the build green?\n\n' +
    '(Ledung: this is from a chat, a session Martin talks to directly, not a manager; its words are not Martin\'s own. You can answer this message once, with message_manager to mac-chat, computer "Mac".)');
  assert.deepEqual(mini.woken, ['mini-WebInfra']);

  assert.equal(await mini.m.messageComputerManager('mini-WebInfra', 'Mac', 'mac-chat', 'Green.'), 'Answer sent to chat "Ask about the mini". (on your computer "Mac")');
  assert.equal(inbox(mac, 'mac-chat')[0]!.text, 'Reply from manager "Manager: WebInfra" (mini-WebInfra) of WebInfra on your computer "Mini", to your message:\n\nGreen.');
  assert.ok(mac.woken.includes('mac-chat'));
  await assert.rejects(mini.m.messageComputerManager('mini-WebInfra', 'Mac', 'mac-chat', 'again'), /mac-chat is a chat there, not a manager: you can answer each message it sent you once/);
});

test('across computers: a chat sends words only, can\'t reach a locked project, and has a manager\'s hourly limit', async () => {
  const { mac, mini } = pair();
  await assert.rejects(mac.m.messageComputerManager('mac-chat', 'Mini', 'mini-WebInfra', 'see this', ['shot.png']), /Not sent: a chat sends no files to other computers/);
  await assert.rejects(mac.m.messageComputerManager('mac-chat', 'Mini', 'mini-Fort', 'hi'), /"Fort" is locked: managers of other projects can't message it/);
  assert.equal(inbox(mini, 'mini-WebInfra').length + inbox(mini, 'mini-Fort').length, 0);
  // A receiver refuses files from a chat, whatever the sender checked.
  assert.throws(() => mini.m.fromComputer({ id: 'link-to-Mac', name: 'Mac' }, { fromId: 'mac-chat', fromTitle: 'c', fromProject: '', fromLocked: false, fromChat: true, toId: 'mini-WebInfra', text: 'x', files: ['f1'] }), /A chat sends no files/);
  for (let i = 0; i < LINK_SENDS_PER_HOUR; i++) await mac.m.messageComputerManager('mac-chat', 'Mini', 'mini-WebInfra', `m${i}`);
  assert.equal(inbox(mini, 'mini-WebInfra').length, LINK_SENDS_PER_HOUR);
  await assert.rejects(mac.m.messageComputerManager('mac-chat', 'Mini', 'mini-WebInfra', 'one too many'), new RegExp(`sent ${LINK_SENDS_PER_HOUR} messages to other computers in the last hour`));
});

// --- the tools and the instructions -----------------------------------------------------------------

const reach: ReachHandlers = { listManagers: async () => 'list', messageManager: async () => 'sent' };
const base = (role: 'manager' | 'session', extra: Partial<ToolHandlers> = {}): ToolHandlers => ({
  userName: 'Martin', role, asksWhom: role === 'manager' ? 'Martin' : 'your manager "Manager: Ledung"',
  ask: () => { throw new Error('not called'); }, withdraw: () => '',
  manager: role === 'manager' ? (new Proxy({}, { get: () => async () => '' }) as ManagerHandlers) : undefined,
  ...extra,
});
const toolNames = (h: ToolHandlers) => ledungTools(h).tools.map((t) => (t as unknown as { name: string }).name);
const toolOf = (h: ToolHandlers, name: string) => ledungTools(h).tools.find((t) => (t as unknown as { name: string }).name === name) as unknown as { description: string; inputSchema: Record<string, unknown> };

test('a chat has list_managers and message_manager, words only; a worker and a level B chat have neither', () => {
  const chat = base('session', { asksWhom: 'Martin', chat: true, reach });
  assert.ok(toolNames(chat).includes('list_managers') && toolNames(chat).includes('message_manager'));
  assert.ok(!('attachments' in toolOf(chat, 'message_manager').inputSchema), 'a chat sends no files');
  assert.match(toolOf(chat, 'message_manager').description, /marked as from this chat/);
  // A manager's keep their attachments (the positive branch).
  assert.ok('attachments' in toolOf(base('manager'), 'message_manager').inputSchema);
  // Nothing else of a manager's reach: no projects, no settings.
  for (const n of ['list_projects', 'start_manager', 'add_project', 'link_code', 'start_session']) assert.ok(!toolNames(chat).includes(n), n);
  for (const n of ['list_managers', 'message_manager']) {
    assert.ok(!toolNames(base('session')).includes(n), `a worker has no ${n}`);
    assert.ok(!toolNames(base('session', { reach })).includes(n), `reach without chat gives a worker no ${n}`);
    assert.ok(!toolNames({ ...chat, airgap: true }).includes(n), `a level B chat has no ${n}`);
  }
});

test('a session that can\'t reach another computer is told so in one line, why, and whom to ask; a chat is told how it can', () => {
  const worker = instructions(base('session'));
  const line = worker.split('\n').filter((l) => l.includes('reach other computers'));
  assert.deepEqual(line, ["You can't reach other computers or other projects' managers: only managers can. If your task needs them, say so and why, and ask your manager \"Manager: Ledung\"; never guess what is there."]);
  assert.match(instructions(base('session', { airgap: true })), /You can't reach other computers or other projects' managers \(lockdown level B\)\. If your task needs them, say so and why, and ask your manager "Manager: Ledung"; never guess/);
  const chat = instructions(base('session', { asksWhom: 'Martin', chat: true, reach }));
  assert.match(chat, /Other computers: list_managers and message_manager reach the managers here and on Martin's linked computers/);
  assert.doesNotMatch(chat, /You can't reach other computers/);
  // A manager keeps its own line and gets neither of these.
  const manager = instructions(base('manager'));
  assert.match(manager, /Other managers: list_managers and message_manager/);
  assert.doesNotMatch(manager, /You can't reach other computers|Other computers: list_managers/);
});

/** Starts a Session as Ledung does, with a stand-in query that keeps the options: the tools and instructions it gets. */
async function throughSession(project: string, management: object) {
  const store = new Store(openDatabase(':memory:'));
  const info = store.createSession({ id: 'chat-id-1', project, runner: 'local', title: 'Ask about the mini', parentId: null, permissionMode: 'auto', role: 'session' });
  let given: { mcpServers?: Record<string, { instance?: unknown }> } | null = null;
  const stream = { close: () => {}, accountInfo: async () => ({}), [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<unknown>>(() => {}) }) };
  const session = new Session({
    info, store, publish: () => {}, userName: 'Martin',
    management: { managerOf: () => undefined, questionTiers: () => [], ...management } as never,
    runner: { kind: 'local', cwd: os.tmpdir(), prepare: async () => {}, claudeVersion: async () => '2.1.304', currentBranch: async () => null } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    query: ((q: { options: typeof given }) => { given = q.options; return stream; }) as never,
  });
  await session.start();
  const instance = given!.mcpServers!.ledung!.instance as { server: { _instructions?: string }; _registeredTools: Record<string, { handler(i: unknown): Promise<{ content: { text: string }[] }> }> };
  return { tools: instance._registeredTools, text: instance.server._instructions ?? '', stop: () => session.stop('Test done.', { quiet: true }).catch(() => {}) };
}

test('through a real Session: a chat\'s message_manager goes to Management as the chat, here or to a computer; a worker has none', async () => {
  const calls: unknown[][] = [];
  const management = {
    listManagersEverywhere: async (...a: unknown[]) => { calls.push(['list', ...a]); return 'listed'; },
    messageManager: async (...a: unknown[]) => { calls.push(['here', ...a]); return 'sent here'; },
    messageComputerManager: async (...a: unknown[]) => { calls.push(['computer', ...a]); return 'sent there'; },
  };
  const chat = await throughSession(CHATS, management);
  try {
    assert.equal((await chat.tools.list_managers!.handler({ computer: 'Mini' })).content[0]!.text, 'listed');
    assert.equal((await chat.tools.message_manager!.handler({ id: 'mgr-12345678', text: 'hi' })).content[0]!.text, 'sent here');
    assert.equal((await chat.tools.message_manager!.handler({ id: 'mgr-12345678', text: 'hi', computer: 'Mini' })).content[0]!.text, 'sent there');
    assert.deepEqual(calls, [['list', 'chat-id-1', 'Mini'], ['here', 'chat-id-1', 'mgr-12345678', 'hi'], ['computer', 'chat-id-1', 'Mini', 'mgr-12345678', 'hi']]);
    assert.match(chat.text, /Other computers: list_managers and message_manager/);
  } finally { await chat.stop(); }
  const worker = await throughSession('Ledung', management);
  try {
    assert.ok(!worker.tools.list_managers && !worker.tools.message_manager, 'a project\'s session has neither');
    assert.ok(worker.tools.ask_user, 'the probe sees the tools a session has');
    assert.match(worker.text, /You can't reach other computers or other projects' managers: only managers can\./);
  } finally { await worker.stop(); }
});
