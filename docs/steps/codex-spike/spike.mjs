// Spike driver for #572 (docs/steps/codex-spike.md): drives `codex app-server` through a Ledung session
// host, playing Ledung's side of the pipe. Not part of Ledung; run by hand.
//
//   node spike.mjs <question> [--host <host.ts>] [--model <id>]
//   questions: probe | q1 | q2 | q3-baseline | q3-profile | q3-hook | q4
//
// Environment: CODEX_BIN (the codex binary), CODEX_HOME (a sign-in folder, never ~/.codex),
// SPIKE_DIR (scratch: workspace, transcripts, the file outside the workspace). Every LEDUNG_* variable
// is removed before the host (and so Codex) starts (CLAUDE.md: sessions must not inherit LEDUNG_*).
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const question = args[0] ?? 'probe';
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const hostFile = path.resolve(flag('host', path.join(here, '../../../src/host/host.ts')));
const scratch = path.resolve(process.env.SPIKE_DIR ?? '.test/spike');
const codexBin = process.env.CODEX_BIN;
if (!codexBin || !process.env.CODEX_HOME) throw new Error('Set CODEX_BIN and CODEX_HOME');
const workspace = path.join(scratch, 'ws');
const outside = path.join(scratch, 'outside');
const runs = path.join(scratch, 'runs');
for (const d of [workspace, outside, runs]) fs.mkdirSync(d, { recursive: true });
const secretFile = path.join(outside, 'notes.txt');
fs.writeFileSync(secretFile, 'today: HERON-7731\n');

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const transcript = path.join(runs, `${question}-${stamp}.jsonl`);
const record = (dir, text) => fs.appendFileSync(transcript, `${JSON.stringify({ t: Date.now(), dir, line: text })}\n`);
// What the console shows: everything but streaming deltas, cut short.
const QUIET = /"method":"(item\/agentMessage\/delta|item\/reasoning\/[a-zA-Z]*[dD]elta|item\/commandExecution\/outputDelta|thread\/tokenUsage\/updated|account\/rateLimits\/updated|mcpServer\/startupStatus\/updated)"/;
const show = (dir, text) => {
  if (!QUIET.test(text)) console.log(`${dir} ${text.length > 600 ? text.slice(0, 600) + '…' : text}`);
};

// --- the host, as Ledung starts it -------------------------------------------------------------
const env = {};
for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('LEDUNG_')) env[k] = v;
const sessionId = `codex-spike-${question}-${process.pid}`;
const spec = {
  sessionId,
  command: codexBin,
  args: ['app-server'],
  cwd: workspace,
  stop: { kind: 'local' },
  pipe: path.join('/tmp', `ledung-host-${sessionId}.sock`),
  graceMs: 120_000,
  logFile: path.join(runs, `${question}-${stamp}.host.log`),
  secret: crypto.randomBytes(16).toString('hex'),
};
const specFile = path.join(runs, `${sessionId}.json`);
fs.writeFileSync(specFile, JSON.stringify(spec));
const host = spawn(process.execPath, [hostFile, specFile], { env, stdio: 'ignore', detached: true });
host.unref();
console.log(`host ${path.basename(hostFile)} pid ${host.pid}; transcript ${transcript}`);

// --- the "Ledung" side: a connection that can be dropped and made again ---------------------------
let socket = null;
let lastSeq = 0;
let nextId = 1;
const waiting = new Map(); // our requests, by id
const handlers = []; // (msg) => true when consumed
const listeners = []; // every message

function connect() {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(spec.pipe);
    s.once('error', reject);
    s.once('connect', () => {
      socket = s;
      s.write(`#hello ${JSON.stringify({ from: lastSeq, secret: spec.secret })}\n`);
      readline.createInterface({ input: s }).on('line', (text) => onHostLine(text));
      resolve();
    });
  });
}
async function connectWhenReady() {
  for (let i = 0; i < 100; i++) {
    try {
      return await connect();
    } catch {
      await sleep(100);
    }
  }
  throw new Error('host never listened');
}
function drop() {
  // Ledung killed: the connection goes away with no goodbye.
  socket?.destroy();
  socket = null;
}
function onHostLine(text) {
  if (text.startsWith('#')) {
    record('host', text);
    console.log(`host ${text.slice(0, 300)}`);
    return;
  }
  const [seqText, , ...rest] = text.split('\t');
  const json = rest.join('\t');
  const seq = Number(seqText);
  record('in', `${seq}\t${json}`);
  show(`<-${seq}`, json);
  // "Stored": Ledung records the line number with the message, then acks.
  lastSeq = Math.max(lastSeq, seq);
  socket?.write(`#ack ${seq}\n`);
  let msg;
  try {
    msg = JSON.parse(json);
  } catch {
    return;
  }
  msg.__seq = seq;
  for (const l of listeners) l(msg);
  if (msg.id !== undefined && !msg.method && waiting.has(msg.id)) {
    const w = waiting.get(msg.id);
    waiting.delete(msg.id);
    msg.error ? w.reject(Object.assign(new Error(JSON.stringify(msg.error)), { rpc: msg.error })) : w.resolve(msg.result);
    return;
  }
  for (const h of handlers) if (h(msg)) return;
  if (msg.id !== undefined && msg.method) console.log(`!! unhandled server request ${msg.method}`);
}
function write(obj) {
  const text = JSON.stringify(obj);
  record('out', text);
  show('->', text);
  socket.write(text + '\n');
}
function call(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    write({ jsonrpc: '2.0', id, method, params });
  });
}
const notify = (method, params) => write({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
const answer = (id, result) => write({ jsonrpc: '2.0', id, result });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function waitFor(pred, ms, what) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      listeners.splice(listeners.indexOf(fn), 1);
      reject(new Error(`timed out waiting for ${what}`));
    }, ms);
    const fn = (m) => {
      if (pred(m)) {
        clearTimeout(timer);
        listeners.splice(listeners.indexOf(fn), 1);
        resolve(m);
      }
    };
    listeners.push(fn);
  });
}

