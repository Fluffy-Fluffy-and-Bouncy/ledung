// A question's snapshot of the asking conversation (issue #781): the copy up to the ask_user result on disk (here and in a
// container's shell), made once Claude Code has written the result, forked by the side chat before the live conversation,
// the fallbacks when a start fails, and the clean-up that removes only Ledung's own copies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { CONTAINER_COPY_SCRIPT, CONTAINER_REMOVE_SCRIPT, copyConversationHere, removeConversationCopyHere } from '../src/sessions/conversation-copy.ts';
import { FROM_SUMMARY_NOTE, SideChats, type ConversationCopies, type SideChatLaunch } from '../src/sessions/side-chat.ts';
import type { Runner } from '../src/runners/runner.ts';

// --- The copy on disk -----------------------------------------------------------------------------------------------

/** A Claude Code folder with one project folder holding conversation `id`, its entries one JSON line each. */
function claudeFolder(id: string, uuids: string[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-781-'));
  const dir = path.join(root, 'projects', 'C--work-proj');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(root, 'projects', 'other'));
  const lines = [JSON.stringify({ type: 'queue-operation', sessionId: id }), ...uuids.map((u, i) => JSON.stringify({ type: i % 2 ? 'assistant' : 'user', uuid: u, parentUuid: uuids[i - 1] ?? null, sessionId: id }))];
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), `${lines.join('\n')}\n`);
  return { root, dir, lines };
}

test('the copy holds the conversation up to and including the ask_user result, and nothing after it', async () => {
  const id = randomUUID();
  const [a, b, result, later] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const { root, dir, lines } = claudeFolder(id, [a, b, result, later]);
  const snap = randomUUID();
  assert.equal(await copyConversationHere(root, id, result, snap), true);
  const copy = fs.readFileSync(path.join(dir, `${snap}.jsonl`), 'utf8');
  assert.equal(copy, `${lines.slice(0, 4).join('\n')}\n`);
  assert.ok(!copy.includes(later), 'what came after the question is not in it');
  // The live conversation is untouched.
  assert.equal(fs.readFileSync(path.join(dir, `${id}.jsonl`), 'utf8'), `${lines.join('\n')}\n`);
  fs.rmSync(root, { recursive: true, force: true });
});

