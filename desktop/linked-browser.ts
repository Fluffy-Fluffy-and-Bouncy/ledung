// The browser in linked computers' tabs (issue #937, docs/steps/browser-panel.md, "In a linked computer's tab"): for
// each linked computer whose page is open in a frame here, its own set of tabs, its connection, and a proxy per project
// that everything those tabs ask for goes through. The frame's page places its views and drives its address bar, as
// Ledung's own page does for this computer's browser, but only inside its own frame.
import type { BrowserWindow, Session, WebFrameMain } from 'electron';
import type { OwnAddresses } from '../src/shared/browser.ts';
import type { LinkedOwn } from '../src/shared/linked-browser.ts';
import { networkList, ownNetworks } from '../src/browser/net-addresses.ts';
import { Browsers, type PlaceRules, type Rect, type TabState } from './browser.ts';
import { runCommand } from './browser-link.ts';
import { LinkedLink } from './linked-link.ts';
import { LinkedProxy, PROXY_USER } from './linked-proxy.ts';
import { insideFrame, linkedRefusal, localRefusal, navigationRefusal, redirectRefusal, type TwoComputers } from './linked-rules.ts';
import { linkedPartition } from './partition.ts';

export const LINKED_MESSAGE = 'ledung-linked-browser';
export const LINKED_LOST_MESSAGE = 'ledung-linked-browser:lost';
export const LINKED_HIDDEN_MESSAGE = 'ledung-linked-browser:hidden';
/** How long the tabs wait for a page whose connection was lost to connect again. */
const LOST_MS = 60_000;
/** How often frames that are gone are looked for. */
const FRAMES_MS = 2000;
/** How long the other Ledung's yes for a session counts before it is asked again. */
const MAY_MS = 10_000;
/** How long this computer's list of networks is used before it is read again. */
const NETWORKS_MS = 5000;
const NOT_CONNECTED = 'This computer\'s browser is not connected to the app yet; try again in a moment.';

/** A linked computer's page in a frame, and where it last wanted each session's view. */
interface Framed {
  window: BrowserWindow;
  frame: WebFrameMain;
  wanted: Map<string, Rect>;
}

/** One linked computer. */
interface Computer {
  origin: string;
  name: string;
  browsers: Browsers;
  proxies: Map<string, LinkedProxy>;
  link: LinkedLink | null;
  own: LinkedOwn | null;
  frames: Framed[];
  may: Map<string, { project: string; until: number }>;
  lost: NodeJS.Timeout | null;
}

export class LinkedBrowsers {
  private target: { port: number; token: string } | null = null;
  private here: OwnAddresses = { port: 0, lanNames: [], publicName: null };
  private linked: readonly string[] = [];
  private readonly computers = new Map<string, Computer>();
  /** Where each window's page has each linked computer's frame; none: not shown. */
  private readonly boxes = new WeakMap<BrowserWindow, Map<string, Rect>>();
  private timer: NodeJS.Timeout | null = null;
  private readonly stateMessage: string;

  constructor(stateMessage: string) {
    this.stateMessage = stateMessage;
  }

  /** The Ledung the app shows; another one's linked computers are not this one's. */
  setTarget(port: number, token: string): void {
    if (this.target?.port === port && this.target.token === token) return;
    this.target = { port, token };
    for (const c of [...this.computers.values()]) this.end(c);
  }

  setHere(own: OwnAddresses): void {
    this.here = own;
  }

  /** The linked computers' pages, as the app's own Ledung says: an unlinked one's tabs close at once. */
  setLinked(origins: readonly string[]): void {
    this.linked = origins;
    for (const c of [...this.computers.values()]) if (!origins.includes(c.origin)) this.end(c);
  }

  /** The linked computer a frame shows, by its origin: a frame directly in Ledung's own page (main.ts checks that). */
  private originOf(frame: WebFrameMain): string | null {
    return this.linked.includes(frame.origin) ? frame.origin : null;
  }

