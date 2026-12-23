// Where a loaded 3D model stands in the viewer, and which point of it is under the cursor (issues #800 and #801), in the file's
// own axes and unit. In the page's lazy 3D part; apart from the drawing, so it is tested without a graphics card.
import { Box3, Group, Matrix3, Matrix4, Mesh, Raycaster, Vector2, Vector3, type Camera, type InstancedMesh, type Intersection, type Object3D, type Plane } from 'three';
import { eachTriangle, insideSolid } from './model3dCut.ts';
import type { LoadedModel } from './model3dFile.ts';
import type { Spot } from './spots.ts';

export interface PlacedModel {
  /** For the scene: the model turned and set down on the grid. */
  root: Group;
  /** The model inside it, whose coordinates are the file's own. */
  own: Group;
  up: 'y' | 'z';
  /** Its size in the scene, whose up is Y. */
  size: Vector3;
  /** Its bounds on the file's own axes. */
  low: number[];
  high: number[];
}

/** Turns the model so its own up is up, then sets it down on the grid, its middle over the grid's. */
export function placeModel(model: Pick<LoadedModel, 'object' | 'up'>): PlacedModel {
  const own = new Group().add(model.object);
  if (model.up === 'z') own.rotation.x = -Math.PI / 2;
  const root = new Group().add(own);
  root.updateMatrixWorld(true);
  const box = new Box3().setFromObject(root, true);
  const middle = box.getCenter(new Vector3());
  root.position.set(-middle.x, -box.min.y, -middle.z);
  root.updateMatrixWorld(true);
  const size = box.getSize(new Vector3());
  const bounds = new Box3().setFromPoints([-1, 1].map((k) => own.worldToLocal(new Vector3((k * size.x) / 2, k < 0 ? 0 : size.y, (k * size.z) / 2))));
  return { root, own, up: model.up, size, low: bounds.min.toArray(), high: bounds.max.toArray() };
}

/** A point on the model's surface: where it is in the scene, the way the surface faces there, and the same in the file's terms. */
export interface Picked extends Spot {
  point: Vector3;
  normal: Vector3;
}

/** The name the file gives the part that was hit, or the nearest group it is in; null when it gives none. */
function partOf(hit: Intersection, own: Object3D): string | null {
  // An ASCII STL's solids are one mesh here; the name of a file's only solid is the program's, not a part's.
  const { groups, userData } = (hit.object as Mesh).geometry;
  const solids = userData.groupNames as string[] | undefined;
  if (solids && solids.length > 1) {
    const corner = (hit.faceIndex ?? 0) * 3;
    return solids[groups.findIndex((g) => corner >= g.start && corner < g.start + g.count)] || null;
  }
  for (let o: Object3D | null = hit.object; o && o !== own; o = o.parent) if (o.name) return o.name;
  return null;
}

/**
 * The first thing a line from the camera meets: the model's surface, or the filled face of a cut (`hit` null). What the
 * cut took away is not met.
 */
function firstMet(model: PlacedModel, ray: Raycaster, cut: Plane | null): { point: Vector3; distance: number; hit: Intersection | null } | null {
  const slack = model.size.length() * 1e-6;
  // Loose lines and points are left out: they have no surface, and count as hit from a whole unit away.
  const hit = ray.intersectObject(model.root, true).find((h) => h.face && h.object instanceof Mesh && (!cut || cut.distanceToPoint(h.point) > -slack));
  const across = cut && ray.ray.intersectPlane(cut, new Vector3());
  if (across) {
    const distance = across.distanceTo(ray.ray.origin);
    if ((!hit || distance < hit.distance) && insideSolid(model.root, across)) return { point: across, distance, hit: null };
  }
  return hit ? { point: hit.point.clone(), distance: hit.distance, hit } : null;
}

function rayAt(camera: Camera, x: number, y: number): Raycaster {
  camera.updateMatrixWorld();
  const ray = new Raycaster();
  ray.setFromCamera(new Vector2(x, y), camera);
  return ray;
}

