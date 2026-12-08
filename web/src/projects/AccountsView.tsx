// Claude accounts (projects and accounts, P3): the accounts Ledung knows, how each is signed in (never an email:
// Claude Code reports the computer's own login's for every account, issue #378),
// which projects use it, the accounts for chats and new projects (issue #283), and adding one. Each is a
// sign-in folder the user signs in to with Claude Code's own /login, and only the sign-in: conversations, skills
// and settings are shared by every session whatever its account. Ledung takes no tokens (issue #342): a long-lived
// token goes in through a command the user runs in their own terminal, and the page only shows that command (#85).
import { Fragment, useState } from 'react';
import type { AccountChoices, AccountInfoView, DefaultAccountView, ProjectInfo, SignInCommands } from '../../../src/shared/protocol.ts';
import { api } from '../api.ts';
import { SetupText } from '../components/SetupText.tsx';
import { stepsText } from '../../../src/shared/setup-steps.ts';
import { usePlainTyping } from '../usePlainTyping.ts';
import { signedInWith } from './signedInWith.ts';

type Run = (action: () => Promise<unknown>) => Promise<void>;
export type DefaultIdentity = DefaultAccountView | null;

/** What its own sign-in check says: how it is signed in, and its plan when Claude Code names one. */
function SignedIn({ a }: { a: { signInKind?: AccountInfoView['signInKind']; plan?: string | null } | null }) {
  return <>{signedInWith(a?.signInKind)}{a?.signInKind && a.plan ? <div className="muted">plan: {a.plan}</div> : null}</>;
}

/**
 * "Open a terminal for me" (#550), with what came of the click beside it: which terminal opened, or why none did.
 * Its own feedback rather than the page's error banner, so the person sees it where they clicked.
 */
export function OpenTerminalButton({ account, disabled, title }: { account: string; disabled?: boolean; title?: string }) {
  const [state, setState] = useState<{ busy: true } | { opened: string; note?: string } | { error: string } | null>(null);
  const open = async () => {
    setState({ busy: true });
    try {
      const { opened, note } = await api.openSignInTerminal(account);
      setState({ opened, note });
    } catch (e) {
      setState({ error: (e as Error).message });
    }
  };
  return (
    <>
      <button className="small" disabled={disabled || (!!state && 'busy' in state)} title={title ?? 'Does steps 1 and 2 for you: opens a terminal in the folder and starts Claude Code'}
        onClick={() => void open()}>{state && 'busy' in state ? 'Opening a terminal…' : 'Open a terminal for me'}</button>
      {state && 'opened' in state && <span role="status"> Opened {state.opened} in the folder, with Claude Code started: carry on from step 3.{state.note && <span className="muted"> {state.note}</span>}</span>}
      {state && 'error' in state && <span role="alert" className="error"> {state.error}</span>}
    </>
  );
}

/**
 * Signing in with /login (#550), as numbered steps (Simon's review, question #2999): the commands that go to the folder
 * and start Claude Code by its full path, each on a line of its own, with "Open a terminal for me" next to step 1 where
 * Ledung opens one (macOS, Windows) and the page is on that computer's screen; or, when there is no Claude Code a
 * terminal should start (none, or only the desktop app's own copy), how to install it.
 */
export function LoginCommand({ account, steps, commands, here }: { account: string; steps: string | null | undefined; commands: SignInCommands | null; here: boolean }) {
  if (!steps) return commands?.installHelp ? <div className="muted"><SetupText text={commands.installHelp} /></div> : null;
  const button = commands?.openTerminal
    ? <>
        <OpenTerminalButton account={account} disabled={!here} title={here ? 'Does steps 1 and 2 for you: opens a terminal in the folder and starts Claude Code' : 'Only on the computer Ledung runs on'} />
        {!here && <span className="muted"> from the computer Ledung runs on</span>}
      </>
    : undefined;
  return (
    <>
      <p className="muted">With Claude Code's own /login, in a terminal on this computer:</p>
      <SetupText text={steps} first={button} />
    </>
  );
}

