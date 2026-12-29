// One evidence block for every question (issue #576, docs/steps/one-evidence.md, section 4; it was a review's only,
// docs/steps/pr-review.md): the files a question shows its point with, in a fixed order. Pictures as thumbnails that
// open large, video and audio in the browser's own players (streamed from the project file, as the side panel's are,
// #520 and #569), Markdown rendered with its source a click away, and text and logs folded to their first lines.
// Everything a session wrote is shown as text or through Markdown, never as HTML in the page itself; an .html file
// (issue #683) is shown live only in its own sandboxed frame (ProjectPage.tsx), apart from Ledung's page.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { QuestionInfo } from '../../../src/shared/protocol.ts';
import { shownFile, type ReviewEvidence } from '../../../src/shared/questions.ts';
import { api } from '../api.ts';
import { CopyButton, Markdown } from './Markdown.tsx';
import { imageUrl } from './ProjectImage.tsx';
import { AUDIO_WORDS } from './ProjectAudio.tsx';
import { NO_PICTURE, VIDEO_WORDS } from './ProjectVideo.tsx';
import { MediaFaultView, useMediaFault } from './MediaFault.tsx';
import { useOneVideo } from './oneVideo.ts';
import { ZoomImage } from './ZoomImage.tsx';
import { PageFrame } from './ProjectPage.tsx';
import { evidencePageUrl } from '../pages.ts';
import { ProjectPdf } from './ProjectPdf.tsx';
import { evidencePdfUrl } from '../pdf.ts';
import { useRoving } from '../roving.ts';

/**
 * Where the arrow keys and Space belong to what has the focus, not to the page (design section 4): a player, as in a
 * text box, and an unfolded text file or Markdown or a PDF's pages, which scroll with them.
 */
export const MEDIA_OR_LOG = '.rev-text-body, .ev-md-body.open, .pdf-pages, video, audio';

/** A folded text file shows this many lines. */
const FOLDED_LINES = 8;

type Asked = Pick<QuestionInfo, 'id' | 'sessionId'>;

/** What a file is shown as: a picture unless Ledung found otherwise (an older review's has no kind); .md is rendered (D5). */
export function shownAs(e: ReviewEvidence): 'image' | 'page' | 'pdf' | 'video' | 'audio' | 'markdown' | 'text' {
  if (e.kind === 'video' || e.kind === 'audio') return e.kind;
  if (e.kind === 'html') return 'page';
  if (e.kind === 'pdf') return 'pdf';
  if (e.kind === 'text') return /\.md$/i.test(shownFile(e.file)) ? 'markdown' : 'text';
  return 'image';
}

/** The order the block shows them in (design section 4): pictures, pages (issue #683), PDFs (issue #913), video, audio, Markdown, text and logs. */
const ORDER = ['image', 'page', 'pdf', 'video', 'audio', 'markdown', 'text'] as const;

/** The pictures of a question's files, in the order the block shows them: what the large view steps through. */
export const evidenceImages = (files: readonly ReviewEvidence[]): ReviewEvidence[] => files.filter((e) => shownAs(e) === 'image');

