// The computer tabs at the top of the page and the remote frame's label (issue #232, mockup variant A). Another
// computer's tab shows that computer's own Ledung page here, in a frame (issue #241, ComputerFrames): at its own
// origin, with its own sign-in and passkey; nothing of this page goes into it (docs/steps/computer-tabs-in-page.md).
// It is still a link to a new browser tab (issue #240), so a middle click, or Ctrl/Cmd-click, opens it there; noopener
// and noreferrer leave that page no handle back.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api.ts';
import type { ComputerInfo } from '../../../src/shared/computers.ts';
import { otherTooOld } from '../../../src/shared/linked-browser.ts';
import { onTick } from '../clock.ts';
import { browserBridge, frameBox } from '../desktopBrowser.ts';
import { computerStyle, FRAME_ANSWER_MS, frameAllow, frameAsk, frameWindowKey, pairsByItself, pairsThroughLink, showsHere, tabWaiting, type ComputerFrame, type FramePairing } from '../computerFrame.ts';
import { frameMessage, type FrameSettingsMessage } from '../frameSettings.ts';
import { vouchAnswer, vouchAsked } from '../vouch.ts';
import { framedNewWindow, type NewWindowHost } from '../newWindow.ts';

/** How often a linked computer's frame's place is looked at, besides resizes: as the Browser tab's own box. */
const FRAME_BOX_MS = 250;

const globe = (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <circle cx="8" cy="8" r="6.5" />
    <path d="M1.5 8h13M8 1.5c2 2 2.6 4 2.6 6.5S10 12.5 8 14.5M8 1.5C6 3.5 5.4 5.5 5.4 8S6 12.5 8 14.5" />
  </svg>
);

/**
 * "Remote · <computer>", just "Remote" on a narrow screen (the stylesheet hides .long). A no-break space before the
 * dot: the label is a flex box, which drops a plain space at the start of the span.
 */
function remoteLabel(name: string | undefined): ReactNode {
  return <>{globe}Remote{name && <span className="long">{' '}· {name}</span>}</>;
}

/**
 * The strip, or with one computer in remote mode the band along the frame's top edge; nothing otherwise.
 * `shown`: the id of the other computer whose page shows here, null for this one's; `onShow` switches.
 * `waiting`: what Waiting for you counts on this computer, for its own tab's badge (issue #291).
 */
export function ComputerTabs({ frame, shown = null, onShow, waiting: hereWaiting = 0 }: {
  frame: ComputerFrame; shown?: string | null; onShow?: (name: string | null) => void; waiting?: number;
}) {
  const { tabs, remote, here } = frame;
  if (!tabs) {
    if (!remote) return null;
    return <div className="remote-band" role="status">{remoteLabel(here?.name)}</div>;
  }
  return (
    <nav className="ctabs" aria-label="Computers">
      {tabs.map((c) => {
        // What waits for you there (issue #273), as that computer told over the link: hidden at 0 or offline. This
        // computer's own tab shows what waits here while another computer's page shows (issue #291).
        const count = tabWaiting(c, shown, hereWaiting);
        const waiting = count ? <span className="badge" title={`${count} waiting for you on ${c.name}`} aria-label={`${count} waiting for you`}>{count}</span> : null;
        // That computer trusts this one's own screen (issue #313; Martin, 2026-11-13, question #890: "with a key on the tab").
        const trusted = !c.here && c.trustsUs
          ? <span className="ctab-key" title={`Trusted — ${c.name} trusts this computer's screen: changes from here need no passkey there`} aria-label="trusts this screen">🔑</span>
          : null;
        const body = <><span className="sw" aria-hidden="true" /><span className="nm">{c.name}</span>{trusted}{waiting}</>;
        const on = c.here ? shown === null : shown === c.id;
        // This computer is not a link: it is the page you are on. While another one shows, it switches back.
        if (c.here) {
          if (on || !onShow) return <span key={c.id} className="ctab on" style={computerStyle(c)} aria-current="page">{body}</span>;
          return <button key={c.id} type="button" className="ctab" style={computerStyle(c)} onClick={() => onShow(null)}>{body}</button>;
        }
        if (!c.url) return null;
        return (
          <a key={c.id} className={`ctab${on ? ' on' : ''}`} style={computerStyle(c)} href={c.url} target="_blank" rel="noopener noreferrer" title={`${c.name}'s Ledung, ${new URL(c.url).host}`}
            aria-current={on ? 'page' : undefined}
            onClick={(e) => {
              if (!onShow || !showsHere(e)) return;
              e.preventDefault();
              onShow(c.id);
            }}>{body}</a>
        );
      })}
      <span className="spacer" />
      {remote && <span className="remote-tag" role="status">{remoteLabel(here?.name)}</span>}
    </nav>
  );
}