test("a result Claude Code hasn't written yet makes no copy; a conversation that isn't there is said as Claude Code says it", async () => {
  const id = randomUUID();
  const { root, dir } = claudeFolder(id, [randomUUID()]);
  const snap = randomUUID();
  assert.equal(await copyConversationHere(root, id, randomUUID(), snap), false);
  assert.deepEqual(fs.readdirSync(dir), [`${id}.jsonl`], 'no copy and no half-written file');
  await assert.rejects(copyConversationHere(root, randomUUID(), randomUUID(), snap), /No conversation found/);
  // Ids go into file names: only UUIDs.
  await assert.rejects(copyConversationHere(root, id, 'x', '../../evil'), /Not a conversation id/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("a copy that can't be written is a rejected promise, not a crash, and leaves nothing behind (code review finding 1)", async () => {
  const id = randomUUID();
  const [a, result] = [randomUUID(), randomUUID()];
  const { root, dir, lines } = claudeFolder(id, [a, result]);
  const snap = randomUUID();
  // A folder where the half-written file goes: the open fails as on a full disk or a locked file. With no error listener
  // this was an uncaught exception that ended Ledung (and failed this test run).
  fs.mkdirSync(path.join(dir, `${snap}.jsonl.tmp`));
  await assert.rejects(copyConversationHere(root, id, result, snap), /EISDIR|EPERM|EACCES/);
  assert.ok(!fs.existsSync(path.join(dir, `${snap}.jsonl`)), 'no copy');
  assert.equal(fs.readFileSync(path.join(dir, `${id}.jsonl`), 'utf8'), `${lines.join('\n')}\n`, 'the live conversation is untouched');
  // Large enough to fill the write buffer, so the wait for it to drain meets the failure too.
  const big = randomUUID();
  const many = Array.from({ length: 3000 }, () => randomUUID());
  const second = claudeFolder(big, many);
  fs.mkdirSync(path.join(second.dir, `${snap}.jsonl.tmp`));
  await assert.rejects(copyConversationHere(second.root, big, many.at(-1)!, snap), /EISDIR|EPERM|EACCES/);
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(second.root, { recursive: true, force: true });
});

test("removing a copy deletes only that copy's files, in any project folder", async () => {
  const id = randomUUID();
  const result = randomUUID();
  const { root, dir } = claudeFolder(id, [result]);
  const snap = randomUUID();
  await copyConversationHere(root, id, result, snap);
  fs.writeFileSync(path.join(root, 'projects', 'other', `${snap}.jsonl.tmp`), 'half');
  fs.writeFileSync(path.join(dir, 'notes.jsonl'), 'keep');
  await removeConversationCopyHere(root, snap);
  assert.deepEqual(fs.readdirSync(dir).sort(), [`${id}.jsonl`, 'notes.jsonl'].sort());
  assert.deepEqual(fs.readdirSync(path.join(root, 'projects', 'other')), []);
  await assert.rejects(removeConversationCopyHere(root, '*'), /Not a conversation id/);
  fs.rmSync(root, { recursive: true, force: true });
});

/** A POSIX shell to run the container's scripts in, where this computer has one (Git Bash's on Windows). */
function posixShell(): string | null {
  for (const sh of ['sh', 'C:/Program Files/Git/usr/bin/sh.exe', 'C:/Program Files/Git/bin/sh.exe']) {
    try {
      execFileSync(sh, ['-c', 'true'], { stdio: 'ignore', windowsHide: true });
      return sh;
    } catch {
      // Not this one.
    }
  }
  return null;
}

test("in a container the same is done by its shell: the copy, nothing when the result isn't written, and the removal", (t) => {
  const sh = posixShell();
  if (!sh) return t.skip('no POSIX shell here');
  const id = randomUUID();
  const [a, result, later] = [randomUUID(), randomUUID(), randomUUID()];
  const { root, dir, lines } = claudeFolder(id, [a, result, later]);
  const D = root.split('\\').join('/');
  const run = (script: string, ...args: string[]) => execFileSync(sh, ['-c', `D='${D}'; ${script}`, 'sh', ...args], { encoding: 'utf8', windowsHide: true });
  const snap = randomUUID();
  assert.equal(run(CONTAINER_COPY_SCRIPT, id, randomUUID(), snap).trim(), '', 'not written yet');
  assert.ok(!fs.existsSync(path.join(dir, `${snap}.jsonl`)));
  assert.equal(run(CONTAINER_COPY_SCRIPT, id, result, snap).trim(), 'copied');
  assert.equal(fs.readFileSync(path.join(dir, `${snap}.jsonl`), 'utf8'), `${lines.slice(0, 3).join('\n')}\n`);
  assert.throws(() => run(CONTAINER_COPY_SCRIPT, randomUUID(), result, randomUUID()), /No conversation found/);
  run(CONTAINER_REMOVE_SCRIPT, snap);
  assert.deepEqual(fs.readdirSync(dir), [`${id}.jsonl`]);
  fs.rmSync(root, { recursive: true, force: true });
});

// --- The side chat's use of it ----------------------------------------------------------------------------------------

function setup() {
  const store = new Store(openDatabase(':memory:'));
  store.createSession({ id: 'worker', project: 'p', runner: 'local', title: 'Build', parentId: null, permissionMode: 'default' });
  store.updateSession('worker', { claudeSessionId: 'conv-now' });
  const q = store.createQuestion({ sessionId: 'worker', question: 'Which file?', options: null, addressedTo: 'user' });
  store.addMessage('worker', 'sdk', { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'call-1', name: 'mcp__ledung__ask_user', input: {} }] }, session_id: 'conv-asked', uuid: 'a-1' });
  store.addMessage('worker', 'question', { questionId: q.id });
  return { store, q };
}

const storeResult = (store: Store) => store.addMessage('worker', 'sdk', { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'asked' }] }, session_id: 'conv-asked', uuid: 'result-1' });

