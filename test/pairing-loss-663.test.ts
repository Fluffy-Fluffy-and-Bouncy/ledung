// Computer tabs keep asking to pair again (issue #663; Martin, 2026-12-15, Ledung question #1213 on mack-benack:
// "a — All four: B, C, E and A"). A: on a computer the other one trusts (#313), a tab that is not paired pairs itself
// through the link, with no press, and the same window's earlier device goes, so Settings lists one row per window.
// B: the not-paired page and the bar say each browser and the app pair on their own. C: the desktop app writes its
// renewed cookies to disk at once (desktop/cookies.ts; the kill itself is the probe's, desktop/probe "frameskill").
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { keyFor, LinkedNodes, until, type Node } from './linked-nodes.ts';
import { HANG_MS } from './limits.ts';
import { AUTO_CODE_MS, DEVICE_COOKIE, Devices, PAIR_CODE_MS } from '../src/server/devices.ts';
import { COOKIE_NAME } from '../src/server/security.ts';
import { openDatabase } from '../src/store/database.ts';
import { frameWindowKey, pairsByItself, pairsThroughLink } from '../web/src/computerFrame.ts';
import { RENEWED_COOKIES, writeAtOnce } from '../desktop/cookies.ts';

const nodes = new LinkedNodes();
after(() => nodes.close());

const ELECTRON_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Ledung/3.15 Chrome/140.0.0.0 Electron/45.3.3 Safari/537.36';
const WINDOW_A = 'aaaaaaaaaaaaaaaaaaaaaa';
const WINDOW_B = 'bbbbbbbbbbbbbbbbbbbbbb';

let n = 0;
/** A linked Mac and PC; `trusted`: the PC trusts the Mac's own screen (#313), and the Mac's tab shows it. */
async function linked(trusted: boolean) {
  n++;
  const mac = await nodes.ledung(`mac${n}.repair.test`);
  const pc = await nodes.ledung(`pc${n}.repair.test`);
  await nodes.link(mac, pc, 'Mac');
  const macPage = await nodes.page(mac);
  const pcPage = await nodes.page(pc);
  if (trusted) {
    const macLink = (await pcPage('GET', 'links')).json.links[0] as { id: string };
    assert.equal((await pcPage('POST', `links/${macLink.id}/trust`, { on: true })).status, 200);
    await until(async () => ((await macPage('GET', 'state')).json.computers as { id: string; trustsUs?: boolean }[]).find((c) => c.id === pc.name)?.trustsUs === true, 'the Mac to see the PC trusts it');
  }
  return { mac, pc, macPage, pcPage };
}

/** What the frame does with a pairing link: opens the form, then sends it from inside the frame, as pair.js does. */
async function frameOpens(pc: Node, url: string, ua = ELECTRON_UA) {
  const route = new URL(url).pathname;
  const form = await nodes.viaTunnel(pc.name, route, { method: 'GET', headers: { 'user-agent': ua } });
  const name = /name="name" value="([^"]*)"/.exec(form.body)?.[1] ?? '';
  const done = await nodes.viaTunnel(pc.name, '/pair', {
    body: new URLSearchParams({ code: route.slice('/p/'.length), name }).toString(),
    headers: { origin: `https://${pc.name}`, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-dest': 'iframe', 'user-agent': ua },
  });
  const cookie = /^(__Host-ledung_device=[0-9a-f]{64})/.exec(String(done.headers['set-cookie']))?.[1] ?? null;
  return { form, done, cookie };
}

const cookieValue = (cookie: string) => cookie.split('=')[1]!;

