// Where a loaded 3D model stands in the viewer, and which point of it is under the cursor (issue #800), in the file's own
// axes and unit. In the page's lazy 3D part; apart from the drawing, so it is tested without a graphics card.
import { Box3, Group, Matrix3, Matrix4, Mesh, Raycaster, Vector2, Vector3, type Camera, type InstancedMesh, type Intersection, type Object3D } from 'three';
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
  return { root, own, up: model.up, size: box.getSize(new Vector3()) };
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

/** The point of the model under `x`, `y` (each -1 to 1 across the picture, up positive); null beside the model. */
export function pickPoint(model: PlacedModel, camera: Camera, x: number, y: number): Picked | null {
  camera.updateMatrixWorld();
  const ray = new Raycaster();
  ray.setFromCamera(new Vector2(x, y), camera);
  // Loose lines and points are left out: they have no surface, and count as hit from a whole unit away.
  const hit = ray.intersectObject(model.root, true).find((h) => h.face && h.object instanceof Mesh);
  if (!hit) return null;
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
    point: hit.point.clone(), normal,
    at: model.own.worldToLocal(hit.point.clone()).toArray(),
    facing: signed && 'xyz'[axis] === model.up ? `${signed[0] === '+' ? 'up' : 'down'}, ${signed}` : signed,
    part: partOf(hit, model.own),
  };
}