/**
 * The other computers' pages, each in a frame of its own (issue #241): made on its tab's first click and then kept,
 * so switching back and forth is instant and each keeps its live connection. A frame may use its own passkey
 * (publickey-credentials-*) and, linked, copy to the clipboard (frameAllow), and nothing else this page could grant.
 * Its computer's colour goes round it.
 */
export function ComputerFrames({ computers, opened, shown, throughPublicName = false, framed: inAFrame = false }: {
  computers: ComputerInfo[]; opened: string[]; shown: string | null; throughPublicName?: boolean; framed?: boolean;
}) {
  // A frame pointed at a pairing link through the link (issue #273), by computer id; otherwise its page.
  const [pairing, setPairing] = useState<Record<string, string>>({});
  // Whether each frame's page is paired (issue #286): asked on each load, so Pair through the link shows only when not.
  const [paired, setPaired] = useState<Record<string, FramePairing>>({});
  // Pairing a frame by itself where that computer trusts this screen (issue #663): tried once per frame on this page;
  // a failure is shown on the bar with the button.
  const [auto, setAuto] = useState<Record<string, { problem: string | null } | 'trying'>>({});
  const frames = useRef<Record<string, HTMLIFrameElement | null>>({});
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const framed = computers.filter((c) => !c.here && c.url && opened.includes(c.id));
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      for (const c of framed) {
        const msg = { data: e.data, origin: e.origin, fromFrame: e.source === frames.current[c.id]?.contentWindow };
        // That computer's Settings → Look, kept here where an iPhone keeps them (#459), and its "paired" (#286).
        const reply = (answer: FrameSettingsMessage) => (e.source as Window).postMessage(answer, e.origin);
        // Its New window (#454): this page is the app's, and opens the window here, on a click in that frame only.
        const active = (navigator as { userActivation?: { isActive: boolean } }).userActivation?.isActive ?? true;
        if (framedNewWindow(msg, c.url!, window as unknown as NewWindowHost, (answer) => (e.source as Window).postMessage(answer, e.origin), active)) continue;
        // Its page asks this screen to vouch instead of a passkey, where that computer trusts this one (issue #313).
        const ask = vouchAsked(msg, { url: c.url!, trustsUs: c.trustsUs });
        if (ask) {
          const source = e.source as Window;
          api.linkVouch(c.id, ask.challenge).then(() => null, (err: Error) => err.message)
            .then((error) => source.postMessage(vouchAnswer(ask.id, error), e.origin));
          continue;
        }
        if (!frameMessage(msg, { id: c.id, url: c.url! }, localStorage, reply)) continue;
        clearTimeout(timers.current[c.id]);
        setPaired((p) => ({ ...p, [c.id]: 'paired' }));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  });
  useEffect(() => () => Object.values(timers.current).forEach(clearTimeout), []);
  useEffect(() => {
    for (const c of framed) {
      if (pairing[c.id] || !pairsByItself(c, throughPublicName, inAFrame, paired[c.id] ?? 'unknown', auto[c.id] !== undefined)) continue;
      setAuto((a) => ({ ...a, [c.id]: 'trying' }));
      const key = frameWindowKey(localStorage, c.id);
      api.linkDevicePair(c.id, { auto: true, ...(key ? { window: key } : {}) }).then(({ url }) => {
        setPairing((p) => ({ ...p, [c.id]: url }));
        setAuto((a) => ({ ...a, [c.id]: { problem: null } }));
      }, (e: Error) => setAuto((a) => ({ ...a, [c.id]: { problem: e.message } })));
    }
  });
  // The app's browser in a linked computer's tab (issue #937): the app is told where each frame is, so it can draw that
  // computer's browser over the frame's own box for it.
  const bridge = browserBridge();
  const place = bridge && bridge !== 'old' ? bridge.frame : undefined;
  const [noteClosed, setNoteClosed] = useState<string[]>([]);
  const linkedOrigins = place ? framed.filter((c) => c.linked).map((c) => `${c.id} ${new URL(c.url!).origin}`).join('\n') : '';
  useEffect(() => {
    if (!place || !linkedOrigins) return;
    const pairs = linkedOrigins.split('\n').map((l) => l.split(' ') as [string, string]);
    const sent = new Map<string, string>();
    const look = () => {
      for (const [id, origin] of pairs) {
        const el = frames.current[id];
        const box = el ? frameBox(el, (x, y) => document.elementFromPoint(x, y)) : null;
        const key = JSON.stringify(box);
        if (sent.get(origin) === key) continue;
        sent.set(origin, key);
        place(origin, box);
      }
    };
    look();
    const stop = onTick(FRAME_BOX_MS, look);
    window.addEventListener('resize', look);
    return () => {
      stop();
      window.removeEventListener('resize', look);
      for (const [, origin] of pairs) place(origin, null);
    };
  }, [place, linkedOrigins, shown]);
  const loaded = (c: ComputerInfo) => {
    clearTimeout(timers.current[c.id]);
    setPaired((p) => ({ ...p, [c.id]: 'unknown' }));
    frames.current[c.id]?.contentWindow?.postMessage(frameAsk(), new URL(c.url!).origin);
    timers.current[c.id] = setTimeout(() => setPaired((p) => ({ ...p, [c.id]: 'not-paired' })), FRAME_ANSWER_MS);
  };
  if (!framed.length) return null;
  return (
    <>
      {framed.map((c) => {
        // A new frame when the computer is linked or unlinked: a browser fixes what a frame may use at its load (#872).
        const k = `${pairing[c.id] ? 'pairing' : 'page'}${c.linked ? '-linked' : ''}`;
        return <div key={c.id} className="cframe-box" hidden={shown !== c.id}>
          {auto[c.id] === 'trying' && !pairing[c.id] ? (
            <div className="cframe-bar" style={computerStyle(c)} role="status">
              <span>Pairing this browser with {c.name} through the link: {c.name} trusts this computer's screen.</span>
            </div>
          ) : pairsThroughLink(c, throughPublicName, inAFrame, paired[c.id] ?? 'unknown') && !pairing[c.id] && (
            <PairThroughLink computer={c} onCode={(url) => setPairing((p) => ({ ...p, [c.id]: url }))}
              problem={typeof auto[c.id] === 'object' ? (auto[c.id] as { problem: string | null }).problem : null} />
          )}
          {place && c.linked && c.noBrowser && !noteClosed.includes(c.id) && (
            <div className="cframe-bar" style={computerStyle(c)} role="status">
              <span>{otherTooOld(c.name)}</span>
              <button type="button" className="small" onClick={() => setNoteClosed((l) => [...l, c.id])}>Close</button>
            </div>
          )}
          {pairing[c.id]
            // The same handle as the page's frame: after pairing through the link this frame goes on as that computer's
            // page, and its messages (a vouch, #313; its settings) are told apart by it (browser check of PR #315).
            ? <iframe key={k} className="cframe" style={computerStyle(c)} src={pairing[c.id]}
              title={`${c.name}'s Ledung`} allow={frameAllow(c)}
              ref={(el) => { frames.current[c.id] = el; }} />
            : <iframe key={k} className="cframe" style={computerStyle(c)} src={c.url!}
              title={`${c.name}'s Ledung`} allow={frameAllow(c)}
              ref={(el) => { frames.current[c.id] = el; }} onLoad={() => loaded(c)} />}
        </div>;
      })}
    </>
  );
}

