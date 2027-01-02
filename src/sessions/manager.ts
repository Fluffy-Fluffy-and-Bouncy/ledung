// Keeps the live sessions, starts and resumes them, and routes Simon's input to them.
import { randomUUID } from 'node:crypto';
import type { DockerProjectConfig, LedungConfig, LocalProjectConfig, ProjectConfig, SettingName } from '../config.ts';
import { ProjectStore, type StoredProject } from '../projects/store.ts';
import { AccountError, AccountStore, DEFAULT_ACCOUNT, SIGN_IN_ENV, type AccountPlace } from '../accounts/store.ts';
import { CodexAccountError, CodexAccounts, codexLoginCommands } from '../accounts/codex-account.ts';
import { removeSignIn } from '../accounts/signin-store.ts';
import type { AccountChoices, AccountInfoView, AccountSwitch, AwayInfo, AwayKind, HeavyCommandInfo, JobKindInfo, RefusedCallInfo, SignInProblem } from '../shared/protocol.ts';
import { Away } from './away.ts';
import { Orders } from './orders.ts';
import { WaitingLines } from './waiting-lines.ts';
import { ChatImageError, type ChatImages } from './chat-images.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boardConfig, configPath, DEFAULT_USER_NAME, parseProject, workflowsOf } from '../config.ts';
import { checkFolder, chosenWorkflow, projectWorkflow, withProfilesWarning, type WorkflowCheck } from './workflow.ts';
import type { DevShipMismatch } from './dev-ship.ts';
import { backToShared, findFlow, flowInstructions, flowPlaces, readFlows, readFlowView, saveFlowFiles, workflowPlace, type FlowPlace } from './flow-files.ts';
import { originInfo } from './flow-origin.ts';
import type { FlowView } from '../shared/flow.ts';
import { remoteControlName } from './remote-control.ts';
import { loosensGate } from '../projects/gate.ts';
import { bangRefusal } from './bang.ts';
import { matchSensitive } from './sensitive.ts';
import type { BrowserBackend } from '../browser/desktop.ts';
import type { OwnAddresses } from '../shared/browser.ts';
import { AIRGAP_PROFILE, isLocked, levelProblem, lockdownOf, opensUp, othersSettings, overlapProblem, projectFolders, within } from '../projects/lockdown.ts';
import { LATER_SUGGESTIONS, withLaterBatch, withSuggestions } from '../shared/sensitive-suggestions.ts';
import { isNameColour, parseNameColour } from '../shared/name-colours.ts';
import { ACCEPTED, askedOrders, evidenceFiles, HISTORY_DAYS, isReview, HISTORY_PER_PROJECT, ledungTier, LINKED_MARK, mediaKindOf, questionText, reviewAnswerProblem, shownFile, tiersOf, type QuestionDetails } from '../shared/questions.ts';
import { isRequest, requestAnswer, type AnswerParts } from '../shared/requests.ts';
import {
  BrowseError, createProjectFolder, defaultProjectsFolder, defaultRoots, isInside, listContainer, listContainers, listLocal,
  type ContainerInfo, type FolderListing,
} from '../projects/browse.ts';
import { hostRecordOf, hostReachable, listHostRecords, removeHostRecord } from '../host/client.ts';
import { pipePath } from '../host/protocol.ts';
import { closeRefusalQuestions, recordAllowAlways, refusedCallInfo } from './refusals.ts';
import { DockerRunner } from '../runners/docker-runner.ts';
import { LocalRunner } from '../runners/local-runner.ts';
import { atLeast, chooseClaude, forgetVersions, runClaudeUpdate, type ClaudeChoice, type UpdateOutcome } from '../runners/claude-program.ts';
import { sessionEnv, type Runner } from '../runners/runner.ts';
import type { Store } from '../store/store.ts';
import { lineOrder, type LineEntry } from '../resources/line.ts';
import { ResourceMonitor, type MonitorTarget } from '../resources/monitor.ts';
import { ResourceBook, RESOURCE_SOURCE } from '../resources/book.ts';
import { namesText, type JobActionResult, type JobReach } from '../shared/job-notes.ts';
import { JobStore } from '../resources/jobs.ts';
import { JobActions, jobProcessesNow, leftAloneNow, jobTargetsNow, provenNow } from '../resources/job-actions.ts';
import { mainGpu } from '../platform/gpu.ts';
import { actOn, type Target } from '../platform/process-control.ts';
import { commandsOf, listAll } from '../platform/process-tree.ts';
import { machineSender } from '../shared/machine-shown.ts';
import {
  CHATS,
  HELPER,
  PERMISSION_MODES,
  type ChatsInfo,
  MODEL_CHOICES,
  type ModelChoice,
  effortLevel,
  unknownEffort,
  type EffortLevel,
  NEW_PROJECT_MODE,
  PRIORITIES,
  type MachineInfo,
  type McpServerInfo,
  type Priority,
  type PermissionDecision,
  type PermissionMode,
  type OutboxView,
  type ProjectInfo,
  type QuestionInfo,
  type ServerEvent,
  type SessionInfo,
  type SessionRole,
} from '../shared/protocol.ts';
import { resolveWorkFolder, WorkFolderError } from './work-folder.ts';
import { saveIntoWorktree, type Saved } from './save-file.ts';
import { saveDrop, type Dropped } from './drops.ts';
import { FileError, heldFileError, handoffProblem, hiddenProblem, sensitivePathProblem, openProjectAudio, openProjectVideo, PAGE_NAME, readProjectFile, readProjectImage, readProjectModel, readProjectPdf, readProjectPage, type ProjectAudio, type ProjectFile, type ProjectImage, type ProjectModel, type ProjectMedia, type ProjectVideo } from './files.ts';
import { listTree, type TreeListing } from './tree.ts';
import type { PaneFolderKey, PaneFolders } from '../shared/files-pane.ts';
import { sessionChanges, type SessionChanges } from './changes.ts';
import {
  CONTAINER_IMAGE_MAX_BYTES, containerGit, diffHidden, isCopyRef, keepCopy, KEPT_FILE_PREFIX, listContainerFolder, moveCopies, pruneCopies, readContainerBytes, readContainerImage, readContainerModel, readContainerPdf, readContainerText, readCopy,
  type ContainerAccess, type ContainerExec, type CopyKind,
} from './container-files.ts';
import { toWebp } from './webp.ts';
import { checkLineComments, formatLineComments, lineCommentsMessage, openReviewFor, reviewAnswerWithComments } from '../shared/line-comments.ts';
import { FLOW_SOURCE, isClear, isCompact, isRestart, Management, type LinkedMessage, type LinkedPort, type SettingsPort } from './management.ts';
import { findTickets } from '../usage/links.ts';
import { claudeEnvironment, Session, type SessionOptions, type TurnGate, type TypedOn } from './session.ts';
import { ManagerTools } from './manager-tools.ts';
import {
  checkContainerSignIn, checkSignIn, commandClaude, containerSignInHelp, dockerExecArgs, installHelp, runCommand, sdkClaudeBinary, shellFolder, loginHelp, shownSignIn, signInCommand, signInHelp, signInTerminalCommand, tokenCommand, tokenHelp,
  type CommandClaude, type ContainerPlace, type LoginPlace, type SignIn, type SignInContext,
} from '../accounts/signin.ts';
import { McpError } from './mcp.ts';
import { appDir, envSetting, PACKAGED, runningVersion, userDataDir } from '../platform/paths.ts';
import { changedLines, instructionsFingerprint, isRefreshNote, noteSentEvent, refreshAction, refreshedEvent, refreshNote } from './instructions-refresh.ts';
import { standInRoot } from '../gh/install.ts';
import { Outbox } from './outbox.ts';
import { validateSensitive } from './sensitive.ts';
import { idleReason, idleStopBlocker, quiet, type IdleState } from './idle.ts';
import { chooseProfile, FULL_PROFILE, pluginIdsIn, profileByName, profileNames, settingsFilePath, type Profile } from './profiles.ts';
import { Boards } from '../board/boards.ts';
import {
  BOARD_FILE_PREFIX, evidenceKindOrThrow, evidenceMaxBytes, MAX_TEXT_BYTES as EVIDENCE_TEXT_MAX_BYTES, readLinkOutgoing, readQuestionEvidence,
  type AttachmentKind, type EvidenceKind, type OutgoingFile,
} from '../board/attachments.ts';
import { outgoingFinding } from '../board/outgoing.ts';
import { LinkedFileError, LinkedFiles, LINKED_FILE_PREFIX, parseFileMeta, type ByteTotals } from '../remote/linked-files.ts';
import { LinkedOutbox, type StreamOffer } from '../remote/linked-outbox.ts';
import { linkOutgoing, zipProblem, type OutgoingStream } from '../remote/stream-kinds.ts';
import { sensitiveInName, sensitiveInText, tokenLike } from '../board/address.ts';
import { PLACE_LABELS, SIGNATURE_PLACES, sameSignature, signatureTexts, type SignatureLaunch } from '../shared/signature.ts';
import type { RepoDirectory } from '../board/repos.ts';
import { BoardStore } from '../board/store.ts';
import { BoardError, type BoardBackend } from '../board/types.ts';
import type { BoardStatus, GitHubBudget, PermissionInfo } from '../shared/protocol.ts';
import { PullRequestPoller } from './pr-poll.ts';
import { macrosProblem, type Macro } from '../shared/macros.ts';
import { MacroList } from './macro-list.ts';
import { holdingStop, liftKey, nextReset, stopStates, validStop, windowName, type LiftedStops, type UsageStops } from '../usage/stops.ts';
import type { AgentsCheckView, ClaudeCheckView, ClaudeCodeView, CodexCheckView, ClaudeUpdateStatus, ConfigStatus, HeldFolder, ProfilesView, ProjectSkillsView, SignInCommands, SkillListView, UsageStopInfo } from '../shared/protocol.ts';
import { canOpenTerminal } from '../platform/open-terminal.ts';
import { effectiveProfiles, profilesFilePath, readWorkflowProfiles, type EffectiveProfiles } from './workflow-profiles.ts';
import { SkillChoicesSetting, skillsFromFiles, type SkillChoices } from './skills.ts';
import { ProjectSkillSourceSetting, projectSkills, sessionSkillSource, skillSourceSummary, type ProjectSkillSource } from './project-skills.ts';
import { exercisedLine } from '../platform/exercised.ts';
import { SecretError, type Secrets, type SecretScope } from '../secrets/secrets.ts';
import { cleanStaleRuntime, metaPlaceBook, SessionSecrets, type PlaceBook } from '../secrets/live.ts';
import { DockerSecretRuntime, LocalSecretRuntime } from '../secrets/runtime.ts';
import type { SecretInfo, SecretLifetime } from '../shared/secrets.ts';
import { FlowRunError, FlowRuns, lastReplyOf } from './flow-runs.ts';
import { MergeRecords } from './merge-record.ts';
import { uncheckedHints, type FlowAgents } from '../shared/flow-check.ts';
import { dockerWorktreeHost, localWorktreeHost } from './run-worktrees.ts';
import { RunStore } from './run-store.ts';
import type { FlowRun } from '../shared/flow-run.ts';
import type { RunBlock, SessionStatus } from '../shared/protocol.ts';
import { conversationId, type CodexModelInfo, type CodexStatus, type ProviderId } from '../shared/protocol.ts';
import { AGENTS, agentById, agentCan, agentName, agentOn, DEFAULT_AGENT, isDefaultAgent, PROVIDER_IDS, unknownAgent, type AgentDef } from '../shared/agents.ts';
import { codexEnv, findCodex, signedIn as codexSignedIn } from '../runners/codex-job.ts';
import { codexVersion, codexVersionProblem, readCodexVersion } from '../providers/codex.ts';
import { codexHomeOf, codexUserConfig, userConfigRefusal } from '../providers/codex-profile.ts';
import { acpAgent } from '../providers/acp-agents.ts';
import { vibeHome } from '../providers/vibe.ts';
import { KeyBlanker, readAntigravityKey } from '../providers/antigravity-key.ts';
import { appearedSince, recoverWalls } from '../providers/vibe-windows.ts';
import { CODEX_NEWEST } from '../providers/codex-versions.ts';
import { stepsText } from '../shared/setup-steps.ts';
import { usageAccount } from '../usage/recorder.ts';
import { localSecretsDir, oldLocalSecretsDir } from '../secrets/runtime.ts';
import { logSnapshotFailure, SideChats, SideChatError, type SideChatLaunch } from './side-chat.ts';
import { Explainer } from './explain.ts';
import { boundarySettings, withBoundary } from './boundary.ts';
import { airgapEnvironment, airgapSettings, withAirgapSettings, withOthersSettings } from '../projects/lockdown.ts';
import type { ProposeHandlers, RunHandlers } from './tools.ts';
import { buildProposal, ProposalStore, proposalSummary, type ProposedChange } from './flow-propose.ts';
import type { FlowProposal } from '../shared/flow-proposal.ts';

import { conversationGone, helperFolder, HELPER_BUILT_IN_TOOLS, HELPER_FRESH_NOTE, HELPER_DEFAULT_MODEL, HELPER_MODELS, HELPER_PROFILE, agentsSetupLine, parseStartRun, setupKickoff, setupPromptLine, startRunKey, startRunRule } from './helper.ts';
import type { HelperHandlers } from './helper-tools.ts';
import { isStatusLine, projectStatusText, withoutSecrets, type ProjectStatus, type StatusSession } from './helper-status.ts';
import { planSetting, settingRule, settingsList, type SettingPlan, type SettingsCtx } from './helper-settings.ts';
import { HelperUpdate, type UpdatePort } from './helper-update.ts';
import { applyCardProblem, cardLooksLikeApproval, CardSchema, type HelperCard } from '../shared/helper-cards.ts';
import { isSetupStep, markProblem, setupView, stepLine, STEPS_PHASES, type HelperInfo, type SetupFacts, type SetupPhase, type SetupState, type SetupStepId, type SetupView } from '../shared/setup.ts';
import { ASKED_KEY as SHORTCUTS_ASKED_KEY } from '../platform/shortcuts.ts';
import { NOTICE_KEY as CHECKIN_NOTICE_KEY } from '../update/checkin.ts';
import { managerConversationGone, MANAGER_GONE_WAITS, newManagerNote } from '../shared/conversation-gone.ts';
import { folderFs, unanswered, heldAt } from '../platform/folder-fs.ts';

/** Ledung's own plugin with the Ledung Helper's "ledung-help" skill (docs/steps/ledung-helper.md). */
export const HELP_PLUGIN = () => path.join(appDir(), 'plugins', 'ledung-help');
/** The images a question's shots and a review's evidence take: GIF and WebP too, kept as they came (issue #552). */
const QUESTION_IMAGE_KINDS: CopyKind[] = ['png', 'jpeg', 'gif', 'webp'];
/** A read image's kind by its type, which came from its first bytes. */
const imageKind = (type: ProjectImage['type']): 'png' | 'jpeg' | 'gif' | 'webp' =>
  type === 'image/png' ? 'png' : type === 'image/gif' ? 'gif' : type === 'image/webp' ? 'webp' : 'jpeg';

/** The setup's state, the name given in it and the helper's model (docs/steps/ledung-helper.md); in meta, so no migration. */
const SETUP_KEY = 'setup';
const USER_NAME_KEY = 'user-name';
const HELPER_MODEL_KEY = 'helper-model';
/** The Ledung Helper's reply cards answered on the card (round 4, 21). */
const ANSWERED_CARDS_KEY = 'helper-answered-cards';
/** The config's userName when it sets none (config.ts): then the name given in setup stands. */

/** A name given in Ledung: letters (any script), with spaces, ".", "'" or "-" between them. */
const USER_NAME = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]{0,39}$/u;
/** The meta key, with the project's name, that says "Record where this came from" was dismissed (workflow-origin.md, section 4). */
const ORIGIN_DISMISSED = 'flow-origin-dismissed:';

/** Ledung's own plugin with the "workflow building" skill (part 3e, #1577), shipped beside src/ and web/. */
export const WORKFLOW_PLUGIN = () => path.join(appDir(), 'plugins', 'ledung-workflow');
/** Ledung's own plugin with the "3d-model" skill (issue #799): a part as code with exact sizes, exported for the 3D viewer. */
export const MODEL_PLUGIN = () => path.join(appDir(), 'plugins', 'ledung-3d');
/** The skill's text without its front matter: the guide flow_propose gives a manager that can't load the plugin. */
export function workflowGuide(dir = WORKFLOW_PLUGIN()): string {
  const text = fs.readFileSync(path.join(dir, 'skills', 'workflow-building', 'SKILL.md'), 'utf8');
  return text.replace(/^---[\s\S]*?\n---\n+/, '');
}

/** New sessions waiting for memory to start, with their first message (resource limits, acceptance test finding 12). */
const WAITERS_KEY = 'resource-waiters';
/** The managers that were running when Ledung was stopped, written by shutdown() and read once at the next start (#391). */
const MANAGERS_AT_STOP_KEY = 'managers-at-stop';
/** What a session the database still calls running was doing; 'stopping' is not among them: it was being stopped. */
const RUNNING_STATUSES: ReadonlySet<SessionStatus> = new Set(['starting', 'idle', 'queued', 'running', 'waiting']);
/** Usage stops once set in Settings (issue #278), and the ones lifted by hand, by window; kept in meta, so no migration. */
const USAGE_STOPS_KEY = 'usage-stops';
const USAGE_LIFTED_KEY = 'usage-stops-lifted';
/** The chats' own sensitive list, once saved in Settings (issue #211); before that, the suggestions. */
const CHATS_SENSITIVE_KEY = 'chats-sensitive';
/** The chats' name colour (issue #222), one for all of them; kept in meta like their list, so no migration. */
const CHATS_COLOUR_KEY = 'chats-colour';
/** The skill picker's defaults from Settings (#300). */
const SKILL_DEFAULTS_KEY = 'skill-defaults';
/** The macros from Settings (#410), in their order; in meta, so no migration. */
const MACROS_KEY = 'macros';
/** The account chats run on and the one Add project preselects (issue #283), from Settings → Accounts; in meta, so no migration. */
const ACCOUNT_CHOICE_KEYS = { chats: 'chats-account', newProjects: 'new-project-account' } as const;
/** The model new chats start on (issue #868); empty: Claude Code's own default. */
const CHATS_MODEL_KEY = 'chats-model';
/** Claude Code's own default, chosen by name, as DEFAULT_ACCOUNT is for the account. */
const DEFAULT_MODEL = 'default';
/** A name the user gives a session (issue #223): as long as a title from a first message may be. */
const MAX_SESSION_NAME = 80;
/** The calls that move a session to another folder (sessionFolder). */
const WORKTREE_TOOLS = ['EnterWorktree', 'ExitWorktree'];
/** Tell a session's manager when it has waited this long for a free place. */
const WAITING_LONG_MS = 10 * 60 * 1000;

/** A new project with no sensitive list of its own starts with the suggestions (sensitive-always); one that has a list, even an empty one, keeps it. */
function withSuggestedSensitive<T extends object>(config: T): T {
  const raw = config as { sensitive?: { commandPatterns?: string[]; pathPatterns?: string[]; mcpTools?: string[] } };
  if (raw.sensitive !== undefined) return config;
  return { ...config, sensitive: withSuggestions({ commandPatterns: [], pathPatterns: [], mcpTools: [] }) };
}

/** What a resume writes to an ended session, and the events it records first. */
export function resumedState(info: SessionInfo): {
  update: Partial<Pick<SessionInfo, 'status' | 'endedAt' | 'endReason' | 'archivedAt' | 'paused'>>;
  events: string[];
} {
  const events: string[] = [];
  // Resuming an archived session brings it back to the sidebar.
  if (info.archivedAt) events.push('Unarchived: the session is resumed.');
  // A pause holds a running session; it ends with the stop. Kept, it held back the very message that
  // resumed the session (issue #23; "any message to an ended session resumes it and then delivers",
  // decision 2026-10-12).
  if (info.paused) events.push('No longer paused: the session is resumed.');
  return { update: { status: 'starting', endedAt: null, endReason: null, archivedAt: null, paused: false }, events };
}

/** The EXERCISED line of issue #425, once per run. */
let exercised425 = false;
let exercised96 = false;
let exercised160 = false;

/** How long the sidebar's read of which projects have a flow waits for one project (a container's docker exec). */
const WORKFLOWS_READ_MS = 5000;
/** How long one answer to it is shared by every page that asks. */
const WORKFLOWS_FRESH_MS = 3000;

/** The audio a linked computer streams (issue #159) as a player plays it (issue #576). */
const LINKED_AUDIO_TYPE = { wav: 'audio/wav', mp3: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg', m4a: 'audio/mp4' } as const;

/** The browser sessions' tools use (src/main.ts), and Ledung's own addresses, which it never opens. */
export type SessionBrowser = BrowserBackend & { ownAddresses(): OwnAddresses };
const NO_BROWSER_LOCKED = 'This project is in lockdown, which has no browser.';

export class SessionManager {
  private readonly live = new Map<string, Session>();
  /** Replaced when the config file changes (issue #353), so it is read when needed, never copied at start. */
  private config: LedungConfig;
  /** The config file's reloads, for Settings (issue #353); null: not watched. */
  private configState: ConfigStatus | null = null;
  private readonly store: Store;
  /** The tools managers on this computer call (issue #431). */
  private readonly managerTools: ManagerTools;
  private readonly publish: (event: ServerEvent) => void;
  private readonly management: Management;
  /** Runs through the projects' flows (workflow part 3). */
  readonly flowRuns: FlowRuns;
  /** The Ledung Helper's start_run calls the person allowed, by call, until the tool runs one (#600). */
  private readonly runStartApprovals = new Map<string, number>();
  /** Managers' proposed workflow changes (part 3e). */
  private readonly proposals: ProposalStore;
  /** The linked computers (#245), set by the server whenever its public name changes. */
  private linked: LinkedPort | null = null;
  /** Settings' page-only actions for managers (#263), set by the server. */
  private settings: SettingsPort | null = null;
  /** Files managers on linked computers sent (issue #158), and the bytes counted per link. */
  readonly linkedFiles: LinkedFiles;
  /** The snapshots of files streamed to linked computers (issue #159). */
  readonly linkedOutbox: LinkedOutbox;
  readonly projectStore: ProjectStore;
  /** What sessions posted outside Ledung (issue #513 part 4). */
  readonly outbox: Outbox;
  readonly accounts: AccountStore;
  /** The Codex account (issue #580): one per computer, a CODEX_HOME of its own. */
  readonly codexAccounts: CodexAccounts;
  /** Whether Codex is signed in, from the last `codex login status` (null: not asked yet). */
  private codexSignedIn: boolean | null = null;
  private readonly monitor: ResourceMonitor;
  /** Resource limits and reservations (docs/steps/resource-limits.md). */
  private readonly book: ResourceBook;
  readonly jobs: JobStore;
  /** One action at a time per job (Pause, Resume, Stop). */
  private readonly jobActions = new JobActions();
  private readonly gate: TurnGate;
  /** Turns under way: when they started and what started them (step 6c). */
  private readonly turns = new Map<string, { at: number; trigger: string }>();
  /** Sessions whose manager was told they wait long, so it is told once per wait. */
  private readonly toldWaiting = new Set<string>();
  private waitTimer: NodeJS.Timeout | null = null;
  /** Resumes under way, so two messages arriving together start one resume, not two. */
  private readonly resuming = new Map<string, Promise<SessionInfo>>();
  /** The managers found at start that resumeManagersAtStart brings back (#391); until then they are ended. */
  private managersComingBack = new Set<string>();
  /** The sessions whose resume failed while their folder didn't answer (issue #840): resumed when it does. */
  private waitForFolder = new Set<string>();
  /** Shutting down or detaching: wake-ups no longer resume ended managers (issue #524). */
  private closing = false;
  /** The last reason a wake-up could not resume a manager, so its chat says each reason once (issue #524). */
  private readonly wakeFailures = new Map<string, string>();
  private idleTimer: NodeJS.Timeout | null = null;
  /** Sessions to restart with new lockdown settings once they are free (issue #109). */
  private readonly relaunching = new Set<string>();
  /** Per session, the fingerprint of the changed instructions seen at the last check (issue #546). */
  private readonly instructionsSeen = new Map<string, string>();
  private refreshingInstructions = false;
  /**
   * Account switches under way (issue #395), so the minute check, a turn end and Switch now never start two; each
   * settles when the session runs again, so a message sent meanwhile waits for it (code review of #395, finding 1).
   */
  private readonly switching = new Map<string, Promise<void>>();
  /** Sessions whose last start the sign-in check refused, with the account (null: the computer's own login), issue #514. */
  private readonly signInRefused = new Map<string, string | null>();
  /** Away mode (issue #35): one state for the whole Ledung. */
  readonly away: Away;
  /** Orders on record (issue #105): the person's word, allowing one command in a manager and the session it sent it to. */
  readonly orders: Orders;
  /** The person's answers to merge questions, posted on their pull requests (issue #794). */
  readonly mergeRecords: MergeRecords;
  /** This computer's name in those comments; main.ts gives its tab's name. */
  computerName: () => string = () => os.hostname().split('.')[0]!;
  /** Ask about this (issue #575): side chats on questions, forks of the sessions that asked. */
  readonly sideChats: SideChats;
  /** "What this does" on sensitive prompts (issue #730). */
  private readonly explainer: Explainer;
  /** The message boards between managers, one per repo the projects name (docs/steps/message-board.md, "Per project"). */
  boards: Boards | null = null;
  /** Locked secrets (issue #468); null: none in this Ledung (tests that don't attach them). */
  private secrets: Secrets | null = null;
  private secretBook: PlaceBook | null = null;
  private secretsDir = '';
  private oldSecretsDir: string | undefined;
  /** Images sent with the person's messages (issue #128); null: none in this Ledung (tests that don't attach them). */
  private chatImages: ChatImages | null = null;
  /** The desktop app's browser (issue #749), once main.ts gives it. */
  private desktopBrowser: SessionBrowser | null = null;
  /** The one pull request poll for every live session (issue #252). */
  private readonly pullRequests: PullRequestPoller;

  constructor(config: LedungConfig, store: Store, publish: (event: ServerEvent) => void) {
    // The name given in the setup, when the config sets none: before anything takes the name (ledung-helper.md).
    // A name in the config always wins, also over one given later (review of part 1, finding 2).
    this.configNamed = config.userName !== DEFAULT_USER_NAME;
    const given = this.configNamed ? null : store.getMeta(USER_NAME_KEY);
    if (given) config.userName = given;
    this.config = config;
    this.store = store;
    store.setBlanker({ text: (s) => this.agentKeys.blank(s), deep: (d) => this.agentKeys.blankDeep(d) });
    // Access rules a Vibe session on Windows left on the person's files when it, Ledung or the computer went down (issue #848).
    void recoverWalls(userDataDir()).catch((e) => console.error(`Access rules of ended Mistral Vibe sessions: ${(e as Error).message}`));
    // Only this computer's sessions: a container's Claude Code has a setup of its own (issue #431).
    this.managerTools = new ManagerTools(store, {
      sessions: () => store.listSessions().filter((s) => s.runner === 'local' && s.project !== HELPER)
        .map((s) => ({ id: s.id, manager: s.role === 'manager' && s.project !== CHATS && s.project !== HELPER, createdAt: s.createdAt, endedAt: s.endedAt })),
      lines: (id, since, kind) => store.sdkLines(id, since, kind),
    });
    // New plan-limit figures may reach or pass a usage stop (issue #278).
    // A question or permission prompt for the person gets its line in a manager's chat (issue #350).
    const lines = new WaitingLines({ store, publish, userName: () => this.config.userName });
    this.publish = (event) => {
      publish(event);
      lines.seen(event);
      if (event.type === 'limits') this.refreshStops();
      // The helper's turns, for the setup's one-turn-per-step rule (acceptance round 1, 6.4).
      if (event.type === 'session' && event.session.project === HELPER) this.onHelperStatus(event.session);
      // Answering or withdrawing a question ends its side chat, and archiving the asker ends the ones on its questions (#575 check 8).
      if (event.type === 'question' && event.question.status !== 'open') this.sideChats?.end(event.question.id);
      // A question a session asked keeps a copy of its conversation at that moment for its side chat (issue #781).
      if (event.type === 'question' && event.question.status === 'open') void this.sideChats?.snapshot(event.question).catch(logSnapshotFailure);
      if (event.type === 'session' && event.session.archivedAt !== null) this.sideChats?.endFor(event.session.id);
      // A sensitive prompt for the person gets its "What this does" (issue #730); never waited for.
      if (event.type === 'permission') this.explainPermission(event.permission);
    };
    this.sideChats = new SideChats({
      store, publish: this.publish, userName: () => this.config.userName,
      unavailable: (q, asker) => this.sideChatUnavailable(q, asker),
      launchFor: (id, runId) => this.sideChatLaunch(id, runId),
      contextOf: (id) => this.store.getSession(id)?.contextTokens ?? null,
      // A locked secret's value never reaches the page (issue #468), not even part of one mid-stream.
      blank: (text) => this.secrets?.blankUnfinished(text) ?? text,
      copies: {
        copy: async (askerId, from, upTo, to) => {
          const place = this.conversationPlace(askerId);
          if (!place) throw new Error('The session that asked is gone.');
          return place.runner.copyConversation(place.configDir, from, upTo, to);
        },
        // A session that is gone leaves nowhere to look: its snapshot's note goes with nothing removed.
        remove: async (askerId, id) => {
          const place = this.conversationPlace(askerId);
          if (place) await place.runner.removeConversationCopy(place.configDir, id);
        },
      },
    });
    this.explainer = new Explainer({
      store, publish: this.publish,
      launchFor: (id, runId) => this.sideChatLaunch(id, runId),
      blank: (text) => this.secrets?.blank(text) ?? text,
    });
    this.projectStore = new ProjectStore(store.database);
    this.accounts = new AccountStore(store.database);
    this.codexAccounts = new CodexAccounts(store, userDataDir());
    this.outbox = new Outbox(store.database, {
      root: standInRoot(userDataDir()),
      // From Ledung's own records, never from the session's files: its project, run, title and whether it ended.
      session: (id) => {
        const s = store.getSession(id);
        return s ? { project: s.project, run: s.runBlock?.run ?? null, title: s.title || null, ended: s.status === 'ended' } : null;
      },
    });
    // The config file's accounts, then the note in every sign-in folder, also those added in the page (issue #425).
    this.accountsFromConfig();
    for (const a of this.accounts.list()) if (!config.claudeAccounts[a.name]) this.accounts.writeAbout(a.name);
    // When away mode starts, changes or ends, every manager hears it at once, an idle one too (issues #328 and #333).
    // When an away period ends, its orders that are not done ask whether they stay (issue #105).
    // The name is read when used, so one given in the setup reaches them at once (code review, finding 3).
    const self = this;
    // Another agent's hook (Codex) reads the away time from its session's file, written again at each change (issue #213).
    const awayPublish = (event: ServerEvent) => {
      for (const s of this.live.values()) if (!isDefaultAgent(s.info.provider)) s.awayChanged();
      publish(event);
    };
    this.away = new Away(store, awayPublish, { get userName() { return self.config.userName; }, notify: (text) => this.tellManagers(text), onEnded: (since, end) => void this.orders.settleAway(since, end) });
    this.orders = new Orders({
      // Through this.publish, so its questions get their Waiting for you lines (issue #350).
      store, get userName() { return self.config.userName; }, publish: this.publish,
      tierOf: (managerId) => this.management.questionTiers(managerId)[0],
      tell: (id, text) => {
        this.store.addInbox(id, 'ledung', text);
        this.wakeUp(id);
      },
    });
    this.mergeRecords = new MergeRecords(store.database, {
      question: (id) => this.store.getQuestion(id),
      asker: (id) => {
        const s = this.store.getSession(id);
        const on = s && this.projectStore.get(s.project)?.config.postMergeAnswers === true;
        return s ? { manager: s.role === 'manager', project: on ? s.project : null } : null;
      },
      // The project's own folder and `gh` sign-in, whichever session asked.
      source: (name) => {
        const project = this.project(name);
        return project.runner === 'local' ? new LocalRunner(project, null, this.config.claudeExecutable) : new DockerRunner(project, 'merge-record');
      },
      runPulls: (project, run) => this.store.listSessions().filter((s) => s.project === project && s.runBlock?.run === run && s.pr).map((s) => s.pr!),
      tell: (id, text, now) => {
        this.store.addInbox(id, 'ledung', text);
        if (now) this.wakeUp(id);
      },
      enterpriseHosts: () => this.config.githubHosts,
      userName: () => this.config.userName,
      computer: () => this.computerName(),
    });
    this.pullRequests = new PullRequestPoller({
      show: (id, pr) => this.live.get(id)?.showPullRequest(pr),
      stored: (id) => this.store.getSession(id)?.pr ?? null,
      onChecks: (id, result) => this.management.onChecksFinished(id, result),
      onBudget: (github) => this.publish({ type: 'github', github }),
      enterpriseHosts: () => this.config.githubHosts,
    });
    const imported = this.projectStore.importFromConfig(config.projects);
    if (imported.length) console.log(`Copied ${imported.length} project(s) from the config into Ledung: ${imported.join(', ')}.`);
    const suggested = this.projectStore.addSuggestionsOnce();
    if (suggested) console.log(`Added the suggested sensitive patterns to ${suggested} project(s).`);
    this.addChatsSuggestionsOnce();
    this.management = new Management({
      store,
      // Read when used, so a name given in the setup reaches it at once.
      get userName() { return self.config.userName; },
      publish: this.publish,
      orders: this.orders,
      away: () => this.away.current(),
      // An ended manager is resumed by every wake-up (issue #524); a failed resume is said in its chat as well.
      wake: (id) => this.wakeUp(id),
      // A manager is not resumed while Ledung shuts down, as by every wake-up (self-check of #524, finding 2): what was sent
      // is kept for it. Only a manager: an ordinary session's resume stays as it was (second self-check).
      resume: (id) => (this.closing && this.store.getSession(id)?.role === 'manager'
        ? Promise.reject(new UserError('Ledung is shutting down.')) : this.resumeIfEnded(id)).catch((e: Error) => {
        this.wakeFailed(id, e);
        throw e;
      }),
      archiveSession: (id, by) => void this.archive(id, by),
      startSession: (project, task, opts) => this.start(project, task, { parentId: opts.parentId, title: opts.title, permissionMode: opts.permissionMode, model: opts.model, effort: opts.effort, profile: opts.profile, cwd: opts.cwd, before: opts.before, provider: opts.provider }),
      profilesWarning: (project) => this.profilesFor(this.project(project)).warning,
      stopSession: (id, reason) => this.stop(id, reason),
      projectNames: () => this.projectStore.list().map((p) => p.config.name),
      decidePermission: (permissionId, decision, by) => {
        const p = this.store.getPermission(permissionId);
        return !!p && !!this.live.get(p.sessionId)?.decide(permissionId, decision, by);
      },
      machine: () => this.machine(),
      setPriority: (id, priority, note, by) => this.setPriority(id, priority, note, by),
      setPaused: (id, paused, by) => this.setPaused(id, paused, by),
      mcp: {
        servers: (id) => this.mcpServers(id),
        reconnect: (id, name, by) => this.reconnectMcp(id, name, by),
      },
      projects: () => this.projects(),
      addProject: (config) => this.addProject(this.withFirstWorkflow(config)),
      createProject: (opts) => this.createProject({ ...opts, settings: this.withFirstWorkflow(opts.settings) }),
      ensureManager: (project) => this.ensureManager(project),
      helperStartProblem: (project) => this.helperStartProblem(project),
      onRunSessionTurn: (id, reply) => this.flowRuns.onSessionTurn(id, reply),
      // The page's own save, with its checks (issue #306); the tools decide what they may change and what is asked.
      projectSettings: {
        config: (name) => this.projectStore.get(name)?.config ?? null,
        workflows: () => workflowsOf(this.config),
        check: (name, config) => this.checkSettings(name, config),
        update: (name, config) => this.updateProject(name, config),
        boards: () => this.boards,
      },
      linked: () => this.linked,
      settings: () => this.settings,
      folderAllowed: (folder) => isInside(path.resolve(folder), this.allowedFolders()),
      projectsFolder: () => defaultProjectsFolder(this.config.projectsFolder),
      agentsOn: () => this.agentsOn(),
      // The Ledung Helper's every-setting tool (docs/steps/ledung-helper.md, "Every setting").
      helperSettings: {
        rule: (raw) => settingRule(this.ledungSettingPlan(raw)),
        apply: (helperId, raw) => {
          const plan = this.ledungSettingPlan(raw);
          const out = plan.apply();
          if (plan.restart) this.addCard(helperId, { kind: 'restart', title: `${plan.label} applies after Restart Ledung` });
          return out;
        },
      },
      linkedFiles: () => this.linkedFiles,
      outgoingFiles: (managerId, names) => this.outgoingFiles(managerId, names),
      snapshotOutgoing: (managerId, linkId, toId, file) => this.snapshotOutgoing(managerId, linkId, toId, file),
      linkedOutbox: () => this.linkedOutbox,
      saveLinkedFile: (managerId, sessionId, handle, rel) => this.saveLinkedFile(managerId, sessionId, handle, rel),
      handoffProblem: (id, file) => this.handoffProblem(id, file),
      // The file viewer's own image rules, so a shot that is attached can also be shown (issue #60).
      // A manager's board attachment ("board:...") is from its project's board cache instead.
      // A project's file is a copy Ledung kept when the question was asked (keepContainerFiles; a container's since
      // issue #122, every project's since #306). A file a manager on a linked computer sent this one ("linked:...") is
      // the copy kept in the data folder (issue #158); asked about, it is kept as a question's copy too.
      shotPath: (id, file) => file.startsWith(BOARD_FILE_PREFIX) ? this.readBoardShot(id, file)
        : file.startsWith(LINKED_FILE_PREFIX) ? (this.readLinkedCopy(id, file, ['png', 'jpeg']), file)
        : isCopyRef(file) ? (this.readContainerCopy(id, file, QUESTION_IMAGE_KINDS), file) : this.readImageHere(id, file, undefined, true).path,
      keepContainerFiles: (id, files) => this.keepContainerFiles(id, files),
      evidenceFile: (id, file) => {
        // Audio and video (issue #576): checked as the side panel's players check them, and never copied.
        const media = mediaKindOf(file);
        if (media) {
          const m = this.evidenceMedia(id, file, media);
          return { file: file.startsWith(LINKED_FILE_PREFIX) ? file : m.path, kind: media, size: m.size, mtime: m.mtime, type: m.type };
        }
        const ev = this.readEvidenceFile(id, file, true);
        return { file: ev.file, kind: ev.kind === 'text' || ev.kind === 'html' || ev.kind === 'pdf' ? ev.kind : 'image' };
      },
    });
    this.proposals = new ProposalStore(store.database);
    this.linkedFiles = new LinkedFiles(store.database, () => this.linkedFilesDir(), () => boardConfig(this.config).evidenceDays, Date.now, () => ({
      maxFileBytes: this.config.linkedFiles.maxFileMB * 1024 * 1024,
      maxMessageBytes: this.config.linkedFiles.maxMessageMB * 1024 * 1024,
    }));
    this.linkedOutbox = new LinkedOutbox(store.database, () => this.linkedOutboxDir(), () => boardConfig(this.config).evidenceDays);
    this.flowRuns = new FlowRuns({
      runs: new RunStore(store.database),
      getSession: (id) => this.store.getSession(id),
      managerOf: (project) => this.projectStore.get(project)?.managerId ?? null,
      flows: (project) => {
        const config = this.projectStore.get(project)?.config;
        return config ? readFlows(this.flowPlacesOf(config)) : Promise.resolve(null);
      },
      following: (project) => this.projectStore.get(project)?.config.followFlow !== false,
      // A coordinator that ended is resumed, as a continued block's session is (final review of part 3, finding 3).
      tell: (id, text) => {
        this.store.addInbox(id, FLOW_SOURCE, text);
        void this.resumeIfEnded(id).then(() => this.live.get(id)?.deliver(), (e: Error) => {
          // One that can't be resumed: its project's manager is told what it was told, so the run is not stranded.
          const s = this.store.getSession(id);
          const manager = s ? this.projectStore.get(s.project)?.managerId : null;
          console.warn(`Workflow: could not resume ${id} to tell it: ${e.message}`);
          if (!manager || manager === id) return;
          this.store.addInbox(manager, FLOW_SOURCE, `Ledung could not resume "${s!.title}" (${id}), which coordinates a run, to tell it this (${e.message}); you may coordinate its runs:\n\n${text}`);
          void this.resumeIfEnded(manager).then(() => this.live.get(manager)?.deliver(), () => {});
        });
      },
      changed: (project) => this.publish({ type: 'runs', project, runs: this.flowRuns.list(project) }),
      agents: (name) => this.flowAgents(this.project(name)),
      // Part 3b: a block's session is started under the run's coordinator with the block's settings, its step from Ledung.
      startSession: async (b) => {
        // #751: on the block's agent, which the run has checked; never another one in its place.
        if (b.agent !== undefined && !(PROVIDER_IDS as readonly string[]).includes(b.agent)) throw new Error(`"${b.agent}" is an agent this Ledung doesn't know.`);
        const s = await this.start(b.project, b.task, {
          parentId: b.coordinator, title: b.title, model: b.model, profile: b.profile, runBlock: b.runBlock, ...(b.cwd ? { cwd: b.cwd, runWorktree: true } : {}),
          ...(b.agent !== undefined ? { provider: b.agent as ProviderId } : {}),
          intro: `Your step, from Ledung's workflow (run ${b.runBlock.run}, block ${b.runBlock.block}):`,
        });
        // A start that failed ends the session rather than throwing (review of 3b, finding 2).
        if (s.status === 'ended') throw new Error(`the session could not start: ${s.endReason ?? 'unknown reason'}.`);
        return s;
      },
      stopSession: async (id, reason) => {
        if (this.store.getSession(id)?.status !== 'ended') await this.stop(id, reason);
      },
      continueSession: async (id, text, runBlock, fresh) => {
        this.store.updateSession(id, { runBlock });
        this.publish({ type: 'session', session: this.store.getSession(id)! });
        const step = `Your next step, from Ledung's workflow (run ${runBlock.run}, block ${runBlock.block}):\n\n${text}`;
        // A fresh context first (part 3f): the step comes as the note after the compact or clear.
        if (fresh) {
          await this.management.freshStep(id, fresh.by, fresh.context, step);
          return;
        }
        this.store.addInbox(id, FLOW_SOURCE, step);
        await this.resumeIfEnded(id);
        this.live.get(id)?.deliver();
      },
      archiveSession: (id, by) => void this.archive(id, by),
      blockLeft: (project, run, block, reason) => {
        for (const s of this.store.listSessions()) {
          if (s.project === project && s.runBlock?.run === run && s.runBlock.block === block && s.refusedCalls) closeRefusalQuestions(this.store, this.publish, s.id, reason);
        }
      },
      waitsOnPerson: (id) => this.store.openQuestionCount(id) > 0 || this.store.pendingPermissions().some((p) => p.sessionId === id),
      worktreeHost: (name) => {
        const config = this.projectStore.get(name)?.config;
        if (!config) return null;
        const env = () => Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
        // An outcome check's FLOW_* values (#497) go in by name: into a container as `-e NAME`, as its locked secrets do.
        return config.runner === 'local'
          ? localWorktreeHost(config.path, (command, cwd, extra = {}) => new LocalRunner(config, cwd, this.config.claudeExecutable).shell(command, this.config.windowsShell, { ...env(), ...extra }))
          // Its own tag per setup, the run's folder in it, so two setups in one container never stop each other (final review, 6).
          : dockerWorktreeHost(config, (command, cwd, extra = {}) => new DockerRunner(config, `worktree-${path.posix.basename(cwd)}-${randomUUID().slice(0, 8)}`, cwd).shell(command, null, { ...env(), ...extra }, Object.keys(extra)));
      },
      worktreeSetup: (name) => this.projectStore.get(name)?.config.worktreeSetup,
      flowCheck: (name, check) => {
        const checks = this.projectStore.get(name)?.config.flowChecks;
        return checks && Object.hasOwn(checks, check) ? checks[check] : undefined;
      },
      sessionsOf: (name, run) => this.store.listSessions().filter((s) => s.project === name && s.runBlock?.run === run).map((s) => s.id),
      // Real paths on both sides: a session's folder is its real path, a worktree's is under the configured one, which may
      // go through a link (final review of part 3, finding 4).
      workingIn: (name, folder) => {
        const local = this.projectStore.get(name)?.config.runner === 'local';
        const real = (p: string) => {
          try {
            return local ? folderFs.realpathKnown(p) ?? p : p;
          } catch {
            return p;
          }
        };
        const at = real(folder);
        return this.store.listSessions().filter((s) => s.project === name && s.status !== 'ended' && s.workDir && real(s.workDir) === at).map((s) => s.title);
      },
      lastReply: (id) => lastReplyOf(this.store.listMessages(id, { limit: 200 })),
      ask: (a) => {
        const q = this.store.createQuestion({ sessionId: a.coordinator, question: a.question, options: a.options, addressedTo: 'user', details: a.details });
        this.publish({ type: 'question', question: q });
        return q;
      },
      markDelivered: (id) => this.store.markDelivered([id]),
      question: (id) => this.store.getQuestion(id),
      personAnswered: (run, block, since) => this.store.answeredAfter(since - 1)
        .some((q) => q.answeredBy === 'user' && q.details?.run?.run === run && q.details.run.block === block),
      withdraw: (id, reason) => {
        if (this.store.withdrawQuestion(id, reason)) this.publish({ type: 'question', question: this.store.getQuestion(id)! });
      },
      tiers: (project) => tiersOf(this.projectStore.get(project)?.config.questionTiers),
      get userName() { return self.config.userName; },
    });
    this.gate = {
      usageHold: (id) => this.usageHold(id),
      codexModels: (models) => this.noteCodexModels(models),
      usageStops: () => this.usageStopStates(),
      freed: () => this.dispatch(),
      // No limit on how many sessions work at once (issue #531; Martin, 2026-11-30, Ledung question #1493: "I belive there
      // should not be a limit in ledung at all"). What holds work back is the resource limits and usage stops, each
      // through its own hold; a session still marked waiting from an older Ledung starts at its next delivery.
      mayStart: () => true,
      started: (id, trigger, at) => {
        this.turns.set(id, { at: at ?? Date.now(), trigger });
        this.monitor.beginTurn(id);
      },
      ended: (id, commands, waits) => {
        this.recordTurn(id, commands, waits);
        this.dispatch();
        // A session waiting to take new lockdown settings may now be free (issue #109).
        if (this.relaunching.has(id) || this.switchDue(id)) setImmediate(() => void this.relaunchWaiting());
        // And one whose instructions changed (issue #546).
        setImmediate(() => void this.refreshInstructions());
      },
      restart: (id) => void this.restartAtOwnRequest(id),
    };
    Object.assign(this.gate, {
      reserve: (id: string, args: Parameters<ResourceBook['reserve']>[1]) => this.book.reserve(id, args),
      release: (id: string) => this.book.release(id),
      resourceFacts: () => {
        const gpu = this.monitor.gpu;
        const main = mainGpu(gpu);
        const names = [...(gpu?.adapters ?? [])].sort((a, b) => (a.id === main ? -1 : b.id === main ? 1 : 0)).map((a) => a.name);
        return { threads: os.cpus().length, gpus: names };
      },
      resourceHeld: (id: string) => this.book.isHeld(id),
      callStarted: (id: string, callId: string, kinds: string[], background: boolean, detached?: boolean, command?: string) => this.book.callStarted(id, callId, kinds, background, detached, command),
      passWaits: (id: string) => this.book.passWaits(id),
      callEnded: (id: string, callId: string) => this.book.callEnded(id, callId),
    } satisfies Partial<TurnGate>);
    this.jobs = new JobStore(store.database);
    this.book = new ResourceBook({
      meta: { get: (key) => this.store.getMeta(key), set: (key, value) => this.store.setMeta(key, value) },
      jobs: this.jobs,
      session: (id) => {
        const info = this.store.getSession(id);
        if (!info || info.status === 'ended') return null;
        return {
          id, title: info.title, project: info.project, role: info.role, priority: info.priority, local: info.runner === 'local',
          busy: info.status === 'running' || info.status === 'waiting',
          background: this.live.get(id)?.backgroundCount ?? 0, parentId: info.parentId,
        };
      },
      // A paused job that ends is resumed, never left frozen (security review of the resource limits, finding 10).
      resume: (targets) => void actOn(targets, 'resume').catch((e: Error) => console.error(`Resuming a job: ${e.message}`)),
      tell: (id, text) => {
        this.store.addInbox(id, RESOURCE_SOURCE, text);
        this.live.get(id)?.deliver();
      },
      wake: (id) => this.live.get(id)?.deliver(),
      // The go's 10 minutes count from its delivery (resource limits round 2, "Waking").
      undelivered: (id) => this.store.undeliveredInbox(id).some((i) => i.source === RESOURCE_SOURCE),
      tellManager: (managerId, text) => {
        if (this.store.getSession(managerId)?.status === 'ended') return;
        this.store.addInbox(managerId, 'ledung', text);
        this.live.get(managerId)?.deliver();
      },
      // A limit set, a reservation, a go: always sent (#230's sender, without onlyIfChanged).
      changed: () => this.publishMachine(),
    });
    this.monitor = new ResourceMonitor({
      targets: () => this.targets(),
      withDocker: () => this.projectStore.list().some((p) => p.config.runner === 'docker'),
      // Only what the page would show differently (#230): a sample every 5 s went to every page.
      onSample: () => this.publishMachine(true),
      onTick: (t) => {
        const m = this.monitor.machine();
        this.book.sample({ ...t, threads: m.cpus, cores: m.cores, memUsed: m.memUsed, memTotal: m.memTotal });
      },
    });
    // A stop reached before a restart still holds, and its reset still lifts it (issue #278).
    this.refreshStops();
  }

  // --- Images in the message box (issue #128) --------------------------------------------------------

  /** The browser in the desktop app (issue #749), given by src/main.ts; none: sessions get no browser tools. */
  attachBrowser(browser: SessionBrowser): void {
    this.desktopBrowser = browser;
  }

  /**
   * Whether a session may have the browser, asked by a linked computer's app before it shows one (issue #937): its
   * project, or why not. The page shows no Browser tab for these and the session gets no tools; this check depends on
   * neither.
   */
  mayBrowse(sessionId: string): { project: string } | { refused: string } {
    const info = this.store.getSession(sessionId);
    const refused = info ? this.browserProblem(info.project) : 'There is no such session.';
    return refused !== null ? { refused } : { project: info!.project };
  }

  /** Why a project's sessions have no browser now, or null (issue #937). Chats are never locked. */
  browserProblem(projectName: string): string | null {
    if (projectName === HELPER) return 'The Ledung Helper has no browser.';
    if (projectName === CHATS) return null;
    const config = this.projectStore.get(projectName)?.config;
    return config && !isLocked(config) ? null : NO_BROWSER_LOCKED;
  }

  /** Where pasted, dropped and picked images are kept: the data folder's "chat-images" (src/main.ts), a temp folder in tests. */
  attachChatImages(images: ChatImages): void {
    this.chatImages = images;
  }

  private images(): ChatImages {
    if (!this.chatImages) throw new UserError('Images are not available in this Ledung.');
    return this.chatImages;
  }

  /** Keeps an image the person is about to send to this session; only the page's own message box uploads them. */
  uploadImage(sessionId: string, bytes: Buffer): { id: string } {
    if (!this.store.getSession(sessionId)) throw new UserError('No such session.');
    try {
      return { id: this.images().save(sessionId, bytes).id };
    } catch (e) {
      throw e instanceof ChatImageError ? new UserError(e.message) : e;
    }
  }

  /** An image sent to this session, for its history. */
  readChatImage(sessionId: string, id: string): { type: string; bytes: Buffer } {
    if (!this.store.getSession(sessionId)) throw new UserError('No such session.');
    try {
      return this.images().read(sessionId, id);
    } catch (e) {
      throw e instanceof ChatImageError ? new UserError(e.message) : e;
    }
  }

  // --- Files dropped in the message box (issue #339) --------------------------------------------------

  /**
   * Why a dropped file can't go to this session, or nothing: asked before its bytes are read, so a container project
   * is refused without 50 MB coming in first. A container project's folder is inside the container; Ledung knows only
   * the container's name and the path in it, not where that folder is on this computer (src/sessions/drops.ts).
   */
  dropCheck(sessionId: string): void {
    const { info, project } = this.paneSession(sessionId);
    if (project.runner !== 'local') throw new UserError(`"${info.title}" works in a container project; Ledung can't put a dropped file into a container yet. Only images can be sent there. Nothing was saved.`);
  }

  /** Saves a dropped file in the folder the session works in, under .ledung/drops; its path is what the message names. */
  saveDrop(sessionId: string, name: string, bytes: Buffer): { path: string } {
    this.dropCheck(sessionId);
    const { info, project } = this.paneSession(sessionId);
    let saved: Dropped;
    try {
      saved = saveDrop(this.sessionFolder(info, project), name, bytes);
    } catch (e) {
      throw e instanceof FileError ? new UserError(`Not saved: ${e.message}`) : e;
    }
    return { path: saved.path };
  }

  // --- Locked secrets (issue #468) -------------------------------------------------------------------

  /**
   * Gives sessions their locked secrets, and blanks the values in everything stored. localDir: local sessions' runtime
   * files; oldLocalDir: where they were before issue #337 (the temp folder), still cleaned at the start.
   */
  attachSecrets(secrets: Secrets, localDir: string, oldLocalDir?: string): void {
    this.secrets = secrets;
    this.secretsDir = localDir;
    this.oldSecretsDir = oldLocalDir;
    this.secretBook = metaPlaceBook({ get: (k) => this.store.getMeta(k), set: (k, v) => this.store.setMeta(k, v) });
    // Antigravity's API key too, which its commands can print (issue #931).
    this.store.setBlanker({ text: (s) => secrets.blank(this.agentKeys.blank(s)), deep: (d) => secrets.blankDeep(this.agentKeys.blankDeep(d)) });
    secrets.onChange = (change) => this.secretsChanged(change);
  }

  /** The key Antigravity's sessions run with, by each start; given by tests, which must not reach the Keychain. */
  antigravityKeyWith: () => Promise<string> = readAntigravityKey;
  /** The keys sessions were given, never stored or shown. */
  private readonly agentKeys = new KeyBlanker();

  private sessionSecrets(project: ProjectConfig, info: SessionInfo): SessionSecrets | null {
    if (!this.secrets || !this.secretBook) return null;
    const runtime = project.runner === 'local'
      ? new LocalSecretRuntime(this.secretsDir, info.id)
      : new DockerSecretRuntime({ container: project.container, user: project.user || undefined }, info.id);
    return new SessionSecrets({ secrets: this.secrets, scope: { sessionId: info.id, project: info.project }, runtime, book: this.secretBook });
  }

  private secretScope(id: string): SecretScope {
    const info = this.store.getSession(id);
    if (!info) throw new UserError('No such session.');
    return { sessionId: id, project: info.project };
  }

  private async secretCall<T>(call: (secrets: Secrets) => Promise<T>): Promise<T> {
    if (!this.secrets) throw new UserError('Locked secrets are not available in this Ledung.');
    try {
      return await call(this.secrets);
    } catch (e) {
      throw e instanceof SecretError ? new UserError(e.message) : e;
    }
  }

  /** The secrets a session may use, for the page: never a value. */
  secretList(id: string): SecretInfo[] {
    const scope = this.secretScope(id);
    return this.live.get(id)?.secretList() ?? this.secrets?.list(scope) ?? [];
  }

  /** Locks a value for a session (the page's 🔑); what the page sees of it. */
  async addSecret(id: string, name: string, value: string, lifetime: SecretLifetime): Promise<SecretInfo> {
    const added = await this.secretCall((s) => s.add(this.secretScope(id), name, value, lifetime));
    return this.secretList(id).find((x) => x.id === added.id) ?? added;
  }

  async editSecret(id: string, secretId: string, edit: { name?: string; lifetime?: SecretLifetime }): Promise<SecretInfo> {
    const edited = await this.secretCall((s) => s.edit(this.secretScope(id), secretId, edit));
    return this.secretList(id).find((x) => x.id === edited.id) ?? edited;
  }

  async removeSecret(id: string, secretId: string): Promise<void> {
    await this.secretCall((s) => s.remove(this.secretScope(id), secretId));
  }

  /** The running sessions a change reaches get it in their next command; the pages showing them are told. */
  private secretsChanged(change: { sessionId: string } | { project: string }): void {
    const ids = 'sessionId' in change
      ? [change.sessionId]
      : [...this.live.values()].filter((s) => s.info.project === change.project).map((s) => s.id);
    for (const id of ids) {
      void (this.live.get(id)?.secretsChanged() ?? Promise.resolve()).then(() => {
        if (this.store.getSession(id)) this.publish({ type: 'secrets', sessionId: id, secrets: this.secretList(id) });
      });
    }
  }

  /**
   * At Ledung's start, once the running sessions are reattached: the "once" secrets of sessions that ended had
   * their turn, and every runtime file of a session no longer running goes (the manager's addition 1 on #1565).
   */
  async cleanSecretsAtStart(running: readonly string[]): Promise<void> {
    if (!this.secrets || !this.secretBook) return;
    await this.secrets.dropOnceExcept(new Set(running));
    // Asked at each deletion, not a list from before: a session started meanwhile keeps its files (review of #468, finding 2).
    const live = { has: (id: string) => running.includes(id) || this.live.has(id) };
    const containers = this.projectStore.list().map((p) => p.config).filter((p) => p.runner === 'docker')
      .map((p) => ({ container: p.container, user: p.user || undefined }));
    const unique = [...new Map(containers.map((c) => [`${c.container}:${c.user ?? ''}`, c])).values()];
    await cleanStaleRuntime({ book: this.secretBook, live, localDir: this.secretsDir, oldLocalDir: this.oldSecretsDir, containers: unique, log: (line) => console.log(line) });
  }

  // --- The message board (docs/steps/message-board.md) ----------------------------------------------

  /**
   * Connects the boards the projects name, each to a backend for its repo; start() begins polling. The
   * config's board block from before (one repo for the whole Ledung) is moved into the projects once.
   */
  attachBoards(backendFor: (repo: string) => BoardBackend, directory?: RepoDirectory, cacheDir?: string): Boards {
    const store = this.store;
    this.boards = new Boards({
      store: new BoardStore(store.database), backendFor, directory, cacheDir,
      // A manager attaches files from its own folder, with the file viewer's rules (readFrom).
      attachmentRoot: (managerId) => this.readFrom(managerId, '.', (root) => root), config: boardConfig(this.config), userName: this.config.userName,
      projectNames: () => this.projectStore.list().map((p) => p.config.name),
      // A locked project is off the board unless the user let the board in (issue #109; Martin, 19:12: "off");
      // at level B always, since the board reaches other people's Ledungs.
      closed: (project) => {
        const p = this.projectStore.get(project)?.config;
        if (!p || !isLocked(p)) return false;
        const lock = lockdownOf(p);
        return !lock.board || lock.level === 'B';
      },
      manager: async (project, start) => {
        if (start) return this.ensureManager(project);
        const id = this.projectStore.get(project)?.managerId;
        return id && store.getSession(id) ? id : null;
      },
      inbox: (id, source, text) => void store.addInbox(id, source, text),
      // The same wake-up as every other (test review of #524): an ended current manager is resumed, a failure is said in
      // its chat, and nothing is resumed while Ledung shuts down.
      wake: async (id) => this.wakeUp(id),
      // A locked secret's value never reaches the board (issue #468).
      blank: (text) => this.secrets?.blank(text) ?? text,
      holdsSecret: (text) => this.secrets?.holdsValue(text) ?? false,
      sensitive: (project) => {
        const p = this.projectStore.get(project)?.config;
        return {
          commandPatterns: [...this.config.sensitive.commandPatterns, ...(p?.sensitive.commandPatterns ?? [])],
          pathPatterns: [...this.config.sensitive.pathPatterns, ...(p?.sensitive.pathPatterns ?? [])],
        };
      },
      askUser: (managerId, question, options, shots) => {
        // Ledung's own question needs a tier like any other (issue #96).
        const details = { tier: ledungTier(this.management.questionTiers(managerId)) };
        const q = store.createQuestion({ sessionId: managerId, question, options, addressedTo: 'user', details, shots: shots ?? null });
        store.addMessage(managerId, 'event', { text: `Ledung asked ${this.config.userName} question #${q.id} about a board post it holds.` });
        this.publish({ type: 'question', question: q });
        return q.id;
      },
      publish: (board) => this.publish({ type: 'board', board }),
      // Into the Outbox while the project records (issue #513 part 4): one list of everything that left.
      sent: (post) => {
        if (this.projectStore.get(post.project)?.config.recordPosts === false) return;
        const manager = store.getSession(post.managerId);
        this.outbox.addBoardPost({ project: post.project, sessionId: manager ? post.managerId : null, run: manager?.runBlock?.run ?? null, repo: post.repo, threadId: post.threadId, title: post.title, url: post.url });
      },
    });
    const moved = this.boards.adoptLegacy(this.config.board);
    if (moved.length) console.log(`Board: the config's board ${this.config.board!.repo} is now set in project(s) ${moved.join(', ')}.`);
    return this.boards;
  }

  /** A board attachment as an ask_user screenshot: only for a manager, and only from its own project's board. */
  private readBoardShot(sessionId: string, file: string): string {
    const info = this.store.getSession(sessionId);
    if (!info || info.role !== 'manager' || !this.boards) throw new UserError("Only a manager can attach a board attachment, from its own project's board.");
    try {
      return this.boards.attachmentImage(file, info.project).file;
    } catch (e) {
      throw e instanceof BoardError ? new UserError(e.message) : e;
    }
  }

  /**
   * A review's evidence file (docs/steps/pr-review.md): from the session's folder with the file viewer's
   * rules, or a board attachment, which only a manager can give, from its own project's board when asked
   * (ownBoard) and from any board in use here when the page shows it, as board images are.
   */
  private readEvidenceFile(sessionId: string, file: string, ownBoard: boolean): { file: string; kind: CopyKind; bytes: Buffer } {
    if (file.startsWith(LINKED_FILE_PREFIX)) {
      const copy = this.readLinkedCopy(sessionId, file, ['png', 'jpeg', 'text']);
      return { file, kind: copy.kind, bytes: copy.bytes };
    }
    if (isCopyRef(file)) {
      const copy = this.readContainerCopy(sessionId, file, [...QUESTION_IMAGE_KINDS, 'text', 'html', 'pdf']);
      if (copy.kind === 'text' && copy.bytes.length > EVIDENCE_TEXT_MAX_BYTES) throw new UserError(`${copy.path} is too large.`);
      return { file, kind: copy.kind, bytes: copy.bytes };
    }
    if (!file.startsWith(BOARD_FILE_PREFIX)) {
      const ev = this.readFrom(sessionId, file, readQuestionEvidence);
      return { file: ev.path, kind: ev.kind, bytes: ev.bytes };
    }
    const info = this.store.getSession(sessionId);
    if (!info || info.role !== 'manager' || !this.boards) throw new UserError("Only a manager can attach a board attachment, from its own project's board.");
    try {
      return this.boards.attachmentEvidence(file, ownBoard ? info.project : undefined);
    } catch (e) {
      throw e instanceof BoardError ? new UserError(e.message) : e;
    }
  }

  /**
   * A question's text file for the page (GET /api/questions/:id/evidence/:n): only one the question names, and
   * checked again now. Its images go through the image routes, which check them as the file viewer does. For audio
   * or video (issue #576) no content, but whether the file has changed since it was asked, or why it can't be played.
   */
  readEvidenceText(questionId: number, n: number): { file: string; content: string; media?: { changed: boolean; gone?: string } } {
    const q = this.store.getQuestion(questionId);
    const ev = Number.isInteger(n) ? evidenceFiles(q?.details)[n] : undefined;
    if (q && ev && (ev.kind === 'audio' || ev.kind === 'video')) {
      try {
        const m = this.evidenceMedia(q.sessionId, ev.file, ev.kind);
        return { file: shownFile(ev.file), content: '', media: { changed: m.size !== ev.size || (ev.mtime !== undefined && m.mtime !== ev.mtime) } };
      } catch (e) {
        if (!(e instanceof UserError) && !(e instanceof FileError)) throw e;
        const missing = !ev.file.startsWith(LINKED_FILE_PREFIX) && /^There is no file /.test((e as Error).message);
        return { file: shownFile(ev.file), content: '', media: { changed: false, gone: missing ? 'No longer in the project folder.' : (e as Error).message } };
      }
    }
    if (!q || !ev || ev.kind !== 'text') throw new UserError('That question has no such text file.');
    const f = this.readEvidenceFile(q.sessionId, ev.file, false);
    if (f.kind !== 'text') throw new UserError(`${ev.file} is no longer a text file.`);
    return { file: f.file, content: f.bytes.toString('utf8') };
  }

  /**
   * A question's HTML page (GET /api/questions/:id/evidence/:n/page, issue #683), for the sandboxed frame only: only a
   * file the question lists as a page, read again now from the copy Ledung kept when it was asked.
   */
  readEvidencePage(questionId: number, n: number): { path: string; bytes: Buffer } {
    const q = this.store.getQuestion(questionId);
    const ev = Number.isInteger(n) ? evidenceFiles(q?.details)[n] : undefined;
    if (!q || !ev || ev.kind !== 'html') throw new UserError('That question has no such page.');
    const f = this.readEvidenceFile(q.sessionId, ev.file, false);
    if (f.kind !== 'html') throw new UserError(`${shownFile(ev.file)} is no longer an HTML page.`);
    return { path: shownFile(f.file), bytes: f.bytes };
  }

  /** A question's PDF for the page's viewer (GET /api/questions/:id/evidence/:n/pdf, issue #913), by readEvidencePage's rules. */
  readEvidencePdf(questionId: number, n: number): { path: string; bytes: Buffer } {
    const q = this.store.getQuestion(questionId);
    const ev = Number.isInteger(n) ? evidenceFiles(q?.details)[n] : undefined;
    if (!q || !ev || ev.kind !== 'pdf') throw new UserError('That question has no such PDF.');
    const f = this.readEvidenceFile(q.sessionId, ev.file, false);
    if (f.kind !== 'pdf') throw new UserError(`${shownFile(ev.file)} is no longer a PDF.`);
    return { path: shownFile(f.file), bytes: f.bytes };
  }

  /**
   * A question's audio or video evidence for the page's player (GET /api/questions/:id/evidence/:n/media, issue #576):
   * only a file the question lists as audio or video, opened again now with the side panel's rules, and streamed.
   */
  openEvidenceMedia(questionId: number, n: number): ProjectMedia {
    const q = this.store.getQuestion(questionId);
    const ev = Number.isInteger(n) ? evidenceFiles(q?.details)[n] : undefined;
    if (!q || !ev || (ev.kind !== 'audio' && ev.kind !== 'video')) throw new UserError('That question has no such audio or video file.');
    return this.evidenceMedia(q.sessionId, ev.file, ev.kind);
  }

  /**
   * An audio or video evidence file (issue #576), opened as the side panel opens one (#520, #569): from the session's
   * folder with the file viewer's rules and its first bytes checked, or audio a linked computer sent this session
   * (#159), from Ledung's received copy. Never a copy Ledung kept or a board file: those are pictures and text.
   */
  private evidenceMedia(sessionId: string, file: string, kind: 'audio' | 'video'): ProjectMedia & { mtime: number } {
    if (file.startsWith(LINKED_FILE_PREFIX)) {
      if (kind === 'video') throw new UserError('Video does not come from a linked computer; only audio does.');
      let src: ReturnType<LinkedFiles['source']>;
      try {
        src = this.linkedFiles.source(sessionId, file);
      } catch (e) {
        throw e instanceof FileError ? new UserError(e.message) : e;
      }
      const type = 'file' in src ? LINKED_AUDIO_TYPE[src.kind as keyof typeof LINKED_AUDIO_TYPE] : undefined;
      if (!('file' in src) || !type) throw new UserError(`${src.name} is not audio.`);
      const stat = fs.statSync(src.file);
      return { path: src.name, real: src.file, size: stat.size, type, mtime: Math.floor(stat.mtimeMs) };
    }
    if (isCopyRef(file) || file.startsWith(BOARD_FILE_PREFIX)) throw new UserError(`${shownFile(file)} is not played: audio and video come from the project folder.`);
    const m = kind === 'audio' ? this.openAudio(sessionId, file) : this.openVideo(sessionId, file);
    return { ...m, mtime: Math.floor(folderFs.statSync(m.real).mtimeMs) };
  }

  /** A board attachment's image for the page (GET /api/board-attachment). */
  readBoardImage(file: string): ProjectImage {
    try {
      return this.requireBoards().attachmentImage(file);
    } catch (e) {
      throw e instanceof BoardError ? new UserError(e.message) : e;
    }
  }

  /** What is left of the GitHub budget the pull request poll uses, for the page (issue #252). */
  githubBudget(): GitHubBudget[] {
    return this.pullRequests.budgets();
  }

  /** The boards for the page's chip and settings; not attached: none. */

  boardStatus(): BoardStatus {
    return this.boards?.status() ?? { configured: false, identity: null, boards: [], projects: {}, unread: {} };
  }

  /** The boards, or a UserError for the page when they are not attached. */
  requireBoards(): Boards {
    if (!this.boards) throw new UserError('The message board is not available in this Ledung.');
    return this.boards;
  }

  // --- Machine resources (step 6) ---------------------------------------------------------------

  /** Starts measuring and watching the line; main calls this once Ledung is up. */
  startMeasuring(): void {
    this.monitor.start();
    this.waitTimer = setInterval(() => {
      this.checkWaiting();
      this.linkedFiles.prune();
      this.linkedOutbox.prune();
      void this.relaunchWaiting();
      void this.refreshInstructions();
      // A person step its coordinator gave no write-up for gets Ledung's own card (#291).
      void this.flowRuns.overdue().catch((e: Error) => console.error(`Workflow: ${e.message}`));
    }, 60000);
    // Always on, as idleStopMinutes can change while Ledung runs (issue #353); checkIdle reads it each time.
    this.idleTimer = setInterval(() => void this.checkIdle(), 60000);
  }

  /** The settings in use: the config file's, with its live changes since the start (issue #353). */
  get currentConfig(): LedungConfig {
    return this.config;
  }

  /**
   * The config file changed (issue #353): its live settings count from now, for new and resumed sessions; running
   * sessions keep what they started with. What the page shows from them is sent again.
   */
  applyConfig(config: LedungConfig, changed: SettingName[]): void {
    this.config = config;
    if (changed.includes('projects')) {
      const imported = this.projectStore.importFromConfig(config.projects);
      if (imported.length) console.log(`Copied ${imported.length} project(s) from the config into Ledung: ${imported.join(', ')}.`);
    }
    if (changed.includes('claudeAccounts')) {
      const touched = this.accountsFromConfig();
      this.publishAccounts();
      // A new folder is empty until someone signs in to it: the banner says so (issue #333).
      if (touched.length) void this.checkSignIns(touched);
    }
    if (changed.includes('usageStops')) this.refreshStops();
    if (changed.includes('claudeExecutable')) void this.checkClaude().catch(() => undefined);
    this.publish({ type: 'projects', projects: this.projects() });
    this.publish({ type: 'chats', chats: this.chats() });
    // The agents switched on, which the page's menus offer (issue #844).
    if (changed.includes('vibe') || changed.includes('antigravity')) this.publishHelper();
  }

  configStatus(): ConfigStatus | undefined {
    return this.configState ?? undefined;
  }

  setConfigStatus(status: ConfigStatus): void {
    this.configState = status;
    this.publish({ type: 'config', config: status });
  }

  /**
   * Stops sessions that have been idle for the configured time, to free their processes; a manager only when its
   * project's setting says after how long (issue #524, off by default). Each is resumed by its next wake-up.
   */
  async checkIdle(now = Date.now()): Promise<string[]> {
    const stopped: string[] = [];
    for (const session of [...this.live.values()]) {
      const state = session.idleState();
      if (!state) continue;
      const manager = state.info.role === 'manager';
      const minutes = manager ? this.managerIdleMinutes(session.id) : this.config.idleStopMinutes;
      if (minutes <= 0 || idleStopBlocker(state, now, minutes * 60000, manager) !== null) continue;
      try {
        await session.stop(idleReason(minutes), { quiet: true });
        this.live.delete(session.id);
        stopped.push(session.id);
      } catch (e) {
        console.error(`Idle stop of ${session.id}: ${(e as Error).message}`);
      }
    }
    if (stopped.length) this.dispatch();
    return stopped;
  }

  /** A manager's idle time from its project's settings (issue #524); 0: never, the default, and for any other manager. */
  private managerIdleMinutes(id: string): number {
    const info = this.store.getSession(id);
    const project = info ? this.projectStore.get(info.project) : undefined;
    return project && project.managerId === id ? project.config.managerIdleStopMinutes ?? 0 : 0;
  }

  /** A note from Ledung to every manager, delivered now (issues #328 and #333). */
  private tellManagers(text: string): void {
    for (const s of this.store.listSessions()) {
      if (s.role !== 'manager') continue;
      // The managers about to be resumed at start (#391) are still ended here; their resume delivers the note.
      if (s.status === 'ended' && this.managersComingBack.has(s.id)) {
        this.store.addInbox(s.id, 'ledung', text);
        continue;
      }
      // Any other ended one is resumed for it if it is its project's manager (issue #524), whoever stopped it.
      if (s.status === 'ended' && !this.wakesEnded(s)) continue;
      this.store.addInbox(s.id, 'ledung', text);
      this.wakeUp(s.id);
    }
  }

  /**
   * Hands a session what waits for it in its inbox and answers. An ended manager, idle-stopped or stopped by hand, is
   * resumed first and then gets it (issue #524; Martin, Ledung question #1315: "wake should work the same, event for a
   * manually stopped manager"), which replaces Project-Ledung#46's rule that a message never resumes one. An ended
   * session is left as before: its manager's own message resumes it. Two wake-ups at once share one resume (resume()).
   */
  private wakeUp(id: string): void {
    const info = this.store.getSession(id);
    // A manager replaced because its conversation was gone (#810, code review): what still comes for it (a session's
    // report to its manager, a note) goes on to the one in its place.
    if (info?.replacedBy && this.store.getSession(info.replacedBy)) {
      this.store.moveInbox(id, info.replacedBy);
      return this.wakeUp(info.replacedBy);
    }
    if (info?.status === 'ended' && this.wakesEnded(info)) {
      void this.resumeIfEnded(id).then(() => {
        this.live.get(id)?.deliver();
      }, (e: Error) => this.wakeFailed(id, e));
      return;
    }
    this.live.get(id)?.deliver();
  }

  /**
   * Whether a wake-up resumes this ended session: its project's current manager (not one a newer manager replaced,
   * issue #515), and never while Ledung shuts down, when every session's end would otherwise wake its manager again.
   */
  private wakesEnded(info: SessionInfo): boolean {
    return !this.closing && info.role === 'manager' && this.projectStore.get(info.project)?.managerId === info.id && !this.managerGone(info);
  }

  /** A project's manager whose conversation Claude Code no longer has (#810): never resumed; its chat offers a new one. */
  private managerGone(info: SessionInfo): boolean {
    return managerConversationGone(info, this.projectStore.get(info.project)?.managerId);
  }

  /**
   * A wake-up could not resume a manager (issue #524): the person sees why in its chat, once per reason, and what woke
   * it stays waiting in its inbox, delivered when it is next resumed, as for a session.
   */
  private wakeFailed(id: string, e: Error): void {
    if (this.store.getSession(id)?.role !== 'manager') return;
    const text = `Ledung could not resume this manager to hand it a message or note: ${e.message.replace(/^The session could not be resumed: /, '')} It waits for it; sending a message here tries again.`;
    console.error(`Waking manager ${id}: ${e.message}`);
    if (this.wakeFailures.get(id) === text) return;
    this.wakeFailures.set(id, text);
    this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text }) });
  }

  /** Away mode from the page (issue #35): until HH:MM, allowing merge, dev ship, computer control; again while away changes it. */
  setAway(until: string, allow: AwayKind[]): AwayInfo {
    try {
      return this.away.start(until, allow);
    } catch (e) {
      throw new UserError((e as Error).message);
    }
  }

  // --- Usage stops (issue #278) ------------------------------------------------------------------

  private usageStops(): UsageStops {
    const stored = this.store.getMeta(USAGE_STOPS_KEY);
    return stored ? JSON.parse(stored) as UsageStops : this.config.usageStops ?? {};
  }

  private liftedStops(): LiftedStops {
    const stored = this.store.getMeta(USAGE_LIFTED_KEY);
    return stored ? JSON.parse(stored) as LiftedStops : {};
  }

  /** Every usage stop and where it stands now. */
  usageStopStates(now = Date.now()): UsageStopInfo[] {
    const states = stopStates(this.usageStops(), this.store.latestLimits(), this.liftedStops(), now);
    for (const s of states) if (s.holding) s.since = this.holdingSince.get(s.account) ?? now;
    return states;
  }

  /** The stop holding this session's account, if any: its new turns wait, as when paused. */
  usageHold(id: string): UsageStopInfo | undefined {
    const info = this.store.getSession(id);
    return info ? holdingStop(this.usageStopStates(), usageAccount(info)) : undefined;
  }

  /** Sets a stop from Settings (null: none). A new level also ends a lift by hand: the new level counts. */
  setUsageStop(account: string, kind: string, percent: number | null): UsageStopInfo[] {
    if (!validStop(account, kind, percent)) throw new UserError('A usage stop is a percent from 1 to 100 for a window such as five_hour or seven_day.');
    const stops = structuredClone(this.usageStops());
    if (percent === null) {
      if (stops[account]) delete stops[account]![kind];
      if (stops[account] && !Object.keys(stops[account]!).length) delete stops[account];
    } else {
      (stops[account] ??= {})[kind] = percent;
    }
    this.store.setMeta(USAGE_STOPS_KEY, JSON.stringify(stops));
    const lifted = this.liftedStops();
    delete lifted[liftKey(account, kind)];
    this.store.setMeta(USAGE_LIFTED_KEY, JSON.stringify(lifted));
    return this.refreshStops();
  }

  /** Lifts a reached stop by hand for the rest of its window; it holds again in the next window. */
  liftUsageStop(account: string, kind: string): UsageStopInfo[] {
    const state = this.usageStopStates().find((s) => s.account === account && s.kind === kind);
    if (!state?.holding) throw new UserError('That usage stop is not holding work.');
    const lifted = this.liftedStops();
    lifted[liftKey(account, kind)] = state.resetsAt;
    this.store.setMeta(USAGE_LIFTED_KEY, JSON.stringify(lifted));
    return this.refreshStops();
  }

  /** Accounts a stop holds, and since when (a turn that began before finishes). */
  private holdingSince = new Map<string, number>();
  private stopTimer: NodeJS.Timeout | null = null;
  private toldStops = '[]';

  /**
   * Looks at the stops again after a change (new figures, a new level, a lift, a window's reset): tells the page,
   * says once in each live manager's conversation on a newly held account that work is held, lets held work go
   * where a stop no longer holds, and wakes at the next reset.
   */
  private refreshStops(): UsageStopInfo[] {
    const states = this.usageStopStates();
    const holding = new Set(states.filter((s) => s.holding).map((s) => s.account));
    for (const account of holding) {
      if (this.holdingSince.has(account)) continue;
      const s = holdingStop(states, account)!;
      this.holdingSince.set(account, s.since!);
      const until = s.resetsAt != null ? ` until the window resets (${new Date(s.resetsAt).toLocaleString()})` : '';
      console.log(`Usage stop: ${windowName(s.kind)} usage of account "${account}" reached ${s.percent}%; new turns are held${until}.`);
      for (const live of this.live.values()) {
        const info = this.store.getSession(live.id);
        if (info?.role === 'manager' && (info.account ?? DEFAULT_ACCOUNT) === account && info.status !== 'ended') live.noteHeld(s);
      }
    }
    const freed = [...this.holdingSince.keys()].filter((a) => !holding.has(a));
    for (const a of freed) this.holdingSince.delete(a);
    // Only a change: new figures arrive every turn, and a Ledung with no stops has nothing to say.
    const told = JSON.stringify(states);
    if (told !== this.toldStops) this.publish({ type: 'usageStops', usageStops: states });
    this.toldStops = told;
    for (const s of this.live.values()) {
      const info = this.store.getSession(s.id);
      if (info && freed.includes(usageAccount(info))) s.releaseHeld();
    }
    if (freed.length) this.dispatch();
    if (this.stopTimer) clearTimeout(this.stopTimer);
    this.stopTimer = null;
    const reset = nextReset(states);
    // At most a day ahead (setTimeout's limit is ~24.8 days, and a clock change is caught on the next look).
    if (reset != null) this.stopTimer = setTimeout(() => this.refreshStops(), Math.min(Math.max(reset - Date.now(), 0) + 1000, 24 * 60 * 60 * 1000)).unref();
    return states;
  }

  /**
   * Sessions working now: in a turn (running, or waiting on a permission prompt mid-turn, which goes on
   * as soon as it is answered), not paused. Managers, and sessions between turns, don't count.
   */
  /** Sessions working now, as the Machine panel counts them (the tray icon's status line, #347). */
  workingCount(): number {
    return this.working();
  }

  private working(): number {
    let n = 0;
    for (const s of this.live.values()) {
      const info = this.store.getSession(s.id);
      // A turn held at a tool call by a usage stop frees its place, as a paused one does (review 2 of #278, finding 2).
      if (info && info.role === 'session' && (info.status === 'running' || info.status === 'waiting') && !info.paused && !s.heldAtToolCall) n++;
    }
    return n;
  }

  private lineEntries(): LineEntry[] {
    const out: LineEntry[] = [];
    for (const s of this.live.values()) {
      const info = this.store.getSession(s.id);
      if (info?.status === 'queued' && !info.paused) out.push({ id: info.id, priority: info.priority, since: info.queuedAt ?? info.createdAt });
    }
    return out;
  }

  /** Lets the sessions in line start, in order: since #531 only ones still marked waiting by an older Ledung. */
  private dispatch(): void {
    for (const id of lineOrder(this.lineEntries())) this.live.get(id)?.deliver();
  }

  /** A sample that changes nothing on the page isn't sent (#230). */
  private readonly sendMachine = machineSender((machine) => this.publish({ type: 'machine', machine }));

  /** Sends the machine's figures to the pages; with `onlyIfChanged`, only when what they show differs from the last ones sent. */
  private publishMachine(onlyIfChanged = false): void {
    this.sendMachine(this.machine(), onlyIfChanged);
  }

  machine(): MachineInfo {
    return {
      at: Date.now(), ...this.monitor.machine(), docker: this.monitor.docker, sessions: this.monitor.figures(),
      working: this.working(), line: lineOrder(this.lineEntries()), resources: this.book.info(),
    };
  }

  // --- Resource limits (docs/steps/resource-limits.md): from the page only ---------------------------------------

  setResourceLimit(dim: string, value: unknown): void {
    try {
      this.book.setLimit(dim, value);
    } catch (e) {
      throw new UserError((e as Error).message);
    }
  }

  setResourceSettings(body: Record<string, unknown>): void {
    try {
      this.book.setSettings(body);
    } catch (e) {
      throw new UserError((e as Error).message);
    }
  }

  resourceStartNow(id: string): void {
    try {
      this.book.startNow(id);
    } catch (e) {
      throw new UserError((e as Error).message);
    }
  }

  /**
   * A job's processes to act on, found just now: the job's processes still under its session's host in a fresh list,
   * or detached ones the book took as the session's (acceptance test 3 of PR #476), plus what they started since the
   * last sample (acceptance test, finding 5), with their start times, which Windows checks again on the handle it
   * acts through (security review, finding 1). A detached process taken as the session's only by when it started is
   * acted on only if its command line is the session's detaching call's (re-review of PR #476: an outside game whose
   * launcher exited between two samples was stopped); the others stay counted and are left alone (`alone`, with their programs' `names`).
   */
  private async freshJobTargets(id: string): Promise<{ sessionId: string; what: string; paused: boolean; targets: Target[]; alone: number[]; names: string[]; gone: number[] }> {
    let job: ReturnType<ResourceBook['jobTargets']>;
    try {
      job = this.book.jobTargets(id);
    } catch (e) {
      throw new UserError((e as Error).message);
    }
    if (!job.host) throw new UserError("This job's session is not measured right now; try again in a few seconds.");
    const all = await listAll();
    let proven: number[] = [];
    if (job.guessed.length) {
      const info = this.store.getSession(job.sessionId);
      const project = info ? this.configOf(info) : null;
      // Only local sessions are measured; a working folder that can't be checked against any folder fails the check.
      const folders = info && project?.runner === 'local' ? [this.sessionFolder(info, project), project.path] : [];
      try {
        proven = await provenNow(job.guessed, all, commandsOf, folders, (folder, cwd) => isInside(cwd, [folder]));
      } catch (e) {
        // Refused, nothing disowned or acted on (third code review of PR #476).
        throw new UserError((e as Error).message);
      }
      this.book.prove(id, proven);
    }
    const targets = jobTargetsNow(job.targets, jobProcessesNow(all, job.host, [...job.adopted, ...proven]), job.host);
    const reached = new Set(targets.map((t) => t.pid));
    const byPid = new Map(all.map((p) => [p.pid, p]));
    const guessedOut = job.guessed.filter((g) => !proven.includes(g.pid)).map((g) => g.pid);
    const { alone, gone } = leftAloneNow(guessedOut, all, reached, job.targets.map((t) => t.pid));
    const known = [...new Set(alone.map((pid) => byPid.get(pid)?.name).filter((n): n is string => !!n))];
    const names = known.length || !alone.length ? known : ['another program'];
    return { sessionId: job.sessionId, what: job.what, paused: job.paused, targets, alone, names, gone };
  }

  /** What Stop would act on, for the page's confirm: only what it will end is counted (acceptance test 5 of PR #476). */
  async jobReach(id: string): Promise<JobReach> {
    const job = await this.freshJobTargets(id);
    return { act: job.targets.length, others: job.alone.length, names: job.names };
  }

  /** "Ledung left game.exe alone: …", for the session's notice, when processes Ledung only guessed were the job's weren't touched. */
  private leftAloneNote(job: { alone: number[]; names: string[] }, action: string): string {
    if (!job.alone.length) return '';
    const one = job.alone.length === 1;
    return ` Ledung left ${namesText(job.names)} alone: it only guessed ${one ? 'that was' : 'those were'} your job's, from when ${one ? 'it' : 'they'} started (${one ? 'its' : 'their'} command isn't yours), so it didn't ${action} ${one ? 'it' : 'them'}.`;
  }

  /**
   * The person's Pause or Resume on a job's card: suspends or resumes its processes. Never automatic. One action
   * per job at a time, checked before anything is awaited (acceptance test, finding 1).
   */
  pauseJob(id: string, paused: boolean): Promise<JobActionResult> {
    return this.jobActions.run(id, async () => {
      const job = await this.freshJobTargets(id);
      const verb = paused ? 'pause' : 'resume';
      // Windows counts suspends: a second Pause would need two Resumes.
      if (job.paused === paused) throw new UserError(paused ? 'This job is already paused.' : 'This job is not paused.');
      if (!job.targets.length) throw new UserError(`Could not ${verb} "${job.what}": none of its own processes are running any more.${job.alone.length ? ` ${namesText(job.names)} ${job.names.length === 1 ? 'is' : 'are'} left alone: Ledung only guessed ${job.names.length === 1 ? 'it belongs' : 'they belong'} to the job, from when ${job.names.length === 1 ? 'it' : 'they'} started.` : ''}`);
      let done: number;
      try {
        done = (await actOn(job.targets, paused ? 'suspend' : 'resume')).done;
      } catch (e) {
        throw new UserError(`Could not ${verb} "${job.what}": ${(e as Error).message}`);
      }
      if (!done) throw new UserError(`Could not ${verb} "${job.what}": its processes ended or Ledung wasn't allowed to reach them.`);
      this.book.setJobPaused(id, paused);
      this.store.addInbox(job.sessionId, RESOURCE_SOURCE, `${this.config.userName} ${paused ? 'paused' : 'resumed'} your job (reservation ${id}) from its card${paused ? ': its processes are suspended until resumed; their memory stays taken' : ''}.${paused ? this.leftAloneNote(job, 'pause') : ''}`);
      this.live.get(job.sessionId)?.deliver();
      return { done, leftAlone: paused ? job.names : [] };
    }).catch((e: Error) => {
      throw e instanceof UserError ? e : new UserError(e.message);
    });
  }

  /**
   * The person's Stop on a job's card, after a confirm in the page: ends its processes. What Ledung only guessed was
   * the job's is left alone and taken off the job, so its card goes away (acceptance test 5 of PR #476).
   */
  stopJob(id: string): Promise<JobActionResult> {
    return this.jobActions.run(id, async () => {
      const job = await this.freshJobTargets(id);
      if (!job.targets.length && !job.alone.length) {
        // Nothing to stop and nothing told: the same plain words as the page, never a second notice (acceptance test 6 of PR #476).
        this.book.disown(id, [], job.gone);
        throw new UserError(`"${job.what}" has no processes running any more: there is nothing to stop.`);
      }
      let done = 0;
      if (job.targets.length) {
        try {
          done = (await actOn(job.targets, 'end')).done;
        } catch (e) {
          throw new UserError(`Could not stop "${job.what}": ${(e as Error).message}`);
        }
        if (!done) throw new UserError(`Could not stop "${job.what}": its processes ended or Ledung wasn't allowed to reach them.`);
      }
      this.book.disown(id, job.alone, [...job.targets.map((t) => t.pid), ...job.gone]);
      this.store.addInbox(job.sessionId, RESOURCE_SOURCE, `${this.config.userName} stopped your job (reservation ${id}) from its card: ${done ? `${done} of its processes were ended` : 'none of its own processes were still running'}.${this.leftAloneNote(job, 'end')}`);
      this.live.get(job.sessionId)?.deliver();
      return { done, leftAlone: job.names };
    }).catch((e: Error) => {
      throw e instanceof UserError ? e : new UserError(e.message);
    });
  }

  jobKinds(): JobKindInfo[] {
    return this.jobs.kinds();
  }

  heavyCommands(): HeavyCommandInfo[] {
    return this.jobs.heavyCommands();
  }

  forgetJobKind(project: string, kind: string): void {
    this.jobs.forget(project, kind);
  }

  private targets(): MonitorTarget[] {
    const out: MonitorTarget[] = [];
    for (const s of this.live.values()) {
      const info = this.store.getSession(s.id);
      if (!info || info.status === 'ended') continue;
      const project = this.configOrNull(info);
      if (!project) continue;
      out.push(project.runner === 'local' ? { id: info.id, kind: 'local' } : { id: info.id, kind: 'docker', container: project.container, user: project.user });
    }
    return out;
  }

  private recordTurn(id: string, commands: string[], waits?: [number, number][]): void {
    const turn = this.turns.get(id);
    this.turns.delete(id);
    const totals = this.monitor.endTurn(id);
    const info = this.store.getSession(id);
    if (!turn || !totals || !info) return;
    try {
      const durationMs = Date.now() - turn.at;
      this.store.addTurnResource({
        sessionId: id, project: info.project, role: info.role, model: info.model, trigger: turn.trigger,
        startedAt: turn.at, durationMs, cpuSeconds: totals.cpuSeconds, samples: totals.samples,
        avgCores: 0, peakCores: totals.peakCores, peakMem: totals.peakMem, commands, waits,
      });
    } catch (e) {
      console.error(`Turn record for ${id}: ${(e as Error).message}`);
    }
  }

  private checkWaiting(): void {
    const line = lineOrder(this.lineEntries());
    for (const id of this.toldWaiting) if (!line.includes(id)) this.toldWaiting.delete(id);
    line.forEach((id, i) => {
      const since = this.store.getSession(id)?.queuedAt;
      if (!since || this.toldWaiting.has(id) || Date.now() - since < WAITING_LONG_MS) return;
      this.toldWaiting.add(id);
      this.management.onWaitingLong(id, Math.round((Date.now() - since) / 60000), i + 1);
    });
    // A compact with no outcome for 10 minutes: its requester is alerted once.
    for (const session of this.live.values()) session.checkCompact();
    // A new session that never began its first message (issue #826).
    for (const session of this.live.values()) session.checkFirstTask();
  }

  /** clear_self: why the handoff file can't be used, or null. A container's files can't be read yet, so only the path is checked there. */
  private handoffProblem(sessionId: string, file: string): string | null {
    const info = this.store.getSession(sessionId);
    if (!info) return 'No such session.';
    const project = this.configOf(info);
    if (project.runner !== 'local') {
      return path.isAbsolute(file) || file.split('/').includes('..') ? 'Give the handoff file relative to the project folder, inside it.' : null;
    }
    return handoffProblem(info.workDir ?? project.path, file);
  }

  setPriority(id: string, priority: Priority, note: string | null, by: string): void {
    if (!PRIORITIES.includes(priority)) throw new UserError(`Unknown priority "${priority}".`);
    const info = this.store.getSession(id);
    if (!info) throw new UserError('No such session.');
    this.store.updateSession(id, { priority, priorityNote: note });
    this.store.addMessage(id, 'event', { text: `Priority set to ${priority} by ${by}.${note && by !== this.config.userName ? ` (${note})` : ''}` });
    this.publish({ type: 'session', session: this.live.get(id)?.info ?? this.store.getSession(id)! });
    this.publishMachine();
    this.dispatch();
  }

  /**
   * A name the user gives a session, a chat or a manager (issue #223), from the page only: no tool reaches it. The
   * first-message title only replaces the "New chat"/"New session" placeholders, and a project rename only a manager
   * still called "Manager: <old name>", so a given name stays. Everything else reads the title by id.
   */
  renameSession(id: string, title: unknown): SessionInfo {
    const info = this.store.getSession(id);
    if (!info) throw new UserError('No such session.');
    if (typeof title !== 'string') throw new UserError('The name must be text.');
    const name = title.replace(/\s+/g, ' ').trim();
    if (!name) throw new UserError('The name cannot be empty.');
    if (name.length > MAX_SESSION_NAME) throw new UserError(`The name can be at most ${MAX_SESSION_NAME} characters.`);
    if (name !== info.title) {
      this.store.updateSession(id, { title: name });
      this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text: `Renamed to "${name}" by ${this.config.userName}.` }) });
      this.publish({ type: 'session', session: this.live.get(id)?.info ?? this.store.getSession(id)! });
    }
    return this.live.get(id)?.info ?? this.store.getSession(id)!;
  }

  setPaused(id: string, paused: boolean, by = this.config.userName): void {
    this.liveSession(id).setPaused(paused, by);
    this.publishMachine();
    // A paused session frees its place.
    this.dispatch();
  }

  /** Simon's Cancel on a clear's countdown (clear_session). */
  cancelClear(id: string): void {
    if (!this.liveSession(id).cancelClear(this.config.userName)) throw new UserError('No clear or restart is waiting for this session.');
  }

  startNow(id: string): void {
    const session = this.liveSession(id);
    if (this.store.getSession(id)?.status !== 'queued') throw new UserError('This session is not waiting for a place.');
    session.startNow();
  }

  /** What a Session needs from here, the same for new, resumed and reattached sessions. */
  private sessionOptions(project: ProjectConfig, info: SessionInfo, attaching = false) {
    // The project's account login; a session reattached after a restart already has its own.
    let account: { name: string; env: Record<string, string> } | null = null;
    if (project.account) {
      try {
        account = { name: project.account, env: this.accounts.envFor(project.account, placeOf(project)) };
      } catch (e) {
        if (!attaching) throw new UserError((e as Error).message);
      }
    }
    // The profile it started with (#20); one taken out of the config since stops a new start, so it never
    // quietly gets more than it had. A reattached session already runs with its own.
    let profile: Profile | undefined;
    const profiles = this.profilesFor(project);
    const launch = this.launchSettings(project, info.role);
    const helper = info.project === HELPER;
    if (helper) {
      // Nothing of the person's own setup, whatever profile is named (ledung-helper.md).
      profile = HELPER_PROFILE;
    } else if (launch.airgap) {
      // Level B: the airgap profile, whatever profile it was started with (issue #109).
      profile = AIRGAP_PROFILE;
    } else {
      try {
        profile = profileByName(info.profile ?? FULL_PROFILE, profiles.profiles);
      } catch (e) {
        if (!attaching) throw new UserError(withWarning(`${(e as Error).message} The session was started with it.`, profiles));
      }
    }
    /** Its project's name now: it can have been given another since the start. */
    const nameNow = () => this.store.getSession(info.id)?.project ?? project.name;
    return {
      account, profile, pluginsOff: profiles.pluginsOff,
      learnedTools: this.learnedToolsFor(project, info, profiles.learnManagerTools && !helper && !launch.airgap),
      // The user's own skills it gets (#300); chats are the user's own and keep them all.
      skills: info.project === CHATS || helper ? null : { role: info.role, defaults: this.skillDefaults(), project: project.skills },
      // The project's skills for the other agent (issue #610): on this computer only; never for chats, the Helper or a
      // locked project (sessionSkillSource).
      projectSkills: sessionSkillSource({ chats: info.project === CHATS, helper, runner: project.runner, locked: isLocked(project), setting: project.runner === 'local' ? project.skillSource : undefined }),
      lockdown: launch.others,
      airgap: launch.airgap,
      // A reattached session runs on the account it started with, not a chats' choice changed since (review of #287).
      // Not signed in: the start says how to sign in instead of failing on the first turn (issue #333). In a
      // container without an account it is the container's own login, which Ledung doesn't look at.
      signInRefusal: project.runner === 'local'
        ? (where: SignInContext) => this.noteSignIn(info.id, project.account && project.account !== DEFAULT_ACCOUNT ? project.account : null, this.switchRefusal(info.id, project.account ?? DEFAULT_ACCOUNT, this.signInRefusal(project.account ?? DEFAULT_ACCOUNT, where)))
        : project.account ? () => this.noteSignIn(info.id, project.account!, this.switchRefusal(info.id, project.account!, this.containerSignInRefusal(project.account!, { container: project.container, user: project.user || undefined }))) : undefined,
      runner: this.runnerFor(project, info), store: this.store, publish: this.publish, model: info.requestedModel ?? undefined, defaultModel: defaultModelFor(project, info.role),
      // Read from the stored session on every start, resume and reattach, so it is kept as the model is (issue #202).
      effort: info.requestedEffort ?? undefined, defaultEffort: defaultEffortFor(project, info.role),
      // A project the user opted in lets its manager's project tools run unasked (decision of 2026-10-14).
      projectToolsUnasked: project.projectToolsUnasked ?? false,
      userName: this.config.userName, management: this.management, grant: project.managerGrant, tickets: project.tickets, gate: this.gate,
      // Read on every start and resume: a project switched off teaches its sessions none of the colour notation (#537).
      chatColours: project.chatColours !== false,
      away: this.away, devShip: project.devShipCommand ?? null, orders: this.orders,
      devShipChecked: (mismatch: DevShipMismatch | null) => this.noteDevShip(info.id, mismatch),
      // The board tools, for a manager whose project has the board on (decision 9); looked at on every start and resume.
      board: launch.board ? this.boards : null,
      pullRequests: this.pullRequests,
      // A merge away mode lets through moves the run whose review asked for it (issue #210).
      awayMerged: info.role === 'manager' && info.project !== CHATS && !helper ? {
        waiting: () => this.flowRuns.waitsOnQuestion(this.store.getSession(info.id)?.project ?? info.project),
        merged: (pr: number, asks: (q: QuestionInfo) => Promise<boolean>) => this.flowRuns.awayMerged(this.store.getSession(info.id)?.project ?? info.project, pr, info.id, asks),
      } : null,
      // A container's session doesn't move itself, so only one on this computer is followed (issue #902).
      folderNow: project.runner === 'local' ? () => this.folderNow(info.id) : undefined,
      secrets: this.sessionSecrets(project, info),
      // The person's images, read when their message goes in (issue #128).
      images: this.chatImages,
      // Looked at on every start and resume, so a config file written meanwhile is found (issue #21).
      workflow: withProfilesWarning(projectWorkflow(chosenWorkflow(workflowsOf(this.config), project), project), profiles.warning),
      // A manager is told where its project's flow is (issue #310), looked for on every start and resume too; with the
      // run tools' line when Ledung follows it (workflow part 3).
      flow: info.role === 'manager' && info.project !== CHATS ? () => flowInstructions(this.flowPlacesOf(project), project.followFlow !== false) : undefined,
      // The run tools only where there is a flow to follow (part 3, "keeping context small").
      runs: info.project !== CHATS && !helper ? () => this.runHandlers(project, info.id) : undefined,
      // A manager whose project follows its workflow builds and changes it by proposing (part 3e); with the "workflow
      // building" skill as Ledung's own plugin where Claude Code runs on this computer, else the guide from the tool (#1577).
      propose: info.role === 'manager' && info.project !== CHATS && project.followFlow !== false ? this.proposeHandlers(project, info.id) : null,
      // The "3d-model" skill (#799) for every session on this computer, chats too: anyone may be asked for a part, and an
      // unused skill costs only its name and description. Not in a container, which can't read Ledung's folder.
      ledungPlugins: helper ? [HELP_PLUGIN(), WORKFLOW_PLUGIN()] : project.runner !== 'local' ? [] : [
        ...(info.role === 'manager' && info.project !== CHATS && project.followFlow !== false ? [WORKFLOW_PLUGIN()] : []),
        MODEL_PLUGIN(),
      ],
      helper: helper ? {
        handlers: this.helperHandlers(info.id), builtInTools: HELPER_BUILT_IN_TOOLS, promptLine: () => this.helperPrompted(),
        runStart: {
          decide: (raw: unknown) => this.helperRunStartDecision(raw),
          rule: (raw: unknown) => {
            const parsed = parseStartRun(raw);
            return 'args' in parsed ? startRunRule(parsed.args) : "starting a run in a project's workflow";
          },
          approved: (raw: unknown) => this.noteRunStartApproval(info.id, raw),
        },
        // update_ledung (#717): always asked of the person, and run only on their Allow for that very version.
        update: {
          decide: async (raw: unknown) => this.helperUpdate.decide(raw),
          rule: (raw: unknown) => this.helperUpdate.rule(raw),
          approved: (raw: unknown) => this.helperUpdate.approved(info.id, raw),
        },
      } : null,
      remoteControl: launch.remoteControl,
      sensitive: this.sessionSensitive(project),
      // The project's signature in place of Claude Code's lines (issue #513); chats and the Helper keep Claude Code's.
      signature: info.project === CHATS || helper ? null : () => this.signatureLaunch(info.id),
      // A tracker tool waiting for its field shows on the project at once (issue #513 part 3).
      trackerAsked: () => this.publishProjects(),
      // Its gh journal into the Outbox at once, before a temp cleaner can take it (issue #513 part 4).
      ended: () => this.outbox.sessionEnded(info.id),
      // Codex jobs (issue #573), read at each call so a config change counts at once; never for the Ledung Helper.
      codex: helper ? null : { settings: () => this.codexSettings(), lockedFolders: () => this.lockedFoldersBesides(project.name) },
      vibe: helper ? null : {
        settings: () => this.config.vibe, lockedFolders: () => this.lockedFoldersBesides(nameNow()), projectFolder: () => (project.runner === 'local' ? project.path : null), folders: () => ({ own: projectFolders(project), all: this.projectStore.list().flatMap((p) => projectFolders(p.config)) }), shell: () => this.config.windowsShell,
        programs: () => [this.config.claudeExecutable, this.codexSettings().program].filter((p): p is string => !!p && path.isAbsolute(p)),
        // Another project's folder can be inside this one's.
        settingsFiles: () => [...new Set([project, ...this.projectStore.list().map((p) => p.config)].flatMap((p) => this.settingsFilesOf(p)))],
      },
      antigravity: helper ? null : {
        settings: () => this.config.antigravity, blank: <T>(data: T): T => this.agentKeys.blankDeep(data),
        key: async () => this.agentKeys.add(await this.antigravityKeyWith()),
        keepsFiles: (rules: { pathPatterns?: string[] }) => !!rules.pathPatterns?.length || this.lockedFoldersBesides(nameNow()).length > 0,
        // As they are now, under the project's name now.
        allows: () => {
          const c = this.projectStore.get(nameNow())?.config;
          return c?.runner === 'local' ? { webSearch: c.antigravityWebSearch === true, subagents: c.antigravitySubagents === true } : { webSearch: false, subagents: false };
        },
      },
      // The browser in the side panel (issue #749): none for the Helper or a locked project (lockdown A or B, design
      // choice 6); a lockdown set since the start is refused at each call.
      browser: helper || !this.desktopBrowser || isLocked(project) ? null : this.browserFor(info.id, project.name, this.desktopBrowser),
    };
  }

  /** The browser tools' handlers for a session, its lockdown read at each call (issue #749). */
  private browserFor(id: string, projectName: string, backend: SessionBrowser): NonNullable<SessionOptions['browser']> {
    return {
      backend, project: projectName, own: () => backend.ownAddresses(),
      refused: () => {
        const info = this.store.getSession(id);
        const now = info ? this.configOrNull(info) : null;
        return now && !isLocked(now) ? null : NO_BROWSER_LOCKED;
      },
    };
  }

  /**
   * What a session's signature is worked out from (issue #513): its project's texts as saved now (read at each call,
   * so a change and a rename are seen), the person's name, and the run and flow it works in; outside a run, none.
   */
  private async signatureLaunch(sessionId: string): Promise<SignatureLaunch> {
    const info = this.store.getSession(sessionId);
    const config = info ? this.projectStore.get(info.project)?.config : undefined;
    if (!info || !config) throw new Error('its project is gone');
    const run = info.runBlock ? await this.flowRuns.signatureFillIns(info.runBlock.run) : null;
    return {
      off: config.signature?.off === true,
      texts: signatureTexts(config.signature),
      values: { user: this.config.userName, project: config.name, run: run?.run ?? '', workflow: run?.workflow ?? '' },
      record: config.recordPosts !== false,
    };
  }

  // --- Lockdown (issue #109) ------------------------------------------------------------------------

  /** Every locked project's folders except this project's own. */
  private lockedFoldersBesides(project: string): string[] {
    return this.projectStore.list().filter((p) => p.config.name !== project && isLocked(p.config)).flatMap((p) => projectFolders(p.config));
  }

  /**
   * Gives a project's running sessions their sensitive list as it is now (issue #650): the config's patterns and the
   * project's. A change to the config file's own list does not come here by itself: running sessions keep that (issue
   * #353, test/config-watch.test.ts) until their project's list is next saved, when the config's patterns as they are
   * then come with it (self-check of #650, round 2).
   */
  private handOnSensitive(name: string): void {
    const project = this.projectStore.get(name)?.config;
    if (!project) return;
    for (const s of this.live.values()) if (s.info.project === name) s.setSensitive(this.sessionSensitive(project));
  }

  /** A session's sensitive list: the config's patterns and its project's (issue #650: also given to running sessions). */
  private sessionSensitive(project: ProjectConfig): { commandPatterns: string[]; pathPatterns: string[]; mcpTools: string[] } {
    return {
      commandPatterns: [...this.config.sensitive.commandPatterns, ...project.sensitive.commandPatterns],
      pathPatterns: [...this.config.sensitive.pathPatterns, ...project.sensitive.pathPatterns],
      mcpTools: [...this.config.sensitive.mcpTools, ...project.sensitive.mcpTools],
    };
  }

  /**
   * What lockdown changes in the settings a session is launched with: Remote Control and the board for a
   * locked project's manager (off unless let in), and, for every session of another project on this
   * computer, the locked folders kept from it (a container doesn't see this computer's folders). `key`
   * says the lockdown part alone in one string, so a change restarts exactly the sessions whose settings
   * it changes; it is the same for every session while nothing is locked (NO_LOCKDOWN_KEY).
   */
  private launchSettings(project: ProjectConfig, role: SessionRole): {
    others: ReturnType<typeof othersSettings>; airgap: { network: string[]; folders: string[]; sandbox: boolean } | null; board: boolean; remoteControl: string | null; key: string;
  } {
    const lock = lockdownOf(project);
    const locked = lock.level !== 'off';
    const others = project.runner === 'local' ? othersSettings(this.lockedFoldersBesides(project.name)) : null;
    const board = role === 'manager' && !!this.boards?.availableFor(project.name);
    const remoteControl = remoteControlName(role, project.name, this.config.remoteControl && (!locked || lock.remoteControl));
    const closed = locked && role === 'manager' ? { board: !lock.board, remoteControl: !lock.remoteControl } : null;
    // Level B: the airgap (its sessions' sandbox runs only on this computer; a container is its own wall).
    const airgap = lock.level === 'B' ? { network: lock.network ?? [], folders: projectFolders(project), sandbox: project.runner === 'local' } : null;
    // Only in the key when set, so every key from before level B existed still matches (NO_LOCKDOWN_KEY).
    return { others, airgap, board, remoteControl, key: JSON.stringify(airgap ? { others, closed, airgap } : { others, closed }) };
  }

  /** Records what lockdown settings a session was launched with, so a later change finds it (issue #109). */
  private noteLaunch(project: ProjectConfig, info: SessionInfo): void {
    this.store.setLaunchKey(info.id, this.launchSettings(project, info.role).key);
  }

  /**
   * After a project's lockdown, or a locked project's folders, changed: every running session whose
   * launch settings that changes is restarted with the new ones once it is free, keeping its
   * conversation (Martin, 2026-10-15: "launch-time settings apply after Ledung restarts that project's
   * sessions"). Ledung's own checks need nothing: they read the setting on every call.
   */
  relaunchChanged(): void {
    for (const s of this.live.values()) {
      const info = this.store.getSession(s.id);
      if (!info || info.status === 'ended') continue;
      const project = this.configOrNull(info);
      if (!project) continue;
      // A session from before lockdown existed has no record: it was launched with none.
      const launched = this.store.launchKey(s.id) ?? NO_LOCKDOWN_KEY;
      if (launched !== this.launchSettings(project, info.role).key) this.relaunching.add(s.id);
      // Its project's account changed: it switches at its next quiet moment (issue #395). Chats are told by
      // setAccountChoices, as a chat runs on the account it started with, which its settings don't say.
      if (info.project !== CHATS && info.project !== HELPER) this.noteSwitch(info, project.account ?? null);
    }
    void this.relaunchWaiting();
  }

  // --- Account switches (issue #395) -------------------------------------------------------------

  /**
   * A running session should run on `to` (null: the computer's own login): it waits to switch, unless it is on it
   * already. One that waits for, or failed, a switch to the same account is left as it is: a failed one is not
   * tried again on its own (point 6), only when the account changes again or on Try again.
   */
  private noteSwitch(info: SessionInfo, to: string | null): void {
    const now = info.accountSwitch ?? null;
    if ((info.account ?? null) === to) {
      if (now) this.setSwitch(info.id, null);
      return;
    }
    if (now && now.to === to) return;
    this.setSwitch(info.id, { to });
  }

  private setSwitch(id: string, value: AccountSwitch | null): void {
    this.store.updateSession(id, { accountSwitch: value });
    this.publish({ type: 'session', session: this.live.get(id)?.info ?? this.store.getSession(id)! });
  }

  /**
   * What a waiting switch waits for, so the page says it truly (acceptance of #395): a turn that ended with background
   * work or a wake-up left switches when that is done, and one with a repeating wake-up never does by itself.
   */
  private noteWaitsFor(info: SessionInfo, state: IdleState): void {
    const sw = info.accountSwitch;
    if (!sw || sw.failed) return;
    const turn = (state.info.status !== 'idle' && state.info.status !== 'starting') || state.turnOpen || state.pendingPermissions || !conversationId(info);
    const waitsFor: NonNullable<AccountSwitch['waitsFor']> = turn ? 'turn'
      : state.info.paused ? 'paused'
      : state.shellRunning ? 'command'
      : state.backgroundTasks || state.facts?.backgroundTasks ? 'background'
      : state.facts?.crons ? (state.facts.repeating ? 'repeating' : 'wakeup') : 'turn';
    // One left marked under way (Ledung stopped mid-switch) waits again, and says so.
    if (sw.underWay || (sw.waitsFor ?? 'turn') !== waitsFor) this.setSwitch(info.id, waitsFor === 'turn' ? { to: sw.to } : { to: sw.to, waitsFor });
  }

  /** Runs a switch (or lockdown restart) of `id`, kept in `switching` until it is over. */
  private async whileSwitching(id: string, work: () => Promise<void>): Promise<void> {
    let over!: () => void;
    this.switching.set(id, new Promise<void>((r) => { over = r; }));
    try {
      await work();
    } finally {
      this.switching.delete(id);
      over();
    }
  }

  /**
   * A sign-in refusal while a session switches accounts (acceptance of #395): the banner at the top of the page says
   * how to sign in, so the chat says only that it isn't signed in, and the long help shows once. The account's check
   * is run first, so the banner is there; one that then doesn't show it keeps the help in the chat.
   */
  private async switchRefusal(id: string, name: string, found: Promise<{ refuse: string } | { warn: string } | null>): Promise<{ refuse: string } | { warn: string } | null> {
    const r = await found;
    if (!r || !('refuse' in r) || !this.switching.has(id)) return r;
    await this.checkSignInOf(name).catch(() => undefined);
    this.publishAccounts();
    if (!this.signedOut().some((s) => s.account === name)) return r;
    const who = name === DEFAULT_ACCOUNT ? "The computer's own login" : `The account "${name}"`;
    return { refuse: `${who} is not signed in; the notice at the top of the page says how to sign in.` };
  }

  /**
   * Keeps whether a session's start was refused for sign-in, so a manager's start_manager that finds it ended can name
   * the account instead of the bare refusal (issue #514). A later start that passes forgets it.
   */
  private async noteSignIn(id: string, account: string | null, found: Promise<{ refuse: string } | { warn: string } | null>): Promise<{ refuse: string } | { warn: string } | null> {
    const r = await found;
    if (r && 'refuse' in r) this.signInRefused.set(id, account);
    else this.signInRefused.delete(id);
    return r;
  }

  /** Whether this session waits to switch accounts (a failed switch doesn't wait). */
  private switchDue(id: string): boolean {
    const sw = this.store.getSession(id)?.accountSwitch;
    return !!sw && !sw.failed;
  }

  /**
   * Stops the session and resumes it on `to`, keeping its conversation, folder, model, profile, permission mode and
   * secrets as any resume does (issue #395). A resume that fails there resumes it on the account it had, says so in
   * its chat and keeps the failure on the session, so it isn't tried again on its own. "Now on …" is startResumed's.
   */
  private async switchAccount(id: string, session: Session, to: string | null, by: string | null): Promise<void> {
    const from = this.store.getSession(id)?.account ?? null;
    const reason = by
      ? `Stopped by ${by} to switch to ${accountLabel(to)} now; its conversation is kept.`
      : `Ledung restarted this session to switch to ${accountLabel(to)}; its conversation is kept.`;
    // A prompt open now (only Switch now stops one) is withdrawn by the stop; the chat says which, so it isn't missed.
    const prompts = this.store.pendingPermissions().filter((p) => p.sessionId === id);
    // Marked before the stop, so the page never sees this "Stopping" as a plain Stop and keeps Send working.
    this.setSwitch(id, { to, underWay: true });
    await session.stop(reason, { restart: true });
    this.live.delete(id);
    for (const p of prompts) {
      const text = `The open permission prompt (${p.toolName}: ${shortRequest(p.input)}) was dropped by the switch; ask again if it is still needed.`;
      this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text }) });
    }
    let failed: string | null;
    // A start that ended has said why in the chat already ("Could not start: …"); a resume that threw has not.
    let said = false;
    try {
      const after = await this.resume(id, { account: to });
      failed = after.status === 'ended' ? after.endReason ?? 'it could not start.' : null;
      said = true;
    } catch (e) {
      failed = (e as Error).message;
    }
    if (failed === null) return;
    console.error(`Account switch of ${id} to ${to ?? 'default'}: ${failed}`);
    this.setSwitch(id, { to, failed });
    const text = `Couldn't switch to ${accountLabel(to)}, so it stays on ${accountLabel(from)}${said ? '; why is above.' : `: ${failed}`}`;
    this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text }) });
    try {
      await this.resume(id, { account: from });
    } catch (e) {
      // Then it has ended as any resume that fails does, with the reason in its chat.
      console.error(`Resuming ${id} on ${from ?? 'default'} after a failed switch: ${(e as Error).message}`);
    }
  }

  /**
   * The session header's buttons for a switch (issue #395): "now" switches a waiting session at once, stopping
   * what it is doing (the page asked first); "retry" lets a failed one switch again at its next quiet moment.
   */
  async accountSwitchAction(id: string, action: unknown): Promise<void> {
    const info = this.store.getSession(id);
    if (!info) throw new UserError('No such session.');
    const sw = info.accountSwitch;
    if (!sw) throw new UserError('This session is not waiting to switch accounts.');
    if (action === 'retry') {
      if (!sw.failed) return;
      this.setSwitch(id, { to: sw.to });
      void this.relaunchWaiting();
      return;
    }
    if (action !== 'now') throw new UserError('Send action "now" or "retry".');
    if (sw.failed) throw new UserError('The last switch failed; use Try again.');
    const session = this.live.get(id);
    if (!session || info.status === 'ended') throw new UserError('The session has ended; it resumes on the new account.');
    if (!conversationId(info)) throw new UserError('The session has not started yet; try again once it has.');
    if (this.switching.has(id)) return;
    // A plain Stop under way would mark the restarted session ended (code review of #395, finding 4).
    if (info.status === 'stopping') throw new UserError('The session is stopping; it resumes on the new account.');
    this.relaunching.delete(id);
    await this.whileSwitching(id, () => this.switchAccount(id, session, sw.to, this.config.userName));
    this.dispatch();
  }

  /**
   * Restarts the waiting sessions that are free now: idle, not paused, no turn, prompt, background work
   * or wake-up that a restart would lose. The others are tried again at their next turn end and every
   * minute. An open question is no reason to wait: questions are kept, and the answer is delivered after.
   */
  async relaunchWaiting(): Promise<string[]> {
    const done: string[] = [];
    // With the sessions waiting to switch accounts (issue #395): the same quiet moment, and one restart does both.
    const switches = [...this.live.keys()].filter((id) => this.switchDue(id));
    for (const id of new Set([...this.relaunching, ...switches])) {
      // Another call may have taken it meanwhile (they overlap across awaits; review m1): never twice.
      if (this.switching.has(id) || (!this.relaunching.has(id) && !this.switchDue(id))) continue;
      const session = this.live.get(id);
      const info = this.store.getSession(id);
      if (!session || !info || info.status === 'ended') {
        this.relaunching.delete(id);
        continue;
      }
      const state = session.idleState();
      // "starting" with no turn open is a resumed session not spoken to since (resumedState), as quiet as an idle one;
      // one that has no Claude Code session id yet can't be resumed, so it waits for one.
      // A running "!" command would be ended by the stop (code review of #395, finding 2); its end tries again.
      if (!state || (state.info.status !== 'idle' && state.info.status !== 'starting') || state.info.paused || state.turnOpen || state.pendingPermissions
        || state.shellRunning || state.backgroundTasks || state.facts?.backgroundTasks || state.facts?.crons || !conversationId(info)) {
        if (state) this.noteWaitsFor(info, state);
        continue;
      }
      this.relaunching.delete(id);
      const sw = info.accountSwitch && !info.accountSwitch.failed ? info.accountSwitch : null;
      try {
        await this.whileSwitching(id, async () => {
          if (sw) {
            await this.switchAccount(id, session, sw.to, null);
          } else {
            await session.stop('Ledung restarted this session to apply lockdown settings; its conversation is kept.', { restart: true });
            this.live.delete(id);
            await this.resume(id);
          }
        });
        done.push(id);
      } catch (e) {
        console.error(`${sw ? 'Account switch' : 'Lockdown restart'} of ${id}: ${(e as Error).message}`);
      }
    }
    if (done.length) this.dispatch();
    return done;
  }

  /**
   * restart_self (issue #597): the manager's countdown is over, so its process is stopped and its conversation resumed in
   * a new one, with the tool list, profile and settings as they are now; the note it left waits in its inbox and is
   * delivered by the resume. The same stop and resume as a lockdown restart, so a waiting one is done by this one too.
   */
  private async restartAtOwnRequest(id: string): Promise<void> {
    const session = this.live.get(id);
    // A switch or another restart under way already starts a new process.
    if (!session || this.switching.has(id)) return;
    this.relaunching.delete(id);
    try {
      await this.whileSwitching(id, async () => {
        await session.stop('Restarted at its own request (restart_self) to load its tools, profile and settings fresh; its conversation is kept.', { restart: true });
        this.live.delete(id);
        await this.resume(id);
      });
    } catch (e) {
      console.error(`Restart of ${id} at its own request: ${(e as Error).message}`);
    }
    this.dispatch();
  }

  // --- Updated instructions (issue #546) ----------------------------------------------------------

  /**
   * Every live session whose Ledung instructions changed since its conversation got them is brought up to date once
   * per change (Simon, 2026-12-03: always automatic, no setting). Managers and chats are compacted at a quiet moment,
   * after a restart that keeps the conversation when their process runs with older text (a compact brings back what
   * the process was launched with); working sessions, a run's or a manager's, get the changed lines as a note with
   * their next message instead, never a compact mid-task. Called every minute and at each turn end.
   */
  async refreshInstructions(): Promise<void> {
    if (this.refreshingInstructions) return;
    this.refreshingInstructions = true;
    try {
      for (const [id, session] of [...this.live]) {
        try {
          await this.refreshInstructionsOf(id, session);
        } catch (e) {
          console.error(`Instructions refresh of ${id}: ${(e as Error).message}`);
        }
      }
    } finally {
      this.refreshingInstructions = false;
    }
  }

  private async refreshInstructionsOf(id: string, session: Session): Promise<void> {
    const info = this.store.getSession(id);
    if (!info || info.status === 'ended' || info.project === HELPER || !conversationId(info)) return;
    // A lockdown restart or account switch first: it restarts the process anyway, and one restart at a time.
    if (this.switching.has(id) || this.relaunching.has(id) || this.switchDue(id)) return;
    // Throws when the project's flow can't be read: no change is taken from a passing read problem.
    const current = await session.currentInstructions();
    if (current === null) return;
    const state = this.store.instructionsState(id);
    const how = info.role === 'manager' || info.project === CHATS ? 'compact' : 'note';
    const action = refreshAction(state, current, how);
    if (action === 'none') {
      this.instructionsSeen.delete(id);
      return;
    }
    if (action === 'baseline') {
      this.store.setInstructionsState(id, { held: current });
      return;
    }
    // The same text at two checks in a row (a minute apart at most), so a change being saved isn't acted on halfway.
    const fingerprint = instructionsFingerprint(current);
    if (this.instructionsSeen.get(id) !== fingerprint) {
      this.instructionsSeen.set(id, fingerprint);
      return;
    }
    const version = runningVersion();
    if (action === 'note') {
      // Added only between turns: added mid-turn, the turn's end would deliver it alone and start a turn of its own;
      // added now, it waits for the session's next message (its next step, its manager's word).
      const turn = session.idleState();
      if (!turn || (turn.info.status !== 'idle' && turn.info.status !== 'starting') || turn.turnOpen || info.compacting) return;
      // A note still waiting from an earlier change is replaced, and the new one counts from what the session last got.
      const waiting = this.store.undeliveredInbox(id).filter((i) => i.source === quiet('ledung') && isRefreshNote(i.text));
      const base = (waiting.length ? this.store.instructionsNoteBase(id) : null) ?? state.held!;
      const changes = changedLines(base, current);
      this.store.dropInbox(waiting.map((i) => i.id));
      this.store.setInstructionsState(id, { acted: fingerprint, held: current, notebase: base });
      this.store.addInbox(id, quiet('ledung'), refreshNote(version, changes));
      this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text: noteSentEvent(version) }) });
      return;
    }
    if (!this.quietForRefresh(id, session, info)) return;
    const changes = changedLines(state.held!, current);
    // Marked before anything is done, so a failure is never tried again for the same change (no compact loop).
    this.store.setInstructionsState(id, { acted: fingerprint });
    if (action === 'restart') {
      await this.whileSwitching(id, async () => {
        await session.stop("Ledung restarted this session to load its updated instructions; its conversation is kept.", { restart: true });
        this.live.delete(id);
        await this.resume(id);
      });
      // The new process has today's text unless it changed again meanwhile: then the next change does it.
      if (this.store.instructionsState(id).launched !== current) return;
    }
    const refused = this.management.refreshCompact(id);
    if (refused) return;
    this.store.setInstructionsRefreshing(id, { event: refreshedEvent(version), note: refreshNote(version, changes) });
    this.live.get(id)?.deliver();
  }

  /**
   * Nothing a compact would get in the way of (issue #546): idle, not paused, no turn, prompt, "!" command, background
   * work or wake-up, no open question, nothing waiting to be delivered, and no clear or compact already on its way.
   */
  private quietForRefresh(id: string, session: Session, info: SessionInfo): boolean {
    const state = session.idleState();
    if (!state || (state.info.status !== 'idle' && state.info.status !== 'starting') || state.info.paused || state.turnOpen || state.pendingPermissions
      || state.shellRunning || state.backgroundTasks || state.facts?.backgroundTasks || state.facts?.crons) return false;
    if (info.compacting || this.management.pendingClearOrCompact(id)) return false;
    if (this.store.openQuestionCount(id) > 0 || this.store.pendingPermissions().some((p) => p.sessionId === id)) return false;
    return !this.store.undeliveredInbox(id).length && !this.store.heldMessages(id).length && !this.store.undeliveredAnswers(id).length;
  }

  /** Sessions waiting to be restarted with new lockdown settings. */
  waitingRelaunch(): string[] {
    return [...this.relaunching];
  }

  /**
   * Whether these settings open a locked project up: a lower level, or the board or Remote Control let
   * in; config null: the project is removed. Only the user does that, from the open page (Martin,
   * 2026-10-15); the server asks for the page's key.
   */
  lockdownOpensUp(name: string, config: Record<string, unknown> | null): boolean {
    const current = this.projectStore.get(name)?.config;
    if (!current) return false;
    if (config === null) return isLocked(current);
    return opensUp(lockdownOf(current), lockdownOf(config as ProjectConfig));
  }

  /**
   * Whether these settings loosen what reaches the user (issue #107): a sensitive pattern removed, a new
   * grant or dev ship command, project tools unasked. name null, or no such project: a new one. Like
   * opening a lockdown up, only the user does that, from the open page; the server asks for its key.
   */
  gateLoosens(name: string | null, config: Record<string, unknown>): boolean {
    return loosensGate((name && this.projectStore.get(name)?.config) || null, config);
  }

  /**
   * A locked project's folders are its own (issue #109): no other project may have its folder or an extra
   * folder inside one, and a project can't be locked while another one's folder is inside its own.
   */
  private checkLockdown(config: ProjectConfig): void {
    const lock = lockdownOf(config);
    const problem = levelProblem(lock);
    if (problem) throw new UserError(problem);
    const mine = projectFolders(config);
    for (const other of this.projectStore.list()) {
      if (other.config.name === config.name) continue;
      if (isLocked(other.config)) {
        for (const f of mine) {
          const hit = overlapProblem(f, other.config.name, projectFolders(other.config));
          if (hit) throw new UserError(hit);
        }
      }
      if (lock.level === 'off') continue;
      for (const f of projectFolders(other.config)) {
        const hit = mine.find((m) => within(m, f));
        if (hit) throw new UserError(`The project "${other.config.name}" has ${f} inside this project's folder ${hit}, and a locked project's folders are its own. Change or remove "${other.config.name}" first.`);
      }
    }
  }

  /** checkLockdown for settings not parsed yet: a settings error reads as one. */
  private checkLockdownOf(raw: unknown): void {
    let config: ProjectConfig;
    try {
      config = parseProject(raw);
    } catch (e) {
      throw new UserError((e as Error).message);
    }
    this.checkLockdown(config);
  }

  get userName(): string {
    return this.config.userName;
  }

  /** What the page gets with every load: the open questions and the 50 most recently closed, whole. */
  questions(): QuestionInfo[] {
    return this.store.listQuestions();
  }

  /**
   * Waiting for you history (issue #306), read when it opens (GET /api/question-history): per project the last 100
   * answered, or every one of the last 30 days if that is more, light; and the sessions they name, for their names and
   * projects, which a page load carries only for recent ones (issue #229).
   */
  questionHistory(now = Date.now()): { questions: QuestionInfo[]; sessions: SessionInfo[] } {
    const questions = this.store.questionHistory(HISTORY_PER_PROJECT, now - HISTORY_DAYS * 24 * 60 * 60 * 1000);
    const named = new Set(questions.flatMap((q) => [q.sessionId, q.addressedTo, q.answeredBy ?? '']));
    return { questions, sessions: this.sessions().filter((s) => named.has(s.id)) };
  }

  /** One whole question for the page (GET /api/questions/:id): a light one from history, opened (issue #306). */
  question(id: number): QuestionInfo {
    const q = Number.isInteger(id) ? this.store.getQuestion(id) : undefined;
    if (!q) throw new UserError('No such question.');
    return { ...q, project: this.store.getSession(q.sessionId)?.project ?? null };
  }

  /**
   * The user's answer to a question; it reaches the session as soon as the session is free. `here`: given on
   * this computer, not through the public name, so it can name a manager's Settings action (issue #263).
   */
  async answerQuestion(id: number, answer: string, here = false, parts?: AnswerParts | null): Promise<QuestionInfo> {
    const asked = this.store.getQuestion(id);
    let stored: AnswerParts | null = null;
    if (parts) {
      // The request page sends the parts (issue #502); Ledung writes the answer text from them, so a preset's is today's.
      if (!asked) throw new UserError('No such question.');
      const built = requestAnswer(asked, parts, this.config.userName);
      if ('problem' in built) throw new UserError(built.problem);
      answer = built.answer;
      stored = built.parts;
    }
    if (!answer.trim()) throw new UserError('The answer is empty.');
    // A question of a manager replaced since (#810, code review): it is the new one's, so the answer reaches a manager
    // that runs. Moved when it was replaced; this catches one left behind.
    const askedBy = asked ? this.store.getSession(asked.sessionId) : undefined;
    if (askedBy?.replacedBy && asked?.status === 'open') this.store.moveOpenQuestions(askedBy.id, askedBy.replacedBy);
    const form = !stored && isReview(asked?.details) && !isRequest(asked!) ? reviewAnswerProblem(answer) : null;
    if (form) throw new UserError(form);
    if (!this.store.answerQuestion(id, answer.trim(), 'user', null, here, stored)) throw new UserError('This question is no longer open.');
    const q = this.store.getQuestion(id)!;
    // Orders first, before anything is awaited: the answer may reach the manager meanwhile, and it names them. A keep-it
    // question's Keep puts its order back in force, Drop ends it (issue #105); Confirm order on a question that showed
    // the exact commands puts them in force (issue #815).
    this.orders.answered(q, this.away.current());
    this.publish({ type: 'question', question: q });
    this.recordAllowAlways(q);
    // An answer about a merge goes on its pull request (issue #794), by itself: the answer never waits for GitHub.
    void this.mergeRecords.answered(q);
    // A question that went to a manager: tell the manager Simon answered it directly.
    this.management.onUserAnswered(q);
    // A proposed workflow change is saved on Accepted (part 3e), before the answer reaches the manager.
    await this.settleProposal(q);
    // A person block's answer moves its run (workflow part 3b).
    await this.flowRuns.onAnswered(q).catch((e) => console.error(`Workflow: ${(e as Error).message}`));
    // A held first board post waits for this answer (decision 6). Awaited, so the note on how the post went
    // reaches the manager together with the answer, in one turn rather than two (step 3 live test).
    await this.boards?.onUserAnswered(q).catch((e) => console.error(`Board: ${(e as Error).message}`));
    // An ended session is resumed, and gets the answer once it is up ("Resume and deliver", step 2).
    try {
      await this.resumeIfEnded(q.sessionId);
    } catch (e) {
      throw new UserError(`The answer is saved, but the session could not be resumed: ${(e as Error).message}`);
    }
    this.live.get(q.sessionId)?.deliver();
    return this.store.getQuestion(id)!;
  }

  /**
   * The person's Allow always on a refused call (issue #225): the exact command becomes a rule of the session's
   * project, with who allowed it, when and on which question, before the answer reaches the session, so its retry is
   * let through by the rule. Only the person's own tap on the button the question offered counts (allowsAlways).
   */
  private recordAllowAlways(q: QuestionInfo): void {
    if (recordAllowAlways(this.store, q, this.config.userName)) this.publishProjects();
  }

  /**
   * "Dismiss these" (issue #548): a question about a call the auto mode classifier refused closes as no longer
   * needed, kept in history. Only such a question; nothing is allowed by it, and the session isn't told.
   */
  dismissRefusal(id: number): void {
    const q = this.store.getQuestion(id);
    const r = q?.details?.refusal;
    if (!q || !r || r.held) throw new UserError('Only a question about a refused call can be dismissed this way.');
    if (!this.store.withdrawQuestion(id, `Dismissed by ${this.config.userName} as no longer needed.`)) throw new UserError('This question is no longer open.');
    this.publish({ type: 'question', question: this.store.getQuestion(id)! });
  }

  /** A session's refused calls, newest first (issue #548). */
  refusedCalls(id: string): RefusedCallInfo[] {
    if (!this.store.getSession(id)) throw new UserError('No such session.');
    return this.store.refusedCalls(id).map(refusedCallInfo);
  }

  withdrawQuestion(id: number): void {
    if (!this.store.withdrawQuestion(id, `Withdrawn by ${this.config.userName}.`)) throw new UserError('This question is no longer open.');
    this.publish({ type: 'question', question: this.store.getQuestion(id)! });
    // A person block's question: its run goes back to its coordinator (workflow part 3b).
    this.flowRuns.onWithdrawn(this.store.getQuestion(id)!);
  }

  projects(): ProjectInfo[] {
    return this.projectStore.list().map((p) => this.projectInfo(p));
  }

  private publishProjects(): void {
    this.publish({ type: 'projects', projects: this.projects() });
    // A project added or removed may finish or reopen a setup step.
    this.publishHelper();
  }

  // --- Projects (projects and accounts, P1) ------------------------------------------------------

  // --- Accounts (projects and accounts, P3) ------------------------------------------------------

  /**
   * The tools managers learn (issue #431), for a session on this computer: its user's servers go in the record, a
   * manager's calls too, and a manager whose workflow turns learning on (`limit`) starts with only the learned ones.
   */
  private learnedToolsFor(project: ProjectConfig, info: SessionInfo, limit: boolean): SessionOptions['learnedTools'] {
    if (project.runner !== 'local' || info.project === HELPER) return undefined;
    const manager = info.role === 'manager' && info.project !== CHATS;
    return {
      noteInit: (servers) => this.managerTools.noteInit(servers),
      noteCalls: manager ? (content) => this.managerTools.noteCalls(content) : undefined,
      limit: manager && limit ? (installed) => this.managerTools.forManager(installed) : undefined,
    };
  }

  /**
   * What a project's flow checks know of agents (#751): its worker agent (#598), the agents switched on in the running
   * config, the models Codex offered here, and whether it runs in a container. Read now, so a run's check at a block
   * sees an agent switched off since the flow was saved.
   */
  private flowAgents(project: ProjectConfig): FlowAgents {
    return {
      default: project.agent ?? DEFAULT_AGENT,
      on: this.agentsOn().map((a) => a.id),
      models: { codex: this.codexAccounts.models().map((m) => m.id) },
      container: project.runner === 'docker',
    };
  }

  /** Files that may be in a project and say what its other sessions run: Ledung's config, its workflow's profiles and the settings files those name. */
  private settingsFilesOf(project: ProjectConfig): string[] {
    const workflow = chosenWorkflow(workflowsOf(this.config), project);
    const at = project.runner === 'local' ? project.path : null;
    const profiles = Object.values(this.profilesFor(project).profiles).flatMap((p) => (p.settingsFile && at ? [path.join(at, settingsFilePath(p.settingsFile))] : []));
    return [configPath(), ...(workflow ? [profilesFilePath(workflow)].filter((f): f is string => f !== null) : []), ...profiles];
  }

  /**
   * The profiles a project's sessions can use (#298): its workflow's file, read now, under this computer's config.
   * Chats and projects that follow no workflow, or one without a profiles file, get the computer's own.
   */
  private profilesFor(project: ProjectConfig): EffectiveProfiles {
    const workflow = chosenWorkflow(workflowsOf(this.config), project);
    const read = workflow && projectWorkflow(workflow, project) ? readWorkflowProfiles(workflow) : null;
    return effectiveProfiles(this.config, read);
  }

  /** The builder's save running per project (#311): the next waits for it. */
  private readonly flowSaves = new Map<string, Promise<void>>();

  /** Where a project's flow may be (issue #310): its own folder, then the shared workflow it follows. */
  private flowPlacesOf(project: ProjectConfig): FlowPlace[] {
    const container = project.runner === 'docker' ? new DockerRunner(project, 'flow') : null;
    const workflows = workflowsOf(this.config);
    // All the workflows, so a project whose folder is one of theirs can't save into it (ledung#109).
    return flowPlaces(project, chosenWorkflow(workflows, project), container ? {
      read: (files, max, budget) => container.readInsideProject(files, max, budget),
      list: () => container.listFlowFolder(),
      write: (files) => container.writeFlowFiles(files),
    } : undefined, workflows);
  }

  /**
   * The run tools for one session (workflow part 3), or null when its project doesn't follow a flow: switched off, or no
   * flow.json there. An error reaches the session as the tool's answer.
   */
  private async runHandlers(project: ProjectConfig, sessionId: string): Promise<RunHandlers | null> {
    if (project.followFlow === false) return null;
    // As the tools read it, so they are offered only when they can work (review of 3a).
    if (!(await readFlows(this.flowPlacesOf(project)).catch(() => null))) return null;
    const plain = async (fn: () => Promise<string>) => {
      try {
        return await fn();
      } catch (e) {
        throw e instanceof FlowRunError ? new Error(e.message) : e;
      }
    };
    return {
      // A block's session does its step and starts no runs (final review of part 3, finding 2).
      ...(this.store.getSession(sessionId)?.runBlock ? {} : { start: (a: Parameters<NonNullable<RunHandlers['start']>>[0]) => plain(() => this.flowRuns.start(sessionId, a)) }),
      step: (a) => plain(() => this.flowRuns.step(sessionId, a)),
      status: (run) => plain(() => this.flowRuns.status(sessionId, run)),
      // ask_user at a run's person step (#291).
      writeUp: async (a) => {
        try {
          return await this.flowRuns.writeUp(sessionId, a);
        } catch (e) {
          throw e instanceof FlowRunError ? new Error(e.message) : e;
        }
      },
      writeUpAsked: (q) => {
        try {
          this.flowRuns.writeUpAsked(q);
        } catch (e) {
          throw e instanceof FlowRunError ? new Error(e.message) : e;
        }
      },
    };
  }

  /** flow_propose for one manager (part 3e): a container project's manager gets the guide from it too. */
  private proposeHandlers(project: ProjectConfig, managerId: string): ProposeHandlers {
    return {
      propose: (changes, why) => this.proposeFlow(managerId, changes, why),
      ...(project.runner === 'docker' ? { guide: () => workflowGuide() } : {}),
    };
  }

  /**
   * A manager's proposed workflow change (part 3e): checked as the builder checks a save, kept, and put to the person as
   * a review with the flows before and after; nothing is written until it is accepted.
   */
  async proposeFlow(managerId: string, changes: ProposedChange[], why: string, forProject?: string): Promise<string> {
    const manager = this.store.getSession(managerId);
    // The Ledung Helper proposes for a project it names, never a locked one (ledung-helper.md); a manager for its own.
    const helper = manager?.project === HELPER;
    if (!manager || (manager.role !== 'manager' && !helper)) throw new Error('Only a manager proposes workflow changes.');
    if (helper && !forProject) throw new Error('Name the project.');
    const project = this.project(helper ? forProject! : manager.project);
    if (helper && isLocked(project)) throw new Error(`The project "${project.name}" is locked: only ${this.config.userName} changes it, in the page.`);
    // A plain read: a proposal needs no origin parts (review of part b).
    const view = await this.plainFlowView(project.name);
    let data;
    try {
      data = await buildProposal(view, changes, why, profileNames(this.profilesFor(project).profiles), this.flowAgents(project));
    } catch (e) {
      throw e instanceof FileError ? new Error(`${e.message} Nothing was proposed.`) : e;
    }
    const proposal = this.proposals.create(project.name, managerId, data);
    const faults = data.problems.filter((p) => !p.hint);
    const hints = data.problems.filter((p) => p.hint);
    const listed = (list: typeof faults) => list.slice(0, 12).map((p) => `- ${p.at}: ${p.message}`).join('\n');
    const tiers = tiersOf(project.questionTiers);
    const details: QuestionDetails = {
      title: `Workflow change: ${cutAtWord(why.trim().split('\n')[0]!, 90)}`,
      tier: tiers.find((t) => /process/i.test(t)) ?? tiers[0],
      flowProposal: proposal.id,
      // The helper proposes for another project than its own (ledung-helper.md): the review loads that one's.
      ...(helper ? { flowProject: project.name } : {}),
      review: {
        solving: why.trim(),
        done: `${manager.title} proposes this change to ${project.name}'s workflow:\n\n${proposalSummary(data)}\n\nThe diagrams below show each flow before and after. Accepted saves it into the project's .ledung/workflow.`,
        notes: (faults.length
          ? `The checks find ${faults.length === 1 ? 'one problem' : `${faults.length} problems`} in the workflow as it would be:\n\n${listed(faults)}`
          : `The checks find no problems in the workflow as it would be.${hints.length ? ` Hints:\n\n${listed(hints)}` : ''}`)
          // workflow-origin.md, section 5: only Ledung writes a copy's origin.
          + (data.originKept ? '\n\nOrigin kept as recorded: the proposed flow.json left out or changed where this copy came from, and only Ledung writes that.' : ''),
      },
    };
    const q = this.store.createQuestion({ sessionId: managerId, question: questionText(undefined, details), options: null, addressedTo: 'user', details });
    this.proposals.setQuestion(proposal.id, q.id);
    this.publish({ type: 'question', question: q });
    // In the helper's chat, a card opens the review (ledung-helper.md).
    // During the setup, for its project, the workflow step's own card opens it instead: one card (acceptance round 1, 6.2).
    const inSetup = helper && this.setupView().phase === 'helper' && this.setupState().project === project.name;
    if (helper && !inSetup) this.addCard(managerId, { kind: 'review', title: `Review the workflow for ${project.name}`, question: q.id, project: project.name });
    if (inSetup) this.publishHelper();
    return `Your change is put to ${this.config.userName} as review #${q.id}, with the flows before and after.${faults.length ? ` The checks find ${faults.length} problem${faults.length === 1 ? '' : 's'} (said in the review):\n${listed(faults)}\nIf they are real, propose again with them fixed and withdraw review #${q.id}.` : ''} ` +
      'Accepted saves it; Changes needed comes back with the note. End your turn now.';
  }

  /** A proposal for the page's review (part 3e). */
  flowProposal(name: string, id: number): FlowProposal {
    const p = this.proposals.get(id);
    if (!p || p.project !== name) throw new UserError('There is no such proposal in this project.');
    const { manager: _, ...shown } = p;
    return shown;
  }

  /**
   * The person answered a proposal's review (part 3e): Accepted saves it through the builder's save (each file the
   * version read when it was proposed), Changes needed declines it; the manager is told how the save went.
   */
  private async settleProposal(q: QuestionInfo): Promise<void> {
    const p = q.details?.flowProposal ? this.proposals.get(q.details.flowProposal) : undefined;
    // Only the review it was put as: the one link from an answer to a write (review of 3e).
    if (!p || p.question !== q.id || p.state !== 'open' || q.answer === null) return;
    const accepted = q.answer.trim() === ACCEPTED || q.answer.trim().startsWith(`${ACCEPTED}`);
    if (!accepted) {
      this.proposals.setState(p.id, 'declined');
      return;
    }
    try {
      // What the person saw checked must still be the workflow it is saved into (review of 3e): any file changed since,
      // also one the proposal doesn't write (a flow it runs, a brief), and it is not saved.
      const now = (await this.plainFlowView(p.project)).versions;
      const moved = [...new Set([...Object.keys(p.read ?? {}), ...Object.keys(now)])].filter((f) => (p.read ?? {})[f] !== now[f]);
      if (moved.length) throw new Error(`the workflow changed since it was proposed (${moved.slice(0, 5).join(', ')}), so what was checked is not what would be saved.`);
      await this.saveFlow(p.project, p.writes);
      this.proposals.setState(p.id, 'saved');
      this.noteFlowSaved(p.project);
      this.store.addInbox(p.manager, 'ledung', `Ledung: ${this.config.userName} accepted review #${q.id}, and your workflow change is saved into ${p.project}'s .ledung/workflow (${p.writes.map((w) => w.path).join(', ')}). The workflow page shows it. Run tools added for a project that had no flow come with your next start.`);
    } catch (e) {
      this.proposals.setState(p.id, 'failed');
      this.store.addInbox(p.manager, 'ledung', `Ledung: ${this.config.userName} accepted review #${q.id}, but the change could not be saved: ${(e as Error).message} Read the workflow files again and propose it anew.`);
    }
  }

  /** The person stops a run from the Runs list (final review of part 3, finding 3). */
  async stopRunFromPage(name: string, run: string): Promise<void> {
    if (!this.projectStore.get(name)) throw new UserError(`There is no project named "${name}".`);
    try {
      await this.flowRuns.stopByPerson(name, run, this.config.userName);
    } catch (e) {
      throw e instanceof FlowRunError ? new UserError(e.message) : e;
    }
  }

  /** The person takes a step an outcome check refused (#497): their word is never checked. */
  async takeRunAnyway(name: string, run: string): Promise<void> {
    if (!this.projectStore.get(name)) throw new UserError(`There is no project named "${name}".`);
    try {
      await this.flowRuns.takeAnyway(name, run, this.config.userName);
    } catch (e) {
      throw e instanceof FlowRunError ? new UserError(e.message) : e;
    }
  }

  /** The person starts a queued run past its limit (part 3f). */
  async startRunAnyway(name: string, run: string): Promise<void> {
    if (!this.projectStore.get(name)) throw new UserError(`There is no project named "${name}".`);
    try {
      await this.flowRuns.startAnyway(name, run, this.config.userName);
    } catch (e) {
      throw e instanceof FlowRunError ? new UserError(e.message) : e;
    }
  }

  /**
   * Which projects have a workflow, a flow found in their own folder or a shared workflow's (one that can't be read
   * counts: its page says why), for the sidebar's Workflow row (Simon, 2026-11-04). Only flow.json is read.
   */
  workflowsPresent(): Promise<Record<string, boolean>> {
    // One read at a time, and its answer shared for a few seconds: a save tells every open page at once, and each asks
    // (second review of the row: a docker exec per container project per page).
    const now = Date.now();
    if (this.workflowsRead && now - this.workflowsRead.at < WORKFLOWS_FRESH_MS) return this.workflowsRead.answer;
    const answer = this.readWorkflowsPresent();
    this.workflowsRead = { at: now, answer };
    answer.catch(() => { this.workflowsRead = null; });
    return answer;
  }

  private workflowsRead: { at: number; answer: Promise<Record<string, boolean>> } | null = null;

  private async readWorkflowsPresent(): Promise<Record<string, boolean>> {
    const projects = this.projectStore.list().map((p) => p.config);
    // A container's read that fails says "refused" for every file (review of the row): only a local refusal is a flow
    // that is there but unreadable. A container slow to answer counts as none rather than holding every project's row.
    const has = (p: ProjectConfig) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([
        findFlow(this.flowPlacesOf(p)).then((f) => f !== null && ('text' in f || p.runner === 'local' || f.place.kind === 'workflow'), () => false),
        new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), WORKFLOWS_READ_MS); }),
      ]).finally(() => clearTimeout(timer));
    };
    const found = await Promise.all(projects.map(has));
    return Object.fromEntries(projects.map((p, i) => [p.name, found[i]!]));
  }

  /** A project's runs for the workflow page (part 3), the latest changed first. */
  flowRunsOf(name: string): FlowRun[] {
    if (!this.projectStore.get(name)) throw new UserError(`There is no project named "${name}".`);
    return this.flowRuns.list(name);
  }

  /** The workflow page (issue #310, part 1): a project's flow with its texts and the checks' problems, read-only. */
  async flowView(name: string): Promise<FlowView> {
    const project = this.projectStore.get(name)?.config;
    if (!project) throw new UserError(`There is no project named "${name}".`);
    const places = this.flowPlacesOf(project);
    const view = await this.plainFlowView(name);
    // workflow-origin.md: what a split-off records, whether a copy's original changed since, "Record where this came
    // from". Each part fails on its own (originInfo), so a split-off never loses its origin to another part's error.
    const workflows = workflowsOf(this.config).map((w) => ({ name: w.name, folder: w.folder, place: workflowPlace(w) }));
    const origin = await originInfo(view, places, workflows, { dismissed: this.store.getMeta(`${ORIGIN_DISMISSED}${project.name}`) !== null });
    // #497: a check the flow names that this computer's settings have no command for is taken unchecked; said here as a
    // hint, since the command is the project's on each computer, not the flow's.
    const commands = new Set(Object.keys(project.flowChecks ?? {}));
    return {
      ...view, ...origin,
      problems: [...view.problems, ...(view.flow ? uncheckedHints(view.flow, commands) : [])],
      flows: view.flows.map((f) => (f.flow ? { ...f, problems: [...f.problems, ...uncheckedHints(f.flow, commands)] } : f)),
    };
  }

  /** The flow as read, with its checks, and none of the origin parts: for a proposal and its Accept (review of part b). */
  private async plainFlowView(name: string): Promise<FlowView> {
    const project = this.projectStore.get(name)?.config;
    if (!project) throw new UserError(`There is no project named "${name}".`);
    // A block's profile is checked against what the project's sessions can use: the config and its workflow's profiles file (#298).
    return readFlowView(project.name, this.flowPlacesOf(project), profileNames(this.profilesFor(project).profiles), this.flowAgents(project));
  }

  /** The person dismissed "Record where this came from" for a project's older copy (workflow-origin.md, section 4). */
  async dismissAdoptOrigin(name: string): Promise<FlowView> {
    if (!this.projectStore.get(name)) throw new UserError(`There is no project named "${name}".`);
    this.store.setMeta(`${ORIGIN_DISMISSED}${name}`, new Date().toISOString());
    return this.flowView(name);
  }

  /**
   * The builder saves (issue #311, part 2, design decision 4): the files straight into the project's own
   * .ledung/workflow, each the version the page read, then the workflow as it now reads.
   */
  async saveFlow(name: string, files: unknown): Promise<FlowView> {
    const project = this.projectStore.get(name)?.config;
    if (!project) throw new UserError(`There is no project named "${name}".`);
    const places = this.flowPlacesOf(project);
    const own = places.find((p) => p.kind === 'project');
    // A project whose folder is a shared workflow's: refused with the reason (ledung#109).
    if (!own) throw new UserError(places.find((p) => p.readOnly)?.readOnly ?? `Ledung can't write into ${name}'s folder.`);
    // One save per project at a time, so two that read the same versions can't both pass the check (review of #311, finding 2).
    const before = this.flowSaves.get(project.name) ?? Promise.resolve();
    const saving = before.then(() => saveFlowFiles(own, files));
    this.flowSaves.set(project.name, saving.catch(() => {}));
    try {
      await saving;
    } catch (e) {
      throw e instanceof FileError ? new UserError(e.message) : e;
    }
    console.log(`Workflow: saved ${Array.isArray(files) ? files.length : 0} file(s) into ${own.folder} from the builder.`);
    // Every open page's Workflow row: the project may have a flow now (2026-11-04).
    this.workflowsRead = null;
    this.publish({ type: 'workflows' });
    return this.flowView(name);
  }

  /**
   * ledung#110 "Back to shared": the project's own flow.json and flows/ are removed, so the shared workflow it follows
   * counts again; then the workflow as it now reads. One save at a time per project, as the builder's.
   */
  async backToSharedFlow(name: string, versions: Record<string, string>): Promise<FlowView> {
    const project = this.projectStore.get(name)?.config;
    if (!project) throw new UserError(`There is no project named "${name}".`);
    const before = this.flowSaves.get(project.name) ?? Promise.resolve();
    const going = before.then(() => backToShared(this.flowPlacesOf(project), versions));
    this.flowSaves.set(project.name, going.then(() => {}, () => {}));
    try {
      const files = await going;
      console.log(`Workflow: ${name} went back to its shared workflow's flow; removed ${files.join(', ')}.`);
    } catch (e) {
      throw e instanceof FileError ? new UserError(e.message) : e;
    }
    this.workflowsRead = null;
    this.publish({ type: 'workflows' });
    return this.flowView(name);
  }

  /** By manager, so a renamed project keeps its own (issue #263); in memory: every start checks again. */
  private readonly devShipMismatches = new Map<string, DevShipMismatch>();

  /** A project as the page shows it, with the profiles its sessions can use (#298, review round 1). */
  private projectInfo(p: StoredProject): ProjectInfo {
    return {
      ...projectInfo(p), profileNames: profileNames(this.profilesFor(p.config).profiles), allowedCalls: this.store.allowedCalls(p.config.name),
      trackerTools: this.store.trackerTools(p.config.name),
      devShipMismatch: this.devShipMismatchOf(p),
    };
  }

  /** What its manager's start found of the documented dev ship command (issue #263), until the pattern it was checked with changes. */
  private devShipMismatchOf(p: StoredProject): ProjectInfo['devShipMismatch'] {
    const found = p.managerId ? this.devShipMismatches.get(p.managerId) : undefined;
    return found && found.pattern === p.config.devShipCommand ? found : null;
  }

  private noteDevShip(managerId: string, mismatch: DevShipMismatch | null): void {
    if (JSON.stringify(this.devShipMismatches.get(managerId) ?? null) === JSON.stringify(mismatch)) return;
    if (mismatch) this.devShipMismatches.set(managerId, mismatch);
    else this.devShipMismatches.delete(managerId);
    this.publishProjects();
  }

  /** The Outbox (issue #513 part 4), with what the journals recorded since it was last read. */
  outboxView(): OutboxView {
    this.outbox.collect();
    return this.outbox.view();
  }

  /**
   * At Ledung's start, and every hour: the journals are read, and the folders of sessions that ended (also while
   * Ledung was off) go. Never throws.
   */
  collectOutbox(): void {
    this.outbox.collect();
  }

  /**
   * The field a tracker tool's signature goes in (issue #513 part 3), from the project's settings: one its calls had, or
   * null for None (never signed). Saved at once, as Allow always's Remove is; the next call of that tool uses it.
   */
  setTrackerField(project: string, tool: unknown, field: unknown): ProjectInfo {
    const p = this.projectStore.get(project);
    if (!p) throw new UserError(`There is no project named "${project}".`);
    const known = typeof tool === 'string' ? this.store.trackerTool(project, tool) : null;
    if (!known) throw new UserError('That tool is not in this project any more.');
    if (field !== null && (typeof field !== 'string' || !known.fields.includes(field))) throw new UserError(`${known.label} has no field "${String(field)}".`);
    this.store.setTrackerField(project, known.tool, field);
    this.publishProjects();
    return this.projectInfo(p);
  }

  /**
   * Removes an Allow always rule (issue #225), from the project's settings. It only takes a permission away, and
   * counts at the next call: the hook reads the rules at each call.
   */
  removeAllowedCall(project: string, id: number): ProjectInfo {
    const p = this.projectStore.get(project);
    if (!p) throw new UserError(`There is no project named "${project}".`);
    if (!Number.isInteger(id) || !this.store.removeAllowedCall(project, id)) throw new UserError('That rule is not in this project any more.');
    this.publishProjects();
    return this.projectInfo(p);
  }

  /** The session profiles there are, "full" first (#20): this computer's and every workflow's (#298). */
  profileNames(): string[] {
    const names = workflowsOf(this.config).flatMap((w) => Object.keys(effectiveProfiles(this.config, readWorkflowProfiles(w)).profiles));
    return profileNames(Object.fromEntries([...names, ...Object.keys(this.config.profiles)].map((n) => [n, true])));
  }

  /** Settings' Claude Code (issue #341): what a session started now runs, or why none can. */
  async claudeCodeView(): Promise<ClaudeCodeView> {
    const view: ClaudeCodeView = await this.chooseClaudeWith(this.config.claudeExecutable).catch((e: Error) => ({
      setting: this.config.claudeExecutable, required: null, program: null, installed: null, bundled: null, problem: `Ledung could not look for Claude Code: ${e.message}`,
    }));
    this.noteCommandClaude(commandClaude(view));
    // Not found at all (issue #612): only then is Codex taken as this computer's agent. A Claude Code that is too old or
    // signed out is still the person's, and a new project stays on it.
    this.claudeNotFound = !!view.problem && !view.installed;
    return { ...view, update: this.claudeUpdate };
  }

  /** Claude Code was not found on this computer at the latest look (issue #612); false before any look. */
  private claudeNotFound = false;

  /** The Claude Code the shown sign-in commands start by its full path (#550), from the last look for it. */
  private commandClaude: CommandClaude = { program: null, app: false };

  /** Takes the Claude Code for commands; when it changed, the note in each sign-in folder is written again. */
  private noteCommandClaude(c: CommandClaude): void {
    if (c.program === this.commandClaude.program && c.app === this.commandClaude.app) return;
    this.commandClaude = c;
    this.accounts.claudeProgram = c.program;
    for (const a of this.accounts.list()) this.accounts.writeAbout(a.name, this.config.claudeAccounts[a.name]?.whatItIsFor);
  }

  /**
   * The command that signs an account in on this computer (DEFAULT_ACCOUNT: the computer's own login), as the page
   * shows it; null when there is no Claude Code a terminal should start (#550).
   */
  signInCommandFor(name: string): string | null {
    const program = this.commandClaude.program;
    if (!program) return null;
    if (name === DEFAULT_ACCOUNT) return signInCommand(null, program);
    const account = this.accounts.get(name);
    if (!account) throw new UserError(`There is no account named "${name}".`);
    return signInCommand(account.configDir, program);
  }

  /** What "Open a terminal for me" runs for an account (#550): into its folder, then its sign-in command; null: no Claude Code to start. */
  signInTerminalFor(name: string): string | null {
    const program = this.commandClaude.program;
    if (!program) return null;
    if (name === DEFAULT_ACCOUNT) return signInTerminalCommand(null, program);
    const account = this.accounts.get(name);
    if (!account) throw new UserError(`There is no account named "${name}".`);
    return signInTerminalCommand(account.configDir, program);
  }

  /** What the page shows for signing in from a terminal (#550): the computer's own login's command, or how to install Claude Code first. */
  signInCommands(): SignInCommands {
    const program = this.commandClaude.program;
    return { defaultCommand: this.signInCommandFor(DEFAULT_ACCOUNT), defaultSteps: program ? loginHelp(null, program) : null, installHelp: program ? null : installHelp(this.commandClaude), app: this.commandClaude.app, openTerminal: canOpenTerminal() };
  }

  /** Which Claude Code new sessions run; the tests give their own computer. */
  chooseClaudeWith: (setting: string) => Promise<ClaudeChoice> = (setting) => chooseClaude(setting);
  /** Runs `claude update` on a program (#540); the tests give a fake one, never the real update. */
  runClaudeUpdateWith: (program: string) => Promise<UpdateOutcome> = runClaudeUpdate;
  /** The last `claude update` this Ledung ran (#540), for Settings and the banner. */
  private claudeUpdate: ClaudeUpdateStatus | null = null;

  /**
   * Runs `claude update` on the user's own Claude Code (#540; Simon, 2026-12-02, question #2669: "Warn, don't refuse,
   * and offer to update"), one at a time, then looks again so the page shows the new version. Running sessions keep the
   * program they started with; new ones get the new one. Never throws for the update itself: a failure is in the status.
   */
  updateClaude(by: 'button' | 'auto' = 'button'): Promise<ClaudeCodeView> {
    if (this.claudeUpdate?.state === 'running') return this.claudeCodeView();
    // Taken before any await (#540 review): the look before the update awaits, so a button press during the automatic
    // update's start (or a double press) would otherwise pass the check above and run a second `claude update`. A
    // second request joins the one starting.
    this.claudeUpdateStarting ??= this.startClaudeUpdate(by).finally(() => { this.claudeUpdateStarting = null; });
    return this.claudeUpdateStarting;
  }

  /** The update being started, until it is marked running in claudeUpdate. */
  private claudeUpdateStarting: Promise<ClaudeCodeView> | null = null;

  private async startClaudeUpdate(by: 'button' | 'auto'): Promise<ClaudeCodeView> {
    const before = await this.claudeCodeView();
    const program = before.installed;
    if (!before.canUpdate || !program) throw new UserError(before.setting === 'bundled' ? 'Ledung runs its own Claude Code ("claudeExecutable": "bundled"), which comes with Ledung: there is nothing to update.' : "Ledung found no Claude Code of yours that it can update. Install it, then press Check again.");
    this.claudeUpdate = { state: 'running', by, startedAt: Date.now(), endedAt: null, before: program.version, after: null, output: null };
    this.publishAccounts();
    // A run that throws (rather than reporting a failure) still ends the status, so the page never stays at "running".
    const run = this.runClaudeUpdateWith(program.path).catch((e: Error): UpdateOutcome => ({ ok: false, output: `claude update could not run: ${e.message}` }));
    void run.then(async (outcome) => {
      // The version is read again from the program, not from what was read before: an update may leave the file it
      // runs as it was (a launcher, a link, a script beside its version), so the cache would still say the old one.
      forgetVersions();
      const after = await this.checkClaude();
      const version = after.installed?.version ?? null;
      const ok = outcome.ok && !!version;
      this.claudeUpdate = { ...this.claudeUpdate!, state: ok ? 'done' : 'failed', endedAt: Date.now(), after: version, output: ok ? null : outcome.output || 'claude update ended without saying why.' };
      console.log(`Claude Code: claude update (${by}) ${ok ? `done, ${program.version ?? '?'} -> ${version}` : `failed: ${this.claudeUpdate.output}`}`);
      this.publishAccounts();
    });
    return this.claudeCodeView();
  }

  /**
   * On the first start of a newly installed Ledung (#540), runs `claude update` once when Claude Code is behind the
   * version this Ledung was built with, so an update of Ledung brings Claude Code along. Once per build, whether it
   * works or not (a failure leaves the warning and its button); never holds up the start.
   */
  async updateClaudeAfterUpgrade(build: string): Promise<'ran' | 'not behind' | 'seen'> {
    const key = 'claude-auto-update-build';
    if (this.store.getMeta(key) === build) return 'seen';
    this.store.setMeta(key, build);
    const view = await this.checkClaude();
    const version = view.installed?.version;
    if (!view.canUpdate || !view.required || !version || atLeast(version, view.required)) return 'not behind';
    console.log(`Claude Code ${version} is behind the ${view.required} this Ledung was built with: running claude update once.`);
    await this.updateClaude('auto').catch((e: Error) => console.log(`Claude Code: claude update could not start: ${e.message}`));
    return 'ran';
  }

  /**
   * The profiles for Settings (#298): per workflow with a profiles file, what its projects' sessions get and where
   * each profile comes from, with the file's problem if any; then what chats and other projects get.
   */
  profilesView(): ProfilesView {
    const group = (workflow: string | null, file: string | null, p: EffectiveProfiles) => ({
      workflow, file, warning: p.warning,
      defaults: { manager: p.defaults.manager ?? null, session: p.defaults.session ?? null },
      pluginsOff: p.pluginsOff,
      profiles: Object.entries(p.profiles).map(([name, profile]) => ({ name, source: p.sources[name]!, about: profile.about ?? null, allow: allowRules(profile.settings), mcp: mcpLines(profile) })),
    });
    const withFile = workflowsOf(this.config).flatMap((w) => {
      const read = readWorkflowProfiles(w);
      return read ? [group(w.name, read.file, effectiveProfiles(this.config, read))] : [];
    });
    return { groups: [...withFile, group(null, null, effectiveProfiles(this.config, null))] };
  }

  /** A project may only name profiles it can use; with its workflow's file broken, the start says so instead. */
  private checkProfiles(config: ProjectConfig): void {
    const profiles = this.profilesFor(config);
    if (profiles.warning) return;
    for (const role of ['manager', 'session'] as const) {
      const name = config?.profiles?.[role];
      if (name === undefined) continue;
      try {
        profileByName(name, profiles.profiles);
      } catch (e) {
        throw new UserError((e as Error).message);
      }
    }
  }

  /**
   * add_project and create_project store the first workflow's name when they name none, as the page does
   * for a new project (review of #132: both ways must agree), so the project keeps it whatever the config's order.
   */
  private withFirstWorkflow(config: ProjectConfig): ProjectConfig {
    const first = workflowsOf(this.config)[0];
    if (!first || config.workflow?.name !== undefined || config.workflow?.use === false) return config;
    return { ...config, workflow: { ...config.workflow, name: first.name } };
  }

  /**
   * A workflow named must be in the config (issue #132), unless the project already had it: one taken out of
   * the config since does not stop the project's other settings from being saved.
   */
  private checkWorkflow(config: ProjectConfig, current: ProjectConfig | undefined): void {
    const name = config?.workflow?.name;
    if (name === undefined || name === current?.workflow?.name) return;
    const names = workflowsOf(this.config).map((w) => w.name);
    if (names.includes(name)) return;
    throw new UserError(names.length
      ? `There is no workflow named "${name}"; the config has ${names.map((n) => `"${n}"`).join(', ')}.`
      : `There is no workflow named "${name}"; the config has none.`);
  }

  private checkAccount(config: ProjectConfig): void {
    if (!config?.account) return;
    const account = this.accounts.get(config.account);
    if (!account) throw new UserError(`There is no account named "${config.account}".`);
  }

  // --- The Codex account (issue #580) -------------------------------------------------------------

  /** The config's codex block, with the Codex account's folder as CODEX_HOME when the config names none. */
  codexSettings(): LedungConfig['codex'] {
    const home = this.codexAccounts.home(this.config.codex.home);
    return home ? { ...this.config.codex, home } : this.config.codex;
  }

  codexStatus(): CodexStatus {
    const account = this.codexAccounts.get();
    return {
      enabled: this.config.codex.enabled,
      account,
      configHome: this.config.codex.home ?? null,
      signedIn: this.codexSignedIn,
      login: account ? codexLoginCommands(account.folder, this.config.codex.program) : null,
      models: this.codexAccounts.models(),
    };
  }

  private publishCodex(): CodexStatus {
    const codex = this.codexStatus();
    this.publish({ type: 'codex', codex });
    return codex;
  }

  /** Settings → Accounts → Add Codex account: the folder is made; the person signs in to it in their own terminal. */
  addCodexAccount(): CodexStatus {
    try {
      this.codexAccounts.add();
    } catch (e) {
      if (e instanceof CodexAccountError) throw new UserError(e.message);
      throw e;
    }
    this.codexSignedIn = null;
    return this.publishCodex();
  }

  /** Forgets the Codex account; its folder and the sign-in in it stay, the person's to delete. */
  removeCodexAccount(): CodexStatus {
    this.codexAccounts.remove();
    this.codexSignedIn = null;
    return this.publishCodex();
  }

  /** Asks Codex whether it is signed in with the folder sessions get (`codex login status`; the sign-in is never read). */
  async checkCodexSignIn(): Promise<CodexStatus> {
    const settings = this.codexSettings();
    const program = findCodex(settings.program);
    this.codexSignedIn = program ? await codexSignedIn(program, codexEnv(process.env, settings.home)) : false;
    return this.publishCodex();
  }

  /** What a Codex session's model/list offered, kept for the page's lists. */
  noteCodexModels(models: CodexModelInfo[]): void {
    if (this.codexAccounts.setModels(models)) this.publishCodex();
  }

  accountsEvent(): Extract<import('../shared/protocol.ts').ServerEvent, { type: 'accounts' }> {
    const inFile = this.config.claudeAccounts;
    const accounts = this.accounts.list().map((a) => this.accountView(inFile[a.name] ? { ...a, inConfigFile: true, whatItIsFor: inFile[a.name]!.whatItIsFor ?? null } : a));
    // Only what the sign-in check says, never who a session found itself logged in as: Claude Code gives every
    // account the computer's own login's email and organisation (issue #378).
    const own = this.signIns.get(DEFAULT_ACCOUNT);
    const defaultKind = shownSignIn(own);
    return {
      type: 'accounts', accounts,
      defaultIdentity: defaultKind ? { signInKind: defaultKind, plan: own?.plan ?? null } : null,
      choices: this.accountChoices(), signedOut: this.signedOut(),
      claudeProblem: this.claudeProblem, claudeLooked: this.claudeProblem ? this.claudeLooked : [], configFileProblems: this.accountFileProblems,
      claudeWarning: this.claudeWarning, claudeCanUpdate: this.claudeCanUpdate, claudeUpdate: this.claudeUpdate,
      signInCommands: this.signInCommands(),
    };
  }

  /** An account as the page shows it: how it is signed in (from the last check) and the commands to sign it in (#85). */
  private accountView(a: AccountInfoView): AccountInfoView {
    const data = envSetting('DATA_DIR');
    const program = this.commandClaude.program;
    const token = tokenCommand(a.name, { packaged: PACKAGED, appDir: appDir(), dataDir: data ? path.resolve(data) : undefined, platform: process.platform });
    return {
      ...a, signInKind: shownSignIn(this.signIns.get(a.name)), plan: this.signIns.get(a.name)?.plan ?? null, loginCommand: program ? signInCommand(a.configDir, program) : undefined,
      ...(program ? { loginSteps: loginHelp(a.configDir, program), tokenSteps: tokenHelp(token, program) } : {}),
      tokenCommand: token,
    };
  }

  /** What the config file's accounts block asked that couldn't be done, from its last read (issue #425). */
  private accountFileProblems: string[] = [];

  /**
   * The config file's accounts (issue #425), at start and when the block changes: the ones Ledung doesn't have are
   * added, changed folders taken, and the note in each sign-in folder written. The names added or changed, whose
   * sign-in the caller checks.
   */
  private accountsFromConfig(): string[] {
    const block = this.config.claudeAccounts;
    const { added, changed, problems } = this.accounts.fromConfig(block);
    this.accountFileProblems = problems;
    for (const p of problems) console.log(p);
    if (added.length) console.log(`Added the Claude account(s) ${added.join(', ')} from the config file.`);
    if (changed.length) console.log(`Changed the sign-in folders of ${changed.join(', ')} from the config file.`);
    if ((added.length || changed.length) && !exercised425) {
      exercised425 = true;
      exercisedLine('EXERCISED #425 an account added or changed from the config file\'s claudeAccounts');
    }
    return [...added, ...changed];
  }

  // --- Signed in? (issue #333) -------------------------------------------------------------------
  /** What each account's last check found, by name ("default": the computer's own login), and how to sign in where it was out. */
  private readonly signIns = new Map<string, SignIn & { help?: string }>();
  /** Asks Claude Code, in a session's folder and with its settings when given; the tests give their own answers. */
  checkSignInWith: (env: Record<string, string>, where?: SignInContext) => Promise<SignIn> = async (env, where) =>
    // The Claude Code sessions start (issue #341): the user's own, or the SDK's copy when the config says so.
    checkSignIn(env, { where, binary: (await chooseClaude(this.config.claudeExecutable)).program?.path ?? null });

  /** Claude Code missing or too old on this computer (issue #341), for the page's banner; null: none. */
  private claudeProblem: string | null = null;
  /** Where that last look went (#455), shown under the banner so a "not found" can be acted on. */
  private claudeLooked: string[] = [];

  /** Looks for the Claude Code sessions run, and tells the page when its problem changed. Never throws. */
  async checkClaude(): Promise<ClaudeCodeView> {
    const view = await this.claudeCodeView();
    this.claudeLooked = view.looked ?? [];
    if (view.problem !== this.claudeProblem || (view.warning ?? null) !== this.claudeWarning || !!view.canUpdate !== this.claudeCanUpdate) {
      this.claudeProblem = view.problem;
      this.claudeWarning = view.warning ?? null;
      this.claudeCanUpdate = !!view.canUpdate;
      this.publishAccounts();
    }
    return view;
  }
  /** Claude Code behind the SDK's version, run with a warning (#540); null: none. */
  private claudeWarning: string | null = null;
  /** Whether Ledung can run `claude update` on the Claude Code it found (#540). */
  private claudeCanUpdate = false;
  /** Asks Claude Code in a container about a login folder there (#342); the tests give their own answers. */
  checkContainerSignInWith: (place: ContainerPlace, folder: string | null) => Promise<SignIn> = (place, folder) => checkContainerSignIn(place, folder);
  /** Removes a removed account's sign-in from Claude Code's store at that place, and nothing else (#342, R2-M4). Never throws. */
  signOutWith: (place: LoginPlace) => Promise<void> = (place) => removeSignIn(place);

  /**
   * Checks whether Claude Code is signed in for these accounts (all of them and the computer's own login
   * when none are named), and tells the page if that changed. On start, when an account is added and on
   * Check again. Never throws.
   */
  async checkSignIns(names?: string[]): Promise<void> {
    const all = names ?? [DEFAULT_ACCOUNT, ...this.accounts.list().map((a) => a.name)];
    // Check again also looks for Claude Code again (issue #341): its banner has the same button. First, since the
    // how-to-sign-in each check keeps names the Claude Code found (#550).
    const claude = await this.claudeCodeView();
    await Promise.all(all.map((n) => this.checkSignInOf(n)));
    this.claudeProblem = claude.problem;
    this.claudeWarning = claude.warning ?? null;
    this.claudeCanUpdate = !!claude.canUpdate;
    this.claudeLooked = claude.looked ?? [];
    this.publishAccounts();
  }

  /**
   * Where an account's login folders are: on this computer when a local project, chats or Add project use it
   * (or nothing does yet), and in each container its projects run in, once per container and user (#342).
   */
  accountPlaces(name: string): LoginPlace[] {
    const account = this.accounts.get(name);
    if (!account) return [];
    const projects = this.projectStore.list().map((p) => p.config).filter((c) => c.account === name);
    const choices = this.accountChoices();
    const local = !projects.length || projects.some((c) => c.runner === 'local') || choices.chats === name || choices.newProjects === name
      || [...this.live.values()].some((s) => s.info.project === CHATS && s.info.account === name && s.info.status !== 'ended');
    const places: LoginPlace[] = local ? [{ kind: 'local', folder: account.configDir }] : [];
    const seen = new Set<string>();
    for (const c of projects) {
      if (c.runner !== 'docker') continue;
      const key = `${c.container}\0${c.user ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      places.push({ kind: 'docker', container: c.container, ...(c.user ? { user: c.user } : {}), folder: this.accounts.folderFor(account, 'docker') });
      // Kept, so the account's folder there is signed out when it is removed, after its projects have left it.
      this.accounts.noteContainer(name, { container: c.container, ...(c.user ? { user: c.user } : {}) });
    }
    return places;
  }

  /** Is the login folder there signed in? Claude Code's own answer; never throws. */
  private async checkPlace(place: LoginPlace): Promise<SignIn> {
    try {
      if (place.kind === 'docker') return await this.checkContainerSignInWith(place, place.folder);
      return await this.checkSignInWith(sessionEnv({ env: claudeEnvironment(process.env, { [SIGN_IN_ENV]: place.folder }, '') }));
    } catch (e) {
      return { state: 'unknown', method: null, detail: (e as Error).message, checkedAt: Date.now() };
    }
  }

  /** An account's sign-in: out where any of its folders is out, with how to sign in there. */
  private async checkSignInOf(name: string): Promise<SignIn> {
    if (name === DEFAULT_ACCOUNT || !this.accounts.get(name)) {
      const found = await this.askSignIn(name);
      this.signIns.set(name, found);
      return found;
    }
    const places = this.accountPlaces(name);
    const found = await Promise.all(places.map((p) => this.checkPlace(p)));
    const out = places.filter((_, i) => found[i]!.state === 'out');
    const state: SignIn['state'] = out.length ? 'out' : found.some((f) => f.state === 'unknown') ? 'unknown' : 'in';
    const combined = { state, method: found.find((f) => f.method)?.method ?? null, kind: found.find((f) => f.kind)?.kind ?? null, plan: found.find((f) => f.plan)?.plan ?? null, detail: found.find((f) => f.detail)?.detail ?? null, checkedAt: Date.now() };
    this.signIns.set(name, { ...combined, help: out.map((p) => this.placeHelp(name, p)).join('\n') });
    return combined;
  }

  private placeHelp(name: string, place: LoginPlace): string {
    return place.kind === 'local' ? signInHelp({ name, kind: 'folder', configDir: place.folder }, this.commandClaude) : containerSignInHelp(name, place, place.folder);
  }

  /** What Claude Code says for this account, with a session's folder and settings when given. Never throws. */
  private async askSignIn(name: string, where?: SignInContext): Promise<SignIn> {
    try {
      // The environment a session of the account gets, as far as its login goes.
      const accountEnv = name === DEFAULT_ACCOUNT ? undefined : this.accounts.envFor(name);
      return await this.checkSignInWith(sessionEnv({ env: claudeEnvironment(process.env, accountEnv, '') }), where);
    } catch (e) {
      return { state: 'unknown', method: null, detail: (e as Error).message, checkedAt: Date.now() };
    }
  }

  /**
   * Whether a session of this account may start: refused with how to sign in only when Claude Code says it
   * is signed out, asked as the session would be (its folder and settings), so a start that would work is never
   * refused (review of #333, point 3). When the check couldn't tell, it starts with a warning. The answer is
   * the session's own: it leaves the banner, which is about the account.
   */
  async signInRefusal(name: string, where: SignInContext): Promise<{ refuse: string } | { warn: string } | null> {
    const found = await this.askSignIn(name, where);
    if (found.state === 'out') return { refuse: this.signInHelpFor(name) };
    if (found.state === 'unknown') return { warn: `Ledung could not check that Claude Code is signed in (${found.detail ?? 'no answer'}); starting anyway.` };
    return null;
  }

  /**
   * A container session of an account (#342): refused with how to sign in when Claude Code in the container says
   * its login folder there is signed out; a check that can't tell refuses nothing.
   */
  async containerSignInRefusal(name: string, place: ContainerPlace): Promise<{ refuse: string } | { warn: string } | null> {
    const account = this.accounts.get(name);
    if (!account) return null;
    this.accounts.noteContainer(name, place);
    const folder = this.accounts.folderFor(account, 'docker');
    // A Claude Code there that answers for an empty sign-in folder would run on another login (R2-I1).
    if ((await this.checkContainerSignInWith(place, null)).state === 'in') {
      return { refuse: `Claude Code in the container "${place.container}" doesn't keep sign-ins per folder, so the account "${name}" can't be used there. Update Claude Code in the container.` };
    }
    const found = await this.checkContainerSignInWith(place, folder);
    return found.state === 'out' ? { refuse: containerSignInHelp(name, place, folder) } : null;
  }

  private signInHelpFor(name: string): string {
    const help = this.signIns.get(name)?.help;
    if (help) return help;
    const account = name === DEFAULT_ACCOUNT ? undefined : this.accounts.get(name);
    return signInHelp(account ? { name, kind: 'folder', configDir: account.configDir } : { name, kind: 'default' }, this.commandClaude);
  }

  /**
   * The accounts in use that the last check found signed out, for the page's banner. The computer's own
   * login only while something uses it: a local project or chats without an account, or Add project's
   * choice; someone who works only with added accounts is not told to sign in on the computer.
   */
  signedOut(): SignInProblem[] {
    const choices = this.accountChoices();
    const defaultUsed = choices.chats === null || choices.newProjects === null
      || this.projectStore.list().some((p) => p.config.runner === 'local' && !p.config.account)
      || [...this.live.values()].some((s) => s.info.project === CHATS && !s.info.account && s.info.status !== 'ended');
    const names = [...(defaultUsed ? [DEFAULT_ACCOUNT] : []), ...this.accounts.list().map((a) => a.name)];
    const terminal = canOpenTerminal() && !!this.commandClaude.program;
    return names.filter((n) => this.signIns.get(n)?.state === 'out').map((n) => ({
      account: n, help: this.signInHelpFor(n),
      // Signed in on this computer with a command (#550); in a container it is docker's, typed there.
      ...(terminal && (n === DEFAULT_ACCOUNT || this.accountPlaces(n).some((p) => p.kind === 'local')) ? { terminal: true as const } : {}),
    }));
  }

  /** The accounts chosen for chats and for new projects (issue #283); null: the computer's own login. */
  accountChoices(): AccountChoices {
    // One removed some other way since reads as the default, so a chat never fails on a name that is gone.
    const read = (key: string) => {
      const name = this.store.getMeta(key);
      return name && this.accounts.get(name) ? name : null;
    };
    return { chats: read(ACCOUNT_CHOICE_KEYS.chats), newProjects: read(ACCOUNT_CHOICE_KEYS.newProjects) };
  }

  /** Settings → Accounts' two choices (issue #283); "" or null sets one back to the computer's own login. */
  setAccountChoices(body: { chats?: unknown; newProjects?: unknown }): AccountChoices {
    // Both checked before either is kept, so a refused one never leaves the other half saved (review of #287).
    const chosen: [keyof AccountChoices, string][] = [];
    for (const which of ['chats', 'newProjects'] as const) {
      const value = body[which];
      if (value === undefined) continue;
      if (value !== null && typeof value !== 'string') throw new UserError('An account is chosen by its name.');
      const name = value?.trim() || null;
      if (name && name !== DEFAULT_ACCOUNT && !this.accounts.get(name)) throw new UserError(`There is no account named "${name}".`);
      chosen.push([which, name === DEFAULT_ACCOUNT ? '' : name ?? '']);
    }
    const before = this.accountChoices().chats;
    for (const [which, name] of chosen) this.store.setMeta(ACCOUNT_CHOICE_KEYS[which], name);
    this.publishAccounts();
    const after = this.accountChoices();
    // The running chats on the chats' account (or on their way to it) switch to the new one at their next quiet
    // moment (issue #395); a chat whose account was picked in New chat keeps it, whichever it is.
    if (after.chats !== before) {
      for (const s of this.live.values()) {
        const info = this.store.getSession(s.id);
        if (!info || info.project !== CHATS || info.status === 'ended' || info.accountChosen) continue;
        const heading = info.accountSwitch ? info.accountSwitch.to : info.account ?? null;
        if (heading === before) this.noteSwitch(info, after.chats);
      }
      void this.relaunchWaiting();
    }
    return after;
  }

  private publishAccounts(): void {
    this.publish(this.accountsEvent());
  }

  addAccount(a: { name: string; kind?: 'folder'; configDir?: string; containerDir?: string }): AccountInfoView {
    try {
      const added = this.accounts.add(a);
      this.publishAccounts();
      // A new login folder is empty until someone signs in to it: the banner says so (issue #333).
      void this.checkSignIns([added.name]);
      return this.accountView(added);
    } catch (e) {
      throw e instanceof AccountError ? new UserError(e.message) : e;
    }
  }

  /**
   * The account's sign-in folder on this computer, for Settings' Open folder (issue #414); made again if it is gone,
   * as adding the account made it, so the file manager has something to show.
   */
  accountFolder(name: string): string {
    const account = this.accounts.get(name);
    if (!account) throw new UserError(`There is no account named "${name}".`);
    fs.mkdirSync(account.configDir, { recursive: true });
    return account.configDir;
  }

  /**
   * Refuses at once (an account in use); the sign-out after it is what the promise waits for: where it signed
   * out, and where it didn't because the folder is another login's too (review of #342, I3).
   */
  removeAccount(name: string): Promise<{ signedOut: string[]; skipped: string[] }> {
    const using = this.projectStore.list().filter((p) => p.config.account === name).map((p) => p.config.name);
    if (using.length) throw new UserError(`The account is used by ${using.join(', ')}. Choose another account there first.`);
    const choices = this.accountChoices();
    const chosen = [choices.chats === name && 'chats', choices.newProjects === name && 'new projects'].filter(Boolean);
    if (chosen.length) throw new UserError(`The account is chosen for ${chosen.join(' and ')}. Choose another one above first.`);
    // A chat started on it from New chat (issue #119) would be signed out under its feet.
    const chats = [...this.live.values()].filter((s) => s.info.project === CHATS && s.info.account === name && s.info.status !== 'ended').length;
    if (chats) throw new UserError(`The account is used by ${chats === 1 ? 'a running chat' : `${chats} running chats`}. Stop ${chats === 1 ? 'it' : 'them'} first.`);
    // Signed out with Claude Code's own logout where its folders are, so no login is left behind: on macOS the
    // Keychain entry stays when a folder is only deleted (#342, Mac probe). The folders themselves stay. Its
    // folder on this computer, and every container its projects ran in (review of #342, I2). A folder that is
    // another login's too (an account from before #342 may share one) is left signed in: logging it out would
    // sign that login out (I3).
    const account = this.accounts.get(name);
    const places: { place: LoginPlace; shared: string | null }[] = [];
    if (account) {
      places.push({ place: { kind: 'local', folder: account.configDir }, shared: this.accounts.sharedWith({ name, configDir: account.configDir }) });
      const folder = this.accounts.folderFor(account, 'docker');
      const shared = this.accounts.sharedWith({ name, containerDir: folder });
      for (const c of this.accounts.containersOf(name)) places.push({ place: { kind: 'docker', ...c, folder }, shared });
    }
    this.accounts.remove(name);
    this.signIns.delete(name);
    this.publishAccounts();
    const label = (p: LoginPlace) => p.kind === 'local' ? p.folder : `${p.folder} in the container "${p.container}"`;
    const skipped = places.filter((p) => p.shared).map((p) => `${label(p.place)} (it is ${p.shared})`);
    const going = places.filter((p) => !p.shared).map((p) => p.place);
    return Promise.all(going.map((p) => this.signOutWith(p))).then(() => ({ signedOut: going.map(label), skipped }));
  }

  // --- Browsing and adding (projects and accounts, P2) ------------------------------------------

  /** The folders the browser may show, and where new projects go by default. */
  private allowedFolders(): string[] {
    return [...defaultRoots(this.config.browseRoots), defaultProjectsFolder(this.config.projectsFolder)];
  }

  /**
   * For the Add project form and the settings: the configured workflows, and whether this folder has the
   * project's config for the one named (none: the first, issue #132).
   */
  workflowCheck(folder: string | undefined, projectConfig: string | undefined, name?: string): WorkflowCheck & { workflows: string[] } {
    if (folder) {
      folder = path.resolve(folder);
      if (!isInside(folder, this.allowedFolders())) throw new UserError('That folder is outside the folders Ledung may use.');
    }
    // A missing file has no real path to check, so check the nearest folder that exists (the path is resolved, so no ".." is left).
    const mayLook = (file: string) => {
      let at = file;
      while (!folderFs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
      return isInside(at, this.allowedFolders());
    };
    const workflows = workflowsOf(this.config);
    const workflow = name ? workflows.find((w) => w.name === name) : workflows[0];
    return { ...checkFolder(workflow, folder, projectConfig, mayLook), workflows: workflows.map((w) => w.name) };
  }

  get projectsFolder(): string {
    return defaultProjectsFolder(this.config.projectsFolder);
  }

  browse(folder?: string): FolderListing {
    const local = this.projectStore.list().flatMap((p) => (p.config.runner === 'local' ? [{ name: p.config.name, path: p.config.path }] : []));
    const roots = defaultRoots(this.config.browseRoots);
    const projects = this.projectsFolder;
    // The projects folder is offered as a starting point too, once it exists.
    const starts = folderFs.existsSync(projects) && !roots.some((r) => path.resolve(r) === projects) ? [...roots, projects] : roots;
    try {
      return { ...listLocal(folder, this.allowedFolders().filter((f) => folderFs.existsSync(f)), local), roots: starts };
    } catch (e) {
      throw e instanceof BrowseError ? new UserError(e.message) : e;
    }
  }

  async containers(): Promise<ContainerInfo[]> {
    try {
      return await listContainers();
    } catch (e) {
      throw e instanceof BrowseError ? new UserError(e.message) : e;
    }
  }

  async browseContainer(container: string, user: string | undefined, folder: string | undefined): Promise<FolderListing> {
    if (!container) throw new UserError('Choose a container.');
    const projects = this.projectStore.list().flatMap((p) => (p.config.runner === 'docker' ? [{ name: p.config.name, container: p.config.container, path: p.config.pathInContainer }] : []));
    try {
      return await listContainer(container, user || undefined, folder || undefined, projects);
    } catch (e) {
      throw e instanceof BrowseError ? new UserError(e.message) : e;
    }
  }

  /**
   * A brand-new project: its folder (under the projects folder by default), git, optionally a private
   * GitHub repository; then the project, and its manager started with the task, if one is given.
   */
  async createProject(opts: { parent?: string; github: boolean; task?: string; settings: ProjectConfig }): Promise<{ project: ProjectInfo; warning: string | null; githubUrl: string | null }> {
    const parent = path.resolve(opts.parent || this.projectsFolder);
    let settings: ProjectConfig;
    try {
      settings = parseProject({ ...withSuggestedSensitive(opts.settings), runner: 'local', path: path.join(parent, String(opts.settings.name ?? '')) });
    } catch (e) {
      throw new UserError((e as Error).message);
    }
    if (this.projectStore.get(settings.name)) throw new UserError(`There is already a project named "${settings.name}".`);
    // Before the folder is made, so a refused lockdown or workflow leaves nothing behind (issues #109, #132).
    this.checkLockdown(settings);
    this.checkWorkflow(settings, undefined);
    if (parent === this.projectsFolder) folderFs.mkdirSync(parent, { recursive: true });
    let made: Awaited<ReturnType<typeof createProjectFolder>>;
    try {
      made = await createProjectFolder(parent, settings.name, this.allowedFolders().filter((f) => folderFs.existsSync(f)), opts.github);
    } catch (e) {
      throw e instanceof BrowseError ? new UserError(e.message) : e;
    }
    const project = this.addProject({ ...settings, runner: 'local', path: made.path } as ProjectConfig);
    if (opts.task?.trim()) await this.messageManager(project.name, opts.task.trim());
    return { project: this.projects().find((p) => p.name === project.name) ?? project, warning: made.warning, githubUrl: made.githubUrl };
  }

  /** Refuses a folder that doesn't answer with the reason (issue #840), rather than as one that doesn't exist. */
  private answering(folder: string): void {
    try {
      folderFs.answersSync(folder);
    } catch (e) {
      throw unanswered(e) ? new UserError(e.message) : e;
    }
  }

  /** The folders Ledung works in, for the file helpers (issue #840): one that stops answering is held apart from the rest. */
  workingFolders(): string[] {
    return [
      ...this.projectStore.list().flatMap((p) => projectFolders(p.config)),
      ...workflowsOf(this.config).map((w) => w.folder),
      this.chats().folder,
    ];
  }

  /** The folders that don't answer now changed: the page says which (issue #840). */
  setHeldFolders(held: HeldFolder[]): void {
    this.publish({ type: 'heldFolders', heldFolders: held });
    if (this.waitForFolder.size) void this.resumeWaiting();
  }

  /** Adds an existing project; its manager is started when first needed (decided 2026-10-11). */
  addProject(config: ProjectConfig): ProjectInfo {
    if (config?.runner === 'local') {
      const folder = path.resolve(String(config.path ?? ''));
      this.answering(folder);
      if (!folderFs.existsSync(folder) || !folderFs.statSync(folder).isDirectory()) throw new UserError("That folder doesn't exist.");
      if (!isInside(folder, this.allowedFolders())) throw new UserError('That folder is outside the folders Ledung may use.');
      config = { ...config, path: folder };
    }
    // With Codex the only agent here, a new project runs on it (issue #612); Codex doesn't run in containers yet.
    if (config?.runner === 'local' && config.agent === undefined && this.codexOnly()) {
      config = { ...config, agent: 'codex' };
    }
    // The page, managers and the Ledung Helper all make a project here, so its mode is stored from the start (issue
    // #859): one with none stored is from before that, or copied from the config file, and starts in Ask.
    if (config && config.permissionMode === undefined) {
      config = { ...config, permissionMode: NEW_PROJECT_MODE };
    }
    this.checkAccount(config);
    this.checkProfiles(config);
    this.checkWorkflow(config, undefined);
    this.checkLockdownOf(config);
    // A signature sent with a new project is checked as on a save (review of #518, finding 6), against the patterns
    // it will be stored with, the suggested ones included (acceptance round 2 of #513).
    const stored = withSuggestedSensitive(config);
    this.checkSignature(stored);
    try {
      const p = this.projectStore.add(stored);
      // The setup's project, while the page's forms walk the steps (issue #612), as the helper's add_project makes it.
      const setup = this.setupState();
      if (setup.phase === 'forms' && !setup.project) this.saveSetup({ ...setup, project: p.config.name });
      this.publishProjects();
      // Locked from the start: the other sessions take its folders' denial (issue #109).
      if (isLocked(p.config)) this.relaunchChanged();
      return this.projectInfo(p);
    } catch (e) {
      throw new UserError((e as Error).message);
    }
  }

  /**
   * New settings for a project. Running sessions keep theirs and new and resumed ones get the new ones, except the
   * signature, which reaches its running sessions at once (issue #513), and the sensitive list, which they check from
   * their next call (issue #650; a Codex manager's hook from its next command).
   */
  updateProject(name: string, config: ProjectConfig): ProjectInfo {
    this.checkSettings(name, config);
    const before = this.projectStore.get(name)?.config;
    try {
      const p = this.projectStore.update(name, config);
      this.publishProjects();
      // Locked, unlocked or a locked project's folders changed: sessions whose launch settings that changes restart (issue #109).
      this.relaunchChanged();
      // Its running sessions get a changed signature or recording switch at once (issue #513): Claude Code takes the
      // signature mid-session, and the stand-in gh reads both from its file at each call.
      if (!sameSignature(before?.signature, p.config.signature) || (before?.recordPosts !== false) !== (p.config.recordPosts !== false)) {
        for (const s of this.live.values()) if (s.info.project === p.config.name) void s.refreshSignature();
      }
      // A pattern added or taken out reaches its running sessions at once (issue #650): before, a Codex manager's hook
      // read the list it started with until it was stopped and resumed.
      // So do Antigravity's two switches, which its hook reads from the same file (issue #931).
      const switches = (c: ProjectConfig | undefined) => (c?.runner === 'local' ? [c.antigravityWebSearch === true, c.antigravitySubagents === true] : [false, false]).join();
      if (JSON.stringify(before?.sensitive) !== JSON.stringify(p.config.sensitive) || switches(before) !== switches(p.config)) this.handOnSensitive(p.config.name);
      return this.projectInfo(p);
    } catch (e) {
      throw new UserError((e as Error).message);
    }
  }

  /**
   * A project's new name, from its settings in the open page (issue #116; the server asks for the page's
   * key, and no manager tool calls this), with the page's other settings when given. Its sessions keep running: they read their project from the
   * database, so a running one is not restarted. Its folder stays where it is.
   */
  renameProject(name: string, to: unknown, settings?: ProjectConfig): ProjectInfo {
    if (typeof to !== 'string') throw new UserError('Send the new name.');
    // Settings that would be refused are refused before the rename writes anything (review-116 round 2).
    if (settings) this.checkSettings(name, settings);
    let p;
    try {
      p = this.projectStore.rename(name, to.trim());
    } catch (e) {
      throw new UserError((e as Error).message);
    }
    // The settings saved with it, as one change (review-116 m1). Checked above, so this only fails on
    // something unforeseen, and then the old name comes back.
    if (settings) {
      try {
        this.updateProject(p.config.name, settings);
      } catch (e) {
        if (p.config.name !== name) this.projectStore.rename(p.config.name, name);
        throw e;
      }
    }
    // The copies kept for its questions follow it, so their pages still show them (issue #306).
    if (p.config.name !== name) {
      try {
        moveCopies(this.containerCopiesDir(), name, p.config.name);
      } catch (e) {
        console.error(`File copies of ${name}'s questions were not moved to ${p.config.name}: ${(e as Error).message}`);
      }
    }
    // "Record where this came from" stays dismissed under the new name (review of part d).
    if (p.config.name !== name && this.store.getMeta(`${ORIGIN_DISMISSED}${name}`) !== null) {
      this.store.setMeta(`${ORIGIN_DISMISSED}${p.config.name}`, this.store.getMeta(`${ORIGIN_DISMISSED}${name}`)!);
      this.store.deleteMeta(`${ORIGIN_DISMISSED}${name}`);
    }
    this.boards?.refresh();
    // The setup follows its project to the new name (ledung-helper.md).
    const setup = this.setupState();
    if (setup.project === name && p.config.name !== name) this.store.setMeta(SETUP_KEY, JSON.stringify({ ...setup, project: p.config.name, ...(setup.flowSaved === name ? { flowSaved: p.config.name } : {}) }));
    this.publishProjects();
    for (const s of this.sessions()) if (s.project === p.config.name) this.publish({ type: 'session', session: s });
    return this.projectInfo(this.projectStore.get(p.config.name)!);
  }

  /**
   * What updateProject refuses, checked without writing anything, so a rename can check first (review-116 round 2).
   * The page's save doesn't send where a project is, so it is filled in as the store does: every check sees the project
   * that would be stored. Without it a project's workflow, and so that workflow's profiles, looked absent (#96).
   */
  private checkSettings(name: string, config: ProjectConfig): void {
    const current = this.projectStore.get(name);
    // Nothing to check against: the store's own "no project" refusal says what is wrong.
    if (!current) return;
    const where = current.config.runner === 'local'
      ? { runner: 'local' as const, path: current.config.path }
      : { runner: 'docker' as const, container: current.config.container, pathInContainer: current.config.pathInContainer, user: current.config.user };
    const full = { ...config, ...where, name };
    this.checkAccount(full);
    this.checkProfiles(full);
    const namesProfile = config.profiles?.manager ?? config.profiles?.session;
    if (!exercised96 && namesProfile && config.runner === undefined) {
      exercised96 = true;
      exercisedLine('EXERCISED #96 a project naming a profile checked on the page\'s save with its stored place');
    }
    this.checkWorkflow(full, current.config);
    this.checkLockdownOf(full);
    this.checkSignature(full);
  }

  /**
   * A signature's texts against the sensitive patterns (the config's and the project's being saved) and for anything
   * token-like, as a board post is checked (issue #513): a signature goes out on every post, so it is refused on save.
   */
  private checkSignature(config: ProjectConfig): void {
    const rules = {
      commandPatterns: [...this.config.sensitive.commandPatterns, ...(config.sensitive?.commandPatterns ?? [])],
      pathPatterns: [...this.config.sensitive.pathPatterns, ...(config.sensitive?.pathPatterns ?? [])],
    };
    for (const place of SIGNATURE_PLACES) {
      const text = config.signature?.texts?.[place];
      if (!text) continue;
      const found = sensitiveInText(text, rules) ?? tokenLike(text);
      if (found) throw new UserError(`The signature for "${PLACE_LABELS[place]}" can't be saved: ${found}.`);
    }
  }

  /** A project's name colours (issue #83), set from its manager's ⚙ menu; only palette colours. */
  setProjectColours(name: string, colours: unknown): ProjectInfo {
    try {
      const p = this.projectStore.setColours(name, colours);
      this.publishProjects();
      return this.projectInfo(p);
    } catch (e) {
      throw new UserError((e as Error).message);
    }
  }

  /** The projects' sidebar order (issue #88), dragged in the page: these first, in this order. */
  setProjectOrder(names: unknown): ProjectInfo[] {
    if (!Array.isArray(names) || !names.every((n) => typeof n === 'string')) throw new UserError('The order must be a list of project names.');
    try {
      this.projectStore.setOrder(names);
    } catch (e) {
      throw new UserError((e as Error).message);
    }
    this.publishProjects();
    return this.projects();
  }

  /**
   * Sessions dragged into a new order in the sidebar (issue #88): siblings in one project, never its
   * manager, which stays first. Which rows are siblings is the page's to keep; moving a session to
   * another project is out of scope, so a list spanning projects is refused.
   */
  setSessionOrder(ids: unknown): void {
    if (!Array.isArray(ids) || !ids.length || !ids.every((n) => typeof n === 'string')) throw new UserError('The order must be a list of session ids.');
    if (new Set(ids).size !== ids.length) throw new UserError('A session is named twice in the order.');
    const sessions = ids.map((id) => this.store.getSession(id));
    if (sessions.some((s) => !s)) throw new UserError('No such session.');
    const project = sessions[0]!.project;
    if (sessions.some((s) => s!.project !== project)) throw new UserError('Sessions can only be ordered within their own project.');
    if (sessions.some((s) => s!.id === this.projectStore.get(project)?.managerId)) throw new UserError("A project's manager stays first; it can't be moved.");
    this.store.setSessionOrder(ids);
    for (const id of ids) this.publish({ type: 'session', session: this.live.get(id)?.info ?? this.store.getSession(id)! });
  }

  /** Takes a project off the list and stops its sessions. Its history stays; its files are never touched. */
  async removeProject(name: string): Promise<void> {
    this.project(name);
    const running = [...this.live.values()].filter((s) => s.info.project === name && s.info.status !== 'ended');
    await Promise.all(running.map((s) => s.stop(`The project "${name}" was removed.`, { endsWork: true }).catch(() => {})));
    for (const s of running) this.live.delete(s.id);
    this.projectStore.remove(name);
    this.flowRuns.stopProject(name, `the project "${name}" was removed`);
    // A later project of the same name is offered "Record where this came from" afresh (review of part d).
    this.store.deleteMeta(`${ORIGIN_DISMISSED}${name}`);
    // Its secrets, the project's and its sessions', go with it (issue #468).
    void this.secrets?.dropProject(name).catch((e) => console.error(`Secrets of ${name}: ${(e as Error).message}`));
    this.boards?.refresh();
    this.publishProjects();
    this.dispatch();
    this.relaunchChanged();
  }

  /**
   * A message to a project's manager: starts the manager the first time, resumes it if it ended,
   * otherwise sends. A project has exactly one manager (decided 2026-10-11).
   */
  /** The linked computers managers may reach (#245); null: none (no public name, or no end to end). */
  setLinked(linked: LinkedPort | null): void {
    this.linked = linked;
    // Streamed files a restart cut off are fetched again from where they stopped, once (issue #159).
    if (linked && !this.streamsResumed) {
      this.streamsResumed = true;
      this.management.resumeStreams();
    }
  }

  private streamsResumed = false;

  /** Settings' page-only actions, for managers' tools (issue #263). */
  setSettings(settings: SettingsPort | null): void {
    this.settings = settings;
  }

  // What a linked computer's managers get of this one (#245, /link/*): the computer is the one its key names.
  linkManagers(): string {
    return this.management.managersForComputer();
  }

  linkProjects(): string {
    return this.management.projectsForComputer();
  }

  linkMessage(link: { id: string; name: string }, m: LinkedMessage): string {
    return this.management.fromComputer(link, m);
  }

  /** `provider`: the agent a manager started here runs (#606); left out, Claude Code. A running one keeps its own. */
  async messageManager(projectName: string, text: string, here: TypedOn = false, provider?: ProviderId): Promise<SessionInfo> {
    if (!text.trim()) throw new UserError('The message is empty.');
    const manager = this.reachableManager(projectName);
    if (!manager) return this.start(projectName, text, { role: 'manager', here, ...(provider ? { provider } : {}) });
    await this.send(manager.id, text, here);
    return this.live.get(manager.id)?.info ?? this.store.getSession(manager.id)!;
  }

  /**
   * The project's manager for another manager's start_manager (issue #37): started with no message
   * when it has none that can be reached; the message then goes to its inbox, marked as the sender's.
   */
  async ensureManager(projectName: string): Promise<string> {
    return this.reachableManager(projectName)?.id ?? (await this.start(projectName, undefined, { role: 'manager' })).id;
  }

  /** The project's manager, unless it has none or it never got going (then it is started afresh). */
  private reachableManager(projectName: string): SessionInfo | undefined {
    const project = this.projectStore.get(projectName);
    if (!project) throw new UserError(`There is no project named "${projectName}".`);
    const manager = project.managerId ? this.store.getSession(project.managerId) : undefined;
    if (!manager) return undefined;
    if ((!this.live.has(manager.id) || manager.status === 'ended') && !conversationId(manager)) return undefined;
    return manager;
  }

  sessions(): SessionInfo[] {
    // Each project's settings are read once, not once per session: thousands of sessions share a few (issue #922).
    const patterns = new Map<string, ProjectConfig['tickets']>();
    return this.store.listSessions().map((s) => {
      const live = this.live.get(s.id);
      if (live) return live.info;
      if (!patterns.has(s.project)) patterns.set(s.project, this.projectStore.get(s.project)?.config.tickets);
      const tickets = patterns.get(s.project);
      return { ...s, tickets: findTickets([s.title, s.branch, s.pr?.title], tickets) };
    });
  }

  private project(name: string): ProjectConfig {
    const project = this.projectStore.get(name)?.config;
    if (!project) throw new UserError(`There is no project named "${name}".`);
    return project;
  }

  /** The settings a session runs with: its project's, or a chat's (issue #211) on its own account (issue #119). */
  private configOf(info: SessionInfo): ProjectConfig {
    if (info.project === HELPER) return this.helperConfig();
    return info.project === CHATS ? this.chatConfig(info.workDir ?? this.chats().folder, info.account) : this.project(info.project);
  }

  /** configOf, or null for a session whose project is gone. */
  private configOrNull(info: SessionInfo): ProjectConfig | null {
    if (info.project === HELPER) return this.helperConfig();
    return info.project === CHATS ? this.chatConfig(info.workDir ?? this.chats().folder, info.account) : this.projectStore.get(info.project)?.config ?? null;
  }

  // --- Skills (#300) ---------------------------------------------------------------------------------

  // --- Macros (issue #410) -----------------------------------------------------------------------

  /** The macros, in their order; a stored list this version can't read: none. */
  macros(): Macro[] {
    const raw = this.store.getMeta(MACROS_KEY);
    if (!raw) return [];
    try {
      const r = MacroList.safeParse(JSON.parse(raw));
      return r.success && !macrosProblem(r.data) ? r.data : [];
    } catch {
      return [];
    }
  }

  /** The whole list from Settings, replacing the one kept; every page hears it. */
  setMacros(body: unknown): Macro[] {
    const r = MacroList.safeParse((body as { macros?: unknown } | null)?.macros);
    if (!r.success) throw new UserError(`These macros can't be kept: ${r.error.issues[0]?.message ?? 'not valid'}.`);
    const list = r.data.map((m) => ({ ...m, name: m.name.trim() }));
    const problem = macrosProblem(list);
    if (problem) throw new UserError(problem);
    this.store.setMeta(MACROS_KEY, JSON.stringify(list));
    this.publish({ type: 'macros', macros: list });
    return list;
  }

  /** The defaults for every project's manager and sessions, from Settings; a stored value a later version can't read: none. */
  skillDefaults(): SkillChoices {
    const raw = this.store.getMeta(SKILL_DEFAULTS_KEY);
    if (!raw) return {};
    try {
      const r = SkillChoicesSetting.safeParse(JSON.parse(raw));
      return r.success ? r.data : {};
    } catch {
      return {};
    }
  }

  /** New defaults from Settings; new and resumed sessions get them. */
  setSkillDefaults(body: unknown): SkillChoices {
    const r = SkillChoicesSetting.safeParse(body);
    if (!r.success) throw new UserError(`These skill choices can't be used: ${r.error.issues[0]?.message ?? 'not valid'}.`);
    this.store.setMeta(SKILL_DEFAULTS_KEY, JSON.stringify(r.data));
    return r.data;
  }

  /**
   * The user's own skills as a project's sessions see them (its account's login folder, or inside its container),
   * or this computer's own login's without a project; with the plugins there, whose skills go with the plugin.
   */
  async skillList(projectName: string | undefined): Promise<SkillListView> {
    let runner: Runner;
    if (projectName) {
      const project = this.projectStore.get(projectName)?.config;
      if (!project) throw new UserError(`There is no project named "${projectName}".`);
      runner = project.runner === 'local' ? new LocalRunner(project, null, this.config.claudeExecutable) : new DockerRunner(project, 'skills');
      // An account is only the sign-in (#342): its skills are those of the Claude Code folder every session has.
    } else {
      runner = new LocalRunner({ name: 'skills', runner: 'local', path: os.homedir() } as LocalProjectConfig, null, this.config.claudeExecutable);
    }
    const [files, texts] = await Promise.all([runner.skillFiles(null), runner.pluginSettingsTexts(null)]);
    // The project's own skills, for both agents (issue #610): what its settings show of their source, for each choice,
    // so the page shows the one picked before it is saved. On this computer only.
    const project = projectName ? this.projectStore.get(projectName)?.config : undefined;
    const projectView = project?.runner === 'local' ? await this.projectSkillsView(project.path, project.skillSource ?? 'auto', isLocked(project)) : undefined;
    return { skills: skillsFromFiles(files), plugins: pluginIdsIn(texts), defaults: this.skillDefaults(), ...(projectView ? { project: projectView } : {}) };
  }

  /** A local project's skills for both agents and what its setting makes of them (issue #610). */
  private async projectSkillsView(folder: string, source: ProjectSkillSource, locked: boolean): Promise<ProjectSkillsView> {
    const found = await projectSkills(folder).catch((e) => { throw unanswered(e) ? new UserError(e.message) : e; });
    return {
      claude: found.claude.map((s) => s.name), codex: found.codex.map((s) => s.name),
      summaries: Object.fromEntries(ProjectSkillSourceSetting.options.map((o) => [o, skillSourceSummary(found, o, locked)])) as ProjectSkillsView['summaries'],
      source,
    };
  }

  // --- The Ledung Helper and the first start (docs/steps/ledung-helper.md) ----------------------------
  // Ledung keeps the setup's steps, in meta; a step that names a thing is done when the thing is there. The helper
  // is one conversation (the newest not archived) in its own folder, with its own tools (helper-tools.ts).

  private setupState(): SetupState {
    const raw = this.store.getMeta(SETUP_KEY);
    if (raw) {
      try {
        const j = JSON.parse(raw) as Partial<SetupState>;
        const phases: SetupPhase[] = ['none', 'welcome', 'claude', 'helper', 'forms', 'done'];
        if (j && phases.includes(j.phase as SetupPhase)) {
          const marks: SetupState['marks'] = {};
          for (const [k, v] of Object.entries(j.marks ?? {})) if (isSetupStep(k) && (v === 'done' || v === 'skipped')) marks[k] = v;
          return { phase: j.phase as SetupPhase, marks, project: typeof j.project === 'string' ? j.project : null, ...(typeof j.flowSaved === 'string' ? { flowSaved: j.flowSaved } : {}) };
        }
      } catch {
        // A value a later version wrote that this one can't read: as if never set below.
      }
    }
    // Never set: a brand-new Ledung starts with the welcome; one that already has projects or sessions never does.
    const fresh = !this.projectStore.list().length && !this.store.listSessions().length;
    const state: SetupState = { phase: fresh ? 'welcome' : 'none', marks: {}, project: null };
    this.store.setMeta(SETUP_KEY, JSON.stringify(state));
    return state;
  }

  private saveSetup(state: SetupState): void {
    this.store.setMeta(SETUP_KEY, JSON.stringify(state));
    this.publishHelper();
  }

  /** What Ledung sees for itself, for the steps that name a thing. */
  private setupFacts(state: SetupState): SetupFacts {
    const project = state.project ? this.projectStore.get(state.project)?.config : undefined;
    const ownFlow = project?.runner === 'local' && folderFs.existsSync(path.join(project.path, '.ledung', 'workflow', 'flow.json'));
    return {
      named: this.config.userName !== DEFAULT_USER_NAME,
      project: !!project,
      workflow: !!project && (ownFlow || state.flowSaved === project.name),
      // Shortcuts are made on Windows and macOS only; elsewhere there is nothing to answer.
      shortcuts: this.store.getMeta(SHORTCUTS_ASKED_KEY) !== null || (process.platform !== 'win32' && process.platform !== 'darwin'),
      checkin: this.store.getMeta(CHECKIN_NOTICE_KEY) !== null,
    };
  }

  setupView(): SetupView {
    const state = this.setupState();
    return setupView(state, this.setupFacts(state));
  }

  /** A workflow review the person accepted, for the setup's project: its step is done, also for a container project. */
  private noteFlowSaved(project: string): void {
    const state = this.setupState();
    if (state.project !== project) return;
    this.saveSetup({ ...state, flowSaved: project });
  }

  helperModel(): string {
    const m = this.store.getMeta(HELPER_MODEL_KEY);
    return m && (HELPER_MODELS as readonly string[]).includes(m) ? m : HELPER_DEFAULT_MODEL;
  }

  /** Settings → Ledung Helper's model; its next start or resume uses it. */
  setHelperModel(model: unknown): HelperInfo {
    if (typeof model !== 'string' || !(HELPER_MODELS as readonly string[]).includes(model)) throw new UserError(`Choose ${HELPER_MODELS.join(', ')}.`);
    this.store.setMeta(HELPER_MODEL_KEY, model);
    this.publishHelper();
    return this.helperInfo();
  }

  /** The helper's conversation: the newest helper session not archived. */
  private helperSession(): SessionInfo | null {
    return this.store.listSessions().filter((s) => s.project === HELPER && !s.archivedAt).sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
  }

  helperInfo(): HelperInfo {
    // Ledung just started: the step as it is now is the one the helper last spoke for.
    if (this.helperStepSaid === '') this.helperStepSaid = this.stepKey();
    return {
      sessionId: this.helperSession()?.id ?? null, model: this.helperModel(), setup: this.setupView(), userName: this.config.userName, review: this.setupReview(),
      spokeFor: this.helperStepSaid,
      agents: this.agentsOn().map((a) => ({ id: a.id, name: a.name, maker: a.maker })),
    };
  }

  /** The agents switched on in the running config (shared/agents.ts, issue #598). */
  private agentsOn(): AgentDef[] {
    return AGENTS.filter((a) => agentOn(this.config as unknown as Record<string, unknown>, a));
  }

  /** What Ledung knows of an agent's accounts and sign-in, for the Ledung Helper: never a secret, never an email. */
  private agentStatus(id: string): string | null {
    if (id === 'claude') {
      const n = this.accounts.list().length;
      return `this computer's own login${n ? `, and ${n} more account${n === 1 ? '' : 's'} added` : ''}`;
    }
    if (id === 'codex') {
      const c = this.codexStatus();
      if (c.configHome) return `signs in with the folder set in the config, ${c.configHome}`;
      if (!c.account) return 'no Codex account added yet';
      return `Codex account added, ${c.signedIn === true ? 'signed in' : c.signedIn === false ? 'not signed in' : 'sign-in not checked yet'}`;
    }
    if (id === 'antigravity') return 'runs with an API key from the macOS Keychain; whether there is one shows when a session starts';
    if (id === 'vibe') return `its home folder is ${vibeHome(this.config.vibe, userDataDir())}; whether it is signed in shows when a session starts`;
    return null;
  }


  /** The workflow review the helper put to the person for the setup's project, while it is open; null: none. */
  private setupReview(): number | null {
    const state = this.setupState();
    if (state.phase !== 'helper' || !state.project) return null;
    const open = this.store.listQuestions().filter((q) => q.status === 'open' && q.details?.flowProject === state.project && q.details.flowProposal !== undefined);
    return open.length ? Math.max(...open.map((q) => q.id)) : null;
  }

  private publishHelper(): void {
    this.publish({ type: 'helper', helper: this.helperInfo() });
    this.watchSetupStep();
  }

  // One helper turn per step (acceptance round 1, 6.4): a step that moves on outside the helper's own turn (a card
  // press with no message, a notice answered, a mark in the bar) gets one message from Ledung, so the helper says the
  // next step; never a second while one is under way or the helper already spoke for that step.

  /** The step the helper was last prompted for or ended a turn on; '' before any. */
  private helperStepSaid = '';
  private stepTimer: NodeJS.Timeout | null = null;
  private stepKey(): string {
    const v = this.setupView();
    return v.phase === 'helper' ? (v.current ?? 'through') : '';
  }

  /** At each of the helper's prompts: the line it gets, and the step it now speaks for. */
  private helperPrompted(): string {
    this.saidFor(this.stepKey());
    const info = this.helperSession();
    return [setupPromptLine(this.setupView(), agentsSetupLine(this.agentsOn(), (id) => this.agentStatus(id))), info ? this.cardState(info.id) : ''].filter(Boolean).join('\n');
  }

  private onHelperStatus(s: SessionInfo): void {
    // A turn that ended spoke for the step current then (its tools may have moved it on themselves).
    if (s.status === 'idle' && this.stepKey()) this.saidFor(this.stepKey());
    // A resume Claude Code refused for want of the conversation (#716): a fresh one, not "Ended with an error". Only as it
    // ends: a later event of a Helper that was already ended so (a model change) starts nothing (self-check, finding 1).
    const was = this.helperStatus.get(s.id);
    this.helperStatus.set(s.id, s.status);
    if (s.status === 'ended' && was !== undefined && was !== 'ended' && conversationGone(s.endReason)) {
      void this.helperFresh(s.id).catch((e: Error) => console.error(`Ledung Helper: ${e.message}`));
    }
  }

  /** The Helper's status as its last event gave it, by session (#716). */
  private helperStatus = new Map<string, SessionInfo['status']>();

  /** The Helper's fresh starts under way (#716), by session: the ended event and the resume that saw it share one. */
  private helperFreshing = new Map<string, Promise<void>>();

  private helperFresh(id: string): Promise<void> {
    const under = this.helperFreshing.get(id);
    if (under) return under;
    const p = this.startHelperFresh(id).finally(() => this.helperFreshing.delete(id));
    this.helperFreshing.set(id, p);
    return p;
  }

  /**
   * The Helper's conversation can't be resumed: Claude Code has none by that id (#716). The same chat starts a fresh
   * conversation, says so once, and what the refused process took (the person's words, Ledung's messages) goes to it
   * again, ahead of what still waits; the rest of the chat stays on the page as it was.
   */
  private async startHelperFresh(id: string): Promise<void> {
    // The refused resume finishes first: its session is the one that ended.
    await this.resuming.get(id)?.catch(() => {});
    const info = this.store.getSession(id);
    // Only the Helper's current conversation, still ended on that refusal; a fresh one that never got an id is not retried.
    if (!info || info.project !== HELPER || info.status !== 'ended' || !conversationId(info) || !conversationGone(info.endReason)) return;
    if (this.closing || this.helperSession()?.id !== id) return;
    // As they went in, from the process that took them; what it never took is still held (self-check, finding 2).
    const again = this.live.get(id)?.inputTaken() ?? [];
    this.store.updateSession(id, { claudeSessionId: null });
    this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text: HELPER_FRESH_NOTE }) });
    // Already in the chat: held, so they go in without being shown twice (Session.deliver).
    if (again.length) this.store.setHeldMessages(id, [...again, ...this.store.heldMessages(id)]);
    await this.resume(id, { fresh: true });
  }

  /** The step the helper speaks for now; the page shows a step's card only under the helper's words for it. */
  private saidFor(key: string): void {
    if (key === this.helperStepSaid) return;
    this.helperStepSaid = key;
    this.publish({ type: 'helper', helper: this.helperInfo() });
  }

  private watchSetupStep(): void {
    if (this.stepTimer) clearTimeout(this.stepTimer);
    // Shortly after, so a page's mark and the person's message that follows it count as one change.
    this.stepTimer = setTimeout(() => {
      this.stepTimer = null;
      try {
        this.nudgeHelper();
      } catch (e) {
        console.error(`Ledung Helper: ${(e as Error).message}`);
      }
    }, 2000);
    this.stepTimer.unref?.();
  }

  /** What the person answered on a notice the setup looks at, in plain words, for the helper (acceptance round 2, 21). */
  private setupHappened(): string {
    const parts: string[] = [];
    const shortcuts = this.store.getMeta(SHORTCUTS_ASKED_KEY);
    if (this.helperStepSaid === 'shortcuts' && shortcuts) parts.push(shortcuts === 'added' ? 'they added the shortcuts; begin with "The shortcuts are added."' : 'they said No to shortcuts, none were made; begin with "No shortcuts."');
    const checkin = this.store.getMeta(CHECKIN_NOTICE_KEY);
    if (this.helperStepSaid === 'checkin' && checkin) parts.push(this.store.getMeta('checkin') === 'off' ? 'they turned the check-in off; begin with "The check-in is off."' : 'they answered the check-in notice with OK; begin with "The check-in stays on."');
    return parts.join('; ');
  }

  private nudgeHelper(): void {
    const key = this.stepKey();
    const info = this.helperSession();
    if (!key || !info || key === this.helperStepSaid) return;
    // Nothing known yet (Ledung just started): the step as it is now is the one the helper spoke for.
    if (this.helperStepSaid === '') {
      this.helperStepSaid = key;
      return;
    }
    // Under way, or a message for it waits: that turn speaks for the step.
    if (info.status !== 'idle' && info.status !== 'ended') return;
    if (this.store.undeliveredInbox(info.id).length) return;
    // What they answered, from the step the helper last spoke for, before that moves on.
    const what = this.setupHappened();
    this.saidFor(key);
    const v = this.setupView();
    const text = v.current
      ? `The setup moved on in the page${what ? ` (${what})` : ''}: now ${stepLine(v)}. Reply with the one short message for this step, saying first, plainly, what they chose.`
      : `The setup's steps are all through. Reply in one or two sentences; Ledung shows the hand-over.`;
    this.store.addInbox(info.id, 'ledung', text);
    void this.resumeIfEnded(info.id).then(() => this.live.get(info.id)?.deliver(), (e: Error) => console.error(`Ledung Helper: ${e.message}`));
  }

  /** Something the setup's steps look at changed outside the manager (the shortcuts question, the check-in notice). */
  noteSetupFacts(): void {
    this.publishHelper();
  }

  /** What the helper runs with: a local "project" in its own folder, no workflow or grant, the chats' account, Ask. */
  private helperConfig(): LocalProjectConfig {
    const folder = helperFolder(userDataDir());
    fs.mkdirSync(folder, { recursive: true });
    const account = this.accountChoices().chats;
    return {
      name: HELPER, runner: 'local', path: folder, workflow: { use: false }, permissionMode: 'default', model: this.helperModel(),
      ...(account ? { account } : {}),
      sensitive: { commandPatterns: [], pathPatterns: [], mcpTools: [] },
    } as LocalProjectConfig;
  }

  private async startHelper(): Promise<SessionInfo> {
    const project = this.helperConfig();
    if (project.account) {
      try {
        this.accounts.envFor(project.account);
      } catch (e) {
        throw new UserError((e as Error).message);
      }
    }
    const info = this.store.createSession({
      id: randomUUID(), project: HELPER, runner: 'local', role: 'session', title: 'Ledung Helper', parentId: null, permissionMode: 'default',
    });
    if (project.account) this.store.updateSession(info.id, { account: project.account });
    this.publish({ type: 'session', session: info });
    const session = new Session({ info, ...this.sessionOptions(project, info) });
    this.noteLaunch(project, info);
    this.live.set(info.id, session);
    await session.start();
    this.publishHelper();
    return session.info;
  }

  /**
   * Opens the helper: its conversation, started when there is none; `text`, the person's own words from a button
   * such as New project, goes to it as their message; `kickoff`, Ledung's own words, as a delivered message.
   */
  async openHelper(text?: string, kickoff?: string): Promise<HelperInfo> {
    const info = this.helperSession() ?? await this.startHelper();
    if (text?.trim()) await this.send(info.id, text.trim());
    else if (kickoff) {
      this.store.addInbox(info.id, 'ledung', kickoff);
      await this.resumeIfEnded(info.id);
      this.live.get(info.id)?.deliver();
    }
    return this.helperInfo();
  }

  /** Whether Claude Code is there and signed in on this computer's own login: the first start's gate. */
  async claudeCheck(): Promise<ClaudeCheckView> {
    await this.checkSignIns([DEFAULT_ACCOUNT]);
    const account = this.accountChoices().chats ?? DEFAULT_ACCOUNT;
    if (account !== DEFAULT_ACCOUNT) await this.checkSignIns([account]);
    const found = this.signIns.get(account);
    const state = found?.state === 'in' || found?.state === 'out' ? found.state : 'unknown';
    // The desktop app's copy runs sessions, but the shown commands don't start it: the check says so, not "found" (#550).
    return {
      problem: this.claudeProblem, looked: this.claudeProblem ? this.claudeLooked : [], signIn: state, help: state === 'in' ? null : this.signInHelpFor(account),
      app: this.commandClaude.app, installHelp: this.commandClaude.program ? null : installHelp(this.commandClaude),
      terminal: state !== 'out' || !canOpenTerminal() || !this.commandClaude.program ? null : account,
    };
  }

  /**
   * Whether a Codex session could start on this computer now (issue #612): the checks a Codex session's own start makes
   * before its thread (session.ts codexPreflight), in its words, so the setup says what that start would say.
   */
  async codexCheck(): Promise<CodexCheckView> {
    const settings = this.codexSettings();
    const program = findCodex(settings.program);
    const on = settings.enabled;
    if (!program) {
      this.codexSignedIn = false;
      return {
        on, version: null, signIn: 'unknown', help: null,
        problem: stepsText(`Codex was not found${settings.program ? ` at ${settings.program}` : ' on the PATH'}.`, [
          { text: 'Install the newest version Ledung was tested with:', command: `npm install -g @openai/codex@${CODEX_NEWEST}` },
          { text: 'Then press Check again.' },
        ]),
      };
    }
    const env = codexEnv(process.env, settings.home);
    const version = codexVersion(await readCodexVersion(program, env));
    const own = codexUserConfig(codexHomeOf(env));
    // Both at once, as a session's start names every problem it sees (issue #754).
    const problem = [codexVersionProblem(version), own.length ? userConfigRefusal(codexHomeOf(env), own) : null].filter(Boolean).join('\n') || null;
    this.codexSignedIn = await codexSignedIn(program, env);
    const login = `${settings.home ? `CODEX_HOME="${settings.home}" ` : ''}${settings.program ? `"${program}"` : 'codex'} login`;
    return {
      on, version, problem, signIn: this.codexSignedIn ? 'in' : 'out',
      help: this.codexSignedIn ? null : stepsText(`Codex is not signed in${settings.home ? ` with the sign-in folder ${settings.home}` : ''}.`, [
        { text: 'Sign in to Codex in a terminal on this computer, with your ChatGPT account or an API key:', command: login },
        { text: 'Then press Check again.' },
      ]),
    };
  }

  /**
   * The setup's first check (issue #612): every agent Ledung runs, and which could run a session now. It passes with one:
   * Claude Code alone, as before, or Codex alone, switched on, signed in and on a tested version.
   */
  async agentsCheck(): Promise<AgentsCheckView> {
    const [claude, codex] = await Promise.all([this.claudeCheck(), this.codexCheck()]);
    this.publishCodex();
    const ready: ProviderId[] = [];
    if (!claude.problem && claude.signIn === 'in') ready.push('claude');
    if (codex.on && !codex.problem && codex.signIn === 'in') ready.push('codex');
    return { claude, codex, ready };
  }

  /**
   * Codex is the only agent here (issue #612): switched on, and Claude Code not found at the latest look (not merely too
   * old or signed out: a person with Claude Code keeps it, self-check finding 1). A new project then runs on Codex. Read
   * from what Ledung last saw, never a new look, so adding a project stays quick.
   */
  private codexOnly(): boolean {
    return this.config.codex.enabled && this.claudeNotFound;
  }

  /**
   * The setup's page actions: welcome (on to the Claude check), claude (the check passed: the helper starts), again
   * (Settings' Run setup again), finish (the hand-over card), leave (out of the setup, from any step); and the step
   * bar's own: mark (a step done or skipped, as the helper's setup_step), name (the person's name, typed in the bar).
   * Without Claude Code (issue #612): codex-on (the check's Switch Codex on, the person's own press, as the config file
   * would be) and forms (the steps as the page's forms, for an agent check that passed on Codex alone).
   */
  async setupAction(action: unknown, body: { step?: unknown; mark?: unknown; name?: unknown } = {}): Promise<HelperInfo> {
    const state = this.setupState();
    switch (action) {
      case 'mark': {
        if (!STEPS_PHASES.includes(state.phase)) throw new UserError('No setup is under way.');
        if (!isSetupStep(body.step) || (body.mark !== 'done' && body.mark !== 'skipped')) throw new UserError('Name a step, and done or skipped.');
        const problem = markProblem(body.step, body.mark, this.setupFacts(state));
        if (problem) throw new UserError(problem);
        this.saveSetup({ ...state, marks: { ...state.marks, [body.step]: body.mark } });
        return this.helperInfo();
      }
      case 'name': {
        // Only in the setup's name step, as the helper's set_user_name (review of part 2, finding 1).
        const v = setupView(state, this.setupFacts(state));
        if (!STEPS_PHASES.includes(v.phase) || v.current !== 'name') throw new UserError('The name is given in the setup\'s first step; afterwards, in the config file\'s "userName".');
        if (typeof body.name !== 'string') throw new UserError('Give a name.');
        this.setUserName(body.name);
        return this.helperInfo();
      }
      case 'welcome':
        if (state.phase !== 'welcome') throw new UserError('The welcome is over.');
        this.saveSetup({ ...state, phase: 'claude' });
        return this.helperInfo();
      case 'claude': {
        if (state.phase !== 'claude') throw new UserError('The Claude check is not where the setup is.');
        const check = await this.claudeCheck();
        if (check.problem || check.signIn !== 'in') throw new UserError(check.problem ?? check.help ?? 'Claude Code is not signed in yet.');
        this.saveSetup({ ...state, phase: 'helper' });
        return this.openHelper(undefined, setupKickoff(this.config.userName, false));
      }
      case 'forms': {
        // The helper needs Claude Code (issue #612): with Codex ready and Claude Code not, the steps are the page's forms.
        if (state.phase !== 'claude') throw new UserError('The agent check is not where the setup is.');
        const check = await this.agentsCheck();
        if (!check.ready.length) throw new UserError('No agent is ready yet: install and sign in to Claude Code or Codex, then press Check again.');
        this.saveSetup({ ...state, phase: 'forms' });
        return this.helperInfo();
      }
      case 'codex-on': {
        if (state.phase !== 'claude' && state.phase !== 'forms') throw new UserError('Codex is switched on in Settings → Config file, or by the Ledung Helper.');
        if (!this.configWriter) throw new UserError('This Ledung has no config file to save it in.');
        try {
          planSetting(this.settingsCtx(), 'agent.codex.on', true).apply();
        } catch (e) {
          throw new UserError((e as Error).message);
        }
        this.publishCodex();
        return this.helperInfo();
      }
      case 'again': {
        // The marks start over; what Ledung sees (the name, the notice) still counts. With no Claude Code that can run
        // (missing or too old) the helper can't start (issue #612): the steps are the page's forms. Signed out, the
        // helper starts as before and its chat says how to sign in.
        const check = await this.claudeCheck();
        if (check.problem) {
          this.saveSetup({ phase: 'forms', marks: {}, project: null });
          return this.helperInfo();
        }
        this.saveSetup({ phase: 'helper', marks: {}, project: null });
        return this.openHelper(undefined, setupKickoff(this.config.userName, true));
      }
      case 'finish':
      case 'leave':
        this.saveSetup({ ...state, phase: 'done' });
        return this.helperInfo();
      default:
        throw new UserError('The action is welcome, claude, forms, codex-on, again, finish, leave, mark or name.');
    }
  }

  /** The config named the person: then no name given in Ledung stands. */
  private readonly configNamed: boolean;

  /**
   * The name the person gave: kept in Ledung's data, used where the config names none (no API writes the config). It
   * goes into every session's instructions, so only letters, spaces and . ' - (review of part 1, finding 1).
   */
  setUserName(name: string): string {
    const clean = name.replace(/\s+/g, ' ').trim();
    if (!USER_NAME.test(clean)) throw new UserError('Give a name of 1 to 40 letters, with spaces, ".", "\'" or "-" between them.');
    if (this.configNamed) {
      throw new UserError(`The config file names you "${this.config.userName}"; change it there (Settings → Config file).`);
    }
    this.store.setMeta(USER_NAME_KEY, clean);
    this.config.userName = clean;
    this.publishHelper();
    return clean;
  }

  // --- Every setting, for the Ledung Helper (helper-settings.ts) ---------------------------------------

  /** The config file and how to read it again at once (main.ts); null in tests and where Ledung has none. */
  private configWriter: { file: string; reload(): void } | null = null;
  /** This computer's update channel and check-in, from the server's own parts (main.ts). */
  private serverSettings: SettingsCtx['server'] = null;
  /** Settings → About's update, for the Ledung Helper's update tools (#717); null where there is no updater. */
  private updatePort: UpdatePort | null = null;
  private readonly helperUpdate = new HelperUpdate(() => this.updatePort);
  setUpdatePort(port: UpdatePort | null): void {
    this.updatePort = port;
  }

  setConfigWriter(w: { file: string; reload(): void } | null): void {
    this.configWriter = w;
  }

  setServerSettings(s: SettingsCtx['server']): void {
    this.serverSettings = s;
  }

  private ledungSettingPlan(raw: unknown): SettingPlan {
    const r = (raw ?? {}) as { setting?: unknown; value?: unknown; project?: unknown };
    if (typeof r.setting !== 'string') throw new UserError('Name the setting.');
    try {
      return planSetting(this.settingsCtx(), r.setting, r.value, typeof r.project === 'string' ? r.project : undefined);
    } catch (e) {
      throw new UserError((e as Error).message);
    }
  }

  private settingsCtx(): SettingsCtx {
    return {
      config: () => this.config,
      configFile: this.configWriter?.file ?? null,
      reloadConfig: () => this.configWriter?.reload(),
      usageStops: () => this.usageStopStates().map((s) => ({ account: s.account, kind: s.kind, percent: s.percent })),
      setUsageStop: (account, kind, percent) => void this.setUsageStop(account, kind, percent),
      macros: () => this.macros(),
      setMacros: (body) => void this.setMacros(body),
      skillDefaults: () => this.skillDefaults(),
      setSkillDefaults: (body) => void this.setSkillDefaults(body),
      accountChoices: () => this.accountChoices(),
      setAccountChoices: (body) => void this.setAccountChoices(body as { chats?: unknown; newProjects?: unknown }),
      chats: () => this.chats(),
      updateChats: (body) => void this.updateChats(body),
      chatsLoosen: (body) => this.chatsLoosen(body),
      setChatsColour: (colour) => void this.setChatsColour(colour),
      setChatsModel: (model) => void this.setChatsModel(model),
      helperModel: () => this.helperModel(),
      setHelperModel: (model) => void this.setHelperModel(model),
      server: this.serverSettings,
      relayAddress: () => this.settings?.relay().relay ?? null,
      setRelayAddress: (relay) => {
        if (!this.settings) throw new UserError('The relay is not available in this Ledung.');
        this.settings.setRelay(relay);
      },
      project: (name) => this.projectStore.get(name)?.config ?? null,
      updateProject: (name, config) => void this.updateProject(name, config),
      renameProject: (name, to) => void this.renameProject(name, to),
      agentStatus: (id) => this.agentStatus(id),
      projects: () => this.projectStore.list().map((p) => p.config),
    };
  }

  /** A project whose runs the helper may read and start (#600): one that exists and isn't locked, as for its workflow files. */
  private helperRunsProject(name: string): ProjectConfig {
    const project = this.projectStore.get(name)?.config;
    if (!project) throw new Error(`There is no project named "${name}". Use list_projects.`);
    if (isLocked(project)) throw new Error(`The project "${name}" is locked: only ${this.config.userName} reads it, in the page.`);
    return project;
  }

  /** A project's manager, as it is now: the live one's state, else the stored one's; undefined: none yet. */
  private currentManager(name: string): SessionInfo | undefined {
    const id = this.projectStore.get(name)?.managerId;
    return id ? this.live.get(id)?.info ?? this.store.getSession(id) ?? undefined : undefined;
  }

  /** Whether a project's manager runs here now: live, and not ended (a stored status alone can be one left from before a restart). */
  private managerRuns(m: SessionInfo | undefined): m is SessionInfo {
    return !!m && this.live.has(m.id) && m.status !== 'ended';
  }

  /** A session as project_status shows it (#758): its state and Ledung's own lifecycle lines, never its conversation. */
  private statusSession(s: SessionInfo): StatusSession {
    const lines = this.store.eventMessages(s.id).filter((m) => isStatusLine(m.data?.text)).slice(-5).map((m) => ({ at: m.at, text: m.data.text as string }));
    return {
      id: s.id, title: s.title, role: s.role === 'manager' ? 'manager' : 'session', status: s.status, account: s.account,
      endedAt: s.endedAt, endReason: s.endReason, neverGotGoing: !conversationId(s), lines,
    };
  }

  /**
   * The Helper's project_status (#758): why a project's manager isn't running (its end reason, an account not signed
   * in by name with the sign-in step, a start error) and when it ended, then its newest sessions' state and status
   * lines. Never a locked project's (helperRunsProject refuses it), and nothing of what was said in them.
   */
  private helperProjectStatus(name: string): string {
    const project = this.helperRunsProject(name);
    const manager = this.currentManager(name);
    const sessions = this.sessions()
      .filter((s) => s.project === name && s.id !== manager?.id && !s.archivedAt)
      .sort((a, b) => b.createdAt - a.createdAt).slice(0, 8);
    const account = project.account ?? null;
    const endedEarly = manager && manager.status === 'ended' && !conversationId(manager) ? this.endedEarly(manager) : null;
    return projectStatusText({
      project: name, account, endedEarly,
      // A container project's own login is the container's, which the computer's check says nothing about.
      signIn: project.runner === 'docker' && !account ? { state: 'container' } : this.helperSignIn(account ?? DEFAULT_ACCOUNT),
      manager: manager ? this.statusSession(manager) : null,
      sessions: sessions.map((s) => this.statusSession(s)),
    });
  }

  /** An account's sign-in at the page's last check, for project_status (#758): out with how to sign in, in, or not known. */
  private helperSignIn(name: string): ProjectStatus['signIn'] {
    const out = this.signedOut().find((s) => s.account === name);
    if (out) return { state: 'out', help: out.help };
    return this.signIns.get(name)?.state === 'in' ? { state: 'in' } : { state: 'unknown' };
  }

  /** Why the Helper's start_manager can't run (#758), for its hook, so no approval card is shown for nothing. */
  private helperStartProblem(name: string): string | null {
    try {
      this.helperRunsProject(name);
    } catch (e) {
      return (e as Error).message;
    }
    const m = this.currentManager(name);
    return this.managerRuns(m) ? `Manager "${m.title}" of "${name}" already runs (${m.status}); nothing to start. project_status says how it is.` : null;
  }

  /**
   * The Helper's start_manager (#758), on the person's Allow on its approval card (a manager's project tool, always
   * asked): the project's manager resumed when it has a conversation, else started afresh, as a manager's
   * start_manager does, and the one that never got going hands it what waited for it. No message goes with it.
   */
  private async helperStartManager(name: string): Promise<string> {
    const problem = this.helperStartProblem(name);
    if (problem) throw new Error(problem);
    const reachable = this.reachableManager(name);
    let id: string;
    try {
      id = reachable ? (await this.resume(reachable.id)).id : (await this.start(name, undefined, { role: 'manager' })).id;
    } catch (e) {
      // Masked as project_status masks the same reasons: a start error can carry a program's output (code review, round 2).
      throw new Error(withoutSecrets(`The manager of "${name}" did not start: ${(e as Error).message}`));
    }
    const now = this.live.get(id)?.info ?? this.store.getSession(id)!;
    if (now.status === 'ended') {
      throw new Error(withoutSecrets(`Manager "${now.title}" of "${name}" did not start. ${conversationId(now) ? `It ended with: ${now.endReason?.trim() || 'no reason was given.'}` : this.endedEarly(now)}`));
    }
    return `Started manager "${withoutSecrets(now.title)}" (${id}) of "${name}"${reachable ? ', resuming its conversation' : ''}; it is ${now.status}.`;
  }

  /** The hook's answer for the helper's start_run (#600): refused when it can't start, asked when its steps start sessions. */
  private async helperRunStartDecision(raw: unknown): Promise<{ deny: string } | { ask: string } | { allow: true }> {
    const parsed = parseStartRun(raw);
    if ('problem' in parsed) return { deny: `start_run: ${parsed.problem}` };
    try {
      this.helperRunsProject(parsed.args.project);
      const problem = this.flowRuns.coordinatorProblem(parsed.args.project);
      if (problem) return { deny: problem };
      return await this.flowRuns.startsSessions(parsed.args.project, parsed.args.flow) ? { ask: startRunRule(parsed.args) } : { allow: true };
    } catch (e) {
      return { deny: (e as Error).message };
    }
  }

  /** The person allowed this start on its card (#600): the tool may start exactly that one, once. */
  private noteRunStartApproval(helperId: string, raw: unknown): void {
    const parsed = parseStartRun(raw);
    if (!('args' in parsed)) return;
    const key = startRunKey(helperId, parsed.args);
    this.runStartApprovals.set(key, (this.runStartApprovals.get(key) ?? 0) + 1);
    // An Allow whose call never reached the tool must not keep its place for ever.
    if (this.runStartApprovals.size > 50) this.runStartApprovals.delete(this.runStartApprovals.keys().next().value!);
  }

  /** Whether the person allowed this start, used up. */
  private takeRunStartApproval(key: string): boolean {
    const n = this.runStartApprovals.get(key) ?? 0;
    if (n > 1) this.runStartApprovals.set(key, n - 1);
    else this.runStartApprovals.delete(key);
    return n > 0;
  }

  /** A change the helper made, said in its chat as an event, and the tool's answer passed on. */
  private helperNoted(helperId: string, out: string): string {
    if (/^(Saved|Added|Created|Renamed|Started) /.test(out)) this.publish({ type: 'message', message: this.store.addMessage(helperId, 'event', { text: `Ledung Helper: ${plainFields(out.split('. ')[0]!.replace(/\.$/, ''))}.` }) });
    return out;
  }

  /**
   * The helper's one message of a turn (acceptance round 4: one message, structurally): refused with the reason when
   * it can't be shown, so the model knows what to change; a second in the same turn is refused and ends it.
   */
  private helperReply(helperId: string, text: string, card: HelperCard | undefined): string {
    if (this.repliedThisTurn(helperId)) {
      throw new Error('Not shown: you already replied in this turn, and Ledung showed that reply. Your turn is over: end it now, calling nothing more.');
    }
    if (card) {
      const parsed = CardSchema.safeParse(card);
      if (!parsed.success) throw new Error(`Not shown: the card is not valid (${parsed.error.issues.map((i) => `${i.path.join('.') || 'card'}: ${i.message}`).join('; ')}). Fix that, or reply without a card.`);
      const fake = cardLooksLikeApproval(parsed.data);
      if (fake) throw new Error(`Not shown: the card's "${fake}" reads as an approval, and approvals are Ledung's own cards. Reply without those words, or call the tool that needs the approval; Ledung asks.`);
      const value = applyCardProblem(parsed.data);
      if (value) throw new Error(`Not shown: the card is not valid (${value}). Fix that, or reply without a card.`);
      const sv = this.setupView();
      if (sv.phase === 'helper' && sv.current) throw new Error(`Not shown: a setup step is open ("${sv.current}"), and Ledung shows that step's own card under your reply. Reply again with the text only.`);
      card = parsed.data;
    }
    this.publish({ type: 'message', message: this.store.addMessage(helperId, 'reply', { text, ...(card ? { card } : {}) }) });
    return 'Shown to them, once. Your turn is over: end it now; anything more you write is not shown.';
  }

  /** Whether the helper replied since the last message given to it (the person's or Ledung's). */
  private repliedThisTurn(helperId: string): boolean {
    for (const m of [...this.store.listMessages(helperId, { limit: 200 })].reverse()) {
      if (m.kind === 'user') return false;
      if (m.kind === 'reply') return true;
    }
    return false;
  }

  /** Cards of the helper's replies the person answered on the card, by message id (kept in meta, the last 200). */
  private answeredCards(): number[] {
    try {
      const v = JSON.parse(this.store.getMeta(ANSWERED_CARDS_KEY) ?? '[]');
      return Array.isArray(v) ? v.filter((x) => typeof x === 'number') : [];
    } catch {
      return [];
    }
  }

  /** The page: the person answered this reply's card on the card itself (round 4, 21). */
  noteCardAnswered(sessionId: string, messageId: unknown): void {
    if (typeof messageId !== 'number' || this.store.getSession(sessionId)?.project !== HELPER) throw new UserError('Not a card of the Ledung Helper.');
    this.store.setMeta(ANSWERED_CARDS_KEY, JSON.stringify([...this.answeredCards(), messageId].slice(-200)));
  }

  /**
   * What became of the card of the helper's last reply, for its next prompt (round 4, 21): answered on the card, or
   * closed unanswered because the person wrote instead. Empty: no card, or nothing from the person since.
   */
  private cardState(helperId: string): string {
    const list = this.store.listMessages(helperId, { limit: 200 });
    let person = false;
    for (const m of [...list].reverse()) {
      if (m.kind === 'user' && !m.data?.from && !m.data?.answerTo) person = true;
      if (m.kind !== 'reply') continue;
      const card = m.data?.card as HelperCard | undefined;
      if (!card || !person) return '';
      return this.answeredCards().includes(m.id)
        ? `Their message answers your card "${card.title}" (it is closed now).`
        : `Your card "${card.title}" is closed, unanswered: they wrote this message instead. No card is open; offer it again in your reply if it is still needed.`;
    }
    return '';
  }

  /** Whether a card of the same key is in the helper's chat since the person's last message (web/src/helper/cardOrder.ts). */
  private cardShownThisTurn(helperId: string, card: HelperCard): boolean {
    const key = (c: HelperCard) => ('id' in c && c.id ? `id:${c.id}` : `${c.kind}:${c.title}`);
    for (const m of [...this.store.listMessages(helperId, { limit: 200 })].reverse()) {
      if (m.kind === 'user' && !m.data?.from && !m.data?.answerTo) return false;
      if (m.kind === 'card' && key(m.data.card) === key(card)) return true;
    }
    return false;
  }

  /** A card in the helper's chat (ledung-helper.md). */
  private addCard(helperId: string, card: HelperCard): void {
    this.publish({ type: 'message', message: this.store.addMessage(helperId, 'card', { card }) });
  }

  /** The helper's tools, bound to it. */
  private helperHandlers(id: string): HelperHandlers {
    const m = this.management;
    const setupProject = (name: string) => {
      const state = this.setupState();
      if (state.phase === 'helper' && !state.project) this.saveSetup({ ...state, project: name });
    };
    return {
      setupStatus: () => {
        const v = this.setupView();
        if (v.phase !== 'helper') return `No setup is under way (${v.phase}). ${this.config.userName} can run it again from Settings → Ledung Helper.`;
        return [
          `Step ${Math.min(v.index, v.total)} of ${v.total}${v.current ? `: ${v.steps.find((s) => s.id === v.current)!.label} ("${v.current}")` : ': all through'}.`,
          `Project: ${v.project ? `"${v.project}"` : 'none yet'}.`,
          ...v.steps.map((s) => `- ${s.id} (${s.label}): ${s.state}${s.skippable ? '' : ', not skippable'}`),
        ].join('\n');
      },
      setupStep: (step: SetupStepId, mark: 'done' | 'skipped') => {
        const state = this.setupState();
        if (state.phase !== 'helper') throw new Error('No setup is under way.');
        const problem = markProblem(step, mark, this.setupFacts(state));
        if (problem) throw new Error(problem);
        this.saveSetup({ ...state, marks: { ...state.marks, [step]: mark } });
        const v = this.setupView();
        return v.current
          ? `Marked. Now step ${v.index} of ${v.total}: ${v.steps.find((s) => s.id === v.current)!.label} ("${v.current}").`
          : `Marked. All steps are through: tell ${this.config.userName} in one sentence; Ledung shows the hand-over card.`;
      },
      // Only the setup's name step, unasked; afterwards the person types it in the step bar or the config (review of part 1, finding 1).
      setUserName: (name) => {
        const v = this.setupView();
        if (v.phase !== 'helper' || v.current !== 'name') throw new Error(`Only during the setup's name step. ${this.config.userName} can set "userName" in the config file (Settings → Config file).`);
        const out = `Ledung calls them "${this.setUserName(name)}" now.`;
        this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text: `Ledung Helper: the name is now "${this.config.userName}".` }) });
        return out;
      },
      listProjects: () => m.listProjects(id),
      addProject: async (args) => {
        const out = await m.addProject(id, args);
        setupProject(args.name);
        return this.helperNoted(id, out);
      },
      createProject: async (args) => {
        const out = await m.createProject(id, args);
        setupProject(args.name);
        return this.helperNoted(id, out);
      },
      projectSettings: (project) => m.projectSettings(id, project),
      // Each change shows in the helper's chat, asked or not, so nothing changes unseen (review of part 1, finding 4).
      setProjectSettings: (patch) => this.helperNoted(id, m.setProjectSettings(id, patch)),
      setProjectBasics: (patch) => this.helperNoted(id, m.setProjectBasics(id, patch)),
      workflowFiles: async (name) => {
        const project = this.projectStore.get(name)?.config;
        if (!project) throw new Error(`There is no project named "${name}". Use list_projects.`);
        if (isLocked(project)) throw new Error(`The project "${name}" is locked: only ${this.config.userName} reads it, in the page.`);
        const view = await this.flowView(name);
        const files: Record<string, string> = {};
        if (view.raw !== null) files['flow.json'] = view.raw;
        if (view.rules !== null) files['rules.md'] = view.rules;
        Object.assign(files, view.texts);
        return Object.keys(files).length ? JSON.stringify(files, null, 2) : `"${name}" has no workflow yet; it would go in ${view.expected}.`;
      },
      proposeWorkflow: (name, changes, why) => this.proposeFlow(id, changes, why, name),
      workflowRuns: (name, run) => {
        this.helperRunsProject(name);
        return this.flowRuns.statusForPerson(name, run);
      },
      startRun: async (args) => {
        // The Allow is used up first, so a refusal below leaves none for a later identical call (self-check, finding 4).
        const approved = this.takeRunStartApproval(startRunKey(id, args));
        this.helperRunsProject(args.project);
        // Checked again here, not only in the hook: a run whose steps start sessions starts only on the person's Allow.
        if (!approved && await this.flowRuns.startsSessions(args.project, args.flow)) {
          throw new Error(`This run's steps start sessions, so it waits for ${this.config.userName}'s approval card, and they did not allow it; nothing was started. Call start_run again to ask them.`);
        }
        const { project, ...start } = args;
        return this.helperNoted(id, await this.flowRuns.startForPerson(project, start));
      },
      projectStatus: (name) => this.helperProjectStatus(name),
      startManager: async (name) => this.helperNoted(id, await this.helperStartManager(name)),
      reply: (text, card) => this.helperReply(id, text, card),
      ledungSettings: () => settingsList(this.settingsCtx()),
      changeLedungSetting: (input) => this.helperNoted(id, m.changeLedungSetting(id, input)),
      checkLedungUpdate: () => this.helperUpdate.check(),
      updateLedung: (to) => this.helperUpdate.run(id, { to }, this.config.userName),
    };
  }

  // --- Chats (issue #211) ---------------------------------------------------------------------------

  /** The chats' own sensitive list as saved in Settings; never saved: the suggestions (sensitive-always). */
  private chatsSensitive(): ChatsInfo['sensitive'] {
    const raw = this.store.getMeta(CHATS_SENSITIVE_KEY);
    return raw ? JSON.parse(raw) as ChatsInfo['sensitive'] : withSuggestions({ commandPatterns: [], pathPatterns: [], mcpTools: [] });
  }

  /**
   * Suggestions added to the code later (LATER_SUGGESTIONS, #213) reach a chats list saved before them, each batch
   * once, as they reach projects; one deleted afterwards stays deleted. A list never saved has them already.
   */
  private addChatsSuggestionsOnce(): void {
    for (const batch of LATER_SUGGESTIONS) {
      const key = `chats-${batch.key}`;
      if (this.store.getMeta(key)) continue;
      const raw = this.store.getMeta(CHATS_SENSITIVE_KEY);
      if (raw) {
        const s = JSON.parse(raw) as ChatsInfo['sensitive'];
        this.store.setMeta(CHATS_SENSITIVE_KEY, JSON.stringify({ ...s, commandPatterns: withLaterBatch(s.commandPatterns, batch) }));
      }
      this.store.setMeta(key, new Date().toISOString());
    }
  }

  chats(): ChatsInfo {
    const c = this.config.chats;
    return {
      folder: path.resolve(c.folder ?? os.homedir()), permissionMode: c.permissionMode, sensitive: this.chatsSensitive(),
      fromConfig: { commandPatterns: c.sensitive.commandPatterns, pathPatterns: c.sensitive.pathPatterns, mcpTools: c.sensitive.mcpTools },
      colour: this.chatsColour(), model: this.store.getMeta(CHATS_MODEL_KEY) || null,
    };
  }

  /**
   * Settings' "Model for chats" (issue #868): opus, sonnet, haiku or a full model name; "", "default" or null sets it
   * back to Claude Code's own default. Read only when a chat starts, so the chats there are keep their model.
   */
  setChatsModel(model: unknown): ChatsInfo {
    if (model !== null && typeof model !== 'string') throw new UserError('A model is chosen by its name.');
    const name = model?.trim() ?? '';
    // Only its shape is checked: which full names there are is Claude Code's to know. No leading dash: it is an argument there.
    if (name && !/^[a-z0-9][\w.:/@[\]-]{0,199}$/i.test(name)) throw new UserError(`"${name}" is not a model name. Give ${MODEL_CHOICES.join(', ')} or a full model name.`);
    this.store.setMeta(CHATS_MODEL_KEY, name === DEFAULT_MODEL ? '' : name);
    const info = this.chats();
    this.publish({ type: 'chats', chats: info });
    return info;
  }

  /** A colour a later version may not know reads as none, as for a project's (readColours). */
  private chatsColour(): ChatsInfo['colour'] {
    const raw = this.store.getMeta(CHATS_COLOUR_KEY);
    return isNameColour(raw) ? raw : null;
  }

  /** The chats' name colour from the Chats ⚙ (issue #222); only palette colours, as for a project's (#83). */
  setChatsColour(colour: unknown): ChatsInfo {
    let parsed: ChatsInfo['colour'];
    try {
      parsed = parseNameColour(colour);
    } catch (e) {
      throw new UserError((e as Error).message);
    }
    this.store.setMeta(CHATS_COLOUR_KEY, parsed ?? 'none');
    const info = this.chats();
    this.publish({ type: 'chats', chats: info });
    return info;
  }

  /** Whether these chats settings take a pattern out of the list, which only the open page may do (issue #107). */
  chatsLoosen(body: Record<string, unknown>): boolean {
    return loosensGate({ sensitive: this.chatsSensitive() } as ProjectConfig, { sensitive: body.sensitive });
  }

  /** The chats' sensitive list from Settings; new and resumed chats get it. */
  updateChats(body: Record<string, unknown>): ChatsInfo {
    const sent = (typeof body.sensitive === 'object' && body.sensitive !== null ? body.sensitive : {}) as Record<string, unknown>;
    const list = (key: 'commandPatterns' | 'pathPatterns' | 'mcpTools', had: string[]) => {
      const v = sent[key] ?? had;
      if (!Array.isArray(v) || !v.every((p) => typeof p === 'string')) throw new UserError(`sensitive.${key} must be a list of patterns.`);
      return [...new Set(v.map((p) => p.trim()).filter(Boolean))];
    };
    const had = this.chatsSensitive();
    const sensitive = { commandPatterns: list('commandPatterns', had.commandPatterns), pathPatterns: list('pathPatterns', had.pathPatterns), mcpTools: list('mcpTools', had.mcpTools) };
    try {
      validateSensitive(sensitive);
    } catch (e) {
      throw new UserError((e as Error).message);
    }
    this.store.setMeta(CHATS_SENSITIVE_KEY, JSON.stringify(sensitive));
    const info = this.chats();
    this.publish({ type: 'chats', chats: info });
    return info;
  }

  /**
   * What a chat runs with, as a local project in its own folder: no workflow, grant or board; its own account
   * (issue #119; null: the computer's own login), kept on resume, or the one chosen for chats (issue #283) when
   * none is given or the chat's has been removed since; the config's chats patterns and the chats list from
   * Settings (Ledung adds the global ones, as for a project).
   */
  private chatConfig(workDir: string, own?: string | null): LocalProjectConfig {
    const account = own === undefined || (own !== null && !this.accounts.get(own)) ? this.accountChoices().chats : own;
    return this.chatConfigOn(workDir, account);
  }

  private chatConfigOn(workDir: string, account: string | null): LocalProjectConfig {
    const own = this.chatsSensitive();
    const seeds = this.config.chats.sensitive;
    return {
      name: CHATS, runner: 'local', path: workDir, workflow: { use: false }, permissionMode: this.config.chats.permissionMode,
      ...(account ? { account } : {}),
      sensitive: {
        commandPatterns: [...seeds.commandPatterns, ...own.commandPatterns],
        pathPatterns: [...seeds.pathPatterns, ...own.pathPatterns],
        mcpTools: [...seeds.mcpTools, ...own.mcpTools],
      },
    } as LocalProjectConfig;
  }

  /**
   * A chat's folder as a real path: any folder the page's folder browser may show (Martin, question #293),
   * relative ones from the chats' default folder, never inside a locked project (issue #109). Checked on
   * start and on every resume, so a link changed or a project locked since can't move it.
   */
  private chatFolder(wanted: string | undefined): string {
    const given = path.resolve(this.chats().folder, wanted?.trim() || '.');
    let real: string;
    this.answering(given);
    try {
      real = folderFs.realpathSync(given);
    } catch {
      throw new UserError(`The folder ${given} does not exist.`);
    }
    if (!folderFs.statSync(real).isDirectory()) throw new UserError(`${given} is not a folder.`);
    if (!isInside(real, this.allowedFolders())) {
      throw new UserError(`${given} is outside the folders Ledung may use; a chat can start in any folder the folder browser shows (${defaultRoots(this.config.browseRoots).join(', ')}).`);
    }
    for (const p of this.projectStore.list()) {
      if (!isLocked(p.config)) continue;
      const hit = overlapProblem(real, p.config.name, projectFolders(p.config));
      if (hit) throw new UserError(hit);
    }
    return real;
  }

  /**
   * Starts a chat (issue #211): a session with no project, manager or workflow, in a folder of the user's
   * choosing; its questions and prompts go to the user. Defaults (Martin 18:19, question #297): Auto, the
   * computer's own login, Claude Code's own model, the full profile; Remote Control is for managers only.
   * The account is New chat's choice (issue #119): a name, or "default" for the computer's own login; left
   * out, the one chosen for chats in Settings. The model likewise (issue #868).
   */
  /** `provider` 'codex': a chat on Codex (issue #612); left out, Claude Code. */
  async startChat(opts: { folder?: string; model?: string; effort?: unknown; profile?: string; permissionMode?: PermissionMode; account?: unknown; text?: string; provider?: ProviderId } = {}): Promise<SessionInfo> {
    if (opts.permissionMode !== undefined && !PERMISSION_MODES.includes(opts.permissionMode)) throw new UserError(`Unknown permission mode "${opts.permissionMode}".`);
    const agent = opts.provider ?? DEFAULT_AGENT;
    if (!agentById(agent)) throw new UserError(unknownAgent(agent));
    const claude = isDefaultAgent(agent);
    const name = agentName(agent);
    // Tried as a project's worker only (issue #844).
    if (acpAgent(agent)) throw new UserError(`A chat can't run on ${name} yet: it runs a project's sessions.`);
    // What a Codex session can't take, refused before anything is made, as a project's Codex session is (start).
    if (!claude && opts.model && (MODEL_CHOICES as readonly string[]).includes(opts.model)) throw new UserError(`"${opts.model}" is a Claude model; a ${name} chat takes one of ${name}'s models, or none for ${name}'s default.`);
    if (!agentCan(agent).permissionModes && opts.permissionMode && opts.permissionMode !== 'default') throw new UserError(`A ${name} chat has no permission modes: every command and file change it makes is asked.`);
    if (!claude && opts.account !== undefined && opts.account !== null && opts.account !== '' && opts.account !== DEFAULT_ACCOUNT) throw new UserError(`A ${name} chat signs in with the ${name} account, not a Claude one.`);
    const effort = chosenEffort(opts.effort);
    // A Claude account is Claude Code's: a Codex chat signs in with the computer's Codex account.
    const account = claude ? this.chatAccount(opts.account) : null;
    // Settings' model for chats is a Claude model: a chat on another agent never gets it (issue #868).
    const model = claude ? this.chatModel(opts.model) : opts.model?.trim() || null;
    const workDir = this.chatFolder(opts.folder);
    let profile: string;
    try {
      // The full profile unless one is chosen: the config's defaults are for project sessions.
      profile = chooseProfile(opts.profile, 'session', undefined, {}, this.profilesFor(this.chatConfigOn(workDir, account)).profiles);
    } catch (e) {
      throw new UserError((e as Error).message);
    }
    const project = this.chatConfigOn(workDir, account);
    if (project.account) {
      try {
        this.accounts.envFor(project.account);
      } catch (e) {
        throw new UserError((e as Error).message);
      }
    }
    const info = this.store.createSession({
      id: randomUUID(), project: CHATS, runner: 'local', role: 'session', title: 'New chat', parentId: null,
      // A Codex chat has no permission modes: every command and file change is asked (as a Codex session's, #579).
      permissionMode: agentCan(agent).permissionModes ? opts.permissionMode ?? project.permissionMode ?? 'auto' : 'default', requestedModel: model, requestedEffort: effort, profile, workDir,
      ...(claude ? {} : { provider: agent }),
    });
    if (project.account) this.store.updateSession(info.id, { account: project.account });
    // Picked in New chat, the computer's own login included: it keeps it when Settings' account for chats changes (#395).
    if (opts.account !== undefined && claude) this.store.updateSession(info.id, { accountChosen: true });
    this.publish({ type: 'session', session: info });
    const session = new Session({ info, ...this.sessionOptions(project, info) });
    this.noteLaunch(project, info);
    this.live.set(info.id, session);
    let textHeld = false;
    const now = await this.admitted(info.id, async () => {
      if (this.store.getSession(info.id)?.status === 'ended') return;
      await session.start();
      if (!textHeld && opts.text?.trim() && this.store.getSession(info.id)?.status !== 'ended') session.send(opts.text);
    });
    // Waiting for memory: the chat's first message is held at once, as for a session (finding 3).
    if (!now && opts.text?.trim()) {
      session.send(opts.text);
      textHeld = true;
    }
    return session.info;
  }

  /** New chat's account (issue #119): a known one by name, "default" or "" for the computer's own login, left out for Settings' choice. */
  private chatAccount(wanted: unknown): string | null {
    if (wanted === undefined || wanted === null) return this.accountChoices().chats;
    if (typeof wanted !== 'string') throw new UserError('An account is chosen by its name.');
    const name = wanted.trim();
    if (!name || name === DEFAULT_ACCOUNT) return null;
    if (!this.accounts.get(name)) throw new UserError(`There is no account named "${name}".`);
    return name;
  }

  /** New chat's model (issue #868): the one given, "default" for Claude Code's own (null), left out or empty for Settings' choice. */
  private chatModel(wanted: string | undefined): string | null {
    const name = wanted?.trim();
    if (name) return name === DEFAULT_MODEL ? null : name;
    return this.chats().model;
  }

  private runnerFor(project: ProjectConfig, info: SessionInfo): Runner {
    return project.runner === 'local' ? new LocalRunner(project, info.workDir, this.config.claudeExecutable) : new DockerRunner(project, info.id, info.workDir);
  }

  /**
   * The session's own folder as start_session asks for it: checked against the project folder and its
   * extra folders, as a real path; null for the project folder (decision of 2026-10-14). Only local
   * projects: a container's folders would need their own checks inside the container.
   */
  private workFolder(project: ProjectConfig, wanted: string | undefined, runWorktree = false): string | null {
    if (wanted === undefined || !wanted.trim()) return null;
    // A container session may work in its run's worktree, and only there (workflow part 3f): Ledung made it inside the
    // project folder, so it is checked by its form; the runner checks it is there before every start.
    if (project.runner !== 'local' && runWorktree && path.posix.relative(project.pathInContainer, wanted).match(/^\.ledung\/worktrees\/run-\d+$/)) return wanted;
    if (project.runner !== 'local') throw new UserError(`A working folder (cwd) is not available for container projects such as "${project.name}"; the session runs in the project folder.`);
    let folder: string | null;
    try {
      folder = resolveWorkFolder(project.path, project.extraFolders ?? [], wanted);
    } catch (e) {
      throw e instanceof WorkFolderError ? new UserError(e.message) : e;
    }
    // A project folder above a locked project's folder: the locked folder itself is not its to work in (issue #109).
    for (const other of this.projectStore.list()) {
      if (folder === null || other.config.name === project.name || !isLocked(other.config)) continue;
      const hit = overlapProblem(folder, other.config.name, projectFolders(other.config));
      if (hit) throw new UserError(hit);
    }
    return folder;
  }

  /**
   * A session's folder on a new start or resume: checked again, so a folder no longer under the project's
   * extra folders (or a link changed since) can't be used. A reattached session already runs where it runs.
   */
  private checkWorkDir(project: ProjectConfig, info: SessionInfo): void {
    if (!info.workDir) return;
    // A run's session in its worktree, in a container too (review of 3f: its resume was refused).
    const again = info.project === CHATS ? this.chatFolder(info.workDir) : this.workFolder(project, info.workDir, !!info.runBlock);
    if (again === null || path.relative(again, info.workDir) !== '') {
      throw new UserError(`The session's folder ${info.workDir} no longer leads to the same folder; start a new session.`);
    }
  }

  /** Starts a session, or a manager (role), optionally under a manager (parentId). */
  async start(
    projectName: string,
    firstMessage?: string,
    opts: {
      role?: SessionRole; parentId?: string; title?: string; permissionMode?: PermissionMode; model?: string; profile?: string; cwd?: string; here?: TypedOn; before?: string;
      /** One of Claude Code's effort levels (issue #202); an unknown one is refused before anything starts. */
      effort?: string;
      /** A block's session (workflow part 3b): the run and block it serves, and the heading of its task in place of the manager's. */
      runBlock?: RunBlock; intro?: string;
      /** `cwd` is its run's worktree (part 3f): allowed in a container project too. */
      runWorktree?: boolean;
      /** The agent it runs (issue #579); left out: Claude Code. Codex is refused where it can't run before anything starts. */
      provider?: ProviderId;
      /** A manager in place of this one, whose conversation Claude Code no longer has (#810; checked by newManager). */
      replacing?: string;
    } = {},
  ): Promise<SessionInfo> {
    const project = this.project(projectName);
    // A worker started without an agent runs on the project's (issue #598); a manager always on Claude Code, and a
    // workflow block's session on the agent the run gives it, its block's or the project's (#751).
    const projectAgent = opts.role !== 'manager' && !opts.runBlock ? project.agent : undefined;
    if (projectAgent !== undefined && !(PROVIDER_IDS as readonly string[]).includes(projectAgent)) throw new UserError(`The project "${project.name}" runs its workers on "${projectAgent}", an agent this Ledung doesn't know; change it in the Ledung Helper (set_project_basics agent).`);
    const provider = opts.provider ?? (projectAgent as ProviderId | undefined) ?? DEFAULT_AGENT;
    if (!agentById(provider)) throw new UserError(unknownAgent(provider));
    const can = agentCan(provider);
    const agent = agentName(provider);
    // A refusal below for a session the project made Codex says so (code review minor 2).
    const why = opts.provider === undefined && projectAgent !== undefined && !isDefaultAgent(provider) ? ` (The project "${project.name}" runs its workers on ${agentName(provider)}; give provider "claude" for a Claude Code session.)` : '';
    // What a Codex session can't be in v1 (research for #56 §3.3) is refused here, with nothing made; the rest (Codex
    // switched off, not found, not signed in) is the session's own start, which says so in its chat.
    // A manager may run on Codex (#606). The Ledung Helper is not started here (its own start makes it, on Claude Code);
    // a Codex Helper is refused in the session's start (codexPreflight).
    if (opts.role === 'manager' && !can.managers) throw new UserError(`${agent} can't be a manager yet. It can run a manager's sessions.`);
    if (!can.docker && project.runner === 'docker') throw new UserError(`${agent} sessions do not run in a container project yet.${why}`);
    // Claude Code's model names and permission modes are its own (issue #580). A profile is taken: a Codex session gets
    // its MCP servers, each tool asked (issue #610).
    if (!isDefaultAgent(provider) && opts.model && (MODEL_CHOICES as readonly string[]).includes(opts.model)) throw new UserError(`"${opts.model}" is a Claude model; a ${agent} session takes one of ${agent}'s models, or none for ${agent}'s default.${why}`);
    if (!can.permissionModes && opts.permissionMode && opts.permissionMode !== 'default') throw new UserError(`A ${agent} session has no permission modes: every command and file change it makes is asked.${why}`);
    const effort = chosenEffort(opts.effort);
    // Managers work in the project folder, so the project keeps one place for its manager.
    if (opts.cwd !== undefined && opts.role === 'manager') throw new UserError('A manager always works in the project folder.');
    const workDir = this.workFolder(project, opts.cwd, opts.runWorktree === true);
    if (project.account) {
      try {
        this.accounts.envFor(project.account);
      } catch (e) {
        throw new UserError((e as Error).message);
      }
    }
    const role = opts.role ?? 'session';
    let profile: string;
    const profiles = this.profilesFor(project);
    try {
      profile = chooseProfile(opts.profile, role, project.profiles, profiles.defaults, profiles.profiles);
    } catch (e) {
      throw new UserError(withWarning((e as Error).message, profiles));
    }
    // A manager that never got going is replaced; a name the user gave it carries over (issue #223).
    let managerName: string | undefined;
    let existing: SessionInfo | undefined;
    if (role === 'manager') {
      const current = this.projectStore.get(project.name)?.managerId;
      existing = current ? this.store.getSession(current) : undefined;
      if (existing && conversationId(existing) && opts.replacing !== existing.id) {
        throw new UserError(`The project "${project.name}" already has a manager. Open it, or write to it to start it again.`);
      }
      managerName = existing?.title;
    }
    const info = this.store.createSession({
      id: randomUUID(), project: project.name, runner: project.runner, role,
      title: opts.title?.trim() || managerName || (role === 'manager' ? `Manager: ${project.name}` : 'New session'),
      parentId: opts.parentId ?? null,
      // An agent without permission modes asks everything, whatever its project's mode (as a chat's; issue #859).
      permissionMode: can.permissionModes ? opts.permissionMode ?? project.permissionMode ?? 'default' : 'default',
      requestedModel: opts.model?.trim() || null, requestedEffort: effort, profile, workDir, provider,
    });
    if (project.account) this.store.updateSession(info.id, { account: project.account });
    if (opts.runBlock) this.store.updateSession(info.id, { runBlock: opts.runBlock });
    this.publish({ type: 'session', session: this.store.getSession(info.id)! });
    if (role === 'manager') {
      this.projectStore.setManager(project.name, info.id);
      this.publishProjects();
      // The one it replaced never got going (issue #514): out of the sidebar by itself once ended (issue #515).
      if (existing && this.store.getSession(existing.id)?.status === 'ended') {
        if (opts.replacing === existing.id) {
          this.carryOver(existing.id, info.id);
          // Marked (code review, finding 2): nothing resumes it again, and what is sent to it is pointed at the new one.
          this.store.updateSession(existing.id, { replacedBy: info.id });
          this.publish({ type: 'session', session: this.store.getSession(existing.id)! });
        }
        // What waited for it goes to the new one (issue #514): start_manager's message to a manager that ended at once.
        this.store.moveInbox(existing.id, info.id);
        if (!existing.archivedAt) this.archive(existing.id, 'Ledung (a new manager replaced it)');
      }
    }
    const session = new Session({ info, ...this.sessionOptions(project, info) });
    this.noteLaunch(project, info);
    this.live.set(info.id, session);
    // The person's first message, when the session has to wait for memory, is held at once: before anything typed
    // while it waits, and naming it (acceptance test, finding 3).
    let firstHeld = false;
    const begin = async () => {
      if (this.store.getSession(info.id)?.status === 'ended') return;
      await session.start();
      if (!firstHeld) this.deliverFirst(session, info.id, firstMessage, opts);
    };
    if (!(await this.admitted(info.id, begin, { text: firstMessage, parentId: opts.parentId })) && firstMessage?.trim() && !opts.parentId) {
      session.send(firstMessage, opts.here ?? false);
      firstHeld = true;
    }
    return session.info;
  }

  /**
   * A new session starts at once, or under a memory limit waits in the resource line until it fits (resource limits,
   * point 9): then the caller gets it back still "starting", and it starts when there is room. True: started.
   */
  private async admitted(id: string, begin: () => Promise<void>, first?: { text?: string; parentId?: string }): Promise<boolean> {
    const session = this.live.get(id);
    let started: Promise<void> = Promise.resolve();
    const now = this.book.admitSession(id, () => {
      this.forgetWaiter(id);
      if (session) session.waitingToStart = false;
      started = begin().then(() => session?.deliver());
      started.catch((e: Error) => console.error(`Starting session ${id}: ${e.message}`));
    });
    if (!now) {
      // While it waits, the person's messages are held for its start (acceptance test, finding 3), and it is kept on
      // record so a restart of Ledung can say why it never ran and give its manager the task back (finding 12).
      if (session) session.waitingToStart = true;
      this.keepWaiter(id, first);
      this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text: 'Waiting for memory before starting: see the line under the Machine bars. Messages you send now go in once it starts.' }) });
      return false;
    }
    await started;
    return true;
  }

  private waitersOnRecord(): { id: string; text?: string; parentId?: string }[] {
    try {
      const v = JSON.parse(this.store.getMeta(WAITERS_KEY) ?? '[]');
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }

  private keepWaiter(id: string, first?: { text?: string; parentId?: string }): void {
    this.store.setMeta(WAITERS_KEY, JSON.stringify([...this.waitersOnRecord().filter((w) => w.id !== id), { id, text: first?.text?.slice(0, 20000), parentId: first?.parentId }]));
  }

  private forgetWaiter(id: string): void {
    const list = this.waitersOnRecord();
    if (list.some((w) => w.id === id)) this.store.setMeta(WAITERS_KEY, JSON.stringify(list.filter((w) => w.id !== id)));
  }

  /**
   * After a restart of Ledung: sessions that were still waiting for memory never ran, so they can't be resumed. Their
   * end reason says so, and a manager that started one gets its task back to start it again (finding 12).
   */
  settleWaitersAfterRestart(): void {
    for (const w of this.waitersOnRecord()) {
      const info = this.store.getSession(w.id);
      if (!info || conversationId(info)) continue;
      this.store.updateSession(w.id, { status: 'ended', endReason: 'It was waiting for memory to start when Ledung restarted, so it never ran. Start a new one.' });
      if (w.parentId && this.store.getSession(w.parentId)) {
        this.store.addInbox(w.parentId, 'ledung', `Your session "${info.title}" (${w.id}) was still waiting for memory to start when Ledung restarted, so it never ran. Start it again if it is still needed.${w.text ? ` Its task was:\n\n${w.text}` : ''}`);
        void this.resumeIfEnded(w.parentId).then(() => this.live.get(w.parentId!)?.deliver(), () => {});
      }
    }
    this.store.setMeta(WAITERS_KEY, '[]');
  }

  /** The first message of a new session (start), once it runs. */
  private deliverFirst(session: Session, id: string, firstMessage: string | undefined, opts: { parentId?: string; title?: string; before?: string; intro?: string; here?: TypedOn }): void {
    const info = { id };
    if (firstMessage?.trim() && this.store.getSession(info.id)?.status !== 'ended') {
      if (opts.parentId) {
        // From a manager: delivered as context, so it never passes for the user's words (step 4).
        // Only while it is still "New session": a name the user gave it during start-up stays (#223, review of PR #224).
        if (!opts.title && this.store.getSession(info.id)?.title === 'New session') this.store.updateSession(info.id, { title: firstMessage.replace(/\s+/g, ' ').trim().slice(0, 80) });
        const manager = this.store.getSession(opts.parentId);
        // An order's words come first, before anything of the manager's (issue #105).
        this.store.addInbox(info.id, `manager:${opts.parentId}`, `${opts.before ? `${opts.before}

` : ''}${opts.intro ?? `Your task, from your manager "${manager?.title ?? 'manager'}":`}

${firstMessage}`);
        session.deliver();
      } else {
        session.send(firstMessage, opts.here ?? false);
      }
    }
  }

  /**
   * Starts an ended session again from its Claude Code session id. History stays on the same Ledung
   * session. One resume at a time per session: a second call gets the one under way.
   */
  resume(id: string, opts: { account?: string | null; fresh?: boolean } = {}): Promise<SessionInfo> {
    const under = this.resuming.get(id);
    if (under) return under;
    const resuming = this.startResumed(id, opts).then(
      (after) => { this.noteFolderWait(id, after.status === 'ended' ? after.endReason : null); return after; },
      (e) => { this.noteFolderWait(id, (e as Error).message); throw e; },
    ).finally(() => this.resuming.delete(id));
    this.resuming.set(id, resuming);
    return resuming;
  }

  /** After a resume: one that failed with its folder held waits for the folder (issue #840). `failed`: why, or null when it runs. */
  private noteFolderWait(id: string, failed: string | null): void {
    const info = this.store.getSession(id);
    const project = info && this.configOrNull(info);
    // Only what a later try can bring back: not one refused for good, whatever its folder does.
    const can = !!info && !!conversationId(info) && !info.replacedBy && !this.managerGone(info);
    const waits = failed !== null && !this.closing && can && !!project && this.folderHeld(info, project);
    if (waits) {
      // Refused before it could end by itself: it must not look as if it were starting.
      if (info.status === 'starting') {
        this.store.updateSession(id, { status: 'ended', endedAt: Date.now(), endReason: failed });
        this.publish({ type: 'session', session: this.store.getSession(id)! });
      }
      if (this.waitForFolder.has(id)) return;
      this.waitForFolder.add(id);
      this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text: 'Ledung resumes this session by itself when its folder answers again.' }) });
    } else if (!this.waitForFolder.delete(id)) return;
    this.keepManagersToResume();
  }

  /** Whether a folder the session's start reads doesn't answer now: its own, or the workflow's its project follows. */
  private folderHeld(info: SessionInfo, project: ProjectConfig): boolean {
    const chosen = chosenWorkflow(workflowsOf(this.config), project);
    const workflow = projectWorkflow(chosen, project) ? chosen : undefined;
    return (project.runner === 'local' && heldAt(info.workDir ?? project.path)) || (!!workflow && heldAt(workflow.folder));
  }

  /** Managers waiting for their folder, or not yet resumed at start, come back at the next start too (#391, issue #840). */
  private keepManagersToResume(): void {
    // shutdown() has written those running when it stopped them; a resume that ends after that must not replace them.
    if (this.closing) return;
    this.store.setMeta(MANAGERS_AT_STOP_KEY, JSON.stringify([...new Set([...this.managersComingBack, ...this.managersWaiting()])]));
  }

  private managersWaiting(): string[] {
    return [...this.waitForFolder].filter((id) => this.store.getSession(id)?.role === 'manager');
  }

  /** Resumes the sessions whose folder answers again, one after another, with what waited for them. */
  private async resumeWaiting(): Promise<void> {
    for (const id of [...this.waitForFolder]) {
      const info = this.store.getSession(id);
      const project = info && this.configOrNull(info);
      if (info && project && this.folderHeld(info, project)) continue;
      if (this.closing || !this.waitForFolder.delete(id)) continue;
      this.keepManagersToResume();
      if (!info || !project || info.archivedAt || info.replacedBy) continue;
      await this.resumeIfEnded(id).catch((e) => console.error(`Resuming ${id} when its folder answered again: ${(e as Error).message}`));
    }
  }

  private async startResumed(id: string, opts: { account?: string | null; fresh?: boolean } = {}): Promise<SessionInfo> {
    const info = this.store.getSession(id);
    if (!info) throw new UserError('No such session.');
    if (this.live.has(id) && info.status !== 'ended') throw new UserError('The session is still running.');
    // fresh: a new conversation in the same session, for the Helper whose conversation is gone (#716).
    if (!opts.fresh && !conversationId(info)) throw new UserError(this.endedEarly(info));
    // A manager whose conversation is gone is not tried again (#810 acceptance round 1, point 2): each try would fail the
    // same way. An account switch's own resume still is: the conversation may be in the other account's folder.
    if (opts.account === undefined && this.managerGone(info)) throw new UserError(MANAGER_GONE_WAITS);
    // One a new manager replaced for that reason is never tried again, an account switch's resume included (code review).
    if (info.replacedBy) throw new UserError(this.replacedWords(info));
    // An account switch's own (issue #395); a chat keeps the account it started with, unless it waits to switch:
    // then it takes the new one now. A project's sessions get the project's account in any case.
    const pending = info.accountSwitch && !info.accountSwitch.failed ? info.accountSwitch.to : undefined;
    const account = opts.account !== undefined ? opts.account : info.project === CHATS ? pending : undefined;
    const project = account === undefined ? this.configOf(info) : onAccount(this.configOf(info), account);
    // In the folder it started in: Claude Code finds a conversation by its working folder.
    this.checkWorkDir(project, info);
    // A stopped session's host stays on its pipe for a moment after Claude Code exits; a new host must
    // not start (nor Ledung connect to the old one) until it is gone. Found when a message came 1 s
    // after a stop (idle stop live test). A host listens where its record says (Fluffy-Fluffy-and-Bouncy/Project-Ledung#502),
    // one started before that at the name made from the session's id.
    // The old name only for a host from before, or one whose record is already gone.
    const own = hostRecordOf(id);
    for (const pipe of new Set(own?.proof ? [own.pipe] : [own?.pipe ?? pipePath(id), pipePath(id)])) {
      for (let i = 0; i < 50 && (await hostReachable(pipe, 300)); i++) await new Promise((r) => setTimeout(r, 100));
    }
    const { update, events } = resumedState(info);
    for (const text of events) this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text }) });
    this.store.updateSession(id, update);
    const options = this.sessionOptions(project, info);
    this.store.updateSession(id, { account: project.account ?? null });
    const session = new Session({ info: this.store.getSession(id)!, ...options, resume: opts.fresh ? undefined : conversationId(info) ?? undefined });
    this.noteLaunch(project, info);
    this.live.set(id, session);
    this.publish({ type: 'session', session: session.info });
    await session.start();
    // On the account it waited to switch to (issue #395): the switch is done, and its chat says so.
    const now = this.store.getSession(id)!;
    if (now.accountSwitch && now.status !== 'ended' && (now.account ?? null) === now.accountSwitch.to) {
      this.setSwitch(id, null);
      this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text: `Now on ${accountLabel(now.account)}.` }) });
    }
    // Hand over what waited for it (answers, messages). Claude Code no longer sends the empty result
    // on resume that used to trigger this (spike finding 7; idle stop live test).
    session.deliver();
    return session.info;
  }

  /**
   * Why a session that ended before Claude Code gave it a session id can't be resumed (issue #514), in place of "never
   * got far enough": an account not signed in by name, with the sign-in step, else its end reason. start_manager's answer
   * carries it. A manager is started afresh by the next start of its project's manager, which gets what waited for it.
   */
  private endedEarly(info: SessionInfo): string {
    const reason = info.endReason?.trim() || 'no reason was given.';
    const account = accountLabel(this.signInRefused.get(info.id) ?? null);
    const why = this.signInRefused.has(info.id)
      ? `${account.charAt(0).toUpperCase()}${account.slice(1)} is not signed in here. Sign it in under Settings → Claude & usage → Accounts, or give the project an account that is signed in. (${reason})`
      : `it ended with: ${reason}`;
    const next = info.role === 'manager' && info.project !== CHATS && info.project !== HELPER
      ? ` Once that is fixed, start_manager for "${info.project}" starts a fresh manager, which gets what waits for this one.`
      : '';
    return `It ended before it got going, so there is nothing to resume: ${why}${next}`;
  }

  /**
   * Takes an ended session out of the sidebar; nothing about it is deleted. Simon may archive any ended
   * session, a manager only its own (checked in Management). A project's current manager is never archived; an
   * ended one it no longer uses, which a newer manager replaced, is (issue #515).
   */
  archive(id: string, by = this.config.userName): SessionInfo {
    const info = this.store.getSession(id);
    if (!info) throw new UserError('No such session.');
    if (info.role === 'manager' && !this.replacedManager(info)) throw new UserError("A project's current manager can't be archived.");
    if (info.status !== 'ended') throw new UserError('Only an ended session can be archived. Stop it first.');
    if (info.archivedAt) return info;
    this.setArchived(id, Date.now(), `Archived by ${by}.`);
    // Its refused calls are no longer needed (issue #548): an open question about one closes, kept in history.
    closeRefusalQuestions(this.store, this.publish, id, 'No longer needed: the session was archived.');
    // Its secrets for this session go with it, but those kept until removed (issue #468).
    void this.secrets?.endSession(id).catch((e) => console.error(`Secrets of ${id}: ${(e as Error).message}`));
    return this.store.getSession(id)!;
  }

  /**
   * A manager its project no longer uses (issue #515): the project names another as its manager. One whose project
   * Ledung no longer knows stays as it was, unarchivable, since nothing says it was replaced.
   */
  private replacedManager(info: SessionInfo): boolean {
    const current = this.projectStore.get(info.project)?.managerId;
    return info.role === 'manager' && !!current && current !== info.id;
  }

  unarchive(id: string, by = this.config.userName): SessionInfo {
    const info = this.store.getSession(id);
    if (!info) throw new UserError('No such session.');
    if (info.archivedAt) this.setArchived(id, null, `Unarchived by ${by}.`);
    return this.store.getSession(id)!;
  }

  private setArchived(id: string, at: number | null, event: string): void {
    this.store.updateSession(id, { archivedAt: at });
    this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text: event }) });
    this.publish({ type: 'session', session: this.live.get(id)?.info ?? this.store.getSession(id)! });
  }

  /**
   * A file from the session's folder (its project folder, or its own), read-only (the page's file viewer). The
   * Files pane (issue #225) names which of its folders with `folder`; left out, links resolve as in the chat.
   * A container project's is read in its container (issue #122).
   */
  async readFile(sessionId: string, link: string, folder?: PaneFolderKey): Promise<ProjectFile> {
    if (folder === 'session') await this.readFolderCalls(sessionId);
    const { project, root } = this.paneRoot(sessionId, folder);
    if (project.runner === 'docker') return this.fromContainer(() => readContainerText(this.containerAccess(project), root, link));
    return this.readFrom(sessionId, link, readProjectFile, folder, true);
  }

  /**
   * A PNG or JPEG from the session's project folder, read-only, for the file viewer; from its container for a
   * container project. A copy Ledung kept for a question ("container:..." or "kept:...", issue #306) is read from the copies.
   */
  async readImage(sessionId: string, link: string, folder?: PaneFolderKey): Promise<ProjectImage> {
    if (link.startsWith(LINKED_FILE_PREFIX)) {
      const copy = this.readLinkedCopy(sessionId, link, ['png', 'jpeg']);
      return { path: copy.path, type: copy.kind === 'png' ? 'image/png' : 'image/jpeg', bytes: copy.bytes };
    }
    if (isCopyRef(link)) {
      // Only Ledung writes copies, for questions: a question's GIF or WebP is shown as it came (issue #552).
      const copy = this.readContainerCopy(sessionId, link, QUESTION_IMAGE_KINDS);
      const type = copy.kind === 'webp' ? 'image/webp' : copy.kind === 'gif' ? 'image/gif' : copy.kind === 'png' ? 'image/png' : 'image/jpeg';
      return { path: copy.path, type, bytes: copy.bytes };
    }
    if (folder === 'session') await this.readFolderCalls(sessionId);
    const { project, root } = this.paneRoot(sessionId, folder);
    if (project.runner === 'docker') return this.fromContainer(() => readContainerImage(this.containerAccess(project), root, link));
    return this.readImageHere(sessionId, link, folder, false, true);
  }

  /** `motion`: a GIF or WebP too, for a question's shot (issue #552); the file viewer stays PNG and JPEG. */
  private readImageHere(sessionId: string, link: string, folder?: PaneFolderKey, motion = false, viewer = false): ProjectImage {
    return this.readFrom(sessionId, link, (root, l) => readProjectImage(root, l, motion), folder, viewer);
  }

  /**
   * A video (MP4, M4V, MOV, WebM or OGV) from the session's folder for the page's player (issue #520): the file viewer's rules (readFrom), only
   * opened here; the server streams it in parts. Not from a container project yet: its files are read in the container.
   */
  openVideo(sessionId: string, link: string, folder?: PaneFolderKey): ProjectVideo {
    const { project } = this.paneRoot(sessionId, folder);
    if (project.runner === 'docker') throw new UserError("Playing video from a container project's files is not available yet.");
    return this.readFrom(sessionId, link, openProjectVideo, folder, true);
  }

  /**
   * An HTML page from the session's folder for the file viewer's sandboxed frame (issue #683): the file viewer's rules
   * (readFrom), served only with the page's own headers. Not from a container project yet, as video isn't.
   */
  readPage(sessionId: string, link: string, folder?: PaneFolderKey): { path: string; bytes: Buffer } {
    const { project } = this.paneRoot(sessionId, folder);
    if (project.runner === 'docker') throw new UserError("Showing an HTML page from a container project's files is not available yet.");
    return this.readFrom(sessionId, link, readProjectPage, folder, true);
  }

  /**
   * An audio file (WAV, MP3, Ogg, Opus, FLAC, M4A or AAC) from the session's folder for the page's player (issue #569),
   * by openVideo's rules: the file viewer's, only opened here, streamed by the server, not from a container project yet.
   */
  openAudio(sessionId: string, link: string, folder?: PaneFolderKey): ProjectAudio {
    const { project } = this.paneRoot(sessionId, folder);
    if (project.runner === 'docker') throw new UserError("Playing audio from a container project's files is not available yet.");
    return this.readFrom(sessionId, link, openProjectAudio, folder, true);
  }

  /**
   * A 3D model file (STL, 3MF, OBJ, GLB or glTF, or a .gltf's buffer) from the session's folder for the page's 3D viewer
   * (issue #545), by the image viewer's rules, from its container for a container project.
   */
  async readModel(sessionId: string, link: string, folder?: PaneFolderKey): Promise<ProjectModel> {
    if (folder === 'session') await this.readFolderCalls(sessionId);
    const { project, root } = this.paneRoot(sessionId, folder);
    const model = project.runner === 'docker'
      ? await this.fromContainer(() => readContainerModel(this.containerAccess(project), root, link))
      : this.readFrom(sessionId, link, readProjectModel, folder, true);
    return model;
  }

  /** A PDF from the session's folder for the page's viewer (issue #913), by readModel's rules. */
  async readPdf(sessionId: string, link: string, folder?: PaneFolderKey): Promise<{ path: string; bytes: Buffer }> {
    if (folder === 'session') await this.readFolderCalls(sessionId);
    const { project, root } = this.paneRoot(sessionId, folder);
    if (project.runner === 'docker') return this.fromContainer(() => readContainerPdf(this.containerAccess(project), root, link));
    return this.readFrom(sessionId, link, readProjectPdf, folder, true);
  }

  // --- A container project's files (issue #122) --------------------------------------------------------

  /** How a container project's files are read; tests put a fake in its place. */
  containerExecFor: (project: DockerProjectConfig) => ContainerExec = (project) => new DockerRunner(project, 'files').fileExec();
  /** Where the copies of container files for questions are kept. */
  containerCopiesDir = (): string => path.join(userDataDir(), 'container-files');
  /** Where copies of files from linked computers are kept (issue #158); tests move it. */
  linkedFilesDir = (): string => path.join(userDataDir(), 'linked-files');
  /** Where snapshots of files streamed to linked computers wait to be fetched (issue #159); tests move it. */
  linkedOutboxDir = (): string => path.join(userDataDir(), 'linked-outbox');

  // --- Files between managers on linked computers (issue #158) ----------------------------------------

  /** A copy a manager on a linked computer sent this session, by its handle: only the manager it was sent to. */
  private readLinkedCopy(sessionId: string, handle: string, kinds: readonly AttachmentKind[]): { path: string; kind: AttachmentKind; bytes: Buffer } {
    try {
      return this.linkedFiles.read(sessionId, handle, kinds);
    } catch (e) {
      throw e instanceof FileError ? new UserError(e.message) : e;
    }
  }

  /**
   * save_linked_file (issue #160): the copy `handle` names, which a linked computer sent `managerId`, written into the
   * worktree `sessionId` works in now. Management checked the session is the manager's own and neither project is
   * locked; here, in the refine notes' order: the copy (its own, delivered, not pruned, bytes unchanged), the folder
   * (a container's is inside the container: not yet), then the path and the write (src/sessions/save-file.ts).
   */
  saveLinkedFile(managerId: string, sessionId: string, handle: string, rel: string): Saved {
    // A streamed copy (issue #159) by its file, never read whole; the writer checks its copy's SHA-256 against it.
    let copy: ReturnType<LinkedFiles['source']>;
    try {
      copy = this.linkedFiles.source(managerId, handle);
    } catch (e) {
      throw e instanceof FileError ? new UserError(e.message) : e;
    }
    const { info, project } = this.paneSession(sessionId);
    if (project.runner !== 'local') throw new UserError(`"${info.title}" works in a container project; saving a file from a linked computer into a container is not available yet. Nothing was saved.`);
    const rules = {
      pathPatterns: [...this.config.sensitive.pathPatterns, ...project.sensitive.pathPatterns],
      refused: this.lockedFoldersBesides(info.project),
    };
    let saved: Saved;
    try {
      // The bytes read() returned and checked; the data folder is not read again after the checks (refine notes, 6).
      saved = saveIntoWorktree(this.sessionFolder(info, project), rel, copy.kind, 'bytes' in copy ? copy.bytes : { file: copy.file, sha: copy.sha }, rules);
    } catch (e) {
      throw e instanceof FileError ? new UserError(`Not saved: ${e.message}`) : e;
    }
    if (!exercised160) {
      exercised160 = true;
      exercisedLine('EXERCISED #160 a file from a linked computer saved into a session\'s worktree');
    }
    return saved;
  }

  /**
   * The files a manager sends to a linked computer: from its own folder with the file viewer's rules (readFrom), PNG,
   * JPEG or text by their first bytes, then the board's outgoing checks with the project's sensitive patterns and the
   * locked secrets. The reason for the first that can't go; nothing is sent then.
   */
  private outgoingFiles(managerId: string, names: string[]): (OutgoingFile | OutgoingStream)[] {
    const rules = this.outgoingRules(managerId);
    return names.map((name) => {
      let f: OutgoingFile | OutgoingStream;
      try {
        f = this.readFrom(managerId, name.trim().replace(/\\/g, '/'), linkOutgoing);
      } catch (e) {
        throw new UserError(`Not sent: attachment ${name}: ${(e as Error).message}`);
      }
      // Audio or a zip (issue #159): its path checked now, as an image's is; a zip's entries on the snapshot.
      if ('streamed' in f) {
        const sensitive = sensitiveInName(f.inside, rules);
        if (sensitive) throw new UserError(`Not sent: attachment ${f.inside}: ${sensitive}, one of the project's sensitive patterns.`);
        return f;
      }
      const found = outgoingFinding(f, rules, (text) => this.secrets?.holdsValue(text) ?? false);
      if (!found) return f;
      if ('sensitive' in found) throw new UserError(`Not sent: attachment ${f.inside}: ${found.sensitive}, one of the project's sensitive patterns.`);
      if ('locked' in found) throw new UserError(`Not sent: attachment ${f.inside} contains a secret locked in Ledung. Leave it out.`);
      throw new UserError(`Not sent: attachment ${f.inside} contains what looks like ${found.token}. Leave it out.`);
    });
  }

  /** The sensitive patterns a manager's outgoing files are checked against: the config's and its project's. */
  private outgoingRules(managerId: string): { commandPatterns: string[]; pathPatterns: string[] } {
    const info = this.store.getSession(managerId);
    if (!info) throw new UserError('No such session.');
    const project = this.projectStore.get(info.project)?.config;
    return {
      commandPatterns: [...this.config.sensitive.commandPatterns, ...(project?.sensitive.commandPatterns ?? [])],
      pathPatterns: [...this.config.sensitive.pathPatterns, ...(project?.sensitive.pathPatterns ?? [])],
    };
  }

  /**
   * A streamed file's snapshot for the linked computer `linkId`'s manager `toId` (issue #159), made from the file the
   * checks above passed; a zip is then checked entry by entry on the snapshot, so what was checked is what is fetched.
   * Refused: the snapshot goes again, and the reason names the entry.
   */
  private async snapshotOutgoing(managerId: string, linkId: string, toId: string, f: OutgoingStream): Promise<StreamOffer> {
    let offer: StreamOffer;
    try {
      offer = await this.linkedOutbox.snapshot(f.real, { linkId, from: managerId, to: toId, name: f.name, inside: f.inside, kind: f.kind });
    } catch (e) {
      throw new UserError(`Not sent: attachment ${f.inside}: ${(e as Error).message}`);
    }
    if (f.kind !== 'zip') return offer;
    const rules = this.outgoingRules(managerId);
    const problem = await zipProblem(this.linkedOutbox.fileOf(linkId, offer.id, offer.kind), {
      name: (entry) => sensitiveInName(entry, { commandPatterns: [], pathPatterns: rules.pathPatterns }),
      text: (entry, text) => {
        const found = outgoingFinding({ inside: entry, text }, rules, (t) => this.secrets?.holdsValue(t) ?? false);
        if (!found) return null;
        if ('sensitive' in found) return `${found.sensitive}, one of the project's sensitive patterns`;
        if ('locked' in found) return 'it contains a secret locked in Ledung';
        return `it contains what looks like ${found.token}`;
      },
    });
    if (problem) {
      this.linkedOutbox.drop([offer.id]);
      throw new UserError(`Not sent: attachment ${f.inside}: ${problem}. Nothing was sent.`);
    }
    return offer;
  }

  /**
   * /link/file-get from the linked computer `linkId` (issue #159): the snapshot its message named, for the manager it
   * named, while the sending manager's project is not locked. The file to stream and its size.
   */
  linkFileGet(linkId: string, query: URLSearchParams): { file: string; size: number; id: string } {
    return this.linkedOutbox.serve(linkId, query, (session) => {
      const s = this.store.getSession(session);
      const project = s ? this.projectStore.get(s.project)?.config : undefined;
      return !!project && lockdownOf(project).level !== 'off';
    });
  }

  /** A streamed file's bytes went to the linked computer `linkId` (issue #159): counted; read to its end, noted. */
  linkFileSent(linkId: string, id: string, bytes: number, toEnd: boolean): void {
    this.linkedFiles.count(linkId, 'sent', bytes);
    if (toEnd) this.linkedOutbox.fetched(id);
  }

  /**
   * /link/file from the linked computer `linkId` (issue #158): only for a manager here whose project is not locked
   * (Martin, question #598), checked and kept as pending until the message naming it comes. Its id back.
   */
  linkFile(linkId: string, query: URLSearchParams, bytes: Buffer): { id: string } {
    const meta = parseFileMeta(query);
    const to = this.store.getSession(meta.to);
    if (!to || to.role !== 'manager') throw new LinkedFileError(400, `${meta.to.slice(0, 100)} is not a manager there. Use list_managers with that computer.`);
    const project = this.projectStore.get(to.project)?.config;
    if (project && lockdownOf(project).level !== 'off') throw new LinkedFileError(403, 'No files go to or from a locked project; not sent. Send the message without them.');
    return { id: this.linkedFiles.receive(linkId, meta, bytes) };
  }

  /** The bytes of files sent to and received from a linked computer, today and this month (issue #158). */
  linkBytes(linkId: string): ByteTotals {
    return this.linkedFiles.totals(linkId);
  }

  /**
   * The project's exec and the rules besides its folder: every other locked project's folder in the same container
   * stays shut (lockdown, issue #109), and the sensitive path patterns (the config's and the project's) are not shown.
   */
  private containerAccess(project: DockerProjectConfig): ContainerAccess {
    const locked = this.projectStore.list().map((p) => p.config)
      .filter((p): p is DockerProjectConfig => p.name !== project.name && p.runner === 'docker' && p.container === project.container && isLocked(p))
      .map((p) => p.pathInContainer);
    return {
      exec: this.containerExecFor(project), container: project.container, project: project.pathInContainer, locked,
      pathPatterns: [...this.config.sensitive.pathPatterns, ...project.sensitive.pathPatterns],
    };
  }

  private async fromContainer<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (e) {
      throw e instanceof FileError ? new UserError(e.message) : e;
    }
  }

  /** A copy kept for one of the session's project's questions, by the name the question stores. */
  private readContainerCopy(sessionId: string, ref: string, kinds: readonly CopyKind[]): { path: string; kind: CopyKind; bytes: Buffer } {
    const info = this.store.getSession(sessionId);
    if (!info) throw new UserError('No such session.');
    try {
      return readCopy(this.containerCopiesDir(), info.project, ref, kinds);
    } catch (e) {
      throw e instanceof FileError ? new UserError(e.message) : e;
    }
  }

  /**
   * ask_user's screenshots and a review's evidence, read now with the file viewer's rules and the attachment limits
   * and kept in Ledung, so the question's page shows them later: a container's (issue #122) with the container
   * stopped too, and since issue #306 every project's, once the worktree they came from is removed, and a file from a
   * linked computer once its own copy there is pruned. Images are kept as WebP. Each comes back as the name the
   * question stores. (Named for #122, which kept only a container's.)
   */
  private async keepContainerFiles(sessionId: string, files: { file: string; as: 'shot' | 'evidence' }[]): Promise<string[]> {
    const info = this.store.getSession(sessionId);
    if (!info) throw new UserError('No such session.');
    const project = this.configOf(info);
    const access = project.runner === 'docker' ? this.containerAccess(project) : null;
    const root = project.runner === 'docker' ? info.workDir ?? project.pathInContainer : null;
    this.pruneContainerCopies(info.project);
    const kept: string[] = [];
    const count = { shot: 0, evidence: 0 };
    for (const f of files) {
      const n = ++count[f.as];
      try {
        kept.push(await this.keepContainerFile(sessionId, access && root !== null ? { access, root } : null, info.project, f));
      } catch (e) {
        if (!(e instanceof FileError) && !(e instanceof UserError)) throw e;
        // As ask's own checks say it (management.ts), so the session can fix it.
        throw new UserError(`${f.as === 'shot' ? 'Screenshot' : 'Evidence'} ${n} (${f.file}) can't be attached: ${e.message} Nothing was asked.`);
      }
    }
    return kept;
  }

  /**
   * Copies no question names, kept over a day, go (security review of #122, finding 3): those of an ask that was then
   * refused, or one asked again with other files. At most once an hour per project.
   */
  private prunedCopies = new Map<string, number>();
  private pruneContainerCopies(project: string): void {
    const now = Date.now();
    if (now - (this.prunedCopies.get(project) ?? 0) < 60 * 60 * 1000) return;
    this.prunedCopies.set(project, now);
    try {
      pruneCopies(this.containerCopiesDir(), project, this.store.keptCopyRefs(), now - 24 * 60 * 60 * 1000);
    } catch (e) {
      console.error(`File copies of ${project}'s questions: ${(e as Error).message}`);
    }
  }

  /**
   * One file kept for a question: a board attachment and a copy kept already as they are; a linked computer's copy
   * and a local project's file read here and kept as "kept:"; a container's read in it and kept as "container:".
   */
  private async keepContainerFile(sessionId: string, box: { access: ContainerAccess; root: string } | null, project: string, f: { file: string; as: 'shot' | 'evidence' }): Promise<string> {
    if (f.file.startsWith(BOARD_FILE_PREFIX) || isCopyRef(f.file)) return f.file;
    // A linked computer sends PNG, JPEG and text only (src/board/attachments.ts); a GIF or WebP comes from a project (issue #552).
    const kinds: AttachmentKind[] = f.as === 'shot' ? ['png', 'jpeg'] : ['png', 'jpeg', 'text'];
    if (f.file.startsWith(LINKED_FILE_PREFIX) || !box) {
      const read: { path: string; kind: EvidenceKind; bytes: Buffer } = f.file.startsWith(LINKED_FILE_PREFIX) ? this.readLinkedCopy(sessionId, f.file, kinds)
        : f.as === 'evidence' ? this.readFrom(sessionId, f.file, readQuestionEvidence)
        : (({ path: p, type, bytes }) => ({ path: p, kind: imageKind(type), bytes }))(this.readImageHere(sessionId, f.file, undefined, true));
      const kept = await this.keptBytes(read.bytes, read.kind, read.path);
      // A linked computer's file keeps its mark on the question page, "linked: shot.png" (issue #158; Martin, 23:02,
      // Ledung question #2148: "a — Keep the mark"): kept under that name, which shownFile shows as it is.
      const name = f.file.startsWith(LINKED_FILE_PREFIX) ? `${LINKED_MARK}${read.path}` : read.path;
      const ref = keepCopy(this.containerCopiesDir(), project, name, kept, KEPT_FILE_PREFIX);
      return ref;
    }
    const { access, root } = box;
    if (f.as === 'shot') {
      const image = await readContainerImage(access, root, f.file, CONTAINER_IMAGE_MAX_BYTES, true);
      return keepCopy(this.containerCopiesDir(), project, image.path, await this.keptBytes(image.bytes, imageKind(image.type), image.path));
    }
    // Evidence: the kinds and limits of an attachment (src/board/attachments.ts) and a GIF or WebP (issue #552), by the
    // real file's name and first bytes; a text file named as one is read only up to its own limit.
    if (PAGE_NAME.test(f.file)) throw new UserError("An HTML page can't be attached from a container project yet.");
    const max = /\.(md|txt|log)$/i.test(f.file) ? EVIDENCE_TEXT_MAX_BYTES : evidenceMaxBytes(f.file);
    const ev = await readContainerBytes(access, root, f.file, max, (inside) => (/\.(png|jpe?g|gif|webp|md|txt|log|pdf)$/i.test(inside) ? null : `${inside} is not a PNG, JPEG, GIF or WebP image, a .txt, .log or .md text file or a PDF.`));
    const kind = evidenceKindOrThrow(ev.bytes, ev.path);
    return keepCopy(this.containerCopiesDir(), project, ev.path, await this.keptBytes(ev.bytes, kind, ev.path));
  }

  /**
   * What is kept of a file (issue #306): a PNG or JPEG as WebP, text and a PDF as they are. A conversion that fails keeps the image
   * as it came, said in Ledung's log, so a question is never refused for it. A GIF or WebP is kept as it came (issue
   * #552): the converter decodes one frame, so a clip would be flattened to a still.
   */
  private async keptBytes(bytes: Buffer, kind: EvidenceKind, name: string): Promise<Buffer> {
    if (kind === 'text' || kind === 'html' || kind === 'pdf' || kind === 'gif' || kind === 'webp') return bytes;
    try {
      return await toWebp(bytes, kind);
    } catch (e) {
      console.error(`Kept ${name} for a question as it came, not as WebP: ${(e as Error).message}`);
      return bytes;
    }
  }

  // --- The Files pane (issue #225, a test feature) --------------------------------------------------

  /** A session and its project. */
  private paneSession(sessionId: string): { info: SessionInfo; project: ProjectConfig } {
    const info = this.store.getSession(sessionId);
    if (!info) throw new UserError('No such session.');
    return { info, project: this.configOf(info) };
  }

  /**
   * Where the session works now: the worktree it entered itself with EnterWorktree, when that is still a
   * folder the project allows (start_session's rules); else its own folder or the project folder. Ledung
   * starts a worker in the project folder and the worker moves itself, so only the session knows (#225).
   */
  private sessionFolder(info: SessionInfo, project: ProjectConfig): string {
    // A container session works in the project folder or the run's worktree Ledung gave it (workflow part 3f).
    if (project.runner === 'docker') return info.workDir ?? project.pathInContainer;
    const start = info.workDir ?? project.path;
    if (info.project === CHATS) return start;
    const call = this.store.lastToolCall(info.id, WORKTREE_TOOLS);
    if (!call || call.name !== 'EnterWorktree') return start;
    const given = typeof call.input.path === 'string' && call.input.path ? path.resolve(start, call.input.path)
      // Claude Code puts the path in curly quotes (2.1.358); older versions had none (issue #902).
      : /worktree at ["'“‘`]?(.+?)["'”’`]? on branch /.exec(call.result ?? '')?.[1]
        ?? (typeof call.input.name === 'string' ? path.join(start, '.claude', 'worktrees', call.input.name) : null);
    if (!given) return start;
    try {
      return resolveWorkFolder(project.path, project.extraFolders ?? [], given) ?? project.path;
    } catch {
      return start;
    }
  }

  /** The same, for the session's branch and pull request (issue #902): read again at each look. */
  private async folderNow(sessionId: string): Promise<string> {
    await this.readFolderCalls(sessionId);
    const { info, project } = this.paneSession(sessionId);
    return this.sessionFolder(info, project);
  }

  /** Before `sessionFolder` where it can wait: a long history is then read without holding the others up (issue #929). */
  private async readFolderCalls(sessionId: string): Promise<void> {
    const { info, project } = this.paneSession(sessionId);
    if (project.runner === 'local' && info.project !== CHATS) await this.store.readToolCalls(info.id, WORKTREE_TOOLS);
  }

  /** The folders a chat's file viewer and tree never show from (Martin, question #317). */
  private settingsFolders(): string[] {
    return [path.join(os.homedir(), 'AppData'), path.join(os.homedir(), 'Library'), userDataDir()];
  }

  /** The folders the Files pane offers: where the session works, and the project folder when that is another one. */
  async paneFolders(sessionId: string): Promise<PaneFolders> {
    await this.readFolderCalls(sessionId);
    const { info, project } = this.paneSession(sessionId);
    const own = this.sessionFolder(info, project);
    const folders: PaneFolders['folders'] = [{ key: 'session', path: own, label: info.project === CHATS ? "This chat's folder" : "This session's folder" }];
    const same = (a: string, b: string) => { try { return path.relative(folderFs.realpathSync(a), folderFs.realpathSync(b)) === ''; } catch { return a === b; } };
    const projectFolder = project.runner === 'docker' ? project.pathInContainer : project.path;
    if (info.project !== CHATS && (project.runner === 'docker' ? path.posix.relative(own, projectFolder) !== '' : !same(own, projectFolder))) {
      folders[0]!.label = "This session's worktree";
      folders.push({ key: 'project', path: projectFolder, label: 'Project folder' });
    }
    return { folders };
  }

  private paneRoot(sessionId: string, folder: PaneFolderKey | undefined): { info: SessionInfo; project: ProjectConfig; root: string } {
    const { info, project } = this.paneSession(sessionId);
    const projectFolder = project.runner === 'docker' ? project.pathInContainer : project.path;
    if (folder === 'project' && info.project !== CHATS) return { info, project, root: projectFolder };
    return { info, project, root: folder === 'session' ? this.sessionFolder(info, project) : info.workDir ?? projectFolder };
  }

  /** One folder of the tree, with the viewer's rules (src/sessions/tree.ts). */
  async listFolder(sessionId: string, folder: PaneFolderKey, rel: string): Promise<TreeListing> {
    await this.readFolderCalls(sessionId);
    const { info, project, root } = this.paneRoot(sessionId, folder);
    if (project.runner === 'docker') return this.fromContainer(() => listContainerFolder(this.containerAccess(project), root, rel));
    try {
      // A chat's folder can be anywhere under the browse roots, so it gets the viewer's chat rules (#211, question
      // #317); a project's own folder may itself sit under AppData, as the viewer allows, so a project keeps only
      // Ledung's own data folder shut, for a project folder that holds it (Project-Ledung#474).
      const chat = info.project === CHATS;
      const refused = [...(chat ? this.settingsFolders() : [userDataDir()]), ...this.lockedFoldersBesides(info.project)];
      return await listTree(root, rel, { refused, hiddenFrom: chat ? this.allowedFolders() : [] });
    } catch (e) {
      throw e instanceof FileError ? new UserError(e.message) : e;
    }
  }

  /** What the session changed, in the folder it works in (src/sessions/changes.ts). */
  async changes(sessionId: string): Promise<SessionChanges> {
    await this.readFolderCalls(sessionId);
    const { info, project } = this.paneSession(sessionId);
    const own = this.sessionFolder(info, project);
    if (project.runner === 'docker') {
      // git runs in the container, hardened as here (src/sessions/container-files.ts); docker's failure is said plainly.
      const access = this.containerAccess(project);
      return this.fromContainer(() => sessionChanges(own, { hidden: diffHidden(access, own), git: (args, o) => containerGit(access, own, args, o) }));
    }
    // A chat may run in the home folder: its diff drops what its viewer would not show.
    const hidden = info.project === CHATS ? (p: string) => p.split('/').some((s) => s.startsWith('.') || s.startsWith('$')) : undefined;
    return sessionChanges(own, { hidden });
  }

  /** Who line comments on this session's changes reach: the open review's asker, else its manager, else itself. */
  lineCommentsTarget(sessionId: string): { review: QuestionInfo | null; to: string } {
    const info = this.store.getSession(sessionId);
    if (!info) throw new UserError('No such session.');
    const review = openReviewFor(sessionId, this.store.listQuestions());
    return { review, to: review?.sessionId ?? info.parentId ?? sessionId };
  }

  /**
   * Sends line comments as the user's own words: with an open review, as its answer (Changes needed with them,
   * or Accept with them as notes); without one, as one message to the session's manager (to the session itself
   * when it has none). The manager hands them on as a review round (issue #225, decision of 2026-10-18).
   */
  async sendLineComments(sessionId: string, body: { verdict?: unknown; text?: unknown; comments?: unknown }): Promise<{ sentTo: string; reviewId: number | null }> {
    const checked = checkLineComments(body.comments);
    if ('problem' in checked) throw new UserError(checked.problem);
    const text = typeof body.text === 'string' ? body.text : '';
    const info = this.store.getSession(sessionId)!;
    const { review, to } = this.lineCommentsTarget(sessionId);
    // The session's name; each comment's commit says which state of its branch it was written on.
    const list = formatLineComments(checked.comments, info.title);
    if (review) {
      if (body.verdict !== 'accept' && body.verdict !== 'changes') throw new UserError('Say whether the comments go with Accept or Changes needed.');
      await this.answerQuestion(review.id, reviewAnswerWithComments(body.verdict, text, list));
      return { sentTo: to, reviewId: review.id };
    }
    await this.send(to, lineCommentsMessage(this.config.userName, text, list, to === sessionId ? null : info.title));
    return { sentTo: to, reviewId: null };
  }

  /** `viewer`: the file viewer's own reads, which a project's sensitive path patterns shut, as a container's do (issue #732). */
  private readFrom<T>(sessionId: string, link: string, read: (root: string, link: string) => T, folder?: PaneFolderKey, viewer = false): T {
    const { info, project, root } = this.paneRoot(sessionId, folder);
    // A container's files are read in the container (readFile, readImage, keepContainerFiles); not from this computer's disk.
    if (project.runner !== 'local') throw new UserError('Attaching files from a container project here is not available yet.');
    try {
      if (info.project === CHATS) {
        // Also Windows' AppData, macOS's Library and Ledung's own data folder, wherever it is (Martin, question #317).
        const hidden = hiddenProblem(root, link, this.allowedFolders(), this.settingsFolders());
        if (hidden) throw new UserError(hidden);
      }
      // Both checks below on the file's real path, so a link inside the folder can't lead around them (Project-Ledung#474).
      const real = realTarget(root, link);
      // Ledung's data folder stays shut to a project's session too, as it is to a chat's, wherever the project is.
      if (real && info.project !== CHATS && nativeWithin(userDataDir(), real)) {
        throw new UserError("That file is in Ledung's data folder, where its settings and sign-ins are kept; it is not shown.");
      }
      // Through the Files pane, a locked project's folder stays shut as in its tree (issue #225).
      if (folder && real && this.lockedFoldersBesides(info.project).some((f) => nativeWithin(f, real))) {
        throw new UserError("That file is in a locked project's folder.");
      }
      // A project's sensitive path patterns (.env by the suggested one) shut the viewer here as in a container (#732).
      if (viewer && real && info.project !== CHATS) {
        const inside = path.relative(folderFs.realpathSync.native(root), real).split(path.sep).join('/');
        const sensitive = sensitivePathProblem([...this.config.sensitive.pathPatterns, ...project.sensitive.pathPatterns], real, inside);
        if (sensitive) throw new UserError(sensitive);
      }
      // The session's own folder when it has one (decision of 2026-10-14): links in its chat are relative to it.
      return read(root, link);
    } catch (e) {
      throw e instanceof FileError ? new UserError(e.message) : e;
    }
  }

  private liveSession(id: string): Session {
    const session = this.live.get(id);
    if (!session || session.info.status === 'ended') throw new UserError('The session is not running. Resume it first.');
    return session;
  }

  /**
   * Simon's message; an ended session is resumed first and gets it once it is up. `here`: typed on this computer,
   * not through the public name, so it can name a manager's Settings action (issue #263); 'public': typed on a page
   * signed in through the public name, which backs an order but no Settings action (issue #765).
   */
  /** images: names of images uploaded to this session (issue #128); only the person's own messages from the page carry them. */
  async send(id: string, text: string, here: TypedOn = false, images?: unknown): Promise<void> {
    let names: string[] = [];
    if (images !== undefined && images !== null) {
      if (!this.store.getSession(id)) throw new UserError('No such session.');
      try {
        names = this.images().check(id, images);
      } catch (e) {
        throw e instanceof ChatImageError ? new UserError(e.message) : e;
      }
    }
    if (!text.trim() && !names.length) throw new UserError('The message is empty.');
    // A command (/clear, /compact…) is run from text alone; with images it would be neither (security review of #128).
    if (names.length && text.trimStart().startsWith('/')) throw new UserError('A command starting with "/" can\'t carry images; send them in a message of their own.');
    // The Ledung Helper: the same words twice within a few seconds are one message, a double tap (round 2, 19).
    if (!names.length && this.store.getSession(id)?.project === HELPER) {
      // Only while the helper hasn't spoken since: "yes" to two quick questions is two answers (code review, finding 5).
      const recent = this.store.listMessages(id, { limit: 50 });
      const at = recent.map((m) => m.kind === 'user' && !m.data?.from && !m.data?.answerTo).lastIndexOf(true);
      const last = at >= 0 ? recent[at]! : null;
      const spokeSince = at >= 0 && recent.slice(at + 1).some((m) => m.kind === 'reply' || (m.kind === 'sdk' && m.data?.type === 'assistant'));
      if (last && !spokeSince && last.data?.text === text && Date.now() - last.at < 5000) return;
    }
    // A manager whose conversation is gone (#810 acceptance round 1, point 2): the message is kept in its chat, for the
    // new manager the person starts from there, which gets it with everything else sent since the last reply (carryOver).
    const to = this.store.getSession(id);
    // Replaced by a new manager (code review, finding 2): refused with a pointer, so nothing typed here is lost.
    if (to?.replacedBy) throw new UserError(this.replacedWords(to));
    if (to && !this.resuming.has(id) && this.managerGone(to)) {
      if (text.trimStart().startsWith('/')) throw new UserError(`A command needs the manager's conversation, which Claude Code no longer has: start a new manager from the notice in this chat.`);
      this.publish({ type: 'message', message: this.store.addMessage(id, 'user', { text, ...(here === true ? { here: true } : {}), ...(here ? { page: true } : {}), ...(names.length ? { images: names } : {}) }) });
      this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text: 'Kept for the new manager: this one can\'t be resumed, and the new one gets this message once you press Start a new manager.' }) });
      return;
    }
    await this.resumeIfEnded(id);
    this.liveSession(id).send(text, here, names);
  }

  /**
   * Resumes the session if it has ended (or isn't live); a resume already under way is waited for, and so is an
   * account switch (code review of #395, finding 1): what is sent then reaches the session on its new account.
   */
  async resumeIfEnded(id: string): Promise<void> {
    const w = this.switching.get(id);
    if (w) await w;
    const info = this.store.getSession(id);
    if (!info) throw new UserError('No such session.');
    if (!this.resuming.has(id) && this.live.has(id) && info.status !== 'ended') return;
    let after = await this.resume(id);
    // The Helper's conversation is gone (#716): its fresh start takes what is sent instead.
    if (after.status === 'ended' && after.project === HELPER && conversationGone(after.endReason)) {
      await this.helperFresh(id);
      after = this.store.getSession(id) ?? after;
    }
    // A manager's is not started afresh by itself (#718, #810): the person starts a new one from its chat.
    if (after.status === 'ended' && managerConversationGone(after, this.projectStore.get(after.project)?.managerId)) {
      throw new UserError(MANAGER_GONE_WAITS);
    }
    if (after.status === 'ended') throw new UserError(`The session could not be resumed: ${after.endReason ?? 'unknown reason'}`);
    this.wakeFailures.delete(id);
  }

  /**
   * What the new manager in place of one whose conversation is gone gets (#810): Ledung's note that the context is lost
   * first, then every message sent to the old one after its last reply, in the order sent. That is what failed resumes
   * took (inbox items they marked delivered, the person's messages they took), what was kept while it was stuck, and what
   * still waits, all read from the store, so it survives several failed resumes and a Ledung restart (acceptance round 1,
   * point 2). The person's messages go as Ledung's, quoted, never as the person's words: a month-old message must not
   * count as an order now (orders.ts attest). A clear, compact or restart was for the old conversation and is dropped.
   * Answers to its questions come the same way, and its open questions move to the new one (code review).
   */
  private carryOver(fromId: string, toId: string): void {
    const last = this.store.lastReadPoint(fromId);
    const command = (source: string) => isClear(source) || isCompact(source) || isRestart(source);
    const inbox = [...this.store.inboxDeliveredAfter(fromId, last?.at ?? 0), ...this.store.undeliveredInbox(fromId)];
    const answers = this.store.answersAfter(fromId, last?.at ?? 0);
    const items = [
      ...inbox.filter((m) => !command(m.source)).map((m) => ({ at: m.createdAt, source: m.source, text: m.text })),
      ...this.store.personMessagesAfter(fromId, last?.id ?? 0).map((m) => {
        const images = Array.isArray(m.data?.images) ? m.data.images.length : 0;
        const said = `${String(m.data?.text ?? '')}${images ? `\n\n[${images === 1 ? 'An image' : `${images} images`} came with it; ${images === 1 ? 'it stays' : 'they stay'} in the previous manager's chat.]` : ''}`;
        return { at: m.at, source: 'ledung', text: `${this.config.userName} wrote this to the previous manager (${new Date(m.at).toISOString()}), which never read it:\n\n${said}` };
      }),
      // Answers to its questions (code review, finding 1): a late answer to an old question is the likeliest thing to
      // find it gone. Quoted with the question, as Ledung's, never as an answer to a question of the new one's.
      ...answers.map((q) => ({ at: q.answeredAt ?? 0, source: 'ledung', text: `${q.answeredBy === 'user' ? this.config.userName : `Manager "${this.management.title(q.answeredBy ?? '')}", under its standing grant,`} answered the previous manager's question #${q.id} (${new Date(q.answeredAt ?? 0).toISOString()}), which it never read. The question was:\n\n${q.question}\n\nThe answer:\n\n${q.answer ?? ''}` })),
    ].filter((i) => i.text.trim()).sort((a, b) => a.at - b.at);
    this.store.addInbox(toId, 'ledung', newManagerNote(items.length));
    for (const i of items) this.store.addInbox(toId, i.source, i.text);
    this.store.dropInbox(this.store.undeliveredInbox(fromId).map((m) => m.id));
    // Carried, so never delivered to the old one too.
    this.store.markDelivered(answers.filter((q) => q.deliveredAt === null).map((q) => q.id));
    for (const q of answers) this.publish({ type: 'question', question: this.store.getQuestion(q.id)! });
    // Its open questions are the new one's now (code review, finding 2): an answer reaches a manager that runs, with the
    // question beside it (buildDelivery), and one addressed to it is the new one's to decide.
    for (const qid of this.store.moveOpenQuestions(fromId, toId)) this.publish({ type: 'question', question: this.store.getQuestion(qid)! });
    // The person's held messages are in its history already (send() stores them first), so they came with the rest.
    this.store.setHeldMessages(fromId, []);
  }

  /** Why a manager replaced because its conversation was gone takes nothing (#810, code review), and where to write instead. */
  private replacedWords(info: SessionInfo): string {
    const next = info.replacedBy ? this.store.getSession(info.replacedBy) : undefined;
    return `This manager was replaced${next ? ` by "${next.title}"` : ''} because Claude Code no longer has its conversation, so it can't be started again. Write to ${next ? 'the new manager' : "the project's manager"} instead: it got everything sent to this one.`;
  }

  /** New managers being started in place of one whose conversation is gone (#810): a second press waits for the first. */
  private replacingManagers = new Map<string, Promise<SessionInfo>>();

  /**
   * The chat's Start a new manager (#810; Simon, 2026-12-23, question #3856 "a — Say so, with a button"): a project's
   * manager whose conversation Claude Code no longer has is replaced by a fresh one with its name, which gets Ledung's note
   * that the context is lost and then what waited for the old one; the old one is archived. Refused while the old one runs
   * or is being resumed, and when its last resume didn't end for want of its conversation (it may still be there).
   */
  newManager(id: string): Promise<SessionInfo> {
    const under = this.replacingManagers.get(id);
    if (under) return under;
    const p = this.startNewManager(id).finally(() => this.replacingManagers.delete(id));
    this.replacingManagers.set(id, p);
    return p;
  }

  private async startNewManager(id: string): Promise<SessionInfo> {
    const info = this.store.getSession(id);
    if (!info) throw new UserError('No such session.');
    if (info.role !== 'manager' || info.project === CHATS || info.project === HELPER) throw new UserError("Only a project's manager is replaced this way.");
    if (this.projectStore.get(info.project)?.managerId !== info.id) throw new UserError(`"${info.title}" is no longer the manager of "${info.project}".`);
    if (info.status !== 'ended' || this.resuming.has(id)) throw new UserError('The manager is running: it is replaced only once it has ended because its conversation is gone.');
    if (!managerConversationGone(info, info.id)) throw new UserError("The manager's conversation is still there as far as Ledung knows (its last start didn't end for want of it): write to it to start it again.");
    return this.start(info.project, undefined, { role: 'manager', replacing: id, provider: info.provider });
  }

  /**
   * The sidebar menu's Change model: opus, sonnet, haiku, or null for the project's default. A running session
   * changes from its next reply; an ended one keeps it for its resume. Either way it is the session's
   * requestedModel, which a resume starts with, as start_session's model is.
   */
  async setModel(id: string, model: unknown): Promise<SessionInfo> {
    const info = this.store.getSession(id);
    // A Codex session takes only a model Codex offered (its model/list, issue #580): Codex refuses Claude Code's names,
    // and a refused turn ends the session (#579 self-check round 2).
    if (info?.provider === 'codex') {
      const offered = this.codexAccounts.models().map((m) => m.id);
      if (model !== null && !offered.includes(model as string)) throw new UserError(offered.length ? `Choose one of Codex's models (${offered.join(', ')}) or Codex's default.` : "Codex's models are not known yet: they come with a Codex session's start.");
    } else if (info && !isDefaultAgent(info.provider)) {
      throw new UserError(`Ledung doesn't know the models of ${agentName(info.provider!)}, so it can't change this session's.`);
    } else if (model !== null && !MODEL_CHOICES.includes(model as ModelChoice)) throw new UserError(`Choose ${MODEL_CHOICES.join(', ')} or the project's default.`);
    const chosen = model as string | null;
    if (!info) throw new UserError('No such session.');
    if (info.status === 'stopping') throw new UserError('The session is stopping; change its model once it has ended.');
    const live = this.live.get(id);
    if (live && info.status !== 'ended') {
      try {
        await live.setModel(chosen, 'user');
      } catch (e) {
        throw new UserError(`Could not change the model: ${(e as Error).message}`);
      }
      return live.info;
    }
    if (chosen !== info.requestedModel) {
      this.store.updateSession(id, { requestedModel: chosen });
      this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text: `Model set to ${chosen ?? "the project's default"} by ${this.config.userName}; it applies when the session is resumed.` }) });
      this.publish({ type: 'session', session: this.store.getSession(id)! });
    }
    return this.store.getSession(id)!;
  }

  /**
   * The sidebar menu's Effort (issue #202): one of Claude Code's levels, or null for the project's default. As
   * setModel: a running session changes from its next reply, an ended one keeps it for its resume; either way it is
   * the session's requestedEffort, which a resume starts with, as start_session's effort is.
   */
  async setEffort(id: string, effort: unknown): Promise<SessionInfo> {
    const chosen = effort === null ? null : effortLevel(effort);
    if (effort !== null && !chosen) throw new UserError(`${unknownEffort(effort)} Or null for the project's default.`);
    const info = this.store.getSession(id);
    if (!info) throw new UserError('No such session.');
    if (info.status === 'stopping') throw new UserError('The session is stopping; change its effort once it has ended.');
    if (!agentById(info.provider ?? DEFAULT_AGENT)) throw new UserError(unknownAgent(info.provider!));
    // Codex has no "max" (CODEX_EFFORTS, issue #580): it would be left out, and the session run on another level unsaid.
    if (info.provider === 'codex' && chosen === 'max') throw new UserError('Codex has no "max" effort; choose low, medium, high or xhigh.');
    // And only one its model takes (self-check finding 3): the list model/list gave, when the model is in it.
    const codexModel = info.provider === 'codex' ? this.codexAccounts.models().find((m) => m.id === (info.requestedModel ?? info.model)) : undefined;
    if (codexModel && chosen && codexModel.efforts.length && !codexModel.efforts.includes(chosen)) throw new UserError(`${codexModel.name} takes ${codexModel.efforts.join(', ')}.`);
    // An ACP agent's levels are its own (issue #844): one it lacks would be left out unsaid.
    const acp = acpAgent(info.provider ?? DEFAULT_AGENT);
    if (acp && chosen && !acp.efforts[chosen]) throw new UserError(`${acp.name} has no "${chosen}" effort; choose ${Object.keys(acp.efforts).join(', ') || 'none'}.`);
    const live = this.live.get(id);
    if (live && info.status !== 'ended') {
      try {
        await live.setEffort(chosen, 'user');
      } catch (e) {
        throw new UserError(`Could not change the effort: ${(e as Error).message}`);
      }
      return live.info;
    }
    if (chosen !== (info.requestedEffort ?? null)) {
      this.store.updateSession(id, { requestedEffort: chosen });
      this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text: `Effort set to ${chosen ?? "the project's default"} by ${this.config.userName}; it applies when the session is resumed.` }) });
      this.publish({ type: 'session', session: this.store.getSession(id)! });
    }
    return this.store.getSession(id)!;
  }

  async setPermissionMode(id: string, mode: string): Promise<void> {
    if (!PERMISSION_MODES.includes(mode as PermissionMode)) throw new UserError(`Unknown permission mode "${mode}".`);
    // The Ledung Helper stays on Ask (review of part 1): what it does is always the person's to see.
    if (this.store.getSession(id)?.project === HELPER) throw new UserError('The Ledung Helper always runs in Ask.');
    // Codex has no permission modes (its provider's permissionModes: false): every approval comes to Ledung, so a
    // mode would be recorded and change nothing (code review of #588, finding 2).
    const asked = this.store.getSession(id);
    if (asked && !agentCan(asked.provider).permissionModes) throw new UserError(`A ${agentName(asked.provider!)} session has no permission modes: every command and file change it makes is asked.`);
    try {
      await this.liveSession(id).setPermissionMode(mode as PermissionMode, 'user');
    } catch (e) {
      if (e instanceof UserError) throw e;
      throw new UserError(`Could not change the permission mode: ${(e as Error).message}`);
    }
  }

  async interrupt(id: string): Promise<void> {
    await this.liveSession(id).interrupt();
  }

  // --- "!" commands from the message box (issue #212) ------------------------------------------------
  // People only: the server's route is the one way in, and no manager or session tool calls these.

  /** Why "!" is refused in this session (lockdown, decision 5 of #212), or null. */
  shellRefusal(id: string): string | null {
    const info = this.store.getSession(id);
    if (!info) throw new UserError('No such session.');
    const project = this.configOf(info);
    const folder = info.workDir ?? (project.runner === 'local' ? project.path : project.pathInContainer);
    const others = this.projectStore.list().filter((p) => isLocked(p.config)).map((p) => ({ name: p.config.name, config: p.config }));
    return bangRefusal({ name: project.name, runner: project.runner, lockdown: lockdownOf(project) }, folder, others);
  }

  /** The shell a "!" command runs in on this computer (decision 6 of #212), for the message box's hint. */
  bangShellName(): string {
    return process.platform !== 'win32' ? 'bash' : this.config.windowsShell === 'powershell' ? 'PowerShell' : 'Git Bash';
  }

  /** The sensitive rule a "!" command matches in this session, for the page's ask (decision 3 of #212); null: none. */
  shellCheck(id: string, command: string): { rule: string | null; refused: string | null } {
    const refused = this.shellRefusal(id);
    return { rule: refused ? null : this.shellSensitive(id, command), refused };
  }

  /** The session's sensitive lists (the config's and its project's, as it runs with), against a "!" command. */
  private shellSensitive(id: string, command: string): string | null {
    const project = this.configOf(this.store.getSession(id)!);
    const rules = {
      commandPatterns: [...this.config.sensitive.commandPatterns, ...project.sensitive.commandPatterns],
      pathPatterns: [], mcpTools: [],
    };
    // Matched as the shell it runs in: PowerShell's commands whole, line by line (#213).
    const tool = project.runner === 'local' && this.bangShellName() === 'PowerShell' ? 'PowerShell' : 'Bash';
    return matchSensitive(tool, { command }, rules)?.rule ?? null;
  }

  /**
   * Runs Simon's "!" command in the session (an ended one is resumed first, as for a message). A command
   * matching the sensitive list runs only once the page has asked (`confirmed`). Answers once it has started;
   * the block and its output follow in the history.
   */
  async runShell(id: string, command: string, confirmed: boolean): Promise<void> {
    if (!command.trim()) throw new UserError('Write a command after the "!".');
    const refused = this.shellRefusal(id);
    if (refused) throw new UserError(refused);
    // Before a resume, so an unconfirmed match starts nothing.
    const rule = this.shellSensitive(id, command);
    if (rule && !confirmed) throw new UserError(`This matches ${rule}; confirm it in the page to run it.`);
    await this.resumeIfEnded(id);
    const session = this.liveSession(id);
    let started: Promise<void>;
    try {
      started = session.runShell(command, this.config.windowsShell);
    } catch (e) {
      throw new UserError((e as Error).message);
    }
    // A switch or lockdown restart held back by the command may go now (code review of #395, finding 2).
    started.catch((e) => console.error(`"!" command in ${id}: ${(e as Error).message}`)).finally(() => {
      if (this.relaunching.has(id) || this.switchDue(id)) void this.relaunchWaiting();
    });
  }

  /** Stop on a running "!" command. */
  async stopShell(id: string): Promise<void> {
    if (!(await this.liveSession(id).stopShell('stopped'))) throw new UserError('No "!" command is running in this session.');
  }

  /** Ends every running "!" command before a restart: they don't survive it (issue #212, out of scope). */
  async endShells(): Promise<void> {
    await Promise.all([...this.live.values()].map((s) => s.stopShell('restart').catch(() => false)));
  }

  /** A running session's MCP servers (issue #118); Claude Code's refusal comes back as the reason. */
  async mcpServers(id: string): Promise<McpServerInfo[]> {
    try {
      return await this.liveSession(id).mcpServers();
    } catch (e) {
      throw e instanceof McpError ? new UserError(e.message) : e;
    }
  }

  /** Restarts one MCP server in a running session; `by` is recorded in its history. */
  async reconnectMcp(id: string, name: string, by = 'user'): Promise<McpServerInfo[]> {
    if (!name.trim()) throw new UserError('Say which MCP server to reconnect.');
    try {
      return await this.liveSession(id).reconnectMcp(name, by);
    } catch (e) {
      throw e instanceof McpError ? new UserError(e.message) : e;
    }
  }

  /** From the page unless a reason says otherwise: then it is the person using Ledung, by name. */
  async stop(id: string, reason = `Stopped by ${this.config.userName}.`): Promise<void> {
    // One still waiting for memory to start is taken out of the line and ends; it never ran (resource limits).
    if (this.book.dropWaiter(id)) {
      this.forgetWaiter(id);
      this.store.updateSession(id, { status: 'ended', endedAt: Date.now(), endReason: reason });
      this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text: reason }) });
      this.publish({ type: 'session', session: this.store.getSession(id)! });
      this.live.delete(id);
      return;
    }
    // A person's or a manager's stop ends the session's work: its refusal questions close (issue #548).
    await this.liveSession(id).stop(reason, { endsWork: true });
    this.live.delete(id);
    this.dispatch();
  }

  decide(permissionId: string, decision: PermissionDecision): void {
    const permission = this.store.getPermission(permissionId);
    if (!permission) throw new UserError('No such permission request.');
    const session = this.live.get(permission.sessionId);
    if (!session || !session.decide(permissionId, decision, 'user')) {
      throw new UserError('This request is no longer waiting for an answer.');
    }
    // A prompt that went to a manager: tell the manager Simon decided it directly.
    this.management.onUserDecidedPermission(this.store.getPermission(permissionId)!);
  }

  /**
   * After a Ledung restart: reconnects to every session whose host is still running. Hosts that are
   * gone, or belong to sessions this database doesn't know, are forgotten. Returns the attached ids.
   */
  async attachRunningHosts(): Promise<string[]> {
    const attached: string[] = [];
    for (const record of listHostRecords()) {
      const info = this.store.getSession(record.sessionId);
      if (!info || info.status === 'ended' || !(await hostReachable(record.pipe))) {
        // A host for a session we don't know can't be ours to stop; it ends itself after its grace time.
        removeHostRecord(record.sessionId);
        continue;
      }
      let project: ProjectConfig;
      try {
        project = this.configOf(info);
      } catch {
        removeHostRecord(record.sessionId);
        continue;
      }
      // Waiting requests are re-sent by the host and turn the status back to waiting.
      // A session still 'starting' has had no message yet (every turn sets 'running' as it begins), so it stays
      // as it is: turned to 'running' it showed as thinking until spoken to (issue #226).
      if (info.status === 'waiting' || info.status === 'stopping') this.store.updateSession(info.id, { status: 'running' });
      // In line before the restart: still in line; it starts when the line moves (dispatch below).
      const session = new Session({ info: this.store.getSession(info.id)!, ...this.sessionOptions(project, info, true), attachTo: record.pipe });
      this.live.set(info.id, session);
      try {
        await session.start();
      } catch (e) {
        // One host that can't be reattached is reported on its session and must not stop Ledung's start (review
        // of PR #441). Its host ends itself after its grace time, as for a session of no project above.
        this.live.delete(info.id);
        session.detach();
        const reason = `Could not reconnect after Restart Ledung: ${(e as Error).message}`;
        console.error(`${info.id}: ${reason}`);
        this.store.addMessage(info.id, 'event', { text: reason });
        this.store.updateSession(info.id, { status: 'ended', endedAt: Date.now(), endReason: reason });
        continue;
      }
      attached.push(info.id);
    }
    // A Vibe session on Windows that went down with the computer: its end is told now (issue #848).
    if (process.platform === 'win32') for (const s of this.store.listSessions()) {
      if (s.provider !== 'vibe' || s.status === 'ended' || attached.includes(s.id)) continue;
      const cwd = (() => { try { const p = this.configOf(s); return p.runner === 'local' ? p.path : null; } catch { return null; } })();
      const note = cwd && appearedSince(userDataDir(), s.id, cwd);
      if (note) this.store.addMessage(s.id, 'event', { text: note });
    }
    this.dispatch();
    // A host keeps the settings it was launched with: one launched before a lockdown change takes it now (issue #109).
    this.relaunchChanged();
    return attached;
  }

  /**
   * The projects' managers that were running when Ledung last stopped (#391; Martin, Ledung question #541: "a — Those
   * that were running, start now"): those shutdown() wrote down, and, after a stop that never reached it (a crash, a
   * reboot, a killed process), those the database still calls running that no host was reattached for. A manager
   * stopped on purpose had ended by then, so it is in neither. Call it before markUnfinishedSessionsEnded. All of them
   * are written back, crashed ones too, and the record is cleared only by resumeManagersAtStart, once the page listens:
   * a start that fails in between (a port in use) leaves them for the next one (self-check finding 1).
   */
  managersRunningAtStop(attached: string[]): string[] {
    let written: string[] = [];
    try {
      const raw: unknown = JSON.parse(this.store.getMeta(MANAGERS_AT_STOP_KEY) ?? '[]');
      if (Array.isArray(raw)) written = raw.filter((id): id is string => typeof id === 'string');
    } catch {
      // A record this version can't read: only the database's own count.
    }
    const ids: string[] = [];
    for (const project of this.projectStore.list()) {
      const info = project.managerId ? this.store.getSession(project.managerId) : undefined;
      if (!info || info.role !== 'manager' || attached.includes(info.id)) continue;
      if (written.includes(info.id) || RUNNING_STATUSES.has(info.status)) ids.push(info.id);
    }
    this.store.setMeta(MANAGERS_AT_STOP_KEY, JSON.stringify(ids));
    this.managersComingBack = new Set(ids);
    return ids;
  }

  /**
   * Resumes the managers managersRunningAtStop found, one after another (#391), as the page's Resume does; one that
   * never got far enough to resume, or is running already, is left alone. A failure is said in its chat and the next
   * one still comes back.
   */
  async resumeManagersAtStart(ids: string[]): Promise<void> {
    this.store.setMeta(MANAGERS_AT_STOP_KEY, '[]');
    try {
      await this.resumeEach(ids);
    } finally {
      this.managersComingBack.clear();
      this.keepManagersToResume();
    }
  }

  private async resumeEach(ids: string[]): Promise<void> {
    for (const id of ids) {
      // Stopped meanwhile: shutdown() has written the rest down for the next start.
      if (this.closing) return;
      const info = this.store.getSession(id);
      if (!info || !conversationId(info) || (this.live.has(id) && info.status !== 'ended')) continue;
      let problem: string | null = null;
      try {
        const after = await this.resume(id);
        if (after.status === 'ended') problem = after.endReason ?? 'it ended at once';
      } catch (e) {
        problem = (e as Error).message;
      }
      if (!this.closing) this.managersComingBack.delete(id);
      const text = problem
        ? `It was running when Ledung stopped, but could not be resumed when Ledung started: ${problem}`
        : 'Resumed when Ledung started: it was running when Ledung stopped.';
      if (problem) console.log(`Manager "${info.title}": ${text}`);
      this.publish({ type: 'message', message: this.store.addMessage(id, 'event', { text }) });
    }
  }

  /**
   * A prompt was published: a sensitive one for the person is explained (issue #730). Not the Ledung Helper's, whose
   * card already says it in plain words.
   */
  private explainPermission(p: PermissionInfo): void {
    if (!this.explainer) return;
    const info = this.store.getSession(p.sessionId);
    if (!info || info.project === HELPER) return;
    this.explainer.seen(p);
  }

  /** Why a question has no side chat (issue #575), or null: Ledung's own cards, a Codex session's or the helper's questions. */
  private sideChatUnavailable(q: QuestionInfo, asker: QuestionInfo): string | null {
    if (q.aboutRequest || q.details?.refusal || q.details?.order || askedOrders(q.details)) return 'Ask about this is for questions a session wrote; Ledung wrote this one.';
    const info = this.store.getSession(asker.sessionId);
    if (!info) return 'The session that asked is gone, so there is nothing to fork.';
    if (!agentCan(info.provider).sideChat) return `Ask about this needs Claude Code; this question came from a ${agentName(info.provider!)} session.`;
    if (info.project === HELPER) return 'Ask about this is for questions a session wrote; the Ledung Helper asks in its own chat.';
    return null;
  }

  /**
   * Where a session's Claude Code conversations are (issue #781, a question's snapshot): its runner, on this computer or in
   * its container, and its account's Claude Code folder when it has one of its own (as its skills are read). Null: the
   * session, its project or its account is gone.
   */
  private conversationPlace(askerId: string): { runner: Runner; configDir: string | null } | null {
    const info = this.store.getSession(askerId);
    if (!info) return null;
    try {
      const project = this.configOf(info);
      const account = project.account ? this.accounts.envFor(project.account, placeOf(project)) : null;
      return { runner: sideChatRunner(project, info, `snapshot-${askerId}`, this.config.claudeExecutable), configDir: account?.CLAUDE_CONFIG_DIR ?? null };
    } catch {
      return null;
    }
  }

  /**
   * What a side chat's fork runs with (issue #575): the asker's runner and folder, account, model and effort, Ledung's
   * boundary and the lockdown settings it runs under, and its Claude Code program. Nothing of its profile: the fork has
   * no MCP servers, plugins or settings of the person's (side-chat.ts).
   */
  private async sideChatLaunch(askerId: string, runId: string): Promise<SideChatLaunch> {
    const info = this.store.getSession(askerId);
    if (!info) throw new SideChatError('The session that asked is gone, so there is nothing to fork.');
    const project = this.configOf(info);
    const account = project.account ? { name: project.account, env: this.accounts.envFor(project.account, placeOf(project)) } : null;
    const runner = sideChatRunner(project, info, runId, this.config.claudeExecutable);
    await runner.prepare();
    const launch = this.launchSettings(project, info.role);
    const boundary = boundarySettings({ dataDir: userDataDir(), ownLoginFolder: account?.env.CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR ?? null, toolsDenied: [localSecretsDir(userDataDir()), oldLocalSecretsDir(userDataDir())] });
    // Level B's airgap without its sandbox: a side chat runs no shell, and the sandbox's temp folder is a session's.
    const settings = withAirgapSettings(
      withOthersSettings(withBoundary(undefined, boundary), launch.others),
      launch.airgap && airgapSettings({ network: launch.airgap.network, folders: [runner.cwd, ...launch.airgap.folders], sandbox: false }),
    );
    const program = project.runner !== 'local' ? 'claude' : info.claudeProgram && info.claudeProgram.kind !== 'bundled' ? info.claudeProgram.path : undefined;
    const effort = info.requestedEffort ?? defaultEffortFor(project, info.role);
    return {
      runner,
      // The asker's own model (choice 2): the one it runs on, else the one asked for.
      model: info.model ?? info.requestedModel ?? defaultModelFor(project, info.role),
      ...(effort ? { effort } : {}),
      env: claudeEnvironment(launch.airgap ? airgapEnvironment(process.env) : process.env, account?.env, ''),
      ...(settings ? { settings } : {}),
      ...(program ? { program } : {}),
      facts: {
        sessionId: info.id, project: info.project, role: info.role,
        team: info.role === 'manager' ? info.id : this.management.managerOf(info.id)?.id ?? null,
        // What runs here is always Claude Code on the project's Claude login, even for another agent's session's prompt
        // (issue #730 review 1): its usage is that account's, never Codex's.
        branch: info.branch, account: isDefaultAgent(info.provider) ? usageAccount(info) : project.account ?? 'default',
      },
      contextTokens: info.contextTokens,
    };
  }

  /** Lets go of every live session without stopping them; used when Ledung restarts. */
  detachAll(): void {
    this.closing = true;
    this.monitor.stop();
    this.away.stop();
    if (this.waitTimer) clearInterval(this.waitTimer);
    if (this.idleTimer) clearInterval(this.idleTimer);
    for (const session of this.live.values()) session.detach();
    this.live.clear();
    // A side chat isn't reattached (choice 3): a reply under way is cut off, and the next message resumes the fork.
    this.sideChats.stopAll();
    // An explanation under way is cut off too (issue #730); the prompt, re-sent to the next Ledung, is explained again.
    this.explainer.stopAll();
  }

  /** Stops every live session; used when Ledung is closed. Sessions can be resumed afterwards. */
  async shutdown(reason = 'Ledung was shut down. Resume to continue.'): Promise<void> {
    // Written before any of them stops, so the next start resumes these and only these (#391). A manager stopped on
    // purpose is no longer live, and one being stopped right now is 'stopping': neither is written.
    const managers = [...this.live.values()].map((s) => s.info).filter((i) => i.role === 'manager' && RUNNING_STATUSES.has(i.status)).map((i) => i.id);
    this.store.setMeta(MANAGERS_AT_STOP_KEY, JSON.stringify([...new Set([...managers, ...this.managersComingBack, ...this.managersWaiting()])]));
    // From here no wake-up resumes a manager (issue #524): its sessions' ends would bring it straight back.
    this.closing = true;
    this.monitor.stop();
    this.away.stop();
    if (this.waitTimer) clearInterval(this.waitTimer);
    if (this.idleTimer) clearInterval(this.idleTimer);
    // Not `endsWork`: their refusal questions stay open for when they resume (review of PR #549, finding 1).
    await Promise.all([...this.live.values()].map((s) => s.stop(reason).catch(() => {})));
    this.live.clear();
    this.sideChats.stopAll();
    this.explainer.stopAll();
  }
}

/**
 * The project's model for a session of this role, used when the session asked for none and its profile's
 * settings file names none (session.ts). A manager has its own (decision of 2026-10-13); empty: the sessions'.
 * None at all: no model is passed, so Claude Code takes the one in the project's Claude settings.
 */
export function defaultModelFor(project: Pick<ProjectConfig, 'model' | 'managerModel'>, role: SessionRole): string | undefined {
  return (role === 'manager' && project.managerModel?.trim()) || project.model?.trim() || undefined;
}

/**
 * The project's effort for a session of this role (issue #202), as defaultModelFor: a manager has its own; empty:
 * the sessions'. None at all: no effort is passed, so Claude Code takes its own default.
 */
export function defaultEffortFor(project: Pick<ProjectConfig, 'effort' | 'managerEffort'>, role: SessionRole): EffortLevel | undefined {
  return (role === 'manager' && project.managerEffort) || project.effort || undefined;
}

/** A start's effort as given: none (left out, null or blank), or one of the levels; anything else is refused with the levels there are. */
function chosenEffort(value: unknown): EffortLevel | null {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return null;
  const level = effortLevel(value);
  if (!level) throw new UserError(unknownEffort(value));
  return level;
}

/** The lockdown part of every session's launch settings while no project is locked (issue #109). */
export const NO_LOCKDOWN_KEY = JSON.stringify({ others: null, closed: null });

/** An error whose message is meant for Simon, returned to the page as is. */
/**
 * The runner a side chat's turn runs with: the asker's project and folder under the turn's own id (sideChatRunId). In a
 * container the id is the tag its pid file, environment and stop go by, so ending a reply ends that turn's processes
 * only, never the asker's or another side chat's (#575, code reviews of fix rounds 2 and 3).
 */
export function sideChatRunner(project: ProjectConfig, info: SessionInfo, runId: string, claude?: string): Runner {
  return project.runner === 'local' ? new LocalRunner(project, info.workDir, claude) : new DockerRunner(project, runId, info.workDir);
}

export class UserError extends Error {}

function projectInfo(p: StoredProject): ProjectInfo {
  const c = p.config;
  return {
    name: c.name,
    runner: c.runner,
    where: c.runner === 'local' ? c.path : `${c.container}:${c.pathInContainer}`,
    ...(c.runner === 'local' ? { path: c.path } : { container: c.container, pathInContainer: c.pathInContainer, user: c.user }),
    account: c.account ?? null,
    agent: c.agent ?? null,
    model: c.model ?? null,
    managerModel: c.managerModel ?? null,
    effort: c.effort ?? null,
    managerEffort: c.managerEffort ?? null,
    managerIdleStopMinutes: c.managerIdleStopMinutes ?? null,
    permissionMode: c.permissionMode ?? null,
    managerGrant: c.managerGrant ?? null,
    projectToolsUnasked: c.projectToolsUnasked ?? false,
    projectSettingsTools: c.projectSettingsTools ?? false,
    ...(c.runner === 'local' ? { antigravityWebSearch: c.antigravityWebSearch === true, antigravitySubagents: c.antigravitySubagents === true } : {}),
    publishUsageName: c.publishUsageName ?? false,
    usageRepo: c.usageRepo ?? null,
    profiles: { manager: c.profiles?.manager ?? null, session: c.profiles?.session ?? null },
    sensitive: { commandPatterns: c.sensitive.commandPatterns, pathPatterns: c.sensitive.pathPatterns, mcpTools: c.sensitive.mcpTools },
    devShipCommand: c.devShipCommand ?? null,
    tickets: c.tickets ?? null,
    questionTiers: tiersOf(c.questionTiers),
    chatColours: c.chatColours !== false,
    postMergeAnswers: c.postMergeAnswers === true,
    extraFolders: c.runner === 'local' ? c.extraFolders ?? [] : [],
    workflow: c.workflow ?? null,
    followFlow: c.followFlow !== false,
    worktreeSetup: c.worktreeSetup ?? null,
    flowChecks: c.flowChecks ?? {},
    managerId: p.managerId,
    createdAt: p.createdAt,
    colours: p.colours,
    lockdown: lockdownOf(c),
    skills: c.skills ?? {},
    skillSource: c.runner === 'local' ? c.skillSource ?? null : null,
    signature: c.signature ?? null,
    recordPosts: c.recordPosts !== false,
  };
}

/**
 * The real path a viewer link in `root` leads to (as readProjectFile reads it: #fragment dropped, maybe URL-encoded),
 * links resolved, or null when there is no such file; the read itself then says so. The native realpath gives the
 * long name and the case on disk on Windows, as the tree's checks use (Project-Ledung#474).
 */
function realTarget(root: string, link: string): string | null {
  let wanted = link.replace(/[?#].*$/, '');
  try {
    wanted = decodeURIComponent(wanted);
  } catch {
    // Not encoded; used as is, as readProjectFile does.
  }
  try {
    // From the root's real path by the same call readProjectFile uses, so ".." in the link means the same folder to both.
    return folderFs.realpathSync.native(path.resolve(folderFs.realpathSync(root), wanted));
  } catch (e) {
    // Never null, which skips the checks made with it (issue #840).
    heldFileError(e);
    return null;
  }
}

/** Is the real path `real` the folder `folder` or inside it? Native real paths on both sides, as the tree compares. */
function nativeWithin(folder: string, real: string): boolean {
  const at = folderFs.realpathKnown(folder) ?? path.resolve(folder);
  const rel = path.relative(at, real);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** The permissions.allow rules in a profile's inline settings, for Settings (question #708). */
function allowRules(settings: Record<string, unknown> | undefined): string[] {
  const allow = (settings?.permissions as { allow?: unknown } | undefined)?.allow;
  return Array.isArray(allow) ? allow.filter((r): r is string => typeof r === 'string') : [];
}

/** A profile's own MCP servers as Settings lists them: what each runs or reaches (review of #298). */
function mcpLines(profile: Profile): string[] {
  if (typeof profile.mcpServers !== 'object') return [];
  return Object.entries(profile.mcpServers).map(([name, s]) => `${name}: ${'url' in s ? s.url : [s.command, ...(s.args ?? [])].join(' ')}`);
}

/** A profile error with the workflow's profiles file problem after it, when that is why the profile is missing (#298). */
const withWarning = (message: string, profiles: EffectiveProfiles) => (profiles.warning ? `${message} ${profiles.warning}` : message);

/** An account as a session's chat names it (issue #395); null: the computer's own login. */
function accountLabel(account: string | null): string {
  return account ? `the account "${account}"` : "the computer's own login";
}

/** A permission request's input in one short line, for the chat (issue #395). */
export function shortRequest(input: Record<string, unknown>): string {
  const main = ['command', 'file_path', 'notebook_path', 'url', 'pattern', 'path', 'query'].map((k) => input[k]).find((v) => typeof v === 'string' && v.trim());
  const text = (typeof main === 'string' ? main : JSON.stringify(input)).replace(/\s+/g, ' ').trim();
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/** These settings on another account (issue #395); null: the computer's own login. */
function onAccount(project: ProjectConfig, account: string | null): ProjectConfig {
  const { account: _, ...rest } = project;
  return (account ? { ...rest, account } : rest) as ProjectConfig;
}

/** Where a project's sessions run, for its account's login folder. */
function placeOf(project: ProjectConfig): AccountPlace {
  return project.runner === 'docker' ? 'docker' : 'local';
}

/** A line cut at a word, with "…", for a title (acceptance round 1: "after 3 round"). */
function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[ ,;:]+$/, '')}…`;
}

/** The settings' own names in a helper's event line, as the page names them (acceptance round 1, check 16). */
const FIELD_WORDS: Record<string, string> = {
  model: 'model', managerModel: "manager's model", effort: 'effort', managerEffort: "manager's effort", permissionMode: 'permission mode',
  account: 'Claude account', managerGrant: "manager's grant", workflow: 'workflow', questionTiers: 'question tiers', sensitive: 'sensitive list',
  devShipCommand: 'dev ship command', tickets: 'tickets', publishUsageName: 'usage name', usageRepo: 'usage repository',
  managerIdleStopMinutes: "manager's idle stop",
};
function plainFields(line: string): string {
  const m = /^Saved (.+) for (".+")$/.exec(line);
  if (!m) return line;
  const words = m[1]!.split(', ').map((f) => FIELD_WORDS[f] ?? f);
  const list = words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0];
  return `Saved the ${list} of ${m[2]}`;
}
