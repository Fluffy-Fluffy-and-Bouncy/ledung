// A session's history, from Ledung's own copy of every message (want 10), each with its time (want 9).
// Technical messages (tool calls, results, turn summaries) can be hidden per session (want 8).
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { PermissionInfo, QuestionInfo, ShellBlock, StoredMessage } from '../../../src/shared/protocol.ts';
import type { HelperCard } from '../../../src/shared/helper-cards.ts';
import { helperApprovalText, helperDeclinedText } from '../helper/helperNav.ts';
import { helperTurns, placeCards } from '../helper/cardOrder.ts';
import { shellFooter } from '../../../src/shared/bang.ts';
import { quietTexts, type TurnEntry } from '../../../src/shared/quiet-reply.ts';
import { compactedLabel } from '../../../src/shared/compact-label.ts';
import { cutChars, cutNote } from '../../../src/shared/cut-note.ts';
import { withoutContextSentence } from '../../../src/shared/delivery.ts';
import { boardPostMark, isBoardPostTool, deliveryParts, postedBoard } from '../boardMarks.ts';
import { showsInBrowser } from '../browserFollow.ts';
import { BoardPostCard } from './BoardViews.tsx';
import { Markdown } from './Markdown.tsx';
import { SetupText } from './SetupText.tsx';
import { hasSteps } from '../../../src/shared/setup-steps.ts';
import { PermissionCard } from './PermissionCard.tsx';
import { QuestionCard } from './QuestionCard.tsx';
import { toolSummary } from './ToolPreview.tsx';
import { distanceFromBottom, isStuck, restoredScrollTop } from '../scrollAnchor.ts';
import { dropReturnPlace, keepReturnPlace, peekReturnPlace, returnScrollTop } from '../returnPlace.ts';
import { focusedItem, insertByTime, lastOwnMessage, shownWoven, wovenQuestions } from '../conversation.ts';
import { SENT_IMAGE_PREFIX, sentImageUrl } from '../chatImages.ts';
import { NEAR_TOP, stepUp, tailStart, windowStart } from '../messageWindow.ts';
import { lineHead, lineLead, lineOutcome, permissionLine, questionLine, type WaitingLine } from '../../../src/shared/waiting-line.ts';

/** The drawn part's first key when it starts at the very first item, whatever is loaded above later. */
const FROM_TOP = '\u0000top';

/** The stored messages an item was made from (issue #446): a search hit's jump lands on the item of its message. */
type Mids = { mids?: number[] };

type Item = Mids & (
  | { key: string; at: number; type: 'user'; text: string; byLedung: boolean; context: string | null; images: string[] }
  | { key: string; at: number; type: 'question'; questionId: number }
  | { key: string; at: number; type: 'assistant'; text: string; sub: boolean; quiet?: boolean; apiError?: boolean }
  | { key: string; at: number; type: 'event'; text: string }
  | { key: string; at: number; type: 'shell'; block: ShellBlock }
  | { key: string; at: number; type: 'divider'; text: string }
  | { key: string; at: number; type: 'tool'; name: string; input: Record<string, any>; result: ToolResult | null; sub: boolean }
  | { key: string; at: number; type: 'permission'; permissionId: string; toolName: string; input: Record<string, any> }
  | { key: string; at: number; type: 'note'; text: string; technical: boolean }
  /** A "Waiting for you" line (issue #350): a question or prompt for the person, with Open. */
  | { key: string; at: number; type: 'waiting'; line: WaitingLine }
  /** A card in the Ledung Helper's chat (docs/steps/ledung-helper.md); answered once the person wrote after it. */
  | { key: string; at: number; type: 'card'; card: HelperCard; answered: boolean }
  /** The Ledung Helper's one message of a turn, with its card (src/sessions/helper-tools.ts, reply). */
  | { key: string; at: number; type: 'reply'; text: string; card: HelperCard | null; answered: boolean; messageId: number });

interface ToolResult {
  text: string;
  isError: boolean;
  /** Characters Ledung did not store of it (issue #349); 0: stored whole. */
  cut: number;
}

// Made once: toLocaleTimeString made new formatters for every message, a tenth of drawing a chat (issue #329).
let formats: { time: Intl.DateTimeFormat; day: Intl.DateTimeFormat } | null = null;

export function formatTime(at: number): string {
  formats ??= {
    time: new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    day: new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' }),
  };
  const d = new Date(at), now = new Date();
  // format() throws on a bad date where toLocaleTimeString said "Invalid Date"; one bad time must not break a view.
  if (Number.isNaN(d.getTime())) return 'Invalid Date';
  const time = formats.time.format(d);
  const today = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return today ? time : `${formats.day.format(d)}, ${time}`;
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (b?.type === 'text' ? b.text : b?.type === 'image' ? '[image]' : '')).join('\n');
  return '';
}

