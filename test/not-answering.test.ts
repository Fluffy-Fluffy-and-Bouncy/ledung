// A core that stops answering is written down by the launcher that started it (issue #840), with when it last answered.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { heldChanges, NOT_ANSWERING_FILE, watchCore } from '../src/platform/not-answering.ts';
import { LAUNCHER } from '../src/update/launcher.ts';
import { freePort } from './free-port.ts';
import { removeTemp } from './temp.ts';
import { HANG_MS, WAIT_MS } from './limits.ts';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-not-answering-'));
after(() => removeTemp(base));

async function until(what: string, ok: () => boolean): Promise<void> {
  for (const end = Date.now() + WAIT_MS; !ok();) {
    if (Date.now() > end) throw new Error(`${what} did not happen`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('nothing is said of a slow start or one missed ask; a freeze is said once, with its last answer, and so is its end', async () => {
  // The answers the core gives, one per ask; asks past them get none until more are added.
  const answers = [false, false, false, false, true, false, true, false, false, false, false];
  let asked = 0;
  let clock = 1_000_000;
  const notes: string[] = [];
  const times: number[] = [];
  const watch = watchCore({
    everyMs: 5, misses: 3, now: () => clock,
    answers: async () => { times.push(clock); clock += 5; return answers[asked++] ?? false; },
    note: (t) => notes.push(t),
  });
  try {
    await until('the asks', () => asked >= 11);
    assert.equal(notes.length, 1, notes.join('\n'));
    // The seventh ask was the last answered; the clock moves on by five during each.
    assert.ok(notes[0]!.includes(`its last answer was at ${new Date(times[6]! + 5).toISOString()}`), notes[0]);
    answers.length = asked;
    answers.push(true, true);
    await until('the answer', () => notes.length === 2);
    assert.match(notes[1]!, /^Ledung answers again, /);
  } finally {
    watch.stop();
  }
});

test('the log says which folder stopped answering, since when, and that it is back', () => {
  const f = { folder: '/Volumes/dev', since: Date.UTC(2026, 11, 25, 2, 10, 12), platform: 'darwin' };
  assert.deepEqual(heldChanges([], [f]), ['/Volumes/dev does not answer since 2026-12-25T02:10:12.000Z: macOS is holding file access there. Ledung goes on without it.']);
  assert.deepEqual(heldChanges([f], []), ['/Volumes/dev answers again.']);
  assert.deepEqual(heldChanges([f], [f]), []);
});

const src = path.join(import.meta.dirname, '..', 'src');
/** The watch's own times, shortened: how often it asks, and how long an ask waits for its answer. Not hang limits. */
const EVERY_MS = 100;
const ASK_MS = 1000;

/** A data folder and config, and the text of a stand-in core: it answers as Ledung does, then holds its own main thread as a held file access does. */
async function standIn(name: string) {
  const at = path.join(base, name);
  const data = path.join(at, 'data');
  fs.mkdirSync(data, { recursive: true });
  const token = 'a'.repeat(64);
  const port = await freePort();
  const config = path.join(at, 'config.json');
  const freeze = path.join(at, 'freeze');
  const answered = path.join(at, 'answered');
  fs.writeFileSync(path.join(data, 'auth-token'), token);
  fs.writeFileSync(config, JSON.stringify({ port }));
  const core = `
import fs from 'node:fs';
import http from 'node:http';
import { runningProof } from ${JSON.stringify(pathToFileURL(path.join(src, 'platform', 'running.ts')).href)};
http.createServer((req, res) => {
  res.end(JSON.stringify({ proof: runningProof(${JSON.stringify(token)}, new URL(req.url, 'http://x').searchParams.get('nonce')) }));
  fs.writeFileSync(${JSON.stringify(answered)}, '');
}).listen(${port}, '127.0.0.1');
setInterval(() => { while (fs.existsSync(${JSON.stringify(freeze)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }, 20);
`;
  return { at, data, config, freeze, answered, core };
}

/** Starts `args`, freezes the core it started, and checks that the freeze and its end are written down. */
async function freezeIsNoted(t: Awaited<ReturnType<typeof standIn>>, args: string[], more: Record<string, string> = {}): Promise<void> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('LEDUNG_')) env[k] = v;
  const log = path.join(t.data, NOT_ANSWERING_FILE);
  const text = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');
  const child = spawn(process.execPath, args, { env: { ...env, LEDUNG_DATA_DIR: t.data, ...more }, stdio: 'ignore', detached: process.platform !== 'win32' });
  try {
    await until('the first answer', () => fs.existsSync(t.answered));
    // Two more rounds, so the launcher has had that answer.
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(text(), '');
    const frozen = Date.now();
    fs.writeFileSync(t.freeze, '');
    await until('the note', () => /Ledung stopped answering: its last answer was at /.test(text()));
    const last = Date.parse(/its last answer was at (\S+),/.exec(text())![1]!);
    assert.ok(last <= frozen + 1000 && last > frozen - 5000, `${new Date(last).toISOString()} is about when it froze, ${new Date(frozen).toISOString()}`);
    fs.rmSync(t.freeze);
    await until('the end of it', () => /Ledung answers again, /.test(text()));
  } finally {
    fs.rmSync(t.freeze, { force: true });
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((r) => child.once('exit', r));
      if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F']);
      else process.kill(-child.pid!, 'SIGKILL');
      await gone;
    }
  }
}

test('the release launcher notes a core that freezes while it runs', { timeout: HANG_MS }, async () => {
  const t = await standIn('launcher');
  const dir = path.join(t.at, 'release');
  fs.mkdirSync(path.join(dir, 'src', 'platform'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'main.ts'), t.core);
  // The release's own watch, with a test's times.
  fs.writeFileSync(path.join(dir, 'src', 'platform', 'not-answering.ts'), `
import { watchStartedCore as watch } from ${JSON.stringify(pathToFileURL(path.join(src, 'platform', 'not-answering.ts')).href)};
export const watchStartedCore = (configFile: string) => watch(configFile, { everyMs: ${EVERY_MS}, timeoutMs: ${ASK_MS} });
`);
  fs.writeFileSync(path.join(t.at, 'current.json'), JSON.stringify({ dir, config: t.config }));
  const launcher = path.join(t.at, 'launcher.mjs');
  fs.writeFileSync(launcher, LAUNCHER);
  await freezeIsNoted(t, [launcher, '--no-open']);
});

test('the ledung command notes it too, for the config in use', { timeout: HANG_MS }, async () => {
  const t = await standIn('command');
  // Loaded into the command and the core it starts: the core is the stand-in, and the command's watch has a test's times.
  const core = path.join(t.at, 'core.mjs');
  fs.writeFileSync(core, t.core);
  const preload = path.join(t.at, 'preload.mjs');
  fs.writeFileSync(preload, `
import http from 'node:http';
if (/[\\\\/]main\.ts$/.test(process.argv[1] ?? '')) {
  await import(${JSON.stringify(pathToFileURL(core).href)});
  await new Promise(() => {});
} else {
  const { setTimeout: real } = globalThis;
  globalThis.setTimeout = (f, ms, ...a) => real(f, ms === 15_000 ? ${EVERY_MS} : ms, ...a);
  const { get } = http;
  http.get = (o, f) => get({ ...o, timeout: ${ASK_MS} }, f);
}
`);
  await freezeIsNoted(t, [path.join(src, 'cli.ts'), '--foreground', '--no-open'], { LEDUNG_CONFIG: t.config, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` });
});
