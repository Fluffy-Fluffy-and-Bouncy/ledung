// The npm publish from GitHub Actions (issue #75; Martin, 2026-12-08, Ledung question #2081: "a — Trusted publishing
// from GitHub Actions"): the workflow publishes with npm's trusted publishing, so no token, only by hand, and through
// the same scripts/publish.ts as a computer, so the dev build never reaches `latest` and a public release needs the
// version typed back. Nothing here runs the workflow or talks to npm; it reads the file the trusted publisher names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const workflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'publish.yml'), 'utf8');
/** The workflow without its comments: what GitHub runs. */
const code = workflow.split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, '')).join('\n');

/** Any way a token could reach npm: a repository secret, npm's token variables, or setup-node's token .npmrc. */
const TOKEN = /secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN|_authToken|registry-url/;
/** A trigger other than a person starting it by hand. */
const AUTOMATIC = /^\s{2}(push|pull_request|pull_request_target|schedule|release|workflow_run|repository_dispatch):/m;
/** An npm command that publishes or moves a tag itself, bypassing scripts/publish.ts. */
const DIRECT = /npm\s+(publish|dist-tag)\b/;

test('the publish workflow uses no npm token: npm trusts it through GitHub\'s OIDC token', () => {
  // The probe finds a token where there is one (the positive branch), so its silence on the workflow means something.
  assert.match('        env:\n          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}', TOKEN);
  assert.match("      - uses: actions/setup-node@x\n        with:\n          registry-url: 'https://registry.npmjs.org'", TOKEN);
  assert.doesNotMatch(code, TOKEN);
  // Trusted publishing needs the job's OIDC token, and the changelog push needs to write.
  assert.match(code, /^\s+id-token: write$/m);
  assert.match(code, /^\s+contents: write$/m);
  // Nothing is granted to the workflow as a whole.
  assert.match(code, /^permissions: \{\}$/m);
});

test('the publish only starts by hand, from main, one at a time', () => {
  assert.match('on:\n  push:\n    branches: [main]', AUTOMATIC);
  assert.match('on:\n  schedule:\n    - cron: x', AUTOMATIC);
  assert.doesNotMatch(code, AUTOMATIC);
  assert.match(code, /^on:\n\s{2}workflow_dispatch:$/m);
  assert.match(code, /REF: \$\{\{ github\.ref \}\}/);
  assert.match(code, /if \[ "\$REF" != refs\/heads\/main \]; then [^\n]*exit 1; fi/);
  assert.match(code, /^concurrency:\n\s+group: npm-publish\n\s+cancel-in-progress: false$/m);
});

