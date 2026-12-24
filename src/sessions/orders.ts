// Orders on record (issue #105; Martin 2026-11-03, Ledung questions #1273 "a" and #1278 "a — Orders in the goal"). A
// manager attaches an order to start_session or send_message: a command, exactly or as a pattern, and where the person
// said it. Ledung checks the source against its own record: only the person's own words count: an answer they gave to
// that manager's own question, or a message they typed into it, in the last two days, on this computer's page or on one
// signed in through the public name (issue #765; Martin 2026-12-20, Ledung question #2866 "a"). A Settings action on
// their word (settingsOnWord, #263) still takes words given on this computer only. Then Ledung's PreToolUse hook allows that
// command in the manager and in the session the order went to, which the classifier can't see past: on 2026-11-03 it
// refused an ordered deploy in a session the manager started, because only the manager's transcript held the words.
//
// The page shows every order with its words and source, and the person can cancel it there. While they are away, an
// order recorded during the away period runs only when away mode allows "ordered"; when the period ends, every order
// from it that is not done asks whether it stays ("a failed goal/order couldnt stay forever", question #1278).
//
// A manager's question can also show the exact commands itself (order_command, order_commands; issue #815): the person's
// one Confirm order puts each they left ticked in force at once, in the manager that asked, with no session to carry
// it. start_session or send_message may still hand one on to a session.
import type { Store } from '../store/store.ts';
import type { AwayInfo, ServerEvent } from '../shared/protocol.ts';
import { CANCEL, CONFIRM, CONFIRM_ANSWERS, DROP, KEEP, callText, confirmedPlaces, inForce, mcpWhat, picked, sourceText, statusText, type OrderInfo, type OrderSource } from '../shared/orders.ts';
import { askedOrders, type AskedOrders, type OrderCommandEntry, type QuestionDetails } from '../shared/questions.ts';
import { exercisedLine } from '../platform/exercised.ts';
import type { QuestionInfo, StoredMessage } from '../shared/protocol.ts';
import { words as plainWords } from './away.ts';

/** How far back the person's words count: two days, as for a merge or a Settings action on their word. */
export const WORDS_WINDOW_MS = 2 * 24 * 3600 * 1000;
/** How long a finished order stays on the page. */
export const SHOWN_FINISHED_MS = 24 * 3600 * 1000;

/** The shells an order's command is for. */
const SHELLS = ['Bash', 'PowerShell'];
/** Input fields of a shell call that don't change what runs; any other set field (a sandbox switch, say) is another call. */
const HARMLESS = new Set(['command', 'description', 'timeout', 'run_in_background']);

/**
 * An MCP tool's full name as Claude Code gives it (issue #736): `mcp__<server>__<tool>`, with the characters Claude Code
 * keeps in a server's name.
 */
const MCP_TOOL = /^mcp__[A-Za-z0-9_-]+__[A-Za-z0-9_.-]+$/;
/** Ledung's own tools have their own checks and are never ordered. LEDUNG_SERVER's prefix, written out: tools.ts imports this file. */
const OWN_TOOLS = 'mcp__ledung__';
/** The longest an MCP order's arguments may be, as JSON: more than a command's 2000, since JSON spells out its keys. */
const MAX_ARGUMENTS = 4000;

/**
 * What a manager sends: the command (or, issue #736, an MCP tool and its arguments), how it matches, how long it
 * holds, and where the person said it.
 */
export interface OrderSpec {
  command?: string;
  /** An MCP tool's full name, instead of a command. */
  tool?: string;
  /** That tool's arguments, as the call will send them. */
  arguments?: Record<string, unknown>;
  match?: 'exact' | 'pattern';
  until?: 'once' | 'done';
  /** The number of the manager's own question the person answered. */
  question?: number;
  /**
   * Or words the person typed, as they typed them, with the time they typed them ("07:56" or an ISO time). They only
   * find the message: the order records and quotes the whole message.
   */
  typed?: { words: string; at: string };
}

/** The checked source: what Ledung's own record says the person said, and when. */
export interface Attested {
  source: OrderSource;
  words: string;
  wordsAt: number;
  /**
   * Whether the person already confirmed exactly this command: they picked the confirm option of a question that showed
   * it (order_command). Otherwise the order is only proposed (Martin 2026-11-03, Ledung question #1290 "a").
   */
  confirmed: boolean;
}

/** Written once per start: that a confirm put a question's commands in force (issue #815). */
let commandsExercised = false;

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const plainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** JSON with every object's keys sorted, so equal arguments give equal text whatever order they came in. */
export function canonical(v: unknown): string {
  const sorted = (x: unknown): unknown => Array.isArray(x) ? x.map(sorted)
    : plainObject(x) ? Object.fromEntries(Object.keys(x).filter((k) => x[k] !== undefined).sort().map((k) => [k, sorted(x[k])]))
    : x;
  return JSON.stringify(sorted(v)) ?? 'null';
}

/** The whole-text match of a value with `*` in it: `*` is any text on one line, as in a shell pattern. */
const glob = (pattern: string) => new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);

/**
 * The call an order is for, from what the manager sent: a shell command (tool null), or an MCP tool with its arguments
 * as canonical JSON (issue #736); or why it can't be an order.
 */