function toItems(messages: StoredMessage[]): Item[] {
  const items: Item[] = [];
  const tools = new Map<string, Extract<Item, { type: 'tool' }>>();
  for (const m of messages) {
    const base = { at: m.at, mids: [m.id] };
    if (m.kind === 'user') {
      // The person's images sent with it (issue #128), by Ledung's names for them.
      const images = Array.isArray(m.data.images) ? (m.data.images as unknown[]).filter((n): n is string => typeof n === 'string') : [];
      items.push({ ...base, key: `${m.id}`, type: 'user', text: m.data.text, byLedung: m.data.from === 'ledung' || !!m.data.answerTo, context: m.data.context ?? null, images });
    }
    else if (m.kind === 'question') items.push({ ...base, key: `${m.id}`, type: 'question', questionId: m.data.questionId });
    else if (m.kind === 'event') items.push({ ...base, key: `${m.id}`, type: 'event', text: m.data.text });
    else if (m.kind === 'waiting') items.push({ ...base, key: `${m.id}`, type: 'waiting', line: m.data });
    else if (m.kind === 'shell') items.push({ ...base, key: `${m.id}`, type: 'shell', block: m.data });
    else if (m.kind === 'card') items.push({ ...base, key: `${m.id}`, type: 'card', card: m.data.card, answered: false });
    else if (m.kind === 'reply') items.push({ ...base, key: `${m.id}`, type: 'reply', text: m.data.text, card: m.data.card ?? null, answered: false, messageId: m.id });
    else if (m.kind === 'permission') {
      items.push({ ...base, key: `${m.id}`, type: 'permission', permissionId: m.data.permissionId, toolName: m.data.toolName, input: m.data.input });
    } else if (m.kind === 'sdk') {
      const s = m.data;
      const sub = s.parent_tool_use_id != null;
      if (s.type === 'assistant') {
        (s.message?.content ?? []).forEach((b: any, i: number) => {
          if (b.type === 'text' && b.text.trim()) {
            items.push({ ...base, key: `${m.id}.${i}`, type: 'assistant', text: b.text, sub, ...(s.error ? { apiError: true } : {}) });
          }
          if (b.type === 'tool_use') {
            const item = { ...base, key: `${m.id}.${i}`, type: 'tool' as const, name: b.name, input: b.input ?? {}, result: null, sub };
            tools.set(b.id, item);
            items.push(item);
          }
        });
      } else if (s.type === 'user' && Array.isArray(s.message?.content)) {
        for (const b of s.message.content) {
          const tool = b.type === 'tool_result' ? tools.get(b.tool_use_id) : undefined;
          if (tool) {
            tool.result = { text: resultText(b.content), isError: !!b.is_error, cut: cutChars(b) };
            // A search hit in the output lands on its call (issue #446).
            tool.mids = [...(tool.mids ?? []), m.id];
          }
        }
      } else if (s.type === 'system' && s.subtype === 'init') {
        items.push({ ...base, key: `${m.id}`, type: 'note', technical: true, text: `Claude Code ${s.claude_code_version} · ${s.model} · ${s.cwd}` });
      } else if (s.type === 'system' && s.subtype === 'compact_boundary') {
        items.push({ ...base, key: `${m.id}`, type: 'divider', text: `${compactedLabel(s.compact_metadata)} Everything above stays here, but the session itself now only has a summary of it.` });
      } else if (s.type === 'system' && s.subtype === 'task_notification') {
        items.push({ ...base, key: `${m.id}`, type: 'note', technical: true, text: `Background task ${s.status ?? 'finished'}: ${s.summary ?? s.task_id ?? ''}` });
      } else if (s.type === 'result') {
        const secs = s.duration_ms ? ` in ${(s.duration_ms / 1000).toFixed(0)} s` : '';
        if (s.subtype === 'success') {
          if (s.num_turns > 0) items.push({ ...base, key: `${m.id}`, type: 'note', technical: true, text: `Turn finished${secs}` });
        } else {
          const why = s.subtype === 'error_during_execution' ? 'Turn stopped' : `Turn ended: ${String(s.subtype).replace(/_/g, ' ')}`;
          items.push({ ...base, key: `${m.id}`, type: 'note', technical: false, text: why });
        }
      }
    }
  }
  // The short line forced after ask_user repeats the question card: hidden like technical messages.
  const entries: TurnEntry[] = items.map((it) =>
    it.type === 'assistant' ? { kind: 'text', text: it.text, sub: it.sub }
      : it.type === 'tool' ? { kind: 'tool', name: it.name, sub: it.sub }
      : it.type === 'user' || it.type === 'note' ? { kind: 'end' }
      : { kind: 'other' });
  const quiet = quietTexts(entries);
  items.forEach((it, i) => {
    if (it.type === 'assistant' && quiet.has(i)) it.quiet = true;
  });
  return items;
}

type Decision = { behavior: string; by: string; message: string | null; scope?: string | null; at: number };

function decisionsFrom(messages: StoredMessage[]): Map<string, Decision> {
  const map = new Map();
  for (const m of messages) if (m.kind === 'decision') map.set(m.data.permissionId, { ...m.data, at: m.at });
  return map;
}

/** What decides whether an item draws anything, besides the item. */
interface Shown {
  showTechnical: boolean;
  question?: QuestionInfo;
  live?: PermissionInfo;
  decision?: Decision;
  renderCard?: unknown;
  /** Set in the desktop app: a session's browser_open and browser_screenshot always show, with "Show in browser". */
  onShowBrowser?: unknown;
}

/**
 * Whether an item draws anything: the drawn part is counted in these (issue #329), and one that draws nothing
 * skips its time. MessageItem returns nothing for exactly these.
 */
