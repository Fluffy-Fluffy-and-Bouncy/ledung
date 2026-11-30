// The Outbox (issue #513 part 4, docs/steps/project-signature.md "The Outbox"): what sessions posted outside Ledung,
// signed or not, newest first, kept 30 days on this computer. Read-only. A table at a wide window, a card of two lines
// per post on a phone. Everything is plain text; only the server's checked links are followed.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { OutboxEntry, OutboxView as OutboxData, ProjectInfo } from '../../../src/shared/protocol.ts';
import { api } from '../api.ts';
import { filterOutbox, kindLabel, NO_OUTBOX_FILTERS, NOT_IN_RUN, outboxChoices, whenLabel, type OutboxFilters } from '../outbox.ts';

/** Only https links are followed (the server keeps no other). */
const safe = (url: string | null): string | null => (url && /^https:\/\//.test(url) ? url : null);

/** The filters stay while a session is opened from here and the list comes back. */
let savedFilters: OutboxFilters = NO_OUTBOX_FILTERS;

export function OutboxView(props: { projects: ProjectInfo[]; onOpen: (id: string) => void }) {
  const [data, setData] = useState<OutboxData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<OutboxFilters>(savedFilters);
  const change = (f: Partial<OutboxFilters>) => setFilters((old) => (savedFilters = { ...old, ...f }));
  const load = useCallback(() => {
    api.outbox().then((d) => { setData(d); setError(null); }, (e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    load();
    // Read again when the window comes back: the journals are read on each request.
    const again = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [load]);

  const entries = data?.entries ?? [];
  const choices = useMemo(() => outboxChoices(entries, filters.project), [entries, filters.project]);
  const shown = useMemo(() => filterOutbox(entries, filters), [entries, filters]);
  const off = props.projects.filter((p) => p.recordPosts === false).map((p) => p.name);
  const passed = (data?.passedThrough ?? []).filter((p) => !filters.project || p.project === filters.project);

  const session = (e: { sessionId: string | null; sessionTitle: string | null }) =>
    e.sessionId ? <button className="link-button outbox-session" title={e.sessionTitle ?? undefined} onClick={() => props.onOpen(e.sessionId!)}>{e.sessionTitle || 'session'}</button> : <span className="muted">—</span>;
  const run = (e: OutboxEntry) =>
    e.run ? <button className="link-button" title="Its project's workflow page, with the runs" onClick={() => props.onOpen(`wf:${e.project}`)}>{e.run}</button> : null;
  const post = (e: OutboxEntry) => {
    const text = `${e.label}${e.failed ? ' (the tool failed)' : ''}`;
    const href = safe(e.url);
    return href ? <a href={href} target="_blank" rel="noopener noreferrer" title={text}>{text}</a> : <span title={text}>{text}</span>;
  };
  // Board and tracker rows are Ledung's own record; a gh row is what the session's journal says, which the session can
  // also write to, so its "signed" is shown quietly and says where it comes from (review of PR #529, finding 5).
  const signed = (e: OutboxEntry) => {
    if (!e.signed) return null;
    return e.source === 'gh'
      ? <span className="outbox-signed-gh" title="As the session's gh stand-in recorded it">signed</span>
      : <span className="outbox-signed" title="Recorded by Ledung itself">signed</span>;
  };

  return (
    <div className="waiting-view outbox-view">
      <header className="session-head">
        <div className="session-head-text">
          <h2>Outbox</h2>
          <div className="muted">Everything sessions posted outside Ledung, signed or not, newest first. Kept 30 days, on this computer.</div>
        </div>
        <div className="session-corner"><button className="small" onClick={load}>Refresh</button></div>
      </header>
      <p className="muted outbox-cant">Not recorded: <code>gh</code> from PowerShell or cmd, sessions in containers (for now), and posts made with curl or your own scripts.</p>
      {off.length > 0 && <p className="muted outbox-cant">Recording is off in {off.join(', ')} (its Signature settings).</p>}
      <div className="outbox-filters" role="group" aria-label="Filter posts">
        <button className={`outbox-chip${!filters.project ? ' on' : ''}`} aria-pressed={!filters.project} onClick={() => change({ project: '', run: '' })}>All projects</button>
        {choices.projects.map((p) => (
          <button key={p} className={`outbox-chip${filters.project === p ? ' on' : ''}`} aria-pressed={filters.project === p} onClick={() => change({ project: p, run: '' })}>{p}</button>
        ))}
        <span className="outbox-gap" />
        <button className={`outbox-chip${!filters.run ? ' on' : ''}`} aria-pressed={!filters.run} onClick={() => change({ run: '' })}>All runs</button>
        {choices.runs.map((r) => (
          <button key={r} className={`outbox-chip${filters.run === r ? ' on' : ''}`} aria-pressed={filters.run === r} onClick={() => change({ run: r })}>{r}</button>
        ))}
        {choices.notInRun && (
          <button className={`outbox-chip${filters.run === NOT_IN_RUN ? ' on' : ''}`} aria-pressed={filters.run === NOT_IN_RUN} onClick={() => change({ run: NOT_IN_RUN })}>Not in a run</button>
        )}
      </div>
      <div className="outbox-body">
        {error && <p className="board-error">{error}</p>}
        {!data && !error && <p className="muted">Reading the Outbox…</p>}
        {data && shown.length === 0 && <p className="muted">{entries.length ? 'Nothing matches these filters.' : 'Nothing posted outside in the last 30 days.'}</p>}
        {shown.length > 0 && (
          <table className="outbox-table">
            <thead><tr><th>When</th><th>What</th><th>Post</th><th>Signed</th><th>Project</th><th>Run</th><th>Session</th></tr></thead>
            <tbody>
              {shown.map((e) => (
                <tr key={e.id}>
                  <td className="outbox-when" title={new Date(e.at).toLocaleString()}>{whenLabel(e.at)}</td>
                  <td><span className="outbox-kind">{kindLabel(e)}</span></td>
                  <td className="outbox-post">{post(e)}</td>
                  <td>{signed(e) ?? <span className="muted">—</span>}</td>
                  <td className="outbox-project"><span title={e.project}>{e.project}</span></td>
                  <td>{run(e) ?? <span className="muted">—</span>}</td>
                  <td className="outbox-session-cell">{session(e)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {shown.length > 0 && (
          <div className="outbox-cards">
            {shown.map((e) => (
              <div key={e.id} className="outbox-card">
                <div className="outbox-l1"><span className="outbox-kind">{kindLabel(e)}</span>{post(e)}</div>
                <div className="outbox-l2 muted">
                  {e.project} · {run(e) ?? 'not in a run'} · <span title={new Date(e.at).toLocaleString()}>{whenLabel(e.at)}</span> · {session(e)}
                  {e.signed && <> · {signed(e)}</>}
                </div>
              </div>
            ))}
          </div>
        )}
        {passed.map((p) => (
          <p key={`${p.project} ${p.sessionId}`} className="muted outbox-cant">
            {p.count} gh call{p.count === 1 ? '' : 's'} passed through unrecorded in {session(p)} ({p.project}): the stand-in couldn't read them, so they went to the real gh unchanged.
          </p>
        ))}
      </div>
    </div>
  );
}
