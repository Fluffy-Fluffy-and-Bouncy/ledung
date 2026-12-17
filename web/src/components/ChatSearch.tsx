// Search a whole session's conversation (issue #446): a panel beside the chat (a sheet on a phone) that lists every
// place the term is in the session's stored messages, newest first, including those the page has not loaded. A hit
// jumps to its message, loading the conversation back to it first.
import { useEffect, useRef, useState } from 'react';
import type { SearchHit } from '../../../src/shared/message-text.ts';
import { api } from '../api.ts';
import { BIG_LOAD, hitWho, IDLE, progressLine, SearchRun, TYPING_WAIT_MS, type SearchView } from '../chatSearch.ts';
import { formatTime } from './MessageList.tsx';
import { usePlainTyping } from '../usePlainTyping.ts';

export function ChatSearch(props: {
  sessionId: string;
  /** Where the tools box starts: as the chat's Show tool calls switch is. */
  showTechnical: boolean;
  userName: string;
  assistantName: string;
  /** The first message the page has loaded; null: none yet. */
  firstLoaded: number | null;
  /** Hidden on a phone after a jump, kept with its results until the search button shows it again. */
  hidden?: boolean;
  /** Loads the chat back to a message in one go; false: it could not. */
  loadBackTo: (messageId: number) => Promise<boolean>;
  /** Shows the hit's message in the chat, marked. */
  onJump: (hit: SearchHit) => void;
  onClose: () => void;
}) {
  const [term, setTerm] = useState('');
  const [tools, setTools] = useState(props.showTechnical);
  const [view, setView] = useState<SearchView>(IDLE);
  /** A jump waiting for its load: how many earlier messages, and whether it waits for a yes (more than BIG_LOAD). */
  const [load, setLoad] = useState<{ hit: SearchHit; count: number; asking: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const runRef = useRef<SearchRun | null>(null);
  runRef.current ??= new SearchRun((q, t, before) => api.search(props.sessionId, q, t, before), setView);
  const run = runRef.current;
  const box = useRef<HTMLInputElement>(null);
  const typing = usePlainTyping();

  useEffect(() => () => run.stop(), [run]);
  useEffect(() => {
    if (!props.hidden) box.current?.focus();
  }, [props.hidden]);
  // A new term or box waits TYPING_WAIT_MS, then drops the old answers and asks.
  useEffect(() => {
    const timer = setTimeout(() => void run.start(term, tools), TYPING_WAIT_MS);
    return () => clearTimeout(timer);
  }, [term, tools, run]);

  /** The latest click: an older click's load that ends later doesn't jump or clear the newer one's line. */
  const clicks = useRef(0);
  const loadThenJump = async (hit: SearchHit, count: number) => {
    const click = clicks.current;
    setLoad({ hit, count, asking: false });
    const ok = await props.loadBackTo(hit.messageId);
    if (click !== clicks.current) return;
    setLoad(null);
    if (ok) props.onJump(hit);
    else setProblem('The earlier messages could not be loaded. Try again.');
  };

  const jump = async (hit: SearchHit) => {
    const click = ++clicks.current;
    setProblem(null);
    setLoad(null);
    const first = props.firstLoaded;
    if (first === null || hit.messageId >= first) {
      props.onJump(hit);
      return;
    }
    try {
      const { count } = await api.messagesBetween(props.sessionId, hit.messageId, first);
      if (click !== clicks.current) return;
      if (count > BIG_LOAD) setLoad({ hit, count, asking: true });
      else await loadThenJump(hit, count);
    } catch (e) {
      setProblem((e as Error).message);
    }
  };

  const n = (x: number) => x.toLocaleString('en-US');
  const shown = term.trim().length >= 2;
  return (
    <aside className={`chat-search-panel${props.hidden ? ' hidden' : ''}`} aria-label="Search this conversation">
      <div className="chat-search-head">
        <input
          {...typing}
          ref={box}
          type="search"
          className="chat-search-box"
          placeholder="Search this conversation"
          aria-label="Search this conversation"
          value={term}
          maxLength={200}
          onChange={(e) => setTerm(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              props.onClose();
            }
          }}
        />
        <button className="icon" title="Close the search" aria-label="Close the search" onClick={props.onClose}>✕</button>
      </div>
      <label className="toggle chat-search-tools">
        <input type="checkbox" checked={tools} onChange={(e) => setTools(e.target.checked)} /> Also tool calls and output
      </label>
      <div className="chat-search-body">
        {load && (
          <div className={`chat-search-load${load.asking ? ' asking' : ''}`} role="status">
            {load.asking ? (
              <>
                This loads {n(load.count)} earlier messages into the page, which can be slow.{' '}
                <button className="small primary" onClick={() => void loadThenJump(load.hit, load.count)}>Load them</button>{' '}
                <button className="small" onClick={() => setLoad(null)}>Cancel</button>
              </>
            ) : <>Loading {n(load.count)} earlier messages…</>}
          </div>
        )}
        {problem && <div className="chat-search-problem" role="alert">{problem}</div>}
        {view.error && <div className="chat-search-problem" role="alert">{view.error}</div>}
        {!shown && <p className="muted chat-search-hint">Type two or more characters. The whole conversation is searched, also what this page has not loaded.</p>}
        {shown && <div className="muted chat-search-progress" role="status">{progressLine(view)}</div>}
        {shown && (
          <ol className="chat-search-hits">
            {view.hits.map((hit, i) => (
              <li key={`${hit.messageId}.${i}`}>
                <button className="chat-search-hit" onClick={() => void jump(hit)} title="Show it in the conversation">
                  <span className="chat-search-hit-meta">
                    <span className="who">{hitWho(hit, { user: props.userName, assistant: props.assistantName })}</span>
                    <time className="time">{formatTime(hit.at)}</time>
                  </span>
                  <span className="chat-search-hit-text">
                    {hit.snippet.slice(0, hit.match[0])}
                    <mark>{hit.snippet.slice(hit.match[0], hit.match[0] + hit.match[1])}</mark>
                    {hit.snippet.slice(hit.match[0] + hit.match[1])}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
        {shown && !view.running && view.next !== null && (
          <button className="small chat-search-further" onClick={() => void run.further()}>Search further back</button>
        )}
        {shown && view.cut && view.tools && (
          <p className="muted chat-search-cut">Older tool output is kept only in part, so a match in what was cut is not found.</p>
        )}
      </div>
    </aside>
  );
}
