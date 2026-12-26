// An agent is known by what it can do, never as "not Codex" (issue #844): a session on an agent this Ledung doesn't know
// (one a newer Ledung made) keeps its id, is never run as Claude Code or as Codex, and is named as what it is.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.ts';
import { LocalRunner } from '../src/runners/local-runner.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { agentCan, AGENTS, NO_CAPABILITIES, type AgentDef } from '../src/shared/agents.ts';
import { CODEX_ACCOUNT, conversationId, type ProviderId } from '../src/shared/protocol.ts';
import { pageStartProvider } from '../src/server/server.ts';
import { usageAccount } from '../src/usage/recorder.ts';
import { accountChip, agentChip, assistantName } from '../web/src/sessionAgent.ts';
import { sessionControls, showsMcp } from '../web/src/sessionMenu.ts';
import { stripAccount } from '../web/src/limitAccount.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-agent-can-')));
process.env.LEDUNG_DATA_DIR = path.join(base, 'data');
fs.mkdirSync(process.env.LEDUNG_DATA_DIR, { recursive: true });
const prepare = LocalRunner.prototype.prepare;
let prepared = 0;
LocalRunner.prototype.prepare = async function () { prepared++; throw new Error('nothing is started in this test'); };
const made: SessionManager[] = [];
const databases: ReturnType<typeof openDatabase>[] = [];
after(() => {
  LocalRunner.prototype.prepare = prepare;
  for (const m of made) m.detachAll();
  // Windows can't remove a file that is still open.
  for (const d of databases) d.close();
  removeTemp(base);
});

const OTTER = 'otter' as ProviderId;

test('Claude Code and Codex keep what they could do; an unknown agent can do nothing, and no id is Claude Code', () => {
  assert.equal(agentCan('claude').permissionModes, true);
  assert.equal(agentCan(undefined), agentCan('claude'));
  assert.deepEqual([agentCan('codex').permissionModes, agentCan('codex').managers, agentCan('codex').docker], [false, true, false]);
  assert.equal(agentCan('otter'), NO_CAPABILITIES);
  assert.ok(Object.values(NO_CAPABILITIES).every((v) => v === false));
  const named = (AGENTS as readonly AgentDef[]).filter((a) => a.can);
  assert.deepEqual(named.map((a) => a.id), ['claude', 'codex'], 'the others can do nothing beyond the common core');
  for (const a of named) assert.deepEqual(Object.keys(a.can!).sort(), Object.keys(NO_CAPABILITIES).sort(), a.id);
});

test('a session on an unknown agent keeps its id and is never run, nor taken for Claude Code or Codex', async () => {
  const project = path.join(base, 'shop');
  fs.mkdirSync(project, { recursive: true });
  const db = openDatabase(path.join(base, 'ledung.db'));
  databases.push(db);
  const store = new Store(db);
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ userName: 'Kim', projects: [{ name: 'shop', runner: 'local', path: project }] }), store, () => {}));
  made.push(manager);
  const create = (id: string, provider: ProviderId) => {
    store.createSession({ id, project: 'shop', runner: 'local', title: id, parentId: null, permissionMode: 'default', provider });
    store.updateSession(id, { status: 'ended', claudeSessionId: 'claude-conversation', threadId: 'its-thread' });
    return store.getSession(id)!;
  };
  const s = create('s-otter', OTTER);
  assert.equal(s.provider, 'otter');
  assert.equal(conversationId(s), 'its-thread');
  assert.equal(conversationId(create('s-claude', 'claude')), 'claude-conversation', 'premise: a Claude session has its own');

  const resumed = await manager.resume('s-otter');
  assert.equal(resumed.status, 'ended');
  assert.match(resumed.endReason ?? '', /runs on "otter", an agent this Ledung doesn't know, so Ledung does not run it/);
  assert.equal(prepared, 0, 'nothing of it was prepared');
  await manager.resume('s-claude');
  assert.equal(prepared, 1, 'premise: a known agent gets as far as its runner');

  await assert.rejects(manager.setModel('s-otter', 'opus'), /doesn't know the models of otter/);
  await assert.rejects(manager.setEffort('s-otter', 'high'), /an agent this Ledung doesn't know/);
  await assert.rejects(manager.setPermissionMode('s-otter', 'auto'), /A otter session has no permission modes/);
  await assert.rejects(manager.start('shop', undefined, { provider: OTTER }), /an agent this Ledung doesn't know/);
  await assert.rejects(manager.startChat({ provider: OTTER }), /an agent this Ledung doesn't know/);
});

test('its usage is under an account of its own, not a Claude account nor the Codex one', () => {
  const account = usageAccount({ provider: 'otter', account: 'work' });
  assert.ok(![CODEX_ACCOUNT, 'work', 'default'].includes(account), account);
  assert.equal(usageAccount({ provider: 'claude', account: 'work' }), 'work');
  assert.equal(usageAccount({ account: null }), 'default');
  assert.equal(usageAccount({ provider: 'codex', account: 'work' }), CODEX_ACCOUNT);
});

test('the page names the agent, offers it none of Claude Code\'s controls, and may start only a known one', () => {
  const s = { project: 'shop', provider: OTTER, account: 'work', role: 'session', status: 'idle', clearDue: null, compacting: null, claudeSessionId: null, claudeVersion: null, threadId: 't' } as const;
  assert.equal(assistantName(s), 'otter');
  assert.equal(agentChip(s)?.text, 'otter');
  assert.deepEqual(agentChip({ provider: 'codex' }), { text: 'Codex', title: "Runs OpenAI's Codex" });
  assert.equal(agentChip({ provider: 'claude' }), null);
  assert.notEqual(accountChip(s)?.text, 'work');
  assert.ok(!sessionControls(s).menu.includes('permissions'));
  assert.ok(sessionControls({ ...s, provider: 'claude' }).menu.includes('permissions'));
  assert.equal(showsMcp(s), false);
  assert.equal(showsMcp({ ...s, provider: 'claude' }), true);
  assert.notEqual(stripAccount('x', [{ ...s, id: 'x' }], [{ name: 'shop', account: 'work' }], null).account, 'work');
  assert.throws(() => pageStartProvider({ provider: 'otter' }), /There is no agent "otter" here/);
  assert.equal(pageStartProvider({ provider: 'codex' }), 'codex');
});

test('no code reads "not Codex" as Claude Code: such a check is a capability (shared/agents.ts)', () => {
  // `provider !== 'codex'`, and `provider === 'codex' ? … : …` that names Claude in its other half.
  const wrong = /provider\s*!==\s*'(?:codex|claude)'|provider\s*===\s*'codex'\s*\?[^\n]*:\s*'?Claude/;
  assert.match("s.provider !== 'codex' && x", wrong, 'premise: the search finds one');
  assert.match("this.provider === 'codex' ? 'Codex' : 'Claude Code'", wrong, 'premise: and a name');
  const root = path.join(import.meta.dirname, '..');
  const hits: string[] = [];
  for (const dir of ['src', 'web/src', 'desktop']) {
    for (const f of fs.readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(f) || f.includes('node_modules')) continue;
      fs.readFileSync(path.join(root, dir, f), 'utf8').split('\n').forEach((l, i) => { if (wrong.test(l)) hits.push(`${dir}/${f}:${i + 1}: ${l.trim()}`); });
    }
  }
  assert.deepEqual(hits, []);
});
