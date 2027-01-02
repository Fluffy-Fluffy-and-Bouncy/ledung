// Which network addresses the browser in a linked computer's tab may reach (issue #937, docs/steps/browser-panel.md,
// "In a linked computer's tab"): loopback names mean the other computer, and anything else must be a public address.
// Used by the app's proxy and by the other Ledung, so only Node's own modules here; the page never loads it.
import net from 'node:net';
import os from 'node:os';

/** A host as a URL or a Host header has it, without brackets or a final dot, in lower case. */
export function plainHost(host: string): string {
  return host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

/** A name or address that means "this computer" wherever it is used: localhost, *.localhost, 127.*, ::1. */
export function isLoopbackHost(host: string): boolean {
  const h = plainHost(host);
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || (net.isIPv4(h) && h.startsWith('127.'));
}

/** Everything in IPv4 that is not a public computer's address (IANA's special-purpose registry). */
const SPECIAL_V4 = new net.BlockList();
for (const [range, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) SPECIAL_V4.addSubnet(range, bits, 'ipv4');

/** Public IPv6 is 2000::/3; within it, the tunnels that carry an IPv4 address and the documentation ranges are not. */
const GLOBAL_V6 = new net.BlockList();
GLOBAL_V6.addSubnet('2000::', 3, 'ipv6');
const SPECIAL_V6 = new net.BlockList();
for (const [range, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) SPECIAL_V6.addSubnet(range, bits, 'ipv6');

/** The eight groups of an IPv6 address, or null. */
function groups(ip: string): number[] | null {
  if (!net.isIPv6(ip) || ip.includes('%')) return null;
  // The URL parser writes one form: no dotted end, the longest run of zeros as "::".
  const text = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const [head, tail] = text.split('::');
  const part = (s: string | undefined) => (s ? s.split(':').map((g) => parseInt(g, 16)) : []);
  const a = part(head);
  const b = part(tail);
  return text.includes('::') ? [...a, ...new Array<number>(8 - a.length - b.length).fill(0), ...b] : a;
}

/** The IPv4 address inside a mapped (::ffff:0:0/96) or NAT64 (64:ff9b::/96) one, or null. */
function embeddedV4(g: number[]): string | null {
  const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  const mapped = zeros(0, 5) && g[5] === 0xffff;
  const nat64 = g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6);
  if (!mapped && !nat64) return null;
  return [g[6]! >> 8, g[6]! & 255, g[7]! >> 8, g[7]! & 255].join('.');
}

/** A network as "address/bits". */
export type Network = string;
/** At most this many networks are taken from the other computer. */
const MAX_NETWORKS = 64;

/** The networks a computer is on, as it tells the app: what is at home may have a public IPv6 address. */
export function ownNetworks(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): Network[] {
  const all = Object.values(interfaces).flatMap((list) => list ?? []).filter((i) => !i.internal && i.cidr && !i.address.startsWith('fe80')).map((i) => i.cidr!);
  return [...new Set(all)].slice(0, MAX_NETWORKS);
}

/** Networks as a list to look addresses up in; what isn't one is left out. */
export function networkList(networks: unknown): net.BlockList {
  const list = new net.BlockList();
  if (!Array.isArray(networks)) return list;
  for (const n of networks.slice(0, MAX_NETWORKS)) {
    const m = typeof n === 'string' ? /^([0-9a-f.:]+)\/(\d{1,3})$/i.exec(n) : null;
    const family = m ? net.isIP(m[1]!) : 0;
    const bits = m ? Number(m[2]) : 0;
    if (!family || bits < 1 || bits > (family === 4 ? 32 : 128)) continue;
    list.addSubnet(m![1]!, bits, family === 4 ? 'ipv4' : 'ipv6');
  }
  return list;
}

/** Whether an IP address is a public computer's, and on none of `near` (the networks the two computers are on). */
export function isPublicAddress(address: string, near: readonly net.BlockList[] = []): boolean {
  if (net.isIPv4(address)) return !SPECIAL_V4.check(address, 'ipv4') && !near.some((l) => l.check(address, 'ipv4'));
  const g = groups(address);
  if (!g) return false;
  const v4 = embeddedV4(g);
  if (v4) return isPublicAddress(v4, near);
  return GLOBAL_V6.check(address, 'ipv6') && !SPECIAL_V6.check(address, 'ipv6') && !near.some((l) => l.check(address, 'ipv6'));
}
