// The browser in the side panel (issue #749, docs/steps/browser-panel.md): one native view per session, drawn over the
// box the page's Browser tab keeps for it, and driven by the session's tools through the core (browser-link.ts).
//
// Where a view lives: in the Ledung window whose page shows that session's Browser tab, while that window is shown, and
// otherwise in a hidden "parking" window of its own. A view needs a window to be drawn at all: one in none, or in a
// hidden Ledung window, gives no screenshot ("UnknownVizError", or capturePage never answering, Windows spike of
// 2026-12-22). In the never-shown parking window it does, once it has loaded a first page (about:blank, so its surface
// exists before the real one). So the tools work with the Browser tab closed and the app's window hidden.
//
// Each view is locked down: sandboxed, no preload, the project's own partition (never the app's), every permission
// refused, no window of its own, and never Ledung's own page.
import { app, BrowserWindow, session as sessions, WebContentsView, type NativeImage, type Session, type WebContents, type WebFrameMain } from 'electron';
import { BROWSER_ID_PATTERN, ledungAddress, MAX_SHOT_WIDTH, normalizeAddress, refusedAddress, type BrowserPage, type OwnAddresses } from '../src/shared/browser.ts';
import { READ_SCRIPT, READ_WORLD } from './browser-read.ts';
import { RequestOrigins, type FrameLike } from './linked-rules.ts';
import { projectPartition } from './partition.ts';

/** What the page's Browser tab shows above the view: the address bar's state. */
export interface TabState {
  session: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Why the last address was not opened (issue #937), for a linked computer's page to show; left out: it was. */
  problem?: string;
}

/**
 * What differs in a linked computer's tab (issue #937, linked-browser.ts): its own sign-ins, where requests go and what
 * is refused. Without it this is the browser of the app's own computer.
 */
export interface PlaceRules {
  partition(ledung: string, project: string): string;
  /** Set up before a view's first request; a view loads nothing if it fails. */
  prepare(ses: Session, project: string): Promise<void>;
  /** Why an address is not opened or requested, or null. */
  refused(url: string): string | null;
  /** The same for one request, by the frame that asks and where a redirect came from. */
  request(details: { url: string; resourceType: string; frame: FrameLike | null; from: string | null }): string | null;
  /** The same for a page's own navigation, by the frame that started it. */
  navigation(url: string, initiator: FrameLike | null, frames: readonly FrameLike[]): string | null;
  /** The same for a redirect of a page being opened. */
  redirect(from: string, url: string): string | null;
  /** The proxy's user and password, when this is the project's proxy. */
  signIn(project: string, port: number): { user: string; password: string } | null;
  /** Why the proxy refused an address, which a failed load doesn't say. */
  why(project: string, url: string): string | null;
}

/** The box the page keeps for the view, in the page's CSS pixels. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Tab {
  session: string;
  project: string;
  view: WebContentsView;
  /** The first about:blank has loaded: only then can the view be captured (see the top). */
  ready: Promise<void>;
  /** The window whose page shows this tab, and where; null: none shows it. */
  shownIn: { window: BrowserWindow; rect: Rect } | null;
  /** A session's open is under way: a download it starts is cancelled (downloads ask in step 2). */
  /** Opens in progress (each counted until 1.5 s after it ends): one open's end must not clear a later one's (#749 review, 5). */
  driving: number;
  /** Why the last driven navigation was stopped, for the open's answer. */
  stopped: string | null;
  /** Why the last address was not opened (issue #937). */
  problem: string | null;
}

/** A view's size before any page placed it: a common laptop browser's. */
const DEFAULT_SIZE = { width: 1280, height: 800 };
/** How long an open waits for the page before answering that it is still loading. */
const OPEN_WAIT_MS = 30_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Electron's user agent without Electron's and the app's own tokens, so sites treat the view as the Chrome it is. */
export function plainUserAgent(agent: string): string {
  return agent.replace(/\s(Electron|ledung-desktop|Ledung)\/\S+/gi, '');
}

/** A frame as the rules see it (linked-rules.ts); null for one that is gone. */
function frameLike(frame: WebFrameMain | null | undefined): FrameLike | null {
  try {
    return frame ? { origin: frame.origin, url: frame.url, parent: frameLike(frame.parent) } : null;
  } catch {
    return null;
  }
}

const frames = (wc: WebContents): FrameLike[] => wc.mainFrame.framesInSubtree.map(frameLike).filter((f) => f !== null);

