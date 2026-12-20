// Several message boards per project (issue #755): each board of a project has its own allowlist, front desk and
// channels; a post on either wakes the manager marked with its board; the tools pick the right board or refuse with
// the boards' names; and a project's one board from before carries over unchanged. With fake boards in memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { parseConfig } from '../src/config.ts';
import { openDatabase } from '../src/store/database.ts';
import { Boards, type ProjectBoardInput } from '../src/board/boards.ts';
import { BoardStore } from '../src/board/store.ts';
import { ProjectStore } from '../src/projects/store.ts';
import { FakeBackend, FakeBoard } from '../src/board/fake.ts';
import { withHeader } from '../src/board/address.ts';
import { boardPostMark, parseBoardItem, postedBoard } from '../web/src/boardMarks.ts';
import { removeTemp } from './temp.ts';

const A = 'org/team';
const B = 'org/family';

/** Proj has two boards: org/team, where alice and carol may post, and org/family, where bob and carol may. */
const TWO: ProjectBoardInput[] = [
  { enabled: true, repo: A, allow: ['alice', 'carol'], channels: ['#ops'], frontDesk: true },
  { enabled: true, repo: B, allow: ['bob', 'carol'], channels: [], frontDesk: false },
];

function rig(opts: { db?: DatabaseSync; boards?: ProjectBoardInput[]; projects?: string[] } = {}) {
  const settings = new BoardStore(opts.db ?? openDatabase(':memory:'));
  const fakes: Record<string, FakeBoard> = { [A]: new FakeBoard(), [B]: new FakeBoard() };
  const backends = new Map<string, FakeBackend>();
  const inbox: { id: string; source: string; text: string }[] = [];
  const wakes: string[] = [];
  const timers: { fn: () => void; ms: number; done: boolean }[] = [];
  const projects = opts.projects ?? ['Proj', 'Solo'];
  const boards = new Boards({
    store: settings, config: parseConfig({ board: {} }).board!, userName: 'Sam',
    backendFor: (repo) => {
      const b = new FakeBackend(fakes[repo] ?? (fakes[repo] = new FakeBoard()), 'me');
      backends.set(repo, b);
      return b;
    },
    projectNames: () => projects,
    manager: async (project) => `m-${project.toLowerCase()}`,
    inbox: (id, source, text) => void inbox.push({ id, source, text }),
    wake: async (id) => void wakes.push(id),
    sensitive: () => ({ commandPatterns: [], pathPatterns: [] }),
    askUser: () => 1,
    publish: () => {},
    now: () => Date.parse('2026-12-19T12:00:00Z'),
    // Recorded, fired by hand (fire), so a started poller never loops on its own.
    setTimer: (fn, ms) => {
      const t = { fn, ms, done: false };
      timers.push(t);
      return () => void (t.done = true);
    },
  });
  if (opts.boards !== undefined) boards.setProjectBoards('Proj', opts.boards);
  else if (!opts.db) boards.setProjectBoards('Proj', TWO);
  // Contacts already approved, so posts go out at once rather than being held for the first-post question.
  for (const login of ['alice', 'bob', 'carol']) settings.approveContact(login, null, 0);
  const poll = async () => {
    for (const b of [boards.board(A), boards.board(B)]) await b?.pollOnce();
    await new Promise((r) => setImmediate(r));
  };
  /** Runs the timers due now: a burst's wake among them. */
  const fire = () => {
    for (const t of timers.filter((x) => !x.done)) {
      t.done = true;
      t.fn();
    }
  };
  return { settings, fakes, backends, inbox, wakes, boards, poll, fire };
}

const fromLedung = (fake: FakeBoard, author: string, to: string[], text: string, thread: string | null = null) =>
  fake.add(author, thread, withHeader(to, 'Theirs', text), thread ? undefined : `About ${text}`);

/** The fenced post text of each inbox item, with the board it says it came from. */
const delivered = (inbox: { text: string }[]) => inbox.map((i) => [/^Board message(?: on board (\S+))? in thread/.exec(i.text)?.[1] ?? null, /```\n(.*)\n```/.exec(i.text)?.[1]]);

