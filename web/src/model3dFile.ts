// A 3D model file's bytes into something to draw (issue #545), with three.js's own loaders. In the page's lazy 3D part.
//
// The page's content security policy stays as it is, so nothing here may fetch a blob: or data: address or run
// WebAssembly: pictures inside a glTF are decoded with createImageBitmap from their bytes, and a file that needs a
// WebAssembly decoder (Draco, meshopt, Basis) is refused with the reason.
import {
  Box3, BufferGeometry, ClampToEdgeWrapping, Color, DoubleSide, Group, LinearFilter, LinearMipmapLinearFilter, LinearMipmapNearestFilter, Loader, LoadingManager, Mesh, MeshStandardMaterial,
  MirroredRepeatWrapping, NearestFilter, NearestMipmapLinearFilter, NearestMipmapNearestFilter, RepeatWrapping, Texture, Vector3, type InstancedMesh, type Material, type Object3D,
} from 'three';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { GLTFLoader, type GLTFParser } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { unzipSync } from 'three/addons/libs/fflate.module.js';
import { ModelProblem } from './model3d.ts';

export interface LoadedModel {
  object: Object3D;
  /** The file's own up axis: Z for STL and 3MF, as CAD and slicers have it; Y for glTF (its specification) and OBJ. */
  up: 'y' | 'z';
  /** The file's unit, short ("mm"), or null when the format gives none (STL, OBJ). */
  unit: string | null;
  /** The bounding box's size in the file's own axes and unit. */
  size: [number, number, number];
  triangles: number;
  /** What is not shown as the file has it, in a sentence each. */
  notes: string[];
}

/** A file the model names beside itself, by its path from the model's folder; rejects with the server's sentence. */
export type ReadPart = (relative: string, kind: 'buffer' | 'image') => Promise<Uint8Array>;

type Bytes = Uint8Array<ArrayBuffer>;
type Parsed = Pick<LoadedModel, 'object' | 'up' | 'unit' | 'notes'>;

const NAMES: Record<string, string> = { stl: 'STL', '3mf': '3MF', obj: 'OBJ', glb: 'GLB', gltf: 'glTF' };

/** What a 3MF or a glTF may unpack to or bring with it: more would freeze the tab rather than show anything. */
export const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;
const tooMuch = (): ModelProblem => new ModelProblem(`This model is too large to show: it unpacks to more than ${MAX_UNPACKED_BYTES / 1048576} MB.`);

/** The colour of a part whose file gives it none. */
const PLAIN = '#9db4cc';
const PLAIN_SURFACE = { roughness: 0.65, metalness: 0.05 };

function plainMaterial(geometry: BufferGeometry): Material {
  const coloured = geometry.hasAttribute('color');
  // Both sides: exported meshes often have some faces wound the wrong way, which would show as holes.
  return new MeshStandardMaterial({
    color: new Color(coloured ? '#ffffff' : PLAIN), vertexColors: coloured, ...PLAIN_SURFACE, side: DoubleSide,
    // Without directions of its own, each face is lit by its corners.
    flatShading: !geometry.hasAttribute('normal'),
  });
}

function stl(bytes: Bytes): Parsed {
  // Too short for one triangle, in either kind; the loader would fail on it as if it were damaged.
  if (bytes.length < 84) throw new ModelProblem('This STL file has nothing in it to show.');
  // The loader takes a binary file that starts with "solid" for text unless its length is exact, and some programs add bytes.
  let data = bytes;
  if (bytes.length > 84) {
    const exact = 84 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(80, true) * 50;
    if (exact > 84 && exact < bytes.length) data = bytes.slice(0, exact);
  }
  const geometry = new STLLoader().parse(data.slice().buffer);
  // Many programs write 0 0 0 for a face's direction, which would draw black; the corners say it better anyway.
  geometry.computeVertexNormals();
  return { object: new Mesh(geometry, plainMaterial(geometry)), up: 'z', unit: null, notes: [] };
}

function obj(bytes: Bytes): Parsed {
  const object = new OBJLoader().parse(new TextDecoder().decode(bytes));
  // Geometry only: its colours are in a .mtl, which is not read.
  object.traverse((o) => {
    if (o instanceof Mesh) o.material = plainMaterial(o.geometry as BufferGeometry);
  });
  return { object, up: 'y', unit: null, notes: [] };
}

