// A video from the session's project folder (issue #520), played by the browser's own player: no add-on, no codec of
// Ledung's. The server streams it in parts (Range), so it starts at once and a seek reads only from there. The kinds
// Chromium plays (Martin, question #1192); a .mov in a codec it can't decode gets the sentence below.
import { useState } from 'react';

export const isVideoPath = (path: string): boolean => /\.(mp4|m4v|mov|webm|ogv)$/i.test(path.replace(/[?#].*$/, ''));

export const videoUrl = (sessionId: string, path: string, folder?: 'session' | 'project'): string =>
  `/api/sessions/${sessionId}/video?path=${encodeURIComponent(path)}${folder ? `&in=${folder}` : ''}`;

/** Said when the server sends the file but the browser can't decode it (HEVC on many Windows computers, say). */
export const CANT_PLAY = "This browser can't play this video. It may use a format the browser doesn't support, such as HEVC (H.265) or ProRes; H.264 in an MP4 plays everywhere.";
/** Said when the sound plays but there is no picture the browser can show. */
export const NO_PICTURE = "Only the sound can be played: this browser can't show the video's picture. It may use a format such as HEVC (H.265) or ProRes.";

/**
 * Why a <video> that failed failed: the server's own sentence when it refused the file (outside the folder, not an
 * MP4), otherwise the browser's decoding is the cause. The browser itself says nothing about which.
 */
export const videoProblem = (src: string): Promise<string> => mediaProblem(src, CANT_PLAY, 'The video could not be played.');

/** videoProblem for any player (an <audio> too, issue #569): `cantPlay` when the file came, `failed` when nothing did. */
export async function mediaProblem(src: string, cantPlay: string, failed: string): Promise<string> {
  try {
    const r = await fetch(src, { credentials: 'same-origin', headers: { Range: 'bytes=0-0' } });
    if (r.ok) return cantPlay;
    const d = (await r.json()) as { error?: string };
    return d.error ?? failed;
  } catch {
    return failed;
  }
}

export function ProjectVideo(props: { sessionId: string; path: string; folder?: 'session' | 'project' }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [noPicture, setNoPicture] = useState(false);
  const src = videoUrl(props.sessionId, props.path, props.folder);
  if (problem) return <p className="error">{problem}</p>;
  return (
    <>
      {noPicture && <p className="error">{NO_PICTURE}</p>}
      <video
        src={src}
        className="project-video"
        controls
        preload="metadata"
        playsInline
        aria-label={props.path}
        onError={() => void videoProblem(src).then(setProblem)}
        // A picture the browser can't decode often still loads, with the sound and no size; say so rather than show black.
        onLoadedMetadata={(e) => setNoPicture(e.currentTarget.videoWidth === 0)}
      />
    </>
  );
}
