// A read-only panel showing a file from the session's project folder, opened from a link in the chat.
// Links inside a Markdown file open the linked file in the same panel, with Back.
import { useEffect, useMemo, useRef, useState } from 'react';
import { languageOf, withinCap } from '../highlight.ts';
import { useHighlighter } from '../useHighlighter.ts';
import type { ProjectFileView } from '../../../src/shared/protocol.ts';
import { api } from '../api.ts';
import { CopyButton, Markdown } from './Markdown.tsx';
import { isImagePath, ProjectImage } from './ProjectImage.tsx';
import { isVideoPath, ProjectVideo } from './ProjectVideo.tsx';
import { isAudioPath, ProjectAudio } from './ProjectAudio.tsx';
import { ProjectModel3d } from './ProjectModel3d.tsx';
import { isModel3dPath } from '../model3d.ts';
import { ProjectPdf } from './ProjectPdf.tsx';
import { isPdfPath, pdfUrl } from '../pdf.ts';
import { PageFrame } from './ProjectPage.tsx';
import { isPagePath, pageUrl } from '../pages.ts';
import type { SpotBox } from '../spots.ts';
import { SENT_IMAGE_PREFIX } from '../chatImages.ts';
import { usePaneWidth } from './PaneResizer.tsx';

/** The folder part of a project-relative path ("docs/steps/a.md" → "docs/steps"). */
export function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? '' : path.slice(0, i);
}

/**
 * Whether the focus is on something that takes the arrow keys itself, so they don't move to another picture there
 * (issue #558): a text box, a video (it seeks) or a slider, a drag handle (the pane's width), an unfolded text file.
 */
export function takesArrows(el: Element | null): boolean {
  if (!el) return false;
  if (/^(INPUT|TEXTAREA|SELECT|VIDEO|AUDIO)$/.test(el.tagName) || (el as HTMLElement).isContentEditable) return true;
  return !!el.closest('[role="separator"], [role="slider"], .rev-text-body, .file-text');
}

/** The pictures and videos of a folder listing, in its order: the set ‹ › and ← → go through in the Files pane. */
export function mediaOf(entries: readonly { path: string; dir: boolean }[]): string[] {
  return entries.filter((e) => !e.dir && (isImagePath(e.path) || isVideoPath(e.path))).map((e) => e.path);
}

/** A text file's lines, numbered beside it; the numbers are drawn by CSS, so copying takes only the text (issue #225). */
export function NumberedText({ text, path }: { text: string; path: string }) {
  const lines = text.replace(/\n$/, '').split('\n');
  const hl = useHighlighter();
  const language = languageOf(path);
  // Coloured by its extension (Martin on question #346); unknown types and files past the cap stay plain.
  const coloured = useMemo(
    () => (hl && language && withinCap(text, lines.length) ? hl(lines.join('\n'), language) : null),
    [hl, language, text],
  );
  return (
    <pre className="file-text numbered hl" style={{ ['--ln-width' as string]: `${String(lines.length).length + 1}ch` }}>
      <code>{coloured
        ? coloured.map((html, i) => <span className="ln-row" key={i} dangerouslySetInnerHTML={{ __html: `${html}\n` }} />)
        : lines.map((l, i) => <span className="ln-row" key={i}>{l}{'\n'}</span>)}</code>
    </pre>
  );
}