export function orderedCall(spec: Pick<OrderSpec, 'command' | 'tool' | 'arguments'>, match: 'exact' | 'pattern'): { tool: string | null; command: string } | { error: string } {
  if (spec.tool === undefined) {
    if (spec.arguments !== undefined) return { error: 'Arguments go with tool, the MCP tool they are for.' };
    const bad = commandProblem(spec.command ?? '', match);
    return bad ? { error: bad } : { tool: null, command: (spec.command ?? '').trim() };
  }
  if (spec.command !== undefined) return { error: 'Give either command (a shell command) or tool with its arguments (an MCP call), not both.' };
  const bad = mcpProblem(spec.tool, spec.arguments, match);
  return bad ? { error: bad } : { tool: spec.tool, command: canonical(spec.arguments) };
}

/**
 * Why this MCP call can't be an order (issue #736), or null. The tool is always named in full, never a pattern. A
 * pattern keeps the same keys and every value but text values with `*`, each of which starts with plain text, as a
 * shell pattern starts with its program: `*` alone would allow any value. `*` inside a nested value is plain text.
 */
export function mcpProblem(tool: string, args: unknown, match: 'exact' | 'pattern'): string | null {
  if (!MCP_TOOL.test(tool)) return `"${tool}" is not an MCP tool's full name; give it as mcp__<server>__<tool>, as the call shows it.`;
  if (tool.startsWith(OWN_TOOLS)) return "Ledung's own tools have their own checks; an order is for another server's tool.";
  if (!plainObject(args)) return 'Give the call\'s arguments as an object, as the call will send them ({} for none).';
  if (canonical(args).length > MAX_ARGUMENTS) return `The arguments are longer than ${MAX_ARGUMENTS} characters as JSON.`;
  if (match === 'exact') return null;
  const starred = Object.values(args).filter((v): v is string => typeof v === 'string' && v.includes('*'));
  if (!starred.length) return 'A pattern needs a `*` in a text value where any text may stand; for one call, give match "exact".';
  // Plain text, not a space (self-check finding 2): " *" would allow any value as much as "*" does.
  if (starred.some((v) => !/^[^\s*]/.test(v))) return 'Each value with a `*` must start with plain text before it: `*` alone would allow any value.';
  return null;
}

/** Why the command can't be an order, or null. A pattern must start with a plain word and use only `*`. */
export function commandProblem(command: string, match: 'exact' | 'pattern'): string | null {
  const c = command.trim();
  if (!c) return 'The order has no command.';
  if (c.length > 2000) return 'The command is longer than 2000 characters.';
  if (match === 'exact') return null;
  if (!c.includes('*')) return 'A pattern needs a `*` where any text may stand; for one command, give match "exact".';
  // The program and its first word are the person's, never a wildcard: "*" alone would allow anything.
  if (!/^[^\s*]+\s+[^\s*]/.test(c)) return 'A pattern must start with the program and at least one word of it, plain, before any `*`.';
  if (/[;&|<>`$\\\n\r(){}]/.test(c)) return 'A pattern can only be one plain command: no chaining, pipes, redirects or shell expansions in it.';
  return null;
}

/**
 * Whether the order covers this call: a shell call whose command is exactly the ordered one, or, for a pattern, one
 * plain command (nothing chained, piped, redirected or computed) that the pattern matches in full. Any other set input
 * field makes it another call.
 */
export function covers(o: Pick<OrderInfo, 'command' | 'match'> & { tool?: string | null }, toolName: string, input: Record<string, unknown>): boolean {
  if (o.tool) return coversMcp(o.tool, o.command, o.match, toolName, input);
  if (!SHELLS.includes(toolName) || typeof input.command !== 'string') return false;
  for (const [k, v] of Object.entries(input)) if (!HARMLESS.has(k) && v !== undefined && v !== false && v !== null) return false;
  const command = input.command.trim();
  if (o.match === 'exact') return command === o.command.trim();
  if (!Array.isArray(plainWords(command))) return false;
  const pattern = o.command.trim().split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${pattern}$`).test(command);
}

/**
 * Whether an MCP order covers this call (issue #736): the same tool, and the same arguments, exactly, or for a pattern
 * the same keys, every value equal but the ordered text values with `*`, which match their text in full. An argument
 * the order does not name makes it another call.
 */
function coversMcp(tool: string, ordered: string, match: 'exact' | 'pattern', toolName: string, input: Record<string, unknown>): boolean {
  if (toolName !== tool) return false;
  let want: unknown;
  try {
    want = JSON.parse(ordered);
  } catch {
    return false;
  }
  if (!plainObject(want)) return false;
  if (match === 'exact') return canonical(input) === canonical(want);
  const keys = (x: Record<string, unknown>) => Object.keys(x).filter((k) => x[k] !== undefined).sort();
  if (canonical(keys(input)) !== canonical(keys(want))) return false;
  return Object.entries(want).every(([k, v]) => typeof v === 'string' && v.includes('*')
    ? typeof input[k] === 'string' && glob(v).test(input[k] as string)
    : canonical(input[k]) === canonical(v));
}

/** The time a manager gave for typed words: "HH:MM" (the latest such minute in the window) or a full date and time. */
function typedAt(at: string): ((t: number) => boolean) | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(at.trim());
  if (m) return (t) => new Date(t).getHours() === Number(m[1]) && new Date(t).getMinutes() === Number(m[2]);
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return null;
  return (t) => Math.abs(t - ms) < 60_000;
}

