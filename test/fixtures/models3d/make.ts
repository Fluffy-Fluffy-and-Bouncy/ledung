// Makes the 3D model fixtures beside it (issue #545): node test/fixtures/models3d/make.ts. All of them are made here,
// from nothing else, so their sizes and triangle counts follow from the numbers below.
import fs from 'node:fs';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { zipSync } from 'three/addons/libs/fflate.module.js';

type P3 = [number, number, number];
export interface MeshData { points: P3[]; faces: P3[] }
const here = import.meta.dirname;

/** A closed ring of outlines: each layer an outer and an inner loop of n points; 8 triangles per point. */
function plate(outer: [number, number][], hole: number, z0: number, z1: number): MeshData {
  const n = outer.length;
  const points: P3[] = [];
  for (const z of [z0, z1]) {
    for (const [x, y] of outer) points.push([x, y, z]);
    for (const [x, y] of outer) {
      const a = Math.atan2(y, x);
      points.push([hole * Math.cos(a), hole * Math.sin(a), z]);
    }
  }
  const faces: P3[] = [];
  const quad = (a: number, b: number, c: number, d: number) => faces.push([a, b, c], [a, c, d]);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    quad(i, j, 2 * n + j, 2 * n + i); // outside wall
    quad(n + j, n + i, 3 * n + i, 3 * n + j); // the hole's wall
    quad(2 * n + i, 2 * n + j, 3 * n + j, 3 * n + i); // top
    quad(j, i, n + i, n + j); // underside
  }
  return { points, faces };
}

/** A gear's outline: four points a tooth, `tip` from the middle at its widest. */
function gear(teeth: number, tip: number, root: number): [number, number][] {
  return Array.from({ length: teeth * 4 }, (_, i) => {
    const a = ((i - 1.5) / (teeth * 4)) * 2 * Math.PI;
    const r = i % 4 === 1 || i % 4 === 2 ? tip : root;
    return [r * Math.cos(a), r * Math.sin(a)];
  });
}
const circle = (n: number, r: number): [number, number][] => Array.from({ length: n }, (_, i) => [r * Math.cos((i / n) * 2 * Math.PI), r * Math.sin((i / n) * 2 * Math.PI)]);

function normal(a: P3, b: P3, c: P3): P3 {
  const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n: P3 = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const l = Math.hypot(...n) || 1;
  return [n[0] / l, n[1] / l, n[2] / l];
}

function binaryStl(m: MeshData): Buffer {
  const out = Buffer.alloc(84 + m.faces.length * 50);
  out.write('made for Ledung\'s tests', 0, 'latin1');
  out.writeUInt32LE(m.faces.length, 80);
  m.faces.forEach((f, i) => {
    const [a, b, c] = f.map((k) => m.points[k]!) as [P3, P3, P3];
    [normal(a, b, c), a, b, c].flat().forEach((v, k) => out.writeFloatLE(v, 84 + i * 50 + k * 4));
  });
  return out;
}

const CUBE: MeshData = {
  points: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
  faces: [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]],
};

function asciiStl(m: MeshData, scale: number): string {
  const s = (p: P3) => p.map((v) => v * scale).join(' ');
  return `solid cube\n${m.faces.map((f) => {
    const [a, b, c] = f.map((k) => m.points[k]!) as [P3, P3, P3];
    return `facet normal ${normal(a, b, c).join(' ')}\nouter loop\nvertex ${s(a)}\nvertex ${s(b)}\nvertex ${s(c)}\nendloop\nendfacet`;
  }).join('\n')}\nendsolid cube\n`;
}

