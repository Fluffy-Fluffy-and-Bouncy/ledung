// The page's live view of Ledung: sessions, pending permissions and the open session's messages,
// kept up to date over the live connection.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AccountChoices, ClaudeUpdateStatus, CodexStatus, AccountInfoView, DefaultAccountView, ChatsInfo, AwayInfo, ConfigStatus, HeldFolder, BoardStatus, GitHubBudget, LimitInfo, UsageStopInfo, SignInProblem, SignInCommands, MachineInfo, Overview, PermissionInfo, ProjectInfo, QuestionInfo, NewComputerInfo, LinkPairingInfo, DesktopAppInfo, RemoteStatus, ServerEvent, SessionInfo, SourceOffer } from '../../src/shared/protocol.ts';
import type { HelperInfo } from '../../src/shared/setup.ts';
import type { OrderInfo } from '../../src/shared/orders.ts';
import type { Macro } from '../../src/shared/macros.ts';
import type { FlowRun } from '../../src/shared/flow-run.ts';
import type { ComputerInfo } from '../../src/shared/computers.ts';
import { api, connectionHello, openConnection, setReconnect } from './api.ts';
import { OpenSession, viewFor, type OpenSessionView } from './openSession.ts';
import { secretsChanged } from './secretLock.ts';
import { draftChanged } from './requestDraft.ts';
import { sideChatEvent } from './sideChat.ts';
import { pollWhileShown } from './pollShown.ts';
import { retryConnection } from './reconnect.ts';
import { withArchived, withNamed, withSession, type KnownSessions } from '../../src/shared/hello-sessions.ts';
import { withHistory } from './waitingLists.ts';

export type Connection = 'connecting' | 'open' | 'closed';

