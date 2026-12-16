import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { foldLine } from '../bannerFold.ts';

/**
 * The page's banners, folded to one line on a phone (issue #692; Martin's mockup, Ledung question #2641: "a — Build (b)
 * too, as mocked"). The line holds how many there are, the first one's text cut to one line and a chevron; a tap opens
 * them all, each with its own buttons, and a tap on the line closes them. With a mouse or wider than a phone the line
 * is hidden and the banners show as before (styles.css). The banners are drawn by many components, each of which may
 * draw nothing, so the count and the first text are read from what is actually on the page.
 */
export function BannerFold({ children }: { children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [line, setLine] = useState({ count: 0, first: '' });

  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const read = () => {
      const next = { count: el.children.length, first: el.firstElementChild ? bannerText(el.firstElementChild) : '' };
      setLine((was) => (was.count === next.count && was.first === next.first ? was : next));
    };
    read();
    // A test's DOM may have none; every browser the page runs in has it.
    if (typeof MutationObserver === 'undefined') return;
    const watch = new MutationObserver(read);
    watch.observe(el, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, []);

  // Nothing left to show: the next banner starts folded again.
  useLayoutEffect(() => { if (line.count === 0) setOpen(false); }, [line.count]);

  return (
    <div className={`banner-fold${open ? ' open' : ''}`}>
      {line.count > 0 && (
        <button className="banner-fold-line" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="banner-fold-count">{line.count}</span>
          <span className="banner-fold-first">{foldLine(line.first, line.count)}</span>
          <span className="banner-fold-chev" aria-hidden="true">▾</span>
        </button>
      )}
      <div ref={body} className="banner-fold-body">{children}</div>
    </div>
  );
}

/** A banner's words without its buttons' labels: "Install as app" is not what the banner says. */
function bannerText(el: Element): string {
  const words: string[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) words.push(n.textContent ?? '');
    else if (n instanceof Element && n.tagName !== 'BUTTON') n.childNodes.forEach(walk);
  };
  walk(el);
  return words.join('');
}
