// After a clear, the fresh conversation gets the person's last 3 messages (issue #705): what they typed into the
// session and their answers to its questions, word for word with their times; never Ledung's deliveries, a manager's
// message or a manager's decision, nor the /clear itself. Claude through its SessionStart hook, Codex with the first
// prompt of its new thread.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { Management } from '../src/sessions/management.ts';
import { Session } from '../src/sessions/session.ts';
import { Secrets } from '../src/secrets/secrets.ts';
import { LocalSecretRuntime } from '../src/secrets/runtime.ts';
import { metaPlaceBook, SessionSecrets } from '../src/secrets/live.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTemp } from './temp.ts';

function setup(provider: 'claude' | 'codex', locked: SessionSecrets | null = null) {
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
  store.createSession({ id: 'mgr', project: 'p', runner: 'local', title: 'Manager', parentId: null, permissionMode: 'default', role: 'manager' });
  const info = store.createSession({ id: 's', project: 'p', runner: 'local', title: 'Worker', parentId: 'mgr', permissionMode: 'default', provider });
  const session = new Session({
    info, store, publish: () => {}, userName: 'Martin', management, workflow: null, secrets: locked,
    runner: { kind: 'local', cwd: '.', currentBranch: async () => null, launchSpec: () => ({}) } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    codex: { settings: () => ({ enabled: true }) as never, lockedFolders: () => [] },
  });
  // As if start() had connected (test/session-clear.test.ts): deliver() needs a query, messages come in through onMessage.
  const priv = session as unknown as { q: unknown; onMessage(m: unknown): void; promptContext(text: string): Promise<string> };
  priv.q = {};
  store.updateSession('s', { status: 'idle' });
  const turnEnds = () => priv.onMessage({ type: 'result', subtype: 'success', num_turns: 1 });
  /** The person types a message and its turn ends. */
  const typed = (text: string) => { session.send(text); turnEnds(); };
  /** A question of the session's, answered by `by` ('user' or a manager's id) and delivered to it. */
  const answered = (question: string, answer: string, by: string, details?: Parameters<Store['createQuestion']>[0]['details']) => {
    const q = store.createQuestion({ sessionId: 's', question, options: null, addressedTo: by, details });
    store.answerQuestion(q.id, answer, by);
    session.deliver();
    turnEnds();
    return q.id;
  };
  /** The manager's message, delivered. */
  const fromManager = (text: string) => { store.addInbox('s', 'manager:mgr', text); session.deliver(); turnEnds(); };
  const clearEnds = () => {
    priv.onMessage({ type: 'system', subtype: 'conversation_reset' });
    if (provider === 'codex') priv.onMessage({ type: 'conversation_reset' });
    priv.onMessage({ type: 'result', subtype: 'success', num_turns: 0 });
  };
  return { store, session, priv, typed, answered, fromManager, clearEnds };
}

const signal = { signal: new AbortController().signal };

/** What Ledung's SessionStart hook adds for this source. */
async function sessionStart(session: Session, source: string): Promise<string> {
  const options = await session.claudeOptions({ onLine: () => {}, onStderr: () => {} });
  const out = await options.hooks!.SessionStart![0]!.hooks[0]!({ hook_event_name: 'SessionStart', source } as never, undefined, signal) as
    { hookSpecificOutput?: { additionalContext?: string } };
  return out.hookSpecificOutput?.additionalContext ?? '';
}

/** The person's words, in the order the block gives them. */
function carried(text: string): string[] {
  return [...text.matchAll(/Message (\d) of (\d), from Martin at \w{3} \d{1,2} \w{3} \d{4} \d{2}:\d{2} \S+:\n\n([\s\S]*?)\n\n---/g)].map((m) => m[3]!);
}

