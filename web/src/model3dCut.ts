// Cutting a 3D model open with a flat plane (issue #801; Martin, 2026-12-23): where the plane stands, and what of the model
// is solid there. Only the view is cut, never the file. In the page's lazy 3D part; apart from the drawing, so it is
// tested without a graphics card.
import { Matrix4, Mesh, Plane, Triangle, Vector3, type InstancedMesh, type Object3D } from 'three';
import type { PlacedModel } from './model3dPick.ts';

/** Where the camera looks from at first: in front, to the right and a little above, as CAD programs open a part. */
export const FROM = new Vector3(0.75, 0.6, 1).normalize();

/** One of the file's own axes: x, y, z. */
export type Axis = 0 | 1 | 2;

export interface Cut {
  /** In the scene; what is kept is on its positive side. */
  plane: Plane;
  /** Where it stands on the file's axis, in the file's unit. */
  at: number;
}

/** The cut across `axis`, `depth` (0 to 1) of the way in from the side the camera first looks from. */
export function cutAt(model: PlacedModel, axis: Axis, depth: number): Cut {
  const out = new Vector3().setComponent(axis, 1).transformDirection(model.own.matrixWorld);
  const fromHigh = out.dot(FROM) > 0;
  if (!fromHigh) out.negate();
  const [low, high] = [model.low[axis]!, model.high[axis]!];
  const at = fromHigh ? high - (high - low) * depth : low + (high - low) * depth;
  // A hair off, so a face that lies exactly there is kept whole rather than half drawn.
  const on = model.own.localToWorld(new Vector3().setComponent(axis, at)).addScaledVector(out, model.size.length() * 1e-5);
  return { plane: new Plane().setFromNormalAndCoplanarPoint(out.clone().negate(), on), at };
}

/** Calls `each` with every triangle's corners in the scene, wound as the file has them; the triangle is reused. */
export function eachTriangle(root: Object3D, each: (t: Triangle) => void): void {
  const t = new Triangle();
  const corners = [t.a, t.b, t.c];
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const { index, attributes } = o.geometry;
    const count = index ? index.count : attributes.position?.count ?? 0;
    const copies = (o as InstancedMesh).isInstancedMesh ? (o as InstancedMesh).count : 1;
    const to = new Matrix4();
    for (let copy = 0; copy < copies; copy++) {
      to.identity();
      if ((o as InstancedMesh).isInstancedMesh) (o as InstancedMesh).getMatrixAt(copy, to);
      to.premultiply(o.matrixWorld);
      // A mirrored part's triangles turn the other way round.
      const mirrored = to.determinant() < 0;
      for (let i = 0; i + 2 < count; i += 3) {
        corners.forEach((c, k) => {
          const n = i + (mirrored && k ? 3 - k : k);
          o.getVertexPosition(index ? index.getX(n) : n, c).applyMatrix4(to);
        });
        each(t);
      }
    }
  });
}

/** Any way will do, but not one along a part's own edges. */
const ASIDE = new Vector3(0.4243, 0.6971, 0.5779).normalize();

/**
 * Whether `point` is inside the solid: the surfaces a line from it leaves through, less those it enters through. The
 * graphics card fills the cut by the same count (model3dScene.ts).
 */
export function insideSolid(root: Object3D, point: Vector3): boolean {
  let count = 0;
  const [ab, ac, p, s, q] = [new Vector3(), new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  eachTriangle(root, ({ a, b, c }) => {
    // Möller and Trumbore's test; the sign of `turn` says which side of the triangle the line comes from.
    ab.subVectors(b, a);
    ac.subVectors(c, a);
    const turn = ab.dot(p.crossVectors(ASIDE, ac));
    if (!turn) return;
    const u = s.subVectors(point, a).dot(p) / turn;
    if (u < 0 || u > 1) return;
    const v = ASIDE.dot(q.crossVectors(s, ab)) / turn;
    if (v < 0 || u + v > 1 || ac.dot(q) / turn <= 0) return;
    count += turn < 0 ? 1 : -1;
  });
  return count !== 0;
}
