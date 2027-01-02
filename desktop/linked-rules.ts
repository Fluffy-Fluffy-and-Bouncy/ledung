// What the browser in a linked computer's tab may open and request (issue #937, docs/steps/browser-panel.md, "In a
// linked computer's tab"). Plain rules with no Electron, so the root tests run them. The proxy (linked-proxy.ts) checks
// names again once they are looked up, and the other Ledung checks what reaches its localhost for itself.
import net from 'node:net';
import { ledungAddress, refusedAddress, type OwnAddresses } from '../src/shared/browser.ts';
import { isLoopbackHost, isPublicAddress, plainHost } from '../src/browser/net-addresses.ts';

/** The two computers' own addresses and the networks they are on. */
export interface TwoComputers {
  /** The Ledung the app shows, on this computer. */
  here: OwnAddresses;
  /** The linked computer's Ledung. */
  there: OwnAddresses;
  near: readonly net.BlockList[];
}

export const HOME_NETWORK = 'This address is on a home network or leads to one. In a linked computer\'s tab the browser opens only websites and that computer\'s own localhost.';
export const LOCAL_HTTPS = 'In a linked computer\'s tab, localhost opens over http only, not https.';
export const WEBSITE_TO_LOCAL = 'A website can\'t open the computer\'s localhost; type the address to open it.';
const OWN_PAGE = "The browser never opens Ledung's own page.";

/** Whether an address is the other computer's localhost, over http or ws. */
export function isLocal(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'ws:') && isLoopbackHost(u.hostname);
  } catch {
    return false;
  }
}

/**
 * Why the browser there must not open or request this address, or null. `localhost` is the other computer, so there its
 * Ledung's port is refused; this computer's own port says nothing there. A name is looked up by the proxy.
 */
export function linkedRefusal(url: string, two: TwoComputers): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'That is not a web address.';
  }
  if (u.href === 'about:blank') return null;
  const live = u.protocol === 'ws:' || u.protocol === 'wss:';
  if (!live) {
    const scheme = refusedAddress(url, { port: -1, lanNames: [], publicName: null });
    if (scheme) return scheme;
  }
  const host = plainHost(u.hostname);
  if (ledungAddress(url, two.there) || ledungAddress(url, isLoopbackHost(host) ? { ...two.here, port: -1 } : two.here)) return OWN_PAGE;
  if (isLoopbackHost(host)) return u.protocol === 'https:' || u.protocol === 'wss:' ? LOCAL_HTTPS : null;
  return net.isIP(host) && !isPublicAddress(host, two.near) ? HOME_NETWORK : null;
}

/** A frame as the rules need it: its page's origin and address, and the frame around it. */
export interface FrameLike {
  origin: string;
  url: string;
  parent: FrameLike | null;
}

/** The frame and every frame around it show pages of the other computer's localhost. */
export function allLocal(frame: FrameLike | null): boolean {
  if (!frame) return false;
  for (let f: FrameLike | null = frame; f; f = f.parent) if (!isLocal(f.origin)) return false;
  return true;
}

/**
 * Why a request to the other computer's localhost is refused, or null: only a page served from it may make one.
 * `from`: where a redirect came from. A main frame's own navigation is judged where it starts (navigationRefusal). A
 * request with no frame (a service worker's) goes on: the other Ledung reads its Origin and Sec-Fetch-Site.
 */
export function localRefusal(request: { url: string; resourceType: string; frame: FrameLike | null; from: string | null }): string | null {
  if (!isLocal(request.url)) return null;
  if (request.from !== null && !isLocal(request.from)) return WEBSITE_TO_LOCAL;
  if (request.resourceType === 'mainFrame' || !request.frame) return null;
  // A frame just made shows nothing yet, so the page around it is the one asking.
  const fresh = request.resourceType === 'subFrame' && request.frame.parent && (request.frame.url === '' || request.frame.url === 'about:blank');
  return allLocal(fresh ? request.frame.parent : request.frame) ? null : WEBSITE_TO_LOCAL;
}

/**
 * Why a navigation a page started must not go to the other computer's localhost, or null. `initiator`: the frame that
 * started it; not known: every frame on the page must be a localhost page.
 */
export function navigationRefusal(url: string, initiator: FrameLike | null, frames: readonly FrameLike[]): string | null {
  if (!isLocal(url)) return null;
  const local = initiator ? allLocal(initiator) : frames.length > 0 && frames.every((f) => allLocal(f));
  return local ? null : WEBSITE_TO_LOCAL;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * A box in a linked computer's frame, as a box in the window: moved to where the frame is and cut to it, so that
 * computer's page can't have the view drawn over this Ledung's own. Null: nothing of it is in the frame.
 */
export function insideFrame(frame: Box, box: Box): Box | null {
  const x = Math.max(frame.x, frame.x + box.x);
  const y = Math.max(frame.y, frame.y + box.y);
  const width = Math.min(frame.x + frame.width, frame.x + box.x + box.width) - x;
  const height = Math.min(frame.y + frame.height, frame.y + box.y + box.height) - y;
  return width >= 1 && height >= 1 ? { x, y, width, height } : null;
}
