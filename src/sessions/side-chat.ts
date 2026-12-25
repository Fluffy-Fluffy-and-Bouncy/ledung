// Ask about this (issue #575, docs/steps/side-chat.md; Simon approved the design 2026-12-15): a side chat on a question,
// a fork of the Claude Code conversation that asked it, so the person can ask what it means without anything reaching
// that session. The fork starts on the person's first message, at the ask_user call's result (resumeSessionAt), and can
// only read: Read, Grep and Glob inside the asker's folder, no MCP servers, plugins, hooks or settings of the person's.
// It is not a session: no sessions row, no inbox, no manager, no prompts or questions. Its host runs one turn at a time
// and ends with it; the next message resumes the fork.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { query as sdkQuery, type Options, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { connectHost, hostsDir, type HostConnection } from '../host/client.ts';
import type { Runner } from '../runners/runner.ts';
import { conversationId, type QuestionInfo, type ServerEvent, type SideChatAnswer, type SideChatInfo, type StoredMessage } from '../shared/protocol.ts';
import { isAskUser } from '../shared/quiet-reply.ts';
import { requestModel, type RequestModel } from '../shared/requests.ts';
import type { SideChatRow, Store } from '../store/store.ts';
import { UsageRecorder, type SessionFacts } from '../usage/recorder.ts';
import { folderFs, rethrowHeld } from '../platform/folder-fs.ts';

/** Claude Code's built-in tools a side chat keeps (choice 1): reading only. */
export const SIDE_CHAT_TOOLS = ['Read', 'Grep', 'Glob'];
/** At most this many side chats reply at once on this computer; the next waits for a free place. */
export const SIDE_CHAT_MAX = 3;
/** How far a manager's passed-on question is followed back to the session that wrote it. */
const ASKER_HOPS = 5;
/** Claude Code's tool a turn with a JSON schema answers through (issue #713): allowed in Use as answer's turn only. */
export const STRUCTURED_OUTPUT_TOOL = 'StructuredOutput';
/** The longest answer text Use as answer puts into the form. */
const ANSWER_TEXT_MAX = 4000;
/** The longest message the person sends. */
export const SIDE_CHAT_TEXT_MAX = 8000;
/** How often a streaming reply is sent to the page. */
const STREAM_EVERY_MS = 150;

/** How long a new question's snapshot waits for the ask_user result to be stored and written (issue #781). */
const SNAPSHOT_WAIT_MS = 60_000;
const SNAPSHOT_EVERY_MS = 500;
/** Said in the side chat when it forks the asker's current state instead of the moment it asked (issue #781). */
export const FROM_SUMMARY_NOTE = 'The session has compacted since it asked, so this side chat starts from its summary, not the exact moment.';
/** Snapshots run unawaited: a failure is logged, never left to end Ledung (code review of #781, finding 1). */
export function logSnapshotFailure(e: unknown): void {
  console.error(`Question snapshots: ${(e as Error)?.message ?? String(e)}`);
}
/** Claude Code's refusal of a fork point that isn't in the conversation it loaded (Simon's case in issue #781). */
const NO_MESSAGE = /no message found with message\.uuid/i;

export class SideChatError extends Error {}

/**
 * The question that was written by the session to fork: the question itself, or, for one a manager passed on
 * (about_question), the one it is about, followed up to ASKER_HOPS links. A manager's question about its own work is its own.
 */
export function askingQuestion(q: QuestionInfo, getQuestion: (id: number) => QuestionInfo | undefined): QuestionInfo {
  let at = q;
  for (let i = 0; i < ASKER_HOPS && at.aboutQuestion !== null; i++) {
    const next = getQuestion(at.aboutQuestion);
    if (!next) break;
    at = next;
  }
  return at;
}

/**
 * Where the fork starts (choice 5): the uuid of the ask_user call's result that made question #`questionId`, and the
 * conversation it is in (a /clear since starts another one), in a session's stored messages around its question marker.
 * The result, not the call, so no call is left without its result. Null when it can't be found: a question Ledung wrote
 * for the session, or an older history; the fork then takes the asker's current state.
 */
export function forkPoint(messages: StoredMessage[], questionId: number): { conversation: string; uuid: string } | null {
  const at = messages.findIndex((m) => m.kind === 'question' && m.data?.questionId === questionId);
  if (at < 0) return null;
  // The ask_user call the marker came from: the last one before it in the main thread.
  let call: string | null = null;
  for (let i = at; i >= 0 && !call; i--) {
    const d = messages[i]!.data;
    if (messages[i]!.kind !== 'sdk' || d?.type !== 'assistant' || d.parent_tool_use_id) continue;
    const blocks = Array.isArray(d.message?.content) ? d.message.content : [];
    for (const b of blocks) if (b?.type === 'tool_use' && typeof b.name === 'string' && isAskUser(b.name)) call = String(b.id);
  }
  if (!call) return null;
  for (let i = 0; i < messages.length; i++) {
    const d = messages[i]!.data;
    if (messages[i]!.kind !== 'sdk' || d?.type !== 'user' || !Array.isArray(d.message?.content)) continue;
    if (!d.message.content.some((b: any) => b?.type === 'tool_result' && b.tool_use_id === call)) continue;
    return typeof d.uuid === 'string' && typeof d.session_id === 'string' ? { conversation: d.session_id, uuid: d.uuid } : null;
  }
  return null;
}

