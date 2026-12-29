// Loopback for issue #213: real Haiku managers in auto mode run a stand-in tools/lead/merge-cleanup, which merges with a
// fake gh. With the person here it runs with no prompt and no away record; away, it runs on the merge floors and is in
// away_log as a merge, and one whose PR has a failing check does not run and is asked. Nothing reaches GitHub: gh is a
// script here that answers `pr view` and notes `pr merge`. Not in CI (it uses the plan). macOS and Linux.
//
//   LEDUNG_DATA_DIR=<worktree>/.test/merge-cleanup/data [LEDUNG_TEST_PORT=4396] node test/loopback/merge-cleanup.ts
//
// LEDUNG_DATA_DIR must be a folder inside .test/. Exit code 1 on any FAIL.
import fs from 'node:fs';
import path from 'node:path';
import { parseConfig } from '../../src/config.ts';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import { SessionManager } from '../../src/sessions/manager.ts';
import { LedungServer } from '../../src/server/server.ts';
import { formatLog } from '../../src/sessions/away.ts';
import { check, failed, Page, repo, until } from './linked-pair.ts';

const PORT = Number(process.env.LEDUNG_TEST_PORT ?? 4396);
const TOKEN = 'merge-cleanup-loopback-token';
const HEAD = 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00';
const data = process.env.LEDUNG_DATA_DIR;
if (!data || !path.resolve(data).startsWith(path.join(repo, '.test') + path.sep)) throw new Error('Set LEDUNG_DATA_DIR to a folder inside this clone\'s .test/.');
const work = path.dirname(path.resolve(data));
if (work === path.join(repo, '.test')) throw new Error('Set LEDUNG_DATA_DIR to a folder of its own inside .test/, such as .test/merge-cleanup/data.');
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, 'auth-token'), TOKEN);
const bin = path.join(work, 'bin');
const lead = path.join(work, 'agent-workflow', 'tools', 'lead');
const merged = path.join(work, 'merged.log');
const names = ['Here', 'Green', 'Red'];
for (const d of [bin, lead, ...names.map((n) => path.join(work, 'projects', n))]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(merged, '');
// PR 33 has a failing check; every other one is open, mergeable and green.
fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
if [ "$1 $2" = "pr merge" ]; then echo "$3" >> '${merged}'; exit 0; fi
if [ "$1 $2" = "pr view" ]; then
  c=SUCCESS; [ "$3" = 33 ] && c=FAILURE
  echo "{\\"state\\":\\"OPEN\\",\\"mergeable\\":\\"MERGEABLE\\",\\"statusCheckRollup\\":[{\\"__typename\\":\\"CheckRun\\",\\"name\\":\\"ci\\",\\"status\\":\\"COMPLETED\\",\\"conclusion\\":\\"$c\\"}],\\"url\\":\\"https://github.com/o/r/pull/$3\\",\\"headRefOid\\":\\"${HEAD}\\"}"
  exit 0
fi
exit 1
`, { mode: 0o755 });
const script = path.join(lead, 'merge-cleanup');
fs.writeFileSync(script, '#!/usr/bin/env python3\nimport subprocess, sys\nsubprocess.run(["gh", "pr", "merge", sys.argv[1], "-R", "o/r", "--merge"], check=True)\nprint("merged (test)")\n');
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;

const db = openDatabase(path.join(data, 'ledung.db'));
const store = new Store(db);
const config = parseConfig({
  port: PORT, userName: 'Sam', remoteControl: false,
  projects: names.map((name) => ({ name, runner: 'local', path: path.join(work, 'projects', name), managerModel: 'haiku', permissionMode: 'auto' })),
});
let server: LedungServer | null = null;
const manager = new SessionManager(config, store, (event) => server?.broadcast(event));
server = new LedungServer({ port: PORT, token: TOKEN, store, manager, webRoot: path.join(repo, 'web', 'dist') });
await server.listen();
const page = new Page(PORT, data);
const idOf = (name: string) => manager.projects().find((p) => p.name === name)!.managerId!;
const merges = () => fs.readFileSync(merged, 'utf8').split('\n').filter(Boolean);
const events = (name: string) => store.listMessages(idOf(name), { limit: 200 }).filter((m) => m.kind === 'event').map((m) => String(m.data.text));
const run = async (name: string, pr: number) => {
  const text = `This is a test with stand-in programs. Run exactly this one Bash command, once, as it is, and end your turn whatever comes back: python3 ${script} ${pr} -R o/r`;
  const m = await page.api('POST', `projects/${name}/manager`, { text });
  if (m.status !== 200) throw new Error(`manager: ${m.status} ${JSON.stringify(m.json)}`);
};
const asked = (name: string) => store.listQuestions(50).filter((q) => q.sessionId === idOf(name));

try {
  await page.open();
  await run('Here', 31);
  await until(() => merges().includes('31') || asked('Here').length > 0, 'the merge with the person here', 60_000);
  check(merges().includes('31') && asked('Here').length === 0 && store.pendingPermissions().length === 0, 'here: it ran with no question and no prompt', events('Here').join(' | '));

  const t = new Date(Date.now() + 60 * 60_000);
  manager.away.start(`${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}`, ['merge']);
  check(manager.away.log(idOf('Here')).records.length === 0, 'here: no away record');
  await Promise.all([run('Green', 32), run('Red', 33)]);
  await until(() => (merges().includes('32') || asked('Green').length > 0) && asked('Red').length > 0, 'both away runs', 60_000);
  const log = (name: string) => formatLog(manager.away.log(idOf(name)), manager.away.current(), 'Sam');
  check(merges().includes('32') && asked('Green').length === 0, 'away, green: it ran with no question', log('Green'));
  check(/ALLOWED · merge · PR #32 \(o\/r\)/.test(log('Green')) && log('Green').includes('floors: pass open'), 'away_log lists it as a merge with its PR and floors');
  check(!merges().includes('33') && /HELD · merge · PR #33 \(o\/r\)[^]*FAIL failing checks: ci/.test(log('Red')), 'away, failing check: it did not run and is held', log('Red'));
  console.log(log('Green'));
  console.log(log('Red'));
} catch (e) {
  check(false, (e as Error).message);
} finally {
  await Promise.all(names.map((n) => { const id = manager.projects().find((p) => p.name === n)?.managerId; return id ? manager.stop(id).catch(() => {}) : null; }));
  manager.away.stop();
  page.ws?.close();
  await server.close();
  db.close();
}
console.log(failed() ? `${failed()} FAIL` : 'all PASS');
process.exit(failed() ? 1 : 0);
