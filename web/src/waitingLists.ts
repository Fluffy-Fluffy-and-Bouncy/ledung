// Waiting for you's lists: what waits for the user, sorted by tier, and the recently answered. A question
// a manager is handling is in neither (issue #96) but still opens on its own. Pure, so it can be tested.
import type { QuestionInfo } from '../../src/shared/protocol.ts';
import type { OrderInfo } from '../../src/shared/orders.ts';
import { waitingFirst } from '../../src/shared/waiting.ts';
import { deskCompare, deskQuestion, HISTORY_DAYS, HISTORY_PER_PROJECT, tierOf, type DeskQuestion } from '../../src/shared/questions.ts';

/** The part of `localStorage` used here, so tests can pass their own. */
export type FilterStore = Pick<Storage, 'getItem' | 'setItem'>;

/** One project or all (all but the hidden ones); kept in the browser like the page's other view settings. */
export interface Filter { mode: 'one' | 'all'; one: string; hidden: string[] }
const FILTER_KEY = 'ledung.waitingFilter';

export function readFilter(store: FilterStore): Filter {
  try {
    const f = JSON.parse(store.getItem(FILTER_KEY) ?? 'null');
    if (f && (f.mode === 'one' || f.mode === 'all')) return { mode: f.mode, one: String(f.one ?? ''), hidden: Array.isArray(f.hidden) ? f.hidden.map(String) : [] };
  } catch { /* unreadable: the default */ }
  return { mode: 'all', one: '', hidden: [] };
}

export function writeFilter(store: FilterStore, f: Filter): void {
  try { store.setItem(FILTER_KEY, JSON.stringify(f)); } catch { /* private mode: kept for this visit only */ }
}

// The filter's chips (issue #522; Simon, 2026-12-01, picked A): a choice of one, All the first chip. A click on a
// project shows it alone, a click on All every project not hidden; hiding is only in the Hide… menu, never a click on
// a name ("If it's set to 'all projects' and I click on a project, I expect it to select only that project").

/** Whether the filter shows a project's items. */
export const filterShows = (f: Filter, project: string): boolean => (f.mode === 'all' ? !f.hidden.includes(project) : project === f.one);

/** A click on a project's chip: that project alone, the hidden list as it was. On the lit chip it changes nothing. */
export const showOnly = (f: Filter, project: string): Filter => ({ ...f, mode: 'one', one: project });

/** A tick in the Hide… menu: shown in All or not. What is shown alone stays shown. */
export const toggleHidden = (f: Filter, project: string): Filter =>
  ({ ...f, hidden: f.hidden.includes(project) ? f.hidden.filter((p) => p !== project) : [...f.hidden, project] });

/**
 * A kept "one project" whose project is gone (removed, or never there in this browser) shows All instead, so the view
 * is never empty with no chip lit. Not written back: the project may only not have loaded yet.
 */
export const usableFilter = (f: Filter, projects: string[]): Filter =>
  (f.mode === 'one' && !projects.includes(f.one) ? { ...f, mode: 'all' } : f);

/** Key A: All, or back to the last project shown alone (the first one when there is none). */
export const switchAll = (f: Filter, projects: string[]): Filter =>
  (f.mode === 'one' ? { ...f, mode: 'all' } : { ...f, mode: 'one', one: projects.includes(f.one) ? f.one : projects[0] ?? '' });

/** Key P: the next project alone, after the one shown (the first from All with none kept). */
export const nextProject = (f: Filter, projects: string[]): Filter =>
  (projects.length ? { ...f, mode: 'one', one: projects[(projects.indexOf(f.one) + 1) % projects.length]! } : f);

/** A renamed project (issue #116) keeps its place in this browser's filter: shown alone, or hidden. */
export function renameInFilter(store: FilterStore, from: string, to: string): void {
  const f = readFilter(store);
  if (f.one !== from && !f.hidden.includes(from)) return;
  writeFilter(store, { mode: f.mode, one: f.one === from ? to : f.one, hidden: f.hidden.map((p) => (p === from ? to : p)) });
}

export interface Item { q: QuestionInfo; v: DeskQuestion; project: string; tier: string | null }

/** Its place ahead of the tiers (waitingFirst), the same as the managers' waiting_for_you (issue #338). */
const first = (i: Item) => waitingFirst(i.q);

/**
 * Waiting for you history (issue #306), from the closed questions newest first: per project the last 100 answered
 * (and as many withdrawn), and every one of the last 30 days besides, as Ledung sends them (questionHistory). It was
 * the newest 30 of all projects together, of the 50 Ledung sent.
 */
function history(closed: Item[], now: number): Item[] {
  const since = now - HISTORY_DAYS * 24 * 60 * 60 * 1000;
  const seen = new Map<string, number>();
  return closed.filter((i) => {
    const key = `${i.project}\n${i.q.status === 'answered'}`;
    const place = (seen.get(key) ?? 0) + 1;
    seen.set(key, place);
    return place <= HISTORY_PER_PROJECT || (i.q.answeredAt ?? i.q.askedAt) >= since;
  });
}

/**
 * History read when Waiting for you opens (issue #306), added to the questions the page has: a question it has already
 * (whole from the page load, or newer from the live connection) is never replaced by its light history entry.
 */
