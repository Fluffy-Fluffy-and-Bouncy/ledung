// Updated instructions reach sessions that already run (issue #546; Simon, 2026-12-03: always automatic, no setting).
// Claude Code keeps an MCP server's instructions in the conversation across a resume and writes them again only at a
// compact or clear, from what the process was launched with (proved in a throwaway Ledung, 2026-12-03). So managers and
// chats are compacted at a quiet moment, restarted first when their process has older text; working sessions get a note.
// Claude Code is never started here: a session's start, stop and idle state are the test's own.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { Management } from '../src/sessions/management.ts';
import { Session } from '../src/sessions/session.ts';
import { instructions, type ToolHandlers } from '../src/sessions/tools.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { CHATS, type SessionInfo } from '../src/shared/protocol.ts';
import {
  changedLines, instructionsFingerprint, noteSentEvent, refreshAction, refreshedEvent, refreshNote, REFRESH_REQUESTER,
} from '../src/sessions/instructions-refresh.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const OLD = 'You run inside Ledung.\nRule one.\nRule two.';
const NEW = 'You run inside Ledung.\nRule one, reworded.\nRule two.\nRule three.';

// --- The decision and the texts -------------------------------------------------------------------

test('what is done: nothing when unchanged or already done for this text; a note or a compact; a restart first when the process has older text', () => {
  const st = (held: string | null, launched: string | null, acted: string | null = null) => ({ held, launched, acted });
  assert.equal(refreshAction(st(null, null), NEW, 'compact'), 'baseline', 'a session from before #546 is taken as it is');
  assert.equal(refreshAction(st(NEW, OLD), NEW, 'compact'), 'none', 'an update that changes nothing compacts nothing');
  assert.equal(refreshAction(st(OLD, NEW, instructionsFingerprint(NEW)), NEW, 'compact'), 'none', 'once per change, never a loop');
  assert.equal(refreshAction(st(OLD, NEW, instructionsFingerprint('older')), NEW, 'compact'), 'compact', 'a new change after an earlier one');
  assert.equal(refreshAction(st(OLD, OLD), NEW, 'compact'), 'restart', 'a compact would bring back the launched text');
  assert.equal(refreshAction(st(OLD, null), NEW, 'compact'), 'restart', 'launched by an older Ledung: not known, so restarted');
  assert.equal(refreshAction(st(OLD, OLD), NEW, 'note'), 'note');
});

test('the changes are whole lines; the chat names only the version, the note carries the lines', () => {
  const changes = changedLines(OLD, `${NEW}\n\n`);
  assert.deepEqual(changes, { added: ['Rule one, reworded.', 'Rule three.'], removed: ['Rule one.'] });
  // Simon, 2026-12-03: the chat doesn't say which instructions changed; only the note to a working session does.
  assert.equal(refreshedEvent('3.15'), 'Instructions refreshed for Ledung 3.15.');
  assert.equal(noteSentEvent('3.15'), 'Updated instructions for Ledung 3.15 sent to this session, with its next message.');
  assert.equal(refreshNote('3.15', changes),
    "Ledung's instructions to you changed (Ledung 3.15). They now read as below; they replace what your Ledung instructions said on the same points.\n\n" +
    'New or changed:\n- Rule one, reworded.\n- Rule three.\n\nNo longer there:\n- Rule one.');
  const long = 'x'.repeat(400);
  assert.ok(refreshNote('1', changedLines('', long)).includes(long), 'whole in the note');
  assert.ok(refreshNote('1', changedLines('', 'y'.repeat(9000))).length <= 6000);
  const many = changedLines('', Array.from({ length: 8 }, (_, i) => `Line ${i}.`).join('\n'));
  assert.match(refreshNote('1', many), /- Line 7\.$/, 'every line in the note');
});

// --- The session: what it launched with and what its conversation holds ---------------------------

