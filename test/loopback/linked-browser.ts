// Loopback for issue #937: the browser in a linked computer's tab, in the real desktop app. Two Ledungs behind a local
// relay; the app shows the Mac's Ledung, and the PC's tab in it. A session on the PC opens, reads and looks at a page on
// the PC's localhost and at a website, which is a stand-in on this computer. Then what must be refused, tried for real.
// Not in CI (it starts two Ledungs, Electron and one short Haiku session).
//
//   PLAYWRIGHT=/path/to/playwright-core/index.js PORTS=4397,4398 node test/loopback/linked-browser.ts
//
// Needs `npm run build` and Electron in desktop/node_modules (desktop/README.md, "Run it"). The website's name is made
// up: the app's own lookup and connection are pointed at the stand-in from outside, in the running app, so nothing in
// the product knows this test.
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';
import { linkedPartition } from '../../desktop/partition.ts';
import { check, failed, link, repo, startPair, until } from './linked-pair.ts';

// playwright-core is not a dependency of Ledung: it is given from outside, untyped here (as linked-copy.ts).
type Page = any;
type Frame = any;

const work = path.join(repo, '.test', 'linked-browser');
const shots = path.join(work, 'shots');
const [macPort, pcPort] = (process.env.PORTS ?? '4397,4398').split(',').map(Number) as [number, number];
/** A public address nothing here is sent to: the app's connections to it go to the stand-in. */
const SITE_IP = '93.184.216.34';

const listen = (server: http.Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)));
const html = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{background:#123;color:#eee;font:20px sans-serif;padding:2em}</style>${body}`;

/** The PC's localhost page: a script, a request and a WebSocket, each of which writes what it got. */
async function localSite() {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    if (req.url === '/app.js') {
      res.setHeader('Content-Type', 'text/javascript');
      return void res.end(`
        const say = (id, t) => { document.getElementById(id).textContent = t; };
        say('script', 'script ran');
        fetch('/api/data').then((r) => r.text()).then((t) => say('fetch', t), (e) => say('fetch', 'fetch failed ' + e));
        const ws = new WebSocket('ws://' + location.host + '/live');
        ws.onopen = () => ws.send('ping');
        ws.onmessage = (e) => say('ws', e.data);
        ws.onerror = () => say('ws', 'websocket failed');`);
    }
    if (req.url === '/api/data') return void res.end('request answered');
    res.setHeader('Content-Type', 'text/html');
    res.end(html('The PC\'s own page', '<h1>Kestrel on the PC</h1><p id="script">-</p><p id="fetch">-</p><p id="ws">-</p><script src="/app.js"></script>'));
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws) => { hits.push('WS'); ws.on('message', (d) => ws.send(`websocket answered ${String(d)}`)); });
  return { port: await listen(server), hits, close: () => { for (const c of wss.clients) c.terminate(); server.closeAllConnections(); server.close(); } };
}