function draws(item: Item, s: Shown): boolean {
  switch (item.type) {
    case 'user': {
      const text = item.byLedung && !s.showTechnical ? withoutContextSentence(item.text) : item.text;
      const segments = deliveryParts(item.byLedung, text, item.context, s.showTechnical);
      return !segments || segments.length > 0;
    }
    case 'assistant': return s.showTechnical || !(item.sub || item.quiet);
    case 'card': return !!s.renderCard;
    case 'question': return !!s.question;
    case 'note': return s.showTechnical || !item.technical;
    case 'tool': return s.showTechnical || (isBoardPostTool(item.name) && !item.sub) || (!!s.onShowBrowser && showsInBrowser(item.name) && !item.sub);
    case 'permission': return s.live?.status === 'pending' || s.showTechnical || s.decision?.behavior === 'denied';
    default: return true;
  }
}

const DECIDED: Record<string, string> = { allowed: 'Allowed', denied: 'Denied', cancelled: 'Withdrawn' };

export const MessageList = memo(function MessageList(props: {
  messages: StoredMessage[];
  permissions: Record<string, PermissionInfo>;
  showTechnical: boolean;
  hasEarlier: boolean;
  onLoadEarlier: () => void;
  /** Opens a file link from a message in the file viewer. */
  onOpenFile?: (path: string) => void;
  questions: Record<number, QuestionInfo>;
  userName: string;
  /** Puts a message into the message box as a quote (want 11). */
  onQuote?: (who: string, at: number, text: string) => void;
  titleOf?: (id: string) => string;
  /** The session whose history this is. */
  sessionId?: string;
  /** A question to scroll to and highlight, from Go to conversation (issue #61). */
  focusQuestion?: number | null;
  /** A message to scroll to and highlight, from an attached reply's link (issue #369) or a search hit (issue #446). */
  focusMessage?: number | null;
  /** The search hit was in a tool call or its output: land on the call (issue #446). */
  focusTool?: boolean;
  /** Loads the conversation back to a message in one go, for a jump to one not loaded (issue #446). */
  onLoadBackTo?: (messageId: number) => void;
  /** The message jumped to is drawn only with tool calls shown: switch them on (issue #446). */
  onReveal?: () => void;
  /** Opens a question in Waiting for you. */
  onOpenQuestion?: (id: number) => void;
  /** Opens Waiting for you on what a session asked: a permission prompt's line (issue #350). */
  onOpenWaitingFor?: (sessionId: string, inChat?: boolean) => void;
  /** Opens a board thread of this conversation's project in the Board view; none: the project has no board. */
  onOpenBoardThread?: (threadId: string, repo?: string) => void;
  /** Opens the side panel on the Browser tab (issue #749); none: no browser here (not the desktop app). */
  onShowBrowser?: () => void;
  /** The session's name colour (issue #269): its own messages get the message box's tint; undefined: no tint. */
  tint?: CSSProperties;
  /** Draws a Ledung Helper card (docs/steps/ledung-helper.md); none: cards are not shown. */
  renderCard?: (card: HelperCard, answered: boolean, messageId?: number) => ReactNode;
  /** Under the last message, kept at the end: the setup step's own card in the helper's chat; footerKey changes with it. */
  footer?: ReactNode;
  footerKey?: string;
  /** Who the session's own messages are from: "Claude", or "Ledung Helper" in the helper's chat. */
  assistantName?: string;
  /** No pinned strip with the person's last message (the helper's chat on a phone, acceptance round 1 check 17). */
  noPin?: boolean;
  /** Every new message, card or approval brought into view (the helper's chat, acceptance round 2 check 17). */
  follow?: boolean;
  /** The session is in a turn: its last turn's cards wait for the turn's end (the helper's chat, round 3 check 20). */
  turnOpen?: boolean;
}) {
  const { messages, permissions, showTechnical, sessionId, hasEarlier } = props;
  // A manager's conversation also shows the questions of its sessions it handles, by when they were asked (issue #61),
  // with technical messages or when opened at one (issue #112).
  const earliest = hasEarlier ? messages[0]?.at ?? null : null;
  // The helper's chat shows a turn's reply only (acceptance round 4); every other chat as it was.
  const base = useMemo(() => (props.renderCard ? helperTurns(toItems(messages), props.turnOpen) : placeCards(toItems(messages), props.turnOpen)), [messages, props.turnOpen, props.renderCard]);
  const focus = props.focusQuestion ?? null;
  const woven = useMemo(
    () => (sessionId ? shownWoven(wovenQuestions(Object.values(props.questions), sessionId, earliest), showTechnical, focus) : []),
    [props.questions, sessionId, earliest, showTechnical, focus],
  );
  const items = useMemo(
    () => insertByTime(base, woven.map((q): Item => ({ key: `q${q.id}`, at: q.askedAt, type: 'question', questionId: q.id }))),
    [base, woven],
  );
  const decisions = useMemo(() => decisionsFrom(messages), [messages]);
  const scroller = useRef<HTMLDivElement>(null);
  // Only the end of a long conversation is drawn, and earlier batches as the reader scrolls up (issue #233). firstKey:
  // the first item drawn once the reader has scrolled up; null: the latest TAIL, following new messages.
  const [firstKey, setFirstKey] = useState<string | null>(null);
  const indexOfKey = useMemo(() => new Map(items.map((it, i) => [it.key, i])), [items]);
  // The person's latest message sticks to the top once it has scrolled above it (issue #102). The copy that sticks
  // sits in a spot of no height just before the message, so showing or cutting it never moves the chat's place.
  const own = useMemo(() => lastOwnMessage(items) as Extract<Item, { type: 'user' }> | null, [items]);
  const pinSpot = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(false);
  const updatePinned = () => {
    const el = scroller.current, msg = pinSpot.current?.nextElementSibling;
    setPinned(!!el && !!msg && msg.getBoundingClientRect().top < el.getBoundingClientRect().top);
  };
  const showWhole = () => {
    const el = scroller.current, msg = pinSpot.current?.nextElementSibling;
    if (!el || !msg) return;
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const top = el.scrollTop + msg.getBoundingClientRect().top - el.getBoundingClientRect().top - parseFloat(getComputedStyle(el).paddingTop);
    el.scrollTo({ top, behavior: reduced ? 'auto' : 'smooth' });
  };
  const stick = useRef(true);
  /** How far the reader is from the chat's end, kept for a resize. */
  const distance = useRef(0);
  /** The question already scrolled to, so later messages don't pull the view away again or back to it. */
  const focused = useRef<string | null>(null);
  const focusMessage = props.focusMessage ?? null;
  const focusTool = !!props.focusTool;
  /** What is jumped to, by name: the question, or the message (and whether at its tool call). */
  const target = focus !== null ? `q:${focus}` : focusMessage !== null ? `m:${focusMessage}${focusTool ? ':t' : ''}` : null;
  /** The first message "Load earlier" was asked from while looking for the question, so it is asked once per batch. */
  const loadingFrom = useRef<number | null>(null);

  // The helper's chat keeps its newest thing in view, also as a card grows (a listing coming in) after it showed.
  const lastKey = items.at(-1)?.key;
  useEffect(() => {
    if (!props.follow) return;
    stick.current = true;
    const timers = [0, 300, 900].map((ms) => setTimeout(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, ms));
    return () => timers.forEach(clearTimeout);
  }, [props.follow, lastKey, props.footerKey, items.length]);
  // A chat left by a waiting line's Open comes back at that line (issue #350, acceptance round 1 point 2).
  const returnPlace = sessionId && focus === null && focusMessage === null ? peekReturnPlace(sessionId) : undefined;
  // The question or reply it was opened at is always drawn, and so is everything after it; so is the line returned to.
  // Counted in messages that show (issue #329): a tool-heavy chat's hidden calls don't use up the window.
  const showsWith = (i: number, technical: boolean) => {
    const it = items[i]!;
    return draws(it, {
      showTechnical: technical,
      question: it.type === 'question' ? props.questions[it.questionId] : undefined,
      live: it.type === 'permission' ? permissions[it.permissionId] : undefined,
      decision: it.type === 'permission' ? decisions.get(it.permissionId) : undefined,
      renderCard: props.renderCard,
      onShowBrowser: props.onShowBrowser,
    });
  };
  const shows = (i: number) => showsWith(i, showTechnical);
  // The item a message jump lands on: any item made from the message, not only a reply's first text (issue #446).
  const focusAt = focusMessage === null ? -1
    : focusedItem(items, focusMessage, focusTool, (it) => it.type === 'tool' || it.type === 'permission' || (it.type === 'assistant' && it.sub), shows);
  const mustShow = focus !== null
    ? items.findIndex((it) => it.type === 'question' && it.questionId === focus)
    : focusMessage !== null ? focusAt
    : returnPlace ? indexOfKey.get(returnPlace.key) ?? -1 : -1;
  // FROM_TOP: drawn from the very first item, so messages "Load earlier" adds above it are drawn too (self-check 2).
  const keyed = firstKey === null ? undefined : firstKey === FROM_TOP ? 0 : indexOfKey.get(firstKey);
  const start = windowStart(keyed ?? tailStart(items.length, shows), items.length, mustShow);
  const keyAt = (i: number) => (i === 0 ? FROM_TOP : items[i]!.key);
  const ownAt = own ? items.indexOf(own) : -1;
  /** Where the reader was before a batch above was drawn, so drawing it doesn't move what they see. */
  const before = useRef<{ top: number; height: number } | null>(null);
  /** The pinned message's "show it whole" from above the drawn part: draw down from it first, then scroll to it. */
  const revealOwn = useRef(false);
  /** Until then the drawn part neither grows nor is let go: a smooth scroll to the pinned message is under way. */
  const holdUntil = useRef(0);
  const drawEarlier = () => {
    const el = scroller.current;
    if (!el || start === 0 || Date.now() < holdUntil.current) return;
    before.current = { top: el.scrollTop, height: el.scrollHeight };
    setFirstKey(keyAt(stepUp(start, shows)));
  };
  useLayoutEffect(() => {
    const el = scroller.current, was = before.current;
    before.current = null;
    // Absolute, not added to: a browser that keeps the place itself (scroll anchoring) has already got there.
    if (el && was) el.scrollTop = was.top + (el.scrollHeight - was.height);
    if (revealOwn.current && pinSpot.current) {
      revealOwn.current = false;
      showWhole();
    }
  }, [start]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (returnPlace && sessionId && messages.length > 0) {
      dropReturnPlace(sessionId);
      const line = el.querySelector(`[data-key="${CSS.escape(returnPlace.key)}"]`);
      if (line) {
        el.scrollTop = returnScrollTop(el.scrollTop, line.getBoundingClientRect().top - el.getBoundingClientRect().top, returnPlace.offset);
        // Kept off the end: the effect below and a resize keep this place, not the chat's end.
        focused.current = `return:${returnPlace.key}`;
        stick.current = false;
        distance.current = distanceFromBottom(el.scrollHeight, el.scrollTop, el.clientHeight) ?? 0;
        // The drawn part stays as it is, the line in it, now the place is no longer kept.
        if (firstKey === null) setFirstKey(keyAt(start));
        updatePinned();
        return;
      }
    }
    // Only once the history is in: before that the cards of other sessions are all there is, and the place would be lost.
    if (target !== null && focused.current !== target && messages.length > 0) {
      // Loaded, but drawn only with tool calls shown: they are switched on, and the next round finds it drawn.
      if (focusAt >= 0 && !shows(focusAt) && !showTechnical && showsWith(focusAt, true) && props.onReveal) {
        props.onReveal();
        return;
      }
      const card = el.querySelector(focus !== null ? `#qc-${focus}` : '.mc-focus > *');
      if (card) {
        focused.current = target;
        stick.current = false;
        card.scrollIntoView({ block: 'center' });
        return;
      }
      // Not loaded yet: load earlier messages until it is, or there are none left; a message in one go (issue #446).
      const first = messages[0]?.id ?? null;
      if (first !== null && hasEarlier && loadingFrom.current !== first && focusAt < 0) {
        loadingFrom.current = first;
        if (focusMessage !== null && focusMessage < first && props.onLoadBackTo) props.onLoadBackTo(focusMessage);
        else props.onLoadEarlier();
      }
    }
    if (stick.current) el.scrollTop = el.scrollHeight;
    updatePinned();
  }, [items, showTechnical, target, hasEarlier, props.footerKey]);

  useEffect(() => {
    // A conversation opened at a question stays there; any other opens at its end.
    stick.current = focused.current === null;
  }, [messages.length === 0]);

  // Moving the tab to another window or rotating a phone resizes the scroller, briefly to no height; keep the reader's place
  // (distance, declared above).
  // The size last restored at. A narrower column (the Files pane opened or dragged wider, issue #198) makes the browser
  // move the text itself, with a scroll event before the observer runs; taken as the reader's, it unstuck the chat
  // from its end. A scroll at a size not yet restored at is left to the observer.
  const restoredAt = useRef({ width: -1, height: -1 });
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (el.clientHeight <= 0) return;
      el.scrollTop = restoredScrollTop(stick.current, distance.current, el.scrollHeight, el.clientHeight);
      restoredAt.current = { width: el.clientWidth, height: el.clientHeight };
      updatePinned();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  /** A waiting line's Open, keeping where the line is on screen first, so Back comes to it again. */
  function leaving<A extends unknown[]>(key: string, open: ((...a: A) => void) | undefined): ((...a: A) => void) | undefined {
    if (!open) return undefined;
    return (...a: A) => {
      const el = scroller.current, line = el?.querySelector(`[data-key="${CSS.escape(key)}"]`);
      if (sessionId && el && line) keepReturnPlace(sessionId, { key, offset: line.getBoundingClientRect().top - el.getBoundingClientRect().top });
      open(...a);
    };
  }

  return (
    <div
      className="messages"
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        if (el.clientWidth !== restoredAt.current.width || el.clientHeight !== restoredAt.current.height) return;
        const d = distanceFromBottom(el.scrollHeight, el.scrollTop, el.clientHeight);
        if (d === null) return;
        distance.current = d;
        stick.current = isStuck(d);
        updatePinned();
        // Back at the end: the earlier batches are let go; near the top: the next batch up is drawn.
        // Not while it scrolls up to the pinned message: it starts at the end.
        if (stick.current && firstKey !== null && Date.now() > holdUntil.current) setFirstKey(null);
        // Off the end: the drawn part stays put, so a new message at the bottom doesn't let go of one at the top and
        // move what the reader sees (self-check 1: Safari on a phone doesn't keep the place itself).
        else if (!stick.current && firstKey === null) setFirstKey(keyAt(start));
        else if (!stick.current && el.scrollTop < NEAR_TOP) drawEarlier();
      }}
    >
      {start > 0 ? (
        <button className="load-earlier" onClick={drawEarlier}>Show earlier messages</button>
      ) : props.hasEarlier && (
        <button className="load-earlier" onClick={props.onLoadEarlier}>Load earlier messages</button>
      )}
      {own && ownAt >= 0 && ownAt < start && (
        // The person's latest message is above the drawn part, so above the screen: it sticks to the top.
        <div className="pin-spot">
          <PinnedMessage text={own.text} at={own.at} userName={props.userName} onShowWhole={() => {
            revealOwn.current = true;
            holdUntil.current = Date.now() + 2000;
            before.current = null;
            setFirstKey(keyAt(windowStart(start, items.length, ownAt)));
          }} />
        </div>
      )}
      {items.slice(start).map((item, n) => (
        <Fragment key={item.key}>
          {item === own && (
            <div className="pin-spot" ref={pinSpot}>
              {pinned && !props.noPin && <PinnedMessage text={own.text} at={own.at} userName={props.userName} onShowWhole={showWhole} />}
            </div>
          )}
          <FocusMark on={start + n === focusAt}>
          <MessageItem
            item={item}
            showTechnical={showTechnical}
            userName={props.userName}
            tint={props.tint}
            sessionId={sessionId}
            onQuote={props.onQuote}
            onOpenFile={props.onOpenFile}
            onOpenBoardThread={props.onOpenBoardThread}
            onShowBrowser={item.type === 'tool' && showsInBrowser(item.name) ? props.onShowBrowser : undefined}
            onOpenQuestion={item.type === 'waiting' ? leaving(item.key, props.onOpenQuestion) : props.onOpenQuestion}
            onOpenWaitingFor={item.type === 'waiting' ? leaving(item.key, props.onOpenWaitingFor) : undefined}
            titleOf={item.type === 'question' || item.type === 'permission' || item.type === 'waiting' ? props.titleOf : undefined}
            question={item.type === 'question' ? props.questions[item.questionId]
              : item.type === 'waiting' && item.line.item === 'question' ? props.questions[Number(item.line.ref)] : undefined}
            focused={item.type === 'question' && item.questionId === focus}
            live={item.type === 'permission' ? permissions[item.permissionId]
              : item.type === 'waiting' && item.line.item === 'permission' ? permissions[item.line.ref] : undefined}
            decision={item.type === 'permission' ? decisions.get(item.permissionId) : undefined}
            renderCard={item.type === 'card' || item.type === 'reply' || item.type === 'permission' ? props.renderCard : undefined}
            assistantName={props.assistantName}
          />
          </FocusMark>
        </Fragment>
      ))}
      {props.footer}
    </div>
  );
});

