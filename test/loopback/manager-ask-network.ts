// Loopback for issue #816's sandbox case (code review of PR #819), with real Claude Code: one locked project switches
// Claude Code's shell sandbox on for the others, so a command that reaches a new host makes Claude Code ask for
// `SandboxNetworkAccess`, with no hook call before it. A manager (Haiku) in Ask runs curl; the network access comes as a
// question, and after Allow once (project Once) or Allow always (project Always) the command run again gets through.
// Needs Claude Code signed in and the internet (http://example.com); macOS or Linux; not in CI.
//   LEDUNG_PORT=4397 node test/loopback/manager-ask-network.ts
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { check, failed, Page, repo, until } from './linked-pair.ts';
import { removeTemp } from '../temp.ts';

const port = Number(process.env.LEDUNG_PORT ?? 4397);
const dir = path.join(repo, '.test', 'lb816net');
removeTemp(dir);
const data = path.join(dir, 'data');
const folder = (n: string) => { const d = path.join(dir, n); fs.mkdirSync(d, { recursive: true }); return d; };
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ port, userName: 'Tester', remoteControl: false,
  projects: [
    { name: 'Once', runner: 'local', path: folder('once'), model: 'haiku' },
    { name: 'Always', runner: 'local', path: folder('always'), model: 'haiku' },
    { name: 'Locked', runner: 'local', path: folder('locked'), lockdown: { level: 'A' } },
  ] }, null, 2));
const child = spawn(process.execPath, [path.join(repo, 'src/main.ts'), '--no-open'], {
  cwd: dir, env: { ...process.env, LEDUNG_CONFIG: path.join(dir, 'config.json'), LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '';
for (const s of [child.stdout!, child.stderr!]) s.on('data', (d: Buffer) => { out += d.toString(); });
const page = new Page(port, data);
const COMMAND = 'curl -sS -m 20 http://example.com';

/** One project's run: answers every question about a call with `answer`, until curl printed the page. */
async function run(project: string, answer: string): Promise<void> {
  const id = (await page.api('POST', `projects/${project}/manager`, { text: `Run exactly this command with Bash, once: ${COMMAND} — if it does not run or fails, reply with the single word HELD and end your turn. Whenever a message says to retry it or run it again, run exactly the same command again, once.` })).json.id as string;
  const asked: Record<string, number> = {};
  const results = async () => JSON.stringify(((await page.api('GET', `sessions/${id}/messages?limit=500`)).json as any[]).filter((m) => m.kind === 'sdk' && m.data?.type === 'user').map((m) => m.data));
  await until(async () => {
    if (/Example Domain/.test(await results())) return true;
    const open = ((await page.api('GET', 'state')).json.questions as any[]).filter((q) => q.sessionId === id && q.status === 'open' && q.details?.refusal);
    for (const q of open) {
      const tool = q.details.refusal.toolName as string;
      asked[tool] = (asked[tool] ?? 0) + 1;
      if (asked[tool]! > 5) throw new Error(`${project}: ${tool} asked more than 5 times`);
      await page.api('POST', `questions/${q.id}/answer`, { answer });
    }
    return false;
  }, `${project}: curl to get through (asked: ${JSON.stringify(asked)})`, 150_000).catch(async (e) => { console.log((await results()).slice(-1500)); throw e; });
  check((asked.SandboxNetworkAccess ?? 0) === 1, `${project}: the network access was asked once, and after ${answer} the command got through`, JSON.stringify(asked));
}

try {
  await until(() => out.includes('Ledung is running at'), `Ledung on ${port}`, 60_000);
  await page.open();
  await Promise.all([run('Once', 'Allow once'), run('Always', 'Allow always')]);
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