test('A: a tab the PC trusts pairs itself through the link with no press, goes straight on to Ledung, and shows no card', { timeout: HANG_MS }, async () => {
  const { pc, macPage, pcPage } = await linked(true);
  const started = await macPage('POST', 'link-device-pair', { id: pc.name, auto: true, window: WINDOW_A });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  assert.match(started.json.url, new RegExp(`^https://${pc.name.replace(/\./g, '\\.')}/p/[0-9a-z]{20}$`));

  const { form, done, cookie } = await frameOpens(pc, started.json.url);
  // The form sends itself (pair.js reads data-auto), named for what pairs: the app, on the Mac.
  assert.equal(form.status, 200);
  assert.match(form.body, /<form method="post" action="\/pair" data-auto="1">/);
  assert.match(form.body, /value="Ledung app on Mac"/);
  assert.equal(done.status, 303, done.body);
  assert.match(String(done.headers['set-cookie']), /SameSite=None; Partitioned/);
  assert.ok(cookie);

  // The page after pairing goes on to Ledung's page itself once the cookie came back, not to Settings.
  const check = String(done.headers.location);
  assert.match(check, /^\/pair\?done=[0-9a-f]{32}$/);
  const after = await nodes.viaTunnel(pc.name, check, { method: 'GET', headers: { cookie } });
  assert.equal(after.status, 303);
  assert.equal(after.headers.location, '/');

  // A computer paired through the link from the Mac, read-only until the Mac's screen vouches (#313).
  const device = pc.server.devices.byCookie(cookieValue(cookie))!;
  assert.equal(device.kind, 'computer');
  assert.equal(device.pairedVia, 'Mac');
  assert.equal(device.name, 'Ledung app on Mac');
  // No card in Waiting for you: the PC trusts the Mac, and a card for each re-pair is the nagging this ends.
  assert.deepEqual((await pcPage('GET', 'state')).json.linkPairings, []);
  // The same probe finds the card a press of the button makes (self-check of #663, finding 2).
  const button = await macPage('POST', 'link-device-pair', { id: pc.name, window: WINDOW_B });
  assert.equal(button.status, 200, JSON.stringify(button.json));
  assert.ok((await frameOpens(pc, button.json.url)).cookie);
  await until(async () => (await pcPage('GET', 'state')).json.linkPairings.length === 1, 'the button\'s card on the PC');
});