export class Browsers {
  private readonly tabs = new Map<string, Tab>();
  private readonly configured = new WeakSet<Session>();
  private park: BrowserWindow | null = null;
  private parkReady: Promise<void> | null = null;
  /** The app is quitting: nothing makes a window any more, or the quit would wait on it for good. */
  private quitting = false;
  private own: OwnAddresses;
  /** The attached Ledung's browser id, from its link; null until it has said (no tab is made before). */
  private ledung: string | null = null;
  private readonly onState: (state: TabState) => void;
  private readonly rules: PlaceRules | null;
  /** Each partition's set-up (PlaceRules.prepare), which every load waits for. */
  private readonly prepared = new Map<string, Promise<void>>();

  constructor(own: OwnAddresses, onState: (state: TabState) => void, rules: PlaceRules | null = null) {
    this.own = own;
    this.onState = onState;
    this.rules = rules;
  }

  /** Why this browser doesn't open an address, or null. */
  private refused(url: string): string | null {
    return this.rules ? this.rules.refused(url) : refusedAddress(url, this.own);
  }

  setOwn(own: OwnAddresses): void {
    this.own = own;
  }

  /**
   * The attached Ledung's browser id. Another Ledung's (the app now shows a different one): its tabs close, since they
   * are that Ledung's sessions' and keep its sign-ins.
   */
  setLedung(id: string): void {
    if (!BROWSER_ID_PATTERN.test(id) || id === this.ledung) return;
    if (this.ledung !== null) this.closeAll();
    this.ledung = id;
  }

  private closeAll(): void {
    for (const tab of this.tabs.values()) {
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
      this.onState({ session: tab.session, url: '', title: '', loading: false, canGoBack: false, canGoForward: false });
    }
    this.tabs.clear();
  }

