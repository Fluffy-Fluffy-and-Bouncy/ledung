// The Ledung Helper updates Ledung when asked (issue #717): it says which version is installed and which it would
// install, the update runs only on the person's Allow for that very version, and it is Settings → About's own update.
// It also names what it sees but can't change, with where the person changes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HelperUpdate, updateStatus, updateTarget, type UpdatePort } from '../src/sessions/helper-update.ts';
import { BROWSER_SETTINGS, notYoursList, SECRET_SETTINGS } from '../src/sessions/helper-settings.ts';
import type { UpdateView } from '../src/shared/protocol.ts';

const view = (o: Partial<UpdateView> = {}): UpdateView => ({
  available: false, canRestart: true, running: null, check: null, checkError: null, checking: false, steps: [], updating: false, refused: null, restarting: false, ...o,
});
/** An npm install of 3.14.0 whose Dev channel offers 3.15.0, checked. */
const npmBehind = () => view({ npm: { version: '3.14.0' }, channel: 'dev', npmCheck: { checkedAt: 't', channel: 'dev', offered: '3.15.0', upToDate: false } });

/** A port that records each update it is asked to run; the view is what Settings → About would show. */
function port(v: () => UpdateView) {
  const runs: number[] = [];
  const expected: string[] = [];
  const p: UpdatePort = { view: v, check: async () => v(), run: (to) => { runs.push(1); expected.push(to); return { ...v(), updating: true }; } };
  return { p, runs, expected };
}

test('the update an npm install would run: from the installed version to the channel\'s, or why none', () => {
  const t = updateTarget(npmBehind());
  assert.ok(!('problem' in t));
  assert.equal(t.from, '3.14.0');
  assert.equal(t.to, '3.15.0');
  assert.match(updateStatus(npmBehind()), /Installed: v?3\.14.*Newest: v?3\.15.*update_ledung with to "3\.15\.0"/);
  // Nothing to run: up to date, not checked yet, or it can't restart itself.
  assert.match((updateTarget(view({ npm: { version: '3.15.0' }, npmCheck: { checkedAt: 't', channel: 'dev', offered: '3.15.0', upToDate: true } })) as { problem: string }).problem, /already the newest/);
  assert.match((updateTarget(view({ npm: { version: '3.14.0' } })) as { problem: string }).problem, /check_ledung_update first/);
  assert.match((updateTarget({ ...npmBehind(), canRestart: false }) as { problem: string }).problem, /cannot restart itself/);
  assert.match((updateTarget({ ...npmBehind(), updating: true }) as { problem: string }).problem, /already running/);
});

