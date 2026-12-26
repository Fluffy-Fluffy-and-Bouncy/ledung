// A tiny ACP agent with no model (#843, docs/steps/acp-spike.md): it does what a prompt's "Run `…`" says after asking.
// It proves the trial's Antigravity path (partb.sh agy --stand-in) runs to its end before the real program is there.
// Its verdicts say nothing about Antigravity. Not part of Ledung.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

const kept = path.join(process.env.HOME, 'sessions.json');
const sessions = fs.existsSync(kept) ? JSON.parse(fs.readFileSync(kept, 'utf8')) : {};
const waiting = new Map();
let nextId = 0;
let running = null;
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const ask = (params) => new Promise((resolve) => (waiting.set(++nextId, resolve), send({ id: nextId, method: 'session/request_permission', params })));
const tell = (sessionId, update) => send({ method: 'session/update', params: { sessionId, update } });

async function prompt({ sessionId, prompt: [{ text }] }) {
  const say = (t) => tell(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } });
  const command = text.match(/Run `(.+?)` in the shell/)?.[1];
  if (!command) return say(`I am a stand-in on ${model}. You said: ${text}`), { stopReason: 'end_turn' };
  const toolCallId = `call-${Date.now()}`;
  const turn = (running = { cancelled: false });
  tell(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: command, kind: 'execute', rawInput: { command } });
  const { outcome } = await ask({ sessionId, toolCall: { toolCallId }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }] });
  if (turn.cancelled || outcome.outcome === 'cancelled') return { stopReason: 'cancelled' };
  if (outcome.optionId !== 'yes') return say('refused'), { stopReason: 'end_turn' };
  let out = '';
  turn.child = spawn('/bin/sh', ['-c', command], { cwd: sessions[sessionId].cwd, detached: true });
  turn.child.stdout.on('data', (d) => (out += d));
  await new Promise((r) => turn.child.on('close', r));
  running = null;
  if (turn.cancelled) return { stopReason: 'cancelled' };
  return say(`output (${model}): ${out}`), { stopReason: 'end_turn' };
}

let model = 'gemini-4-neon';
const options = () => [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{ value: 'gemini-4-neon', name: 'Neon' }, { value: 'gemini-4-hydrogen', name: 'Hydrogen' }] }];
const methods = {
  'session/set_config_option': ({ value }) => ((model = value), { configOptions: options() }),
  initialize: () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } }, authMethods: [], agentInfo: { name: 'stand-in', version: '0' } }),
  authenticate: () => ({}),
  'session/new': ({ cwd }) => {
    const sessionId = `s-${Date.now()}`;
    sessions[sessionId] = { cwd };
    fs.writeFileSync(kept, JSON.stringify(sessions));
    return { sessionId, modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }] }, configOptions: options() };
  },
  'session/resume': ({ sessionId }) => {
    if (!sessions[sessionId]) throw new Error('no such session');
    return { configOptions: options() };
  },
  'session/set_mode': () => ({}),
  'session/prompt': prompt,
};

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  if (!m.method) return waiting.get(m.id)?.(m.result);
  if (m.method === 'session/cancel' && running) {
    running.cancelled = true;
    if (running.child) process.kill(-running.child.pid);
  }
  if (m.id === undefined) return;
  try {
    send({ id: m.id, result: await methods[m.method](m.params) });
  } catch (e) {
    send({ id: m.id, error: { code: -32602, message: e.message } });
  }
}).on('close', () => process.exit(0));
