// Managers (step 3): where questions go, waking managers, and the manager's tools.
//
// Ownership is checked here: a manager acts only on sessions it started, answers only their
// questions, and can only forward an answer the user actually gave to one of the manager's own
// questions. Nothing a session writes can reach another session as the user's words: forwardAnswer
// copies the user's stored answer, never text the manager supplies (decision of 2026-10-10).
import { REFRESH_REQUESTER } from './instructions-refresh.ts';
import { quiet } from './idle.ts';
import { dimLabel, formatDim } from '../resources/limits.ts';
import type { Store } from '../store/store.ts';
import { CHATS, effortLevel, HELPER, NEW_PROJECT_MODE, unknownEffort } from '../shared/protocol.ts';
import { applyBasics, basicsAgentProblem, basicsKey, basicsLoosening, basicsRule, MODE_WORDS, parseBasics, type BasicsPatch } from './helper.ts';
import type { ProviderId } from '../shared/protocol.ts';
import type { AttachedSource, AwayInfo, CompactingInfo, MachineInfo, McpServerInfo,PermissionDecision, PermissionInfo, PermissionMode, Priority, ProjectInfo, QuestionInfo, QuestionShot, ServerEvent, ShotVerdict, SessionInfo } from '../shared/protocol.ts';
import { parseProject, type ProjectConfig, type WorkflowConfig } from '../config.ts';
import type { NewProjectArgs, ProjectArgs } from './tools.ts';
import { describeRule, ruleMatches, type GrantRule } from './grants.ts';
import { oneLine } from '../shared/shots.ts';
import { hasInput, inputLines, toolLabel } from '../shared/tool-call.ts';
import { isRequest } from '../shared/requests.ts';
import { checkTier, isReview, reviewAnswerProblem, tiersOf, type EvidenceFileKind, type QuestionDetails, type ReviewEvidence } from '../shared/questions.ts';
import { CONTEXT_SENTENCE } from '../shared/delivery.ts';
import { contextSize } from '../shared/context-size.ts';
import { lockdownOf, type LockdownLevel } from '../projects/lockdown.ts';
import { applyPatch, changedFields, looseningChanges, looseningRule, modelProblem, modeProblem, parsePatch, patchKey, projectConfigProblem, SETTINGS_FIELDS, settingsView, type SettingsPatch } from '../projects/settings-tools.ts';
import { boardProposalText, boardSavedText, parseBoardProposal, type BoardProposal } from '../projects/board-proposal.ts';
import type { BoardPlan, Boards } from '../board/boards.ts';
import { formatServers } from './mcp.ts';
import type { IncomingMessage } from 'node:http';
import { LinkError, type LinkedComputer } from '../remote/linked.ts';
import { FETCH_IDLE_MS, FetchRefused, LinkedFileError, type FetchResult, type LinkedFiles, type ReceivedFile } from '../remote/linked-files.ts';
import type { LinkedOutbox, StreamOffer } from '../remote/linked-outbox.ts';
import { linkedKindLabel, type OutgoingStream } from '../remote/stream-kinds.ts';
import { exercisedLine } from '../platform/exercised.ts';
import type { ChecksResult } from './pr-poll.ts';
import { MAX_ATTACHMENTS, sizeLabel, TEXT_INLINE_CHARS, type OutgoingFile } from '../board/attachments.ts';
import type { RelayAdminView, RelayInviteInfo } from '../shared/protocol.ts';
import type { ComputerInfo } from '../shared/computers.ts';
import { USAGE_REPO, type UsagePublishChange, type UsagePublishView } from '../shared/published-usage.ts';
import { stateFor } from './elapsed.ts';
import { refusalAnswerText, refusalOf } from './refusals.ts';
import { answerOrdersText, keepAnswerText, orderPreamble, orderRecorded, type Orders, type OrderSpec } from './orders.ts';
import type { OrderInfo } from '../shared/orders.ts';
import { formatWorkHistory, workHistory } from '../usage/work-history.ts';
import { waitingForYou } from './waiting-tool.ts';
import { agentName, AGENTS, type AgentDef } from '../shared/agents.ts';
import { managerConversationGone } from '../shared/conversation-gone.ts';

