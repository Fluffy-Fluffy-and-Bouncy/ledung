// The browser in the side panel (issue #749): what the desktop app's preload gives the page (desktop/preload.cjs), and
// the page's own rules for its box. The app draws a native view over the box; the page only says where the box is.

/** A session's tab as the app reports it: the address bar's state. */
export interface BrowserTabState {
  session: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface BoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** desktop/preload.cjs's `ledungDesktop.browser`. */
export interface BrowserBridge {
  place(session: string, project: string, rect: BoxRect | null): void;
  go(session: string, project: string, action: 'back' | 'forward' | 'reload' | 'stop' | 'open', url?: string): Promise<string | null>;
  state(session: string): Promise<BrowserTabState | null>;
  still(session: string): Promise<string | null>;
  onState(callback: (state: BrowserTabState) => void): () => void;
}

/**
 * Where the browser can be: the app's bridge; "old", a desktop app from before the browser (it says to update); or
 * null, a page in a browser or on a phone, which has no Browser tab in this step.
 */
export function browserBridge(host: unknown = typeof window === 'undefined' ? undefined : window): BrowserBridge | 'old' | null {
  const desktop = (host as { ledungDesktop?: { browser?: BrowserBridge } } | undefined)?.ledungDesktop;
  if (!desktop) return null;
  return desktop.browser ?? 'old';
}

/**
 * Whether something of the page's own covers the box (a menu, a dialog, a card): the native view would draw over it, so
 * the page shows a still picture instead. `top` gives the topmost element at a point (document.elementFromPoint); the
 * box's centre and its corners, a few pixels in, are looked at.
 */
export function boxCovered(box: BoxRect, top: (x: number, y: number) => unknown, inside: (el: unknown) => boolean): boolean {
  const inset = 4;
  const xs = [box.x + inset, box.x + box.width / 2, box.x + box.width - inset];
  const ys = [box.y + inset, box.y + box.height / 2, box.y + box.height - inset];
  for (const x of xs) {
    for (const y of ys) {
      if (!inside(top(x, y))) return true;
    }
  }
  return false;
}

/** The address bar's text for a tab: its address, or nothing for a new tab. */
export function addressText(state: BrowserTabState | null): string {
  return state?.url ?? '';
}