  /** The parking window: never shown, never in the app's list of windows. */
  private parking(): { window: BrowserWindow; ready: Promise<void> } {
    if (!this.park || this.park.isDestroyed()) {
      this.park = new BrowserWindow({ ...DEFAULT_SIZE, show: false, skipTaskbar: true, title: 'Ledung browser', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
      this.parkReady = this.park.loadURL('about:blank').catch(() => {});
    }
    return { window: this.park, ready: this.parkReady! };
  }

  /** A project's partition, locked down the first time it is used. */
  private partition(name: string, project: string): Session {
    const ses = sessions.fromPartition(name);
    if (this.configured.has(ses)) return ses;
    this.configured.add(ses);
    // Every permission refused: camera, microphone, location, notifications, clipboard reading, USB, HID, serial,
    // payment. Electron would grant them without asking.
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    ses.setUserAgent(plainUserAgent(ses.getUserAgent() || app.userAgentFallback));
    // Nothing from a browser page reaches Ledung's own page or API, not even a picture or a fetch.
    const rules = this.rules;
    if (!rules) ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: ledungAddress(details.url, this.own) }));
    else {
      const origins = new RequestOrigins();
      ses.webRequest.onBeforeRequest((details, callback) => {
        const from = origins.asked(details.id, details.url);
        const web = /^(https?|wss?):/i.test(details.url);
        const why = web ? rules.refused(details.url) ?? rules.request({ url: details.url, resourceType: details.resourceType, frame: frameLike(details.frame), from }) : null;
        if (why && details.resourceType === 'mainFrame' && details.webContents) this.stop(details.webContents, why);
        callback({ cancel: why !== null });
      });
      const done = (details: { id: number }) => origins.ended(details.id);
      ses.webRequest.onCompleted(done);
      ses.webRequest.onErrorOccurred(done);
      const ready = rules.prepare(ses, project);
      ready.catch(() => {});
      this.prepared.set(name, ready);
    }
    // A download the session's open started is cancelled; one the person starts gets the usual save dialog.
    ses.on('will-download', (_event, item, contents) => {
      const tab = contents ? this.tabOf(contents) : null;
      if (!tab?.driving) return;
      item.cancel();
      tab.stopped = `The address started a download (${item.getFilename()}), which was cancelled: the browser tools don't download yet.`;
    });
    return ses;
  }

  private tabOf(contents: WebContents): Tab | null {
    for (const tab of this.tabs.values()) if (tab.view.webContents === contents) return tab;
    return null;
  }

  /** The session's tab, made in the parking window at the first call. */
  private ensure(session: string, project: string): Tab {
    if (this.quitting) throw new Error('The desktop app is quitting.');
    const existing = this.tabs.get(session);
    if (existing && !existing.view.webContents.isDestroyed()) return existing;
    if (this.ledung === null) throw new Error('The desktop app is not connected to Ledung yet; try again in a moment.');
    const partition = this.rules ? this.rules.partition(this.ledung, project) : projectPartition(this.ledung, project);
    const view = new WebContentsView({
      webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, webviewTag: false, spellcheck: false },
    });
    view.setBackgroundColor('#ffffff');
    // The partition is set up before the view's first request.
    this.partition(partition, project);
    const park = this.parking();
    view.setBounds({ x: 0, y: 0, ...DEFAULT_SIZE });
    park.window.contentView.addChildView(view);
    const tab: Tab = { session, project, view, ready: Promise.resolve(), shownIn: null, driving: 0, stopped: null, problem: null };
    const prepared = this.prepared.get(partition);
    tab.ready = park.ready.then(() => view.webContents.loadURL('about:blank')).catch(() => {}).then(() => prepared);
    tab.ready.catch(() => {});
    this.tabs.set(session, tab);
    this.lock(tab);
    return tab;
  }

  /** The view's navigations: never off the web, never Ledung's page, never a window of its own. */
  private lock(tab: Tab): void {
    const wc = tab.view.webContents;
    const refuse = (event: { preventDefault(): void }, url: string) => {
      const why = this.refused(url);
      if (!why) return;
      event.preventDefault();
      this.stop(wc, why);
    };
    wc.on('will-navigate', (event) => refuse(event, event.url));
    const rules = this.rules;
    if (rules) {
      // Where the page being opened is so far: its address, then each redirect.
      let at = '';
      // Who started it, in any frame (issue #937): a website never leads to the computer's localhost.
      wc.on('will-frame-navigate', (event) => {
        const why = rules.navigation(event.url, frameLike(event.initiator), frames(wc));
        if (!why) return;
        event.preventDefault();
        if (event.isMainFrame) this.stop(wc, why);
      });
      wc.on('login', (event, _details, auth, callback) => {
        const given = auth.isProxy && auth.host === '127.0.0.1' ? rules.signIn(tab.project, auth.port) : null;
        if (!given) return;
        event.preventDefault();
        callback(given.user, given.password);
      });
      // A page's calls (WebRTC) may not go round the proxy.
      wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
      wc.on('did-start-navigation', (details) => {
        if (!details.isMainFrame || details.isSameDocument) return;
        tab.problem = null;
        at = details.url;
      });
      // A redirect of the page itself, by the tab's own word for where it is coming from: apart from the request filter
      // above, since a page opened as if typed (window.open) is one the other Ledung can't tell (code review of #937).
      wc.on('will-redirect', (event) => {
        if (!event.isMainFrame) return;
        const why = rules.redirect(at, event.url);
        at = event.url;
        if (!why) return;
        event.preventDefault();
        this.stop(wc, why);
      });
      // Over http the proxy's refusal is a page that loads: its words are said above it too.
      wc.on('did-navigate', (_event, url) => {
        const why = rules.why(tab.project, url);
        if (!why) return;
        tab.problem = why;
        this.notify(tab);
      });
      wc.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
        // -3: another load took its place, or it was stopped with its words already said.
        if (!isMainFrame || code === -3) return;
        tab.problem = rules.why(tab.project, url) ?? tab.problem ?? `Could not open ${url} (${description}).`;
        this.notify(tab);
      });
    }
    wc.on('will-redirect', (event) => {
      if (event.isMainFrame) refuse(event, event.url);
    });
    // A pop-up or target="_blank" opens in the same tab (one tab per session in step 1), never a window.
    wc.setWindowOpenHandler(({ url }) => {
      const why = this.refused(url) ?? this.rules?.navigation(url, null, frames(wc)) ?? null;
      if (!why) void wc.loadURL(url).catch(() => {});
      else if (this.rules) this.stop(wc, why);
      return { action: 'deny' };
    });
    // No <webview> inside a page.
    wc.on('will-attach-webview', (event) => event.preventDefault());
    const changed = () => this.notify(tab);
    // The first real page forgets the about:blank the tab began with (see the top), so Back never leads to it.
    wc.on('did-navigate', (_event, url) => {
      if (url !== 'about:blank' && wc.navigationHistory.length() === 2 && wc.navigationHistory.getEntryAtIndex(0)?.url === 'about:blank') {
        wc.navigationHistory.removeEntryAtIndex(0);
      }
    });
    wc.on('did-navigate', changed);
    wc.on('did-navigate-in-page', changed);
    wc.on('page-title-updated', changed);
    wc.on('did-start-loading', changed);
    wc.on('did-stop-loading', changed);
  }

  /** A main page was not opened: said in the open's answer, and in a linked computer's page (issue #937). */
  private stop(wc: WebContents, why: string): void {
    const tab = this.tabOf(wc);
    if (!tab) return;
    if (tab.driving) tab.stopped = why;
    if (!this.rules) return;
    tab.problem = why;
    this.notify(tab);
  }

  private notify(tab: Tab): void {
    const state = this.state(tab.session);
    if (state) this.onState(state);
  }

  /** The address bar's state of a session's tab, or null when it has none. */
  state(session: string): TabState | null {
    const tab = this.tabs.get(session);
    const wc = tab?.view.webContents;
    if (!tab || !wc || wc.isDestroyed()) return null;
    const url = wc.getURL();
    return {
      session, url: url === 'about:blank' ? '' : url, title: wc.getTitle() === url ? '' : wc.getTitle(), loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward(),
      ...(tab.problem ? { problem: tab.problem } : {}),
    };
  }

  private page(tab: Tab): BrowserPage {
    const wc = tab.view.webContents;
    const url = wc.getURL();
    return { url, title: wc.getTitle() === url ? '' : wc.getTitle() };
  }

  /** browser_open: loads the address in the session's tab and answers once it has loaded (or after OPEN_WAIT_MS). */
  async open(session: string, project: string, input: string): Promise<BrowserPage> {
    const url = normalizeAddress(input);
    if (!url) throw new Error(`"${input}" is not a web address.`);
    const refused = this.refused(url);
    if (refused) throw new Error(refused);
    const tab = this.ensure(session, project);
    await tab.ready;
    tab.driving++;
    tab.stopped = null;
    try {
      const loaded = tab.view.webContents.loadURL(url).then(() => 'loaded' as const, (e: Error) => e);
      const result = await Promise.race([loaded, sleep(OPEN_WAIT_MS).then(() => 'waiting' as const)]);
      // A download ends the load before will-download says so: a moment for it, so the answer names it.
      if (result instanceof Error && !tab.stopped) await sleep(500);
      if (tab.stopped) throw new Error(tab.stopped);
      // The proxy's own words, or the load's (issue #937).
      if (this.rules && tab.problem) throw new Error(tab.problem);
      if (result instanceof Error) throw new Error(`Could not open ${url}: ${result.message.replace(/ loading '.*$/, '')}`);
      const page = this.page(tab);
      return result === 'waiting' ? { ...page, title: `${page.title}${page.title ? ' ' : ''}(still loading)` } : page;
    } finally {
      // A download started by the page's own redirect comes just after the load ends.
      setTimeout(() => {
        tab.driving--;
      }, 1500);
    }
  }

  private opened(session: string): Tab {
    const tab = this.tabs.get(session);
    if (!tab || tab.view.webContents.isDestroyed() || !this.page(tab).url || this.page(tab).url === 'about:blank') {
      throw new Error('No page is open in your browser tab; open one with browser_open first.');
    }
    return tab;
  }

  /** browser_read: the page's visible text with numbered references, from the reader in its isolated world. */
  async read(session: string): Promise<BrowserPage & { text: string }> {
    const tab = this.opened(session);
    const result = (await tab.view.webContents.executeJavaScriptInIsolatedWorld(READ_WORLD, [{ code: READ_SCRIPT }])) as { text?: unknown } | null;
    return { ...this.page(tab), text: typeof result?.text === 'string' ? result.text : '' };
  }

  /**
   * The view as a picture. A view placed a moment ago, or just loaded, may not have a frame yet ("Current display
   * surface not available"): tried again for up to three seconds.
   */
  private async capture(tab: Tab): Promise<NativeImage> {
    await tab.ready;
    let last = 'no picture';
    for (let i = 0; i < 30; i++) {
      try {
        const image = await Promise.race([
          tab.view.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }),
          sleep(1500).then(() => {
            throw new Error('no answer');
          }),
        ]);
        if (!image.isEmpty()) return image;
        last = 'an empty picture';
      } catch (e) {
        last = (e as Error).message;
      }
      await sleep(100);
    }
    throw new Error(`The browser could not take a picture of the page (${last}).`);
  }

  /** browser_screenshot: the visible part, at most MAX_SHOT_WIDTH wide, as base64 PNG. */
  async screenshot(session: string): Promise<BrowserPage & { png: string }> {
    const tab = this.opened(session);
    let image = await this.capture(tab);
    if (image.getSize().width > MAX_SHOT_WIDTH) image = image.resize({ width: MAX_SHOT_WIDTH, quality: 'good' });
    return { ...this.page(tab), png: image.toPNG().toString('base64') };
  }

  /** A still picture of the view, for the page to show while one of its menus covers the box. */
  async still(session: string): Promise<string | null> {
    const tab = this.tabs.get(session);
    if (!tab || tab.view.webContents.isDestroyed()) return null;
    try {
      return (await this.capture(tab)).toDataURL();
    } catch {
      return null;
    }
  }

  /**
   * The page in `window` shows the session's Browser tab with its box at `rect` (CSS pixels), or no longer does
   * (null). The view moves into that window over the box, or back to the parking window. `project` makes the tab
   * when the session has none yet.
   */
  place(window: BrowserWindow, session: string, project: string, rect: Rect | null): void {
    if (rect === null) {
      const tab = this.tabs.get(session);
      if (tab?.shownIn?.window === window) {
        tab.shownIn = null;
        this.toPark(tab);
      }
      return;
    }
    // Not connected yet, or quitting: nothing to show (the page places it again while the tab is open).
    if (this.ledung === null || this.quitting) return;
    const tab = this.ensure(session, project);
    // One window at a time shows a session's view: the last that asked (several windows are step 3's).
    tab.shownIn = { window, rect };
    this.show(tab);
  }

  /** Puts a tab where it belongs now: over its box in a shown window, or parked. */
  private show(tab: Tab): void {
    const at = tab.shownIn;
    if (!at || at.window.isDestroyed() || !at.window.isVisible()) {
      this.toPark(tab);
      return;
    }
    const zoom = at.window.webContents.getZoomFactor();
    const r = at.rect;
    // Re-adding brings it to the top, over the page and its find bar.
    at.window.contentView.addChildView(tab.view);
    tab.view.setBounds({ x: Math.round(r.x * zoom), y: Math.round(r.y * zoom), width: Math.max(1, Math.round(r.width * zoom)), height: Math.max(1, Math.round(r.height * zoom)) });
  }

  /** The app quits: the tabs close, and nothing parks or makes a window from now on. */
  quit(): void {
    this.quitting = true;
    this.closeAll();
    // Its never-shown window would stay with a linked computer's browser that ended while the app goes on (issue #937).
    if (this.rules && this.park && !this.park.isDestroyed()) this.park.destroy();
  }

  private toPark(tab: Tab): void {
    // A window closing while the app quits parks its views: a new parking window then would keep the app from ending.
    if (this.quitting || tab.view.webContents.isDestroyed()) return;
    const park = this.parking().window;
    const { width, height } = tab.view.getBounds();
    park.contentView.addChildView(tab.view);
    tab.view.setBounds({ x: 0, y: 0, width: Math.max(width, 320), height: Math.max(height, 240) });
  }

  /** A Ledung window was hidden or shown: its views go to the parking window and back (see the top). */
  windowShown(window: BrowserWindow): void {
    for (const tab of this.tabs.values()) if (tab.shownIn?.window === window) this.show(tab);
  }

  /** A Ledung window closed: its views are parked and no longer placed. */
  windowGone(window: BrowserWindow): void {
    for (const tab of this.tabs.values()) {
      if (tab.shownIn?.window !== window) continue;
      tab.shownIn = null;
      this.toPark(tab);
    }
  }

  /** The address bar: back, forward, reload, stop, or open what the person typed. Returns why not, or null. */
  go(session: string, project: string, action: string, input?: string): string | null {
    if (action === 'open') {
      const url = normalizeAddress(input ?? '');
      if (!url) return `"${input ?? ''}" is not a web address.`;
      const refused = this.refused(url);
      if (refused) return refused;
      let tab: Tab;
      try {
        tab = this.ensure(session, project);
      } catch (e) {
        return (e as Error).message;
      }
      void tab.ready.then(() => tab.view.webContents.loadURL(url)).catch(() => {});
      return null;
    }
    const tab = this.tabs.get(session);
    const wc = tab?.view.webContents;
    if (!tab || !wc || wc.isDestroyed()) return null;
    if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    else if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    else if (action === 'reload') wc.reload();
    else if (action === 'stop') wc.stop();
    return null;
  }
}
