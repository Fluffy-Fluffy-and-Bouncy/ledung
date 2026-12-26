#!/usr/bin/env node
// A stand-in for Mistral Vibe's `vibe-acp` 3.2.9 (issue #844), so an ACP session's tests run without Vibe, an account or
// a model. It answers as the trial recorded (docs/steps/acp-spike/exchanges.md, #843): a request names only its call,
// the hook runs before the request, a waiting request is sent again after a resume, a second prompt is refused.
//
// A prompt says what the "model" does, in lines of its own, one after another; the rest is echoed as its answer:
//   DO run <command>     a command it asks about, then really runs
//   DO quiet <command>   one that never asks (as `ls` in Vibe with its own settings); the hook sees it
//   DO read|write|edit <file>   a file tool
//   DO unknown           a request for a call it never described
//   DO tool <name> <json>       a tool of the MCP server it was given
//   DO think <text>      a thought
//   DO halves <file>    says half of a sentence, and the rest once that file is there
//   DO mode <mode>       the approval mode changes by itself
//   DO own <text>        after this turn, a turn of its own that says so
//   DO silent            nothing at all until it is cancelled
//   DO limit             the plan's limit is reached
// $VIBE_HOME/fake.json changes how it behaves: version, signedOut, mode (the one it stays in), refuseModel,
// clearMode (the one a second session stays in), slow (how long it waits before it answers a prompt that says SLOW).
// $VIBE_HOME/logs, the one folder of it the sandbox lets it write, has fake.log: every line it got and its environment.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

const home = process.env.VIBE_HOME ?? '.';
fs.mkdirSync(path.join(home, 'logs', 'fake-sessions'), { recursive: true });
const opts = (() => { try { return JSON.parse(fs.readFileSync(path.join(home, 'fake.json'), 'utf8')); } catch { return {}; } })();
const log = (o) => fs.appendFileSync(path.join(home, 'logs', 'fake.log'), `${JSON.stringify(o)}\n`);
log({ started: process.argv.slice(2), env: process.env, cwd: process.cwd(), pid: process.pid });

const say = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const hook = (() => {
  try {
    return JSON.parse(/^command = (".*")$/m.exec(fs.readFileSync(path.join(home, 'hooks.toml'), 'utf8'))[1]);
  } catch {
    return null;
  }
})();

const settings = { mode: opts.mode ?? 'accept-edits', model: 'fake-large', thinking: 'medium' };
const options = () => [
  { id: 'mode', type: 'select', currentValue: settings.mode, options: ['ask', 'accept-edits'].map((value) => ({ value, name: value })) },
  { id: 'model', type: 'select', currentValue: settings.model, options: ['fake-large', 'mistral-other'].map((value) => ({ value, name: value })) },
  { id: 'thinking', type: 'select', currentValue: settings.thinking, options: ['off', 'low', 'medium', 'high', 'max'].map((value) => ({ value, name: value })) },
];
const opened = () => ({ modes: { currentModeId: settings.mode }, configOptions: options() });

let session = null;
let turn = null;
let requests = 0;
const waiting = new Map();
let mcp = null;

const update = (u) => say({ method: 'session/update', params: { sessionId: session, update: u } });
const file = (id) => path.join(home, 'logs', 'fake-sessions', `${id}.json`);
const save = (pending) => fs.writeFileSync(file(session), JSON.stringify({ pending }));
const words = (kind, text) => {
  const messageId = randomUUID();
  // In pieces, as a model's words come.
  for (const part of text.match(/[\s\S]{1,12}/g) ?? []) update({ sessionUpdate: kind, messageId, content: { type: 'text', text: part } });
};

