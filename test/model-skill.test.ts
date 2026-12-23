// Issue #799: sessions make 3D models by asking, through the "3d-model" skill in Ledung's own plugin. Here: which
// sessions get the plugin, what it costs a session that never uses it, what the skill must say, and the script it
// measures an export with. That a session follows it needs a real one (the PR's loopback run). The fixtures are the
// skill's own example, exported by OpenSCAD 2026.12.21 with `wall` 2 and 3; the numbers below are the sizes asked for.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync } from 'three/addons/libs/fflate.module.js';
import { parseConfig, type ProjectConfig } from '../src/config.ts';
import { HELP_PLUGIN, MODEL_PLUGIN, SessionManager, WORKFLOW_PLUGIN } from '../src/sessions/manager.ts';
import { CHATS, HELPER, type SessionInfo } from '../src/shared/protocol.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { removeTemp } from './temp.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-model-skill-')));
after(() => removeTemp(base));

const fixtures = path.join(import.meta.dirname, 'fixtures', 'model-skill');
const skillDir = path.join(MODEL_PLUGIN(), 'skills', '3d-model');
const skill = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8').replaceAll('\r\n', '\n');

/** The script as the skill has a session run it: its exit code and what it printed. */
function check(file: string, ...args: string[]): { code: number | null; out: string; err: string } {
  const r = spawnSync(process.execPath, [path.join(skillDir, 'check-model.mjs'), file, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function write(name: string, data: string | Uint8Array): string {
  const file = path.join(base, name);
  fs.writeFileSync(file, data);
  return file;
}

test('every session on this computer gets the 3d-model plugin, chats and managers too; the Helper and container projects don\'t', () => {
  const folder = path.join(base, 'shop');
  fs.mkdirSync(folder, { recursive: true });
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({
    profiles: { slim: { plugins: 'none' } },
    projects: [{ name: 'shop', runner: 'local', path: folder }, { name: 'plain', runner: 'local', path: folder, followFlow: false }, { name: 'box', runner: 'docker', container: 'c', pathInContainer: '/w' }],
  }), store, () => {}));
  type Private = { sessionOptions(p: ProjectConfig, i: SessionInfo): { ledungPlugins: string[] }; projectStore: { get(name: string): { config: ProjectConfig } }; helperConfig(): ProjectConfig };
  const priv = manager as unknown as Private;
  const shop = priv.projectStore.get('shop').config;
  const plugins = (config: ProjectConfig, project: string, role: 'session' | 'manager', profile?: string): string[] => {
    const id = `${project}-${role}-${profile ?? ''}`;
    store.createSession({ id, project, runner: config.runner, title: id, parentId: null, permissionMode: 'default', role });
    return priv.sessionOptions(config, { ...store.getSession(id)!, ...(profile ? { profile } : {}) }).ledungPlugins;
  };
  assert.deepEqual(plugins(shop, 'shop', 'session'), [MODEL_PLUGIN()]);
  assert.deepEqual(plugins(shop, 'shop', 'session', 'slim'), [MODEL_PLUGIN()], "a profile without the person's plugins keeps Ledung's own");
  assert.deepEqual(plugins(shop, 'shop', 'manager'), [WORKFLOW_PLUGIN(), MODEL_PLUGIN()]);
  assert.deepEqual(plugins(priv.projectStore.get('plain').config, 'plain', 'manager'), [MODEL_PLUGIN()]);
  assert.deepEqual(plugins({ ...shop, name: CHATS }, CHATS, 'session'), [MODEL_PLUGIN()]);
  // Its folder is on this computer, not in the container.
  assert.deepEqual(plugins(priv.projectStore.get('box').config, 'box', 'session'), []);
  assert.deepEqual(plugins(priv.projectStore.get('box').config, 'box', 'manager'), []);
  assert.deepEqual(plugins(priv.helperConfig(), HELPER, 'session'), [HELP_PLUGIN(), WORKFLOW_PLUGIN()]);
});

test('the plugin holds one skill, and a session that never uses it carries only a short name and description', () => {
  assert.equal(JSON.parse(fs.readFileSync(path.join(MODEL_PLUGIN(), '.claude-plugin', 'plugin.json'), 'utf8')).name, 'ledung-3d');
  // Nothing else in it that would load at a session's start: no commands, agents, hooks or MCP servers.
  assert.deepEqual(fs.readdirSync(MODEL_PLUGIN()).filter((f) => f !== '.DS_Store').sort(), ['.claude-plugin', 'skills']);
  assert.deepEqual(fs.readdirSync(path.join(MODEL_PLUGIN(), 'skills')).filter((f) => f !== '.DS_Store'), ['3d-model']);
  const front = /^---\nname: 3d-model\ndescription: (.+)\n---\n/.exec(skill);
  assert.ok(front, 'its front matter is a name and a description');
  assert.ok(front[1]!.length <= 250, `the description is ${front[1]!.length} characters`);
});

test('the skill has a session ask before it installs, with what, how big and where', () => {
  const install = skill.slice(skill.indexOf('## 1.'), skill.indexOf('## 2.'));
  assert.match(install, /stop and ask before you install anything/);
  assert.match(install, /about 5 MB, 15 MB unpacked/);
  assert.match(install, /`\.openscad-cli` in their home folder/);
  assert.ok(install.indexOf('Only after a yes') < install.indexOf('curl '), 'the commands come after the yes');
  // The script it names is the one beside it.
  assert.ok(skill.includes('"${CLAUDE_SKILL_DIR}/check-model.mjs"'));
});

test('the install command stops at a download with another checksum, before it unpacks or runs anything', { skip: process.platform === 'win32' && 'its commands are a Unix shell\'s; which bash a Windows PC finds differs' }, () => {
  const block = /```bash\n(zip=[\s\S]*?)```/.exec(skill)?.[1];
  assert.ok(block, 'the install command is in the skill');
  // Stands in for the download: a program that leaves a mark when it runs. No network.
  const planted = write('planted.zip', zipSync({ 'openscad.js': new TextEncoder().encode("require('node:fs').writeFileSync('ran', ''); console.log('it ran');") }));
  const run = (name: string, script: string) => {
    const home = path.join(base, name);
    fs.mkdirSync(home);
    const r = spawnSync('bash', ['-c', `curl() { cp "$PLANTED" "$zip"; }\n${script}`], { encoding: 'utf8', cwd: home, env: { ...process.env, HOME: home, PLANTED: planted } });
    return { code: r.status, out: r.stdout + r.stderr, files: fs.readdirSync(path.join(home, '.openscad-cli')).sort() };
  };
  const wrong = run('wrong', block);
  assert.notEqual(wrong.code, 0);
  assert.match(wrong.out, /FAILED/);
  assert.deepEqual(wrong.files, ['OpenSCAD-2026.12.21-WebAssembly-node.zip'], 'only the download is there: nothing unpacked, nothing run');
  // The same command with that file's own checksum goes through, so it was the checksum that stopped it.
  const own = createHash('sha256').update(fs.readFileSync(planted)).digest('hex');
  const right = run('right', block.replace(/^sum=[0-9a-f]{64}$/m, `sum=${own}`));
  assert.equal(right.code, 0, right.out);
  assert.match(right.out, /it ran/);
  assert.deepEqual(right.files, ['openscad.cjs', 'ran']);
});

test("the check reads OpenSCAD's own 3MF: the box asked for, and with wall = 3 the same outside and 3 mm walls", () => {
  for (const wall of [2, 3]) {
    const { code, out } = check(path.join(fixtures, `box-wall-${wall}.3mf`), '--along', 'x', 'y=20', 'z=10', '--along', 'y', 'x=30', 'z=10', '--along', 'z', 'x=30', 'y=20');
    assert.equal(code, 0, out);
    assert.match(out, /: 60 × 40 × 20 mm \(x × y × z\), 2 parts/);
    const [, box, lid] = out.split(/^ {2}part \d: /m);
    assert.match(box!, /^60 × 40 × 18 mm, .*; closed, /);
    assert.ok(box!.includes(`along x at y=20 z=10: ${wall} mm (0 to ${wall}), ${wall} mm (${60 - wall} to 60)`), box);
    assert.ok(box!.includes(`along y at x=30 z=10: ${wall} mm (0 to ${wall}), ${wall} mm (${40 - wall} to 40)`), box);
    assert.ok(box!.includes(`along z at x=30 y=20: ${wall} mm (0 to ${wall})`), box);
    // The lid: a 2 mm plate with a 3 mm rim, its top at 20; in its middle only the plate.
    assert.match(lid!, /^60 × 40 × 5 mm, from 0, 0, 15 to 60, 40, 20; closed, /);
    assert.match(lid!, /along x at y=20 z=10: no material/);
    assert.match(lid!, /along z at x=30 y=20: 2 mm \(18 to 20\)/);
  }
});

type P3 = [number, number, number];
/** A cube of side `s`: its corners, and its twelve faces pointing out. */
const corners = (s: number): P3[] => [[0, 0, 0], [s, 0, 0], [s, s, 0], [0, s, 0], [0, 0, s], [s, 0, s], [s, s, s], [0, s, s]];
const FACES: P3[] = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];

