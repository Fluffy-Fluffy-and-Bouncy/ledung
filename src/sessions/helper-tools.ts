// The Ledung Helper's tools (docs/steps/ledung-helper.md): Ledung's settings only. The project tools keep the
// managers' names, so the approvals that already guard them apply unchanged: add_project and create_project are
// always the person's to approve (USER_APPROVED_TOOLS), set_project_settings and set_project_basics go through the
// settings hook, which asks the person for a change that loosens what reaches them. No session or board tool.
// A project's runs are read and started (#600); start_run is asked of the person when the run's steps start sessions.
// A project's manager: why it isn't running is read (project_status), and start_manager is always the person's (#758).
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { claudeToolServer } from '../providers/claude.ts';
import { tool, type LedungToolSet } from '../providers/tools.ts';
import { z } from 'zod';
import { EFFORT_LEVELS, PERMISSION_MODES, type PermissionMode } from '../shared/protocol.ts';
import { SETTINGS_PATCH, type SettingsPatch } from '../projects/settings-tools.ts';
import { CardSchema, type HelperCard } from '../shared/helper-cards.ts';
import { SETUP_STEP_IDS, type SetupStepId } from '../shared/setup.ts';
import { BASICS_PATCH, helperInstructions, START_RUN, type BasicsPatch, type StartRunArgs } from './helper.ts';
import { LEDUNG_SERVER, type NewProjectArgs, type ProjectArgs } from './tools.ts';
import { toolDescriptions, type DescribeTools } from './tool-descriptions.ts';

/** The helper's tools, bound to it. Each throws with a reason the helper is told. */
export interface HelperHandlers {
  setupStatus(): string;
  setupStep(step: SetupStepId, mark: 'done' | 'skipped'): string;
  setUserName(name: string): string;
  listProjects(): string;
  /** Why a project's manager isn't running, and its sessions' state and status lines, read only (#758). */
  projectStatus(project: string): string;
  /** A project's manager started or resumed, only on the person's Allow on its approval card (#758). */
  startManager(project: string): Promise<string>;
  addProject(args: ProjectArgs): Promise<string>;
  createProject(args: NewProjectArgs): Promise<string>;
  projectSettings(project?: string): string;
  setProjectSettings(patch: SettingsPatch): string;
  setProjectBasics(patch: BasicsPatch): string;
  workflowFiles(project: string): Promise<string>;
  proposeWorkflow(project: string, changes: { file: string; text?: string; remove?: boolean }[], why: string): Promise<string>;
  /** A project's workflow runs, or one in full (#600), read only. */
  workflowRuns(project: string, run?: string): Promise<string>;
  /** A run the person asked for, coordinated by the project's manager (#600). */
  startRun(args: StartRunArgs): Promise<string>;
  /** The turn's one message to the person, with its card if any (acceptance round 4: structural, not by instruction). */
  reply(text: string, card: HelperCard | undefined): string;
  /** Every setting, with its value and how to change it (docs/steps/ledung-helper.md, "Every setting"). */
  ledungSettings(): string;
  changeLedungSetting(input: { setting: string; value?: unknown; project?: string }): string;
  /** The installed version and the one an update would install (#717). */
  checkLedungUpdate(): Promise<string>;
  /** Settings → About's update, only on the person's Allow on its approval card (#717). */
  updateLedung(to: string): string;
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });

async function safely(fn: () => string | Promise<string>) {
  try {
    return text(await fn());
  } catch (e) {
    return { content: [{ type: 'text' as const, text: (e as Error).message }], isError: true };
  }
}

/** A project's settings as add_project and create_project take them: the managers' fields, without lockdown off-switches. */
const projectFields = {
  name: z.string().min(1).describe('The project name: letters, digits, spaces, ".", "_" or "-", starting with a letter or digit.'),
  model: z.string().min(1).optional().describe('Default model for its sessions: opus, sonnet, haiku or a full name.'),
  effort: z.string().min(1).optional().describe(`Default effort for its sessions: ${EFFORT_LEVELS.join(', ')}. Left out: Claude Code's own default.`),
  permission_mode: z.enum(PERMISSION_MODES as [PermissionMode, ...PermissionMode[]]).optional().describe('The permission mode its manager and sessions start in: plan, default (Ask), acceptEdits or auto. Left out: auto.'),
  manager_grant: z.string().min(1).optional().describe('What its manager may decide on its own.'),
  account: z.string().min(1).optional().describe("The Claude account for its manager and sessions, as added in Ledung; default: the computer's own login."),
  lockdown: z.enum(['off', 'A', 'B']).optional().describe('Lockdown: A walls it off from other projects\' managers and from you; B also closes its way out (not on Windows). Default off.'),
};

type ProjectInput = {
  name: string; model?: string; effort?: string; permission_mode?: PermissionMode; manager_grant?: string; account?: string; lockdown?: 'off' | 'A' | 'B';
};

