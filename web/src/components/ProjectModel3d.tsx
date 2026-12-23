// A 3D model file from the session's project folder in the file viewer (issue #545; Martin, 2026-12-03, Ledung question
// #1143: "a — Model files"): STL, 3MF, OBJ, GLB and glTF, with orbit, zoom and pan. three.js comes with it only when a
// model opens.
import { useEffect, useRef, useState } from 'react';
import { besideModel, lengthWords, modelFile, ModelProblem, model3dUrl } from '../model3d.ts';
import type { Axis } from '../model3dCut.ts';
import type { End } from '../model3dPick.ts';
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
  const [facts, setFacts] = useState<{ line: string; notes: string[]; unit: string | null; longest: number; up: 'y' | 'z' } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** What a click on the model does. */
  const [tool, setTool] = useState<'mark' | 'measure' | null>(null);
  /** The measurement's ends (issue #801): none, the first, or both. */
  const [ends, setEnds] = useState<End[]>([]);
  const [cut, setCut] = useState<{ axis: Axis; depth: number; at: number } | null>(null);
  const [marks, setMarks] = useState<Mark[]>([]);
  const lastMark = useRef(0);
  const box = useRef(spots);
  box.current = spots;

  useEffect(() => {
    const stop = new AbortController();
    setFacts(null);
    setProblem(null);
    setMarks([]);
    setEnds([]);
    setCut(null);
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
        setFacts({ line: `${sizeWords(model.size, model.unit)}${model.unit ? '' : ' (the file gives no unit)'} · ${triangles} · grid ${sizeWords([scene.current.grid], model.unit)}`, notes: model.notes, unit: model.unit, longest: Math.max(...model.size), up: model.up });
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

  const on = tool === 'mark' && !!spots && !spots.closed;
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

  const measuring = tool === 'measure' && !!facts;
  useEffect(() => {
    if (!measuring) return;
    const shown = scene.current;
    // A third click starts the next measurement.
    shown?.onEnd((at) => setEnds((had) => (had.length === 1 ? [...had, at] : [at])));
    return () => shown?.onEnd(null);
  }, [measuring]);
  useEffect(() => (ends.length ? scene.current?.measure(ends) : undefined), [ends]);
  const measure = () => {
    setTool(measuring ? null : 'measure');
    // A lone first end is of no use once measuring stops.
    if (measuring) setEnds((had) => (had.length === 2 ? had : []));
  };
  const words = (length: number) => lengthWords(length, facts!.unit, facts!.longest);
  const across = ends.length === 2 ? words(Math.hypot(...ends[0]!.at.map((v, i) => v - ends[1]!.at[i]!))) : null;

  const cutTo = (axis: Axis, depth: number) => setCut({ axis, depth, at: scene.current!.cut(axis, depth) });
  const uncut = () => {
    scene.current?.uncut();
    setCut(null);
  };
  const reset = () => {
    setTool((t) => (t === 'measure' ? null : t));
    setEnds([]);
    uncut();
    scene.current?.reset();
  };

  if (problem) return <p className="error">{problem}</p>;
  return (
    <div className="model3d">
      <div className="model3d-view">
        <div className={`model3d-stage${on || measuring ? ' marking' : ''}`} ref={stage}>{!facts && <p className="muted">Loading the model…</p>}</div>
        {cut && facts && (
          <div className="model3d-cut" role="group" aria-label="Cut">
            {([0, 1, 2] as const).map((axis) => (
              <button key={axis} className={`small${cut.axis === axis ? ' primary' : ''}`} aria-pressed={cut.axis === axis} title={`Cut across the file's ${'xyz'[axis]} axis`} onClick={() => cutTo(axis, cut.depth)}>{'XYZ'[axis]}</button>
            ))}
            <div>
              <input
                type="range" min={0} max={1} step={0.005} value={cut.depth} aria-label="How deep" aria-valuetext={`${'xyz'[cut.axis]} ${words(cut.at)}`}
                onChange={(e) => cutTo(cut.axis, Number(e.target.value))}
              />
              <span>{'xyz'[cut.axis]} {words(cut.at)}</span>
            </div>
          </div>
        )}
        {(marks.length > 0 || measuring || across) && (
          <ul className="model3d-marks" aria-label="Measurement and marked spots">
            {(measuring || across) && (
              <li className="model3d-measured" role="status">
                {across ? <><b>{across}</b>{!facts?.unit && ' (the file gives no unit)'}</> : ends.length ? 'Now the second point' : 'Click two points; near a corner takes the corner'}
                {across && <button className="small" aria-label="Remove the measurement" title="Remove the measurement" onClick={() => setEnds([])}>✕</button>}
              </li>
            )}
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
              className={`small${on ? ' primary' : ''}`} aria-pressed={on} disabled={!facts || !!spots.closed} onClick={() => { setTool(on ? null : 'mark'); setEnds((had) => (had.length === 2 ? had : [])); }}
              title={spots.closed ?? (on ? 'Click the model to mark a spot; press to stop' : 'Then click the model: the position of that spot goes into your message')}
            >Mark a spot</button>
          )}
          <button
            className={`small${measuring ? ' primary' : ''}`} aria-pressed={measuring} disabled={!facts} onClick={measure}
            title={measuring ? 'Click two points on the model; press to stop' : 'Then click two points on the model: the straight distance between them is shown'}
          >Measure</button>
          <button
            className={`small${cut ? ' primary' : ''}`} aria-pressed={!!cut} disabled={!facts} onClick={() => (cut ? uncut() : cutTo(facts!.up === 'z' ? 1 : 2, 0.5))}
            title={cut ? 'Show the whole model again' : 'Cut the model open to look inside; the file stays as it is'}
          >Cut through</button>
          <button className="small" disabled={!facts} onClick={reset}>Reset view</button>
        </div>
      </div>
    </div>
  );
}