const fileChip = (file: string) => <span className="chip mono">{shownFile(file).replace(/^board:[^/]+\/[^/]+\//, 'board: ')}</span>;

/**
 * A question's evidence files. `shown` is the picture open large, by its place among the pictures; the page owns it so
 * its keys can go to the large view first. `heading`: false where the page's Evidence block has the heading already.
 */
export function EvidenceBlock(props: { q: Asked; files: readonly ReviewEvidence[]; shown: number | null; onShow: (i: number | null) => void; heading?: boolean }) {
  const { q, files } = props;
  const images = evidenceImages(files);
  // The thumbnails are one Tab stop; ← / → move between them (issue #542).
  const rove = useRoving(images.length, 0);
  // Each file keeps its place in the question's list: the page asks Ledung for it by that place.
  const placed = files.map((e, n) => ({ e, n, as: shownAs(e) }));
  const of = (kind: (typeof ORDER)[number]) => placed.filter((x) => x.as === kind);
  return (
    <section className="block ev-files">
      {props.heading !== false && <h4>Evidence</h4>}
      {images.length > 0 && (
        <div className="rev-thumbs" role="toolbar" aria-label="Evidence images" {...rove.group}>
          {images.map((e, i) => (
            <figure key={i}>
              <Thumb q={q} ev={e} tabIndex={rove.tabIndex(i)} onOpen={() => props.onShow(i)} />
              <figcaption>{e.caption}</figcaption>
            </figure>
          ))}
        </div>
      )}
      {of('page').map(({ e, n }) => <PageEvidence key={n} q={q} n={n} ev={e} />)}
      {of('pdf').map(({ e, n }) => <PdfEvidence key={n} q={q} n={n} ev={e} />)}
      {of('video').map(({ e, n }) => <MediaEvidence key={n} q={q} n={n} ev={e} />)}
      {of('audio').map(({ e, n }) => <MediaEvidence key={n} q={q} n={n} ev={e} />)}
      {of('markdown').map(({ e, n }) => <MarkdownEvidence key={n} q={q} n={n} ev={e} />)}
      {of('text').map(({ e, n }) => <TextEvidence key={n} q={q} n={n} ev={e} />)}
      {props.shown !== null && images[props.shown] && <ImageLarge q={q} images={images} at={props.shown} onShow={props.onShow} />}
    </section>
  );
}

/** A picture's thumbnail; one that can't be shown says so, and opening it large gives the reason. */
function Thumb({ q, ev, tabIndex, onOpen }: { q: Asked; ev: ReviewEvidence; tabIndex: number; onOpen: () => void }) {
  const [broken, setBroken] = useState(false);
  return (
    <button className="rev-thumb" tabIndex={tabIndex} data-rove="" aria-label={`Open large: ${ev.caption}`} onClick={onOpen}>
      {broken ? <span className="rev-thumb-problem">Can't be shown</span> : <img src={imageUrl(q.sessionId, ev.file)} alt="" onError={() => setBroken(true)} />}
    </button>
  );
}

/** A picture large, over the page, with arrows to the others; closing it is back on the question. */
function ImageLarge(props: { q: Asked; images: ReviewEvidence[]; at: number; onShow: (i: number | null) => void }) {
  const { images, at } = props;
  const e = images[at]!;
  const go = (d: number) => props.onShow((at + d + images.length) % images.length);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus(), []);
  return (
    <div className="rev-large" role="dialog" aria-modal="true" aria-label={e.caption} onClick={(ev) => { if (ev.target === ev.currentTarget) props.onShow(null); }}>
      <div className="rev-large-bar">
        <span className="rev-large-caption">{e.caption} <span className="muted">· {at + 1} / {images.length} · wheel or pinch to zoom, drag to move</span></span>
        <button ref={close} className="icon" aria-label="Close: back to the question" title="Close (Esc)" onClick={() => props.onShow(null)}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" /></svg>
        </button>
      </div>
      <div className="rev-large-stage">
        {/* Zoomable (issue #552): a click beside the image closes it, as a click on the backdrop does. */}
        <ZoomImage key={e.file} src={imageUrl(props.q.sessionId, e.file)} alt={e.caption} onOutside={() => props.onShow(null)} />
        {images.length > 1 && (
          <>
            <button className="nav l" onClick={() => go(-1)} aria-label="Previous screenshot">‹</button>
            <button className="nav r" onClick={() => go(1)} aria-label="Next screenshot">›</button>
          </>
        )}
      </div>
    </div>
  );
}

/** A file's text from Ledung, read again now; for audio and video, whether the file changed since it was asked. */
function useEvidence(q: Asked, n: number) {
  const [got, setGot] = useState<{ content: string; media?: { changed: boolean; gone?: string } } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.evidenceText(q.id, n).then((f) => live && setGot(f), (e: Error) => live && setProblem(e.message));
    return () => { live = false; };
  }, [q.id, n]);
  return { got, problem };
}

/** The caption and the file's name above it, and its chips. */
function FileHead({ ev, children }: { ev: ReviewEvidence; children?: ReactNode }) {
  return (
    <div className="rev-text-head">
      <span className="rev-text-caption">{ev.caption}</span>
      {fileChip(ev.file)}
      {children}
    </div>
  );
}

/**
 * An HTML page (issue #683), live in its sandboxed frame, so a mockup can be tried from the question, on a phone too: the
 * copy Ledung kept when it was asked, so it is the page as asked, whatever the folder holds now.
 */
function PageEvidence({ q, n, ev }: { q: Asked; n: number; ev: ReviewEvidence }) {
  return (
    <div className="rev-text ev-page">
      <FileHead ev={ev} />
      <PageFrame src={evidencePageUrl(q.id, n)} title={ev.caption} />
    </div>
  );
}

/** A PDF (issue #913) in Ledung's own viewer, loaded once it is near the screen: the copy Ledung kept when it was asked. */
function PdfEvidence({ q, n, ev }: { q: Asked; n: number; ev: ReviewEvidence }) {
  return (
    <div className="rev-text ev-pdf">
      <FileHead ev={ev} />
      <ProjectPdf url={evidencePdfUrl(q.id, n)} title={ev.caption} />
    </div>
  );
}

/**
 * A video or an audio file in the browser's own player, streamed from the project file (design section 4). Changed
 * since it was asked: it still plays, under a chip that says so; gone: said, so the history is never misleading. A
 * player that fails says why as the side panel's does (issue #734), with Retry when another try can help and Download.
 * A video loads only when played, and only one at a time on the page (issue #744, oneVideo.ts).
 */
