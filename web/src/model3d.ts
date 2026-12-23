// 3D model files on Ledung's page (issue #545; Martin, 2026-12-03, Ledung question #1143: "a — Model files"): which links
// are models, and the route their bytes come from. Kept apart from the viewer (model3dFile.ts, model3dScene.ts), which
// brings three.js and loads only when a model opens.

export const isModel3dPath = (path: string): boolean => /\.(stl|3mf|obj|glb|gltf)$/i.test(path.replace(/[?#].*$/, ''));

export const model3dUrl = (sessionId: string, path: string, folder?: 'session' | 'project'): string =>
  `/api/sessions/${sessionId}/model3d?path=${encodeURIComponent(path)}${folder ? `&in=${folder}` : ''}`;

/**
 * The file a link names. The server decodes a path whole, or takes it as it stands when it doesn't decode
 * ("50% infill/part.gltf"), so it is read the same way here.
 */
export function modelFile(link: string): string {
  const path = link.replace(/[?#].*$/, '');
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** The address path of a file beside the model at `path`, `relative` from its folder, the two encoded together. */
export function besideModel(path: string, relative: string): string {
  const at = modelFile(path);
  return encodeURIComponent(at.slice(0, at.lastIndexOf('/') + 1) + relative);
}

/**
 * A length on a model `longest` long, "3.00 mm" (issue #801): to about a thousandth of that, in the unit the size under
 * the model is in, so a small glTF's metres are millimetres here too.
 */
export function lengthWords(length: number, unit: string | null, longest: number): string {
  const small = unit === 'm' && longest < 1;
  const times = small ? 1000 : 1;
  const digits = Math.min(Math.max(Math.ceil(3 - Math.log10(longest * times || 1)), 0), 12);
  // Rounded first, so nothing reads "-0.00".
  return `${(Number((length * times).toFixed(digits)) || 0).toFixed(digits)}${unit ? ` ${small ? 'mm' : unit}` : ''}`;
}

/** A problem with the sentence the person reads; anything else thrown while a model is read is a damaged file. */
export class ModelProblem extends Error {}
