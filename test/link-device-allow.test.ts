// A device paired through a link sets up its passkey only once the computer it was paired with says yes, on its own
// screen or from a phone with its passkey; unlinking removes every device paired through that link, trusted or not
// (Fluffy-Fluffy-and-Bouncy/Project-Ledung#498). Two linked Ledungs in one process (linked-nodes.ts): the Mac's link
// key asks the PC for a pairing code, as the Mac's page does; the frame is a computer device on the PC.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { keyFor, LinkedNodes, until, type Node } from './linked-nodes.ts';
import { FakePasskey } from './fake-passkey.ts';
import { HANG_MS } from './limits.ts';

const nodes = new LinkedNodes();
after(() => nodes.close());

const NEEDS_ALLOW = /needs that computer's yes first/;
const NO_PASSKEY = /no passkey, so it can only look/;
const NOT_PAIRED = /not paired/;

let n = 0;
/** A linked Mac and PC; the PC trusts the Mac's screen only when asked. */
async function linked(trust = false) {
  n++;
  const mac = await nodes.ledung(`mac${n}.allow.test`);
  const pc = await nodes.ledung(`pc${n}.allow.test`);
  await nodes.link(mac, pc, 'Mac');
  const pcPage = await nodes.page(pc);
  const macPage = await nodes.page(mac);
  const macLink = (await pcPage('GET', 'links')).json.links[0] as { id: string; name: string };
  if (trust) assert.equal((await pcPage('POST', `links/${macLink.id}/trust`, { on: true })).status, 200);
  return { mac, pc, pcPage, macPage, macLink };
}

/** A pairing code asked for with the Mac's link key alone, used in a frame: the device it makes on the PC. */
async function pairWithKey(mac: Node, pc: Node, name = 'Mac browser') {
  const asked = await nodes.viaTunnel(pc.name, '/link/device-pair', { headers: { authorization: `Bearer ${keyFor(mac, pc)}` } });
  assert.equal(asked.status, 200, asked.body);
  return pairCode(pc, JSON.parse(asked.body).code, name);
}

