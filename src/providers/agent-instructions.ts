// A project's instructions for every agent (issue #605): CLAUDE.md and AGENTS.md are both plain Markdown, so nothing is
// translated and nothing is written. Each agent reads its own file with its own loader, Codex's loader is pointed at
// CLAUDE.md where a folder has no AGENTS.md (CODEX_FALLBACK_DOCS), and Ledung passes only what a loader can't reach:
// for Codex the user's own CLAUDE.md and the project's CLAUDE.local.md, for Claude Code a project's AGENTS.md when it
// has no CLAUDE.md. A Codex session also gets a short preamble on the tool names that differ between the two.
import os from 'node:os';
import path from 'node:path';
import { folderFs as fs, rethrowHeld } from '../platform/folder-fs.ts';

/**
 * The file names Codex reads where a folder has no AGENTS.md (its `project_doc_fallback_filenames`), set per thread in
 * thread/start's and thread/resume's config. Checked with Codex 0.175.0: a folder with only CLAUDE.md lists it in the
 * thread's instructionSources, a folder with both lists only AGENTS.md.
 */
export const CODEX_FALLBACK_DOCS = ['CLAUDE.md'];

/**
 * The most Ledung passes of one file (bytes): Ledung's own limit, borrowed from Codex's default budget for the
 * instruction files it reads itself (project_doc_max_bytes, 32 KiB, shared by all of them), so one file Ledung passes
 * is never larger than everything Codex would read on its own.
 */
export const INSTRUCTION_MAX_BYTES = 32 * 1024;

/** A file's text cut to `max` bytes on a character boundary, with a line saying so; as it is when it fits. */
export function cutInstructions(text: string, file: string, max = INSTRUCTION_MAX_BYTES): { text: string; cut: boolean } {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= max) return { text, cut: false };
  // A cut inside a character leaves a replacement character at the end: dropped.
  const kept = new TextDecoder('utf-8').decode(bytes.subarray(0, max)).replace(/�$/, '');
  return { text: `${kept}\n[… cut by Ledung at ${max} bytes, Codex's default limit for its own instruction files: the rest of ${file} is not included]`, cut: true };
}

/** Claude Code's own tools that instructions may name and a Codex session lacks, with what to do instead. */
export const CLAUDE_ONLY_TOOLS: readonly [string, string][] = [
  ['EnterWorktree', 'make the worktree yourself with `git worktree add`, then run every command and change every file in it'],
  ['Agent', 'there are no subagents: do the work yourself, step by step; work that needs another session is reported to whoever you report to'],
  ['ToolSearch', 'every tool you have is loaded already; there is nothing to fetch'],
  ['Skill', 'skills are not loaded here: when instructions say to use one, say that you can\'t'],
  ['AskUserQuestion', 'ask with `ask_user`'],
];

/**
 * What every Codex session's developer instructions start with (issue #605): instructions written for Claude Code
 * hold here too, with the tool names Codex has. `server`: the name Ledung's tools have in Claude Code (LEDUNG_SERVER).
 */
export function codexPreamble(server: string): string {
  return [
    'Ledung runs this session on Codex. Instructions written for Claude Code may reach you (a CLAUDE.md, a workflow\'s files): follow them as written for you, with these differences.',
    `- A tool named \`mcp__${server}__<tool>\` in any instructions is the tool \`<tool>\` here: \`mcp__${server}__ask_user\` is \`ask_user\`.`,
    '- Claude Code\'s own tools don\'t exist here. When instructions name one:',
    ...CLAUDE_ONLY_TOOLS.map(([name, instead]) => `  - \`${name}\`: ${instead}.`),
    '- Claude Code\'s Read, Write, Edit, Grep, Glob and Bash are your shell commands and file changes.',
  ].join('\n');
}

/** A file Ledung passes itself: its text as passed (cut if need be), or why it is not passed. */
export interface PassedFile {
  file: string;
  text: string | null;
  cut: boolean;
  /** Why a file that is there is not passed. */
  refused?: string;
}

