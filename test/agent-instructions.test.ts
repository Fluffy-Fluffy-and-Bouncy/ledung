// A project's instructions for every agent (issue #605): Codex's loader is pointed at CLAUDE.md, Ledung passes Codex
// what its loader can't reach (the user's CLAUDE.md, the project's CLAUDE.local.md) after a preamble on tool names, a
// Claude session in a project with only AGENTS.md gets it appended, and a Codex session gets the start-reading list
// again after a clear and a compact. The real session and Codex provider; Codex's side is the app-server's JSON-RPC
// lines as 0.175.0 sends them (instructionSources as the probe for this card read them from a real thread/start).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { Management } from '../src/sessions/management.ts';
import { Session } from '../src/sessions/session.ts';
import { codexMessage, codexProvider, type CodexExtra } from '../src/providers/codex.ts';
import {
  claudeAgentsAppend, CLAUDE_ONLY_TOOLS, codexPassedFiles, cutInstructions, INSTRUCTION_MAX_BYTES,
} from '../src/providers/agent-instructions.ts';
import type { AgentStart } from '../src/providers/provider.ts';
import type { ProjectWorkflow } from '../src/sessions/workflow.ts';
import type { StartReading } from '../src/sessions/start-reading.ts';
import { removeTemp } from './temp.ts';
import { WAIT_MS } from './limits.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-agent-instructions-')));
after(() => removeTemp(base));

