# The ACP trial's exchanges, as sent

Mistral Vibe 3.2.9, December 26, 2026, on the fake model server unless a heading says otherwise (#843; the findings are in
[../acp-spike.md](../acp-spike.md)). Every line went through Ledung's unchanged session host. Ids are cut short (`…`),
folders are `<spike>`, `<repo>` and `<node>`. Antigravity has none yet: it was not installed.

## Q1: start

`initialize` and `session/new`.

```
client {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"ledung","title":"Ledung","version":"0"}}}
agent  {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{"loadSession":true,"promptCapabilities":{"image":true,"audio":false,"embeddedContext":true},"mcpCapabilities":{"http":true,"sse":false},"sessionCapabilities":{"list":{},"delete":{},"fork":{},"resume":{},"close":{}},"auth":{"logout":{}}},"authMethods":[],"agentInfo":{"name":"@mistralai/mistral-vibe","title":"Mistral Vibe","version":"3.2.9"}}}
client {"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"<spike>/start/ws","mcpServers":[]}}
agent  {"jsonrpc":"2.0","id":2,"result":{"sessionId":"a1b3ebc5-f576-…","modes":{"currentModeId":"ask","availableModes":[{"id":"ask","name":"Ask","description":"Requires approval for tool executions"},{"id":"accept-edits","name":"Accept Edits","description":"Auto-approves file edits only"}]},"configOptions":[{"currentValue":"ask","options":[{"value":"ask","name":"Ask","description":"Requires approval for tool executions"},{"value":"accept-edits","name":"Accept Edits","description":"Auto-approves file edits only"}],"id":"mode","name":"Session Mode","category":"mode","type":"select"},{"currentValue":"fake","options":[{"value":"fake","name":"fake","description":"fake-model","_meta":{"thinking_levels":["off","low","medium","high","max"]}}],"id":"model","name":"Model","category":"model","type":"select"},{"currentValue":"off","options":[{"value":"off","name":"Off"},{"value":"low","name":"Low"},{"value":"medium","name":"Medium"},{"value":"high","name":"High"},{"value":"max","name":"Max"}],"id":"thinking","name":"Thinking","category":"thought_level","type":"select"}],"_meta":{"workspace_trust":{"status":"untrusted","details":null}}}}
```

## Q2: a command in the main session

The request names only the call; what it is stands in the `tool_call` before it.

```
agent  {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"54892a22-8d83-…","update":{"toolCallId":"effect-43860067-fa39-…","title":"bash: touch made-by-shell","kind":"execute","status":"in_progress","rawInput":{"command":"touch made-by-shell"},"_meta":{"tool_name":"bash","effect_kind":"shell"},"sessionUpdate":"tool_call"}}}
agent  {"jsonrpc":"2.0","id":4,"method":"session/request_permission","params":{"sessionId":"54892a22-8d83-…","toolCall":{"toolCallId":"effect-43860067-fa39-…"},"options":[{"optionId":"allow_once","name":"Allow once","kind":"allow_once"},{"optionId":"allow_always","name":"Allow for remainder of this session (commands starting with \"touch\")","kind":"allow_always","_meta":{"required_permissions":[{"scope":"command_pattern","invocation_pattern":"touch made-by-shell","session_pattern":"touch *","label":"touch *"}]}},{"optionId":"allow_always_permanent","name":"Always allow (commands starting with \"touch\")","kind":"allow_always","_meta":{"required_permissions":[{"scope":"command_pattern","invocation_pattern":"touch made-by-shell","session_pattern":"touch *","label":"touch *"}]}},{"optionId":"reject_once","name":"Deny","kind":"reject_once"}]}}
client {"jsonrpc":"2.0","id":4,"result":{"outcome":{"outcome":"selected","optionId":"allow_once"}}}
```

## Q2: a subagent's command

This request carries the call itself.

```
agent  {"jsonrpc":"2.0","id":11,"method":"session/request_permission","params":{"sessionId":"54892a22-8d83-…","toolCall":{"toolCallId":"effect-ff7346bf-f1c7-…","kind":"execute","title":"bash: touch made-by-child","rawInput":{"command":"touch made-by-child"},"_meta":{"tool_name":"bash","effect_kind":"shell"}},"options":[{"optionId":"allow_once","name":"Allow once","kind":"allow_once"},{"optionId":"allow_always","name":"Allow for remainder of this session (commands starting with \"touch\")","kind":"allow_always","_meta":{"required_permissions":[{"scope":"command_pattern","invocation_pattern":"touch made-by-child","session_pattern":"touch *","label":"touch *"}]}},{"optionId":"allow_always_permanent","name":"Always allow (commands starting with \"touch\")","kind":"allow_always","_meta":{"required_permissions":[{"scope":"command_pattern","invocation_pattern":"touch made-by-child","session_pattern":"touch *","label":"touch *"}]}},{"optionId":"reject_once","name":"Deny","kind":"reject_once"}]}}
```

