// The browser when this page is in its computer's tab in another computer's desktop app (issue #937,
// docs/steps/browser-panel.md, "In a linked computer's tab"): the bridge the app gives this frame (desktop/preload.cjs),
// and the connection it needs, made with a ticket this computer's Ledung gives this page. Made when the page is live and
// again when it was lost, never with a passkey prompt by itself: a tab that is logged off says so instead.
import { useSyncExternalStore } from 'react';
import { api } from './api.ts';
import type { BrowserBridge } from './desktopBrowser.ts';
import { pollWhileShown } from './pollShown.ts';

export interface LinkedBridge extends BrowserBridge {
  /** Null: connected; otherwise why not. */
  attach(ticket: string): Promise<string | null>;
  onLost(callback: () => void): () => void;
}

interface FrameHost {
  ledungLinkedBrowser?: LinkedBridge;
  navigator?: { userAgent: string };
}

/** The app's bridge in this frame; "old": the app around it is from before this; null: a browser. */
export function framedBridge(host: unknown = typeof window === 'undefined' ? undefined : window): LinkedBridge | 'old' | null {
  const h = host as FrameHost | undefined;
  if (h?.ledungLinkedBrowser) return h.ledungLinkedBrowser;
  return /\bElectron\//.test(h?.navigator?.userAgent ?? '') ? 'old' : null;
}

/** `none`: not a linked computer's tab in the app. */
export type LinkedStatus = { kind: 'none' | 'connecting' | 'connected' | 'locked' } | { kind: 'problem'; why: string };

/** How often a page that isn't connected looks again. */
const AGAIN_MS = 15_000;

/** What a connection needs, so the tests can stand in for the app and Ledung. */
export interface LinkedDeps {
  bridge: Pick<LinkedBridge, 'attach' | 'onLost'>;
  device(): Promise<{ remote: boolean; unlockedUntil?: number | null }>;
  ticket(): Promise<{ ticket: string }>;
}

export class LinkedConnection {
  status: LinkedStatus = { kind: 'connecting' };
  private readonly deps: LinkedDeps;
  private readonly changed: () => void;
  private busy: Promise<void> | null = null;
  private again = false;

  constructor(deps: LinkedDeps, changed: () => void = () => {}) {
    this.deps = deps;
    this.changed = changed;
    deps.bridge.onLost(() => {
      this.set({ kind: 'connecting' });
      void this.connect();
    });
  }

  private set(status: LinkedStatus): void {
    this.status = status;
    this.changed();
  }

  /** `ask`: the person pressed Log on, so the passkey may be asked for. One at a time; one asked for meanwhile follows. */
  connect(ask = false): Promise<void> {
    if (this.busy) {
      this.again = true;
      return this.busy;
    }
    this.busy = this.run(ask).finally(() => {
      this.busy = null;
      if (this.again) {
        this.again = false;
        void this.connect();
      }
    });
    return this.busy;
  }

  /** From the poll: one that is connected or on its way is left alone. */
  retry(): void {
    if (!this.busy && this.status.kind !== 'connected') void this.connect();
  }

  private async run(ask: boolean): Promise<void> {
    try {
      if (!ask) {
        const device = await this.deps.device();
        if (!device.remote || !device.unlockedUntil) return this.set({ kind: 'locked' });
      }
      const why = await this.deps.bridge.attach((await this.deps.ticket()).ticket);
      this.set(why === null ? { kind: 'connected' } : { kind: 'problem', why });
    } catch (e) {
      this.set({ kind: 'problem', why: (e as Error).message });
    }
  }
}

const NONE: LinkedStatus = { kind: 'none' };
let connection: LinkedConnection | null = null;
const listeners = new Set<() => void>();

/** The page's live connection came (again): its ticket is good for that connection only, so the app connects anew. */
export function followLinkedBrowser(): void {
  const bridge = framedBridge();
  if (!bridge || bridge === 'old') return;
  if (!connection) {
    connection = new LinkedConnection({ bridge, device: api.thisDevice, ticket: api.browserTicket }, () => listeners.forEach((l) => l()));
    // Its first round is now.
    return void pollWhileShown(() => connection!.retry(), AGAIN_MS);
  }
  void connection.connect();
}

export function connectLinked(ask: boolean): Promise<void> {
  return connection?.connect(ask) ?? Promise.resolve();
}

export function useLinkedStatus(): LinkedStatus {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  }, () => connection?.status ?? NONE);
}
