// Waiting for you's filter chips (issue #522): a click on a project shows it alone, All shows every project not
// hidden, and hiding is only the Hide… menu's tick, never a click on a name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterShows, nextProject, readFilter, showOnly, switchAll, toggleHidden, usableFilter, writeFilter, type Filter } from '../web/src/waitingLists.ts';
import { focusFilter, showAll } from '../web/src/waitingFocus.ts';

const PROJECTS = ['Orchard', 'Lantern', 'Quarry', 'Willow'];
const ALL: Filter = { mode: 'all', one: '', hidden: [] };
const shows = (f: Filter) => PROJECTS.filter((p) => filterShows(f, p));

test('with All shown, one click on a project shows only it', () => {
  const f = showOnly(ALL, 'Quarry');
  assert.deepEqual(shows(f), ['Quarry']);
  assert.deepEqual(f, { mode: 'one', one: 'Quarry', hidden: [] });
});

test('one click on All brings back every project, the hidden list as it was', () => {
  const hidden: Filter = { mode: 'all', one: '', hidden: ['Willow'] };
  assert.deepEqual(shows(hidden), ['Orchard', 'Lantern', 'Quarry']);
  const alone = showOnly(hidden, 'Lantern');
  assert.deepEqual(alone.hidden, ['Willow'], 'showing one project keeps the hidden list');
  const back = showAll(alone);
  assert.deepEqual(shows(back), ['Orchard', 'Lantern', 'Quarry']);
  assert.deepEqual(back.hidden, ['Willow']);
});

test('a hidden project can still be shown alone, and stays hidden from All', () => {
  const f = showOnly({ mode: 'all', one: '', hidden: ['Willow'] }, 'Willow');
  assert.deepEqual(shows(f), ['Willow']);
  assert.deepEqual(shows(showAll(f)), ['Orchard', 'Lantern', 'Quarry']);
});

test('clicking the lit project again changes nothing', () => {
  const f = showOnly(ALL, 'Quarry');
  assert.deepEqual(showOnly(f, 'Quarry'), f);
});

test("the Hide… tick hides and shows a project in All, and never changes what is shown alone", () => {
  const hidden = toggleHidden(ALL, 'Willow');
  assert.deepEqual(hidden, { mode: 'all', one: '', hidden: ['Willow'] });
  assert.deepEqual(toggleHidden(hidden, 'Willow'), ALL);
  const alone = showOnly(ALL, 'Quarry');
  const ticked = toggleHidden(alone, 'Quarry');
  assert.deepEqual(shows(ticked), ['Quarry'], 'Quarry stays shown alone');
  assert.deepEqual(ticked.hidden, ['Quarry']);
});

test('a kept project that is gone shows All, without losing the hidden list', () => {
  const gone: Filter = { mode: 'one', one: 'Removed', hidden: ['Willow'] };
  assert.deepEqual(usableFilter(gone, PROJECTS), { mode: 'all', one: 'Removed', hidden: ['Willow'] });
  const kept: Filter = { mode: 'one', one: 'Quarry', hidden: [] };
  assert.equal(usableFilter(kept, PROJECTS), kept);
});

test('key A switches between All and the last project shown alone; key P steps to the next project', () => {
  const alone = showOnly(ALL, 'Quarry');
  const all = switchAll(alone, PROJECTS);
  assert.equal(all.mode, 'all');
  assert.deepEqual(switchAll(all, PROJECTS), alone, 'back to Quarry');
  assert.deepEqual(switchAll(ALL, PROJECTS), { mode: 'one', one: 'Orchard', hidden: [] }, 'none kept: the first');
  assert.equal(nextProject(alone, PROJECTS).one, 'Willow');
  assert.equal(nextProject(nextProject(alone, PROJECTS), PROJECTS).one, 'Orchard', 'wraps round');
  assert.equal(nextProject(ALL, []), ALL);
});

test("a badge's project (issue #322) is lit for the visit; a chip click from there keeps the hidden list", () => {
  const saved: Filter = { mode: 'all', one: '', hidden: ['Willow'] };
  const visit = focusFilter(saved, { project: 'Lantern', sessions: [], from: 'Lantern' });
  assert.deepEqual(shows(visit), ['Lantern']);
  assert.deepEqual(showOnly(visit, 'Orchard'), { mode: 'one', one: 'Orchard', hidden: ['Willow'] });
  assert.deepEqual(showAll(saved), saved, 'All from the visit is the kept All');
});

test('the kept filter keeps its shape in the browser', () => {
  const store = new Map<string, string>();
  const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  writeFilter(s, toggleHidden(showOnly(ALL, 'Quarry'), 'Willow'));
  assert.deepEqual(JSON.parse(store.get('ledung.waitingFilter')!), { mode: 'one', one: 'Quarry', hidden: ['Willow'] });
  assert.deepEqual(readFilter(s), { mode: 'one', one: 'Quarry', hidden: ['Willow'] });
});
