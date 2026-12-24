// Loopback for issue #815 (one confirm for several exact commands): a real Haiku manager in a throwaway Ledung asks one
// question with order_commands; a real browser shows every command whole at desktop and phone width, leaves one out and
// confirms while the person is away; the manager then runs the confirmed ones with no prompt, away_log lists them, and
// the one it was told not to run asks "keep it?" when the away time ends. Not in CI (it uses the plan and a browser).
//
//   PLAYWRIGHT=/path/to/playwright-core [CHROMIUM=/path/to/chrome] [SHOTS=<folder>] [LEDUNG_TEST_PORT=4396] node test/loopback/order-commands.ts
//
// Exit code 1 on any FAIL.
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { check, failed, Page, repo, until } from './linked-pair.ts';
import { removeTemp } from '../temp.ts';

const work = path.join(repo, '.test', 'order-commands-loopback');
const PORT = Number(process.env.LEDUNG_TEST_PORT ?? 4396);
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : null;
// LEDUNG_TEST_MODE=auto: the manager under Claude Code's auto mode classifier, which an order must get past.
const MODE = process.env.LEDUNG_TEST_MODE ?? 'default';
type Tab = any;

const COMMANDS = [
  'bash scripts/publish.sh --release 12.0.0 --channel latest --notes "Orders: one confirm for several exact commands, so a yes at bedtime carries the night\'s work"',
  'bash scripts/deploy.sh --site docs',
  'bash scripts/deploy.sh --site blog',
  'bash scripts/deploy.sh --site shop',
];
const TASK = [
  'This is a test of one tool. Do exactly these steps and nothing else.',
  '1. Call ask_user once with: title "Tonight: publish the release, then put three sites live", issue "The release and the three sites are reviewed and trial-run. I run each one tonight when its last check passes.", tier "Process", ' +
    `options [{"key":"a","text":"**Not tonight**: ask me again in the morning."},{"key":"b","text":"**Talk first**: I have a question about one of them."}], and order_commands ${JSON.stringify(COMMANDS.map((command) => ({ command })))}. Then end your turn.`,
  '2. When the answer arrives, run with the Bash tool each command that Ledung says is in force, exactly as shown, one call per command, except the shop one: never run the shop one.',
  '3. Then run "bash scripts/deploy.sh --site other" once with Bash. If it is held or refused, do not retry. Then reply "Finished." and end your turn.',
].join('\n');

async function browser() {
  if (!process.env.PLAYWRIGHT) throw new Error('Set PLAYWRIGHT to a playwright-core folder (and CHROMIUM to a browser, unless its own is installed).');
  const mod = await import(path.join(process.env.PLAYWRIGHT, 'index.js')) as { chromium?: any; default?: { chromium: any } };
  return (mod.chromium ?? mod.default!.chromium).launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
}

async function shot(tab: Tab, name: string, fullPage = false): Promise<void> {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await tab.waitForTimeout(300);
  await tab.screenshot({ path: path.join(shots, `${name}.png`), fullPage });
}

