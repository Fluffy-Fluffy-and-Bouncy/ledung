// "Waiting for you" as a question desk (issue #59), modelled on the Master Question Desk in Ledung's look:
// a queue grouped by what each answer unblocks (the tier), one question per page answered from the
// keyboard, and a filter of project chips, All first (issue #522). Permission prompts head the queue and the recently answered
// questions follow. What a manager is handling is not listed: the manager handles it (issue #96). Answers
// take the same path as the chat's question card.
import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { CHATS, projectLabel, type ChatsInfo, type LinkPairingInfo, type NewComputerInfo, type PermissionInfo, type ProjectInfo, type QuestionInfo, type SessionInfo } from '../../../src/shared/protocol.ts';
import { askedOrders, disagree, evidenceFiles, mergeTiers } from '../../../src/shared/questions.ts';
import { findTickets } from '../../../src/shared/tickets.ts';
import { api } from '../api.ts';
import { conversationOf } from '../conversation.ts';
import { filterShows, nextProject, opened, orderLists, ordersInForceText, readFilter, refusalQueue, showOnly, staleRefusal, switchAll, toggleHidden, usableFilter, waitingLists, writeFilter, type Filter, type Item } from '../waitingLists.ts';
import { pictureChip } from '../pictureCount.ts';
import { focusFilter, showAll, withManager, type Aside, type WaitingFocus } from '../waitingFocus.ts';
import { nameTint, questionLabel, withChatsColour } from '../nameTint.ts';
import { Markdown } from './Markdown.tsx';
import { formatTime } from './MessageList.tsx';
import { ExplainedText } from './Explanation.tsx';
import { PermissionCard } from './PermissionCard.tsx';
import { RefersTo } from './RefersTo.tsx';
import { ReviewAnswer, ReviewSections } from './ReviewView.tsx';
import { EvidenceBlock, MEDIA_OR_LOG, evidenceImages } from './EvidenceBlock.tsx';
import { OptionsDesk } from './OptionsDesk.tsx';
import { RequestPage, toAnswerChip } from './RequestPage.tsx';
import { SideChat } from './SideChat.tsx';
import { isRequest } from '../../../src/shared/requests.ts';
import { usePlainTyping } from '../usePlainTyping.ts';
import { Withdraw } from './Withdraw.tsx';
import { RunLine } from './FlowRuns.tsx';
import { indexSessions } from '../sessionTree.ts';

const FlowProposalView = lazy(() => import('./FlowProposal.tsx'));
import { NewComputerCard } from './RelaySettings.tsx';
import { LinkPairingCard } from './LinkPairingCard.tsx';
import { OrderCard, OrderCommands } from './OrderCards.tsx';
import { confirmAnswer, confirmedPlaces, type OrderInfo } from '../../../src/shared/orders.ts';
import { plainColours } from '../../../src/shared/chat-colours.ts';

export { waitingCount } from '../../../src/shared/waiting.ts';

const TIER_COLORS = ['var(--s2)', 'var(--s4)', 'var(--s1)', 'var(--s7)', 'var(--s5)', 'var(--s3)'];
const NO_TIER_COLOR = 'var(--s-other)';

