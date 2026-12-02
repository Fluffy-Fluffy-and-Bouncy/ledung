// Claude Code behind the version Ledung was built with (#540; Simon, 2026-12-02, question #2669: "Warn, don't refuse,
// and offer to update"): sessions start with a warning down to the floor, below it they are refused; "Run claude update"
// runs the user's own program's update and reads the version again; a new Ledung runs it once by itself. Every Claude
// Code here is a fake: the real `claude update` never runs in a test.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chooseClaude, CLAUDE_FLOOR, forgetVersions, runClaudeUpdate, type ClaudeChoice, type Lookup } from '../src/runners/claude-program.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { parseConfig } from '../src/config.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { updateLine } from '../web/src/claudeProgram.ts';
import { removeTemp } from './temp.ts';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-claude-update-'));
after(() => removeTemp(base));

const MINE = '/home/sam/.local/bin/claude';
const APP = '/home/sam/.config/Claude/claude-code/2.1.300/claude';

/** A Linux computer whose own Claude Code (or, with `app`, only the desktop app's copy) is at `version`; the SDK wants 2.1.334. */
function computer(version: string, app = false): Lookup {
  const file = app ? APP : MINE;
  return {
    platform: 'linux', env: app ? {} : { PATH: '/home/sam/.local/bin' }, home: '/home/sam',
    stat: (f) => (f === file ? { size: 1, mtimeMs: 1 } : null),
    readText: () => null, realpath: (f) => f,
    listDir: (d) => (app && d === '/home/sam/.config/Claude/claude-code' ? ['2.1.300'] : []),
    versionText: async (p) => (p === file ? `${version} (Claude Code)` : null),
    bundled: null, required: '2.1.334',
  };
}

test('the floor is the version the SDK needed before every publish took the newest (2.1.295)', () => {
  assert.equal(CLAUDE_FLOOR, '2.1.295');
});

test('behind the SDK but at least the floor: sessions run it, with a warning and the update button', async () => {
  forgetVersions();
  const c = await chooseClaude('installed', computer('2.1.333'));
  assert.equal(c.problem, null);
  assert.deepEqual(c.program, { kind: 'installed', path: MINE, version: '2.1.333' });
  assert.equal(c.warning, "Claude Code 2.1.333 is behind the 2.1.334 Ledung was built with; some features may not work until it's updated.");
  assert.equal(c.canUpdate, true);
  // Exactly the floor still runs.
  forgetVersions();
  assert.ok((await chooseClaude('installed', computer('2.1.295'))).program);
});

test('below the floor: refused as before, still with the update button; at the SDK version: no warning', async () => {
  forgetVersions();
  const old = await chooseClaude('installed', computer('2.1.294'));
  assert.equal(old.program, null);
  assert.equal(old.problem, 'Ledung runs your Claude Code, and yours is 2.1.294; Ledung needs 2.1.295 or newer. Update it (`claude update`), then press Check again.');
  assert.equal(old.warning, null);
  assert.equal(old.canUpdate, true);
  forgetVersions();
  const fine = await chooseClaude('installed', computer('2.1.334'));
  assert.equal(fine.warning, null);
  assert.equal(fine.problem, null);
});

