// After a clear, the fresh conversation gets the person's last messages to the session (issue #705; Martin, 2026-12-17,
// Ledung question #2672: "a — Both"): a request typed only in the chat is otherwise lost with the context, since the
// "then" note is the old conversation's own summary and a /clear the person types has none.
import type { QuestionInfo, StoredMessage } from '../shared/protocol.ts';
import { refusalOf } from './refusals.ts';

/** How many of the person's messages a clear carries (issue #705). */
export const CARRY_COUNT = 3;
/** How many of the newest user rows are looked through for them: Ledung's own deliveries are user rows too. */
export const CARRY_SCAN = 500;

export interface CarriedWord {
  at: number;
  text: string;
}

// A slash command (/clear, /compact note…) is an instruction to the agent, not a message: the /clear itself is never
// one of the three. A path such as "/Volumes/x is wrong" is a message: a command's name ends at a space or the end.
const COMMAND = /^\/[A-Za-z][\w:-]*(?:\s|$)/;

/**
 * The person's last `count` messages among a session's user rows (oldest first): what they typed into it, and their
 * answers to its questions as the session received them. Ledung's deliveries (a manager's message, a session's report,
 * a workflow step, a note) carry `from` and count only for the answers of the person they carry; a manager's decision
 * under its standing grant is not the person's.
 */
export function personsLastWords(rows: StoredMessage[], question: (id: number) => QuestionInfo | undefined, count = CARRY_COUNT): CarriedWord[] {
  const words: CarriedWord[] = [];
  for (const m of rows) {
    if (m.kind !== 'user' || !m.data) continue;
    if (!m.data.from) {
      const text = typeof m.data.text === 'string' ? m.data.text : '';
      if (COMMAND.test(text.trimStart())) continue;
      const images = Array.isArray(m.data.images) ? m.data.images.length : 0;
      const note = images ? `[${images === 1 ? 'an image was' : `${images} images were`} attached; not carried]` : '';
      const said = [text, note].filter(Boolean).join('\n\n');
      if (said.trim()) words.push({ at: m.at, text: said });
      continue;
    }
    for (const id of Array.isArray(m.data.answerTo) ? m.data.answerTo : []) {
      const q = typeof id === 'number' ? question(id) : undefined;
      if (q?.answeredBy !== 'user' || q.answer === null) continue;
      // Ledung's own questions on the session's behalf (a refused call, an order to keep at away's end): the session never
      // asked them and was given Ledung's text about them, so a bare "Answer to your question" would read as a stray
      // permission; their answer has already done its work (self-check finding 1).
      if (refusalOf(q) || q.details?.order) continue;
      words.push({ at: q.answeredAt ?? m.at, text: `Answer to your question #${q.id}:\n\n${q.answer}` });
    }
  }
  return words.slice(-count);
}

/** "Thu 17 Dec 2026 08:41 CET", in this computer's time zone, as the prompt's time line gives it. */
function stamp(at: number): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short', hourCycle: 'h23',
  }).formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} ${p.year} ${p.hour}:${p.minute} ${p.timeZoneName}`;
}

/** The block the fresh conversation gets, or null when the person said nothing to the session. */
export function carryText(words: CarriedWord[], userName: string): string | null {
  if (!words.length) return null;
  const head = words.length === 1
    ? `Your conversation was just cleared. The last message ${userName} sent this session before the clear, word for word with its time, kept by Ledung so a request made only in the chat is not lost:`
    : `Your conversation was just cleared. The last ${words.length} messages ${userName} sent this session before the clear, oldest first, word for word with their times, kept by Ledung so a request made only in the chat is not lost:`;
  const body = words.map((w, i) => `Message ${i + 1} of ${words.length}, from ${userName} at ${stamp(w.at)}:\n\n${w.text}`);
  return [head, ...body].join('\n\n---\n\n') + `\n\n---\n\n(End of ${userName}'s messages. Check each against your notes and handoff: what was asked, and whether it is done.)`;
}
