// Why a video or audio player failed, said truthfully (issue #734; Martin, 2026-12-17 22:23, Ledung question #2743: "a —
// Ready, build it"). All four players use it: the side panel's video and audio and a question's video and audio
// evidence. When a load drops before the player has the file's head, Chrome reports MediaError code 4 with the message
// "MEDIA_ELEMENT_ERROR: Format error", the very code an unsupported format gets, and a one-byte probe still comes back
// fine; the page used to blame the format for both (the investigation on issue #734). So the probe now reads the way
// the player does, and the format is blamed only when the browser says so.
import { useState, type SyntheticEvent } from 'react';

/**
 * The sentences one kind of player uses: the format is the cause, the load stopped, or something else failed; `decode`,
 * when given, for a decode error (code 3), where the browser read the format but its decoder failed on the encoding.
 */
export type MediaWords = { cantPlay: string; stopped: string; failed: string; decode?: string };

/**
 * What went wrong: `refused` the server's own sentence (outside the folder, gone, not a media file), `stopped` the load
 * broke off, `format` the browser can't decode it, `other` the browser failed for a reason it didn't name as either.
 */
export type MediaFault = { kind: 'refused' | 'stopped' | 'format' | 'other'; text: string; detail: string | null };

/** What the player said when it failed, read at once: the element is gone by the time the probe answers. */
export type PlayerSaid = { code: number; message: string; canPlay: (type: string) => string };

export const playerSaid = (el: HTMLMediaElement): PlayerSaid => ({
  code: el.error?.code ?? 0,
  message: el.error?.message ?? '',
  canPlay: (type) => el.canPlayType(type),
});

/** How much of the file's start the probe reads: enough to need a working stream, as the player's first read does. */
export const PROBE_BYTES = 256 * 1024;
/** A probe still reading after this has stalled. */
export const PROBE_MS = 15_000;

/** Chrome's message for a load that failed before the file's head came, which shares code 4 with a real format problem. */
const LOAD_FAILED_MESSAGE = 'MEDIA_ELEMENT_ERROR: Format error';

/**
 * Whether the browser said the format is the cause (issue #734, "Done looks like"): a decode error (code 3), a code 4
 * whose message is not Chrome's generic one for a failed load, or a type the browser says outright it can't play.
 */
export function formatIsTheCause(said: PlayerSaid, type: string | null): boolean {
  if (said.code === 3) return true;
  if (said.code === 4 && said.message.trim() !== LOAD_FAILED_MESSAGE) return true;
  return !!type && said.canPlay(type) === '';
}

type Probe = { ok: true; type: string | null } | { ok: false; refused: string | null };

/**
 * Reads the file's first PROBE_BYTES as the player would: a refusal with the server's sentence, or a load that broke
 * off, came short or stalled (no sentence), or a stream that works with the type the server sent.
 */
async function probe(src: string, ms: number): Promise<Probe> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  try {
    const r = await fetch(src, { credentials: 'same-origin', headers: { Range: `bytes=0-${PROBE_BYTES - 1}` }, signal: stop.signal });
    if (!r.ok) {
      // Only Ledung's own refusal is JSON with a sentence; a relay's or a proxy's error page is the connection's.
      const said = await r.json().then((d: { error?: unknown }) => (typeof d.error === 'string' ? d.error : null), () => null);
      return { ok: false, refused: said };
    }
    const length = Number(r.headers.get('Content-Length'));
    const want = Number.isFinite(length) && length > 0 ? Math.min(length, PROBE_BYTES) : 0;
    let got = 0;
    const reader = r.body?.getReader();
    if (!reader) got = (await r.arrayBuffer()).byteLength;
    else {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.byteLength;
        if (got >= PROBE_BYTES) {
          await reader.cancel().catch(() => {});
          break;
        }
      }
    }
    if (got < want) return { ok: false, refused: null };
    return { ok: true, type: r.headers.get('Content-Type') };
  } catch {
    return { ok: false, refused: null };
  } finally {
    clearTimeout(timer);
  }
}

/** Why the player on `src` failed, from what it said and a probe of the file; `ms` is how long the probe may take. */
export async function mediaProblem(src: string, said: PlayerSaid, words: MediaWords, ms = PROBE_MS): Promise<MediaFault> {
  const detail = said.message.trim() || null;
  const p = await probe(src, ms);
  if (!p.ok) return p.refused ? { kind: 'refused', text: p.refused, detail: null } : { kind: 'stopped', text: words.stopped, detail };
  // Code 2 is the browser's own word for a network error: the probe got through, the player's read did not.
  if (said.code === 2) return { kind: 'stopped', text: words.stopped, detail };
  // A decode error is the encoding meeting this computer's decoder, not a format the browser lacks (issue #742's repro:
  // a full-range VP9 WebM fails this way on the hardware decoder, opened straight from disk too).
  if (formatIsTheCause(said, p.type)) return { kind: 'format', text: said.code === 3 && words.decode ? words.decode : words.cantPlay, detail };
  return { kind: 'other', text: words.failed, detail };
}

/**
 * A player's failure state: `onError` for its element, the fault once the probe has answered, and `retry`, which
 * clears it and bumps `round`, the player's key, so a fresh element loads the file again.
 */
export function useMediaFault(src: string, words: MediaWords) {
  const [fault, setFault] = useState<MediaFault | null>(null);
  const [round, setRound] = useState(0);
  return {
    fault,
    round,
    onError: (e: SyntheticEvent<HTMLMediaElement>) => void mediaProblem(src, playerSaid(e.currentTarget), words).then(setFault),
    retry: () => {
      setFault(null);
      setRound((n) => n + 1);
    },
  };
}

/** The fault in words: Retry when another try can help, Download when the file is there, the browser's own words small. */
export function MediaFaultView({ fault, download, onRetry }: { fault: MediaFault; download: string; onRetry: () => void }) {
  return (
    <div className="media-fault">
      <p className="error">
        {fault.text}
        {(fault.kind === 'stopped' || fault.kind === 'other') && <> <button className="small" onClick={onRetry}>Retry</button></>}
        {fault.kind !== 'refused' && <> <a href={download}>Download</a></>}
      </p>
      {fault.detail && <p className="muted media-fault-detail">The browser said: {fault.detail}</p>}
    </div>
  );
}