/**
 * The person's words the order rests on, checked against Ledung's own record, or why they don't count, in words the
 * manager can act on (issue #765). Only the person's own words to this manager: an answer to one of its questions,
 * given by them on a page and not passed on by a manager, or a message they typed into it on a page (marked `page`;
 * before #765 only `here`), in the last two days. A page reached through the public name counts as this computer's
 * own does (Martin 2026-12-20, Ledung question #2866 "a"): the guard lets only a signed-in device in there. Ledung's
 * deliveries and other sessions' words carry `from` and never count, nor do Ledung's own questions (a refused call, a
 * keep-it).
 *
 * Words alone never put an order in force (review of PR #107, finding 1; Martin 2026-11-03, Ledung question #1290 "a"):
 * they only propose it, and the person confirms the exact command on the page. The one exception is a question of the
 * manager's that showed the person this exact command (order_command) and whose Confirm order option, Ledung's own,
 * they picked; it confirms one order only.
 */
export function attest(store: Store, managerId: string, spec: Pick<OrderSpec, 'match' | 'question' | 'typed'> & { command: string; tool?: string | null }, now: number): Attested | { error: string } {
  const since = now - WORDS_WINDOW_MS;
  if ((spec.question === undefined) === (spec.typed === undefined)) {
    return { error: 'Give the source of the order as exactly one of: question (the number of your question the person answered) or typed (their words and the time they typed them).' };
  }
  if (spec.question !== undefined) {
    const q = store.getQuestion(spec.question);
    // An answer the person gave on any page counts, here or through the public name (issue #765): `answeredBy` is
    // 'user' only for an answer from the page, and a forwarded one names its source.
    const why = !q || q.sessionId !== managerId ? `question #${spec.question} is not one of your own questions; give the number of a question you asked the person with ask_user`
      : q.status !== 'answered' || q.answer === null ? `question #${q.id} has no answer${q.status === 'open' ? ' yet; wait for the person\'s answer' : ' (it was withdrawn or closed); ask the person again'}`
      : q.forwardedFrom !== null ? `question #${q.id} was answered by passing on the answer to question #${q.forwardedFrom}, not by the person themself; give that question if it is yours, or ask the person`
      : q.answeredBy !== 'user' ? `question #${q.id} was not answered by the person themself (a manager answered it); ask the person with ask_user`
      : q.aboutRequest || q.details?.refusal || q.details?.order ? `question #${q.id} is about a single request, not an order; ask the person a question of your own`
      : (q.answeredAt ?? 0) <= since ? `the answer to question #${q.id} is more than two days old; ask the person again`
      : null;
    if (why) return { error: `Ledung can't attest this order: ${why}.` };
    // Several commands on one question (issue #815) are in force from the answer itself: one that gets here is not.
    const several = q!.details?.orderCommands;
    if (several) return { error: `Ledung can't attest this order: ${severalRefusal(store, q!, several, spec)}.` };
    const c = q!.details?.orderCommand;
    const used = c ? store.orderFromQuestion(q!.id) : undefined;
    const bound = !c ? null
      : c.command !== (spec.command ?? '').trim() || (c.tool ?? null) !== (spec.tool ?? null) || c.match !== (spec.match ?? 'exact')
        ? `question #${q!.id} showed the person another ${c.tool ? `call (${c.match}: ${c.tool} ${c.command})` : `command (${c.match}: ${c.command})`}; order exactly that, or ask again with the new one`
      // Only Ledung's own Confirm order option, never a label the manager wrote (review round 2 of PR #107, finding 1).
      : !CONFIRM_ANSWERS.includes(c.confirm) || !picked(q!.answer, c.confirm) ? `the person did not pick Ledung's "${CONFIRM}" in question #${q!.id}, so it does not confirm the order`
      : used !== undefined ? `question #${q!.id} has already confirmed order #${used}; ask again for another`
      : null;
    if (bound) return { error: `Ledung can't attest this order: ${bound}.` };
    return { source: { kind: 'question', questionId: q!.id }, words: q!.answer!, wordsAt: q!.answeredAt!, confirmed: !!c };
  }
  const t = spec.typed!;
  const want = squash(t.words ?? '');
  if (want.length < 3) return { error: 'Ledung can\'t attest this order: give the person\'s typed words, as they typed them.' };
  const when = typedAt(t.at ?? '');
  if (!when) return { error: `Ledung can't attest this order: "${t.at}" is not a time; give it as HH:MM, as the message shows it.` };
  // Only this manager's messages since then, by a query with those conditions (issue #232); newest first.
  const messages = store.userMessagesSince(managerId, since).reverse().filter((m) => typeof m.data.text === 'string');
  const has = (m: (typeof messages)[number]) => squash(m.data.text as string).includes(want);
  // Typed by the person on a page, here or through the public name (issue #765); `here` alone is from before #765.
  const typedByThem = (m: (typeof messages)[number]) => !m.data.from && (m.data.page === true || m.data.here === true);
  const hit = messages.find((m) => typedByThem(m) && when(m.at) && has(m));
  if (!hit) return { error: `Ledung can't attest this order: ${typedRefusal(messages.filter(has), messages.filter((m) => when(m.at)), when, typedByThem, t.at)}.` };
  // The whole message as Ledung has it, never the manager's piece of it: a piece can drop the "Do not" in front
  // (review of PR #107, finding 2). The manager's words only find the message.
  return { source: { kind: 'typed', messageId: hit.id }, words: (hit.data.text as string).trim(), wordsAt: hit.at, confirmed: false };
}

