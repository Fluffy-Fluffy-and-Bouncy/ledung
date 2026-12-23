// The npm channels' publish (issue #461; Martin, 2026-11-02 00:38, Ledung question #1172): a dev build is the next
// X.Y on npm's `dev` tag and never touches `latest`; a public release is the next plain number on `latest`, on the
// owners' word (Martin or FFBuddha); both refuse anything but a clean main that is origin/main. Nothing here talks to npm.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs, publishArgs, publishedVersions, refusals, runPublish, SDK, sdkMismatch, type PublishOptions, type PublishState, type PublishSteps } from '../scripts/publish.ts';
import { stagePackage } from '../scripts/build-package.ts';
import { appDir } from '../src/platform/paths.ts';
import { compareVersions, displayVersion, isDevVersion, isPublicVersion, nextVersion, offeredVersion } from '../src/shared/version.ts';
import { removeTemp } from './temp.ts';

let base: string;
before(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-publish-')); });
after(() => removeTemp(base));

test('the next dev build is X.Y after the newest version, and the next public release the next plain number (decided 2026-10-29, #452)', () => {
  // Today npm has only 1.0.0 (v1): the first dev build is v1.1, and the next public release v2.
  assert.equal(nextVersion('dev', ['1.0.0']), '1.1.0');
  assert.equal(nextVersion('public', ['1.0.0']), '2.0.0');
  // Dev builds count on: v1.1, v1.2 → v1.3; numbers, not text (1.10 is after 1.9).
  assert.equal(nextVersion('dev', ['1.0.0', '1.1.0', '1.2.0']), '1.3.0');
  assert.equal(nextVersion('dev', ['1.0.0', '1.9.0', '1.10.0']), '1.11.0');
  // A public release after dev builds is the next number, and dev builds after it start from it.
  assert.equal(nextVersion('public', ['1.0.0', '1.1.0', '1.2.0']), '2.0.0');
  assert.equal(nextVersion('dev', ['1.0.0', '1.2.0', '2.0.0']), '2.1.0');
  // The clone's own version counts too, in whatever order the list comes; a version that doesn't parse is ignored.
  assert.equal(nextVersion('dev', ['1.2.0', '1.0.0', 'nonsense', '0.9.0']), '1.3.0');
  assert.throws(() => nextVersion('dev', []), /no version/);
  assert.equal(displayVersion(nextVersion('dev', ['1.0.0'])), 'v1.1');
});

test('a plain number is a public release and X.Y a dev build', () => {
  for (const v of ['1.0.0', '2.0.0', '10.0.0']) assert.ok(isPublicVersion(v) && !isDevVersion(v), v);
  for (const v of ['1.1.0', '1.12.0', '2.3.0']) assert.ok(isDevVersion(v) && !isPublicVersion(v), v);
  for (const v of ['1.1.1', '1.0.1', '1.1.0-beta.1', '1.01.0', '']) assert.ok(!isDevVersion(v) && !isPublicVersion(v), v);
  assert.ok(compareVersions('1.10.0', '1.9.0') > 0);
  assert.ok(compareVersions('2.0.0', '1.12.0') > 0);
  assert.equal(compareVersions('1.2.0', '1.2.0'), 0);
});

test('Public offers npm latest; Dev offers dev or latest, whichever is newer', () => {
  assert.equal(offeredVersion('public', { latest: '1.0.0', dev: '1.2.0' }), '1.0.0');
  assert.equal(offeredVersion('dev', { latest: '1.0.0', dev: '1.2.0' }), '1.2.0');
  // A public release after the last dev build reaches Dev without anyone moving the dev tag.
  assert.equal(offeredVersion('dev', { latest: '2.0.0', dev: '1.2.0' }), '2.0.0');
  // Before the first dev build there is only latest.
  assert.equal(offeredVersion('dev', { latest: '1.0.0' }), '1.0.0');
  assert.equal(offeredVersion('public', {}), null);
});

const clean: PublishState = { branch: 'main', dirty: false, head: 'a'.repeat(40), originHead: 'a'.repeat(40), version: '1.1.0', published: ['1.0.0'] };
const dev: PublishOptions = { channel: 'dev', dryRun: false };

test('a dev build of a clean main that is origin/main is not refused', () => {
  assert.deepEqual(refusals(dev, clean), []);
  assert.deepEqual(refusals({ ...dev, dryRun: true }, clean), []);
});

test('publishing refuses another branch, a dirty tree, a main not pushed or behind, a plain number for dev, and a version npm has', () => {
  const one = (s: Partial<PublishState>, o: PublishOptions = dev) => refusals(o, { ...clean, ...s });
  assert.match(one({ branch: 'agent/x' }).join(), /branch agent\/x, not main/);
  assert.match(one({ branch: 'HEAD' }).join(), /no branch/);
  assert.match(one({ dirty: true }).join(), /uncommitted changes/);
  assert.match(one({ originHead: 'b'.repeat(40) }).join(), /main is not origin\/main/);
  assert.match(one({ version: '2.0.0' }).join(), /2\.0\.0 is not a dev build's X\.Y/);
  assert.match(one({ version: '1.1.1' }).join(), /1\.1\.1 is not a dev build's X\.Y/);
  assert.match(one({ published: ['1.0.0', '1.1.0'] }).join(), /already on npm/);
  // A dry run refuses the same: it shows what would happen.
  assert.match(one({ branch: 'agent/x' }, { ...dev, dryRun: true }).join(), /not main/);
});

test('a public release needs a plain number and the version typed back; a dry run shows it without', () => {
  const pub: PublishOptions = { channel: 'public', dryRun: false };
  const s = { ...clean, version: '2.0.0' };
  assert.match(refusals(pub, s).join(), /owners' word \(Martin or FFBuddha\): run it again with --confirm 2\.0\.0/);
  assert.match(refusals({ ...pub, confirm: '3.0.0' }, s).join(), /--confirm 2\.0\.0/);
  assert.deepEqual(refusals({ ...pub, confirm: '2.0.0' }, s), []);
  assert.deepEqual(refusals({ ...pub, dryRun: true }, s), []);
  assert.match(refusals({ ...pub, confirm: '1.1.0' }, { ...clean, version: '1.1.0' }).join(), /not a plain number/);
});

test("a dev build is published to npm's dev tag only, a public release to latest; no other tag is named", () => {
  assert.deepEqual(publishArgs('dev', 'ledung-1.1.0.tgz'), ['publish', 'ledung-1.1.0.tgz', '--tag', 'dev', '--access', 'public']);
  assert.ok(!publishArgs('dev', 'x.tgz').includes('latest'));
  assert.deepEqual(publishArgs('public', 'ledung-2.0.0.tgz'), ['publish', 'ledung-2.0.0.tgz', '--tag', 'latest', '--access', 'public']);
  // Neither moves a tag by itself.
  assert.ok(!publishArgs('dev', 'x.tgz').includes('dist-tag'));
});

test('the command line: the channel, --dry-run (also npm run ... --dry-run without --) and --confirm', () => {
  assert.deepEqual(parseArgs(['dev'], {}), { channel: 'dev', dryRun: false, confirm: undefined });
  assert.deepEqual(parseArgs(['dev', '--dry-run'], {}), { channel: 'dev', dryRun: true, confirm: undefined });
  assert.equal(parseArgs(['dev'], { npm_config_dry_run: 'true' }).dryRun, true);
  assert.deepEqual(parseArgs(['public', '--confirm', '2.0.0'], {}), { channel: 'public', dryRun: false, confirm: '2.0.0' });
  assert.throws(() => parseArgs(['latest'], {}), /public or dev/);
  assert.throws(() => parseArgs([], {}), /public or dev/);
});

test("npm view's versions: a list, one version, or none", () => {
  assert.deepEqual(publishedVersions('["1.0.0","1.1.0"]'), ['1.0.0', '1.1.0']);
  assert.deepEqual(publishedVersions('"1.0.0"\n'), ['1.0.0']);
  assert.deepEqual(publishedVersions(''), []);
});

test("the package is stamped with the build's version, not the clone's, and the clone's package.json is left alone", async () => {
  const source = path.join(base, 'source');
  fs.mkdirSync(path.join(source, 'web', 'dist'), { recursive: true });
  fs.writeFileSync(path.join(source, 'web', 'dist', 'index.html'), '<!doctype html>');
  for (const file of ['package.json', 'package-lock.json', 'README.md', 'CHANGELOG.md', 'ledung.config.example.json', 'LICENSE', 'COMMERCIAL.md']) {
    fs.cpSync(path.join(appDir(), file), path.join(source, file));
  }
  fs.symlinkSync(path.join(appDir(), 'src'), path.join(source, 'src'), process.platform === 'win32' ? 'junction' : 'dir');
  fs.cpSync(path.join(appDir(), 'plugins'), path.join(source, 'plugins'), { recursive: true });
  // The desktop app's source and icon, which the package bundles since #407.
  fs.symlinkSync(path.join(appDir(), 'desktop'), path.join(source, 'desktop'), process.platform === 'win32' ? 'junction' : 'dir');
  fs.mkdirSync(path.join(source, 'web', 'public'), { recursive: true });
  for (const icon of ['icon-512.png', 'icon-256.png']) fs.cpSync(path.join(appDir(), 'web', 'public', icon), path.join(source, 'web', 'public', icon));
  const before = fs.readFileSync(path.join(source, 'package.json'), 'utf8');
  const stage = path.join(base, 'stage');
  await stagePackage(source, stage, '1.4.0');
  assert.equal(JSON.parse(fs.readFileSync(path.join(stage, 'package.json'), 'utf8')).version, '1.4.0');
  // Ledung's own plugin, the "workflow building" skill, goes with it (workflow part 3e).
  assert.ok(fs.existsSync(path.join(stage, 'plugins', 'ledung-workflow', 'skills', 'workflow-building', 'SKILL.md')));
  // And the "3d-model" skill with the script it measures with (issue #799).
  for (const file of ['SKILL.md', 'check-model.mjs']) assert.ok(fs.existsSync(path.join(stage, 'plugins', 'ledung-3d', 'skills', '3d-model', file)), file);
  assert.ok(fs.existsSync(path.join(stage, 'plugins', 'ledung-3d', '.claude-plugin', 'plugin.json')));
  const shrinkwrap = JSON.parse(fs.readFileSync(path.join(stage, 'npm-shrinkwrap.json'), 'utf8'));
  assert.equal(shrinkwrap.version, '1.4.0');
  assert.equal(shrinkwrap.packages[''].version, '1.4.0');
  assert.equal(fs.readFileSync(path.join(source, 'package.json'), 'utf8'), before);
  // Without one, the clone's version as before.
  await stagePackage(source, stage);
  assert.equal(JSON.parse(fs.readFileSync(path.join(stage, 'package.json'), 'utf8')).version, JSON.parse(before).version);
});

// The whole run on a real clone of a local origin (test review of PR #13, finding 2): a refused clone stops before npm
// is asked or anything is built; a clean main goes on to the build and, unless it is a dry run, the publish.
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();

/** The test clone's package.json and lock file with Agent SDK `sdk` (#540). */
const cloneManifest = (sdk: string) => ({ name: 'ledung', version: '1.0.0', dependencies: { [SDK]: `^${sdk}` } });
const cloneLock = (sdk: string) => ({
  name: 'ledung', version: '1.0.0', lockfileVersion: 3,
  packages: { '': { name: 'ledung', version: '1.0.0', dependencies: { [SDK]: `^${sdk}` } }, [`node_modules/${SDK}`]: { version: sdk } },
});

/** A clone on main that is origin/main, with a package.json at 1.0.0 and a tracked web/public folder. */
function cleanClone(name: string): string {
  const origin = path.join(base, `${name}-origin.git`);
  const clone = path.join(base, name);
  git(base, 'init', '-q', '--bare', '-b', 'main', origin);
  git(base, 'clone', '-q', origin, clone);
  git(clone, 'checkout', '-q', '-B', 'main');
  // The publish commits its changelog with the clone's own identity (#417).
  for (const [key, value] of [['user.name', 't'], ['user.email', 't@t'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git(clone, 'config', key!, value!);
  fs.writeFileSync(path.join(clone, 'package.json'), JSON.stringify(cloneManifest('0.3.1')));
  fs.writeFileSync(path.join(clone, 'package-lock.json'), JSON.stringify(cloneLock('0.3.1')));
  fs.mkdirSync(path.join(clone, 'web', 'public'), { recursive: true });
  fs.writeFileSync(path.join(clone, 'web', 'public', 'icon.svg'), '<svg/>');
  // A tracked file the package does not take in: a change to it is still a change (test review of PR #13 round 2).
  fs.mkdirSync(path.join(clone, 'docs'));
  fs.writeFileSync(path.join(clone, 'docs', 'notes.md'), '# notes\n');
  git(clone, 'add', '-A');
  git(clone, 'commit', '-qm', 'first');
  git(clone, 'push', '-q', 'origin', 'main');
  return clone;
}

/** Records every step; npm says it has 1.0.0. */
function recorder() {
  const calls: string[] = [];
  const steps: PublishSteps = {
    npmView: () => { calls.push('npm view'); return ['1.0.0']; },
    // npm's newest Agent SDK is the one the clone has, unless a test says otherwise.
    updateSdk: () => { calls.push('sdk'); return { from: '0.3.1', to: '0.3.1' }; },
    reinstall: () => { calls.push('reinstall'); },
    check: () => { calls.push('check'); },
    build: async (_s, version) => { calls.push(`build ${version}`); return `ledung-${version}.tgz`; },
    publish: (args) => { calls.push(`npm ${args.join(' ')}`); },
    stamp: () => '2026-11-19 15:02 CET',
    log: () => {},
    error: (line) => { calls.push(line); },
  };
  return { calls, steps };
}

/** The updateSdk step as npm does it: package.json and the lock file move to Agent SDK `to`. */
function sdkUpdate(r: ReturnType<typeof recorder>, to: string): void {
  r.steps.updateSdk = (s) => {
    r.calls.push('sdk');
    fs.writeFileSync(path.join(s, 'package.json'), JSON.stringify(cloneManifest(to)));
    fs.writeFileSync(path.join(s, 'package-lock.json'), JSON.stringify(cloneLock(to)));
    return { from: '0.3.1', to };
  };
}

test('every publish updates the Agent SDK to npm latest before the check; the updated lock file goes to main with the changelog (#540)', async () => {
  const clone = cleanClone('sdk');
  const originDir = path.join(base, 'sdk-origin.git');
  const lines: string[] = [];
  const r = recorder();
  sdkUpdate(r, '0.3.9');
  r.steps.log = (l) => { lines.push(l); };
  let atBuild = '';
  r.steps.build = async (s, version) => { r.calls.push(`build ${version}`); atBuild = fs.readFileSync(path.join(s, 'package-lock.json'), 'utf8'); return `ledung-${version}.tgz`; };
  assert.equal(await runPublish({ channel: 'dev', dryRun: false }, clone, r.steps), 0);
  assert.deepEqual(r.calls, ['npm view', 'sdk', 'check', 'build 1.1.0', 'npm publish ledung-1.1.0.tgz --tag dev --access public']);
  assert.ok(lines.includes('Agent SDK 0.3.1 -> 0.3.9.'), lines.join(' | '));
  // The package is built from the updated lock file, and main gets it in the changelog commit.
  assert.equal(JSON.parse(atBuild).packages[`node_modules/${SDK}`].version, '0.3.9');
  assert.equal(git(originDir, 'log', '-1', '--format=%s', 'main'), "Changelog for v1.1, published to npm's dev tag, with Agent SDK 0.3.9");
  assert.equal(JSON.parse(show(originDir, 'main:package-lock.json')).packages[`node_modules/${SDK}`].version, '0.3.9');
  assert.equal(JSON.parse(show(originDir, 'main:package.json')).dependencies[SDK], '^0.3.9');
  assert.equal(git(clone, 'status', '--porcelain'), '');
});

test('a dry run updates the SDK, checks and packs, then puts package.json and the lock file back and reinstalls (#540)', async () => {
  const clone = cleanClone('sdk-dry');
  const r = recorder();
  sdkUpdate(r, '0.3.9');
  assert.equal(await runPublish({ channel: 'dev', dryRun: true }, clone, r.steps), 0);
  assert.deepEqual(r.calls, ['npm view', 'sdk', 'check', 'build 1.1.0', 'reinstall']);
  assert.equal(git(clone, 'status', '--porcelain', '--untracked-files=all'), '');
  // Already the newest: nothing to put back, so no reinstall.
  const same = recorder();
  assert.equal(await runPublish({ channel: 'dev', dryRun: true }, clone, same.steps), 0);
  assert.ok(!same.calls.includes('reinstall'));
});

test('a check that fails after the SDK update stops the publish, names the update and puts the files back (#540)', async () => {
  const clone = cleanClone('sdk-fail');
  const originDir = path.join(base, 'sdk-fail-origin.git');
  const head = git(clone, 'rev-parse', 'HEAD');
  const r = recorder();
  sdkUpdate(r, '0.3.9');
  r.steps.check = () => { r.calls.push('check'); throw new Error('3 tests failed'); };
  assert.equal(await runPublish({ channel: 'dev', dryRun: false }, clone, r.steps), 1);
  assert.deepEqual(r.calls, [
    'npm view', 'sdk', 'check', 'reinstall',
    'Stopped: the check failed with the Agent SDK updated from 0.3.1 to 0.3.9: the update is the likely cause. Nothing was published; package.json and the lock file are as they were.',
    '3 tests failed',
  ]);
  assert.equal(git(clone, 'status', '--porcelain', '--untracked-files=all'), '');
  assert.equal(git(originDir, 'rev-parse', 'main'), head);
  // An update that does not take (npm left the lock file behind) stops it before the check.
  const stuck = recorder();
  stuck.steps.updateSdk = () => { stuck.calls.push('sdk'); throw new Error('The Agent SDK update to 0.3.9 did not take'); };
  await assert.rejects(runPublish({ channel: 'dev', dryRun: false }, clone, stuck.steps), /did not take/);
  assert.deepEqual(stuck.calls, ['npm view', 'sdk']);
});

test("the SDK update counts only when package.json and the lock file both say npm's newest (#540)", () => {
  const dir = fs.mkdtempSync(path.join(base, 'sdk-mismatch-'));
  const write = (range: string, locked: string) => {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [SDK]: range } }));
    fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify(cloneLock(locked)));
  };
  write('^0.3.9', '0.3.9');
  assert.equal(sdkMismatch(dir, '0.3.9'), null);
  write('^0.3.1', '0.3.9');
  assert.match(sdkMismatch(dir, '0.3.9')!, /package\.json asks for .* \^0\.3\.1, not \^0\.3\.9/);
  write('^0.3.9', '0.3.1');
  assert.match(sdkMismatch(dir, '0.3.9')!, /lock file has .* 0\.3\.1, not 0\.3\.9/);
});

test('a clean main publishes the next dev build to the dev tag; a dry run builds it and publishes nothing', async () => {
  const clone = cleanClone('clean');
  const dry = recorder();
  assert.equal(await runPublish({ channel: 'dev', dryRun: true }, clone, dry.steps), 0);
  assert.deepEqual(dry.calls, ['npm view', 'sdk', 'check', 'build 1.1.0']);
  const real = recorder();
  assert.equal(await runPublish({ channel: 'dev', dryRun: false }, clone, real.steps), 0);
  assert.deepEqual(real.calls, ['npm view', 'sdk', 'check', 'build 1.1.0', 'npm publish ledung-1.1.0.tgz --tag dev --access public']);
});

test("a public release from a clean main is refused without --confirm, with nothing checked, built or published, and goes to latest with it", async () => {
  const clone = cleanClone('public');
  const without = recorder();
  assert.equal(await runPublish({ channel: 'public', dryRun: false }, clone, without.steps), 1);
  assert.deepEqual(without.calls, ['npm view', "Refused: A public release is the owners' word (Martin or FFBuddha): run it again with --confirm 2.0.0 to publish v2 to everyone."]);
  const wrong = recorder();
  assert.equal(await runPublish({ channel: 'public', dryRun: false, confirm: '1.1.0' }, clone, wrong.steps), 1);
  assert.ok(!wrong.calls.some((c) => /^(npm publish|check|build)/.test(c)), wrong.calls.join(' | '));
  const confirmed = recorder();
  assert.equal(await runPublish({ channel: 'public', dryRun: false, confirm: '2.0.0' }, clone, confirmed.steps), 0);
  assert.deepEqual(confirmed.calls, ['npm view', 'sdk', 'check', 'build 2.0.0', 'npm publish ledung-2.0.0.tgz --tag latest --access public']);
});

test('a refused clone stops before npm is asked or anything is built: changes, an untracked file the package takes in, another branch, a main not pushed', async () => {
  const clone = cleanClone('refused');
  const tryIt = async () => {
    const r = recorder();
    assert.equal(await runPublish({ channel: 'dev', dryRun: false }, clone, r.steps), 1);
    assert.ok(!r.calls.some((c) => /^(npm|check|build)/.test(c)), r.calls.join(' | '));
    return r.calls.join(' | ');
  };

  fs.appendFileSync(path.join(clone, 'web', 'public', 'icon.svg'), ' ');
  assert.match(await tryIt(), /uncommitted changes/);
  git(clone, 'checkout', '-q', '--', '.');
  fs.appendFileSync(path.join(clone, 'docs', 'notes.md'), 'more\n');
  assert.match(await tryIt(), /uncommitted changes/);
  git(clone, 'checkout', '-q', '--', '.');

  // An untracked file where the page is built from would go into the package (code review of PR #13, minor 2).
  fs.writeFileSync(path.join(clone, 'web', 'public', 'scratch.html'), 'x');
  assert.match(await tryIt(), /uncommitted changes/);
  fs.rmSync(path.join(clone, 'web', 'public', 'scratch.html'));
  // One beside the config, which the package leaves out, does not stop it.
  fs.writeFileSync(path.join(clone, 'ledung.config.local.json.bak'), '{}');
  assert.equal(await runPublish({ channel: 'dev', dryRun: true }, clone, recorder().steps), 0);

  git(clone, 'checkout', '-q', '-b', 'feature');
  assert.match(await tryIt(), /branch feature, not main/);
  git(clone, 'checkout', '-q', 'main');

  fs.writeFileSync(path.join(clone, 'web', 'public', 'new.svg'), '<svg/>');
  git(clone, 'add', '-A');
  git(clone, 'commit', '-qm', 'not pushed');
  assert.match(await tryIt(), /main is not origin\/main/);
});

// The changelog per release (#417; Martin, 2026-11-19 14:20, Ledung question #613: "the publish step may push its
// changelog commit to main"): the waiting docs/changes files go under the version published, in the package and on main.
const show = (cwd: string, ref: string) => git(cwd, 'show', ref);

/** A clean clone with two waiting change files, committed and pushed as two merged PRs would leave them. */
function cloneWithChanges(name: string): string {
  const clone = cleanClone(name);
  fs.mkdirSync(path.join(clone, 'docs', 'changes'));
  fs.writeFileSync(path.join(clone, 'docs', 'changes', 'README.md'), '# guide\n');
  fs.writeFileSync(path.join(clone, 'docs', 'changes', '5.md'), '- Five. (#5)\n');
  fs.writeFileSync(path.join(clone, 'docs', 'changes', '7.md'), '- Seven. (#7)\n');
  git(clone, 'add', '-A');
  git(clone, 'commit', '-qm', 'two merged PRs');
  git(clone, 'push', '-q', 'origin', 'main');
  return clone;
}

test('a dev publish folds the waiting bullets under the new version before the build, and pushes that commit to main after npm has it', async () => {
  const clone = cloneWithChanges('fold');
  const r = recorder();
  let atBuild = '';
  r.steps.build = async (s, version) => { atBuild = fs.readFileSync(path.join(s, 'CHANGELOG-dev.md'), 'utf8'); return `ledung-${version}.tgz`; };
  assert.equal(await runPublish({ channel: 'dev', dryRun: false }, clone, r.steps), 0);
  // The package is built with the new section in it.
  assert.match(atBuild, /## v1\.1 — 2026-11-19 15:02 CET\n- Seven\. \(#7\)\n- Five\. \(#5\)\n/);
  // On origin's main: one commit after the merged PRs, with the section and without the change files (but the guide).
  const originDir = path.join(base, 'fold-origin.git');
  assert.equal(git(originDir, 'log', '-1', '--format=%s', 'main'), "Changelog for v1.1, published to npm's dev tag");
  assert.equal(show(originDir, 'main:CHANGELOG-dev.md'), atBuild.trim());
  assert.deepEqual(git(originDir, 'ls-tree', '--name-only', 'main', 'docs/changes/').split('\n'), ['docs/changes/README.md']);
  // The clone is clean and is origin/main again, so the next publish is not refused.
  assert.equal(git(clone, 'status', '--porcelain'), '');
  assert.equal(git(clone, 'rev-parse', 'HEAD'), git(clone, 'rev-parse', 'origin/main'));
});

test('a dry run shows the section and leaves the files and main as they were; a failed build or publish puts them back', async () => {
  const clone = cloneWithChanges('dry');
  const originDir = path.join(base, 'dry-origin.git');
  const head = git(clone, 'rev-parse', 'HEAD');
  const lines: string[] = [];
  const dry = recorder();
  dry.steps.log = (l) => { lines.push(l); };
  assert.equal(await runPublish({ channel: 'dev', dryRun: true }, clone, dry.steps), 0);
  assert.ok(lines.some((l) => l.includes('## v1.1 — 2026-11-19 15:02 CET\n- Seven. (#7)\n- Five. (#5)')), lines.join(' | '));
  assert.equal(git(clone, 'status', '--porcelain', '--untracked-files=all'), '');
  assert.equal(git(originDir, 'rev-parse', 'main'), head);

  for (const failing of ['build', 'publish'] as const) {
    const r = recorder();
    if (failing === 'build') r.steps.build = async () => { throw new Error('esbuild broke'); };
    else r.steps.publish = () => { throw new Error('npm said E403'); };
    await assert.rejects(runPublish({ channel: 'dev', dryRun: false }, clone, r.steps), failing === 'build' ? /esbuild broke/ : /E403/);
    assert.equal(git(clone, 'status', '--porcelain', '--untracked-files=all'), '', failing);
    assert.equal(git(originDir, 'rev-parse', 'main'), head, failing);
  }
});

test('a PR merged while the publish ran: the changelog commit goes on top of it; one that clashes leaves the commit in the clone and says what to do', async () => {
  const clone = cloneWithChanges('race');
  const originDir = path.join(base, 'race-origin.git');
  const other = path.join(base, 'race-other');
  git(base, 'clone', '-q', originDir, other);
  /** Another clone merges a PR while npm publishes. */
  const mergeDuring = (r: ReturnType<typeof recorder>, file: string, text: string) => {
    r.steps.publish = () => {
      git(other, 'pull', '-q', 'origin', 'main');
      fs.writeFileSync(path.join(other, file), text);
      git(other, 'add', '-A');
      git(other, 'commit', '-qm', `merged ${file}`);
      git(other, 'push', '-q', 'origin', 'main');
    };
  };

  const first = recorder();
  mergeDuring(first, 'docs/changes/9.md', '- Nine. (#9)\n');
  assert.equal(await runPublish({ channel: 'dev', dryRun: false }, clone, first.steps), 0);
  assert.deepEqual(git(originDir, 'log', '--format=%s', '-2', 'main').split('\n'), ["Changelog for v1.1, published to npm's dev tag", 'merged docs/changes/9.md']);
  // The bullet that merged during the publish is not in v1.1: it waits for the next one.
  assert.doesNotMatch(show(originDir, 'main:CHANGELOG-dev.md'), /Nine/);
  assert.equal(show(originDir, 'main:docs/changes/9.md'), '- Nine. (#9)');

  // This time the merged PR adds to a file the publish takes away: the push is refused and the rebase can't go on.
  const second = recorder();
  second.steps.npmView = () => ['1.0.0', '1.1.0'];
  mergeDuring(second, 'docs/changes/9.md', '- Nine. (#9)\n- Nine again. (#9)\n');
  assert.equal(await runPublish({ channel: 'dev', dryRun: false }, clone, second.steps), 1);
  const said = second.calls.join(' | ');
  assert.match(said, /Published v1\.2, but its changelog commit is not on origin\/main yet/);
  assert.match(said, /git pull --rebase origin main\) and push it; until then the next publish is refused/);
  assert.equal(git(clone, 'log', '-1', '--format=%s'), "Changelog for v1.2, published to npm's dev tag");
  assert.equal(git(clone, 'status', '--porcelain'), '', 'the rebase was given up, not left half done');
  assert.match(git(originDir, 'log', '-1', '--format=%s', 'main'), /merged docs\/changes\/9\.md/);
  const third = recorder();
  assert.equal(await runPublish({ channel: 'dev', dryRun: false }, clone, third.steps), 1);
  assert.match(third.calls.join(' | '), /main is not origin\/main/);
});

test('a public publish writes CHANGELOG.md with every dev build since the last public release and pushes it to main', async () => {
  const clone = cloneWithChanges('public-fold');
  fs.writeFileSync(path.join(clone, 'CHANGELOG.md'), '# Ledung changelog\n\n## Earlier, by date\n\n## 2026-11-19\n- Old. (#1)\n');
  git(clone, 'add', '-A');
  git(clone, 'commit', '-qm', 'changelog');
  git(clone, 'push', '-q', 'origin', 'main');
  assert.equal(await runPublish({ channel: 'dev', dryRun: false }, clone, recorder().steps), 0);
  fs.writeFileSync(path.join(clone, 'docs', 'changes', '8.md'), '- Eight. (#8)\n');
  git(clone, 'add', '-A');
  git(clone, 'commit', '-qm', 'merged 8');
  git(clone, 'push', '-q', 'origin', 'main');
  const pub = recorder();
  pub.steps.npmView = () => ['1.0.0', '1.1.0'];
  assert.equal(await runPublish({ channel: 'public', dryRun: false, confirm: '2.0.0' }, clone, pub.steps), 0);
  const originDir = path.join(base, 'public-fold-origin.git');
  assert.equal(show(originDir, 'main:CHANGELOG.md'), '# Ledung changelog\n\n## v2 — 2026-11-19 15:02 CET\n- Seven. (#7)\n- Five. (#5)\n- Eight. (#8)\n\n## Earlier, by date\n\n## 2026-11-19\n- Old. (#1)');
  assert.equal(git(originDir, 'log', '-1', '--format=%s', 'main'), "Changelog for v2, published to npm's latest tag");
});
