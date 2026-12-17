// Publishes the npm package to a channel (issue #461; Martin, 2026-11-02 00:38, Ledung question #1172):
//
//   npm run publish:dev [-- --dry-run]                         the next dev build, X.Y, to npm's `dev` tag
//   npm run publish:public -- --confirm <version> [--dry-run]  the next public release, X, to `latest`
//
// A dev build is published by the manager after merges; a public release only on the owners' word (Martin or FFBuddha), which is why it
// asks for the version typed back. `npm install -g ledung` gets `latest`, so a dev build never reaches it: the dev
// command only ever names the `dev` tag, and neither command moves a tag by itself (no `npm dist-tag`).
//
// The version is counted from what npm has published and the clone's own (a dev build after v1 or v1.1 is v1.2, a
// public release after either is v2) and stamped into the package only. Both refuse anything but a clean main that is
// origin/main, so what is published is what merged.
// The changelogs per release (#417): before the build, the waiting docs/changes/*.md bullets are folded in under the new
// version (scripts/changelog.ts), so the package carries them; once npm has the version, that fold is committed and
// pushed to main. That push is the only one a publish makes (Martin, 2026-11-19 14:20, Ledung question #613: "the
// publish step may push its changelog commit to main"). A build or publish that fails puts the files back as they were.
// --dry-run (also `npm run publish:dev --dry-run`, which npm passes on as npm_config_dry_run) updates the Agent SDK,
// checks, builds and packs, prints the changelog section and the publish it would run instead of running it, and puts
// the files back.
// The newest Claude Code in every publish (#540; Simon, 2026-12-02: "Let's do it on publish then."): before the check,
// the Agent SDK (which carries Claude Code) is updated to npm's `latest` and the lock file with it, so the package's
// shrinkwrap pins the newest at publish time instead of whatever someone last bumped by hand. A check that fails then
// stops the publish and names the update as the likely cause; the updated package.json and lock file go into the
// changelog commit. A dry run or a failure puts both back and reinstalls, so node_modules matches them again.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appDir } from '../src/platform/paths.ts';
import { CHANNEL_TAG, CHANNELS, displayVersion, isDevVersion, isPublicVersion, nextVersion, type Channel } from '../src/shared/version.ts';
import { buildPackage, npm } from './build-package.ts';
import { applyWrites, fold, releaseStamp } from './changelog.ts';

const BRANCH = 'main';

export interface PublishOptions {
  channel: Channel;
  dryRun: boolean;
  /** The version typed back for a public release. */
  confirm?: string;
}

/** The command line, and npm's own --dry-run when given to `npm run` without `--`. */
export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): PublishOptions {
  const channel = argv[0] as Channel;
  if (!CHANNELS.includes(channel)) throw new Error(`The channel is ${CHANNELS.join(' or ')}, not ${argv[0] ?? 'missing'}.`);
  const at = argv.indexOf('--confirm');
  const confirm = at >= 0 ? argv[at + 1] : undefined;
  return { channel, dryRun: argv.includes('--dry-run') || env.npm_config_dry_run === 'true', confirm };
}

/** What the refusals are decided on. */
export interface PublishState {
  branch: string;
  /** Tracked files with changes, or untracked files where the package is built from (PACKAGED_PATHS). */
  dirty: boolean;
  head: string;
  originHead: string;
  /** The version this build would get. */
  version: string;
  /** Every version npm has. */
  published: string[];
}

/** Why the clone must not be published from, whatever the version: another branch, changes, not what merged. */
export function cloneRefusals(s: Pick<PublishState, 'branch' | 'dirty' | 'head' | 'originHead'>): string[] {
  const out: string[] = [];
  if (s.branch !== BRANCH) out.push(`The clone is on ${s.branch === 'HEAD' ? 'no branch' : `branch ${s.branch}`}, not ${BRANCH}.`);
  if (s.dirty) out.push('The clone has uncommitted changes.');
  if (s.head !== s.originHead) out.push(`${BRANCH} is not origin/${BRANCH} (${s.head.slice(0, 7)} against ${s.originHead.slice(0, 7)}): publish only what has merged.`);
  return out;
}