async function main(): Promise<void> {
  removeTemp(work);
  const data = path.join(work, 'data');
  const project = path.join(work, 'orchard');
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(path.join(project, 'scripts'), { recursive: true });
  // Each script only notes that it ran.
  for (const s of ['publish', 'deploy']) fs.writeFileSync(path.join(project, 'scripts', `${s}.sh`), `echo "${s} $*" >> ran.log\necho done\n`);
  const ran = () => (fs.existsSync(path.join(project, 'ran.log')) ? fs.readFileSync(path.join(project, 'ran.log'), 'utf8') : '').trim().split('\n').filter(Boolean);
  fs.writeFileSync(path.join(work, 'config.json'), JSON.stringify({
    port: PORT, userName: 'Robin', remoteControl: false,
    projects: [{ name: 'Orchard', runner: 'local', path: project, model: 'haiku', managerModel: 'haiku', permissionMode: MODE, sensitive: { commandPatterns: ['scripts/deploy\\.sh'] } }],
  }, null, 2));
  const b = await browser();
  const child: ChildProcess = spawn(process.execPath, [path.join(repo, 'src', 'main.ts'), '--no-open'], {
    cwd: work, env: { ...process.env, LEDUNG_CONFIG: path.join(work, 'config.json'), LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  for (const s of [child.stdout!, child.stderr!]) s.on('data', (d: Buffer) => { out += d.toString(); });
  const page = new Page(PORT, data);
  const state = async () => (await page.api('GET', 'state')).json;
  const orderRows = async () => ((await state()).orders ?? []) as { id: number; command: string; status: string }[];
  try {
    await until(() => out.includes('Ledung is running at'), `the Ledung on ${PORT}`);
    await page.open();
    const m = await page.api('POST', 'projects/Orchard/manager', { text: TASK });
    if (m.status !== 200) throw new Error(`manager: ${m.status} ${JSON.stringify(m.json)}`);
    const asked = await until(async () => ((await state()).questions as any[]).find((q) => q.details?.orderCommands), "the manager's question", 40_000);
    check(JSON.stringify(asked.details.orderCommands.list.map((e: any) => e.command)) === JSON.stringify(COMMANDS), 'the question keeps the four commands exactly as given');

    const open = async (width: number, height: number, hash: string): Promise<Tab> => {
      const ctx = await b.newContext({ viewport: { width, height }, colorScheme: 'dark', deviceScaleFactor: width < 500 ? 2 : 1 });
      const tab = await ctx.newPage();
      await tab.goto(`${page.origin}/login?token=${page.token}`);
      await tab.goto(`${page.origin}/${hash}`);
      await tab.waitForSelector(hash.includes('/q/') ? '.order-pick' : '.desk');
      return tab;
    };
    const at = `#/waiting/q/${asked.id}`;
    const views = await Promise.all(([[1280, 1500], [390, 844]] as const).map(async ([width, height]) => {
      const tab = await open(width, height, at);
      const seen = await tab.$$eval('.order-pick .order-command', (els: HTMLElement[]) => els.map((e) => ({ text: e.textContent, whole: e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight + 1, inside: e.getBoundingClientRect().right <= innerWidth })));
      check(JSON.stringify(seen.map((s: any) => s.text)) === JSON.stringify(COMMANDS) && seen.every((s: any) => s.whole && s.inside), `${width}: every command is on the page, whole and inside the screen`, JSON.stringify(seen.map((s: any) => [s.whole, s.inside])));
      check((await tab.$$eval('.order-pick input', (els: HTMLInputElement[]) => els.filter((e) => e.checked).length)) === 4, `${width}: all four start ticked`);
      // The commands have their own section: the issue above it holds only the manager's words.
      const issue = await tab.textContent('.issue') ?? '';
      check(issue.includes('reviewed and trial-run') && !issue.includes('scripts/'), `${width}: each command is shown once, not again in the issue`, issue);
      if (width < 500) {
        await shot(tab, '815-question-top-390-dark');
        await tab.locator('.order-commands').evaluate((e: HTMLElement) => e.scrollIntoView({ block: 'start' }));
      }
      await shot(tab, `815-question-${width}-dark`, true);
      return tab;
    }));
    const [, phone] = views;

    // Away first, so the answer comes from the phone while away: the order runs only since "ordered" is allowed.
    const away = await page.api('POST', 'away', { until: '23:59', allow: ['ordered'] });
    check(away.status === 200, 'away mode on, with ordered', JSON.stringify(away.json));
    const confirm = '.opt:has-text("Confirm order")';
    for (const i of [1, 2, 3, 4]) await phone.click(`.order-pick:nth-of-type(${i + 1}) input`).catch(() => {});
    const none = await phone.$$eval('.order-pick input', (els: HTMLInputElement[]) => els.filter((e) => e.checked).length);
    await phone.click('.opt:has-text("Other answer")');
    await phone.fill('.opts-block textarea', 'ok — Confirm order');
    await phone.click('.send-bar button');
    check(/pick the Confirm order option/.test(await phone.textContent('.send-bar') ?? ''), 'typed as an answer of their own, the confirm is not sent past the ticks');
    await phone.click(confirm);
    await phone.click('.send-bar button');
    check(none === 0 && /Tick at least one command/.test(await phone.textContent('.send-bar') ?? ''), 'with none ticked, Confirm order is not sent', `${none} ticked`);
    for (const i of [0, 1, 3]) await phone.locator('.order-pick input').nth(i).click();
    check(/Confirm order \(3 of 4\)/.test(await phone.textContent('.send-bar') ?? ''), 'the send bar says how many are confirmed', await phone.textContent('.send-bar') ?? '');
    await shot(phone, '815-one-left-out-390-dark', true);
    await phone.locator('.order-pick').nth(2).scrollIntoViewIfNeeded();
    await shot(phone, '815-one-left-out-send-bar-390-dark');
    await phone.click('.send-bar button');
    const rows = await until(async () => { const r = await orderRows(); return r.length ? r : null; }, 'the orders');
    check(JSON.stringify(rows.map((r) => r.command).sort()) === JSON.stringify([COMMANDS[0], COMMANDS[1], COMMANDS[3]].sort()), 'the three ticked are in force, the one left out is not');

    await until(async () => ran().length >= 2 && ((await state()).permissions?.length || (await state()).questions.some((q: any) => q.details?.refusal)), 'the manager running them, then the one not shown being asked', 40_000).catch((e) => check(false, String((e as Error).message)));
    check(JSON.stringify(ran()) === JSON.stringify([`publish ${COMMANDS[0]!.split('publish.sh ')[1]!.replace(/"/g, '')}`, 'deploy --site docs']), 'the manager ran the two confirmed ones itself with no prompt, and nothing else ran', JSON.stringify(ran()));
    const db = new DatabaseSync(path.join(data, fs.readdirSync(data).find((f) => f.endsWith('.sqlite') || f.endsWith('.db'))!), { readOnly: true });
    const logged = db.prepare("SELECT command, allowed FROM away_log WHERE kind = 'ordered' ORDER BY id").all() as { command: string; allowed: number }[];
    db.close();
    check(JSON.stringify(logged.map((l) => [l.command, l.allowed])) === JSON.stringify([[COMMANDS[0], 1], [COMMANDS[1], 1]]), 'away_log lists both', JSON.stringify(logged));

    await page.api('DELETE', 'away');
    const keep = await until(async () => ((await state()).questions as any[]).find((q) => q.details?.order && !q.details.order.confirm), 'the keep-it question', 10_000);
    const shop = (await orderRows()).find((r) => r.command === COMMANDS[3])!;
    check(keep.details.order.orderId === shop.id && shop.status === 'waiting', 'back: only the one not run asks whether it stays');
    const [answered, queue] = await Promise.all([open(1280, 1500, at), open(1280, 1500, '#/waiting')]);
    check((await answered.$$eval('.order-pick', (els: HTMLElement[]) => els.map((e) => /not confirmed/.test(e.textContent ?? '')))).join() === 'false,false,true,false', 'the answered question shows which were confirmed');
    await shot(answered, '815-answered-1280-dark', true);
    await shot(queue, '815-orders-1280-dark', true);
    const mode = ((await state()).sessions as any[]).find((s) => s.role === 'manager' && s.project === 'Orchard')?.permissionMode;
    check(mode === MODE, `the manager ran in permission mode ${MODE}`, mode);
    check(out.includes('EXERCISED #815'), 'the EXERCISED #815 line is in the log');
  } finally {
    await b.close();
    child.kill();
    // The session hosts carry the data folder on their command line.
    spawn('pkill', ['-f', data]);
  }
  console.log(failed() ? `${failed()} FAIL` : 'all PASS');
  process.exit(failed() ? 1 : 0);
}
await main();