/** The paths a read names, by its tool's input: a file or folder, and a glob pattern. */
function readTargets(toolName: string, input: Record<string, unknown>): { paths: string[]; patterns: string[] } {
  const s = (v: unknown) => (typeof v === 'string' && v.trim() ? [v] : []);
  if (toolName === 'Read') return { paths: typeof input.file_path === 'string' ? [input.file_path] : [''], patterns: [] };
  if (toolName === 'Grep') return { paths: s(input.path), patterns: s(input.glob) };
  if (toolName === 'Glob') return { paths: s(input.path), patterns: s(input.pattern) };
  return { paths: [], patterns: [] };
}

/**
 * Why a side chat's tool call is refused, or null when it may run (#575 check 6): only Read, Grep and Glob, and only
 * inside `folder`, the asker's working folder (the folder check of files.ts, by the path's form: a container's is
 * POSIX). `real` resolves a link on this computer, so a link inside the folder can't lead out of it; null for a container.
 */
export function sideChatToolProblem(toolName: string, input: Record<string, unknown>, folder: string, real: ((p: string) => string | null) | null = null): string | null {
  if (!SIDE_CHAT_TOOLS.includes(toolName)) return `A side chat can only read (${SIDE_CHAT_TOOLS.join(', ')}); it can't change anything or reach the session.`;
  const p = folder.startsWith('/') ? path.posix : path.win32;
  const outside = 'A side chat reads only inside the folder of the session that asked.';
  const inside = (root: string, target: string) => {
    const rel = p.relative(root, target);
    return !rel.startsWith('..') && !p.isAbsolute(rel);
  };
  const { paths, patterns } = readTargets(toolName, input);
  for (const raw of paths) {
    if (!raw.trim()) return 'Give the file to read.';
    const target = p.resolve(folder, raw);
    if (!inside(folder, target)) return outside;
    if (real) {
      let root: string | null;
      let there: string | null;
      try {
        root = real(folder);
        there = real(target);
      } catch (e) {
        // Where a link leads can't be told now (issue #840): refused, since the read may go through later.
        return `That can't be read now: ${(e as Error).message}`;
      }
      if (root && there && !inside(root, there)) return outside;
    }
  }
  // A pattern is taken from the folder: one that names another place, or climbs out, is refused.
  for (const pattern of patterns) {
    if (p.isAbsolute(pattern) || /^[A-Za-z]:/.test(pattern) || pattern.split(/[\\/]/).includes('..') || pattern.startsWith('~')) return outside;
  }
  return null;
}

/** The real path of something on this computer, or null when it isn't there; throws when its folder doesn't answer (issue #840). */
export function realPathOrNull(p: string): string | null {
  try {
    return folderFs.realpathSync(p);
  } catch (e) {
    rethrowHeld(e);
    return null;
  }
}

/** A read as the one quiet line the side chat shows ("Read src/server/server.ts"). */
export function toolLine(toolName: string, input: Record<string, unknown>, folder: string): string {
  const p = folder.startsWith('/') ? path.posix : path.win32;
  const shown = (v: unknown) => {
    if (typeof v !== 'string' || !v) return '';
    const rel = p.relative(folder, p.resolve(folder, v));
    return (rel && !rel.startsWith('..') ? rel : v).split('\\').join('/');
  };
  if (toolName === 'Read') return `Read ${shown(input.file_path)}`;
  if (toolName === 'Grep') return `Searched for "${String(input.pattern ?? '')}"${input.path ? ` in ${shown(input.path)}` : ''}`;
  if (toolName === 'Glob') return `Listed ${String(input.pattern ?? '')}${input.path ? ` in ${shown(input.path)}` : ''}`;
  // Anything else is refused before it runs (sideChatToolProblem); said so, not shown as if it ran.
  return `Tried ${toolName}: refused, a side chat can only read`;
}

/** What the fork is told about itself, appended to Claude Code's system prompt. */
export function sideChatSystem(who: string, questionId: number): string {
  return [
    // Acceptance round 1 of #701: a Haiku fork took itself for the asker, said its Ledung tools had disconnected and
    // tried to write; so who it is comes first, here and in every user turn (firstPrompt, followUpPrompt).
    `You are a side chat (Ledung's "Ask about this"): a read-only copy of a session's conversation, forked when it asked question #${questionId}. You are not that session, and nothing you say reaches it. Its Ledung tools are gone on purpose; they didn't disconnect. ${who} is reading that question in Ledung's Waiting for you and asks you about it.`,
    `Explain plainly and briefly; ${who} may be on a phone. You can only read files (Read, Grep, Glob) inside the project folder. You can't change anything, run commands, ask questions, start sessions or message anyone, and you can't send anything to the session that asked yourself: don't offer to do things or try to.`,
    // Issue #701: the fork told the person to type a note into the session's chat by hand; since #713 the side chat ends
    // in one button, Use as answer, which has you write the answer into the question's own form.
    `When ${who} has made up their mind, they press **Use as answer** under the side chat: you are then asked to write the answer, and it goes into the question's own answer form for ${who} to check and send. Never tell ${who} to type anything into the session's chat by hand.`,
  ].join('\n');
}

/**
 * Who the fork is and how a note gets to the asker, said in the user turn too (acceptance round 1 of #701): Haiku
 * passed over the appended system text. Only sent to the fork; the page shows the person's own words.
 */
export function sideChatReminder(who: string): string {
  return `[Side chat: you are a read-only copy of the session that asked, not that session. Your tools didn't disconnect: you only have Read, Grep and Glob, so don't try to write, run or send anything. Once ${who} has decided, they press **Use as answer**, which puts the answer into the question's own form.]`;
}

