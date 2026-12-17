// The line above the message box that says whether the session is working, waiting for Simon, or done.
import { useMemo, type ReactNode } from 'react';
import { useNow } from '../clock.ts';
import type { SessionInfo, StoredMessage } from '../../../src/shared/protocol.ts';
import { toolSummary } from './ToolPreview.tsx';
import { formatTime } from './MessageList.tsx';
import { SailingShip, shipMode } from './SailingShip.tsx';
import { elevates, UAC_HINT } from '../../../src/shared/elevation.ts';
import { firstLine } from '../../../src/shared/setup-steps.ts';

/**
 * When the current turn started, and what the session is doing right now. uac: its elevated commands raise
 * UAC on the PC, so one that runs may be waiting there for a click (#213).
 */
function currentActivity(messages: StoredMessage[], uac: boolean, plain?: (tool: string) => string): { since: number | null; doing: string; uacWait: boolean; finishedAt: number | null } {
  let since: number | null = null;
  let finishedAt: number | null = null;
  const openTools = new Map<string, { label: string; uacWait: boolean }>();
  let lastWasText = false;
  for (const m of messages) {
    if (m.kind === 'user') {
      since = m.at;
      finishedAt = null;
      openTools.clear();
      lastWasText = false;
    }
    if (m.kind !== 'sdk') continue;
    const s = m.data;
    if (s.type === 'assistant' && s.parent_tool_use_id == null) {
      for (const b of s.message?.content ?? []) {
        if (b.type === 'tool_use') {
          const summary = toolSummary(b.name, b.input ?? {});
          openTools.set(b.id, { label: plain ? plain(b.name) : summary ? `${b.name}: ${summary}` : b.name, uacWait: uac && elevates(b.name, b.input ?? {}) });
          lastWasText = false;
        } else if (b.type === 'text' && b.text.trim()) {
          lastWasText = true;
        }
      }
    } else if (s.type === 'user' && Array.isArray(s.message?.content)) {
      for (const b of s.message.content) if (b.type === 'tool_result') openTools.delete(b.tool_use_id);
    } else if (s.type === 'result' && s.num_turns > 0) {
      finishedAt = m.at;
      openTools.clear();
    }
  }
  const last = [...openTools.values()].pop();
  const doing = last ? (plain ? last.label : `Running ${last.label}`) : lastWasText ? 'Writing' : 'Thinking';
  return { since, doing, uacWait: !!last?.uacWait, finishedAt };
}

function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}

/** Ended by a failure rather than by someone stopping it: Claude Code exiting with an error or the host dying. */
export function endedWithError(session: SessionInfo): boolean {
  return session.status === 'ended' && /exited with code [1-9]|stopped unexpectedly/.test(session.endReason ?? '');
}

/**
 * children: the sessions it started. extra: drawn at the bar's right end, the session's macro chips (issue #410).
 * waitingToStart: a new session waiting for memory to start (resource limits), the reason, shown in place of "Ready".
 * plain: the session's tools said in plain words (the Ledung Helper's, acceptance round 1 check 16).
 */
export function WorkingIndicator({ session, children, messages, extra, waitingToStart, plain }: {
  session: SessionInfo; children: readonly SessionInfo[]; messages: StoredMessage[]; extra?: ReactNode; waitingToStart?: string | null; plain?: (tool: string) => string;
}) {
  const activity = useMemo(() => currentActivity(messages, !!session.uac, plain), [messages, session.uac]);
  // 'starting' waits for its first message: not working (#97).
  const active = session.status === 'running' || session.status === 'stopping';
  // The seconds of the turn, from the page's shared clock (issue #233).
  const now = useNow(1000, active);
  const childrenWorking = children.filter((s) => s.status === 'running').length;
  const mode = shipMode(session, children);

  // One element for every state, so the ship keeps its place and can animate from one state to the next.
  let kind: string;
  let content: ReactNode;
  if (session.status === 'waiting') {
    kind = 'waiting';
    content = 'Waiting for your answer above';
  } else if (active) {
    kind = 'working';
    const label = session.status === 'stopping' ? 'Stopping' : activity.doing;
    content = (
      <>
        <span className="working-label">{label}</span>
        {/* Outside the label, which a long command cuts short. */}
        {session.status === 'running' && activity.uacWait && <span className="uac-hint"> · {UAC_HINT}</span>}
        {session.status === 'running' && activity.since && <span className="muted"> · {elapsed(now - activity.since)}</span>}
      </>
    );
  } else if (session.status === 'starting' && waitingToStart) {
    kind = 'waiting';
    content = <span className="working-label">Waiting to start: {waitingToStart}. A message you send now goes in once it starts.</span>;
  } else if (session.status === 'starting') {
    kind = 'done';
    content = <span className="working-label">Ready</span>;
  } else if (session.status === 'idle') {
    kind = 'done';
    content = (
      <span className="working-label">
        Done{activity.finishedAt ? ` at ${formatTime(activity.finishedAt)}` : ''}
        {session.backgroundTasks > 0 ? ` · ${session.backgroundTasks} background task(s) still running` : ''}
        {childrenWorking > 0 ? ` · ${childrenWorking} session(s) still working` : ''}
      </span>
    );
  } else if (session.status === 'ended') {
    // Stopped or crashed, the ship goes down either way; the line says which.
    const error = endedWithError(session);
    kind = error ? 'failed' : 'done';
    const at = session.endedAt ? ` at ${formatTime(session.endedAt)}` : '';
    content = (
      <span className="working-label">
        {error ? `Ended with an error${at}` : `Ended${at}${session.endReason ? ` · ${firstLine(session.endReason)}` : ''}`}
      </span>
    );
  } else {
    return null;
  }
  if (!mode) return null;
  return (
    <div className={`status-line ${kind}`} role="status" aria-live="polite">
      <SailingShip mode={mode} />
      {content}
      {extra}
    </div>
  );
}