/** The website stand-in: its page tries every way to reach the PC's localhost and writes what each gave. */
async function webSite(local: () => number) {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(`${req.headers.host}${req.url}`);
    const to = `http://localhost:${local()}`;
    if (req.url === '/redirect') return void res.writeHead(302, { Location: `${to}/by-redirect` }).end();
    if (req.url === '/to-home') return void res.writeHead(302, { Location: 'http://192.168.77.1/' }).end();
    res.setHeader('Content-Type', 'text/html');
    if (req.url === '/attack') return void res.end(html('A hostile page', `<h1>Hostile</h1><p id="out"></p>
      <iframe src="${to}/by-frame"></iframe><img id="img" src="${to}/by-image"><script src="${to}/by-script"></script>
      <script>
        const out = [];
        const say = (t) => { out.push(t); document.getElementById('out').textContent = out.join(' | '); };
        fetch('${to}/by-fetch').then(() => say('fetch REACHED'), () => say('fetch blocked'));
        fetch('${to}/by-nocors', { mode: 'no-cors' }).then(() => say('nocors REACHED'), () => say('nocors blocked'));
        fetch('/redirect', { mode: 'no-cors' }).then(() => say('redirect REACHED'), () => say('redirect blocked'));
        const ws = new WebSocket('ws://localhost:${local()}/by-ws');
        ws.onopen = () => say('ws REACHED'); ws.onerror = () => say('ws blocked');
        navigator.sendBeacon('${to}/by-beacon', 'x');
        setTimeout(() => { document.title = 'done'; }, 1500);
      </script>`));
    if (req.url === '/navigate') return void res.end(html('Moving', `<script>setTimeout(() => { location.href = '${to}/by-navigation'; }, 300)</script>`));
    if (req.url?.startsWith('/hang')) return;
    if (req.url === '/late') return void setTimeout(() => res.writeHead(302, { Location: `${to}/by-flood` }).end(), 4000);
    if (req.url === '/window') return void res.end(html('Window', `<script>setTimeout(() => window.open('${to}/by-window'), 300)</script>`));
    if (req.url === '/blank') return void res.end(html('Blank', `<a target="_blank" href="${to}/by-blank">x</a><script>setTimeout(() => document.links[0].click(), 300)</script>`));
    if (req.url === '/noopener') return void res.end(html('No opener', `<a target="_blank" rel="noopener noreferrer" href="${to}/by-noopener">x</a><script>setTimeout(() => document.links[0].click(), 300)</script>`));
    // A redirect on its way, opened as if typed, while the page fills whatever remembers it (code review, finding 1).
    if (req.url === '/flood') return void res.end(html('Flood', `<script>setTimeout(() => { window.open('/late'); for (let i = 0; i < 2300; i++) fetch('/hang?' + i).catch(() => {}); }, 300)</script>`));
    if (req.url === '/form') return void res.end(html('Form', `<form method="post" action="${to}/by-form"><input name="a" value="b"></form><script>setTimeout(() => document.forms[0].submit(), 300)</script>`));
    res.end(html('A website', '<h1>Heron on the web</h1><p>A page from the internet.</p>'));
  });
  return { port: await listen(server), hits, close: () => { server.closeAllConnections(); server.close(); } };
}

