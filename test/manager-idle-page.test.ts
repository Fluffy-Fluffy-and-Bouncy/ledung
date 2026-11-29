// The page's half of issue #524: each project's settings switch its manager's idle stop on, off by default and 3 h
// when switched on (Martin, Ledung question #1315); and an idle-stopped manager shows as asleep, not gone, in the
// sidebar, since any wake-up resumes it. The values come from the issue's Done bullets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ProjectInfo, SessionInfo } from '../src/shared/protocol.ts';
import { asleep, idleReason } from '../src/shared/idle-stop.ts';
import { changedFields, emptySettings, FIELD_GROUP, MANAGER_IDLE_DEFAULT_MINUTES, settingsOf, toApi } from '../web/src/projects/projectSettings.ts';
import { shipMode } from '../web/src/components/shipMode.ts';
import { rowStatus } from '../web/src/statusDot.ts';
import { statusLabel } from '../web/src/sessionStatus.ts';

const PROJECT = {
  name: 'Demo', runner: 'local', where: '/home/demo', account: null, model: null, managerModel: null, permissionMode: null, managerGrant: null, projectToolsUnasked: false,
  profiles: { manager: null, session: null }, skills: {}, sensitive: { commandPatterns: [], pathPatterns: [], mcpTools: [] }, devShipCommand: null, tickets: null,
  questionTiers: [], extraFolders: [], workflow: null, lockdown: { level: 'off', board: false, remoteControl: false }, managerId: null, createdAt: 0,
} as unknown as ProjectInfo;

test('#524: the manager idle stop is off by default and sent only when on, as whole minutes; 3 h when switched on', () => {
  assert.equal(MANAGER_IDLE_DEFAULT_MINUTES, 180);
  const off = settingsOf({ ...PROJECT });
  assert.equal(off.managerIdleStopMinutes, '');
  assert.equal('managerIdleStopMinutes' in toApi(off, null), false, 'off: left out, so the project keeps the default');
  assert.equal(emptySettings('New').managerIdleStopMinutes, '', 'Add project starts with it off');
  const on = { ...off, managerIdleStopMinutes: String(MANAGER_IDLE_DEFAULT_MINUTES) };
  assert.equal(toApi(on, null).managerIdleStopMinutes, 180);
  assert.deepEqual(changedFields(off, on), ['managerIdleStopMinutes']);
  assert.equal(FIELD_GROUP.managerIdleStopMinutes, 'general');
  // A project that has it shows it again as saved.
  assert.equal(settingsOf({ ...PROJECT, managerIdleStopMinutes: 90 }).managerIdleStopMinutes, '90');
});

const session = (more: Partial<SessionInfo>) => ({
  id: 'm', project: 'Demo', title: 'Manager: Demo', parentId: null, status: 'idle', role: 'manager', archivedAt: null, position: null, createdAt: 0,
  backgroundTasks: 0, paused: false, clearDue: null, clearedAt: null, endReason: null, ...more,
}) as unknown as SessionInfo;

// The ship and the muted title changed in #527 (Martin, Ledung question #1337: greyed out, an empty sea, not a ship).
test('#524: an idle-stopped manager is asleep in the sidebar: an empty sea, a muted row, its label says a message resumes it', () => {
  const sleeping = session({ status: 'ended', endReason: idleReason(180) });
  assert.equal(asleep(sleeping), true);
  assert.deepEqual(shipMode(sleeping, []), { kind: 'asleep', clearedAt: null });
  assert.deepEqual(rowStatus(false, sleeping), { dot: false, tooltip: 'Asleep: the next message resumes it', ended: true });
  assert.equal(statusLabel(sleeping), 'Asleep: the next message resumes it');
  // Stopped otherwise, or a session idle-stopped: ended, as before (the positive branch of the same probes).
  for (const gone of [session({ status: 'ended', endReason: 'Stopped by Simon.' }), session({ status: 'ended', role: 'session', endReason: idleReason(60) })]) {
    assert.equal(asleep(gone), false);
    assert.deepEqual(shipMode(gone, []), { kind: 'sunk', clearedAt: null });
    assert.deepEqual(rowStatus(false, gone), { dot: false, tooltip: 'Ended', ended: true });
    assert.equal(statusLabel(gone), 'Ended');
  }
});

// Issue #527: an asleep manager reads "stopped, but listening": greyed out like an ended session, an empty sea in place
// of the ship, which comes back on waking; an idle manager keeps its standing ship and a normal title. Values from the
// issue's Done bullets.
test('#527: an asleep manager is greyed out with an empty sea; idle and woken managers keep their ship', () => {
  const sleeping = session({ status: 'ended', endReason: idleReason(180) });
  // Bullet 1: the title is muted, as an ended session's is.
  const ended = session({ status: 'ended', endReason: 'Stopped by Simon.' });
  assert.equal(rowStatus(false, ended).ended, true);
  assert.equal(rowStatus(false, sleeping).ended, true);
  // Bullet 2: its own mode, apart from the idle ship and from a sunk one (which the session list hides).
  const mode = shipMode(sleeping, []);
  assert.equal(mode?.kind, 'asleep');
  assert.notEqual(mode?.kind, shipMode(session({ status: 'idle' }), [])?.kind);
  assert.notEqual(mode?.kind, shipMode(ended, [])?.kind);
  // Still asleep while sessions it started are open: no fleet beside an empty sea.
  assert.equal(shipMode(sleeping, [session({ id: 'w', role: 'session', parentId: 'm', status: 'running' })])?.kind, 'asleep');
  // Bullet 3: woken (a resumed manager waits in 'starting', then works), the ship is back.
  for (const status of ['starting', 'running'] as const) {
    const woken = session({ status, endReason: idleReason(180) });
    assert.equal(asleep(woken), false);
    assert.notEqual(shipMode(woken, [])?.kind, 'asleep');
    assert.equal(rowStatus(false, woken).ended, false);
  }
  // Bullet 4: an idle manager stands, title not muted.
  const idle = session({ status: 'idle' });
  assert.deepEqual(shipMode(idle, []), { kind: 'stopped', behind: 'none', clearedAt: null });
  assert.deepEqual(rowStatus(false, idle), { dot: false, tooltip: 'Ready', ended: false });
});
