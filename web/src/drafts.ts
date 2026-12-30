// A session's unsent message box text, kept in this browser so it survives view changes,
// session switches and reload (issue #73). Sending clears it.

/** The part of `localStorage` used here, so tests can pass their own. */
export type DraftStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const key = (sessionId: string) => `ledung.draft.${sessionId}`;

export function readDraft(store: DraftStore, sessionId: string): string {
  try {
    return store.getItem(key(sessionId)) ?? '';
  } catch {
    return '';
  }
}

/** Empty text removes the entry, so a sent or cleared box leaves nothing behind. */
export function writeDraft(store: DraftStore, sessionId: string, text: string): void {
  try {
    if (text) store.setItem(key(sessionId), text);
    else store.removeItem(key(sessionId));
  } catch {
    // Private mode or a full store: kept for this visit only.
  }
}

/** The message boxes on screen now, by session: each takes back a text that didn't arrive. */
const boxes = new Map<string, (text: string) => void>();

/** Called by a box while it is on screen; returns what to call when it leaves. */
export function boxShown(sessionId: string, take: (text: string) => void): () => void {
  boxes.set(sessionId, take);
  return () => {
    if (boxes.get(sessionId) === take) boxes.delete(sessionId);
  };
}

/** The text that didn't arrive, above whatever was typed since. */
export const joinDraft = (back: string, typed: string): string => (typed.trim() ? `${back}\n\n${typed}` : back);

/**
 * Puts a text that didn't arrive back for its session (issue #922): a send can wait half a minute, and by then the
 * person may have typed on, or be in another session, whose box is another one. Then it goes into the saved draft.
 */
export function giveBack(store: DraftStore, sessionId: string, text: string): void {
  const box = boxes.get(sessionId);
  if (box) box(text);
  else writeDraft(store, sessionId, joinDraft(text, readDraft(store, sessionId)));
}
