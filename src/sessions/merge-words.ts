// What the person said themselves in an answer, read for a yes to merging one pull request (issue #900). An answer of
// several parts quotes the titles, labels and file names a manager wrote around the person's picks, so "Merge PR #12?:
// b — Not until Monday" has the word "merge" in it. Those answers are read by their stored parts, never by their text.
// Every yes, typed ones and one question's too, is a known way to say it; anything else is asked (issue #907).
import type { QuestionInfo } from '../shared/protocol.ts';
import { requestModel, type RequestDecision, type RequestModel } from '../shared/requests.ts';
import { NOTE_AGREES } from './merge-review.ts';
import { HOLDS_BACK } from './word.ts';

/** A question as the merge check reads it; `typed`: the person's own message, with no question around it. */
export type Answered = Pick<QuestionInfo, 'id' | 'question' | 'answer' | 'answeredBy'>
  & Partial<Pick<QuestionInfo, 'options' | 'details' | 'shots' | 'answerParts'>> & { typed?: boolean };

/** Words that speak of a merge. Never a yes by itself: "Skip the merge" does too. */
const SAYS_MERGE = /\bmerge/i;

const named = (n: number | string) => new RegExp(`(?:#|PR\\s+|pull/)${n}\\b`, 'i');
const names = (text: string, pr: number) => named(pr).test(text);
/** Whether a text names any number, but for one in brackets, "(#7)", which is the issue's. */
const namesAny = (text: string) => named('\\d+').test(text.replace(/\(#\d+\)/g, ' '));
/** Whether a text names another pull request than #pr, also as the next of a list ("PR #12 and #13"); a lone "#7" is mostly the issue. */
const namesOtherPull = (text: string, pr: number) =>
  [...text.matchAll(/(?:\b(?:PRs?|pull requests?)\s*#?|\bpull\/|(?:\band|\bor|[,&+/])[ \t]*#)(\d+)\b/gi)].some((m) => Number(m[1]) !== pr);

/** The question's parts when its answer has more than the one pick in it; null when the answer is the person's words alone. */
function partsOf(q: Answered): RequestModel | null {
  if (!q.answerParts) return null;
  const m = requestModel({ id: q.id, question: q.question, options: q.options ?? null, details: q.details ?? null, shots: q.shots ?? null });
  return m.parts > 1 || m.shots ? m : null;
}

/** Whether the answer to a question that names #pr has parts, and so is read by them (issue #900). */
export const readByParts = (q: Answered, pr: number): boolean => names(q.question, pr) && partsOf(q) !== null;

/** Whether an answer about #pr is read as the person's words alone: typed to the manager, or given to one question (issue #907). */
export const readByWords = (q: Answered, pr: number): boolean =>
  names(q.question, pr) && (q.typed ? SAYS_MERGE.test(q.question) : partsOf(q) === null);

/**
 * The ways to say merge that count: "Merge", "merge it now", "Merge PR #12", "Squash and merge". An allow-list, as
 * word.ts's and NOTE_AGREES: a list of words that hold back always misses a phrasing ("Skip the merge", "Merge at
 * 18:00"), and a missed one merges. Group 1: how; 2: what; 3: its number.
 */
const MERGE_FORM = /^(?:go ahead and\s+)?(?:(squash|rebase)\s+and\s+)?merge(?:\s+(it|this|both(?: of them)?|the (?:PR|pull request)|(?:PR\s*#?|pull request\s*#?|#)(\d+)))?(?:\s+(?:in)?to main)?(?:\s+(?:now|today|right away))?(?:\s+(with a merge commit|with squash|with rebase|\((?:squash|rebase|merge commit)\)))?$/i;
/** An answer to when that means now, and one to how to merge. */
const NOW = /^(?:right\s+)?(?:now|today|away|at once|immediately)$/i;
const METHOD = /^(?:a\s+)?(?:merge commit|squash(?: and merge)?|rebase(?: and merge)?)$/i;
/** A title that asks how to merge: its answer is neither a yes nor a no. */
const ASKS_HOW = /\b(?:how|method|style|strategy)\b/i;
/** A title that asks when: "When?", "When should PR #12 go in?". Not when to ship it. */
const ASKS_WHEN = /^\W*(?:(?:and|how\s+and)\s+)?when\b(?![^?]*\b(?:ship|release|deploy|publish))/i;
const ONLY_WHEN = /^\W*(?:(?:and|how\s+and)\s+)?when\W*$/i;
/** The part of a title that is only a condition or a time: "Merge the docs once PR #12 is in?" merges the docs. */
const CONDITION = /\b(?:once|after|before|if|until|unless)\b[^,.?!]*/gi;
/** A title that asks whether to merge. Not "Ship once #12 is merged?" or "Delete the branch after the merge?". */
const asksToMerge = (title: string) => /\bmerge\b|\bbe merged\b/i.test(title.replace(/\b(?:after|before)\s+(?:the\s+)?merg(?:e|ing)\b/gi, ' '));
/** A title that asks for a merge and doesn't say of what: "Merge?", "Merge it now?", "When to merge?". */
const MERGE_WHAT = /^\W*(?:when\s+(?:to|should\s+(?:we|I)|do\s+(?:we|I))\s+)?merge(?:\s+(?:it|this|now|today|the\s+(?:PR|pull\s+request)))*\W*$/i;

/** The person's yes to a merge: whether it names #pr, says both, or says how. */
interface Yes { named: boolean; both: boolean; how: boolean }

/** The person's words in their parts, without the end marks and smileys that say nothing. A "?" does. */
const partsIn = (text: string) => text.replace(/\(recommended\)/i, '').split(/[\n;,]|[.!](?=\s|$)/).map((c) => c.replace(/[\s.!:)👍🎉🙂😀😊]+$/u, (end) => (end.includes(')') && c.includes('(') ? ')' : '')).trim()).filter(Boolean);

/** The words as a yes to a merge that may be #pr's: every part a known yes or plain agreement, and no other number. Else null. */
function readYes(text: string, pr: number): Yes | null {
  const yes: Yes = { named: false, both: false, how: false };
  let merges = false;
  for (const part of partsIn(text)) {
    const m = MERGE_FORM.exec(part);
    if (!m && !NOTE_AGREES.test(part)) return null;
    if (!m) continue;
    if (m[3] && Number(m[3]) !== pr) return null;
    merges = true;
    yes.named ||= !!m[3];
    yes.both ||= /^both/i.test(m[2] ?? '');
    yes.how ||= !!(m[1] ?? m[4]);
  }
  return merges ? yes : null;
}
const agrees = (note: string, pr: number) => partsIn(note).every((c) => NOTE_AGREES.test(c)) || readYes(note, pr) !== null;

/** Words that may stand around a yes without changing it: "Yes merge it", "Sure, merge #12", "merge #12 thanks". */
const BEFORE = /^(?:(?:yes|yep|yeah|ok|okay|sure|please)(?:\s+[-–—])?(?:\s+|$))+/i;
const AFTER = /(?:\s+(?:please|thanks|thank you))+$/i;
/** The number first: "#12: merge it", "PR 12 merge". Group 1: the number; 2: the rest. */
const NUMBER_FIRST = /^(?:PR\s*#?|#)(\d+)\s*:?\s+(merge(?:\s+(?:it|this))?(?:\s+(?:now|today))?)$/i;
/** What comes after the merge, and only that: "then start #13". It sets no condition on the merge before it. */
const NEXT_TASK = /^(?:and\s+)?then\s+(?:start|take|do|continue with|go on with)\s+(?:PR\s*#?|#)(\d+)$/i;
/** A list of pull requests under one "merge", "merge #12, #13 and #14": each is said on its own. */
const LIST = /\bmerge\s+(?:PRs?\s*)?#\d+(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+|\s*[&+]\s*)(?:PR\s*)?#\d+)+/gi;
const eachOf = (text: string) => text.replace(LIST, (list) => [...list.matchAll(/#\d+/g)].map((m) => `merge ${m[0]}`).join(', '));

/**
 * The person's words alone as a yes to merging #pr (issue #907): every part a known yes, plain agreement or what comes
 * next, so "Don’t merge #12", "Skip the merge of #12" and "merge #12\non Monday" are none. 'named' when the yes says the
 * number, 'unnamed' for "Merge", which counts only under a question about #pr; a yes to another pull request is neither.
 */
function wordsYes(text: string, pr: number): 'named' | 'unnamed' | null {
  let named = false, unnamed = false, other = false;
  for (const raw of partsIn(eachOf(text))) {
    const next = NEXT_TASK.exec(raw);
    // Only after a merge: "then start #13. Merge #12" may mean #13 first.
    if (next && Number(next[1]) !== pr && (named || unnamed || other)) continue;
    const part = raw.replace(BEFORE, '').replace(AFTER, '');
    if (!part) continue;
    const first = NUMBER_FIRST.exec(part);
    const m = MERGE_FORM.exec(first ? first[2]! : part);
    if (!m && !NOTE_AGREES.test(part)) return null;
    if (!m) continue;
    const number = first?.[1] ?? m[3];
    if (number === undefined) unnamed = true;
    else if (Number(number) === pr) named = true;
    else other = true;
  }
  return named ? 'named' : unnamed && !other ? 'unnamed' : null;
}
/**
 * One question's answer without what Ledung wrote around it: the picked option's key, and "Note:". Without the stored
 * pick (an answer passed on, or an older one) a short key is told by its form; "no" is none: "no — merge it".
 */
function ownWords(q: Answered & { answer: string }): string {
  const given = q.answerParts?.decisions?.[0];
  const key = given ? given.pick : /^(?:[a-z]\d?|\d{1,2})(?= — )/.exec(q.answer)?.[0];
  const words = key !== undefined && q.answer.startsWith(`${key} — `) ? q.answer.slice(key.length + 3) : q.answer;
  return words.replace(/\n\nNote: /, '\n\n');
}

/** A decision with what the person gave it: the option's words without its key, or their own. */
interface Given { d: RequestDecision; words: string; typed: boolean; yes: Yes | null }

/**
 * Whether a decision's yes is a yes to merging #pr: the yes names it, or the title does, alone and not in a condition.
 * A title with no number takes the one around it: its own issue's, or, when it is only "Merge?" or "Merge it?", the
 * request's title, issue or refs', and only with no other pull request there. "Squash and merge" may only say how.
 */
function decidesOn({ d, yes }: Given, around: string, pr: number): boolean {
  if (!yes || ASKS_HOW.test(d.title) || (yes.how && !asksToMerge(d.title))) return false;
  if (yes.named) return true;
  if (names(d.title, pr)) {
    const asked = d.title.replace(CONDITION, ' ');
    return names(asked, pr) && (yes.both || !namesAny(asked.replace(new RegExp(`#?${pr}\\b`, 'g'), ' ')));
  }
  if (namesAny(d.title)) return false;
  const only = (text: string) => names(text, pr) && !namesOtherPull(text, pr);
  return only(d.issue) || (MERGE_WHAT.test(d.title) && only(`${d.issue}\n${around}`));
}

/** Whether a decision that asks whether, when or how to merge is answered with no yes, no "now" and no method. */
const refuses = ({ d, words, yes }: Given) => !yes && !(ASKS_WHEN.test(d.title) && NOW.test(words)) && !(ASKS_HOW.test(d.title) && METHOD.test(words));

/**
 * Whether a decision holds the merge of #pr back: it asks whether or when to merge it, or may, naming no number
 * ("Merge it?", "When?"), and is refused; or the person's words there are about this merge and no yes.
 */
function holdsMerge(g: Given, pr: number): boolean {
  if (!refuses(g)) return false;
  const { title } = g.d;
  if (names(g.words, pr) || (g.typed && SAYS_MERGE.test(g.words))) return true;
  if (names(title, pr)) return ASKS_WHEN.test(title) || asksToMerge(title);
  return !namesAny(title) && (MERGE_WHAT.test(title) || ONLY_WHEN.test(title) || (ASKS_WHEN.test(title) && asksToMerge(title)));
}

/**
 * Whether the person's own parts say to merge #pr: a decision about it is answered with a yes, or their closing note
 * says "merge #12" and no decision about a merge without a number is refused; no decision holds that merge back, and a
 * note says nothing but yes. A screenshot's note is about the picture, so it never counts.
 */
function partsMerge(q: Answered, m: RequestModel, pr: number): boolean {
  const d = q.details;
  const around = [d?.title ?? q.question, d?.issue ?? '', ...(d?.refs ?? [])].join('\n');
  const given = m.decisions.map((x): Given => {
    const a = q.answerParts!.decisions?.find((y) => y.key === x.key);
    const option = x.options.find((o) => o.key === a?.pick);
    const words = (option ? option.answer.replace(`${option.key} — `, '') : a?.other ?? '').trim();
    return { d: x, words, typed: !option, yes: readYes(words, pr) };
  });
  const note = q.answerParts!.note ?? '';
  if (!agrees(note, pr) || given.some((g) => holdsMerge(g, pr))) return false;
  if (given.some((g) => decidesOn(g, around, pr))) return true;
  return !!readYes(note, pr)?.named && !given.some((g) => !namesAny(g.d.title) && asksToMerge(g.d.title) && refuses(g));
}

/** Whether the person said yes to merging #pr in this answer or typed text. Anything unclear is no yes: the merge is asked. */
export function saysYesToMerge(q: Answered, pr: number): boolean {
  if (q.answeredBy !== 'user' || q.answer === null) return false;
  if (q.typed) return wordsYes(q.answer, pr) === 'named';
  const m = partsOf(q);
  // A hold anywhere in a request's answer counts, in a title too: at worst one more tap.
  if (m) return !HOLDS_BACK.test(q.answer.replace(/\(recommended\)/i, '')) && partsMerge(q, m, pr);
  // A request's answer passed on from another question, without its parts, is no known yes: its titles are in it.
  return names(q.question, pr) && wordsYes(ownWords({ ...q, answer: q.answer }), pr) !== null;
}
