// The side panel follows a session's browser (issue #749, Simon's review of 2026-12-23: "I had to click on Files and
// then Browser to actually see it"). When a session in the open chat starts using its browser, the panel opens on the
// Browser tab by itself, once per turn: if the person then switches to another tab or closes the panel, a later call
// in the same turn leaves it there.
import type { StoredMessage } from '../../src/shared/protocol.ts';

/** The browser tools, by their name as the chat has it ("mcp__ledung__browser_open") or bare. */
export const isBrowserTool = (name: string): boolean => /(^|__)browser_(open|read|screenshot)$/.test(name);

/** The calls whose line in the chat gets "Show in browser": what they did is to be seen in the tab. */
export const showsInBrowser = (name: string): boolean => /(^|__)browser_(open|screenshot)$/.test(name);

/** A call older than this when the page first sees it is history (the chat just opened), not the session at work. */
export const RECENT_MS = 30_000;

export interface BrowserCall {
  /** The tool call's own id, so each is acted on once. */
  id: string;
  at: number;
  /** The turn it is in: the id of the last message to the session before it (0: none loaded). */
  turn: number;
}

/** The browser calls in a chat's messages, in order. */
export function browserCalls(messages: readonly StoredMessage[]): BrowserCall[] {
  const calls: BrowserCall[] = [];
  let turn = 0;
  for (const m of messages) {
    if (m.kind === 'user') turn = m.id;
    if (m.kind !== 'sdk' || m.data?.type !== 'assistant') continue;
    for (const b of m.data.message?.content ?? []) {
      if (b?.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string' && isBrowserTool(b.name)) calls.push({ id: b.id, at: m.at, turn });
    }
  }
  return calls;
}

/** Decides when the panel opens on the Browser tab by itself. */
export class BrowserFollow {
  private seen = new Set<string>();
  /** The turn the panel was last opened for, by session. */
  private opened = new Map<string, number>();

  /** Whether to open the panel on the Browser tab now, given the open chat's messages; each call counts once. */
  next(sessionId: string, messages: readonly StoredMessage[], now = Date.now()): boolean {
    let open = false;
    for (const c of browserCalls(messages)) {
      if (this.seen.has(c.id)) continue;
      this.seen.add(c.id);
      if (now - c.at > RECENT_MS || this.opened.get(sessionId) === c.turn) continue;
      this.opened.set(sessionId, c.turn);
      open = true;
    }
    return open;
  }
}
