// The small program an ACP agent starts as Ledung's MCP server (issue #844, acp-tools.ts): it passes lines between the
// agent and Ledung's socket. When Ledung restarts it connects again and sends once more every request that has no answer
// yet, so a tool call that was under way still ends. It ends with its agent.
import net from 'node:net';
import readline from 'node:readline';
import { TOOLS_SOCKET_VAR, TOOLS_TOKEN_VAR } from './acp-agents.ts';

const socketPath = process.env[TOOLS_SOCKET_VAR] ?? '';
const token = process.env[TOOLS_TOKEN_VAR] ?? '';
/** Requests of the agent's without an answer, by id, in order. */
const open = new Map<string, string>();
/** Lines with no answer to wait for that came while Ledung was away. */
let missed: string[] = [];
let socket: net.Socket | null = null;

function connect(): void {
  const s = net.connect(socketPath);
  s.on('connect', () => {
    socket = s;
    s.write(`${token}\n`);
    for (const line of [...missed.splice(0), ...open.values()]) s.write(`${line}\n`);
  });
  readline.createInterface({ input: s }).on('error', () => {}).on('line', (line) => {
    try {
      const m = JSON.parse(line);
      if (m.id !== undefined && m.method === undefined) open.delete(JSON.stringify(m.id));
    } catch {
      return;
    }
    process.stdout.write(`${line}\n`);
  });
  s.on('error', () => {});
  s.on('close', () => {
    if (socket === s) socket = null;
    setTimeout(connect, 300);
  });
}
connect();

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let m: { id?: unknown; method?: unknown };
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.id !== undefined && m.method !== undefined) open.set(JSON.stringify(m.id), line);
  else if (!socket) missed.push(line);
  socket?.write(`${line}\n`);
}).on('close', () => process.exit(0));
