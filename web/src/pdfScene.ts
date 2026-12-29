// Draws a PDF's pages into the page (issue #913) with pdf.js, which comes with this file only when a PDF opens. Its older
// browsers' build, since the page is opened on phones too.
//
// The page's content security policy stays as it is, so WebAssembly is off: pdf.js then takes its JavaScript decoders for
// JPEG 2000, JBIG2 and fax pictures, and an ICC colour is drawn as the plain colour space it stands in for. Those
// decoders, the character maps and the standard fonts come from Ledung itself (PDFJS_FILES in web/vite.config.ts).
//
// Nothing in a PDF runs or loads by itself: pdf.js's scripting is a part of its own that is never loaded, XFA forms are
// off, and of its annotations only links are made here, as this page's own.
import { getDocument, PDFWorker, RenderingCancelledException, TextLayer, type PDFDocumentLoadingTask, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pdfFault, pdfLink, PdfProblem, pixelRatio, zoomWithin } from './pdf.ts';

/** CSS pixels to a PDF's point: 96 to 72 an inch. */
const CSS_UNITS = 96 / 72;
/** The space around the pages, as .pdf-pages has it. */
const EDGE = 8;

export interface PdfScene {
  readonly pages: number;
  /** Sets the size of the pages, 1 being their own; null: as wide as the box, whatever that becomes. */
  zoom(scale: number | null): void;
  dispose(): void;
}

/** The page on the screen, and the size it is shown at. */
export interface PdfPlace { page: number; scale: number; fit: boolean }

interface Shown {
  div: HTMLDivElement;
  /** In CSS pixels at scale 1: the first page's until the page itself has been read. */
  width: number;
  height: number;
  page: PDFPageProxy | null;
  near: boolean;
  /** Ends the drawing under way. */
  stop: (() => void) | null;
}

/** Opens `bytes` in `box`, which scrolls; `at` hears where the person is. The bytes are handed over to the worker. */
export async function showPdf(box: HTMLElement, bytes: Uint8Array<ArrayBuffer>, at: (place: PdfPlace) => void, signal: AbortSignal): Promise<PdfScene> {
  const files = new URL('/pdfjs/', location.href).href;
  const thread = new Worker(new URL('./pdfWorker.ts', import.meta.url), { type: 'module' });
  const worker = new PDFWorker({ port: thread as unknown as null });
  let task: PDFDocumentLoadingTask | null = null;
  const end = () => {
    // pdf.js takes the PDF's fonts out of the page only once its worker has answered, so the worker is ended after that,
    // or after two seconds if it is stuck.
    const late = new Promise((r) => setTimeout(r, 2000));
    void Promise.race([task?.destroy(), late]).catch(() => {}).then(() => {
      worker.destroy();
      thread.terminate();
    });
  };
  try {
    const broken = new Promise<never>((_, refuse) => {
      thread.addEventListener('error', () => refuse(new PdfProblem('The PDF viewer could not be loaded. Reload the page and open the PDF again.')));
      signal.addEventListener('abort', () => refuse(new PdfProblem('Closed.')));
    });
    task = getDocument({
      data: bytes, worker, useWasm: false, enableXfa: false, useWorkerFetch: true, verbosity: 0,
      wasmUrl: `${files}wasm/`, cMapUrl: `${files}cmaps/`, standardFontDataUrl: `${files}standard_fonts/`,
    });
    const doc = await Promise.race([task.promise, broken]);
    const first = await Promise.race([doc.getPage(1), broken]);
    return lay(box, doc.numPages, first, (n) => doc.getPage(n), async (dest) => {
      const to = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
      if (!Array.isArray(to)) return null;
      return typeof to[0] === 'number' ? to[0] + 1 : (await doc.getPageIndex(to[0])) + 1;
    }, at, end);
  } catch (e) {
    end();
    throw e instanceof PdfProblem ? e : new PdfProblem(pdfFault((e as Error | undefined)?.name));
  }
}

