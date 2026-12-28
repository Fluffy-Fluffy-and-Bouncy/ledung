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
import { FOLDER_TIMES, folderFs, startFolderHelpers, stopFolderHelpers } from '../src/platform/folder-fs.ts';
import { HANG_MS, WAIT_MS } from './limits.ts';
import { removeTemp } from './temp.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-folder-starter-')));
const folder = path.join(base, 'project');
const record = path.join(base, 'started.txt');
/** A helper that reads this one is busy until a third helper has started (see burst). */
const busy = path.join(folder, 'busy.txt');
const saved = process.env.NODE_OPTIONS;

before(() => {
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'a.txt'), 'hello');
  fs.writeFileSync(busy, 'hello');
  // Each Node process started from here on writes down what it is and which process started it.
  const note = path.join(base, 'note.mjs');
  fs.writeFileSync(note, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
const name = path.parse(process.argv[1] ?? '').name;
fs.appendFileSync(${JSON.stringify(record)}, [name, process.pid, process.ppid].join(' ') + '\\n');
if (name === 'folder-child') {
  const read = fs.readFileSync;
  const lock = new Int32Array(new SharedArrayBuffer(4));
  // Whoever started it, the core included: that is for the asserts to refuse. But none of an earlier round that writes
  // itself down late: its starter is not in the record.
  const third = () => {
    const all = read(${JSON.stringify(record)}, 'utf8').split('\\n').map((l) => l.split(' '));
    const by = ['${process.pid}', ...all.filter(([n]) => n === 'folder-starter').map(([, pid]) => pid)];
    return all.filter(([n, , parent]) => n === 'folder-child' && by.includes(parent)).length > 2;
  };
  fs.readFileSync = (p, ...a) => {
    if (p === ${JSON.stringify(busy)}) for (const end = Date.now() + ${WAIT_MS}; !third() && Date.now() < end;) Atomics.wait(lock, 0, 0, 20);
    return read(p, ...a);
  };
  syncBuiltinESMExports();
}
`);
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

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Several calls at once, which the two helpers kept waiting can't take however quick they are: each read lasts until a
 * third helper has started (issue #862), or WAIT_MS when none does, so that the test can say so. For helpers started with BURST_TIMES.
 */
const burst = () => Promise.all(Array.from({ length: 4 }, () => folderFs.promises.readFile(busy, 'utf8')));
/** No read counts as slow: how long a third helper takes to start is the computer's, and says nothing of the folder. */
const BURST_TIMES = { slowMs: HANG_MS };

test('the core starts one process, and that one every helper, at the start and later', { timeout: HANG_MS }, async () => {
  assert.equal(await startFolderHelpers({ roots: () => [folder], times: BURST_TIMES }), true);
  await until('the helper for the next call', () => helpers().length === 2);
  assert.deepEqual(await burst(), ['hello', 'hello', 'hello', 'hello']);
  await until('a helper started later', () => helpers().length > 2);
  const [starter, ...others] = starters();
  assert.ok(starter, 'the starter runs');
  assert.deepEqual(others, []);
  assert.equal(starter.parent, process.pid);
  assert.deepEqual([...new Set(helpers().map((h) => h.parent))], [starter.pid], 'every helper is the starter\'s');
});

test('a call that waits while the starter starts another helper is not slow: its folder is not looked at', { timeout: HANG_MS }, async () => {
  const asked = path.join(base, 'asked');
  const looks = path.join(base, 'looks.txt');
  fs.writeFileSync(looks, '');
  // In the starter: the second helper, the spare one, takes 2.5 s to start from when the call below is made. In a
  // helper: each look at the folder is written down.
  const slow = path.join(base, 'slow-start.mjs');
  fs.writeFileSync(slow, `import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
const name = path.parse(process.argv[1] ?? '').name;
const since = (from, ms) => Date.now() - from >= ms;
if (name === 'folder-starter') {
  const fork = cp.fork;
  let n = 0;
  cp.fork = (...a) => {
    if (++n === 2) {
      for (const from = Date.now(); !fs.existsSync(${JSON.stringify(asked)}) && !since(from, ${WAIT_MS}););
      for (const from = Date.now(); !since(from, 2500););
    }
    return fork(...a);
  };
} else if (name === 'folder-child') {
  const open = fs.opendirSync;
  fs.opendirSync = (p, ...a) => {
    fs.appendFileSync(${JSON.stringify(looks)}, 'look\\n');
    return open(p, ...a);
  };
}
syncBuiltinESMExports();
`);
  const options = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `${options} --import=${pathToFileURL(slow).href}`;
  try {
    // With the times Ledung itself uses: a call is slow after a second.
    assert.equal(await startFolderHelpers({ roots: () => [folder] }), true);
    fs.writeFileSync(asked, '');
    const from = Date.now();
    assert.equal(folderFs.readFileSync(path.join(folder, 'a.txt'), 'utf8'), 'hello');
    assert.ok(Date.now() - from > FOLDER_TIMES.slowMs, 'the call waited longer than a slow one takes');
    // A look would be made by the spare helper, as soon as it is there.
    await until('the spare helper', () => helpers().length === 2);
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(fs.readFileSync(looks, 'utf8'), '');
    await folderFs.answers(folder);
    assert.equal(fs.readFileSync(looks, 'utf8'), 'look\n', 'a look is seen when there is one');
  } finally {
    process.env.NODE_OPTIONS = options;
  }
});

/** While this file is there, a helper has SHORT_START_MS to get ready, and the starter to say something (see withModule). */
const shortStart = path.join(base, 'short-start');
const SHORT_START_MS = 1000;
/** While this file is there, a call is slow after 200 ms, and a read the core waits for given up after SHORT_READ_MS (see withModule). */
const shortRead = path.join(base, 'short-read');
const SHORT_READ_MS = 400;

/**
 * Runs `run` with one more module loaded in the starter and the helpers: `inStarter` and `inHelper` are its lines there.
 * In the core's worker thread it makes `startMs`, `slowMs` and `readMs` limits the test shortens itself, for the one
 * thing that is to run into them: a short one that is always on is also all the time a busy computer has for the rest.
 */
async function withModule(name: string, inStarter: string, inHelper: string, run: () => Promise<void>): Promise<void> {
  const file = path.join(base, `${name}.mjs`);
  fs.writeFileSync(file, `import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { isMainThread, workerData } from 'node:worker_threads';
const who = path.parse(process.argv[1] ?? '').name;
const lock = new Int32Array(new SharedArrayBuffer(4));
const holdWhile = (ok) => { while (ok()) Atomics.wait(lock, 0, 0, 20); };
if (!isMainThread) {
  const { times } = workerData;
  const shorten = (name, file, short) => {
    const ms = times[name];
    Object.defineProperty(times, name, { get: () => (fs.existsSync(file) ? short : ms) });
  };
  shorten('startMs', ${JSON.stringify(shortStart)}, ${SHORT_START_MS});
  shorten('slowMs', ${JSON.stringify(shortRead)}, 200);
  shorten('readMs', ${JSON.stringify(shortRead)}, ${SHORT_READ_MS});
} else if (who === 'folder-starter') {
${inStarter}
} else if (who === 'folder-child') {
${inHelper}
}
syncBuiltinESMExports();
`);
  const options = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `${options} --import=${pathToFileURL(file).href}`;
  try {
    await run();
  } finally {
    fs.rmSync(shortStart, { force: true });
    fs.rmSync(shortRead, { force: true });
    process.env.NODE_OPTIONS = options;
  }
}

test('a helper that gets ready after its call was given up does not leave the folder held', { timeout: HANG_MS }, async () => {
  const free = path.join(base, 'free');
  const givenUp = path.join(base, 'given-up');
  const late = path.join(base, 'late');
  const file = path.join(folder, 'slow.txt');
  fs.writeFileSync(file, 'slow');
  // The second helper, the spare, gets ready only once its call was given up; the word to end it arrives END_MS after
  // that, as when the starter is busy: longer than a look may take. The read of slow.txt lasts until the spare's call was
  // given up: the folder itself answers all the time.
  const PROBE_MS = 3000;
  const END_MS = 2 * PROBE_MS;
  await withModule('late-helper', `
  const fork = cp.fork;
  let n = 0;
  cp.fork = (entry, args, o) => fork(entry, args, { ...o, env: { ...process.env, HELPER: String(++n) } });
  const kill = cp.ChildProcess.prototype.kill;
  cp.ChildProcess.prototype.kill = function (s) {
    this.once('message', () => setTimeout(() => kill.call(this, s), ${END_MS}));
    fs.writeFileSync(${JSON.stringify(givenUp)}, '');
    return true;
  };`, `
  if (process.env.HELPER === '2') holdWhile(() => !fs.existsSync(${JSON.stringify(late)}));
  const read = fs.readFileSync;
  fs.readFileSync = (p, ...a) => {
    if (p === ${JSON.stringify(file)}) holdWhile(() => !fs.existsSync(${JSON.stringify(free)}));
    return read(p, ...a);
  };`, async () => {
    const told: string[][] = [];
    assert.equal(await startFolderHelpers({ roots: () => [folder], onChange: (h) => told.push(h.map((x) => x.folder)), times: { slowMs: HANG_MS, probeMs: PROBE_MS } }), true);
    await until('the spare helper starting', () => helpers().length === 2);
    fs.writeFileSync(shortStart, '');
    // Only for this read: no later call has its folder looked at because the computer is busy.
    fs.writeFileSync(shortRead, '');
    const read = folderFs.promises.readFile(file, 'utf8').catch((e: Error) => e.message);
    try {
      await until('the look at the folder being given up', () => fs.existsSync(givenUp));
      // Only the spare had to be given up. As long as the read lasts and the limit is short, a starter that takes longer
      // than that to start a helper is asked for the next one before it is done, again and again, and gets to the spare's
      // end too late (issue #862).
      fs.writeFileSync(free, '');
      fs.rmSync(shortRead);
      fs.rmSync(shortStart);
      const spare = helpers()[1]!;
      fs.writeFileSync(late, '');
      await until('the late helper ending', () => !alive(spare.pid));
      assert.deepEqual(told, [], 'the folder was never held');
      assert.equal(await folderFs.promises.readFile(path.join(folder, 'a.txt'), 'utf8'), 'hello');
    } finally {
      fs.writeFileSync(free, '');
    }
    assert.equal(await read, 'slow');
  });
});

test('a helper told to end gets no other call, also when its answer comes first', { timeout: HANG_MS }, async () => {
  const file = path.join(folder, 'late.txt');
  fs.writeFileSync(file, 'late');
  const free = path.join(base, 'free-late');
  const used = path.join(base, 'used.txt');
  fs.writeFileSync(used, '');
  const told = path.join(base, 'told-to-end');
  const answered = path.join(base, 'answered');
  // The word to end it never arrives: as long as the test runs, it is only on its way. The starter notes when it was to
  // pass it on, and when it passed on the answer that came after.
  await withModule('slow-end', `
  cp.ChildProcess.prototype.kill = function () {
    this.once('message', () => fs.writeFileSync(${JSON.stringify(answered)}, ''));
    fs.writeFileSync(${JSON.stringify(told)}, '');
    return true;
  };`, `
  const read = fs.readFileSync;
  fs.readFileSync = (p, ...a) => {
    if (p !== ${JSON.stringify(file)}) return read(p, ...a);
    holdWhile(() => !fs.existsSync(${JSON.stringify(free)}));
    fs.appendFileSync(${JSON.stringify(used)}, 'given up ' + process.pid + '\\n');
    return read(p, ...a);
  };
  const stat = fs.statSync;
  fs.statSync = (p, ...a) => {
    if (p === ${JSON.stringify(folder)}) fs.appendFileSync(${JSON.stringify(used)}, 'stat ' + process.pid + '\\n');
    return stat(p, ...a);
  };`, async () => {
    // Only the read that is to be given up has a short limit, and no folder is held: how quickly this computer answers the
    // other calls, and the look at the folder, is not what is tested (issue #862).
    const times = { slowMs: HANG_MS, probeMs: HANG_MS, readMs: HANG_MS, startMs: 2 * WAIT_MS };
    assert.equal(await startFolderHelpers({ roots: () => [folder], times }), true);
    fs.writeFileSync(shortRead, '');
    assert.throws(() => folderFs.readFileSync(file), { code: 'ETIMEDOUT' });
    fs.rmSync(shortRead);
    await until('the word to end it', () => fs.existsSync(told));
    fs.writeFileSync(free, '');
    const by = (what: string) => fs.readFileSync(used, 'utf8').split('\n').filter((l) => l.startsWith(`${what} `)).map((l) => l.slice(what.length + 1));
    await until('its answer', () => fs.existsSync(answered));
    assert.equal(by('given up').length, 1);
    // Its answer reaches the core before the first of theirs. Four at once, more than once: every helper that is free gets one.
    for (let i = 0; i < 5; i++) await Promise.all(Array.from({ length: 4 }, () => folderFs.promises.stat(folder)));
    assert.equal(by('stat').length, 20);
    assert.ok(!by('stat').includes(by('given up')[0]!), 'the one told to end made none of them');
  });
});

test('a call ends although the starter says nothing', { timeout: HANG_MS }, async () => {
  const silence = path.join(base, 'silence');
  const silent = path.join(base, 'silent');
  // Held in place by a module of the test, not by a signal: Windows has none that stops a process for a while.
  await withModule('silent-starter', `
  setInterval(() => {
    if (!fs.existsSync(${JSON.stringify(silence)})) return;
    fs.writeFileSync(${JSON.stringify(silent)}, '');
    holdWhile(() => fs.existsSync(${JSON.stringify(silence)}));
  }, 10).unref();`, '', async () => {
    assert.equal(await startFolderHelpers({ roots: () => [folder], times: { slowMs: 200, readMs: 400 } }), true);
    fs.writeFileSync(shortStart, '');
    fs.writeFileSync(silence, '');
    try {
      await until('the starter falling silent', () => fs.existsSync(silent));
      const asked = Date.now();
      const code = await Promise.race([
        folderFs.promises.stat(folder).then(() => 'an answer', (e: NodeJS.ErrnoException) => e.code),
        new Promise((r) => setTimeout(r, WAIT_MS, 'no end')),
      ]);
      assert.equal(code, 'ETIMEDOUT');
      assert.ok(Date.now() - asked >= SHORT_START_MS + 300, 'the starter was given its time first, then the call its own');
    } finally {
      fs.rmSync(silence);
    }
    await until('calls being answered again', () => folderFs.promises.stat(folder).then((s) => s.isDirectory(), () => false));
  });
});

/** When a call gives up on a helper, and the core reads the file itself: long after any start, also on a busy computer. */
const GIVE_UP_MS = 2 * WAIT_MS;

test('a starter that ends is started again, by the next call, whether the core waits for it or not', { timeout: HANG_MS }, async () => {
  assert.equal(await startFolderHelpers({ roots: () => [folder], times: { startMs: GIVE_UP_MS } }), true);
  const calls: [string, () => string | Promise<string>][] = [
    ['one the core waits for', () => folderFs.readFileSync(path.join(folder, 'a.txt'), 'utf8')],
    ['one it does not', () => folderFs.promises.readFile(path.join(folder, 'a.txt'), 'utf8')],
  ];
  for (const [i, [what, call]] of calls.entries()) {
    const ended = starters()[i]!;
    process.kill(ended.pid, 'SIGKILL');
    // Once it and its helpers are gone and the worker has seen it: the next call is the one that needs a new starter.
    await until('the starter ending with its helpers', () => ![ended, ...helpers().filter((h) => h.parent === ended.pid)].some((p) => alive(p.pid)));
    await new Promise((r) => setTimeout(r, 100));
    await until(`a new starter for ${what}, with helpers`, async () => {
      const asked = Date.now();
      assert.equal(await call(), 'hello');
      assert.ok(Date.now() - asked < WAIT_MS, `${what} took ${Date.now() - asked} ms: it gave up on a helper instead of starting the starter`);
      const now = starters()[i + 1];
      return !!now && now.parent === process.pid && helpers().some((h) => h.parent === now.pid);
    });
    assert.equal(await call(), 'hello');
  }
  assert.equal(starters().length, 3);
});

test('the main thread waits whenever its worker thread starts a process: at the start, and when the starter ended', { timeout: HANG_MS }, async () => {
  const waits = path.join(base, 'main-thread-waits');
  const forks = path.join(base, 'forks.txt');
  fs.writeFileSync(forks, '');
  // Loaded in both threads of a core of its own: the main one shows while it waits, the worker writes down for each
  // process it starts whether the main one waited from before the start until after it.
  const watch = path.join(base, 'watch.mjs');
  fs.writeFileSync(watch, `import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { isMainThread } from 'node:worker_threads';
const waits = ${JSON.stringify(waits)};
const wait = Atomics.wait;
if (!isMainThread) {
  const fork = cp.fork;
  cp.fork = (...a) => {
    // The main thread asks for the start and then waits: it may be a moment behind. Less than the 5 s it waits at most.
    const lock = new Int32Array(new SharedArrayBuffer(4));
    for (const since = Date.now(); !fs.existsSync(waits) && Date.now() - since < 3000;) wait(lock, 0, 0, 5);
    const before = fs.existsSync(waits);
    const child = fork(...a);
    fs.appendFileSync(${JSON.stringify(forks)}, path.parse(a[0]).name + (before && fs.existsSync(waits) ? ' while the main thread waited' : ' while the main thread ran') + '\\n');
    return child;
  };
  syncBuiltinESMExports();
} else if (path.basename(process.argv[1] ?? '') === 'waiting-core.ts') {
  Atomics.wait = (...a) => {
    fs.writeFileSync(waits, '');
    try {
      return wait(...a);
    } finally {
      fs.rmSync(waits, { force: true });
    }
  };
}
`);
  const core = path.join(base, 'waiting-core.ts');
  const module = pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'platform', 'folder-fs.ts')).href;
  const file = JSON.stringify(path.join(folder, 'a.txt'));
  fs.writeFileSync(core, `import fs from 'node:fs';
import { folderFs, startFolderHelpers } from ${JSON.stringify(module)};
// The helpers alone keep no process running.
setInterval(() => {}, 1000);
const starters = () => fs.readFileSync(${JSON.stringify(record)}, 'utf8').split('\\n').filter((l) => l.startsWith('folder-starter ')).map((l) => Number(l.split(' ')[1]));
const pause = () => new Promise((r) => setTimeout(r, 20));
await startFolderHelpers({ roots: () => [${JSON.stringify(folder)}] });
for (const call of [() => folderFs.promises.readFile(${file}), () => folderFs.readFileSync(${file})]) {
  const before = starters();
  process.kill(before.at(-1)!, 'SIGKILL');
  while (starters().length === before.length) {
    await call();
    await pause();
  }
}
process.exit(0);
`);
  const child = spawn(process.execPath, [core], { env: { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS} --import=${pathToFileURL(watch).href}` }, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true, timeout: HANG_MS });
  const code = await new Promise((resolve, reject) => { child.on('error', reject).on('exit', resolve); });
  // The start, a restart for a call the main thread does not wait for, and one for a call it does.
  assert.deepEqual(fs.readFileSync(forks, 'utf8').trim().split('\n'), Array(3).fill('folder-starter while the main thread waited'));
  assert.equal(code, 0);
});

