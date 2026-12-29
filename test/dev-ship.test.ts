// A manager reads its own sensitive list and dev ship pattern (issue #311), and its start checks the dev ship command
// its workflow's project config documents against that pattern (issue #263).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.ts';
import { devShipMismatch, documentedDevShip } from '../src/sessions/dev-ship.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { unaskedTool } from '../src/sessions/session.ts';
import { configValues } from '../src/sessions/start-reading.ts';
import { ledungToolServer, type ManagerHandlers, type ToolHandlers } from '../src/sessions/tools.ts';
import type { ServerEvent } from '../src/shared/protocol.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { removeTemp } from './temp.ts';

const row = (value: string) => `# Config\n\n| Key | Value |\n|---|---|\n| \`OTHER\` | x |\n| \`DEV_SHIP_CMD\` | ${value} |\n`;

test('#263: the documented dev ship command is read out of its row, prose around it or not', () => {
  assert.equal(documentedDevShip(row('npm run ship:dev')), 'npm run ship:dev');
  assert.equal(documentedDevShip(row('`npm run ship:dev`')), 'npm run ship:dev');
  assert.equal(documentedDevShip(row('**From `main`** only: `make ship -j` (`-n` for a dry run); before that `npm run old`')), 'make ship -j');
  assert.equal(documentedDevShip(row('`./ship`, from `main`')), './ship');
  assert.equal(documentedDevShip(row('`ship a \\| b`')), 'ship a | b');
  // None, said or not there, and one with a blank to fill in: nothing to check.
  for (const none of ['none', '`none`', 'None — published by hand with `npm publish x`', 'n/a', '-', '—', '', '`npm run ship -- <version>`']) assert.equal(documentedDevShip(row(none)), null, none);
  assert.equal(documentedDevShip('# Config\n'), null);
  assert.equal(documentedDevShip(null), null);
  // The rows other parts read are as before: no backticks or stars.
  assert.equal(configValues(row('**on**: `a b`')).get('DEV_SHIP_CMD'), 'on: a b');
});

test('#263: the documented command is judged as away mode judges it', () => {
  const doc = row('`npm run ship:dev`');
  assert.equal(devShipMismatch(doc, '^npm run ship:dev$'), null);
  assert.equal(devShipMismatch(row('`cd ../ship && npm run ship:dev`'), 'npm run ship:dev'), null, 'a cd before it is let through');
  assert.deepEqual(devShipMismatch(doc, '^npm run old$'), { command: 'npm run ship:dev', pattern: '^npm run old$' });
  assert.deepEqual(devShipMismatch(doc, 'npm run ship'), { command: 'npm run ship:dev', pattern: 'npm run ship' }, 'a part is not a match');
  assert.equal(devShipMismatch(doc, null), null, 'no pattern: the project lets no dev ship through, on purpose');
});

const anyManager = new Proxy({}, { get: () => () => '' }) as ManagerHandlers;
const toolNames = (h: ToolHandlers) => Object.keys((ledungToolServer(h).instance as unknown as { _registeredTools: Record<string, unknown> })._registeredTools);

test('#311: every manager has sensitive_list, unasked and at every lockdown level; no session has it', () => {
  const manager: ToolHandlers = { userName: 'Simon', role: 'manager', asksWhom: 'Simon', ask: () => { throw new Error('not called'); }, withdraw: () => '', manager: anyManager };
  assert.ok(toolNames(manager).includes('sensitive_list'));
  assert.ok(toolNames({ ...manager, airgap: true }).includes('sensitive_list'), 'level B');
  const worker = toolNames({ ...manager, role: 'session', manager: undefined });
  assert.ok(worker.includes('ask_user') && !worker.includes('sensitive_list'));
  assert.ok(unaskedTool('mcp__ledung__sensitive_list', []));
});

type Registered = Record<string, { inputSchema?: { shape?: object }; handler(a: unknown): Promise<{ content: { text: string }[]; isError?: boolean }> }>;
type Live = { claudeOptions(h: object): Promise<{ mcpServers?: Record<string, { instance: { server: { _instructions?: string }; _registeredTools: Registered } }> }>; currentInstructions(): Promise<string | null> };