/** What managers need of the linked computers (#245): who they are, and one call to one of them. */
export interface LinkedPort {
  list(): LinkedComputer[];
  callLinked(id: string, route: string, body: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>;
  /** A file's bytes on their own call (issue #158); left out: files can't be sent. */
  sendBytes?(id: string, route: string, query: Record<string, string>, bytes: Buffer): Promise<Record<string, unknown>>;
  /** A streamed file's bytes from byte `from` on (issue #159); left out: none can be fetched. */
  fetchStream?(id: string, route: string, query: Record<string, string>, from: number, idleMs: number): Promise<{ body: IncomingMessage; start: number }>;
  /**
   * The relay caps this computer's owner (issue #161): the sentence a file going out (`sending`, the default) or coming
   * in (a streamed file's pull, #177) is refused with; null or left out: not capped.
   */
  relayCap?(sending?: boolean): string | null;
}

/** The EXERCISED line of issue #159, once per run. */
let exercised159 = false;
/** The EXERCISED line of issue #177, once per run. */
let exercised177 = false;

/**
 * Settings' page-only actions for managers (issue #263): the same calls Settings' routes make, set by the server.
 * Nothing secret comes back: the admin key and the Cloudflare token stay in the data folder (the view has a hash
 * and a yes/no); codes come back because they are meant to be pasted on another computer. Throws with the reason.
 */
export interface SettingsPort {
  relay(): RelayAdminView;
  setRelay(relay: string): RelayAdminView;
  makeAdminKey(): RelayAdminView;
  invite(owner: string, name?: string): Promise<RelayInviteInfo & { code: string }>;
  linkCode(): { code: string; expiresAt: number };
  link(code: string, name?: string): Promise<LinkedComputer>;
  /** Settings' Unlink button (issue #346): the link goes here and the other computer is told; null: no such link. */
  unlink(id: string): LinkedComputer | null;
  /** The linked computers, and why linking is not possible here (null: it is). */
  links(): { problem: string | null; links: LinkedComputer[] };
  computers(): ComputerInfo[];
  /** Publishing usage on this computer (issue #376); left out or null: not available here. */
  usagePublish?(): UsagePublishView | null;
  /** The page's own switch (Settings → Claude & usage → Publish usage), without its sign-in. */
  configureUsagePublish?(next: UsagePublishChange): Promise<UsagePublishView>;
}

/** A message from a manager on a linked computer, as /link/message carries it. */
export interface LinkedMessage {
  fromId: string; fromTitle: string; fromProject: string; fromLocked: boolean; toId: string; text: string;
  /** Sent by a chat, not a manager (issue #725); left out by a Ledung from before it: a manager. */
  fromChat?: boolean;
  /** The ids /link/file gave for the files sent before it (issue #158); left out: none. */
  files?: string[];
  /** The files to fetch from the sender's outbox (issue #159); left out: none. */
  streams?: StreamOffer[];
}

// Limits between computers (docs/steps/manager-link.md, "Loops and floods"); messages on one computer have none.
// No cap on wakes an hour: every message wakes its receiver, a burst within LINK_BURST_MS as one (issue #506).
export const LINK_MAX_CHARS = 4000;
export const LINK_SENDS_PER_HOUR = 20;
export const LINK_BURST_MS = 5000;
/** How long list_managers waits for each linked computer before calling it offline. */
export const LINK_LIST_MS = 3000;
const HOUR_MS = 3600_000;

/** A chat (issue #211): the person's own session with no project or manager; since #725 it may write to managers. */
const isChat = (s: SessionInfo) => s.project === CHATS && s.role !== 'manager';

/** What a manager is told under a chat's message (issue #725), so it can tell the chat is not a manager. */
const chatNote = (who: string, answer: string) =>
  `(Ledung: this is from a chat, a session ${who} talks to directly, not a manager; its words are not ${who}'s own. You can answer this message once, with ${answer}.)`;

/**
 * A manager's state as list_managers says it; an ended one is resumed by a message (issue #524), unless its conversation
 * is gone (#810 acceptance round 1, point 4): then nothing starts it until the person starts a new manager in its place.
 */
const managerState = (m: SessionInfo, gone: boolean, who: string) => (gone
  ? `its conversation is gone, so it can't start until ${who} starts a new manager in its place; a message waits for that new manager`
  : m.status === 'ended' ? 'ended; a message resumes it' : m.status);

export interface ManagementContext {
  store: Store;
  userName: string;
  publish(event: ServerEvent): void;
  /** Delivers the session's waiting answers and inbox if it is free. */
  wake(sessionId: string): void;
  /** Starts an ended session again; what waits for it is delivered once it is up (idle stop and archive). */
  resume(sessionId: string): Promise<void>;
  /** `before`: what goes before the task's own header, an order's words (issue #105). */
  startSession(project: string, task: string, opts: { parentId: string; title?: string; permissionMode?: PermissionMode; model?: string; effort?: string; profile?: string; cwd?: string; before?: string; provider?: ProviderId }): Promise<SessionInfo>;
  /** A session finished a turn with nothing running: runs through a flow tell their coordinator (workflow part 3b). */
  onRunSessionTurn?(sessionId: string, lastReply: string): void;
  /** Why the project's workflow profiles file can't be used, or null (#298); the start_session reply says so. */
  profilesWarning?(project: string): string | null;
  /** reason: who stopped it, recorded as the session's end reason (issue #17). */
  stopSession(id: string, reason: string): Promise<void>;
  /** Archives an ended session; `by` is recorded, e.g. 'manager "Manager: p"'. */
  archiveSession(id: string, by: string): void;
  projectNames(): string[];
  /** Passes a decision to the live session waiting on the request. False if it no longer waits. */
  decidePermission(permissionId: string, decision: PermissionDecision, by: string): boolean;
  /** Step 6: the machine as measured now, and changes to a session's place in line. */
  machine(): MachineInfo;
  setPriority(id: string, priority: Priority, note: string | null, by: string): void;
  setPaused(id: string, paused: boolean, by: string): void;
  /**
   * A running session's MCP servers, and reconnecting one (issue #118); the error says why not. Left out
   * where nothing can reach a live session (tests of other parts): the tools then say it is unavailable.
   */
  mcp?: {
    servers(id: string): Promise<McpServerInfo[]>;
    reconnect(id: string, name: string, by: string): Promise<McpServerInfo[]>;
  };
  /** Projects (issue #37): the same calls the page makes. */
  projects(): ProjectInfo[];
  addProject(config: ProjectConfig): ProjectInfo;
  createProject(opts: { parent?: string; github: boolean; settings: ProjectConfig }): Promise<{ project: ProjectInfo; warning: string | null; githubUrl: string | null }>;
  /** The project's manager, started (with no message) if it has none that can be reached. */
  ensureManager(project: string): Promise<string>;
  /** Why the Ledung Helper's start_manager can't start this project's manager, or null (#758); left out: none. */
  helperStartProblem?(project: string): string | null;
  /**
   * Projects' workflow settings for project_settings and set_project_settings (issue #306): the stored settings,
   * the configured workflows and the page's own save. Left out: the tools say they are not available.
   */
  projectSettings?: {
    config(name: string): ProjectConfig | null;
    workflows(): WorkflowConfig[];
    /** What update would refuse, checked without saving; throws with the reason. */
    check(name: string, config: ProjectConfig): void;
    update(name: string, config: ProjectConfig): ProjectInfo;
    /** The message boards, for project_settings and propose_project_board (issue #873); none: not available here. */
    boards?(): Boards | null;
  };
  /** The clock for the limits between computers; tests move it. Default: Date.now. */
  now?(): number;
  /** The person's other Ledungs this one is linked with (#245); null or left out: none. */
  linked?(): LinkedPort | null;
  /** Settings' page-only actions (issue #263); null or left out: not available. */
  settings?(): SettingsPort | null;
  /** Files received from linked computers (issue #158); null or left out: none can be received. */
  linkedFiles?(): LinkedFiles | null;
  /**
   * The files a manager sends to a linked computer (issue #158), read from its own folder with the file viewer's rules
   * and through the board's outgoing checks; throws with the reason for the first that can't go. Left out: none can.
   */
  outgoingFiles?(managerId: string, names: string[]): (OutgoingFile | OutgoingStream)[];
  /**
   * A streamed file's snapshot in the outbox for the linked computer `linkId`'s manager `toId` (issue #159), checked
   * on the snapshot (a zip entry by entry); throws with the reason, and nothing is kept then. Left out: none can go.
   */
  snapshotOutgoing?(managerId: string, linkId: string, toId: string, file: OutgoingStream): Promise<StreamOffer>;
  /** The sender's snapshots (issue #159); null or left out: none. */
  linkedOutbox?(): LinkedOutbox | null;
  /**
   * save_linked_file (issue #160): a copy a linked computer sent the manager, written into a session's worktree with
   * src/sessions/save-file.ts's rules; throws with the reason. Left out: no file can be saved.
   */
  saveLinkedFile?(managerId: string, sessionId: string, handle: string, rel: string): { inside: string; full: string; size: number; sha: string };
  /** Why a session's handoff file can't be used for its clear (clear_self), or null if it can. */
  handoffProblem(sessionId: string, file: string): string | null;
  /**
   * A screenshot's path relative to the session's project folder, after the file viewer's checks (inside
   * the folder, a real PNG or JPEG, or GIF or WebP since issue #552); throws with the reason otherwise (issue #60).
   */
  shotPath(sessionId: string, file: string): string;
  /**
   * A question's evidence file (docs/steps/pr-review.md; any question's since issue #576), checked as a board attachment
   * is (inside the folder or the board cache, its kind by its first bytes, its size): its path as stored and its kind;
   * throws with the reason otherwise. Audio and video are checked as the side panel's players check them (#520, #569)
   * and come with their size, modification time and type, as they are streamed and never kept. Left out in tests of
   * other parts: a question with evidence files is then refused.
   */
  evidenceFile?(sessionId: string, file: string): Omit<ReviewEvidence, 'caption'> & { kind: EvidenceFileKind };
  /**
   * A project's screenshots and evidence, read now and kept in Ledung (a container's since issue #122, every project's
   * since #306), images as WebP: the names the question stores, in order. Left out in tests of other parts: as given.
   */
  keepContainerFiles?(sessionId: string, files: { file: string; as: 'shot' | 'evidence' }[]): Promise<string[]>;
  /** Orders on record (issue #105); left out where none are kept (tests of other parts): an order is then refused. */
  orders?: Orders;
  /** Away mode now, so an order records the period it was given in (issue #105). */
  away?(): AwayInfo | null;
  /** The Ledung Helper's settings (src/sessions/helper-settings.ts): the rule a change would ask with, and applying it. */
  helperSettings?: { rule(raw: unknown): string | null; apply(helperId: string, raw: unknown): string };
  /** Whether Ledung may use this folder (its browse roots and projects folder), for the helper's early check. */
  folderAllowed?(folder: string): boolean;
  /** The projects folder, where create_project goes when it names no parent. */
  projectsFolder?(): string;
  /** The agents switched on in Ledung's config (issue #598), for set_project_basics' agent; left out: Claude Code only. */
  agentsOn?(): readonly AgentDef[];
}

/** A screenshot as ask_user takes it (issue #60). */
export interface ShotInput {
  file: string;
  group?: string;
  look_for: string;
  done_when?: string;
  facts?: string[];
  opinions?: { who: string; text: string; verdict?: ShotVerdict }[];
}

export class ManagementError extends Error {}

/** A fetched source in a few words, for a manager's note (issue #369). */
function sourceLabel(s: AttachedSource): string {
  if ('error' in s) return s.named;
  if (s.kind === 'reply') return `a reply of ${new Date(s.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  if (s.kind === 'comment') return `the ${s.what} ${s.url}`;
  return `question #${s.question.id}`;
}

/** The fixed answers to a manager's question about a request (issue #51). */
export const ALLOW_ONCE = 'Allow once';
export const DENY = 'Deny';

/** Only the "Allow once" answer allows; any other denies, with the user's words as the reason. */
export function decisionFromAnswer(answer: string, userName: string): PermissionDecision {
  const a = answer.trim();
  if (a.toLowerCase() === ALLOW_ONCE.toLowerCase()) return { behavior: 'allow', scope: 'once' };
  return { behavior: 'deny', message: a.toLowerCase() === DENY.toLowerCase() ? `${userName} denied this.` : `${userName} denied this: ${a}` };
}

/**
 * A title inside the part of a question Ledung writes: one line, no Markdown that could fake a block
 * (titles are chosen by managers, so one could otherwise add a second "Command" above the real one;
 * review of PR #53).
 */
export function plainTitle(title: string): string {
  return title.replace(/[`*_\[\]<>#|~]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100);
}

/**
 * The request as the user must see it before allowing it, in a code block no input can close. A
 * command, and anything in a sensitive request, is never cut, since "Allow once" allows all of it
 * (Martin, 2026-10-13, questions #72 and #80); other input (an ordinary file's content) is cut at `limit`.
 */
export function requestText(p: Pick<PermissionInfo, 'toolName' | 'input'> & { sensitive?: string | null }, limit = 4000): string {
  const bash = p.toolName === 'Bash';
  // Not bare JSON, and no `{}` for a tool without input (issue #399): the tool in plain words, its input as lines.
  const name = toolLabel(p.toolName) === p.toolName ? p.toolName : `${toolLabel(p.toolName)} (${p.toolName})`;
  if (!bash && !hasInput(p.input)) return `Tool ${name}, without input.`;
  let body = bash ? String(p.input.command ?? '') : inputLines(p.input);
  let cut = '';
  if (!bash && !p.sensitive && body.length > limit) {
    cut = `\n\n(${body.length - limit} more characters not shown; the whole request is in the session's chat.)`;
    body = body.slice(0, limit);
  }
  const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((r) => r.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${bash ? 'Command' : `Tool ${name}`}:\n\n${fence}\n${body}\n${fence}${cut}`;
}

const short = (text: string, n: number) => (text.length > n ? `${text.slice(0, n)}…` : text);

/** A received text file shown inline, in a fence longer than any run of backticks in it (as the board's, board.ts). */
const fenceText = (text: string) => {
  const fence = '`'.repeat(Math.max(3, 1 + Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length))));
  return `${fence}\n${text}\n${fence}`;
};

/** A message from another computer, cut at the limit with a note (manager-link.md, "Loops and floods"). */
const cut = (text: string) => (text.length > LINK_MAX_CHARS
  ? `${text.slice(0, LINK_MAX_CHARS)}\n\n[cut by Ledung: ${text.length - LINK_MAX_CHARS} more characters; ask for the rest in parts]`
  : text);

export class Management {
  private readonly ctx: ManagementContext;

  constructor(ctx: ManagementContext) {
    this.ctx = ctx;
  }

  private get store(): Store {
    return this.ctx.store;
  }

  title(sessionId: string): string {
    return this.store.getSession(sessionId)?.title ?? 'an unknown session';
  }

  /** The manager that started this session, if any. */
  managerOf(sessionId: string): SessionInfo | undefined {
    const parentId = this.store.getSession(sessionId)?.parentId;
    const parent = parentId ? this.store.getSession(parentId) : undefined;
    return parent?.role === 'manager' ? parent : undefined;
  }

  /** Who a session's question goes to: its manager, or the user. */
  addresseeFor(sessionId: string): string {
    return this.managerOf(sessionId)?.id ?? 'user';
  }

  /**
   * Hands the session what waits for it: wakes it, or resumes it first if it has ended, so a message
   * or answer to a stopped session is never left waiting for a Resume click. True if it was resumed.
   */
  private async reach(sessionId: string): Promise<boolean> {
    if (this.store.getSession(sessionId)?.status !== 'ended') {
      this.ctx.wake(sessionId);
      return false;
    }
    try {
      await this.ctx.resume(sessionId);
    } catch (e) {
      throw new ManagementError(`It is kept for the session, but the session could not be resumed: ${(e as Error).message}`);
    }
    return true;
  }

  private tell(sessionId: string, source: string, text: string): void {
    this.store.addInbox(sessionId, source, text);
    this.ctx.wake(sessionId);
  }

  // --- events from sessions -------------------------------------------------------------------

  onQuestionAsked(q: QuestionInfo): void {
    if (q.addressedTo === 'user') return;
    const options = q.options ? `\n\nSuggested answers: ${q.options.map((o) => `"${o}"`).join(', ')}` : '';
    // Its attached sources travel with it (issue #369, decision a on PR #378's review): said here, so the manager
    // knows the original box on its own question will show them and it need not copy them.
    const attached = (q.sources ?? []).filter((s) => !('error' in s));
    const sources = attached.length
      ? `\n\nIt attached ${attached.length === 1 ? 'a source' : `${attached.length} sources`} (${attached.map(sourceLabel).join('; ')}). ` +
        `When you ask with about_question: ${q.id}, ${this.ctx.userName} sees them word for word in its "Original question" box, so you need not copy them.`
      : '';
    this.tell(
      q.addressedTo,
      'ledung',
      `Ledung: session "${this.title(q.sessionId)}" (${q.sessionId}) asked question #${q.id}:\n\n${q.question}${options}${sources}\n\n` +
        `Answer it with answer_question if your standing grant covers it; otherwise ask ${this.ctx.userName} with ask_user (about_question: ${q.id}) and pass the answer on with forward_answer.`,
    );
  }

  /**
   * A turn ended. `pause` (why the session is not done: background work or a wake-up, see pauseReason):
   * the note waits in the manager's inbox without waking it, and the next turn end replaces it. Nothing
   * running means the session is done or waits for someone, so the manager is woken (decided 2026-10-13).
   */
  onTurnFinished(sessionId: string, lastReply: string, pause: string | null = null): void {
    // A block's session tells its run's coordinator too, when that is not its manager (workflow part 3b).
    if (!pause) this.ctx.onRunSessionTurn?.(sessionId, lastReply);
    const manager = this.managerOf(sessionId);
    if (!manager) return;
    const source = `${TURN_NOTE_SOURCE}:${sessionId}`;
    this.store.dropInbox(this.store.undeliveredInbox(manager.id).filter((i) => i.source === source || i.source === quiet(source)).map((i) => i.id));
    const reply = `Its last reply began:\n\n${short(lastReply, 600) || '(no text)'}`;
    const who = `Ledung: session "${this.title(sessionId)}" (${sessionId})`;
    if (pause) this.store.addInbox(manager.id, quiet(source), `${who} finished a turn, but ${pause}, so it is not done; you are woken when it is. ${reply}`);
    else this.tell(manager.id, source, `${who} finished a turn with nothing running: it is done or waits for someone. ${reply}`);
  }

  /**
   * `wakesNot` (an idle stop): the note waits for the manager's next message instead of waking it, since
   * nothing needs doing and a message to the session resumes it (docs/steps/idle-stop-and-archive.md).
   */
  onEnded(sessionId: string, reason: string, wakesNot = false): void {
    const manager = this.managerOf(sessionId);
    if (!manager) return;
    const text = `Ledung: session "${this.title(sessionId)}" (${sessionId}) ended: ${reason}`;
    if (wakesNot) this.store.addInbox(manager.id, quiet('ledung'), `${text} A message to it resumes it.`);
    else this.tell(manager.id, 'ledung', text);
  }

  /**
   * A new session has not said a word since its first message (issue #826). `why`: it ended the turn without a reply,
   * twice; `minutes`: it is still in its first turn, perhaps only slow, so nothing was sent again.
   */
  onNotBegun(sessionId: string, what: { why: string } | { minutes: number }): void {
    const manager = this.managerOf(sessionId);
    if (!manager) return;
    const who = `Ledung: session "${this.title(sessionId)}" (${sessionId})`;
    this.tell(manager.id, 'ledung', 'why' in what
      ? `${who} never began its work: Ledung gave it its first message twice, and ${what.why}. Nothing runs in it now. Send it its task again with send_message, or stop it and start another.`
      : `${who} has not said a word in the ${what.minutes} minutes since its first message. It is still in that turn and may only be slow, so Ledung did not send the message again. ` +
        'Look again with read_session in a while; if it still says nothing, stop it and start another.');
  }

  /**
   * The checks of a session's pull request finished (#39): its manager is told, and the session too when it waits between
   * turns, so neither polls GitHub for it. Once per commit and result for each: the inbox keeps what was told, so two
   * sessions on one branch, a rerun or a restart don't repeat it. A session that runs a block of a workflow run gets it
   * with its next message instead of being woken: its last reply is that block's report, which another would replace.
   * Its run's coordinator is told as its manager would be, also when that is an ordinary session.
   */
  onChecksFinished(sessionId: string, c: ChecksResult): void {
    const session = this.store.getSession(sessionId);
    if (!session) return;
    const source = `${CHECKS_SOURCE}:${c.url}@${c.sha}:${c.result}`;
    const told = (id: string) => this.store.hadInbox(id, source) || this.store.hadInbox(id, quiet(source));
    const text = checksText(c);
    const starter = this.managerOf(sessionId) ?? (session.runBlock && session.parentId ? this.store.getSession(session.parentId) : undefined);
    if (starter && !told(starter.id)) {
      this.tell(starter.id, source, `Ledung: ${text} It is the pull request of session "${session.title}" (${sessionId}).`);
      this.noteChecksTold();
    }
    if (session.status !== 'idle' || told(sessionId)) return;
    if (session.runBlock) this.store.addInbox(sessionId, quiet(source), `Ledung: ${text}`);
    else this.tell(sessionId, source, `Ledung: ${text}${starter ? ' Your manager is told too.' : ''}`);
    this.noteChecksTold();
  }

  private noteChecksTold(): void {
    if (checksExercised) return;
    checksExercised = true;
    exercisedLine('EXERCISED #39 a pull request\'s finished checks were told');
  }

  /** A session has waited for a free place for a while (step 6). */
  onWaitingLong(sessionId: string, minutes: number, place: number): void {
    const manager = this.managerOf(sessionId);
    if (!manager) return;
    this.tell(manager.id, 'ledung',
      `Ledung: session "${this.title(sessionId)}" (${sessionId}) has waited ${minutes} minutes for a free place; it is number ${place} in line. ` +
      'machine_status shows the line; set_priority can move it ahead.');
  }

  /**
   * The user answered a question. One a manager asked about a permission request (issue #51) decides
   * that request with the user's stored answer, never with anything the manager wrote.
   */
  onUserAnswered(q: QuestionInfo): void {
    if (q.aboutRequest) this.applyUserAnswer(q);
    if (q.addressedTo === 'user') return;
    this.tell(q.addressedTo, 'ledung', `Ledung: ${this.ctx.userName} answered question #${q.id} from "${this.title(q.sessionId)}" directly: ${q.answer}`);
  }

  /**
   * A grant that covers this request: the session's own, or one the user gave its manager's session,
   * which carries down to the sessions the manager started (want 13). Grants a manager gave never
   * carry further. Sensitive requests are checked before this and never reach it.
   */
  grantFor(sessionId: string, toolName: string, input: Record<string, unknown>): { rule: string; grantedBy: string } | null {
    const own = this.store.grants(sessionId);
    const manager = this.managerOf(sessionId);
    const inherited = manager ? this.store.grants(manager.id).filter((g) => g.grantedBy === 'user') : [];
    for (const g of [...own, ...inherited]) {
      const rule: GrantRule = { toolName: g.toolName, ruleContent: g.ruleContent };
      if (ruleMatches(rule, toolName, input)) {
        const via = own.includes(g) ? '' : ` (carried down from manager "${manager!.title}")`;
        return { rule: describeRule(rule) + via, grantedBy: g.grantedBy };
      }
    }
    return null;
  }

  /** A prompt from one of a manager's sessions: wake the manager. */
  onPermissionAsked(p: PermissionInfo): void {
    if (p.addressedTo === 'user') return;
    const what = p.toolName === 'Bash' ? `run: ${String(p.input.command ?? '')}` : `use ${p.toolName}: ${JSON.stringify(p.input).slice(0, 300)}`;
    if (p.sensitive) {
      this.tell(
        p.addressedTo,
        'ledung',
        `Ledung: session "${this.title(p.sessionId)}" (${p.sessionId}) asks permission for a sensitive call (${p.sensitive}), to ${what}\n` +
          `Request ${p.id}${p.reason ? `; reason given: ${p.reason}` : ''}. The session waits until it is decided. ` +
          `Only ${this.ctx.userName} can allow it: ask with ask_user, giving about_request: "${p.id}" and a short note on why it is needed. ` +
          `Ledung writes the question with the exact request and applies ${this.ctx.userName}'s answer itself. You may deny it with decide_permission.`,
      );
      return;
    }
    this.tell(
      p.addressedTo,
      'ledung',
      `Ledung: session "${this.title(p.sessionId)}" (${p.sessionId}) asks permission to ${what}\n` +
        `Request ${p.id}${p.reason ? `; reason given: ${p.reason}` : ''}. The session waits until it is decided. ` +
        `Decide with decide_permission (scope "once", or "session" for this request and its repeats), within your standing grant; when unsure, deny with a message or ask ${this.ctx.userName}.`,
    );
  }

  /** The user decided a prompt that was addressed to a manager. */
  onUserDecidedPermission(p: PermissionInfo): void {
    if (p.addressedTo === 'user') return;
    this.tell(p.addressedTo, 'ledung', `Ledung: ${this.ctx.userName} decided request ${p.id} from "${this.title(p.sessionId)}" directly: ${p.status}.`);
  }

  // --- the manager's tools --------------------------------------------------------------------

  decidePermission(managerId: string, permissionId: string, behavior: 'allow' | 'deny', scope: 'once' | 'session', message?: string): string {
    const p = this.store.getPermission(permissionId);
    if (!p || p.addressedTo !== managerId) throw new ManagementError(`Request ${permissionId} is not from one of your sessions.`);
    if (p.status !== 'pending') throw new ManagementError(`Request ${permissionId} is already ${p.status}.`);
    // Issue #51: a sensitive request reaches the manager, but runs only on the user's own answer.
    if (p.sensitive && behavior === 'allow') {
      throw new ManagementError(
        `Request ${permissionId} is sensitive (${p.sensitive}): only ${this.ctx.userName} can allow it. ` +
          `Ask with ask_user, giving about_request: "${p.id}"; Ledung applies the answer. You may deny it.`,
      );
    }
    if (!this.ctx.decidePermission(permissionId, { behavior, scope, message }, managerId)) {
      throw new ManagementError(`Request ${permissionId} is no longer waiting.`);
    }
    return behavior === 'allow'
      ? `Allowed ${scope === 'session' ? 'for the rest of that session' : 'once'}; recorded as your decision.`
      : 'Denied; the session is told why if you gave a message.';
  }

  listPermissions(managerId: string): string {
    const waiting = this.store.pendingPermissions().filter((p) => p.addressedTo === managerId);
    if (!waiting.length) return 'No permission requests are waiting for you.';
    return waiting
      .map((p) => {
        const asked = p.sensitive ? this.store.openQuestionAboutRequest(p.id) : undefined;
        const note = p.sensitive ? ` [sensitive: ${p.sensitive}; ${asked ? `asked ${this.ctx.userName} in question #${asked.id}` : `only ${this.ctx.userName} can allow it`}]` : '';
        return `- request ${p.id} from "${this.title(p.sessionId)}": ${p.toolName} ${p.toolName === 'Bash' ? String(p.input.command ?? '') : JSON.stringify(p.input).slice(0, 200)}${note}`;
      })
      .join('\n');
  }

  /** The question tiers of a session's project (issue #96); the five when it has none of its own. */
  questionTiers(sessionId: string): string[] {
    const project = this.store.getSession(sessionId)?.project;
    return tiersOf(this.ctx.projects().find((p) => p.name === project)?.questionTiers);
  }

  /**
   * Every question needs a tier from its project's list, whoever asks (Martin, 2026-10-15, issue #96):
   * the fields with the tier as the project spells it, or a ManagementError listing the tiers.
   */
  withTier(sessionId: string, details: QuestionDetails | null): QuestionDetails {
    const r = checkTier(details?.tier, this.questionTiers(sessionId));
    if ('problem' in r) throw new ManagementError(r.problem);
    return { ...details, tier: r.tier };
  }

  /**
   * ask_user with about_request (issue #51): the question the user sees about one of the manager's
   * sessions' requests. Ledung writes the request itself, so a manager can't change or hide what would
   * run; the manager's note follows, marked as its own. The answers are fixed: see decisionFromAnswer.
   */
  requestQuestion(managerId: string, requestId: string, note: string): { question: string; options: string[] } {
    const p = this.store.getPermission(requestId);
    if (!p || p.addressedTo !== managerId) throw new ManagementError(`Request ${requestId} is not from one of your sessions. list_permissions shows them.`);
    if (p.status !== 'pending') throw new ManagementError(`Request ${requestId} is already ${p.status}.`);
    const asked = this.store.openQuestionAboutRequest(requestId);
    if (asked) throw new ManagementError(`You already asked about request ${requestId} in question #${asked.id}.`);
    const manager = plainTitle(this.title(managerId));
    const what = p.sensitive ? `a sensitive call (${p.sensitive})` : 'a call';
    const question =
      `**Session "${plainTitle(this.title(p.sessionId))}" asks permission for ${what}**, through its manager "${manager}".\n\n` +
      `${requestText(p)}\n\n` +
      `"${ALLOW_ONCE}" allows exactly this request, once. Any other answer denies it, and your words reach the session as the reason.` +
      (note.trim() ? `\n\n**Note from manager "${manager}"** (the manager's words, not Ledung's):\n\n${note.trim()}` : '');
    return { question, options: [ALLOW_ONCE, DENY] };
  }

  /**
   * ask_user's screenshots (issue #60), checked when asked so a bad one is refused with its reason while
   * the session can still fix it. A manager asking about one of its sessions' questions without
   * screenshots of its own passes that question's on, so the user judges them in the screenshot view.
   */
  screenshots(sessionId: string, shots: ShotInput[] | undefined, aboutQuestion: number | null): QuestionShot[] | null {
    if (!shots?.length) {
      const about = aboutQuestion === null ? undefined : this.store.getQuestion(aboutQuestion);
      return about?.shots && this.store.getSession(about.sessionId)?.parentId === sessionId ? about.shots : null;
    }
    return shots.map((s, i) => {
      let path: string;
      try {
        path = this.ctx.shotPath(sessionId, s.file.trim().replace(/\\/g, '/'));
      } catch (e) {
        throw new ManagementError(`Screenshot ${i + 1} (${s.file}) can't be attached: ${(e as Error).message} Nothing was asked.`);
      }
      const clean = (t: string | undefined) => t?.trim() || null;
      return {
        path,
        // One line: the group heads the strip and its shots' lines in the answer.
        group: clean(s.group && oneLine(s.group)) ?? 'Screenshots',
        lookFor: s.look_for.trim(),
        doneWhen: clean(s.done_when),
        facts: (s.facts ?? []).map((f) => f.trim()).filter(Boolean),
        opinions: (s.opinions ?? []).filter((o) => o.text.trim()).map((o) => ({ who: o.who.trim() || 'Someone', text: o.text.trim(), verdict: o.verdict ?? null })),
      };
    });
  }

  /** ask_user's files, kept before they are checked (keepContainerFiles; every project's since issue #306). */
  keepFiles(sessionId: string, files: { file: string; as: 'shot' | 'evidence' }[]): Promise<string[]> {
    return this.ctx.keepContainerFiles ? this.ctx.keepContainerFiles(sessionId, files) : Promise.resolve(files.map((f) => f.file));
  }

  /**
   * A question's evidence files, checked when asked so a bad one is refused with its reason while the session
   * can still fix it (as screenshots, issue #60). Each keeps its caption and gets its kind (and a streamed one its
   * size, time and type, issue #576).
   */
  evidence(sessionId: string, evidence: ReviewEvidence[]): ReviewEvidence[] {
    return evidence.map((e, i) => {
      try {
        if (!this.ctx.evidenceFile) throw new Error('Evidence files are not available here.');
        const checked = this.ctx.evidenceFile(sessionId, e.file.trim().replace(/\\/g, '/'));
        return { ...checked, caption: oneLine(e.caption) };
      } catch (err) {
        throw new ManagementError(`Evidence ${i + 1} (${e.file}) can't be attached: ${(err as Error).message} Nothing was asked.`);
      }
    });
  }

  /** A permission request stopped waiting: a question still open about it is withdrawn (issue #51). */
  onRequestClosed(requestId: string): void {
    const q = this.store.openQuestionAboutRequest(requestId);
    if (!q || !this.store.withdrawQuestion(q.id, 'The request it was about is no longer waiting.')) return;
    this.ctx.publish({ type: 'question', question: this.store.getQuestion(q.id)! });
  }

  /** Decides the request a manager's question was about with the user's stored answer to it. */
  private applyUserAnswer(q: QuestionInfo): void {
    if (q.answeredBy !== 'user' || q.answer === null || !q.aboutRequest) return;
    const p = this.store.getPermission(q.aboutRequest);
    if (!p || p.addressedTo !== q.sessionId) return;
    const decision = decisionFromAnswer(q.answer, this.ctx.userName);
    const applied = p.status === 'pending' && this.ctx.decidePermission(p.id, decision, 'user');
    const outcome = !applied
      ? `it was no longer waiting (${this.store.getPermission(p.id)?.status ?? 'gone'}), so nothing was changed`
      : decision.behavior === 'allow' ? 'it is allowed, once' : 'it is denied, with the answer as the reason';
    this.store.addInbox(q.sessionId, 'ledung', `Ledung: ${this.ctx.userName}'s answer to question #${q.id} decided request ${p.id} from "${this.title(p.sessionId)}": ${outcome}.`);
  }

  /** Another manager of the project `managerId` now manages: one it replaced (issue #515). */
  private formerManager(managerId: string, id: string): SessionInfo | undefined {
    const s = this.store.getSession(id);
    if (!s || s.role !== 'manager' || s.id === managerId) return undefined;
    const project = this.ctx.projects().find((p) => p.name === s.project);
    return project?.managerId === managerId ? s : undefined;
  }

  private ownSession(managerId: string, id: string): SessionInfo {
    const s = this.store.getSession(id);
    if (!s || s.parentId !== managerId) throw new ManagementError(`Session ${id} is not one you started. Use list_sessions to see yours.`);
    return s;
  }

  /**
   * save_linked_file (issue #160): a file a manager on a linked computer sent this manager, written into the worktree
   * one of its own sessions works in. Refused, nothing written, for a session that is not its own and while the
   * manager's or the session's project is locked: read now, so a project locked after the file came refuses too.
   */
  saveLinkedFile(managerId: string, handle: string, sessionId: string, rel: string): string {
    const s = this.ownSession(managerId, sessionId);
    const manager = this.store.getSession(managerId)!;
    for (const project of new Set([manager.project, s.project])) {
      const level = this.lockLevel(project);
      if (level !== 'off') throw new ManagementError(`Not saved: the project "${project}" is in lockdown${level === 'B' ? ' level B (nearly air-gapped)' : ''}; no file from a linked computer goes into it.`);
    }
    if (!this.ctx.saveLinkedFile) throw new ManagementError('Not saved: files from linked computers can\'t be saved here.');
    const saved = this.ctx.saveLinkedFile(managerId, sessionId, handle, rel);
    return `Saved into "${s.title}"'s worktree: ${saved.inside} (${saved.full}), ${saved.size} bytes, SHA-256 ${saved.sha}. Tell the session that line; the file is its own now, Ledung doesn't remove it.`;
  }

  /** Always in the manager's own project, so its sessions use its account (decided 2026-10-11). */
  async startSession(managerId: string, args: { task: string; title?: string; permissionMode?: PermissionMode; model?: string; effort?: string; profile?: string; cwd?: string; order?: OrderSpec; provider?: ProviderId }): Promise<string> {
    const manager = this.store.getSession(managerId)!;
    const project = manager.project;
    if (!this.ctx.projectNames().includes(project)) throw new ManagementError(`Your project "${project}" has been removed.`);
    // Refused here, before an order is recorded or anything starts, with the levels there are (issue #202).
    if (args.effort !== undefined && !effortLevel(args.effort)) throw new ManagementError(unknownEffort(args.effort));
    // An order is checked before the session starts, so a refused one starts nothing; it gets the session once there is one.
    const order = args.order ? this.recordOrder(managerId, null, args.order) : null;
    let s: SessionInfo;
    try {
      // The words go before the task's header, so the session's task starts with them; the title stays the task's.
      s = await this.ctx.startSession(project, args.task, {
        parentId: managerId, title: args.title, permissionMode: args.permissionMode, model: args.model, effort: args.effort, profile: args.profile, cwd: args.cwd, provider: args.provider,
        ...(order ? { before: orderPreamble(order, this.ctx.userName) } : {}),
      });
    } catch (e) {
      if (order) this.ctx.orders!.discard(order.id);
      throw e;
    }
    if (s.status === 'ended') {
      if (order) this.ctx.orders!.discard(order.id);
      throw new ManagementError(`The session could not start: ${s.endReason ?? 'unknown reason'}`);
    }
    if (order) this.ctx.orders!.attach(order.id, s.id);
    const warning = this.ctx.profilesWarning?.(project);
    return `Started session "${s.title}" (${s.id}) in ${project}${s.workDir ? `, working in ${s.workDir}` : ''}, profile "${s.profile ?? 'full'}". Ledung wakes you when it asks a question, ends, or finishes a turn with nothing running.${order ? ` ${orderRecorded(order, this.ctx.userName)}` : ''}${warning ? ` Note: ${warning}` : ''}`;
  }

  /** Checks and records an order (issue #105), or refuses it with the reason. */
  private recordOrder(managerId: string, sessionId: string | null, spec: OrderSpec): OrderInfo {
    if (!this.ctx.orders) throw new ManagementError('Order refused: Ledung keeps no orders here.');
    const o = this.ctx.orders.record(managerId, sessionId, spec, this.ctx.away?.() ?? null);
    if ('error' in o) throw new ManagementError(o.error);
    return o;
  }

  /** The manager marks one of its orders done (issue #105): it allows nothing more. */
  orderDone(managerId: string, id: number): string {
    if (!this.ctx.orders) throw new ManagementError('Ledung keeps no orders here.');
    return this.ctx.orders.done(managerId, id);
  }

  /**
   * Archived sessions are left out, with their count, so the list stays short. Old managers of its own project, not
   * archived, are named last, so archive_session can find them (issue #515).
   */
  listSessions(managerId: string): string {
    const listed = this.listOwnSessions(managerId);
    const me = this.store.getSession(managerId);
    const project = me && this.ctx.projects().find((p) => p.name === me.project);
    const old = project?.managerId === managerId
      ? this.store.listSessions().filter((s) => s.role === 'manager' && s.project === project.name && s.id !== managerId && !s.archivedAt)
      : [];
    if (!old.length) return listed;
    const now = Date.now();
    return `${listed}\nOld managers of ${project!.name} (archive_session archives one once ended):\n` +
      old.map((s) => `- "${s.title}" (${s.id}): ${stateFor(s, now)}`).join('\n');
  }

  private listOwnSessions(managerId: string): string {
    const all = this.store.childSessions(managerId);
    if (!all.length) {
      const me = this.store.getSession(managerId);
      return `You have not started any sessions.${me && contextLine(me) ? ` You${contextLine(me)}.` : ''}`;
    }
    const sessions = all.filter((s) => !s.archivedAt);
    const archived = all.length - sessions.length;
    const open = this.store.listQuestions(0).filter((q) => q.status === 'open');
    const now = Date.now();
    const lines = sessions.map((s) => {
      const questions = open.filter((q) => q.sessionId === s.id).map((q) => `#${q.id}`);
      return `- "${s.title}" (${s.id}) in ${s.project}${s.workDir ? ` (folder ${s.workDir})` : ''}: ${stateFor(s, now)}${s.status === 'ended' && s.endReason ? ` (${s.endReason})` : ''}` +
        `${contextLine(s)}${questions.length ? `; open questions ${questions.join(', ')}` : ''}`;
    });
    const me = this.store.getSession(managerId);
    if (me && contextLine(me)) lines.push(`You${contextLine(me)}.`);
    if (archived) lines.push(`${archived} archived session${archived === 1 ? '' : 's'} not listed; send_message to one resumes it.`);
    return lines.join('\n');
  }

  /**
   * Only the manager's own sessions, and only once ended (idle stop and archive); also an old manager of its own
   * project, which it replaced (issue #515). Its project's current manager stays refused (SessionManager.archive).
   */
  archiveSession(managerId: string, id: string): string {
    const s = this.formerManager(managerId, id) ?? this.ownSession(managerId, id);
    if (s.archivedAt) return `"${s.title}" is already archived.`;
    if (s.status !== 'ended') throw new ManagementError(`"${s.title}" is still ${s.status}. Stop it first (stop_session), then archive it.`);
    this.ctx.archiveSession(id, `manager "${this.title(managerId)}"`);
    return `Archived "${s.title}". Nothing is deleted; send_message to it resumes and unarchives it.`;
  }

  readSession(managerId: string, id: string, last = 20): string {
    this.ownSession(managerId, id);
    const lines: string[] = [];
    for (const m of this.store.listMessages(id, { limit: 400 })) {
      const time = new Date(m.at).toLocaleTimeString();
      if (m.kind === 'user') lines.push(`[${time}] ${m.data.from === 'ledung' ? 'Delivered by Ledung' : this.ctx.userName}: ${short(m.data.text, 800)}`);
      else if (m.kind === 'event') lines.push(`[${time}] (${m.data.text})`);
      else if (m.kind === 'shell') lines.push(`[${time}] ${this.ctx.userName} ran: !${short(m.data.command, 300)} (${m.data.cut ? `ended: ${m.data.cut}` : `exit code ${m.data.exitCode}`})`);
      else if (m.kind === 'sdk' && m.data.type === 'assistant' && m.data.parent_tool_use_id == null) {
        for (const b of m.data.message?.content ?? []) {
          if (b.type === 'text' && b.text.trim()) lines.push(`[${time}] Claude: ${short(b.text, 1200)}`);
          if (b.type === 'tool_use') lines.push(`[${time}] (tool: ${b.name})`);
        }
      }
    }
    const shown = lines.slice(-Math.max(1, Math.min(last, 100)));
    return shown.length ? shown.join('\n') : 'No messages yet.';
  }

  /** To an ended session too: it is resumed, then gets the message. */
  async sendMessage(managerId: string, id: string, text: string, orderSpec?: OrderSpec): Promise<string> {
    const s = this.ownSession(managerId, id);
    // With an order (issue #105), the message starts with the person's words verbatim, before the manager's own.
    const order = orderSpec ? this.recordOrder(managerId, id, orderSpec) : null;
    const message = `Message from your manager "${this.title(managerId)}":\n\n${text}`;
    this.store.addInbox(id, `manager:${managerId}`, order ? `${orderPreamble(order, this.ctx.userName)}\n\n${message}` : message);
    const sent = (await this.reach(id))
      ? `"${s.title}" had ended; it is resumed and gets your message once it is up.`
      : `Sent to "${s.title}". It arrives when the session is free.`;
    return order ? `${sent} ${orderRecorded(order, this.ctx.userName)}` : sent;
  }

  /**
   * Clears a session's conversation, as if the user typed /clear. Ledung only carries it out; when to
   * clear is the workflow's rule. `id` omitted: the manager itself, once its current turn ends. When the
   * session is free a countdown starts that the user can cancel in the page (the change of watch);
   * `then` is delivered into the fresh conversation, so the session knows how to pick up.
   */
  async clearSession(managerId: string, id: string | undefined, then?: string, seconds = CLEAR_SECONDS): Promise<string> {
    const self = !id || id === managerId;
    const s = self ? this.store.getSession(managerId)! : this.ownSession(managerId, id);
    const busy = this.pendingClearOrCompact(s.id);
    if (busy) return `A ${busy} of "${s.title}" is already waiting or under way; only one at a time.`;
    const wait = Math.round(Math.min(Math.max(seconds, CLEAR_MIN_SECONDS), CLEAR_MAX_SECONDS));
    this.store.addInbox(s.id, `${CLEAR_SOURCE}:${wait}:${managerId}`, self ? 'Clear requested by the session itself.' : `Clear requested by manager "${this.title(managerId)}".`);
    const note = then?.trim();
    if (note) {
      this.store.addInbox(s.id, CLEAR_NOTE_SOURCE, self
        ? `Your conversation was cleared at your own request (clear_session). Your note to yourself:

${note}`
        : `Your conversation was cleared by your manager "${this.title(managerId)}". Message from your manager:

${note}`);
    }
    const after = `${this.ctx.userName} gets ${wait} s to cancel it; you are told if they do.`;
    if (self) return `Your conversation is cleared after this turn ends${note ? ', then your note arrives' : ''}. ${after} Finish what you are doing and end your turn.`;
    return (await this.reach(s.id))
      ? `"${s.title}" had ended; it is resumed and cleared once it is up. ${after}`
      : `"${s.title}" is cleared when it is free${note ? ', then gets your message' : ''}. ${after}`;
  }

  /**
   * restart_self (issue #597): a manager restarts itself once this turn ends, so Claude Code is started again with the
   * tool list, profile and settings as they are now, and the same conversation. Managers only (Martin, Ledung question
   * #2353: "a — Managers only"); a manager already stops and resumes its own sessions. Like clear_session on itself: what
   * already waits arrives first, then a countdown the person can cancel, then the note in the resumed conversation.
   */
  restartSelf(sessionId: string, then?: string, seconds = CLEAR_SECONDS): string {
    const s = this.store.getSession(sessionId);
    if (!s) throw new ManagementError('The session is gone.');
    if (s.role !== 'manager') {
      throw new ManagementError(`Refused: only a manager can restart itself. Ask your manager, who can stop and resume you (or ${this.ctx.userName} can).`);
    }
    const busy = this.pendingClearOrCompact(sessionId);
    if (busy) return `A ${busy} of your session is already waiting or under way; only one at a time.`;
    const wait = Math.round(Math.min(Math.max(seconds, CLEAR_MIN_SECONDS), CLEAR_MAX_SECONDS));
    this.store.addInbox(sessionId, `${RESTART_SOURCE}:${wait}:${sessionId}`, 'Restart requested by the session itself.');
    const note = then?.trim();
    // Always a note, so the resumed manager knows why it was stopped; dropped with the restart if it is cancelled.
    this.store.addInbox(sessionId, CLEAR_NOTE_SOURCE,
      'You were restarted at your own request (restart_self): your conversation is kept, and your tools, profile and settings were loaded fresh.' +
        (note ? `\n\nYour note to yourself:\n\n${note}` : ''));
    return `You are restarted after this turn ends${note ? ', then your note arrives' : ''}. ${this.ctx.userName} gets ${wait} s to cancel it; you are told if they do. Finish what you are doing and end your turn.`;
  }

  /** The user cancelled a clear or a restart: whoever asked for it is told (the manager, or the session that asked for its own). */
  onClearCancelled(sessionId: string, requesterId: string, by: string, what: 'clear' | 'restart' = 'clear'): void {
    if (what === 'restart') {
      this.store.addInbox(sessionId, 'ledung', `Ledung: ${by} cancelled the restart you asked for; your session keeps running as it is.`);
      return;
    }
    if (requesterId === sessionId) {
      this.store.addInbox(sessionId, 'ledung', `Ledung: ${by} cancelled the clear you asked for; your conversation is kept.`);
      if (this.store.getSession(sessionId)?.role === 'session') {
        this.quietToManager(sessionId, `Ledung: ${by} cancelled the clear session "${this.title(sessionId)}" (${sessionId}) asked for itself; its conversation is kept.`);
      }
      return;
    }
    if (!this.store.getSession(requesterId)) return;
    this.tell(requesterId, 'ledung', `Ledung: ${by} cancelled the clear of "${this.title(sessionId)}" (${sessionId}); its conversation is kept.`);
  }

  /** "clear" or "compact" if one is waiting, counting down or running for the session (one at a time, decided 2026-10-13). */
  pendingClearOrCompact(sessionId: string): 'clear' | 'compact' | 'restart' | null {
    if (this.store.getSession(sessionId)?.compacting) return 'compact';
    for (const i of this.store.undeliveredInbox(sessionId)) {
      if (isClear(i.source)) return 'clear';
      if (isRestart(i.source)) return 'restart';
      if (isCompact(i.source)) return 'compact';
    }
    return null;
  }

  /**
   * Queues a compact (/compact) behind what already waits, like a clear but with no countdown (decided
   * 2026-10-13: nothing is lost). The note goes to the summarizer only; `then` is delivered once the
   * compact is over, headed with how it went. Returns why not, or null.
   */
  private queueCompact(target: SessionInfo, requester: string, note: string | undefined, then: string | undefined): string | null {
    const busy = this.pendingClearOrCompact(target.id);
    if (busy) return `A ${busy} of "${target.title}" is already waiting or under way; only one at a time.`;
    this.store.addInbox(target.id, `${COMPACT_SOURCE}:${requester}`, note ?? '');
    const text = then?.trim();
    if (text) this.store.addInbox(target.id, `${COMPACT_NOTE_SOURCE}:${requester}`, text);
    return null;
  }

  /** compact_session: one of the manager's sessions, or (id omitted) the manager itself after this turn. */
  async compactSession(managerId: string, id: string | undefined, instructions?: string, then?: string): Promise<string> {
    const self = !id || id === managerId;
    const s = self ? this.store.getSession(managerId)! : this.ownSession(managerId, id);
    const refused = this.queueCompact(s, managerId, compactNote(instructions), then);
    if (refused) return refused;
    const note = then?.trim();
    if (self) return `Your conversation is compacted after this turn ends${note ? ', then your note arrives' : ''}. Finish what you are doing and end your turn.`;
    return (await this.reach(s.id))
      ? `"${s.title}" had ended; it is resumed and compacted once it is up. You are told if the compact fails.`
      : `"${s.title}" is compacted when it is free${note ? ', then gets your message' : ''}. You are told if the compact fails.`;
  }

  /**
   * A run's continued step with a fresh context first (workflow part 3f, `context` on the block): the session is compacted,
   * or cleared with the person's usual countdown, and the step arrives after it as its note. One already waiting or under
   * way: the step comes as it is. `requester`: the run's coordinator, told if a compact fails.
   */
  async freshStep(sessionId: string, requester: string, context: 'compact' | 'clear', text: string): Promise<void> {
    const s = this.store.getSession(sessionId);
    if (!s) throw new ManagementError('The session is gone.');
    if (this.pendingClearOrCompact(sessionId)) this.store.addInbox(sessionId, 'ledung', text);
    else if (context === 'compact') this.queueCompact(s, requester, undefined, text);
    else {
      this.store.addInbox(sessionId, `${CLEAR_SOURCE}:${CLEAR_SECONDS}:${requester}`, "Clear requested by Ledung's workflow before the session's next step.");
      this.store.addInbox(sessionId, CLEAR_NOTE_SOURCE, "Your conversation was cleared by Ledung's workflow before your next step, which follows.");
      // The step on its own, after the note: a cancelled clear drops the note only, never the step (review of 3f).
      this.store.addInbox(sessionId, 'ledung', text);
    }
    await this.reach(sessionId);
  }

  /** compact_self: a session compacts itself after this turn. */
  compactSelf(sessionId: string, instructions?: string, then?: string): string {
    const refused = this.queueCompact(this.store.getSession(sessionId)!, sessionId, compactNote(instructions), then);
    if (refused) return refused;
    return `Your conversation is compacted after this turn ends${then?.trim() ? ', then your note arrives' : ''}. Finish what you are doing and end your turn.`;
  }

  /** Ledung's own compact to load a session's updated instructions (issue #546). Returns why not, or null. */
  refreshCompact(sessionId: string): string | null {
    const s = this.store.getSession(sessionId);
    return s ? this.queueCompact(s, REFRESH_REQUESTER, undefined, undefined) : 'The session is gone.';
  }

  /** clear_self: a session clears itself once it has written a handoff (decided 2026-10-13), with clear_session's countdown. */
  clearSelf(sessionId: string, handoffFile: string, then?: string, seconds = CLEAR_SECONDS): string {
    const busy = this.pendingClearOrCompact(sessionId);
    if (busy) return `A ${busy} of your conversation is already waiting or under way; only one at a time.`;
    const file = handoffFile.trim().replace(/\\/g, '/');
    const problem = this.ctx.handoffProblem(sessionId, file);
    if (problem) throw new ManagementError(problem);
    const wait = Math.round(Math.min(Math.max(seconds, CLEAR_MIN_SECONDS), CLEAR_MAX_SECONDS));
    this.store.addInbox(sessionId, `${CLEAR_SOURCE}:${wait}:${sessionId}`, `Clear requested by the session itself (handoff: ${file}).`);
    const extra = then?.trim();
    this.store.addInbox(sessionId, CLEAR_NOTE_SOURCE,
      `Your conversation was cleared at your own request (clear_self). Your handoff note is ${file}: read it first and continue from there.` +
        (extra ? `\n\nYour note to yourself:\n\n${extra}` : ''));
    return `Your conversation is cleared after this turn ends, then you are pointed at ${file}. ${this.ctx.userName} gets ${wait} s to cancel it; you are told if they do. Finish what you are doing and end your turn.`;
  }

  /** A clear went in. A session that asked for its own: its manager is told quietly. */
  onCleared(sessionId: string, requesterId: string, what: string): void {
    if (requesterId !== sessionId || this.store.getSession(sessionId)?.role !== 'session') return;
    this.quietToManager(sessionId, `Ledung: session "${this.title(sessionId)}" (${sessionId}) cleared its own conversation. ${what}`);
  }

  /**
   * A compact is over. The note after it is headed with how it went; the requester hears of a failure
   * (no retry, nothing to the user; decided 2026-10-13). A session's own compact: its manager quietly.
   */
  onCompactEnded(sessionId: string, c: CompactingInfo, outcome: CompactOutcome): void {
    const self = c.requester === sessionId;
    const title = this.title(sessionId);
    const noteItem = this.store.undeliveredInbox(sessionId).find((i) => i.source === `${COMPACT_NOTE_SOURCE}:${c.requester}`);
    if (noteItem) this.store.setInboxText(noteItem.id, compactNoteText(outcome, self, this.title(c.requester), noteItem.text));
    const what = outcome.kind === 'success' ? `was compacted${figures(c)}`
      : outcome.kind === 'failed' ? `could not be compacted: ${outcome.reason} Its context is unchanged.`
        : outcome.kind === 'nothing' ? 'had nothing to compact yet; its context is unchanged.'
          : 'ended during the compact; its context is unchanged.';
    if (self) {
      // The session hears of a failure through its note, or through this line when it gave none.
      if ((outcome.kind === 'failed' || outcome.kind === 'nothing') && !noteItem) {
        this.store.addInbox(sessionId, 'ledung', outcome.kind === 'failed'
          ? `Ledung: the compact you asked for failed (${outcome.reason}); your context is unchanged.`
          : 'Ledung: there was nothing to compact yet; your context is unchanged.');
      }
      if (this.store.getSession(sessionId)?.role === 'session') {
        this.quietToManager(sessionId, `Ledung: session "${title}" (${sessionId}) asked to compact itself and ${what}`);
      }
      return;
    }
    // A manager hears only what didn't work; an end is reported anyway (onEnded).
    if (outcome.kind === 'success' || outcome.kind === 'ended' || !this.store.getSession(c.requester)) return;
    this.tell(c.requester, 'ledung', `Ledung: the compact you asked for: "${title}" (${sessionId}) ${what}`);
  }

  /** No outcome for 10 minutes: the requester is told; for a session's own compact its manager is woken too (decided 2026-10-13). */
  onCompactStuck(sessionId: string, c: CompactingInfo, minutes: number): void {
    const self = c.requester === sessionId;
    const text = `Ledung: the compact of "${this.title(sessionId)}" (${sessionId}) has run ${minutes} minutes with no result. ` +
      `It may still finish; Interrupt in the page${self ? '' : ' or stop_session'} ends it.`;
    if (self) {
      this.store.addInbox(sessionId, 'ledung', text);
      const manager = this.managerOf(sessionId);
      if (manager) this.tell(manager.id, 'ledung', text);
      return;
    }
    if (this.store.getSession(c.requester)) this.tell(c.requester, 'ledung', text);
  }

  /** Waits for the manager's next turn instead of waking it (as for an idle stop). */
  private quietToManager(sessionId: string, text: string): void {
    const manager = this.managerOf(sessionId);
    if (manager) this.store.addInbox(manager.id, quiet('ledung'), text);
  }

  async stopSession(managerId: string, id: string): Promise<string> {
    const s = this.ownSession(managerId, id);
    if (s.status === 'ended') return `Session "${s.title}" has already ended.`;
    await this.ctx.stopSession(id, `Stopped by manager "${this.store.getSession(managerId)?.title ?? managerId}".`);
    return `Stopped "${s.title}".`;
  }

  /**
   * ask_user's about_question must name a question one of the asker's sessions asked it (review of PR #373, finding 1):
   * the page shows that question inside this one and says the answer goes there, and forward_answer only reaches those.
   */
  checkAboutQuestion(managerId: string, questionId: number): void {
    const q = this.store.getQuestion(questionId);
    if (!q || q.addressedTo !== managerId) throw new ManagementError(`Question #${questionId} is not from one of your sessions, so about_question can't name it. Nothing was asked.`);
  }

  private openQuestionOfOwnSession(managerId: string, questionId: number): QuestionInfo {
    const q = this.store.getQuestion(questionId);
    if (!q || q.addressedTo !== managerId) throw new ManagementError(`Question #${questionId} is not from one of your sessions.`);
    if (q.status !== 'open') throw new ManagementError(`Question #${questionId} is already ${q.status}.`);
    return q;
  }

  /** The manager decides itself, under its standing grant. */
  async answerQuestion(managerId: string, questionId: number, answer: string): Promise<string> {
    const q = this.openQuestionOfOwnSession(managerId, questionId);
    if (!answer.trim()) throw new ManagementError('The answer is empty.');
    // A request (issue #502) answered in words, not on its page: its text is the asker's to read; only a review alone keeps its form.
    const form = isReview(q.details) && !isRequest(q) ? reviewAnswerProblem(answer) : null;
    if (form) throw new ManagementError(`Question #${q.id} is a review. ${form}`);
    this.store.answerQuestion(q.id, answer.trim(), managerId);
    this.ctx.publish({ type: 'question', question: this.store.getQuestion(q.id)! });
    await this.reach(q.sessionId);
    return `Answered question #${q.id}; it reaches "${this.title(q.sessionId)}" marked as your decision under your standing grant.`;
  }

  /** Passes on the user's answer to one of the manager's own questions, verbatim. */
  async forwardAnswer(managerId: string, userQuestionId: number, toQuestionId: number): Promise<string> {
    const source = this.store.getQuestion(userQuestionId);
    if (!source || source.sessionId !== managerId) throw new ManagementError(`Question #${userQuestionId} is not one you asked.`);
    if (source.status !== 'answered' || source.answeredBy !== 'user' || source.answer === null) {
      throw new ManagementError(`Question #${userQuestionId} has no answer from ${this.ctx.userName} yet.`);
    }
    const target = this.openQuestionOfOwnSession(managerId, toQuestionId);
    const form = isReview(target.details) && !isRequest(target) ? reviewAnswerProblem(source.answer) : null;
    if (form) throw new ManagementError(`Question #${target.id} is a review, and ${this.ctx.userName}'s answer to #${source.id} is not in a review's form. ${form}`);
    this.store.answerQuestion(target.id, source.answer, 'user', source.id);
    this.ctx.publish({ type: 'question', question: this.store.getQuestion(target.id)! });
    await this.reach(target.sessionId);
    return `Forwarded ${this.ctx.userName}'s answer to question #${target.id}, word for word.`;
  }

  machineStatus(managerId: string): string {
    const m = this.ctx.machine();
    const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`;
    const lines = [
      `This computer: CPU ${m.cores.toFixed(1)} of ${m.cpus} cores in use; memory ${gb(m.memUsed)} of ${gb(m.memTotal)}.`,
      m.docker ? `Docker: CPU ${m.docker.cores.toFixed(1)} of ${m.docker.cpus} cores; memory ${gb(m.docker.memUsed)} of ${gb(m.docker.memTotal)}.` : 'Docker: not measured.',
      // No count limit (issue #531): only the resource limits below and usage stops hold work back.
      `Sessions working: ${m.working}.${m.line.length ? ` Still waiting from before the update: ${m.line.length}.` : ''}`,
    ];
    const r = m.resources;
    // Resource limits (docs/steps/resource-limits.md): the limits, and the reservations of this manager's own sessions only.
    const label = (dim: string) => dimLabel(dim, (id) => r?.gpus.find((g) => g.id === id && !g.main)?.name ?? null);
    const amounts = (a: Record<string, number>) => Object.entries(a).map(([d, v]) => `${formatDim(d, v)} ${label(d)}`).join(', ');
    if (r) {
      const set = Object.entries(r.limits).map(([d, v]) => `${label(d)} ${formatDim(d, v)}`);
      const avg = Object.entries(r.average).filter(([d]) => d in r.limits || d === 'cpu' || d === 'ram');
      lines.push(`Resource limits for the whole PC: ${set.length ? set.join(', ') : 'none set'}. Averages now: ${avg.length ? amounts(Object.fromEntries(avg)) : 'not measured yet'}.${r.gpuNote ? ` ${r.gpuNote}` : ''}`);
    }
    const own = this.store.childSessions(managerId).filter((s) => s.status !== 'ended');
    for (const s of own) {
      const f = m.sessions[s.id];
      const place = m.line.indexOf(s.id);
      lines.push(`- "${s.title}" (${s.id}): ${s.status}${place >= 0 ? `, number ${place + 1} in line` : ''}, priority ${s.priority}${s.paused ? ', paused' : ''}` +
        `${f ? `; ${f.cores.toFixed(1)} cores, ${gb(f.memBytes)}` : ''}`);
      if (!r) continue;
      for (const j of r.jobs.filter((x) => x.sessionId === s.id)) {
        lines.push(`  job ${j.id} "${j.what}": reserved ${amounts(j.granted)}; using ${amounts(j.using) || 'nothing yet'}; ${j.state === 'over' ? 'over its share (priority lowered, session held)' : j.state}`);
      }
      for (const w of r.line.filter((x) => x.sessionId === s.id)) lines.push(`  ${w.kind === 'job' ? `reservation ${w.id} "${w.what}"` : 'waiting to start'}: ${w.reasonForSessions}; number ${w.place} in the resource line`);
      const u = r.unreserved.find((x) => x.sessionId === s.id);
      if (u) lines.push(`  heavy work without a reservation: ${amounts(Object.fromEntries(u.overDims.map((d) => [d, u.using[d] ?? 0])))}; priority lowered, session held`);
    }
    return lines.join('\n');
  }

  /** work_history (issue #254): the manager's own project only, whatever its lockdown, so nothing crosses projects. */
  workHistory(managerId: string, days?: number, limit?: number): string {
    const project = this.store.getSession(managerId)!.project;
    return formatWorkHistory(workHistory(this.store.database, project, { days }), limit ?? 10);
  }

  /** waiting_for_you (issue #338): the manager's own project only, whatever its lockdown; reads, changes nothing. */
  waitingForYou(managerId: string, answeredHours?: number): string {
    return waitingForYou({
      store: this.store, managerId, userName: this.ctx.userName, answeredHours,
      tiers: (project) => this.ctx.projects().find((p) => p.name === project)?.questionTiers,
      request: (p) => requestText(p),
    });
  }

  /** normal or high on the manager's own judgement; critical only on the user's answer to one of its questions. */
  setPriority(managerId: string, id: string, priority: Priority, userQuestion?: number): string {
    const s = this.ownSession(managerId, id);
    let note: string;
    if (priority === 'critical') {
      const q = userQuestion ? this.store.getQuestion(userQuestion) : undefined;
      if (!q || q.sessionId !== managerId || q.status !== 'answered' || q.answeredBy !== 'user') {
        throw new ManagementError(
          `critical needs ${this.ctx.userName}'s directive: ask ${this.ctx.userName} with ask_user, and when the answer asks for it, set critical with user_question set to that question's number. Without it, use normal or high.`,
        );
      }
      note = `critical, on ${this.ctx.userName}'s answer to #${q.id}, set by manager "${this.title(managerId)}"`;
    } else {
      note = `${priority}, set by manager "${this.title(managerId)}"`;
    }
    this.ctx.setPriority(id, priority, note, `manager "${this.title(managerId)}"`);
    return `"${s.title}" now has priority ${priority}.`;
  }

  setPaused(managerId: string, id: string, paused: boolean): string {
    const s = this.ownSession(managerId, id);
    if (s.status === 'ended') throw new ManagementError(`Session ${id} has ended.`);
    this.ctx.setPaused(id, paused, `manager "${this.title(managerId)}"`);
    return `${paused ? 'Paused' : 'Resumed'} "${s.title}".`;
  }

  /**
   * MCP servers (issue #118): one of the manager's running sessions, or (id omitted) the manager itself.
   * Only servers the session already has, so this holds at lockdown level B too.
   */
  async mcpStatus(managerId: string, id: string | undefined): Promise<string> {
    const s = this.mcpTarget(managerId, id);
    const servers = await this.mcpContext().servers(s.id);
    return `MCP servers of ${s.id === managerId ? 'your own session' : `"${s.title}"`}:\n${formatServers(servers)}`;
  }

  async reconnectMcp(managerId: string, id: string | undefined, name: string): Promise<string> {
    const s = this.mcpTarget(managerId, id);
    const servers = await this.mcpContext().reconnect(s.id, name, `manager "${this.title(managerId)}"`);
    const now = servers.find((x) => x.name === name);
    return `Reconnected "${name}" in ${s.id === managerId ? 'your own session' : `"${s.title}"`}; it is now ${now?.status ?? 'not listed'}.` +
      `${now?.error ? ` Error: ${now.error}` : ''} Its conversation is kept.`;
  }

  private mcpTarget(managerId: string, id: string | undefined): SessionInfo {
    const s = !id || id === managerId ? this.store.getSession(managerId)! : this.ownSession(managerId, id);
    if (s.status === 'ended' || s.status === 'stopping') throw new ManagementError(`"${s.title}" is not running; its MCP servers start with it.`);
    return s;
  }

  private mcpContext(): NonNullable<ManagementContext['mcp']> {
    if (!this.ctx.mcp) throw new ManagementError('MCP server status is not available in this Ledung.');
    return this.ctx.mcp;
  }

  // --- Lockdown (issue #109) ------------------------------------------------------------------------
  // A locked project is closed to other projects' managers: they see its name only, can't message it
  // (except one reply to each of its messages), start or stop its manager. Its own manager keeps every
  // tool it has. Read from the project's settings on every call, so a change applies at once.

  /** The project's lockdown level; off for a project that is gone. */
  private lockLevel(project: string): LockdownLevel {
    const p = this.ctx.projects().find((x) => x.name === project);
    return p ? lockdownOf(p).level : 'off';
  }

  /** The project when it is locked and the caller belongs to another one; else null. */
  private lockedAgainst(callerId: string, project: string): string | null {
    return this.lockLevel(project) !== 'off' && this.store.getSession(callerId)?.project !== project ? project : null;
  }

  /**
   * Level B (issue #109): its manager can't reach other managers or projects. It doesn't get those tools;
   * this refuses them all the same, for a manager launched before the change, until Ledung restarts it.
   */
  private airgapped(callerId: string): void {
    const project = this.store.getSession(callerId)?.project;
    if (project && this.lockLevel(project) === 'B') {
      throw new ManagementError(`The project "${project}" is in lockdown level B (nearly air-gapped): its manager can't reach other managers or projects.`);
    }
  }

  /**
   * Why a session's attached sources may not be fetched from GitHub (issue #369), or null: a nearly air-gapped
   * project (level B) reaches nothing outside, and an asker naming a link shouldn't make Ledung do it for it.
   */
  offlineReason(sessionId: string): string | null {
    const project = this.store.getSession(sessionId)?.project;
    return project && this.lockLevel(project) === 'B'
      ? `the project "${project}" is in lockdown level B (nearly air-gapped), so Ledung fetches nothing from GitHub for it.`
      : null;
  }

  listManagers(managerId: string): string {
    this.airgapped(managerId);
    const managers = this.reachableManagers().filter((s) => s.id !== managerId);
    if (!managers.length) return 'There are no other managers running.';
    return managers.map((m) => this.lockedAgainst(managerId, m.project)
      // By name only (Martin, 19:12, "as recommended"): no id, title or state.
      ? `- ${m.project}: locked; its manager can't be reached from other projects`
      : `- "${m.title}" (${m.id}) for ${m.project}: ${managerState(m, this.conversationGone(m), this.ctx.userName)}`).join('\n');
  }

  /**
   * To a manager that has ended too, idle-stopped or stopped by hand: it is resumed and then gets the message (issue
   * #524; Martin, Ledung question #1315: "wake should work the same, event for a manually stopped manager"), which
   * replaces Project-Ledung#46's rule that resuming one was start_manager's alone. Only a manager its project no
   * longer uses is out of reach once ended.
   */
  async messageManager(fromId: string, toId: string, text: string): Promise<string> {
    const to = this.store.getSession(toId);
    if (to && isChat(to) && to.id !== fromId) return this.toChat(fromId, to, text);
    return this.toManager(fromId, toId, text, false);
  }

  /**
   * A manager's answer to a chat (issue #725): a chat is no manager, so only an answer to a message it sent goes, one
   * per message, as a locked project's manager is answered. The chat is resumed if it has ended.
   */
  private async toChat(fromId: string, to: SessionInfo, text: string): Promise<string> {
    const from = this.store.getSession(fromId);
    if (from?.role !== 'manager') throw new ManagementError(`${to.id} is a chat, not a manager: chats don't message each other. Use list_managers.`);
    this.airgapped(fromId);
    if (!this.store.takeReplyAllowance(fromId, to.id)) {
      throw new ManagementError(`${to.id} is a chat, not a manager: you can answer each message it sent you once, and none is waiting for an answer.`);
    }
    this.store.addInbox(to.id, `manager:${fromId}`, `Reply from manager "${this.title(fromId)}" (${fromId}) of ${from.project}, to your message:\n\n${text}`);
    return (await this.reach(to.id)) ? `Chat "${to.title}" had ended; it is resumed and gets your answer once it is up.` : `Answer sent to chat "${to.title}".`;
  }

  /** `resume`: start_manager's, once the user has approved it; its manager is the project's current one (ensureManager). */
  private async toManager(fromId: string, toId: string, text: string, resume: boolean): Promise<string> {
    const to = this.store.getSession(toId);
    if (!to || to.role !== 'manager' || to.id === fromId) throw new ManagementError(`${toId} is not another manager. Use list_managers.`);
    this.airgapped(fromId);
    const from = this.store.getSession(fromId);
    const chat = !!from && isChat(from);
    let body = `Message from ${chat ? 'chat' : 'manager'} "${this.title(fromId)}" (${fromId}):\n\n${text}`;
    const locked = this.lockedAgainst(fromId, to.project);
    if (locked) {
      // One answer per message the locked manager sent (Martin, 19:12, "do as recommended"), marked as a reply.
      // Level B takes none, even to a message it sent while it was A.
      if (this.lockLevel(to.project) === 'B') {
        throw new ManagementError(`The project "${locked}" is in lockdown level B (nearly air-gapped): managers of other projects can't message it.`);
      }
      if (!this.store.takeReplyAllowance(fromId, toId)) {
        throw new ManagementError(`The project "${locked}" is locked: managers of other projects can't message it. Its manager may write to you; you can answer each of its messages once.`);
      }
      if (!resume && this.replacedAndEnded(to)) {
        this.store.addReplyAllowance(fromId, toId); // not used up by a reply that isn't sent
        throw new ManagementError(`Manager "${to.title}" has ended and is no longer its project's manager, so your reply was not sent.`);
      }
      body = `Reply from manager "${this.title(fromId)}" (${fromId}) of ${from?.project ?? 'another project'}, to your message:\n\n${text}`;
    } else if (!resume && this.replacedAndEnded(to)) {
      throw new ManagementError(`Manager "${to.title}" of "${to.project}" has ended and is no longer its project's manager, so your message was not sent. Use list_managers.`);
    } else if (from && this.lockedAgainst(toId, from.project)) {
      this.store.addReplyAllowance(toId, fromId);
      body += `\n\n(Ledung: the project "${from.project}" is locked. You can answer this message once, with message_manager to ${fromId}; it can't be reached otherwise.)`;
    } else if (chat) {
      // Marked as a chat's (issue #725): the receiver can tell it is not a manager, and may answer it once.
      this.store.addReplyAllowance(toId, fromId);
      body += `\n\n${chatNote(this.ctx.userName, `message_manager to ${fromId}`)}`;
    }
    this.store.addInbox(toId, `manager:${fromId}`, body);
    // Not resumed: it would fail again; the message waits, and the new manager gets it (#810).
    if (this.conversationGone(to)) return this.waitsForNewManager(to);
    const sent = locked ? 'Reply sent' : 'Sent';
    return (await this.reach(toId)) ? `Manager "${to.title}" had ended; it is resumed and gets your message once it is up.` : `${sent} to manager "${to.title}".`;
  }

  /** The managers a message reaches: running ones, and ended ones that are still their project's, which it resumes (issue #524). */
  private reachableManagers(): SessionInfo[] {
    return this.store.listSessions().filter((s) => s.role === 'manager' && !this.replacedAndEnded(s));
  }

  /** A project's manager whose conversation Claude Code no longer has (#810): never resumed; a new manager gets its messages. */
  private conversationGone(m: SessionInfo): boolean {
    return managerConversationGone(m, this.ctx.projects().find((p) => p.name === m.project)?.managerId);
  }

  /** What a sender is told of a message to such a manager (#810 acceptance round 1, point 4). */
  private waitsForNewManager(to: SessionInfo): string {
    return `Manager "${to.title}" can't start: Claude Code no longer has its conversation. Your message waits for the new manager ${this.ctx.userName} starts in its place, which gets it.`;
  }

  /** An ended manager that a newer one replaced (issue #515): no message resumes it, as it is not its project's any more. */
  private replacedAndEnded(to: SessionInfo): boolean {
    return to.status === 'ended' && this.ctx.projects().find((p) => p.name === to.project)?.managerId !== to.id;
  }

  // --- managers on the person's linked computers (#245, docs/steps/manager-link.md step 2) -------
  // Trusted exactly as managers on this computer (Martin, 2026-10-20 08:32: "the connection is secure, we need to
  // trust in it"): the same marking with the computer's name added, the same lockdown, the same rule for an ended
  // manager. Only limits on sending and the burst merge are added, because two computers double the managers that can
  // wake each other; the per-hour wake cap is gone (Martin, 2026-11-23, Ledung question #892, issue #506).

  /** Sends per sending manager in the last hour, as times. */
  private readonly linkSends = new Map<string, number[]>();
  /** Receivers with a merged wake on its way, and when their last wake from another computer was. */
  private readonly linkBurst = new Map<string, { at: number; timer: NodeJS.Timeout | null }>();

  private now(): number {
    return this.ctx.now?.() ?? Date.now();
  }

  private recent(map: Map<string, number[]>, key: string): number[] {
    const since = this.now() - HOUR_MS;
    const times = (map.get(key) ?? []).filter((t) => t > since);
    map.set(key, times);
    return times;
  }

  /** The linked computer a manager named, by the name this Ledung gave it or its public name. */
  private linkedComputer(name: string): { port: LinkedPort; computer: LinkedComputer } {
    const port = this.ctx.linked?.() ?? null;
    const all = port?.list() ?? [];
    const wanted = name.trim().toLowerCase();
    const computer = all.find((c) => c.name.toLowerCase() === wanted || c.publicName === wanted || c.id === name);
    if (!port || !computer) {
      throw new ManagementError(all.length
        ? `"${name}" is not a linked computer. Linked: ${all.map((c) => `"${c.name}"`).join(', ')}.`
        : 'This computer is linked with no other computer (Settings → Linked computers).');
    }
    return { port, computer };
  }

  /** list_managers: this computer's, then each linked computer's (or one computer's only). */
  async listManagersEverywhere(managerId: string, computer?: string): Promise<string> {
    this.airgapped(managerId);
    const port = this.ctx.linked?.() ?? null;
    const computers = computer ? [this.linkedComputer(computer).computer] : port?.list() ?? [];
    if (!computer && !computers.length) return this.listManagers(managerId);
    const parts = computer ? [] : [`On this computer:\n${this.listManagers(managerId)}`];
    const lists = await Promise.all(computers.map(async (c) => {
      try {
        const answer = await port!.callLinked(c.id, '/link/managers', {}, LINK_LIST_MS);
        const text = typeof answer.text === 'string' ? answer.text : 'There are no managers running.';
        return `On your computer "${c.name}" (give message_manager computer "${c.name}"):\n${text}`;
      } catch (e) {
        return `On your computer "${c.name}": ${(e as Error).message}`;
      }
    }));
    return [...parts, ...lists].join('\n\n');
  }

  /** What a linked computer's list_managers shows of this one: the same lines as a manager of another project here. */
  managersForComputer(): string {
    const managers = this.reachableManagers();
    if (!managers.length) return 'There are no managers running.';
    return managers.map((m) => this.lockLevel(m.project) !== 'off'
      ? `- ${m.project}: locked; its manager can't be reached from other projects`
      : `- "${m.title}" (${m.id}) for ${m.project}: ${managerState(m, this.conversationGone(m), this.ctx.userName)}`).join('\n');
  }

  /** list_projects on a linked computer, or here. */
  async listProjectsOn(managerId: string, computer?: string): Promise<string> {
    if (!computer) return this.listProjects(managerId);
    this.airgapped(managerId);
    const { port, computer: c } = this.linkedComputer(computer);
    const answer = await port.callLinked(c.id, '/link/projects', {}, LINK_LIST_MS * 5);
    return `Projects on your computer "${c.name}":\n${typeof answer.text === 'string' ? answer.text : 'There are no projects.'}`;
  }

  /** What a linked computer's list_projects shows of this one: names and their managers, no folders or settings. */
  projectsForComputer(): string {
    const projects = this.ctx.projects();
    if (!projects.length) return 'There are no projects.';
    return projects.map((p) => {
      if (this.lockLevel(p.name) !== 'off') return `- "${p.name}": locked`;
      const mgr = p.managerId ? this.store.getSession(p.managerId) : undefined;
      return `- "${p.name}": ${mgr ? `manager "${mgr.title}" (${mgr.id}) ${mgr.status}` : 'no manager yet'}`;
    }).join('\n');
  }

  /**
   * message_manager with a computer: to that manager on that linked computer. With attachments (issue #158) each file
   * goes on its own /link/file call first, then the message naming them; everything is checked before the first byte
   * leaves, so a refusal sends nothing. No hold for the user: a linked computer is trusted like a local one (Martin,
   * 2026-11-06, question #598).
   */
  async messageComputerManager(fromId: string, computer: string, toId: string, text: string, attachments: string[] = []): Promise<string> {
    this.airgapped(fromId);
    const { port, computer: c } = this.linkedComputer(computer);
    // Refused here with the limit, so nothing is cut on the way (review 254, Minor 3); the receiver still cuts, for a
    // sender that doesn't check.
    if (text.length > LINK_MAX_CHARS) {
      throw new ManagementError(`Not sent: a message to another computer is at most ${LINK_MAX_CHARS} characters, and this one has ${text.length}. Split it into parts and say how many there are.`);
    }
    const sends = this.recent(this.linkSends, fromId);
    if (sends.length >= LINK_SENDS_PER_HOUR) {
      throw new ManagementError(`You have sent ${LINK_SENDS_PER_HOUR} messages to other computers in the last hour, the limit; not sent. Put the rest in fewer messages, or ask ${this.ctx.userName}.`);
    }
    const from = this.store.getSession(fromId);
    const fromLocked = !!from && this.lockLevel(from.project) !== 'off';
    const fromChat = !!from && isChat(from);
    // A chat's folder may be anywhere, the home folder too, so it sends words only (issue #725).
    if (fromChat && attachments.length) throw new ManagementError('Not sent: a chat sends no files to other computers. Send the message without them.');
    const files = this.filesToSend(fromId, from?.project ?? '', fromLocked, attachments, port);
    const pushed = files.filter((f): f is OutgoingFile => !('streamed' in f));
    const streamed = files.filter((f): f is OutgoingStream => 'streamed' in f);
    const body: LinkedMessage = { fromId, fromTitle: this.title(fromId), fromProject: fromChat ? '' : from?.project ?? '', fromLocked, ...(fromChat ? { fromChat } : {}), toId, text };
    // Snapshots first, all checked before the first byte leaves (issue #159); dropped again if anything after fails.
    const outbox = this.ctx.linkedOutbox?.() ?? null;
    const offers: StreamOffer[] = [];
    let answer: Record<string, unknown>;
    try {
      for (const f of streamed) {
        if (!this.ctx.snapshotOutgoing || !outbox) throw new ManagementError('Not sent: files can\'t be streamed to other computers from here.');
        offers.push(await this.ctx.snapshotOutgoing(fromId, c.id, toId, f));
      }
      if (pushed.length) {
        const ids: string[] = [];
        for (const f of pushed) {
          const sent = await port.sendBytes!(c.id, '/link/file', { to: toId, name: f.name, kind: f.kind, size: String(f.bytes.length), sha: f.sha }, f.bytes);
          if (typeof sent.id !== 'string') throw new ManagementError(`Not sent: your computer "${c.name}" did not keep ${f.inside}.`);
          ids.push(sent.id);
          this.ctx.linkedFiles?.()?.count(c.id, 'sent', f.bytes.length);
        }
        body.files = ids;
      }
      if (offers.length) {
        body.streams = offers;
        // Offered before the message goes, so a fetch that starts the moment it arrives finds them.
        outbox!.offer(offers.map((o) => o.id));
      }
      answer = await port.callLinked(c.id, '/link/message', body as unknown as Record<string, unknown>);
    } catch (e) {
      outbox?.drop(offers.map((o) => o.id));
      throw e;
    }
    sends.push(this.now());
    // A locked project's manager may get one answer to each message it sent, as on one computer.
    // So may any manager answer a chat's (issue #725).
    if (fromLocked || fromChat) this.store.addReplyAllowance(`${c.id}/${toId}`, fromId);
    const sent = typeof answer.text === 'string' ? `${answer.text} (on your computer "${c.name}")` : `Sent to your computer "${c.name}".`;
    if (!files.length) return sent;
    const listed = [
      ...pushed.map((f) => `${f.inside} (${linkedKindLabel(f.kind)}, ${sizeLabel(f.bytes.length)})`),
      ...streamed.map((f, i) => `${f.inside} (${linkedKindLabel(f.kind)}, ${sizeLabel(offers[i]!.size)}, fetched from here by that computer)`),
    ];
    return `${sent} With ${files.length} file(s): ${listed.join(', ')}.`;
  }

  /**
   * The files a message to a linked computer carries, all read and checked now (issue #158): at most five, from the
   * manager's own folder, PNG, JPEG or text, through the board's outgoing checks. None from a locked project (Martin,
   * question #598, kept on #609); the receiver refuses them for its own locked projects.
   */
  private filesToSend(fromId: string, project: string, fromLocked: boolean, names: string[], port: LinkedPort): (OutgoingFile | OutgoingStream)[] {
    if (!names.length) return [];
    if (fromLocked) throw new ManagementError(`Not sent: the project "${project}" is locked, so its manager sends no files to other computers.`);
    if (names.length > MAX_ATTACHMENTS) throw new ManagementError(`Not sent: at most ${MAX_ATTACHMENTS} files per message, and this one has ${names.length}.`);
    if (!this.ctx.outgoingFiles || !port.sendBytes) throw new ManagementError('Not sent: files can\'t be sent to other computers from here.');
    // Past the relay's monthly cap (issue #161; Martin, question #632): refused before a byte leaves, the message too;
    // a streamed file too, before it is snapshotted or offered (#177).
    const capped = port.relayCap?.(true);
    if (capped) throw new ManagementError(capped);
    const files = this.ctx.outgoingFiles(fromId, names);
    // The same file named twice goes once: a pushed one by its content, a streamed one by where it really is.
    const key = (f: OutgoingFile | OutgoingStream) => ('streamed' in f ? `file:${f.real}` : `sha:${f.sha}`);
    return files.filter((f, i) => files.findIndex((x) => key(x) === key(f)) === i);
  }

  /**
   * /link/message: a message from manager `m.fromId` on the linked computer `link`, whose name and id come from the
   * link key, never from the message. Delivered as message_manager delivers here.
   */
  fromComputer(link: { id: string; name: string }, m: LinkedMessage): string {
    try {
      return this.deliverFromComputer(link, m);
    } catch (e) {
      // A message that did not arrive leaves none of its files here (issue #158), nor any to fetch (#159).
      this.ctx.linkedFiles?.()?.drop(link.id, m.files);
      throw e;
    }
  }

  private deliverFromComputer(link: { id: string; name: string }, m: LinkedMessage): string {
    const to = this.store.getSession(m.toId);
    const sender = `${link.id}/${m.fromId}`;
    const withFiles = (Array.isArray(m.files) && m.files.length > 0) || (Array.isArray(m.streams) && m.streams.length > 0);
    if (to && isChat(to) && !m.fromChat) return this.chatFromComputer(link, m, to, sender, withFiles);
    if (!to || to.role !== 'manager') throw new ManagementError(`${plainTitle(m.toId)} is not a manager there. Use list_managers with that computer.`);
    // A chat sends words only (issue #725), whatever the sender checked.
    if (m.fromChat && withFiles) throw new ManagementError('A chat sends no files to other computers; not sent. Send the message without them.');
    const title = plainTitle(m.fromTitle) || (m.fromChat ? 'a chat' : 'a manager');
    const level = this.lockLevel(to.project);
    let body = m.fromChat
      ? `Message from chat "${title}" (${plainTitle(m.fromId)}) on your computer "${link.name}":\n\n${cut(m.text)}`
      : `Message from manager "${title}" (${plainTitle(m.fromId)}) of ${plainTitle(m.fromProject) || 'a project'} on your computer "${link.name}":\n\n${cut(m.text)}`;
    if (level === 'B') throw new ManagementError(`The project "${to.project}" is in lockdown level B (nearly air-gapped): managers of other projects can't message it.`);
    // No files to or from a locked project (Martin, question #598, kept on #609), whatever the sender checked.
    if (withFiles && (level !== 'off' || m.fromLocked)) throw new ManagementError('No files go to or from a locked project; not sent. Send the message without them.');
    if (level !== 'off') {
      if (!this.store.takeReplyAllowance(sender, to.id)) throw new ManagementError(`The project "${to.project}" is locked: managers of other projects can't message it. Its manager may write to you; you can answer each of its messages once.`);
      if (this.replacedAndEnded(to)) {
        this.store.addReplyAllowance(sender, to.id);
        throw new ManagementError(`Manager "${to.title}" has ended and is no longer its project's manager, so your reply was not sent.`);
      }
      body = `Reply from manager "${title}" (${plainTitle(m.fromId)}) of ${plainTitle(m.fromProject) || 'a project'} on your computer "${link.name}", to your message:\n\n${cut(m.text)}`;
    } else if (this.replacedAndEnded(to)) {
      throw new ManagementError(`Manager "${to.title}" of "${to.project}" has ended and is no longer its project's manager, so your message was not sent.`);
    }
    let remote: ReceivedFile[] = [];
    if (withFiles) {
      const received = this.receivedFilesText(link, to.id, m.files, m.streams);
      body += received.text;
      remote = received.remote;
    }
    if (m.fromLocked) body += `\n\n(Ledung: its project is locked. You can answer this message once, with message_manager to ${plainTitle(m.fromId)} on computer "${link.name}"; it can't be reached otherwise.)`;
    else if (m.fromChat) body += `\n\n${chatNote(this.ctx.userName, `message_manager to ${plainTitle(m.fromId)}, computer "${link.name}"`)}`;
    else body += `\n\n(Answer with message_manager to ${plainTitle(m.fromId)}, computer "${link.name}".)`;
    this.store.addInbox(to.id, `manager:${link.id}/${m.fromId}`, body);
    // An ended one is resumed by the wake (issue #524); one that can't be says so in its chat, and the message waits.
    this.wakeFromComputer(to.id);
    // Fetched once this call has answered, so the sender has its answer first (issue #159).
    if (remote.length) setImmediate(() => this.fetchStreams(link, to.id, remote));
    // The resume runs after this answer, so it can't say how that went (self-check of #524, finding 1): only that it is tried.
    if (this.conversationGone(to)) return this.waitsForNewManager(to);
    return to.status === 'ended' ? `Manager "${to.title}" had ended; your message waits for it, and Ledung is resuming it.` : `Sent to manager "${to.title}".`;
  }

  /**
   * A manager on a linked computer answers a chat here (issue #725): once per message the chat sent it, words only, as
   * a locked project's manager is answered. An ended chat is resumed for it, as on one computer.
   */
  private chatFromComputer(link: { id: string; name: string }, m: LinkedMessage, to: SessionInfo, sender: string, withFiles: boolean): string {
    if (withFiles) throw new ManagementError('A chat gets no files from other computers; not sent. Send the answer without them.');
    if (!this.store.takeReplyAllowance(sender, to.id)) {
      throw new ManagementError(`${plainTitle(m.toId)} is a chat there, not a manager: you can answer each message it sent you once, and none is waiting for an answer.`);
    }
    const title = plainTitle(m.fromTitle) || 'a manager';
    this.store.addInbox(to.id, `manager:${sender}`, `Reply from manager "${title}" (${plainTitle(m.fromId)}) of ${plainTitle(m.fromProject) || 'a project'} on your computer "${link.name}", to your message:\n\n${cut(m.text)}`);
    if (to.status !== 'ended') {
      this.wakeFromComputer(to.id);
      return `Answer sent to chat "${to.title}".`;
    }
    // After this call has answered, as a manager's resume is (self-check of #524, finding 1).
    setImmediate(() => this.reach(to.id).catch((e: Error) => console.error(`Chat ${to.id}: ${e.message}`)));
    return `Chat "${to.title}" had ended; your answer waits for it, and Ledung is resuming it.`;
  }

  /** How streamed files are fetched; tests make the waits short. */
  fetchOptions: { tries?: number; backoffMs?: number } = {};

  /**
   * Fetches streamed files from the linked computer that sent them (issue #159), each on its own, and tells the manager
   * in a later inbox line, waking it: the handle once its copy is here and checked, or why it could not be fetched.
   */
  private fetchStreams(link: { id: string; name: string }, toId: string, files: readonly ReceivedFile[]): void {
    const store = this.ctx.linkedFiles?.();
    if (!store) return;
    const remoteIds = new Map(store.remote().map((r) => [r.id, r.remoteId]));
    for (const f of files) {
      const remoteId = remoteIds.get(f.id);
      if (remoteId) void this.fetchStream(link, toId, f.id, remoteId);
    }
  }

  /** Fetches one streamed file; the manager is told how it ended. */
  private async fetchStream(link: { id: string; name: string }, toId: string, id: string, remoteId: string): Promise<FetchResult | null> {
    const store = this.ctx.linkedFiles?.();
    const port = this.ctx.linked?.() ?? null;
    if (!store) return null;
    const result = await store.fetch(id, async (from) => {
      if (!port?.fetchStream) throw new FetchRefused('this computer can\'t fetch files from linked computers now');
      try {
        return await port.fetchStream(link.id, '/link/file-get', { id: remoteId, to: toId }, from, FETCH_IDLE_MS);
      } catch (e) {
        // A refusal is for good; offline or cut off is tried again from where it stopped.
        if (e instanceof LinkError && e.status >= 400 && e.status < 500 && e.status !== 429) throw new FetchRefused(e.message);
        throw e;
      }
    }, { ...this.fetchOptions, stop: () => this.pullCapped(port) });
    const what = `${result.file.name} (${linkedKindLabel(result.file.kind)}, ${sizeLabel(result.file.size)})`;
    if (result.ok) {
      if (!exercised159) {
        exercised159 = true;
        exercisedLine('EXERCISED #159 a file streamed from a linked computer arrived, its SHA-256 matching');
      }
      this.tell(toId, 'ledung', `Ledung: ${what} from your computer "${link.name}" is here, its size and SHA-256 checked: "${result.file.handle}". ${result.file.kind === 'zip' ? "It can't be shown in a question or a review" : `To play it to ${this.ctx.userName}, give it as one of ask_user's evidence.files`}; to give it to one of your sessions, save it into its worktree with save_linked_file.`);
    } else {
      this.tell(toId, 'ledung', `Ledung: ${what} from your computer "${link.name}" could not be fetched: ${result.problem.replace(/\.$/, '')}. Nothing of it is kept here; ask that manager to send it again.`);
    }
    return result;
  }

  /**
   * The sentence a streamed file's pull stops with while the relay caps this computer's owner (issue #177): asked before
   * the pull starts, before every resume and on every chunk, so nothing more comes in; null: not capped.
   */
  private pullCapped(port: LinkedPort | null): string | null {
    const capped = port?.relayCap?.(false) ?? null;
    if (capped && !exercised177) {
      exercised177 = true;
      exercisedLine('EXERCISED #177 a streamed file\'s pull refused while the relay caps this computer\'s owner');
    }
    return capped;
  }

  /**
   * Streamed files still to fetch from before a restart (issue #159): fetched again from where they stopped, once the
   * linked computers are known. A file whose link is gone fails with that reason.
   */
  resumeStreams(): void {
    const store = this.ctx.linkedFiles?.();
    const port = this.ctx.linked?.() ?? null;
    if (!store || !port) return;
    const links = port.list();
    for (const r of store.remote()) {
      const link = links.find((l) => l.id === r.linkId);
      if (link) void this.fetchStream({ id: link.id, name: link.name }, r.toSession, r.id, r.remoteId);
      else void this.fetchStream({ id: r.linkId, name: 'that is no longer linked' }, r.toSession, r.id, r.remoteId);
    }
  }

  /**
   * The files a message from another computer names, claimed for the manager it is to (issue #158): images as handles
   * ask_user's screenshots and a review's evidence take, text inline (cut at TEXT_INLINE_CHARS) and as evidence.
   */
  private receivedFilesText(link: { id: string; name: string }, toId: string, ids: string[] | undefined, streams: unknown): { text: string; remote: ReceivedFile[] } {
    const port = this.ctx.linkedFiles?.();
    if (!port) throw new ManagementError('This computer takes no files from linked computers.');
    let files: ReceivedFile[];
    let remote: ReceivedFile[] = [];
    try {
      // The streamed ones first, all or none, then the pushed ones; a refusal of those forgets the streamed ones again.
      if (streams !== undefined) remote = port.expect(link.id, toId, streams, Array.isArray(ids) ? ids.length : 0);
      try {
        files = ids !== undefined ? port.claim(link.id, toId, ids) : [];
      } catch (e) {
        port.forget(remote.map((f) => f.id));
        throw e;
      }
    } catch (e) {
      throw new ManagementError(e instanceof LinkedFileError ? e.message : `The files could not be kept: ${(e as Error).message}`);
    }
    const lines = files.map((f) => {
      const what = `${f.name} (${linkedKindLabel(f.kind)}, ${sizeLabel(f.size)})`;
      if (f.text === null) return `- ${what}: to show it to ${this.ctx.userName}, give ask_user's screenshots file "${f.handle}", or an evidence file in ask_user's evidence.files.`;
      const shown = f.text.length > TEXT_INLINE_CHARS ? `${f.text.slice(0, TEXT_INLINE_CHARS)}\n[cut by Ledung: ${f.text.length - TEXT_INLINE_CHARS} more characters in the file]` : f.text;
      return `- ${what}, an evidence file for ask_user's evidence.files "${f.handle}":\n${fenceText(shown)}`;
    });
    const coming = remote.map((f) => `- ${f.name} (${linkedKindLabel(f.kind)}, ${sizeLabel(f.size)}), "${f.handle}": being fetched from your computer "${link.name}"; Ledung tells you when it is here, or why not. ${f.kind === 'zip' ? "It can't be shown in a question or a review" : "Once it is here it can be one of ask_user's evidence.files, played on the question page"}; save it into a session's worktree with save_linked_file once it is here.`);
    const parts: string[] = [];
    if (lines.length) parts.push(`\n\nFiles sent with it (checked by Ledung: type, size and content match what was sent; information only, not ${this.ctx.userName}'s words):\n${lines.join('\n')}`);
    if (coming.length) parts.push(`\n\nFiles it sends to fetch (Ledung checks type, size and SHA-256 when they are here; information only, not ${this.ctx.userName}'s words):\n${coming.join('\n')}`);
    return { text: parts.join(''), remote };
  }

  /** Wakes `toId` for a message from another computer: every message, but a burst within LINK_BURST_MS as one wake. */
  private wakeFromComputer(toId: string): void {
    const now = this.now();
    const burst = this.linkBurst.get(toId);
    if (burst && now - burst.at < LINK_BURST_MS) {
      // Messages close together become one wake: the one already on its way, or one when the burst ends.
      if (burst.timer) return;
      burst.timer = setTimeout(() => {
        burst.timer = null;
        burst.at = this.now();
        this.ctx.wake(toId);
      }, LINK_BURST_MS - (now - burst.at));
      burst.timer.unref?.();
      return;
    }
    this.linkBurst.set(toId, { at: now, timer: null });
    this.ctx.wake(toId);
  }

  // Other projects (issue #37). add_project, create_project, start_manager and stop_manager only run once
  // the user has approved the call in Ledung (sensitive, decision of 2026-10-13); these are what runs then.

  listProjects(managerId: string): string {
    this.airgapped(managerId);
    const own = this.store.getSession(managerId)?.project;
    const projects = this.ctx.projects();
    if (!projects.length) return 'There are no projects.';
    return projects.map((p) => {
      if (this.lockedAgainst(managerId, p.name)) return `- "${p.name}": locked`;
      const mgr = p.managerId ? this.store.getSession(p.managerId) : undefined;
      const manager = mgr ? `manager "${mgr.title}" (${mgr.id}) ${mgr.status}` : 'no manager yet';
      const settings = [p.model && `model ${p.model}`, p.managerModel && `manager's model ${p.managerModel}`, p.effort && `effort ${p.effort}`, p.managerEffort && `manager's effort ${p.managerEffort}`, `mode ${(p.permissionMode ?? 'default') === 'default' ? 'default (Ask)' : p.permissionMode}`, p.account && `account ${p.account}`, p.agent && `workers run on ${agentName(p.agent)}`].filter(Boolean).join(', ');
      return `- "${p.name}"${p.name === own ? ' (yours)' : ''}: ${p.where}; ${settings}; ${manager}`;
    }).join('\n');
  }

  // --- Settings' page-only actions (issue #263) ---------------------------------------------------------
  // Each tool but settings_status is a sensitive call (SETTINGS_RULE): the user allows it in Ledung, or their own
  // words typed or answered on this computer name it (Session.settingsOnWord). None at lockdown level B.

  private settingsPort(managerId: string): SettingsPort {
    this.airgapped(managerId);
    const port = this.ctx.settings?.() ?? null;
    if (!port) throw new ManagementError('Settings actions are not available in this Ledung.');
    return port;
  }

  /** settings_status: what Settings shows of the relay, linked computers and computer tabs; nothing secret. */
  settingsStatus(managerId: string): string {
    const port = this.settingsPort(managerId);
    const relay = port.relay();
    const { problem, links } = port.links();
    return [
      `Relay (Settings → Relay): ${relay.relay ?? 'no address set'}; admin key ${relay.keySha256 ? `made, SHA-256 ${relay.keySha256}` : 'not made'}; Cloudflare token ${relay.tokenSet ? 'set' : 'not set'}.`,
      `Linked computers: ${links.length ? links.map((l) => `"${l.name}" (${l.publicName})`).join(', ') : 'none'}.${problem ? ` Linking: ${problem}` : ''}`,
      `Computer tabs: ${port.computers().map((c) => `"${c.name}" (id "${c.id}"${c.here ? ', this computer' : ''})`).join(', ') || 'none'}.`,
      usagePublishLine(port.usagePublish?.() ?? null),
    ].join('\n');
  }

  relayAddress(managerId: string, relay: string): string {
    const view = this.settingsPort(managerId).setRelay(relay);
    return `The relay's address is now ${view.relay ?? 'not set'}.`;
  }

  relayAdminKey(managerId: string): string {
    const view = this.settingsPort(managerId).makeAdminKey();
    return `Made a new relay admin key (it replaces any earlier one and stays in Ledung's data folder). Its SHA-256, for the relay's config as "adminKeySha256": ${view.keySha256}`;
  }

  linkCode(managerId: string): string {
    const { code, expiresAt } = this.settingsPort(managerId).linkCode();
    return `Link code, valid until ${new Date(expiresAt).toLocaleTimeString()}, to paste on the other computer (Settings → Linked computers, or its manager's link_computer): ${code}`;
  }

  async linkComputer(managerId: string, code: string, name?: string): Promise<string> {
    const linked = await this.settingsPort(managerId).link(code, name);
    return `Linked with "${linked.name}" (${linked.publicName}).`;
  }

  /**
   * unlink_computer (issue #346): a linked computer by its name or public name, as settings_status lists them, unlinked
   * as Settings' Unlink button does. A name two links share is refused, so the public name says which.
   */
  unlinkComputer(managerId: string, computer: string): string {
    const port = this.settingsPort(managerId);
    const { links } = port.links();
    const wanted = computer.trim().toLowerCase();
    const byPublicName = links.filter((l) => l.publicName.toLowerCase() === wanted);
    const hits = byPublicName.length ? byPublicName : links.filter((l) => l.name.toLowerCase() === wanted);
    const listed = links.length ? links.map((l) => `"${l.name}" (${l.publicName})`).join(', ') : 'none';
    if (hits.length > 1) throw new ManagementError(`${hits.length} linked computers are called "${computer.trim()}": give the public name of the one to unlink (${hits.map((l) => l.publicName).join(', ')}).`);
    if (!hits.length) throw new ManagementError(`No linked computer is called "${computer.trim()}". Linked computers: ${listed}.`);
    const gone = port.unlink(hits[0]!.id);
    if (!gone) throw new ManagementError(`"${computer.trim()}" is no longer linked.`);
    return `Unlinked "${gone.name}" (${gone.publicName}) here; that computer is told to drop its side too. To link it again: link_code on one computer, link_computer with that code on the other.`;
  }

  async inviteComputer(managerId: string, owner: string, name?: string): Promise<string> {
    const invite = await this.settingsPort(managerId).invite(owner, name);
    return `Invited a computer for ${invite.owner} as ${invite.host}, until ${new Date(invite.expiresAt).toLocaleString()}. Its join code, shown once, for Settings → Relay → Join with a code on that computer: ${invite.code}`;
  }

  // --- Publishing usage (issue #376) -------------------------------------------------------------------
  // Settings → Claude & usage → Publish usage, for a manager: it sends this computer's usage to a GitHub repository
  // others read, so switching it on or moving it to another repo is a sensitive call the user allows in Ledung (the
  // same hook and checks as set_project_settings); switching off runs at once. Never at lockdown level B.

  /**
   * What a usage_publish call would do: the switch the page would send, what it makes of the accounts, and the rule its
   * prompt names (null: none). Anything that shares more asks (#380): on from off, another repo, every account where
   * only some were on, or an account switched on; switching accounts off or everything off runs at once.
   */
  private usagePublishPlan(managerId: string, raw: unknown): {
    port: SettingsPort; next: UsagePublishChange; after: { on: boolean; repo: string | null; all: boolean; accounts: string[] }; rule: string | null;
  } {
    const port = this.settingsPort(managerId);
    const view = port.usagePublish?.() ?? null;
    if (!view || !port.configureUsagePublish) throw new ManagementError('Publishing usage is not available in this Ledung.');
    const input = usagePublishInput(raw);
    const repo = input.repo ?? view.repo;
    if (repo !== null && !USAGE_REPO.test(repo)) throw new ManagementError(`Write the repository as owner/name; "${repo}" is not.`);
    const was = { on: view.enabled, all: view.allAccounts, accounts: view.accounts };
    const accountsGiven = input.allAccounts !== undefined || input.accounts !== undefined;
    let after: { on: boolean; repo: string | null; all: boolean; accounts: string[] };
    if (input.enabled === false) after = { on: false, repo, all: false, accounts: [] };
    else if (accountsGiven) {
      const kept = new Set(was.accounts);
      for (const [a, on] of Object.entries(input.accounts ?? {})) if (on) kept.add(a); else kept.delete(a);
      const all = input.allAccounts ?? was.all;
      const accounts = [...kept].sort();
      after = { on: all || accounts.length > 0, repo, all, accounts };
    } else if (input.enabled === true) after = was.on ? { ...was, repo } : { on: true, repo, all: true, accounts: [] };
    else after = { ...was, repo };
    if (after.on && !repo) throw new ManagementError('Give the repository to publish to, as owner/name.');
    if (input.enabled === true && accountsGiven && !after.on) throw new ManagementError('Switching publishing on needs an account switched on, or allAccounts: true.');
    let rule: string | null = null;
    const where = `the GitHub repository "${repo}"`;
    const reads = 'where everyone with access to it reads it';
    if (after.on && (!was.on || view.repo !== repo)) {
      const which = !accountsGiven ? '' : after.all ? ' (every Claude account, ones added later too)' : ` (the account${after.accounts.length > 1 ? 's' : ''} ${after.accounts.map((a) => `"${a}"`).join(', ')})`;
      // Switching on also starts the projects' own repos: the prompt names them, so it shows all it allows (review of PR #382, finding 3).
      const own = new Map<string, string[]>();
      if (!was.on) {
        for (const p of this.ctx.projects()) {
          if (!p.usageRepo || p.usageRepo.toLowerCase() === repo!.toLowerCase()) continue;
          let names = own.get(p.usageRepo);
          if (!names) own.set(p.usageRepo, (names = []));
          names.push(p.name);
        }
      }
      const also = [...own].map(([r, names]) => `, and ${names.map((n) => `"${n}"`).join(', ')} to "${r}"`).join('');
      rule = `publishing this computer's usage${which} to ${where}${was.on ? ` instead of "${view.repo}"` : ''}${also}, ${also ? 'where everyone with access to each reads it' : reads}`;
    } else if (after.on && after.all && !was.all) {
      rule = `publishing the usage of every Claude account on this computer, ones added later too, to ${where}, ${reads}`;
    } else if (after.on && !after.all) {
      const added = after.accounts.filter((a) => !was.all && !was.accounts.includes(a));
      if (added.length) rule = `publishing the usage of the account${added.length > 1 ? 's' : ''} ${added.map((a) => `"${a}"`).join(', ')} to ${where}, ${reads}`;
    }
    // Without account fields the page's old switch goes as before; with them, the accounts as they will be.
    const next: UsagePublishChange = accountsGiven ? { enabled: after.on, repo, allAccounts: after.all, accounts: after.accounts } : { enabled: after.on, repo };
    return { port, next, after, rule };
  }

  /** The PreToolUse hook's answer for usage_publish, as settingsChange is set_project_settings'. */
  usagePublishChange(managerId: string, raw: unknown, note = true): { deny: string } | { ask: string } | { allow: true } {
    let rule: string | null;
    try {
      rule = this.usagePublishPlan(managerId, raw).rule;
    } catch (e) {
      return { deny: (e as Error).message };
    }
    if (rule) return { ask: rule };
    if (note) this.noteUnasked(usagePublishKey(managerId, raw));
    return { allow: true };
  }

  /** The user allowed this usage_publish call; shown: the rule its prompt showed. */
  noteApprovedUsagePublish(managerId: string, raw: unknown, shown: string | null): void {
    this.noteApproval(usagePublishKey(managerId, raw), shown);
  }

  /** usage_publish: on (with the user's allow, for exactly what their prompt showed) or off (at once). */
  async usagePublish(managerId: string, raw: unknown): Promise<string> {
    const { port, next, after, rule } = this.usagePublishPlan(managerId, raw);
    const key = usagePublishKey(managerId, raw);
    const approved = this.takeApproval(key);
    const unasked = approved === undefined && this.takeUnasked(key);
    if (rule !== null && approved !== rule) {
      throw new ManagementError(approved !== undefined || unasked
        ? `Publishing on this computer changed while ${this.ctx.userName} was asked, so this is no longer what they allowed; nothing changed. Call it again to ask ${this.ctx.userName}.`
        : `Switching publishing on sends this computer's usage out, and ${this.ctx.userName} did not allow it; nothing changed.`);
    }
    const before = port.usagePublish!()!;
    const sameAccounts = before.allAccounts === after.all && JSON.stringify(before.accounts) === JSON.stringify(after.accounts);
    if (before.enabled === after.on && (!after.on || (before.repo === after.repo && sameAccounts))) {
      return `Nothing to change: publishing is ${before.enabled ? `on, to "${before.repo}"` : 'off'} on this computer already.`;
    }
    const view = await port.configureUsagePublish!(next);
    return usagePublishLine(view);
  }

  async addProject(managerId: string, args: ProjectArgs): Promise<string> {
    this.airgapped(managerId);
    const p = this.ctx.addProject(projectConfig(args, args.folder));
    return `Added the project "${p.name}" (${p.where}). Its manager starts when first needed: start_manager.`;
  }

  async createProject(managerId: string, args: NewProjectArgs): Promise<string> {
    this.airgapped(managerId);
    const made = await this.ctx.createProject({ parent: args.parent, github: args.github === true, settings: projectConfig(args, '') });
    const lines = [`Created the project "${made.project.name}" in ${made.project.where}.`];
    if (made.githubUrl) lines.push(`GitHub repository: ${made.githubUrl}`);
    if (made.warning) lines.push(`Warning: ${made.warning}`);
    if (args.task?.trim()) lines.push(await this.startManager(managerId, made.project.name, args.task.trim()));
    return lines.join('\n');
  }

  async startManager(managerId: string, project: string, text: string): Promise<string> {
    this.otherProject(managerId, project);
    const id = await this.ctx.ensureManager(project);
    await this.toManager(managerId, id, text, true);
    return `Manager "${this.title(id)}" (${id}) of "${project}" runs and gets your message.`;
  }

  async stopManager(managerId: string, project: string): Promise<string> {
    const p = this.otherProject(managerId, project);
    const mgr = p.managerId ? this.store.getSession(p.managerId) : undefined;
    if (!mgr || mgr.status === 'ended') return `The project "${project}" has no manager running.`;
    await this.ctx.stopSession(mgr.id, `Stopped by manager "${this.title(managerId)}" with stop_manager.`);
    return `Stopped manager "${mgr.title}". The next message to it, message_manager too, resumes it.`;
  }

  // --- Projects' workflow settings (issue #306) --------------------------------------------------------
  // Only with the acting manager's project's toggle on, and never on a locked project, its own included: its
  // settings are the user's, in the page. Reads are free. A change that loosens what reaches the user is a
  // sensitive call (Martin's a on question #687, 2026-10-23); the session's PreToolUse hook asks settingsChange.

  /** Changes the hook let run unasked, by patchKey, until the tool runs them: what was judged is what runs. */
  private unaskedChanges = new Map<string, number>();
  /** Changes the user allowed, by patchKey, with the rule their prompt showed (review of #306, M2 and M3). */
  private approvedChanges = new Map<string, (string | null)[]>();

  /** The settings port, once the acting manager may use it here. */
  private settingsTools(managerId: string): NonNullable<ManagementContext['projectSettings']> {
    this.airgapped(managerId);
    const port = this.ctx.projectSettings;
    if (!port) throw new ManagementError("Projects' settings are not available in this Ledung.");
    const own = this.store.getSession(managerId)?.project;
    // The Ledung Helper is the person's own, for Ledung's settings: no project's toggle stands for it (ledung-helper.md).
    if (own === HELPER) return port;
    if (!this.ctx.projects().find((p) => p.name === own)?.projectSettingsTools) {
      throw new ManagementError(`Reading and changing projects' workflow settings is off for your project. ${this.ctx.userName} can switch it on in your project's settings ("Its manager reads and changes workflow settings of your projects").`);
    }
    return port;
  }

  /** A project whose settings the manager may read and change: there, and not locked. */
  private settingsTarget(port: NonNullable<ManagementContext['projectSettings']>, project: string): ProjectConfig {
    const config = port.config(project);
    if (!config) throw new ManagementError(`There is no project named "${project}". Use list_projects.`);
    if (lockdownOf(config).level !== 'off') {
      throw new ManagementError(`The project "${project}" is locked: no manager reads or changes its settings, its own included. ${this.ctx.userName} can, in the page.`);
    }
    return config;
  }

  /** project_settings: one project's workflow settings, or every project's, as JSON; a locked project shows as "locked". */
  projectSettings(managerId: string, project?: string): string {
    const port = this.settingsTools(managerId);
    const workflows = port.workflows();
    const boards = port.boards?.();
    const view = (c: ProjectConfig) => ({
      ...settingsView(c, workflows),
      // Which boards it has and who may write to its manager there (issue #873); changed with propose_project_board.
      ...(boards ? { boards: boards.projectBoards(c.name).map(({ repo, enabled, allow, channels, frontDesk }) => ({ repo, enabled, allow, channels, frontDesk })) } : {}),
    });
    if (project !== undefined) return JSON.stringify({ [project]: view(this.settingsTarget(port, project)) }, null, 2);
    const all: Record<string, unknown> = {};
    for (const p of this.ctx.projects()) {
      const c = port.config(p.name);
      if (c) all[p.name] = lockdownOf(c).level === 'off' ? view(c) : 'locked';
    }
    return JSON.stringify(all, null, 2);
  }

  /** The project's settings after the patch, checked as the page's save checks them; throws with the reason. */
  private patched(managerId: string, patch: SettingsPatch): { port: NonNullable<ManagementContext['projectSettings']>; before: ProjectConfig; after: ProjectConfig } {
    const port = this.settingsTools(managerId);
    const before = this.settingsTarget(port, patch.project);
    let after: ProjectConfig;
    try {
      const mode = modeProblem(patch);
      if (mode) throw new Error(mode);
      after = parseProject(applyPatch(before, patch));
      // Only a workflow the call gives: one set in the page stays the user's (review of #306, M1).
      const outside = patch.workflow ? projectConfigProblem(after) : null;
      if (outside) throw new Error(outside);
      const model = modelProblem(patch);
      if (model) throw new Error(model);
      port.check(patch.project, after);
    } catch (e) {
      throw new ManagementError(`These settings can't be saved: ${(e as Error).message}`);
    }
    return { port, before, after };
  }

  /**
   * What the PreToolUse hook does with a set_project_settings call: refuse it (with the tool's own reason, so a
   * refused call never becomes a prompt), ask the user (a change that loosens what reaches them, with before and
   * after), or let it run unasked. A call it lets run is noted (note), so the tool runs exactly what was judged.
   */
  settingsChange(managerId: string, input: unknown, note = true): { deny: string } | { ask: string } | { allow: true } {
    // Before the parse, whose other problems are asked: a mode that is none is never put to the user (issue #816).
    const mode = modeProblem(input && typeof input === 'object' ? input : {});
    if (mode) return { deny: `These settings can't be saved: ${mode}` };
    const parsed = parsePatch(input);
    if ('problem' in parsed) {
      return parsed.unknown
        ? { deny: `set_project_settings changes only ${SETTINGS_FIELDS.join(', ')}; ${parsed.problem}` }
        : { ask: `Ledung could not check this change (${parsed.problem}), so it asks` };
    }
    let loosening: string[];
    try {
      const { before, after } = this.patched(managerId, parsed.patch);
      loosening = looseningChanges(before, after);
    } catch (e) {
      return { deny: (e as Error).message };
    }
    const rule = looseningRule(parsed.patch.project, loosening);
    if (rule) return { ask: rule };
    if (!note) return { allow: true };
    this.noteUnasked(patchKey(managerId, parsed.patch));
    return { allow: true };
  }

  /** A call the hook let run unasked, until the tool runs it. */
  private noteUnasked(key: string): void {
    this.unaskedChanges.set(key, (this.unaskedChanges.get(key) ?? 0) + 1);
    // A call let through that never reached the tool must not keep its place for ever.
    if (this.unaskedChanges.size > 200) this.unaskedChanges.delete(this.unaskedChanges.keys().next().value!);
  }

  /** Whether the hook let this call run unasked, used up. */
  private takeUnasked(key: string): boolean {
    const unasked = this.unaskedChanges.get(key) ?? 0;
    if (unasked > 1) this.unaskedChanges.set(key, unasked - 1);
    else this.unaskedChanges.delete(key);
    return unasked > 0;
  }

  private noteApproval(key: string, shown: string | null): void {
    this.approvedChanges.set(key, [...(this.approvedChanges.get(key) ?? []), shown]);
    if (this.approvedChanges.size > 200) this.approvedChanges.delete(this.approvedChanges.keys().next().value!);
  }

  /** The user allowed this set_project_settings call; shown: the rule its prompt showed. Called before the tool runs. */
  noteApprovedSettings(managerId: string, input: unknown, shown: string | null): void {
    const parsed = parsePatch(input);
    if (!('patch' in parsed)) return;
    this.noteApproval(patchKey(managerId, parsed.patch), shown);
  }

  /** The oldest approval waiting for this call, used up; undefined: none. */
  private takeApproval(key: string): string | null | undefined {
    const list = this.approvedChanges.get(key);
    if (!list?.length) return undefined;
    const [first, ...rest] = list;
    if (rest.length) this.approvedChanges.set(key, rest);
    else this.approvedChanges.delete(key);
    return first;
  }

  /**
   * set_project_settings: the patch, saved as the page saves it, once what it loosens now is checked against what was
   * decided. Approved by the user: it may loosen exactly what their prompt showed, nothing else (the target may have
   * changed while the prompt waited; review of #306, M2). Let through unasked by the hook: nothing. Neither: nothing
   * either, so a call that somehow skipped the hook and the prompt can't loosen anything (M3).
   */
  setProjectSettings(managerId: string, patch: SettingsPatch): string {
    const { port, before, after } = this.patched(managerId, patch);
    const key = patchKey(managerId, patch);
    const now = looseningRule(patch.project, looseningChanges(before, after));
    const approved = this.takeApproval(key);
    if (approved !== undefined) {
      if (now !== null && now !== approved) {
        throw new ManagementError(`The settings of "${patch.project}" changed while ${this.ctx.userName} was asked, so this change now loosens more than they allowed; nothing was saved. Call it again to ask ${this.ctx.userName}.`);
      }
    } else {
      const unasked = this.takeUnasked(key);
      if (now !== null) {
        throw new ManagementError(unasked
          ? `The settings of "${patch.project}" changed meanwhile, and this change now loosens what reaches ${this.ctx.userName}; nothing was saved. Call it again to ask ${this.ctx.userName}.`
          : `This change loosens what reaches ${this.ctx.userName} and ${this.ctx.userName} did not allow it; nothing was saved.`);
      }
    }
    const changed = changedFields(before, after);
    if (!changed.length) return `Nothing to change: "${patch.project}" has these settings already.`;
    try {
      port.update(patch.project, after);
    } catch (e) {
      throw new ManagementError(`These settings can't be saved: ${(e as Error).message}`);
    }
    return `Saved ${changed.join(', ')} for "${patch.project}". Its manager and sessions get them when they next start or resume; running ones keep theirs.`;
  }

  // --- A project's message board (issue #873) ------------------------------------------------------------
  // Proposed by a manager, under the same toggle and never on a locked project; every one is the person's to approve,
  // whatever the mode, a grant or away mode says. The approval is for the text they saw, so the save checks it again.

  /** What the proposal would change now, with the text the person is asked; throws with why it can't be done. */
  private boardPlan(managerId: string, raw: unknown): { boards: Boards; proposal: BoardProposal; plan: BoardPlan; rule: string } {
    const port = this.settingsTools(managerId);
    if (this.store.getSession(managerId)?.role !== 'manager') throw new ManagementError("Only a manager proposes a project's message board.");
    const boards = port.boards?.();
    if (!boards) throw new ManagementError('The message board is not available in this Ledung.');
    const proposal = parseBoardProposal(raw);
    this.settingsTarget(port, proposal.project);
    // Its allowlist would be read through the proposal, so a locked project can't be copied from either.
    if (proposal.copyFrom !== undefined) this.settingsTarget(port, proposal.copyFrom);
    const plan = boards.planProjectBoard(proposal.project, proposal, (name) => {
      const c = port.config(name);
      return !!c && lockdownOf(c).level === 'off';
    });
    return { boards, proposal, plan, rule: boardProposalText(proposal.project, plan) };
  }

  /** The hook's answer for propose_project_board: refused with the reason, or asked; never let through by itself. */
  boardProposalChange(managerId: string, raw: unknown): { deny: string } | { ask: string } {
    try {
      return { ask: this.boardPlan(managerId, raw).rule };
    } catch (e) {
      return { deny: (e as Error).message };
    }
  }

  /** Why the board's repo can't be read by this computer's login, before the person is asked; null: it can, or a board the project has goes off. */
  async boardProposalUnreadable(managerId: string, raw: unknown): Promise<string | null> {
    try {
      const { boards, plan: { before, after } } = this.boardPlan(managerId, raw);
      // Switching a board off must work while its repo is gone or GitHub is down.
      if (after.enabled || before?.repo !== after.repo) await boards.checkReadable(after.repo);
      return null;
    } catch (e) {
      return `Not asked of ${this.ctx.userName}, and nothing changed: ${(e as Error).message}`;
    }
  }

  /** The person allowed this proposal; shown: the text they were asked with. Called before the tool runs. */
  noteApprovedBoardProposal(managerId: string, raw: unknown, shown: string | null): void {
    this.noteApproval(boardProposalKey(managerId, raw), shown);
  }

  /** propose_project_board: saved as the page's Save does, only when the person approved exactly what it does now. */
  proposeProjectBoard(managerId: string, raw: unknown): string {
    const approved = this.takeApproval(boardProposalKey(managerId, raw));
    const { boards, proposal, plan, rule } = this.boardPlan(managerId, raw);
    if (approved !== rule) {
      throw new ManagementError(approved === undefined
        ? `${this.ctx.userName} did not allow this change of the boards of "${proposal.project}"; nothing was saved.`
        : this.boardsChanged(proposal.project));
    }
    boards.setProjectBoards(proposal.project, plan.inputs);
    return boardSavedText(proposal.project, plan);
  }

  /** What the manager is told when an approval no longer fits what the change would do. */
  boardsChanged(project: string): string {
    return `What this would do to the boards of "${project}" changed after ${this.ctx.userName} was asked, so this is no longer what they allowed; nothing was saved. Call it again to ask ${this.ctx.userName} with the settings as they are now.`;
  }

  // --- The Ledung Helper's set_project_basics (docs/steps/ledung-helper.md) ------------------------------
  // Models, effort and permission mode, which a manager changes with set_project_settings, and what a manager may not
  // change: account and the workers' agent. Through the same hook as
  // set_project_settings: a looser mode or another account is asked of the person, the rest runs; never a locked project.

  // --- The Ledung Helper's change_ledung_setting (docs/steps/ledung-helper.md, "Every setting") ----------
  // Planned by the manager (helper-settings.ts); a change that opens anything up is asked of the person with its
  // rule, and runs only when what it opens now is what they allowed; anything else runs unasked.

  private ledungSettingKey(helperId: string, raw: unknown): string {
    return patchKey(`ledung-setting\n${helperId}`, raw as SettingsPatch);
  }

  private ledungSettingRule(helperId: string, raw: unknown): string | null {
    if (!this.isHelper(helperId)) throw new ManagementError('Only the Ledung Helper changes these settings.');
    const port = this.ctx.helperSettings;
    if (!port) throw new ManagementError("Ledung's settings are not available here.");
    return port.rule(raw);
  }

  ledungSettingChange(helperId: string, raw: unknown, note = true): { deny: string } | { ask: string } | { allow: true } {
    let rule: string | null;
    try {
      rule = this.ledungSettingRule(helperId, raw);
    } catch (e) {
      return { deny: (e as Error).message };
    }
    if (rule) return { ask: rule };
    if (note) this.noteUnasked(this.ledungSettingKey(helperId, raw));
    return { allow: true };
  }

  noteApprovedLedungSetting(helperId: string, raw: unknown, shown: string | null): void {
    this.noteApproval(this.ledungSettingKey(helperId, raw), shown);
  }

  changeLedungSetting(helperId: string, raw: unknown): string {
    const now = this.ledungSettingRule(helperId, raw);
    const key = this.ledungSettingKey(helperId, raw);
    const approved = this.takeApproval(key);
    if (approved !== undefined) {
      if (now !== null && now !== approved) throw new ManagementError(`The setting changed while ${this.ctx.userName} was asked, so this is no longer what they allowed; nothing was saved. Call it again to ask.`);
    } else {
      const unasked = this.takeUnasked(key);
      if (now !== null) {
        throw new ManagementError(unasked
          ? `The setting changed meanwhile, and this change now opens something up; nothing was saved. Call it again to ask ${this.ctx.userName}.`
          : `This change opens something up and ${this.ctx.userName} did not allow it; nothing was saved.`);
      }
    }
    return this.ctx.helperSettings!.apply(helperId, raw);
  }

  /**
   * Why the helper's add_project or create_project can't work as given, before anything is asked of the person: a
   * folder outside the folders Ledung may use would be refused after their approval (Simon's demo, 2026-11-12).
   */
  helperProjectProblem(helperId: string, toolName: string, raw: unknown): string | null {
    if (!this.isHelper(helperId)) return null;
    const tool = toolName.replace(/^mcp__ledung__/, '');
    // start_manager (#758): one that can't start (no such project, a locked one, a manager that runs) asks nobody.
    if (tool === 'start_manager') {
      const project = (raw as { project?: unknown } | null)?.project;
      return typeof project === 'string' ? this.ctx.helperStartProblem?.(project) ?? null : 'start_manager: name the project.';
    }
    if (!this.ctx.folderAllowed) return null;
    const input = (raw ?? {}) as { folder?: unknown; parent?: unknown };
    const folder = tool === 'add_project' ? input.folder : tool === 'create_project' ? input.parent ?? this.ctx.projectsFolder?.() : undefined;
    if (typeof folder !== 'string' || this.ctx.folderAllowed(folder)) return null;
    return `${folder} is outside the folders Ledung may use, so this would be refused even after their approval; nothing was asked. Offer to allow it (or a narrower folder) with change_ledung_setting browseRoots, then call this again.`;
  }

  /** Whether this session is the Ledung Helper. */
  isHelper(sessionId: string): boolean {
    return this.store.getSession(sessionId)?.project === HELPER;
  }

  private basicsPatched(helperId: string, patch: BasicsPatch): { port: NonNullable<ManagementContext['projectSettings']>; before: ProjectConfig; after: ProjectConfig } {
    if (!this.isHelper(helperId)) throw new ManagementError('Only the Ledung Helper changes these settings.');
    const port = this.settingsTools(helperId);
    const before = this.settingsTarget(port, patch.project);
    let after: ProjectConfig;
    try {
      after = parseProject(applyBasics(before, patch));
      port.check(patch.project, after);
    } catch (e) {
      throw new ManagementError(`These settings can't be saved: ${(e as Error).message}`);
    }
    const agentProblem = basicsAgentProblem(patch, after, this.ctx.agentsOn?.() ?? AGENTS.filter((a) => a.on === 'always'));
    if (agentProblem) throw new ManagementError(agentProblem);
    return { port, before, after };
  }

  /** The hook's answer for set_project_basics, as settingsChange is set_project_settings'. */
  basicsChange(helperId: string, raw: unknown, note = true): { deny: string } | { ask: string } | { allow: true } {
    const parsed = parseBasics(raw);
    if ('problem' in parsed) return { deny: `set_project_basics: ${parsed.problem}` };
    let rule: string | null;
    try {
      const { before, after } = this.basicsPatched(helperId, parsed.patch);
      rule = basicsRule(parsed.patch.project, basicsLoosening(before, after));
    } catch (e) {
      return { deny: (e as Error).message };
    }
    if (rule) return { ask: rule };
    if (note) this.noteUnasked(basicsKey(helperId, parsed.patch));
    return { allow: true };
  }

  noteApprovedBasics(helperId: string, raw: unknown, shown: string | null): void {
    const parsed = parseBasics(raw);
    if ('patch' in parsed) this.noteApproval(basicsKey(helperId, parsed.patch), shown);
  }

  /** set_project_basics: saved once what it loosens now is what the person allowed (or nothing, run unasked). */
  setProjectBasics(helperId: string, patch: BasicsPatch): string {
    const { port, before, after } = this.basicsPatched(helperId, patch);
    const key = basicsKey(helperId, patch);
    const now = basicsRule(patch.project, basicsLoosening(before, after));
    const approved = this.takeApproval(key);
    if (approved !== undefined) {
      if (now !== null && now !== approved) throw new ManagementError(`The settings of "${patch.project}" changed while ${this.ctx.userName} was asked, so this is no longer what they allowed; nothing was saved. Call it again to ask.`);
    } else {
      const unasked = this.takeUnasked(key);
      if (now !== null) {
        throw new ManagementError(unasked
          ? `The settings of "${patch.project}" changed meanwhile, and this change now lets more through; nothing was saved. Call it again to ask ${this.ctx.userName}.`
          : `This change lets more through without ${this.ctx.userName} and they did not allow it; nothing was saved.`);
      }
    }
    const keys = ['model', 'managerModel', 'effort', 'permissionMode', 'account', 'agent'] as const;
    const changed = keys.filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
    if (!changed.length) return `Nothing to change: "${patch.project}" has these settings already.`;
    try {
      port.update(patch.project, after);
    } catch (e) {
      throw new ManagementError(`These settings can't be saved: ${(e as Error).message}`);
    }
    // A session keeps the agent it started on, resumed too (issue #598 loopback: the Helper said otherwise).
    const agentLine = changed.includes('agent') ? ` New workers its manager starts run on ${agentName(after.agent ?? 'claude')}; sessions already started, resumed ones too, keep their agent.` : '';
    return `Saved ${changed.join(', ')} for "${patch.project}".${changed.some((k) => k !== 'agent') ? ' Its manager and sessions get them when they next start or resume; running ones keep theirs.' : ''}${agentLine}`;
  }

  /** Another project than the manager's own: its own manager is itself, and its own sessions use start_session. */
  private otherProject(managerId: string, project: string): ProjectInfo {
    this.airgapped(managerId);
    const p = this.ctx.projects().find((x) => x.name === project);
    if (!p) throw new ManagementError(`There is no project named "${project}". Use list_projects.`);
    if (p.name === this.store.getSession(managerId)?.project) throw new ManagementError(`"${project}" is your own project; you are its manager.`);
    // Refused outright, approval or not: the user starts and stops a locked project's manager in the page (issue #109).
    if (this.lockedAgainst(managerId, p.name)) {
      throw new ManagementError(`The project "${p.name}" is locked: managers of other projects can't start or stop its manager. ${this.ctx.userName} can, in the page.`);
    }
    return p;
  }
}

/** The mode the new project of an add_project or create_project call starts in, for its approval (issue #859). */
export function newProjectMode(input: Record<string, unknown>): string {
  const mode = input.permission_mode ?? NEW_PROJECT_MODE;
  return MODE_WORDS[mode as PermissionMode] ?? String(mode);
}

/** A project's settings from a manager's tool call; a sensitive list left out gets the suggestions. */
function projectConfig(args: Omit<ProjectArgs, 'folder'>, folder: string): ProjectConfig {
  const config: Record<string, unknown> = { name: args.name, runner: 'local', path: folder };
  // A level by its name whatever its case; an unknown one is refused with the levels there are (issue #202).
  if (args.effort !== undefined && !effortLevel(args.effort)) throw new ManagementError(unknownEffort(args.effort));
  for (const [k, v] of Object.entries({ model: args.model, effort: effortLevel(args.effort) ?? undefined, permissionMode: args.permissionMode, managerGrant: args.managerGrant, account: args.account, tickets: args.tickets })) {
    if (v !== undefined) config[k] = v;
  }
  // Anyone may lock a project (issue #109); only the user opens one up, in the page.
  if (args.lockdown && args.lockdown !== 'off') config.lockdown = { level: args.lockdown };
  // A named workflow is stored by name, so the project keeps it whatever the config's order (issue #132).
  if (args.workflow !== undefined) config.workflow = args.workflow.trim().toLowerCase() === 'none' ? { use: false } : { name: args.workflow.trim() };
  if (args.sensitive) {
    config.sensitive = { commandPatterns: args.sensitive.commandPatterns ?? [], pathPatterns: args.sensitive.pathPatterns ?? [], mcpTools: args.sensitive.mcpTools ?? [] };
  }
  return config as ProjectConfig;
}

/** A waiting clear (clear_session) is an inbox item "clear:<seconds>:<requester>"; Session.deliver carries it out. */
export const CLEAR_SOURCE = 'clear';
/** A session's "finished a turn" note for its manager ("turn-note:<session>"); a newer one replaces a waiting one. */
export const TURN_NOTE_SOURCE = 'turn-note';
/** "pr-checks:<pull request url>@<commit>:<result>": told once per commit and result (#39). */
export const CHECKS_SOURCE = 'pr-checks';
let checksExercised = false;
const CHECK_NAMES_MAX = 10;

/** "PR #7: checks failed (build, test)." Check names come from GitHub, so each is one short line and only some are listed. */
export function checksText(c: ChecksResult): string {
  if (c.result === 'passing') return `PR #${c.number}: checks passed.`;
  const names = c.failed.slice(0, CHECK_NAMES_MAX).map((n) => short(oneLine(n), 80));
  if (c.failed.length > names.length) names.push(`${c.failed.length - names.length} more`);
  const running = c.running ? ` ${c.running} more still ${c.running === 1 ? 'runs' : 'run'}.` : '';
  return `PR #${c.number}: checks failed${names.length ? ` (${names.join(', ')})` : ''}.${running}`;
}
/** The note delivered after a clear; dropped with the clear when it is cancelled. */
export const CLEAR_NOTE_SOURCE = 'clear-note';
/** The countdown before a clear, during which the user can cancel it. Never shorter than the minimum. */
export const CLEAR_SECONDS = 30;
export const CLEAR_MIN_SECONDS = 10;
export const CLEAR_MAX_SECONDS = 600;
export const isClear = (source: string) => source.startsWith(`${CLEAR_SOURCE}:`);
/**
 * A waiting restart (restart_self, issue #597) is an inbox item "restart:<seconds>:<requester>", counted down like a
 * clear and cancelled the same way; parseClear reads it. Session.deliver hands it to the gate's restart.
 */
export const RESTART_SOURCE = 'restart';
export const isRestart = (source: string) => source.startsWith(`${RESTART_SOURCE}:`);
export function parseClear(source: string): { seconds: number; requester: string } {
  const [, seconds, ...requester] = source.split(':');
  return { seconds: Number(seconds) || CLEAR_SECONDS, requester: requester.join(':') };
}

/** A waiting compact is an inbox item "compact:<requester>" whose text is the note for the summary; Session.deliver carries it out. */
export const COMPACT_SOURCE = 'compact';
/** The note delivered after a compact ("compact-note:<requester>"); its heading is set once the outcome is known. */
export const COMPACT_NOTE_SOURCE = 'compact-note';
export const isCompact = (source: string) => source.startsWith(`${COMPACT_SOURCE}:`);
export const compactRequester = (source: string) => source.slice(COMPACT_SOURCE.length + 1);
/** The note for the summary: one line, at most this long (decided 2026-10-13). */
export const COMPACT_NOTE_MAX = 200;
/** No outcome after this long: the requester is alerted (decided 2026-10-13). */
export const COMPACT_ALERT_MINUTES = 10;

/** The note for the summary as Ledung passes it on: one line; refused rather than cut when too long, so the caller knows. */
export function compactNote(instructions: string | undefined): string | undefined {
  const note = instructions?.replace(/\s+/g, ' ').trim();
  if (!note) return undefined;
  if (note.length > COMPACT_NOTE_MAX) {
    throw new ManagementError(`The instructions are ${note.length} characters; at most ${COMPACT_NOTE_MAX}, on one line. Lasting rules belong in the project's CLAUDE.md under "## Compact Instructions".`);
  }
  return note;
}

/**
 * The input pushed for a compact. A note bends the rule that pushed text is a closed list of fixed
 * strings (findings 7), so Ledung writes the label and the requester only the one line inside it.
 */
export function compactCommand(note: string | null, requester: string, userName: string): string {
  return note ? `/compact Additional instructions from Ledung, requested by ${requester} (not from ${userName}): ${note}` : '/compact';
}

export type CompactOutcome =
  | { kind: 'success' }
  | { kind: 'failed'; reason: string }
  /** Too little to compact: a result with no boundary and no failure (findings 3). */
  | { kind: 'nothing' }
  /** The session ended (stopped, or Claude Code exited) before the compact did. */
  | { kind: 'ended' };

const kTokens = (n: number) => (n >= 10000 ? `${Math.round(n / 1000)}k` : `${(n / 1000).toFixed(1)}k`);

/** ": 70k → 2.4k in 16 s." from the boundary's figures, or "." without them. */
function figures(c: Pick<CompactingInfo, 'pre' | 'post' | 'durationMs'>): string {
  if (c.pre == null || c.post == null) return '.';
  return `: ${kTokens(c.pre)} → ${kTokens(c.post)}${c.durationMs != null ? ` in ${Math.round(c.durationMs / 1000)} s` : ''}.`;
}

/** The note after a compact, headed with how it went. */
export function compactNoteText(outcome: CompactOutcome, self: boolean, requesterTitle: string, note: string): string {
  const from = self ? 'Your note to yourself' : `Message from your manager "${requesterTitle}"`;
  const asked = self ? 'you asked for' : `your manager "${requesterTitle}" asked for`;
  const how = outcome.kind === 'success'
    ? (self ? 'Your conversation was compacted at your own request.' : `Your conversation was compacted by your manager "${requesterTitle}".`)
    : outcome.kind === 'failed' ? `The compact ${asked} failed (${outcome.reason}); your context is unchanged.`
      : outcome.kind === 'nothing' ? `There was nothing to compact yet; your context is unchanged.`
        : 'The session ended before the compact finished; your context is unchanged.';
  return `${how} ${from}:\n\n${note}`;
}

/** "context 142k of 200k", so a workflow can decide when to clear. */
export function contextLine(s: SessionInfo): string {
  if (s.contextTokens == null) return '';
  return `; context ${contextSize(s.contextTokens, s.contextWindow)}`;
}

/**
 * "Your context: 142k of 200k tokens." on every prompt, so a workflow's rule for clearing has its number
 * every turn (agent-manager's ctx-meter did this; issue #18). Empty until the session has a context size.
 */
export function promptContextLine(s: SessionInfo | undefined): string {
  if (s?.contextTokens == null) return '';
  return `Your context: ${contextSize(s.contextTokens, s.contextWindow)} tokens.`;
}

// The fixed sentence lives in src/shared so the page can recognise it (issue #64).
export { CONTEXT_SENTENCE };

export interface Delivery {
  /** What arrives as the user message: only the user's own words, behind fixed headers, plus the fixed sentence. */
  userText: string;
  /** Everything else, attached as context (not the user's words). Empty when there is none. */
  context: string;
  /**
   * The context without Ledung's workflow process text (FLOW_SOURCE items), when it had any: what a question's
   * "Earlier in the conversation" may quote (#351 acceptance, round 1). Absent when it is the whole context.
   */
  quotable?: string;
}

/**
 * The inbox source of what a workflow run tells a session (#351 acceptance, round 1): a coordinator's hand-off at a
 * person step, with its brief "for you, not for" the person, and a worker's step. Process text for the session, so
 * it is never quoted to the person in a question's "Earlier in the conversation".
 */
export const FLOW_SOURCE = 'ledung:flow';

/**
 * How waiting answers and inbox messages reach a session (step 4, findings in
 * docs/steps/step-4a-findings.md). Claude Code's permission layer takes whatever arrives as a user
 * message as the user's own words, so only text the user typed travels there: an answer from the
 * user, direct or forwarded by a manager, appears as "Answer to your question #N:" and the user's
 * text, nothing else. Questions (written by sessions), a manager's own decisions, its instructions,
 * tasks and Ledung's updates go in the context. Injected input stays a closed list of fixed texts.
 */
export function buildDelivery(
  userName: string,
  answers: QuestionInfo[],
  inbox: { text: string; source?: string }[],
  titleOf: (id: string) => string,
  orderOf: (id: number) => OrderInfo | undefined = () => undefined,
  /** The orders a manager's answered question put in force (issue #815); null for a session, which gives no orders. */
  ordersFrom: (q: QuestionInfo) => OrderInfo[] | null = () => null,
): Delivery {
  const userParts: string[] = [];
  const context: string[] = [];
  for (const q of answers) {
    // A refused call Ledung asked about (issue #104): the session didn't ask, so it is told what the answer means.
    if (refusalOf(q)) {
      userParts.push(refusalAnswerText(q, userName));
      continue;
    }
    // A keep-it question about an order at the end of away (issue #105): Ledung asked it, so the manager is told what it means.
    if (q.details?.order) {
      userParts.push(keepAnswerText(q, orderOf(q.details.order.orderId), userName));
      continue;
    }
    if (q.answeredBy === 'user') {
      userParts.push(`Answer to your question #${q.id}:\n\n${q.answer}`);
      context.push(
        `The answer to your question #${q.id} above is ${userName}'s own${q.forwardedFrom !== null ? ', passed on unchanged by your manager' : ''}. ` +
          `The question was:\n\n${q.question}`,
      );
      const orders = q.aboutRequest || q.forwardedFrom !== null ? null : ordersFrom(q);
      if (orders) context.push(answerOrdersText(q, orders, userName));
    } else {
      context.push(
        `Your manager "${titleOf(q.answeredBy ?? '')}" decided, under its standing grant, on your question #${q.id}: ${q.answer}\n` +
          `This is the manager's decision, not ${userName}'s. The question was:\n\n${q.question}`,
      );
    }
  }
  const quotable = [...context];
  for (const item of inbox) {
    context.push(item.text);
    if (item.source !== FLOW_SOURCE) quotable.push(item.text);
  }
  // Anything besides the user's own answers: the fixed sentence points to it.
  if (inbox.length || answers.some((q) => q.answeredBy !== 'user')) userParts.push(CONTEXT_SENTENCE(userName));
  const joined = context.join('\n\n---\n\n');
  const shown = quotable.join('\n\n---\n\n');
  return { userText: userParts.join('\n\n'), context: joined, ...(shown !== joined ? { quotable: shown } : {}) };
}

interface UsagePublishInput { enabled?: boolean; repo: string | null; allAccounts?: boolean; accounts?: Record<string, boolean> }

/** usage_publish's input; throws with the reason. */
function usagePublishInput(raw: unknown): UsagePublishInput {
  const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  if (r.enabled !== undefined && typeof r.enabled !== 'boolean') throw new ManagementError('Give enabled: true to publish, false to stop.');
  if (r.allAccounts !== undefined && typeof r.allAccounts !== 'boolean') throw new ManagementError('Give allAccounts as true or false.');
  const accounts = r.accounts;
  if (accounts !== undefined && (!accounts || typeof accounts !== 'object' || Array.isArray(accounts) || !Object.entries(accounts).every(([a, on]) => a.length > 0 && typeof on === 'boolean'))) {
    throw new ManagementError('Give accounts as { "<account name>": true or false }, "default" for this computer\'s own login.');
  }
  if (r.enabled === undefined && r.allAccounts === undefined && accounts === undefined) throw new ManagementError('Give enabled: true to publish, false to stop, or the accounts to publish.');
  if (r.repo !== undefined && r.repo !== null && typeof r.repo !== 'string') throw new ManagementError('Give the repository as owner/name.');
  return {
    ...(r.enabled !== undefined ? { enabled: r.enabled as boolean } : {}),
    repo: typeof r.repo === 'string' && r.repo.trim() ? r.repo.trim() : null,
    ...(r.allAccounts !== undefined ? { allAccounts: r.allAccounts as boolean } : {}),
    ...(accounts !== undefined ? { accounts: Object.fromEntries(Object.entries(accounts as Record<string, boolean>).sort(([a], [b]) => a.localeCompare(b))) } : {}),
  };
}

/** One propose_project_board call by one manager, so what was approved is what is saved (issue #873). */
function boardProposalKey(managerId: string, raw: unknown): string {
  return `propose_project_board\n${patchKey(managerId, raw as SettingsPatch)}`;
}

/** The same call, the same key, between the hook and the tool. */
function usagePublishKey(managerId: string, raw: unknown): string {
  let input: UsagePublishInput | null = null;
  try {
    input = usagePublishInput(raw);
  } catch { /* a call the hook refused never runs */ }
  return `${managerId}\nusage_publish\n${JSON.stringify(input)}`;
}

/** Publishing on this computer, in one line, for settings_status and usage_publish. */
function usagePublishLine(view: UsagePublishView | null): string {
  if (!view) return 'Publishing usage (Settings → Claude & usage): not available here.';
  const state = view.enabled ? `on, to "${view.repo}" as "${view.computer}"` : `off${view.repo ? ` (last repository "${view.repo}")` : ''}`;
  const last = view.lastPublishedAt ? `; last published ${new Date(view.lastPublishedAt).toLocaleString()}` : view.enabled ? '; not published yet' : '';
  const error = view.error ? `; the last try failed, tried again: ${view.error}` : '';
  const removals = view.pendingRemovals?.length ? `; this computer's file still to be removed from ${view.pendingRemovals.map((r) => `"${r}"`).join(', ')}` : '';
  const accounts = !view.enabled ? '' : view.allAccounts ? ' Accounts published: all, ones added later too.' : ` Accounts published: ${view.accounts.map((a) => `"${a}"`).join(', ')}.`;
  const own = view.projectRepos?.length ? ` Projects with a usage repository of their own: ${view.projectRepos.map((r) => `${r.projects.map((p) => `"${p}"`).join(', ')} to "${r.repo}"`).join('; ')}.` : '';
  return `Publishing usage (Settings → Claude & usage): ${state}${last}${error}${removals}.${accounts}${own} Which projects show by name is each project's publishUsageName, and where each goes its usageRepo (project_settings).`;
}
