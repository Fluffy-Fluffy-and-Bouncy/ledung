// The dev ship command a project's workflow documents, checked against the project's own pattern (issue #263): a stale
// pattern had held every dev ship in away mode for two weeks, and nobody could tell why. The command is read from the
// DEV_SHIP_CMD row of the workflow's projectConfig, so nothing here knows a project.
import { classify } from './away.ts';
import { rawConfigValues } from './start-reading.ts';

export const DEV_SHIP_KEY = 'DEV_SHIP_CMD';

/** A documented dev ship command that away mode would not take for the project's dev ship. */
export interface DevShipMismatch {
  command: string;
  pattern: string;
}

/**
 * The command in the config's DEV_SHIP_CMD row, or null: no such row, or it says there is none. The cell may be prose
 * around the command, so it is the first `code` with a space in it, else the first `code`, else the whole cell. One
 * with a <placeholder> is null too: what will stand there is not known, so it can't be checked.
 */
export function documentedDevShip(configText: string | null): string | null {
  const raw = rawConfigValues(configText).get(DEV_SHIP_KEY)?.replace(/\\\|/g, '|').replace(/\*\*/g, '').trim();
  if (!raw || /^`?(?:none|n\/a|off|unknown|-+|—)`?(?![\w/-])/i.test(raw)) return null;
  const code = [...raw.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim()).filter(Boolean);
  const command = code.find((c) => /\s/.test(c)) ?? code[0] ?? raw;
  return /<[^<>]+>/.test(command) ? null : command;
}

/** The documented command when the project's pattern doesn't take it for the dev ship; null when it does, or either is missing. */
export function devShipMismatch(configText: string | null, pattern: string | null): DevShipMismatch | null {
  const command = pattern ? documentedDevShip(configText) : null;
  return pattern && command && classify(command, pattern).kind !== 'devShip' ? { command, pattern } : null;
}

/** What the project's manager is told about it at every start and resume. */
export function devShipWarning(m: DevShipMismatch, userName: string): string {
  return `Warning: the process config documents the dev ship command (${DEV_SHIP_KEY}) as \`${m.command}\`, which does not match the project's dev ship command pattern \`${m.pattern}\`, so away mode holds it. `
    + `Tell ${userName} once (ask_user): either the config is out of date, or the pattern is, and that is ${userName}'s to change (the project's settings, Manager's powers); a changed pattern counts from your next start.`;
}
