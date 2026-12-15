// Other trackers (issue #513 part 3, docs/steps/project-signature.md "Other trackers: recorded always, signed after one
// question"): which tools count as writes, the one-time field question, signing as the call passes and how that fits
// Ledung's hook chain, recording every write, and never a second signature without a marker.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.ts';
import { Session, isDenial, withSignedInput } from '../src/sessions/session.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { LEDUNG_DEFAULT_SIGNATURE, emptyTexts, trackerToolsWaiting, type SignatureLaunch } from '../src/shared/signature.ts';
import { bodyHash, isWriteTool, signTrackerBody, stringFields, targetOf, urlIn, writeToolsOf } from '../src/sessions/trackers.ts';
import { refuseRealSignInStores } from './signin-stores.ts';
import { removeTemp } from './temp.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-trackers-')));
process.env.USERPROFILE = base;
process.env.HOME = base;
process.env.LEDUNG_DATA_DIR = path.join(base, 'data');
fs.mkdirSync(process.env.LEDUNG_DATA_DIR, { recursive: true });
const made: SessionManager[] = [];
after(() => {
  for (const manager of made) manager.detachAll();
  try {
    removeTemp(base);
  } catch {
    // Left in the temp folder.
  }
});

// --- Which tools write ----------------------------------------------------------------------------------------------

test('a write tool is one its name or its description\'s first word says posts, and not marked read-only', () => {
  const writes = (name: string, description?: string, annotations?: Record<string, unknown>) => isWriteTool({ name, description, annotations });
  for (const name of ['create_comment', 'createIssue', 'add-label', 'post_message', 'reply_to_thread', 'update_issue', 'edit_page', 'delete_comment', 'comment']) {
    assert.equal(writes(name), true, name);
  }
  assert.equal(writes('save_issue', 'Creates or updates an issue'), true, 'the description\'s first word');
  assert.equal(writes('issue_tool', 'Replies to a thread'), true);
  // Reads, whatever else they mention.
  for (const name of ['list_comments', 'get_issue', 'search_issues', 'getComment', 'find_posts', 'read_page']) assert.equal(writes(name), false, name);
  assert.equal(writes('issues', 'Lists the comments on an issue, newest first'), false, 'a description counts by its first word only');
  assert.equal(writes('create_comment', undefined, { readOnly: true }), false, 'the server\'s readOnly wins');
  assert.equal(writes('purge', undefined, { destructive: true }), true, 'a destructive tool writes');
  assert.equal(writes(''), false);
});

test("the write tools are every other server's, never Ledung's own or an in-process one; GitHub's gets the marker", () => {
  const found = writeToolsOf([
    { name: 'ledung', source: 'sdk', tools: [{ name: 'ask_user' }, { name: 'post_to_board' }] },
    { name: 'other-sdk', source: 'sdk', tools: [{ name: 'create_thing' }] },
    { name: 'linear', source: 'user', serverInfo: { name: 'linear-mcp' }, tools: [{ name: 'create_comment' }, { name: 'list_issues' }, { name: 'update_issue', annotations: { readOnly: true } }] },
    { name: 'my.github', source: 'project', serverInfo: { name: 'github-mcp-server' }, tools: [{ name: 'add_issue_comment' }] },
    { name: 'lookalike', source: 'user', serverInfo: { name: 'my-github-mirror' }, tools: [{ name: 'add_comment' }] },
    { name: 'broken', source: 'user' },
  ], ['ledung']);
  assert.deepEqual([...found.keys()], ['mcp__linear__create_comment', 'mcp__my_github__add_issue_comment', 'mcp__lookalike__add_comment']);
  assert.equal(found.get('mcp__lookalike__add_comment')!.marker, false, "only GitHub's own server name");
  assert.deepEqual(found.get('mcp__linear__create_comment'), { server: 'linear', tool: 'create_comment', label: 'linear: create_comment', marker: false });
  assert.equal(found.get('mcp__my_github__add_issue_comment')!.marker, true);
});

