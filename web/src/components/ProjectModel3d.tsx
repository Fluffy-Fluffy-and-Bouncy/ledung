// A 3D model file from the session's project folder in the file viewer (issue #545; Martin, 2026-12-03, Ledung question
// #1143: "a — Model files"): STL, 3MF, OBJ, GLB and glTF, with orbit, zoom and pan. three.js comes with it only when a
// model opens.
import { useEffect, useRef, useState } from 'react';
import { ModelProblem, model3dUrl } from '../model3d.ts';
import type { ModelScene } from '../model3dScene.ts';
import { dirOf } from './FileViewer.tsx';
import { imageUrl } from './ProjectImage.tsx';

/** The bytes at `url`, or a ModelProblem with the server's own sentence. */
async function bytesOf(url: string, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const r = await fetch(url, { credentials: 'same-origin', signal });
  if (!r.ok) {
    // Only Ledung's own refusal is JSON with a sentence; a relay's or a proxy's error page is the connection's.
    const said = await r.json().then((d: { error?: unknown }) => (typeof d.error === 'string' ? d.error : null), () => null);
    throw new ModelProblem(said ?? 'The model could not be loaded.');
  }
  return new Uint8Array(await r.arrayBuffer());
}

export function ProjectModel3d(props: { sessionId: string; path: string; folder?: 'session' | 'project' }) {
  const { sessionId, path, folder } = props;
  const stage = useRef<HTMLDivElement>(null);
  const scene = useRef<ModelScene | null>(null);
  const [facts, setFacts] = useState<{ line: string; notes: string[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const stop = new AbortController();
    setFacts(null);
    setProblem(null);
    void (async () => {
      try {
        // The model first: a refused one needs no viewer.
        const bytes = await bytesOf(model3dUrl(sessionId, path, folder), stop.signal);
        const [{ loadModel, sizeWords }, { showModel }] = await Promise.all([import('../model3dFile.ts'), import('../model3dScene.ts')])
          .catch(() => { throw new ModelProblem("The 3D viewer could not be loaded. Reload the page and open the model again."); });
        const dir = dirOf(path.replace(/[?#].*$/, ''));
        const model = await loadModel(path, bytes, (relative, kind) => {
          const beside = `${dir ? `${dir}/` : path.startsWith('/') ? '/' : ''}${encodeURIComponent(relative)}`;
          return bytesOf(kind === 'image' ? imageUrl(sessionId, beside, folder) : model3dUrl(sessionId, beside, folder), stop.signal);
        });
        if (stop.signal.aborted || !stage.current) return;
        scene.current = showModel(stage.current, `3D model ${path}`, model);
        const triangles = `${model.triangles.toLocaleString('en-US')} triangle${model.triangles === 1 ? '' : 's'}`;
        setFacts({ line: `${sizeWords(model.size, model.unit)}${model.unit ? '' : ' (the file gives no unit)'} · ${triangles} · grid ${sizeWords([scene.current.grid], model.unit)}`, notes: model.notes });
      } catch (e) {
        if (stop.signal.aborted) return;
        setProblem(e instanceof ModelProblem ? e.message : 'The model could not be loaded; the connection may have dropped. Close it and open it again.');
      }
    })();
    return () => {
      stop.abort();
      scene.current?.dispose();
      scene.current = null;
    };
  }, [sessionId, path, folder]);

  if (problem) return <p className="error">{problem}</p>;
  return (
    <div className="model3d">
      <div className="model3d-stage" ref={stage}>{!facts && <p className="muted">Loading the model…</p>}</div>
      <div className="model3d-bar">
        <span className="muted">{facts && [facts.line, ...facts.notes].join(' · ')}</span>
        <button className="small" disabled={!facts} onClick={() => scene.current?.reset()}>Reset view</button>
      </div>
    </div>
  );
}