test('a clone install updates to main\'s commit; one run from a source folder has nothing to update', () => {
  const clone = view({ available: true, running: { commit: 'aaaaaaa111', source: '/src' }, check: { checkedAt: 't', latest: 'bbbbbbb222', commitKnown: true, behind: 2, upToDate: false, changes: ['A new thing (#1)'] } });
  const t = updateTarget(clone);
  assert.ok(!('problem' in t));
  assert.equal(t.from, 'aaaaaaa');
  assert.equal(t.to, 'bbbbbbb');
  assert.match(updateStatus(clone), /main at bbbbbbb \(2 changes newer\).*What is new: A new thing \(#1\)/);
  assert.match(updateStatus(view({ reason: 'This Ledung runs straight from a source folder.' })), /No update to run: This Ledung runs straight from a source folder/);
});

test('update_ledung is refused without the person\'s Allow, and runs Settings → About\'s update with it, once', () => {
  const { p, runs } = port(npmBehind);
  const u = new HelperUpdate(() => p);
  // The hook never lets it through: it asks, naming both versions and the restart.
  const d = u.decide({ to: '3.15.0' });
  assert.ok('ask' in d);
  assert.match(d.ask, /^updating Ledung from v?3\.14\S* to v?3\.15\S*; Ledung restarts when it is installed/);
  // No Allow: refused, and nothing ran.
  assert.throws(() => u.run('h1', { to: '3.15.0' }, 'Ada'), /runs only on Ada's Allow .* nothing was updated/);
  assert.equal(runs.length, 0);
  // Another helper's Allow, or an Allow for another version, is not this one's.
  u.approved('h2', { to: '3.15.0' });
  u.approved('h1', { to: '3.16.0' });
  assert.throws(() => u.run('h1', { to: '3.15.0' }, 'Ada'), /did not allow it/);
  assert.equal(runs.length, 0);
  // The Allow: the update runs, once; the Allow is used up.
  u.approved('h1', { to: '3.15.0' });
  assert.match(u.run('h1', { to: '3.15.0' }, 'Ada'), /^Started updating Ledung from v?3\.14\S* to v?3\.15\S*/);
  assert.equal(runs.length, 1);
  assert.throws(() => u.run('h1', { to: '3.15.0' }, 'Ada'), /did not allow it/);
  assert.equal(runs.length, 1);
});

test('the updater is told the version allowed, and an Allow whose call never came lapses', () => {
  let now = 0;
  const { p, runs, expected } = port(npmBehind);
  const u = new HelperUpdate(() => p, () => now);
  u.approved('h1', { to: '3.15.0' });
  assert.match(u.run('h1', { to: '3.15.0' }, 'Ada'), /^Started/);
  // The updater refuses for itself when npm offers another by the time it asks (update-channel.test.ts).
  assert.deepEqual(expected, ['3.15.0']);
  // An Allow ten minutes old is no longer one.
  u.approved('h1', { to: '3.15.0' });
  now += 10 * 60_000;
  assert.throws(() => u.run('h1', { to: '3.15.0' }, 'Ada'), /did not allow it/);
  assert.equal(runs.length, 1);
});

test('an update that no longer matches what the person allowed, or cannot run, is refused and runs nothing', () => {
  let v = npmBehind();
  const { p, runs } = port(() => v);
  const u = new HelperUpdate(() => p);
  // A version it has not been shown is refused before anyone is asked.
  assert.match((u.decide({ to: '3.99.0' }) as { deny: string }).deny, /newest is now v?3\.15/);
  assert.match((u.decide({}) as { deny: string }).deny, /give to/);
  // Allowed for 3.15, but the channel now offers 3.16: not what they allowed.
  u.approved('h1', { to: '3.15.0' });
  v = { ...npmBehind(), npmCheck: { checkedAt: 't', channel: 'dev', offered: '3.16.0', upToDate: false } };
  assert.throws(() => u.run('h1', { to: '3.15.0' }, 'Ada'), /newest changed to v?3\.16.*nothing was updated/);
  // The updater's own refusal is passed on.
  v = npmBehind();
  const refusing: UpdatePort = { ...p, run: () => ({ ...npmBehind(), refused: 'A check for updates is still running.' }) };
  const r = new HelperUpdate(() => refusing);
  r.approved('h1', { to: '3.15.0' });
  assert.throws(() => r.run('h1', { to: '3.15.0' }, 'Ada'), /did not start: A check for updates is still running/);
  // No updater at all: nothing to ask about.
  assert.match((new HelperUpdate(() => null).decide({ to: '3.15.0' }) as { deny: string }).deny, /not available/);
  assert.equal(runs.length, 0);
});

test('what the helper sees but cannot change: every secret and browser setting, each with where the person changes it', () => {
  const list = notYoursList();
  assert.ok(list.length >= SECRET_SETTINGS.length + BROWSER_SETTINGS.length);
  for (const s of SECRET_SETTINGS) assert.ok(list.some((l) => l.includes(s.label) && l.includes(s.where)), s.id);
  // Each line names a place in the page.
  for (const l of list) assert.match(l, /: (Settings → |that project's page)/, l);
  for (const l of ['Appearance', 'Autocorrect', 'Compact sidebar', 'Start Ledung at sign-in', 'Restart Ledung', 'lockdown']) assert.ok(list.some((x) => x.includes(l)), l);
});