/** Why this build must not be published; empty when it may. */
export function refusals(opts: PublishOptions, s: PublishState): string[] {
  const out = cloneRefusals(s);
  if (opts.channel === 'dev' && !isDevVersion(s.version)) out.push(`${s.version} is not a dev build's X.Y (a plain number is a public release).`);
  if (opts.channel === 'public' && !isPublicVersion(s.version)) out.push(`${s.version} is not a plain number: a public release is X.`);
  if (s.published.includes(s.version)) out.push(`${s.version} is already on npm.`);
  if (opts.channel === 'public' && !opts.dryRun && opts.confirm !== s.version) {
    out.push(`A public release is the owners' word (Martin or FFBuddha): run it again with --confirm ${s.version} to publish ${displayVersion(s.version)} to everyone.`);
  }
  return out;
}

/** npm's arguments for the publish: always the channel's own tag, so a dev build never becomes `latest`. */
export function publishArgs(channel: Channel, tgz: string): string[] {
  return ['publish', tgz, '--tag', CHANNEL_TAG[channel], '--access', 'public'];
}

/** npm view's versions: a list, a single version as a string, or nothing for a package never published. */
export function publishedVersions(json: string): string[] {
  const v = json.trim() ? JSON.parse(json) : [];
  return (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string');
}

const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();

function npmQuery(args: string[], cwd: string) {
  return process.env.npm_execpath
    ? spawnSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, encoding: 'utf8' })
    : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' });
}

/** The Agent SDK, which carries Claude Code: updated to npm's newest at every publish (#540). */
export const SDK = '@anthropic-ai/claude-agent-sdk';

/** The Agent SDK's version in the clone's lock file, and the range its package.json asks for. */
export function sdkVersions(source: string): { locked?: string; range?: string } {
  const lock = JSON.parse(fs.readFileSync(path.join(source, 'package-lock.json'), 'utf8')) as { packages?: Record<string, { version?: string }> };
  const pkg = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
  return { locked: lock.packages?.[`node_modules/${SDK}`]?.version, range: pkg.dependencies?.[SDK] };
}

/** Why the clone's package.json and lock file don't both carry `version` of the SDK; null when they do. */
export function sdkMismatch(source: string, version: string): string | null {
  const { locked, range } = sdkVersions(source);
  if (locked !== version) return `the lock file has ${SDK} ${locked ?? 'missing'}, not ${version}`;
  if (range !== `^${version}`) return `package.json asks for ${SDK} ${range ?? 'nothing'}, not ^${version}`;
  return null;
}

/** npm's newest Agent SDK, by its `latest` tag. */
function sdkLatest(cwd: string): string {
  const r = npmQuery(['view', `${SDK}@latest`, 'version'], cwd);
  const version = r.stdout.trim();
  if (r.status !== 0 || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`npm view ${SDK}@latest failed:\n${r.stderr || r.stdout}`);
  return version;
}

/** Updates the clone's Agent SDK, package.json and lock file to npm's newest; throws when they don't all say it after. */
function updateSdk(source: string): { from: string; to: string } {
  const from = sdkVersions(source).locked ?? 'none';
  const to = sdkLatest(source);
  if (sdkMismatch(source, to)) npm(['install', `${SDK}@^${to}`, '--no-audit', '--no-fund'], source);
  const wrong = sdkMismatch(source, to);
  if (wrong) throw new Error(`The Agent SDK update to ${to} did not take: ${wrong}.`);
  return { from, to };
}

function npmView(name: string, cwd: string): string[] {
  const r = npmQuery(['view', name, 'versions', '--json'], cwd);
  if (r.status === 0) return publishedVersions(r.stdout);
  if (/E404/.test(`${r.stdout}${r.stderr}`)) return [];
  throw new Error(`npm view ${name} failed:\n${r.stderr || r.stdout}`);
}