/** Whether a call is this one of a question's commands. */
const sameCall = (e: Pick<OrderCommandEntry, 'command' | 'match'> & { tool?: string | null }, spec: Pick<OrderSpec, 'match'> & { command: string; tool?: string | null }) =>
  e.command === spec.command.trim() && (e.tool ?? null) === (spec.tool ?? null) && e.match === (spec.match ?? 'exact');

/** Why a question's confirmed commands (issue #815) don't back this order, in words the manager can act on. */
function severalRefusal(store: Store, q: QuestionInfo, asked: AskedOrders, spec: Pick<OrderSpec, 'match'> & { command: string; tool?: string | null }): string {
  const at = asked.list.findIndex((e) => sameCall(e, spec));
  if (at < 0) return `question #${q.id} did not show the person this ${spec.tool ? 'call' : 'command'}; order exactly one it showed, or ask again with the new one`;
  if (!confirmedByAnswer(q, asked).includes(at)) return `the person did not confirm this ${spec.tool ? 'call' : 'command'} in question #${q.id}`;
  const used = store.ordersFromQuestion(q.id).find((o) => sameCall(o, spec));
  return used ? `question #${q.id} has already confirmed order #${used.id}; ask again for another` : `question #${q.id} put no order in force; ask again`;
}

/** The commands (by place) the person's answer confirms: only by Ledung's own Confirm order option. */
const confirmedByAnswer = (q: QuestionInfo, asked: AskedOrders): number[] =>
  CONFIRM_ANSWERS.includes(asked.confirm) ? confirmedPlaces(q.answer, asked.confirm, asked.list.length) : [];

/**
 * Why no typed message backs the order, in words the manager can act on (issue #765): the words are there but at
 * another time, or not typed by the person, or the message at that time says something else, or there is none.
 */
function typedRefusal(
  withWords: StoredMessage[], atThatTime: StoredMessage[], when: (t: number) => boolean,
  typedByThem: (m: StoredMessage) => boolean, at: string,
): string {
  const theirs = withWords.filter(typedByThem);
  const other = theirs.find((m) => !when(m.at));
  if (other) return `the person typed those words at ${hhmm(other.at)}, not at ${at}; give the time the message shows`;
  const notTheirs = withWords.find((m) => when(m.at));
  if (notTheirs) {
    return notTheirs.data.from
      ? `the message with those words at ${at} was delivered to you (from ${String(notTheirs.data.from)}), not typed by the person; only what they typed to you counts`
      : `the message with those words at ${at} is not on record as typed by the person on a page (Ledung sent it for them, as the New project task or line comments, or it was typed through the public name before Ledung kept that); ask the person with ask_user instead`;
  }
  if (atThatTime.some(typedByThem)) return `the person's message at ${at} does not have those words; quote them as they typed them`;
  return `no message the person typed to you at ${at}, in the last two days, has those words`;
}

/** What the order allows, in a sentence. */
function allowsText(o: Pick<OrderInfo, 'match' | 'until' | 'tool' | 'managerId' | 'sessionId'>, where: 'session' | 'manager'): string {
  const what = o.tool ? mcpWhat(o) : o.match === 'exact' ? 'exactly this command' : 'commands that match this pattern in full (`*` is any text; one plain command only)';
  // Confirmed on the manager's own question (issue #815), an order is the manager's alone until it hands it on.
  const place = where === 'session' ? 'here and in your manager' : o.sessionId === o.managerId ? 'in you' : 'in you and in that session';
  return `${what} to run without a prompt, ${place}, ${o.until === 'once' ? 'once' : `until ${where === 'session' ? 'your manager marks' : 'you mark'} the order done`}`;
}

