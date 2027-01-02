// This computer's localhost for the browser in its tab on another computer (issue #937, docs/steps/browser-panel.md,
// "What the other Ledung checks for itself"). Each stream the app opens is served by an HTTP server of its own here,
// which never listens: it reads every request, checks it, and sends it on to this computer's loopback. Raw bytes are
// never passed on before a request was checked, and nothing here relies on the app having checked anything.
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { chunked, rawHeaders, refusalPage, WHY_HEADER } from './http-forward.ts';
import type { StreamTarget } from '../shared/linked-browser.ts';
import { isLoopbackHost, plainHost } from './net-addresses.ts';

/** How long a local server may take to take the connection. */
const CONNECT_MS = 10_000;

/** Whether an Origin or Referer is a page served from a localhost over http. */
function localPage(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' && isLoopbackHost(u.hostname);
  } catch {
    return false;
  }
}

/** The target a stream's open names, or why it is refused. `ownPort`: this Ledung's, which is never reached. */
export function readTarget(raw: unknown, ownPort: number): StreamTarget | string {
  const t = raw as Partial<StreamTarget> | null;
  if (!t || typeof t !== 'object' || typeof t.project !== 'string' || typeof t.host !== 'string' || !Number.isInteger(t.port) || t.port! < 1 || t.port! > 65535) return 'Not an address.';
  if (!isLoopbackHost(t.host)) return 'Only localhost is carried to this computer.';
  if (t.port === ownPort) return "The browser never opens Ledung's own page.";
  return { project: t.project, host: plainHost(t.host), port: t.port! };
}

/**
 * Why a request may not go to this computer's localhost, or null. The browser itself writes these headers and a page
 * can't change them, so a website's request is told apart here whatever the app did with it.
 */
export function refusedRequest(headers: http.IncomingHttpHeaders, target: Pick<StreamTarget, 'host' | 'port'>): string | null {
  let host: URL;
  try {
    host = new URL(`http://${headers.host ?? ''}/`);
  } catch {
    return 'The request names no host.';
  }
  if (plainHost(host.hostname) !== target.host || Number(host.port || 80) !== target.port) return 'The request names another host than it was sent to.';
  const website = 'A website can\'t reach this computer\'s localhost; only a page served from it can.';
  if (headers.origin !== undefined && !localPage(headers.origin)) return website;
  const site = headers['sec-fetch-site'];
  if (site === 'cross-site' && !localPage(headers.origin) && !localPage(headers.referer)) return website;
  return null;
}

/** One Host and a plain path: a whole address in the request line would have a proxy on this computer go elsewhere with it. */
function refusedForm(req: IncomingMessage): string | null {
  const hosts = req.rawHeaders.filter((h, i) => i % 2 === 0 && h.toLowerCase() === 'host').length;
  return hosts === 1 && req.url?.startsWith('/') ? null : 'Not a request a browser makes.';
}

/** The loopback addresses a host means, in the order to try them. */
function addresses(host: string): string[] {
  return net.isIP(host) ? [host] : ['127.0.0.1', '::1'];
}

/** A connection to the first loopback address that takes one. */
function dial(target: StreamTarget): Promise<net.Socket> {
  const tryNext = ([address, ...rest]: string[]): Promise<net.Socket> => new Promise((resolve, reject) => {
    const socket = net.connect({ host: address!, port: target.port });
    const late = setTimeout(() => socket.destroy(new Error('no answer')), CONNECT_MS);
    const failed = (e: Error) => {
      clearTimeout(late);
      if (rest.length) tryNext(rest).then(resolve, reject);
      else reject(e);
    };
    socket.once('error', failed);
    socket.once('connect', () => {
      clearTimeout(late);
      socket.off('error', failed);
      resolve(socket);
    });
  });
  return tryNext(addresses(target.host));
}

function answer(res: ServerResponse, status: number, why: string): void {
  if (res.headersSent) return void res.destroy();
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close', [WHY_HEADER]: encodeURIComponent(why) });
  res.end(refusalPage(why));
}

const notAnswering = (t: StreamTarget) => `Nothing answers on ${t.host}:${t.port} on that computer.`;

/**
 * Serves one stream: `target` was checked by readTarget. `live` is asked at every request, so a stream kept open
 * carries nothing more once the tab may no longer use it.
 */
export function serveLocalhost(stream: Duplex, target: StreamTarget, live: () => string | null): void {
  const refused = (req: IncomingMessage) => live() ?? refusedForm(req) ?? refusedRequest(req.headers, target);
  const server = http.createServer((req, res) => {
    const why = refused(req);
    if (why) return answer(res, 403, why);
    dial(target).then((socket) => {
      const up = http.request({
        method: req.method, path: req.url, createConnection: () => socket, setDefaultHeaders: false,
        headers: [...rawHeaders(req), ...(chunked(req) ? ['Transfer-Encoding', 'chunked'] : []), 'Connection', 'close'],
      });
      up.on('response', (from) => {
        res.writeHead(from.statusCode ?? 502, from.statusMessage, rawHeaders(from).filter((_h, i, all) => all[i - (i % 2)]!.toLowerCase() !== WHY_HEADER));
        // At once: an event stream's first event may be long in coming.
        res.flushHeaders();
        from.pipe(res);
        from.on('error', () => res.destroy());
      });
      up.on('error', () => answer(res, 502, notAnswering(target)));
      res.on('close', () => up.destroy());
      req.pipe(up);
    }, () => answer(res, 502, notAnswering(target)));
  });
  server.on('upgrade', (req: IncomingMessage, client: Duplex, head: Buffer) => {
    const end = (status: string, why: string) => client.end(`HTTP/1.1 ${status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(why)}\r\nConnection: close\r\n\r\n${why}`);
    client.on('error', () => client.destroy());
    const why = refused(req);
    if (why) return void end('403 Forbidden', why);
    if ((req.headers.upgrade ?? '').toLowerCase() !== 'websocket') return void end('400 Bad Request', 'Only WebSockets are carried.');
    dial(target).then((socket) => {
      socket.on('error', () => client.destroy());
      socket.once('close', () => client.destroy());
      client.once('close', () => socket.destroy());
      const lines = rawHeaders(req);
      let text = `${req.method} ${req.url} HTTP/1.1\r\n`;
      for (let i = 0; i < lines.length; i += 2) text += `${lines[i]}: ${lines[i + 1]}\r\n`;
      socket.write(`${text}Connection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
      if (head.length) socket.write(head);
      socket.pipe(client).pipe(socket);
    }, () => end('502 Bad Gateway', notAnswering(target)));
  });
  server.on('clientError', (_e, socket) => socket.destroy());
  // What http asks of a socket that a stream in memory doesn't have.
  Object.assign(stream, { setTimeout: () => stream, setNoDelay: () => stream, setKeepAlive: () => stream });
  server.emit('connection', stream);
}
