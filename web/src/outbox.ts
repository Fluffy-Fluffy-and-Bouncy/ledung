// The Outbox page's pure parts (issue #513 part 4): the kinds' names, the filters, and when a post was made.
import type { OutboxEntry, OutboxKind } from '../../src/shared/protocol.ts';

export const KIND_LABEL: Record<OutboxKind, string> = {
  issue: 'Issue', 'issue-comment': 'Issue comment', 'issue-edit': 'Issue edit', pr: 'PR', 'pr-comment': 'PR comment',
  'pr-review': 'PR review', 'pr-edit': 'PR edit', api: 'API write', tracker: 'Tracker', board: 'Board post',
};

/** The kind as shown: a tracker's write names its server ("linear write"). */
export function kindLabel(e: OutboxEntry): string {
  return e.kind === 'tracker' && e.server ? `${e.server} write` : KIND_LABEL[e.kind] ?? e.kind;
}

/** The filters: a project or all (''), a run, all ('') or none (NOT_IN_RUN). */
export interface OutboxFilters {
  project: string;
  run: string;
}
export const NOT_IN_RUN = '\u0000none';
export const NO_OUTBOX_FILTERS: OutboxFilters = { project: '', run: '' };

export function filterOutbox(entries: readonly OutboxEntry[], f: OutboxFilters): OutboxEntry[] {
  return entries.filter((e) => (!f.project || e.project === f.project) && (!f.run || (f.run === NOT_IN_RUN ? !e.run : e.run === f.run)));
}

/** The projects and runs the filters offer: those the entries have; the runs of the chosen project only. */
export function outboxChoices(entries: readonly OutboxEntry[], project: string): { projects: string[]; runs: string[]; notInRun: boolean } {
  const projects = [...new Set(entries.map((e) => e.project))].sort((a, b) => a.localeCompare(b));
  const mine = entries.filter((e) => !project || e.project === project);
  // Newest run first, as the entries are.
  const runs = [...new Set(mine.map((e) => e.run).filter((r): r is string => !!r))];
  return { projects, runs, notInRun: mine.some((e) => !e.run) };
}

const DAY = 24 * 60 * 60 * 1000;

/** "16:58" today, "Yesterday 16:58", else "27 Nov 16:58". */
export function whenLabel(at: number, now: number = Date.now()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (at >= today.getTime()) return time;
  if (at >= today.getTime() - DAY) return `Yesterday ${time}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}