export function withHistory(have: Record<number, QuestionInfo>, history: QuestionInfo[]): Record<number, QuestionInfo> {
  const out = { ...have };
  for (const q of history) if (!out[q.id]) out[q.id] = q;
  return out;
}

/** The question an opened page shows: the whole one once read, for a light history entry; else as it is. */
export function opened(item: Item, whole: QuestionInfo | null): Item {
  if (!item.q.light || !whole || whole.id !== item.q.id) return item;
  return { ...item, q: whole, v: deskQuestion(whole) };
}

export function waitingLists(
  questions: QuestionInfo[],
  projectOf: (sessionId: string) => string,
  tiersOf: (project: string) => string[],
  shown: (project: string) => boolean,
  visibleTiers: string[],
  now = Date.now(),
) {
  const items: Item[] = questions.map((q) => {
    const v = deskQuestion(q);
    const project = projectOf(q.sessionId);
    return { q, v, project, tier: tierOf(v.tier, tiersOf(project)) };
  });
  const order = deskCompare(visibleTiers);
  const forYou = items.filter((i) => i.q.status === 'open' && i.q.addressedTo === 'user' && shown(i.project))
    // An order's keep-it question at the end of away first (issue #105), then a proposed order to confirm, then a call the auto mode classifier refused
    // (issue #104), whatever their tier: the page shows them in that order, so the keys' numbers agree.
    .sort((a, b) => first(b) - first(a)
      || order({ tier: a.tier, rank: a.v.rank, askedAt: a.q.askedAt }, { tier: b.tier, rank: b.v.rank, askedAt: b.q.askedAt }));
  const done = history(items.filter((i) => i.q.status !== 'open' && shown(i.project))
    .sort((a, b) => (b.q.answeredAt ?? b.q.askedAt) - (a.q.answeredAt ?? a.q.askedAt) || b.q.id - a.q.id), now);
  // A question a manager is handling is in no list; it opens alone, e.g. from a manager's question about it.
  const listFor = (i: Item) => (i.q.status !== 'open' ? done : i.q.addressedTo === 'user' ? forYou : [i]);
  return { items, forYou, done, listFor };
}

/** A refused call's question from before issue #548 older than this is "possibly no longer needed". */
export const STALE_REFUSAL_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a question about a call the classifier refused is possibly no longer needed (issue #548): its session has
 * ended, or started a later turn since it was asked (Ledung marks it moved on), or it was asked at the refusal, before
 * #548, more than a day ago. A call away mode held or Ledung asked instead of a prompt (#262, #308) never ran, so it
 * is never counted stale. Nor, for an ended session, one it needs to go on (asked for it, said it was stuck, ended its
 * turn on it, or a change by hand): a session ended by Ledung's closing or a crash keeps those open for when it
 * resumes, and Dismiss these must not close them (review of PR #549, finding 1).
 */
export function staleRefusal(q: QuestionInfo, sessionEnded: boolean, now = Date.now()): boolean {
  const r = q.details?.refusal;
  if (!r || r.held || q.status !== 'open') return false;
  const needed = r.asked === 'session' || r.asked === 'said-blocked' || r.asked === 'turn-ended' || r.asked === 'retried';
  return (sessionEnded && !needed) || !!r.movedOn || (!r.asked && now - q.askedAt > STALE_REFUSAL_MS);
}

/**
 * The refused calls' part of the queue (issue #548): the current ones grouped by session, in the order their first one
 * came, and the stale ones apart. `order` is every open question in the order the page shows them, for the keys.
 */
export function refusalQueue(forYou: Item[], stale: (i: Item) => boolean): { groups: Item[][]; stale: Item[]; order: Item[] } {
  const refused = forYou.filter((i) => i.q.details?.refusal);
  const old = refused.filter(stale);
  const bySession = new Map<string, Item[]>();
  for (const i of refused) {
    if (old.includes(i)) continue;
    const group = bySession.get(i.q.sessionId);
    if (group) group.push(i);
    else bySession.set(i.q.sessionId, [i]);
  }
  const groups = [...bySession.values()];
  const others = forYou.filter((i) => !i.q.details?.refusal);
  const orders = others.filter((i) => i.q.details?.order);
  const rest = others.filter((i) => !i.q.details?.order);
  return { groups, stale: old, order: [...orders, ...groups.flat(), ...rest, ...old] };
}

/**
 * The orders on the page (issue #832; Martin, 2026-12-24, Ledung question #3161 "a"): a refused one, or one that waits
 * on the person's word, is a card at the top; one in force needs nothing from them and goes in the folded line at the
 * bottom; one done or dropped is in neither.
 */
export function orderLists(orders: OrderInfo[], shown: (project: string) => boolean): { needYou: OrderInfo[]; inForce: OrderInfo[] } {
  const here = orders.filter((o) => shown(o.project));
  return {
    needYou: here.filter((o) => o.status === 'refused' || o.status === 'waiting'),
    inForce: here.filter((o) => o.status === 'open'),
  };
}

/** The folded line's words. */
export const ordersInForceText = (n: number): string => `${n} ${n === 1 ? 'order' : 'orders'} in force`;
