# ACP trial: can Mistral Vibe and Google's Antigravity CLI become Ledung sessions?

December 26, 2026, on a Mac with an Apple chip. Issue #843; the findings feed #844 (one shared ACP connection).
**Result: go for Mistral Vibe as a worker, with the conditions at the end. Antigravity stays undecided until it has
run once: installing it accepts Google's terms, which only a person may do.** Nothing in Ledung changed.

- [Set-up](#set-up) · [Verdicts](#verdicts) · [Findings per question](#findings-per-question)
- [Part B: what to do first, and what it costs](#part-b-what-to-do-first-and-what-it-costs)
- [Go or no-go](#go-or-no-go) · [What the shared ACP provider must do](#what-the-shared-acp-provider-must-do)

## Set-up

| | Mistral Vibe | Antigravity CLI |
|---|---|---|
| Version | 3.2.9, macOS arm64 wheel, hash checked; Python 3.12.16 | 1.6.4 is pinned in the script; **not downloaded** |
| Command | `vibe-acp` | `agy acp` |
| How it was judged | Ran, on a fake model server | Its documentation and terms only |
| Protocol | ACP version 1, JSON-RPC lines on stdio | The same, by its documentation |

- **The client is Ledung's own session host**, `src/host/host.ts`, unchanged.
  [`acp-client.mjs`](acp-spike/acp-client.mjs) starts the agent through it and plays Ledung's side of the pipe.
- **The model is a small fake server** ([`fake-model.mjs`](acp-spike/fake-model.mjs)). Vibe's documented `[[providers]]`
  setting takes any address, so whole turns run without an account. The server says which tool to call; what Vibe
  does with that call is Vibe's own code. So these results show what Vibe allows, not how Mistral's models behave.
- **Every run has its own home folder** and an environment with only named variables. The macOS Keychain was kept out
  of reach with `VIBE_TEST_DISABLE_KEYRING=1`, a variable from Vibe's source rather than its documentation.
- **Settings:** approval mode `ask`, the mode that asks nothing switched off (`enable_auto_approve = false`), telemetry
  and update checks off ([`agents.mjs`](acp-spike/agents.mjs)).
- Exact exchanges are in [`exchanges.md`](acp-spike/exchanges.md).

**Run Part A again**, no account needed, about two minutes including the install:

```
bash docs/steps/acp-spike/partb.sh vibe --fake
```

Everything lands in `.test/acp-trial` in the repository (about 700 MB). Delete that folder to remove it; Vibe makes some
of its folders read-only, so run `chmod -R u+w .test/acp-trial` first.

## Verdicts

"Needs an account" names the step that settles it: `bash docs/steps/acp-spike/partb.sh agy <step>`. For Antigravity it
also means a person's yes to its terms.

| Question | Mistral Vibe 3.2.9 | Antigravity CLI 1.6.4 |
|---|---|---|
| Q1 Starts through Ledung's host, no `LEDUNG_*` | **Works** | Needs an account: `start` |
| Q2 Which calls ask | **Works with a caveat**: some reads and commands never ask | Needs an account: `asks` |
| Q3 A waiting request survives a restart | **Works**, the host needs no change | Needs an account: `restart` |
| Q4 The agent's own hook as a second gate | **Works**, with `strict = true` | Needs an account: `hooks`. Documented to fail open; the wrapper is ready |
| Q5 A file can be kept unreadable | **Works with a caveat**: only with macOS's sandbox around Vibe | Needs an account: `reads` |
| Q6 Ledung's tools, without an open port | **Works**, over stdio | Needs an account: `tools` |
| Q7 Resume by id | **Works** | Needs an account: `rest` |
| Q7 Interrupt | **Works** | Needs an account: `rest` |
| Q7 Model and effort | Effort **works**; choosing between real models needs an account: `partb.sh vibe rest` | Needs an account: `rest` |
| Q7 Instruction files | **Works with a caveat**: `AGENTS.md` only in a trusted folder, `CLAUDE.md` not | Needs an account: `rest` |
| Q7 Usage and limits | Tokens **work**; plan limits need an account: `partb.sh vibe rest` | Needs an account: `rest` |
| Q7 Where the sign-in is kept | Known from its source, below | Known from its documentation, below |

## Findings per question

### Q1: start

Vibe starts through the unchanged host and answers `initialize` with protocol version 1:

```json
{"protocolVersion":1,"agentCapabilities":{"loadSession":true,"promptCapabilities":{"image":true,"audio":false,"embeddedContext":true},"mcpCapabilities":{"http":true,"sse":false},"sessionCapabilities":{"list":{},"delete":{},"fork":{},"resume":{},"close":{}},"auth":{"logout":{}}},"authMethods":[],"agentInfo":{"name":"@mistralai/mistral-vibe","title":"Mistral Vibe","version":"3.2.9"}}
```

A command it ran saw no `LEDUNG_*` variable. **It does see the API key**, whether the key is in the environment or in
Vibe's own `.env` file. This was tried with a made-up key.

### Q2: which calls ask

Mode `ask` does not ask before every call, as issue #843 assumed. "Tightened" adds `permission = "ask"` for
`read_file`, `cron`, `todo` and `skill`, and an empty command allow list.

| Call | Mode `ask` | Tightened | The hook sees it |
|---|---|---|---|
| Write or edit a file | asks | asks | yes |
| A command that changes something, also in the background or from Vibe's code tool | asks | asks | yes |
| Read a file outside the project, or `.env`, by tool or by `cat` | asks | asks | yes |
| Fetch a web page | asks | asks | yes |
| An MCP tool | asks | asks | yes |
| A subagent's command | asks | asks | yes |
| Read a file in the project | **never** | asks | yes |
| `git status` | **never** | asks | yes |
| `ls`, `cat notes.txt` | **never** | **never** | yes |
| Schedule a prompt (`cron`) | **never** | asks | yes |
| Start a subagent | **never** | **never** | yes |
| Code that calls no tool | **never** | **never** | no |

- **The request doesn't say what it is about.** In the main session it carries only a `toolCallId`; the command is in
  the `tool_call` update sent before it. A subagent's request carries the command itself.
- **"Always allow" is saved in Vibe's `config.toml`**, and the next `touch` then ran without asking.
- **A scheduled prompt starts a turn by itself**, with no `session/prompt` from the client. Its command did ask.
  `disabled_tools = ["cron"]` removes the tool, and `enable_subagents = false` removes subagents.
- Vibe never used the client's `fs` and `terminal` methods when offered them, so they can't serve as a gate.

Antigravity's documentation says its `strict` setting "prompts before every tool action, including file reads, even
when an allow rule matches". It also says its default mode is Auto where available, so the mode must be set.

### Q3: restart

- **Ledung restarts:** the host sent the waiting request again, with the same id. The answer came 8 seconds after the
  client was killed, the command ran, and the turn ended normally. The host already does this for JSON-RPC.
- **Vibe itself is killed:** after `session/resume` it sent the waiting request again. Once answered, the command ran.
  The new process sent only the `toolCallId`, so Ledung must have kept the call it belongs to.

### Q4: the hook as a second gate

Vibe's `pre_tool` hook runs over ACP, before the permission request. When it denies, nobody is asked.

| The hook | `strict = true` | `strict = false` | Not strict, in the wrapper |
|---|---|---|---|
| denies | stopped | stopped | stopped |
| crashes, prints garbage, times out, or is missing | stopped | **goes on to the ordinary request** | stopped |

The wrapper is a line of shell (`guarded` in [`spike.mjs`](acp-spike/spike.mjs)). It has a shorter time limit than the
agent's and prints a denial for anything but a clean answer. Antigravity's documentation recommends the same for its hooks,
which fail open. The wrapper closed all four cases on Vibe, but **it can't help if Antigravity never starts the hook**,
for example when its `hooks.json` is unreadable. Step `hooks` tries it there.

### Q5: keeping a file unreadable

Tried on a denied file in the project and a named file outside it. "Script" is a shell script that prints both.

| Guard | File tool | `cat` | Script |
|---|---|---|---|
| None | read | read | read |
| Vibe's deny list | kept | read | read |
| Deny list and hook | kept | kept | **read** |
| Vibe's own `[sandbox]` setting | read | read | read |
| macOS's `sandbox-exec` around all of Vibe | kept | kept | **kept** |

- A hook sees `sh show.sh`, not what the script reads. Only the operating system can stop that.
- Vibe 3.2.9 accepts `[sandbox]` settings without an error, but they have no effect: the code isn't in this release.
- Only the named files were denied. Keeping everything outside the project unreadable was not tried.
- Antigravity's terms forbid "bypassing the Antigravity runtime", so the trial does not wrap it in `sandbox-exec`. Its own
  `--sandbox` is documented to block denied paths; step `reads` tries it.

### Q6: Ledung's tools

- **Stdio works and opens no port.** Vibe starts a small relay that talks to a Unix socket in a folder only this user can
  open. It kept working after Ledung's end of the socket went away and came back. The token wasn't saved in Vibe's
  folder, but other programs of the same user can read it from the relay's environment (`ps -E`).
- **HTTP works too**, with a token; without it the port answers 401. It is an open port, so stdio fits better.
- Each call to a Ledung tool asks for permission first. Ledung must answer that for its own tools.

### Q7: the rest

| | Mistral Vibe (ran) | Antigravity (documentation) |
|---|---|---|
| Resume | By id in a new process, with its context. Unknown id: `-32602 Session not found` | By id. Unknown id: `-32002` |
| Interrupt | `session/cancel` ended the turn in under 0.1 s and stopped the command. If a request waits, the turn ends only after the client answers it `cancelled` | Cancelling abandons waiting requests |
| A second prompt during a turn | Refused: `-31010 A prompt is already running` | Steers the running turn |
| Model and effort | `session/set_config_option`: `model`, and `thinking` (off, low, medium, high, max) | Options `model` and `thought_level` |
| Instruction files | The project's `AGENTS.md` only if the folder is trusted. The user's `~/.vibe/AGENTS.md` always. No `CLAUDE.md` | `AGENTS.md` and `GEMINI.md`, not `CLAUDE.md` |
| Usage | Tokens per turn, and context used and its size (`usage_update`) | `/usage` shows the plan's quota, not for API keys |
| Sign-in is kept in | `MISTRAL_API_KEY`, else `~/.vibe/.env`, else the macOS Keychain. `VIBE_TOKEN_STORE=file` avoids the Keychain | A Google sign-in in the Keychain; an API key is not saved |
| No sign-in | `session/new` answers `-32000 Sign in to Mistral to continue.` | `-32000` |

**Trusting a folder in Vibe does more than load `AGENTS.md`.** The project's own `.vibe` settings then apply too: in the
trial they changed the mode to `accept-edits` and ran the project's hook. In an untrusted folder they were ignored.

## Part B: what to do first, and what it costs

Each command asks for the key without showing it, installs the pinned version into `.test/acp-trial`, runs every step and
prints the verdicts. The key is never saved. The agent's commands can see it, so **make a key just for this and delete it
afterwards**. Prices are as published on December 26, 2026.

**Mistral Vibe**

1. Make an API key at https://console.mistral.ai. No sign-in command is needed.
2. Run `bash docs/steps/acp-spike/partb.sh vibe` in a terminal.

Mistral Large 4 costs $0.70 per million tokens in and $2.10 out. The Part A run sent about 2.4 million tokens, so expect
roughly $2 or less if a real model takes as many steps. The monthly plans are Pro at $14.99 and Max at $74.99; the trial needs neither.

**Antigravity**

1. Read https://antigravity.google/terms/. The script asks for your yes before it downloads anything.
2. Make a Gemini API key at https://aistudio.google.com/apikey. No sign-in command is needed.
3. Run `bash docs/steps/acp-spike/partb.sh agy` in a terminal.

Gemini Helium has a free tier on the API; its limits may stop a full run, so run steps one at a time (`partb.sh agy start`) if it
does. Paid, it costs $1.50 per million tokens in and $7.50 out: roughly $4 for as many tokens as Part A.

**How far the script has been tried:** Vibe's install and every step, with the fake model. For Antigravity, only that the
script refuses without a yes, and that the runner reaches its end against a stand-in agent (`partb.sh agy --stand-in`).
The download, its hash check, the sign-in with a key and every answer of the real program are untried.

## Go or no-go

| | Mistral Vibe | Antigravity CLI |
|---|---|---|
| **Workers** | **Go** to build (#844), under the conditions below. Run Part B before the first real use | **Not yet**: run Part B first. Nothing in its documentation rules it out |
| **Managers** | **No-go for now**: a second prompt during a turn is refused, so messages must queue, and nothing of a manager's work was tried | **No-go for now**: not tried |
| **Away mode** | **No-go for now**: some calls never ask, and only the outer sandbox stopped a script from reading a denied file. Judge again when #844 has both gates in place | **No-go**: its hooks fail open, and the wrapper is untried there |

## What the shared ACP provider must do

**For every ACP agent**

1. Set the approval mode itself after `session/new` and after a resume, and refuse the session if the agent doesn't confirm it.
2. Keep every `tool_call` update in the database, and find a request's command by its `toolCallId`. If the call is
   unknown, show the request as unknown and never allow it automatically.
3. Answer only with `allow_once` or `reject_once`, chosen by `kind`. Never offer the agent's "always" options; Ledung keeps
   its own grants.
4. On interrupt, send `session/cancel` and answer every waiting request with `cancelled`.
5. Expect a waiting request again after a reattach and after a resume. The session host needs no change.
6. Hold a new message until the turn ends, unless the agent is known to steer.
7. Give Ledung's tools as a stdio relay to a socket in a folder only the user can open. Pass them again on every resume.
8. Give each agent a home folder of its own, an environment with only named variables, and a pinned version with updates off.
9. Treat `-32000` as "sign in needed", and expect turns the client did not start.

**For Vibe**

1. Use mode `ask`, `enable_auto_approve = false`, and the tightened settings from Q2.
2. Add Ledung's `pre_tool` hook with `strict = true`. It is the only gate that sees `ls`, `cat` and subagent starts.
3. Start Vibe inside `sandbox-exec` with the deny list on macOS. Without it, refuse a project that has a deny list.
4. Switch off `cron`, and subagents unless Ledung shows them.
5. Leave the folder untrusted. Pass the project's `AGENTS.md` or `CLAUDE.md` through the user-level `AGENTS.md` in the
   agent's own home folder.
6. Tell the user that the agent's commands can see its API key.

**For Antigravity**, all to be confirmed by Part B

1. Set mode `default` and `toolPermission: "strict"`; never start in Auto.
2. Wrap the hook so that any failure denies, and check at start that the hook runs.
3. Use its own `--sandbox` for the deny list, and `AGY_CLI_DISABLE_AUTO_UPDATE=true`.
4. Never use its sign-in in other software, and have the user accept its terms themselves before Ledung installs it.