function lay(
  box: HTMLElement, count: number, first: PDFPageProxy, read: (n: number) => Promise<PDFPageProxy>,
  pageOf: (dest: unknown) => Promise<number | null>, at: (place: PdfPlace) => void, end: () => void,
): PdfScene {
  let over = false;
  const size = (page: PDFPageProxy) => {
    const { width, height } = page.getViewport({ scale: CSS_UNITS });
    return { width, height };
  };
  const usual = size(first);
  const shown: Shown[] = Array.from({ length: count }, (_, i) => {
    const div = document.createElement('div');
    div.className = 'pdf-page';
    div.setAttribute('role', 'group');
    div.setAttribute('aria-label', `Page ${i + 1}`);
    return { div, ...usual, page: null, near: false, stop: null };
  });

  let chosen: number | null = null;
  /** The size that makes the first page as wide as the box. */
  const fitting = () => zoomWithin(Math.max(1, box.clientWidth - EDGE * 2) / usual.width);
  let scale = fitting();
  const fitSize = (s: Shown) => {
    s.div.style.width = `${Math.floor(s.width * scale)}px`;
    s.div.style.height = `${Math.floor(s.height * scale)}px`;
    s.div.style.setProperty('--total-scale-factor', String(scale * CSS_UNITS));
  };
  shown.forEach(fitSize);
  box.replaceChildren(...shown.map((s) => s.div));

  /** The page across the box's upper third, counted from 0. */
  const current = (): number => {
    const line = box.scrollTop + box.clientHeight / 3;
    // At the very end the last page, however short it is.
    if (box.scrollTop > 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 1) return count - 1;
    let low = 0;
    let high = count - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (shown[mid]!.div.offsetTop <= line) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  const tell = () => at({ page: current() + 1, scale, fit: chosen === null });

  const clear = (s: Shown) => {
    s.stop?.();
    s.stop = null;
    s.div.replaceChildren();
    // pdf.js keeps a page's decoded pictures until it is told.
    s.page?.cleanup();
  };

  /** Draws a page at the size it has now; what was drawn stays, stretched, until the new drawing is whole. */
  async function draw(n: number): Promise<void> {
    const s = shown[n]!;
    s.stop?.();
    let ended = false;
    const stops: (() => void)[] = [];
    s.stop = () => {
      ended = true;
      stops.forEach((f) => f());
    };
    const gone = () => ended || over;
    try {
      const page = s.page ?? (n === 0 ? first : await read(n + 1));
      if (gone()) return;
      if (!s.page) {
        s.page = page;
        Object.assign(s, size(page));
        fitSize(s);
      }
      const ratio = pixelRatio(s.width * scale, s.height * scale, window.devicePixelRatio || 1);
      const canvas = document.createElement('canvas');
      const viewport = page.getViewport({ scale: scale * CSS_UNITS * ratio });
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const drawing = page.render({ canvas, viewport });
      stops.push(() => drawing.cancel());
      await drawing.promise;
      if (gone()) return;
      const text = document.createElement('div');
      text.className = 'pdf-text';
      s.div.replaceChildren(canvas, text);
      const layer = new TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport: page.getViewport({ scale: scale * CSS_UNITS }) });
      stops.push(() => layer.cancel());
      const [links] = await Promise.all([linksOf(page), layer.render()]);
      if (gone()) return;
      const last = document.createElement('div');
      last.className = 'pdf-end';
      text.append(last);
      s.div.append(...links);
    } catch (e) {
      if (gone() || e instanceof RenderingCancelledException) return;
      // One page's trouble is that page's: the others are still shown, and this one says so, never empty.
      if (s.div.querySelector('canvas')) return;
      const p = document.createElement('p');
      p.textContent = `Page ${n + 1} can't be shown: something in it could not be read.`;
      s.div.replaceChildren(p);
    }
  }

  const goTo = (n: number) => {
    const to = shown[n - 1];
    if (to) box.scrollTop = to.div.offsetTop - EDGE;
  };

  /** The page's links: a web address opens as Ledung's other links do, a place in the document is scrolled to. */
  async function linksOf(page: PDFPageProxy): Promise<HTMLAnchorElement[]> {
    const view = page.getViewport({ scale: 1 });
    const made: HTMLAnchorElement[] = [];
    // A page whose annotations can't be read is still shown.
    for (const a of await page.getAnnotations().catch(() => [])) {
      if (a.subtype !== 'Link') continue;
      const href = pdfLink(a.url);
      if (!href && !a.dest) continue;
      const link = document.createElement('a');
      if (href) {
        Object.assign(link, { href, target: '_blank', rel: 'noreferrer noopener', title: href });
        link.setAttribute('aria-label', href);
      } else {
        link.href = '#';
        link.setAttribute('aria-label', 'Go to another page in this PDF');
        link.addEventListener('click', (e) => {
          e.preventDefault();
          pageOf(a.dest).then((n) => { if (n && !over) goTo(n); }, () => {});
        });
      }
      const [x1, y1] = view.convertToViewportPoint(a.rect[0], a.rect[1]) as [number, number];
      const [x2, y2] = view.convertToViewportPoint(a.rect[2], a.rect[3]) as [number, number];
      const share = (v: number, of: number) => `${(100 * v) / of}%`;
      Object.assign(link.style, {
        left: share(Math.min(x1, x2), view.width), top: share(Math.min(y1, y2), view.height),
        width: share(Math.abs(x2 - x1), view.width), height: share(Math.abs(y2 - y1), view.height),
      });
      made.push(link);
    }
    return made;
  }

  // Only the pages near the screen are drawn and kept: a long document costs what a short one does.
  const place = new Map<Element, number>(shown.map((s, i) => [s.div, i]));
  const watch = new IntersectionObserver((seen) => {
    for (const e of seen) {
      const n = place.get(e.target)!;
      const s = shown[n]!;
      if (e.isIntersecting === s.near) continue;
      s.near = e.isIntersecting;
      if (s.near) void draw(n);
      else clear(s);
    }
  }, { root: box, rootMargin: '100% 0px' });
  shown.forEach((s) => watch.observe(s.div));

  /** Sizes every page again, the same spot of the same page staying where it was. */
  const resize = (next: number) => {
    if (Math.abs(next - scale) < 0.0005) return tell();
    const n = current();
    const on = shown[n]!.div;
    const part = (box.scrollTop - on.offsetTop) / (on.offsetHeight || 1);
    const middle = (box.scrollLeft + box.clientWidth / 2) / (box.scrollWidth || 1);
    scale = next;
    shown.forEach(fitSize);
    box.scrollTop = on.offsetTop + part * on.offsetHeight;
    box.scrollLeft = middle * box.scrollWidth - box.clientWidth / 2;
    shown.forEach((s, i) => { if (s.near) void draw(i); });
    tell();
  };

  let frame = 0;
  const onScroll = () => { frame ||= requestAnimationFrame(() => { frame = 0; tell(); }); };
  box.addEventListener('scroll', onScroll, { passive: true });
  // Ctrl and the wheel, which is also a trackpad's pinch; the page around it would zoom otherwise.
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    chosen = zoomWithin(scale * Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) / 100));
    resize(chosen);
  };
  box.addEventListener('wheel', onWheel, { passive: false });
  const selecting = (on: boolean) => box.querySelectorAll('.pdf-text').forEach((t) => t.classList.toggle('selecting', on));
  const onDown = () => selecting(true);
  const onUp = () => selecting(false);
  box.addEventListener('pointerdown', onDown);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  const sized = new ResizeObserver(() => { if (chosen === null && box.clientWidth) resize(fitting()); });
  sized.observe(box);
  tell();

  return {
    pages: count,
    zoom(to) {
      chosen = to === null ? null : zoomWithin(to);
      resize(chosen ?? fitting());
    },
    dispose() {
      over = true;
      watch.disconnect();
      sized.disconnect();
      cancelAnimationFrame(frame);
      box.removeEventListener('scroll', onScroll);
      box.removeEventListener('wheel', onWheel);
      box.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      shown.forEach(clear);
      box.replaceChildren();
      end();
    },
  };
}
