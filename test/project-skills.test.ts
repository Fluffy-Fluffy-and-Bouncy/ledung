// A project's skills for both agents (issue #610, the skills bullets folded in from #607): each agent uses its own, a
// session on the other agent gets copies of what it lacks at its start, from a folder Ledung owns outside its data
// folder, with nothing denied in them and nothing written into the repository, ~/.claude or ~/.codex.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import { parseConfig } from '../src/config.ts';
import { codexProvider, type CodexConnection, type CodexExtra } from '../src/providers/codex.ts';
import type { AgentStart } from '../src/providers/provider.ts';
import { Management } from '../src/sessions/management.ts';
import { Session } from '../src/sessions/session.ts';
import {
  copySkills, PROJECT_SKILLS_PLUGIN, projectSkills, sessionSkillSource, skillCopyDir, skillSourceSummary, skillsToDeliver, type ProjectSkillSource,
} from '../src/sessions/project-skills.ts';
import { userDataDir } from '../src/platform/paths.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { emptySettings, settingsOf, toApi } from '../web/src/projects/projectSettings.ts';
import { SUGGESTIONS } from '../src/shared/sensitive-suggestions.ts';
import type { ProjectInfo } from '../src/shared/protocol.ts';
import { removeTemp } from './temp.ts';
import { WAIT_MS } from './limits.ts';

const temps: string[] = [];
after(() => temps.forEach(removeTemp));

/** A folder with these files (path → text), its real path. */
function folder(files: Record<string, string>): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-skills-')));
  temps.push(dir);
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  return dir;
}

/** The sensitive list's suggested pattern for .env files (sensitive-suggestions.ts), as a project that took it has it. */
const ENV_FILES = SUGGESTIONS.find((x) => x.name === '.env files')!.pattern;

const skill = (name: string, what: string) => `---\nname: ${name}\ndescription: ${what}\n---\n${what}\n`;

