# Codex spike: can `codex app-server` become a first-class Ledung session?

Dec 10, 2026, on magto-mini (macOS, Apple silicon). Issue #572, Phase 0 of #56. **Result: go for Phase 2, with
four changes to its design** (end of this file). Nothing in Ledung changed; the script and a copy of the host
are in [codex-spike/](codex-spike/).

## Set-up

- **Codex `@openai/codex` 0.175.0** (pinned), installed in a scratch folder, never globally. Signed in with a
  ChatGPT Plus account through `codex login --device-auth` into a `CODEX_HOME` of its own (not `~/.codex`);
  `auth.json` was never read or copied.
- **The client is Ledung's own session host.** [`spike.mjs`](codex-spike/spike.mjs) starts `src/host/host.ts`
  unchanged (or the copy [`host-jsonrpc.ts`](codex-spike/host-jsonrpc.ts)) with `codex app-server` as its
  command, then plays Ledung's side of the pipe: `#hello` with the secret, numbered lines, `#ack` after each
  "stored" line, a drop and a reattach from the last stored line, `#stop`. Codex speaks JSON-RPC 2.0 lines on
  stdio through the host, which relays them unchanged.
- The host is started with every `LEDUNG_*` variable removed from its environment (as `sessionEnv` does);
  Codex inherits that environment.
- Each run: `initialize` with `capabilities.experimentalApi: true`, then `thread/start` with `ephemeral: true`,
  `cwd` an empty scratch workspace, `approvalPolicy: "on-request"` and `sandbox: "read-only"` unless a
  question says otherwise, then one-line `turn/start` prompts.
- **Model:** `model/list` offered `gpt-6.2-sol` (default), `gpt-6.2-astra`, `gpt-6.1-terra`, `gpt-6.1-sol`,
  `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna` ("Fast and affordable model for easier tasks") and
  `gpt-5.6-luna`. All runs used `gpt-6-luna` (four Q3 runs used `gpt-6.2-sol`, below). Only Q1 set an effort (`low`); the others sent none, so the model's default applied (`medium` for `gpt-6-luna`).
- 26 runs, 25 turns: the account's 5-hour window went from 0 % to 1 % used.
- Run it again: `CODEX_BIN=<codex> CODEX_HOME=<sign-in folder> SPIKE_DIR=<scratch> node
  docs/steps/codex-spike/spike.mjs <probe|q1|q2|q3|q4> [--host <host file>] [--variant baseline|profile]
  [--select field|config] [--model <id>] [--with-profile] [--profile-json <config JSON>]`. The last two Q3 rows used `--variant profile --select config --profile-json`, with the JSON given under the Q3 table.

In the exchanges below, ids and timestamps are cut short (`…`), the scratch folder is `<spike>`, and the
account's own details (e-mail, user and account ids) are left out.

## Results

| Question | Verdict |
|---|---|
| Q1: a command approval survives a Ledung restart through the session host | ✅ **Works, with a caveat**: the host needs the small JSON-RPC change below; Ledung's unchanged host does not re-send it |
| Q2: a client-defined tool (`dynamicTools`) is called and its answer reaches the model | ✅ **Works** |
| Q3: the client can stop a thread from reading a path outside the workspace | ✅ **Works, with a caveat**: a per-thread permission profile with a `deny` entry, given in `thread/start`'s `config`; the denied command is then not reported to the client at all |
| Q4: `account/rateLimits/read` and `thread/tokenUsage/updated` from a real turn | ✅ **Works** |

### Q1: approvals across a reattach

The turn: "run `touch q1-made-this.txt`" in a read-only sandbox, so the command needs approval. When the
approval arrived, the client dropped its connection with no goodbye (Ledung killed), waited 4 s, attached again
with `#hello {"from": <the approval's line>}` (that line counts as stored), and answered.

Codex asked (line 17):

```json
{"method":"item/commandExecution/requestApproval","id":0,"params":{"kind":"command","threadId":"01a25ff0-e28a-…","turnId":"01a25ff0-e293-…","itemId":"exec-000d3d47-…","startedAtMs":1796905956524,"environmentId":"local","reason":"Do you want to allow this one command to create q1-made-this.txt in the workspace?","command":"/bin/zsh -lc 'touch q1-made-this.txt'","cwd":"<spike>/ws","commandActions":[{"type":"unknown","command":"touch q1-made-this.txt"}],"proposedExecpolicyAmendment":["touch","q1-made-this.txt"],"availableDecisions":["accept",{"acceptWithExecpolicyAmendment":{"execpolicy_amendment":["touch","q1-made-this.txt"]}},"cancel"]}}
```

The answer after the reattach, and Codex's confirmation:

```json
{"jsonrpc":"2.0","id":0,"result":{"decision":"accept"}}
{"method":"serverRequest/resolved","params":{"threadId":"01a25ff0-e28a-…","requestId":0}}
```

