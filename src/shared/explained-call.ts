// Where a question's text shows the call it is about, so its explanation is drawn right under it (issue #891): Ledung
// writes such a question's text itself, the call in the middle. Shared by what writes it and the page.
import type { QuestionInfo } from './protocol.ts';
import { callBlock } from './tool-call.ts';

/** The sentence after the call in a manager's question about a session's request (issue #51, Management.requestQuestion). */
export const REQUEST_ANSWERS = '"Allow once" allows exactly this request, once.';

/** The text up to and with the call, and what follows it. A call that isn't found: all of it, then nothing. */
export function splitAtCall(q: Pick<QuestionInfo, 'details' | 'aboutRequest'>, text: string): [string, string] {
  const at = q.details?.refusal ? afterRefusedCall(q.details.refusal, text) : q.aboutRequest ? afterRequest(text) : -1;
  return at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at).replace(/^\n+/, '')];
}

function afterRefusedCall(r: Parameters<typeof callBlock>[0], text: string): number {
  const call = callBlock(r);
  const at = text.indexOf(call);
  return at < 0 ? -1 : at + call.length;
}

/**
 * The request's own fence, longer than any run of backticks in the call, so nothing in the call can end it early or
 * pass for the sentence after it. A call without input has no fence; a later one is then the manager's note.
 */
function afterRequest(text: string): number {
  const sentence = text.indexOf(`\n\n${REQUEST_ANSWERS}`);
  const open = /\n(`{3,})\n/.exec(text);
  if (!open || (sentence >= 0 && sentence < open.index)) return sentence;
  const close = `\n${open[1]}\n`;
  // From the opening line's own end, so an empty call's fence still closes.
  const end = text.indexOf(close, open.index + open[0].length - 1);
  return end < 0 ? -1 : end + close.length - 1;
}
