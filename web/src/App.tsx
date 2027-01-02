import { conversationId } from '../../src/shared/protocol.ts';
import { Component, Fragment, lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { trackerToolsWaiting } from '../../src/shared/signature.ts';
import { managerConversationGone, MANAGER_GONE_WORDS } from '../../src/shared/conversation-gone.ts';
import { CHATS, CODEX_ACCOUNT, HELPER, PERMISSION_MODES, PRIORITIES, projectLabel, type CodexStatus, type ProviderId, type AccountInfoView, type AwayInfo, type BoardStatus, type ChatsInfo, type GitHubBudget, type CompactingInfo, type MachineInfo, type McpServerInfo, type PermissionMode, type Priority, type ProjectInfo, type QuestionInfo, type RemoteControlInfo, type SessionInfo } from '../../src/shared/protocol.ts';
import { AddProjectView, ProjectSettingsView, ProjectStartView } from './projects/ProjectViews.tsx';
import { ChatsSettingsView, NewChatView } from './chats/ChatViews.tsx';
import { HelperCardView, HelperStepBar, SetupFormsView, SetupScreens, SetupStepCard } from './helper/HelperViews.tsx';
import type { HelperCard } from '../../src/shared/helper-cards.ts';
import { helperHasSpoken } from './helper/cardOrder.ts';
import { backToSetupMarked, clearBackToSetup, helperToolWords, markBackToSetup } from './helper/helperNav.ts';
import { api } from './api.ts';
import { useQuestionRefs } from './useQuestionRefs.ts';
import { QuestionRefsContext } from './questionRef.ts';
import { OpenTerminalButton } from './projects/AccountsView.tsx';
import { dataUrl, imageFiles, MAX_CHAT_IMAGES, prepareImage, SECRETS_HINT } from './chatImages.ts';
import { MessageList, formatTime } from './components/MessageList.tsx';
import { WorkingIndicator } from './components/WorkingIndicator.tsx';
import { RefusedCallsList, RefusedCallsMark } from './components/RefusedCalls.tsx';
import { SailingShip, shipMode } from './components/SailingShip.tsx';
import { indexSessions, REMOVED_PROJECTS, sidebarTree, type Row, type SessionIndex } from './sessionTree.ts';
import { useNow } from './clock.ts';
import { accountName, composerClosed, reasonParts, switchState, switchTooltip } from './accountSwitch.ts';
import { FileViewer } from './components/FileViewer.tsx';
import { FilesPane, type PaneTab } from './components/FilesPane.tsx';
import { browserBridge } from './desktopBrowser.ts';
import { framedBridge, followLinkedBrowser } from './linkedBrowser.ts';
import { BrowserFollow } from './browserFollow.ts';
import type { PaneFolderKey } from '../../src/shared/files-pane.ts';
import { BannerFold } from './components/BannerFold.tsx';
import { WaitingView, waitingCount } from './components/WaitingView.tsx';
import { PRODUCT_NAME, pageTitle } from './pageTitle.ts';
import { ArchivedView } from './components/ArchivedView.tsx';
import { AwayBanner, AwayMarker, AwayPanel } from './components/AwayPanel.tsx';
import { awayBannerShown } from './awayBanner.ts';
import { SettingsView } from './components/SettingsView.tsx';
import { SettingsFrame, type UpdateState } from './components/SettingsFrame.tsx';
import { heldFolderText } from './heldFolder.ts';
import { bannerView, tabGroupView, tabOf, tabView } from './settingsGroups.ts';
import { ClaudeUpdateButton, ClaudeUpdateResult, LookedList } from './components/ClaudeCodeSettings.tsx';
import { BannerSteps } from './components/SetupText.tsx';
import { firstLine } from '../../src/shared/setup-steps.ts';
import { CheckAgain } from './components/CheckAgain.tsx';
import { usageStopLine } from './components/UsageStopsSettings.tsx';
import { BoardChip } from './components/BoardViews.tsx';
import { MacroChips } from './components/MacroChips.tsx';
import { fillMacro, keyOf, macroAction, macrosFor, type Macro } from '../../src/shared/macros.ts';
import { BoardListView, BoardThreadPage } from './components/BoardView.tsx';
import { OutboxView } from './components/OutboxView.tsx';
import { boardChip, connectionMark } from './boardMarks.ts';
import { parseThreadOpenId, threadFromHash, threadHash, threadOpenId } from './boardView.ts';
import { Named, sessionColour } from './components/ProjectName.tsx';
import { NameEditor } from './components/NameEditor.tsx';
import { siblingOrder } from './sidebarOrder.ts';
import { useSidebarDrag } from './sidebarDrag.ts';
import { agentsOn, otherAgents } from './agentsOn.ts';
import { EFFORT_LABEL, effortChoices, effortShown, groupActions, isReplacedManager, modelChoices, opensMenu, projectEffort, sessionActions } from './sidebarMenu.ts';
import { RowMenu, type MenuEntry } from './components/RowMenu.tsx';
import { copyText } from './components/Markdown.tsx';
import { settingsOf, toApi } from './projects/projectSettings.ts';
import { foldRows, readFolded, readFoldedSessions, toggleFolded, writeFolded, writeFoldedSessions, type FoldedRow, type Hidden } from './sidebarFold.ts';
import { conversationFromHash, conversationHash, conversationOf, messageFromHash, messageHash, type CameFrom } from './conversation.ts';


/** Whether a session belongs to a sidebar group: its project, Chats (issue #211), or "Removed projects". */
function inGroup(s: SessionInfo, group: string, known: Set<string>): boolean {
  return group === REMOVED_PROJECTS ? !known.has(s.project) && s.project !== CHATS && s.project !== HELPER : s.project === group;
}

import { projectAccountShown, stripAccount } from './limitAccount.ts';
import { githubBudgetClass, githubBudgetLine, githubBudgetsShown } from './githubBudget.ts';
import { escapeLeaves, isSettingsView, leaveSettings, stepsInto, type SettingsSteps } from './settingsNav.ts';
import { deskStepsInto, isDeskView, leaveShots } from './deskNav.ts';
import { backToList, deskFallback, phoneClass, type ListSteps } from './phonePane.ts';
import { NARROW_QUERY } from './sidebarSize.ts';
import { useDraft } from './useDraft.ts';
import { giveBack } from './drafts.ts';
import { putLine, takeLine, type SpotBox } from './spots.ts';
import { readDraft, writeDraft } from './drafts.ts';
import { dropProblem, dropToken, insertAt, splitDropped } from './drops.ts';
import { useStableCallback } from './useStableCallback.ts';
import { canInterrupt, escapeClosesMenu, isSearchKey, isToolCallsKey, MCP_STATUS_LABEL, SEARCH_KEY, sessionControls, showsMcp, TOOL_CALLS_KEY } from './sessionMenu.ts';
import { ChatSearch } from './components/ChatSearch.tsx';
import type { SearchHit } from '../../src/shared/message-text.ts';
import { formatTokens, LimitMeters, pct, prLabel } from './usage/charts.tsx';
import { contextShare } from './usage/SessionsTab.tsx';
import { SessionUsagePanel } from './usage/SessionUsage.tsx';
import { UsageView } from './usage/UsageView.tsx';
import type { Overview } from '../../src/shared/protocol.ts';
import type { HelperInfo } from '../../src/shared/setup.ts';
import type { FlowRun } from '../../src/shared/flow-run.ts';
import { workflowButton } from './flowRuns.ts';
import { bangAsk, bangCommand, bangHint } from '../../src/shared/bang.ts';
import { SidebarResizer } from './components/SidebarResizer.tsx';
import { useComposerHeight } from './components/ComposerResizer.tsx';
import { nameTint, withChatsColour } from './nameTint.ts';
import { LockdownFrame } from './components/LockdownFrame.tsx';
import { frameLevel, LOCK_HINT } from './lockdownFrame.ts';
import { useLedung, type Connection } from './useLedung.ts';
import { statusLabel, statusLook } from './sessionStatus.ts';
import { useNotifications } from './useNotifications.ts';
import { followFramingApp, isMacLike, newWindowTitle, openNewWindow, type NewWindowHost } from './newWindow.ts';
import { desktopRestart, RESTART_LINE, type DesktopUpdateHost } from './desktopUpdate.ts';
import { formatBytes, formatCores, MachinePanel, PRIORITY_LABEL } from './usage/MachinePanel.tsx';
import { usePlainTyping } from './usePlainTyping.ts';
import { coarsePointer } from './coarsePointer.ts';
import { enterSends } from './phoneKeyboard.ts';
import { useStatusDot } from './useStatusDot.ts';
import { rowStatus } from './statusDot.ts';
import { useCompactSidebar } from './useCompactSidebar.ts';
import { compactRows, rowTooltip } from './compactSidebar.ts';
import { useArchivedLink } from './useArchivedLink.ts';
import { showsArchivedLink } from './archivedLink.ts';
import { fetchesArchived } from '../../src/shared/hello-sessions.ts';
import { computerFrame, computerStyle, frameAnswer, inFrame, shownComputerOf } from './computerFrame.ts';
import { ComputerFrames, ComputerTabs } from './components/ComputerTabs.tsx';
import { useComputerLink } from './useComputerLink.ts';
import { setDesktopHere, useInstallApp } from './useInstallApp.ts';
import { InstallNotice } from './components/InstallApp.tsx';
import { ShortcutNotice } from './components/Shortcuts.tsx';
import { CheckInNotice } from './components/CheckIn.tsx';
import { caretPoint, MaskedSecret, SecretChips, SecretEditor, SelectionKey, SessionSecretsMenu } from './components/SecretLock.tsx';
import { chipsFor, insertToken, lockInDraft, lockRange, renameToken } from './secretLock.ts';
import { useSessionSecrets } from './useSessionSecrets.ts';
import { suggestSecretName } from '../../src/shared/secrets.ts';
import { errorText, isStalePageError } from './pageError.ts';
import { guardFor, heldRecently, noteHeld, setLeaveGuard, workflowFromHash, workflowHash } from './flowNav.ts';
import { asideCount, badgeTitle, type WaitingFocus } from './waitingFocus.ts';
import { agentById, agentCan, agentName, DEFAULT_AGENT, isDefaultAgent } from '../../src/shared/agents.ts';
import { accountChip, agentChip, assistantName, composerTo } from './sessionAgent.ts';
import { profileChip } from './profileChip.ts';

/** Shown in a frame on another computer's page (issue #241): fixed for the page's life. */
const IN_FRAME = inFrame();
// The page that frames this one asks whether it is paired (issue #286): this page runs only for a paired device, so
// it says yes; listening from the start, before the frame's load event that the question follows.
if (IN_FRAME) {
  window.addEventListener('message', (e) => {
    const answer = frameAnswer(e.data, e.source === window.parent);
    if (answer) window.parent.postMessage(answer, e.origin);
  });
}
// New window in a linked computer's tab (#454): the page around this one opens it, where that page is the app's.
if (IN_FRAME) followFramingApp();

const MODE_LABEL: Record<PermissionMode, string> = {
  default: 'Ask',
  acceptEdits: 'Accept edits',
  auto: 'Auto',
  plan: 'Plan',
};

const MODE_HINT: Record<PermissionMode, string> = {
  default: 'Every action that needs permission asks you.',
  acceptEdits: 'File edits go through; commands still ask you.',
  auto: 'Routine actions are approved automatically; you are asked about the rest.',
  plan: 'Read-only: Claude plans but changes nothing.',
};

/**
 * What the main area shows: a session (its id), a view ("waiting", "usage", "overview" for Usage → Sessions, issue #400, "settings",
 * "add", "accounts", "board", "chat" for New chat, "chats" for the chats' settings), a board thread ("bt:<repo>#<id>"), a
 * project whose manager hasn't started ("p:<name>"), a project's tab in Settings ("ps:<name>", a group of it
 * "ps:<name>/<group>", issue #366), its archived sessions ("a:<name>"), a question in Waiting for you ("q:<number>"), a
 * group of Settings' Ledung tab ("settings:<group>", issue #365) or of the Chats tab ("chats:<group>", #366). "accounts"
 * is the old Accounts page, now in Settings → Claude & usage.
 */
const VIEWS = ['waiting', 'usage', 'overview', 'board', 'outbox', 'settings', 'add', 'accounts', 'chat', 'chats', 'setup'];

const isSessionId = (id: string | null) => !!id && !VIEWS.includes(id) && !id.includes(':');

// The workflow page draws with React Flow (issue #310): loaded when first opened, so the page everyone loads stays as small.
const WorkflowView = lazy(() => import('./components/WorkflowView.tsx').then((m) => ({ default: m.WorkflowView })));
// The Workflow pane beside a chat (2026-11-04) draws with it too.
const WorkflowPane = lazy(() => import('./components/WorkflowPane.tsx').then((m) => ({ default: m.WorkflowPane })));

/**
 * A page loaded on demand that fails to load: a page left open across Restart Ledung asks for a part the new release
 * doesn't have. Without this the whole page would go blank (review of #310, finding 4). An error while drawing it is
 * said as that, with its words, and logged (#447: a layout error was read as a stale page).
 */
class LoadFailed extends Component<{ children: ReactNode }, { failed: boolean; error: unknown }> {
  state = { failed: false, error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }
  componentDidCatch(error: unknown, info: { componentStack?: string | null }) {
    console.error('Ledung: this page failed.', error, info.componentStack ?? '');
  }
  render() {
    if (!this.state.failed) return this.props.children;
    const stale = isStalePageError(this.state.error);
    return (
      <div className="page-view"><div className="page-body">
        <p>{stale ? "This page couldn't be loaded; Ledung may have been updated since this page was opened." : 'This page ran into an error while showing it, so reloading may not help: the details below say what went wrong.'}</p>
        <button className="primary" onClick={() => location.reload()}>Reload</button>
        <details className="page-error-details" open={!stale}>
          <summary>Details</summary>
          <pre className="mono">{errorText(this.state.error)}</pre>
        </details>
      </div></div>
    );
  }
}

function viewFromHash(): string | null {
  const question = location.hash.match(/^#\/waiting\/q\/(\d+)$/);
  if (question) return `q:${question[1]}`;
  const thread = threadFromHash(location.hash);
  if (thread) return threadOpenId(thread.repo, thread.id);
  const view = location.hash.match(/^#\/(waiting|usage|overview|board|outbox|settings|add|accounts|chat|chats|setup)$/);
  if (view) return view[1]!;
  const group = location.hash.match(/^#\/(settings|chats)\/([a-z]+)$/);
  if (group) return `${group[1]}:${group[2]}`;
  // A workflow page, with the flow it shows after its project's name (#447): the page is the project's either way.
  const workflow = workflowFromHash(location.hash);
  if (workflow) return `wf:${workflow.project}`;
  try {
    const projectGroup = location.hash.match(/^#\/ps\/([^/]+)\/([a-z]+)$/);
    if (projectGroup) return `ps:${decodeURIComponent(projectGroup[1]!)}/${projectGroup[2]}`;
    const project = location.hash.match(/^#\/(p|ps|a)\/(.+)$/);
    if (project) return `${project[1]}:${decodeURIComponent(project[2]!)}`;
  } catch {
    // A malformed escape in a typed address: no page, rather than a blank one.
    return null;
  }
  return (conversationFromHash(location.hash) ?? messageFromHash(location.hash))?.sessionId ?? null;
}

function hashFor(id: string | null): string {
  if (!id) return '';
  if (VIEWS.includes(id)) return `#/${id}`;
  const thread = parseThreadOpenId(id);
  if (thread) return threadHash(thread.repo, thread.id);
  if (id.startsWith('q:')) return `#/waiting/q/${id.slice(2)}`;
  if (id.startsWith('settings:')) return `#/settings/${id.slice('settings:'.length)}`;
  if (id.startsWith('chats:')) return `#/chats/${id.slice('chats:'.length)}`;
  const tab = tabView(id);
  if (tab?.project != null && tab.group) return `#/ps/${encodeURIComponent(tab.project)}/${tab.group}`;
  const project = id.match(/^(p|ps|a|wf):(.+)$/);
  if (project) return `#/${project[1]}/${encodeURIComponent(project[2]!)}`;
  return `#/s/${id}`;
}

/** How many steps into Waiting for you this history entry is (0 outside), so its Close can go back past all of them (issue #59). */
const deskState = () => (history.state ?? {}) as { ledungDesk?: number; ledungDeskRoot?: boolean; ledungFrom?: CameFrom };
const deskDepth = (): number => Number(deskState().ledungDesk ?? 0);
/** The view was entered with no view of Ledung's before it (a reload, a bookmark, a typed address): Close can't go back to one. */
const deskRoot = (): boolean => deskState().ledungDeskRoot === true;
/** An entry Ledung didn't make (the first load or a typed hash) that shows Waiting for you starts its own chain. */
function markDeskRoot(id: string | null) {
  if (isDeskView(id) && deskState().ledungDesk === undefined) history.replaceState({ ...deskState(), ledungDesk: 0, ledungDeskRoot: true }, '');
}

/** How many steps into Settings this history entry is, so Escape and the ⚙ can go back past all of them (issue #78). */
function settingsSteps(): SettingsSteps {
  const state = (history.state ?? {}) as { ledungSettings?: number; ledungSettingsRoot?: boolean };
  return { depth: Number(state.ledungSettings ?? 0), root: state.ledungSettingsRoot === true };
}
/** Settings entered with no screen of Ledung's before it (a reload, a bookmark, a typed address): leaving goes to the start page. */
function markSettingsRoot(id: string | null) {
  if (isSettingsView(id) && (history.state ?? {}).ledungSettings === undefined) history.replaceState({ ...(history.state ?? {}), ledungSettings: 1, ledungSettingsRoot: true }, '');
}

const SIDEBAR_KEY = 'ledung.waitingSidebar';

function readTechnical(sessionId: string): boolean {
  try {
    return localStorage.getItem(`ledung.technical.${sessionId}`) === '1';
  } catch {
    return false;
  }
}

export function App() {
  const [openId, setOpenId] = useState<string | null>(viewFromHash());
  // The whole address, so moving between a conversation and the same conversation at a question renders too.
  const [hash, setHash] = useState(location.hash);
  const ledung = useLedung(isSessionId(openId) ? openId : null);
  // Ledung was updated and the desktop app this page is in runs the old code (#408): it restarts once no window is in
  // sight, asked again at each hello while the core still says so; the banner's Restart window does it now.
  const desktopUpdate = useMemo(() => desktopRestart(window as unknown as DesktopUpdateHost, ledung.desktopApp), [ledung.desktopApp]);
  useEffect(() => desktopUpdate?.(false), [desktopUpdate]);
  /** The browser-fallback line the person dismissed (#408); a new line shows again. */
  const [noticeDismissed, setNoticeDismissed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The other computer (by id) whose page shows here (issue #241), null for this one's; and those opened so far, kept loaded.
  const [shownComputer, setShownComputer] = useState<string | null>(null);
  const [openedComputers, setOpenedComputers] = useState<string[]>([]);
  // A tapped push for a linked computer's item (issue #451): its tab. Before the address handling below.
  useComputerLink((id) => {
    setShownComputer(id);
    setOpenedComputers((list) => (list.includes(id) ? list : [...list, id]));
  }, IN_FRAME);

  // The address and entry shown last, so a move away the builder's unsaved changes hold back (#447) can be undone.
  const shownEntry = useRef({ hash: location.hash, state: history.state as unknown });
  useEffect(() => {
    markDeskRoot(viewFromHash());
    markSettingsRoot(viewFromHash());
    shownEntry.current = { hash: location.hash, state: history.state };
    const onHash = () => {
      // Back (or Forward) out of a workflow page with unsaved changes in its builder: the page is put back as an entry
      // of its own, so the one left is just before it, and the builder asks; discarding goes back to it.
      const held = guardFor(location.hash);
      if (held) {
        history.pushState(shownEntry.current.state, '', shownEntry.current.hash || location.pathname);
        noteHeld();
        held.ask(() => { setLeaveGuard(null); history.back(); });
        return;
      }
      markDeskRoot(viewFromHash());
      markSettingsRoot(viewFromHash());
      shownEntry.current = { hash: location.hash, state: history.state };
      setOpenId(viewFromHash());
      setHash(location.hash);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const open = (id: string | null) => {
    const hash = hashFor(id);
    // Unsaved changes in the workflow builder are not dropped by going elsewhere unasked (#447).
    const held = guardFor(hash);
    if (held) {
      held.ask(() => { setLeaveGuard(null); open(id); });
      return;
    }
    if (hash !== location.hash) {
      // Opening Waiting for you, a question in it, or the queue again are history entries; Back and Forward step through them.
      const desk = deskStepsInto(openId, { depth: deskDepth(), root: deskRoot() }, id);
      const settings = stepsInto(openId, settingsSteps(), id);
      location.hash = hash;
      // ledungFromList: opened from the list, so a phone's ← can go back to it instead of stacking it again (#171).
      history.replaceState({ ...(history.state ?? {}), ledungDesk: desk.depth, ledungDeskRoot: desk.root, ledungSettings: settings.depth, ledungSettingsRoot: settings.root, ledungFromList: openId === null }, '');
    }
    setOpenId(id);
    setHash(location.hash);
  };
  /** The same view under a new name (a renamed project, issue #116): it replaces the entry, so Back never finds the old name. */
  const reopen = (id: string) => {
    history.replaceState(history.state, '', hashFor(id));
    setOpenId(id);
    setHash(location.hash);
  };
  /**
   * Go to conversation (issue #61): the conversation of the manager who owns the question, scrolled to it. A
   * history entry of its own, so Back returns to the queue or question it was opened from.
   */
  /** `sessionId`: that session's conversation instead of the one the question is answered in (issue #368). */
  const goToConversation = (questionId: number, sessionId?: string) => {
    const q = ledung.questions[questionId];
    if (!q) return;
    const from: CameFrom | undefined = openId === 'waiting' ? 'queue' : openId?.startsWith('q:') ? (ledung.questions[Number(openId.slice(2))]?.shots ? 'shots' : 'question') : undefined;
    const conv = sessionId ?? conversationOf(q);
    location.hash = conversationHash(conv, questionId);
    history.replaceState({ ...(history.state ?? {}), ledungDesk: 0, ledungDeskRoot: false, ledungFrom: from }, '');
    setOpenId(conv);
    setHash(location.hash);
  };
  /** An attached reply's link (issue #369): the session's conversation at that message, Back returning as above. */
  const goToMessage = (sessionId: string, messageId: number) => {
    const from: CameFrom | undefined = openId === 'waiting' ? 'queue' : openId?.startsWith('q:') ? (ledung.questions[Number(openId.slice(2))]?.shots ? 'shots' : 'question') : undefined;
    location.hash = messageHash(sessionId, messageId);
    history.replaceState({ ...(history.state ?? {}), ledungDesk: 0, ledungDeskRoot: false, ledungFrom: from }, '');
    setOpenId(sessionId);
    setHash(location.hash);
  };
  /** Close in Waiting for you: back to the view that was open before it. */
  const closeDesk = () => {
    const depth = deskDepth();
    // Entered from another view: back past every step inside to it. Entered directly: there is none, so Usage → Sessions (the old Overview).
    if (depth > 0 && !deskRoot()) history.go(-depth);
    else open(deskFallback(window.matchMedia(NARROW_QUERY).matches));
  };
  /** The ← of a pane on a phone (issue #171): back to the list. */
  const toList = () => {
    if ('back' in backToList(history.state as ListSteps | null)) history.back();
    else open(null);
  };
  /** Verdicts sent: back to the view the screenshots were opened from, not on to the next question (issue #92). */
  const leaveShotsView = () => {
    if ('back' in leaveShots(deskDepth())) history.back();
    else open('waiting');
  };

  /** Escape or the ⚙ again in Settings: back to the screen it was opened from, or the start page when there is none. */
  const closeSettings = () => {
    const to = leaveSettings(settingsSteps());
    if ('back' in to) history.go(-to.back);
    else open(null);
  };
  const inSettings = isSettingsView(openId);
  const closeSettingsRef = useRef(closeSettings);
  closeSettingsRef.current = closeSettings;
  useEffect(() => {
    if (!inSettings) return;
    // On the document, so a field that uses Escape itself (and says so with preventDefault) handles it first.
    const onKey = (e: KeyboardEvent) => {
      if (!escapeLeaves(e)) return;
      e.preventDefault();
      closeSettingsRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [inSettings]);

  // The mouse's back and forward buttons step through history too. Chrome and Firefox do that themselves; Safari
  // doesn't, so a step the browser didn't take within a moment is taken here (never twice).
  useEffect(() => {
    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      const before = location.href;
      const back = e.button === 3;
      // Not when the workflow builder just held the step back and put the page back (#447).
      setTimeout(() => { if (location.href === before && !heldRecently()) (back ? history.back() : history.forward()); }, 100);
    };
    window.addEventListener('mouseup', onMouseUp);
    return () => window.removeEventListener('mouseup', onMouseUp);
  }, []);

  // The sidebar can be hidden in Waiting for you; remembered in the browser.
  const [sidebarHidden, setSidebarHidden] = useState(() => {
    try { return localStorage.getItem(SIDEBAR_KEY) === 'hidden'; } catch { return false; }
  });
  const toggleSidebar = () => {
    setSidebarHidden(!sidebarHidden);
    try { localStorage.setItem(SIDEBAR_KEY, sidebarHidden ? 'shown' : 'hidden'); } catch { /* private mode: kept for this visit only */ }
  };
  const noSidebar = isDeskView(openId) && sidebarHidden;

  const questions = useMemo(() => Object.values(ledung.questions).sort((a, b) => b.id - a.id), [ledung.questions]);
  const permissions = useMemo(() => Object.values(ledung.permissions), [ledung.permissions]);
  const waiting = waitingCount(questions, permissions) + ledung.newComputers.length + ledung.linkPairings.length;
  const installApp = useInstallApp();
  // "Open in the Ledung app" instead of installing the page, on this computer with the app made (#409).
  useEffect(() => setDesktopHere(ledung.desktopAppHere), [ledung.desktopAppHere]);
  const notify = useNotifications({ loaded: ledung.loaded, questions, permissions, sessions: ledung.sessions, usageStops: ledung.usageStops, onOpenSession: open });

  // The count in the tab title, visible from another tab or the phone's tab switcher.
  useEffect(() => {
    document.title = pageTitle(waiting);
  }, [waiting]);

  const pendingBySession = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const p of permissions) if (p.status === 'pending') counts[p.sessionId] = (counts[p.sessionId] ?? 0) + 1;
    // Ledung also lists pending prompts addressed to managers; the badge counts them on the session that asked.
    for (const q of questions) if (q.status === 'open') counts[q.sessionId] = (counts[q.sessionId] ?? 0) + 1;
    return counts;
  }, [permissions, questions]);
  // Of those, what is addressed to a manager: not in Waiting for you, so a badge's tooltip says so (issue #322).
  const withManagerBySession = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const p of permissions) if (p.status === 'pending' && p.addressedTo !== 'user') counts[p.sessionId] = (counts[p.sessionId] ?? 0) + 1;
    for (const q of questions) if (q.status === 'open' && q.addressedTo !== 'user') counts[q.sessionId] = (counts[q.sessionId] ?? 0) + 1;
    return counts;
  }, [permissions, questions]);

  // The list indexed once per change (issue #233): rows, headers and lookups by id read it instead of scanning the list.
  const index = useMemo(() => indexSessions(ledung.sessions), [ledung.sessions]);
  const session = (openId && index.byId.get(openId)) || null;
  // A project's address (#/p/<name>) is its start page only while it has no manager: once it has one (a new manager in
  // place of one whose conversation was gone, #810 acceptance round 1, point 6), the address opens that manager's chat.
  const projectManager = openId?.startsWith('p:') ? ledung.projects.find((p) => p.name === openId.slice(2))?.managerId ?? null : null;
  const projectManagerShown = !!projectManager && !!index.byId.get(projectManager) && !index.byId.get(projectManager)!.archivedAt;
  useEffect(() => {
    if (projectManager && projectManagerShown) reopen(projectManager);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectManager, projectManagerShown]);
  // Question links in every Markdown text (issue #782): a click opens the question as a waiting line's Open does.
  const questionRefs = useQuestionRefs(ledung.questions, index.byId, ledung.projects, (id) => open(`q:${id}`));

  // Hello carries only recent archived sessions (issue #229): an Archived list, or an archived session opened by its
  // link, fetches the rest, again after each hello, which brings the short list back.
  const { loadArchived, loaded, hellos } = ledung;
  const fetchArchived = fetchesArchived({ openId, loaded, unknownSession: isSessionId(openId) && !session, olderArchived: ledung.olderArchived });
  useEffect(() => {
    if (fetchArchived) loadArchived().catch(() => {});
  }, [fetchArchived, hellos, loadArchived]);
  // In a linked computer's tab in the desktop app (issue #937): the browser's connection goes with this page's own.
  useEffect(() => {
    if (IN_FRAME && hellos) followLinkedBrowser();
  }, [hellos]);

  // The Ledung Helper (docs/steps/ledung-helper.md): opened from the sidebar, Settings and New project; `text` is the
  // person's own words to it, such as "I want to create a new project".
  const helper = ledung.helper;
  const openHelper = (text?: string) => run(async () => {
    const info = text || !helper?.sessionId ? await api.openHelper(text) : helper;
    if (info.sessionId) open(info.sessionId);
  });
  // The helper runs on Claude Code (issue #612): without it, New project is the plain form.
  const noHelper = !!ledung.claudeProblem;
  const newProject = () => (noHelper ? Promise.resolve(open('add')) : openHelper('I want to create a new project'));
  // While the helper sets up, the page opens on its chat when nothing else is asked for, so leaving and coming back
  // continues there; once per page load.
  const openedSetup = useRef(false);
  // Without Claude Code the steps are the setup page's forms (issue #612): it opens the same way.
  const setupPlace = helper?.setup.phase === 'forms' ? 'setup' : helper?.setup.phase === 'helper' ? helper.sessionId : null;
  useEffect(() => {
    if (openedSetup.current || !setupPlace) return;
    openedSetup.current = true;
    if (openId === null) open(setupPlace);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setupPlace]);
  const inSetup = helper?.setup.phase === 'helper' || helper?.setup.phase === 'forms';
  // Back from "Do it myself instead" (acceptance round 1, check 18): the way back while the setup runs; gone once there.
  const inHelper = !!setupPlace && openId === setupPlace;
  if (inHelper || !inSetup) clearBackToSetup();
  const backToSetup = inSetup && !inHelper && backToSetupMarked() && setupPlace
    ? <div className="banner install back-to-setup"><button className="small primary" onClick={() => { clearBackToSetup(); open(setupPlace); }}>✦ Back to the setup</button><span className="muted">{`Step ${Math.min(helper!.setup.index, helper!.setup.total)} of ${helper!.setup.total}`}</span></div>
    : null;

  // The pages inside the Settings frame (issue #365): the Ledung, Chats and project tabs, each with its side menu of
  // groups (#366), and the Add project page.
  const settingsTab = tabOf(openId);
  const settingsProject = settingsTab?.startsWith('ps:') ? ledung.projects.find((p) => p.name === settingsTab.slice(3)) : undefined;
  const settingsBody: ((update: UpdateState) => ReactNode) | null =
    settingsTab === 'ledung' ? (update) => (
      <SettingsView view={openId!} update={update} run={run} board={ledung.board} remote={ledung.remote} throughPublicName={ledung.throughPublicName} newComputers={ledung.newComputers} projects={ledung.projects} computers={ledung.computers} sessions={ledung.sessions}
        accounts={ledung.accounts} accountChoices={ledung.accountChoices} chatsModel={ledung.chats?.model ?? null} defaultIdentity={ledung.defaultIdentity} accountProblems={ledung.accountProblems} signInCommands={ledung.signInCommands} onThisComputer={ledung.onThisComputer} claudeUpdate={ledung.claudeUpdate} usageStops={ledung.usageStops} codex={ledung.codex} limits={ledung.limits} macros={ledung.macros} canRestart={ledung.canRestart} source={ledung.source} config={ledung.configStatus} hellos={ledung.hellos} notify={notify} onOpen={open} helper={ledung.helper} />
    ) : settingsTab === 'add' ? () => (
      <>
        {!noHelper && <p className="helper-offer">✦ <button className="link-button" onClick={() => void newProject()}>Let the Ledung Helper set it up with you</button> <span className="muted">, or fill in the form below.</span></p>}
        <AddProjectView run={run} accounts={ledung.accounts} defaultAccount={ledung.accountChoices.newProjects} profiles={ledung.profiles} lockdownB={ledung.lockdownB} onAdded={(p) => open(p.managerId ?? `p:${p.name}`)} />
      </>
    ) : settingsTab === 'chats' ? () => (
      <ChatsSettingsView view={openId!} chats={ledung.chats} run={run} onOpen={open} />
    ) : settingsProject ? () => (
      // Keyed by the project, not the group, so what is typed stays while moving between the tab's groups.
      <ProjectSettingsView key={settingsProject.name} view={openId!} board={ledung.board} projects={ledung.projects} project={settingsProject} run={run} accounts={ledung.accounts} profiles={settingsProject.profileNames ?? ledung.profiles} lockdownB={ledung.lockdownB} userName={ledung.userName} agents={agentsOn(ledung.helper, ledung.codex)} onOpen={open} onRemoved={() => open(null)} onRenamed={reopen} onWorkflow={() => open(`wf:${settingsProject.name}`)} />
    ) : null;

  // The limits strip follows the selected project's account and keeps the last one over views with no project.
  const [lastAccount, setLastAccount] = useState<string | null>(() => {
    try { return localStorage.getItem('ledung.limitAccount'); } catch { return null; }
  });
  const strip = stripAccount(openId, ledung.sessions, ledung.projects, lastAccount);
  const stripAcc = strip.account;
  useEffect(() => {
    if (!strip.remember || strip.account === lastAccount) return;
    setLastAccount(strip.account);
    try { localStorage.setItem('ledung.limitAccount', strip.account); } catch { /* private mode: kept for this visit only */ }
  }, [strip.remember, strip.account, lastAccount]);
  const run = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // The sidebar is memoized (issue #233): a message or other live event that changes nothing it shows doesn't redraw
  // it. Its handlers keep their identity for that; they are only called on a click.
  const sidebarRun = useStableCallback(run);
  // A badge's project (issue #322) lasts while Waiting for you is open; anything else opened from the sidebar, the
  // Waiting for you entry too, leaves it, so opening Waiting for you the usual way shows the kept filter.
  const [waitingFocus, setWaitingFocus] = useState<WaitingFocus | null>(null);
  useEffect(() => {
    if (waitingFocus && !isDeskView(openId)) setWaitingFocus(null);
  }, [openId, waitingFocus]);
  const sidebarOpen = useStableCallback((id: string) => { setWaitingFocus(null); open(id); });
  const sidebarOpenWaiting = useStableCallback((focus: WaitingFocus) => { setWaitingFocus(focus); open('waiting'); });
  // A permission prompt's line in a manager's chat (issue #350): Waiting for you on what that session asked, as its badge;
  // one with the manager, which Waiting for you doesn't list, opens the session's chat where its prompt is (re-review, 2).
  const openWaitingFor = useStableCallback((sessionId: string, inChat?: boolean) => {
    if (inChat && index.byId.has(sessionId)) { sidebarOpen(sessionId); return; }
    const s = index.byId.get(sessionId);
    if (s) sidebarOpenWaiting({ project: s.project, sessions: [s.id], from: s.title });
    else open('waiting');
  });
  const sidebarCloseSettings = useStableCallback(closeSettings);
  // The helper's entry and New project, stable so the memoized sidebar isn't drawn again for them (issue #233).
  const sidebarOpenHelper = useStableCallback(() => void openHelper());
  const sidebarNewProject = useStableCallback(() => void newProject());
  const sidebarStart = useStableCallback((project: string, profile?: string, provider?: ProviderId) => run(async () => open((await api.start(project, profile, provider)).id)));

  // On a phone they fold to one line you can tap (issue #692); elsewhere they show as before.
  const banners = (
    <BannerFold>
      {/* A folder the system holds file access to (issue #840): which, since when and what to do. First, since it is what
          the one folded line on a phone shows. */}
      {ledung.heldFolders.map((f) => (
        <div key={`held:${f.folder}`} className="banner updated signin" role="alert">
          <span>{heldFolderText(f)}</span>
        </div>
      ))}
      {/* In the made desktop app after an update (#408) the window restarts instead: a reload would keep the old app. */}
      {desktopUpdate ? (
        <div className="banner updated">
          <span>{RESTART_LINE}</span>
          <button className="small primary" onClick={() => desktopUpdate(true)}>Restart window</button>
        </div>
      ) : ledung.updated && (
        <div className="banner updated">
          <span>Ledung was updated — reload</span>
          <button className="small primary" onClick={() => location.reload()}>Reload</button>
        </div>
      )}
      {/* Why the browser opened instead of the desktop app (#408), when no terminal showed it. */}
      {ledung.desktopApp?.notice && ledung.desktopApp.notice !== noticeDismissed && (
        <div className="banner updated">
          <span>{ledung.desktopApp.notice}</span>
          <button className="small" onClick={() => setNoticeDismissed(ledung.desktopApp?.notice ?? null)}>Dismiss</button>
        </div>
      )}
      {ledung.away && awayBannerShown(ledung.away, session) && <AwayBanner away={ledung.away} run={run} />}
      {/* Not during the setup: on a phone it took the top of the screen (acceptance round 2, 22); it comes after. */}
      {installApp.notice && !inSetup && <InstallNotice app={installApp} run={run} />}
      {backToSetup}
      {/* During the setup the helper shows these as steps of their own. */}
      {!inSetup && <ShortcutNotice run={run} />}
      {!inSetup && <CheckInNotice run={run} />}
      {ledung.usageStops.filter((s) => s.holding).map((s) => (
        <div key={`${s.account}:${s.kind}`} className="banner updated">
          <span>{usageStopLine(s)}</span>
          <button className="small" onClick={() => void run(() => api.liftUsageStop(s.account, s.kind))}>Lift</button>
          <button className="small" onClick={() => open(bannerView('usageStop'))}>Settings</button>
        </div>
      ))}
      {/* Claude Code missing or too old (issue #341): how to install or update it, and Check again once done. Not while
          Codex runs this computer's sessions in its place (issue #612): Settings → Claude Code still says how. */}
      {ledung.claudeProblem && !(ledung.codex?.enabled && ledung.codex.signedIn === true && !ledung.claudeCanUpdate) && (
        <div className="banner updated signin" role="alert">
          <BannerSteps text={ledung.claudeProblem} />
          {ledung.claudeCanUpdate && <ClaudeUpdateButton update={ledung.claudeUpdate} primary />}
          <CheckAgain primary={!ledung.claudeCanUpdate} check={async () => !!(await api.checkSignIn()).claudeProblem} />
          <button className="small" onClick={() => open(bannerView('claudeProblem'))}>Settings</button>
          <ClaudeUpdateResult update={ledung.claudeUpdate} />
          {/* Every place it tried (#455), so a "not found" can be acted on. */}
          {ledung.claudeLooked.length > 0 && <LookedList looked={ledung.claudeLooked} />}
        </div>
      )}
      {/* Claude Code behind the version Ledung was built with (#540): sessions start; one press updates it. */}
      {!ledung.claudeProblem && ledung.claudeWarning && (
        <div className="banner updated" role="status">
          <BannerSteps text={ledung.claudeWarning} />
          {ledung.claudeCanUpdate && <ClaudeUpdateButton update={ledung.claudeUpdate} primary />}
          <button className="small" onClick={() => open(bannerView('claudeProblem'))}>Settings</button>
          <ClaudeUpdateResult update={ledung.claudeUpdate} />
        </div>
      )}
      {/* The update's result stays a while after the warning went, so a press is never left without an answer. */}
      {!ledung.claudeProblem && !ledung.claudeWarning && ledung.claudeUpdate?.state === 'done' && ledung.claudeUpdate.endedAt && Date.now() - ledung.claudeUpdate.endedAt < 10 * 60_000 && (
        <div className="banner updated" role="status">
          <ClaudeUpdateResult update={ledung.claudeUpdate} />
        </div>
      )}
      {/* A changed config file that was refused (issue #353): the settings in use stay. */}
      {ledung.configStatus?.problem && (
        <div className="banner updated signin" role="alert">
          <span>The config file was changed but not applied: {ledung.configStatus.problem}</span>
          <button className="small" onClick={() => open(bannerView('configProblem'))}>Settings</button>
        </div>
      )}
      {/* Claude Code not signed in for an account in use (issue #333): how to, and Check again once done. */}
      {ledung.signedOut.map((s) => (
        <div key={`signin:${s.account}`} className="banner updated signin">
          {/* Numbered steps, each command on a line of its own, folded to one line; "Open a terminal for me" beside step 1's (#550). */}
          <BannerSteps text={s.help} first={s.terminal && ledung.onThisComputer ? <OpenTerminalButton account={s.account} /> : undefined} />
          <CheckAgain check={async () => !!(await api.checkSignIn()).signedOut?.some((o) => o.account === s.account)} />
          {s.account !== 'default' && <button className="small" onClick={() => open('settings:claude')}>Accounts</button>}
        </div>
      ))}
      {error && (
        <div className="banner error" onClick={() => setError(null)}>
          {error} <span className="muted">(click to dismiss)</span>
        </div>
      )}
    </BannerFold>
  );

  // The computer tabs, and the remote frame when this page came through the public name (issue #232). Another
  // computer's page shows here in a frame (issue #241); in such a frame this page draws neither.
  const frame = computerFrame(ledung.computers, ledung.throughPublicName, IN_FRAME);
  // A computer whose tab is gone (unlinked, issue #273) shows nothing more: this computer's page comes back.
  const shown = shownComputerOf(ledung.computers, shownComputer);
  const showComputer = (id: string | null) => {
    setShownComputer(id);
    if (id && !openedComputers.includes(id)) setOpenedComputers((list) => [...list, id]);
  };

  // A brand-new Ledung's Welcome and Claude check, before there is any AI (docs/steps/ledung-helper.md).
  if (!IN_FRAME && (helper?.setup.phase === 'welcome' || helper?.setup.phase === 'claude')) {
    return (
      <div className="page setup-page">
        {error && <div className="banner error" onClick={() => setError(null)}>{error} <span className="muted">(click to dismiss)</span></div>}
        <SetupScreens helper={helper} run={run} here={ledung.onThisComputer} />
      </div>
    );
  }

  return (
    <QuestionRefsContext.Provider value={questionRefs}>
    <div className={`page${frame.remote ? ' remote' : ''}`} style={computerStyle(frame.here)}>
      <ComputerTabs frame={frame} shown={shown} onShow={showComputer} waiting={waiting} />
      <ComputerFrames computers={ledung.computers} opened={openedComputers} shown={shown} throughPublicName={ledung.throughPublicName} framed={IN_FRAME} />
      <div className={`app ${phoneClass(openId)}${noSidebar ? ' no-sidebar' : ''}`} hidden={shown !== null}>
        {/* On a phone the list is the whole screen and the main area is hidden, so its notices show above the list. */}
        {openId === null && <div className="phone-banners">{banners}</div>}
        <Sidebar
          sessions={ledung.sessions}
          olderArchived={ledung.olderArchived}
          index={index}
          projects={ledung.projects}
          chats={ledung.chats}
          pending={pendingBySession}
          withManager={withManagerBySession}
          waiting={waiting}
          limits={ledung.limits}
          usageStops={ledung.usageStops}
          github={ledung.github}
          stripAccount={stripAcc}
          overview={ledung.overview}
          machine={ledung.machine}
          run={sidebarRun}
          openId={openId}
          onOpen={sidebarOpen}
          onCloseSettings={sidebarCloseSettings}
          profiles={ledung.profiles}
          onStart={sidebarStart}
          codex={ledung.codex}
          connection={ledung.connection}
          board={ledung.board}
          workflows={ledung.workflows}
          accounts={ledung.accounts}
          runs={ledung.runs}
          questions={ledung.questions}
          helper={ledung.helper}
          onOpenHelper={sidebarOpenHelper}
          onOpenWaiting={sidebarOpenWaiting}
          onNewProject={sidebarNewProject}
        />
        {!noSidebar && <SidebarResizer />}
        <main className="main">
          {banners}
          {/* A session has its ← in its own header; every other pane gets this bar, shown only on a phone. */}
          {openId !== null && !session && <div className="phone-bar"><button className="phone-back" onClick={toList}>← List</button></div>}
          {openId === 'usage' || openId === 'overview' ? (
            <UsageView
              sessionsOpen={openId === 'overview'}
              onSessions={(on) => open(on ? 'overview' : 'usage')}
              sessions={ledung.sessions}
              olderArchived={ledung.olderArchived}
              overview={ledung.overview}
              machine={ledung.machine}
              waitingBySession={pendingBySession}
              onOpenSession={open}
            />
          ) :  isDeskView(openId) ? (
            <WaitingView
              questions={questions}
              onLoadHistory={ledung.loadHistory}
              permissions={permissions}
              sessions={ledung.sessions}
              projects={ledung.projects}
              chats={ledung.chats}
              userName={ledung.userName}
              questionId={openId?.startsWith('q:') ? Number(openId.slice(2)) : null}
              onOpenQuestion={(id) => open(id === null ? 'waiting' : `q:${id}`)}
              onOpenSession={open}
              onGoToConversation={goToConversation}
              onGoToMessage={goToMessage}
              onClose={closeDesk}
              onList={toList}
              onLeaveShots={leaveShotsView}
              sidebarHidden={sidebarHidden}
              onToggleSidebar={toggleSidebar}
              newComputers={ledung.newComputers}
              orders={ledung.orders}
              linkPairings={ledung.linkPairings}
              throughPublicName={ledung.throughPublicName}
              run={run}
              focus={waitingFocus}
              onClearFocus={() => setWaitingFocus(null)}
            />
          ) : openId === 'outbox' ? (
            <OutboxView projects={ledung.projects} onOpen={open} />
          ) : openId === 'board' ? (
            <BoardListView board={ledung.board} onOpen={open} onOpenSettings={() => open(bannerView('board'))} />
          ) : parseThreadOpenId(openId) ? (
            <BoardThreadPage key={openId} repo={parseThreadOpenId(openId)!.repo} id={parseThreadOpenId(openId)!.id} board={ledung.board} projects={ledung.projects} onOpen={open} onBack={() => open('board')} />
          ) : settingsBody ? (
            <SettingsFrame view={openId!} projects={ledung.projects} source={ledung.source} canRestart={ledung.canRestart} hellos={ledung.hellos} onOpen={open}>
              {settingsBody}
            </SettingsFrame>
          ) : openId === 'chat' ? (
            <NewChatView chats={ledung.chats} profiles={ledung.profiles} accounts={ledung.accounts} defaultAccount={ledung.accountChoices.chats} codex={ledung.codex} claudeMissing={noHelper} run={run} onStarted={open} />
          ) : openId === 'setup' && helper ? (
            <SetupFormsView helper={helper} projects={ledung.projects} run={run} onOpen={open} />
          ) : openId?.startsWith('a:') ? (
            <ArchivedView
              key={openId}
              title={projectLabel(openId.slice(2))}
              sessions={ledung.sessions.filter((s) => s.archivedAt && inGroup(s, openId.slice(2), new Set(ledung.projects.map((p) => p.name))))}
              overview={ledung.overview}
              run={run}
              onOpenSession={open}
            />
          ) : openId?.startsWith('wf:') && ledung.projects.some((p) => p.name === openId.slice(3)) ? (
            <LoadFailed key={openId}>
              <Suspense fallback={<div className="page-view"><p className="muted page-body">Loading the workflow page…</p></div>}>
                <WorkflowView
                  project={openId.slice(3)}
                  projectAgent={ledung.projects.find((p) => p.name === openId.slice(3))?.agent} container={ledung.projects.find((p) => p.name === openId.slice(3))?.runner === 'docker'} codex={ledung.codex ?? undefined} agentsOn={agentsOn(ledung.helper, ledung.codex).join(' ')}
                  liveRuns={ledung.runs[openId.slice(3)]}
                  connected={ledung.hellos}
                  sessions={ledung.sessions}
                  // The flow it shows is in the address (#447): each one opened is a step Back and Forward go through.
                  shownFlow={workflowFromHash(hash)?.flow ?? null}
                  onShowFlow={(name) => { location.hash = workflowHash(openId.slice(3), name); }}
                  onRenamedFlow={(name) => {
                    try {
                      history.replaceState(history.state, '', workflowHash(openId.slice(3), name));
                    } catch (e) {
                      // Too many history changes at once (Safari): the address stays a step behind, the page goes on.
                      console.warn('Ledung: the address could not follow the flow shown.', e);
                    }
                    shownEntry.current = { hash: location.hash, state: history.state };
                    setHash(location.hash);
                  }}
                  profiles={ledung.projects.find((p) => p.name === openId.slice(3))?.profileNames ?? ledung.profiles} onSettings={() => open(tabGroupView(openId.slice(3), 'workflow'))} />
              </Suspense>
            </LoadFailed>
          ) : openId?.startsWith('p:') && ledung.projects.some((p) => p.name === openId.slice(2)) ? (
            <ProjectStartView key={openId} project={ledung.projects.find((p) => p.name === openId.slice(2))!} run={run} onStarted={open} codex={!!ledung.codex?.enabled} />
          ) : session ? (
            <SessionView
              key={session.id}
              session={session}
              ledung={ledung}
              pendingCount={pendingBySession[session.id] ?? 0}
              run={run}
              focusQuestion={conversationFromHash(hash)?.questionId ?? null}
              focusMessage={messageFromHash(hash)?.messageId ?? null}
              focusTool={!!messageFromHash(hash)?.tool}
              cameFrom={deskState().ledungFrom ?? null}
              onOpenQuestion={(id) => open(`q:${id}`)}
              onOpenWaitingFor={openWaitingFor}
              onOpenBoardThread={(repo, id) => open(threadOpenId(repo, id))}
              onOpenWorkflow={(project) => open(`wf:${project}`)}
              onBack={toList}
              onOpen={open}
            />
          ) : (
            <div className="empty">
              <h1>{PRODUCT_NAME}</h1>
              <p>{ledung.projects.length ? 'Open a project on the left to talk to its manager.' : 'No projects yet. Add one to start talking to its manager.'}</p>
              <div className="empty-actions">
                {!ledung.projects.length && !noHelper && <button className="primary" onClick={() => void newProject()}>✦ New project with the helper</button>}
                {!ledung.projects.length && <button onClick={() => open('add')}>Add a project</button>}
                <button onClick={() => open('chat')}>New chat</button>
                <button onClick={() => open('settings')}>Settings</button>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
    </QuestionRefsContext.Provider>
  );
}

/**
 * The Workflow button at the right end of a project's row (issue #289, Martin 2026-11-12: "D, looking really good!"): a
 * one-colour flow symbol, blue with its count while runs are under way, grey and dimmed at none, and a yellow bubble for
 * runs waiting on you. It stays on the row when the project is folded.
 */
function WorkflowButton({ counts, open, onClick }: { counts: { running: number; forYou: number; title: string }; open: boolean; onClick: () => void }) {
  const { running, forYou, title } = counts;
  return (
    <button className={`workflow-button${running || forYou ? ' busy' : ' idle'}${open ? ' open' : ''}`} title={title} aria-label={title} aria-current={open ? 'page' : undefined} onClick={onClick}>
      <svg className="workflow-glyph" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <circle cx="3.5" cy="3.5" r="2" /><circle cx="3.5" cy="12.5" r="2" /><circle cx="12.5" cy="8" r="2" />
        <path d="M3.5 5.5v5M5.3 4.4 10.7 7.1M5.3 11.6l5.4-2.7" />
      </svg>
      {running ? <span className="workflow-count">{running}</span> : null}
      {forYou ? <span className="workflow-for-you">{forYou}</span> : null}
    </button>
  );
}

const Sidebar = memo(function Sidebar(props: {
  sessions: SessionInfo[];
  /** Archived sessions hello only counted, by project (issue #229), for the Archived (N) links. */
  olderArchived: Record<string, number>;
  /** The same list indexed (issue #233). */
  index: SessionIndex;
  projects: ProjectInfo[];
  /** For the chats' name colour (issue #222). */
  chats: ChatsInfo | null;
  pending: Record<string, number>;
  waiting: number;
  limits: ReturnType<typeof useLedung>['limits'];
  usageStops: ReturnType<typeof useLedung>['usageStops'];
  github: GitHubBudget[];
  stripAccount: string;
  overview: Overview | null;
  machine: MachineInfo | null;
  run: (action: () => Promise<unknown>) => Promise<void>;
  openId: string | null;
  onOpen: (id: string) => void;
  onCloseSettings: () => void;
  /** The session profiles there are, "full" first (#20); a project's own list is on it (#298). */
  profiles: string[];
  /** profile left out: the project's; provider 'codex': a Codex session (issue #580). */
  onStart: (project: string, profile?: string, provider?: ProviderId) => void;
  /** Codex on this computer (issue #580): New Codex session, and a Codex session's model and effort lists. */
  codex: CodexStatus | null;
  connection: Connection;
  board: BoardStatus | null;
  /** Which projects have a workflow, their runs and the open questions, for each one's Workflow button (#289). */
  workflows: Record<string, boolean>;
  /** The added Claude accounts, for a project heading's Account (2026-11-08). */
  accounts: AccountInfoView[];
  runs: Record<string, FlowRun[]>;
  questions: Record<number, QuestionInfo>;
  /** The Ledung Helper (docs/steps/ledung-helper.md): its entry under Chats, and New project in a heading's menu. */
  helper: HelperInfo | null;
  onOpenHelper: () => void;
  /** A row's question badge (issue #322): Waiting for you on its project. */
  onOpenWaiting: (focus: WaitingFocus) => void;
  /** Per session, its open questions and prompts addressed to a manager (in pending too): for the badge's tooltip. */
  withManager: Record<string, number>;
  onNewProject: () => void;
}) {
  // A tree per project: the project, its manager with the sessions it runs, then sessions started
  // outside the manager (and earlier managers). Sessions of removed projects come last. Projects and
  // siblings keep the order they were dragged into (issue #88), else as before.
  // Archived sessions leave the tree; each project links to its own (idle stop and archive).
  // The rows of every group and their archived counts from one pass over the list, not a scan per project or row
  // (issue #233); memoized, so a redraw for something else (a menu, a drag) doesn't rebuild them.
  const known = useMemo(() => new Set(props.projects.map((p) => p.name)), [props.projects]);
  const tree = useMemo(() => sidebarTree(props.sessions, props.projects, known, props.olderArchived), [props.sessions, props.projects, known, props.olderArchived]);
  const groups = tree.groups;

  // Folded projects and sessions, kept in this browser (issue #149); gone projects and sessions drop out on the next fold.
  const [folded, setFolded] = useState(() => readFolded(localStorage));
  const [foldedSessions, setFoldedSessions] = useState(() => readFoldedSessions(localStorage));
  const fold = (name: string) => setFolded((f) => {
    const next = toggleFolded(f, name, (n) => n === REMOVED_PROJECTS || n === CHATS || known.has(n));
    writeFolded(localStorage, next);
    return next;
  });
  const foldSession = (id: string) => setFoldedSessions((f) => {
    const next = toggleFolded(f, id, (n) => tree.shown.byId.has(n));
    writeFoldedSessions(localStorage, next);
    return next;
  });
  /** "+3" for hidden rows, marked while any of them works. */
  const hiddenChip = (h: Hidden | null, what: string) => h && h.count > 0 && (
    <span className={`hidden-count${h.working ? ' working' : ''}`} title={`${h.count} ${what} hidden${h.working ? ', at least one working' : ''}`}>
      {h.working && <span className="dot running" />}+{h.count}
    </span>
  );

  // "+ Session" asks for a profile only when there is more than "full" to choose from.
  const [choosing, setChoosing] = useState<string | null>(null);
  /** The session whose name is being typed in its row (issue #223). */
  const [renaming, setRenaming] = useState<string | null>(null);
  const [chosen, setChosen] = useState('');
  const newSession = (name: string, names: string[]) => {
    if (names.length <= 1) return props.onStart(name);
    setChosen('');
    setChoosing(choosing === name ? null : name);
  };

  // The right-click menu (2026-11-06): which row's (data-menu: "s:<id>" or "g:<group>"), where, and the row to
  // give the focus back to when it closes from the keyboard.
  const [rowMenu, setRowMenu] = useState<{ target: string; x: number; y: number; row: HTMLElement } | null>(null);
  const keyOpenedAt = useRef(0);
  const openRowMenu = (row: HTMLElement, x: number, y: number) => setRowMenu({ target: row.dataset.menu!, x, y, row });
  const closeRowMenu = (refocus: boolean) => {
    if (refocus) rowMenu?.row.querySelector<HTMLElement>('.session-item, .project-name')?.focus();
    setRowMenu(null);
  };
  /** A typed field keeps the browser's menu (a name being edited in its row). */
  const typing = (t: EventTarget) => t instanceof HTMLElement && !!t.closest('input, textarea, select');
  const { nav, drag, handlers } = useSidebarDrag((group, ids) =>
    void props.run(() => (group === 'projects' ? api.orderProjects(ids) : api.orderSessions(ids))), {
    onHold: openRowMenu,
    onDragStart: () => setRowMenu(null),
    onContextMenu: (e) => {
      // The browser's own event after the menu key or Shift+F10, already handled by onMenuKey.
      if (Date.now() - keyOpenedAt.current < 800) return e.preventDefault();
      // Shift+right-click is always the browser's own menu.
      if (e.shiftKey || typing(e.target)) return;
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-menu]');
      if (!row) return;
      e.preventDefault();
      // From the keyboard there is no pointer: under the row, as from the menu key.
      const r = row.getBoundingClientRect();
      openRowMenu(row, e.clientX || e.clientY ? e.clientX : r.left + 16, e.clientX || e.clientY ? e.clientY : r.bottom);
    },
  });
  const onMenuKey = (e: ReactKeyboardEvent) => {
    if (!opensMenu(e) || typing(e.target)) return;
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-menu]');
    if (!row) return;
    e.preventDefault();
    keyOpenedAt.current = Date.now();
    const r = (e.target as HTMLElement).getBoundingClientRect();
    openRowMenu(row, r.left + 16, r.bottom);
  };

  /** The menu's items for a session's, chat's or manager's row, each the action the page already has for it. */
  const sessionEntries = (s: SessionInfo): MenuEntry[] => {
    const project = props.projects.find((p) => p.name === s.project);
    const projectDefault = (s.role === 'manager' && project?.managerModel) || project?.model;
    const entries: MenuEntry[] = [];
    const act = (label: string, onPick: () => void, more: { hint?: string; ask?: { question: string; yes: string } } = {}) => entries.push({ kind: 'item', label, onPick, ...more });
    for (const a of sessionActions({ ...s, replaced: isReplacedManager(s, props.projects) }, !!project && !!props.workflows[s.project])) {
      if (a === 'model') {
        // One row, "Model ▸ Haiku", opening the choices (Simon, 2026-11-08).
        // A Codex session's lists are Codex's own (issue #580), without the project's Claude defaults.
        // Any other agent than Claude Code never gets Claude's names: its default alone until its models are known (#844).
        const codex = isDefaultAgent(s.provider) ? undefined : { models: s.provider === 'codex' ? props.codex?.models ?? [] : [], model: s.requestedModel ?? s.model };
        const choices = modelChoices(s.requestedModel, codex?.models, agentName(s.provider ?? DEFAULT_AGENT));
        entries.push({ kind: 'separator' }, {
          kind: 'submenu',
          label: 'Model',
          value: s.requestedModel === null ? 'Default' : choices.find((m) => m.model === s.requestedModel)!.label,
          note: s.status === 'ended' ? 'When it is resumed' : 'From its next reply',
          entries: choices.map((m) => ({
            kind: 'radio' as const,
            label: m.model === null && projectDefault && !codex ? `${m.label} (${projectDefault})` : m.label,
            checked: m.model === s.requestedModel,
            onPick: () => void props.run(() => api.setModel(s.id, m.model)),
          })),
        });
        // Effort beside the model (issue #202), the same way: "Effort ▸ High".
        const effortDefault = codex ? null : projectEffort(project, s.role);
        const asked = s.requestedEffort ?? null;
        entries.push({
          kind: 'submenu',
          label: 'Effort',
          value: asked ? EFFORT_LABEL[asked] : 'Default',
          note: s.status === 'ended' ? 'When it is resumed' : 'From its next reply',
          entries: effortChoices(codex, agentName(s.provider ?? DEFAULT_AGENT)).map((e) => ({
            kind: 'radio' as const,
            label: e.effort === null && effortDefault ? `${e.label} (${EFFORT_LABEL[effortDefault]})` : e.label,
            checked: e.effort === asked,
            onPick: () => void props.run(() => api.setEffort(s.id, e.effort)),
          })),
        });
        continue;
      }
      if (a === 'priority') {
        entries.push({ kind: 'separator' }, {
          kind: 'group',
          label: 'Priority',
          // Normal or high (Simon, 2026-11-06); a critical one its manager set is shown as it is.
          entries: PRIORITIES.filter((p) => p !== 'critical' || s.priority === 'critical').map((p) => ({
            kind: 'radio' as const, label: PRIORITY_LABEL[p], checked: s.priority === p,
            onPick: () => void props.run(() => api.setPriority(s.id, p)),
          })),
        });
        continue;
      }
      if (a === 'pause' || a === 'unpause' || a === 'resume' || a === 'copyId') entries.push({ kind: 'separator' });
      if (a === 'rename') act('Rename', () => setRenaming(s.id));
      else if (a === 'workflow') act('Open workflow', () => props.onOpen(`wf:${s.project}`));
      else if (a === 'pause') act('Pause', () => void props.run(() => api.setPaused(s.id, true)), { hint: 'The command running now finishes; the next tool call waits, and no new turn starts' });
      else if (a === 'unpause') act('Unpause', () => void props.run(() => api.setPaused(s.id, false)), { hint: 'Let it go on' });
      else if (a === 'stop') act('Stop', () => void props.run(() => api.stop(s.id)));
      else if (a === 'resume') act('Resume', () => void props.run(() => api.resume(s.id)));
      // As if typed in its message box, as the page has always run them.
      else if (a === 'compact') act('Compact', () => void props.run(() => api.send(s.id, '/compact')), { hint: 'As if you typed /compact: the conversation so far becomes a summary' });
      else if (a === 'clear') act('Clear context', () => void props.run(() => api.send(s.id, '/clear')), { hint: 'As if you typed /clear', ask: { question: `Clear the conversation of "${s.title}"? It goes on with an empty context.`, yes: 'Clear context' } });
      else if (a === 'copyId') act('Copy session ID', () => void props.run(() => copyText(s.id)), { hint: s.id });
      else if (a === 'archive') act('Archive', () => void props.run(() => api.archive(s.id)), { hint: "Out of the sidebar, listed under the project's Archived; nothing is deleted" });
      else if (a === 'stopArchive') act('Stop and archive', () => void props.run(async () => { await api.stop(s.id); await api.archive(s.id); }), { ask: { question: `Stop "${s.title}" and archive it? Nothing is deleted.`, yes: 'Stop and archive' } });
    }
    return entries;
  };
  /** The menu's items for a group's heading. */
  const groupEntries = (name: string): MenuEntry[] => {
    const g = groups.find((x) => x.name === name);
    if (!g) return [];
    const kind = g.project ? 'project' : name === CHATS ? 'chats' : 'removed';
    const all = groups.map((x) => x.name);
    const project = g.project;
    // The accounts it can run on, as Settings offers them: login folders only on this computer, not in a container.
    const accounts = [{ name: '', label: "This computer's own login" }, ...(project?.runner === 'docker' ? [] : props.accounts.map((a) => ({ name: a.name, label: a.name })))];
    // New session runs the project's own agent (issue #612), named to the server as always (pageStartProvider); each
    // other agent that is on is an entry of its own. A Codex one takes the project's profile for its role, which gives it
    // its MCP servers (issue #610); no picker for it here.
    const own = isDefaultAgent(project?.agent ?? undefined) ? null : project!.agent as ProviderId;
    const others = otherAgents(own ?? DEFAULT_AGENT, agentsOn(props.helper, props.codex), project?.runner === 'docker');
    return groupActions(kind, !!project && !!props.workflows[name], all.every((n) => folded.includes(n)), accounts.length, others).map((a): MenuEntry => {
      const claudeSession = () => newSession(name, project?.profileNames ?? props.profiles);
      // Its own agent whichever it is: one this Ledung doesn't know is refused by the server, never run as Claude (#844).
      if (a === 'newSession') return own
        ? { kind: 'item', label: 'New session', hint: `Runs ${agentName(own)}, the project's agent`, onPick: () => props.onStart(name, undefined, own) }
        : { kind: 'item', label: 'New session', onPick: claudeSession };
      if (a.startsWith('newSession:')) {
        const id = a.slice('newSession:'.length) as ProviderId;
        return {
          kind: 'item', label: `New ${agentName(id)} session`, hint: `Runs ${agentById(id)?.maker}'s ${agentName(id)} instead of ${agentName(own ?? DEFAULT_AGENT)}`,
          onPick: isDefaultAgent(id) ? claudeSession : () => props.onStart(name, undefined, id),
        };
      }
      if (a === 'account' && project) {
        const current = project.account ?? '';
        return {
          kind: 'submenu',
          label: 'Account',
          value: accounts.find((x) => x.name === current)?.label ?? current,
          // As Settings says of its own changes: running sessions keep theirs; new and resumed ones get it.
          note: "New sessions and the manager's next start; running ones keep theirs until restarted",
          entries: accounts.map((x) => ({
            kind: 'radio' as const,
            label: x.label,
            checked: x.name === current,
            // The project's settings saved as the Settings page saves them, with only the account changed: the same
            // route, checks and Origin.
            onPick: () => void props.run(() => api.updateProject(name, toApi({ ...settingsOf(project), account: x.name }, project))),
          })),
        };
      }
      if (a === 'newChat') return { kind: 'item', label: 'New chat', onPick: () => props.onOpen('chat') };
      if (a === 'newProject') return { kind: 'item', label: 'New project…', hint: 'With the Ledung Helper; Settings → Add project has the plain form', onPick: props.onNewProject };
      if (a === 'settings') return { kind: 'item', label: 'Settings', onPick: () => props.onOpen(kind === 'chats' ? 'chats' : `ps:${name}`) };
      if (a === 'workflow') return { kind: 'item', label: 'Workflow', onPick: () => props.onOpen(`wf:${name}`) };
      const fold = a === 'collapseAll';
      return { kind: 'item', label: fold ? 'Collapse all' : 'Expand all', onPick: () => { const next = fold ? all : []; writeFolded(localStorage, next); setFolded(next); } };
    });
  };
  const menuFor = (() => {
    if (!rowMenu) return null;
    if (rowMenu.target.startsWith('s:')) {
      const s = tree.shown.byId.get(rowMenu.target.slice(2));
      return s ? { label: `Menu of ${s.title}`, entries: sessionEntries(s) } : null;
    }
    const entries = groupEntries(rowMenu.target.slice(2));
    return entries.length ? { label: `Menu of ${rowMenu.target.slice(2)}`, entries } : null;
  })();
  // Its row gone (archived by its manager, a project removed): closed for good, not shown again when the row returns.
  const menuGone = !!rowMenu && !menuFor;
  useEffect(() => { if (menuGone) setRowMenu(null); }, [menuGone]);
  /** Where the drop marker goes in a project's rows: before one row, or after one (the last place). */
  const markerIn = (rows: Row[]): { before?: string; after?: string } | null => {
    if (!drag || drag.slot === null || drag.group === 'projects') return null;
    const siblings = rows.filter((r) => r.drag === drag.group);
    if (!siblings.length) return null;
    if (drag.slot < siblings.length) return { before: siblings[drag.slot]!.s.id };
    // Last place among top-level sessions: below the last one's own sessions too, which end the project's rows.
    return { after: drag.group.startsWith('t:') ? rows[rows.length - 1]!.s.id : siblings[siblings.length - 1]!.s.id };
  };
  const movableProjects = groups.filter((g) => g.project).map((g) => g.name);
  const projectMarker = drag?.group === 'projects' && drag.slot !== null
    ? (drag.slot < movableProjects.length ? { before: movableProjects[drag.slot] } : { after: movableProjects[movableProjects.length - 1] })
    : null;
  // Indented like the rows it falls between, so a line next to a manager's sessions says which level it is on.
  const marker = <div className={`drop-marker${drag?.group.startsWith('c:') ? ' child' : ''}`} aria-hidden="true" />;

  // The status dot, or with it switched off the status as the row's tooltip (#151).
  const [dotShown] = useStatusDot();
  // The memoized sidebar no longer redraws on every message; a budget past its reset still drops out within a minute
  // (self-check 4 of #233).
  const minute = useNow(60_000);
  // The Compact sidebar step (#153): which rows a card keeps; what it hides goes in its tooltip.
  const [compact] = useCompactSidebar();
  const shows = compactRows(compact);
  // "Archived (N)" at the end of each group, when switched on in Settings (#157, #95).
  const [archivedShown] = useArchivedLink();
  // A row's count of open questions and prompts, a button of its own beside the row's (no button inside a button), so
  // a click opens Waiting for you on the row's project and never the chat too (issue #322).
  const countBadge = (count: number, focus: WaitingFocus) => {
    if (!count) return null;
    const title = badgeTitle(count, focus.project, asideCount(focus, props.withManager, (id) => props.index.byId.get(id)?.project ?? ''));
    return (
      <button className="badge-button" title={title} aria-label={title} onClick={() => props.onOpenWaiting(focus)}>
        <span className="badge">{count}</span>
      </button>
    );
  };
  // The caret sits beside the row's button, not in it (no button inside a button), and carries no data-drag.
  const item = ({ s, depth, drag: group, hidden, folds, folded: isFolded }: FoldedRow<Row>) => {
    const time = `${formatTime(s.createdAt)}${s.backgroundTasks > 0 ? ` · ${s.backgroundTasks} in background` : ''}`;
    const usage = (() => {
      // Tokens today (a manager's includes its team) · context · branch.
      const own = props.overview?.sessions[s.id]?.today ?? 0;
      const team = s.role === 'manager'
        ? props.index.childrenOf(s.id).reduce((n, c) => n + (props.overview?.sessions[c.id]?.today ?? 0), own)
        : own;
      const ctx = contextShare(s);
      const res = s.status !== 'ended' ? props.machine?.sessions[s.id] : undefined;
      const place = props.machine?.line.indexOf(s.id) ?? -1;
      const parts = [
        // A chat's folder (issue #211): chats in different folders look alike otherwise.
        s.project === CHATS && s.workDir ? `in ${s.workDir.split(/[\\/]/).filter(Boolean).pop()}` : '',
        place >= 0 ? `number ${place + 1} in line` : '',
        s.paused ? 'paused' : '',
        s.priority !== 'normal' ? PRIORITY_LABEL[s.priority].toLowerCase() : '',
        res && (res.cores >= 0.05 || res.memBytes > 0) ? `${formatCores(res.cores)} · ${formatBytes(res.memBytes)}` : '',
        team ? `${formatTokens(team)}${s.role === 'manager' && team !== own ? ' team' : ''} today` : '',
        ctx != null && s.status !== 'ended' ? `ctx ${pct(ctx)}` : '',
        s.pr ? prLabel(s.pr) : s.branch ?? '',
      ].filter(Boolean);
      return parts.join(' · ');
    })();
    return (
      <div className={`session-row${rowMenu?.target === `s:${s.id}` ? ' menu-open' : ''}`} data-menu={`s:${s.id}`}>
        {folds && (
          <button className="fold-caret session-caret" aria-expanded={!isFolded} aria-label={`${isFolded ? 'Unfold' : 'Fold'} the sessions of ${s.title}`}
            title={isFolded ? 'Show the sessions it runs' : 'Fold the sessions it runs away'} onClick={() => foldSession(s.id)}>
            {isFolded ? '▸' : '▾'}
          </button>
        )}
        {renaming === s.id ? (
          <div className={`session-item renaming${s.id === props.openId ? ' open' : ''}${depth ? ' child' : ''}`}>
            <NameEditor value={s.title} label={`New name for ${s.title}`} onDone={() => setRenaming(null)} onSave={(name) => props.run(() => api.rename(s.id, name))} />
          </div>
        ) : (
        <button
          className={`session-item${s.id === props.openId ? ' open' : ''}${depth ? ' child' : ''}${drag?.id === s.id ? ' dragging' : ''}${rowStatus(dotShown, s).ended ? ' ended-row' : ''}`}
          title={rowTooltip(compact, rowStatus(dotShown, s).tooltip, time, usage, switchTooltip(s))}
          onClick={() => props.onOpen(s.id)}
          onDoubleClick={() => setRenaming(s.id)}
          data-drag={group ?? undefined}
          data-drag-id={group ? s.id : undefined}
        >
          {rowStatus(dotShown, s).dot && <span className={`dot ${waitingToStart(props.machine, s) ? 'queued' : statusLook(s)}`} title={waitingToStart(props.machine, s) ? 'Waiting to start' : waitingForReservation(props.machine, s) && s.status === 'idle' ? 'Waiting for its reservation' : statusLabel(s)} />}
          <span className="session-text">
            <span className="session-title">{s.role === 'manager' && <span className="chip">Manager</span>}{agentChip(s) && <span className="chip" title={agentChip(s)!.title}>{agentChip(s)!.text}</span>} <Named colour={sessionColour(s, withChatsColour(props.projects, props.chats))}>{s.title}</Named></span>
            {shows.time && <span className="session-sub">{time}</span>}
            {shows.usage && usage && <span className="session-sub usage-line">{usage}</span>}
          </span>
          {(() => {
            const mode = shipMode(s, props.index.childrenOf(s.id));
            // An asleep manager's sea is grey, not an ended session's red (issue #527).
            return mode && <span className={`session-ship ${mode.kind === 'asleep' ? 'asleep' : statusLook(s)}`}><SailingShip mode={mode} width={10} sizeButton={false} hideWhenSunk maxSize={shows.shipMax} /></span>;
          })()}
          {hiddenChip(hidden, hidden?.count === 1 ? 'sub-session' : 'sub-sessions')}
        </button>
        )}
        {renaming !== s.id && countBadge((props.pending[s.id] ?? 0) + (hidden?.pending ?? 0), {
          project: s.project, from: s.title,
          // Folded sessions add their count to this row's, so their items are its too.
          sessions: [s.id, ...(hidden ? props.index.childrenOf(s.id).map((c) => c.id) : [])],
        })}
      </div>
    );
  };

  // The headings' + and ⚙ are in their menu now (Simon, 2026-11-08), so the heading says where to find it.
  const moreHint = coarsePointer() ? 'Press and hold for more' : 'Right-click for more';
  const conn = connectionMark(props.connection);
  return (
    <aside className="sidebar">
      <LimitMeters account={props.stripAccount} limits={props.limits} stops={props.usageStops} run={props.run} />
      {githubBudgetsShown(props.github, minute).map((b) => (
        <div key={`${b.container ?? ''} ${b.host}`} className={`github-budget muted ${githubBudgetClass(b)}`} title="What is left of the GitHub budget Ledung's pull request checks use (the worst of GitHub's readings). Under 20 % left they run every 10 minutes, under 5 % not until the reset.">
          {githubBudgetLine(b, (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}
        </div>
      ))}
      <MachinePanel machine={props.machine} byId={props.index.byId} onOpen={props.onOpen} run={props.run} />
      <button className={`waiting-entry${isDeskView(props.openId) ? ' open' : ''}${props.waiting ? ' has-items' : ''}`} onClick={() => props.onOpen('waiting')}>
        <span>Waiting for you</span>
        {props.waiting ? <span className="badge">{props.waiting}</span> : <span className="muted">nothing</span>}
      </button>
      <nav className="session-list" data-compact={compact > 1 ? compact : undefined} ref={nav} {...handlers} onKeyDown={onMenuKey}>
        {!props.projects.length && <p className="muted project-empty">No projects yet. Add one in Settings (⚙ below).</p>}
        {groups.map((g) => ({ ...g, isFolded: folded.includes(g.name), view: foldRows(g.rows, { foldedSessions, folded: folded.includes(g.name), openId: props.openId, pending: props.pending }) })).map((g) => (
          <Fragment key={g.name}>
            {projectMarker?.before === g.name && marker}
            <div className={`project-group${drag?.group === 'projects' && drag.id === g.name ? ' dragging' : ''}`}>
              <LockdownFrame level={frameLevel(g.project)}>
                <div className={`project-row${rowMenu?.target === `g:${g.name}` ? ' menu-open' : ''}`} data-menu={`g:${g.name}`}>
                  <button className="fold-caret" aria-expanded={!g.isFolded} aria-label={`${g.isFolded ? 'Unfold' : 'Fold'} ${g.name}`} title={g.isFolded ? 'Show its sessions' : 'Fold its sessions away'} onClick={() => fold(g.name)}>
                    {g.isFolded ? '▸' : '▾'}
                  </button>
                  {g.project ? (
                    <button
                      className={`project-name${props.openId === `p:${g.name}` || (g.project.managerId && props.openId === g.project.managerId) || tabOf(props.openId) === `ps:${g.name}` ? ' open' : ''}`}
                      title={`${g.project.where}${g.project.managerId ? '' : ' · manager not started yet'}
${moreHint}`}
                      onClick={() => props.onOpen(g.project!.managerId ?? `p:${g.name}`)}
                      data-drag="projects"
                      data-drag-id={g.name}
                    >
                      {(() => {
                        // The account over the name, for every project not on this computer's own login (Martin, #394, Ledung question #388).
                        const account = projectAccountShown(g.project.account);
                        const name = <Named colour={g.project.colours.manager}>{g.name}</Named>;
                        return account ? (
                          <span className="project-name-stack">
                            <span className="project-account" title={`Runs on the Claude account ${account}`}>{account}</span>
                            <span className="project-name-text">{name}</span>
                          </span>
                        ) : name;
                      })()}
                    </button>
                  ) : g.name === CHATS ? (
                    <button className={`project-name${props.openId === 'chat' || tabOf(props.openId) === 'chats' ? ' open' : ''}`} title={`Sessions of your own with no project, workflow or manager
${moreHint}`} onClick={() => props.onOpen('chat')}><Named colour={props.chats?.colour ?? null}>Chats</Named></button>
                  ) : <span className="project-name muted">{g.name}</span>}
                  {hiddenChip(g.view.project, g.view.project?.count === 1 ? 'session' : 'sessions')}
                  {countBadge(g.view.project?.pending ?? 0, { project: g.name, sessions: [], from: projectLabel(g.name) })}
                  {g.project && (() => {
                    // Tracker tools waiting for the field their signature goes in (issue #513 part 3): to the project's Signature.
                    const waiting = trackerToolsWaiting(g.project.signature, g.project.trackerTools);
                    if (!waiting.length) return null;
                    const title = `${waiting.map((t) => t.label).join(', ')}: which field gets the signature? Opens ${g.name}'s Signature settings.`;
                    return (
                      <button className="badge-button" title={title} aria-label={title} onClick={() => props.onOpen(`ps:${g.name}/signature`)}>
                        <span className="badge settings-badge">✎ {waiting.length}</span>
                      </button>
                    );
                  })()}
                  {g.project?.devShipMismatch && (() => {
                    // Away mode would hold its documented dev ship (issue #263): to the project's Dev ship command.
                    const title = `The dev ship command ${g.name}'s workflow documents doesn't match its Dev ship command pattern, so away mode holds it. Opens its Manager's powers.`;
                    return (
                      <button className="badge-button" title={title} aria-label={title} onClick={() => props.onOpen(`ps:${g.name}/powers`)}>
                        <span className="badge settings-badge">⚠ dev ship</span>
                      </button>
                    );
                  })()}
                  {g.project && props.workflows[g.name] && (
                    <WorkflowButton
                      counts={workflowButton(props.runs[g.name] ?? [], (id) => props.questions[id]?.status === 'open')}
                      open={props.openId === `wf:${g.name}`}
                      onClick={() => props.onOpen(`wf:${g.name}`)}
                    />
                  )}
                </div>
                {/* Everything of the project one step in under its name, along a guide line from its ▾ (Simon, 2026-11-04:
                    the manager row sat left of the project's, so it didn't read as the project's). */}
                <div className="project-rows">
                {g.name === CHATS && !g.isFolded && (
                  <div className="session-row">
                    <button className={`session-item helper-entry${props.helper?.sessionId && props.openId === props.helper.sessionId ? ' open' : ''}`}
                      title="Ledung's own assistant: questions about Ledung, new projects, settings" onClick={props.onOpenHelper}>
                      <span className="session-text"><span className="session-title"><span className="helper-mark" aria-hidden="true">✦</span> Ledung Helper</span>
                        {props.helper?.setup.phase === 'helper' && <span className="helper-sub">Setting up · step {Math.min(props.helper.setup.index, props.helper.setup.total)} of {props.helper.setup.total}</span>}</span>
                    </button>
                  </div>
                )}
                {g.project && choosing === g.name && (
                  <div className="start-row">
                    <select aria-label={`Profile for a new session in ${g.name}`} value={chosen} onChange={(e) => setChosen(e.target.value)}
                      title="Its session profile: what it gets of your own plugins, MCP servers, tools and settings">
                      <option value="">{g.project.profiles.session ? `Project's: ${g.project.profiles.session}` : "Project's profile"}</option>
                      {(g.project.profileNames ?? props.profiles).map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                    <button className="small primary" onClick={() => { setChoosing(null); props.onStart(g.name, chosen || undefined); }}>Start</button>
                    <button className="small" onClick={() => setChoosing(null)}>Cancel</button>
                  </div>
                )}
                {(() => {
                  const at = markerIn(g.view.rows);
                  return g.view.rows.map((r) => (
                    <Fragment key={r.s.id}>
                      {at?.before === r.s.id && marker}
                      {item(r)}
                      {at?.after === r.s.id && marker}
                    </Fragment>
                  ));
                })()}
                {showsArchivedLink(archivedShown, g.archived, g.isFolded) && (
                  <button className={`archived-link${props.openId === `a:${g.name}` ? ' open' : ''}`} onClick={() => props.onOpen(`a:${g.name}`)}>
                    Archived ({g.archived})
                  </button>
                )}
                </div>
              </LockdownFrame>
            </div>
            {projectMarker?.after === g.name && marker}
          </Fragment>
        ))}
      </nav>
      {rowMenu && menuFor && <RowMenu key={`${rowMenu.target} ${rowMenu.x} ${rowMenu.y}`} label={menuFor.label} x={rowMenu.x} y={rowMenu.y} entries={menuFor.entries} onClose={closeRowMenu} />}
      <div className={`connection ${props.connection}`}>
        <button
          className={`icon settings-cog${isSettingsView(props.openId) ? ' on' : ''}`}
          title={isSettingsView(props.openId) ? 'Close settings (Esc)' : 'Settings: accounts, restart Ledung, add a project'}
          aria-label={isSettingsView(props.openId) ? 'Close settings' : 'Settings'}
          aria-pressed={isSettingsView(props.openId)}
          onClick={() => (isSettingsView(props.openId) ? props.onCloseSettings() : props.onOpen('settings'))}
        >⚙</button>
        {/* Another window of the page, beside the ⚙ (issue #414; icon 1, "Stacked windows", Martin, Ledung question
            #590): the desktop app opens an app window, a browser a new window or tab. */}
        <button
          className="icon new-window"
          title={newWindowTitle(isMacLike(navigator))}
          aria-label="New window"
          onClick={() => openNewWindow(window as unknown as NewWindowHost)}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M7 8V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-3" />
            <rect x="3" y="8" width="13" height="13" rx="2" />
            <path d="M3 12h13" />
          </svg>
        </button>
        {/* Usage and the board are chips here, not buttons at the top (issue #400, Ledung question #393), on one row. The
            connection is the board chip's border, or the Usage chip's when there is no board (Ledung question #397). */}
        <span className="footer-chips">
        <button
          className={`board-chip usage-chip${boardChip(props.board) ? '' : ` ${conn.className}`}${props.openId === 'usage' || props.openId === 'overview' ? ' on' : ''}`}
          title={`${boardChip(props.board) ? '' : `${conn.text} `}Usage: tokens per day, project and model, shared usage, and every live session`}
          aria-pressed={props.openId === 'usage' || props.openId === 'overview'}
          onClick={() => props.onOpen('usage')}
        >Usage{props.overview ? ` · ${formatTokens(props.overview.todayTokens)} today` : ''}</button>
        <BoardChip board={props.board} open={props.openId === 'board' || !!parseThreadOpenId(props.openId)} connection={conn} onClick={() => props.onOpen('board')} />
        {/* The Outbox (issue #513 part 4, open choice 5a): one place across projects, next to Usage and the board. */}
        <button
          className={`board-chip outbox-chip-foot${props.openId === 'outbox' ? ' on' : ''}`}
          title="Outbox: what sessions posted outside Ledung (GitHub, other trackers, the board), the last 30 days"
          aria-pressed={props.openId === 'outbox'}
          onClick={() => props.onOpen('outbox')}
        >Outbox</button>
        </span>
      </div>
    </aside>
  );
});

export function SessionView(props: {
  session: SessionInfo;
  ledung: ReturnType<typeof useLedung>;
  pendingCount: number;
  run: (action: () => Promise<unknown>) => Promise<void>;
  /** The question to scroll to and highlight (issue #61), or null. */
  focusQuestion: number | null;
  /** The message to scroll to and highlight, an attached reply's (issue #369) or a search hit's (issue #446), or null. */
  focusMessage?: number | null;
  /** The search hit was in a tool call or its output (issue #446). */
  focusTool?: boolean;
  /** Opened from Waiting for you with Go to conversation: where Back returns. */
  cameFrom: CameFrom | null;
  onOpenQuestion: (id: number) => void;
  /** Opens Waiting for you on what a session asked (a permission prompt's line, issue #350). */
  onOpenWaitingFor?: (sessionId: string, inChat?: boolean) => void;
  /** Opens a board thread in the Board view. */
  onOpenBoardThread: (repo: string, id: string) => void;
  /** Opens a project's workflow page (issue #310), from a manager's ⚙. */
  onOpenWorkflow: (project: string) => void;
  /** The ← to the list, shown only on a phone (issue #171). */
  onBack: () => void;
  /** Opens a view of the page: the Ledung Helper's cards and step bar lead to forms and settings. */
  onOpen?: (id: string) => void;
}) {
  const { session, ledung, run } = props;
  const isHelper = session.project === HELPER;
  const chip = accountChip(session);
  const profileChipOf = profileChip(session);
  // The step's card waits for the helper's words on that step (acceptance round 1, 6.4 and check 14): a step moved on
  // in the page shows its card once the helper has said the new step's message.
  const waitsForPersonNow = session.status === 'idle' || session.status === 'ended';
  const waitsForPerson = (session.status === 'idle' || session.status === 'ended') && helperHasSpoken(ledung.messages)
    && (ledung.helper?.spokeFor === undefined || ledung.helper.spokeFor === ledung.helper.setup.current);
  const stepCard = isHelper && waitsForPerson && ledung.helper?.setup.phase === 'helper' && ledung.helper.setup.current && ledung.helper.sessionId === session.id
    ? <SetupStepCard key={ledung.helper.setup.current} helper={ledung.helper} run={run} onOpen={(id) => { markBackToSetup(); props.onOpen?.(id); }} />
    : null;
  const openView = props.onOpen;
  const renderCard = useCallback((card: HelperCard, answered: boolean, messageId?: number) => (
    <HelperCardView card={card} answered={answered} projects={ledung.projects} run={run}
      // Answered on the card: Ledung tells the helper so (acceptance round 4, 21); then the pick as their message.
      onSend={(text) => void run(async () => { if (messageId !== undefined) await api.helperCardAnswered(session.id, messageId); await api.send(session.id, text); })} onOpen={(id) => openView?.(id)} />
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ), [session.id, ledung.projects, openView]);
  // Lookups by id and its own sessions from an index built once per list change (issue #233).
  const index = useMemo(() => indexSessions(ledung.sessions), [ledung.sessions]);
  const [showTechnical, setShowTechnical] = useState(() => readTechnical(session.id));
  /** Files opened from links, newest last; empty when the file panel is closed. */
  const [files, setFiles] = useState<string[]>([]);
  const [showUsage, setShowUsage] = useState(false);
  /** On a phone the header is one line; a tap on it shows the rest (issue #171). Desktop shows it all regardless. */
  const [headDetails, setHeadDetails] = useState(false);
  /** Its name being typed in the header (issue #223). */
  const [renaming, setRenaming] = useState(false);
  useEffect(() => setRenaming(false), [session.id]);
  /**
   * The message box keeps its own text, so typing redraws only the box (issue #323); Quote hands its text to the
   * box through this, set by the Composer.
   */
  const quoteInto = useRef<((quoted: string) => void) | null>(null);
  // The composer's 🔑 and 📎, offered at the top of the macros' ＋ menu (issue #186); set by the composer.
  const composerActions = useRef<ComposerActions | null>(null);
  /** The message box, for spots marked on a 3D model (issue #800). */
  const spots: SpotBox = {
    put: (line) => composerActions.current?.put(line),
    take: (line) => composerActions.current?.take(line),
    closed: composerClosed(session) ? `Marking a spot is off: this session ${session.status === 'stopping' ? 'is stopping' : 'has ended'}, so its message box takes no text.` : null,
  };
  const quote = useCallback((who: string, at: number, text: string) => {
    const body = text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
    quoteInto.current?.(`> ${who}, ${formatTime(at)}:\n${body.split('\n').map((l) => `> ${l}`).join('\n')}\n\n`);
  }, []);
  /** The Files pane (issue #225, a test feature), and the file opened from it with the folder it is in. */
  const [pane, setPane] = useState(false);
  // The "N refused calls" list under the header (issue #548), per session visit.
  const [refusedOpen, setRefusedOpen] = useState(false);
  useEffect(() => setRefusedOpen(false), [session.id]);
  const [paneFile, setPaneFile] = useState<{ stack: string[]; folder: PaneFolderKey } | null>(null);
  /** The Workflow pane (2026-11-04): one pane at a time beside the chat, so it and Files close each other. */
  const [flowPane, setFlowPane] = useState(false);
  const hasWorkflow = session.project !== CHATS && !!ledung.workflows[session.project];
  const openFile = useCallback((path: string) => {
    setShowUsage(false);
    setFlowPane(false);
    setPane(false);
    setPaneFile(null);
    setFiles((stack) => [...stack, path]);
  }, []);
  const paneQuestions = useMemo(() => Object.values(ledung.questions), [ledung.questions]);
  /** The side panel's tab; the Browser tab only in the desktop app, for a session that may browse (issue #749). */
  const [paneTab, setPaneTab] = useState<PaneTab>('files');
  const browserAllowed = !isHelper && (ledung.projects.find((p) => p.name === session.project)?.lockdown?.level ?? 'off') === 'off';
  const bridge = useMemo(() => (browserAllowed ? IN_FRAME ? framedBridge() : browserBridge() : null), [browserAllowed]);
  const onBrowser = pane && !!bridge && paneTab === 'browser';
  /** Files and Browser in the header each open the panel on their tab, or close it when it already shows that tab. */
  const togglePane = (tab: 'files' | 'browser') => {
    setShowUsage(false);
    setFiles([]);
    setPaneFile(null);
    setFlowPane(false);
    const showing = pane && (tab === 'browser' ? onBrowser : !onBrowser);
    if (!showing) setPaneTab(tab);
    setPane(!showing);
  };
  /** Opens the panel on the Browser tab, whatever was beside the chat (Simon's review of #749, 2026-12-23). */
  const showBrowser = useCallback(() => {
    setShowUsage(false);
    setFiles([]);
    setPaneFile(null);
    setFlowPane(false);
    setPaneTab('browser');
    setPane(true);
  }, []);
  // A session starting to browse opens its tab by itself, once a turn (browserFollow.ts).
  const follow = useRef<BrowserFollow | null>(null);
  follow.current ??= new BrowserFollow();
  useEffect(() => {
    if (bridge && follow.current!.next(session.id, ledung.messages)) showBrowser();
  }, [bridge, session.id, ledung.messages, showBrowser]);
  const toggleFlowPane = () => {
    setShowUsage(false);
    setFiles([]);
    setPaneFile(null);
    setPane(false);
    setFlowPane((v) => !v);
  };
  const ended = session.status === 'ended';
  const controls = sessionControls({ ...session, replaced: isReplacedManager(session, ledung.projects) });
  // A project's manager whose conversation Claude Code no longer has (#810): the notice offers a new one in its place.
  const managerGone = managerConversationGone(session, ledung.projects.find((p) => p.name === session.project)?.managerId);
  const lock = frameLevel(ledung.projects.find((p) => p.name === session.project));
  // The effort it runs with, beside its model (issue #202).
  const effort = effortShown(session, projectEffort(ledung.projects.find((p) => p.name === session.project), session.role));
  // The session's name colour: its message box (#133) and its own messages (#269).
  const tint = useMemo(() => nameTint(session, withChatsColour(ledung.projects, ledung.chats)), [session.project, session.role, ledung.projects, ledung.chats]);
  // The conversation is memoized (issue #323): what it is given keeps its identity unless what it shows changed.
  // Not a stable callback: MessageList calls it from its own layout effect, before this view's effects would have
  // updated one (review of #323). ledung.loadEarlier itself keeps its identity and reads the shown messages when called (#231).
  const loadEarlier = useCallback(() => run(ledung.loadEarlier), [ledung.loadEarlier]);
  const titleOf = useCallback((id: string) => index.byId.get(id)?.title ?? 'unknown', [index]);
  const openQuestion = useStableCallback(props.onOpenQuestion);
  const openWaitingFor = useStableCallback((id: string, inChat?: boolean) => props.onOpenWaitingFor?.(id, inChat));
  const boardRepo = ledung.board?.projects[session.project]?.repo;
  // A post marked with its board (a project with several, issue #755) opens on that board; otherwise the project's first.
  const openBoardThread = useStableCallback((id: string, repo?: string) => props.onOpenBoardThread(repo ?? boardRepo!, id));

  /** Shows tool calls, remembered like the switch: a search hit in one is jumped to (issue #446). */
  const showTools = useStableCallback(() => {
    if (showTechnical) return;
    try {
      localStorage.setItem(`ledung.technical.${session.id}`, '1');
    } catch {
      // Not remembered; fine.
    }
    setShowTechnical(true);
  });
  /** The conversation search (issue #446): open, hidden on a phone after a jump (kept with its results), or closed. */
  const [search, setSearch] = useState<'open' | 'hidden' | null>(null);
  useEffect(() => setSearch(null), [session.id]);
  const loadBackTo = useCallback((id: number) => ledung.loadBackTo(id), [ledung.loadBackTo]);
  const loadBackInChat = useCallback((id: number) => void ledung.loadBackTo(id), [ledung.loadBackTo]);
  const jumpToHit = (hit: SearchHit) => {
    if (hit.technical) showTools();
    const to = messageHash(session.id, hit.messageId, hit.technical);
    // The same hit again: the address doesn't change, so the chat is scrolled to it here.
    if (location.hash === to) document.querySelector('.mc-focus > *')?.scrollIntoView({ block: 'center' });
    // In place of the address, not a new history entry per hit.
    else location.replace(to);
    if (typeof matchMedia === 'function' && matchMedia(NARROW_QUERY).matches) setSearch('hidden');
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isSearchKey(e)) return;
      e.preventDefault();
      setSearch('open');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const toggleTechnical = () => {
    setShowTechnical((v) => {
      try {
        localStorage.setItem(`ledung.technical.${session.id}`, v ? '0' : '1');
      } catch {
        // Not remembered; fine.
      }
      return !v;
    });
  };
  // Macros (issue #410): the global ones and this project's, as chips in the info bar and by their keybinds. None while
  // the message box takes nothing.
  const takesText = !composerClosed(session);
  const macros = useMemo(() => (takesText ? macrosFor(ledung.macros ?? [], session.project) : []), [ledung.macros, session.project, takesText]);
  const fireMacro = useStableCallback((m: Macro, other: boolean) => {
    const filled = fillMacro(m.text, session);
    if (macroAction(m, filled, other) === 'send') void run(() => api.send(session.id, filled.text));
    else quoteInto.current?.(filled.text);
  });
  useEffect(() => {
    const keyed = macros.filter((m) => m.key);
    if (!keyed.length) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.isComposing || e.defaultPrevented) return;
      const key = keyOf(e);
      const m = key && keyed.find((x) => x.key === key);
      if (!m) return;
      e.preventDefault();
      fireMacro(m, false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [macros]);
  // Ctrl+O toggles tool calls anywhere on the page, the message box included (issue #81).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isToolCallsKey(e)) return;
      e.preventDefault();
      toggleTechnical();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [session.id]);

  return (
    <LockdownFrame level={lock} fill>
      <header className={`session-head${headDetails ? ' details' : ''}`}>
        <button className="phone-back" aria-label="Back to the list" title="Back to the list" onClick={props.onBack}>←</button>
        <div className="session-head-text" onClick={(e) => { if (!(e.target as HTMLElement).closest('a, button')) setHeadDetails((v) => !v); }}>
          <h2>
            <span className={`dot ${waitingToStart(ledung.machine, session) ? 'queued' : statusLook(session)} phone-dot`} title={waitingToStart(ledung.machine, session) ? 'Waiting to start' : statusLabel(session)} />
            {session.role === 'manager' && <span className="chip">Manager</span>}
            {agentChip(session) && <span className="chip" title={agentChip(session)!.title}>{agentChip(session)!.text}</span>}{' '}
            {renaming
              ? <NameEditor value={session.title} label={`New name for ${session.title}`} onDone={() => setRenaming(false)} onSave={(name) => run(() => api.rename(session.id, name))} />
              : <>
                <Named colour={sessionColour(session, withChatsColour(ledung.projects, ledung.chats))}>{session.title}</Named>
                <button className="icon rename" title="Rename" aria-label={`Rename ${session.title}`} onClick={() => setRenaming(true)}>✎</button>
              </>}
          </h2>
          {session.runBlock && session.project !== CHATS && (
            // The run and block it serves (workflow part 3c), linked to the workflow page.
            <div className="muted run-line">
              Workflow:{' '}
              <a href={workflowHash(session.project, session.runBlock.flow)} title="Open the workflow page, where the Runs list shows the run">
                {session.runBlock.run}{session.runBlock.runTitle ? ` "${session.runBlock.runTitle}"` : ''} · {session.runBlock.blockTitle ?? session.runBlock.block}
              </a>
            </div>
          )}
          {session.parentId && (
            <div className="muted started-by">
              Started by{' '}
              <button className="link" onClick={() => (location.hash = `#/s/${session.parentId}`)}>
                {index.byId.get(session.parentId)?.title ?? 'a manager'}
              </button>
            </div>
          )}
          <div className="muted">
            {/* A new session waiting for memory to start (resource limits): not "Ready" (acceptance test, finding 3). */}
            {waitingToStart(ledung.machine, session)
              ? <><span className="dot queued" /> Waiting to start: {waitingToStart(ledung.machine, session)}</>
              : <><span className={`dot ${statusLook(session)}`} /> {statusLabel(session)}</>}
            {session.status === 'queued' && ledung.machine && ledung.machine.line.includes(session.id) ? `: number ${ledung.machine.line.indexOf(session.id) + 1} in line` : ''}
            {session.paused ? ' · Paused' : ''}
            {waitingForReservation(ledung.machine, session) ? <span title={waitingForReservation(ledung.machine, session)!}> · Waiting for its reservation</span> : null}
            {session.priority !== 'normal' ? <> · <span className={`chip prio-${session.priority}`} title={session.priorityNote ?? undefined}>{PRIORITY_LABEL[session.priority]}</span></> : null}
            {ledung.machine?.sessions[session.id] && !ended ? ` · ${formatCores(ledung.machine.sessions[session.id]!.cores)} · ${formatBytes(ledung.machine.sessions[session.id]!.memBytes)}` : ''}
            {session.status === 'ended' && session.endReason ? ` · ${firstLine(session.endReason)}` : ''}
            {' · '}{session.project === CHATS ? 'Chat' : session.project}
            {lock ? <> · <span className={`chip lock ${lock.toLowerCase()}`} title={LOCK_HINT[lock]}>Lockdown {lock}</span></> : null}
            {session.workDir
              ? <> · <span className="mono" title={session.project === CHATS ? `Works in ${session.workDir}` : `Works in ${session.workDir}, not the project folder`}>in {session.workDir.split(/[\\/]/).filter(Boolean).pop()}</span></>
              : null}
            {chip ? <> · <span className="chip" title={chip.title}>{chip.text}</span></> : null}
            {session.model ? ` · ${session.model}` : ''}
            {effort ? <> · <span title={effort.hint}>{effort.text}</span></> : null}
            {/* A Codex session's profile gives it its MCP servers (issue #610); Remote Control is Claude Code's (issue #580). */}
            {profileChipOf ? <> · <span className="chip" title={profileChipOf.title}>{profileChipOf.text}</span></> : null}
            {session.backgroundTasks > 0 ? ` · ${session.backgroundTasks} background task(s)` : ''}
            {session.branch ? <> · <span className="mono">{session.branch}</span></> : null}
            {session.pr ? <> · <a href={session.pr.url} target="_blank" rel="noreferrer noopener" title={`${session.pr.title} — checks ${session.pr.checks}`}>{prLabel(session.pr)}</a></> : null}
            {session.tickets.map((t) => <span key={t.id}> · <a href={t.url} target="_blank" rel="noreferrer noopener">{t.id}</a></span>)}
            {session.remoteControl && agentCan(session.provider).remoteControl ? <> · <RemoteControlLink rc={session.remoteControl} /></> : null}
            {session.refusedCalls ? <> · <RefusedCallsMark count={session.refusedCalls} open={refusedOpen} onToggle={() => setRefusedOpen((v) => !v)} /></> : null}
          </div>
        </div>
        <SessionMenu
          before={<>
            {hasWorkflow && <button className={`small files-toggle${flowPane && hasWorkflow ? ' on' : ''}`} aria-pressed={flowPane && hasWorkflow} title={`${session.project}'s workflow and its runs${session.runBlock ? `, this session's marked` : ''}`} onClick={toggleFlowPane}>Workflow</button>}
            <button className={`small files-toggle${search === 'open' ? ' on' : ''}`} aria-pressed={search === 'open'} title={`Search this whole conversation, also what is not loaded (${SEARCH_KEY})`} onClick={() => setSearch((v) => (v === 'open' ? null : 'open'))}>Search</button>
            <button className={`small files-toggle${pane && !onBrowser ? ' on' : ''}`} aria-pressed={pane && !onBrowser} title="This session's files and what it changed (a test feature)" onClick={() => togglePane('files')}>Files</button>
            {bridge && <button className={`small files-toggle${onBrowser ? ' on' : ''}`} aria-pressed={onBrowser} title="This session's browser: the pages it opens, where you can browse too" onClick={() => togglePane('browser')}>Browser</button>}
          </>}
          session={session}
          project={ledung.projects.find((p) => p.name === session.project) ?? null}
          away={ledung.away}
          sessions={ledung.sessions}
          run={run}
          showTechnical={showTechnical}
          onToggleTechnical={toggleTechnical}
          usage={ledung.overview?.sessions[session.id]?.total ?? null}
          showUsage={showUsage}
          onToggleUsage={() => { setFiles([]); setPane(false); setFlowPane(false); setPaneFile(null); setShowUsage((v) => !v); }}
          onOpenWorkflow={() => props.onOpenWorkflow(session.project)}
        />
        {controls.header.some((c) => c !== 'compacting') && (
          <div className="session-actions">
            {controls.header.includes('startNow') && (
              <button className="primary" title="Start this turn now, above the limit on working sessions" onClick={() => run(() => api.startNow(session.id))}>Start now</button>
            )}
            {controls.header.includes('clear') && <ClearCountdown due={session.clearDue!} restart={session.clearKind === 'restart'} onCancel={() => run(() => api.cancelClear(session.id))} />}
            {/* A manager whose conversation is gone isn't resumed: the notice above its box starts a new one (#810). */}
            {controls.header.includes('resume') && !managerGone && !session.replacedBy && <button className="primary" onClick={() => run(() => api.resume(session.id))}>Resume</button>}
            {controls.header.includes('archive') && (session.archivedAt
              ? <button title="Back into the sidebar, still ended" onClick={() => run(() => api.unarchive(session.id))}>Unarchive</button>
              : <button title="Out of the sidebar, listed under the project's Archived; nothing is deleted" onClick={() => run(() => api.archive(session.id))}>Archive</button>)}
          </div>
        )}
        {controls.header.includes('compacting') && (
          // A line of its own under the header, not in the actions column: a long note there widened that column and
          // squeezed the title to one word per line (issue #214).
          <div className="session-notice">
            <Compacting
              compacting={session.compacting!}
              by={session.compacting!.requester === session.id ? 'the session itself'
                : session.compacting!.requester === 'ledung' ? 'Ledung, to load its updated instructions'
                : `manager "${index.byId.get(session.compacting!.requester)?.title ?? 'a manager'}"`}
            />
          </div>
        )}
        {refusedOpen && !!session.refusedCalls && (
          <div className="session-notice">
            <RefusedCallsList sessionId={session.id} count={session.refusedCalls} onClose={() => setRefusedOpen(false)} />
          </div>
        )}
        {session.accountSwitch && (
          // A line of its own under the header, like the compacting notice: the reason of a failed one can be long.
          <div className="session-notice">
            <AccountSwitchNotice key={session.id} session={session} run={run} />
          </div>
        )}
      </header>
      {props.cameFrom && (
        <div className="came-from">
          <button className="small" onClick={() => history.back()}>← Back to {props.cameFrom === 'question' ? 'the question' : props.cameFrom === 'shots' ? 'the screenshots' : 'the queue'}</button>
          <span className="muted">You came from Waiting for you; the browser's Back goes there too.</span>
        </div>
      )}
      <div className="session-body">
        <div className="chat-column">
          {isHelper && ledung.helper && <HelperStepBar helper={ledung.helper} projects={ledung.projects} run={run} onOpen={(id) => { markBackToSetup(); openView?.(id); }} />}
          <MessageList
            messages={ledung.messages}
            permissions={ledung.permissions}
            showTechnical={showTechnical}
            hasEarlier={ledung.hasEarlier}
            onLoadEarlier={loadEarlier}
            onOpenFile={openFile}
            questions={ledung.questions}
            userName={isHelper && ledung.userName === 'the user' ? 'You' : ledung.userName}
            onQuote={quote}
            titleOf={titleOf}
            sessionId={session.id}
            focusQuestion={props.focusQuestion}
            focusMessage={props.focusMessage ?? null}
            focusTool={props.focusTool}
            onLoadBackTo={loadBackInChat}
            onReveal={showTools}
            onOpenQuestion={openQuestion}
            onOpenWaitingFor={openWaitingFor}
            onOpenBoardThread={boardRepo ? openBoardThread : undefined}
            onShowBrowser={bridge ? showBrowser : undefined}
            tint={tint}
            renderCard={isHelper ? renderCard : undefined}
            assistantName={assistantName(session)}
            noPin={isHelper}
            follow={isHelper}
            turnOpen={isHelper && !waitsForPersonNow}
            // The setup step's own card, once, under the helper's latest words while it waits for the person.
            footer={stepCard ?? undefined}
            footerKey={stepCard ? `${ledung.helper?.setup.current}` : undefined}
          />
          <WorkingIndicator key={session.id} session={session} children={index.childrenOf(session.id)} messages={ledung.messages} waitingToStart={waitingToStart(ledung.machine, session)} plain={isHelper ? helperToolWords : undefined}
            extra={<MacroChips key={session.id} macros={macros} onUse={fireMacro} onEdit={() => (location.hash = '#/settings/macros')}
              actions={[
                { id: 'secret', label: '🔑 Lock a secret…', title: `Type or paste it into a masked field; ${assistantName(session)} gets only its name`, disabled: composerClosed(session), onPick: () => composerActions.current?.secret() },
                { id: 'images', label: '📎 Add images…', title: 'PNG, JPEG, GIF or WebP go as images; any other file is saved in the session\'s folder and its path put in the message (or drop them on the box)', disabled: composerClosed(session), onPick: () => composerActions.current?.images() },
              ]} />} />
          {managerGone && (
            <ManagerGoneNotice key={`gone-${session.id}`} session={session} run={run} onOpen={(id) => openView?.(id)} />
          )}
          {session.replacedBy && (
            <ManagerReplacedNotice to={index.byId.get(session.replacedBy) ?? null} onOpen={() => openView?.(session.replacedBy!)} />
          )}
          <Composer session={session} tint={tint} run={run} quoteInto={quoteInto} actionsInto={composerActions} bangShell={ledung.bangShell} managerGone={managerGone} />
        </div>
        {search && (
          <ChatSearch
            key={session.id}
            sessionId={session.id}
            showTechnical={showTechnical}
            userName={isHelper && ledung.userName === 'the user' ? 'You' : ledung.userName}
            assistantName={assistantName(session)}
            firstLoaded={ledung.messages[0]?.id ?? null}
            hidden={search === 'hidden'}
            loadBackTo={loadBackTo}
            onJump={jumpToHit}
            onClose={() => setSearch(null)}
          />
        )}
        {showUsage && <SessionUsagePanel sessionId={session.id} codex={session.provider === 'codex'} onClose={() => setShowUsage(false)} />}
        {files.length > 0 && (
          <FileViewer
            sessionId={session.id}
            stack={files}
            onOpen={openFile}
            onBack={() => setFiles((stack) => stack.slice(0, -1))}
            onClose={() => setFiles([])}
            spots={spots}
          />
        )}
        {pane && (
          <FilesPane
            session={session}
            bridge={bridge}
            tab={paneTab}
            onTab={setPaneTab}
            sessions={ledung.sessions}
            questions={paneQuestions}
            userName={ledung.userName}
            hidden={paneFile !== null}
            onOpenFile={(path, folder) => setPaneFile({ stack: [path], folder })}
            onOpenQuestion={props.onOpenQuestion}
            onClose={() => setPane(false)}
          />
        )}
        {flowPane && hasWorkflow && (
          <LoadFailed>
            <Suspense fallback={<aside className="file-panel workflow-pane"><p className="muted page-body">Loading the workflow…</p></aside>}>
              <WorkflowPane session={session} liveRuns={ledung.runs[session.project]} connected={ledung.hellos} sessions={ledung.sessions} onClose={() => setFlowPane(false)} />
            </Suspense>
          </LoadFailed>
        )}
        {pane && paneFile && (
          <FileViewer
            sessionId={session.id}
            stack={paneFile.stack}
            folder={paneFile.folder}
            backToPane
            onOpen={(path) => setPaneFile((f) => f && { ...f, stack: [...f.stack, path] })}
            onSwap={(path) => setPaneFile((f) => f && { ...f, stack: [...f.stack.slice(0, -1), path] })}
            onBack={() => setPaneFile((f) => (f && f.stack.length > 1 ? { ...f, stack: f.stack.slice(0, -1) } : null))}
            onClose={() => { setPaneFile(null); setPane(false); }}
            spots={spots}
          />
        )}
      </div>
    </LockdownFrame>
  );
}

/**
 * A session's ⚙ at the top right of its header (issue #81): its settings in a panel anchored to the cog,
 * where a manager's Away control was. Away stays visible beside the cog while it is on.
 */
function SessionMenu(props: {
  session: SessionInfo;
  /** Its project, for a manager's Workflow button (issue #310); null once the project is removed. */
  project: ProjectInfo | null;
  away: AwayInfo | null;
  /** Every session: the away control names the managers not in Auto (issue #816). */
  sessions: readonly SessionInfo[];
  run: (action: () => Promise<unknown>) => Promise<void>;
  showTechnical: boolean;
  onToggleTechnical: () => void;
  /** The session's tokens so far, or null before the usage is known. */
  usage: number | null;
  showUsage: boolean;
  onToggleUsage: () => void;
  /** Shown left of the cog: the Files pane's button (issue #225). */
  before?: ReactNode;
  /** A manager's project's workflow page (issue #310). */
  onOpenWorkflow: () => void;
}) {
  const { session, run } = props;
  const [open, setOpen] = useState(false);
  const corner = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const cog = useRef<HTMLButtonElement>(null);
  const menu = sessionControls(session).menu;
  const ended = session.status === 'ended';
  /** After a button that acts (Usage, Pause, Stop): the menu has done its job. */
  const thenClose = (action: () => void) => () => { setOpen(false); action(); };

  useEffect(() => {
    if (!open) return;
    // The first control takes the focus, so the menu works from the keyboard at once.
    panel.current?.querySelector<HTMLElement>('select:not(:disabled), input, button')?.focus();
    // The cog and the away marker are inside the corner, so their own press toggles instead of closing here.
    const onDown = (e: PointerEvent) => { if (!corner.current?.contains(e.target as Node)) setOpen(false); };
    // Capture, so the menu sees Escape before any page-wide handler (Settings', issue #78) and marks it used.
    const onKey = (e: KeyboardEvent) => {
      if (!escapeClosesMenu(e)) return;
      e.preventDefault();
      setOpen(false);
      cog.current?.focus();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  return (
    <div className="session-corner" ref={corner}>
      {props.before}
      {session.role === 'manager' && props.away && <AwayMarker away={props.away} onClick={() => setOpen(true)} />}
      <button
        ref={cog}
        className={`icon settings-cog${open ? ' on' : ''}`}
        title={`Session settings: ${session.role === 'manager' ? 'away, ' : ''}permissions, tool calls, usage, pause and stop`}
        aria-label="Session settings"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? 'session-menu' : undefined}
        onClick={() => setOpen(!open)}
      >⚙</button>
      {open && (
        <div className="session-menu" id="session-menu" role="dialog" aria-label="Session settings" ref={panel}>
          {menu.includes('away') && (
            <div className="menu-row away-row">
              <span className="menu-label">Away</span>
              <AwayPanel away={props.away} sessions={props.sessions} run={run} codex={session.provider === 'codex'} />
            </div>
          )}
          {session.role === 'manager' && props.project && (
            <button className="menu-row" onClick={thenClose(props.onOpenWorkflow)}>Workflow</button>
          )}
          {menu.includes('permissions') && (
            <label className="mode menu-row" title={MODE_HINT[session.permissionMode]}>
              <span className="menu-label">Permissions</span>
              <select
                value={session.permissionMode}
                disabled={ended || session.status === 'stopping'}
                onChange={(e) => run(() => api.setPermissionMode(session.id, e.target.value as PermissionMode))}
              >
                {PERMISSION_MODES.map((m) => (
                  <option key={m} value={m} title={MODE_HINT[m]}>{MODE_LABEL[m]}</option>
                ))}
              </select>
            </label>
          )}
          {menu.includes('priority') && (
            <label className="mode menu-row" title={session.priorityNote ?? 'Who goes first when sessions wait for a free place'}>
              <span className="menu-label">Priority</span>
              <select value={session.priority} disabled={ended} onChange={(e) => run(() => api.setPriority(session.id, e.target.value as Priority))}>
                {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
              </select>
            </label>
          )}
          {menu.includes('toolCalls') && (
            <label className="toggle menu-row">
              <input type="checkbox" checked={props.showTechnical} onChange={props.onToggleTechnical} /> Show tool calls
              <kbd title="Works anywhere on this page, the message box included">{TOOL_CALLS_KEY}</kbd>
            </label>
          )}
          {menu.includes('usage') && (
            <button className={`menu-row${props.showUsage ? ' on' : ''}`} onClick={thenClose(props.onToggleUsage)}>
              Usage{props.usage != null ? ` · ${formatTokens(props.usage)}` : ''}
            </button>
          )}
          {(menu.includes('pause') || menu.includes('stop')) && (
            <div className="menu-row menu-buttons">
              {menu.includes('pause') && (
                <button
                  title={session.paused ? 'Let it go on' : !agentCan(session.provider).pauseHolds
                    // What a pause does to a Codex session (#609, Martin's choice P "b"): its running turn is interrupted.
                    ? 'Ends the running turn at once: the command running now finishes, nothing more runs, and no new turn starts. On Resume the session is told to pick up where it stopped'
                    : 'The command running now finishes; the next tool call waits, and no new turn starts'}
                  onClick={thenClose(() => void run(() => api.setPaused(session.id, !session.paused)))}
                >
                  {session.paused ? 'Resume' : 'Pause'}
                </button>
              )}
              {menu.includes('stop') && <button onClick={thenClose(() => void run(() => api.stop(session.id)))}>Stop</button>}
            </div>
          )}
          <SecretsInMenu session={session} run={run} />
          {showsMcp(session) && <McpServers sessionId={session.id} />}
          {menu.includes('version') && (
            <div className="menu-row menu-info">
              <span className="menu-label">Claude Code</span>
              <span className="mono">{session.claudeVersion}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A running session's MCP servers in its ⚙ menu, each with Reconnect (issue #118): asked of Claude Code
 * each time the menu opens. Reconnect restarts that server in the session, which keeps its conversation.
 */
function McpServers({ sessionId }: { sessionId: string }) {
  const [servers, setServers] = useState<McpServerInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    api.mcpServers(sessionId).then((s) => current && setServers(s), (e: Error) => current && setError(e.message));
    return () => { current = false; };
  }, [sessionId]);
  const reconnect = async (name: string) => {
    setBusy(name);
    setError(null);
    try {
      setServers(await api.reconnectMcp(sessionId, name));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="menu-row mcp-row">
      <span className="menu-label">MCP servers</span>
      {servers === null && !error && <span className="muted">Asking Claude Code…</span>}
      {servers?.length === 0 && <span className="muted">None.</span>}
      {!!servers?.length && (
        <ul className="mcp-servers">
          {servers.map((s) => (
            <li key={s.name} title={[s.version, s.tools ? `${s.tools} tool${s.tools === 1 ? '' : 's'}` : '', s.error].filter(Boolean).join(' · ') || undefined}>
              <span className={`dot mcp-${s.status}`} />
              <span className="mono">{s.name}</span>
              <span className="muted">{MCP_STATUS_LABEL[s.status] ?? s.status}</span>
              {s.canReconnect
                ? <button className="small" disabled={busy !== null} onClick={() => void reconnect(s.name)}>{busy === s.name ? 'Reconnecting…' : 'Reconnect'}</button>
                : <span className="muted" title="Ledung's own tool server, inside Ledung">Ledung's</span>}
            </li>
          ))}
        </ul>
      )}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

/** Session ⚙ → Secrets (issue #468), read when the menu opens. */
function SecretsInMenu({ session, run }: { session: SessionInfo; run: (action: () => Promise<unknown>) => Promise<void> }) {
  const [secrets] = useSessionSecrets(session.id);
  return <SessionSecretsMenu sessionId={session.id} secrets={secrets} running={session.status !== 'ended' && session.status !== 'stopping'} run={run} />;
}

/** What the macros' ＋ menu can ask of the composer (issue #186). */
type ComposerActions = { secret: () => void; images: () => void } & Pick<SpotBox, 'put' | 'take'>;

function Composer({ session, tint, run, quoteInto, actionsInto, bangShell, managerGone = false }: {
  session: SessionInfo;
  /** A manager whose conversation is gone (#810): what is sent waits for the new manager instead of resuming it. */
  managerGone?: boolean;
  /** The shell a "!" command runs in on this computer (issue #212). */
  bangShell: string;
  /** The name colour of whom you are writing to (issue #133); undefined: the accent, no tint. */
  tint: CSSProperties | undefined;
  run: (action: () => Promise<unknown>) => Promise<void>;
  /** Set here to what Quote calls with its text (issue #323). */
  quoteInto: RefObject<((quoted: string) => void) | null>;
  /** Set here to the 🔑 and 📎 actions, which the macros' ＋ menu offers (issue #186). */
  actionsInto: RefObject<ComposerActions | null>;
}) {
  const to = composerTo(session);
  const typing = usePlainTyping();
  // The box's own text, kept per session in this browser (issues #73, #323).
  const [text, setText, saveNow] = useDraft(session.id);
  // An ended session that can be resumed takes messages: sending resumes it (idle stop and archive).
  const resumable = session.status === 'ended' && !!conversationId(session);
  const ended = composerClosed(session);
  const stoppable = canInterrupt(session);
  const { box, area, style, grip } = useComposerHeight();
  // Locked secrets (issue #468): the 🔑 by a selection, the chip being edited, the masked field by Send.
  const [secrets] = useSessionSecrets(session.id);
  const [selection, setSelection] = useState<{ start: number; end: number; left: number; top: number } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [masked, setMasked] = useState<number | null>(null);
  const running = session.status !== 'ended' && session.status !== 'stopping';
  const noteSelection = useCallback(() => {
    const a = area.current;
    const range = a && !ended && document.activeElement === a ? lockRange(a.value, a.selectionStart, a.selectionEnd) : null;
    if (!a || !range) return setSelection(null);
    const p = caretPoint(a, range.end);
    // Just under the selection's end, kept inside the box.
    const left = a.offsetLeft + Math.min(Math.max(p.left, 4), a.clientWidth - 36);
    const top = a.offsetTop + Math.min(Math.max(p.top + 2, 4), a.clientHeight - 30);
    setSelection({ ...range, left, top });
  }, [ended]);
  useEffect(() => {
    document.addEventListener('selectionchange', noteSelection);
    return () => document.removeEventListener('selectionchange', noteSelection);
  }, [noteSelection]);
  const lockSelected = () => {
    const a = area.current;
    if (!a || !selection) return;
    const current = a.value;
    const value = current.slice(selection.start, selection.end);
    const name = suggestSecretName(current.slice(0, selection.start), value, secrets.map((s) => s.name));
    // Out of the box and the saved draft at once, before Ledung has answered.
    const locked = lockInDraft(localStorage, session.id, current, selection, name);
    saveNow(locked.text);
    setSelection(null);
    requestAnimationFrame(() => a.setSelectionRange(locked.caret, locked.caret));
    void run(async () => {
      try {
        const info = await api.addSecret(session.id, { name, value, lifetime: 'session' });
        setEditing(info.id);
      } catch (e) {
        // Not locked: the text goes back as it was typed.
        setText((t) => t.split(`[🔑 ${name}]`).join(value));
        throw e;
      }
    });
  };
  const chips = chipsFor(text, secrets);
  const editingSecret = editing ? secrets.find((s) => s.id === editing) : undefined;
  const showChips = !editingSecret && masked === null && (chips.known.length > 0 || chips.missing.length > 0);
  useEffect(() => {
    quoteInto.current = (quoted) => {
      setText((d) => (d.trim() ? `${d.trimEnd()}\n\n${quoted}` : quoted));
      area.current?.focus();
    };
    return () => {
      quoteInto.current = null;
    };
  }, []);
  // A chat just started opens with the message box focused (issue #211).
  useEffect(() => { if (session.project === CHATS && session.title === 'New chat' && !conversationId(session)) area.current?.focus(); }, [session.id]);
  // A "!" line that matches the sensitive list, waiting for the person's yes (decision 3 of #212).
  const [ask, setAsk] = useState<{ command: string; rule: string } | null>(null);
  const command = bangCommand(text);
  const runShell = async (c: string, confirmed: boolean) => {
    const t = text;
    setText('');
    setAsk(null);
    await run(async () => {
      try {
        await api.shell(session.id, c, confirmed);
      } catch (e) {
        setText(t);
        throw e;
      }
    });
  };
  // Images pasted, dropped or picked for the next message (issue #128), already scaled down to fit.
  const [images, setImages] = useState<{ key: number; blob: Blob; url: string; id?: string }[]>([]);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const imageKey = useRef(0);
  // They belong to the message being written to this session, not to the next session opened.
  useEffect(() => setImages([]), [session.id]);
  /**
   * Where a marked spot's line goes (issue #800), kept here since a changed box forgets its cursor and focusing it would
   * bring up a phone's keyboard. Null: at the box's own cursor. A draft never touched has its cursor at the start: its end.
   */
  const lineAt = useRef<number | null>(Infinity);
  const editLine = (edit: typeof putLine, line: string) => {
    const a = area.current;
    if (!a || ended) return;
    const next = edit(a.value, lineAt.current ?? a.selectionEnd, line);
    lineAt.current = next.caret;
    saveNow(next.text);
  };
  // The ＋ menu's 🔑 and 📎 do what the buttons beside Send did (issue #186), except that 🔑 opens the masked field
  // rather than toggling it: picked from a menu, it is never meant as "close".
  actionsInto.current = {
    secret: () => {
      if (ended) return;
      setEditing(null);
      setMasked((m) => m ?? area.current?.selectionStart ?? text.length);
    },
    images: () => { if (!ended) picker.current?.click(); },
    put: (line) => editLine(putLine, line),
    take: (line) => editLine(takeLine, line),
  };
  const addImages = (files: File[]) => void run(async () => {
    const room = MAX_CHAT_IMAGES - images.length;
    if (files.length > room) throw new Error(`At most ${MAX_CHAT_IMAGES} images per message.`);
    // Each that can be sent is added; what can't is said, together, after.
    const refused: string[] = [];
    for (const file of files) {
      try {
        const blob = await prepareImage(file);
        const url = await dataUrl(blob);
        setImages((list) => (list.length < MAX_CHAT_IMAGES ? [...list, { key: ++imageKey.current, blob, url }] : list));
      } catch (e) {
        refused.push((e as Error).message);
      }
    }
    if (refused.length) throw new Error(refused.join(' '));
  });
  // Any other file dropped or picked (issue #339): Ledung saves a copy in the session's folder and its path goes into
  // the box where the caret was, one after another. Saved for the session it was dropped on, also if another is open by then.
  // The box is drawn anew for each session (SessionView's key), so a box left behind is marked here when it goes; its
  // late path then goes to the end of that session's saved draft, which the box wrote when it went (self-check, #339).
  const sessionNow = useRef<string | null>(session.id);
  sessionNow.current = session.id;
  useEffect(() => {
    sessionNow.current = session.id;
    return () => { sessionNow.current = null; };
  }, [session.id]);
  const dropAt = useRef<number | null>(null);
  const [saving, setSaving] = useState(0);
  const putPath = (sessionId: string, token: string) => {
    if (sessionId !== sessionNow.current || !area.current) {
      const draft = readDraft(localStorage, sessionId);
      writeDraft(localStorage, sessionId, insertAt(draft, draft.length, token).text);
      return;
    }
    const current = area.current?.value ?? text;
    const put = insertAt(current, dropAt.current ?? current.length, token);
    saveNow(put.text);
    dropAt.current = put.caret;
    requestAnimationFrame(() => area.current?.setSelectionRange(put.caret, put.caret));
  };
  const addDrops = (files: File[]) => void run(async () => {
    const sessionId = session.id;
    const a = area.current;
    dropAt.current = a ? a.selectionEnd : null;
    // Each that can be saved is; what can't is said, together, after.
    const refused: string[] = [];
    for (const file of files) {
      const problem = dropProblem(file);
      if (problem) {
        refused.push(problem);
        continue;
      }
      setSaving((n) => n + 1);
      try {
        const { path } = await api.uploadDrop(sessionId, file, file.name);
        putPath(sessionId, dropToken(path));
      } catch (e) {
        refused.push(`${file.name || 'A file'}: ${(e as Error).message}`);
      } finally {
        setSaving((n) => n - 1);
      }
    }
    if (refused.length) throw new Error(refused.join(' '));
  });
  /** Dropped or picked: PNG, JPEG, GIF and WebP go as images, as before; every other file is saved and its path put in. */
  const addFiles = (files: File[]) => {
    const { images: pictures, others } = splitDropped(files);
    if (pictures.length) addImages(pictures);
    if (others.length) addDrops(others);
  };
  const removeImage = (key: number) => setImages((list) => list.filter((i) => i.key !== key));
  const send = async () => {
    const t = text;
    const sending = images;
    // "!cmd" runs in the session's folder; its output goes to Claude as context (issue #212).
    if (command && !sending.length) {
      await run(async () => {
        const check = await api.shellCheck(session.id, command);
        if (check.refused) throw new Error(check.refused);
        if (check.rule) setAsk({ command, rule: check.rule });
        else await runShell(command, false);
      });
      return;
    }
    if (!t.trim() && !sending.length) return;
    setText('');
    setImages([]);
    await run(async () => {
      try {
        // Uploaded one by one, then the message names them; Ledung checks each again. One already uploaded keeps its
        // name, so sending again after a refusal doesn't upload it twice.
        for (const i of sending) i.id ??= (await api.uploadImage(session.id, i.blob)).id;
        await api.send(session.id, t, sending.map((i) => i.id!));
      } catch (e) {
        giveBack(localStorage, session.id, t);
        setImages((since) => [...sending, ...since]);
        throw e;
      }
    });
  };
  return (
    <div
      className={`composer${tint ? ' tinted' : ''}${dragging ? ' dropping' : ''}`} style={tint} ref={box}
      onDragOver={(e) => {
        if (ended || ![...e.dataTransfer.types].includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={(e) => {
        setDragging(false);
        if (ended || !e.dataTransfer.files.length) return;
        e.preventDefault();
        addFiles([...e.dataTransfer.files]);
      }}
    >
      {grip}
      {editingSecret && (
        <SecretEditor
          sessionId={session.id} secret={editingSecret} running={running} run={run}
          onRenamed={(from, to) => saveNow(renameToken(area.current?.value ?? text, from, to))}
          onRemoved={(name) => { saveNow(renameToken(area.current?.value ?? text, name, null)); setEditing(null); }}
          onClose={() => { setEditing(null); area.current?.focus(); }}
        />
      )}
      {masked !== null && !editingSecret && (
        <MaskedSecret
          sessionId={session.id} taken={secrets.map((s) => s.name)} run={run}
          onLocked={(name) => {
            const put = insertToken(area.current?.value ?? text, masked, name);
            saveNow(put.text);
            setMasked(null);
            requestAnimationFrame(() => { area.current?.focus(); area.current?.setSelectionRange(put.caret, put.caret); });
          }}
          onClose={() => { setMasked(null); area.current?.focus(); }}
        />
      )}
      {selection && <SelectionKey left={selection.left} top={selection.top} onLock={lockSelected} />}
      {(session.shell || ask || command || showChips || images.length > 0 || saving > 0) && (
      <div className="bang-strips">
      {showChips && <SecretChips known={chips.known} missing={chips.missing} onOpen={setEditing} />}
      {session.shell && (
        <div className="bang-running" role="status">
          <span>Running <code>!{session.shell.command}</code>…</span>
          <button className="small" onClick={() => void run(() => api.shellStop(session.id))}>Stop</button>
        </div>
      )}
      {ask && (
        <div className="bang-ask" role="alert">
          <span>{bangAsk(ask.rule)}</span>
          <button className="small primary" onClick={() => void runShell(ask.command, true)}>Run</button>
          <button className="small" onClick={() => setAsk(null)}>Cancel</button>
        </div>
      )}
      {command && !ask && <div className="bang-hint muted">{bangHint(bangShell, session.runner)}</div>}
      {saving > 0 && <div className="bang-hint muted" role="status">Saving {saving === 1 ? 'a file' : `${saving} files`} into the session's folder…</div>}
      {images.length > 0 && (
        <div className="composer-images">
          {images.map((i, n) => (
            <span key={i.key} className="composer-image">
              <img src={i.url} alt={`Image ${n + 1}`} />
              <button className="composer-image-remove" title="Remove this image" aria-label={`Remove image ${n + 1}`} onClick={() => removeImage(i.key)}>✕</button>
            </span>
          ))}
          <span className="composer-images-hint muted">{SECRETS_HINT}</span>
        </div>
      )}
      </div>
      )}
      <textarea {...typing}
        ref={area}
        style={style}
        value={text}
        disabled={ended}
        placeholder={ended ? 'This session has ended.' : managerGone ? 'This manager can\'t be resumed; what you send here waits for the new manager.' : resumable ? 'This session has ended; sending a message resumes it.' : coarsePointer() ? `Message ${to}` : `Message ${to} (Enter to send, Shift+Enter for a new line)`}
        onFocus={() => (lineAt.current = null)}
        onChange={(e) => {
          lineAt.current = null;
          setText(e.target.value);
          setAsk(null);
        }}
        onSelect={noteSelection}
        onBlur={() => setSelection(null)}
        onPaste={(e) => {
          // A pasted image (a Win+Shift+S screenshot) is added above the box; text pastes as usual (issue #128).
          const found = imageFiles(e.clipboardData.files);
          if (!found.length) return;
          e.preventDefault();
          addImages(found);
        }}
        onKeyDown={(e) => {
          if (enterSends({ key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, isComposing: e.nativeEvent.isComposing }, coarsePointer())) {
            e.preventDefault();
            void send();
          }
        }}
        rows={3}
      />
      {/* The stop sign sits on top of Send, no wider than it, and greys out when there is nothing to interrupt (issue #89). */}
      <div className="composer-buttons">
        <button
          className="stop-sign"
          aria-label="Interrupt"
          title={stoppable ? 'Interrupt' : 'Interrupt: nothing to interrupt now'}
          disabled={!stoppable}
          onClick={() => void run(() => api.interrupt(session.id))}
        >
          STOP
        </button>
        <div className="send-row">
          <input
            ref={picker} type="file" hidden multiple
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = '';
              if (files.length) addFiles(files);
            }}
          />
          <button
            className="primary"
            disabled={ended || (!text.trim() && !images.length) || (!!command && !images.length && !!session.shell)}
            onClick={() => void send()}
          >{command && !images.length ? 'Run' : 'Send'}</button>
        </div>
      </div>
    </div>
  );
}

/**
 * A session's account switch (issue #395): "Switches to … when this turn ends" with Switch now, which asks first as
 * it stops what the session is doing; or a failed one with its reason and Try again.
 */
function AccountSwitchNotice({ session, run }: { session: SessionInfo; run: (f: () => Promise<unknown>) => void }) {
  const [asking, setAsking] = useState(false);
  const state = switchState(session);
  if (!state) return null;
  const to = accountName(session.accountSwitch!.to);
  if (state.kind === 'failed') {
    return (
      <div className="account-switch failed" role="status">
        <span><strong>{state.text}</strong> <span className="account-switch-reason">{reasonParts(state.reason).map((p, i) => (p.code ? <code key={i}>{p.text}</code> : p.text))}</span></span>
        <button className="small" title={`Switch to ${to} at its next quiet moment`} onClick={() => run(() => api.accountSwitch(session.id, 'retry'))}>Try again</button>
      </div>
    );
  }
  // Switch now only while it waits: one under way is already switching, and a stopping one resumes on the new account.
  const live = session.status !== 'ended' && session.status !== 'stopping' && !!conversationId(session) && !session.accountSwitch?.underWay;
  return (
    <div className="account-switch" role="status">
      {asking ? (
        <>
          <span>This stops what it's doing now and resumes it on {to}; its conversation and open questions are kept.</span>
          <span className="account-switch-buttons">
            <button className="primary small" onClick={() => { setAsking(false); run(() => api.accountSwitch(session.id, 'now')); }}>Switch now</button>
            <button className="small" onClick={() => setAsking(false)}>Cancel</button>
          </span>
        </>
      ) : (
        <>
          <span>{state.text}.</span>
          {live && <button className="small" title="Switch at once, stopping what it is doing" onClick={() => setAsking(true)}>Switch now</button>}
        </>
      )}
    </div>
  );
}

/**
 * A manager whose conversation Claude Code no longer has (#810; Simon, 2026-12-23, question #3856 "a — Say so, with a
 * button"): why, and Start a new manager, which takes its name and what waits for it and opens it. Never by itself (#718).
 */
function ManagerGoneNotice({ session, run, onOpen }: { session: SessionInfo; run: (f: () => Promise<unknown>) => void; onOpen: (id: string) => void }) {
  const [starting, setStarting] = useState(false);
  // Where the old chat goes, said for this browser: the sidebar's Archived (N) is off unless switched on (#810 acceptance
  // round 1, point 5).
  const [archivedShown] = useArchivedLink();
  return (
    <div className="manager-gone" role="status">
      <span><strong>{MANAGER_GONE_WORDS}</strong> A new manager keeps its name and gets every message sent to this one since its last reply, including what you write here now; it starts without this one's context, so it reads the project's notes and its memory first. This chat is then archived, nothing deleted{archivedShown ? ": it is under the project's Archived in the sidebar." : '. To open it again later, switch on Show "Archived" in the sidebar in Settings.'}</span>
      <button className="primary small" disabled={starting} onClick={() => {
        setStarting(true);
        run(async () => {
          try {
            onOpen((await api.newManager(session.id)).id);
          } finally {
            setStarting(false);
          }
        });
      }}>{starting ? 'Starting…' : 'Start a new manager'}</button>
    </div>
  );
}

/**
 * A manager replaced because its conversation was gone (#810, code review): its box is closed, and this says where its
 * messages, answers and open questions went.
 */
function ManagerReplacedNotice({ to, onOpen }: { to: SessionInfo | null; onOpen: () => void }) {
  return (
    <div className="manager-gone" role="status">
      <span><strong>This manager was replaced{to ? ` by "${to.title}"` : ''}</strong> because Claude Code no longer has its conversation. The new manager got every message and answer sent to this one since its last reply, and its open questions; write to it instead.</span>
      <button className="small" onClick={onOpen}>Open the new manager</button>
    </div>
  );
}

/** A clear (clear_session) or a manager's own restart (restart_self, issue #597) counting down, with Cancel. */
function ClearCountdown({ due, restart, onCancel }: { due: number; restart: boolean; onCancel: () => void }) {
  // The page's shared clock (issue #233).
  const now = useNow(500);
  const left = Math.max(0, Math.ceil((due - now) / 1000));
  if (restart) {
    return (
      <span className="clear-countdown" role="status">
        {left > 0 ? `Restarting the session in ${left} s` : 'Restarting the session…'}{' '}
        <button className="primary" title="Keep it running as it is; the session is told" onClick={onCancel}>Cancel restart</button>
      </span>
    );
  }
  return (
    <span className="clear-countdown" role="status">
      {left > 0 ? `Clearing the conversation in ${left} s` : 'Clearing the conversation…'}{' '}
      <button className="primary" title="Keep the conversation; whoever asked for the clear is told" onClick={onCancel}>Cancel clear</button>
    </span>
  );
}

/**
 * A compact under way (compact_session, compact_self) and for how long. No Cancel: nothing is lost
 * (decided 2026-10-13); Interrupt ends it. The note is shown as the requester's, never as the user's words.
 */
function Compacting({ compacting, by }: { compacting: CompactingInfo; by: string }) {
  const now = useNow(1000);
  const secs = Math.max(0, Math.floor((now - compacting.startedAt) / 1000));
  const time = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  const title = `Compact requested by ${by}${compacting.note ? `. Note for the summary: ${compacting.note}` : ''}`;
  return (
    <span className="compacting" role="status" title={title}>
      Compacting… {time}
      {compacting.note && <span className="compacting-note">Note from {by}: {compacting.note}</span>}
    </span>
  );
}

/** A manager's Remote Control (#19): its link on claude.ai, or why there is none. */
function RemoteControlLink({ rc }: { rc: RemoteControlInfo }) {
  if (rc.state === 'unavailable') return <span title={rc.error ?? undefined}>Remote Control unavailable</span>;
  if (!rc.url) return <span>Remote Control starting…</span>;
  const bridge = rc.bridge ? ` (bridge ${rc.bridge})` : '';
  return <a href={rc.url} target="_blank" rel="noreferrer noopener" title={`Remote Control on${bridge}: this manager in the Claude app or on claude.ai`}>Remote Control</a>;
}

/** Why the session's reservation waits in the resource line (resource limits round 2, "What is shown"); null: it doesn't. */
function waitingForReservation(machine: MachineInfo | null, session: SessionInfo): string | null {
  if (session.status === 'ended') return null;
  return machine?.resources?.line.find((l) => l.kind === 'job' && l.sessionId === session.id)?.reason ?? null;
}

/** Why a new session hasn't started yet, when it waits in the resource line for memory; null otherwise. */
function waitingToStart(machine: MachineInfo | null, session: SessionInfo): string | null {
  if (session.status !== 'starting') return null;
  return machine?.resources?.line.find((l) => l.kind === 'session' && l.sessionId === session.id)?.reason ?? null;
}
