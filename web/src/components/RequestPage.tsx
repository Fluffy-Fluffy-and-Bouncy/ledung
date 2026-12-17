// One request page built from blocks (issue #502, docs/steps/request-blocks.md; Simon approved the design 2026-11-23,
// question #2262). Blocks in a fixed order (D1): Context, Evidence, Decisions, Sign-off. Each decision is the question
// desk's options, stacked (Simon, 2026-11-24); one bar floating at the bottom of the question, at every width, says what
// is still open and holds the note, Send and Withdraw (issue #682, replacing the rail on the right). Since D2 (2026-11-24) every question, review and screenshot question opens
// here, not only requests. Everything is sent at once (D3: every decision and the sign-off first); the
// draft is kept in Ledung as the person goes (D4). Everything a session wrote is shown as text or through Markdown,
// never as HTML (design section 8).
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { projectLabel, type QuestionInfo, type SideChatAnswer } from '../../../src/shared/protocol.ts';
import { isRequest, requestModel, type RequestDecision } from '../../../src/shared/requests.ts';
import { VERDICT_LABEL, VERDICTS } from '../../../src/shared/shots.ts';
import { findTickets } from '../../../src/shared/tickets.ts';
import { plainColours } from '../../../src/shared/chat-colours.ts';
import { api } from '../api.ts';
import { questionLabel } from '../nameTint.ts';
import { answerIntoDraft, draftParts, emptyRequestDraft, isEmptyDraft, nextOpen, onDraftChanged, openParts, readDraft, rebaseDraft, requestDrafts, sameDraft, type RequestDraft } from '../requestDraft.ts';
import { emptyDraft as emptyShotDraft, type ShotDraft } from '../shotDrafts.ts';
import { requestKey } from '../requestKeys.ts';
import { NARROW_QUERY } from '../sidebarSize.ts';
import { growNote } from '../noteGrow.ts';
import { usePlainTyping } from '../usePlainTyping.ts';
import { useRoving } from '../roving.ts';
import { onMac } from './MacroChips.tsx';
import type { Item } from '../waitingLists.ts';
import { RunLine } from './FlowRuns.tsx';
import { Markdown } from './Markdown.tsx';
import { OptionsDesk } from './OptionsDesk.tsx';
import { formatTime } from './MessageList.tsx';
import { imageUrl } from './ProjectImage.tsx';
import { RefersTo } from './RefersTo.tsx';
import { ReviewSections } from './ReviewView.tsx';
import { EvidenceBlock, MEDIA_OR_LOG, evidenceImages as imagesOf } from './EvidenceBlock.tsx';
import { evidenceFiles as filesOf, signsOff } from '../../../src/shared/questions.ts';
import { ScreenshotView } from './ScreenshotView.tsx';
import { SideChat } from './SideChat.tsx';
import { Withdraw } from './Withdraw.tsx';
import type { DeskContext } from './WaitingView.tsx';

/** How long the page waits after the last change before it keeps the draft in Ledung. */
const SAVE_AFTER_MS = 600;

/** Keys pressed while the page is open (as the desk's own pages take them). */
function useKeys(handler: (e: KeyboardEvent, inText: boolean) => void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      ref.current(e, !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.tagName === 'SELECT'));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}

const partId = (key: string) => `d:${key}`;
// The note boxes are plain prose, said outright (#685): on Martin's phone the one-row note in the answer bar opened as a
// phone-number field. Nothing on the box said what it holds, so the browser and its autofill guessed from the shape and
// the words around it. inputMode asks for the normal keyboard; autoComplete="off" keeps contact and phone suggestions away.
const NOTE_FIELD = { inputMode: 'text', autoComplete: 'off' } as const;

/** Whether the screen is phone-narrow, following it as it changes (the bar's note says less there, issue #682). */
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof matchMedia === 'function' && matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia(NARROW_QUERY);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

