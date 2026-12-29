// A PDF from the session's project folder in the file viewer, or a question's evidence (issue #913; Martin, 2026-12-29,
// Ledung question #254: "a — Ready: beside the chat and in questions"), drawn by Ledung itself with pdf.js, so it is the
// same in every browser, the desktop app and on a phone. pdf.js comes with it only when a PDF opens.
import { useEffect, useRef, useState } from 'react';
import { PdfProblem, ZOOM_STEP } from '../pdf.ts';
import type { PdfPlace, PdfScene } from '../pdfScene.ts';

/** `url`: where its bytes come from (pdf.ts). `fill`: as tall as its pane, and loaded at once; else once it is near the screen. */
export function ProjectPdf({ url, title, fill = false }: { url: string; title: string; fill?: boolean }) {
  const stage = useRef<HTMLDivElement>(null);
  const pages = useRef<HTMLDivElement>(null);
  const scene = useRef<PdfScene | null>(null);
  const [near, setNear] = useState(fill);
  const [count, setCount] = useState<number | null>(null);
  const [place, setPlace] = useState<PdfPlace | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // A question may hold ten PDFs of 50 MB: each is read when the person gets to it.
  useEffect(() => {
    if (near || !stage.current) return;
    const watch = new IntersectionObserver((seen) => { if (seen.some((e) => e.isIntersecting)) setNear(true); }, { rootMargin: '300px' });
    watch.observe(stage.current);
    return () => watch.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near) return;
    const stop = new AbortController();
    setCount(null);
    setPlace(null);
    setProblem(null);
    void (async () => {
      try {
        const r = await fetch(url, { credentials: 'same-origin', signal: stop.signal });
        if (!r.ok) {
          // Only Ledung's own refusal is JSON with a sentence; a relay's or a proxy's error page is the connection's.
          const said = await r.json().then((d: { error?: unknown }) => (typeof d.error === 'string' ? d.error : null), () => null);
          throw new PdfProblem(said ?? 'The PDF could not be loaded.');
        }
        const bytes = new Uint8Array(await r.arrayBuffer());
        const { showPdf } = await import('../pdfScene.ts')
          .catch(() => { throw new PdfProblem('The PDF viewer could not be loaded. Reload the page and open the PDF again.'); });
        if (stop.signal.aborted || !pages.current) return;
        const made = await showPdf(pages.current, bytes, setPlace, stop.signal);
        if (stop.signal.aborted) return made.dispose();
        scene.current = made;
        setCount(made.pages);
      } catch (e) {
        if (stop.signal.aborted) return;
        setProblem(e instanceof PdfProblem ? e.message : 'The PDF could not be loaded; the connection may have dropped. Close it and open it again.');
      }
    })();
    return () => {
      stop.abort();
      scene.current?.dispose();
      scene.current = null;
    };
  }, [url, near]);

  if (problem) return <p className="error">{problem}</p>;
  const ready = count !== null && place !== null;
  const zoom = (times: number) => scene.current?.zoom(place!.scale * times);
  return (
    <div className={`pdf-view${fill ? ' fill' : ''}`}>
      <div className="pdf-stage" ref={stage}>
        {/* Its own box, scrolled with the keys once it has the focus. */}
        <div className="pdf-pages" ref={pages} tabIndex={0} role="document" aria-label={`PDF: ${title}`} />
        {!ready && <p className="muted">Loading the PDF…</p>}
      </div>
      <div className="pdf-bar">
        <span className="muted">{ready && `Page ${place.page} of ${count}`}</span>
        <div>
          <button className="small" disabled={!ready} onClick={() => zoom(1 / ZOOM_STEP)} aria-label="Zoom out" title="Zoom out">−</button>
          <span className="pdf-zoom muted">{ready && `${Math.round(place.scale * 100)} %`}</span>
          <button className="small" disabled={!ready} onClick={() => zoom(ZOOM_STEP)} aria-label="Zoom in" title="Zoom in">+</button>
          <button className={`small${place?.fit ? ' primary' : ''}`} aria-pressed={!!place?.fit} disabled={!ready} onClick={() => scene.current?.zoom(null)} title="Make the pages as wide as the box">Fit width</button>
        </div>
      </div>
    </div>
  );
}