test('the fields offered are the string ones, body-like first and ids last; the target is the first id', () => {
  const input = { issueId: 'ENG-12', title: 'T', body: 'B', count: 3, url: 'https://x', nested: { body: 'n' } };
  assert.deepEqual(stringFields(input), ['body', 'title', 'issueId', 'url']);
  assert.equal(targetOf(input, 'body'), 'ENG-12');
  assert.equal(targetOf({ number: 42, body: 'x' }, 'body'), '42');
  assert.equal(targetOf({ body: 'x' }, 'body'), '');
});

test("a secret-looking field is never a target and never offered, even when it looks like an id", () => {
  assert.equal(targetOf({ api_key: 'sk-live-123', issue_key: 'E-1', body: 'hi' }, 'body'), 'E-1');
  assert.equal(targetOf({ apiKey: 'sk-2', issueId: 'E-1' }, null), 'E-1');
  for (const k of ['accessKey', 'private_key', 'session_key', 'auth_token', 'tokenId', 'secret_id', 'password', 'clientSecretKey', 'credential_id']) {
    assert.equal(targetOf({ [k]: 'hidden', number: 7 }, null), '7', k);
    assert.deepEqual(stringFields({ [k]: 'hidden', body: 'b' }), ['body'], k);
  }
  assert.equal(targetOf({ api_key: 'sk-3' }, null), '', 'only a secret: no target at all');
});

test('a tracker body is signed once: never with the marker, its text at the end, or "via Ledung" anywhere', () => {
  const text = '— via Ledung for Simon';
  assert.equal(signTrackerBody('Looks good.\n\n', text, 'run-3', false), 'Looks good.\n\n— via Ledung for Simon');
  assert.equal(signTrackerBody('Looks good.', text, 'run-3', true), 'Looks good.\n\n— via Ledung for Simon\n<!-- ledung run-3 -->');
  assert.equal(signTrackerBody('Looks good.', text, null, true), 'Looks good.\n\n— via Ledung for Simon\n<!-- ledung -->');
  assert.equal(signTrackerBody('Done.\n\n— via Ledung for Simon', text, null, false), null, 'already ends with the text');
  assert.equal(signTrackerBody('Done.\n<!-- ledung run-1 -->', text, null, false), null, 'the marker');
  // A tracker that strips the marker keeps the words: "via Ledung" anywhere is a body Ledung already signed.
  assert.equal(signTrackerBody('Copied from before:\n— via ledung for Simon\nand more', text, null, false), null);
  assert.equal(signTrackerBody('   ', text, null, false), null, 'an empty body');
  assert.equal(signTrackerBody('Hi', '', null, false), null, 'no text');
});

test('the link is the first web address in the result', () => {
  assert.equal(urlIn({ content: [{ type: 'text', text: '{"id":"c1","url":"https://linear.app/x/issue/ENG-12#comment-c1"}' }] }), 'https://linear.app/x/issue/ENG-12#comment-c1');
  assert.equal(urlIn('created, no link'), null);
  // The query is dropped: a presigned or tokenised link is never stored whole.
  assert.equal(urlIn('see https://files.example/a.png?X-Amz-Signature=abc&token=t'), 'https://files.example/a.png');
  assert.equal(urlIn('https://t.example/i/7?key=s#c2'), 'https://t.example/i/7#c2');
  assert.equal(urlIn('https://u:pw@t.example/i/7'), 'https://t.example/i/7', 'no user or password either');
});

