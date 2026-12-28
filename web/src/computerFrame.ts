// The computer tabs and the remote frame (issue #232, mockup variant A), kept apart from the component so it can be
// tested: which tabs show, which is this computer, and the colour the tab, frame and label take.

import type { CSSProperties } from 'react';
import { computerColour, type ComputerInfo } from '../../src/shared/computers.ts';

export interface ComputerFrame {
  /** The tabs, this computer first (#240); null with one computer or none (no strip). */
  tabs: ComputerInfo[] | null;
  /** The page came through the public name: a frame round the whole page in this computer's colour. */
  remote: boolean;
  /** This computer, for the frame's label "Remote · <name>". */
  here: ComputerInfo | null;
}

/**
 * `framed`: this page is shown in a frame on another computer's page (issue #241), which only those computers' pages
 * can do (frame-ancestors). That page draws the tabs and the frame round this one, so this one draws neither.
 */
export function computerFrame(computers: ComputerInfo[], throughPublicName: boolean, framed = false): ComputerFrame {
  if (framed) return { tabs: null, remote: false, here: computers.find((c) => c.here) ?? null };
  return {
    tabs: computers.length > 1 ? computers : null,
    remote: throughPublicName,
    here: computers.find((c) => c.here) ?? null,
  };
}

/**
 * What this page knows of a frame's pairing (issue #286): the frame's own page says it is paired when asked
 * (frameAnswer); the not-paired page is plain HTML with no script, so no answer within FRAME_ANSWER_MS means not paired.
 */
export type FramePairing = 'unknown' | 'paired' | 'not-paired';

/** How long a frame's page has to answer after it loaded before it counts as not paired. */
export const FRAME_ANSWER_MS = 3000;

const FRAME_ASK = 'ledung:paired?';
const FRAME_PAIRED = 'ledung:paired';

/**
 * Whether this page offers Pair through the link for a computer's frame (issue #273): only for a linked computer, and
 * only on this computer's own page. Through the public name the server refuses it anyway (a phone must never start
 * one), and in a frame this page shows no frames. Only while the frame is not paired (issue #286): offered over a
 * paired frame, "Not paired with Tubal Cain in this tab?" read as the pairing being lost.
 */
export function pairsThroughLink(c: ComputerInfo, throughPublicName: boolean, framed: boolean, pairing: FramePairing = 'not-paired'): boolean {
  return !!c.linked && !c.here && !throughPublicName && !framed && pairing === 'not-paired';
}

/**
 * Whether this page pairs a computer's frame by itself, with no press (issue #663, fix A; Martin, 2026-12-15, Ledung
 * question #1213 on mack-benack): where Pair through the link would be offered, that computer trusts this one's own
 * screen (#313), and this page has not tried yet for it. Once tried, the button is offered as before, so a browser that
 * keeps no cookie for the frame doesn't pair again and again.
 */
export function pairsByItself(c: ComputerInfo, throughPublicName: boolean, framed: boolean, pairing: FramePairing, tried: boolean): boolean {
  return !tried && !!c.trustsUs && pairsThroughLink(c, throughPublicName, framed, pairing);
}

/** The part of `localStorage` the window key uses, so tests can pass their own. */
export type WindowKeyStore = Pick<Storage, 'getItem' | 'setItem'>;
const WINDOW_KEY_PREFIX = 'ledung-frame-window:';

/**
 * This browser's key for its frames of one linked computer (issue #663): random, made once and kept in this page's
 * storage, which lives as long as this browser's (or the app's) cookies for that frame. That computer keeps it as a
 * hash on the device it pairs, so pairing this window again removes the device it had before, and Settings there lists
 * one row per window. Null when this page can keep nothing: then nothing is replaced.
 */
export function frameWindowKey(store: WindowKeyStore, computerId: string, random: () => Uint8Array = () => crypto.getRandomValues(new Uint8Array(16))): string | null {
  const name = WINDOW_KEY_PREFIX + computerId;
  try {
    const kept = store.getItem(name);
    if (kept && /^[A-Za-z0-9_-]{22}$/.test(kept)) return kept;
    const key = btoa(String.fromCharCode(...random())).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    store.setItem(name, key);
    return store.getItem(name) === key ? key : null;
  } catch {
    return null;
  }
}

/** The question this page sends a computer's frame once it has loaded. */
export function frameAsk(): string {
  return FRAME_ASK;
}

/**
 * The framed page's answer to a message: only the page that frames it, asking the question, gets "paired". Being
 * paired is all it says, and only the other computers' pages may frame this one (frame-ancestors).
 */
export function frameAnswer(data: unknown, fromParent: boolean): string | null {
  return fromParent && data === FRAME_ASK ? FRAME_PAIRED : null;
}

/** Whether a message is a computer's frame saying it is paired: from that frame's window, at that computer's origin. */
export function framePaired(msg: { data: unknown; origin: string; fromFrame: boolean }, computerUrl: string): boolean {
  let origin: string;
  try { origin = new URL(computerUrl).origin; } catch { return false; }
  return msg.fromFrame && msg.origin === origin && msg.data === FRAME_PAIRED;
}

/**
 * What a computer's frame may use (its `allow`): its own passkey, and for a linked computer writing to the clipboard, so
 * its Copy buttons work (issue #872). Named without an address, each goes to the frame's own `src` address only, not to
 * a page it moves on to elsewhere.
 */
export function frameAllow(c: Pick<ComputerInfo, 'linked'>): string {
  return `publickey-credentials-get; publickey-credentials-create${c.linked ? '; clipboard-write' : ''}`;
}

/** The other computer whose page shows, while it still has a tab; null: this computer's page. */
export function shownComputerOf(computers: ComputerInfo[], shown: string | null): string | null {
  return shown !== null && computers.some((c) => c.id === shown && !c.here) ? shown : null;
}

/** A push's link to another computer's tab (issue #451, server push.ts linkedPayload), `#/c/<public name>`: its id; null: not one. */
export function computerFromHash(hash: string): string | null {
  const m = /^#\/c\/([^/]+)$/.exec(hash);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!).toLowerCase();
  } catch {
    return null;
  }
}

/** A computer's colour as the stylesheet's --cc-light and --cc-dark (.ctab, .page.remote, .remote-tag). */
export function computerStyle(c: ComputerInfo | null): CSSProperties | undefined {
  if (!c) return undefined;
  const { light, dark } = computerColour(c.colour);
  return { '--cc-light': light, '--cc-dark': dark } as CSSProperties;
}

/** This page is in a frame: another computer's Ledung page shows it (issue #241). */
export function inFrame(w: { self: unknown; top: unknown } = globalThis as never): boolean {
  return w.self !== w.top;
}

/**
 * A click on another computer's tab shows its page here (issue #241) rather than following the link: a plain
 * left click only, so a middle click or Ctrl/Cmd-click still opens that computer's page in a browser tab of its own.
 */
export function showsHere(e: { button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): boolean {
  return e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
}

/**
 * The count a tab's badge shows; 0 hides it. Another computer's: what waits there, as it told over the link (#273).
 * This computer's (#291): what Waiting for you counts here, only while another computer's page shows, so a question
 * here is not missed; on this computer's own page the sidebar already shows it, and a second badge is only noise.
 */
export function tabWaiting(c: ComputerInfo, shown: string | null, hereWaiting: number): number {
  if (!c.here) return c.waiting ?? 0;
  return shown === null ? 0 : hereWaiting;
}
