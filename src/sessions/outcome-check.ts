// An outcome check (#497, Martin 2026-12-08, Ledung question #2076 "b"): the flow names a check on an outcome, the
// project's settings give the command for that name, and Ledung runs it in the run's folder when a session reports
// that outcome. The run's values go in as FLOW_* environment variables, never into the command text, since the ref
// and the note are a session's own words. It runs through the same runner as a "!" command (shell-run.ts), so on a
// time limit everything it started is ended, its whole process tree on Windows too, and a container's inside it.
import { FLOW_CHECK_SECONDS } from '../config.ts';
import { startShell, type ShellResult } from '../runners/shell-run.ts';
import type { WorktreeHost } from './run-worktrees.ts';

/** The most of a check's output Ledung keeps, as for the worktree setup command. */
const KEPT_CHARS = 4000;
/** The most lines of its output a refusal quotes (#497, Done looks like). */
export const QUOTED_LINES = 6;

/** What a check said: passed, or why not, with the lines to quote. */
export interface CheckResult {
  passed: boolean;
  /** failed: it ran and said no; timeout: stopped at its time limit; start: it could not start. */
  why: 'passed' | 'failed' | 'timeout' | 'start';
  /** Its output's last lines, at most QUOTED_LINES; the line that passed it when `pass` did. */
  lines: string[];
  exitCode: number | null;
}

/** The setting for one check, as the project's settings keep it. */
export interface CheckCommand {
  command: string;
  timeoutSeconds?: number;
}

/**
 * Exit codes a POSIX shell gives a command it could not start: 126, found but not runnable; 127, not found. Said as
 * "could not start" rather than as a no, so the person reads a setting to fix, not a check that failed.
 */
const NOT_STARTED = new Set([126, 127]);

/** The result read: `pass` given, a line of the output starting with it (spaces before it aside); else exit code 0. */
export function readCheck(r: Pick<ShellResult, 'stdout' | 'stderr' | 'exitCode' | 'cut'>, pass: string | undefined): CheckResult {
  const all = `${r.stdout}${r.stdout && r.stderr && !r.stdout.endsWith('\n') ? '\n' : ''}${r.stderr}`.slice(-KEPT_CHARS);
  const lines = all.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
  const last = lines.slice(-QUOTED_LINES);
  if (r.cut === 'timeout') return { passed: false, why: 'timeout', lines: last, exitCode: null };
  // No exit code and not cut: the shell itself could not be started (spawn failed), or it was ended by a signal.
  if (r.exitCode === null || NOT_STARTED.has(r.exitCode)) return { passed: false, why: 'start', lines: last, exitCode: r.exitCode };
  if (pass !== undefined) {
    const hit = lines.find((l) => l.trimStart().startsWith(pass));
    return hit !== undefined ? { passed: true, why: 'passed', lines: [hit], exitCode: r.exitCode } : { passed: false, why: 'failed', lines: last, exitCode: r.exitCode };
  }
  return { passed: r.exitCode === 0, why: r.exitCode === 0 ? 'passed' : 'failed', lines: last, exitCode: r.exitCode };
}

/** Runs a check's command in `cwd` through the project's host, with `env` added to its environment. */
export async function runCheck(host: WorktreeHost, check: CheckCommand, cwd: string, env: Record<string, string>, pass: string | undefined): Promise<CheckResult> {
  const seconds = check.timeoutSeconds ?? FLOW_CHECK_SECONDS;
  let spec;
  try {
    spec = host.shell(check.command, cwd, env);
  } catch (e) {
    return { passed: false, why: 'start', lines: [(e as Error).message], exitCode: null };
  }
  const result = await startShell(spec, { timeoutMs: seconds * 1000, maxChars: KEPT_CHARS }).done;
  return readCheck(result, pass);
}

/** A check's result in words, after "its check "name"", for the reply: what happened, then the lines it printed. */
export function checkSaid(r: CheckResult, seconds: number): string {
  const head = r.why === 'timeout' ? `did not answer within ${seconds} s and was stopped, with everything it started`
    : r.why === 'start' ? `could not start${r.exitCode !== null ? ` (exit code ${r.exitCode})` : ''}`
    : r.why === 'failed' ? `says no${r.exitCode !== null && r.exitCode !== 0 ? ` (exit code ${r.exitCode})` : ''}`
    : 'passed';
  return r.lines.length ? `${head}:\n${r.lines.map((l) => `  ${l}`).join('\n')}` : `${head}, and printed nothing.`;
}
