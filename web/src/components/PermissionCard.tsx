// A permission request waiting for Simon: what the session wants to do, with Allow and Deny.
// Claude's multiple-choice questions (AskUserQuestion) arrive the same way and get a question card.
import { useState } from 'react';
import { approvalButtons, type PermissionExplanation, type PermissionInfo } from '../../../src/shared/protocol.ts';
import { api } from '../api.ts';
import { ToolPreview } from './ToolPreview.tsx';
import { toolLabel } from '../../../src/shared/tool-call.ts';
import { plainColours } from '../../../src/shared/chat-colours.ts';
import { usePlainTyping } from '../usePlainTyping.ts';
import { NOT_AT_PC, STOP_NOTE, UAC_NOTE } from '../../../src/shared/elevation.ts';

/** plain: the request in plain words, for the Ledung Helper's chat (docs/steps/ledung-helper.md); left out: as always. */
export function PermissionCard({ permission, managerTitle, plain }: { permission: PermissionInfo; managerTitle?: string; plain?: { title: string; lines: string[] } | null }) {
  if (permission.toolName === 'AskUserQuestion') return <QuestionCard permission={permission} />;
  return <ApprovalCard permission={permission} managerTitle={managerTitle} plain={plain ?? null} />;
}

/** Why Deny says it stops the turn: Codex offered only cancel, no decline (issue #579, spike change 4). */
const DENY_ENDS_TURN = 'Codex offers no way to refuse just this one: denying it ends the turn it is in.';

