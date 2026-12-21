// Loopback for Fluffy-Fluffy-and-Bouncy/Project-Ledung#498: two throwaway Ledungs linked through a real local relay
// (linked-pair.ts). A device paired with a code asked for by the Mac's link key alone can look at the PC, and sets up
// no passkey, logs on or changes anything until the PC says yes; with the PC's yes it does. Unlinking, from either
// side, removes the devices paired through the link, trusted or not. Not in CI (it starts two Ledungs and a relay).
//
//   node test/loopback/link-device-allow.ts                       # ports 4398 and 4399
//   MAC_PORT=4396 PC_PORT=4397 node test/loopback/link-device-allow.ts
//   SHOTS=<folder> PLAYWRIGHT=/path/to/playwright-core node test/loopback/link-device-allow.ts   # with dark screenshots
//
// Everything runs on 127.0.0.1 with throwaway data under .test/; the passkey is test/fake-passkey.ts.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import https from 'node:https';
import WebSocket from 'ws';
import { check, failed, link, repo, startPair, until } from './linked-pair.ts';
import { FakePasskey } from '../fake-passkey.ts';

const work = path.join(repo, '.test', 'link-device-allow');
const PC = 'pc.l.test';
/** The web-maker sample sizes (agent-workflow skills/web-maker): every changed view is shot at each, in dark mode. */
const SIZES: [string, number, number][] = [['phone', 390, 844], ['tablet', 820, 1180], ['half-1080p', 960, 950], ['half-1440p', 1280, 1300],
  ['half-16x10', 1280, 1500], ['monitor-5x4', 1280, 1024], ['laptop', 1440, 900], ['desktop', 1920, 1080], ['wide', 2560, 1440]];

/**
 * Dark screenshots of one view at every sample size, when SHOTS and PLAYWRIGHT are set: `open` signs the context in
 * and goes to the view. Each line says whether the page scrolls sideways at that size.
 */