function sessionSetup(opts: { resume?: string; attachTo?: string; helper?: boolean; provider?: 'claude' | 'codex'; role?: 'manager' | 'session' } = {}) {
  const store = new Store(openDatabase(':memory:'));
  const management = new Management({
    store, userName: 'Simon', publish: () => {}, wake: () => {}, resume: async () => {},
    startSession: async () => { throw new Error('not used'); },
    stopSession: async () => {}, archiveSession: () => {}, projectNames: () => ['p'], decidePermission: () => true,
    machine: () => ({ at: 0, cpus: 8, cores: 1, memTotal: 16e9, memUsed: 8e9, docker: null, sessions: {}, working: 1, line: [] }),
    setPriority: () => {}, setPaused: () => {},
    projects: () => [], addProject: () => { throw new Error('not used'); }, createProject: async () => { throw new Error('not used'); },
    ensureManager: async () => { throw new Error('not used'); },
    handoffProblem: () => null, shotPath: (_id, file) => file,
  });
  const info = store.createSession({ id: 'm', project: 'p', runner: 'local', title: 'Manager', parentId: null, permissionMode: 'default', role: opts.role ?? 'manager', provider: opts.provider });
  const pushed: string[] = [];
  const session = new Session({
    info, store, publish: () => {}, userName: 'Simon', management, grant: 'merge docs PRs', resume: opts.resume, attachTo: opts.attachTo,
    helper: opts.helper ? { handlers: {} as never, builtInTools: [], promptLine: () => null } : null,
    runner: { cwd: '.', currentBranch: async () => null } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
  } as never);
  const s = session as unknown as { q: unknown; onMessage(m: unknown): void; input: { push(t: string): void }; noteInstructionsLaunched(t: string | null): void };
  s.q = {};
  s.input = { push: (t: string) => pushed.push(t) };
  store.updateSession('m', { status: 'idle' });
  const events = () => store.listMessages('m', { limit: 100 }).filter((x) => x.kind === 'event').map((x) => x.data.text as string);
  return { store, management, session, pushed, events, feed: (m: unknown) => s.onMessage(m), launched: (t: string | null) => s.noteInstructionsLaunched(t) };
}

const BOUNDARY = { type: 'system', subtype: 'compact_boundary', uuid: 'b1', compact_metadata: { trigger: 'manual', pre_tokens: 70_700, post_tokens: 2_400, duration_ms: 15_700 } };

test('a fresh start holds what it is launched with; a resume only launches with it; a reattached process changes nothing', () => {
  const fresh = sessionSetup();
  fresh.launched(NEW);
  assert.deepEqual(fresh.store.instructionsState('m'), { held: NEW, launched: NEW, acted: null });
  const resumed = sessionSetup({ resume: 'claude-1' });
  resumed.store.setInstructionsState('m', { held: OLD, launched: OLD });
  resumed.launched(NEW);
  assert.deepEqual(resumed.store.instructionsState('m'), { held: OLD, launched: NEW, acted: null }, 'the conversation keeps the old text');
  const attached = sessionSetup({ attachTo: 'host' });
  attached.store.setInstructionsState('m', { held: OLD, launched: OLD });
  attached.launched(NEW);
  assert.deepEqual(attached.store.instructionsState('m'), { held: OLD, launched: OLD, acted: null });
});

test("the instructions a session would get now are tools.ts's, with its own facts; none for the Ledung Helper", async () => {
  const { session } = sessionSetup();
  const text = (await session.currentInstructions())!;
  assert.match(text, /^You run inside Ledung, which manages several Claude Code sessions for Simon\./);
  assert.match(text, /Your standing grant: merge docs PRs\./);
  assert.equal(await sessionSetup({ helper: true }).session.currentInstructions(), null);
});

/** The text a session's process is launched with: what claudeStart and codexStart record, from its tool handlers. */
async function launchText(session: Session): Promise<string> {
  return instructions(await (session as unknown as { toolHandlers(): Promise<ToolHandlers> }).toolHandlers());
}

const REFUSED_LINE = /call need_refused_call with a one-line reason/;

test('the refresh check reads the same instructions a session is launched with, for a Claude and a Codex session (issue #625)', async () => {
  // A Claude session's launch text has the need_refused_call line; the check's text didn't, so every Claude session was
  // told the line was gone with nothing changed, and told again after each compact or clear (#625's loopback).
  for (const provider of ['claude', 'codex'] as const) {
    for (const role of ['manager', 'session'] as const) {
      const { session } = sessionSetup({ provider, role });
      const launched = await launchText(session);
      assert.equal(await session.currentInstructions(), launched, `${provider} ${role}`);
      // The probe sees the line where it is: only a Claude session has the tool (#606).
      assert.equal(REFUSED_LINE.test(launched), provider === 'claude', `${provider} ${role}: the line where the tool is`);
    }
  }
});

