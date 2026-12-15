// Ask about this (issue #575, docs/steps/side-chat.md): a side chat on a question, a read-only fork of the session that
// asked it. Nothing starts until the person's first message; replies stream in; a note reaches the asker only through
// Send to asker. On an answered question its messages stay, folded. Everything the fork wrote goes through Markdown,
// never as HTML.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { SideChatInfo, SideChatMessage } from '../../../src/shared/protocol.ts';
import { api } from '../api.ts';
import { contextWords, onSideChat } from '../sideChat.ts';
import { usePlainTyping } from '../usePlainTyping.ts';

/** A box that grows with what is typed, up to a few lines. */
function grow(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight + 2, 160)}px`;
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
}) {
  const typing = usePlainTyping();
  const { questionId: id, open } = props;
  const [chat, setChat] = useState<SideChatInfo | null>(null);
  const [stream, setStream] = useState('');
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [err, setErr] = useState('');
  const [sending, setSending] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const noteBox = useRef<HTMLTextAreaElement>(null);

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

  // The newest line in view as replies come, within the list only (the page itself doesn't jump).
  const count = chat?.messages.length ?? 0;
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count, stream.length > 0, Math.floor(stream.length / 200)]);

  if (!chat) return err ? <section className="req-block side-chat"><p className="error">{err}</p></section> : null;
  const asker = chat.askerId ? props.nameOf(chat.askerId) : 'the session that asked';
  const messages = chat.messages;
  const busy = chat.busy !== null || sending;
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
    void say(() => api.sideChatSend(id, words), () => { setText(''); setTimeout(() => grow(box.current)); });
  };
  const sendNote = () => {
    const words = note.trim();
    if (!words || sending) return;
    void say(() => api.sideChatNote(id, words), () => { setNote(''); setNoteOpen(false); });
  };
  const toNote = (m: SideChatMessage) => {
    setNote(m.text);
    setNoteOpen(true);
    setTimeout(() => { grow(noteBox.current); noteBox.current?.focus(); });
  };

  const line = (m: SideChatMessage, last: boolean) => {
    switch (m.kind) {
      case 'simon':
        return <div key={m.id} className="sc-msg simon"><div className="sc-who">{props.userName}</div><div className="sc-text">{m.text}</div></div>;
      case 'claude':
        return (
          <div key={m.id} className="sc-msg claude">
            <div className="sc-who"><span>Claude (fork of {asker})</span>{open && chat.status === 'open' && <button className="small" title="Copy into the note to the asker, to edit" onClick={() => toNote(m)}>Use this</button>}</div>
            <div className="sc-text prose">{props.md(m.text)}</div>
          </div>
        );
      case 'tool':
        return <div key={m.id} className="sc-tool">{m.text}</div>;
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
  const waiting = chat.busy === 'waiting' ? 'Waiting for another side chat to finish…' : chat.busy === 'starting' ? (forked ? 'Starting…' : `Forking ${asker}'s conversation…`) : null;
  return (
    <section className="req-block side-chat" aria-label="Ask about this">
      <h4 className="req-head">Ask about this</h4>
      {chat.unavailable ? <p className="muted sc-intro">{chat.unavailable}</p> : (
        <>
          <p className="muted sc-intro">
            {chat.status === 'none'
              ? <>A side chat with a copy of {asker}'s conversation, as it was when it asked. It can only read; {asker} sees nothing of it unless you send a note.{context ? ` Your first message reads its ${context} of context.` : ''}</>
              : <>Side chat with a copy of {asker}'s conversation, read only.{chat.forkedAt === 'now' ? ' The moment it asked could not be found, so this copy is its conversation as it is now.' : ''}</>}
          </p>
          {(messages.length > 0 || stream || waiting) && (
            <div className="sc-list" ref={list} aria-live="polite">
              {lines}
              {stream && <div className="sc-msg claude streaming"><div className="sc-who">Claude (fork of {asker})</div><div className="sc-text prose">{props.md(stream)}<span className="sc-cursor" aria-hidden="true" /></div></div>}
              {!stream && waiting && <div className="sc-tool">{waiting}</div>}
              {!stream && !waiting && chat.busy === 'replying' && <div className="sc-tool">Reading…</div>}
            </div>
          )}
          <div className="sc-row">
            <textarea {...typing} ref={box} className="box sc-field" rows={1} aria-label="Ask about this" placeholder={messages.length ? 'Ask something else…' : 'Ask about this…'}
              value={text} onChange={(e) => { setText(e.target.value); grow(e.target); }} onKeyDown={(e) => keepKeys(e, send)} />
            <button className="primary" disabled={busy || !text.trim()} onClick={send}>Send</button>
          </div>
          {chat.status === 'open' && (noteOpen ? (
            <div className="sc-note">
              <label className="lbl" htmlFor={`sc-note-${id}`}>Note to the asker (only this reaches {asker}; the question stays open)</label>
              <div className="sc-row">
                <textarea {...typing} ref={noteBox} id={`sc-note-${id}`} className="box sc-field" rows={1} value={note}
                  onChange={(e) => { setNote(e.target.value); grow(e.target); }} onKeyDown={(e) => keepKeys(e, sendNote)} />
                <button className="primary" disabled={sending || !note.trim()} onClick={sendNote}>Send to asker</button>
              </div>
              <button className="link sc-cancel" onClick={() => setNoteOpen(false)}>Cancel</button>
            </div>
          ) : (
            <button className="link sc-open-note" onClick={() => { setNoteOpen(true); setTimeout(() => noteBox.current?.focus()); }}>Send a note to the asker…</button>
          ))}
          {err && <p className="error" role="status">{err}</p>}
        </>
      )}
    </section>
  );
}
