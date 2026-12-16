// An HTML page a session wrote (issue #683), shown live so a mockup can be tried, not judged from a picture. Only ever
// in a frame sandboxed with scripts alone: no allow-same-origin, so the page has an opaque origin and can't reach
// Ledung's page, cookies or API; the server sends it with headers of its own that let it load nothing but what the file
// holds inline (pageHeaders in src/server/security.ts). Both hold on their own: either one keeps the page apart.
import { useState } from 'react';
import { PAGE_SANDBOX, PHONE_WIDTH } from '../pages.ts';

/** The page live in its sandboxed frame, with a switch to try it at a phone's width. `fill`: as tall as its pane. */
export function PageFrame(props: { src: string; title: string; fill?: boolean }) {
  const [phone, setPhone] = useState(false);
  return (
    <div className={`page-frame${props.fill ? ' fill' : ''}`}>
      <div className="page-frame-bar">
        <span className="muted">Live page, sandboxed: it can't reach Ledung or the network.</span>
        <button className={`small${phone ? ' on' : ''}`} aria-pressed={phone} onClick={() => setPhone(!phone)}>Phone width</button>
      </div>
      <div className="page-frame-stage">
        <iframe
          src={props.src}
          title={props.title}
          sandbox={PAGE_SANDBOX}
          referrerPolicy="no-referrer"
          style={phone ? { width: `${PHONE_WIDTH}px` } : undefined}
        />
      </div>
    </div>
  );
}
