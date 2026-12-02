// Settings' Claude Code (issue #341): which Claude Code new sessions on this computer start (the user's own
// installed one), why none can when it is missing or too old, and what each running session was started with.
// Read only. The bundled copy is for the config alone ("claudeExecutable": "bundled") and isn't offered here.
import { useEffect, useState } from 'react';
import type { ClaudeCodeView, ClaudeUpdateStatus, SessionInfo } from '../../../src/shared/protocol.ts';
import { api } from '../api.ts';
import { APP_COPY, PROGRAM_KIND, problemParts, runningPrograms, updateLine } from '../claudeProgram.ts';
import { CheckAgain } from './CheckAgain.tsx';

/** A problem's text with its commands as code and its address as a link (the page's banner too). */
export function ProblemText({ text }: { text: string }) {
  return <>{problemParts(text).map((p, i) => (p.kind === 'code' ? <code key={i}>{p.text}</code> : p.kind === 'link' ? <a key={i} href={p.text} target="_blank" rel="noreferrer">{p.text}</a> : p.text))}</>;
}

/** Every file Ledung tried for Claude Code, folded (#455): `<version>` stands for the desktop app's version folders. */
export function LookedList({ looked }: { looked: string[] }) {
  return (
    <details className="looked">
      <summary>Where Ledung looked ({looked.length})</summary>
      <ul className="mono">{looked.map((l) => <li key={l}>{l}</li>)}</ul>
    </details>
  );
}

/**
 * "Run claude update" (#540; Simon, 2026-12-02, question #2669): Ledung runs the user's own Claude Code's update. Its
 * progress and result come back with the accounts event, so every open page shows them.
 */
export function ClaudeUpdateButton({ update, primary = false }: { update: ClaudeUpdateStatus | null; primary?: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const running = update?.state === 'running';
  return (
    <>
      <button className={primary ? 'small primary' : 'small'} disabled={running} aria-busy={running} onClick={() => { setError(null); api.updateClaude().catch((e: Error) => setError(e.message)); }}>
        {running ? 'Updating…' : 'Run claude update'}
      </button>
      {error && <span className="error" role="status">{error}</span>}
    </>
  );
}

/** The last `claude update`: under way, done with the new version, or failed with its output (#540). */
export function ClaudeUpdateResult({ update }: { update: ClaudeUpdateStatus | null }) {
  if (!update) return null;
  return (
    <div className="claude-update" role="status">
      <span className={update.state === 'failed' ? 'error' : 'muted'}>{updateLine(update)}</span>
      {update.state === 'failed' && update.output && <pre className="mono claude-update-output">{update.output}</pre>}
    </div>
  );
}

/** A table cell starts with a capital. */
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function ClaudeCodeSettings({ sessions, update }: { sessions: SessionInfo[]; update: ClaudeUpdateStatus | null }) {
  const [view, setView] = useState<ClaudeCodeView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.claudeCode().then((v) => { setView(v); setError(null); return v; }, (e: Error) => { setError(e.message); throw e; });
  // Again whenever an update ends, so the version shown is the new one.
  useEffect(() => { load().catch(() => {}); }, [update?.state, update?.endedAt]);
  const running = runningPrograms(sessions);
  const program = view?.program;
  return (
    <section>
      <h3>Claude Code</h3>
      <p className="muted">
        Ledung runs your Claude Code: the <code>claude</code> on the PATH or where its installer puts it, else the Claude desktop app's own copy
        {view?.required && <>, best version {view.required} or newer (the one Ledung's Agent SDK was built for; an older one runs with a warning)</>}. Without it, sessions don't start.
        A running session keeps the program it started with.
      </p>
      {error && <p className="error">{error}</p>}
      {view?.problem && <div className="board-warning" role="alert"><ProblemText text={view.problem} /></div>}
      {/* Behind the version Ledung was built with (#540): sessions start; updating is one press away. */}
      {!view?.problem && view?.warning && <div className="board-warning" role="alert"><ProblemText text={view.warning} /></div>}
      {view?.canUpdate && (view.problem || view.warning || update) && (
        <p className="claude-update-row"><ClaudeUpdateButton update={update} primary={!!(view.problem || view.warning)} /></p>
      )}
      <ClaudeUpdateResult update={update} />
      {view && (
        <table className="plain">
          <tbody>
            <tr><th>New sessions run</th><td>{program ? <>{cap(program.app ? APP_COPY : PROGRAM_KIND[program.kind])} {program.version && <>· {program.version}</>}<div className="muted mono">{program.path}</div></> : "Nothing: sessions don't start"}</td></tr>
            {view.installed && view.installed.path !== program?.path && (
              <tr><th>Found</th><td>{cap(view.installed.app ? APP_COPY : PROGRAM_KIND[view.installed.kind])} · {view.installed.version ?? 'version unknown'}<div className="muted mono">{view.installed.path}</div></td></tr>
            )}
          </tbody>
        </table>
      )}
      {view?.looked && view.looked.length > 0 && <LookedList looked={view.looked} />}
      <p><CheckAgain primary={false} check={async () => !!(await load()).problem} /></p>
      {running.length > 0 && (
        <>
          <h4>Running sessions</h4>
          <table className="plain">
            <thead><tr><th>Session</th><th>Runs</th><th>Version</th></tr></thead>
            <tbody>
              {running.map((r) => (
                <tr key={r.id}>
                  <td>{r.title}<div className="muted">{r.project}</div></td>
                  <td>{cap(r.runs)}{r.path && <div className="muted mono">{r.path}</div>}</td>
                  <td className="mono">{r.version ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