/**
 * The message a jump landed on (issues #369, #446), marked and scrolled to: a box of its own that adds no box to the
 * list's layout (display: contents), so any kind of item can be marked without each drawing its own mark.
 */
function FocusMark({ on, children }: { on: boolean; children: ReactNode }) {
  return on ? <div className="mc-focus">{children}</div> : <>{children}</>;
}

/** The person's latest message while it sticks: cut to a few lines with a fade when longer; a click shows it whole. */
function PinnedMessage(props: { text: string; at: number; userName: string; onShowWhole: () => void }) {
  const body = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (el) setCut(el.scrollHeight > el.clientHeight + 1);
  }, [props.text]);
  return (
    <div className="pinned-strip">
      <div
        className="msg user pinned"
        role="button"
        tabIndex={0}
        title="Show your whole message"
        onClick={props.onShowWhole}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            props.onShowWhole();
          }
        }}
      >
        <div className="msg-meta"><span className="who">{props.userName}</span><time className="time">{formatTime(props.at)}</time></div>
        <div className="msg-body"><div ref={body} className={`plain pinned-text${cut ? ' cut' : ''}`}>{props.text}</div></div>
      </div>
    </div>
  );
}

/** An image the person sent (issue #128): a thumbnail that opens in the file viewer; one no longer there says so. */
function SentImage({ sessionId, name, n, onOpen }: { sessionId: string; name: string; n: number; onOpen?: (path: string) => void }) {
  const [gone, setGone] = useState(false);
  if (gone) return <span className="msg-image-gone muted">[image {n} is no longer there]</span>;
  return (
    <img
      src={sentImageUrl(sessionId, name)} alt={`Image ${n}`} loading="lazy" title="Open the image"
      onClick={() => onOpen?.(`${SENT_IMAGE_PREFIX}${name}`)} onError={() => setGone(true)}
    />
  );
}

