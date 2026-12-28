// The Ledung Helper sets up every agent (issue #598): the agents come from one list in the core (shared/agents.ts),
// and the Helper's settings, its setup's accounts step and a project's basics read that list. A stand-in agent, given
// the way a new entry would be, appears in all three with no Helper change; Codex, a real entry, is switched on through
// the person's approval card with before → after, and a project's workers move to it the same way. Claude Code and
// Codex are never started: the local runner's prepare refuses.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { changedSettings, parseConfig, parseProject, type ProjectConfig } from '../src/config.ts';
import { LocalRunner } from '../src/runners/local-runner.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { AGENTS, type AgentDef } from '../src/shared/agents.ts';
import { planSetting, settingRule, settingsList, type SettingsCtx } from '../src/sessions/helper-settings.ts';
import { agentsSetupLine, basicsAgentProblem, basicsLoosening, setupPromptLine } from '../src/sessions/helper.ts';
import { setupView } from '../src/shared/setup.ts';
import { pageStartProvider } from '../src/server/server.ts';
import { settingsOf, toApi } from '../web/src/projects/projectSettings.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const prepare = LocalRunner.prototype.prepare;
LocalRunner.prototype.prepare = async function () { throw new Error('no Claude Code in tests'); };
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-helper-agents-')));
const home = path.join(base, 'home');
process.env.USERPROFILE = home;
process.env.HOME = home;
process.env.LEDUNG_DATA_DIR = path.join(home, 'ledung-data');
fs.mkdirSync(process.env.LEDUNG_DATA_DIR, { recursive: true });
const made: SessionManager[] = [];
after(() => {
  LocalRunner.prototype.prepare = prepare;
  for (const m of made) m.detachAll();
  removeTemp(base);
});

/** A stand-in agent, written as a new entry of the list would be: its own config block, sign-in words and limits. */
const STAND_IN = {
  id: 'otter', name: 'Otter Agent', maker: 'Otter Labs', on: { key: 'otter', field: 'enabled', default: false },
  program: { key: 'otter', field: 'program', value: 'a full path to otter' },
  home: { key: 'otter', field: 'home', value: "a full path to Otter's sign-in folder" },
  signIn: { link: 'accounts', where: 'Settings → Accounts → Otter', how: 'sign in with otter login in a terminal' },
  workers: true, containers: false,
} as const satisfies AgentDef;
const WITH_STAND_IN: readonly AgentDef[] = [...AGENTS, STAND_IN];

let n = 0;
/** A config file of its own, and the few parts of the settings context the agents' settings read. */
function standInCtx(fileConfig: Record<string, unknown>): { ctx: SettingsCtx; file: string } {
  const file = path.join(base, `standin-${n++}.json`);
  fs.writeFileSync(file, `${JSON.stringify(fileConfig, null, 2)}\n`);
  const ctx = {
    config: () => ({ ...parseConfig(JSON.parse(fs.readFileSync(file, 'utf8'))), ...JSON.parse(fs.readFileSync(file, 'utf8')) }),
    configFile: file, reloadConfig: () => {}, agents: WITH_STAND_IN, agentStatus: () => null,
    usageStops: () => [], accountChoices: () => ({ chats: null, newProjects: null }), helperModel: () => 'sonnet', chats: () => ({ model: null }), server: null, relayAddress: () => null,
  } as unknown as SettingsCtx;
  return { ctx, file };
}

