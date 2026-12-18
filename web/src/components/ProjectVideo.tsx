// A video from the session's project folder (issue #520), played by the browser's own player: no add-on, no codec of
// Ledung's. The server streams it in parts (Range), so it starts at once and a seek reads only from there. The kinds
// Chromium plays (Martin, question #1192); a .mov in a codec it can't decode gets the sentence below.
import { useState } from 'react';
import { MediaFaultView, useMediaFault, type MediaWords } from './MediaFault.tsx';
import { useOneVideo } from './oneVideo.ts';

export const isVideoPath = (path: string): boolean => /\.(mp4|m4v|mov|webm|ogv)$/i.test(path.replace(/[?#].*$/, ''));

export const videoUrl = (sessionId: string, path: string, folder?: 'session' | 'project'): string =>
  `/api/sessions/${sessionId}/video?path=${encodeURIComponent(path)}${folder ? `&in=${folder}` : ''}`;

/** Said when the server sends the file but the browser can't decode it (HEVC on many Windows computers, say). */
export const CANT_PLAY = "This browser can't play this video. It may use a format the browser doesn't support, such as HEVC (H.265) or ProRes; H.264 in an MP4 plays everywhere.";
/**
 * Said on a decode error (code 3): the browser knows the format, its decoder failed on how the file is encoded. Issue
 * #742's repro: a full-range VP9 WebM fails so on the Mac's hardware decoder, in Chrome and the app, opened from disk
 * too, while the browser's software decoder and a limited-range copy play.
 */
export const CANT_DECODE = "This browser can't play this video. The computer's video decoder failed on how it is encoded, though other players may read it. A VP9 WebM in full colour range does this; as H.264 in an MP4, or in limited (TV) colour range, it plays.";
/** Said when the sound plays but there is no picture the browser can show. */
export const NO_PICTURE = "Only the sound can be played: this browser can't show the video's picture. It may use a format such as HEVC (H.265) or ProRes.";

/** Said when the load broke off (issue #734): Chrome reports that with the same code as an unsupported format. */
export const STOPPED_VIDEO = 'The video stopped loading; the connection to it may have dropped.';

export const VIDEO_WORDS: MediaWords = { cantPlay: CANT_PLAY, stopped: STOPPED_VIDEO, failed: 'The video could not be played.', decode: CANT_DECODE };

export function ProjectVideo(props: { sessionId: string; path: string; folder?: 'session' | 'project' }) {
  const [noPicture, setNoPicture] = useState(false);
  const src = videoUrl(props.sessionId, props.path, props.folder);
  const { fault, round, onError, retry } = useMediaFault(src, VIDEO_WORDS);
  // Loaded only when played, one video at a time on the page, a question's too (issue #744, oneVideo.ts).
  const one = useOneVideo();
  if (fault) return <MediaFaultView fault={fault} download={`${src}&download=1`} onRetry={retry} />;
  return (
    <>
      {noPicture && <p className="error">{NO_PICTURE}</p>}
      <video
        key={`${round}.${one.generation}`}
        ref={one.ref}
        src={src}
        className="project-video"
        controls
        preload="none"
        playsInline
        onPlay={one.onPlay}
        aria-label={props.path}
        onError={onError}
        // A picture the browser can't decode often still loads, with the sound and no size; say so rather than show black.
        onLoadedMetadata={(e) => setNoPicture(e.currentTarget.videoWidth === 0)}
      />
    </>
  );
}