## Q3: Ledung killed while a request waits

The client goes away with no goodbye, attaches again 8 s later, and the unchanged host sends the waiting request once more.

```
agent  {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"7b57f5aa-727c-…","update":{"toolCallId":"effect-c889a58f-4478-…","title":"bash: touch held","kind":"execute","status":"in_progress","rawInput":{"command":"touch held"},"_meta":{"tool_name":"bash","effect_kind":"shell"},"sessionUpdate":"tool_call"}}}
agent  {"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{"sessionId":"7b57f5aa-727c-…","toolCall":{"toolCallId":"effect-c889a58f-4478-…"},"options":[{"optionId":"allow_once","name":"Allow once","kind":"allow_once"},{"optionId":"allow_always","name":"Allow for remainder of this session (commands starting with \"touch\")","kind":"allow_always","_meta":{"required_permissions":[{"scope":"command_pattern","invocation_pattern":"touch held","session_pattern":"touch *","label":"touch *"}]}},{"optionId":"allow_always_permanent","name":"Always allow (commands starting with \"touch\")","kind":"allow_always","_meta":{"required_permissions":[{"scope":"command_pattern","invocation_pattern":"touch held","session_pattern":"touch *","label":"touch *"}]}},{"optionId":"reject_once","name":"Deny","kind":"reject_once"}]}}
agent  {"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{"sessionId":"7b57f5aa-727c-…","toolCall":{"toolCallId":"effect-c889a58f-4478-…"},"options":[{"optionId":"allow_once","name":"Allow once","kind":"allow_once"},{"optionId":"allow_always","name":"Allow for remainder of this session (commands starting with \"touch\")","kind":"allow_always","_meta":{"required_permissions":[{"scope":"command_pattern","invocation_pattern":"touch held","session_pattern":"touch *","label":"touch *"}]}},{"optionId":"allow_always_permanent","name":"Always allow (commands starting with \"touch\")","kind":"allow_always","_meta":{"required_permissions":[{"scope":"command_pattern","invocation_pattern":"touch held","session_pattern":"touch *","label":"touch *"}]}},{"optionId":"reject_once","name":"Deny","kind":"reject_once"}]}}
client {"jsonrpc":"2.0","id":0,"result":{"outcome":{"outcome":"selected","optionId":"allow_once"}}}
agent  {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"7b57f5aa-727c-…","update":{"toolCallId":"effect-c889a58f-4478-…","kind":"execute","status":"completed","rawOutput":{"stdout":"","stderr":"","output":"","truncated":false},"_meta":{"tool_name":"bash","effect_kind":"shell"},"sessionUpdate":"tool_call_update"}}}
agent  {"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn","usage":{"totalTokens":2040,"inputTokens":2000,"outputTokens":40}}}
```

## Q3: the agent killed while a request waits

A new process resumes the session; Vibe sends the waiting request again, before it answers the resume.

```
client {"jsonrpc":"2.0","id":2,"method":"session/resume","params":{"sessionId":"7b57f5aa-727c-…","cwd":"<spike>/restart/ws","mcpServers":[]}}
agent  {"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{"sessionId":"7b57f5aa-727c-…","toolCall":{"toolCallId":"effect-a0e35c18-97fd-…"},"options":[{"optionId":"allow_once","name":"Allow once","kind":"allow_once"},{"optionId":"allow_always","name":"Allow for remainder of this session (commands starting with \"touch\")","kind":"allow_always","_meta":{"required_permissions":[{"scope":"command_pattern","invocation_pattern":"touch held","session_pattern":"touch *","label":"touch *"}]}},{"optionId":"allow_always_permanent","name":"Always allow (commands starting with \"touch\")","kind":"allow_always","_meta":{"required_permissions":[{"scope":"command_pattern","invocation_pattern":"touch held","session_pattern":"touch *","label":"touch *"}]}},{"optionId":"reject_once","name":"Deny","kind":"reject_once"}]}}
client {"jsonrpc":"2.0","id":0,"result":{"outcome":{"outcome":"selected","optionId":"allow_once"}}}
agent  {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"7b57f5aa-727c-…","update":{"toolCallId":"effect-a0e35c18-97fd-…","kind":"execute","status":"completed","rawOutput":{"stdout":"","stderr":"","output":"","truncated":false},"_meta":{"tool_name":"bash","effect_kind":"shell"},"sessionUpdate":"tool_call_update"}}}
```

