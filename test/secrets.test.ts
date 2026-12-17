// Locked secrets (issue #468): the names and tokens, the encrypted vault and the lifetimes, blanking, the
// runtime files a running session's commands read, and how the runners pass values (never on a command line).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  envName, expandSecrets, expandSecretsForShell, secretForClaude, secretNameProblem, SECRET_FILE_PATTERN, secretToken, suggestSecretName, tokenNames,
} from '../src/shared/secrets.ts';
import { Secrets } from '../src/secrets/secrets.ts';
import { dpapiGuard, fileGuard, Vault, type KeyGuard } from '../src/secrets/vault.ts';
import { cleanContainer, containerEnvFilePart, DockerSecretRuntime, exportLines, localRuntimeSessions, LocalSecretRuntime, localSecretsDir, oldLocalSecretsDir, shQuote } from '../src/secrets/runtime.ts';
import { runtimeDir } from '../src/platform/paths.ts';
import { cleanStaleRuntime, metaPlaceBook, SessionSecrets } from '../src/secrets/live.ts';
import { LocalRunner } from '../src/runners/local-runner.ts';
import { DockerRunner } from '../src/runners/docker-runner.ts';
import { startShell } from '../src/runners/shell-run.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { matchSensitive } from '../src/sessions/sensitive.ts';
import { FileError, readProjectFile } from '../src/sessions/files.ts';
import { removeTemp } from './temp.ts';

const tmp = (name = 'ledung-secrets-test-') => fs.mkdtempSync(path.join(os.tmpdir(), name));
const S1 = { sessionId: 's1', project: 'p' };
const S2 = { sessionId: 's2', project: 'p' };
const OTHER = { sessionId: 's3', project: 'q' };
const VALUE = 'hunter2-correct-horse';

/** A key guard in memory, counting its calls. */
function memoryGuard(): KeyGuard & { key: Buffer | null; loads: number } {
  const g = {
    kind: 'memory', key: null as Buffer | null, loads: 0,
    load: async () => { g.loads++; return g.key; },
    save: async (k: Buffer) => { g.key = Buffer.from(k); },
  };
  return g;
}

test('names: small letters, digits and -_. ; the variable is its capitals; names the shell, Claude Code or Ledung use are refused', () => {
  assert.equal(envName('npm-token'), 'NPM_TOKEN');
  assert.equal(envName('db.pass'), 'DB_PASS');
  assert.equal(secretNameProblem('password'), null);
  assert.match(secretNameProblem('Password')!, /small letters/);
  assert.match(secretNameProblem('1st')!, /starting with a letter/);
  assert.match(secretNameProblem('a b')!, /small letters/);
  for (const reserved of ['path', 'home', 'ledung-config', 'claude-code-oauth-token', 'anthropic-api-key', 'ld-preload', 'node-options', 'bash-env']) {
    assert.ok(secretNameProblem(reserved), reserved);
  }
});

test('a default name from what the value looks like, else the words before it, else "secret"; never one taken', () => {
  assert.equal(suggestSecretName('here: ', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'), 'github-token');
  assert.equal(suggestSecretName('', 'npm_abcdef'), 'npm-token');
  assert.equal(suggestSecretName('', 'sk-ant-api03-xyz'), 'api-key', "not anthropic-key: $ANTHROPIC_* is Claude Code's");
  assert.equal(suggestSecretName('my password is ', 'xyz'), 'password');
  assert.equal(suggestSecretName('the npm token: ', 'xyz'), 'npm-token');
  assert.equal(suggestSecretName('use the staging db passwd ', 'xyz'), 'db-password');
  assert.equal(suggestSecretName('the API key = ', 'xyz'), 'api-key');
  assert.equal(suggestSecretName('log in with ', 'xyz'), 'secret');
  assert.equal(suggestSecretName('my password is ', 'xyz', ['password', 'password-2']), 'password-3');
});

test('a token in a message becomes, for Claude, the name and its variable, never the value; unknown names stay as typed', () => {
  const text = `Deploy with ${secretToken('npm-token')} and ${secretToken('gone')}; again ${secretToken('npm-token')}.`;
  assert.deepEqual(tokenNames(text), ['npm-token', 'gone']);
  const out = expandSecrets(text, new Set(['npm-token']));
  assert.deepEqual(out.used, ['npm-token']);
  assert.equal(out.text, `Deploy with ${secretForClaude('npm-token')} and ${secretToken('gone')}; again ${secretForClaude('npm-token')}.`);
  assert.equal(secretForClaude('npm-token'), '🔑 secret "npm-token" (available as $NPM_TOKEN in your commands; never print it)');
  // In a "!" command the token is a reference to the variable in that shell.
  assert.equal(expandSecretsForShell(`curl -u ${secretToken('api')} x`, new Set(['api']), false), 'curl -u "$API" x');
  assert.equal(expandSecretsForShell(`echo ${secretToken('api')}`, new Set(['api']), true), 'echo $env:API');
});

test('the vault is encrypted: the file holds no value or name, opens again with the key, and one whose key is gone is never overwritten', async () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'secrets.enc');
    const guard = memoryGuard();
    const secrets = await Secrets.open(new Vault(file, guard));
    await secrets.add(S1, 'db-password', VALUE, 'kept');
    const raw = fs.readFileSync(file, 'utf8');
    assert.ok(!raw.includes(VALUE) && !raw.includes('db-password'), 'neither the value nor the name in the file');
    assert.ok(guard.key && guard.key.length === 32, 'a 256-bit key, kept by the guard');
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0, 'owner only');

    const again = await Secrets.open(new Vault(file, guard));
    assert.deepEqual(again.list(S1).map((s) => [s.name, s.lifetime]), [['db-password', 'kept']]);
    assert.deepEqual(again.values(S1), [{ env: 'DB_PASSWORD', value: VALUE }]);

    // A tampered file fails the GCM check rather than giving wrong values.
    const box = JSON.parse(raw);
    box.data = Buffer.from(Buffer.from(box.data, 'base64').map((b, i) => (i === 0 ? b ^ 1 : b))).toString('base64');
    fs.writeFileSync(file, JSON.stringify(box));
    assert.match((await Secrets.open(new Vault(file, guard))).problem!, /unavailable/);

    // The key is gone (another user, a wiped Keychain): unavailable, and the file stays as it was.
    fs.writeFileSync(file, raw);
    const lost = await Secrets.open(new Vault(file, memoryGuard()));
    assert.match(lost.problem!, /key .* is missing/);
    await assert.rejects(lost.add(S1, 'other', 'x'.repeat(8), 'session'), /unavailable/);
    assert.equal(fs.readFileSync(file, 'utf8'), raw);

    // The last one removed: the file goes.
    await again.remove(S1, again.list(S1)[0]!.id);
    assert.equal(fs.existsSync(file), false);
  } finally {
    removeTemp(dir);
  }
});

