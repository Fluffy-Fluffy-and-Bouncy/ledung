// Claude Code behind the provider interface (issue #578): what the session gives every provider becomes the Agent SDK's
// options, prompts and permission answers exactly as Claude Code took them before, and Ledung's tools are one list that
// Claude Code's server is built from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Options, PermissionResult, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { claudeAnswer, claudeOptions, claudePrompts, claudeProvider } from '../src/providers/claude.ts';
import { PromptQueue, type AgentStart, type PermissionContext } from '../src/providers/provider.ts';
import { ledungToolServer, ledungTools, LEDUNG_SERVER, type ManagerHandlers, type ToolHandlers } from '../src/sessions/tools.ts';
import { helperToolServer, helperTools, type HelperHandlers } from '../src/sessions/helper-tools.ts';
import { tool } from '../src/providers/tools.ts';

const signal = new AbortController().signal;
const IMAGE = { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data: 'AAAA' } };

function handlers(role: 'manager' | 'session'): ToolHandlers {
  return {
    userName: 'Pat',
    role,
    asksWhom: role === 'manager' ? 'Pat' : 'your manager "M"',
    ask: () => { throw new Error('not called'); },
    withdraw: () => '',
    manager: role === 'manager' ? (new Proxy({}, { get: () => () => '' }) as ManagerHandlers) : undefined,
  };
}

/** The tool names a Claude Code tool server registers. */
const registered = (server: ReturnType<typeof ledungToolServer>) =>
  Object.keys((server.instance as unknown as { _registeredTools: Record<string, unknown> })._registeredTools);

/** An AgentStart with stand-ins; `onPermission` and `launch` record what they were given. */
function start(over: Partial<AgentStart> = {}): AgentStart & { asked: [string, Record<string, unknown>, PermissionContext][]; launched: unknown[] } {
  const asked: [string, Record<string, unknown>, PermissionContext][] = [];
  const launched: unknown[] = [];
  return {
    asked,
    launched,
    cwd: '/work',
    model: 'haiku',
    env: { PATH: '/bin' },
    permissionMode: 'default',
    prompts: new PromptQueue(),
    tools: ledungTools(handlers('session')),
    launch: (input) => { launched.push(input); return { stand: 'in' } as never; },
    onPermission: async (toolName, input, context) => {
      asked.push([toolName, input, context]);
      return { behavior: 'allow', updatedInput: input, updatedPermissions: [{ toolName: 'Bash', ruleContent: 'npm test' }] };
    },
    ...over,
  };
}

test("Ledung's answer reaches Claude Code as before: session rules as Claude Code session rules, the rest unchanged", () => {
  const rules = [{ toolName: 'Bash', ruleContent: 'npm run lint' }];
  assert.deepEqual(claudeAnswer({ behavior: 'allow', updatedInput: { command: 'npm run lint' }, updatedPermissions: rules }), {
    behavior: 'allow', updatedInput: { command: 'npm run lint' },
    updatedPermissions: [{ type: 'addRules', rules, behavior: 'allow', destination: 'session' }],
  });
  // Allowed once: the key stays, empty, as the session wrote it.
  assert.deepEqual(claudeAnswer({ behavior: 'allow', updatedInput: { command: 'x' }, updatedPermissions: undefined }), { behavior: 'allow', updatedInput: { command: 'x' }, updatedPermissions: undefined });
  assert.deepEqual(claudeAnswer({ behavior: 'allow', updatedInput: { command: 'x' } }), { behavior: 'allow', updatedInput: { command: 'x' } });
  assert.deepEqual(claudeAnswer({ behavior: 'deny', message: 'No.' }), { behavior: 'deny', message: 'No.' });
  // No rules: nothing to add, as before.
  assert.deepEqual(claudeAnswer({ behavior: 'allow', updatedPermissions: [] }), { behavior: 'allow', updatedPermissions: [] });
});

test("the session's prompts reach Claude Code as user messages: text, images before it, context with no turn", async () => {
  const queue = new PromptQueue();
  queue.push('hello');
  queue.push('look', {}, [IMAGE]);
  queue.push('', {}, [IMAGE]);
  queue.push('$ ls output', { shouldQuery: false });
  const got: SDKUserMessage[] = [];
  for await (const m of claudePrompts(queue)) {
    got.push(m);
    // Closing ends the stream; what is still queued then is dropped, as before.
    if (got.length === 4) queue.close();
  }
  assert.deepEqual(got, [
    { type: 'user', message: { role: 'user', content: 'hello' }, parent_tool_use_id: null },
    { type: 'user', message: { role: 'user', content: [IMAGE, { type: 'text', text: 'look' }] }, parent_tool_use_id: null },
    { type: 'user', message: { role: 'user', content: [IMAGE] }, parent_tool_use_id: null },
    { type: 'user', message: { role: 'user', content: '$ ls output' }, parent_tool_use_id: null, shouldQuery: false },
  ]);
});

