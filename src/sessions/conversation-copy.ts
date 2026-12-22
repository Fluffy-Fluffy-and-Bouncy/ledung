// A question's snapshot of the asking conversation (issue #781; Simon agreed the design 2026-12-22): a copy of the
// session's Claude Code transcript as it was when it asked, up to and including the ask_user result, as a conversation of
// its own next to it. The side chat forks that copy, so the moment of the question is kept whatever happens to the live
// conversation since (Simon's "No message found with message.uuid"). A plain file copy: no model call.
//
// Only Ledung's own copies are ever deleted: by their id, a UUID Ledung made, and only that id's files.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

/** A Claude Code conversation id as Ledung passes one on: a UUID, so it is safe as a file name and in a script. */
const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function checkConversationId(id: string): void {
  if (!CONVERSATION_ID.test(id)) throw new Error(`Not a conversation id: ${JSON.stringify(id).slice(0, 60)}`);
}

/** Claude Code's folder on this computer: the account's login folder when given, else Ledung's, else ~/.claude. */
export function localClaudeFolder(configDir: string | null): string {
  return configDir ?? process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
}

/** The transcript of conversation `id` in any of Claude Code's project folders, or null. */
async function findTranscript(claudeFolder: string, id: string): Promise<string | null> {
  const root = path.join(claudeFolder, 'projects');
  const dirs = await fs.promises.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const file = path.join(root, d.name, `${id}.jsonl`);
    if (await fs.promises.stat(file).then((s) => s.isFile(), () => false)) return file;
  }
  return null;
}

/** The `uuid` of a transcript line, or null (a line that isn't JSON, or has none). */
function uuidOf(line: string): string | null {
  try {
    const j = JSON.parse(line);
    return typeof j?.uuid === 'string' ? j.uuid : null;
  } catch {
    return null;
  }
}

/**
 * Copies conversation `from` on this computer, up to and including its entry `upTo`, into conversation `to` in the same
 * project folder. False when `upTo` isn't in the transcript yet: Claude Code writes the ask_user result a moment after the
 * SDK hands it over (try-out of #781). Throws when there is no such conversation. Read line by line: a manager's
 * transcript can be many MB.
 */
export async function copyConversationHere(configDir: string | null, from: string, upTo: string, to: string): Promise<boolean> {
  checkConversationId(from);
  checkConversationId(to);
  const file = await findTranscript(localClaudeFolder(configDir), from);
  // Worded as Claude Code says it, so plainError reads it the same.
  if (!file) throw new Error(`No conversation found with session ID ${from}`);
  const out = path.join(path.dirname(file), `${to}.jsonl`);
  const part = `${out}.tmp`;
  const input = fs.createReadStream(file, { encoding: 'utf8' });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  const write = fs.createWriteStream(part);
  // A write stream reports a failed open or write only as an 'error' event, which with no listener ends Ledung (code
  // review of #781, finding 1: a full disk, an unwritable folder, a file held by antivirus). Every wait races it.
  const failed = new Promise<never>((_, reject) => write.once('error', reject));
  failed.catch(() => {});
  let found = false;
  try {
    for await (const line of lines) {
      if (!write.write(`${line}\n`)) await Promise.race([new Promise<void>((r) => write.once('drain', () => r())), failed]);
      if (line.includes(upTo) && uuidOf(line) === upTo) {
        found = true;
        break;
      }
    }
    // end's callback can carry the error before the 'error' event is emitted.
    await Promise.race([new Promise<void>((r, j) => write.end((e?: Error | null) => (e ? j(e) : r()))), failed]);
  } catch (e) {
    write.destroy();
    await fs.promises.rm(part, { force: true }).catch(() => {});
    throw e;
  } finally {
    lines.close();
    input.destroy();
  }
  if (!found) {
    await fs.promises.rm(part, { force: true });
    return false;
  }
  await fs.promises.rename(part, out);
  return true;
}

/** Deletes copy `id` on this computer: its transcript (and one left half-written) in any project folder, nothing else. */
export async function removeConversationCopyHere(configDir: string | null, id: string): Promise<void> {
  checkConversationId(id);
  const root = path.join(localClaudeFolder(configDir), 'projects');
  const dirs = await fs.promises.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    for (const name of [`${id}.jsonl`, `${id}.jsonl.tmp`]) await fs.promises.rm(path.join(root, d.name, name), { force: true });
  }
}

/**
 * The same in a container, as `sh -c` scripts after `D=<Claude Code's folder>; `, with the ids as $1… (checked first).
 * Copy: $1 from, $2 upTo, $3 to; prints "copied" when made, nothing when `upTo` isn't written yet, fails when there is no
 * such conversation. Claude Code writes each entry as one line of compact JSON, so `"uuid":"<id>"` finds its line.
 */
export const CONTAINER_COPY_SCRIPT = [
  'f=""; for c in "$D"/projects/*/"$1".jsonl; do if [ -f "$c" ]; then f="$c"; break; fi; done',
  '[ -n "$f" ] || { echo "No conversation found with session ID $1" >&2; exit 3; }',
  'n=$(grep -n -F -m 1 "\\"uuid\\":\\"$2\\"" "$f" | cut -d: -f1)',
  '[ -n "$n" ] || exit 0',
  'o="$(dirname "$f")/$3.jsonl"',
  'head -n "$n" "$f" > "$o.tmp" && mv "$o.tmp" "$o" && echo copied',
].join('; ');

/** Remove: $1 the copy's id; only its two names. */
export const CONTAINER_REMOVE_SCRIPT = 'for c in "$D"/projects/*/"$1".jsonl "$D"/projects/*/"$1".jsonl.tmp; do if [ -f "$c" ]; then rm -f -- "$c"; fi; done; true';
