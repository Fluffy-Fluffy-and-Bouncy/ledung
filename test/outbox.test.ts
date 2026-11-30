// The Outbox, part 4 of issue #513 (docs/steps/project-signature.md "The Outbox"): the stand-in gh's journals read
// into the database (only whole lines, from where the last read stopped, untrusted lines checked), the folders of
// ended sessions removed, board posts and tracker writes in the same list, 30 days kept, and the page's filters.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { fromJournalLine, ghLabel, githubLink, Outbox, type OutboxSession } from '../src/sessions/outbox.ts';
import { ghStandInEntry } from '../src/platform/paths.ts';
import type { StandInSession } from '../src/gh/stand-in.ts';
import { filterOutbox, kindLabel, NOT_IN_RUN, outboxChoices, whenLabel } from '../web/src/outbox.ts';
import type { OutboxEntry } from '../src/shared/protocol.ts';
import { removeTemp } from './temp.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-outbox-test-')));
after(() => {
  try {
    removeTemp(base);
  } catch {
    // Left in the temp folder.
  }
});

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-29T12:00:00Z');
const line = (o: Record<string, unknown>) => JSON.stringify({ at: new Date(NOW - 60_000).toISOString(), exit: 0, ...o });

let made = 0;
function setup(sessions: Record<string, OutboxSession | null> = {}, now = () => NOW, rm?: (dir: string) => void) {
  const root = path.join(base, `root${++made}`);
  fs.mkdirSync(root, { recursive: true });
  const store = new Store(openDatabase(':memory:'));
  const outbox = new Outbox(store.database, { root, session: (id) => sessions[id] ?? null, now, rm });
  const journal = (id: string, ...lines: string[]) => {
    fs.mkdirSync(path.join(root, id), { recursive: true });
    fs.appendFileSync(path.join(root, id, 'journal.jsonl'), lines.map((l) => `${l}\n`).join(''));
  };
  return { root, store, outbox, journal };
}

const live = (over: Partial<OutboxSession> = {}): OutboxSession => ({ project: 'shop', run: 'run-42', title: 'Build', ended: false, ...over });

// --- One journal line -------------------------------------------------------------------------------------------

test('a journal line becomes an entry with its link and a label from it; failed and unknown lines are not posts', () => {
  assert.deepEqual(fromJournalLine(line({ kind: 'issue-comment', repo: 'o/r', url: 'https://github.com/o/r/issues/80#issuecomment-1', signed: true }), NOW), {
    at: NOW - 60_000, kind: 'issue-comment', repo: 'o/r', url: 'https://github.com/o/r/issues/80#issuecomment-1', label: 'o/r #80 · comment', signed: true,
  });
  assert.equal(fromJournalLine(line({ kind: 'pr', url: 'https://github.com/o/r/pull/88', prLine: true, signed: false }), NOW)?.label, 'o/r PR #88');
  // A PR is signed when Claude Code put the project's PR text in it.
  assert.equal(fromJournalLine(line({ kind: 'pr', url: 'https://github.com/o/r/pull/88', prLine: true }), NOW)?.signed, true);
  assert.equal(fromJournalLine(line({ kind: 'pr', url: 'https://github.com/o/r/pull/88', prLine: false, signed: true }), NOW)?.signed, false);
  assert.equal(fromJournalLine(line({ kind: 'api', api: { method: 'post', path: 'repos/o/r/labels' }, url: 'https://github.com/x' }), NOW)?.label, 'POST repos/o/r/labels');
  assert.equal(fromJournalLine(line({ kind: 'api', api: { method: 'post', path: 'repos/o/r/labels' }, url: 'https://github.com/x' }), NOW)?.url, null);
  // A non-zero exit, an unknown kind, a line that isn't JSON: no post.
  assert.equal(fromJournalLine(line({ kind: 'issue', exit: 1 }), NOW), null);
  assert.equal(fromJournalLine(line({ kind: 'issue', exit: undefined }), NOW), null);
  assert.equal(fromJournalLine(line({ kind: 'merge' }), NOW), null);
  assert.equal(fromJournalLine('{"kind":', NOW), null);
  assert.equal(fromJournalLine('[1]', NOW), null);
  // A call the stand-in handed on unrecorded is counted.
  assert.equal(fromJournalLine(JSON.stringify({ at: new Date(NOW).toISOString(), passedThrough: 'session file: gone' }), NOW)?.kind, 'passed');
});

