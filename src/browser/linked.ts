// This computer's side of the browser in its tab on another computer (issue #937, docs/steps/browser-panel.md, "In a
// linked computer's tab"). The other computer's app connects through that computer's Ledung, over the link, with a
// one-time ticket this Ledung gave its own page in that app. Commands go out and answers come back as with the app on
// this computer (DesktopBrowser); this computer's localhost goes over the same connection in streams (localhost.ts).
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { duplexPair } from 'node:stream';
import type { WebSocket } from 'ws';
import { decodeFrame, encodeFrame, FRAME, Streams } from '../remote/mux.ts';
import { exercisedLine } from '../platform/exercised.ts';
import type { OwnAddresses, BrowserPage } from '../shared/browser.ts';
import { CLOSE_REFUSED, CLOSE_REPLACED, TICKET_MS, TICKET_PATTERN, type MayAnswer } from '../shared/linked-browser.ts';
import { ownNetworks } from './net-addresses.ts';
import { DesktopBrowser, NO_BROWSER_ANYWHERE, type AppSocket, type BrowserBackend, type BrowserCaller } from './desktop.ts';
import { readTarget, serveLocalhost } from './localhost.ts';

/** How long the other Ledung may take to send its ticket. */
const TICKET_WAIT_MS = 5000;
/** How often an open connection's right to be there is looked at again, and the far end asked whether it still lives. */
const CHECK_MS = 15_000;
/** At most this many streams at once per connection: a browser opens about six per address. */
const MAX_STREAMS = 256;

/** A computer's page in a frame of the app, as the server knows it. */
export interface FramedPage {
  /** The device the frame is paired as. */
  device: string;
  /** The link it was paired through, or null: paired by a code made by hand, good with any link. */
  link: string | null;
  /** That page's live connection. */
  page: object;
}

export interface LinkedBrowserOptions {
  own(): OwnAddresses;
  /** This Ledung's browser id. */
  ledung: string;
  /** Why this page may not have the browser now (its device removed or logged off, its page or link gone), or null. */
  problem(page: FramedPage, link: string): string | null;
  /** Whether a session may browse: its project, or why not (lockdown, the Helper, no such session). */
  mayBrowse(session: string): { project: string } | { refused: string };
  /** Why a project's browser may not reach localhost now (locked, gone), or null. */
  projectProblem(project: string): string | null;
  now?: () => number;
}

interface Attached {
  page: FramedPage;
  link: string;
  ws: WebSocket;
  browser: DesktopBrowser;
  streams: Streams;
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
/** A close reason fits in 123 bytes. */
const reason = (why: string) => Buffer.from(why).subarray(0, 120).toString('utf8').replace(/\uFFFD+$/, '');

export class LinkedBrowser {
  private readonly opts: LinkedBrowserOptions;
  private readonly now: () => number;
  /** Open tickets by their hash; one per device. */
  private readonly tickets = new Map<string, { page: FramedPage; until: number }>();
  /** The apps connected now, the latest last. */
  private attached: Attached[] = [];
  private timer: NodeJS.Timeout | null = null;
  private readonly unanswered = new WeakSet<WebSocket>();
  private exercised = false;

  constructor(opts: LinkedBrowserOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
  }

  /** A ticket for this page's app; the server has checked that the page is open and its device logged on. */
  ticket(page: FramedPage): string {
    for (const [hash, t] of this.tickets) if (t.page.device === page.device || this.now() >= t.until) this.tickets.delete(hash);
    const ticket = crypto.randomBytes(32).toString('base64url');
    this.tickets.set(sha256(ticket), { page, until: this.now() + TICKET_MS });
    return ticket;
  }

  /** A linked computer's Ledung connected, its key checked: its first message is the ticket. */
  accept(ws: WebSocket, link: { id: string; name: string }): void {
    const late = setTimeout(() => ws.close(CLOSE_REFUSED, 'No ticket.'), TICKET_WAIT_MS);
    ws.on('error', () => {});
    ws.once('close', () => clearTimeout(late));
    ws.once('message', (data, binary) => {
      clearTimeout(late);
      const page = binary ? null : this.redeem(String(data), link.id);
      const why = page ? this.opts.problem(page, link.id) : 'That ticket is not valid any more; open the tab again.';
      if (!page || why) return ws.close(CLOSE_REFUSED, reason(why ?? ''));
      this.attach(ws, page, link);
    });
  }

