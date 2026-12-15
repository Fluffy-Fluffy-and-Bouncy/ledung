// An audio file from the session's project folder (issue #569; Martin, 2026-12-09 00:36, Ledung question #2208: "a —
// Audio files, Ready"), played by the browser's own player, as videos are (ProjectVideo.tsx): streamed in parts
// (Range), so it starts at once and a seek reads only from there.
import { useState } from 'react';
import { mediaProblem } from './ProjectVideo.tsx';

export const isAudioPath = (path: string): boolean => /\.(wav|mp3|ogg|oga|opus|flac|m4a|aac)$/i.test(path.replace(/[?#].*$/, ''));

export const audioUrl = (sessionId: string, path: string, folder?: 'session' | 'project'): string =>
  `/api/sessions/${sessionId}/audio?path=${encodeURIComponent(path)}${folder ? `&in=${folder}` : ''}`;

/** Said when the server sends the file but the browser can't decode it. */
export const CANT_PLAY_AUDIO = "This browser can't play this audio file. It may use a format the browser doesn't support; MP3, WAV and Ogg play everywhere.";

export function ProjectAudio(props: { sessionId: string; path: string; folder?: 'session' | 'project' }) {
  const [problem, setProblem] = useState<string | null>(null);
  const src = audioUrl(props.sessionId, props.path, props.folder);
  if (problem) return <p className="error">{problem}</p>;
  return (
    <audio
      src={src}
      className="project-audio"
      controls
      preload="metadata"
      aria-label={props.path}
      onError={() => void mediaProblem(src, CANT_PLAY_AUDIO, 'The audio file could not be played.').then(setProblem)}
    />
  );
}
