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
  /** Why the last address was not opened (issue #937). */
  problem?: string;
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
  /** Where a linked computer's frame is in this page (issue #937); null: not shown, or covered. An older app has none. */
  frame?(origin: string, rect: BoxRect | null): void;
  /** In a linked computer's frame: the page around it hides or covers the frame, so a still picture stands in. */
  onHidden?(callback: (hidden: boolean) => void): () => void;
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

/**
 * Where a linked computer's page is in this one (issue #937): its frame's box inside the coloured border; null while it
 * isn't shown or something of this page covers it. The app cuts that computer's browser view to it.
 */
export function frameBox(el: { getBoundingClientRect(): { left: number; top: number }; clientLeft: number; clientTop: number; clientWidth: number; clientHeight: number }, top: (x: number, y: number) => unknown): BoxRect | null {
  const r = el.getBoundingClientRect();
  const box = { x: r.left + el.clientLeft, y: r.top + el.clientTop, width: el.clientWidth, height: el.clientHeight };
  if (box.width < 1 || box.height < 1 || boxCovered(box, top, (t) => t === el)) return null;
  return box;
}

/** The address bar's text for a tab: its address, or nothing for a new tab. */
export function addressText(state: BrowserTabState | null): string {
  return state?.url ?? '';
}
