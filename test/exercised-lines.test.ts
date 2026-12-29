// exercised_lines (issue #221): a manager reads the EXERCISED lines of the issues it names, for a play check, and
// nothing else: not other lines of the file, not another issue's, not the rest of the data folder (#104).
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.ts';
import * as trace from '../src/platform/exercised.ts';
import { rulePath } from '../src/sessions/boundary.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { unaskedTool } from '../src/sessions/session.ts';
import { ledungToolServer, type ManagerHandlers, type ToolHandlers } from '../src/sessions/tools.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { removeTemp } from './temp.ts';

// By name, not in the import, so without the tool each test fails for itself (the revert check).
const { EXERCISED_FILE, exercisedReport } = trace;

// This file's own data folder: never the real Ledung's.
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-exercised-')));
const data = path.join(root, 'data');
fs.mkdirSync(data);
process.env.LEDUNG_DATA_DIR = data;
after(() => removeTemp(root));
const log = path.join(data, EXERCISED_FILE);

const LINES = [
  '2026-12-01T08:00:00.000Z EXERCISED #109 the lockdown let a host in',
  '2026-12-02T09:30:00.000Z EXERCISED #10 a shorter number (#109)',
  '2026-12-03T10:00:00.000Z EXERCISED #1091 a longer number',
  '2026-12-04T11:00:00.000Z EXERCISED Project-Ledung#461 the update check',
  'token=not-a-trace #109',
  'EXERCISED #109 with no time',
  '2026-12-05T12:00:00.000Z something else about EXERCISED #109',
  '2026-12-06T13:00:00.000Z EXERCISED #109 the lockdown let a host in, again',
];
beforeEach(() => fs.writeFileSync(log, `${LINES.join('\n')}\n`));

/** The log lines in a report, without their indent. */
const given = (report: string) => report.split('\n').filter((l) => l.startsWith('  ')).map((l) => l.trim());

// First in this file: the trace is logged once per run.
test('#221: reading a full log leaves it as it was; on any other its own trace is added after the rest', () => {
  const full = `${LINES[0]}\n${`${'x'.repeat(1023)}\n`.repeat(257)}`;
  fs.writeFileSync(log, full);
  assert.deepEqual(given(exercisedReport([109], log)), [LINES[0]]);
  assert.equal(fs.readFileSync(log, 'utf8'), full);
  const small = `${LINES[0]}\n`;
  fs.writeFileSync(log, small);
  exercisedReport([109], log);
  const now = fs.readFileSync(log, 'utf8');
  assert.ok(now.startsWith(small));
  assert.match(now.slice(small.length), /^\S+Z EXERCISED #221 a manager read issues' EXERCISED lines\n$/);
});

test('#221: only the EXERCISED lines of the issues asked for come back, with their times', () => {
  assert.deepEqual(given(exercisedReport([109], log)), [LINES[0], LINES[7]]);
  assert.deepEqual(given(exercisedReport([10], log)), [LINES[1]]);
  assert.deepEqual(given(exercisedReport([461], log)), [LINES[3]], "another repository's name before the number");
  const two = exercisedReport([1091, 109, 109], log);
  assert.deepEqual(given(two), [LINES[2], LINES[0], LINES[7]], 'several at once, each issue once');
  assert.doesNotMatch(two, /token|something else|with no time|shorter number/);
});

test('#221: an issue with no line says so, and how far back the log goes', () => {
  const report = exercisedReport([7, 10], log);
  assert.match(report, /^#7: no line\.$/m);
  assert.match(report, /^#10: 1 line\(s\)$/m);
  assert.match(report, /goes back to 2026-12-01T08:00:00\.000Z\.$/);
  assert.match(exercisedReport([7], path.join(root, 'none.log')), /^No exercised\.log on this computer yet/);
});

test('#221: an issue with many lines gives its newest 50 and the whole count', () => {
  const many = Array.from({ length: 60 }, (_, i) => `2026-12-07T00:00:${String(i).padStart(2, '0')}.000Z EXERCISED #5 run ${i}`);
  fs.writeFileSync(log, `${many.join('\n')}\n`);
  const report = exercisedReport([5], log);
  assert.deepEqual(given(report), many.slice(10));
  assert.match(report, /^#5: 60 line\(s\), the newest 50 shown$/m);
});

test('#221: a manager has exercised_lines, unasked and at every lockdown level; no session has it', () => {
  const anyManager = new Proxy({}, { get: () => () => '' }) as ManagerHandlers;
  const names = (h: ToolHandlers) => Object.keys((ledungToolServer(h).instance as unknown as { _registeredTools: Record<string, unknown> })._registeredTools);
  const manager: ToolHandlers = { userName: 'Simon', role: 'manager', asksWhom: 'Simon', ask: () => { throw new Error('not called'); }, withdraw: () => '', manager: anyManager };
  assert.ok(names(manager).includes('exercised_lines'));
  assert.ok(names({ ...manager, airgap: true }).includes('exercised_lines'), 'level B');
  assert.ok(unaskedTool('mcp__ledung__exercised_lines', []));
  // A session's, even handed a manager's handlers.
  const session = names({ ...manager, role: 'session' });
  assert.ok(session.includes('ask_user') && !session.includes('exercised_lines'));
});

type Tool = { inputSchema: { safeParse(v: unknown): { success: boolean } }; handler(a: unknown): Promise<{ content: { text: string }[]; isError?: boolean }> };
type Live = { claudeOptions(h: object): Promise<{ settings?: unknown; mcpServers?: Record<string, { instance: { _registeredTools: Record<string, Tool> } }> }> };

test("#221: a real manager gets this computer's lines through the tool, and stays refused the data folder itself", async () => {
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(data, 'auth-token'), 'the-sign-in-token');
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ projects: [{ name: 'home', runner: 'local', path: home }] }), new Store(openDatabase(':memory:')), () => {}));
  // Signed out, so no Claude Code is started.
  manager.checkSignInWith = async () => ({ state: 'out', method: null, detail: null, checkedAt: 0 });
  const options = async (role: 'manager' | 'session') => {
    const s = await manager.start('home', undefined, { role });
    return (manager as unknown as { live: Map<string, Live> }).live.get(s.id)!.claudeOptions({ onLine: () => {}, onStderr: () => {} });
  };
  const own = await options('manager');
  const tool = own.mcpServers!.ledung!.instance._registeredTools.exercised_lines!;
  const read = async (issues: number[]) => {
    const r = await tool.handler({ issues });
    assert.notEqual(r.isError, true);
    return r.content[0]!.text;
  };
  const before = fs.readFileSync(log, 'utf8');
  const first = await read([109]);
  assert.deepEqual(given(first), [LINES[0], LINES[7]]);
  assert.doesNotMatch(first, /token/);
  // It takes issue numbers, never a file or a pattern.
  assert.equal(tool.inputSchema.safeParse({ issues: [109] }).success, true);
  for (const bad of [[], ['../auth-token'], ['.*'], [0]]) assert.equal(tool.inputSchema.safeParse({ issues: bad }).success, false, JSON.stringify(bad));
  // What was there is untouched; only Ledung's own trace may be added after it.
  assert.ok(fs.readFileSync(log, 'utf8').startsWith(before));
  // The wall of #104 stands for the manager as for a session.
  for (const o of [own, await options('session')]) {
    const settings = typeof o.settings === 'string' ? JSON.parse(o.settings) : o.settings;
    for (const rule of [`Read(${rulePath(data)}/**)`, `Edit(${rulePath(data)}/**)`]) assert.ok(settings.permissions.deny.includes(rule), rule);
  }
});
