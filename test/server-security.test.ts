// The page and API must refuse anyone but Simon's own browser (issue #4).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { parseConfig } from '../src/config.ts';
import { LedungServer } from '../src/server/server.ts';
import { DesktopBrowser } from '../src/browser/desktop.ts';
import { securityHeaders } from '../src/server/security.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import type { ClaudeProgramInfo } from '../src/shared/protocol.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { FakeBackend, FakeBoard } from '../src/board/fake.ts';
import type { RepoDirectory } from '../src/board/repos.ts';
import { BoardError } from '../src/board/types.ts';
import { Updater } from '../src/update/updater.ts';
import { CHATS, HELPER } from '../src/shared/protocol.ts';
import { readSteps } from '../src/shared/setup-steps.ts';
import { FakePasskey } from './fake-passkey.ts';
import { RelayAdmin } from '../src/remote/admin.ts';
import { RemoteLink } from '../src/remote/link.ts';
import { iconFiles, Shortcuts } from '../src/platform/shortcuts.ts';
import { Tray, TraySwitch } from '../src/platform/tray.ts';
import { appDir } from '../src/platform/paths.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { freePort } from './free-port.ts';
import { stopRunning } from '../src/platform/background.ts';
import { WAIT_MS } from './limits.ts';
import { Secrets } from '../src/secrets/secrets.ts';
import { runCappedBytes } from '../src/sessions/git-read.ts';
import { SUGGESTIONS } from '../src/shared/sensitive-suggestions.ts';
import { containerFailure } from '../src/sessions/container-files.ts';
import { ChatImages, MAX_CHAT_IMAGE_BYTES } from '../src/sessions/chat-images.ts';

// A port the system says is free right now; a random pick could hit a running Ledung's port.
const PORT = await freePort();
const TOKEN = 'a'.repeat(64);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const COOKIE = `ledung_auth=${TOKEN}`;
/** A project's video (issue #520): an MP4 is a box of type "ftyp" at bytes 4–8, then any bytes; ASCII here, so a body read as text compares exactly. */
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from(`ftypisom${'abcdefghijklmnopqrstuvwxyz'.repeat(4)}`, 'latin1')]);
/** A project's audio file (issue #569): "RIFF", a size, "WAVE", then any bytes; ASCII but the size, so a body compares exactly. */
const WAV = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.from([0x60, 0, 0, 0]), Buffer.from(`WAVE${'abcdefghijklmnopqrstuvwxyz'.repeat(3)}`, 'latin1')]);
// The name a relay delivers requests for (issue #160, docs/steps/relay.md step 3); the cases above use 127.0.0.1.
const PUBLIC = 'ledung.example.test';
const PUBLIC_ORIGIN = `https://${PUBLIC}`;
// Moves the server's clock for pairing codes, passkey challenges and unlocks (the 30-minute unlock).
let clockShift = 0;
let server: LedungServer;
let webRoot: string;
// This run's own temp folder, holding projectRoot and the files "outside the project" next to it, so two runs at once never share
// them and one run's cleanup can't delete another's (issue #137).
let runRoot: string;
let projectRoot: string;
// The board cache (board attachments) and the manager, for the board attachment route.
let boardCache: string;
let chatImagesDir: string;
let sessions: SessionManager;
const questionAbout: Record<string, number> = {};
let refusalQuestion = 0;
/** Ledung's question about a manager's call away mode held (issue #262). */
let heldQuestion = 0;
/** Ledung's question about a manager's settings change, asked instead of its prompt (issue #308). */
let promptQuestion = 0;
let allowedRule = 0;
let alwaysQuestion = 0;
let keepQuestion = 0;
/** Ledung's question to confirm a proposed order, and a manager's question carrying an order's exact command (#105). */
let confirmQuestion = 0;
let orderCommandQuestion = 0;
let orderCommandsQuestion = 0;
let managerQuestion = 0;
let managerRequest = 0;
let paneStore: Store;
let paneManager: SessionManager;
/** The commands "Open a terminal for me" was given (#550). */
const openedTerminals: string[] = [];
/** The folders Settings' Open folder was asked to show (issue #414); nothing is opened for real. */
const openedFolders: string[] = [];
/** When set, Open folder fails with these words (issue #83). */
let openFolderFails: string | null = null;
/** Times the server was asked to open the desktop app (#409). */
let desktopOpens = 0;
let relayDir: string;
// Settings → Shortcuts (issue #415): made in a folder inside .test/, never on the real Desktop or Applications.
let shortcutDir: string;
let shortcuts: Shortcuts;
let traySwitch: TraySwitch;
// A repo directory that records what the page asks it to create (the picker's one GitHub write).
const created: string[] = [];
const directory: RepoDirectory = {
  choices: async () => ({ repos: [{ repo: 'me/a', private: true }, { repo: 'org/board', private: false }], truncated: false, fetchedAt: 0 }),
  owners: async () => [{ login: 'me', kind: 'user' }, { login: 'acme', kind: 'org' }],
  create: async (owner, name) => {
    if (name === 'taken') throw new BoardError('access', `${owner}/taken already exists.`);
    created.push(`${owner}/${name}`);
    return { repo: `${owner}/${name}`, private: true };
  },
};

before(async () => {
  webRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-web-'));
  fs.writeFileSync(path.join(webRoot, 'index.html'), '<!doctype html><title>Ledung</title>');
  const store = new Store(openDatabase(':memory:'));
  runRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-security-'));
  projectRoot = fs.mkdtempSync(path.join(runRoot, 'ledung-proj-'));
  fs.writeFileSync(path.join(projectRoot, 'a.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]));
  fs.writeFileSync(path.join(projectRoot, 'a.svg'), '<svg/>');
  fs.writeFileSync(path.join(path.dirname(projectRoot), 'ledung-secret.png'), 'x');
  // Video (issue #520): an MP4 is a box of type "ftyp" at bytes 4–8, then any bytes; ASCII ones, so a body read as text compares exactly.
  fs.writeFileSync(path.join(projectRoot, 'clip.mp4'), MP4);
  fs.writeFileSync(path.join(projectRoot, 'fake.mp4'), 'not a video at all, but long enough');
  fs.writeFileSync(path.join(path.dirname(projectRoot), 'ledung-secret.mp4'), MP4);
  // A WebM starts with Matroska's EBML header (RFC 8794 §8.1); a link inside the project to the MP4 beside it.
  fs.writeFileSync(path.join(projectRoot, 'clip.webm'), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]));
  try {
    fs.symlinkSync(path.join(path.dirname(projectRoot), 'ledung-secret.mp4'), path.join(projectRoot, 'out.mp4'));
  } catch {
    // A file link needs admin rights on Windows; the video test then says its link step did not run.
  }
  // Audio (issue #569): a WAV is a RIFF chunk of form "WAVE" (its form at bytes 8–12), then any bytes; an MP3 may start
  // with an ID3 tag. ASCII again, and the same files beside the project and through a link.
  fs.writeFileSync(path.join(projectRoot, 'beep.wav'), WAV);
  fs.writeFileSync(path.join(projectRoot, 'song.mp3'), Buffer.from(`ID3\u0004${'abcdefghijklmnop'.repeat(2)}`, 'latin1'));
  fs.writeFileSync(path.join(projectRoot, 'fake.wav'), 'not a sound at all, but long enough');
  fs.writeFileSync(path.join(path.dirname(projectRoot), 'ledung-secret.wav'), WAV);
  try {
    fs.symlinkSync(path.join(path.dirname(projectRoot), 'ledung-secret.wav'), path.join(projectRoot, 'out.wav'));
  } catch {
    // As out.mp4: the audio test then says its link step did not run.
  }
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ port: PORT, projects: [{ name: 'p', runner: 'local', path: projectRoot }], board: { repo: 'org/board' }, browseRoots: [os.homedir(), os.tmpdir()] }) /* the temp folder is outside the home on macOS and Linux (#233) */, store, () => {}));
  // Images sent with messages (issue #128), in a temp folder, never the real data folder.
  chatImagesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-chat-images-'));
  manager.attachChatImages(new ChatImages(chatImagesDir));
  boardCache = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-board-cache-'));
  manager.attachBoards(() => new FakeBackend(new FakeBoard(), 'me'), directory, boardCache);
  sessions = manager;
  store.createSession({ id: 's1', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default', role: 'session' });
  // A sensitive request and an ordinary one, no longer live, and a question about each (#104): a request
  // that gets past the page check then fails in the manager, with nothing started or decided.
  for (const [id, sensitive] of [['perm-sensitive', 'command matches /deploy/'], ['perm-plain', null]] as const) {
    store.createPermission({ id, sessionId: 's1', toolName: 'Bash', input: { command: 'x' }, title: null, reason: null, sensitive });
    const q = store.createQuestion({ sessionId: 's1', question: 'allow?', options: null, addressedTo: 'user', aboutRequest: id });
    store.withdrawQuestion(q.id, 'test');
    questionAbout[id] = q.id;
  }
  // A call the auto mode classifier refused, and Ledung's question about it, no longer open (issue #104).
  const rq = store.createQuestion({ sessionId: 's1', question: 'refused', options: ['Allow once', 'Deny'], addressedTo: 'user', details: { refusal: { toolName: 'Bash', input: { command: 'x' }, reason: 'r', toolUseId: 't' } } });
  store.withdrawQuestion(rq.id, 'test');
  refusalQuestion = rq.id;
  // A manager's call away mode held, asked the same way (issue #262), no longer open.
  const hq = store.createQuestion({ sessionId: 's1', question: 'held', options: ['Allow once', 'Allow always, though sensitive', 'Deny'], addressedTo: 'user', details: { refusal: { toolName: 'Bash', input: { command: 'gh pr merge 5 -R o/r --merge' }, reason: 'held for Simon: failing checks: ci', toolUseId: 't3', held: 'away', always: 'sensitive', sensitiveRule: 'gh pr merge' } } });
  store.withdrawQuestion(hq.id, 'test');
  heldQuestion = hq.id;
  // A manager's settings change asked the same way instead of its prompt (issue #308), no longer open.
  const pq = store.createQuestion({ sessionId: 's1', question: 'asked', options: ['Allow once', 'Deny'], addressedTo: 'user', details: { refusal: { toolName: 'mcp__ledung__set_project_settings', input: { project: 'p', managerGrant: 'anything' }, reason: 'a change to "p" that loosens what reaches you: manager grant none → "anything"', toolUseId: 't4', held: 'prompt' } } });
  store.withdrawQuestion(pq.id, 'test');
  promptQuestion = pq.id;
  // A tracker tool of project p waiting for its signature's field (issue #513 part 3), for the choice's route.
  store.noteTrackerTool('p', 'mcp__tracker__create_comment', 'tracker: create_comment', ['body', 'issueId']);
  // An Allow always rule of project p (issue #225), for the removal route.
  allowedRule = store.addAllowedCall({ project: 'p', toolName: 'Bash', command: 'npm run publish:dev', sensitive: false, allowedBy: 'Simon', questionId: rq.id }).id;
  // An open refused-call question that offers Allow always, for the answer route (issue #225).
  alwaysQuestion = store.createQuestion({ sessionId: 's1', question: 'refused', options: ['Allow once', 'Allow always', 'Deny'], addressedTo: 'user', details: { refusal: { toolName: 'Bash', input: { command: 'gh pr comment 5 --body hi' }, reason: 'r', toolUseId: 't2', always: 'plain' } } }).id;
  // An order's keep-it question at the end of away, no longer open (issue #105): Keep puts the order back in force.
  const kq = store.createQuestion({ sessionId: 's1', question: 'keep?', options: ['Keep it', 'Drop it'], addressedTo: 'user', details: { order: { orderId: 1 } } });
  store.withdrawQuestion(kq.id, 'test');
  keepQuestion = kq.id;
  // A proposed order's confirm question, and an ask_user question carrying an order's exact command (Ledung question
  // #1290 "a"): either answer puts an order in force.
  const cq = store.createQuestion({ sessionId: 's1', question: 'confirm?', options: ['Confirm order', 'Cancel order'], addressedTo: 'user', details: { order: { orderId: 2, confirm: true } } });
  store.withdrawQuestion(cq.id, 'test');
  confirmQuestion = cq.id;
  const oq = store.createQuestion({ sessionId: 's1', question: 'deploy?', options: ['Yes', 'No'], addressedTo: 'user', details: { orderCommand: { command: 'scripts/deploy.sh', match: 'exact', confirm: 'Yes' } } });
  store.withdrawQuestion(oq.id, 'test');
  orderCommandQuestion = oq.id;
  // Several commands on one question (issue #815).
  const os815 = store.createQuestion({ sessionId: 's1', question: 'tonight?', options: ['No', 'Confirm order'], addressedTo: 'user', details: { orderCommands: { confirm: 'Confirm order', list: [{ command: 'scripts/deploy.sh', match: 'exact', until: 'once' }] } } });
  store.withdrawQuestion(os815.id, 'test');
  orderCommandsQuestion = os815.id;
  // A manager and a question it asked, no longer open (#104 review, finding F1).
  store.createSession({ id: 'm1', project: 'p', runner: 'local', title: 'lead', parentId: null, permissionMode: 'default', role: 'manager' });
  const mq = store.createQuestion({ sessionId: 'm1', question: 'merge #1?', options: null, addressedTo: 'user' });
  store.withdrawQuestion(mq.id, 'test');
  managerQuestion = mq.id;
  // An open request it asked (issue #502): its draft is read with the cookie, written from the open page.
  managerRequest = store.createQuestion({
    sessionId: 'm1', question: 'two things', options: null, addressedTo: 'user',
    details: { title: 'Two things', decisions: [{ key: 'a', title: 'A?', options: [{ key: 'a', text: 'Yes' }, { key: 'b', text: 'No' }] }, { key: 'b', title: 'B?', options: [{ key: 'a', text: 'Yes' }, { key: 'b', text: 'No' }] }] },
  }).id;
  // A session with its own folder inside the project (start_session's cwd, decision of 2026-10-14).
  fs.mkdirSync(path.join(projectRoot, 'wt'));
  fs.writeFileSync(path.join(projectRoot, 'wt', 'b.png'), fs.readFileSync(path.join(projectRoot, 'a.png')));
  fs.writeFileSync(path.join(projectRoot, 'wt', 'notes.md'), '# in wt');
  store.createSession({ id: 's2', project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default', role: 'session', workDir: path.join(projectRoot, 'wt') });
  // A worker under m1 that moved itself into a worktree with EnterWorktree, as workers do (the Files pane, issue #225).
  const fixX = path.join(projectRoot, '.claude', 'worktrees', 'fix-x');
  fs.mkdirSync(path.join(fixX, 'src'), { recursive: true });
  fs.writeFileSync(path.join(fixX, 'src', 'mine.ts'), 'export const mine = 1;\n');
  store.createSession({ id: 'w1', project: 'p', runner: 'local', title: 'fix-x', parentId: 'm1', permissionMode: 'default', role: 'session' });
  // The Ledung Helper's conversation (docs/steps/ledung-helper.md): what reaches it is guarded as a manager's.
  store.createSession({ id: 'h1', project: HELPER, runner: 'local', title: 'Ledung Helper', parentId: null, permissionMode: 'default', role: 'session' });
  store.addMessage('w1', 'sdk', { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'toolu_w1', name: 'EnterWorktree', input: { name: 'fix-x' } }] } });
  store.addMessage('w1', 'sdk', { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_w1', content: `Created worktree at ${fixX} on branch worktree-fix-x.` }] } });
  paneStore = store;
  paneManager = manager;
  // An updater for a Ledung that is not a release: a request that gets past the guard is refused, and nothing runs (#100).
  const updater = new Updater({ appDir: projectRoot, dataDir: projectRoot, configPath: path.join(projectRoot, 'config.json'), onRestart: () => { throw new Error('must not restart'); } });
  // Settings → Relay and Join (issue #237), with their files in a temp folder; nothing may reach a relay or Cloudflare.
  relayDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-relay-admin-'));
  const offline = (async (url: string | URL | Request) => { throw new Error(`must not reach ${String(url)}`); }) as typeof fetch;
  const relayAdmin = new RelayAdmin({ dir: relayDir, onComputers: () => {}, fetch: offline, log: () => {} });
  fs.mkdirSync(path.join(appDir(), '.test'), { recursive: true });
  shortcutDir = fs.mkdtempSync(path.join(appDir(), '.test', 'shortcuts-security-'));
  shortcuts = new Shortcuts({
    launch: { node: process.execPath, script: path.join(shortcutDir, 'launcher.mjs') }, iconDir: shortcutDir, icons: iconFiles(appDir()), platform: 'darwin',
    meta: { get: (k) => store.getMeta(k), set: (k, v) => store.setMeta(k, v) }, folders: async () => ({ applications: path.join(shortcutDir, 'Applications') }),
  });
  // The tray icon's switch (issue #347), with a helper that starts nothing.
  const fakeHelper = () => Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true, unref: () => {} }) as unknown as ChildProcess;
  traySwitch = new TraySwitch({
    tray: new Tray({ kind: 'windows', address: '127.0.0.1', iconFile: 'icon.png', canRestart: false, counts: () => ({ working: 0, waiting: 0 }), onOpen: () => {}, onRestart: () => {}, onExit: () => {}, log: () => {}, spawn: fakeHelper }),
    meta: { get: (k) => store.getMeta(k), set: (k, v) => store.setMeta(k, v) }, configured: () => undefined, ownDataDir: true,
  });
  server = new LedungServer({ port: PORT, token: TOKEN, store, manager, webRoot, updater, publicName: PUBLIC, relayAdmin, shortcuts, tray: traySwitch, now: () => Date.now() + clockShift,
    // "Open in the Ledung app" (#409): a made app, counted instead of opened.
    canOpenDesktopApp: () => true, openDesktopApp: async () => { desktopOpens++; return null; }, openFolder: async (f) => {
    openedFolders.push(f);
    if (openFolderFails) throw new Error(openFolderFails);
  }, openTerminal: async (command) => { openedTerminals.push(command); return { name: 'Test terminal' }; } });
  server.attachRemote(new RemoteLink({ server, dir: relayDir, configured: { relay: 'wss://relay.example.test', name: 'pc', publicName: PUBLIC, secret: 's', tls: 'optional' }, fetch: offline, log: () => {} }));
  await server.listen();
});

after(async () => {
  await server.close();
  removeTemp(webRoot);
  removeTemp(relayDir);
  removeTemp(shortcutDir);
  removeTemp(runRoot);
  removeTemp(chatImagesDir);
});

function request(opts: { method?: string; path: string; headers?: Record<string, string>; body?: string | Buffer }) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: PORT, method: opts.method ?? 'GET', path: opts.path, headers: { host: `127.0.0.1:${PORT}`, ...opts.headers } },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end(opts.body);
  });
}

/** Project p as Ledung has it now. Its sensitive lists go with every settings change, as the page sends them: one left
 * out empties them, which needs the open page (issue #107). */
const projectP = async () => (JSON.parse((await request({ path: '/api/projects', headers: { cookie: COOKIE } })).body) as Record<string, unknown>[]).find((p) => p.name === 'p')!;
const pSensitive = async () => ({ sensitive: (await projectP()).sensitive });

test('refuses requests that name another host (DNS rebinding)', async () => {
  const res = await request({ path: '/api/state', headers: { host: 'evil.example:80', cookie: COOKIE } });
  assert.equal(res.status, 403);
});

test('refuses the API without the sign-in cookie', async () => {
  assert.equal((await request({ path: '/api/state' })).status, 401);
  assert.equal((await request({ path: '/api/state', headers: { cookie: 'ledung_auth=' + 'b'.repeat(64) } })).status, 401);
});

test('the page itself needs sign-in', async () => {
  assert.equal((await request({ path: '/' })).status, 401);
  assert.equal((await request({ path: '/', headers: { cookie: COOKIE } })).status, 200);
});

test('a wrong sign-in link sets no cookie; the right one does', async () => {
  const wrong = await request({ path: '/login?token=' + 'b'.repeat(64) });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.headers['set-cookie'], undefined);
  const right = await request({ path: `/login?token=${TOKEN}` });
  assert.equal(right.status, 302);
  // A sign-in of its own, never the install token (Project-Ledung#476).
  const set = String(right.headers['set-cookie']);
  assert.match(set, /^ledung_auth=[0-9a-f]{64}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=31536000$/);
  assert.ok(!set.includes(TOKEN), 'the install token never goes out in a cookie');
  const cookie = set.split(';')[0]!;
  assert.equal((await request({ path: '/api/state', headers: { cookie } })).status, 200, 'the sign-in cookie signs in');
  // Each sign-in link opened gives a different sign-in.
  const again = String((await request({ path: `/login?token=${TOKEN}` })).headers['set-cookie']).split(';')[0]!;
  assert.notEqual(again, cookie);
  assert.equal((await request({ path: '/api/state', headers: { cookie: again } })).status, 200);
});

test('reads work with the cookie', async () => {
  const res = await request({ path: '/api/state', headers: { cookie: COOKIE } });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).type, 'hello');
});

test('changes need Ledung\'s own origin, even with the cookie', async () => {
  const body = JSON.stringify({ behavior: 'allow' });
  const headers = { cookie: COOKIE, 'content-type': 'application/json' };
  assert.equal((await request({ method: 'POST', path: '/api/permissions/x', headers, body })).status, 403);
  assert.equal((await request({ method: 'POST', path: '/api/permissions/x', headers: { ...headers, origin: 'https://evil.example' }, body })).status, 403);
  // Right origin: passes the guard, then fails because the request does not exist.
  const ok = await request({ method: 'POST', path: '/api/permissions/x', headers: { ...headers, origin: ORIGIN }, body });
  assert.equal(ok.status, 400);
  assert.match(JSON.parse(ok.body).error, /No such permission request/);
});

test("archiving and Start a new manager (#810) need the sign-in and Ledung's own origin, like every change", async () => {
  for (const route of ['archive', 'unarchive', 'new-manager']) {
    const p = `/api/sessions/x/${route}`;
    assert.equal((await request({ method: 'POST', path: p, body: '{}' })).status, 401);
    assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE }, body: '{}' })).status, 403);
    assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' }, body: '{}' })).status, 403);
    const ok = await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: ORIGIN }, body: '{}' });
    assert.equal(ok.status, 400);
    assert.match(JSON.parse(ok.body).error, /No such session/);
  }
});

test("the sign-in banner's Check again needs the sign-in and Ledung's own origin, like every change (issue #333)", async () => {
  const p = '/api/signin-check';
  // Check again asks about the computer's own login: an answer of the test's own, never the real login (#347).
  sessions.checkSignInWith = async () => ({ state: 'in', method: 'claude.ai', detail: null, checkedAt: 0 });
  assert.equal((await request({ method: 'POST', path: p, body: '{}' })).status, 401);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE }, body: '{}' })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' }, body: '{}' })).status, 403);
  const ok = await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: ORIGIN }, body: '{}' });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.body).type, 'accounts');
});

test("the Codex account's Add, Remove and Check sign-in need the sign-in and Ledung's own origin, like every change (#580)", async () => {
  for (const p of ['/api/codex-account', '/api/codex-signin-check', '/api/codex-account-remove']) {
    assert.equal((await request({ method: 'POST', path: p, body: '{}' })).status, 401, p);
    assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE }, body: '{}' })).status, 403, p);
    assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' }, body: '{}' })).status, 403, p);
  }
  // The cookie and the origin are not enough: only the open page (its live key, #104), as for Claude accounts' changes.
  assert.equal((await request({ method: 'POST', path: '/api/codex-account', headers: { cookie: COOKIE, origin: ORIGIN }, body: '{}' })).status, 403);
  // Refused: nothing was made. Then, from the open page, each is done.
  assert.equal(JSON.parse((await request({ method: 'GET', path: '/api/codex', headers: { cookie: COOKIE } })).body).account, null);
  const page = await livePage();
  try {
    const headers = { cookie: COOKIE, origin: ORIGIN, 'x-ledung-page': page.key };
    const added = await request({ method: 'POST', path: '/api/codex-account', headers, body: '{}' });
    assert.equal(added.status, 200);
    assert.ok(JSON.parse(added.body).account?.folder);
    const removed = await request({ method: 'POST', path: '/api/codex-account-remove', headers, body: '{}' });
    assert.equal(removed.status, 200);
    assert.equal(JSON.parse(removed.body).account, null);
  } finally {
    page.close();
  }
});

test("Run claude update needs the sign-in, Ledung's own host and origin, like every change (#540)", async () => {
  const p = '/api/claude-update';
  // A fake Claude Code that is behind, and a fake update: the real `claude update` never runs in a test.
  const ran: string[] = [];
  const before = sessions.chooseClaudeWith;
  const beforeRun = sessions.runClaudeUpdateWith;
  const program = { kind: 'installed' as const, path: '/fake/claude', version: '2.1.300' };
  sessions.chooseClaudeWith = async (setting) => ({ setting, required: '2.1.334', bundled: null, installed: program, program, problem: null, warning: 'behind', canUpdate: true, looked: [] });
  sessions.runClaudeUpdateWith = async (path) => { ran.push(path); return { ok: true, output: '' }; };
  try {
    assert.equal((await request({ method: 'POST', path: p, body: '{}' })).status, 401);
    assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE }, body: '{}' })).status, 403);
    assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' }, body: '{}' })).status, 403);
    assert.equal((await request({ method: 'POST', path: p, headers: { host: 'evil.example:80', cookie: COOKIE, origin: 'http://evil.example:80' }, body: '{}' })).status, 403, 'another host');
    assert.deepEqual(ran, [], 'nothing ran for a refused request');
    const ok = await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: ORIGIN }, body: '{}' });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).update.state, 'running');
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(ran, ['/fake/claude']);
  } finally {
    sessions.chooseClaudeWith = before;
    sessions.runClaudeUpdateWith = beforeRun;
  }
});

test("project name colours need the sign-in and Ledung's own origin, like every change (issue #83)", async () => {
  const p = '/api/projects/p/colours';
  const body = JSON.stringify({ manager: 'teal', sessions: 'same' });
  assert.equal((await request({ method: 'POST', path: p, body })).status, 401);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE }, body })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' }, body })).status, 403);
  // Only palette colours: a value that could carry CSS is refused.
  const bad = await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ manager: 'red;}body{display:none' }) });
  assert.equal(bad.status, 400);
  const ok = await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' }, body });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body).colours, { manager: 'teal', sessions: 'same' });
});

test("choosing a tracker tool's signature field needs the sign-in and Ledung's own origin, like every change (issue #513)", async () => {
  const p = '/api/projects/p/tracker-field';
  const body = JSON.stringify({ tool: 'mcp__tracker__create_comment', field: 'body' });
  const tool = async () => (JSON.parse((await request({ path: '/api/projects', headers: { cookie: COOKIE } })).body) as { name: string; trackerTools?: { answered: boolean; field?: string | null }[] }[])
    .find((x) => x.name === 'p')!.trackerTools![0]!;
  assert.equal((await tool()).answered, false, 'listed with the project, still to be chosen');
  assert.equal((await request({ method: 'POST', path: p, body })).status, 401);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE }, body })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' }, body })).status, 403);
  assert.equal((await tool()).answered, false, 'unchanged by the refused requests');
  // Only a field its calls had, or None.
  const bad = await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ tool: 'mcp__tracker__create_comment', field: 'title' }) });
  assert.equal(bad.status, 400);
  const ok = await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' }, body });
  assert.equal(ok.status, 200);
  assert.deepEqual(await tool(), { tool: 'mcp__tracker__create_comment', label: 'tracker: create_comment', fields: ['body', 'issueId'], answered: true, field: 'body' });
});

test('the Outbox needs the sign-in and this host, and is read only: no change goes through it (issue #513 part 4)', async () => {
  const store = (sessions as unknown as { store: Store }).store;
  store.addTrackerPost({ project: 'p', sessionId: 's1', run: null, server: 'tracker', tool: 'mcp__tracker__create_comment', target: 'T-1', url: 'https://tracker.example/T-1', signed: true, bodyHash: null, ok: true, listed: true });
  assert.equal((await request({ path: '/api/outbox' })).status, 401, 'no cookie');
  assert.equal((await request({ path: '/api/outbox', headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403, 'another host');
  assert.equal((await request({ method: 'POST', path: '/api/outbox', headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' }, body: '{}' })).status, 404, 'no change route');
  const ok = await request({ path: '/api/outbox', headers: { cookie: COOKIE } });
  assert.equal(ok.status, 200);
  const view = JSON.parse(ok.body) as { entries: { kind: string; label: string; url: string | null; sessionTitle: string | null }[] };
  assert.deepEqual(view.entries.map((e) => [e.kind, e.label, e.url, e.sessionTitle]), [['tracker', 'T-1 · create_comment', 'https://tracker.example/T-1', 't']]);
});

test("removing an Allow always rule needs the sign-in and Ledung's own origin, like every change (issue #225)", async () => {
  const p = '/api/projects/p/allowed-remove';
  const body = JSON.stringify({ id: allowedRule });
  const listed = async () => (JSON.parse((await request({ path: '/api/projects', headers: { cookie: COOKIE } })).body) as { name: string; allowedCalls?: { id: number }[] }[])
    .find((x) => x.name === 'p')!.allowedCalls!.map((c) => c.id);
  assert.deepEqual(await listed(), [allowedRule], "the rule is listed with the project's settings");
  assert.equal((await request({ method: 'POST', path: p, body })).status, 401);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE }, body })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' }, body })).status, 403);
  assert.deepEqual(await listed(), [allowedRule], 'still there after the refused requests');
  const ok = await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' }, body });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body).allowedCalls, []);
  assert.deepEqual(await listed(), []);
  // Gone already: the person's mistake, said in words.
  const again = await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' }, body });
  assert.equal(again.status, 400);
});

test("the chats' name colour needs the sign-in and Ledung's own origin, like a project's (issue #222)", async () => {
  const p = '/api/chats-colour';
  const body = JSON.stringify({ colour: 'pink' });
  assert.equal((await request({ method: 'POST', path: p, body })).status, 401);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE }, body })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' }, body })).status, 403);
  // Only palette colours: a value that could carry CSS is refused.
  const bad = await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ colour: 'red;}body{display:none' }) });
  assert.equal(bad.status, 400);
  const ok = await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' }, body });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.body).colour, 'pink');
  assert.equal(JSON.parse((await request({ path: '/api/chats', headers: { cookie: COOKIE } })).body).colour, 'pink', "returned in the chats' settings");
  const none = await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ colour: null }) });
  assert.equal(JSON.parse(none.body).colour, null);
});

test("the model for chats needs the sign-in and Ledung's own origin (issue #868)", async () => {
  const p = '/api/chats-model';
  const body = JSON.stringify({ model: 'opus' });
  const signedIn = { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' };
  const now = async () => JSON.parse((await request({ path: '/api/chats', headers: { cookie: COOKIE } })).body).model;
  assert.equal((await request({ method: 'POST', path: p, body })).status, 401);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE }, body })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' }, body })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: signedIn, body: JSON.stringify({ model: '--settings x' }) })).status, 400);
  assert.equal(await now(), null, 'none of them changed it');
  assert.equal((await request({ method: 'POST', path: p, headers: signedIn, body })).status, 200);
  assert.equal(await now(), 'opus', "returned in the chats' settings");
  assert.equal((await request({ method: 'POST', path: p, headers: signedIn, body: JSON.stringify({ model: null }) })).status, 200);
  assert.equal(await now(), null);
});

test("renaming a session needs the sign-in and Ledung's own origin, like every change (issue #223)", async () => {
  const p = '/api/sessions/s2/rename';
  const body = JSON.stringify({ title: 'Renamed' });
  assert.equal((await request({ method: 'POST', path: p, body })).status, 401);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE }, body })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' }, body })).status, 403);
  const empty = await change(p, { title: ' ' });
  assert.equal(empty.status, 400);
  assert.match(errorOf(empty), /cannot be empty/);
  const ok = await change(p, { title: 'Renamed' });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.body).title, 'Renamed');
  assert.equal((await change(p, { title: 't' })).status, 200, 'its name put back for the other tests');
});

test("the sidebar menu's Change model needs the sign-in and Ledung's own origin, and takes only the offered models", async () => {
  const p = '/api/sessions/s2/model';
  const body = JSON.stringify({ model: 'opus' });
  assert.equal((await request({ method: 'POST', path: p, body })).status, 401);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE }, body })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' }, body })).status, 403);
  assert.equal((await change(p, {})).status, 400, 'no model named is no choice, not a reset');
  assert.equal((await change(p, { model: 'claude-anything' })).status, 400);
  const ok = await change(p, { model: 'opus' });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.body).requestedModel, 'opus');
  assert.equal(JSON.parse((await change(p, { model: null })).body).requestedModel, null, "the project's default again, for the other tests");
});

test("the sidebar order needs the sign-in and Ledung's own origin, like every change (issue #88)", async () => {
  for (const [p, body] of [['/api/projects-order', { names: ['p'] }], ['/api/sessions-order', { ids: ['s1'] }]] as const) {
    const json = JSON.stringify(body);
    assert.equal((await request({ method: 'POST', path: p, body: json })).status, 401);
    assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE }, body: json })).status, 403);
    assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' }, body: json })).status, 403);
    const ok = await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' }, body: json });
    assert.equal(ok.status, 200);
  }
  // Not a way to reach another project's sessions: an id that isn't one is refused.
  const bad = await request({ method: 'POST', path: '/api/sessions-order', headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['../x'] }) });
  assert.equal(bad.status, 400);
});

test('responses forbid embedding in other pages', async () => {
  const res = await request({ path: '/api/state', headers: { cookie: COOKIE } });
  assert.equal(res.headers['x-frame-options'], 'DENY');
  assert.match(String(res.headers['content-security-policy']), /frame-ancestors 'none'/);
});

test("pictures load only from this page, plus the board's picture host when a board is set up", async () => {
  assert.match(securityHeaders(4317)['Content-Security-Policy']!, /img-src 'self' data:(;|$)/);
  // This test server has boards attached, so a people list may show pictures from GitHub and nowhere else.
  const res = await request({ path: '/api/state', headers: { cookie: COOKIE } });
  assert.match(String(res.headers['content-security-policy']), /img-src 'self' data: https:\/\/avatars\.githubusercontent\.com;/);
});

test('project images need the sign-in and this host, and are served as PNG or JPEG only', async () => {
  const url = '/api/sessions/s1/image?path=a.png';
  assert.equal((await request({ path: url })).status, 401);
  assert.equal((await request({ path: url, headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403);
  const ok = await request({ path: url, headers: { cookie: COOKIE } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['content-type'], 'image/png');
  assert.equal(ok.headers['x-content-type-options'], 'nosniff');
  for (const bad of ['a.svg', '../ledung-secret.png', encodeURIComponent('..\ledung-secret.png'), 'missing.png']) {
    const res = await request({ path: `/api/sessions/s1/image?path=${bad}`, headers: { cookie: COOKIE } });
    assert.equal(res.status, 400, bad);
    assert.match(res.headers['content-type'] ?? '', /json/);
  }
  assert.equal((await request({ path: '/api/sessions/nope/image?path=a.png', headers: { cookie: COOKIE } })).status, 400);
});

test('project video (issue #520): the sign-in, this host and the own page, then streamed whole or by Range, video files only', async (t) => {
  const url = '/api/sessions/s1/video?path=clip.mp4';
  const size = MP4.length;
  assert.equal((await request({ path: url })).status, 401, 'no cookie');
  assert.equal((await request({ path: url, headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403, 'another host');
  assert.equal((await request({ path: url, headers: { cookie: COOKIE, 'sec-fetch-site': 'cross-site' } })).status, 403, 'from another site');

  const whole = await request({ path: url, headers: { cookie: COOKIE, 'sec-fetch-site': 'same-origin' } });
  assert.equal(whole.status, 200);
  assert.equal(whole.headers['content-type'], 'video/mp4');
  assert.equal(whole.headers['accept-ranges'], 'bytes');
  assert.equal(whole.headers['content-length'], String(size));
  assert.equal(whole.headers['x-content-type-options'], 'nosniff');
  assert.equal(whole.body, MP4.toString('latin1'));

  // A player's first ask, Safari's probe, a seek with an end, and the last bytes: each a 206 with just those bytes.
  for (const [range, start, end] of [['bytes=0-', 0, size - 1], ['bytes=0-1', 0, 1], ['bytes=12-15', 12, 15], ['bytes=40-', 40, size - 1], ['bytes=-10', size - 10, size - 1]] as const) {
    const part = await request({ path: url, headers: { cookie: COOKIE, range } });
    assert.equal(part.status, 206, range);
    assert.equal(part.headers['content-range'], `bytes ${start}-${end}/${size}`, range);
    assert.equal(part.headers['content-length'], String(end - start + 1), range);
    assert.equal(part.body, MP4.subarray(start, end + 1).toString('latin1'), range);
  }
  const past = await request({ path: url, headers: { cookie: COOKIE, range: `bytes=${size}-` } });
  assert.equal(past.status, 416);
  assert.equal(past.headers['content-range'], `bytes */${size}`);
  assert.equal(past.body, '');
  // A Range still needs the sign-in.
  assert.equal((await request({ path: url, headers: { range: 'bytes=0-' } })).status, 401, 'a Range without the cookie');

  // Each kind with its own type (Martin, question #1192: every format Chromium plays).
  const webm = await request({ path: '/api/sessions/s1/video?path=clip.webm', headers: { cookie: COOKIE, range: 'bytes=0-' } });
  assert.equal(webm.status, 206);
  assert.equal(webm.headers['content-type'], 'video/webm');
  // For a player that failed (issue #734): the same file as a download, as a question's evidence gives it; played, not.
  assert.equal(whole.headers['content-disposition'], undefined, 'played, not downloaded');
  const download = await request({ path: `${url}&download=1`, headers: { cookie: COOKIE } });
  assert.equal(download.status, 200);
  assert.equal(download.headers['content-disposition'], `attachment; filename="clip.mp4"; filename*=UTF-8''clip.mp4`);
  assert.equal((await request({ path: `${url}&download=1` })).status, 401, 'a download still needs the sign-in');

  // Outside the folder (beside it, climbed to, absolute, through a link inside), not a video, not really one, missing:
  // refused with the reason, no bytes.
  const linked = fs.existsSync(path.join(projectRoot, 'out.mp4'));
  if (!linked) t.diagnostic('this machine does not allow file links; the link step did not run');
  for (const bad of ['../ledung-secret.mp4', encodeURIComponent('../ledung-secret.mp4'), encodeURIComponent(path.join(path.dirname(projectRoot), 'ledung-secret.mp4')), ...(linked ? ['out.mp4'] : []), 'a.png', 'fake.mp4', 'missing.mp4']) {
    const res = await request({ path: `/api/sessions/s1/video?path=${bad}`, headers: { cookie: COOKIE, range: 'bytes=0-' } });
    assert.equal(res.status, 400, bad);
    assert.match(res.headers['content-type'] ?? '', /json/, bad);
    assert.ok(!res.body.includes('ftyp'), bad);
  }
  assert.equal((await request({ path: '/api/sessions/nope/video?path=clip.mp4', headers: { cookie: COOKIE } })).status, 400, 'no such session');
  // A session with its own folder: the project folder around it is outside.
  assert.equal((await request({ path: '/api/sessions/s2/video?path=../clip.mp4', headers: { cookie: COOKIE } })).status, 400, "outside s2's folder");
});

test('project audio (issue #569): the sign-in, this host and the own page, then streamed whole or by Range, audio files only', async (t) => {
  const url = '/api/sessions/s1/audio?path=beep.wav';
  const size = WAV.length;
  assert.equal((await request({ path: url })).status, 401, 'no cookie');
  assert.equal((await request({ path: url, headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403, 'another host');
  assert.equal((await request({ path: url, headers: { cookie: COOKIE, 'sec-fetch-site': 'cross-site' } })).status, 403, 'from another site');

  const whole = await request({ path: url, headers: { cookie: COOKIE, 'sec-fetch-site': 'same-origin' } });
  assert.equal(whole.status, 200);
  assert.equal(whole.headers['content-type'], 'audio/wav');
  assert.equal(whole.headers['accept-ranges'], 'bytes');
  assert.equal(whole.headers['content-length'], String(size));
  assert.equal(whole.headers['x-content-type-options'], 'nosniff');
  assert.equal(whole.body, WAV.toString('latin1'));

  // A player's first ask, a seek into the middle, and the last bytes: each a 206 with just those bytes, nothing before.
  for (const [range, start, end] of [['bytes=0-', 0, size - 1], ['bytes=40-', 40, size - 1], ['bytes=20-29', 20, 29], ['bytes=-8', size - 8, size - 1]] as const) {
    const part = await request({ path: url, headers: { cookie: COOKIE, range } });
    assert.equal(part.status, 206, range);
    assert.equal(part.headers['content-type'], 'audio/wav', range);
    assert.equal(part.headers['content-range'], `bytes ${start}-${end}/${size}`, range);
    assert.equal(part.headers['content-length'], String(end - start + 1), range);
    assert.equal(part.body, WAV.subarray(start, end + 1).toString('latin1'), range);
  }
  const past = await request({ path: url, headers: { cookie: COOKIE, range: `bytes=${size}-` } });
  assert.equal(past.status, 416);
  assert.equal(past.headers['content-range'], `bytes */${size}`);
  assert.equal((await request({ path: url, headers: { range: 'bytes=0-' } })).status, 401, 'a Range without the cookie');

  const mp3 = await request({ path: '/api/sessions/s1/audio?path=song.mp3', headers: { cookie: COOKIE, range: 'bytes=0-' } });
  assert.equal(mp3.status, 206);
  assert.equal(mp3.headers['content-type'], 'audio/mpeg');
  assert.equal(whole.headers['content-disposition'], undefined, 'played, not downloaded');
  const download = await request({ path: `${url}&download=1`, headers: { cookie: COOKIE } });
  assert.equal(download.headers['content-disposition'], `attachment; filename="beep.wav"; filename*=UTF-8''beep.wav`, 'its download (issue #734)');
  assert.equal((await request({ path: `${url}&download=1` })).status, 401, 'a download still needs the sign-in');

  // Outside the folder (beside it, climbed to, absolute, through a link inside), not audio (a picture, a video), not
  // really a WAV, missing: refused with the reason, no bytes.
  const linked = fs.existsSync(path.join(projectRoot, 'out.wav'));
  if (!linked) t.diagnostic('this machine does not allow file links; the link step did not run');
  for (const bad of ['../ledung-secret.wav', encodeURIComponent('../ledung-secret.wav'), encodeURIComponent(path.join(path.dirname(projectRoot), 'ledung-secret.wav')), ...(linked ? ['out.wav'] : []), 'a.png', 'clip.mp4', 'fake.wav', 'missing.wav']) {
    const res = await request({ path: `/api/sessions/s1/audio?path=${bad}`, headers: { cookie: COOKIE, range: 'bytes=0-' } });
    assert.equal(res.status, 400, bad);
    assert.match(res.headers['content-type'] ?? '', /json/, bad);
    assert.ok(!res.body.includes('WAVE') && !res.body.includes('ftyp'), bad);
  }
  const fake = await request({ path: '/api/sessions/s1/audio?path=fake.wav', headers: { cookie: COOKIE } });
  assert.equal(JSON.parse(fake.body).error, 'fake.wav is not really a WAV audio file.', 'the plain sentence the page shows');
  // The video route does not serve a sound, nor the audio route a video.
  assert.equal((await request({ path: '/api/sessions/s1/video?path=beep.wav', headers: { cookie: COOKIE } })).status, 400, 'a sound from the video route');
  assert.equal((await request({ path: '/api/sessions/nope/audio?path=beep.wav', headers: { cookie: COOKIE } })).status, 400, 'no such session');
  assert.equal((await request({ path: '/api/sessions/s2/audio?path=../beep.wav', headers: { cookie: COOKIE } })).status, 400, "outside s2's folder");
});

test('project 3D models (issue #545): the sign-in, this host and the own page, then plain bytes under the unchanged policy', async () => {
  const url = '/api/sessions/s1/model3d?path=part.obj';
  const obj = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
  fs.writeFileSync(path.join(projectRoot, 'part.obj'), obj);
  fs.writeFileSync(path.join(path.dirname(projectRoot), 'ledung-secret.obj'), obj);
  assert.equal((await request({ path: url })).status, 401, 'no cookie');
  assert.equal((await request({ path: url, headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403, 'another host');
  assert.equal((await request({ path: url, headers: { cookie: COOKIE, 'sec-fetch-site': 'cross-site' } })).status, 403, 'from another site');
  const res = await request({ path: url, headers: { cookie: COOKIE, 'sec-fetch-site': 'same-origin' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'application/octet-stream', 'never a type a browser shows or runs');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['content-length'], String(obj.length));
  assert.equal(res.body, obj);
  for (const [bad, why] of [['../ledung-secret.obj', /inside the project/], ['a.png', /not a 3D model/], ['missing.obj', /no file/]] as const) {
    const refused = await request({ path: `/api/sessions/s1/model3d?path=${encodeURIComponent(bad)}`, headers: { cookie: COOKIE } });
    assert.equal(refused.status, 400, bad);
    assert.match(JSON.parse(refused.body).error, why, bad);
  }
  // The folder chosen in the Files pane: s2 works in wt/, which holds another part.obj than the project folder.
  const other = `${obj}# in wt\n`;
  fs.writeFileSync(path.join(projectRoot, 'wt', 'part.obj'), other);
  for (const [chosen, body] of [['&in=session', other], ['&in=project', obj], ['', other]] as const) {
    assert.equal((await request({ path: `/api/sessions/s2/model3d?path=part.obj${chosen}`, headers: { cookie: COOKIE } })).body, body, chosen || 'a chat link');
  }
  // The 3D viewer needed nothing of the page's policy: no blob:, no worker, no WebAssembly, no other source.
  assert.equal(securityHeaders(4317)['Content-Security-Policy'], "default-src 'self'; connect-src 'self' ws://127.0.0.1:4317 ws://localhost:4317; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
});

test("PDFs (issue #913): the session's and a question's, behind the sign-in, this host and the own page, as plain bytes under the unchanged policy", async () => {
  const store = (sessions as unknown as { store: Store }).store;
  const before = sessions.containerCopiesDir;
  const copies = fs.mkdtempSync(path.join(runRoot, 'pdf-copies-'));
  sessions.containerCopiesDir = () => copies;
  const mgmt = (sessions as unknown as { management: { evidence(id: string, e: { file: string; caption: string }[]): { file: string; caption: string; kind?: string }[] } }).management;
  const keep = (sessions as unknown as { keepContainerFiles(id: string, f: { file: string; as: 'shot' | 'evidence' }[]): Promise<string[]> }).keepContainerFiles.bind(sessions);
  try {
    const ASKED = Buffer.from('%PDF-1.7\nas asked\n');
    fs.writeFileSync(path.join(projectRoot, 'report.pdf'), ASKED);
    fs.writeFileSync(path.join(projectRoot, 'fake.pdf'), 'PK not one');
    fs.writeFileSync(path.join(path.dirname(projectRoot), 'ledung-secret.pdf'), '%PDF-1.7 SECRET-BESIDE');
    const [kept] = await keep('s1', [{ file: 'report.pdf', as: 'evidence' }]);
    assert.match(kept!, /^kept:[0-9a-f]{32}\/report\.pdf$/);
    assert.equal(mgmt.evidence('s1', [{ file: kept!, caption: 'x' }])[0]!.kind, 'pdf');
    assert.throws(() => mgmt.evidence('s1', [{ file: '../ledung-secret.pdf', caption: 'x' }]), /Only files inside the project folder/);
    await assert.rejects(keep('s1', [{ file: 'fake.pdf', as: 'evidence' }]), /not really a PDF/);
    await assert.rejects(keep('s1', [{ file: 'report.pdf', as: 'shot' }]), /is not a PNG/, 'a PDF is no screenshot');
    // The last ones no check would have let in, as if the database were changed behind Ledung's back.
    const q = store.createQuestion({
      sessionId: 's1', question: 'read it', options: null, addressedTo: 'user',
      details: { title: 'T', tier: 'Process', evidenceFiles: [
        { file: kept!, caption: 'the report', kind: 'pdf' }, { file: 'a.png', caption: 'a picture', kind: 'image' },
        { file: '../ledung-secret.pdf', caption: 'outside', kind: 'pdf' }, { file: 'a.png', caption: 'a picture called a PDF', kind: 'pdf' }, { file: 'fake.pdf', caption: 'not one', kind: 'pdf' },
      ] },
    });
    const own = { cookie: COOKIE, 'sec-fetch-site': 'same-origin' };
    const evidence = (n: number) => `/api/questions/${q.id}/evidence/${n}/pdf`;
    for (const url of ['/api/sessions/s1/pdf?path=report.pdf', evidence(0)]) {
      assert.equal((await request({ path: url })).status, 401, `${url}: no cookie`);
      assert.equal((await request({ path: url, headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403, `${url}: another host`);
      assert.equal((await request({ path: url, headers: { cookie: COOKIE, 'sec-fetch-site': 'cross-site' } })).status, 403, `${url}: another site`);
      const res = await request({ path: url, headers: own });
      assert.equal(res.status, 200, url);
      assert.equal(res.headers['content-type'], 'application/octet-stream', 'never a type a browser opens in a viewer of its own');
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.equal(res.body, ASKED.toString());
    }
    for (const [bad, why] of [['../ledung-secret.pdf', /inside the project/], ['a.png', /not a PDF file/], ['fake.pdf', /not really a PDF/], ['missing.pdf', /no file/]] as const) {
      const refused = await request({ path: `/api/sessions/s1/pdf?path=${encodeURIComponent(bad)}`, headers: own });
      assert.equal(refused.status, 400, bad);
      assert.match(JSON.parse(refused.body).error, why, bad);
    }
    for (const bad of [1, 2, 3, 4, 99]) {
      const res = await request({ path: evidence(bad), headers: own });
      assert.equal(res.status, 400, String(bad));
      assert.ok(!res.body.includes('SECRET-BESIDE'), String(bad));
    }
    // The question keeps the PDF it was asked with.
    fs.writeFileSync(path.join(projectRoot, 'report.pdf'), '%PDF-1.7 changed since');
    assert.equal((await request({ path: evidence(0), headers: own })).body, ASKED.toString());
    assert.match((await request({ path: '/api/sessions/s1/pdf?path=report.pdf', headers: own })).body, /changed since/);
    const { PLAIN_READS } = await import('../src/server/server.ts');
    for (const route of ['GET sessions/:id/pdf', 'GET questions/:id/evidence/:id/pdf']) assert.equal(PLAIN_READS.has(route), false, `${route} does work`);
    // pdf.js needed nothing of the page's policy: no WebAssembly, no blob:, no other source.
    assert.equal(securityHeaders(4317)['Content-Security-Policy'], "default-src 'self'; connect-src 'self' ws://127.0.0.1:4317 ws://localhost:4317; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  } finally {
    sessions.containerCopiesDir = before;
  }
});

/** A response's Content-Security-Policy as its directives: name → sources, in order. */
function cspOf(header: string | string[] | undefined): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const part of String(header ?? '').split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) found.set(name, sources);
  }
  return found;
}

/**
 * What every answer a session's page comes in must hold (issue #683), from how browsers read these headers (CSP 3,
 * HTML's sandboxing): the sandbox flag with scripts alone, so the page has an opaque origin (no allow-same-origin) and
 * no forms, pop-ups or top navigation; nothing fetched from anywhere (connect-src and default-src 'none'), only what
 * the file holds inline; framed only by Ledung's own page.
 */
function assertPageHeaders(res: { headers: Record<string, string | string[] | undefined> }, what: string): void {
  const csp = cspOf(res.headers['content-security-policy']);
  assert.deepEqual(csp.get('sandbox'), ['allow-scripts'], `${what}: sandboxed, scripts only`);
  assert.deepEqual(csp.get('default-src'), ["'none'"], what);
  assert.deepEqual(csp.get('connect-src'), ["'none'"], `${what}: no fetch, XHR, WebSocket or beacon`);
  assert.deepEqual(csp.get('script-src'), ["'unsafe-inline'"], `${what}: inline scripts only, none loaded`);
  assert.deepEqual(csp.get('style-src'), ["'unsafe-inline'"], what);
  assert.deepEqual(csp.get('img-src'), ['data:', 'blob:'], `${what}: no picture loaded from Ledung or outside`);
  assert.deepEqual(csp.get('form-action'), ["'none'"], what);
  assert.deepEqual(csp.get('frame-ancestors'), ["'self'"], `${what}: framed by Ledung's page only`);
  for (const [name, sources] of csp) {
    assert.ok(!sources.some((s) => /^(https?:|wss?:|\*|'self'$)/.test(s)) || name === 'frame-ancestors', `${what}: ${name} names no place to load from`);
  }
  assert.equal(res.headers['x-content-type-options'], 'nosniff', what);
  assert.equal(res.headers['set-cookie'], undefined, `${what}: no cookie set`);
  assert.equal(res.headers['access-control-allow-origin'], undefined, `${what}: no other origin may read it`);
}

test("a session's HTML page (issue #683): the sign-in, this host and the own page, served sandboxed, only from inside the folder", async (t) => {
  const PAGE = '<!doctype html><title>mock</title><button onclick="this.textContent++">0</button><script>document.title = "ran"</script>';
  fs.writeFileSync(path.join(projectRoot, 'mock.html'), PAGE);
  fs.writeFileSync(path.join(projectRoot, 'old.htm'), '<p>old</p>');
  fs.writeFileSync(path.join(projectRoot, 'nul.html'), Buffer.from('<p>\u0000</p>', 'latin1'));
  fs.writeFileSync(path.join(path.dirname(projectRoot), 'ledung-secret.html'), '<p>SECRET-BESIDE</p>');
  fs.mkdirSync(path.join(projectRoot, 'wt'), { recursive: true });
  fs.writeFileSync(path.join(projectRoot, 'wt', 'own.html'), '<p>in wt</p>');
  let linked = true;
  try {
    fs.symlinkSync(path.join(path.dirname(projectRoot), 'ledung-secret.html'), path.join(projectRoot, 'out.html'));
  } catch {
    linked = false;
    t.diagnostic('this machine does not allow file links; the link step did not run');
  }
  const url = '/api/sessions/s1/page?path=mock.html';
  // The frame's own load, as a browser sends it from Ledung's page: same-origin, as an iframe, the cookie with it.
  const framed = { cookie: COOKIE, 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'iframe' };
  assert.equal((await request({ path: url })).status, 401, 'no cookie');
  assert.equal((await request({ path: url, headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403, 'another host');
  assert.equal((await request({ path: url, headers: { cookie: COOKIE, 'sec-fetch-site': 'cross-site' } })).status, 403, 'another site framing it');
  assert.equal((await request({ path: url, headers: { cookie: COOKIE, origin: 'null', 'sec-fetch-site': 'cross-site' } })).status, 403, 'a sandboxed page loading another');

  const page = await request({ path: url, headers: framed });
  assert.equal(page.status, 200);
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(page.body, PAGE, 'the file as it is, scripts and all');
  assertPageHeaders(page, 'the page');
  const old = await request({ path: '/api/sessions/s1/page?path=old.htm', headers: framed });
  assert.equal(old.status, 200, '.htm too');
  assert.equal(old.body, '<p>old</p>');
  // The Files pane's folder choice, and a session's own folder: links are relative to it.
  assert.equal((await request({ path: '/api/sessions/s1/page?path=mock.html&in=project', headers: framed })).status, 200, 'from the Files pane');
  assert.equal((await request({ path: '/api/sessions/s2/page?path=own.html', headers: framed })).body, '<p>in wt</p>');

  // Outside the folder (beside it, climbed to, encoded, absolute, through a link inside), not a page, not text, missing,
  // and a session's own folder's outside: refused with the reason in plain text, under the same sandbox headers.
  const beside = path.join(path.dirname(projectRoot), 'ledung-secret.html');
  for (const [bad, session] of [
    ['../ledung-secret.html', 's1'], [encodeURIComponent('../ledung-secret.html'), 's1'], [encodeURIComponent(beside), 's1'], ...(linked ? [['out.html', 's1']] : []),
    ['a.png', 's1'], ['a.svg', 's1'], ['nul.html', 's1'], ['missing.html', 's1'], ['../mock.html', 's2'],
  ] as [string, string][]) {
    const res = await request({ path: `/api/sessions/${session}/page?path=${bad}`, headers: framed });
    assert.equal(res.status, 400, bad);
    assert.equal(res.headers['content-type'], 'text/plain; charset=utf-8', bad);
    assert.ok(!res.body.includes('SECRET-BESIDE'), bad);
    assertPageHeaders(res, bad);
  }
  assert.match((await request({ path: '/api/sessions/s1/page?path=../ledung-secret.html', headers: framed })).body, /Only files inside the project folder/);
  assert.match((await request({ path: '/api/sessions/s1/page?path=a.png', headers: framed })).body, /is not an HTML page/);
  assert.equal((await request({ path: '/api/sessions/nope/page?path=mock.html', headers: framed })).status, 400, 'no such session');
  // Read-only: no other method serves it.
  assert.notEqual((await request({ method: 'POST', path: url, headers: { cookie: COOKIE, origin: ORIGIN } })).status, 200);

  // What the page's own requests carry in a browser: Origin "null" (its opaque origin), Sec-Fetch-Site cross-site, and
  // no sign-in cookie (SameSite=Strict, and the page is another site). Without the cookie nothing answers; changes and
  // work reads are refused even with it. (Its connect-src 'none' stops these in the browser before they go.)
  const fromPage = { origin: 'null', 'sec-fetch-site': 'cross-site' };
  for (const p of ['/api/state', '/api/sessions/s1/file?path=mock.html', url]) {
    assert.equal((await request({ path: p, headers: fromPage })).status, 401, `${p} from the page`);
  }
  assert.equal((await request({ method: 'POST', path: '/api/sessions/s1/interrupt', headers: fromPage, body: '{}' })).status, 401, 'a change from the page');
  assert.equal((await request({ path: '/api/sessions/s1/file?path=mock.html', headers: { ...fromPage, cookie: COOKIE } })).status, 403, 'a work read, even with the cookie');
  assert.equal((await request({ method: 'POST', path: '/api/sessions/s1/interrupt', headers: { ...fromPage, cookie: COOKIE }, body: '{}' })).status, 403, 'a change, even with the cookie');
  // The premise: the same read from Ledung's own page answers, so the refusals above are the page's origin's.
  assert.equal((await request({ path: '/api/sessions/s1/file?path=mock.html', headers: { cookie: COOKIE, 'sec-fetch-site': 'same-origin' } })).status, 200, "from Ledung's own page");
});

test("a question's HTML page evidence (issue #683): checked when asked, kept, served sandboxed, only a file the question lists as a page", async () => {
  const store = (sessions as unknown as { store: Store }).store;
  const before = sessions.containerCopiesDir;
  const copies = fs.mkdtempSync(path.join(runRoot, 'copies-'));
  sessions.containerCopiesDir = () => copies;
  const mgmt = (sessions as unknown as { management: { evidence(id: string, e: { file: string; caption: string }[]): { file: string; caption: string; kind?: string }[] } }).management;
  const keep = (sessions as unknown as { keepContainerFiles(id: string, f: { file: string; as: 'shot' | 'evidence' }[]): Promise<string[]> }).keepContainerFiles.bind(sessions);
  try {
    const ASKED = '<!doctype html><title>mockup</title><script>document.title = "ran"</script>';
    fs.writeFileSync(path.join(projectRoot, 'mockup.html'), ASKED);
    fs.writeFileSync(path.join(projectRoot, 'nul-page.html'), Buffer.from('<p>\u0000</p>', 'latin1'));
    fs.writeFileSync(path.join(path.dirname(projectRoot), 'ledung-secret-page.html'), '<p>SECRET-BESIDE</p>');
    // Asked as ask_user asks: kept first, then checked, and its kind is a page.
    const [kept] = await keep('s1', [{ file: 'mockup.html', as: 'evidence' }]);
    assert.match(kept!, /^kept:[0-9a-f]{32}\/mockup\.html$/);
    assert.deepEqual(mgmt.evidence('s1', [{ file: kept!, caption: 'the mockup' }])[0], { file: kept, caption: 'the mockup', kind: 'html' });
    assert.equal(mgmt.evidence('s1', [{ file: 'mockup.html', caption: 'x' }])[0]!.kind, 'html', 'the project file itself too');
    // Outside the folder and a page that is not text are refused when asked, as any evidence file is.
    assert.throws(() => mgmt.evidence('s1', [{ file: '../ledung-secret-page.html', caption: 'x' }]), /Only files inside the project folder/);
    assert.throws(() => mgmt.evidence('s1', [{ file: 'nul-page.html', caption: 'x' }]), /nul-page\.html is not a text file/);
    await assert.rejects(keep('s1', [{ file: '../ledung-secret-page.html', as: 'evidence' }]), /Only files inside the project folder/);

    // Stored as asked, plus entries no check would have let in, as if the database were changed behind Ledung's back.
    const q = store.createQuestion({
      sessionId: 's1', question: 'try it', options: null, addressedTo: 'user',
      details: {
        title: 'T', tier: 'Process',
        evidenceFiles: [
          { file: kept!, caption: 'the mockup', kind: 'html' },
          { file: 'a.png', caption: 'a picture', kind: 'image' },
          { file: '../ledung-secret-page.html', caption: 'outside', kind: 'html' },
          { file: 'a.png', caption: 'a picture called a page', kind: 'html' },
          { file: 'nul-page.html', caption: 'not text', kind: 'html' },
        ],
      },
    });
    const url = (n: string | number) => `/api/questions/${q.id}/evidence/${n}/page`;
    const framed = { cookie: COOKIE, 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'iframe' };
    assert.equal((await request({ path: url(0) })).status, 401, 'no cookie');
    assert.equal((await request({ path: url(0), headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403, 'another host');
    assert.equal((await request({ path: url(0), headers: { cookie: COOKIE, 'sec-fetch-site': 'cross-site' } })).status, 403, 'another site');

    // The page as asked, from the copy: changing the file since changes nothing shown.
    fs.writeFileSync(path.join(projectRoot, 'mockup.html'), '<p>changed after asking</p>');
    const page = await request({ path: url(0), headers: framed });
    assert.equal(page.status, 200);
    assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(page.body, ASKED);
    assertPageHeaders(page, 'the evidence page');

    for (const bad of [1, 2, 3, 4, 99]) {
      const res = await request({ path: url(bad), headers: framed });
      assert.equal(res.status, 400, String(bad));
      assert.ok(!res.body.includes('SECRET-BESIDE') && !res.body.includes('PNG'), String(bad));
      assertPageHeaders(res, String(bad));
    }
    // Not a number: no such route at all.
    for (const bad of ['x', -1]) assert.equal((await request({ path: url(bad), headers: framed })).status, 404, String(bad));
    assert.equal((await request({ path: `/api/questions/${managerQuestion}/evidence/0/page`, headers: framed })).status, 400, 'a question with no evidence files');
    // A page is not text evidence: the text route gives none of it.
    assert.equal((await request({ path: `/api/questions/${q.id}/evidence/0`, headers: { cookie: COOKIE } })).status, 400);
    assert.notEqual((await request({ method: 'POST', path: url(0), headers: { cookie: COOKIE, origin: ORIGIN } })).status, 200);
  } finally {
    sessions.containerCopiesDir = before;
  }
});

test('images for a message (issue #128): uploaded with the sign-in and Ledung\'s own origin, PNG, JPEG, GIF or WebP only, within the size', async () => {
  const png = fs.readFileSync(path.join(projectRoot, 'a.png'));
  const upload = (headers: Record<string, string>, body: Buffer = png) =>
    request({ method: 'POST', path: '/api/sessions/s1/images', headers: { 'content-length': String(body.length), ...headers }, body });
  const good = { cookie: COOKIE, origin: ORIGIN, 'content-type': 'image/png' };
  assert.equal((await upload({ origin: ORIGIN, 'content-type': 'image/png' })).status, 401);
  assert.equal((await upload({ cookie: COOKIE, 'content-type': 'image/png' })).status, 403, 'no Origin');
  assert.equal((await upload({ ...good, origin: 'http://evil.example' })).status, 403, 'another origin');
  assert.equal((await upload({ ...good, host: 'evil.example:80' })).status, 403, 'another host');
  // SVG is refused by its type and by its bytes; so is anything that isn't one of the four.
  assert.equal((await upload({ ...good, 'content-type': 'image/svg+xml' }, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).status, 415);
  assert.equal((await upload({ ...good, 'content-type': 'text/html' }, Buffer.from('<html></html>'))).status, 415);
  const svgAsPng = await upload(good, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
  assert.equal(svgAsPng.status, 400);
  assert.match(JSON.parse(svgAsPng.body).error, /PNG, JPEG, GIF and WebP/);
  assert.equal((await upload(good, Buffer.alloc(0))).status, 400, 'empty');
  // Too large: refused by its declared length before it is read, and by what arrives.
  const big = Buffer.concat([png, Buffer.alloc(MAX_CHAT_IMAGE_BYTES)]);
  assert.equal((await upload(good, big)).status, 413);
  // With no length given (chunked), what arrives is counted.
  const chunked = await request({ method: 'POST', path: '/api/sessions/s1/images', headers: good, body: big }).catch((e: Error) => ({ status: 0, error: e.message }));
  assert.ok(chunked.status === 413 || chunked.status === 0, `refused while it arrives: ${JSON.stringify(chunked).slice(0, 200)}`);
  const kept = path.join(chatImagesDir, 's1');
  assert.equal(fs.existsSync(kept) ? fs.readdirSync(kept).length : 0, 0, 'nothing kept of what was refused');
  assert.throws(() => new ChatImages(chatImagesDir).save('s1', big), /too large/);
  assert.equal((await request({ method: 'POST', path: '/api/sessions/nope/images', headers: good, body: png })).status, 400, 'no such session');

  const ok = await upload(good);
  assert.equal(ok.status, 200);
  const { id } = JSON.parse(ok.body) as { id: string };
  assert.match(id, /^[0-9a-f]{32}\.png$/);
  // Served only to a signed-in page on this host, as an image that is never sniffed as anything else.
  const url = `/api/sessions/s1/sent-images/${id}`;
  assert.equal((await request({ path: url })).status, 401);
  assert.equal((await request({ path: url, headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403);
  const shown = await request({ path: url, headers: { cookie: COOKIE } });
  assert.equal(shown.status, 200);
  assert.equal(shown.headers['content-type'], 'image/png');
  assert.equal(shown.headers['x-content-type-options'], 'nosniff');
  // Only Ledung's own names, and only of that session: never a path.
  for (const bad of [encodeURIComponent('../s1/' + id), encodeURIComponent('..\\x.png'), 'a.svg', '0'.repeat(32) + '.png', '0'.repeat(32) + '.svg']) {
    const res = await request({ path: `/api/sessions/s1/sent-images/${bad}`, headers: { cookie: COOKIE } });
    assert.equal(res.status, 400, bad);
    assert.match(res.headers['content-type'] ?? '', /json/);
  }
  assert.equal((await request({ path: `/api/sessions/s2/sent-images/${id}`, headers: { cookie: COOKIE } })).status, 400, 'another session');
  // ".." as the session is taken out by the URL itself, which leaves no such route.
  assert.equal((await request({ path: `/api/sessions/%2e%2e/sent-images/${id}`, headers: { cookie: COOKIE } })).status, 404);
  assert.equal((await request({ path: `/api/sessions/${encodeURIComponent('s1/..')}/sent-images/${id}`, headers: { cookie: COOKIE } })).status, 400);
  // A message names only this session's images, and no more than ten.
  const send = (images: unknown) => request({ method: 'POST', path: '/api/sessions/s2/messages', headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hi', images }) });
  assert.equal((await send([id])).status, 400, "s1's image named in s2");
  assert.equal((await send(['../../ledung.db'])).status, 400);
  assert.equal((await send('x')).status, 400);
  assert.equal((await send(Array(11).fill(id))).status, 400);
  // A manager's images need the open page, like its messages (#104 review, finding F1).
  assert.equal((await request({ method: 'POST', path: '/api/sessions/m1/images', headers: good, body: png })).status, 403);
});

test('a dropped file for a message (issue #339): saved in the session\'s folder with the sign-in, this host and Ledung\'s own origin, within 50 MB', async () => {
  const pdf = Buffer.from('%PDF-1.7\n%%EOF\n', 'latin1');
  const drop = (headers: Record<string, string>, body: Buffer = pdf, name = 'report.pdf', session = 's1') =>
    request({ method: 'POST', path: `/api/sessions/${session}/drops?name=${encodeURIComponent(name)}`, headers: { 'content-length': String(body.length), ...headers }, body });
  const good = { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/octet-stream' };
  const drops = path.join(projectRoot, '.ledung', 'drops');
  const kept = () => (fs.existsSync(drops) ? fs.readdirSync(drops).filter((f) => f !== '.gitignore') : []);
  const two = (v: number) => String(v).padStart(2, '0');
  const now = new Date();
  const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  try {
    assert.equal((await drop({ origin: ORIGIN, 'content-type': 'application/octet-stream' })).status, 401, 'no sign-in');
    assert.equal((await drop({ cookie: COOKIE, 'content-type': 'application/octet-stream' })).status, 403, 'no Origin');
    assert.equal((await drop({ ...good, origin: 'http://evil.example' })).status, 403, 'another origin');
    assert.equal((await drop({ ...good, host: 'evil.example:80' })).status, 403, 'another host');
    assert.equal((await drop({ ...good, 'content-type': 'text/html' })).status, 415, 'only as plain bytes');
    // Too large: refused by its declared length before it is read, with the limit named, and by what arrives.
    const big = Buffer.alloc(50 * 1024 * 1024 + 1);
    const declared = await drop(good, big);
    assert.equal(declared.status, 413);
    assert.match(JSON.parse(declared.body).error, /at most 50 MB/);
    const chunked = await request({ method: 'POST', path: '/api/sessions/s1/drops?name=big.bin', headers: good, body: big }).catch((e: Error) => ({ status: 0, error: e.message }));
    assert.ok(chunked.status === 413 || chunked.status === 0, `refused while it arrives: ${JSON.stringify(chunked).slice(0, 200)}`);
    assert.deepEqual(kept(), [], 'nothing kept of what was refused');
    assert.equal((await drop(good, pdf, 'report.pdf', 'nope')).status, 400, 'no such session');
    // A manager's drops need the open page, like its messages and images (#104 review, finding F1).
    assert.equal((await drop(good, pdf, 'report.pdf', 'm1')).status, 403);
    assert.deepEqual(kept(), [], 'nothing kept of what was refused');

    const ok = await drop(good);
    assert.equal(ok.status, 200, ok.body);
    assert.deepEqual(JSON.parse(ok.body), { path: `.ledung/drops/${day}-report.pdf` });
    assert.deepEqual(fs.readFileSync(path.join(drops, `${day}-report.pdf`)), pdf);
    // Path parts in the name land inside the drops folder, under a plain name; nothing beside the project.
    const beside = fs.readdirSync(path.dirname(projectRoot));
    const climbed = await drop(good, pdf, '../../x.pdf');
    assert.equal(climbed.status, 200, climbed.body);
    assert.deepEqual(JSON.parse(climbed.body), { path: `.ledung/drops/${day}-_.._x.pdf` });
    assert.deepEqual(fs.readdirSync(path.dirname(projectRoot)), beside);
    assert.deepEqual(kept().sort(), [`${day}-_.._x.pdf`, `${day}-report.pdf`]);
  } finally {
    fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
  }
});

test("a session with its own folder reads files only from that folder, behind the same sign-in", async () => {
  assert.equal((await request({ path: '/api/sessions/s2/file?path=notes.md' })).status, 401);
  const ok = await request({ path: '/api/sessions/s2/file?path=notes.md', headers: { cookie: COOKIE } });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.body).content, '# in wt');
  assert.equal((await request({ path: '/api/sessions/s2/image?path=b.png', headers: { cookie: COOKIE } })).status, 200);
  // The project folder around it is outside the session's folder.
  for (const bad of ['../a.png', encodeURIComponent(path.join(projectRoot, 'a.png'))]) {
    assert.equal((await request({ path: `/api/sessions/s2/image?path=${bad}`, headers: { cookie: COOKIE } })).status, 400, bad);
  }
});

test("a project's extra folders change only through its settings: sign-in and Ledung's own origin, like every change", async () => {
  const folder = path.dirname(projectRoot);
  const sensitive = await pSensitive();
  const body = JSON.stringify({ name: 'p', runner: 'local', path: projectRoot, extraFolders: [folder], ...sensitive });
  const headers = { 'content-type': 'application/json' };
  assert.equal((await request({ method: 'POST', path: '/api/projects/p', headers, body })).status, 401);
  assert.equal((await request({ method: 'POST', path: '/api/projects/p', headers: { ...headers, cookie: COOKIE }, body })).status, 403);
  assert.equal((await request({ method: 'POST', path: '/api/projects/p', headers: { ...headers, cookie: COOKIE, origin: 'http://evil.example' }, body })).status, 403);
  const ok = await request({ method: 'POST', path: '/api/projects/p', headers: { ...headers, cookie: COOKIE, origin: ORIGIN }, body });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body).extraFolders, [folder]);
  const relative = await request({ method: 'POST', path: '/api/projects/p', headers: { ...headers, cookie: COOKIE, origin: ORIGIN }, body: JSON.stringify({ name: 'p', runner: 'local', path: projectRoot, extraFolders: ['wt'], ...sensitive }) });
  assert.equal(relative.status, 400);
  const back = await request({ method: 'POST', path: '/api/projects/p', headers: { ...headers, cookie: COOKIE, origin: ORIGIN }, body: JSON.stringify({ name: 'p', runner: 'local', path: projectRoot, ...sensitive }) });
  assert.deepEqual(JSON.parse(back.body).extraFolders, []);
});

function connect(headers: Record<string, string>): Promise<'open' | 'refused'> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers });
    ws.on('message', () => {
      ws.close();
      resolve('open');
    });
    ws.on('error', () => resolve('refused'));
    ws.on('unexpected-response', () => resolve('refused'));
  });
}

test('the live connection needs both the cookie and Ledung\'s own origin', async () => {
  assert.equal(await connect({ origin: ORIGIN }), 'refused');
  assert.equal(await connect({ cookie: COOKIE, origin: 'https://evil.example' }), 'refused');
  assert.equal(await connect({ cookie: COOKIE }), 'refused');
  assert.equal(await connect({ cookie: COOKIE, origin: ORIGIN }), 'open');
});

// Issue #231: the page says on the live connection which session it shows, and nothing else. Every other frame closes
// it as before, so the connection stays no way in to anything the API guards.
test('the live connection takes a watch of one session and nothing else: anything more closes it', async () => {
  const frame = (send: string | Buffer): Promise<{ answer: unknown; code: number | null }> =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie: COOKIE, origin: ORIGIN } });
      let answer: unknown = null;
      ws.once('message', () => {
        ws.send(send, { binary: Buffer.isBuffer(send) });
        ws.on('message', (data) => {
          answer = JSON.parse(String(data));
          ws.close();
        });
      });
      ws.on('close', (code) => resolve({ answer, code: code === 1005 ? null : code }));
      ws.on('error', reject);
    });
  // The positive branch: a watch of a session, or of none, is answered and the connection stays until the page closes it.
  assert.deepEqual(await frame('{"type":"watch","sessionId":"s1"}'), { answer: { type: 'watching', sessionId: 's1' }, code: null });
  assert.deepEqual(await frame('{"type":"watch","sessionId":null}'), { answer: { type: 'watching', sessionId: null }, code: null });
  for (const bad of [
    'not json', '[]', 'null', '{"type":"watch"}', '{"type":"answer","sessionId":"s1"}', '{"type":"watch","sessionId":"s1","pageKey":"x"}',
    '{"type":"watch","sessionId":1}', '{"type":"watch","sessionId":""}', JSON.stringify({ type: 'watch', sessionId: 'x'.repeat(201) }),
    Buffer.from('{"type":"watch","sessionId":"s1"}'),
  ]) {
    assert.deepEqual(await frame(bad), { answer: null, code: 1008 }, String(bad).slice(0, 60));
  }
});

/** Sends a request head as written, so no client tidies its path first; resolves with the reply's status line, empty
 * when no reply came within two seconds. */
function rawRequest(head: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let reply = '';
    const socket = net.connect(PORT, '127.0.0.1', () => socket.write(head));
    socket.setTimeout(2000, () => socket.destroy());
    socket.on('data', (c) => (reply += c));
    socket.on('close', () => resolve(reply.split('\r\n')[0] ?? ''));
    socket.on('error', reject);
  });
}

// Paths `new URL` can't parse against Ledung's address (Project-Ledung#467).
const BAD_PATHS = ['//..%2f.env', '//[', '//%'];

test("a request path that doesn't parse is refused with a 400 before any other check, and logs nothing (Project-Ledung#467)", async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  for (const bad of BAD_PATHS) {
    for (const headers of [`Host: 127.0.0.1:${PORT}\r\nCookie: ${COOKIE}`, 'Host: evil.example:80']) {
      assert.match(await rawRequest(`GET ${bad} HTTP/1.1\r\n${headers}\r\nConnection: close\r\n\r\n`), /^HTTP\/1\.1 400 /, `${bad} with ${headers}`);
    }
  }
  assert.equal(logged.mock.callCount(), 0);
  assert.equal((await request({ path: '/api/state', headers: { cookie: COOKIE } })).status, 200);
});

test("a live-connection request whose path doesn't parse is refused, and Ledung keeps serving (Project-Ledung#467)", async () => {
  const upgrade = 'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==';
  for (const bad of BAD_PATHS) {
    for (const headers of [`Host: 127.0.0.1:${PORT}\r\nCookie: ${COOKIE}\r\nOrigin: ${ORIGIN}`, 'Host: evil.example:80']) {
      assert.match(await rawRequest(`GET ${bad} HTTP/1.1\r\n${headers}\r\n${upgrade}\r\n\r\n`), /^HTTP\/1\.1 400 /, `${bad} with ${headers}`);
    }
  }
  assert.equal((await request({ path: '/api/state', headers: { cookie: COOKIE } })).status, 200);
  assert.equal(await connect({ cookie: COOKIE, origin: ORIGIN }), 'open');
});

test('restarting is refused when Ledung was not started by the launcher', async () => {
  const res = await request({
    method: 'POST', path: '/api/restart', body: '{}',
    headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' },
  });
  assert.equal(res.status, 404);
  const hello = JSON.parse((await request({ path: '/api/state', headers: { cookie: COOKIE } })).body);
  assert.equal(hello.canRestart, false);
});

test("checking and updating need the sign-in and Ledung's own origin, like every change (#100)", async () => {
  assert.equal((await request({ path: '/api/update' })).status, 401);
  const status = await request({ path: '/api/update', headers: { cookie: COOKIE } });
  assert.equal(status.status, 200);
  assert.equal(JSON.parse(status.body).available, false);
  for (const route of ['update-check', 'update']) {
    const p = `/api/${route}`;
    assert.equal((await request({ method: 'POST', path: p, body: '{}' })).status, 401);
    assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE }, body: '{}' })).status, 403);
    assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' }, body: '{}' })).status, 403);
    // Right origin: passes the guard, then this Ledung (not a release) has nothing to update.
    const ok = await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: ORIGIN }, body: '{}' });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).available, false);
    assert.equal(JSON.parse(ok.body).steps.length, 0, 'no step ran');
  }
});

test("choosing the update channel needs the sign-in and Ledung's own origin, and takes only public or dev (#461)", async () => {
  const p = '/api/update-channel';
  const body = JSON.stringify({ channel: 'dev' });
  assert.equal((await request({ method: 'POST', path: p, body })).status, 401);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE }, body })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' }, body })).status, 403);
  const json = { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' };
  const bad = await request({ method: 'POST', path: p, headers: json, body: JSON.stringify({ channel: 'latest' }) });
  assert.equal(bad.status, 400);
  assert.match(bad.body, /public or dev/);
  // Past the guard; the channel itself is then the updater's to keep.
  assert.ok(![401, 403].includes((await request({ method: 'POST', path: p, headers: json, body })).status));
});

test('names on the local network are accepted only when Ledung is opened to it', async () => {
  const { Guard } = await import('../src/server/security.ts');
  const req = (host: string, origin?: string) => ({ headers: { host, origin } }) as any;
  const closed = new Guard(TOKEN, 4317);
  assert.equal(closed.hostAllowed(req('192.168.1.20:4317')), false);
  const open = new Guard(TOKEN, 4317, ['192.168.1.20', 'Desktop-PC']);
  assert.equal(open.hostAllowed(req('192.168.1.20:4317')), true);
  assert.equal(open.hostAllowed(req('desktop-pc:4317')), true);
  assert.equal(open.originAllowed(req('192.168.1.20:4317', 'http://192.168.1.20:4317')), true);
  assert.equal(open.hostAllowed(req('192.168.1.99:4317')), false);
  assert.equal(open.originAllowed(req('192.168.1.20:4317', 'http://evil.example')), false);
});

test('without LAN sign-in, only the network names skip sign-in; this computer still needs it', async () => {
  const { Guard } = await import('../src/server/security.ts');
  const req = (host: string, cookie?: string) => ({ headers: { host, cookie } }) as any;
  const open = new Guard(TOKEN, 4317, ['192.168.1.20'], true);
  assert.equal(open.mayUse(req('192.168.1.20:4317')), true);
  assert.equal(open.mayUse(req('127.0.0.1:4317')), false);
  assert.equal(open.mayUse(req('127.0.0.1:4317', COOKIE)), true);
  const closed = new Guard(TOKEN, 4317, ['192.168.1.20'], false);
  assert.equal(closed.mayUse(req('192.168.1.20:4317')), false);
});

// Project-Ledung#476: the sign-in cookie is a sign-in of its own, kept only as a hash, and revocable. Since
// Project-Ledung#482 each one is a devices row of kind 'browser' (the meta store is gone): the same properties, through
// the rows.
test('browser sign-ins are random, kept as hashes, last through a restart, end when removed or unused for a year', async () => {
  const { Guard } = await import('../src/server/security.ts');
  const { Devices, MAX_BROWSERS } = await import('../src/server/devices.ts');
  const db = openDatabase(':memory:');
  let now = 1_000_000;
  const DAY = 86_400_000;
  const req = (cookie?: string) => ({ headers: { host: '127.0.0.1:4317', cookie } }) as any;
  const guardOn = (devices: InstanceType<typeof Devices>, remote: { publicName: string; device: (c: string | null) => unknown } | null = null) => {
    const guard = new Guard<unknown>(TOKEN, 4317, [], false, remote);
    guard.useBrowsers({ browser: (cookie) => devices.byCookie(cookie, 'local') });
    return guard;
  };
  const devices = new Devices(db, () => now);
  const guard = guardOn(devices);
  const { device, cookie: value } = devices.addBrowser('Firefox on macOS');
  assert.match(value, /^[0-9a-f]{64}$/);
  assert.notEqual(value, TOKEN);
  assert.equal(guard.signedIn(req(`ledung_auth=${value}`)), true);
  assert.equal(guard.signedIn(req(`ledung_auth=${'c'.repeat(64)}`)), false, 'a made-up value is no sign-in');
  assert.equal(guard.signedIn(req()), false);
  // Kept as a hash: the database never holds the cookie's value.
  const rows = JSON.stringify(db.prepare('SELECT * FROM devices').all());
  assert.ok(!rows.includes(value), 'only the hash is stored');
  assert.ok(rows.includes(crypto.createHash('sha256').update(value).digest('hex')));
  // A restart: new Devices and a new guard on the same database still know it.
  const restarted = guardOn(new Devices(db, () => now));
  assert.equal(restarted.signedIn(req(`ledung_auth=${value}`)), true);
  // Removed: that one ends at once, another stays.
  const other = devices.addBrowser('Chrome on Windows').cookie;
  assert.equal(devices.revoke(device.id), true);
  assert.equal(restarted.signedIn(req(`ledung_auth=${value}`)), false);
  assert.equal(restarted.signedIn(req(`ledung_auth=${other}`)), true);
  // Unused for over a year (the cookie's own Max-Age): it ends; used within it, it stays.
  const kept = devices.addBrowser('Safari on macOS').cookie;
  const idle = devices.addBrowser('Edge on Windows').cookie;
  devices.addBrowser('Opera on Linux');
  now += 200 * DAY;
  assert.equal(restarted.signedIn(req(`ledung_auth=${kept}`)), true);
  now += 200 * DAY;
  assert.equal(restarted.signedIn(req(`ledung_auth=${kept}`)), true, 'used 200 days ago: still live');
  assert.equal(restarted.signedIn(req(`ledung_auth=${idle}`)), false, 'unused for 400 days: ended');
  // One whose cookie never comes back leaves the list too; the one in use stays (self-check of #482, finding 2).
  const names = devices.list().map((d) => d.name);
  assert.ok(!names.includes('Opera on Linux'), names.join(', '));
  assert.ok(names.includes('Safari on macOS'), names.join(', '));
  // At most MAX_BROWSERS are kept; the least recently used go first (here `other`, then `kept`).
  for (let i = 0; i < MAX_BROWSERS; i++) { now += 1; devices.addBrowser('Browser'); }
  assert.equal(devices.list().filter((d) => d.kind === 'browser').length, MAX_BROWSERS);
  assert.equal(restarted.signedIn(req(`ledung_auth=${kept}`)), false, 'the oldest went');
  // Neither the install token's cookie nor a browser's counts through the public name, and a browser's cookie is no
  // device cookie there either; the same browser counts locally.
  const pub = guardOn(devices, { publicName: PUBLIC, device: (c) => devices.byCookie(c) });
  const fresh = devices.addBrowser('Firefox on Linux').cookie;
  const viaPublic = (cookie: string) => ({ headers: { host: PUBLIC, cookie } }) as any;
  assert.equal(pub.signedIn(viaPublic(`ledung_auth=${fresh}`)), false);
  assert.equal(pub.signedIn(viaPublic(COOKIE)), false);
  assert.equal(pub.deviceOf(viaPublic(`__Host-ledung_device=${fresh}`)), null, 'a browser is no phone through the public name');
  const phone = devices.pair(devices.newPairCode('phone').code, 'Phone')!.cookie;
  assert.notEqual(pub.deviceOf(viaPublic(`__Host-ledung_device=${phone}`)), null, 'a phone is, so the lookup itself works');
  assert.equal(guard.signedIn(req(`ledung_auth=${phone}`)), false, 'and a phone is no browser here');
  assert.equal(pub.signedIn(req(`ledung_auth=${fresh}`)), true, 'the same browser counts locally');
});

// Test review of #234, finding 1: through the server's own database, not a stand-in store.
test('a sign-in from the link lasts through a restart of the server on the same database, kept only as a hash', async (t) => {
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ port: PORT, projects: [] }), store, () => {}));
  const serve = async () => {
    const port = await freePort();
    const s = new LedungServer({ port, token: TOKEN, store, manager, webRoot });
    await s.listen();
    const get = (p: string, cookie?: string) => new Promise<{ status: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: p, headers: { host: `127.0.0.1:${port}`, ...(cookie ? { cookie } : {}) } }, (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers }));
      });
      req.on('error', reject);
      req.end();
    });
    return { s, get };
  };
  const first = await serve();
  t.after(() => first.s.close());
  const cookie = String((await first.get(`/login?token=${TOKEN}`)).headers['set-cookie']).split(';')[0]!;
  const value = cookie.slice('ledung_auth='.length);
  assert.match(value, /^[0-9a-f]{64}$/);
  assert.equal((await first.get('/api/state', cookie)).status, 200);
  await first.s.close();
  // The database holds the hash, never the value: a browser's row (Project-Ledung#482).
  const saved = JSON.stringify(store.database.prepare("SELECT * FROM devices WHERE kind = 'browser'").all());
  assert.ok(saved.includes(crypto.createHash('sha256').update(value).digest('hex')), 'the hash is in the database');
  assert.ok(!saved.includes(value), 'the value is not');
  // A new server on the same database: the cookie still signs in, a made-up one doesn't.
  const second = await serve();
  t.after(() => second.s.close());
  assert.equal((await second.get('/api/state', cookie)).status, 200);
  assert.equal((await second.get('/api/state', `ledung_auth=${'c'.repeat(64)}`)).status, 401);
});

test('a browser still holding the old token cookie stays signed in, and a page load swaps it for a sign-in', async () => {
  // A browser too old to send Sec-Fetch-Dest: its page load asks for HTML.
  const page = await request({ path: '/', headers: { cookie: COOKIE, accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } });
  assert.equal(page.status, 200);
  const set = String(page.headers['set-cookie']);
  assert.match(set, /^ledung_auth=[0-9a-f]{64}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=31536000$/, 'the same name and path, so it replaces the old one');
  assert.ok(!set.includes(TOKEN), 'the swap never sends the token back');
  const cookie = set.split(';')[0]!;
  assert.equal((await request({ path: '/api/state', headers: { cookie } })).status, 200);
  // A page load with the new sign-in gets no further cookie; the swap is for the old cookie only.
  const next = await request({ path: '/', headers: { cookie, 'sec-fetch-dest': 'document' } });
  assert.equal(next.status, 200);
  assert.equal(next.headers['set-cookie'], undefined);
  // An API call with the old cookie (a script, the launcher's stop) still works and is not handed sign-ins to pile up.
  const api = await request({ path: '/api/state', headers: { cookie: COOKIE } });
  assert.equal(api.status, 200);
  assert.equal(api.headers['set-cookie'], undefined);
  // A browser's fetch of a script with the page gets none either; the document from a browser does.
  const script = await request({ path: '/', headers: { cookie: COOKIE, 'sec-fetch-dest': 'script' } });
  assert.equal(script.status, 200);
  assert.equal(script.headers['set-cookie'], undefined);
  const doc = await request({ path: '/', headers: { cookie: COOKIE, 'sec-fetch-dest': 'document' } });
  assert.match(String(doc.headers['set-cookie']), /^ledung_auth=[0-9a-f]{64};/);
  // A script loading the page (no Sec-Fetch-Dest, no HTML asked for) is answered and handed nothing (code review of #234).
  const curl = await request({ path: '/', headers: { cookie: COOKIE, accept: '*/*' } });
  assert.equal(curl.status, 200);
  assert.equal(curl.headers['set-cookie'], undefined);
  // Nothing swaps without a cookie that is the token.
  const none = await request({ path: '/', headers: { cookie: `ledung_auth=${'b'.repeat(64)}`, 'sec-fetch-dest': 'document' } });
  assert.equal(none.status, 401);
  assert.equal(none.headers['set-cookie'], undefined);
});

test('API reads that do work need Ledung\'s own page; plain reads are unchanged (one route per kind)', async () => {
  const { PLAIN_READS } = await import('../src/server/server.ts');
  // One route per kind of work: GitHub, docker, claude, git or files through the session's runner, the relay.
  const work = {
    github: '/api/board-owners', docker: '/api/containers', claude: '/api/claude-code',
    runner: '/api/sessions/s1/tree', relay: '/api/relay-computers',
  };
  const elsewhere: Record<string, string>[] = [
    { origin: 'http://127.0.0.1:1' }, // another port of this computer
    { origin: 'https://evil.example' },
    { 'sec-fetch-site': 'same-site' }, // not Ledung's own origin
    { 'sec-fetch-site': 'cross-site' },
    { origin: ORIGIN, 'sec-fetch-site': 'same-site' }, // both are asked
  ];
  for (const [kind, p] of Object.entries(work)) {
    for (const h of elsewhere) {
      const res = await request({ path: p, headers: { cookie: COOKIE, ...h } });
      assert.equal(res.status, 403, `${kind} ${p} with ${JSON.stringify(h)}`);
      assert.match(res.body, /Ledung's own page/);
    }
  }
  // The positive branch on the same check: Ledung's own page, the address bar, and a client that is no browser pass it.
  for (const h of [{ 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'none' }, { origin: ORIGIN, 'sec-fetch-site': 'same-origin' }, {}] as Record<string, string>[]) {
    assert.equal((await request({ path: work.github, headers: { cookie: COOKIE, ...h } })).status, 200, `github with ${JSON.stringify(h)}`);
    assert.equal((await request({ path: work.runner, headers: { cookie: COOKIE, ...h } })).status, 200, `runner with ${JSON.stringify(h)}`);
  }
  // Still the sign-in first: a request from the page without one is not signed in.
  assert.equal((await request({ path: work.github, headers: { 'sec-fetch-site': 'same-origin' } })).status, 401);
  // A project's workflow view (docker for a container project) is asked the browser's label only (code review of #234,
  // finding 1): another page is refused, Ledung's page and the address bar are answered.
  const flow = '/api/projects/p/flow';
  for (const site of ['same-site', 'cross-site']) {
    assert.equal((await request({ path: flow, headers: { cookie: COOKIE, 'sec-fetch-site': site } })).status, 403, `flow from ${site}`);
    assert.equal((await request({ path: flow, headers: { cookie: COOKIE, origin: ORIGIN, 'sec-fetch-site': site } })).status, 403, `flow from ${site}, own Origin`);
  }
  for (const site of ['same-origin', 'none']) {
    assert.equal((await request({ path: flow, headers: { cookie: COOKIE, 'sec-fetch-site': site } })).status, 200, `flow from ${site}`);
  }
  // Plain reads answer as before, whoever asks (a browser shows another site nothing: no CORS header).
  for (const p of ['/api/state', '/api/projects', '/api/board-threads']) {
    for (const h of elsewhere) {
      const res = await request({ path: p, headers: { cookie: COOKIE, ...h } });
      assert.equal(res.status, 200, `${p} with ${JSON.stringify(h)}`);
      assert.equal(res.headers['access-control-allow-origin'], undefined);
    }
  }
  // Every work route above is outside the plain reads, and the kinds named in the issue stay so.
  for (const route of ['GET board-owners', 'GET board-projects/:id/people', 'GET board-projects/:id/repos', 'GET usage-publish-repos', 'GET usage-shared',
    'GET containers', 'GET browse-container', 'GET skills', 'GET workflows', 'GET claude-code', 'GET sessions/:id/mcp', 'GET sessions/:id/changes',
    'GET sessions/:id/tree', 'GET sessions/:id/file', 'GET sessions/:id/image', 'GET sessions/:id/video', 'GET sessions/:id/audio', 'GET sessions/:id/model3d', 'GET relay-computers', 'GET relay-owners', 'GET shortcuts', 'GET tray', 'GET projects/:id/flow']) {
    assert.equal(PLAIN_READS.has(route), false, `${route} does work`);
  }
});

test('every plain read names a GET route the server has', async () => {
  const { PLAIN_READS } = await import('../src/server/server.ts');
  const source = fs.readFileSync(path.join(appDir(), 'src', 'server', 'server.ts'), 'utf8');
  const cases = new Set([...source.matchAll(/case '(GET [^']+)'/g)].map((m) => m[1]!));
  // The three image routes are answered before the switch; their keys are the ones apiRoute gives.
  for (const route of ['GET sessions/:id/image', 'GET sessions/:id/sent-images/:id', 'GET board-attachment']) cases.add(route);
  assert.ok(cases.size > 40, 'the GET routes were found');
  for (const route of PLAIN_READS) assert.ok(cases.has(route), `${route} is a route`);
});

test("the board's routes need the sign-in, and changes Ledung's own origin (message board, per project)", async () => {
  const people = '/api/board-projects/p/people';
  assert.equal((await request({ path: '/api/board' })).status, 401);
  assert.equal((await request({ path: people })).status, 401);
  assert.equal((await request({ path: '/api/board', headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403);
  assert.equal((await request({ path: people, headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403);
  const status = await request({ path: '/api/board', headers: { cookie: COOKIE } });
  assert.equal(status.status, 200);
  assert.equal(JSON.parse(status.body).configured, false, 'no project names a repo yet');
  assert.match(JSON.parse((await request({ path: people, headers: { cookie: COOKIE } })).body).error, /names no board repo yet/);

  const json = { 'content-type': 'application/json' };
  const p = '/api/board-projects/p';
  const b = JSON.stringify({ enabled: true, repo: 'org/board', allow: ['alice'], channels: ['#ops'], frontDesk: true });
  assert.equal((await request({ method: 'POST', path: p, headers: json, body: b })).status, 401);
  assert.equal((await request({ method: 'POST', path: p, headers: { ...json, cookie: COOKIE }, body: b })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: { ...json, cookie: COOKIE, origin: 'https://evil.example' }, body: b })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: { ...json, cookie: COOKIE, host: 'evil.example:80', origin: ORIGIN }, body: b })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: { ...json, cookie: COOKIE, origin: ORIGIN }, body: b })).status, 200);
  const after = JSON.parse((await request({ path: '/api/board', headers: { cookie: COOKIE } })).body);
  assert.deepEqual(after.projects.p, { enabled: true, repo: 'org/board', allow: ['alice'], channels: ['#ops'], ignored: [] });
  assert.deepEqual(after.boards.map((x: { repo: string; frontDesk: string }) => [x.repo, x.frontDesk]), [['org/board', 'p']]);
  assert.equal(JSON.parse((await request({ path: people, headers: { cookie: COOKIE } })).body).source, 'none');

  // Bad input is refused with the reason; the old app-wide routes are gone.
  const bad = async (path: string, body: unknown) => request({ method: 'POST', path, headers: { ...json, cookie: COOKIE, origin: ORIGIN }, body: JSON.stringify(body) });
  const good = { enabled: true, repo: 'org/board', allow: ['alice'], channels: [], frontDesk: false };
  assert.match(JSON.parse((await bad(p, { ...good, allow: ['not a login'] })).body).error, /is not a login/);
  assert.match(JSON.parse((await bad(p, { ...good, repo: 'no slash' })).body).error, /is not a repo/);
  assert.equal((await bad(p, { ...good, allow: 'alice' })).status, 400);
  assert.equal((await bad(p, { enabled: true })).status, 400);
  assert.match(JSON.parse((await bad('/api/board-projects/nope', good)).body).error, /no project named "nope"/);
  assert.equal((await bad('/api/board/allow', { logins: ['alice'] })).status, 404);
  assert.equal((await bad('/api/board/front-desk', { project: 'p' })).status, 404);
  assert.equal((await request({ path: '/api/board/people', headers: { cookie: COOKIE } })).status, 404);
});

test("several boards per project (issue #755): the page sends them as boards, behind the same checks; each board's people by repo", async () => {
  const json = { 'content-type': 'application/json' };
  const p = '/api/board-projects/p';
  const send = (body: unknown, origin = ORIGIN) => request({ method: 'POST', path: p, headers: { ...json, cookie: COOKIE, origin }, body: JSON.stringify(body) });
  const first = { enabled: true, repo: 'org/board', allow: ['alice'], channels: [], frontDesk: true };
  const second = { enabled: true, repo: 'org/family', allow: ['bob'], channels: ['#home'], frontDesk: false };
  assert.equal((await send({ boards: [first, second] }, 'https://evil.example')).status, 403);
  assert.equal((await send({ boards: [first, second] })).status, 200);
  const after = JSON.parse((await request({ path: '/api/board', headers: { cookie: COOKIE } })).body);
  assert.deepEqual(after.projects.p.boards.map((b: { repo: string; allow: string[]; frontDesk: boolean }) => [b.repo, b.allow, b.frontDesk]), [['org/board', ['alice'], true], ['org/family', ['bob'], false]]);
  assert.equal(after.projects.p.repo, 'org/board', 'the first board in the fields it always had');
  assert.equal(JSON.parse((await request({ path: `${p}/people?repo=org%2Ffamily`, headers: { cookie: COOKIE } })).body).source, 'none');
  assert.match(JSON.parse((await request({ path: `${p}/people?repo=org%2Fother`, headers: { cookie: COOKIE } })).body).error, /has no board org\/other/);
  // Bad lists are refused with the reason; a refused save changes nothing.
  assert.equal((await send({ boards: 'no' })).status, 400);
  assert.equal((await send({ boards: [first, { enabled: true }] })).status, 400);
  assert.equal((await send({ boards: Array.from({ length: 11 }, (_, i) => ({ ...second, repo: `org/b${i}` })) })).status, 400);
  assert.match(JSON.parse((await send({ boards: [first, { ...second, repo: 'org/board' }] })).body).error, /listed twice/);
  assert.equal(JSON.parse((await request({ path: '/api/board', headers: { cookie: COOKIE } })).body).projects.p.boards.length, 2);
  // Back to the one board the test before left.
  assert.equal((await send({ boards: [{ ...first, channels: ['#ops'] }] })).status, 200);
  assert.equal(JSON.parse((await request({ path: '/api/board', headers: { cookie: COOKIE } })).body).projects.p.boards, undefined);
});

test('the repo picker routes need the sign-in; creating a repo is a POST from the page with an explicit confirm', async () => {
  const list = '/api/board-projects/p/repos';
  const create = '/api/board-repos';
  const json = { 'content-type': 'application/json' };
  const body = JSON.stringify({ owner: 'me', name: 'p-board', confirm: true });
  // Reading: signed in, Ledung's own host.
  for (const path of [list, '/api/board-owners']) {
    assert.equal((await request({ path })).status, 401, path);
    assert.equal((await request({ path, headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403, path);
  }
  const choices = JSON.parse((await request({ path: list, headers: { cookie: COOKIE } })).body);
  assert.deepEqual(choices.repos.map((r: { repo: string }) => r.repo), ['me/a', 'org/board']);
  assert.equal(choices.error, null);
  assert.deepEqual(JSON.parse((await request({ path: '/api/board-owners', headers: { cookie: COOKIE } })).body).owners.map((o: { login: string }) => o.login), ['me', 'acme']);
  // Creating: no sign-in, a foreign origin or host, the wrong method, or no confirm creates nothing.
  assert.equal((await request({ method: 'POST', path: create, headers: json, body })).status, 401);
  assert.equal((await request({ method: 'POST', path: create, headers: { ...json, cookie: COOKIE }, body })).status, 403);
  assert.equal((await request({ method: 'POST', path: create, headers: { ...json, cookie: COOKIE, origin: 'https://evil.example' }, body })).status, 403);
  assert.equal((await request({ method: 'POST', path: create, headers: { ...json, cookie: COOKIE, host: 'evil.example:80', origin: ORIGIN }, body })).status, 403);
  assert.equal((await request({ path: create, headers: { cookie: COOKIE } })).status, 404, 'a GET creates nothing');
  const post = (b: unknown) => request({ method: 'POST', path: create, headers: { ...json, cookie: COOKIE, origin: ORIGIN }, body: JSON.stringify(b) });
  assert.equal((await post({ owner: 'me', name: 'p-board' })).status, 400, 'no confirm');
  assert.equal((await post({ owner: 'me', name: 'p-board', confirm: 'yes' })).status, 400, 'confirm must be true');
  assert.equal((await post({ owner: 5, name: 'x', confirm: true })).status, 400);
  assert.deepEqual(created, []);
  const made = await post({ owner: 'me', name: 'p-board', confirm: true });
  assert.equal(made.status, 200);
  assert.deepEqual(JSON.parse(made.body), { repo: 'me/p-board', private: true });
  assert.deepEqual(created, ['me/p-board']);
  const taken = await post({ owner: 'me', name: 'taken', confirm: true });
  assert.equal(taken.status, 400);
  assert.match(JSON.parse(taken.body).error, /already exists/);
  // The picker lists boards other projects use, not the asking project's own.
  assert.deepEqual(JSON.parse((await request({ path: list, headers: { cookie: COOKIE } })).body).used, []);
});

test("the Board view's routes are read-only and need the sign-in and Ledung's own host", async () => {
  const list = '/api/board-threads';
  const one = '/api/board-thread?repo=org%2Fboard&id=1';
  for (const path of [list, one]) {
    assert.equal((await request({ path })).status, 401, path);
    assert.equal((await request({ path, headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403, path);
  }
  // Project p names org/board (set here too, so the test stands alone); the board exists but holds no thread yet.
  const setup = JSON.stringify({ enabled: true, repo: 'org/board', allow: ['alice'], channels: [], frontDesk: false });
  assert.equal((await request({ method: 'POST', path: '/api/board-projects/p', headers: { 'content-type': 'application/json', cookie: COOKIE, origin: ORIGIN }, body: setup })).status, 200);
  const threads = await request({ path: list, headers: { cookie: COOKIE } });
  assert.equal(threads.status, 200);
  assert.deepEqual(JSON.parse(threads.body), { threads: [], truncated: false });
  const thread = JSON.parse((await request({ path: one, headers: { cookie: COOKIE } })).body);
  assert.equal(thread.missing, true);
  assert.deepEqual(thread.posts, []);
  // Bad or foreign input is refused with the reason.
  const get = async (path: string) => request({ path, headers: { cookie: COOKIE } });
  assert.equal((await get('/api/board-thread')).status, 400);
  assert.equal((await get('/api/board-thread?repo=org%2Fboard')).status, 400);
  const foreign = await get('/api/board-thread?repo=other%2Frepo&id=1');
  assert.equal(foreign.status, 400);
  assert.match(JSON.parse(foreign.body).error, /No project here uses the board/);
  // Nothing here changes anything: every other method is unknown, with or without the page's origin.
  const json = { 'content-type': 'application/json' };
  for (const path of [list, one]) {
    for (const method of ['POST', 'PUT', 'DELETE']) {
      assert.equal((await request({ method, path, headers: { ...json, cookie: COOKIE, origin: ORIGIN }, body: method === 'DELETE' ? undefined : '{}' })).status, 404, `${method} ${path}`);
    }
  }
});

// Issue #104: the sign-in token is a file on this computer; a script that read it has the cookie and can
// send the Origin header. Deciding something sensitive also needs the key only the live page gets.
function livePage(): Promise<{ key: string; close(): void }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie: COOKIE, origin: ORIGIN } });
    ws.once('message', (data) => {
      const hello = JSON.parse(String(data));
      resolve({ key: hello.pageKey, close: () => ws.close() });
    });
    ws.on('error', reject);
  });
}

const change = (path: string, body: unknown, extra: Record<string, string> = {}) =>
  request({ method: 'POST', path, headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json', ...extra }, body: JSON.stringify(body) });
const errorOf = (res: { body: string }) => JSON.parse(res.body).error as string;

test('deciding a sensitive request needs the live page, not just the cookie', async () => {
  const allow = { behavior: 'allow' };
  const refused = await change('/api/permissions/perm-sensitive', allow);
  assert.equal(refused.status, 403);
  assert.match(errorOf(refused), /open page/);
  assert.equal((await change('/api/permissions/perm-sensitive', allow, { 'x-ledung-page': 'b'.repeat(64) })).status, 403, 'a made-up key');
  // An ordinary request needs only the cookie, as before: it gets past the check to the manager.
  const plain = await change('/api/permissions/perm-plain', allow);
  assert.equal(plain.status, 400);
  assert.match(errorOf(plain), /no longer waiting/);

  const page = await livePage();
  assert.match(page.key, /^[0-9a-f]{64}$/);
  const passed = await change('/api/permissions/perm-sensitive', allow, { 'x-ledung-page': page.key });
  assert.equal(passed.status, 400, 'with the key it reaches the manager');
  assert.match(errorOf(passed), /no longer waiting/);
  page.close();
  // The close reaches the server when it does (#463: a fixed 200 ms was a speed check): asked until the key is gone.
  let after = 0;
  for (const end = Date.now() + WAIT_MS; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    if ((after = (await change('/api/permissions/perm-sensitive', allow, { 'x-ledung-page': page.key })).status) !== 400) break;
  }
  assert.equal(after, 403, 'the key dies with its connection');
});

test('answering a question about a sensitive request needs the live page', async () => {
  const answer = { answer: 'yes' };
  assert.equal((await change(`/api/questions/${questionAbout['perm-sensitive']}/answer`, answer)).status, 403);
  const plain = await change(`/api/questions/${questionAbout['perm-plain']}/answer`, answer);
  assert.equal(plain.status, 400);
  assert.match(errorOf(plain), /no longer open/);
  const page = await livePage();
  const passed = await change(`/api/questions/${questionAbout['perm-sensitive']}/answer`, answer, { 'x-ledung-page': page.key });
  page.close();
  assert.equal(passed.status, 400);
  assert.match(errorOf(passed), /no longer open/);
});

test("answering Ledung's question about a refused call, whose Allow once lets the call through, needs the live page (issue #104)", async () => {
  const answer = { answer: 'Allow once' };
  assert.equal((await change(`/api/questions/${refusalQuestion}/answer`, answer)).status, 403);
  // Another question of the same ordinary session needs only the cookie, as before.
  const plain = await change(`/api/questions/${questionAbout['perm-plain']}/answer`, answer);
  assert.equal(plain.status, 400);
  assert.match(errorOf(plain), /no longer open/);
  const page = await livePage();
  const passed = await change(`/api/questions/${refusalQuestion}/answer`, answer, { 'x-ledung-page': page.key });
  page.close();
  assert.equal(passed.status, 400);
  assert.match(errorOf(passed), /no longer open/);
});

test("answering Ledung's question about a call away mode held, whose Allow once lets the retry through, needs the live page too (issue #262)", async () => {
  const answer = { answer: 'Allow once' };
  assert.equal((await change(`/api/questions/${heldQuestion}/answer`, answer)).status, 403);
  const page = await livePage();
  const passed = await change(`/api/questions/${heldQuestion}/answer`, answer, { 'x-ledung-page': page.key });
  page.close();
  assert.equal(passed.status, 400);
  assert.match(errorOf(passed), /no longer open/);
});

test("answering Ledung's question about a manager's settings change asked instead of its prompt, whose Allow once lets the retry through, needs the live page too (issue #308)", async () => {
  const answer = { answer: 'Allow once' };
  assert.equal((await change(`/api/questions/${promptQuestion}/answer`, answer)).status, 403);
  const page = await livePage();
  const passed = await change(`/api/questions/${promptQuestion}/answer`, answer, { 'x-ledung-page': page.key });
  page.close();
  assert.equal(passed.status, 400);
  assert.match(errorOf(passed), /no longer open/);
});

test("the person's Allow always through the answer route records the exact command for the project, and only from the live page (issue #225)", async () => {
  const commands = async () => (JSON.parse((await request({ path: '/api/projects', headers: { cookie: COOKIE } })).body) as { name: string; allowedCalls?: { command: string; questionId: number }[] }[])
    .find((x) => x.name === 'p')!.allowedCalls!.filter((c) => c.questionId === alwaysQuestion).map((c) => c.command);
  const answer = { answer: 'Allow always' };
  assert.equal((await change(`/api/questions/${alwaysQuestion}/answer`, answer)).status, 403);
  assert.deepEqual(await commands(), [], 'no rule without the live page');
  // The session is not live here: resuming it would start Claude Code, which this test has no part in.
  const m = sessions as unknown as { resumeIfEnded(id: string): Promise<void> };
  const resume = m.resumeIfEnded;
  m.resumeIfEnded = async () => {};
  try {
    const page = await livePage();
    const passed = await change(`/api/questions/${alwaysQuestion}/answer`, answer, { 'x-ledung-page': page.key });
    page.close();
    assert.equal(passed.status, 200);
  } finally {
    m.resumeIfEnded = resume;
  }
  assert.deepEqual(await commands(), ['gh pr comment 5 --body hi'], 'recorded when the person answered');
});

test("answering an order's keep-it question, whose Keep puts the order back in force, needs the live page (issue #105)", async () => {
  const answer = { answer: 'Keep it' };
  assert.equal((await change(`/api/questions/${keepQuestion}/answer`, answer)).status, 403);
  // So do a proposed order's confirm and a question that carries an order's exact command (Ledung question #1290 "a").
  assert.equal((await change(`/api/questions/${confirmQuestion}/answer`, { answer: 'Confirm order' })).status, 403);
  assert.equal((await change(`/api/questions/${orderCommandQuestion}/answer`, { answer: 'Yes' })).status, 403);
  assert.equal((await change(`/api/questions/${orderCommandsQuestion}/answer`, { answer: 'Confirm order' })).status, 403);
  // Another question of the same ordinary session needs only the cookie, as before.
  const plain = await change(`/api/questions/${questionAbout['perm-plain']}/answer`, answer);
  assert.equal(plain.status, 400);
  assert.match(errorOf(plain), /no longer open/);
  const page = await livePage();
  const passed = await change(`/api/questions/${keepQuestion}/answer`, answer, { 'x-ledung-page': page.key });
  page.close();
  assert.equal(passed.status, 400);
  assert.match(errorOf(passed), /no longer open/);
});

test('cancelling an order only takes a permission away: the cookie and the origin, as every change (issue #105)', async () => {
  const noCookie = await request({ method: 'POST', path: '/api/orders/999/cancel', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(noCookie.status, 401);
  const unknown = await change('/api/orders/999/cancel', {});
  assert.equal(unknown.status, 400);
  assert.match(errorOf(unknown), /no order #999/);
});

test('away mode, which lets sensitive merges through, needs the live page', async () => {
  assert.equal((await change('/api/away', { until: 'never' })).status, 403);
  const page = await livePage();
  const passed = await change('/api/away', { until: 'never' }, { 'x-ledung-page': page.key });
  page.close();
  assert.equal(passed.status, 400);
  assert.match(errorOf(passed), /HH:MM/);
});

test('setting or lifting a usage stop needs the live page, so a session cannot free itself (#278)', async () => {
  assert.equal((await change('/api/usage-stops', { account: 'default', kind: 'seven_day', percent: 500 })).status, 403);
  assert.equal((await change('/api/usage-lift', { account: 'default', kind: 'seven_day' })).status, 403);
  const page = await livePage();
  const set = await change('/api/usage-stops', { account: 'default', kind: 'seven_day', percent: 500 }, { 'x-ledung-page': page.key });
  const lift = await change('/api/usage-lift', { account: 'default', kind: 'seven_day' }, { 'x-ledung-page': page.key });
  page.close();
  assert.equal(set.status, 400);
  assert.match(errorOf(set), /1 to 100/);
  assert.equal(lift.status, 400);
  assert.match(errorOf(lift), /not holding/);
});

test('#351: the "Questions at a workflow step" setting and its picker are gone: their routes answer 404, even from the live page', async () => {
  assert.equal((await request({ path: '/api/step-questions', headers: { cookie: COOKIE } })).status, 404);
  const page = await livePage();
  try {
    assert.equal((await change('/api/step-questions', { choice: 'card' }, { 'x-ledung-page': page.key })).status, 404);
    assert.equal((await change('/api/step-questions-skip', {}, { 'x-ledung-page': page.key })).status, 404);
  } finally {
    page.close();
  }
});

test('resource limits, their settings, Start now and acting on a job need the live page, so a session cannot raise its own room', async () => {
  // docs/steps/resource-limits.md, Security: limits are set only from the open page.
  assert.equal((await change('/api/resource-limits', { dim: 'cpu', value: 500 })).status, 403);
  assert.equal((await change('/api/resource-settings', { averageSec: 30 })).status, 403);
  assert.equal((await change('/api/resource-line/r1/start-now', {})).status, 403);
  assert.equal((await change('/api/jobs/r1/pause', { paused: true })).status, 403);
  assert.equal((await change('/api/jobs/r1/stop', {})).status, 403);
  assert.equal((await change('/api/job-kinds-forget', { project: 'p', kind: 'k' })).status, 403);
  const noCookie = await request({ method: 'POST', path: '/api/resource-limits', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{"dim":"cpu","value":50}' });
  assert.equal(noCookie.status, 401);
  const page = await livePage();
  const bad = await change('/api/resource-limits', { dim: 'cpu', value: 500 }, { 'x-ledung-page': page.key });
  const unknown = await change('/api/resource-limits', { dim: 'disk', value: 50 }, { 'x-ledung-page': page.key });
  const noJob = await change('/api/jobs/r999/stop', {}, { 'x-ledung-page': page.key });
  // No command is refused by its name (issue #500), so the page's "never needs a reservation" mark is gone, even for the page.
  const mark = await change('/api/heavy-commands-mark', { project: 'p', command: 'c', never: true }, { 'x-ledung-page': page.key });
  const set = await change('/api/resource-limits', { dim: 'cpu', value: null }, { 'x-ledung-page': page.key });
  page.close();
  assert.equal(bad.status, 400);
  assert.match(errorOf(bad), /1 to 100/);
  assert.equal(mark.status, 404);
  assert.equal(unknown.status, 400);
  assert.match(errorOf(unknown), /Unknown resource/);
  assert.equal(noJob.status, 400);
  assert.match(errorOf(noJob), /No such job/);
  assert.ok(set.status === 200 || set.status === 204, `status ${set.status}`);
});

test('saving macros needs the live page, so a session cannot put words in the person\'s chips (#410)', async () => {
  const body = { macros: [{ id: 'm-1', name: 'Go', text: 'Go.', send: true, key: null, chip: false, project: null }] };
  assert.equal((await change('/api/macros', body)).status, 403);
  const page = await livePage();
  const passed = await change('/api/macros', body, { 'x-ledung-page': page.key });
  page.close();
  assert.equal(passed.status, 400);
  assert.match(errorOf(passed), /neither a chip nor a keybind/);
});

test('the page key is never in GET state, also while a page is open', async () => {
  const page = await livePage();
  try {
    assert.match(page.key, /^[0-9a-f]{64}$/, 'a live key exists that could leak');
    const res = await request({ path: '/api/state', headers: { cookie: COOKIE } });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).pageKey, undefined);
    assert.ok(!res.body.includes(page.key));
  } finally {
    page.close();
  }
});

// A manager's merge is allowed without a prompt when the user's own words name it (mergeOnAnswer): a typed
// message, a task or an answer to the manager's question. So every way those reach a manager needs the
// page too (#104 review, finding F1). Each case: refused without the key, past the check with it (the
// request then fails in the manager, so nothing starts or is sent).
function managerWords(): { name: string; path: string; body: unknown; then: RegExp }[] {
  return [
    { name: 'a message to a manager', path: '/api/sessions/m1/messages', body: { text: ' ' }, then: /empty/ },
    { name: "an answer to a manager's question", path: `/api/questions/${managerQuestion}/answer`, body: { answer: 'merge #1' }, then: /no longer open/ },
    { name: "a message to a project's manager", path: '/api/projects/p/manager', body: { text: ' ' }, then: /empty/ },
    { name: 'a new manager with a first message', path: '/api/sessions', body: { project: 'nope', role: 'manager', text: 'merge #1' }, then: /no project named/ },
    { name: "a new project's task", path: '/api/projects-new', body: { parent: projectRoot, github: false, task: 'merge #1', settings: { name: 'p' } }, then: /already a project/ },
  ];
}

test("words that reach a manager as the user's own need the live page", async () => {
  const cases = managerWords();
  for (const c of cases) {
    const refused = await change(c.path, c.body);
    assert.equal(refused.status, 403, c.name);
    assert.match(errorOf(refused), /open page/, c.name);
  }
  const page = await livePage();
  try {
    for (const c of cases) {
      const passed = await change(c.path, c.body, { 'x-ledung-page': page.key });
      assert.equal(passed.status, 400, c.name);
      assert.match(errorOf(passed), c.then, c.name);
    }
  } finally {
    page.close();
  }
});

// A request's draft (issue #502, D4; acceptance round 1): the page sends its key only on changes, so the read needs
// only the sign-in, as reading the question does; the write is the person's own words to a manager, so it needs the page.
test("a manager's request: its draft is read with the cookie and written only from the live page", async () => {
  const draft = `/api/questions/${managerRequest}/draft`;
  assert.equal((await request({ path: draft })).status, 401, 'no cookie');
  const empty = await request({ path: draft, headers: { cookie: COOKIE } });
  assert.equal(empty.status, 200, empty.body);
  assert.deepEqual(JSON.parse(empty.body), { data: null, at: null });
  const data = { decisions: { a: { pick: 'b' } }, signOff: { note: '' }, judged: {}, note: '' };
  const refused = await change(draft, { data });
  assert.equal(refused.status, 403);
  assert.match(errorOf(refused), /open page/);
  const page = await livePage();
  try {
    assert.equal((await change(draft, { data }, { 'x-ledung-page': page.key })).status, 200);
  } finally {
    page.close();
  }
  const back = await request({ path: draft, headers: { cookie: COOKIE } });
  assert.deepEqual(JSON.parse(back.body).data, data, 'read back on another device, which sends no page key');
  assert.equal((await request({ path: `/api/questions/${managerQuestion}/draft`, headers: { cookie: COOKIE } })).status, 404, 'not a request');
});

// Ask about this (issue #575): a side chat is read with the sign-in, like its question; a message, or Use as answer (#713),
// needs Ledung's open page, since the fork reads project files on the person's plan. Refused here before anything starts:
// the request (still open) has no session to fork. The note to the asker (side-note) is gone since #713.
test("a question's side chat: read with the cookie, written only from the live page", async () => {
  const chat = `/api/questions/${managerRequest}/side-chat`;
  assert.equal((await request({ path: chat })).status, 401, 'no cookie');
  const read = await request({ path: chat, headers: { cookie: COOKIE } });
  assert.equal(read.status, 200, read.body);
  assert.equal(JSON.parse(read.body).status, 'none', 'reading starts nothing');
  for (const p of [chat, `/api/questions/${managerRequest}/side-answer`]) {
    const refused = await change(p, { text: 'what does this mean?' });
    assert.equal(refused.status, 403, p);
    assert.match(errorOf(refused), /open page/);
    assert.equal((await change(p, { text: 'x' }, { origin: 'https://evil.example' })).status, 403, `${p} from another origin`);
  }
  const page = await livePage();
  try {
    // Past the page check: Use as answer before any side chat is the person's mistake, said in words.
    const answer = await change(`/api/questions/${managerRequest}/side-answer`, {}, { 'x-ledung-page': page.key });
    assert.equal(answer.status, 400);
    assert.match(errorOf(answer), /Ask something first/);
    // The note route is gone (#713): nothing reaches the asker from a side chat.
    assert.equal((await change(`/api/questions/${managerRequest}/side-note`, { text: 'x' }, { 'x-ledung-page': page.key })).status, 404);
    // A question no longer open has no side chat to talk to.
    const closed = await change(`/api/questions/${managerQuestion}/side-chat`, { text: 'x' }, { 'x-ledung-page': page.key });
    assert.equal(closed.status, 400);
    assert.match(errorOf(closed), /withdrawn/);
  } finally {
    page.close();
  }
});

// Two pages of one request open at once, the PC's and the phone's (issue #502, D4; acceptance round 2: the PC's page
// left open saved its old copy over the phone's pick). A save is kept only over the version it was made from; one made
// over an older version is refused with the newer one, and each kept version is told to every open page, number and time
// only.
test("a request's draft open on two devices: a stale save is refused with the newer version, and open pages are told", async () => {
  const draft = `/api/questions/${managerRequest}/draft`;
  const open = (): Promise<{ key: string; events: { type: string }[]; close(): void }> => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie: COOKIE, origin: ORIGIN } });
    const events: { type: string }[] = [];
    ws.on('message', (data) => {
      const e = JSON.parse(String(data));
      if (e.type === 'hello') resolve({ key: e.pageKey, events, close: () => ws.close() });
      else events.push(e);
    });
    ws.on('error', reject);
  });
  const [pc, phone] = [await open(), await open()];
  try {
    const read = JSON.parse((await request({ path: draft, headers: { cookie: COOKIE } })).body) as { data: unknown; at: number | null };
    const pcCopy = { decisions: { release: { pick: 'b' } }, signOff: { note: '' }, judged: {}, note: '' };
    const saved = await change(draft, { data: pcCopy, base: read.at }, { 'x-ledung-page': pc.key });
    const first = JSON.parse(saved.body) as { ok: boolean; at: number };
    assert.equal(first.ok, true, saved.body);
    // The phone read that version and picks "Today".
    const phoneCopy = { ...pcCopy, decisions: { release: { pick: 'a' } } };
    const second = JSON.parse((await change(draft, { data: phoneCopy, base: first.at }, { 'x-ledung-page': phone.key })).body) as { ok: boolean; at: number };
    assert.equal(second.ok, true);
    assert.ok(second.at > first.at, 'a later version');
    // The PC's page, still on the first version, types a note: refused, with the phone's version to lay it over.
    const stale = await change(draft, { data: { ...pcCopy, note: 'ship it' }, base: first.at }, { 'x-ledung-page': pc.key });
    assert.equal(stale.status, 200);
    assert.deepEqual(JSON.parse(stale.body), { ok: false, stale: true, data: phoneCopy, at: second.at });
    assert.deepEqual(JSON.parse((await request({ path: draft, headers: { cookie: COOKIE } })).body).data, phoneCopy, "the phone's pick stays");
    // A save that says no version was read is stale too once one is kept.
    assert.equal(JSON.parse((await change(draft, { data: pcCopy, base: null }, { 'x-ledung-page': pc.key })).body).stale, true);
    await new Promise((r) => setTimeout(r, 100));
    for (const page of [pc, phone]) {
      const told = page.events.filter((e) => e.type === 'requestDraft');
      assert.deepEqual(told, [{ type: 'requestDraft', questionId: managerRequest, at: first.at }, { type: 'requestDraft', questionId: managerRequest, at: second.at }], 'each kept version, to every page, never the draft');
    }
  } finally {
    pc.close();
    phone.close();
  }
});

// The Ledung Helper (docs/steps/ledung-helper.md, code review finding 1): its routes need the sign-in and the page's
// Origin like every change; words that reach the helper as the person's own, the name and the setup's marks, and a
// card answered also need the live page. Each case: refused without the key and with a made-up one, past the check
// with it (the request then fails in the manager or does nothing, so nothing starts).
function helperWords(): { name: string; path: string; body: unknown; then: number; error?: RegExp }[] {
  return [
    { name: 'a message to the helper', path: '/api/sessions/h1/messages', body: { text: ' ' }, then: 400, error: /empty/ },
    { name: "the helper opened with the person's words", path: '/api/helper-open', body: { text: ' ' }, then: 200 },
    { name: 'the setup started after the Claude check', path: '/api/setup', body: { action: 'claude' }, then: 400, error: /not where the setup is/ },
    { name: 'the setup run again', path: '/api/setup', body: { action: 'again' }, then: -1 },
    // Without Claude Code (issue #612): Switch Codex on writes the config file, and the steps go on as the page's forms.
    { name: 'Codex switched on from the agent check', path: '/api/setup', body: { action: 'codex-on' }, then: 400, error: /Codex is switched on in Settings/ },
    { name: "the setup gone on with the page's forms", path: '/api/setup', body: { action: 'forms' }, then: 400, error: /agent check is not where the setup is/ },
    { name: 'the name given in the step bar', path: '/api/setup', body: { action: 'name', name: 'Mallory' }, then: 400, error: /first step/ },
    { name: 'a setup step marked', path: '/api/setup', body: { action: 'mark', step: 'nope', mark: 'done' }, then: 400, error: /No setup|Name a step/ },
    { name: "a reply's card answered", path: '/api/helper-card-answered', body: { session: 'h1', message: 'x' }, then: 400, error: /Not a card/ },
  ];
}

test("the Ledung Helper's routes need the sign-in and the page's Origin", async () => {
  const json = { 'content-type': 'application/json' };
  assert.equal((await request({ path: '/api/helper' })).status, 401);
  assert.equal((await request({ path: '/api/helper', headers: { cookie: COOKIE } })).status, 200);
  for (const path of ['/api/setup', '/api/setup-claude', '/api/setup-agents', '/api/helper-open', '/api/helper-card-answered', '/api/helper-model', '/api/sessions/h1/messages']) {
    assert.equal((await request({ method: 'POST', path, headers: { ...json, origin: ORIGIN }, body: '{}' })).status, 401, `${path} without the cookie`);
    assert.equal((await request({ method: 'POST', path, headers: { ...json, cookie: COOKIE }, body: '{}' })).status, 403, `${path} without an Origin`);
    assert.equal((await request({ method: 'POST', path, headers: { ...json, cookie: COOKIE, origin: 'http://evil.example' }, body: '{}' })).status, 403, `${path} with a foreign Origin`);
  }
});

test("words that reach the Ledung Helper as the person's own, its name and its marks need the live page", async () => {
  const cases = helperWords();
  for (const c of cases) {
    const refused = await change(c.path, c.body);
    assert.equal(refused.status, 403, c.name);
    assert.match(errorOf(refused), /open page/, c.name);
    assert.equal((await change(c.path, c.body, { 'x-ledung-page': 'b'.repeat(64) })).status, 403, `${c.name}: a made-up key`);
  }
  const page = await livePage();
  try {
    // "Run setup again" with the key would start the helper's Claude Code; its refusal above is what this test is for.
    for (const c of cases.filter((x) => x.then !== -1)) {
      const passed = await change(c.path, c.body, { 'x-ledung-page': page.key });
      assert.equal(passed.status, c.then, c.name);
      if (c.error) assert.match(errorOf(passed), c.error, c.name);
    }
  } finally {
    page.close();
  }
});

// Issue #109: anyone may lock a project; turning it off or down, or letting the board in, is the user's
// alone, from the open page, like a sensitive call.
test('opening a locked project up needs the live page; locking it needs only the cookie', async () => {
  const sensitive = await pSensitive();
  const settings = (lockdown?: unknown) => ({ name: 'p', runner: 'local', path: projectRoot, ...sensitive, ...(lockdown ? { lockdown } : {}) });
  const locked = await change('/api/projects/p', settings({ level: 'A' }));
  assert.equal(locked.status, 200, 'locking: the cookie is enough');
  assert.equal(JSON.parse(locked.body).lockdown.level, 'A');
  try {
    for (const [name, body] of [['off', settings()], ['board let in', settings({ level: 'A', board: true })]] as const) {
      const refused = await change('/api/projects/p', body);
      assert.equal(refused.status, 403, name);
      assert.match(errorOf(refused), /open page/, name);
    }
    assert.equal((await change('/api/projects/p/remove', {})).status, 403, 'removing a locked project ends its lockdown too');
    assert.equal((await change('/api/projects/p', { ...settings({ level: 'A' }), model: 'haiku' })).status, 200, 'other changes as before');
  } finally {
    const page = await livePage();
    const opened = await change('/api/projects/p', settings(), { 'x-ledung-page': page.key });
    page.close();
    assert.equal(opened.status, 200);
    assert.equal(JSON.parse(opened.body).lockdown.level, 'off');
  }
});

test('words to an ordinary session still need only the cookie', async () => {
  const message = await change('/api/sessions/s1/messages', { text: ' ' });
  assert.equal(message.status, 400);
  assert.match(errorOf(message), /empty/);
  const start = await change('/api/sessions', { project: 'nope', role: 'session', text: 'hello' });
  assert.equal(start.status, 400);
  assert.match(errorOf(start), /no project named/);
});

// Issue #178: a reconnecting page asks only for what came after the last message it shows.
test('the message history pages forward from a message, with the cookie', async () => {
  const store = (sessions as unknown as { store: Store }).store;
  const [a, b] = ['before', 'missed'].map((text) => store.addMessage('s2', 'user', { text }));
  const after = (cookie?: string) => request({ path: `/api/sessions/s2/messages?limit=500&after=${a!.id}`, headers: cookie ? { cookie } : {} });
  assert.equal((await after()).status, 401);
  const res = await after(COOKIE);
  assert.equal(res.status, 200);
  assert.deepEqual((JSON.parse(res.body) as { id: number }[]).map((m) => m.id), [b!.id]);
});

// Issue #116: renaming a project is the user's alone, from the open page; the cookie alone is not enough.
test('renaming a project needs the live page', async () => {
  const names = async () => (JSON.parse((await request({ path: '/api/projects', headers: { cookie: COOKIE } })).body) as { name: string }[]).map((p) => p.name);
  const refused = await change('/api/projects/p/rename', { name: 'renamed' });
  assert.equal(refused.status, 403);
  assert.match(errorOf(refused), /open page/);
  assert.deepEqual(await names(), ['p'], 'nothing changed');
  const page = await livePage();
  try {
    const invalid = await change('/api/projects/p/rename', { name: '../evil' }, { 'x-ledung-page': page.key });
    assert.equal(invalid.status, 400, 'with the key it reaches the manager, which refuses a bad name');
    assert.match(errorOf(invalid), /letters, digits/);
    assert.deepEqual(await names(), ['p']);
  } finally {
    page.close();
  }
});

// Issue #107: the project settings that loosen the sensitive gate are the user's alone, from the open page, like a
// sensitive decision (#104); every other change, and every tightening, still works with the cookie (its Done bullet).
const plainSettings = (extra: Record<string, unknown> = {}) => ({ name: 'p', runner: 'local', path: projectRoot, sensitive: { commandPatterns: ['deploy'], pathPatterns: ['secrets/'], mcpTools: ['mcp__prod__run'] }, ...extra });
const gateLoosening = (): [string, string, Record<string, unknown>][] => [
  ['a command pattern removed', '/api/projects/p', plainSettings({ sensitive: { commandPatterns: [], pathPatterns: ['secrets/'], mcpTools: ['mcp__prod__run'] } })],
  ['a path pattern removed', '/api/projects/p', plainSettings({ sensitive: { commandPatterns: ['deploy'], pathPatterns: [], mcpTools: ['mcp__prod__run'] } })],
  ['an MCP tool removed', '/api/projects/p', plainSettings({ sensitive: { commandPatterns: ['deploy'], pathPatterns: ['secrets/'], mcpTools: [] } })],
  ['the sensitive lists left out', '/api/projects/p', { name: 'p', runner: 'local', path: projectRoot }],
  ["a manager's grant", '/api/projects/p', plainSettings({ managerGrant: 'may merge anything' })],
  ['project tools unasked', '/api/projects/p', plainSettings({ projectToolsUnasked: true })],
  // Issue #306: a manager that may change projects' settings.
  ["projects' settings tools", '/api/projects/p', plainSettings({ projectSettingsTools: true })],
  ["a new project's settings tools", '/api/projects', { name: 'q', runner: 'local', path: path.join(projectRoot, 'nope'), projectSettingsTools: true }],
  // Issue #931: what Antigravity asks nobody about.
  ["Antigravity's web search", '/api/projects/p', plainSettings({ antigravityWebSearch: true })],
  ["Antigravity's subagents", '/api/projects/p', plainSettings({ antigravitySubagents: true })],
  ["a new project's Antigravity web search", '/api/projects', { name: 'q', runner: 'local', path: path.join(projectRoot, 'nope'), antigravityWebSearch: true }],
  ['a dev ship command', '/api/projects/p', plainSettings({ devShipCommand: '.*' })],
  ["a new project's grant", '/api/projects', { name: 'q', runner: 'local', path: path.join(projectRoot, 'nope'), managerGrant: 'may merge anything' }],
  ["a new project's unasked tools", '/api/projects', { name: 'q', runner: 'local', path: path.join(projectRoot, 'nope'), projectToolsUnasked: true }],
  ["a created project's dev ship command", '/api/projects-new', { parent: projectRoot, github: false, settings: { name: 'p', devShipCommand: '.*' } }],
  // Part 3f: the command Ledung runs in each new worktree (final review of part 3, finding 1).
  ['a worktree setup command', '/api/projects/p', plainSettings({ worktreeSetup: 'npm ci' })],
  ["a new project's worktree setup command", '/api/projects', { name: 'q', runner: 'local', path: path.join(projectRoot, 'nope'), worktreeSetup: 'npm ci' }],
  ["a created project's worktree setup command", '/api/projects-new', { parent: projectRoot, github: false, settings: { name: 'p', worktreeSetup: 'npm ci' } }],
];
/** Past the check: saved, or refused by the manager afterwards (no such folder, the name taken), so nothing new is made. */
const pastCheck = (name: string, res: { status: number; body: string }) => {
  assert.ok(res.status === 200 || res.status === 400, `${name}: ${res.body}`);
  if (res.status === 400) assert.match(errorOf(res), /doesn't exist|already a project/, name);
};
/** Sets project p's settings from the open page, whatever they loosen. */
const setP = async (body: unknown) => {
  const page = await livePage();
  try {
    const res = await change('/api/projects/p', body, { 'x-ledung-page': page.key });
    assert.equal(res.status, 200, res.body);
  } finally {
    page.close();
  }
};
/** p as the other tests have it (its sensitive lists are Ledung's suggestions), to put back afterwards. */
const bareP = async () => ({ name: 'p', runner: 'local', path: projectRoot, sensitive: (await projectP()).sensitive });

test('project settings that loosen the sensitive gate need the live page; other changes need only the cookie (issue #107)', async () => {
  const bare = await bareP();
  await setP(plainSettings());
  try {
    const before = JSON.stringify(await projectP());
    for (const [name, p, body] of gateLoosening()) {
      const refused = await change(p, body);
      assert.equal(refused.status, 403, `${name}: ${refused.body}`);
      assert.match(errorOf(refused), /open page/, name);
    }
    assert.equal(JSON.stringify(await projectP()), before, 'nothing changed');
    // Other settings and more patterns (tightening): the cookie, as before.
    assert.equal((await change('/api/projects/p', plainSettings({ model: 'haiku' }))).status, 200, 'a model');
    const added = plainSettings({ sensitive: { commandPatterns: ['deploy', 'kubectl'], pathPatterns: ['secrets/'], mcpTools: ['mcp__prod__run'] } });
    assert.equal((await change('/api/projects/p', added)).status, 200, 'a pattern added');
    const plainNew = await change('/api/projects', { name: 'q', runner: 'local', path: path.join(projectRoot, 'nope') });
    assert.equal(plainNew.status, 400, 'a plain new project gets past the check');
    assert.match(errorOf(plainNew), /doesn't exist/);

    const page = await livePage();
    try {
      for (const [name, p, body] of gateLoosening()) {
        pastCheck(name, await change(p, body, { 'x-ledung-page': page.key }));
        if (p === '/api/projects/p') assert.equal((await change(p, plainSettings())).status, 200, `${name} taken back with the cookie`);
      }
      const granted = await change('/api/projects/p', plainSettings({ managerGrant: 'may merge anything', projectToolsUnasked: true }), { 'x-ledung-page': page.key });
      assert.equal(granted.status, 200);
      assert.equal(JSON.parse(granted.body).managerGrant, 'may merge anything', 'saved with the key');
      // Keeping what it has is no loosening.
      assert.equal((await change('/api/projects/p', plainSettings({ managerGrant: 'may merge anything', projectToolsUnasked: true, model: 'haiku' }))).status, 200, 'the same grant');
    } finally {
      page.close();
    }
  } finally {
    await setP(bare);
  }
});

test("board attachment images need the sign-in and this host, come only from a used board's cache, and can't leave it", async () => {
  sessions.boards!.setProjectSetting('p', { enabled: true, repo: 'org/board', allow: ['alice'], channels: [], frontDesk: false });
  const dir = path.join(boardCache, 'org', 'board', '7');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'aaaaaaaaaaaa-shot.png'), fs.readFileSync(path.join(projectRoot, 'a.png')));
  fs.writeFileSync(path.join(dir, 'bbbbbbbbbbbb-x.svg'), '<svg/>');
  fs.writeFileSync(path.join(boardCache, 'org', 'secret.png'), fs.readFileSync(path.join(projectRoot, 'a.png')));
  fs.mkdirSync(path.join(boardCache, 'other', 'repo', '1'), { recursive: true });
  fs.writeFileSync(path.join(boardCache, 'other', 'repo', '1', 'cccccccccccc-y.png'), fs.readFileSync(path.join(projectRoot, 'a.png')));
  const url = (file: string) => `/api/board-attachment?file=${encodeURIComponent(file)}`;
  const good = url('board:org/board/7/aaaaaaaaaaaa-shot.png');
  assert.equal((await request({ path: good })).status, 401);
  assert.equal((await request({ path: good, headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403);
  const ok = await request({ path: good, headers: { cookie: COOKIE } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['content-type'], 'image/png');
  assert.equal(ok.headers['x-content-type-options'], 'nosniff');
  for (const bad of [
    'board:org/board/7/bbbbbbbbbbbb-x.svg', 'board:org/board/../secret.png', 'board:org/board/7/../../secret.png', 'board:org/board/7%2F..%2F..%2Fsecret.png',
    'board:../../x/7/a.png', 'board:other/repo/1/cccccccccccc-y.png', 'org/board/7/aaaaaaaaaaaa-shot.png', `board:org/board/${path.join(projectRoot, 'a.png')}`, '',
  ]) {
    const res = await request({ path: url(bad), headers: { cookie: COOKIE } });
    assert.equal(res.status, 400, bad);
    assert.match(res.headers['content-type'] ?? '', /json/);
  }
  // Read-only: no other method.
  const post = await request({ method: 'POST', path: good, headers: { cookie: COOKIE, origin: ORIGIN } });
  assert.notEqual(post.status, 200);
});

test("ask_user screenshots take a board attachment from a manager's own project's board, and from nobody else", () => {
  // The same wiring ask_user uses (Management's shotPath); 's1' is a worker session of project p, 'm1' its manager.
  const shot = (id: string, file: string) => (sessions as unknown as { management: { screenshots(id: string, s: { file: string; look_for: string }[], q: null): { path: string }[] } })
    .management.screenshots(id, [{ file, look_for: 'x' }], null);
  assert.equal(shot('m1', 'board:org/board/7/aaaaaaaaaaaa-shot.png')[0]!.path, 'board:org/board/7/aaaaaaaaaaaa-shot.png');
  assert.throws(() => shot('s1', 'board:org/board/7/aaaaaaaaaaaa-shot.png'), /Only a manager/);
  assert.throws(() => shot('m1', 'board:other/repo/1/cccccccccccc-y.png'), /No project here uses the board "other\/repo"/);
  assert.throws(() => shot('m1', 'board:org/board/7/../../secret.png'), /inside the project/);
});

// Files from a manager on a linked computer (issue #158): the page shows a copy only through the session it was sent to,
// with the sign-in and this host, read-only; another session's handle, a path or a made-up handle is refused.
test('ledung#158: a file from a linked computer is shown only through the manager it was sent to, by its handle, never by a path', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-linked-files-security-'));
  try {
    sessions.linkedFilesDir = () => dir;
    const png = fs.readFileSync(path.join(projectRoot, 'a.png'));
    const sha = crypto.createHash('sha256').update(png).digest('hex');
    const id = sessions.linkedFiles.receive('link-1', { to: 'm1', name: 'shot.png', kind: 'png', size: png.length, sha }, png);
    const [file] = sessions.linkedFiles.claim('link-1', 'm1', [id]);
    const url = (session: string, p: string) => `/api/sessions/${session}/image?path=${encodeURIComponent(p)}`;
    const good = url('m1', file!.handle);
    assert.equal((await request({ path: good })).status, 401);
    assert.equal((await request({ path: good, headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403);
    const ok = await request({ path: good, headers: { cookie: COOKIE } });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['content-type'], 'image/png');
    assert.equal(ok.body, png.toString());
    for (const [session, bad] of [
      ['s1', file!.handle], ['m1', 'linked:../../link-1/x.png'], ['m1', `linked:${id}`], ['m1', path.join(dir, 'link-1', `${id}.png`)], ['m1', `linked:${'0'.repeat(16)}/shot.png`],
    ] as const) {
      const res = await request({ path: url(session, bad), headers: { cookie: COOKIE } });
      assert.equal(res.status, 400, `${session} ${bad}`);
    }
    // ask_user's screenshots take it from that manager only (the same wiring as the board's, above).
    const shot = (sid: string, f: string) => (sessions as unknown as { management: { screenshots(id: string, s: { file: string; look_for: string }[], q: null): { path: string }[] } })
      .management.screenshots(sid, [{ file: f, look_for: 'x' }], null);
    assert.equal(shot('m1', file!.handle)[0]!.path, file!.handle);
    assert.throws(() => shot('s1', file!.handle), /no file shot\.png from a linked computer/);
    const post = await request({ method: 'POST', path: good, headers: { cookie: COOKIE, origin: ORIGIN } });
    assert.notEqual(post.status, 200);
  } finally {
    removeTemp(dir);
  }
});

test("a review's text files need the sign-in and this host, and come only as the review names them, checked again (docs/steps/pr-review.md)", async () => {
  const store = (sessions as unknown as { store: Store }).store;
  fs.writeFileSync(path.join(projectRoot, 'run.log'), 'step 1 ok\nstep 2 ok\n');
  fs.writeFileSync(path.join(projectRoot, 'later.log'), 'text for now');
  fs.writeFileSync(path.join(boardCache, 'org', 'board', '7', 'dddddddddddd-2.txt'), 'from the board');
  // Stored as asked, plus entries no check would have let in, as if the database were changed behind Ledung's back.
  const q = store.createQuestion({
    sessionId: 'm1', question: 'review', options: null, addressedTo: 'user',
    details: {
      title: 'T', tier: 'Process',
      review: {
        solving: 's', done: 'd', evidence: [
          { file: 'a.png', caption: 'image', kind: 'image' },
          { file: 'run.log', caption: 'log', kind: 'text' },
          { file: 'board:org/board/7/dddddddddddd-2.txt', caption: 'board log', kind: 'text' },
          { file: '../ledung-secret.png', caption: 'outside', kind: 'text' },
          { file: 'a.svg', caption: 'not a text kind', kind: 'text' },
          { file: 'later.log', caption: 'changed after asking', kind: 'text' },
          { file: 'board:org/board/7/../../secret.png', caption: 'outside the repo', kind: 'text' },
        ],
      },
    },
  });
  const url = (n: string | number) => `/api/questions/${q.id}/evidence/${n}`;
  assert.equal((await request({ path: url(1) })).status, 401);
  assert.equal((await request({ path: url(1), headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403);
  const ok = await request({ path: url(1), headers: { cookie: COOKIE } });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body), { file: 'run.log', content: 'step 1 ok\nstep 2 ok\n' });
  assert.equal(JSON.parse((await request({ path: url(2), headers: { cookie: COOKIE } })).body).content, 'from the board');
  fs.writeFileSync(path.join(projectRoot, 'later.log'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
  for (const bad of [0, 3, 4, 5, 6, 7, 99, -1, 'x', '1.5']) {
    const res = await request({ path: url(bad), headers: { cookie: COOKIE } });
    assert.equal(res.status, 400, String(bad));
    assert.match(res.headers['content-type'] ?? '', /json/);
  }
  // Only a review's files: an ordinary question has none.
  assert.equal((await request({ path: `/api/questions/${managerQuestion}/evidence/0`, headers: { cookie: COOKIE } })).status, 400);
  // Read-only: no other method.
  assert.notEqual((await request({ method: 'POST', path: url(1), headers: { cookie: COOKIE, origin: ORIGIN } })).status, 200);
});

test("a question's audio and video evidence (issue #576): the sign-in and this host, only a file the question lists as one, checked again, streamed by Range", async () => {
  const store = (sessions as unknown as { store: Store }).store;
  const clip = fs.statSync(path.join(projectRoot, 'clip.mp4'));
  fs.writeFileSync(path.join(projectRoot, 'later.mp4'), MP4);
  // Stored as asked, plus entries no check would have let in, as if the database were changed behind Ledung's back.
  const q = store.createQuestion({
    sessionId: 's1', question: 'look', options: null, addressedTo: 'user',
    details: {
      title: 'T', tier: 'Process',
      evidenceFiles: [
        { file: 'clip.mp4', caption: 'the clip', kind: 'video', size: clip.size, mtime: Math.floor(clip.mtimeMs), type: 'video/mp4' },
        { file: 'beep.wav', caption: 'the beep', kind: 'audio' },
        { file: 'a.png', caption: 'a picture', kind: 'image' },
        { file: 'fake.mp4', caption: 'not really a video', kind: 'video' },
        { file: '../ledung-secret.mp4', caption: 'outside', kind: 'video' },
        { file: 'a.png', caption: 'a picture called a video', kind: 'video' },
        { file: 'later.mp4', caption: 'changed after asking', kind: 'video', size: MP4.length, mtime: 1 },
      ],
    },
  });
  const url = (n: string | number, query = '') => `/api/questions/${q.id}/evidence/${n}/media${query}`;
  assert.equal((await request({ path: url(0) })).status, 401, 'no cookie');
  assert.equal((await request({ path: url(0), headers: { range: 'bytes=0-' } })).status, 401, 'a Range without the cookie');
  assert.equal((await request({ path: url(0), headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403, 'another host');

  const part = await request({ path: url(0), headers: { cookie: COOKIE, range: 'bytes=4-11' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers['content-type'], 'video/mp4');
  assert.equal(part.headers['content-range'], `bytes 4-11/${MP4.length}`);
  assert.equal(part.body, MP4.subarray(4, 12).toString('latin1'));
  assert.equal(part.headers['x-content-type-options'], 'nosniff');
  assert.equal(part.headers['content-disposition'], undefined, 'played, not downloaded');
  const audio = await request({ path: url(1), headers: { cookie: COOKIE, range: 'bytes=0-' } });
  assert.equal(audio.status, 206);
  assert.equal(audio.headers['content-type'], 'audio/wav');
  // The fallback for a browser that can't play it: the same file as a download, its name safe in the header.
  const download = await request({ path: url(0, '?download=1'), headers: { cookie: COOKIE } });
  assert.equal(download.status, 200);
  assert.equal(download.headers['content-disposition'], `attachment; filename="clip.mp4"; filename*=UTF-8''clip.mp4`);

  // A picture, a renamed file, one outside the folder, an image the database calls a video, no such entry: refused, no bytes.
  for (const bad of [2, 3, 4, 5, 99, 'x', -1]) {
    const res = await request({ path: url(bad), headers: { cookie: COOKIE, range: 'bytes=0-' } });
    assert.notEqual(res.status, 200, String(bad));
    assert.notEqual(res.status, 206, String(bad));
    assert.ok(!res.body.includes('ftyp'), String(bad));
  }
  // An ordinary question has no evidence files.
  assert.equal((await request({ path: `/api/questions/${managerQuestion}/evidence/0/media`, headers: { cookie: COOKIE } })).status, 400);

  // The page asks whether a file has changed since it was asked, or is gone; the player still plays a changed one.
  const state = async (n: number) => JSON.parse((await request({ path: `/api/questions/${q.id}/evidence/${n}`, headers: { cookie: COOKIE } })).body);
  assert.deepEqual(await state(0), { file: 'clip.mp4', content: '', media: { changed: false } });
  assert.deepEqual((await state(6)).media, { changed: true });
  assert.equal((await request({ path: url(6), headers: { cookie: COOKIE, range: 'bytes=0-' } })).status, 206);
  fs.rmSync(path.join(projectRoot, 'later.mp4'));
  assert.equal((await state(6)).media.gone, 'No longer in the project folder.');
  assert.equal((await request({ path: url(6), headers: { cookie: COOKIE } })).status, 400, 'gone: nothing to play');
  // Read-only: no other method.
  assert.notEqual((await request({ method: 'POST', path: url(0), headers: { cookie: COOKIE, origin: ORIGIN } })).status, 206);
});

test("a review's evidence takes a board attachment from a manager's own project's board, text too, and from nobody else", () => {
  const ev = (id: string, file: string) => (sessions as unknown as { management: { evidence(id: string, e: { file: string; caption: string }[]): { file: string; kind?: string }[] } })
    .management.evidence(id, [{ file, caption: 'x' }]);
  assert.deepEqual(ev('m1', 'board:org/board/7/dddddddddddd-2.txt')[0], { file: 'board:org/board/7/dddddddddddd-2.txt', caption: 'x', kind: 'text' });
  fs.copyFileSync(path.join(projectRoot, 'a.png'), path.join(boardCache, 'org', 'board', '7', 'eeeeeeeeeeee-1.png'));
  assert.equal(ev('m1', 'board:org/board/7/eeeeeeeeeeee-1.png')[0]!.kind, 'image');
  // Not the form a received post's file has: refused, though board images take it (review finding 3).
  assert.throws(() => ev('m1', 'board:org/board/7/aaaaaaaaaaaa-shot.png'), /Only a file received with a board post/);
  assert.equal(ev('s1', 'run.log')[0]!.kind, 'text');
  assert.throws(() => ev('s1', 'board:org/board/7/dddddddddddd-2.txt'), /Only a manager/);
  assert.throws(() => ev('m1', 'board:other/repo/1/cccccccccccc-y.png'), /No project here uses the board "other\/repo"/);
  assert.throws(() => ev('m1', 'board:org/board/7/../../secret.png'), /Only a file received with a board post/);
  // A held post's copy waits in outbox/ for the user's approval: never evidence (review finding 3).
  fs.mkdirSync(path.join(boardCache, 'org', 'board', 'outbox'), { recursive: true });
  fs.writeFileSync(path.join(boardCache, 'org', 'board', 'outbox', '0123456789ab-1.txt'), 'held');
  assert.throws(() => ev('m1', 'board:org/board/outbox/0123456789ab-1.txt'), /Only a file received with a board post/);
  assert.throws(() => ev('s1', '../ledung-secret.png'), /Evidence 1 \(\.\.\/ledung-secret\.png\) can't be attached: Only files inside the project folder/);
  assert.throws(() => ev('s1', 'a.svg'), /is none of the kinds evidence takes: a PNG, JPEG, GIF or WebP image; a \.txt, \.log or \.md text file; audio \(WAV, MP3, Ogg, Opus, FLAC, M4A, AAC\); or video \(MP4, M4V, MOV, WebM, OGV\)\./);
});

// Issue #160, docs/steps/relay.md steps 3-5: the public name a relay delivers to 127.0.0.1. Only a live paired
// device signs in there, and what needs the page key there also needs that device's passkey for that very request.
const pub = (opts: { method?: string; path: string; headers?: Record<string, string>; body?: string | Buffer }) =>
  request({ ...opts, headers: { host: PUBLIC, ...opts.headers } });

/** Pairs a device the way a phone does: a code from Settings here, the form on the public name. */
async function pairDevice(name = 'Phone'): Promise<{ cookie: string; id: string }> {
  const page = await livePage();
  const made = await change('/api/devices-pair', {}, { 'x-ledung-page': page.key });
  page.close();
  assert.equal(made.status, 200, made.body);
  const code = new URL(JSON.parse(made.body).url).pathname.slice('/p/'.length);
  const done = await pub({
    method: 'POST', path: '/pair', body: new URLSearchParams({ code, name }).toString(),
    headers: { origin: PUBLIC_ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(done.status, 303, done.body);
  const value = /__Host-ledung_device=([0-9a-f]{64})/.exec(String(done.headers['set-cookie']))![1]!;
  return { cookie: `__Host-ledung_device=${value}`, id: server.devices.byCookie(value)!.id };
}

/** The open page on the public name, as a paired device; also tells when Ledung closes it. */
function publicPage(cookie: string): Promise<{ key: string; close(): void; closed: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { host: PUBLIC, cookie, origin: PUBLIC_ORIGIN } });
    const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)));
    ws.once('message', (data) => resolve({ key: JSON.parse(String(data)).pageKey, close: () => ws.close(), closed }));
    ws.on('error', reject);
  });
}

const pubChange = (path: string, body: unknown, cookie: string, extra: Record<string, string> = {}) =>
  pub({ method: 'POST', path, headers: { cookie, origin: PUBLIC_ORIGIN, 'content-type': 'application/json', ...extra }, body: typeof body === 'string' ? body : JSON.stringify(body) });

/** The first thing the live connection sends: its hello. */
function helloOf(headers: Record<string, string>): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers });
    ws.once('message', (data) => {
      ws.close();
      resolve(JSON.parse(String(data)));
    });
    ws.on('error', reject);
  });
}

test('the page is told it came through the public name only when it did: the remote frame (issue #232)', async () => {
  const { cookie } = await pairDevice('Frame phone');
  assert.equal((await helloOf({ cookie: COOKIE, origin: ORIGIN })).throughPublicName, false, 'on the computer itself');
  assert.equal((await helloOf({ host: PUBLIC, cookie, origin: PUBLIC_ORIGIN })).throughPublicName, true, 'through the public name');
  assert.equal(JSON.parse((await request({ path: '/api/state', headers: { cookie: COOKIE } })).body).throughPublicName, false);
  assert.equal(JSON.parse((await pub({ path: '/api/state', headers: { cookie } })).body).throughPublicName, true);
});

test('the public name is a host only when configured, and only spelled exactly', async () => {
  const { Guard } = await import('../src/server/security.ts');
  const req = (host: string) => ({ headers: { host } }) as any;
  assert.equal(new Guard(TOKEN, 4317).hostAllowed(req(PUBLIC)), false, 'not configured');
  const g = new Guard(TOKEN, 4317, [], false, { publicName: PUBLIC, device: () => null });
  assert.equal(g.hostAllowed(req(PUBLIC)), true);
  assert.equal(g.hostAllowed(req(PUBLIC.toUpperCase())), true, 'host names are case-insensitive');
  for (const lookalike of [`${PUBLIC}:4317`, `${PUBLIC}:443`, `evil.${PUBLIC}`, `${PUBLIC}.evil.example`, '*.example.test', 'example.test', `${PUBLIC}.`]) {
    assert.equal(g.hostAllowed(req(lookalike)), false, lookalike);
  }
  // Through the server: a lookalike is an unknown host, whatever cookie it brings.
  assert.equal((await request({ path: '/api/state', headers: { host: `evil.${PUBLIC}`, cookie: COOKIE } })).status, 403);
});

test('a connection through the relay tunnel is the public name\'s whatever Host it claims (Martin, #160, question #219)', async () => {
  const { Guard } = await import('../src/server/security.ts');
  const socket = {};
  const req = (host: string, s: object = {}) => ({ headers: { host, cookie: COOKIE, origin: ORIGIN }, socket: s }) as any;
  const g = new Guard(TOKEN, 4317, [], false, { publicName: PUBLIC, device: () => null });
  g.markTunnel(socket);
  for (const host of ['127.0.0.1:4317', 'localhost:4317', PUBLIC, 'anything.example']) {
    assert.equal(g.isPublic(req(host, socket)), true, host);
    // So the install's cookie and a local Origin count for nothing there; only a paired device would.
    assert.equal(g.signedIn(req(host, socket)), false, host);
    assert.equal(g.mayUse(req(host, socket)), false, host);
    assert.equal(g.originAllowed(req(host, socket)), false, host);
  }
  // The same request on an unmarked connection is local, as before.
  assert.equal(g.isPublic(req('127.0.0.1:4317')), false);
  assert.equal(g.mayUse(req('127.0.0.1:4317')), true);
  // A tunnel connection to a Ledung with no public name is allowed as nothing.
  const none = new Guard(TOKEN, 4317);
  none.markTunnel(socket);
  assert.equal(none.hostAllowed(req('127.0.0.1:4317', socket)), false);
  assert.equal(none.mayUse(req('127.0.0.1:4317', socket)), false);
  assert.equal(none.originAllowed(req('127.0.0.1:4317', socket)), false);
});

test('a config publicName is one exact DNS name', () => {
  const remote = (publicName: string) => parseConfig({ remote: { relay: 'wss://relay.example.test', name: 'pc', publicName, secret: 's' } });
  assert.equal(remote('PC.Example.test').remote?.publicName, 'pc.example.test');
  for (const bad of ['*.example.test', 'https://pc.example.test', 'pc.example.test:443', '127.0.0.1', 'localhost', 'pc', 'pc.example.test/x', '']) {
    assert.throws(() => remote(bad), /publicName/, bad);
  }
  assert.equal(parseConfig({}).remote, undefined);
});

test('through the public name only https://<name> is its own origin, and locally never that one', async () => {
  const { Guard } = await import('../src/server/security.ts');
  const req = (host: string, origin: string) => ({ headers: { host, origin } }) as any;
  const g = new Guard(TOKEN, 4317, [], false, { publicName: PUBLIC, device: () => null });
  assert.equal(g.originAllowed(req(PUBLIC, PUBLIC_ORIGIN)), true);
  assert.equal(g.originAllowed(req(PUBLIC, `http://${PUBLIC}`)), false, 'not https');
  assert.equal(g.originAllowed(req(PUBLIC, `https://${PUBLIC}:4317`)), false);
  assert.equal(g.originAllowed(req(PUBLIC, 'http://127.0.0.1:4317')), false, "the local page's origin");
  assert.equal(g.originAllowed(req('127.0.0.1:4317', PUBLIC_ORIGIN)), false, 'the public origin on the local name');
  assert.equal(g.originAllowed(req('127.0.0.1:4317', 'http://127.0.0.1:4317')), true, 'locally as before');
});

test('the public name is never a local-network name: "lanSignIn": false does not open it', async () => {
  const { Guard } = await import('../src/server/security.ts');
  const req = (host: string) => ({ headers: { host } }) as any;
  const open = new Guard(TOKEN, 4317, ['192.168.1.20', PUBLIC], true, { publicName: PUBLIC, device: () => null });
  assert.equal(open.mayUse(req('192.168.1.20:4317')), true, 'the network name, as before');
  assert.equal(open.mayUse(req(PUBLIC)), false);
  assert.equal(open.mayUse(req(`${PUBLIC}:4317`)), false);
  assert.equal(open.hostAllowed(req(`${PUBLIC}:4317`)), false, 'not answered to as a network name either');
});

test("the guard's own sign-in check refuses the token through the public name, for any caller (test review m1)", async () => {
  const { Guard } = await import('../src/server/security.ts');
  const req = (host: string) => ({ headers: { host, cookie: COOKIE } }) as any;
  const g = new Guard(TOKEN, 4317, [], false, { publicName: PUBLIC, device: () => null });
  assert.equal(g.signedIn(req(PUBLIC)), false);
  assert.equal(g.signedIn(req('127.0.0.1:4317')), true, 'locally as before');
});

test('the install token signs in nowhere through the public name: not its cookie, not its link', async () => {
  assert.equal((await pub({ path: '/api/state', headers: { cookie: COOKIE } })).status, 401);
  assert.equal((await pub({ path: '/', headers: { cookie: COOKIE } })).status, 401);
  const link = await pub({ path: `/login?token=${TOKEN}` });
  assert.equal(link.status, 403);
  assert.equal(link.headers['set-cookie'], undefined);
  assert.equal((await pub({ path: '/api/state' })).status, 401);
  // The live connection too.
  await assert.rejects(new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { host: PUBLIC, cookie: COOKIE, origin: PUBLIC_ORIGIN } });
    ws.on('open', resolve);
    ws.on('error', reject);
  }), /403/);
  // Locally the token works as before.
  assert.equal((await request({ path: `/login?token=${TOKEN}` })).status, 302);
});

test("the page's live connection may use wss on the public name", async () => {
  const csp = String((await request({ path: '/api/state', headers: { cookie: COOKIE } })).headers['content-security-policy']);
  const name = PUBLIC.replaceAll('.', '\\.');
  assert.match(csp, new RegExp(`connect-src [^;]*wss://${name}`));
  assert.doesNotMatch(csp, new RegExp(` ws://${name}`));
  assert.doesNotMatch(securityHeaders(4317)['Content-Security-Policy']!, /wss:/, 'none without a public name');
});

test('pairing: a code made on this computer from the open page, used once on the public name, sets a Secure device cookie', async () => {
  // Making a code needs the open page: a device can allow sensitive calls once it has its passkey.
  assert.equal((await change('/api/devices-pair', {})).status, 403);
  const page = await livePage();
  const made = await change('/api/devices-pair', {}, { 'x-ledung-page': page.key });
  page.close();
  const { url, expiresAt } = JSON.parse(made.body);
  // The short link the QR code carries (#194): /p/ and 20 letters and digits.
  assert.match(url, new RegExp(`^https://${PUBLIC.replaceAll('.', '\\.')}/p/[0-9a-z]{20}$`));
  assert.ok(expiresAt > Date.now() + 9 * 60_000 && expiresAt <= Date.now() + 10 * 60_000);
  const code = new URL(url).pathname.slice('/p/'.length);
  // /p/ and /pair exist only on the public name; their GET shows the form and uses nothing up.
  assert.equal((await request({ path: `/p/${code}` })).status, 404);
  assert.equal((await request({ path: `/pair?code=${code}` })).status, 404);
  assert.equal((await pub({ path: '/pair?code=wrong' })).status, 403);
  assert.equal((await pub({ path: '/p/wrong' })).status, 403);
  assert.equal((await pub({ method: 'POST', path: `/p/${code}`, headers: { origin: PUBLIC_ORIGIN } })).status, 405);
  // The QR code carries the link in capitals, so the phone opens /P/<CODE>.
  for (const path of [`/p/${code}`, `/P/${code.toUpperCase()}`, `/pair?code=${code}`]) {
    assert.equal((await pub({ path })).status, 200, path);
  }
  const form = await pub({ path: `/P/${code.toUpperCase()}` });
  assert.equal(form.status, 200);
  assert.match(form.body, /<form method="post" action="\/pair">/);
  // Under the usual no-referrer a browser posts the form with "Origin: null", which the check refuses
  // (seen in Chrome, PR #164 round 2): the form's page lets its own origin go along.
  assert.equal(form.headers['referrer-policy'], 'same-origin');
  // The phone posts the code as its form holds it, in capitals here.
  const formCode = /name="code" value="([^"]+)"/.exec(form.body)![1]!;
  assert.equal(formCode, code.toUpperCase());
  const post = (headers: Record<string, string>, c = formCode) =>
    pub({ method: 'POST', path: '/pair', body: new URLSearchParams({ code: c, name: 'My phone' }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers } });
  assert.equal((await post({})).status, 403, 'no origin');
  assert.equal((await post({ origin: `http://${PUBLIC}` })).status, 403, 'not https');
  assert.equal((await post({ origin: PUBLIC_ORIGIN }, 'x'.repeat(20))).status, 403, 'a wrong code');
  const done = await post({ origin: PUBLIC_ORIGIN });
  assert.equal(done.status, 303);
  // To the page that says whether this browser is paired (issue #466), and from there to Settings.
  assert.match(String(done.headers.location), /^\/pair\?done=[0-9a-f]{32}$/);
  assert.match(String(done.headers['set-cookie']), /^__Host-ledung_device=[0-9a-f]{64}; Secure; HttpOnly; SameSite=Strict; Path=\//);
  const cookie = /^(__Host-ledung_device=[0-9a-f]{64})/.exec(String(done.headers['set-cookie']))![1]!;
  // The device is in through the public name, and nowhere else: locally its cookie is not a sign-in.
  assert.equal((await pub({ path: '/api/state', headers: { cookie } })).status, 200);
  // Once its cookie came back, the code pairs nothing more (a press before that pairs in place of it, issue #466).
  assert.equal((await post({ origin: PUBLIC_ORIGIN })).status, 403, 'used once');
  assert.equal((await pub({ path: '/', headers: { cookie } })).status, 200);
  assert.equal((await request({ path: '/api/state', headers: { cookie } })).status, 401);
  const me = JSON.parse((await pub({ path: '/api/device', headers: { cookie } })).body);
  assert.equal(me.remote, true);
  assert.equal(me.device.name, 'My phone');
  assert.equal(me.mayAddPasskey, true);
  assert.deepEqual(JSON.parse((await request({ path: '/api/device', headers: { cookie: COOKIE } })).body), { remote: false });
});

test('devices are listed, paired and revoked only on this computer; a revoked device is out at once, open page and all', async () => {
  const { cookie, id } = await pairDevice('To revoke');
  assert.equal((await pub({ path: '/api/devices', headers: { cookie } })).status, 403);
  assert.equal((await pubChange('/api/devices-pair', {}, cookie)).status, 403);
  assert.equal((await pubChange(`/api/devices/${id}/revoke`, {}, cookie)).status, 403);
  const list = JSON.parse((await request({ path: '/api/devices', headers: { cookie: COOKIE } })).body);
  assert.equal(list.publicName, PUBLIC);
  assert.ok(list.devices.some((d: { id: string; name: string }) => d.id === id && d.name === 'To revoke'));
  assert.equal(JSON.stringify(list).includes(cookie.split('=')[1]!), false, 'no cookie in the list');

  const page = await publicPage(cookie);
  assert.equal((await change(`/api/devices/${id}/revoke`, {}, { origin: 'https://evil.example' })).status, 403, 'a change, like every change');
  assert.equal((await change(`/api/devices/${id}/revoke`, {})).status, 200);
  assert.equal(await page.closed, 1008, 'its live connection is closed');
  assert.equal((await pub({ path: '/api/state', headers: { cookie } })).status, 401);
  assert.equal((await change(`/api/devices/${id}/revoke`, {})).status, 400, 'already revoked');
});

test("through the public name a page-key action needs this device's passkey, signing exactly that request", async () => {
  const { cookie, id } = await pairDevice();
  const page = await publicPage(cookie);
  const withKey = { 'x-ledung-page': page.key };
  const allow = JSON.stringify({ behavior: 'allow' });
  const path = '/api/permissions/perm-sensitive';
  // A device without a passkey only looks: even an ordinary request is refused (Martin, 2026-10-17 12:54).
  const plain = await pubChange('/api/permissions/perm-plain', allow, cookie);
  assert.equal(plain.status, 403);
  assert.match(errorOf(plain), /no passkey/);
  // No page key, a local page's key, or the right key with no passkey: refused.
  assert.equal((await pubChange(path, allow, cookie)).status, 403);
  const local = await livePage();
  assert.equal((await pubChange(path, allow, cookie, { 'x-ledung-page': local.key })).status, 403, "a local page's key");
  local.close();
  assert.match(errorOf(await pubChange(path, allow, cookie, withKey)), /no passkey/);

  // Set up the passkey, from this device's open page.
  const key = new FakePasskey(PUBLIC);
  assert.equal((await pubChange('/api/passkey-options', {}, cookie)).status, 403, 'needs the open page');
  const options = JSON.parse((await pubChange('/api/passkey-options', {}, cookie, withKey)).body);
  const registered = await pubChange('/api/passkey', { response: key.register(options) }, cookie, withKey);
  assert.equal(registered.status, 200, registered.body);
  assert.equal(JSON.parse(registered.body).passkey, true);
  assert.equal((await pubChange('/api/passkey-options', {}, cookie, withKey)).status, 403, 'only one passkey');

  const challenge = async (body: string, p = path) => JSON.parse((await pubChange('/api/passkey-challenge', { method: 'POST', path: p, body }, cookie)).body);
  // A signature for allowing this request does not deny it, nor allow another one.
  const forAllow = await challenge(allow);
  const denied = await pubChange(path, JSON.stringify({ behavior: 'deny' }), cookie, { ...withKey, 'x-ledung-passkey': key.header(forAllow) });
  assert.equal(denied.status, 403);
  assert.match(errorOf(denied), /something else/);
  const forOther = await challenge(allow, '/api/permissions/perm-other');
  assert.match(errorOf(await pubChange(path, allow, cookie, { ...withKey, 'x-ledung-passkey': key.header(forOther) })), /something else/);
  // No user verification: refused.
  assert.equal((await pubChange(path, allow, cookie, { ...withKey, 'x-ledung-passkey': key.header(await challenge(allow), { noUserVerification: true }) })).status, 403);
  // The right one gets past every check to the manager, once.
  const good = key.header(await challenge(allow));
  const passed = await pubChange(path, allow, cookie, { ...withKey, 'x-ledung-passkey': good });
  assert.equal(passed.status, 400, passed.body);
  assert.match(errorOf(passed), /no longer waiting/);
  assert.match(errorOf(await pubChange(path, allow, cookie, { ...withKey, 'x-ledung-passkey': good })), /already used/);

  // Words to a manager: bound to their hash, like a decision.
  const forWords = await challenge(JSON.stringify({ text: 'merge #1' }), '/api/sessions/m1/messages');
  const otherWords = await pubChange('/api/sessions/m1/messages', JSON.stringify({ text: 'merge #2' }), cookie, { ...withKey, 'x-ledung-passkey': key.header(forWords) });
  assert.equal(otherWords.status, 403);
  assert.match(errorOf(otherWords), /something else/);
  // An answer to a manager's question, signed for exactly its words, gets through to the manager (withdrawn,
  // so it ends there with nothing started); without the passkey it does not (test review m2).
  const answerPath = `/api/questions/${managerQuestion}/answer`;
  const answer = JSON.stringify({ answer: 'yes, merge' });
  assert.match(errorOf(await pubChange(answerPath, answer, cookie, withKey)), /locked/);
  const answered = await pubChange(answerPath, answer, cookie, { ...withKey, 'x-ledung-passkey': key.header(await challenge(answer, answerPath)) });
  assert.equal(answered.status, 400, answered.body);
  assert.match(errorOf(answered), /no longer open/);
  // Another device's page key with this device's passkey: refused.
  const other = await pairDevice('Other');
  const otherPage = await publicPage(other.cookie);
  assert.equal((await pubChange(path, allow, cookie, { 'x-ledung-page': otherPage.key, 'x-ledung-passkey': key.header(await challenge(allow)) })).status, 403);
  otherPage.close();
  page.close();
  assert.equal(server.devices.get(id)?.credentialId, key.credentialId);
});

/** A paired device with its passkey set up and its page open (locked: nothing unlocked it yet). */
async function deviceWithPasskey(name = 'Phone') {
  const { cookie, id } = await pairDevice(name);
  const page = await publicPage(cookie);
  const withKey = { 'x-ledung-page': page.key };
  const key = new FakePasskey(PUBLIC);
  const options = JSON.parse((await pubChange('/api/passkey-options', {}, cookie, withKey)).body);
  assert.equal((await pubChange('/api/passkey', { response: key.register(options) }, cookie, withKey)).status, 200);
  /** The passkey header for exactly this request. */
  const sign = async (p: string, body: string) =>
    key.header(JSON.parse((await pubChange('/api/passkey-challenge', { method: 'POST', path: p, body }, cookie)).body));
  return { cookie, id, page, withKey, key, sign };
}

/** Every change route of the API, read from the server's source, so a route added later is covered too. */
function changeRoutes(): string[] {
  const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'server', 'server.ts'), 'utf8');
  return [...source.matchAll(/case '(POST|PUT|PATCH|DELETE) ([^']+)'/g)].map((m) => `${m[1]} /api/${m[2]!.replaceAll(':id', 'nope')}`);
}

// Issue #463: Ledung's desktop app on a Mac can't show Touch ID (#427), so the default browser signs one waiting request
// for it from a one-time sign link, with the passkey that device set up in that browser. A new signed path: the link
// works once, only for the device that made it and the one request it was made for, within two minutes, and the app's
// request still passes the full passkey check.
test('a sign link (#463): the browser signs exactly that request for exactly that device, once, within two minutes', async () => {
  const d = await deviceWithPasskey('Mac app');
  const other = await deviceWithPasskey('Other Mac app');
  type Dev = typeof d;
  const away = JSON.stringify({ until: '23:59' });
  const linkFor = (dev: Dev, p: string, body: string, extra: Record<string, string> = dev.withKey) =>
    pubChange('/api/passkey-challenge', { method: 'POST', path: p, body, browser: true }, dev.cookie, extra);
  const codeOf = async (dev: Dev, p = '/api/away', body = away) => {
    const res = await linkFor(dev, p, body);
    assert.equal(res.status, 200, res.body);
    return JSON.parse(res.body) as { url: string; code: string; expiresAt: number };
  };
  // The browser: no cookie, this Ledung's own page at the top level.
  const browser = (p: string, body: unknown, headers: Record<string, string> = { origin: PUBLIC_ORIGIN }) =>
    pub({ method: 'POST', path: p, body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
  const optionsOf = async (code: string) => {
    const res = await browser('/sign/options', { code });
    assert.equal(res.status, 200, res.body);
    return JSON.parse(res.body) as { options: { challenge: string; rpId: string; allowCredentials: { id: string }[] }; name: string; what: string };
  };
  const pickUp = (dev: Dev, code: string) => pubChange('/api/passkey-sign-answer', { code }, dev.cookie, dev.withKey);
  const gone = /This sign link is not valid any more: it was used, or its two minutes ran out/;
  try {
    // The link: from the device's own open page only; the code in the fragment; two minutes.
    assert.equal((await linkFor(d, '/api/device-unlock', '{}', {})).status, 403, 'no page key');
    const unlock = await codeOf(d, '/api/device-unlock', '{}');
    assert.match(unlock.url, new RegExp(`^${PUBLIC_ORIGIN.replaceAll('.', '\\.')}/sign\\.html#${unlock.code}$`));
    assert.match(unlock.code, /^[A-Za-z0-9_-]{32}$/);
    assert.ok(unlock.expiresAt <= Date.now() + clockShift + 2 * 60 * 1000 + 1000, 'two minutes');
    // The browser's calls: public name only, its own page's Origin only, POST only, a valid code only.
    const local = await request({ method: 'POST', path: '/sign/options', body: JSON.stringify({ code: unlock.code }), headers: { cookie: COOKIE, origin: ORIGIN, 'content-type': 'application/json' } });
    assert.equal(local.status, 404, 'not locally');
    assert.equal((await browser('/sign/options', { code: unlock.code }, { origin: 'https://evil.example.test' })).status, 403, 'not from another page');
    assert.equal((await browser('/sign/options', { code: unlock.code }, {})).status, 403, 'no Origin');
    assert.equal((await pub({ path: '/sign/options' })).status, 405);
    const unknown = await browser('/sign/options', { code: 'x'.repeat(32) });
    assert.equal(unknown.status, 403);
    assert.match(errorOf(unknown), gone, 'a made-up link');
    // What the browser shows: whose request and which one; the check is for that device's passkey only.
    const o = await optionsOf(unlock.code);
    assert.equal(o.name, 'Mac app');
    assert.equal(o.what, 'Log this device on');
    assert.equal(o.options.rpId, PUBLIC);
    assert.deepEqual(o.options.allowCredentials.map((c) => c.id), [d.key.credentialId]);
    // Until the browser answers, the device is told to wait; another device can't pick the link up at all. Open while
    // locked: the device is locked, and this is how it logs on.
    assert.deepEqual(JSON.parse((await pickUp(d, unlock.code)).body), { answer: null });
    const foreign = await pickUp(other, unlock.code);
    assert.equal(foreign.status, 403, foreign.body);
    assert.equal(errorOf(foreign), 'This sign link is for another device.');
    // The browser signs at the top level of this Ledung's own page.
    const finished = await browser('/sign/finish', { code: unlock.code, response: d.key.assert(o.options) });
    assert.equal(finished.status, 200, finished.body);
    assert.deepEqual(JSON.parse(finished.body), { name: 'Mac app' });
    assert.equal(errorOf(await pickUp(other, unlock.code)), 'This sign link is for another device.', 'signed, still not the other device\'s');
    // Signed once: a second signature is refused while the first answer still waits to be picked up (PR #467 test review, Minor).
    assert.match(errorOf(await browser('/sign/finish', { code: unlock.code, response: d.key.assert(o.options) })), gone, 'no second signature before the pickup');
    // The device's cookie without its open page (a copied cookie) can't take the answer (PR #467 test review, Important).
    const noPage = await pubChange('/api/passkey-sign-answer', { code: unlock.code }, d.cookie);
    assert.equal(noPage.status, 403, noPage.body);
    assert.equal(errorOf(noPage), "Only Ledung's open page can do this.");
    // The device picks the answer up, once, and its request goes through with it: the unlock.
    const picked = await pickUp(d, unlock.code);
    assert.equal(picked.status, 200, picked.body);
    const answer = JSON.parse(picked.body).answer as string;
    assert.equal(typeof answer, 'string');
    assert.match(errorOf(await pickUp(d, unlock.code)), gone, 'picked up once');
    assert.match(errorOf(await browser('/sign/options', { code: unlock.code })), gone, 'the browser can\'t open it again');
    assert.match(errorOf(await browser('/sign/finish', { code: unlock.code, response: d.key.assert(o.options) })), gone, 'nor sign it again');
    const unlocked = await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': answer });
    assert.equal(unlocked.status, 200, unlocked.body);
    assert.match(errorOf(await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': answer })), /already used/, 'the answer works once');

    // Exactly that request: the browser's answer for one body does not carry another.
    const signFor = async (dev: Dev, body = away) => {
      const link = await codeOf(dev, '/api/away', body);
      const opts = await optionsOf(link.code);
      assert.equal(opts.what, 'POST /api/away');
      assert.equal((await browser('/sign/finish', { code: link.code, response: dev.key.assert(opts.options) })).status, 200);
      return JSON.parse((await pickUp(dev, link.code)).body).answer as string;
    };
    const otherBody = await pubChange('/api/away', JSON.stringify({ until: '23:58' }), d.cookie, { ...d.withKey, 'x-ledung-passkey': await signFor(d) });
    assert.equal(otherBody.status, 403, otherBody.body);
    assert.match(errorOf(otherBody), /something else/);
    // Another device sending this device's answer as its own: refused.
    const stolen = await pubChange('/api/away', away, other.cookie, { ...other.withKey, 'x-ledung-passkey': await signFor(d) });
    assert.equal(stolen.status, 403, stolen.body);
    assert.match(errorOf(stolen), /something else/, 'refused by the device check');
    // Premise: the right device with the right body goes through.
    const ok = await pubChange('/api/away', away, d.cookie, { ...d.withKey, 'x-ledung-passkey': await signFor(d) });
    assert.equal(ok.status, 200, ok.body);

    // Another device's passkey in the browser: refused there, the link is done, and the device is told why.
    const wrong = await codeOf(d);
    const wrongOptions = await optionsOf(wrong.code);
    const wrongKey = await browser('/sign/finish', { code: wrong.code, response: other.key.assert(wrongOptions.options) });
    assert.equal(wrongKey.status, 403, wrongKey.body);
    assert.equal(errorOf(wrongKey), "That is not this device's passkey.");
    assert.equal(errorOf(await pickUp(d, wrong.code)), "That is not this device's passkey.");
    assert.match(errorOf(await browser('/sign/options', { code: wrong.code })), gone);
    // A signature over another challenge (another link's): refused.
    const twin = await codeOf(d);
    const twinOptions = await optionsOf(twin.code);
    const mixed = await codeOf(d);
    const swapped = await browser('/sign/finish', { code: mixed.code, response: d.key.assert(twinOptions.options) });
    assert.equal(swapped.status, 403, swapped.body);
    assert.match(errorOf(swapped), /for another check/);

    // Past its two minutes the link is refused, in the browser and to the device, signed or not.
    const late = await codeOf(d);
    const lateOptions = await optionsOf(late.code);
    const signedLate = await codeOf(d);
    assert.equal((await browser('/sign/finish', { code: signedLate.code, response: d.key.assert((await optionsOf(signedLate.code)).options) })).status, 200);
    clockShift += 2 * 60 * 1000 + 1000;
    try {
      assert.match(errorOf(await browser('/sign/options', { code: late.code })), gone, 'expired in the browser');
      assert.match(errorOf(await browser('/sign/finish', { code: late.code, response: d.key.assert(lateOptions.options) })), gone, 'expired, signing');
      assert.match(errorOf(await pickUp(d, late.code)), gone, 'expired, picking up');
      assert.match(errorOf(await pickUp(d, signedLate.code)), gone, 'signed in time, picked up too late');
    } finally {
      clockShift -= 2 * 60 * 1000 + 1000;
    }
  } finally {
    d.page.close();
    other.page.close();
  }
});

// Issue #481: the sign page says what it signs and for how long, from the rules themselves. The figures are the decided
// ones: a computer stays logged on until it logs out or goes 14 days unused (question 5 on #245), a phone unlocks for 30
// minutes (Martin, 2026-10-17, PR #164), a sign link lives two minutes (#463).
test('a sign link\'s options tell the sign page whether it logs on, the device\'s kind and how long each lasts (#481)', async () => {
  const phone = await deviceWithPasskey('Phone app');
  // A computer with its passkey, as the Mac app is paired.
  const live = await livePage();
  const made = await change('/api/devices-pair', { kind: 'computer' }, { 'x-ledung-page': live.key });
  live.close();
  assert.equal(made.status, 200, made.body);
  const code = new URL(JSON.parse(made.body).url).pathname.slice('/p/'.length);
  const paired = await pub({
    method: 'POST', path: '/pair', body: new URLSearchParams({ code, name: 'Mac app' }).toString(),
    headers: { origin: PUBLIC_ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(paired.status, 303, paired.body);
  const cookie = `__Host-ledung_device=${/__Host-ledung_device=([0-9a-f]{64})/.exec(String(paired.headers['set-cookie']))![1]}`;
  const page = await publicPage(cookie);
  const withKey = { 'x-ledung-page': page.key };
  const key = new FakePasskey(PUBLIC);
  const regOptions = JSON.parse((await pubChange('/api/passkey-options', {}, cookie, withKey)).body);
  assert.equal((await pubChange('/api/passkey', { response: key.register(regOptions) }, cookie, withKey)).status, 200);
  const termsOf = async (dev: { cookie: string; withKey: Record<string, string> }, p: string, body: string) => {
    const link = await pubChange('/api/passkey-challenge', { method: 'POST', path: p, body, browser: true }, dev.cookie, dev.withKey);
    assert.equal(link.status, 200, link.body);
    const res = await pub({ method: 'POST', path: '/sign/options', body: JSON.stringify({ code: JSON.parse(link.body).code }), headers: { 'content-type': 'application/json', origin: PUBLIC_ORIGIN } });
    assert.equal(res.status, 200, res.body);
    return JSON.parse(res.body).terms;
  };
  try {
    assert.deepEqual(await termsOf({ cookie, withKey }, '/api/device-unlock', '{}'), { logOn: true, kind: 'computer', idleDays: 14, unlockMinutes: 30, linkMinutes: 2 });
    assert.deepEqual(await termsOf(phone, '/api/device-unlock', '{}'), { logOn: true, kind: 'phone', idleDays: 14, unlockMinutes: 30, linkMinutes: 2 });
    assert.deepEqual(await termsOf({ cookie, withKey }, '/api/away', JSON.stringify({ until: '23:59' })), { logOn: false, kind: 'computer', idleDays: 14, unlockMinutes: 30, linkMinutes: 2 });
  } finally {
    page.close();
    phone.page.close();
  }
});

test('computers are linked and unlinked only on this computer: a paired device, unlocked and signing, is refused (#245 step 1)', async () => {
  const d = await deviceWithPasskey('Linking phone');
  try {
    assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 200);
    // Unlocked, with the page key and a signature for each request: everything but being on this computer.
    const here = /Computers are linked and unlinked in Settings on the computer Ledung runs on/;
    const list = await pub({ path: '/api/links', headers: { cookie: d.cookie } });
    assert.equal(list.status, 403, list.body);
    assert.match(errorOf(list), here);
    for (const [p, body] of [['/api/links-code', '{}'], ['/api/links-join', JSON.stringify({ code: 'mac.l.example.com/abcdefghijklmnopqrstuvwx', name: 'Mac' })], ['/api/links/some-link/remove', '{}']] as const) {
      const res = await pubChange(p, body, d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign(p, body) });
      assert.equal(res.status, 403, `${p}: ${res.body}`);
      assert.match(errorOf(res), here, p);
    }
  } finally {
    d.page.close();
  }
});

test('a trusted computer\'s vouch (issue #313): link-vouch only on this computer, and a vouch header counts for no phone', async () => {
  const d = await deviceWithPasskey('Vouching phone');
  try {
    assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 200);
    // Unlocked, with the page key and this very request signed: link-vouch is still this computer's own screen's alone.
    const body = JSON.stringify({ id: 'mac.l.example.com', challenge: 'A'.repeat(43) });
    const vouch = await pubChange('/api/link-vouch', body, d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/link-vouch', body) });
    assert.equal(vouch.status, 403, vouch.body);
    assert.match(errorOf(vouch), /Only this computer's own screen vouches/);
    // Locally without the open page's key (the token alone), refused before anything else.
    const noPage = await change('/api/link-vouch', JSON.parse(body));
    assert.equal(noPage.status, 403, noPage.body);
    // A phone's vouch header, in place of its passkey, allows nothing: no phone is a trusted computer's frame.
    const away = JSON.stringify({ until: '23:59' });
    const viaVouch = await pubChange('/api/away', away, d.cookie, { ...d.withKey, 'x-ledung-vouch': 'A'.repeat(43) });
    assert.equal(viaVouch.status, 403, viaVouch.body);
    assert.match(errorOf(viaVouch), /does not trust that computer's screen/);
    // Premise: the same request with its passkey goes through.
    assert.equal((await pubChange('/api/away', away, d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/away', away) })).status, 200);
    // And a phone's challenge is a passkey's, never one to vouch for.
    const offered = JSON.parse((await pubChange('/api/passkey-challenge', { method: 'POST', path: '/api/away', body: away }, d.cookie)).body);
    assert.equal(offered.vouch, undefined);
    assert.equal(typeof offered.challenge, 'string');
  } finally {
    d.page.close();
  }
});

test("an account's folder opens only on this computer, from its open page (issue #414)", async () => {
  // An account straight in the database: adding it through the manager would check its sign-in with Claude Code.
  const folder = path.join(projectRoot, 'account-work');
  paneStore.database.prepare('INSERT INTO accounts (name, kind, config_dir, created_at) VALUES (?, ?, ?, ?)').run('work', 'folder', folder, Date.now());
  const p = '/api/accounts/work/open-folder';
  // The cookie alone, as a script that read the sign-in token has it: refused, nothing opened.
  const noPage = await change(p, {});
  assert.equal(noPage.status, 403, noPage.body);
  assert.deepEqual(openedFolders, []);
  // A paired device, unlocked and signing: everything but being on this computer.
  const d = await deviceWithPasskey('Folder phone');
  try {
    assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 200);
    const remote = await pubChange(p, '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign(p, '{}') });
    assert.equal(remote.status, 403, remote.body);
    assert.match(errorOf(remote), /Folders are opened in Settings on the computer Ledung runs on/);
    assert.deepEqual(openedFolders, []);
  } finally {
    d.page.close();
  }
  // This computer's open page: the account's own folder, made again since it was not there.
  const page = await livePage();
  try {
    const ok = await change(p, {}, { 'x-ledung-page': page.key });
    assert.equal(ok.status, 200, ok.body);
    assert.deepEqual(openedFolders, [folder]);
    assert.ok(fs.statSync(folder).isDirectory());
    assert.equal((await change('/api/accounts/nobody/open-folder', {}, { 'x-ledung-page': page.key })).status, 400);
    assert.deepEqual(openedFolders, [folder]);
    // The file manager couldn't be started: the page is told why and where, not ok (issue #83).
    openFolderFails = 'No application knows how to open it';
    const failed = await change(p, {}, { 'x-ledung-page': page.key });
    openFolderFails = null;
    assert.equal(failed.status, 400, failed.body);
    assert.equal(errorOf(failed), `Couldn't open ${folder}: No application knows how to open it`);
  } finally {
    page.close();
    paneStore.database.prepare('DELETE FROM accounts WHERE name = ?').run('work');
  }
});

test("'Open a terminal for me' runs only the sign-in command Ledung makes, only from this computer's open page (#550)", async () => {
  const folder = path.join(projectRoot, 'account-term');
  paneStore.database.prepare('INSERT INTO accounts (name, kind, config_dir, created_at) VALUES (?, ?, ?, ?)').run('term', 'folder', folder, Date.now());
  const chooseBefore = paneManager.chooseClaudeWith;
  const choice = (info: ClaudeProgramInfo | null) => async (setting: string) => ({ setting, required: '2.1.300', bundled: null, installed: info, program: info, problem: info ? null : 'none', warning: null, canUpdate: !!info });
  const p = '/api/accounts/term/open-terminal';
  const page = await livePage();
  try {
    // With only the desktop app's copy there is no command, so nothing is opened.
    paneManager.chooseClaudeWith = choice({ kind: 'installed', path: path.join(projectRoot, 'app', 'claude'), version: '2.1.300', app: true });
    await paneManager.claudeCodeView();
    const none = await change(p, {}, { 'x-ledung-page': page.key });
    assert.equal(none.status, 400, none.body);
    assert.match(errorOf(none), /install it first/);
    assert.deepEqual(openedTerminals, []);

    const program = path.join(projectRoot, 'my claude', 'claude');
    paneManager.chooseClaudeWith = choice({ kind: 'installed', path: program, version: '2.1.300' });
    await paneManager.claudeCodeView();
    // The cookie alone: refused. A command in the body is never what runs.
    assert.equal((await change(p, { command: 'calc' })).status, 403);
    // A paired device through the public name: refused.
    const d = await deviceWithPasskey('Terminal phone');
    try {
      assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 200);
      const remote = await pubChange(p, '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign(p, '{}') });
      assert.equal(remote.status, 403, remote.body);
    } finally {
      d.page.close();
    }
    assert.deepEqual(openedTerminals, []);
    // This computer's open page: exactly the command the page shows for that account.
    const ok = await change(p, { command: 'calc' }, { 'x-ledung-page': page.key });
    assert.equal(ok.status, 200, ok.body);
    assert.equal(JSON.parse(ok.body).opened, 'Test terminal', 'the page says which terminal opened');
    // Steps 1 and 2 as the page shows them (#550): into the account's folder, then Claude Code on its sign-in.
    const stepCommands = (steps: string) => readSteps(steps).flatMap((part) => ('steps' in part ? part.steps.flatMap((s) => s.commands) : []));
    const shown = stepCommands(paneManager.accountsEvent().accounts.find((a) => a.name === 'term')!.loginSteps!);
    assert.deepEqual(openedTerminals, [`${shown[0]}; ${shown[1]}`]);
    assert.equal(shown[1], paneManager.accountsEvent().accounts.find((a) => a.name === 'term')!.loginCommand);
    assert.ok(shown[0]!.startsWith('cd ') && shown[0]!.includes(folder) && shown[1]!.includes(program) && shown[1]!.includes(folder));
    assert.equal((await change('/api/accounts/default/open-terminal', {}, { 'x-ledung-page': page.key })).status, 200);
    const own = stepCommands(paneManager.accountsEvent().signInCommands!.defaultSteps!);
    assert.equal(openedTerminals[1], `${own[0]}; ${paneManager.accountsEvent().signInCommands?.defaultCommand}`);
    assert.equal((await change('/api/accounts/nobody/open-terminal', {}, { 'x-ledung-page': page.key })).status, 400);
    assert.equal(openedTerminals.length, 2);
  } finally {
    page.close();
    paneManager.chooseClaudeWith = chooseBefore;
    await paneManager.claudeCodeView();
    paneStore.database.prepare('DELETE FROM accounts WHERE name = ?').run('term');
  }
});

test('through the public name a device is read-only until its passkey unlocks it, for 30 minutes (Martin, 2026-10-17 12:54)', async () => {
  // Martin, 2026-10-17 12:54: "C but unlocks 30min" — the decision's figure, not the code's own constant.
  const UNLOCK_MS = 30 * 60 * 1000;
  const d = await deviceWithPasskey();
  // Logging out (issue #241) only takes rights away, so it is open while locked too; so is the link that sets the
  // passkey up in a window of its own (issue #241), as setting it up here is.
  // The Mac app picks up the browser's answer to its sign link (#463) while locked: that is how it logs on.
  const open = new Set(['/api/device-unlock', '/api/passkey-challenge', '/api/passkey-options', '/api/passkey', '/api/device-logout', '/api/passkey-enrol-link', '/api/passkey-sign-answer']);
  const routes = changeRoutes().filter((r) => !open.has(r.split(' ')[1]!));
  assert.ok(routes.length >= 30, `found ${routes.length} change routes: the source was read`);
  // A copied cookie, page and all, without the unlock: every change route refuses before doing anything.
  for (const route of routes) {
    const [method, p] = route.split(' ') as [string, string];
    const res = await pub({ method, path: p, headers: { cookie: d.cookie, origin: PUBLIC_ORIGIN, 'content-type': 'application/json', ...d.withKey }, body: method === 'DELETE' ? undefined : '{}' });
    assert.equal(res.status, 403, `${route}: ${res.body}`);
    assert.match(errorOf(res), /locked/, route);
  }
  // Reads still work, and the page sees the lock.
  assert.equal(JSON.parse((await pub({ path: '/api/device', headers: { cookie: d.cookie } })).body).unlockedUntil, null);
  // A made-up signature does not get past the lock either.
  assert.equal((await pubChange('/api/permissions/perm-plain', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': 'bm9wZQ' })).status, 403);

  // Unlocking needs the page and a signature for the unlock itself.
  assert.match(errorOf(await pubChange('/api/device-unlock', '{}', d.cookie, d.withKey)), /needs your passkey/);
  assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 403, 'no page key');
  assert.match(errorOf(await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/away', '{}') })), /something else/);
  const unlocked = await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') });
  assert.equal(unlocked.status, 200, unlocked.body);
  const until = JSON.parse(unlocked.body).unlockedUntil;
  assert.ok(Math.abs(until - (Date.now() + UNLOCK_MS)) < 5000);
  assert.equal(JSON.parse((await pub({ path: '/api/device', headers: { cookie: d.cookie } })).body).unlockedUntil, until);

  // Unlocked: ordinary changes go through to the manager.
  const plain = await pubChange('/api/permissions/perm-plain', JSON.stringify({ behavior: 'allow' }), d.cookie);
  assert.equal(plain.status, 400);
  assert.match(errorOf(plain), /no longer waiting/);
  assert.notEqual((await pubChange('/api/sessions/nope/pause', '{}', d.cookie)).status, 403);
  // Sensitive decisions are still signed one by one; words to a manager are covered by the unlock (issue #192).
  const allow = JSON.stringify({ behavior: 'allow' });
  assert.match(errorOf(await pubChange('/api/permissions/perm-sensitive', allow, d.cookie, d.withKey)), /needs your passkey/);
  const answerPath = `/api/questions/${managerQuestion}/answer`;
  assert.match(errorOf(await pubChange(answerPath, JSON.stringify({ answer: 'merge' }), d.cookie, d.withKey)), /no longer open/);
  const signed = await pubChange('/api/permissions/perm-sensitive', allow, d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/permissions/perm-sensitive', allow) });
  assert.match(errorOf(signed), /no longer waiting/);
  // The unlock is this device's: another paired device stays locked.
  const other = await deviceWithPasskey('Other');
  assert.match(errorOf(await pubChange('/api/permissions/perm-plain', allow, other.cookie)), /locked/);
  other.page.close();

  // After 30 minutes it is locked again.
  try {
    clockShift = UNLOCK_MS;
    assert.match(errorOf(await pubChange('/api/permissions/perm-plain', allow, d.cookie)), /locked/);
    assert.equal(JSON.parse((await pub({ path: '/api/device', headers: { cookie: d.cookie } })).body).unlockedUntil, null);
  } finally {
    clockShift = 0;
  }

  // Revoking clears the unlock.
  const again = await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') });
  assert.equal(again.status, 200);
  assert.equal((await change(`/api/devices/${d.id}/revoke`, {})).status, 200);
  assert.equal((server as unknown as { passkeys: { unlockedUntil(id: string): number | null } }).passkeys.unlockedUntil(d.id), null);
  d.page.close();
});

// Martin, 2026-10-18 10:41 (Ledung question #268): "c — Unlock covers everything a manager receives, merge words
// included", accepting "Anyone holding your unlocked phone could have a PR merged for up to 30 minutes."
test('through the public name the 30-minute unlock covers words to a manager, with the page key and no signature each (issue #192)', async () => {
  const UNLOCK_MS = 30 * 60 * 1000;
  const d = await deviceWithPasskey();
  const cases = managerWords();
  // Locked: refused as locked, so the page unlocks once and sends again.
  for (const c of cases) assert.match(errorOf(await pubChange(c.path, JSON.stringify(c.body), d.cookie, d.withKey)), /locked/, c.name);
  assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 200);

  // Unlocked: each goes through on the page key alone, and again (two messages, one unlock).
  for (const round of [1, 2]) {
    for (const c of cases) {
      const passed = await pubChange(c.path, JSON.stringify(c.body), d.cookie, d.withKey);
      assert.equal(passed.status, 400, `${c.name}, round ${round}: ${passed.body}`);
      assert.match(errorOf(passed), c.then, c.name);
    }
  }
  // The page key is still needed: none, a local page's or another device's is refused.
  const local = await livePage();
  const other = await deviceWithPasskey('Other');
  try {
    for (const c of cases) {
      for (const [what, headers] of [['no page key', {}], ["a local page's key", { 'x-ledung-page': local.key }], ["another device's key", other.withKey]] as const) {
        const refused = await pubChange(c.path, JSON.stringify(c.body), d.cookie, headers);
        assert.equal(refused.status, 403, `${c.name}, ${what}`);
        assert.match(errorOf(refused), /open page/, `${c.name}, ${what}`);
      }
    }
  } finally {
    local.close();
    other.page.close();
  }

  // Still signed one by one while unlocked: a sensitive decision, an answer about one, and what opens Ledung up.
  const signedOnly: [string, string, string][] = [
    ['a sensitive decision', '/api/permissions/perm-sensitive', JSON.stringify({ behavior: 'allow' })],
    ['an answer about a sensitive request', `/api/questions/${questionAbout['perm-sensitive']}/answer`, JSON.stringify({ answer: 'yes' })],
    ['away mode', '/api/away', JSON.stringify({ until: 'never' })],
    ['a rename', '/api/projects/p/rename', JSON.stringify({ name: 'renamed' })],
    ['the unlock itself', '/api/device-unlock', '{}'],
  ];
  const sensitive = await pSensitive();
  const settings = (lockdown?: unknown) => ({ name: 'p', runner: 'local', path: projectRoot, ...sensitive, ...(lockdown ? { lockdown } : {}) });
  assert.equal((await change('/api/projects/p', settings({ level: 'A' }))).status, 200);
  try {
    signedOnly.push(['opening a locked project up', '/api/projects/p', JSON.stringify(settings())], ['removing a locked project', '/api/projects/p/remove', '{}']);
    for (const [name, p, body] of signedOnly) assert.match(errorOf(await pubChange(p, body, d.cookie, d.withKey)), /needs your passkey/, name);
  } finally {
    const page = await livePage();
    const opened = await change('/api/projects/p', settings(), { 'x-ledung-page': page.key });
    page.close();
    assert.equal(JSON.parse(opened.body).lockdown.level, 'off');
  }

  // After 30 minutes words to a manager are refused as locked again.
  try {
    clockShift = UNLOCK_MS;
    for (const c of cases) assert.match(errorOf(await pubChange(c.path, JSON.stringify(c.body), d.cookie, d.withKey)), /locked/, c.name);
  } finally {
    clockShift = 0;
  }
  d.page.close();
});

test('locally nothing changes: the page key alone still decides a sensitive request, and no passkey is asked', async () => {
  const page = await livePage();
  const passed = await change('/api/permissions/perm-sensitive', { behavior: 'allow' }, { 'x-ledung-page': page.key });
  page.close();
  assert.equal(passed.status, 400);
  assert.match(errorOf(passed), /no longer waiting/);
  assert.equal((await change('/api/passkey-challenge', { method: 'POST', path: '/api/away', body: '{}' })).status, 404, 'no device here');
});

test('through the public name a project setting that loosens the sensitive gate is signed for itself, even unlocked (issue #107)', async () => {
  const bare = await bareP();
  await setP(plainSettings());
  const d = await deviceWithPasskey();
  try {
    assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 200);
    // Unlocked, other settings go through on the page key alone, like every ordinary change.
    assert.equal((await pubChange('/api/projects/p', plainSettings({ model: 'haiku' }), d.cookie, d.withKey)).status, 200);
    for (const [name, p, body] of gateLoosening()) {
      const text = JSON.stringify(body);
      assert.match(errorOf(await pubChange(p, text, d.cookie, d.withKey)), /needs your passkey/, name);
      // A signature for other settings does not do.
      const forOther = await d.sign(p, JSON.stringify(plainSettings({ model: 'other' })));
      assert.match(errorOf(await pubChange(p, text, d.cookie, { ...d.withKey, 'x-ledung-passkey': forOther })), /something else/, name);
      pastCheck(name, await pubChange(p, text, d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign(p, text) }));
      if (p === '/api/projects/p') assert.equal((await change(p, plainSettings())).status, 200, `${name} taken back`);
    }
  } finally {
    d.page.close();
    await setP(bare);
  }
});

test("chats' settings: taking a pattern out needs the live page, adding one the cookie; starting a chat needs the sign-in and Ledung's own origin (issue #211)", async () => {
  assert.equal((await request({ path: '/api/chats' })).status, 401, 'reading them needs the cookie');
  assert.equal((await request({ method: 'POST', path: '/api/chats', headers: { cookie: COOKIE, 'content-type': 'application/json' }, body: '{}' })).status, 403, 'changing them needs the origin');
  const chats = JSON.parse((await request({ path: '/api/chats', headers: { cookie: COOKIE } })).body) as { sensitive: { commandPatterns: string[]; pathPatterns: string[]; mcpTools: string[] } };
  assert.ok(chats.sensitive.commandPatterns.length, 'they start with the suggestions');
  const fewer = { sensitive: { ...chats.sensitive, commandPatterns: chats.sensitive.commandPatterns.slice(1) } };
  const refused = await change('/api/chats', fewer);
  assert.equal(refused.status, 403, refused.body);
  assert.match(errorOf(refused), /open page/);
  const more = { sensitive: { ...chats.sensitive, commandPatterns: [...chats.sensitive.commandPatterns, String.raw`\bmine\b`] } };
  assert.equal((await change('/api/chats', more)).status, 200, 'a pattern added: the cookie');
  const page = await livePage();
  try {
    assert.equal((await change('/api/chats', { sensitive: chats.sensitive }, { 'x-ledung-page': page.key })).status, 200, 'taken out again from the open page');
  } finally {
    page.close();
  }
  const start = JSON.stringify({ folder: path.join(projectRoot, 'no-such-folder') });
  assert.equal((await request({ method: 'POST', path: '/api/chats-new', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: start })).status, 401, 'no cookie');
  assert.equal((await request({ method: 'POST', path: '/api/chats-new', headers: { cookie: COOKIE, 'content-type': 'application/json' }, body: start })).status, 403, 'no origin');
  const past = await change('/api/chats-new', JSON.parse(start));
  assert.equal(past.status, 400, 'past the guard, refused by the folder check');
  assert.match(errorOf(past), /does not exist/);
  // New chat's account (issue #119): a name it knows, refused before anything starts; never a token in the answer.
  const unknown = await change('/api/chats-new', { account: 'no-such-account' });
  assert.equal(unknown.status, 400);
  assert.match(errorOf(unknown), /no account named "no-such-account"/);
  assert.match(errorOf(await change('/api/chats-new', { account: { token: 'x' } })), /chosen by its name/);
  // A chat is never started through the project route.
  assert.match(errorOf(await change('/api/sessions', { project: CHATS })), /no project named/);
});

// A "!" command runs a command on this computer (issue #212, decision 2 of Martin, 2026-10-18 18:09): the open page,
// and through the public name an unlocked device and a passkey signature for each command.
test('a "!" command needs the sign-in, this host, Ledung\'s own origin and the live page', async () => {
  const run = '/api/sessions/nope/shell';
  const body = { command: 'echo hi', confirmed: false };
  assert.equal((await request({ method: 'POST', path: run, headers: { cookie: COOKIE, origin: ORIGIN, host: 'evil.example', 'content-type': 'application/json' }, body: JSON.stringify(body) })).status, 403, 'another host');
  assert.equal((await request({ method: 'POST', path: run, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status, 401, 'no sign-in');
  assert.equal((await request({ method: 'POST', path: run, headers: { cookie: COOKIE, origin: 'http://evil.example', 'content-type': 'application/json' }, body: JSON.stringify(body) })).status, 403, 'another origin');
  const noPage = await change(run, body);
  assert.equal(noPage.status, 403, 'the cookie alone: a script that read the token runs nothing');
  assert.match(errorOf(noPage), /open page/);
  assert.equal((await change(run, body, { 'x-ledung-page': 'b'.repeat(64) })).status, 403, 'a made-up key');
  const page = await livePage();
  const passed = await change(run, body, { 'x-ledung-page': page.key });
  page.close();
  assert.equal(passed.status, 400, 'with the key it reaches the manager');
  assert.match(errorOf(passed), /No such session/);
  // Stop needs the sign-in and Ledung's own origin, like every change; stopping is always safe, so no page key.
  const stop = '/api/sessions/nope/shell-stop';
  assert.equal((await request({ method: 'POST', path: stop, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{}' })).status, 401, 'stop: no sign-in');
  assert.equal((await request({ method: 'POST', path: stop, headers: { cookie: COOKIE, origin: 'http://evil.example', 'content-type': 'application/json' }, body: '{}' })).status, 403, 'stop: another origin');
  const stopped = await change(stop, {});
  assert.equal(stopped.status, 400, 'stop: with the cookie it reaches the manager');
  assert.match(errorOf(stopped), /not running/);
  // The check before it is a read: the sign-in and this host, nothing else.
  assert.equal((await request({ path: '/api/sessions/nope/shell-check?command=ls' })).status, 401);
  assert.equal((await request({ path: '/api/sessions/nope/shell-check?command=ls', headers: { cookie: COOKIE, host: 'evil.example' } })).status, 403);
});

test('through the public name each "!" command is signed with the passkey, for exactly that command, and a locked device is refused', async () => {
  const UNLOCK_MS = 30 * 60 * 1000;
  const d = await deviceWithPasskey();
  const run = '/api/sessions/nope/shell';
  const body = JSON.stringify({ command: 'echo hi', confirmed: false });
  try {
    assert.match(errorOf(await pubChange(run, body, d.cookie, d.withKey)), /locked/, 'locked');
    assert.match(errorOf(await pubChange(run, body, d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign(run, body) })), /locked/, 'locked, even with a signature');
    assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 200);
    // Unlocked is not enough: each command is signed on its own.
    assert.match(errorOf(await pubChange(run, body, d.cookie, d.withKey)), /needs your passkey/);
    const other = JSON.stringify({ command: 'rm -rf ~', confirmed: true });
    assert.match(errorOf(await pubChange(run, other, d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign(run, body) })), /something else/, 'a signature for another command');
    assert.equal((await pubChange(run, body, d.cookie, { 'x-ledung-passkey': await d.sign(run, body) })).status, 403, 'no page key');
    const signed = await d.sign(run, body);
    const passed = await pubChange(run, body, d.cookie, { ...d.withKey, 'x-ledung-passkey': signed });
    assert.equal(passed.status, 400, passed.body);
    assert.match(errorOf(passed), /No such session/);
    assert.match(errorOf(await pubChange(run, body, d.cookie, { ...d.withKey, 'x-ledung-passkey': signed })), /already used/, 'once');
    // Once the unlock has run out, a signed command is refused as locked again.
    clockShift = UNLOCK_MS;
    assert.match(errorOf(await pubChange(run, body, d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign(run, body) })), /locked/);
  } finally {
    clockShift = 0;
    d.page.close();
  }
});

test('through the public name an image for a message needs the device unlocked, like any change (issue #128)', async () => {
  const d = await deviceWithPasskey();
  const png = fs.readFileSync(path.join(projectRoot, 'a.png'));
  const upload = () => pub({ method: 'POST', path: '/api/sessions/s1/images', headers: { cookie: d.cookie, origin: PUBLIC_ORIGIN, 'content-type': 'image/png', ...d.withKey }, body: png });
  try {
    assert.match(errorOf(await upload()), /locked/);
    assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 200);
    assert.equal((await upload()).status, 200);
  } finally {
    d.page.close();
  }
});

test('through the public name a dropped file needs the device unlocked, like an image (issue #339)', async () => {
  const d = await deviceWithPasskey();
  const pdf = Buffer.from('%PDF-1.7\n%%EOF\n', 'latin1');
  const drop = () => pub({ method: 'POST', path: '/api/sessions/s1/drops?name=r.pdf', headers: { cookie: d.cookie, origin: PUBLIC_ORIGIN, 'content-type': 'application/octet-stream', ...d.withKey }, body: pdf });
  const drops = path.join(projectRoot, '.ledung', 'drops');
  try {
    assert.match(errorOf(await drop()), /locked/);
    assert.equal(fs.existsSync(drops) ? fs.readdirSync(drops).filter((f) => f !== '.gitignore').length : 0, 0, 'nothing saved while locked');
    assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 200);
    const ok = await drop();
    assert.equal(ok.status, 200, ok.body);
    assert.match(JSON.parse(ok.body).path, /^\.ledung\/drops\/\d{4}-\d{2}-\d{2}-r\.pdf$/);
  } finally {
    d.page.close();
    fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
  }
});

// Locked secrets (issue #468): a value goes into a session's commands, so locking one (and changing where it
// reaches) has the "!" command's rules; the list is a read and never carries a value; removing is a plain change.
test('locking a secret needs the sign-in, this host, Ledung\'s own origin and the live page; nothing that comes back holds the value', async () => {
  sessions.attachSecrets(Secrets.memory(), path.join(os.tmpdir(), 'ledung-secrets-security-test'));
  const lock = '/api/sessions/s1/secrets';
  const value = 'hunter2-security-test';
  const body = { name: 'db-password', value, lifetime: 'session' };
  const json = { 'content-type': 'application/json' };
  assert.equal((await request({ method: 'POST', path: lock, headers: { cookie: COOKIE, origin: ORIGIN, host: 'evil.example', ...json }, body: JSON.stringify(body) })).status, 403, 'another host');
  assert.equal((await request({ method: 'POST', path: lock, headers: { origin: ORIGIN, ...json }, body: JSON.stringify(body) })).status, 401, 'no sign-in');
  assert.equal((await request({ method: 'POST', path: lock, headers: { cookie: COOKIE, origin: 'http://evil.example', ...json }, body: JSON.stringify(body) })).status, 403, 'another origin');
  const noPage = await change(lock, body);
  assert.equal(noPage.status, 403, 'the cookie alone: a script that read the token locks nothing into a session');
  assert.match(errorOf(noPage), /open page/);
  assert.equal((await change(lock, body, { 'x-ledung-page': 'b'.repeat(64) })).status, 403, 'a made-up key');
  const page = await livePage();
  try {
    const locked = await change(lock, body, { 'x-ledung-page': page.key });
    assert.equal(locked.status, 200, locked.body);
    assert.ok(!locked.body.includes(value));
    const id = JSON.parse(locked.body).id as string;
    // Renaming or a new lifetime: the same rules.
    assert.equal((await change('/api/sessions/s1/secret-edit', { secret: id, lifetime: 'project' })).status, 403, 'edit: the cookie alone');
    assert.equal((await change('/api/sessions/s1/secret-edit', { secret: id, name: 'db-pass' }, { 'x-ledung-page': page.key })).status, 200);
    // The list: the sign-in and this host, and no value.
    assert.equal((await request({ path: lock })).status, 401);
    assert.equal((await request({ path: lock, headers: { cookie: COOKIE, host: 'evil.example' } })).status, 403);
    const list = await request({ path: lock, headers: { cookie: COOKIE } });
    assert.equal(list.status, 200);
    assert.deepEqual(JSON.parse(list.body).map((s: { name: string }) => s.name), ['db-pass']);
    assert.ok(!list.body.includes(value));
    // Removing is always safe: the sign-in and the origin.
    const remove = '/api/sessions/s1/secret-remove';
    assert.equal((await request({ method: 'POST', path: remove, headers: { origin: ORIGIN, ...json }, body: JSON.stringify({ secret: id }) })).status, 401, 'remove: no sign-in');
    assert.equal((await request({ method: 'POST', path: remove, headers: { cookie: COOKIE, origin: 'http://evil.example', ...json }, body: JSON.stringify({ secret: id }) })).status, 403, 'remove: another origin');
    assert.equal((await change(remove, { secret: id })).status, 200);
    assert.equal(JSON.parse((await request({ path: lock, headers: { cookie: COOKIE } })).body).length, 0);
  } finally {
    page.close();
  }
});

test('through the public name each secret is locked with the passkey, for exactly that value, and a locked device is refused', async () => {
  const d = await deviceWithPasskey('Secrets phone');
  const lock = '/api/sessions/nope/secrets';
  const body = JSON.stringify({ name: 'pw', value: 'from-the-phone-1', lifetime: 'once' });
  try {
    assert.match(errorOf(await pubChange(lock, body, d.cookie, d.withKey)), /locked/, 'locked');
    assert.match(errorOf(await pubChange(lock, body, d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign(lock, body) })), /locked/, 'locked, even with a signature');
    assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 200);
    assert.match(errorOf(await pubChange(lock, body, d.cookie, d.withKey)), /needs your passkey/, 'unlocked is not enough');
    const other = JSON.stringify({ name: 'pw', value: 'another-value-2', lifetime: 'project' });
    assert.match(errorOf(await pubChange(lock, other, d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign(lock, body) })), /something else/, 'a signature for another value');
    const passed = await pubChange(lock, body, d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign(lock, body) });
    assert.equal(passed.status, 400, passed.body);
    assert.match(errorOf(passed), /No such session/);
  } finally {
    d.page.close();
  }
});

// The Files pane (issue #225, a test feature): every read behind the sign-in and Host check, the tree and the
// file viewer only inside the session's folders, and line comments are the user's words like any change.
const PANE_READS = ['/api/sessions/w1/folders', '/api/sessions/w1/tree?in=session', '/api/sessions/w1/tree?in=project', '/api/sessions/w1/changes', '/api/sessions/w1/file?in=session&path=src/mine.ts'];

test("the Files pane's reads need the sign-in and this host", async () => {
  for (const p of PANE_READS) {
    assert.equal((await request({ path: p })).status, 401, `${p} without the cookie`);
    assert.equal((await request({ path: p, headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403, `${p} for another host`);
    assert.equal((await request({ path: p, headers: { cookie: COOKIE } })).status, 200, `${p} with the cookie`);
  }
});

test("the Files pane finds the worktree a worker entered itself, and lists it and the project folder with the viewer's rules", async () => {
  const get = async (p: string) => {
    const r = await request({ path: p, headers: { cookie: COOKIE } });
    return { status: r.status, body: JSON.parse(r.body) };
  };
  const folders = (await get('/api/sessions/w1/folders')).body.folders as { key: string; path: string }[];
  assert.deepEqual(folders.map((f) => f.key), ['session', 'project']);
  assert.equal(fs.realpathSync(folders[0]!.path), fs.realpathSync(path.join(projectRoot, '.claude', 'worktrees', 'fix-x')));
  assert.deepEqual((await get('/api/sessions/w1/tree?in=session')).body.entries.map((e: { name: string }) => e.name), ['src']);
  assert.equal((await get('/api/sessions/w1/file?in=session&path=src/mine.ts')).body.content, 'export const mine = 1;\n');
  const project = (await get('/api/sessions/w1/tree?in=project')).body.entries.map((e: { name: string }) => e.name) as string[];
  assert.ok(project.includes('a.png') && !project.includes('.claude'), project.join(', '));
  for (const bad of ['..', encodeURIComponent(path.dirname(projectRoot)), '.claude', 'wt/..%2F..%2F..']) {
    assert.equal((await get(`/api/sessions/w1/tree?in=project&path=${bad}`)).status, 400, bad);
  }
  // A session that has not moved has one folder; one that left its worktree is back in the project folder.
  assert.deepEqual((await get('/api/sessions/s1/folders')).body.folders.map((f: { key: string }) => f.key), ['session']);
  paneStore.addMessage('w1', 'sdk', { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'toolu_w1b', name: 'ExitWorktree', input: { action: 'keep' } }] } });
  assert.deepEqual((await get('/api/sessions/w1/folders')).body.folders.map((f: { key: string }) => f.key), ['session']);
});

test("the Files pane takes a worker's worktree only inside what its project allows: one it names elsewhere is ignored", async () => {
  // The folder comes from the worker's own EnterWorktree call, so it is the worker's word: here, the folder above the project.
  const above = path.dirname(projectRoot);
  paneStore.createSession({ id: 'w2', project: 'p', runner: 'local', title: 'fix-out', parentId: 'm1', permissionMode: 'default', role: 'session' });
  paneStore.addMessage('w2', 'sdk', { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'toolu_w2', name: 'EnterWorktree', input: { path: above } }] } });
  paneStore.addMessage('w2', 'sdk', { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_w2', content: `Switched to worktree at ${above} on branch x.` }] } });
  const get = async (p: string) => JSON.parse((await request({ path: p, headers: { cookie: COOKIE } })).body);
  const folders = (await get('/api/sessions/w2/folders')).folders as { key: string; path: string }[];
  assert.deepEqual(folders.map((f) => f.key), ['session'], 'no second folder');
  assert.equal(fs.realpathSync(folders[0]!.path), fs.realpathSync(projectRoot), 'the project folder, not the one it named');
  const names = (await get('/api/sessions/w2/tree?in=session')).entries.map((e: { name: string }) => e.name) as string[];
  assert.ok(names.includes('a.png') && !names.includes('ledung-secret.png'), names.join(', '));
  const read = await request({ path: '/api/sessions/w2/file?in=session&path=ledung-secret.png', headers: { cookie: COOKIE } });
  assert.notEqual(read.status, 200, 'the folder above is not read');
});

test("the Files pane keeps a locked project's folder shut to a project above it, as its sessions are (issue #109)", async () => {
  const inner = path.join(projectRoot, 'inner');
  fs.mkdirSync(inner, { recursive: true });
  fs.writeFileSync(path.join(inner, 'secret.md'), 'locked');
  const added = await change('/api/projects', { name: 'inner', runner: 'local', path: inner, lockdown: { level: 'A' } });
  assert.equal(added.status, 200, added.body);
  try {
    const list = await request({ path: '/api/sessions/w1/tree?in=project', headers: { cookie: COOKIE } });
    assert.ok(!JSON.parse(list.body).entries.some((e: { name: string }) => e.name === 'inner'), 'not listed');
    assert.equal((await request({ path: '/api/sessions/w1/tree?in=project&path=inner', headers: { cookie: COOKIE } })).status, 400, 'not opened');
    assert.equal((await request({ path: '/api/sessions/w1/file?in=project&path=inner/secret.md', headers: { cookie: COOKIE } })).status, 400, 'not read');
  } finally {
    const page = await livePage();
    const removed = await change('/api/projects/inner/remove', {}, { 'x-ledung-page': page.key });
    page.close();
    assert.equal(removed.status, 200, removed.body);
  }
});

test("line comments need Ledung's own origin, and to a manager the live page, like the user's other words", async () => {
  const comments = [{ path: 'src/mine.ts', line: 1, side: 'new', lineText: 'export const mine = 1;', commit: 'abcdef1', body: 'Why one?' }];
  const noOrigin = await request({ method: 'POST', path: '/api/sessions/w1/line-comments', headers: { cookie: COOKIE, 'content-type': 'application/json' }, body: JSON.stringify({ comments }) });
  assert.equal(noOrigin.status, 403);
  // w1's manager m1 gets them: the cookie alone is not enough.
  const refused = await change('/api/sessions/w1/line-comments', { comments: [] });
  assert.equal(refused.status, 403);
  assert.match(errorOf(refused), /open page/);
  const page = await livePage();
  try {
    const passed = await change('/api/sessions/w1/line-comments', { comments: [] }, { 'x-ledung-page': page.key });
    assert.equal(passed.status, 400);
    assert.match(errorOf(passed), /no line comments/);
  } finally {
    page.close();
  }
  // A session with no manager gets them itself, as an ordinary message: the cookie is enough.
  const own = await change('/api/sessions/s1/line-comments', { comments: [] });
  assert.equal(own.status, 400);
  assert.match(errorOf(own), /no line comments/);
});

test("line comments with no review open reach the worker's manager, as the user's words with the formatted list", async () => {
  // m1 stands in as live, so the message is handed to it instead of resuming Claude Code.
  const internals = sessions as unknown as { live: Map<string, unknown>; config: { userName: string } };
  const sent: string[] = [];
  internals.live.set('m1', { info: paneStore.getSession('m1')!, send: (text: string) => sent.push(text) });
  const comments = [{ path: 'src/mine.ts', line: 1, side: 'new', lineText: 'export const mine = 1;', commit: 'abcdef1234', body: 'Why one?' }];
  const page = await livePage();
  try {
    const r = await change('/api/sessions/w1/line-comments', { comments, text: 'Two points.' }, { 'x-ledung-page': page.key });
    assert.equal(r.status, 200, r.body);
    assert.deepEqual(JSON.parse(r.body), { sentTo: 'm1', reviewId: null });
  } finally {
    page.close();
    internals.live.delete('m1');
  }
  assert.equal(sent.length, 1);
  assert.ok(sent[0]!.startsWith(`${internals.config.userName}'s line comments on the changes of your session "fix-x".`), sent[0]);
  assert.match(sent[0]!, /Two points\.\n\n1 line comment on fix-x at abcdef1:\n1\. src\/mine\.ts:1 {2}\+ /);
  assert.match(sent[0]!, /\n {3}Why one\?$/);
});

// Issue #237: Join with a code, Leave this relay and Settings → Relay. Every route is this computer's alone but I added
// it, which through the public name needs that request signed (#420, test/relay-waiting.test.ts); every change needs
// the open page, and the admin key and the Cloudflare token never reach the page.
const RELAY_CHANGES: [string, unknown][] = [
  ['/api/remote-join', { code: 'relay.example.test/ABCD-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD' }],
  ['/api/remote-leave', {}],
  ['/api/relay-admin', { relay: 'wss://relay.example.test' }],
  ['/api/relay-admin-key', {}],
  ['/api/relay-invite', { owner: 'Friend' }],
  ['/api/relay-invites/x/revoke', {}],
  ['/api/relay-computers/x/approve', {}],
  ['/api/relay-computers/x/added', {}],
  // Issue #161: an owner's monthly cap.
  ['/api/relay-owners/x/cap', { cap: 1 }],
];
const RELAY_READS = ['/api/remote-link', '/api/relay-admin', '/api/relay-computers', '/api/relay-owners'];

test('the relay routes refuse without the sign-in cookie, without Ledung\'s Origin and without the open page (issue #237)', async () => {
  const before = fs.existsSync(path.join(relayDir, 'relay-admin.json')) ? fs.readFileSync(path.join(relayDir, 'relay-admin.json'), 'utf8') : null;
  const json = { 'content-type': 'application/json' };
  for (const [route, body] of RELAY_CHANGES) {
    const text = JSON.stringify(body);
    assert.equal((await request({ method: 'POST', path: route, headers: json, body: text })).status, 401, `${route}: no cookie`);
    assert.equal((await request({ method: 'POST', path: route, headers: { ...json, cookie: COOKIE }, body: text })).status, 403, `${route}: no Origin`);
    assert.equal((await request({ method: 'POST', path: route, headers: { ...json, cookie: COOKIE, origin: 'https://evil.example' }, body: text })).status, 403, `${route}: another Origin`);
    const noPage = await change(route, body);
    assert.equal(noPage.status, 403, `${route}: cookie and Origin, but no open page`);
    assert.match(errorOf(noPage), /open page/, route);
    assert.equal((await request({ method: 'POST', path: route, headers: { ...json, host: `evil.example:${PORT}`, cookie: COOKIE, origin: ORIGIN }, body: text })).status, 403, `${route}: unknown Host`);
  }
  for (const route of RELAY_READS) {
    assert.equal((await request({ path: route })).status, 401, `${route}: no cookie`);
    assert.equal((await request({ path: route, headers: { host: `evil.example:${PORT}`, cookie: COOKIE } })).status, 403, `${route}: unknown Host`);
  }
  const after = fs.existsSync(path.join(relayDir, 'relay-admin.json')) ? fs.readFileSync(path.join(relayDir, 'relay-admin.json'), 'utf8') : null;
  assert.equal(after, before, 'no refused request made or changed the admin settings');
});

test('the relay routes are refused through the public name, even to a paired device (issue #237)', async () => {
  const { cookie } = await pairDevice('Relay phone');
  for (const route of RELAY_READS) assert.equal((await pub({ path: route, headers: { cookie } })).status, 403, route);
  for (const [route, body] of RELAY_CHANGES) {
    const res = await pubChange(route, body, cookie);
    assert.equal(res.status, 403, `${route}: ${res.body}`);
  }
});

test('the page never receives the relay admin key or the Cloudflare token (issue #237)', async () => {
  const page = await livePage();
  const withKey = { 'x-ledung-page': page.key };
  const token = 'cf-token-that-must-stay-here-0123456789';
  assert.equal((await change('/api/relay-admin', { relay: 'wss://relay.example.test', cloudflareToken: token }, withKey)).status, 200);
  const made = await change('/api/relay-admin-key', {}, withKey);
  assert.equal(made.status, 200, made.body);
  page.close();
  const saved = JSON.parse(fs.readFileSync(path.join(relayDir, 'relay-admin.json'), 'utf8'));
  assert.equal(saved.cloudflareToken, token, 'kept in the data folder');
  assert.ok(typeof saved.adminKey === 'string' && saved.adminKey.length >= 43, 'a 256-bit key');
  const keySha256 = crypto.createHash('sha256').update(saved.adminKey, 'utf8').digest('hex');
  const view = JSON.parse((await request({ path: '/api/relay-admin', headers: { cookie: COOKIE } })).body);
  assert.deepEqual(view, { relay: 'wss://relay.example.test', keySha256, tokenSet: true });
  const answers = [
    made.body,
    JSON.stringify(view),
    (await request({ path: '/api/state', headers: { cookie: COOKIE } })).body,
    JSON.stringify(await helloOf({ cookie: COOKIE, origin: ORIGIN })),
    (await request({ path: '/api/remote-link', headers: { cookie: COOKIE } })).body,
  ];
  for (const body of answers) {
    assert.equal(body.includes(token), false, 'no Cloudflare token');
    assert.equal(body.includes(saved.adminKey), false, 'no admin key');
  }
});

test('a relay set in the config file can\'t be joined over or left from the page (issue #237)', async () => {
  const page = await livePage();
  const withKey = { 'x-ledung-page': page.key };
  const join = await change('/api/remote-join', { code: 'relay.example.test/ABCD-ABCD-ABCD-ABCD-ABCD-ABCD-ABCD' }, withKey);
  assert.equal(join.status, 400);
  assert.match(errorOf(join), /config file/);
  const leave = await change('/api/remote-leave', {}, withKey);
  assert.equal(leave.status, 400);
  assert.match(errorOf(leave), /config file/);
  page.close();
  assert.deepEqual(JSON.parse((await request({ path: '/api/remote-link', headers: { cookie: COOKIE } })).body), { source: 'config', publicName: PUBLIC });
});

// Issue #263: a manager's Settings action runs on the user's own words only when they were given on this computer
// (Martin's b on question #447). The routes mark it; through the public name, unlocked, words still reach the
// manager but are not marked, so the action's prompt comes, signed on the phone.
// #765: through the public name typed words are marked 'public' (they back an order, never a Settings action); an
// answer stays not-here, and the order check reads it from who answered (orders.ts attest).
test('typed words and answers to a manager are marked as given here only on this computer (#263), typed through the public name as public (#765)', async () => {
  const seen: { text: string; here: unknown }[] = [];
  type Spied = (...a: unknown[]) => Promise<unknown>;
  const s = sessions as unknown as { send: Spied; answerQuestion: Spied; messageManager: Spied; start: Spied };
  const { send, answerQuestion, messageManager, start } = s;
  s.send = async (_id, text, here) => { seen.push({ text: String(text), here }); };
  s.answerQuestion = async (_id, answer, here) => { seen.push({ text: String(answer), here }); return {}; };
  s.messageManager = async (_p, text, here) => { seen.push({ text: String(text), here }); return {}; };
  s.start = async (_p, text, opts) => { seen.push({ text: String(text), here: (opts as { here?: boolean }).here }); return {}; };
  const all = (pathFor: (c: string) => string) => [
    ['/api/sessions/m1/messages', { text: 'make an admin key' }],
    [`/api/questions/${managerQuestion}/answer`, { answer: 'Yes' }],
    ['/api/projects/p/manager', { text: 'invite Anna' }],
    ['/api/sessions', { project: 'p', role: 'manager', text: 'new link code' }],
  ].map(([p, body]) => [pathFor(p as string), body] as const);
  const expected = (here: boolean) => ['make an admin key', 'Yes', 'invite Anna', 'new link code']
    .map((text) => ({ text, here: here || text === 'Yes' ? here : 'public' }));
  const d = await deviceWithPasskey('Words phone');
  const page = await livePage();
  try {
    for (const [p, body] of all((x) => x)) assert.equal((await change(p, body, { 'x-ledung-page': page.key })).status, 200, p);
    assert.deepEqual(seen.splice(0), expected(true), 'on this computer');
    assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 200);
    for (const [p, body] of all((x) => x)) assert.equal((await pubChange(p, JSON.stringify(body), d.cookie, d.withKey)).status, 200, p);
    assert.deepEqual(seen, expected(false), 'through the public name');
  } finally {
    Object.assign(s, { send, answerQuestion, messageManager, start });
    page.close();
    d.page.close();
  }
});

test("a manager's Settings tools run the routes' own code and never hand the session the admin key (#263)", async () => {
  const m = (sessions as unknown as { management: { relayAdminKey(id: string): string; settingsStatus(id: string): string; linkCode(id: string): string } }).management;
  const made = m.relayAdminKey('m1');
  const saved = JSON.parse(fs.readFileSync(path.join(relayDir, 'relay-admin.json'), 'utf8'));
  const keySha256 = crypto.createHash('sha256').update(saved.adminKey, 'utf8').digest('hex');
  assert.ok(made.includes(keySha256), 'the hash, as Settings shows it');
  const status = m.settingsStatus('m1');
  for (const out of [made, status]) {
    assert.equal(out.includes(saved.adminKey), false, 'no admin key');
    if (saved.cloudflareToken) assert.equal(out.includes(saved.cloudflareToken), false, 'no Cloudflare token');
  }
  assert.equal(JSON.parse((await request({ path: '/api/relay-admin', headers: { cookie: COOKIE } })).body).keySha256, keySha256, "the page's Settings shows the same key");
  // Linking needs end to end, as the page's button does.
  assert.throws(() => m.linkCode('m1'), /end-to-end/);
});

test('shortcuts on this computer need the sign-in, and adding or removing them needs the open page (issue #415)', async () => {
  const app = path.join(shortcutDir, 'Applications', 'Ledung.app');
  assert.equal((await request({ path: '/api/shortcuts' })).status, 401);
  const view = await request({ path: '/api/shortcuts', headers: { cookie: COOKIE } });
  assert.equal(view.status, 200);
  assert.equal(JSON.parse(view.body).asked, false);
  const body = { action: 'add' };
  assert.equal((await request({ method: 'POST', path: '/api/shortcuts', headers: { cookie: COOKIE, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status, 403, 'no origin');
  // A script with the token file has the cookie and can send the Origin: it still can't write outside the data folder.
  const refused = await change('/api/shortcuts', body);
  assert.equal(refused.status, 403);
  assert.match(errorOf(refused), /open page/);
  assert.equal(fs.existsSync(app), false);
  const page = await livePage();
  try {
    const wrong = await change('/api/shortcuts', { action: 'anything' }, { 'x-ledung-page': page.key });
    assert.equal(wrong.status, 400);
    assert.match(errorOf(wrong), /add, remove or decline/);
    const added = await change('/api/shortcuts', body, { 'x-ledung-page': page.key });
    assert.equal(added.status, 200, added.body);
    assert.ok(fs.existsSync(path.join(app, 'Contents', 'Info.plist')));
    assert.equal(JSON.parse(added.body).asked, true);
    const removed = await change('/api/shortcuts', { action: 'remove' }, { 'x-ledung-page': page.key });
    assert.equal(removed.status, 200, removed.body);
    assert.equal(fs.existsSync(app), false);
  } finally {
    page.close();
  }
});

test('shortcuts are made only on this computer: a paired device, unlocked and signing, is refused (issue #415)', async () => {
  const d = await deviceWithPasskey('Shortcut phone');
  try {
    assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 200);
    const here = /Shortcuts are made in Settings on the computer Ledung runs on/;
    const view = await pub({ path: '/api/shortcuts', headers: { cookie: d.cookie } });
    assert.equal(view.status, 403, view.body);
    assert.match(errorOf(view), here);
    const body = JSON.stringify({ action: 'add' });
    const res = await pubChange('/api/shortcuts', body, d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/shortcuts', body) });
    assert.equal(res.status, 403, res.body);
    assert.match(errorOf(res), here);
    assert.equal(fs.existsSync(path.join(shortcutDir, 'Applications', 'Ledung.app')), false);
  } finally {
    d.page.close();
  }
});

test('the desktop app is opened only from this computer: a paired device, unlocked and signing, is refused (#409)', async () => {
  const d = await deviceWithPasskey('Desktop phone');
  try {
    assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 200);
    const before = desktopOpens;
    const res = await pubChange('/api/open-desktop-app', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/open-desktop-app', '{}') });
    assert.equal(res.status, 403, res.body);
    assert.match(errorOf(res), /The desktop app is opened on the computer Ledung runs on/);
    assert.equal(desktopOpens, before, 'not opened');
    // This computer's own open page (positive branch): opened.
    const page = await livePage();
    try {
      const local = await change('/api/open-desktop-app', {}, { 'x-ledung-page': page.key });
      assert.equal(local.status, 200, local.body);
      assert.equal(desktopOpens, before + 1);
    } finally {
      page.close();
    }
  } finally {
    d.page.close();
  }
});

test("the tray icon's switch needs the sign-in, and switching it the open page on this computer (issue #347)", async () => {
  assert.equal((await request({ path: '/api/tray' })).status, 401);
  const view = await request({ path: '/api/tray', headers: { cookie: COOKIE } });
  assert.equal(view.status, 200, view.body);
  assert.deepEqual(JSON.parse(view.body), { kind: 'windows', on: false });
  const body = { on: true };
  assert.equal((await request({ method: 'POST', path: '/api/tray', headers: { cookie: COOKIE, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status, 403, 'no origin');
  const refused = await change('/api/tray', body);
  assert.equal(refused.status, 403);
  assert.match(errorOf(refused), /open page/);
  const page = await livePage();
  try {
    const wrong = await change('/api/tray', { on: 'yes' }, { 'x-ledung-page': page.key });
    assert.equal(wrong.status, 400);
    const on = await change('/api/tray', body, { 'x-ledung-page': page.key });
    assert.equal(on.status, 200, on.body);
    assert.deepEqual(JSON.parse(on.body), { kind: 'windows', on: true });
    const off = await change('/api/tray', { on: false }, { 'x-ledung-page': page.key });
    assert.deepEqual(JSON.parse(off.body), { kind: 'windows', on: false });
  } finally {
    page.close();
  }
  assert.equal(traySwitch.wanted(), false);
});

test("the tray icon is switched only on this computer: a paired device, unlocked and signing, is refused (issue #347)", async () => {
  const d = await deviceWithPasskey('Tray phone');
  try {
    assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 200);
    const here = /Ledung's icon is switched in Settings on the computer Ledung runs on/;
    const view = await pub({ path: '/api/tray', headers: { cookie: d.cookie } });
    assert.equal(view.status, 403, view.body);
    assert.match(errorOf(view), here);
    const body = JSON.stringify({ on: true });
    const res = await pubChange('/api/tray', body, d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/tray', body) });
    assert.equal(res.status, 403, res.body);
    assert.match(errorOf(res), here);
    assert.equal(traySwitch.wanted(), false);
  } finally {
    d.page.close();
  }
});

// Stop Ledung (issue #456): Settings' button and `ledung stop`. Only from this computer, which can start it again; the
// sign-in cookie and Ledung's own Origin as for every change.
test('Stop Ledung is refused through the public name, even to a paired device, unlocked and signing (issue #456)', async () => {
  const d = await deviceWithPasskey('Stopping phone');
  try {
    assert.equal((await pubChange('/api/device-unlock', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/device-unlock', '{}') })).status, 200);
    const res = await pubChange('/api/stop', '{}', d.cookie, { ...d.withKey, 'x-ledung-passkey': await d.sign('/api/stop', '{}') });
    assert.equal(res.status, 403, res.body);
    assert.match(errorOf(res), /Ledung is stopped in Settings on the computer Ledung runs on/);
  } finally {
    d.page.close();
  }
});

test('Stop Ledung needs the sign-in and the origin, and stops only from this computer (issue #456)', async (t) => {
  const stopPort = await freePort();
  let stops = 0;
  const ip = networkAddress();
  const stopping = new LedungServer({ port: stopPort, token: TOKEN, store: paneStore, manager: sessions, webRoot, onStop: () => { stops++; }, lanBind: ip ?? undefined, lanNames: ip ? [ip] : [] });
  await stopping.listen();
  try {
    const at = (address: string, headers: Record<string, string>) => requestAt(address, stopPort, { method: 'POST', path: '/api/stop', headers: { 'content-type': 'application/json', ...headers }, body: '{}' });
    const origin = `http://127.0.0.1:${stopPort}`;
    assert.equal((await at('127.0.0.1', { origin })).status, 401, 'no sign-in');
    assert.equal((await at('127.0.0.1', { cookie: COOKIE })).status, 403, 'no origin');
    assert.equal((await at('127.0.0.1', { cookie: COOKIE, origin: 'https://evil.example' })).status, 403, 'another origin');
    if (ip) {
      // Signed in from another computer on the network: it could stop Ledung but never start it again.
      const lan = await at(ip, { cookie: COOKIE, origin: `http://${ip}:${stopPort}` });
      assert.equal(lan.status, 403, lan.body);
      assert.match(errorOf(lan), /Ledung is stopped on the computer it runs on/);
    } else t.diagnostic('no network address: the local network case was not run');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(stops, 0);
    const ok = await at('127.0.0.1', { cookie: COOKIE, origin });
    assert.equal(ok.status, 200, ok.body);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(stops, 1, 'stopped once, after the answer');
  } finally {
    await stopping.close();
  }
  // Without a stop handler, as the main test server: there is nothing to stop.
  const none = await change('/api/stop', {});
  assert.equal(none.status, 404, none.body);
});

test('`ledung stop` proves it is Ledung, sends the sign-in, and waits until Ledung is gone (issue #456)', async () => {
  const stopPort = await freePort();
  const dir = fs.mkdtempSync(path.join(appDir(), '.test', 'stop-'));
  let stopping: LedungServer | null = null;
  try {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ port: stopPort }));
    const data = path.join(dir, 'data');
    fs.mkdirSync(data);
    const lines: string[] = [];
    const opts = { configFile: path.join(dir, 'config.json'), dataDir: data, print: (l: string) => lines.push(l), stoppedMs: 10_000 };
    // No token, and nothing on the port: not running, exit 3, and nothing sent.
    assert.equal(await stopRunning(opts), 3);
    fs.writeFileSync(path.join(data, 'auth-token'), TOKEN);
    stopping = new LedungServer({ port: stopPort, token: TOKEN, store: paneStore, manager: sessions, webRoot, onStop: () => void stopping?.close() });
    await stopping.listen();
    assert.equal(await stopRunning(opts), 0);
    assert.deepEqual(lines, ['Ledung is not running.', 'Stopping Ledung and its sessions...', 'Ledung stopped.']);
    assert.equal(await stopRunning(opts), 3, 'gone');
  } finally {
    // Closed already when the stop worked; a failed one must not keep the test run open.
    await stopping?.close().catch(() => {});
    removeTemp(dir);
  }
});

/** One of this computer's own network addresses (IPv4, not loopback), or null when it has none. */
function networkAddress(): string | null {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return null;
}

function requestAt(address: string, port: number, opts: { method?: string; path: string; headers?: Record<string, string>; body?: string }) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ host: address, port, method: opts.method ?? 'GET', path: opts.path, headers: { host: `${address}:${port}`, ...opts.headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode!, body }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

// "lan" and "lanSignIn" let a browser on another computer sign in and open a page of its own; it still must not write
// Ledung.lnk or Ledung.app on this computer (test review of PR #432, finding 1).
test('shortcuts are made only on this computer: a signed-in page on the local network is refused (issue #415)', async (t) => {
  const ip = networkAddress();
  if (!ip) return t.skip('this computer has no network address to come from');
  const lanPort = await freePort();
  const lan = new LedungServer({ port: lanPort, token: TOKEN, store: paneStore, manager: sessions, webRoot, shortcuts, lanBind: ip, lanNames: [ip] });
  await lan.listen();
  try {
    const here = /Shortcuts are made in Settings on the computer Ledung runs on/;
    // The same server from this computer: the guard lets it through (and the POST then wants the open page).
    const local = await requestAt('127.0.0.1', lanPort, { path: '/api/shortcuts', headers: { cookie: COOKIE } });
    assert.equal(local.status, 200, local.body);
    const body = JSON.stringify({ action: 'add' });
    const post = (address: string) => requestAt(address, lanPort, { method: 'POST', path: '/api/shortcuts', headers: { cookie: COOKIE, origin: `http://${address}:${lanPort}`, 'content-type': 'application/json' }, body });
    const localPost = await post('127.0.0.1');
    assert.equal(localPost.status, 403, localPost.body);
    assert.match(errorOf(localPost), /open page/);
    // From this computer's network address, as another computer on the network would come.
    const view = await requestAt(ip, lanPort, { path: '/api/shortcuts', headers: { cookie: COOKIE } });
    assert.equal(view.status, 403, view.body);
    assert.match(errorOf(view), here);
    const res = await post(ip);
    assert.equal(res.status, 403, res.body);
    assert.match(errorOf(res), here);
    assert.equal((await requestAt(ip, lanPort, { path: `/running?nonce=${'0'.repeat(32)}` })).status, 404, 'the open-or-start check answers only this computer');
    assert.equal(fs.existsSync(path.join(shortcutDir, 'Applications', 'Ledung.app')), false);
  } finally {
    await lan.close();
  }
});

// Issue #330, Done 3: the phone on the home network gets the same compressed answer.
test('API answers go compressed on the local network address too (issue #330)', async (t) => {
  const ip = networkAddress();
  if (!ip) return t.skip('this computer has no network address to come from');
  const zlib = await import('node:zlib');
  const lanPort = await freePort();
  const lan = new LedungServer({ port: lanPort, token: TOKEN, store: paneStore, manager: sessions, webRoot, lanBind: ip, lanNames: [ip] });
  await lan.listen();
  try {
    paneStore.createSession({ id: 'pack330lan', project: 'p', runner: 'local', title: 'long chat', parentId: null, permissionMode: 'default', role: 'session' });
    for (let i = 0; i < 100; i++) {
      paneStore.addMessage('pack330lan', 'sdk', { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: `Reply ${i}, over the network.` }] } });
    }
    const got = await new Promise<{ status: number; headers: http.IncomingHttpHeaders; bytes: Buffer }>((resolve, reject) => {
      const req = http.request({ host: ip, port: lanPort, path: '/api/sessions/pack330lan/messages', headers: { host: `${ip}:${lanPort}`, cookie: COOKIE, 'accept-encoding': 'br' } }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, bytes: Buffer.concat(parts) }));
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(got.status, 200, got.bytes.toString());
    assert.equal(got.headers['content-encoding'], 'br');
    const answer = JSON.parse(zlib.brotliDecompressSync(got.bytes).toString());
    assert.equal(answer.length, 100);
  } finally {
    await lan.close();
  }
});

// The launchers' open-or-start check (review of PR #432, Important 1): Ledung proves it holds the token for the
// launcher's nonce, so the launcher never sends the token to another program on the port.
test('/running answers the proof of the token without the token, and only on this computer (issue #415)', async () => {
  const nonce = crypto.randomBytes(16).toString('hex');
  const res = await request({ path: `/running?nonce=${nonce}` });
  assert.equal(res.status, 200, res.body);
  assert.equal(JSON.parse(res.body).proof, crypto.createHmac('sha256', TOKEN).update(`ledung-running:${nonce}`).digest('hex'));
  assert.ok(!res.body.includes(TOKEN) && !JSON.stringify(res.headers).includes(TOKEN), 'no token in the answer');
  assert.equal((await request({ path: '/running?nonce=short' })).status, 400);
  assert.equal((await request({ path: '/running' })).status, 400);
  assert.equal((await request({ method: 'POST', path: `/running?nonce=${nonce}`, headers: { origin: ORIGIN } })).status, 405);
  assert.equal((await pub({ path: `/running?nonce=${nonce}` })).status, 404, 'through the public name');
});

// The workflow page (issue #310): a project's flow, read-only, behind the sign-in and Host check like the file viewer,
// and only from inside the project folder.
test("a project's flow needs the sign-in and Ledung's own Host, is read-only, and never reads outside the project", async (t) => {
  const folder = path.join(projectRoot, '.ledung', 'workflow');
  fs.mkdirSync(path.join(folder, 'briefs'), { recursive: true });
  t.after(() => fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true }));
  const flow = { version: 1, blocks: [{ id: 'a', kind: 'work', title: 'A', brief: 'briefs/a.md', outcomes: [{ word: 'Next', to: 'b' }] }, { id: 'b', kind: 'work', title: 'B', brief: 'briefs/out.md' }] };
  fs.writeFileSync(path.join(folder, 'flow.json'), JSON.stringify(flow));
  fs.writeFileSync(path.join(folder, 'briefs', 'a.md'), '# A brief');
  fs.writeFileSync(path.join(path.dirname(projectRoot), 'ledung-secret.md'), 'SECRET');
  t.after(() => fs.rmSync(path.join(path.dirname(projectRoot), 'ledung-secret.md'), { force: true }));
  let linked = true;
  try {
    fs.symlinkSync(path.join(path.dirname(projectRoot), 'ledung-secret.md'), path.join(folder, 'briefs', 'out.md'));
  } catch {
    linked = false;
  }
  const p = '/api/projects/p/flow';
  assert.equal((await request({ path: p })).status, 401);
  assert.equal((await request({ path: p, headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403);
  // A change without Ledung's own origin is refused before anything (the builder's save, issue #311, is tested below).
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE }, body: '{}' })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' }, body: '{}' })).status, 403);
  const ok = await request({ path: p, headers: { cookie: COOKIE, origin: 'https://evil.example' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['access-control-allow-origin'], undefined, 'no other site may read it');
  const view = JSON.parse(ok.body);
  assert.equal(view.source.kind, 'project');
  assert.deepEqual(view.texts, { 'briefs/a.md': '# A brief' });
  assert.equal(ok.body.includes('SECRET'), false);
  if (linked) assert.deepEqual(view.problems, [{ at: 'briefs/out.md', message: "can't be read: Only files inside the project folder can be shown." }]);
  // A path in flow.json that climbs out is refused by the format itself; nothing is read for it.
  fs.writeFileSync(path.join(folder, 'flow.json'), JSON.stringify({ ...flow, blocks: [{ id: 'a', kind: 'work', title: 'A', brief: '../../../ledung-secret.md' }] }));
  const climb = await request({ path: p, headers: { cookie: COOKIE } });
  assert.equal(JSON.parse(climb.body).flow, null);
  assert.equal(climb.body.includes('SECRET'), false);
  assert.match(JSON.parse(climb.body).problems[0].at, /^blocks\.a\.brief$/);
  const nope = await request({ path: '/api/projects/nope/flow', headers: { cookie: COOKIE } });
  assert.equal(nope.status, 400);
  assert.match(JSON.parse(nope.body).error, /no project named "nope"/);
  // Its runs (workflow part 3c): read like the flow, behind the sign-in and the Host check.
  const runs = '/api/projects/p/runs';
  assert.equal((await request({ path: runs })).status, 401);
  assert.equal((await request({ path: runs, headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403);
  const listed = await request({ path: runs, headers: { cookie: COOKIE } });
  assert.equal(listed.status, 200);
  assert.deepEqual(JSON.parse(listed.body), []);
  assert.equal((await request({ path: '/api/projects/nope/runs', headers: { cookie: COOKIE } })).status, 400);
  // A proposed workflow change (part 3e), for its review page: the same checks.
  assert.equal((await request({ path: '/api/projects/p/proposals/1' })).status, 401);
  assert.equal((await request({ path: '/api/projects/p/proposals/1', headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403);
  assert.equal((await request({ path: '/api/projects/p/proposals/1', headers: { cookie: COOKIE } })).status, 400);
});

// The builder saves (issue #311, part 2, design decision 4): a change like any other (sign-in, Host, Origin, and through
// the public name an unlocked device), only into the project's own .ledung/workflow, only the files the format knows,
// within the limits, never through a link, and each replacing the version the page read.
test("the builder's save needs the sign-in, Ledung's own Host and Origin, and writes only the format's files inside the project's own workflow folder", async (t) => {
  const folder = path.join(projectRoot, '.ledung', 'workflow');
  t.after(() => fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true }));
  fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
  const p = '/api/projects/p/flow';
  const flow = JSON.stringify({ version: 1, manager: 'manager.md', blocks: [{ id: 'a', kind: 'work', title: 'A', runs: 'manager', brief: 'briefs/a.md' }] });
  const files = [{ path: 'briefs/a.md', text: '# A', base: null }, { path: 'manager.md', text: '# Manager', base: null }, { path: 'flow.json', text: flow, base: null }];
  const body = JSON.stringify({ files });
  const json = { 'content-type': 'application/json' };
  // Refused before anything is written: no sign-in, another Host, no or another Origin.
  assert.equal((await request({ method: 'POST', path: p, headers: { ...json, origin: ORIGIN }, body })).status, 401);
  assert.equal((await request({ method: 'POST', path: p, headers: { ...json, cookie: COOKIE, origin: ORIGIN, host: 'evil.example:80' }, body })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: { ...json, cookie: COOKIE }, body })).status, 403);
  assert.equal((await request({ method: 'POST', path: p, headers: { ...json, cookie: COOKIE, origin: 'https://evil.example' }, body })).status, 403);
  assert.equal(fs.existsSync(folder), false, 'nothing was written');
  // Through the public name a paired device that isn't unlocked can't save either.
  const d = await deviceWithPasskey('Builder phone');
  try {
    const locked = await pubChange(p, body, d.cookie, d.withKey);
    assert.equal(locked.status, 403, locked.body);
    assert.match(errorOf(locked), /locked/);
  } finally {
    d.page.close();
  }
  assert.equal(fs.existsSync(folder), false, 'nothing was written');

  // Only from the open page: a script with the sign-in token alone can't rewrite what a manager follows (review, #104 F1).
  const noPage = await change(p, { files });
  assert.equal(noPage.status, 403, noPage.body);
  assert.match(errorOf(noPage), /open page/);
  assert.equal(fs.existsSync(folder), false, 'nothing was written');
  const page = await livePage();
  t.after(() => page.close());
  const save = (b: unknown) => change(p, b, { 'x-ledung-page': page.key });

  // Saved: the files are in the project's own folder, and the answer is the workflow as it now reads.
  const saved = await save({ files });
  assert.equal(saved.status, 200, saved.body);
  const view = JSON.parse(saved.body);
  assert.deepEqual(view.texts, { 'briefs/a.md': '# A', 'manager.md': '# Manager' });
  assert.equal(view.raw, flow);
  assert.equal(view.saveTo, folder);
  assert.equal(fs.readFileSync(path.join(folder, 'flow.json'), 'utf8'), flow);

  // Only the files the format knows, and only inside the workflow folder.
  for (const bad of ['../../outside.md', '../flow.json', 'briefs/../../../ledung-escaped.md', '/etc/x.md', 'C:/x.md', 'briefs\\x.md', 'briefs/sub/x.md', 'notes.txt', 'briefs/x.txt', 'overlays/.hidden.md', 'secrets/x.md', 'flow.json/x.md', 'roles/x.md', 'manager.md/x.md', 'briefs/manager.md/x.md', 'Manager.md', '../manager.md']) {
    const res = await save({ files: [{ path: bad, text: 'x', base: null }] });
    assert.equal(res.status, 400, bad);
    assert.match(errorOf(res), /not a file the workflow's format has/, bad);
  }
  assert.equal(fs.existsSync(path.join(projectRoot, 'outside.md')), false);
  assert.equal(fs.existsSync(path.join(path.dirname(projectRoot), 'ledung-escaped.md')), false);
  // Sizes: one text, all of them, the request; and a flow.json that would be no flow at all.
  assert.match(errorOf(await save({ files: [{ path: 'briefs/big.md', text: 'x'.repeat(256 * 1024 + 1), base: null }] })), /larger than the 256 KB/);
  const many = Array.from({ length: 20 }, (_, i) => ({ path: `briefs/b${i}.md`, text: 'x'.repeat(250 * 1024), base: null }));
  assert.match(errorOf(await save({ files: many })), /Together the files are larger than the 4 MB/);
  // Past the body limit the request is refused while it comes in: a 413, or the connection cut before the answer.
  const huge = await request({ method: 'POST', path: p, headers: { ...json, cookie: COOKIE, origin: ORIGIN, 'x-ledung-page': page.key, connection: 'close' }, body: JSON.stringify({ files: [{ path: 'rules.md', text: 'x'.repeat(7 * 1024 * 1024), base: null }] }) }).catch((e: NodeJS.ErrnoException) => ({ status: e.code }));
  assert.ok(huge.status === 413 || huge.status === 'ECONNRESET' || huge.status === 'EPIPE', String(huge.status));
  assert.equal(fs.existsSync(path.join(folder, 'rules.md')), false);
  assert.match(errorOf(await save({ files: [{ path: 'flow.json', text: '{"version":1,"blocks":[]}', base: view.versions['flow.json'] }] })), /would not be a flow/);
  assert.match(errorOf(await save({ files: [] })), /nothing to save/);
  assert.match(errorOf(await save({ files: [{ path: 'rules.md', text: 'a', base: null }, { path: 'rules.md', text: 'b', base: null }] })), /given twice/);
  assert.equal(fs.readdirSync(path.join(folder, 'briefs')).join(), 'a.md', 'none of those was written');

  // Each file replaces the version the page read: a stale or made-up version, or a new file that is there already, is refused.
  assert.match(errorOf(await save({ files: [{ path: 'briefs/a.md', text: '# B', base: '0000000000000000' }] })), /has changed since the page read the workflow/);
  assert.match(errorOf(await save({ files: [{ path: 'briefs/a.md', text: '# B', base: null }] })), /already in the workflow folder/);
  assert.match(errorOf(await save({ files: [{ path: 'briefs/a.md', text: '# B', base: 'not a version' }] })), /which version it replaces/);
  assert.equal(fs.readFileSync(path.join(folder, 'briefs', 'a.md'), 'utf8'), '# A');
  const again = await save({ files: [{ path: 'briefs/a.md', text: '# B', base: view.versions['briefs/a.md'] }] });
  assert.equal(again.status, 200, again.body);
  assert.equal(fs.readFileSync(path.join(folder, 'briefs', 'a.md'), 'utf8'), '# B');

  // Never through a link: the workflow folder that is a link (a junction on Windows) to somewhere else is not written to.
  const outside = path.join(path.dirname(projectRoot), `ledung-builder-outside-${process.pid}`);
  fs.mkdirSync(outside, { recursive: true });
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
  fs.mkdirSync(path.join(projectRoot, '.ledung'));
  fs.symlinkSync(outside, folder, 'junction');
  const viaLink = await save({ files: [{ path: 'rules.md', text: 'CHANGED', base: null }] });
  assert.equal(viaLink.status, 400, viaLink.body);
  assert.match(errorOf(viaLink), /\.ledung\/workflow is a link/);
  assert.equal(fs.existsSync(path.join(outside, 'rules.md')), false);
  fs.rmSync(folder, { recursive: true, force: true });
});

// Saves are one at a time per project (security review of PR #89, finding 2): two started together from the same
// version can't both pass the version check, so the second never silently overwrites the first.
test("two saves of a project's workflow from the same version: the first is saved, the second refused", async (t) => {
  t.after(() => fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true }));
  fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
  const flow = JSON.stringify({ version: 1, blocks: [{ id: 'a', kind: 'work', title: 'A', runs: 'manager', brief: 'briefs/a.md' }] });
  await sessions.saveFlow('p', [{ path: 'briefs/a.md', text: '# A', base: null }, { path: 'flow.json', text: flow, base: null }]);
  const base = (await sessions.flowView('p')).versions['briefs/a.md'];
  assert.ok(base, 'the brief has a version');
  const [one, two] = await Promise.allSettled([
    sessions.saveFlow('p', [{ path: 'briefs/a.md', text: '# One', base }]),
    sessions.saveFlow('p', [{ path: 'briefs/a.md', text: '# Two', base }]),
  ]);
  assert.equal(one.status, 'fulfilled', one.status === 'rejected' ? String(one.reason) : '');
  assert.equal(two.status, 'rejected');
  assert.match(String((two as PromiseRejectedResult).reason), /has changed since the page read the workflow/);
  assert.equal(fs.readFileSync(path.join(projectRoot, '.ledung', 'workflow', 'briefs', 'a.md'), 'utf8'), '# One');
});

// A project whose folder is also a shared workflow's (ledung#109): its flow is the one every project following that
// workflow runs, so the builder must not save it from this project's page; #311's rule, "never into a shared workflow's
// folder", holds by the back door too. The same folder, a link to it, and a workflow folder linked into the project's.
test("a project whose folder is a shared workflow's, or links to it, shows that flow read-only and its save is refused; an ordinary project's save still works", async (t) => {
  // The EXERCISED line goes to a data folder of the test's own, never the real one.
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-109-data-'));
  const savedData = process.env.LEDUNG_DATA_DIR;
  process.env.LEDUNG_DATA_DIR = data;
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-109-shared-'));
  const linkToProject = path.join(os.tmpdir(), `ledung-109-link-${process.pid}`);
  const before = sessions.currentConfig;
  t.after(() => {
    sessions.applyConfig(before, []);
    if (savedData === undefined) delete process.env.LEDUNG_DATA_DIR;
    else process.env.LEDUNG_DATA_DIR = savedData;
    fs.rmSync(linkToProject, { recursive: true, force: true });
    fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
    removeTemp(shared);
    removeTemp(data);
  });
  fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
  const sharedFlow = JSON.stringify({ version: 1, title: 'Shared', blocks: [{ id: 'a', kind: 'work', title: 'A', runs: 'manager' }] });
  fs.mkdirSync(path.join(shared, '.ledung', 'workflow'), { recursive: true });
  fs.writeFileSync(path.join(shared, '.ledung', 'workflow', 'flow.json'), sharedFlow);
  // Project p follows the first workflow (it names none), so this one.
  const useWorkflow = (folder: string) => sessions.applyConfig({ ...before, workflows: [{ name: 'proc', folder, managerFile: 'lead.md', sessionFile: 'worker.md', projectConfig: 'LEAD.md' }] }, []);
  const p = '/api/projects/p/flow';
  const page = await livePage();
  t.after(() => page.close());
  const save = (b: unknown) => change(p, b, { 'x-ledung-page': page.key });
  const view = async () => JSON.parse((await request({ path: p, headers: { cookie: COOKIE } })).body);
  const own = path.join(projectRoot, '.ledung', 'workflow');
  const flow = (title: string) => JSON.stringify({ version: 1, title, blocks: [{ id: 'a', kind: 'work', title: 'A', runs: 'manager' }] });

  // An ordinary project that follows the workflow: its own folder is where Save goes, and the save is written there.
  useWorkflow(shared);
  const ordinary = await view();
  assert.equal(ordinary.saveTo, own);
  assert.equal(ordinary.readOnly, undefined);
  assert.equal(ordinary.source.kind, 'workflow', 'it shows the shared flow until it has one of its own');
  const ok = await save({ files: [{ path: 'flow.json', text: flow('Own'), base: null }] });
  assert.equal(ok.status, 200, ok.body);
  const ownVersion = JSON.parse(ok.body).versions['flow.json'];
  assert.equal(fs.readFileSync(path.join(own, 'flow.json'), 'utf8'), flow('Own'));
  assert.equal(fs.readFileSync(path.join(shared, '.ledung', 'workflow', 'flow.json'), 'utf8'), sharedFlow, 'the shared flow is untouched');

  // The project's folder is the workflow's folder: by its own path, through a link (a junction on Windows) to it, and
  // with the workflow's .ledung/workflow a link to the project's.
  fs.symlinkSync(projectRoot, linkToProject, 'junction');
  const flowLink = path.join(shared, '.ledung', 'workflow');
  for (const [how, folder, setUp] of [
    ['the same folder', projectRoot, () => {}],
    ['a link to it', linkToProject, () => {}],
    ["the workflow's flow folder linked to the project's", shared, () => {
      fs.rmSync(flowLink, { recursive: true, force: true });
      fs.symlinkSync(own, flowLink, 'junction');
    }],
  ] as const) {
    setUp();
    useWorkflow(folder);
    // The back door first: a save straight to the route, with the version it replaces, is refused with the reason.
    const refused = await save({ files: [{ path: 'flow.json', text: flow('Changed'), base: ownVersion }] });
    assert.equal(refused.status, 400, `${how}: ${refused.body}`);
    assert.match(errorOf(refused), /folder is the shared workflow "proc"'s folder/, how);
    assert.equal(fs.readFileSync(path.join(own, 'flow.json'), 'utf8'), flow('Own'), `${how}: nothing was written`);
    // The front door: the page is offered nowhere to save, and is told why.
    const shown = await view();
    assert.equal(shown.saveTo, null, how);
    assert.match(shown.readOnly, /folder is the shared workflow "proc"'s folder/, how);
    assert.equal(shown.source.kind, 'workflow', how);
    assert.equal(shown.source.workflow, 'proc', how);
    assert.equal(shown.flow.title, 'Own', `${how}: the flow in the folder is still shown`);
  }
});

// The same before either side has a flow folder (review of PR #116): a workflow's repository with no drawn flow yet,
// added as a project, is how #109 was found; its first Save must not create the flow every follower would then run.
test("a project whose folder is a shared workflow's, before either has a flow folder: the first save is refused and creates nothing", async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-109-data-'));
  const savedData = process.env.LEDUNG_DATA_DIR;
  process.env.LEDUNG_DATA_DIR = data;
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-109-shared-'));
  const linkToProject = path.join(os.tmpdir(), `ledung-109-link2-${process.pid}`);
  const before = sessions.currentConfig;
  t.after(() => {
    sessions.applyConfig(before, []);
    if (savedData === undefined) delete process.env.LEDUNG_DATA_DIR;
    else process.env.LEDUNG_DATA_DIR = savedData;
    fs.rmSync(linkToProject, { recursive: true, force: true });
    fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
    removeTemp(shared);
    removeTemp(data);
  });
  fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
  fs.symlinkSync(projectRoot, linkToProject, 'junction');
  const useWorkflow = (folder: string) => sessions.applyConfig({ ...before, workflows: [{ name: 'proc', folder, managerFile: 'lead.md', sessionFile: 'worker.md', projectConfig: 'LEAD.md' }] }, []);
  const p = '/api/projects/p/flow';
  const page = await livePage();
  t.after(() => page.close());
  const save = (b: unknown) => change(p, b, { 'x-ledung-page': page.key });
  const view = async () => JSON.parse((await request({ path: p, headers: { cookie: COOKIE } })).body);
  const own = path.join(projectRoot, '.ledung', 'workflow');
  const files = [{ path: 'flow.json', text: JSON.stringify({ version: 1, title: 'First', blocks: [{ id: 'a', kind: 'work', title: 'A', runs: 'manager' }] }), base: null }];

  for (const [how, folder] of [['the same folder', projectRoot], ['a link to it', linkToProject]] as const) {
    useWorkflow(folder);
    const refused = await save({ files });
    assert.equal(refused.status, 400, `${how}: ${refused.body}`);
    assert.match(errorOf(refused), /folder is the shared workflow "proc"'s folder/, how);
    assert.equal(fs.existsSync(path.join(projectRoot, '.ledung')), false, `${how}: no flow folder was made`);
    const shown = await view();
    assert.equal(shown.source, null, how);
    assert.equal(shown.saveTo, null, how);
    assert.match(shown.readOnly, /folder is the shared workflow "proc"'s folder/, how);
  }

  // The other way round (code review of PR #116): a workflow's folder linked into the project's, where the flow folder
  // the link leads to isn't there yet. The project's first save would make it, and with it the workflow's live flow.
  const sharedLinked = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-109-linked-'));
  const sharedDangling = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-109-dangling-'));
  t.after(() => {
    removeTemp(sharedLinked);
    removeTemp(sharedDangling);
  });
  fs.mkdirSync(path.join(projectRoot, '.ledung'));
  fs.symlinkSync(path.join(projectRoot, '.ledung'), path.join(sharedLinked, '.ledung'), 'junction');
  fs.mkdirSync(path.join(sharedDangling, '.ledung'));
  fs.symlinkSync(own, path.join(sharedDangling, '.ledung', 'workflow'), 'junction');
  for (const [how, folder] of [["the workflow's .ledung linked to the project's", sharedLinked], ["the workflow's flow folder linked to the project's, not made yet", sharedDangling]] as const) {
    useWorkflow(folder);
    const refused = await save({ files });
    assert.equal(refused.status, 400, `${how}: ${refused.body}`);
    assert.match(errorOf(refused), /folder is the shared workflow "proc"'s folder/, how);
    assert.equal(fs.existsSync(own), false, `${how}: no flow folder was made`);
    assert.equal((await view()).saveTo, null, how);
  }

  // The positive branch: following a workflow elsewhere, the same first save makes the project's own flow folder.
  useWorkflow(shared);
  const ok = await save({ files });
  assert.equal(ok.status, 200, ok.body);
  assert.equal(fs.existsSync(path.join(own, 'flow.json')), true, 'the probe sees a flow folder that was made');
  assert.equal(fs.existsSync(path.join(shared, '.ledung')), false, 'nothing went into the shared folder');
});

// A shared workflow's flow folder linked to a folder inside the project's (review round 2 of PR #116): the project's
// flows/flow.json or briefs/rules.md is then the workflow's live flow.json or rules.md, so its save must be refused too,
// whether that inner folder exists yet or not.
test("a project whose flow folder holds a shared workflow's, through a link to a folder inside it: its save is refused", async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-109-data-'));
  const savedData = process.env.LEDUNG_DATA_DIR;
  process.env.LEDUNG_DATA_DIR = data;
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-109-inner-'));
  const before = sessions.currentConfig;
  t.after(() => {
    sessions.applyConfig(before, []);
    if (savedData === undefined) delete process.env.LEDUNG_DATA_DIR;
    else process.env.LEDUNG_DATA_DIR = savedData;
    fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
    removeTemp(shared);
    removeTemp(data);
  });
  fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
  const useWorkflow = (folder: string) => sessions.applyConfig({ ...before, workflows: [{ name: 'proc', folder, managerFile: 'lead.md', sessionFile: 'worker.md', projectConfig: 'LEAD.md' }] }, []);
  const p = '/api/projects/p/flow';
  const page = await livePage();
  t.after(() => page.close());
  const save = (b: unknown) => change(p, b, { 'x-ledung-page': page.key });
  const own = path.join(projectRoot, '.ledung', 'workflow');
  const flow = JSON.stringify({ version: 1, title: 'Inner', blocks: [{ id: 'a', kind: 'work', title: 'A', runs: 'manager' }] });
  const sharedFlowFolder = path.join(shared, '.ledung', 'workflow');
  fs.mkdirSync(path.join(shared, '.ledung'));

  // The positive branch first: the shared flow folder is a folder of its own, and the project's save is written.
  fs.mkdirSync(sharedFlowFolder);
  useWorkflow(shared);
  const ok = await save({ files: [{ path: 'flows/flow.json', text: flow, base: null }] });
  assert.equal(ok.status, 200, ok.body);
  assert.equal(fs.readFileSync(path.join(own, 'flows', 'flow.json'), 'utf8'), flow, 'the probe sees a file that was written');
  fs.rmSync(path.join(own, 'flows'), { recursive: true, force: true });
  fs.rmSync(sharedFlowFolder, { recursive: true, force: true });

  for (const [how, inner, file, make] of [
    ['linked to flows/, which is there', 'flows', 'flows/flow.json', true],
    ['linked to flows/, not made yet', 'flows', 'flows/flow.json', false],
    ['linked to briefs/, not made yet', 'briefs', 'briefs/rules.md', false],
  ] as const) {
    fs.rmSync(sharedFlowFolder, { recursive: true, force: true });
    fs.rmSync(path.join(own, inner), { recursive: true, force: true });
    if (make) fs.mkdirSync(path.join(own, inner), { recursive: true });
    fs.symlinkSync(path.join(own, inner), sharedFlowFolder, 'junction');
    useWorkflow(shared);
    const refused = await save({ files: [{ path: file, text: file.endsWith('.json') ? flow : '# Rules', base: null }] });
    assert.equal(refused.status, 400, `${how}: ${refused.body}`);
    assert.match(errorOf(refused), /shared workflow "proc"/, how);
    assert.equal(fs.existsSync(path.join(own, ...file.split('/'))), false, `${how}: nothing was written`);
    const shown = JSON.parse((await request({ path: p, headers: { cookie: COOKIE } })).body);
    assert.equal(shown.saveTo, null, how);
    assert.match(shown.readOnly, /shared workflow "proc"/, how);
  }
});

// A link inside a shared workflow's flow folder into the project's (review round 3 of PR #116; Martin, 2026-11-03 12:43,
// Ledung question #1314): its briefs/ or flows/, or one file, linked to the project's makes the project's file the
// workflow's too, so the project's save of that file is refused, whether the project's file or folder exists yet or not.
test("a project whose flow files a shared workflow's flow folder links to from inside: the save of those files is refused", async (t) => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-109-links-'));
  const before = sessions.currentConfig;
  t.after(() => {
    sessions.applyConfig(before, []);
    fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
    removeTemp(shared);
  });
  fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
  sessions.applyConfig({ ...before, workflows: [{ name: 'proc', folder: shared, managerFile: 'lead.md', sessionFile: 'worker.md', projectConfig: 'LEAD.md' }] }, []);
  const p = '/api/projects/p/flow';
  const page = await livePage();
  t.after(() => page.close());
  const save = (b: unknown) => change(p, b, { 'x-ledung-page': page.key });
  const own = path.join(projectRoot, '.ledung', 'workflow');
  const flow = JSON.stringify({ version: 1, title: 'Links', blocks: [{ id: 'a', kind: 'work', title: 'A', runs: 'manager' }] });
  const theirs = path.join(shared, '.ledung', 'workflow');
  fs.mkdirSync(theirs, { recursive: true });
  const textOf = (file: string) => (file.endsWith('.json') ? flow : '# Brief');

  // The positive branch first: the shared folder's briefs/ and flows/ are folders of its own, and the project's save of
  // the same names is written.
  fs.mkdirSync(path.join(theirs, 'briefs'));
  fs.mkdirSync(path.join(theirs, 'flows'));
  const ok = await save({ files: [{ path: 'briefs/x.md', text: '# Brief', base: null }, { path: 'flows/extra.json', text: flow, base: null }] });
  assert.equal(ok.status, 200, ok.body);
  assert.equal(fs.readFileSync(path.join(own, 'briefs', 'x.md'), 'utf8'), '# Brief', 'the probe sees a file that was written');
  assert.equal(fs.existsSync(path.join(theirs, 'briefs', 'x.md')), false, 'nothing went into the shared folder');

  const cases: [string, string, () => void][] = [
    ["the shared briefs/ linked to the project's, which is there", 'briefs/x.md', () => {
      fs.mkdirSync(path.join(own, 'briefs'), { recursive: true });
      fs.symlinkSync(path.join(own, 'briefs'), path.join(theirs, 'briefs'), 'junction');
    }],
    ["the shared flows/ linked to the project's, not made yet", 'flows/extra.json', () => {
      fs.symlinkSync(path.join(own, 'flows'), path.join(theirs, 'flows'), 'junction');
    }],
    ["the shared overlays/ linked to the project's, with no project flow folder yet", 'overlays/rules.md', () => {
      fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
      fs.symlinkSync(path.join(own, 'overlays'), path.join(theirs, 'overlays'), 'junction');
    }],
  ];
  // One file linked (a symlink, which only some accounts on Windows may make): the shared flow.json is the project's.
  try {
    fs.symlinkSync(path.join(shared, 'probe-target'), path.join(shared, 'probe-link'), 'file');
    fs.rmSync(path.join(shared, 'probe-link'));
    cases.push(["the shared flow.json linked to the project's, not made yet", 'flow.json', () => {
      fs.symlinkSync(path.join(own, 'flow.json'), path.join(theirs, 'flow.json'), 'file');
    }]);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') throw e;
    t.diagnostic('file symlinks need another account here: the one-file case is left out');
  }
  for (const [how, file, link] of cases) {
    fs.rmSync(path.join(own, 'briefs', 'x.md'), { force: true });
    fs.rmSync(path.join(own, 'flows'), { recursive: true, force: true });
    for (const f of ['briefs', 'flows', 'overlays', 'flow.json']) fs.rmSync(path.join(theirs, f), { recursive: true, force: true });
    link();
    const refused = await save({ files: [{ path: file, text: textOf(file), base: null }] });
    assert.equal(refused.status, 400, `${how}: ${refused.body}`);
    assert.match(errorOf(refused), /shared workflow "proc"/, how);
    assert.equal(fs.existsSync(path.join(own, ...file.split('/'))), false, `${how}: nothing was written`);
  }
});

// Review round 4 of PR #116 (Martin, 2026-11-03 13:00, Ledung question #1318): a shared flow may name a brief anywhere
// in its folder, so a link on the way to one (docs/, a folder deep in briefs/) counts as much as briefs/ itself; and a
// flow a save deletes is checked as a file it writes is, since the deletion would take away the workflow's live flow.
test("a project whose flow files a shared flow's named briefs lead to, or a flow it deletes: the save is refused", async (t) => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-109-named-'));
  const before = sessions.currentConfig;
  t.after(() => {
    sessions.applyConfig(before, []);
    fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
    removeTemp(shared);
  });
  fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
  sessions.applyConfig({ ...before, workflows: [{ name: 'proc', folder: shared, managerFile: 'lead.md', sessionFile: 'worker.md', projectConfig: 'LEAD.md' }] }, []);
  const p = '/api/projects/p/flow';
  const page = await livePage();
  t.after(() => page.close());
  const save = (b: unknown) => change(p, b, { 'x-ledung-page': page.key });
  const own = path.join(projectRoot, '.ledung', 'workflow');
  const theirs = path.join(shared, '.ledung', 'workflow');
  const naming = (brief: string) => JSON.stringify({ version: 1, title: 'Named', blocks: [{ id: 'a', kind: 'work', title: 'A', runs: 'manager', brief }] });
  const reset = () => {
    fs.rmSync(path.join(projectRoot, '.ledung'), { recursive: true, force: true });
    fs.rmSync(theirs, { recursive: true, force: true });
    fs.mkdirSync(path.join(own, 'briefs'), { recursive: true });
    fs.mkdirSync(theirs, { recursive: true });
  };

  // Named by the shared flow.json at docs/x.md, and by a shared flows/side.json deep in briefs/: each folder on the way a
  // real one first (the save is written), then a link to the project's briefs/ (refused, nothing written).
  for (const [how, flowFile, brief, linkAt] of [
    ['flow.json names docs/x.md', 'flow.json', 'docs/x.md', 'docs'],
    ['flows/side.json names briefs/a/b/x.md', 'flows/side.json', 'briefs/a/b/x.md', 'briefs/a/b'],
  ] as const) {
    reset();
    fs.mkdirSync(path.join(theirs, 'flows'));
    fs.writeFileSync(path.join(theirs, ...flowFile.split('/')), naming(brief));
    fs.mkdirSync(path.join(theirs, ...linkAt.split('/')), { recursive: true });
    const ok = await save({ files: [{ path: 'briefs/x.md', text: '# Brief', base: null }] });
    assert.equal(ok.status, 200, `${how}, a real folder: ${ok.body}`);
    assert.equal(fs.readFileSync(path.join(own, 'briefs', 'x.md'), 'utf8'), '# Brief', `${how}: the probe sees a file that was written`);

    fs.rmSync(path.join(own, 'briefs', 'x.md'));
    fs.rmSync(path.join(theirs, ...linkAt.split('/')), { recursive: true });
    fs.symlinkSync(path.join(own, 'briefs'), path.join(theirs, ...linkAt.split('/')), 'junction');
    const refused = await save({ files: [{ path: 'briefs/x.md', text: '# Brief', base: null }] });
    assert.equal(refused.status, 400, `${how}, a link: ${refused.body}`);
    assert.match(errorOf(refused), /shared workflow "proc"/, how);
    assert.equal(fs.existsSync(path.join(own, 'briefs', 'x.md')), false, `${how}: nothing was written`);
  }

  // ledung#111: a "folder:" brief is in the workflow's own folder, beside .ledung/workflow, so a link on the way to it
  // there (process/) counts as much: a real folder first (the save is written), then a link to the project's briefs/.
  reset();
  const process111 = path.join(shared, 'process');
  t.after(() => fs.rmSync(process111, { recursive: true, force: true }));
  fs.writeFileSync(path.join(theirs, 'flow.json'), naming('folder:process/x.md'));
  fs.mkdirSync(process111);
  const ok111 = await save({ files: [{ path: 'briefs/x.md', text: '# Brief', base: null }] });
  assert.equal(ok111.status, 200, `folder:process/x.md, a real folder: ${ok111.body}`);
  assert.equal(fs.readFileSync(path.join(own, 'briefs', 'x.md'), 'utf8'), '# Brief', 'folder:process/x.md: the probe sees a file that was written');
  fs.rmSync(path.join(own, 'briefs', 'x.md'));
  fs.rmSync(process111, { recursive: true });
  fs.symlinkSync(path.join(own, 'briefs'), process111, 'junction');
  const refused111 = await save({ files: [{ path: 'briefs/x.md', text: '# Brief', base: null }] });
  assert.equal(refused111.status, 400, `folder:process/x.md, a link: ${refused111.body}`);
  assert.match(errorOf(refused111), /shared workflow "proc"/, 'folder:process/x.md');
  assert.equal(fs.existsSync(path.join(own, 'briefs', 'x.md')), false, 'folder:process/x.md: nothing was written');
  fs.rmSync(process111, { recursive: true, force: true });

  // A brief no flow names, only listed (test review round 5): the shared briefs/j.md is what Ledung's lister lists, so a
  // link there into the project's briefs/ counts as much as a named one. A junction (on Windows its entry is not a
  // folder, so the lister lists it) runs on every account; a file link only where file links can be made.
  const forms: [string, () => void, () => void][] = [
    ["briefs/j.md, listed, a junction to the project's briefs/",
      () => fs.mkdirSync(path.join(theirs, 'briefs', 'j.md')),
      () => fs.symlinkSync(path.join(own, 'briefs'), path.join(theirs, 'briefs', 'j.md'), 'junction')],
  ];
  try {
    fs.symlinkSync(path.join(shared, 'probe-target'), path.join(shared, 'probe-link'), 'file');
    fs.rmSync(path.join(shared, 'probe-link'));
    forms.push(["briefs/j.md, listed, a file link to the project's briefs/x.md",
      () => fs.writeFileSync(path.join(theirs, 'briefs', 'j.md'), '# Theirs'),
      () => fs.symlinkSync(path.join(own, 'briefs', 'x.md'), path.join(theirs, 'briefs', 'j.md'), 'file')]);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') throw e;
    t.diagnostic('file symlinks need another account here: the listed file-link case is left out');
  }
  for (const [how, real, link] of forms) {
    reset();
    fs.mkdirSync(path.join(theirs, 'briefs'));
    real();
    const ok = await save({ files: [{ path: 'briefs/x.md', text: '# Brief', base: null }] });
    assert.equal(ok.status, 200, `${how}, a real one: ${ok.body}`);
    assert.equal(fs.readFileSync(path.join(own, 'briefs', 'x.md'), 'utf8'), '# Brief', `${how}: the probe sees a file that was written`);

    fs.rmSync(path.join(own, 'briefs', 'x.md'));
    fs.rmSync(path.join(theirs, 'briefs', 'j.md'), { recursive: true });
    link();
    const refused = await save({ files: [{ path: 'briefs/x.md', text: '# Brief', base: null }] });
    assert.equal(refused.status, 400, `${how}, a link: ${refused.body}`);
    assert.match(errorOf(refused), /shared workflow "proc"/, how);
    assert.equal(fs.existsSync(path.join(own, 'briefs', 'x.md')), false, `${how}: nothing was written`);
  }

  // A flow deleted (code review round 3 and test review round 4): with the shared flows/ a folder of its own the deletion
  // goes through; with it linked to the project's flows/, the project's flows/extra.json is the workflow's, and stays.
  const extra = JSON.stringify({ version: 1, title: 'Extra', blocks: [{ id: 'a', kind: 'work', title: 'A', runs: 'manager' }] });
  const extraFile = path.join(own, 'flows', 'extra.json');
  for (const linked of [false, true]) {
    reset();
    fs.mkdirSync(path.join(own, 'flows'));
    fs.writeFileSync(extraFile, extra);
    if (linked) fs.symlinkSync(path.join(own, 'flows'), path.join(theirs, 'flows'), 'junction');
    else fs.mkdirSync(path.join(theirs, 'flows'));
    const removed = await save({ files: [{ path: 'flows/extra.json', remove: true, base: crypto.createHash('sha256').update(extra, 'utf8').digest('hex').slice(0, 16) }] });
    if (!linked) {
      assert.equal(removed.status, 200, `the deletion, no link: ${removed.body}`);
      assert.equal(fs.existsSync(extraFile), false, 'the probe sees a flow that was deleted');
    } else {
      assert.equal(removed.status, 400, `the deletion, linked: ${removed.body}`);
      assert.match(errorOf(removed), /shared workflow "proc"/);
      assert.equal(fs.readFileSync(extraFile, 'utf8'), extra, "the workflow's flow is still there");
    }
  }
});

// Part 3f and ledung#110: starting a queued run past its limit and taking a project back to its shared flow are the
// person's, from the open page: the sign-in cookie and Origin alone are refused, before anything happens. So is "Not
// now" on "Record where this came from" (workflow-origin.md, section 4).
test('start anyway, stop, back to shared and dismissing the origin offer need the open page', async () => {
  for (const p of ['/api/projects/p/runs/run-1/start', '/api/projects/p/runs/run-1/stop', '/api/projects/p/flow/back-to-shared', '/api/projects/p/flow/dismiss-origin']) {
    assert.equal((await request({ method: 'POST', path: p, headers: { origin: ORIGIN } })).status, 401, p);
    const refused = await change(p, {});
    assert.equal(refused.status, 403, p);
    assert.match(errorOf(refused), /Only Ledung's open page can do this/);
  }
});

// #497: taking a step an outcome check refused is the person's alone, from the open page, as Start anyway is; the
// sign-in cookie and Origin alone are refused before anything happens.
test('#497: Take anyway needs the open page', async () => {
  const p = '/api/projects/p/runs/run-1/take';
  assert.equal((await request({ method: 'POST', path: p, headers: { origin: ORIGIN } })).status, 401);
  const refused = await change(p, {});
  assert.equal(refused.status, 403);
  assert.match(errorOf(refused), /Only Ledung's open page can do this/);
  // With the page's key it gets to the run, which isn't there: the route is the person's, not a missing one.
  const page = await livePage();
  try {
    const res = await change(p, {}, { 'x-ledung-page': page.key });
    assert.equal(res.status, 400, res.body);
    assert.match(errorOf(res), /There is no run "run-1" in p\./);
  } finally {
    page.close();
  }
});

// #497: an outcome check's command is run by Ledung itself when a session reports that outcome: a new or changed one
// needs the open page's key, as the worktree setup command does; a changed time limit or a removed check the cookie.
test('#497: a new or changed outcome check command needs the open page; its time limit or removing it needs only the cookie', async () => {
  const bare = await bareP();
  await setP(plainSettings());
  try {
    const checks = (c: unknown) => plainSettings({ flowChecks: c });
    const added = await change('/api/projects/p', checks({ 'play-check': { command: 'npm run play-check' } }));
    assert.equal(added.status, 403, added.body);
    assert.match(errorOf(added), /open page/);
    assert.deepEqual((await projectP()).flowChecks, {}, 'nothing saved');
    await setP(checks({ 'play-check': { command: 'npm run play-check' } }));
    assert.deepEqual((await projectP()).flowChecks, { 'play-check': { command: 'npm run play-check' } }, 'saved with the key');
    const changed = await change('/api/projects/p', checks({ 'play-check': { command: 'npm run other' } }));
    assert.equal(changed.status, 403, 'a changed command');
    assert.equal((await change('/api/projects/p', checks({ 'play-check': { command: 'npm run play-check', timeoutSeconds: 120 } }))).status, 200, 'its time limit');
    assert.deepEqual((await projectP()).flowChecks, { 'play-check': { command: 'npm run play-check', timeoutSeconds: 120 } });
    assert.equal((await change('/api/projects/p', plainSettings())).status, 200, 'removed');
    assert.deepEqual((await projectP()).flowChecks, {});
  } finally {
    await setP(bare);
  }
});

// The sidebar's Workflow row (2026-11-04; final review of part 3, finding 7): which projects have a flow is read behind
// the sign-in and the Host check, like every other read.
test('GET /api/workflows needs the sign-in and a known Host', async () => {
  assert.equal((await request({ path: '/api/workflows' })).status, 401);
  assert.equal((await request({ path: '/api/workflows', headers: { cookie: 'ledung_auth=' + 'b'.repeat(64) } })).status, 401);
  assert.equal((await request({ path: '/api/workflows', headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403);
  const res = await request({ path: '/api/workflows', headers: { cookie: COOKIE } });
  assert.equal(res.status, 200, res.body);
  assert.equal(typeof JSON.parse(res.body), 'object');
});

// A container project's files (issue #122): through a fake runner that runs the container's scripts in a local sh
// (as test/files.test.ts does), behind the sign-in, inside the project folder, text and the approved image types, a locked
// project's folder in the same container shut, and the copies kept for questions only to their own project.
const hasSh = spawnSync('sh', ['-c', 'readlink -f . && head -c 1 /dev/null'], { windowsHide: true }).status === 0;
test("a container project's files: signed in, inside its folder, the approved types, a locked project's folder shut, copies per project", { skip: !hasSh && 'no sh with readlink here' }, async (t) => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-ct-sec-')));
  const posix = (p: string) => (process.platform === 'win32' ? p.replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`) : p).replaceAll('\\', '/');
  const app = path.join(dir, 'app');
  fs.mkdirSync(path.join(app, 'locked'), { recursive: true });
  fs.writeFileSync(path.join(app, 'notes.md'), '# In the container\n');
  fs.writeFileSync(path.join(app, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 7])); // a NUL, as in a real PNG: no text (#732)
  fs.writeFileSync(path.join(app, 'main.ts'), 'export {};\n');
  fs.writeFileSync(path.join(app, 'big.txt'), 'x'.repeat(3 * 1024 * 1024));
  fs.writeFileSync(path.join(app, 'locked', 'plan.md'), '# locked\n');
  fs.writeFileSync(path.join(dir, 'outside.md'), '# outside\n');
  const before = { exec: sessions.containerExecFor, copies: sessions.containerCopiesDir };
  sessions.containerExecFor = () => (script, args, opts) => runCappedBytes('sh', ['-c', script, 'sh', ...args], opts);
  sessions.containerCopiesDir = () => path.join(dir, 'copies');
  const added: string[] = [];
  const add = async (body: Record<string, unknown>) => {
    const res = await change('/api/projects', body);
    assert.equal(res.status, 200, res.body);
    added.push(String(body.name));
  };
  const get = (p: string) => request({ path: p, headers: { cookie: COOKIE } });
  try {
    await add({ name: 'ct', runner: 'docker', container: 'ledung-test-ct', pathInContainer: posix(app) });
    await add({ name: 'ct-other', runner: 'docker', container: 'ledung-test-ct2', pathInContainer: posix(app) });
    paneStore.createSession({ id: 'ct1', project: 'ct', runner: 'docker', title: 't', parentId: null, permissionMode: 'default', role: 'session' });
    paneStore.createSession({ id: 'ct2', project: 'ct-other', runner: 'docker', title: 't', parentId: null, permissionMode: 'default', role: 'session' });

    assert.equal((await request({ path: '/api/sessions/ct1/file?path=notes.md' })).status, 401);
    assert.equal(JSON.parse((await get('/api/sessions/ct1/file?path=notes.md')).body).content, '# In the container\n');
    // Any type whose bytes are text opens as text (issue #732).
    assert.equal(JSON.parse((await get('/api/sessions/ct1/file?path=main.ts')).body).content, 'export {};\n');
    const image = await get('/api/sessions/ct1/image?path=shot.png');
    assert.equal(image.status, 200);
    assert.equal(image.headers['content-type'], 'image/png');
    assert.deepEqual(JSON.parse((await get('/api/sessions/ct1/folders')).body).folders.map((f: { path: string }) => f.path), [posix(app)]);
    assert.deepEqual(JSON.parse((await get('/api/sessions/ct1/tree?in=session')).body).entries.map((e: { name: string }) => e.name), ['locked', 'big.txt', 'main.ts', 'notes.md', 'shot.png']);
    for (const [bad, why] of [['../outside.md', /inside the project/], [encodeURIComponent(`${posix(dir)}/outside.md`), /inside the project/], ['shot.png', /not a text file/], ['big.txt', /too large/]] as const) {
      const res = await get(`/api/sessions/ct1/file?path=${bad}`);
      assert.equal(res.status, 400, bad);
      assert.match(errorOf(res), why, bad);
    }
    assert.equal((await get('/api/sessions/ct1/image?path=notes.md')).status, 400, 'a text file is no image');
    try {
      fs.symlinkSync(path.join(dir, 'outside.md'), path.join(app, 'out.md'));
      assert.match(errorOf(await get('/api/sessions/ct1/file?path=out.md')), /inside the project/, 'a link out');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EPERM') throw e;
      t.diagnostic('this machine does not allow file links: the link case was not run');
    }

    // Another project, locked, in the same container: its folder inside this one stays shut (issue #109).
    await add({ name: 'ct-locked', runner: 'docker', container: 'ledung-test-ct', pathInContainer: `${posix(app)}/locked`, lockdown: { level: 'A' } });
    assert.match(errorOf(await get('/api/sessions/ct1/file?path=locked/plan.md')), /locked project/);
    assert.equal((await get('/api/sessions/ct1/tree?in=session&path=locked')).status, 400);
    assert.ok(!JSON.parse((await get('/api/sessions/ct1/tree?in=session')).body).entries.some((e: { name: string }) => e.name === 'locked'));

    // A screenshot kept when asked: shown by its name to its own project's sessions, never to another project's.
    const keep = (sessions as unknown as { keepContainerFiles(id: string, f: { file: string; as: 'shot' | 'evidence' }[]): Promise<string[]> }).keepContainerFiles.bind(sessions);
    const [shot, notes] = await keep('ct1', [{ file: 'shot.png', as: 'shot' }, { file: 'notes.md', as: 'evidence' }]);
    assert.match(shot!, /^container:[0-9a-f]{32}\/shot\.png$/);
    assert.match(notes!, /^container:[0-9a-f]{32}\/notes\.md$/);
    await assert.rejects(keep('ct1', [{ file: 'notes.md', as: 'shot' }]), /Screenshot 1 \(notes\.md\) can't be attached: notes\.md is not a PNG, JPEG, GIF or WebP image\. Nothing was asked\./);
    await assert.rejects(keep('ct1', [{ file: 'locked/plan.md', as: 'evidence' }]), /locked project/);
    fs.writeFileSync(path.join(app, 'shot.png'), 'changed since');
    assert.equal((await get(`/api/sessions/ct1/image?path=${encodeURIComponent(shot!)}`)).status, 200, 'the copy, not the file now');
    assert.equal((await get(`/api/sessions/ct2/image?path=${encodeURIComponent(shot!)}`)).status, 400, "another project's session");
    assert.equal((await get(`/api/sessions/s1/image?path=${encodeURIComponent(shot!)}`)).status, 400, 'a local project');
    assert.equal((await request({ path: `/api/sessions/ct1/image?path=${encodeURIComponent(shot!)}` })).status, 401);

    // A stopped container is said plainly.
    sessions.containerExecFor = () => async (_s, _a, opts) => ({ failed: containerFailure('ledung-test-ct', 'Error response from daemon: container x is not running', false, opts.timeoutMs) });
    assert.match(errorOf(await get('/api/sessions/ct1/file?path=notes.md')), /The container "ledung-test-ct" is not running/);
    assert.equal((await get(`/api/sessions/ct1/image?path=${encodeURIComponent(shot!)}`)).status, 200, 'a kept copy without the container');
  } finally {
    sessions.containerExecFor = before.exec;
    sessions.containerCopiesDir = before.copies;
    const page = await livePage();
    for (const name of added.reverse()) await change(`/api/projects/${name}/remove`, {}, { 'x-ledung-page': page.key });
    page.close();
    removeTemp(dir);
  }
});

// One rule for the file viewer in a local and a container project (issue #732, acceptance round 1): a file in a hidden
// folder (.github, .claude) opens in both, and a .env the suggested sensitive path pattern names is refused in both.
test('the file viewer: a hidden folder\'s .md opens and a .env is refused, alike in a local and a container project', { skip: !hasSh && 'no sh with readlink here' }, async () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-732-')));
  const posix = (p: string) => (process.platform === 'win32' ? p.replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`) : p).replaceAll('\\', '/');
  for (const at of ['local', 'ct']) {
    fs.mkdirSync(path.join(dir, at, '.github'), { recursive: true });
    fs.mkdirSync(path.join(dir, at, '.claude', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(dir, at, '.github', 'x.md'), '# workflow notes\n');
    fs.writeFileSync(path.join(dir, at, '.claude', 'agents', 'x.md'), '# agent\n');
    fs.writeFileSync(path.join(dir, at, '.env'), 'TOKEN=x\n');
    fs.mkdirSync(path.join(dir, at, 'config'));
    fs.writeFileSync(path.join(dir, at, 'config', '.env.local'), 'TOKEN=x\n');
  }
  const envPattern = SUGGESTIONS.find((s) => s.name === '.env files')!.pattern;
  const sensitive = { commandPatterns: [], pathPatterns: [envPattern], mcpTools: [] };
  const before = sessions.containerExecFor;
  sessions.containerExecFor = () => (script, args, opts) => runCappedBytes('sh', ['-c', script, 'sh', ...args], opts);
  const added: string[] = [];
  const add = async (body: Record<string, unknown>) => {
    const res = await change('/api/projects', body);
    assert.equal(res.status, 200, res.body);
    added.push(String(body.name));
  };
  const get = (p: string) => request({ path: p, headers: { cookie: COOKIE } });
  try {
    await add({ name: 'h-local', runner: 'local', path: path.join(dir, 'local'), sensitive });
    await add({ name: 'h-ct', runner: 'docker', container: 'ledung-test-732', pathInContainer: posix(path.join(dir, 'ct')), sensitive });
    paneStore.createSession({ id: 'h732l', project: 'h-local', runner: 'local', title: 't', parentId: null, permissionMode: 'default', role: 'session' });
    paneStore.createSession({ id: 'h732c', project: 'h-ct', runner: 'docker', title: 't', parentId: null, permissionMode: 'default', role: 'session' });
    for (const id of ['h732l', 'h732c']) {
      const md = await get(`/api/sessions/${id}/file?path=.github/x.md`);
      assert.equal(md.status, 200, `${id}: ${md.body}`);
      assert.deepEqual(JSON.parse(md.body), { path: '.github/x.md', kind: 'markdown', content: '# workflow notes\n' }, id);
      assert.equal(JSON.parse((await get(`/api/sessions/${id}/file?path=.claude/agents/x.md`)).body).content, '# agent\n', id);
      for (const bad of ['.env', 'config/.env.local', encodeURIComponent('config/../.env')]) {
        const res = await get(`/api/sessions/${id}/file?path=${bad}`);
        assert.equal(res.status, 400, `${id}: ${bad}`);
        assert.match(errorOf(res), /sensitive path pattern/, `${id}: ${bad}`);
      }
    }
  } finally {
    sessions.containerExecFor = before;
    const page = await livePage();
    for (const name of added.reverse()) await change(`/api/projects/${name}/remove`, {}, { 'x-ledung-page': page.key });
    page.close();
    removeTemp(dir);
  }
});

/** A page file as raw bytes, for the compressed ones (issue #229). */
function rawGet(pathname: string, headers: Record<string, string>) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; bytes: Buffer }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, headers: { host: `127.0.0.1:${PORT}`, ...headers } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, bytes: Buffer.concat(parts) }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('hashed page files are kept by the browser for good; the page itself and the API stay no-store (issue #229)', async () => {
  const assets = path.join(webRoot, 'assets');
  fs.mkdirSync(assets, { recursive: true });
  fs.writeFileSync(path.join(assets, 'index-Ab12Cd34.js'), 'console.log(1);\n'.repeat(500));
  fs.writeFileSync(path.join(assets, 'logo-Ab12Cd34.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  fs.writeFileSync(path.join(webRoot, 'sw.js'), 'self.addEventListener("fetch", () => {});\n');
  // Every other security header is as on an API answer from the same server.
  const api = (await rawGet('/api/state', { cookie: COOKIE })).headers;
  const names = Object.keys(securityHeaders(PORT)).map((n) => n.toLowerCase()).filter((n) => n !== 'cache-control');
  assert.ok(names.includes('content-security-policy') && api['content-security-policy'], 'the reference carries them');
  for (const file of ['/assets/index-Ab12Cd34.js', '/assets/logo-Ab12Cd34.png']) {
    const res = await rawGet(file, {});
    assert.equal(res.status, 200, file);
    assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable', file);
    for (const name of names) assert.equal(res.headers[name], api[name], `${file} ${name}`);
  }
  // Not hashed: a new release must be picked up, so these are fetched every time.
  for (const [file, headers] of [['/', { cookie: COOKIE }], ['/sw.js', {}], ['/assets/no-such-file.js', { cookie: COOKIE }], ['/api/state', { cookie: COOKIE }]] as const) {
    const res = await rawGet(file, headers);
    assert.equal(res.status, 200, file);
    assert.equal(res.headers['cache-control'], 'no-store', file);
  }
});

test('page text files go compressed by Accept-Encoding, plain without it; pictures as they are (issue #229)', async () => {
  const zlib = await import('node:zlib');
  const assets = path.join(webRoot, 'assets');
  fs.mkdirSync(assets, { recursive: true });
  const js = Buffer.from('export const answer = "the same line again";\n'.repeat(400));
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);
  fs.writeFileSync(path.join(assets, 'main-Zz99Yy88.js'), js);
  fs.writeFileSync(path.join(assets, 'pic-Zz99Yy88.png'), png);
  fs.writeFileSync(path.join(webRoot, 'icon.svg'), `<svg xmlns="http://www.w3.org/2000/svg">${'<g/>'.repeat(300)}</svg>`);

  const br = await rawGet('/assets/main-Zz99Yy88.js', { 'accept-encoding': 'gzip, deflate, br' });
  assert.equal(br.headers['content-encoding'], 'br');
  assert.equal(br.headers.vary, 'Accept-Encoding');
  assert.equal(Number(br.headers['content-length']), br.bytes.length);
  assert.ok(br.bytes.length < js.length / 4, `compressed: ${br.bytes.length} of ${js.length}`);
  assert.deepEqual(zlib.brotliDecompressSync(br.bytes), js);

  const gz = await rawGet('/assets/main-Zz99Yy88.js', { 'accept-encoding': 'gzip' });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.deepEqual(zlib.gunzipSync(gz.bytes), js);
  // Brotli refused with q=0: gzip.
  assert.equal((await rawGet('/assets/main-Zz99Yy88.js', { 'accept-encoding': 'br;q=0, gzip' })).headers['content-encoding'], 'gzip');

  const plain = await rawGet('/assets/main-Zz99Yy88.js', {});
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.deepEqual(plain.bytes, js);

  const page = await rawGet('/', { cookie: COOKIE, 'accept-encoding': 'br' });
  assert.equal(page.headers['content-encoding'], 'br', 'the page itself too');
  assert.equal(zlib.brotliDecompressSync(page.bytes).toString(), fs.readFileSync(path.join(webRoot, 'index.html'), 'utf8'));
  assert.equal((await rawGet('/icon.svg', { 'accept-encoding': 'gzip' })).headers['content-encoding'], 'gzip', 'SVG is text');

  const pic = await rawGet('/assets/pic-Zz99Yy88.png', { 'accept-encoding': 'gzip, br' });
  assert.equal(pic.headers['content-encoding'], undefined);
  assert.deepEqual(pic.bytes, png);

  // A file rebuilt in place is compressed again, not served from the old copy.
  const changed = Buffer.from('export const answer = "changed";\n'.repeat(400));
  fs.writeFileSync(path.join(assets, 'main-Zz99Yy88.js'), changed);
  assert.deepEqual(zlib.brotliDecompressSync((await rawGet('/assets/main-Zz99Yy88.js', { 'accept-encoding': 'br' })).bytes), changed);
});

test('API answers above a small size go compressed by Accept-Encoding, the same JSON either way (issue #330)', async () => {
  const zlib = await import('node:zlib');
  paneStore.createSession({ id: 'pack330', project: 'p', runner: 'local', title: 'long chat', parentId: null, permissionMode: 'default', role: 'session' });
  for (let i = 0; i < 200; i++) {
    paneStore.addMessage('pack330', 'sdk', { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: `Reply ${i}: the same kind of words again and again.` }] } });
  }
  const url = '/api/sessions/pack330/messages?limit=500';
  const plain = await rawGet(url, { cookie: COOKIE });
  assert.equal(plain.status, 200);
  assert.equal(plain.headers['content-encoding'], undefined, 'no Accept-Encoding: as before');
  assert.equal(plain.headers.vary, 'Accept-Encoding');
  assert.equal(plain.headers['content-type'], 'application/json');
  const json = plain.bytes.toString();
  assert.ok(json.length > 20_000, `a big answer: ${json.length}`);

  const br = await rawGet(url, { cookie: COOKIE, 'accept-encoding': 'gzip, deflate, br, zstd' });
  assert.equal(br.headers['content-encoding'], 'br');
  assert.equal(br.headers.vary, 'Accept-Encoding');
  assert.equal(Number(br.headers['content-length']), br.bytes.length);
  assert.ok(br.bytes.length < json.length / 4, `compressed: ${br.bytes.length} of ${json.length}`);
  assert.equal(zlib.brotliDecompressSync(br.bytes).toString(), json, 'the same answer');
  // Every security header as on the plain answer.
  for (const name of Object.keys(securityHeaders(PORT)).map((n) => n.toLowerCase())) assert.equal(br.headers[name], plain.headers[name], name);

  const gz = await rawGet(url, { cookie: COOKIE, 'accept-encoding': 'br;q=0, gzip' });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.equal(zlib.gunzipSync(gz.bytes).toString(), json);
  assert.equal((await rawGet(url, { cookie: COOKIE, 'accept-encoding': 'identity' })).headers['content-encoding'], undefined);

  // A small answer goes as it is, and so does a refusal: the checks come first and are the same.
  const small = await rawGet('/api/sessions/pack330/messages?limit=1', { cookie: COOKIE, 'accept-encoding': 'br' });
  assert.equal(small.headers['content-encoding'], undefined);
  assert.ok(small.bytes.length < 1024, `small: ${small.bytes.length}`);
  assert.equal((await rawGet(url, { 'accept-encoding': 'br' })).status, 401, 'no cookie');
  assert.equal((await rawGet(url, { cookie: COOKIE, host: 'evil.example:80', 'accept-encoding': 'br' })).status, 403, 'another Host');

  // Pictures go as they are.
  const png = await rawGet('/api/sessions/s1/image?path=a.png', { cookie: COOKIE, 'accept-encoding': 'gzip, br' });
  assert.equal(png.status, 200);
  assert.equal(png.headers['content-encoding'], undefined);
  assert.deepEqual(png.bytes, fs.readFileSync(path.join(projectRoot, 'a.png')));
});

test('hello carries recent and named archived sessions, counts the older ones, and the full list needs the sign-in (issue #229)', async () => {
  const day = 24 * 60 * 60 * 1000;
  const mk = (id: string, archivedAt: number) => {
    paneStore.createSession({ id, project: 'gone-229', runner: 'local', title: id, parentId: null, permissionMode: 'default', role: 'session' });
    paneStore.updateSession(id, { status: 'ended', archivedAt });
  };
  mk('arch229-recent', Date.now() - 60_000);
  mk('arch229-old1', Date.now() - 3 * day);
  mk('arch229-old2', Date.now() - 4 * day);
  mk('arch229-asked', Date.now() - 5 * day);
  mk('arch229-ordered', Date.now() - 6 * day);
  const q = paneStore.createQuestion({ sessionId: 'arch229-asked', question: 'still open?', options: null, addressedTo: 'user' });
  // An open order has no time limit on the page, and its card names the session it went to.
  const order = paneStore.addOrder({ managerId: 'm1', sessionId: 'arch229-ordered', command: 'npm test', match: 'exact', until: 'done',
    source: { kind: 'typed', messageId: 1 }, words: 'run the tests', wordsAt: Date.now(), createdAt: Date.now(), awaySince: null }, 'open');
  try {
    for (const hello of [JSON.parse((await request({ path: '/api/state', headers: { cookie: COOKIE } })).body), await helloOf({ cookie: COOKIE, origin: ORIGIN })]) {
      const ids = (hello.sessions as { id: string }[]).map((s) => s.id);
      assert.ok(ids.includes('s1'), 'a session not archived');
      assert.ok(ids.includes('arch229-recent'), 'archived a minute ago');
      assert.ok(ids.includes('arch229-asked'), 'named by an open question');
      assert.ok(ids.includes('arch229-ordered'), 'named by an open order');
      assert.ok(!ids.includes('arch229-old1') && !ids.includes('arch229-old2'), 'archived days ago');
      assert.equal((hello.olderArchived as Record<string, number>)['gone-229'], 2);
    }
    assert.equal((await request({ path: '/api/archived-sessions' })).status, 401);
    const all = await request({ path: '/api/archived-sessions', headers: { cookie: COOKIE } });
    assert.equal(all.status, 200);
    const listed = JSON.parse(all.body) as { id: string; archivedAt: number | null }[];
    assert.deepEqual(listed.filter((s) => s.id.startsWith('arch229-')).map((s) => s.id).sort(), ['arch229-asked', 'arch229-old1', 'arch229-old2', 'arch229-ordered', 'arch229-recent']);
    assert.ok(listed.every((s) => s.archivedAt), 'archived ones only');
  } finally {
    paneStore.withdrawQuestion(q.id, 'test');
    paneStore.setOrderStatus(order.id, 'dropped', 'test', Date.now(), ['open']);
  }
});

test('the conversation search (#446) needs the sign-in, answers from the session in the path only, bounds the term and logs none of it', async (t) => {
  paneStore.createSession({ id: 'srch446a', project: 'p', runner: 'local', title: 'a', parentId: null, permissionMode: 'default', role: 'session' });
  paneStore.createSession({ id: 'srch446b', project: 'p', runner: 'local', title: 'b', parentId: null, permissionMode: 'default', role: 'session' });
  const mine = paneStore.addMessage('srch446a', 'user', { text: 'the word zorblaxian is mine' });
  paneStore.addMessage('srch446b', 'user', { text: 'zorblaxian said elsewhere' });
  const logs: string[] = [];
  for (const k of ['log', 'warn', 'error', 'info'] as const) t.mock.method(console, k, (...a: unknown[]) => { logs.push(a.map(String).join(' ')); });
  const search = (id: string, q: string) => `/api/sessions/${id}/search?q=${encodeURIComponent(q)}&tools=0`;
  // The sign-in first, and the Host check, like every /api route.
  assert.equal((await request({ path: search('srch446a', 'zorblaxian') })).status, 401);
  assert.equal((await request({ path: search('srch446a', 'zorblaxian'), headers: { host: 'evil.example:80', cookie: COOKIE } })).status, 403);
  const res = await request({ path: search('srch446a', 'zorblaxian'), headers: { cookie: COOKIE } });
  assert.equal(res.status, 200);
  const answer = JSON.parse(res.body);
  // One hit, from the session in the path; the other session's message with the same word is not in it.
  assert.deepEqual(answer.hits.map((h: { messageId: number }) => h.messageId), [mine.id]);
  assert.equal(answer.of, 1);
  // Under 2 or over 200 characters is refused with the reason; 200 is answered.
  for (const q of ['z', ' z ', 'x'.repeat(201)]) {
    const bad = await request({ path: search('srch446a', q), headers: { cookie: COOKIE } });
    assert.equal(bad.status, 400, q.slice(0, 20));
    assert.match(JSON.parse(bad.body).error, /at least 2|at most 200/);
  }
  const term = `srchterm446-${'k'.repeat(188)}`;
  assert.equal(term.length, 200);
  assert.equal((await request({ path: search('srch446a', term), headers: { cookie: COOKIE } })).status, 200);
  // A plain read on purpose: it reads the store only.
  const { PLAIN_READS } = await import('../src/server/server.ts');
  assert.ok(PLAIN_READS.has('GET sessions/:id/search'));
  // The term is in no log line and no stored row; the same probe finds a word that is stored (twice, above).
  const db = paneStore.database;
  const storedIn = (needle: string) => {
    let n = 0;
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]) {
      for (const c of db.prepare(`PRAGMA table_info("${name}")`).all() as { name: string }[]) {
        n += Number((db.prepare(`SELECT COUNT(*) AS n FROM "${name}" WHERE instr(CAST("${c.name}" AS TEXT), ?) > 0`).get(needle) as { n: number }).n);
      }
    }
    return n;
  };
  assert.equal(storedIn('zorblaxian'), 2, 'the probe sees stored text');
  assert.equal(storedIn('srchterm446'), 0, 'the term searched is stored nowhere');
  // The log capture catches what is logged: a line of the test's own is in it.
  console.log('probe 446');
  assert.ok(logs.includes('probe 446'));
  assert.ok(!logs.some((l) => l.includes('srchterm446') || l.includes('zorblaxian')), logs.join('\n'));
});

test('the messages route loads back from a message and counts what a jump loads (#446)', async () => {
  paneStore.createSession({ id: 'srch446c', project: 'p', runner: 'local', title: 'c', parentId: null, permissionMode: 'default', role: 'session' });
  const ids = Array.from({ length: 12 }, (_, i) => paneStore.addMessage('srch446c', 'event', { text: `e${i}` }).id);
  const get = async (id: string, q: string) => JSON.parse((await request({ path: `/api/sessions/${id}/messages?${q}`, headers: { cookie: COOKIE } })).body);
  // From the 3rd up to before the 10th: seven, oldest first.
  assert.deepEqual((await get('srch446c', `limit=5000&before=${ids[9]}&from=${ids[2]}`)).map((m: { id: number }) => m.id), ids.slice(2, 9));
  assert.deepEqual(await get('srch446c', `kind=count&from=${ids[2]}&before=${ids[9]}`), { count: 7 });
  // Counted in the session in the path only.
  assert.deepEqual(await get('srch446c', `kind=count&from=${ids[0]}&before=${ids[11]! + 1}`), { count: 12 });
  assert.deepEqual(await get('srch446a', `kind=count&from=${ids[0]}&before=${ids[11]! + 1}`), { count: 0 });
});

// The desktop app's own connection for the browser in the side panel (issue #749): loopback only, to 127.0.0.1 or
// localhost on Ledung's port, no web page (no Origin), never a home-network name or the public name, and only with the
// token as the first message.
test('the desktop app connection takes only this computer, no page, and the token (issue #749)', async (t) => {
  const ip = networkAddress();
  const port = await freePort();
  const browser = new DesktopBrowser({ port, lanNames: [], publicName: null }, { ledung: 'c3'.repeat(16) });
  const s = new LedungServer({ port, token: TOKEN, store: paneStore, manager: sessions, webRoot, publicName: PUBLIC, desktopBrowser: browser, ...(ip ? { lanBind: ip, lanNames: [ip] } : {}) });
  await s.listen();
  t.after(() => s.close());
  /** Connects, sends the first message, and says how it ended: the close code, refused, or the first message back. */
  const connect = (opts: { address?: string; headers?: Record<string, string>; first?: string }) => new Promise<{ refused?: number; closed?: number; got?: Record<string, unknown>; ws?: WebSocket }>((resolve) => {
    const ws = new WebSocket(`ws://${opts.address ?? '127.0.0.1'}:${port}/desktop`, { headers: opts.headers });
    ws.on('unexpected-response', (_req, res) => resolve({ refused: res.statusCode }));
    ws.on('open', () => {
      if (opts.first !== undefined) ws.send(opts.first);
    });
    ws.on('message', (data) => resolve({ got: JSON.parse(String(data)), ws }));
    ws.on('close', (code) => resolve({ closed: code }));
    ws.on('error', () => {});
  });
  const hello = JSON.stringify({ type: 'hello', token: TOKEN });
  assert.equal((await connect({ first: JSON.stringify({ type: 'hello', token: 'b'.repeat(64) }) })).closed, 4401, 'a wrong token is closed');
  assert.equal((await connect({ first: 'not json' })).closed, 4401, 'no hello is closed');
  assert.equal(browser.available(), false);
  assert.equal((await connect({ headers: { origin: `http://127.0.0.1:${port}` }, first: hello })).refused, 403, 'a web page is refused, even Ledung\'s own');
  assert.equal((await connect({ headers: { host: PUBLIC }, first: hello })).refused, 403, 'the public name is refused');
  assert.equal((await connect({ headers: { host: `evil.example:${port}` }, first: hello })).refused, 403, 'another name is refused');
  if (ip) {
    assert.equal((await connect({ address: ip, first: hello })).refused, 403, 'the home-network address is refused');
    assert.equal((await connect({ headers: { host: `${ip}:${port}` }, first: hello })).refused, 403, 'the home-network name is refused');
  }
  const ok = await connect({ first: hello });
  assert.deepEqual(ok.got, { type: 'own', own: { port, lanNames: ip ? [ip] : [], publicName: PUBLIC }, ledung: 'c3'.repeat(16) }, 'the app is told Ledung\'s own addresses and browser id');
  assert.equal(browser.available(), true);
  // A second app replaces the first, and the first is closed.
  const firstClosed = new Promise<number>((r) => ok.ws!.once('close', (code) => r(code)));
  const second = await connect({ headers: { host: `localhost:${port}` }, first: hello });
  assert.equal(second.got?.type, 'own', 'localhost on the port is this computer too');
  assert.equal(await firstClosed, 4000);
  assert.equal(browser.available(), true);
  second.ws!.close();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(browser.available(), false, 'the app gone, no browser');
});

test('Stop and Restart Ledung finish with the desktop app connected: close() ends its connection (#749 review, finding 1)', async () => {
  const port = await freePort();
  const browser = new DesktopBrowser({ port, lanNames: [], publicName: null }, { ledung: 'c3'.repeat(16) });
  const s = new LedungServer({ port, token: TOKEN, store: paneStore, manager: sessions, webRoot, desktopBrowser: browser });
  await s.listen();
  // An attached app, and one that connected but hasn't said hello yet: neither may hold the close up.
  const app = new WebSocket(`ws://127.0.0.1:${port}/desktop`);
  const quiet = new WebSocket(`ws://127.0.0.1:${port}/desktop`);
  app.on('error', () => {});
  quiet.on('error', () => {});
  const appClosed = new Promise<void>((r) => app.once('close', () => r()));
  const attached = new Promise<void>((r) => app.once('message', () => r()));
  app.once('open', () => app.send(JSON.stringify({ type: 'hello', token: TOKEN })));
  const quietOpen = new Promise<void>((r) => quiet.once('open', () => r()));
  await Promise.all([attached, quietOpen]);
  assert.equal(browser.available(), true);
  const closing = s.close().then(() => 'closed' as const);
  const result = await Promise.race([closing, new Promise<'hung'>((r) => setTimeout(() => r('hung'), WAIT_MS).unref())]);
  if (result === 'hung') {
    // So a failure here doesn't hold the whole file up as well.
    app.terminate();
    quiet.terminate();
  }
  assert.equal(result, 'closed', 'close() finishes while the app is connected');
  await appClosed;
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(browser.available(), false, 'the app gone, no browser');
});