/** A fresh folder under the test's own. */
let made = 0;
function folder(files: Record<string, string> = {}): string {
  const dir = path.join(base, `f${made++}`);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Whether this computer lets a test link to a file: Windows does so only in developer mode or for an administrator. */
function fileLinks(): boolean {
  const dir = folder({ target: '' });
  try {
    fs.symlinkSync(path.join(dir, 'target'), path.join(dir, 'link'));
    return true;
  } catch (e) {
    if (process.platform === 'win32' && (e as NodeJS.ErrnoException).code === 'EPERM') return false;
    throw e;
  }
}

/** Every file under `dir` with its text: to show nothing was written. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out[path.relative(dir, full)] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(dir);
  return out;
}

/** A stand-in for the session host's connection, as in codex-gate.test.ts. */
function fakeHost() {
  const host: any = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => true, exitCode: null as number | null });
  host.stop = () => setTimeout(() => { host.exitCode = 0; host.emit('exit', 0); }, 20);
  const sent: any[] = [];
  readline.createInterface({ input: host.stdin }).on('line', (l) => sent.push(JSON.parse(l)));
  const nextSent = async (pred: (m: any) => boolean): Promise<any> => {
    const end = Date.now() + WAIT_MS;
    for (;;) {
      const hit = sent.find(pred);
      if (hit) return hit;
      if (Date.now() > end) throw new Error(`not sent; got ${JSON.stringify(sent)}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  return { host, sent, nextSent, codexSays: (m: unknown) => host.stdout.write(`${JSON.stringify(m)}\n`) };
}

/** A session in `cwd`, Codex unless said otherwise, with an optional workflow. */
function sessionIn(cwd: string, o: { provider?: 'codex' | 'claude'; workflow?: ProjectWorkflow | null; id?: string } = {}) {
  const store = new Store(openDatabase(':memory:'));
  const management = new Management({
    store, userName: 'Martin', publish: () => {}, wake: () => {}, resume: async () => {},
    startSession: async () => { throw new Error('not used'); },
    stopSession: async () => {}, archiveSession: () => {}, projectNames: () => ['p'], decidePermission: () => true,
    machine: () => ({ at: 0, cpus: 8, cores: 1, memTotal: 16e9, memUsed: 8e9, docker: null, sessions: {}, working: 1, line: [] }),
    setPriority: () => {}, setPaused: () => {}, handoffProblem: () => null, shotPath: (_id, file) => file,
    projects: () => [], addProject: () => { throw new Error('not used'); }, createProject: async () => { throw new Error('not used'); },
    ensureManager: async () => { throw new Error('not used'); },
  });
  const id = o.id ?? 'w';
  const info = store.createSession({ id, project: 'p', runner: 'local', title: 'Build: x', parentId: null, permissionMode: 'default', provider: o.provider ?? 'codex' });
  const session = new Session({
    info, store, publish: () => {}, userName: 'Martin', management, workflow: o.workflow ?? null,
    runner: { kind: 'local', cwd, currentBranch: async () => null, launchSpec: () => ({}) } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    codex: { settings: () => ({ enabled: true }) as never, lockedFolders: () => [] },
  });
  const priv = session as unknown as {
    codexStart(h: unknown): Promise<{ start: AgentStart; extra: CodexExtra }>;
    claudeStart(h: unknown): Promise<{ start: AgentStart; extra: unknown }>;
    onMessage(m: unknown): void;
    promptContext(text: string): Promise<string>;
  };
  return { store, session, priv, events: () => store.listMessages(id, { limit: 100 }).filter((m) => m.kind === 'event').map((m) => String(m.data.text)) };
}

/** Runs `fn` with Claude Code's config folder (the user's CLAUDE.md) at `dir`. */
async function withClaudeDir<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  }
}

/**
 * A session's own Codex connection on a fake host: thread/start answered with `sources` as Codex's instructionSources.
 * Returns the params of every thread request Ledung sent, and a clear.
 */
async function codexThread(t: ReturnType<typeof sessionIn>, denied: string[], sources: string[] = []) {
  const { start, extra } = await t.priv.codexStart({});
  extra.denied = denied;
  const fake = fakeHost();
  const conn = await codexProvider.start({ ...start, launch: () => fake.host as never }, extra);
  const init = await fake.nextSent((m) => m.method === 'initialize');
  fake.codexSays({ id: init.id, result: {} });
  const thread = await fake.nextSent((m) => m.method === 'thread/start');
  const answer = (id: unknown, threadId: string) => ({ id, result: { thread: { id: threadId, cwd: start.cwd }, model: 'gpt-6-luna', cwd: start.cwd, approvalsReviewer: 'user', instructionSources: sources } });
  fake.codexSays(answer(thread.id, 'th-1'));
  await conn.ready;
  // The session reads its connection's lines (the init with its sources, the clear's reset) as it does when running.
  void (async () => {
    for await (const m of conn.messages) t.priv.onMessage(m);
  })().catch(() => {});
  return {
    fake, conn, start, thread,
    clear: async () => {
      const before = fake.sent.filter((m) => m.method === 'thread/start').length;
      (start.prompts as unknown as { push(t: string): void }).push('/clear');
      const end = Date.now() + WAIT_MS;
      while (fake.sent.filter((m) => m.method === 'thread/start').length === before) {
        if (Date.now() > end) throw new Error('no clear');
        await new Promise((r) => setTimeout(r, 10));
      }
      const again = fake.sent.filter((m) => m.method === 'thread/start').at(-1);
      fake.codexSays(answer(again.id, 'th-2'));
      return again;
    },
  };
}

const wait = async (pred: () => boolean) => {
  const end = Date.now() + WAIT_MS;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

test('a Codex thread is started, cleared and resumed with Codex\'s loader pointed at CLAUDE.md, and its instructions read again for each', async () => {
  const project = folder({ 'CLAUDE.md': 'Project rule.\n', 'CLAUDE.local.md': 'Local rule one.\n', '.git/HEAD': 'ref: refs/heads/main\n' });
  const claudeDir = folder({ 'CLAUDE.md': 'User rule.\n' });
  await withClaudeDir(claudeDir, async () => {
    const t = sessionIn(project);
    const c = await codexThread(t, ['/ledung-data']);
    assert.deepEqual(c.thread.params.config.project_doc_fallback_filenames, ['CLAUDE.md']);
    // Ledung's profile is still there beside it (#581).
    assert.equal(c.thread.params.config.default_permissions, 'ledung_session');
    assert.match(c.thread.params.developerInstructions, /Local rule one\./);
    // A changed CLAUDE.local.md reaches the cleared thread: read again, as a cleared Claude session reads its files.
    fs.writeFileSync(path.join(project, 'CLAUDE.local.md'), 'Local rule two.\n');
    const cleared = await c.clear();
    assert.deepEqual(cleared.params.config.project_doc_fallback_filenames, ['CLAUDE.md']);
    assert.match(cleared.params.developerInstructions, /Local rule two\./);
    assert.doesNotMatch(cleared.params.developerInstructions, /Local rule one\./);
    c.conn.close();

    // A resumed thread (a new process for a session that ran before) gets the same.
    const { start, extra } = await t.priv.codexStart({});
    extra.denied = ['/ledung-data'];
    const fake = fakeHost();
    const conn = await codexProvider.start({ ...start, resume: 'th-old', launch: () => fake.host as never }, extra);
    const init = await fake.nextSent((m) => m.method === 'initialize');
    fake.codexSays({ id: init.id, result: {} });
    const resumed = await fake.nextSent((m) => m.method === 'thread/resume');
    assert.equal(resumed.params.threadId, 'th-old');
    assert.deepEqual(resumed.params.config.project_doc_fallback_filenames, ['CLAUDE.md']);
    assert.match(resumed.params.developerInstructions, /User rule\.[\s\S]*Local rule two\./);
    conn.close();
  });
});

test("a Codex session's developer instructions: the preamble, Ledung's own, then the user's CLAUDE.md and the project's CLAUDE.local.md; the project's CLAUDE.md is left to Codex", async () => {
  const project = folder({ 'CLAUDE.md': 'PROJECT-RULE-PLUM\n', 'CLAUDE.local.md': 'LOCAL-RULE-FIG\n', '.git/HEAD': 'ref: refs/heads/main\n' });
  const claudeDir = folder({ 'CLAUDE.md': 'USER-RULE-KIWI\n' });
  await withClaudeDir(claudeDir, async () => {
    const t = sessionIn(project);
    const c = await codexThread(t, ['/ledung-data']);
    const text: string = c.thread.params.developerInstructions;
    // The preamble first: the long tool names, and every Claude Code tool the issue names, each with what to do instead.
    assert.ok(text.startsWith('Ledung runs this session on Codex.'), text.slice(0, 80));
    assert.match(text, /A tool named `mcp__ledung__<tool>` in any instructions is the tool `<tool>` here: `mcp__ledung__ask_user` is `ask_user`\./);
    assert.deepEqual(CLAUDE_ONLY_TOOLS.map(([n]) => n), ['EnterWorktree', 'Agent', 'ToolSearch', 'Skill', 'AskUserQuestion']);
    for (const [name, instead] of CLAUDE_ONLY_TOOLS) assert.ok(text.includes(`\`${name}\`: ${instead}.`), name);
    // Then Ledung's own instructions, then the two files, each named; the user's before the project's.
    const ledung = text.indexOf(c.start.tools.instructions);
    assert.ok(c.start.tools.instructions.length > 100 && ledung > 0, "Ledung's tool instructions are in it");
    const user = text.indexOf(`Instructions from ${path.join(claudeDir, 'CLAUDE.md')}`);
    const local = text.indexOf(`Instructions from ${path.join(project, 'CLAUDE.local.md')}`);
    assert.ok(ledung < user && user < local, `order: ${ledung} ${user} ${local}`);
    assert.match(text, /USER-RULE-KIWI/);
    assert.match(text, /LOCAL-RULE-FIG/);
    // CLAUDE.md is Codex's loader's (project_doc_fallback_filenames): passed twice it would be read twice.
    assert.doesNotMatch(text, /PROJECT-RULE-PLUM/);
    c.conn.close();
  });
  // A Claude session's instructions are unchanged: no preamble in its tool set's instructions.
  await withClaudeDir(claudeDir, async () => {
    const t = sessionIn(project, { provider: 'claude', id: 'cl' });
    const { start } = await t.priv.claudeStart({});
    assert.ok(start.tools.instructions.length > 100);
    assert.doesNotMatch(start.tools.instructions, /Ledung runs this session on Codex|USER-RULE-KIWI|LOCAL-RULE-FIG/);
  });
});

