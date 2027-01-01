// A project's settings as its form edits them, and what goes to the API: moved out of ProjectViews.tsx (issue #366)
// so the project tab's unsaved count and Ledung defaults can be tested.
import { NEW_PROJECT_MODE, type EffortLevel, type PermissionMode, type ProjectInfo, type ProfilesView } from '../../../src/shared/protocol.ts';
import { withSuggestions } from '../../../src/shared/sensitive-suggestions.ts';
import { DEFAULT_TIERS } from '../../../src/shared/questions.ts';
import type { SkillChoices } from '../../../src/shared/skills.ts';
import { LEDUNG_DEFAULT_SIGNATURE, signatureSettingOf, signatureTexts, type SignatureTexts } from '../../../src/shared/signature.ts';

/** The settings every project has, as the form edits them. */
export interface Settings {
  name: string;
  account: string;
  /** The agent its sessions run on when started without one (issues #598, #612), an id of shared/agents.ts; empty: Claude Code. */
  agent: string;
  model: string;
  /** Empty: the same as its sessions. */
  managerModel: string;
  /** Its sessions' default effort (issue #202); empty: Claude Code's own default. */
  effort: EffortLevel | '';
  /** Empty: the same as its sessions. */
  managerEffort: EffortLevel | '';
  /** Minutes idle before its manager stops (issue #524); empty: never, the default. */
  managerIdleStopMinutes: string;
  /** Always one of the modes (issue #859): a new project starts with Auto, a stored project with none is in Ask. */
  permissionMode: PermissionMode;
  managerGrant: string;
  /** Its manager's project tools run unasked (decision of 2026-10-14). */
  projectToolsUnasked: boolean;
  /** Its manager reads and changes projects' workflow settings (issue #306). */
  projectSettingsTools: boolean;
  /** What its Antigravity sessions may do unasked (issue #931). */
  antigravityWebSearch: boolean;
  antigravitySubagents: boolean;
  /** Its usage is published by its name (issue #363). */
  publishUsageName: boolean;
  /** The usage repo it publishes to, owner/name (issue #380); empty: the computer's default one. */
  usageRepo: string;
  /** Session profiles (#20); empty: the config's default. */
  managerProfile: string;
  sessionProfile: string;
  /** Its own skill choices over Settings' defaults (#300). */
  skills: SkillChoices;
  /** The source of its own project skills (issue #610); empty: auto. */
  skillSource: '' | 'claude' | 'codex' | 'off';
  /** The project's sensitive list: what is shown is what is enforced (sensitive-always). */
  commandPatterns: string[];
  pathPatterns: string[];
  /** The project's dev ship command, a pattern away mode may let through (issue #35). */
  devShipCommand: string;
  ticketPattern: string;
  ticketUrl: string;
  /** The order of its questions' tiers in Waiting for you, one per line (issue #59). */
  questionTiers: string;
  /** Its sessions are taught the colour notation (issue #537); on by default. */
  chatColours: boolean;
  /** Ledung posts the person's answer to a merge question on the pull request (issue #794); off by default. */
  postMergeAnswers: boolean;
  /** Folders outside the project its sessions may also work in (start_session's cwd), one per line. */
  extraFolders: string;
  /** Whether it follows a configured workflow; null: the default (yes on this computer, no in a container). */
  workflowUse: boolean | null;
  /** Which workflow by name (issue #132); empty: the first configured one. */
  workflowName: string;
  /** Its own path to the project config for the workflow; empty: the configured one. */
  workflowConfig: string;
  /** Ledung follows its drawn flow (workflow part 3); on by default. */
  followFlow: boolean;
  /** Run in each run's new worktree (part 3f); empty: nothing. */
  worktreeSetup: string;
  /** The commands for its flows' outcome checks (#497), one row each; a row with no name and no command is left out. */
  flowChecks: FlowCheckRow[];
  /** Lockdown (issue #109): off unless set; the board and Remote Control only if let in. */
  lockdownLevel: 'off' | 'A' | 'B';
  lockdownBoard: boolean;
  lockdownRemoteControl: boolean;
  /** Level B: hosts its shell may reach, one per line; empty: no network. */
  lockdownNetwork: string;
  /** Level B, container project: the Docker network marked as its island network. */
  lockdownDockerNetwork: string;
  /** Its signature switched off (issue #513): no line anywhere, every text empty. */
  signatureOff: boolean;
  /** Its signature's text per place; Ledung's default until edited. */
  signature: SignatureTexts;
  /** Its sessions' outside posts are recorded for the Outbox (issue #513); on by default. */
  recordPosts: boolean;
}

