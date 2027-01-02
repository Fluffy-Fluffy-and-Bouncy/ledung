// The browser that lives in Ledung's desktop app (issue #749, docs/steps/browser-panel.md, "How it works"). The session
// tools talk to a BrowserBackend only; DesktopBrowser is the one there is, forwarding each call to the app's main process
// over its own connection (DESKTOP_PATH). A streamed backend could later sit behind the same interface.
import crypto from 'node:crypto';
import { BROWSER_ID_PATTERN, type BrowserPage, type DesktopAnswer, type DesktopCommand, type OwnAddresses } from '../shared/browser.ts';

/** Which session asks, and its project, whose partition keeps the sign-ins. */
export interface BrowserCaller {
  session: string;
  project: string;
}

export interface BrowserBackend {
  /** Whether a browser is there to drive now (the desktop app is connected). */
  available(): boolean;
  /** What a session is told when none is; left out: APP_NOT_RUNNING. */
  missing?(): string;
  /** Opens an address in the session's tab, made at the first call, once it has loaded. */
  open(caller: BrowserCaller, url: string): Promise<BrowserPage>;
  /** The visible page as text, with numbered references; not yet wrapped as untrusted. */
  read(caller: BrowserCaller): Promise<BrowserPage & { text: string }>;
  /** The visible part of the page as a PNG, in base64. */
  screenshot(caller: BrowserCaller): Promise<BrowserPage & { png: string }>;
}

/** What a session is told when the app isn't there (design, "When the desktop app isn't there", choice 5). */
export const APP_NOT_RUNNING =
  "The browser lives in Ledung's desktop app, which isn't open on this computer. Ask the person to open it (ask_user), or carry on without it.";

/** The same where a linked computer's app could have this one's tab open too (issue #937). */
export const NO_BROWSER_ANYWHERE =
  "The browser lives in Ledung's desktop app. It isn't open on this computer, and no linked computer's app has this computer's tab open and logged on. "
  + "Ask the person (ask_user) to open the app here, or this computer's tab in the app on another computer, or carry on without it.";

/** What a call waiting on a replaced app connection is told: its answer can't come any more. */
export const REPLACED = 'The desktop app reconnected before it answered; try again.';

const BROWSER_ID = 'browser-id';

/**
 * This Ledung's browser id: random, made once and kept in its database, so each data folder (the real one, each test's)
 * has its own, and the app keeps each one's sign-ins apart even for projects of the same name (#749 fix F1).
 */
export function browserId(meta: { get(key: string): string | null | undefined; set(key: string, value: string): void }): string {
  let id = meta.get(BROWSER_ID);
  if (!id || !BROWSER_ID_PATTERN.test(id)) {
    id = crypto.randomBytes(16).toString('hex');
    meta.set(BROWSER_ID, id);
  }
  return id;
}

/** How long a command may take: an open waits for the page to load. */
const TIMEOUTS: Record<DesktopCommand['op'], number> = { open: 45_000, read: 20_000, screenshot: 20_000 };

/** The part of the app's connection this needs: a WebSocket, or a linked computer's text messages (linked.ts). */
export interface AppSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: 'message', listener: (data: unknown) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
}

type Pending = { resolve: (a: DesktopAnswer) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

type Distribute<T> = T extends unknown ? Omit<T, 'id'> : never;

export class DesktopBrowser implements BrowserBackend {
  private socket: AppSocket | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private own: OwnAddresses;
  /** The linked computers' pages, https origins (#872). */
  private linked: string[] = [];
  private readonly timeouts: Partial<typeof TIMEOUTS>;
  /** This Ledung's browser id (BROWSER_ID_PATTERN): the app names each project's partition with it. */
  private readonly ledung: string;
  /** The networks this computer is on, told to a linked computer's app only (issue #937). */
  private readonly networks: string[] | undefined;
  /** What a call is told when the app is gone. */
  private readonly gone: string;

  constructor(own: OwnAddresses, opts: { ledung: string; timeouts?: Partial<typeof TIMEOUTS>; networks?: string[]; gone?: string }) {
    if (!BROWSER_ID_PATTERN.test(opts.ledung)) throw new Error('Not a browser id.');
    this.own = own;
    this.ledung = opts.ledung;
    this.timeouts = opts.timeouts ?? {};
    this.networks = opts.networks;
    this.gone = opts.gone ?? APP_NOT_RUNNING;
  }

  available(): boolean {
    return this.socket !== null;
  }

  /** Ledung's own addresses changed (a relay joined or left): the app refuses the new ones too. */
  setOwn(own: OwnAddresses): void {
    this.own = own;
    this.sendOwn();
  }

  /** Computers were linked or unlinked (#872): the app lets exactly these pages write to the clipboard in their tabs. */
  setLinked(origins: string[]): void {
    if (origins.join() === this.linked.join()) return;
    this.linked = origins;
    this.sendOwn();
  }

  private sendOwn(): void {
    this.sendRaw({ type: 'own', own: this.own, ledung: this.ledung, ...(this.linked.length ? { linked: this.linked } : {}), ...(this.networks ? { networks: this.networks } : {}) });
  }

  ownAddresses(): OwnAddresses {
    return this.own;
  }

  /**
   * The app connected and proved it holds the token. One app per Ledung: a second connection replaces the first, as the
   * app is single-instance anyway (design, "The app's connection to Ledung").
   */
  attach(socket: AppSocket): void {
    const old = this.socket;
    // Calls sent on the old connection can't be answered any more: fail them now, not at their timeout (#749 review, 4).
    if (old) this.failAll(REPLACED);
    this.socket = socket;
    if (old) old.close(4000, 'Replaced by a newer connection.');
    socket.on('message', (data) => this.answer(String(data)));
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.failAll(this.gone);
    });
    this.sendOwn();
  }

  open(caller: BrowserCaller, url: string): Promise<BrowserPage> {
    return this.call({ op: 'open', session: caller.session, project: caller.project, url }).then((a) => a.page);
  }

  async read(caller: BrowserCaller): Promise<BrowserPage & { text: string }> {
    const a = await this.call({ op: 'read', session: caller.session });
    return { ...a.page, text: a.text ?? '' };
  }

  async screenshot(caller: BrowserCaller): Promise<BrowserPage & { png: string }> {
    const a = await this.call({ op: 'screenshot', session: caller.session });
    if (!a.png) throw new Error('The desktop app sent no picture.');
    return { ...a.page, png: a.png };
  }

  private sendRaw(message: unknown): boolean {
    if (!this.socket) return false;
    try {
      this.socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  private call(command: Distribute<DesktopCommand>): Promise<Extract<DesktopAnswer, { ok: true }>> {
    if (!this.socket) return Promise.reject(new Error(this.gone));
    const id = this.nextId++;
    const ms = this.timeouts[command.op] ?? TIMEOUTS[command.op];
    return new Promise<DesktopAnswer>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The desktop app did not answer within ${ms / 1000} s.`));
      }, ms);
      this.pending.set(id, { resolve, reject, timer });
      if (!this.sendRaw({ ...command, id })) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(this.gone));
      }
    }).then((a) => {
      if (!a.ok) throw new Error(a.error);
      return a;
    });
  }

  private answer(raw: string): void {
    let a: DesktopAnswer;
    try {
      a = JSON.parse(raw) as DesktopAnswer;
    } catch {
      return;
    }
    const p = typeof a?.id === 'number' ? this.pending.get(a.id) : undefined;
    if (!p) return;
    this.pending.delete(a.id);
    clearTimeout(p.timer);
    p.resolve(a);
  }

  private failAll(why: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(new Error(why));
    }
  }
}