/** Every file under `dir` with its text, for "nothing changed" checks; {} when it does not exist. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out[path.relative(dir, full)] = e.isSymbolicLink() ? `-> ${fs.readlinkSync(full)}` : fs.readFileSync(full, 'utf8');
    }
  };
  walk(dir);
  return out;
}

// ---------------------------------------------------------------- what each agent finds and gets

test("each agent's skills are found in its own folders, and a session gets the other agent's it lacks, as the setting says", async () => {
  const root = folder({
    '.claude/skills/review/SKILL.md': skill('review', 'Reviews.'),
    '.claude/skills/shared/SKILL.md': skill('shared', 'Claude copy.'),
    '.agents/skills/deploy/SKILL.md': skill('deploy', 'Deploys.'),
    '.codex/skills/Shared/SKILL.md': skill('Shared', 'Codex copy, another case.'),
    '.codex/skills/deploy/SKILL.md': skill('deploy', 'A second deploy: the first folder wins.'),
    '.claude/skills/no-skill-md/notes.md': 'not a skill',
    '.claude/skills/.hidden/SKILL.md': skill('hidden', 'Not a skill name.'),
  });
  const found = await projectSkills(root);
  assert.deepEqual(found.claude.map((s) => s.name), ['review', 'shared']);
  assert.deepEqual(found.codex.map((s) => [s.name, s.from]), [['deploy', '.agents/skills'], ['Shared', '.codex/skills']]);

  const names = (agent: 'claude' | 'codex', source?: ProjectSkillSource) => skillsToDeliver(agent, found, source).map((s) => s.name);
  // Auto: each uses its own, and gets the other's it lacks by name (compared without case).
  assert.deepEqual(names('codex'), ['review']);
  assert.deepEqual(names('claude'), ['deploy']);
  // One source by the setting: delivered to the other agent only.
  assert.deepEqual(names('codex', 'claude'), ['review']);
  assert.deepEqual(names('claude', 'claude'), []);
  assert.deepEqual(names('claude', 'codex'), ['deploy']);
  assert.deepEqual(names('codex', 'codex'), []);
  // Off: nothing.
  assert.deepEqual([...names('codex', 'off'), ...names('claude', 'off')], []);
});

test("the project's settings say where its skills are, which is the source and what each agent gets", async () => {
  const onlyClaude = await projectSkills(folder({ '.claude/skills/review/SKILL.md': skill('review', 'Reviews.') }));
  assert.match(skillSourceSummary(onlyClaude), /^Claude's \(1 in \.claude\/skills: review\) are the source\. Codex sessions get copies of review at their start\.$/);
  const onlyCodex = await projectSkills(folder({ '.agents/skills/deploy/SKILL.md': skill('deploy', 'Deploys.') }));
  assert.match(skillSourceSummary(onlyCodex), /^Codex's \(1 in \.agents\/skills: deploy\) are the source\. Claude sessions get copies of deploy/);
  const both = await projectSkills(folder({ '.claude/skills/a/SKILL.md': skill('a', 'A.'), '.codex/skills/b/SKILL.md': skill('b', 'B.') }));
  assert.match(skillSourceSummary(both), /^Both: .*Each agent uses its own; Codex sessions get copies of a at their start; Claude sessions get copies of b at their start \(names it lacks\)\.$/);
  assert.match(skillSourceSummary(both, 'claude'), /^Claude's skills are the source, by this project's setting: .*Codex sessions get copies of a at their start\.$/);
  assert.match(skillSourceSummary(both, 'off'), /^Off: no skills are copied between agents/);
  assert.match(skillSourceSummary(await projectSkills(folder({}))), /^No project skills found/);
  // A locked project gets none, whatever is chosen, and the page says so (self-check round 2, finding 2).
  for (const source of ['auto', 'claude', 'codex'] as const) assert.match(skillSourceSummary(both, source, true), /^This project is locked, so no skills are copied between agents/);
});

test('copies are made for a project on this computer, as its setting says; never for chats, the Ledung Helper, a container project or a locked one', () => {
  const plain = { chats: false, helper: false, runner: 'local' as const, locked: false };
  // The positive branch: a plain project's sessions get the setting, auto when none is set.
  assert.equal(sessionSkillSource(plain), 'auto');
  assert.equal(sessionSkillSource({ ...plain, setting: 'claude' }), 'claude');
  assert.equal(sessionSkillSource({ ...plain, chats: true }), null);
  assert.equal(sessionSkillSource({ ...plain, helper: true }), null);
  assert.equal(sessionSkillSource({ ...plain, runner: 'docker', setting: 'claude' }), null);
  // A locked project's copies would be readable outside its walls, by other projects' sessions.
  assert.equal(sessionSkillSource({ ...plain, locked: true, setting: 'claude' }), null);
});

// ---------------------------------------------------------------- the copies

test('a copy holds no link and no file the session is refused; a plain file is copied; each start rebuilds it', async (t) => {
  const outside = folder({ 'secret.txt': 'OUTSIDE-SECRET' });
  const denied = folder({ 'token': 'DENIED-TOKEN' });
  const root = folder({
    '.claude/skills/review/SKILL.md': skill('review', 'Reviews.'),
    '.claude/skills/review/scripts/run.sh': 'echo PLAIN\n',
    '.claude/skills/review/.env': 'API_KEY=1',
    '.claude/skills/review/ledung-secrets.txt': 'LOCKED-VALUE',
    '.claude/skills/review/private/notes.md': 'SENSITIVE-NOTES',
  });
  try {
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, '.claude/skills/review/linked.txt'));
    fs.symlinkSync(path.join(denied, 'token'), path.join(root, '.claude/skills/review/token'));
  } catch (e) {
    // A Windows account without the right to make file links (as #699): the links are this test's subject, so it is
    // skipped there, saying why; it runs wherever links can be made (CI, macOS, Linux).
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') throw e;
    t.skip('this machine does not allow file links (EPERM), so the copy of a skill with links in it was not tested');
    return;
  }
  const found = await projectSkills(root);
  const dest = path.join(folder({}), 'copy');
  const copy = await copySkills('codex', found.claude, dest, { denied: [denied], pathPatterns: [ENV_FILES, 'review[\\\\/]private'] });
  assert.equal(copy.folder, dest);
  assert.deepEqual(copy.skills, ['review']);
  // The positive branch: the skill and its plain file are there, as written.
  assert.equal(fs.readFileSync(path.join(dest, 'review', 'SKILL.md'), 'utf8'), skill('review', 'Reviews.'));
  assert.equal(fs.readFileSync(path.join(dest, 'review', 'scripts', 'run.sh'), 'utf8'), 'echo PLAIN\n');
  // And nothing refused: no link (to a denied file or anywhere), no secret-named file, nothing on the sensitive list.
  const copied = Object.keys(snapshot(dest)).sort();
  assert.deepEqual(copied, [path.join('review', 'SKILL.md'), path.join('review', 'scripts', 'run.sh')]);
  assert.doesNotMatch(JSON.stringify(snapshot(dest)), /LOCKED-VALUE|OUTSIDE-SECRET|DENIED-TOKEN|API_KEY|SENSITIVE-NOTES/);
  assert.deepEqual(copy.left.map((l) => [l.file, l.why]).sort(), [
    ['.claude/skills/review/.env', "it is on the project's sensitive list"],
    ['.claude/skills/review/ledung-secrets.txt', 'it is named like a secret'],
    ['.claude/skills/review/linked.txt', 'it is a link'],
    ['.claude/skills/review/private', "it is on the project's sensitive list"],
    ['.claude/skills/review/token', 'it is a link'],
  ]);
  // A file on the deny list itself (not a link to it) is kept out too.
  const inDenied = path.join(denied, 'skills');
  fs.mkdirSync(path.join(inDenied, 'x'), { recursive: true });
  fs.writeFileSync(path.join(inDenied, 'x', 'SKILL.md'), skill('x', 'X.'));
  const refusedCopy = await copySkills('codex', [{ name: 'x', dir: path.join(inDenied, 'x'), from: 'skills' }], dest, { denied: [denied], pathPatterns: [] });
  assert.equal(refusedCopy.folder, null, 'a skill on the deny list is not delivered');
  assert.deepEqual(refusedCopy.left, [{ file: 'skills/x', why: "it is on the session's deny list" }]);
  // Rebuilt: a start with nothing to deliver leaves no copy from the one before.
  await copySkills('codex', found.claude, dest, { denied: [], pathPatterns: [] });
  assert.ok(fs.existsSync(dest));
  await copySkills('codex', [], dest, { denied: [], pathPatterns: [] });
  assert.equal(fs.existsSync(dest), false);
});

test("Claude Code's copy is a plugin of its own: plugin.json, and the skills under skills/", async () => {
  const root = folder({ '.agents/skills/deploy/SKILL.md': skill('deploy', 'Deploys.') });
  const dest = path.join(folder({}), 'copy');
  const copy = await copySkills('claude', (await projectSkills(root)).codex, dest, { denied: [], pathPatterns: [] });
  assert.equal(copy.folder, dest);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dest, '.claude-plugin', 'plugin.json'), 'utf8')).name, PROJECT_SKILLS_PLUGIN);
  assert.equal(fs.readFileSync(path.join(dest, 'skills', 'deploy', 'SKILL.md'), 'utf8'), skill('deploy', 'Deploys.'));
});

test("the copies go in Ledung's runtime folder, outside its data folder, one folder per session", () => {
  const data = userDataDir();
  const dir = skillCopyDir(data, 'abc/../x');
  const rel = path.relative(data, dir);
  assert.ok(rel.startsWith('..') || path.isAbsolute(rel), `outside the data folder: ${dir}`);
  assert.equal(path.basename(dir), 'abc____x', 'a session id never leaves the folder');
  assert.equal(path.dirname(dir), path.dirname(skillCopyDir(data, 'other')));
});

// ---------------------------------------------------------------- sessions

function fakeHost() {
  const host: any = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => true, stop: () => {} });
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

let nextId = 0;

/** A session in `cwd` on `provider`, with the project's skill setting (undefined: none given, as for chats). */
function sessionIn(cwd: string, provider: 'codex' | 'claude', projectSkills: ProjectSkillSource | null | undefined, sensitivePaths: string[] = []) {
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
  const id = `ps-${nextId++}`;
  // Its copies go when the file ends, with the other scratch folders (self-check finding 6).
  temps.push(skillCopyDir(userDataDir(), id));
  const info = store.createSession({ id, project: 'p', runner: 'local', title: 't', parentId: null, permissionMode: 'default', provider });
  const session = new Session({
    info, store, publish: () => {}, userName: 'Martin', management, projectSkills,
    sensitive: { commandPatterns: [], pathPatterns: sensitivePaths, mcpTools: [] },
    runner: { kind: 'local', cwd, currentBranch: async () => null, launchSpec: () => ({}) } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
    codex: { settings: () => ({ enabled: true }) as never, lockedFolders: () => [] },
  });
  const priv = session as unknown as {
    codexStart(h: unknown): Promise<{ start: AgentStart; extra: CodexExtra }>;
    claudeStart(h: unknown): Promise<{ start: AgentStart; extra: { options: { plugins?: { type: string; path: string }[] } } }>;
  };
  const events = () => store.listMessages(id, { limit: 100 }).filter((m) => m.kind === 'event').map((m) => String(m.data.text)).join('\n');
  return { id, session, priv, events };
}