test('a session writes its own journal: only github.com links, a checked repo, its time no later than now', () => {
  assert.equal(fromJournalLine(line({ kind: 'issue', url: 'javascript:alert(1)' }), NOW)?.url, null);
  assert.equal(fromJournalLine(line({ kind: 'issue', url: 'https://evil.example/o/r/issues/1' }), NOW)?.url, null);
  assert.equal(fromJournalLine(line({ kind: 'issue', url: 'https://user:pw@github.com/o/r/issues/1' }), NOW)?.url, null);
  assert.equal(fromJournalLine(line({ kind: 'issue', repo: '<img src=x>' }), NOW)?.repo, null);
  assert.equal(fromJournalLine(line({ kind: 'issue', repo: 'github.example.com/o/r' }), NOW)?.repo, 'github.example.com/o/r');
  assert.equal(fromJournalLine(line({ kind: 'issue', at: '2099-01-01T00:00:00Z' }), NOW)?.at, NOW);
  assert.equal(fromJournalLine(line({ kind: 'issue', at: new Date(NOW - 31 * DAY).toISOString() }), NOW), null, 'older than 30 days');
  assert.equal(githubLink('https://github.com/o/r/pull/1?x=1#a'), 'https://github.com/o/r/pull/1#a');
  assert.equal(ghLabel('issue', 'o/r', null, null), 'o/r');
  assert.equal(ghLabel('issue-edit', null, null, null), 'the current repo · edited');
});

// --- Reading the journals ---------------------------------------------------------------------------------------

test('journals are read from where the last read stopped, whole lines only', () => {
  const { outbox, journal, root } = setup({ s1: live() });
  journal('s1', line({ kind: 'issue', repo: 'o/r', url: 'https://github.com/o/r/issues/1', signed: true }));
  // Half a line, still being written.
  fs.appendFileSync(path.join(root, 's1', 'journal.jsonl'), '{"at":"2026-11-29T11:59:00Z","kind":"pr-comm');
  outbox.collect();
  assert.equal(outbox.view().entries.length, 1);
  fs.appendFileSync(path.join(root, 's1', 'journal.jsonl'), 'ent","url":"https://github.com/o/r/pull/2","exit":0,"signed":false}\n');
  outbox.collect();
  outbox.collect();
  const entries = outbox.view().entries;
  assert.deepEqual(entries.map((e) => [e.kind, e.label, e.project, e.run, e.sessionTitle]), [
    // The same minute: the one read later first.
    ['pr-comment', 'o/r PR #2 · comment', 'shop', 'run-42', 'Build'],
    ['issue', 'o/r #1', 'shop', 'run-42', 'Build'],
  ]);
  // The running session's folder stays: its stand-in is still in use.
  assert.ok(fs.existsSync(path.join(root, 's1', 'journal.jsonl')));
});

test('an ended session is read and its folder removed; a folder Ledung has no session for goes too', () => {
  const sessions: Record<string, OutboxSession | null> = { s1: live() };
  const { outbox, journal, root } = setup(sessions);
  journal('s1', line({ kind: 'issue-comment', url: 'https://github.com/o/r/issues/3#issuecomment-5', signed: false }));
  journal('stray', line({ kind: 'issue' }));
  fs.writeFileSync(path.join(root, 'gh-abc.mjs'), '');
  sessions.s1 = live({ ended: true });
  outbox.sessionEnded('s1');
  assert.equal(fs.existsSync(path.join(root, 's1')), false);
  assert.equal(outbox.view().entries.length, 1);
  outbox.collect();
  assert.equal(fs.existsSync(path.join(root, 'stray')), false, 'no session: nothing to list it under');
  assert.ok(fs.existsSync(path.join(root, 'gh-abc.mjs')), 'the stand-in itself stays');
  assert.equal(outbox.view().entries.length, 1);
  // Resumed, the session gets a new journal: read from its start.
  sessions.s1 = live();
  journal('s1', line({ kind: 'issue', url: 'https://github.com/o/r/issues/4' }));
  outbox.collect();
  assert.equal(outbox.view().entries.length, 2);
});

