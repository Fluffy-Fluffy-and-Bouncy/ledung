// The process's `EXERCISED #N` trace lines (agent-workflow, worker.md "EXERCISED line"): a fix logs one once per run,
// and a log watcher greps it to tell that the fix ran. They name this repository's issues and mean nothing to a user,
// so the npm package never prints them (#422, #428). Every run appends them to exercised.log in the data folder;
// a run from source (a clone, a release, a throwaway test Ledung) prints them as well, where the process reads them.
import fs from 'node:fs';
import path from 'node:path';
import { PACKAGED, userDataDir } from './paths.ts';

/** The trace file in the data folder. */
export const EXERCISED_FILE = 'exercised.log';
/** Past this size the file starts over: one line per fix per run, so it only fills over many runs. */
const MAX_BYTES = 256 * 1024;

export interface ExercisedTarget {
  /** Also print the line on the console; the npm package doesn't. */
  console: boolean;
  /** The file to append it to; null for none. */
  file: () => string | null;
}

const DEFAULT_TARGET: ExercisedTarget = {
  console: !PACKAGED,
  file: () => path.join(userDataDir(), EXERCISED_FILE),
};

/** Logs one `EXERCISED #N …` line; never throws, a trace must not break the path it traces. */
export function exercisedLine(line: string, target: ExercisedTarget = DEFAULT_TARGET): void {
  if (target.console) console.log(line);
  try {
    const file = target.file();
    if (!file) return;
    const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    const text = `${new Date().toISOString()} ${line}\n`;
    if (size > MAX_BYTES) fs.writeFileSync(file, text);
    else fs.appendFileSync(file, text);
  } catch {
    // An unwritable data folder: the line is lost, the fix runs on.
  }
}

/** A line exercisedLine wrote: its time, then EXERCISED and the issue, which may name its repository first (`name#N`). */
const ENTRY = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) (EXERCISED (?:[\w.-]+(?:\/[\w.-]+)?)?#(\d+)(?!\w).*)$/;
/** How many lines one issue gets, the newest: they land in a manager's context. */
const MAX_LINES = 50;
/** #221's own trace, once per run. */
let reported = false;

/**
 * exercised_lines (issue #221): the asked issues' lines, for a manager's play check. The data folder is closed to
 * sessions (#104), so Ledung reads this one file and gives only lines in the form above whose issue was asked for;
 * anything else in it is left out. An issue only mentioned in another's text doesn't count.
 */
export function exercisedReport(issues: number[], file: string = path.join(userDataDir(), EXERCISED_FILE)): string {
  let content: string;
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`${EXERCISED_FILE} could not be read (${(e as NodeJS.ErrnoException).code ?? 'unknown error'}).`);
    return `No ${EXERCISED_FILE} on this computer yet: no EXERCISED line has been logged.`;
  }
  const entries = content.split(/\r?\n/).map((l) => ENTRY.exec(l)).filter((e) => e !== null);
  let found = false;
  const parts = [...new Set(issues)].map((issue) => {
    const own = entries.filter((e) => Number(e[3]) === issue);
    if (!own.length) return `#${issue}: no line.`;
    found = true;
    const left = own.length - MAX_LINES;
    return [`#${issue}: ${own.length} line(s)${left > 0 ? `, the newest ${MAX_LINES} shown` : ''}`, ...own.slice(-MAX_LINES).map((e) => `  ${e[1]} ${e[2]}`)].join('\n');
  });
  // The file starts over when full, so "no line" says nothing about the time before its first one.
  if (entries.length) parts.push(`The log on this computer goes back to ${entries[0]![1]}.`);
  // Not on a full log: this trace would start the file over, and reading must not lose the lines just given.
  if (found && !reported && Buffer.byteLength(content) <= MAX_BYTES) {
    reported = true;
    exercisedLine("EXERCISED #221 a manager read issues' EXERCISED lines");
  }
  return parts.join('\n');
}
