// 3D model files on Ledung's page (issue #545; Martin, 2026-12-03, Ledung question #1143: "a — Model files"): which links
// are models, and the route their bytes come from. Kept apart from the viewer (model3dFile.ts, model3dScene.ts), which
// brings three.js and loads only when a model opens.

export const isModel3dPath = (path: string): boolean => /\.(stl|3mf|obj|glb|gltf)$/i.test(path.replace(/[?#].*$/, ''));

export const model3dUrl = (sessionId: string, path: string, folder?: 'session' | 'project'): string =>
  `/api/sessions/${sessionId}/model3d?path=${encodeURIComponent(path)}${folder ? `&in=${folder}` : ''}`;

/**
 * The address path of a file beside the model at `path`, `relative` from its folder. The server decodes a path whole, or
 * takes it as it stands when it doesn't decode ("50% infill/part.gltf"), so the folder is read the same way here and the
 * two are encoded together.
 */
export function besideModel(path: string, relative: string): string {
  let at = path.replace(/[?#].*$/, '');
  try {
    at = decodeURIComponent(at);
  } catch {
    // Not encoded; use as is.
  }
  return encodeURIComponent(at.slice(0, at.lastIndexOf('/') + 1) + relative);
}

/** A problem with the sentence the person reads; anything else thrown while a model is read is a damaged file. */
export class ModelProblem extends Error {}