/** Its sensitive list is always Ledung's suggestions at the start; the person changes it afterwards, in a step of its own. */
function projectArgs(a: ProjectInput): Omit<ProjectArgs, 'folder'> {
  return { name: a.name, model: a.model, effort: a.effort, permissionMode: a.permission_mode, managerGrant: a.manager_grant, account: a.account, lockdown: a.lockdown };
}

/** The helper's tools as Claude Code's in-process MCP server. */
export function helperToolServer(who: string, h: HelperHandlers, describe?: DescribeTools): McpSdkServerConfigWithInstance {
  return claudeToolServer(helperTools(who, h, describe));
}

/** The helper's tools, defined once for every provider (issue #578). */
export function helperTools(who: string, h: HelperHandlers, describe?: DescribeTools): LedungToolSet {
  const project = z.string().min(1).describe('The project name, as list_projects shows it.');
  const tools = [
    tool('setup_status', `The setup's steps as Ledung keeps them: which are done or skipped, the current one, and the setup's project.`, {}, async () => safely(() => h.setupStatus())) as never,
    tool('setup_step', `Mark a setup step done (Ledung refuses it while the thing isn't really there: no name, no project, the notice not answered) or skipped (when ${who} wants to skip it).`, {
      step: z.enum(SETUP_STEP_IDS as [SetupStepId, ...SetupStepId[]]),
      mark: z.enum(['done', 'skipped']),
    }, async (a) => safely(() => h.setupStep(a.step, a.mark))) as never,
    tool('set_user_name', `Set the name Ledung and its sessions call ${who} by.`, {
      name: z.string().trim().min(1).max(60).describe('Their name, as they gave it.'),
    }, async (a) => safely(() => h.setUserName(a.name))) as never,
    tool('reply', `Your one message to ${who} in this turn, and the only way to speak to them: Ledung shows exactly this text, once, with its card under it. Anything else you write is not shown. Call it once, last, then end your turn. card (optional, not while a setup step is open: Ledung shows the step's own card): choice (buttons), folder (Ledung's folder browser), text (one field), link (a button to a page of Ledung's: add-project, project-settings, workflow, manager, accounts, settings, devices, helper-settings, shortcuts, checkin; project for the project ones). Its pick, or what they write instead, comes back as their message.`, {
      text: z.string().trim().min(1).max(2000).describe('The message, in plain Markdown: short, one question at a time.'),
      card: CardSchema.optional(),
    }, async (a) => safely(() => h.reply(a.text, a.card as HelperCard | undefined))) as never,
    tool('ledung_settings', `Every setting of Ledung's that ${who} can change, with its value now and how to give a new one: the agents Ledung runs (on or off, program, sign-in folder, and their sign-in now), the config file's (folders Ledung may use, where projects go, port, home network, sensitive lists, profiles, workflows, board…), the page's (usage stops, macros, update channel, usage count, relay address, helper's model…), a project's (extra folders, manager's powers, lockdown, name…), their browser's own (apply cards) and the secrets you never handle (link cards).`, {},
      async () => safely(() => h.ledungSettings())) as never,
    tool('change_ledung_setting', `Change one of those settings, through the same path the page uses. A change that opens anything up (a wider folder, the network, a looser list or mode) waits for ${who}'s approval card, which shows the before → after, the risk and a narrower choice; anything else runs at once; one that needs Restart Ledung gets a Restart card. A refusal says why, or what to do instead (a secret: a link card; their browser's own: an apply card). Hidden values ("•••"): send them back exactly as you saw them and Ledung keeps the saved secret, so you can change anything else in a block without knowing its secrets; Ledung never writes the mask.`, {
      setting: z.string().min(1).max(60).describe('Its id, as ledung_settings lists it.'),
      value: z.unknown().optional().describe('The new value, in the form ledung_settings gives; null clears it back to its default.'),
      project: z.string().min(1).optional().describe('For a project.* setting: the project.'),
    }, async (a) => safely(() => h.changeLedungSetting({ setting: a.setting, value: a.value, project: a.project }))) as never,
    // Updating Ledung (#717): checked first, then run only on the person's Allow, which the tool checks again.
    tool('check_ledung_update', `Check for an update to Ledung, as Settings → About does: the version installed, the newest on its update channel (or main, for Ledung run from a source folder), and whether an update can run here.`, {},
      async () => safely(() => h.checkLedungUpdate())) as never,
    tool('update_ledung', `Update Ledung, as Settings → About's Update does, only when ${who} asked for it: call check_ledung_update first and tell them the two versions. Ledung's approval card then asks ${who}, since the update restarts Ledung (sessions keep running); it runs only on their Allow, never unasked.`, {
      to: z.string().trim().min(1).max(60).describe('The version (or commit) check_ledung_update named as the newest.'),
    }, async (a) => safely(() => h.updateLedung(a.to))) as never,
    tool('list_projects', "List Ledung's projects: folder, settings and whether each one's manager runs; a locked project shows its name only. Why one isn't running: project_status.", {}, async () => safely(() => h.listProjects())) as never,
    // A manager that won't start (#758): read why, then start it once the cause is fixed, on the person's approval card.
    tool('project_status', `Why a project's manager isn't running and how its sessions are, read only: each one's state, when it ended and why (its end reason, an account not signed in, by name, with the sign-in step, or a start error), and Ledung's newest status lines about their starts and ends. Never what was said in them, and nothing of a locked project.`, {
      project,
    }, async (a) => safely(() => h.projectStatus(a.project))) as never,
    tool('start_manager', `Start a project's manager, when ${who} asks or agrees once the cause project_status named is fixed: resumed when it has a conversation, else started afresh, and it gets what waited for the one that ended. ${who} approves it on a card in this chat first. No message goes with it.`, {
      project,
    }, async (a) => safely(() => h.startManager(a.project))) as never,
    tool('add_project', `Add an existing folder on this computer as a project. ${who} approves it on a card in this chat first. Its sensitive list starts with Ledung's suggestions.`, {
      ...projectFields,
      folder: z.string().min(1).describe('The project folder, a full path, as the folder card gave it. It must exist and be inside the folders Ledung may use.'),
    }, async (a) => safely(() => h.addProject({ ...projectArgs(a), folder: a.folder }))) as never,
    tool('create_project', `Create a new project: a new folder with git, optionally a private GitHub repository. ${who} approves it on a card in this chat first. Its sensitive list starts with Ledung's suggestions.`, {
      ...projectFields,
      parent: z.string().min(1).optional().describe('The folder to create it in, a full path; default: the projects folder.'),
      github: z.boolean().optional().describe('Also create a private GitHub repository (default: no; needs the GitHub CLI signed in).'),
    }, async (a) => safely(() => h.createProject({ ...projectArgs(a), parent: a.parent, github: a.github }))) as never,
    tool('project_settings', 'Read the settings of a project that isn\'t locked (grant, workflow, question tiers, sensitive list, dev ship command, tickets, effort, model, permission mode), or of every project, as JSON.', {
      project: project.optional(),
    }, async (a) => safely(() => h.projectSettings(a.project))) as never,
    tool('set_project_settings', `Change those settings of a project that isn't locked: give only the fields to change, as project_settings shows them. A change that loosens what reaches ${who} (a new grant, a new dev ship command, a sensitive pattern removed, a looser permission mode) waits for ${who}'s approval card; any other runs at once. A running session or manager keeps its model until it is restarted.`,
      SETTINGS_PATCH, async (a) => safely(() => h.setProjectSettings(a as SettingsPatch))) as never,
    tool('set_project_basics', `Change a project's model, its manager's model, effort, permission mode for new sessions, Claude account, or the agent its workers run on (one switched on). A looser mode (Plan < Ask < Accept edits < Auto), another account or another agent waits for ${who}'s approval card; the rest runs at once. Running sessions keep theirs until they next start.`,
      BASICS_PATCH, async (a) => safely(() => h.setProjectBasics(a as BasicsPatch))) as never,
    tool('workflow_files', "Read a project's workflow files (.ledung/workflow only, nothing else of the project); none yet for a new project.", {
      project,
    }, async (a) => safely(() => h.workflowFiles(a.project))) as never,
    tool('propose_workflow', `Propose a project's workflow files (.ledung/workflow), in the workflow-building skill's format: Ledung checks them and puts them to ${who} as a review with diagrams (a card here opens it); Accepted saves them. Never change a workflow another way.`, {
      project,
      changes: z.array(z.object({
        file: z.string().min(1).max(200).describe('Its path in .ledung/workflow, e.g. "flow.json", "briefs/builder.md".'),
        text: z.string().max(262144).optional().describe('The whole new text.'),
        remove: z.boolean().optional().describe('Remove it (a flow in flows/ only).'),
      })).min(1).max(300),
      why: z.string().min(1).max(4000).describe(`Why, in plain words, for ${who}'s review.`),
    }, async (a) => safely(() => h.proposeWorkflow(a.project, a.changes, a.why))) as never,
    // A project's runs (#600): read, and started when the person asks. No step, stop or answer: those stay the
    // manager's and the person's.
    tool('workflow_runs', "A project's workflow runs, as its manager's flow_status gives them: where each run is, or one run in full (its steps, its sessions, and what it waits on now).", {
      project,
      run: z.string().trim().min(1).max(20).optional().describe('One run, e.g. "run-3".'),
    }, async (a) => safely(() => h.workflowRuns(a.project, a.run))) as never,
    tool('start_run', `Start work on something in a project's workflow, when ${who} asks: Ledung starts a run at its flow's first block, and the project's manager coordinates it and is told what to do there. A run whose steps start sessions waits for ${who}'s approval card first.`,
      START_RUN, async (a) => safely(() => h.startRun(a as StartRunArgs))) as never,
  ];
  // A refused call to one of these is described to the person by them (issue #399).
  describe?.(toolDescriptions(tools as unknown as { name: string; description?: string }[]));
  return { name: LEDUNG_SERVER, instructions: helperInstructions(who), tools };
}