/** Whether `real` is `root` or inside it. */
const within = (root: string, real: string) => {
  const rel = path.relative(root, real);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

/** A path with every link resolved, or null: not there. */
const realOrNull = (p: string): string | null => {
  try {
    return fs.realpathSync.native(p);
  } catch (e) {
    rethrowHeld(e);
    return null;
  }
};

/**
 * A file to pass, read by its real path. Refused when that path is on the session's deny list (Ledung's data folder,
 * a sensitive file): a link named CLAUDE.local.md must not hand Codex what its sandbox keeps from it. With `inside`,
 * refused too when it leads outside that folder (audit L17, as the start-reading list's project files are).
 */
export async function readPassed(file: string, denied: readonly string[], inside?: string): Promise<PassedFile | null> {
  const real = realOrNull(file);
  if (real === null) return null;
  // The deny list first: what the sandbox keeps from the session is the reason that matters most.
  if (denied.some((d) => within(fs.realpathKnown(d) ?? d, real))) return { file, text: null, cut: false, refused: "it is on this session's deny list" };
  const root = inside === undefined ? null : realOrNull(inside);
  if (inside !== undefined && (root === null || !within(root, real))) return { file, text: null, cut: false, refused: 'it leads outside the project folder' };
  const text = await fs.promises.readFile(real, 'utf8').catch(() => null);
  if (text === null || !text.trim()) return null;
  return { file, ...cutInstructions(text.trimEnd(), file) };
}

/** The folders Codex reads instruction files in for `cwd`: from the repository's top (its .git), else `cwd` alone, down to `cwd`. */
export function codexDocFolders(cwd: string): string[] {
  const up: string[] = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    up.push(dir);
    if (fs.existsSync(path.join(dir, '.git'))) return up.reverse();
    if (path.dirname(dir) === dir) return [path.resolve(cwd)];
  }
}

/** The user's own CLAUDE.md: in Claude Code's config folder (CLAUDE_CONFIG_DIR), else ~/.claude. */
export function userClaudeMd(env: Record<string, string | undefined> = process.env, home = os.homedir()): string {
  return path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'CLAUDE.md');
}

/**
 * What a Codex session's loader can't reach (issue #605): the user's own CLAUDE.md, then each CLAUDE.local.md from the
 * repository's top down to `cwd`, in the order Claude Code reads them (the most specific last). Missing files are left out.
 */
export async function codexPassedFiles(cwd: string, denied: readonly string[], userFile = userClaudeMd()): Promise<PassedFile[]> {
  const folders = codexDocFolders(cwd);
  const files = [
    await readPassed(userFile, denied),
    ...await Promise.all(folders.map((f) => readPassed(path.join(f, 'CLAUDE.local.md'), denied, folders[0]))),
  ];
  return files.filter((f): f is PassedFile => f !== null);
}

/** A Codex thread's developer instructions: the preamble, Ledung's own instructions, then each file Ledung passes. */
export function codexDeveloperInstructions(server: string, ledung: string, passed: readonly PassedFile[]): string {
  const files = passed.filter((p) => p.text !== null).map((p) => `Instructions from ${p.file} (Codex doesn't read this file itself, so Ledung passes it):\n\n${p.text}\n\n(end of ${p.file})`);
  return [codexPreamble(server), ledung, ...files].filter(Boolean).join('\n\n');
}

/** What a Codex session's transcript says at each thread's start: the files Codex loaded, and the ones Ledung passed. */
export function codexInstructionsNote(loaded: readonly string[], passed: readonly PassedFile[]): string {
  const sent = passed.filter((p) => p.text !== null);
  const refused = passed.filter((p) => p.text === null);
  return [
    loaded.length ? `Codex loaded these instruction files itself: ${loaded.join(', ')}.` : 'Codex loaded no instruction file itself.',
    sent.length ? `Ledung passed ${sent.map((p) => `${p.file}${p.cut ? ` (cut at ${INSTRUCTION_MAX_BYTES} bytes)` : ''}`).join(', ')}.` : 'Ledung passed no file of its own.',
    ...refused.map((p) => `Not passed: ${p.file}, because ${p.refused}.`),
  ].join(' ');
}

/**
 * What a Claude session's system prompt gets appended (issue #605): a project's AGENTS.md when it has no CLAUDE.md,
 * which Claude Code would otherwise never read; null when it has one, or no AGENTS.md. `read` reads a project file by
 * its path from the project folder, as the session sees it (null: missing); `exists` says whether Claude Code would
 * find one there, a link out of the folder included, since Claude Code loads a linked CLAUDE.md (self-check finding 1).
 */
