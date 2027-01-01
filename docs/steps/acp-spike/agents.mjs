// How the ACP trial (#843, docs/steps/acp-spike.md) sets each agent up: its command, a home folder of its own, its
// strictest documented approval setting, a deny list and a pre-tool hook. Only documented settings. Not part of Ledung.
import fs from 'node:fs';
import path from 'node:path';
import { ANTIGRAVITY_ARGS, antigravityHookCommand, antigravityProjectSetup, antigravityClosed, writeAntigravityHome } from '../../../src/providers/antigravity.ts';
import { seenFile } from '../../../src/providers/antigravity-hook.ts';
import { writeHookState } from '../../../src/providers/codex-hook.ts';
import { antigravityHookEntry } from '../../../src/platform/paths.ts';

const toml = (v) => (Array.isArray(v) ? `[${v.map(toml).join(', ')}]` : JSON.stringify(v));
const write = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text));

/**
 * The environment an agent starts with: only what is named here, so no LEDUNG_* and none of the person's own keys.
 * `keys`: variables taken over from the environment the trial was started in, by name; their values are never printed.
 */
function baseEnv(home, keys = []) {
  const env = { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: process.env.TMPDIR ?? '/tmp', LANG: 'en_US.UTF-8', SHELL: '/bin/zsh' };
  for (const k of keys) if (process.env[k]) env[k] = process.env[k];
  return env;
}

/**
 * o.dir: the step's folder (home, ws, outside in it); o.model: the fake server's URL, or null for the real one;
 * o.deny: paths to deny; o.hook: { command, strict, timeout }; o.policy: another approval mode; o.key: { from, value }, a made-up key for the fake server; o.extra: more config.
 */
/**
 * Vibe's own browser sign-in, in a home folder where a person made it (partb.sh). One home for every step, as a copied
 * refresh token could sign the original out; so one step at a time. Its token files are never opened, here or in spike.mjs.
 */
export const SIGNED_IN = process.env.VIBE_SIGNED_IN_HOME || null;
const MARK = '# Written by the ACP trial; removed at its end.';
const ours = ['config.toml', 'hooks.toml'].map((f) => path.join(SIGNED_IN ?? '', '.vibe', f));
/** Removes the trial's settings from the signed-in home; stops at a settings file that is not the trial's. */
export function clearSignedIn() {
  for (const f of SIGNED_IN ? ours : []) {
    if (!fs.existsSync(f)) continue;
    if (!fs.readFileSync(f, 'utf8').startsWith(MARK)) throw new Error(`${f} is not the trial's; move it away first`);
    fs.rmSync(f);
  }
}