/** 3MF Core Specification §3.4: the units a model may be in; millimeter when it says none. */
const UNITS_3MF: Record<string, string> = { micron: 'µm', millimeter: 'mm', centimeter: 'cm', inch: 'in', foot: 'ft', meter: 'm' };
const WHITE_PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==';

function threeMf(bytes: Bytes): Parsed {
  // The sizes its directory gives are looked at before anything is unpacked, so a small file can't fill the memory.
  let unpacked = 0;
  let pictures = false;
  let main: string | null = null;
  unzipSync(bytes, {
    filter: (f) => {
      unpacked += f.originalSize;
      pictures ||= /^3D\/Textures?\/./.test(f.name);
      if (/^3D\/[^/]*\.model$/.test(f.name)) main = f.name;
      return false;
    },
  });
  if (unpacked > MAX_UNPACKED_BYTES) throw tooMuch();
  // The loader keeps the unit to itself, so it is read from the start of the main part.
  const head = main ? unzipSync(bytes, { filter: (f) => f.name === main })[main] : undefined;
  const unit = /<(?:\w+:)?model\b[^>]*?\sunit\s*=\s*["']([a-z]+)["']/.exec(new TextDecoder().decode(head?.subarray(0, 16384)))?.[1] ?? 'millimeter';
  // Its pictures would load from blob: addresses, which the page's policy refuses; a white pixel stands in for each.
  const manager = new LoadingManager();
  manager.setURLModifier(() => WHITE_PIXEL);
  const object = new ThreeMFLoader(manager).parse(bytes.slice().buffer);
  object.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const { map, name } = o.material as { map?: Texture | null; name: string };
    // The loader's own material, for a part with no colour, is white and from the front only.
    if (!map && name !== Loader.DEFAULT_MATERIAL_NAME) return;
    map?.dispose();
    o.material = plainMaterial(o.geometry as BufferGeometry);
  });
  return { object, up: 'z', unit: UNITS_3MF[unit] ?? 'mm', notes: pictures ? ['The pictures on its surface are not shown.'] : [] };
}

// --- glTF ---------------------------------------------------------------------------------------------------------------

interface GltfJson {
  buffers?: { uri?: string; byteLength: number }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number }[];
  images?: { uri?: string; bufferView?: number; mimeType?: string; name?: string }[];
  textures?: { source?: number; sampler?: number; name?: string; extensions?: Record<string, { source?: number }> }[];
  samplers?: { magFilter?: number; minFilter?: number; wrapS?: number; wrapT?: number }[];
  nodes?: { name?: string }[];
  meshes?: { name?: string; primitives: { attributes?: Record<string, number>; material?: number; extensions?: Record<string, unknown> }[] }[];
  materials?: object[];
  extensionsRequired?: string[];
  extensionsUsed?: string[];
  asset?: { version?: string };
}

/** A GLB's two chunks (glTF 2.0 §4.4): its JSON, and its own buffer if it has one. */
function splitGlb(bytes: Bytes): { json: GltfJson; bin: Bytes | null } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) !== 2) throw new ModelProblem('This GLB file is of an old glTF version; Ledung shows glTF 2.0.');
  if (view.getUint32(8, true) > bytes.length) throw new Error('the file is shorter than its header says');
  let json: GltfJson | null = null;
  let bin: Bytes | null = null;
  for (let at = 12; at + 8 <= bytes.length;) {
    const length = view.getUint32(at, true);
    const type = view.getUint32(at + 4, true);
    if (at + 8 + length > bytes.length) throw new Error('a part of the file is cut short');
    const chunk = bytes.subarray(at + 8, at + 8 + length);
    if (type === 0x4e4f534a && !json) json = JSON.parse(new TextDecoder().decode(chunk)) as GltfJson;
    else if (type === 0x004e4942 && !bin) bin = chunk;
    at += 8 + length + ((4 - (length % 4)) % 4);
  }
  if (!json) throw new Error('the file has no JSON part');
  return { json, bin };
}

