// Loopback for issue #872: Copy on a text box in Waiting for you puts the text on the clipboard, on this computer's own
// page and in a linked computer's tab, in Chrome and in the desktop app; refused, the button says so. Not in CI (it
// starts two Ledungs, Chrome and Electron, and uses this computer's clipboard, which it puts back in the app part).
//
//   PLAYWRIGHT=/path/to/playwright-core CHROMIUM=/path/to/chrome PORTS=4397,4398 node test/loopback/linked-copy.ts [browser|app]
//
// The PC shows the Mac's page in its tab. Needs `npm run build`, and for the app Electron in desktop/node_modules
// (desktop/README.md, "Run it").
import path from 'node:path';
import { createRequire } from 'node:module';
import { openDatabase } from '../../src/store/database.ts';
import { Store } from '../../src/store/store.ts';
import { check, failed, link, repo, startPair, until } from './linked-pair.ts';

// playwright-core is not a dependency of Ledung: it is given from outside, untyped here (as link-pair.ts).
type Page = any;
type Frame = any;

const only = process.argv[2];
const work = path.join(repo, '.test', 'linked-copy');
const [macPort, pcPort] = (process.env.PORTS ?? '4397,4398').split(',').map(Number) as [number, number];
const TEXT = { mac: 'npm run mac -- --über "två"\nsecond line', pc: 'npm run pc' };
/** What the tab's frame allowed before #872, and still allows in a Ledung not updated yet. */
const OLD_ALLOW = 'publickey-credentials-get; publickey-credentials-create';

const load = async () => {
  const mod = await import(process.env.PLAYWRIGHT!) as any;
  return mod.default ?? mod;
};
const macFrame = (page: Page): Frame | undefined => page.frames().find((f: Frame) => f.url().startsWith('https://mac.l.test'));
const copyButton = (at: Page | Frame) => at.locator('.code-block .copy-button').first();

/** A question with a text box in the Ledung with this data folder. */
function ask(data: string, text: string): void {
  const db = openDatabase(path.join(data, 'ledung.db'));
  const store = new Store(db);
  store.createSession({ id: 's1', project: 'Demo', runner: 'local', title: 'Copy session', parentId: null, permissionMode: 'default', role: 'session' });
  store.createQuestion({ sessionId: 's1', question: `Run this:\n\n\`\`\`\n${text}\n\`\`\``, options: null, addressedTo: 'user', details: { title: 'A command to copy', issue: `Run this:\n\n\`\`\`\n${text}\n\`\`\``, tier: 'Housekeeping' } });
  db.close();
}

/** The Mac's tab on the PC's page, paired through the link, on the question. */
async function openTab(page: Page): Promise<void> {
  await page.locator('nav.ctabs a.ctab').first().click();
  await page.getByRole('button', { name: 'Pair through the link' }).click({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Pair', exact: true }).click();
  await until(() => macFrame(page)?.url().includes('/p/'), 'the pairing form', 15_000);
  await macFrame(page)!.getByRole('button', { name: 'Pair' }).click();
  await until(() => macFrame(page)?.url().includes('#/settings'), 'the paired page', 15_000);
  await macFrame(page)!.evaluate(() => { location.hash = '#/waiting/q/1'; });
  await copyButton(macFrame(page)!).waitFor({ timeout: 15_000 });
}

/** Presses Copy and reads the button and the clipboard, which held something else before. */
async function press(at: Page | Frame, clip: { read(): Promise<string>; write(s: string): Promise<void> }): Promise<{ says: string; clipboard: string }> {
  await clip.write('before');
  await copyButton(at).click();
  await new Promise((r) => setTimeout(r, 400));
  return { says: await copyButton(at).innerText(), clipboard: await clip.read() };
}

async function copies(page: Page, clip: { read(): Promise<string>; write(s: string): Promise<void> }, where: string): Promise<void> {
  const own = await press(page, clip);
  check(own.says === 'Copied' && own.clipboard === TEXT.pc, `${where}: this computer's own page copies the box's text`, JSON.stringify(own));
  await openTab(page);
  const tab = await press(macFrame(page)!, clip);
  check(tab.says === 'Copied' && tab.clipboard === TEXT.mac, `${where}: the linked computer's tab copies the box's text`, JSON.stringify(tab));
  // Refused as by a computer that shows the tab and isn't updated yet: the frame's old allow, on a fresh load.
  await page.evaluate((allow: string) => {
    const f = document.querySelector('iframe.cframe') as HTMLIFrameElement;
    f.setAttribute('allow', allow);
    f.src = 'https://mac.l.test/#/waiting/q/1';
  }, OLD_ALLOW);
  await page.waitForTimeout(500);
  await macFrame(page)!.goto('https://mac.l.test/?again#/waiting/q/1');
  await copyButton(macFrame(page)!).waitFor({ timeout: 15_000 });
  const refused = await press(macFrame(page)!, clip);
  check(refused.says === "Couldn't copy" && refused.clipboard === 'before', `${where}: refused, the button says so and the clipboard is left alone`, JSON.stringify(refused));
  await page.screenshot({ path: path.join(repo, '.test', `linked-copy-refused-${where}.png`) });
}

async function inBrowser(pw: any, front: number, pc: { origin: string; token: string }): Promise<void> {
  console.log('== Chrome ==');
  const browser = await pw.chromium.launch({ executablePath: process.env.CHROMIUM, args: [`--host-resolver-rules=MAP *.l.test:443 127.0.0.1:${front}`] });
  try {
    // A context of its own reads the clipboard: a permission granted to the page under test would answer for it.
    const reader = await (await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] })).newPage();
    await reader.goto(`${pc.origin}/login?token=${pc.token}`);
    const clip = {
      read: async () => { await reader.bringToFront(); return reader.evaluate(() => navigator.clipboard.readText()); },
      write: async (s: string) => { await reader.bringToFront(); await reader.evaluate((t: string) => navigator.clipboard.writeText(t), s); },
    };
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark', ignoreHTTPSErrors: true })).newPage();
    await page.goto(`${pc.origin}/login?token=${pc.token}`);
    await page.goto(`${pc.origin}/#/waiting/q/1`);
    await copyButton(page).waitFor();
    await copies(page, clip, 'chrome');
    await page.setViewportSize({ width: 390, height: 844 });
    await copyButton(macFrame(page)!).click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(repo, '.test', 'linked-copy-refused-phone.png') });
    // Settings' own Copy, on a link code.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${pc.origin}/#/settings/remote`);
    await page.reload();
    await page.getByRole('button', { name: 'Link a computer' }).click();
    const made = page.locator('.pairing', { has: page.locator('.pair-link') });
    await clip.write('before');
    await made.locator('.copy-button').click();
    await page.waitForTimeout(300);
    check(await clip.read() === await made.locator('.pair-link').innerText(), "chrome: Settings' Copy copies the link code");
    await made.screenshot({ path: path.join(repo, '.test', 'linked-copy-settings.png') });
  } finally {
    await browser.close();
  }
}