function ApprovalCard({ permission, managerTitle, plain }: { permission: PermissionInfo; managerTitle?: string; plain: { title: string; lines: string[] } | null }) {
  const typing = usePlainTyping();
  const [denying, setDenying] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const decide = async (behavior: 'allow' | 'deny', scope: 'once' | 'session' = 'once', denyMessage = message) => {
    setBusy(true);
    setError(null);
    try {
      await api.decide(permission.id, { behavior, scope, message: behavior === 'deny' ? denyMessage : undefined });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const buttons = approvalButtons(permission);
  const endsTurn = buttons.denyEndsTurn;

  if (plain) {
    return (
      <div className="card permission helper-approval">
        <div className="card-head"><strong>{plain.title}</strong></div>
        <ul className="helper-approval-lines">{plain.lines.map((l) => <li key={l}>{l}</li>)}</ul>
        {permission.sensitive && <p className="muted">Only you can allow this.</p>}
        {denying && (
          <textarea {...typing} className="deny-message" placeholder="Optional: tell the helper why, or what to do instead" value={message} onChange={(e) => setMessage(e.target.value)} rows={2} autoFocus />
        )}
        <div className="actions">
          <button className="allow" disabled={busy} onClick={() => decide('allow')}>Allow</button>
          {denying
            ? <button className="deny" disabled={busy} onClick={() => decide('deny')}>Deny</button>
            : <button className="deny" disabled={busy} onClick={() => setDenying(true)}>Deny…</button>}
        </div>
        {error && <p className="error">{error}</p>}
      </div>
    );
  }

  return (
    <div className="card permission">
      <div className="card-head">
        <strong>Permission: {toolLabel(permission.toolName)}</strong>
        {toolLabel(permission.toolName) !== permission.toolName && <span className="muted"> ({permission.toolName})</span>}
        {permission.title && <span className="muted"> · {permission.title}</span>}
        {permission.addressedTo !== 'user' && (
          <span className="muted"> · {permission.sensitive ? 'with' : 'for'} manager "{managerTitle ?? 'manager'}"{permission.sensitive ? '' : ' to decide'}</span>
        )}
      </div>
      {permission.sensitive && (
        <p className="sensitive-note">
          <strong>Sensitive</strong>: only you can allow this, once at a time.
          {permission.addressedTo !== 'user' && ' Its manager asks you about it; you can also decide it here.'}
          {' '}<span className="muted">({permission.sensitive})</span>
        </p>
      )}
      {permission.uac && (
        <p className="sensitive-note">
          <strong>Administrator</strong>: {UAC_NOTE} <span className="muted">{STOP_NOTE}</span>
        </p>
      )}
      {permission.reason && <p className="muted">{permission.reason}</p>}
      <ToolPreview toolName={permission.toolName} input={permission.input} />
      {permission.explanation && <Explanation explanation={permission.explanation} />}
      {denying && (
        <textarea {...typing}
          className="deny-message"
          placeholder="Optional: tell the session why, or what to do instead"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          rows={2}
          autoFocus
        />
      )}
      <div className="actions">
        <button className="allow" disabled={busy} onClick={() => decide('allow')}>Allow once</button>
        {/* A Codex approval may offer no "this session" (issue #579, spike change 4): the buttons follow the request. */}
        {buttons.session && (
          <button disabled={busy} title="Allow this request and its repeats for the rest of this session" onClick={() => decide('allow', 'session')}>
            Allow for this session
          </button>
        )}
        {denying ? (
          <button className="deny" disabled={busy} title={endsTurn ? DENY_ENDS_TURN : undefined} onClick={() => decide('deny')}>{endsTurn ? 'Deny and stop the turn' : 'Deny'}</button>
        ) : (
          <button className="deny" disabled={busy} title={endsTurn ? DENY_ENDS_TURN : undefined} onClick={() => setDenying(true)}>{endsTurn ? 'Deny and stop the turn…' : 'Deny…'}</button>
        )}
        {permission.uac && (
          <button className="deny" disabled={busy} title="Deny it, telling the session nobody is at the PC to answer UAC" onClick={() => decide('deny', 'once', NOT_AT_PC)}>
            Deny: not at the PC
          </button>
        )}
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/**
 * A sensitive prompt's "What this does" (issue #730), written by a small model under the command: being written, the
 * three parts, or a quiet line when there is none. The buttons never wait for it.
 */
function Explanation({ explanation }: { explanation: PermissionExplanation }) {
  if (explanation.state === 'writing') return <p className="explain muted" aria-live="polite">Explaining…</p>;
  if (explanation.state === 'failed') return <p className="explain muted">No explanation</p>;
  return (
    <div className="explain" aria-live="polite">
      {/* A small model's reading of a command the agent wrote, which can steer it (issue #730 review 1): said so. */}
      <p className="explain-by muted">Written by Haiku from the command above; the command is what runs.</p>
      <h4>What this does</h4>
      <ol>{explanation.does.map((s, i) => <li key={i}>{s}</li>)}</ol>
      <h4>Why it's flagged</h4>
      <p>{explanation.why}</p>
      <h4>What can't be undone</h4>
      <p>{explanation.undo}</p>
    </div>
  );
}

interface Question {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: { label: string; description?: string }[];
}

function QuestionCard({ permission }: { permission: PermissionInfo }) {
  const typing = usePlainTyping();
  const questions = (permission.input.questions ?? []) as Question[];
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = (q: Question, label: string) => {
    setPicked((p) => {
      const current = p[q.question] ?? [];
      if (!q.multiSelect) return { ...p, [q.question]: [label] };
      return { ...p, [q.question]: current.includes(label) ? current.filter((l) => l !== label) : [...current, label] };
    });
    if (!q.multiSelect) setOther((o) => ({ ...o, [q.question]: '' }));
  };

  const answerFor = (q: Question): string => {
    const typed = other[q.question]?.trim();
    const labels = picked[q.question] ?? [];
    return [...labels, ...(typed ? [typed] : [])].join(', ');
  };
  const complete = questions.every((q) => answerFor(q));

  const submit = async (behavior: 'allow' | 'deny') => {
    setBusy(true);
    setError(null);
    try {
      const answers = Object.fromEntries(questions.map((q) => [q.question, answerFor(q)]));
      await api.decide(permission.id, behavior === 'allow' ? { behavior, answers } : { behavior, message: 'Simon declined to answer.' });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="card question">
      {questions.map((q) => (
        <fieldset key={q.question}>
          <legend>
            {q.header && <span className="chip">{plainColours(q.header)}</span>} {plainColours(q.question)}
          </legend>
          {q.options.map((o) => {
            const on = (picked[q.question] ?? []).includes(o.label);
            return (
              <button key={o.label} type="button" className={`option${on ? ' on' : ''}`} onClick={() => toggle(q, o.label)}>
                <strong>{o.label}</strong>
                {o.description && <span className="muted"> {o.description}</span>}
              </button>
            );
          })}
          <input {...typing}
            className="other"
            placeholder="Or type your own answer"
            value={other[q.question] ?? ''}
            onChange={(e) => {
              const value = e.target.value;
              setOther((o) => ({ ...o, [q.question]: value }));
              if (!q.multiSelect && value) setPicked((p) => ({ ...p, [q.question]: [] }));
            }}
          />
        </fieldset>
      ))}
      <div className="actions">
        <button className="allow" disabled={busy || !complete} onClick={() => submit('allow')}>Answer</button>
        <button className="deny" disabled={busy} onClick={() => submit('deny')}>Decline</button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