test("any compact or clear brings the launched text in; Ledung's own says what changed, once", () => {
  const { store, management, session, pushed, feed, events } = sessionSetup({ resume: 'claude-1' });
  store.setInstructionsState('m', { held: OLD, launched: NEW });
  // The person's own /compact (or Claude Code's auto-compact): the conversation now holds the new text, nothing said.
  feed(BOUNDARY);
  assert.equal(store.instructionsState('m').held, NEW);
  assert.ok(!events().some((e) => e.startsWith('Instructions refreshed')));
  // Ledung's own: requested as Ledung's, and the chat says what changed once it went in.
  store.setInstructionsState('m', { held: OLD });
  assert.equal(management.refreshCompact('m'), null);
  store.setInstructionsRefreshing('m', { event: refreshedEvent('3.15'), note: 'unused' });
  session.deliver();
  assert.equal(pushed.at(-1), '/compact');
  assert.equal(store.getSession('m')!.compacting!.requester, REFRESH_REQUESTER);
  assert.match(events().at(-1)!, /^Compact requested by Ledung, to load its updated instructions/);
  for (const m of [BOUNDARY, { type: 'result', subtype: 'success', num_turns: 0, result: '' }]) feed(m);
  assert.equal(store.instructionsState('m').held, NEW);
  assert.match(events().at(-1)!, /^Instructions refreshed for Ledung 3\.15/);
  assert.equal(store.instructionsRefreshing('m'), null);
  // A clear does the same.
  store.setInstructionsState('m', { held: OLD });
  feed({ type: 'conversation_reset' });
  assert.equal(store.instructionsState('m').held, NEW);
});

test("Ledung's refresh compact that fails: said in the chat, and the changed lines go in as a note instead; no compact again", () => {
  const { store, management, session, feed, events, pushed } = sessionSetup({ resume: 'claude-1' });
  store.setInstructionsState('m', { held: OLD, launched: NEW });
  management.refreshCompact('m');
  store.setInstructionsRefreshing('m', { event: 'refreshed', note: refreshNote('3.15', changedLines(OLD, NEW)) });
  session.deliver();
  for (const m of [
    { type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'API Error: Request was aborted.' },
    { type: 'result', subtype: 'success', num_turns: 0, result: '' },
  ]) feed(m);
  assert.ok(events().includes('Compact failed: API Error: Request was aborted.'));
  assert.equal(events().at(-1), "Ledung's updated instructions could not be loaded with a compact; the session gets the changed lines as a note instead.");
  assert.equal(store.instructionsRefreshing('m'), null);
  assert.equal(store.getSession('m')!.compacting, null, 'no compact again');
  assert.equal(store.instructionsState('m').held, NEW, 'the next change counts from here');
  assert.ok(!pushed.includes('/compact', pushed.indexOf('/compact') + 1));
  const delivered = store.listMessages('m', { limit: 100 }).filter((x) => x.kind === 'user').at(-1)!;
  assert.match(delivered.data.context, /Ledung's instructions to you changed \(Ledung 3\.15\).*- Rule three\./s, 'the note went in at once');
});

test("a compact that brings back older text than the session was last sent: the change counts as not handled again", () => {
  // A run's session told by note while its process still runs with the old text (code review of PR #547, finding 1).
  const { store, feed } = sessionSetup({ resume: 'claude-1' });
  store.setInstructionsState('m', { held: NEW, launched: OLD, acted: instructionsFingerprint(NEW), notebase: OLD });
  feed(BOUNDARY);
  assert.deepEqual(store.instructionsState('m'), { held: OLD, launched: OLD, acted: null });
  assert.equal(store.instructionsNoteBase('m'), null, 'the next note counts from what it now holds');
  // Once the process has the text Ledung last acted on, a compact leaves that mark alone: once per change.
  store.setInstructionsState('m', { held: OLD, launched: NEW, acted: instructionsFingerprint(NEW) });
  feed(BOUNDARY);
  assert.deepEqual(store.instructionsState('m'), { held: NEW, launched: NEW, acted: instructionsFingerprint(NEW) });
});

test("Ledung's refresh compact is counted as Ledung's, not a manager's (code review of PR #547, nit 3)", () => {
  const { store, management, session, feed } = sessionSetup({ resume: 'claude-1' });
  const totals = (n: number) => ({ 'claude-haiku-5-5': { inputTokens: n, outputTokens: n, cacheReadInputTokens: n, cacheCreationInputTokens: n } });
  // Each line as the host gives it: stored and counted first, then handled.
  const host = session as unknown as { onHostLine(seq: number, at: number, json: string): void };
  let seq = 0;
  const line = (m: unknown) => { host.onHostLine(++seq, Date.now(), JSON.stringify(m)); feed(m); };
  line({ type: 'result', subtype: 'success', num_turns: 1, result: 'done', modelUsage: totals(100) });
  management.refreshCompact('m');
  session.deliver();
  line(BOUNDARY);
  line({ type: 'result', subtype: 'success', num_turns: 0, result: '', modelUsage: totals(150) });
  const rows = (store as unknown as { db: { prepare(q: string): { all(): { trigger: string }[] } } }).db
    .prepare("SELECT trigger FROM usage WHERE kind = 'compaction'").all();
  assert.deepEqual(rows.map((r) => r.trigger), ['ledung']);
});

// --- The manager: when, and to whom ----------------------------------------------------------------

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-instr-')));
const home = path.join(base, 'home');
process.env.USERPROFILE = home;
process.env.HOME = home;
process.env.LEDUNG_DATA_DIR = path.join(home, 'ledung-data');
const shop = path.join(home, 'shop');
fs.mkdirSync(process.env.LEDUNG_DATA_DIR, { recursive: true });
fs.mkdirSync(shop, { recursive: true });

/** The text every session would get now: what "Ledung's update" changes. */
let current = OLD;
const stops: { id: string; reason: string }[] = [];
const delivered: string[] = [];
const original = { start: Session.prototype.start, stop: Session.prototype.stop, deliver: Session.prototype.deliver, currentInstructions: Session.prototype.currentInstructions, idleState: Session.prototype.idleState };
type Internals = { store: Store; id: string };
/** The stand-ins for Claude Code, put in by the first manager test (the session tests above use the real ones). */
function standIns(): void {
  // A resumed process launches with today's text, as claudeOptions records it.
  Session.prototype.start = async function (this: Session) {
    const self = this as unknown as Internals;
    self.store.setInstructionsState(this.id, { launched: current });
    self.store.updateSession(this.id, { status: 'idle' });
  };
  Session.prototype.deliver = function (this: Session) { delivered.push(this.id); };
  Session.prototype.currentInstructions = async function () { return current; };
  Session.prototype.idleState = function (this: Session) { return fakeIdle((this as unknown as Internals).store, this.id); };
}

const made: SessionManager[] = [];
after(() => {
  Object.assign(Session.prototype, original);
  for (const m of made) m.detachAll();
  removeTemp(base);
});

const busy = new Map<string, { turnOpen?: boolean; pendingPermissions?: number; backgroundTasks?: number }>();
function fakeIdle(store: Store, id: string) {
  const info = store.getSession(id)!;
  const b = busy.get(id) ?? {};
  return { info, turnOpen: !!b.turnOpen, pendingPermissions: b.pendingPermissions ?? 0, openQuestions: 0, waitingDeliveries: 0, backgroundTasks: b.backgroundTasks ?? 0, facts: { backgroundTasks: 0, crons: 0, repeating: 0 }, lastActivity: 0, shellRunning: false };
}

function ledung() {
  standIns();
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({
    userName: 'Simon', browseRoots: [home], chats: { folder: home }, projects: [{ name: 'shop', runner: 'local', path: shop }],
  }), store, () => {}));
  made.push(manager);
  const live = (manager as unknown as { live: Map<string, unknown> }).live;
  return { manager, store, live };
}