async function shots(name: string, open: (ctx: any) => Promise<any>, sizes = SIZES, launch: Record<string, unknown> = {}): Promise<void> {
  if (!process.env.SHOTS || !process.env.PLAYWRIGHT) return;
  const mod = await import(process.env.PLAYWRIGHT) as { chromium?: any; default?: { chromium: any } };
  const chromium = mod.chromium ?? mod.default!.chromium;
  const browser = await chromium.launch({ channel: 'chrome', ...launch });
  try {
    fs.mkdirSync(process.env.SHOTS, { recursive: true });
    for (const [size, width, height] of sizes) {
      const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark', ignoreHTTPSErrors: true });
      const errors: string[] = [];
      const tab = await open(ctx);
      tab.on('pageerror', (e: Error) => errors.push(e.message));
      await tab.waitForTimeout(1500);
      const wide = await tab.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      await tab.screenshot({ path: path.join(process.env.SHOTS, `${name}-${size}.png`), fullPage: true });
      check(!wide && errors.length === 0, `shot ${name} at ${size} ${width}x${height}: no sideways scroll, no page error`, errors.join('; '));
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  // One project on the PC, so its page opens on Ledung itself rather than on the first-start welcome.
  const pair = await startPair(work, { pc: [{ name: 'Demo', runner: 'local', path: path.join(work, 'demo') }] }, { ports: { mac: Number(process.env.MAC_PORT ?? 4398), pc: Number(process.env.PC_PORT ?? 4399) } });
  const { mac, pc } = pair.pages;
  const ca = fs.readFileSync(path.join(work, 'trust.pem'));
  const connect = () => tls.connect({ socket: net.connect(pair.front, '127.0.0.1'), servername: PC, ca });
  /** One HTTPS request to the PC's public name, through the relay's front, as another computer or a browser sends it. */
  const viaRelay = (route: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}) => new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    const body = opts.body ?? '{}';
    const req = https.request({
      method: opts.method ?? 'POST', path: route, createConnection: connect as never,
      headers: { host: PC, 'content-type': 'application/json', ...(opts.method === 'GET' ? {} : { 'content-length': Buffer.byteLength(body) }), ...opts.headers },
    }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: text }));
    });
    req.on('error', reject);
    req.end(opts.method === 'GET' ? undefined : body);
  });
  const sockets: WebSocket[] = [];
  /** A device's open page on the PC: its page key from the live connection, then calls as that page makes them. */
  const asDevice = async (cookie: string) => {
    const ws = new WebSocket(`wss://${PC}/ws`, { createConnection: connect as never, headers: { cookie, origin: `https://${PC}` } });
    sockets.push(ws);
    const key = await new Promise<string>((resolve, reject) => {
      ws.once('message', (d) => resolve(JSON.parse(String(d)).pageKey));
      ws.once('error', reject);
    });
    return async (route: string, body: unknown = {}, headers: Record<string, string> = {}) => {
      const res = await viaRelay(`/api/${route}`, { body: JSON.stringify(body), headers: { origin: `https://${PC}`, cookie, 'x-ledung-page': key, ...headers } });
      let json: any = {};
      try { json = JSON.parse(res.body); } catch { /* not JSON */ }
      return { status: res.status, json };
    };
  };
  /** The Mac's link key for the PC, from the Mac's throwaway data: what a copy of its links file holds. */
  const macKey = () => {
    const saved = JSON.parse(fs.readFileSync(path.join(mac.data, 'remote', 'links.json'), 'utf8')) as { links: { publicName: string; sendKey: string }[] };
    return saved.links.find((l) => l.publicName === PC)!.sendKey;
  };
  /** A code asked for with the link key alone, used by a browser in a frame: its cookie. */
  const pairWithKey = async (route = '/link/device-pair', body: unknown = {}) => {
    const asked = await viaRelay(route, { headers: { authorization: `Bearer ${macKey()}` }, body: JSON.stringify(body) });
    if (asked.status !== 200) throw new Error(`asking for a code: ${asked.status} ${asked.body}`);
    const done = await viaRelay('/pair', {
      body: new URLSearchParams({ code: JSON.parse(asked.body).code, name: 'Tab' }).toString(),
      headers: { origin: `https://${PC}`, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-dest': 'iframe' },
    });
    return /^(__Host-ledung_device=[0-9a-f]{64})/.exec(String(done.headers['set-cookie']))![1]!;
  };
  const look = async (cookie: string) => (await viaRelay('/api/state', { method: 'GET', headers: { cookie, origin: `https://${PC}` } })).status;
  const deviceId = async (cookie: string) => (await viaRelay('/api/device', { method: 'GET', headers: { cookie, origin: `https://${PC}` } }));

  try {
    console.log('== 1. Linked, not trusted: a tab paired with the Mac\'s link key alone ==');
    await link(pair.pages);
    await mac.open();
    await pc.open();
    const cookie = await pairWithKey();
    const tab = await asDevice(cookie);
    check(await look(cookie) === 200, 'the tab can look at the PC');
    const options = await tab('passkey-options');
    check(options.status === 403 && /needs that computer's yes first/.test(options.json.error), 'it can set up no passkey without the PC\'s yes', options.json.error);
    const enrolLink = await tab('passkey-enrol-link');
    check(enrolLink.status === 403, 'nor in a window of its own', enrolLink.json.error);
    for (const [route, body] of [['computers', { id: PC, name: 'Renamed' }], ['away', { until: '23:59' }], ['sessions/none/shell', { command: 'ls' }], ['permissions/none', { behavior: 'allow' }]] as const) {
      const res = await tab(route, body);
      check(res.status === 403 && /can only look/.test(res.json.error), `${route}: refused, it can only look`, `${res.status} ${res.json.error}`);
    }
    const logOn = await tab('passkey-challenge', { method: 'POST', path: '/api/device-unlock', body: '{}' });
    check(logOn.status === 403, 'it can\'t log on', logOn.json.error);
    // It may not say yes for itself.
    const id = JSON.parse((await deviceId(cookie)).body).device.id as string;
    const self = await tab(`devices/${id}/allow-passkey`);
    check(self.status === 403, 'it can\'t allow itself', self.json.error);

    // What the person sees: the card with Allow passkey on the PC, the tab's row in its Settings, and the tab's own
    // Settings through the PC's public name (the relay's front, the test certificate).
    const local = (hash: string) => async (ctx: any) => {
      const t = await ctx.newPage();
      await t.goto(`${pc.origin}/login?token=${pc.token}`);
      await t.goto(`${pc.origin}/${hash}`);
      return t;
    };
    await shots('pc-waiting-card', local('#/waiting'));
    await shots('pc-settings-devices', async (ctx: any) => {
      const t = await local('#/settings/remote')(ctx);
      // The tab's row, with its Allow passkey, sits below the fold of the settings pane.
      await t.getByRole('button', { name: 'Allow passkey' }).first().scrollIntoViewIfNeeded({ timeout: 10_000 });
      return t;
    });
    await shots('tab-settings-waiting', async (ctx: any) => {
      await ctx.addCookies([{ name: '__Host-ledung_device', value: cookie.split('=')[1], domain: PC, path: '/', secure: true, httpOnly: true, sameSite: 'None' }]);
      const t = await ctx.newPage();
      await t.goto(`https://${PC}/#/settings/remote`);
      return t;
    }, SIZES.filter(([s]) => s === 'phone' || s === 'laptop'), { args: [`--host-resolver-rules=MAP ${PC}:443 127.0.0.1:${pair.front}`] });

    console.log('== 2. The PC says yes on its own page: the passkey, a log-on and a change ==');
    const card = await until(async () => (await pc.api('GET', 'state')).json.linkPairings.find((p: { device: { id: string } | null }) => p.device?.id === id), 'the card naming the tab');
    check(!!card, 'the PC\'s Waiting for you shows the pairing and names the tab');
    const allowed = await pc.api('POST', `devices/${id}/allow-passkey`, {});
    check(allowed.status === 200, 'Allow passkey on the PC\'s own page', JSON.stringify(allowed.json));
    await shots('pc-waiting-allowed', local('#/waiting'), SIZES.filter(([s]) => s === 'phone' || s === 'laptop'));
    const key = new FakePasskey(PC);
    const again = await tab('passkey-options');
    const registered = await tab('passkey', { response: key.register(again.json) });
    check(again.status === 200 && registered.status === 200, 'now it sets up its passkey', `${again.status} ${registered.status}`);
    const challenge = await tab('passkey-challenge', { method: 'POST', path: '/api/device-unlock', body: '{}' });
    const unlocked = await tab('device-unlock', {}, { 'x-ledung-passkey': key.header(challenge.json) });
    check(unlocked.status === 200, 'it logs on with it', JSON.stringify(unlocked.json));
    const changed = await tab('computers', { id: PC, name: 'Renamed' });
    check(changed.status === 200, 'and changes things', JSON.stringify(changed.json));

    console.log('== 3. The PC unlinks the Mac: the tab is removed ==');
    const linkHere = (await pc.api('GET', 'links')).json.links[0];
    check((await pc.api('POST', `links/${linkHere.id}/remove`, {})).status === 200, 'the PC unlinks');
    const after = await look(cookie);
    check(after === 401, 'the tab\'s cookie no longer works', String(after));
    check(pair.ledungs.pc.output().includes('EXERCISED #498'), 'the PC logged its EXERCISED line (once per run)');

    console.log('== 4. Linked again, trusted: a tab paired by itself, logged on by the Mac\'s screen; the Mac unlinks ==');
    await until(async () => (await mac.api('GET', 'links')).json.links.length === 0, 'the Mac to drop its side');
    await link(pair.pages);
    const relinked = (await pc.api('GET', 'links')).json.links[0];
    check((await pc.api('POST', `links/${relinked.id}/trust`, { on: true })).status === 200, 'the PC trusts the Mac\'s screen');
    const trustedCookie = await pairWithKey('/link/device-pair-auto', { window: 'W'.repeat(20) });
    const trusted = await asDevice(trustedCookie);
    const offer = await trusted('passkey-challenge', { method: 'POST', path: '/api/device-unlock', body: '{}' });
    const vouch = await mac.api('POST', 'link-vouch', { id: PC, challenge: offer.json.vouch });
    const on = await trusted('device-unlock', {}, { 'x-ledung-vouch': offer.json.vouch });
    check(vouch.status === 200 && on.status === 200, 'the trusted tab logs on by the Mac\'s screen', `${vouch.status} ${on.status}`);
    check(await look(trustedCookie) === 200, 'it works before the unlink');
    const onMac = (await mac.api('GET', 'links')).json.links[0];
    check((await mac.api('POST', `links/${onMac.id}/remove`, {})).status === 200, 'the Mac unlinks');
    await until(async () => (await look(trustedCookie)) === 401, 'the PC to remove the trusted tab', 15_000).catch(() => null);
    check(await look(trustedCookie) === 401, 'the trusted tab is removed on the PC too');
  } finally {
    for (const ws of sockets) ws.terminate();
    await pair.close();
  }
  console.log(failed() ? `\n${failed()} check(s) FAILED` : '\nAll checks passed.');
  process.exitCode = failed() ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