async function inApp(pw: any, front: number, config: string, data: string): Promise<void> {
  console.log('== The desktop app ==');
  const desktop = path.join(repo, 'desktop');
  const electron = createRequire(path.join(desktop, 'x.js'))('electron') as string;
  const app = await pw._electron.launch({
    executablePath: electron, args: [`--host-resolver-rules=MAP *.l.test:443 127.0.0.1:${front}`, desktop], cwd: desktop,
    env: { ...process.env, LEDUNG_CONFIG: config, LEDUNG_DATA_DIR: data }, colorScheme: 'dark',
  });
  try {
    // The Mac's certificate is this test's own; and the person's clipboard is kept, to put back.
    await app.evaluate(async ({ session, clipboard }: any) => {
      session.fromPartition('persist:ledung').setCertificateVerifyProc((r: any, done: (n: number) => void) => done(r.hostname.endsWith('.l.test') ? 0 : -3));
      // Read out in full now: an item read back gives what the clipboard holds when it is asked, and can't be written.
      (globalThis as any).kept = await Promise.all((await clipboard.read()).map(async (item: any) =>
        Object.fromEntries(await Promise.all(item.types.map(async (t: string) => [t, await item.getType(t)])))));
    });
    const clip = {
      read: () => app.evaluate(({ clipboard }: any) => clipboard.readText()),
      write: (s: string) => app.evaluate(({ clipboard }: any, t: string) => clipboard.writeText(t), s),
    };
    const page = await app.firstWindow();
    await until(() => page.url().startsWith('http://127.0.0.1'), 'the app on its Ledung');
    await page.evaluate(() => { location.hash = '#/waiting/q/1'; });
    await copyButton(page).waitFor({ timeout: 15_000 });
    await copies(page, clip, 'app');
    // What stays refused, in the frame and on the app's own page; writing on its own page is the positive branch above.
    for (const [who, at] of [['own page', page], ["linked computer's tab", macFrame(page)!]] as const) {
      const states = await at.evaluate(async () => {
        const state = async (name: string) => (await navigator.permissions.query({ name: name as PermissionName }).catch(() => ({ state: 'unknown' }))).state;
        return { read: await state('clipboard-read'), camera: await state('camera'), microphone: await state('microphone'), location: await state('geolocation'), notifications: await state('notifications') };
      });
      const { notifications, ...rest } = states;
      check(Object.values(rest).every((s) => s === 'denied') && (at === page) === (notifications === 'granted'), `app, ${who}: reading the clipboard, camera, microphone and location stay refused`, JSON.stringify(states));
    }
  } finally {
    await app.evaluate(async ({ clipboard, ClipboardItem }: any) => {
      const kept = (globalThis as any).kept;
      if (kept?.length) await clipboard.write(kept.map((data: any) => new ClipboardItem(data)));
      else await clipboard.clear();
    }).catch((e: Error) => console.error(`The clipboard was not put back: ${e.message}`));
    await app.evaluate(({ app: a }: any) => a.exit(0)).catch(() => {});
    await app.close().catch(() => {});
  }
}

/** One part on two Ledungs of its own: a linked computer gives one pairing code in 10 minutes. */
async function part(run: (pw: any, front: number, pc: { origin: string; token: string; data: string }) => Promise<void>): Promise<void> {
  const demo = (n: string) => [{ name: 'Demo', runner: 'local', path: path.join(work, `demo-${n}`) }];
  const pair = await startPair(work, { mac: demo('mac'), pc: demo('pc') }, { ports: { mac: macPort, pc: pcPort } });
  try {
    await link(pair.pages);
    for (const n of ['mac', 'pc'] as const) {
      await pair.off(n);
      ask(pair.pages[n].data, TEXT[n]);
      await pair.on(n);
    }
    await run(await load(), pair.front, pair.pages.pc);
  } finally {
    await pair.close();
  }
}

async function main(): Promise<void> {
  if (only !== 'app') await part(inBrowser);
  if (only !== 'browser') await part((pw, front, pc) => inApp(pw, front, path.join(work, 'config-pc.json'), pc.data));
  console.log(failed() ? `${failed()} FAILED` : 'ALL PASSED');
  process.exitCode = failed() ? 1 : 0;
}

main().catch((e) => { console.error(e); process.exit(1); });