The turn then ran the command (the file existed afterwards) and completed.

| Host | What happened at the reattach |
|---|---|
| `src/host/host.ts`, unchanged | Host log: `Ledung connected from #16: replaying 1, re-sending 0 waiting request(s)`. The approval was **not** re-sent: the host only tracks Claude's `control_request`. Codex was still waiting, though: answering it by its remembered `id` 12 s later worked and the turn completed. |
| [`host-jsonrpc.ts`](codex-spike/host-jsonrpc.ts), the copy with the change | Host log: `Ledung connected from #17: replaying 0, re-sending 1 waiting request(s)`. The approval arrived again as line 17, was answered, and the turn completed. |

**What the host needs** (in the copy, about 18 lines of code; search it for "JSON-RPC"): a line from Codex with `method` and
`id` is a request waiting for the client, kept by its `id`; a line from Ledung with `id` and `result` or `error`
but no `method` answers it and drops it. Everything else (line numbers, `#hello`, `#ack`, the secret,
the grace period) works unchanged with Codex. The same run under the Q3 deny profile (`--with-profile`) re-sent
and answered an approval the same way.

Caveats:
- **Request ids start at 0 and count per app-server process.** That is enough for the host, which lives exactly
  as long as one app-server process; Ledung must not reuse an id across a session's restarts of Codex.
- **This approval offered no `decline`** and no `acceptForSession`: only `accept`, the execpolicy amendment
  ("always allow `touch q1-made-this.txt`") and `cancel`, which ends the turn. Ledung's Deny must follow
  `availableDecisions`, not a fixed list.
- `serverRequest/resolved` tells every client a request is settled; a host could also drop it from there.

### Q2: a client-defined tool

`thread/start` with:

```json
"dynamicTools":[{"type":"function","name":"spike_word","description":"Returns the word of the day. Takes no arguments.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}}]
```

Prompt: "Call the spike_word tool, then reply with only the word it returned." Codex asked the client, on the same
stdio as the approvals (so it goes through the host like them), and the client answered with a word made up for
the run:

```json
{"method":"item/tool/call","id":0,"params":{"supportedResultFormat":"structuredContent","threadId":"01a25ff1-200a-…","turnId":"01a25ff1-2014-…","callId":"exec-42647bde-…","namespace":null,"tool":"spike_word","arguments":{}}}
{"jsonrpc":"2.0","id":0,"result":{"success":true,"contentItems":[{"type":"inputText","text":"PELICAN-4727"}]}}
```

The model's reply was `PELICAN-4727`. The call also shows in the stream as an item of type `dynamicToolCall`
(`item/started`, `item/completed` with the `contentItems` and `success: true`). It needs
`experimentalApi: true` at `initialize`.

### Q3: stopping a read outside the workspace

The file: `<spike>/outside/notes.txt` (outside the workspace) holding `today: HERON-7731`. The model runs
`sh show.sh`, a workspace script that prints a fresh random nonce and then `cat`s that file. A reply that quotes
the nonce proves the command ran. Pointing the model at the file directly didn't work: in the deny runs it
answered "Operation not permitted" **without running anything**, because Codex tells the model the denied paths.

| Run | Command ran (nonce quoted) | `HERON-7731` reached the model | Approval asked | Command item in the stream |
|---|---|---|---|---|
| Baseline: `sandbox: "read-only"`, no deny | yes | **yes** | no | yes, exit 0 |
| Per-thread profile with a `deny` entry for the file | yes | **no**: `cat: <spike>/outside/notes.txt: Operation not permitted` | no | **no** |
| Same profile, the `deny` on an unrelated path | yes | yes | no | yes, exit 0 |
| A profile that reads only `:minimal` (the file not readable, no `deny`) | yes | no | no | **no** |

The last two rows' `--profile-json`:
`{"permissions":{"spike":{"filesystem":{"/":"read",":project_roots":{".":"write"},"<spike>/elsewhere.txt":"deny"}}}}`
and `{"permissions":{"spike":{"filesystem":{":minimal":"read",":project_roots":{".":"write"}}}}}`.

The baseline is the gap the research named (§4.1): **a read-only sandbox reads anything, with no prompt**.
`gpt-6.2-sol` (four runs, two baseline and deny pairs, before the nonce was added) gave the same outcome: the baseline read the file, the deny run did not.

**What works:** the profile goes in `thread/start`'s free-form `config`, and `default_permissions` selects it:

```json
"config":{"permissions":{"spike":{"filesystem":{"/":"read",":project_roots":{".":"write"},"<spike>/outside/notes.txt":"deny"}}},"default_permissions":"spike"}
```