test('CLAUDE.local.md is read in every folder from the repository top down to the session\'s folder, the most specific last; a missing file is left out', async () => {
  const top = folder({ '.git/HEAD': 'ref: refs/heads/main\n', 'CLAUDE.local.md': 'TOP\n', 'a/b/CLAUDE.local.md': 'INNER\n' });
  fs.mkdirSync(path.join(top, 'a', 'b'), { recursive: true });
  const passed = await codexPassedFiles(path.join(top, 'a', 'b'), [], path.join(top, 'no-user', 'CLAUDE.md'));
  assert.deepEqual(passed.map((p) => [path.relative(top, p.file), p.text]), [['CLAUDE.local.md', 'TOP'], [path.join('a', 'b', 'CLAUDE.local.md'), 'INNER']]);
  // Outside a repository: the session's folder alone, as Codex reads it.
  const loose = folder({ 'CLAUDE.local.md': 'LOOSE\n' });
  assert.deepEqual((await codexPassedFiles(loose, [], path.join(loose, 'none'))).map((p) => p.text), ['LOOSE']);
});

test('a file Ledung would pass whose real path is on the deny list, or leads outside the project, is not passed, and the note says so; a plain one is', async (t0) => {
  const secretDir = folder({ 'auth-token': 'SECRET-TOKEN-123\n' });
  const outside = folder({ 'notes.md': 'OUTSIDE-TEXT\n' });
  const project = folder({ '.git/HEAD': 'ref: refs/heads/main\n', 'sub/CLAUDE.local.md': 'PLAIN-LOCAL\n' });
  if (!fileLinks()) {
    assert.deepEqual((await codexPassedFiles(path.join(project, 'sub'), [secretDir], path.join(project, 'none'))).map((p) => [p.text, p.refused ?? null]), [['PLAIN-LOCAL', null]]);
    t0.diagnostic('this computer does not allow file links: the linked files were not tried');
    return;
  }
  fs.symlinkSync(path.join(secretDir, 'auth-token'), path.join(project, 'CLAUDE.local.md'));
  const passed = await codexPassedFiles(path.join(project, 'sub'), [secretDir], path.join(project, 'none'));
  assert.deepEqual(passed.map((p) => [path.relative(project, p.file), p.text, p.refused ?? null]), [
    ['CLAUDE.local.md', null, "it is on this session's deny list"],
    [path.join('sub', 'CLAUDE.local.md'), 'PLAIN-LOCAL', null],
  ]);
  // A link out of the project folder to a file on no deny list: not passed either.
  fs.rmSync(path.join(project, 'CLAUDE.local.md'));
  fs.symlinkSync(path.join(outside, 'notes.md'), path.join(project, 'CLAUDE.local.md'));
  const out = await codexPassedFiles(project, [], path.join(project, 'none'));
  assert.deepEqual(out.map((p) => [p.text, p.refused ?? null]), [[null, 'it leads outside the project folder']]);

  // Through the session: the secret is not in the thread's instructions, and the transcript names what was refused.
  fs.rmSync(path.join(project, 'CLAUDE.local.md'));
  fs.symlinkSync(path.join(secretDir, 'auth-token'), path.join(project, 'CLAUDE.local.md'));
  await withClaudeDir(folder(), async () => {
    const t = sessionIn(path.join(project, 'sub'));
    const c = await codexThread(t, [secretDir]);
    assert.doesNotMatch(c.thread.params.developerInstructions, /SECRET-TOKEN-123/);
    assert.match(c.thread.params.developerInstructions, /PLAIN-LOCAL/, 'the plain file in the same run is passed');
    await wait(() => t.events().some((e) => e.startsWith('Codex loaded')));
    assert.ok(t.events().some((e) => e.includes(`Not passed: ${path.join(project, 'CLAUDE.local.md')}, because it is on this session's deny list.`)), t.events().join('\n'));
    c.conn.close();
  });
});

