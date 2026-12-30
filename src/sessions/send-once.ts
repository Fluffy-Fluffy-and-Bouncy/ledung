// A message the page sends more than once arrives once (issue #922). When a busy computer doesn't answer, the page can't
// tell whether its message got there, so it sends it again with the same id; the repeat waits for the first, or is
// answered as sent without sending anything.
import type { Store } from '../store/store.ts';

/** What the page may name a send: its own random id. */
export const SEND_ID = /^[0-9a-f]{32}$/;

export class SendOnce {
  private readonly store: Store;
  private readonly going = new Map<string, Promise<boolean>>();

  constructor(store: Store) {
    this.store = store;
  }

  /**
   * Runs `send` unless this session got this id already; true when it had. A refused send is not remembered: it may be
   * tried again.
   */
  once(sessionId: string, sendId: string, send: () => Promise<void>): Promise<boolean> {
    const key = `${sessionId}:${sendId}`;
    const under = this.going.get(key);
    if (under) return under;
    if (this.store.wasSent(key)) return Promise.resolve(true);
    const sent = send().then(() => { this.store.noteSent(key, Date.now()); return false; }).finally(() => this.going.delete(key));
    this.going.set(key, sent);
    return sent;
  }
}
