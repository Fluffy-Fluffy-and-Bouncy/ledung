// 3D model files on Ledung's page (issue #545; Martin, 2026-12-03, Ledung question #1143: "a — Model files"): which links
// are models, and the route their bytes come from. Kept apart from the viewer (model3dFile.ts, model3dScene.ts), which
// brings three.js and loads only when a model opens.

export const isModel3dPath = (path: string): boolean => /\.(stl|3mf|obj|glb|gltf)$/i.test(path.replace(/[?#].*$/, ''));

export const model3dUrl = (sessionId: string, path: string, folder?: 'session' | 'project'): string =>
  `/api/sessions/${sessionId}/model3d?path=${encodeURIComponent(path)}${folder ? `&in=${folder}` : ''}`;

/** A problem with the sentence the person reads; anything else thrown while a model is read is a damaged file. */
export class ModelProblem extends Error {}
