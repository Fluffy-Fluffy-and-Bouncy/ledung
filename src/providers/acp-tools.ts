// Ledung's tools for an ACP agent (issue #844; the trial's Q6): the agent starts a small relay (acp-tools-main.ts) as an
// MCP server over stdio, and the relay talks to a Unix socket of Ledung's, so no port is opened. The socket is in a
// folder only this user can open, and the relay must give the session's token first, as other programs of the same user
// can reach the folder. Both are kept with the session, so a Ledung that restarted listens at the same place and the
// relay finds it again.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { writeFileSafely } from '../platform/safe-write.ts';
import { claudeToolServer } from './claude.ts';
import { ACP_TOOL_SERVER, TOOLS_SOCKET_VAR, TOOLS_TOKEN_VAR } from './acp-agents.ts';
import type { AcpMcpServer } from './acp.ts';
import type { PermissionHandler } from './provider.ts';
import type { LedungToolSet } from './tools.ts';

interface Place {
  socket: string;
  token: string;
}

/** Where the session's socket is and its token, from its file; made new when there is none. */
function placeOf(file: string): Place {
  try {
    const p = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof p?.socket === 'string' && typeof p.token === 'string' && p.token) return p;
  } catch {
    // None yet.
  }
  if (process.platform === 'win32') {
    // A name nobody can guess, as every program can see the names there are; who may open it is set by `ownPipe`.
    return kept(file, { socket: `\\\\.\\pipe\\ledung-tools-${crypto.randomBytes(16).toString('hex')}`, token: crypto.randomBytes(32).toString('hex') });
  }
  // Unix socket paths are limited to about 100 characters, so not under the (long) data folder.
  const dir = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'ledung-tools-'));
  return kept(file, { socket: path.join(dir, 's'), token: crypto.randomBytes(32).toString('hex') });
}

function kept(file: string, place: Place): Place {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSafely(file, JSON.stringify(place), { mode: 0o600 });
  return place;
}

/** The socket's folder, made again when the system cleaned it away; one that isn't only this user's is refused. */
function ownFolder(dir: string): void {
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  const s = fs.lstatSync(dir);
  if (!s.isDirectory() || s.uid !== process.getuid?.() || (s.mode & 0o077) !== 0) throw new Error(`The folder of Ledung's tools for this session, ${dir}, is not only yours, so Ledung does not use it.`);
}

const same = (a: string, b: string) => {
  const [x, y] = [a, b].map((s) => crypto.createHash('sha256').update(s).digest());
  return crypto.timingSafeEqual(x!, y!);
};

/** The tools with the session's gate before each: a call it refuses is answered with why and doesn't run. */
function gated(set: LedungToolSet, gate: PermissionHandler, note?: (tool: string) => string | undefined): LedungToolSet {
  return {
    ...set,
    tools: set.tools.map((t) => ({
      ...t,
      async handler(args: never, extra: unknown) {
        const name = `mcp__${set.name}__${t.name}`;
        const { signal, requestId } = (extra ?? {}) as { signal?: AbortSignal; requestId?: unknown };
        const answer = await gate(name, args as Record<string, unknown>, {
          signal: signal ?? new AbortController().signal, requestId: `acp-tool:${String(requestId ?? crypto.randomUUID())}`, choices: { session: false, denyEndsTurn: false },
        });
        if (answer.behavior === 'deny') return { content: [{ type: 'text' as const, text: answer.message.trim() || `Ledung did not run ${t.name}.` }], isError: true };
        const r = await t.handler(args, extra);
        const more = note?.(name);
        return more ? { ...r, content: [...r.content, { type: 'text' as const, text: more }] } : r;
      },
    })),
  };
}

/** Ledung's end: listens for the session's relay and serves it the tools. */
export class AcpToolServer {
  /** What the agent is told to start. */
  readonly server: AcpMcpServer;
  /** The folder of the socket, for the session's sandbox and for its end. */
  readonly folder: string;
  private readonly file: string;
  private readonly listener: net.Server;
  private readonly sockets = new Set<net.Socket>();

  private constructor(file: string, place: Place, entry: string, set: LedungToolSet) {
    this.file = file;
    this.folder = path.dirname(place.socket);
    this.server = {
      name: ACP_TOOL_SERVER, command: process.execPath, args: [entry],
      env: [{ name: TOOLS_SOCKET_VAR, value: place.socket }, { name: TOOLS_TOKEN_VAR, value: place.token }],
    };
    this.listener = net.createServer((socket) => this.serve(socket, place.token, set));
  }

  /** `ownPipe`: on Windows, makes the pipe this user's alone (vibe-windows.ts). `file`: where the session's socket and token are kept; `entry`: the relay's script. */
  static async open(o: { file: string; entry: string; tools: LedungToolSet; gate: PermissionHandler; note?: (tool: string) => string | undefined; ownPipe?: (pipe: string) => Promise<void> }): Promise<AcpToolServer> {
    const place = placeOf(o.file);
    const pipe = process.platform === 'win32';
    if (pipe && !o.ownPipe) throw new Error("Ledung's tools for an agent need a pipe of their own on Windows");
    if (!pipe) {
      ownFolder(path.dirname(place.socket));
      // Left by the Ledung before this one.
      fs.rmSync(place.socket, { force: true });
    }
    const s = new AcpToolServer(o.file, place, o.entry, gated(o.tools, o.gate, o.note));
    await new Promise<void>((resolve, reject) => {
      s.listener.once('error', reject);
      s.listener.listen(place.socket, () => resolve());
    });
    s.listener.on('error', (e) => console.error(`Ledung's tools for an agent: ${e.message}`));
    s.listener.unref();
    // Node lets everyone read a pipe it makes. Until this is done nobody but the relay knows the token, without which it says nothing.
    if (pipe) await o.ownPipe!(place.socket).catch((e: unknown) => { s.close(true); throw new Error(`Ledung could not keep its tools for this session to you alone (${(e as Error).message})`); });
    return s;
  }

  private serve(socket: net.Socket, token: string, set: LedungToolSet): void {
    this.sockets.add(socket);
    socket.on('error', () => {});
    let transport: { onmessage?: (m: unknown) => void; onclose?: () => void } | null = null;
    let trusted = false;
    const pending: unknown[] = [];
    readline.createInterface({ input: socket }).on('error', () => {}).on('line', (line) => {
      if (!trusted) {
        // The token first; anything else is not the session's relay.
        if (!same(line, token)) return void socket.destroy();
        trusted = true;
        // A server takes one connection, so each relay that connects gets its own.
        const t = {
          start: async () => {},
          send: async (m: unknown) => { socket.write(`${JSON.stringify(m)}\n`); },
          close: async () => { socket.destroy(); },
        } as { onmessage?: (m: unknown) => void; onclose?: () => void };
        claudeToolServer(set).instance.connect(t as never).then(() => {
          transport = t;
          for (const m of pending.splice(0)) t.onmessage?.(m);
        }, () => socket.destroy());
        return;
      }
      try {
        const m = JSON.parse(line);
        if (transport) transport.onmessage?.(m);
        else pending.push(m);
      } catch {
        // Not a message.
      }
    });
    socket.on('close', () => {
      this.sockets.delete(socket);
      transport?.onclose?.();
    });
  }

  /** Stops listening. `forGood`: the agent has ended too, so its place goes; otherwise its relay finds the next Ledung there. */
  close(forGood: boolean): void {
    this.listener.close();
    for (const s of this.sockets) s.destroy();
    if (!forGood) return;
    if (process.platform !== 'win32') fs.rmSync(this.folder, { recursive: true, force: true });
    fs.rmSync(this.file, { force: true });
  }
}
