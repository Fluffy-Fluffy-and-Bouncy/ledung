// #794: Ledung posts the person's answer to a merge question on the pull request, as its `Decision —` comment. Through a
// real SessionManager and store, with the project's `gh` and git faked: no test posts anything on GitHub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { parseConfig, parseProject } from '../src/config.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import type { Management } from '../src/sessions/management.ts';
import { aboutMerge, decisionComment, namedNumbers, type MergeRecordPorts, type MergeRecordSource } from '../src/sessions/merge-record.ts';
import type { GhAnswer } from '../src/sessions/pr-poll.ts';
import type { ProjectInfo, PullRequestInfo } from '../src/shared/protocol.ts';
import { questionText, type QuestionDetails } from '../src/shared/questions.ts';
import { emptySettings, settingsOf, toApi } from '../web/src/projects/projectSettings.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const REMOTE = 'remote.origin.url https://github.com/acme/shop.git';

/** GitHub as `gh api` answers for it: which numbers are pull requests, and the comments posted. */
class FakeGitHub implements MergeRecordSource {
  /** Open pull requests, a merged one and an issue; every other number is a 404. */
  items: Record<number, { pull: boolean; state: 'open' | 'closed' }> = { 12: { pull: true, state: 'open' }, 13: { pull: true, state: 'open' }, 20: { pull: true, state: 'closed' }, 7: { pull: false, state: 'open' } };
  comments: { pr: number; body: string; html_url: string }[] = [];
  calls: string[] = [];
  hosts: string[] = [];
  remote: string | null = REMOTE;
  /** What a POST does: goes through, is refused, or is taken while gh reports a timeout. */
  posting: 'ok' | 'refused' | 'taken-but-timed-out' = 'ok';
  /** Reading comments fails too. */
  blind = false;
  /** Looking these up times out. */
  hanging: number[] = [];
  /** A POST waits for this. */
  gate: Promise<void> | null = null;

  async gitState() {
    return this.remote === null ? null : { head: 'main', config: this.remote, refs: '' };
  }

  async ghApi(args: string[], input: string | null): Promise<GhAnswer> {
    const at = args[0]!;
    if (args.includes('--hostname')) this.hosts.push(args[args.indexOf('--hostname') + 1]!);
    this.calls.push(`${args.includes('POST') ? 'POST' : 'GET'} ${at}`);
    const comments = /^repos\/acme\/shop\/issues\/(\d+)\/comments/.exec(at);
    if (comments && args.includes('POST')) {
      await this.gate;
      if (this.posting === 'refused') return { ok: false, stdout: '', error: 'gh: Resource not accessible by integration (HTTP 403)' };
      const pr = Number(comments[1]);
      const made = { pr, body: (JSON.parse(input!) as { body: string }).body, html_url: `https://github.com/acme/shop/pull/${pr}#issuecomment-${this.comments.length + 1}` };
      this.comments.push(made);
      return this.posting === 'ok' ? { ok: true, stdout: JSON.stringify(made) } : { ok: false, stdout: '', error: 'gh did not answer within 20 s' };
    }
    if (comments) return this.blind ? { ok: false, stdout: '', error: 'error connecting to api.github.com' } : { ok: true, stdout: JSON.stringify(this.comments.filter((c) => c.pr === Number(comments[1]))) };
    if (this.hanging.some((n) => at.endsWith(`/issues/${n}`))) return { ok: false, stdout: '', error: 'gh did not answer within 20 s' };
    const item = this.items[Number(/^repos\/acme\/shop\/issues\/(\d+)$/.exec(at)?.[1])];
    if (!item) return { ok: false, stdout: '{"message":"Not Found","status":"404"}', error: 'gh: Not Found (HTTP 404)' };
    return { ok: true, stdout: JSON.stringify({ state: item.state, ...(item.pull ? { pull_request: { url: 'x' } } : {}) }) };
  }
}