test('A: pairing the same window again removes its earlier device; other windows and the button\'s pairings stay', { timeout: HANG_MS }, async () => {
  const { pc, macPage, pcPage } = await linked(true);
  const pairWindow = async (window: string, ua = ELECTRON_UA) => {
    const started = await macPage('POST', 'link-device-pair', { id: pc.name, auto: true, window });
    assert.equal(started.status, 200, JSON.stringify(started.json));
    const { cookie } = await frameOpens(pc, started.json.url, ua);
    assert.ok(cookie);
    return cookie;
  };
  const appFirst = await pairWindow(WINDOW_A);
  const chrome = await pairWindow(WINDOW_B, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36');
  // The button, with no window key (a page from before this change): never replaced.
  nodes.clock += 10 * 60 * 1000;
  const button = await macPage('POST', 'link-device-pair', { id: pc.name });
  assert.equal(button.status, 200, JSON.stringify(button.json));
  const buttonCookie = (await frameOpens(pc, button.json.url, 'node')).cookie!;
  const ids = (cookies: string[]) => cookies.map((c) => pc.server.devices.byCookie(cookieValue(c))?.id ?? null);
  const [appId, chromeId, buttonId] = ids([appFirst, chrome, buttonCookie]);
  assert.ok(appId && chromeId && buttonId);
  const before = (await pcPage('GET', 'devices')).json.devices.map((d: { name: string }) => d.name).sort();
  assert.deepEqual(before, ['Browser on Mac', 'Chrome on Mac', 'Ledung app on Mac']);

  // The app's window lost its cookie and pairs again: its earlier device goes, the others stay.
  const appAgain = await pairWindow(WINDOW_A);
  assert.equal(pc.server.devices.byCookie(cookieValue(appFirst)), null, 'the earlier device of that window is removed');
  assert.equal(pc.server.devices.get(appId!), null);
  assert.ok(pc.server.devices.byCookie(cookieValue(appAgain)));
  assert.equal(pc.server.devices.get(chromeId!)?.id, chromeId, 'another window keeps its pairing');
  assert.equal(pc.server.devices.get(buttonId!)?.id, buttonId, 'a pairing with no window key is never replaced');
  const now = (await pcPage('GET', 'devices')).json.devices.map((d: { name: string }) => d.name).sort();
  assert.deepEqual(now, ['Browser on Mac', 'Chrome on Mac', 'Ledung app on Mac'], 'one row per window');
});

test('A: only where the PC trusts the Mac\'s screen; the button still pairs without trust', { timeout: HANG_MS }, async () => {
  const { mac, pc, macPage, pcPage } = await linked(false);
  // The Mac's page asks by itself: the Mac refuses, as the PC does not trust it.
  const refused = await macPage('POST', 'link-device-pair', { id: pc.name, auto: true, window: WINDOW_A });
  assert.equal(refused.status, 403);
  assert.match(refused.json.error, /does not trust this computer's screen; pair with the button/);
  // Asked of the PC straight over the link with the Mac's key: the PC checks its own trust too.
  const direct = await nodes.viaTunnel(pc.name, '/link/device-pair-auto', { headers: { authorization: `Bearer ${keyFor(mac, pc)}` }, body: JSON.stringify({ window: WINDOW_A }) });
  assert.equal(direct.status, 403, direct.body);
  assert.match(JSON.parse(direct.body).error, /does not trust Mac's screen/);
  // Nothing was made: no card, no code.
  assert.deepEqual((await pcPage('GET', 'state')).json.linkPairings, []);
  // The button still works, with its press, form and card.
  const button = await macPage('POST', 'link-device-pair', { id: pc.name, window: WINDOW_A });
  assert.equal(button.status, 200, JSON.stringify(button.json));
  const { form, cookie } = await frameOpens(pc, button.json.url);
  assert.doesNotMatch(form.body, /data-auto/);
  assert.ok(cookie);
  await until(async () => (await pcPage('GET', 'state')).json.linkPairings.length === 1, 'the button\'s card on the PC');
});

test('A: at most 4 pairings by itself per linked computer in 10 minutes, apart from the button\'s limit', { timeout: HANG_MS }, async () => {
  const { pc, macPage } = await linked(true);
  for (let i = 0; i < 4; i++) assert.equal((await macPage('POST', 'link-device-pair', { id: pc.name, auto: true, window: WINDOW_A })).status, 200, `pairing ${i + 1}`);
  const fifth = await macPage('POST', 'link-device-pair', { id: pc.name, auto: true, window: WINDOW_A });
  assert.equal(fifth.status, 502);
  assert.match(fifth.json.error, /429: Mac paired its tabs here 4 times in 10 minutes/);
  // The button's own limit is apart: it still makes its one code.
  assert.equal((await macPage('POST', 'link-device-pair', { id: pc.name })).status, 200);
  nodes.clock += 10 * 60 * 1000;
  assert.equal((await macPage('POST', 'link-device-pair', { id: pc.name, auto: true, window: WINDOW_A })).status, 200);
  // A window key is needed: without it nothing would be replaced, and each try would add a row.
  nodes.clock += 10 * 60 * 1000;
  const keyless = await macPage('POST', 'link-device-pair', { id: pc.name, auto: true });
  assert.equal(keyless.status, 502);
  assert.match(keyless.json.error, /400: Send the window's key/);
});

test('A: pairing by itself has a route of its own; the button\'s route never pairs by itself, whatever the body says', { timeout: HANG_MS }, async () => {
  // So an older Ledung, which has no such route, answers 404 and makes no code, card or limit use, instead of taking
  // the page's try for a press of the button (self-check of #663, finding 1).
  const { mac, pc, pcPage } = await linked(true);
  const viaButton = await nodes.viaTunnel(pc.name, '/link/device-pair', { headers: { authorization: `Bearer ${keyFor(mac, pc)}` }, body: JSON.stringify({ auto: true, window: WINDOW_A }) });
  assert.equal(viaButton.status, 200, viaButton.body);
  const { form } = await frameOpens(pc, `https://${pc.name}/p/${JSON.parse(viaButton.body).code}`);
  assert.doesNotMatch(form.body, /data-auto/);
  await until(async () => (await pcPage('GET', 'state')).json.linkPairings.length === 1, 'the button\'s card');
  nodes.clock += 10 * 60 * 1000;
  const viaOwn = await nodes.viaTunnel(pc.name, '/link/device-pair-auto', { headers: { authorization: `Bearer ${keyFor(mac, pc)}` }, body: JSON.stringify({ window: WINDOW_A }) });
  assert.equal(viaOwn.status, 200, viaOwn.body);
  assert.match((await frameOpens(pc, `https://${pc.name}/p/${JSON.parse(viaOwn.body).code}`)).form.body, /data-auto="1"/);
});

test('A: a code made by itself never ends the code Settings shows, nor another window\'s, and lasts two minutes', () => {
  let now = 1_000_000;
  const devices = new Devices(openDatabase(':memory:'), () => now);
  const phone = devices.newPairCode('phone');
  const a = devices.newAutoCode({ link: 'link-1', name: 'Mac', window: WINDOW_A });
  const b = devices.newAutoCode({ link: 'link-1', name: 'Mac', window: WINDOW_B });
  assert.ok(devices.codeValid(phone.code), 'the phone\'s code still works');
  assert.equal(devices.autoCodeVia(a.code), 'Mac');
  assert.equal(devices.autoCodeVia(phone.code), null, 'Settings\' code is not one made by itself');
  const paired = devices.pair(a.code, 'App on Mac', true)!;
  assert.equal(paired.auto, true);
  assert.equal(paired.device.kind, 'computer');
  assert.equal(devices.pair(a.code, 'again', true), null, 'used once');
  assert.ok(devices.codeValid(phone.code));
  now += AUTO_CODE_MS;
  assert.equal(devices.pair(b.code, 'late', true), null, 'two minutes, then gone');
  assert.ok(AUTO_CODE_MS < PAIR_CODE_MS);
  assert.equal(devices.pair(phone.code, 'Phone')!.auto, false);
  // Unlinking closes them as it closes the button's (review 275, Important 1).
  const c = devices.newAutoCode({ link: 'link-1', name: 'Mac', window: WINDOW_A });
  devices.closeCodeUnlessLinked(new Set(['link-2']));
  assert.equal(devices.pair(c.code, 'after unlink', true), null);
});

test('A: the page pairs a frame by itself only where Pair through the link is offered and that computer trusts it, once', () => {
  const pc = { id: 'pc.example.test', name: 'PC', colour: 'green' as const, url: 'https://pc.example.test/', here: false, linked: true, trustsUs: true, config: { name: 'PC', colour: 'green' as const } };
  assert.equal(pairsByItself(pc, false, false, 'not-paired', false), true);
  assert.equal(pairsByItself(pc, false, false, 'not-paired', true), false, 'tried once already: the button');
  assert.equal(pairsByItself({ ...pc, trustsUs: false }, false, false, 'not-paired', false), false, 'not trusted: the button');
  assert.equal(pairsByItself(pc, false, false, 'paired', false), false, 'paired');
  assert.equal(pairsByItself(pc, false, false, 'unknown', false), false, 'not answered yet');
  assert.equal(pairsByItself(pc, true, false, 'not-paired', false), false, 'through the public name: a phone');
  assert.equal(pairsByItself(pc, false, true, 'not-paired', false), false, 'this page in a frame');
  // The button's own rule is unchanged where trusted.
  assert.equal(pairsThroughLink(pc, false, false, 'not-paired'), true);
});

test('A: the window key is made once per computer and kept; none when the page can keep nothing', () => {
  const kept = new Map<string, string>();
  const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  let made = 0;
  const random = () => {
    made++;
    return new Uint8Array(16).fill(made);
  };
  const first = frameWindowKey(store, 'pc.example.test', random);
  assert.match(first!, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(frameWindowKey(store, 'pc.example.test', random), first, 'kept');
  const other = frameWindowKey(store, 'other.example.test', random);
  assert.notEqual(other, first, 'one per computer');
  assert.equal(made, 2);
  const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  assert.equal(frameWindowKey(blocked, 'pc.example.test', random), null);
  const forgetful = { getItem: () => null, setItem: () => {} };
  assert.equal(frameWindowKey(forgetful, 'pc.example.test', random), null, 'a key not kept is no key');
});

test('B: the not-paired page and the bar say each browser and the Ledung app pair on their own', { timeout: HANG_MS }, async () => {
  const { pc } = await linked(false);
  const page = await nodes.viaTunnel(pc.name, '/', { method: 'GET', headers: { 'sec-fetch-dest': 'iframe' } });
  assert.match(page.body, /<h1>Pair this device first<\/h1>/);
  assert.match(page.body, /Each browser, and the Ledung app, pairs on its own/);
  const bar = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'src', 'components', 'ComputerTabs.tsx'), 'utf8');
  assert.match(bar, /Not paired with \{computer\.name\} in this tab\? Each browser, and the Ledung app, pairs on its own\./);
});

test('C: the desktop app writes a renewed or new Ledung cookie to disk at once, not a removal or another cookie', () => {
  assert.equal(writeAtOnce({ name: '__Host-ledung_device' }, false), true, 'a tab\'s device cookie set or renewed');
  assert.equal(writeAtOnce({ name: 'ledung_auth' }, false), true, 'the app\'s own sign-in renewed');
  assert.equal(writeAtOnce({ name: '__Host-ledung_device' }, true), false, 'the old value going');
  assert.equal(writeAtOnce({ name: 'something_else' }, false), false);
  // Every cookie Ledung renews daily, by the server's own names: a renamed one fails here, not in a killed app.
  assert.deepEqual([...RENEWED_COOKIES].sort(), [COOKIE_NAME, DEVICE_COOKIE].sort());
});
