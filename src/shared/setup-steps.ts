// Set-up instructions as numbered steps (#550, Simon's review, question #2999: "it's a bit difficult to know what's
// the command vs not the commands"). They travel as plain text, since a refused session start and an error carry only
// a message: a numbered line is a step, a line indented four spaces is a command to copy whole, any other line is a
// sentence. Read as plain text (a log, a terminal) it says the same; the page draws each command in a block of its own
// with a Copy button. Only a real command goes on a command line: what to type inside Claude Code is a step of its own.

export interface SetupStep {
  /** What to do, in plain words; a command it names is on its own line, never in the sentence. */
  text: string;
  /** The command for this step, copied whole. */
  command?: string;
}

/**
 * What the page draws, in order: sentences, commands outside a step, and lists of steps. A list starts again at its
 * "1.", so two places' help joined (a computer's and a container's) are two lists.
 */
export type SetupPart = { text: string } | { command: string } | { steps: { text: string; commands: string[] }[] };

const INDENT = '    ';

/** The text of these steps, with sentences before and after; empty ones are left out. */
export function stepsText(intro: string | null, steps: SetupStep[], outro: string | null = null): string {
  const lines: string[] = [];
  if (intro) lines.push(intro);
  steps.forEach((s, i) => {
    lines.push(`${i + 1}. ${s.text}`);
    if (s.command) lines.push(INDENT + s.command);
  });
  if (outro) lines.push(outro);
  return lines.join('\n');
}

/** The parts of a text made by stepsText; a text without steps is sentences only (an old message, another problem). */
export function readSteps(text: string): SetupPart[] {
  const parts: SetupPart[] = [];
  let list: { text: string; commands: string[] }[] | null = null;
  for (const line of text.split('\n')) {
    const step = /^(\d+)\. (.*)$/.exec(line);
    if (step) {
      if (!list || step[1] === '1') parts.push({ steps: list = [] });
      list.push({ text: step[2]!, commands: [] });
    } else if (line.startsWith(INDENT) && line.trim()) {
      const command = line.slice(INDENT.length);
      if (list?.length) list.at(-1)!.commands.push(command);
      else parts.push({ command });
    } else if (line.trim()) {
      // A sentence after a list ends it.
      list = null;
      parts.push({ text: line });
    }
  }
  return parts;
}

/** Whether a text has steps the page draws as such. */
export function hasSteps(text: string): boolean {
  return /^1\. /m.test(text);
}

/**
 * A text's first line for a one-line place (a session's status line, a list): its last sentence dropped when it only
 * leads into the steps ("To sign in:"), so the line says what is wrong and nothing that is cut off.
 */
export function firstLine(text: string): string {
  const line = text.split('\n')[0]!;
  return line.replace(/(?<=[.!?])\s+[^.!?]*:$/, '');
}