export function FileViewer(props: {
  sessionId: string; stack: string[]; onOpen: (path: string) => void; onBack: () => void; onClose: () => void;
  /** Opened from the Files pane (issue #225): which of the session's folders, and Back returns to the pane. */
  folder?: 'session' | 'project';
  backToPane?: boolean;
  /**
   * Shows another file in place of this one (issue #558): from the Files pane, ‹ › and ← → go to the next or previous
   * picture or video in the same folder, wrapping round as the question pages' do.
   */
  onSwap?: (path: string) => void;
  /** The session's message box, for the spots marked on a 3D model (issue #800). */
  spots?: SpotBox;
}) {
  const link = props.stack[props.stack.length - 1]!;
  const [file, setFile] = useState<ProjectFileView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pane = usePaneWidth<HTMLElement>('chat-pane');
  const [full, setFull] = useState(false);
  const image = isImagePath(link);
  // A video (issue #520) is streamed by the <video> itself, like an image by the <img>; neither is read as text.
  const video = !image && isVideoPath(link);
  // An audio file (issue #569) too, by the <audio>; it is not one of the pictures and videos ‹ › go through.
  const audio = !image && !video && isAudioPath(link);
  // An HTML page (issue #683) is loaded by its sandboxed frame, live; never read here as text.
  const page = !image && !video && !audio && isPagePath(link);
  // A 3D model (issue #545) is fetched and drawn by its own viewer.
  const model = !image && isModel3dPath(link);
  // A PDF (issue #913) too.
  const pdf = !image && isPdfPath(link);
  const media = image || video || audio || page || model || pdf;
  const [siblings, setSiblings] = useState<string[] | null>(null);
  const folderPath = dirOf(link);
  const browse = (image || video) && !!props.folder && !!props.onSwap;

  useEffect(() => {
    setFull(false);
    if (media) return; // An image is loaded by the <img> itself, a video by the <video>, a sound by the <audio>, a page by its frame, a model or a PDF by its viewer.
    let current = true;
    setFile(null);
    setError(null);
    api.file(props.sessionId, link, props.folder).then(
      (f) => current && setFile(f),
      (e: Error) => current && setError(e.message),
    );
    return () => {
      current = false;
    };
  }, [props.sessionId, link, media, props.folder]);

  // The folder's pictures and videos, listed again only when the folder changes, not on each step through it.
  useEffect(() => {
    if (!browse || !props.folder) return setSiblings(null);
    let current = true;
    api.tree(props.sessionId, props.folder, folderPath).then(
      (l) => current && setSiblings(mediaOf(l.entries)),
      () => current && setSiblings(null),
    );
    return () => {
      current = false;
    };
  }, [props.sessionId, props.folder, folderPath, browse]);

  const at = siblings ? siblings.indexOf(link) : -1;
  const count = siblings?.length ?? 0;
  const go = (d: 1 | -1) => {
    if (at < 0 || count < 2) return;
    props.onSwap?.(siblings![(at + d + count) % count]!);
  };
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    if (!browse) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return; // as the screenshot judge leaves them
      // A dialog over the page (a confirmation, a large view) has the keys.
      if (takesArrows(document.activeElement) || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      goRef.current(e.key === 'ArrowRight' ? 1 : -1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [browse]);

  return (
    <aside className="file-panel" aria-label="File" ref={pane.ref}>
      {pane.handle}
      <header className="file-head">
        {(props.stack.length > 1 || props.backToPane) && <button className="small" onClick={props.onBack}>{props.backToPane && props.stack.length === 1 ? '‹ Files' : 'Back'}</button>}
        <span className="file-path" title={(!media && file?.path) || link}>{(!media && file?.path) || (link.startsWith(SENT_IMAGE_PREFIX) ? 'Image you sent' : link)}</span>
        {browse && at >= 0 && count > 1 && (
          <span className="file-step" role="group" aria-label="Pictures and videos in this folder">
            <button className="small" onClick={() => go(-1)} aria-label="Previous picture or video" title="Previous (←)">‹</button>
            <span className="muted">{at + 1} / {count}</span>
            <button className="small" onClick={() => go(1)} aria-label="Next picture or video" title="Next (→)">›</button>
          </span>
        )}
        {image && <button className="small" onClick={() => setFull(!full)}>{full ? 'Fit to panel' : 'Full size'}</button>}
        {!media && file && <CopyButton text={file.content} label="Copy all" />}
        <button className="small" onClick={props.onClose} aria-label="Close">Close</button>
      </header>
      <div className="file-body">
        {!media && error && <p className="error">{error}</p>}
        {image && <ProjectImage key={link} sessionId={props.sessionId} path={link} folder={props.folder} full={full} onClick={() => setFull(!full)} />}
        {video && <ProjectVideo key={link} sessionId={props.sessionId} path={link} folder={props.folder} />}
        {audio && <ProjectAudio key={link} sessionId={props.sessionId} path={link} folder={props.folder} />}
        {page && <PageFrame key={link} src={pageUrl(props.sessionId, link, props.folder)} title={link} fill />}
        {model && <ProjectModel3d key={link} sessionId={props.sessionId} path={link} folder={props.folder} spots={props.spots} />}
        {pdf && <ProjectPdf key={link} url={pdfUrl(props.sessionId, link, props.folder)} title={link} fill />}
        {!media && !file && !error && <p className="muted">Loading…</p>}
        {!media && file?.kind === 'markdown' && <Markdown text={file.content} baseDir={dirOf(file.path)} onOpenFile={props.onOpen} sessionId={props.sessionId} />}
        {!media && file?.kind === 'text' && <NumberedText text={file.content} path={file.path} />}
      </div>
    </aside>
  );
}