/** A live session, as if its process was launched (and its conversation began) with `launched`. */
function running(m: ReturnType<typeof ledung>, id: string, extra: Partial<SessionInfo> & { project?: string } = {}, launched: string | null = OLD, now: () => Promise<string | null> = async () => current): void {
  const { project = 'shop', ...rest } = extra;
  m.store.createSession({ id, project, runner: 'local', title: id, parentId: null, permissionMode: 'default', workDir: project === CHATS ? home : null, profile: 'full', role: rest.role });
  m.store.updateSession(id, { status: 'idle', claudeSessionId: `claude-${id}`, ...rest });
  if (launched !== null) m.store.setInstructionsState(id, { held: launched, launched });
  m.live.set(id, {
    id,
    get info() { return m.store.getSession(id)!; },
    idleState: () => fakeIdle(m.store, id),
    currentInstructions: now,
    deliver: () => delivered.push(id),
    stop: (reason: string) => {
      stops.push({ id, reason });
      m.store.updateSession(id, { status: 'ended', endedAt: Date.now(), endReason: reason });
      return Promise.resolve();
    },
    detach: () => {},
  });
}

/** Two checks, as a change counts only once it is seen twice in a row. */
async function checks(m: ReturnType<typeof ledung>): Promise<void> {
  await m.manager.refreshInstructions();
  await m.manager.refreshInstructions();
}