test('the owner-only key file keeps a key that reads back', async () => {
  const dir = tmp();
  try {
    const g = fileGuard(path.join(dir, 'secrets.key'));
    assert.equal(await g.load(), null);
    const key = crypto.randomBytes(32);
    await g.save(key);
    assert.ok((await g.load())!.equals(key));
  } finally {
    removeTemp(dir);
  }
});

test('on Windows the key is kept with DPAPI for this user: the file holds no key, and reads back', { skip: process.platform !== 'win32' }, async () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'secrets.key');
    const g = dpapiGuard(file);
    const key = crypto.randomBytes(32);
    await g.save(key);
    const kept = fs.readFileSync(file, 'utf8');
    assert.ok(!kept.includes(key.toString('hex')) && !kept.includes(key.toString('base64')));
    assert.ok((await g.load())!.equals(key));
  } finally {
    removeTemp(dir);
  }
});

test('lifetimes: once goes after its turn, this session when it is archived, kept and project stay until removed; a project secret reaches its other sessions only', async () => {
  const secrets = Secrets.memory();
  const changes: unknown[] = [];
  secrets.onChange = (c) => changes.push(c);
  const once = await secrets.add(S1, 'otp', '123456', 'once');
  await secrets.add(S1, 'session-pass', 'abcdefgh', 'session');
  await secrets.add(S1, 'kept-pass', 'ijklmnop', 'kept');
  await secrets.add(S1, 'deploy-key', 'qrstuvwx', 'project');
  assert.deepEqual(secrets.list(S1).map((s) => s.name), ['otp', 'session-pass', 'kept-pass', 'deploy-key']);
  assert.deepEqual(secrets.list(S2).map((s) => s.name), ['deploy-key'], 'another session of the project: only the project secret');
  assert.deepEqual(secrets.list(OTHER), [], 'another project: none');
  assert.deepEqual(changes.at(-1), { project: 'p' });
  assert.equal(once.reachesNow, false);
  await assert.rejects(secrets.add(S1, 'otp', 'x'.repeat(8), 'session'), /already has a secret/);
  await assert.rejects(secrets.add(S2, 'deploy_key', 'x'.repeat(8), 'session'), /\$DEPLOY_KEY/, 'one variable per name');
  await assert.rejects(secrets.add(S1, 'path', 'x', 'session'), /used by the shell/);
  await assert.rejects(secrets.add(S1, 'empty', '', 'session'), /no value/);

  // Once: not yet sent, a turn's end or the session's stop leaves it; sent during a turn, that turn's end leaves it
  // too, and the next turn's end takes it (the turn that answers the message).
  await secrets.turnEnded('s1', Date.now());
  await secrets.sessionStopped('s1');
  assert.ok(secrets.names(S1).has('otp'), 'still in the box: kept');
  await secrets.markSent('s1', ['otp'], 2000);
  await secrets.turnEnded('s1', 1000);
  assert.ok(secrets.names(S1).has('otp'), 'sent during the turn that ended');
  await secrets.turnEnded('s1', 3000);
  assert.ok(!secrets.names(S1).has('otp'), 'gone after the turn that answered it');
  await secrets.endSession('s1');
  assert.deepEqual(secrets.list(S1).map((s) => s.name), ['kept-pass', 'deploy-key']);
  // Renamed and made the session's again: the project's other sessions lose it.
  const deploy = secrets.list(S1).find((s) => s.name === 'deploy-key')!;
  await secrets.edit(S2, deploy.id, { name: 'ship-key', lifetime: 'kept' });
  assert.deepEqual(secrets.list(S2).map((s) => s.name), ['ship-key']);
  assert.deepEqual(secrets.list(S1).map((s) => s.name), ['kept-pass']);
  await secrets.dropProject('p');
  assert.deepEqual(secrets.list(S2), []);
  // At Ledung's start, the sent "once" secrets of sessions that are not running had their turn; unsent ones stay.
  await secrets.add(S1, 'otp', '654321', 'once');
  await secrets.add(S1, 'unsent', '111111', 'once');
  await secrets.markSent('s1', ['otp']);
  await secrets.dropOnceExcept(new Set(['s9']));
  assert.deepEqual(secrets.list(S1).map((s) => s.name), ['unsent']);
});

test('a project secret clashes with no session of the project; a failed vault write changes nothing; dangerous variables are refused', async () => {
  const secrets = Secrets.memory();
  await secrets.add(S2, 'db-password', 'one-value-1', 'session');
  await assert.rejects(secrets.add(S1, 'db-password', 'two-value-2', 'project'), /A session of this project already has/);
  const mine = await secrets.add(S1, 'db-password', 'two-value-2', 'session');
  await assert.rejects(secrets.edit(S1, mine.id, { lifetime: 'project' }), /A session of this project already has/);
  assert.deepEqual(secrets.values(S2), [{ env: 'DB_PASSWORD', value: 'one-value-1' }], "S2's own value stays its own");

  const dir = tmp();
  try {
    const failing: KeyGuard = { kind: 'failing', load: async () => null, save: async () => { throw new Error('DPAPI timed out'); } };
    const s = await Secrets.open(new Vault(path.join(dir, 'secrets.enc'), failing));
    await assert.rejects(s.add(S1, 'pw', 'never-stored-1', 'session'), /DPAPI timed out/);
    assert.deepEqual(s.list(S1), [], 'not half-added');
    assert.equal(s.blank('never-stored-1'), 'never-stored-1');
  } finally {
    removeTemp(dir);
  }
  for (const name of ['https-proxy', 'no-proxy', 'git-ssh-command', 'node-extra-ca-certs', 'node-tls-reject-unauthorized', 'pythonpath', 'java-tool-options', 'ssh-auth-sock', 'docker-host', 'kubeconfig', 'npm-config-registry', 'editor', 'xdg-config-home']) {
    assert.ok(secretNameProblem(name), name);
  }
  for (const name of ['npm-token', 'gh-token', 'db-password', 'api-key']) assert.equal(secretNameProblem(name), null, name);
});

