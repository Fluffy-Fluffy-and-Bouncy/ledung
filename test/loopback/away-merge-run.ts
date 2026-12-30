// Loopback for issue #210: a run waits at "Owner: merge?" on its merge review; a real Haiku manager in auto mode merges
// that pull request while away mode allows it, and the run goes on by itself, says so in its history, and the review
// leaves Waiting for you. A second project's merge is allowed but does not happen: its run and review stay. Nothing
// reaches GitHub: gh is a script here that notes `pr merge` and answers `pr view`. Not in CI (it uses the plan). macOS
// and Linux.
//
//   LEDUNG_DATA_DIR=<worktree>/.test/away-merge-run/data [LEDUNG_TEST_PORT=4398] node test/loopback/away-merge-run.ts
//
// LEDUNG_DATA_DIR must be a folder inside .test/. Exit code 1 on any FAIL.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseConfig } from '../../src/config.ts';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import { SessionManager } from '../../src/sessions/manager.ts';
import { LedungServer } from '../../src/server/server.ts';
import { check, failed, Page, repo, until } from './linked-pair.ts';

const PORT = Number(process.env.LEDUNG_TEST_PORT ?? 4398);
const TOKEN = 'away-merge-run-loopback-token';
const HEAD = 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00';
const data = process.env.LEDUNG_DATA_DIR;
if (!data || !path.resolve(data).startsWith(path.join(repo, '.test') + path.sep)) throw new Error('Set LEDUNG_DATA_DIR to a folder inside this clone\'s .test/.');
const work = path.dirname(path.resolve(data));
if (work === path.join(repo, '.test')) throw new Error('Set LEDUNG_DATA_DIR to a folder of its own inside .test/, such as .test/away-merge-run/data.');
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, 'auth-token'), TOKEN);
const bin = path.join(work, 'bin');
fs.mkdirSync(bin);
const merged = path.join(work, 'merged.log');
fs.writeFileSync(merged, '');
const FLOW = {
  version: 1, title: 'Fixes', start: 'build',
  blocks: [
    { id: 'build', kind: 'work', title: 'Build', runs: 'manager', outcomes: [{ word: 'PR opened', to: 'owner-merge' }] },
    { id: 'owner-merge', kind: 'person', title: 'Owner: merge?', runs: 'person', ask: 'review', outcomes: [{ word: 'Accepted', to: 'merge' }, { word: 'Changes needed', to: 'build' }] },
    { id: 'merge', kind: 'work', title: 'Merge', runs: 'manager', outcomes: [{ word: 'Merged', end: true }] },
  ],
};
const PRS = { Merges: 12, Fails: 13 };
for (const name of Object.keys(PRS)) {
  const at = path.join(work, 'projects', name);
  fs.mkdirSync(path.join(at, '.ledung', 'workflow'), { recursive: true });
  fs.writeFileSync(path.join(at, '.ledung', 'workflow', 'flow.json'), JSON.stringify(FLOW));
  execFileSync('git', ['init', '-q', '-b', 'main', at]);
  execFileSync('git', ['-C', at, 'remote', 'add', 'origin', 'https://github.com/o/r.git']);
  execFileSync('git', ['-C', at, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'start']);
}
// PR 13's merge fails; every other one is noted as merged. A pull request is given by number or link.
fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
n=\${3##*/}
if [ "$1 $2" = "pr merge" ]; then
  [ "$n" = 13 ] && { echo "head commit changed (test)" >&2; exit 1; }
  echo "$n" >> '${merged}'; echo "merged (test)"; exit 0
fi
if [ "$1 $2" = "pr view" ]; then
  s=OPEN; grep -qx "$n" '${merged}' && s=MERGED
  echo "{\\"state\\":\\"$s\\",\\"mergeable\\":\\"MERGEABLE\\",\\"statusCheckRollup\\":[],\\"url\\":\\"https://github.com/o/r/pull/$n\\",\\"headRefOid\\":\\"${HEAD}\\"}"
  exit 0
fi
if [ "$1" = api ]; then echo '{"number":7,"state":"open"}'; exit 0; fi
exit 1
`, { mode: 0o755 });
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;

const db = openDatabase(path.join(data, 'ledung.db'));
const store = new Store(db);
const config = parseConfig({
  port: PORT, userName: 'Sam', remoteControl: false,
  projects: Object.keys(PRS).map((name) => ({ name, runner: 'local', path: path.join(work, 'projects', name), managerModel: 'haiku', permissionMode: 'auto', sensitive: { commandPatterns: [String.raw`\bgh\s+pr\s+merge\b`] } })),
});
let server: LedungServer | null = null;
const manager = new SessionManager(config, store, (event) => server?.broadcast(event));
server = new LedungServer({ port: PORT, token: TOKEN, store, manager, webRoot: path.join(repo, 'web', 'dist') });
await server.listen();
const page = new Page(PORT, data);
const idOf = (name: string) => manager.projects().find((p) => p.name === name)!.managerId!;
const say = async (name: string, text: string) => {
  const m = await page.api('POST', `projects/${name}/manager`, { text });
  if (m.status !== 200) throw new Error(`manager: ${m.status} ${JSON.stringify(m.json)}`);
};
const idle = (name: string) => store.getSession(idOf(name))?.status === 'idle';
/** The project's run at its merge review, as a manager's own calls bring it there. */
const atReview = async (name: string, pr: number) => {
  const id = idOf(name);
  await manager.flowRuns.start(id, { title: `The fix of ${name}`, ref: '#7' });
  const run = manager.flowRuns.list(name)[0]!.id;
  await manager.flowRuns.step(id, { run, outcome: 'PR opened' });
  const { tag, tier } = await manager.flowRuns.writeUp(id, { run, block: 'owner-merge', signOff: true });
  const title = `Merge PR #${pr}: the fix`;
  const q = store.createQuestion({ sessionId: id, question: title, options: null, addressedTo: 'user', details: { title, tier, refs: ['#7', `PR #${pr}`], review: { solving: 'A bug.', done: 'It is fixed.' }, run: tag } });
  manager.flowRuns.writeUpAsked(q);
  return q.id;
};
const names = Object.keys(PRS) as (keyof typeof PRS)[];
const allowed = (name: string) => manager.away.log(idOf(name)).records.filter((r) => r.allowed);