/**
 * What goes into the package besides tracked files: an untracked file here is built or copied in (web/public into the
 * page, for one), so it counts as an uncommitted change (code review of PR #13, minor 2). Untracked files elsewhere,
 * such as backups beside the config, are left out of the package and don't stop a publish. desktop/ is bundled in
 * since the app ships in the package (#407).
 */
export const PACKAGED_PATHS = ['src', 'web', 'scripts', 'desktop', 'package.json', 'package-lock.json', 'README.md', 'CHANGELOG.md', 'LICENSE', 'COMMERCIAL.md', 'ledung.config.example.json'];

/** The clone's side of the state, read with git after fetching origin/main. */
export function cloneState(source: string): Pick<PublishState, 'branch' | 'dirty' | 'head' | 'originHead'> {
  git(source, ['fetch', '--quiet', 'origin', BRANCH]);
  const changed = git(source, ['status', '--porcelain', '--untracked-files=no']);
  const untracked = git(source, ['status', '--porcelain', '--untracked-files=all', '--', ...PACKAGED_PATHS]);
  return {
    branch: git(source, ['rev-parse', '--abbrev-ref', 'HEAD']),
    dirty: changed !== '' || untracked !== '',
    head: git(source, ['rev-parse', 'HEAD']),
    originHead: git(source, ['rev-parse', `origin/${BRANCH}`]),
  };
}

/** Everything the publish does outside git; tests replace them, so nothing reaches npm. */
export interface PublishSteps {
  npmView(name: string, cwd: string): string[];
  /** Updates the Agent SDK in package.json, the lock file and node_modules to npm's newest; `from` is the lock file's before. */
  updateSdk(source: string): { from: string; to: string };
  /** Installs what package.json and the lock file say again, after they were put back. */
  reinstall(source: string): void;
  check(source: string): void;
  build(source: string, version: string): Promise<string>;
  publish(args: string[], source: string): void;
  /** The release's date and time for its changelog heading. */
  stamp(): string;
  log(line: string): void;
  error(line: string): void;
}

const REAL_STEPS: PublishSteps = {
  npmView,
  updateSdk,
  reinstall: (source) => npm(['install', '--no-audit', '--no-fund'], source),
  check: (source) => npm(['run', 'check', '--silent'], source),
  build: buildPackage,
  publish: (args, source) => npm(args, source),
  stamp: () => releaseStamp(new Date()),
  log: (line) => console.log(line),
  error: (line) => console.error(line),
};