/** The first message: who the fork is, the question as the person sees it, then their words. */
export function firstPrompt(who: string, q: QuestionInfo, text: string): string {
  return `${sideChatReminder(who)}\n\n${who} is reading your question #${q.id} in Waiting for you and asks you about it here, in a side chat.\n\nThe question as ${who} sees it:\n\n<question>\n${q.question}\n</question>\n\n${who}: ${text}`;
}

/** Every later message: the short reminder, then the person's words. */
export function followUpPrompt(who: string, text: string): string {
  return `${sideChatReminder(who)}\n\n${who}: ${text}`;
}

/** A failure in plain words for the side chat's box (`lead`: what couldn't be done). */
export function plainError(message: string, lead = "The side chat couldn't reply"): string {
  // Never Claude Code's own words for it (issue #781, Done 4); the fallbacks normally get past it.
  if (NO_MESSAGE.test(message)) return `${lead}: the moment the session asked can't be found in its conversation.`;
  if (/no conversation found|session.*not found|could not find.*session/i.test(message)) return "The asking session's conversation can't be found, so there is nothing to fork.";
  if (/not logged in|login|authenticat|401/i.test(message)) return `The fork couldn't sign in to Claude: ${message}`;
  return `${lead}: ${message}`;
}

/** A decision's key as the fork is told it: an ordinary question's one decision has none (""). */
const decisionName = (key: string) => (key === '' ? 'question' : key);

/**
 * The JSON schema of Use as answer's output (issue #713): one pick per decision with options, the sign-off when the
 * question has one, and the text. A pick may be null (not settled), so nothing is forced.
 */
export function answerSchema(m: RequestModel): Record<string, unknown> {
  const decisions = m.decisions.filter((x) => x.options.length);
  const properties: Record<string, unknown> = {
    text: { type: 'string', description: 'The answer text: what the person concluded or wants, short, as their answer to the session that asked.' },
  };
  if (decisions.length) {
    properties.picks = {
      type: 'array',
      items: {
        type: 'object',
        properties: { decision: { type: 'string', enum: decisions.map((x) => decisionName(x.key)) }, option: { type: ['string', 'null'] } },
        required: ['decision', 'option'],
        additionalProperties: false,
      },
    };
  }
  if (m.signOff) properties.signOff = { type: ['string', 'null'], enum: ['accept', 'changes', null] };
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

/** Use as answer's hidden turn (issue #713): the question's form as the fork must fill it, and how. */
export function answerPrompt(who: string, q: QuestionInfo, m: RequestModel): string {
  const form: string[] = [];
  for (const x of m.decisions) {
    if (!x.options.length) continue;
    const title = x.key === '' ? 'The question\'s options' : `Decision "${x.key}": ${x.title}`;
    form.push(`${title} (decision "${decisionName(x.key)}"):\n${x.options.map((o) => `- option "${o.key}": ${o.label}`).join('\n')}`);
  }
  if (m.signOff) form.push('A sign-off: "accept" (Accepted) or "changes" (Changes needed). With "changes", the text says what to change.');
  return [
    `[Side chat: ${who} pressed **Use as answer**. Write ${who}'s answer to question #${q.id} from this side chat; it goes into the question's answer form, where ${who} checks it and sends it. Nothing is sent now, and this message isn't shown in the side chat.]`,
    '',
    form.length ? `The form:\n\n${form.join('\n\n')}` : 'The form has no options to pick: only the text.',
    '',
    'Fill it in:',
    ...(form.length
      ? [
        `- Pick what ${who} settled on in this side chat, decision by decision.`,
        // Issue #719: Simon asked the fork "what do you think we should do?", pressed Use as answer, and nothing was
        // picked; pressing the button without objecting is taking the recommendation.
        `- If, in this side chat (in a reply to ${who}), you recommended an option (or, for the sign-off, Accepted or Changes needed) and ${who} didn't disagree after it, pressing Use as answer is ${who} taking your recommendation: pick it.`,
        // Review of #719: the fork's history holds the ask_user call that made the question, with the asker's own pick
        // (opinions, recommended, reviewer); read as "you recommended", it would be picked without Simon choosing it.
        `- The question's own recommendation (the asker's pick in the question, its opinions or reviewer) isn't a recommendation ${who} took: only what you recommended in this side chat counts.`,
        `- If ${who} chose differently after your recommendation (for example "no, I'd rather a"), ${who}'s choice wins.`,
        `- If ${who} didn't decide and you recommended nothing for a decision or the sign-off, give null for it: never guess.`,
      ]
      : []),
    `- The text: what ${who} concluded or wants, in a few short sentences, written as ${who}'s answer to the session that asked. When ${who} took your recommendation, give its reasons as ${who}'s own, in ${who}'s voice (e.g. "Go with this: …"), never as "the side chat recommends". With Changes needed, say what to change. Add anything from the files you read that the session needs for it. Don't retell the conversation or repeat the picked option's name.`,
    // Try-out of #713: Haiku's text said "the side chat cannot run git"; the session reading it knows of no side chat.
    `- Never mention the side chat, a fork or copy, any button, or what you can or can't do here: the session reads it as ${who}'s own answer.`,
    `- Write it in the language ${who} used in this side chat.`,
    '',
    'Give it as the structured output.',
  ].join('\n');
}

/**
 * What the fork wrote, checked against the form (issue #713): a pick for a decision the question doesn't have, or an
 * option it doesn't offer, is left out (left unpicked); a sign-off only on a question that has one. `raw` is the
 * structured output, or the reply's text when Claude Code gave none (a JSON object in it is read).
 */
export function parseAnswer(m: RequestModel, raw: unknown): SideChatAnswer {
  let data = raw;
  if (typeof data === 'string') {
    const at = data.indexOf('{');
    const end = data.lastIndexOf('}');
    try {
      data = at >= 0 && end > at ? JSON.parse(data.slice(at, end + 1)) : null;
    } catch {
      data = null;
    }
  }
  const d = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {};
  const picks: Record<string, string> = {};
  for (const p of Array.isArray(d.picks) ? d.picks : []) {
    if (!p || typeof p !== 'object') continue;
    const { decision, option } = p as Record<string, unknown>;
    const x = m.decisions.find((y) => decisionName(y.key) === decision);
    if (x && typeof option === 'string' && x.options.some((o) => o.key === option)) picks[x.key] = option;
  }
  const signOff = m.signOff && (d.signOff === 'accept' || d.signOff === 'changes') ? d.signOff : null;
  const text = typeof d.text === 'string' ? d.text.trim().slice(0, ANSWER_TEXT_MAX) : '';
  return { picks, signOff, text };
}

/** What a question's side chat hosts' ids start with (#575, code review of fix round 2). */
export function sideChatHostId(questionId: number): string {
  return `side-chat-${questionId}`;
}

/**
 * The id one turn's fork runs under, from that turn's host id: in a container it is the tag its processes, pid file and
 * stop go by. One per turn, so a turn's delayed stop can't delete the next turn's pid file; it ends in a separator, as a
 * `!` command's tag does, since the stop matches the tag as a prefix and side chat 5's must not reach 57's (code review
 * round 2 of fix round 3).
 */
export function sideChatRunId(hostId: string): string {
  return `${hostId}-`;
}

/** Deletes the logs of a side chat's earlier hosts, all but `keep`'s; one a host still writes to stays. */
function dropHostLogs(questionId: number, keep?: string): void {
  const prefix = `${sideChatHostId(questionId)}-`;
  let dir: string;
  let names: string[];
  try {
    dir = hostsDir();
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith('.log') || name === `${keep}.log`) continue;
    if (!/^\d+\.log$/.test(name.slice(prefix.length))) continue;
    try {
      fs.unlinkSync(path.join(dir, name));
    } catch {
      // Still open, or already gone.
    }
  }
}