export function useLedung(openSessionId: string | null) {
  const [connection, setConnection] = useState<Connection>('connecting');
  /** True once the first full list (hello) has arrived; before that, questions and permissions are just empty. */
  const [loaded, setLoaded] = useState(false);
  /** The sessions, and the archived ones hello only counted, by project (issue #229); none once loadArchived ran. */
  const [{ sessions, olderArchived }, setKnown] = useState<KnownSessions>({ sessions: [], olderArchived: {} });
  /** When the last hello came, on this computer's clock: a session made before it that the page lacks was counted. */
  const helloAtRef = useRef(0);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [permissions, setPermissions] = useState<Record<string, PermissionInfo>>({});
  const [view, setView] = useState<OpenSessionView>({ sessionId: null, messages: [], hasEarlier: false });
  // Only the shown session's own messages: right after a switch the view still holds the previous chat's (issue #328).
  const { messages, hasEarlier } = viewFor(view, openSessionId);
  const [canRestart, setCanRestart] = useState(false);
  /** How many times hello has arrived: a new one after a restart means Ledung is back. */
  const [hellos, setHellos] = useState(0);
  /** Ledung came back as another release than this page was loaded from; the page offers a reload. */
  const [updated, setUpdated] = useState(false);
  const [userName, setUserName] = useState('you');
  /** The running version and its source, for Settings → About (issue #332). */
  const [source, setSource] = useState<SourceOffer | null>(null);
  const [questions, setQuestions] = useState<Record<number, QuestionInfo>>({});
  const [limits, setLimits] = useState<LimitInfo[]>([]);
  const [usageStops, setUsageStops] = useState<UsageStopInfo[]>([]);
  const [macros, setMacros] = useState<Macro[]>([]);
  const [signedOut, setSignedOut] = useState<SignInProblem[]>([]);
  const [claudeProblem, setClaudeProblem] = useState<string | null>(null);
  const [claudeLooked, setClaudeLooked] = useState<string[]>([]);
  // Claude Code behind the version Ledung was built with, and its "Run claude update" (#540).
  const [claudeWarning, setClaudeWarning] = useState<string | null>(null);
  const [claudeCanUpdate, setClaudeCanUpdate] = useState(false);
  const [claudeUpdate, setClaudeUpdate] = useState<ClaudeUpdateStatus | null>(null);
  const [accountProblems, setAccountProblems] = useState<string[]>([]);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [machine, setMachine] = useState<MachineInfo | null>(null);
  const [away, setAway] = useState<AwayInfo | null>(null);
  const [orders, setOrders] = useState<OrderInfo[]>([]);
  const [accounts, setAccounts] = useState<AccountInfoView[]>([]);
  const [accountChoices, setAccountChoices] = useState<AccountChoices>({ chats: null, newProjects: null });
  const [profiles, setProfiles] = useState<string[]>(['full']);
  const [lockdownB, setLockdownB] = useState<string | null>(null);
  const [bangShell, setBangShell] = useState('Git Bash');
  const [defaultIdentity, setDefaultIdentity] = useState<DefaultAccountView | null>(null);
  const [board, setBoard] = useState<BoardStatus | null>(null);
  const [github, setGithub] = useState<GitHubBudget[]>([]);
  const [remote, setRemote] = useState<RemoteStatus | null>(null);
  const [chats, setChats] = useState<ChatsInfo | null>(null);
  /** The Ledung Helper and the first start's setup (docs/steps/ledung-helper.md); null before the first hello. */
  const [helper, setHelper] = useState<HelperInfo | null>(null);
  /** Runs through a project's flows as the live connection last sent them (workflow part 3c), by project. */
  const [runs, setRuns] = useState<Record<string, FlowRun[]>>({});
  /** Which projects have a workflow (a flow found, own or shared), for the sidebar's Workflow row (2026-11-04). */
  const [workflows, setWorkflows] = useState<Record<string, boolean>>({});
  /** The computer tabs and whether this page came through the public name (issue #232). */
  const [computers, setComputers] = useState<ComputerInfo[]>([]);
  const [newComputers, setNewComputers] = useState<NewComputerInfo[]>([]);
  const [linkPairings, setLinkPairings] = useState<LinkPairingInfo[]>([]);
  /** The desktop app made on this computer (#408): out of date after an update, or why the browser opened instead. */
  const [desktopApp, setDesktopApp] = useState<DesktopAppInfo | null>(null);
  const [desktopAppHere, setDesktopAppHere] = useState(false);
  const [onThisComputer, setOnThisComputer] = useState(false);
  const [signInCommands, setSignInCommands] = useState<SignInCommands | null>(null);
  const [throughPublicName, setThroughPublicName] = useState(false);
  /** Codex on this computer (issue #580): its account, sign-in and models; null before the first hello. */
  const [codex, setCodex] = useState<CodexStatus | null>(null);
  /** The config file's reloads (issue #353). */
  const [configStatus, setConfigStatus] = useState<ConfigStatus | null>(null);
  const [heldFolders, setHeldFolders] = useState<HeldFolder[]>([]);
  const buildRef = useRef<string | null>(null);
  /** The live connection, while it is open: the open session is watched on it (issue #231). */
  const liveRef = useRef<WebSocket | null>(null);
  const openRef = useRef<OpenSession | null>(null);
  openRef.current ??= new OpenSession({
    send: (text) => {
      const ws = liveRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(text);
    },
    messages: (id) => api.messages(id),
    messagesBefore: (id, before) => api.messages(id, before),
    messagesFrom: (id, before, from) => api.messagesFrom(id, before, from),
    messagesAfter: (id, after) => api.messagesAfter(id, after),
    waitingLines: (id, from) => api.waitingLines(id, from),
    changed: setView,
  });
  const open = openRef.current;

  // Every archived session, for an Archived list or an archived session opened by its link (issue #229).
  const loadArchived = useCallback(async () => {
    const archived = await api.archivedSessions();
    setKnown((known) => withArchived(known, archived));
  }, []);

  // Waiting for you history (issue #306): read when the view opens, not with every page load, and again after each
  // hello once it has been read, since a hello replaces the questions.
  const historyWanted = useRef(false);
  const loadHistory = useCallback(async () => {
    historyWanted.current = true;
    const history = await api.questionHistory();
    setQuestions((have) => withHistory(have, history.questions));
    setKnown((known) => withNamed(known, history.sessions));
  }, []);

  const loadEarlier = useCallback(() => open.loadEarlier().catch(() => {}), [open]);
  /** Loads the open chat back to a message in one go (issue #446); false: it changed or failed. */
  const loadBackTo = useCallback((id: number) => open.loadBackTo(id).catch(() => false), [open]);

  useEffect(() => {
    open.open(openSessionId);
  }, [openSessionId, open]);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let stopped = false;
    // Every 0.5 s while Ledung is away, and at once when the page is shown again (#488, reconnect.ts).
    const retry = retryConnection(() => connect());

    const connect = () => {
      setConnection('connecting');
      // Its key dies when it closes (api.ts); a change then waits for the next hello's key.
      const mine = openConnection(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      ws = mine;
      // The new connection is told what the page shows once its hello has come.
      liveRef.current = mine;
      open.disconnected();
      ws.onopen = () => {
        setConnection('open');
      };
      ws.onclose = () => {
        // A replaced connection's late close must not mark its successor as down (self-check of #231).
        if (liveRef.current === mine) open.disconnected();
        setConnection('closed');
        if (!stopped) retry.closed();
      };
      ws.onmessage = (e) => {
        const event = JSON.parse(e.data) as ServerEvent;
        switch (event.type) {
          // A session's locked secrets (issue #468): to whatever shows them.
          case 'secrets':
            secretsChanged(event.sessionId, event.secrets);
            break;
          case 'hello':
            // What the live connection sent of runs before may be out of date; the page reads them again (review of 3c).
            setRuns({});
            // Reconnected to another release (after a restart): offer its page rather than reloading
            // under Simon's hands (decision of 2026-10-13).
            if (buildRef.current === null) buildRef.current = event.build;
            else if (buildRef.current !== event.build) setUpdated(true);
            connectionHello(event.pageKey ?? null);
            setHellos((n) => n + 1);
            setLoaded(true);
            setCanRestart(event.canRestart);
            setUserName(event.userName);
            setSource(event.source ?? null);
            setQuestions(Object.fromEntries(event.questions.map((q) => [q.id, q])));
            if (historyWanted.current) loadHistory().catch(() => {});
            setLimits(event.limits);
            setUsageStops(event.usageStops ?? []);
            setMacros(event.macros ?? []);
            setAway(event.away ?? null);
            setOrders(event.orders ?? []);
            helloAtRef.current = Date.now();
            setKnown({ sessions: event.sessions, olderArchived: event.olderArchived ?? {} });
            setProjects(event.projects);
            setBoard(event.board ?? null);
            setGithub(event.github ?? []);
            setProfiles(event.profiles ?? ['full']);
            setLockdownB(event.lockdownB ?? null);
            setBangShell(event.bangShell ?? 'Git Bash');
            setRemote(event.remote ?? null);
            setChats(event.chats ?? null);
            setHelper(event.helper ?? null);
            setComputers(event.computers ?? []);
            setNewComputers(event.newComputers ?? []);
            setLinkPairings(event.linkPairings ?? []);
            setDesktopApp(event.desktopApp ?? null);
            setDesktopAppHere(event.desktopAppHere === true);
            setOnThisComputer(event.onThisComputer === true);
            setThroughPublicName(event.throughPublicName ?? false);
            setConfigStatus(event.config ?? null);
            setHeldFolders(event.heldFolders ?? []);
            setCodex(event.codex ?? null);
            setPermissions(Object.fromEntries(event.permissions.map((p) => [p.id, p])));
            // Tells this connection what the page shows; Ledung's answer starts the read (or after a reconnect the
            // catch-up on anything missed).
            open.connected();
            api.machine().then(setMachine, () => {});
            api.accounts().then((a) => {
              setAccounts(a.accounts);
              setDefaultIdentity(a.defaultIdentity as typeof defaultIdentity);
              setAccountChoices(a.choices);
              setSignedOut(a.signedOut ?? []);
              setClaudeProblem(a.claudeProblem ?? null);
              setClaudeLooked(a.claudeLooked ?? []);
              setClaudeWarning(a.claudeWarning ?? null);
              setClaudeCanUpdate(!!a.claudeCanUpdate);
              setClaudeUpdate(a.claudeUpdate ?? null);
              setAccountProblems(a.configFileProblems ?? []);
              setSignInCommands(a.signInCommands ?? null);
            }, () => {});
            break;
          case 'session':
            setKnown((known) => withSession(known, event.session, helloAtRef.current));
            break;
          case 'limits':
            setLimits(event.limits);
            break;
          case 'macros':
            setMacros(event.macros);
            break;
          case 'usageStops':
            setUsageStops(event.usageStops);
            break;
          case 'config':
            setConfigStatus(event.config);
            break;
          case 'heldFolders':
            setHeldFolders(event.heldFolders);
            break;
          case 'codex':
            setCodex(event.codex);
            break;
          case 'workflows':
            refreshRef.current();
            break;
          case 'runs':
            setRuns((r) => ({ ...r, [event.project]: event.runs }));
            // Runs come only from a flow: the project has one, whatever was read before.
            setWorkflows((w) => (w[event.project] ? w : { ...w, [event.project]: true }));
            break;
          case 'projects':
            setProjects(event.projects);
            break;
          case 'accounts':
            setAccounts(event.accounts);
            setDefaultIdentity(event.defaultIdentity as typeof defaultIdentity);
            setAccountChoices(event.choices);
            setSignedOut(event.signedOut ?? []);
            setClaudeProblem(event.claudeProblem ?? null);
            setClaudeLooked(event.claudeLooked ?? []);
            setClaudeWarning(event.claudeWarning ?? null);
            setClaudeCanUpdate(!!event.claudeCanUpdate);
            setClaudeUpdate(event.claudeUpdate ?? null);
            setAccountProblems(event.configFileProblems ?? []);
            setSignInCommands(event.signInCommands ?? null);
            break;
          case 'board':
            setBoard(event.board);
            break;
          case 'github':
            setGithub(event.github);
            break;
          case 'remote':
            setRemote(event.remote);
            break;
          case 'newComputers':
            setNewComputers(event.computers);
            break;
          case 'linkPairings':
            setLinkPairings(event.pairings);
            break;
          case 'chats':
            setChats(event.chats);
            break;
          case 'helper':
            setHelper(event.helper);
            // The name given in the setup is the page's name for the person at once.
            setUserName(event.helper.userName);
            break;
          case 'computers':
            setComputers(event.computers);
            break;
          case 'machine':
            setMachine(event.machine);
            break;
          case 'away':
            setAway(event.away);
            break;
          case 'orders':
            setOrders(event.orders);
            break;
          case 'question':
            setQuestions((q) => ({ ...q, [event.question.id]: event.question }));
            break;
          case 'requestDraft':
            draftChanged(event.questionId, event.at);
            break;
          // Ask about this (issue #575): only the open question page listens.
          case 'sideChat':
          case 'sideChatStream':
            sideChatEvent(event);
            break;
          case 'permission':
            setPermissions((p) => ({ ...p, [event.permission.id]: event.permission }));
            break;
          case 'watching':
            open.watching(event.sessionId).catch(() => {});
            break;
          case 'message':
            open.message(event.message);
            break;
        }
      };
    };
    connect();
    // A connection Ledung no longer has, though the browser never heard it close (#303): left without its
    // handlers, so its late close can't schedule a second connection, and replaced at once.
    setReconnect(() => {
      if (stopped) return;
      retry.cancel();
      if (ws) {
        ws.onopen = ws.onclose = ws.onmessage = null;
        ws.close();
      }
      connect();
    });
    return () => {
      stopped = true;
      setReconnect(null);
      retry.stop();
      ws?.close();
    };
  }, [open]);

  // Which projects have a workflow, and their runs, for the sidebar's Workflow row: read on each hello (a reconnect
  // cleared the runs), when the projects change, and when the page is shown again (a flow.json written by hand).
  // A project's workflow setting counts as well as its name: following another shared workflow changes what it has.
  const projectKeys = projects.map((p) => `${p.name}\t${JSON.stringify(p.workflow)}`).join('\n');
  // An answer read before a reconnect is dropped: the runs it brings may be older than the live connection's (review).
  const hellosRef = useRef(hellos);
  hellosRef.current = hellos;
  const lastRead = useRef(0);
  const runsRef = useRef(runs);
  runsRef.current = runs;
  const refreshWorkflows = useCallback(() => {
    const at = hellosRef.current;
    lastRead.current = Date.now();
    api.workflows().then((w) => {
      if (hellosRef.current !== at) return;
      // A project with runs has a flow, though its container was too slow to say so this time (second review).
      setWorkflows(Object.fromEntries(Object.entries(w).map(([name, has]) => [name, has || !!runsRef.current[name]?.length])));
      for (const [name, has] of Object.entries(w)) {
        if (has) api.runs(name).then((list) => { if (hellosRef.current === at) setRuns((r) => (r[name] ? r : { ...r, [name]: list })); }, () => {});
      }
    }, () => {});
  }, []);
  const refreshRef = useRef(refreshWorkflows);
  useEffect(() => {
    if (hellos) refreshWorkflows();
  }, [hellos, projectKeys, refreshWorkflows]);
  useEffect(() => {
    // Shown again: at most once a minute (a phone hides and shows its page often), for a flow.json written by hand.
    const shown = () => { if (document.visibilityState === 'visible' && Date.now() - lastRead.current > 60_000) refreshWorkflows(); };
    document.addEventListener('visibilitychange', shown);
    return () => document.removeEventListener('visibilitychange', shown);
  }, [refreshWorkflows]);

  // Usage per session for the session list and the Overview; refreshed every 20 s (step 5), not while the page is
  // hidden (issue #233).
  useEffect(() => {
    let current = true;
    const stop = pollWhileShown(() => api.overview().then((o) => current && setOverview(o), () => {}), 20000);
    return () => {
      current = false;
      stop();
    };
  }, []);

  return { runs, workflows, connection, loaded, canRestart, hellos, updated, desktopApp, desktopAppHere, onThisComputer, signInCommands, userName, source, questions, limits, usageStops, macros, signedOut, claudeProblem, claudeLooked, claudeWarning, claudeCanUpdate, claudeUpdate, accountProblems, overview, machine, away, orders, accounts, accountChoices, defaultIdentity, board, github, remote, computers, newComputers, linkPairings, throughPublicName, configStatus, heldFolders, codex, chats, helper, profiles, lockdownB, bangShell, sessions, olderArchived, loadArchived, loadHistory, projects, permissions, messages, hasEarlier, loadEarlier, loadBackTo };
}