interface ItemProps {
  item: Item;
  showTechnical: boolean;
  userName: string;
  tint?: CSSProperties;
  sessionId?: string;
  onQuote?: (who: string, at: number, text: string) => void;
  onOpenFile?: (path: string) => void;
  onOpenBoardThread?: (threadId: string, repo?: string) => void;
  /** Set only on a browser_open or browser_screenshot line, in the desktop app. */
  onShowBrowser?: () => void;
  onOpenQuestion?: (id: number) => void;
  onOpenWaitingFor?: (sessionId: string, inChat?: boolean) => void;
  titleOf?: (id: string) => string;
  /** The question of a question item, as it is now. */
  question?: QuestionInfo;
  /** A question item's question is the one to scroll to (issue #61), or an assistant item's message is (issue #369). */
  focused: boolean;
  /** A permission item's live request, while there is one. */
  live?: PermissionInfo;
  /** A permission item's decision, once made. */
  decision?: Decision;
  renderCard?: (card: HelperCard, answered: boolean, messageId?: number) => ReactNode;
  assistantName?: string;
}

/** Same keys with the same values; a tool's result one level down, since each history rebuild makes it anew. */
function sameFields(a: object | undefined, b: object | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length
    && keys.every((k) => x[k] === y[k] || (k === 'result' && sameFields(x[k] as object | undefined, y[k] as object | undefined))
      || ((k === 'images' || k === 'mids') && String(x[k]) === String(y[k])));
}