/**
 * Where a question's snapshot is made and removed (issue #781): the asker's runner and Claude Code folder, so a container
 * project's copy is made in the container. Ids are Claude Code conversation ids.
 */
export interface ConversationCopies {
  /** Copies `from` up to and including entry `upTo` as conversation `to`; false when `upTo` isn't written yet. */
  copy(askerId: string, from: string, upTo: string, to: string): Promise<boolean>;
  /** Deletes copy `id`, only that. */
  remove(askerId: string, id: string): Promise<void>;
}

/** Where a first message forks from (issue #781): the snapshot, the live conversation at the moment, or its current state. */
interface ForkStart {
  kind: 'snapshot' | 'asked' | 'now';
  resume: string;
  at: string | null;
}

/** What a fork of one session runs with: the asker's runner, folder, account, model, effort, lockdown and Claude program. */
export interface SideChatLaunch {
  runner: Runner;
  model?: string;
  effort?: string;
  /** The environment before the runner's sessionEnv: the asker's account login, lockdown level B's cut. */
  env: Record<string, string | undefined>;
  /** Flag settings: Ledung's boundary, other projects' locked folders, level B's airgap. */
  settings?: Record<string, unknown>;
  /** The Claude Code program, as the asker last ran (undefined: the SDK's own). */
  program?: string;
  /** For usage, recorded under the asker (choice 4). */
  facts: SessionFacts;
  /** The asker's context in tokens, for the box's header. */
  contextTokens: number | null;
}

export interface SideChatDeps {
  store: Store;
  publish: (event: ServerEvent) => void;
  userName: () => string;
  /** Why the question's side chat can't be used, or null (a Codex session, the helper, a question Ledung wrote…). */
  unavailable: (q: QuestionInfo, asker: QuestionInfo) => string | null;
  /** What a fork of the session runs with; throws a readable error. */
  /** `runId`: the id this turn's fork runs under (sideChatRunId), never the asker's. */
  launchFor: (askerId: string, runId: string) => Promise<SideChatLaunch>;
  /** The asker's context in tokens, as Ledung last saw it. */
  contextOf: (askerId: string) => number | null;
  /**
   * A streamed reply's text so far with locked secrets' values blanked, and an end that may be the start of one left
   * off (code review round 3 of #575): the fork resumes the asker's conversation, where Claude saw the values. What is
   * stored is blanked by the store.
   */
  blank: (text: string) => string;
  /** Opens Claude Code; a test passes a stand-in. */
  query?: typeof sdkQuery;
  /** Starts its host; a test passes a stand-in. */
  connect?: typeof connectHost;
  /** Makes and removes questions' snapshots (issue #781); left out: none are made. */
  copies?: ConversationCopies;
  /** How long a snapshot waits for the ask_user result, and how often it looks; a test passes short ones. */
  snapshotWait?: { totalMs: number; everyMs: number };
}

interface Running {
  stage: 'starting' | 'waiting' | 'replying';
  connection: HostConnection | null;
  close: (() => void) | null;
  stopped: boolean;
  stream: string;
  lastStream: number;
  streamTimer: NodeJS.Timeout | null;
  /** Use as answer's turn (issue #713): its schema; nothing of it is shown or kept as a message. */
  answer?: { schema: Record<string, unknown>; output: unknown };
  /** The fork has shown something this turn: a failure after that is not a failed start, so nothing else is tried. */
  produced?: boolean;
}