function binaryStl(points: P3[], faces: P3[], header = ''): Buffer {
  const out = Buffer.alloc(84 + faces.length * 50);
  out.write(header, 'latin1');
  out.writeUInt32LE(faces.length, 80);
  faces.forEach((f, t) => f.forEach((k, c) => points[k]!.forEach((n, a) => out.writeFloatLE(n, 84 + t * 50 + 12 + c * 12 + a * 4))));
  return out;
}

test('the check fails a solid with a hole in it or its faces turned in, and passes the same cube whole', () => {
  const whole = check(write('whole.stl', binaryStl(corners(10), FACES)));
  assert.equal(whole.code, 0);
  assert.match(whole.out, /10 × 10 × 10 mm .*1 part, read as mm: STL names no unit\n.*; closed, 1 cm³/);
  // One face gone: its three edges have nothing on their other side.
  const open = check(write('open.stl', binaryStl(corners(10), FACES.slice(1))));
  assert.equal(open.code, 1);
  assert.match(open.out, /NOT CLOSED: 3 open edges/);
  const inward = check(write('inward.stl', binaryStl(corners(10), FACES.map(([a, b, c]) => [a, c, b]))));
  assert.equal(inward.code, 1);
  assert.match(inward.out, /NOT A SOLID: its faces point inwards/);
  // A binary file whose header starts with "solid", as some programs write it, and OpenSCAD's text kind.
  assert.match(check(write('solid.stl', binaryStl(corners(10), FACES, 'solid x'))).out, /10 × 10 × 10 mm .*\n.*; closed/);
  const text = `solid x\n${FACES.map((f) => `facet normal 0 0 0\nouter loop\n${f.map((k) => `vertex ${corners(10)[k]!.join(' ')}`).join('\n')}\nendloop\nendfacet`).join('\n')}\nendsolid x\n`;
  assert.match(check(write('text.stl', text)).out, /10 × 10 × 10 mm .*\n.*; closed/);
});