test("each Codex thread's start lists in the transcript the instruction files Codex loaded and the ones Ledung passed; a clear lists them again", async () => {
  const project = folder({ '.git/HEAD': 'ref: refs/heads/main\n', 'CLAUDE.md': 'x\n', 'CLAUDE.local.md': 'y\n' });
  const claudeDir = folder({ 'CLAUDE.md': 'z\n' });
  await withClaudeDir(claudeDir, async () => {
    const t = sessionIn(project);
    const loaded = path.join(project, 'CLAUDE.md');
    const c = await codexThread(t, ['/ledung-data'], [loaded]);
    const expected = `Codex loaded these instruction files itself: ${loaded}. Ledung passed ${path.join(claudeDir, 'CLAUDE.md')}, ${path.join(project, 'CLAUDE.local.md')}.`;
    await wait(() => t.events().includes(expected));
    await c.clear();
    await wait(() => t.events().filter((e) => e === expected).length === 2);
    c.conn.close();
  });
  // Nothing loaded, nothing passed: said as such, not left out.
  await withClaudeDir(folder(), async () => {
    const t = sessionIn(folder());
    const c = await codexThread(t, ['/ledung-data'], []);
    await wait(() => t.events().includes('Codex loaded no instruction file itself. Ledung passed no file of its own.'));
    c.conn.close();
  });
});