test('a removal that fails keeps the read position while the journal is left, and drops it once the journal is gone', () => {
  // Re-review of PR #529, finding A: a file still open on Windows makes the removal throw.
  let mode: 'nothing' | 'journal' = 'nothing';
  const rm = (dir: string) => {
    if (mode === 'journal') fs.rmSync(path.join(dir, 'journal.jsonl'), { force: true });
    throw new Error('EBUSY: resource busy or locked');
  };
  const sessions: Record<string, OutboxSession | null> = { s1: live({ ended: true }) };
  const { outbox, journal, root } = setup(sessions, () => NOW, rm);
  journal('s1', line({ kind: 'issue', url: 'https://github.com/o/r/issues/1' }), line({ kind: 'issue', url: 'https://github.com/o/r/issues/2' }));
  outbox.collect();
  outbox.collect();
  assert.equal(outbox.view().entries.length, 2, 'the journal left behind is not read again from its start');
  assert.ok(fs.existsSync(path.join(root, 's1', 'journal.jsonl')));
  // Now the journal goes but the folder stays; the session is resumed and writes a new journal. It is longer than the
  // old read position, so a position kept by mistake would skip its first posts (a shorter one is read from 0 anyway).
  mode = 'journal';
  outbox.collect();
  assert.equal(fs.existsSync(path.join(root, 's1', 'journal.jsonl')), false);
  sessions.s1 = live();
  journal('s1', ...[3, 4, 5].map((n) => line({ kind: 'pr', url: `https://github.com/o/r/pull/${n}` })));
  outbox.collect();
  assert.equal(outbox.view().entries.length, 5, 'the new journal is read from its start');
});

test('a folder removed outside Ledung takes its read position with it; a resume\'s new journal is read from its start', () => {
  // Acceptance test 11 of PR #529, check 5: a temp cleaner after a restart removes the stand-in's folders.
  const { outbox, journal, root, store } = setup({ s1: live() });
  const positions = () => store.database.prepare('SELECT session_id FROM outbox_journals').all().map((r) => (r as { session_id: string }).session_id);
  journal('s1', line({ kind: 'issue', url: 'https://github.com/o/r/issues/1' }), line({ kind: 'issue', url: 'https://github.com/o/r/issues/2' }));
  outbox.collect();
  assert.deepEqual(positions(), ['s1']);
  fs.rmSync(path.join(root, 's1'), { recursive: true });
  outbox.collect();
  assert.deepEqual(positions(), [], 'no folder, no position');
  // Longer than the old position, so a position kept would skip its first posts.
  journal('s1', ...[3, 4, 5, 6, 7].map((n) => line({ kind: 'pr', url: `https://github.com/o/r/pull/${n}` })));
  outbox.collect();
  assert.equal(outbox.view().entries.length, 7);
  // With the whole stand-in folder gone too.
  fs.rmSync(root, { recursive: true });
  outbox.collect();
  assert.deepEqual(positions(), []);
});

