// A 3D model file from the session's project folder in the file viewer (issue #545; Martin, 2026-12-03, Ledung question
// #1143: "a — Model files"): STL, 3MF, OBJ, GLB and glTF, with orbit, zoom and pan. three.js comes with it only when a
// model opens.
import { useEffect, useRef, useState } from 'react';
import { besideModel, modelFile, ModelProblem, model3dUrl } from '../model3d.ts';
import type { ModelScene } from '../model3dScene.ts';
import { spotLine, spotWords, type SpotBox } from '../spots.ts';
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

/** A marked spot (issue #800): its number on the model, its words here and its line in the message. */
interface Mark { n: number; words: string; line: string; unmark: () => void }

export function ProjectModel3d(props: {
  sessionId: string; path: string; folder?: 'session' | 'project';
  /** The message box beside it, which a marked spot's line goes into; without one there is no marking. */
  spots?: SpotBox;
}) {
  const { sessionId, path, folder, spots } = props;
  const stage = useRef<HTMLDivElement>(null);
  const scene = useRef<ModelScene | null>(null);
  const [facts, setFacts] = useState<{ line: string; notes: string[]; unit: string | null; longest: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [marking, setMarking] = useState(false);
  const [marks, setMarks] = useState<Mark[]>([]);
  const lastMark = useRef(0);
  const box = useRef(spots);
  box.current = spots;

  useEffect(() => {
    const stop = new AbortController();
    setFacts(null);
    setProblem(null);
    setMarks([]);
    void (async () => {
      try {
        // The model first: a refused one needs no viewer.
        const bytes = await bytesOf(model3dUrl(sessionId, path, folder), stop.signal);
        const [{ loadModel, sizeWords }, { showModel }] = await Promise.all([import('../model3dFile.ts'), import('../model3dScene.ts')])
          .catch(() => { throw new ModelProblem("The 3D viewer could not be loaded. Reload the page and open the model again."); });
        const model = await loadModel(path, bytes, (relative, kind) => {
          const beside = besideModel(path, relative);
          return bytesOf(kind === 'image' ? imageUrl(sessionId, beside, folder) : model3dUrl(sessionId, beside, folder), stop.signal);
        });
        if (stop.signal.aborted || !stage.current) return;
        scene.current = showModel(stage.current, `3D model ${path}`, model);
        const triangles = `${model.triangles.toLocaleString('en-US')} triangle${model.triangles === 1 ? '' : 's'}`;
        setFacts({ line: `${sizeWords(model.size, model.unit)}${model.unit ? '' : ' (the file gives no unit)'} · ${triangles} · grid ${sizeWords([scene.current.grid], model.unit)}`, notes: model.notes, unit: model.unit, longest: Math.max(...model.size) });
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

  const on = marking && !!spots && !spots.closed;
  useEffect(() => {
    if (!on || !facts) return;
    const shown = scene.current;
    shown?.onPick((at) => {
      const line = spotLine(modelFile(path), folder, at, facts.unit, facts.longest);
      const n = ++lastMark.current;
      const unmark = shown.mark(at, n);
      setMarks((list) => [...list, { n, line, words: spotWords(at.at, facts.longest), unmark }]);
      box.current?.put(line);
    });
    return () => shown?.onPick(null);
  }, [on, facts, path, folder]);
  const remove = (m: Mark) => {
    m.unmark();
    setMarks((list) => list.filter((x) => x !== m));
    if (!spots?.closed) spots?.take(m.line);
  };

  if (problem) return <p className="error">{problem}</p>;
  return (
    <div className="model3d">
      <div className="model3d-view">
        <div className={`model3d-stage${on ? ' marking' : ''}`} ref={stage}>{!facts && <p className="muted">Loading the model…</p>}</div>
        {marks.length > 0 && (
          <ul className="model3d-marks" aria-label="Marked spots">
            {marks.map((m) => (
              <li key={m.n} title={m.line}>
                <b>{m.n}</b> {m.words}
                <button className="small" aria-label={`Remove spot ${m.n}`} title="Remove this spot, and its line in the message box" onClick={() => remove(m)}>✕</button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {spots?.closed && <p className="muted model3d-off">{spots.closed}</p>}
      <div className="model3d-bar">
        <span className="muted">{facts && [facts.line, ...facts.notes].join(' · ')}</span>
        <div>
          {spots && (
            <button
              className={`small${on ? ' primary' : ''}`} aria-pressed={on} disabled={!facts || !!spots.closed} onClick={() => setMarking(!on)}
              title={spots.closed ?? (on ? 'Click the model to mark a spot; press to stop' : 'Then click the model: the position of that spot goes into your message')}
            >Mark a spot</button>
          )}
          <button className="small" disabled={!facts} onClick={() => scene.current?.reset()}>Reset view</button>
        </div>
      </div>
    </div>
  );
}
