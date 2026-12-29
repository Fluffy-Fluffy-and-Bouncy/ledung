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

/** A pick that says how to merge. Under a title that doesn't ask whether to merge, it says nothing more. */
const METHOD = /\bmerge[- ]commit\b|\bsquash\b|\brebase\b/i;
/** A title that asks how to merge: its answer is neither a yes nor a no. */
const ASKS_HOW = /\b(?:how|method|style|strategy)\b/i;
/** A title that asks when: "When?", "When should PR #12 go in?". Not when to ship it. */
const ASKS_WHEN = /^\W*(?:(?:and|how\s+and)\s+)?when\b(?![^?]*\b(?:ship|release|deploy|publish))/i;
const NOW = /\b(?:now|today|right away|straight away|at once|immediately)\b/i;
/** Words that put a pick off or turn it round: "Not until the merge window", "Merge after the play check". */
const PUTS_OFF = /\b(?:not|never|until|till|after|once|when|if|tonight|tomorrow|next week|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b|n['’]t\b/i;
/** The part of a title that is only a condition or a time: "Merge the docs once PR #12 is in?" merges the docs. */
const CONDITION = /\b(?:once|after|before|if|until|unless)\b[^,.?!]*/gi;
/** A title that asks whether to merge. Not "Ship once #12 is merged?" or "Delete the branch after the merge?". */
const asksToMerge = (title: string) => /\bmerge\b|\bbe merged\b/i.test(title.replace(/\b(?:after|before)\s+(?:the\s+)?merg(?:e|ing)\b/gi, ' '));
/** A title that asks for a merge and doesn't say of what: "Merge?", "Merge it now?", "When to merge?". */
const MERGE_WHAT = /^\W*(?:when\s+(?:to|should\s+(?:we|I)|do\s+(?:we|I))\s+)?merge(?:\s+(?:it|this|now|today|the\s+(?:PR|pull\s+request)))*\W*$/i;

/** Whether a decision's pick is a yes to a merge of #pr, if the decision is about that. It names no other number. */
function picksMerge({ title }: RequestDecision, pick: string, pr: number): boolean {
  if (!SAYS_MERGE.test(pick) || PUTS_OFF.test(pick) || namesAny(pick.replace(new RegExp(`#?${pr}\\b`, 'g'), ' '))) return false;
  if (ASKS_WHEN.test(title)) return NOW.test(pick);
  return !ASKS_HOW.test(title) && (!METHOD.test(pick) || asksToMerge(title));
}

/**
 * Whether a decision picked "merge" is about #pr: the pick is "Merge #12", or the title names it, other than in a
 * condition. A title with no number takes the one around it: its own issue's, or, when it is only "Merge?" or
 * "Merge it?", the request's title, issue or refs', and only with no other pull request there.
 */
function decidesOn(d: RequestDecision, pick: string, around: string, pr: number): boolean {
  if (/^(?:\w{1,3} — )?(?:yes,?\s+)?merge\b/i.test(pick) && names(pick, pr)) return true;
  if (names(d.title, pr)) return names(d.title.replace(CONDITION, ' '), pr);
  if (namesAny(d.title)) return false;
  const only = (text: string) => names(text, pr) && !namesOtherPull(text, pr);
  if (only(d.issue)) return true;
  return MERGE_WHAT.test(d.title) && only(`${d.issue}\n${around}`);
}

/**
 * Whether a decision holds the merge of #pr back: it asks whether or when to merge it, or may, naming no number
 * ("Merge it?", "When?"), and is answered with anything but a yes, or a "now" to the when.
 */
function holdsMerge(d: RequestDecision, pick: string, pr: number): boolean {
  const when = ASKS_WHEN.test(d.title);
  const may = names(d.title, pr) ? when || asksToMerge(d.title)
    : !namesAny(d.title) && (MERGE_WHAT.test(d.title) || (when && (asksToMerge(d.title) || /^\W*(?:and\s+)?(?:how\s+and\s+)?when\W*$/i.test(d.title))));
  if (!may || picksMerge(d, pick, pr)) return false;
  return PUTS_OFF.test(pick) || !(when ? NOW.test(pick) : ASKS_HOW.test(d.title));
}

/**
 * Whether the person's own parts say to merge #pr: a decision about it is picked (or answered in their own words) with
 * "merge", or their closing note says it as typed text would; and no decision holds that merge back. A screenshot's
 * note is about the picture, so it never counts.
 */
function partsMerge(q: Answered, m: RequestModel, pr: number): boolean {
  const d = q.details;
  const around = [d?.title ?? q.question, d?.issue ?? '', ...(d?.refs ?? [])].join('\n');
  const given = m.decisions.map((x) => {
    const a = q.answerParts!.decisions?.find((y) => y.key === x.key);
    return { x, pick: x.options.find((o) => o.key === a?.pick)?.answer ?? a?.other ?? '' };
  });
  if (given.some(({ x, pick }) => holdsMerge(x, pick, pr))) return false;
  return given.some(({ x, pick }) => picksMerge(x, pick, pr) && decidesOn(x, pick, around, pr)) || typedMerge(q.answerParts!.note ?? '', pr);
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