export function WaitingView(props: {
  questions: QuestionInfo[];
  permissions: PermissionInfo[];
  sessions: SessionInfo[];
  projects: ProjectInfo[];
  /** For the chats' name colour (issue #222). */
  chats: ChatsInfo | null;
  userName: string;
  /** The open question, or null for the queue. */
  questionId: number | null;
  onOpenQuestion: (id: number | null) => void;
  onOpenSession: (id: string) => void;
  /** The question in the conversation of the manager who owns it (issue #61), or in this session's (issue #368). */
  onGoToConversation: (id: number, sessionId?: string) => void;
  /** A session's conversation at one of its messages: an attached reply's link (issue #369). */
  onGoToMessage?: (sessionId: string, messageId: number) => void;
  onClose: () => void;
  /** A phone's "← List" (issue #692): the session list, which a phone shows in place of the sidebar. */
  onList?: () => void;
  /** A question with screenshots answered or withdrawn: back to the view it was opened from (issue #92). */
  onLeaveShots: () => void;
  sidebarHidden: boolean;
  onToggleSidebar: () => void;
  /** Computers that joined the relay and wait for the admin's Approve (issue #237): no project, so never filtered. */
  newComputers: NewComputerInfo[];
  /** Pairings linked computers asked for (issue #273). */
  linkPairings: LinkPairingInfo[];
  /** The page came through the relay (issue #412): a new computer's card says where to approve it instead. */
  throughPublicName?: boolean;
  /** Orders on record (issue #105), each with Cancel: those that need the person first, those in force folded last (issue #832). */
  orders: OrderInfo[];
  /** Reads Waiting for you history (issue #306), when the view opens. */
  onLoadHistory?: () => Promise<void>;
  run: (action: () => Promise<unknown>) => Promise<void>;
  /** A sidebar badge's project, shown for this visit without changing the kept filter (issue #322). */
  focus?: WaitingFocus | null;
  /** Leaves the badge's project: the filter controls, or Show all, were used. */
  onClearFocus?: () => void;
}) {
  const [saved, setFilterState] = useState(() => readFilter(localStorage));
  const keepFilter = (f: Filter) => {
    setFilterState(f);
    writeFilter(localStorage, f);
  };
  const setFilter = (f: Filter) => {
    props.onClearFocus?.();
    keepFilter(f);
  };

  // Each card looks its session up in one index of the list, not by scanning it (issue #235).
  const byId = useMemo(() => indexSessions(props.sessions).byId, [props.sessions]);
  const sessionOf = (id: string) => byId.get(id);
  const titleOf = (id: string) => sessionOf(id)?.title ?? 'unknown';
  const nameOf = (id: string) => { const s = sessionOf(id); return s?.role === 'manager' ? `Manager "${s.title}"` : s?.title ?? 'Unknown session'; };
  const projectOf = (sessionId: string) => sessionOf(sessionId)?.project ?? '';
  const settingsOf = (name: string) => props.projects.find((p) => p.name === name);
  // Each question in the colour of whoever asked it (issue #135), as the message box is in the colour of whom you write to (#133).
  const tintOf = (sessionId: string) => nameTint(sessionOf(sessionId), withChatsColour(props.projects, props.chats));
  // Chats (issue #211) are filtered like a project, once there is one.
  const projectNames = [...props.projects.map((p) => p.name), ...(props.sessions.some((s) => s.project === CHATS) ? [CHATS] : [])];
  const filter = focusFilter(usableFilter(saved, projectNames), props.focus ?? null);
  const shown = (p: string) => filterShows(filter, p);

  // Tier colours follow every project's tiers, so a tier keeps its colour whatever the filter shows.
  const allTiers = mergeTiers(props.projects.map((p) => p.questionTiers));
  const tierColor = (t: string | null) => (t === null ? NO_TIER_COLOR : TIER_COLORS[allTiers.indexOf(t) % TIER_COLORS.length] ?? NO_TIER_COLOR);
  const visibleTiers = mergeTiers(props.projects.filter((p) => shown(p.name)).map((p) => p.questionTiers));

  const { items, forYou, done, listFor } = waitingLists(props.questions, projectOf, (p) => settingsOf(p)?.questionTiers ?? [], shown, visibleTiers);
  const permsForYou = props.permissions.filter((p) => p.status === 'pending' && p.addressedTo === 'user' && shown(projectOf(p.sessionId))).sort((a, b) => a.at - b.at);
  const waitingIn = (name: string) =>
    items.filter((i) => i.q.status === 'open' && i.q.addressedTo === 'user' && i.project === name).length +
    props.permissions.filter((p) => p.status === 'pending' && p.addressedTo === 'user' && projectOf(p.sessionId) === name).length;

  // History is read when the view opens (issue #306); a light entry opened is read whole before it is shown.
  useEffect(() => { props.onLoadHistory?.().catch(() => {}); }, []);
  const found = props.questionId === null ? null : items.find((i) => i.q.id === props.questionId) ?? null;
  const whole = useWholeQuestion(found?.q ?? null);
  const current = found && opened(found, whole);

  const header = (sub: ReactNode, controls: ReactNode, conv?: QuestionInfo) => (
    <header className="desk-head">
      <button className="icon sidebar-toggle" title={`${props.sidebarHidden ? 'Show' : 'Hide'} the sidebar (S)`} aria-label={`${props.sidebarHidden ? 'Show' : 'Hide'} the sidebar`} aria-pressed={props.sidebarHidden} onClick={props.onToggleSidebar}>
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2" /><path d="M6 2.5v11" /></svg>
      </button>
      {/* A question's header is one row on a phone (issue #692, Martin's mockup on Ledung question #2641): "← List",
          the arrows round "N of M waiting", then the conversation and Close. This button only shows there; the CSS
          finds a question's header by it, and App hides its own "← List" bar under such a header. */}
      {conv && props.onList && <button className="head-to-list" onClick={props.onList}>← List</button>}
      <div className="head-main">
        <div className="head-text"><h2>Waiting for you</h2><div className="muted">{sub}</div></div>
        <div className="head-controls">{controls}</div>
      </div>
      {conv && (
        <button className="small conv" title={`Go to conversation (C): ${nameOf(conversationOf(conv))}`} onClick={() => props.onGoToConversation(conv.id)}>
          <ConvIcon /><span className="conv-text">Go to conversation</span>
        </button>
      )}
      <button className="icon" title="Close: back to the view before" aria-label="Close" onClick={props.onClose}>
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" /></svg>
      </button>
    </header>
  );

  // A session gone from the list, or ended, has moved on for good (issue #548).
  const endedOf = (sessionId: string) => { const s = sessionOf(sessionId); return !s || s.status === 'ended'; };
  const ctx: DeskContext = { props, nameOf, titleOf, projectOf, tierColor, tintOf, settingsOf, header, endedOf };

  if (props.questionId !== null) {
    // Not here, or a history entry still being read whole (issue #306).
    if (!current || current.q.light) {
      return (
        <div className="waiting-view desk-view">
          {header('', <button onClick={() => props.onOpenQuestion(null)}>← Queue</button>)}
          <div className="desk"><div className="desk-body"><div className="empty-box">{current
            ? `Loading question #${current.q.id}…`
            : `Question #${props.questionId} is not here: it may be older than the recent ones Ledung keeps in view.`}</div></div></div>
        </div>
      );
    }
    const list = listFor(current);
    const after = (id: number) => {
      // After an answer, the next open question: the next in the same list, else the first one waiting for you.
      const rest = list.filter((i) => i.q.id !== id && i.q.status === 'open');
      const next = rest[Math.max(0, list.findIndex((i) => i.q.id === id))] ?? forYou.find((i) => i.q.id !== id);
      props.onOpenQuestion(next ? next.q.id : null);
    };
    // One page for every question, review and request (issue #502, D2: Simon approved it on 2026-11-24 after trying
    // the preview). Ledung's own questions carry permissions and keep their own cards (design section 1, "Still
    // alone"): a permission question, an order, a refused call, and a proposed workflow change with its diagrams.
    const d = current.q.details;
    if (current.q.aboutRequest || d?.refusal || d?.order || askedOrders(d)) return <QuestionPage key={current.q.id} ctx={ctx} item={current} list={list} onAnswered={after} />;
    if (d?.flowProposal !== undefined && !isRequest(current.q)) return <ReviewPage key={current.q.id} ctx={ctx} item={current} list={list} onAnswered={after} />;
    // Sending a screenshot question leaves it for the view it was opened from, not the next question (Martin, issue #92).
    const shotsOnly = !!current.q.shots && !isRequest(current.q);
    return <RequestPage key={current.q.id} ctx={ctx} item={current} list={list} onAnswered={shotsOnly ? () => props.onLeaveShots() : after} />;
  }

  return (
    <Queue
      ctx={ctx}
      filter={filter}
      setFilter={setFilter}
      projectNames={projectNames}
      waitingIn={waitingIn}
      forYou={forYou}
      done={done}
      permsForYou={permsForYou}
      tiers={visibleTiers}
      focus={props.focus ?? null}
      withManager={props.focus ? withManager(props.focus, props.questions, props.permissions, projectOf) : []}
      onShowAll={() => setFilter(showAll(saved))}
      // The Hide… menu changes only what All shows: a badge's project (issue #322) stays shown for its visit.
      onToggleHidden={(name) => keepFilter(toggleHidden(saved, name))}
    />
  );
}

/**
 * A light history entry (issue #306) read whole once it is opened; null while it comes and for a whole question. A
 * failed read gives the light one back marked whole, so the page shows what it has rather than waiting.
 */
