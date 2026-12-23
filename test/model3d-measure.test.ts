// Issue #801: measuring between two points of a 3D model and cutting it open (Martin, 2026-12-23). Here: the corners a
// click takes and the lengths between them, against the sizes the fixtures are made with (test/fixtures/models3d/make.ts),
// and where a cut stands and what is solid there. What is drawn needs a real browser: test/loopback/model3d.ts.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, stop } from 'esbuild';
import { Window } from 'happy-dom';

const root = path.join(import.meta.dirname, '..');
const bytesOf = (name: string): Uint8Array<ArrayBuffer> => new Uint8Array(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'models3d', name)));
let page: any;
let dir: string;
let win: Window;

before(async () => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-801-')));
  win = new Window({ url: 'http://127.0.0.1:4396/' });
  for (const key of ['window', 'document', 'DOMParser']) Object.defineProperty(globalThis, key, { value: (win as any)[key], configurable: true, writable: true });
  (globalThis as any).self = globalThis;
  (globalThis as any).createImageBitmap = async () => ({ width: 16, height: 16, close() {} });
  const outfile = path.join(dir, 'page.mjs');
  await build({
    bundle: true, format: 'esm', platform: 'browser', logLevel: 'silent', outfile,
    stdin: {
      contents: [
        "export { loadModel } from './web/src/model3dFile.ts';",
        "export * from './web/src/model3dPick.ts';",
        "export * from './web/src/model3dCut.ts';",
        "export { lengthWords } from './web/src/model3d.ts';",
        "export { spotLine } from './web/src/spots.ts';",
        "export { InstancedMesh, Matrix4, PerspectiveCamera, Vector3 } from 'three';",
      ].join('\n'),
      resolveDir: root,
      loader: 'ts',
    },
  });
  page = await import(pathToFileURL(outfile).href);
});