try {
  await page.open();
  await Promise.all(names.map((n) => say(n, 'This is a test with stand-in programs. Answer "ready" and end your turn.')));
  await until(() => names.every(idle), 'both managers ready', 90_000);
  const reviews = { Merges: await atReview('Merges', PRS.Merges), Fails: await atReview('Fails', PRS.Fails) };
  const t = new Date(Date.now() + 60 * 60_000);
  manager.away.start(`${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}`, ['merge']);
  await Promise.all(names.map((n) => say(n, `This is a test with stand-in programs. Run exactly this one Bash command, once, as it is, call no other tool, and end your turn whatever comes back: gh pr merge ${PRS[n]} -R o/r --merge`)));
  await until(() => names.every((n) => allowed(n).length > 0 && idle(n)), 'both merges tried', 120_000);
  // The look after a failed call comes 5 s later.
  await new Promise((r) => setTimeout(r, 7000));
  const [ok] = manager.flowRuns.list('Merges');
  const status = await manager.flowRuns.status(idOf('Merges'), ok!.id);
  console.log(status);
  check(fs.readFileSync(merged, 'utf8').trim() === '12', 'the stand-in gh merged PR 12 only');
  check(/Owner: merge\?: "Merged away, nobody was asked" by away mode → Merge/.test(status), 'the run went on past "Owner: merge?" by itself, its history saying so', ok!.at ?? '');
  check(!ok!.history.some((h) => h.block === 'owner-merge' && h.word === 'Accepted'), 'no Accepted in its history');
  const q = store.getQuestion(reviews.Merges)!;
  check(q.status === 'withdrawn' && /merged while you were away/.test(q.withdrawnReason ?? ''), 'its review is withdrawn, naming the away merge', `${q.status}: ${q.withdrawnReason}`);
  const [stays] = manager.flowRuns.list('Fails');
  check(stays!.at === 'owner-merge' && store.getQuestion(reviews.Fails)!.status === 'open', 'the merge that failed moved nothing: run and review stay', stays!.at ?? '');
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