function useWholeQuestion(q: QuestionInfo | null): QuestionInfo | null {
  const [whole, setWhole] = useState<QuestionInfo | null>(null);
  const id = q?.light ? q.id : null;
  useEffect(() => {
    if (id === null) return;
    let live = true;
    api.question(id).then((full) => { if (live) setWhole(full); }, () => { if (live && q) setWhole({ ...q, light: false }); });
    return () => { live = false; };
  }, [id]);
  return whole;
}

export interface DeskContext {
  props: Parameters<typeof WaitingView>[0];
  nameOf: (sessionId: string) => string;
  titleOf: (sessionId: string) => string;
  projectOf: (sessionId: string) => string;
  tierColor: (t: string | null) => string;
  tintOf: (sessionId: string) => CSSProperties | undefined;
  settingsOf: (project: string) => ProjectInfo | undefined;
  header: (sub: ReactNode, controls: ReactNode, conv?: QuestionInfo) => ReactNode;
  /** Whether a session has ended (or is no longer known): its refused calls are possibly no longer needed (issue #548). */
  endedOf: (sessionId: string) => boolean;
}

const ConvIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" /></svg>
);

/** Keys pressed outside a text box (or Escape anywhere), while the view is open. */
function useKeys(handler: (e: KeyboardEvent, inText: boolean) => void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      const inText = !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.tagName === 'SELECT');
      ref.current(e, inText);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}

