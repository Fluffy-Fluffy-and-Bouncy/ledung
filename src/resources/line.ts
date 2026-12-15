// The line for a free place (step 6b): priority first (critical, high, normal), then who waited longest. The count limit
// that formed it is gone (issue #531): it orders only sessions an older Ledung left waiting.
import type { Priority } from '../shared/protocol.ts';

const RANK: Record<Priority, number> = { critical: 0, high: 1, normal: 2 };

export interface LineEntry {
  id: string;
  priority: Priority;
  /** When it started waiting. */
  since: number;
}

export function lineOrder(entries: LineEntry[]): string[] {
  return [...entries].sort((a, b) => RANK[a.priority] - RANK[b.priority] || a.since - b.since).map((e) => e.id);
}