const compactQueued = (store: Store, id: string) => store.undeliveredInbox(id).some((i) => i.source === `compact:${REFRESH_REQUESTER}`);
const events = (store: Store, id: string) => store.allMessages(id).filter((x) => x.kind === 'event').map((x) => (x.data as { text: string }).text);

test('an update that changes nothing compacts nothing', async () => {
  current = OLD;
  const m = ledung();
  running(m, 'mgr', { role: 'manager' });
  await checks(m);
  assert.ok(!compactQueued(m.store, 'mgr'));
  assert.deepEqual(stops, []);
});

test('a session from before #546 is taken as it is: no compact, and only a later change refreshes it', async () => {
  current = NEW;
  const m = ledung();
  running(m, 'old', { role: 'manager' }, null);
  await checks(m);
  assert.equal(m.store.instructionsState('old').held, NEW);
  assert.ok(!compactQueued(m.store, 'old'));
});

test('an idle manager launched with the old text: restarted keeping its conversation, then compacted once, with the change in its chat', async () => {
  current = OLD;
  const m = ledung();
  running(m, 'mgr', { role: 'manager' });
  current = NEW;
  stops.length = 0;
  await m.manager.refreshInstructions();
  assert.equal(stops.length, 0, 'the first sight of a change is only noted');
  await m.manager.refreshInstructions();
  assert.equal(stops.length, 1);
  assert.match(stops[0]!.reason, /restarted this session to load its updated instructions; its conversation is kept/);
  assert.equal(m.store.getSession('mgr')!.status, 'idle', 'resumed');
  assert.equal(m.store.instructionsState('mgr').launched, NEW);
  assert.ok(compactQueued(m.store, 'mgr'));
  assert.ok(delivered.includes('mgr'));
  assert.match(m.store.instructionsRefreshing('mgr')!.event, /^Instructions refreshed for Ledung [\d.]+\.$/, 'the version only, no lines');
  // Never twice for the same change, even before the compact went in.
  m.store.markInboxDelivered(m.store.undeliveredInbox('mgr').map((i) => i.id));
  await checks(m);
  assert.equal(stops.length, 1);
  assert.ok(!compactQueued(m.store, 'mgr'), 'no compact loop');
});

test('a manager whose process already has the new text: compacted without a restart; a chat the same', async () => {
  current = OLD;
  const m = ledung();
  running(m, 'mgr', { role: 'manager' });
  running(m, 'chat', { project: CHATS });
  m.store.setInstructionsState('mgr', { launched: NEW });
  m.store.setInstructionsState('chat', { launched: NEW });
  current = NEW;
  stops.length = 0;
  await checks(m);
  assert.deepEqual(stops, []);
  assert.ok(compactQueued(m.store, 'mgr'));
  assert.ok(compactQueued(m.store, 'chat'));
});

test('a busy manager is left alone until it is quiet; an open question, a prompt or a waiting message hold it too', async () => {
  current = OLD;
  const m = ledung();
  for (const id of ['turn', 'question', 'prompt', 'waiting']) {
    running(m, id, { role: 'manager' });
    m.store.setInstructionsState(id, { launched: NEW });
  }
  busy.set('turn', { turnOpen: true });
  m.store.createQuestion({ sessionId: 'question', question: 'Merge?', options: null, addressedTo: 'user' });
  busy.set('prompt', { pendingPermissions: 1 });
  m.store.addInbox('waiting', 'ledung', 'A message on its way.');
  current = NEW;
  await checks(m);
  for (const id of ['turn', 'question', 'prompt', 'waiting']) assert.ok(!compactQueued(m.store, id), id);
  assert.equal(m.store.undeliveredInbox('waiting').length, 1, 'its message is kept as it was');
  assert.equal(m.store.openQuestionCount('question'), 1, 'its question is kept');
  busy.delete('turn');
  busy.delete('prompt');
  await m.manager.refreshInstructions();
  assert.ok(compactQueued(m.store, 'turn'), 'once quiet');
  assert.ok(compactQueued(m.store, 'prompt'));
  assert.ok(!compactQueued(m.store, 'question'));
});