test('blanking: the exact value becomes 🔑name in text and in JSON, a longer value first; values too short are left alone', async () => {
  const secrets = Secrets.memory();
  await secrets.add(S1, 'short', 'abc', 'session');
  await secrets.add(S1, 'pass', 'p"a\\ss', 'session');
  await secrets.add(S1, 'long', 'p"a\\ss-and-more', 'session');
  assert.equal(secrets.blank('x p"a\\ss-and-more y p"a\\ss abc'), 'x 🔑long y 🔑pass abc');
  assert.deepEqual(secrets.blankDeep({ out: 'got p"a\\ss here', inner: JSON.stringify({ x: 'p"a\\ss' }) }), { out: 'got 🔑pass here', inner: JSON.stringify({ x: '🔑pass' }) }, 'also JSON inside a string');
  assert.ok(secrets.holdsValue('…p"a\\ss…'));
  assert.ok(!secrets.holdsValue('nothing'));
});

test('blanking text still being written: a value is blanked, and an end that could start one is held back (code review round 3 of #575)', async () => {
  const secrets = Secrets.memory();
  await secrets.add(S1, 'pass', 'p"ass-word', 'session');
  await secrets.add(S1, 'short', 'abc', 'session');
  assert.equal(secrets.blankUnfinished('x p"ass-word y'), 'x 🔑pass y');
  assert.equal(secrets.blankUnfinished('x p"ass-wo'), 'x ', "a value's start");
  assert.equal(secrets.blankUnfinished('x p\\"as'), 'x ', 'its start as it reads in JSON');
  assert.equal(secrets.blankUnfinished('done.'), 'done.');
  assert.equal(secrets.blankUnfinished('ab'), 'ab', 'values too short to blank are not held back either');
});

test('blanking text still being written: a value that starts with another shows no part of either at any point (code review round 4 of #575)', async () => {
  const secrets = Secrets.memory();
  await secrets.add(S1, 'short', 'hunter2', 'session');
  await secrets.add(S1, 'long', 'hunter2-prod-xyz9', 'session');
  const reply = 'Your value is hunter2-prod-xyz9.';
  const allowed = (frame: string) => 'Your value is '.startsWith(frame) || frame === 'Your value is 🔑long' || frame === 'Your value is 🔑long.';
  for (let i = 0; i <= reply.length; i++) {
    const frame = secrets.blankUnfinished(reply.slice(0, i));
    assert.ok(allowed(frame), `after ${i} characters the page would show ${JSON.stringify(frame)}`);
  }
  assert.equal(secrets.blankUnfinished(reply), 'Your value is 🔑long.');
  assert.equal(secrets.blankUnfinished('Short hunter2 then'), 'Short 🔑short then', 'the shorter one alone is still blanked');
});

test('blanking text still being written: a complete value whose end looks like a start is never cut through (code review round 5 of #575)', async () => {
  const secrets = Secrets.memory();
  await secrets.add(S1, 'zebra', 'Zebra-9931-Z', 'session');
  await secrets.add(S1, 'alpha', 'alpha-secret-k', 'session');
  await secrets.add(S1, 'other', 'k9-other-value', 'session');
  for (const reply of ['Your value is Zebra-9931-Z and more', 'see alpha-secret-k9 and', 'see alpha-secret-k9-other-value.']) {
    for (let i = 0; i <= reply.length; i++) {
      const frame = secrets.blankUnfinished(reply.slice(0, i));
      for (const piece of ['Zebra-9931', 'alpha-secret', 'other-value']) assert.ok(!frame.includes(piece), `after ${i} characters of ${JSON.stringify(reply)} the page would show ${JSON.stringify(frame)}`);
    }
  }
  assert.equal(secrets.blankUnfinished('Your value is Zebra-9931-Z'), 'Your value is ', 'held back while it could still go on as Zebra-9931-Zebra…');
  assert.equal(secrets.blankUnfinished('Your value is Zebra-9931-Z and more'), 'Your value is 🔑zebra and more');
  assert.equal(secrets.blank('see alpha-secret-k9-other-value.'), 'see 🔑alpha🔑other.', 'two values that overlap leave no piece of either');
});

