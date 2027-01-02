// One live Claude Code session: drives it through the Agent SDK, stores every message,
// and holds permission prompts until Simon decides.
//
// Claude Code runs in a session host (src/host/), so the session survives a Ledung restart: on restart
// Ledung only detaches, and the next Ledung attaches again and gets what it missed. Messages are stored
// as they arrive from the host, each with its sequence number, in one write.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Options, Query, query, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { connectHost, type ConnectionHandlers, type HostConnection } from '../host/client.ts';
import { runWithInput, type Runner } from '../runners/runner.ts';
import type { SignInContext } from '../accounts/signin.ts';
import { LOGIN_ENV } from '../accounts/store.ts';
import type { HeldMessage, Store, StoredRefusedCall } from '../store/store.ts';
import type { CodexModelInfo, UsageStopInfo } from '../shared/protocol.ts';
import { promptUsageLine, windowName } from '../usage/stops.ts';
import type { AttachedSource, CompactingInfo, McpServerInfo, PermissionDecision, PermissionMode, PullRequestInfo, QuestionInfo, ServerEvent, SessionInfo, StoredMessage } from '../shared/protocol.ts';
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { AllowedNotes, describeRule, exactRule, rulesFromSuggestions, type GrantRule, type SuggestedUpdate } from './grants.ts';
import { ClaudeConnection, claudeOptions, claudeProvider, type ClaudeExtra } from '../providers/claude.ts';
import { agentById, agentCan, agentName, modelAgents, DEFAULT_AGENT, isDefaultAgent, unknownAgent, type AgentCapabilities } from '../shared/agents.ts';
import { PromptQueue, type AgentConnection, type AgentStart, type PermissionAnswer, type PermissionContext, type ProviderId } from '../providers/provider.ts';
import { APPROVALS_REVIEWER, CODEX_EFFORTS, codexProvider, codexToolsFingerprint, codexShellCommand, codexVersion, codexVersionProblem, readCodexVersion, type CodexExtra } from '../providers/codex.ts';
import { CODEX_NEWEST } from '../providers/codex-versions.ts';
import { acpProvider, type AcpExtra, type AcpSaved } from '../providers/acp.ts';
import { acpAgent, type AcpAgent } from '../providers/acp-agents.ts';
import { ACP_INTERNAL_TYPES, AcpMessages } from '../providers/acp-messages.ts';
import { AcpToolServer } from '../providers/acp-tools.ts';
import { writeFileSafely } from '../platform/safe-write.ts';
import { nativeWithin } from './save-file.ts';
import { checkVibeWalls, findVibe, inGitHistory, VIBE_WALLS_NOTE, vibeEnv, vibeFolder, vibeHome, vibeHookCommand, vibeProfile, vibeSignIn, walled, writeVibeHome, type VibeSettings, type VibeWalls } from '../providers/vibe.ts';
import { foldersAbove, openedPath, spellings } from '../providers/vibe-hook.ts';
import { vibeFixed } from '../providers/vibe-fixed.ts';
import { HOOK_LIMIT_SECONDS, ANTIGRAVITY_ARGS, ANTIGRAVITY_KEEPS_FILES, ANTIGRAVITY_KEY_VAR, ANTIGRAVITY_MODEL, antigravityTold, antigravityClosed, antigravityEnv, antigravityHome, antigravityHookCommand, antigravityProjectSetup, checkAntigravityHook, confirmAntigravityHome, findAntigravity, writeAntigravityHome, type AntigravitySettings } from '../providers/antigravity.ts';
import { hookLetOn, readSeen, seenFile, type AntigravityHookState, type SeenCall } from '../providers/antigravity-hook.ts';
import { VIBE_WRITES_TOLD, vibeWrites } from '../providers/vibe-writes.ts';
import { appearedNote, applyWalls, checkWindowsWalls, lowFolders, openDisks, openPlacesNote, OtherProjectRuns, ownPipe, programsInside, releaseWalls, VIBE_HOME_MAX, VIBE_WINDOWS_NOTE, VIBE_WINDOWS_TOLD, type VibeShell, vibeShell, vibeWindowsEnv, vibeWindowsHook, vibeWindowsSignIn, wallsProgram, windowsWalled, writeWindowsPlan } from '../providers/vibe-windows.ts';
import type { LedungToolSet } from '../providers/tools.ts';
import {
  buildDelivery, CLEAR_NOTE_SOURCE, COMPACT_ALERT_MINUTES, compactCommand, compactRequester, isClear, isCompact, isRestart, parseClear, promptContextLine,
  newProjectMode, type CompactOutcome, type Management, type ShotInput,
} from './management.ts';
import { matchSensitive, mergeAnswered, onlyMerge, pinMergeRepo, routePermission, runsMergeCleanup, sensitiveHookOutput, type MatchOptions, type SensitiveRules } from './sensitive.ts';
import { promptTimeLine } from './elapsed.ts';
import { settingsAction, wordsFor, type Word } from './word.ts';
import { promptAwayLine, classify, CLASSIFIER_REFUSED, decide as awayDecide, KIND_NAMES, mergeWithoutReview, FLOOR_TIMEOUT_MS, formatLog, orderedMergeFloors, type Away, type AwayDecision, type Floor, type ViewPr } from './away.ts';
import type { AwayInfo } from '../shared/protocol.ts';
import { deskQuestion, keepsItsShape, questionText, signsOff, type QuestionDetails, type RefusalDetails } from '../shared/questions.ts';
import { CODEX_ACCOUNT, compactionUsage, contextAfterCompact, usageAccount, UsageRecorder, type SessionFacts } from '../usage/recorder.ts';
import { findTickets } from '../usage/links.ts';
import { acceptedMergeReview, heldBackAt } from './merge-review.ts';
import { isPullRequest } from './merge-record.ts';
import { AwayMerges, type AwayMergePorts } from './away-merge.ts';
import { projectRepo, type PrSource, type PullRequestPoller } from './pr-poll.ts';
import { helperTools, type HelperHandlers } from './helper-tools.ts';
import { helperInstructions, helperSkillAllowed, MODE_WORDS } from './helper.ts';
import { REFRESH_REQUESTER, instructionsFingerprint } from './instructions-refresh.ts';
import { CONTEXT_TOOLS, instructions, LEDUNG_SERVER, LEDUNG_TOOLS, ledungTools, MCP_LIMIT_ENV, mcpLimitFor, BASICS_TOOLS, BOARD_PROPOSAL_TOOLS, LEDUNG_SETTING_TOOLS, NEW_PROJECT_TOOLS, SETTINGS_CHANGE_RULE, SETTINGS_CHANGE_TOOLS, SETTINGS_TOOLS, USAGE_PUBLISH_TOOLS, USER_APPROVED_TOOLS, RUN_START_TOOLS, UPDATE_TOOLS, type BoardHandlers, type ManagerHandlers, type ProposeHandlers, type ReachHandlers, type RunHandlers, type ToolHandlers } from './tools.ts';
import type { Boards } from '../board/boards.ts';
import { commandKinds, detaches, heavyKinds } from '../resources/commands.ts';
import { RESOURCE_SOURCE, type ReserveArgs } from '../resources/book.ts';
import { FRESH_FACTS, pauseReason, waitingDeliveries, type IdleState } from './idle.ts';
import { atWork, emptyTurnError, firstTaskStep, hasBegun, newFirstTask, promptStopped, type FirstTask } from './first-task.ts';
import { skillsFromFiles, skillsOff, withSkillsOff, type SkillChoices } from './skills.ts';
import { copySkills, deliveryNote, projectSkills, skillCopyDir, skillsToDeliver, type ProjectSkillSource, type SkillAgent, type SkillCopy } from './project-skills.ts';
import { withLearned, type LearnedTools } from './manager-tools.ts';
import { needsPluginIds, parseSettingsFile, pluginIdsIn, profileOptions, settingsFilePath, type Profile } from './profiles.ts';
import { workflowInstructions, type ProjectWorkflow } from './workflow.ts';
import { devShipMismatch, devShipWarning, type DevShipMismatch } from './dev-ship.ts';
import { workflowLines } from './flow-files.ts';
import { promptNudges } from './workflow-nudges.ts';
import { readInsideProject, readStartReadingFile, sessionStartText } from './start-reading.ts';
import { RemoteControl } from './remote-control.ts';
import { McpError, mcpServerList, mcpServers, mcpToolDescriptions, reconnectMcp } from './mcp.ts';
import { bodyHash, signTrackerBody, stringFields, targetOf, urlIn, writeToolsOf, type ListedServer, type TrackerPost, type WriteTool } from './trackers.ts';
import { isShell, mcpParts } from '../shared/tool-call.ts';
import { boundarySettings, withBoundary } from './boundary.ts';
import { attributionSetting, modelDisplayName, standInTexts, trackerText, type SignatureLaunch } from '../shared/signature.ts';
import { installStandIn, updateStandIn, withStandIn } from '../gh/install.ts';
import type { StandInSession } from '../gh/stand-in.ts';
import type { BrowserHandlers } from './browser-tools.ts';
import { airgapEnvironment, airgapSettings, airgapTempFolder, makeAirgapTempFolder, othersSettings, versionProblem, withAirgapSettings, withOthersSettings } from '../projects/lockdown.ts';
import { acpToolsEntry, antigravityHookEntry, appDir, codexHookEntry, userDataDir, vibeHookEntry } from '../platform/paths.ts';
import { CODEX_INTERNAL_TYPES, CodexConnection, codexMessage } from '../providers/codex.ts';
import { CODEX_RELOAD_NOTE, codexMcpServers } from '../providers/codex-mcp.ts';
import { canaryFile, codexDenied, codexEnv, codexHookRuns, codexHookTrust, codexRefusal, ELEVATED_SANDBOX_MISSING, elevatedSandboxHelp, findCodex, runCodexJob, runCodexJudge, sandboxCheck, savedWindowsSandbox, signedIn, signInHelp, windowsShortPath, type CodexResult, type CodexSettings } from '../runners/codex-job.ts';
import {
  APPROVED_READ, approvedReadManagerRefusal, approvedReadRefusal, CODEX_UNSEEN_NOTE, codexHoldsNote, codexHomeOf, codexSearchCutNote, codexStartRefusal, codexTrustedFolders, codexUserConfig, MAX_ENTRIES, SESSION_PROFILE, sensitiveFiles, sessionDenied,
  sessionProfileArgs, untrustArgs, untrustNote, userConfigRefusal,
} from '../providers/codex-profile.ts';
import { MERGE_PATTERN } from '../shared/sensitive-suggestions.ts';
import { heldFile, HOOK_STATE_VAR, hookCommand, hookFlag, hookLauncher, hookTrustFlag, takeHeld, WINDOWS_PLAIN_PATH, writeHookLauncher, writeHookState, type HeldCommand } from '../providers/codex-hook.ts';
import { judgedCall, judgeInputCut, judgePrompt, JUDGE_INPUT_MAX, JUDGE_SCHEMA, parseVerdict, type Judge, type JudgeRequest, type JudgeVerdict } from './judge.ts';
import { acpInstructions, acpInstructionsNote, acpPassedFiles, antigravityPassedFiles, claudeAgentsAppend, codexDeveloperInstructions, codexInstructionsNote, codexPassedFiles, type PassedFile } from '../providers/agent-instructions.ts';
import { startShell, SHELL_TIMEOUT_MS, type ShellKind, type ShellRun } from '../runners/shell-run.ts';
import { bashModeText } from './bang.ts';
import type { SessionSecrets } from '../secrets/live.ts';
import { localSecretsDir, oldLocalSecretsDir } from '../secrets/runtime.ts';
import type { LaunchSecrets } from '../runners/runner.ts';
import { SECRET_FOR_CLAUDE_START, SECRET_RULE, type SecretInfo } from '../shared/secrets.ts';
import { conversationBefore } from './earlier.ts';
import { attachSources, type SourceContext } from './sources.ts';
import type { SessionRole, ShellBlock } from '../shared/protocol.ts';
import { CHATS, effortLevel, MODEL_CHOICES, type EffortLevel } from '../shared/protocol.ts';
import { exercisedLine, exercisedReport } from '../platform/exercised.ts';
import { CARRY_SCAN, carryText, personsLastWords } from './clear-carry.ts';
import { allowedCallText, alwaysOffer, askedMessage, callText, classifierReason, closeRefusalQuestions, declinedMessage, guardedWrite, heldMessage, MANAGER_DECLINED_TOOLS, ONCE_ACTION, ONCE_GRANT_MS, onceGrant, refusalOf, refusalQuestion, SANDBOX_NETWORK, sameCall, saysBlocked } from './refusals.ts';
import { canonical, orderNote, type Orders } from './orders.ts';
import type { ChatImages, ImageBlock } from './chat-images.ts';
import { heldImageNames, heldText } from '../store/store.ts';
import { onToolServerConnected, STALE_TOOLS_NOTE, toolSchemaHash } from './tool-schema.ts';
import { folderFs, unanswered } from '../platform/folder-fs.ts';

/** The EXERCISED line of issue #164, once per run. */
let staleToolsExercised = false;
/** A Vibe session on Windows ran behind its walls, logged once per Ledung run (issue #848). */
let vibeWindowsExercised = false;
let antigravityKeepsExercised = false;
/** The EXERCISED line of issue #369, once per run. */
let sourcesExercised = false;
/** The EXERCISED line of issue #405, once per run. */
let nudgesExercised = false;
/** The EXERCISED line of issues #143 and #144, once per run. */
let pinnedMergeExercised = false;
/** The EXERCISED line of issue #145, once per run. */
let otherRefusalExercised = false;
/** The EXERCISED line of issue #146, once per run. */
let kindDroppedExercised = false;
/** The EXERCISED line of Project-Ledung#470, once per run. */
let byHandExercised = false;
/** The EXERCISED line of issue #150, once per run. */
let subagentGrantExercised = false;
/** A merge by GitHub's CLI (sensitive-suggestions.ts): a Codex manager's is never judged (#606). */
const MERGE_RE = new RegExp(MERGE_PATTERN);
/** The stale-tools note for a Codex worker (#606): Codex takes tools only when a thread starts, so a resume can't help. */

export const CODEX_STALE_TOOLS_NOTE =
  "Ledung was updated after this Codex thread's tools were loaded, so your Ledung tools may lack new parameters or tools. Codex takes tools only when a thread starts, so a restart or resume keeps the old ones: a clear (clear_self) or a new session brings the new tools.";
/** A Codex manager's away line about merges (#606): the form away mode runs one in, which Codex must send itself. */
export const CODEX_AWAY_MERGE_LINE = 'Send a merge as `gh pr merge <PR link> --match-head-commit <head sha>`: away mode runs one only pinned to the head its floors were read at, and Ledung tells you the exact command when yours differs.';
/** Why a Codex turn Pause interrupted is not done (issue #609): the manager's note waits, as for background work. */
const PAUSED_TURN = 'it was paused mid-turn and picks up where it stopped when resumed';
/**
 * How long Ledung's allow of a command its hook held lets that exact command past the hook (issue #631): Codex may run
 * it in its sandbox first and then ask to run it outside, two calls the hook sees for one.
 */
export const HOOK_ALLOW_MS = 10 * 60_000;
/** The request id a held command's routing carries (issue #631), so its question is marked as the hook's. */
const HOOK_REQUEST = 'codex-hook:';
/** How long the end of an away merge waits for its run to move (issue #210). */
const AWAY_MERGE_HOLD_MS = 15_000;

/** Notes for after a call, one per line; undefined when there are none. */
function joinNotes(...notes: (string | undefined)[]): string | undefined {
  const given = notes.filter((n): n is string => !!n);
  return given.length ? given.join('\n') : undefined;
}

/**
 * What a Codex session is told on Resume after Pause interrupted its turn (#609). A call whose approval prompt the
 * pause withdrew never ran, and is named so: told only "may still have finished", a real Codex took it as done and
 * skipped it (issue #679). A command that was running may have finished, as before.
 */
export function pausedTurnNote(by: string, withdrawn: readonly string[]): string {
  const start = `${by} paused you while you were working, and Ledung interrupted your turn there.`;
  const end = 'You are going on again now: pick up where you stopped.';
  if (!withdrawn.length) return `${start} A command that was running then may still have finished. ${end}`;
  const what = withdrawn.length === 1
    ? `The call ${withdrawn[0]} was waiting for approval then and did not run: the pause withdrew it.`
    : `These were waiting for approval then and did not run, since the pause withdrew them: ${withdrawn.join('; ')}.`;
  return `${start} ${what} Run ${withdrawn.length === 1 ? 'it' : 'them'} again if still needed. Any other command that was running then may still have finished. ${end}`;
}

/**
 * True for a subagent's call (the hook input's agent_id): a grant on the person's word never covers it, nor is used up
 * by it; it is asked as usual (Martin 2026-11-06, Ledung question #618, issue #150).
 */
function subagentCall(agentId: unknown, grant: string): boolean {
  if (!agentId) return false;
  if (!subagentGrantExercised) {
    subagentGrantExercised = true;
    exercisedLine(`EXERCISED #150 a subagent's call kept off the person's-word grants (first at ${grant})`);
  }
  return true;
}

/**
 * The hook's answer when Ledung would allow a call only as another command, for an agent that runs only what it asked
 * (a Codex session, issue #604): refused, naming the command, with nothing taken or recorded as allowed (self-check
 * finding 2).
 */
function pinnedOnly(command: string): Record<string, unknown> {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `Ledung allows this only as exactly \`${command}\`. Ask for that command, as it is.` } };
}

/**
 * A call's input with an allowed merge's command pinned (issues #143, #144); unchanged for anything else. Every path
 * away mode allows a merge on runs this, never the command as sent.
 */
export function pinnedInput(input: Record<string, unknown>, decision: Pick<AwayDecision, 'command'>): Record<string, unknown> {
  return decision.command ? { ...input, command: decision.command } : input;
}

/**
 * The folder the session's shell stands in, when it is the project folder or inside it; otherwise null (issue #143).
 * Both are compared as they really are on disk where they can be read (a local session), and as given otherwise (a
 * container's folders): a folder that can't be shown inside is outside, which holds the merge.
 */
export async function shellFolderInside(projectFolder: string, shellFolder: string): Promise<string | null> {
  // One that doesn't answer (issue #840) can't be shown inside either.
  const real = (f: string) => folderFs.promises.realpath(f).catch((e) => (unanswered(e) ? null : f));
  const [project, shell] = await Promise.all([real(projectFolder), real(shellFolder)]);
  if (project === null || shell === null) return null;
  // A container's folders are POSIX paths, whatever this computer is; a Windows folder starts with a drive or \\.
  const p = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(project) ? path.win32 : path.posix;
  if (!p.isAbsolute(project) || !p.isAbsolute(shell)) return null;
  const rel = p.relative(project, shell);
  return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel)) ? shellFolder : null;
}

/** The limit on working sessions (step 6), as a session sees it. */
/**
 * Where the person typed a message (issue #765): true on this computer's own page, 'public' on a page signed in
 * through the public name, false not on a page (Ledung's own sends for them).
 */
export type TypedOn = boolean | 'public';

export interface TurnGate {
  /** May this session start a turn now? If not, it waits in line (status 'queued'). */
  mayStart(id: string): boolean;
  /** A turn started or ended: for measuring, and to let the next in line start. */
  started(id: string, trigger: string, at?: number): void;
  /** waits: the spans a tool call waited on a pause or a usage stop, which are not work (issue #254). */
  ended(id: string, commands: string[], waits?: [number, number][]): void;
  /** The usage stop holding this session's account (issue #278): no new turn starts, as when paused. */
  usageHold?(id: string): UsageStopInfo | undefined;
  /** A session stopped counting as working without ending its turn (held at a tool call): the line may move. */
  freed?(): void;
  /** Every usage stop and where it stands, for a manager's prompt line. */
  usageStops?(): UsageStopInfo[];
  /** The models a Codex session's model/list offered (issue #580), for the page's lists. */
  codexModels?(models: CodexModelInfo[]): void;
  /** Resource limits (docs/steps/resource-limits.md): the reserve and release tools, for this session only. */
  reserve?(id: string, args: ReserveArgs): string;
  release?(id: string): string;
  /** This PC's thread count and its GPUs' names, for reserve's description. */
  resourceFacts?(): { threads: number; gpus: string[] };
  /** A job of this session is over its share: no new turn from others, no new reservation (open choice 1). */
  resourceHeld?(id: string): boolean;
  /** Stops the session and resumes its conversation in a new process (restart_self, issue #597). */
  restart?(id: string): void;
  /** A shell call with these kinds starts and ends: for learning what is heavy and how long a kind takes (R4). */
  callStarted?(id: string, callId: string, kinds: string[], background: boolean, detached?: boolean, command?: string): void;
  /** The session's reservation waits in line or has its go unused (round 2): it is never stopped for being idle. */
  passWaits?(id: string): 'waiting' | 'ready' | null;
  callEnded?(id: string, callId: string): void;
}

/** The tools that run shell commands, for the heavy-command check. */
const SHELL_TOOLS = ['Bash', 'PowerShell', 'Monitor'];

export const PERMISSION_MODE_LABELS: Record<PermissionMode, string> = {
  default: 'Ask',
  acceptEdits: 'Accept edits',
  auto: 'Auto',
  plan: 'Plan',
};

/** Lines from Claude Code that are protocol or noise, not history. */
const NOT_STORED_TYPES = new Set(['control_request', 'control_response', 'control_cancel_request', 'keep_alive', 'stream_event', 'rate_limit_event']);
const NOT_STORED_SYSTEM = new Set(['thinking_tokens']);
/** Ledung's tool server: in Ledung, never Claude Code's to reconnect (issue #118). */
const OWN_SERVERS = [LEDUNG_SERVER];

/** What comes with a permission request (src/providers/provider.ts). */
type PermissionOpts = PermissionContext;

interface PendingPermission {
  toolName: string;
  input: Record<string, unknown>;
  resolve: (result: PermissionAnswer) => void;
  /** The agent's suggested rules for "don't ask again". */
  suggestions?: readonly SuggestedUpdate[];
  /** Sensitive requests are allowed once at most. */
  sensitive: boolean;
  /** The call it is about, so the note after it can say who allowed it. */
  toolUseID?: string;
  /** The agent offers no "allow for this session" for it (a Codex approval, issue #579): Allow once only. */
  noSession?: boolean;
}

/** What the skill picker chose for a session (#300): its role, Settings' defaults and its project's own. */
export interface SessionSkills {
  role: SessionRole;
  defaults: SkillChoices;
  project: SkillChoices | undefined;
}

/**
 * The Ledung Helper's start_run hook (#600): refused, asked of the person (a run whose steps start sessions), or let
 * through; `rule` is what its approval card says, `approved` notes the person's Allow for the tool to check.
 */
export interface HelperRunStart {
  decide(raw: unknown): Promise<{ deny: string } | { ask: string } | { allow: true }>;
  rule(raw: unknown): string;
  approved(raw: unknown): void;
}

export interface SessionOptions {
  info: SessionInfo;
  runner: Runner;
  store: Store;
  publish: (event: ServerEvent) => void;
  /** A model chosen for this one session; always wins. */
  model?: string;
  /** The project's default model: used unless the profile's settings file names a model. */
  defaultModel?: string;
  /** An effort chosen for this one session (issue #202); always wins. */
  effort?: EffortLevel;
  /** The project's default effort: used unless the profile's settings file names one. */
  defaultEffort?: EffortLevel;
  /** Claude Code session id to resume in a new host. */
  resume?: string;
  /** Attach to the host already running this session (after a Ledung restart). */
  attachTo?: string;
  /** How sessions refer to the person using Ledung ("Simon"). */
  userName: string;
  management: Management;
  /** For a manager: what its project allows it to decide on the user's behalf. */
  grant?: string;
  /** The project's workflow, if it follows one (issue #21). */
  workflow?: ProjectWorkflow | null;
  /** For a manager: what it is told about its project's flow (issue #310), or null when there is none; asked at every start and resume. */
  flow?: () => Promise<string | null>;
  /** The run tools (workflow part 3), bound to this session, or null when its project has no flow or doesn't follow it; asked at every start and resume. */
  runs?: () => Promise<RunHandlers | null>;
  /** For a manager whose project follows its workflow: flow_propose (part 3e). */
  propose?: ProposeHandlers | null;
  /** Ledung's own plugin folders for this session (part 3e: the "workflow building" skill), loaded whatever its profile. */
  ledungPlugins?: string[];
  /**
   * The Ledung Helper (docs/steps/ledung-helper.md): its own tools in place of every session and manager tool, Claude
   * Code's built-in tools cut to `builtInTools`, and a line at each prompt (the setup's step). `runStart`: its
   * start_run's hook (#600); `update`: its update_ledung's (#717), which always asks.
   */
  helper?:{ handlers: HelperHandlers; builtInTools: string[]; promptLine: () => string; runStart?: HelperRunStart; update?: HelperRunStart } | null;
  /** The project's sensitive patterns (the built-in ones always apply too). */
  sensitive?: Partial<SensitiveRules>;
  /** The managers' project tools run unasked instead of always going to the user (issue #37; opt-in of 2026-10-14). */
  projectToolsUnasked?: boolean;
  /** The project's ticket pattern (step 5c). */
  tickets?: { pattern: string; url: string };
  /** The project teaches its sessions the colour notation (issue #537); none: on. */
  chatColours?: boolean;
  /** Away mode (issue #35), and the project's dev ship command it may let through. */
  away?: Away;
  devShip?: string | null;
  /** A manager's check of the documented dev ship command (issue #263), for the project page; null: it matches. */
  devShipChecked?: (mismatch: DevShipMismatch | null) => void;
  /** Orders on record (issue #105): the person's word allows an ordered command here. */
  orders?: Orders;
  gate: TurnGate;
  /** The project's Claude account: its name, and the login it puts in the environment (P3). */
  account?: { name: string; env: Record<string, string> } | null;
  /**
   * Whether Claude Code is signed in for its account (issue #333), checked on every start in the session's
   * folder with the settings it gets: refuse with how to sign in, warn and go on when it couldn't tell, or null.
   */
  signInRefusal?: (where: SignInContext) => Promise<{ refuse: string } | { warn: string } | null>;
  /** What it gets of the user's own setup (#20); none: everything (full). */
  profile?: Profile;
  /** Plugin ids turned off whatever the profile where installed (the workflow's and the config's pluginsOff, issues #265, #298). */
  pluginsOff?: string[];
  /**
   * The tools managers learn (issue #431). `limit`: for a manager whose workflow turns it on, what it leaves out of the
   * installed plugins and the user's servers, asked at each start and resume (null: nothing). `noteCalls`: its tool
   * calls go in the record (a manager here). `noteInit`: the user's servers it started with go in the record.
   */
  learnedTools?: { limit?: (installed: string[]) => LearnedTools | null; noteCalls?: (content: unknown) => void; noteInit?: (servers: unknown) => void };
  /** Which of the user's own skills it gets (#300); null or none: all of them (chats). */
  skills?: SessionSkills | null;
  /**
   * The project's skills setting (issue #610): the other agent's project skills it lacks are copied for it at each start
   * (project-skills.ts). Null or none: nothing is copied (chats, the Ledung Helper, a container project).
   */
  projectSkills?: ProjectSkillSource | null;
  /** Remote Control's name in the Claude app, for a manager (#19); null: no Remote Control. */
  remoteControl?: string | null;
  /** The message boards, for a manager whose project has the board on (decision 9); the tools go to its project's board. */
  board?: Boards | null;
  /** Opens the Claude Code session; default: the SDK's query. A test passes a stand-in to drive start() (#49). */
  query?: typeof query;
  /** While another project is locked: its folders kept from this session (issue #109); null: none locked. */
  lockdown?: ReturnType<typeof othersSettings>;
  /**
   * Its project is in lockdown level B, nearly air-gapped (issue #109): the hosts its shell may reach, the
   * folders whose Claude Code settings it can't change, and whether its shell runs in the sandbox (on
   * this computer; a container is its own wall). null: not level B.
   */
  airgap?: { network: string[]; folders: string[]; sandbox: boolean } | null;
  /** A merge away mode let through may move a run (issue #210); none: no runs to move (chats, the Ledung Helper). */
  awayMerged?: { waiting(): boolean; merged: AwayMergePorts['merged'] } | null;
  /** The one pull request poll, in the session manager (issue #252); none: the branch's pull request isn't looked up. */
  pullRequests?: Pick<PullRequestPoller, 'watch' | 'forget'> | null;
  /**
   * The folder the session works in now, when it can move itself into a worktree (issue #902): asked at each look, as it
   * can enter or leave one, or the worktree can be removed, between two. None: the folder it was started in.
   */
  folderNow?: () => Promise<string>;
  /** Its locked secrets (issue #468); none: no secrets reach it. */
  secrets?: SessionSecrets | null;
  /** The person's images sent with their messages (issue #128); none: messages carry no images. */
  images?: ChatImages | null;
  /**
   * Its project's signature (issue #513), read at each start and when it changes; null or none: Claude Code's own
   * lines, as before (chats, the Ledung Helper).
   */
  signature?: (() => Promise<SignatureLaunch>) | null;
  /** A tracker tool's field is newly waiting for the person's choice in this project (issue #513 part 3): its badge. */
  trackerAsked?: ((project: string) => void) | null;
  /** It ended (issue #513 part 4): the Outbox reads its stand-in gh's journal and removes its folder. */
  ended?: (() => void) | null;
  /**
   * Codex jobs (issue #573): the config's settings as they are now, and the other projects' locked folders a job is
   * kept from; both read at each call. None: no codex_job tool (the Ledung Helper).
   */
  codex?: { settings: () => CodexSettings; lockedFolders: () => string[] } | null;
  /** Mistral Vibe's settings and the locked folders its sessions are kept from (issue #844), as `codex`; none: no such session. */
  vibe?: { settings: () => VibeSettings; lockedFolders: () => string[]; /** The project's folder as Ledung has it; the session's own can be another. */ projectFolder?: () => string | null; /** The project's folders and those of all projects (linkOfSession in vibe-way.ts). */ folders?: () => { own: string[]; all: string[] }; /** The programs the config names by a full path. */ programs?: () => string[]; /** The files that say what other sessions of the project run. */ settingsFiles?: () => string[]; /** The shell for commands on Windows ("windowsShell"). */ shell?: () => 'bash' | 'powershell' } | null;
  /**
   * Google's Antigravity (issue #931): its settings, the API key it runs with (throws with how to give it), whether this
   * project keeps files from its sessions, and what else its settings allow. All read as they are now.
   */
  antigravity?: { settings: () => AntigravitySettings; /** Takes the key out. */ blank: <T>(data: T) => T; key: () => Promise<string>; keepsFiles: (rules: Partial<SensitiveRules>) => boolean; allows: () => { webSearch: boolean; subagents: boolean } } | null;
  /** The browser in the side panel (issue #749); null or left out: no browser tools (lockdown at launch, the Helper). */
  browser?: Omit<BrowserHandlers, 'session'> | null;
  /**
   * The judge of a Codex manager's ordinary approvals (issue #606, judge.ts); left out: Codex itself, one `codex exec`
   * per approval (runCodexJudge). Given by tests.
   */
  judge?: Judge;
  /** The system and #603's per-system record the start checks (issue #606); left out: this computer's. Given by tests. */
  approvedRead?: { platform: NodeJS.Platform; proofs: typeof APPROVED_READ };
  /** The system a Codex session's commands are read for (issue #633: its PowerShell wrapper only on Windows); left out: this computer's. Given by tests. */
  codexPlatform?: NodeJS.Platform;
}

/** A PreToolUse answer that refuses the call. */
export function isDenial(out: Record<string, unknown>): boolean {
  return (out.hookSpecificOutput as { permissionDecision?: unknown } | undefined)?.permissionDecision === 'deny';
}

/**
 * A PreToolUse answer that carries a tracker call's signed input (issue #513 part 3): an allow or an ask keeps its
 * decision and gets the signed field (over any input of its own), and no decision becomes the input alone, which
 * Claude Code's own permission check then sees signed (the design's check 1).
 */
export function withSignedInput(out: Record<string, unknown>, signed: { input: Record<string, unknown>; field: string }): Record<string, unknown> {
  const own = out.hookSpecificOutput as Record<string, unknown> | undefined;
  if (!own) return { ...out, hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: signed.input } };
  const before = own.updatedInput as Record<string, unknown> | undefined;
  return { ...out, hookSpecificOutput: { ...own, updatedInput: before ? { ...before, [signed.field]: signed.input[signed.field] } : signed.input } };
}

/** The environment for Claude Code: Ledung's, with the project's account login instead of any other,
 *  and the tool server limit raised so that Ledung's instructions arrive whole (issue #32). */
export function claudeEnvironment(
  base: NodeJS.ProcessEnv, accountEnv: Record<string, string> | undefined, ledungInstructions: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !(accountEnv && LOGIN_ENV.includes(k))) env[k] = v;
  return { ...env, ...accountEnv, [MCP_LIMIT_ENV]: mcpLimitFor(ledungInstructions, base[MCP_LIMIT_ENV]) };
}

/** A model asked of a Codex session, without Claude Code's names (opus, sonnet, haiku), which Codex refuses (#579). */
function codexModel(model: string | null | undefined): string | undefined {
  return model && !(MODEL_CHOICES as readonly string[]).includes(model) ? model : undefined;
}

export class Session {
  readonly id: string;
  private readonly runner: Runner;
  private readonly store: Store;
  private readonly publish: (event: ServerEvent) => void;
  /** Its own model, changed by the sidebar menu's Change model; undefined: the project's default. */
  private model: string | undefined;
  private readonly defaultModel: string | undefined;
  /** Its own effort (issue #202), changed by the sidebar menu's Effort; undefined: the project's default. */
  private effort: EffortLevel | undefined;
  private readonly defaultEffort: EffortLevel | undefined;
  /**
   * The level this launch's history last said Claude Code runs it with (null: none reported); undefined: nothing
   * said yet, or the effort was changed since. A report that differs from it is said, so the line follows the level.
   */
  private effortSaid: EffortLevel | null | undefined;
  private readonly resume: string | undefined;
  private readonly attachTo: string | undefined;
  /** When this session's Claude Code process was launched; 0 when reattached to one launched before (restart_self, #597). */
  private readonly launchedAt: number;
  /**
   * The messages this process took, as they went in (a locked secret as Claude reads it, its images by name): the
   * Helper's fresh start hands them to the next process when Claude Code refused this one's conversation (#716).
   */
  private readonly tookInput: HeldMessage[] = [];
  /** The watch on a new session until its agent's first word (issue #826); null: it began, or was not new. */
  private firstTask: FirstTask | null = null;
  /** The chat was told a restart waits for a "!" command (restart_self, #597). */
  private restartWaitSaid = false;
  private readonly userName: string;
  private readonly management: Management;
  private readonly grant: string | undefined;
  private readonly chatColours: boolean;
  private readonly workflow: ProjectWorkflow | null;
  /** The nudges file's problem this session was last told of, so it is told once, not every prompt (issue #405). */
  private nudgesProblemTold: string | null = null;
  /** Whether this launch's first prompt still owes the start-reading list, its own SessionStart never having reached the hook (#469). */
  private startReadingPending = false;
  /** The person's last messages a Codex clear owes its next prompt, taken at the clear (issue #705); null: none owed. */
  private clearCarryPending: string | null = null;
  private readonly flow: (() => Promise<string | null>) | null;
  private readonly runs: (() => Promise<RunHandlers | null>) | null;
  private readonly propose: ProposeHandlers | null;
  private readonly ledungPlugins: string[];
  private readonly helper: SessionOptions['helper'];
  /** The project's sensitive list, replaced while it runs when the project's list changes (setSensitive, issue #650). */
  private sensitiveRules: Partial<SensitiveRules>;
  private readonly alwaysAsked: readonly string[];
  private readonly ticketConfig: { pattern: string; url: string } | undefined;
  private readonly away: Away | undefined;
  private readonly orders: Orders | null;
  /** Calls let through by an order, by tool use id, so the end of the run is recorded on it (issue #105). */
  private readonly orderedRuns = new Map<string, number>();
  /** Merges away mode let through, until GitHub says they are merged (issue #210); null: no runs to move. */
  private readonly awayMerges: AwayMerges | null;
  private readonly devShip: string | null;
  /** The documented dev ship command its pattern doesn't take, as its start found (issue #263). */
  private devShipOff: DevShipMismatch | null = null;
  private readonly devShipChecked: SessionOptions['devShipChecked'];
  private readonly pullRequests: SessionOptions['pullRequests'];
  private readonly folderNow: SessionOptions['folderNow'];
  /** Ends a clear's countdown (clear_session). */
  private clearTimer: NodeJS.Timeout | null = null;
  private readonly input = new PromptQueue();
  /** The last thing the session said this turn, for its manager's update. */
  private lastReply = '';
  /** It asked a question this turn: the question itself already tells the manager. */
  private askedThisTurn = false;
  /** Who allowed a call, for the note after it (issue #18). */
  private readonly allowedBy = new AllowedNotes();
  /** The latest tool calls by id, so a refusal in a tool result can be shown with its exact input (issue #104). */
  private readonly toolCalls = new Map<string, { toolName: string; input: Record<string, unknown> }>();
  /** Tool results that were no error, counted (issue #548): a refused call with none after it left the session stuck. */
  private ranSeq = 0;
  /** The count when each refused call of the turn was refused, by its record's id (issue #548). */
  private readonly refusedSeq = new Map<number, number>();
  /** A call has run in this turn (review of PR #549, finding 3): a question it ended an earlier turn stuck on moved on. */
  private ranInTurn = false;
  /**
   * What the session's other MCP servers' tools do, by full tool name, from Claude Code's list (issue #399): asked for
   * once per server, when the session first calls one of its tools, so a refusal seconds later can say it.
   */
  private readonly mcpDescriptions = new Map<string, string>();
  /** What this session's own Ledung tools do, by short name, from the tool server it built (issue #399). */
  private ownDescriptions = new Map<string, string>();
  private readonly mcpDescribed = new Set<string>();
  /**
   * Away mode's decisions on merges taken in the PreToolUse hook (issue #133), by tool use id: onPermission uses a held
   * one rather than asking GitHub and recording it again, and a refusal that comes anyway reads the floors from it.
   */
  private readonly awayDecided = new Map<string, AwayDecision>();
  /**
   * Where the shell stood for each Bash call, from its PreToolUse hook, by tool use id (issue #143): a merge that names
   * no repository is read there, where gh would resolve it, also when it is judged later at the prompt or a refusal.
   */
  private readonly shellFolders = new Map<string, string>();
  /** Refused merges already put in the away log instead of asked (issue #133): a replayed refusal adds nothing. */
  private readonly awayRefusals = new Set<string>();
  /** The calls an Allow once let through, by tool use id, with the question it came from (Project-Ledung#470). */
  private readonly onceUsedBy = new Map<string, number>();
  /** Context to attach to a delivered message, by its exact text, picked up by the UserPromptSubmit hook. */
  private readonly contextFor = new Map<string, string>();
  private readonly usage = new UsageRecorder();
  private branch: string | null = null;
  private readonly pending = new Map<string, PendingPermission>();
  /** The running agent (issue #578): Claude Code (whose SDK handle serves what only Claude Code has) or Codex (#579). */
  private agent: AgentConnection | null = null;
  /** Which agent runs this session (issue #579); fixed for the session's life. */
  private readonly provider: ProviderId;
  /** What its agent can do (shared/agents.ts): nothing, for an agent this Ledung doesn't know (issue #844). */
  private readonly can: AgentCapabilities;
  /** The Codex program this start found (codexPreflight). */
  private codexProgram: string | null = null;
  /** The transcript has had this session's note on its approvals (codexHoldsNote, issue #603). */
  private codexHoldsNoted = false;
  /** The Codex version this session's start checked (issue #651), for its note on approvals. */
  private codexVersionRead: string | null = null;
  /** What this start's Codex thread is refused (codexPreflight, issue #581): its permission profile's deny entries. */
  private codexDenied: string[] | null = null;
  /** The files Ledung passed the latest Codex thread itself (issue #605), for the transcript's note at its init. */
  private codexPassed: PassedFile[] = [];

  /** The running agent when it is Claude Code: what only Claude Code has (MCP status, Remote Control) needs it. */
  private get claude(): ClaudeConnection | null {
    return this.agent instanceof ClaudeConnection ? this.agent : null;
  }

  /**
   * Claude Code's SDK handle, by the name the session's field had before #578. Tests stand in for a running session by
   * setting it to a stand-in handle, which then runs behind the same connection as a real one.
   */
  private get q(): Query | null {
    return this.claude?.query ?? null;
  }

  private set q(handle: Query | null) {
    this.agent = handle ? new ClaudeConnection(handle) : null;
  }
  private connection: HostConnection | null = null;
  private stopping = false;
  /** Stopped only to be resumed at once (new settings, another account): its first-message watch goes on (issue #826). */
  private restarting = false;
  private detaching = false;
  private stderrTail: string[] = [];
  private lastInit = '';
  private backgroundTasks = 0;
  /** Every background task, ambient ones (Monitor, watchers) included: for the idle check, not the label. */
  private allBackgroundTasks = 0;
  /** The last sign of life of any kind; the idle clock counts from here (a Ledung restart resets it). */
  private lastActivity = Date.now();
  /** When the previous prompt arrived, for the time line (issue #265); the latest one stored before this object. */
  private lastPromptAt: number | null;
  /**
   * Resumed, and nothing heard from Claude Code yet. Spike finding 7 saw an empty result (zero turns)
   * here; Claude Code 2.1.295 sends none and waits for the first message (idle stop live test). Should
   * one come, it must not end the turn of a message already delivered.
   */
  private awaitingResumeResult: boolean;
  private finished: Promise<void> = Promise.resolve();
  private readonly gate: TurnGate;
  private readonly account: { name: string; env: Record<string, string> } | null;
  private readonly signInRefusal: SessionOptions['signInRefusal'];
  private readonly profile: Profile | undefined;
  private readonly pluginsOff: string[];
  private readonly learnedTools: SessionOptions['learnedTools'];
  private readonly skills: SessionSkills | null;
  private readonly projectSkillSource: ProjectSkillSource | null;
  /** The profile's settings file as read at this start or resume (#20 settingsFile). */
  private fileSettings: Record<string, unknown> | undefined;
  /** A turn is under way (between its start and its result). */
  private turnOpen = false;
  /** This turn's spans waiting on a pause or a usage stop (issue #254). */
  private turnWaits: [number, number][] = [];
  /** A turn under way when Ledung restarted: when it began, for the turn record (issue #254, review of PR #260, finding 2). */
  private resumedTurnAt: number | null = null;
  /** The kinds of command run this turn (step 6c). */
  private turnCommands: string[] = [];
  /** The usage stop window this session last said it is held for, so it says so once (issue #278). */
  private heldFor: string | null = null;
  /** Tool calls waiting while a usage stop holds the account. */
  private heldWaiters: (() => void)[] = [];
  /** When the current turn began, whoever started it; null between turns. */
  private turnStartedAt: number | null = null;
  /** A shell call ended (resource limits round 2, R4): the book keeps how long it took. */
  private shellCallEnded(toolUseId: string | undefined): void {
    if (toolUseId) this.gate.callEnded?.(this.id, toolUseId);
  }

  /** A new session waiting for memory to start (resource limits): messages sent to it are held until it runs. */
  waitingToStart = false;

  /** Tool calls waiting while the session is paused. */
  private pauseWaiters: (() => void)[] = [];
  /** Pause interrupted this Codex turn (issue #609): its end is no "done" for the manager. */
  private pausedTurn = false;
  /** The reply of a turn whose end was told quietly as paused, until the interrupt is known to have reached it (#609). */
  private quietedReply: string | null = null;
  private readonly remote: RemoteControl | null;
  private readonly openQuery: typeof query | undefined;
  private readonly board: Boards | null;
  private readonly lockdown: ReturnType<typeof othersSettings>;
  private readonly signature: (() => Promise<SignatureLaunch>) | null;
  private readonly trackerAsked: ((project: string) => void) | null;
  private readonly onEnded: (() => void) | null;
  /** Other servers' write tools (issue #513 part 3), by full name, and every MCP tool name listed with them. */
  private trackerWrites = new Map<string, WriteTool>();
  private trackerListed = new Set<string>();
  private trackerListedAt = 0;
  /** A tracker write on its way, by tool use id: recorded by PostToolUse once it ran; a refused one never is. */
  private readonly trackerCalls = new Map<string, Omit<TrackerPost, 'ok' | 'url'>>();
  /** The model name its signature was last filled in with (issue #513): a new one in Claude Code's init refills it. */
  private signatureModel: string | null = null;
  /** It started with the stand-in gh on PATH (issue #513 part 2), so a changed signature rewrites its file. */
  private ghStandIn = false;
  private readonly airgap: NonNullable<SessionOptions['airgap']> | null;
  private readonly codex: NonNullable<SessionOptions['codex']> | null;
  private readonly vibe: NonNullable<SessionOptions['vibe']> | null;
  private readonly antigravity: NonNullable<SessionOptions['antigravity']> | null;
  /** What the lines of an ACP agent say so far (issue #844), for the store; the connection reads them on its own. */
  private acpLines: AcpMessages | null = null;
  /** Ledung's end of the tools an ACP agent has. */
  private acpTools: AcpToolServer | null = null;
  private readonly browser: NonNullable<SessionOptions['browser']> | null;
  /** Who decides a Codex manager's ordinary approvals (issue #606). */
  private readonly judge: Judge;
  /** The `-c` flags giving and trusting Ledung's hook (issue #631): every Codex session's, from its start checks. */
  private codexHookArgs: string[] | null = null;
  /** Whether this session's hook was given its state file (issue #631), so a new sensitive list is written there too. */
  private hookStateGiven = false;
  /** Commands Ledung allowed past its hook, until a time (issue #631, HOOK_ALLOW_MS). */
  private readonly hookAllowed = new Map<string, number>();
  /** The one approval each of those may still use, until the same time. */
  private readonly hookApprovals = new Map<string, number>();
  /** What the start's approved-read check reads (#603, #606). */
  private readonly approvedRead: NonNullable<SessionOptions['approvedRead']>;
  private readonly codexPlatform: NodeJS.Platform;
  /** Level B on this computer: the session's own temp folder, made at each start (lockdown.ts). */
  private airgapTmp: string | null = null;
  /** The Claude Code program to start, when not the SDK's own copy (issue #341); set at every start and resume. */
  private claudePath: string | undefined;
  /** The `!` command running now (issue #212); one at a time. */
  private shellRun: { command: string; startedAt: number; run: ShellRun } | null = null;
  /** `!` output that waits for the turn under way to end before it goes to Claude. */
  private shellAppends: string[] = [];
  /**
   * `!` output sent and not yet answered: each gives an empty result with no turn (num_turns 0, no call to the
   * model; #212 build step 1, through the host). Those results are no turn's end and no compact's.
   */
  private shellResultsDue = 0;
  private shellResultsToSkip = 0;
  /** Its locked secrets (issue #468), and what its launch gives the runner. */
  private readonly secrets: SessionSecrets | null;
  private launchSecrets: LaunchSecrets | undefined;
  /** The fingerprint of the tool list this Ledung gives the session (issue #164); null: it could not be worked out. */
  private toolsCurrent: string | null = null;
  /** The stale-tools note is given once per Ledung run, on the first Ledung call that finds the tools old (issue #164). */
  private staleToolsTold = false;
  /** The person's images sent with their messages (issue #128). */
  private readonly images: ChatImages | null;
  /** When the turn now under way (or the last one) began, for the "once" secrets' rule (issue #468). */
  private turnBegan = 0;

  constructor(opts: SessionOptions) {
    this.id = opts.info.id;
    this.provider = opts.info.provider ?? DEFAULT_AGENT;
    this.can = agentCan(this.provider);
    this.lastPromptAt = opts.store.lastUserMessageAt(opts.info.id);
    this.runner = opts.runner;
    this.store = opts.store;
    this.publish = opts.publish;
    this.model = opts.model;
    this.defaultModel = opts.defaultModel;
    this.effort = opts.effort;
    this.defaultEffort = opts.defaultEffort;
    // A process reattached after a Ledung restart that already reported its level has had its line (the stored level
    // is empty from each launch until the first report); one that hasn't yet still owes it (self-check of #202).
    this.effortSaid = opts.attachTo && opts.info.effort ? opts.info.effort : undefined;
    this.resume = opts.resume;
    this.attachTo = opts.attachTo;
    this.launchedAt = opts.attachTo ? 0 : Date.now();
    this.secrets = opts.secrets ?? null;
    this.images = opts.images ?? null;
    if (this.attachTo) this.secrets?.attached();
    // Mid-turn when Ledung restarted: that turn began before any stop it now sees, so it finishes (review 2 of #278, finding 3).
    if (opts.info.status === 'running' || opts.info.status === 'waiting') {
      this.turnStartedAt = 0;
      // Its record goes on from when it really began, not from the first message after the restart. If the turn ended
      // while Ledung was down, the replay ends it on arrival, so its record also counts that downtime: the seconds of a
      // restart, accepted (review of PR #260, finding 2).
      if (opts.attachTo) this.resumedTurnAt = opts.store.turnStart(opts.info.id);
    }
    this.userName = opts.userName;
    this.management = opts.management;
    this.grant = opts.grant;
    this.chatColours = opts.chatColours !== false;
    this.workflow = opts.workflow ?? null;
    this.runs = opts.runs ?? null;
    this.propose = opts.propose ?? null;
    this.ledungPlugins = opts.ledungPlugins ?? [];
    this.helper = opts.helper ?? null;
    this.flow = opts.flow ?? null;
    this.sensitiveRules = opts.sensitive ?? {};
    // Settings' actions stay asked whatever projectToolsUnasked says (issue #263).
    this.alwaysAsked = [...(opts.projectToolsUnasked ? [] : USER_APPROVED_TOOLS), ...SETTINGS_TOOLS];
    this.ticketConfig = opts.tickets;
    this.away = opts.away;
    this.orders = opts.orders ?? null;
    this.devShip = opts.devShip ?? null;
    this.devShipChecked = opts.devShipChecked;
    this.gate = opts.gate;
    this.account = opts.account ?? null;
    this.signInRefusal = opts.signInRefusal;
    this.profile = opts.profile;
    this.pluginsOff = opts.pluginsOff ?? [];
    this.learnedTools = opts.learnedTools;
    this.skills = opts.skills ?? null;
    this.projectSkillSource = opts.projectSkills ?? null;
    this.awaitingResumeResult = !!opts.resume && !opts.attachTo;
    // A session reattached after a Ledung restart, or restarted by Ledung, goes on being watched where it was; any other
    // resumed one has no watch left.
    this.watchFirst(opts.attachTo || opts.resume ? this.store.firstTask(this.id) : newFirstTask());
    this.openQuery = opts.query;
    this.board = opts.board ?? null;
    this.pullRequests = opts.pullRequests ?? null;
    const runs = opts.awayMerged;
    this.awayMerges = runs ? new AwayMerges({
      waiting: () => runs.waiting(),
      merged: (pr, asks) => runs.merged(pr, asks),
      read: (m) => this.runner.pullRequestView(m.pr, m.repo, 'state', FLOOR_TIMEOUT_MS),
      ownRepo: async () => {
        const state = await this.runner.gitState?.();
        return state ? projectRepo(state) : null;
      },
      isPull: (own, n) => isPullRequest(this.runner, own, n),
    }) : null;
    this.folderNow = opts.folderNow;
    this.lockdown = opts.lockdown ?? null;
    this.signature = opts.signature ?? null;
    this.trackerAsked = opts.trackerAsked ?? null;
    this.onEnded = opts.ended ?? null;
    this.airgap = opts.airgap ?? null;
    this.codex = opts.codex ?? null;
    this.vibe = opts.vibe ?? null;
    this.antigravity = opts.antigravity ?? null;
    this.browser = opts.browser ?? null;
    this.judge = opts.judge ?? ((req, signal) => this.codexJudge(req, signal));
    this.approvedRead = opts.approvedRead ?? { platform: process.platform, proofs: APPROVED_READ };
    this.codexPlatform = opts.codexPlatform ?? process.platform;
    this.remote = opts.remoteControl
      ? new RemoteControl(opts.remoteControl, () => this.publish({ type: 'session', session: this.info }), (text) => this.record('event', { text }))
      : null;
  }

  /** Claude Code's config folder as this session's environment sets it: null when it is Ledung's own (an account only sets the sign-in, #342). */
  private loginFolder(): string | null {
    return this.account?.env.CLAUDE_CONFIG_DIR ?? null;
  }

  /** The manager's tools, bound to this session. */
  private managerHandlers(): ManagerHandlers {
    const m = this.management;
    const id = this.id;
    return {
      startSession: (args) => m.startSession(id, args),
      listSessions: () => m.listSessions(id),
      readSession: (sid, last) => m.readSession(id, sid, last),
      sendMessage: (sid, text, order) => m.sendMessage(id, sid, text, order),
      orderDone: (order) => m.orderDone(id, order),
      stopSession: (sid) => m.stopSession(id, sid),
      clearSession: (sid, then, seconds) => m.clearSession(id, sid, then, seconds),
      compactSession: (sid, note, then) => m.compactSession(id, sid, note, then),
      restartSelf: (then, seconds) => m.restartSelf(id, then, seconds),
      archiveSession: (sid) => m.archiveSession(id, sid),
      answerQuestion: (q, answer) => m.answerQuestion(id, q, answer),
      forwardAnswer: (from, to) => m.forwardAnswer(id, from, to),
      listManagers: (computer) => m.listManagersEverywhere(id, computer),
      messageManager: (to, text, computer, attachments) => {
        if (computer) return m.messageComputerManager(id, computer, to, text, attachments);
        // On this computer a manager names a file by its path; files travel only to a linked computer (issue #158).
        if (attachments?.length) return Promise.reject(new Error('Not sent: attachments go only with computer, to a manager on a linked computer. On this computer, name the file\'s path in the message.'));
        return m.messageManager(id, to, text);
      },
      saveLinkedFile: (handle, session, rel) => m.saveLinkedFile(id, handle, session, rel),
      decidePermission: (request, behavior, scope, message) => m.decidePermission(id, request, behavior, scope, message),
      listPermissions: () => m.listPermissions(id),
      machineStatus: () => m.machineStatus(id),
      workHistory: (days, limit) => m.workHistory(id, days, limit),
      waitingForYou: (hours) => m.waitingForYou(id, hours),
      setPriority: (sid, priority, q) => m.setPriority(id, sid, priority, q),
      setPaused: (sid, paused) => m.setPaused(id, sid, paused),
      mcpStatus: (sid) => m.mcpStatus(id, sid),
      reconnectMcp: (sid, name) => m.reconnectMcp(id, sid, name),
      awayLog: (since) => {
        const from = since === undefined ? undefined : Date.parse(since);
        if (from !== undefined && Number.isNaN(from)) throw new Error(`"${since}" is not a date and time; use e.g. 2026-10-13T00:00.`);
        if (!this.away) return 'Away mode is not available here.';
        return formatLog(this.away.log(id, from), this.away.current(), this.userName, this.away.period());
      },
      sensitiveList: () => {
        // What this session is checked with, not the stored settings: it may differ until the next start.
        const { commandPatterns = [], pathPatterns = [], mcpTools = [] } = this.sensitiveRules;
        return JSON.stringify({ sensitive: { commandPatterns, pathPatterns, mcpTools }, devShipCommand: this.devShip }, null, 2);
      },
      // Ledung reads the file itself: the session stays refused the data folder (#104, boundary.ts).
      exercisedLines: (issues) => exercisedReport(issues),
      listProjects: (computer) => m.listProjectsOn(id, computer),
      addProject: (args) => m.addProject(id, args),
      createProject: (args) => m.createProject(id, args),
      startManager: (project, text) => m.startManager(id, project, text),
      stopManager: (project) => m.stopManager(id, project),
      projectSettings: (project) => m.projectSettings(id, project),
      setProjectSettings: (patch) => m.setProjectSettings(id, patch),
      proposeProjectBoard: (proposal) => m.proposeProjectBoard(id, proposal),
      settingsStatus: () => m.settingsStatus(id),
      relayAddress: (relay) => m.relayAddress(id, relay),
      relayAdminKey: () => m.relayAdminKey(id),
      linkCode: () => m.linkCode(id),
      linkComputer: (code, name) => m.linkComputer(id, code, name),
      unlinkComputer: (computer) => m.unlinkComputer(id, computer),
      inviteComputer: (owner, name) => m.inviteComputer(id, owner, name),
      usagePublish: (args) => m.usagePublish(id, args),
    };
  }

  /** A chat's list_managers and message_manager (issue #725): a manager's, words only; none for any other session. */
  private reachHandlers(): ReachHandlers | undefined {
    const info = this.store.getSession(this.id)!;
    if (info.project !== CHATS || info.role === 'manager') return undefined;
    const m = this.management;
    const id = this.id;
    return {
      listManagers: (computer) => m.listManagersEverywhere(id, computer),
      messageManager: (to, text, computer) => (computer ? m.messageComputerManager(id, computer, to, text) : m.messageManager(id, to, text)),
    };
  }

  /** The board tools, bound to this manager and its project. */
  private boardHandlers(): BoardHandlers | undefined {
    const board = this.board;
    if (!board) return undefined;
    const project = () => this.store.getSession(this.id)!.project;
    return {
      post: (args) => board.post(this.id, project(), args),
      read: (args) => board.read(project(), args),
      threads: (all) => board.threads(project(), all),
    };
  }

  get info(): SessionInfo {
    const s = this.store.getSession(this.id)!;
    const shell = this.shellRun && { command: this.shellRun.command, startedAt: this.shellRun.startedAt };
    return { ...s, backgroundTasks: this.backgroundTasks, shell, remoteControl: s.status === 'ended' ? null : this.remote?.info ?? null, tickets: findTickets([s.title, s.branch, s.pr?.title], this.ticketConfig) };
  }

  private update(fields: Parameters<Store['updateSession']>[1]): void {
    this.store.updateSession(this.id, fields);
    this.publish({ type: 'session', session: this.info });
    if (fields.status === 'ended' && !this.restarting) this.watchFirst(null);
    if (fields.status === 'ended' && this.ghStandIn) {
      try {
        this.onEnded?.();
      } catch (e) {
        console.error(`Outbox for session ${this.id}: ${(e as Error).message}`);
      }
    }
  }

  /** Changes the watch on a new session (issue #826), stored with it; null ends it. */
  private watchFirst(change: Partial<FirstTask> | null): void {
    if (change === null && this.firstTask === null && !this.store.firstTask(this.id)) return;
    this.firstTask = change && { ...(this.firstTask ?? newFirstTask()), ...change };
    this.store.setFirstTask(this.id, this.firstTask);
  }

  private record(kind: StoredMessage['kind'], data: unknown): void {
    this.publish({ type: 'message', message: this.store.addMessage(this.id, kind, data) });
  }

  /**
   * The program the SDK is told to run. Given none, the SDK looks for its own copy and throws when there is
   * none, as in an npm install, whose package leaves the copies out (#421; review of PR #441). So it gets one
   * whenever it doesn't start the program itself: a reattached session's host already runs the program it
   * started with, and a container runs its own `claude` (DockerRunner.launchSpec), so there the path is only a
   * name for spawnClaudeCodeProcess, which doesn't start it.
   */
  private programPath(): string | undefined {
    if (this.attachTo) return this.info.claudeProgram?.path ?? 'claude';
    if (!this.runner.claudeProgram) return 'claude';
    return this.claudePath;
  }

  /**
   * Ledung's tool server for this start (issue #164). A new Claude Code process is given this list, so it is
   * recorded as the session's. A reattached one still has the list of the Ledung it started under: when that
   * differs, Claude Code is told the tools changed (MCP notifications/tools/list_changed). That brings it new tools
   * but not changed ones (src/sessions/tool-schema.ts), so the record stays until the next start or resume.
   */
  private async watchedToolServer(build: () => McpSdkServerConfigWithInstance): Promise<McpSdkServerConfigWithInstance> {
    // A server of its own for the fingerprint: an MCP server takes one connection, and the SDK's comes later.
    this.toolsCurrent = await toolSchemaHash(build()).catch((e: Error) => {
      console.error(`Tool schema of session ${this.id}: ${e.message}`);
      return null;
    });
    if (this.toolsCurrent && !this.attachTo) this.store.setToolsSchema(this.id, this.toolsCurrent);
    return onToolServerConnected(build(), (server) => {
      if (!this.attachTo || !this.toolsStale()) return;
      server.sendToolListChanged();
      if (!staleToolsExercised) {
        staleToolsExercised = true;
        exercisedLine('EXERCISED #164 a reattached session told its Ledung tools changed');
      }
    });
  }

  /** Ledung's tools for this session: the helper's own, or the session's and manager's tools. */
  private toolSet(tools: ToolHandlers): LedungToolSet {
    const describe = (d: Map<string, string>) => { this.ownDescriptions = d; };
    return this.helper ? helperTools(this.userName, this.helper.handlers, describe) : ledungTools(tools, describe);
  }

  /** Whether the session's Claude Code has an older Ledung tool list than this Ledung's; unknown (before #164) counts as older. */
  private toolsStale(): boolean {
    return !!this.toolsCurrent && this.store.toolsSchema(this.id) !== this.toolsCurrent;
  }

  /** The note after a Ledung call while the tools are old, once per Ledung run (issue #164). */
  private staleToolsNote(toolName: string | undefined): string | undefined {
    if (this.staleToolsTold || !toolName?.startsWith(`mcp__${LEDUNG_SERVER}__`) || !this.toolsStale()) return undefined;
    this.staleToolsTold = true;
    // A Codex worker's resume keeps its thread, which keeps its old tools (#606): only a new thread brings them.
    if (this.provider === 'codex' && this.store.getSession(this.id)?.role !== 'manager') return CODEX_STALE_TOOLS_NOTE;
    // A manager can do it itself (issue #597).
    return this.store.getSession(this.id)?.role === 'manager' ? `${STALE_TOOLS_NOTE} As a manager, restart_self does it for you.` : STALE_TOOLS_NOTE;
  }

  async start(): Promise<void> {
    // Before anything of it starts or is reattached (issue #844): never run as Claude Code, or as Codex.
    if (!agentById(this.provider)) {
      this.record('event', { text: unknownAgent(this.provider) });
      this.update({ status: 'ended', endedAt: Date.now(), endReason: unknownAgent(this.provider) });
      return;
    }
    if (!this.attachTo) {
      try {
        await this.runner.prepare();
        if (this.provider === 'codex') {
          await this.codexPreflight();
          // Its profile's settings file, here so a missing or broken one ends the start with its reason, as a Claude
          // start's does (code review of PR #698, round 2, finding A).
          await this.readSettingsFile();
        }
        if (this.acp) await this.acpPreflight(this.acp);
      } catch (e) {
        this.record('event', { text: `Could not start: ${(e as Error).message}` });
        this.update({ status: 'ended', endedAt: Date.now(), endReason: (e as Error).message });
        return;
      }
    }
    if (!this.attachTo && this.provider === 'claude') {
      try {
        // Which Claude Code this start runs (issue #341). None fit to run refuses the start, with how to fix it, after
        // the settings file's and sign-in's own refusals, which say more about this session.
        const claude = await this.runner.claudeProgram?.();
        const noClaude = !!claude && !claude.program;
        // Level B relies on settings an older Claude Code would ignore without a word: refused instead (issue #109).
        // With none fit to run, #341's refusal says how to install or update it, which is clearer.
        if (this.airgap) {
          if (noClaude) throw new Error(claude.problem ?? 'There is no Claude Code to start.');
          const problem = versionProblem(await this.runner.claudeVersion());
          if (problem) throw new Error(problem);
          if (this.airgap.sandbox) this.airgapTmp = makeAirgapTempFolder(airgapTempFolder(this.id));
        }
        // Read on every start and resume, so an edit is picked up; a missing file stops the start.
        await this.readSettingsFile();
        // After the settings file: it and the project's own settings can sign a session in (review of #333).
        const settings = { ...this.profile?.settings as Record<string, unknown> | undefined, ...this.fileSettings };
        const signIn = await this.signInRefusal?.({ cwd: this.runner.cwd, settings });
        if (signIn && 'refuse' in signIn) throw new Error(signIn.refuse);
        // Without a Claude Code the sign-in couldn't be asked: the refusal below says why, not a warning.
        if (signIn && !noClaude) this.record('event', { text: signIn.warn });
        if (noClaude) throw new Error(claude.problem ?? 'There is no Claude Code to start.');
        this.claudePath = claude?.program && claude.program.kind !== 'bundled' ? claude.program.path : undefined;
        // And the effort a new process runs with is not known until it says (issue #202).
        this.update({ claudeProgram: claude?.program ? { kind: claude.program.kind, path: claude.program.path } : null, effort: null });
      } catch (e) {
        this.record('event', { text: `Could not start: ${(e as Error).message}` });
        this.update({ status: 'ended', endedAt: Date.now(), endReason: (e as Error).message });
        return;
      }
    }
    if (!this.attachTo) {
      // A new host numbers its lines from 1.
      this.store.resetHostSeq(this.id);
      // A new Claude Code process has nothing in the background and nothing scheduled yet.
      this.store.setIdleFacts(this.id, FRESH_FACTS);
      this.record('event', { text: this.resume ? 'Session resumed.' : 'Session started.' });
    }
    const handlers = {
      onLine: (seq: number, at: number, json: string) => this.onHostLine(seq, at, json),
      onStderr: (text: string) => {
        this.stderrTail = [...this.stderrTail, text].slice(-20);
      },
    };
    if (this.provider === 'codex') {
      const { start, extra } = await this.codexStart(handlers);
      this.agent = await codexProvider.start(start, extra);
    } else if (this.provider === 'claude') {
      const { start, extra } = await this.claudeStart(handlers);
      this.agent = await claudeProvider.start(start, { ...extra, query: this.openQuery });
    } else if (this.acp) {
      const { start, extra } = await this.acpStart(this.acp, handlers).catch(async (e: unknown) => { await this.acpEnded(); throw e; });
      this.agent = await acpProvider(this.acp).start(start, extra);
      if (this.codexPlatform === 'win32' && !vibeWindowsExercised) {
        vibeWindowsExercised = true;
        exercisedLine(`EXERCISED #848 a ${this.acp.name} session ${this.attachTo ? 'reconnected' : 'started'} behind Ledung's walls on Windows`);
      }
      if (this.provider === 'antigravity' && !this.attachTo && !antigravityKeepsExercised && this.antigravity?.keepsFiles(this.sensitiveRules)) {
        antigravityKeepsExercised = true;
        exercisedLine(`EXERCISED #933 an ${this.acp.name} session started in a project that keeps files from its sessions`);
      }
    } else {
      throw new Error(unknownAgent(this.provider));
    }
    // Only once the query is open: a reattach that throws is reported by the manager, not first called a success (review of PR #441, round 2).
    if (this.attachTo) this.record('event', { text: 'Ledung restarted; reconnected to the running session.' });
    this.finished = this.readLoop(this.agent);
    this.refreshBranch();
    this.startRemoteControl();
  }

  /**
   * A manager's `gh pr merge N` that the user already said yes to, as an answer to one of its own questions
   * about #N in the last two days: allowed without asking again, recorded with the question (decided
   * 2026-10-13; agent-manager's gate did the same with the owner's word in the lead pane). Not a subagent's call
   * (issue #150). An "Accepted." on a review that asks for that merge counts too (issue #192, acceptedMergeReview).
   * Only a merge in the project's own repository (Project-Ledung#475, pinMergeRepo). Null: as before.
   */
  private async mergeOnAnswer(toolName: string, input: Record<string, unknown>, toolUseId: string | undefined, agentId: unknown, fixed = false): Promise<Record<string, unknown> | null> {
    if (toolName !== 'Bash' || typeof input.command !== 'string') return null;
    if (this.store.getSession(this.id)?.role !== 'manager') return null;
    const pr = onlyMerge(input.command, this.sensitiveRules, this.matchOptions);
    if (pr === null) return null;
    const since = Date.now() - 2 * 24 * 3600 * 1000;
    // Only this session's answers and typed words since then, read by a query with those conditions (issue #232).
    // A withdrawn question has no answer and no answerer, so the answered ones are all mergeAnswered can use.
    // Never one of Ledung's own questions that carry permissions: each answer covers exactly what its question shows, so
    // a note with "merge" in it says yes to nothing more. Shown commands: only the ticks decide (issue #815). A call:
    // exactly that call (onceOnTap, alwaysOnRule; issue #820). An order: kept or confirmed, it runs through onOrder and
    // its floors; "Drop it" with "I'll merge PR 5 myself" let the merge run, and "Order #12" reads as PR 12 (issue #822).
    const answered = this.store.answeredSince(this.id, since);
    const own = answered.filter((q) => !keepsItsShape(q));
    // The user's own words typed into the manager count as well, as the lead pane did in agent-manager:
    // a stored user message without `from` is theirs; Ledung's deliveries carry from: 'ledung'. Ids < 0.
    // Only words typed on this computer, as for settings words (settingsOnWord; Project-Ledung#475).
    const said = this.store.userMessagesSince(this.id, since).filter((m) => !m.data.from && typeof m.data.text === 'string');
    const typed = said.filter((m) => m.data.here === true)
      .map((m, k) => ({ id: -(k + 1), question: m.data.text as string, answer: m.data.text as string, answeredBy: 'user', typed: true, at: m.at }));
    // A sign-off is read by what it was asked, never by a "merge" in its answer: "Changes needed: the merge button is
    // off" said yes to a merge, and so did a request's answer that quotes its own title. And it takes an earlier yes
    // back (issue #192).
    const signOffs = own.filter((q) => signsOff(q.details));
    const no = heldBackAt('words', signOffs, pr);
    const words = own.filter((q) => !signsOff(q.details) && (q.answeredAt ?? 0) > no);
    const hit = mergeAnswered(input.command, this.sensitiveRules, [...words, ...typed.filter((m) => m.at > no)], this.matchOptions);
    // An Accepted is a yes until any later no: typed on the phone too, and a Deny on Ledung's own question, which `own` leaves out.
    const lastNo = hit ? 0 : heldBackAt('accepted', answered, pr, said.map((m) => ({ text: m.data.text as string, at: m.at })));
    const reviews = hit ? [] : signOffs.filter((q) => (q.answeredAt ?? 0) > lastNo);
    if (!hit && !reviews.length) return null;
    // The word names a PR of this project: the merge must be in its repository, read from its git remote.
    const state = await Promise.resolve(this.runner.gitState?.()).catch(() => null);
    const repo = state ? projectRepo(state) : null;
    const review = !hit && repo ? await acceptedMergeReview(reviews, pr, repo, (n) => isPullRequest(this.runner, repo, n)) : null;
    if ((!hit && !review) || subagentCall(agentId, 'merge on an answer')) return null;
    const shellAt = toolUseId ? this.shellFolders.get(toolUseId) : undefined;
    const inProject = shellAt !== undefined && (await shellFolderInside(this.runner.cwd, shellAt)) !== null;
    const command = pinMergeRepo(input.command, repo, inProject);
    if (command === null) return null;
    // An agent that runs only what it asked (Codex, #604) is told the pinned form, before anything is recorded as allowed.
    if (fixed && command !== input.command) return pinnedOnly(command);
    const how = !hit ? `by accepting review #${review!.id}` : hit.questionId < 0
      ? `in what they typed at ${new Date(typed[-hit.questionId - 1]!.at).toLocaleTimeString()}`
      : `in their answer to question #${hit.questionId}`;
    const why = `${this.userName} said yes to merging #${pr} ${how}`;
    this.record('event', { text: `Merge of #${pr} allowed: ${why}.` });
    this.allowedBy.answered(toolUseId, why);
    // A merge that named no repository runs pinned to the project's (pinMergeRepo).
    const pinned = command === input.command ? {} : { updatedInput: { ...input, command } };
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: `Allowed by Ledung: ${why}.`, ...pinned } };
  }

  /**
   * A manager's Settings action (issue #263) that the user's own words already name: allowed without a prompt,
   * once per word and action, and recorded with the word. Only words given on this computer count, typed into
   * this manager or answering one of its own questions, in the last two days (Martin's b on question #447): from
   * the phone the prompt comes, signed with its passkey. A session's, a manager's or a board post's words never
   * count, nor a delivered message (it carries `from`), nor does a subagent's call use the word (issue #150). Null:
   * asked like every sensitive call.
   */
  private settingsOnWord(toolName: string, input: Record<string, unknown>, toolUseId: string | undefined, agentId: unknown): Record<string, unknown> | null {
    const action = settingsAction(toolName);
    if (!action || this.store.getSession(this.id)?.role !== 'manager') return null;
    const since = Date.now() - 2 * 24 * 3600 * 1000;
    const said = new Map<string, string>();
    // Only this session's answers and typed words since then, by a query with those conditions (issue #232).
    const answers: Word[] = this.store.answeredSince(this.id, since)
      .filter((q) => q.answeredBy === 'user' && q.answer !== null
        && !q.aboutRequest && !q.forwardedFrom && this.store.answeredHere(q.id))
      .map((q) => {
        said.set(`q${q.id}`, `in their answer to question #${q.id}`);
        // The question's options as the desk shows them: only an option the user picked can name the action; the
        // question's prose and the manager's recommendation never do (lead's review, rounds 3 and 4).
        return { key: `q${q.id}`, text: q.answer!, ask: { options: deskQuestion(q).options } };
      });
    const typed: Word[] = this.store.userMessagesSince(this.id, since)
      .filter((m) => !m.data.from && m.data.here === true && typeof m.data.text === 'string')
      .map((m) => {
        said.set(`m${m.id}`, `in what they typed at ${new Date(m.at).toLocaleTimeString()}`);
        return { key: `m${m.id}`, text: m.data.text as string };
      });
    // One instruction runs once: every word that tells it is used up together (useWord is atomic), so the same
    // instruction typed and then said yes to as the manager's question can't run it twice (review of #263, finding 2).
    const naming = wordsFor(action, input, [...typed.reverse(), ...answers]);
    // A subagent's call is turned away before useWord, which spends the words (issue #150).
    if (!naming.length || subagentCall(agentId, 'settings on the word')) return null;
    const fresh = naming.filter((w) => this.store.useWord(this.id, w.key, action));
    const word = fresh[0];
    if (!word) return null;
    const why = `${this.userName} asked for this (${action.replace(/_/g, ' ')}) ${said.get(word.key)}`;
    this.record('event', { text: `Settings action allowed: ${why}.` });
    this.allowedBy.named(toolUseId, why);
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: `Allowed by Ledung: ${why}.` } };
  }

  /**
   * A call the auto mode classifier refused and the user then allowed once, with their own tap on Ledung's question
   * (issue #104): exactly that call, once, within a day of the answer. An `allow` here gets past the classifier, as
   * mergeOnAnswer's does. Settings actions keep their own rule (settingsOnWord). Null: as before.
   */
  private onceOnTap(toolName: string, input: Record<string, unknown>, toolUseId: string | undefined, agentId: unknown): Record<string, unknown> | null {
    if (SETTINGS_CHANGE_TOOLS.includes(toolName)) return null;
    const now = Date.now();
    const answered = this.store.answeredSince(this.id, now - ONCE_GRANT_MS);
    // A Settings action keeps its own rule (settingsOnWord): only the question Ledung asked instead of its prompt
    // (issue #308) grants one, as the prompt's allow did; a refused call's question never does.
    const pool = settingsAction(toolName) ? answered.filter((q) => refusalOf(q)?.held === 'prompt') : answered;
    // A subagent's identical call does not use up the session's own Allow once, nor the other way round (issue #146).
    const q = onceGrant(pool, this.id, toolName, input, now, !!agentId);
    // Used up atomically, so two calls racing for one grant can't both run.
    if (!q || !this.store.useWord(this.id, `q${q.id}`, ONCE_ACTION)) return null;
    const why = `${this.userName} allowed this exact call once, at ${new Date(q.answeredAt!).toLocaleTimeString()}, in their answer to question #${q.id}`;
    this.record('event', { text: `Refused call allowed once: ${why}.` });
    this.allowedBy.onceAllowed(toolUseId, this.userName, q.answeredAt!, q.id);
    // Claude Code may still refuse the call after this allow. Its own safety checks come first, such as a write to its
    // settings files. If it does, raiseRefusal tells the person instead of offering Allow once again (Project-Ledung#470).
    if (toolUseId) {
      this.onceUsedBy.set(toolUseId, q.id);
      if (this.onceUsedBy.size > 300) this.onceUsedBy.delete(this.onceUsedBy.keys().next().value!);
    }
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: `Allowed by Ledung: ${why}.` } };
  }

  /**
   * A manager's settings change the person allowed once on the question Ledung asked instead of its prompt (issue
   * #308): the hook would ask; the exact call, once, within a day, by the person's own answer, and only while it still
   * loosens exactly what that question showed. Then noted as approved with that rule, as a prompt's allow is (decide),
   * so the tool's own check that it loosens no more than was allowed still runs (review of #306, M2). Null: as before.
   */
  private settingsOnceOnTap(toolName: string, raw: unknown, out: Record<string, unknown>, toolUseId: string | undefined, agentId: unknown): Record<string, unknown> | null {
    if ((out as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision !== 'ask') return null;
    const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    let rule: string;
    try {
      rule = this.promptRule(toolName, input);
    } catch {
      return null;
    }
    const now = Date.now();
    const shown = this.store.answeredSince(this.id, now - ONCE_GRANT_MS).filter((q) => refusalOf(q)?.held === 'prompt' && refusalOf(q)!.reason === rule);
    const q = onceGrant(shown, this.id, toolName, input, now, !!agentId);
    if (!q || !this.store.useWord(this.id, `q${q.id}`, ONCE_ACTION)) return null;
    this.noteApproved(toolName, input, rule);
    const why = `${this.userName} allowed this exact change once, at ${new Date(q.answeredAt!).toLocaleTimeString()}, in their answer to question #${q.id}`;
    this.record('event', { text: `Settings change allowed once: ${why}.` });
    this.allowedBy.onceAllowed(toolUseId, this.userName, q.answeredAt!, q.id);
    if (toolUseId) {
      this.onceUsedBy.set(toolUseId, q.id);
      if (this.onceUsedBy.size > 300) this.onceUsedBy.delete(this.onceUsedBy.keys().next().value!);
    }
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: `Allowed by Ledung: ${why}.` } };
  }

  /** How this session's calls meet the sensitive check: an agent such as Codex calls its PowerShell commands Bash too (issue #813); while the person is away merge-cleanup is a merge (issue #213). */
  private get matchOptions(): MatchOptions {
    return { unknownShell: !this.can.namesShell, awayMerge: !!this.away?.current() };
  }

  /** The rule a settings change's prompt shows, as onPermission gives it: the project's sensitive list, else what it loosens. */
  private promptRule(toolName: string, input: Record<string, unknown>): string {
    // The board as it would be, always: a sensitive list naming the tool must not replace what the person has to see.
    if (BOARD_PROPOSAL_TOOLS.includes(toolName)) return this.settingsChangeRule(toolName, input);
    return matchSensitive(toolName, input, this.sensitiveRules, this.alwaysAsked, this.matchOptions)?.rule ?? this.settingsChangeRule(toolName, input);
  }

  /**
   * A command the person allowed always after the classifier refused it (issue #225), or any call of a manager's they
   * allowed always on its question (issue #816): a rule of this session's project for exactly this call, read at each call, so a rule added or removed counts at once in running sessions
   * too. An `allow` here gets past the classifier, as onceOnTap's does. A command on the sensitive list now is let
   * through only when the person allowed it with the sensitive button; otherwise it goes on to the sensitive check.
   * A subagent's identical call is covered too, as a Claude Code allow rule in the project's settings would be.
   */
  private alwaysOnRule(toolName: string, input: Record<string, unknown>, toolUseId: string | undefined): Record<string, unknown> | null {
    // Settings changes and actions keep their own rules; no question offers Allow always for one.
    if (settingsAction(toolName) || SETTINGS_CHANGE_TOOLS.includes(toolName)) return null;
    const call = allowedCallText(toolName, input);
    const project = this.store.getSession(this.id)?.project;
    const rule = call === null || project === undefined ? null : this.store.allowedCall(project, toolName, call);
    if (!rule) return null;
    // A list that can't be read counts as sensitive: it asks (sensitiveHookOutput).
    if (!rule.sensitive && 'hookSpecificOutput' in sensitiveHookOutput(toolName, input, this.sensitiveRules, this.alwaysAsked, this.matchOptions)) return null;
    const why = `${rule.allowedBy} allowed this exact ${isShell(toolName) ? 'command' : 'call'} always in project ${rule.project}, at ${new Date(rule.createdAt).toLocaleString()}, in their answer to question #${rule.questionId}`;
    this.record('event', { text: `Refused call allowed always: ${why}.` });
    this.allowedBy.alwaysAllowed(toolUseId, why);
    // Should Claude Code refuse it anyway (its own safety checks come first), raiseRefusal asks for it by hand.
    if (toolUseId) {
      this.onceUsedBy.set(toolUseId, rule.questionId);
      if (this.onceUsedBy.size > 300) this.onceUsedBy.delete(this.onceUsedBy.keys().next().value!);
    }
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: `Allowed by Ledung: ${why}.` } };
  }

  /**
   * A command the person ordered (issue #105), or an MCP call (issue #736): an order in force for this session, as its
   * manager or the session it went to, covers exactly this call. Allowed past the sensitive list and the classifier, as the merge on an answer
   * is, with a note that quotes the words. While the person is away, an order recorded during the away period runs
   * only when away mode allows "ordered"; otherwise it is held as before (asked, with away mode's reason) and the order
   * reads refused. Either way away_log records it. Settings actions keep their own rule. A subagent's call is not
   * covered, and neither takes nor refuses the order (issue #150). Null: as before.
   */
  private async onOrder(toolName: string, input: Record<string, unknown>, toolUseId: string | undefined, agentId: unknown, fixed = false): Promise<Record<string, unknown> | null> {
    if (!this.orders || settingsAction(toolName) || SETTINGS_CHANGE_TOOLS.includes(toolName)) return null;
    const o = this.orders.covering(this.id, toolName, input);
    if (!o || subagentCall(agentId, 'an order')) return null;
    // An MCP order's call (issue #736) is logged as its tool and arguments.
    const command = o.tool ? `${toolName} ${canonical(input)}` : String(input.command);
    const away = this.away?.current() ?? null;
    const here = o.sessionId === this.id && o.sessionId !== o.managerId ? ` (run by its session "${this.store.getSession(this.id)?.title ?? this.id}")` : '';
    const log = (allowed: boolean, reason: string, merge: { pr: number | null; repo: string | null; floors: Floor[]; command?: string } = { pr: null, repo: null, floors: [] }) =>
      this.awayRecord(o.managerId, command, { kind: 'ordered', allowed, reason: `${reason}${here}`, ...merge });
    if (away && o.awaySince === away.since && !away.allow.includes('ordered')) {
      const reason = `held for ${this.userName}: order #${o.id} was recorded while ${this.userName} was away, and away mode does not allow ordered ${o.tool ? 'calls' : 'commands'}`;
      log(false, reason);
      this.orders.refused(o.id, reason);
      return null;
    }
    // While the person is away, an MCP order is held (issue #736, self-check finding 1): an MCP tool may merge, and away
    // mode's floors can only be read for a shell merge, so its checks can't be kept. Held, it is asked as before.
    if (away && o.tool) {
      const reason = `held for ${this.userName}: order #${o.id} is for an MCP call, and away mode's checks can't be read for one, so it waits until ${this.userName} is back`;
      log(false, reason);
      this.orders.refused(o.id, reason);
      return null;
    }
    // While the person is away, an ordered merge still passes away mode's floors: the order replaces the ask, not the
    // checks (Martin 2026-11-03, Ledung question #1290; review of PR #107, finding 3). Held, it is asked as before.
    const floors = away ? await orderedMergeFloors(this.userName, command, this.floorReader(toolUseId)) : null;
    // With the pinned command, so an allowed ordered merge is recorded as it runs (issue #149).
    const merge = floors ? { pr: floors.pr, repo: floors.repo, floors: floors.floors, ...(floors.command ? { command: floors.command } : {}) } : undefined;
    if (floors && !floors.allowed) {
      const reason = `${floors.reason} (order #${o.id})`;
      log(false, reason, merge);
      this.orders.refused(o.id, reason);
      return null;
    }
    // A Codex request can't run the pinned merge (#604): it is told the form, and the order is neither taken nor logged.
    if (fixed && floors?.command && floors.command !== command) return pinnedOnly(floors.command);
    // Taken atomically: a once-order runs once, whoever races for it.
    if (!this.orders.take(o)) return null;
    if (away) log(true, `Allowed by order #${o.id}: ${this.userName}'s own words, "${o.words.replace(/\s+/g, ' ').trim()}"${floors ? `; PR #${floors.pr} ${floors.floors.map((f) => f.detail).join(', ')}` : ''}`, merge);
    if (toolUseId) this.orderedRuns.set(toolUseId, o.id);
    const why = orderNote(o, this.userName);
    this.record('event', { text: why });
    this.allowedBy.ordered(toolUseId, why);
    // An ordered merge checked while away runs pinned like an away merge (issues #143, #144); any other call as sent.
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: why, ...(floors?.command ? { updatedInput: pinnedInput(input, floors) } : {}) } };
  }

  /**
   * A manager's own plain `gh pr merge` while away mode allows merge (issue #133), decided here, ahead of Claude Code's
   * auto mode classifier. Ledung's "ask" for a sensitive call goes through the classifier first in auto mode, which
   * refused away merges whose floors held ([Merge Without Review], 2026-11-05) before away mode was asked; an "allow"
   * here is not sent to the classifier (Claude Code 2.1.316: "Hook approved tool use for …, bypassing permission
   * prompt"), as the merges on an Allow once showed. Floors that pass: allowed, noted and recorded as onPermission does.
   * Held: a sensitive merge goes on to the prompt as before, with this decision kept for onPermission; any other is
   * left to Claude Code as before, unrecorded. A subagent's call is not the manager's own. Null: not such a call.
   */
  private async awayMergeHook(toolName: string, input: Record<string, unknown>, toolUseId: string | undefined, agentId: unknown): Promise<Record<string, unknown> | null> {
    if (toolName !== 'Bash' || typeof input.command !== 'string' || agentId) return null;
    const away = this.away?.current();
    if (!away?.allow.includes('merge') || this.store.getSession(this.id)?.role !== 'manager') return null;
    // Exactly one plain merge: no chain, no --admin or --auto, nothing computed (away.ts, classify).
    if (classify(input.command, this.devShip).kind !== 'merge') return null;
    const decision = await this.awayDecision(away, input.command, toolUseId);
    if (!decision.allowed) {
      if (!('hookSpecificOutput' in sensitiveHookOutput(toolName, input, this.sensitiveRules, this.alwaysAsked, this.matchOptions))) return null;
      this.awayRecord(this.id, input.command, decision);
      this.keepAwayDecision(toolUseId, decision);
      return null;
    }
    this.awayRecord(this.id, input.command, decision);
    this.keepAwayDecision(toolUseId, decision);
    this.record('event', { text: decision.reason });
    this.allowedBy.away(toolUseId, decision.reason);
    this.awayMergeAllowed(toolUseId, decision);
    // What runs is the merge pinned to the PR read and its head (issues #143, #144), not the command as sent; merge-cleanup
    // runs as sent (issue #213).
    if (decision.command && !pinnedMergeExercised) {
      pinnedMergeExercised = true;
      exercisedLine('EXERCISED #143 an away merge run pinned to the PR its floors were read for, at that head (#144)');
    }
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: decision.reason, updatedInput: pinnedInput(input, decision) } };
  }

  /** Away mode let a merge through: the run whose review asks for it moves once it is merged (issue #210). */
  private awayMergeAllowed(toolUseId: string | undefined, d: AwayDecision): void {
    if (d.kind === 'merge' && d.pr !== null && d.repo !== null) this.awayMerges?.allowed(toolUseId, { pr: d.pr, repo: d.repo });
  }

  /**
   * The end of such a merge in Claude Code's hook, waited for so the run has moved before the manager goes on and
   * reports the step itself; not for long, as the move may start a session.
   */
  private async awayMergeEnded(toolUseId: string | undefined, ok: boolean): Promise<void> {
    const done = this.awayMerges?.ended(toolUseId, ok);
    if (!done) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([done, new Promise<void>((resolve) => { timer = setTimeout(resolve, AWAY_MERGE_HOLD_MS); })]);
    clearTimeout(timer);
  }

  /** An away decision into the record, saying when it was about a Codex session (issue #606). */
  private awayRecord(managerId: string, command: string, d: AwayDecision): void {
    this.away?.record(managerId, command, isDefaultAgent(this.provider) ? d : { ...d, reason: `${d.reason} [about a ${agentName(this.provider)} session]` });
  }

  private keepAwayDecision(toolUseId: string | undefined, decision: AwayDecision): void {
    if (!toolUseId) return;
    this.awayDecided.set(toolUseId, decision);
    // A refusal or a prompt comes right after its call: the latest few hundred are plenty.
    if (this.awayDecided.size > 300) this.awayDecided.delete(this.awayDecided.keys().next().value!);
  }

  /**
   * Reads a PR for away mode's floors. One the merge names (-R or a link) in the project folder, as before; one it
   * doesn't name where the session's shell stood for that call, which is where gh resolves it, and only inside the
   * project folder (issue #143: after `cd vendor/lib`, a bare `gh pr merge 12` is that clone's PR 12, not the
   * project's). Outside: not read, so the merge is held. Not known (no hook saw the call, which Claude Code's hook
   * always does): the project folder, as before. Either way the merge then runs pinned to the PR read, so it can
   * never be another PR than the one whose floors passed. Since issue #148 a merge that names no repository is held
   * before it is read, so only a named one reaches here; the rest stays as the second line of defence.
   */
  private floorReader(toolUseId: string | undefined): ViewPr {
    return async (pr, repo, fields) => {
      if (repo) return this.runner.pullRequestView(pr, repo, fields, FLOOR_TIMEOUT_MS);
      const at = toolUseId ? this.shellFolders.get(toolUseId) : undefined;
      if (at === undefined) return this.runner.pullRequestView(pr, null, fields, FLOOR_TIMEOUT_MS);
      const inside = await shellFolderInside(this.runner.cwd, at);
      if (!inside) return { error: `the merge names no repository and the shell is outside the project folder (in ${at}); name it with -R or a link` };
      return this.runner.pullRequestView(pr, null, fields, FLOOR_TIMEOUT_MS, inside);
    };
  }

  /**
   * Away mode's decision on a command (issue #35), held when Back was pressed while the floors were checked, or when
   * away mode stopped allowing its kind meanwhile: the floor read can take about 20 s (issue #146).
   */
  private async awayDecision(away: AwayInfo, command: string, toolUseId: string | undefined): Promise<AwayDecision> {
    const decision = await awayDecide(away, this.userName, command, this.devShip, this.floorReader(toolUseId));
    if (!decision.allowed) return decision;
    const now = this.away?.current();
    if (!now) {
      decision.allowed = false;
      decision.reason = `held for ${this.userName}: ${this.userName} came back`;
    } else if (decision.kind === 'other' || !now.allow.includes(decision.kind)) {
      decision.allowed = false;
      decision.reason = `held for ${this.userName}: away mode stopped allowing ${decision.kind === 'other' ? 'it' : KIND_NAMES[decision.kind]} while its floors were checked`;
      if (!kindDroppedExercised) {
        kindDroppedExercised = true;
        exercisedLine('EXERCISED #146 an away decision held because away mode stopped allowing its kind during the floor read');
      }
    }
    return decision;
  }

  /** How an ordered call ended (issue #105): a once-order that ran is done; one that failed may run again. */
  private orderRunEnded(toolUseId: string | undefined, ok: boolean, error: string | null): void {
    const id = toolUseId ? this.orderedRuns.get(toolUseId) : undefined;
    if (id === undefined) return;
    this.orderedRuns.delete(toolUseId!);
    this.orders?.ran(id, ok, error);
  }

  /** The session ended with ordered runs under way: their results never come (review of PR #107, finding 4). */
  private orderRunsLost(): void {
    for (const id of new Set(this.orderedRuns.values())) this.orders?.lost(id, 'the session ended before its run reported back');
    this.orderedRuns.clear();
  }

  /**
   * A tool result that is the auto mode classifier's refusal (issue #104). Since issue #548 it is recorded on the
   * session ("N refused calls") rather than asked at once: the session usually finds another way, and a question asked
   * at the refusal stayed in Waiting for you long after it was needed. It goes to the user (always the user, never a
   * manager) when the session asks for it (need_refused_call), when its turn ends stuck on it (refusalsAtTurnEnd), or
   * at once when the call is on the sensitive list, repeats a call refused before, or is a retry an Allow once let
   * through that was refused again (Project-Ledung#470: then made by hand). A repeat while its question is open is only
   * noted.
   */
  private raiseRefusal(toolUseId: string, reason: string, byAgent = false): void {
    const call = this.toolCalls.get(toolUseId);
    if (!call) return;
    // A replayed stream line: recorded or asked already.
    if (this.store.refusedCallKnown(this.id, toolUseId)) return;
    // This session's refusal questions only, by a query (issue #232), not the newest 500 of every session.
    const mine = this.store.refusalQuestions(this.id).filter((q) => refusalOf(q));
    if (mine.some((q) => refusalOf(q)!.toolUseId === toolUseId)) return;
    const retryOf = this.onceUsedBy.get(toolUseId);
    // The grant's note never reaches the session: the call it was for didn't run.
    if (retryOf !== undefined) this.allowedBy.take(toolUseId);
    const byHand = retryOf !== undefined ? 'retried' as const : guardedWrite(call.toolName, call.input) ? 'protected' as const : null;
    // Allow always (issue #225): for a shell command Allow once could lift; its own button when the command is sensitive.
    let sensitiveRule: string | null;
    try {
      sensitiveRule = matchSensitive(call.toolName, call.input, this.sensitiveRules, this.alwaysAsked, this.matchOptions)?.rule ?? null;
    } catch {
      sensitiveRule = 'a list Ledung could not check';
    }
    const always = alwaysOffer(call.toolName, call.input, byHand !== null, sensitiveRule);
    const refusal: RefusalDetails = {
      ...call, reason, toolUseId, ...(byAgent ? { byAgent } : {}), ...(byHand ? { byHand } : {}), ...(retryOf !== undefined ? { retryOf } : {}),
      ...(always ? { always } : {}), ...(always === 'sensitive' && sensitiveRule ? { sensitiveRule } : {}),
      ...this.describedTool(call.toolName),
    };
    // Made again after an earlier refusal in the last day (issue #548, the safety net): it needs it.
    const earlier = this.store.refusedCalls(this.id, undefined, 100)
      .some((c) => c.at > Date.now() - ONCE_GRANT_MS && sameCall(c.refusal, call.toolName, call.input) && (c.refusal.byAgent ?? false) === byAgent);
    const stored = this.store.addRefusedCall(this.id, toolUseId, refusal);
    this.refusedSeq.set(stored.id, this.ranSeq);
    this.publish({ type: 'session', session: this.info });
    const open = mine.find((q) => q.status === 'open' && sameCall(refusalOf(q)!, call.toolName, call.input) && (refusalOf(q)!.byAgent ?? false) === byAgent);
    if (open) {
      this.store.setRefusedCallState([stored.id], 'asked', open.id);
      this.record('event', { text: `The auto mode classifier refused the same call again; it still waits for ${this.userName} as question #${open.id}.` });
      return;
    }
    const asked = retryOf !== undefined ? 'retried' as const : sensitiveRule !== null ? 'sensitive' as const : earlier ? 'repeated' as const : null;
    if (asked) {
      this.askRefusal(stored, asked);
      return;
    }
    this.record('event', { text: `The auto mode classifier refused a ${call.toolName} call. Ledung noted it on the session and did not ask ${this.userName}: the session asks if it can't go on without it.` });
  }

  /**
   * Puts a refused call to the user as its question (issue #104), and marks it asked (issue #548). `asked` says why it
   * comes now; `why` is the session's own reason, when it asked. An open question about the same call is used instead
   * of a second one.
   */
  private askRefusal(c: StoredRefusedCall, asked: RefusalDetails['asked'] | undefined, why?: string): QuestionInfo {
    const r = c.refusal;
    const open = this.store.refusalQuestions(this.id).find((q) => {
      const x = refusalOf(q);
      return !!x && q.status === 'open' && !x.held && sameCall(x, r.toolName, r.input) && (x.byAgent ?? false) === (r.byAgent ?? false);
    });
    if (open) {
      this.store.setRefusedCallState([c.id], 'asked', open.id);
      return open;
    }
    const info = this.store.getSession(this.id)!;
    const refusal: RefusalDetails = { ...r, ...(asked ? { asked } : {}), ...(why ? { why } : {}) };
    const made = refusalQuestion(refusal, { title: info.title, project: info.project }, this.management.questionTiers(this.id)[0]);
    const q = this.store.createQuestion({ sessionId: this.id, question: made.question, options: made.options, addressedTo: 'user', details: made.details });
    this.store.setRefusedCallState([c.id], 'asked', q.id);
    if (r.byHand) {
      this.record('event', {
        text: r.byHand === 'retried'
          ? `The auto mode classifier refused the ${r.toolName} call again after ${this.userName}'s Allow once (question #${r.retryOf}): Allow once can't get it past Claude Code. Ledung asked ${this.userName} to make it by hand (question #${q.id}).`
          : `The auto mode classifier refused a ${r.toolName} call that writes a file Claude Code guards itself, which Allow once can't get past. Ledung asked ${this.userName} to make it by hand (question #${q.id}).`,
      });
      if (!byHandExercised) {
        byHandExercised = true;
        exercisedLine(`EXERCISED #470 a refusal Allow once can't lift (${r.byHand}) asked of the person as a change by hand`);
      }
    } else {
      const because = asked === 'session' ? 'the session needs it' : asked === 'turn-ended' ? 'the session ended its turn stuck on it'
        : asked === 'said-blocked' ? "the session said it can't go on" : asked === 'repeated' ? 'the session made the same call again'
        : asked === 'sensitive' ? "it is on the project's sensitive list" : 'it was refused';
      this.record('event', { text: `The auto mode classifier refused a ${r.toolName} call; Ledung asked ${this.userName} (question #${q.id}), because ${because}.` });
    }
    this.record('question', { questionId: q.id });
    this.publish({ type: 'question', question: q });
    return q;
  }

  /**
   * need_refused_call (issue #548): the session can't go on without a call the classifier refused, and says why. The
   * newest such call in the last day, or the one `which` names (its command, or its tool), goes to the user as the
   * refused call's question, with the session's reason. Returns what the session is told.
   */
  private needRefusedCall(why: string, which?: string): string {
    const recent = this.store.refusedCalls(this.id, undefined, 100).filter((c) => c.at > Date.now() - ONCE_GRANT_MS);
    const named = which?.trim();
    const fits = (c: StoredRefusedCall) => !named || callText(c.refusal).trim() === named || c.refusal.toolName === named || callText(c.refusal).includes(named);
    const c = recent.find((x) => fits(x) && (x.state === 'pending' || x.state === 'passed')) ?? recent.find((x) => fits(x));
    if (!c) {
      return named
        ? `No call of yours the auto mode classifier refused in the last day matches "${named}". Give its command as it was refused, or leave "call" out for the latest.`
        : 'No call of yours was refused by the auto mode classifier in the last day, so there is nothing to ask for.';
    }
    const before = c.questionId !== null ? this.store.getQuestion(c.questionId) : undefined;
    if (before?.status === 'open') return `${this.userName} has it already, as question #${before.id}. End your turn now; don't wait or poll. The answer will arrive as a new message.`;
    const q = this.askRefusal(c, 'session', why.replace(/\s+/g, ' ').trim().slice(0, 300));
    return `Asked ${this.userName} as question #${q.id}, with the exact call and your reason. End your turn now; don't wait or poll. ` +
      `When ${this.userName} answers, Ledung tells you: after Allow once, retry exactly that call once. If you get past it another way meanwhile, withdraw question #${q.id} with withdraw_question.`;
  }

  /**
   * The safety net at a turn's end (issue #548): a refused call still unasked is put to the user when nothing ran after
   * it (the session stopped there) or when the last reply says it can't go on; any other has been got past.
   */
  private refusalsAtTurnEnd(reply: string): void {
    if (!(this.store.getSession(this.id)?.refusedCalls ?? 0)) return;
    const pending = this.store.refusedCalls(this.id, ['pending']);
    if (!pending.length) return;
    const said = saysBlocked(reply);
    const passed: number[] = [];
    // Oldest first, so the questions come in the order the calls were refused.
    const began = this.turnStartedAt ?? this.turnBegan;
    for (const c of [...pending].reverse()) {
      // Not known after a restart: counted as stuck when refused in this turn, the side that never loses a question; one
      // left from an earlier turn that never ended (the session stopped mid-turn) is not put to the person days later.
      const seq = this.refusedSeq.get(c.id);
      const stuck = seq === undefined ? c.at >= began : seq === this.ranSeq;
      if (seq === undefined && c.at < began) {
        passed.push(c.id);
        continue;
      }
      if (said || stuck) this.askRefusal(c, said ? 'said-blocked' : 'turn-ended');
      else passed.push(c.id);
      this.refusedSeq.delete(c.id);
    }
    this.store.setRefusedCallState(passed, 'passed');
  }

  /**
   * A call ran (issue #548): a refused call of the same kind is no longer needed. Its open question is closed, kept in
   * history, and an unasked one is marked as run.
   */
  private refusedCallRan(toolName: string, input: Record<string, unknown>): void {
    if (!(this.store.getSession(this.id)?.refusedCalls ?? 0)) return;
    const ran = this.store.refusedCalls(this.id, ['pending', 'passed'], 100).filter((c) => sameCall(c.refusal, toolName, input));
    this.store.setRefusedCallState(ran.map((c) => c.id), 'ran');
    const closed = closeRefusalQuestions(this.store, this.publish, this.id, 'No longer needed: the same call ran later without it.', (_q, r) => sameCall(r, toolName, input));
    if (closed.length) this.record('event', { text: `The same call ran later, so Ledung closed question${closed.length === 1 ? '' : 's'} ${closed.map((id) => `#${id}`).join(', ')} as no longer needed.` });
  }

  /** The session ended (issue #548): its open refusal questions close as no longer needed, kept in history. */
  private closeRefusals(reason: string): void {
    if (!(this.store.getSession(this.id)?.refusedCalls ?? 0)) return;
    closeRefusalQuestions(this.store, this.publish, this.id, reason);
  }

  /**
   * A new turn began (issue #548): a refusal question still open from before it is marked as moved on, so Waiting for
   * you lists it under "Possibly no longer needed". The question itself stays open. Never one the session asked for
   * itself (need_refused_call), which it withdraws when no longer needed, one it said it can't go on without, a
   * sensitive call's or a change by hand after Allow once. One it ended its turn stuck on is marked only once a call
   * has run in the later turn (`ran`): a manager's "carry on" alone doesn't show it got past (review of PR #549,
   * finding 3).
   */
  private markRefusalsMovedOn(at: number, ran = false): void {
    if (!(this.store.getSession(this.id)?.refusedCalls ?? 0)) return;
    for (const q of this.store.refusalQuestions(this.id)) {
      const r = refusalOf(q);
      if (!r || q.status !== 'open' || r.held || r.movedOn || q.askedAt > at) continue;
      if (r.asked === 'session' || r.asked === 'said-blocked' || r.asked === 'sensitive' || r.asked === 'retried') continue;
      if (r.asked === 'turn-ended' && !ran) continue;
      this.store.setQuestionDetails(q.id, { ...q.details, refusal: { ...r, movedOn: at } });
      this.publish({ type: 'question', question: this.store.getQuestion(q.id)! });
    }
  }

  /**
   * The refused call, when it is a manager's own plain `gh pr merge` while away mode allows merge (issue #133): then
   * awayRefusal decides whether it is asked. Null: asked at once, as every other refusal. A subagent's refusal (its
   * result carries the Task call's id as parent) is not the manager's own: asked as before (review of PR #141, 1a).
   * Only a refusal for want of a review: what the person allowed while away is unreviewed merges, not merges the
   * classifier refused for anything else, such as prompt injection, which is asked as before (issue #145).
   */
  private awayMergeRefused(toolUseId: string, reason: string, parent: string | null | undefined): { away: AwayInfo; command: string } | null {
    if (parent) return null;
    const call = this.toolCalls.get(toolUseId);
    const command = call?.toolName === 'Bash' ? call.input.command : undefined;
    if (typeof command !== 'string') return null;
    const away = this.away?.current();
    if (!away?.allow.includes('merge') || this.store.getSession(this.id)?.role !== 'manager') return null;
    if (classify(command, this.devShip).kind !== 'merge') return null;
    if (!mergeWithoutReview(reason)) {
      if (!otherRefusalExercised) {
        otherRefusalExercised = true;
        exercisedLine('EXERCISED #145 an away merge the classifier refused for another reason than [Merge Without Review], asked of the person');
      }
      return null;
    }
    return { away, command };
  }

  /**
   * A merge the classifier refused for want of a review while away mode allows merge (issue #133): with its floors met
   * it is not a question to the person, who allowed merges while away ("You're allowed to merge while I'm away, STOP
   * asking about this", 2026-11-05). It goes in the away log, for the morning report, and in the chat. Floors not met:
   * asked as before. The record says the floors were met when it was refused, not that away mode allowed it: the hook
   * may have held it at call time (issue #145).
   */
  private async awayRefusal(toolUseId: string, reason: string, { away, command }: { away: AwayInfo; command: string }): Promise<void> {
    if (this.awayRefusals.has(toolUseId)) return;
    this.awayRefusals.add(toolUseId);
    // The hook's decision when it made one (a refusal comes seconds after it); otherwise the floors now.
    const kept = this.awayDecided.get(toolUseId);
    const decision = kept?.allowed ? kept : await this.awayDecision(away, command, toolUseId);
    if (!decision.allowed) {
      this.awayRefusals.delete(toolUseId);
      this.raiseRefusal(toolUseId, reason);
      return;
    }
    const floors = decision.floors.map((f) => f.detail).join(', ');
    const why = `${CLASSIFIER_REFUSED} (${reason}); floors met when refused: PR #${decision.pr} ${floors}. Not asked of ${this.userName}; in the away log for the morning report`;
    this.awayRecord(this.id, command, { ...decision, allowed: false, reason: why });
    this.record('event', { text: `Away merge ${why}.` });
  }

  /** What a tool does, for a question about a call to it (issue #399): Ledung's own tools, else the session's list. */
  private describedTool(toolName: string): { description?: string } {
    if (toolName === SANDBOX_NETWORK) return { description: "A command in Claude Code's shell sandbox wants to reach this host." };
    const mcp = mcpParts(toolName);
    const description = !mcp ? null : mcp.server === LEDUNG_SERVER ? this.ownDescriptions.get(mcp.tool) ?? null : this.mcpDescriptions.get(toolName) ?? null;
    return description ? { description } : {};
  }

  /** Asks Claude Code once what another MCP server's tools do, when the session first calls one of them (issue #399). */
  private learnToolDescriptions(toolName: string): void {
    const mcp = mcpParts(toolName);
    const claude = this.claude;
    if (!mcp || mcp.server === LEDUNG_SERVER || this.mcpDescribed.has(mcp.server) || !claude || this.stopping) return;
    this.mcpDescribed.add(mcp.server);
    void mcpToolDescriptions(claude.query).then((found) => {
      for (const [name, description] of found) this.mcpDescriptions.set(name, description);
    });
  }

  /** The tool calls in an assistant message, kept for raiseRefusal; refusals in a user message's tool results. */
  private watchRefusals(m: SDKMessage): void {
    const content = (m.type === 'assistant' || m.type === 'user') && Array.isArray(m.message.content) ? m.message.content as unknown[] : [];
    for (const b of content as { type?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: unknown; is_error?: boolean }[]) {
      if (m.type === 'assistant' && b.type === 'tool_use' && b.id && b.name) {
        this.toolCalls.set(b.id, { toolName: b.name, input: b.input && typeof b.input === 'object' ? b.input as Record<string, unknown> : {} });
        this.learnToolDescriptions(b.name);
        // The latest few hundred are plenty: a refusal comes right after its call.
        if (this.toolCalls.size > 300) this.toolCalls.delete(this.toolCalls.keys().next().value!);
      }
      // Only an error result: a successful one that merely shows the words (a grep of this file) is no refusal.
      if (m.type === 'user' && b.type === 'tool_result' && b.is_error === true && b.tool_use_id) {
        const reason = classifierReason(b.content);
        if (reason === null) {
          void this.awayMerges?.ended(b.tool_use_id, false);
          continue;
        }
        this.awayMerges?.dropped(b.tool_use_id);
        const parent = (m as { parent_tool_use_id?: string | null }).parent_tool_use_id;
        const away = this.awayMergeRefused(b.tool_use_id, reason, parent);
        if (away) {
          const id = b.tool_use_id;
          void this.awayRefusal(id, reason, away).catch((e) => {
            console.error(`Away mode: a refused merge could not be checked: ${(e as Error).message}`);
            this.raiseRefusal(id, reason);
          });
        } else this.raiseRefusal(b.tool_use_id, reason, !!parent);
      }
      // A call that ran (issue #548): after a refusal, the session got on; and a refused call of the same kind is no longer needed.
      if (m.type === 'user' && b.type === 'tool_result' && b.is_error !== true && b.tool_use_id) {
        this.ranSeq++;
        // Codex has no hook after a call; for Claude Code its PostToolUse hook took it already (issue #210).
        void this.awayMerges?.ended(b.tool_use_id, true);
        const call = this.toolCalls.get(b.tool_use_id);
        if (call) this.refusedCallRan(call.toolName, call.input);
        if (this.turnOpen && !this.ranInTurn && this.turnStartedAt !== null) {
          this.ranInTurn = true;
          try {
            this.markRefusalsMovedOn(this.turnStartedAt, true);
          } catch (e) {
            console.error(`Refusals for session ${this.id}: ${(e as Error).message}`);
          }
        }
      }
    }
  }

  /**
   * The hook's whole answer for a settings change: what settingsChangeHook makes of it, or the person's Allow once on
   * its question. A board proposal (issue #873) that would be asked is refused first when the person's allow was for
   * boards that have changed since, or when the board's repo can't be read, so no request is shown that can't work.
   */
  private async settingsHook(toolName: string, raw: unknown, toolUseId: string | undefined, agentId: unknown): Promise<Record<string, unknown>> {
    const out = this.settingsChangeHook(toolName, raw);
    const allowed = this.settingsOnceOnTap(toolName, raw, out, toolUseId, agentId);
    if (allowed) return allowed;
    if (!BOARD_PROPOSAL_TOOLS.includes(toolName) || (out as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision !== 'ask') return out;
    const problem = this.outdatedBoardAllow(toolName, raw, agentId) ?? await this.management.boardProposalUnreadable(this.id, raw);
    return problem === null ? out : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: problem } };
  }

  /**
   * The person's unused Allow once for this very proposal, whose request showed other boards than the project has now:
   * used up here, and the manager told why nothing was saved. Its next call is asked anew. Null: there is none.
   */
  private outdatedBoardAllow(toolName: string, raw: unknown, agentId: unknown): string | null {
    const input = raw as Record<string, unknown>;
    const now = Date.now();
    const held = this.store.answeredSince(this.id, now - ONCE_GRANT_MS).filter((q) => refusalOf(q)?.held === 'prompt');
    const q = onceGrant(held, this.id, toolName, input, now, !!agentId);
    if (!q || !this.store.useWord(this.id, `q${q.id}`, ONCE_ACTION)) return null;
    return this.management.boardsChanged(String(input.project));
  }

  /**
   * The PreToolUse hook's answer for set_project_settings (issue #306): refused, asked of the user as a sensitive
   * call when it loosens what reaches them (Martin's a on question #687), else allowed, unless the project's own
   * sensitive lists name the tool. Only a manager has the tool; anyone else's call is refused. usage_publish the
   * same way: asked when it switches publishing on or moves it (issue #376).
   */
  private settingsChangeHook(toolName: string, raw: unknown): Record<string, unknown> {
    const out = (permissionDecision: 'allow' | 'ask' | 'deny', permissionDecisionReason: string) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } });
    // The Ledung Helper changes projects' settings too, through this same hook (docs/steps/ledung-helper.md); not usage_publish.
    const helper = this.management.isHelper(this.id);
    if (helper ? USAGE_PUBLISH_TOOLS.includes(toolName) || BOARD_PROPOSAL_TOOLS.includes(toolName) : this.store.getSession(this.id)?.role !== 'manager' || BASICS_TOOLS.includes(toolName) || LEDUNG_SETTING_TOOLS.includes(toolName)) {
      return out('deny', "Only a manager changes projects' settings.");
    }
    let decision: ReturnType<Management['settingsChange']>;
    try {
      decision = this.settingsDecision(toolName, raw, true);
    } catch (e) {
      return out('ask', `Ledung could not check this change (${(e as Error).message}), so it asks.`);
    }
    if ('deny' in decision) return out('deny', decision.deny);
    if ('ask' in decision) return out('ask', `Sensitive: ${decision.ask}`);
    const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const own = sensitiveHookOutput(toolName, input, this.sensitiveRules);
    return 'hookSpecificOutput' in own ? own : out('allow', USAGE_PUBLISH_TOOLS.includes(toolName)
      ? 'Allowed by Ledung: switching publishing off, or leaving it as it is.'
      : LEDUNG_SETTING_TOOLS.includes(toolName) ? "Allowed by Ledung: a change to Ledung's settings that opens nothing up."
      : "Allowed by Ledung: a change to a project's settings that loosens nothing.");
  }

  /**
   * The PreToolUse hook's answer for the Ledung Helper's start_run (#600): a start that can't work is refused before
   * anyone is asked; one whose run's steps start sessions is asked of the person as a sensitive call; any other runs.
   */
  private async runStartHook(raw: unknown): Promise<Record<string, unknown>> {
    const out = (permissionDecision: 'allow' | 'ask' | 'deny', permissionDecisionReason: string) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } });
    const runStart = this.helper?.runStart;
    if (!runStart) return out('deny', 'Starting runs is not available here.');
    let decision: Awaited<ReturnType<HelperRunStart['decide']>>;
    try {
      decision = await runStart.decide(raw);
    } catch (e) {
      return out('ask', `Ledung could not check this start (${(e as Error).message}), so it asks.`);
    }
    if ('deny' in decision) return out('deny', decision.deny);
    if ('ask' in decision) return out('ask', `Sensitive: ${decision.ask}`);
    return out('allow', 'Allowed by Ledung: a run whose steps start no session.');
  }

  /** The PreToolUse hook's answer for the Ledung Helper's update_ledung (#717): never let through, only asked or refused. */
  private async updateHook(raw: unknown): Promise<Record<string, unknown>> {
    const out = (permissionDecision: 'ask' | 'deny', permissionDecisionReason: string) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } });
    const update = this.helper?.update;
    if (!update) return out('deny', 'Updating Ledung is not available here.');
    try {
      const decision = await update.decide(raw);
      if ('deny' in decision) return out('deny', decision.deny);
      // The guard's type allows an "allow" (start_run's); this one never gives it, and would be asked even so.
      return out('ask', `Sensitive: ${'ask' in decision ? decision.ask : update.rule(raw)}`);
    } catch (e) {
      return out('ask', `Ledung could not check this update (${(e as Error).message}), so it asks.`);
    }
  }

  /** What the settings hook makes of a call: by tool, usage_publish, set_project_basics or set_project_settings. */
  private settingsDecision(toolName: string, raw: unknown, note: boolean): ReturnType<Management['settingsChange']> {
    if (USAGE_PUBLISH_TOOLS.includes(toolName)) return this.management.usagePublishChange(this.id, raw, note);
    if (BASICS_TOOLS.includes(toolName)) return this.management.basicsChange(this.id, raw, note);
    if (LEDUNG_SETTING_TOOLS.includes(toolName)) return this.management.ledungSettingChange(this.id, raw, note);
    if (BOARD_PROPOSAL_TOOLS.includes(toolName)) return this.management.boardProposalChange(this.id, raw);
    return this.management.settingsChange(this.id, raw, note);
  }

  /** The rule a set_project_settings prompt names: what it loosens, with before and after (issue #306). */
  private settingsChangeRule(toolName: string, input: Record<string, unknown>): string {
    try {
      const d = this.settingsDecision(toolName, input, false);
      if ('ask' in d) return d.ask;
    } catch {
      // The plain rule below.
    }
    return SETTINGS_CHANGE_RULE;
  }

  /** Remote Control for a manager, at once, new, resumed or reattached alike: the call waits for Claude Code
   *  to be up, and answers before the first turn ends, also while it waits on a permission prompt (#49 probe,
   *  SDK 0.3.295, 2026-10-13: the link at 1.8 s, the first result at 9.6 s). It used to wait for a new
   *  manager's first result (#19's first probe), which kept a manager stuck on a prompt out of the Claude app. */
  private startRemoteControl(): void {
    if (this.remote && this.claude) void this.remote.enable(this.claude.query);
  }

  /**
   * What Ledung's instructions to this session are made of (tools.ts instructions()): read on every launch, and by the
   * refresh check (issue #546), so both say the same. `flow` decides what a failed read of the project's flow gives.
   */
  private async instructionFacts(flow: (read: Promise<string | null>) => Promise<string | null>): Promise<Pick<ToolHandlers, 'userName' | 'role' | 'asksWhom' | 'grant' | 'colours' | 'workflow' | 'board' | 'airgap' | 'chat' | 'needRefusedCall'>> {
    const { role, project } = this.store.getSession(this.id)!;
    const manager = this.management.managerOf(this.id);
    return {
      // Here and not with the other handlers: its line is in the instructions, so the refresh check must see it as the
      // launch does, or every session is told the line is gone when nothing changed (issue #625).
      // Claude Code's auto mode refusals only: a Codex session has none in that form (#606).
      needRefusedCall: this.can.refusesCalls ? (why, which) => this.needRefusedCall(why, which) : undefined,
      userName: this.userName,
      role,
      asksWhom: manager ? `your manager "${manager.title}"` : this.userName,
      grant: this.grant,
      colours: this.chatColours,
      // Part of Ledung's instructions, so the length limit worked out from them covers it (#32).
      // ledung#115: with both, which says what.
      workflow: workflowLines(
        [this.workflow ? workflowInstructions(this.workflow, role) : null, this.devShipOff && devShipWarning(this.devShipOff, this.userName)].filter(Boolean).join(' ') || null,
        this.flow ? await flow(this.flow()) : null,
      ),
      board: role === 'manager' ? this.boardHandlers() : undefined,
      airgap: !!this.airgap,
      // A chat reaches managers here and on linked computers (issue #725); its line in the instructions says so.
      chat: project === CHATS && role !== 'manager',
    };
  }

  /**
   * At a manager's start: is the dev ship command its workflow's project config documents what its project's pattern
   * takes (issue #263)? Kept for its instructions, and the page is told either way. Only at a start: the instructions
   * refresh check (#546) reads no config, so an edited one doesn't restart a running manager. Never throws: a config
   * that is missing, can't be read or is outside the project folder (audit L17) is not checked.
   */
  private async checkDevShip(): Promise<void> {
    const text = this.workflow && this.devShip
      ? await this.readForStart(this.workflow.projectConfig, this.runner.kind !== 'docker', this.runner.cwd).catch(() => null)
      : null;
    this.devShipOff = devShipMismatch(text, this.devShip);
    this.devShipChecked?.(this.devShipOff);
  }

  /**
   * The instructions this session would get if it were launched now (issue #546); null for the Ledung Helper, which
   * has its own. Throws when the project's flow can't be read, so a passing read problem is never taken for a change.
   */
  async currentInstructions(): Promise<string | null> {
    if (this.helper) return null;
    const facts = await this.instructionFacts((flow) => flow);
    return instructions(facts as ToolHandlers);
  }

  /**
   * A new process brings in the instructions it is launched with at its next compact or clear; a fresh conversation
   * holds them from the start (issue #546). A reattached process keeps what it was launched with, so nothing changes.
   */
  private noteInstructionsLaunched(text: string | null): void {
    if (text === null || this.attachTo) return;
    this.store.setInstructionsState(this.id, this.resume ? { launched: text } : { launched: text, held: text });
  }

  /** A compact or clear went in: the conversation now holds what the process was launched with (issue #546). */
  private instructionsReloaded(compacted: boolean): void {
    const { launched, acted } = this.store.instructionsState(this.id);
    if (launched !== null) {
      // A compact or clear brings back the text the process was launched with. When that isn't the text Ledung last
      // sent it (a run's session told by note, its process still on the older text), the change counts as not handled,
      // so the next quiet check tells it again, counting from what it now holds (code review of PR #547, finding 1).
      // No loop: a note never compacts.
      const stale = acted !== null && acted !== instructionsFingerprint(launched);
      this.store.setInstructionsState(this.id, { held: launched, notebase: null, ...(stale ? { acted: null } : {}) });
    }
    const refreshed = this.store.instructionsRefreshing(this.id);
    if (refreshed === null) return;
    this.store.setInstructionsRefreshing(this.id, null);
    if (compacted) this.record('event', { text: refreshed.event });
  }

  /** Claude Code's options for this session: its profile's (#20), then Ledung's own, with Ledung's tool server last. */
  async claudeOptions(handlers: ConnectionHandlers): Promise<Options> {
    const { start, extra } = await this.claudeStart(handlers);
    return claudeOptions(start, extra);
  }

  /** Whether its agent may hand Codex a bounded job (codex_job, #573): the list says which do. */
  private get getsCodexJob(): boolean {
    return (agentById('codex')?.job?.from ?? []).includes(this.provider);
  }

  /** Ledung's tools for this session (ask_user and the rest), whichever agent runs it. */
  private async toolHandlers(): Promise<ToolHandlers> {
    const role = this.store.getSession(this.id)!.role;
    if (role === 'manager') await this.checkDevShip();
    return {
      ...(await this.instructionFacts((flow) => flow.catch(() => null))),
      tiers: () => this.management.questionTiers(this.id),
      ask: (question, options, about, aboutRequest, details, shots, sources, written) => this.ask(question, options, about, aboutRequest, details, shots, sources, written),
      attach: (sources) => attachSources(sources, this.sourceContext()),
      keepFiles: (files) => this.management.keepFiles(this.id, files),
      withdraw: (id, reason) => this.withdraw(id, reason),
      manager: role === 'manager' ? this.managerHandlers() : undefined,
      reach: this.reachHandlers(),
      runs: (this.runs ? await this.runs().catch(() => null) : null) ?? undefined,
      propose: role === 'manager' ? this.propose ?? undefined : undefined,
      self: role === 'manager' ? undefined : {
        compact: (note, then) => this.management.compactSelf(this.id, note, then),
        clear: (file, then, seconds) => this.management.clearSelf(this.id, file, then, seconds),
      },
      // Resource limits: sessions on this computer reserve their heavy work; a session reserves only for itself.
      resources: role !== 'manager' && this.store.getSession(this.id)!.runner === 'local' && this.gate.reserve && this.gate.release ? {
        reserve: (args) => this.gate.reserve!(this.id, args),
        release: () => this.gate.release!(this.id),
        ...(this.gate.resourceFacts?.() ?? { threads: 0, gpus: [] }),
      } : undefined,
      // Only while the config has Codex jobs on (issue #573): off, the session has no such tool, nor has a Codex session.
      codex: this.getsCodexJob && this.codex?.settings().enabled ? { run: (args, signal) => this.codexJob(args, signal) } : undefined,
      browser: this.browser ? { ...this.browser, session: this.id } : undefined,
    };
  }

  /**
   * Whether a Codex session may start here (issue #579), with how to fix it when not. What v1 leaves out is refused, not
   * run half-way (research for #56 §3.3): a container, lockdown level B, the Ledung Helper, and a manager where #603's
   * check has not passed (#606). Then Codex itself: switched on in
   * Ledung's config, found, the version Ledung speaks to, and signed in (by its own `login status`; Ledung never reads
   * its sign-in file).
   */
  private async codexPreflight(): Promise<void> {
    const settings = this.codex?.settings();
    if (!settings?.enabled) throw new Error('Codex is switched off in Ledung\'s config ("codex": {"enabled": true} turns it on).');
    if (this.runner.kind === 'docker') throw new Error('Codex sessions do not run in a container project yet.');
    if (this.airgap) throw new Error('Codex sessions are not available in a project in lockdown level B.');
    // The Ledung Helper stays on Claude Code (#606, out of scope); a manager may run on Codex since #606.
    if (this.helper) throw new Error('The Ledung Helper runs on Claude Code.');
    const manager = this.store.getSession(this.id)?.role === 'manager';
    const program = findCodex(settings.program);
    if (!program) throw new Error(`Codex was not found${settings.program ? ` at ${settings.program}` : ' on the PATH'}. Install it with \`npm install -g @openai/codex@${CODEX_NEWEST}\`, or set "codex": {"program": "<full path>"} in Ledung's config.`);
    const env = codexEnv(process.env, settings.home);
    // Every problem this start can see, named together (issue #754: one refusal each took the reporter three rounds).
    const problems: string[] = [];
    const version = codexVersion(await readCodexVersion(program, env));
    const versionProblem = codexVersionProblem(version);
    if (versionProblem) problems.push(versionProblem);
    // Asked only of a tested version: an untested one may not answer as these do.
    if (!versionProblem && !(await signedIn(program, env))) problems.push(`Codex is not signed in${settings.home ? ` (sign-in folder ${settings.home})` : ''}. ${signInHelp(settings).replace(/, then call it again\.$/, '.')}`);
    // None of the person's own Codex setup, as a Codex job loads none (issue #603, D1 (a)); app-server can't skip it.
    const home = codexHomeOf(env);
    const own = codexUserConfig(home);
    if (own.length) problems.push(userConfigRefusal(home, own));
    // An approved command must keep the deny list: refused where Ledung's real-Codex check showed it doesn't (#603).
    // A manager, with no manager above it reading its commands, only where that check has passed (#606).
    const { platform, proofs } = this.approvedRead;
    // By version too (issue #651): each tested version is proven on each system on its own. An untested version's own
    // refusal already says what this would.
    const approved = versionProblem ? null : manager ? approvedReadManagerRefusal(platform, version, proofs) : approvedReadRefusal(platform, version, proofs);
    if (approved) problems.push(approved);
    this.codexProgram = program;
    this.codexVersionRead = version;
    // The sandbox is checked by running Codex, so only a tested version with none of the person's own setup, where an
    // approved command keeps the deny list, is run (#603: nothing of theirs runs; self-check finding 2: nothing else
    // runs where the record says it doesn't keep it). Otherwise, on Windows, a sign-in folder with no sandbox mode saved
    // is one whose elevated sandbox isn't set up yet (Codex saves the mode when it is, #626): named now too (#754).
    let denied: string[] | null = null;
    if (!versionProblem && !own.length && !approved) {
      const deny = await this.codexDeny(env, settings.home);
      if ('problem' in deny) problems.push(deny.problem);
      else denied = deny.denied;
    } else if (platform === 'win32' && !savedWindowsSandbox(home)) {
      problems.push(elevatedSandboxHelp('Codex sessions', settings.home));
    }
    if (problems.length) throw new Error(codexStartRefusal(problems, !!this.resume));
    this.codexDenied = denied;
    // The page can't show what the sandbox stops (spike change 3): said once, where the session's calls are shown.
    if (!this.resume) this.record('event', { text: CODEX_UNSEEN_NOTE });
    // Every Codex session's sensitive commands meet Ledung's check before Codex runs them: its hook, trusted with the
    // hash Codex itself gives it (issue #631 for managers; a worker's too since Fluffy-Fluffy-and-Bouncy/Project-Ledung#503,
    // as its profile has the network and Codex asks about no command its sandbox can run). Without it the session doesn't
    // start, as its sensitive commands would run unchecked.
    try {
      // A hook that can't start lets every command through (self-check of #631), so it is run once here as Codex runs
      // it, on Windows through its launcher and cmd.exe (issue #639), and must hold a call it can't check.
      const command = await this.codexHookCommand();
      await codexHookRuns(command);
      const trust = await codexHookTrust({ program, home: settings.home, cwd: this.runner.cwd, hookArgs: hookFlag(command), command });
      this.codexHookArgs = [...hookFlag(command), ...hookTrustFlag(trust.key, trust.hash)];
    } catch (e) {
      throw new Error(`Ledung could not set up its check of this Codex ${manager ? 'manager' : 'session'}'s sensitive commands (${(e as Error).message}), so the ${manager ? 'manager' : 'session'} did not start.`);
    }
    this.update({ claudeProgram: null, effort: null });
  }

  /** What the Codex provider is given for this start (issue #579): what any agent needs, and Codex's program and sign-in. */
  private async codexStart(handlers: ConnectionHandlers): Promise<{ start: AgentStart; extra: CodexExtra }> {
    // A new process starts with the list owed, which its first prompt carries (#469); a reattached one has it.
    this.startReadingPending = !this.attachTo;
    const tools = await this.toolHandlers();
    this.noteInstructionsLaunched(instructions(tools));
    const settings = this.codex?.settings();
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
    // The project's model and effort are Claude Code's names: a Codex session takes only its own, else Codex's config.
    const effort = this.effort && CODEX_EFFORTS.has(this.effort) ? this.effort : undefined;
    const set = this.toolSet(tools);
    this.toolsCurrent = codexToolsFingerprint(set);
    const resume = this.attachTo ? undefined : this.codexResume(this.toolsCurrent);
    const start: AgentStart = {
      cwd: this.runner.cwd,
      model: codexModel(this.model) ?? settings?.model,
      ...(effort ? { effort } : {}),
      env,
      resume,
      permissionMode: this.store.getSession(this.id)!.permissionMode,
      prompts: this.input,
      tools: set,
      launch: (o) => {
        // Through the runner like every launch, so Codex gets no LEDUNG_* (sessionEnv).
        this.connection = connectHost(this.id, this.attachTo ? { attachTo: this.attachTo, fromSeq: this.store.hostSeq(this.id) } : { launch: this.runner.launchSpec(o) }, handlers);
        return this.connection;
      },
      // Every approval and every call of a Ledung tool passes one gate, as a Claude session's calls pass its hook (#604).
      onPermission: (toolName, input, opts) => this.codexGate(toolName, input, opts),
    };
    const extra: CodexExtra = {
      gateTool: (toolName, input, opts) => this.codexGate(toolName, input, opts),
      // After a Ledung call while the thread's tools are older than this Ledung's, as a Claude session's (#164, #606).
      toolNote: (toolName) => this.staleToolsNote(toolName),
      threadStarted: () => { if (this.toolsCurrent) this.store.setToolsSchema(this.id, this.toolsCurrent); },
      program: this.codexProgram ?? '',
      askedInput: (requestId) => this.store.pendingPermissionByRequest(this.id, requestId)?.input,
      home: settings?.home,
      ...(this.attachTo ? { reattachThread: this.store.getSession(this.id)?.threadId ?? undefined } : {}),
      promptContext: (text) => this.promptContext(text),
      // What Codex's loader can't reach, read again for each thread (issue #605): the preamble, Ledung's instructions,
      // the user's CLAUDE.md and the project's CLAUDE.local.md. Codex reads CLAUDE.md itself (CODEX_FALLBACK_DOCS).
      instructions: async () => {
        this.codexPassed = await codexPassedFiles(this.runner.cwd, extra.denied ?? []);
        return codexDeveloperInstructions(LEDUNG_SERVER, start.tools.instructions, this.codexPassed);
      },
    };
    if (this.attachTo && !extra.reattachThread) throw new Error('The Codex thread this session ran is not known, so it cannot be reconnected.');
    // The folders Codex's own setup trusted, marked untrusted on the app-server this start launches (issue #754), so no
    // project's own .codex config, hooks or rules load; a reattached app-server keeps the flags it started with.
    if (!this.attachTo) {
      const trusted = codexTrustedFolders(codexHomeOf(codexEnv(process.env, settings?.home)));
      extra.configArgs = untrustArgs(trusted);
      if (trusted.length) {
        this.record('event', { text: untrustNote(trusted) });
      }
    }
    // Its profile's MCP servers (issue #610), each tool asked; given at each thread's start, resume and clear.
    // Its deny rules from the profile's own settings and its settings file, the layer a Claude session gets them in.
    // A new start or resume read the file in start() (code and test review of PR #698, finding 1). A reattach reads it
    // too, since a clear opens a new thread with its rules, but a file that can't be read doesn't end a running session
    // (round 2, finding B): the transcript says why, and a later thread gets none of the profile's servers, never
    // more than the file would have left it.
    let fileProblem: string | null = null;
    if (this.attachTo) {
      try {
        await this.readSettingsFile();
      } catch (e) {
        fileProblem = (e as Error).message;
      }
    }
    const denyOf = (settings: unknown) => {
      const deny = (settings as { permissions?: { deny?: unknown } } | undefined)?.permissions?.deny;
      return Array.isArray(deny) ? deny.filter((r): r is string => typeof r === 'string') : [];
    };
    const mcp = codexMcpServers(this.profile?.mcpServers, LEDUNG_SERVER, [...(this.profile?.disallowedTools ?? []), ...denyOf(this.profile?.settings), ...denyOf(this.fileSettings)]);
    extra.mcpServers = fileProblem ? {} : mcp.servers;
    if (fileProblem) this.record('event', { text: `${fileProblem} This Codex session keeps running; a new thread (a clear) gets none of its profile's MCP servers until the file is fixed and the session restarted.` });
    if (!this.attachTo) this.noteCodexMcp(mcp);
    // Every Codex session's commands pass Ledung's hook (issue #631; a worker's since
    // Fluffy-Fluffy-and-Bouncy/Project-Ledung#503). A reattached app-server keeps the hook it started with; the state is
    // written again here, so a Ledung restart keeps the list current.
    this.writeHookState();
    this.hookStateGiven = true;
    extra.hook = {
      args: this.attachTo ? [] : this.codexHookArgs ?? [], env: { [HOOK_STATE_VAR]: this.hookStateFile() }, command: await this.codexHookCommand(),
      held: () => void this.codexHookHeld(),
    };
    // A new process gets the list codexPreflight checked (#581). A reattached thread keeps the profile it was opened
    // with, but a clear opens a new thread, so it gets the list too (self-check finding 1); its sandbox was checked at
    // the start, on this computer.
    extra.denied = this.attachTo ? await this.codexDenyList(settings?.home, false) : this.codexDenied ?? undefined;
    // A reattached manager's judge runs with the same program and list (#606); its preflight ran at its start.
    if (this.attachTo) {
      this.codexDenied = extra.denied ?? null;
      this.codexProgram ??= settings ? findCodex(settings.program) : null;
    }
    // The project's Claude skills it lacks (issue #610), copied with its deny list kept out; a reattached app-server keeps
    // the extra skill folder it was given (skills/extraRoots/set holds for its process).
    const skills = await this.deliverSkills('codex', extra.denied ?? []);
    if (skills?.folder) {
      extra.skillRoots = [skills.folder];
      extra.skillsRefused = (why) => this.record('event', { text: `Codex did not take the copied skills (${why}), so this session runs without them.` });
    }
    return { start, extra };
  }

  /** The ACP agent this session runs (issue #844); undefined: Claude Code, Codex or an unknown one. */
  private get acp(): AcpAgent | undefined {
    return acpAgent(this.provider);
  }

  /** Ledung's own files for an ACP session: its hook's state, its sandbox profile, its tools' socket. */
  private acpFile(name: string): string {
    return path.join(userDataDir(), 'agents', 'sessions', this.id.replace(/[^A-Za-z0-9_-]/g, '_'), name);
  }

  /**
   * Whether an ACP session may start here (issue #844), with how to fix it when not: what the trial (#843) left unsafe or
   * untried is refused, never run half-way. Then its walls are put up and tried once: Vibe's settings and hook in its
   * home, and the sandbox with this project's deny list (vibe.ts).
   */
  private async acpPreflight(agent: AcpAgent): Promise<void> {
    if (agent.id === 'antigravity') return this.antigravityPreflight(agent);
    const settings = this.vibe?.settings();
    if (!settings?.enabled) throw new Error(`${agent.name} is switched off in Ledung's config ("vibe": {"enabled": true} turns it on).`);
    if (this.runner.kind === 'docker') throw new Error(`${agent.name} sessions do not run in a container project yet.`);
    if (this.airgap) throw new Error(`${agent.name} sessions are not available in a project in lockdown level B.`);
    if (this.helper) throw new Error('The Ledung Helper runs on Claude Code.');
    if (this.store.getSession(this.id)?.role === 'manager') throw new Error(`${agent.name} can't be a manager yet: it takes no message while it works, and nothing of a manager's work has been tried with it. It can run a manager's sessions.`);
    // Always, as every session has files it may not read (Ledung's own data, at the least).
    const windows = this.codexPlatform === 'win32';
    if (!windows && this.codexPlatform !== 'darwin') throw new Error(`${agent.name} sessions run on macOS and Windows only for now: Ledung keeps your sensitive files unread with what those systems have for it, and has nothing as tight elsewhere.`);
    const program = findVibe(settings.program);
    if (!program) throw new Error(`${agent.name} was not found${settings.program ? ` at ${settings.program}` : ' on the PATH (vibe-acp)'}. Install version ${agent.versions.at(-1)}, for example with \`uv tool install mistral-vibe==${agent.versions.at(-1)}\`, or set "vibe": {"program": "<full path to vibe-acp>"} in Ledung's config.`);
    if (windows) return this.acpWindowsWalls(agent, settings, program);
    const fixed = vibeFixed({ program, node: process.execPath, env: process.env, dataDir: userDataDir(), named: this.vibe?.programs?.() });
    if (!fixed) throw new Error(`${agent.name} at ${program} is not installed in a Python environment of its own, so Ledung can't tell which files to keep its commands from changing. Install it with \`uv tool install mistral-vibe==${agent.versions.at(-1)}\`, and name that one in Ledung's config if the PATH has both ("vibe": {"program": "<full path to vibe-acp>"}).`);
    const home = vibeHome(settings, userDataDir());
    // Ledung's own folder, in which commands write: a link in its place is taken away.
    if (fs.lstatSync(this.acpCommandsHome(), { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(this.acpCommandsHome());
    const writes = await vibeWrites({ cwd: this.runner.cwd, named: this.vibe?.settingsFiles?.(), kept: [vibeFolder(home), this.acpCommandsHome()], folders: [...(this.vibe?.folders?.().all ?? []), userDataDir()], own: this.vibe?.folders?.().own }).catch((e: Error) => { throw new Error(`Ledung can't keep this ${agent.name} session's writes in bounds here, because ${e.message}, so it did not start.`); });
    this.acpWrites = { open: writes.open.flatMap(spellings), closed: writes.closed.flatMap(spellings) };
    const hookCommand = vibeHookCommand(process.execPath, vibeHookEntry());
    writeVibeHome(home, hookCommand);
    fs.mkdirSync(this.acpCommandsHome(), { recursive: true, mode: 0o700 });
    this.writeHookState();
    const found = await sensitiveFiles(this.runner.cwd, this.sensitiveRules.pathPatterns ?? []);
    if (found.cut) this.record('event', { text: codexSearchCutNote(MAX_ENTRIES).replaceAll('Codex', agent.name) });
    const denied = this.acpDenied(found.paths);
    this.codexDenied = denied;
    // For the next Ledung: what this process's sandbox keeps unread stays as it was at its start.
    fs.writeFileSync(this.acpFile('denied.json'), JSON.stringify(denied), { mode: 0o600 });
    fs.writeFileSync(this.acpFile('writes.json'), JSON.stringify(this.acpWrites), { mode: 0o600 });
    fs.writeFileSync(this.acpFile('walls.sb'), this.acpProfile({
      writes, denied, folder: vibeFolder(home),
      readable: [appDir(), process.execPath, this.hookStateFile()], writable: [vibeFolder(home), this.acpCommandsHome(), heldFile(this.hookStateFile())], commandsHome: this.acpCommandsHome(),
      // Ledung's own program too, which has the hook: not when this project is Ledung's own folder.
      fixed: [...fixed, ...(nativeWithin(appDir(), this.runner.cwd) || nativeWithin(this.runner.cwd, appDir()) ? [] : [appDir()])],
    }), { mode: 0o600 });
    try {
      await checkVibeWalls({ profileFile: this.acpFile('walls.sb'), canary: canaryFile(userDataDir()), secrets: found.paths.slice(0, 5), folder: vibeFolder(home), programs: [process.execPath, program], outside: os.homedir(), closed: [...writes.closed, ...writes.sealed.map((d) => path.join(d, '.ledung-start-check'))], hookCommand, env: vibeEnv(home, this.acpCommandsHome(), this.hookStateFile()), cwd: this.runner.cwd });
    } catch (e) {
      throw new Error(`Ledung could not put up what keeps this ${agent.name} session in bounds (${(e as Error).message}), so the session did not start.`);
    }
    if (!this.resume) this.record('event', { text: VIBE_WALLS_NOTE });
    this.acpGitHistory(agent, { wall: (c, a) => walled(this.acpFile('walls.sb'), c, a), git: 'git', env: vibeEnv(home, this.acpCommandsHome(), null), files: found.paths });
    this.update({ claudeProgram: null, effort: null });
  }

  /**
   * Whether a Google Antigravity session may start here (issue #931), with how to fix it when not; then its home, with its
   * settings and Ledung's hook, new at each start (antigravity.ts). No wall of Ledung's own: its terms forbid it.
   */
  private async antigravityPreflight(agent: AcpAgent): Promise<void> {
    const o = this.antigravity;
    const settings = o?.settings();
    if (!o || !settings?.enabled) throw new Error(`${agent.name} is switched off in Ledung's config ("antigravity": {"enabled": true} turns it on).`);
    if (this.runner.kind === 'docker') throw new Error(`${agent.name} sessions do not run in a container project yet.`);
    if (this.airgap) throw new Error(`${agent.name} sessions are not available in a project in lockdown level B.`);
    if (this.helper) throw new Error('The Ledung Helper runs on Claude Code.');
    if (this.store.getSession(this.id)?.role === 'manager') throw new Error(`${agent.name} can't be a manager yet: nothing of a manager's work has been tried with it. It can run a manager's sessions.`);
    if (this.codexPlatform !== 'darwin') throw new Error(`${agent.name} sessions run on macOS only for now: Ledung has tried it nowhere else.`);
    const kept = this.antigravityStopped();
    if (kept) throw new Error(kept);
    const setup = antigravityProjectSetup(this.runner.cwd).find((f) => folderFs.lstatSync(f, { throwIfNoEntry: false }));
    if (setup) throw new Error(`This project has an ${agent.name} set-up of its own (${setup}), which could answer ${agent.name}'s questions in your place, so Ledung does not start it there. Move it away to use ${agent.name} here.`);
    const program = findAntigravity(settings.program);
    if (!program) throw new Error(`${agent.name} was not found${settings.program ? ` at ${settings.program}` : ' on the PATH (agy)'}. Install version ${agent.versions.at(-1)} from Google and accept its terms yourself first, or set "antigravity": {"program": "<full path to agy>"} in Ledung's config.`);
    const key = await o.key();
    // Before the search: a pattern that comes during it is not in what the search finds.
    this.antigravityKept = this.antigravityKeeps();
    const found = await sensitiveFiles(this.runner.cwd, this.sensitiveRules.pathPatterns ?? []);
    if (found.cut) this.record('event', { text: codexSearchCutNote(MAX_ENTRIES).replaceAll('Codex', agent.name) });
    // Under their real names too: a folder can be given through a link, and macOS's sandbox goes by the real path.
    this.codexDenied = [...new Set(this.acpDenied(found.paths).flatMap((d) => [...spellings(d), openedPath(d)]))];
    const home = this.antigravityHomeDir();
    const hook = this.antigravityHook();
    writeAntigravityHome(home, this.codexDenied, hook);
    fs.mkdirSync(path.dirname(this.hookStateFile()), { recursive: true });
    fs.writeFileSync(this.acpFile('hook-command'), hook, { mode: 0o600 });
    fs.writeFileSync(this.acpFile('denied.json'), JSON.stringify(this.codexDenied), { mode: 0o600 });
    fs.writeFileSync(this.acpFile('kept.json'), JSON.stringify(this.antigravityKept), { mode: 0o600 });
    this.writeHookState();
    // git says 1 for a name that isn't set.
    const git = async (name: string) => (await runWithInput('git', ['-C', this.runner.cwd, 'config', '--get', name], null, 10_000).catch(() => ({ stdout: '' }))).stdout.trim();
    const [name, email] = await Promise.all([git('user.name'), git('user.email')]);
    this.antigravityRun = {
      program,
      // Its home isn't the person's, so git there doesn't know who commits.
      env: { ...antigravityEnv(home, key), ...(name ? { GIT_AUTHOR_NAME: name, GIT_COMMITTER_NAME: name } : {}), ...(email ? { GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_EMAIL: email } : {}) },
    };
    const grew = this.antigravityStopped();
    if (grew) throw new Error(grew);
    const { [ANTIGRAVITY_KEY_VAR]: _key, ...env } = this.antigravityRun.env;
    await checkAntigravityHook(hook, this.runner.cwd, env).catch((e: Error) => { throw new Error(`${e.message}, so the ${agent.name} session did not start: without it, web searches, scheduled prompts and subagents would run unasked.`); });
    fs.rmSync(seenFile(this.hookStateFile()), { force: true });
    if (!this.resume) this.record('event', { text: `${agent.name} asks Ledung before every command and file change, and its commands run in its own sandbox. They can see the API key it runs with.` });
    this.update({ claudeProgram: null, effort: null });
  }

  /** What the start of an Antigravity session made: its program and environment. */
  private antigravityRun: { program: string; env: Record<string, string> } | null = null;
  private readonly antigravitySeen: { calls: SeenCall[]; bytes: number } = { calls: [], bytes: 0 };
  private antigravityHomeDir(): string { return antigravityHome(userDataDir(), this.id); }
  private antigravityHook(): string { return antigravityHookCommand(process.execPath, antigravityHookEntry(), this.hookStateFile()); }

  /** What decides which files it may not read: the path patterns and the other projects in lockdown, as they are now. */
  private antigravityKeeps(): string[] { return [...this.sensitiveRules.pathPatterns ?? [], ...(this.vibe?.lockedFolders() ?? []).map((f) => `folder ${f}`)]; }
  /** The same at its start, which its settings and sandbox go by until it starts again; null: it starts now. */
  private antigravityKept: string[] | null = null;

  /** Why no Antigravity session runs in this project now; null: it may. What it may not read can grow while it runs. */
  private antigravityStopped(): string | null {
    if (!this.antigravity?.keepsFiles(this.sensitiveRules)) return null;
    if (ANTIGRAVITY_KEEPS_FILES) {
      const grew = this.antigravityKept && this.antigravityKeeps().some((k) => !this.antigravityKept!.includes(k));
      return grew ? "Not run: since this session started, this project got more files that its sessions may not read (path patterns on its sensitive list, or another project in lockdown), and Antigravity keeps only those unread that it started with. Tell the person: this session goes on once it is stopped and resumed." : null;
    }
    return "This project has files that its sessions may not read (path patterns on its sensitive list, or another project in lockdown), and Antigravity's sandbox has not yet passed Ledung's test that it keeps such files unread. So Ledung does not run Antigravity here.";
  }

  /**
   * The file of this call when a file tool of Antigravity's asks for one that is denied or in a denied folder; null: none.
   * Its sandbox is around its commands only, and its own rule for a folder may not cover what is in it.
   */
  private antigravityKeptFile(toolName: string, input: Record<string, unknown>): string | null {
    if (this.provider !== 'antigravity' || !['Read', 'Write', 'Edit'].includes(toolName) || typeof input.file_path !== 'string') return null;
    // Without regard to case, as most Macs' disks.
    const fold = (f: string) => f.normalize('NFC').toLowerCase();
    const denied = (this.codexDenied ?? []).map(fold);
    const named = input.file_path;
    const at = [...new Set([...spellings(path.resolve(this.runner.cwd, named)), openedPath(path.isAbsolute(named) ? named : `${this.runner.cwd}${path.sep}${named}`)])];
    if (at.some((f) => denied.some((d) => fold(f) === d || fold(f).startsWith(`${d}${path.sep}`)))) return named;
    // A folder that came after the start, or that its search didn't get to, by the patterns themselves.
    const roots = spellings(this.runner.cwd);
    const folders = at.flatMap((f) => foldersAbove(f).filter((d) => roots.some((r) => d.startsWith(`${r}${path.sep}`))));
    return folders.some((d) => matchSensitive('Read', { file_path: d }, this.sensitiveRules, this.alwaysAsked, this.matchOptions)) ? named : null;
  }

  /** What differs for Antigravity in what an ACP agent is given (acpStart). */
  private antigravityExtra(): Partial<AcpExtra> {
    const home = this.antigravityHomeDir();
    const program = this.antigravityRun?.program ?? '';
    const real = (f: string) => { try { return folderFs.realpathSync(f); } catch { return null; } };
    return {
      program: { command: program, args: ANTIGRAVITY_ARGS },
      // With the command it was started with: Ledung or Node can have moved since (an update, then /clear).
      confirm: () => confirmAntigravityHome(home, fs.readFileSync(this.acpFile('hook-command'), 'utf8')),
      hookLimitMs: HOOK_LIMIT_SECONDS * 1000 + 1000,
      hookSaw: (id, tool, input) => hookLetOn(readSeen(this.hookStateFile(), this.antigravitySeen), id, tool, input),
      // By its real path, so no link in there leads out.
      ownFile: (input) => {
        const [root, file] = [real(path.join(home, '.gemini')), typeof input.file_path === 'string' && path.isAbsolute(input.file_path) ? real(input.file_path) : null];
        return !!root && !!file && file.startsWith(`${root}${path.sep}`);
      },
      signInHelp: "Check the API key Ledung starts it with, and that you have accepted Google's terms for it yourself.",
    };
  }

  /** Says which sensitive files git's history has. Not waited for: a long history takes git a while. */
  private acpGitHistory(agent: AcpAgent, o: Omit<Parameters<typeof inGitHistory>[0], 'cwd'>): void {
    void inGitHistory({ ...o, cwd: this.runner.cwd }).then((kept) => {
      if (kept.length && !this.detaching) this.record('event', { text: `This project's git history has ${kept.slice(0, 5).join(', ')}${kept.length > 5 ? ` and ${kept.length - 5} more of its sensitive files` : ''}. The sandbox keeps the file itself unread, but a git command can still show what was committed. ${agent.name} asks before every command.` });
    }).catch((e) => console.error(`Git history for session ${this.id}: ${(e as Error).message}`));
  }

  /** What a start on Windows made for this session (vibe-windows.ts); null: another system, or not started here. */
  private acpWindows: { exe: string; shell: VibeShell; env: Record<string, string> } | null = null;

  /**
   * The rest of acpPreflight on Windows (issue #848): the same walls, held by Ledung's own launcher and access rules on the
   * files. The rules are set here, for the check, and taken over by the launcher when the agent starts in it; whatever ends
   * this start before that puts them back.
   */
  private async acpWindowsWalls(agent: AcpAgent, settings: VibeSettings, program: string): Promise<void> {
    const dataDir = userDataDir();
    const home = vibeHome(settings, dataDir);
    if (vibeFolder(home).length > VIBE_HOME_MAX) throw new Error(`${agent.name}'s home folder ${home} has too long a path: its own files in there would pass the 260 characters Windows takes. Give it a shorter one, for example "vibe": {"home": "C:\\\\vibe-home"}.`);
    const bounds = (e: Error) => new Error(`Ledung can't keep this ${agent.name} session in bounds here, because ${e.message}, so it did not start.`);
    const writes = await vibeWrites({ cwd: this.runner.cwd, named: this.vibe?.settingsFiles?.(), folders: [...(this.vibe?.folders?.().all ?? []), dataDir] }).catch((e: Error) => { throw bounds(e); });
    const [exe, shell] = await Promise.all([wallsProgram(dataDir), vibeShell(dataDir, this.vibe?.shell?.() ?? 'bash')]).catch((e: Error) => { throw bounds(e); });
    const hookCommand = vibeWindowsHook(shell.kind, process.execPath, vibeHookEntry());
    writeVibeHome(home, hookCommand);
    const found = await sensitiveFiles(this.runner.cwd, this.sensitiveRules.pathPatterns ?? []);
    if (found.cut) this.record('event', { text: codexSearchCutNote(MAX_ENTRIES).replaceAll('Codex', agent.name) });
    const denied = this.acpDenied(found.paths);
    this.codexDenied = denied;
    // A name of this start's own: a resume can begin while the end before it still puts rules back.
    const user = `${this.id.replace(/[^A-Za-z0-9_-]/g, '_')}-${Date.now()}`;
    const install = path.dirname(path.dirname(program));
    fs.mkdirSync(path.dirname(this.hookStateFile()), { recursive: true });
    let plan: ReturnType<typeof writeWindowsPlan>;
    try {
      plan = writeWindowsPlan(this.acpFile('walls.plan'), {
        dataDir, cwd: this.runner.cwd, project: this.vibe?.projectFolder?.(), folders: this.vibe?.folders?.(), writes, denied, home, commandsHome: this.acpCommandsHome(), temp: this.acpTemp(), stateFile: this.hookStateFile(),
        readable: [appDir(), process.execPath], low: lowFolders(os.homedir()), alone: this.acpAlone(),
        fixed: [program, ...(fs.existsSync(path.join(install, 'pyvenv.cfg')) ? [install] : []), process.execPath, ...programsInside(this.runner.cwd, this.vibe?.programs?.() ?? []), ...(nativeWithin(appDir(), this.runner.cwd) ? [] : [appDir()])],
      });
    } catch (e) {
      throw bounds(e as Error);
    }
    this.acpWrites = { open: [...plan.open, this.acpCommandsHome(), this.acpTemp()].flatMap(spellings), closed: plan.closed.flatMap(spellings), missing: plan.missing, user };
    this.writeHookState();
    fs.writeFileSync(this.acpFile('denied.json'), JSON.stringify(denied), { mode: 0o600 });
    fs.writeFileSync(this.acpFile('writes.json'), JSON.stringify(this.acpWrites), { mode: 0o600 });
    const env = vibeWindowsEnv({ home, commandsHome: this.acpCommandsHome(), temp: this.acpTemp(), stateFile: this.hookStateFile(), shell });
    this.acpWindows = { exe, shell, env };
    let openPlaces: string | null;
    try {
      const left = await applyWalls(exe, this.acpFile('walls.plan'), user);
      openPlaces = openPlacesNote(await this.acpOpenDisks(exe).catch(() => null), left);
      await checkWindowsWalls({ exe, plan: this.acpFile('walls.plan'), canary: canaryFile(dataDir), secrets: found.paths.slice(0, 5), folder: vibeFolder(home), outside: os.homedir(), open: this.runner.cwd, closed: plan.closed, low: plan.low.filter((d) => !left.includes(d)), hookCommand, shell, env, cwd: this.runner.cwd });
    } catch (e) {
      await this.acpEnded();
      if (e instanceof OtherProjectRuns) throw e;
      throw new Error(`Ledung could not put up what keeps this ${agent.name} session in bounds (${(e as Error).message}), so the session did not start.`);
    }
    if (!this.resume) this.record('event', { text: VIBE_WINDOWS_NOTE });
    // At every start: a stick can be in now that wasn't the last time.
    if (openPlaces) this.record('event', { text: openPlaces });
    const git = shell.path.map((d) => path.join(d, 'git.exe')).find((f) => fs.existsSync(f));
    if (git) this.acpGitHistory(agent, { wall: (c, a) => windowsWalled(exe, this.acpFile('walls.plan'), null, c, a), git, env, files: found.paths });
    this.update({ claudeProgram: null, effort: null });
  }

  /** Where another project may have no session at the same time; apart as tests run beside others that have one. */
  private acpAlone(): 'pc' | 'data' {
    return 'pc';
  }

  /** The connected disks nothing can be closed on; apart so that a test never looks at this computer's own. */
  private acpOpenDisks(exe: string): ReturnType<typeof openDisks> {
    return openDisks(exe);
  }

  /** The temporary folder of an ACP session's commands on Windows, one per project folder as their home is. */
  private acpTemp(): string {
    return path.join(userDataDir(), 'agents', 'temp', path.basename(this.acpCommandsHome()));
  }

  /** The rest of an ACP session's end, which a stop waits for. */
  private acpEnding: Promise<void> | null = null;

  /** On Windows: puts the access rules back once the agent has ended, if its launcher couldn't, and names settings that appeared. */
  private async acpEnded(): Promise<void> {
    const w = this.acpWrites;
    if (this.codexPlatform !== 'win32' || !w?.user) return;
    this.acpWrites = { ...w, user: undefined };
    const say = (text: string) => { if (!this.detaching) this.record('event', { text }); };
    try {
      await releaseWalls(await wallsProgram(userDataDir()), this.acpFile('walls.plan'), w.user);
    } catch (e) {
      say(`Ledung could not put back all the access rules it had set for the session (${(e as Error).message}). It tries again at its next start.`);
    }
    const note = appearedNote(w.missing ?? [], this.runner.cwd);
    if (note) say(note);
  }

  /** The sandbox's profile, apart so that a test can leave a wall out and see the start refused. */
  private acpProfile(walls: VibeWalls): string {
    return vibeProfile(walls);
  }

  /** Where this session's sandbox lets it write, by real path, as at its start; null: not known. */
  private acpWrites: { open: string[]; closed: string[]; /** Windows: the closed names that weren't there, and who the rules are set for. */ missing?: string[]; user?: string } | null = null;
  /** What the sandbox was already said to have refused. */
  private readonly acpRefusals = new Set<string>();

  /**
   * Says in the transcript that the sandbox may have refused a command something, which prints only the system's words for
   * it: each once. "May", as a command can also print those words from a file.
   */
  private acpRefused(output: string): void {
    const lines = output.split('\n').filter((l) => (this.codexPlatform === 'win32' ? /permission denied|access is denied|access to the path .* is denied|PermissionDenied|UnauthorizedAccess|\bEPERM\b/i : /operation not permitted|\bEPERM\b/i).test(l)).map((l) => l.trim().slice(0, 300)).filter((l) => !this.acpRefusals.has(l));
    if (!lines.length) return;
    for (const l of lines) this.acpRefusals.add(l);
    this.record('event', { text: `A command printed \`${lines.slice(0, 3).join('\` \`')}\`${lines.length > 3 ? ` and ${lines.length - 3} more` : ''}. Those are ${this.codexPlatform === 'win32' ? "Windows'" : "macOS's"} words when it refuses something, so the sandbox around this session may have refused it. If it did, Allow doesn't change it: the session writes only in the project, its git data and the temporary folder, not in the settings and hooks of Claude Code, Codex and git, and reads no sensitive file. If it is needed, do it yourself.` });
  }

  /** The `$HOME` of an ACP session's commands: one per project folder, so tools keep their caches there and nothing crosses. */
  private acpCommandsHome(): string {
    return path.join(userDataDir(), 'agents', 'homes', createHash('sha256').update(this.runner.cwd).digest('hex').slice(0, 16));
  }

  /** What an ACP session's sandbox keeps unread, with these sensitive files of the project. */
  private acpDenied(sensitive: readonly string[]): string[] {
    return [...sessionDenied({ dataDir: userDataDir(), lockedFolders: this.vibe?.lockedFolders() ?? [], sensitive: [...sensitive] }), path.join(os.homedir(), '.codex')];
  }

  /** What an ACP agent is given for this start or reattach (issue #844). */
  private async acpStart(agent: AcpAgent, handlers: ConnectionHandlers): Promise<{ start: AgentStart; extra: AcpExtra }> {
    this.startReadingPending = !this.attachTo;
    const tools = await this.toolHandlers();
    this.noteInstructionsLaunched(instructions(tools));
    const set = this.toolSet(tools);
    // Given again at every start and resume, so only a reattached session's list can be older than Ledung's.
    this.toolsCurrent = codexToolsFingerprint(set);
    if (!this.attachTo) this.store.setToolsSchema(this.id, this.toolsCurrent);
    const info = this.store.getSession(this.id)!;
    const thread = this.attachTo ? info.threadId ?? undefined : undefined;
    if (this.attachTo && !thread) throw new Error(`The ${agent.name} conversation this session ran is not known, so it cannot be reconnected.`);
    const settings = this.vibe?.settings();
    const home = vibeHome(settings ?? {}, userDataDir());
    const program = findVibe(settings?.program);
    const windows = this.codexPlatform === 'win32';
    // A restarted Ledung knows the key again before it stores a line the session's commands may have printed it in.
    if (this.attachTo && agent.id === 'antigravity') await this.antigravity?.key().catch((e: Error) => this.record('event', { text: `${e.message} Until then Ledung can't take the key out of what this session prints.` }));
    this.acpTools = await AcpToolServer.open({
      ...(windows ? { ownPipe: (pipe: string) => ownPipe(userDataDir(), pipe) } : {}),
      file: this.acpFile('tools.json'), entry: acpToolsEntry(), tools: set,
      gate: (toolName, input, opts) => this.codexGate(toolName, input, opts), note: (toolName) => this.staleToolsNote(toolName),
    });
    if (this.attachTo) try { this.acpWrites = JSON.parse(fs.readFileSync(this.acpFile('writes.json'), 'utf8')) as typeof this.acpWrites; } catch { /* The sandbox refuses all the same, only in fewer words. */ }
    this.acpLines = new AcpMessages(agent, LEDUNG_SERVER, this.runner.cwd, thread ?? this.resume ?? null);
    // One started before this was kept had nothing it may not read.
    if (this.attachTo && agent.id === 'antigravity') try { this.antigravityKept = JSON.parse(fs.readFileSync(this.acpFile('kept.json'), 'utf8')) as string[]; } catch { this.antigravityKept = []; }
    // The state again at a reattach, so a Ledung restart keeps the hook's list current.
    this.writeHookState();
    this.hookStateGiven = true;
    if (this.attachTo) {
      try {
        this.codexDenied = JSON.parse(fs.readFileSync(this.acpFile('denied.json'), 'utf8')) as string[];
      } catch {
        this.codexDenied = null;
      }
    }
    const antigravity = agent.id === 'antigravity';
    // The project's own model is another agent's name for one: only a model no other agent has is passed.
    const model = this.model && !modelAgents(this.model).some((a) => a !== agent.id) ? this.model : antigravity ? this.antigravity?.settings().model ?? ANTIGRAVITY_MODEL : settings?.model;
    const start: AgentStart = {
      cwd: this.runner.cwd, model, effort: this.effort, resume: this.attachTo ? undefined : this.resume ?? undefined,
      // A reattached agent keeps the environment it has.
      env: antigravity ? this.antigravityRun?.env ?? {} : windows ? this.acpWindows?.env ?? {} : vibeEnv(home, this.acpCommandsHome(), this.hookStateFile()),
      permissionMode: info.permissionMode, prompts: this.input, tools: set,
      launch: (o) => {
        this.connection = connectHost(this.id, this.attachTo ? { attachTo: this.attachTo, fromSeq: this.store.hostSeq(this.id) } : { launch: this.runner.launchSpec(o) }, handlers);
        return this.connection;
      },
      onPermission: (toolName, input, opts) => this.codexGate(toolName, input, opts),
    };
    const extra: AcpExtra = {
      agent, program: windows ? windowsWalled(this.acpWindows?.exe ?? '', this.acpFile('walls.plan'), this.acpWrites?.user ?? this.id, program ?? '') : walled(this.acpFile('walls.sb'), program ?? ''), mcpServers: [this.acpTools.server],
      ...(thread ? {
        reattachThread: thread, turnRunning: info.status === 'running' || info.status === 'waiting',
      } : {}),
      saved: {
        read: () => { try { return JSON.parse(fs.readFileSync(this.acpFile('state.json'), 'utf8')) as AcpSaved; } catch { return null; } },
        // Calls are named in it, in the prompt that tells of them too, and they can have Antigravity's key in them.
        write: (s) => writeFileSafely(this.acpFile('state.json'), JSON.stringify(this.antigravity ? this.antigravity.blank(s) : s), { mode: 0o600 }),
      },
      promptContext: (text) => this.promptContext(text),
      instructions: async () => {
        // Searched now: a restart forgets the list, and a file may have become sensitive since the start.
        const found = await sensitiveFiles(this.runner.cwd, this.sensitiveRules.pathPatterns ?? []);
        const passed = await (antigravity ? antigravityPassedFiles : acpPassedFiles)(this.runner.cwd, this.acpDenied(found.paths));
        const itself = antigravity && folderFs.existsSync(path.join(this.runner.cwd, 'AGENTS.md')) ? path.join(this.runner.cwd, 'AGENTS.md') : null;
        this.record('event', { text: acpInstructionsNote(agent.name, passed, itself) });
        return acpInstructions(agent.name, LEDUNG_SERVER, set.instructions, passed, antigravity ? antigravityTold(!!this.antigravity?.keepsFiles(this.sensitiveRules)) : windows ? VIBE_WINDOWS_TOLD : VIBE_WRITES_TOLD);
      },
      knownCall: (id) => this.store.toolCall(this.id, id),
      note: (text) => this.record('event', { text }),
      // One that waited for the turn before it: the session is at work again before the agent says anything.
      sending: () => {
        if (this.stopping || this.detaching) return;
        if (this.store.getSession(this.id)?.status === 'idle') this.update({ status: 'running' });
        this.beginTurn(this.usage.currentTrigger);
      },
      checkHeld: () => void this.codexHookHeld(),
      ...(antigravity ? {} : { printed: (output: string) => this.acpRefused(output) }),
      signInHelp: `Sign in once in your own terminal, on this computer: ${windows ? vibeWindowsSignIn(program, home) : vibeSignIn(program, home)}`,
      ...(antigravity ? this.antigravityExtra() : {}),
    };
    return { start, extra };
  }

  /**
   * What an ACP agent asks that Ledung lets through by itself (issue #844): it is set to ask before every read, and a
   * read in the project of a file that isn't sensitive asks nobody with any agent of Ledung's. By the file's real path,
   * so a link out of the project is asked about.
   */
  private async acpUnasked(toolName: string, input: Record<string, unknown>): Promise<boolean> {
    if (toolName === 'TodoWrite') return true;
    if (toolName !== 'Read' && toolName !== 'Grep') return false;
    if (matchSensitive(toolName, input, this.sensitiveRules, this.alwaysAsked, this.matchOptions)) return false;
    const named = input.file_path ?? input.path ?? (toolName === 'Grep' ? '.' : null);
    if (typeof named !== 'string') return false;
    const [root, file] = await Promise.all([this.runner.cwd, path.resolve(this.runner.cwd, named)].map((p) => folderFs.promises.realpath(p).catch(() => null)));
    if (!root || !file) return false;
    const rel = path.relative(root, file);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
    if (matchSensitive(toolName, { ...input, file_path: file }, this.sensitiveRules, this.alwaysAsked, this.matchOptions)) return false;
    return toolName === 'Read' || this.acpSearchable(file);
  }

  /**
   * Whether a search of this folder can only reach sensitive files the sandbox keeps unread: one that came after the
   * start, or that the start's own search didn't get to, isn't, and Vibe's search would print it.
   */
  private async acpSearchable(folder: string): Promise<boolean> {
    const kept = new Set((this.codexDenied ?? []).flatMap(spellings));
    try {
      const found = await sensitiveFiles(folder, this.sensitiveRules.pathPatterns ?? []);
      return !found.cut && found.paths.every((p) => spellings(p).some((s) => kept.has(s)));
    } catch {
      return false;
    }
  }

  /** Ledung's end of an ACP agent's tools closes: for good once the agent has ended, else its relay waits for the next Ledung. */
  private closeAcpTools(forGood: boolean): void {
    try {
      this.acpTools?.close(forGood);
    } catch (e) {
      console.error(`Tools of session ${this.id}: ${(e as Error).message}`);
    }
    this.acpTools = null;
    if (forGood) this.acpEnding = this.acpEnded();
  }

  /**
   * The other agent's project skills this session lacks (issue #610, project-skills.ts), copied for it at a new process's
   * start into Ledung's folder for it, rebuilt each time; null when none is delivered (a reattached process keeps the
   * copies it started with). `denied`: what the session is refused, kept out of the copies with the sensitive list.
   */
  private async deliverSkills(agent: SkillAgent, denied: readonly string[]): Promise<SkillCopy | null> {
    if (this.attachTo) return null;
    if (this.projectSkillSource === null || this.helper || (this.runner.kind ?? 'local') !== 'local') {
      // Nothing for it now, so none from an earlier start stays either: a project locked since keeps no copy outside its
      // walls (self-check round 2, finding 1).
      await fs.promises.rm(skillCopyDir(userDataDir(), this.id), { recursive: true, force: true });
      return null;
    }
    const found = await projectSkills(this.runner.cwd).catch((e) => {
      if (!unanswered(e)) throw e;
      this.record('event', { text: `The project's skills for its other agent are not delivered at this start: ${e.message}` });
      return { claude: [], codex: [] };
    });
    const delivered = skillsToDeliver(agent, found, this.projectSkillSource);
    // Called with none too, so a copy left from an earlier start goes.
    const copy = await copySkills(agent, delivered, skillCopyDir(userDataDir(), this.id), { denied, pathPatterns: this.sensitiveRules.pathPatterns ?? [] });
    const note = deliveryNote(agent, delivered, copy);
    if (note) this.record('event', { text: note });
    if (!copy.folder) return null;
    return copy;
  }

  /** The profile's settings file (its settingsFile), read from the project folder; throws when it is missing or broken. */
  private async readSettingsFile(): Promise<void> {
    const file = this.profile?.settingsFile;
    if (file) this.fileSettings = parseSettingsFile(file, await this.runner.readProjectFile(settingsFilePath(file)));
  }

  /** What the transcript says at a Codex start about its profile's MCP servers (issue #610), when it names any. */
  private noteCodexMcp(mcp: ReturnType<typeof codexMcpServers>): void {
    const given = Object.keys(mcp.servers);
    if (!given.length && !mcp.left.length) return;
    const name = this.store.getSession(this.id)?.profile ?? 'full';
    const parts = [
      given.length ? `MCP servers from its profile "${name}": ${given.join(', ')}. Every tool of theirs asks before it runs, and the call goes where a Claude session's would.` : '',
      ...mcp.left.map((l) => `Left out: "${l.name}", since ${l.why}.`),
    ];
    this.record('event', { text: parts.filter(Boolean).join(' ') });
  }

  /**
   * The thread a new Codex process resumes, or undefined for a new thread, with the tool list's fingerprint kept as the
   * thread's (issue #606). Codex takes tools only when a thread starts (thread/resume has no dynamicTools), so a resumed
   * thread can never get the tools of a Ledung updated since it began. A manager's restart then opens a new thread for
   * the same session, saying so in the transcript, so restart_self (#597) brings it the new list. A worker keeps its
   * thread and conversation, and is told its tools are old (STALE_TOOLS_NOTE). Each thread Codex starts (a start, this
   * new thread, a clear) records the fingerprint as the session's (CodexExtra.threadStarted).
   */
  private codexResume(fingerprint: string): string | undefined {
    const resume = this.resume ?? undefined;
    const stale = !!resume && this.store.toolsSchema(this.id) !== fingerprint;
    if (stale && this.store.getSession(this.id)?.role === 'manager') {
      this.record('event', { text: "Ledung's tools changed since this Codex thread began, and Codex takes tools only when a thread starts, so this restart opened a new Codex thread for the session. The conversation above stays here but is not in the new thread: the manager starts from its instructions and start-reading list." });
      return undefined;
    }
    return resume;
  }

  /**
   * What a Codex session's commands are refused (issue #581, codex-profile.ts). The search for sensitive files stops
   * at MAX_ENTRIES; then the transcript says files past it are not kept from Codex (`tell`; self-check finding 2).
   */
  private async codexDenyList(home: string | undefined, tell: boolean): Promise<string[]> {
    const found = await sensitiveFiles(this.runner.cwd, this.sensitiveRules.pathPatterns ?? []);
    if (found.cut) {
      console.error(`Codex session ${this.id}: the search for sensitive files stopped after ${MAX_ENTRIES} entries in ${this.runner.cwd}.`);
      if (tell) this.record('event', { text: codexSearchCutNote(MAX_ENTRIES) });
    }
    return sessionDenied({ dataDir: userDataDir(), lockedFolders: this.codex?.lockedFolders() ?? [], codexHome: home, sensitive: found.paths });
  }

  /**
   * codexDenyList, after checking that this computer's Codex sandbox, under that profile, keeps a file in Ledung's data
   * folder unread: otherwise the session is refused, as a Codex job is, since nothing else would stop a command
   * reading the sign-in token.
   */
  private async codexDeny(env: Record<string, string>, home: string | undefined): Promise<{ denied: string[] } | { problem: string }> {
    const dataDir = userDataDir();
    const denied = await this.codexDenyList(home, true);
    // With the trusted folders marked untrusted, as the session's own app-server is (issue #754, self-check finding 1),
    // so the check runs under the config the session will.
    const untrust = untrustArgs(codexTrustedFolders(codexHomeOf(env)));
    const check = await sandboxCheck(this.codexProgram ?? '', env, this.runner.cwd, denied, canaryFile(dataDir), undefined, { args: [...untrust, ...sessionProfileArgs(denied)], name: SESSION_PROFILE });
    if (!check.holds) {
      // Codex's elevated Windows sandbox not set up yet (issue #626): the step that sets it up, not a failed check.
      if (ELEVATED_SANDBOX_MISSING.test(check.said)) return { problem: elevatedSandboxHelp('Codex sessions', home) };
      return { problem: "Codex's sandbox on this computer did not keep Ledung's data folder unread, so Codex sessions can't run here." };
    }
    return { denied };
  }

  /** What the provider is given for this start (issue #578): what any agent needs, and what only Claude Code takes. */
  private async claudeStart(handlers: ConnectionHandlers): Promise<{ start: AgentStart; extra: ClaudeExtra }> {
    // The profile's options (#20). Plugins go off one by one, by the ids the session's own settings name;
    // a running process being reattached already has its plugins, so it isn't asked again.
    const limit = this.learnedTools?.limit && !this.attachTo ? this.learnedTools.limit : null;
    const pluginIds = this.profile && (needsPluginIds(this.profile, this.pluginsOff) || limit) && !this.attachTo
      ? pluginIdsIn(await this.runner.pluginSettingsTexts(this.loginFolder()))
      : [];
    // A manager's learned tools (issue #431): the plugins and servers no manager here called lately go too.
    let learned: LearnedTools | null = null;
    try {
      learned = limit && this.profile ? limit(pluginIds) : null;
    } catch (e) {
      // The record couldn't be read: the manager starts with its profile's tools, as with the switch off.
      console.error(`Learned tools for session ${this.id}: ${(e as Error).message}`);
    }
    const profile = this.profile ? profileOptions(learned ? withLearned(this.profile, learned) : this.profile, pluginIds, this.fileSettings, [...this.pluginsOff, ...(learned?.pluginsOff ?? [])]) : {};
    // The user's own skills its project's picker turns off (#300), by the ones found where it runs, so a skill
    // added since is covered by its role's default; a reattached process already has its skills.
    if (this.skills && !this.attachTo) {
      const found = skillsFromFiles(await this.runner.skillFiles(this.loginFolder())).map((k) => k.name);
      const off = skillsOff(found, this.skills.role, this.skills.defaults, this.skills.project);
      profile.settings = withSkillsOff(profile.settings as Record<string, unknown> | undefined, off) as Options['settings'];
    }
    // A new process starts with the list owed; a running one being reattached already has it (#469).
    this.startReadingPending = !this.attachTo;
    const tools = await this.toolHandlers();
    const instructionsText = this.helper ? null : instructions(tools);
    this.noteInstructionsLaunched(instructionsText);
    // Level B's own temp folder; a reattached session already runs with it.
    const tmp = this.airgap?.sandbox ? this.airgapTmp ?? airgapTempFolder(this.id) : null;
    // Ledung's data folder and the hosts' sockets are out of every session's reach (#104).
    // And every local session's file of locked secrets, to the file tools (review of #468, finding 3).
    const boundary = boundarySettings({ dataDir: userDataDir(), ownLoginFolder: this.loginFolder() ?? process.env.CLAUDE_CONFIG_DIR ?? null, toolsDenied: [localSecretsDir(userDataDir()), oldLocalSecretsDir(userDataDir())] });
    // Its locked secrets (issue #468), written for this launch; a reattached process already has its env file.
    const launched = this.secrets && !this.attachTo ? await this.secrets.launch(tmp) : null;
    this.launchSecrets = launched?.secrets;
    // Not written: it starts without them, and the person is told, not left to find out from a failing command (#337).
    if (this.secrets?.problem && !this.attachTo) this.secretsProblemSaid(this.secrets.problem);
    // And another project's locked folders, while one is (issue #109); none locked: unchanged. Level B's
    // airgap last, so nothing before it keeps a way out.
    const settings = withAirgapSettings(
      withOthersSettings(withBoundary(profile.settings as Record<string, unknown> | undefined, boundary), this.lockdown),
      this.airgap && airgapSettings({ network: this.airgap.network, folders: [this.runner.cwd, ...this.airgap.folders], sandbox: this.airgap.sandbox, tmp }),
    );
    // The project's signature in place of Claude Code's lines (issue #513), over the person's own `attribution`.
    const signed = await this.signatureNow();
    const attribution = signed?.attribution;
    const effort = this.askedEffort();
    // Not for the Ledung Helper, which reads nothing from its folder; nor for a running process being reattached,
    // which keeps the system prompt it was launched with (and must not wait on file reads: chats.test.ts #226).
    const agentsMd = this.helper || this.attachTo ? null : await claudeAgentsAppend((f) => this.projectFileForAgent(f), (f) => this.projectFileExists(f));
    const start: AgentStart = {
      cwd: this.runner.cwd,
      // Claude Code's own option beats the settings file's model, so the project's default is left out when the file names one.
      model: this.model ?? (this.fileSettings?.model === undefined ? this.defaultModel : undefined),
      // None: left out, and Claude Code takes its own default as before (issue #202).
      ...(effort ? { effort } : {}),
      // Level B keeps only what Claude Code and a shell need of Ledung's environment (issue #109).
      env: this.withGhStandIn({ ...claudeEnvironment(this.airgap ? airgapEnvironment(process.env, tmp) : process.env, this.account?.env, instructionsText ?? helperInstructions(this.userName)), ...launched?.env }, signed?.standIn),
      resume: this.attachTo ? undefined : this.resume,
      permissionMode: this.store.getSession(this.id)!.permissionMode,
      prompts: this.input,
      tools: this.toolSet(tools),
      launch: (o) => {
        this.connection = connectHost(this.id, this.attachTo ? { attachTo: this.attachTo, fromSeq: this.store.hostSeq(this.id) } : { launch: this.runner.launchSpec(o, this.launchSecrets) }, handlers);
        return this.connection;
      },
      onPermission: (toolName, input, opts) =>
        // Ledung's own tools never need a prompt; the project tools only when the project opted in (2026-10-14).
        // The Ledung Helper's Skill loads only Ledung's own two skills (review of part 1, finding 3); any other is asked.
        unaskedTool(toolName, this.alwaysAsked) || (this.helper && toolName === 'Skill' && helperSkillAllowed(input)) ? Promise.resolve({ behavior: 'allow' as const, updatedInput: input }) : this.onPermission(toolName, input, opts),
    };
    // What the session is refused (its data folder, the files of locked secrets, other projects' locked folders) stays
    // out of the copies of the project's Codex skills (issue #610).
    const skillCopy = await this.deliverSkills('claude', codexDenied(userDataDir(), this.codex?.lockedFolders() ?? []));
    const plugins = [...this.ledungPlugins, ...(skillCopy?.folder ? [skillCopy.folder] : [])];
    const options: ClaudeExtra['options'] = {
      ...profile,
      settings: (attribution === undefined ? settings : { ...settings, attribution }) as Options['settings'],
      // A project with only AGENTS.md gets it appended, since Claude Code reads only CLAUDE.md (issue #605).
      systemPrompt: { type: 'preset', preset: 'claude_code', ...(agentsMd ? { append: agentsMd } : {}) },
      // The Ledung Helper keeps only the built-in tools it needs (Skill): no file, shell, web or agent tools; and no
      // settings, skills, commands or CLAUDE.md from its folder or above it (review of part 1, finding 3).
      ...(this.helper ? { tools: this.helper.builtInTools, settingSources: [] } : {}),
      // Ledung's own plugins (part 3e, #1577): passed for this session alone, whatever the profile turns off of the user's.
      // And the project's Codex skills it lacks (issue #610), copied as a plugin of their own for this session alone.
      ...(plugins.length ? { plugins: [...(profile.plugins ?? []), ...plugins.map((p) => ({ type: 'local' as const, path: p }))] } : {}),
      // The user's own Claude Code, or the SDK's copy when the config says "bundled" (issue #341).
      pathToClaudeCodeExecutable: this.programPath(),
      hooks: {
        // Pause (step 6): the next tool call waits until resumed; the command already running finishes.
        // Then the sensitive check (sensitive-always): Claude Code allows some things itself (Accept edits,
        // session rules, project settings, the Auto classifier), so Ledung's check in onPermission would
        // never see them. "Ask" sends a match to onPermission, in every mode.
        PreToolUse: [{ timeout: 7 * 24 * 3600, hooks: [async (input, toolUseId) => {
          this.noteEffort(input as { agent_id?: string; effort?: { level?: unknown } });
          const waitFrom = Date.now();
          await this.whilePaused();
          await this.whileHeld();
          // A pause or a usage stop is no work: work_history leaves the span out (issue #254, review of PR #260, finding 1).
          if (Date.now() - waitFrom >= 1000) this.turnWaits.push([waitFrom, Date.now()]);
          // A stop releases the waits above so the turn can end, but the call they held must not run: the pause promised
          // it waits, and Claude Code is still alive for up to the host's grace while it stops (issue #217).
          if (this.stopping) {
            return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: 'The session is stopping.' } };
          }
          const i = input as { tool_name?: string; tool_input?: unknown };
          const toolName = i.tool_name ?? '';
          // Its locked secrets' files, written again if something removed them, before the command sources them (#337).
          if (SHELL_TOOLS.includes(toolName)) await this.secretsBeforeCommand(toolUseId);
          // Resource limits: no shell call is refused or held by its command's name (issue #500, Simon 2026-11-23, "Go with
          // B"): names are a guess. What actually runs is measured and judged (book.ts); the call is only followed here.
          if (SHELL_TOOLS.includes(toolName) && this.gate.callStarted) {
            const input = (i.tool_input ?? {}) as { command?: unknown; run_in_background?: unknown };
            const command = String(input.command ?? '');
            const kinds = heavyKinds(command);
            // A job learns a kind only from calls under way while it is busy (R4, finding 7): the book follows each call.
            // A call that detaches (`python train.py &`) is followed like a background one: its quick return is no duration,
            // and what it starts is taken as the session's even if its parent is gone before a sample sees it (round 2).
            const detached = detaches(command);
            if (kinds.length && toolUseId) this.gate.callStarted(this.id, toolUseId, kinds, input.run_in_background === true || toolName === 'Monitor' || detached, detached, command);
          }
          // Compacting or clearing is for the main session only, never a subagent (decided 2026-10-13).
          if (CONTEXT_TOOLS.includes(toolName) && (input as { agent_id?: string }).agent_id) {
            return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: 'Only the main session can compact or clear, not a subagent.' } };
          }
          if (unaskedTool(toolName, this.alwaysAsked)) return {};
          if (SETTINGS_CHANGE_TOOLS.includes(toolName)) {
            return await this.settingsHook(toolName, i.tool_input, toolUseId, (input as { agent_id?: string }).agent_id);
          }
          // The helper's start_run (#600): asked only when the run's steps start sessions, refused when it can't start.
          if (this.helper && RUN_START_TOOLS.includes(toolName)) return await this.runStartHook(i.tool_input);
          // The helper's update_ledung (#717): asked every time, refused when it can't run as asked.
          if (this.helper && UPDATE_TOOLS.includes(toolName)) return await this.updateHook(i.tool_input);
          // The helper's project tools are checked before the person is asked: an approval that can't work is never shown.
          const projectProblem = this.helper ? this.management.helperProjectProblem(this.id, toolName, i.tool_input) : null;
          if (projectProblem) return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: projectProblem } };
          // The Ledung Helper loads Ledung's own two skills and no other (review of part 1, finding 3).
          if (this.helper && toolName === 'Skill' && !helperSkillAllowed(i.tool_input)) {
            return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: 'The Ledung Helper loads only the ledung-help and workflow-building skills.' } };
          }
          // Level B: no subagent in the cloud, which would take the project's files off this computer (issue #109).
          if (this.airgap && toolName === 'Agent' && (i.tool_input as { isolation?: unknown } | undefined)?.isolation === 'remote') {
            return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: 'This project is nearly air-gapped (lockdown level B): no remote agents.' } };
          }
          const toolInput = i.tool_input && typeof i.tool_input === 'object' ? i.tool_input as Record<string, unknown> : {};
          // Another server's write tool (issue #513 part 3): its signed input is worked out first and carried by every
          // allow and ask below, so the person approves the text that goes out; a refusal stays one, unsigned.
          const signed = await this.trackerStep(toolName, toolInput, toolUseId);
          const out = await this.grantChain(toolName, toolInput, toolUseId, input);
          if (!isDenial(out)) return signed ? withSignedInput(out, signed) : out;
          if (toolUseId) this.trackerCalls.delete(toolUseId);
          return out;
        }] }],
        // After a call someone in Ledung allowed: say who, so the session never guesses. A call that
        // failed was allowed all the same, and without its note would read as allowed by the session's mode.
        PostToolUse: [{ hooks: [async (input) => {
          this.trackerRan((input as { tool_use_id?: string }).tool_use_id, true, (input as { tool_response?: unknown }).tool_response);
          this.orderRunEnded((input as { tool_use_id?: string }).tool_use_id, true, null);
          this.shellCallEnded((input as { tool_use_id?: string }).tool_use_id);
          await this.awayMergeEnded((input as { tool_use_id?: string }).tool_use_id, true);
          // And, after a Ledung call, that its Ledung tools are old (issue #164).
          const note = joinNotes(this.allowedBy.take((input as { tool_use_id?: string }).tool_use_id), this.staleToolsNote((input as { tool_name?: string }).tool_name), this.secretsNote((input as { tool_use_id?: string }).tool_use_id));
          return note === undefined ? {} : { hookSpecificOutput: { hookEventName: 'PostToolUse' as const, additionalContext: note } };
        }] }],
        PostToolUseFailure: [{ hooks: [async (input) => {
          const failed = input as { tool_use_id?: string; tool_name?: string; error?: unknown };
          this.trackerRan(failed.tool_use_id, false, null);
          this.orderRunEnded(failed.tool_use_id, false, typeof failed.error === 'string' ? failed.error : null);
          this.shellCallEnded(failed.tool_use_id);
          await this.awayMergeEnded(failed.tool_use_id, false);
          // A refused new parameter is the likeliest way old tools show (issue #164's evidence), so here too.
          const note = joinNotes(this.allowedBy.take(failed.tool_use_id), this.staleToolsNote(failed.tool_name), this.secretsNote(failed.tool_use_id));
          return note === undefined ? {} : { hookSpecificOutput: { hookEventName: 'PostToolUseFailure' as const, additionalContext: note } };
        }] }],
        // Idle stop: at the end of each turn Claude Code says what still runs in the background and what
        // will wake the session later; a session with either is never stopped for being idle.
        Stop: [{ hooks: [async (input) => {
          // The end of a turn says the effort too, so a turn with no tool call still reports it (review of #202, Minor 1).
          try {
            this.noteEffort(input as { agent_id?: string; effort?: { level?: unknown } }, 'turn');
          } catch (e) {
            console.error(`Effort of session ${this.id}: ${(e as Error).message}`);
          }
          try {
            const i = input as { background_tasks?: unknown[]; session_crons?: unknown[] };
            this.store.setIdleFacts(this.id, {
              backgroundTasks: Array.isArray(i.background_tasks) ? i.background_tasks.length : 0,
              crons: Array.isArray(i.session_crons) ? i.session_crons.length : null,
              ...(Array.isArray(i.session_crons) ? { repeating: i.session_crons.filter((c) => (c as { recurring?: unknown })?.recurring === true).length } : {}),
            });
          } catch (e) {
            console.error(`Idle facts for session ${this.id}: ${(e as Error).message}`);
          }
          return {};
        }] }],
        // What the session reads first, from its workflow's start-reading list, after every startup, clear, compact
        // and resume (Project-Ledung#469). Added next to the project's own SessionStart hooks, which still run; with
        // no workflow or no list it adds nothing, and it never fails the start.
        // After a clear, the person's last messages too (issue #705), taken now, before anything reaches the new one.
        SessionStart: [{ hooks: [async (input) => {
          this.startReadingPending = false;
          const carry = (input as { source?: unknown }).source === 'clear' ? this.clearCarry() : null;
          const text = [await this.startReadingContext(), carry].filter(Boolean).join('\n\n');
          return text ? { hookSpecificOutput: { hookEventName: 'SessionStart' as const, additionalContext: text } } : {};
        }] }],
        // Sessions know the time, without Ledung changing what Simon typed (want 9).
        // Delivered messages carry their context here, not in the user's words (step 4).
        UserPromptSubmit: [{ hooks: [async (input) => ({
          hookSpecificOutput: { hookEventName: 'UserPromptSubmit' as const, additionalContext: await this.promptContext((input as { prompt?: string }).prompt ?? '') },
        })] }],
      },
    };
    return { start, extra: { options, toolServer: (build) => this.watchedToolServer(build) } };
  }

  /**
   * Ledung's lines for a prompt, whichever agent gets it (issue #579): the time, the context, a manager's usage and away
   * lines, a secret's rule, the helper's step, the start-reading list a launch owes, and a delivery's own context.
   * Claude Code takes them through its UserPromptSubmit hook, Codex with the prompt.
   */
  private async promptContext(prompt: string): Promise<string> {
    // The person's Allow once on a command Ledung's hook held reaches the hook before the manager's retry (issue #631).
    if (this.provider === 'codex' || this.acp) this.claimHookAnswers();
    const attached = this.contextFor.get(prompt);
    if (attached !== undefined) this.contextFor.delete(prompt);
    if (this.firstTask) this.watchFirst({ taken: true });
    // How full its context is, every turn (a manager otherwise sees it only in list_sessions).
    const info = this.store.getSession(this.id);
    // The workflow's nudges that apply at this size, right under it (issue #405).
    const nudges = promptNudges(this.workflow?.nudgesFile, info, this.nudgesProblemTold);
    this.nudgesProblemTold = nudges.told;
    if (nudges.lines.length && !nudgesExercised) {
      nudgesExercised = true;
      exercisedLine('EXERCISED #405 a workflow nudge or its file\'s problem added to a prompt');
    }
    const context = [promptContextLine(info), ...nudges.lines].filter(Boolean).join('\n');
    // A manager sees the plan's windows every turn, so it can plan around them (issue #278).
    const usage = info?.role === 'manager'
      // The account the session's agent spends: a Codex manager's plan is the Codex account's (#606).
      ? promptUsageLine(this.store.latestLimits(), this.gate.usageStops?.() ?? [], usageAccount(info), Date.now())
      : '';
    // A manager is told every turn while the user is away, next to its context (issue #35).
    const awayNow = this.away?.current() ?? null;
    const away = [
      promptAwayLine(info, awayNow, this.userName),
      // Codex runs only the command it sent, and away mode runs a merge only pinned (#606): the manager is told the form.
      info?.role === 'manager' && info.provider === 'codex' && awayNow?.allow.includes('merge') ? CODEX_AWAY_MERGE_LINE : '',
    ].filter(Boolean).join(' ');
    // How much time has passed, not only what time it is (issue #265).
    const now = new Date();
    // A message with a locked secret carries the rule for it (issue #468).
    const secret = prompt.includes(SECRET_FOR_CLAUDE_START) ? SECRET_RULE : '';
    // The Ledung Helper's setup step, which Ledung keeps (docs/steps/ledung-helper.md).
    const helperLine = this.helper?.promptLine() ?? '';
    const time = [promptTimeLine(now, this.lastPromptAt, info?.createdAt ?? null), context, usage, away, secret, helperLine].filter(Boolean).join('\n');
    this.lastPromptAt = now.getTime();
    // A launch's own SessionStart never reaches Ledung's hook (Claude Code runs the startup hooks before the
    // SDK's are registered; loopback of #469), so the launch's first prompt carries the list instead.
    const start = this.startReadingPending ? (this.startReadingPending = false, await this.startReadingContext()) : null;
    // A Codex clear's carried messages (issue #705), with the first prompt of the new thread only.
    const carry = this.clearCarryPending;
    this.clearCarryPending = null;
    return [time, start, carry, attached ? `Delivered by Ledung (not from ${this.userName}):\n\n${attached}` : null].filter(Boolean).join('\n\n');
  }

  /**
   * A file of the project folder for the agent's instructions (issue #605), by its path from there: on this computer by
   * its real path, never one a link leads outside the folder to (audit L17); in a container through the runner.
   */
  private async projectFileForAgent(relative: string): Promise<string | null> {
    if (this.runner.kind === 'docker') return this.runner.readProjectFile(relative);
    return readInsideProject(this.runner.cwd, path.join(this.runner.cwd, relative)).catch(() => null);
  }

  /** Whether the project folder has this file as the agent would find it, through a link too (issue #605). */
  private async projectFileExists(relative: string): Promise<boolean> {
    if (this.runner.kind === 'docker') return (await this.runner.readProjectFile(relative)) !== null;
    return folderFs.promises.access(path.join(this.runner.cwd, relative)).then(() => true, () => false);
  }

  /**
   * The person's last messages to this session, for a clear's fresh conversation (issue #705): typed, and answers to its
   * questions as it received them; a locked secret's value blanked, as in what they type. Null: none. Never throws.
   */
  private clearCarry(): string | null {
    try {
      const words = personsLastWords(this.store.latestUserMessages(this.id, CARRY_SCAN), (id) => this.store.getQuestion(id))
        .map((w) => ({ ...w, text: this.secrets?.blank(w.text) ?? w.text }));
      const text = carryText(words, this.userName);
      return text;
    } catch (e) {
      console.error(`Messages carried across the clear of session ${this.id}: ${(e as Error).message}`);
      return null;
    }
  }

  /** The start-reading list's text for this session now (#469), its problem's notice at every start, or null: none. Never throws. */
  private async startReadingContext(): Promise<string | null> {
    try {
      const sr = this.workflow?.startReading;
      if (!sr) return null;
      // The list file only from inside the workflow's folder, by its real path (audit L17).
      const text = await sessionStartText(sr, this.store.getSession(this.id), (file) => this.readForStart(file, sr.local, sr.projectFolder), readStartReadingFile);
      return text;
    } catch (e) {
      console.error(`Start-reading list for session ${this.id}: ${(e as Error).message}`);
      return null;
    }
  }

  /**
   * A project file for the start-reading list (#469), as the session sees it. On this computer read here by its real
   * path, refused when a link leads out of the project folder (audit L17); in a container through the runner, inside
   * the container, where the session can read the same files itself.
   */
  private readForStart(file: string, local: boolean, projectFolder: string): Promise<string | null> {
    if (local) return readInsideProject(projectFolder, file);
    return this.runner.readProjectFile(path.posix.relative(this.runner.cwd, file));
  }

  /**
   * codex_job (issue #573): refused when switched off since the session started, in lockdown level B or in a
   * container; otherwise one read-only job in the session's folder, kept from Ledung's data folder, the hosts' sockets
   * and other projects' locked folders (as the session itself is, #104 and #109). The job and its tokens go in the
   * session's history and usage, marked as Codex, whether it answered or failed.
   */
  private async codexJob(args: { prompt: string; outputSchema?: Record<string, unknown> }, signal?: AbortSignal): Promise<string> {
    const settings = this.codex!.settings();
    const refused = codexRefusal({ enabled: settings.enabled, runner: this.runner.kind, lockdownB: !!this.airgap });
    if (refused) throw new Error(refused);
    // A job spends the Codex account's plan, as Codex sessions do: its usage stop holds jobs too (issue #580, self-check
    // finding 2). Refused, not waited for: the calling session goes on with its own work.
    const held = (this.gate.usageStops?.() ?? []).find((s) => s.holding && s.account === CODEX_ACCOUNT);
    if (held) throw new Error(`The Codex account's usage stop holds Codex work (${held.kind.replace(/_/g, ' ')} at ${held.percent}%); nothing was run. It lifts when the window resets, or with Lift in the usage sidebar.`);
    const dataDir = userDataDir();
    const denied = codexDenied(dataDir, this.codex!.lockedFolders());
    const started = Date.now();
    this.record('event', { text: `Codex job started${settings.model ? ` (${settings.model})` : ''}.` });
    let result: CodexResult | null = null;
    let failure: string | null = null;
    try {
      result = await runCodexJob({ settings, cwd: this.runner.cwd, prompt: args.prompt, outputSchema: args.outputSchema, denied, dataDir, signal });
      return result.answer || '(Codex gave no answer.)';
    } catch (e) {
      const failed = e as Error & Partial<Pick<CodexResult, 'usage' | 'threadId'>>;
      result = { answer: '', usage: failed.usage ?? null, threadId: failed.threadId ?? null };
      failure = failed.message.split(/(?<=\.) /)[0] ?? failed.message;
      throw e;
    } finally {
      const seconds = Math.round((Date.now() - started) / 1000);
      const u = result?.usage;
      const tokens = u ? `, ${(u.input + u.output).toLocaleString('en')} tokens` : '';
      this.record('event', { text: failure ? `Codex job failed after ${seconds} s${tokens}: ${failure}` : `Codex job answered after ${seconds} s${tokens}.` });
      if (u) this.recordCodexUsage(u, result!.threadId, settings.model);
    }
  }

  /**
   * A Codex job's tokens as one usage record of the calling session (issue #573): model "codex/<model>", kind "codex"
   * and account CODEX_ACCOUNT, so it is told apart from Claude's calls and never counts towards a Claude account's plan.
   * Codex counts cached input inside its input, as OpenAI does; the record keeps them apart, as Claude's are.
   */
  private recordCodexUsage(u: NonNullable<CodexResult['usage']>, threadId: string | null, model: string | undefined): void {
    try {
      const facts = this.usageFacts();
      this.store.addUsage({
        ...facts, account: CODEX_ACCOUNT, kind: 'codex',
        messageId: `codex:${threadId ?? randomUUID()}`, at: Date.now(), model: `codex/${model ?? 'default'}`,
        input: Math.max(0, u.input - u.cachedInput), cacheRead: u.cachedInput, cacheWrite: 0, output: u.output,
        thinking: u.reasoning || null, cost: null, subagent: null, trigger: this.usage.currentTrigger, machine: os.hostname(),
      });
    } catch (e) {
      console.error(`Codex usage for session ${this.id}: ${(e as Error).message}`);
    }
  }

  private usageFacts(): SessionFacts {
    const info = this.store.getSession(this.id)!;
    return {
      sessionId: this.id, project: info.project, role: info.role,
      team: info.role === 'manager' ? this.id : this.management.managerOf(this.id)?.id ?? null,
      branch: this.branch,
      // A Codex session's calls and limits are the Codex account's, not its project's Claude account's (issue #580).
      account: usageAccount(info),
      ...(this.provider === 'codex' ? { codexModel: info.requestedModel ?? info.model } : {}),
    };
  }

  /** Reads the branch again (on start and after each turn), then has its pull request looked up; tells the page what changed. */
  private refreshBranch(): void {
    const read = this.gitFolder().then((folder) => (this.branchReadsOver ? this.branch : this.runner.currentBranch(folder))).then((branch) => {
      if (branch !== this.branch) {
        this.branch = branch;
        if (this.store.getSession(this.id)) this.update({ branch });
      }
      if (this.stopping || this.detaching || !branch || branch === 'HEAD') return;
      // The poll in the session manager looks it up with the other sessions, and every few minutes while live (issue #252).
      this.pullRequests?.watch(this.id, this.prSource());
    });
    this.branchReads.add(read);
    const over = () => this.branchReads.delete(read);
    void read.then(over, (e) => { over(); console.error(`Branch of session ${this.id}: ${(e as Error).message}`); });
  }

  /** The branch lookups under way: each is a git that runs in the session's folder, which a stop waits for (issue #896). */
  private readonly branchReads = new Set<Promise<unknown>>();
  /** A stop has done its waiting: a lookup still reading a long history (issue #929) starts no git in the folder any more. */
  private branchReadsOver = false;

  /** Where the session's git is read now (issue #902). Never throws: one session must not end a round of the poll for all. */
  private async gitFolder(): Promise<string | undefined> {
    try {
      return await this.folderNow?.();
    } catch {
      return undefined;
    }
  }

  /** What the poll asks: the runner, with the folder looked up at each round and not when the turn ended. */
  private prSource(): PrSource {
    const runner = this.runner;
    return {
      ghScope: runner.ghScope,
      gitState: async () => {
        const folder = await this.gitFolder();
        return this.branchReadsOver ? null : runner.gitState(folder);
      },
      ghApi: (args, input, timeoutMs) => runner.ghApi(args, input, timeoutMs),
    };
  }

  /** The pull request the poll found for the branch (null: none); the page is told only of a change. */
  showPullRequest(pr: PullRequestInfo | null): void {
    if (this.stopping || this.detaching) return;
    const current = this.store.getSession(this.id);
    if (current && JSON.stringify(current.pr) !== JSON.stringify(pr)) this.update({ pr });
  }

  /** Usage, plan limits and context from one line (step 5). Never lets a recording problem reach the session. */
  private recordUsage(m: any, at: number): void {
    try {
      const out = this.usage.feed(m, at, this.usageFacts());
      if (out.usage) this.store.addUsage(out.usage);
      if (out.limits && out.limits.map((l) => this.store.addLimit(l)).some(Boolean)) this.publish({ type: 'limits', limits: this.store.latestLimits() });
      // Right after a compact or clear, not at the next reply, so a "compact above X" rule doesn't fire
      // again on the old figure (decided 2026-10-13). Main session only.
      if (m?.type === 'system' && m.subtype === 'compact_boundary' && !m.parent_tool_use_id && typeof m.compact_metadata?.post_tokens === 'number') {
        this.update({ contextTokens: contextAfterCompact(this.store.smallestCall(this.id), m.compact_metadata.post_tokens) });
      }
      if (m?.type === 'conversation_reset') this.update({ contextTokens: null });
      if (m?.type === 'result') this.recordCompaction(m, at);
      if (out.context) {
        const fields: Parameters<Store['updateSession']>[1] = {};
        if (out.context.tokens >= 0) fields.contextTokens = out.context.tokens;
        if (out.context.window) fields.contextWindow = out.context.window;
        this.update(fields);
      }
    } catch (e) {
      console.error(`Usage for session ${this.id}: ${(e as Error).message}`);
    }
  }

  /** A manual compact's own cost, from the result's running totals; called before the result is stored. */
  private recordCompaction(m: any, at: number): void {
    if (m.num_turns !== 0) return;
    const before = this.store.listMessages(this.id, { limit: 400 }).filter((x) => x.kind === 'sdk').map((x) => x.data);
    const c = this.store.getSession(this.id)?.compacting;
    const trigger = c && c.requester !== this.id && c.requester !== REFRESH_REQUESTER ? 'manager' : 'ledung';
    const records = compactionUsage(before, m, at, { ...this.usageFacts(), trigger });
    if (records === null) this.record('event', { text: 'The cost of this compact is not known.' });
    for (const r of records ?? []) this.store.addUsage(r);
  }

  /**
   * A line of the agent's as the message it shows, in Claude Code's shape; a keep_alive for one that shows nothing. Only
   * Claude Code's own lines are taken as they are.
   */
  private hostMessage(parsed: any): any {
    if (this.provider === 'claude') return parsed;
    return (this.provider === 'codex' ? codexMessage(parsed, LEDUNG_SERVER) : null) ?? { type: 'keep_alive' };
  }

  /**
   * An ACP agent's line (issue #844): it streams its words in pieces, stored as one message once something else follows.
   * Until then the pieces are neither stored nor acknowledged (false), so a Ledung that restarts midway reads them again.
   */
  private onAcpLine(lines: AcpMessages, seq: number, at: number, json: string): void | false {
    let all: any[] = [];
    try {
      all = lines.take(JSON.parse(json));
      this.lastActivity = Date.now();
    } catch {
      // Not JSON: nothing to store.
    }
    for (const m of all) this.recordUsage(m, at);
    const kept = all.filter((m) => !NOT_STORED_TYPES.has(m.type) && !ACP_INTERNAL_TYPES.has(m.type));
    if (!kept.length && lines.holding) return false;
    // What was being said belongs to the lines before this one; this line's own message is stored with its number.
    const own = lines.holding ? null : kept.pop() ?? null;
    kept.forEach((m, i) => {
      const stored = i === 0 ? this.store.addHostLine(this.id, seq - 1, at, m) : this.store.addMessage(this.id, 'sdk', m, at);
      if (stored) this.publish({ type: 'message', message: stored });
    });
    if (lines.holding) return false;
    const stored = this.store.addHostLine(this.id, seq, at, own);
    if (stored) this.publish({ type: 'message', message: stored });
  }

  /** Every line from the host is stored (or skipped) together with its number, before the SDK sees it. */
  private onHostLine(seq: number, at: number, json: string): void | false {
    if (this.acpLines) return this.onAcpLine(this.acpLines, seq, at, json);
    let data: any = null;
    try {
      const parsed = JSON.parse(json);
      // A Codex line is stored as the message it shows (issue #579), and a line that shows nothing as nothing; either way
      // the session was heard from.
      const m = this.hostMessage(parsed);
      if (m.type !== 'keep_alive' || !isDefaultAgent(this.provider)) this.lastActivity = Date.now();
      // The empty result a `!` command's output gives: not stored, not counted, not a turn's end (#212).
      const shellResult = m.type === 'result' && m.num_turns === 0 && this.shellResultsDue > 0;
      if (shellResult) {
        this.shellResultsDue--;
        this.shellResultsToSkip++;
      } else {
        this.recordUsage(m, at);
      }
      // A turn's result: every `!` message sent before it has had its empty result, or Claude Code merged it into
      // this turn and gives none (sdk.d.ts: "merged into the next user message that does query"), so none is due.
      if (m.type === 'result' && m.num_turns > 0) this.shellResultsDue = 0;
      if (m.type === 'codex_models' && Array.isArray(m.models)) this.gate.codexModels?.(m.models);
      if (!shellResult && !NOT_STORED_TYPES.has(m.type) && !CODEX_INTERNAL_TYPES.has(m.type) && !(m.type === 'system' && NOT_STORED_SYSTEM.has(m.subtype))) data = m;
      if (m.type === 'system' && m.subtype === 'init') {
        // Each turn repeats the init message; keep it only when something changed (spike finding 8).
        const key = JSON.stringify([m.session_id, m.model, m.claude_code_version, m.cwd, m.permissionMode]);
        if (key === this.lastInit) data = null;
        this.lastInit = key;
      }
    } catch {
      // Not JSON: nothing to store, but the number still counts as handled.
    }
    const stored = this.store.addHostLine(this.id, seq, at, data);
    if (stored) this.publish({ type: 'message', message: stored });
  }

  private async readLoop(agent: AgentConnection): Promise<void> {
    let error: string | null = null;
    try {
      for await (const m of agent.messages) this.onMessage(m as SDKMessage);
    } catch (e) {
      error = (e as Error).message;
    }
    // Detaching for a restart: the session goes on in its host; leave everything as it is.
    if (this.detaching) return;
    // What an ACP agent was saying when it ended.
    for (const m of this.acpLines?.flush() ?? []) this.record('sdk', m);
    this.closeAcpTools(true);
    if (this.stopping) return;
    this.endTurn();
    void this.secretsEnded();
    this.endPermissions('The session ended.');
    this.orderRunsLost();
    this.endCompact({ kind: 'ended' });
    this.pullRequests?.forget(this.id);
    const exit = this.connection?.exitInfo;
    const tail = (exit?.stderr || this.stderrTail.join('\n')).split('\n').slice(-5).join('\n');
    const reason = exit && !(error && this.acp)
      ? `${agentName(this.provider)} exited${exit.code ? ` with code ${exit.code}` : ''}.${exit.code && tail ? `\n${tail}` : ''}`
      // An ACP agent refused or stopped by Ledung, or not signed in, ends with why (issue #844).
      : error && this.acp ? error
      // A host that couldn't listen, or something else answering where it listens, says so in its own words
      // (Fluffy-Fluffy-and-Bouncy/Project-Ledung#502).
      : this.connection?.failure ?? `The session's host stopped unexpectedly${error ? `: ${error}` : '.'}`;
    this.record('event', { text: reason });
    this.backgroundTasks = 0;
    this.update({ status: 'ended', endedAt: Date.now(), endReason: reason });
    // Its refusal questions stay open (review of PR #549, finding 1): a session that ended unexpectedly can be resumed,
    // and one it asked for (need_refused_call) still waits for the answer.
    this.management.onEnded(this.id, reason);
  }

  /** Records for the tools managers learn (issue #431); a failure there never stops the session's messages. */
  private noteTools(note: () => void): void {
    try {
      note();
    } catch (e) {
      console.error(`Learned tools for session ${this.id}: ${(e as Error).message}`);
    }
  }

  private onMessage(m: SDKMessage): void {
    if (this.firstTask) this.followFirst(m);
    try {
      this.watchRefusals(m);
    } catch (e) {
      console.error(`Refusals for session ${this.id}: ${(e as Error).message}`);
    }
    if (m.type === 'system' && m.subtype === 'init') {
      this.noteTools(() => this.learnedTools?.noteInit?.(m.mcp_servers));
      // A Codex thread is its own id, kept apart from Claude Code's (issue #579); a clear starts a new one.
      if (this.provider === 'codex') {
        this.update({ threadId: m.session_id, model: m.model, cwd: m.cwd });
        // Once, at a new session's first thread (issue #603): its approvals come to Ledung. A thread with another
        // reviewer never gets here as a working session: the provider ends it with the reason.
        const reviewer = (m as { approvals_reviewer?: unknown }).approvals_reviewer;
        if (!this.codexHoldsNoted && !this.resume && !this.attachTo && reviewer === APPROVALS_REVIEWER) {
          this.record('event', { text: codexHoldsNote(reviewer, this.approvedRead.platform, this.codexVersionRead, this.approvedRead.proofs) });
        }
        this.codexHoldsNoted = true;
        // At each thread's start (a start, a resume, a clear): the instruction files it has (issue #605).
        this.record('event', { text: codexInstructionsNote((m as { instruction_sources?: string[] }).instruction_sources ?? [], this.codexPassed) });
      }
      else if (this.acp) this.update({ threadId: m.session_id, model: m.model, cwd: m.cwd });
      else if (this.provider === 'claude') this.update({ claudeSessionId: m.session_id, model: m.model, claudeVersion: m.claude_code_version, cwd: m.cwd });
      // The model Claude Code runs is known now (an alias or none at the start), or was switched: {model} refilled.
      if (this.signature && modelDisplayName(m.model) !== this.signatureModel) void this.refreshSignature();
    }
    if (m.type === 'system' && m.subtype === 'background_tasks_changed') {
      this.backgroundTasks = m.tasks.filter((t) => !t.ambient).length;
      this.allBackgroundTasks = m.tasks.length;
      this.publish({ type: 'session', session: this.info });
    }
    if (m.type === 'assistant') {
      this.noteTools(() => this.learnedTools?.noteCalls?.(m.message.content));
      // A turn Claude Code started itself (a queued message, a finished background task): measure it too.
      if (!this.turnOpen) this.beginTurn(this.usage.currentTrigger);
      for (const b of m.message.content) {
        if (b.type === 'tool_use' && (b.name === 'Bash' || b.name === 'PowerShell')) {
          this.turnCommands.push(...commandKinds(String((b.input as { command?: unknown })?.command ?? '')));
        }
      }
    }
    if (m.type === 'assistant' && m.parent_tool_use_id == null) {
      const said = m.message.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n').trim();
      if (said) this.lastReply = said;
    }
    const status = this.store.getSession(this.id)?.status;
    if (m.type === 'assistant') this.awaitingResumeResult = false;
    if ((m as { type: string; subtype?: string }).type === 'system' && (m as { subtype?: string }).subtype === 'bridge_state') {
      this.remote?.onBridgeState(m as { state?: unknown });
    }
    this.followCompact(m);
    // Any compact (Ledung's, the person's /compact, Claude Code's own) or clear brings the launched instructions in (#546).
    const sys = m as { type: string; subtype?: string; parent_tool_use_id?: string | null };
    if (sys.type === 'system' && sys.subtype === 'compact_boundary' && !sys.parent_tool_use_id) this.instructionsReloaded(true);
    else if (sys.type === 'conversation_reset') this.instructionsReloaded(false);
    // An agent such as Codex has no SessionStart hook: its next prompt carries the start-reading list after a clear or a
    // compact, as a Claude session gets it after each (issue #605).
    if (!this.can.startHook && ((sys.type === 'system' && sys.subtype === 'compact_boundary' && !sys.parent_tool_use_id) || sys.type === 'conversation_reset')) {
      this.startReadingPending = true;
    }
    // A Codex clear has no SessionStart either: the person's last messages are taken now and go with its next prompt (#705).
    if (!this.can.startHook && sys.type === 'conversation_reset') this.clearCarryPending = this.clearCarry();
    if (m.type === 'result' && m.num_turns === 0 && this.shellResultsToSkip > 0) {
      this.shellResultsToSkip--;
      return;
    }
    if (m.type === 'result') {
      // An empty result right after a resume, while a delivered message's turn is open: not that turn's end.
      const emptyResume = this.awaitingResumeResult && m.num_turns === 0;
      this.awaitingResumeResult = false;
      if (emptyResume && this.turnOpen) return;
      if (status !== 'idle' && this.pending.size === 0) this.update({ status: 'idle' });
      // A refused call the session stopped at reaches the person now (issue #548). Only a turn that ended by itself:
      // one stopped or failed is looked at when the next turn ends.
      if (m.num_turns > 0 && m.subtype === 'success') {
        try {
          this.refusalsAtTurnEnd(this.lastReply);
        } catch (e) {
          console.error(`Refusals for session ${this.id}: ${(e as Error).message}`);
        }
      }
      // A real turn ended (not the empty one on resume): tell the manager, unless a question already did.
      if (m.num_turns > 0 && !this.askedThisTurn) {
        // Background work or a wake-up means Claude Code starts the next turn itself: a pause, no wake (2026-10-13).
        if (this.pausedTurn) this.quietedReply = this.lastReply;
        this.management.onTurnFinished(this.id, this.lastReply, this.pausedTurn ? PAUSED_TURN : pauseReason(this.allBackgroundTasks, this.store.idleFacts(this.id)));
      }
      this.pausedTurn = false;
      if (m.num_turns > 0) this.refreshBranch();
      this.askedThisTurn = false;
      this.lastReply = '';
      this.turnStartedAt = null;
      this.endTurn();
      // `!` output that came during the turn, before anything else is handed over (#212).
      for (const text of this.shellAppends.splice(0)) this.appendContext(text);
      // The turn is over: hand over anything that waited for it (decided 2026-10-10).
      this.deliver();
    } else if (m.type === 'assistant' && status !== 'running' && this.pending.size === 0) {
      // A turn Claude Code started itself (a wake-up, a /loop) begins here.
      if (this.turnStartedAt === null) {
        this.turnStartedAt = Date.now();
        // A turn begun this way is a turn for the "once" secrets' rule too (issue #468).
        this.turnBegan = this.turnStartedAt;
      }
      this.update({ status: 'running' });
    }
  }

  /** A new session's first word ends the watch on it; an empty result says its turn is over with none (issue #826). */
  private followFirst(m: SDKMessage): void {
    if (hasBegun(m as Parameters<typeof hasBegun>[0])) return this.watchFirst(null);
    const working = atWork(m as Parameters<typeof atWork>[0]);
    const error = m.type === 'result' ? emptyTurnError(m) : promptStopped(m as Parameters<typeof promptStopped>[0]);
    if (working !== null || error) this.watchFirst({ ...(working === null ? {} : { working }), ...(error ? { error } : {}) });
  }

  /**
   * A new session that was given its first message and has not said a word (issue #826), looked at every minute: the
   * message goes in once more when Claude Code ended the turn itself, through deliver(), so a pause, a usage stop and
   * the line hold it as any other; then its manager is told. One still in its turn is only told about, never sent twice.
   */
  checkFirstTask(now = Date.now()): void {
    const t = this.firstTask;
    const info = this.store.getSession(this.id);
    if (!t || !info || !this.agent || this.stopping || this.detaching) return;
    const busy = info.paused || !!info.compacting || this.pending.size > 0 || this.shellRun !== null;
    const step = firstTaskStep(t, { status: info.status, turnOpen: this.turnOpen, busy, waiting: waitingDeliveries(this.store, this.id) > 0, lastActivity: this.lastActivity }, now);
    if (!step) return;
    const agent = agentName(this.provider);
    const why = `${t.taken ? '' : ', before it read the message'}${t.error ? ` (${t.error})` : ''}`;
    if (step === 'again') {
      this.record('event', { text: `${agent} ended the first turn without a reply${why}. Ledung gives it the message once more.` });
      // The list the first try took with it is owed again (#469).
      if (t.taken) this.startReadingPending = true;
      this.watchFirst({ at: null, held: [], inbox: [], taken: false, again: true });
      this.store.setHeldMessages(this.id, t.held);
      for (const i of t.inbox) this.store.addInbox(this.id, i.source, i.text);
      this.deliver();
      return;
    }
    const minutes = Math.round((now - t.at!) / 60000);
    this.record('event', { text: step === 'never'
      ? `${agent} ended the turn without a reply again${why}. Ledung does not try a third time: write to the session to start it.`
      : `No word from ${agent} in the ${minutes} minutes since the first message. It may only be slow, so Ledung does not send it again.` });
    this.watchFirst(step === 'never' ? null : { slowTold: true });
    this.management.onNotBegun(this.id, step === 'never' ? { why: `${agent} ended the turn without a reply both times${why}` } : { minutes });
  }

  /**
   * A compact under way (compact_session, compact_self). What is known is written to the database as it
   * comes, so a Ledung restart in the middle loses nothing. A failure shows only in the status message,
   * since its result looks like success (findings 3). The result ends it.
   */
  private followCompact(m: SDKMessage): void {
    const c = this.store.getSession(this.id)?.compacting;
    if (!c) return;
    const x = m as {
      type: string; subtype?: string; parent_tool_use_id?: string | null; compact_result?: string; compact_error?: string;
      compact_metadata?: { pre_tokens?: number; post_tokens?: number; duration_ms?: number };
    };
    if (x.type === 'system' && x.subtype === 'status' && x.compact_result === 'failed') {
      this.update({ compacting: { ...c, outcome: 'failed', error: x.compact_error || 'no reason given' } });
    } else if (x.type === 'system' && x.subtype === 'compact_boundary' && !x.parent_tool_use_id) {
      const meta = x.compact_metadata ?? {};
      this.update({ compacting: { ...c, outcome: 'success', pre: meta.pre_tokens, post: meta.post_tokens, durationMs: meta.duration_ms } });
    } else if (m.type === 'result') {
      const text = typeof (m as { result?: unknown }).result === 'string' ? (m as { result: string }).result : '';
      const outcome: CompactOutcome = c.outcome === 'failed' ? { kind: 'failed', reason: c.error ?? 'no reason given' }
        : c.outcome === 'success' ? { kind: 'success' }
          // In case the status message is missing: the result's text names the error.
          : text.startsWith('Error during compaction') ? { kind: 'failed', reason: text.replace(/^Error during compaction:\s*/, '') }
            : { kind: 'nothing' };
      this.endCompact(outcome);
    }
  }

  /** The compact is over: the chat says how (the divider says it for a success), the requester and the note learn it. */
  private endCompact(outcome: CompactOutcome): void {
    const c = this.store.getSession(this.id)?.compacting;
    if (!c) return;
    if (outcome.kind === 'failed') this.record('event', { text: `Compact failed: ${outcome.reason}` });
    else if (outcome.kind === 'nothing') this.record('event', { text: 'Nothing to compact yet; the context is unchanged.' });
    else if (outcome.kind === 'ended') this.record('event', { text: 'The session ended during the compact; the context is unchanged.' });
    this.update({ compacting: null });
    // Ledung's own refresh (issue #546) that didn't go in: said, and not tried again for the same change (no loop).
    // Then it gets the changed lines as a note, as a working session does (live test: a manager compacted shortly
    // before had "Not enough messages to compact"). The refresh began at a quiet moment, so the note goes in now.
    const refreshing = c.requester === REFRESH_REQUESTER && outcome.kind !== 'success' ? this.store.instructionsRefreshing(this.id) : null;
    if (refreshing) {
      this.store.setInstructionsRefreshing(this.id, null);
      this.store.addInbox(this.id, 'ledung', refreshing.note);
      // The next change is counted from here, as after a note to a working session.
      const { launched } = this.store.instructionsState(this.id);
      if (launched !== null) this.store.setInstructionsState(this.id, { held: launched });
      this.record('event', { text: "Ledung's updated instructions could not be loaded with a compact; the session gets the changed lines as a note instead." });
    }
    this.management.onCompactEnded(this.id, c, outcome);
  }

  /** The 10-minute alert (decided 2026-10-13), once; read from the database, so a restart neither repeats nor loses it. */
  checkCompact(now = Date.now()): void {
    const c = this.store.getSession(this.id)?.compacting;
    if (!c || c.alerted || now - c.startedAt < COMPACT_ALERT_MINUTES * 60000) return;
    this.update({ compacting: { ...c, alerted: true } });
    this.management.onCompactStuck(this.id, c, Math.round((now - c.startedAt) / 60000));
  }

  /**
   * The one gate every Codex request passes (issue #604): an approval, and a call of a Ledung tool. A Codex session has
   * no PreToolUse hook, so the hook's checks run here, in its order: the pause and the usage stop hold it, a stop
   * refuses it, Ledung's unasked tools run, a settings change meets the settings check, then the grants on the person's
   * word (grantChain), and last the prompt (onPermission). A request the host re-sent after a restart is a prompt
   * already on screen, and goes straight to it.
   */
  private async codexGate(toolName: string, asked: Record<string, unknown>, opts: PermissionOpts): Promise<PermissionAnswer> {
    const kept = this.antigravityKeptFile(toolName, asked);
    if (kept) {
      this.record('event', { text: `Ledung refused ${agentName(this.provider)}'s ${toolName} of ${kept}: this project keeps it from its sessions.` });
      return { behavior: 'deny', message: `Not run: ${kept} is a file this project keeps from its sessions, or in a folder it keeps. Go on without it, or tell the person what you need from it.` };
    }
    const answer = await this.codexGateAnswer(toolName, asked, opts);
    // What it may not read can have grown while the request waited.
    const stopped = this.provider === 'antigravity' && answer.behavior === 'allow' && !unaskedTool(toolName, this.alwaysAsked) ? this.antigravityStopped() : null;
    return stopped ? { behavior: 'deny', message: stopped } : answer;
  }

  private async codexGateAnswer(toolName: string, asked: Record<string, unknown>, opts: PermissionOpts): Promise<PermissionAnswer> {
    // Judged as when it was first asked, so its prompt and any grant from it name the same command (self-check finding 4).
    if (opts.requestId && this.store.pendingPermissionByRequest(this.id, opts.requestId)) return this.onPermission(toolName, this.codexJudged(toolName, asked).input, opts);
    // Not yet a prompt, but held by a pause or usage stop or in the grants: a Pause withdraws it too (self-check of #679).
    const key = {};
    this.gated.set(key, { call: judgedCall(toolName, this.codexJudged(toolName, asked).input), signal: opts.signal });
    try {
      return await this.codexGateChecks(toolName, asked, opts);
    } finally {
      this.gated.delete(key);
      // Answered to Codex (allowed, refused, or its prompt decided or withdrawn): not one Codex dropped unanswered.
      if (!opts.signal.aborted) this.gatePassed.add(key);
    }
  }

  /** Codex requests in the gate (codexGate): the call each names, and its signal (aborted once Codex dropped it). */
  private readonly gated = new Map<object, { call: string; signal: AbortSignal }>();
  /** Requests the gate answered (codexGate): one still unanswered at a pause's interrupt, Codex drops (#679). */
  private readonly gatePassed = new WeakSet<object>();

  /** codexGate's checks, in the hook's order. */
  private async codexGateChecks(toolName: string, asked: Record<string, unknown>, opts: PermissionOpts): Promise<PermissionAnswer> {
    const waitFrom = Date.now();
    await this.whilePaused();
    await this.whileHeld();
    if (Date.now() - waitFrom >= 1000) this.turnWaits.push([waitFrom, Date.now()]);
    // As in the hook (issue #217): a stop releases the waits so the turn can end, but the call they held never runs.
    if (this.stopping) return { behavior: 'deny', message: 'The session is stopping.' };
    // Codex settled it itself, or Ledung let go of it while it waited: no prompt for a request nobody waits on.
    if (opts.signal.aborted) return { behavior: 'deny', message: 'The request was withdrawn.' };
    if (unaskedTool(toolName, this.alwaysAsked)) return { behavior: 'allow', updatedInput: asked };
    const stopped = this.provider === 'antigravity' ? this.antigravityStopped() : null;
    if (stopped) return { behavior: 'deny', message: stopped };
    // A call the agent didn't describe: no grant, order or manager's word can be about it (issue #844).
    if (opts.personOnly) return this.onPermission(toolName, asked, opts);
    if (this.acp && await this.acpUnasked(toolName, asked)) return { behavior: 'allow', updatedInput: asked };
    const { input, cwd } = this.codexJudged(toolName, asked);
    // A command Ledung allowed after its hook held it (issue #631): its one approval to run outside the sandbox goes on
    // that decision, not asked again; only in the session's own folder, as the hook saw it.
    const hookAllowed = toolName === 'Bash' && typeof input.command === 'string' && !('cwd' in input) ? this.hookApprovals.get(input.command) : undefined;
    if (hookAllowed !== undefined && hookAllowed > Date.now()) {
      this.hookApprovals.delete(input.command as string);
      this.record('event', { text: `Allowed on the decision that let it past Ledung's check: ${judgedCall(toolName, input)}.` });
      return { behavior: 'allow', updatedInput: asked };
    }
    let out: Record<string, unknown>;
    if (SETTINGS_CHANGE_TOOLS.includes(toolName)) {
      out = await this.settingsHook(toolName, input, opts.toolUseID, opts.agentID);
    } else {
      out = await this.grantChain(toolName, input, opts.toolUseID, { ...(cwd ? { cwd } : {}), ...(opts.agentID ? { agent_id: opts.agentID } : {}) }, true);
    }
    // The grants may read GitHub or git for seconds: a stop or a withdrawal meanwhile still opens no prompt (finding 3).
    if (this.stopping) return { behavior: 'deny', message: 'The session is stopping.' };
    if (opts.signal.aborted) return { behavior: 'deny', message: 'The request was withdrawn.' };
    const hook = (out as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string; updatedInput?: Record<string, unknown> } }).hookSpecificOutput;
    if (hook?.permissionDecision === 'deny') return { behavior: 'deny', message: hook.permissionDecisionReason || 'Ledung refused this call.' };
    if (hook?.permissionDecision === 'allow') {
      // Codex runs what it asked, never an input Ledung changed (a merge pinned to the project's repository or a PR's
      // head): that is refused, saying what would run, rather than allowed and run unpinned.
      const run = hook.updatedInput?.command;
      if (typeof run === 'string' && run !== input.command) {
        this.record('event', { text: `Ledung would allow this ${toolName} call only as \`${run}\`, which Codex can't be made to run instead; declined.` });
        return { behavior: 'deny', message: `Ledung allows this only as exactly \`${run}\`. Ask for that command, as it is.` };
      }
      return { behavior: 'allow', updatedInput: asked };
    }
    const answer = await this.onPermission(toolName, input, opts);
    // The same on the prompt's path, as a second line: awayPermission already refuses a Codex manager's merge that away
    // mode would pin (#606), so such an allow is never run unpinned.
    const pinned = answer.behavior === 'allow' ? answer.updatedInput?.command : undefined;
    if (typeof pinned === 'string' && typeof input.command === 'string' && pinned !== input.command) {
      return { behavior: 'deny', message: `Ledung allows this only as exactly \`${pinned}\`. Ask for that command, as it is.` };
    }
    return answer;
  }

  /**
   * What the gate judges of a Codex request (issue #604): a command as its shell wrapper runs it (codexShellCommand), and
   * its folder apart, as Claude Code gives a call's folder beside its input, so an order or Allow once that names the
   * command covers it. A folder other than the session's own stays in the input, shown and matched: nothing granted
   * for a command covers it run elsewhere.
   */
  private codexJudged(toolName: string, asked: Record<string, unknown>): { input: Record<string, unknown>; cwd: string | undefined } {
    if (toolName !== 'Bash' || typeof asked.command !== 'string') return { input: asked, cwd: undefined };
    const cwd = typeof asked.cwd === 'string' ? asked.cwd : undefined;
    // Only Codex wraps every command in a shell; another agent's is judged as it wrote it, as its hook does.
    const unwrapped = this.provider === 'codex' ? codexShellCommand(asked.command, this.codexPlatform) : null;
    const command = unwrapped ?? asked.command;
    const own = cwd === undefined || path.resolve(cwd) === path.resolve(this.runner.cwd);
    return { input: own ? { command } : { command, cwd }, cwd };
  }

  /**
   * A permission prompt (step 4): covered by a grant → allowed, unless sensitive; otherwise → the
   * session's manager, or the user if it has none. A sensitive one goes to the manager too (issue #51),
   * but only the user allows it, directly or through the manager's question about it.
   */
  private onPermission(
    toolName: string,
    input: Record<string, unknown>,
    opts: PermissionOpts,
  ): Promise<PermissionAnswer> {
    // A manager's own call, not a request the host re-sent after a restart (that one is already a prompt on screen):
    // since issue #308 none of the prompts below may stop its turn and its inbox. Not the Ledung Helper's, whose
    // approvals stay the card it shows; workers' prompts stay their manager's (Martin 2026-11-13, question #2183).
    const resent = !!(opts.requestId && this.store.pendingPermissionByRequest(this.id, opts.requestId));
    const ownManager = !resent && !this.helper && this.store.getSession(this.id)?.role === 'manager';
    if (ownManager && MANAGER_DECLINED_TOOLS.includes(toolName)) {
      this.record('event', { text: `Ledung declined ${toolName} from this manager: it asks ${this.userName} with ask_user, so its turn and messages go on.` });
      return Promise.resolve({ behavior: 'deny', message: declinedMessage(toolName, this.userName) });
    }
    let route = routePermission(toolName, input, this.sensitiveRules, this.alwaysAsked, () => this.management.grantFor(this.id, toolName, input), this.matchOptions);
    // The mode a new project starts in is named, given or not: left out it is Auto, which the input doesn't show (#859).
    if ('sensitive' in route && NEW_PROJECT_TOOLS.includes(toolName)) route = { sensitive: { rule: `${route.sensitive.rule}; the new project starts in ${newProjectMode(input)}` } };
    if (opts.personOnly) route = { sensitive: { rule: 'sensitive' in route ? `${route.sensitive.rule}; and ${opts.personOnly}` : opts.personOnly } };
    // A board proposal (issue #873) is always asked with the board as it would be, whatever list names the tool; one
    // that can't be done any more is refused, not shown.
    if (BOARD_PROPOSAL_TOOLS.includes(toolName)) {
      const decision = this.management.boardProposalChange(this.id, input);
      if ('deny' in decision) return Promise.resolve({ behavior: 'deny', message: decision.deny });
      route = { sensitive: { rule: decision.ask } };
    }
    // A projects' settings change comes here only when the hook asked: the user's alone, never a grant's (issue #306).
    if (SETTINGS_CHANGE_TOOLS.includes(toolName) && !('sensitive' in route)) route = { sensitive: { rule: this.settingsChangeRule(toolName, input) } };
    // The helper's start_run comes here only when its hook asked: the person's alone, never a grant's or a mode's (#600).
    if (this.helper?.runStart && RUN_START_TOOLS.includes(toolName) && !('sensitive' in route)) route = { sensitive: { rule: this.helper.runStart.rule(input) } };
    // The helper's update_ledung (#717): the person's alone, never a grant's or a mode's.
    if (this.helper?.update && UPDATE_TOOLS.includes(toolName) && !('sensitive' in route)) route = { sensitive: { rule: this.helper.update.rule(input) } };
    // A Codex manager's merge is never the judge's, whatever the project's list says (#606): the person's, or away mode's.
    if (!('sensitive' in route) && ownManager && this.provider === 'codex' && toolName === 'Bash' && typeof input.command === 'string' && MERGE_RE.test(input.command)) {
      route = { sensitive: { rule: 'a merge is never left to the judge of a Codex manager\'s calls' } };
    }
    if ('grant' in route) {
      const { grant } = route;
      const who = grant.grantedBy === 'user' ? this.userName : `manager "${this.management.title(grant.grantedBy)}"`;
      this.record('event', { text: `Allowed under a grant from ${who}: ${grant.rule}` });
      this.allowedBy.granted(opts.toolUseID, who, grant.rule);
      return Promise.resolve({ behavior: 'allow', updatedInput: input });
    }
    const sensitive = 'sensitive' in route ? route.sensitive : null;
    // Away mode (issue #35): only a manager's sensitive Bash call, only while the user is away, and not
    // a request the host re-sent after a restart (that one is already a prompt on screen).
    const away = sensitive && this.can.awayMode ? this.away?.current() : null;
    if (sensitive && away && (toolName === 'Bash' || toolName === 'PowerShell') && typeof input.command === 'string'
      && !(opts.requestId && this.store.pendingPermissionByRequest(this.id, opts.requestId))) {
      const info = this.store.getSession(this.id);
      if (info?.role === 'manager') {
        // A retry onceOnTap already let through on the person's Allow once, which Claude Code still brings here (its own
        // checks come first): their Allow, not judged or held again, so no GitHub read and no false "held" away record
        // (issue #262, code review Minor 1).
        const granted = opts.toolUseID === undefined ? undefined : this.onceUsedBy.get(opts.toolUseID);
        if (granted !== undefined) {
          this.record('event', { text: `A call ${this.userName} allowed (question #${granted}) was asked again by Claude Code; allowed on that answer, not held again.` });
          return Promise.resolve({ behavior: 'allow', updatedInput: input });
        }
        if (toolName === 'Bash') return this.awayPermission(away, input.command, toolName, input, opts, sensitive, null);
        // Away mode judges Bash only, so a manager's own PowerShell call is always held; since issue #262 it returns at
        // once too, saying so (Martin 2026-11-13, Ledung question #2179, C: "Bash + PowerShell").
        const decision: AwayDecision = {
          kind: 'other', allowed: false, pr: null, repo: null, floors: [],
          reason: `held for ${this.userName}: away mode judges only Bash commands, so a PowerShell command is always held; a merge or dev ship away mode allows goes through only as one plain Bash command`,
        };
        this.awayRecord(this.id, input.command, decision);
        return Promise.resolve(this.holdForUser(toolName, input, opts, sensitive, decision.reason));
      }
      // A session its manager started: its dev ship too, recorded in the manager's record (issue #408).
      const manager = toolName === 'Bash' ? this.shipManager(info, away, input.command) : null;
      if (manager) return this.awayPermission(away, input.command, toolName, input, opts, sensitive, { managerId: manager, title: info!.title });
    }
    // A manager's own settings change or sensitive call (issue #308; Martin 2026-11-13, question #2183 "a — Fix both
    // kinds"): asked as a question at once, away or present, not a prompt. Since issue #820 its shell commands too while
    // away mode is off: going to bed without setting it could leave the manager on such a prompt all night. A Codex manager's
    // shell command that gets here keeps the prompt (its sensitive ones are mostly held by the hook, #631).
    const shell = isShell(toolName);
    if (sensitive && ownManager && !(shell && this.provider === 'codex')) {
      // A retry the person's Allow once already let through in the hook, which Claude Code still brings here: their
      // allow, not asked again (as for #262).
      const granted = this.letThroughBy(toolName, opts.toolUseID);
      if (granted !== undefined) {
        this.record('event', { text: `A call ${this.userName} allowed (question #${granted}) was asked again by Claude Code; allowed on that answer, not asked again.` });
        return Promise.resolve({ behavior: 'allow', updatedInput: input });
      }
      // A call an order let through in the hook, brought here again: allowed on that order, as for an ordinary call below.
      const ordered = this.orderBehind(toolName, opts.toolUseID);
      if (ordered !== undefined) {
        this.record('event', { text: `A call order #${ordered} let through was asked again by Claude Code; allowed on that order, not asked again.` });
        return Promise.resolve({ behavior: 'allow', updatedInput: input });
      }
      // Asked without a hook call before it (a sandboxed command's network access): its Allow once is found here (#816).
      if (this.onceOnTap(toolName, input, opts.toolUseID, opts.agentID)) return Promise.resolve({ behavior: 'allow', updatedInput: input });
      return Promise.resolve(this.holdForUser(toolName, input, opts, sensitive, sensitive.rule, 'prompt'));
    }
    // A Codex manager's own ordinary call: the judge, never a prompt (issue #606, choice A (b)). Only what is not
    // sensitive, always asked or a settings change gets here: those took the paths above, and the judge never sees one.
    if (!sensitive && ownManager && this.provider === 'codex') return this.judged(toolName, input, opts);
    // Claude Code asks some calls without a hook call before them, such as a sandboxed command's network access: the
    // person's Allow always for exactly this call, which the hook would have found, is looked up here (issue #816).
    // Only for a call that is not sensitive, in any session of the project, as in the hook.
    const always = !sensitive && !resent && this.can.alwaysRules && this.alwaysOnRule(toolName, input, opts.toolUseID);
    if (always) return Promise.resolve({ behavior: 'allow', updatedInput: input });
    // A Claude manager's own ordinary call (issue #816): a question at once too, away or present. As a prompt it stopped
    // two managers' turns and inboxes a whole night, in projects left in Ask mode.
    if (!sensitive && ownManager) {
      // A retry the person's answer already let through in the hook, which Claude Code still brings here (as for #308).
      const granted = this.letThroughBy(toolName, opts.toolUseID);
      if (granted !== undefined) {
        this.record('event', { text: `A call ${this.userName} allowed (question #${granted}) was asked again by Claude Code; allowed on that answer, not asked again.` });
        return Promise.resolve({ behavior: 'allow', updatedInput: input });
      }
      // A call an order let through in the hook, which Claude Code still brings here: the order was taken for this run, so
      // refusing it would ask for what was ordered and leave the order running for ever (#815 with #816).
      const ordered = this.orderBehind(toolName, opts.toolUseID);
      if (ordered !== undefined) {
        this.record('event', { text: `A call order #${ordered} let through was asked again by Claude Code; allowed on that order, not asked again.` });
        return Promise.resolve({ behavior: 'allow', updatedInput: input });
      }
      // Its Allow once the same way, used up as in the hook.
      if (this.onceOnTap(toolName, input, opts.toolUseID, opts.agentID)) return Promise.resolve({ behavior: 'allow', updatedInput: input });
      const mode = MODE_WORDS[this.store.getSession(this.id)!.permissionMode];
      const rule = `the manager's permission mode is ${mode}, which asks before this call${opts.decisionReason ? ` (${opts.decisionReason.trim().replace(/\.$/, '')})` : ''}`;
      return Promise.resolve(this.holdForUser(toolName, input, opts, null, rule, 'prompt'));
    }
    return this.askPermission(toolName, input, opts, sensitive);
  }

  /**
   * The question whose answer let this call through in the hook, if any, by its tool use id. Only for the same tool: a
   * command's network access may be asked under its command's id, which the answer on the command doesn't cover (#816).
   */
  private letThroughBy(toolName: string, toolUseId: string | undefined): number | undefined {
    const id = toolUseId === undefined ? undefined : this.onceUsedBy.get(toolUseId);
    const q = id === undefined ? undefined : this.store.getQuestion(id);
    return q && refusalOf(q)?.toolName === toolName ? id : undefined;
  }

  /** The order whose run this call is, by its tool use id, and only for the order's own tool, as in letThroughBy. */
  private orderBehind(toolName: string, toolUseId: string | undefined): number | undefined {
    const id = toolUseId === undefined ? undefined : this.orderedRuns.get(toolUseId);
    const o = id === undefined ? undefined : this.store.getOrder(id);
    return o && (o.tool ? o.tool === toolName : isShell(toolName)) ? id : undefined;
  }

  /**
   * The judge's verdict on a Codex manager's ordinary approval (issue #606): allowed, or referred to the person as a
   * question at once, so the manager's turn and inbox go on (#262, #308). Either way logged with the call and the
   * reason, and shown in the transcript. A judge that fails or is stopped refers the call; the request withdrawn
   * meanwhile (Codex settled it, the session stopping) asks nothing.
   */
  private async judged(toolName: string, input: Record<string, unknown>, opts: PermissionOpts): Promise<PermissionAnswer> {
    const info = this.store.getSession(this.id)!;
    const req: JudgeRequest = { toolName, input, cwd: this.runner.cwd, project: info.project, title: info.title };
    let v: JudgeVerdict;
    try {
      // A call too long to show the judge whole is the person's: a verdict on part of it would cover the rest (self-check 4).
      v = judgeInputCut(req) ? { verdict: 'refer', reason: `it is too long for the judge to read whole (over ${JUDGE_INPUT_MAX} characters)` } : await this.judge(req, opts.signal);
    } catch (e) {
      v = { verdict: 'refer', reason: `the judge could not decide (${(e as Error).message})` };
    }
    if (this.stopping) return { behavior: 'deny', message: 'The session is stopping.' };
    if (opts.signal.aborted) return { behavior: 'deny', message: 'The request was withdrawn.' };
    const call = judgedCall(toolName, input);
    console.log(`Judge of Codex manager ${this.id}: ${v.verdict === 'allow' ? 'allowed' : 'referred'} ${call}: ${v.reason}`);
    if (v.verdict === 'allow') {
      this.record('event', { text: `Allowed by the judge: ${call}. ${v.reason}` });
      return { behavior: 'allow', updatedInput: input };
    }
    this.record('event', { text: `Referred by the judge: ${call}. ${v.reason}` });
    const rule = `the judge of a Codex manager's ordinary calls referred it to ${this.userName}: ${v.reason}`;
    // Not sensitive: its question offers the plain Allow always, not "though sensitive" (self-check finding 3).
    return this.holdForUser(toolName, input, opts, null, rule, 'prompt');
  }

  /**
   * The hook's command line (issue #631): this Node running Ledung's hook script. On Windows (issue #639) the path of its
   * launcher beside the state file, written again here so it names this Node and release; a write that fails leaves
   * the old launcher, which holds every command if its Node or script is gone, and the start check catches. A launcher
   * path with a space (the data folder under `C:\Users\Jane Doe`, issue #649) is given by its 8.3 short path.
   */
  private async codexHookCommand(): Promise<string> {
    if (process.platform !== 'win32') return hookCommand(process.execPath, codexHookEntry());
    const launcher = this.hookStateFile().replace(/\.json$/, '.cmd');
    try {
      writeHookLauncher(launcher, hookLauncher(process.execPath, codexHookEntry()));
    } catch (e) {
      console.log(`Codex session ${this.id}: its hook's launcher was not written again (${(e as Error).message})`);
    }
    if (WINDOWS_PLAIN_PATH.test(launcher)) return hookCommand(process.execPath, codexHookEntry(), { platform: 'win32', launcher });
    const short = await windowsShortPath(launcher);
    return hookCommand(process.execPath, codexHookEntry(), { platform: 'win32', launcher, short });
  }

  /** The hook's state file (issue #631): in Ledung's data folder, which the session's commands can't read or write. */
  private hookStateFile(): string {
    // On Windows in a folder of its own, as the rules that let the hook read it are the folder's.
    if (this.acp) return this.acpFile(this.codexPlatform === 'win32' ? path.join('hook', 'hook.json') : 'hook.json');
    return path.join(userDataDir(), 'codex-hooks', `${this.id.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
  }

  /** The hook's state now: the project's sensitive list and the commands still allowed. */
  private writeHookState(): void {
    const now = Date.now();
    for (const [command, until] of this.hookAllowed) if (until <= now) this.hookAllowed.delete(command);
    const antigravity: { antigravity?: AntigravityHookState['antigravity'] } = this.provider !== 'antigravity' ? {} : {
      antigravity: {
        denyList: !!this.antigravity?.keepsFiles(this.sensitiveRules), ...(this.antigravity?.allows() ?? { webSearch: false, subagents: false }),
        closed: antigravityClosed(this.antigravityHomeDir()), projectSetup: antigravityProjectSetup(this.runner.cwd), stopped: this.antigravityStopped(),
      },
    };
    writeHookState(this.hookStateFile(), {
      ...antigravity,
      rules: this.sensitiveRules,
      awayUntil: this.away?.current()?.until ?? 0,
      allowed: [...this.hookAllowed].map(([command, until]) => ({ command, until })),
      heldMessage: `Ledung held this command before it ran: it is on the project's sensitive list${this.away?.current() ? `, or merges while ${this.userName} is away` : ''}, so only ${this.userName} can allow it. `
        + `Ledung asks for it and tells you the answer as a message; don't run it another way meanwhile.`,
      ...(this.acp ? { dataFolder: { dir: userDataDir(), home: os.homedir() }, ...(this.acpWrites ? { writes: { open: this.acpWrites.open, closed: this.acpWrites.closed } } : {}) } : {}),
    }, !!this.acp && this.codexPlatform === 'win32');
  }

  /**
   * The project's sensitive list changed (issue #650): every check of this session reads the new one from its next
   * call, and a Codex session's hook from its next command, as its state file is written again here. Before, the hook's
   * file was written only at the start and on an allow, so a pattern added while the manager ran was not held until it
   * was stopped and resumed. A file that can't be written is taken away instead, so the hook holds every command (it
   * fails closed) rather than miss a pattern just added; the next write (an allow) brings it back. One that can't be
   * taken away either leaves the old list, which the manager's transcript says.
   */
  setSensitive(rules: Partial<SensitiveRules>): void {
    this.sensitiveRules = rules;
    if (!this.hookStateGiven) return;
    try {
      this.writeHookState();
    } catch (e) {
      let gone = true;
      try {
        fs.rmSync(this.hookStateFile(), { force: true });
      } catch {
        gone = false;
      }
      console.error(`Codex session ${this.id}: its hook's state file was not written with the new sensitive list (${(e as Error).message}), `
        + (gone ? 'so the hook holds every command' : 'nor taken away, so the hook keeps the old list'));
      // Neither: the hook still reads the old list, so a pattern just added is not held. Said where the person reads it
      // (self-check finding 2), with what applies it.
      if (!gone) {
        this.record('event', {
          text: `Ledung could not give this manager's check of its commands the project's new sensitive list (${(e as Error).message}): `
            + `until it is stopped and resumed, its commands are checked against the old list.`,
        });
      }
      return;
    }
  }

  /** Away mode was set, changed or ended: the hook reads until when merge-cleanup is a merge (issue #213). */
  awayChanged(): void {
    if (this.hookStateGiven) this.setSensitive(this.sensitiveRules);
  }

  /** Lets exactly this command past the hook for HOOK_ALLOW_MS, and its one approval to run outside the sandbox. */
  private allowForHook(command: string): void {
    const until = Date.now() + HOOK_ALLOW_MS;
    this.hookAllowed.set(command, until);
    this.hookApprovals.set(command, until);
    this.writeHookState();
  }

  /**
   * The person's Allow once on a command the hook held (issue #631; a worker's too since Fluffy-Fluffy-and-Bouncy/Project-Ledung#503): used up here, as onceOnTap uses one, and the
   * command let past the hook, so the manager's retry runs. `delivered`: only answers that already reached the manager
   * (issue #655): one still on its way is claimed when it goes in (promptContext), so its allow starts with the
   * manager's word to retry, and a retry made before it is held without a second question (codexHookRoute).
   */
  private claimHookAnswers(delivered = false): void {
    const now = Date.now();
    for (const q of this.store.answeredSince(this.id, now - ONCE_GRANT_MS)) {
      if (delivered && q.deliveredAt === null) continue;
      const r = refusalOf(q);
      if (!r?.codexHook || typeof r.input.command !== 'string' || !onceGrant([q], this.id, r.toolName, r.input, now)) continue;
      if (!this.store.useWord(this.id, `q${q.id}`, ONCE_ACTION)) continue;
      this.record('event', { text: `${this.userName} allowed \`${r.input.command}\` once (question #${q.id}): Ledung's check lets the retry run.` });
      this.allowForHook(r.input.command);
    }
  }

  /** What the hook held since the last look (issue #631): each routed as the approval of a sensitive command would be. */
  private async codexHookHeld(): Promise<void> {
    let held: HeldCommand[];
    try {
      held = takeHeld(this.hookStateFile());
    } catch (e) {
      console.error(`Codex session ${this.id}: could not read what Ledung's hook held: ${(e as Error).message}`);
      return;
    }
    if (!held.length) return;
    this.claimHookAnswers(true);
    for (const h of held) await this.codexHookRoute(h).catch((e) => console.error(`Codex session ${this.id}: a held command was not routed: ${(e as Error).message}`));
  }

  /**
   * A command the hook held: the grants on the person's word first (an Allow once or Allow always on it, an order, a
   * merge on the person's answer), then away mode as for any sensitive command of a manager, else a question to the
   * person at once (#308), since the hook already answered Codex and its turn goes on. An allow lets the command past
   * the hook and tells the manager to run it again; a hold tells it the question.
   */
  private async codexHookRoute(h: HeldCommand): Promise<void> {
    if (this.stopping) return;
    const input = { command: h.command };
    const opts: PermissionOpts = {
      signal: new AbortController().signal, toolUseID: h.toolUseId || undefined, requestId: `${HOOK_REQUEST}${h.toolUseId || randomUUID()}`,
      choices: { session: false, denyEndsTurn: false },
    };
    const manager = this.store.getSession(this.id)?.role === 'manager';
    this.record('event', { text: `Ledung's check held \`${h.command}\` before ${agentName(this.provider)} ran it: it is ${this.matchOptions.awayMerge && runsMergeCleanup(h.command) ? `a merge, and ${this.userName} is away` : "on the project's sensitive list"}.` });
    console.log(`Ledung's hook held a command of ${agentName(this.provider)} ${manager ? 'manager' : 'session'} ${this.id}: ${this.store.blanked(judgedCall('Bash', input))}`);
    // The person already allowed it once, and the answer waits for the manager's turn to end (issue #655): a retry made
    // before the answer reached it (Codex 0.175 and 0.177 both) is held, but asks no second question and keeps the
    // grant, which the answer's delivery claims (promptContext) as it tells the manager to retry, once.
    const early = onceGrant(this.store.undeliveredAnswers(this.id).filter((q) => refusalOf(q)?.codexHook), this.id, 'Bash', input, Date.now());
    if (early) {
      this.record('event', { text: `${agentName(this.provider)} ran \`${h.command}\` again before ${this.userName}'s Allow once (question #${early.id}) reached it; held, and no new question: the answer tells it to retry, and Ledung's check lets that retry run.` });
      return;
    }
    const out = await this.grantChain('Bash', input, opts.toolUseID, {}, true);
    const hook = (out as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string; updatedInput?: Record<string, unknown> } }).hookSpecificOutput;
    let why: string | null = null;
    if (hook?.permissionDecision === 'allow') {
      // Codex runs only what it sent (#604): a grant that would run another command is no allow for this one.
      const run = hook.updatedInput?.command;
      if (typeof run === 'string' && run !== h.command) {
        this.store.addInbox(this.id, 'ledung', `Ledung allows \`${h.command}\` only as exactly \`${run}\`. Ask for that command, as it is.`);
        return;
      }
      why = hook.permissionDecisionReason ?? 'allowed by Ledung';
    } else {
      const sensitive = matchSensitive('Bash', input, this.sensitiveRules, this.alwaysAsked, this.matchOptions) ?? { rule: "the project's sensitive list" };
      // Away mode decides a manager's own sensitive commands only. A worker's held command (Fluffy-Fluffy-and-Bouncy/
      // Project-Ledung#503) is asked of the person the same way, as a question, never a prompt: the hook already
      // answered Codex and the worker's turn goes on and ends, which an open prompt would keep from its inbox. A
      // question also outlives a Ledung restart, and its Allow once is claimed as a manager's is (claimHookAnswers).
      const away = manager ? this.away?.current() : null;
      const answer = away
        ? await this.awayPermission(away, h.command, 'Bash', input, opts, sensitive, null)
        : this.holdForUser('Bash', input, opts, sensitive, sensitive.rule, 'prompt');
      if (answer.behavior === 'deny') {
        this.store.addInbox(this.id, 'ledung', answer.message);
        return;
      }
      why = `allowed by ${away ? 'away mode' : this.userName}`;
    }
    this.allowForHook(h.command);
    this.store.addInbox(this.id, 'ledung', `Ledung's check held \`${h.command}\`, and it is now ${why.replace(/^Allowed by Ledung: /, '').replace(/\.$/, '')}. Run it again, exactly as it is.`);
  }

  /** Codex as the judge (issue #606): one `codex exec` with the program, sign-in folder and deny list this start checked. */
  private async codexJudge(req: JudgeRequest, signal: AbortSignal): Promise<JudgeVerdict> {
    const settings = this.codex?.settings();
    if (!settings || !this.codexProgram || !this.codexDenied) return { verdict: 'refer', reason: 'the judge is not available in this session' };
    const answer = await runCodexJudge({
      program: this.codexProgram, home: settings.home, model: settings.model, cwd: this.runner.cwd, denied: this.codexDenied,
      prompt: judgePrompt(req), schema: JUDGE_SCHEMA as unknown as Record<string, unknown>, signal,
    });
    return parseVerdict(answer);
  }

  /**
   * The manager that started this session, in this project, when away mode allows dev ship and the command
   * is the project's dev ship or looks like one (issue #408); otherwise null, and away mode stays out of it.
   */
  private shipManager(info: SessionInfo | undefined, away: AwayInfo, command: string): string | null {
    if (!info || !this.devShip || !away.allow.includes('devShip')) return null;
    const parent = this.management.managerOf(info.id);
    if (!parent || parent.project !== info.project) return null;
    const p = classify(command, this.devShip);
    return p.kind === 'devShip' || (p.kind === 'other' && p.shipLike) ? parent.id : null;
  }

  /**
   * Away mode's decision on a manager's sensitive command, or on its session's dev ship (issue #408): allowed,
   * noted and recorded; or held, and then the same prompt as always, with away mode's reason on it.
   */
  private async awayPermission(
    away: AwayInfo,
    command: string,
    toolName: string,
    input: Record<string, unknown>,
    opts: PermissionOpts,
    sensitive: { rule: string },
    fromSession: { managerId: string; title: string } | null,
  ): Promise<PermissionAnswer> {
    // A merge the PreToolUse hook already decided and recorded (issue #133): not asked of GitHub, nor recorded, twice.
    // Only a held one: one the hook allowed is judged again here, in case Back was pressed since.
    const kept = !fromSession && opts.toolUseID ? this.awayDecided.get(opts.toolUseID) : undefined;
    const held = kept && !kept.allowed ? kept : undefined;
    let decision = held ?? await this.awayDecision(away, command, opts.toolUseID);
    // Codex runs only the command it asked (#604), never the pinned one: an allowed merge runs for a Codex manager only
    // when it was sent pinned already, to the PR's link and the head its floors were read at; otherwise it is refused,
    // saying that command, and recorded as held (issue #606, away-mode Done bullets).
    const pinnedOnlyAs = decision.allowed && !this.can.changesInput && decision.command && decision.command !== command ? decision.command : null;
    if (pinnedOnlyAs) {
      decision = { ...decision, allowed: false, reason: `held for ${this.userName}: away mode runs this merge only pinned, and Codex runs only the command it sent; send exactly \`${pinnedOnlyAs}\`` };
    }
    if (!held) {
      if (fromSession) this.awayRecord(fromSession.managerId, command, { ...decision, reason: `${decision.reason} (run by its session "${fromSession.title}")` });
      else this.awayRecord(this.id, command, decision);
    }
    if (pinnedOnlyAs) {
      this.record('event', { text: `Away mode would allow this merge only as \`${pinnedOnlyAs}\`, which Codex can't be made to run instead; declined, and the manager told that command.` });
      return { behavior: 'deny', message: `Ledung allows this only as exactly \`${pinnedOnlyAs}\`. Ask for that command, as it is.` };
    }
    if (decision.allowed) {
      this.record('event', { text: decision.reason });
      this.allowedBy.away(opts.toolUseID, decision.reason);
      // A command Codex's hook held runs again under another id (codexHookRoute), so its end can't be told by this one.
      if (!fromSession) this.awayMergeAllowed(opts.requestId?.startsWith(HOOK_REQUEST) ? undefined : opts.toolUseID, decision);
      return { behavior: 'allow', updatedInput: pinnedInput(input, decision) };
    }
    // A manager's own held call returns at once as a question (issue #262), so its turn and inbox go on. When the person
    // came back meanwhile (the floor read takes up to 20 s), as one asked while they are here (issue #820); a Codex
    // manager's and the Ledung Helper's keep the prompt then. A session's held dev ship stays a prompt to its manager
    // (#408), whose turn it doesn't hold.
    if (!fromSession && this.away?.current()) return this.holdForUser(toolName, input, opts, sensitive, decision.reason);
    if (!fromSession && !this.helper && isDefaultAgent(this.provider)) return this.holdForUser(toolName, input, opts, sensitive, `${sensitive.rule}; away mode ${decision.reason}`, 'prompt');
    return this.askPermission(toolName, input, { ...opts, decisionReason: [opts.decisionReason, `Away mode ${decision.reason}.`].filter(Boolean).join(' · ') }, sensitive);
  }

  /**
   * A manager's own sensitive call away mode held (issue #262; Martin 2026-11-13, Ledung questions #2174 and #2179):
   * denied at once, so the manager's turn goes on and ends and its inbox is delivered, instead of a prompt that holds
   * both until the person answers (nine nights, about 37 hours, in the issue's evidence). The person is asked the
   * refusal's question (#104, #225): Allow once, Allow always though sensitive, Deny, signed with the passkey on the
   * phone like any refusal question (server: details.refusal). On Allow once, onceOnTap lets the manager's exact retry
   * through, once. The same call while its question is open raises no second one. (A retry onceOnTap already let
   * through never gets here: onPermission allows it before away mode judges it.)
   * Since issue #308 also a manager's own settings change or sensitive non-shell call (`held` 'prompt'), away or
   * present, with the rule its prompt would have shown as the reason; since issue #816 its ordinary calls too, and
   * since issue #820 its sensitive shell commands while away mode is off.
   */
  private holdForUser(toolName: string, input: Record<string, unknown>, opts: PermissionOpts, sensitive: { rule: string } | null, reason: string, held: 'away' | 'prompt' = 'away'): PermissionAnswer {
    const byAgent = !!opts.agentID;
    // The manager is told what the question is (issue #308: a call that would have been a prompt) or why it was held.
    const told = (id: number, again = false) => (held === 'prompt' ? askedMessage(id, reason, this.userName, again, toolName === SANDBOX_NETWORK) : heldMessage(id, reason, this.userName, again));
    const open = this.store.refusalQuestions(this.id).find((q) => {
      const r = refusalOf(q);
      return !!r && q.status === 'open' && !r.byHand && sameCall(r, toolName, input) && (r.byAgent ?? false) === byAgent;
    });
    if (open) {
      this.record('event', { text: held === 'prompt'
        ? `The same call again; it still waits for ${this.userName}'s allow as question #${open.id}.`
        : `Away mode held the same call again; it still waits for ${this.userName} as question #${open.id}.` });
      return { behavior: 'deny', message: told(open.id, true) };
    }
    const info = this.store.getSession(this.id)!;
    // Any tool's ordinary call of a Claude manager can be allowed always, as exactly this call (issue #816). A Codex one
    // keeps shell commands only: its requests are not Claude Code's tool calls.
    const always = alwaysOffer(toolName, input, false, sensitive?.rule ?? null, !sensitive && this.can.alwaysRules);
    const refusal: RefusalDetails = {
      toolName, input, reason, toolUseId: opts.toolUseID ?? '', held,
      ...(opts.requestId?.startsWith(HOOK_REQUEST) ? { codexHook: true } : {}),
      ...(byAgent ? { byAgent } : {}), ...(always ? { always } : {}), ...(always === 'sensitive' && sensitive ? { sensitiveRule: sensitive.rule } : {}),
      ...this.describedTool(toolName),
    };
    const asked = refusalQuestion(refusal, { title: info.title, project: info.project, worker: info.role !== 'manager' }, this.management.questionTiers(this.id)[0]);
    const q = this.store.createQuestion({ sessionId: this.id, question: asked.question, options: asked.options, addressedTo: 'user', details: asked.details });
    this.record('event', { text: held === 'prompt'
      ? `A ${toolName} call that needs ${this.userName}'s allow did not run; Ledung asked ${this.userName} (question #${q.id}) instead of a prompt.`
      : `Away mode held a ${toolName} call; it did not run, and Ledung asked ${this.userName} (question #${q.id}).` });
    this.record('question', { questionId: q.id });
    this.publish({ type: 'question', question: q });
    // The command's output says only "user denied" (Claude Code 2.1.356), not this message: the manager is told apart,
    // when its turn ends, that nothing was refused yet (issue #816). Not once the question is answered or withdrawn.
    if (toolName === SANDBOX_NETWORK) {
      this.store.addOpenQuestionNotice(this.id, q.id, `A sandboxed command's network access${typeof input.host === 'string' ? ` to ${input.host}` : ''} was not refused by ${this.userName}, though its output may say so. ${told(q.id)}`);
    }
    return { behavior: 'deny', message: told(q.id) };
  }

  /** The prompt: to the manager, or the user if it has none; a sensitive one only the user allows (issue #51). */
  private askPermission(
    toolName: string,
    input: Record<string, unknown>,
    opts: PermissionOpts,
    sensitive: { rule: string } | null,
  ): Promise<PermissionAnswer> {
    // A request the host re-sent after a restart is the one already on screen.
    const existing = opts.requestId ? this.store.pendingPermissionByRequest(this.id, opts.requestId) : undefined;
    const id = existing?.id ?? randomUUID();
    if (existing) {
      this.publish({ type: 'permission', permission: existing });
    } else {
      const permission = this.store.createPermission({
        id, sessionId: this.id, toolName, input, title: opts.title ?? null, reason: opts.decisionReason ?? null, requestId: opts.requestId,
        addressedTo: this.management.addresseeFor(this.id), sensitive: sensitive?.rule ?? null, choices: opts.choices,
      });
      this.record('permission', { permissionId: id, toolName, input, title: permission.title, reason: permission.reason });
      this.publish({ type: 'permission', permission });
      this.management.onPermissionAsked(permission);
    }
    this.update({ status: 'waiting' });
    return new Promise<PermissionAnswer>((resolve) => {
      this.pending.set(id, { toolName, input, resolve, suggestions: opts.suggestions, sensitive: !!sensitive, toolUseID: opts.toolUseID, noSession: opts.choices?.session === false });
      opts.signal.addEventListener('abort', () => {
        // On a restart the request stays waiting: the host re-sends it to the next Ledung.
        if (this.detaching) this.pending.delete(id);
        else this.finishPermission(id, 'cancelled', 'ledung', 'The request was withdrawn.');
      }, { once: true });
    });
  }

  /**
   * A decision on a permission request or question, by the user or (step 4) a manager. Returns false
   * if it was no longer pending. "This session" adds the request's rules for the rest of the session,
   * in Claude Code and in Ledung's grants; never for a sensitive request.
   */
  decide(permissionId: string, decision: PermissionDecision, by: string): boolean {
    const p = this.pending.get(permissionId);
    if (!p) return false;
    if (decision.behavior === 'allow') {
      // What the user allowed, with what its prompt showed, so the tool saves only that (review of #306, M2).
      if (SETTINGS_CHANGE_TOOLS.includes(p.toolName)) this.noteApproved(p.toolName, p.input, this.store.getPermission(permissionId)?.sensitive ?? null);
      // The start the person allowed, so start_run may start exactly that one (#600).
      if (RUN_START_TOOLS.includes(p.toolName)) this.helper?.runStart?.approved(p.input);
      // The update the person allowed, so update_ledung may run exactly that one (#717).
      if (UPDATE_TOOLS.includes(p.toolName)) this.helper?.update?.approved(p.input);
      const updatedInput = decision.answers ? { ...p.input, answers: decision.answers } : p.input;
      // Not where the agent offers no "this session" (a Codex approval without one, #579): Allow once.
      const scope = decision.scope === 'session' && !p.sensitive && !p.noSession && !decision.answers ? 'session' : 'once';
      let updatedPermissions: GrantRule[] | undefined;
      if (scope === 'session') {
        const suggested = rulesFromSuggestions(p.suggestions);
        const rules = suggested.length ? suggested : [exactRule(p.toolName, p.input)];
        for (const r of rules) this.store.addGrant(this.id, r.toolName, r.ruleContent, by);
        updatedPermissions = rules;
        this.record('event', { text: `Allowed for the rest of this session: ${rules.map(describeRule).join(', ')}` });
      }
      return this.finishPermission(permissionId, 'allowed', by, null, { behavior: 'allow', updatedInput, updatedPermissions }, decision.answers, scope);
    }
    const message = decision.message?.trim() || (by === 'user' ? `${this.userName} denied this.` : 'Your manager denied this.');
    return this.finishPermission(permissionId, 'denied', by, message, { behavior: 'deny', message });
  }

  /** The person allowed this settings change, as `shown` named it: the tool may then loosen exactly that (#306, M2). */
  private noteApproved(toolName: string, input: unknown, shown: string | null): void {
    if (USAGE_PUBLISH_TOOLS.includes(toolName)) this.management.noteApprovedUsagePublish(this.id, input, shown);
    else if (BASICS_TOOLS.includes(toolName)) this.management.noteApprovedBasics(this.id, input, shown);
    else if (LEDUNG_SETTING_TOOLS.includes(toolName)) this.management.noteApprovedLedungSetting(this.id, input, shown);
    else if (BOARD_PROPOSAL_TOOLS.includes(toolName)) this.management.noteApprovedBoardProposal(this.id, input, shown);
    else this.management.noteApprovedSettings(this.id, input, shown);
  }

  private finishPermission(
    id: string,
    status: 'allowed' | 'denied' | 'cancelled',
    by: string,
    message: string | null,
    result?: PermissionAnswer,
    answers?: Record<string, string>,
    scope: 'once' | 'session' | null = null,
  ): boolean {
    const p = this.pending.get(id);
    if (!p) return false;
    this.pending.delete(id);
    this.lastActivity = Date.now();
    this.store.decidePermission(id, status, by, message, scope);
    if (status === 'allowed') {
      const who = by === 'user' ? this.userName : `your manager "${this.management.title(by)}"`;
      this.allowedBy.decided(p.toolUseID, who, scope, p.sensitive, this.userName);
    }
    p.resolve(result ?? { behavior: 'deny', message: message ?? 'Cancelled.' });
    this.management.onRequestClosed(id);
    this.record('decision', { permissionId: id, behavior: status, by, message, answers, scope });
    this.publish({ type: 'permission', permission: this.store.getPermission(id)! });
    if (this.pending.size === 0 && !this.stopping) this.update({ status: 'running' });
    return true;
  }

  /** Withdraws every waiting request, including ones from before a restart not yet re-sent. */
  private endPermissions(reason: string): void {
    for (const id of [...this.pending.keys()]) this.finishPermission(id, 'cancelled', 'ledung', reason);
    for (const id of this.store.cancelPendingPermissions(this.id, reason)) {
      this.publish({ type: 'permission', permission: this.store.getPermission(id)! });
      this.management.onRequestClosed(id);
    }
  }

  /**
   * ask_user: stores the question; it goes to this session's manager, or to the user. A manager's
   * question about a request (issue #51) is written by Ledung, with the manager's text as its note.
   * Screenshots (issue #60) are checked first: a bad one refuses the whole question.
   */
  private ask(
    question: string, options: string[] | null, aboutQuestion: number | null, aboutRequest: string | null = null, details: QuestionDetails | null = null, shotInput?: ShotInput[],
    sources: AttachedSource[] | null = null, written = false,
  ) {
    // Checked first, so a question without a valid tier is refused before anything else happens (issue #96).
    details = this.management.withTier(this.id, details);
    if (aboutQuestion !== null) this.management.checkAboutQuestion(this.id, aboutQuestion);
    // A question about a request is Ledung's own text, so of the asker's structured fields only where it goes in the queue applies.
    if (aboutRequest) {
      const { tier, rank, refs } = details;
      ({ question, options } = this.management.requestQuestion(this.id, aboutRequest, question));
      details = { tier, ...(rank !== undefined ? { rank } : {}), ...(refs?.length ? { refs } : {}) };
    }
    // Evidence files are checked like screenshots (docs/steps/pr-review.md; any question's since issue #576), and a text
    // Ledung wrote from the fields names them as stored. An older stored shape (review.evidence) never comes here.
    const files = aboutRequest ? [] : details.evidenceFiles ?? [];
    if (files.length) {
      details = { ...details, evidenceFiles: this.management.evidence(this.id, files) };
      if (written) question = questionText(undefined, details);
    }
    // A review keeps its screenshots: since #502 the two make one request (acceptance round 1 found them dropped here).
    const shots = aboutRequest ? null : this.management.screenshots(this.id, shotInput, aboutQuestion);
    // What it had just before asking, kept with the question so "the points above" stay on its page (issue #368);
    // left out when it attached what it points at (issue #369), unless none of that could be fetched.
    const attached = !!sources?.some((s) => !('error' in s));
    const earlier = attached ? null : conversationBefore(this.store.listMessages(this.id, { limit: 300 }));
    const q = this.store.createQuestion({
      // A run's person step is the person's to answer, whoever coordinates the run, as Ledung's own card was (#291).
      sessionId: this.id, question, options, addressedTo: details.run ? 'user' : this.management.addresseeFor(this.id), aboutQuestion, aboutRequest, details, shots, earlier, sources,
    });
    if (attached && !sourcesExercised) {
      sourcesExercised = true;
      exercisedLine('EXERCISED #369 a question asked with the sources it attached');
    }
    this.askedThisTurn = true;
    this.record('question', { questionId: q.id });
    this.publish({ type: 'question', question: q });
    this.management.onQuestionAsked(q);
    return q;
  }

  /** What attaching a source needs (issue #369): this session's own store reads, rules and `gh` login. */
  private sourceContext(): SourceContext {
    return {
      askerId: this.id,
      getSession: (id) => this.store.getSession(id),
      listSessions: () => this.store.listSessions(),
      getQuestion: (id) => this.store.getQuestion(id),
      listMessages: (id, opts) => this.store.listMessages(id, opts),
      repliesBetween: (id, from, to) => this.store.repliesBetween(id, from, to),
      offline: () => this.management.offlineReason(this.id),
      ghApi: (args, timeoutMs) => this.runner.ghApi(args, null, timeoutMs),
      now: () => Date.now(),
    };
  }

  /** withdraw_question: only the session's own open questions. */
  private withdraw(id: number, reason: string): string {
    const q = this.store.getQuestion(id);
    if (!q || q.sessionId !== this.id) return `There is no question #${id} from this session.`;
    if (q.status !== 'open') return `Question #${id} is already ${q.status}.`;
    // A person block's question moves its run when answered (workflow part 3b): the coordinator reports or stops instead.
    if (q.details?.run) return `Question #${id} is "${q.details.run.blockTitle}" of ${q.details.run.run}, and its answer moves the run: it stays. Report the block's outcome with flow_step, or stop the run, and it is withdrawn.`;
    this.store.withdrawQuestion(id, reason);
    this.publish({ type: 'question', question: this.store.getQuestion(id)! });
    return `Question #${id} is withdrawn.`;
  }

  private beginTurn(trigger: string): void {
    if (this.turnOpen) return;
    this.turnOpen = true;
    this.turnStartedAt = this.resumedTurnAt ?? Date.now();
    this.resumedTurnAt = null;
    this.turnBegan = this.turnStartedAt;
    this.turnCommands = [];
    this.turnWaits = [];
    this.store.setTurnStart(this.id, this.turnStartedAt);
    this.gate.started(this.id, trigger, this.turnStartedAt);
    this.ranInTurn = false;
    try {
      this.markRefusalsMovedOn(this.turnStartedAt);
    } catch (e) {
      console.error(`Refusals for session ${this.id}: ${(e as Error).message}`);
    }
  }

  private endTurn(): void {
    // The "once" secrets sent before this turn began had their turn (issue #468).
    void this.secrets?.turnEnded(this.turnBegan).catch((e) => console.error(`Secrets of ${this.id}: ${(e as Error).message}`));
    // A result ends whatever turn was under way, even one that never opened here: after a restart the replay can bring
    // only the result, and a start kept from before must not become the next turn's, hours later (review of PR #260, finding 6).
    this.resumedTurnAt = null;
    this.store.setTurnStart(this.id, null);
    if (!this.turnOpen) return;
    this.turnOpen = false;
    this.gate.ended(this.id, [...new Set(this.turnCommands)], this.turnWaits);
    this.turnCommands = [];
    this.turnWaits = [];
  }

  /**
   * Sends what is waiting for this session (Simon's held messages, answers, then inbox messages) as one
   * message, if it is free: idle (or starting, or in line), not stopping, not paused, and there is a
   * free place under the limit (step 6) or `force` (Simon's Start now). A busy session gets it when
   * its turn ends (onMessage calls this on every result).
   */
  deliver(force = false): void {
    if (!this.agent || this.stopping || this.detaching || this.pending.size) return;
    // 'starting' counts as free: a session that hasn't had its first message yet is waiting for one.
    const info = this.store.getSession(this.id);
    const status = info?.status;
    if (status !== 'idle' && status !== 'starting' && status !== 'queued') return;
    // A clear (clear_session) waits in the inbox in order: what came before it is delivered first. Then a
    // countdown the user can cancel, then "/clear" goes in alone, as if typed, and everything after it
    // arrives in the fresh conversation.
    const waiting = this.store.undeliveredInbox(this.id);
    // A compact waits in line the same way, with no countdown (decided 2026-10-13).
    // A restart (restart_self, issue #597) waits in line the same way, with the clear's countdown.
    const clearAt = waiting.findIndex((i) => isClear(i.source) || isCompact(i.source) || isRestart(i.source));
    const compacting = clearAt === 0 && isCompact(waiting[0]!.source);
    const restarting = clearAt === 0 && isRestart(waiting[0]!.source);
    const clearing = clearAt === 0 && !compacting;
    const heldEntries = clearAt >= 0 ? [] : this.store.heldMessages(this.id);
    const held = heldEntries.map(heldText);
    // A held message keeps its images (issue #128): they go in with it.
    const heldImages = heldEntries.flatMap(heldImageNames);
    let answers = clearAt >= 0 ? [] : this.store.undeliveredAnswers(this.id);
    let inbox = clearAt >= 0 ? waiting.slice(0, clearAt) : waiting;
    if (!held.length && !answers.length && !inbox.length && !clearing && !compacting) {
      if (status === 'queued') this.update({ status: 'idle', queuedAt: null });
      return;
    }
    if (info!.paused && !force) return;
    // A job over its share holds its session (resource limits, open choice 1): the person's own messages, the person's
    // answers to its questions and Ledung's notices about the job still go in, so the session can act on them (security
    // review, finding 8); the rest (a manager's message, a clear) waits until it is back within its share.
    if (!force && !held.length && this.gate.resourceHeld?.(this.id)) {
      answers = clearing || compacting ? [] : answers.filter((a) => a.answeredBy === 'user');
      inbox = clearing || compacting ? [] : inbox.filter((i) => i.source === RESOURCE_SOURCE);
      if (!answers.length && !inbox.length) {
        if (status === 'queued') this.update({ status: 'idle', queuedAt: null });
        return;
      }
    }
    // A usage stop holds Start now too: only Lift, a raised level or the reset release it (review 1 of #278, finding 6).
    const hold = this.gate.usageHold?.(this.id);
    if (hold) {
      this.noteHeld(hold);
      // Out of the line, so a held account doesn't keep another account's sessions waiting (finding 2).
      if (status === 'queued') this.update({ status: 'idle', queuedAt: null });
      return;
    }
    this.heldFor = null;
    const heldByJob = !force && !held.length && !!this.gate.resourceHeld?.(this.id);
    if (clearing && !heldByJob && this.countingDown(waiting[0]!, info!)) return;
    if (!force && !this.gate.mayStart(this.id)) {
      if (status !== 'queued') this.update({ status: 'queued', queuedAt: Date.now() });
      return;
    }
    if (compacting && !heldByJob) {
      this.startCompact(waiting[0]!);
      return;
    }
    if (restarting && !heldByJob) {
      this.restartNow(waiting[0]!);
      return;
    }
    if (clearing && !heldByJob) {
      this.store.markInboxDelivered([waiting[0]!.id]);
      this.record('event', { text: 'Conversation cleared.' });
      this.watchFirst(null);
      this.management.onCleared(this.id, parseClear(waiting[0]!.source).requester, waiting[0]!.text);
      this.usage.startTurn('manager');
      this.pushInput('/clear');
      this.lastActivity = Date.now();
      this.update({ status: 'running', queuedAt: null, clearDue: null, clearedAt: Date.now() });
      this.beginTurn('manager');
      return;
    }
    const { userText: deliveredText, context, quotable } = buildDelivery(this.userName, answers, inbox, (id) => this.management.title(id), (id) => this.store.getOrder(id),
      (q) => (this.orders && info!.role === 'manager' ? this.store.ordersFromQuestion(q.id) : null));
    this.store.markDelivered(answers.map((a) => a.id));
    this.store.markInboxDelivered(inbox.map((i) => i.id));
    this.store.setHeldMessages(this.id, []);
    // Simon's held messages are already in the history (send() stored them); only Ledung's part is new.
    if (answers.length || inbox.length) {
      this.record('user', { text: deliveredText, from: 'ledung', answerTo: answers.map((a) => a.id), context: context || undefined, ...(quotable !== undefined ? { quotable } : {}) });
    }
    if (status === 'queued') this.record('event', { text: force ? `Started now by ${this.userName}, above the limit.` : 'A place came free; starting.' });
    const userText = [...held, deliveredText].filter(Boolean).join('\n\n');
    const trigger = held.length ? 'user'
      : answers.some((a) => a.answeredBy === 'user') ? 'answer'
        : answers.length || inbox.some((i) => i.source.startsWith('manager:')) ? 'manager'
          : 'ledung';
    this.usage.startTurn(trigger);
    if (context) this.contextFor.set(userText, context);
    // A slash command may rightly end with nothing said, so it is not a task to watch (issue #826).
    if (this.firstTask) {
      const t = this.firstTask;
      this.watchFirst(userText.startsWith('/') ? null : {
        at: Date.now(), working: false, taken: false, error: null, slowTold: false,
        held: [...t.held, ...heldEntries], inbox: [...t.inbox, ...inbox.map(({ source, text }) => ({ source, text }))],
      });
    }
    const input = this.withImages(userText, heldImages);
    this.pushInput(input.text, input.images);
    this.tookInput.push(heldImages.length ? { text: userText, images: heldImages } : userText);
    this.lastActivity = Date.now();
    this.update({ status: 'running', queuedAt: null });
    this.beginTurn(trigger);
    for (const a of answers) this.publish({ type: 'question', question: this.store.getQuestion(a.id)! });
  }

  /**
   * A restart's countdown is over (restart_self, issue #597): the gate stops this process and resumes the conversation in a
   * new one, which loads the tool list, profile and settings as they are now; the note after it waits for that one. A
   * restart asked before this process was launched (the person stopped and resumed it meanwhile) is already done.
   */
  private restartNow(item: { id: number; createdAt: number }): void {
    // A person's "!" command would be ended by the stop: the restart waits for it, as a lockdown restart does (code
    // review of #395, finding 2; self-check of #597). Its end delivers again.
    if (this.shellRun) {
      if (!this.restartWaitSaid) this.record('event', { text: 'The restart waits for the running "!" command to end.' });
      this.restartWaitSaid = true;
      return;
    }
    this.restartWaitSaid = false;
    this.store.markInboxDelivered([item.id]);
    if (this.clearTimer) clearTimeout(this.clearTimer);
    this.clearTimer = null;
    this.update({ clearDue: null, clearKind: null });
    if (item.createdAt < this.launchedAt) {
      this.record('event', { text: 'Restart not needed: the session was started again since it asked.' });
      this.deliver();
      return;
    }
    if (!this.gate.restart) {
      this.record('event', { text: 'Restart not possible here; the session keeps running as it is.' });
      this.deliver();
      return;
    }
    this.record('event', { text: 'Restarting at its own request; the conversation is kept.' });
    this.gate.restart(this.id);
  }

  /** Pushes /compact (with the note, labelled) as if typed; the note after it waits for the outcome. */
  private startCompact(item: { id: number; source: string; text: string }): void {
    const requester = compactRequester(item.source);
    const note = item.text.trim() || null;
    const who = requester === this.id ? 'the session itself'
      : requester === REFRESH_REQUESTER ? 'Ledung, to load its updated instructions (#546)'
        : `manager "${this.management.title(requester)}"`;
    const compacting: CompactingInfo = { requester, startedAt: Date.now(), note };
    this.store.markInboxDelivered([item.id]);
    this.record('event', { text: `Compact requested by ${who}.${note ? ` Note for the summary: ${note}` : ''}` });
    const trigger = requester === this.id || requester === REFRESH_REQUESTER ? 'ledung' : 'manager';
    this.usage.startTurn(trigger);
    this.pushInput(compactCommand(note, who, this.userName));
    this.lastActivity = Date.now();
    this.update({ status: 'running', queuedAt: null, compacting });
    this.beginTurn(trigger);
  }

  /**
   * Starts a turn's input. A slash command (/clear) ends with a zero-turn result and nothing said before
   * it: that result is its end, not the empty one on resume, so it must not wait for another (#24).
   */
  /** What this process took of the person's and Ledung's messages (#716), oldest first. */
  inputTaken(): HeldMessage[] {
    return [...this.tookInput];
  }

  private pushInput(text: string, images: ImageBlock[] = []): void {
    if (text.startsWith('/')) this.awaitingResumeResult = false;
    this.input.push(text, {}, images);
  }

  /**
   * The text and the person's images as blocks for Claude Code, read from the data folder (issue #128). An image-only
   * message whose images are gone says so, rather than an empty message (security review of #128, finding 4).
   */
  private withImages(text: string, names: string[]): { text: string; images: ImageBlock[] } {
    const images = names.length && this.images ? this.images.blocks(this.id, names) : [];
    return { text: names.length && !images.length && !text.trim() ? `[${this.userName} sent an image that is no longer there.]` : text, images };
  }

  /** True while the clear's countdown runs: starts it the first time, and wakes deliver() when it is up. */
  private countingDown(item: { source: string; text: string }, info: SessionInfo): boolean {
    let due = info.clearDue;
    if (due == null) {
      const { seconds } = parseClear(item.source);
      const restart = isRestart(item.source);
      due = Date.now() + seconds * 1000;
      this.update({ clearDue: due, clearKind: restart ? 'restart' : null });
      this.record('event', { text: restart ? `${item.text} Restarting in ${seconds} s; Cancel keeps it running as it is.` : `${item.text} Clearing in ${seconds} s; Cancel keeps the conversation.` });
    }
    const left = due - Date.now();
    if (left <= 0) return false;
    if (this.clearTimer) clearTimeout(this.clearTimer);
    this.clearTimer = setTimeout(() => this.deliver(), left + 50);
    return true;
  }

  /** Cancels a waiting clear or restart and the note meant for after it; whoever asked is told. False if none waits. */
  cancelClear(by: string): boolean {
    const waiting = this.store.undeliveredInbox(this.id);
    const at = waiting.findIndex((i) => isClear(i.source) || isRestart(i.source));
    if (at < 0) return false;
    const restart = isRestart(waiting[at]!.source);
    const drop = [waiting[at]!.id];
    if (waiting[at + 1]?.source === CLEAR_NOTE_SOURCE) drop.push(waiting[at + 1]!.id);
    this.store.markInboxDelivered(drop);
    if (this.clearTimer) clearTimeout(this.clearTimer);
    this.clearTimer = null;
    this.update({ clearDue: null, clearKind: null });
    this.record('event', { text: restart ? `Restart cancelled by ${by}; the session keeps running as it is.` : `Clear cancelled by ${by}; the conversation is kept.` });
    this.management.onClearCancelled(this.id, parseClear(waiting[at]!.source).requester, by, restart ? 'restart' : 'clear');
    this.deliver();
    return true;
  }

  /**
   * Simon's message. During a turn it goes straight in (the turn already has its place); otherwise it
   * waits for a free place like everything else (step 6), shown in the history right away.
   */
  /**
   * here: where the person typed it (issue #765). true: on this computer's own page, kept with the message as `here`
   * for settingsOnWord (issue #263); 'public': on a page signed in through the public name. Both mark it `page`, so it
   * can back an order (orders.ts attest); false: not typed on a page.
   */
  /** images: names of the person's images uploaded for this message (issue #128), checked by the manager. */
  send(text: string, here: TypedOn = false, images: string[] = []): void {
    // A new session waiting for memory to start holds the person's messages for its start (acceptance test, finding 3).
    if (this.stopping || (!this.agent && !this.waitingToStart)) throw new Error('The session is not running.');
    const info = this.store.getSession(this.id)!;
    // A chat starts as "New chat" (issue #211); either is named after the first message.
    // Claude reads a locked secret's token as its name and variable, never the value (issue #468).
    const sent = this.secrets?.forClaude(text) ?? { text, once: [] };
    if (sent.once.length) void this.secrets?.sent(sent.once).catch((e) => console.error(`Secrets of ${this.id}: ${(e as Error).message}`));
    const title = this.secrets?.blank(text) ?? text;
    if (info.title === 'New session' || info.title === 'New chat') this.update({ title: title.replace(/\s+/g, ' ').trim().slice(0, 80) || info.title });
    this.record('user', { text, ...(here === true ? { here: true } : {}), ...(here ? { page: true } : {}), ...(images.length ? { images } : {}) });
    this.lastActivity = Date.now();
    if (info.clearDue != null) this.cancelClear(`${this.userName} (wrote to the session)`);
    if (info.status === 'running' || info.status === 'waiting') {
      this.usage.startTurn('user');
      // Not pushInput: this joins the turn already running, whose resume guard must stay (review of #24).
      const input = this.withImages(sent.text, images);
      this.input.push(input.text, {}, input.images);
      this.tookInput.push(images.length ? { text: sent.text, images } : sent.text);
      if (this.firstTask) this.watchFirst({ held: [...this.firstTask.held, images.length ? { text: sent.text, images } : sent.text] });
      return;
    }
    const before = this.store.heldMessages(this.id);
    this.store.setHeldMessages(this.id, [...before, images.length ? { text: sent.text, images } : sent.text]);
    this.deliver();
  }

  /**
   * Simon's `!` command (issue #212): run in the session's folder through its runner, its block stored in the
   * history, and its output given to Claude as context with no turn (shouldQuery: false), right away or,
   * during a turn, when that turn ends. Throws at once when it can't start; the promise is its end.
   */
  runShell(command: string, kind: ShellKind, timeoutMs = SHELL_TIMEOUT_MS): Promise<void> {
    if (!this.agent || this.stopping || this.detaching) throw new Error('The session is not running.');
    if (this.shellRun) throw new Error('A "!" command is still running in this session; wait for it or stop it.');
    // A locked secret's token is its variable there, and its value is in the environment (issue #468).
    const powershell = this.runner.kind === 'local' && process.platform === 'win32' && kind === 'powershell';
    const values = this.secrets?.env() ?? {};
    const spec = this.runner.shell(this.secrets?.shellCommand(command, powershell) ?? command, kind, { ...this.shellEnvironment(), ...values }, Object.keys(values));
    // Started in the folder, so the start itself would wait for it (issue #840).
    if (spec.cwd) folderFs.answersSync(spec.cwd);
    const run = startShell(spec, { timeoutMs });
    this.shellRun = { command, startedAt: Date.now(), run };
    this.lastActivity = Date.now();
    this.publish({ type: 'session', session: this.info });
    return this.shellEnded(command, spec.shellName, run, timeoutMs);
  }

  private async shellEnded(command: string, shellName: string, run: ShellRun, timeoutMs: number): Promise<void> {
    const r = await run.done;
    this.shellRun = null;
    // A restart that waited for this command may go now (restart_self, #597).
    if (this.restartWaitSaid) setImmediate(() => this.deliver());
    const toClaude = r.cut !== 'restart' && !this.stopping && !this.detaching;
    const block: ShellBlock = {
      command, shell: shellName, cwd: this.runner.cwd, stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode, cut: r.cut,
      truncated: r.truncated, durationMs: r.durationMs, toClaude,
    };
    this.record('shell', block);
    this.lastActivity = Date.now();
    if (toClaude) {
      // What it printed reaches Claude with any locked secret's value blanked, as it is stored (issue #468).
      const blank = (t: string) => this.secrets?.blank(t) ?? t;
      const text = bashModeText(command, { ...r, stdout: blank(r.stdout), stderr: blank(r.stderr) }, timeoutMs);
      const status = this.store.getSession(this.id)?.status;
      if (this.turnOpen || status === 'running' || status === 'waiting') this.shellAppends.push(text);
      else this.appendContext(text);
    }
    this.publish({ type: 'session', session: this.info });
  }

  /** Stop on a running `!` command: it and everything it started end; false when none runs. */
  async stopShell(why: 'stopped' | 'restart' = 'stopped'): Promise<boolean> {
    const running = this.shellRun;
    if (!running) return false;
    await running.run.stop(why);
    return true;
  }

  /** Context for Claude with no model turn: appended to the transcript, merged into the next message (#212). */
  private appendContext(text: string): void {
    this.shellResultsDue++;
    this.input.push(text, { shouldQuery: false });
  }

  /** A `!` command's environment: Claude Code's for this session, with its project's login (#212, Security). */
  private shellEnvironment(): Record<string, string> {
    const base = this.airgap ? airgapEnvironment(process.env, this.airgapTmp) : process.env;
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(base)) if (v !== undefined && !(this.account && LOGIN_ENV.includes(k))) env[k] = v;
    return { ...env, ...this.account?.env };
  }

  /** Says once per stop and window, in the conversation, that this session's work is held (issue #278). */
  noteHeld(hold: UsageStopInfo): void {
    const key = `${hold.kind}:${hold.resetsAt}`;
    if (this.heldFor === key) return;
    this.heldFor = key;
    const when = hold.resetsAt != null ? 'it is lifted in Settings or the window resets' : 'it is lifted in Settings';
    this.record('event', { text: `Held: the ${windowName(hold.kind)} usage stop at ${hold.percent}% is reached. What waits, and any turn Claude Code starts itself, goes on when ${when}.` });
  }

  /**
   * A usage stop holds a turn Claude Code starts itself (a /loop, a wake-up, a cron, a finished background task) at
   * its first tool call, as pause does; a turn that began before the stop was reached finishes (review 1 of #278).
   */
  private async whileHeld(): Promise<void> {
    for (;;) {
      if (this.stopping) return;
      const hold = this.gate.usageHold?.(this.id);
      // No known start: the turn began after the last result, so after the stop.
      if (!hold || (this.turnStartedAt ?? Date.now()) < (hold.since ?? 0)) return;
      this.noteHeld(hold);
      const waiting = new Promise<void>((resolve) => this.heldWaiters.push(resolve));
      // Its place under the working limit is free now: let the line move.
      this.gate.freed?.();
      await waiting;
    }
  }

  /** A tool call waits for a usage stop to lift: the session doesn't count as working meanwhile. */
  get heldAtToolCall(): boolean {
    return this.heldWaiters.length > 0;
  }

  /** A stop on this session's account no longer holds: held tool calls go on, then what waited is delivered. */
  releaseHeld(): void {
    for (const w of this.heldWaiters.splice(0)) w();
    this.deliver();
  }

  /** Simon's Start now: starts the waiting work above the limit, for one turn. */
  startNow(): void {
    this.deliver(true);
  }

  /** Pause or resume by hand (step 6). Pausing lets the running command finish; the next tool call waits. A Codex turn is interrupted (#609). */
  setPaused(paused: boolean, by: string): void {
    const info = this.store.getSession(this.id);
    if (!info || info.paused === paused) return;
    this.update({ paused });
    this.record('event', { text: `${paused ? 'Paused' : 'Resumed'} by ${by}.` });
    if (paused && !this.can.pauseHolds && (this.turnOpen || info.status === 'running' || info.status === 'waiting')) void this.pauseTurn(by);
    if (!paused) {
      for (const w of this.pauseWaiters.splice(0)) w();
      this.deliver();
    }
  }

  /**
   * Pause ends a running Codex turn at once (issue #609, Martin's choice P "b — Interrupt the turn", Ledung question
   * #2587): Codex has no hook that holds a call it runs without asking, so only turn/interrupt stops it. A command
   * already running finishes (seen with Codex 0.175.0), as under a Claude pause; nothing after it runs. The note waits
   * in the inbox, which a paused session doesn't get, so it arrives with Resume and the session picks up from it.
   */
  private async pauseTurn(by: string): Promise<void> {
    if (!this.agent || this.stopping) return;
    this.pausedTurn = true;
    this.quietedReply = null;
    // The prompts open now are the ones the interrupt withdraws (interrupt cancels them before it awaits anything), so
    // those calls never ran; Codex read "may still have finished" as done and skipped one (issue #679).
    const prompts = [...this.pending.values()].map((p) => judgedCall(p.toolName, p.input));
    // Requests not yet answered in the gate (held by a usage stop, in the grants, before their prompt): the ones still
    // unanswered when the interrupt is done Codex drops, so they don't run either (self-check of #679, finding 1).
    // Not one an earlier pause's turn already dropped, still waiting on a usage stop (self-check of #679, round 2).
    const inGate = [...this.gated].filter(([, g]) => !g.signal.aborted);
    let why: string | null = null;
    try {
      if (!(await this.interrupt())) why = 'no running turn was found';
    } catch (e) {
      why = (e as Error).message;
    }
    if (why !== null) {
      // Nothing was interrupted (self-check of #609, finding 1): a turn that ended by itself meanwhile is told to the
      // manager as it would have been, and the pause holds the next approval or Ledung tool call, as before #609.
      this.pausedTurn = false;
      const reply = this.quietedReply;
      this.quietedReply = null;
      if (reply !== null) this.management.onTurnFinished(this.id, reply, pauseReason(this.allBackgroundTasks, this.store.idleFacts(this.id)));
      this.record('event', { text: `The running turn was not interrupted (${why}). Its next command, file change or Ledung tool call waits.` });
      return;
    }
    this.quietedReply = null;
    // Stopped meanwhile (self-check finding 3): no note about a pause that no longer applies.
    if (this.stopping) return;
    const withdrawn = [...prompts, ...inGate.filter(([key]) => !this.gatePassed.has(key)).map(([, g]) => g.call)];
    this.store.addInbox(this.id, 'ledung', pausedTurnNote(by, withdrawn));
    this.deliver();
  }

  private whilePaused(): Promise<void> {
    if (!this.store.getSession(this.id)?.paused || this.stopping) return Promise.resolve();
    return new Promise((resolve) => this.pauseWaiters.push(resolve));
  }

  /** Changes how permission prompts are handled, immediately, even mid-turn. */
  async setPermissionMode(mode: PermissionMode, by: string): Promise<void> {
    if (!this.agent || this.stopping) throw new Error('The session is not running.');
    await this.agent.setPermissionMode(mode);
    this.record('event', { text: `Permission mode set to ${PERMISSION_MODE_LABELS[mode]} by ${by === 'user' ? this.userName : by}.` });
    this.update({ permissionMode: mode });
  }

  /**
   * The PreToolUse hook's grants, after its checks: a merge on the person's answer, their word, Allow once, Allow
   * always, an order, away mode's merge; else the sensitive check. Each returns the hook's answer.
   */
  private async grantChain(toolName: string, toolInput: Record<string, unknown>, toolUseId: string | undefined, input: unknown, fixed = false): Promise<Record<string, unknown>> {
    const shellAt = (input as { cwd?: unknown }).cwd;
    if (toolName === 'Bash' && toolUseId && typeof shellAt === 'string') {
      this.shellFolders.set(toolUseId, shellAt);
      // A prompt or a refusal comes right after its call: the latest few hundred are plenty.
      if (this.shellFolders.size > 300) this.shellFolders.delete(this.shellFolders.keys().next().value!);
    }
    // A subagent's call: every grant on the person's word below is the session's own (issues #146, #150).
    const agentId = (input as { agent_id?: string }).agent_id;
    const merge = await this.mergeOnAnswer(toolName, toolInput, toolUseId, agentId, fixed);
    if (merge) return merge;
    const named = this.settingsOnWord(toolName, toolInput, toolUseId, agentId);
    if (named) return named;
    const once = this.onceOnTap(toolName, toolInput, toolUseId, agentId);
    if (once) return once;
    const always = this.alwaysOnRule(toolName, toolInput, toolUseId);
    if (always) return always;
    const ordered = await this.onOrder(toolName, toolInput, toolUseId, agentId, fixed);
    if (ordered) return ordered;
    // Not for Codex (#604): the hook pins what it allows, which Codex can't run. A Codex manager's merge is decided on the
    // prompt's path instead (awayPermission, #606), which has no classifier to get ahead of.
    const awayMerge = fixed ? null : await this.awayMergeHook(toolName, toolInput, toolUseId, agentId);
    if (awayMerge) return awayMerge;
    return sensitiveHookOutput(toolName, toolInput, this.sensitiveRules, this.alwaysAsked, this.matchOptions);
  }

  // --- Other trackers (issue #513 part 3) ----------------------------------------------------------------------

  /** A write tool of another server, by full name; the list is asked again for a tool it didn't name, at most every 30 s. */
  private async trackerWrite(toolName: string): Promise<WriteTool | null> {
    const known = this.trackerWrites.get(toolName);
    const claude = this.claude;
    if (known || this.trackerListed.has(toolName) || !claude || Date.now() - this.trackerListedAt < 30_000) return known ?? null;
    this.trackerListedAt = Date.now();
    const list = await mcpServerList(claude.query, 5000) as ListedServer[];
    this.trackerWrites = writeToolsOf(list, [LEDUNG_SERVER]);
    this.trackerListed = new Set(list.flatMap((sv) => (Array.isArray(sv?.tools) ? sv.tools as { name?: unknown }[] : [])
      .map((t) => `mcp__${String(sv.name).replace(/[^a-zA-Z0-9_-]/g, '_')}__${String(t?.name)}`)));
    return this.trackerWrites.get(toolName) ?? null;
  }

  /**
   * Another server's write tool passing (design, "Other trackers"): noted for recording while the project records,
   * and its chosen field signed with the other-trackers text. The tool's first call with that text set is asked
   * about afterwards, in the project's settings, and goes through unsigned (open choice 1a). The signed input, or
   * null. Any failure: null, and the call goes as it was.
   */
  private async trackerStep(toolName: string, input: Record<string, unknown>, toolUseId: string | undefined): Promise<{ input: Record<string, unknown>; field: string } | null> {
    if (!this.signature || !toolUseId || !toolName.startsWith('mcp__') || toolName.startsWith(`mcp__${LEDUNG_SERVER}__`)) return null;
    try {
      const write = await this.trackerWrite(toolName);
      if (!write) return null;
      const launch = await this.signature();
      const project = this.store.getSession(this.id)!.project;
      const record = launch.record !== false;
      const text = trackerText(launch, this.signatureModel ?? modelDisplayName(this.model ?? this.defaultModel));
      const run = launch.values.run || null;
      let field: string | null = null;
      let signedBody: string | null = null;
      // Nothing is asked or signed with the text empty or Off; the tool needs a string field to sign.
      const fields = stringFields(input);
      if (text && fields.length) {
        const known = this.store.trackerTool(project, toolName);
        if (!known?.answered) {
          if (this.store.noteTrackerTool(project, toolName, write.label, fields)) this.trackerAsked?.(project);
        } else if (known.field && typeof input[known.field] === 'string') field = known.field;
      }
      const target = targetOf(input, field);
      const hash = field ? bodyHash(input[field] as string) : null;
      if (field && hash && !this.store.trackerRepeat(project, toolName, target, hash, Date.now() - 24 * 3600 * 1000)) {
        signedBody = signTrackerBody(input[field] as string, text, run, write.marker);
      }
      if (!record && !signedBody) return null;
      if (this.trackerCalls.size > 300) this.trackerCalls.delete(this.trackerCalls.keys().next().value!);
      this.trackerCalls.set(toolUseId, { project, sessionId: this.id, run, server: write.server, tool: toolName, target, signed: !!signedBody, bodyHash: hash, listed: record });
      return signedBody && field ? { input: { ...input, [field]: signedBody }, field } : null;
    } catch (e) {
      console.error(`Tracker signature for session ${this.id}: ${(e as Error).message}`);
      return null;
    }
  }

  /** A tracker write ran (or failed: it may still have reached the site): recorded, with any link in its result. */
  private trackerRan(toolUseId: string | undefined, ok: boolean, response: unknown): void {
    const call = toolUseId ? this.trackerCalls.get(toolUseId) : undefined;
    if (!call) return;
    this.trackerCalls.delete(toolUseId!);
    try {
      this.store.addTrackerPost({ ...call, url: ok ? urlIn(response) : null, ok });
    } catch (e) {
      console.error(`Tracker post of session ${this.id} not recorded: ${(e as Error).message}`);
    }
  }

  /**
   * Claude Code's `attribution` for this session from its project's signature (issue #513), and the stand-in gh's
   * file (part 2), {model} filled with the model it runs: Claude Code's init names it; before that, the one asked
   * for. undefined: no signature here (chats, the Helper), or it couldn't be read, and Claude Code's own lines stay.
   */
  private async signatureNow(): Promise<{ attribution: false | { commit: string; pr: string }; standIn: Omit<StandInSession, 'real'> } | undefined> {
    if (!this.signature) return undefined;
    try {
      const launch = await this.signature();
      const ran = this.store.getSession(this.id)?.model ?? undefined;
      const name = modelDisplayName(this.agent ? ran ?? this.model : this.model ?? this.defaultModel ?? ran);
      const setting = attributionSetting(launch, name);
      this.signatureModel = name;
      const standIn = { texts: standInTexts(launch, name), record: launch.record !== false, run: launch.values.run || null };
      return { attribution: setting, standIn };
    } catch (e) {
      console.error(`Signature for session ${this.id}: ${(e as Error).message}`);
      return undefined;
    }
  }

  /**
   * The environment with the stand-in gh first on PATH (issue #513 part 2): local sessions of a project (not chats,
   * the Helper, containers, or Level B's sandbox, whose reach to a temp folder isn't Ledung's to assume). Left out
   * when the project neither records nor signs on GitHub, or there is no real gh; a failure to write it, too: the
   * session then simply has the real gh.
   */
  private withGhStandIn(env: Record<string, string>, standIn: Omit<StandInSession, 'real'> | undefined): Record<string, string> {
    this.ghStandIn = false;
    if (!standIn || this.airgap || this.store.getSession(this.id)!.runner !== 'local') return env;
    const t = standIn.texts;
    if (!standIn.record && !t.newIssue && !t.issueComment && !t.prComment) return env;
    try {
      const dir = installStandIn({ dataDir: userDataDir(), sessionId: this.id, env, session: standIn });
      if (!dir) return env;
      this.ghStandIn = true;
      return withStandIn(env, dir);
    } catch (e) {
      console.error(`Stand-in gh for session ${this.id} not written: ${(e as Error).message}`);
      return env;
    }
  }

  /**
   * The signature again, into the running Claude Code (issue #513): its project's texts changed, or {model} did.
   * applyFlagSettings merges top-level keys, so only `attribution` changes (sdk.d.ts); checked live 2026-11-27.
   */
  async refreshSignature(): Promise<void> {
    if (!this.claude || !this.signature || this.stopping) return;
    const signed = await this.signatureNow();
    if (signed === undefined || !this.claude) return;
    // The stand-in gh reads its file at each call: the new texts apply from the next one.
    if (this.ghStandIn) {
      try {
        updateStandIn(userDataDir(), this.id, signed.standIn);
      } catch (e) {
        console.error(`Stand-in gh for session ${this.id} not updated: ${(e as Error).message}`);
      }
    }
    try {
      await this.claude.query.applyFlagSettings({ attribution: signed.attribution });
    } catch (e) {
      console.error(`Signature for session ${this.id} not updated: ${(e as Error).message}`);
    }
  }

  /**
   * Changes the model from its next reply on (the sidebar menu's Change model), as Claude Code's /model does: the
   * SDK's setModel, a control request like setPermissionMode. null: the project's default again, which is named
   * outright, since setModel(undefined) would give Claude Code's own default instead.
   */
  async setModel(model: string | null, by: string): Promise<void> {
    if (this.stopping) throw new Error('The session is stopping.');
    const fileModel = typeof this.fileSettings?.model === 'string' ? this.fileSettings.model : undefined;
    // A Codex session's default is Codex's own (codexStart): the project's default is a Claude Code name.
    const named = this.provider === 'codex' ? codexModel(model) ?? this.codex?.settings().model
      : isDefaultAgent(this.provider) ? model ?? fileModel ?? this.defaultModel : model ?? undefined;
    // Still starting, Claude Code isn't there yet: it starts with this.model (claudeOptions). And a default that only
    // the project's own Claude settings name can't be given by name, so it waits for the resume, which reads them.
    const now = !!this.agent && named !== undefined;
    if (now) await this.agent!.setModel(named);
    // Codex sends no new init for it: the model it now runs is noted here, for its usage and efforts (issue #580,
    // self-check round 2).
    if (now && !isDefaultAgent(this.provider)) this.update({ model: named });
    this.model = model ?? undefined;
    const when = now || !this.agent ? 'it applies from the next reply' : 'it applies when the session is resumed';
    this.record('event', { text: `Model set to ${model ?? "the project's default"} by ${by === 'user' ? this.userName : by}; ${when}.` });
    // Kept for a resume, as start_session's model is.
    this.store.updateSession(this.id, { requestedModel: model });
    this.publish({ type: 'session', session: this.info });
  }

  /**
   * The effort Claude Code is asked for (issue #202): the session's own, else the project's default. As with the
   * model, Claude Code's own option beats the settings file's effortLevel, so the default is left out when the
   * profile's file names one.
   */
  private askedEffort(): EffortLevel | undefined {
    return this.effort ?? (this.fileSettings?.effortLevel === undefined ? this.defaultEffort : undefined);
  }

  /**
   * What Claude Code says of the effort a turn really runs with, on its tool calls' hook and at the end of each turn
   * (so a turn with no tool call reports too): the level after its own step down for the model, or nothing for a
   * model without effort levels. Claude Code doesn't refuse a level a model lacks, so this is where the session says
   * which it got: on its info, and in its history when one was asked for, once per launch or change and again only
   * if the level it reports changes (a change made mid-turn may first report the turn's old level; Minor 2). A
   * subagent's call says the subagent's effort, not the session's.
   */
  private noteEffort(input: { agent_id?: string; effort?: { level?: unknown } }, at: 'tool' | 'turn' = 'tool'): void {
    if (input.agent_id) return;
    const got = effortLevel(input.effort?.level);
    // A turn's end that names no level is not taken as "none": only a tool call's word clears a level already known.
    if (at === 'turn' && !got) return;
    if (got !== (this.store.getSession(this.id)?.effort ?? null)) this.update({ effort: got });
    const asked = this.askedEffort();
    if (!asked || this.effortSaid === got) return;
    this.effortSaid = got;
    // Reattached, the profile's settings file was not read again: with one, what was asked can't be told for sure
    // here, so only the level is said (Minor 4).
    const sure = !(this.attachTo && this.profile?.settingsFile);
    this.record('event', {
      text: got && (got === asked || !sure) ? `Effort: runs with ${got}.`
        : got ? `Effort: asked for ${asked}; Claude Code runs this model with ${got}.`
          : `Effort: asked for ${asked}; Claude Code reports no effort level for this model: it has none, or this Claude Code doesn't say which it runs with.`,
    });
  }

  /**
   * Changes the effort (the sidebar menu's Effort, issue #202), as Claude Code's /effort does: the SDK's flag
   * settings, which Claude Code takes from its next request. null: the project's default again, named outright
   * as the model's is, since clearing the flag would give the model's own default instead.
   */
  async setEffort(effort: EffortLevel | null, by: string): Promise<void> {
    if (this.stopping) throw new Error('The session is stopping.');
    // A Codex session's default is Codex's own, and a level Codex lacks (max) is not sent: a turn/start Codex refuses
    // would end the session (self-check finding 3).
    const named = this.provider === 'codex' ? (effort && CODEX_EFFORTS.has(effort) ? effort : undefined)
      : isDefaultAgent(this.provider) ? effort ?? effortLevel(this.fileSettings?.effortLevel) ?? this.defaultEffort : effort ?? undefined;
    // Still starting: it starts with this.effort (claudeOptions). A default nothing names waits for the resume.
    const now = !!this.agent && named !== undefined;
    if (now) await this.agent!.setEffort(named);
    this.effort = effort ?? undefined;
    this.effortSaid = undefined;
    const when = now || !this.agent ? 'it applies from the next reply' : 'it applies when the session is resumed';
    this.record('event', { text: `Effort set to ${effort ?? "the project's default"} by ${by === 'user' ? this.userName : by}; ${when}.` });
    // Kept for a resume, as start_session's effort is.
    this.store.updateSession(this.id, { requestedEffort: effort });
    this.publish({ type: 'session', session: this.info });
  }

  /** false: the agent found no running turn (issue #609). */
  async interrupt(): Promise<boolean> {
    if (!this.agent) return false;
    // Someone stopped the first turn: its message is not given again (issue #826).
    this.watchFirst(null);
    for (const id of [...this.pending.keys()]) this.finishPermission(id, 'cancelled', 'ledung', 'Interrupted.');
    const sent = await this.agent.interrupt();
    this.record('event', { text: sent === false ? 'Interrupted: no running turn was found.' : 'Interrupted.' });
    return sent !== false;
  }

  /** Its MCP servers and their status, from Claude Code (issue #118), or from Codex (issue #610). */
  async mcpServers(): Promise<McpServerInfo[]> {
    if (!this.agent || this.stopping) throw new McpError('The session is not running.');
    if (this.agent instanceof CodexConnection) return this.codexMcp(() => (this.agent as CodexConnection).mcpServers());
    if (!this.claude) throw new McpError('This session\'s agent does not list its MCP servers.');
    return mcpServers(this.claude.query, OWN_SERVERS);
  }

  /** A Codex call about its MCP servers, its error in the words the page and a manager get. */
  private async codexMcp<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e) {
      throw new McpError(`Codex could not say: ${(e as Error).message}`);
    }
  }

  /**
   * A Codex session's reconnect (issue #610): only a server it has, then Codex reloads them all, which start again at
   * its next turn (config/mcpServer/reload takes no name). Each tool still asks after it: checked with a real Codex.
   */
  private async reconnectCodexMcp(conn: CodexConnection, name: string, by: string): Promise<McpServerInfo[]> {
    const before = await this.codexMcp(() => conn.mcpServers());
    if (!before.some((s) => s.name === name)) throw new McpError(`This session has no MCP server named "${name}". Its servers: ${before.map((s) => s.name).join(', ') || 'none'}.`);
    await this.codexMcp(() => conn.reloadMcpServers());
    this.record('event', { text: `MCP servers reloaded by ${by === 'user' ? this.userName : by}, for "${name}". ${CODEX_RELOAD_NOTE}` });
    return this.codexMcp(() => conn.mcpServers());
  }

  /** Restarts one of its MCP servers in the running Claude Code; the conversation stays (issue #118). */
  async reconnectMcp(name: string, by: string): Promise<McpServerInfo[]> {
    if (!this.agent || this.stopping) throw new McpError('The session is not running.');
    if (this.agent instanceof CodexConnection) return this.reconnectCodexMcp(this.agent, name, by);
    if (!this.claude) throw new McpError('This session\'s agent does not list its MCP servers.');
    const after = await reconnectMcp(this.claude.query, name, OWN_SERVERS);
    const now = after.find((s) => s.name === name);
    this.record('event', { text: `MCP server "${name}" reconnected by ${by === 'user' ? this.userName : by}${now ? `: ${now.status}` : ''}.` });
    return after;
  }

  /** Background subagents and commands under way, not ambient ones (a pass lasts while any runs, resource limits round 2). */
  get backgroundCount(): number {
    return this.backgroundTasks;
  }

  /** What the idle check needs to know about this session now. */
  idleState(): IdleState | null {
    const info = this.store.getSession(this.id);
    if (!info || !this.agent || this.stopping || this.detaching) return null;
    return {
      info, turnOpen: this.turnOpen, pendingPermissions: this.pending.size,
      openQuestions: this.store.openQuestionCount(this.id),
      // A quiet note waits for its next wake-up by design, so it doesn't count (code review of #524, Important 1).
      waitingDeliveries: waitingDeliveries(this.store, this.id),
      backgroundTasks: this.allBackgroundTasks, facts: this.store.idleFacts(this.id), lastActivity: this.lastActivity,
      reservation: this.gate.passWaits?.(this.id) ?? null,
      shellRunning: this.shellRun !== null,
    };
  }

  /**
   * Ends the session: the host stops Claude Code and everything it started. `quiet`: the manager is
   * told without being woken (an idle stop). `restart`: it is resumed straight after, so it isn't told at all.
   * `endsWork`: a stop that ends its work (by the person, a manager or a removed project), so its open refusal
   * questions close as no longer needed (issue #548). Any other stop keeps them, as a resumed session still waits for
   * their answers: Ledung closed or restarted, an idle stop (review of PR #549, finding 1).
   */
  async stop(reason = 'Stopped.', opts: { quiet?: boolean; restart?: boolean; endsWork?: boolean } = {}): Promise<void> {
    if (this.stopping || this.detaching || !this.agent) return;
    this.stopping = true;
    this.restarting = !!opts.restart;
    this.pullRequests?.forget(this.id);
    if (this.clearTimer) clearTimeout(this.clearTimer);
    if (this.store.getSession(this.id)?.clearDue != null) this.update({ clearDue: null, clearKind: null });
    for (const w of [...this.pauseWaiters.splice(0), ...this.heldWaiters.splice(0)]) w();
    await this.stopShell('stopped');
    this.endTurn();
    this.update({ status: 'stopping' });
    this.endPermissions('The session is stopping.');
    if (this.remote && this.claude) await this.remote.disable(this.claude.query);
    const connection = this.connection;
    if (connection && connection.exitCode === null) {
      const exited = new Promise<void>((resolve) => connection.once('exit', () => resolve()));
      connection.stop();
      // The host closes Claude Code's input, waits for it, then ends anything left over.
      await Promise.race([exited, new Promise((r) => setTimeout(r, 20000))]);
    }
    this.input.close();
    this.agent.close();
    await Promise.race([this.finished, new Promise((r) => setTimeout(r, 3000))]);
    await this.acpEnding;
    // On Windows a folder a program runs in can't be removed or renamed, and this git runs in the session's (issue #896).
    if (this.branchReads.size) await Promise.race([Promise.allSettled(this.branchReads), new Promise((r) => setTimeout(r, 5000))]);
    this.branchReadsOver = true;
    this.endCompact({ kind: 'ended' });
    // After Claude Code is gone: a result that could still come has had its chance.
    this.orderRunsLost();
    await this.secretsEnded();
    this.record('event', { text: reason });
    this.backgroundTasks = 0;
    this.update({ status: 'ended', endedAt: Date.now(), endReason: reason });
    // Its refused calls are no longer needed (issue #548) only when its work ends; a resumed session waits for them.
    if (opts.endsWork && !opts.restart) this.closeRefusals('No longer needed: the session was stopped.');
    // Stopped only to start again with new settings (issue #109): nothing for its manager.
    if (!opts.restart) this.management.onEnded(this.id, reason, opts.quiet);
  }

  /** Its Claude Code ended: the secrets' plain-text files go, and its "once" secrets with them (issue #468). */
  private async secretsEnded(): Promise<void> {
    await this.secrets?.ended().catch((e) => console.error(`Secrets of ${this.id}: ${(e as Error).message}`));
  }

  /** Its secrets changed (issue #468): the running Claude Code's next command has them. */
  async secretsChanged(): Promise<void> {
    if (!this.secrets) return;
    const r = await this.secrets.check(true);
    if (r.changed && r.problem) this.secretsProblemSaid(r.problem);
  }

  /** Tool use ids whose result carries the note that the session's secrets didn't reach the command (issue #337). */
  private readonly secretsNoteDue = new Set<string>();

  /**
   * Before a shell command: its secrets' files there, written again if they went (issue #337). One that can't be
   * written is said on the session once, and the command's result tells Claude why its variables are empty.
   */
  private async secretsBeforeCommand(toolUseId: string | undefined): Promise<void> {
    if (!this.secrets || this.stopping) return;
    const r = await this.secrets.check();
    if (r.changed) {
      if (r.problem) this.secretsProblemSaid(r.problem);
      this.publish({ type: 'secrets', sessionId: this.id, secrets: this.secretList() });
    }
    if (r.problem && toolUseId) this.secretsNoteDue.add(toolUseId);
  }

  private secretsNote(toolUseId: string | undefined): string | undefined {
    if (!toolUseId || !this.secretsNoteDue.delete(toolUseId)) return undefined;
    return `Ledung could not write this session's locked secrets for its commands, so their variables may be empty in this command. Don't keep trying commands that need them: tell ${this.userName} to restart the session.`;
  }

  /** The notice on the session, in its chat. */
  private secretsProblemSaid(problem: string): void {
    this.record('event', { text: problem });
  }

  /** The secrets this session may use, for the page: never a value. */
  secretList(): SecretInfo[] {
    const status = this.store.getSession(this.id)?.status;
    return this.secrets?.list(!!this.agent && !this.stopping && status !== 'ended') ?? [];
  }

  /** Lets go of the session without stopping it, for a Ledung restart. The host keeps it running. */
  detach(): void {
    if (this.stopping || this.detaching) return;
    this.detaching = true;
    this.pullRequests?.forget(this.id);
    if (this.clearTimer) clearTimeout(this.clearTimer);
    this.connection?.kill();
    this.input.close();
    this.agent?.close();
    this.closeAcpTools(false);
  }
}

/** A Ledung tool that runs without a prompt: any but the project tools, and those too when not always asked. */
export function unaskedTool(toolName: string, alwaysAsked: readonly string[]): boolean {
  return LEDUNG_TOOLS.includes(toolName) || (USER_APPROVED_TOOLS.includes(toolName) && !alwaysAsked.includes(toolName));
}