test("the desktop app's own copy behind the SDK runs with a warning, but is the app's to update: no button", async () => {
  forgetVersions();
  const c = await chooseClaude('installed', computer('2.1.300', true));
  assert.equal(c.problem, null);
  assert.match(c.warning ?? '', /Claude Code 2\.1\.300 \(the Claude desktop app's own copy\) is behind the 2\.1\.334/);
  assert.equal(c.canUpdate, false);
});

/** A fake Claude Code: a Node program that answers --version from a file and, on `update`, does what `behaviour` says. */
function fakeClaude(name: string, behaviour: 'updates' | 'fails' | 'slow'): { program: string; versionFile: string; runsFile: string } {
  const dir = path.join(base, name);
  fs.mkdirSync(dir, { recursive: true });
  const versionFile = path.join(dir, 'version.txt');
  fs.writeFileSync(versionFile, '2.1.333');
  const program = path.join(dir, 'claude.js');
  const runsFile = path.join(dir, 'runs.txt');
  const done = `fs.writeFileSync(${JSON.stringify(versionFile)}, '2.1.334'); console.log('Successfully updated from 2.1.333 to version 2.1.334');`;
  const update = `fs.appendFileSync(${JSON.stringify(runsFile)}, 'update\\n'); ` + (behaviour === 'updates'
    ? done
    : behaviour === 'slow'
      ? `setTimeout(() => { ${done} }, 600);`
      : `console.error('Error: could not reach the update server'); process.exit(1);`);
  fs.writeFileSync(program, `const fs = require('node:fs');
const arg = process.argv[2];
if (arg === '--version') console.log(fs.readFileSync(${JSON.stringify(versionFile)}, 'utf8') + ' (Claude Code)');
else if (arg === 'update') { ${update} }
else { console.error('unexpected ' + process.argv.slice(2).join(' ')); process.exit(2); }
`);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"commonjs"}');
  return { program, versionFile, runsFile };
}

test('runClaudeUpdate runs `<program> update` without a shell and gives its output', async () => {
  const good = fakeClaude('good', 'updates');
  const ok = await runClaudeUpdate(good.program);
  assert.equal(ok.ok, true);
  assert.match(ok.output, /updated from 2\.1\.333 to version 2\.1\.334/);
  assert.equal(fs.readFileSync(good.versionFile, 'utf8'), '2.1.334');
  const bad = await runClaudeUpdate(fakeClaude('bad', 'fails').program);
  assert.equal(bad.ok, false);
  assert.match(bad.output, /could not reach the update server/);
});

/** A manager whose Claude Code is the fake `program`, chosen as a real computer would (its version read from the program). */
function managerWith(program: string, store = new Store(openDatabase(':memory:'))) {
  const events: { type: string; claudeUpdate?: { state: string } | null }[] = [];
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ userName: 'Simon' }), store, (e) => events.push(e as never)));
  manager.checkSignInWith = async () => ({ state: 'in', method: null, detail: null, checkedAt: 1 });
  const read = async (): Promise<ClaudeChoice> => {
    const version = (await runVersion(program)) ?? null;
    const installed = { kind: 'installed' as const, path: program, version };
    const behind = !!version && version !== '2.1.334';
    return { setting: 'installed', required: '2.1.334', bundled: null, installed, program: installed, problem: null, warning: behind ? `Claude Code ${version} is behind the 2.1.334 Ledung was built with; some features may not work until it's updated.` : null, canUpdate: true, looked: [] };
  };
  manager.chooseClaudeWith = read;
  const ran: string[] = [];
  manager.runClaudeUpdateWith = async (p) => { ran.push(p); return runClaudeUpdate(p); };
  return { manager, events, ran, store };
}

async function runVersion(program: string): Promise<string | null> {
  const { execFileSync } = await import('node:child_process');
  return execFileSync(process.execPath, [program, '--version']).toString().trim().split(' ')[0] ?? null;
}

/** Waits until the update has ended. */
async function settled(manager: SessionManager): Promise<NonNullable<ReturnType<SessionManager['accountsEvent']>['claudeUpdate']>> {
  for (let i = 0; i < 200; i++) {
    const u = manager.accountsEvent().claudeUpdate;
    if (u && u.state !== 'running') return u;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('the update did not end');
}

test('the button runs the update, shows it under way, then the new version, and the warning goes', async () => {
  const { program } = fakeClaude('button', 'updates');
  const { manager, events } = managerWith(program);
  await manager.checkSignIns();
  assert.match(manager.accountsEvent().claudeWarning ?? '', /2\.1\.333 is behind the 2\.1\.334/);
  assert.equal(manager.accountsEvent().claudeCanUpdate, true);
  const started = await manager.updateClaude('button');
  assert.equal(started.update?.state, 'running');
  assert.ok(events.some((e) => e.type === 'accounts' && e.claudeUpdate?.state === 'running'), 'the page is told it is under way');
  const done = await settled(manager);
  assert.deepEqual({ state: done.state, by: done.by, before: done.before, after: done.after, output: done.output }, { state: 'done', by: 'button', before: '2.1.333', after: '2.1.334', output: null });
  assert.equal(manager.accountsEvent().claudeWarning, null);
});

test('after an update the version is read again even when the program file looks unchanged (a launcher or link)', async () => {
  // Found in the try-out: the cache by file size and time kept saying 2.1.333 after the update.
  forgetVersions();
  let version = '2.1.333';
  const look: Lookup = { ...computer('2.1.333'), versionText: async (p) => (p === MINE ? `${version} (Claude Code)` : null) };
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ userName: 'Simon' }), new Store(openDatabase(':memory:')), () => {}));
  manager.checkSignInWith = async () => ({ state: 'in', method: null, detail: null, checkedAt: 1 });
  manager.chooseClaudeWith = (setting) => chooseClaude(setting, look);
  manager.runClaudeUpdateWith = async () => { version = '2.1.334'; return { ok: true, output: 'updated' }; };
  await manager.checkSignIns();
  assert.match(manager.accountsEvent().claudeWarning ?? '', /2\.1\.333/);
  await manager.updateClaude('button');
  const done = await settled(manager);
  assert.equal(done.after, '2.1.334');
  assert.equal(manager.accountsEvent().claudeWarning, null);
});