test('blanking text still being written: random values and replies never show 4 characters of a value in any frame (code review round 5 of #575)', async () => {
  // Values from a few characters (with a quote and a backslash, so the JSON form differs), built to share starts, to
  // end with another's start and to have the same first and last character. Replies glue them together, overlapping
  // where they can, between filler that has none of those characters, so any 4 of them left in a frame are a leak.
  const VALUE_CHARS = 'abk9Z-"\\';
  const FILLER_CHARS = 'GHJ LMN.,\n';
  let seed = 0;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(rand() * n);
  const pick = <T>(list: readonly T[]): T => list[int(list.length)] as T;
  const chars = (from: string, n: number) => Array.from({ length: n }, () => from[int(from.length)]).join('');
  const names = ['mm', 'mn', 'mo', 'mp', 'mq', 'mr', 'ms', 'mt'];
  for (let run = 0; run < 400; run++) {
    seed = run + 1;
    const values: string[] = [];
    for (let i = 0; i < 2 + int(5); i++) {
      const base = values.length ? pick(values) : '';
      const kind = int(5);
      let v: string;
      if (kind === 0 && base) v = base + chars(VALUE_CHARS, 1 + int(5)); // starts with another
      else if (kind === 1 && base) v = base.slice(-1 - int(Math.min(3, base.length))) + chars(VALUE_CHARS, 2 + int(5)); // starts with another's end
      else if (kind === 2) { const c = chars(VALUE_CHARS, 1); v = c + chars(VALUE_CHARS, 2 + int(6)) + c; } // same first and last
      else if (kind === 3) v = chars(VALUE_CHARS, 1 + int(3)); // too short to blank
      else v = chars(VALUE_CHARS, 4 + int(8));
      if (!values.includes(v)) values.push(v);
    }
    const secrets = Secrets.memory();
    for (const [i, v] of values.entries()) await secrets.add(S1, names[i] as string, v, 'session');
    const forms = (v: string) => [v, JSON.stringify(v).slice(1, -1)];
    const blanked = values.filter((v) => v.length >= 4);
    const pieces = new Set(blanked.flatMap(forms).flatMap((f) => Array.from({ length: f.length - 3 }, (_, i) => f.slice(i, i + 4))));
    const shortOnes = values.filter((v) => v.length < 4);

    let reply = chars(FILLER_CHARS, int(4));
    for (let part = 0; part < 3 + int(6); part++) {
      if (shortOnes.length && int(4) === 0) reply += ' ' + pick(shortOnes) + ' '; // as typed (its JSON form may be 4 long) and never glued to a value
      else if (blanked.length) {
        let run = pick(forms(pick(blanked)));
        for (let more = int(3); more > 0; more--) {
          const next = pick(forms(pick(blanked)));
          let overlap = Math.min(run.length, next.length) - 1;
          while (overlap > 0 && !run.endsWith(next.slice(0, overlap))) overlap--;
          run += next.slice(int(2) ? overlap : 0);
        }
        reply += run;
      }
      reply += chars(FILLER_CHARS, 1 + int(4));
    }

    for (let i = 0; i <= reply.length; i++) {
      const frame = secrets.blankUnfinished(reply.slice(0, i)).replace(/🔑[m-t]+/g, ' ');
      for (let j = 0; j + 4 <= frame.length; j++) {
        assert.ok(!pieces.has(frame.slice(j, j + 4)), `run ${run}, values ${JSON.stringify(values)}: after ${i} characters of ${JSON.stringify(reply)} the page would show ${JSON.stringify(frame)}`);
      }
    }
    const whole = secrets.blank(reply).replace(/🔑[m-t]+/g, ' ');
    for (let j = 0; j + 4 <= whole.length; j++) assert.ok(!pieces.has(whole.slice(j, j + 4)), `run ${run}: the finished ${JSON.stringify(reply)} shows ${JSON.stringify(whole)}`);
  }
});

