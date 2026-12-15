// Ask about this (issue #575): the live connection's side chat events, for the question page that shows one.
import type { ServerEvent } from '../../src/shared/protocol.ts';

type SideChatEvent = Extract<ServerEvent, { type: 'sideChat' | 'sideChatStream' }>;

const listeners = new Set<(e: SideChatEvent) => void>();

export function sideChatEvent(e: SideChatEvent): void {
  for (const f of listeners) f(e);
}

export function onSideChat(f: (e: SideChatEvent) => void): () => void {
  listeners.add(f);
  return () => { listeners.delete(f); };
}

/** "180k tokens" for the box's header: what the first message reads. */
export function contextWords(tokens: number | null): string | null {
  if (tokens === null || tokens <= 0) return null;
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k tokens` : `${tokens} tokens`;
}
