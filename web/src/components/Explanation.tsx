// A call's explanation in plain words, under the call it is about: on a permission prompt and on a question.
import type { ReactNode } from 'react';
import { splitAtCall } from '../../../src/shared/explained-call.ts';
import type { PermissionExplanation, QuestionInfo } from '../../../src/shared/protocol.ts';

/**
 * "What this does" on a sensitive prompt (issue #730) or a question about a call (issue #891), written by a small model under the command: being written, the
 * three parts, or a quiet line when there is none. The buttons never wait for it.
 */
export function Explanation({ explanation }: { explanation: PermissionExplanation }) {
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

/**
 * A question's text with its explanation right under the call it is about (issue #891). A question that is closed shows
 * only one that was written: nothing is being decided any more.
 */
export function ExplainedText({ question: q, text, render }: { question: QuestionInfo; text: string; render: (text: string) => ReactNode }) {
  const explanation = q.explanation;
  if (!explanation || (q.status !== 'open' && explanation.state !== 'done')) return <>{render(text)}</>;
  const [call, rest] = splitAtCall(q, text);
  return <>{render(call)}<Explanation explanation={explanation} />{rest && render(rest)}</>;
}
