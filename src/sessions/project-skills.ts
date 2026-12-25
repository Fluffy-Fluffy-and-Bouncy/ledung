// A project's skills for both agents (issue #610, the skills bullets folded in from #607). Claude Code reads a
// project's `.claude/skills`; Codex reads `.agents/skills` and `.codex/skills` (repo scope), never `.claude/skills`
// (checked with Codex 0.175.0 for PR #698). So a project keeps one source, and a session on the other agent gets it:
// - Each agent reads its own folders itself. Ledung delivers only what an agent lacks, by skill name, from the other
//   agent's folders (Martin, 2026-12-12 22:08, Ledung question #2359: "a — Each agent uses its own"), one way, at
//   session start ("a — One way"). A project setting can name one source or switch delivery off.
// - What is delivered is a copy, in a folder Ledung owns outside its data folder (every Codex session is denied the data
//   folder, so a skill's files there could not be read), rebuilt at each start. Nothing is written into the
//   repository, `~/.claude` or `~/.codex`.
// - Codex gets the copy's folder through `skills/extraRoots/set`, which holds for its app-server process only (one per
//   session) and writes no config.toml (checked with Codex 0.175.0, 2026-12-17). Claude Code gets it as a local plugin
//   passed for the session alone, as Ledung's own plugins are, so its skills are named `project-skills:<name>`.
// - A copy holds no link and no file the session is refused (the deny list, the sensitive list's paths, files named like
//   secrets): a skill can't bring a path the profile denies into a folder the session may read.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { SECRET_FILE_PATTERN } from '../shared/secrets.ts';
import { runtimeDir } from '../platform/paths.ts';
import { SKILL_NAME } from './skills.ts';
import { folderFs, rethrowHeld } from '../platform/folder-fs.ts';

export type SkillAgent = 'claude' | 'codex';

/** Where each agent reads a project's skills, relative to the session's folder: each holds `<name>/SKILL.md`. */
export const SKILL_FOLDERS: Record<SkillAgent, readonly string[]> = {
  claude: ['.claude/skills'],
  codex: ['.agents/skills', '.codex/skills'],
};

const AGENT_NAMES: Record<SkillAgent, string> = { claude: 'Claude', codex: 'Codex' };

/**
 * The project setting: `auto` (none set) each agent uses its own and gets what it lacks from the other's; `claude` or
 * `codex` that agent's skills are the one source, delivered to the other agent only; `off` nothing is delivered.
 */
export const ProjectSkillSourceSetting = z.enum(['auto', 'claude', 'codex', 'off']);
export type ProjectSkillSource = z.infer<typeof ProjectSkillSourceSetting>;

/**
 * The skill setting a session is started with, or null when nothing is copied for it: not for chats or the Ledung Helper
 * (no project's skills), not for a container project (the copy is on this computer, not in the container), and not for a
 * locked project (issue #109): its copies would sit in Ledung's runtime folder, outside the walls that keep other
 * projects' sessions from its folder (self-check of #610 part 2, finding 1).
 */
export function sessionSkillSource(o: { chats: boolean; helper: boolean; runner: 'local' | 'docker'; locked: boolean; setting?: ProjectSkillSource }): ProjectSkillSource | null {
  return o.chats || o.helper || o.runner !== 'local' || o.locked ? null : o.setting ?? 'auto';
}

/** A skill found in a project: its name (its folder's) and its folder. */
export interface ProjectSkill {
  name: string;
  dir: string;
  /** The folder it was found in, relative to the project, with "/". */
  from: string;
}

export type ProjectSkills = Record<SkillAgent, ProjectSkill[]>;

/**
 * The skills each agent finds in `root`: every `<folder>/<name>/SKILL.md` that is a plain file in a plain folder (a link
 * is not followed: it could lead anywhere). One per name and agent, the first folder winning, sorted by name. Throws
 * while the folder doesn't answer (issue #840): that is not "no skills".
 */
export async function projectSkills(root: string): Promise<ProjectSkills> {
  const out: ProjectSkills = { claude: [], codex: [] };
  const none = <T>(nothing: T) => (e: unknown): T => { rethrowHeld(e); return nothing; };
  for (const agent of ['claude', 'codex'] as const) {
    const seen = new Set<string>();
    for (const from of SKILL_FOLDERS[agent]) {
      const folder = path.join(root, ...from.split('/'));
      const st = await folderFs.promises.lstat(folder).catch(none(null));
      if (!st?.isDirectory()) continue;
      const entries = await folderFs.promises.readdir(folder, { withFileTypes: true }).catch(none([]));
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith('.') || !SKILL_NAME.test(e.name) || seen.has(e.name.toLowerCase())) continue;
        const md = await folderFs.promises.lstat(path.join(folder, e.name, 'SKILL.md')).catch(none(null));
        if (!md?.isFile()) continue;
        seen.add(e.name.toLowerCase());
        out[agent].push({ name: e.name, dir: path.join(folder, e.name), from });
      }
    }
    out[agent].sort((a, b) => a.name.localeCompare(b.name));
  }
  return out;
}