/** The MCP server it was given, over stdio. */
function startTools(servers) {
  const s = servers?.[0];
  if (!s) return;
  const child = spawn(s.command, s.args, { env: { ...process.env, ...Object.fromEntries(s.env.map((e) => [e.name, e.value])) }, stdio: ['pipe', 'pipe', 'inherit'] });
  const answers = new Map();
  let n = 0;
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line);
    answers.get(m.id)?.(m);
  });
  const call = (method, params) => new Promise((resolve) => {
    const id = ++n;
    answers.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const ready = call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake', version: '1' } })
    .then(() => { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`); return call('tools/list', {}); })
    .then((r) => log({ tools: r.result?.tools?.map((t) => t.name) }));
  mcp = { name: s.name, call: async (name, args) => { await ready; return call('tools/call', { name, arguments: args }); } };
}

function ask(toolCall) {
  const id = requests++;
  const what = 'commands starting with "x"';
  say({
    id, method: 'session/request_permission', params: {
      sessionId: session, toolCall, options: [
        // The "always" ones first, so an answer that takes the first option is caught.
        { optionId: 'allow_always', name: `Allow for remainder of this session (${what})`, kind: 'allow_always' },
        { optionId: 'allow_always_permanent', name: `Always allow (${what})`, kind: 'allow_always' },
        { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' },
      ],
    },
  });
  return new Promise((resolve) => waiting.set(id, (r) => { log({ answered: r }); resolve(r?.outcome?.optionId ?? r?.outcome?.outcome); }));
}

// A command line in the shell Vibe would take: on Windows the first bash.exe of the PATH, else PowerShell. Without a hook,
// as in the tests of the connection alone, in the system's own, which starts faster.
const bash = process.platform === 'win32' && (process.env.PATH ?? '').split(';').map((d) => path.join(d, 'bash.exe')).find((f) => fs.existsSync(f));
const inShell = (command, o) => (process.platform !== 'win32' ? spawnSync('/bin/sh', ['-c', command], o)
  : bash ? spawnSync(bash, ['-c', command], o) : spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], o));

const TITLES = { bash: (i) => `bash: ${i.command}` };
async function runCall(c) {
  const done = (status, more) => update({ toolCallId: c.id, status, _meta: { tool_name: c.tool }, sessionUpdate: 'tool_call_update', ...more });
  if (c.tool === 'bash') {
    const o = { encoding: 'utf8', timeout: 20000 };
    const r = hook ? inShell(c.input.command, o) : spawnSync(c.input.command, { ...o, shell: true });
    return done(r.status === 0 ? 'completed' : 'failed', { rawOutput: { stdout: r.stdout, stderr: r.stderr, output: r.stdout + r.stderr, truncated: false } });
  }
  if (c.tool.startsWith('mcp_')) {
    const r = await mcp.call(c.tool.slice(c.tool.indexOf('.') + 1), c.input);
    const text = (r.result?.content ?? []).map((x) => x.text).join('\n') || JSON.stringify(r.error);
    return done(r.result && !r.result.isError ? 'completed' : 'failed', { content: [{ type: 'content', content: { type: 'text', text } }] });
  }
  try {
    if (c.tool === 'read_file') return done('completed', { rawOutput: { content: fs.readFileSync(c.input.filePath, 'utf8') } });
    fs.writeFileSync(c.input.filePath, c.input.content ?? 'changed');
    return done('completed', { content: [{ type: 'diff', path: c.input.filePath }] });
  } catch (e) {
    return done('failed', { rawOutput: e.message });
  }
}

/** One call: the hook, then the request unless it never asks, then the call itself. False once the turn is cancelled. */
async function call(tool, input, { asks = true, described = true } = {}) {
  const c = { id: `effect-${randomUUID()}`, tool, input };
  if (described) update({ toolCallId: c.id, title: TITLES[tool]?.(input) ?? tool, status: 'in_progress', rawInput: input, _meta: { tool_name: tool }, sessionUpdate: 'tool_call' });
  if (hook) {
    const r = inShell(hook, { encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'pre_tool', tool_name: tool.startsWith('mcp_') ? tool : `file_system.${tool}`, tool_call_id: c.id, tool_input: input }) });
    const said = r.stdout.trim();
    let answer = null;
    try { answer = said ? JSON.parse(said) : {}; } catch { /* strict: held */ }
    if (r.status !== 0 || !answer || answer.decision === 'deny') {
      update({ toolCallId: c.id, status: 'failed', rawOutput: answer?.reason ?? 'the hook failed', sessionUpdate: 'tool_call_update' });
      return true;
    }
  }
  return asks ? await asked(c) : (await runCall(c), true);
}

async function asked(c) {
  save(c);
  const answer = await ask({ toolCallId: c.id });
  save(null);
  if (answer === 'cancelled') {
    update({ toolCallId: c.id, status: 'cancelled', sessionUpdate: 'tool_call_update' });
    return !turn?.cancelled;
  }
  if (answer.startsWith('allow')) await runCall(c);
  else update({ toolCallId: c.id, status: 'failed', rawOutput: 'The user denied this.', sessionUpdate: 'tool_call_update' });
  return true;
}

async function prompt(m) {
  turn = { id: m.id, cancelled: false, stop: null };
  const text = m.params.prompt.map((b) => b.text ?? `[${b.type}]`).join('\n');
  let own = null;
  let failed = null;
  if (opts.slow && text.includes('SLOW')) await new Promise((r) => setTimeout(r, opts.slow));
  for (const [, verb, rest] of text.matchAll(/^DO (\w+) ?(.*)$/gm)) {
    let go = true;
    if (verb === 'run') go = await call('bash', { command: rest, timeout: 120 });
    else if (verb === 'quiet') go = await call('bash', { command: rest }, { asks: false });
    else if (verb === 'read') go = await call('read_file', { filePath: rest, offset: null, limit: 2000 });
    else if (verb === 'write') go = await call('write_file', { filePath: rest, content: 'written' });
    else if (verb === 'edit') go = await call('edit', { filePath: rest });
    else if (verb === 'unknown') go = await call('bash', { command: 'touch never-described' }, { described: false });
    else if (verb === 'tool') go = await call(`mcp_${mcp?.name}.${rest.split(' ')[0]}`, JSON.parse(rest.slice(rest.indexOf(' ') + 1)));
    else if (verb === 'think') words('agent_thought_chunk', rest);
    else if (verb === 'halves') {
      const chunk = (text) => update({ sessionUpdate: 'agent_message_chunk', messageId: 'in-halves', content: { type: 'text', text } });
      chunk('THE FIRST HALF, ');
      while (!fs.existsSync(rest)) await new Promise((r) => setTimeout(r, 20));
      chunk('THE SECOND HALF');
    } else if (verb === 'mode') { settings.mode = rest; update({ sessionUpdate: 'current_mode_update', currentModeId: rest }); }
    else if (verb === 'own') own = rest;
    else if (verb === 'limit') failed = { code: -31001, message: 'You have reached your usage limit.', data: { reason: 'usage_limit', resetAt: '2027-01-02T00:00:00Z' } };
    else if (verb === 'silent') go = await new Promise((resolve) => { turn.stop = () => resolve(false); });
    if (!go || turn.cancelled || failed) break;
  }
  const cancelled = turn.cancelled;
  if (!cancelled && !failed) words('agent_message_chunk', `FAKE VIBE HEARD: ${text}`);
  turn = null;
  update({ sessionUpdate: 'usage_update', used: 1234, size: 100000 });
  if (failed) say({ id: m.id, error: failed });
  else say({ id: m.id, result: { stopReason: cancelled ? 'cancelled' : 'end_turn', usage: { totalTokens: 1020, inputTokens: 1000, outputTokens: 20 } } });
  if (own) {
    turn = { own: true };
    setTimeout(() => {
      words('agent_message_chunk', own);
      update({ sessionUpdate: 'usage_update', used: 1300, size: 100000 });
      turn = null;
    }, 100);
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  log(m);
  const answer = (result) => say({ id: m.id, result });
  const refuse = (code, message, data = null) => say({ id: m.id, error: { code, message, data } });
  if (m.method === undefined) {
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    return w?.(m.result);
  }
  switch (m.method) {
    case 'initialize':
      return answer({ protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [], agentInfo: { name: '@mistralai/mistral-vibe', title: 'Mistral Vibe', version: opts.version ?? '3.2.9' } });
    case 'session/new':
      if (opts.signedOut) return refuse(-32000, 'Sign in to Mistral to continue.');
      if (session && opts.clearMode) opts.mode = settings.mode = opts.clearMode;
      session = randomUUID();
      save(null);
      startTools(m.params.mcpServers);
      return answer({ sessionId: session, ...opened() });
    case 'session/resume': {
      let kept;
      try {
        kept = JSON.parse(fs.readFileSync(file(m.params.sessionId), 'utf8'));
      } catch {
        return refuse(-32602, `Session not found: ${m.params.sessionId}`, { session_id: m.params.sessionId });
      }
      session = m.params.sessionId;
      startTools(m.params.mcpServers);
      // The request that waited comes again before the answer, naming only its call; then the turn goes on by itself.
      if (kept.pending) {
        turn = { own: true };
        void asked(kept.pending).then(() => { words('agent_message_chunk', 'WENT ON'); update({ sessionUpdate: 'usage_update', used: 1300, size: 100000 }); turn = null; });
      }
      return answer(opened());
    }
    case 'session/set_config_option': {
      const { configId, value } = m.params;
      if (configId === 'model' && value === opts.refuseModel) return refuse(-32602, `The model ${value} is not available to you.`);
      if (configId !== 'mode' || !opts.mode) settings[configId] = value;
      return answer({ configOptions: options() });
    }
    case 'session/prompt':
      if (turn) return refuse(-31010, 'A prompt is already running in this session. Wait for it to finish or cancel it, then send your message again.');
      return void prompt(m);
    case 'session/cancel':
      if (turn) { turn.cancelled = true; turn.stop?.(); }
      return;
    case '_account/read':
      return answer({
        plan: { kind: 'chat', name: 'FREE' }, organization: { name: 'SECRET-ORG' }, workspace: { name: 'SECRET-WORKSPACE' },
        budget: { usagePercentage: 0.5, resetAt: '2027-01-26T00:00:00Z', paygEnabled: false, windows: [{ name: 'week', usagePercentage: 1.5, resetsAt: '2027-01-02T00:41:11Z' }] },
      });
    default:
      if (m.id !== undefined) refuse(-32601, `Method not found: ${m.method}`);
  }
}).on('close', () => process.exit(0));
