// The person's answer to a merge question, posted by Ledung on the pull request as its `Decision —` comment (issue
// #794; Martin, 2026-12-22, Ledung questions #3031 and #3038). Ledung holds the answer itself, so it writes the record;
// a manager's own comment was sometimes refused by Claude Code's auto mode and held an accepted merge up. A project
// setting, off by default: it publishes the person's words on GitHub. It allows nothing: what lets a merge through
// stays mergeOnAnswer's (session.ts).
import type { DatabaseSync } from 'node:sqlite';
import type { PullRequestInfo, QuestionInfo } from '../shared/protocol.ts';
import { deskOption, signsOff, titleFrom } from '../shared/questions.ts';
import { projectRepo, type GhAnswer, type GitState } from './pr-poll.ts';
import type { OwnRepo } from './sensitive.ts';

const GH_TIMEOUT_MS = 20_000;
/** More numbers than this in what names the question, and it is not one merge's: nothing is looked up. */
const MOST_NUMBERS = 6;
/** GitHub's own limit on a comment's length. */
const COMMENT_MAX = 65_536;
/** How much earlier than the answer a comment is looked for: this computer's clock may be ahead of GitHub's. */
const CLOCK_SLACK_MS = 10 * 60_000;

/** "merge" as something to do or have done ("Should PR #12 be merged?"), not a merge conflict or commit. */
const MERGE = /\bmerg(?:e|ed|ing)\b(?![\s-]+(?:conflict|commit)s?\b)/i;
/** A card's move to Ready, whose title may name a merge as its subject ("Ready #794: … your merge answer …"). */
const READY_MOVE = /^\W*(?:ready\s+\S*#\d|(?:move\s+)?\S*#\d+\s+to\s+ready\b)/i;
const SOME_NUMBER = /#\d|\bPRs?\s+\d|\/pull\/\d/i;

/**
 * A question's titles: its own (a plain one's first sentence) and its decisions'. At a run's step without the run's own
 * title, which names the work and may be about anything ("Post the merge answers", "Revert PR #12").
 */
function titlesOf(q: QuestionInfo): string[] {
  const d = q.details;
  const titles = [d?.title ?? titleFrom(q.question), ...(d?.decisions ?? []).map((x) => x.title)];
  return titles.map((t) => (d?.run?.runTitle ? t.replaceAll(d.run.runTitle, ' ') : t)).filter((t) => t.trim());
}

/** What names a question: its titles and its refs. */
const headTexts = (q: QuestionInfo): string[] => [...titlesOf(q), ...(q.details?.refs ?? [])];

/** Asked as text only: its text is all there is to say what it is about. */
const isPlain = (q: QuestionInfo) => !q.details?.title || q.details.plain === true;

/**
 * Whether the person's answer to this question is about merging a pull request: `merge`, its title, options, decisions
 * or run step say so; `review`, a sign-off on a finished change that names a number. Null: not about a merge, or not
 * the person's own answer to a question put to them: a manager's decision, an answer passed on, a question a session
 * put to its manager, one Ledung asked by itself about a refused call, an order or a workflow change, or a decision on
 * one permission request.
 */
export function aboutMerge(q: QuestionInfo, askerIsManager: boolean): 'merge' | 'review' | null {
  if (q.status !== 'answered' || q.answer === null || q.answeredBy !== 'user' || q.forwardedFrom !== null || q.addressedTo !== 'user') return null;
  const d = q.details;
  if (d?.refusal || d?.order || d?.flowProposal !== undefined || q.aboutRequest) return null;
  if (!askerIsManager && !d?.run) return null;
  const heads = headTexts(q);
  if (READY_MOVE.test(heads[0] ?? '') && !MERGE.test(d?.run?.blockTitle ?? '')) return null;
  const labels = [...(d?.options ?? []), ...(d?.decisions ?? []).flatMap((x) => x.options)].map((o) => deskOption(o).label);
  const says = [...heads, ...labels, ...(q.options ?? []), d?.run?.blockTitle ?? '', ...(isPlain(q) ? [q.question] : [])];
  if (says.some((t) => MERGE.test(t))) return 'merge';
  return signsOff(d) && heads.some((t) => SOME_NUMBER.test(t)) ? 'review' : null;
}

export interface NamedNumbers {
  /** Named as pull requests of the project's repository: "PR #12", its /pull/12 link. */
  pulls: number[];
  /** Named by number alone ("#12", "owner/name#12" of the project's): an issue or a pull request. */
  bare: number[];
  /** Named in another repository, as "owner/name#12". */
  elsewhere: string[];
  /**
   * What may be another repository, "owner/name", with each number it may be about: "owner/name#12", or alone. Any two
   * words joined by a slash read as one, a file path too: a wrong stop costs a note, a wrong post is public.
   */
  perhaps: string[];
}

/** Longer than GitHub allows a repository's name (100), and it is none. */
const NAME_MAX = 100;
/** One word, or several joined by slashes, with the number that may follow. One pass: no part can match another's. */
const WORDS = /(?<![\w.-])([\w.-]+(?:\/[\w.-]+)*)(?:#(\d+)\b)?/g;
/** Said just before an issue's name: it is no pull request, wherever it is. */
const ISSUE_BEFORE = /\b(?:issues?|closes|fixes|resolves)\s+$/i;

/**
 * The issues and pull requests a text names (a title, a ref), seen from the project's own repository. With another
 * repository anywhere in the text, whatever stands between, its numbers may be that one's: they are ours only when they
 * are written with our repository ("owner/name#12", a link).
 */
export function namedNumbers(text: string, own: OwnRepo): NamedNumbers {
  const pulls = new Set<number>();
  const bare = new Set<number>();
  /** Numbers with no repository of their own. */
  const loosePulls = new Set<number>();
  const looseBare = new Set<number>();
  const elsewhere = new Set<string>();
  const others = new Set<string>();
  const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();
  const isOwn = (owner: string | undefined, name: string | undefined) => same(owner, own.owner) && same(name?.replace(/\.git$/i, ''), own.name);
  // Markdown's marks say nothing about what is named.
  const plain = text.replace(/[`*~\\]/g, '').replace(/[[\]<>]/g, ' ');
  const rest = plain
    .replace(WORDS, (all: string, words: string, n: string | undefined, at: number) => {
      const before = plain.slice(Math.max(0, at - 20), at);
      if (!words.includes('/')) {
        if (n === undefined || !/[A-Za-z]/.test(words)) return all;
        if (/^PRs?$/i.test(words)) loosePulls.add(Number(n));
        else if (same(words, own.name)) bare.add(Number(n));
        else if (!ISSUE_BEFORE.test(before)) elsewhere.add(`${words}#${n}`);
        return ' ';
      }
      const parts = words.split('/');
      if (parts.some((p) => p.length > NAME_MAX)) return ' ';
      // Emphasis and a sentence's end are no part of a name.
      const [first, ...after] = parts.map((p) => p.replace(/^_+|[_.]+$/g, ''));
      const linked = before.endsWith('://') || same(first, own.host) || /^(?:www\.)?github\.com$/i.test(first!);
      const path = linked ? after : [first!, ...after];
      const here = !linked || same(first!.replace(/^www\./i, ''), own.host);
      const [owner, name, kind, number] = path;
      const id = `${owner}/${name}`;
      if (number && /^\d+$/.test(number) && /^(?:pulls?|issues)$/i.test(kind!)) {
        if (/^issues$/i.test(kind!)) return ' ';
        if (here && isOwn(owner, name)) pulls.add(Number(number));
        else elsewhere.add(`${id}#${number}`);
      } else if (here && isOwn(owner, name)) {
        if (n !== undefined) bare.add(Number(n));
      } else if (n !== undefined && path.length === 2) {
        if (!ISSUE_BEFORE.test(before)) elsewhere.add(`${id}#${n}`);
      } else if (linked || path.some((p) => /\D/.test(p))) { // 23/12 is a date
        others.add(path.length === 2 ? id : [first, ...after].join('/'));
        if (n !== undefined) looseBare.add(Number(n));
      }
      return ' ';
    })
    // A question's or an issue's number is no pull request's.
    .replace(/\b(?:question|issue)s?\s+#\d+/gi, ' ')
    .replace(/\b(?:PRs?|pull requests?)\s+#?(\d+)\b(?!\s+of\b)/gi, (_all, n: string) => {
      loosePulls.add(Number(n));
      return ' ';
    });
  for (const m of rest.matchAll(/(?<![\w/&])#(\d+)\b/g)) looseBare.add(Number(m[1]));
  const perhaps: string[] = [];
  if (others.size) {
    const loose = new Set([...loosePulls, ...looseBare]);
    for (const other of others) perhaps.push(...(loose.size ? [...loose].map((n) => `${other}#${n}`) : [other]));
  } else {
    for (const n of loosePulls) pulls.add(n);
    for (const n of looseBare) bare.add(n);
  }
  return { pulls: [...pulls], bare: [...bare].filter((n) => !pulls.has(n)), elsewhere: [...elsewhere], perhaps };
}

/** Several texts, each read by itself: another repository in one says nothing about the next one's numbers. */
function namedIn(texts: string[], own: OwnRepo): NamedNumbers {
  const each = texts.map((t) => namedNumbers(t, own));
  const all = <K extends keyof NamedNumbers>(key: K) => [...new Set(each.flatMap((x) => x[key] as (number | string)[]))] as NamedNumbers[K];
  return { pulls: all('pulls'), bare: all('bare'), elsewhere: all('elsewhere'), perhaps: all('perhaps') };
}

/** Everything Markdown or a reader may take for a line's end: a lone \r and Unicode's own too. */
const LINE_END = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
const oneLine = (text: string) => text.split(LINE_END).map((l) => l.trim()).filter(Boolean).join(' ');
/** A name or title in the first line: its double quotes as single ones, so only the person's words read as quoted. */
const named = (text: string) => oneLine(text).replace(/["“”]/g, "'");

/**
 * The comment. Its first line has a fixed shape a tool reads (agent-workflow's pr-state): the whole answer in it, line
 * breaks as spaces, otherwise word for word. An answer of several lines follows once more as it was written, so a list
 * stays a list.
 */
export function decisionComment(q: QuestionInfo, userName: string, computer: string): string {
  const at = new Date(q.answeredAt ?? Date.now());
  const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  const answer = q.answer!.trim();
  const title = named(q.details?.title ?? titleFrom(q.question));
  const first = `Decision — ${named(userName)} ${time}, Ledung question #${q.id} on ${named(computer)}: "${oneLine(answer)}" — for "${title}"`;
  if (!LINE_END.test(answer)) return first;
  const whole = `${first}\n\n${answer.split(LINE_END).map((l) => `> ${l}`.trimEnd()).join('\n')}`;
  return whole.length <= COMMENT_MAX ? whole : first;
}

/** Where a project's `gh` runs and what its git says: a Runner's part. */
export interface MergeRecordSource {
  gitState(): Promise<GitState | null>;
  ghApi(args: string[], input: string | null, timeoutMs: number): Promise<GhAnswer>;
}

export interface MergeRecordPorts {
  question(id: number): QuestionInfo | undefined;
  /** The asker: whether it is a manager, and its project when that has the setting on; null: it is gone. */
  asker(sessionId: string): { manager: boolean; project: string | null } | null;
  source(project: string): MergeRecordSource;
  /** The pull requests of the sessions a run's blocks started, as the page shows them. */
  runPulls(project: string, run: string): PullRequestInfo[];
  /** Something for the asker's inbox; `now`: delivered at once, else with what is delivered next. */
  tell(sessionId: string, text: string, now: boolean): void;
  enterpriseHosts(): readonly string[];
  userName(): string;
  computer(): string;
}

interface Row { question_id: number; status: string; pr: number | null; body: string | null }

/** Why nothing was posted, in words for the manager. */
class NotPosted extends Error {}

export class MergeRecords {
  private readonly db: DatabaseSync;
  private readonly p: MergeRecordPorts;
  /** Being posted now, so a start's resume never posts one a second time. */
  private readonly busy = new Set<number>();

  constructor(db: DatabaseSync, ports: MergeRecordPorts) {
    this.db = db;
    this.p = ports;
  }

  /**
   * The person answered a question. One about a merge, in a project with the setting on, gets its record claimed at
   * once, so a restart in between still posts it and nothing posts it twice; the asker gets a note with the answer that
   * the comment is on its way. The posting goes on by itself: the answer never waits for GitHub. Returns that posting
   * (never rejects), or null when there is nothing to post.
   */
  answered(q: QuestionInfo): Promise<void> | null {
    try {
      return this.claim(q);
    } catch (e) {
      // The answer is saved by now and must reach its asker whatever goes wrong here.
      console.error(`Merge record of question #${q.id}: ${(e as Error).message}`);
      return null;
    }
  }

  private claim(q: QuestionInfo): Promise<void> | null {
    const asker = this.p.asker(q.sessionId);
    if (!asker?.project || !aboutMerge(q, asker.manager)) return null;
    // A held board post is Ledung's own question, with the whole post in its text: an answer to it is about the post.
    if (this.db.prepare('SELECT 1 FROM board_outbox WHERE question_id = ?').get(q.id)) return null;
    const claimed = this.db.prepare(`INSERT OR IGNORE INTO merge_records (question_id, status, at) VALUES (?, 'pending', ?)`).run(q.id, Date.now());
    if (Number(claimed.changes) !== 1) return null;
    this.p.tell(q.sessionId, `Ledung: ${this.p.userName()}'s answer to question #${q.id} goes on the pull request it is about, as the "Decision —" comment: Ledung is posting it now. ` +
      'You are told next with its link, or why it was not posted. Don\'t post it yourself and don\'t merge before that: only an open pull request gets the comment.', false);
    return this.settle(q.id);
  }

  /** At a start: the records a stop left half done. One that may already be on GitHub is looked for there first. */
  async resume(): Promise<void> {
    const rows = this.db.prepare(`SELECT question_id FROM merge_records WHERE status IN ('pending', 'posting') ORDER BY question_id`).all() as unknown as Row[];
    for (const r of rows) await this.settle(Number(r.question_id));
  }

  private row(id: number): Row | undefined {
    return this.db.prepare('SELECT * FROM merge_records WHERE question_id = ?').get(id) as unknown as Row | undefined;
  }

  private async settle(id: number): Promise<void> {
    if (this.busy.has(id)) return;
    this.busy.add(id);
    try {
      await this.postAndTell(id);
    } catch (e) {
      // The database is closed under it when Ledung stops: the next start takes it up.
      console.error(`Merge record of question #${id}: ${(e as Error).message}`);
    } finally {
      this.busy.delete(id);
    }
  }

  private async postAndTell(id: number): Promise<void> {
    const q = this.p.question(id);
    if (!q) {
      this.done(id, 'failed', null, 'the question is gone');
      return;
    }
    const who = `${this.p.userName()}'s answer to question #${id}`;
    let posted: { pr: number; url: string };
    try {
      posted = await this.post(q);
    } catch (e) {
      const reason = e instanceof NotPosted ? e.message : `${(e as Error).message}.`;
      this.done(id, 'failed', null, reason);
      this.p.tell(q.sessionId, `Ledung: ${who} was not posted on a pull request: ${reason} The answer itself stands.`, true);
      return;
    }
    this.done(id, 'posted', posted.url, null);
    this.p.tell(q.sessionId, `Ledung: ${who} is posted on PR #${posted.pr} as the "Decision —" comment: ${posted.url}`, true);
  }

  private done(id: number, status: 'posted' | 'failed', url: string | null, problem: string | null): void {
    this.db.prepare('UPDATE merge_records SET status = ?, url = ?, problem = ? WHERE question_id = ?').run(status, url, problem, id);
  }

  private async post(q: QuestionInfo): Promise<{ pr: number; url: string }> {
    const project = this.p.asker(q.sessionId)?.project;
    if (!project) throw new NotPosted('the project\'s setting for it is off now.');
    const source = this.p.source(project);
    const state = await source.gitState().catch(() => null);
    if (!state) throw new NotPosted('the project folder\'s git could not be read (no repository or commit there, or its container is stopped).');
    const own = projectRepo(state, this.p.enterpriseHosts());
    if (!own) throw new NotPosted('the project folder has no GitHub repository of its own to post in (its git remote "origin").');
    const row = this.row(q.id);
    let pr = row?.pr ?? null;
    let body = row?.body ?? null;
    if (pr !== null && body !== null) {
      // A stop came while it was being posted: it may be there already.
      const there = await this.find(source, own, q, pr, body);
      if (there === undefined) throw new NotPosted(`Ledung stopped while posting it on PR #${pr}, and could not look whether it got there: check the PR.`);
      if (there) return { pr, url: there };
    } else {
      pr = await this.pullOf(source, own, q, project);
      body = decisionComment(q, this.p.userName(), this.p.computer());
      this.db.prepare(`UPDATE merge_records SET status = 'posting', pr = ?, body = ? WHERE question_id = ?`).run(pr, body, q.id);
    }
    const answer = await source.ghApi([`${repoPath(own)}/issues/${pr}/comments`, ...hostArgs(own), '--method', 'POST', '--input', '-'], JSON.stringify({ body }), GH_TIMEOUT_MS);
    const url = answer.ok ? linkOf(parsed(answer.stdout)) : null;
    if (url) return { pr, url };
    // No clear yes (a timeout, a lost connection): GitHub may have taken it all the same.
    const there = await this.find(source, own, q, pr, body);
    if (there) return { pr, url: there };
    const why = answer.ok ? 'GitHub\'s reply could not be read' : answer.error;
    // Only a refusal says for sure that it isn't there: after a timeout GitHub may still be taking it.
    const refused = !answer.ok && /HTTP 4\d\d\b|gh is not installed/.test(answer.error);
    throw new NotPosted(`posting it on PR #${pr} failed (${why}).${!refused ? ' It may have got there all the same: check the PR before posting it yourself.' : ''}`);
  }

  /** This record's comment on the pull request: its link; null: not there; undefined: could not look. */
  private async find(source: MergeRecordSource, own: OwnRepo, q: QuestionInfo, pr: number, body: string): Promise<string | null | undefined> {
    const since = new Date((q.answeredAt ?? 0) - CLOCK_SLACK_MS).toISOString();
    const answer = await source.ghApi([`${repoPath(own)}/issues/${pr}/comments?per_page=100&since=${since}`, ...hostArgs(own)], null, GH_TIMEOUT_MS);
    const list = answer.ok ? parsed(answer.stdout) : null;
    if (!Array.isArray(list)) return undefined;
    const first = body.split('\n')[0]!;
    const hit = list.find((c) => typeof c?.body === 'string' && c.body.split(/\r?\n/)[0].trimEnd() === first.trimEnd());
    return hit ? linkOf(hit) ?? undefined : null;
  }

  /**
   * The one open pull request the question is about, checked at GitHub to be one; throws with why there is none. What
   * names the question decides, together with the open pull request of a run's sessions at a run's step; if neither
   * names one, a plain question's text or what was handed on in Ledung's own card. A pull request only mentioned in a
   * written question's text never counts, and several are not settled: never a guess. Nor is one of ours when the
   * question names another repository's, or may: in a title at all, with the same number (a written question's text
   * included), or in the refs while no title names ours. Ledung's own card may hold such words by itself.
   */
  private async pullOf(source: MergeRecordSource, own: OwnRepo, q: QuestionInfo, project: string): Promise<number> {
    const run = q.details?.run;
    // Ledung's own card at a run's step: its ref is the run's ticket, which may be kept in another repository.
    const card = !!run && !run.writeUp;
    const titles = namedIn(titlesOf(q), own);
    const heads = namedIn(headTexts(q), own);
    if (titles.elsewhere.length) {
      throw new NotPosted(`the question is about ${titles.elsewhere.join(', ')}, which is not in this project's repository (${own.owner}/${own.name}).`);
    }
    if (titles.perhaps.length && !card) {
      throw new NotPosted(`the question may be about another repository's pull request: its title names ${reposOf(titles.perhaps)}.`);
    }
    const ofRun = (run ? this.p.runPulls(project, run.run) : [])
      .filter((p) => (p.state === 'open' || p.state === 'draft') && namedNumbers(p.url, own).pulls.includes(p.number)).map((p) => p.number);
    // What was handed on in a card is notes, each line about its own thing.
    const text = namedIn(card ? q.question.split(LINE_END) : [q.question], own);
    const titled = [...titles.pulls, ...titles.bare];
    /** Why `pr`, the only one of ours, is still not surely what the question is about. */
    const doubt = (pr: number, near: NamedNumbers, sure: boolean): string | null => {
      const twinIn = (names: string[]) => names.filter((e) => e.endsWith(`#${pr}`));
      const twin = twinIn([...near.elsewhere, ...(card ? [] : text.elsewhere)])[0];
      if (twin) return `the question names #${pr} here and ${twin}, so which one it is about is not settled.`;
      const maybe = twinIn(near.perhaps);
      if (maybe.length) return `the question may name #${pr} of another repository too (${reposOf(maybe)}), so which one it is about is not settled.`;
      const alone = near.perhaps.filter((e) => !e.includes('#'));
      if (alone.length && !card) return `the question names ${reposOf(alone)} beside #${pr}, which may be another repository, so which one it is about is not settled.`;
      const others = [...near.elsewhere, ...near.perhaps];
      return others.length && !sure ? `the question names ${others.join(', ')} as well, and its title doesn't say it is about #${pr}, so which one it is about is not settled.` : null;
    };
    const inHeads = [...heads.pulls, ...heads.bare, ...ofRun];
    // Asked as text only, all of it says what it is about, also when its first sentence names the number.
    const steps: [number[], NamedNumbers][] = isPlain(q)
      ? [[inHeads, namedIn([...headTexts(q), q.question], own)], [text.pulls, text]]
      : [[inHeads, heads], [card ? text.pulls : [], text]];
    for (const [step, near] of steps) {
      const numbers = [...new Set(step)];
      if (numbers.length > MOST_NUMBERS) throw new NotPosted(`the question names ${numbers.length} issues and pull requests, so which one it is about is not settled.`);
      const pulls: number[] = [];
      for (const n of numbers) if (await this.isOpenPull(source, own, n)) pulls.push(n);
      if (pulls.length === 1) {
        const pr = pulls[0]!;
        const why = doubt(pr, near, titled.includes(pr) || (card && (step === text.pulls || ofRun.includes(pr))));
        if (why) throw new NotPosted(why);
        return pr;
      }
      if (pulls.length) throw new NotPosted(`more than one open pull request fits it (${pulls.map((n) => `#${n}`).join(', ')}), so which one it is about is not settled.`);
    }
    const others = heads.elsewhere.length ? ` It names ${heads.elsewhere.join(', ')}, which is not there.`
      : heads.perhaps.length ? ` It may name another repository's (${reposOf(heads.perhaps)}).` : '';
    throw new NotPosted(`the question names no open pull request of ${own.owner}/${own.name}.${others} Name it in the title or refs ("PR #12").`);
  }

  private async isOpenPull(source: MergeRecordSource, own: OwnRepo, n: number): Promise<boolean> {
    const found = await lookUp(source, own, n);
    return !!found?.pull_request && found.state === 'open';
  }
}

/** What GitHub has under a number of the repository, an issue or a pull request; null: nothing. Throws when it can't say. */
async function lookUp(source: Pick<MergeRecordSource, 'ghApi'>, own: OwnRepo, n: number): Promise<any> {
  // The issues address answers for both, and says which it is: a number alone may be an issue's.
  const answer = await source.ghApi([`${repoPath(own)}/issues/${n}`, ...hostArgs(own)], null, GH_TIMEOUT_MS);
  if (!answer.ok) {
    if (/HTTP (?:404|410)\b/.test(answer.error)) return null;
    throw new NotPosted(`GitHub could not be asked about #${n} (${answer.error}).`);
  }
  const found = parsed(answer.stdout);
  if (!found) throw new NotPosted(`GitHub's reply about #${n} could not be read.`);
  return found;
}

/** Whether a number is a pull request of the repository, open or not. Throws when GitHub can't say (merge-review.ts). */
export const isPullRequest = async (source: Pick<MergeRecordSource, 'ghApi'>, own: OwnRepo, n: number): Promise<boolean> => !!(await lookUp(source, own, n))?.pull_request;

/** The repositories in what `perhaps` holds, without their numbers. */
const reposOf = (names: string[]) => [...new Set(names.map((n) => n.replace(/#\d+$/, '')))].join(', ');
const repoPath = (own: OwnRepo) => `repos/${own.owner}/${own.name}`;
const hostArgs = (own: OwnRepo) => (own.host === 'github.com' ? [] : ['--hostname', own.host]);
const linkOf = (c: any): string | null => (typeof c?.html_url === 'string' && c.html_url ? c.html_url : null);

function parsed(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