/** The Codex session's connection on a fake host, up to its thread: what it sent Codex before the thread, in order. */
async function codexOpened(t: ReturnType<typeof sessionIn>) {
  const { start, extra } = await t.priv.codexStart({});
  extra.denied = ['/ledung-data'];
  const fake = fakeHost();
  const conn: CodexConnection = await codexProvider.start({ ...start, launch: () => fake.host as never }, { ...extra, platform: 'darwin' });
  const init = await fake.nextSent((m) => m.method === 'initialize');
  fake.codexSays({ id: init.id, result: {} });
  const roots = extra.skillRoots?.length ? await fake.nextSent((m) => m.method === 'skills/extraRoots/set') : null;
  if (roots) fake.codexSays({ id: roots.id, result: {} });
  const thread = await fake.nextSent((m) => m.method === 'thread/start');
  fake.codexSays({ id: thread.id, result: { thread: { id: 'th-1', cwd: start.cwd }, model: 'gpt-6-luna', cwd: start.cwd, approvalsReviewer: 'user' } });
  await conn.ready;
  return { conn, extra, roots, order: fake.sent.map((m) => m.method).filter(Boolean) };
}

test('a Codex session gets a copy of the Claude skill its project has, through skills/extraRoots/set before its thread; the transcript says which', async () => {
  const project = folder({ '.claude/skills/review/SKILL.md': skill('review', 'Reviews PINEAPPLE.'), 'src/app.ts': 'x' });
  const t = sessionIn(project, 'codex', 'auto');
  const c = await codexOpened(t);
  assert.ok(c.roots, 'the extra skill folder is given');
  const [root] = c.roots.params.extraRoots;
  assert.equal(root, skillCopyDir(userDataDir(), t.id));
  assert.equal(fs.readFileSync(path.join(root, 'review', 'SKILL.md'), 'utf8'), skill('review', 'Reviews PINEAPPLE.'));
  assert.ok(c.order.indexOf('skills/extraRoots/set') < c.order.indexOf('thread/start'), `before the thread: ${c.order.join(', ')}`);
  assert.match(t.events(), /Skills from this project's Claude skills, copied for this Codex session at its start: review\. Edit them where they are \(\.claude\/skills\)/);
  c.conn.close();
});

test('a Codex session gets no copies when the project has none to give, has its own of that name, or its setting says off or Codex', async () => {
  const cases: [Record<string, string>, ProjectSkillSource | null][] = [
    [{ 'README.md': 'x' }, 'auto'],
    [{ '.claude/skills/review/SKILL.md': skill('review', 'Claude.'), '.agents/skills/review/SKILL.md': skill('review', 'Codex.') }, 'auto'],
    [{ '.claude/skills/review/SKILL.md': skill('review', 'Claude.') }, 'off'],
    [{ '.claude/skills/review/SKILL.md': skill('review', 'Claude.') }, 'codex'],
    // Chats and the Ledung Helper: no setting is given.
    [{ '.claude/skills/review/SKILL.md': skill('review', 'Claude.') }, null],
  ];
  for (const [files, source] of cases) {
    const t = sessionIn(folder(files), 'codex', source);
    const c = await codexOpened(t);
    assert.equal(c.roots, null, `${JSON.stringify(Object.keys(files))} ${source}: no extra skill folder`);
    assert.equal(c.extra.skillRoots, undefined);
    assert.doesNotMatch(t.events(), /Skills from this project/);
    c.conn.close();
  }
});

test('a start that copies nothing removes a copy left from an earlier one: a project locked since keeps none outside its walls', async () => {
  const project = folder({ '.claude/skills/review/SKILL.md': skill('review', 'Reviews.'), '.agents/skills/deploy/SKILL.md': skill('deploy', 'Deploys.') });
  for (const provider of ['codex', 'claude'] as const) {
    // Locked since its last start: the manager gives no setting (sessionSkillSource), and the old copy is there.
    const t = sessionIn(project, provider, null);
    const old = skillCopyDir(userDataDir(), t.id);
    fs.mkdirSync(path.join(old, 'review'), { recursive: true });
    fs.writeFileSync(path.join(old, 'review', 'SKILL.md'), skill('review', 'Copied before the lock.'));
    if (provider === 'codex') (await codexOpened(t)).conn.close();
    else await t.priv.claudeStart({});
    assert.equal(fs.existsSync(old), false, `${provider}: the old copy is gone`);
  }
});

test('a Claude session gets a copy of the Codex skill its project has, as a plugin of its own; with the setting off it gets none', async () => {
  const project = folder({ '.agents/skills/deploy/SKILL.md': skill('deploy', 'Deploys MANGO.') });
  const t = sessionIn(project, 'claude', 'auto');
  const { extra } = await t.priv.claudeStart({});
  const dir = skillCopyDir(userDataDir(), t.id);
  assert.deepEqual(extra.options.plugins?.filter((p) => p.path === dir), [{ type: 'local', path: dir }]);
  assert.equal(fs.readFileSync(path.join(dir, 'skills', 'deploy', 'SKILL.md'), 'utf8'), skill('deploy', 'Deploys MANGO.'));
  assert.match(t.events(), /Skills from this project's Codex skills, copied for this Claude session at its start: project-skills:deploy\./);

  const off = sessionIn(project, 'claude', 'off');
  const offStart = await off.priv.claudeStart({});
  assert.equal(offStart.extra.options.plugins?.some((p) => p.path.includes(off.id)) ?? false, false);
  assert.equal(fs.existsSync(skillCopyDir(userDataDir(), off.id)), false);
});

test("delivery writes nothing into the repository, Claude Code's folder or Codex's: only into Ledung's own copy", async () => {
  const project = folder({ '.claude/skills/review/SKILL.md': skill('review', 'Reviews.'), '.agents/skills/deploy/SKILL.md': skill('deploy', 'Deploys.') });
  const claudeHome = folder({ 'settings.json': '{}' });
  const codexHome = folder({ 'config.toml': '# the person\'s own\n' });
  const before = [snapshot(project), snapshot(claudeHome), snapshot(codexHome)];
  const was = { claude: process.env.CLAUDE_CONFIG_DIR, codex: process.env.CODEX_HOME };
  process.env.CLAUDE_CONFIG_DIR = claudeHome;
  process.env.CODEX_HOME = codexHome;
  try {
    const codex = sessionIn(project, 'codex', 'auto');
    const c = await codexOpened(codex);
    c.conn.close();
    const claude = sessionIn(project, 'claude', 'auto');
    await claude.priv.claudeStart({});
    // The positive branch: both were delivered, so the check below is not of a start that did nothing.
    assert.ok(fs.existsSync(path.join(skillCopyDir(userDataDir(), codex.id), 'review', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(skillCopyDir(userDataDir(), claude.id), 'skills', 'deploy', 'SKILL.md')));
  } finally {
    for (const [k, v] of [['CLAUDE_CONFIG_DIR', was.claude], ['CODEX_HOME', was.codex]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  assert.deepEqual([snapshot(project), snapshot(claudeHome), snapshot(codexHome)], before);
});

test("Codex refusing the copied skills doesn't stop the session: the transcript says so", async () => {
  const project = folder({ '.claude/skills/review/SKILL.md': skill('review', 'Reviews.') });
  const t = sessionIn(project, 'codex', 'auto');
  const { start, extra } = await t.priv.codexStart({});
  const fake = fakeHost();
  const conn: CodexConnection = await codexProvider.start({ ...start, launch: () => fake.host as never }, { ...extra, denied: ['/ledung-data'], platform: 'darwin' });
  fake.codexSays({ id: (await fake.nextSent((m) => m.method === 'initialize')).id, result: {} });
  fake.codexSays({ id: (await fake.nextSent((m) => m.method === 'skills/extraRoots/set')).id, error: { code: -32601, message: 'unknown method' } });
  const thread = await fake.nextSent((m) => m.method === 'thread/start');
  fake.codexSays({ id: thread.id, result: { thread: { id: 'th-1', cwd: project }, model: 'gpt-6-luna', cwd: project, approvalsReviewer: 'user' } });
  await conn.ready;
  assert.match(t.events(), /Codex did not take the copied skills \(unknown method\), so this session runs without them\./);
  conn.close();
});

// ---------------------------------------------------------------- the setting

test("the project's skill source is a setting of a project on this computer: auto by default, kept as the page saves it", () => {
  const config = (extra: Record<string, unknown>) => parseConfig({ projects: [{ name: 'p', runner: 'local', path: '/tmp/p', ...extra }] });
  assert.equal((config({}).projects[0] as { skillSource?: string }).skillSource, undefined);
  assert.equal((config({ skillSource: 'codex' }).projects[0] as { skillSource?: string }).skillSource, 'codex');
  assert.throws(() => config({ skillSource: 'both' }));
  // The page: auto is the empty choice, left out of what it saves; any other goes as it is and comes back.
  assert.equal('skillSource' in toApi(emptySettings('p'), null), false);
  const saved = toApi({ ...emptySettings('p'), skillSource: 'off' }, null);
  assert.equal(saved.skillSource, 'off');
  assert.equal(settingsOf({ ...settingsInfo(), skillSource: 'off' }).skillSource, 'off');
  assert.equal(settingsOf({ ...settingsInfo(), skillSource: null }).skillSource, '');
});

/** A project as the page gets it, with only what settingsOf reads. */
function settingsInfo(): ProjectInfo {
  return {
    name: 'p', runner: 'local', where: '/tmp/p', account: null, model: null, managerModel: null, permissionMode: null, managerGrant: null, projectToolsUnasked: false,
    sensitive: { commandPatterns: [], pathPatterns: [], mcpTools: [] }, devShipCommand: null, tickets: null, questionTiers: [], extraFolders: [],
    workflow: null, profiles: { manager: null, session: null }, skills: {}, lockdown: { level: 'off', board: false, remoteControl: false }, flowChecks: {},
  } as unknown as ProjectInfo;
}
