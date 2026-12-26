// A small fake model server for the ACP trial (#843, docs/steps/acp-spike.md): OpenAI-style chat completions on a
// loopback port, so Mistral Vibe runs whole turns with no account. Vibe is pointed at it with its documented
// `[[providers]]` setting. Not part of Ledung.
//
// It holds no state: a prompt carries `[step <name>]`, and the reply is that step's script entry number n, where n is
// how many model replies have come since that prompt. Past the script's end it answers "SAW: <the last tool result>",
// so what reached the model can be read in the agent's own reply.
import http from 'node:http';

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => b.text ?? '').join('') : '');

/** The step and position a request is at. The last user message that names a step counts. */
function place(messages) {
  let at = -1;
  let step = null;
  messages.forEach((m, i) => {
    const hit = m.role === 'user' && /\[step ([\w-]+)\]/.exec(textOf(m.content));
    if (hit) [at, step] = [i, hit[1]];
  });
  const since = messages.slice(at + 1);
  return { step, n: since.filter((m) => m.role === 'assistant').length, results: since.filter((m) => m.role === 'tool').map((m) => textOf(m.content)) };
}

/** Starts it. `scripts`: step name -> [{ text } | { calls: [{ name, args }] } | { hang: ms }]; returns its base URL and every request seen. */
export async function startFakeModel(scripts, { onRequest } = {}) {
  const requests = [];
  let callId = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', async () => {
      if (!req.url.endsWith('/chat/completions')) {
        requests.push({ url: req.url });
        res.writeHead(404).end('{}');
        return;
      }
      const body = JSON.parse(raw);
      const { step, n, results } = place(body.messages);
      requests.push({ url: req.url, step, n, body, auth: req.headers.authorization });
      onRequest?.({ step, n, body });
      const entry = scripts[step]?.[n] ?? { text: `SAW: ${results.at(-1) ?? '(no tool result)'}` };
      if (entry.hang) await new Promise((r) => setTimeout(r, entry.hang));
      if (res.destroyed) return;
      const delta = entry.calls
        ? { role: 'assistant', content: '', tool_calls: entry.calls.map((c, index) => ({ index, id: `call${String(++callId).padStart(5, '0')}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) }
        : { role: 'assistant', content: entry.text ?? 'ok' };
      const usage = { prompt_tokens: 1000, completion_tokens: 20, total_tokens: 1020 };
      const base = { id: 'fake', object: 'chat.completion.chunk', created: 0, model: body.model };
      const finish = entry.calls ? 'tool_calls' : 'stop';
      if (!body.stream) {
        const { tool_calls, ...rest } = delta;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { ...rest, ...(tool_calls ? { tool_calls } : {}) }, finish_reason: finish }], usage }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const chunk of [{ ...base, choices: [{ index: 0, delta, finish_reason: null }] }, { ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage }]) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, requests, close: () => (server.closeAllConnections(), server.close()) };
}
