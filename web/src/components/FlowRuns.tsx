// Runs on the workflow page (workflow part 3c, docs/steps/workflow-follow.md): a marker on each block with the runs in
// it, a counted pin's progress ("Failed 2 of 3"), and the Runs list beside the rules, each run's flow, block, state and
// history; choosing one marks its path through the diagram.
import { useEffect, useState } from 'react';
import type { FlowRun, RunRefusal, RunStep } from '../../../src/shared/flow-run.ts';
import { openRun as open, placeInLine, runSessions } from '../flowRuns.ts';
import type { SessionInfo } from '../../../src/shared/protocol.ts';
import { conversationHash } from '../conversation.ts';
import type { QuestionRun } from '../../../src/shared/questions.ts';
import { workflowHash } from '../flowNav.ts';
import { formatTime } from './MessageList.tsx';

/** How long ago, in a few words: "5 min", "3 h", "2 days". */
function since(at: number, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - at) / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} days`;
}

function stateLine(r: FlowRun, blockTitle: (flow: string, id: string) => string, runs: readonly FlowRun[]): string {
  if (r.state === 'ended') return r.ending ? `ended "${r.ending}"` : 'ended';
  if (r.state === 'stopped') return r.ending ? `stopped: ${r.ending}` : 'stopped';
  const at = r.at ? blockTitle(r.flow, r.at) : '?';
  // In line (part 3f): to start, or before a block that takes only so many at once.
  if (r.state === 'queued') return `${r.queue === 'flow' ? 'queued to start' : `queued before ${at}`}, number ${placeInLine(runs, r)} in line, for ${since(r.atSince)}`;
  // In a fork, where each branch is (#193).
  if (r.fork) return r.fork.branches.map((b) => `${b.word}: ${b.joined ? `waiting at ${blockTitle(r.flow, b.at)}` : `at ${blockTitle(r.flow, b.at)}`}`).join(' · ');
  return r.state === 'waiting' ? `waiting at ${at} for ${since(r.atSince)}` : `at ${at}`;
}

/** Why a step was refused (#497), as the Runs list says it before the check's name. */
const REFUSED_WHY: Record<RunRefusal['why'], string> = { failed: 'refused by its check', timeout: 'refused: no answer in time from its check', start: 'refused: could not start its check' };
/** What a step's check did (#497), after the step in the history. */
const STEP_CHECK: Record<NonNullable<RunStep['check']>['result'], string> = { passed: 'passed its check', unchecked: 'not checked: no command for its check', anyway: 'taken anyway past its check' };

/** The Runs list (part 3c): open ones first, then the latest ended; a run chosen shows its history and marks its path. */
export function RunsPanel({ runs, chosen, onChoose, flowTitle, blockTitle, error, heading = true, follow, onStart, onStop, onTake, sessions }: {
  runs: readonly FlowRun[]; chosen: string | null; onChoose: (id: string | null) => void;
  flowTitle: (name: string) => string; blockTitle: (flow: string, id: string) => string;
  /** The runs could not be read: said, rather than shown as none. */
  error?: string | null;
  /** False where a fold above it says "Runs" already (a phone). */
  heading?: boolean;
  /** How the shown flow is followed, in a line (part 3f); empty: nothing set. */
  follow?: string;
  /** "Start anyway" for a queued run (part 3f): the error, if it couldn't. */
  onStart?: (id: string) => Promise<string | null>;
  /** Stop for a run under way (final review of part 3): the error, if it couldn't. */
  onStop?: (id: string) => Promise<string | null>;
  /** "Take … anyway" for a step an outcome check refused (#497): the error, if it couldn't. */
  onTake?: (id: string) => Promise<string | null>;
  /** Every session the page knows, archived ones too: the chosen run's are linked under its history (#402). */
  sessions?: readonly SessionInfo[];
}) {
  const [starting, setStarting] = useState<string | null>(null);
  const [taking, setTaking] = useState<string | null>(null);
  const [startError, setStartError] = useState<{ id: string; text: string } | null>(null);
  /** The run whose Stop is being confirmed, or being sent. */
  const [stopping, setStopping] = useState<{ id: string; sent: boolean } | null>(null);
  // "Waiting for 5 min" goes on counting while the page is open (review of 3c).
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);
  if (error && !runs.length) {
    return (
      <div className="flow-panel-body flow-runs">
        <h3>Runs</h3>
        <p className="flow-problem-inline">The runs could not be read: {error}</p>
      </div>
    );
  }
  if (!runs.length) {
    return (
      <div className="flow-panel-body flow-runs">
        <h3>Runs</h3>
        <p className="muted">No work has gone through this workflow yet. The manager starts a run with flow_start, or any session when you ask it to run the workflow on something.</p>
      </div>
    );
  }
  // The chosen one always, so its path can be unmarked again (review of 3c).
  const ended = runs.filter((r) => !open(r));
  const h = heading ? <h3>Runs</h3> : null;
  const shown = [...runs.filter(open), ...ended.slice(0, 10), ...ended.slice(10).filter((r) => r.id === chosen)];
  return (
    <div className="flow-panel-body flow-runs">
      {h}
      {follow && <p className="muted flow-follow-line">{follow}</p>}
      <ol className="flow-run-list">
        {shown.map((r) => (
          <li key={r.id} className={`flow-run state-${r.state}${r.id === chosen ? ' chosen' : ''}`}>
            <button className="flow-run-head" aria-pressed={r.id === chosen} onClick={() => onChoose(r.id === chosen ? null : r.id)} title={r.id === chosen ? 'Stop marking its path' : 'Mark its path on the diagram'}>
              <span className="flow-run-title"><span className="mono">{r.id}</span> {r.title}{r.ref ? <span className="chip">{r.ref}</span> : null}</span>
              <span className="muted">{flowTitle(r.flow)} · {stateLine(r, blockTitle, runs)}{r.parent ? ` · for ${r.parent.run}` : ''}</span>
            </button>
            {open(r) && r.refused && (
              // A session's step its outcome's check refused (#497): on the run, with the person's Take anyway.
              <div className="flow-run-refused">
                <span><strong>Refused</strong> {formatTime(r.refused.at)} {blockTitle(r.flow, r.refused.block)}{r.refused.branch ? ` ("${r.refused.branch}" branch)` : ''}: <strong>{r.refused.word}</strong> <span className="muted">by {r.refused.by}</span>, {REFUSED_WHY[r.refused.why]} "{r.refused.check}"{r.refused.instead ? <>; the flow says report <strong>{r.refused.instead}</strong> instead</> : ''}.</span>
                {r.refused.lines.length > 0 && <pre className="flow-run-refused-lines">{r.refused.lines.join('\n')}</pre>}
                {onTake && (
                  <span className="flow-run-actions">
                    <button className="small" disabled={taking === r.id} title="Your word is never checked: the step is taken as reported, with your name in the history" onClick={async () => {
                      setTaking(r.id);
                      const problem = await onTake(r.id);
                      setTaking(null);
                      setStartError(problem ? { id: r.id, text: problem } : null);
                    }}>{taking === r.id ? 'Taking…' : `Take "${r.refused.word}" anyway`}</button>
                  </span>
                )}
              </div>
            )}
            {open(r) && ((r.state === 'queued' && onStart) || (onStop && r.id === chosen)) && (
              <div className="flow-run-actions">
                {r.state === 'queued' && onStart && (
                  <button className="small" disabled={starting === r.id} title="Start it now, past the limit" onClick={async () => {
                    setStarting(r.id);
                    const problem = await onStart(r.id);
                    setStarting(null);
                    setStartError(problem ? { id: r.id, text: problem } : null);
                  }}>{starting === r.id ? 'Starting…' : 'Start anyway'}</button>
                )}
                {/* Stop, asked once more: it stops its sessions' part in it and tidies as the flow says. */}
                {onStop && r.id === chosen && (stopping?.id === r.id
                  ? <>
                    <span className="muted">Stop {r.id}? Its coordinator is told.</span>
                    <button className="small deny" disabled={stopping.sent} onClick={async () => {
                      setStopping({ id: r.id, sent: true });
                      const problem = await onStop(r.id);
                      setStopping(null);
                      setStartError(problem ? { id: r.id, text: problem } : null);
                    }}>{stopping.sent ? 'Stopping…' : 'Stop the run'}</button>
                    <button className="small" disabled={stopping.sent} onClick={() => setStopping(null)}>Keep it</button>
                  </>
                  : <button className="small" title="Stop this run where it is" onClick={() => setStopping({ id: r.id, sent: false })}>Stop…</button>)}
                {startError?.id === r.id && <span className="flow-problem-inline">{startError.text}</span>}
              </div>
            )}
            {r.id === chosen && r.worktree && <p className="muted flow-run-note">Worktree <span className="mono">{r.worktree.path}</span>, branch <span className="mono">{r.worktree.branch}</span>{r.worktree.own ? '' : ` (${r.parent?.run}'s)`}</p>}
            {r.id === chosen && (
              r.history.length
                ? <ol className="flow-run-history">
                  {r.history.map((h, i) => (
                    <li key={i}>
                      <span className="muted">{formatTime(h.at)}</span> {blockTitle(r.flow, h.block)}: <strong>{h.word}</strong>{h.n > 1 ? ` (${h.n}×)` : ''} <span className="muted">by {h.by}{h.unanswered ? ', its own report: Ledung has no answer to this step' : ''}</span> → {h.to === null ? 'end' : blockTitle(r.flow, h.to)}
                      {h.check && <span className="muted"> · {STEP_CHECK[h.check.result]} "{h.check.name}"</span>}
                      {h.note && <div className="muted flow-run-note">{h.note}</div>}
                    </li>
                  ))}
                </ol>
                : <p className="muted">No steps yet: it is at its first block.</p>
            )}
            {r.id === chosen && sessions && <RunSessionLinks list={runSessions(sessions, r)} blockTitle={(id) => blockTitle(r.flow, id)} />}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** The chosen run's sessions, each a link to its chat; an archived one (an earlier round's, #402) is said so. */
function RunSessionLinks({ list, blockTitle }: { list: readonly SessionInfo[]; blockTitle: (id: string) => string }) {
  if (!list.length) return null;
  return (
    <p className="muted flow-run-note flow-run-sessions">
      Sessions:{' '}
      {list.map((s, i) => (
        <span key={s.id}>
          {i ? ' · ' : ''}
          <a href={conversationHash(s.id)} title={s.runBlock ? `${blockTitle(s.runBlock.block)}: open its chat` : 'Open its chat'}>{s.title}</a>
          {s.archivedAt ? ' (archived)' : ''}
        </span>
      ))}
    </p>
  );
}

/** A person block's question or review (part 3c): its run and block, linked to the workflow page, and whose call it is. */
export function RunLine({ run, project }: { run: QuestionRun; project: string }) {
  return (
    <div className="muted run-line">
      Workflow: <a href={workflowHash(project, run.flow)} title="Open the workflow page, where the Runs list shows the run">{run.run} "{run.runTitle}" · {run.blockTitle}</a>
      {run.person ? <> · <span className="chip" title="Whose call this is, as the workflow says">{run.person}'s call</span></> : null}
      {' '}· your answer moves the run
    </div>
  );
}
