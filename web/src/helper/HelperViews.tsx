// The first start and the Ledung Helper (docs/steps/ledung-helper.md): the Welcome and agent check screens before
// there is any AI, the steps as Ledung's own forms when there is no Claude Code for the helper (issue #612), the step
// bar over the helper's chat (Ledung keeps the steps), the cards the helper shows in its chat, and Settings → Ledung
// Helper. A card never approves anything: the person's pick goes back as their message,
// and what needs their approval stays Ledung's own approval card in the chat.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NEW_PROJECT_MODE, type ProjectInfo } from '../../../src/shared/protocol.ts';
import type { HelperCard } from '../../../src/shared/helper-cards.ts';
import { SETUP_STEPS, stepLine, type HelperInfo, type SetupStepId } from '../../../src/shared/setup.ts';
import { api, type AgentsCheck } from '../api.ts';
import { agentName } from '../../../src/shared/agents.ts';
import { OpenTerminalButton } from '../projects/AccountsView.tsx';
import { FolderBrowser } from '../projects/ProjectViews.tsx';
import { LookedList } from '../components/ClaudeCodeSettings.tsx';
import { SetupText } from '../components/SetupText.tsx';
import { CheckInNotice } from '../components/CheckIn.tsx';
import { ShortcutNotice } from '../components/Shortcuts.tsx';
import { useShortcuts } from '../useShortcuts.ts';
import { useCheckIn } from '../useCheckIn.ts';
import { statusLine } from '../checkIn.ts';
import { focusSettingNext, helperLinkView, markBackToSetup, myselfView } from './helperNav.ts';
import { useAutocorrect, usePlainTyping } from '../usePlainTyping.ts';
import { useCompactSidebar } from '../useCompactSidebar.ts';
import { useStatusDot } from '../useStatusDot.ts';
import { useArchivedLink } from '../useArchivedLink.ts';
import { applyTheme, saveTheme } from '../theme.ts';

type Run = (action: () => Promise<unknown>) => Promise<void>;