test('a button press while the automatic update starts, or a double press, joins it: one claude update, not two', async () => {
  // Review finding (#540): the "already running?" check and marking it running were apart by an await.
  const { program, runsFile } = fakeClaude('slow', 'slow');
  const { manager, ran } = managerWith(program);
  await manager.checkSignIns();
  const slowLook = manager.chooseClaudeWith;
  manager.chooseClaudeWith = async (setting) => { await new Promise((r) => setTimeout(r, 100)); return slowLook(setting); };
  const [auto, press, again] = await Promise.all([manager.updateClaude('auto'), manager.updateClaude('button'), manager.updateClaude('button')]);
  assert.deepEqual([auto.update?.state, press.update?.state, again.update?.state], ['running', 'running', 'running']);
  assert.equal(press.update?.by, 'auto', 'the press joined the automatic update');
  // A press once it is running gets the running one too.
  assert.equal((await manager.updateClaude('button')).update?.startedAt, auto.update?.startedAt);
  const done = await settled(manager);
  assert.equal(done.state, 'done');
  assert.deepEqual(ran, [program]);
  assert.equal(fs.readFileSync(runsFile, 'utf8'), 'update\n', 'the fake claude was updated once');
});

test('an update that throws instead of failing still ends as failed, never stuck at running', async () => {
  const { program } = fakeClaude('throws', 'updates');
  const { manager } = managerWith(program);
  await manager.checkSignIns();
  manager.runClaudeUpdateWith = async () => { throw new Error('spawn EACCES'); };
  await manager.updateClaude('button');
  const failed = await settled(manager);
  assert.equal(failed.state, 'failed');
  assert.match(failed.output ?? '', /could not run: spawn EACCES/);
});

test('a failed update says why, and the warning with its button stays', async () => {
  const { program } = fakeClaude('button-fails', 'fails');
  const { manager } = managerWith(program);
  await manager.checkSignIns();
  await manager.updateClaude('button');
  const failed = await settled(manager);
  assert.equal(failed.state, 'failed');
  assert.match(failed.output ?? '', /could not reach the update server/);
  assert.match(manager.accountsEvent().claudeWarning ?? '', /behind/);
  assert.equal(manager.accountsEvent().claudeCanUpdate, true);
});

test('a new Ledung build runs claude update once by itself when Claude Code is behind; the same build never again', async () => {
  const { program } = fakeClaude('auto', 'fails');
  const { manager, ran, store } = managerWith(program);
  assert.equal(await manager.updateClaudeAfterUpgrade('20261202-1100'), 'ran');
  const failed = await settled(manager);
  assert.equal(failed.by, 'auto');
  assert.equal(failed.state, 'failed', 'a failure is shown, and the start went on');
  assert.equal(await manager.updateClaudeAfterUpgrade('20261202-1100'), 'seen');
  // A restart of the same build (a new manager on the same data) doesn't run it again either.
  const again = managerWith(program, store);
  assert.equal(await again.manager.updateClaudeAfterUpgrade('20261202-1100'), 'seen');
  assert.deepEqual([...ran, ...again.ran], [program]);
  // The next build runs it once more.
  assert.equal(await again.manager.updateClaudeAfterUpgrade('20261203-0900'), 'ran');
  await settled(again.manager);
  assert.deepEqual(again.ran, [program]);
});

test('a new Ledung build with Claude Code up to date runs nothing', async () => {
  const fake = fakeClaude('auto-current', 'updates');
  fs.writeFileSync(fake.versionFile, '2.1.334');
  const { manager, ran } = managerWith(fake.program);
  assert.equal(await manager.updateClaudeAfterUpgrade('20261202-1100'), 'not behind');
  assert.deepEqual(ran, []);
});

test("the page's line for an update: under way, done with the new version, already newest, failed", () => {
  const u = { by: 'button' as const, startedAt: 1, endedAt: 2, before: '2.1.333', after: null, output: null };
  const at = () => '11:30';
  assert.equal(updateLine({ ...u, state: 'running', endedAt: null }, at), 'Updating Claude Code from 2.1.333…');
  assert.equal(updateLine({ ...u, state: 'done', after: '2.1.334' }, at), "claude update finished at 11:30: Claude Code 2.1.333 → 2.1.334. New sessions use it; running ones keep theirs.");
  assert.equal(updateLine({ ...u, state: 'done', before: '2.1.334', after: '2.1.334' }, at), 'claude update finished at 11:30: Claude Code 2.1.334 was already its newest.');
  assert.equal(updateLine({ ...u, by: 'auto', state: 'failed', output: 'Error' }, at), 'claude update failed at 11:30, run by itself after Ledung was updated. Claude Code is still 2.1.333:');
});

test('with "bundled" there is nothing to update: the button is refused', async () => {
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ userName: 'Simon', claudeExecutable: 'bundled' }), new Store(openDatabase(':memory:')), () => {}));
  manager.runClaudeUpdateWith = async () => { throw new Error('must not run'); };
  await assert.rejects(manager.updateClaude('button'), /nothing to update/);
});
