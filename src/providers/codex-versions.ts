// The Codex versions Ledung was tested with (issue #651, decision V of #612: "a list of tested versions", Martin,
// 2026-12-14). Codex's app-server protocol and its hooks may change in any release (research §4.6), so a session runs
// only on a version on this list, and a new one is added only after the real-Codex tests (codex-approved-read,
// codex-hook-real, codex-job) passed on it. Its own module: codex.ts, codex-profile.ts and codex-job.ts all read it,
// and codex-profile.ts already imports codex-job.ts.

/** The versions Codex sessions, managers and codex_job were tested with, oldest first. */
export const CODEX_VERSIONS = ['0.175.0', '0.177.4'] as const;

/** The newest tested version: the one an install command names. */
export const CODEX_NEWEST = CODEX_VERSIONS[CODEX_VERSIONS.length - 1];

/** The tested versions in words: "0.175.0 or 0.177.4". */
export function codexVersionsText(versions: readonly string[] = CODEX_VERSIONS): string {
  return versions.length < 2 ? versions.join('') : `${versions.slice(0, -1).join(', ')} or ${versions[versions.length - 1]}`;
}
