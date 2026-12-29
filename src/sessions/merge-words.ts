// What the person said themselves in an answer, read for a yes to merging one pull request (issue #900). An answer of
// several parts quotes the titles, labels and file names a manager wrote around the person's picks, so "Merge PR #12?:
// b — Not until Monday" has the word "merge" in it. Those answers are read by their stored parts, never by their text.
import type { QuestionInfo } from '../shared/protocol.ts';
import { requestModel, type RequestDecision, type RequestModel } from '../shared/requests.ts';
import { HOLDS_BACK } from './word.ts';

/** A question as the merge check reads it; `typed`: the person's own message, with no question around it. */
export type Answered = Pick<QuestionInfo, 'id' | 'question' | 'answer' | 'answeredBy'>
  & Partial<Pick<QuestionInfo, 'options' | 'details' | 'shots' | 'answerParts'>> & { typed?: boolean };

/** An answer that says yes to a merge: it says merge, and nothing that holds it back. */
const SAYS_MERGE = /\bmerge/i;
/** How Ledung starts the answers it writes with titles or file names in them (requestAnswer, shotAnswer). */
const WRITTEN = /^(?:Answer to request #\d+ "|Screenshot verdicts: )/;

const named = (n: number | string) => new RegExp(`(?:#|PR\\s+|pull/)${n}\\b`, 'i');
const names = (text: string, pr: number) => named(pr).test(text);
/** Whether a text names any number, but for one in brackets, "(#7)", which is the issue's. */
const namesAny = (text: string) => named('\\d+').test(text.replace(/\(#\d+\)/g, ' '));
/** Whether a text names another pull request than #pr, also as the next of a list ("PR #12 and #13"); a lone "#7" is mostly the issue. */
const namesOtherPull = (text: string, pr: number) =>
  [...text.matchAll(/(?:\b(?:PRs?|pull requests?)\s*#?|\bpull\/|(?:\band|\bor|[,&+/])[ \t]*#)(\d+)\b/gi)].some((m) => Number(m[1]) !== pr);

/**
 * Whether typed text says to merge #pr: "merge" and the number stand together, in one line. "merge #45", "#45: merge
 * it"; "Q54, merge" does not name a PR and so doesn't count.
 */
function typedMerge(text: string, pr: number): boolean {
  const together = new RegExp(`\\bmerge\\b[^.\\n]{0,40}(?:#|PR\\s+)${pr}\\b|(?:#|PR\\s+)${pr}\\b[^.\\n]{0,40}\\bmerge`, 'i');
  return text.split('\n').some((line) => together.test(line) && !HOLDS_BACK.test(line));
}

/** The question's parts when its answer has more than the one pick in it; null when the answer is the person's words alone. */
function partsOf(q: Answered): RequestModel | null {
  if (!q.answerParts) return null;
  const m = requestModel({ id: q.id, question: q.question, options: q.options ?? null, details: q.details ?? null, shots: q.shots ?? null });
  return m.parts > 1 || m.shots ? m : null;
}

/** Whether the answer to a question that names #pr has parts, and so is read by them (issue #900). */
export const readByParts = (q: Answered, pr: number): boolean => names(q.question, pr) && partsOf(q) !== null;

/** A pick that says how to merge, not whether: neither a yes nor a no. */
const METHOD = /\bmerge[- ]commit\b|\bsquash\b|\brebase\b/i;
/** The part of a title that is only a condition or a time: "Merge the docs once PR #12 is in?" merges the docs. */
const CONDITION = /\b(?:once|after|before|when|if|until|unless)\b[^,.?!]*/gi;
/** A title that asks whether to merge. Not "Ship once #12 is merged?" or "Delete the branch after the merge?". */
const asksToMerge = (title: string) => /\bmerge\b|\bbe merged\b/i.test(title.replace(/\b(?:after|before)\s+(?:the\s+)?merg(?:e|ing)\b/gi, ' '));
/** A title that asks for a merge and doesn't say of what: "Merge?", "Merge it now?". */
const MERGE_WHAT = /^\W*merge(?:\s+(?:it|this|now|today|the\s+(?:PR|pull\s+request)))*\W*$/i;

/** Whether a pick is a yes to merging: it says so, it isn't the method, and it names no other number. */
const picksMerge = (pick: string, pr: number) =>
  SAYS_MERGE.test(pick) && !METHOD.test(pick) && !namesAny(pick.replace(new RegExp(`#?${pr}\\b`, 'g'), ' '));

/**
 * Whether a decision picked "merge" is about #pr: its title names it, other than in a condition. A title with no number
 * takes the one around it: its own issue's, or, when it doesn't say what to merge, the request's title, issue or refs',
 * and only with no other pull request there.
 */
function decidesOn(d: RequestDecision, around: string, pr: number): boolean {
  if (names(d.title, pr)) return names(d.title.replace(CONDITION, ' '), pr);
  if (namesAny(d.title)) return false;
  const only = (text: string) => names(text, pr) && !namesOtherPull(text, pr);
  if (only(d.issue)) return true;
  return (!/\bmerg/i.test(d.title) || MERGE_WHAT.test(d.title)) && only(`${d.issue}\n${around}`);
}

/**
 * Whether the person's own parts say to merge #pr: a decision about it is picked (or answered in their own words) with
 * "merge", or their closing note says it as typed text would; and no decision whose title asks to merge #pr is answered
 * otherwise. A screenshot's note is about the picture, so it never counts.
 */
function partsMerge(q: Answered, m: RequestModel, pr: number): boolean {
  const d = q.details;
  const around = [d?.title ?? q.question, d?.issue ?? '', ...(d?.refs ?? [])].join('\n');
  const given = m.decisions.map((x) => {
    const a = q.answerParts!.decisions?.find((y) => y.key === x.key);
    return { x, pick: x.options.find((o) => o.key === a?.pick)?.answer ?? a?.other ?? '' };
  });
  if (given.some(({ x, pick }) => names(x.title, pr) && asksToMerge(x.title) && !picksMerge(pick, pr) && !METHOD.test(pick))) return false;
  return given.some(({ x, pick }) => picksMerge(pick, pr) && decidesOn(x, around, pr)) || typedMerge(q.answerParts!.note ?? '', pr);
}

/** Whether the person said yes to merging #pr in this answer or typed text. Anything unclear is no yes: the merge is asked. */
export function saysYesToMerge(q: Answered, pr: number): boolean {
  if (q.answeredBy !== 'user' || q.answer === null) return false;
  if (q.typed) return typedMerge(q.answer, pr);
  // A hold anywhere counts, in a title too: at worst one more tap.
  if (HOLDS_BACK.test(q.answer.replace(/\(recommended\)/i, ''))) return false;
  const m = partsOf(q);
  if (m) return partsMerge(q, m, pr);
  // Such an answer without its parts was passed on from another question: which words are the person's can't be told.
  return !WRITTEN.test(q.answer) && names(q.question, pr) && SAYS_MERGE.test(q.answer);
}