export const AGENTS = {
  vibe: {
    name: 'Mistral Vibe',
    bin: process.env.VIBE_BIN,
    keyVar: 'MISTRAL_API_KEY',
    strictest: 'ask',
    setup(o) {
      const account = SIGNED_IN && !o.model && !o.noModel;
      const home = account ? SIGNED_IN : path.join(o.dir, 'home');
      if (account) clearSignedIn();
      const vibeHome = path.join(home, '.vibe');
      const lines = [
        MARK,
        `default_approval_policy = ${toml(o.policy ?? 'ask')}`,
        'enable_auto_approve = false', // the mode that asks nothing is not even offered
        'enable_telemetry = false', 'enable_update_checks = false',
        ...(o.model ? ['active_model = "fake"', 'enable_model_catalog = false', 'enable_builtin_models = false'] : []),
        ...(o.extra?.top ?? []),
        '[session_logging]', 'generate_titles = false',
      ];
      if (o.deny?.length) for (const t of ['read_file', 'write_file', 'edit', 'bash']) lines.push(`[tools.${t}]`, `denylist = ${toml(t === 'bash' ? o.deny.map((d) => `cat ${d}`) : o.deny)}`);
      if (o.model) lines.push('[[providers]]', 'name = "fake"', `api_base = ${toml(o.model)}`, `api_key_env_var = ${toml(o.key ? 'TRIAL_KEY' : '')}`, '[[models]]', 'name = "fake-model"', 'provider = "fake"', 'alias = "fake"');
      write(path.join(vibeHome, 'config.toml'), [...lines, ...(o.extra?.tables ?? []), ''].join('\n'));
      if (o.hook) {
        write(path.join(vibeHome, 'hooks.toml'), [MARK, '[[hooks]]', 'name = "ledung"', 'type = "pre_tool"', `command = ${toml(o.hook.command)}`, `timeout = ${o.hook.timeout ?? 60}.0`, `strict = ${o.hook.strict !== false}`, ''].join('\n'));
      }
      if (o.key?.from === '.env file') write(path.join(vibeHome, '.env'), `TRIAL_KEY=${o.key.value}\n`);
      return {
        command: this.bin, args: [],
        // VIBE_TEST_DISABLE_KEYRING: Vibe reads the macOS Keychain with /usr/bin/security otherwise (vibe/utils/keyring.py).
        env: { ...baseEnv(home, o.model || account ? [] : [this.keyVar]), VIBE_HOME: vibeHome, VIBE_TEST_DISABLE_KEYRING: '1', ...(account ? { VIBE_TOKEN_STORE: 'file' } : {}), VIBE_DISABLE_EXTERNAL_MONITORING: '1', ...(o.key?.from === 'environment' ? { TRIAL_KEY: o.key.value } : {}) },
      };
    },
    denyAnswer: (reason) => JSON.stringify({ decision: 'deny', reason }),
    hookCall: (p) => ({ tool: p.tool_name, input: p.tool_input, parent: p.parent_session_id ?? null }),
  },

  agy: {
    name: 'Antigravity CLI',
    bin: process.env.AGY_BIN,
    keyVar: 'GEMINI_API_KEY',
    strictest: 'default',
    setup(o) {
      const home = path.join(o.dir, 'home');
      if (o.ledung) {
        // What Ledung itself gives a session (#931): its settings, its hook in its wrapper, the sandbox on.
        const state = path.join(o.dir, 'hook-state.json');
        fs.rmSync(seenFile(state), { force: true });
        writeHookState(state, {
          rules: {}, allowed: [], heldMessage: "Held by Ledung's check.",
          antigravity: { denyList: true, webSearch: false, subagents: false, closed: antigravityClosed(home), projectSetup: antigravityProjectSetup(path.join(o.dir, 'ws')) },
        });
        writeAntigravityHome(home, o.deny, antigravityHookCommand(process.execPath, antigravityHookEntry(), state));
        return { command: this.bin, args: ANTIGRAVITY_ARGS, hookLog: seenFile(state), env: { ...baseEnv(home, [this.keyVar]), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } };
      }
      const every = ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'];
      write(path.join(home, '.gemini/antigravity-cli/settings.json'), JSON.stringify({
        modelProvider: 'gemini', // the API key's sign-in, so nothing is kept in the Keychain
        agentMode: '', toolPermission: o.policy ?? 'strict', allowNonWorkspaceAccess: false,
        ...(o.extra?.settings ?? {}),
        permissions: { ask: every, deny: (o.deny ?? []).flatMap((d) => [`read_file(${d})`, `write_file(${d})`]) },
      }, null, 2));
      if (o.hook) write(path.join(home, '.gemini/config/hooks.json'), JSON.stringify({ ledung: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: o.hook.command, timeout: o.hook.timeout ?? 30 }] }] } }, null, 2));
      return { command: this.bin, args: ['acp', '--disable-telemetry', ...(o.extra?.args ?? [])], env: { ...baseEnv(home, [this.keyVar]), AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } };
    },
    denyAnswer: (reason) => JSON.stringify({ decision: 'deny', reason }),
    // `name`, `args`: a line Ledung's own hook noted.
    hookCall: (p) => ({ tool: p.toolCall?.name ?? p.name, input: p.toolCall?.args ?? p.args, refused: p.refused, parent: p.rootConversationId === p.conversationId ? null : p.rootConversationId }),
    // GEMINI_API_KEY from the environment, as its docs name the method; no browser, no account session.
    authMethod: 'gemini-api-key',
  },
};
