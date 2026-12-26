// The ACP trial's stand-in for Ledung's own tools (#843, docs/steps/acp-spike.md Q6): an MCP server with one tool,
// `ledung_word`, over stdio or streamable HTTP. Not part of Ledung.
//
// Over stdio it is a relay, as Ledung would have it: the agent starts it, and it asks "Ledung" (the trial) over a Unix
// socket in a folder only this user can open, with a token from its environment. No port is opened.
//   WORD_SOCKET=<socket> WORD_TOKEN=<token> node mcp-tool.mjs
import http from 'node:http';
import net from 'node:net';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

const TOOL = { name: 'ledung_word', description: "Returns Ledung's word of the day. Takes no arguments.", inputSchema: { type: 'object', properties: {} } };

/** The answer to one MCP message, or null for a notification. `word()` gives the tool's result. */
async function reply(m, word) {
  if (m.id === undefined) return null;
  const ok = (result) => ({ jsonrpc: '2.0', id: m.id, result });
  if (m.method === 'initialize') return ok({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'ledung-trial', version: '0' } });
  if (m.method === 'tools/list') return ok({ tools: [TOOL] });
  if (m.method === 'ping') return ok({});
  if (m.method === 'tools/call') return ok({ content: [{ type: 'text', text: await word() }] });
  return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no such method' } };
}

/** The HTTP form, in the trial's own process: a loopback port that answers only with the token. */
export async function startHttp(token, word) {
  const seen = { withToken: 0, refused: 0, sockets: new Set() };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', async () => {
      if (req.headers.authorization !== `Bearer ${token}`) return seen.refused++, res.writeHead(401).end();
      seen.withToken++;
      if (req.method !== 'POST') return res.writeHead(405).end();
      const answer = await reply(JSON.parse(raw), word);
      if (!answer) return res.writeHead(202).end();
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, seen, close: () => (server.closeAllConnections(), server.close()) };
}

/** "Ledung's" end of the stdio relay's socket: `<token>\n` in, the word out. */
export async function startSocket(file, token, word) {
  const server = net.createServer((s) => {
    s.on('error', () => {});
    readline.createInterface({ input: s }).on('error', () => {}).on('line', async (t) => s.end(t === token ? await word() : 'refused'));
  });
  await new Promise((r) => server.listen(file, r));
  return { close: () => server.close() };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const ask = () => new Promise((resolve) => {
    let got = '';
    const s = net.createConnection(process.env.WORD_SOCKET, () => s.write(`${process.env.WORD_TOKEN}\n`));
    s.on('data', (d) => (got += d)).on('end', () => resolve(got)).on('error', (e) => resolve(`no Ledung: ${e.code}`));
  });
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const answer = await reply(JSON.parse(line), ask);
    if (answer) process.stdout.write(`${JSON.stringify(answer)}\n`);
  }
}
