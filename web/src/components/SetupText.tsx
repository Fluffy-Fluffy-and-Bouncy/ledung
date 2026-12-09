// Set-up instructions as numbered steps (#550, Simon's review, question #2999): each command in a block of its own with
// a Copy button, never inside a sentence, so what to type is never mixed up with what is said about it. The text comes
// from the server (src/shared/setup-steps.ts says how it is written); one without steps is shown as before.
import { Fragment, useState, type ReactNode } from 'react';
import { firstLine, hasSteps, readSteps } from '../../../src/shared/setup-steps.ts';
import { ProblemText } from './ClaudeCodeSettings.tsx';
import { CopyButton } from './Markdown.tsx';

/** A command to copy whole: on a line of its own, with Copy. */
export function CommandLine({ text }: { text: string }) {
  return <div className="sign-in-command"><code className="remote-record">{text}</code> <CopyButton text={text} /></div>;
}

/**
 * The text's sentences, commands and steps. `first` goes right after the first command (step 1's), so "Open a terminal
 * for me" sits next to the command it runs.
 */
export function SetupText({ text, first }: { text: string; first?: ReactNode }) {
  if (!hasSteps(text)) return <>{<ProblemText text={text} />}{first && <div className="setup-first">{first}</div>}</>;
  let placed = !first;
  const after = () => {
    if (placed) return null;
    placed = true;
    return <div className="setup-first">{first}</div>;
  };
  return (
    <div className="setup-text">
      {readSteps(text).map((part, i) => 'text' in part
        ? <p key={i}><ProblemText text={part.text} /></p>
        : 'command' in part
          ? <Fragment key={i}><CommandLine text={part.command} />{after()}</Fragment>
          : (
            <ol key={i} className="setup-howto">
              {part.steps.map((step, j) => (
                <li key={j}>
                  <ProblemText text={step.text} />
                  {step.commands.map((c, k) => <Fragment key={k}><CommandLine text={c} />{after()}</Fragment>)}
                </li>
              ))}
            </ol>
          ))}
      {after()}
    </div>
  );
}

/**
 * Steps in a notice at the top of the page, folded to their first sentence with "Show steps" (acceptance round 4): the
 * notices stack above everything, and two of them unfolded left a phone no room for the page, Settings included.
 * Unfolded, the rest of the text follows; the first line is already there.
 */
export function BannerSteps({ text, first }: { text: string; first?: ReactNode }) {
  const [open, setOpen] = useState(false);
  if (!hasSteps(text)) return <div className="banner-steps"><SetupText text={text} first={first} /></div>;
  const rest = text.slice(text.indexOf('\n') + 1);
  return (
    <div className={`banner-steps${open ? ' open' : ''}`}>
      <span className="banner-steps-head">
        <ProblemText text={firstLine(text)} />{' '}
        <button className="small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide steps' : 'Show steps'}</button>
      </span>
      {open && <SetupText text={rest} first={first} />}
    </div>
  );
}