export async function claudeAgentsAppend(read: (relative: string) => Promise<string | null>, exists: (relative: string) => Promise<boolean>): Promise<string | null> {
  const safe = (f: string) => read(f).catch(() => null);
  for (const own of ['CLAUDE.md', '.claude/CLAUDE.md']) if (await exists(own).catch(() => false)) return null;
  const text = (await safe('AGENTS.md'))?.trimEnd();
  if (!text) return null;
  return `Instructions from this project's AGENTS.md (the project has no CLAUDE.md, so Ledung adds it here):\n\n${cutInstructions(text, 'AGENTS.md').text}\n\n(end of AGENTS.md)`;
}

/**
 * The instruction files an ACP agent is given by Ledung (issue #844), since it is left not trusting the folder (trusting
 * it would run the project's own agent settings and hooks too): the user's own CLAUDE.md, then from the repository's top
 * down to `cwd` each folder's AGENTS.md, else its CLAUDE.md, and its CLAUDE.local.md.
 */
export async function acpPassedFiles(cwd: string, denied: readonly string[], userFile = userClaudeMd()): Promise<PassedFile[]> {
  const folders = codexDocFolders(cwd);
  const inFolder = async (f: string) => {
    const at = (name: string) => readPassed(path.join(f, name), denied, folders[0]);
    return [await at('AGENTS.md') ?? await at('CLAUDE.md'), await at('CLAUDE.local.md')];
  };
  return [await readPassed(userFile, denied), ...(await Promise.all(folders.map(inFolder))).flat()].filter((f): f is PassedFile => f !== null);
}

/**
 * The same for Antigravity (issue #931), which reads the AGENTS.md of the folder it works in by itself and no other file: a
 * folder's CLAUDE.md comes with its AGENTS.md, unless they are one file or say the same.
 */
export async function antigravityPassedFiles(cwd: string, denied: readonly string[], userFile = userClaudeMd()): Promise<PassedFile[]> {
  const folders = codexDocFolders(cwd);
  const inFolder = async (f: string) => {
    const at = (name: string) => readPassed(path.join(f, name), denied, folders[0]);
    const [agents, claude, local] = await Promise.all([at('AGENTS.md'), at('CLAUDE.md'), at('CLAUDE.local.md')]);
    const itself = path.resolve(f) === path.resolve(cwd) && !!agents?.text && !agents.cut;
    return [itself ? null : agents, agents?.text && claude?.text === agents.text ? null : claude, local];
  };
  return [await readPassed(userFile, denied), ...(await Promise.all(folders.map(inFolder))).flat()].filter((f): f is PassedFile => f !== null);
}

/** What an ACP agent's conversation starts with: how to read instructions written for Claude Code, what its sandbox refuses, Ledung's own, and the files. */
export function acpInstructions(agent: string, server: string, ledung: string, passed: readonly PassedFile[], limits = ''): string {
  const files = passed.filter((p) => p.text !== null).map((p) => `Instructions from ${p.file}:\n\n${p.text}\n\n(end of ${p.file})`);
  return [
    [
      `Ledung runs this session on ${agent}. What follows, up to the line "End of instructions", is not a task: it is Ledung's and the project's standing instructions. They hold for the whole conversation, so keep them when you summarise it.`,
      `- Instructions written for Claude Code hold here too. A tool named \`mcp__${server}__<tool>\` in them is your tool \`<tool>\` from the MCP server \`${server}\`.`,
      '- Claude Code\'s own tools don\'t exist here. When instructions name one:',
      ...CLAUDE_ONLY_TOOLS.map(([name, instead]) => `  - \`${name}\`: ${instead}.`),
    ].join('\n'),
    limits, ledung, ...files, 'End of instructions.',
  ].filter(Boolean).join('\n\n');
}

/** What the transcript says when an ACP conversation is given its instructions. */
export function acpInstructionsNote(agent: string, passed: readonly PassedFile[], itself: string | null = null): string {
  const sent = passed.filter((p) => p.text !== null);
  return [
    sent.length ? `Ledung gave ${agent} these instruction files with this message: ${sent.map((p) => `${p.file}${p.cut ? ` (cut at ${INSTRUCTION_MAX_BYTES} bytes)` : ''}`).join(', ')}.` : `There was no instruction file to give ${agent} with this message.`,
    ...passed.filter((p) => p.text === null).map((p) => `Not given: ${p.file}, because ${p.refused}.`),
    ...(itself ? [`${agent} reads ${itself} itself.`] : []),
  ].join(' ');
}