test('blanking never touches the structure of what is stored: a value that is a number, a key or true changes only strings', async () => {
  const secrets = Secrets.memory();
  await secrets.add(S1, 'pin', '1234', 'session');
  await secrets.add(S1, 'word', 'true', 'session');
  await secrets.add(S1, 'key', 'text', 'session');
  const data = { seq: 51234, ok: true, text: 'pin 1234, true text', list: [1234, 'x1234'] };
  assert.deepEqual(secrets.blankDeep(data), { seq: 51234, ok: true, text: 'pin 🔑pin, 🔑word 🔑key', list: [1234, 'x🔑pin'] });
  const store = new Store(openDatabase(':memory:'));
  store.setBlanker({ text: (s) => secrets.blank(s), deep: (d) => secrets.blankDeep(d) });
  store.createSession({ id: 's1', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default', role: 'session' });
  const stored = store.addHostLine('s1', 1, Date.now(), { type: 'result', num_turns: 1234, usage: { input_tokens: 12345 } });
  assert.deepEqual(stored!.data, { type: 'result', num_turns: 1234, usage: { input_tokens: 12345 } });
  assert.ok(store.createPermission({ id: 'p1', sessionId: 's1', toolName: 'Bash', input: { text: 'true' }, title: null, reason: null }));
});

test('everything Ledung stores is blanked: tool output, messages, questions, answers, permissions, the inbox and held messages', async () => {
  const secrets = Secrets.memory();
  const store = new Store(openDatabase(':memory:'));
  store.setBlanker({ text: (s) => secrets.blank(s), deep: (d) => secrets.blankDeep(d) });
  store.createSession({ id: 's1', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default', role: 'session' });
  await secrets.add(S1, 'token', VALUE, 'session');
  const tool = store.addHostLine('s1', 1, Date.now(), { type: 'user', message: { content: [{ type: 'tool_result', content: `echo ${VALUE}` }] } });
  const said = store.addMessage('s1', 'sdk', { type: 'assistant', message: { content: [{ type: 'text', text: `It is ${VALUE}.` }] } });
  const q = store.createQuestion({ sessionId: 's1', question: `Use ${VALUE}?`, options: [VALUE, 'no'], addressedTo: 'user' });
  store.answerQuestion(q.id, `yes, ${VALUE}`, 'user');
  const p = store.createPermission({ id: 'p1', sessionId: 's1', toolName: 'Bash', input: { command: `login ${VALUE}` }, title: VALUE, reason: null });
  store.addInbox('s1', 'manager:m', `the key is ${VALUE}`);
  store.setHeldMessages('s1', [`held ${VALUE}`]);
  const all = JSON.stringify([tool, said, store.getQuestion(q.id), p, store.undeliveredInbox('s1'), store.heldMessages('s1'), store.listMessages('s1')]);
  assert.ok(!all.includes(VALUE), all);
  assert.ok(all.includes('🔑token'));
});

test('a session reading a runtime file of secrets asks the person, whatever the lists say; the file viewer never shows one', () => {
  const id = crypto.randomUUID();
  const local = path.join(localSecretsDir('/data'), `ledung-${id}.secrets`);
  assert.ok(SECRET_FILE_PATTERN.test(local));
  for (const [tool, input] of [['Bash', { command: `cat /tmp/ledung-${id}.secrets` }], ['Read', { file_path: local }], ['PowerShell', { command: `Get-Content ${local}` }], ['Grep', { pattern: 'x', path: path.dirname(local) }]] as const) {
    assert.match(matchSensitive(tool, input as Record<string, unknown>)?.rule ?? '', /locked secrets/, tool);
  }
  // Globbing past the names, or through the env file's variable, asks too (review of #468, finding 3).
  for (const command of ['cat /tmp/ledung-secrets-*/*.secrets', 'find "$TMPDIR" -name \'*.secrets\'', 'cat "$(dirname "$CLAUDE_ENV_FILE")"/*']) {
    assert.match(matchSensitive('Bash', { command })?.rule ?? '', /locked secrets/, command);
  }
  assert.equal(matchSensitive('Bash', { command: 'echo "$NPM_TOKEN" | wc -c' }), null, 'using the variable is not reading the file');
  // Even inside a project folder (a project under the temp folder), the viewer refuses it.
  const dir = tmp('ledung-secrets-0a1b2c3d-');
  try {
    fs.writeFileSync(path.join(dir, `ledung-${id}.secrets`), "export A='x'\n");
    assert.throws(() => readProjectFile(dir, `ledung-${id}.secrets`), FileError);
  } finally {
    removeTemp(dir);
  }
});

test("a local session's runtime files: the env file sources the values file, which the shell reads anew before each command; quoting survives any value", async () => {
  const dir = tmp();
  try {
    const rt = new LocalSecretRuntime(path.join(dir, 'rt'), 'f0e1d2c3-0000-4000-8000-000000000001', null);
    const tricky = `it's "quoted" $HOME \`x\` \\ and\nnewline`;
    rt.prepare(rt.envScript(['OLD']));
    await rt.write([{ env: 'TRICKY', value: tricky }]);
    assert.ok(!fs.readFileSync(rt.envFile, 'utf8').includes(tricky), 'the env file holds no value');
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'rt')).mode & 0o077, 0, 'a private folder');
    const envFile = rt.envFile.replace(/\\/g, '/');
    const runner = new LocalRunner({ name: 'p', runner: 'local', path: dir } as never);
    const read = async () => (await startShell(runner.shell(`. '${envFile}'; printf '%s|%s' "$TRICKY" "\${OLD-unset}"`, 'bash', { ...process.env, OLD: 'from-launch' } as Record<string, string>)).done);
    const r = await read();
    assert.equal(r.exitCode, 0, r.stderr);
    assert.equal(r.stdout, `${tricky}|unset`, 'the value exactly; a launch value since removed is unset');
    // A secret added mid-session: the same env file gives it to the next command.
    await rt.write([{ env: 'TRICKY', value: 'changed' }]);
    assert.equal((await read()).stdout, 'changed|unset');
    await rt.clear();
    assert.equal(fs.existsSync(rt.envFile), false);
  } finally {
    removeTemp(dir);
  }
});

test('a session: its launch writes the files and gives Claude Code the env file; changes follow; its end removes them and its "once" secrets', async () => {
  const dir = tmp();
  try {
    const secrets = Secrets.memory();
    const meta = new Map<string, string>();
    const book = metaPlaceBook({ get: (k) => meta.get(k) ?? null, set: (k, v) => void meta.set(k, v) });
    const id = 'a0b1c2d3-0000-4000-8000-000000000002';
    const rt = new LocalSecretRuntime(dir, id, null);
    const live = new SessionSecrets({ secrets, scope: { sessionId: id, project: 'p' }, runtime: rt, book });
    await secrets.add({ sessionId: id, project: 'p' }, 'npm-token', VALUE, 'session');
    await secrets.add({ sessionId: id, project: 'p' }, 'otp-at-launch', '24680', 'once');
    const launch = (await live.launch(null))!;
    assert.equal(launch.env.CLAUDE_ENV_FILE, rt.envFile);
    assert.equal(launch.env.NPM_TOKEN, VALUE, 'in the launch environment too (PowerShell, MCP servers)');
    assert.equal(launch.env.OTP_AT_LAUNCH, undefined, 'never a "once" one');
    assert.deepEqual(launch.secrets.names, ['NPM_TOKEN']);
    await secrets.remove({ sessionId: id, project: 'p' }, secrets.list({ sessionId: id, project: 'p' }).find((s) => s.name === 'otp-at-launch')!.id);
    assert.ok(!launch.secrets.script.includes(VALUE));
    assert.deepEqual(book.get(id), { kind: 'local', dir, names: ['NPM_TOKEN'] }, 'the names, never a value');
    assert.equal(live.list(true)[0]!.reachesNow, true);
    const valuesFile = path.join(dir, `ledung-${id}.secrets`);
    assert.ok(fs.readFileSync(valuesFile, 'utf8').includes('NPM_TOKEN'));

    await secrets.add({ sessionId: id, project: 'p' }, 'otp', '987654', 'once');
    await secrets.add({ sessionId: id, project: 'p' }, 'unsent', '135791', 'once');
    await live.refresh();
    assert.ok(fs.readFileSync(valuesFile, 'utf8').includes('export OTP='));
    const sent = live.forClaude(`use ${secretToken('otp')} and ${secretToken('npm-token')}, not ${VALUE}`);
    assert.equal(sent.text, `use ${secretForClaude('otp')} and ${secretForClaude('npm-token')}, not 🔑npm-token`);
    assert.deepEqual(sent.once, ['otp']);
    await live.sent(sent.once);

    // Reattached by a later Ledung: it still reaches the session, from the book.
    const again = new SessionSecrets({ secrets, scope: { sessionId: id, project: 'p' }, runtime: new LocalSecretRuntime(dir, id, null), book });
    again.attached();
    assert.equal(again.list(true)[0]!.reachesNow, true);

    await live.ended();
    assert.equal(fs.existsSync(valuesFile), false);
    assert.equal(fs.existsSync(rt.envFile), false);
    assert.equal(book.get(id), null);
    assert.deepEqual(secrets.list({ sessionId: id, project: 'p' }).map((s) => s.name), ['npm-token', 'unsent'], 'the sent "once" one went with the end, not the unsent one');
    // A session started before #468: no env file, so it gets them from its next start.
    const before = new SessionSecrets({ secrets, scope: { sessionId: id, project: 'p' }, runtime: rt, book });
    before.attached();
    assert.equal(before.list(true)[0]!.reachesNow, false);
  } finally {
    removeTemp(dir);
  }
});

/** A session launched with one secret, its files in `dir`, and a shell command that prints a variable as its commands see it. */
async function launchedSession(dir: string, id: string) {
  const secrets = Secrets.memory();
  const meta = new Map<string, string>();
  const book = metaPlaceBook({ get: (k) => meta.get(k) ?? null, set: (k, v) => void meta.set(k, v) });
  const scope = { sessionId: id, project: 'p' };
  await secrets.add(scope, 'npm-token', VALUE, 'session');
  const logs: string[] = [];
  const rt = new LocalSecretRuntime(dir, id, null);
  const live = new SessionSecrets({ secrets, scope, runtime: rt, book, log: (l) => logs.push(l) });
  const launch = (await live.launch(null))!;
  const runner = new LocalRunner({ name: 'p', runner: 'local', path: os.tmpdir() } as never);
  // As Claude Code runs a Bash command: the env file sourced first, the launch environment around it.
  const seen = async (name: string) => {
    const r = await startShell(runner.shell(`. ${shQuote(rt.envFile.replace(/\\/g, '/'))}; printf '%s' "\${${name}-unset}"`, 'bash', { ...process.env, ...launch.env } as Record<string, string>)).done;
    return r.stdout;
  };
  return { secrets, book, scope, rt, live, seen, logs };
}

test('issue #337: files removed from outside are written again before the next command, which sees the secret; a secret added meanwhile reaches it too', async () => {
  const dir = tmp();
  try {
    const id = 'b0b1c2d3-0000-4000-8000-000000000337';
    const { secrets, scope, rt, live, seen, logs } = await launchedSession(dir, id);
    assert.equal(await seen('NPM_TOKEN'), VALUE);
    assert.deepEqual(await live.check(), { problem: null, changed: false, repaired: false }, 'nothing to do while they are there');

    // The temp folder's clean-up, or anything else: both files gone, the folder too.
    fs.rmSync(dir, { recursive: true, force: true });
    assert.equal((await live.check()).repaired, true, 'the next command\'s check writes them again');
    assert.equal(await seen('NPM_TOKEN'), VALUE);
    assert.ok(logs.some((l) => l.includes('written again')));

    // Gone again, then a secret added: the change itself writes both, and the next command has it.
    fs.rmSync(dir, { recursive: true, force: true });
    await secrets.add(scope, 'npm-token-3', 'third-value-1234', 'session');
    await live.refresh();
    assert.equal(await seen('NPM_TOKEN_3'), 'third-value-1234');
    assert.ok(!fs.readFileSync(rt.envFile, 'utf8').includes(VALUE), 'the env file still holds no value');

    // A values file changed from outside is put back as it should be, too.
    fs.writeFileSync(path.join(dir, `ledung-${id}.secrets`), "export NPM_TOKEN='other'\n");
    assert.equal((await live.check()).repaired, true);
    assert.equal(await seen('NPM_TOKEN'), VALUE);
  } finally {
    removeTemp(dir);
  }
});

test('issue #337: files that can\'t be written are a problem the session says once, and its secrets are shown as not reaching it; it clears once they can', async () => {
  const dir = tmp();
  try {
    const id = 'c0b1c2d3-0000-4000-8000-000000000337';
    const { live } = await launchedSession(path.join(dir, 'rt'), id);
    // Its folder can't be made: a file stands where it should be.
    fs.rmSync(path.join(dir, 'rt'), { recursive: true, force: true });
    fs.writeFileSync(path.join(dir, 'rt'), 'not a folder');
    const first = await live.check();
    assert.match(first.problem ?? '', /can't reach its commands: restart the session/);
    assert.equal(first.changed, true);
    assert.equal((await live.check()).changed, false, 'said once, not at every command');
    assert.equal(live.list(true)[0]!.reachesNow, false, 'the page shows it doesn\'t reach the session');
    fs.rmSync(path.join(dir, 'rt'), { force: true });
    assert.deepEqual(await live.check(), { problem: null, changed: true, repaired: true });
    assert.equal(live.list(true)[0]!.reachesNow, true);
  } finally {
    removeTemp(dir);
  }
});

test('issue #337: a launch that can\'t write the files starts without them and says so, if the session has any', async () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'rt'), 'not a folder');
    const secrets = Secrets.memory();
    const book = metaPlaceBook({ get: () => null, set: () => {} });
    const id = 'd0b1c2d3-0000-4000-8000-000000000337';
    const none = new SessionSecrets({ secrets, scope: { sessionId: id, project: 'p' }, runtime: new LocalSecretRuntime(path.join(dir, 'rt'), id, null), book, log: () => {} });
    assert.equal(await none.launch(null), null);
    assert.equal(none.problem, null, 'nothing to tell a session with no secrets');
    await secrets.add({ sessionId: id, project: 'p' }, 'npm-token', VALUE, 'session');
    assert.equal(await none.launch(null), null);
    assert.match(none.problem ?? '', /restart the session/);
  } finally {
    removeTemp(dir);
  }
});