/** What the Welcome and agent check screens say; the helper, or the page's forms without Claude Code, take over after them. */
export function SetupScreens({ helper, run, here = false }: { helper: HelperInfo; run: Run; here?: boolean }) {
  const [check, setCheck] = useState<AgentsCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [starting, setStarting] = useState(false);
  const look = () => run(async () => {
    setChecking(true);
    try {
      setCheck(await api.setupAgents());
    } finally {
      setChecking(false);
    }
  });
  // The check runs by itself when its screen opens.
  useEffect(() => {
    if (helper.setup.phase === 'claude' && !check) void look();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [helper.setup.phase]);
  const leave = <button className="link-button" onClick={() => void run(() => api.setup('leave'))}>Set up by hand instead</button>;
  if (helper.setup.phase === 'welcome') {
    return (
      <div className="setup-screen">
        <div className="setup-card">
          <div className="setup-mark" aria-hidden="true">✦</div>
          <h1>Welcome to Ledung</h1>
          {/* Every agent Ledung runs, not Claude Code alone (issue #612): one of them is enough. */}
          <p>Ledung runs several AI agent sessions on this computer, <b>Claude Code</b> (Anthropic) or <b>Codex</b> (OpenAI), and shows them in one place: each project gets a <b>manager</b> you talk to, who starts sessions to do the work and asks you when something needs your say.</p>
          <p>First a quick check that one of them is ready. Then Ledung sets up your first project with you, one step at a time.</p>
          <div className="setup-actions">
            <button className="primary" onClick={() => void run(() => api.setup('welcome'))}>Get started</button>
            {leave}
          </div>
        </div>
      </div>
    );
  }
  const claude = check?.claude ?? null;
  const codex = check?.codex ?? null;
  const ready = check?.ready ?? [];
  const go = (action: 'claude' | 'forms') => run(async () => {
    setStarting(true);
    try {
      await api.setup(action);
    } finally {
      setStarting(false);
    }
  });
  const codexOn = () => run(async () => {
    await api.setup('codex-on');
    setCheck(await api.setupAgents());
  });
  return (
    <div className="setup-screen">
      <div className="setup-card">
        <div className="setup-steps muted">Before the setup · agent check</div>
        <h1>Is an agent ready?</h1>
        <p className="muted">Ledung runs your own agents, each signed in with your own account. One of them is enough to start; the Ledung Helper, which sets up with you, runs on Claude Code.</p>
        <h3 className="setup-agent">Claude Code <span className="muted">· Anthropic</span></h3>
        <ul className="setup-checklist">
          {/* The desktop app's own copy runs sessions, but no shown command starts it: not "found", how to install (#550). */}
          <li className={claude ? (claude.problem || (claude.app && claude.signIn !== 'in') ? 'bad' : claude.app ? '' : 'good') : ''}>
            <b>Installed</b>
            {!claude ? <span className="muted"> · checking…</span> : claude.problem
              ? <div className="setup-help"><SetupText text={claude.problem} />{claude.looked.length > 0 && <LookedList looked={claude.looked} />}</div>
              : claude.app
                ? <><span className="muted"> · only the Claude desktop app's own copy</span>{claude.installHelp && <div className="setup-help"><SetupText text={claude.installHelp} /></div>}</>
                : <span className="muted"> · found</span>}
          </li>
          <li className={claude && !claude.problem && !(claude.app && claude.signIn !== 'in') ? (claude.signIn === 'in' ? 'good' : 'bad') : ''}>
            <b>Signed in</b>
            {!claude || claude.problem || (claude.app && claude.signIn !== 'in') ? <span className="muted"> · {claude ? 'after Claude Code is installed' : 'checking…'}</span> : claude.signIn === 'in'
              ? <span className="muted"> · yes</span>
              : <div className="setup-help">
                  {claude.help
                    ? <SetupText text={claude.help} first={claude.terminal && here ? <OpenTerminalButton account={claude.terminal} /> : undefined} />
                    : 'Ledung could not tell whether Claude Code is signed in. Press Check again.'}
                </div>}
          </li>
        </ul>
        <h3 className="setup-agent">Codex <span className="muted">· OpenAI</span></h3>
        <ul className="setup-checklist">
          <li className={codex ? (codex.problem ? 'bad' : 'good') : ''}>
            <b>Installed</b>
            {!codex ? <span className="muted"> · checking…</span> : codex.problem
              ? <div className="setup-help"><SetupText text={codex.problem} /></div>
              : <span className="muted"> · found{codex.version ? `, version ${codex.version}` : ''}</span>}
          </li>
          <li className={codex && !codex.problem ? (codex.signIn === 'in' ? 'good' : 'bad') : ''}>
            <b>Signed in</b>
            {!codex || codex.problem ? <span className="muted"> · {codex ? 'after Codex is installed' : 'checking…'}</span> : codex.signIn === 'in'
              ? <span className="muted"> · yes</span>
              : <div className="setup-help">{codex.help ? <SetupText text={codex.help} /> : 'Ledung could not tell whether Codex is signed in. Press Check again.'}</div>}
          </li>
          <li className={codex ? (codex.on ? 'good' : codex.problem ? '' : 'bad') : ''}>
            <b>Switched on in Ledung</b>
            {/* Offered only for a Codex that could run (self-check finding 3): never for one that isn't there. */}
            {!codex ? <span className="muted"> · checking…</span> : codex.on
              ? <span className="muted"> · yes</span>
              : codex.problem ? <span className="muted"> · off, after Codex is installed</span>
              : <div className="setup-help">
                  <p>Codex sessions are off until you switch them on. Its program then runs on this computer, signed in to your own OpenAI account and plan.</p>
                  <button className="small" onClick={() => void codexOn()}>Switch Codex on</button>
                </div>}
          </li>
        </ul>
        {check && (
          <p className={ready.length ? '' : 'muted'}>
            {ready.length ? `Ready: ${ready.map((id) => agentName(id)).join(' and ')}.` : 'Neither is ready yet: one of them, installed and signed in, is enough.'}
            {ready.length > 0 && !ready.includes('claude') && ' The Ledung Helper needs Claude Code for now, so the setup goes on with Ledung\'s own forms, one step at a time.'}
          </p>
        )}
        <div className="setup-actions">
          {ready.includes('claude')
            ? <button className="primary" disabled={starting} onClick={() => void go('claude')}>{starting ? 'Starting the helper…' : 'Start the Ledung Helper'}</button>
            : ready.length
              ? <button className="primary" disabled={starting} onClick={() => void go('forms')}>Set up with Ledung's forms</button>
              : <button className="primary" disabled={checking} aria-busy={checking} onClick={() => void look()}>{checking ? 'Checking…' : 'Check again'}</button>}
          {ready.length > 0 && <button className="small" disabled={checking} onClick={() => void look()}>{checking ? 'Checking…' : 'Check again'}</button>}
          {leave}
        </div>
      </div>
    </div>
  );
}

/** Steps whose thing Ledung can't see are the person's word: Done says it. */
const THEIR_WORD: SetupStepId[] = ['accounts', 'basics', 'sensitive', 'grant', 'phone'];

/**
 * The setup without the helper (issue #612): the same steps, each one of Ledung's own forms. Ledung keeps the steps as
 * with the helper: a step that names a thing (the name, the project, the notices) ticks itself once it is there; the rest
 * is the person's Done or Skip. Open leaves for the step's form; "Back to the setup" brings this page back.
 */
export function SetupFormsView({ helper, projects, run, onOpen }: { helper: HelperInfo; projects: ProjectInfo[]; run: Run; onOpen: (id: string) => void }) {
  const typing = usePlainTyping();
  const shortcuts = useShortcuts();
  const checkIn = useCheckIn();
  const [name, setName] = useState('');
  const v = helper.setup;
  if (v.phase !== 'forms') {
    return <div className="page-view"><div className="page-body"><p className="muted">No setup is under way. Settings → Ledung Helper runs it again.</p></div></div>;
  }
  const project = v.project ? projects.find((p) => p.name === v.project) : undefined;
  const mark = (step: SetupStepId, m: 'done' | 'skipped') => run(() => api.setupMark(step, m));
  const controls = (step: SetupStepId): ReactNode => {
    const s = SETUP_STEPS.find((x) => x.id === step)!;
    const form = myselfView(step, v.project);
    const done = THEIR_WORD.includes(step) && (step === 'accounts' || step === 'phone' || !!v.project);
    if (step === 'name') {
      return (
        <form className="helper-text" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void run(async () => { await api.setupName(name.trim()); setName(''); }); }}>
          <input {...typing} value={name} onChange={(e) => setName(e.target.value)} placeholder="What should Ledung call you?" aria-label="Your name" maxLength={40} autoFocus />
          <button className="small primary" type="submit" disabled={!name.trim()}>Save</button>
        </form>
      );
    }
    if (step === 'shortcuts' && shortcuts.view && !shortcuts.view.asked) return <ShortcutNotice run={run} />;
    if (step === 'checkin' && checkIn.view?.notice) return <CheckInNotice run={run} />;
    return (
      <div className="helper-step-controls">
        {form && <button className="small primary" onClick={() => { markBackToSetup(); onOpen(form); }}>{step === 'project' ? 'Add a project' : 'Open'}</button>}
        {done && <button className="small" onClick={() => void mark(step, 'done')}>Done</button>}
        {s.skippable && <button className="small" onClick={() => void mark(step, 'skipped')}>Skip</button>}
      </div>
    );
  };
  return (
    <div className="page-view">
      <header className="session-head"><div className="session-head-text"><h2>✦ Setting up Ledung</h2>
        <div className="muted">{stepLine(v)}</div></div></header>
      <div className="page-body setup-forms">
        <p className="muted">The Ledung Helper needs Claude Code for now, so each step is one of Ledung's own forms: open it, then mark the step done or skip it. A step Ledung can see for itself, such as your name or the project, ticks itself.</p>
        <ol className="helper-step-list setup-forms-list">
          {v.steps.map((s) => (
            <li key={s.id} className={`${s.state}${s.id === v.current ? ' current' : ''}`}>
              <span className="helper-step-state">{s.state === 'done' ? '✓' : s.state === 'skipped' ? '–' : s.id === v.current ? '●' : '○'}</span> {s.label}
              {s.id === v.current && <div className="setup-forms-step">{controls(s.id)}</div>}
            </li>
          ))}
        </ol>
        <div className="helper-steps-actions">
          {!v.current && (project
            ? <button className="small primary" onClick={() => void run(async () => { await api.setup('finish'); onOpen(project.managerId ?? `p:${project.name}`); })}>Open {project.name}</button>
            : <button className="small primary" onClick={() => void run(() => api.setup('finish'))}>Finish</button>)}
          <button className="link-button small-link" onClick={() => void run(() => api.setup('leave'))}>Leave setup</button>
        </div>
      </div>
    </div>
  );
}

