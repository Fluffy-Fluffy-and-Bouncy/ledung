// Ask about this (issue #575, docs/steps/side-chat.md): a side chat on a question, a read-only fork of the session that
// asked it. Nothing starts until the person's first message; replies stream in. It ends in one button, Use as answer
// (issue #713), which has the fork write the answer into the question's own form; nothing reaches the asker until the
// person sends that answer. On an answered question its messages stay, folded. Everything the fork wrote goes through
// Markdown, never as HTML.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { SideChatAnswer, SideChatInfo, SideChatMessage } from '../../../src/shared/protocol.ts';
import { api } from '../api.ts';
import { contextWords, onSideChat } from '../sideChat.ts';
import { usePlainTyping } from '../usePlainTyping.ts';

/** A box that grows with what is typed, up to a few lines; empty, it is one line again (fix round 1 of #575). */
function grow(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  if (!el.value) {
    el.style.height = '';
    return;
  }
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight + 2, 160)}px`;
}

/**
 * An untitled session is named after its whole first message: cut to a short name here, whole in the tooltip (fix round
 * 1 of #575, noticed item 1).
 */
export function shortAsker(name: string, max = 40): string {
  const one = name.replace(/\s+/g, ' ').trim();
  return one.length <= max ? one : `${one.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Keys typed in a side chat's box stay in it: the request page's keys (Ctrl+Enter sends the answer, letters pick) must not
 * act on the question while the person writes here. Escape still leaves the box.
 */
function keepKeys(e: KeyboardEvent<HTMLTextAreaElement>, send: () => void): void {
  if (e.key === 'Escape') return;
  e.stopPropagation();
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing) {
    e.preventDefault();
    send();
  }
}