/** A vase: a profile turned about the up axis, in OBJ's quads. */
function vaseObj(): string {
  const profile: [number, number][] = [[0.01, 0], [12, 0], [17, 8], [19, 18], [15, 30], [9, 40], [8, 46], [12, 52], [11, 52], [7, 46], [8, 40], [14, 30], [18, 18], [16, 8], [11, 1.5], [0.01, 1.5]];
  const n = 32;
  const lines = ['# made for Ledung\'s tests', 'o vase'];
  for (const [r, y] of profile) for (const [x, z] of circle(n, r)) lines.push(`v ${x.toFixed(3)} ${y} ${z.toFixed(3)}`);
  for (let p = 0; p + 1 < profile.length; p++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      lines.push(`f ${p * n + i + 1} ${(p + 1) * n + i + 1} ${(p + 1) * n + j + 1} ${p * n + j + 1}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Two gears of their own colour, each placed by the build, in one 3MF. */
function gears3mf(): Uint8Array {
  const object = (id: number, colour: number, m: MeshData) => `<object id="${id}" type="model" pid="1" pindex="${colour}"><mesh><vertices>${m.points.map((p) => `<vertex x="${p[0].toFixed(3)}" y="${p[1].toFixed(3)}" z="${p[2]}"/>`).join('')}</vertices><triangles>${m.faces.map((f) => `<triangle v1="${f[0]}" v2="${f[1]}" v3="${f[2]}"/>`).join('')}</triangles></mesh></object>`;
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><basematerials id="1"><base name="orange" displaycolor="#E8833A"/><base name="teal" displaycolor="#2FA39A"/></basematerials>${object(2, 0, plate(gear(16, 20, 17), 5, 0, 6))}${object(3, 1, plate(gear(8, 11, 8), 3, 0, 9))}</resources><build><item objectid="2"/><item objectid="3" transform="1 0 0 0 1 0 0 0 1 29 0 0"/></build></model>`;
  const text = (s: string): Uint8Array => new TextEncoder().encode(s);
  return zipSync({
    '[Content_Types].xml': text('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'),
    '_rels/.rels': text('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    '3D/3dmodel.model': text(model),
  }, { mtime: '2026-12-22T12:00:00Z' });
}

/** A checked PNG, 16 × 16 in 4-pixel squares. */
function checksPng(): Buffer {
  const rows = Buffer.concat(Array.from({ length: 16 }, (_, y) => Buffer.from([0, ...Array.from({ length: 16 }, (_, x) => ((x >> 2) + (y >> 2)) % 2 ? [240, 236, 220] : [190, 60, 50]).flat()])));
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.from([0, 0, 0, 16, 0, 0, 0, 16, 8, 2, 0, 0, 0]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** A 6 cm checked box and a metal ring standing on it: two objects, one with a picture, in metres and Y up as glTF is. */
function boxAndRing(): { json: Record<string, unknown>; bin: Buffer; png: Buffer } {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  const h = 0.03;
  for (const [n, u, v] of [[[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [1, 0, 0], [0, 0, -1]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]]] as [P3, P3, P3][]) {
    const at = pos.length / 3;
    for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      pos.push(...n.map((c, k) => (c + u[k]! * s + v[k]! * t) * h));
      nor.push(...n);
      uv.push((s + 1) / 2, (1 - t) / 2);
    }
    idx.push(at, at + 1, at + 2, at, at + 2, at + 3);
  }
  const rp: number[] = [], rn: number[] = [], ri: number[] = [];
  const [a, b, R, r] = [24, 12, 0.02, 0.006];
  for (let i = 0; i < a; i++) {
    for (let j = 0; j < b; j++) {
      const p = (i / a) * 2 * Math.PI, q = (j / b) * 2 * Math.PI;
      const n: P3 = [Math.cos(q) * Math.cos(p), Math.cos(q) * Math.sin(p), Math.sin(q)];
      rp.push(R * Math.cos(p) + r * n[0], R * Math.sin(p) + r * n[1], r * n[2]);
      rn.push(...n);
      const [i2, j2] = [((i + 1) % a) * b, (j + 1) % b];
      ri.push(i * b + j, i2 + j, i2 + j2, i * b + j, i2 + j2, i * b + j2);
    }
  }
  const pieces: Buffer[] = [];
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  let at = 0;
  const add = (values: number[], type: 'VEC3' | 'VEC2' | 'SCALAR') => {
    const data = type === 'SCALAR' ? Buffer.from(new Uint16Array(values).buffer) : Buffer.from(new Float32Array(values).buffer);
    const width = { VEC3: 3, VEC2: 2, SCALAR: 1 }[type];
    bufferViews.push({ buffer: 0, byteOffset: at, byteLength: data.length });
    const col = (k: number) => values.filter((_, i) => i % width === k);
    accessors.push({ bufferView: bufferViews.length - 1, componentType: type === 'SCALAR' ? 5123 : 5126, count: values.length / width, type, ...(type === 'VEC3' ? { min: [0, 1, 2].map((k) => Math.fround(Math.min(...col(k)))), max: [0, 1, 2].map((k) => Math.fround(Math.max(...col(k)))) } : {}) });
    pieces.push(data, Buffer.alloc((4 - (data.length % 4)) % 4));
    at += data.length + ((4 - (data.length % 4)) % 4);
    return accessors.length - 1;
  };
  const box = { attributes: { POSITION: add(pos, 'VEC3'), NORMAL: add(nor, 'VEC3'), TEXCOORD_0: add(uv, 'VEC2') }, indices: add(idx, 'SCALAR'), material: 0 };
  const ring = { attributes: { POSITION: add(rp, 'VEC3'), NORMAL: add(rn, 'VEC3') }, indices: add(ri, 'SCALAR'), material: 1 };
  const bin = Buffer.concat(pieces);
  const json = {
    asset: { version: '2.0', generator: 'Ledung\'s tests' }, scene: 0, scenes: [{ nodes: [0, 1] }],
    nodes: [{ name: 'box', mesh: 0, translation: [0, h, 0] }, { name: 'ring', mesh: 1, translation: [0, 2 * h + R + r, 0] }],
    meshes: [{ primitives: [box] }, { primitives: [ring] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.8 } }, { pbrMetallicRoughness: { baseColorFactor: [0.95, 0.75, 0.35, 1], metallicFactor: 1, roughnessFactor: 0.25 } }],
    samplers: [{ magFilter: 9728 }], textures: [{ source: 0, sampler: 0 }], accessors, bufferViews,
  };
  return { json, bin, png: checksPng() };
}

function files(): Record<string, Uint8Array | string> {
  const { json, bin, png } = boxAndRing();
  const views = [...(json.bufferViews as object[]), { buffer: 0, byteOffset: bin.length, byteLength: png.length }];
  const data = Buffer.concat([bin, png, Buffer.alloc((4 - (png.length % 4)) % 4)]);
  let text = Buffer.from(JSON.stringify({ ...json, buffers: [{ byteLength: data.length }], bufferViews: views, images: [{ bufferView: views.length - 1, mimeType: 'image/png' }] }));
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const u32 = (...n: number[]) => Buffer.from(new Uint32Array(n).buffer);
  return {
    'gear.stl': binaryStl(plate(gear(16, 20, 17), 5, 0, 6)),
    'cube-ascii.stl': asciiStl(CUBE, 10),
    'vase.obj': vaseObj(),
    'gears.3mf': gears3mf(),
    'box-ring.glb': Buffer.concat([u32(0x46546c67, 2, 28 + text.length + data.length, text.length, 0x4e4f534a), text, u32(data.length, 0x004e4942), data]),
    'box-ring.gltf': `${JSON.stringify({ ...json, buffers: [{ uri: 'box-ring.bin', byteLength: bin.length }], images: [{ uri: 'textures/checks.png' }] }, null, 1)}\n`,
    'box-ring.bin': bin,
    'textures/checks.png': png,
  };
}

for (const [name, bytes] of Object.entries(files())) {
  fs.mkdirSync(path.dirname(path.join(here, name)), { recursive: true });
  fs.writeFileSync(path.join(here, name), bytes);
}
