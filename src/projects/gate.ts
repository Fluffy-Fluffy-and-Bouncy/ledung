// Project settings that loosen what reaches the user (issue #107). A change that removes a sensitive
// pattern, gives the manager a new grant, lets its project tools run unasked, lets it change projects' settings (#306) or sets a new dev ship
// command, worktree setup command (part 3f) or outcome check command (#497) lets through what used to reach the user, so the server asks for the open page's key, like a
// sensitive decision (#104). Every other setting, and every tightening, still needs only the cookie
// (issue #107's Done bullet: "Other settings changes still work with the cookie").
import type { ProjectConfig } from '../config.ts';

const LISTS = ['commandPatterns', 'pathPatterns', 'mcpTools'] as const;

/**
 * Whether going from `before` (null: a new project, which starts with none of these) to the settings the
 * page sent loosens the sensitive gate. `after` is the request body, not yet checked: anything that is not
 * a list of patterns counts as an empty one, so a malformed body never counts as harmless.
 */
export function loosensGate(before: ProjectConfig | null, after: Record<string, unknown>): boolean {
  const had = before?.sensitive;
  const sent = record(after.sensitive);
  if (had && LISTS.some((l) => {
    const now = strings(sent[l]);
    return had[l].some((p) => !now.includes(p));
  })) return true;
  if (after.projectToolsUnasked === true && before?.projectToolsUnasked !== true) return true;
  // A manager that may change projects' settings could change its own sensitive list (issue #306).
  if (after.projectSettingsTools === true && before?.projectSettingsTools !== true) return true;
  // Antigravity asks nobody about these two, and what is searched for leaves the computer (issue #931).
  if (after.antigravityWebSearch === true && !(before && 'antigravityWebSearch' in before && before.antigravityWebSearch)) return true;
  if (after.antigravitySubagents === true && !(before && 'antigravitySubagents' in before && before.antigravitySubagents)) return true;
  // Free text and a pattern: a changed one may say more than the old, so any new one counts.
  // The worktree setup command (part 3f) is run by Ledung itself at each run's start, past every prompt and pattern
  // (final review of part 3, finding 1): a new or changed one is the user's alone, as a grant is.
  return newText(after.managerGrant, before?.managerGrant) || newText(after.devShipCommand, before?.devShipCommand)
    || newText(after.worktreeSetup, before?.worktreeSetup) || newCheckCommand(after.flowChecks, before?.flowChecks);
}

/**
 * An outcome check's command (#497) is run by Ledung itself when a session reports a checked outcome, past every prompt,
 * as the worktree setup command is: a new one, or a changed command, is the user's alone. A changed time limit or a
 * removed check runs nothing new. Anything sent that isn't a map of checks counts as loosening, so a malformed body is
 * never harmless.
 */
function newCheckCommand(sent: unknown, had: Record<string, { command: string }> | undefined): boolean {
  if (sent === undefined || sent === null) return false;
  if (typeof sent !== 'object' || Array.isArray(sent)) return true;
  return Object.entries(sent as Record<string, unknown>).some(([name, check]) => {
    const command = record(check).command;
    if (typeof command !== 'string') return true;
    return !had || !Object.hasOwn(had, name) || had[name]!.command !== command;
  });
}

function newText(sent: unknown, had: string | undefined): boolean {
  return typeof sent === 'string' && sent !== '' && sent !== had;
}

function record(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function strings(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
