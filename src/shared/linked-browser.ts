// The browser in a linked computer's tab (issue #937, docs/steps/browser-panel.md, "In a linked computer's tab"): what
// the app, its own Ledung and the other Ledung agree on. Like shared/browser.ts, no imports but that file's types.
import type { OwnAddresses } from './browser.ts';

/** Where the app asks its own Ledung for a linked computer's browser connection: the rules of DESKTOP_PATH. */
export const DESKTOP_LINKED_PATH = '/desktop-linked';
/** Where this Ledung calls the other one for it: link key in Authorization, as every /link/ route. */
export const LINK_BROWSER_PATH = '/link/browser';
/** A Ledung with this feature says so in /link/hello. */
export const LINKED_BROWSER_VERSION = 1;

/** How long a ticket is good for. */
export const TICKET_MS = 30_000;
export const TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** The app's first message on DESKTOP_LINKED_PATH. `to`: the other computer's public name, from its frame's origin. */
export interface LinkedHello {
  type: 'hello';
  token: string;
  to: string;
  ticket: string;
}

/** This Ledung's first message on LINK_BROWSER_PATH. */
export interface LinkTicket {
  type: 'ticket';
  ticket: string;
}

/** The other Ledung's first message to the app: its addresses, its browser id, and the networks it is on. */
export interface LinkedOwn {
  type: 'own';
  own: OwnAddresses;
  ledung: string;
  networks: string[];
}

/** The app asks whether a session may browse; the other Ledung answers with its project, or why not. */
export interface MayAsk {
  type: 'may';
  ask: number;
  session: string;
}
export type MayAnswer = { type: 'may'; ask: number; project: string } | { type: 'may'; ask: number; refused: string };

/** What a stream to the other computer's localhost is opened with (the payload of mux.ts's open frame). */
export interface StreamTarget {
  project: string;
  host: string;
  port: number;
}

/** Close codes of both connections; the reason is words for the person. */
export const CLOSE_REFUSED = 4403;
export const CLOSE_REPLACED = 4000;
/** The reason when only the page's live connection went: it comes back by itself, so the app keeps the tabs a while. */
export const PAGE_GONE = 'This tab was closed.';

/** Said in a linked computer's page when the app around it has no bridge for it. */
export const APP_TOO_OLD = 'To use the browser here, update Ledung on the computer this app runs on, then restart the app.';
/** Said above a linked computer's frame when its Ledung has no browser for the app. */
export const otherTooOld = (name: string): string => `To use the browser in this tab, update Ledung on ${name}.`;