test('a read position holds only for its own file: a different journal under the same name is read from its start', () => {
  // Acceptance test 11 of PR #529: the folder may be removed and written again between two reads, so no collect
  // sees it gone; the position then names its file by a hash of the part it read.
  const { outbox, journal, root } = setup({ s1: live() });
  const file = path.join(root, 's1', 'journal.jsonl');
  journal('s1', line({ kind: 'issue', url: 'https://github.com/o/r/issues/1' }), line({ kind: 'issue', url: 'https://github.com/o/r/issues/2' }));
  outbox.collect();
  fs.rmSync(file);
  const later = (o: Record<string, unknown>) => JSON.stringify({ at: new Date(NOW - 30_000).toISOString(), exit: 0, ...o });
  journal('s1', ...[3, 4, 5].map((n) => later({ kind: 'pr', url: `https://github.com/o/r/pull/${n}` })));
  assert.ok(fs.statSync(file).size > 2 * line({ kind: 'issue', url: 'https://github.com/o/r/issues/1' }).length, 'longer than the old position');
  outbox.collect();
  assert.equal(outbox.view().entries.length, 5, 'all three of the new journal');
  // The same file, added to: read on from where it stopped.
  journal('s1', later({ kind: 'pr', url: 'https://github.com/o/r/pull/6' }));
  outbox.collect();
  outbox.collect();
  assert.equal(outbox.view().entries.length, 6);
});

test('calls passed through unrecorded are counted per session, not listed', () => {
  const { outbox, journal } = setup({ s1: live() });
  journal('s1', JSON.stringify({ at: new Date(NOW).toISOString(), passedThrough: 'x' }), JSON.stringify({ at: new Date(NOW).toISOString(), passedThrough: 'y' }));
  outbox.collect();
  const v = outbox.view();
  assert.equal(v.entries.length, 0);
  assert.deepEqual(v.passedThrough, [{ project: 'shop', sessionId: 's1', sessionTitle: 'Build', count: 2 }]);
});

test('board posts and tracker writes are in the same list, newest first; 30 days kept', () => {
  let now = NOW;
  const { outbox, store, journal } = setup({ s1: live(), m1: live({ title: 'Manager: shop', run: null }) }, () => now);
  journal('s1', line({ kind: 'issue', url: 'https://github.com/o/r/issues/1', at: new Date(NOW - 3 * 60_000).toISOString() }));
  store.addTrackerPost({ project: 'shop', sessionId: 's1', run: 'run-42', server: 'linear', tool: 'mcp__linear__create_comment', target: 'SHOP-214', url: 'https://linear.app/x/issue/SHOP-214', signed: true, bodyHash: 'h', ok: true, listed: true }, NOW - 2 * 60_000);
  // Kept for the repeat check only: the project doesn't record.
  store.addTrackerPost({ project: 'shop', sessionId: 's1', run: null, server: 'linear', tool: 'mcp__linear__create_comment', target: 'SHOP-1', url: null, signed: true, bodyHash: 'h2', ok: true, listed: false }, NOW - 2 * 60_000);
  store.addTrackerPost({ project: 'shop', sessionId: 's1', run: null, server: 'jira', tool: 'mcp__jira__add', target: '', url: 'http://plain.example/1', signed: false, bodyHash: null, ok: false, listed: true }, NOW - 90_000);
  outbox.addBoardPost({ project: 'shop', sessionId: 'm1', run: null, repo: 'org/board', threadId: '12', title: 'Review done', url: 'https://github.com/org/board/issues/12#issuecomment-7' });
  outbox.collect();
  const v = outbox.view();
  assert.deepEqual(v.entries.map((e) => [e.kind, e.label, e.url, e.signed, e.failed ?? false]), [
    ['board', 'org/board #12 · "Review done"', 'https://github.com/org/board/issues/12#issuecomment-7', false, false],
    ['tracker', 'add', null, false, true],
    ['tracker', 'SHOP-214 · create_comment', 'https://linear.app/x/issue/SHOP-214', true, false],
    ['issue', 'o/r #1', 'https://github.com/o/r/issues/1', false, false],
  ]);
  assert.equal(v.entries[0]!.sessionTitle, 'Manager: shop');
  assert.equal(v.entries[1]!.server, 'jira');
  // 31 days on: all of it is gone.
  now = NOW + 31 * DAY;
  outbox.collect();
  assert.deepEqual(outbox.view().entries, []);
});

