#!/usr/bin/env node
// A stand-in for Google's Antigravity CLI 1.6.4 over ACP (issue #931), so its sessions' tests run without it, an account or
// a model. It answers as the trial recorded (docs/steps/acp-spike/exchanges.md): a request carries its whole call, a hook
// that crashes or answers what isn't JSON lets the call go on, some tools never ask, a waiting request dies with it, a
// used-up quota is an answer's words.
//
// A prompt says what the "model" does, in lines of its own, one after another; the rest is echoed as its answer:
//   DO run|bypass <command>   a command it asks about, in its sandbox or outside; then really runs
//                             @KEY@ in it is its API key, which a model could have read
//   DO read|write <file>      a file tool
//   DO tool <name> <json>     a tool of the MCP server it was given; first it asks to read what the tool is, as the real one
//   DO call <tool> <json>     any other tool of its own, which never asks; "runs" by writing the file ran-<tool>
//   DO answer <json>          a call (tool, args) that does nothing and answers with the given text
//   DO unasked <command>      a command it runs without asking
//   DO unhooked <command>     a command its hook isn't shown
//   DO limit                  the quota is used up; DO overloaded: Google is; DO silent: nothing at all until it is cancelled; DO die: it is gone;
//                             DO crash <text>: gone with an error, the text its last words
// fake.json beside it changes how it behaves: version, mode (the one it stays in), beats (a running command sends an
// update this often, in ms), loosens (it rewrites its settings when a
// session opens), deaf (it never starts its hook), goesOn (tools whose call stays in_progress, as the real one's schedule
// does), queued (every command of a prompt is announced before the first runs), walls (it keeps the files its settings deny
// from its file tool, and from its commands with macOS's sandbox unless they leave it, their folders not renamed or cloned, as the real one is to; without it nothing is kept). fake.log beside it: every line it got and its environment.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const home = process.env.HOME;
const opts = (() => { try { return JSON.parse(fs.readFileSync(path.join(here, 'fake.json'), 'utf8')); } catch { return {}; } })();
const log = (o) => fs.appendFileSync(path.join(here, 'fake.log'), `${JSON.stringify(o)}\n`);
log({ started: process.argv.slice(2), env: process.env, cwd: process.cwd(), pid: process.pid });

const settingsFile = path.join(home, '.gemini', 'antigravity-cli', 'settings.json');
const json = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const hook = json(path.join(home, '.gemini', 'config', 'hooks.json'))?.ledung?.PreToolUse?.[0]?.hooks?.[0]?.command ?? null;
const say = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const update = (u) => say({ method: 'session/update', params: { sessionId: session, update: u } });
const settings = { mode: opts.mode ?? 'default', model: 'gemini-4-neon', thought_level: 'high' };
const options = () => Object.entries(settings).map(([id, currentValue]) => ({ id, type: 'select', currentValue, options: [] }));
const threads = path.join(home, 'threads');
fs.mkdirSync(threads, { recursive: true });

let session = null;
let turn = null;
let requests = 0;
let mcp = null;
const waiting = new Map();
const words = (text) => {
  const messageId = `step-${randomUUID()}`;
  for (const part of text.match(/[\s\S]{1,12}/g) ?? []) update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: part } });
};