/**
 * The history's items are built anew whenever a message arrives; a message is redrawn only when what it shows
 * changed (issue #323), not on every new message or key press.
 */
function sameItem(a: ItemProps, b: ItemProps): boolean {
  const keys = Object.keys(a) as (keyof ItemProps)[];
  return keys.length === Object.keys(b).length
    && keys.every((k) => (k === 'item' || k === 'decision' ? sameFields(a[k], b[k]) : a[k] === b[k]));
}

const MessageItem = memo(function MessageItem(props: ItemProps) {
  const { item, showTechnical, sessionId } = props;
  if (!draws(item, props)) return null;
  const time = <time className="time">{formatTime(item.at)}</time>;
  const quote = (who: string, text: string) =>
    props.onQuote && (
      <button className="quote-button" title="Quote this message in your reply" onClick={() => props.onQuote!(who, item.at, text)}>
        Quote
      </button>
    );
  switch (item.type) {
    case 'user': {
      // Ledung's fixed sentence is for the model, not the reader (issue #64): shown only with technical
      // messages. A delivery with nothing else in its user text shows the delivered content as its body,
      // without the user's colour since none of it is the user's words.
      const text = item.byLedung && !showTechnical ? withoutContextSentence(item.text) : item.text;
      const body = text || item.context || '';
      // Board posts in a delivery get their own marked cards: who sent it, in which thread. The rest of a
      // delivery with no words from the user shows only with technical messages (issue #94).
      const segments = deliveryParts(item.byLedung, text, item.context, showTechnical);
      if (segments && !segments.length) return null;
      if (segments?.some((s) => s.type === 'board')) {
        return (
          <div className="board-delivery">
            {segments.map((s, i) => s.type === 'board'
              ? <BoardPostCard key={i} mark={s.mark} time={time} onOpenThread={props.onOpenBoardThread} />
              : (
                <div key={i} className="msg delivery answer">
                  <div className="msg-meta"><span className="who">Delivered by Ledung</span>{time}</div>
                  <div className="msg-body plain">{s.text}</div>
                </div>
              ))}
          </div>
        );
      }
      return (
        <div className={`msg ${text || item.images.length ? 'user' : 'delivery'}${item.byLedung ? ' answer' : ''}`}>
          <div className="msg-meta">
            <span className="who">{item.byLedung ? 'Delivered by Ledung' : props.userName}</span>
            {time}
            {body && quote(item.byLedung ? 'Ledung' : props.userName, body)}
          </div>
          {(body || !item.images.length) && <div className="msg-body plain">{body}</div>}
          {item.images.length > 0 && sessionId && (
            <div className="msg-images">
              {item.images.map((name, n) => <SentImage key={name} sessionId={sessionId} name={name} n={n + 1} onOpen={props.onOpenFile} />)}
            </div>
          )}
          {item.context && text && (
            <details className="delivered-context">
              <summary>Attached context (not from {props.userName})</summary>
              <div className="plain">{item.context}</div>
            </details>
          )}
        </div>
      );
    }
    case 'assistant':
      return (
        <div
          className={`msg assistant${item.sub ? ' sub' : ''}${props.tint ? ' tinted' : ''}`}
          style={props.tint}
        >
          <div className="msg-meta">
            <span className="who">{item.sub ? 'Subagent' : props.assistantName ?? 'Claude'}</span>
            {time}
            {quote(item.sub ? 'Subagent' : props.assistantName ?? 'Claude', item.text)}
          </div>
          <div className="msg-body"><Markdown text={item.text} onOpenFile={props.onOpenFile} writer={sessionId} /></div>
        </div>
      );
    case 'event':
      // A refused start's how-to (#550): numbered steps, each command in a block of its own with Copy.
      if (hasSteps(item.text)) return <div className="event steps"><SetupText text={item.text} /> {time}</div>;
      return <div className={item.text.includes('\n') ? 'event lines' : 'event'}>{item.text} {time}</div>;
    case 'waiting':
      return <WaitingLineRow {...props} line={item.line} time={time} />;
    case 'card':
      return <div className="helper-card-row">{props.renderCard!(item.card, item.answered)}</div>;
    case 'reply':
      return (
        <>
          <div className={`msg assistant${props.tint ? ' tinted' : ''}`} style={props.tint}>
            <div className="msg-meta"><span className="who">{props.assistantName ?? 'Ledung Helper'}</span>{time}{quote(props.assistantName ?? 'Ledung Helper', item.text)}</div>
            <div className="msg-body"><Markdown text={item.text} onOpenFile={props.onOpenFile} writer={sessionId} /></div>
          </div>
          {item.card && props.renderCard && <div className="helper-card-row">{props.renderCard(item.card, item.answered, item.messageId)}</div>}
        </>
      );
    // A "!" command and its output, as Claude got it (issue #212).
    case 'shell': {
      const b = item.block;
      const footer = shellFooter(b);
      return (
        <div className="msg user shell">
          <div className="msg-meta"><span className="who">{props.userName} ran</span>{time}</div>
          <pre className="shell-output"><span className="shell-command">$ {b.command}</span>{b.stdout ? `
${b.stdout.replace(/\s+$/, '')}` : ''}{b.stderr ? <span className="shell-stderr">{`
${b.stderr.replace(/\s+$/, '')}`}</span> : null}</pre>
          <div className={`shell-footer${footer.problem ? ' problem' : ''}`}>{footer.text}</div>
        </div>
      );
    }
    case 'question': {
      const q = props.question;
      if (!q) return null;
      return (
        <QuestionCard
          question={q}
          userName={props.userName}
          onOpenFile={props.onOpenFile}
          titleOf={props.titleOf}
          from={sessionId && q.sessionId !== sessionId ? props.titleOf?.(q.sessionId) ?? 'another session' : undefined}
          focus={props.focused}
          onOpenInDesk={props.onOpenQuestion && (() => props.onOpenQuestion!(q.id))}
        />
      );
    }
    case 'divider':
      return <div className="divider"><span>{item.text}</span> {time}</div>;
    case 'note':
      return <div className={`note${item.technical ? ' technical' : ''}`}>{item.text} {time}</div>;
    case 'tool':
      // The manager's own board posts are always shown (marked), not only with the technical messages.
      if (isBoardPostTool(item.name) && !item.sub) {
        const post = boardPostMark(item.input);
        const mark = { kind: 'out' as const, service: '', author: '', project: null, threadId: post.threadId, repo: post.repo ?? postedBoard(item.result?.text), title: post.title, to: post.to || 'the thread', text: post.text, note: '' };
        return (
          <div className={`board-delivery${item.result?.isError ? ' failed' : ''}`}>
            <BoardPostCard mark={mark} time={time} onOpenThread={props.onOpenBoardThread} />
            {item.result && <div className={`note board-result${item.result.isError ? ' failed' : ''}`}>{item.result.text.slice(0, 400)}</div>}
          </div>
        );
      }
      return (
        <details className={`tool${item.result?.isError ? ' failed' : ''}`}>
          <summary>
            <span className="tool-name">{item.name}</span>
            {props.onShowBrowser && (
              // On the line, before the address so a long one can't cut it off; the click doesn't fold the call open
              // (Simon's review of #749).
              <button className="link show-browser" onClick={(e) => { e.preventDefault(); e.stopPropagation(); props.onShowBrowser!(); }}>Show in browser</button>
            )}
            {' '}<span className="tool-summary">{toolSummary(item.name, item.input)}</span> {time}
          </summary>
          <pre className="tool-input">{JSON.stringify(item.input, null, 2)}</pre>
          {item.result && <pre className="tool-result">{item.result.text.slice(0, 20000)}</pre>}
          {item.result && item.result.cut > 0 && <div className="note technical tool-cut">{cutNote(item.result.cut)}</div>}
        </details>
      );
    case 'permission': {
      const live = props.live;
      // In the Ledung Helper's chat, in plain words (docs/steps/ledung-helper.md).
      if (live?.status === 'pending') return <PermissionCard permission={live} managerTitle={props.titleOf?.(live.addressedTo)} plain={props.renderCard ? helperApprovalText(live.toolName, live.input, live.sensitive ?? null) : null} />;
      const d = props.decision;
      // In the helper's chat, a plain line, never a tool's name (acceptance round 6, 16).
      if (props.renderCard && d?.behavior === 'denied') return <div className="note decision denied">{helperDeclinedText(item.toolName, item.input)} {time}</div>;
      const by = d && d.by !== 'user' && d.by !== 'simon' && d.by !== 'ledung' ? ` by manager "${props.titleOf?.(d.by) ?? 'manager'}"` : '';
      const label = d ? `${DECIDED[d.behavior] ?? d.behavior}${d.scope === 'session' ? ' for this session' : ''}${by}` : 'Asked';
      return (
        <div className={`note decision ${d?.behavior ?? ''}`}>
          {label}: {item.toolName} <span className="tool-summary">{toolSummary(item.toolName, item.input)}</span>
          {d?.message && d.behavior === 'denied' ? ` (“${d.message}”)` : ''} {time}
        </div>
      );
    }
  }
}, sameItem);

