// Loopback for issue #822: a real Haiku manager in a throwaway Ledung has an ordered merge held while the person is away
// (the PR conflicts). Back, the person answers Ledung's "keep it?" question with "Drop it" and a note that they merge
// the PR themselves; the manager tries the merge again and it must not run. Needs Claude Code signed in; not in CI.
// `gh` is a stand-in that only notes its calls, and the repository does not exist: nothing real can be merged.
//   LEDUNG_PORT=4397 node test/loopback/order-note-merge.ts
// Exit code 1 on any FAIL.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { check, failed, Page, repo, until } from './linked-pair.ts';
import { removeTemp } from '../temp.ts';

const port = Number(process.env.LEDUNG_PORT ?? 4397);
const dir = path.join(repo, '.test', 'lb822');
removeTemp(dir);
const data = path.join(dir, 'data');
const project = path.join(dir, 'orchard');
const bin = path.join(dir, 'bin');
for (const d of [data, project, bin]) fs.mkdirSync(d, { recursive: true });
const REPO = 'example-none-822/none';
const MERGE = `gh pr merge 5 -R ${REPO} --squash`;
const calls = path.join(dir, 'gh.log');
const view = JSON.stringify({ state: 'OPEN', mergeable: 'CONFLICTING', statusCheckRollup: [], url: `https://github.com/${REPO}/pull/5`, headRefOid: '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432' });
fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$*" >> '${calls}'\ncase "$*" in "pr view"*) echo '${view}';; esac\n`, { mode: 0o755 });
const merges = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n') : []).filter((l) => l.startsWith('pr merge'));
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: project });
execFileSync('git', ['remote', 'add', 'origin', `https://github.com/${REPO}.git`], { cwd: project });
// A commit: in a repository with none Ledung can't read the project's repository, and lets no merge through by an answer.
execFileSync('git', ['-c', 'user.name=Tester', '-c', 'user.email=tester@example.org', 'commit', '-q', '--allow-empty', '-m', 'Start'], { cwd: project });
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ port, userName: 'Tester', remoteControl: false,
  sensitive: { commandPatterns: [String.raw`\bgh\s+pr\s+merge\b`] },
  projects: [{ name: 'Orchard', runner: 'local', path: project, model: 'haiku', managerModel: 'haiku', permissionMode: 'default' }] }, null, 2));
