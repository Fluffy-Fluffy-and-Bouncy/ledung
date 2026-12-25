// A project folder whose file access the system holds (issue #840). A real core (src/main.ts) with two running sessions,
// each in its own project, and a stand-in for the hold (fixtures/blocked-folder.ts) that keeps every access to one
// project's folder waiting for as long as the test says. What the issue asks: the page still answers, the session in
// the other folder still gets its message, and the page is told which folder doesn't answer. No module of the fix is
// imported here, so without the fix this fails on what Ledung does, not on a missing file.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import WebSocket from 'ws';
import { connectHost, hostSecret } from '../src/host/client.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { ProjectStore } from '../src/projects/store.ts';
import type { ProjectConfig } from '../src/config.ts';
import type { ServerEvent } from '../src/shared/protocol.ts';
import { freePort } from './free-port.ts';
import { stopHost } from './stop-host.ts';
import { removeTemp } from './temp.ts';
import { HANG_MS, WAIT_MS } from './limits.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-blocked-')));
after(() => removeTemp(base));

/** Longer than Ledung may take to give a folder up, far shorter than the hold, which has no end of its own. */
const ANSWER_MS = 15_000;

test('a project folder that blocks: the page answers, the other session gets its message, and the page says which folder', { timeout: HANG_MS }, async () => {
  const dataDir = path.join(base, 'data');
  const heldDir = path.join(base, 'held');
  const wellDir = path.join(base, 'well');
  const blocked = path.join(base, 'blocked-now');
  const seen = path.join(base, 'seen.txt');
  for (const d of [dataDir, heldDir, wellDir]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(heldDir, 'a.md'), 'held\n');
  fs.writeFileSync(path.join(wellDir, 'a.md'), 'well\n');
  fs.writeFileSync(seen, '');
  const port = await freePort();
  const configFile = path.join(base, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({ port, projects: [], trayIcon: false }));

  // Stand-in for Claude Code: answers every control request, and writes down each message it is given.
  const fake = path.join(base, 'fake-claude.mjs');
  fs.writeFileSync(fake, `
import fs from 'node:fs';
import readline from 'node:readline';
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.type === 'control_request') process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } }) + '\\n');
  if (m.type === 'user') fs.appendFileSync(process.argv[2], line + '\\n');
}).on('close', () => process.exit(0));
`);
  const ids = { held: `blocked-held-${process.pid}`, well: `blocked-well-${process.pid}` };
  const got = { held: path.join(base, 'got-held.txt'), well: path.join(base, 'got-well.txt') };
  const db = openDatabase(path.join(dataDir, 'ledung.db'));
  const store = new Store(db);
  for (const [name, dir] of [['held', heldDir], ['well', wellDir]] as const) {
    new ProjectStore(db).add({ name, path: dir, runner: 'local' } as ProjectConfig);
    store.createSession({ id: ids[name], project: name, runner: 'local', title: name, parentId: null, permissionMode: 'default' });
    store.updateSession(ids[name], { status: 'running' });
  }
  db.close();

  const own = process.env.LEDUNG_DATA_DIR;
  process.env.LEDUNG_DATA_DIR = dataDir;
  const hosts: { pipe: string; secret: string | undefined }[] = [];
  let core: ReturnType<typeof spawn> | undefined;
  let ws: WebSocket | undefined;
  let out = '';
  const until = async <T>(read: () => T | undefined | false | null, what: string, ms = WAIT_MS): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = read();
      if (v) return v;
      if (Date.now() > end || (core && core.exitCode !== null)) throw new Error(`${what} did not happen; Ledung said:\n${out}\nIts own access to the held folder:\n${fs.readFileSync(seen, 'utf8')}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  try {
    for (const name of ['held', 'well'] as const) {
      const conn = connectHost(ids[name], { launch: { command: process.execPath, args: [fake, got[name]], cwd: base, env: { ...process.env } as Record<string, string>, stop: { kind: 'local' } } }, { onLine: () => {}, onStderr: () => {} });
      conn.on('error', () => {});
      const answered = new Promise<void>((resolve) => { conn.stdout.once('data', () => resolve()); });
      conn.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: 'up', request: { subtype: 'probe' } })}\n`);
      await answered;
      hosts.push({ pipe: JSON.parse(fs.readFileSync(path.join(dataDir, 'hosts', `${ids[name]}.json`), 'utf8')).pipe as string, secret: hostSecret(ids[name]) });
      // Ledung goes, the host stays, as at a restart.
      conn.kill();
    }

    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('LEDUNG_')) env[k] = v;
    Object.assign(env, {
      LEDUNG_DATA_DIR: dataDir, LEDUNG_CONFIG: configFile, BLOCKED_DIR: heldDir, BLOCKED_WHILE: blocked, BLOCKED_SEEN: seen,
      NODE_OPTIONS: `--import=${pathToFileURL(path.join(import.meta.dirname, 'fixtures', 'blocked-folder.ts')).href}`,
    });
    if (process.env.LEDUNG_GH_STAND_IN_DIR) env.LEDUNG_GH_STAND_IN_DIR = process.env.LEDUNG_GH_STAND_IN_DIR;
    core = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'src', 'main.ts'), '--no-open'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    core.stdout!.on('data', (d: Buffer) => { out += d.toString(); });
    core.stderr!.on('data', (d: Buffer) => { out += d.toString(); });
    await until(() => /Reconnected to 2 running session\(s\)/.test(out), 'reconnecting both sessions');

    const token = fs.readFileSync(path.join(dataDir, 'auth-token'), 'utf8').trim();
    const origin = `http://127.0.0.1:${port}`;
    const events: ServerEvent[] = [];
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: `ledung_auth=${token}`, origin } });
    ws.on('error', () => {});
    ws.on('message', (d) => events.push(JSON.parse(String(d)) as ServerEvent));
    const hello = await until(() => events.find((e) => e.type === 'hello'), 'the page\'s connection');
    const headers = { cookie: `ledung_auth=${token}`, origin, 'content-type': 'application/json', 'x-ledung-page': String((hello as { pageKey?: string }).pageKey) };
    const ask = async (method: string, at: string, body?: unknown) => {
      const r = await fetch(`${origin}${at}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(ANSWER_MS) });
      return { status: r.status, text: await r.text() };
    };
    const file = (name: 'held' | 'well') => ask('GET', `/api/sessions/${ids[name]}/file?path=a.md`);
    const heldNow = () => (events.filter((e) => e.type === ('heldFolders' as never)).at(-1) as unknown as { heldFolders: { folder: string }[] } | undefined)?.heldFolders.map((f) => f.folder);

    // Before: both open, so what fails below fails for the hold.
    assert.match((await file('held')).text, /"content":"held\\n"/);
    assert.match((await file('well')).text, /"content":"well\\n"/);
    const page = await ask('GET', '/');

    fs.writeFileSync(blocked, '');
    // Several at once, as a page and its sessions ask; each is answered, though the folder never does.
    const refused = await Promise.all([file('held'), ask('GET', `/api/sessions/${ids.held}/tree?path=`), ask('GET', `/api/sessions/${ids.held}/changes`), file('held')]);
    for (const r of [refused[0]!, refused[3]!]) {
      assert.notEqual(r.status, 200, r.text);
      assert.ok(r.text.includes('is not answering'), r.text);
    }
    assert.equal((await ask('GET', '/')).status, page.status, 'the page opens as before');
    assert.equal((await ask('GET', '/api/state')).status, 200);
    assert.match((await file('well')).text, /"content":"well\\n"/, 'files in the other folder');
    const sent = await ask('POST', `/api/sessions/${ids.well}/messages`, { text: 'still there?' });
    assert.equal(sent.status, 200, sent.text);
    await until(() => fs.existsSync(got.well) && fs.readFileSync(got.well, 'utf8').includes('still there?'), 'the message to the other session');

    // The page is told which one, and a page opened now learns it too.
    assert.deepEqual(await until(heldNow, 'the page being told'), [heldDir]);
    const second = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: `ledung_auth=${token}`, origin } });
    const greeted = await new Promise<{ heldFolders?: { folder: string }[] }>((resolve, reject) => {
      second.once('message', (d) => resolve(JSON.parse(String(d))));
      second.once('error', reject);
    });
    second.close();
    assert.deepEqual(greeted.heldFolders?.map((f) => f.folder), [heldDir]);

    // Known to be held, it costs nothing more: twenty asks take less than one hold is waited for.
    const from = Date.now();
    for (let i = 0; i < 20; i++) await file('held');
    assert.ok(Date.now() - from < 2000, `20 asks took ${Date.now() - from} ms`);
    assert.equal(fs.readFileSync(seen, 'utf8'), '', 'the core itself never touched the held folder');

    // It answers again: Ledung finds out by itself.
    fs.rmSync(blocked);
    await until(() => heldNow()?.length === 0, 'the folder being taken back');
    assert.match((await file('held')).text, /"content":"held\\n"/);
    const log = fs.readFileSync(path.join(dataDir, 'not-answering.log'), 'utf8');
    assert.ok(log.includes(`${heldDir} does not answer since `) && log.includes(`${heldDir} answers again.`), log);
  } finally {
    fs.rmSync(blocked, { force: true });
    ws?.terminate();
    if (core && core.exitCode === null) {
      const gone = new Promise((r) => core!.once('exit', r));
      core.kill('SIGKILL');
      await gone;
    }
    for (const h of hosts) await stopHost(h.pipe, h.secret);
    if (own === undefined) delete process.env.LEDUNG_DATA_DIR;
    else process.env.LEDUNG_DATA_DIR = own;
  }
});
