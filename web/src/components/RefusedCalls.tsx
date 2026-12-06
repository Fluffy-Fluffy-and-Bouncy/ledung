// A session's calls the auto mode classifier refused (issue #548): since they are no longer asked at once, the session
// header says "N refused calls", and this list shows each one, when, the call, the classifier's reason, and what became
// of it: got past, ran later, still in its turn, or asked as a question (a link to it in Waiting for you).
import { useEffect, useState } from 'react';
import type { RefusedCallInfo } from '../../../src/shared/protocol.ts';
import { api } from '../api.ts';
import { formatTime } from './MessageList.tsx';

const STATE: Record<RefusedCallInfo['state'], string> = {
  pending: 'In this turn',
  passed: 'Got past it',
  ran: 'Ran later',
  asked: 'Asked you',
};

/** The header's mark: how many calls were refused; a click shows or hides the list. */
export function RefusedCallsMark({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  return (
    <button className={`link refused-mark${open ? ' on' : ''}`} aria-expanded={open}
      title="Calls the auto mode classifier refused. Ledung asks you only when the session can't go on without one."
      onClick={onToggle}>
      {count} refused call{count === 1 ? '' : 's'}
    </button>
  );
}

/** The list, read when it opens and again when the count changes. */
export function RefusedCallsList({ sessionId, count, onClose }: { sessionId: string; count: number; onClose: () => void }) {
  const [calls, setCalls] = useState<RefusedCallInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.refusedCalls(sessionId).then((c) => { if (live) { setCalls(c); setError(null); } }, (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [sessionId, count]);
  return (
    <div className="refused-calls" role="region" aria-label="Refused calls">
      <div className="refused-head">
        <b>Refused calls</b>
        <span className="muted">Not asked of you unless the session needs one to go on.</span>
        <button className="icon" title="Close" aria-label="Close the refused calls" onClick={onClose}>×</button>
      </div>
      {error && <div className="muted">Could not read them: {error}</div>}
      {!error && !calls && <div className="muted">Loading…</div>}
      {calls && !calls.length && <div className="muted">None kept: refused calls are kept 30 days.</div>}
      {calls && calls.length > 0 && (
        <ul>
          {calls.map((c) => (
            <li key={c.id}>
              <span className="when">{formatTime(c.at)}</span>
              <code className="call">{c.call}</code>
              <span className={`chip state-${c.state}`}>
                {c.state === 'asked' && c.questionId !== null
                  ? <a href={`#/waiting/q/${c.questionId}`}>{STATE.asked} · #{c.questionId}</a>
                  : STATE[c.state]}
              </span>
              <span className="reason muted">{c.reason}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