/**
 * Pair through the link (issue #273; Martin's manager's decision on question #222, a): on this computer's own page,
 * above a linked computer's frame. Confirmed here, then that computer makes a pairing code for a computer and the
 * frame opens its pairing form, so this browser's frame pairs with no code to carry over. The new device is read-only
 * until it sets up its passkey and logs on there with Touch ID or Windows Hello; that computer shows the pairing.
 */
function PairThroughLink({ computer, onCode, problem: autoProblem = null }: { computer: ComputerInfo; onCode: (url: string) => void; problem?: string | null }) {
  const [step, setStep] = useState<'offer' | 'confirm' | 'busy'>('offer');
  // Pairing by itself failed (issue #663): why, until the button is pressed.
  const [problem, setProblem] = useState<string | null>(autoProblem);
  const pair = () => {
    setStep('busy');
    setProblem(null);
    const key = frameWindowKey(localStorage, computer.id);
    api.linkDevicePair(computer.id, key ? { window: key } : {}).then(({ url }) => onCode(url), (e: Error) => {
      setProblem(e.message);
      setStep('offer');
    });
  };
  return (
    <div className="cframe-bar" style={computerStyle(computer)} role={step === 'offer' ? undefined : 'alertdialog'} aria-label={`Pair through the link with ${computer.name}`}>
      {step === 'offer' ? (
        <>
          {/* Each browser and the app keep their own cookies (issue #663, fix B). */}
          <span>Not paired with {computer.name} in this tab? Each browser, and the Ledung app, pairs on its own. {computer.name} is linked with this computer.</span>
          <button type="button" className="small" onClick={() => setStep('confirm')}>Pair through the link</button>
        </>
      ) : (
        <>
          <span>Pair this browser with <b>{computer.name}</b> through the link? It can then look at {computer.name}'s sessions, and change nothing until it sets up its passkey and logs on there with Touch ID or Windows Hello. {computer.name} shows the pairing.</span>
          <button type="button" className="small" disabled={step === 'busy'} onClick={pair}>{step === 'busy' ? 'Pairing…' : 'Pair'}</button>
          <button type="button" className="small" disabled={step === 'busy'} onClick={() => setStep('offer')}>Cancel</button>
        </>
      )}
      {problem && <span className="restart-problem">{problem}</span>}
    </div>
  );
}
