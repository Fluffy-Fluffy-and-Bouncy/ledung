// The proxy a linked computer's browser goes through (issue #937, docs/steps/browser-panel.md, "Where the requests
// go"): one per project there, for everything its pages ask for. localhost goes to the other computer over the link; a
// website is looked up here, refused when any of its addresses is not public, and reached at the address that was
// checked. It listens on 127.0.0.1 only and wants a password only this app has. No Electron here, so the tests run it.
import crypto from 'node:crypto';
import dns from 'node:dns';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { chunked, rawHeaders, refusalPage, WHY_HEADER } from '../src/browser/http-forward.ts';
import { isLoopbackHost, isPublicAddress, plainHost } from '../src/browser/net-addresses.ts';
import { HOME_NETWORK, linkedRefusal, type TwoComputers } from './linked-rules.ts';

const CONNECT_MS = 15_000;
export const PROXY_USER = 'ledung';
const NOT_CONNECTED = 'That computer is not connected just now; try again in a moment.';

export interface LinkedProxyOptions {
  two(): TwoComputers;
  /** A stream to the other computer's localhost, or null while it isn't connected. */
  openLocal(host: string, port: number): Duplex | null;
  /** For tests: how a name is looked up, and how a checked address is reached. */
  lookup?: (host: string) => Promise<string[]>;
  connect?: (address: string, port: number) => net.Socket;
}

/** Words the person or the session reads. */
class Refused extends Error {}

export class LinkedProxy {
  readonly password = crypto.randomBytes(24).toString('base64url');
  private readonly opts: LinkedProxyOptions;
  private readonly server: http.Server;
  private readonly sockets = new Set<Duplex>();
  /** Why the last request to an address was refused: a page's https connection can't carry the words itself. */
  private readonly refusals = new Map<string, string>();