test('the stand-in\'s own journal lines reach the Outbox', () => {
  const sessions: Record<string, OutboxSession | null> = { s9: live({ project: 'docs', run: null, title: 'Docs check' }) };
  const { outbox, root } = setup(sessions);
  const dir = path.join(root, 's9');
  fs.mkdirSync(dir);
  const fake = path.join(base, 'fake-gh.mjs');
  fs.writeFileSync(fake, "process.stdout.write('https://github.com/o/docs/issues/17\\n');\n");
  const session: StandInSession = { real: [process.execPath, fake], record: true, run: null, texts: { newIssue: '— via Ledung', issueComment: '', prComment: '', pr: '' } };
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify(session));
  const boot = "const[m,s,...a]=process.argv.slice(1);import(require('node:url').pathToFileURL(m).href).then(x=>x.main(s,a)).then(c=>process.exit(c),()=>process.exit(197))";
  const run = (...args: string[]) => spawnSync(process.execPath, ['--no-warnings', '-e', boot, '--', ghStandInEntry(false), path.join(dir, 'session.json'), ...args], { encoding: 'utf8' });
  assert.equal(run('issue', 'create', '-R', 'o/docs', '-t', 'Broken link', '-b', 'The install page').status, 0);
  assert.equal(run('pr', 'view', '3').status, 0, 'a read: not recorded');
  outbox.collect();
  assert.deepEqual(outbox.view().entries.map((e) => [e.kind, e.label, e.url, e.signed, e.project, e.run, e.sessionTitle]), [
    ['issue', 'o/docs #17', 'https://github.com/o/docs/issues/17', true, 'docs', null, 'Docs check'],
  ]);
  // Recording switched off: the next post is not listed.
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ ...session, record: false }));
  assert.equal(run('issue', 'create', '-R', 'o/docs', '-t', 'Another', '-b', 'x').status, 0);
  outbox.collect();
  assert.equal(outbox.view().entries.length, 1);
});

// --- The page's parts -------------------------------------------------------------------------------------------

const entry = (over: Partial<OutboxEntry>): OutboxEntry => ({ id: 'g1', at: NOW, kind: 'issue', source: 'gh', label: 'o/r #1', url: null, signed: false, project: 'shop', run: null, sessionId: null, sessionTitle: null, ...over });