test("a run's session gets the changed lines as a note with its next message, never a compact; once", async () => {
  current = OLD;
  const m = ledung();
  running(m, 'builder', { runBlock: { run: 'run-1', block: 'build', runTitle: 'x', blockTitle: 'Build', flow: 'main' } } as never);
  busy.set('builder', { turnOpen: true });
  current = NEW;
  stops.length = 0;
  await checks(m);
  assert.equal(m.store.undeliveredInbox('builder').length, 0, 'not added mid-turn, where its end would deliver it alone');
  busy.delete('builder');
  delivered.length = 0;
  await m.manager.refreshInstructions();
  const inbox = m.store.undeliveredInbox('builder');
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0]!.source, 'quiet:ledung', 'waits for its next message, wakes nothing');
  assert.match(inbox[0]!.text, /New or changed:\n- Rule one, reworded\.\n- Rule three\./);
  assert.ok(!delivered.includes('builder'));
  assert.ok(!compactQueued(m.store, 'builder'));
  assert.deepEqual(stops, []);
  assert.match(events(m.store, 'builder').at(-1)!, /^Updated instructions for Ledung [\d.]+ sent to this session, with its next message\.$/, 'short in the chat');
  await checks(m);
  assert.equal(m.store.undeliveredInbox('builder').length, 1, 'once per change');
  // Another change before the note went in: one note, counted from what the session last got (OLD), not two.
  current = `${NEW}\nRule four.`;
  await checks(m);
  const notes = m.store.undeliveredInbox('builder');
  assert.equal(notes.length, 1);
  assert.match(notes[0]!.text, /New or changed:\n- Rule one, reworded\.\n- Rule three\.\n- Rule four\.\n\nNo longer there:\n- Rule one\./);
});

test("a run's session that compacts after its note, back to its process's older text, is sent the note again; no loop", async () => {
  // Code review of PR #547, finding 1: its process (reattached after Ledung's restart) still has OLD.
  current = OLD;
  const m = ledung();
  running(m, 'builder', { runBlock: { run: 'run-1', block: 'build', runTitle: 'x', blockTitle: 'Build', flow: 'main' } } as never);
  current = NEW;
  stops.length = 0;
  await checks(m);
  const first = m.store.undeliveredInbox('builder');
  assert.equal(first.length, 1);
  m.store.markInboxDelivered(first.map((i) => i.id));
  // Its next compact (its own, the person's /compact or a run step's fresh context): Claude Code brings OLD back.
  const reload = (Session.prototype as unknown as { instructionsReloaded(this: unknown, compacted: boolean): void }).instructionsReloaded;
  reload.call({ store: m.store, id: 'builder', record: () => {} }, true);
  assert.equal(m.store.instructionsState('builder').held, OLD);
  await checks(m);
  const again = m.store.undeliveredInbox('builder');
  assert.equal(again.length, 1, 'told again');
  assert.match(again[0]!.text, /New or changed:\n- Rule one, reworded\.\n- Rule three\.\n\nNo longer there:\n- Rule one\./);
  assert.ok(!compactQueued(m.store, 'builder'));
  assert.deepEqual(stops, []);
  await checks(m);
  assert.equal(m.store.undeliveredInbox('builder').length, 1, 'and only once until the next compact');
});

test('two turns with nothing changed send a Codex or a Claude session no note; a real change, one (issue #625)', async () => {
  // Real sessions' texts, read as Ledung reads them: launched as their start records it, now as the refresh check does.
  const m = ledung();
  const runBlock = { run: 'run-1', block: 'build', runTitle: 'x', blockTitle: 'Build', flow: 'main' };
  for (const provider of ['codex', 'claude'] as const) {
    const { session } = sessionSetup({ provider, role: 'session' });
    const now = () => original.currentInstructions.call(session);
    running(m, provider, { provider, runBlock } as never, await launchText(session), now);
    // And one launched with older text: the same probe finds that change.
    running(m, `${provider}-changed`, { provider, runBlock } as never, `${await launchText(session)}\nA rule since removed.`, now);
  }
  stops.length = 0;
  // Each turn's end runs the check, as does the minute's timer between them.
  for (let turn = 1; turn <= 2; turn++) await checks(m);
  for (const provider of ['codex', 'claude']) {
    assert.deepEqual(m.store.undeliveredInbox(provider), [], `${provider}: nothing changed, nothing sent`);
    assert.ok(!events(m.store, provider).some((e) => e.startsWith('Updated instructions')), `${provider}: nothing in the chat`);
    const notes = m.store.undeliveredInbox(`${provider}-changed`);
    assert.equal(notes.length, 1, `${provider}: a change is sent once`);
    assert.match(notes[0]!.text, /No longer there:\n- A rule since removed\.$/);
    assert.equal(events(m.store, `${provider}-changed`).filter((e) => e.startsWith('Updated instructions')).length, 1, `${provider}: once in the chat`);
  }
  assert.deepEqual(stops, []);
});