test('a file over the size Codex takes is cut with a line saying so, never silently, and the note says it was cut', async () => {
  // 40 KiB of a three-byte character: the cut falls inside one, which is dropped whole.
  const big = '€'.repeat(Math.ceil((40 * 1024) / 3));
  const { text, cut } = cutInstructions(big, '/p/CLAUDE.local.md');
  assert.equal(cut, true);
  const [kept, line] = [text.slice(0, text.lastIndexOf('\n')), text.slice(text.lastIndexOf('\n') + 1)];
  assert.equal(line, `[… cut by Ledung at ${INSTRUCTION_MAX_BYTES} bytes, Codex's default limit for its own instruction files: the rest of /p/CLAUDE.local.md is not included]`);
  assert.ok(Buffer.byteLength(kept) <= 32 * 1024 && Buffer.byteLength(kept) > 32 * 1024 - 3, String(Buffer.byteLength(kept)));
  assert.match(kept, /^€+$/, 'no broken character at the end');
  // A file that fits is passed as it is.
  assert.deepEqual(cutInstructions('small', 'f'), { text: 'small', cut: false });

  const project = folder({ '.git/HEAD': 'ref: refs/heads/main\n', 'CLAUDE.local.md': `${'a'.repeat(40 * 1024)}TAIL-MARK\n` });
  await withClaudeDir(folder(), async () => {
    const t = sessionIn(project);
    const c = await codexThread(t, ['/ledung-data']);
    const sent: string = c.thread.params.developerInstructions;
    assert.doesNotMatch(sent, /TAIL-MARK/);
    assert.ok(sent.includes(`the rest of ${path.join(project, 'CLAUDE.local.md')} is not included]`));
    await wait(() => t.events().some((e) => e.includes(`${path.join(project, 'CLAUDE.local.md')} (cut at ${INSTRUCTION_MAX_BYTES} bytes)`)));
    c.conn.close();
  });
});

