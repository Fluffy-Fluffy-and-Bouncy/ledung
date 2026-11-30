// #531: Ledung has no limit on how many sessions work at once (Martin, 2026-11-30, Ledung question #1493: "I belive
// there should not be a limit in ledung at all"). Before it, step 6's default of 10 (or the Machine panel's stored
// value) made the eleventh working session wait. The figures below follow from the issue's Done bullets: 30 sessions
// working and an old stored limit of 2 must still let one more start, an old config's maxWorkingSessions must load,
// and machine_status and the Helper must name no count limit. That a resource limit still holds work in its line,
// by priority and with Start now, is covered unchanged in test/resource-limits.test.ts ("reserve: go at once…",
// "the line goes by priority then age…", "under a memory limit a new session waits for room…").
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { planSetting, SettingRefused, type SettingsCtx } from '../src/sessions/helper-settings.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-no-count-limit-')));
const home = path.join(base, 'home');
process.env.USERPROFILE = home;
process.env.HOME = home;
process.env.LEDUNG_DATA_DIR = path.join(home, 'ledung-data');
fs.mkdirSync(process.env.LEDUNG_DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(home, 'shop'), { recursive: true });

const made: SessionManager[] = [];
/** The stand-ins put in a manager's live sessions: taken out before detachAll, which they can't answer, even after a failed assert. */
const standIns: Map<string, unknown>[] = [];
after(() => {
  for (const l of standIns) l.clear();
  for (const m of made) m.detachAll();
  removeTemp(base);
});

test('#531: an old config with maxWorkingSessions loads and ignores it; a wrong known setting is still refused', () => {
  for (const old of [3, 10, 'many']) {
    const c = parseConfig({ userName: 'Simon', maxWorkingSessions: old }) as unknown as Record<string, unknown>;
    assert.equal('maxWorkingSessions' in c, false, `maxWorkingSessions ${String(old)} is ignored`);
  }
  // The positive branch: the parse still checks the settings it knows, so the line above is not a parse that checks nothing.
  assert.throws(() => parseConfig({ userName: 'Simon', port: 'many' }), /port/);
});

test('#531: with 30 sessions working and an old stored limit of 2, one more may still start; machine_status names no limit', () => {
  const store = new Store(openDatabase(':memory:'));
  // The page's limit as an older Ledung kept it in the database.
  store.setMeta('max-working-sessions', '2');
  const config = parseConfig({ userName: 'Simon', browseRoots: [home], projects: [{ name: 'shop', runner: 'local', path: path.join(home, 'shop') }] });
  const manager = refuseRealSignInStores(new SessionManager(config, store, () => {}));
  made.push(manager);
  const lead = 'lead';
  store.createSession({ id: lead, project: 'shop', runner: 'local', title: 'Manager: shop', parentId: null, permissionMode: 'default', role: 'manager' });
  const live = (manager as unknown as { live: Map<string, unknown> }).live;
  standIns.push(live);
  for (let i = 0; i < 30; i++) {
    const id = `w${i}`;
    store.createSession({ id, project: 'shop', runner: 'local', title: `Worker ${i}`, parentId: lead, permissionMode: 'default' });
    store.updateSession(id, { status: 'running' });
    // Stands in for a running Session: the working count reads its id and whether a usage stop holds it at a tool call.
    live.set(id, { id, heldAtToolCall: false });
  }
  store.createSession({ id: 'new', project: 'shop', runner: 'local', title: 'New', parentId: lead, permissionMode: 'default' });

  const machine = manager.machine() as unknown as Record<string, unknown>;
  // The positive branch: all 30 count as working, so a count limit of 2 (or the old default 10) would be reached.
  assert.equal(machine.working, 30);
  assert.equal('limit' in machine, false, 'the machine figures carry no limit');
  const gate = (manager as unknown as { gate: { mayStart(id: string): boolean } }).gate;
  assert.equal(gate.mayStart('new'), true, 'no count limit holds the 31st session');

  const status = (manager as unknown as { management: { machineStatus(id: string): string } }).management.machineStatus(lead);
  assert.match(status, /^Sessions working: 30\.$/m);
  assert.match(status, /Resource limits for the whole PC: none set/);
  assert.doesNotMatch(status, /limit of|of a limit|Waiting for a place/);
});

test("#531: the Helper has no working-limit setting and says why when asked for one; an unknown setting still isn't one", () => {
  const ctx = {} as SettingsCtx;
  for (const id of ['workingLimit', 'maxWorkingSessions']) {
    assert.throws(() => planSetting(ctx, id, 4), (e: Error) => e instanceof SettingRefused && /no limit on how many sessions work at once/.test(e.message), id);
  }
  assert.throws(() => planSetting(ctx, 'noSuchThing', 4), /There is no setting "noSuchThing"/);
});