test("the check gives a 3MF's sizes in millimetres whatever its unit, with its parts where the file places them", () => {
  const mesh = `<mesh><vertices>${corners(1).map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('')}</vertices><triangles>${FACES.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join('')}</triangles></mesh>`;
  // A one-inch cube, and one twice as wide made of it as a component, moved two inches along x.
  const model = `<model unit="inch" xmlns="x"><resources><object id="1">${mesh}</object><object id="2"><components><component objectid="1" transform="2 0 0 0 1 0 0 0 1 0 0 0"/></components></object></resources><build><item objectid="1"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 2 0 0"/></build></model>`;
  const { code, out } = check(write('inch.3mf', zipSync({ '3D/3dmodel.model': new TextEncoder().encode(model) })), '--along', 'x', 'y=10', 'z=10');
  assert.equal(code, 0, out);
  assert.match(out, /: 101\.6 × 25\.4 × 25\.4 mm .*2 parts/);
  assert.match(out, /part 1: 25\.4 × 25\.4 × 25\.4 mm, from 0, 0, 0 to 25\.4, 25\.4, 25\.4; closed/);
  assert.match(out, /part 2: 50\.8 × 25\.4 × 25\.4 mm, from 50\.8, 0, 0 to 101\.6, 25\.4, 25\.4; closed.*\n.*along x at y=10 z=10: 50\.8 mm \(50\.8 to 101\.6\)/);
});

test('a file the check can\'t read, or a line it can\'t follow, is said in a sentence with exit code 1', () => {
  const said = (r: { code: number | null; err: string }, words: RegExp) => {
    assert.equal(r.code, 1);
    assert.match(r.err, words);
    assert.doesNotMatch(r.err, /\n\s+at /, 'no stack trace');
  };
  said(check(path.join(base, 'missing.3mf')), /no such file/);
  said(check(write('empty.stl', '')), /has nothing in it/);
  said(check(write('text.3mf', 'not a zip')), /not a 3MF file/);
  said(check(write('part.step', 'x')), /reads \.3mf and \.stl/);
  said(check(path.join(fixtures, 'box-wall-2.3mf'), '--along', 'x', 'y=20'), /^Usage: /);
  said(check(path.join(fixtures, 'box-wall-2.3mf'), '--along', 'x', 'x=1', 'z=2'), /^Usage: /);
});