/**
 * Over the helper's chat while it sets up: "Setting up · step N of M: <step>", the steps so far, Do it myself instead
 * (the plain form for that step) and, for a step that is the person's word, Done and Skip; at the end, the hand-over.
 */
export function HelperStepBar({ helper, projects, run, onOpen }: { helper: HelperInfo; projects: ProjectInfo[]; run: Run; onOpen: (id: string) => void }) {
  const v = helper.setup;
  const [open, setOpen] = useState(false);
  if (v.phase !== 'helper') return null;
  const step = v.current ? SETUP_STEPS.find((s) => s.id === v.current)! : null;
  const project = v.project ? projects.find((p) => p.name === v.project) : undefined;
  const myself = v.current ? myselfView(v.current, v.project) : null;
  const theirWord = THEIR_WORD;
  /** Done or Skip in the bar: Ledung marks it, and the helper hears it from the person, so it goes on. */
  const mark = (m: 'done' | 'skipped') => run(async () => {
    const at = step!;
    await api.setupMark(at.id, m);
    if (helper.sessionId) await api.send(helper.sessionId, `${at.label}: ${m === 'done' ? 'done' : 'skip it'}.`);
  });
  if (!v.current) {
    return (
      <div className="helper-steps done">
        <div className="helper-steps-line"><span className="helper-steps-mark">✦</span> Setup done</div>
        <div className="helper-steps-actions">
          {project
            ? <button className="small primary" onClick={() => void run(async () => { await api.setup('finish'); onOpen(project.managerId ?? `p:${project.name}`); })}>Say hello to {project.name}'s manager</button>
            : <button className="small primary" onClick={() => void run(() => api.setup('finish'))}>Finish</button>}
        </div>
      </div>
    );
  }
  return (
    <div className="helper-steps">
      <button className="helper-steps-line" aria-expanded={open} onClick={() => setOpen(!open)} title="Show the steps">
        <span className="helper-steps-mark">✦</span> <span className="helper-steps-text">{stepLine(v)}</span> <span className="helper-steps-caret">{open ? '▴' : '▾'}</span>
      </button>
      <div className="helper-progress" aria-hidden="true"><span style={{ width: `${Math.round(((v.index - 1) / v.total) * 100)}%` }} /></div>
      {open && (
        <ol className="helper-step-list">
          {v.steps.map((s) => (
            <li key={s.id} className={`${s.state}${s.id === v.current ? ' current' : ''}`}>
              <span className="helper-step-state">{s.state === 'done' ? '✓' : s.state === 'skipped' ? '–' : s.id === v.current ? '●' : '○'}</span> {s.label}
            </li>
          ))}
        </ol>
      )}
      <div className="helper-steps-actions">
        {/* The name has no form of its own: the step's card or the message box gives it, and the helper hears it. */}
        {myself && <button className="small" onClick={() => onOpen(myself)}>Do it myself instead</button>}
        {theirWord.includes(v.current) && (v.current === 'accounts' || v.current === 'phone' || v.project) && (
          <button className="small" onClick={() => void mark('done')}>Done</button>
        )}
        {step?.skippable && <button className="small" onClick={() => void mark('skipped')}>Skip</button>}
        <button className="link-button small-link" onClick={() => void run(() => api.setup('leave'))}>Leave setup</button>
      </div>
    </div>
  );
}

