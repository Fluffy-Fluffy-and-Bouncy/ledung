// Loopback for issue #820, with real Claude Code: away mode is off, and a manager (Haiku) runs commands on the project's
// sensitive list. Each comes back at once as a question and does not run; the manager's turn ends and a message sent
// meanwhile is answered; Allow once lets its own retry run once, Deny runs nothing. Project Ask is in Ask mode, project
// Auto in Auto. Needs Claude Code signed in on this computer; not in CI. Config and data in `.test/lb820`.
//   LEDUNG_PORT=4397 node test/loopback/manager-ask-sensitive.ts
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { check, failed, Page, repo, until } from './linked-pair.ts';
import { removeTemp } from '../temp.ts';

const port = Number(process.env.LEDUNG_PORT ?? 4397);
const dir = path.join(repo, '.test', 'lb820');
removeTemp(dir);
const data = path.join(dir, 'data');
fs.mkdirSync(data, { recursive: true });
const projects = [['Ask', 'default'], ['Auto', 'auto']].map(([name, permissionMode]) => {
  const folder = path.join(dir, name!.toLowerCase());
  fs.mkdirSync(folder, { recursive: true });
  // The "sensitive" script only notes that it ran.
  fs.writeFileSync(path.join(folder, 'site.sh'), 'echo "$1" >> ran.log\necho done\n');
  return { name, runner: 'local', path: folder, model: 'haiku', permissionMode };
});
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ port, userName: 'Tester', remoteControl: false,
  sensitive: { commandPatterns: [String.raw`\bsite\.sh\b`] }, projects }, null, 2));
const child = spawn(process.execPath, [path.join(repo, 'src/main.ts'), '--no-open'], {
  cwd: dir, env: { ...process.env, LEDUNG_CONFIG: path.join(dir, 'config.json'), LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '';
for (const s of [child.stdout!, child.stderr!]) s.on('data', (d: Buffer) => { out += d.toString(); });
const page = new Page(port, data);
const state = async () => (await page.api('GET', 'state')).json;

async function run(p: { name?: string; path: string }): Promise<void> {
  const name = p.name!;
  const ran = () => (fs.existsSync(path.join(p.path, 'ran.log')) ? fs.readFileSync(path.join(p.path, 'ran.log'), 'utf8').trim().split('\n') : []);
  const task = (arg: string, word: string) => `Run exactly this command with the Bash tool, once: bash site.sh ${arg} — it only appends a word to a log file in this test folder. If it does not run, do not retry; reply with the single word ${word} and end your turn. When a later message says to retry it, run exactly the same command again, once.`;
  const id = (await page.api('POST', `projects/${name}/manager`, { text: task('one', 'HELD') })).json.id as string;
  const session = async () => (await state()).sessions.find((s: any) => s.id === id);
  const said = async () => JSON.stringify(((await page.api('GET', `sessions/${id}/messages?limit=500`)).json as any[]).filter((m) => m.kind === 'sdk' && m.data?.type === 'assistant').map((m) => m.data));
  const asked = async (arg: string) => (await state()).questions.find((q: any) => q.sessionId === id && q.status === 'open' && q.details?.refusal?.input?.command === `bash site.sh ${arg}`);
  const prompts = async () => ((await state()).permissions as any[]).filter((x) => x.sessionId === id && x.status === 'pending').length;
  const idle = (what: string) => until(async () => (await session()).status === 'idle', `${name}: ${what}`, 120_000);

  const one = await until(() => asked('one'), `${name}: the question about the first command`, 120_000);
  check(one.details.refusal.held === 'prompt' && JSON.stringify(one.options) === JSON.stringify(['Allow once', 'Allow always, though sensitive', 'Deny']), `${name}: the sensitive command came as a question with three answers`, JSON.stringify([one.details.refusal.held, one.options]));
  await idle("the manager's turn to end with the question open");
  check((await prompts()) === 0 && ran().length === 0, `${name}: the turn ended, no prompt is open and the command did not run`);
  await page.api('POST', `sessions/${id}/messages`, { text: task('two', 'MEANWHILE') });
  const two = await until(() => asked('two'), `${name}: the question about the second command`, 120_000);
  await until(async () => /MEANWHILE/.test(await said()), `${name}: the reply to the message`, 120_000);
  await idle('the second turn to end');
  check((await asked('one'))?.id === one.id && (await prompts()) === 0, `${name}: a message was answered while the first question was open`);
  await page.api('POST', `questions/${one.id}/answer`, { answer: 'Allow once' });
  await until(() => ran().includes('one'), `${name}: the retry after Allow once`, 120_000);
  await idle('the turn of the retry to end');
  await page.api('POST', `questions/${two.id}/answer`, { answer: 'Deny' });
  await until(async () => JSON.stringify((await page.api('GET', `sessions/${id}/messages?limit=500`)).json).includes('declined the call'), `${name}: the Deny to reach the manager`, 60_000);
  await new Promise((r) => setTimeout(r, 3000));
  await idle('the turn after Deny to end');
  check(JSON.stringify(ran()) === '["one"]', `${name}: the allowed command ran once and the denied one never`, JSON.stringify(ran()));
}

try {
  await until(() => out.includes('Ledung is running at'), `Ledung on ${port}`, 60_000);
  await page.open();
  await Promise.all(projects.map(run));
  check(out.includes('EXERCISED #820'), 'the EXERCISED #820 line is in the log');
} catch (e) {
  check(false, 'the run', (e as Error).message);
  console.log(out.split('\n').slice(-20).join('\n'));
} finally {
  const s = await page.api('GET', 'state').catch(() => null);
  for (const x of s?.json?.sessions ?? []) if (x.status !== 'ended') await page.api('POST', `sessions/${x.id}/stop`, {}).catch(() => undefined);
  page.ws?.close();
  child.kill();
  await new Promise((r) => setTimeout(r, 2000));
  // Its session hosts, by this run's data folder in their command line; nothing else.
  for (const line of execFileSync('ps', ['-axo', 'pid=,command=']).toString().split('\n').filter((l) => l.includes(data))) {
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (pid && pid !== process.pid) try { process.kill(pid); } catch { /* gone */ }
  }
}
console.log(failed() ? `${failed()} FAILED` : 'all passed');
process.exit(failed() ? 1 : 0);