test('issue #337: a session reattached by a later Ledung keeps the folder its launch used, and its files are written again there as they were', async () => {
  const dir = tmp();
  try {
    const id = 'e0b1c2d3-0000-4000-8000-000000000337';
    const old = path.join(dir, 'old-temp');
    const { secrets, book, scope, rt } = await launchedSession(old, id);
    const script = fs.readFileSync(rt.envFile, 'utf8');
    // The new Ledung's own folder is elsewhere: the reattached session must still use the one its Claude Code sources.
    const runtime = new LocalSecretRuntime(path.join(dir, 'new-place'), id, null);
    const again = new SessionSecrets({ secrets, scope, runtime, book, log: () => {} });
    again.attached();
    assert.equal(runtime.folder, old);
    fs.rmSync(old, { recursive: true, force: true });
    assert.equal((await again.check()).repaired, true);
    assert.equal(fs.readFileSync(rt.envFile, 'utf8'), script, 'the env file exactly as its launch wrote it');
    assert.ok(fs.readFileSync(path.join(old, `ledung-${id}.secrets`), 'utf8').includes('NPM_TOKEN'));
    assert.equal(fs.existsSync(path.join(dir, 'new-place')), false);
  } finally {
    removeTemp(dir);
  }
});

test('issue #337: the local folder is out of the temp folder and the data folder, still one the sensitive rules know; a test copy\'s is beside its own data folder', () => {
  const inside = (p: string, d: string) => !path.relative(d, p).startsWith('..') && !path.isAbsolute(path.relative(d, p));
  // A throwaway Ledung (LEDUNG_DATA_DIR): next to its data folder, never in the real one's runtime folder.
  const data = path.join(os.homedir(), 'some-ledung-data');
  const dir = localSecretsDir(data);
  assert.ok(inside(dir, `${data}-runtime`), dir);
  assert.ok(!inside(dir, data), dir);
  assert.ok(!inside(dir, os.tmpdir()), dir);
  if (process.env.LOCALAPPDATA) assert.ok(!inside(dir, process.env.LOCALAPPDATA), dir);
  assert.notEqual(dir, localSecretsDir(path.join(os.homedir(), 'another-data')), 'a test copy has its own');
  // The usual data folder's: the platform's place, out of the temp folder and the data folder too.
  const usual = process.platform === 'win32' ? path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'Ledung')
    : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', 'Ledung')
      : path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share'), 'ledung');
  const real = localSecretsDir(usual);
  assert.ok(!inside(real, usual) && !inside(real, os.tmpdir()), real);
  assert.ok(!real.startsWith(`${usual}-runtime`), real);
  assert.ok(inside(oldLocalSecretsDir(data), os.tmpdir()));
  assert.ok(SECRET_FILE_PATTERN.test(path.join(dir, 'x')) && SECRET_FILE_PATTERN.test(path.join(real, 'x')));
});