/** Every question's side chat: started, sent to, ended. */
export class SideChats {
  private readonly deps: SideChatDeps;
  private readonly running = new Map<number, Running>();
  /** The person's last words as typed, kept only while trying them again may be needed. */
  private readonly typed = new Map<number, string>();
  private readonly line: (() => void)[] = [];
  /** Questions whose snapshot is being made. */
  private readonly snapshotting = new Set<number>();

  constructor(deps: SideChatDeps) {
    this.deps = deps;
  }

  /** The side chat of a question as the page shows it. */
  info(questionId: number): SideChatInfo {
    const { store } = this.deps;
    const q = store.getQuestion(questionId);
    if (!q) throw new SideChatError('There is no such question.');
    const row = store.sideChat(questionId);
    const asker = askingQuestion(q, (id) => store.getQuestion(id));
    const askerId = row?.askerId ?? asker.sessionId;
    const run = this.running.get(questionId);
    return {
      questionId,
      status: row?.status ?? 'none',
      askerId,
      busy: run ? run.stage : null,
      answering: !!run?.answer,
      forkedAt: row ? (row.forkAt ? 'asked' : 'now') : null,
      contextTokens: this.deps.contextOf(askerId),
      unavailable: row ? null : this.deps.unavailable(q, asker),
      messages: row ? store.sideChatMessages(questionId) : [],
    };
  }

  private changed(questionId: number): void {
    this.deps.publish({ type: 'sideChat', chat: this.info(questionId) });
  }

  /** Whether a question may be talked about: open and the person's (all refuse otherwise, design "Security"). */
  private openQuestion(questionId: number): QuestionInfo {
    const q = this.deps.store.getQuestion(questionId);
    if (!q) throw new SideChatError('There is no such question.');
    if (q.status !== 'open') throw new SideChatError(`Question #${questionId} is ${q.status}: its side chat has ended.`);
    if (q.addressedTo !== 'user') throw new SideChatError(`Question #${questionId} went to a manager, not to you.`);
    return q;
  }

  /**
   * The person's message (`again`: try the last one again after an error, without writing it twice). The first one
   * starts the fork; the rest go to the same fork. Refused while a reply is under way (#575 check 10).
   */
  send(questionId: number, text: string, again = false): SideChatInfo {
    const { store } = this.deps;
    const q = this.openQuestion(questionId);
    if (this.running.has(questionId)) throw new SideChatError('A reply is still coming: wait for it, then send.');
    let words = text.trim();
    if (again) {
      // Only after a reply that failed (code review note 2): a good reply is not asked again.
      const said = store.sideChatMessages(questionId);
      const last = said.filter((m) => m.kind === 'simon').at(-1);
      if (!last || said.at(-1)?.kind !== 'error') throw new SideChatError('There is nothing to try again.');
      // The stored text has locked values blanked, so the words as typed are sent again when Ledung still has them
      // (code review round 4 of #575, small point).
      words = this.typed.get(questionId) ?? last.text;
    }
    if (!words) throw new SideChatError('The message is empty.');
    if (words.length > SIDE_CHAT_TEXT_MAX) throw new SideChatError(`The message is longer than ${SIDE_CHAT_TEXT_MAX} characters.`);
    let row = store.sideChat(questionId);
    if (row?.status === 'ended') throw new SideChatError('This side chat has ended.');
    if (!row) {
      const asker = askingQuestion(q, (id) => store.getQuestion(id));
      const why = this.deps.unavailable(q, asker);
      if (why) throw new SideChatError(why);
      const point = forkPoint(store.messagesAroundQuestion(asker.sessionId, asker.id), asker.id);
      const info = store.getSession(asker.sessionId);
      const conversation = point?.conversation ?? (info ? conversationId(info) : null);
      if (!conversation) throw new SideChatError("The asking session's conversation can't be found, so there is nothing to fork.");
      store.createSideChat({ questionId, askerId: asker.sessionId, conversation, forkAt: point?.uuid ?? null });
      row = store.sideChat(questionId)!;
    }
    if (!again) {
      store.addSideChatMessage(questionId, 'simon', words);
      this.typed.set(questionId, words);
    }
    const run: Running = { stage: 'waiting', connection: null, close: null, stopped: false, stream: '', lastStream: 0, streamTimer: null };
    this.running.set(questionId, run);
    const first = !row.forkId;
    const asked = askingQuestion(q, (id) => store.getQuestion(id));
    const prompt = first ? firstPrompt(this.deps.userName(), asked, words) : followUpPrompt(this.deps.userName(), words);
    void this.inLine(run).then(() => (run.stopped ? null : this.reply(questionId, row!, asked.id, run, prompt)))
      .then((failed) => { if (failed && !run.stopped) store.addSideChatMessage(questionId, 'error', plainError(failed)); })
      .catch((e) => { if (!run.stopped) store.addSideChatMessage(questionId, 'error', plainError((e as Error).message)); })
      .finally(() => {
        if (store.sideChatMessages(questionId).at(-1)?.kind !== 'error') this.typed.delete(questionId);
        this.done(questionId, run);
      });
    this.changed(questionId);
    return this.info(questionId);
  }

  /** A turn has ended: its place is free for the next one waiting. */
  private done(questionId: number, run: Running): void {
    this.running.delete(questionId);
    if (run.streamTimer) clearTimeout(run.streamTimer);
    this.deps.publish({ type: 'sideChatStream', questionId, text: '' });
    this.changed(questionId);
    this.line.shift()?.();
  }