export const emptySettings = (name = ''): Settings => ({
  name, account: '', agent: '', model: '', managerModel: '', effort: '', managerEffort: '', managerIdleStopMinutes: '', permissionMode: NEW_PROJECT_MODE, managerGrant: '', projectToolsUnasked: false, projectSettingsTools: false, antigravityWebSearch: false, antigravitySubagents: false, publishUsageName: false, usageRepo: '', managerProfile: '', sessionProfile: '', skills: {}, skillSource: '', ...withSuggestions({ commandPatterns: [], pathPatterns: [] }), devShipCommand: '', ticketPattern: '', ticketUrl: '', questionTiers: DEFAULT_TIERS.join('\n'), chatColours: true, postMergeAnswers: false, extraFolders: '', workflowUse: null, workflowName: '', workflowConfig: '', followFlow: true, worktreeSetup: '', flowChecks: [],
  lockdownLevel: 'off', lockdownBoard: false, lockdownRemoteControl: false, lockdownNetwork: '', lockdownDockerNetwork: '',
  signatureOff: false, signature: { ...LEDUNG_DEFAULT_SIGNATURE }, recordPosts: true,
});

export function settingsOf(p: ProjectInfo): Settings {
  return {
    name: p.name, account: p.account ?? '', agent: p.agent ?? '', model: p.model ?? '', managerModel: p.managerModel ?? '', permissionMode: p.permissionMode ?? 'default', managerGrant: p.managerGrant ?? '',
    effort: p.effort ?? '', managerEffort: p.managerEffort ?? '',
    managerIdleStopMinutes: p.managerIdleStopMinutes ? String(p.managerIdleStopMinutes) : '',
    projectToolsUnasked: p.projectToolsUnasked,
    projectSettingsTools: p.projectSettingsTools === true,
    antigravityWebSearch: p.antigravityWebSearch === true, antigravitySubagents: p.antigravitySubagents === true,
    publishUsageName: p.publishUsageName === true,
    usageRepo: p.usageRepo ?? '',
    managerProfile: p.profiles.manager ?? '', sessionProfile: p.profiles.session ?? '',
    skills: p.skills,
    skillSource: p.skillSource && p.skillSource !== 'auto' ? p.skillSource : '',
    commandPatterns: p.sensitive.commandPatterns, pathPatterns: p.sensitive.pathPatterns, devShipCommand: p.devShipCommand ?? '',
    ticketPattern: p.tickets?.pattern ?? '', ticketUrl: p.tickets?.url ?? '',
    questionTiers: p.questionTiers.join('\n'),
    chatColours: p.chatColours !== false,
    postMergeAnswers: p.postMergeAnswers === true,
    extraFolders: p.extraFolders.join('\n'),
    workflowUse: p.workflow?.use ?? null, workflowName: p.workflow?.name ?? '', workflowConfig: p.workflow?.projectConfig ?? '',
    followFlow: p.followFlow !== false,
    worktreeSetup: p.worktreeSetup ?? '',
    flowChecks: Object.entries(p.flowChecks ?? {}).map(([name, c]) => ({ name, command: c.command, timeout: c.timeoutSeconds === undefined ? '' : String(c.timeoutSeconds) })),
    lockdownLevel: p.lockdown.level, lockdownBoard: p.lockdown.board, lockdownRemoteControl: p.lockdown.remoteControl,
    lockdownNetwork: (p.lockdown.network ?? []).join('\n'), lockdownDockerNetwork: p.lockdown.dockerNetwork ?? '',
    signatureOff: p.signature?.off === true, signature: signatureTexts(p.signature), recordPosts: p.recordPosts !== false,
  };
}