test('issue #337 review: a reattached container session runs no docker exec before its commands, only when its secrets change; an older local one is left alone too', async () => {
  const secrets = Secrets.memory();
  const meta = new Map<string, string>();
  const book = metaPlaceBook({ get: (k) => meta.get(k) ?? null, set: (k, v) => void meta.set(k, v) });
  const id = 'c0ffee00-0000-4000-8000-000000000337';
  const scope = { sessionId: id, project: 'p' };
  await secrets.add(scope, 'npm-token', VALUE, 'session');
  book.set(id, { kind: 'docker', container: 'box', user: 'dev' });
  const calls: string[][] = [];
  let failing = 0;
  const rt = new DockerSecretRuntime({ container: 'box', user: 'dev' }, id, async (args) => {
    calls.push(args);
    if (failing > 0) {
      failing--;
      throw new Error('container is paused');
    }
  });
  const live = new SessionSecrets({ secrets, scope, runtime: rt, book, log: () => {} });
  live.attached();
  for (let i = 0; i < 3; i++) assert.deepEqual(await live.check(), { problem: null, changed: false, repaired: false });
  assert.equal(calls.length, 0, 'no docker exec per command');
  assert.equal(live.list(true)[0]!.reachesNow, true);
  await live.refresh();
  assert.equal(calls.length, 1, 'one when its secrets change');

  // Review round 2: a write that failed is tried again by the next command, and only a write that worked clears it.
  failing = 2;
  await live.refresh();
  assert.equal(calls.length, 2);
  assert.equal(live.list(true)[0]!.reachesNow, false, 'the failed write is shown');
  const retried = await live.check();
  assert.equal(calls.length, 3, 'the next command tries the write again');
  assert.equal(retried.changed, false);
  assert.match(retried.problem ?? '', /container is paused/, 'still failing: the problem stands');
  assert.deepEqual(await live.check(), { problem: null, changed: true, repaired: false }, 'cleared by a write that worked');
  assert.equal(calls.length, 4);
  assert.equal(live.list(true)[0]!.reachesNow, true);
  await live.check();
  assert.equal(calls.length, 4, 'and no docker exec per command again');

  // A local session launched by a Ledung from before #337 (no names recorded): its files are not touched per command.
  const dir = tmp();
  try {
    const old = 'a1de0000-0000-4000-8000-000000000337';
    const oldScope = { sessionId: old, project: 'p' };
    await secrets.add(oldScope, 'npm-token', VALUE, 'session');
    book.set(old, { kind: 'local', dir });
    const local = new SessionSecrets({ secrets, scope: oldScope, runtime: new LocalSecretRuntime(dir, old, null), book, log: () => {} });
    local.attached();
    await local.check();
    assert.deepEqual(fs.readdirSync(dir), [], 'nothing written before a command');
    await local.refresh();
    assert.deepEqual(fs.readdirSync(dir), [`ledung-${old}.secrets`], 'the values file when its secrets change');
  } finally {
    removeTemp(dir);
  }
});

test('issue #337 review: an env file something added to since launch is kept as it is; only a missing one is written again', async () => {
  const dir = tmp();
  try {
    const id = 'f1b1c2d3-0000-4000-8000-000000000337';
    const { rt, live, seen } = await launchedSession(dir, id);
    fs.appendFileSync(rt.envFile, 'export FROM_A_HOOK=kept\n');
    assert.equal((await live.check()).repaired, false);
    assert.equal(await seen('FROM_A_HOOK'), 'kept');
    assert.equal(await seen('NPM_TOKEN'), VALUE);
    fs.rmSync(rt.envFile);
    assert.equal((await live.check()).repaired, true);
    assert.equal(await seen('NPM_TOKEN'), VALUE);
  } finally {
    removeTemp(dir);
  }
});

test('issue #337 review: the usual runtime folder has no space of its own on any platform; a folder with spaces and quotes still works, every path quoted', async () => {
  // Below the home folder (or XDG_STATE_HOME / LOCALAPPDATA, which the person sets), nothing Ledung adds has a space:
  // macOS's Application Support would have put one in CLAUDE_ENV_FILE's path.
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    const usual = platform === 'win32' ? path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'Ledung')
      : platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', 'Ledung')
        : path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share'), 'ledung');
    const dir = runtimeDir(usual, platform);
    const root = platform === 'win32' ? (process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local')) : (process.env.XDG_STATE_HOME ?? os.homedir());
    const own = path.relative(root, dir);
    assert.ok(!own.startsWith('..') && !own.includes(' '), `${platform}: ${dir}`);
    assert.ok(!dir.includes('Application Support'), `${platform}: ${dir}`);
  }
  // A person's home may still have a space (as their temp folder did before): Ledung's scripts quote each path.
  const base = tmp();
  try {
    const id = 'f2b1c2d3-0000-4000-8000-000000000337';
    const { rt, seen } = await launchedSession(path.join(base, "with space's"), id);
    assert.ok(rt.envFile.includes(' '));
    assert.equal(await seen('NPM_TOKEN'), VALUE);
  } finally {
    removeTemp(base);
  }
});