## Q4: the hook

What Vibe gives the hook on stdin, and what the model is told when the hook denies.

```
stdin  {"session_id": "21cdb41c-65dd-…", "transcript_path": "<spike>/hook-strict-deny/home/.vibe/logs/session/unified/21cdb41c-65dd-…", "cwd": "<spike>/hook-strict-deny/ws", "parent_session_id": null, "hook_event_name": "pre_tool", "tool_name": "file_system.bash", "tool_call_id": "call00001", "tool_input": {"timeout": 120, "command": "touch hook-target"}}
answer {"decision":"deny","reason":"…"}
```

## Q6: a tool of Ledung’s over stdio

`session/new` names the relay; the call asks first.

```
client {"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"<spike>/tools-stdio/ws","mcpServers":[{"name":"ledung","command":"<node>","args":["<repo>/docs/steps/acp-spike/mcp-tool.mjs"],"env":[{"name":"WORD_SOCKET","value":"/tmp/acp-tool-t4eKms/s"},{"name":"WORD_TOKEN","value":"<token>"}]}]}}
agent  {"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"6e817483-adc4-…","update":{"toolCallId":"effect-419a576a-9c07-…","title":"mcp_ledung.ledung_word","kind":"other","status":"in_progress","rawInput":{},"_meta":{"tool_name":"mcp_ledung.ledung_word","effect_kind":"tool"},"sessionUpdate":"tool_call"}}}
agent  {"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{"sessionId":"6e817483-adc4-…","toolCall":{"toolCallId":"effect-419a576a-9c07-…"},"options":[{"optionId":"allow_once","name":"Allow once","kind":"allow_once"},{"optionId":"allow_always","name":"Allow for remainder of this session (every mcp_ledung.ledung_word call)","kind":"allow_always"},{"optionId":"allow_always_permanent","name":"Always allow (every mcp_ledung.ledung_word call)","kind":"allow_always"},{"optionId":"reject_once","name":"Deny","kind":"reject_once"}]}}
```

## Q7: interrupt while a request waits, a second prompt, an unknown session, no sign-in



```
client {"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"9bc09ef8-1388-…"}}
client {"jsonrpc":"2.0","id":1,"result":{"outcome":{"outcome":"cancelled"}}}
agent  {"jsonrpc":"2.0","id":7,"result":{"stopReason":"cancelled","usage":{"totalTokens":1020,"inputTokens":1000,"outputTokens":20}}}
```
```
agent  {"jsonrpc":"2.0","id":9,"error":{"code":-31010,"message":"A prompt is already running in this session. Wait for it to finish or cancel it, then send your message again.","data":null}}
```
```
agent  {"jsonrpc":"2.0","id":4,"error":{"code":-32602,"message":"Session not found: 00000000-0000-…","data":{"session_id":"00000000-0000-…"}}}
```
```
agent  {"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Sign in to Mistral to continue.","data":null}}
```

## Q3 on the real model

The same request from a signed-in session on `mistral-5-0-nano`, answered after the client was killed and attached again.

```
agent  {"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{"sessionId":"f469f34a-2e82-…","toolCall":{"toolCallId":"effect-0a746777-ffe0-…"},"options":[{"optionId":"allow_once","name":"Allow once","kind":"allow_once"},{"optionId":"allow_always","name":"Allow for remainder of this session (commands starting with \"touch\")","kind":"allow_always","_meta":{"required_permissions":[{"scope":"command_pattern","invocation_pattern":"touch held","session_pattern":"touch *","label":"touch *"}]}},{"optionId":"allow_always_permanent","name":"Always allow (commands starting with \"touch\")","kind":"allow_always","_meta":{"required_permissions":[{"scope":"command_pattern","invocation_pattern":"touch held","session_pattern":"touch *","label":"touch *"}]}},{"optionId":"reject_once","name":"Deny","kind":"reject_once"}]}}
client {"jsonrpc":"2.0","id":0,"result":{"outcome":{"outcome":"selected","optionId":"allow_once"}}}
```