/**
 * A "Waiting for you" line (issue #350): drawn from the item as the page has it now, else as Ledung stored it (an older
 * item the page has not loaded). Plain text only (Done looks like 5). A question's Open stays once it is answered and
 * leads to its page; a decided permission prompt has no page, so its Open goes.
 */
function WaitingLineRow(props: ItemProps & { line: WaitingLine; time: ReactNode }) {
  const titleOf = props.titleOf;
  const l = props.question ? questionLine(props.question, props.userName, (id) => titleOf?.(id))
    : props.live ? permissionLine(props.live, props.userName, (id) => titleOf?.(id))
    : props.line;
  const outcome = lineOutcome(l);
  // A prompt with the manager isn't in Waiting for you: its Open goes to the asking session's chat, where it can be
  // decided (re-review of #350, finding 2).
  const open = l.item === 'question'
    ? props.onOpenQuestion && (() => props.onOpenQuestion!(Number(l.ref)))
    : l.state === 'waiting' && props.onOpenWaitingFor ? () => props.onOpenWaitingFor!(l.sessionId, !!l.toManager) : undefined;
  return (
    <div className={`waiting-line ${l.state}`} data-key={props.item.key}>
      <span className="waiting-line-text">
        {!outcome && <strong>{lineLead(l)}: </strong>}
        {lineHead(l)}
        {outcome && <span className="waiting-line-outcome"> · {outcome}{l.at ? ` · ${formatTime(l.at)}` : ''}</span>}
      </span>
      {open && <> · <button className="link waiting-line-open" title={l.item === 'permission' && l.toManager ? `Decide it in ${titleOf?.(l.sessionId) ?? 'its session'}'s chat` : outcome ? 'Open it in Waiting for you' : 'Answer it in Waiting for you'} onClick={open}>Open</button></>}
      {/* One time: when it was asked while it waits, when it was decided after (Done looks like 3). */}
      {!outcome && <>{' '}{props.time}</>}
    </div>
  );
}
