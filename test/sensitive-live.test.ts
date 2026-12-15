// A project's sensitive list saved while its sessions run (issue #650): the save hands every running session of that
// project the new list, the config's patterns with the project's, at once, so a Codex manager's hook holds a pattern
// added mid-run on its next command (test/codex-manager.test.ts shows the session's side). Sessions of other projects,
// and saves that leave the list as it was, are left alone. The running sessions are stand-ins that record what they are
// given, as in test/signature.test.ts: what is tested is the manager's hand-over.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.ts';
import type { ProjectConfig } from '../src/config.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { removeTemp } from './temp.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-sensitive-live-')));
process.env.HOME = base;
process.env.LEDUNG_DATA_DIR = path.join(base, 'data');
fs.mkdirSync(process.env.LEDUNG_DATA_DIR, { recursive: true });
const made: SessionManager[] = [];
after(() => {
  for (const manager of made) manager.detachAll();
  try {
    removeTemp(base);
  } catch {
    // Left in the temp folder.
  }
});

const GLOBAL = String.raw`\bkubectl\b`;

/** A Ledung with two projects whose sessions never start, and the config's own sensitive command. */
function ledung() {
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({
    userName: 'Martin', browseRoots: [base], chats: { folder: base },
    sensitive: { commandPatterns: [GLOBAL], pathPatterns: ['\\.secret$'] },
    projects: [{ name: 'shop', runner: 'local', path: base }, { name: 'other', runner: 'local', path: base }],
  }), store, () => {}));
  made.push(manager);
  return manager;
}

test("a sensitive list saved while a project's sessions run reaches each of them at once, with the config's patterns; other projects' and unchanged saves don't (#650)", () => {
  const manager = ledung();
  const given: { id: string; rules: { commandPatterns: string[]; pathPatterns: string[]; mcpTools: string[] } }[] = [];
  const live = (manager as unknown as { live: Map<string, unknown> }).live;
  const stand = (id: string, project: string) => ({ id, info: { project }, refreshSignature: async () => {}, setSensitive: (rules: never) => given.push({ id, rules }) });
  live.set('cm', stand('cm', 'shop'));
  live.set('w1', stand('w1', 'shop'));
  live.set('o1', stand('o1', 'other'));
  try {
    const save = (commandPatterns: string[], more: Partial<ProjectConfig> = {}) => manager.updateProject('shop', {
      name: 'shop', runner: 'local', path: base, sensitive: { commandPatterns, pathPatterns: [], mcpTools: [] }, ...more,
    } as ProjectConfig);
    // Added: both running sessions of shop get the config's pattern and the new one; other's session nothing.
    save([String.raw`\bhostname\b`]);
    assert.deepEqual(given.map((g) => g.id), ['cm', 'w1']);
    for (const g of given) assert.deepEqual(g.rules, { commandPatterns: [GLOBAL, String.raw`\bhostname\b`], pathPatterns: ['\\.secret$'], mcpTools: [] });
    // A save that leaves the list as it was hands nothing over (positive branch above: the same save shape did).
    save([String.raw`\bhostname\b`], { model: 'claude-haiku-5-5' } as Partial<ProjectConfig>);
    assert.equal(given.length, 2, 'the list did not change');
    // Taken out: the config's pattern stays, the project's is gone.
    save([]);
    assert.deepEqual(given.slice(2).map((g) => g.id), ['cm', 'w1']);
    for (const g of given.slice(2)) assert.deepEqual(g.rules.commandPatterns, [GLOBAL]);
  } finally {
    live.clear();
  }
});