  /** The page a ticket was given to, once, and only with the key of the link its device was paired through. */
  private redeem(text: string, link: string): FramedPage | null {
    let ticket: unknown;
    try {
      const m = JSON.parse(text) as { type?: unknown; ticket?: unknown } | null;
      ticket = m?.type === 'ticket' ? m.ticket : null;
    } catch {
      return null;
    }
    if (typeof ticket !== 'string' || !TICKET_PATTERN.test(ticket)) return null;
    const hash = sha256(ticket);
    const found = this.tickets.get(hash);
    if (!found) return null;
    this.tickets.delete(hash);
    if (this.now() >= found.until || (found.page.link !== null && found.page.link !== link)) return null;
    return found.page;
  }

  private attach(ws: WebSocket, page: FramedPage, link: { id: string; name: string }): void {
    // One connection per paired tab: a new one replaces it.
    for (const old of this.attached.filter((a) => a.page.device === page.device)) this.drop(old, CLOSE_REPLACED, 'Replaced by a newer connection.');
    const browser = new DesktopBrowser(this.opts.own(), {
      ledung: this.opts.ledung, networks: ownNetworks(),
      gone: 'The desktop app on the other computer closed this computer\'s tab, or lost its connection. Try again once the person has it open.',
    });
    const streams = new Streams({ send: (data) => ws.readyState === ws.OPEN && ws.send(data), get bufferedAmount() { return ws.bufferedAmount; } });
    const entry: Attached = { page, link: link.id, ws, browser, streams };
    this.attached.push(entry);
    const text = new EventEmitter();
    const app: AppSocket = {
      send: (data) => ws.send(data),
      close: (code, why) => ws.close(code, why),
      on: (event: string, listener: (...args: never[]) => void) => text.on(event, listener as never),
    };
    ws.on('message', (data: Buffer, binary: boolean) => {
      if (binary) this.frame(entry, data);
      else if (!this.may(entry, String(data))) text.emit('message', data);
    });
    ws.on('pong', () => this.unanswered.delete(ws));
    ws.once('close', () => {
      this.attached = this.attached.filter((a) => a !== entry);
      streams.closeAll();
      text.emit('close');
      if (!this.attached.length && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
    });
    browser.attach(app);
    console.log(`Browser: the app on ${link.name} has this computer's tab open.`);
    this.timer ??= setInterval(() => this.check(true), CHECK_MS);
    this.timer.unref();
  }

  /** The app's question whether a session may browse. False: not that question. */
  private may(entry: Attached, text: string): boolean {
    let m: { type?: unknown; ask?: unknown; session?: unknown } | null;
    try {
      m = JSON.parse(text) as typeof m;
    } catch {
      return false;
    }
    if (m?.type !== 'may') return false;
    if (typeof m.ask !== 'number' || typeof m.session !== 'string') return true;
    const answer: MayAnswer = { type: 'may', ask: m.ask, ...this.opts.mayBrowse(m.session) };
    entry.ws.send(JSON.stringify(answer));
    return true;
  }

  private frame(entry: Attached, data: Buffer): void {
    const f = decodeFrame(data);
    if (!f) return;
    if (f.kind !== FRAME.open) return void entry.streams.receive(f.kind, f.id, f.payload);
    const refuse = () => entry.ws.send(encodeFrame(FRAME.reset, f.id));
    if (entry.streams.has(f.id) || entry.streams.size >= MAX_STREAMS) return refuse();
    let raw: unknown;
    try {
      raw = JSON.parse(f.payload.toString('utf8'));
    } catch {
      return refuse();
    }
    const target = readTarget(raw, this.opts.own().port);
    if (typeof target === 'string' || this.opts.projectProblem(target.project)) return refuse();
    const [ours, theirs] = duplexPair();
    ours.on('error', () => {});
    ours.once('close', () => theirs.destroy());
    theirs.once('close', () => ours.destroy());
    entry.streams.attach(f.id, theirs);
    serveLocalhost(ours, target, () => this.opts.problem(entry.page, entry.link) ?? this.opts.projectProblem(target.project));
    if (!this.exercised) {
      this.exercised = true;
      exercisedLine("EXERCISED #937 a linked computer's browser tab reached this computer's localhost");
    }
  }

  /**
   * Ends every connection whose page may not have it any more: called when a link, a device, its log-on or a page
   * changes, and every CHECK_MS. `ping`: also ends one whose far end said nothing since the last time.
   */
  check(ping = false): void {
    for (const a of [...this.attached]) {
      const why = this.opts.problem(a.page, a.link);
      if (why) this.drop(a, CLOSE_REFUSED, why);
      else if (ping) {
        if (this.unanswered.has(a.ws)) a.ws.terminate();
        else {
          this.unanswered.add(a.ws);
          a.ws.ping();
        }
      }
    }
  }

  /** Ledung's own addresses changed: the apps refuse the new ones too. */
  ownChanged(): void {
    for (const a of this.attached) a.browser.setOwn(this.opts.own());
  }

  /** Nothing more goes over it from now on, whatever the far end does with the close. */
  private drop(a: Attached, code: number, why: string): void {
    this.attached = this.attached.filter((x) => x !== a);
    a.streams.closeAll();
    a.ws.removeAllListeners('message');
    a.ws.close(code, reason(why));
    setTimeout(() => a.ws.terminate(), 2000).unref();
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const a of this.attached) a.ws.terminate();
  }

