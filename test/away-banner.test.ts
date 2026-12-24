// Away mode on every view (issue #274): set through the remote, it reached the computer's page but showed only beside
// a manager's ⚙, so with anything else open the page looked unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { awayBannerShown, managersNotInAuto } from '../web/src/awayBanner.ts';
import { HELPER, type AwayInfo, type SessionInfo } from '../src/shared/protocol.ts';

const away: AwayInfo = { since: 0, until: 8 * 3600_000, allow: ['merge', 'devShip'] };

test('while away the banner shows with no session open, and on a worker or a chat: no manager needed (#274)', () => {
  assert.equal(awayBannerShown(away, null), true, 'the list, Overview, the board, Settings, Waiting for you');
  assert.equal(awayBannerShown(away, { role: 'session' }), true, 'a worker session or a chat');
});

test('a manager keeps its header marker instead, and nothing shows when not away (#274, question #227)', () => {
  assert.equal(awayBannerShown(away, { role: 'manager' }), false);
  for (const open of [null, { role: 'session' as const }, { role: 'manager' as const }]) assert.equal(awayBannerShown(null, open), false);
});

test('#816: going away names the running managers that are not in Auto, and nobody else', () => {
  const s = (project: string, over: Partial<SessionInfo> = {}) => ({ project, role: 'manager', status: 'idle', permissionMode: 'default', provider: 'claude', ...over }) as SessionInfo;
  const named = managersNotInAuto([
    s('Zeta'), s('Alpha', { permissionMode: 'acceptEdits', status: 'running' }), s('Mid', { permissionMode: 'plan' }),
    s('InAuto', { permissionMode: 'auto' }), s('Ended', { status: 'ended' }), s('Stopping', { status: 'stopping' }),
    s('Worker', { role: 'session' }), s('Codex', { provider: 'codex' }), s(HELPER),
  ]);
  assert.deepEqual(named.map((x) => x.project), ['Alpha', 'Mid', 'Zeta']);
});