async function main(): Promise<void> {
  const loaded = await import(process.env.PLAYWRIGHT!) as any;
  const pw = loaded.default ?? loaded;
  const project = (name: string, extra = {}) => ({ name, runner: 'local', path: path.join(work, `project-${name}`), model: 'haiku', managerModel: 'haiku', permissionMode: 'default', ...extra });
  // The Ledungs are given a network with public IPv6 addresses the same way, from outside.
  const net6 = path.join(repo, '.test', 'linked-browser-net.mjs');
  fs.writeFileSync(net6, "import os from 'node:os';\nconst real = os.networkInterfaces;\nos.networkInterfaces = () => ({ ...real(), test: [{ address: '2a02:aaaa::5', cidr: '2a02:aaaa::5/64', netmask: 'ffff:ffff:ffff:ffff::', mac: '00:00:00:00:00:00', family: 'IPv6', internal: false, scopeid: 0 }] });\n");
  process.env.NODE_OPTIONS = `--import=${pathToFileURL(net6).href}`;
  const pair = await startPair(work, { mac: [project('Here')], pc: [project('Shop'), project('Walled', { lockdown: { level: 'A' } })] }, { ports: { mac: macPort, pc: pcPort } });
  delete process.env.NODE_OPTIONS;
  const { mac, pc } = pair.pages;
  const local = await localSite();
  // This computer's own localhost, which nothing in the PC's tab may reach: both are one machine here, so the port tells.
  const site = await webSite(() => local.port);
  const siteUrl = `http://site.example.test:${site.port}`;
  let app: any = null;
  const sessions: string[] = [];
  try {
    await link(pair.pages);

    console.log('== 1. The app, with the PC\'s tab paired and logged on ==');
    const desktop = path.join(repo, 'desktop');
    const electron = createRequire(path.join(desktop, 'x.js'))('electron') as string;
    app = await pw._electron.launch({
      executablePath: electron, args: [`--host-resolver-rules=MAP *.l.test:443 127.0.0.1:${pair.front}`, desktop], cwd: desktop,
      env: { ...process.env, LEDUNG_CONFIG: path.join(work, 'config-mac.json'), LEDUNG_DATA_DIR: mac.data }, colorScheme: 'dark',
    });
    const mainLog = fs.createWriteStream(path.join(work, 'app.log'));
    for (const s of [app.process().stdout, app.process().stderr]) s.on('data', (d: Buffer) => mainLog.write(d));
    await app.evaluate(({ session }: any, o: { ip: string; port: number }) => {
      session.fromPartition('persist:ledung').setCertificateVerifyProc((r: any, done: (n: number) => void) => done(r.hostname.endsWith('.l.test') ? 0 : -3));
      const dns = process.getBuiltinModule('node:dns');
      const net = process.getBuiltinModule('node:net');
      const lookup = dns.promises.lookup;
      const names: Record<string, string[]> = { 'site.example.test': [o.ip], 'home.example.test': ['192.168.77.1'], 'both.example.test': [o.ip, '10.9.8.7'], 'self.example.test': ['127.0.0.1'], 'pcs-v6.example.test': ['2a02:aaaa::77'], 'macs-v6.example.test': ['2a01:bbbb::77'] };
      // A home network with public IPv6 addresses, as many have; this computer may have none.
      const os = process.getBuiltinModule('node:os');
      const real = os.networkInterfaces;
      (os as any).networkInterfaces = () => ({ ...real(), test: [{ address: '2a01:bbbb::5', cidr: '2a01:bbbb::5/64', family: 'IPv6', internal: false }] });
      (dns.promises as any).lookup = async (host: string, opts: any) => (names[host] ? names[host].map((address) => ({ address, family: address.includes(':') ? 6 : 4 })) : (lookup as any)(host, opts));
      const connect = net.connect;
      (net as any).connect = (to: any, ...rest: any[]) => (to?.host === o.ip ? connect({ host: '127.0.0.1', port: to.port }) : (connect as any)(to, ...rest));
    }, { ip: SITE_IP, port: site.port });
    const page: Page = await app.firstWindow();
    await until(() => page.url().startsWith('http://127.0.0.1'), 'the app on its Ledung');
    await page.locator('nav.ctabs a.ctab').first().click({ timeout: 20_000 });
    const frame = (): Frame => page.frames().find((f: Frame) => f.url().startsWith('https://pc.l.test'));
    await page.getByRole('button', { name: 'Pair through the link' }).click({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Pair', exact: true }).click();
    await until(() => frame()?.url().includes('/p/'), 'the pairing form', 15_000);
    await frame().getByRole('button', { name: 'Pair' }).click();
    await until(() => frame()?.url().includes('#/settings'), 'the paired page', 15_000);

    // A session on the PC, before its tab is logged on: no browser yet, and it says what to do.
    const started = await pc.api('POST', 'sessions', { project: 'Shop', text: 'Reply with the single word "ready" and stop. Use no tools.' });
    const session = started.json.id as string;
    sessions.push(session);
    const show = async (id: string) => {
      await frame().evaluate((s: string) => { location.hash = `#/s/${s}`; }, id);
      await page.waitForTimeout(800);
    };
    // As the passkey check would (this app has no authenticator to drive).
    const db = new DatabaseSync(path.join(pc.data, 'ledung.db'));
    db.prepare("UPDATE devices SET logged_on_at = ?, credential_id = 'loopback' WHERE kind = 'computer'").run(Date.now());
    db.close();
    await show(session);
    const messages = async () => JSON.stringify((await pc.api('GET', `sessions/${session}/messages`)).json);
    const idle = () => until(async () => {
      const s = ((await pc.api('GET', 'state')).json.sessions as any[]).find((x) => x.id === session);
      return ['idle', 'waiting'].includes(s?.status) || null;
    }, 'the session to be idle', 120_000);
    await idle();
    await until(() => pair.ledungs.pc.output().includes("has this computer's tab open"), 'the app connected to the PC', 40_000);
    check(true, 'the app connected to the PC through the link, by itself once logged on');

    console.log('== 2. The PC\'s session opens, reads and looks at both pages ==');
    const turn = async (text: string) => {
      const before = (await messages()).length;
      await pc.api('POST', `sessions/${session}/messages`, { text });
      await page.waitForTimeout(2000);
      await idle();
      return (await messages()).slice(before - 1);
    };
    const first = await turn(`Call browser_open with http://localhost:${local.port}/ , then browser_read, then browser_screenshot. Then say in one line which bird the page names and its background colour. Use no other tools.`);
    fs.writeFileSync(path.join(work, 'turn-local.json'), first);
    for (const [what, words] of [['page', 'Kestrel on the PC'], ['script', 'script ran'], ['request', 'request answered'], ['WebSocket', 'websocket answered ping']] as const) check(first.includes(words), `localhost: the session read the page's ${what}`);
    check(/"type":"image"/.test(first), 'localhost: the session got a screenshot');
    await page.waitForTimeout(1000);
    await snap(app, 'local');
    const second = await turn(`Call browser_open with ${siteUrl}/ , then browser_read, then browser_screenshot. Then say in one line which bird the page names. Use no other tools.`);
    fs.writeFileSync(path.join(work, 'turn-site.json'), second);
    check(second.includes('Heron on the web'), 'website: the session read it');
    check(site.hits.length > 0, 'website: opened from the app\'s computer');
    await snap(app, 'website');

    console.log('== 3. By hand: the address bar, back, forward, reload, and what is refused ==');
    const bar = () => frame().locator('.browser-address');
    await bar().waitFor({ timeout: 15_000 });
    const views = () => app.evaluate(({ webContents }: any) => webContents.getAllWebContents().filter((w: any) => w.session.storagePath?.includes('browser-')).map((w: any) => w.getURL())) as Promise<string[]>;
    const go = async (url: string) => {
      await bar().click();
      await bar().fill(url);
      await bar().press('Enter');
      await page.waitForTimeout(1200);
      const problem = frame().locator('.browser-problem');
      return { problem: (await problem.count()) ? await problem.first().innerText() : '', at: (await views())[0] ?? '' };
    };
    const ok = await go(`localhost:${local.port}/second`);
    check(ok.at === `http://localhost:${local.port}/second` && !ok.problem, 'the address bar opens localhost', JSON.stringify(ok));
    for (const [button, want] of [['Back', `${siteUrl}/`], ['Forward', `http://localhost:${local.port}/second`]] as const) {
      await frame().getByRole('button', { name: button, exact: true }).click();
      await until(async () => (await views())[0] === want || null, button, 10_000);
      check(true, `${button} works`);
    }
    const reloads = local.hits.length;
    await frame().getByRole('button', { name: 'Reload' }).click();
    await until(() => local.hits.length > reloads || null, 'the reload', 10_000);
    check(true, 'Reload works');

    for (const [what, url, words] of [
      ['a home-network address', 'http://192.168.77.1/', /home network/],
      ['a name that leads home', 'http://home.example.test/', /home network/],
      ['the same over https', 'https://home.example.test/', /home network/],
      ['a name with a public and a home address', 'http://both.example.test/', /home network/],
      ['a name that leads to this computer', `http://self.example.test:${macPort}/`, /home network/],
      ['a public IPv6 address on the PC\'s own network', 'http://pcs-v6.example.test/', /home network/],
      ['a public IPv6 address on the Mac\'s own network', 'http://macs-v6.example.test/', /home network/],
      ['a website that redirects home', `${siteUrl}/to-home`, /home network/],
      ['the PC\'s own Ledung by its port', `http://localhost:${pcPort}/`, /Ledung's own page/],
      ['the PC\'s own Ledung by address', `http://127.0.0.1:${pcPort}/api/state`, /Ledung's own page/],
      ['the PC\'s own Ledung by name', 'https://pc.l.test/', /Ledung's own page/],
      ['the Mac\'s own Ledung by name', 'https://mac.l.test/', /Ledung's own page/],
      ['https on localhost', `https://localhost:${local.port}/`, /http only/],
    ] as const) {
      const r = await go(url);
      check(words.test(r.problem), `refused with words: ${what}`, r.problem || `no words, at ${r.at}`);
    }
    await snap(app, 'refused');

    console.log('== 4. A website tries to reach the PC\'s localhost ==');
    const mark = local.hits.length;
    await go(`${siteUrl}/attack`);
    await page.waitForTimeout(2500);
    const out = await app.evaluate(async ({ webContents }: any) => {
      const w = webContents.getAllWebContents().find((x: any) => x.getURL().endsWith('/attack'));
      return w ? w.executeJavaScript('document.getElementById("out").textContent') : 'not open';
    });
    check(['fetch', 'nocors', 'redirect', 'ws'].every((k) => out.includes(`${k} blocked`)) && !out.includes('REACHED'), 'each of the page\'s own tries is blocked', out);
    for (const how of ['navigate', 'form', 'redirect', 'window', 'blank', 'noopener', 'flood']) {
      const r = await go(`${siteUrl}/${how}`);
      if (how === 'flood') {
        await until(() => site.hits.some((h) => h.endsWith('/late')) || null, 'the late redirect to be asked for', 10_000);
        await page.waitForTimeout(6000);
        r.problem = await frame().locator('.browser-problem').first().innerText().catch(() => '');
      } else await page.waitForTimeout(800);
      if (!r.problem) r.problem = await frame().locator('.browser-problem').first().innerText().catch(() => '');
      // The browser's own error page keeps the address it did not open, so the page's origin tells.
      const origin = await app.evaluate(({ webContents }: any) => webContents.getAllWebContents().find((w: any) => w.session.storagePath?.includes('browser-')).mainFrame.origin);
      check(!origin.includes('localhost') && /website can't open/.test(r.problem), `a website's ${how} doesn't open localhost`, `${r.problem} origin ${origin}`);
    }
    check(local.hits.length === mark, 'nothing of it reached the local server', local.hits.slice(mark).join(', '));
    const typed = await go(`localhost:${local.port}/typed`);
    check(typed.at.endsWith('/typed'), 'typed after that, localhost still opens');
    // The tab's own check of a redirect, with the request filter in front of it taken away from outside (test review of
    // #937). The filter does not come back, so this is the last check that needs it.
    await app.evaluate(({ webContents }: any) => webContents.getAllWebContents().find((w: any) => w.session.storagePath?.includes('browser-')).session.webRequest.onBeforeRequest(null));
    const before = { local: local.hits.length, asked: site.hits.filter((h) => h.endsWith('/redirect')).length };
    const alone = await go(`${siteUrl}/redirect`);
    await page.waitForTimeout(800);
    if (!alone.problem) alone.problem = await frame().locator('.browser-problem').first().innerText().catch(() => '');
    check(site.hits.filter((h) => h.endsWith('/redirect')).length > before.asked && /website can't open/.test(alone.problem) && local.hits.length === before.local, 'without the request filter, the tab itself refuses a website\'s redirect to localhost', `${alone.problem} ${local.hits.slice(before.local).join(', ')}`);

    console.log('== 5. The proxy, a locked project, and the end ==');
    const proxies = await app.evaluate(async ({ session, webContents }: any) => {
      const w = webContents.getAllWebContents().find((x: any) => x.session.storagePath?.includes('browser-'));
      return w.session.resolveProxy('http://localhost:1/');
    });
    const proxyPort = Number(/127\.0\.0\.1:(\d+)/.exec(proxies)?.[1]);
    const stranger = await new Promise<number>((resolve, reject) => http.get({ host: '127.0.0.1', port: proxyPort, path: `http://localhost:${local.port}/stranger`, headers: { Host: `localhost:${local.port}` } }, (r) => { r.resume(); resolve(r.statusCode!); }).on('error', reject));
    check(stranger === 407, 'another program can\'t use the app\'s proxy', String(stranger));
    const ids = new DatabaseSync(path.join(pc.data, 'ledung.db'), { readOnly: true });
    const ledungId = (ids.prepare("SELECT value FROM meta WHERE key = 'browser-id'").get() as { value: string }).value;
    ids.close();
    const stored = await app.evaluate(({ webContents }: any) => webContents.getAllWebContents().find((w: any) => w.session.storagePath?.includes('browser-')).session.storagePath);
    check(path.basename(stored) === linkedPartition('pc.l.test', ledungId, 'Shop').replace('persist:', ''), 'sign-ins are kept under the PC\'s own name and project', path.basename(stored));
    const walled = await pc.api('POST', 'sessions', { project: 'Walled', text: 'Reply with the single word "ready" and stop.' });
    if (walled.json?.id) {
      sessions.push(walled.json.id);
      await show(walled.json.id);
      check(await frame().getByRole('button', { name: 'Browser', exact: true }).count() === 0, 'a locked project shows no Browser button');
    } else check(false, 'a session in the locked project started', JSON.stringify(walled.json));
    await show(session);
    // The panel opens by itself only soon after a session browsed.
    if (!(await frame().locator('.browser-box').count())) await frame().getByRole('button', { name: 'Browser', exact: true }).click();
    const rtc = await app.evaluate(({ webContents }: any) => webContents.getAllWebContents().find((w: any) => w.session.storagePath?.includes('browser-')).getWebRTCIPHandlingPolicy());
    check(rtc === 'disable_non_proxied_udp', "a page's calls can't go round the proxy", rtc);
    await page.waitForTimeout(1000);
    const placed = () => app.evaluate(({ BrowserWindow }: any) => BrowserWindow.getAllWindows().filter((w: any) => w.isVisible()).flatMap((w: any) => w.contentView.children.map((c: any) => c.getBounds())).filter((b: any) => b.width > 0));
    check((await placed()).length === 1, 'the view is on the window before a reload', JSON.stringify(await placed()));
    await frame().evaluate(() => { location.hash = '#/settings'; });
    await page.waitForTimeout(600);
    await show(session);
    await bar().waitFor({ timeout: 10_000 }).catch(async () => { await frame().getByRole('button', { name: 'Browser', exact: true }).click(); });
    await until(async () => (await placed()).length === 1 || null, 'the view again', 10_000);
    await frame().evaluate(() => location.reload());
    await page.waitForTimeout(6000);
    const shownNow = (await placed()).length;
    const wantedNow = await frame().locator('.browser-box').count();
    check(shownNow === wantedNow && wantedNow === 0, 'the PC\'s page reloaded: no view stays over the new page', `views ${shownNow}, boxes ${wantedNow}`);
    await frame().getByRole('button', { name: 'Browser', exact: true }).click();
    await until(async () => (await placed()).length === 1 || null, 'the view after the reload', 20_000);
    check(true, 'and it shows again with its Browser tab');
    await page.locator('nav.ctabs button.ctab').first().click();
    await page.waitForTimeout(1000);
    await snap(app, 'own-tab');
    console.log('== 6. Log out and on again in the tab ==');
    await page.locator('nav.ctabs a.ctab').first().click();
    await frame().evaluate(() => { location.hash = '#/settings/remote'; });
    await frame().getByRole('button', { name: 'Log out' }).first().click({ timeout: 10_000 });
    await until(async () => (await views()).length === 0 || null, 'the tabs to close at the log-off', 10_000);
    await show(session);
    if (!(await frame().locator('.browser-tab').count())) await frame().getByRole('button', { name: 'Browser', exact: true }).click();
    await frame().getByText('Log on to this computer to use its browser.').waitFor({ timeout: 10_000 });
    check(await frame().locator('.browser-problem').getByRole('button', { name: 'Log on' }).isVisible(), 'logged off: the tabs close, and the Browser tab says to log on, with its button');
    await snap(app, 'logged-off');
    const again = new DatabaseSync(path.join(pc.data, 'ledung.db'));
    again.prepare("UPDATE devices SET logged_on_at = ? WHERE kind = 'computer'").run(Date.now());
    again.close();
    await frame().getByText('Log on to this computer to use its browser.').waitFor({ state: 'detached', timeout: 30_000 });
    const back = await go(`localhost:${local.port}/again`);
    check(back.at.endsWith('/again') && !back.problem, 'logged on again: the browser works without a reload', JSON.stringify(back));
    // The browser of the app's own computer, as before: its own localhost straight from here, never its own Ledung.
    const own = await page.evaluate(async (o: { url: string; ledung: string }) => {
      const b = (window as any).ledungDesktop.browser;
      const opened = await b.go('own-check', 'Here', 'open', o.url);
      await new Promise((r) => setTimeout(r, 1500));
      return { opened, at: (await b.state('own-check'))?.url, ledung: await b.go('own-check', 'Here', 'open', o.ledung) };
    }, { url: `http://localhost:${local.port}/own`, ledung: `http://localhost:${macPort}/` });
    check(own.opened === null && own.at === `http://localhost:${local.port}/own` && /Ledung's own page/.test(own.ledung ?? ''), "the app's own computer's browser works as before", JSON.stringify(own));
    const link0 = (await mac.api('GET', 'links')).json.links[0];
    await mac.api('POST', `links/${link0.id}/remove`, {});
    await until(async () => (await views()).every((u) => u.endsWith('/own')) || null, 'the tabs to close at unlinking', 15_000);
    check(true, 'unlinked: the tabs are closed');
    check(pair.ledungs.pc.output().includes("EXERCISED #937 a linked computer's browser tab reached this computer's localhost"), 'the log line is there');
  } catch (e) {
    const w = await app?.firstWindow().catch(() => null);
    await w?.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => {});
    throw e;
  } finally {
    for (const id of sessions) await pc.api('POST', `sessions/${id}/stop`, {}).catch(() => {});
    await app?.evaluate(({ app: a }: any) => a.exit(0)).catch(() => {});
    await app?.close().catch(() => {});
    local.close();
    site.close();
    await pair.close();
    // A session's host outlives its Ledung: stopped by its command line, which holds this test's data folder.
    if (process.platform !== 'win32') try { execFileSync('pkill', ['-f', path.join(work, 'data-pc')]); } catch { /* none left */ }
  }
  console.log(failed() ? `${failed()} FAILED` : 'ALL PASSED');
  process.exitCode = failed() ? 1 : 0;
}

/** The app's window as it is drawn, its page and the browser's view each: a native view is not in the page's picture. */
async function snap(app: any, name: string): Promise<void> {
  const pictures = await app.evaluate(async ({ BrowserWindow }: any) => {
    const w = BrowserWindow.getAllWindows().find((x: any) => x.isVisible());
    const page = (await w.webContents.capturePage()).toPNG().toString('base64');
    const view = w.contentView.children.find((c: any) => c.webContents && c.webContents !== w.webContents && c.getBounds().width > 0);
    return { page, view: view ? (await view.webContents.capturePage()).toPNG().toString('base64') : null, id: w.getMediaSourceId() };
  });
  fs.writeFileSync(path.join(shots, `${name}-page.png`), Buffer.from(pictures.page, 'base64'));
  if (pictures.view) fs.writeFileSync(path.join(shots, `${name}-view.png`), Buffer.from(pictures.view, 'base64'));
  // The two together, by the window's own id (macOS); never the whole screen.
  const id = /^window:(\d+):/.exec(pictures.id)?.[1];
  if (process.platform === 'darwin' && id) try { execFileSync('screencapture', ['-x', '-o', `-l${id}`, path.join(shots, `${name}.png`)], { stdio: 'ignore' }); } catch { /* no permission: the two above stand */ }
}

main().catch((e) => { console.error(e); process.exit(1); });