/** Publishes `source` to the channel; 0 when published (or a dry run went through), 1 when refused. */
export async function runPublish(opts: PublishOptions, source: string, steps: PublishSteps = REAL_STEPS): Promise<number> {
  const clone = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8')) as { name: string; version: string };
  const local = cloneState(source);
  const refuse = (reasons: string[]) => {
    for (const r of reasons) steps.error(`Refused: ${r}`);
    return 1;
  };
  // The clone is refused before npm is asked or anything is built (test review of PR #13, finding 2).
  const early = cloneRefusals(local);
  if (early.length) return refuse(early);
  const published = steps.npmView(clone.name, source);
  const version = nextVersion(opts.channel, [...published, clone.version]);
  const tag = CHANNEL_TAG[opts.channel];
  steps.log(`${clone.name} ${version} (${displayVersion(version)}) from ${local.head.slice(0, 7)}, to npm's ${tag} tag${opts.dryRun ? ' (dry run)' : ''}.`);
  const refused = refusals(opts, { ...local, version, published });
  if (refused.length) return refuse(refused);

  // The newest Claude Code (#540). package.json and the lock file as they were, to put back on a dry run or a failure.
  const deps = new Map(['package.json', 'package-lock.json'].map((f) => [path.join(source, f), fs.readFileSync(path.join(source, f), 'utf8')]));
  const depsBack = () => {
    const changed = [...deps].some(([file, text]) => fs.readFileSync(file, 'utf8') !== text);
    for (const [file, text] of deps) fs.writeFileSync(file, text);
    if (changed) steps.reinstall(source);
  };
  steps.log("Updating the Agent SDK (Claude Code) to npm's latest...");
  let sdk: { from: string; to: string };
  try {
    sdk = steps.updateSdk(source);
  } catch (e) {
    depsBack();
    throw e;
  }
  const sdkUpdated = sdk.from !== sdk.to;
  steps.log(sdkUpdated ? `Agent SDK ${sdk.from} -> ${sdk.to}.` : `Agent SDK ${sdk.to}, already the newest.`);
  steps.log('Checking...');
  try {
    steps.check(source);
  } catch (e) {
    depsBack();
    const cause = sdkUpdated ? ` with the Agent SDK updated from ${sdk.from} to ${sdk.to}: the update is the likely cause` : '';
    steps.error(`Stopped: the check failed${cause}. Nothing was published; package.json and the lock file are as they were.`);
    steps.error((e as Error).message);
    return 1;
  }
  const folded = fold(source, version, steps.stamp(), published);
  const before = applyWrites(source, folded.writes);
  try {
    const tgz = await steps.build(source, version);
    const args = publishArgs(opts.channel, tgz);
    if (opts.dryRun) {
      steps.log(`Dry run: the changelog would get\n${folded.section}`);
      steps.log(`Dry run: would run npm ${args.join(' ')}`);
      applyWrites(source, before);
      depsBack();
      return 0;
    }
    steps.publish(args, source);
  } catch (e) {
    applyWrites(source, before);
    depsBack();
    throw e;
  }
  steps.log(`Published ${displayVersion(version)} to ${tag}.`);
  // The updated package.json and lock file go to main with the changelog, so main says what was published.
  const files = [...folded.writes.keys(), ...(sdkUpdated ? ['package.json', 'package-lock.json'] : [])];
  return pushChangelog(source, version, opts.channel, files, steps, sdkUpdated ? sdk.to : undefined);
}

/**
 * Commits the folded changelog and pushes it to main. Another PR may have merged while the publish ran: then the commit
 * goes on top of it once (a rebase that only adds the changelog files), and is pushed again. When that fails too, the
 * commit stays in the clone, the next publish refuses it as "main is not origin/main", and this says what to do.
 */
export function pushChangelog(source: string, version: string, channel: Channel, files: string[], steps: Pick<PublishSteps, 'log' | 'error'>, sdk?: string): number {
  const run = (args: string[]) => spawnSync('git', args, { cwd: source, encoding: 'utf8' });
  const added = run(['add', '-A', '--', ...files.map((f) => f.split(path.sep).join('/'))]);
  const committed = added.status === 0 ? run(['commit', '-q', '-m', `Changelog for ${displayVersion(version)}, published to npm's ${CHANNEL_TAG[channel]} tag${sdk ? `, with Agent SDK ${sdk}` : ''}`]) : added;
  if (committed.status !== 0) {
    steps.error(`Published ${displayVersion(version)}, but the changelog could not be committed:\n${committed.stderr || committed.stdout}`);
    return 1;
  }
  let pushed = run(['push', '-q', 'origin', `HEAD:${BRANCH}`]);
  if (pushed.status !== 0) {
    const rebased = run(['pull', '-q', '--rebase', 'origin', BRANCH]);
    if (rebased.status !== 0) run(['rebase', '--abort']);
    else pushed = run(['push', '-q', 'origin', `HEAD:${BRANCH}`]);
  }
  if (pushed.status !== 0) {
    steps.error(`Published ${displayVersion(version)}, but its changelog commit is not on origin/${BRANCH} yet: ${(pushed.stderr || pushed.stdout).trim()}`);
    steps.error(`The commit is in ${source}. Bring it on top of origin/${BRANCH} there (git pull --rebase origin ${BRANCH}) and push it; until then the next publish is refused.`);
    return 1;
  }
  steps.log(`Changelog for ${displayVersion(version)} pushed to ${BRANCH}.`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = await runPublish(parseArgs(process.argv.slice(2)), appDir());
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