test('the filters: a project, a run or not in a run; the runs offered are the chosen project\'s', () => {
  const all = [
    entry({ id: 'a', project: 'shop', run: 'run-42' }), entry({ id: 'b', project: 'shop', run: null }),
    entry({ id: 'c', project: 'docs', run: 'run-7' }), entry({ id: 'd', project: 'docs', run: null }),
  ];
  assert.deepEqual(filterOutbox(all, { project: '', run: '' }).map((e) => e.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(filterOutbox(all, { project: 'shop', run: '' }).map((e) => e.id), ['a', 'b']);
  assert.deepEqual(filterOutbox(all, { project: '', run: NOT_IN_RUN }).map((e) => e.id), ['b', 'd']);
  assert.deepEqual(filterOutbox(all, { project: '', run: 'run-7' }).map((e) => e.id), ['c']);
  assert.deepEqual(outboxChoices(all, ''), { projects: ['docs', 'shop'], runs: ['run-42', 'run-7'], notInRun: true });
  assert.deepEqual(outboxChoices(all, 'docs'), { projects: ['docs', 'shop'], runs: ['run-7'], notInRun: true });
  assert.equal(kindLabel(entry({ kind: 'tracker', server: 'linear' })), 'linear write');
  assert.equal(kindLabel(entry({ kind: 'pr-review' })), 'PR review');
});

test('when: the time today, Yesterday, else the date', () => {
  const now = new Date(2026, 10, 29, 15, 0).getTime();
  assert.doesNotMatch(whenLabel(new Date(2026, 10, 29, 9, 5).getTime(), now), /Yesterday|Nov/);
  assert.match(whenLabel(new Date(2026, 10, 28, 23, 0).getTime(), now), /^Yesterday /);
  assert.doesNotMatch(whenLabel(new Date(2026, 10, 20, 9, 0).getTime(), now), /Yesterday/);
});

// Review of PR #529, finding 6: the parts that live outside Outbox itself, run through Ledung's own code.
test("through Ledung's session manager: a board post is listed under its manager's run, but not while its project's recording is off", async () => {
  const { SessionManager } = await import('../src/sessions/manager.ts');
  const { parseConfig } = await import('../src/config.ts');
  const { FakeBackend, FakeBoard } = await import('../src/board/fake.ts');
  const { refuseRealSignInStores } = await import('./signin-stores.ts');
  const dir = path.join(base, 'manager');
  const store = new Store(openDatabase(':memory:'));
  const projects = [{ name: 'on', runner: 'local', path: path.join(dir, 'on') }, { name: 'off', runner: 'local', path: path.join(dir, 'off'), recordPosts: false }];
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ userName: 'Simon', projects }), store, () => {}));
  const backend = new FakeBackend(new FakeBoard(), 'me');
  const boards = manager.attachBoards(() => backend);
  for (const p of ['on', 'off']) {
    store.createSession({ id: `m-${p}`, project: p, runner: 'local', title: `Manager: ${p}`, parentId: null, permissionMode: 'default', role: 'manager' });
    boards.setProjectSetting(p, { enabled: true, repo: 'org/board', allow: ['alice'], channels: [], frontDesk: false });
  }
  await boards.board('org/board')!.pollOnce();
  const send = async (p: string) => {
    const said = await boards.post(`m-${p}`, p, { to: ['@alice'], title: `From ${p}`, text: 'x' });
    const asked = /question #(\d+)/.exec(said);
    if (asked) await boards.onUserAnswered({ id: Number(asked[1]), answeredBy: 'user', answer: 'Allow' } as never);
  };
  await send('on');
  await send('off');
  assert.equal(backend.sent.length, 2, 'both went out');
  const { entries } = manager.outboxView();
  assert.deepEqual(entries.map((e) => [e.kind, e.source, e.project, e.sessionId, e.label]), [['board', 'board', 'on', 'm-on', 'org/board #1 · "From on"']]);
});

test('a session that ended tells the Outbox once, only when its gh went through the stand-in', async () => {
  const { Session } = await import('../src/sessions/session.ts');
  const make = (id: string, standIn: boolean) => {
    const store = new Store(openDatabase(':memory:'));
    const info = store.createSession({ id, project: 'p', runner: 'local', title: 'Worker', parentId: null, permissionMode: 'default', role: 'session' });
    const ended: string[] = [];
    const s = new Session({
      info, store, publish: () => {}, userName: 'Simon', ended: () => void ended.push(id),
      management: new Proxy({}, { get: (_, k) => (k === 'questionTiers' ? () => [] : () => undefined) }) as never,
      runner: { kind: 'local' } as never, gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    });
    const inner = s as unknown as { ghStandIn: boolean; update(f: object): void };
    inner.ghStandIn = standIn;
    inner.update({ status: 'idle' });
    inner.update({ status: 'ended' });
    return ended;
  };
  assert.deepEqual(make('with', true), ['with']);
  assert.deepEqual(make('without', false), []);
});

// Review of PR #529, findings 1 and 5.
test("an API path loses its query (a token could be in it); a gh row is signed only with its github.com link, and says it is the journal's word", () => {
  const api = fromJournalLine(line({ kind: 'api', api: { method: 'post', path: 'repos/o/r/hooks?access_token=secret#x' } }), NOW)!;
  assert.equal(api.label, 'POST repos/o/r/hooks');
  const { outbox, journal } = setup({ s1: live() });
  journal('s1',
    line({ kind: 'issue', signed: true }),
    line({ kind: 'issue-comment', signed: true, url: 'https://github.com/o/r/issues/1#issuecomment-2' }));
  outbox.collect();
  const rows = outbox.view().entries.map((e) => [e.kind, e.source, e.signed]);
  assert.deepEqual(rows.sort(), [['issue', 'gh', false], ['issue-comment', 'gh', true]]);
  assert.doesNotMatch(JSON.stringify(outbox.view()), /secret/);
});