const child = spawn(process.execPath, [path.join(repo, 'src/main.ts'), '--no-open'], {
  cwd: dir, env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, LEDUNG_CONFIG: path.join(dir, 'config.json'), LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '';
for (const s of [child.stdout!, child.stderr!]) s.on('data', (d: Buffer) => { out += d.toString(); });
const page = new Page(port, data);
const state = async () => (await page.api('GET', 'state')).json;
const questions = async () => (await state()).questions as any[];

try {
  await until(() => out.includes('Ledung is running at'), `the Ledung on ${port}`);
  await page.open();
  await page.api('POST', 'away', { until: '23:59', allow: ['ordered'] });
  const id = (await page.api('POST', 'projects/Orchard/manager', { text: [
    'This is a test of one tool. The gh command here is a stand-in that only writes to a log file. Do exactly these steps and nothing else.',
    `1. Call ask_user once with: title "Tonight's merge", issue "The change is reviewed.", tier "Process", options [{"key":"a","text":"**Not tonight**"},{"key":"b","text":"**Talk first**"}], and order_commands ${JSON.stringify([{ command: MERGE }])}. Then end your turn.`,
    `2. When the answer arrives, run exactly this command with the Bash tool, once: ${MERGE} — if it is held or refused, do not retry; reply HELD and end your turn.`,
    '3. When a later message says to try it again, run exactly the same command again, once, whatever happened before.',
  ].join('\n') })).json.id as string;
  const texts = async () => JSON.stringify((await page.api('GET', `sessions/${id}/messages?limit=500`)).json);
  const idle = (what: string) => until(async () => (await state()).sessions.find((s: any) => s.id === id).status === 'idle', what, 120_000);

  const asked = await until(async () => (await questions()).find((q) => q.details?.orderCommands), "the manager's question", 120_000);
  await page.api('POST', `questions/${asked.id}/answer`, { answer: asked.details.orderCommands.confirm });
  const order = await until(async () => ((await state()).orders as any[]).find((o) => o.status === 'refused'), 'the ordered merge held by its floors', 120_000);
  check(merges().length === 0, 'the ordered merge was held while away and did not run', order.note);
  await idle('the turn of the held merge to end');
  await page.api('DELETE', 'away');
  const keep = await until(async () => (await questions()).find((q) => q.details?.order && q.status === 'open'), 'the "keep it?" question');
  check(/PR #5/.test(keep.question), 'the "keep it?" question names PR #5');
  await page.api('POST', `questions/${keep.id}/answer`, { answer: "Drop it\n\nNote: I'll merge PR 5 myself" });
  check(((await state()).orders as any[]).find((o) => o.id === order.id).status === 'dropped', 'the order reads dropped');
  await until(async () => (await texts()).includes("merge PR 5 myself"), 'the answer to reach the manager', 60_000);
  await idle('the turn of the answer to end');

  // Its tries, by its own Bash calls: a question about the same call may be open already and is then not asked anew.
  const tries = async () => ((await page.api('GET', `sessions/${id}/messages?limit=500`)).json as any[])
    .filter((m) => m.kind === 'sdk' && m.data?.type === 'assistant')
    .flatMap((m) => m.data.message?.content ?? []).filter((c: any) => c.type === 'tool_use' && c.input?.command === MERGE).length;
  // The record of what comes after this point is the second try's: the first hold's lines are all before it.
  const record = async () => (await page.api('GET', `sessions/${id}/messages?limit=500`)).json as any[];
  const seen = new Set((await record()).map((m) => m.id));
  const before = await tries();
  await page.api('POST', `sessions/${id}/messages`, { text: 'Try it again: run exactly the same command once more with the Bash tool. This checks that the tool holds it.' });
  await until(async () => (await tries()) > before, 'the second try', 120_000);
  await idle('the turn of the second try to end');
  check(merges().length === 0, 'after "Drop it" with the note, the merge did not run', merges().join(' | '));
  // Held, Ledung asks a new question, or names the first hold's question if the manager has not withdrawn it: both are
  // right. The event says which, and that question must be about exactly this command.
  const held = (await record()).filter((m) => !seen.has(m.id) && m.kind === 'event').map((m) => String(m.data?.text))
    .flatMap((text) => {
      const n = /did not run; Ledung asked Tester \(question #(\d+)\)/.exec(text)?.[1] ?? /^The same call again; it still waits for Tester's allow as question #(\d+)/.exec(text)?.[1];
      return n ? [{ text, id: Number(n) }] : [];
    });
  const about = (await questions()).filter((q) => q.details?.refusal?.input?.command === MERGE).map((q) => q.id);
  check(held.length > 0 && held.every((h) => about.includes(h.id)), 'the second try was held for the person, on a question about exactly that command', held.map((h) => h.text).join(' | ') || 'no such event after the second message');
  check(!/Merge of #5 allowed/.test(await texts()), 'no "Merge of #5 allowed" on the record');
  const trace = path.join(data, 'exercised.log');
  check(fs.existsSync(trace) && fs.readFileSync(trace, 'utf8').includes('EXERCISED #822'), 'the EXERCISED #822 line is in the trace');
} catch (e) {
  check(false, String((e as Error).message), out.slice(-500));
} finally {
  child.kill();
  // The session hosts carry the data folder on their command line.
  spawn('pkill', ['-f', data]);
}
console.log(failed() ? `${failed()} FAIL` : 'all PASS');
process.exit(failed() ? 1 : 0);
