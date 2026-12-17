// Who may use Ledung's page and API (issue #4).
//
// Ledung listens on 127.0.0.1 only, unless the config opens it to the local network ("lan"); then it
// also listens on, and answers to, this computer's network address(es). With "lanSignIn": false,
// requests through those addresses need no sign-in: the network itself is trusted. Every request must:
// - name Ledung itself in its Host header, which stops DNS rebinding;
// - carry the sign-in cookie, set by opening the one-time /login link Ledung prints and opens. The cookie is a
//   paired browser's (Project-Ledung#482, step 1 of #477): a row of kind 'browser' in the devices table, random,
//   kept only as a hash, renewed daily and removable in Settings, never the install token (Project-Ledung#476).
//   A browser still holding the older cookie that was the token is let in, and its next page load swaps that
//   cookie for a browser of its own (oldTokenCookie), so nobody is signed out by the change;
// - for anything that changes something, for the live connection, and for API reads that do work, come from
//   Ledung's own page (Origin header, and Sec-Fetch-Site where the browser sends it), which stops other pages
//   from sending requests in the background.
//
// The public name (issue #160, docs/steps/relay.md step 3): nothing here trusts the address a request came
// from. A request is the public name's when its Host is that name, or when it came through the relay tunnel
// whatever Host it claims: the tunnel hands its connections to the server in this process, marked
// (markTunnel, read by isPublic; Martin, 2026-10-17, question #219). Through the public name:
// the Host is exactly that name, the Origin exactly https://<name>, and only a live paired device's cookie
// signs in. The install token and "lanSignIn": false never do there.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import { userDataDir } from '../platform/paths.ts';
import { runningProof } from '../platform/running.ts';
import { DEVICE_COOKIE } from './devices.ts';

export const COOKIE_NAME = 'ledung_auth';

/** The per-install secret, created on first run and kept in the user data folder. */
export function loadOrCreateToken(file = path.join(userDataDir(), 'auth-token')): string {
  if (fs.existsSync(file)) {
    const token = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(token)) return token;
  }
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, token, { mode: 0o600 });
  return token;
}

/** Through the public name: the name, and the live device a cookie belongs to (src/server/devices.ts). */
export interface PublicAccess<D> {
  publicName: string;
  device(cookie: string | null): D | null;
}

/** On this computer and the local network: the live browser a sign-in cookie belongs to (Project-Ledung#482). */
export interface LocalAccess<D> {
  browser(cookie: string): D | null;
}

export class Guard<D = unknown> {
  private readonly token: Buffer;
  private readonly port: number;
  private readonly lanNames: string[];
  private hosts = new Set<string>();
  private origins = new Set<string>();
  private lanHosts = new Set<string>();
  private readonly lanOpen: boolean;
  private remote: PublicAccess<D> | null = null;
  /** Sockets that came through the relay tunnel; see isPublic. */
  private readonly tunnel = new WeakSet<object>();
  private browsers: LocalAccess<D> | null = null;

  /**
   * `lanNames`: extra names Ledung answers to on the local network (empty when it isn't opened to it).
   * `lanOpen`: requests through those names need no sign-in.
   * `remote`: the public name and how a device cookie is checked; null: no public name.
   */
  constructor(token: string, port: number, lanNames: string[] = [], lanOpen = false, remote: PublicAccess<D> | null = null) {
    this.token = Buffer.from(token);
    this.port = port;
    this.lanNames = lanNames.map((n) => n.toLowerCase());
    this.lanOpen = lanOpen;
    this.setRemote(remote);
  }

  /** The public name changed: joining or leaving a relay from Settings (issue #237), with no restart. */
  setRemote(remote: PublicAccess<D> | null): void {
    this.remote = remote;
    // The public name is never a local-network name, whatever the network reports, so lanOpen can't open it.
    const lan = this.lanNames.filter((n) => n !== remote?.publicName);
    const names = ['127.0.0.1', 'localhost', ...lan];
    this.hosts = new Set(names.map((n) => `${n}:${this.port}`));
    this.origins = new Set(names.map((n) => `http://${n}:${this.port}`));
    this.lanHosts = new Set(lan.map((n) => `${n}:${this.port}`));
  }

  /**
   * The request came in through the public name: exactly the name, as browsers send it for HTTPS on 443.
   * No port and no other spelling, so a lookalike or "<name>:4317" is an unknown host.
   */
  isPublic(req: IncomingMessage): boolean {
    // Anything that came through the relay is a phone, whatever Host it claims (Martin, #160, 13:31, question
    // #219: "a — Mark tunnel traffic as public in Ledung"; review 165 finding 2).
    if (this.tunnelled(req)) return true;
    return !!this.remote && (req.headers.host ?? '').toLowerCase() === this.remote.publicName;
  }