test('a Claude session in a project with only AGENTS.md gets it appended to its system prompt; with a CLAUDE.md nothing changes', async (t0) => {
  const links = fileLinks();
  if (!links) t0.diagnostic('this computer does not allow file links: the linked files were not tried');
  const appendOf = async (files: Record<string, string>) => {
    const t = sessionIn(folder(files), { provider: 'claude', id: 'cl' });
    const options = await t.session.claudeOptions({ onLine: () => {}, onStderr: () => {} });
    return options.systemPrompt as { type: string; preset: string; append?: string };
  };
  const only = await appendOf({ 'AGENTS.md': 'AGENTS-RULE-PEAR\n' });
  assert.equal(only.preset, 'claude_code');
  assert.equal(only.append, "Instructions from this project's AGENTS.md (the project has no CLAUDE.md, so Ledung adds it here):\n\nAGENTS-RULE-PEAR\n\n(end of AGENTS.md)");
  // With a CLAUDE.md (either place Claude Code reads it), the preset as before, with nothing appended.
  assert.deepEqual(await appendOf({ 'AGENTS.md': 'AGENTS-RULE-PEAR\n', 'CLAUDE.md': 'mine\n' }), { type: 'preset', preset: 'claude_code' });
  assert.deepEqual(await appendOf({ 'AGENTS.md': 'AGENTS-RULE-PEAR\n', '.claude/CLAUDE.md': 'mine\n' }), { type: 'preset', preset: 'claude_code' });
  assert.deepEqual(await appendOf({}), { type: 'preset', preset: 'claude_code' }, 'neither file');
  // An AGENTS.md that links out of the project folder is not read (audit L17), as with the start-reading list.
  if (links) {
    const elsewhere = folder({ 'x.md': 'ELSEWHERE\n' });
    const linked = folder();
    fs.symlinkSync(path.join(elsewhere, 'x.md'), path.join(linked, 'AGENTS.md'));
    const t = sessionIn(linked, { provider: 'claude', id: 'cl' });
    assert.equal(((await t.session.claudeOptions({ onLine: () => {}, onStderr: () => {} })).systemPrompt as { append?: string }).append, undefined);
  }
  // A CLAUDE.md that links out of the project is still the project's: Claude Code loads it, so nothing is appended
  // (self-check finding 1). The same folder's AGENTS.md with no CLAUDE.md is appended, the positive branch.
  const shared = folder({ 'rules.md': 'SHARED\n' });
  const withLink = folder({ 'AGENTS.md': 'AGENTS-RULE-PEAR\n' });
  const tl = sessionIn(withLink, { provider: 'claude', id: 'cl' });
  assert.match(((await tl.session.claudeOptions({ onLine: () => {}, onStderr: () => {} })).systemPrompt as { append?: string }).append ?? '', /AGENTS-RULE-PEAR/);
  if (links) {
    fs.symlinkSync(path.join(shared, 'rules.md'), path.join(withLink, 'CLAUDE.md'));
    assert.deepEqual((await tl.session.claudeOptions({ onLine: () => {}, onStderr: () => {} })).systemPrompt, { type: 'preset', preset: 'claude_code' });
  }
  // The cut holds here too.
  assert.match(await claudeAgentsAppend(async (f) => (f === 'AGENTS.md' ? 'b'.repeat(40 * 1024) : null), async () => false) ?? '', /\[… cut by Ledung at 32768 bytes[^\]]*AGENTS\.md is not included\]\n\n\(end of AGENTS\.md\)$/);
});

