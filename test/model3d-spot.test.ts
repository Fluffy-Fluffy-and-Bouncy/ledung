// Issue #800: a spot marked on a 3D model in the file viewer, and the line it puts in the message box (Martin,
// 2026-12-23). Here: the picking, against corners the fixtures are made with (test/fixtures/models3d/make.ts), the line's
// words and where it goes in what is typed. The clicks themselves need a real browser: test/loopback/model3d.ts.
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
const utf8 = (s: string) => new TextEncoder().encode(s);
let page: any;
let dir: string;
let win: Window;

before(async () => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-800-')));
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
        "export * from './web/src/spots.ts';",
        "export { unzipSync, zipSync } from 'three/addons/libs/fflate.module.js';",
        "export { PerspectiveCamera } from 'three';",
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
const place = async (name: string, bytes = bytesOf(name)) => page.placeModel(await page.loadModel(name, bytes, async (rel: string) => bytesOf(rel)));
/** What is picked in the middle of the picture by a camera at `from` that looks at `to`, both in the scene (Y up). */
function look(placed: any, from: P3, to: P3) {
  const camera = new page.PerspectiveCamera(40, 1, 0.001, 1000);
  camera.position.set(...from);
  camera.lookAt(...to);
  return page.pickPoint(placed, camera, 0, 0);
}
const near = (got: number[], want: number[], within: number) => assert.ok(got.every((v, i) => Math.abs(v - want[i]!) < within), `${got} is ${want}`);

test('a corner of a Z-up STL is picked with the coordinates it has in the file', async () => {
  const cube = await place('cube-ascii.stl');
  // The file's cube goes from 0 to 10 on each axis. In the scene it is turned so Z is up and stands on the grid, its
  // middle over the origin: the file's (x, y, z) is at (x - 5, z, 5 - y).
  for (const [x, y] of [[0, 0], [10, 0], [10, 10], [0, 10]] as const) {
    // A hair inside the corner, so the ray doesn't slip past its edge.
    const [sx, sz] = [(x - 5) * 0.9998, (5 - y) * 0.9998];
    const got = look(cube, [sx + 3, 30, sz + 4], [sx, 10, sz]);
    near(got.at, [x, y, 10], 0.002);
    assert.equal(got.facing, 'up, +z');
    assert.equal(page.spotWords(got.at, 10), `x ${x}.00, y ${y}.00, z 10.00`);
  }
  // From the side and from below: the file's -y looks to the scene's front.
  const front = look(cube, [1, 6, 40], [1, 2, 5]);
  near(front.at, [6, 0, 2], 1e-3);
  assert.equal(front.facing, '-y');
  const under = look(cube, [2, -30, 1], [2, 0, 1]);
  near(under.at, [7, 4, 0], 0.01);
  assert.equal(under.facing, 'down, -z');
});

/** The box and ring, moved in the file by (1, 2, 3) m: the box's middle at (1, 2.03, 3), its half side 0.03. */
function movedGltf(change: (json: any) => void = () => {}) {
  const json = JSON.parse(new TextDecoder().decode(bytesOf('box-ring.gltf')));
  json.nodes.forEach((n: any) => (n.translation = n.translation.map((v: number, i: number) => v + i + 1)));
  change(json);
  return utf8(JSON.stringify(json));
}

test('a corner of a Y-up glTF is picked with the coordinates it has in the file, in its part', async () => {
  const model = await place('a.gltf', movedGltf());
  // Already Y up; only set down on the grid, so the file's (x, y, z) is at (x - 1, y - 2, z - 3).
  const got = look(model, [0.4, 0.5, 0.6], [0.02999, 0.06, 0.02999]);
  near(got.at, [1.03, 2.06, 3.03], 5e-5);
  assert.deepEqual([got.facing, got.part], ['up, +y', 'box']);
  assert.equal(page.spotLine('a.gltf', undefined, got, 'm', 0.112), 'a.gltf at x 1.0300, y 2.0600, z 3.0300 m (part "box"; on a face pointing up, +y)');
  assert.equal(look(model, [0, 0.106, 1], [0, 0.106, 0]).part, 'ring');
});

test('nothing is picked beside the model', async () => {
  const cube = await place('cube-ascii.stl');
  assert.ok(look(cube, [0, 5, 40], [4.9, 5, 5]), 'the premise: just inside its side is on it');
  assert.equal(look(cube, [0, 5, 40], [5.1, 5, 5]), null);
  // The gear's hole, 5 across from its middle, is open: straight down through it there is nothing.
  const gear = await place('gear.stl');
  assert.equal(look(gear, [0, 50, 0.01], [0, 0, 0.01]), null);
  near(look(gear, [10, 50, 0.01], [10, 0, 0.01]).at, [10, -0.01, 6], 0.01);
  // Its wall, seen slantwise from above: no one axis is named for a slope between two.
  const wall = look(gear, [-3, 12, 3], [3.4, 3, -3.4]);
  assert.ok(Math.abs(Math.hypot(wall.at[0], wall.at[1]) - 5) < 0.05, `${wall.at} is on the wall of the hole`);
  assert.equal(wall.facing, null);
});

test('the part is named as the file names it, and not when it gives no name', async () => {
  const unnamed = await place('a.gltf', movedGltf((json) => json.nodes.forEach((n: any) => delete n.name)));
  assert.equal(look(unnamed, [0.4, 0.5, 0.6], [0.02, 0.06, 0.02]).part, null);
  const mesh = await place('a.gltf', movedGltf((json) => { delete json.nodes[0].name; json.meshes[0].name = 'My box.1'; }));
  assert.equal(look(mesh, [0.4, 0.5, 0.6], [0.02, 0.06, 0.02]).part, 'My box.1');

  // The 3MF's big gear is about (0, 0) and its small one about (29, 0); together they go from x -19.98 to 39.95.
  const small: [P3, P3] = [[29 + 5 - 9.985, 80, 0.01], [29 + 5 - 9.985, 0, 0.01]];
  assert.equal(look(await place('gears.3mf'), ...small).part, null);
  const files = page.unzipSync(bytesOf('gears.3mf'));
  const named = new TextDecoder().decode(files['3D/3dmodel.model']).replace('<object id="3"', '<object id="3" name="small gear"');
  const got = look(await place('a.3mf', page.zipSync({ ...files, '3D/3dmodel.model': utf8(named) })), ...small);
  assert.equal(got.part, 'small gear');
  near(got.at, [34, -0.01, 9], 0.01);

  assert.equal(look(await place('vase.obj'), [0, 20, 90], [0, 20, 0]).part, 'vase');

  const cube = new TextDecoder().decode(bytesOf('cube-ascii.stl'));
  assert.equal(look(await place('cube-ascii.stl'), [0, 40, 1], [0, 0, 1]).part, null, 'a lone solid is the whole file');
  const beside = cube.replace(/vertex (\S+)/g, (_, x) => `vertex ${Number(x) + 20}`).replace(/solid cube/g, 'solid lid');
  const two = await place('a.stl', utf8(cube.replace(/solid cube/g, 'solid base') + beside));
  assert.deepEqual([[-10, 0], [10, 0]].map(([x]) => look(two, [x!, 40, 1], [x!, 0, 1]).part), ['base', 'lid']);
});

test("the line: the path, the position, the unit or that there is none, and the part's name on one line", () => {
  const at: P3 = [12.4, -3, 6];
  assert.equal(page.spotLine('parts/gear.stl', undefined, { at, facing: 'up, +z', part: null }, 'mm', 40), 'parts/gear.stl at x 12.40, y -3.00, z 6.00 mm (on a face pointing up, +z)');
  assert.equal(page.spotLine('parts/gear.stl', 'session', { at, facing: null, part: null }, null, 40), 'parts/gear.stl at x 12.40, y -3.00, z 6.00 (the file gives no unit)');
  assert.equal(page.spotLine('gear.3mf', 'project', { at, facing: null, part: ' big\n\ngear ' }, 'mm', 40), 'gear.3mf in the project folder at x 12.40, y -3.00, z 6.00 mm (part "big gear")');
  assert.equal(page.spotLine('gear.3mf', undefined, { at, facing: null, part: null }, 'mm', 40), 'gear.3mf at x 12.40, y -3.00, z 6.00 mm');
  // To a thousandth of the longest side, and never a minus before nothing.
  assert.equal(page.spotWords([0.0301, -0.00000001, 0.06], 0.112), 'x 0.0301, y 0.0000, z 0.0600');
  assert.equal(page.spotWords([1234.5, -0.4, 7], 5000), 'x 1235, y 0, z 7');
});

test('a line goes in at the cursor on a line of its own, and what was typed stays', () => {
  assert.deepEqual(page.putLine('', Infinity, 'L'), { text: 'L\n', caret: 2 });
  assert.deepEqual(page.putLine('Bigger:', Infinity, 'L'), { text: 'Bigger:\nL\n', caret: 10 });
  assert.deepEqual(page.putLine('one\ntwo', 3, 'L'), { text: 'one\nL\ntwo', caret: 6 });
  assert.deepEqual(page.putLine('one\ntwo', 4, 'L'), { text: 'one\nL\ntwo', caret: 6 });
  // The next spot goes under the first.
  const first = page.putLine('Bigger:', Infinity, 'L1');
  assert.equal(page.putLine(first.text, first.caret, 'L2').text, 'Bigger:\nL1\nL2\n');
});

test('taking a line out leaves the rest and the cursor where it was in it; a line changed by hand stays', () => {
  const text = 'Bigger:\nL1\nL2\nthanks';
  assert.deepEqual(page.takeLine(text, 14, 'L1'), { text: 'Bigger:\nL2\nthanks', caret: 11 });
  assert.deepEqual(page.takeLine(text, 3, 'L2'), { text: 'Bigger:\nL1\nthanks', caret: 3 });
  assert.deepEqual(page.takeLine('L1', 2, 'L1'), { text: '', caret: 0 });
  assert.deepEqual(page.takeLine('a\nL1 (this one)', 5, 'L1'), { text: 'a\nL1 (this one)', caret: 5 });
});
