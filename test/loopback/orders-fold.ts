// Loopback for issue #832 (orders that need nothing from the person fold or leave): a real Haiku manager in a throwaway
// Ledung gets three commands confirmed and runs two, one of which fails, while a real browser stands on Waiting for you
// and is never reloaded. The one that ran leaves, the other two are in the folded line, and one is cancelled from it.
// Then an order confirmed while away is held: refused, a card at the top. Not in CI (it uses the plan and a browser).
//
//   PLAYWRIGHT=/path/to/playwright-core [CHROMIUM=/path/to/chrome] [SHOTS=<folder>] [LEDUNG_TEST_PORT=4396] node test/loopback/orders-fold.ts
//
// Needs `npm run build` first. Exit code 1 on any FAIL.
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { check, failed, Page, repo, until } from './linked-pair.ts';
import { removeTemp } from '../temp.ts';

const work = path.join(repo, '.test', 'orders-fold-loopback');
const PORT = Number(process.env.LEDUNG_TEST_PORT ?? 4396);
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : null;
const SIZES = [[390, 844], [820, 1180], [960, 950], [1280, 1300], [1280, 1500], [1280, 1024], [1440, 900], [1920, 1080], [2560, 1440]] as const;
type Tab = any;

const [DOCS, BLOG, SHOP, NEWS] = ['docs', 'blog', 'shop', 'news'].map((s) => `bash scripts/deploy.sh --site ${s}`) as [string, string, string, string];
const ask = (title: string, commands: string[]) =>
  `Call ask_user once with: title ${JSON.stringify(title)}, issue "Reviewed and trial-run.", tier "Process", options [{"key":"a","text":"**Not tonight**: ask me again in the morning."},{"key":"b","text":"**Talk first**: I have a question."}], and order_commands ${JSON.stringify(commands.map((command) => ({ command })))}. Then end your turn.`;
const FIRST = [
  'This is a test of one tool. Do exactly these steps and nothing else.',
  `1. ${ask('Tonight: put three sites live', [DOCS, BLOG, SHOP])}`,
  `2. When the answer arrives, run with the Bash tool exactly "${DOCS}", then in a second call exactly "${BLOG}", once each. The second one fails: never retry it. Never run the shop one. Then reply "Ran." and end your turn.`,
].join('\n');
const SECOND = `Next test, the same way. ${ask('The news site', [NEWS])} When the answer arrives, run exactly "${NEWS}" once with the Bash tool. If it is held or refused, do not retry: reply "Held." and end your turn.`;

