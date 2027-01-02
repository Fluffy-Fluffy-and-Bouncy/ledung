// The Browser tab of the side panel (issue #749, docs/steps/browser-panel.md, step 1): the session's own browser, a
// native view the desktop app draws over this tab's box. The person browses in it by hand; the session opens, reads
// and looks at pages through its browser tools. The page only keeps the box and the address bar: the site is never in
// Ledung's page, and holds no Ledung cookie.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { APP_TOO_OLD } from '../../../src/shared/linked-browser.ts';
import type { SessionInfo } from '../../../src/shared/protocol.ts';
import { addressText, boxCovered, type BrowserBridge, type BrowserTabState } from '../desktopBrowser.ts';
import { connectLinked, useLinkedStatus } from '../linkedBrowser.ts';
import { inFrame } from '../computerFrame.ts';
import { usePlainTyping } from '../usePlainTyping.ts';

/** How often the box's place and whether something covers it are looked at, besides resizes. */
const WATCH_MS = 250;

export function BrowserTab(props: { session: SessionInfo; bridge: BrowserBridge | 'old'; active: boolean }) {
  if (props.bridge === 'old') {
    if (inFrame()) return <p className="muted page-body">{APP_TOO_OLD}</p>;
    return <p className="muted page-body">Update the desktop app to use the browser: it comes with the next restart of the app.</p>;
  }
  return <LiveBrowser session={props.session} bridge={props.bridge} active={props.active} />;
}

function LiveBrowser(props: { session: SessionInfo; bridge: BrowserBridge; active: boolean }) {
  const { session, bridge, active } = props;
  const [state, setState] = useState<BrowserTabState | null>(null);
  const [address, setAddress] = useState('');
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [still, setStill] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const typing = usePlainTyping();
  const link = useLinkedStatus();
  const hidden = useRef(false);
  useEffect(() => bridge.onHidden?.((h) => { hidden.current = h; }), [bridge]);

  // The tab's state now and as it changes (a session's open, a link the person clicked).
  useEffect(() => {
    let live = true;
    setState(null);
    const off = bridge.onState((s) => {
      if (s.session === session.id) setState(s);
    });
    return () => {
      live = false;
      off();
    };
  }, [bridge, session.id]);

  // Asked when shown, and again when a linked computer's connection changes: a log-off closed its tabs (issue #937).
  useEffect(() => {
    let live = true;
    void bridge.state(session.id).then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, [bridge, session.id, link.kind]);

  useEffect(() => {
    if (!editing) setAddress(addressText(state));
  }, [state, editing]);

  const hasPage = !!state?.url;

  // Where the box is, sent to the app whenever it moves; null while the tab isn't shown, has no page yet, or one of
  // the page's own menus or dialogs covers it (then a still picture of the view stands in).
  useEffect(() => {
    if (!active || !hasPage) return;
    let sent = '';
    let covered = false;
    let gone = false;
    const look = () => {
      const el = box.current;
      if (!el || gone) return;
      const r = el.getBoundingClientRect();
      const rect = { x: r.left, y: r.top, width: r.width, height: r.height };
      const shown = rect.width >= 1 && rect.height >= 1;
      const over = shown && (hidden.current || boxCovered(rect, (x, y) => document.elementFromPoint(x, y), (t) => t instanceof Node && el.contains(t)));
      if (over && !covered) {
        covered = true;
        // The picture first, while the view still shows the page; then the view goes.
        void bridge.still(session.id).then((url) => {
          if (!gone && covered) setStill(url);
          if (!gone && covered) {
            sent = 'null';
            bridge.place(session.id, session.project, null);
          }
        });
        return;
      }
      if (over) return;
      if (covered) {
        covered = false;
        setStill(null);
      }
      const key = shown ? JSON.stringify(rect) : 'null';
      if (key === sent) return;
      sent = key;
      bridge.place(session.id, session.project, shown ? rect : null);
    };
    look();
    const timer = setInterval(look, WATCH_MS);
    const observer = new ResizeObserver(look);
    if (box.current) observer.observe(box.current);
    window.addEventListener('resize', look);
    return () => {
      gone = true;
      clearInterval(timer);
      observer.disconnect();
      window.removeEventListener('resize', look);
      setStill(null);
      bridge.place(session.id, session.project, null);
    };
  }, [active, hasPage, bridge, session.id, session.project]);

  const go = (action: 'back' | 'forward' | 'reload' | 'stop' | 'open', url?: string) => {
    setProblem(null);
    void bridge.go(session.id, session.project, action, url).then((why) => setProblem(why));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = address.trim();
    if (!text) return;
    setEditing(false);
    (document.activeElement as HTMLElement | null)?.blur();
    go('open', text);
  };

  return (
    <div className="browser-tab">
      <form className="browser-bar" onSubmit={submit}>
        <button type="button" className="small" disabled={!state?.canGoBack} onClick={() => go('back')} aria-label="Back" title="Back">←</button>
        <button type="button" className="small" disabled={!state?.canGoForward} onClick={() => go('forward')} aria-label="Forward" title="Forward">→</button>
        {state?.loading
          ? <button type="button" className="small" onClick={() => go('stop')} aria-label="Stop loading" title="Stop loading">✕</button>
          : <button type="button" className="small" disabled={!hasPage} onClick={() => go('reload')} aria-label="Reload" title="Reload">↻</button>}
        <input
          className="browser-address"
          value={address}
          placeholder="Type an address"
          aria-label="Address"
          {...typing}
          onFocus={(e) => { setEditing(true); e.currentTarget.select(); }}
          onBlur={() => setEditing(false)}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setAddress(addressText(state));
              e.currentTarget.blur();
            }
          }}
        />
      </form>
      {(problem ?? state?.problem) && <p className="browser-problem" role="alert">{problem ?? state?.problem}</p>}
      {link.kind === 'locked' && (
        <p className="browser-problem" role="status">Log on to this computer to use its browser. <button type="button" className="small" onClick={() => void connectLinked(true)}>Log on</button></p>
      )}
      {link.kind === 'problem' && <p className="browser-problem" role="status">The browser is not connected to the app. {link.why}</p>}
      <div className="browser-box" ref={box}>
        {!hasPage && (
          <div className="browser-empty muted">
            <p>No page open yet.</p>
            <p>Type an address above, or ask the session to open one: it can open, read and look at pages here while you watch. Sign-ins stay with this project.</p>
          </div>
        )}
        {hasPage && still && <img className="browser-still" src={still} alt="" />}
      </div>
    </div>
  );
}