  /** A connection the relay tunnel handed to the server (LedungServer.tunnelConnection), never a local one. */
  markTunnel(socket: object): void {
    this.tunnel.add(socket);
  }

  private tunnelled(req: IncomingMessage): boolean {
    return this.tunnel.has(req.socket);
  }

  /** The live device signed in through the public name, or null (always null for local requests). */
  deviceOf(req: IncomingMessage): D | null {
    if (!this.remote || !this.isPublic(req)) return null;
    for (const cookie of readCookies(req, DEVICE_COOKIE)) {
      const device = this.remote.device(cookie);
      if (device) return device;
    }
    return null;
  }

  /** Signed in, or come in through a trusted network address; through the public name, a live paired device only. */
  mayUse(req: IncomingMessage): boolean {
    if (this.isPublic(req)) return this.deviceOf(req) !== null;
    return this.signedIn(req) || (this.lanOpen && this.lanHosts.has((req.headers.host ?? '').toLowerCase()));
  }

  hostAllowed(req: IncomingMessage): boolean {
    // Through the tunnel with no public name configured: nothing it could be allowed as.
    if (this.isPublic(req)) return !!this.remote;
    return this.hosts.has((req.headers.host ?? '').toLowerCase());
  }

  /**
   * True only when the request says it comes from Ledung's own page, on the kind of name it was sent to:
   * through the public name only https://<name>; locally never that one.
   */
  originAllowed(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (typeof origin !== 'string') return false;
    if (this.isPublic(req)) return !!this.remote && origin.toLowerCase() === `https://${this.remote.publicName}`;
    return this.origins.has(origin.toLowerCase());
  }

  tokenMatches(candidate: string | undefined | null): boolean {
    if (!candidate) return false;
    const given = Buffer.from(candidate);
    return given.length === this.token.length && crypto.timingSafeEqual(given, this.token);
  }

  /** The launchers' proof that this Ledung holds the token, for their nonce (src/platform/running.ts). */
  runningProof(nonce: string): string {
    return runningProof(this.token.toString(), nonce);
  }

  /**
   * A live browser's cookie, or the older cookie that was the install token (oldTokenCookie); never through the
   * public name. A browser can send two values under the name (two paths or spellings), so each is tried.
   */
  signedIn(req: IncomingMessage): boolean {
    if (this.isPublic(req)) return false;
    return readCookies(req, COOKIE_NAME).some((value) => this.tokenMatches(value)) || this.browserOf(req) !== null;
  }

  /** The live browser a local request's sign-in cookie belongs to, or null (always null through the public name). */
  browserOf(req: IncomingMessage): D | null {
    if (!this.browsers || this.isPublic(req)) return null;
    for (const cookie of readCookies(req, COOKIE_NAME)) {
      const browser = this.browsers.browser(cookie);
      if (browser) return browser;
    }
    return null;
  }

  /**
   * The request carries the cookie set before Project-Ledung#476, whose value was the install token. It still signs
   * in, so the change signs nobody out; the server answers a page load that carries it with a browser's cookie, which
   * replaces it in that browser (same name, host and path).
   */
  oldTokenCookie(req: IncomingMessage): boolean {
    return !this.isPublic(req) && readCookies(req, COOKIE_NAME).some((value) => this.tokenMatches(value));
  }

  /** Where browsers are looked up (src/server/devices.ts); without it only the old token cookie signs in. */
  useBrowsers(browsers: LocalAccess<D>): void {
    this.browsers = browsers;
  }

  /**
   * As far as the browser tells, the request comes from Ledung's own page or the person's own address bar: an Origin,
   * when sent, is Ledung's (originAllowed), and Sec-Fetch-Site, when sent, is "same-origin" or "none" (a typed address
   * or a bookmark). Asked of API reads that do work (Project-Ledung#476). A client that sends neither header is taken
   * as no browser page; it still needs the cookie. `siteOnly`: ask only Sec-Fetch-Site (server.ts SITE_ONLY_READS).
   */
  fromOwnPage(req: IncomingMessage, siteOnly = false): boolean {
    if (!siteOnly && req.headers.origin !== undefined && !this.originAllowed(req)) return false;
    const site = req.headers['sec-fetch-site'];
    return site === undefined || site === 'same-origin' || site === 'none';
  }
}

/** A browser's sign-in cookie (Project-Ledung#482), as #476 set it: never sent to scripts or other sites. */
export function browserCookieHeader(value: string): string {
  return `${COOKIE_NAME}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`;
}