function MediaEvidence({ q, n, ev }: { q: Asked; n: number; ev: ReviewEvidence }) {
  const { got, problem: readProblem } = useEvidence(q, n);
  const [noPicture, setNoPicture] = useState(false);
  const src = `/api/questions/${q.id}/evidence/${n}/media`;
  const video = ev.kind === 'video';
  const { fault, round, onError, retry } = useMediaFault(src, video ? VIDEO_WORDS : AUDIO_WORDS);
  const one = useOneVideo();
  const gone = got?.media?.gone ?? readProblem;
  return (
    <div className="rev-text rev-media">
      <FileHead ev={ev}>{got?.media?.changed && !gone && <span className="chip warn">changed since asked</span>}</FileHead>
      {gone ? <p className="muted">{gone}</p> : fault ? (
        <MediaFaultView fault={fault} download={`${src}?download=1`} onRetry={retry} />
      ) : (
        <>
          {noPicture && <p className="error">{NO_PICTURE}</p>}
          {video ? (
            <video
              key={`${round}.${one.generation}`} ref={one.ref} className="ev-video" src={src} controls preload="none" playsInline
              aria-label={ev.caption} onPlay={one.onPlay}
              onError={onError}
              onLoadedMetadata={(e) => setNoPicture(e.currentTarget.videoWidth === 0)}
            />
          ) : (
            <audio
              key={round} className="ev-audio" src={src} controls preload="metadata" aria-label={ev.caption}
              onError={onError}
            />
          )}
        </>
      )}
    </div>
  );
}

/**
 * A Markdown file shown rendered (D5: an older question's too), folded to a set height with Show all, and its source a
 * click away (Rendered / Source) with Copy. Rendered without the file viewer's links and pictures: a picture in it says
 * "[image not shown]" and a relative link is not followed; HTML in it is shown as text (design section 7).
 */
function MarkdownEvidence({ q, n, ev }: { q: Asked; n: number; ev: ReviewEvidence }) {
  const { got, problem } = useEvidence(q, n);
  const [source, setSource] = useState(false);
  const [open, setOpen] = useState(false);
  const text = got?.content ?? null;
  const lines = text === null ? 0 : text.replace(/\n$/, '').split('\n').length;
  return (
    <div className="rev-text ev-md">
      <FileHead ev={ev}>
        {text !== null && (
          <span className="ev-md-tools">
            <span className="ev-toggle" role="group" aria-label="Show as">
              <button className={`small${source ? '' : ' on'}`} aria-pressed={!source} onClick={() => setSource(false)}>Rendered</button>
              <button className={`small${source ? ' on' : ''}`} aria-pressed={source} onClick={() => setSource(true)}>Source</button>
            </span>
            <CopyButton text={text} />
          </span>
        )}
      </FileHead>
      {problem ? <p className="error">{problem}</p> : text === null ? <p className="muted">Loading…</p> : (
        <>
          {source
            ? <pre className={`rev-text-body${open ? ' open' : ''}`} tabIndex={open ? 0 : undefined}>{open ? text : text.split('\n').slice(0, FOLDED_LINES * 2).join('\n')}</pre>
            : <div className={`ev-md-body prose${open ? ' open' : ''}`} tabIndex={open ? 0 : undefined}><Markdown text={text} noFileLinks writer={q.sessionId} /></div>}
          {lines > FOLDED_LINES && (
            <button className="small rev-text-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Fold' : 'Show all'}</button>
          )}
        </>
      )}
    </div>
  );
}

/** A text file or log: its first lines in a fixed-width font, unfolding to the whole file in a scrolling box. */
function TextEvidence({ q, n, ev }: { q: Asked; n: number; ev: ReviewEvidence }) {
  const { got, problem } = useEvidence(q, n);
  const [open, setOpen] = useState(false);
  const text = got?.content ?? null;
  const lines = text === null ? [] : text.replace(/\n$/, '').split('\n');
  const more = lines.length > FOLDED_LINES;
  return (
    <div className="rev-text">
      <FileHead ev={ev}>{text !== null && <span className="muted">{lines.length} line{lines.length === 1 ? '' : 's'}</span>}</FileHead>
      {problem ? <p className="error">{problem}</p> : text === null ? <p className="muted">Loading…</p> : (
        <>
          <pre className={`rev-text-body${open ? ' open' : ''}`} tabIndex={open ? 0 : undefined}>{open ? text : lines.slice(0, FOLDED_LINES).join('\n')}</pre>
          {more && (
            <button className="small rev-text-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? 'Fold' : `Show all ${lines.length} lines`}
            </button>
          )}
        </>
      )}
    </div>
  );
}