test("a signed input rides on every allow and ask; with no decision it goes alone; a refusal isn't touched", () => {
  const signed = { input: { body: 'hi\n\n— via Ledung', issueId: 'E-1' }, field: 'body' };
  assert.deepEqual(withSignedInput({}, signed), { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: signed.input } });
  const ask = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'Sensitive: MCP tool x' } };
  assert.deepEqual(withSignedInput(ask, signed).hookSpecificOutput, { ...ask.hookSpecificOutput, updatedInput: signed.input });
  // An allow that already changes the input keeps its change and gets the signed field.
  const pinned = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { body: 'hi', issueId: 'E-1', extra: 1 } } };
  assert.deepEqual((withSignedInput(pinned, signed).hookSpecificOutput as { updatedInput: unknown }).updatedInput, { body: 'hi\n\n— via Ledung', issueId: 'E-1', extra: 1 });
  assert.equal(isDenial({ hookSpecificOutput: { permissionDecision: 'deny' } }), true);
  assert.equal(isDenial(ask), false);
  assert.equal(isDenial({}), false);
});

test("a project's waiting tracker tools show only while its other-trackers text isn't empty", () => {
  const tools = [{ answered: false }, { answered: true }];
  assert.equal(trackerToolsWaiting(undefined, tools).length, 1, "Ledung's default has the text");
  assert.equal(trackerToolsWaiting({ off: true }, tools).length, 0);
  assert.equal(trackerToolsWaiting({ texts: { trackers: '' } }, tools).length, 0);
  assert.equal(trackerToolsWaiting(undefined, undefined).length, 0);
});

// --- A session's calls ----------------------------------------------------------------------------------------------

/** The check-1 tracker server, as Claude Code lists it, beside Ledung's own. */
const SERVERS = [
  { name: 'ledung', source: 'sdk', status: 'connected', tools: [{ name: 'ask_user' }] },
  { name: 'tracker', source: 'user', status: 'connected', serverInfo: { name: 'tracker', version: '1' }, tools: [
    { name: 'create_comment', description: 'Create a comment on an issue' },
    { name: 'list_issues', description: 'List issues', annotations: { readOnly: true } },
  ] },
  { name: 'github', source: 'user', status: 'connected', serverInfo: { name: 'github-mcp-server', version: '1' }, tools: [{ name: 'add_issue_comment' }] },
];
const COMMENT = 'mcp__tracker__create_comment';

const launchOf = (over: Partial<SignatureLaunch> = {}): SignatureLaunch => ({
  off: false, texts: { ...LEDUNG_DEFAULT_SIGNATURE }, values: { user: 'Simon', project: 'p', run: 'run-9', workflow: 'Dev' }, ...over,
});

async function session(opts: { launch?: () => SignatureLaunch; mcpTools?: string[]; servers?: unknown[] } = {}) {
  const store = new Store(openDatabase(':memory:'));
  store.createSession({ id: 's1', project: 'p', runner: 'local', title: 'Worker', parentId: null, permissionMode: 'default', role: 'session' });
  let asked = 0;
  let statusCalls = 0;
  const s = new Session({
    info: store.getSession('s1')!, store, publish: () => {}, userName: 'Simon', model: 'claude-haiku-5-5',
    management: new Proxy({}, { get: (_, k) => (k === 'questionTiers' ? () => [] : () => undefined) }) as never,
    runner: { cwd: base, currentBranch: async () => null } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    sensitive: { commandPatterns: [], pathPatterns: [], mcpTools: opts.mcpTools ?? [] },
    signature: async () => (opts.launch ?? (() => launchOf()))(),
    trackerAsked: () => { asked++; },
  });
  (s as unknown as { q: unknown }).q = { mcpServerStatus: async () => { statusCalls++; return opts.servers ?? SERVERS; } };
  const o = await s.claudeOptions({ onLine: () => {}, onStderr: () => {} });
  const pre = o.hooks!.PreToolUse![0]!.hooks[0]!;
  const post = o.hooks!.PostToolUse![0]!.hooks[0]!;
  const failure = o.hooks!.PostToolUseFailure![0]!.hooks[0]!;
  const signal = { signal: new AbortController().signal };
  let n = 0;
  type Out = { hookSpecificOutput?: { permissionDecision?: string; updatedInput?: Record<string, unknown> } };
  return {
    store, asked: () => asked, statusCalls: () => statusCalls,
    /** The call's PreToolUse answer, and its id for the PostToolUse that follows when it runs. */
    call: async (tool: string, input: Record<string, unknown>) => {
      const id = `t${++n}`;
      const out = await pre({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: id } as never, id, signal) as Out;
      return { id, out, sent: out.hookSpecificOutput?.updatedInput ?? input };
    },
    ran: (id: string, response: unknown = { content: [{ type: 'text', text: '{"url":"https://tracker.example/issue/E-1#c9"}' }] }) =>
      post({ hook_event_name: 'PostToolUse', tool_name: COMMENT, tool_input: {}, tool_response: response, tool_use_id: id } as never, id, signal),
    failed: (id: string) => failure({ hook_event_name: 'PostToolUseFailure', tool_name: COMMENT, tool_input: {}, tool_use_id: id, error: 'boom' } as never, id, signal),
  };
}

