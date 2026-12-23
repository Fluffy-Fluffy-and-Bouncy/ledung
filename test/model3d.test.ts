// Issue #545: 3D model files (STL, 3MF, OBJ, GLB, glTF) in the file viewer (Martin, 2026-12-03, Ledung question #1143:
// "a — Model files"). Here: which files are models by name and by content, the size limit and the refusals, what each
// format's fixture loads as, and that three.js stays out of the page's first load. The drawing itself needs a real
// browser. The fixtures are made by test/fixtures/models3d/make.ts; the sizes and counts below follow from its numbers.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, stop } from 'esbuild';
import { Window } from 'happy-dom';
import { MAX_MODEL_BYTES, readProjectImage, readProjectModel } from '../src/sessions/files.ts';
import { readContainerModel, type ContainerAccess } from '../src/sessions/container-files.ts';
import { CHATS } from '../src/shared/protocol.ts';
import { runCappedBytes } from '../src/sessions/git-read.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { parseConfig } from '../src/config.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const root = path.join(import.meta.dirname, '..');
const fixtures = path.join(import.meta.dirname, 'fixtures', 'models3d');
const bytesOf = (name: string): Uint8Array<ArrayBuffer> => new Uint8Array(fs.readFileSync(path.join(fixtures, name)));
const MODELS = ['gear.stl', 'cube-ascii.stl', 'vase.obj', 'gears.3mf', 'box-ring.glb', 'box-ring.gltf'];
let page: any;
let dir: string;
let win: Window;
const realFetch = globalThis.fetch;
let fetched: string[] = [];
/** What the stand-in server answers the model's own address with; null: the fixture of that name. */
let refusal: string | null = null;
/** The folder the stand-in server reads from, by the real readers. */
let served = fixtures;
/** The pictures decoded, by their first bytes. */
let decoded: number[][] = [];

const BUNDLE = {
  bundle: true, format: 'esm', platform: 'browser', logLevel: 'silent',
  loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty' },
  define: { 'process.env.NODE_ENV': '"development"' },
} as const;