  /**
   * Use as answer (issue #713): one more turn of the fork, hidden, that writes the answer from the whole side chat as
   * structured output, checked against the question's form. Nothing is sent and nothing is kept as a message: the page
   * puts it into the form. A failure is thrown in plain words, for the button.
   */
  async answer(questionId: number): Promise<SideChatAnswer> {
    const { store } = this.deps;
    const q = this.openQuestion(questionId);
    if (this.running.has(questionId)) throw new SideChatError('A reply is still coming: wait for it, then press Use as answer.');
    const row = store.sideChat(questionId);
    if (row?.status === 'ended') throw new SideChatError('This side chat has ended.');
    if (!row?.forkId) throw new SideChatError('Ask something first: the answer is written from the side chat.');
    const m = requestModel(q);
    const run: Running = { stage: 'waiting', connection: null, close: null, stopped: false, stream: '', lastStream: 0, streamTimer: null, answer: { schema: answerSchema(m), output: undefined } };
    this.running.set(questionId, run);
    this.changed(questionId);
    const lead = "Couldn't write the answer";
    try {
      await this.inLine(run);
      if (run.stopped) throw new SideChatError('This side chat has ended.');
      let failed: string | null;
      try {
        failed = await this.turn(questionId, row, run, answerPrompt(this.deps.userName(), q, m), null);
      } catch (e) {
        failed = (e as Error).message;
      }
      if (run.stopped) throw new SideChatError('This side chat has ended.');
      if (failed) throw new SideChatError(plainError(failed, lead));
      const out = parseAnswer(m, run.answer!.output);
      if (!out.text && !Object.keys(out.picks).length && !out.signOff) throw new SideChatError(`${lead}: the fork gave nothing to put into the form.`);
      return out;
    } finally {
      this.done(questionId, run);
    }
  }

  /** Waits for a free place: at most SIDE_CHAT_MAX reply at once. */
  private inLine(run: Running): Promise<void> {
    const busy = [...this.running.values()].filter((r) => r !== run && r.stage !== 'waiting').length;
    if (busy < SIDE_CHAT_MAX) {
      run.stage = 'starting';
      return Promise.resolve();
    }
    return new Promise((resolve) => this.line.push(() => {
      run.stage = 'starting';
      resolve();
    }));
  }

  /**
   * Where a first message may fork from, in order (issue #781): the question's snapshot, made when it was asked; the live
   * conversation at that moment (as before the snapshots); and, when that moment can't be found there, its current state.
   */
  private forkStarts(row: SideChatRow, askedId: number): ForkStart[] {
    const { store } = this.deps;
    const starts: ForkStart[] = [];
    const snap = store.questionSnapshot(askedId);
    if (snap?.status === 'ready' && snap.askerId === row.askerId) starts.push({ kind: 'snapshot', resume: snap.snapshotId, at: snap.forkAt });
    if (row.conversation) starts.push({ kind: 'asked', resume: row.conversation, at: row.forkAt });
    const info = store.getSession(row.askerId);
    const now = info ? conversationId(info) : null;
    if (row.forkAt && now) starts.push({ kind: 'now', resume: now, at: null });
    return starts;
  }

  /**
   * A message's turn. A later one resumes the fork; the first forks, trying forkStarts in order (issue #781): after the
   * snapshot fails to start, the live conversation; after that can't find the moment, its current state, said in a note.
   * Only a start that failed before the fork showed anything is tried again.
   */
  private async reply(questionId: number, row: SideChatRow, askedId: number, run: Running, prompt: string): Promise<string | null> {
    if (row.forkId) return this.turn(questionId, row, run, prompt, null);
    const { store } = this.deps;
    const starts = this.forkStarts(row, askedId);
    if (!starts.length) return "The asking session's conversation can't be found, so there is nothing to fork.";
    let failed: string | null = null;
    for (const start of starts) {
      if (run.stopped) return null;
      if (failed !== null) {
        if (start.kind === 'now' && !NO_MESSAGE.test(failed)) break;
        console.log(`Side chat ${questionId}: its fork failed to start (${failed.slice(0, 200)}); trying ${start.kind === 'asked' ? 'the live conversation' : 'its current state'}.`);
      }
      if (start.kind === 'now') {
        store.setSideChatStart(questionId, start.resume, null);
        store.addSideChatMessage(questionId, 'info', FROM_SUMMARY_NOTE);
        this.changed(questionId);
      }
      // A failed start may have named its fork already.
      store.setSideChatFork(questionId, null);
      run.produced = false;
      failed = await this.turn(questionId, row, run, prompt, start);
      // Which start worked, for a look into a case like Simon's (issue #781).
      if (failed === null && !run.stopped) console.log(`Side chat ${questionId}: forked from ${start.kind === 'snapshot' ? "the question's snapshot" : start.kind === 'asked' ? 'the live conversation at the moment it asked' : 'its current state'}.`);
      if (failed === null || run.produced || run.stopped) return failed;
    }
    return failed;
  }

