// One video loaded at a time on the page (issue #744; Martin, 2026-12-18 14:30, Ledung question #2798: "a — File it
// and make it Ready now"). Every <video> used to read its file's head as soon as the page showed it, so each held a
// decoder of its own. With several on one question, the browser gave some of them the computer's hardware decoder,
// which fails on a full-range VP9 WebM (issue #742's repro), and they broke before anything was played (issue #744's
// repro: 5 of 12 page loads lost a video so). Now a video loads nothing until it is played, and playing one stops and
// empties every other, the side panel's and a question's alike, so only one decoder is ever held.
import { useCallback, useEffect, useRef, useState } from 'react';

type Player = { release: () => void };

/**
 * Lets go of a video's file and decoder at once: without its source and loaded again (HTML's own way to release a
 * media element). An element only taken off the page would keep them until the browser collects it.
 */
function empty(v: HTMLVideoElement) {
  // A player that failed has already stopped: nothing to let go of, and its source stays as it failed (Retry's check).
  if (!v.hasAttribute('src') || v.error) return;
  v.pause();
  v.removeAttribute('src');
  v.load();
}

/** The video that last started playing, whose file stays loaded until another one plays. */
let holder: Player | null = null;

/**
 * For one `<video preload="none">`: `onPlay` makes it the page's one loaded video and releases the one before it;
 * `generation`, part of the element's key, gives a released player a fresh element that loads nothing; `ref` puts that
 * element back where the released one stopped, which loads nothing either until it is played.
 */
export function useOneVideo() {
  const [generation, setGeneration] = useState(0);
  const element = useRef<HTMLVideoElement | null>(null);
  const stoppedAt = useRef(0);
  const me = useRef<Player>({
    release: () => {
      const v = element.current;
      if (v) {
        // One played to its end starts again from the start, as the browser's own player does when ended.
        stoppedAt.current = v.ended ? 0 : v.currentTime;
        // The new element below takes its place.
        empty(v);
      }
      setGeneration((n) => n + 1);
    },
  });
  useEffect(() => () => {
    if (holder === me.current) holder = null;
  }, []);
  // Stable, so React calls it once per element, not on every draw (a seek mid-play otherwise).
  const ref = useCallback((v: HTMLVideoElement | null) => {
    // An element leaving the page (the question or the side panel closed mid-play, a Retry) is emptied too, so the
    // next video never starts while this one still holds a decoder (code review of PR #745).
    if (!v && element.current) empty(element.current);
    element.current = v;
    // Before anything is loaded, the time is only where playing will start: it loads nothing.
    if (v && stoppedAt.current) {
      v.currentTime = stoppedAt.current;
      stoppedAt.current = 0;
    }
  }, []);
  const onPlay = useCallback(() => {
    if (holder === me.current) return;
    const before = holder;
    holder = me.current;
    before?.release();
  }, []);
  return { generation, ref, onPlay };
}