/** A data: address's bytes, decoded here: fetching one is against the page's policy. */
function dataUri(uri: string): Bytes {
  const comma = uri.indexOf(',');
  const body = uri.slice(comma + 1);
  if (!/;base64$/i.test(uri.slice(0, comma))) return new TextEncoder().encode(decodeURIComponent(body));
  const text = atob(decodeURIComponent(body));
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

/** The path a glTF's `uri` names from the model's folder: in that folder or one inside it, never a web address or outside. */
export function besidePath(uri: string): string {
  let wanted = uri;
  try {
    wanted = decodeURIComponent(uri);
  } catch {
    // Not encoded; use as is.
  }
  const parts = wanted.split('/').filter((p) => p !== '.');
  if (/^[a-z][a-z0-9+.-]*:/i.test(wanted) || /[\\?#]/.test(wanted) || parts.some((p) => p === '..' || !p)) {
    throw new ModelProblem(`This model needs ${wanted.slice(0, 200)}, which is not a file in the model's own folder, so it can't be shown.`);
  }
  return parts.join('/');
}

/** Extensions whose data only a WebAssembly decoder reads, which the page's policy doesn't run. */
const PACKED: Record<string, string> = {
  KHR_draco_mesh_compression: 'Draco compression', EXT_meshopt_compression: 'meshopt compression', KHR_meshopt_compression: 'meshopt compression', KHR_texture_basisu: 'Basis textures',
};

/**
 * The glTF as one GLB with everything inside: every buffer joined into one and every picture a part of it, whatever
 * the file had (a .bin or a picture beside it, a data: address). So the loader itself never fetches anything.
 */
export async function oneGlb(json: GltfJson, bin: Bytes | null, read: ReadPart): Promise<{ glb: ArrayBuffer; missing: number }> {
  const parts: Uint8Array[] = [];
  let length = 0;
  const add = (b: Uint8Array): number => {
    const at = length;
    const padded = Math.ceil(b.length / 4) * 4;
    if (length + padded > MAX_UNPACKED_BYTES) throw tooMuch();
    parts.push(b);
    if (padded > b.length) parts.push(new Uint8Array(padded - b.length));
    length += padded;
    return at;
  };
  const starts: number[] = [];
  for (const [i, b] of (json.buffers ?? []).entries()) {
    const bytes = b.uri === undefined ? (i === 0 ? bin : null) : /^data:/i.test(b.uri) ? dataUri(b.uri) : await read(besidePath(b.uri), 'buffer');
    if (!bytes || bytes.length < b.byteLength) throw new Error(`its data (buffer ${i}) is missing or cut short`);
    starts.push(add(bytes));
  }
  const views = (json.bufferViews ?? []).map((v) => {
    const start = starts[v.buffer];
    if (start === undefined) throw new Error('a part names data that is not there');
    return { ...v, buffer: 0, byteOffset: start + (v.byteOffset ?? 0) };
  });
  // A WebP or AVIF picture is named in an extension, which the browser decodes as it does the others; the plain one
  // beside it, when there is one, is a kind the image route sends too.
  const textures = json.textures?.map(({ extensions, ...t }) => ({ ...t, source: t.source ?? extensions?.EXT_texture_webp?.source ?? extensions?.EXT_texture_avif?.source }));
  const used = new Set(textures?.map((t) => t.source));
  let missing = 0;
  const images: GltfJson['images'] = [];
  for (const [i, img] of (json.images ?? []).entries()) {
    const { uri, ...rest } = img;
    if (uri === undefined || !used.has(i)) {
      images.push(rest);
      continue;
    }
    try {
      const bytes = /^data:/i.test(uri) ? dataUri(uri) : await read(besidePath(uri), 'image');
      views.push({ buffer: 0, byteOffset: add(bytes), byteLength: bytes.length });
      images.push({ ...rest, bufferView: views.length - 1 });
    } catch {
      // A model without one of its pictures is still worth seeing; the line under it says so.
      missing++;
      images.push(rest);
    }
  }
  // Draco a file can do without (it is refused before this when it can't): the loader stops at its name alone.
  const DRACO = 'KHR_draco_mesh_compression';
  const extensionsUsed = json.extensionsUsed?.filter((e) => e !== DRACO);
  // A part with no material looks as it does in the other formats; the loader's own is white metal from the front only.
  const materials = [...(json.materials ?? []), ...[PLAIN, '#ffffff'].map((c) => ({
    pbrMetallicRoughness: { baseColorFactor: [...new Color(c).toArray(), 1], metallicFactor: PLAIN_SURFACE.metalness, roughnessFactor: PLAIN_SURFACE.roughness }, doubleSided: true,
  }))];
  const plain = json.materials?.length ?? 0;
  const meshes = json.meshes?.map((m) => ({ ...m, primitives: m.primitives.map((p) => ({ ...p, material: p.material ?? (p.attributes?.COLOR_0 === undefined ? plain : plain + 1), extensions: p.extensions && Object.fromEntries(Object.entries(p.extensions).filter(([e]) => e !== DRACO)) })) }));
  const text = new TextEncoder().encode(JSON.stringify({ ...json, extensionsUsed, materials, meshes, buffers: length ? [{ byteLength: length }] : undefined, bufferViews: views.length ? views : undefined, images: images.length ? images : undefined, textures }));
  const textLength = Math.ceil(text.length / 4) * 4;
  const out = new Uint8Array(12 + 8 + textLength + (length ? 8 + length : 0));
  const view = new DataView(out.buffer);
  [0x46546c67, 2, out.length, textLength, 0x4e4f534a].forEach((n, i) => view.setUint32(i * 4, n, true));
  out.fill(0x20, 20, 20 + textLength);
  out.set(text, 20);
  if (length) {
    let at = 20 + textLength;
    view.setUint32(at, length, true);
    view.setUint32(at + 4, 0x004e4942, true);
    at += 8;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
  }
  return { glb: out.buffer, missing };
}

const FILTERS: Record<number, Texture['minFilter']> = {
  9728: NearestFilter, 9729: LinearFilter, 9984: NearestMipmapNearestFilter, 9985: LinearMipmapNearestFilter, 9986: NearestMipmapLinearFilter, 9987: LinearMipmapLinearFilter,
};
const WRAPS: Record<number, Texture['wrapS']> = { 33071: ClampToEdgeWrapping, 33648: MirroredRepeatWrapping, 10497: RepeatWrapping };

/** The loader's textures, decoded from their bytes; its own way goes through a blob: address, which the page's policy refuses. */
function texturesFromBytes(parser: GLTFParser, failed: () => void) {
  return {
    name: 'LEDUNG_textures',
    loadTexture(index: number): Promise<Texture> | null {
      const json = parser.json as GltfJson;
      const def = json.textures![index]!;
      const image = def.source === undefined ? undefined : json.images?.[def.source];
      // Counted already when it could not be read (oneGlb).
      if (image?.bufferView === undefined) return Promise.resolve(null as unknown as Texture);
      return (async () => {
        try {
          const bytes = (await parser.getDependency('bufferView', image.bufferView!)) as ArrayBuffer;
          const texture = new Texture(await createImageBitmap(new Blob([bytes], { type: image.mimeType ?? '' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }));
          const sampler = json.samplers?.[def.sampler ?? -1] ?? {};
          texture.flipY = false;
          texture.name = def.name ?? image.name ?? '';
          texture.magFilter = sampler.magFilter === 9728 ? NearestFilter : LinearFilter;
          texture.minFilter = FILTERS[sampler.minFilter ?? 9987] ?? LinearMipmapLinearFilter;
          texture.wrapS = WRAPS[sampler.wrapS ?? 10497] ?? RepeatWrapping;
          texture.wrapT = WRAPS[sampler.wrapT ?? 10497] ?? RepeatWrapping;
          texture.generateMipmaps = texture.minFilter !== NearestFilter && texture.minFilter !== LinearFilter;
          texture.needsUpdate = true;
          parser.associations.set(texture, { textures: index });
          return texture;
        } catch {
          failed();
          return null as unknown as Texture;
        }
      })();
    },
  };
}

async function gltf(bytes: Bytes, binary: boolean, read: ReadPart): Promise<Parsed> {
  const { json, bin } = binary ? splitGlb(bytes) : { json: JSON.parse(new TextDecoder().decode(bytes)) as GltfJson, bin: null };
  if (!json.asset?.version?.startsWith('2')) throw new ModelProblem('This file is not glTF 2.0, the version Ledung shows.');
  const packed = json.extensionsRequired?.find((e) => PACKED[e]);
  if (packed) throw new ModelProblem(`This model uses ${PACKED[packed]}, which Ledung can't unpack. Export it without compression to see it here.`);
  const { glb, missing } = await oneGlb(json, bin, read);
  let lost = missing;
  const loader = new GLTFLoader();
  loader.register((parser) => texturesFromBytes(parser, () => lost++));
  const loaded = await loader.parseAsync(glb, '');
  // Its own lamps would add to the viewer's and wash it out.
  const lamps: Object3D[] = [];
  const object = new Group().add(...loaded.scenes.slice(0, 1).map(() => loaded.scene));
  object.traverse((o) => {
    if ((o as { isLight?: boolean }).isLight) lamps.push(o);
  });
  for (const lamp of lamps) lamp.removeFromParent();
  // The names the file gives its parts (issue #800), not the loader's own, which are made up where it gives none.
  object.traverse((o) => {
    const from = loaded.parser.associations.get(o);
    o.name = json.nodes?.[from?.nodes ?? -1]?.name || json.meshes?.[from?.meshes ?? -1]?.name || '';
  });
  return { object, up: 'y', unit: 'm', notes: lost ? [lost === 1 ? 'One of its pictures could not be loaded.' : `${lost} of its pictures could not be loaded.`] : [] };
}

// --- Together ----------------------------------------------------------------------------------------------------------

/** Every triangle drawn, an instanced part's once per copy. */
export function countTriangles(object: Object3D): number {
  let count = 0;
  object.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const g = o.geometry as BufferGeometry;
    const corners = g.index ? g.index.count : g.getAttribute('position')?.count ?? 0;
    count += Math.floor(corners / 3) * ((o as InstancedMesh).isInstancedMesh ? (o as InstancedMesh).count : 1);
  });
  return count;
}

/** The model in `bytes`, by its path's extension. Throws a ModelProblem with the sentence to show, whatever went wrong. */
export async function loadModel(path: string, bytes: Bytes, read: ReadPart): Promise<LoadedModel> {
  const ext = /\.([a-z0-9]+)$/i.exec(path.replace(/[?#].*$/, ''))?.[1]?.toLowerCase() ?? '';
  let parsed: Parsed;
  try {
    parsed = ext === 'stl' ? stl(bytes) : ext === 'obj' ? obj(bytes) : ext === '3mf' ? threeMf(bytes) : await gltf(bytes, ext === 'glb', read);
  } catch (e) {
    if (e instanceof ModelProblem) throw e;
    console.warn('3D model:', e);
    throw new ModelProblem(`This ${NAMES[ext] ?? '3D'} file can't be shown: it is damaged or cut short.`);
  }
  parsed.object.updateMatrixWorld(true);
  const box = new Box3().setFromObject(parsed.object, true);
  if (box.isEmpty()) throw new ModelProblem(`This ${NAMES[ext] ?? '3D'} file has nothing in it to show.`);
  const size = box.getSize(new Vector3()).toArray();
  if (!size.every(Number.isFinite)) throw new ModelProblem(`This ${NAMES[ext] ?? '3D'} file can't be shown: some of its points are not numbers.`);
  return { ...parsed, size, triangles: countTriangles(parsed.object) };
}

const number = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: n >= 100 ? 0 : n >= 1 ? 1 : 3 });

/** "42 × 30 × 12 mm": a small model in metres (glTF) in millimetres; no unit when the file gives none. */
export function sizeWords(size: readonly number[], unit: string | null): string {
  const small = unit === 'm' && Math.max(...size) < 1;
  return `${size.map((n) => number(small ? n * 1000 : n)).join(' × ')}${unit ? ` ${small ? 'mm' : unit}` : ''}`;
}

/** The ground grid's square for a model `across` wide: 1, 2 or 5 times a power of ten, about ten to the model. */
export function gridStep(across: number): number {
  const power = 10 ** Math.floor(Math.log10(across / 10));
  const times = across / 10 / power;
  return power * (times < 1.5 ? 1 : times < 3.5 ? 2 : times < 7.5 ? 5 : 10);
}