function ledung(opts: { on?: boolean; gh?: FakeGitHub; store?: Store } = {}) {
  const gh = opts.gh ?? new FakeGitHub();
  const store = opts.store ?? new Store(openDatabase(':memory:'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-merge-record-'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({
    userName: 'Ada',
    projects: [{ name: 'shop', runner: 'local', path: dir, ...(opts.on === false ? {} : { postMergeAnswers: true }) }],
  }), store, () => {}));
  manager.computerName = () => 'desk-1';
  const ports = (manager.mergeRecords as unknown as { p: MergeRecordPorts }).p;
  ports.source = () => gh;
  if (!opts.store) {
    store.createSession({ id: 'm', project: 'shop', runner: 'local', title: 'Manager: shop', parentId: null, permissionMode: 'default', role: 'manager' });
    store.createSession({ id: 'w', project: 'shop', runner: 'local', title: 'Worker', parentId: 'm', permissionMode: 'default', role: 'session' });
  }
  // No Claude Code here: a stand-in for each running session, so what waits for one stays in its inbox to be read.
  const live = (manager as unknown as { live: Map<string, unknown> }).live;
  for (const id of ['m', 'w']) {
    store.updateSession(id, { status: 'idle' });
    live.set(id, { id, get info() { return store.getSession(id); }, deliver: () => {}, setSensitive: () => {}, refreshSignature: async () => {} });
  }
  const ask = (details: QuestionDetails | null, more: { question?: string; options?: string[]; from?: string; to?: string } = {}) => store.createQuestion({
    sessionId: more.from ?? 'm', question: more.question ?? questionText(undefined, details!), options: more.options ?? null, addressedTo: more.to ?? 'user', details,
  });
  /** What the manager is told by Ledung about the post, once the posting is over. */
  const settled = async (n = 1) => {
    for (let i = 0; i < 500 && (store.database.prepare(`SELECT COUNT(*) AS n FROM merge_records WHERE status IN ('posted', 'failed')`).get() as { n: number }).n < n; i++) await new Promise((r) => setTimeout(r, 2));
    return notes();
  };
  const notes = (id = 'm') => store.undeliveredInbox(id).map((i) => i.text).filter((t) => /answer to question #\d+/.test(t));
  const records = () => Number((store.database.prepare('SELECT COUNT(*) AS n FROM merge_records').get() as { n: number }).n);
  return { gh, store, manager, ask, settled, notes, records, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const MERGE_12: QuestionDetails = { title: 'Merge PR #12: the cart total?', issue: 'It closes #7.', options: [{ key: 'a', text: '**Merge now**' }, { key: 'b', text: '**Wait**' }] };
const REVIEW_12: QuestionDetails = { title: 'The cart total is right again', refs: ['#7', 'PR #12'], review: { solving: 'VAT was added twice.', done: 'It is added once.' } };

const clock = (at: number) => `${String(new Date(at).getHours()).padStart(2, '0')}:${String(new Date(at).getMinutes()).padStart(2, '0')}`;

test('an answer to a merge question is one comment on that PR, its first line in the fixed shape, and the manager gets the link', async () => {
  const t = ledung();
  try {
    const q = t.ask(MERGE_12);
    const answered = await t.manager.answerQuestion(q.id, 'a — Merge now');
    const notes = await t.settled();
    assert.equal(t.gh.comments.length, 1);
    assert.equal(t.gh.comments[0]!.pr, 12);
    assert.equal(t.gh.comments[0]!.body, `Decision — Ada ${clock(answered.answeredAt!)}, Ledung question #${q.id} on desk-1: "a — Merge now" — for "Merge PR #12: the cart total?"`);
    assert.equal(notes.length, 2);
    assert.match(notes[0]!, /Ledung is posting it now.*don't merge before that/);
    assert.match(notes[1]!, /is posted on PR #12 .*https:\/\/github\.com\/acme\/shop\/pull\/12#issuecomment-1$/);
  } finally {
    t.done();
  }
});

test('a review\'s "Accepted." is posted though neither says merge; its note is in the comment, on the first line and as written', async () => {
  const t = ledung();
  try {
    const plain = t.ask(REVIEW_12);
    await t.manager.answerQuestion(plain.id, 'Accepted.');
    await t.settled();
    assert.match(t.gh.comments[0]!.body, /: "Accepted\." — for "The cart total is right again"$/);
    const noted = t.ask(REVIEW_12);
    await t.manager.answerQuestion(noted.id, 'Accepted.\n\nTwo things after:\n- the "old" label\n- the icon');
    await t.settled(2);
    const [first, ...rest] = t.gh.comments[1]!.body.split('\n');
    assert.ok(first!.endsWith(': "Accepted. Two things after: - the "old" label - the icon" — for "The cart total is right again"'), first);
    assert.deepEqual(rest, ['', '> Accepted.', '>', '> Two things after:', '> - the "old" label', '> - the icon']);
  } finally {
    t.done();
  }
});

test("the first line stays one line, with only the person's words in double quotes, whatever the title holds", () => {
  const t = ledung();
  try {
    const q = t.ask({ title: 'Wait with #12?" — "merge\rit\u2028now\u0085or\nlater' });
    t.store.answerQuestion(q.id, 'no, "wait"\rfor me', 'user');
    const body = decisionComment(t.store.getQuestion(q.id)!, 'Ada', 'desk-1');
    const [first, ...rest] = body.split('\n');
    assert.ok(first!.endsWith(`: "no, "wait" for me" — for "Wait with #12?' — 'merge it now or later"`), first);
    assert.deepEqual(rest, ['', '> no, "wait"', '> for me']);
    assert.doesNotMatch(body, /[\r\u0085\u2028\u2029]/);
  } finally {
    t.done();
  }
});

test('a no is posted as a yes is', async () => {
  const t = ledung();
  try {
    const q = t.ask(REVIEW_12);
    await t.manager.answerQuestion(q.id, 'Changes needed: the total is still off by a cent');
    await t.settled();
    assert.equal(t.gh.comments.length, 1);
    assert.match(t.gh.comments[0]!.body, /: "Changes needed: the total is still off by a cent" — for "/);
  } finally {
    t.done();
  }
});

test('a run\'s "Owner: merge?" step: the PR in the write-up, else the run\'s sessions\' open PR, else what was handed on', async () => {
  const run = { run: 'run-3', block: 'owner-merge', runTitle: 'Fix the cart total', blockTitle: 'Owner: merge?' };
  const card: QuestionDetails = { title: 'Ledung\'s own card: Owner: merge?, Fix the cart total', refs: ['#7'], run, review: { solving: 'Fix the cart total (#7)', done: 'See the history.' } };
  const pr = (number: number, state: PullRequestInfo['state']): PullRequestInfo => ({ number, title: 'x', state, url: `https://github.com/acme/shop/pull/${number}`, checks: 'passing' });
  const t = ledung();
  try {
    await t.manager.answerQuestion(t.ask({ ...REVIEW_12, run: { ...run, writeUp: true } }).id, 'Accepted.');
    await t.settled();
    assert.deepEqual(t.gh.comments.map((c) => c.pr), [12]);
    // Ledung's own card names only the issue: the run's sessions say which PR, a merged one of theirs aside.
    t.store.updateSession('w', { runBlock: { run: 'run-3', block: 'build' }, pr: pr(13, 'open') } as never);
    t.store.createSession({ id: 'w2', project: 'shop', runner: 'local', title: 'Earlier', parentId: 'm', permissionMode: 'default', role: 'session' });
    t.store.updateSession('w2', { runBlock: { run: 'run-3', block: 'build' }, pr: pr(20, 'merged') } as never);
    await t.manager.answerQuestion(t.ask(card).id, 'Accepted.');
    await t.settled(2);
    assert.deepEqual(t.gh.comments.map((c) => c.pr), [12, 13]);
    // No session with an open PR: the handed-on text names it.
    t.store.updateSession('w', { pr: null });
    await t.manager.answerQuestion(t.ask({ ...card, review: { solving: 'Fix the cart total (#7)', done: 'Build: DONE · PR #12' } }).id, 'Accepted.');
    await t.settled(3);
    assert.deepEqual(t.gh.comments.map((c) => c.pr), [12, 13, 12]);
  } finally {
    t.done();
  }
});

test('the answer is saved and handed over while GitHub still hangs; a refused post is told with its reason', async () => {
  const t = ledung();
  try {
    let open!: () => void;
    t.gh.gate = new Promise((r) => { open = r; });
    t.gh.posting = 'refused';
    const q = t.ask(MERGE_12);
    const back = await t.manager.answerQuestion(q.id, 'a — Merge now');
    assert.equal(back.answer, 'a — Merge now', 'answered before the post is over');
    assert.equal(t.notes().length, 1, 'told that it is on its way, nothing more yet');
    open();
    const notes = await t.settled();
    assert.match(notes[1]!, /was not posted .*PR #12 failed \(gh: Resource not accessible by integration \(HTTP 403\)\)/);
    assert.equal(t.gh.comments.length, 0);
    assert.equal(t.store.getQuestion(q.id)!.answer, 'a — Merge now');
  } finally {
    t.done();
  }
});

test('one answer, one comment: a post taken while gh timed out, a second answer, and a restart at each point', async () => {
  const t = ledung();
  try {
    t.gh.posting = 'taken-but-timed-out';
    const q = t.ask(MERGE_12);
    await t.manager.answerQuestion(q.id, 'a — Merge now');
    assert.match((await t.settled())[1]!, /is posted on PR #12/, 'found on the PR after the timeout');
    assert.equal(t.gh.comments.length, 1);
    await assert.rejects(t.manager.answerQuestion(q.id, 'b — Wait'), /no longer open/);
    assert.equal(t.manager.mergeRecords.answered(t.store.getQuestion(q.id)!), null, 'the record is claimed');
    await t.manager.mergeRecords.resume();
    assert.equal(t.gh.comments.length, 1, 'a finished one is not taken up at a start');

    // Stopped after GitHub took it, before Ledung wrote that down: found there, not posted again.
    t.gh.posting = 'ok';
    const set = (status: string) => t.store.database.prepare('UPDATE merge_records SET status = ?, url = NULL WHERE question_id = ?').run(status, q.id);
    set('posting');
    const again = ledung({ store: t.store, gh: t.gh });
    const before = t.notes().length;
    await again.manager.mergeRecords.resume();
    assert.equal(t.gh.comments.length, 1);
    assert.equal(t.notes().length, before + 1, 'told once more, with the link found');
    assert.match(t.notes().at(-1)!, /is posted on PR #12/);

    // Stopped just before it was sent: not there, so it is posted now.
    t.gh.comments = [];
    set('posting');
    await again.manager.mergeRecords.resume();
    assert.equal(t.gh.comments.length, 1);

    // GitHub can't be read at the start: never posted on a guess.
    t.gh.comments = [];
    t.gh.blind = true;
    set('posting');
    await again.manager.mergeRecords.resume();
    assert.equal(t.gh.comments.length, 0);
    assert.match(t.notes().at(-1)!, /could not look whether it got there: check the PR/);
    again.done();
  } finally {
    t.done();
  }
});

test('a stop before anything was looked up: the next start posts it', async () => {
  const t = ledung();
  try {
    const q = t.ask(MERGE_12);
    t.store.answerQuestion(q.id, 'a — Merge now', 'user');
    t.store.database.prepare(`INSERT INTO merge_records (question_id, status, at) VALUES (?, 'pending', 1)`).run(q.id);
    await t.manager.mergeRecords.resume();
    assert.equal(t.gh.comments.length, 1);
    assert.match(t.gh.comments[0]!.body, new RegExp(`^Decision — Ada .*question #${q.id} `));
  } finally {
    t.done();
  }
});

test("only the person's own answer: a manager's decision, a passed-on answer and a worker's own question are never posted", async () => {
  const t = ledung();
  try {
    const management = (t.manager as unknown as { management: Management }).management;
    const decided = t.ask(MERGE_12, { from: 'w', to: 'm' });
    await management.answerQuestion('m', decided.id, 'a — Merge now');
    const mine = t.ask(MERGE_12);
    const passed = t.ask(MERGE_12, { from: 'w', to: 'm' });
    await t.manager.answerQuestion(mine.id, 'a — Merge now');
    await management.forwardAnswer('m', mine.id, passed.id);
    const direct = t.ask(MERGE_12, { from: 'w', to: 'm' });
    await t.manager.answerQuestion(direct.id, 'a — Merge now');
    await t.settled();
    // The premise: the same question answered by the person to their manager is posted, that one alone.
    assert.deepEqual(t.gh.comments.map((c) => /question #(\d+)/.exec(c.body)![1]), [String(mine.id)]);
    assert.equal(t.records(), 1);
    // Even handed to the recorder directly, the others are turned away.
    for (const q of [decided, passed, direct]) assert.equal(t.manager.mergeRecords.answered(t.store.getQuestion(q.id)!), null);
  } finally {
    t.done();
  }
});

test('when it is not settled which PR, or it is not one of the project\'s repository, nothing is posted and the manager is told', async () => {
  const cases: [string, QuestionDetails, RegExp][] = [
    ['two PRs', { title: 'Merge PR #12 and PR #13?' }, /more than one open pull request fits it \(#12, #13\)/],
    ['a second one in refs', { title: 'Merge #12?', refs: ['PR #13'] }, /more than one open pull request/],
    ['none', { title: 'Merge the cart fix?' }, /names no open pull request of acme\/shop/],
    ['an issue only', { title: 'Merge the fix for #7?' }, /names no open pull request/],
    ['another PR in passing in the text', { title: 'Merge the cart fix?', issue: 'It builds on PR #12.' }, /names no open pull request/],
    ['another PR\'s merge in the text', { title: 'Merge the cart fix?', issue: 'We merge #12 after this one.' }, /names no open pull request/],
    ['another repository', { title: 'Merge other/thing#12?', refs: ['PR #13'] }, /about other\/thing#12, which is not in this project's repository/],
    ['the same number elsewhere in refs', { title: 'Merge PR #12?', refs: ['other/thing#12'] }, /names #12 here and other\/thing#12/],
    ['the same number elsewhere, as a link', { title: 'Merge PR #12?', refs: ['https://github.com/other/thing/pull/12'] }, /names #12 here and other\/thing#12/],
    ['another repository before the PR', { title: 'Merge other/thing PR #12?' }, /may be about another repository's pull request: its title names other\/thing/],
    ['another repository after the PR', { title: 'Merge PR #12 in other/thing?' }, /may be about another repository's pull request: its title names other\/thing/],
    ['another repository\'s link after the PR', { title: 'Merge PR #12 (https://github.com/other/thing)?' }, /may be about another repository's pull request: its title names other\/thing/],
    ['refs here and elsewhere, none in the title', { title: 'Merge the cart fix?', refs: ['other/thing#40', 'PR #13'] }, /names other\/thing#40 as well, and its title doesn't say it is about #13/],
    ['the same, spelled as words in a ref', { title: 'Merge the cart fix?', refs: ['PR #40 in `other/thing`', 'PR #13'] }, /names other\/thing#40 as well, and its title doesn't say it is about #13/],
    ['the same, with only an issue of ours in the title', { title: 'Merge the fix for #7?', refs: ['other/thing#40', 'PR #13'] }, /its title doesn't say it is about #13/],
    ['here and elsewhere in the title', { title: 'Merge other/thing#12 and PR #13?' }, /about other\/thing#12, which is not/],
    ['spelled: Merge PR #12 in `other/thing`?', { title: 'Merge PR #12 in `other/thing`?' }, /may be about another repository's pull request: its title names other\/thing/],
    ['spelled: Merge `other/thing` PR #12?', { title: 'Merge `other/thing` PR #12?' }, /may be about another repository's pull request: its title names other\/thing/],
    ['spelled: [other/thing] Merge PR #12?', { title: '[other/thing] Merge PR #12?' }, /may be about another repository's pull request: its title names other\/thing/],
    ['spelled: other/thing: merge PR #12?', { title: 'other/thing: merge PR #12?' }, /may be about another repository's pull request: its title names other\/thing/],
    ['spelled: Merge PR #12 for other/thing?', { title: 'Merge PR #12 for other/thing?' }, /may be about another repository's pull request: its title names other\/thing/],
    ['spelled: Merge PR #12 (repo other/thing)?', { title: 'Merge PR #12 (repo other/thing)?' }, /may be about another repository's pull request: its title names other\/thing/],
    ['spelled: Merge the cart fix (PR #12) in other/thing?', { title: 'Merge the cart fix (PR #12) in other/thing?' }, /may be about another repository's pull request: its title names other\/thing/],
    ['spelled: Merge PR #12 in [other/thing](https://github.com/other/thing)?', { title: 'Merge PR #12 in [other/thing](https://github.com/other/thing)?' }, /may be about another repository's pull request: its title names other\/thing/],
    ['spelled: Merge PR #12 of **other/thing**?', { title: 'Merge PR #12 of **other/thing**?' }, /may be about another repository's pull request: its title names other\/thing/],
    ['spelled: Merge PR #12 from git@github.com:other/thing.git?', { title: 'Merge PR #12 from git@github.com:other/thing.git?' }, /may be about another repository's pull request: its title names other\/thing/],
    ['spelled: Merge PR #12, the one that Bo opened yesterday over in other/thing?', { title: 'Merge PR #12, the one that Bo opened yesterday over in other/thing?' }, /may be about another repository's pull request: its title names other\/thing/],
    ['spelled in a ref', { title: 'Merge PR #12?', refs: ['PR #12 in `other/thing`'] }, /may name #12 of another repository too \(other\/thing\)/],
    ['another repository alone in a ref', { title: 'Merge PR #12?', refs: ['`other/thing`'] }, /names other\/thing beside #12, which may be another repository/],
    ['a link without https://', { title: 'Merge github.com/other/thing/pull/12?', refs: ['PR #13'] }, /about other\/thing#12, which is not in this project's repository/],
    ['a link in marks', { title: 'Merge `other/thing`#12?', refs: ['PR #13'] }, /about other\/thing#12, which is not/],
    ['the same number elsewhere in the text', { title: 'Merge PR #12?', issue: 'It is https://github.com/other/thing/pull/12.' }, /names #12 here and other\/thing#12/],
    ['a file path, which may be a repository for all Ledung knows', { title: 'Merge PR #12 (src/main.ts)?' }, /may be about another repository's pull request: its title names src\/main\.ts/],
    ['a PR already merged', { title: 'Merge PR #20?' }, /names no open pull request/],
    ['a review of a PR already merged', { ...REVIEW_12, refs: ['PR #20'] }, /names no open pull request/],
  ];
  for (const [name, details, why] of cases) {
    const t = ledung();
    try {
      await t.manager.answerQuestion(t.ask(details).id, details.review ? 'Accepted.' : 'yes, merge it');
      const notes = await t.settled();
      assert.match(notes[1]!, why, name);
      assert.ok(!t.gh.calls.some((c) => c.startsWith('POST')), name);
      // The premise: in the same Ledung, a question that settles it is posted.
      await t.manager.answerQuestion(t.ask(MERGE_12).id, 'a — Merge now');
      await t.settled(2);
      assert.equal(t.gh.comments.length, 1, name);
    } finally {
      t.done();
    }
  }
  const t = ledung();
  try {
    t.gh.remote = 'remote.origin.url https://example.org/acme/shop.git';
    await t.manager.answerQuestion(t.ask(MERGE_12).id, 'a — Merge now');
    assert.match((await t.settled())[1]!, /has no GitHub repository of its own/);
    assert.deepEqual(t.gh.calls, []);
    t.gh.remote = null;
    await t.manager.answerQuestion(t.ask(MERGE_12).id, 'a — Merge now');
    assert.match((await t.settled(2)).at(-1)!, /git could not be read/);
    assert.deepEqual(t.gh.calls, []);
    t.gh.remote = REMOTE;
    await t.manager.answerQuestion(t.ask(MERGE_12).id, 'a — Merge now');
    await t.settled(3);
    assert.equal(t.gh.comments.length, 1, 'the premise: with the remote, posted');
  } finally {
    t.done();
  }
});

test('a question asked as text only is not posted here when any of its text names another repository', async () => {
  const t = ledung();
  try {
    await t.manager.answerQuestion(t.ask(null, { question: 'Merge PR #12? It is the one in `other/thing`.' }).id, 'yes');
    assert.match((await t.settled()).at(-1)!, /may/);
    assert.equal(t.gh.comments.length, 0);
    await t.manager.answerQuestion(t.ask(null, { question: 'Merge PR #12? It is the one in `acme/shop`.' }).id, 'yes');
    await t.settled(2);
    assert.equal(t.gh.comments.length, 1, 'the premise: its own repository is posted on');
  } finally {
    t.done();
  }
});

test('a very long word does not stall the reading', () => {
  const own = { host: 'github.com', owner: 'acme', name: 'shop' };
  // The short words first: a reading that stalls fails on them in seconds, where 50,000 letters would hang the run.
  for (const letters of [2_000, 50_000]) {
    for (const long of ['a', 'a/', '-', '.', '#', '1', '[', ' ', 'PR ', 'a#', 'issue ', '\u00e5'].map((x) => x.repeat(letters))) {
      for (const text of [long, `issue ${long}!`, `other/${long} PR #12`, `PR #12 ${long}`]) {
        const t0 = performance.now();
        namedNumbers(text, own);
        const ms = performance.now() - t0;
        assert.ok(ms < 1000, `${Math.round(ms)} ms for ${letters} of ${JSON.stringify(text.slice(0, 20))}`);
      }
    }
  }
});

test('a pull request GitHub could not be asked about stops the post, and more than six numbers are not looked up', async () => {
  const t = ledung();
  try {
    t.gh.hanging = [13];
    const both = { title: 'Merge PR #12 and PR #13?' };
    await t.manager.answerQuestion(t.ask(both).id, 'yes');
    assert.match((await t.settled()).at(-1)!, /GitHub could not be asked about #13 \(gh did not answer within 20 s\)/);
    assert.equal(t.gh.comments.length, 0);
    t.gh.hanging = [];
    t.gh.calls = [];
    // One of them open, the others unknown: it would settle if they were looked up, as with six.
    await t.manager.answerQuestion(t.ask({ title: 'Merge PR #12?', refs: ['#101', '#102', '#103', '#104', '#105', '#106'] }).id, 'yes');
    assert.match((await t.settled(2)).at(-1)!, /names 7 issues and pull requests/);
    assert.deepEqual(t.gh.calls, []);
    await t.manager.answerQuestion(t.ask({ title: 'Merge PR #12?', refs: ['#101', '#102', '#103', '#104', '#105'] }).id, 'yes');
    await t.settled(3);
    assert.equal(t.gh.comments.length, 1, 'six are');
  } finally {
    t.done();
  }
});

test('switching the setting off cancels a post still pending', async () => {
  const t = ledung();
  try {
    const pending = (id: number) => t.store.database.prepare(`INSERT INTO merge_records (question_id, status, at) VALUES (?, 'pending', 1)`).run(id);
    const config = t.manager.projectStore.get('shop')!.config;
    const ask = () => { const q = t.ask(MERGE_12); t.store.answerQuestion(q.id, 'a — Merge now', 'user'); pending(q.id); };
    ask();
    t.manager.updateProject('shop', { ...config, postMergeAnswers: undefined });
    await t.manager.mergeRecords.resume();
    assert.equal(t.gh.comments.length, 0);
    assert.match(t.notes().at(-1)!, /setting for it is off now/);
    t.manager.updateProject('shop', { ...config, postMergeAnswers: true });
    await t.manager.mergeRecords.resume();
    assert.equal(t.gh.comments.length, 0, 'cancelled, not put off');
    ask();
    await t.manager.mergeRecords.resume();
    assert.equal(t.gh.comments.length, 1, 'the premise: on, a pending one is posted');
  } finally {
    t.done();
  }
});

test('a mention of another repository that leaves no doubt does not stop the post', async () => {
  const t = ledung();
  try {
    const all: QuestionDetails[] = [
      { title: 'Merge PR #12?', refs: ['other/repo#534'] },
      { title: 'Merge PR #12?', refs: ['PR #40 in `other/repo`'] },
      { title: 'Merge PR #12 in `acme/shop`?' },
      { title: '[Acme/Shop] Merge the cart fix (PR #12)?' },
      { title: 'Merge PR #12 in [acme/shop](https://github.com/acme/shop)?' },
      { title: 'Merge github.com/acme/shop/pull/12?' },
      { title: 'Merge PR #12, done 23/12?' },
      { title: 'Merge acme/shop PR #12?' },
      { title: 'Merge PR #12 in acme/shop?' },
      { title: 'Merge PR #12, which closes other/repo#534?' },
    ];
    for (const [i, d] of all.entries()) {
      await t.manager.answerQuestion(t.ask(d).id, 'yes');
      await t.settled(i + 1);
      assert.deepEqual(t.gh.comments.map((c) => c.pr), Array(i + 1).fill(12), d.title);
    }
    // Ledung's own card at a run's step: its ref is the run's ticket, wherever that is; the run's sessions say which PR.
    t.store.updateSession('w', { runBlock: { run: 'run-3', block: 'build' }, pr: { number: 13, title: 'x', state: 'open', url: 'https://github.com/acme/shop/pull/13', checks: 'passing' } } as never);
    const run = { run: 'run-3', block: 'owner-merge', runTitle: 'Fix it', blockTitle: 'Owner: merge?' };
    await t.manager.answerQuestion(t.ask({ title: 'Owner: merge?, Fix it', refs: ['other/repo#40'], run, review: { solving: 'x', done: 'y' } }).id, 'Accepted.');
    await t.settled(all.length + 1);
    assert.equal(t.gh.comments.at(-1)!.pr, 13);
    // Nor do slashed words in its title or refs, which are the workflow's own.
    await t.manager.answerQuestion(t.ask({ title: 'Owner: merge yes/no?', refs: ['`other/repo`'], run: { ...run, blockTitle: 'Owner: merge yes/no?' }, review: { solving: 'x', done: 'y' } }).id, 'Accepted.');
    await t.settled(all.length + 2);
    assert.deepEqual(t.gh.comments.slice(all.length).map((c) => c.pr), [13, 13]);
    // Without one, what was handed on says it, each line about its own thing.
    t.store.updateSession('w', { pr: null } as never);
    const handed = (question: string) => t.ask({ title: 'Owner: merge?, Fix it', refs: ['other/repo#40'], run, review: { solving: 'x', done: 'y' } }, { question });
    await t.manager.answerQuestion(handed('PR #12 is ready.\nThe fix is in src/main.ts.').id, 'Accepted.');
    await t.settled(all.length + 3);
    assert.equal(t.gh.comments.at(-1)!.pr, 12);
    await t.manager.answerQuestion(handed('PR #12 in `other/thing` is ready.').id, 'Accepted.');
    assert.match((await t.settled(all.length + 4)).at(-1)!, /names no open pull request/);
    // A plain question whose text names both is not settled.
    await t.manager.answerQuestion(t.ask(null, { question: 'The checks are green. OK to merge PR #12, after other/repo#40?' }).id, 'yes');
    assert.match((await t.settled(all.length + 5)).at(-1)!, /names other\/repo#40 as well/);
    assert.equal(t.gh.comments.length, all.length + 3);
  } finally {
    t.done();
  }
});

test('a merged PR beside the open one, a card moved to Ready with it, and "be merged" are settled and posted', async () => {
  const t = ledung();
  try {
    const all: QuestionDetails[] = [{ title: 'Merge PR #13?', refs: ['PR #20', '#7'] }, { title: 'Merge PR #13 and move #7 to Ready?' }, { title: 'Should PR #13 be merged?' }];
    for (const [i, d] of all.entries()) {
      await t.manager.answerQuestion(t.ask(d).id, 'yes');
      await t.settled(i + 1);
      assert.deepEqual(t.gh.comments.map((c) => c.pr), Array(i + 1).fill(13), d.title);
    }
  } finally {
    t.done();
  }
});

test("a run's title is not what its step is about, and a run whose sessions have another PR open is not settled", async () => {
  const run = { run: 'run-3', block: 'owner-merge', runTitle: 'Revert PR #12', blockTitle: 'Owner: merge?' };
  const t = ledung();
  try {
    t.store.updateSession('w', { runBlock: { run: 'run-3', block: 'build' }, pr: { number: 13, title: 'x', state: 'open', url: 'https://github.com/acme/shop/pull/13', checks: 'passing' } } as never);
    await t.manager.answerQuestion(t.ask({ title: 'Owner: merge?, Revert PR #12', run, review: { solving: 'x', done: 'y' } }).id, 'Accepted.');
    await t.settled();
    assert.deepEqual(t.gh.comments.map((c) => c.pr), [13]);
    await t.manager.answerQuestion(t.ask({ title: 'Merge PR #12?', run: { ...run, writeUp: true }, review: { solving: 'x', done: 'y' } }).id, 'Accepted.');
    assert.match((await t.settled(2)).at(-1)!, /more than one open pull request fits it \(#12, #13\)/);
    assert.equal(t.gh.comments.length, 1);
    // Another step of a run whose title says merge is not about one.
    const other = t.ask({ title: 'Which colour?, Post the merge answers', refs: ['PR #13'], run: { ...run, runTitle: 'Post the merge answers', blockTitle: 'Person decides' } });
    await t.manager.answerQuestion(other.id, 'blue');
    assert.equal(t.records(), 2);
  } finally {
    t.done();
  }
});

test("Ledung's own questions and permission decisions are not merge answers, whatever their text says; each guard alone turns one away", async () => {
  const t = ledung();
  try {
    const held = t.ask({ tier: 'Process' }, { question: 'The manager wants to post on the board. The post: we are about to merge PR #13.', options: ['Allow', "Don't allow"] });
    t.store.database.prepare(`INSERT INTO board_outbox (project, manager_id, title, recipients, text, question_id, status, created_at) VALUES ('shop', 'm', 't', '[]', 'x', ?, 'waiting', 1)`).run(held.id);
    await t.manager.answerQuestion(held.id, 'Allow');
    assert.equal(t.records(), 0);
    const q = t.ask(MERGE_12);
    t.store.answerQuestion(q.id, 'a — Merge now', 'user');
    const passing = t.store.getQuestion(q.id)!;
    assert.equal(aboutMerge(passing, true), 'merge', 'the premise');
    assert.equal(aboutMerge(passing, false), null, 'not a manager\'s question');
    for (const change of [{ answeredBy: 'm' }, { forwardedFrom: 1 }, { addressedTo: 'm' }, { aboutRequest: 'r1' }, { status: 'open' as const }, { answer: null }]) {
      assert.equal(aboutMerge({ ...passing, ...change }, true), null, JSON.stringify(change));
    }
    // Ledung's own questions, on the same title and pull request.
    const own = {
      refusal: { toolName: 'Bash', input: { command: 'gh pr merge 12' }, reason: 'x', toolUseId: 't1' },
      order: {} as QuestionDetails['order'], flowProposal: 1,
    } satisfies QuestionDetails;
    for (const key of ['refusal', 'order', 'flowProposal'] as const) {
      assert.equal(aboutMerge({ ...passing, details: { ...passing.details, [key]: own[key] } }, true), null, key);
    }
  } finally {
    t.done();
  }
});

test('a start while a post is on its way does not post it again; a GitHub Enterprise repository is asked at its own host', async () => {
  const t = ledung();
  try {
    let open!: () => void;
    t.gh.gate = new Promise((r) => { open = r; });
    await t.manager.answerQuestion(t.ask(MERGE_12).id, 'a — Merge now');
    const posts = () => t.gh.calls.filter((c) => c.startsWith('POST')).length;
    for (let i = 0; i < 500 && !posts(); i++) await new Promise((r) => setTimeout(r, 2));
    assert.equal(posts(), 1, 'the post is on its way');
    // Not awaited before the gate opens: without its guard it would wait there for ever.
    const resumed = t.manager.mergeRecords.resume();
    await new Promise((r) => setTimeout(r, 20));
    open();
    await resumed;
    await t.settled();
    assert.equal(t.gh.comments.length, 1);
    assert.equal(t.gh.calls.filter((c) => c.startsWith('POST')).length, 1);
    assert.deepEqual(t.gh.hosts, []);
    t.gh.remote = 'remote.origin.url https://ghe.example.com/acme/shop.git';
    (t.manager as unknown as { config: { githubHosts: string[] } }).config.githubHosts = ['ghe.example.com'];
    await t.manager.answerQuestion(t.ask(MERGE_12).id, 'a — Merge now');
    await t.settled(2);
    assert.equal(t.gh.comments.length, 2);
    assert.deepEqual([...new Set(t.gh.hosts)], ['ghe.example.com']);
    assert.equal(t.gh.hosts.length, 2, 'the lookup and the post');
  } finally {
    t.done();
  }
});

test('questions that are not about merging a PR are left alone', async () => {
  const t = ledung();
  try {
    const others: QuestionDetails[] = [
      { title: 'Which colour for PR #12?', options: [{ key: 'a', text: '**Blue**' }, { key: 'b', text: '**Red**' }] },
      { title: 'How to solve the merge conflict in PR #12?' },
      { title: 'Ready #7: post the merge answer on the PR?', refs: ['PR #12'] },
      { title: 'The plan for the cart', review: { solving: 'x', done: 'y' } },
    ];
    for (const d of others) await t.manager.answerQuestion(t.ask(d).id, d.review ? 'Accepted.' : 'a — go');
    assert.equal(t.records(), 0);
    assert.equal(t.notes().length, 0);
    // A plain question counts by its text, and "Ready to merge" is a merge.
    await t.manager.answerQuestion(t.ask(null, { question: 'The checks are green. OK to merge PR #12 now?' }).id, 'yes');
    await t.manager.answerQuestion(t.ask({ title: 'Ready to merge PR #13?' }).id, 'yes');
    await t.settled(2);
    assert.deepEqual(t.gh.comments.map((c) => c.pr).sort(), [12, 13]);
  } finally {
    t.done();
  }
});

test('the setting is per project and off by default: off, nothing is posted, recorded or said', async () => {
  const t = ledung({ on: false });
  try {
    await t.manager.answerQuestion(t.ask(MERGE_12).id, 'a — Merge now');
    assert.equal(t.records(), 0);
    assert.deepEqual(t.gh.calls, []);
    assert.equal(t.notes().length, 0);
    const config = t.manager.projectStore.get('shop')!.config;
    t.manager.updateProject('shop', { ...config, postMergeAnswers: true });
    await t.manager.answerQuestion(t.ask(MERGE_12).id, 'a — Merge now');
    await t.settled();
    assert.equal(t.gh.comments.length, 1, 'on: posted');
  } finally {
    t.done();
  }
  assert.equal(parseProject({ name: 'p', runner: 'local', path: '/x' }).postMergeAnswers, undefined);
  assert.equal(emptySettings('p').postMergeAnswers, false);
  assert.equal('postMergeAnswers' in toApi(emptySettings('p'), null), false);
  assert.equal(toApi({ ...emptySettings('p'), postMergeAnswers: true }, null).postMergeAnswers, true);
  const t2 = ledung();
  try {
    const info: ProjectInfo = t2.manager.projects()[0]!;
    assert.equal(settingsOf(info).postMergeAnswers, true);
    assert.equal(settingsOf({ ...info, postMergeAnswers: undefined }).postMergeAnswers, false);
  } finally {
    t2.done();
  }
});

test('the numbers a text names, seen from the project\'s repository', () => {
  const own = { host: 'github.com', owner: 'acme', name: 'shop' };
  assert.deepEqual(namedNumbers('PR #12, pull request 13, PR#14 and https://github.com/Acme/shop/pull/15/files', own), { pulls: [15, 14, 12, 13], bare: [], elsewhere: [], perhaps: [] });
  assert.deepEqual(namedNumbers('#7 and acme/shop#8, question #9, issue #10', own), { pulls: [], bare: [8, 7], elsewhere: [], perhaps: [] });
  assert.deepEqual(namedNumbers('Old-Shop#5, https://github.com/acme/other/pull/6, https://github.com/acme/shop/issues/3, PR 2 of 3', own), { pulls: [], bare: [], elsewhere: ['Old-Shop#5', 'acme/other#6'], perhaps: [] });
  // An Enterprise project's own names are not github.com's, linked with or without https://.
  const ghe = { ...own, host: 'ghe.example.org' };
  assert.deepEqual(namedNumbers('github.com/acme/shop/pull/12, ghe.example.org/acme/shop/pull/13', ghe), { pulls: [13], bare: [], elsewhere: ['acme/shop#12'], perhaps: [] });
});