async function main(): Promise<void> {
  if (!process.env.PLAYWRIGHT) throw new Error('Set PLAYWRIGHT to a playwright-core folder (and CHROMIUM to a browser, unless its own is installed).');
  removeTemp(work);
  const data = path.join(work, 'data');
  const project = path.join(work, 'orchard');
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(path.join(project, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(project, 'scripts', 'deploy.sh'), 'if [ "$2" = blog ]; then echo "no network" >&2; exit 1; fi\necho done\n');
  fs.writeFileSync(path.join(work, 'config.json'), JSON.stringify({
    port: PORT, userName: 'Robin', remoteControl: false,
    projects: [{ name: 'Orchard', runner: 'local', path: project, model: 'haiku', managerModel: 'haiku', permissionMode: 'default' }],
  }, null, 2));
  const mod = await import(path.join(process.env.PLAYWRIGHT, 'index.js')) as { chromium?: any; default?: { chromium: any } };
  const b = await (mod.chromium ?? mod.default!.chromium).launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  const child: ChildProcess = spawn(process.execPath, [path.join(repo, 'src', 'main.ts'), '--no-open'], {
    cwd: work, env: { ...process.env, LEDUNG_CONFIG: path.join(work, 'config.json'), LEDUNG_DATA_DIR: data }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  for (const s of [child.stdout!, child.stderr!]) s.on('data', (d: Buffer) => { out += d.toString(); });
  const page = new Page(PORT, data);
  const state = async () => (await page.api('GET', 'state')).json;
  const orders = async () => ((await state()).orders ?? []) as { id: number; command: string; status: string; note: string | null }[];
  const status = async (command: string) => (await orders()).find((o) => o.command === command)?.status;
  const answer = async (command: string) => {
    const q = await until(async () => ((await state()).questions as any[]).find((x) => x.status === 'open' && x.details?.orderCommands?.list.some((e: any) => e.command === command)), `the question for ${command}`, 40_000);
    const option = (q.options as string[]).find((o) => /Confirm order/.test(o)) ?? 'ok — Confirm order';
    const r = await page.api('POST', `questions/${q.id}/answer`, { answer: option });
    check(r.status < 300, `confirmed: ${q.details.title}`, String(r.status));
  };
  const view = (tab: Tab) => tab.evaluate(() => {
    const commands = (els: Iterable<Element>) => [...els].map((e) => e.querySelector('.order-command')!.textContent);
    const all = [...document.querySelectorAll('.order-card')];
    return {
      line: document.querySelector('.orders-fold summary .t')?.textContent ?? null,
      cards: commands(all.filter((c) => !c.closest('.orders-fold'))),
      folded: commands(all.filter((c) => c.closest('.orders-fold'))),
      nothing: /Nothing is waiting for you/.test(document.querySelector('.empty-box')?.textContent ?? ''),
    };
  }) as Promise<{ line: string | null; cards: string[]; folded: string[]; nothing: boolean }>;
  /** The list at every size, each in a tab of its own (three at a time): a resized tab's screenshot can hang. */
  const shootAll = async (name: string, open = false) => {
    const left = [...SIZES];
    await Promise.all([1, 2, 3].map(async () => {
      for (let size = left.shift(); size; size = left.shift()) {
        const [width, height] = size;
        const ctx = await b.newContext({ viewport: { width, height }, colorScheme: 'dark' });
        const tab = await ctx.newPage();
        await tab.goto(`${page.origin}/login?token=${page.token}`);
        await tab.goto(`${page.origin}/#/waiting`);
        await tab.waitForSelector('.orders-fold');
        if (open) await tab.click('.orders-fold > summary');
        const wide = await tab.evaluate(() => document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll('.orders-fold, .order-card')].some((e) => e.getBoundingClientRect().right > innerWidth));
        check(!wide, `${name} at ${width}x${height}: nothing past the screen's edge`);
        if (shots) await tab.screenshot({ path: path.join(shots, `832-${name}-${width}x${height}-dark.png`) });
        await ctx.close();
      }
    }));
  };
  try {
    if (shots) fs.mkdirSync(shots, { recursive: true });
    await until(() => out.includes('Ledung is running at'), `the Ledung on ${PORT}`);
    await page.open();
    const tab = await (await b.newContext({ viewport: { width: 1280, height: 1300 }, colorScheme: 'dark' })).newPage();
    await tab.goto(`${page.origin}/login?token=${page.token}`);
    await tab.goto(`${page.origin}/#/waiting`);
    await tab.waitForSelector('.desk');
    await tab.evaluate(() => { (window as any).neverReloaded = true; });
    const m = await page.api('POST', 'projects/Orchard/manager', { text: FIRST });
    if (m.status !== 200) throw new Error(`manager: ${m.status} ${JSON.stringify(m.json)}`);
    await answer(DOCS);
    await until(async () => (await view(tab)).line !== null, 'the folded line', 10_000);
    await until(async () => (await status(DOCS)) === 'done' && (await orders()).find((o) => o.command === BLOG)?.note, 'docs run and blog failed', 40_000);
    await until(async () => (await view(tab)).line === '2 orders in force', 'the finished order leaving the page', 5_000).catch(() => {});
    const after = await view(tab);
    check(after.line === '2 orders in force' && !after.cards.length && JSON.stringify([...after.folded].sort()) === JSON.stringify([BLOG, SHOP].sort()), 'the order that ran is gone, the other two are in the folded line', JSON.stringify(after));
    check(after.nothing, 'with only folded orders left, the page says nothing is waiting');
    check(!(await tab.$eval('.orders-fold', (e: HTMLDetailsElement) => e.open)), 'the line is closed');
    await shootAll('closed');
    await tab.click('.orders-fold > summary');
    check(/Last problem: .*/.test(await tab.textContent('.orders-fold') ?? ''), 'opened, it shows the failed run\'s problem');
    await shootAll('open', true);
    await tab.click('.orders-fold > summary');

    const mgr = ((await state()).sessions as any[]).find((s) => s.role === 'manager' && s.project === 'Orchard')!;
    const away = await page.api('POST', 'away', { until: '23:59', allow: ['merge'] });
    check(away.status === 200, 'away mode on, without ordered', JSON.stringify(away.json));
    await page.api('POST', `sessions/${mgr.id}/messages`, { text: SECOND });
    await answer(NEWS);
    await until(async () => (await status(NEWS)) === 'refused', 'the held order', 40_000);
    await until(async () => (await view(tab)).cards.length > 0, 'the refused order\'s card', 5_000).catch(() => {});
    const held = await view(tab);
    check(JSON.stringify(held.cards) === JSON.stringify([NEWS]) && held.line === '2 orders in force', 'the refused order is a card at the top, the others stay folded', JSON.stringify(held));
    await shootAll('refused');

    await tab.click('.orders-fold > summary');
    await tab.locator('.orders-fold .order-card', { hasText: '--site shop' }).locator('button', { hasText: 'Cancel order' }).click();
    await until(async () => (await view(tab)).line === '1 order in force', 'the cancelled order leaving', 5_000).catch(() => {});
    const last = await view(tab);
    check((await status(SHOP)) === 'dropped' && last.line === '1 order in force' && JSON.stringify(last.folded) === JSON.stringify([BLOG]), 'cancelled from the folded line, it leaves at once', JSON.stringify(last));
    check(await tab.evaluate(() => (window as any).neverReloaded === true), 'the page was never reloaded');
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