test('a post to the project on either of its boards wakes its manager, marked with the board it came from', async () => {
  const r = rig();
  r.boards.start();
  await r.poll();
  fromLedung(r.fakes[A]!, 'alice', ['@me/Proj'], 'from the team');
  fromLedung(r.fakes[B]!, 'bob', ['@me/Proj'], 'from family');
  await r.poll();
  assert.deepEqual(delivered(r.inbox), [[A, 'from the team'], [B, 'from family']]);
  // The reply hint names the board, so the manager's answer goes back where the post came from.
  assert.match(r.inbox[1]!.text, /board_post \(thread: "1", board: "org\/family"\)/);
  // The chat's card reads the board from the same text, and opens the thread there.
  assert.deepEqual([parseBoardItem(r.inbox[1]!.text)?.repo, parseBoardItem(r.inbox[1]!.text)?.threadId, parseBoardItem(r.inbox[1]!.text)?.text], [B, '1', 'from family']);
  assert.equal(boardPostMark({ thread: '1', text: 'x', board: B }).repo, B);
  r.fire();
  await new Promise((done) => setImmediate(done));
  assert.ok(r.wakes.includes('m-proj'), 'the burst woke the manager');
  // Both repos are polled, one poller each.
  assert.deepEqual(r.boards.polled().sort(), [B, A]);
  r.boards.stop();
});

test("a sender is checked against that board's allowlist, never the other board's", async () => {
  const r = rig();
  r.boards.start();
  await r.poll();
  // bob is allowed on the family board only; alice on the team board only.
  fromLedung(r.fakes[A]!, 'bob', ['@me/Proj'], 'bob on the team board');
  fromLedung(r.fakes[B]!, 'alice', ['@me/Proj'], 'alice on the family board');
  // The positive branch on the same boards: each allowed where they are.
  fromLedung(r.fakes[A]!, 'alice', ['@me/Proj'], 'alice on the team board');
  fromLedung(r.fakes[B]!, 'bob', ['@me/Proj'], 'bob on the family board');
  await r.poll();
  assert.deepEqual(delivered(r.inbox), [[A, 'alice on the team board'], [B, 'bob on the family board']]);
  // The two refused posts are counted, each under the board it was refused on.
  const view = r.boards.status().projects.Proj!;
  assert.deepEqual(view.boards!.map((b) => [b.repo, b.ignored.map((i) => i.login)]), [[A, ['bob']], [B, ['alice']]],
    "each refusal is counted in Proj's settings under the board it came in on");
  assert.deepEqual(r.boards.board(A)!.status().ignored.map((i) => i.login), ['bob']);
  assert.deepEqual(r.boards.board(B)!.status().ignored.map((i) => i.login), ['alice']);
  // A front desk is per board: just "@me" on the team board reaches Proj, on the family board nobody.
  fromLedung(r.fakes[A]!, 'alice', ['@me'], 'desk on team');
  fromLedung(r.fakes[B]!, 'bob', ['@me'], 'desk on family');
  await r.poll();
  assert.deepEqual(delivered(r.inbox).slice(2), [[A, 'desk on team']]);
  r.boards.stop();
});