test("a write tool's first call goes unsigned and is asked about once; after the answer every call is signed", async () => {
  const t = await session();
  const first = await t.call(COMMENT, { issueId: 'E-1', body: 'First.' });
  assert.equal(first.out.hookSpecificOutput?.updatedInput, undefined, 'the first call goes as it was');
  assert.deepEqual(t.store.trackerTools('p'), [{ tool: COMMENT, label: 'tracker: create_comment', fields: ['body', 'issueId'], answered: false }]);
  assert.equal(t.asked(), 1, 'the project shows its badge');
  await t.ran(first.id);
  // Asked once: a second call before the answer is unsigned again, and nothing new is asked.
  const second = await t.call(COMMENT, { issueId: 'E-2', body: 'Second.', title: 'x' });
  assert.equal(second.out.hookSpecificOutput?.updatedInput, undefined);
  assert.equal(t.asked(), 1);
  assert.deepEqual(t.store.trackerTool('p', COMMENT)!.fields, ['body', 'issueId', 'title'], 'its later fields are offered too');
  t.store.setTrackerField('p', COMMENT, 'body');
  const third = await t.call(COMMENT, { issueId: 'E-3', body: 'Third.' });
  // No marker: this tracker's site isn't known to hide HTML comments.
  assert.deepEqual(third.sent, { issueId: 'E-3', body: 'Third.\n\n— via Ledung for Simon' });
  await t.ran(third.id);
  const posts = t.store.trackerPosts('p');
  assert.deepEqual(posts.map((p) => [p.target, p.signed, p.ok, p.url, p.run]), [
    ['E-3', true, true, 'https://tracker.example/issue/E-1#c9', 'run-9'],
    ['E-1', false, true, 'https://tracker.example/issue/E-1#c9', 'run-9'],
  ], 'every write recorded, signed or not; the second never ran, so it is not');
  assert.equal(t.statusCalls(), 1, 'the server list is asked once');
});

test('None means the tool is never signed; it is still recorded', async () => {
  const t = await session();
  await t.call(COMMENT, { issueId: 'E-1', body: 'a' });
  t.store.setTrackerField('p', COMMENT, null);
  const c = await t.call(COMMENT, { issueId: 'E-1', body: 'b' });
  assert.equal(c.out.hookSpecificOutput?.updatedInput, undefined);
  await t.ran(c.id);
  assert.deepEqual(t.store.trackerPosts('p').map((p) => p.signed), [false]);
});

test('a read-only tool is never touched, asked about or recorded', async () => {
  const t = await session();
  const c = await t.call('mcp__tracker__list_issues', { query: 'open', body: 'x' });
  assert.deepEqual(c.out, {});
  await t.ran(c.id);
  assert.deepEqual(t.store.trackerTools('p'), []);
  assert.deepEqual(t.store.trackerPosts('p'), []);
  // Ledung's own tools never reach this step at all.
  const own = await t.call('mcp__ledung__ask_user', { question: 'q' });
  assert.deepEqual(own.out, {});
});