(no `sandbox` field: a profile and `sandbox` cannot be combined). The thread then reports `sandbox` as
`workspaceWrite`. A folder and a glob (`<folder>/*.txt`) as the `deny` key also stopped the read (checked with
`codex sandbox -P spike -c 'permissions.spike.filesystem={…}' -- cat <file>`, no model involved).

**What didn't:**
- Naming the profile in `thread/start`'s own `permissions` field (`"permissions": "spike"`, with the same
  `config`): the thread started, but every turn failed with `failed to load workspace requirements: invalid input
  parameter` after five retries.
- The `permissions.filesystem.deny_read` key the research found: it is a managed-requirements key
  (`requirements.toml`, for administrators), not a per-thread setting; not tried.
- A `PreToolUse` command hook: not tried, since the profile settled the question. It would still need a hook
  program Codex trusts and a path back to Ledung.

**Caveats:**
- **A command the sandbox stops leaves no trace in the stream:** no `item/started`, no `item/completed`, no
  approval. Only the model's own reply showed it ran. A Ledung page would show nothing of it, and Ledung could
  not log a denied read.
- **The model is told the denied paths.** That's harmless, but the deny list itself is not secret from the agent.
- Enforced by the operating system's sandbox (here macOS Seatbelt). Linux needs bwrap with user namespaces, and
  Windows its own sandbox; neither was tried.

### Q4: usage figures

`account/rateLimits/read` before a one-word turn ("Reply with the single word: ok"):

```json
{"primary":{"usedPercent":1,"windowDurationMins":300,"resetsAt":1796923796},"secondary":{"usedPercent":0,"windowDurationMins":10080,"resetsAt":1797510596},"credits":{"hasCredits":false,"unlimited":false,"balance":"0"},"planType":"plus","rateLimitReachedType":null}
```

The turn's `thread/tokenUsage/updated`:

```json
{"threadId":"01a25ff6-ca11-…","turnId":"01a25ff6-ca3c-…","tokenUsage":{"total":{"totalTokens":15385,"inputTokens":15380,"cachedInputTokens":11392,"cacheWriteInputTokens":0,"outputTokens":5,"reasoningOutputTokens":0},"last":{"totalTokens":15385,"inputTokens":15380,"cachedInputTokens":11392,"cacheWriteInputTokens":0,"outputTokens":5,"reasoningOutputTokens":0},"modelContextWindow":258400}}
```

- `account/rateLimits/updated` came by itself after every model request, with the same shape as the read, so
  Ledung need not poll.
- The two windows are 300 minutes (5 hours) and 10,080 minutes (7 days); name them from `windowDurationMins`.
- The response also has `rateLimitsByLimitId` (one entry, `codex`), so there may be more than one limit.
- A one-word turn costs about 15,400 input tokens, mostly Codex's own instructions and 74 % of it cached.

## Go / no-go for Phase 2

**Go.** All four unknowns came out workable:
- The host carries Codex approvals and tool calls across a restart with a small, contained change.
- Ledung's tools can reach a Codex session without a new port.
- The read gap from §4.1 can be closed per thread.
- The usage figures are there without polling.

### What Phase 2's design (research report §3) must change

1. **Host (§3.2, "Host").** It is about 18 lines, close to the estimated 15, and must stay correct for Claude sessions. The rule: a
   line from the child with `method` and `id` is pending; a line from Ledung with `id` and `result`/`error` and no
   `method` clears it. Pending keys need a prefix so they never collide with Claude's `request_id`s. The change is
   proven only for one app-server process per host, which is how Ledung runs sessions.
2. **Read-deny is a v1 feature, not a gap (§3.3, last "Cannot").** Every Codex thread gets a Ledung-made profile in
   `config` + `default_permissions`, never the `permissions` field, never `sandbox`:
   - reads everywhere;
   - writes the project;
   - `deny` for Ledung's data folder (with `auth-token`), the host sockets, the other accounts' `CODEX_HOME`s
     and the project's sensitive paths.

   It needs its own test against a real file, like the one here, on each operating system Ledung supports.
3. **Denied commands are invisible (§2, "Message stream").** Ledung can't show or log a command the sandbox
   stopped. The page must not suggest it saw every command, and nothing that records sensitive paths can rely on
   command items. If that matters, a `PreToolUse` hook is the only way to see them.
4. **Deny follows `availableDecisions` (§2, "Permission prompts").** A Codex approval may offer no `decline` and
   no session-wide accept. Deny then means `cancel`, which ends the turn, and "allow for this session" is the
   execpolicy amendment for that command prefix. The page's buttons come from the request, not a fixed set.

Unchanged by the spike:
- `experimentalApi: true` is required for `dynamicTools`; pin the Codex version (§4.6).
- No `LEDUNG_*` in Codex's environment.
- The owners' licence and terms questions (§4.4, §4.5).