/** Putting in a long-lived token (#85), as numbered steps. */
function TokenCommand({ steps }: { steps: string }) {
  return (
    <>
      <p className="muted">Or with a long-lived token, in your own terminal on this computer:</p>
      <SetupText text={steps} />
    </>
  );
}

/** Signing an added account in inside a container (#342), as numbered steps (#550): the container's name is the person's to put in. */
function containerSteps(name: string, containerDir: string | null | undefined): string {
  const dir = (containerDir ?? `~/.ledung-accounts/${name}`).replace(/^~\//, '$HOME/');
  return stepsText('For a project in a container, sign in inside the container instead:', [
    { text: "On this computer, start Claude Code in the container on this account (put your container's name in place of <container>):", command: `docker exec -it <container> sh -c 'CLAUDE_SECURESTORAGE_CONFIG_DIR=${dir} exec claude'` },
    { text: 'If Claude Code asks whether to trust the folder, choose Yes.' },
    { text: 'In Claude Code, type:', command: '/login' },
    { text: 'Finish signing in with the browser that opens, then press Check again.' },
  ]);
}

export function AccountsSettings(props: { accounts: AccountInfoView[]; choices: AccountChoices; defaultIdentity: DefaultIdentity; configFileProblems: string[]; projects: ProjectInfo[]; run: Run; remote?: boolean; signInCommands?: SignInCommands | null; onThisComputer?: boolean }) {
  const typing = usePlainTyping();
  const [name, setName] = useState('');
  const [containerDir, setContainerDir] = useState('');
  const [added, setAdded] = useState<AccountInfoView | null>(null);
  const usedBy = (account: string | null) => [...props.projects.filter((p) => p.account === account).map((p) => p.name), ...(props.choices.chats === account ? ['chats'] : [])].join(', ') || 'no project';
  const choice = (which: keyof AccountChoices) => (
    <select value={props.choices[which] ?? ''} onChange={(e) => void props.run(() => api.setAccountChoices({ [which]: e.target.value || null }))}>
      <option value="">default: this computer's own login</option>
      {props.accounts.map((a) => <option key={a.name} value={a.name}>{a.name}</option>)}
    </select>
  );

  return (
    <section>
      <h3>Accounts</h3>
      <p className="muted">Each project uses one account, for its manager and all its sessions; chats use the one chosen below. Ledung never moves work between accounts. Accounts can also be listed under <span className="mono">claudeAccounts</span> in the config file (see ledung.config.example.json).</p>
      {props.configFileProblems.map((p) => <div key={p} className="banner">{p}</div>)}
      <div>
        <table className="plain accounts-table">
          <thead><tr><th>Account</th><th>Signed in</th><th>Used by</th><th /></tr></thead>
          <tbody>
            <tr>
              <td><strong>default</strong><div className="muted">this computer's own Claude Code login</div></td>
              <td data-label="Sign-in"><SignedIn a={props.defaultIdentity} /></td>
              <td data-label="Used by">{usedBy(null)}</td>
              <td />
            </tr>
            {props.signInCommands && (
              <tr>
                <td colSpan={4}>
                  <details>
                    <summary className="muted">Sign in, or change how it is signed in</summary>
                    <LoginCommand account="default" steps={props.signInCommands.defaultSteps} commands={props.signInCommands} here={!!props.onThisComputer} />
                  </details>
                </td>
              </tr>
            )}
            {props.accounts.map((a) => (
              <Fragment key={a.name}>
              <tr>
                <td>
                  <strong>{a.name}</strong>
                  {a.whatItIsFor && <div>{a.whatItIsFor}</div>}
                  {a.inConfigFile && <div className="muted">set in the config file: to remove it for good, take it out there too, or it comes back at the next start</div>}
                  <div className="muted">sign-in folder <span className="mono">{a.configDir}</span></div>
                  <div className="muted">in containers <span className="mono">{a.containerDir ?? `~/.ledung-accounts/${a.name}`}</span></div>
                </td>
                <td data-label="Sign-in"><SignedIn a={a} /></td>
                <td data-label="Used by">{usedBy(a.name)}</td>
                <td className="account-actions">
                  {/* Opens Finder or Explorer on the computer Ledung runs on, so not from a phone (issue #414). */}
                  <button className="small" disabled={props.remote} title={props.remote ? 'Only on the computer Ledung runs on' : `Show ${a.configDir}`}
                    onClick={() => void props.run(() => api.openAccountFolder(a.name))}>Open folder</button>
                  <button className="small" onClick={() => void props.run(() => api.removeAccount(a.name))}>Remove</button>
                </td>
              </tr>
              <tr>
                <td colSpan={4}>
                  <details>
                    <summary className="muted">Sign in, or change how it is signed in</summary>
                    <LoginCommand account={a.name} steps={a.loginSteps} commands={props.signInCommands ?? null} here={!!props.onThisComputer} />
                    {a.tokenSteps && <TokenCommand steps={a.tokenSteps} />}
                    {a.tokenSteps && <p className="muted">Either one replaces the sign-in that is there. For a project in a container, sign in inside the container with /login.</p>}
                  </details>
                </td>
              </tr>
              </Fragment>
            ))}
          </tbody>
        </table>
        <p>
          <button className="small" onClick={() => void props.run(() => api.checkSignIn())}>Check again</button>
          {' '}<span className="muted">after signing in from a terminal, to see it here</span>
        </p>

        <div className="form">
          <label>Account for chats <span className="muted">(New chat starts on it unless you choose another there; running chats on it switch to a new one when their turn ends)</span>
            {choice('chats')}
          </label>
          <label>Account for new projects <span className="muted">(chosen for you in Add project)</span>
            {choice('newProjects')}
          </label>
        </div>

        <h4>Add an account</h4>
        <div className="form">
          <label>Name <span className="muted">(e.g. personal, work)</span>
            <input {...typing} value={name} onChange={(e) => setName(e.target.value)} maxLength={32} />
          </label>
          <label>Sign-in folder in containers <span className="muted">(optional; default ~/.ledung-accounts/&lt;name&gt; in the container user's home, or a mounted folder so the sign-in survives a rebuild)</span>
            <input {...typing} value={containerDir} onChange={(e) => setContainerDir(e.target.value)} className="mono" placeholder="~/.ledung-accounts/name" />
          </label>
          <p className="muted">
            Ledung makes a folder for this account's Claude Code sign-in, and only that: conversations, memory, skills and settings stay the same for every account, so moving a project to another account changes only whose plan and limits it uses.
            After adding it, sign in once with Claude Code's own <span className="mono">/login</span> as shown (for a container project,
            inside the container), or put in a long-lived token with the command shown. Ledung never sees or keeps a sign-in token.
          </p>
          <button
            className="primary"
            disabled={!name.trim()}
            onClick={() => void props.run(async () => {
              setAdded(await api.addAccount({ name: name.trim(), ...(containerDir.trim() ? { containerDir: containerDir.trim() } : {}) }));
              setContainerDir('');
              setName('');
            })}
          >Add account</button>
        </div>
        {added && (
          <div className="banner">
            Added <strong>{added.name}</strong>. Choose it in a project's settings (⚙ next to the project), or above for chats and new projects.
            {' '}Now sign in once, with this account.
            <LoginCommand account={added.name} steps={added.loginSteps ?? props.accounts.find((a) => a.name === added.name)?.loginSteps} commands={props.signInCommands ?? null} here={!!props.onThisComputer} />
            <SetupText text={containerSteps(added.name, added.containerDir)} />
            {added.tokenSteps && <TokenCommand steps={added.tokenSteps} />}
          </div>
        )}
      </div>
    </section>
  );
}
