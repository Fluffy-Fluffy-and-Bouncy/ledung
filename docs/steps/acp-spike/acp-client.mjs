// The ACP trial's client (#843, docs/steps/acp-spike.md): starts an agent through Ledung's own session host
// (src/host/host.ts, unchanged) and plays Ledung's side of the pipe: the #challenge/#proof/#hello handshake, numbered
// lines, #ack, a drop with no goodbye and a reattach, #stop. The agent speaks JSON-RPC 2.0 lines through it (ACP).
// Not part of Ledung.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { proofMac, proofMatches, proofNonce } from '../../../src/host/protocol.ts';

const hostFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../src/host/host.ts');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class AcpClient {
  lines = []; // every message from the agent, in order
  stderr = [];
  exited = null;
  #socket = null;
  #lastSeq = 0;
  #nextId = 1;
  #waiting = new Map();
  #listeners = new Set();

  /**
   * @param o command, args, cwd, env (the agent's whole environment), runs (folder for the record and transcript),
   *   name, onRequest(msg): the answer to a request from the agent; undefined leaves it waiting.
   */
  constructor(o) {
    this.o = o;
    const id = `${o.name}-${process.pid}-${crypto.randomInt(1e6)}`;
    this.transcript = path.join(o.runs, `${id}.jsonl`);
    // A socket folder of its own (0700); short, as Unix socket paths must be. Not named ledung-host-*, the real hosts' name.
    this.spec = {
      sessionId: id, command: o.command, args: o.args, cwd: o.cwd, stop: { kind: 'local' },
      pipe: path.join(fs.mkdtempSync('/tmp/acp-trial-'), 'host.sock'),
      graceMs: 120_000, logFile: path.join(o.runs, `${id}.host.log`), secret: crypto.randomBytes(32).toString('hex'), proof: true,
    };
    this.specFile = path.join(o.runs, `${id}.host.json`);
    fs.writeFileSync(this.specFile, JSON.stringify(this.spec), { mode: 0o600 });
    const leaked = Object.keys(o.env).filter((k) => k.startsWith('LEDUNG_'));
    if (leaked.length) throw new Error(`the agent's environment has ${leaked.join(', ')}`);
    this.host = spawn(process.execPath, [hostFile, this.specFile], { env: o.env, stdio: 'ignore', detached: true });
    this.host.unref();
  }

  async attach() {
    for (let i = 0; ; i++) {
      try {
        return await this.#connect();
      } catch (e) {
        if (i > 100) throw e;
        await sleep(100);
      }
    }
  }

  #connect() {
    return new Promise((resolve, reject) => {
      const s = net.createConnection(this.spec.pipe);
      const nonce = proofNonce();
      s.once('error', reject);
      s.once('connect', () => {
        s.write(`#challenge ${nonce}\n`);
        readline.createInterface({ input: s }).on('error', () => {}).on('line', onLine);
      });
      const onLine = (text) => {
        if (text.startsWith('#proof ')) {
          const p = JSON.parse(text.slice(7));
          if (!proofMatches(p.mac, proofMac(this.spec.secret, 'host', nonce, p.nonce))) return reject(new Error('the host did not prove itself'));
          s.write(`#hello ${JSON.stringify({ from: this.#lastSeq, proof: proofMac(this.spec.secret, 'ledung', nonce, p.nonce) })}\n`);
          this.#socket = s;
          return resolve();
        }
        this.#onLine(text);
      };
      s.on('error', () => {});
    });
  }

  /** Ledung killed: the connection goes away with no goodbye. */
  drop() {
    this.#socket?.destroy();
    this.#socket = null;
  }

  #record(dir, text) {
    // Who the account is stays out of the record.
    const safe = text.replace(/"((?:organization|workspace|customer|user|account)_?(?:id|name)|email)":"[^"]*"/gi, '"$1":"<account>"').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<account>');
    fs.appendFileSync(this.transcript, `${JSON.stringify({ t: Date.now(), dir, text: safe })}\n`);
  }

  #onLine(text) {
    if (text.startsWith('#')) {
      this.#record('host', text);
      if (text.startsWith('#stderr ')) this.stderr.push(text.slice(8));
      if (text.startsWith('#exited ')) {
        this.exited = JSON.parse(text.slice(8));
        for (const w of this.#waiting.values()) w.reject(new Error(`the agent exited: ${text.slice(8, 600)}`));
        this.#waiting.clear();
      }
      return;
    }
    const [seq, , ...rest] = text.split('\t');
    const json = rest.join('\t');
    this.#record('in', json);
    this.#lastSeq = Math.max(this.#lastSeq, Number(seq));
    this.#socket?.write(`#ack ${seq}\n`);
    let msg;
    try {
      msg = JSON.parse(json);
    } catch {
      return; // Not JSON-RPC: noted in the transcript only.
    }
    this.lines.push(msg);
    for (const l of [...this.#listeners]) l(msg);
    if (msg.id !== undefined && !msg.method) {
      const w = this.#waiting.get(msg.id);
      this.#waiting.delete(msg.id);
      if (msg.error) w?.reject(Object.assign(new Error(`${msg.error.code} ${msg.error.message}`), { rpc: msg.error }));
      else w?.resolve(msg.result);
    } else if (msg.id !== undefined) {
      const result = this.o.onRequest?.(msg);
      if (result !== undefined) this.answer(msg.id, result);
    }
  }

  write(obj) {
    const text = JSON.stringify(obj);
    this.#record('out', text);
    this.#socket.write(`${text}\n`);
  }

  call(method, params, ms = 120_000) {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), ms);
      const end = (f) => (v) => (clearTimeout(timer), f(v));
      this.#waiting.set(id, { resolve: end(resolve), reject: end(reject) });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method, params) {
    this.write({ jsonrpc: '2.0', method, params });
  }

  answer(id, result) {
    this.write({ jsonrpc: '2.0', id, ...(result?.error ? { error: result.error } : { result }) });
  }

  waitFor(pred, ms, what) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => (this.#listeners.delete(fn), reject(new Error(`timed out waiting for ${what}`))), ms);
      const fn = (m) => {
        if (!pred(m)) return;
        clearTimeout(timer);
        this.#listeners.delete(fn);
        resolve(m);
      };
      this.#listeners.add(fn);
    });
  }

  /** Ends the agent and its host. */
  async stop() {
    if (!this.#socket) await this.#connect().catch(() => {});
    this.#socket?.write('#stop\n');
    for (let i = 0; i < 80 && this.host.exitCode === null && this.host.signalCode === null; i++) await sleep(100);
    this.drop();
    fs.rmSync(path.dirname(this.spec.pipe), { recursive: true, force: true });
  }
}