  /** A message from a linked computer's page (preload.cjs). */
  async message(window: BrowserWindow, frame: WebFrameMain, what: unknown, args: unknown[], rect: (raw: unknown) => Rect | null): Promise<unknown> {
    const origin = this.originOf(frame);
    if (!origin) return what === 'attach' || what === 'go' ? 'Not allowed.' : null;
    if (what === 'attach') return typeof args[0] === 'string' ? this.attach(window, frame, origin, args[0]) : 'Not allowed.';
    const computer = this.computers.get(origin);
    if (what === 'fresh') {
      // A reload ends the page with no word from it, and its views would stay over the new one.
      for (const f of computer?.frames.filter((x) => x.window === window) ?? []) {
        for (const session of f.wanted.keys()) computer!.browsers.place(window, session, '', null);
        f.wanted.clear();
      }
      return null;
    }
    const session = args[0];
    if (typeof session !== 'string') return null;
    if (what === 'state') return computer?.browsers.state(session) ?? null;
    if (what === 'still') return computer?.browsers.still(session) ?? null;
    if (what === 'go') {
      if (typeof args[1] !== 'string') return 'Not allowed.';
      if (!computer) return NOT_CONNECTED;
      const may = await this.may(computer, session);
      if ('refused' in may) return may.refused;
      return computer.browsers.go(session, may.project, args[1], typeof args[2] === 'string' ? args[2] : undefined);
    }
    if (what === 'place' && computer) {
      const framed = this.framed(computer, window, frame);
      const box = rect(args[1]);
      if (box) framed.wanted.set(session, box);
      else framed.wanted.delete(session);
      await this.show(computer, framed, session);
    }
    return null;
  }

  private framed(computer: Computer, window: BrowserWindow, frame: WebFrameMain): Framed {
    let framed = computer.frames.find((f) => f.frame === frame);
    if (!framed) computer.frames.push((framed = { window, frame, wanted: new Map() }));
    return framed;
  }

  /** Puts a session's view where its page and the page around it have it now, or away. */
  private async show(computer: Computer, framed: Framed, session: string): Promise<void> {
    const at = () => {
      const frame = this.boxes.get(framed.window)?.get(computer.origin);
      const box = framed.wanted.get(session);
      return frame && box ? insideFrame(frame, box) : null;
    };
    if (!at()) return computer.browsers.place(framed.window, session, '', null);
    const may = await this.may(computer, session);
    // Looked at again: it may have moved or gone while that computer answered.
    const box = at();
    computer.browsers.place(framed.window, session, 'project' in may ? may.project : '', 'project' in may ? box : null);
  }

  /** The page around the frames says where a linked computer's frame is; null: not shown, or covered by its own menus. */
  frameBox(window: BrowserWindow, origin: string, box: Rect | null): void {
    let boxes = this.boxes.get(window);
    if (!boxes) this.boxes.set(window, (boxes = new Map()));
    if (box) boxes.set(origin, box);
    else boxes.delete(origin);
    const computer = this.computers.get(origin);
    for (const framed of computer?.frames.filter((f) => f.window === window) ?? []) {
      this.send(framed, LINKED_HIDDEN_MESSAGE, box === null);
      for (const session of framed.wanted.keys()) void this.show(computer!, framed, session);
    }
  }

  private async may(computer: Computer, session: string): Promise<{ project: string } | { refused: string }> {
    const known = computer.may.get(session);
    if (known && Date.now() < known.until) return known;
    if (!computer.link?.open) return { refused: NOT_CONNECTED };
    const answer = await computer.link.may(session);
    if ('project' in answer) computer.may.set(session, { project: answer.project, until: Date.now() + MAY_MS });
    else computer.may.delete(session);
    return answer;
  }

  /** The frame's page brings a ticket: connect with it. Null: connected; else why not. */
  private async attach(window: BrowserWindow, frame: WebFrameMain, origin: string, ticket: string): Promise<string | null> {
    const target = this.target;
    if (!target) return NOT_CONNECTED;
    const computer = this.computers.get(origin) ?? this.make(origin);
    this.framed(computer, window, frame);
    const old = computer.link;
    const link: LinkedLink = new LinkedLink({
      ...target, to: computer.name, ticket,
      onOwn: (own) => {
        computer.own = own;
        computer.browsers.setLedung(own.ledung);
      },
      // The project is the other Ledung's own word for its session, as on this computer.
      onCommand: (command) => runCommand(computer.browsers, command),
      onClose: (over) => {
        if (computer.link !== link) return;
        computer.link = null;
        if (over) {
          // Said first: its page then shows why (logged off), and connects again once it may.
          for (const f of computer.frames) this.send(f, LINKED_LOST_MESSAGE, null);
          return this.end(computer);
        }
        computer.lost ??= setTimeout(() => this.end(computer), LOST_MS);
        for (const f of computer.frames) this.send(f, LINKED_LOST_MESSAGE, null);
      },
    });
    computer.link = link;
    old?.close();
    const why = await link.ready;
    if (why === null && computer.lost) {
      clearTimeout(computer.lost);
      computer.lost = null;
    }
    // A view its page placed while nothing was connected is shown now.
    if (why === null) for (const f of computer.frames) for (const session of f.wanted.keys()) void this.show(computer, f, session);
    return why;
  }