test('a Claude session cleared by the person gets their last 3 messages, answers included, never a manager\'s words or the /clear', async () => {
  const t = setup('claude');
  t.typed('One: the oldest request, past the three.');
  t.typed('Two: please fix the build.');
  const ours = t.answered('Merge it?', 'yes, merge', 'user');
  t.fromManager('MANAGER-WORDS: carry on with step 2.');
  t.answered('Which port?', 'MANAGER-DECISION 4399', 'mgr');
  // Ledung's own question about a refused call: the person's answer, but not to a question the session asked.
  t.answered('Run it?', 'REFUSAL-ALLOW once', 'user', { refusal: { toolName: 'Bash', input: { command: 'deploy' }, reason: 'r', toolUseId: 'r1' } });
  t.typed('Three: and copy the last 3 messages.');
  t.session.send('/clear');
  t.clearEnds();
  const text = await sessionStart(t.session, 'clear');
  assert.deepEqual(carried(text), ['Two: please fix the build.', `Answer to your question #${ours}:\n\nyes, merge`, 'Three: and copy the last 3 messages.']);
  assert.match(text, /^Your conversation was just cleared\. The last 3 messages Martin sent this session before the clear/);
  for (const not of ['One: the oldest', 'MANAGER-WORDS', 'MANAGER-DECISION', 'REFUSAL-ALLOW', '/clear']) assert.ok(!text.includes(not), `not carried: ${not}`);
  // Only a clear carries them: the same probe on a startup, a resume or a compact finds nothing.
  for (const source of ['startup', 'resume', 'compact']) assert.equal(await sessionStart(t.session, source), '', source);
});

test('clear_session carries the person\'s words too, and fewer than 3 are carried as they are; none adds nothing', async () => {
  const none = setup('claude');
  none.fromManager('MANAGER-WORDS only.');
  assert.equal(await sessionStart(none.session, 'clear'), '', 'nothing the person said: nothing added');

  const t = setup('claude');
  t.typed('Only this one.');
  const management = (t.session as unknown as { management: Management }).management;
  await management.clearSession('mgr', 's', 'Then go on with step 3.');
  t.store.updateSession('s', { clearDue: Date.now() - 1 });
  t.session.deliver();
  t.clearEnds();
  const text = await sessionStart(t.session, 'clear');
  assert.deepEqual(carried(text), ['Only this one.']);
  assert.match(text, /The last message Martin sent this session before the clear, word for word with its time/);
});

test('a Codex session gets the person\'s last 3 messages with the first prompt after its clear, and only that one', async () => {
  const t = setup('codex');
  t.typed('Alpha.');
  t.typed('Beta.');
  t.fromManager('MANAGER-WORDS.');
  t.typed('Gamma.');
  t.typed('Delta.');
  // Before a clear no prompt carries them: the probe's negative side.
  assert.ok(!(await t.priv.promptContext('before')).includes('Your conversation was just cleared'));
  t.session.send('/clear');
  t.clearEnds();
  // The person types after the clear: that message is the prompt itself, not one of the three.
  t.typed('Epsilon, after the clear.');
  const first = await t.priv.promptContext('Epsilon, after the clear.');
  assert.deepEqual(carried(first), ['Beta.', 'Gamma.', 'Delta.']);
  assert.ok(!first.includes('MANAGER-WORDS'));
  assert.ok(!(await t.priv.promptContext('next')).includes('Your conversation was just cleared'), 'once only');
});

test('a locked value the person typed is blanked in what the clear carries, the message around it kept', async () => {
  // The store blanks locked values when it writes, but a value locked after the message was stored is still in its row:
  // the carry turns a stored row back into the agent's input, so it blanks again (#468's rule). This store has no
  // blanker, so the row keeps the value, as such an older row does.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-carry-705-'));
  try {
    const VALUE = 'hunter2-correct-horse';
    const vault = Secrets.memory();
    const scope = { sessionId: 's', project: 'p' };
    await vault.add(scope, 'npm-token', VALUE, 'session');
    const meta = new Map<string, string>();
    const book = metaPlaceBook({ get: (k) => meta.get(k) ?? null, set: (k, v) => void meta.set(k, v) });
    const live = new SessionSecrets({ secrets: vault, scope, runtime: new LocalSecretRuntime(dir, 's', null), book, log: () => {} });
    const t = setup('claude', live);
    t.typed(`Publish with ${VALUE} please.`);
    assert.ok(t.store.listMessages('s', { limit: 50 }).some((m) => m.kind === 'user' && String(m.data.text).includes(VALUE)), 'premise: the stored row holds the value');
    t.session.send('/clear');
    t.clearEnds();
    const text = await sessionStart(t.session, 'clear');
    assert.ok(!text.includes(VALUE), 'the value never reaches the fresh conversation');
    assert.deepEqual(carried(text), ['Publish with 🔑npm-token please.'], 'the message is carried, the value as its blanked form');
  } finally {
    removeTemp(dir);
  }
});