test('a Codex session gets the start-reading list again in the first prompt after a clear and after a compact, as a Claude session gets it after each', async () => {
  const dir = folder({ 'list.json': JSON.stringify({ version: 1, session: { read: ['process/worker.md'] } }) });
  const sr: StartReading = { file: path.join(dir, 'list.json'), folder: dir, projectFolder: dir, projectConfig: path.join(dir, 'CFG.md'), local: true };
  const workflow: ProjectWorkflow = { rulesFile: () => path.join(dir, 'process/worker.md'), projectConfig: sr.projectConfig, configExists: false, startReading: sr };
  const LIST = /The workflow's start-reading list: read these in full before anything else, in this order\.\n1\. .*worker\.md/;
  const t = sessionIn(dir, { workflow });
  await t.priv.codexStart({});
  // A launch owes it to its first prompt (#469), and only to that one.
  assert.match(await t.priv.promptContext('one'), LIST);
  const plain = await t.priv.promptContext('two');
  assert.doesNotMatch(plain, LIST);
  assert.match(plain, /^Current local time: /, 'the prompt has its usual lines (the probe reads real output)');
  // A clear: the provider's reset. Then a compact: the line Codex writes when it is done, as the provider reads it.
  t.priv.onMessage({ type: 'conversation_reset' });
  assert.match(await t.priv.promptContext('after clear'), LIST);
  assert.doesNotMatch(await t.priv.promptContext('next'), LIST);
  t.priv.onMessage(codexMessage({ method: 'item/completed', params: { item: { type: 'contextCompaction', id: 'c1' } } }, 'ledung'));
  assert.match(await t.priv.promptContext('after compact'), LIST);
  assert.doesNotMatch(await t.priv.promptContext('next'), LIST);

  // A Claude session's own SessionStart hook gives it after a clear or compact, so its prompts don't repeat it.
  const signal = { signal: new AbortController().signal };
  const claudePrompt = async (hookFirst: boolean) => {
    const c = sessionIn(dir, { workflow, provider: 'claude', id: 'cl' });
    const options = await c.session.claudeOptions({ onLine: () => {}, onStderr: () => {} });
    if (hookFirst) await options.hooks!.SessionStart![0]!.hooks[0]!({ hook_event_name: 'SessionStart', source: 'startup' } as never, undefined, signal);
    c.priv.onMessage({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual' }, parent_tool_use_id: null });
    const prompt = options.hooks!.UserPromptSubmit![0]!.hooks[0]!;
    return ((await prompt({ hook_event_name: 'UserPromptSubmit', prompt: 'go' } as never, undefined, signal)) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
  };
  const said = await claudePrompt(true);
  assert.doesNotMatch(said, LIST);
  assert.match(said, /^Current local time: /);
  // The same probe finds the list where the hook owes it (a launch whose SessionStart never reached it): the positive
  // branch (self-check finding 3).
  assert.match(await claudePrompt(false), LIST);
});

test('nothing is written into the project folder or the user\'s Claude Code folder while instructions are gathered for either agent', async () => {
  const project = folder({ '.git/HEAD': 'ref: refs/heads/main\n', 'CLAUDE.md': 'p\n', 'CLAUDE.local.md': 'l\n', 'AGENTS.md': 'a\n' });
  const claudeDir = folder({ 'CLAUDE.md': 'u\n' });
  const before = [tree(project), tree(claudeDir)];
  await withClaudeDir(claudeDir, async () => {
    const t = sessionIn(project);
    const c = await codexThread(t, ['/ledung-data']);
    assert.match(c.thread.params.developerInstructions, /\nl\n/, 'the run read the files (the probe sees real output)');
    await c.clear();
    c.conn.close();
    const cl = sessionIn(project, { provider: 'claude', id: 'cl' });
    await cl.session.claudeOptions({ onLine: () => {}, onStderr: () => {} });
    const agentsOnly = folder({ 'AGENTS.md': 'a\n' });
    const ao = sessionIn(agentsOnly, { provider: 'claude', id: 'ao' });
    const beforeAo = tree(agentsOnly);
    assert.ok(((await ao.session.claudeOptions({ onLine: () => {}, onStderr: () => {} })).systemPrompt as { append?: string }).append);
    assert.deepEqual(tree(agentsOnly), beforeAo);
  });
  assert.deepEqual([tree(project), tree(claudeDir)], before);
});