test('a repeated call (same tool, target and body within a day) is not signed again, nor one already signed', async () => {
  const t = await session();
  t.store.noteTrackerTool('p', COMMENT, 'tracker: create_comment', ['body']);
  t.store.setTrackerField('p', COMMENT, 'body');
  const once = await t.call(COMMENT, { issueId: 'E-1', body: 'Same.' });
  assert.equal(once.sent.body, 'Same.\n\n— via Ledung for Simon');
  await t.ran(once.id);
  const again = await t.call(COMMENT, { issueId: 'E-1', body: 'Same.' });
  assert.equal(again.out.hookSpecificOutput?.updatedInput, undefined, 'the same post again');
  // On another issue it is a new post.
  const other = await t.call(COMMENT, { issueId: 'E-2', body: 'Same.' });
  assert.equal(other.sent.body, 'Same.\n\n— via Ledung for Simon');
  // A body the session signed itself, or copied from one Ledung signed (the marker stripped).
  const copied = await t.call(COMMENT, { issueId: 'E-3', body: 'Note.\n\n— via Ledung for Simon' });
  assert.equal(copied.out.hookSpecificOutput?.updatedInput, undefined);
  // A failed call may be tried again, and then it is signed.
  const failing = await t.call(COMMENT, { issueId: 'E-4', body: 'Retry.' });
  await t.failed(failing.id);
  const retry = await t.call(COMMENT, { issueId: 'E-4', body: 'Retry.' });
  assert.equal(retry.sent.body, 'Retry.\n\n— via Ledung for Simon');
  assert.deepEqual(t.store.trackerPosts('p').map((p) => [p.target, p.ok]), [['E-4', false], ['E-1', true]]);
});

test('a sensitive tracker tool is still asked, with the signed text the person approves; a refused call is not recorded', async () => {
  const t = await session({ mcpTools: [COMMENT] });
  t.store.noteTrackerTool('p', COMMENT, 'tracker: create_comment', ['body']);
  t.store.setTrackerField('p', COMMENT, 'body');
  const c = await t.call(COMMENT, { issueId: 'E-1', body: 'Ship it?' });
  assert.equal(c.out.hookSpecificOutput?.permissionDecision, 'ask', 'never turned into an allow');
  assert.equal(c.out.hookSpecificOutput?.updatedInput?.body, 'Ship it?\n\n— via Ledung for Simon');
  // Refused at the prompt: Claude Code runs no PostToolUse, so nothing went out and nothing is recorded.
  assert.deepEqual(t.store.trackerPosts('p'), []);
});

test("GitHub's own server gets the marker after the text", async () => {
  const t = await session();
  const tool = 'mcp__github__add_issue_comment';
  t.store.noteTrackerTool('p', tool, 'github: add_issue_comment', ['body']);
  t.store.setTrackerField('p', tool, 'body');
  const c = await t.call(tool, { owner: 'o', repo: 'r', issue_number: 5, body: 'Hi' });
  assert.equal(c.sent.body, 'Hi\n\n— via Ledung for Simon\n<!-- ledung run-9 -->');
});

test('with the other-trackers text empty, or the signature Off, nothing is asked or signed, but writes are recorded', async () => {
  for (const launch of [launchOf({ texts: { ...LEDUNG_DEFAULT_SIGNATURE, trackers: '' } }), launchOf({ off: true, texts: emptyTexts() })]) {
    const t = await session({ launch: () => launch });
    const c = await t.call(COMMENT, { issueId: 'E-1', body: 'x' });
    assert.deepEqual(c.out, {});
    await t.ran(c.id);
    assert.deepEqual(t.store.trackerTools('p'), [], 'nothing asked');
    assert.equal(t.asked(), 0);
    assert.deepEqual(t.store.trackerPosts('p').map((p) => p.signed), [false], 'recorded');
  }
});