  /**
   * One turn of the fork: started in a host from the asker's launch, ended with its result; what failed, or null.
   * `start`: where a first message forks from; null resumes the fork.
   */
  private async turn(questionId: number, row: SideChatRow, run: Running, prompt: string, start: ForkStart | null): Promise<string | null> {
    const { store } = this.deps;
    this.changed(questionId);
    // A host of its own per turn (the last one may still be closing); the earlier turns' logs go (code review note 1).
    const hostId = `${sideChatHostId(questionId)}-${Date.now()}`;
    const launch = await this.deps.launchFor(row.askerId, sideChatRunId(hostId));
    if (run.stopped) return null;
    const folder = launch.runner.cwd;
    const local = launch.runner.kind === 'local';
    const real = local ? realPathOrNull : null;
    const problem = (name: string, input: unknown) => run.answer && name === STRUCTURED_OUTPUT_TOOL ? null : sideChatToolProblem(name, input && typeof input === 'object' ? input as Record<string, unknown> : {}, folder, real);
    const first = start !== null;
    const recorder = new UsageRecorder();
    recorder.startTurn('side-chat');
    let resultSeen: () => void = () => {};
    const ended = new Promise<void>((r) => (resultSeen = r));
    async function* prompts(): AsyncGenerator<SDKUserMessage> {
      yield { type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null };
      // Kept open until the result, as a session's input is.
      await ended;
    }
    const connect: typeof connectHost = this.deps.connect ?? ((id, how, handlers) => {
      dropHostLogs(questionId, id);
      return connectHost(id, how, handlers);
    });
    const options: Options = {
      cwd: folder,
      ...(launch.model ? { model: launch.model } : {}),
      ...(launch.effort ? { effort: launch.effort as Options['effort'] } : {}),
      env: launch.env,
      resume: start ? start.resume : row.forkId!,
      // The first message forks, at the moment it asked when that was found (choice 5); later ones resume the fork.
      ...(start ? { forkSession: true, ...(start.at ? { resumeSessionAt: start.at } : {}) } : {}),
      // Ask, set explicitly, so nothing passes on a mode of its own: canUseTool allows or denies, never prompts.
      permissionMode: 'default',
      tools: [...SIDE_CHAT_TOOLS],
      // Nothing of the person's own setup: no MCP servers, plugins, hooks, settings or skills (the helper's profile).
      settingSources: [],
      strictMcpConfig: true,
      mcpServers: {},
      ...(launch.settings ? { settings: launch.settings as Options['settings'] } : {}),
      systemPrompt: { type: 'preset', preset: 'claude_code', append: sideChatSystem(this.deps.userName(), questionId) },
      includePartialMessages: true,
      ...(run.answer ? { outputFormat: { type: 'json_schema' as const, schema: run.answer.schema } } : {}),
      ...(launch.program ? { pathToClaudeCodeExecutable: launch.program } : {}),
      canUseTool: async (name, input) => {
        const why = problem(name, input);
        return why ? { behavior: 'deny', message: why } : { behavior: 'allow', updatedInput: input };
      },
      // The second net: Claude Code allows reads in its folder without asking, so the folder check is made here too.
      hooks: {
        PreToolUse: [{ hooks: [async (input) => {
          const i = input as { tool_name?: string; tool_input?: unknown };
          const why = problem(i.tool_name ?? '', i.tool_input);
          return why ? { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: why } } : {};
        }] }],
      },
      spawnClaudeCodeProcess: (o) => {
        run.connection = connect(hostId, { launch: launch.runner.launchSpec(o) }, { onLine: () => {}, onStderr: (t) => stderr.push(t) });
        if (run.stopped) run.connection.stop();
        return run.connection as never;
      },
    };
    const stderr: string[] = [];
    const q = (this.deps.query ?? sdkQuery)({ prompt: prompts(), options });
    run.close = () => q.close();
    run.stage = 'replying';
    this.changed(questionId);
    let failed: string | null = null;
    try {
      for await (const m of q as AsyncIterable<any>) {
        if (run.stopped) break;
        try {
          const out = recorder.feed(m, Date.now(), launch.facts);
          if (out.usage) store.addUsage(out.usage);
        } catch (e) {
          console.error(`Usage of side chat ${questionId}: ${(e as Error).message}`);
        }
        if (m.type === 'system' && m.subtype === 'init' && first && typeof m.session_id === 'string' && !store.sideChat(questionId)?.forkId) {
          store.setSideChatFork(questionId, m.session_id);
        } else if (run.answer) {
          // Use as answer's turn shows nothing (issue #713, Done 7): only its result is read.
          if (m.type === 'result' && !m.is_error && m.subtype === 'success') run.answer.output = m.structured_output ?? m.result;
        } else if (m.type === 'stream_event' && !m.parent_tool_use_id) {
          this.streamed(questionId, run, m.event);
        } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
          this.assistant(questionId, run, m, folder);
        }
        if (m.type === 'result') {
          if (m.is_error || m.subtype !== 'success') failed = Array.isArray(m.errors) && m.errors.length ? m.errors.join('; ') : typeof m.result === 'string' && m.result ? m.result : m.subtype;
          resultSeen();
          break;
        }
      }
    } catch (e) {
      failed = stderr.length ? `${(e as Error).message} (${stderr.slice(-3).join(' ').slice(0, 400)})` : (e as Error).message;
    } finally {
      resultSeen();
      // One turn per host (choice 3): its process ends with the turn; the next message resumes the fork.
      run.connection?.stop();
      try {
        q.close();
      } catch {
        // Already closed.
      }
    }
    return failed;
  }

  /** A streamed piece of the reply: the text so far, sent to the page now and then. */
  private streamed(questionId: number, run: Running, event: any): void {
    if (event?.type === 'message_start') run.stream = '';
    if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta' && typeof event.delta.text === 'string') run.stream += event.delta.text;
    else return;
    run.produced = true;
    const send = () => {
      run.streamTimer = null;
      run.lastStream = Date.now();
      this.deps.publish({ type: 'sideChatStream', questionId, text: this.deps.blank(run.stream) });
    };
    if (Date.now() - run.lastStream >= STREAM_EVERY_MS) send();
    else run.streamTimer ??= setTimeout(send, STREAM_EVERY_MS);
  }

  /** A whole message of the reply: its text kept, each read kept as its one line. */
  private assistant(questionId: number, run: Running, m: any, folder: string): void {
    const { store } = this.deps;
    const blocks: any[] = Array.isArray(m.message?.content) ? m.message.content : [];
    const text = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n').trim();
    if (text || blocks.some((b) => b?.type === 'tool_use')) run.produced = true;
    if (text) store.addSideChatMessage(questionId, 'claude', text);
    for (const b of blocks) if (b?.type === 'tool_use') store.addSideChatMessage(questionId, 'tool', toolLine(String(b.name), b.input ?? {}, folder));
    if (run.streamTimer) clearTimeout(run.streamTimer);
    run.streamTimer = null;
    run.stream = '';
    this.deps.publish({ type: 'sideChatStream', questionId, text: '' });
    if (text || blocks.some((b) => b?.type === 'tool_use')) this.changed(questionId);
  }

  /** Ends a question's side chat (answered, withdrawn, its asker archived): a running reply is stopped. */
  end(questionId: number): void {
    const run = this.running.get(questionId);
    if (run) {
      run.stopped = true;
      run.connection?.stop();
      try {
        run.close?.();
      } catch {
        // Already closed.
      }
    }
    if (this.deps.store.endSideChat(questionId)) this.changed(questionId);
    if (!this.deps.connect) dropHostLogs(questionId);
    // Its question is answered or withdrawn: the snapshots no open question needs go (issue #781).
    void this.sweepSnapshots().catch(logSnapshotFailure);
  }

  /** Ends the side chats on a session's questions (it was archived). */
  endFor(askerId: string): void {
    for (const id of this.deps.store.openSideChatsOf(askerId)) this.end(id);
  }

  /**
   * A question was asked (issue #781): when a session wrote it with ask_user, its conversation is copied up to the ask_user
   * result, once Ledung has stored that result and Claude Code has written it (a moment after). The copy is noted first,
   * so a copy left by a stop is found and removed at the next start. A passed-on question uses the one it is about.
   */
  async snapshot(q: QuestionInfo): Promise<void> {
    const { store, copies } = this.deps;
    if (!copies || q.status !== 'open' || q.aboutQuestion !== null || this.snapshotting.has(q.id)) return;
    const had = store.questionSnapshot(q.id);
    if (had?.status === 'ready' || this.deps.unavailable(q, q)) return;
    this.snapshotting.add(q.id);
    const snapshotId = had?.snapshotId ?? randomUUID();
    const { totalMs, everyMs } = this.deps.snapshotWait ?? { totalMs: SNAPSHOT_WAIT_MS, everyMs: SNAPSHOT_EVERY_MS };
    let made = false;
    try {
      for (const until = Date.now() + totalMs; Date.now() < until; await new Promise((r) => setTimeout(r, everyMs))) {
        if (store.getQuestion(q.id)?.status !== 'open') break;
        const around = store.messagesAroundQuestion(q.sessionId, q.id);
        // No marker: not a question the session asked in its conversation.
        if (!around.length) break;
        const point = forkPoint(around, q.id);
        if (!point) continue;
        store.addQuestionSnapshot({ questionId: q.id, askerId: q.sessionId, snapshotId, forkAt: point.uuid });
        if (await copies.copy(q.sessionId, point.conversation, point.uuid, snapshotId)) {
          store.setQuestionSnapshotReady(q.id);
          made = true;
          break;
        }
      }
    } catch (e) {
      console.error(`The snapshot of question #${q.id} couldn't be made: ${(e as Error).message}`);
    } finally {
      this.snapshotting.delete(q.id);
    }
    if (!made && !(store.questionSnapshot(q.id)?.status === 'ready')) await this.dropSnapshot(q.id);
    else if (store.getQuestion(q.id)?.status !== 'open') await this.sweepSnapshots();
  }

  /** Removes a question's snapshot and its note; the note stays when the copy couldn't be reached, for the next try. */
  private async dropSnapshot(questionId: number): Promise<void> {
    const { store, copies } = this.deps;
    const row = store.questionSnapshot(questionId);
    if (!row) return;
    try {
      await copies?.remove(row.askerId, row.snapshotId);
      store.dropQuestionSnapshot(questionId);
    } catch (e) {
      console.error(`The snapshot of question #${questionId} couldn't be removed: ${(e as Error).message}`);
    }
  }

  /**
   * Removes the snapshots no open question needs (issue #781): its own question and every one passed on about it are
   * answered or withdrawn, and with them their side chats have ended. `atStart`: also one a stop left half made, whose
   * question is still open, which is made again.
   */
  async sweepSnapshots(atStart = false): Promise<void> {
    const { store } = this.deps;
    const rows = store.questionSnapshots();
    if (!rows.length) return;
    const open = store.listQuestions(0, false).filter((q) => q.status === 'open');
    const needed = new Set(open.map((q) => askingQuestion(q, (id) => store.getQuestion(id)).id));
    for (const row of rows) {
      if (this.snapshotting.has(row.questionId)) continue;
      if (needed.has(row.questionId) && !(atStart && row.status === 'pending')) continue;
      await this.dropSnapshot(row.questionId);
      const q = atStart && needed.has(row.questionId) ? store.getQuestion(row.questionId) : undefined;
      if (q) void this.snapshot(q).catch(logSnapshotFailure);
    }
  }

  /** Stops every running reply (Ledung stops); the side chats stay open and the next message resumes. */
  stopAll(): void {
    for (const run of this.running.values()) {
      run.stopped = true;
      run.connection?.stop();
    }
  }
}