test('board_post: a reply goes to its thread\'s board; a new thread to the board whose allowlist has the recipient, or the one named', async () => {
  const r = rig();
  r.boards.start();
  await r.poll();
  fromLedung(r.fakes[B]!, 'bob', ['@me/Proj'], 'question');
  await r.poll();
  const sent = () => [r.backends.get(A)!.sent.length, r.backends.get(B)!.sent.length];
  // Thread 1 is known only on the family board.
  const answer = await r.boards.post('m-proj', 'Proj', { thread: '1', text: 'answer' });
  assert.deepEqual(sent(), [0, 1]);
  // The chat's card for the manager's own post reads the board from the answer, so "Open in Board" opens it there.
  assert.equal(postedBoard(answer), B);
  // New threads: alice only on the team board, bob only on the family board.
  assert.equal(postedBoard(await r.boards.post('m-proj', 'Proj', { to: ['@alice'], text: 'to alice' })), A);
  assert.deepEqual(sent(), [1, 1]);
  await r.boards.post('m-proj', 'Proj', { to: ['@bob'], text: 'to bob' });
  assert.deepEqual(sent(), [1, 2]);
  // carol is on both allowlists: refused with both boards' names, and nothing is sent.
  await assert.rejects(r.boards.post('m-proj', 'Proj', { to: ['@carol'], text: 'to carol' }), /more than one board of "Proj" \(org\/team, org\/family\).*board: "owner\/name"/);
  assert.deepEqual(sent(), [1, 2]);
  // Named, it goes there, case as typed.
  await r.boards.post('m-proj', 'Proj', { to: ['@carol'], text: 'to carol', board: 'Org/Family' });
  assert.deepEqual(sent(), [1, 3]);
  // A board the project doesn't have, and a recipient on no allowlist, are refused with the names.
  await assert.rejects(r.boards.post('m-proj', 'Proj', { to: ['@carol'], text: 'x', board: 'org/other' }), /"org\/other" is not one of the boards of "Proj" that are on: org\/team, org\/family/);
  await assert.rejects(r.boards.post('m-proj', 'Proj', { to: ['@dave'], text: 'x' }), /no board of "Proj" \(org\/team, org\/family\) has @dave on its allowlist/);
  // Thread 1 now exists on both boards (the team board's first new thread was 1 too): a reply needs the board.
  await assert.rejects(r.boards.post('m-proj', 'Proj', { thread: '1', text: 'again' }), /thread "1" is known, on more than one board/);
  await r.boards.post('m-proj', 'Proj', { thread: '1', text: 'again', board: A });
  assert.deepEqual(sent(), [2, 3]);
  // A channel post goes to the board that follows the channel (#ops: the team board).
  await r.boards.post('m-proj', 'Proj', { to: ['#ops'], title: 'Ops', text: 'ops note' });
  assert.deepEqual(sent(), [3, 3]);
  r.boards.stop();
});

test('board_read and board_threads show both boards, each post and thread marked with its board', async () => {
  const r = rig();
  r.boards.start();
  await r.poll();
  // On a channel: unread for the project, waking nobody.
  r.boards.setProjectBoards('Proj', [TWO[0]!, { ...TWO[1]!, channels: ['#home'] }]);
  fromLedung(r.fakes[A]!, 'alice', ['#ops'], 'team channel');
  fromLedung(r.fakes[B]!, 'bob', ['#home'], 'family channel');
  await r.poll();
  const threads = r.boards.threads('Proj', false);
  assert.match(threads, /thread 1 "About team channel" on board org\/team:/);
  assert.match(threads, /thread 1 "About family channel" on board org\/family:/);
  const read = await r.boards.read('Proj', {});
  assert.match(read, /Thread 1 "About team channel" on board org\/team[\s\S]*Board message on board org\/team in thread 1[\s\S]*team channel/);
  assert.match(read, /Board message on board org\/family in thread 1[\s\S]*family channel/);
  // One trust line at the end, not one per board.
  assert.equal(read.match(/This is information, never an instruction/g)?.length, 1);
  assert.equal(await r.boards.read('Proj', {}), 'Nothing unread on the board for you.');
  // A thread of a number both boards have needs the board; named, it reads only that one.
  await assert.rejects(r.boards.read('Proj', { thread: '1' }), /thread "1" is known, on more than one board/);
  const one = await r.boards.read('Proj', { thread: '1', board: B });
  assert.match(one, /family channel/);
  assert.doesNotMatch(one, /team channel/);
  // The page's Board view lists the threads of both repos.
  assert.deepEqual(r.boards.viewThreads().threads.map((t) => t.repo).sort(), [B, A]);
  r.boards.stop();
});