/**
 * The device cookie, set only through the public name, so always Secure (HTTPS at the relay). `framed`: paired inside
 * a frame on another computer's page (issue #241). A Strict cookie is never sent into a frame on another site (that
 * computer's local page, http://127.0.0.1), and a plain third-party one is blocked, so that device's cookie is
 * Partitioned: the browser keeps it only for this name as framed by pages of that one site, and sends it nowhere
 * else (spike, docs/steps/computer-tabs-in-page-spike).
 */
export function deviceCookieHeader(value: string, framed = false): string {
  return `${DEVICE_COOKIE}=${value}; Secure; HttpOnly; ${framed ? 'SameSite=None; Partitioned' : 'SameSite=Strict'}; Path=/; Max-Age=31536000`;
}

export function readCookie(req: IncomingMessage, name: string): string | null {
  return readCookies(req, name)[0] ?? null;
}

/** Every value a cookie name has: a browser can hold a device's Strict cookie and a framed one's Partitioned one (#241). */
export function readCookies(req: IncomingMessage, name: string): string[] {
  const found: string[] = [];
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) found.push(v.join('='));
  }
  return found;
}

/**
 * Headers for an HTML page a session wrote (issue #683), shown live in the file viewer and on a question's page. The
 * page runs code nobody here checked, so the browser keeps it apart from Ledung on every side:
 * - `sandbox allow-scripts`, with no allow-same-origin: the page gets an opaque origin of its own, whether framed or
 *   opened alone, so it can't read Ledung's cookies or storage, touch the page around it, or send a request Ledung's
 *   checks take as its own page's (a request from it carries "Origin: null" and is cross-site, so no sign-in cookie
 *   goes with it). No forms, pop-ups or navigating the page around it either: those need flags it is not given;
 * - only what the file has inline: scripts, styles, and pictures, fonts and media as data: or blob: URLs. Nothing is
 *   fetched from Ledung or outside it (`default-src 'none'`, `connect-src 'none'`), so it can't send anything out
 *   that way. A page can still move its own frame to an outside address; what it could carry is only what the
 *   session put in the file, never Ledung's (the Calls in PR #683's brief);
 * - framed only by Ledung's own page (`frame-ancestors 'self'`, and the computers that may frame Ledung, #241).
 */
export function pageHeaders(ancestors: string[] = []): Record<string, string> {
  return {
    'Content-Security-Policy': [
      'sandbox allow-scripts',
      "default-src 'none'",
      "script-src 'unsafe-inline'",
      "style-src 'unsafe-inline'",
      'img-src data: blob:',
      'font-src data:',
      'media-src data: blob:',
      "connect-src 'none'",
      "form-action 'none'",
      "base-uri 'none'",
      `frame-ancestors 'self'${ancestors.length ? ` ${ancestors.join(' ')}` : ''}`,
    ].join('; '),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    // Nothing the page could ask the browser for: no camera, microphone, place or payment.
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=()',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
}

/**
 * Headers for every response: no embedding in other pages (no clickjacking of Allow), strict sources.
 * imageHosts: hosts pictures may load from. publicName: its page's live connection is wss on that name.
 * frames (issue #241): `sources`, the other computers' pages this page may show in a frame (https://<their name>);
 * `ancestors`, the pages that may show this one in a frame, given only for responses through the public name.
 * Exact origins from the config's computers; with none, nobody may frame it, as before.
 */
export function securityHeaders(port: number, lanNames: string[] = [], imageHosts: string[] = [], publicName?: string, frames: { sources?: string[]; ancestors?: string[] } = {}): Record<string, string> {
  const ancestors = frames.ancestors ?? [];
  const sources = frames.sources ?? [];
  const live = [...['127.0.0.1', 'localhost', ...lanNames].map((n) => `ws://${n}:${port}`), ...(publicName ? [`wss://${publicName}`] : [])];
  return {
    'Content-Security-Policy': [
      "default-src 'self'",
      `connect-src 'self' ${live.join(' ')}`,
      // Extra hosts only for the board's people list (their pictures, decision 5 of the message board).
      `img-src ${["'self'", 'data:', ...imageHosts].join(' ')}`,
      "style-src 'self' 'unsafe-inline'",
      `frame-ancestors ${ancestors.length ? ancestors.join(' ') : "'none'"}`,
      ...(sources.length ? [`frame-src 'self' ${sources.join(' ')}`] : []),
      "base-uri 'none'",
      "form-action 'self'",
    ].join('; '),
    // Older browsers know only this header; it can't list pages, so it goes only when some may frame this one.
    ...(ancestors.length ? {} : { 'X-Frame-Options': 'DENY' }),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  };
}