const other = (agent: SkillAgent): SkillAgent => (agent === 'claude' ? 'codex' : 'claude');

/**
 * The skills Ledung delivers to a session on `agent`: the other agent's ones whose names it lacks, unless the setting
 * makes `agent`'s own the source or switches delivery off.
 */
export function skillsToDeliver(agent: SkillAgent, found: ProjectSkills, source: ProjectSkillSource = 'auto'): ProjectSkill[] {
  if (source === 'off' || source === agent) return [];
  const own = new Set(found[agent].map((s) => s.name.toLowerCase()));
  return found[other(agent)].filter((s) => !own.has(s.name.toLowerCase()));
}

const list = (skills: ProjectSkill[]) => skills.map((s) => s.name).join(', ');
const folders = (agent: SkillAgent) => SKILL_FOLDERS[agent].join(', ');

/** What a project's settings say of its skills: where they were found, which is the source, and what each agent gets. */
export function skillSourceSummary(found: ProjectSkills, source: ProjectSkillSource = 'auto', locked = false): string {
  const has = (a: SkillAgent) => (found[a].length ? `${AGENT_NAMES[a]}'s (${found[a].length} in ${[...new Set(found[a].map((s) => s.from))].join(', ')}: ${list(found[a])})` : '');
  // A locked project gets no copies whatever it chooses (sessionSkillSource; self-check round 2, finding 2).
  if (locked) return `This project is locked, so no skills are copied between agents, whatever is chosen here. Claude reads ${folders('claude')}, Codex ${folders('codex')}, each its own.`;
  if (source === 'off') return `Off: no skills are copied between agents. Claude reads ${folders('claude')}, Codex ${folders('codex')}, each its own.`;
  if (!found.claude.length && !found.codex.length) return `No project skills found (Claude's in ${folders('claude')}, Codex's in ${folders('codex')}).`;
  const gets = (a: SkillAgent) => {
    const d = skillsToDeliver(a, found, source);
    return d.length ? `${AGENT_NAMES[a]} sessions get copies of ${list(d)} at their start` : '';
  };
  const delivered = [gets('codex'), gets('claude')].filter(Boolean).join('; ');
  const what = delivered ? `${delivered}.` : 'Nothing to copy: each agent has them all.';
  if (source !== 'auto') return `${AGENT_NAMES[source]}'s skills are the source, by this project's setting${found[source].length ? `: ${has(source)}` : ', and it has none'}. ${what}`;
  if (found.claude.length && found.codex.length) return `Both: ${has('claude')} and ${has('codex')}. Each agent uses its own; ${delivered ? `${delivered} (names it lacks).` : 'nothing to copy.'}`;
  const src: SkillAgent = found.claude.length ? 'claude' : 'codex';
  return `${has(src)} are the source. ${what}`;
}

/** The most files and bytes one session's copies hold, so a start never copies a huge folder. */
export const MAX_COPY_FILES = 2000;
export const MAX_COPY_BYTES = 50 * 1024 * 1024;

/** The plugin Claude Code gets the copies in: its skills are named `project-skills:<name>`. */
export const PROJECT_SKILLS_PLUGIN = 'project-skills';

/** What a delivery made: the folder to give the agent, the skills in it, and what was left out of them, with why. */
export interface SkillCopy {
  /** Codex's extra skill root, or Claude Code's plugin folder; null when nothing was delivered. */
  folder: string | null;
  skills: string[];
  left: { file: string; why: string }[];
}

