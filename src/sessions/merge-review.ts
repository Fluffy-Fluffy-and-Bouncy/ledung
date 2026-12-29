// An "Accepted." on a review that asks for one pull request's merge lets that merge through (issue #192): the person
// has said yes on the review's page, so the manager's `gh pr merge N` isn't asked about again. An "Accepted." never
// says what it accepts, so everything is read from what was asked, and anything unclear is asked as before.
import type { QuestionInfo } from '../shared/protocol.ts';
import { signsOff } from '../shared/questions.ts';
import { requestModel } from '../shared/requests.ts';
import { aboutMerge, namedNumbers } from './merge-record.ts';
import type { OwnRepo } from './sensitive.ts';
import { clauses } from './word.ts';

/** More other numbers than this beside the pull request's, and it is not one merge's: nothing is looked up. */
const MOST_OTHERS = 5;

/** A title that asks for the merge of one numbered pull request: "Merge PR #12: …", "Merge #12?". Not "Merge PR #12's plan". */
const TITLE_ASKS = /^\W*merge\s+(?:the\s+)?(?:(?:PR|pull request)\s+#?|#)(\d+)(?=\s*$|\s*[?:.,;(!]|\s+[-–—]\s)/i;
/** A run's person step that is the merge's: "Owner: merge?". Not "Owner: play check after the merge". */
const STEP_ASKS = /^(?:[^:]{1,40}:\s*)?merge(?:\s+(?:it|(?:the|this)\s+(?:PR|pull request)))?\s*\?*$/i;

const CHANGES = /^(?:Sign-off: )?Changes needed:/m;
/**
 * What may stand in an Accepted's note without holding the merge back. An allow-list, as word.ts's for the Settings
 * actions: a list of holding words always misses a phrasing ("once Bo has looked"), and a missed one merges.
 */
const NOTE_AGREES = /^(?:ok(?:ay)?|yes|great|good|nice|perfect|fine|lgtm|thanks|thank you|(?:good|nice|great) (?:job|work)|(?:(?:it|this|all) )?(?:looks|works) (?:good|great|fine|well)|go(?: ahead)?|do it|merge(?: it| this| the PR)?)$/i;

/** Whether the answer is "Accepted.", alone or with a note that only agrees or says to merge it. */
function accepts(answer: string, pr: number): boolean {
  const m = /^Accepted\.(?:\s+([\s\S]+))?$/.exec(answer.trim());
  if (!m) return false;
  return clauses(m[1] ?? '').flatMap((c) => c.split(/\s*,\s*/)).filter(Boolean)
    .every((c) => NOTE_AGREES.test(c) || /^merge (?:PR )?#(\d+)$/i.exec(c)?.[1] === String(pr));
}

/** Whether the review asks for this pull request's merge: its title says so, or it is a run's merge step. */
function asksMerge(q: QuestionInfo, pr: number): boolean {
  const d = q.details!;
  if (aboutMerge(q, true) !== 'merge') return false;
  const titled = TITLE_ASKS.exec(d.title ?? '');
  if (titled) return Number(titled[1]) === pr;
  // Ledung's own late card names no pull request, only the run's ticket: a write-up by its coordinator does.
  return !!d.run?.writeUp && STEP_ASKS.test(d.run.blockTitle.trim());
}

/**
 * The review whose "Accepted." lets #pr be merged, or null. `reviews`: the manager's sign-offs, answered lately, newest
 * first. The newest merge review of #pr decides, and a later "Changes needed" on any review that names it takes an
 * earlier yes back. The title and refs must name #pr alone, all of the title counted: no other pull request (`isPull`
 * asks GitHub about each other number, which is mostly the issue's; it throws when it can't say), and nothing that may
 * be another repository's. The sign-off must be all that was asked: a decision or a screenshot beside it may hold the
 * merge back in words Ledung can't read.
 */
export async function acceptedMergeReview(reviews: QuestionInfo[], pr: number, own: OwnRepo, isPull: (n: number) => Promise<boolean>): Promise<QuestionInfo | null> {
  for (const q of reviews) {
    const d = q.details;
    if (!d || !signsOff(d) || q.answeredBy !== 'user' || q.answer === null) continue;
    const named = [d.title ?? '', ...(d.refs ?? [])].map((t) => namedNumbers(t, own));
    const pulls = new Set(named.flatMap((x) => x.pulls));
    const all = new Set([...pulls, ...named.flatMap((x) => x.bare)]);
    if (!all.has(pr)) continue;
    if (CHANGES.test(q.answer)) return null;
    if (!asksMerge(q, pr)) continue;
    if (requestModel(q).parts !== 1 || !accepts(q.answer, pr)) return null;
    if (named.some((x) => x.elsewhere.length || x.perhaps.length)) return null;
    const others = [...all].filter((n) => n !== pr);
    if (others.length > MOST_OTHERS || others.some((n) => pulls.has(n))) return null;
    try {
      return (await Promise.all(others.map(isPull))).some(Boolean) ? null : q;
    } catch {
      return null;
    }
  }
  return null;
}
