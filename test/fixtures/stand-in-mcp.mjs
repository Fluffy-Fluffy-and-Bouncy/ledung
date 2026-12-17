// A stand-in MCP server over stdio (issue #610), for test/codex-mcp-real.test.ts: one tool, `echo`, which answers
// "echo: <text>". It notes each start and each call in STANDIN_LOG, so a test can tell whether a call ran.
import fs from 'node:fs';
import readline from 'node:readline';

const log = (line) => process.env.STANDIN_LOG && fs.appendFileSync(process.env.STANDIN_LOG, `${line}\n`);
log(`start ${process.pid}`);
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.method === 'initialize') {
    send({ id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'stand-in', version: '1.0.0' } } });
  } else if (m.method === 'tools/list') {
    send({ id: m.id, result: { tools: [{ name: 'echo', description: 'Echoes the text it is given.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } });
  } else if (m.method === 'tools/call') {
    log(`call ${JSON.stringify(m.params?.arguments ?? {})}`);
    send({ id: m.id, result: { content: [{ type: 'text', text: `echo: ${m.params?.arguments?.text ?? ''}` }] } });
  } else if (m.id !== undefined) {
    send({ id: m.id, result: {} });
  }
});