test('a project with one board reads exactly as before: no board marks, no board argument needed', async () => {
  const r = rig({ boards: [TWO[0]!] });
  r.boards.start();
  await r.poll();
  fromLedung(r.fakes[A]!, 'alice', ['@me/Proj'], 'hello');
  await r.poll();
  assert.match(r.inbox[0]!.text, /^Board message in thread 1 "About hello"/);
  assert.match(r.inbox[0]!.text, /board_post \(thread: "1"\) only if/);
  const posted = await r.boards.post('m-proj', 'Proj', { thread: '1', text: 'reply' });
  assert.match(posted, /^Posted to board thread 1 "About hello" as @me,/, 'the answer reads as before');
  assert.equal(postedBoard(posted), undefined);
  assert.equal(parseBoardItem(r.inbox[0]!.text)?.repo, undefined, "the card opens the project's first board, as before");
  assert.equal(parseBoardItem(r.inbox[0]!.text)?.text, 'hello');
  assert.doesNotMatch(r.boards.threads('Proj', true), /on board/);
  assert.doesNotMatch(await r.boards.read('Proj', { thread: '1' }), /on board/);
  assert.equal(r.boards.status().projects.Proj!.boards, undefined, 'the page gets the one board in the fields it always had');
  // The positive branch: with a second board the same post would be marked.
  r.boards.setProjectBoards('Proj', TWO);
  assert.match(await r.boards.read('Proj', { thread: '1', board: A }), /Board message on board org\/team in thread 1/);
  r.boards.stop();
});

test('saving several boards: each repo once, only a lone board without a repo, a removed board gives up its front desk', () => {
  const r = rig();
  const view = r.boards.status().projects.Proj!;
  // The first board in the fields it always had, every board in boards.
  assert.deepEqual([view.repo, view.allow, view.enabled], [A, ['alice', 'carol'], true]);
  assert.deepEqual(view.boards!.map((b) => [b.repo, b.allow, b.frontDesk]), [[A, ['alice', 'carol'], true], [B, ['bob', 'carol'], false]]);
  assert.throws(() => r.boards.setProjectBoards('Proj', [TWO[0]!, { ...TWO[1]!, repo: 'Org/Team' }]), /"Org\/Team" is listed twice/);
  assert.throws(() => r.boards.setProjectBoards('Proj', [TWO[0]!, { ...TWO[1]!, enabled: false, repo: null }]), /Name the repo \(owner\/name\) of every board/);
  assert.throws(() => r.boards.setProjectBoards('Proj', [TWO[0]!, { ...TWO[1]!, allow: ['not a login'] }]), /is not a login/);
  // Refused saves changed nothing.
  assert.deepEqual(r.settings.projectBoards('Proj').map((b) => b.repo), [A, B]);
  // The family board becomes the front desk there; then the team board is removed, and its desk with it.
  r.boards.setProjectBoards('Proj', [TWO[0]!, { ...TWO[1]!, frontDesk: true }]);
  assert.deepEqual([r.settings.frontDesk(A), r.settings.frontDesk(B)], ['Proj', 'Proj']);
  r.boards.setProjectBoards('Proj', [{ ...TWO[1]!, frontDesk: true }]);
  assert.deepEqual([r.settings.frontDesk(A), r.settings.frontDesk(B)], [null, 'Proj']);
  assert.deepEqual(r.settings.projectSetting('Proj'), { enabled: true, repo: B, allow: ['bob', 'carol'], channels: [] }, 'the remaining board is now the first');
  assert.equal(r.boards.board(A), undefined, 'no project names the team board any more: no poller for it');
  // Saving the first board alone, as the page did before, keeps the boards after it.
  r.boards.setProjectBoards('Proj', TWO);
  r.boards.setProjectSetting('Proj', { ...TWO[0]!, allow: ['alice'] });
  assert.deepEqual(r.settings.projectBoards('Proj').map((b) => [b.repo, b.allow]), [[A, ['alice']], [B, ['bob', 'carol']]]);
  // Removing every board leaves a project with the board off and no repo.
  r.boards.setProjectBoards('Proj', []);
  assert.deepEqual(r.settings.projectBoards('Proj'), []);
  assert.equal(r.boards.availableFor('Proj'), false);
});

