// Issue #595: a Codex session's page named Claude in three places, found in #580's play check and PR #591's review:
// its replies were labelled "Claude", its composer said "Message Claude (Enter to send…)", and its header showed the
// project's Claude account chip. The session view is drawn in a small browser stand-in (happy-dom), as
// composer-plus-menu.test.ts does, once for a Codex session and once for a Claude one on the same project.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, stop } from 'esbuild';
import { Window } from 'happy-dom';
import { removeTemp } from './temp.ts';
import { assistantName, composerTo } from '../web/src/sessionAgent.ts';

const root = path.join(import.meta.dirname, '..');
let page: any;
let dir: string;
let win: Window;

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:4398/' });
  for (const key of ['window', 'document', 'localStorage', 'location', 'history', 'getComputedStyle', 'matchMedia', 'requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver', 'HTMLElement', 'HTMLIFrameElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent']) {
    Object.defineProperty(globalThis, key, { value: (win as any)[key], configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  // Bundled, act() queues through a new MessageChannel each time, whose ports keep Node from exiting.
  (globalThis as any).MessageChannel = class {
    port1: { onmessage: ((e: unknown) => void) | null } = { onmessage: null };
    port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.({})) };
  };
  dir = mkdtempSync(path.join(tmpdir(), 'ledung-codex-labels-'));
  const out = path.join(dir, 'page.mjs');
  await build({
    stdin: {
      contents: [
        "export { SessionView } from './web/src/App.tsx';",
        "export { createElement, act } from 'react';",
        "export { createRoot } from 'react-dom/client';",
      ].join('\n'),
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true, format: 'esm', platform: 'browser', outfile: out, logLevel: 'silent',
    loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty' }, define: { 'process.env.NODE_ENV': '"development"' },
  });
  page = await import(pathToFileURL(out).href);
});

after(async () => {
  await win.happyDOM.close();
  await stop();
  removeTemp(dir);
});

/** A session of project "demo", whose Claude account is "work"; the session carries it, as the core sets it on start. */
function session(provider: 'codex' | undefined, account: string | null) {
  return {
    id: 's1', project: 'demo', runner: 'local', title: 'Labels', role: 'session', status: 'idle', permissionMode: 'default',
    claudeSessionId: 'c1', model: null, requestedModel: null, profile: null, clearDue: null, clearedAt: null, compacting: null,
    claudeVersion: null, cwd: null, workDir: null, createdAt: 1, endedAt: null, endReason: null, parentId: null, backgroundTasks: 0,
    branch: null, contextTokens: null, contextWindow: null, pr: null, tickets: [], priority: 'normal', priorityNote: null, paused: false,
    queuedAt: null, account, archivedAt: null, order: null, remoteControl: null,
    ...(provider ? { provider, threadId: 't1' } : {}),
  };
}

/** One reply, as the page gets a Codex session's reply too (src/providers/codex.ts turns it into an assistant message). */
const reply = { id: 1, sessionId: 's1', at: 1_700_000_000_000, kind: 'sdk', data: { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Done.' }] } } };

async function draw(provider: 'codex' | undefined, account: string | null) {
  const s = session(provider, account);
  const l = {
    sessions: [s], projects: [{ name: 'demo', colours: null, account: 'work' }], workflows: {}, runs: {}, chats: null, machine: null, overview: null, board: null, away: null,
    questions: {}, permissions: {}, messages: [reply], hasEarlier: false, loadEarlier: async () => {}, userName: 'Simon', bangShell: 'bash',
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const r = page.createRoot(host);
  await page.act(async () => r.render(page.createElement(page.SessionView, {
    session: s, ledung: l, pendingCount: 0, run: async (a: () => Promise<unknown>) => { await a(); },
    focusQuestion: null, cameFrom: null, onOpenQuestion: () => {}, onOpenBoardThread: () => {}, onBack: () => {},
  })));
  const read = {
    /** Who each reply is from, as its label reads. */
    who: [...host.querySelectorAll('.msg.assistant .msg-meta .who')].map((e) => e.textContent),
    placeholder: (host.querySelector('.composer textarea') as HTMLTextAreaElement | null)?.placeholder ?? null,
    /** The header's chips under the title, with their hover text. */
    chips: [...host.querySelectorAll('.session-head .muted .chip')].map((e) => ({ text: e.textContent, title: e.getAttribute('title') })),
  };
  await page.act(async () => r.unmount());
  host.remove();
  return read;
}

test('a Codex session\'s replies are labelled Codex and its composer says "Message Codex", not Claude (Done 1, 4)', async () => {
  const codex = await draw('codex', 'work');
  assert.deepEqual(codex.who, ['Codex']);
  assert.equal(codex.placeholder, 'Message Codex (Enter to send, Shift+Enter for a new line)');
});

test("a Codex session's header shows the Codex account, not its project's Claude account (Done 2, 4)", async () => {
  const codex = await draw('codex', 'work');
  assert.deepEqual(codex.chips.map((c) => c.text), ['Codex (OpenAI)']);
  assert.match(codex.chips[0]!.title ?? '', /Codex account/);
  assert.ok(!codex.chips.some((c) => c.text === 'work' || /Claude/.test(c.title ?? '')), 'no Claude account chip');
  // Also when the project names no Claude account: the chip says where the session's plan is spent.
  assert.deepEqual((await draw('codex', null)).chips.map((c) => c.text), ['Codex (OpenAI)']);
});

test('a Claude session keeps "Claude", "Message Claude" and its Claude account chip (Done 3)', async () => {
  const claude = await draw(undefined, 'work');
  assert.deepEqual(claude.who, ['Claude']);
  assert.equal(claude.placeholder, 'Message Claude (Enter to send, Shift+Enter for a new line)');
  assert.deepEqual(claude.chips, [{ text: 'work', title: 'The Claude account this session runs under' }]);
  // With no account of its own, no account chip, as before.
  assert.deepEqual((await draw(undefined, null)).chips, []);
});

test('the Ledung Helper\'s chat still says "the Ledung Helper", whichever agent runs it; other sessions name their agent', () => {
  // The helper may run on Codex when Codex runs this computer's sessions (issue #612): it is still the helper.
  for (const provider of [undefined, 'codex'] as const) {
    assert.equal(composerTo({ project: '~helper', provider }), 'the Ledung Helper');
    assert.equal(assistantName({ project: '~helper', provider }), 'Ledung Helper');
  }
  assert.equal(composerTo({ project: 'demo', provider: 'codex' }), 'Codex');
  assert.equal(composerTo({ project: 'demo', provider: undefined }), 'Claude');
});
