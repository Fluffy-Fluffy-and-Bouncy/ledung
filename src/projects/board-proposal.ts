// Managers' propose_project_board (issue #873): a project's message board setting, always the person's to approve
// (Martin, 2026-12-28, question #3536 "a — Build it into Ledung"). Who is on a board's allowlist can write to that
// project's manager, so nothing here ever runs unasked, not even a change that takes someone off.
//
// The request's text says the board before and after and every other board the project has. It is also what an approval
// is compared with when the change is saved, so a project whose boards changed meanwhile never gets what nobody saw.
import { z } from 'zod';
import type { BoardPlan, PlannedBoard } from '../board/boards.ts';

/** The tool's short name; its full one, as a call shows it. */
export const BOARD_PROPOSAL = 'propose_project_board';
export const BOARD_PROPOSAL_TOOL = `mcp__ledung__${BOARD_PROPOSAL}`;

export const BOARD_PROPOSAL_INPUT = {
  project: z.string().min(1).describe('The project name, as list_projects shows it; your own project too.'),
  repo: z.string().min(3).max(200).describe("The board's GitHub repository, as owner/name. One the project already uses: that board is changed; any other: it is added."),
  newRepo: z.string().min(3).max(200).optional().describe('Moves the board named by repo to this repository, as owner/name.'),
  enabled: z.boolean().optional().describe('On or off. Left out: a new board is on, one the project has keeps its state.'),
  allow: z.array(z.string().min(1).max(60)).max(100).optional().describe("The GitHub logins whose posts may reach the project's manager: the whole list, as it should be. Left out: kept, or nobody for a new board."),
  channels: z.array(z.string().min(1).max(60)).max(50).optional().describe('The #channels its manager follows: the whole list. Left out: kept, or none for a new board.'),
  frontDesk: z.boolean().optional().describe("Whether the project gets the posts addressed to just this computer's login on this board; one project per board repository."),
  copyFrom: z.string().min(1).optional().describe('Another project that uses this repo: take its allowlist and channels for it. Not together with allow, channels or newRepo.'),
};
const Input = z.object(BOARD_PROPOSAL_INPUT).strict();
export type BoardProposal = z.infer<typeof Input>;

/** A call's raw input, or why it can't be one: refused, never asked, since a request must show all it does. */
export function parseBoardProposal(raw: unknown): BoardProposal {
  const r = Input.safeParse(raw);
  if (r.success) return r.data;
  throw new Error(`${BOARD_PROPOSAL} can't use this input: ${r.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`);
}

const people = (logins: string[]) => logins.map((l) => `@${l}`).join(', ');

/** A board's whole setting in plain words. */
function settingText(b: PlannedBoard): string {
  return [
    b.enabled ? 'on' : 'off',
    `allowlist: ${people(b.allow) || 'nobody'}`,
    `channels: ${b.channels.join(', ') || 'none'}`,
    `front desk: ${b.frontDesk ? 'yes' : 'no'}`,
  ].join('; ');
}

/** What the person is asked, whole: the project, the board, before and after, who could write and read, the other boards. */
export function boardProposalText(project: string, { before, after, others, replaced }: BoardPlan): string {
  const had = before?.enabled ? before.allow : [];
  const added = after.allow.filter((l) => !had.some((x) => x.toLowerCase() === l.toLowerCase()));
  const writers = !after.enabled ? 'nobody, as it is off'
    : !after.allow.length ? 'nobody yet, as its allowlist is empty'
      : `${people(after.allow)}${added.length ? ` (new: ${people(added)})` : ''}`;
  const board = !before ? `\`${after.repo}\`, new for this project`
    : before.repo !== after.repo ? `\`${before.repo}\`, moved to \`${after.repo}\`` : `\`${after.repo}\``;
  return [
    `a change to the message boards of the project "${project}":\n`,
    `- **Board:** ${board}`,
    `- **Before:** ${before ? settingText(before) : 'the project does not use this board'}`,
    `- **After:** ${settingText(after)}`,
    ...(replaced ? [`- **Replaced by it:** the setting saved with no repository chosen yet (allowlist: ${people(replaced.allow) || 'nobody'}; channels: ${replaced.channels.join(', ') || 'none'})`] : []),
    `- **Who could then write to the manager of "${project}" on this board:** ${writers}`,
    `- **Who can read the posts:** everyone with access to \`${after.repo}\` on GitHub`,
    `- **The project's other boards, left as they are:** ${others.map((b) => `\`${b.repo}\` (${settingText(b)})`).join(', ') || 'none'}`,
  ].join('\n');
}

/** What the manager is told once it is saved. */
export function boardSavedText(project: string, { after }: BoardPlan): string {
  return `Saved: "${project}" has the board ${after.repo} (${settingText(after)}). It works at once; a manager that is running gets the board's tools at its next start or resume.`;
}
