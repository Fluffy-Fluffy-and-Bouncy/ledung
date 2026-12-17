// A Codex session in Ledung's own session and manager (issue #579): what Ledung sends Codex at start, and the menu
// changes a Codex session can't take (code and test review of #588, fix round 1). The real manager, session and store;
// Codex itself is left out: codexStart's start is read before it is launched.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.ts';
import { SessionManager, UserError } from '../src/sessions/manager.ts';
import { Session } from '../src/sessions/session.ts';
import { Away } from '../src/sessions/away.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import type { AgentStart } from '../src/providers/provider.ts';
import { sessionControls } from '../web/src/sessionMenu.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

let store: Store;
let manager: SessionManager;
let projectRoot: string;
let internals: { live: Map<string, Session>; management: ConstructorParameters<typeof Session>[0]['management'] };

before(() => {
  projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-session-'));
  store = new Store(openDatabase(':memory:'));
  manager = refuseRealSignInStores(new SessionManager(parseConfig({ port: 4399, projects: [{ name: 'p', runner: 'local', path: projectRoot }] }), store, () => {}));
  internals = manager as unknown as typeof internals;
});

after(() => removeTemp(projectRoot));

function codexSession(id: string, model: string | undefined, codexModel: string | undefined): Session {
  const info = store.createSession({ id, project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default', role: 'session', provider: 'codex' });
  const session = new Session({
    info, store, publish: () => {}, userName: 'Simon', management: internals.management,
    away: new Away(store, () => {}),
    runner: { cwd: projectRoot, currentBranch: async () => null, launchSpec: () => ({}) } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    model, defaultModel: 'opus',
    codex: { settings: () => ({ enabled: true, model: codexModel }) as never, lockedFolders: () => [] },
  });
  internals.live.set(id, session);
  return session;
}

const startOf = async (s: Session): Promise<AgentStart> =>
  (await (s as unknown as { codexStart: (h: unknown) => Promise<{ start: AgentStart }> }).codexStart({})).start;

test("a Codex session asked for a Claude Code model (opus) starts with Codex's own instead: Codex refuses Claude Code's names", async () => {
  assert.equal((await startOf(codexSession('c1', 'opus', 'gpt-6-luna'))).model, 'gpt-6-luna', 'codex.model, not opus');
  assert.equal((await startOf(codexSession('c2', 'opus', undefined))).model, undefined, "Codex's default, not opus nor the project's");
  assert.equal((await startOf(codexSession('c3', 'gpt-6-luna-mini', 'gpt-6-luna'))).model, 'gpt-6-luna-mini', 'its own Codex model stays');
});

test('the manager refuses a model and a permission mode for a Codex session, and its ⚙ menu offers no Permissions', async () => {
  codexSession('c4', undefined, undefined);
  await assert.rejects(manager.setModel('c4', 'opus'), (e: Error) => e instanceof UserError && /Codex's model/.test(e.message));
  await assert.rejects(manager.setPermissionMode('c4', 'acceptEdits'), (e: Error) => e instanceof UserError && /no permission modes/.test(e.message));
  assert.equal(store.getSession('c4')!.permissionMode, 'default', 'nothing recorded');
  const shown = { role: 'session', status: 'idle', clearDue: null, compacting: null, claudeSessionId: null, claudeVersion: null, threadId: 'th' } as const;
  assert.ok(!sessionControls({ ...shown, provider: 'codex' } as never).menu.includes('permissions'));
  assert.ok(sessionControls({ ...shown, provider: 'claude' } as never).menu.includes('permissions'));
});

test("a Codex session's prompt is explained on the project's Claude account, so its usage is never counted as Codex's (#730 review 1)", async () => {
  const launchOf = (id: string) => (manager as unknown as { sideChatLaunch: (id: string, runId: string) => Promise<{ facts: { account?: string } }> }).sideChatLaunch(id, `explain-${id}-`);
  store.createSession({ id: 'c5', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default', role: 'session', provider: 'codex' });
  assert.equal((await launchOf('c5')).facts.account, 'default', "the project's Claude login (none set: the default), not codex");
  store.createSession({ id: 'k1', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default', role: 'session' });
  store.updateSession('k1', { account: 'work' });
  assert.equal((await launchOf('k1')).facts.account, 'work', "a Claude session's own account, as before");
});