  private make(origin: string): Computer {
    const computer: Computer = {
      origin, name: new URL(origin).hostname, browsers: null as never, proxies: new Map(), link: null, own: null, frames: [], may: new Map(), lost: null,
    };
    let near: { from: LinkedOwn | null; until: number; list: TwoComputers['near'] } = { from: null, until: 0, list: [] };
    const two = (): TwoComputers => {
      // Its networks once it has said; before that nothing is opened (Browsers makes no tab without its browser id).
      // This computer's own are read again every few seconds: a laptop moves to another network with the tab open.
      if (near.from !== computer.own || Date.now() >= near.until) {
        near = { from: computer.own, until: Date.now() + NETWORKS_MS, list: [networkList(ownNetworks()), networkList(computer.own?.networks)] };
      }
      const there = computer.own?.own;
      return { here: this.here, there: { port: there?.port ?? -1, lanNames: [], publicName: computer.name }, near: near.list };
    };
    const rules: PlaceRules = {
      partition: (ledung, project) => linkedPartition(computer.name, ledung, project),
      prepare: async (ses: Session, project) => {
        const proxy = new LinkedProxy({ two, openLocal: (host, port) => computer.link?.stream({ project, host, port }) ?? null });
        computer.proxies.get(project)?.close();
        computer.proxies.set(project, proxy);
        await proxy.start();
        // One proxy for every scheme, with nothing to fall back to, and localhost through it too.
        await ses.setProxy({ mode: 'fixed_servers', proxyRules: `127.0.0.1:${proxy.port}`, proxyBypassRules: '<-loopback>' });
        await ses.closeAllConnections();
      },
      refused: (url) => linkedRefusal(url, two()),
      request: localRefusal,
      navigation: navigationRefusal,
      redirect: redirectRefusal,
      signIn: (project, port) => {
        const proxy = computer.proxies.get(project);
        return proxy && proxy.port === port ? { user: PROXY_USER, password: proxy.password } : null;
      },
      why: (project, url) => computer.proxies.get(project)?.refusal(url) ?? null,
    };
    computer.browsers = new Browsers(this.here, (state: TabState) => {
      for (const f of computer.frames) this.send(f, this.stateMessage, state);
    }, rules);
    this.computers.set(origin, computer);
    this.timer ??= setInterval(() => this.checkFrames(), FRAMES_MS);
    return computer;
  }

  private send(framed: Framed, channel: string, value: unknown): void {
    try {
      // Only while the frame still shows that computer's page.
      if (gone(framed.frame) || !this.originOf(framed.frame)) return;
      framed.frame.send(channel, value);
    } catch {
      // The frame went just now: checkFrames drops it.
    }
  }

  /** A frame that is gone no longer holds its computer's browser; the last one's end closes it. */
  private checkFrames(): void {
    for (const c of [...this.computers.values()]) {
      for (const f of c.frames.filter((x) => x.window.isDestroyed() || gone(x.frame) || x.frame.origin !== c.origin)) {
        if (!f.window.isDestroyed()) for (const session of f.wanted.keys()) c.browsers.place(f.window, session, '', null);
        c.frames = c.frames.filter((x) => x !== f);
      }
      if (!c.frames.length) this.end(c);
    }
    if (!this.computers.size && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** The tabs first, so nothing of theirs is left to go anywhere once the proxies are gone. */
  private end(c: Computer): void {
    this.computers.delete(c.origin);
    if (c.lost) clearTimeout(c.lost);
    c.browsers.quit();
    for (const p of c.proxies.values()) p.close();
    const link = c.link;
    c.link = null;
    link?.close();
  }

  windowShown(window: BrowserWindow): void {
    for (const c of this.computers.values()) c.browsers.windowShown(window);
  }

  /** The window's page is gone or new: its frames went with it. */
  windowGone(window: BrowserWindow): void {
    this.boxes.delete(window);
    for (const c of [...this.computers.values()]) {
      c.browsers.windowGone(window);
      c.frames = c.frames.filter((f) => f.window !== window);
      if (!c.frames.length) this.end(c);
    }
  }

  quit(): void {
    for (const c of [...this.computers.values()]) this.end(c);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

function gone(frame: WebFrameMain): boolean {
  try {
    return frame.isDestroyed() || frame.detached;
  } catch {
    return true;
  }
}