/** A card the helper showed in its chat. Its pick is sent as the person's message; once answered it is shown settled. */
export function HelperCardView({ card, answered, onSend, onOpen, projects, run }: {
  card: HelperCard; answered: boolean; onSend: (text: string) => void; onOpen: (id: string) => void; projects: ProjectInfo[]; run: Run;
}) {
  const typing = usePlainTyping();
  const [text, setText] = useState('');
  const [browsing, setBrowsing] = useState(false);
  // Answered on the first press: a double click or tap sends once (acceptance round 2, 19).
  const [sent, setSent] = useState(false);
  const done = answered || sent;
  const send = (t: string) => {
    if (done) return;
    setSent(true);
    onSend(t);
  };
  const box = useRef<HTMLDivElement>(null);
  // An opened folder browser is brought into view, again once its listing has come in (round 2, 17).
  useEffect(() => {
    if (!browsing) return;
    const timers = [0, 400, 1000].map((ms) => setTimeout(() => box.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }), ms));
    return () => timers.forEach(clearTimeout);
  }, [browsing]);
  const wrap = (inner: ReactNode, extra = '') => (
    <div ref={box} className={`helper-card ${card.kind}${done ? ' answered' : ''}${extra}`}>
      <div className="helper-card-title">{card.title}</div>
      {inner}
    </div>
  );
  switch (card.kind) {
    case 'choice':
      return wrap(
        <div className="helper-choices">
          {card.options.map((o) => (
            <button key={o.label} className="helper-choice" disabled={done} onClick={() => send(o.label)}>
              <span className="helper-choice-label">{o.label}</span>
              {o.hint && <span className="helper-choice-hint">{o.hint}</span>}
            </button>
          ))}
        </div>,
      );
    case 'text':
      return wrap(done ? null : (
        <form className="helper-text" onSubmit={(e) => { e.preventDefault(); if (text.trim()) send(text.trim()); }}>
          <input {...typing} value={text} onChange={(e) => setText(e.target.value)} placeholder={card.placeholder ?? ''} aria-label={card.title} maxLength={200} autoFocus />
          <button className="small primary" type="submit" disabled={!text.trim() || done}>Send</button>
        </form>
      ));
    case 'folder':
      return wrap(done ? null : browsing
        ? <FolderBrowser load={api.browse} reloadKey="helper" start={card.start} onPick={(p) => { setBrowsing(false); send(`Folder: ${p}`); }} pickLabel="Use this folder" />
        : <button className="small primary" onClick={() => setBrowsing(true)}>Choose a folder</button>);
    case 'link': {
      const view = helperLinkView(card.to, card.project ?? null, projects);
      return wrap(view ? <button className="small primary" onClick={() => { focusSettingNext(card.to); onOpen(view); }}>Open</button> : <p className="muted">That page isn't there.</p>);
    }
    case 'review':
      return wrap(<button className="small primary" onClick={() => onOpen(`q:${card.question}`)}>Open the review</button>);
    case 'restart':
      return wrap(<RestartNow run={run} />);
    case 'apply':
      return wrap(<ApplyInBrowser setting={card.setting} value={card.value} done={done} onApplied={(said) => send(said)} run={run} />);
  }
}