/** Stand-in copies: `written` says whether Claude Code has written the result yet. */
function copies(written: () => boolean = () => true) {
  const made: { from: string; upTo: string; to: string }[] = [];
  const removed: string[] = [];
  const c: ConversationCopies = {
    copy: async (_asker, from, upTo, to) => {
      if (!written()) return false;
      made.push({ from, upTo, to });
      return true;
    },
    remove: async (_asker, id) => void removed.push(id),
  };
  return { c, made, removed };
}

/** A stand-in Claude Code: `fails(options)` gives the error a start ends with, or null for a reply. */
function standIn(calls: Options[], fails: (o: Options) => string | null) {
  return ((args: { options: Options }) => {
    calls.push(args.options);
    async function* run() {
      yield { type: 'system', subtype: 'init', session_id: args.options.forkSession ? `fork-${calls.length}` : args.options.resume };
      const why = fails(args.options);
      if (why) {
        yield { type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, errors: [why] };
        return;
      }
      yield { type: 'assistant', message: { id: `m${calls.length}`, content: [{ type: 'text', text: 'It is about notes.txt.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'ok' };
    }
    return Object.assign(run(), { close: () => {} });
  }) as never;
}

const runner = { kind: 'local', cwd: path.resolve('/work/proj'), launchSpec: () => { throw new Error('no host in a test'); } } as unknown as Runner;
const launch = (): SideChatLaunch => ({ runner, env: {}, facts: { sessionId: 'worker', project: 'p', role: 'session', team: null, branch: null }, contextTokens: 1200, model: 'haiku' });

function chats(store: Store, query: unknown, c?: ConversationCopies) {
  return new SideChats({
    store, publish: () => {}, userName: () => 'Simon', unavailable: () => null,
    launchFor: async () => launch(), contextOf: () => 1200, query: query as never, blank: (s) => s,
    ...(c ? { copies: c } : {}), snapshotWait: { totalMs: 500, everyMs: 5 },
  });
}

const settle = () => new Promise((r) => setTimeout(r, 30));
const NO_MESSAGE = 'No message found with message.uuid of: result-1';

test('the snapshot is made once the ask_user result is stored and written, at that result', async () => {
  const { store, q } = setup();
  let written = false;
  const { c, made } = copies(() => written);
  const side = chats(store, null, c);
  const making = side.snapshot(q);
  await settle();
  assert.equal(made.length, 0, 'not before the result is stored');
  storeResult(store);
  await settle();
  assert.equal(made.length, 0, 'nor before Claude Code has written it');
  assert.equal(store.questionSnapshot(q.id)?.status, 'pending', 'noted before it is made');
  written = true;
  await making;
  assert.equal(made.length, 1);
  assert.equal(made[0]!.from, 'conv-asked');
  assert.equal(made[0]!.upTo, 'result-1');
  const row = store.questionSnapshot(q.id)!;
  assert.equal(row.status, 'ready');
  assert.equal(row.snapshotId, made[0]!.to);
  assert.equal(row.forkAt, 'result-1');
  // Asked again (the question event comes more than once): no second copy.
  await side.snapshot(store.getQuestion(q.id)!);
  assert.equal(made.length, 1);
  // Not a session: nothing new in the session lists (Done 8).
  assert.deepEqual(store.listSessions().map((s) => s.id), ['worker']);
});

test('no snapshot for a question Ledung wrote, one passed on, or one whose result never comes', async () => {
  const { store, q } = setup();
  const { c, made, removed } = copies();
  // Ledung wrote it: no marker in the session's conversation.
  const ledungs = store.createQuestion({ sessionId: 'worker', question: 'Allow?', options: null, addressedTo: 'user' });
  await chats(store, null, c).snapshot(ledungs);
  // A manager passed it on: the one it is about has the snapshot.
  const passed = store.createQuestion({ sessionId: 'worker', question: 'About #1', options: null, addressedTo: 'user', aboutQuestion: q.id });
  await chats(store, null, c).snapshot(passed);
  assert.equal(made.length, 0);
  // The result never written within the wait: the note goes, and the planned copy with it.
  storeResult(store);
  await chats(store, null, copies(() => false).c).snapshot(q);
  assert.equal(store.questionSnapshot(q.id), undefined);
  assert.equal(removed.length, 0, 'these copies made nothing to remove');
});

test('the first message forks the snapshot at the ask_user result; the next resumes the fork', async () => {
  const { store, q } = setup();
  storeResult(store);
  const { c } = copies();
  const calls: Options[] = [];
  const side = chats(store, standIn(calls, () => null), c);
  await side.snapshot(q);
  const snap = store.questionSnapshot(q.id)!;
  side.send(q.id, 'What file?');
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.resume, snap.snapshotId);
  assert.equal(calls[0]!.forkSession, true);
  assert.equal(calls[0]!.resumeSessionAt, 'result-1');
  const info = side.info(q.id);
  assert.equal(info.forkedAt, 'asked');
  assert.deepEqual(info.messages.map((m) => m.kind), ['simon', 'claude'], 'no note: it is the exact moment (Done 3)');
  side.send(q.id, 'Why?');
  await settle();
  assert.equal(calls[1]!.resume, 'fork-1');
  assert.equal(calls[1]!.forkSession, undefined);
});

test("a snapshot that won't resume falls back to the live conversation at the moment", async () => {
  const { store, q } = setup();
  storeResult(store);
  const { c } = copies();
  const calls: Options[] = [];
  const side = chats(store, standIn(calls, (o) => (o.resume === 'conv-asked' ? null : 'No conversation found with session ID: snap')), c);
  await side.snapshot(q);
  side.send(q.id, 'What file?');
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.resume, 'conv-asked');
  assert.equal(calls[1]!.resumeSessionAt, 'result-1');
  const info = side.info(q.id);
  assert.deepEqual(info.messages.map((m) => m.kind), ['simon', 'claude']);
  assert.equal(store.sideChat(q.id)?.forkId, 'fork-2', "the fork that worked, not the failed start's");
});

test("a snapshot whose write fails is logged and dropped, and the side chat forks the live conversation (finding 1)", async (t) => {
  const { store, q } = setup();
  storeResult(store);
  const removed: string[] = [];
  const failing: ConversationCopies = {
    copy: async () => { throw new Error("EISDIR: illegal operation on a directory, open 'x.jsonl.tmp'"); },
    remove: async (_asker, id) => void removed.push(id),
  };
  const logged = t.mock.method(console, 'error', () => {});
  const calls: Options[] = [];
  const side = chats(store, standIn(calls, () => null), failing);
  await side.snapshot(q);
  assert.ok(logged.mock.calls.some((c) => /couldn't be made: EISDIR/.test(String(c.arguments[0]))), 'logged');
  assert.equal(store.questionSnapshot(q.id), undefined, 'no snapshot kept');
  assert.equal(removed.length, 1, 'a half-made copy is removed');
  side.send(q.id, 'What file?');
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.resume, 'conv-asked');
  assert.equal(calls[0]!.resumeSessionAt, 'result-1');
  assert.deepEqual(side.info(q.id).messages.map((m) => m.kind), ['simon', 'claude']);
});

test("with no snapshot and the moment not found, it forks the current state with a note, never Claude Code's error (Done 4)", async () => {
  const { store, q } = setup();
  storeResult(store);
  const calls: Options[] = [];
  // No copies: a question from before the snapshots, or one whose copy was deleted by hand.
  const side = chats(store, standIn(calls, (o) => (o.resumeSessionAt ? NO_MESSAGE : null)));
  side.send(q.id, 'What file?');
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.resume, 'conv-asked');
  assert.equal(calls[1]!.resume, 'conv-now');
  assert.equal(calls[1]!.forkSession, true);
  assert.equal(calls[1]!.resumeSessionAt, undefined);
  const info = side.info(q.id);
  assert.equal(info.forkedAt, 'now');
  assert.deepEqual(info.messages.map((m) => [m.kind, m.text]), [['simon', 'What file?'], ['info', FROM_SUMMARY_NOTE], ['claude', 'It is about notes.txt.']]);
  assert.ok(!info.messages.some((m) => /message\.uuid/.test(m.text)));
});

test('a failure other than the missing moment is not taken for it: no current-state fork', async () => {
  const { store, q } = setup();
  storeResult(store);
  const calls: Options[] = [];
  const side = chats(store, standIn(calls, () => 'Not logged in'));
  side.send(q.id, 'What file?');
  await settle();
  assert.equal(calls.length, 1);
  assert.deepEqual(side.info(q.id).messages.map((m) => m.kind), ['simon', 'error']);
});

test('Try again on a side chat that failed with "No message found" before this change now gets through (Done 5)', async () => {
  const { store, q } = setup();
  storeResult(store);
  // As an older Ledung left it: started at the moment, no fork, and Claude Code's error as the last message.
  store.createSideChat({ questionId: q.id, askerId: 'worker', conversation: 'conv-asked', forkAt: 'result-1' });
  store.addSideChatMessage(q.id, 'simon', 'What file?');
  store.addSideChatMessage(q.id, 'error', `The side chat couldn't reply: ${NO_MESSAGE}`);
  const calls: Options[] = [];
  const side = chats(store, standIn(calls, (o) => (o.resumeSessionAt ? NO_MESSAGE : null)));
  side.send(q.id, '', true);
  await settle();
  assert.equal(calls.at(-1)!.resume, 'conv-now');
  assert.deepEqual(side.info(q.id).messages.map((m) => m.kind), ['simon', 'error', 'info', 'claude']);
});

test("Claude Code's missing-moment error is said in plain words if it ever shows", async () => {
  const { store, q } = setup();
  storeResult(store);
  store.updateSession('worker', { claudeSessionId: null });
  const calls: Options[] = [];
  // No current conversation to fall back to.
  const side = chats(store, standIn(calls, () => NO_MESSAGE));
  side.send(q.id, 'What file?');
  await settle();
  const last = side.info(q.id).messages.at(-1)!;
  assert.equal(last.kind, 'error');
  assert.doesNotMatch(last.text, /message\.uuid/);
  assert.match(last.text, /moment the session asked can't be found/);
});

test('answering or withdrawing removes the snapshot, unless a question passed on about it is still open; a start sweeps', async () => {
  const { store, q } = setup();
  storeResult(store);
  const { c, removed } = copies();
  const side = chats(store, null, c);
  await side.snapshot(q);
  const snap = store.questionSnapshot(q.id)!.snapshotId;
  // A manager passed it on; the original is answered first.
  const passed = store.createQuestion({ sessionId: 'worker', question: 'About #1', options: null, addressedTo: 'user', aboutQuestion: q.id });
  store.answerQuestion(q.id, 'later', 'boss');
  side.end(q.id);
  await settle();
  assert.deepEqual(removed, [], 'the passed-on question still needs it');
  store.withdrawQuestion(passed.id, 'not needed');
  side.end(passed.id);
  await settle();
  assert.deepEqual(removed, [snap]);
  assert.equal(store.questionSnapshot(q.id), undefined);
});

test("at a start, a closed question's leftover snapshot goes, and one a stop left half made is made again", async () => {
  const { store, q } = setup();
  storeResult(store);
  const closed = store.createQuestion({ sessionId: 'worker', question: 'Old', options: null, addressedTo: 'user' });
  store.addQuestionSnapshot({ questionId: closed.id, askerId: 'worker', snapshotId: 'old-snap', forkAt: 'r' });
  store.setQuestionSnapshotReady(closed.id);
  store.answerQuestion(closed.id, 'done', 'user');
  store.addQuestionSnapshot({ questionId: q.id, askerId: 'worker', snapshotId: 'half', forkAt: 'result-1' });
  const { c, made, removed } = copies();
  await chats(store, null, c).sweepSnapshots(true);
  await settle();
  assert.deepEqual(removed.sort(), ['half', 'old-snap']);
  assert.equal(store.questionSnapshot(closed.id), undefined);
  assert.equal(store.questionSnapshot(q.id)?.status, 'ready', 'made again');
  assert.equal(made.length, 1);
});

test("a snapshot that can't be removed now keeps its note for the next try", async () => {
  const { store, q } = setup();
  storeResult(store);
  const { c } = copies();
  await chats(store, null, c).snapshot(q);
  store.answerQuestion(q.id, 'done', 'user');
  const failing: ConversationCopies = { ...c, remove: async () => { throw new Error('container stopped'); } };
  await chats(store, null, failing).sweepSnapshots();
  assert.ok(store.questionSnapshot(q.id), 'kept');
  await chats(store, null, c).sweepSnapshots();
  assert.equal(store.questionSnapshot(q.id), undefined);
});