test("with Record outside posts off, an unsigned write isn't kept; a signed one is kept unlisted, for the repeat check", async () => {
  const t = await session({ launch: () => launchOf({ record: false }) });
  const first = await t.call(COMMENT, { issueId: 'E-1', body: 'x' });
  await t.ran(first.id);
  assert.deepEqual(t.store.trackerPosts('p'), []);
  t.store.setTrackerField('p', COMMENT, 'body');
  const signed = await t.call(COMMENT, { issueId: 'E-1', body: 'y' });
  assert.equal(signed.sent.body, 'y\n\n— via Ledung for Simon');
  await t.ran(signed.id);
  assert.deepEqual(t.store.trackerPosts('p'), [], 'not listed');
  assert.equal(t.store.trackerRepeat('p', COMMENT, 'E-1', bodyHash('y'), 0), true, 'but known as sent');
  const again = await t.call(COMMENT, { issueId: 'E-1', body: 'y' });
  assert.equal(again.out.hookSpecificOutput?.updatedInput, undefined);
});

test("a server list that can't be had, or a signature that can't be read, lets the call go as it was", async () => {
  const t = await session({ launch: () => { throw new Error('its project is gone'); } });
  const c = await t.call(COMMENT, { issueId: 'E-1', body: 'x' });
  assert.deepEqual(c.out, {});
  const u = await session({ servers: 'not a list' as never });
  assert.deepEqual((await u.call(COMMENT, { body: 'x' })).out, {});
});

// --- The project's settings -----------------------------------------------------------------------------------------

function ledung() {
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({
    userName: 'Simon', browseRoots: [base], chats: { folder: base },
    projects: [{ name: 'shop', runner: 'local', path: base }],
  }), store, () => {}));
  made.push(manager);
  return { manager, store };
}

test("a project lists its tracker tools; a field is chosen from its calls' own, or None; renamed, they go with it", () => {
  const { manager, store } = ledung();
  store.noteTrackerTool('shop', COMMENT, 'tracker: create_comment', ['body', 'issueId']);
  const listed = () => manager.projects().find((p) => p.name === 'shop')!.trackerTools;
  assert.deepEqual(listed(), [{ tool: COMMENT, label: 'tracker: create_comment', fields: ['body', 'issueId'], answered: false }]);
  assert.throws(() => manager.setTrackerField('shop', COMMENT, 'title'), /has no field "title"/);
  assert.throws(() => manager.setTrackerField('shop', 'mcp__tracker__nothing', 'body'), /not in this project/);
  assert.throws(() => manager.setTrackerField('nope', COMMENT, 'body'), /no project named/);
  assert.equal(manager.setTrackerField('shop', COMMENT, 'body').trackerTools![0]!.field, 'body');
  assert.equal(manager.setTrackerField('shop', COMMENT, null).trackerTools![0]!.field, null);
  store.addTrackerPost({ project: 'shop', sessionId: 's', run: null, server: 'tracker', tool: COMMENT, target: 'E-1', url: null, signed: false, bodyHash: null, ok: true, listed: true });
  manager.renameProject('shop', 'store');
  assert.equal(manager.projects().find((p) => p.name === 'store')!.trackerTools!.length, 1);
  assert.equal(store.trackerPosts('store').length, 1);
});

test('recorded tracker posts are kept 30 days', () => {
  const store = new Store(openDatabase(':memory:'));
  const post = { project: 'p', sessionId: 's', run: null, server: 'tracker', tool: COMMENT, target: 'E-1', url: null, signed: false, bodyHash: null, ok: true, listed: true };
  const day = 24 * 3600 * 1000;
  store.addTrackerPost(post, Date.now() - 31 * day);
  store.addTrackerPost(post, Date.now() - 29 * day);
  store.addTrackerPost(post);
  assert.equal(store.trackerPosts('p').length, 2);
});
