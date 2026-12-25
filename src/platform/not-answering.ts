// When Ledung stopped answering, written down where it is found afterwards (issue #840): not-answering.log in the data
// folder. Two write to it. The core writes when a folder stops answering and when it answers again (folder-fs.ts); the
// launcher, a process of its own, asks the core every so often and writes when the core itself doesn't answer, with
// the time of its last answer. After a freeze that ends in a restart of the computer, the lines are still there.
import fs from 'node:fs';
import path from 'node:path';
import type { HeldFolder } from '../shared/protocol.ts';
import { answersSignIn, configuredPort, savedToken } from './running.ts';
import { userDataDir } from './paths.ts';

export const NOT_ANSWERING_FILE = 'not-answering.log';
/** Past this size the file starts over: a few lines per freeze never reach it soon. */
const MAX_BYTES = 256 * 1024;

/** One line, with its time, on the console (ledung.log in the background) and in the file. Never throws. */
export function noteNotAnswering(text: string, dataDir?: string): void {
  console.log(text);
  try {
    const file = path.join(dataDir ?? userDataDir(), NOT_ANSWERING_FILE);
    const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    const line = `${new Date().toISOString()} ${text}\n`;
    if (size > MAX_BYTES) fs.writeFileSync(file, line);
    else fs.appendFileSync(file, line);
  } catch {
    // The console has it.
  }
}

/** The lines for the folders that stopped answering, and those that answer again, between two states. */
export function heldChanges(before: readonly HeldFolder[], now: readonly HeldFolder[]): string[] {
  const has = (list: readonly HeldFolder[], f: HeldFolder) => list.some((x) => x.folder === f.folder);
  return [
    ...now.filter((f) => !has(before, f)).map((f) => `${f.folder} does not answer since ${new Date(f.since).toISOString()}: ${f.platform === 'darwin' ? 'macOS' : 'the system'} is holding file access there. Ledung goes on without it.`),
    ...before.filter((f) => !has(now, f)).map((f) => `${f.folder} answers again.`),
  ];
}

const seconds = (ms: number) => (ms < 120_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);

export interface CoreWatchOptions {
  /** Whether the core answers now. */
  answers: () => Promise<boolean>;
  note: (text: string) => void;
  everyMs?: number;
  /** Written down after this many asks in a row without an answer, so a busy moment is not one. */
  misses?: number;
  now?: () => number;
}

/**
 * Asks the core until stopped. Nothing is said before its first answer: a slow start is no freeze. An ask that comes
 * long after it was due, as after the computer slept, starts the count over.
 */
export function watchCore(o: CoreWatchOptions): { stop: () => void } {
  const everyMs = o.everyMs ?? 15_000;
  const misses = o.misses ?? 3;
  const now = o.now ?? Date.now;
  let lastAnswer: number | null = null;
  let missed = 0;
  let told = false;
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  const plan = () => {
    const due = now() + everyMs;
    timer = setTimeout(() => void ask(now() - due > everyMs), everyMs);
    timer.unref();
  };
  const ask = async (slept: boolean) => {
    const ok = await o.answers().catch(() => false);
    if (stopped) return;
    if (ok) {
      if (told) o.note(`Ledung answers again, ${seconds(now() - lastAnswer!)} after its last answer.`);
      lastAnswer = now();
      missed = 0;
      told = false;
    } else if (lastAnswer !== null) {
      missed = slept ? 0 : missed + 1;
      if (missed >= misses && !told) {
        told = true;
        o.note(`Ledung stopped answering: its last answer was at ${new Date(lastAnswer).toISOString()}, and it still runs. A folder named just before this in the log is the likely reason; otherwise something holds Ledung itself.`);
      }
    }
    plan();
  };
  plan();
  return { stop: () => { stopped = true; if (timer) clearTimeout(timer); } };
}

/** The launchers' watch on the core they started; call stop when it exits. */
export function watchStartedCore(configFile: string, times: Pick<CoreWatchOptions, 'everyMs' | 'misses'> & { timeoutMs?: number } = {}): { stop: () => void } {
  return watchCore({
    ...times,
    note: (text) => noteNotAnswering(text),
    answers: async () => {
      const port = configuredPort(configFile);
      const token = savedToken();
      return port !== null && token !== null && answersSignIn(port, token, times.timeoutMs ?? 10_000);
    },
  });
}