test('the options: Claude Code\'s own first, the start\'s values over them, and Ledung\'s server last', async () => {
  const s = start({ effort: 'high', resume: 'abc' });
  const profileServer = { type: 'stdio' as const, command: 'other' };
  const o = await claudeOptions(s, {
    options: {
      settings: { a: 1 } as Options['settings'],
      // A profile that names Ledung's server or the start's values is overruled, as before.
      mcpServers: { other: profileServer, [LEDUNG_SERVER]: profileServer },
      ...({ model: 'opus', cwd: '/elsewhere' } as object),
    },
  });
  assert.equal(o.cwd, '/work');
  assert.equal(o.model, 'haiku');
  assert.equal(o.effort, 'high');
  assert.equal(o.resume, 'abc');
  assert.equal(o.permissionMode, 'default');
  assert.deepEqual(o.env, { PATH: '/bin' });
  assert.deepEqual(o.settings, { a: 1 });
  assert.deepEqual(Object.keys(o.mcpServers!), ['other', LEDUNG_SERVER]);
  assert.equal(o.mcpServers!.other, profileServer);
  assert.notEqual(o.mcpServers![LEDUNG_SERVER], profileServer, "Ledung's own server, not the profile's");
  assert.deepEqual(registered(o.mcpServers![LEDUNG_SERVER] as never), s.tools.tools.map((t) => t.name));

  // No effort asked: the key is left out, so Claude Code takes its own default (#202).
  assert.equal('effort' in await claudeOptions(start(), { options: {} }), false);
});

test("a permission request goes to the start's handler, and its answer comes back in Claude Code's form", async () => {
  const s = start();
  const o = await claudeOptions(s, { options: {} });
  const suggestions = [{ type: 'addRules' as const, rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow' as const, destination: 'session' as const }];
  const result: PermissionResult | null = await o.canUseTool!('Bash', { command: 'npm test' }, { signal, toolUseID: 'tu-1', suggestions } as never);
  assert.equal(s.asked.length, 1);
  const [name, input, context] = s.asked[0]!;
  assert.equal(name, 'Bash');
  assert.deepEqual(input, { command: 'npm test' });
  assert.equal(context.toolUseID, 'tu-1');
  assert.deepEqual(context.suggestions, suggestions, "Claude Code's suggestions reach the session");
  assert.deepEqual(result, {
    behavior: 'allow', updatedInput: { command: 'npm test' },
    updatedPermissions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow', destination: 'session' }],
  });
});

test("the SDK's spawn goes to the start's launch, and the tool server is made through the session's hook", async () => {
  const s = start();
  let builds = 0;
  const o = await claudeOptions(s, { options: {}, toolServer: async (build) => { build(); builds++; return build(); } });
  assert.equal(builds, 1, 'the hook ran once and may build more than one server');
  const spawn = { command: 'claude', args: ['--x'], cwd: '/work', env: { PATH: '/bin' }, signal };
  assert.deepEqual(o.spawnClaudeCodeProcess!(spawn), { stand: 'in' });
  assert.deepEqual(s.launched, [spawn]);
});

test('the provider opens the query with the options and the prompts, and drives it through the connection', async () => {
  const s = start();
  const calls: string[] = [];
  let opened: { prompt: AsyncIterable<SDKUserMessage>; options: Options } | undefined;
  const stand = {
    async *[Symbol.asyncIterator]() { yield { type: 'system', subtype: 'init' }; },
    interrupt: async () => { calls.push('interrupt'); },
    setModel: async (m: string) => { calls.push(`model ${m}`); },
    applyFlagSettings: async (f: unknown) => { calls.push(`flags ${JSON.stringify(f)}`); },
    setPermissionMode: async (m: string) => { calls.push(`mode ${m}`); },
    close: () => { calls.push('close'); },
  };
  const agent = await claudeProvider.start(s, { options: {}, query: ((args: typeof opened) => { opened = args; return stand; }) as never });
  assert.equal(agent.provider, 'claude');
  assert.equal(opened!.options.cwd, '/work');
  s.prompts.push('hi');
  const first = await opened!.prompt[Symbol.asyncIterator]().next();
  assert.deepEqual(first.value, { type: 'user', message: { role: 'user', content: 'hi' }, parent_tool_use_id: null });
  const messages: unknown[] = [];
  for await (const m of agent.messages) messages.push(m);
  assert.deepEqual(messages, [{ type: 'system', subtype: 'init' }]);
  await agent.interrupt();
  await agent.setModel('opus');
  await agent.setEffort('low');
  await agent.setPermissionMode('plan');
  agent.close();
  assert.deepEqual(calls, ['interrupt', 'model opus', 'flags {"effortLevel":"low"}', 'mode plan', 'close']);
});

test("Ledung's tools are one list: Claude Code's server registers exactly the list's tools, for sessions, managers and the helper", () => {
  for (const role of ['session', 'manager'] as const) {
    const set = ledungTools(handlers(role));
    assert.equal(set.name, LEDUNG_SERVER);
    assert.ok(set.tools.some((t) => t.name === 'ask_user'), `${role}: ask_user listed`);
    assert.deepEqual(registered(ledungToolServer(handlers(role))), set.tools.map((t) => t.name), role);
  }
  const helper = new Proxy({}, { get: () => () => '' }) as HelperHandlers;
  assert.deepEqual(registered(helperToolServer('Pat', helper)), helperTools('Pat', helper).tools.map((t) => t.name));
  assert.ok(helperTools('Pat', helper).tools.some((t) => t.name === 'reply'));
});

test("a tool's handler is the definition's own, callable without Claude Code", async () => {
  const t = tool('echo', 'Echo.', {}, async () => ({ content: [{ type: 'text', text: 'hi' }] }));
  assert.deepEqual(await t.handler({}, undefined), { content: [{ type: 'text', text: 'hi' }] });
  const withdraw = ledungTools({ ...handlers('session'), withdraw: (id: number) => `withdrew ${id}` }).tools.find((x) => x.name === 'withdraw_question')!;
  assert.deepEqual(await withdraw.handler({ id: 7 } as never, undefined), { content: [{ type: 'text', text: 'withdrew 7' }] });
});