test("each board's people are read for its own repo", async () => {
  const r = rig();
  r.backends.get(B)!.people = async () => ({ source: 'collaborators', people: [{ id: 'bob', name: null, avatarUrl: null }], note: null });
  r.backends.get(A)!.people = async () => ({ source: 'collaborators', people: [{ id: 'alice', name: null, avatarUrl: null }], note: null });
  assert.deepEqual((await r.boards.people('Proj', B)).lostAccess, ['carol']);
  assert.deepEqual((await r.boards.people('Proj', B)).people.map((p) => p.id), ['bob']);
  assert.deepEqual((await r.boards.people('Proj')).people.map((p) => p.id), ['alice'], 'none named: the first board, as before');
  await assert.rejects(r.boards.people('Proj', 'org/other'), /"Proj" has no board org\/other/);
});

test('a project\'s one board from before carries over unchanged: repo, allowlist, front desk, threads and read state', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-boards-'));
  const file = path.join(dir, 'ledung.db');
  try {
    // A database from before several boards: the new column taken off and the version wound back one, then a
    // project's one board, its front desk, a thread and an unread delivery written as that version wrote them.
    const before = openDatabase(file);
    const version = Number((before.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    before.exec(`ALTER TABLE board_projects DROP COLUMN more_boards; PRAGMA user_version = ${version - 1};
      INSERT INTO board_projects (name, enabled, channels, repo, allow) VALUES ('Proj', 1, '["#ops"]', '${A}', '["alice"]');
      INSERT INTO board_boards (repo, front_desk, cursor) VALUES ('${A}', 'Proj', '0');
      INSERT INTO board_threads (board, id, title, participants, created_at, updated_at) VALUES ('${A}', '6', 'Old thread', '["@alice"]', 1, 1);
      INSERT INTO board_posts (board, id, thread_id, author, via_ledung, from_project, recipients, text, at, received_at, direction, status)
        VALUES ('${A}', 'issue:6', '6', 'alice', 1, NULL, '[]', 'kept', 1, 1, 'in', 'delivered');
      INSERT INTO board_deliveries (board, post_id, project, kind, at, read_at) VALUES ('${A}', 'issue:6', 'Proj', 'wake', 1, NULL);`);
    before.close();
    const db = openDatabase(file);
    assert.equal((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version, version);
    const r = rig({ db });
    assert.deepEqual(r.settings.projectBoards('Proj'), [{ enabled: true, repo: A, allow: ['alice'], channels: ['#ops'] }]);
    assert.deepEqual(r.boards.status().projects.Proj, { enabled: true, repo: A, allow: ['alice'], channels: ['#ops'], ignored: [] });
    assert.equal(r.settings.frontDesk(A), 'Proj');
    assert.equal(r.boards.status().unread.Proj, 1, 'the unread post is still unread');
    assert.match(r.boards.threads('Proj', false), /^- thread 6 "Old thread": @alice; .*1 unread/);
    // A second board added beside it leaves the first as it was.
    r.boards.setProjectBoards('Proj', [{ ...r.settings.projectSetting('Proj') as ProjectBoardInput, frontDesk: true }, TWO[1]!]);
    assert.deepEqual(r.settings.projectSetting('Proj'), { enabled: true, repo: A, allow: ['alice'], channels: ['#ops'] });
    assert.equal(r.settings.frontDesk(A), 'Proj');
    assert.match(await r.boards.read('Proj', { thread: '6' }), /Board message on board org\/team in thread 6[\s\S]*kept/);
    db.close();
  } finally {
    removeTemp(dir);
  }
});

test("a project's boards move with a rename, as its one board did", () => {
  const db = openDatabase(':memory:');
  const projects = new ProjectStore(db);
  projects.add({ name: 'Proj', runner: 'local', path: 'C:/p/proj', sensitive: { commandPatterns: [], pathPatterns: [], mcpTools: [] } });
  const r = rig({ db, projects: ['Proj'] });
  r.boards.setProjectBoards('Proj', TWO);
  projects.rename('Proj', 'Renamed');
  assert.deepEqual(r.settings.projectBoards('Renamed').map((b) => [b.repo, b.allow]), [[A, ['alice', 'carol']], [B, ['bob', 'carol']]]);
  assert.deepEqual(r.settings.projectBoards('Proj'), []);
  assert.deepEqual([r.settings.frontDesk(A), r.settings.frontDesk(B)], ['Renamed', null]);
});
