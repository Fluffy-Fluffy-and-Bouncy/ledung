// A project's boards in the page's settings (issue #755): the form from the board status, with one board exactly as
// before and several as a list; what counts as a change; what can't be saved; and removing a board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blankBoard, boardBlocked, boardChanges, boardFormOf, boardsToApi, removeBoard } from '../web/src/boardForm.ts';
import type { BoardStatus } from '../src/shared/protocol.ts';

const status = (projects: BoardStatus['projects'], desks: Record<string, string> = {}): BoardStatus => ({
  configured: true, identity: 'me', unread: {}, projects,
  boards: Object.entries(desks).map(([repo, frontDesk]) => ({
    repo, backend: 'fake', state: 'ok', identity: 'me', error: null, lastPollAt: 1, nextPollAt: 2, projects: [frontDesk], frontDesk, ignored: [], quiet: 0, paused: [],
  })),
});

test('one board shows as it always did: its repo, allowlist, channels, and the front desk from the repo', () => {
  const one = status({ P: { enabled: true, repo: 'org/a', allow: ['alice'], channels: ['#ops'], ignored: [] } }, { 'org/a': 'P' });
  assert.deepEqual(boardFormOf(one, 'P'), { boards: [{ enabled: true, repo: 'org/a', allow: ['alice'], channels: '#ops', frontDesk: true }] });
  // No setting yet, or no status: one board not chosen.
  assert.deepEqual(boardFormOf(one, 'Q'), { boards: [blankBoard()] });
  assert.deepEqual(boardFormOf(null, 'P'), { boards: [blankBoard()] });
});

test('several boards show as a list, each with its own front desk', () => {
  const two = status({
    P: {
      enabled: true, repo: 'org/a', allow: ['alice'], channels: [], ignored: [],
      boards: [
        { enabled: true, repo: 'org/a', allow: ['alice'], channels: [], frontDesk: false, ignored: [] },
        { enabled: false, repo: 'org/b', allow: ['bob'], channels: ['#home'], frontDesk: true, ignored: [] },
      ],
    },
  });
  assert.deepEqual(boardFormOf(two, 'P').boards, [
    { enabled: true, repo: 'org/a', allow: ['alice'], channels: '', frontDesk: false },
    { enabled: false, repo: 'org/b', allow: ['bob'], channels: '#home', frontDesk: true },
  ]);
});

test('changes: per field of each board, and once for a board added or removed', () => {
  const a = { enabled: true, repo: 'org/a', allow: ['alice'], channels: '#ops', frontDesk: true };
  const saved = { boards: [a] };
  assert.equal(boardChanges({ boards: [{ ...a, allow: ['Alice'], channels: 'ops' }] }, saved), 0, 'the same login and channel written another way');
  assert.equal(boardChanges({ boards: [{ ...a, enabled: false, allow: [] }] }, saved), 2);
  const added = { boards: [a, blankBoard()] };
  assert.equal(boardChanges(added, saved), 1);
  assert.equal(boardChanges({ boards: [a, { ...blankBoard(), repo: 'org/b' }] }, saved), 1);
  assert.equal(boardChanges(saved, added), 1, 'removed');
});

test('blocked: a repo not owner/name, on with no repo, a board without a repo beside others, a repo twice', () => {
  const a = { enabled: true, repo: 'org/a', allow: [], channels: '', frontDesk: false };
  assert.equal(boardBlocked({ boards: [a] }), null);
  assert.equal(boardBlocked({ boards: [blankBoard()] }), null, 'a lone board not chosen can be saved (the board off)');
  assert.match(boardBlocked({ boards: [{ ...a, repo: 'nope' }] })!, /owner\/name/);
  assert.match(boardBlocked({ boards: [{ ...a, repo: '' }] })!, /Name the board repository/);
  assert.match(boardBlocked({ boards: [a, blankBoard()] })!, /every board, or remove the one without/);
  assert.match(boardBlocked({ boards: [a, { ...a, repo: 'Org/A' }] })!, /Org\/A is listed twice/);
  assert.equal(boardBlocked({ boards: [a, { ...a, repo: 'org/b' }] }), null);
});

test('what is sent, and removing boards down to none', () => {
  const a = { enabled: true, repo: ' org/a ', allow: ['alice'], channels: '#ops, #dev', frontDesk: true };
  const b = { enabled: false, repo: 'org/b', allow: [], channels: '', frontDesk: false };
  assert.deepEqual(boardsToApi({ boards: [a, b] }), [
    { enabled: true, repo: 'org/a', allow: ['alice'], channels: ['#ops', '#dev'], frontDesk: true },
    { enabled: false, repo: 'org/b', allow: [], channels: [], frontDesk: false },
  ]);
  assert.deepEqual(boardsToApi({ boards: [{ ...blankBoard(), frontDesk: true }] }), [{ enabled: false, repo: null, allow: [], channels: [], frontDesk: false }], 'no desk without a repo');
  assert.deepEqual(removeBoard({ boards: [a, b] }, 0), { boards: [b] });
  assert.deepEqual(removeBoard({ boards: [b] }, 0), { boards: [blankBoard()] }, 'the last one leaves a board not chosen');
});