/** A fenced block that the text can't close early. */
function fenced(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((s) => s.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

/** What the order is for, in a word: a command, or an MCP call (issue #736). */
const noun = (o: Pick<OrderInfo, 'tool'>) => o.tool ? 'call' : 'command';

/** Whether the order is proposed: waiting on the person's confirm, with no run before it. */
const proposed = (o: Pick<OrderInfo, 'status' | 'runs'>) => o.status === 'waiting' && o.runs === 0;

/** What starts the task or message the order goes with: the person's words verbatim, then what Ledung recorded. */
export function orderPreamble(o: OrderInfo, userName: string): string {
  const head = `— ${userName}'s own words (${sourceText(o)}), checked by Ledung against its own record`;
  return [
    o.words,
    proposed(o)
      ? `${head} and proposed as order #${o.id}. It allows nothing until ${userName} confirms this exact ${noun(o)} on the page; then it allows ${allowsText(o, 'session')}, and you are told:`
      : `${head}; ${userName} confirmed this exact ${noun(o)}, recorded as order #${o.id}. It allows ${allowsText(o, 'session')}:`,
    fenced(callText(o)),
    o.tool ? 'Any other call, or this tool with other arguments, is asked as usual.' : 'Any other command, or this one with anything chained onto it, is asked as usual.',
    '---',
  ].join('\n\n');
}

/** What the manager is told when its order was recorded. */
export function orderRecorded(o: OrderInfo, userName: string): string {
  const done = o.until === 'done' ? ' Mark it done with order_done when it is.' : '';
  if (proposed(o)) {
    return `Order #${o.id} proposed (${sourceText(o)}): it allows nothing until ${userName} confirms this exact ${noun(o)}; Ledung asks them first in Waiting for you, and you are told their answer. ` +
      `Confirmed, it allows ${allowsText(o, 'manager')}. The session's message starts with the person's words.${done}`;
  }
  return `Order #${o.id} recorded (${sourceText(o)}, where ${userName} confirmed this exact ${noun(o)}): it allows ${allowsText(o, 'manager')}. The session's message starts with the person's words. ` +
    `The order shows on the page, where the person can cancel it.${done}`;
}

/** The question that asks the person to confirm a proposed order (Martin 2026-11-03, Ledung question #1290 "a"). */
export function confirmQuestion(o: OrderInfo, userName: string, tier: string | undefined, managerTitle: string, sessionTitle: string): { question: string; options: string[]; details: QuestionDetails } {
  const title = `Confirm order #${o.id}?`;
  const issue = [
    `Your manager "${managerTitle}" proposes an order for its session "${sessionTitle}", resting on your own words (${sourceText(o)}):`,
    o.words.split('\n').map((l) => `> ${l}`).join('\n'),
    `Confirmed, it lets ${o.tool ? mcpWhat(o) : o.match === 'exact' ? 'exactly this command' : 'commands of this pattern (`*` is any text; one plain command only)'} run without a prompt in "${sessionTitle}" and in "${managerTitle}", ${o.until === 'once' ? 'once' : 'until the manager marks it done'}:`,
    fenced(callText(o)),
    ...(o.awaySince !== null ? ['It was proposed while you were away.'] : []),
    `**${CONFIRM}** puts it in force. **${CANCEL}** drops it. Until you answer, it allows nothing.`,
  ].join('\n\n');
  return { question: `**${title}**\n\n${issue}`, options: [CONFIRM, CANCEL], details: { title, issue, ...(tier ? { tier } : {}), rank: 0, order: { orderId: o.id, confirm: true } } };
}

/** The note after an ordered call: the words and their source. */
export function orderNote(o: OrderInfo, userName: string): string {
  return `Ledung allowed this call under order #${o.id}: ${userName}'s own words, "${squash(o.words)}" (${sourceText(o)}). Nobody was asked.`;
}

/**
 * The "keep it?" question: at the end of an away period (issue #105, "After away"), or for a once-order whose run never
 * reported back (`lost`, review of PR #107 finding 4).
 */
export function keepQuestion(o: OrderInfo, userName: string, tier: string | undefined, lost?: string): { question: string; options: string[]; details: QuestionDetails } {
  const why = lost ? ` Its run never reported back: ${lost}. It may have run.`
    : o.note ? ` The last ${o.status === 'refused' ? 'refusal' : 'problem'}: ${o.note}.` : o.runs === 0 ? ' It did not run.' : '';
  const title = lost ? `Order #${o.id}'s run never reported back: keep it?` : `Order #${o.id} was not done while you were away: keep it?`;
  const issue = [
    `Your order, in your own words (${sourceText(o)}):`,
    o.words.split('\n').map((l) => `> ${l}`).join('\n'),
    `It allows ${o.tool ? mcpWhat(o) : o.match === 'exact' ? 'exactly this command' : 'commands of this pattern'}, ${o.until === 'once' ? 'once' : 'until it is marked done'}:`,
    fenced(callText(o)),
    `**Not done.**${why} Ran ${o.runs} time${o.runs === 1 ? '' : 's'}.`,
    `**${KEEP}** puts it back in force: your manager goes on with it as the top item. **${DROP}** ends it; nothing more runs under it. Until you answer, it allows nothing (waiting on your word).`,
  ].join('\n\n');
  return { question: `**${title}**\n\n${issue}`, options: [KEEP, DROP], details: { title, issue, ...(tier ? { tier } : {}), rank: 0, order: { orderId: o.id } } };
}

/** What the manager is told when the person answered a keep-it question. */
export function keepAnswerText(q: QuestionInfo, o: OrderInfo | undefined, userName: string): string {
  const a = (q.answer ?? '').trim();
  const head = `${userName} answered Ledung's question #${q.id} about order #${q.details!.order!.orderId}`;
  if (!o) return `${head}, which no longer exists: ${a}`;
  if (q.details!.order!.confirm) {
    if (picked(a, CONFIRM)) return `${head}: confirmed. Order #${o.id} is in force; it allows ${allowsText(o, 'manager')}:\n\n${fenced(callText(o))}${note(a, CONFIRM)}`;
    if (picked(a, CANCEL)) return `${head}: cancelled. Order #${o.id} is dropped; it allows nothing.${note(a, CANCEL)}`;
    return `${head} without confirming or cancelling it, so it stays proposed and allows nothing:\n\n${a}`;
  }
  if (a.startsWith(KEEP)) return `${head}: keep it. Order #${o.id} is open again and is your top item; it allows ${allowsText(o, 'manager')}:\n\n${fenced(callText(o))}${note(a, KEEP)}`;
  if (a.startsWith(DROP)) return `${head}: drop it. Order #${o.id} is dropped; nothing more runs under it.${note(a, DROP)}`;
  return `${head} without keeping or dropping it, so it stays waiting on their word and allows nothing:\n\n${a}`;
}

/**
 * What a manager is told with the person's answer to its own question (issue #815): the orders the answer put in force,
 * or that it put none. A yes in words allows no command, and a manager that took one as an order had each command
 * refused, one after another, for a night; so the answer says it, with the way to ask.
 */
export function answerOrdersText(q: QuestionInfo, orders: readonly OrderInfo[], userName: string): string {
  const asked = askedOrders(q.details);
  // Only what the answer itself confirmed; an order it merely proposed waits for the person's own confirm.
  const live = asked ? orders.filter((o) => inForce(o)) : [];
  if (asked && live.length) {
    const left = asked.list.length - confirmedByAnswer(q, asked).length;
    return [
      `Ledung put ${live.length === 1 ? 'an order' : `${live.length} orders`} in force from ${userName}'s answer to question #${q.id}. Run each yourself exactly as shown, on its own, or hand it to a session with start_session or send_message (order, citing question ${q.id}):`,
      ...live.map((o) => `Order #${o.id} allows ${allowsText(o, 'manager')}:\n\n${fenced(callText(o))}`),
      ...(left ? [`${userName} left out ${left} of the ${asked.list.length} commands shown: ${left === 1 ? 'it is' : 'they are'} not allowed.`] : []),
    ].join('\n\n');
  }
  if (asked && confirmedByAnswer(q, asked).length) {
    // None on record: a single order_command answered before Ledung put it in force by itself; it is given as it was then.
    return orders.length
      ? `None of the commands ${userName} confirmed in question #${q.id} is in force now: ${orders.map((o) => `order #${o.id} is ${o.status === 'waiting' ? `waiting on ${userName}'s word` : statusText(o, userName)}`).join('; ')}.`
      : `${userName} confirmed the command of question #${q.id}: give it with start_session or send_message (order, citing question ${q.id}) to put it in force.`;
  }
  if (asked) return `${userName}'s answer to question #${q.id} did not pick Ledung's "${CONFIRM}", so none of the commands it showed is in force.`;
  return `${userName}'s answer to question #${q.id} puts no order in force: a yes in words lets no command past auto mode (a merge of a PR it says yes to is allowed as before). ` +
    `For commands you will run on it, ask with ask_user's order_commands, which shows ${userName} each exact command; one "${CONFIRM}" then allows them all.`;
}

const note = (answer: string, button: string) => {
  const n = answer.slice(button.length).replace(/^\s*Note:\s*/, '').trim();
  return n ? `\n\nTheir note: ${n}` : '';
};

export interface OrdersOptions {
  store: Store;
  userName: string;
  publish: (event: ServerEvent) => void;
  /** The first of the project's question tiers, for a keep-it question. */
  tierOf: (managerId: string) => string | undefined;
  /** A note to a session from Ledung, and a wake. */
  tell: (sessionId: string, text: string) => void;
}

/** The record of orders: kept in the database, so a restart neither loses nor repeats one. */
export class Orders {
  private readonly o: OrdersOptions;

  constructor(o: OrdersOptions) {
    this.o = o;
  }

  /** What the page shows: everything not finished, and what finished in the last day. */
  list(now = Date.now()): OrderInfo[] {
    return this.o.store.ordersForPage(now - SHOWN_FINISHED_MS);
  }

  private changed(): void {
    this.o.publish({ type: 'orders', orders: this.list() });
  }

  /**
   * Checks and records an order (before its session exists, for start_session: `sessionId` null, attached later).
   * Returns why it is refused instead, for the manager.
   */
  record(managerId: string, sessionId: string | null, spec: OrderSpec, away: AwayInfo | null, now = Date.now()): OrderInfo | { error: string } {
    const match = spec.match ?? 'exact';
    const until = spec.until ?? 'once';
    const call = orderedCall(spec, match);
    if ('error' in call) return { error: `Order refused: ${call.error}` };
    const handed = this.confirmedOrder(managerId, spec, call, match);
    if (handed) {
      if ('error' in handed || !sessionId) return handed;
      this.attach(handed.id, sessionId, now);
      return this.o.store.getOrder(handed.id)!;
    }
    const attested = attest(this.o.store, managerId, { ...spec, ...call }, now);
    if ('error' in attested) return attested;
    const { confirmed, ...word } = attested;
    // Not confirmed: proposed, waiting on the person's word (one of the process's five statuses), allowing nothing.
    const o = this.o.store.addOrder({
      managerId, sessionId: sessionId ?? '', ...call, match, until, ...word, createdAt: now, awaySince: away?.since ?? null,
    }, confirmed ? 'open' : 'waiting');
    if (sessionId) {
      if (!confirmed) this.askConfirm(o, now);
      this.changed();
    }
    return this.o.store.getOrder(o.id)!;
  }

  /**
   * The order the person's answer to the manager's own question already put in force for this call (issue #815), to be
   * handed on to a session: the same order, so a once-order still runs once wherever it runs. Null: there is none that
   * is still the manager's alone, and the order is attested as any other. How long it holds is what the page showed and
   * the person confirmed, never the manager's to widen: a single order_command holds once.
   */
  private confirmedOrder(managerId: string, spec: OrderSpec, call: { tool: string | null; command: string }, match: 'exact' | 'pattern'): OrderInfo | { error: string } | null {
    if (spec.question === undefined || spec.typed !== undefined) return null;
    const details = this.o.store.getQuestion(spec.question)?.details;
    if (!askedOrders(details)) return null;
    const o = this.o.store.ordersFromQuestion(spec.question).find((x) => x.managerId === managerId && x.sessionId === managerId && sameCall(x, { ...call, match }));
    if (!o) return null;
    if (!inForce(o)) return { error: `Order refused: order #${o.id}, which question #${spec.question} confirmed for this, is already ${statusText(o, this.o.userName)}; ask again for another.` };
    if (this.o.store.orderTaken(o.id)) return { error: `Order refused: order #${o.id}, which question #${spec.question} confirmed for this, is running in you now.` };
    if (spec.until !== undefined && spec.until !== o.until) {
      return { error: `Order refused: ${this.o.userName} confirmed order #${o.id} as "until": "${o.until}"; give that, or ask again with order_commands, which takes until.` };
    }
    return o;
  }

  /** The session start_session made for the order; a proposed one is put to the person now that it has its session. */
  attach(id: number, sessionId: string, now = Date.now()): void {
    this.o.store.setOrderSession(id, sessionId);
    const o = this.o.store.getOrder(id);
    if (o && proposed(o) && o.keepQuestion === null) this.askConfirm(o, now);
    this.changed();
  }

  /** Asks the person to confirm a proposed order, first in Waiting for you. */
  private askConfirm(o: OrderInfo, now: number): QuestionInfo {
    const title = (id: string) => this.o.store.getSession(id)?.title ?? id;
    const k = confirmQuestion(o, this.o.userName, this.o.tierOf(o.managerId), title(o.managerId), title(o.sessionId));
    const q = this.o.store.createQuestion({ sessionId: o.managerId, question: k.question, options: k.options, addressedTo: 'user', details: k.details });
    this.o.store.setOrderStatus(o.id, 'waiting', null, now, ['waiting'], q.id);
    this.o.publish({ type: 'question', question: q });
    return q;
  }

  /** start_session failed: the order never was; one the person's answer put in force stays the manager's (issue #815). */
  discard(id: number): void {
    if (this.o.store.getOrder(id)?.sessionId === '') this.o.store.deleteOrder(id);
  }

  /**
   * The order in force for this session that covers this call, if any. Of several, one that is free to run, and an exact
   * one before a pattern: a once-order still running, or a pattern used up by it, must not hold up another (issue #815).
   */
  covering(sessionId: string, toolName: string, input: Record<string, unknown>): OrderInfo | null {
    if (!SHELLS.includes(toolName) && !MCP_TOOL.test(toolName)) return null;
    const all = this.o.store.ordersInForce(sessionId).filter((o) => covers(o, toolName, input));
    const free = all.filter((o) => o.until === 'done' || !this.o.store.orderTaken(o.id));
    return free.find((o) => o.match === 'exact') ?? free[0] ?? all[0] ?? null;
  }

  /** Takes one run of the order; false when it is used up or no longer in force. */
  take(o: OrderInfo, now = Date.now()): boolean {
    const ok = this.o.store.takeOrder(o.id, now);
    if (ok) {
      this.changed();
    }
    return ok;
  }

  /** How the run ended: a once-order that ran is done; one that failed may run again, its error noted. */
  ran(id: number, ok: boolean, error: string | null, now = Date.now()): void {
    this.o.store.orderRan(id, ok, ok ? null : (error ?? 'the call failed').slice(0, 300), now);
    this.changed();
  }

  /** Held by away mode (the "ordered" kind off): refused, with the reason, until it runs or the person decides. */
  refused(id: number, reason: string, now = Date.now()): void {
    if (this.o.store.setOrderStatus(id, 'refused', reason, now, ['open', 'refused'])) this.changed();
  }

  /** The manager marks its own order done (order_done). */
  done(managerId: string, id: number, now = Date.now()): string {
    const o = this.o.store.getOrder(id);
    if (!o || o.managerId !== managerId) return `Order #${id} is not one of yours.`;
    if (!inForce(o)) return `Order #${id} is already ${statusText(o, this.o.userName)}.`;
    this.o.store.setOrderStatus(id, 'done', null, now, ['open', 'refused']);
    this.changed();
    return `Order #${id} is done; it allows nothing more.`;
  }

  /** The person cancels an order on the page: dropped, and its manager and session are told. */
  cancel(id: number, now = Date.now()): OrderInfo {
    const o = this.o.store.getOrder(id);
    if (!o) throw new Error(`There is no order #${id}.`);
    const note = `cancelled by ${this.o.userName} on the page at ${hhmm(now)}`;
    if (!this.o.store.setOrderStatus(id, 'dropped', note, now, ['open', 'refused', 'waiting'])) throw new Error(`Order #${id} is already ${statusText(o, this.o.userName)}.`);
    const text = `Ledung: ${this.o.userName} cancelled order #${id} on the page at ${hhmm(now)}. It is dropped: nothing runs under it any more.\n\n${fenced(callText(o))}`;
    this.o.tell(o.managerId, text);
    if (o.sessionId && o.sessionId !== o.managerId) this.o.tell(o.sessionId, text);
    this.changed();
    return this.o.store.getOrder(id)!;
  }

  /**
   * The end of an away period (issue #105, "After away"): every order recorded or run in it that is not done now waits
   * on the person's word, asked first in Waiting for you: keep it or drop it. Done ones are shown as done on the page.
   */
  settleAway(since: number, end: number, now = Date.now()): QuestionInfo[] {
    const asked: QuestionInfo[] = [];
    for (const o of this.o.store.ordersBetween(since, end)) {
      if (inForce(o)) asked.push(this.askKeep(o, o.note, now));
    }
    if (asked.length) this.changed();
    return asked;
  }

  /** Puts an order in force to waiting on the person's word, with a keep-it question first in Waiting for you. */
  private askKeep(o: OrderInfo, note: string | null, now: number, lost?: string): QuestionInfo {
    const k = keepQuestion(o, this.o.userName, this.o.tierOf(o.managerId), lost);
    const q = this.o.store.createQuestion({ sessionId: o.managerId, question: k.question, options: k.options, addressedTo: 'user', details: k.details });
    this.o.store.setOrderStatus(o.id, 'waiting', note, now, ['open', 'refused'], q.id);
    this.o.publish({ type: 'question', question: q });
    return q;
  }

  /**
   * A once-order whose run never reported back (review of PR #107, finding 4): the session ended, or Ledung restarted,
   * between the allow and the result. It stays taken, so it would read open and never run again; instead it waits on
   * the person's word, with why. Not given back by itself: the run may have happened, and a deploy shouldn't run twice
   * unasked.
   */
  lost(id: number, reason: string, now = Date.now()): QuestionInfo | null {
    const o = this.o.store.getOrder(id);
    if (!o || o.until !== 'once' || !inForce(o) || !this.o.store.orderTaken(id)) return null;
    const q = this.askKeep(o, `its run never reported back: ${reason}`, now, reason);
    this.changed();
    return q;
  }

  /** At Ledung's start: a once-order still taken has lost its run, whose result went to the Ledung that stopped. */
  recover(now = Date.now()): QuestionInfo[] {
    return this.o.store.takenOnceOrders().map((id) => this.lost(id, 'Ledung restarted while it ran', now)).filter((q) => q !== null);
  }

  /**
   * The person's answer to Ledung's question about an order. Confirm puts a proposed order in force, and its session is
   * told; Keep puts a not-done one back; Cancel and Drop end it; anything else leaves it waiting. Only the person's own
   * answer to the question the order waits on: never a manager's, never a forwarded one.
   */
  answered(q: QuestionInfo, away: AwayInfo | null = null, now = Date.now()): void {
    if (askedOrders(q.details)) return this.confirmCommands(q, away, now);
    const id = q.details?.order?.orderId;
    if (id === undefined || q.answeredBy !== 'user' || q.forwardedFrom !== null) return;
    if (this.o.store.getOrder(id)?.keepQuestion !== q.id) return;
    const a = (q.answer ?? '').trim();
    if (q.details!.order!.confirm) {
      const confirmed = picked(a, CONFIRM) && this.o.store.setOrderStatus(id, 'open', null, now, ['waiting'], null);
      const cancelled = !confirmed && picked(a, CANCEL)
        && this.o.store.setOrderStatus(id, 'dropped', `cancelled on ${this.o.userName}'s word`, now, ['waiting'], null);
      const o = this.o.store.getOrder(id)!;
      if (confirmed && o.sessionId && o.sessionId !== o.managerId) {
        this.o.tell(o.sessionId, `Ledung: ${this.o.userName} confirmed order #${id} on the page at ${hhmm(now)}. It allows ${allowsText(o, 'session')}:\n\n${fenced(callText(o))}`);
      }
      if (confirmed || cancelled) this.changed();
      return;
    }
    const changed = a.startsWith(KEEP) ? this.o.store.setOrderStatus(id, 'open', null, now, ['waiting'], null)
      : a.startsWith(DROP) ? this.o.store.setOrderStatus(id, 'dropped', `dropped on ${this.o.userName}'s word`, now, ['waiting'], null)
      : false;
    if (changed) this.changed();
  }
  /**
   * The person picked Confirm order on a manager's own question that showed the exact commands (issue #815): each one
   * they left ticked is an order in force in that manager, at once. The same rules as an order's other sources (attest):
   * the person's own answer, never a manager's or one passed on, and only Ledung's own option. One answer does it once.
   */
  private confirmCommands(q: QuestionInfo, away: AwayInfo | null, now: number): void {
    const asked = askedOrders(q.details)!;
    if (q.status !== 'answered' || q.answeredBy !== 'user' || q.forwardedFrom !== null || q.aboutRequest) return;
    if (this.o.store.getSession(q.sessionId)?.role !== 'manager' || this.o.store.ordersFromQuestion(q.id).length) return;
    const places = confirmedByAnswer(q, asked);
    if (!places.length) return;
    for (const p of places) {
      const e = asked.list[p]!;
      this.o.store.addOrder({
        managerId: q.sessionId, sessionId: q.sessionId, tool: e.tool ?? null, command: e.command, match: e.match, until: e.until,
        source: { kind: 'question', questionId: q.id }, words: q.answer!, wordsAt: q.answeredAt ?? now, createdAt: now, awaySince: away?.since ?? null,
      }, 'open');
    }
    if (!commandsExercised) {
      commandsExercised = true;
      exercisedLine("EXERCISED #815 a question's exact commands put in force by one Confirm order");
    }
    this.changed();
  }
}