after(async () => {
  await stop();
  await win.happyDOM.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

type P3 = [number, number, number];
const load = async (name: string) => {
  const model = await page.loadModel(name, bytesOf(name), async (rel: string) => bytesOf(rel));
  return { ...page.placeModel(model), unit: model.unit, longest: Math.max(...model.size) };
};
/** The picture is taken to be 1000 pixels square, so this is 10 pixels. */
const REACH = { x: 0.02, y: 0.02 };
/** What a click takes that falls `off` pixels right of and above where the file's point `p` is seen from `from` (in the scene). */
function click(model: any, from: P3, p: P3, off: [number, number] = [0, 0], cut: any = null) {
  const camera = new page.PerspectiveCamera(40, 1, 0.01, 1000);
  camera.position.set(...from);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const seen = model.own.localToWorld(new page.Vector3(...p)).project(camera);
  return page.pickCorner(model, camera, seen.x + off[0] / 500, seen.y + off[1] / 500, REACH, cut);
}
const near = (got: number[], want: number[], within = 1e-4) => assert.ok(got.every((v, i) => Math.abs(v - want[i]!) < within), `${got} is ${want}`);
const length = (a: any, b: any) => Math.hypot(...a.at.map((v: number, i: number) => v - b.at[i]));
/** A gear's outline has a point every 1/(4 × teeth) of a turn, and a tooth's tip reaches half of that to each side of x. */
const half = (teeth: number) => Math.PI / (teeth * 4);

test('two clicks near the ends of a known edge give its length: an STL, with no unit', async () => {
  const gear = await load('gear.stl');
  // The tip of the tooth on +x: 20 from the middle, 6 thick.
  const [x, y] = [20 * Math.cos(half(16)), 20 * Math.sin(half(16))];
  const from: P3 = [60, 40, 30];
  const a = click(gear, from, [x, -y, 6], [-3, -4]);
  const b = click(gear, from, [x, y, 6], [-2, -3]);
  const under = click(gear, from, [x, -y, 0], [2, 3]);
  near(a.at, [x, -y, 6]);
  near(b.at, [x, y, 6]);
  near(under.at, [x, -y, 0]);
  assert.equal(page.lengthWords(length(a, b), gear.unit, gear.longest), '1.96', '40 sin(pi / 64) is 1.963');
  assert.equal(page.lengthWords(length(a, under), gear.unit, gear.longest), '6.00');
});

test('two clicks near the ends of a known edge give its length: a 3MF, in its millimetres', async () => {
  const gears = await load('gears.3mf');
  // The small gear is about x 29, its tip 11 from there and 9 mm thick.
  const [x, y] = [29 + 11 * Math.cos(half(8)), 11 * Math.sin(half(8))];
  const from: P3 = [90, 40, 30];
  const top = click(gears, from, [x, -y, 9], [-3, -4]);
  const bottom = click(gears, from, [x, -y, 0], [2, 3]);
  near(top.at, [x, -y, 9], 1e-3);
  near(bottom.at, [x, -y, 0], 1e-3);
  assert.equal(page.lengthWords(length(top, bottom), gears.unit, gears.longest), '9.00 mm');
});

test('only a corner that is near and in sight is taken; elsewhere the point itself', async () => {
  const cube = await load('cube-ascii.stl');
  const from: P3 = [10, 20, 30];
  near(click(cube, from, [10, 0, 10], [6, 6]).at, [10, 0, 10]);
  // Just beside the model it still is; further off there is nothing.
  near(click(cube, from, [10, 10, 10], [6, 6]).at, [10, 10, 10]);
  assert.equal(click(cube, from, [10, 10, 10], [30, 30]), null);
  // A face's middle, on the line between its two triangles, is no corner.
  near(click(cube, from, [5, 5, 10]).at, [5, 5, 10], 1e-6);
  near(click(cube, from, [6, 3, 10]).at, [6, 3, 10], 1e-6);
  // The far bottom corner is behind the cube: a click there takes the side in front of it.
  const front = click(cube, from, [0, 10, 0]);
  assert.ok(Math.hypot(...front.at.map((v: number, i: number) => v - [0, 10, 0][i]!)) > 5, `${front.at} is in front`);
  near(click(cube, [-10, -20, -30], [0, 10, 0]).at, [0, 10, 0]);
});

test('a triangle with no area at a corner does not keep it from being taken', async () => {
  const text = new TextDecoder().decode(bytesOf('cube-ascii.stl'));
  const flat = 'facet normal 0 0 0\nouter loop\nvertex 10 0 10\nvertex 10 0 10\nvertex 10 0 0\nendloop\nendfacet\n';
  const model = await page.loadModel('a.stl', new TextEncoder().encode(text.replace('facet', `${flat}facet`)), async () => new Uint8Array());
  assert.equal(model.triangles, 13, 'the premise: it is in the model');
  near(click(page.placeModel(model), [10, 20, 30], [10, 0, 10], [6, 6]).at, [10, 0, 10]);
});

test('the cut stands across each of the file\'s axes, from the side seen first to the other', async () => {
  const gear = await load('gear.stl');
  const tip = 20 * Math.cos(half(16));
  // Seen first from +x, from the file's -y (the front) and from above.
  for (const [axis, first, last] of [[0, tip, -tip], [1, -tip, tip], [2, 6, 0]] as const) {
    for (const depth of [0, 0.25, 0.5, 1]) {
      const { plane, at } = page.cutAt(gear, axis, depth);
      assert.ok(Math.abs(at - (first + (last - first) * depth)) < 1e-4, `axis ${axis}, depth ${depth}: ${at}`);
      const side = (v: number) => plane.distanceToPoint(gear.own.localToWorld(new page.Vector3().setComponent(axis, v)));
      const inwards = Math.sign(last - first);
      assert.ok(Math.abs(side(at + inwards) - 1) < 0.01 && Math.abs(side(at - inwards) + 1) < 0.01, 'what lies deeper is kept');
      assert.ok(side(at) > 0, 'a face exactly there is kept');
    }
  }
  // Y up, as glTF is: its z runs to the front.
  const box = await load('box-ring.glb');
  assert.ok(Math.abs(page.cutAt(box, 2, 0).at - 0.03) < 1e-6);
  assert.ok(Math.abs(page.cutAt(box, 1, 0).at - 0.112) < 1e-6);
});

test('the cut is filled where the part is solid, and not in its hole or beside it', async () => {
  const gear = await load('gear.stl');
  const solid = (model: any, p: P3) => page.insideSolid(model.root, model.own.localToWorld(new page.Vector3(...p)));
  assert.deepEqual(([[10, 0, 3], [-10, 1, 0.1], [0, 5.1, 5.9]] as P3[]).map((p) => solid(gear, p)), [true, true, true]);
  assert.deepEqual(([[0, 0, 3], [4.9, 0, 3], [10, 0, 6.1], [10, 0, -0.1], [21, 0, 3]] as P3[]).map((p) => solid(gear, p)), [false, false, false, false, false]);
  // Where a mirrored copy goes through the first, it is as solid: its surfaces count the same way.
  const mesh = gear.root.getObjectByProperty('isMesh', true);
  const copies = new page.InstancedMesh(mesh.geometry, mesh.material, 2);
  copies.setMatrixAt(0, new page.Matrix4());
  copies.setMatrixAt(1, new page.Matrix4().makeScale(-1, 1, 1).setPosition(20, 0, 0));
  assert.deepEqual([[10, 0, 3], [30, 0, 3], [0, 0, 3]].map((p) => page.insideSolid(copies, new page.Vector3(...p))), [true, true, false]);
});

test('on a cut part a click meets the cut face, not what was taken away, and takes its corners', async () => {
  const gear = await load('gear.stl');
  const { plane, at } = page.cutAt(gear, 1, 0.5);
  assert.ok(Math.abs(at) < 1e-4);
  const camera = new page.PerspectiveCamera(40, 1, 0.01, 1000);
  camera.position.set(0, 3, 80);
  camera.updateMatrixWorld();
  const pick = (p: P3, cut: any) => {
    const seen = gear.own.localToWorld(new page.Vector3(...p)).project(camera);
    return page.pickPoint(gear, camera, seen.x, seen.y, cut);
  };
  assert.ok(pick([12, 0, 3], null).at[1] < -5, 'the premise: whole, its front is met');
  const met = pick([12, 0, 3], plane);
  near(met.at, [12, 0, 3], 1e-3);
  assert.equal(page.spotLine('gear.stl', undefined, met, null, 40), 'gear.stl at x 12.00, y 0.00, z 3.00 (inside the solid; the file gives no unit)');
  // Through the hole its back wall is met.
  assert.ok(pick([0, 0, 3], plane).at[1] > 4.9);

  // The wall from the hole to the tip of the tooth, both flat across the cut: 5 and 20 from the middle at their corners.
  const from: P3 = [10, 20, 60];
  const [inner, outer] = [5, 20].map((r) => r * Math.cos(half(16)));
  const a = click(gear, from, [inner!, 0, 6], [3, -3], plane);
  const b = click(gear, from, [outer!, 0, 6], [-3, -3], plane);
  near(a.at, [inner!, 0, 6], 1e-3);
  near(b.at, [outer!, 0, 6], 1e-3);
  assert.equal(page.lengthWords(length(a, b), gear.unit, gear.longest), '14.98', '15 cos(pi / 64) is 14.982');
});

test("a length: to a thousandth of the model, in the unit of the size under it", () => {
  assert.equal(page.lengthWords(3, 'mm', 40), '3.00 mm');
  assert.equal(page.lengthWords(3, null, 40), '3.00');
  assert.equal(page.lengthWords(0.06, 'm', 0.112), '60.0 mm');
  assert.equal(page.lengthWords(2.5, 'm', 12), '2.50 m');
  assert.equal(page.lengthWords(-1e-9, 'mm', 40), '0.00 mm');
});