  constructor(opts: LinkedProxyOptions) {
    this.opts = opts;
    this.server = http.createServer((req, res) => void this.request(req, res));
    this.server.on('connect', (req: IncomingMessage, client: Duplex, head: Buffer) => void this.tunnel(req, client, head));
    this.server.on('upgrade', (_req, client: Duplex) => client.destroy());
    this.server.on('clientError', (_e, client) => client.destroy());
    this.server.on('connection', (s) => this.track(s));
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => resolve());
    });
  }

  get port(): number {
    return (this.server.address() as net.AddressInfo).port;
  }

  close(): void {
    this.server.close();
    for (const s of this.sockets) s.destroy();
  }

  /** Why the last request to this address's host and port was refused, once; null: it wasn't. */
  refusal(url: string): string | null {
    let key: string;
    try {
      const u = new URL(url);
      key = `${plainHost(u.hostname)}:${u.port || (u.protocol === 'https:' ? 443 : 80)}`;
    } catch {
      return null;
    }
    const why = this.refusals.get(key) ?? null;
    this.refusals.delete(key);
    return why;
  }

  private track(s: Duplex): void {
    this.sockets.add(s);
    s.on('error', () => {});
    s.once('close', () => this.sockets.delete(s));
  }

  private allowed(req: IncomingMessage): boolean {
    const given = Buffer.from(String(req.headers['proxy-authorization'] ?? ''));
    const want = Buffer.from(`Basic ${Buffer.from(`${PROXY_USER}:${this.password}`).toString('base64')}`);
    return given.length === want.length && crypto.timingSafeEqual(given, want);
  }

  /** A connection for a host and port: the other computer's localhost, or a website at an address checked here. */
  private async open(scheme: 'http' | 'https', host: string, port: number): Promise<Duplex> {
    const key = `${host}:${port}`;
    this.refusals.delete(key);
    try {
      // A tunnel's scheme isn't said; localhost is carried and read there, so https to it ends there.
      const why = linkedRefusal(`${isLoopbackHost(host) ? 'http' : scheme}://${net.isIPv6(host) ? `[${host}]` : host}:${port}/`, this.opts.two());
      if (why) throw new Refused(why);
      if (isLoopbackHost(host)) {
        const stream = this.opts.openLocal(host, port);
        if (!stream) throw new Refused(NOT_CONNECTED);
        this.track(stream);
        return stream;
      }
      const addresses = net.isIP(host) ? [host] : await (this.opts.lookup ?? lookupAll)(host);
      // Any address at home refuses the name: one that answers with both could otherwise choose later.
      if (!addresses.length || !addresses.every((a) => isPublicAddress(a, this.opts.two().near))) throw new Refused(HOME_NETWORK);
      return await this.dial(addresses, port);
    } catch (e) {
      if (e instanceof Refused) {
        if (this.refusals.size > 200) this.refusals.clear();
        this.refusals.set(key, e.message);
      }
      throw e;
    }
  }

  private async dial(addresses: string[], port: number): Promise<net.Socket> {
    let last: Error = new Error('no address');
    for (const address of addresses) {
      const socket = (this.opts.connect ?? ((host, p) => net.connect({ host, port: p })))(address, port);
      this.track(socket);
      try {
        await new Promise<void>((resolve, reject) => {
          const late = setTimeout(() => reject(new Error('no answer')), CONNECT_MS);
          socket.once('connect', () => { clearTimeout(late); resolve(); });
          socket.once('error', (e) => { clearTimeout(late); reject(e); });
          socket.once('close', () => { clearTimeout(late); reject(new Error('closed')); });
        });
        return socket;
      } catch (e) {
        last = e as Error;
        socket.destroy();
      }
    }
    throw last;
  }

  /** An http address: the request line holds all of it. */
  private async request(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const answer = (status: number, why: string, headers: Record<string, string> = {}) => {
      if (res.headersSent) return void res.destroy();
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
      res.end(refusalPage(why));
    };
    // A page elsewhere that calls this port sends a plain path, never a whole address.
    let u: URL;
    try {
      u = new URL(req.url ?? '');
    } catch {
      return answer(400, 'This is not a page.');
    }
    if (!this.allowed(req)) return answer(407, 'Not for other programs.', { 'Proxy-Authenticate': 'Basic realm="Ledung"' });
    if (u.protocol !== 'http:') return answer(400, 'Only http here.');
    try {
      const socket = await this.open('http', plainHost(u.hostname), Number(u.port || 80));
      if (res.destroyed) return void socket.destroy();
      const headers = rawHeaders(req).filter((_h, i, all) => all[i - (i % 2)]!.toLowerCase() !== 'host');
      const up = http.request({
        method: req.method, path: `${u.pathname}${u.search}`, createConnection: () => socket as net.Socket, setDefaultHeaders: false,
        headers: ['Host', u.host, ...headers, ...(chunked(req) ? ['Transfer-Encoding', 'chunked'] : []), 'Connection', 'close'],
      });
      up.on('response', (from) => {
        const why = isLoopbackHost(u.hostname) ? from.headers[WHY_HEADER] : undefined;
        if (typeof why === 'string') this.refusals.set(`${plainHost(u.hostname)}:${u.port || 80}`, words(why));
        res.writeHead(from.statusCode ?? 502, from.statusMessage, rawHeaders(from));
        // At once: an event stream's first event may be long in coming.
        res.flushHeaders();
        from.on('error', () => res.destroy());
        from.pipe(res);
      });
      up.on('error', () => answer(502, `${u.host} did not answer.`));
      res.once('close', () => up.destroy());
      req.pipe(up);
    } catch (e) {
      answer(e instanceof Refused ? 403 : 502, e instanceof Refused ? e.message : `${u.host} could not be reached (${(e as Error).message}).`);
    }
  }

  /** https, and every WebSocket: a tunnel to a host and port. */
  private async tunnel(req: IncomingMessage, client: Duplex, head: Buffer): Promise<void> {
    const end = (status: string, more = '') => client.end(`HTTP/1.1 ${status}\r\n${more}Content-Length: 0\r\nConnection: close\r\n\r\n`);
    if (!this.allowed(req)) return void client.write('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Ledung"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n', () => client.end());
    const m = /^(\[[0-9a-f:.]+\]|[^:/@\s]+):(\d{1,5})$/i.exec(req.url ?? '');
    if (!m) return void end('400 Bad Request');
    try {
      const socket = await this.open('https', plainHost(m[1]!), Number(m[2]));
      if (client.destroyed) return void socket.destroy();
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) socket.write(head);
      client.once('close', () => socket.destroy());
      socket.once('close', () => client.destroy());
      socket.pipe(client).pipe(socket);
    } catch (e) {
      end(e instanceof Refused ? '403 Forbidden' : '502 Bad Gateway');
    }
  }
}

function words(encoded: string): string {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return 'That computer refused it.';
  }
}

async function lookupAll(host: string): Promise<string[]> {
  return (await dns.promises.lookup(host, { all: true, verbatim: true })).map((a) => a.address);
}