/** The point of the model under `x`, `y` (each -1 to 1 across the picture, up positive), cut open at `cut`; null beside the model. */
export function pickPoint(model: PlacedModel, camera: Camera, x: number, y: number, cut: Plane | null = null): Picked | null {
  const ray = rayAt(camera, x, y);
  const met = firstMet(model, ray, cut);
  if (!met) return null;
  const { point, hit } = met;
  const at = model.own.worldToLocal(point.clone()).toArray();
  if (!hit) {
    // No face of the part is here: only the view is cut.
    const normal = cut!.normal.clone();
    if (normal.dot(ray.ray.direction) > 0) normal.negate();
    return { point, normal, at, facing: null, part: null, inside: true };
  }
  const to = hit.object.matrixWorld.clone();
  if (hit.instanceId !== undefined) {
    const copy = new Matrix4();
    (hit.object as InstancedMesh).getMatrixAt(hit.instanceId, copy);
    to.multiply(copy);
  }
  const normal = hit.face!.normal.clone().applyMatrix3(new Matrix3().getNormalMatrix(to)).normalize();
  // The side looked at, however the file wound the face.
  if (normal.dot(ray.ray.direction) > 0) normal.negate();
  const facing = normal.clone().transformDirection(model.own.matrixWorld.clone().invert()).toArray();
  const axis = facing.findIndex((v) => Math.abs(v) > 0.999);
  const signed = axis < 0 ? null : `${facing[axis]! > 0 ? '+' : '-'}${'xyz'[axis]}`;
  return {
    point, normal, at,
    facing: signed && 'xyz'[axis] === model.up ? `${signed[0] === '+' ? 'up' : 'down'}, ${signed}` : signed,
    part: partOf(hit, model.own),
  };
}

/** An end of a measurement: where it is in the scene and in the file. */
export type End = Pick<Picked, 'point' | 'at'>;

/** Faces that meet at less than about 17 degrees are one round surface, not an edge. */
const SHARP = 0.3;
/** How many corners near the click are looked at for being in sight; each look goes through the whole model. */
const LOOKS = 12;

/**
 * As pickPoint, but a sharp corner in sight within `reach` of the click (in the units of `x` and `y`) is taken instead, exactly,
 * also when the click fell just beside the model; a corner of the cut face too. With no corner near, a corner point of
 * an edge, such as a hole's rim.
 */
export function pickCorner(model: PlacedModel, camera: Camera, x: number, y: number, reach: { x: number; y: number }, cut: Plane | null = null): End | null {
  camera.updateMatrixWorld();
  const toPicture = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const slack = model.size.length() * 1e-6;
  const found = new Map<string, { point: Vector3; off: number; faces: Vector3[] }>();
  const seen = new Vector3();
  const normal = new Vector3();
  const turn = new Vector3();
  const consider = (p: Vector3, faces: () => Vector3[]) => {
    seen.copy(p).applyMatrix4(toPicture);
    const off = Math.hypot((seen.x - x) / reach.x, (seen.y - y) / reach.y);
    if (!(off <= 1) || Math.abs(seen.z) > 1) return;
    const key = p.toArray().map((v) => Math.round(v / slack)).join();
    const corner = found.get(key) ?? { point: p.clone(), off, faces: [] };
    found.set(key, corner);
    // Each way its faces look, once.
    // A triangle with no area, which exported files do hold, looks no way at all.
    for (const f of faces()) if (f.lengthSq() && corner.faces.every((g) => turn.crossVectors(f, g).length() > SHARP)) corner.faces.push(f.clone());
  };
  eachTriangle(model.root, (t) => {
    const facing = () => t.getNormal(normal);
    const corners = [t.a, t.b, t.c];
    const kept = corners.map((p) => (cut ? cut.distanceToPoint(p) : 1));
    corners.forEach((p, i) => {
      if (kept[i]! > -slack) consider(p, () => [facing()]);
      const j = (i + 1) % 3;
      if (!cut || kept[i]! > 0 === kept[j]! > 0) return;
      // From its kept end, so the triangle on the edge's other side gives the very same point.
      const [from, to] = kept[i]! > 0 ? [i, j] : [j, i];
      consider(corners[from]!.clone().lerp(corners[to]!, kept[from]! / (kept[from]! - kept[to]!)), () => [facing(), cut.normal]);
    });
  });
  const corner = (f: Vector3[]) => f.some((a, i) => f.some((b, j) => j > i && f.some((c, k) => k > j && Math.abs(turn.crossVectors(a, b).dot(c)) > SHARP)));
  const eye = new Vector3().setFromMatrixPosition(camera.matrixWorld);
  const near = [...found.values()].filter((c) => c.faces.length > 1)
    .map((c) => ({ ...c, rank: corner(c.faces) ? 0 : 1, distance: c.point.distanceTo(eye) }))
    .sort((a, b) => a.rank - b.rank || a.off - b.off || a.distance - b.distance);
  for (const c of near.slice(0, LOOKS)) {
    const met = firstMet(model, new Raycaster(eye, c.point.clone().sub(eye).normalize()), cut);
    if (!met || met.distance > c.distance - model.size.length() * 1e-3) return { point: c.point, at: model.own.worldToLocal(c.point.clone()).toArray() };
  }
  return pickPoint(model, camera, x, y, cut);
}