test('a stand-in agent added to the list appears in the settings, the setup and the basics without a Helper change', () => {
  const { ctx, file } = standInCtx({ port: 4321, otter: { enabled: false } });
  // Settings: listed with its on/off, program and folder, and where its sign-in is.
  const list = settingsList(ctx);
  assert.match(list, /- Otter Agent \(Otter Labs\), id "otter", off, not in container projects\./);
  assert.match(list, /agent\.otter\.on: off \(give true or false\) · agent\.otter\.program: its default \(give a full path to otter\) · agent\.otter\.home: none/);
  assert.match(list, /a link card to "accounts" \(Settings → Accounts → Otter\): sign in with otter login in a terminal/);
  // Premise: the real ones are listed the same way, Claude Code with no on/off.
  assert.match(list, /- Claude Code \(Anthropic\), id "claude", on \(always: managers run on it\)\. agent\.claude\.program: installed/);
  assert.match(list, /- Codex \(OpenAI\), id "codex", off, not in container projects\. agent\.codex\.on: off/);

  // Switching it on is asked, with the before → after and the risk; switching it off is not.
  const on = planSetting(ctx, 'agent.otter.on', true);
  assert.deepEqual(on.opens, ['Otter Agent off → on']);
  assert.match(settingRule(on)!, /opens up: Otter Agent off → on\. Risk: Managers can then start Otter Agent sessions: Otter Labs's program runs on this computer/);
  on.apply();
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(written.otter, { enabled: true }, 'its own block, written by the config writer');
  assert.equal(written.port, 4321, 'the rest of the file as it was');
  assert.equal(settingRule(planSetting(ctx, 'agent.otter.on', false)), null, 'off loosens nothing: runs at once');
  // Its program and folder: any change asked.
  assert.match(settingRule(planSetting(ctx, 'agent.otter.program', '/opt/otter/bin/otter'))!, /Otter Agent's program its default → \/opt\/otter\/bin\/otter\. Risk: Otter Agent's sessions then run that program/);
  assert.match(settingRule(planSetting(ctx, 'agent.otter.home', '/home/me/.otter'))!, /Otter Agent's sign-in folder none → \/home\/me\/\.otter/);

  // Setup: the accounts step names it with its own sign-in words, once it is switched on.
  const line = agentsSetupLine([AGENTS[0], STAND_IN], (id) => (id === 'claude' ? "this computer's own login" : null));
  assert.match(line, /^Claude Code \(now: this computer's own login; .*\); Otter Agent \(now: nothing known; sign in with otter login in a terminal\)$/);
  const view = setupView({ phase: 'helper', marks: { name: 'done' }, project: null }, { named: true, project: false, workflow: false, shortcuts: false, checkin: false });
  assert.equal(view.current, 'accounts');
  assert.match(setupPromptLine(view, line), /step id "accounts".*Agents switched on: Claude Code .*Otter Agent/);

  // Basics: one switched on that runs workers is accepted; off, unknown or in a container project is refused.
  const local = parseProject({ name: 'shop', runner: 'local', path: base });
  const docker = parseProject({ name: 'box', runner: 'docker', container: 'c', pathInContainer: '/w' });
  const patch = { project: 'shop', agent: 'otter' };
  assert.equal(basicsAgentProblem(patch, local, [AGENTS[0], STAND_IN], WITH_STAND_IN), null);
  assert.match(basicsAgentProblem(patch, local, [AGENTS[0]], WITH_STAND_IN)!, /Otter Agent is switched off in Ledung: switch it on first \(change_ledung_setting agent\.otter\.on true/);
  assert.match(basicsAgentProblem(patch, docker, [AGENTS[0], STAND_IN], WITH_STAND_IN)!, /Otter Agent doesn't run in a container project yet\. Agents that do: claude \(Claude Code\)/);
  assert.match(basicsAgentProblem({ project: 'shop', agent: 'nope' }, local, [AGENTS[0], STAND_IN], WITH_STAND_IN)!, /There is no agent "nope"\. Agents switched on that can run its workers: claude \(Claude Code\), otter \(Otter Agent\)/);
  // Moving its workers to it is asked like another account, by the agents' names.
  assert.deepEqual(basicsLoosening(local, { ...local, agent: 'otter' } as ProjectConfig, WITH_STAND_IN), ["its workers' agent Claude Code → Otter Agent"]);
  assert.deepEqual(basicsLoosening(local, { ...local, model: 'opus' } as ProjectConfig, WITH_STAND_IN), [], 'premise: a model alone is not asked');
});

test("Claude Code can't be switched off; Codex's block goes one setting at a time; a bad value is refused by the config's own check", () => {
  const { ctx } = standInCtx({ port: 4321 });
  assert.throws(() => planSetting(ctx, 'agent.claude.on', false), /Claude Code is always on: Ledung's managers run on it/);
  assert.throws(() => planSetting(ctx, 'codex', { enabled: true }), /Codex's settings go one at a time: agent\.codex\.on, agent\.codex\.program, agent\.codex\.home/);
  assert.throws(() => planSetting(ctx, 'agent.codex.program', 'codex'), /That value can't be used: .*codex\.program is a full path to Codex/);
  assert.throws(() => planSetting(ctx, 'agent.codex.on', 'yes'), /Give true or false/);
  assert.throws(() => planSetting(ctx, 'agent.nobody.on', true), /There is no agent "nobody"/);
  // The old id still works, as Claude Code's program, and is asked.
  assert.match(settingRule(planSetting(ctx, 'claudeExecutable', 'bundled'))!, /Claude Code's program installed → bundled/);
});

type Hook = (input: unknown, id: string) => Promise<{ hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }>;
type Tool = { handler(a: unknown): Promise<{ content: { text: string }[]; isError?: boolean }> };
type Opts = { hooks?: { PreToolUse?: { hooks: Hook[] }[] }; mcpServers?: Record<string, { instance: { _registeredTools: Record<string, Tool> } }> };

/** A Ledung with a config file the helper writes, as main.ts sets it up (helper-settings.test.ts). */
async function ledung() {
  const root = path.join(base, `l${n++}`);
  const shop = path.join(root, 'roots', 'shop');
  fs.mkdirSync(shop, { recursive: true });
  const file = path.join(root, 'config.json');
  fs.writeFileSync(file, `${JSON.stringify({ port: 4321, browseRoots: [path.join(root, 'roots')] }, null, 2)}\n`);
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(parseConfig(JSON.parse(fs.readFileSync(file, 'utf8'))), store, () => {}));
  made.push(manager);
  manager.setConfigWriter({ file, reload: () => {
    const next = parseConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
    manager.applyConfig({ ...next, userName: manager.currentConfig.userName }, changedSettings(manager.currentConfig, next));
  } });
  manager.addProject(parseProject({ name: 'shop', runner: 'local', path: shop }));
  await manager.openHelper().catch(() => {});
  const id = manager.helperInfo().sessionId!;
  const live = (manager as unknown as { live: Map<string, { claudeOptions(h: object): Promise<Opts> }> }).live.get(id)!;
  const options = () => live.claudeOptions({ onLine: () => {}, onStderr: () => {} });
  const run = async (tool: string, input: Record<string, unknown>) => {
    const r = await (await options()).mcpServers!.ledung!.instance._registeredTools[tool]!.handler(input);
    return { text: r.content[0]!.text, error: r.isError === true };
  };
  const hook = async (tool: string, input: Record<string, unknown>) => {
    const out = await (await options()).hooks!.PreToolUse![0]!.hooks[0]!({ tool_name: `mcp__ledung__${tool}`, tool_input: input }, 'tu');
    return { decision: out.hookSpecificOutput?.permissionDecision ?? null, reason: out.hookSpecificOutput?.permissionDecisionReason ?? '' };
  };
  const mgmt = (manager as unknown as { management: { noteApprovedLedungSetting(id: string, raw: unknown, shown: string): void; noteApprovedBasics(id: string, raw: unknown, shown: string): void } }).management;
  /** As if the person pressed Allow on the card that showed this rule. */
  const allow = (tool: string, input: Record<string, unknown>, rule: string) => (tool === 'set_project_basics' ? mgmt.noteApprovedBasics : mgmt.noteApprovedLedungSetting).call(mgmt, id, input, rule.replace(/^Sensitive: /, ''));
  return { manager, file, run, hook, allow };
}

test('Codex is switched on only through the approval card, then a project moves its workers to it the same way', async () => {
  const { manager, file, run, hook, allow } = await ledung();
  const listed = (await run('ledung_settings', {})).text;
  assert.match(listed, /- Codex \(OpenAI\), id "codex", off.*Now: no Codex account added yet\./);
  assert.match(listed, /- Claude Code \(Anthropic\).*Now: this computer's own login\./);

  // While Codex is off, a project's workers can't move to it.
  const early = await hook('set_project_basics', { project: 'shop', agent: 'codex' });
  assert.equal(early.decision, 'deny');
  assert.match(early.reason, /Codex is switched off in Ledung: switch it on first/);

  const on = { setting: 'agent.codex.on', value: true };
  const asked = await hook('change_ledung_setting', on);
  assert.equal(asked.decision, 'ask');
  assert.match(asked.reason, /opens up: Codex off → on\. Risk: Managers can then start Codex sessions: OpenAI's program runs on this computer/);
  assert.equal((await run('change_ledung_setting', on)).error, true, 'never without the person');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).codex, undefined);
  allow('change_ledung_setting', on, asked.reason);
  const done = await run('change_ledung_setting', on);
  assert.equal(done.error, false, done.text);
  assert.match(done.text, /Saved Codex on or off in the config file, and it applies now/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).codex, { enabled: true });
  assert.equal(manager.currentConfig.codex.enabled, true, 'the running Ledung has it at once');
  assert.deepEqual(manager.helperInfo().agents?.map((a) => a.id), ['claude', 'codex'], "the setup's cards see it");

  // Its folder is asked too; switching it off is not.
  const folder = await hook('change_ledung_setting', { setting: 'agent.codex.home', value: path.join(base, 'codex-home') });
  assert.equal(folder.decision, 'ask');
  assert.match(folder.reason, /Codex's sign-in folder none → .*codex-home\. Risk: Codex's sessions then sign in with that folder/);

  // Naming Claude Code, the default, changes nothing and asks nothing.
  assert.equal((await hook('set_project_basics', { project: 'shop', agent: 'claude' })).decision, 'allow');
  assert.match((await run('set_project_basics', { project: 'shop', agent: 'claude' })).text, /^Nothing to change/);
  // The project's workers: asked like another account, then saved and shown.
  const basics = { project: 'shop', agent: 'codex' };
  const move = await hook('set_project_basics', basics);
  assert.equal(move.decision, 'ask');
  assert.match(move.reason, /a change to "shop" that lets more through without you: its workers' agent Claude Code → Codex/);
  assert.equal((await run('set_project_basics', basics)).error, true, 'not without the person');
  allow('set_project_basics', basics, move.reason);
  const saved = await run('set_project_basics', basics);
  assert.match(saved.text, /^Saved agent for "shop"\. New workers its manager starts run on Codex; sessions already started, resumed ones too, keep their agent\.$/);
  const shop = manager.projects().find((p) => p.name === 'shop')!;
  assert.equal(shop.agent, 'codex');
  assert.match((await run('list_projects', {})).text, /"shop".*workers run on Codex/);

  // A worker started without an agent runs on it; a manager and one asked for Claude Code don't.
  const worker = await manager.start('shop', undefined, {}).catch((e: Error) => e);
  assert.ok(!(worker instanceof Error), String(worker));
  assert.equal(worker.provider, 'codex');
  const claude = await manager.start('shop', undefined, { provider: 'claude' });
  assert.equal(claude.provider, 'claude');
  const lead = await manager.start('shop', undefined, { role: 'manager' });
  assert.equal(lead.provider, 'claude');
  // The page's own New session names Claude Code, so the project's default never takes it over (test review 1a).
  assert.equal(pageStartProvider({ project: 'shop', role: 'session' }), 'claude');
  assert.equal(pageStartProvider({ project: 'shop', role: 'session', provider: 'codex' }), 'codex', 'premise: its Codex choice stays');
  const fromPage = await manager.start('shop', undefined, { provider: pageStartProvider({ project: 'shop', role: 'session' }) });
  assert.equal(fromPage.provider, 'claude');
  // A workflow block's session keeps Claude Code until #600 (test review 1c).
  const block = await manager.start('shop', undefined, { runBlock: { run: 'run-1', block: 'build' } });
  assert.equal(block.provider, 'claude');
  // Saving the project form in the page keeps the project's agent (test review 1b).
  const sent = toApi(settingsOf(manager.projects().find((p) => p.name === 'shop')!), manager.projects().find((p) => p.name === 'shop')!) as { agent?: string };
  assert.equal(sent.agent, 'codex');
  assert.equal((toApi(settingsOf({ ...shop, agent: null }), { ...shop, agent: null }) as { agent?: string }).agent, undefined, 'premise: none when it has none');
  // A Claude-only option on a worker the project made Codex says why it is a Codex session (code review minor 2).
  await assert.rejects(manager.start('shop', undefined, { permissionMode: 'auto' }), /A Codex session has no permission modes.*\(The project "shop" runs its workers on Codex; give provider "claude" for a Claude Code session\.\)/);
  await assert.rejects(manager.start('shop', undefined, { permissionMode: 'auto', provider: 'codex' }), (e: Error) => /no permission modes/.test(e.message) && !/runs its workers/.test(e.message), 'premise: an explicit Codex is not explained');

  // Switching Codex off again runs at once, and names the project whose workers ran on it.
  const off = await hook('change_ledung_setting', { setting: 'agent.codex.on', value: false });
  assert.equal(off.decision, 'allow', off.reason);
  const offDone = await run('change_ledung_setting', { setting: 'agent.codex.on', value: false });
  assert.equal(offDone.error, false, offDone.text);
  // The reply names the project whose workers ran on it, so the Helper can tell the person (code review 1).
  assert.match(offDone.text, /^Saved Codex on or off in the config file, and it applies now\. "shop" runs its workers on Codex: new workers there can't start until it is on again/);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).codex.enabled, false);
});