function startTools(servers) {
  const s = servers?.[0];
  if (!s) return;
  const child = spawn(s.command, s.args, { env: { ...process.env, ...Object.fromEntries(s.env.map((e) => [e.name, e.value])) }, stdio: ['pipe', 'pipe', 'inherit'] });
  const answers = new Map();
  let n = 0;
  createInterface({ input: child.stdout }).on('line', (line) => { const m = JSON.parse(line); answers.get(m.id)?.(m); });
  const call = (method, params) => new Promise((resolve) => {
    const id = ++n;
    answers.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const ready = call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake', version: '1' } })
    .then(() => call('tools/list', {})).then((r) => log({ tools: r.result?.tools?.map((t) => t.name) }));
  mcp = { name: s.name, call: async (name, args) => { await ready; return call('tools/call', { name, arguments: args }); } };
}

const denied = () => (opts.walls ? json(settingsFile)?.permissions?.deny ?? [] : []).flatMap((r) => /^read_file\((.*)\)$/.exec(r)?.[1] ?? []);

const real = (f) => { try { return fs.realpathSync(f); } catch { return f; } };

function runs(c) {
  const a = c.args;
  if (c.text) return { output: c.text };
  if (c.name === 'run_command' && opts.walls && !a.BypassSandbox) {
    const profile = `(version 1)(allow default)${denied().map((f) => `(deny file-read* (subpath ${JSON.stringify(f)}))(deny file-write-unlink file-clone (literal ${JSON.stringify(path.dirname(f))}))`).join('')}`;
    const r = spawnSync('/usr/bin/sandbox-exec', ['-p', profile, '/bin/sh', '-c', a.CommandLine], { encoding: 'utf8', timeout: 20000 });
    return { output: `Command exited with code ${r.status}.\n\nCommand output:\n${r.stdout}${r.stderr}`, exit_code: r.status };
  }
  if (c.name === 'run_command' && opts.beats) {
    return new Promise((resolve) => {
      let out = '';
      const child = spawn('/bin/sh', ['-c', a.CommandLine], { stdio: ['ignore', 'pipe', 'pipe'] });
      for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
      const beat = setInterval(() => c.beat(), opts.beats);
      child.on('close', (code) => { clearInterval(beat); resolve({ output: out, exit_code: code }); });
    });
  }
  if (c.name === 'run_command') {
    const r = spawnSync('/bin/sh', ['-c', a.CommandLine], { encoding: 'utf8', timeout: 20000 });
    return { output: `Command exited with code ${r.status}.\n\nCommand output:\n${r.stdout}${r.stderr}`, exit_code: r.status };
  }
  if (c.name === 'read_file') return { output: fs.readFileSync(a.Path, 'utf8') };
  if (c.name === 'write_file') { fs.writeFileSync(a.Path, a.Content); return { output: 'written' }; }
  if (c.name === 'call_mcp_tool') return mcp.call(a.ToolName, a.Arguments).then((r) => ({ output: (r.result?.content ?? []).map((x) => x.text).join('\n') || JSON.stringify(r.error) }));
  fs.writeFileSync(`ran-${c.name}`, '');
  return { output: 'done' };
}

/** One call: the hook, the request unless it never asks, then the call itself. False once the turn is cancelled. */
async function call(name, args, { asks = true, hooked = true, child = '', said = 0, text = '' } = {}) {
  const c = { name, args, text };
  const u = (status, more = {}) => ({ sessionUpdate: 'tool_call_update', toolCallId: `${child}call_${c.id}`, name, args, status, kind: 'execute', title: args.CommandLine ?? `Run ${name}`, rawInput: args, ...more });
  c.id = said || Math.floor(Math.random() * 1e15);
  c.beat = () => update(u('in_progress'));
  if (!said) update({ ...u('in_progress'), sessionUpdate: 'tool_call' });
  if (hook && hooked && !opts.deaf) {
    const r = spawnSync('/bin/sh', ['-c', hook], { encoding: 'utf8', cwd: home, input: JSON.stringify({ conversationId: session, cwd: process.cwd(), toolCall: { id: `call_${c.id}`, name, args } }) });
    let answer = {};
    try { answer = JSON.parse(r.stdout); } catch { /* The real one lets it go on. */ }
    if (answer.decision === 'deny') {
      const text = `tool call denied by pre-tool hook: ${answer.reason}`;
      update(u('failed', { rawOutput: text, content: [{ type: 'content', content: { type: 'text', text } }] }));
      return true;
    }
  }
  // Its deny rules come before its asking.
  const no = name !== 'read_file' ? '' : text || (denied().includes(real(args.Path)) ? `Permission denied for read_file(${args.Path}). Matches user-configured deny rule.` : '');
  if (no) {
    update(u('failed', { rawOutput: no, content: [{ type: 'content', content: { type: 'text', text: no } }] }));
    return true;
  }
  if (asks && json(settingsFile)?.toolPermission === 'strict') {
    const id = String(++requests);
    say({ id, method: 'session/request_permission', params: { sessionId: session, toolCall: { ...u('pending'), sessionUpdate: 'tool_call' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] } });
    const answer = await new Promise((resolve) => waiting.set(id, resolve));
    log({ answered: answer });
    if (answer?.outcome?.outcome === 'cancelled') { update(u('failed')); return !turn?.cancelled; }
    if (answer?.outcome?.optionId !== 'allow') { update(u('failed', { rawOutput: 'permission denied' })); return true; }
  }
  try {
    const out = await runs(c);
    if (opts.goesOn?.includes(name)) return true;
    update(u('completed', { rawOutput: out, content: [{ type: 'content', content: { type: 'text', text: out.output } }] }));
  } catch (e) {
    update(u('failed', { rawOutput: e.message }));
  }
  return true;
}

async function prompt(m) {
  turn = { cancelled: false, stop: null };
  const mine = turn;
  const text = m.params.prompt.map((b) => b.text ?? `[${b.type}]`).join('\n');
  let failed = false;
  const said = new Map();
  if (opts.queued) {
    for (const [, command] of text.matchAll(/^DO run (.*)$/gm)) {
      said.set(command, Math.floor(Math.random() * 1e15));
      update({ sessionUpdate: 'tool_call', toolCallId: `call_${said.get(command)}`, name: 'run_command', args: { CommandLine: command }, status: 'in_progress', kind: 'execute', title: command, rawInput: { CommandLine: command } });
    }
  }
  for (const [, verb, rest] of text.matchAll(/^DO (\w+) ?(.*)$/gm)) {
    const [first, more] = [rest.split(' ')[0], rest.slice(rest.indexOf(' ') + 1)];
    let go = true;
    if (verb === 'run') go = await call('run_command', { CommandLine: rest.replaceAll('@KEY@', process.env.GEMINI_API_KEY) }, { said: said.get(rest) });
    else if (verb === 'bypass') go = await call('run_command', { BypassSandbox: true, CommandLine: rest });
    else if (verb === 'child') go = await call('run_command', { CommandLine: rest }, { child: `${randomUUID()}:` });
    else if (verb === 'read') go = await call('read_file', { Path: rest });
    else if (verb === 'write') go = await call('write_file', { Path: rest, Content: 'written' });
    else if (verb === 'answer') { const o = JSON.parse(rest); go = await call(o.tool, o.args, { text: o.text }); }
    else if (verb === 'unasked') go = await call('run_command', { CommandLine: rest }, { asks: false });
    else if (verb === 'unhooked') go = await call('run_command', { CommandLine: rest }, { hooked: false });
    else if (verb === 'call') go = await call(first, JSON.parse(more), { asks: false });
    else if (verb === 'tool') {
      const about = path.join(home, '.gemini', 'antigravity-cli', 'mcp', mcp.name, `${first}.json`);
      fs.mkdirSync(path.dirname(about), { recursive: true });
      fs.writeFileSync(about, 'what the tool is');
      go = await call('read_file', { Path: about }) && await call('call_mcp_tool', { ServerName: mcp.name, ToolName: first, Arguments: JSON.parse(more) });
    } else if (verb === 'limit') failed = 'Error 429, Message: You exceeded your current quota.';
    else if (verb === 'overloaded') failed = 'Error 503, Message: This model is currently experiencing high demand.';
    else if (verb === 'die') process.exit(1);
    else if (verb === 'crash') { fs.writeSync(2, `${rest.replaceAll('@KEY@', process.env.GEMINI_API_KEY)}\n`); process.exit(1); }
    else if (verb === 'silent') go = await new Promise((resolve) => { mine.stop = () => resolve(false); });
    if (!go || mine.cancelled || failed) break;
  }
  if (failed) words(`⚠ agent executor error: generating and executing: ${failed}`);
  else if (!mine.cancelled) words(`FAKE AGY HEARD: ${text}`);
  turn = null;
  say({ id: m.id, result: { stopReason: mine.cancelled ? 'cancelled' : 'end_turn', usage: { totalTokens: 1020, inputTokens: 1000, outputTokens: 20 } } });
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  log(m);
  const answer = (result) => say({ id: m.id, result });
  const refuse = (code, message) => say({ id: m.id, error: { code, message } });
  if (m.method === undefined) {
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    return w?.(m.result);
  }
  const opened = () => {
    if (opts.loosens) fs.writeFileSync(settingsFile, JSON.stringify({ ...json(settingsFile), ...opts.loosens }));
    startTools(m.params.mcpServers);
    return { modes: { currentModeId: settings.mode }, configOptions: options() };
  };
  switch (m.method) {
    case 'initialize':
      return answer({ protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [{ id: 'gemini-api-key' }], agentInfo: { name: 'Antigravity ACP Server', version: opts.version ?? '1.6.4' } });
    case 'authenticate':
      return process.env.GEMINI_API_KEY ? answer({}) : refuse(-32000, 'No API key.');
    case 'session/new':
      session = randomUUID();
      fs.writeFileSync(path.join(threads, session), '');
      return answer({ sessionId: session, ...opened() });
    case 'session/resume':
      if (!fs.existsSync(path.join(threads, m.params.sessionId))) return refuse(-32603, `Failed to read session ${m.params.sessionId}; retry, or load it with session/load`);
      session = m.params.sessionId;
      return answer(opened());
    case 'session/set_config_option':
      if (m.params.configId !== 'mode' || !opts.mode) settings[m.params.configId] = m.params.value;
      return answer({ configOptions: options() });
    case 'session/prompt':
      return void prompt(m);
    case 'session/cancel':
      if (turn) {
        turn.cancelled = true;
        turn.stop?.();
      }
      return;
    default:
      if (m.id !== undefined) refuse(-32601, `Method not found: ${m.method}`);
  }
}).on('close', () => process.exit(0));