function ledung(t: { after(f: () => void): void }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-dev-ship-')));
  t.after(() => removeTemp(root));
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, 'docs'), { recursive: true });
  const config = (command: string) => fs.writeFileSync(path.join(home, 'docs', 'CONFIG.md'), row(command));
  config('`npm run ship:dev`');
  const removeConfig = () => fs.rmSync(path.join(home, 'docs', 'CONFIG.md'));
  const store = new Store(openDatabase(':memory:'));
  const events: ServerEvent[] = [];
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({
    userName: 'Simon',
    sensitive: { commandPatterns: ['everywhere'] },
    workflows: [{ name: 'flow', folder: path.join(root, 'process'), managerFile: 'lead.md', sessionFile: 'worker.md', projectConfig: 'docs/CONFIG.md' }],
    projects: [
      { name: 'home', runner: 'local', path: home, sensitive: { commandPatterns: ['deploy'], pathPatterns: ['secrets/'], mcpTools: ['mcp__prod__run'] }, devShipCommand: '^npm run old$' },
      { name: 'locked', runner: 'local', path: path.join(root, 'locked'), sensitive: { commandPatterns: ['only-locked'] }, lockdown: { level: 'A' } },
    ],
  }), store, (e) => { events.push(e); }));
  // Its folder is there, so a start goes as far as the sign-in: signed out, no Claude Code is started.
  manager.checkSignInWith = async () => ({ state: 'out', method: null, detail: null, checkedAt: 0 });
  const start = async (project: string, role: 'manager' | 'session' = 'manager') => {
    const s = await manager.start(project, undefined, { role });
    store.updateSession(s.id, { status: 'running' });
    return s.id;
  };
  const live = (id: string) => (manager as unknown as { live: Map<string, Live> }).live.get(id)!;
  const server = async (id: string) => (await live(id).claudeOptions({ onLine: () => {}, onStderr: () => {} })).mcpServers!.ledung!.instance;
  const told = async (id: string) => (await server(id)).server._instructions ?? '';
  const read = async (id: string, input: object = {}) => {
    const r = await (await server(id))._registeredTools.sensitive_list!.handler(input);
    assert.notEqual(r.isError, true);
    return JSON.parse(r.content[0]!.text);
  };
  const project = (name: string) => manager.projects().find((p) => p.name === name)!;
  return { manager, store, events, start, live, told, read, project, config, removeConfig };
}

test("#311: with the settings tools off, a manager reads its own list and pattern only; a locked project's too", async (t) => {
  const l = ledung(t);
  const id = await l.start('home');
  assert.equal(l.project('home').projectSettingsTools, false);
  // As the page shows them (the project's own and the suggestions it was given), after the config's.
  const own = await l.read(id);
  const shown = l.project('home').sensitive;
  assert.deepEqual(own, { sensitive: { ...shown, commandPatterns: ['everywhere', ...shown.commandPatterns] }, devShipCommand: '^npm run old$' });
  assert.ok(['deploy', 'everywhere'].every((p) => own.sensitive.commandPatterns.includes(p)) && own.sensitive.pathPatterns.includes('secrets/') && own.sensitive.mcpTools.includes('mcp__prod__run'));
  assert.ok(!own.sensitive.commandPatterns.includes('only-locked'), "not another project's");
  assert.deepEqual(await l.read(id, { project: 'locked', devShipCommand: '.*' }), own, 'it takes no project and changes nothing');
  assert.equal(l.project('home').devShipCommand, '^npm run old$');
  assert.ok((await l.read(await l.start('locked'))).sensitive.commandPatterns.includes('only-locked'), 'its own, locked or not');
});

test("#263: a manager's start with a stale pattern warns in its prompt and on the project; a matching one says nothing", async (t) => {
  const l = ledung(t);
  const id = await l.start('home');
  const text = await l.told(id);
  assert.match(text, /Warning: the process config documents the dev ship command \(DEV_SHIP_CMD\) as `npm run ship:dev`, which does not match the project's dev ship command pattern `\^npm run old\$`/);
  assert.equal(await l.live(id).currentInstructions(), text, 'the refresh check (#546) sees the same, so nothing is told as changed');
  assert.deepEqual(l.project('home').devShipMismatch, { command: 'npm run ship:dev', pattern: '^npm run old$' });
  const sent = l.events.filter((e) => e.type === 'projects').at(-1);
  assert.ok(sent?.type === 'projects' && sent.projects.find((p) => p.name === 'home')!.devShipMismatch, 'an open page hears of it');
  // A session of the project is not told: it isn't its to report.
  assert.doesNotMatch(await l.told(await l.start('home', 'session')), /documents the dev ship command/);
  // The config corrected: a running manager's instructions stay as they are (the refresh check would restart it, #546);
  // gone at the next start.
  l.config('`npm run old`');
  assert.equal(await l.live(id).currentInstructions(), text);
  assert.ok(l.project('home').devShipMismatch);
  assert.doesNotMatch(await l.told(id), /documents the dev ship command/);
  assert.equal(l.project('home').devShipMismatch, null);
  // Marked again, then the config gone: a start with nothing to check takes the mark away too.
  l.config('`npm run ship:dev`');
  await l.told(id);
  assert.ok(l.project('home').devShipMismatch);
  l.config('none');
  await l.told(id);
  assert.equal(l.project('home').devShipMismatch, null, 'no command documented');
  l.config('`npm run ship:dev`');
  await l.told(id);
  assert.ok(l.project('home').devShipMismatch);
  l.removeConfig();
  assert.doesNotMatch(await l.told(id), /documents the dev ship command/);
  assert.equal(l.project('home').devShipMismatch, null, 'no config');
});

test('#263: a pattern changed since the check takes the warning off the project page', async (t) => {
  const l = ledung(t);
  await l.told(await l.start('home'));
  assert.ok(l.project('home').devShipMismatch);
  const stored = (l.manager as unknown as { projectStore: { get(n: string): { config: Record<string, unknown> } } }).projectStore.get('home').config;
  l.manager.updateProject('home', { ...stored, devShipCommand: '^npm run ship:dev$' } as never);
  assert.equal(l.project('home').devShipMismatch, null);
});
