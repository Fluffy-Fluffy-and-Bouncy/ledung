// An "Accepted." on a review that asks for one pull request's merge lets that merge through (issue #192): the person
// has said yes on the review's page, so the manager's `gh pr merge N` isn't asked about again. An "Accepted." never
// says what it accepts, so everything is read from what was asked, and anything unclear is asked as before.
import { KEEP, picked } from '../shared/orders.ts';
import type { QuestionInfo } from '../shared/protocol.ts';
import { ACCEPTED, signsOff } from '../shared/questions.ts';
import { requestModel } from '../shared/requests.ts';
import { aboutMerge, namedNumbers } from './merge-record.ts';
import { ALLOW_ALWAYS, ALLOW_ALWAYS_SENSITIVE, ALLOW_ONCE } from './refusals.ts';
import type { OwnRepo } from './sensitive.ts';
import { clauses, HOLDS_BACK } from './word.ts';

/** More other numbers than this beside the pull request's, and it is not one merge's: nothing is looked up. */
const MOST_OTHERS = 5;

/** A title that asks for the merge of one numbered pull request: "Merge PR #12: …", "Merge #12?". Not "Merge PR #12's plan" or "Merge PR #12, 13 and 14". */
const TITLE_ASKS = /^\W*merge\s+(?:the\s+)?(?:(?:PR|pull request)\s+#?|#)(\d+)(?=\s*$|\s*[?:]|\s*\(#|\s+[-–—]\s)([\s\S]*)$/i;
/**
 * What no part of such a title may start with, wherever it stands ("Merge PR #12 (#7): the cart, once the check has
 * passed"): a condition, or a cleanup, whose merge has a step of its own. A part ends at any mark in PARTS. "not" and
 * "no" only before a word of time or condition: titles tell what a change does with them ("runs on Linux, not macOS").
 */
const PART_HOLDS = /^\W*(?:(?:don['’]?t|once|when|if|unless|until|after|before|but|wait|hold|later)\b|(?:not|never|no)(?:\s+(?:yet|now|today|before|until|till|unless|if|when|while|without|ready|merg\w*|this|that|it|once|after|just\s+(?:yet|now)|right\s+(?:now|away)|for\s+now|to\s+(?:be\s+)?merged?)\b|\s*$)|only\s+(?:once|when|if|after|on|the\s+(?:first|second|last)|(?:the\s+)?\w+\s+(?:half|part))\b)|^\W*(?:the\s+)?clean-?\s?up(?:\s+(?:only|of|for|after)\b|\s*#|\s*$)/i;
const PARTS = /[,;:?!.()[\]{}|/–—]|\s-+\s|--/;
/**
 * What it may not say anywhere: a day, a choice about the merge ("or keep it open"), or something to wait for. Not
 * every "when", "after" or "or", which titles have too ("told when you go away", "or fold into one line?"). So a
 * condition or choice in other words is not seen.
 */
const TITLE_HOLDS = new RegExp([
  String.raw`\b(?:later|tomorrow|tonight|next week|(?:mon|tues|wednes|thurs|fri|satur|sun)day|EXERCISED)\b`,
  String.raw`\bor\b[^,;:()]*\b(?:it|this|open|first|not|wait|hold|close|leave|rework|drop|revert)\b`,
  String.raw`\b(?:once|when|if|unless|until|after|before)\b[^,;:()]*\b(?:checks?|CI|tests?|pass(?:es|ed)?|green|approv\w+|review(?:s|ed)?|looked|agrees?|says? (?:so|yes|ok|go))\b`,
].join('|'), 'i');
/** `rest`: what follows the number. Right after it, or after the issue's in brackets, "or" and "only" are always about the merge. */
const titleHolds = (rest: string) => /^[\W\d]*(?:or|only)\b/i.test(rest) || TITLE_HOLDS.test(rest) || rest.split(PARTS).some((part) => PART_HOLDS.test(part));
/** At a run's merge step, a title with one of these, or any other question, may ask for the opposite ("Close PR #12 without merging it"). */
const STEP_TITLE_TURNS = /merg|clos|revert|abandon|drop|reject|hold|wait|instead|\bnot\b|n['’]t\b|clean-?\s?up|EXERCISED/i;
/** A ref that is only a reference: a number, another repository's or a link too. With words of its own it may set a condition. */
const PLAIN_REF = /^\W*(?:(?:issue|ticket|PR|pull request)\s*)?(?:[\w.-]+(?:\/[\w.-]+)?)?#?\d+\W*$|^https?:\/\/\S+$/i;
/** A run's person step that is the merge's: "Owner: merge?". Not "Owner: play check after the merge". */
const STEP_ASKS = /^(?:[^:]{1,40}:\s*)?merge(?:\s+(?:it|(?:the|this)\s+(?:PR|pull request)))?\s*\?*$/i;

/** Words that hold a merge back, wherever the person said them. Wide: taking a yes back costs one more tap. */
const holds = (text: string) => HOLDS_BACK.test(text) || /\b(?:not|never|nope|revert|undo)\b|n['’]t\b/i.test(text);

const CHANGES = /^(?:Sign-off: )?Changes needed:/m;
/**
 * What may stand in an Accepted's note without holding the merge back. An allow-list, as word.ts's for the Settings
 * actions: a list of holding words always misses a phrasing ("once Bo has looked"), and a missed one merges.
 */
export const NOTE_AGREES = /^(?:ok(?:ay)?|yes|great|good|nice|perfect|fine|lgtm|thanks|thank you|(?:good|nice|great) (?:job|work)|(?:(?:it|this|all) )?(?:looks|looking|works) (?:good|great|fine|well)(?: to me)?|go(?: ahead)?|do it|merge(?: it| this| the PR)?)$/i;

/** A text that names the number, however ("PR12", a `gh pr merge "12"`, a pulls/12 address too): enough to take a yes back, never to give one. */
const mentions = (text: string, pr: number | '\\d+') =>
  new RegExp(`(?:#|\\bPRs?[\\s-]*|\\bpull[\\s-]requests?[\\s-]*|pulls?/|\\bpr\\s+merge\\s(?:[^\\n;&|]*\\s)?)${pr}\\b`, 'i').test(text.replace(/\\*["'`]/g, ''));
/** Whether a text about merging names no number at all, so it may mean any. */
const mergesUnnamed = (text: string) => /\bmerg/i.test(text) && !mentions(text, '\\d+');
/** A typed message that starts by stopping, with no number: said after an Accepted, it may be about the merge. */
const STOPS = /^\W*(?:stop|wait|hold|cancel|undo|not (?:yet|now))\b/i;
const headsOf = (q: QuestionInfo) => [q.details?.title ?? q.question, ...(q.details?.refs ?? [])];
const wholeOf = (q: QuestionInfo) => `${q.question}\n${JSON.stringify(q.details)}\n${q.answer ?? ''}`;

/** A note in its parts. Only these end marks and smileys say nothing: a "?" or 👎 does, and so does any other script. */
const noteParts = (note = '') => clauses(note).flatMap((c) => c.split(/\s*,\s*/)).map((c) => c.replace(/[\s.!:;)…👍🎉🙂😀😊]+$/u, '')).filter(Boolean);
/** An "Accepted."'s note in its parts, or null for any other answer. */
function acceptedNote(answer: string): string[] | null {
  const m = /^Accepted\.(?:\s+([\s\S]+))?$/.exec(answer.trim());
  return m && noteParts(m[1]);
}
/**
 * The note under the button that says yes to one of Ledung's own questions, a call it held or that was refused, or an
 * order to keep; null for any other answer. Such a yes is no yes to a merge (issue #822), but no no either. Only the
 * button's exact label, as allowsOnce reads it: "Allow it on Monday" in the person's own words allows nothing. A
 * question in a manager's words (Confirm order, a request passed on) isn't one: the yes may be to waiting.
 */
function buttonNote(q: QuestionInfo, answer: string): string[] | null {
  const labels = q.details?.refusal ? [ALLOW_ONCE, ALLOW_ALWAYS, ALLOW_ALWAYS_SENSITIVE] : q.details?.order ? [KEEP] : [];
  const label = labels.find((l) => picked(answer, l));
  return label === undefined ? null : noteParts(answer.trim().slice(label.length).replace(/^\s*Note: /, ''));
}
/** Whether every part of a note only agrees, or says to merge #pr. */
const agrees = (note: string[], pr: number) => note.every((c) => NOTE_AGREES.test(c) || saysMerge(c, pr));
/** "merge #12" in the person's own words. */
const saysMerge = (part: string, pr: number) => /^merge (?:PR #?|#)(\d+)$/i.exec(part)?.[1] === String(pr);

/**
 * When the person last said no to merging #pr, or 0; a yes from before that is no yes any more. `forYes`: which yes.
 * One given in words (`words`) is taken back by a sign-off that names #pr, or whose answer does, and says "Changes
 * needed" or holds back. An Accepted (`accepted`) by anything later that names #pr anywhere, the question's whole text
 * and the answer included: a list of holding words would miss "On Monday". Ledung's own questions count too: a Deny on
 * this merge, an order about it dropped. Only another sign-off's Accepted, or the yes to one of Ledung's own questions
 * (buttonNote), leaves it be, alone or with a note that only agrees; a yes to a question lets the merge through by itself
 * (mergeAnswered). So does what they typed on this computer or the phone (`typed`), when it has the number, bare too
 * ("leave 12 until Monday"). A question or a message about merging that names no number may mean this one: it counts
 * unless the words plainly agree. At worst the merge is asked.
 */
export function heldBackAt(forYes: 'words' | 'accepted', answers: QuestionInfo[], pr: number, typed: { text: string; at: number }[] = []): number {
  const bare = new RegExp(`\\b${pr}\\b`);
  const isNo = (q: QuestionInfo, answer: string) => {
    if (forYes === 'words') return signsOff(q.details) && [...headsOf(q), answer].some((t) => mentions(t, pr)) && (CHANGES.test(answer) || holds(answer));
    const whole = wholeOf(q);
    if (!mentions(whole, pr) && !bare.test(`${q.question}\n${answer}`) && !mergesUnnamed(whole)) return false;
    const note = buttonNote(q, answer) ?? (signsOff(q.details) ? acceptedNote(answer) : null);
    return !note || !agrees(note, pr);
  };
  const nos = answers.filter((q) => q.answeredBy === 'user' && q.answer !== null && isNo(q, q.answer));
  const lines = typed.filter(({ text }) => mentions(text, pr) || bare.test(text) || text.split('\n').some((l) => /\bmerg/i.test(l) && holds(l))
    || (STOPS.test(text) && !mentions(text, '\\d+')) || (mergesUnnamed(text) && !agrees(noteParts(text), pr)));
  return Math.max(0, ...nos.map((q) => q.answeredAt ?? 0), ...lines.map((m) => m.at));
}

/** Whether the review asks for this pull request's merge: its title says so, or it is a run's merge step. */
function asksMerge(q: QuestionInfo, pr: number): boolean {
  const d = q.details!;
  if (aboutMerge(q, true) !== 'merge') return false;
  if (d.refs?.some((r) => !PLAIN_REF.test(r))) return false;
  const title = d.title ?? '';
  const titled = TITLE_ASKS.exec(title);
  if (titled) return Number(titled[1]) === pr && !titleHolds(titled[2]!);
  // Ledung's own late card names no pull request, only the run's ticket: a write-up by its coordinator does.
  return !!d.run?.writeUp && STEP_ASKS.test(d.run.blockTitle.trim()) && !titleHolds(d.run.blockTitle) && !turns(title);
}
/** Whether a title that doesn't plainly ask for the merge may ask for the opposite, or for a merge on a condition. */
const turns = (title: string) => STEP_TITLE_TURNS.test(title) || /\?\W*$/.test(title) || titleHolds(title);

/**
 * The review whose "Accepted." lets #pr be merged, or null. `reviews`: the manager's sign-offs, answered after the last
 * no (heldBackAt), newest first; the newest that asks for #pr's merge, or may set a condition on it, decides. The title
 * and refs must name #pr alone, all of the title counted, and a ref holds no other words: no other pull request (`isPull` asks GitHub about each other number, which is mostly the issue's;
 * it throws when it can't say), and nothing that may be another repository's. The sign-off must be all that was asked:
 * a decision or a screenshot beside it may hold the merge back in words Ledung can't read. On any other review of #pr
 * only the person's own "merge #12" in the note counts.
 */
export async function acceptedMergeReview(reviews: QuestionInfo[], pr: number, own: OwnRepo, isPull: (n: number) => Promise<boolean>): Promise<QuestionInfo | null> {
  for (const q of reviews) {
    if (!signsOff(q.details) || q.answer === null || !mentions(wholeOf(q), pr)) continue;
    const note = acceptedNote(q.answer);
    const names = !!aboutMerge(q, true) && headsOf(q).some((t) => mentions(t, pr));
    if (!names || (!asksMerge(q, pr) && !note?.some((c) => saysMerge(c, pr)))) {
      const title = headsOf(q)[0]!;
      // Accepted later, "Merge PR #12: not before Monday" changes what an older plain Accepted said yes to. Another pull request's merge doesn't.
      if (turns(title) && (mentions(title, pr) || !TITLE_ASKS.test(title))) return null;
      continue;
    }
    if (requestModel(q).parts !== 1 || !note || !agrees(note, pr)) return null;
    const named = headsOf(q).map((t) => namedNumbers(t, own));
    if (named.some((x) => x.elsewhere.length || x.perhaps.length)) return null;
    const pulls = named.flatMap((x) => x.pulls);
    const others = [...new Set([...pulls, ...named.flatMap((x) => x.bare)])].filter((n) => n !== pr);
    if (others.length > MOST_OTHERS || others.some((n) => pulls.includes(n))) return null;
    try {
      return (await Promise.all(others.map(isPull))).some(Boolean) ? null : q;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Whether an open review asks for #pr's merge (issue #210): exactly when a plain "Accepted." on it would let that merge
 * through, so what an away merge settles and what an answer allows are read by one rule.
 */
export async function reviewAsksMerge(q: QuestionInfo, pr: number, own: OwnRepo, isPull: (n: number) => Promise<boolean>): Promise<boolean> {
  if (q.status !== 'open') return false;
  const accepted: QuestionInfo = { ...q, status: 'answered', answer: ACCEPTED, answeredBy: 'user' };
  return (await acceptedMergeReview([accepted], pr, own, isPull)) !== null;
}