/** Whether `child` is `parent` or inside it, compared as the system compares paths. */
function within(child: string, parent: string): boolean {
  const fold = (s: string) => (process.platform === 'win32' || process.platform === 'darwin' ? s.toLowerCase() : s);
  const rel = path.relative(fold(path.resolve(parent)), fold(path.resolve(child)));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Why a file of a skill is kept out of its copy, or null: it is on the deny list (or inside a denied folder), by its
 * path or its real path; or it is named like a secret or by the sensitive list's path patterns, as the sensitive check
 * reads a file tool's path (the full path, case-insensitive).
 */
export function refusedFile(full: string, o: { denied: readonly string[]; pathPatterns: readonly string[] }): string | null {
  let real = full;
  try {
    real = folderFs.realpathSync(full);
  } catch (e) {
    rethrowHeld(e);
    // Read as written.
  }
  if (o.denied.some((d) => within(full, d) || within(real, d))) return "it is on the session's deny list";
  if (SECRET_FILE_PATTERN.test(full)) return 'it is named like a secret';
  for (const p of o.pathPatterns) {
    try {
      if (new RegExp(p, 'i').test(full) || new RegExp(p, 'i').test(real)) return "it is on the project's sensitive list";
    } catch {
      // A pattern that is not a regex matches nothing, as in the sensitive check.
    }
  }
  return null;
}

/** This Ledung's folder for the copies of one session's skills, outside its data folder (runtimeDir). */
export function skillCopyDir(dataDir: string, sessionId: string): string {
  return path.join(runtimeDir(dataDir), 'skills', sessionId.replace(/[^A-Za-z0-9_-]/g, '_'));
}

/**
 * Copies `skills` for a session on `agent` into `dest`, emptied first, so each start rebuilds it: for Codex, `dest`
 * holds `<name>/…` and is the extra skill root; for Claude Code, a plugin, its skills in `dest/skills/<name>/…`. Only
 * plain files and folders; a link and a refused file (refusedFile) are left out and named, as is anything past the
 * size limits. A skill whose SKILL.md is left out is not delivered.
 */
export async function copySkills(agent: SkillAgent, skills: ProjectSkill[], dest: string, rules: { denied: readonly string[]; pathPatterns: readonly string[] }): Promise<SkillCopy> {
  await fs.promises.rm(dest, { recursive: true, force: true });
  const out: SkillCopy = { folder: null, skills: [], left: [] };
  if (!skills.length) return out;
  await fs.promises.mkdir(dest, { recursive: true, mode: 0o700 });
  const root = agent === 'claude' ? path.join(dest, 'skills') : dest;
  let files = 0;
  let bytes = 0;
  for (const skill of skills) {
    const at = path.join(root, skill.name);
    const shown = (full: string) => `${skill.from}/${path.relative(path.dirname(skill.dir), full).split(path.sep).join('/')}`;
    const copyDir = async (from: string, to: string): Promise<void> => {
      await fs.promises.mkdir(to, { recursive: true, mode: 0o700 });
      for (const e of await folderFs.promises.readdir(from, { withFileTypes: true })) {
        const full = path.join(from, e.name);
        const why = e.isSymbolicLink() ? 'it is a link' : refusedFile(full, rules);
        if (why) {
          out.left.push({ file: shown(full), why });
          continue;
        }
        if (e.isDirectory()) {
          await copyDir(full, path.join(to, e.name));
        } else if (e.isFile()) {
          const size = (await folderFs.promises.stat(full)).size;
          if (files + 1 > MAX_COPY_FILES || bytes + size > MAX_COPY_BYTES) {
            out.left.push({ file: shown(full), why: `the copies would pass ${MAX_COPY_FILES} files or ${MAX_COPY_BYTES / 1024 / 1024} MB` });
            continue;
          }
          files++;
          bytes += size;
          await folderFs.promises.copyFile(full, path.join(to, e.name));
        }
      }
    };
    // The skill's own folder too: a sensitive pattern may name a whole folder.
    const whole = refusedFile(skill.dir, rules);
    if (whole) {
      out.left.push({ file: `${skill.from}/${skill.name}`, why: whole });
      continue;
    }
    await copyDir(skill.dir, at);
    if (fs.existsSync(path.join(at, 'SKILL.md'))) out.skills.push(skill.name);
    else await fs.promises.rm(at, { recursive: true, force: true });
  }
  if (!out.skills.length) {
    await fs.promises.rm(dest, { recursive: true, force: true });
    return out;
  }
  if (agent === 'claude') {
    await fs.promises.mkdir(path.join(dest, '.claude-plugin'), { recursive: true });
    await fs.promises.writeFile(path.join(dest, '.claude-plugin', 'plugin.json'), `${JSON.stringify({
      name: PROJECT_SKILLS_PLUGIN, version: '1.0.0',
      description: "This project's Codex skills, copied by Ledung for this session (issue #610).",
    }, null, 2)}\n`);
  }
  out.folder = dest;
  return out;
}

/** What a session's transcript says of a delivery, or null when there is nothing to say. */
export function deliveryNote(agent: SkillAgent, delivered: ProjectSkill[], copy: SkillCopy): string | null {
  if (!delivered.length) return null;
  const from = AGENT_NAMES[other(agent)];
  const names = agent === 'claude' ? copy.skills.map((n) => `${PROJECT_SKILLS_PLUGIN}:${n}`) : copy.skills;
  const parts = [
    copy.skills.length
      ? `Skills from this project's ${from} skills, copied for this ${AGENT_NAMES[agent]} session at its start: ${names.join(', ')}. Edit them where they are (${[...new Set(delivered.map((s) => s.from))].join(', ')}); the copies are rebuilt at each start.`
      : `None of this project's ${from} skills could be copied for this ${AGENT_NAMES[agent]} session.`,
    ...copy.left.slice(0, 10).map((l) => `Left out of the copies: ${l.file}, since ${l.why}.`),
    ...(copy.left.length > 10 ? [`And ${copy.left.length - 10} more files left out.`] : []),
  ];
  return parts.join(' ');
}
