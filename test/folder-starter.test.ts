// The file helpers are started by a process of their own (issue #854). On Windows a program inherits every handle that
// is inheritable when it starts, so a helper started by the core at the moment it starts another program could hold
// that program's output open: git had ended, and Ledung waited for it until its time limit. Which process starts a
// helper can be seen on every system; what it did to the other program only on Windows.
import { after, afterEach, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { folderFs, startFolderHelpers, stopFolderHelpers } from '../src/platform/folder-fs.ts';
import { HANG_MS, WAIT_MS } from './limits.ts';
import { removeTemp } from './temp.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-folder-starter-')));
const folder = path.join(base, 'project');
const record = path.join(base, 'started.txt');
const saved = process.env.NODE_OPTIONS;

before(() => {
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'a.txt'), 'hello');
  // Each Node process started from here on writes down what it is and which process started it.
  const note = path.join(base, 'note.mjs');
  fs.writeFileSync(note, `import fs from 'node:fs';\nimport path from 'node:path';\nfs.appendFileSync(${JSON.stringify(record)}, [path.parse(process.argv[1] ?? '').name, process.pid, process.ppid].join(' ') + '\\n');\n`);
  process.env.NODE_OPTIONS = `--import=${pathToFileURL(note).href}`;
});
beforeEach(() => fs.writeFileSync(record, ''));
afterEach(() => stopFolderHelpers());
after(() => {
  if (saved === undefined) delete process.env.NODE_OPTIONS;
  else process.env.NODE_OPTIONS = saved;
  removeTemp(base);
});

const started = (name: string) => fs.readFileSync(record, 'utf8').split('\n').map((l) => l.split(' '))
  .filter(([n]) => n === name).map(([, pid, parent]) => ({ pid: Number(pid), parent: Number(parent) }));
const starters = () => started('folder-starter');
const helpers = () => started('folder-child');

async function until(what: string, ok: () => boolean | Promise<boolean>): Promise<void> {
  for (const end = Date.now() + WAIT_MS; !(await ok());) {
    assert.ok(Date.now() < end, `${what} did not happen`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Several calls at once: more than the two helpers kept waiting can take, so new ones start. */
const burst = () => Promise.all(Array.from({ length: 4 }, () => folderFs.promises.readFile(path.join(folder, 'a.txt'), 'utf8')));

test('the core starts one process, and that one every helper, at the start and later', { timeout: HANG_MS }, async () => {
  assert.equal(await startFolderHelpers({ roots: () => [folder] }), true);
  await until('the helper for the next call', () => helpers().length === 2);
  assert.deepEqual(await burst(), ['hello', 'hello', 'hello', 'hello']);
  await until('a helper started later', () => helpers().length > 2);
  const [starter, ...others] = starters();
  assert.ok(starter, 'the starter runs');
  assert.deepEqual(others, []);
  assert.equal(starter.parent, process.pid);
  assert.deepEqual([...new Set(helpers().map((h) => h.parent))], [starter.pid], 'every helper is the starter\'s');
});

test('a starter that ends is started again, by the next call, whether the core waits for it or not', { timeout: HANG_MS }, async () => {
  assert.equal(await startFolderHelpers({ roots: () => [folder] }), true);
  const calls: [string, () => string | Promise<string>][] = [
    ['one the core waits for', () => folderFs.readFileSync(path.join(folder, 'a.txt'), 'utf8')],
    ['one it does not', () => folderFs.promises.readFile(path.join(folder, 'a.txt'), 'utf8')],
  ];
  for (const [i, [what, call]] of calls.entries()) {
    const ended = starters()[i]!;
    process.kill(ended.pid, 'SIGKILL');
    await until(`a new starter for ${what}, with helpers`, async () => {
      assert.equal(await call(), 'hello');
      const now = starters()[i + 1];
      return !!now && now.parent === process.pid && helpers().some((h) => h.parent === now.pid);
    });
    assert.equal(await call(), 'hello');
  }
  assert.equal(starters().length, 3);
});

/** How long a program's output may stay open after the program ended. Held by a helper, it stays open for seconds. */
const OPEN_MS = 2000;
const ROUNDS = 10;

test('programs started while helpers start end as soon as they have finished', { timeout: HANG_MS }, async () => {
  const env = { ...process.env, NODE_OPTIONS: '' };
  let ran = 0;
  for (let round = 1; round <= ROUNDS; round++) {
    const programs: { out: string; ended: number; closed: number }[] = [];
    const program = () => {
      const p = { out: '', ended: 0, closed: 0 };
      programs.push(p);
      const child = spawn('git', ['--version'], { env, windowsHide: true });
      child.stdout.on('data', (d: Buffer) => { p.out += d.toString(); });
      child.on('exit', () => { p.ended = Date.now(); });
      child.on('close', () => { p.closed = Date.now(); });
    };
    fs.writeFileSync(record, '');
    // At Ledung's start: one program after another until the helpers are there.
    let up = false;
    const starting = startFolderHelpers({ roots: () => [folder] }).then((ok) => { up = true; return ok; });
    while (!up && programs.length < 40) {
      program();
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.equal(await starting, true);
    // Later in a run: with the calls that need new helpers.
    const calls = burst();
    for (let i = 0; i < 10; i++) {
      program();
      await new Promise((r) => setTimeout(r, 2));
    }
    await calls;
    await until('a helper started later', () => helpers().length > 2);
    await until('every program ending', () => programs.every((p) => p.ended));
    // The helpers still run: one that holds a program's output keeps it open now.
    const open = () => programs.filter((p) => (p.closed || Date.now()) - p.ended > OPEN_MS).length;
    await until('every output closing, or one staying open', () => open() > 0 || programs.every((p) => p.closed));
    assert.equal(open(), 0, `round ${round}: the output of ${open()} of ${programs.length} programs stayed open after they ended`);
    assert.ok(programs.every((p) => p.out.startsWith('git version')));
    ran += programs.length;
    stopFolderHelpers();
  }
  assert.ok(ran >= ROUNDS * 11, `${ran} programs ran`);
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('when the core ends in the middle of a large read, the starter and the helpers end too', { timeout: HANG_MS }, async () => {
  const large = path.join(folder, 'large.bin');
  fs.writeFileSync(large, Buffer.alloc(20 * 1024 * 1024, 1));
  const core = path.join(base, 'core.ts');
  const module = pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'platform', 'folder-fs.ts')).href;
  fs.writeFileSync(core, `import { folderFs, startFolderHelpers } from ${JSON.stringify(module)};
await startFolderHelpers({ roots: () => [${JSON.stringify(folder)}] });
await folderFs.promises.readFile(${JSON.stringify(large)});
setTimeout(() => process.exit(0), Number(process.argv[2]));
// The helpers alone keep no process running.
setInterval(() => {}, 1000);
for (;;) await folderFs.promises.readFile(${JSON.stringify(large)});
`);
  // Where in a read it ends is chance, so several times.
  for (let round = 0; round < 3; round++) {
    await Promise.all(Array.from({ length: 4 }, (_, i) => new Promise<void>((resolve, reject) => {
      spawn(process.execPath, [core, String(20 + 7 * i + 3 * round)], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true })
        .on('error', reject).on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`the core ended with ${code}`))));
    })));
  }
  assert.equal(starters().length, 12);
  assert.ok(helpers().length >= 12);
  const left = () => [...starters(), ...helpers()].filter((p) => alive(p.pid));
  try {
    await until('every one of them ending', () => left().length === 0);
  } finally {
    for (const p of left()) process.kill(p.pid, 'SIGKILL');
  }
});
