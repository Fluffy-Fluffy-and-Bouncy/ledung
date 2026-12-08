// A shot opened large, to look closely (issue #552): the wheel or a pinch zooms around the pointer, dragging moves it,
// and from one image pixel per screen pixel up it is drawn with nearest-neighbour scaling, so pixel art stays crisp.
// An animated GIF or WebP keeps playing: it is the browser's own <img>, only sized and placed. Sized by its width and
// height rather than a CSS scale, so the browser draws it at that size (a scaled layer can be smoothed afterwards).
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { crisp, fitView, pinch, zoomAt, zoomLabel, zoomLimits, type Point, type ZoomView } from '../zoom.ts';

/** How far a press may move and still count as a click (a click outside the image closes it). */
const CLICK_SLOP = 5;

export function ZoomImage(props: { src: string; alt: string; onOutside?: () => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [view, setView] = useState<ZoomView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Once the person zooms or moves it, a resize keeps their view; until then it is fitted again.
  const touched = useRef(false);
  const pointers = useRef(new Map<number, Point>());
  const travel = useRef(0);
  /** Where the last press began: on the image, on the stage beside it, or elsewhere (the zoom bar). */
  const pressedOn = useRef<'image' | 'beside' | 'other'>('other');

  const box = () => {
    const r = stage.current?.getBoundingClientRect();
    return r ? { w: r.width, h: r.height, left: r.left, top: r.top } : null;
  };
  const fitted = useCallback((): ZoomView | null => {
    const b = box();
    return natural && b ? fitView(natural.w, natural.h, b.w, b.h) : null;
  }, [natural]);
  const limits = () => zoomLimits(fitted()?.k ?? 1);
  const fit = useCallback(() => {
    touched.current = false;
    setView(fitted());
  }, [fitted]);

  useEffect(() => {
    fit();
    const el = stage.current;
    if (!el) return;
    const watch = new ResizeObserver(() => { if (!touched.current) fit(); });
    watch.observe(el);
    return () => watch.disconnect();
  }, [fit]);

  // The wheel zooms; a passive listener (React's) could not keep the page from scrolling.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const b = box();
      if (!b) return;
      const step = e.deltaMode === 1 ? 0.05 : e.deltaMode === 2 ? 0.5 : 0.0015;
      touched.current = true;
      setView((v) => v && zoomAt(v, Math.exp(-e.deltaY * step), e.clientX - b.left, e.clientY - b.top, limits()));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  const at = (e: { clientX: number; clientY: number }): Point => {
    const b = box();
    return { x: e.clientX - (b?.left ?? 0), y: e.clientY - (b?.top ?? 0) };
  };
  const onPointerDown = (e: ReactPointerEvent) => {
    const target = e.target as HTMLElement;
    // The zoom bar (its buttons, its label, the room between them) is neither the image nor beside it; nor is a
    // right or middle press.
    if (target.closest('.zoom-tools') || e.button !== 0) {
      if (pointers.current.size === 0) pressedOn.current = 'other';
      return;
    }
    // Captured, the release and the click come from the stage: where it was pressed is kept now.
    if (pointers.current.size === 0) {
      travel.current = 0;
      pressedOn.current = target.tagName === 'IMG' ? 'image' : target === e.currentTarget ? 'beside' : 'other';
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, at(e));
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const was = pointers.current.get(e.pointerId);
    if (!was) return;
    const now = at(e);
    const others = [...pointers.current.entries()].filter(([id]) => id !== e.pointerId);
    pointers.current.set(e.pointerId, now);
    travel.current += Math.hypot(now.x - was.x, now.y - was.y);
    if (travel.current < CLICK_SLOP) return;
    touched.current = true;
    if (others.length === 0) setView((v) => v && { ...v, x: v.x + now.x - was.x, y: v.y + now.y - was.y });
    else {
      const other = others[0]![1];
      setView((v) => v && pinch(v, was, other, now, other, limits()));
    }
  };
  const onPointerUp = (e: ReactPointerEvent) => {
    if (!pointers.current.delete(e.pointerId)) return;
    if (pointers.current.size === 0 && travel.current < CLICK_SLOP && pressedOn.current === 'beside') props.onOutside?.();
  };
  const step = (factor: number) => {
    const b = box();
    if (!b) return;
    touched.current = true;
    setView((v) => v && zoomAt(v, factor, b.w / 2, b.h / 2, limits()));
  };
  const actual = () => {
    const b = box();
    if (!b) return;
    touched.current = true;
    setView((v) => v && zoomAt(v, 1 / v.k, b.w / 2, b.h / 2, { min: 1, max: 1 }));
  };

  let tools: ReactNode = null;
  if (view && !problem) {
    tools = (
      <div className="zoom-tools" role="group" aria-label="Zoom">
        <button className="small" onClick={() => step(1 / 1.5)} aria-label="Zoom out" title="Zoom out">−</button>
        <span className="zoom-level" aria-live="polite">{zoomLabel(view)}</span>
        <button className="small" onClick={() => step(1.5)} aria-label="Zoom in" title="Zoom in">+</button>
        <button className="small" onClick={fit} title="The whole image">Fit</button>
        <button className="small" onClick={actual} title="One image pixel per screen pixel">1:1</button>
      </div>
    );
  }

  return (
    <div
      className="zoom-stage"
      ref={stage}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={(e) => { pointers.current.delete(e.pointerId); }}
      onDoubleClick={(e) => {
        if (pressedOn.current !== 'image') return;
        if (touched.current) return fit();
        const p = at(e);
        touched.current = true;
        setView((v) => v && zoomAt(v, 2, p.x, p.y, limits()));
      }}
    >
      {problem ? <p className="error">{problem}</p> : (
        <img
          src={props.src}
          alt={props.alt}
          draggable={false}
          className={`zoom-img${view && crisp(view) ? ' crisp' : ''}`}
          style={view && natural ? { width: natural.w * view.k, height: natural.h * view.k, transform: `translate(${view.x}px, ${view.y}px)` } : { visibility: 'hidden' }}
          onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          onError={() => {
            // The browser says nothing about why; the server's answer does.
            fetch(props.src, { credentials: 'same-origin' })
              .then((r) => r.json())
              .then((d: { error?: string }) => setProblem(d.error ?? 'The image could not be shown.'))
              .catch(() => setProblem('The image could not be shown.'));
          }}
        />
      )}
      {tools}
    </div>
  );
}

/**
 * A shot over the page, large and zoomable (issue #552): Esc, the close button or a click beside the image closes it.
 * Esc is caught before the view under it sees it, since that view closes on Esc too.
 */
export function ZoomOverlay(props: { src: string; alt: string; caption: ReactNode; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  const onClose = useRef(props.onClose);
  onClose.current = props.onClose;
  useEffect(() => {
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <div className="rev-large zoom-overlay" role="dialog" aria-modal="true" aria-label={props.alt}>
      <div className="rev-large-bar">
        <span className="rev-large-caption">{props.caption}</span>
        <button ref={close} className="icon" aria-label="Close" title="Close (Esc)" onClick={props.onClose}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" /></svg>
        </button>
      </div>
      <div className="rev-large-stage">
        <ZoomImage key={props.src} src={props.src} alt={props.alt} onOutside={props.onClose} />
      </div>
    </div>
  );
}