export function SideChat(props: {
  questionId: number;
  open: boolean;
  /** The asker's name as the page shows it ("Build #571", "Manager …"), by its id. */
  nameOf: (sessionId: string) => string;
  userName: string;
  md: (text: string) => ReactNode;
  /** Use as answer's result, for the question's form (issue #713). */
  onAnswer: (answer: SideChatAnswer) => void;
}) {
  const typing = usePlainTyping();
  const { questionId: id, open } = props;
  const [chat, setChat] = useState<SideChatInfo | null>(null);
  const [stream, setStream] = useState('');
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [answerErr, setAnswerErr] = useState('');
  const [sending, setSending] = useState(false);
  const [answering, setAnswering] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let live = true;
    setChat(null);
    setStream('');
    api.sideChat(id).then((c) => { if (live && Array.isArray(c?.messages)) setChat(c); }, (e) => { if (live) setErr((e as Error).message); });
    const off = onSideChat((e) => {
      if (e.type === 'sideChat' && e.chat.questionId === id) setChat(e.chat);
      if (e.type === 'sideChatStream' && e.questionId === id) setStream(e.text);
    });
    return () => { live = false; off(); };
  }, [id]);

  // Every change of the text, the clearing after Send included, sizes the box again.
  useLayoutEffect(() => grow(box.current), [text, chat !== null]);

  // The newest line in view as replies come, within the list only (the page itself doesn't jump).
  const count = chat?.messages.length ?? 0;
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count, stream.length > 0, Math.floor(stream.length / 200)]);

  if (!chat) return err ? <section className="req-block side-chat"><p className="error">{err}</p></section> : null;
  const askerFull = chat.askerId ? props.nameOf(chat.askerId) : 'the session that asked';
  const asker = shortAsker(askerFull);
  const messages = chat.messages;
  const busy = chat.busy !== null || sending || answering;
  // Sent with Send to asker, before Use as answer replaced it (issue #713): still shown in older side chats.
  const notes = messages.filter((m) => m.kind === 'note').length;

  const say = async (action: () => Promise<SideChatInfo>, after?: () => void) => {
    setErr('');
    setSending(true);
    try {
      setChat(await action());
      after?.();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSending(false);
    }
  };
  const send = () => {
    const words = text.trim();
    if (!words || busy) return;
    void say(() => api.sideChatSend(id, words), () => setText(''));
  };
  // The fork writes the answer; the page puts it into the form. A failure stays on the button and the form is untouched.
  const useAsAnswer = async () => {
    if (busy) return;
    setErr('');
    setAnswerErr('');
    setAnswering(true);
    try {
      props.onAnswer(await api.sideChatAnswer(id));
    } catch (e) {
      setAnswerErr((e as Error).message);
    } finally {
      setAnswering(false);
    }
  };

  const line = (m: SideChatMessage, last: boolean) => {
    switch (m.kind) {
      case 'simon':
        return <div key={m.id} className="sc-msg simon"><div className="sc-who">{props.userName}</div><div className="sc-text">{m.text}</div></div>;
      case 'claude':
        return (
          <div key={m.id} className="sc-msg claude">
            <div className="sc-who"><span title={askerFull}>Claude (fork of {asker})</span></div>
            <div className="sc-text prose">{props.md(m.text)}</div>
          </div>
        );
      case 'tool':
        return <div key={m.id} className="sc-tool">{m.text}</div>;
      case 'info':
        return <div key={m.id} className="sc-info">{m.text}</div>;
      case 'note':
        return <div key={m.id} className="sc-note-sent"><span className="muted">Sent to {asker}:</span> {m.text}</div>;
      case 'error':
        return (
          <div key={m.id} className="sc-error" role="alert">
            {m.text}
            {last && open && chat.status === 'open' && <> <button className="small" disabled={busy} onClick={() => void say(() => api.sideChatSend(id, '', true))}>Try again</button></>}
          </div>
        );
    }
  };
  const lines = messages.map((m, i) => line(m, i === messages.length - 1));

  // An answered or withdrawn question: what was said stays, folded (#575 check 8).
  if (!open || chat.status === 'ended') {
    if (!messages.length) return null;
    const said = messages.filter((m) => m.kind === 'simon' || m.kind === 'claude').length;
    return (
      <section className="req-block side-chat done">
        <details>
          <summary>Side chat, {said} message{said === 1 ? '' : 's'}{notes ? ` · ${notes} note${notes === 1 ? '' : 's'} sent to the asker` : ''}</summary>
          <div className="sc-list">{lines}</div>
        </details>
      </section>
    );
  }

  const context = contextWords(chat.contextTokens);
  const forked = messages.some((m) => m.kind === 'claude' || m.kind === 'tool');
  // Use as answer's hidden turn shows no line in the chat (#713, Done 7); its button says "Writing the answer…".
  const hidden = chat.answering || answering;
  const waiting = chat.busy === 'waiting' ? 'Waiting for another side chat to finish…' : chat.busy === 'starting' && !hidden ? (forked ? 'Starting…' : `Forking ${asker}'s conversation…`) : null;
  return (
    <section className="req-block side-chat" aria-label="Ask about this">
      <h4 className="req-head">Ask about this</h4>
      {chat.unavailable ? <p className="muted sc-intro">{chat.unavailable}</p> : (
        <>
          <p className="muted sc-intro">
            {chat.status === 'none'
              ? <>A side chat with a copy of <span title={askerFull}>{asker}</span>'s conversation, as it was when it asked. It can only read, and the asker sees nothing of it; <b>Use as answer</b> fills in your answer from it.{context ? ` Your first message reads its ${context} of context.` : ''}</>
              : <>Side chat with a copy of <span title={askerFull}>{asker}</span>'s conversation, read only.{chat.forkedAt === 'now' ? ' The moment it asked could not be found, so this copy is its conversation as it is now.' : ''}</>}
          </p>
          {(messages.length > 0 || stream || waiting) && (
            <div className="sc-list" ref={list} aria-live="polite">
              {lines}
              {stream && <div className="sc-msg claude streaming"><div className="sc-who"><span title={askerFull}>Claude (fork of {asker})</span></div><div className="sc-text prose">{props.md(stream)}<span className="sc-cursor" aria-hidden="true" /></div></div>}
              {!stream && waiting && <div className="sc-tool">{waiting}</div>}
              {!stream && !waiting && chat.busy === 'replying' && !hidden && <div className="sc-tool">Reading…</div>}
            </div>
          )}
          <div className="sc-row">
            <textarea {...typing} ref={box} className="box sc-field" rows={1} aria-label="Ask about this" placeholder={messages.length ? 'Ask something else…' : 'Ask about this…'}
              value={text} onChange={(e) => { setText(e.target.value); grow(e.target); }} onKeyDown={(e) => keepKeys(e, send)} />
            <button className="primary" disabled={busy || !text.trim()} onClick={send}>Send</button>
          </div>
          {err && <p className="error" role="status">{err}</p>}
          {chat.status === 'open' && forked && (
            <div className="sc-answer">
              <button disabled={busy} onClick={() => void useAsAnswer()}>{answering || chat.answering ? 'Writing the answer…' : 'Use as answer'}</button>
              {answerErr ? <span className="error" role="alert">{answerErr}</span> : <span className="muted">Fills in your answer from this chat; nothing is sent.</span>}
            </div>
          )}
        </>
      )}
    </section>
  );
}