/** How long a program's output may stay open after the program ended. Held by a helper, it stays open for seconds. */
const OPEN_MS = 2000;
const ROUNDS = 10;

interface Program { out: string; ended: number; closed: number }
function program(command: string, args: string[]): Program {
  const p: Program = { out: '', ended: 0, closed: 0 };
  const child = spawn(command, args, { env: { ...process.env, NODE_OPTIONS: '' }, windowsHide: true });
  child.stdout.on('data', (d: Buffer) => { p.out += d.toString(); });
  child.on('exit', () => { p.ended = Date.now(); });
  child.on('close', () => { p.closed = Date.now(); });
  return p;
}

/** How many of these programs have output that stays open after they ended; at once when every output is closed. */
async function stayOpen(programs: Program[]): Promise<number> {
  await until('every program ending', () => programs.every((p) => p.ended));
  const open = () => programs.filter((p) => (p.closed || Date.now()) - p.ended > OPEN_MS).length;
  await until('every output closing, or one staying open', () => open() > 0 || programs.every((p) => p.closed));
  return open();
}

test('an output that another process keeps open is counted, and only that one', { timeout: HANG_MS }, async () => {
  // What a helper did to git: the program ends, and a process that lives on has its output. Detached, or Windows ends it too.
  const keeps = program(process.execPath, ['-e', `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, ${HANG_MS})'], { stdio: ['ignore', 'inherit', 'ignore'], detached: true, windowsHide: true });
require('node:fs').writeSync(1, String(c.pid));
process.exit(0);`]);
  try {
    assert.equal(await stayOpen([keeps, program('git', ['--version'])]), 1);
    assert.equal(keeps.closed, 0);
  } finally {
    await until('the pid of the process that keeps it', () => keeps.out !== '');
    process.kill(Number(keeps.out), 'SIGKILL');
  }
  await until('the output closing with that process', () => keeps.closed > 0);
});

