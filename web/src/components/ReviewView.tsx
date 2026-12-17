// A review (docs/steps/pr-review.md, issue #145): a person's functional sign-off on a finished change, on a
// page of its own in Waiting for you. Its fixed sections and one overall answer: Accept, or Changes needed. Its
// evidence is any question's since issue #576 (EvidenceBlock.tsx).
import { useEffect, useRef, useState } from 'react';
import type { QuestionInfo } from '../../../src/shared/protocol.ts';
import { ACCEPTED, CHANGES_NEEDED, reviewAnswer, type ReviewDetails } from '../../../src/shared/questions.ts';
import { api } from '../api.ts';
import { Markdown } from './Markdown.tsx';
import { formatTime } from './MessageList.tsx';
import { usePlainTyping } from '../usePlainTyping.ts';
import { coarsePointer } from '../coarsePointer.ts';
import { Withdraw } from './Withdraw.tsx';

/** The review's sections: what we were solving, what was done, and the notes when there are any. */
export function ReviewSections({ review, sessionId }: { review: ReviewDetails; sessionId: string }) {
  const md = (text: string) => <div className="issue prose"><Markdown text={text} sessionId={sessionId} /></div>;
  return (
    <>
      <section className="block"><h4>What we were solving</h4>{md(review.solving)}</section>
      <section className="block"><h4>What was done</h4>{md(review.done)}</section>
      {review.notes && <section className="block"><h4>Notes</h4>{md(review.notes)}</section>}
    </>
  );
}

/**
 * The answer: Accept, or Changes needed with what to change; one box serves both. Answered, it shows which,
 * with the note or text.
 */
export function ReviewAnswer(props: {
  q: QuestionInfo;
  /** Who answered, as the desk names them. */
  answeredBy: string;
  noteFocus: number;
  onAnswered: () => void;
  /**
   * Use as answer (issue #713): the side chat's answer, put in the box; its verdict, if it could tell, is the button
   * marked and focused. `n` counts the presses, so the same answer twice fills it again. Nothing is sent.
   */
  fill?: { text: string; verdict: 'accept' | 'changes' | null; n: number };
}) {
  const typing = usePlainTyping();
  const { q } = props;
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const [focusAt] = useState(props.noteFocus);
  useEffect(() => { if (props.noteFocus !== focusAt) box.current?.focus(); }, [props.noteFocus]);
  const accept = useRef<HTMLButtonElement>(null);
  const changes = useRef<HTMLButtonElement>(null);
  const fill = props.fill;
  useEffect(() => {
    if (!fill) return;
    if (fill.text) setText(fill.text);
    setErr('');
    const to = fill.verdict === 'accept' ? accept.current : fill.verdict === 'changes' ? changes.current : box.current;
    to?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    to?.focus({ preventScroll: true });
  }, [fill?.n]);

  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setErr('');
    try {
      await action();
      props.onAnswered();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  const send = (verdict: 'accept' | 'changes') => {
    if (busy) return;
    const r = reviewAnswer(verdict, text);
    if ('problem' in r) { setErr(r.problem); box.current?.focus(); return; }
    void act(() => api.answerQuestion(q.id, r.answer));
  };

  if (q.status === 'answered') {
    const answer = q.answer ?? '';
    const accepted = answer.startsWith(ACCEPTED);
    const rest = accepted ? answer.slice(ACCEPTED.length).trim() : answer.startsWith(CHANGES_NEEDED) ? answer.slice(CHANGES_NEEDED.length).trim() : answer;
    return (
      <section className="block">
        <h4>Answer</h4>
        <div className={`rev-verdict ${accepted ? 'accepted' : 'changes'}`}>
          <strong>{accepted ? 'Accepted' : 'Changes needed'}</strong>
          {rest && <div className="rev-verdict-text">{rest}</div>}
          <div className="muted">
            {props.answeredBy} · {formatTime(q.answeredAt ?? q.askedAt)} · {q.deliveredAt ? `delivered ${formatTime(q.deliveredAt)}` : 'not delivered yet: it goes in as soon as the session is free'}
          </div>
        </div>
      </section>
    );
  }
  if (q.status === 'withdrawn') {
    return <section className="block"><h4>Withdrawn</h4><div className="answered-box withdrawn"><div className="muted">Withdrawn{q.withdrawnReason ? `: ${q.withdrawnReason}` : ''}</div></div></section>;
  }
  return (
    <section className="block">
      <h4>Your answer</h4>
      <label className="muted rev-box-label" htmlFor={`rev-${q.id}`}>A note with Accept (optional), or what needs changing (required for Changes needed)</label>
      <textarea {...typing} id={`rev-${q.id}`} ref={box} className="box" placeholder={coarsePointer() ? 'Write here' : 'N to write, Esc to leave'} value={text} onChange={(e) => { setText(e.target.value); setErr(''); }} />
      <div className="send">
        <button ref={accept} className={`allow${fill?.verdict === 'accept' ? ' on' : ''}`} disabled={busy} onClick={() => send('accept')}>Accept</button>
        <button ref={changes} className={`deny${fill?.verdict === 'changes' ? ' on' : ''}`} disabled={busy} onClick={() => send('changes')}>Changes needed</button>
        <span className="status" role="status">{err || (fill?.verdict ? `From the side chat: ${fill.verdict === 'accept' ? 'Accept' : 'Changes needed'}. Check it, then press it to send.` : '')}</span>
      </div>
      <Withdraw busy={busy} onWithdraw={() => void act(() => api.withdrawQuestion(q.id))} />
    </section>
  );
}
