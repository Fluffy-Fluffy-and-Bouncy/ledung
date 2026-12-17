// An audio file from the session's project folder (issue #569; Martin, 2026-12-09 00:36, Ledung question #2208: "a —
// Audio files, Ready"), played by the browser's own player, as videos are (ProjectVideo.tsx): streamed in parts
// (Range), so it starts at once and a seek reads only from there.
import { MediaFaultView, useMediaFault, type MediaWords } from './MediaFault.tsx';

export const isAudioPath = (path: string): boolean => /\.(wav|mp3|ogg|oga|opus|flac|m4a|aac)$/i.test(path.replace(/[?#].*$/, ''));

export const audioUrl = (sessionId: string, path: string, folder?: 'session' | 'project'): string =>
  `/api/sessions/${sessionId}/audio?path=${encodeURIComponent(path)}${folder ? `&in=${folder}` : ''}`;

/** Said when the server sends the file but the browser can't decode it. */
export const CANT_PLAY_AUDIO = "This browser can't play this audio file. It may use a format the browser doesn't support; MP3, WAV and Ogg play everywhere.";

export const AUDIO_WORDS: MediaWords = {
  cantPlay: CANT_PLAY_AUDIO,
  stopped: 'The audio file stopped loading; the connection to it may have dropped.',
  failed: 'The audio file could not be played.',
};

export function ProjectAudio(props: { sessionId: string; path: string; folder?: 'session' | 'project' }) {
  const src = audioUrl(props.sessionId, props.path, props.folder);
  const { fault, round, onError, retry } = useMediaFault(src, AUDIO_WORDS);
  if (fault) return <MediaFaultView fault={fault} download={`${src}&download=1`} onRetry={retry} />;
  return (
    <audio
      key={round}
      src={src}
      className="project-audio"
      controls
      preload="metadata"
      aria-label={props.path}
      onError={onError}
    />
  );
}