  /** The app that connected, or whose page opened a session, last; null: none. */
  latest(): DesktopBrowser | null {
    return this.attached.at(-1)?.browser ?? null;
  }

  has(browser: DesktopBrowser): boolean {
    return this.attached.some((a) => a.browser === browser);
  }

  /** This page opened a session: its app is the latest. False: no app of ours shows that page. */
  used(page: object): boolean {
    const a = this.attached.find((x) => x.page.page === page);
    if (!a) return false;
    this.attached = [...this.attached.filter((x) => x !== a), a];
    return true;
  }
}

/**
 * The browser a session gets ("Which browser a session gets" in the design): the app on this computer, or a linked
 * computer's with this one's tab open. With both, the one where the person last opened a session; reading and
 * screenshots go where the session last opened a page, while that one is there.
 */
export class ChosenBrowser implements BrowserBackend {
  private readonly here: DesktopBrowser;
  private readonly linked: LinkedBrowser;
  private readonly last = new Map<string, DesktopBrowser>();
  /** The person last opened a session in a page on this computer, not in a linked computer's app. */
  private hereLast = false;

  constructor(here: DesktopBrowser, linked: LinkedBrowser) {
    this.here = here;
    this.linked = linked;
  }

  available(): boolean {
    return this.here.available() || this.linked.latest() !== null;
  }

  missing(): string {
    return NO_BROWSER_ANYWHERE;
  }

  ownAddresses(): OwnAddresses {
    return this.here.ownAddresses();
  }

  /** A page opened a session: `here`, on this computer's own screen. */
  opened(page: object, here: boolean): void {
    if (this.linked.used(page)) this.hereLast = false;
    else if (here) this.hereLast = true;
  }

  private pick(): DesktopBrowser {
    const linked = this.linked.latest();
    return linked && !(this.hereLast && this.here.available()) ? linked : this.here;
  }

  private of(session: string): DesktopBrowser {
    const last = this.last.get(session);
    return last && (last === this.here ? last.available() : this.linked.has(last)) ? last : this.pick();
  }

  open(caller: BrowserCaller, url: string): Promise<BrowserPage> {
    const browser = this.pick();
    this.last.set(caller.session, browser);
    return browser.open(caller, url);
  }

  read(caller: BrowserCaller): Promise<BrowserPage & { text: string }> {
    return this.of(caller.session).read(caller);
  }

  screenshot(caller: BrowserCaller): Promise<BrowserPage & { png: string }> {
    return this.of(caller.session).screenshot(caller);
  }
}