/** The settings as the API takes them; empty fields are left out. */
export function toApi(s: Settings, keep: ProjectInfo | null): Record<string, unknown> {
  return {
    name: s.name.trim(),
    ...(s.model.trim() ? { model: s.model.trim() } : {}),
    ...(s.managerModel.trim() ? { managerModel: s.managerModel.trim() } : {}),
    ...(s.effort ? { effort: s.effort } : {}),
    ...(s.managerEffort ? { managerEffort: s.managerEffort } : {}),
    // Left out while off, the default (issue #524); what is not a whole number of minutes goes as typed, for the check to name.
    ...(s.managerIdleStopMinutes.trim() ? { managerIdleStopMinutes: Number(s.managerIdleStopMinutes.trim()) } : {}),
    // Always sent, Ask too: a new project sent without one starts in Auto (issue #859).
    permissionMode: s.permissionMode,
    ...(s.managerGrant.trim() ? { managerGrant: s.managerGrant.trim() } : {}),
    ...(s.projectToolsUnasked ? { projectToolsUnasked: true } : {}),
    ...(s.projectSettingsTools ? { projectSettingsTools: true } : {}),
    ...(s.antigravityWebSearch ? { antigravityWebSearch: true } : {}),
    ...(s.antigravitySubagents ? { antigravitySubagents: true } : {}),
    ...(s.publishUsageName ? { publishUsageName: true } : {}),
    ...(s.usageRepo.trim() ? { usageRepo: s.usageRepo.trim() } : {}),
    ...(s.managerProfile || s.sessionProfile
      ? { profiles: { ...(s.managerProfile ? { manager: s.managerProfile } : {}), ...(s.sessionProfile ? { session: s.sessionProfile } : {}) } }
      : {}),
    ...(hasSkillChoices(s.skills) ? { skills: s.skills } : {}),
    // Left out while auto, the default (issue #610).
    ...(s.skillSource ? { skillSource: s.skillSource } : {}),
    sensitive: { commandPatterns: s.commandPatterns, pathPatterns: s.pathPatterns, mcpTools: keep?.sensitive.mcpTools ?? [] },
    ...(s.devShipCommand.trim() ? { devShipCommand: s.devShipCommand.trim() } : {}),
    ...(s.ticketPattern.trim() && s.ticketUrl.trim() ? { tickets: { pattern: s.ticketPattern.trim(), url: s.ticketUrl.trim() } } : {}),
    // Left out when it is the five, so a project keeps following the standard ones (issue #96).
    ...(sameTiers(tierLines(s.questionTiers), DEFAULT_TIERS) || !tierLines(s.questionTiers).length ? {} : { questionTiers: tierLines(s.questionTiers) }),
    // Stored only when switched off: on is the default (issue #537).
    ...(s.chatColours ? {} : { chatColours: false }),
    // Stored only when switched on: off is the default (issue #794).
    ...(s.postMergeAnswers ? { postMergeAnswers: true } : {}),
    ...(tierLines(s.extraFolders).length ? { extraFolders: tierLines(s.extraFolders) } : {}),
    ...(s.account ? { account: s.account } : {}),
    // The agent its sessions run on (issue #612, in the form since; #598's Ledung Helper sets it too); empty: Claude Code.
    ...(s.agent ? { agent: s.agent } : {}),
    ...(s.workflowUse !== null || s.workflowName || s.workflowConfig.trim()
      ? {
        workflow: {
          ...(s.workflowUse !== null ? { use: s.workflowUse } : {}), ...(s.workflowName ? { name: s.workflowName } : {}),
          ...(s.workflowConfig.trim() ? { projectConfig: s.workflowConfig.trim() } : {}),
        },
      }
      : {}),
    // Stored only when switched off: on is the default (Simon, 2026-11-03).
    ...(s.followFlow ? {} : { followFlow: false }),
    ...(s.worktreeSetup.trim() ? { worktreeSetup: s.worktreeSetup.trim() } : {}),
    ...withFlowChecks(s.flowChecks),
    // Left out when off, so an unlocked project's settings stay as they were (issue #109).
    ...(s.lockdownLevel !== 'off'
      ? {
        lockdown: {
          level: s.lockdownLevel, ...(s.lockdownBoard ? { board: true } : {}), ...(s.lockdownRemoteControl ? { remoteControl: true } : {}),
          ...(tierLines(s.lockdownNetwork).length ? { network: tierLines(s.lockdownNetwork) } : {}),
          ...(s.lockdownDockerNetwork.trim() ? { dockerNetwork: s.lockdownDockerNetwork.trim() } : {}),
        },
      }
      : {}),
    // Left out while it is Ledung's default, so the project follows the default (issue #513).
    ...withSignature(s),
    // Stored only when switched off: on is the default.
    ...(s.recordPosts ? {} : { recordPosts: false }),
  };
}

/** One outcome check's command (#497) as the Workflow group edits it: its name, command and time limit in seconds as typed. */
export interface FlowCheckRow {
  name: string;
  command: string;
  /** Empty: the default minute. */
  timeout: string;
}

/**
 * The outcome checks as the API takes them (#497), by name; an empty row is left out, and none leaves the field out.
 * Anything else goes as typed, so the server's check names what is wrong (a missing command, a time out of range).
 */
const withFlowChecks = (rows: FlowCheckRow[]) => {
  const kept = rows.filter((r) => r.name.trim() || r.command.trim());
  if (!kept.length) return {};
  return { flowChecks: Object.fromEntries(kept.map((r) => [r.name.trim(), { command: r.command.trim(), ...(r.timeout.trim() ? { timeoutSeconds: Number(r.timeout.trim()) } : {}) }])) };
};