before(async () => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-545-')));
  win = new Window({ url: 'http://127.0.0.1:4396/' });
  for (const key of ['window', 'document', 'localStorage', 'location', 'history', 'getComputedStyle', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'CSS', 'DOMParser']) {
    Object.defineProperty(globalThis, key, { value: (win as any)[key], configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
  (globalThis as any).self = globalThis;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  // As in typing-renders.test.ts: a MessageChannel that lets Node exit.
  (globalThis as any).MessageChannel = class {
    port1: { onmessage: ((e: unknown) => void) | null } = { onmessage: null };
    port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.({})) };
  };
  (globalThis as any).createImageBitmap = async (blob: Blob, options: unknown) => {
    // As three.js decodes them itself: a see-through part keeps its colour.
    assert.deepEqual(options, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    decoded.push([...new Uint8Array(await blob.arrayBuffer())].slice(0, 4));
    return { width: 16, height: 16, close() {} };
  };
  globalThis.fetch = (async (input: string) => {
    fetched.push(String(input));
    const url = new URL(String(input), 'http://127.0.0.1:4396/');
    const reader = refusal ? null : { model3d: readProjectModel, image: readProjectImage }[url.pathname.split('/').at(-1)!];
    if (reader) return new Response(new Uint8Array(reader(served, url.searchParams.get('path')!).bytes));
    return new Response(JSON.stringify(refusal ? { error: refusal } : { path: 'x', kind: 'text', content: 'some text' }), { status: refusal ? 400 : 200 });
  }) as typeof fetch;
  const out = path.join(dir, 'page.mjs');
  await build({
    ...BUNDLE,
    stdin: {
      contents: [
        "export { FileViewer } from './web/src/components/FileViewer.tsx';",
        "export { isModel3dPath, ModelProblem } from './web/src/model3d.ts';",
        "export * from './web/src/model3dFile.ts';",
        "export { unzipSync, zipSync } from 'three/addons/libs/fflate.module.js';",
        "export { createElement, act } from 'react';",
        "export { createRoot } from 'react-dom/client';",
      ].join('\n'),
      resolveDir: root,
      loader: 'ts',
    },
    outfile: out,
  });
  page = await import(pathToFileURL(out).href);
});

after(async () => {
  globalThis.fetch = realFetch;
  await stop();
  await win.happyDOM.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const noParts = async (): Promise<never> => { throw new Error('nothing beside it is needed'); };
/** The files beside a fixture, as the page reads them for a .gltf. */
const beside = async (relative: string) => bytesOf(relative);
const near = (got: number[], want: number[]) => got.forEach((v, i) => assert.ok(Math.abs(v - want[i]!) < Math.max(...want) * 1e-4, `${got} is ${want}`));

test('the five formats are models by their extension, in any case and with a fragment; other files, STEP among them, are not', () => {
  for (const p of ['a.stl', 'b.3mf', 'c.obj', 'd.glb', 'e.gltf', 'x/Part.STL', 'f.GLB#view', 'g.obj?x=1']) assert.equal(page.isModel3dPath(p), true, p);
  for (const p of ['a.step', 'a.stp', 'a.bin', 'a.mtl', 'a.stl.txt', 'stl', 'a.png', 'a.html']) assert.equal(page.isModel3dPath(p), false, p);
});

test("each format's file is read with its bytes unchanged, and a file of another kind behind its extension is refused", () => {
  for (const name of [...MODELS, 'box-ring.bin']) assert.deepEqual(new Uint8Array(readProjectModel(fixtures, name).bytes), bytesOf(name), name);

  const at = path.join(dir, 'kinds');
  fs.mkdirSync(at);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(200).fill(7)]);
  // A compiler's object file for x64 (COFF) starts with its machine type, 0x8664, and has NULs: the other .obj.
  const coff = Buffer.concat([Buffer.from([0x64, 0x86, 2, 0]), Buffer.alloc(60), Buffer.from('\nv 1 2 3\n')]);
  const stl = fs.readFileSync(path.join(fixtures, 'gear.stl'));
  const bad: Record<string, [Buffer, RegExp]> = {
    'png.stl': [png, /not really an STL model/], 'cut.stl': [stl.subarray(0, stl.length - 1), /not really an STL model, or it is damaged/], 'words.stl': [Buffer.from('some words'), /not really an STL/],
    'png.3mf': [png, /not really a 3MF/], 'coff.obj': [coff, /not really an OBJ/], 'words.obj': [Buffer.from('very few words\n'), /not really an OBJ/],
    'png.glb': [png, /not really a GLB/], 'glb.gltf': [fs.readFileSync(path.join(fixtures, 'box-ring.glb')), /not really a glTF/],
  };
  for (const [name, [bytes, refused]] of Object.entries(bad)) {
    fs.writeFileSync(path.join(at, name), bytes);
    assert.throws(() => readProjectModel(at, name), refused, name);
  }
  // A binary STL with bytes after its triangles, as some programs write, is still one.
  fs.writeFileSync(path.join(at, 'more.stl'), Buffer.concat([stl, Buffer.from('trailing')]));
  assert.equal(readProjectModel(at, 'more.stl').path, 'more.stl');
  for (const name of ['a.step', 'a.txt', 'a.mtl']) {
    fs.writeFileSync(path.join(at, name), 'v 1 2 3\n');
    assert.throws(() => readProjectModel(at, name), /not a 3D model Ledung shows/, name);
  }
});

test('a model at the 50 MB limit is read and one byte over is refused with the size and the limit; none from outside the project', (t) => {
  assert.equal(MAX_MODEL_BYTES, 50 * 1024 * 1024);
  const project = path.join(dir, 'limits');
  fs.mkdirSync(path.join(project, 'folder.stl'), { recursive: true });
  const big = path.join(project, 'big.stl');
  fs.copyFileSync(path.join(fixtures, 'gear.stl'), big);
  fs.truncateSync(big, 50 * 1024 * 1024);
  assert.equal(readProjectModel(project, 'big.stl').bytes.length, 50 * 1024 * 1024);
  fs.truncateSync(big, 50 * 1024 * 1024 + 1);
  assert.throws(() => readProjectModel(project, 'big.stl'), /big\.stl is too large to show \(50\.0 MB; the limit is 50 MB\)/);

  fs.copyFileSync(path.join(fixtures, 'gear.stl'), path.join(dir, 'outside.stl'));
  fs.copyFileSync(path.join(fixtures, 'gear.stl'), path.join(project, 'in side.stl'));
  assert.equal(readProjectModel(project, 'in%20side.stl#top').path, 'in side.stl');
  for (const bad of ['../outside.stl', '..%2Foutside.stl', path.join(dir, 'outside.stl')]) assert.throws(() => readProjectModel(project, bad), /Only files inside the project folder can be shown/, bad);
  assert.throws(() => readProjectModel(project, 'missing.stl'), /no file/);
  assert.throws(() => readProjectModel(project, 'folder.stl'), /is a folder/);
  try {
    fs.symlinkSync(path.join(dir, 'outside.stl'), path.join(project, 'link.stl'));
  } catch {
    t.diagnostic('this machine does not allow links; the link step did not run');
    return;
  }
  assert.throws(() => readProjectModel(project, 'link.stl'), /inside the project/, 'a link inside that leads outside');
});

test("through a session: the viewer's rules on top, a chat's dot-folders shut, and a container project read in its container", async (t) => {
  // A home of the test's own, the project in it: on Windows the temp folder is in the real home's AppData, which a chat
  // is never shown, as test/chats.test.ts.
  const home = path.join(dir, 'home');
  const homeBefore = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = process.env.USERPROFILE = home;
  t.after(() => {
    for (const [k, v] of Object.entries(homeBefore)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const project = path.join(home, 'project');
  const data = path.join(project, 'ledung-data');
  for (const d of [data, path.join(project, '.hidden'), path.join(project, 'secret')]) {
    fs.mkdirSync(d, { recursive: true });
    fs.copyFileSync(path.join(fixtures, 'gear.stl'), path.join(d, 'gear.stl'));
  }
  fs.copyFileSync(path.join(fixtures, 'gear.stl'), path.join(project, 'gear.stl'));
  const dataBefore = process.env.LEDUNG_DATA_DIR;
  process.env.LEDUNG_DATA_DIR = data;
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({
    projects: [{ name: 'p', runner: 'local', path: project }, { name: 'box', runner: 'docker', container: 'box', pathInContainer: '/work' }],
    sensitive: { pathPatterns: ['secret/'] },
  }), new Store(openDatabase(':memory:')), () => {}));
  t.after(() => {
    manager.detachAll();
    if (dataBefore === undefined) delete process.env.LEDUNG_DATA_DIR;
    else process.env.LEDUNG_DATA_DIR = dataBefore;
  });
  const store = (manager as unknown as { store: Store }).store;
  store.createSession({ id: 's', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default', role: 'session' });
  store.createSession({ id: 'c', project: CHATS, runner: 'local', title: 'c', parentId: null, permissionMode: 'default', role: 'session', workDir: project });
  store.createSession({ id: 'd', project: 'box', runner: 'docker', title: 'd', parentId: null, permissionMode: 'default', role: 'session' });
  assert.equal((await manager.readModel('s', 'gear.stl')).path, 'gear.stl');
  assert.equal((await manager.readModel('s', 'gear.stl', 'session')).path, 'gear.stl');
  await assert.rejects(manager.readModel('s', 'ledung-data/gear.stl'), /Ledung's data folder/);
  await assert.rejects(manager.readModel('s', 'secret/gear.stl'), /sensitive path pattern/);
  // A chat, which may run in the whole home folder: nothing under a dot-name; a project's own session may.
  assert.equal((await manager.readModel('c', 'gear.stl')).path, 'gear.stl');
  await assert.rejects(manager.readModel('c', '.hidden/gear.stl'), /hidden folder/);
  assert.equal((await manager.readModel('s', '.hidden/gear.stl')).path, '.hidden/gear.stl');
  // A container's file comes through its exec, never this computer's disk.
  let asked: string[] = [];
  manager.containerExecFor = () => async (_script, args) => {
    asked = args;
    return { code: 0, stdout: Buffer.concat([Buffer.from('ok\n/work\0/work/parts/gear.stl\0'), bytesOf('gear.stl')]), stderr: '', truncated: false };
  };
  assert.deepEqual(new Uint8Array((await manager.readModel('d', 'parts/gear.stl')).bytes), bytesOf('gear.stl'));
  assert.deepEqual(asked.slice(0, 4), ['/work', '/work', 'parts/gear.stl', String(50 * 1024 * 1024)]);
});

test("in a container: a model by the same kinds, never from outside, a hidden folder or over the limit", { skip: process.platform === 'win32' && 'needs a POSIX sh with readlink' }, async () => {
  const project = path.join(dir, 'container');
  fs.mkdirSync(path.join(project, '.hidden'), { recursive: true });
  fs.copyFileSync(path.join(fixtures, 'gear.stl'), path.join(project, 'gear.stl'));
  fs.copyFileSync(path.join(fixtures, 'gear.stl'), path.join(project, '.hidden', 'gear.stl'));
  fs.copyFileSync(path.join(fixtures, 'gear.stl'), path.join(dir, 'beside.stl'));
  fs.writeFileSync(path.join(project, 'fake.glb'), 'not a model');
  fs.writeFileSync(path.join(project, 'big.stl'), '');
  fs.truncateSync(path.join(project, 'big.stl'), 50 * 1024 * 1024 + 1);
  const access: ContainerAccess = { container: 'test-ct', project, locked: [], pathPatterns: [], exec: (script, args, opts) => runCappedBytes('sh', ['-c', script, 'sh', ...args], opts) };
  assert.deepEqual(new Uint8Array((await readContainerModel(access, project, 'gear.stl')).bytes), bytesOf('gear.stl'));
  await assert.rejects(readContainerModel(access, project, '.hidden/gear.stl'), /hidden folder/);
  await assert.rejects(readContainerModel(access, project, '../beside.stl'), /inside the project folder/);
  await assert.rejects(readContainerModel(access, project, 'fake.glb'), /not really a GLB/);
  await assert.rejects(readContainerModel(access, project, 'big.stl'), /too large to show/);
});

test("each format's fixture loads with its size, unit, up axis and triangles, and nothing is fetched by a loader", async () => {
  // A gear's widest is across two tips, each half a point off the axis: 2 × 20 × cos(180°/64).
  const gear = 40 * Math.cos(Math.PI / 64);
  const want: Record<string, { size: number[]; unit: string | null; up: string; triangles: number }> = {
    'gear.stl': { size: [gear, gear, 6], unit: null, up: 'z', triangles: 64 * 8 },
    'cube-ascii.stl': { size: [10, 10, 10], unit: null, up: 'z', triangles: 12 },
    'vase.obj': { size: [38, 52, 38], unit: null, up: 'y', triangles: 15 * 32 * 2 },
    // Two parts as the file places them: the small gear 29 mm to the side.
    'gears.3mf': { size: [gear / 2 + 29 + 11 * Math.cos(Math.PI / 32), gear, 9], unit: 'mm', up: 'z', triangles: 64 * 8 + 32 * 8 },
    'box-ring.glb': { size: [0.06, 0.112, 0.06], unit: 'm', up: 'y', triangles: 12 + 24 * 12 * 2 },
    'box-ring.gltf': { size: [0.06, 0.112, 0.06], unit: 'm', up: 'y', triangles: 12 + 24 * 12 * 2 },
  };
  assert.deepEqual(Object.keys(want), MODELS);
  fetched = [];
  for (const [name, w] of Object.entries(want)) {
    decoded = [];
    const m = await page.loadModel(name, bytesOf(name), name.endsWith('.gltf') ? beside : noParts);
    near(m.size, w.size);
    assert.deepEqual([m.unit, m.up, m.triangles, m.notes], [w.unit, w.up, w.triangles, []], name);
    // The picture on the box, embedded or beside it, decoded from its bytes: a PNG's first four.
    assert.deepEqual(decoded, name.startsWith('box-ring') ? [[0x89, 0x50, 0x4e, 0x47]] : [], name);
  }
  assert.deepEqual(fetched, []);
});

test("a 3MF with a picture on its surface loads in the plain colour, in the file's own unit, and the line says the picture is not shown", async () => {
  const text = (t: string) => new TextEncoder().encode(t);
  const rels = (target: string, type: string) => text(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="${target}" Id="r" Type="${type}"/></Relationships>`);
  // One triangle, 2 × 3 inches, with its corners on the picture. The material names carry their namespace themselves:
  // the stand-in browser doesn't find them by name behind a prefix, as a browser does.
  const model = `<model unit="inch" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><texture2d xmlns="http://schemas.microsoft.com/3dmanufacturing/material/2015/02" id="5" path="/3D/Textures/a.png" contenttype="image/png"/><texture2dgroup xmlns="http://schemas.microsoft.com/3dmanufacturing/material/2015/02" id="6" texid="5"><tex2coord u="0" v="0"/><tex2coord u="1" v="0"/><tex2coord u="0" v="1"/></texture2dgroup><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="2" y="0" z="0"/><vertex x="0" y="3" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2" pid="6" p1="0" p2="1" p3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  const zip = page.zipSync({
    '_rels/.rels': rels('/3D/3dmodel.model', 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel'),
    '3D/_rels/3dmodel.model.rels': rels('/3D/Textures/a.png', 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dtexture'),
    '3D/3dmodel.model': text(model), '3D/Textures/a.png': bytesOf('textures/checks.png'),
  });
  // The loader makes the picture's element; the stand-in browser's Image does nothing with it.
  const m = await page.loadModel('a.3mf', zip, noParts);
  assert.deepEqual([m.size, m.unit, m.triangles, m.notes], [[2, 3, 0], 'in', 1, ['The pictures on its surface are not shown.']]);
  const materials: { map?: unknown; color: { getHexString(): string } }[] = [];
  m.object.traverse((o: any) => { if (o.isMesh) materials.push(o.material); });
  assert.deepEqual(materials.map((x) => [x.map ?? null, x.color.getHexString()]), [[null, '9db4cc']]);
});

test('an STL whose faces give no direction gets one from its corners', async () => {
  const flat = new TextEncoder().encode(new TextDecoder().decode(bytesOf('cube-ascii.stl')).replace(/facet normal .*/g, 'facet normal 0 0 0'));
  const m = await page.loadModel('a.stl', flat, noParts);
  const normals = m.object.geometry.getAttribute('normal');
  assert.equal(normals.count, 36);
  for (let i = 0; i < 36; i++) assert.ok(Math.abs(Math.hypot(normals.getX(i), normals.getY(i), normals.getZ(i)) - 1) < 1e-6);
  // The cube's first face is its underside, so it looks down.
  assert.deepEqual([normals.getX(0), normals.getY(0), normals.getZ(0)].map(Math.round).map((v) => v + 0), [0, 0, -1]);
});

test('a glTF that can do without Draco or WebP is shown from what it has besides', async () => {
  const json = JSON.parse(new TextDecoder().decode(bytesOf('box-ring.gltf')));
  json.extensionsUsed = ['KHR_draco_mesh_compression', 'EXT_texture_webp'];
  json.meshes[0].primitives[0].extensions = { KHR_draco_mesh_compression: { bufferView: 0, attributes: { POSITION: 0 } } };
  json.images.push({ uri: 'textures/checks.webp' });
  json.textures[0].extensions = { EXT_texture_webp: { source: 1 } };
  const asked: string[] = [];
  const m = await page.loadModel('a.gltf', new TextEncoder().encode(JSON.stringify(json)), async (rel: string) => { asked.push(rel); return bytesOf(rel); });
  assert.deepEqual([m.triangles, m.notes, asked], [588, [], ['box-ring.bin', 'textures/checks.png']]);
});

test('a part with no colour of its own is grey-blue from both sides in every format, and one with a colour keeps it', async () => {
  const looks = async (name: string, bytes: Uint8Array, read: unknown = noParts) => {
    const found: [string, boolean][] = [];
    (await page.loadModel(name, bytes, read)).object.traverse((o: any) => { if (o.isMesh) found.push([o.material.color.getHexString(), o.material.side === 2]); });
    return found;
  };
  const gears = new TextDecoder().decode(page.unzipSync(bytesOf('gears.3mf'))['3D/3dmodel.model']);
  const again = (model: string) => page.zipSync({ ...page.unzipSync(bytesOf('gears.3mf')), '3D/3dmodel.model': new TextEncoder().encode(model) });
  const colourless = gears.replace('id="2" type="model" pid="1" pindex="0"', 'id="2" type="model"');
  assert.notEqual(colourless, gears);
  assert.deepEqual((await looks('a.3mf', again(colourless))).sort(), [['2fa39a', false], ['9db4cc', true]]);
  assert.deepEqual((await looks('a.3mf', again(gears))).map(([c]) => c).sort(), ['2fa39a', 'e8833a']);
  const json = JSON.parse(new TextDecoder().decode(bytesOf('box-ring.gltf')));
  delete json.meshes[1].primitives[0].material;
  assert.deepEqual(await looks('a.gltf', new TextEncoder().encode(JSON.stringify(json)), beside), [['ffffff', false], ['9db4cc', true]]);
  for (const name of ['gear.stl', 'vase.obj']) assert.deepEqual(await looks(name, bytesOf(name)), [['9db4cc', true]], name);
});

/** The sentence loadModel fails with. */
async function problem(name: string, bytes: Uint8Array, read: unknown = noParts): Promise<string> {
  const warn = console.warn;
  console.warn = () => {};
  try {
    await page.loadModel(name, bytes, read);
  } catch (e) {
    assert.equal((e as Error).constructor.name, 'ModelProblem', String(e));
    return (e as Error).message;
  } finally {
    console.warn = warn;
  }
  return 'it loaded';
}

test('a damaged, empty or compressed file gives a sentence, and so does one that unpacks to too much', async () => {
  const text = (s: string) => new TextEncoder().encode(s);
  assert.equal(await problem('gear.stl', bytesOf('gear.stl')), 'it loaded', 'the premise: the same probe loads a good file');
  assert.match(await problem('a.glb', bytesOf('box-ring.glb').slice(0, 9000)), /^This GLB file can't be shown: it is damaged or cut short\.$/);
  assert.match(await problem('a.3mf', bytesOf('gears.3mf').slice(0, 3000)), /^This 3MF file can't be shown: it is damaged/);
  assert.match(await problem('a.gltf', text('{"asset":')), /^This glTF file can't be shown: it is damaged/);
  assert.match(await problem('a.stl', text('solid nothing\nendsolid nothing\n')), /^This STL file has nothing in it to show\.$/);
  assert.match(await problem('a.gltf', text('{"asset":{"version":"1.0"}}')), /not glTF 2\.0/);
  assert.match(await problem('a.gltf', text('{"asset":{"version":"2.0"},"extensionsRequired":["KHR_draco_mesh_compression"]}')), /uses Draco compression, which Ledung can't unpack/);
  // 300 MB of zeros packs into about 300 KB.
  const bomb = page.zipSync({ '_rels/.rels': text('<x/>'), '3D/a.model': new Uint8Array(300 * 1024 * 1024) });
  assert.ok(bomb.length < 1024 * 1024);
  assert.match(await problem('a.3mf', bomb), /unpacks to more than 256 MB/);
  // A glTF whose two data files are 130 MB each: one alone is under the total, both are over it.
  const half = new Uint8Array(130 * 1024 * 1024);
  const buffers = (n: number) => text(JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [] }], buffers: Array(n).fill({ uri: 'half.bin', byteLength: half.length }) }));
  assert.match(await problem('a.gltf', buffers(1), async () => half), /has nothing in it to show/, 'the premise: one is taken in');
  assert.match(await problem('a.gltf', buffers(2), async () => half), /unpacks to more than 256 MB/);
});

test("a .gltf's other files: a missing buffer is the server's sentence, a missing picture a note, and none from outside its folder", async () => {
  const gltf = bytesOf('box-ring.gltf');
  const noPicture = await page.loadModel('box-ring.gltf', gltf, async (rel: string, kind: string) => {
    if (kind === 'image') throw new Error('gone');
    return bytesOf(rel);
  });
  assert.deepEqual([noPicture.triangles, noPicture.notes], [588, ['One of its pictures could not be loaded.']]);
  const said = 'There is no file box-ring.bin in the project.';
  assert.equal(await problem('box-ring.gltf', gltf, async () => { throw new page.ModelProblem(said); }), said);
  assert.match(await problem('box-ring.gltf', gltf, async () => new Uint8Array(4)), /damaged or cut short/, 'a buffer shorter than the file says');

  assert.equal(page.besidePath('./textures/a%20b.png'), 'textures/a b.png');
  for (const bad of ['../secret.bin', 'a/../../secret.bin', '%2e%2e/secret.bin', '/etc/passwd', 'https://example.com/a.bin', 'file:///a.bin', '//example.com/a.bin', '..\\a.bin']) {
    assert.throws(() => page.besidePath(bad), /not a file in the model's own folder/, bad);
  }
  const elsewhere = new TextEncoder().encode(new TextDecoder().decode(gltf).replace('"box-ring.bin"', '"https://example.com/box-ring.bin"'));
  const asked: string[] = [];
  assert.match(await problem('box-ring.gltf', elsewhere, async (rel: string) => { asked.push(rel); return bytesOf('box-ring.bin'); }), /not a file in the model's own folder/);
  assert.deepEqual(asked, []);
});

test('the line under the model: its size in the file\'s unit, small glTF models in millimetres, and a round grid', () => {
  assert.equal(page.sizeWords([39.95, 39.95, 6], 'mm'), '40 × 40 × 6 mm');
  assert.equal(page.sizeWords([0.06, 0.112, 0.06], 'm'), '60 × 112 × 60 mm');
  assert.equal(page.sizeWords([1.5, 2, 1234.4], 'm'), '1.5 × 2 × 1,234 m');
  assert.equal(page.sizeWords([12.34, 0.5, 3], null), '12.3 × 0.5 × 3');
  for (const [across, step] of [[40, 5], [100, 10], [0.06, 0.005], [1300, 100], [90, 10], [7, 0.5]] as const) assert.ok(Math.abs(page.gridStep(across) - step) < step * 1e-9, `${across}: ${page.gridStep(across)}`);
});

/** Draws the file viewer on `link`, from the chat or (`folder`) from the Files pane, and waits until it has asked and settled. */
async function viewer(link: string, folder?: 'session' | 'project') {
  fetched = [];
  const container = document.createElement('div');
  document.body.appendChild(container);
  const reactRoot = page.createRoot(container);
  page.act(() => reactRoot.render(page.createElement(page.FileViewer, { sessionId: 's1', stack: [link], folder, onOpen: () => {}, onBack: () => {}, onClose: () => {} })));
  for (let i = 0; i < 40 && !container.querySelector('.error, .file-text'); i++) await page.act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  return { container, done: () => { page.act(() => reactRoot.unmount()); container.remove(); } };
}

test('in the viewer: a model is asked for on its own route, never as text; a refusal and a browser with no WebGL are said', async () => {
  const text = await viewer('notes.txt');
  assert.deepEqual(fetched, ['/api/sessions/s1/file?path=notes.txt'], 'the premise: a text file is read as text');
  text.done();
  // This stand-in has no WebGL, as a browser with it switched off.
  const quiet = console.error;
  console.error = () => {};
  const model = await viewer('gear.stl');
  console.error = quiet;
  assert.deepEqual(fetched, ['/api/sessions/s1/model3d?path=gear.stl']);
  assert.match(model.container.querySelector('.file-body .error')?.textContent ?? '', /WebGL is switched off/);
  model.done();
  refusal = 'big.stl is too large to show (60.0 MB; the limit is 50 MB).';
  try {
    const refused = await viewer('big.stl');
    assert.equal(refused.container.querySelector('.file-body .error')?.textContent, refusal);
    refused.done();
  } finally {
    refusal = null;
  }
});

test("a model from the Files pane is asked for in the folder chosen there, and so are the files beside it, in a folder named with a bare %", async () => {
  served = path.join(dir, 'served');
  const quiet = console.error;
  console.error = () => {};
  try {
    for (const folder of ['50% infill', 'a b#1']) {
      fs.cpSync(fixtures, path.join(served, folder), { recursive: true });
      const link = folder.includes('#') ? encodeURIComponent(`${folder}/box-ring.gltf`) : `${folder}/box-ring.gltf`;
      for (const [chosen, tail] of [['session', '&in=session'], ['project', '&in=project'], [undefined, '']] as const) {
        const model = await viewer(link, chosen);
        // Read by the server's own readers, so each address found its file; then only WebGL is missing here.
        assert.match(model.container.querySelector('.file-body .error')?.textContent ?? '', /WebGL is switched off/, `${folder} ${chosen}`);
        assert.equal(fetched.length, 3, 'the model, its data and its picture');
        assert.deepEqual(fetched.map((u) => u.slice(u.lastIndexOf('/') + 1, u.indexOf('?'))), ['model3d', 'model3d', 'image']);
        for (const u of fetched) assert.equal(/&in=.*$/.exec(u)?.[0] ?? '', tail, u);
        model.done();
      }
    }
  } finally {
    served = fixtures;
    console.error = quiet;
  }
});

test("three.js is not in what the page loads first; it comes with the 3D viewer's own parts", async () => {
  const { metafile } = await build({ ...BUNDLE, entryPoints: [path.join(root, 'web/src/main.tsx')], splitting: true, metafile: true, write: false, outdir: path.join(dir, 'split') });
  const outputs = metafile.outputs;
  const hasThree = (o: string) => Object.keys(outputs[o]!.inputs).some((i) => i.includes('node_modules/three/'));
  const entry = Object.keys(outputs).find((o) => outputs[o]!.entryPoint?.endsWith('web/src/main.tsx'))!;
  const reached = (from: string, kinds: string[], seen = new Set<string>()): Set<string> => {
    if (seen.has(from) || !outputs[from]) return seen;
    seen.add(from);
    for (const i of outputs[from]!.imports) if (kinds.includes(i.kind)) reached(i.path, kinds, seen);
    return seen;
  };
  assert.deepEqual([...reached(entry, ['import-statement'])].filter(hasThree), []);
  assert.ok([...reached(entry, ['import-statement', 'dynamic-import'])].some(hasThree), 'the premise: the same probe finds it behind the lazy import');
});