const MODELS = [
  { v: 'sonnet', label: 'Sonnet', hint: 'Strong for everyday work' },
  { v: 'opus', label: 'Opus', hint: 'Deepest; uses more of your plan' },
  { v: 'haiku', label: 'Haiku', hint: 'Quick and light' },
];
const EFFORTS = [
  { v: '', label: 'Default', hint: "Claude Code's own" },
  { v: 'medium', label: 'Medium', hint: 'Balanced' },
  { v: 'high', label: 'High', hint: 'Careful, for real work' },
  { v: 'max', label: 'Max', hint: 'Slowest, deepest' },
];
const MODES = [
  { v: 'default', label: 'Ask', hint: 'Every action that needs permission asks you' },
  { v: 'acceptEdits', label: 'Accept edits', hint: 'File edits go through; commands ask' },
  { v: 'auto', label: 'Auto', hint: 'Routine actions go through; the rest asks' },
  { v: 'plan', label: 'Plan', hint: 'Read-only: plans, changes nothing' },
];

/** One row of choices, one of them picked. */
function Pick({ label, options, value, onPick }: { label: string; options: { v: string; label: string; hint: string }[]; value: string; onPick: (v: string) => void }) {
  return (
    <div className="helper-pick" role="radiogroup" aria-label={label}>
      <div className="helper-pick-label">{label}</div>
      <div className="helper-choices">
        {options.map((o) => (
          <button key={o.v} role="radio" aria-checked={value === o.v} className={`helper-choice${value === o.v ? ' on' : ''}`} onClick={() => onPick(o.v)}>
            <span className="helper-choice-label">{o.label}</span><span className="helper-choice-hint">{o.hint}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * The setup step's own card (Simon's try-out, 2026-11-12): Ledung draws it, once, keyed by the step, under the helper's
 * latest message while the helper waits; the helper only says what the step is about. Every press is the person's own:
 * it marks what is their word and tells the helper in their message, so it goes on.
 */
export function SetupStepCard({ helper, run, onOpen }: { helper: HelperInfo; run: Run; onOpen: (id: string) => void }) {
  const typing = usePlainTyping();
  const shortcuts = useShortcuts();
  const checkIn = useCheckIn();
  const [text, setText] = useState('');
  const [mode, setMode] = useState<'none' | 'folder' | 'new' | 'own'>('none');
  const [github, setGithub] = useState(false);
  const [basics, setBasics] = useState({ model: 'sonnet', effort: '', mode: NEW_PROJECT_MODE as string, agent: '' });
  // The agents switched on (issue #598): the accounts card names each, and with more than one the basics card asks which
  // one the project's workers run on. Claude Code is always there.
  const agents = helper.agents?.length ? helper.agents : [{ id: 'claude', name: 'Claude Code', maker: 'Anthropic' }];
  const workerAgent = agents.find((a) => a.id === basics.agent) ?? agents[0]!;
  // Pressed once: the card waits for the helper (it is keyed by the step, so the next step's starts fresh); round 1, 14.
  const [pressed, setPressed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // A card that opens (the folder browser, a name field) is brought into view (acceptance round 1, check 17).
  useEffect(() => {
    if (mode === 'none') return;
    // Again once a folder listing has come in and grown the card.
    const timers = [0, 400, 1000].map((ms) => setTimeout(() => box.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }), ms));
    return () => timers.forEach(clearTimeout);
  }, [mode]);
  const v = helper.setup;
  const step = v.current;
  const sid = helper.sessionId;
  if (v.phase !== 'helper' || !step || !sid) return null;
  const project = v.project;
  const say = (words: string, mark?: 'done' | 'skipped') => run(async () => {
    if (pressed) return;
    setPressed(true);
    try {
      if (mark) await api.setupMark(step, mark);
      await api.send(sid, words);
      setText('');
      setMode('none');
    } catch (e) {
      setPressed(false);
      throw e;
    }
  });
  const button = (label: string, words: string, mark?: 'done' | 'skipped', primary = false) => (
    <button className={`small${primary ? ' primary' : ''}`} disabled={pressed} onClick={() => void say(words, mark)}>{label}</button>
  );
  const card = (title: string, inner: ReactNode) => (
    <div className="helper-card-row" ref={box}><div className={`helper-card step-card ${step}${pressed ? ' answered' : ''}`} data-step={step}><div className="helper-card-title">{title}</div>{inner}</div></div>
  );
  const textForm = (placeholder: string, max: number, send: (t: string) => void, label = 'Send') => (
    <form className="helper-text" onSubmit={(e) => { e.preventDefault(); if (text.trim()) send(text.trim()); }}>
      <input {...typing} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label={placeholder} maxLength={max} autoFocus />
      <button className="small primary" type="submit" disabled={!text.trim() || pressed}>{label}</button>
    </form>
  );
  switch (step) {
    case 'name':
      return card('Your name', textForm('What should Ledung call you?', 40, (name) => void run(async () => {
        if (pressed) return;
        setPressed(true);
        try {
          await api.setupName(name);
          await api.send(sid, `Call me ${name}.`);
          setText('');
        } catch (e) {
          setPressed(false);
          throw e;
        }
      }), 'Save'));
    case 'accounts':
      return card(agents.length > 1 ? 'Accounts' : 'Claude accounts', (
        <>
          {agents.length > 1 && <p className="muted">Each agent signs in with its own account: {agents.map((a) => `${a.name} (${a.maker})`).join(', ')}. You sign in yourself, on the Accounts page.</p>}
          <div className="helper-step-controls">
            {button(agents.length > 1 ? 'Fine as it is' : "This computer's own login is fine", agents.length > 1 ? 'The accounts are fine as they are.' : "This computer's own Claude login is fine.", 'done', true)}
            <button className="small" onClick={() => onOpen('settings:claude')}>Open Accounts</button>
            {button(agents.length > 1 ? 'I added and signed in' : 'I added an account', agents.length > 1 ? 'I added the accounts and signed in.' : 'I added an account.', 'done')}
          </div>
        </>
      ));
    case 'project':
      return card('Your first project', mode === 'folder'
        ? <FolderBrowser load={api.browse} reloadKey="helper-setup" onPick={(p) => void say(`Use the folder ${p} as my first project.`)} pickLabel="Use this folder" />
        : mode === 'new'
          ? (
            <>
              {textForm('Its name', 48, (name) => void say(`Create a new project called "${name}"${github ? ', with a private GitHub repository' : ', without a GitHub repository'}.`), 'Create')}
              <label className="toggle"><input type="checkbox" checked={github} onChange={(e) => setGithub(e.target.checked)} /> Also a private GitHub repository (needs the GitHub CLI signed in)</label>
            </>
          )
          : (
            <div className="helper-choices">
              <button className="helper-choice" onClick={() => setMode('folder')}><span className="helper-choice-label">An existing folder</span><span className="helper-choice-hint">A folder on this computer you already work in</span></button>
              <button className="helper-choice" onClick={() => { setText(''); setMode('new'); }}><span className="helper-choice-label">A new project</span><span className="helper-choice-hint">A new folder with git, optionally on GitHub</span></button>
            </div>
          ));
    case 'basics': {
      const picked = MODES.find((m) => m.v === basics.mode)!;
      return card(`Model, effort and mode for ${project ?? 'the project'}`, (
        <>
          <Pick label="Model" options={MODELS} value={basics.model} onPick={(m) => setBasics({ ...basics, model: m })} />
          <Pick label="Effort" options={EFFORTS} value={basics.effort} onPick={(e) => setBasics({ ...basics, effort: e })} />
          <Pick label="Permissions for new sessions" options={MODES} value={basics.mode} onPick={(m) => setBasics({ ...basics, mode: m })} />
          {agents.length > 1 && <Pick label="Its workers run on" options={agents.map((a) => ({ v: a.id, label: a.name, hint: a.id === 'claude' ? 'Its manager always does' : `${a.maker}'s agent` }))} value={workerAgent.id} onPick={(a) => setBasics({ ...basics, agent: a })} />}
          <div className="helper-step-controls">
            {button('Use these', `Set ${project} to ${MODELS.find((m) => m.v === basics.model)!.label}, ${basics.effort ? `${basics.effort} effort` : "Claude Code's default effort"}, and the ${picked.label} mode${workerAgent.id !== agents[0]!.id ? `, with its workers on ${workerAgent.name}` : ''}.`, undefined, true)}
          </div>
        </>
      ));
    }
    case 'sensitive':
      return card('What always goes to you', (
        <div className="helper-step-controls">
          {button("Keep Ledung's suggestions", 'Keep the suggested sensitive list.', 'done', true)}
          {project && <button className="small" onClick={() => onOpen(`ps:${project}/safety`)}>Show me the list</button>}
          {button('I want changes', 'I want to change the sensitive list.')}
        </div>
      ));
    case 'grant':
      return card(`What ${project ?? 'the project'}'s manager may decide alone`, mode === 'own'
        ? textForm('In your words, e.g. "merge PRs that passed review"', 300, (g) => void say(`Let the manager decide this on its own: ${g}`))
        : (
          <div className="helper-step-controls">
            {button('Nothing: ask me', 'The manager should ask me about everything.', 'done', true)}
            {button('Routine things', 'Let the manager decide routine things on its own: naming, formatting, and choosing between equal options.')}
            <button className="small" onClick={() => { setText(''); setMode('own'); }}>In my own words…</button>
          </div>
        ));
    case 'workflow':
      // Once proposed, the step's card opens the review: one card, never the proposal's buttons again (round 1, 6.2).
      if (helper.review) {
        return card('Review the workflow', (
          <div className="helper-step-controls">
            <button className="small primary" onClick={() => onOpen(`q:${helper.review}`)}>Open the review</button>
            <span className="muted">Accepted saves it into the project; Changes needed sends it back.</span>
          </div>
        ));
      }
      return card('A workflow', (
        <div className="helper-step-controls">
          {button('Propose a small first workflow', 'Propose a small first workflow for me to review.', undefined, true)}
          {button('Not now', 'Skip the workflow for now.', 'skipped')}
        </div>
      ));
    case 'shortcuts': {
      const sv = shortcuts.view;
      return card('Shortcuts and start at sign-in', !sv
        ? <div className="helper-step-controls"><p className="muted">Shortcuts are made from the page on the computer Ledung runs on.</p>{button('Skip', 'Skip the shortcuts.', 'skipped')}</div>
        : !sv.asked ? <ShortcutNotice run={run} /> : <div className="helper-step-controls"><p className="muted">{sv.places.some((p) => p.present) ? 'The shortcuts are there.' : 'No shortcuts.'}</p>{button('Continue', 'Done with the shortcuts.', undefined, true)}</div>);
    }
    case 'phone':
      return card('Your phone', (
        <div className="helper-step-controls">
          <button className="small" onClick={() => onOpen('settings:remote')}>Open Remote & devices</button>
          {button('Done', 'Done with the phone.', 'done')}
          {button('Not now', 'Skip the phone for now.', 'skipped', true)}
        </div>
      ));
    case 'checkin': {
      const cv = checkIn.view;
      return card('Anonymous usage count', cv?.notice ? <CheckInNotice run={run} /> : (
        <div className="helper-step-controls"><p className="muted">{cv ? statusLine(cv) : 'Answered.'}</p>{button('Continue', 'Done with the check-in.', undefined, true)}</div>
      ));
    }
  }
}

/** Ledung's own card after a setting that needs a restart was saved: the person's Restart Ledung. */
function RestartNow({ run }: { run: Run }) {
  const [asked, setAsked] = useState(false);
  return asked
    ? <p className="muted">Restarting… the page comes back by itself.</p>
    : <button className="small primary" onClick={() => void run(async () => { setAsked(true); await api.restart(); })}>Restart Ledung</button>;
}

const THEME_WORDS: Record<string, string> = { dark: 'dark', light: 'light' };

/**
 * A setting kept in this browser (docs/steps/ledung-helper.md, "Every setting"): the person's press sets it here, as
 * Settings → Look & feel or Update & restart would, and tells the helper it is done.
 */
function ApplyInBrowser({ setting, value, done, onApplied, run }: { setting: string; value: string | boolean | number; done: boolean; onApplied: (said: string) => void; run: Run }) {
  const [, setCompact] = useCompactSidebar();
  const [, setDot] = useStatusDot();
  const [, setArchived] = useArchivedLink();
  const [, setAutocorrect] = useAutocorrect();
  const shortcuts = useShortcuts();
  const on = value === true || value === 'on' || value === 'true';
  const label = setting === 'theme' ? `Use ${THEME_WORDS[String(value)] ?? String(value)} appearance`
    : setting === 'compactSidebar' ? `Compact sidebar: step ${Number(value)}`
    : setting === 'shortcuts' ? (value === 'remove' ? 'Remove the shortcuts' : 'Add the shortcuts')
    : `${on ? 'Switch on' : 'Switch off'} ${({ autocorrect: 'autocorrect', statusDot: 'the status dot', archivedLink: '"Archived" in the sidebar', signInStart: 'start at sign-in' } as Record<string, string>)[setting] ?? setting}`;
  const apply = () => run(async () => {
    if (setting === 'theme' && (value === 'dark' || value === 'light')) {
      saveTheme(localStorage, value);
      applyTheme(document.documentElement, value);
    } else if (setting === 'compactSidebar') setCompact(Math.max(1, Math.min(4, Number(value))) as never);
    else if (setting === 'statusDot') setDot(on);
    else if (setting === 'archivedLink') setArchived(on);
    else if (setting === 'autocorrect') setAutocorrect(on);
    else if (setting === 'shortcuts') await shortcuts.act(value === 'remove' ? 'remove' : 'add');
    else if (setting === 'signInStart') await shortcuts.act(on ? 'sign-in-on' : 'sign-in-off');
    else throw new Error(`"${setting}" is not a setting this card can set.`);
    onApplied(`Done: ${label.toLowerCase()}.`);
  });
  return <button className="small primary" disabled={done} onClick={() => void apply()}>{label}</button>;
}

/** Settings → Ledung → Ledung Helper: open it, run the setup again, and its model. */
export function HelperSettings({ helper, run, onOpen }: { helper: HelperInfo | null; run: Run; onOpen: (id: string) => void }) {
  if (!helper) return null;
  const go = async (action: () => Promise<HelperInfo>) => {
    const info = await action();
    // Without Claude Code the setup runs again as the page's forms (issue #612).
    if (info.setup.phase === 'forms') onOpen('setup');
    else if (info.sessionId) onOpen(info.sessionId);
  };
  return (
    <>
      <section>
        <h3>Ledung Helper</h3>
        <p className="muted">Ledung's own assistant: it answers questions about Ledung and does Ledung things for you, such as "create a new project called Atlas" or "switch Atlas to Sonnet". It changes Ledung's settings only, always with your approval where something opens up, and never touches a locked project.</p>
        <div className="restart-confirm">
          <button className="small primary" onClick={() => void run(() => go(() => api.openHelper()))}>Ask the Ledung Helper</button>
          <button className="small" onClick={() => void run(() => go(() => api.setup('again')))}>Run setup again</button>
        </div>
      </section>
      <section>
        <h3>Its model</h3>
        <div className="seg" role="radiogroup" aria-label="The helper's model">
          {(['sonnet', 'haiku', 'opus'] as const).map((m) => (
            <button key={m} role="radio" aria-checked={helper.model === m} className={`small${helper.model === m ? ' primary' : ''}`} onClick={() => void run(() => api.setHelperModel(m))}>
              {m === 'sonnet' ? 'Sonnet' : m === 'haiku' ? 'Haiku' : 'Opus'}
            </button>
          ))}
        </div>
        <p className="muted">Sonnet by default: quick and capable enough for settings. From its next start or resume.</p>
      </section>
    </>
  );
}