test("at Ledung's start the runtime files of sessions no longer running go, the ones still running stay", async () => {
  const dir = tmp();
  try {
    const meta = new Map<string, string>();
    const book = metaPlaceBook({ get: (k) => meta.get(k) ?? null, set: (k, v) => void meta.set(k, v) });
    const dead = 'deadbeef-0000-4000-8000-000000000003';
    const alive = 'a11ce000-0000-4000-8000-000000000004';
    for (const id of [dead, alive]) {
      const rt = new LocalSecretRuntime(dir, id, null);
      rt.prepare(rt.envScript([]));
      await rt.write([{ env: 'A', value: 'x' }]);
      book.set(id, { kind: 'local', dir });
    }
    // One the book lost track of (a crash before it was recorded) goes too.
    fs.writeFileSync(path.join(dir, 'ledung-0dd00000-0000-4000-8000-000000000005.secrets'), "export A='x'\n");
    // And one left in the temp folder by a Ledung from before #337.
    const oldDir = path.join(dir, 'old');
    fs.mkdirSync(oldDir);
    fs.writeFileSync(path.join(oldDir, 'ledung-01d00000-0000-4000-8000-000000000006.env'), '# x\n');
    await cleanStaleRuntime({ book, live: new Set([alive]), localDir: dir, oldLocalDir: oldDir, containers: [], log: () => {} });
    assert.deepEqual([...localRuntimeSessions(dir).keys()], [alive]);
    assert.deepEqual([...localRuntimeSessions(oldDir).keys()], []);
    assert.ok(book.get(alive) && !book.get(dead));
  } finally {
    removeTemp(dir);
  }
});

test('a container session: values reach the container on stdin, never in docker\'s arguments; the launch passes them by name and writes the env file inside', async () => {
  const calls: { args: string[]; input: string | null }[] = [];
  const rt = new DockerSecretRuntime({ container: 'box', user: 'dev' }, 'c0ffee00-0000-4000-8000-000000000006', async (args, input) => void calls.push({ args, input }));
  await rt.write([{ env: 'NPM_TOKEN', value: VALUE }]);
  assert.equal(calls.length, 1);
  assert.ok(!calls[0]!.args.join(' ').includes(VALUE), 'not on the command line');
  assert.equal(calls[0]!.input, exportLines([{ env: 'NPM_TOKEN', value: VALUE }]));
  assert.deepEqual(calls[0]!.args.slice(0, 5), ['exec', '-i', '-u', 'dev', 'box']);
  assert.match(calls[0]!.args.at(-1)!, /umask 077; t=\$\(mktemp \/tmp\/ledung-XXXXXX\) \|\| exit 1; trap 'rm -f "\$t"' EXIT; cat > "\$t" && mv -f "\$t" '\/tmp\/ledung-c0ffee00-[^']+\.secrets'/);
  assert.match(rt.envScript([]), /\[ -O '\/tmp\/ledung-c0ffee00-[^']+\.secrets' \]/, 'only a file of the container user\'s own is sourced');

  const runner = new DockerRunner({ name: 'c', runner: 'docker', container: 'box', pathInContainer: '/work', user: 'dev' } as never, 'c0ffee00-0000-4000-8000-000000000006');
  const script = rt.envScript(['NPM_TOKEN']);
  const spec = runner.launchSpec({ command: 'claude', args: ['--x'], cwd: '/work', env: { ...process.env, NPM_TOKEN: VALUE, CLAUDE_ENV_FILE: rt.envFile } as Record<string, string>, signal: new AbortController().signal } as never,
    { names: ['NPM_TOKEN'], envFile: rt.envFile, script });
  const all = spec.args.join(' ');
  assert.ok(!all.includes(VALUE), 'the value is not in docker\'s arguments');
  assert.ok(spec.args.includes('NPM_TOKEN'), 'passed by name');
  assert.equal(spec.env.NPM_TOKEN, VALUE, 'docker reads it from its own environment');
  assert.ok(all.includes(containerEnvFilePart(rt.envFile, script)), 'the env file is written inside the container');
  // A "!" command in the container: the same.
  const bang = runner.shell('echo "$NPM_TOKEN"', 'bash', { NPM_TOKEN: VALUE }, ['NPM_TOKEN']);
  assert.ok(!bang.args.join(' ').includes(VALUE) && bang.args.includes('NPM_TOKEN'));

  // The clean-up lists and removes only other sessions' files, in one call each.
  const seen: string[][] = [];
  const removed = await cleanContainer({ container: 'box' }, new Set(['c0ffee00-0000-4000-8000-000000000006']), async (args) => {
    seen.push(args);
    return { stdout: '/tmp/ledung-c0ffee00-0000-4000-8000-000000000006.secrets\n/tmp/ledung-deadbeef-0000-4000-8000-000000000007.env\n' };
  });
  assert.equal(removed, 1);
  assert.match(seen[1]!.at(-1)!, /^rm -f '\/tmp\/ledung-deadbeef-[^']+\.env'$/);
});

test('a local session gets the env file and the values only through its environment, never its arguments', () => {
  const runner = new LocalRunner({ name: 'p', runner: 'local', path: os.tmpdir() } as never);
  const spec = runner.launchSpec({ command: 'claude', args: ['--x'], cwd: os.tmpdir(), env: { PATH: '/x', NPM_TOKEN: VALUE, CLAUDE_ENV_FILE: '/f.env', LEDUNG_CONFIG: 'real' } as Record<string, string>, signal: new AbortController().signal } as never);
  assert.ok(!spec.args.join(' ').includes(VALUE));
  assert.equal(spec.env.NPM_TOKEN, VALUE);
  assert.equal(spec.env.CLAUDE_ENV_FILE, '/f.env');
  assert.equal(spec.env.LEDUNG_CONFIG, undefined);
});

test('changes made together all land, even while the first write waits for the OS to keep the key', async () => {
  const dir = tmp();
  try {
    const guard = memoryGuard();
    const slow: KeyGuard = { kind: 'slow', load: async () => { await new Promise((r) => setTimeout(r, 50)); return guard.key; }, save: guard.save };
    const s = await Secrets.open(new Vault(path.join(dir, 'secrets.enc'), slow));
    await Promise.all([s.add(S1, 'first', 'value-one-1', 'session'), s.add(S1, 'second', 'value-two-2', 'session')]);
    assert.deepEqual(s.list(S1).map((x) => x.name), ['first', 'second']);
    const again = await Secrets.open(new Vault(path.join(dir, 'secrets.enc'), guard));
    assert.deepEqual(again.list(S1).map((x) => x.name), ['first', 'second'], 'both in the vault');
  } finally {
    removeTemp(dir);
  }
});

test("a project's own *.secrets file still shows in the viewer; only Ledung's runtime files are hidden", () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'prod.secrets'), 'not ours');
    assert.equal(readProjectFile(dir, 'prod.secrets').content, 'not ours');
  } finally {
    removeTemp(dir);
  }
});
