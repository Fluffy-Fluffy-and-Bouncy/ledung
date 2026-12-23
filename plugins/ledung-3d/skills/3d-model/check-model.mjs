// Measures an exported 3D model (.3mf or .stl) from the file itself, for the "3d-model" skill (issue #799): each part's
// size in millimetres, whether it is a closed solid, and the material along a line, which is how a wall is measured.
// Plain Node, nothing to install. Exit code 0: every part is closed; 1: one is not, or the file can't be read.
//
//   node check-model.mjs box.3mf
//   node check-model.mjs box.3mf --along x y=20 z=10      (repeat --along for more lines)
import fs from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

const AXES = ['x', 'y', 'z'];
/** 3MF Core Specification §3.4: a model's unit, in millimetres. */
const UNITS = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
const mm = (n) => String(Number(n.toFixed(3)) || 0);

/** The files of a zip whose names match, by its central directory. OpenSCAD writes zip64, so its long fields are read too. */
function unzip(bytes, wanted) {
  const FULL = 0xffffffff;
  const long = (at) => Number(bytes.readBigUInt64LE(at));
  let end = bytes.length - 22;
  while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('it is not a 3MF file (no zip directory)');
  let count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  if (count === 0xffff || at === FULL) {
    const end64 = long(end - 20 + 8);
    count = long(end64 + 32);
    at = long(end64 + 48);
  }
  const out = [];
  for (; count > 0; count--) {
    const [nameLength, extraLength, noteLength] = [28, 30, 32].map((o) => bytes.readUInt16LE(at + o));
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    if (wanted.test(name)) {
      // Unpacked size, packed size, place: each is in the zip64 extra field, in this order, when it is all ones here.
      const fields = [24, 20, 42].map((o) => bytes.readUInt32LE(at + o));
      const extraEnd = at + 46 + nameLength + extraLength;
      for (let e = at + 46 + nameLength; e + 4 <= extraEnd; e += 4 + bytes.readUInt16LE(e + 2)) {
        if (bytes.readUInt16LE(e) !== 1) continue;
        let from = e + 4;
        for (const [i, n] of fields.entries()) {
          if (n !== FULL) continue;
          fields[i] = long(from);
          from += 8;
        }
      }
      const [, packed, local] = fields;
      const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
      const data = bytes.subarray(start, start + packed);
      out.push((bytes.readUInt16LE(at + 10) === 0 ? data : inflateRawSync(data)).toString('utf8'));
    }
    at += 46 + nameLength + extraLength + noteLength;
  }
  return out;
}

const attribute = (tag, name) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(tag)?.[1];
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
/** A point through a 3MF transform (§3.3: a row vector times a 4 × 3 matrix). */
const place = (p, m) => [0, 1, 2].map((c) => p[0] * m[c] + p[1] * m[3 + c] + p[2] * m[6 + c] + m[9 + c]);
const transformOf = (tag) => attribute(tag, 'transform')?.trim().split(/\s+/).map(Number) ?? IDENTITY;

function read3mf(bytes) {
  const [xml] = unzip(bytes, /^3D\/[^/]*\.model$/i);
  if (!xml) throw new Error('it has no 3D model part');
  const scale = UNITS[attribute(/<(?:\w+:)?model\b[^>]*>/.exec(xml)?.[0] ?? '', 'unit') ?? 'millimeter'] ?? 1;
  const objects = new Map();
  for (const [, tag, body] of xml.matchAll(/<(?:\w+:)?object\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?object>/g)) {
    const points = [...body.matchAll(/<(?:\w+:)?vertex\b[^>]*>/g)].map(([v]) => AXES.map((a) => Number(attribute(v, a)) * scale));
    const triangles = [...body.matchAll(/<(?:\w+:)?triangle\b[^>]*>/g)].map(([t]) => ['v1', 'v2', 'v3'].map((a) => points[Number(attribute(t, a))]));
    const components = [...body.matchAll(/<(?:\w+:)?component\b[^>]*>/g)].map(([c]) => ({ id: attribute(c, 'objectid'), transform: transformOf(c) }));
    objects.set(attribute(tag, 'id'), { triangles, components });
  }
  const build = (id, depth = 0) => {
    const o = objects.get(id);
    if (!o || depth > 20) throw new Error(`it names a part (${id}) that is not in the file`);
    return [...o.triangles, ...o.components.flatMap((c) => moved(build(c.id, depth + 1), c.transform))];
  };
  const moved = (triangles, m) => {
    const t = m.map((n, i) => (i > 8 ? n * scale : n));
    return triangles.map((corners) => corners.map((p) => place(p, t)));
  };
  return [...xml.matchAll(/<(?:\w+:)?item\b[^>]*>/g)].map(([item]) => moved(build(attribute(item, 'objectid')), transformOf(item)));
}

function readStl(bytes) {
  const count = bytes.length >= 84 ? bytes.readUInt32LE(80) : 0;
  if (count && bytes.length >= 84 + count * 50 && !(bytes.toString('latin1', 0, 5) === 'solid' && bytes.length !== 84 + count * 50)) {
    return [Array.from({ length: count }, (_, t) => [0, 1, 2].map((c) => [0, 1, 2].map((a) => bytes.readFloatLE(84 + t * 50 + 12 + c * 12 + a * 4))))];
  }
  const points = [...bytes.toString('latin1').matchAll(/\bvertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].map((m) => m.slice(1, 4).map(Number));
  return [Array.from({ length: Math.floor(points.length / 3) }, (_, t) => points.slice(t * 3, t * 3 + 3))];
}

function bounds(triangles) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const corners of triangles) {
    for (const p of corners) {
      for (let a = 0; a < 3; a++) {
        low[a] = Math.min(low[a], p[a]);
        high[a] = Math.max(high[a], p[a]);
      }
    }
  }
  return { low, high };
}