test('the publish runs the same scripts/publish.ts as a computer, for the channel chosen, never npm publish itself', () => {
  assert.match('        run: npm publish ./dist/ledung-8.0.0.tgz --tag latest', DIRECT);
  assert.match('        run: npm dist-tag add ledung@8.1.0 latest', DIRECT);
  assert.doesNotMatch(code, DIRECT);
  assert.match(code, /npm run "publish:\$CHANNEL" -- "\$\{args\[@\]\}"/);
  // The channel is one of the two the script knows; package.json's scripts carry them.
  assert.match(code, /options: \[dev, public\]/);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string>; repository: { url: string } };
  assert.equal(pkg.scripts['publish:dev'], 'node scripts/publish.ts dev');
  assert.equal(pkg.scripts['publish:public'], 'node scripts/publish.ts public');
  // The version typed in reaches the script as --confirm, only for a public release; a dry run as --dry-run.
  assert.match(code, /if \[ "\$CHANNEL" = public \] && \[ -n "\$CONFIRM" \]; then args\+=\(--confirm "\$CONFIRM"\); fi/);
  assert.match(code, /if \[ "\$DRY_RUN" = true \]; then args\+=\(--dry-run\); fi/);
  // The inputs reach the shell through env, never pasted into a script, so a typed value can't run as a command:
  // every `${{ inputs.… }}` in the steps is a whole env value. The probe finds one pasted into a run block.
  const pasted = (text: string) => text.split('\n').filter((l) => /\$\{\{\s*inputs\./.test(l) && !/^\s+[A-Z_]+: \$\{\{ inputs\.\w+ \}\}$/.test(l));
  assert.deepEqual(pasted('        run: |\n          npm run publish:dev -- --confirm ${{ inputs.confirm }}'), ['          npm run publish:dev -- --confirm ${{ inputs.confirm }}']);
  assert.deepEqual(pasted('          CONFIRM: ${{ inputs.confirm }}'), []);
  const steps = code.slice(code.indexOf('    steps:'));
  assert.ok(steps.includes('${{ inputs.'), 'the steps read the inputs');
  assert.deepEqual(pasted(steps), []);
  // npm checks the package's repository against the repository the OIDC token names.
  assert.equal(pkg.repository.url, 'git+https://github.com/Fluffy-Fluffy-and-Bouncy/ledung.git');
});

test('a public release is started only by an owner, Martin or FFBuddha, and anyone else\'s run fails before anything runs', () => {
  // The one who started this run, re-runs included (github.actor would stay the first starter's).
  assert.match(code, /STARTER: \$\{\{ github\.triggering_actor \}\}/);
  assert.doesNotMatch(code, /github\.actor\b/);
  assert.match(code, /if \[ "\$CHANNEL" = public \] && \[ "\$STARTER" != Magto \] && \[ "\$STARTER" != FFBuddha \]; then\n[^\n]*\n\s+exit 1\n/);
  // The gate is the first step: nothing is checked out, installed or published before it.
  const steps = code.slice(code.indexOf('    steps:'));
  assert.ok(steps.indexOf('STARTER') < steps.indexOf('actions/checkout'));
  assert.ok(steps.indexOf('STARTER') < steps.indexOf('npm run "publish'));
});

/**
 * The GitHub environment the publish job runs in, or null (Fluffy-Fluffy-and-Bouncy/Project-Ledung#484): read from the
 * job's own keys only, between `  publish:` and its `    steps:`, so one on another job or inside a step doesn't count.
 * Both a bare name and the `name:` form GitHub takes are read.
 */
function publishEnvironment(text: string): string | null {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, ''));
  const start = lines.findIndex((l) => /^ {2}publish:$/.test(l));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && /^ {4}steps:$/.test(l));
  const job = lines.slice(start + 1, end < 0 ? undefined : end);
  const at = job.findIndex((l) => /^ {4}environment:/.test(l));
  if (at < 0) return null;
  const bare = /^ {4}environment:\s*['"]?([\w-]+)['"]?\s*$/.exec(job[at] ?? '');
  if (bare) return bare[1] ?? null;
  const named = /^ {6}name:\s*['"]?([\w-]+)['"]?\s*$/.exec(job[at + 1] ?? '');
  return named?.[1] ?? null;
}

test('the publish job runs in the npm-publish environment, so GitHub decides which branch and whose approval let it run', () => {
  // The probe reads an environment where there is one, both forms, and none where it sits on a step or is missing.
  const job = (key: string) => `jobs:\n  publish:\n    runs-on: macos-latest\n${key}    steps:\n      - run: x\n`;
  assert.equal(publishEnvironment(job('    environment: npm-publish\n')), 'npm-publish');
  assert.equal(publishEnvironment(job('    environment:\n      name: npm-publish\n')), 'npm-publish');
  assert.equal(publishEnvironment(job('')), null);
  assert.equal(publishEnvironment(`jobs:\n  publish:\n    runs-on: x\n    steps:\n      - run: x\n        environment: npm-publish\n`), null);
  // The name docs/development.md tells the owners to create and npm's trust entry names.
  assert.equal(publishEnvironment(workflow), 'npm-publish');
  const docs = fs.readFileSync(path.join(root, 'docs', 'development.md'), 'utf8');
  assert.match(docs, /--env npm-publish/);
});

test('the owners review changes to the workflows', () => {
  const owners = fs.readFileSync(path.join(root, '.github', 'CODEOWNERS'), 'utf8');
  const rule = owners.split(/\r?\n/).find((l) => /^\/\.github\/\s/.test(l));
  assert.ok(rule, 'a CODEOWNERS rule for /.github/');
  assert.deepEqual(rule.split(/\s+/).slice(1).sort(), ['@FFBuddha', '@Magto']);
});

/**
 * Why a failed gate would not stop the publish (test review of PR #741): any key on the job or on a step up to and
 * including the publish that lets a failure pass or skips a step (`continue-on-error`, or an `if:`, such as
 * `inputs.channel == 'dev'` on the gate or `always()` on the publish). Empty when the gate holds.
 */
function gateBypasses(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, ''));
  const at = lines.findIndex((l) => /^ {4}steps:$/.test(l));
  const job = lines.slice(lines.findIndex((l) => /^ {2}publish:$/.test(l)), at);
  const out = job.filter((l) => /^ {4}(continue-on-error|if):/.test(l)).map((l) => `job: ${l.trim()}`);
  // The steps, each from its `      - ` line to the next.
  const steps: string[][] = [];
  for (const l of lines.slice(at + 1)) {
    if (/^ {6}- /.test(l)) steps.push([l]);
    else if (/^ {0,5}\S/.test(l)) break;
    else steps.at(-1)?.push(l);
  }
  const publish = steps.findIndex((s) => s.some((l) => /npm run "publish:/.test(l)));
  if (publish < 0) return ['no publish step'];
  const gate = steps.findIndex((s) => s.some((l) => /STARTER/.test(l)));
  if (gate < 0 || gate > publish) out.push('no gate step before the publish');
  steps.slice(0, publish + 1).forEach((s, i) => {
    for (const l of s) if (/^ {6}(- )?(continue-on-error|if):/.test(l) || /^ {8}(continue-on-error|if):/.test(l)) out.push(`step ${i + 1}: ${l.trim()}`);
  });
  return out;
}

test('nothing on the job or the steps up to the publish lets it run past a failed gate', () => {
  assert.deepEqual(gateBypasses(workflow), []);
  // The positive branch: each one-line weakening the test review found is caught.
  const gateLine = '      - name: Who and where may publish\n';
  const publishLine = '      - name: Publish\n';
  assert.ok(workflow.includes(gateLine) && workflow.includes(publishLine));
  const weakened = {
    'continue-on-error on the gate': workflow.replace(gateLine, `${gateLine}        continue-on-error: true\n`),
    'the gate only for dev': workflow.replace(gateLine, `${gateLine}        if: inputs.channel == 'dev'\n`),
    'the publish after a failure': workflow.replace(publishLine, `${publishLine}        if: always()\n`),
    'continue-on-error on the job': workflow.replace('    timeout-minutes: 30\n', '    timeout-minutes: 30\n    continue-on-error: true\n'),
    'the gate step gone': workflow.replace(/ {6}- name: Who and where may publish\n[\s\S]*?(?= {6}- uses: actions\/checkout)/, ''),
  };
  for (const [what, text] of Object.entries(weakened)) {
    assert.notEqual(text, workflow, what);
    assert.notDeepEqual(gateBypasses(text), [], what);
  }
});