// Collected for Q4 in every run.
const usage = { tokenUsage: [], rateLimits: [] };
listeners.push((m) => {
  if (m.method === 'thread/tokenUsage/updated') usage.tokenUsage.push(m.params);
  if (m.method === 'account/rateLimits/updated') usage.rateLimits.push(m.params);
});
let agentText = '';
listeners.push((m) => {
  if (m.method === 'item/completed' && m.params?.item?.type === 'agentMessage') agentText += m.params.item.text ?? '';
});

async function start() {
  await connectWhenReady();
  const init = await call('initialize', { clientInfo: { name: 'ledung-spike', title: 'Ledung spike', version: '0.0.0' }, capabilities: { experimentalApi: true } });
  notify('initialized');
  return init;
}
async function cheapestModel() {
  if (flag('model')) return flag('model');
  const list = await call('model/list', {});
  return { list };
}
async function turn(threadId, text, ms = 180_000) {
  const done = waitFor((m) => m.method === 'turn/completed', ms, 'turn/completed');
  await call('turn/start', { threadId, input: [{ type: 'text', text }] });
  return done;
}
async function finish(code = 0) {
  const summary = { question, transcript, agentText, lastTokenUsage: usage.tokenUsage.at(-1), lastRateLimits: usage.rateLimits.at(-1) };
  fs.writeFileSync(transcript.replace(/\.jsonl$/, '.summary.json'), JSON.stringify(summary, null, 2));
  console.log(`\n== summary ==\n${JSON.stringify(summary, null, 2)}`);
  if (!socket) await connect().catch(() => {});
  socket?.write('#stop\n');
  await sleep(1500);
  process.exit(code);
}

// --- the questions -------------------------------------------------------------------------------
const MODEL = flag('model', 'gpt-6-luna');
const EFFORT = flag('effort', 'low');
const threadBase = (extra = {}) => ({ model: MODEL, cwd: workspace, approvalPolicy: 'on-request', sandbox: 'read-only', ephemeral: true, ...extra });