test('programs started while helpers start end as soon as they have finished', { timeout: HANG_MS }, async () => {
  let ran = 0;
  for (let round = 1; round <= ROUNDS; round++) {
    const programs: Program[] = [];
    const git = () => programs.push(program('git', ['--version']));
    fs.writeFileSync(record, '');
    // At Ledung's start: one program after another until the helpers are there.
    let up = false;
    const starting = startFolderHelpers({ roots: () => [folder], times: BURST_TIMES }).then((ok) => { up = true; return ok; });
    while (!up && programs.length < 40) {
      git();
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.equal(await starting, true);
    // Later in a run: with the calls that need new helpers.
    const calls = burst();
    for (let i = 0; i < 10; i++) {
      git();
      await new Promise((r) => setTimeout(r, 2));
    }
    await calls;
    // Not one of the round before that wrote itself down late; one the core started is what the outputs below show.
    await until('a helper started later', () => helpers().filter((h) => [process.pid, starters()[0]?.pid].includes(h.parent)).length > 2);
    // The helpers still run: one that holds a program's output keeps it open now.
    const open = await stayOpen(programs);
    assert.equal(open, 0, `round ${round}: the output of ${open} of ${programs.length} programs stayed open after they ended`);
    assert.ok(programs.every((p) => p.out.startsWith('git version')));
    ran += programs.length;
    stopFolderHelpers();
  }
  assert.ok(ran >= ROUNDS * 11, `${ran} programs ran`);
});

test('when the core ends in the middle of a large read, the starter and the helpers end too', { timeout: HANG_MS }, async () => {
  const large = path.join(folder, 'large.bin');
  fs.writeFileSync(large, Buffer.alloc(20 * 1024 * 1024, 1));
  const core = path.join(base, 'core.ts');
  const module = pathToFileURL(path.join(import.meta.dirname, '..', 'src', 'platform', 'folder-fs.ts')).href;
  fs.writeFileSync(core, `import { folderFs, startFolderHelpers } from ${JSON.stringify(module)};
// The helpers alone keep no process running.
setInterval(() => {}, 1000);
// No read counts as slow: on a busy computer a large one takes seconds, and its folder could be reported held.
await startFolderHelpers({ roots: () => [${JSON.stringify(folder)}], times: { slowMs: ${HANG_MS} } });
await folderFs.promises.readFile(${JSON.stringify(large)});
setTimeout(() => process.exit(0), Number(process.argv[2]));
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
