// Issue #701: a failing `docker inspect` says whether the container is missing or Docker isn't answering, and a hung
// Docker refuses the start after the timeout instead of hanging it. A Node script stands in for docker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectContainer, inspectFailure } from '../src/runners/docker-runner.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-docker-inspect-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
/** A stand-in `docker`: a Node script file running `body` (a file, as `node -e … inspect` starts Node's debugger). */
function fake(body: string): string[] {
  const file = path.join(dir, `docker-${++n}.js`);
  fs.writeFileSync(file, body);
  return [process.execPath, file];
}

test('a container that does not exist is reported as not found', async () => {
  const docker = fake(`process.stderr.write('Error: No such object: box\\n'); process.exit(1)`);
  await assert.rejects(inspectContainer('box', ['-f', '{{.State.Running}}'], { docker }), /^Error: The container "box" was not found\. Is the dev container started\?$/);
  assert.match(inspectFailure('box', { stderr: 'Error response from daemon: No such container: box' }), /was not found/);
});

test('a failing Docker is reported as not answering, with its own first error line', async () => {
  const docker = fake(`process.stderr.write('\\nrequest returned 500 Internal Server Error for API route and version http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.47/containers/box/json\\nmore\\n'); process.exit(1)`);
  await assert.rejects(inspectContainer('box', [], { docker }), (e: Error) => {
    assert.match(e.message, /^Docker isn't answering: request returned 500 Internal Server Error for API route/);
    assert.match(e.message, /\. Restart Docker Desktop, then try again\.$/);
    assert.doesNotMatch(e.message, /not found|more/);
    return true;
  });
  // The engine's pipe missing, and docker itself missing (no stderr: its own message is used).
  assert.match(inspectFailure('box', { stderr: 'error during connect: open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.' }), /^Docker isn't answering: error during connect: open/);
  assert.equal(inspectFailure('box', { message: 'spawn docker ENOENT' }), "Docker isn't answering: spawn docker ENOENT. Restart Docker Desktop, then try again.");
  // A long line is trimmed.
  assert.equal(inspectFailure('box', { stderr: 'x'.repeat(1000) }), `Docker isn't answering: ${'x'.repeat(199)}… Restart Docker Desktop, then try again.`);
  // Docker's own closing full stop isn't doubled.
  assert.equal(inspectFailure('box', { stderr: 'The system cannot find the file specified.\n' }), "Docker isn't answering: The system cannot find the file specified. Restart Docker Desktop, then try again.");
});

test('a hung Docker is stopped at the timeout and reported as not answering', async () => {
  const docker = fake('setTimeout(() => {}, 60000)');
  const started = Date.now();
  await assert.rejects(inspectContainer('box', [], { docker, timeoutMs: 500 }), /^Error: Docker isn't answering: no answer within 1 s\. Restart Docker Desktop, then try again\.$/);
  assert.ok(Date.now() - started < 10000);
});

test('a running container answers', async () => {
  assert.equal(await inspectContainer('box', ['-f', '{{.State.Running}}'], { docker: fake(`console.log(process.argv.slice(2).join(' '))`) }), 'inspect -f {{.State.Running}} box');
});