async function pairCode(pc: Node, code: string, name: string) {
  const done = await nodes.viaTunnel(pc.name, '/pair', {
    body: new URLSearchParams({ code, name }).toString(),
    headers: { origin: `https://${pc.name}`, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-dest': 'iframe' },
  });
  assert.equal(done.status, 303, done.body);
  const cookie = /^(__Host-ledung_device=[0-9a-f]{64})/.exec(String(done.headers['set-cookie']))![1]!;
  const device = pc.server.devices.byCookie(cookie.split('=')[1]!)!;
  return { cookie, device, as: await asDevice(pc, cookie) };
}

/** Requests through a Ledung's public name as one of its devices, from that device's open page. */
async function asDevice(node: Node, cookie: string) {
  const pageKey = await nodes.publicPage(node, cookie);
  return async (route: string, body: unknown = {}, headers: Record<string, string> = {}) => {
    const res = await nodes.viaTunnel(node.name, `/api/${route}`, { body: JSON.stringify(body), headers: { origin: `https://${node.name}`, cookie, 'x-ledung-page': pageKey, ...headers } });
    let json: any = {};
    try { json = JSON.parse(res.body); } catch { /* not JSON */ }
    return { status: res.status, json };
  };
}
type As = Awaited<ReturnType<typeof asDevice>>;

/** Registers a passkey for the device; the status of the registration, and the key. */
async function enrol(as: As, rpID: string) {
  const key = new FakePasskey(rpID);
  const options = await as('passkey-options');
  if (options.status !== 200) return { status: options.status, error: String(options.json.error), key };
  const done = await as('passkey', { response: key.register(options.json) });
  return { status: done.status, error: String(done.json.error ?? ''), key };
}

/** This request signed by the device's passkey: the header it then carries. */
async function signed(as: As, key: FakePasskey, route: string, body: unknown = {}) {
  const got = await as('passkey-challenge', { method: 'POST', path: `/api/${route}`, body: JSON.stringify(body) });
  assert.equal(got.status, 200, JSON.stringify(got.json));
  return { 'x-ledung-passkey': key.header(got.json) };
}

/** A phone paired on the PC's own Settings, with its passkey. */
async function phoneOf(pc: Node, pcPage: Awaited<ReturnType<LinkedNodes['page']>>) {
  const code = new URL((await pcPage('POST', 'devices-pair', { kind: 'phone' })).json.url).pathname.slice('/p/'.length);
  const paired = await nodes.viaTunnel(pc.name, '/pair', { body: new URLSearchParams({ code, name: 'Phone' }).toString(), headers: { origin: `https://${pc.name}`, 'content-type': 'application/x-www-form-urlencoded' } });
  const cookie = /^(__Host-ledung_device=[0-9a-f]{64})/.exec(String(paired.headers['set-cookie']))![1]!;
  const as = await asDevice(pc, cookie);
  const { status, key } = await enrol(as, pc.name);
  assert.equal(status, 200, 'the phone sets up its passkey');
  return { as, key, cookie };
}

test('a device paired with a link key alone can look, and can set up no passkey, log on or change anything until the PC says yes', { timeout: HANG_MS }, async () => {
  const { mac, pc } = await linked();
  const frame = await pairWithKey(mac, pc);
  assert.equal(frame.device.kind, 'computer');
  // It looks.
  const state = await nodes.viaTunnel(pc.name, '/api/state', { method: 'GET', headers: { cookie: frame.cookie, origin: `https://${pc.name}` } });
  assert.equal(state.status, 200);
  // No passkey: neither here nor in a window of its own.
  const tried = await enrol(frame.as, pc.name);
  assert.equal(tried.status, 403, 'no passkey set up');
  assert.match(tried.error, NEEDS_ALLOW);
  // Its own page says its passkey waits for the PC's yes, and offers no set-up.
  const here = (await nodes.viaTunnel(pc.name, '/api/device', { method: 'GET', headers: { cookie: frame.cookie, origin: `https://${pc.name}` } }));
  assert.deepEqual([JSON.parse(here.body).mayAddPasskey, JSON.parse(here.body).passkeyNeedsAllow], [false, true]);
  const link = await frame.as('passkey-enrol-link');
  assert.equal(link.status, 403);
  assert.match(link.json.error, NEEDS_ALLOW);
  // So no log-on, no ordinary change, no away mode and no "!" command: each refused before it does anything.
  const logOn = await frame.as('passkey-challenge', { method: 'POST', path: '/api/device-unlock', body: '{}' });
  assert.equal(logOn.status, 403);
  for (const [route, body] of [['computers', { id: pc.name, name: 'Renamed' }], ['away', { until: '23:59' }], ['sessions/none/shell', { command: 'ls' }], ['permissions/none', { behavior: 'allow' }]] as const) {
    const res = await frame.as(route, body);
    assert.equal(res.status, 403, `${route}: ${JSON.stringify(res.json)}`);
    assert.match(res.json.error, NO_PASSKEY);
  }
  assert.equal(pc.server.devices.get(frame.device.id)!.credentialId, null);
});

test('Allow passkey on the PC\'s own page lets it set up its passkey within 10 minutes, then log on and change things', { timeout: HANG_MS }, async () => {
  const { mac, pc, pcPage } = await linked();
  const frame = await pairWithKey(mac, pc);
  // The card in Waiting for you names the device; Allow passkey there.
  await until(async () => (await pcPage('GET', 'state')).json.linkPairings[0]?.device?.id === frame.device.id, 'the card to name the device');
  const allowed = await pcPage('POST', `devices/${frame.device.id}/allow-passkey`, {});
  assert.equal(allowed.status, 200, JSON.stringify(allowed.json));
  assert.equal(allowed.json.until, nodes.clock + 10 * 60 * 1000);
  const card = (await pcPage('GET', 'state')).json.linkPairings[0];
  assert.equal(card.passkeyAllowedUntil, nodes.clock + 10 * 60 * 1000);
  // Now it may, and does.
  const done = await enrol(frame.as, pc.name);
  assert.equal(done.status, 200, done.error);
  const unlock = await frame.as('device-unlock', {}, await signed(frame.as, done.key, 'device-unlock'));
  assert.equal(unlock.status, 200, JSON.stringify(unlock.json));
  const change = await frame.as('computers', { id: pc.name, name: 'Renamed' });
  assert.equal(change.status, 200, JSON.stringify(change.json));
  // Its card no longer offers the yes.
  assert.equal((await pcPage('GET', 'state')).json.linkPairings[0].passkeySet, true);
  // Only one passkey: allowing again changes nothing.
  assert.equal((await pcPage('POST', `devices/${frame.device.id}/allow-passkey`, {})).status, 400);
  // With its passkey and logged on, an unlink removes it all the same.
  const macLink = (await pcPage('GET', 'links')).json.links[0] as { id: string };
  assert.equal((await pcPage('POST', `links/${macLink.id}/remove`, {})).status, 200);
  assert.equal((await look2(pc, frame.cookie)).status, 401);
  assert.equal(pc.server.devices.get(frame.device.id), null);
});

test('the yes lasts 10 minutes; after that it is asked again', { timeout: HANG_MS }, async () => {
  const { mac, pc, pcPage } = await linked();
  const frame = await pairWithKey(mac, pc);
  assert.equal((await pcPage('POST', `devices/${frame.device.id}/allow-passkey`, {})).status, 200);
  nodes.clock += 10 * 60 * 1000;
  const late = await enrol(frame.as, pc.name);
  assert.equal(late.status, 403);
  assert.match(late.error, NEEDS_ALLOW);
  // A fresh yes, long after pairing, opens a fresh 10 minutes.
  assert.equal((await pcPage('POST', `devices/${frame.device.id}/allow-passkey`, {})).status, 200);
  nodes.clock += 9 * 60 * 1000;
  assert.equal((await enrol(frame.as, pc.name)).status, 200);
});

test('a phone of the PC allows it with its passkey; the frame itself, a trusted frame and an unsigned phone can\'t', { timeout: HANG_MS }, async () => {
  const { mac, pc, pcPage, macLink } = await linked();
  const frame = await pairWithKey(mac, pc);
  const route = `devices/${frame.device.id}/allow-passkey`;
  // The frame, for itself.
  const self = await frame.as(route);
  assert.equal(self.status, 403);
  // Another frame of the Mac, logged on by the Mac's screen while the PC trusts it, vouched or not: never.
  assert.equal((await pcPage('POST', `links/${macLink.id}/trust`, { on: true })).status, 200);
  const macPage = await nodes.page(mac);
  const started = await macPage('POST', 'link-device-pair', { id: pc.name, auto: true, window: 'W'.repeat(20) });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  const trusted = await pairCode(pc, new URL(started.json.url).pathname.slice('/p/'.length), 'Trusted tab');
  const offer = await trusted.as('passkey-challenge', { method: 'POST', path: `/api/${route}`, body: '{}' });
  assert.equal(typeof offer.json.vouch, 'string', JSON.stringify(offer.json));
  assert.equal((await macPage('POST', 'link-vouch', { id: pc.name, challenge: offer.json.vouch })).status, 200);
  const vouched = await trusted.as(route, {}, { 'x-ledung-vouch': offer.json.vouch });
  assert.equal(vouched.status, 403, JSON.stringify(vouched.json));
  assert.equal(pc.server.devices.get(frame.device.id)!.passkeyAllowedAt, null, 'nothing allowed so far');
  assert.match((await enrol(frame.as, pc.name)).error, NEEDS_ALLOW);

  // A phone of the PC: unlocked but this request unsigned, refused; signed by its passkey, allowed.
  const phone = await phoneOf(pc, pcPage);
  assert.equal((await phone.as('device-unlock', {}, await signed(phone.as, phone.key, 'device-unlock'))).status, 200);
  const unsigned = await phone.as(route);
  assert.equal(unsigned.status, 403, JSON.stringify(unsigned.json));
  const viaPhone = await phone.as(route, {}, await signed(phone.as, phone.key, route));
  assert.equal(viaPhone.status, 200, JSON.stringify(viaPhone.json));
  assert.equal((await enrol(frame.as, pc.name)).status, 200);
});

test('only a device paired through a link is allowed so: not a phone, not a computer paired on the PC itself', { timeout: HANG_MS }, async () => {
  const { pc, pcPage } = await linked();
  const phone = await phoneOf(pc, pcPage);
  const phoneId = pc.server.devices.byCookie(phone.cookie.split('=')[1]!)!.id;
  assert.equal((await pcPage('POST', `devices/${phoneId}/allow-passkey`, {})).status, 400);
  // A computer paired from the PC's own Settings sets its passkey up as before, with no yes.
  const made = await pcPage('POST', 'devices-pair', { kind: 'computer' });
  const own = await pairCode(pc, new URL(made.json.url).pathname.slice('/p/'.length), 'Own computer');
  assert.equal(own.device.pairedVia, null);
  assert.equal((await pcPage('POST', `devices/${own.device.id}/allow-passkey`, {})).status, 400);
  assert.equal((await enrol(own.as, pc.name)).status, 200);
});

for (const trust of [false, true]) {
  test(`unlinking removes every device paired through that link, from either side (${trust ? 'trusted' : 'untrusted'} link)`, { timeout: HANG_MS }, async () => {
    // The PC unlinks the Mac.
    const one = await linked(trust);
    const a = await pairWithKey(one.mac, one.pc, 'Tab A');
    // One code per 10 minutes: the second tab comes from a later code.
    nodes.clock += 10 * 60 * 1000;
    const tabs = [a, await pairWithKey(one.mac, one.pc, 'Tab B')];
    // Where the PC trusts the Mac's screen, one of them logged on by that screen's vouch (as the page does): removed
    // all the same. (A tab logged on by its own passkey: the test above, through the yes.)
    if (trust) {
      const offer = await tabs[0]!.as('passkey-challenge', { method: 'POST', path: '/api/device-unlock', body: '{}' });
      assert.equal((await one.macPage('POST', 'link-vouch', { id: one.pc.name, challenge: offer.json.vouch })).status, 200);
      assert.equal((await tabs[0]!.as('device-unlock', {}, { 'x-ledung-vouch': offer.json.vouch })).status, 200);
      assert.equal((await tabs[0]!.as('computers', { id: one.pc.name, name: 'Logged on' })).status, 200, 'logged on: it changes things');
    }
    // A phone of the PC is not the link's, and stays.
    const phone = await phoneOf(one.pc, one.pcPage);
    const look = (cookie: string) => nodes.viaTunnel(one.pc.name, '/api/state', { method: 'GET', headers: { cookie, origin: `https://${one.pc.name}` } });
    for (const t of tabs) assert.equal((await look(t.cookie)).status, 200, 'each tab works before the unlink');
    assert.equal((await one.pcPage('POST', `links/${one.macLink.id}/remove`, {})).status, 200);
    for (const t of tabs) {
      const res = await look(t.cookie);
      assert.equal(res.status, 401, 'the tab is removed with the link');
      assert.match(JSON.parse(res.body).error, NOT_PAIRED);
      assert.equal(one.pc.server.devices.get(t.device.id), null);
    }
    assert.equal((await look(phone.cookie)).status, 200, 'the phone still works');

    // The Mac unlinks: the PC removes the link's devices when told.
    const two = await linked(trust);
    const c = await pairWithKey(two.mac, two.pc, 'Tab C');
    assert.equal((await look2(two.pc, c.cookie)).status, 200);
    const onMac = (await two.macPage('GET', 'links')).json.links[0];
    assert.equal((await two.macPage('POST', `links/${onMac.id}/remove`, {})).status, 200);
    await until(async () => (await look2(two.pc, c.cookie)).status === 401, 'the PC to remove the tab');
    assert.equal(two.pc.server.devices.get(c.device.id), null);
  });
}

const look2 = (pc: Node, cookie: string) => nodes.viaTunnel(pc.name, '/api/state', { method: 'GET', headers: { cookie, origin: `https://${pc.name}` } });
