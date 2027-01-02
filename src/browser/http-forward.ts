// Passing an HTTP message on, used at both ends of the browser in a linked computer's tab (issue #937): the app's proxy
// (desktop/linked-proxy.ts) and the other computer's localhost (src/browser/localhost.ts).
import type { IncomingMessage } from 'node:http';

/** Headers that are about one connection, not the request. */
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

/**
 * Why the other Ledung refused a request to its localhost, or that nothing answers there, in its own words: the app
 * tells the session. It takes the header off what a local server itself answers, so only it can say this.
 */
export const WHY_HEADER = 'x-ledung-why';

/** The body comes in chunks, with no length said. */
export const chunked = (m: IncomingMessage) => /chunked/i.test(String(m.headers['transfer-encoding'] ?? ''));

/** A message's headers as it sent them, without the connection's own. */
export function rawHeaders(m: IncomingMessage): string[] {
  const named = new Set(String(m.headers.connection ?? '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean));
  const out: string[] = [];
  for (let i = 0; i < m.rawHeaders.length; i += 2) {
    const name = m.rawHeaders[i]!.toLowerCase();
    if (!HOP.has(name) && !named.has(name)) out.push(m.rawHeaders[i]!, m.rawHeaders[i + 1]!);
  }
  return out;
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** A refusal as a small page, so a person who typed the address reads why. */
export function refusalPage(why: string): string {
  return `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>Not opened</title><body style="font:16px system-ui;margin:3rem"><p>${escape(why)}</p>`;
}

