// The chip a session's row shows for its session profile (#20): none for "full", which is everything. A Codex session
// shows its profile too (issue #610): of a profile it takes the MCP servers, each tool asked, so the hint says that.
import type { SessionInfo } from '../../src/shared/protocol.ts';

export function profileChip(session: Pick<SessionInfo, 'profile' | 'provider'>): { text: string; title: string } | null {
  if (!session.profile || session.profile === 'full') return null;
  return {
    text: session.profile,
    title: session.provider === 'codex'
      ? 'Its session profile: the MCP servers it gets, each tool asked before it runs'
      : 'Its session profile: what it gets of your own plugins, MCP servers and tools',
  };
}