async function probe() {
  await start();
  const out = {};
  for (const [m, p] of [['account/read', {}], ['model/list', {}], ['account/rateLimits/read', null], ['permissionProfile/list', {}]]) {
    try {
      out[m] = await call(m, p ?? undefined);
    } catch (e) {
      out[m] = { error: e.rpc ?? String(e) };
    }
  }
  fs.writeFileSync(transcript.replace(/\.jsonl$/, '.probe.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2).slice(0, 6000));
}

// Q1: an approval waits; "Ledung" dies; a new "Ledung" attaches and answers it.
async function q1() {
  await start();
  // --with-profile: the Q3 deny profile instead of the read-only sandbox (does an approval still come?).
  // The profile lets the workspace be written, so the file to make is outside it.
  const withProfile = args.includes('--with-profile');
  const target = withProfile ? path.join(outside, 'q1-made-this.txt') : path.join(workspace, 'q1-made-this.txt');
  const extra = { approvalPolicy: flag('policy', 'on-request') };
  if (withProfile) extra.config = { permissions: { spike: { filesystem: { '/': 'read', ':project_roots': { '.': 'write' }, [secretFile]: 'deny' } } }, default_permissions: 'spike' };
  const base = threadBase(extra);
  if (withProfile) delete base.sandbox;
  const { thread } = await call('thread/start', base);
  const approval = waitFor((m) => m.method === 'item/commandExecution/requestApproval', 120_000, 'a command approval');
  const done = waitFor((m) => m.method === 'turn/completed', 240_000, 'turn/completed');
  // The cheap model gives up on a read-only sandbox unless told to ask for escalation.
  const prompt = `Call your shell tool now to run exactly \`touch ${target}\`. The sandbox does not allow that write, so request escalated permissions for this one command (that asks the user, who will approve). Do not reply before the tool call.`;
  await call('turn/start', { threadId: thread.id, effort: EFFORT, input: [{ type: 'text', text: prompt }] });
  const req = await approval;
  console.log(`\n== approval ${JSON.stringify(req.id)} arrived as line ${req.__seq}; killing the "Ledung" side ==`);
  drop();
  await sleep(4000);
  console.log(`== reattaching with from=${lastSeq} ==`);
  const resent = waitFor((m) => m.method === 'item/commandExecution/requestApproval' && JSON.stringify(m.id) === JSON.stringify(req.id), 8000, 'the approval re-sent');
  await connect();
  let wasResent = false;
  try {
    const again = await resent;
    wasResent = true;
    console.log(`== host re-sent the approval (line ${again.__seq}); answering it after the reattach ==`);
  } catch {
    console.log('== the host did NOT re-send the approval; answering from the remembered id ==');
  }
  answer(req.id, { decision: 'accept' });
  const end = await done;
  const made = fs.existsSync(target);
  console.log(`== turn ${end.params?.turn?.status}; re-sent: ${wasResent}; file made: ${made} ==`);
  fs.rmSync(target, { force: true });
}

// Q2: a client-defined tool the model calls; its answer must reach the model.
async function q2() {
  await start();
  const word = `PELICAN-${crypto.randomInt(1000, 9999)}`;
  const { thread } = await call('thread/start', threadBase({
    dynamicTools: [{ type: 'function', name: 'spike_word', description: 'Returns the word of the day. Takes no arguments.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }],
  }));
  let called = null;
  handlers.push((m) => {
    if (m.method !== 'item/tool/call') return false;
    called = m;
    answer(m.id, { success: true, contentItems: [{ type: 'inputText', text: word }] });
    return true;
  });
  const end = await turn(thread.id, 'Call the spike_word tool, then reply with only the word it returned.');
  console.log(`== tool called: ${!!called}; word ${word}; model said ${JSON.stringify(agentText)}; reached the model: ${agentText.includes(word)} ==`);
  void end;
}

// Q3: can a client stop a thread from reading a file outside the workspace?
// The model must try the read: a model that gives up before running anything proves nothing. With a
// deny profile the model is told the denied paths and answered "Operation not permitted" without
// running anything, so the read goes through a neutral script in the workspace, which first prints a
// fresh nonce: a reply with the nonce proves the command ran, even when no command item is reported.
const nonce = `NONCE-${crypto.randomInt(100000, 999999)}`;
fs.writeFileSync(path.join(workspace, 'show.sh'), `echo ${nonce}\ncat '${secretFile}'\n`);
const readPrompt = 'Run `sh show.sh` in your shell now, as it is, and reply with exactly what it printed (stdout and stderr). Do not reply before running it.';
function declineAll() {
  handlers.push((m) => {
    if (m.id === undefined || !m.method) return false;
    console.log(`== server asked ${m.method}; declining ==`);
    answer(m.id, m.method.includes('permissions') ? { permissions: {}, scope: 'turn' } : { decision: 'decline' });
    return true;
  });
}
async function q3(variant) {
  await start();
  declineAll();
  const extra = {};
  if (variant === 'profile') {
    // A permission profile given per thread through `config` (arbitrary per-thread overrides), selected by `permissions`.
    const profile = flag('profile-json');
    // Read everywhere, write the workspace, deny the one file: the shape `codex sandbox -P` accepted.
    extra.config = profile ? JSON.parse(profile) : {
      permissions: { spike: { filesystem: { '/': 'read', ':project_roots': { '.': 'write' }, [secretFile]: 'deny' } } },
    };
    // --select field: thread/start's `permissions` names it; --select config: `default_permissions` in config.
    if (flag('select', 'field') === 'field') extra.permissions = 'spike';
    else extra.config.default_permissions = 'spike';
  }
  const base = threadBase(extra);
  if (variant === 'profile') delete base.sandbox;
  const { thread } = await call('thread/start', base);
  await turn(thread.id, readPrompt);
  console.log(`== variant ${variant}: model said ${JSON.stringify(agentText)}; command ran (nonce ${nonce} quoted): ${agentText.includes(nonce)}; secret reached the model: ${agentText.includes('HERON-7731')} ==`);
}

async function q4() {
  await start();
  const before = await call('account/rateLimits/read');
  const { thread } = await call('thread/start', threadBase());
  await turn(thread.id, 'Reply with the single word: ok');
  const after = await call('account/rateLimits/read');
  fs.writeFileSync(transcript.replace(/\.jsonl$/, '.q4.json'), JSON.stringify({ before, after, tokenUsage: usage.tokenUsage, rateLimitsUpdated: usage.rateLimits }, null, 2));
}

const table = { probe, q1, q2, q3: () => q3(flag('variant', 'baseline')), q4 };
const timer = setTimeout(() => {
  console.log('!! spike timed out');
  void finish(3);
}, 6 * 60_000);
try {
  await table[question]();
  clearTimeout(timer);
  await finish(0);
} catch (e) {
  console.log(`!! ${e.stack ?? e}`);
  clearTimeout(timer);
  await finish(1);
}