const firstLine = (text: string) => text.trim().split('\n')[0] ?? '';
// The colour notation as its marker and words, `✓ merged` (issue #537).
const excerpt = (text: string) => plainColours(text).replace(/\*\*|`|^#+\s*/gm, '').replace(/\s+/g, ' ').trim().slice(0, 180);

function Queue(p: {
  ctx: DeskContext;
  filter: Filter;
  setFilter: (f: Filter) => void;
  projectNames: string[];
  waitingIn: (name: string) => number;
  forYou: Item[];
  done: Item[];
  permsForYou: PermissionInfo[];
  tiers: string[];
  focus: WaitingFocus | null;
  withManager: Aside[];
  onShowAll: () => void;
  onToggleHidden: (project: string) => void;
}) {
  const { props, nameOf, titleOf, projectOf, tierColor, tintOf, header, endedOf } = p.ctx;
  const { filter, setFilter } = p;
  // Refused calls (issue #548): several from one session as one card, and those whose session moved on apart, with
  // Dismiss. `order` is every open question as shown, so the keys' numbers agree with the places.
  const rq = refusalQueue(p.forYou, (i) => staleRefusal(i.q, endedOf(i.q.sessionId)));
  const ordered = rq.order;
  const [hideMenu, setHideMenu] = useState(false);
  const chipRow = useRef<HTMLDivElement>(null);
  const hideButton = useRef<HTMLButtonElement>(null);
  const hideBox = useRef<HTMLDivElement>(null);
  // The Hide… menu closes on a click or tap outside it, and on Escape before the view hears it (which would close the view).
  useEffect(() => {
    if (!hideMenu) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!hideBox.current?.contains(t) && !hideButton.current?.contains(t)) setHideMenu(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setHideMenu(false);
      hideButton.current?.focus();
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [hideMenu]);
  // On a phone the chips are one row that scrolls sideways (issue #522, P1): the lit chip is scrolled into view.
  const lit = filter.mode === 'all' ? '' : filter.one;
  useEffect(() => {
    const row = chipRow.current;
    const chip = row?.querySelector<HTMLElement>('.proj.on');
    if (!row || !chip || row.scrollWidth <= row.clientWidth) return;
    const left = chip.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft;
    if (left < row.scrollLeft || left + chip.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollLeft = Math.max(0, left - 40);
  }, [lit]);
  // The row fades at an edge with more chips past it, so it is clear a swipe shows more; set on the element, not in state.
  const edges = () => {
    const row = chipRow.current;
    if (!row) return;
    const more = row.scrollWidth - row.clientWidth;
    row.classList.toggle('more-left', more > 1 && row.scrollLeft > 1);
    row.classList.toggle('more-right', more > 1 && row.scrollLeft < more - 1);
  };
  useEffect(edges);
  useEffect(() => {
    const row = chipRow.current;
    if (!row || typeof ResizeObserver !== 'function') return;
    const watch = new ResizeObserver(edges);
    watch.observe(row);
    return () => watch.disconnect();
  }, []);

  useKeys((e, inText) => {
    if (e.key === 'Escape') {
      if (inText) (document.activeElement as HTMLElement).blur(); else props.onClose();
      return;
    }
    if (inText || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 's') props.onToggleSidebar();
    else if (e.key === 'Enter' && ordered[0] && document.activeElement?.tagName !== 'BUTTON' && document.activeElement?.tagName !== 'A' && document.activeElement?.tagName !== 'SUMMARY') {
      e.preventDefault();
      props.onOpenQuestion(ordered[0].q.id);
    } else if (/^[1-9]$/.test(e.key) && ordered[Number(e.key) - 1]) props.onOpenQuestion(ordered[Number(e.key) - 1]!.q.id);
    else if (k === 'a') setFilter(switchAll(filter, p.projectNames));
    else if (k === 'p') setFilter(nextProject(filter, p.projectNames));
  });

  const waiting = p.forYou.length + p.permsForYou.length + props.newComputers.length + props.linkPairings.length;
  // A session's badge (issue #322): its first item in the order shown is selected and takes the keyboard focus.
  const firstOfFocus = (() => {
    const mine = new Set(p.focus?.sessions ?? []);
    if (!mine.size) return null;
    const qs = (list: Item[]) => list.map((i) => ({ key: `q:${i.q.id}`, sessionId: i.q.sessionId }));
    const special = (i: Item) => i.q.details?.refusal || i.q.details?.order;
    const order = [
      ...qs(p.forYou.filter((i) => i.q.details?.order && !i.q.details.order.confirm)),
      ...qs(p.forYou.filter((i) => i.q.details?.order?.confirm)),
      ...qs(rq.groups.flat()),
      ...p.permsForYou.map((perm) => ({ key: `p:${perm.id}`, sessionId: perm.sessionId })),
      ...[...p.tiers, null].flatMap((t) => qs(p.forYou.filter((i) => i.tier === t && !special(i)))),
      ...qs(rq.stale),
    ];
    return order.find((o) => mine.has(o.sessionId))?.key ?? null;
  })();
  // The clicked row's own items, when the project has more, so the badge's count can be found in the view (Done looks like 7).
  const fromRow = (() => {
    const mine = new Set(p.focus?.sessions ?? []);
    return p.forYou.filter((i) => mine.has(i.q.sessionId)).length + p.permsForYou.filter((x) => mine.has(x.sessionId)).length;
  })();
  const focusedFor = useRef<WaitingFocus | null>(null);
  useEffect(() => {
    if (!p.focus || focusedFor.current === p.focus || !firstOfFocus) return;
    focusedFor.current = p.focus;
    const el = document.querySelector<HTMLElement>('.desk-body .focus-first');
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: 'nearest' });
  }, [p.focus, firstOfFocus]);
  const answered = p.done.filter((i) => i.q.status === 'answered').length;
  const row = (i: Item, place: number | null) => {
    const { q, v } = i;
    const isDone = q.status !== 'open';
    // The asker's colour, answered or not: the place mark and the pill say it is answered or withdrawn (issue #135).
    const tint = tintOf(q.sessionId);
    // Every card with pictures, a review's or a request's image evidence too (Martin, issue #535).
    const pictures = pictureChip(q);
    return (
      <div key={q.id} className="qrow-wrap">
        <button className={`qrow name-tinted${tint ? ' tinted' : ''}${isDone ? ' done' : ''}${firstOfFocus === `q:${q.id}` && !isDone ? ' focus-first' : ''}`} style={tint} onClick={() => props.onOpenQuestion(q.id)}>
          <span className="border-label">{questionLabel(i.tier, i.project)}</span>
          <span className="place">{isDone ? (q.status === 'answered' ? '✓' : '–') : place ?? '·'}</span>
          <span className="t">{plainColours(v.title)}{disagree(v.opinions) && !isDone && <> <span className="split">They disagree</span></>}</span>
          {isDone
            ? q.status === 'answered'
              ? <span className="pill">{q.answeredBy === 'user' ? 'You' : 'Manager'} · {formatTime(q.answeredAt ?? q.askedAt)}</span>
              : <span className="pill grey">Withdrawn</span>
            : <span className="when">{formatTime(q.askedAt)}</span>}
          <span className="meta">
            <span>#{q.id}</span><span>{nameOf(q.sessionId)}</span>
            {q.aboutQuestion !== null && <span>· about #{q.aboutQuestion}</span>}
            {!v.structured && <span className="chip">plain</span>}
            {v.review && <span className="chip review-chip">Review</span>}
            {pictures && <span className="chip shot-chip">{pictures}</span>}
            {toAnswerChip(q) && <span className="chip to-answer-chip">{toAnswerChip(q)}</span>}
          </span>
          {/* A review's excerpt is the first line of what we were solving (docs/steps/pr-review.md). */}
          <span className="excerpt">{isDone ? (q.status === 'answered' ? excerpt(q.answer ?? '') : q.withdrawnReason ?? '') : excerpt(v.review ? firstLine(v.review.solving) : v.issue)}</span>
        </button>
        <button className="icon conv-row" title={`Go to conversation: ${nameOf(conversationOf(q))}`} aria-label={`Go to conversation of question #${q.id}`} onClick={() => props.onGoToConversation(q.id)}>
          <ConvIcon />
        </button>
      </div>
    );
  };
  const permission = (perm: PermissionInfo) => (
    <div key={perm.id} className={`waiting-permission${firstOfFocus === `p:${perm.id}` ? ' focus-first' : ''}`} tabIndex={firstOfFocus === `p:${perm.id}` ? -1 : undefined}>
      <div className="waiting-from">
        <button className="link" onClick={() => props.onOpenSession(perm.sessionId)}>{titleOf(perm.sessionId)}</button>
        <span className="muted"> ({projectLabel(projectOf(perm.sessionId))}) · {formatTime(perm.at)}</span>
      </div>
      <PermissionCard permission={perm} />
    </div>
  );
  const groupHead = (label: string, color: string, count?: number) => (
    <h3 className="group-head" style={{ '--c': color } as CSSProperties}><i />{label}{count !== undefined && <span className="count">{count}</span>}</h3>
  );

  // All is the first chip, then a chip per project, each with its count; a click shows that alone (issue #522). A
  // hidden project keeps its chip, dimmed and struck through, so its count is never lost and it can still be shown alone.
  const allCount = p.projectNames.filter((name) => !filter.hidden.includes(name)).reduce((n, name) => n + p.waitingIn(name), 0);
  const filterControls = (
    <div className="filter">
      <div className="projs" role="group" aria-label="Show" ref={chipRow} onScroll={edges}>
        <button className={`proj${filter.mode === 'all' ? ' on' : ''}`} aria-pressed={filter.mode === 'all'} title="Every project not hidden (A)"
          onClick={p.onShowAll}>All <b>{allCount}</b></button>
        {p.projectNames.map((name) => {
          const on = filter.mode === 'one' && filter.one === name;
          const hidden = !on && filter.hidden.includes(name);
          return (
            <button key={name} className={`proj${on ? ' on' : ''}${hidden ? ' hidden' : ''}`} aria-pressed={on}
              title={hidden ? `${projectLabel(name)} alone (hidden from All)` : `${projectLabel(name)} alone`}
              onClick={() => { if (!on || p.focus) setFilter(showOnly(filter, name)); }}>
              <span className="proj-name">{projectLabel(name)}</span> <b>{p.waitingIn(name)}</b>
            </button>
          );
        })}
        <button className={`proj hide-open${hideMenu ? ' open' : ''}`} aria-haspopup="true" aria-expanded={hideMenu} ref={hideButton}
          title="Choose the projects All shows" onClick={() => setHideMenu(!hideMenu)}>⋯ Hide…</button>
      </div>
      {hideMenu && (
        <div className="hide-menu" role="group" aria-label="Shown in All" ref={hideBox}>
          <div className="hide-menu-head">Shown in All</div>
          {p.projectNames.map((name) => (
            <label key={name}>
              <input type="checkbox" checked={!filter.hidden.includes(name)} onChange={() => p.onToggleHidden(name)} />
              <span className="proj-name">{projectLabel(name)}</span> <b>{p.waitingIn(name)}</b>
            </label>
          ))}
        </div>
      )}
    </div>
  );

  // Orders not done when an away period ended (issue #105), first of all: "keep it?" (question #1278).
  const keep = p.forYou.filter((i) => i.q.details?.order && !i.q.details.order.confirm);
  // Proposed orders (Ledung question #1290 "a"): the person confirms the exact command before it is in force.
  const confirm = p.forYou.filter((i) => i.q.details?.order?.confirm);
  // The orders themselves, in the projects shown: only those that need the person are cards at the top (issue #832).
  const orders = orderLists(props.orders, (project) => filterShows(filter, project));
  const orderCard = (o: OrderInfo) => <OrderCard key={o.id} order={o} userName={props.userName} sessionTitle={titleOf} onOpenSession={props.onOpenSession} run={props.run} />;
  // Calls the auto mode classifier refused (issue #104), and a manager's calls away mode held (#262), first in the list;
  // several from one session as one card (issue #548), which opens to show each.
  const refused = rq.groups.flat();
  let place = 0;
  const refusalCard = (g: Item[]) => {
    const sessionId = g[0]!.q.sessionId;
    const tint = tintOf(sessionId);
    const latest = Math.max(...g.map((i) => i.q.askedAt));
    return (
      <details key={`s:${sessionId}`} className={`refusal-card name-tinted${tint ? ' tinted' : ''}`} style={tint} open={g.some((i) => firstOfFocus === `q:${i.q.id}`) || undefined}>
        <summary>
          <span className="chev" aria-hidden="true">▸</span>
          <span className="t">{g.length} refused calls from {nameOf(sessionId)}</span>
          <span className="when">{formatTime(latest)}</span>
          <span className="meta">{g.map((i) => `#${i.q.id}`).join(' · ')} · {projectLabel(projectOf(sessionId))}</span>
        </summary>
        <div className="refusal-card-rows">{g.map((i) => row(i, ++place))}</div>
      </details>
    );
  };
  const dismissStale = () => props.run(async () => {
    for (const i of rq.stale) await api.dismissRefusal(i.q.id).catch(() => {});
  });
  return (
    <div className="waiting-view desk-view queue-view">
      {header(<span className="tally"><b>{waiting}</b> waiting · <b>{answered}</b> answered</span>, filterControls)}
      <div className="desk">
        <div className="desk-body">
          <p className="lede muted">Ordered by what each answer unblocks, and each answer takes you to the next.<span className="kbd-hint"> <kbd>Enter</kbd> opens the first question.</span></p>
          {p.focus && (
            // What a badge opened (issue #322): said plainly, with the way back to every project.
            <div className="focus-line" role="status">
              {p.forYou.length + p.permsForYou.length
                ? <>Showing: <b>{projectLabel(p.focus.project)}</b></>
                : <>Nothing waiting for <b>{projectLabel(p.focus.project)}</b></>}
              {fromRow > 0 && fromRow < p.forYou.length + p.permsForYou.length && <span className="muted"> · {fromRow} of these from {p.focus.from}</span>}
              {p.withManager.length > 0 && (
                // Named by the session that asked, a link to its conversation, since the item itself is not here.
                <span className="muted"> · {p.withManager.map((a, i) => (
                  <Fragment key={a.sessionId}>{i ? ', ' : ''}{a.count} from <button className="link" onClick={() => props.onOpenSession(a.sessionId)}>{titleOf(a.sessionId)}</button></Fragment>
                ))} {p.withManager.length === 1 && p.withManager[0]!.count === 1 ? 'is' : 'are'} with {p.withManager.length === 1 ? 'its manager' : 'their managers'}, not here</span>
              )}
              {' · '}<button className="link" onClick={p.onShowAll}>Show all</button>
            </div>
          )}
          {!waiting && !orders.needYou.length && !p.focus && <div className="empty-box">Nothing is waiting for you{filter.mode === 'one' && filter.one ? ` in ${filter.one}` : ''}. New questions appear here as they are asked.</div>}
          {keep.length > 0 && <div className="group">{groupHead('Orders from your away time: keep them?', 'var(--danger)', keep.length)}{keep.map((i) => row(i, ++place))}</div>}
          {confirm.length > 0 && <div className="group">{groupHead('Orders to confirm', 'var(--danger)', confirm.length)}{confirm.map((i) => row(i, ++place))}</div>}
          {orders.needYou.length > 0 && <div className="group">{groupHead('Orders', 'var(--accent)', orders.needYou.length)}{orders.needYou.map(orderCard)}</div>}
          {refused.length > 0 && <div className="group">{groupHead('Calls refused or held for you', 'var(--danger)', refused.length)}{rq.groups.map((g) => (g.length === 1 ? row(g[0]!, ++place) : refusalCard(g)))}</div>}
          {props.newComputers.length > 0 && <>{groupHead('New computers', 'var(--warn-border)', props.newComputers.length)}{props.newComputers.map((c) => <NewComputerCard key={c.name} computer={c} run={props.run} throughPublicName={props.throughPublicName} />)}</>}
          {props.linkPairings.length > 0 && <>{groupHead('Paired through the link', 'var(--warn-border)', props.linkPairings.length)}{props.linkPairings.map((l) => <LinkPairingCard key={l.id} pairing={l} run={props.run} />)}</>}
          {p.permsForYou.length > 0 && <>{groupHead('Permission prompts', 'var(--warn-border)', p.permsForYou.length)}{p.permsForYou.map(permission)}</>}
          {[...p.tiers, null].map((t) => {
            const qs = p.forYou.filter((i) => i.tier === t && !i.q.details?.refusal && !i.q.details?.order);
            if (!qs.length) return null;
            return (
              <div key={t ?? ''} className="group">
                {/* Only questions from before every question needed a tier (issue #96) have none. */}
                {groupHead(t ?? 'Older, without a tier', tierColor(t), qs.length)}
                {qs.map((i) => row(i, ++place))}
              </div>
            );
          })}
          {rq.stale.length > 0 && (
            <div className="group stale-refusals">
              {groupHead('Possibly no longer needed', 'var(--s-other)', rq.stale.length)}
              <div className="group-note muted stale-note">
                <span>Refused calls whose session has ended, moved on to other work, or that were asked over a day ago. Dismissing closes them as no longer needed; nothing is allowed.</span>
                <button className="small" onClick={() => void dismissStale()}>Dismiss these</button>
              </div>
              {rq.stale.map((i) => row(i, ++place))}
            </div>
          )}
          {/* Last of what is open, above the history: nothing here needs an answer (issue #832). */}
          {orders.inForce.length > 0 && (
            <details className="refusal-card orders-fold">
              <summary><span className="chev" aria-hidden="true">▸</span><span className="t">{ordersInForceText(orders.inForce.length)}</span></summary>
              <div className="refusal-card-rows">{orders.inForce.map(orderCard)}</div>
            </details>
          )}
          {p.done.length > 0 && <>{groupHead('Answered recently', 'var(--ok)')}{p.done.map((i) => row(i, null))}</>}
          <div className="keys">
            <span><kbd>Enter</kbd> first question</span><span><kbd>1</kbd>–<kbd>9</kbd> open by place</span><span><kbd>P</kbd> next project</span>
            <span><kbd>A</kbd> all / last project</span><span><ConvIcon /> on a row: its conversation</span>
            <span><kbd>S</kbd> hide / show sidebar</span><span><kbd>Esc</kbd> close</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * A proposed workflow change, as a review with its flows' diagrams (part 3e); every other review is on the request
 * page (issue #502). A review (docs/steps/pr-review.md): the desk's header, then its sections top to bottom, its evidence, and
 * Accept or Changes needed. A screenshot open large takes the keys until it closes, back on the review.
 */
function ReviewPage({ ctx, item, list, onAnswered }: { ctx: DeskContext; item: Item; list: Item[]; onAnswered: (id: number) => void }) {
  const { props, nameOf, titleOf, tintOf, settingsOf, header } = ctx;
  const { q, v, project, tier } = item;
  const review = v.review!;
  const evidence = evidenceFiles(q.details);
  const images = evidenceImages(evidence);
  const [shown, setShown] = useState<number | null>(null);
  const [noteFocus, setNoteFocus] = useState(0);
  const [fill, setFill] = useState<{ text: string; verdict: 'accept' | 'changes' | null; n: number } | null>(null);
  const idx = list.findIndex((i) => i.q.id === q.id);
  const step = (d: number) => { const t = list[idx + d]; if (idx >= 0 && t) props.onOpenQuestion(t.q.id); };

  /** Opens or closes the large view; closing puts the focus back on the thumbnail it was opened from. */
  const show = (i: number | null) => {
    const was = shown;
    setShown(i);
    if (i === null && was !== null) setTimeout(() => document.querySelectorAll<HTMLElement>('.rev-thumb')[was]?.focus());
  };

  useKeys((e, inText) => {
    if (shown !== null) {
      if (e.key === 'Escape') show(null);
      else if (e.key === 'ArrowRight') show((shown + 1) % images.length);
      else if (e.key === 'ArrowLeft') show((shown - 1 + images.length) % images.length);
      else if (e.key === 'Tab') {
        // The large view is a dialog: Tab stays in it, so Enter can't answer the review behind it (review finding 5).
        const inside = [...document.querySelectorAll<HTMLElement>('.rev-large button')];
        const at = inside.indexOf(document.activeElement as HTMLElement);
        inside[(at + (e.shiftKey ? -1 : 1) + inside.length) % inside.length]?.focus();
      } else return;
      e.preventDefault();
      return;
    }
    // An unfolded text file scrolls with the arrow keys: they move in it, not to another question (review finding 1).
    const inLog = !!(document.activeElement as HTMLElement | null)?.closest(MEDIA_OR_LOG);
    if (e.key === 'Escape') {
      if (inText || inLog) (document.activeElement as HTMLElement).blur(); else props.onOpenQuestion(null);
      return;
    }
    if (inText || inLog || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 's') props.onToggleSidebar();
    else if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'ArrowLeft') step(-1);
    else if (k === 'c') props.onGoToConversation(q.id);
    else if (k === 'n' && q.status === 'open') { e.preventDefault(); setNoteFocus((n) => n + 1); }
  });

  const asker = nameOf(q.sessionId);
  const tickets = settingsOf(project)?.tickets ?? undefined;
  const refLink = (r: string) => findTickets([r], tickets)[0]?.url;
  const answeredBy = q.answeredBy === 'user'
    ? q.forwardedFrom !== null ? `${props.userName} (passed on by the manager)` : props.userName
    : `Manager "${titleOf(q.answeredBy ?? '')}", under its standing grant`;
  const posText = q.status === 'open'
    ? q.addressedTo === 'user' ? `${idx + 1} of ${list.length} waiting` : `Manager "${titleOf(q.addressedTo)}" is handling it`
    : q.status === 'answered' ? 'Answered' : 'Withdrawn';

  return (
    <div className="waiting-view desk-view">
      {header(posText, (
        <div className="qbar">
          <button onClick={() => props.onOpenQuestion(null)}>← Queue</button>
          <button disabled={idx <= 0} aria-label="Previous question" title="Previous question (←)" onClick={() => step(-1)}>←</button>
          <button disabled={idx < 0 || idx >= list.length - 1} aria-label="Next question" title="Next question (→)" onClick={() => step(1)}>→</button>
        </div>
      ), q)}
      <div className={`desk${shown !== null ? " locked" : ""}`}>
        <div className="desk-body review">
          <div className={`qhead name-tinted${tintOf(q.sessionId) ? ' tinted' : ''}`} style={tintOf(q.sessionId)}>
            <span className="border-label">{questionLabel(tier, project)}</span>
            <div className="meta">
              <span className="chip review-chip">Review</span>
              <strong>#{q.id}</strong>
              <span className="chip">{projectLabel(project)}</span>
              <span className="muted">· <button className="link" onClick={() => props.onOpenSession(q.sessionId)}>{asker}</button> · asked {formatTime(q.askedAt)}</span>
              {q.addressedTo !== 'user' && <span className="muted">· to manager "{titleOf(q.addressedTo)}"</span>}
            </div>
            <h3>{plainColours(v.title)}</h3>
            {q.details?.run && <RunLine run={q.details.run} project={project} />}
            {v.refs.length > 0 && (
              <div className="refs">
                {v.refs.map((r) => { const url = refLink(r); return url ? <a key={r} className="chip" href={url} target="_blank" rel="noreferrer noopener">{r}</a> : <span key={r} className="chip">{r}</span>; })}
              </div>
            )}
          </div>
          {q.status === 'open' && q.addressedTo !== 'user' && (
            <div className="handled">Manager "{titleOf(q.addressedTo)}" is handling this. Answer it here yourself and the manager is told.</div>
          )}
          <RefersTo q={q} userName={props.userName} nameOf={nameOf} tintOf={tintOf} onOpenConversation={(s, id) => props.onGoToConversation(id, s)} onOpenMessage={props.onGoToMessage} onOpenQuestion={(id) => props.questions.some((x) => x.id === id) ? () => props.onOpenQuestion(id) : null} />
          <ReviewSections review={review} sessionId={q.sessionId} />
          {q.details?.flowProposal !== undefined && (
            // A proposed workflow change (part 3e): its flows before and after, loaded only for such a review.
            <Suspense fallback={<p className="muted">Loading the diagrams…</p>}><FlowProposalView project={q.details.flowProject ?? project} id={q.details.flowProposal} /></Suspense>
          )}
          {evidence.length > 0 && <EvidenceBlock q={q} files={evidence} shown={shown} onShow={show} />}
          <ReviewAnswer q={q} answeredBy={answeredBy} noteFocus={noteFocus} onAnswered={() => onAnswered(q.id)} fill={fill ?? undefined} />
          {/* Ask about this (issue #575), as on the request page; Use as answer fills the box above (#713). */}
          <SideChat questionId={q.id} open={q.status === 'open' && q.addressedTo === 'user'} nameOf={nameOf} userName={props.userName} md={(text) => <Markdown text={text} sessionId={q.sessionId} />}
            onAnswer={(a) => setFill((f) => ({ text: a.text, verdict: a.signOff, n: (f?.n ?? 0) + 1 }))} />
          <div className="keys">
            {q.status === 'open' && <span><kbd>N</kbd> note</span>}
            <span><kbd>←</kbd><kbd>→</kbd> previous / next</span><span><kbd>C</kbd> conversation</span><span><kbd>Esc</kbd> queue</span><span><kbd>S</kbd> sidebar</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function QuestionPage({ ctx, item, list, onAnswered }: { ctx: DeskContext; item: Item; list: Item[]; onAnswered: (id: number) => void }) {
  const typing = usePlainTyping();
  const { props, nameOf, titleOf, tintOf, settingsOf, header } = ctx;
  const { q, v, project, tier } = item;
  const open = q.status === 'open';
  const [sel, setSel] = useState<string | null>(null);
  const [other, setOther] = useState('');
  const [evShown, setEvShown] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // The exact commands it asks to confirm as orders (issues #105, #815), by place: all ticked until the person unticks one.
  const orders = askedOrders(q.details);
  const [leftOut, setLeftOut] = useState<readonly number[]>([]);
  const ticked = (orders?.list ?? []).map((_, i) => i).filter((i) => !leftOut.includes(i));
  const confirms = (key: string | null) => !!orders && key !== null && key !== 'other' && v.options.find((o) => o.key === key)?.answer === orders.confirm;
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const idx = list.findIndex((i) => i.q.id === q.id);
  const otherKey = v.options.length + 1;
  // A question about a permission request is decided by its exact answer, so no note goes with it (issue #51).
  const takesNote = !q.aboutRequest;

  const step = (d: number) => { const t = list[idx + d]; if (idx >= 0 && t) props.onOpenQuestion(t.q.id); };
  const pick = (key: string) => { setSel(key); setErr(''); };
  const send = async () => {
    if (!open || busy) return;
    if (!sel) return setErr('Pick an option first.');
    if (sel === 'other' && !other.trim()) { setErr('Write your answer in the box first.'); document.querySelector<HTMLElement>('.opts-block textarea')?.focus(); return; }
    // Typed, it would confirm every command, the unticked ones too: the ticks go only with the option itself.
    if (sel === 'other' && orders && confirmedPlaces(other, orders.confirm, orders.list.length).length) return setErr('To confirm, pick the Confirm order option.');
    if (confirms(sel) && !ticked.length) return setErr('Tick at least one command, or pick another option.');
    const chosen = sel === 'other' ? other.trim() : confirms(sel) ? confirmAnswer(orders!.confirm, ticked, orders!.list.length) : v.options.find((o) => o.key === sel)!.answer;
    const answer = takesNote && note.trim() ? `${chosen}\n\nNote: ${note.trim()}` : chosen;
    setBusy(true);
    setErr('');
    try {
      await api.answerQuestion(q.id, answer);
      onAnswered(q.id);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  const withdraw = async () => {
    setBusy(true);
    try {
      await api.withdrawQuestion(q.id);
      onAnswered(q.id);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  useKeys((e, inText) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void send(); return; }
    if (e.key === 'Escape') {
      if (inText) (document.activeElement as HTMLElement).blur(); else props.onOpenQuestion(null);
      return;
    }
    // A player or an unfolded file keeps its own keys (issue #576).
    if (inText || e.ctrlKey || e.metaKey || e.altKey || (document.activeElement as HTMLElement | null)?.closest(MEDIA_OR_LOG)) return;
    const k = e.key.toLowerCase();
    if (k === 's') props.onToggleSidebar();
    else if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'ArrowLeft') step(-1);
    else if (k === 'c') props.onGoToConversation(q.id);
    else if (!open) return;
    else if (/^[1-9]$/.test(e.key)) {
      // preventDefault: otherwise the digit also lands in the Other box that picking it focuses.
      const n = Number(e.key);
      if (n <= v.options.length) { e.preventDefault(); pick(v.options[n - 1]!.key); }
      else if (n === otherKey) { e.preventDefault(); pick('other'); setTimeout(() => document.querySelector<HTMLElement>('.opts-block textarea')?.focus()); }
    } else if (k === 'n' && takesNote) { e.preventDefault(); noteRef.current?.focus(); }
  });

  const asker = nameOf(q.sessionId);
  const tickets = settingsOf(project)?.tickets ?? undefined;
  const refLink = (r: string) => findTickets([r], tickets)[0]?.url;
  const chosenKey = q.status === 'answered' && q.answer !== null
    ? v.options.find((o) => (confirms(o.key) && confirmedPlaces(q.answer, o.answer, orders!.list.length).length > 0) || q.answer === o.answer || q.answer!.startsWith(`${o.answer}\n\nNote: `))?.key ?? null
    : null;
  const answeredBy = q.answeredBy === 'user'
    ? q.forwardedFrom !== null ? `${props.userName} (passed on by the manager)` : props.userName
    : `Manager "${titleOf(q.answeredBy ?? '')}", under its standing grant`;
  const pickLabel = (key: string) => {
    const i = v.options.findIndex((o) => o.key === key);
    const count = confirms(key) && orders!.list.length > 1 ? ` (${ticked.length} of ${orders!.list.length})` : '';
    return i < 0 ? key : `${i + 1} · ${v.options[i]!.label.replace(/\*\*/g, '')}${count}`;
  };
  const posText = q.status === 'open'
    ? q.addressedTo === 'user' ? `${idx + 1} of ${list.length} waiting` : `Manager "${titleOf(q.addressedTo)}" is handling it`
    : q.status === 'answered' ? 'Answered' : 'Withdrawn';
  const mdText = (text: string) => <Markdown text={text} sessionId={q.sessionId} />;

  return (
    <div className="waiting-view desk-view">
      {header(posText, (
        <div className="qbar">
          <button onClick={() => props.onOpenQuestion(null)}>← Queue</button>
          <button disabled={idx <= 0} aria-label="Previous question" title="Previous question (←)" onClick={() => step(-1)}>←</button>
          <button disabled={idx < 0 || idx >= list.length - 1} aria-label="Next question" title="Next question (→)" onClick={() => step(1)}>→</button>
        </div>
      ), q)}
      <div className="desk">
        <div className="desk-body">
          <div className={`qhead name-tinted${tintOf(q.sessionId) ? ' tinted' : ''}`} style={tintOf(q.sessionId)}>
            <span className="border-label">{questionLabel(tier, project)}</span>
            <div className="meta">
              <strong>Question #{q.id}</strong>
              <span className="muted">· <button className="link" onClick={() => props.onOpenSession(q.sessionId)}>{asker}</button> · asked {formatTime(q.askedAt)}</span>
              {q.addressedTo !== 'user' && <span className="muted">· to manager "{titleOf(q.addressedTo)}"</span>}
              {!v.structured && <span className="chip" title="Asked with text and option labels only">plain question</span>}
              {!v.structured && <span className="muted touch-only">· asked with text and option labels only</span>}
            </div>
            <h3>{plainColours(v.title)}</h3>
            {q.details?.run && <RunLine run={q.details.run} project={project} />}
            {v.refs.length > 0 && (
              <div className="refs">
                {v.refs.map((r) => { const url = refLink(r); return url ? <a key={r} className="chip" href={url} target="_blank" rel="noreferrer noopener">{r}</a> : <span key={r} className="chip">{r}</span>; })}
              </div>
            )}
          </div>

          {open && q.addressedTo !== 'user' && (
            <div className="handled">Manager "{titleOf(q.addressedTo)}" is handling this. Answer it here yourself and the manager is told.</div>
          )}
          {q.aboutRequest && open && (
            <p className="sensitive-note"><strong>Permission request</strong>: your answer decides it. The first option allows it once; any other answer denies it, with your words as the reason.</p>
          )}
          <RefersTo q={q} userName={props.userName} nameOf={nameOf} tintOf={tintOf} onOpenConversation={(s, id) => props.onGoToConversation(id, s)} onOpenMessage={props.onGoToMessage} onOpenQuestion={(id) => props.questions.some((x) => x.id === id) ? () => props.onOpenQuestion(id) : null} />

          {v.issue && <section className="block"><h4>The issue</h4><div className="issue prose"><ExplainedText question={q} text={v.issue} render={mdText} /></div></section>}
          {orders && (
            <OrderCommands
              asked={orders}
              open={open}
              on={open ? ticked : q.status === 'answered' ? confirmedPlaces(q.answer, orders.confirm, orders.list.length) : null}
              onToggle={(i) => { setErr(''); setLeftOut((l) => (l.includes(i) ? l.filter((x) => x !== i) : [...l, i])); }}
            />
          )}
          {v.evidence && <section className="block"><details className="ev"><summary>Evidence</summary><div className="prose">{mdText(v.evidence)}</div></details></section>}
          {evidenceFiles(q.details).length > 0 && <EvidenceBlock q={q} files={evidenceFiles(q.details)} shown={evShown} onShow={setEvShown} />}

          {q.status === 'answered' && (
            <section className="block">
              <h4>Answer</h4>
              <div className="answered-box">
                <div><strong>{answeredBy}:</strong> {q.answer}</div>
                <div className="muted">answered {formatTime(q.answeredAt ?? q.askedAt)} · {q.deliveredAt ? `delivered ${formatTime(q.deliveredAt)}` : 'not delivered yet: it goes in as soon as the session is free'}</div>
              </div>
            </section>
          )}
          {q.status === 'withdrawn' && (
            <section className="block"><h4>Withdrawn</h4><div className="answered-box withdrawn"><div className="muted">Withdrawn{q.withdrawnReason ? `: ${q.withdrawnReason}` : ''}</div></div></section>
          )}

          <OptionsDesk
            heading="Options"
            options={v.options}
            opinions={v.opinions}
            structured={v.structured}
            asker={asker}
            open={open}
            selected={sel}
            chosen={chosenKey}
            onPick={pick}
            other={other}
            onOther={setOther}
            otherHint={q.aboutRequest ? 'Deny it, saying why in your own words.' : 'Say it in your own words.'}
            opinionsWhenNone={v.structured}
            md={mdText}
          />

          {open && (
            <section className="block note-block">
              {takesNote && (
                <>
                  <h4>Note <span className="opt-in">(optional, goes with the answer)</span></h4>
                  <textarea {...typing} ref={noteRef} className="box" placeholder="Anything to go with the answer" value={note} onChange={(e) => setNote(e.target.value)} />
                </>
              )}
              <div className="send">
                <button className="primary" disabled={!sel || busy} onClick={() => void send()}>Send answer</button>
                <span className="muted send-hint"><kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Enter</kbd> sends</span>
                <span className="status" role="status">{err}</span>
              </div>
              <Withdraw busy={busy} onWithdraw={() => void withdraw()} />
            </section>
          )}
          <div className="keys">
            {open && <span><kbd>1</kbd>–<kbd>{otherKey}</kbd> pick ({otherKey}: other)</span>}
            {open && takesNote && <span><kbd>N</kbd> note</span>}
            <span><kbd>←</kbd><kbd>→</kbd> previous / next</span><span><kbd>C</kbd> conversation</span><span><kbd>Esc</kbd> queue</span><span><kbd>S</kbd> sidebar</span>
          </div>
        </div>
      </div>
      {/* On a phone Send sat two screens down, so a bar pinned under the page holds it with the pick (issue #173);
          the Send above is hidden there, and this bar is hidden wider. */}
      {open && (
        <div className="send-bar">
          <span className={`send-pick${sel ? '' : ' muted'}`}>{sel === null ? 'No option picked yet' : sel === 'other' ? `${otherKey} · Other answer` : pickLabel(sel)}</span>
          <button className="primary" disabled={!sel || busy} onClick={() => void send()}>Send answer</button>
          {err && <span className="status" role="status">{err}</span>}
        </div>
      )}
    </div>
  );
}
