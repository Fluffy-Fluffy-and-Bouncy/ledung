// A project's board settings as the page edits them (docs/steps/message-board.md, "Per project"): since issue #755 a
// list of boards, each with its own repo, on/off, allowlist, channels and front desk. A project with one board shows
// and saves exactly the one it had. Kept apart from the component so it can be tested.
import type { BoardStatus, ProjectBoardEntryView } from '../../src/shared/protocol.ts';

/** One board as typed: channels as the box holds them. */
export interface BoardEntryForm { enabled: boolean; repo: string; allow: string[]; channels: string; frontDesk: boolean }
export interface BoardForm { boards: BoardEntryForm[] }

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const sameLogin = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A board not chosen yet, as a new project has and "Add another board" adds. */
export const blankBoard = (): BoardEntryForm => ({ enabled: false, repo: '', allow: [], channels: '', frontDesk: false });

/** A project's boards as saved: every board, its first first; one with no repo when it has none yet. */
export function boardFormOf(board: BoardStatus | null, project: string): BoardForm {
  const s = board?.projects[project];
  if (!s) return { boards: [blankBoard()] };
  // A status from before several boards has only the first (`boards` left out).
  const entries: Omit<ProjectBoardEntryView, 'ignored'>[] = s.boards ?? [{
    enabled: s.enabled, repo: s.repo, allow: s.allow, channels: s.channels,
    frontDesk: !!s.repo && board?.boards.find((b) => b.repo === s.repo)?.frontDesk === project,
  }];
  return {
    boards: (entries.length ? entries : [null]).map((e) => (e
      ? { enabled: e.enabled, repo: e.repo ?? '', allow: [...e.allow], channels: e.channels.join(' '), frontDesk: !!e.repo && e.frontDesk }
      : blankBoard())),
  };
}

const plainChannels = (s: string) => s.split(/[\s,]+/).filter(Boolean).map((c) => c.replace(/^#/, '').toLowerCase()).join(' ');

/** How many fields of one board differ. */
function entryChanges(form: BoardEntryForm, current: BoardEntryForm): number {
  return [
    form.enabled !== current.enabled, form.repo.trim() !== current.repo, form.frontDesk !== current.frontDesk,
    plainChannels(form.channels) !== plainChannels(current.channels),
    form.allow.length !== current.allow.length || form.allow.some((l) => !current.allow.some((c) => sameLogin(c, l))),
  ].filter(Boolean).length;
}

/**
 * How many of the board settings differ from what is saved: they count in the project tab's Save bar (issue #366).
 * Boards are matched by place; one added or removed counts once.
 */
export function boardChanges(form: BoardForm, current: BoardForm): number {
  let n = Math.abs(form.boards.length - current.boards.length);
  for (let i = 0; i < Math.min(form.boards.length, current.boards.length); i++) n += entryChanges(form.boards[i]!, current.boards[i]!);
  return n;
}

/** Why the board changes can't be saved yet, or null. */
export function boardBlocked(form: BoardForm): string | null {
  const several = form.boards.length > 1;
  const seen = new Set<string>();
  for (const b of form.boards) {
    const repo = b.repo.trim();
    if (repo && !REPO.test(repo)) return 'The board repository is owner/name.';
    if (b.enabled && !repo) return 'Name the board repository to turn the board on.';
    if (several && !repo) return 'Choose a repository for every board, or remove the one without.';
    if (repo && seen.has(repo.toLowerCase())) return `${repo} is listed twice: each board repository once.`;
    seen.add(repo.toLowerCase());
  }
  return null;
}

/** What the page sends (POST /api/board-projects/<name>, boards). */
export function boardsToApi(form: BoardForm): { enabled: boolean; repo: string | null; allow: string[]; channels: string[]; frontDesk: boolean }[] {
  return form.boards.map((b) => {
    const repo = b.repo.trim();
    return { enabled: b.enabled, repo: repo || null, allow: b.allow, channels: b.channels.split(/[\s,]+/).filter(Boolean), frontDesk: b.frontDesk && !!repo };
  });
}

/** Removes a board; the last one removed leaves a board not chosen yet, as a project without one has. */
export function removeBoard(form: BoardForm, index: number): BoardForm {
  const boards = form.boards.filter((_, i) => i !== index);
  return { boards: boards.length ? boards : [blankBoard()] };
}