export function RequestPage({ ctx, item, list, onAnswered }: { ctx: DeskContext; item: Item; list: Item[]; onAnswered: (id: number) => void }) {
  const typing = usePlainTyping();
  const { props, nameOf, titleOf, tintOf, settingsOf, header } = ctx;
  const { q, v, project, tier } = item;
  const open = q.status === 'open';
  const m = useMemo(() => requestModel(q), [q.id, q.details, q.shots]);
  const kept = isRequest(q);
  const [draft, setDraftState] = useState<RequestDraft>(() => requestDrafts.get(q.id) ?? emptyRequestDraft());
  // When the draft was last kept, and whether that was on another device (picked up here, acceptance round 2).
  const [savedAt, setSavedAt] = useState<{ at: number; elsewhere: boolean } | null>(null);
  const [loaded, setLoaded] = useState(!kept || !open);
  // Why the draft kept in Ledung couldn't be read, and the try it is on: nothing is saved until a read succeeds, so a
  // refused or failed read never overwrites the draft (acceptance round 1 found it overwritten while "Draft saved" showed).
  const [readError, setReadError] = useState('');
  const [readTry, setReadTry] = useState(0);
  const draftNow = useRef(draft);
  draftNow.current = draft;
  // The version in Ledung this page last read or saved, and what it held; null until the first read succeeds.
  const base = useRef<{ draft: RequestDraft; at: number | null } | null>(null);
  // Reads and saves one at a time, in order, so a save always carries the version it was made over.
  const chain = useRef<Promise<void>>(Promise.resolve());
  const saveRef = useRef<() => void>(() => {});
  const [shotsAt, setShotsAt] = useState<number | null>(null);
  const [evidenceShown, setEvidenceShown] = useState<number | null>(null);
  // The bar's "…" menu, which holds Withdraw (issue #682).
  const [moreOpen, setMoreOpen] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const deskRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrow();
  const idx = list.findIndex((i) => i.q.id === q.id);
  const step = (d: number) => { const t = list[idx + d]; if (idx >= 0 && t) props.onOpenQuestion(t.q.id); };

  // A change is made on the draft this render showed; it goes onto the newest one, which another device's picks may
  // have reached in between, so it never puts their old values back.
  const setDraft = (changed: RequestDraft) => {
    const d = rebaseDraft(draft, changed, draftNow.current);
    draftNow.current = d;
    requestDrafts.set(q.id, d);
    setDraftState(d);
    setErr('');
  };
  // The draft kept in Ledung (D4). A newer version, read on opening, from another device's save or refused as stale,
  // is laid under this page's own changes part by part (rebaseDraft): what was changed here since the last read stays,
  // everything else is the newer version's. So a page left open never saves its old copy over another device's picks,
  // and a save is kept only over the version it was made from (acceptance round 2).
  useEffect(() => {
    if (!kept || !open) return;
    let live = true;
    const queue = (op: () => Promise<void>) => { chain.current = chain.current.then(() => (live ? op() : undefined)).catch(() => {}); };
    const take = (data: unknown, at: number | null, elsewhere: boolean) => {
      const keptDraft = readDraft(data) ?? emptyRequestDraft();
      const next = rebaseDraft(base.current?.draft ?? emptyRequestDraft(), draftNow.current, keptDraft);
      base.current = { draft: keptDraft, at };
      draftNow.current = next;
      requestDrafts.set(q.id, next);
      setDraftState(next);
      if (at !== null) setSavedAt({ at, elsewhere });
    };
    const read = (elsewhere: boolean) => queue(async () => {
      try {
        const r = await api.requestDraft(q.id);
        if (!live) return;
        if (!base.current || r.at !== base.current.at) take(r.data, r.at, elsewhere && base.current !== null);
        setReadError('');
        setLoaded(true);
      } catch (e) {
        if (live && !base.current) setReadError(e instanceof Error ? e.message : String(e));
      }
    });
    saveRef.current = () => queue(async () => {
      const b = base.current;
      const d = draftNow.current;
      if (!b || sameDraft(d, b.draft) || (isEmptyDraft(d) && isEmptyDraft(b.draft))) return;
      try {
        const r = await api.saveRequestDraft(q.id, d, b.at);
        if (!live) return;
        setReadError('');
        if (r.ok) {
          base.current = { draft: d, at: r.at };
          setSavedAt({ at: r.at, elsewhere: false });
        } else take(r.data, r.at, true); // changed elsewhere since: laid under, and the effect below saves the result
      } catch (e) {
        if (live) setReadError(e instanceof Error ? e.message : String(e));
      }
    });
    base.current = null;
    read(false);
    // Another device kept a newer version: read it now. A missed notice (the connection was down) is made up for
    // when the page is shown again.
    const off = onDraftChanged((id, at) => { if (id === q.id && base.current && at !== base.current.at) read(true); });
    const onShow = () => { if (document.visibilityState === 'visible' && base.current) read(true); };
    document.addEventListener('visibilitychange', onShow);
    return () => { live = false; off(); document.removeEventListener('visibilitychange', onShow); saveRef.current = () => {}; };
  }, [q.id, readTry]);
  // Saved a moment after the last change, and only once the kept draft was read; a draft that says nothing new isn't.
  useEffect(() => {
    if (!kept || !open || !loaded) return;
    const t = setTimeout(() => saveRef.current(), SAVE_AFTER_MS);
    return () => clearTimeout(t);
  }, [draft, loaded]);

  // The bar's note starts at one line and grows with what is typed, up to about seven, then scrolls (issue #682).
  useLayoutEffect(() => growNote(noteRef.current, deskRef.current), [draft.note, narrow]);
  // The scroll area keeps the bar's height free at its bottom (scroll-padding), so a part jumped to, a control tabbed
  // to or the last option scrolled into view never ends up under the bar (issue #682, Done 2).
  useEffect(() => {
    const bar = barRef.current;
    const desk = deskRef.current;
    if (!bar || !desk || typeof ResizeObserver !== 'function') return;
    const ro = new ResizeObserver(() => desk.style.setProperty('--req-bar-h', `${bar.offsetHeight}px`));
    ro.observe(bar);
    return () => { ro.disconnect(); desk.style.removeProperty('--req-bar-h'); };
  }, [open, q.id]);
  // The "…" menu closes on a click anywhere outside it.
  useEffect(() => {
    if (!moreOpen) return;
    const away = (e: PointerEvent) => { if (!(e.target as Element | null)?.closest('.req-more')) setMoreOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [moreOpen]);

  const left = openParts(m, draft);
  const order = [...m.decisions.map((x) => partId(x.key)), ...(m.signOff ? ['sign-off'] : [])];
  const judged = Object.values(draft.judged).filter((j) => j?.verdict).length;
  // The sign-off's two buttons and the screenshot thumbnails are one Tab stop each, arrows inside (issue #542).
  const signRove = useRoving(2, draft.signOff.verdict === 'changes' ? 1 : 0);
  const shotRove = useRoving(q.shots?.length ?? 0, 0);

  const pick = (key: string, option: string) => setDraft({ ...draft, decisions: { ...draft.decisions, [key]: { pick: option } } });
  const setOther = (key: string, other: string) => setDraft({ ...draft, decisions: { ...draft.decisions, [key]: { other } } });
  const setSignOff = (s: RequestDraft['signOff']) => setDraft({ ...draft, signOff: s });

  // Set at once, not on the next render, so two quick presses of Ctrl+Enter never send twice (issue #542, Done 9).
  const sending = useRef(false);
  const send = async () => {
    if (!open || busy || sending.current) return;
    if (left.length) {
      setErr(`${left.length} to answer first.`);
      jump(nextOpen(order, left, null, 1));
      return;
    }
    sending.current = true;
    setBusy(true);
    setErr('');
    try {
      await api.answerRequest(q.id, draftParts(m, draft));
      requestDrafts.delete(q.id);
      onAnswered(q.id);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    } finally {
      sending.current = false;
    }
  };
  const withdraw = async () => {
    setBusy(true);
    try {
      await api.withdrawQuestion(q.id);
      requestDrafts.delete(q.id);
      onAnswered(q.id);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  /** Scrolls to a part and puts the focus in it: its first button, or its box. */
  const jump = (id: string | null) => {
    if (!id) return;
    setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`[data-part="${CSS.escape(id)}"]`);
      el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      // The part's Tab stop: the option or sign-off button that holds it (issue #542), else its box.
      el?.querySelector<HTMLElement>('[data-rove][tabindex="0"], textarea')?.focus({ preventScroll: true });
    });
  };
  // Use as answer (issue #713): the side chat's answer goes into the form, which is shown; nothing is sent.
  const useAnswer = (a: SideChatAnswer) => {
    const { draft: d, part } = answerIntoDraft(m, draftNow.current, a);
    setDraft(d);
    if (part) jump(part);
    else setTimeout(() => {
      noteRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      noteRef.current?.focus({ preventScroll: true });
    });
  };
  const currentPart = () => (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-part]')?.dataset.part ?? null;

  /** After a pick by key, the focus goes on to the next part still open, or to Send when none is (issue #542). */
  const onwards = (done: string) => {
    const next = nextOpen(order, left.filter((p) => p !== done), done, 1);
    if (next) jump(next);
    else setTimeout(focusSend);
  };
  const focusSend = () => document.querySelector<HTMLElement>('.req-bar button.primary')?.focus();
  const focusBox = (part: string) => setTimeout(() => document.querySelector<HTMLElement>(`[data-part="${CSS.escape(part)}"] textarea`)?.focus());
  /** Opens or closes an evidence image large; closing puts the focus back on its thumbnail (as the review page did). */
  const showEvidence = (i: number | null) => {
    const was = evidenceShown;
    setEvidenceShown(i);
    if (i === null && was !== null) setTimeout(() => document.querySelectorAll<HTMLElement>('.rev-thumb')[was]?.focus());
  };
  const evidenceImages = imagesOf(filesOf(q.details)).length;

  useKeys((e, inText) => {
    // Esc closes the bar's "…" menu before it goes back to the queue.
    if (moreOpen && e.key === 'Escape') { e.preventDefault(); setMoreOpen(false); return; }
    const active = document.activeElement as HTMLElement | null;
    // An unfolded text file scrolls with the arrow keys: they move in it, not to another request.
    const inLog = !!active?.closest(MEDIA_OR_LOG);
    const a = requestKey({
      key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey, shift: e.shiftKey, repeat: e.repeat,
      inText: inText || inLog,
      nothingFocused: !active || active === document.body,
      part: currentPart(),
      open,
      decisions: m.decisions.map((x) => ({ id: partId(x.key), options: x.options.length })),
      signOff: m.signOff,
      left,
      shots: shots.length,
      large: shotsAt !== null ? { kind: 'shots' } : evidenceShown !== null ? { kind: 'evidence', at: evidenceShown, count: evidenceImages } : null,
    });
    if (!a) return;
    if (a.do !== 'sidebar' && a.do !== 'conversation' && a.do !== 'step' && a.do !== 'back' && a.do !== 'blur') e.preventDefault();
    switch (a.do) {
      case 'swallow': return;
      case 'send':
        // Something still open is shown on the page, so a large view over it closes first.
        if (left.length) { setShotsAt(null); setEvidenceShown(null); }
        void send();
        return;
      case 'blur': active?.blur(); return;
      case 'back': props.onOpenQuestion(null); return;
      case 'part': jump(nextOpen(order, left.length ? left : order, currentPart(), a.dir)); return;
      case 'pick': {
        const x = m.decisions.find((d) => partId(d.key) === a.part)!;
        pick(x.key, x.options[a.option]!.key);
        onwards(a.part);
        return;
      }
      case 'other': {
        const x = m.decisions.find((d) => partId(d.key) === a.part)!;
        setOther(x.key, draft.decisions[x.key]?.other ?? '');
        focusBox(a.part);
        return;
      }
      case 'signOff':
        setSignOff({ ...draft.signOff, verdict: a.verdict });
        if (a.verdict === 'changes') focusBox('sign-off'); else onwards('sign-off');
        return;
      case 'judge': {
        // The view mounts within this key press and listens on window: the key that opened it mustn't judge there too.
        e.stopPropagation();
        const first = shots.findIndex((_, i) => !draft.judged[i]?.verdict);
        setShotsAt(first < 0 ? 0 : first);
        return;
      }
      case 'note': noteRef.current?.focus(); return;
      case 'sidebar': props.onToggleSidebar(); return;
      case 'conversation': props.onGoToConversation(q.id); return;
      case 'step': step(a.dir); return;
      case 'evidence': showEvidence(a.to); return;
      case 'enter':
        if (a.last) focusSend();
        // The top of the request's own content, so Tab goes on in reading order: evidence, options, note, Send.
        else [...document.querySelectorAll<HTMLElement>('.req-blocks :is(a[href], button, textarea, summary, [tabindex="0"]):not([tabindex="-1"])')].find((x) => !x.matches(':disabled') && x.offsetParent !== null)?.focus();
        return;
      case 'trap': {
        // The large image is a dialog: Tab stays in it, so Enter can't press something on the page behind it.
        const inside = [...document.querySelectorAll<HTMLElement>('.rev-large button')];
        const at = inside.indexOf(active as HTMLElement);
        inside[(at + (a.back ? -1 : 1) + inside.length) % inside.length]?.focus();
        return;
      }
    }
  });

  const asker = nameOf(q.sessionId);
  const tickets = settingsOf(project)?.tickets ?? undefined;
  const refLink = (r: string) => findTickets([r], tickets)[0]?.url;
  const md = (text: string) => <Markdown text={text} sessionId={q.sessionId} />;
  const posText = open
    ? q.addressedTo === 'user' ? `${idx + 1} of ${list.length} waiting` : `Manager "${titleOf(q.addressedTo)}" is handling it`
    : q.status === 'answered' ? 'Answered' : 'Withdrawn';
  const answeredBy = q.answeredBy === 'user'
    ? q.forwardedFrom !== null ? `${props.userName} (passed on by the manager)` : props.userName
    : `Manager "${titleOf(q.answeredBy ?? '')}", under its standing grant`;
  const sent = q.answerParts ?? null;
  const shots = q.shots ?? [];
  // The screenshot judge opened large takes the focus, as the evidence's large view does (issue #558 play check): a click
  // on a thumbnail leaves it there, and the thumbnails' arrow keys would move it behind the view, never reaching the
  // judge's ← / →. Closing puts it back where it was, so the arrows don't go on to another request.
  const judging = shotsAt !== null && shots.length > 0;
  const shotsView = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!judging) return;
    const from = document.activeElement as HTMLElement | null;
    shotsView.current?.focus({ preventScroll: true });
    return () => { if (from?.isConnected && from !== document.body) from.focus({ preventScroll: true }); };
  }, [judging]);
  const review = q.details?.review ?? null;
  // Any question's files since #576; an older review's in review.evidence.
  const evidenceFiles = filesOf(q.details);
  const signOffOpinions = signsOff(q.details) ? q.details?.opinions ?? [] : [];

  // The shots' large view works on a screenshot draft; its verdicts are the request's (judged by the shot's place).
  const shotDraft: ShotDraft = { ...emptyShotDraft(shots, project), judged: draft.judged };
  const verdictCount = (src: Record<number, { verdict: string | null } | undefined>) => VERDICTS
    .map((x) => [VERDICT_LABEL[x], shots.filter((_, i) => src[i]?.verdict === x).length] as const).filter(([, n]) => n > 0).map(([l, n]) => `${n} ${l}`).join(' · ');
  const sentJudged = Object.fromEntries((sent?.shots ?? []).map((s, i) => [i, s]));

  const contextBlock = (
    <section className="req-block req-context">
      <div className={`qhead name-tinted${tintOf(q.sessionId) ? ' tinted' : ''}`} style={tintOf(q.sessionId)}>
        <span className="border-label">{questionLabel(tier, project)}</span>
        <div className="meta">
          <strong>{m.preset === 'review' ? 'Review' : m.preset === 'request' ? 'Request' : 'Question'} #{q.id}</strong>
          <span className="chip">{projectLabel(project)}</span>
          <span className="muted">· <button className="link" onClick={() => props.onOpenSession(q.sessionId)}>{asker}</button> · asked {formatTime(q.askedAt)}</span>
          {q.addressedTo !== 'user' && <span className="muted">· to manager "{titleOf(q.addressedTo)}"</span>}
        </div>
        <h3>{plainColours(v.title)}</h3>
        <div className="refs">
          {review && m.signOff && <span className="chip review-chip">Review</span>}
          {open && m.parts > 1 && left.length > 0 && <span className="chip to-answer-chip">{left.length} to answer</span>}
          {shots.length > 0 && <span className="chip shot-chip">{open ? `${judged} of ${shots.length} judged` : `${shots.length} screenshot${shots.length === 1 ? '' : 's'}`}</span>}
          {v.refs.map((r) => { const url = refLink(r); return url ? <a key={r} className="chip" href={url} target="_blank" rel="noreferrer noopener">{r}</a> : <span key={r} className="chip">{r}</span>; })}
        </div>
        {q.details?.run && <RunLine run={q.details.run} project={project} />}
      </div>
      {open && q.addressedTo !== 'user' && (
        <div className="handled">Manager "{titleOf(q.addressedTo)}" is handling this. Answer it here yourself and the manager is told.</div>
      )}
      <RefersTo q={q} userName={props.userName} nameOf={nameOf} tintOf={tintOf} onOpenConversation={(s, id) => props.onGoToConversation(id, s)} onOpenMessage={props.onGoToMessage} onOpenQuestion={(id) => props.questions.some((x) => x.id === id) ? () => props.onOpenQuestion(id) : null} />
      {/* Since #576 a review may carry an issue too: the issue first, then the review's sections. */}
      {v.issue && <section className="block"><h4>The issue</h4><div className="issue prose">{md(v.issue)}</div></section>}
      {review && <ReviewSections review={review} sessionId={q.sessionId} />}
      {/* A screenshot question's options are shown, not answered: its verdicts are the answer, as on its own page. */}
      {m.preset === 'shots' && v.options.length > 0 && (
        <section className="block">
          <h4>Options <span className="opt-in">(shown; the verdicts are the answer)</span></h4>
          <ol className="slip-options">{v.options.map((o) => <li key={o.key}><strong>{o.label.replace(/\*\*/g, '')}</strong>{o.detail && <div className="prose">{md(o.detail)}</div>}</li>)}</ol>
        </section>
      )}
    </section>
  );

  const evidenceBlock = (v.evidence || evidenceFiles.length > 0 || shots.length > 0) && (
    <section className="req-block">
      <h4 className="req-head">Evidence</h4>
      {v.evidence && <details className="ev"><summary>What was checked</summary><div className="prose">{md(v.evidence)}</div></details>}
      {evidenceFiles.length > 0 && <EvidenceBlock q={q} files={evidenceFiles} shown={evidenceShown} onShow={showEvidence} heading={false} />}
      {shots.length > 0 && (
        <div className="req-shots-row">
          <div className="req-shot-thumbs" role="toolbar" aria-label="Screenshots to judge" {...shotRove.group}>
            {shots.map((s, i) => {
              const j = open ? draft.judged[i] : sentJudged[i];
              return (
                <button key={i} className="thumb" tabIndex={shotRove.tabIndex(i)} data-rove="" aria-label={`Open large to judge: ${s.group} ${s.path}`} onClick={() => setShotsAt(i)}>
                  <img src={imageUrl(q.sessionId, s.path)} alt="" />
                  <span className={`vdot${j?.verdict ? ` ${j.verdict}` : ''}${j?.note?.trim() ? ' n' : ''}`} />
                </button>
              );
            })}
          </div>
          <span className="muted">{verdictCount(open ? draft.judged : sentJudged) || (open ? 'Not judged yet: open one to judge' : sent ? 'No verdicts sent' : 'The verdicts are in the answer below')}</span>
          <button className="small" onClick={() => setShotsAt(0)}>{open ? 'Judge the screenshots' : 'Show the screenshots'}</button>
        </div>
      )}
    </section>
  );

  // Each decision is drawn as the question desk's options (Simon, 2026-11-24: "the decisions should use the same
  // layout, and be able to stack multiple of them"): the opinion borders and their legend, Cost, Other answer, and its
  // own Opinions underneath. Its title stands where the desk says "Options"; decisions stack one under the other.
  const decisionBlock = (x: RequestDecision, n: number) => {
    const a = open ? draft.decisions[x.key] : sent?.decisions?.find((d) => d.key === x.key);
    const selected = a?.pick !== undefined ? a.pick : a?.other !== undefined ? 'other' : null;
    // Answered without parts (in words, or before #502): the option whose answer it was, as the desk found it.
    const chosen = !open && !sent && m.preset === 'question' && q.answer !== null
      ? x.options.find((o) => q.answer === o.answer || q.answer!.startsWith(`${o.answer}

Note: `))?.key ?? null
      : a?.pick ?? null;
    const heading = m.preset === 'question' ? 'Options' : m.decisions.length > 1 ? `${n + 1} · ${plainColours(x.title)}` : plainColours(x.title);
    return (
      <div key={x.key} className={`req-decision${m.preset === 'question' ? ' req-question' : ''}`} data-part={partId(x.key)} role="group" aria-label={m.decisions.length > 1 ? `Decision ${n + 1} of ${m.decisions.length}: ${plainColours(x.title)}` : plainColours(x.title)}>
        <OptionsDesk
          heading={heading}
          intro={m.preset !== 'question' && x.issue ? <div className="issue prose">{md(x.issue)}</div> : undefined}
          options={x.options}
          opinions={x.opinions}
          structured={m.preset !== 'question' || v.structured}
          asker={asker}
          open={open}
          selected={selected}
          chosen={chosen}
          onPick={(key) => key === 'other' ? setOther(x.key, a?.other ?? '') : pick(x.key, key)}
          other={a?.other ?? ''}
          onOther={(text) => setOther(x.key, text)}
          otherHint={m.preset === 'question' ? 'Say it in your own words.' : 'Say it in your own words, or "not sure yet".'}
          opinionsWhenNone={m.preset === 'question' && v.structured}
          md={md}
          ariaLabel={plainColours(x.title)}
        />
        {!open && a?.other && <div className="answered-box"><div><strong>Other answer:</strong> {a.other}</div></div>}
      </div>
    );
  };

  const signOffBlock = m.signOff && (() => {
    const s = open ? draft.signOff : sent?.signOff ? { verdict: sent.signOff.verdict, note: sent.signOff.note ?? '' } : null;
    return (
      <section className="req-block" data-part="sign-off" role="group" aria-label="Sign-off">
        <h4 className="req-head">Sign-off</h4>
        {signOffOpinions.length > 0 && (
          <div className="req-opinions">{signOffOpinions.map((o, j) => <div key={j} className="req-opinion"><b>{o.who}</b>{o.why ? <div className="prose">{md(o.why)}</div> : null}</div>)}</div>
        )}
        {open ? (
          <>
            <div className="send" role="radiogroup" aria-label="Verdict" {...signRove.group}>
              {/* A choice here, not a send: only the chosen one is coloured (Send is in the rail). */}
              <button className={s?.verdict === 'accept' ? 'allow on' : 'sign-choice'} role="radio" aria-checked={s?.verdict === 'accept'} tabIndex={signRove.tabIndex(0)} data-rove="" aria-keyshortcuts="1 A" onClick={() => setSignOff({ ...draft.signOff, verdict: 'accept' })}><span className="kn" aria-hidden="true">1</span>Accepted</button>
              <button className={s?.verdict === 'changes' ? 'deny on' : 'sign-choice'} role="radio" aria-checked={s?.verdict === 'changes'} tabIndex={signRove.tabIndex(1)} data-rove="" aria-keyshortcuts="2 C" onClick={() => setSignOff({ ...draft.signOff, verdict: 'changes' })}><span className="kn" aria-hidden="true">2</span>Changes needed</button>
            </div>
            <label className="muted rev-box-label" htmlFor={`req-sign-${q.id}`}>{s?.verdict === 'changes' ? 'What needs changing (required)' : 'A note with the sign-off (optional)'}</label>
            <textarea {...typing} {...NOTE_FIELD} id={`req-sign-${q.id}`} className="box" value={draft.signOff.note} onChange={(e) => setSignOff({ ...draft.signOff, note: e.target.value })} />
          </>
        ) : s ? (
          <div className={`rev-verdict ${s.verdict === 'accept' ? 'accepted' : 'changes'}`}>
            <strong>{s.verdict === 'accept' ? 'Accepted' : 'Changes needed'}</strong>
            {s.note && <div className="rev-verdict-text">{s.note}</div>}
          </div>
        ) : null}
      </section>
    );
  })();

  const doneBlock = !open && (
    <section className="req-block">
      <h4 className="req-head">{q.status === 'answered' ? 'Answer' : 'Withdrawn'}</h4>
      {q.status === 'answered' ? (
        <div className="answered-box">
          <div><strong>{answeredBy}</strong> · {formatTime(q.answeredAt ?? q.askedAt)} · {q.deliveredAt ? `delivered ${formatTime(q.deliveredAt)}` : 'not delivered yet: it goes in as soon as the session is free'}</div>
          {sent?.note && <div className="prose">Note: {sent.note}</div>}
          {/* Without parts (answered in words, or before #502) the text is all there is. */}
          {!sent && <pre className="shot-answer">{q.answer}</pre>}
        </div>
      ) : <div className="answered-box withdrawn"><div className="muted">Withdrawn{q.withdrawnReason ? `: ${q.withdrawnReason}` : ''}</div></div>}
    </section>
  );

  const mac = onMac();
  const sendShortcut = mac ? 'Meta+Enter' : 'Control+Enter';
  const draftStatus: ReactNode = kept && open && readError ? (
    <div className="error req-saved" role="alert">
      {loaded ? "The draft couldn't be saved" : "The draft kept in Ledung couldn't be read, so nothing here is saved yet"}: {readError}{' '}
      {!loaded && <button type="button" className="link" onClick={() => { setReadError(''); setReadTry(readTry + 1); }}>Try again</button>}
    </div>
  ) : kept && <div className="muted req-saved">{savedAt ? `${savedAt.elsewhere ? 'Draft updated from another device' : 'Draft saved'} ${formatTime(savedAt.at)}` : loaded ? 'Draft kept as you go' : 'Reading the draft…'}</div>;
  // "Your answer" as one bar floating at the bottom of the question, at every width (issue #682; Martin approved the
  // mockup, question #2612): what is still open as a short checklist that jumps to each part, the note, Send with
  // "needs N more", and Withdraw under "…". It sticks to the bottom of the scrolling question, so it stays in view, and
  // comes to rest under the last block at the end; the scroll area keeps its height free (below) so nothing that is
  // scrolled or tabbed to lands under it.
  const bar: ReactNode = open && (
    <div ref={barRef} className="req-bar" role="group" aria-label="Your answer">
      <div className="req-bar-card">
        <div className="req-bar-top">
          <h4 className="req-head">Your answer</h4>
          <ul className="req-parts">
            {shots.length > 0 && (
              <li className={judged === shots.length ? 'done' : ''}>
                <button className="req-part" onClick={() => { const first = shots.findIndex((_, i) => !draft.judged[i]?.verdict); setShotsAt(first < 0 ? 0 : first); }}><span aria-hidden="true">{judged === shots.length ? '✓' : '○'}</span> Screenshots {judged} of {shots.length}</button>
              </li>
            )}
            {m.decisions.map((x) => {
              const done = !left.includes(partId(x.key));
              const a = draft.decisions[x.key];
              return (
                <li key={x.key} className={done ? 'done' : ''}>
                  <button className="req-part" onClick={() => jump(partId(x.key))}><span aria-hidden="true">{done ? '✓' : '○'}</span> {m.preset === 'question' ? 'Your pick' : plainColours(x.title)}{done && a?.pick ? `: ${a.pick}` : done ? ': other' : ''}</button>
                </li>
              );
            })}
            {m.signOff && (
              <li className={left.includes('sign-off') ? '' : 'done'}>
                <button className="req-part" onClick={() => jump('sign-off')}><span aria-hidden="true">{left.includes('sign-off') ? '○' : '✓'}</span> Sign-off{draft.signOff.verdict && !left.includes('sign-off') ? `: ${draft.signOff.verdict === 'accept' ? 'Accepted' : 'Changes needed'}` : ''}</button>
              </li>
            )}
          </ul>
          {/* On a phone "needs N more" moves up here, to leave the note its width; wider it stays beside Send. */}
          {left.length > 0 && <span className="muted req-left req-left-top">needs {left.length} more</span>}
          {draftStatus}
        </div>
        <div className="req-bar-row">
          <textarea {...typing} {...NOTE_FIELD} id={`req-note-${q.id}`} ref={noteRef} rows={1} className="box" aria-label="Note to the asker" placeholder={narrow ? 'Note (optional)' : 'Note to the asker (optional)'} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
          <div className="req-bar-send">
            {left.length > 0 && <span className="muted req-left req-left-send">needs {left.length} more</span>}
            <button className="primary" disabled={busy} aria-disabled={left.length > 0} aria-keyshortcuts={sendShortcut} aria-label={left.length ? `Send answer (${left.length} still to answer)` : 'Send answer'} onClick={() => void send()}>Send answer</button>
            <div className="req-more">
              <button className="req-more-button" aria-label="More" title="More" aria-haspopup="true" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}>…</button>
              {moreOpen && <div className="req-more-menu"><Withdraw busy={busy} onWithdraw={() => void withdraw()} /></div>}
            </div>
          </div>
        </div>
        {err ? <p className="status error" role="status">{err}</p> : <span className="muted send-hint"><kbd>{mac ? '⌘' : 'Ctrl'}</kbd>+<kbd>Enter</kbd> sends · <kbd>N</kbd> note</span>}
      </div>
    </div>
  );

  return (
    <div className="waiting-view desk-view request-view">
      {header(posText, (
        <div className="qbar">
          <button onClick={() => props.onOpenQuestion(null)}>← Queue</button>
          <button disabled={idx <= 0} aria-label="Previous" title="Previous (←)" onClick={() => step(-1)}>←</button>
          <button disabled={idx < 0 || idx >= list.length - 1} aria-label="Next" title="Next (→)" onClick={() => step(1)}>→</button>
        </div>
      ), q)}
      <div ref={deskRef} className={`desk${shotsAt !== null || evidenceShown !== null ? ' locked' : ''}`}>
        <div className="req">
          <div className="req-blocks">
            {contextBlock}
            {evidenceBlock}
            {q.details?.flowProposal === undefined && m.decisions.map(decisionBlock)}
            {signOffBlock}
            {doneBlock}
            {/* Ask about this (issue #575): a read-only side chat with a fork of the asker; folded once answered. */}
            <SideChat questionId={q.id} open={open && q.addressedTo === 'user'} nameOf={nameOf} userName={props.userName} md={md} onAnswer={useAnswer} />
            {/* The short line first (issue #542, Done 5); the rest under it. Both hidden on a touch screen. */}
            {open && (
              <div className="keys req-keys" aria-hidden="true">
                <span><kbd>1</kbd>–<kbd>9</kbd> pick</span><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Tab</kbd> next part</span><span><kbd>{mac ? '⌘' : 'Ctrl'}</kbd>+<kbd>Enter</kbd> send</span><span><kbd>Esc</kbd> back</span>
              </div>
            )}
            <div className="keys req-keys-more">
              {open && <span><kbd>Space</kbd> or <kbd>Enter</kbd> picks the focused option</span>}
              {open && <span><kbd>Alt</kbd>+<kbd>↓</kbd><kbd>↑</kbd> next / previous open part</span>}
              {open && m.signOff && <span>In the sign-off <kbd>A</kbd> accepted, <kbd>C</kbd> changes</span>}
              {open && <span><kbd>N</kbd> note</span>}
              {evidenceImages > 0 && <span>On a large image <kbd>←</kbd><kbd>→</kbd> the others</span>}
              <span><kbd>←</kbd><kbd>→</kbd> previous / next request</span><span><kbd>C</kbd> conversation</span><span><kbd>S</kbd> sidebar</span>
            </div>
          </div>
          {bar}
        </div>
      </div>
      {judging && (
        <div ref={shotsView} className="req-large" role="dialog" aria-modal="true" aria-label="Screenshots" tabIndex={-1}>
          <ScreenshotView
            key={shotsAt}
            startAt={shotsAt}
            question={{ ...q, shots }}
            title={plainColours(v.title)}
            issue={review ? review.solving : v.issue}
            userName={props.userName}
            session={{ title: asker, project, onOpen: () => props.onOpenSession(q.sessionId) }}
            onClose={() => setShotsAt(null)}
            withdrawnIds={[]}
            control={open ? { draft: shotDraft, onDraft: (d) => setDraft({ ...draft, judged: d.judged }) } : undefined}
          />
        </div>
      )}
    </div>
  );
}

/** For the list: "3 to answer" from this tab's draft of it, or every part when there is none (issue #502). */
export function toAnswerChip(q: QuestionInfo): string | null {
  if (q.status !== 'open' || !isRequest(q)) return null;
  const m = requestModel(q);
  if (m.parts < 2) return null;
  const n = openParts(m, requestDrafts.get(q.id) ?? emptyRequestDraft()).length;
  return n ? `${n} to answer` : null;
}