const withSignature = (s: Settings) => {
  const signature = signatureSettingOf(s.signatureOff, s.signature);
  return signature ? { signature } : {};
};

/** Whether any role has a choice of its own; none: the project follows Settings (#300). */
export const hasSkillChoices = (c: SkillChoices) => Object.values(c).some((r) => r && (r.newSkills || r.on?.length || r.off?.length));

/** The manager idle stop's time when it is switched on (issue #524): 3 h, as Martin's Ready word on #1315 set it. */
export const MANAGER_IDLE_DEFAULT_MINUTES = 180;

export const tierLines = (text: string) => [...new Set(text.split('\n').map((l) => l.trim()).filter(Boolean))];
const sameTiers = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((t, i) => t === b[i]);

/** Whether the workflow applies to these settings (issue #21). */
export const followsWorkflow = (s: Settings, container: boolean) => s.workflowUse ?? !container;

/**
 * A choice in the Workflow list (issue #132): none, or a workflow by name. Choosing one switches the
 * project on (a container is off by default); choosing none switches it off, back to the default for a container.
 */
export function chooseWorkflow(s: Settings, name: string, container: boolean): Settings {
  return name ? { ...s, workflowUse: container ? true : null, workflowName: name } : { ...s, workflowUse: container ? null : false, workflowName: '' };
}

/**
 * The project tab's groups each field is in (issue #366, mockup E): which side-menu entry gets the unsaved mark. The
 * Message board's own fields and the name colours (saved at once) are not here.
 */
export const FIELD_GROUP: Record<keyof Settings, string> = {
  name: 'general', account: 'general', agent: 'general', antigravityWebSearch: 'general', antigravitySubagents: 'general', model: 'general', managerModel: 'general', effort: 'general', managerEffort: 'general', managerIdleStopMinutes: 'general', permissionMode: 'general', extraFolders: 'general', publishUsageName: 'general', usageRepo: 'general',
  commandPatterns: 'safety', pathPatterns: 'safety',
  managerGrant: 'powers', projectToolsUnasked: 'powers', projectSettingsTools: 'powers', devShipCommand: 'powers',
  lockdownLevel: 'powers', lockdownBoard: 'powers', lockdownRemoteControl: 'powers', lockdownNetwork: 'powers', lockdownDockerNetwork: 'powers',
  skills: 'skills', skillSource: 'skills', managerProfile: 'skills', sessionProfile: 'skills',
  workflowUse: 'workflow', workflowName: 'workflow', workflowConfig: 'workflow', followFlow: 'workflow', worktreeSetup: 'workflow', flowChecks: 'workflow',
  ticketPattern: 'tickets', ticketUrl: 'tickets', questionTiers: 'tickets', chatColours: 'tickets', postMergeAnswers: 'tickets',
  signatureOff: 'signature', signature: 'signature', recordPosts: 'signature',
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The fields edited and not saved yet, against the saved settings: the Save bar's count and the menu's marks. */
export function changedFields(saved: Settings, edited: Settings): (keyof Settings)[] {
  return (Object.keys(FIELD_GROUP) as (keyof Settings)[]).filter((k) => !same(saved[k], edited[k]));
}

/**
 * What a field shows under its name (issue #366): "Ledung default: X" while the project follows Ledung's default, or
 * "Overrides Ledung (X)" with Reset once it has its own value. An empty value is the default for every field here.
 */
export type Inherit = { follows: true; text: string } | { follows: false; text: string };

export function inherit(value: string | boolean | object, def: string): Inherit {
  const empty = value === '' || (typeof value === 'object' && !hasSkillChoices(value as SkillChoices));
  return empty ? { follows: true, text: `Ledung default: ${def}` } : { follows: false, text: `Overrides Ledung (${def})` };
}

/** The fields Reset sets back to Ledung's default, and the value that means "the default". */
export const RESET: Partial<Record<keyof Settings, Settings[keyof Settings]>> = {
  account: '', model: '', managerModel: '', skills: {}, managerProfile: '', sessionProfile: '',
};

/**
 * The profiles Ledung gives a project's manager and sessions when it names none (#298): the defaults of the workflow it
 * follows when that has a profiles file, otherwise this computer's; "full" when nothing is configured.
 */
export function profileDefaults(view: ProfilesView | null, workflow: string | null): { manager: string; session: string } {
  const group = view?.groups.find((g) => g.workflow === workflow) ?? view?.groups.find((g) => g.workflow === null);
  return { manager: group?.defaults.manager ?? 'full', session: group?.defaults.session ?? 'full' };
}