/** The edges with no triangle on their other side: none in a closed solid whose faces all point out. */
function openEdges(triangles) {
  const ways = new Map();
  for (const corners of triangles) {
    const keys = corners.map((p) => p.map((n) => n.toFixed(5).replace(/^-(0\.0+)$/, '$1')).join(' '));
    // A triangle with two corners in one place has no area and closes nothing.
    if (new Set(keys).size < 3) continue;
    for (let i = 0; i < 3; i++) {
      const [from, to] = [keys[i], keys[(i + 1) % 3]];
      const [key, way] = from < to ? [`${from}|${to}`, 1] : [`${to}|${from}`, -1];
      ways.set(key, (ways.get(key) ?? 0) + way);
    }
  }
  return [...ways.values()].filter((n) => n !== 0).length;
}

const volume = (triangles) => triangles.reduce((sum, [a, b, c]) => sum
  + (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6, 0);

/** Where a line along `axis` is inside the solid, as [from, to] pairs. `at`: its place on the other two axes. */
function material(triangles, axis, at) {
  const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
  // A hair to the side, so the line never runs exactly through an edge two triangles share and counts it twice.
  const [pu, pv] = [at[u] + 1.37e-6, at[v] + 2.11e-6];
  const hits = [];
  for (const [a, b, c] of triangles) {
    const area = (b[u] - a[u]) * (c[v] - a[v]) - (b[v] - a[v]) * (c[u] - a[u]);
    if (area === 0) continue;
    const wb = ((pu - a[u]) * (c[v] - a[v]) - (pv - a[v]) * (c[u] - a[u])) / area;
    const wc = ((b[u] - a[u]) * (pv - a[v]) - (b[v] - a[v]) * (pu - a[u])) / area;
    if (wb < 0 || wc < 0 || wb + wc > 1) continue;
    // A face pointing back along the line is where it goes in.
    hits.push({ where: a[axis] + wb * (b[axis] - a[axis]) + wc * (c[axis] - a[axis]), step: area < 0 ? 1 : -1 });
  }
  hits.sort((x, y) => x.where - y.where || y.step - x.step);
  const out = [];
  let depth = 0;
  let from = 0;
  for (const { where, step } of hits) {
    if (depth <= 0 && depth + step > 0) from = where;
    if (depth > 0 && depth + step <= 0 && where - from > 1e-6) out.push([from, where]);
    depth += step;
  }
  return out;
}

const USAGE = 'Usage: node check-model.mjs <file.3mf or .stl> [--along x y=<mm> z=<mm>] ...';

function main(args) {
  const [file, ...rest] = args;
  if (!file || file.startsWith('-')) throw new Error(USAGE);
  const lines = [];
  while (rest.length) {
    const [flag, axis, ...places] = rest.splice(0, 4);
    const at = [NaN, NaN, NaN];
    for (const p of places) {
      const [, name, value] = /^([xyz])=(-?[\d.]+)$/.exec(p) ?? [];
      if (name) at[AXES.indexOf(name)] = Number(value);
    }
    const a = AXES.indexOf(axis);
    if (flag !== '--along' || a < 0 || at.some((n, i) => (i === a) !== Number.isNaN(n))) throw new Error(USAGE);
    lines.push({ axis: a, at });
  }
  const kind = path.extname(file).toLowerCase();
  if (kind !== '.3mf' && kind !== '.stl') throw new Error('It reads .3mf and .stl files.');
  const bytes = fs.readFileSync(file);
  const parts = (kind === '.3mf' ? read3mf(bytes) : readStl(bytes)).filter((t) => t.length);
  if (!parts.length) throw new Error(`${file} has nothing in it.`);
  if (parts.some((t) => t.some((c) => c.some((p) => !p || !p.every(Number.isFinite))))) throw new Error(`${file} is damaged: some of its points are missing.`);
  const size = ({ low, high }) => high.map((h, a) => mm(h - low[a])).join(' × ');
  const all = bounds(parts.flat());
  console.log(`${file}: ${size(all)} mm (x × y × z), ${parts.length === 1 ? '1 part' : `${parts.length} parts`}${kind === '.stl' ? ', read as mm: STL names no unit' : ''}`);
  let good = true;
  for (const [i, triangles] of parts.entries()) {
    const box = bounds(triangles);
    const open = openEdges(triangles);
    const inside = volume(triangles);
    const state = open ? `NOT CLOSED: ${open} open edges` : inside <= 0 ? 'NOT A SOLID: its faces point inwards' : `closed, ${mm(inside / 1000)} cm³`;
    good &&= !open && inside > 0;
    console.log(`  part ${i + 1}: ${size(box)} mm, from ${box.low.map(mm).join(', ')} to ${box.high.map(mm).join(', ')}; ${state}`);
    for (const { axis, at } of lines) {
      const where = AXES.filter((_, a) => a !== axis).map((name) => `${name}=${mm(at[AXES.indexOf(name)])}`).join(' ');
      const found = material(triangles, axis, at).map(([from, to]) => `${mm(to - from)} mm (${mm(from)} to ${mm(to)})`);
      console.log(`    along ${AXES[axis]} at ${where}: ${found.join(', ') || 'no material'}`);
    }
  }
  return good ? 0 : 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
