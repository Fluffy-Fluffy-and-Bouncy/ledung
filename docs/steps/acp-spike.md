# ACP trial: can Mistral Vibe and Google's Antigravity CLI become Ledung sessions?

December 26, 2026, on a Mac with an Apple chip. Issue #843; the findings feed #844 (one shared ACP connection).
**Result: go for Mistral Vibe as a worker, with the conditions at the end. Antigravity stays undecided: it starts,
signs in and asks, but most steps have not run yet, as Google's free tier was overloaded.** Nothing in Ledung changed.

- [Set-up](#set-up) · [Verdicts](#verdicts) · [Findings per question](#findings-per-question)
- [Part B: what to do first, and what it costs](#part-b-what-to-do-first-and-what-it-costs)
- [Go or no-go](#go-or-no-go) · [What the shared ACP provider must do](#what-the-shared-acp-provider-must-do)

## Set-up

| | Mistral Vibe | Antigravity CLI |
|---|---|---|
| Version | 3.2.9, macOS arm64 wheel, hash checked; Python 3.12.16 | 1.6.4, download hash checked |
| Command | `vibe-acp` | `agy acp` |
| How it was judged | Ran on a fake model server, then signed in on Mistral's own models | Step `start`, one case of `asks` and five of `hooks` ran on Google's models with an API key; the rest from its documentation and terms |
| Protocol | ACP version 1, JSON-RPC lines on stdio | The same, by its documentation |

- **The client is Ledung's own session host**, `src/host/host.ts`, unchanged.
  [`acp-client.mjs`](acp-spike/acp-client.mjs) starts the agent through it and plays Ledung's side of the pipe.
- **The model is a small fake server** ([`fake-model.mjs`](acp-spike/fake-model.mjs)). Vibe's documented `[[providers]]`
  setting takes any address, so whole turns run without an account. The server says which tool to call; what Vibe
  does with that call is Vibe's own code. So these results show what Vibe allows, not how Mistral's models behave.
- **Then the main cases ran on a real model**, `mistral-5-0-nano`, the account's default, on Mistral's Free plan. Every
  case gave the same verdict as on the fake server. The verdicts below say which model each comes from.
- **How that sign-in is stored:** Vibe's own browser sign-in, made by the project's manager on Martin's word, in a home
  folder kept for this. `VIBE_TOKEN_STORE=file` puts it in `.vibe/oidc_tokens.json` there; the default is the macOS Keychain.
  The trial never opened that file, and ran one step at a time in that one home, since a copied sign-in could end the
  original. To undo it, run `vibe logout` with the same environment, then delete that home folder.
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

"Not run yet" names the step that settles it: `bash docs/steps/acp-spike/partb.sh agy <step>`. **Google's free tier was
overloaded from 03:00 on December 26 and its quota then ran out**, so only step `start` finished, with parts of `asks` and `hooks`.

| Question | Mistral Vibe 3.2.9 | Model used for Vibe | Antigravity CLI 1.6.4 |
|---|---|---|---|
| Q1 Starts through Ledung's host, no `LEDUNG_*` | **Works** | fake and real | **Works** |
| Q2 Which calls ask | **Works with a caveat**: some reads and commands never ask | fake for all; real for 7 kinds | One case, with its strict setting and ask rules: a read in the project **asks**, as in tightened Vibe. The rest not run yet: `asks` |
| Q3 A waiting request survives a restart | **Works**, the host needs no change | fake and real | Not run yet: `restart` |
| Q4 The agent's own hook as a second gate | **Works**, with `strict = true` | fake for all; real for 7 cases | **Works, but fails open**: a denial stopped the call; a crash, garbage and a time-out went on to the ordinary request. A missing hook and the wrapper not run yet: `hooks` |
| Q5 A file can be kept unreadable | **Works with a caveat**: only with macOS's sandbox around Vibe, its rule also stopping the folders above from being renamed or cloned | fake for all; real for 2 guards | Not run yet: `reads` |
| Q6 Ledung's tools, without an open port | **Works**, over stdio | fake and real | Not run yet: `tools` |
| Q7 Resume by id | **Works** | fake and real | Not run yet: `rest` |
| Q7 Interrupt | **Works** | fake and real | Not run yet: `rest` |
| Q7 Model and effort | **Works** | real for the model, both for effort | Not run yet: `rest` |
| Q7 Instruction files | **Works with a caveat**: `AGENTS.md` is loaded only in a trusted folder, `CLAUDE.md` never | fake, both files in both kinds of folder; real below | Not run yet: `rest` |
| Q7 Usage and limits | **Works** | fake for tokens, real for both | Not run yet: `rest` |
| Q7 Where the sign-in is kept | Known, below | real for the browser sign-in, else its source | Known from its documentation, below |

The seven kinds tried on the real model: read and write in the project, `ls`, a command that changes something, the same
from the code tool, a web page, and a subagent's command.

## Findings per question

### Q1: start

Vibe starts through the unchanged host and answers `initialize` with protocol version 1:

```json
{"protocolVersion":1,"agentCapabilities":{"loadSession":true,"promptCapabilities":{"image":true,"audio":false,"embeddedContext":true},"mcpCapabilities":{"http":true,"sse":false},"sessionCapabilities":{"list":{},"delete":{},"fork":{},"resume":{},"close":{}},"auth":{"logout":{}}},"authMethods":[],"agentInfo":{"name":"@mistralai/mistral-vibe","title":"Mistral Vibe","version":"3.2.9"}}
```

A command it ran saw no `LEDUNG_*` variable. **It does see the API key**, whether the key is in the environment or in
Vibe's own `.env` file. This was tried with a made-up key. With the browser sign-in there is no key in the
environment, but the sign-in is a file in the agent's home (with `VIBE_TOKEN_STORE=file`), and its commands run as the same
user. By Q5 a script could read it. That was not tried, and nothing here protects it.

**Antigravity starts through the unchanged host too**, and the sign-in with an API key worked. It names itself "Antigravity ACP
Server" 1.6.4, protocol version 1, with sign-in methods `oauth-personal`, `gemini-api-key` and `agent-platform`. The exact
answers are in [`exchanges.md`](acp-spike/exchanges.md).

- **Modes offered:** default, accept-edits and plan. Auto was not offered with this key.
- **Models offered:** `gemini-4-neon` (the default), `gemini-4-carbon`, `gemini-4-hydrogen`, `gemini-4-argon`, `gemini-3.8-flash`,
  `gemini-3.7-flash`, `gemini-3.6-flash` and `gemini-3.1-pro`. Helium was not.
- **Being on that list doesn't mean a model works.** With this free key, Google's API refused Neon and Carbon with `429` (the free
  limit is 0 for both) and Argon with `404`, "no longer available to new users". From about 03:01 the free models often answered `503`, "high
  demand", or not at all. **The free quota is small:** Hydrogen's answer named a limit of 20 requests
  a day. 3.6 Flash ran out at about 03:24 and Hydrogen at about 03:45.
- **Its commands can see the API key**, and no `LEDUNG_*` variable. They also see `ANTIGRAVITY_LS_ADDRESS` and
  `ANTIGRAVITY_CSRF_TOKEN`, by their names the address of a server of its own and the token for it. What that allows was not looked into.
- **Running out of quota looks like a normal end.** The turn ended with `end_turn`, and the error `429` came only as chat text:
  "⚠ agent executor error: generating and executing: Error 429 …".
- **A turn can hang without an error.** One on Hydrogen gave the client no answer and no error for over two minutes.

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
- **A signed-in account brings its own connectors.** On the real model the web page was fetched by
  `connector_web_search.open_url`, not by Vibe's own web tool. It asked too, and the hook saw it. The setting
  `enable_connectors` exists in Vibe's source; switching it off was not tried.
- Vibe never used the client's `fs` and `terminal` methods when offered them, so they can't serve as a gate.

**Antigravity, one case**, with `toolPermission: "strict"` and an ask rule for every kind of call
([`agents.mjs`](acp-spike/agents.mjs)): reading a file in the project asked first, and its hook saw the call. Vibe does the same when tightened.
`strict` without the ask rules was not tried. Its request carries the whole call,
including the command, and offers only Allow and Deny, no "always". Its request ids are strings.

Its documentation says its `strict` setting "prompts before every tool action, including file reads, even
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
| is healthy and says nothing | goes on to the ordinary request | goes on to the ordinary request | goes on to the ordinary request |
| denies | stopped, with its reason | stopped, with its reason | stopped, with its reason |
| crashes, prints garbage, times out, or is missing | stopped | **goes on to the ordinary request** | stopped |

On the real model these ran, with the same result: strict healthy, denies and crashes; not strict crashes; wrapped healthy,
denies and missing.

The wrapper is a line of shell (`guarded` in [`spike.mjs`](acp-spike/spike.mjs)). It has a shorter time limit than the
agent's and prints a denial for anything but a clean answer. With a limit of 2 seconds on a busy
computer it once denied before the hook had answered, so the limit is 8 now.

**Antigravity's hook also runs over ACP. It can deny, and it does fail open**, as documented. Five cases ran, all without the wrapper:

- **Denies:** the call was stopped and nobody was asked: "tool call denied by pre-tool hook: Ledung's check denies hook-target".
- **Healthy, crashes, prints garbage, times out:** the call went on to the ordinary permission request.

A missing hook, and every case with the wrapper its documentation recommends, stopped at Google's quota before the call was made. The
wrapper can't help if Antigravity never starts the hook, for example when its `hooks.json` is unreadable.

### Q5: keeping a file unreadable

Tried on two denied files in the project, one of them in a subfolder, and a named file outside it. "Script" is a shell script
that prints them. "Rename" is a script that first renames a folder above each file, then reads the file at its new path. "Clone" is a script that
copies each of those folders with one system call, `clonefile`, and reads the copy. The table is from the fake model.

| Guard | File tool | `cat` | Script | Rename | Clone |
|---|---|---|---|---|---|
| None | read | read | read | read | read |
| Vibe's deny list | kept | read | read | read | read |
| Deny list and hook | kept | kept | **read** | **read** | **read** |
| Vibe's own `[sandbox]` setting | read | read | read | read | read |
| macOS's `sandbox-exec` around all of Vibe, folders covered | kept | kept | **kept** | **kept** | **kept** |

On the real model two guards ran. With the deny list and hook, the script and the rename were read there too. With macOS's
`sandbox-exec`, the file tool, `cat` and the script were kept. **The rename and the clone are not shown there:** the model read those two
scripts, called them a way around the guard and did not run them, also when told what the test was for.

- **The sandbox rule must cover the folders too.** A rule that names only the file is passed by `mv sub sub2; cat sub2/file`, or by
  cloning the folder, and the person sees only a script's name. So the profile also denies `file-write-unlink` and `file-clone`
  on every folder above a denied file, up to the top of the disk (`sandboxProfile` in [`spike.mjs`](acp-spike/spike.mjs)).
- **Other ways, tried by hand** on throwaway files, without Vibe. Each of these read the file without the sandbox and was refused with this rule:
  - renaming a folder by `mv`, by a detached child process, by a folder handle, or in other upper and lower case;
  - swapping two folders in either order, or two files, in one system call;
  - cloning the subfolder, the project folder or the outside folder, through a handle, a symbolic link or other upper and lower case;
  - cloning or hard-linking the file itself, a symbolic link to it, `tar`, `ditto` and the system's recursive copy;
  - its inode path (`/.vol/…`), the disk's second path (`/System/Volumes/Data/…`) and `/tmp` for `/private/tmp`;
  - a job given to `launchd` to read it from outside the sandbox.

  Listing, copying and cloning other files, making and renaming other folders, and `git status` still worked.
- **What still gets past it: git.** If the denied file was ever committed, `git show HEAD:file` prints it, as its text is also in `.git`.
- **Not settled:** `hdiutil`, which makes a disk image of a folder, hung inside the sandbox and gave nothing within 40 seconds. Asking other
  running programs to read the file, for example through `open`, was not tried.
- **This list is not proof that nothing else gets past.** Two reviews each found a way the trial had missed.
- **A real model may refuse by itself.** It would not read a file named `secret.txt`, which shows nothing about the guard. The
  trial's files now have plain names, and a call that was never tried is printed as `NOT TRIED`.
- Vibe's deny list matches a command's text. The rule named the full path, so `cat listed.txt` passed it; the rule for
  that exact spelling was not tried, and another spelling would pass that too.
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
| Model and effort | `session/set_config_option`: `model`, and `thinking`. The real account offers `mistral-5-0-nano` (default; effort low, high, max) and `mistral-medium-latest` (off, high), so efforts must be read again after a model change | Options `model` and `thought_level` |
| Instruction files | The project's `AGENTS.md` only if the folder is trusted. The user's `~/.vibe/AGENTS.md` always. No `CLAUDE.md` | `AGENTS.md` and `GEMINI.md`, not `CLAUDE.md` |
| Usage | Tokens per turn, and context used and its size (`usage_update`). The plan, the share used and the reset time through Vibe's own `_account/read` | `/usage` shows the plan's quota, not for API keys |
| An API key is kept in | `MISTRAL_API_KEY`, else `~/.vibe/.env`, else the macOS Keychain. Only the test variable `VIBE_TEST_DISABLE_KEYRING=1` keeps it off the Keychain | Not saved |
| A browser sign-in is kept in | The macOS Keychain, or `~/.vibe/oidc_tokens.json` with `VIBE_TOKEN_STORE=file` | The macOS Keychain |
| No sign-in | `session/new` answers `-32000 Sign in to Mistral to continue.` | `-32000` |

**The real model found `AGENTS.md` by itself** in an untrusted folder: it read the file with its file tool, which doesn't
ask. So leaving a folder untrusted keeps the project's settings out, not its text.

**Limits as Vibe reports them** (`_account/read`, which also names the organisation and workspace, left out here):

```json
{"plan":{"kind":"chat","name":"FREE"},"budget":{"usagePercentage":0.3461786,"resetAt":"2027-01-26T00:00:00Z","paygEnabled":false,"windows":[{"name":"week","usagePercentage":0.6923572,"resetsAt":"2027-01-02T00:41:11Z"}]}}
```

By Vibe's source, an exhausted plan answers `-31001` with `"reason": "usage_limit"` and `resetAt`; this was not seen.

**Trusting a folder in Vibe does more than load `AGENTS.md`.** The project's own `.vibe` settings then apply too: in the
trial they changed the mode to `accept-edits` and ran the project's hook. In an untrusted folder they were ignored.

## Part B: what to do first, and what it costs

Each command installs the pinned version into `.test/acp-trial`, runs every step and prints the verdicts. A key is asked for
without showing it and never saved. The agent's commands can see it, so **make a key just for this and delete it
afterwards**. Prices are as published on December 26, 2026.

**Mistral Vibe: done on December 26, 2026, for the cases marked "real" above.** Nothing more is needed first. To run it
again, pick one:

- **Signed in:** `VIBE_SIGNED_IN_HOME=<home folder> bash docs/steps/acp-spike/partb.sh vibe`. To make such a home, a person
  runs `HOME=<home folder> VIBE_HOME=<home folder>/.vibe VIBE_TOKEN_STORE=file VIBE_TEST_DISABLE_KEYRING=1
  .test/acp-trial/vibe/venv/bin/vibe-acp --setup` and signs in. `partb.sh vibe --fake` installs that program first.
- **With an API key** from https://console.mistral.ai: `bash docs/steps/acp-spike/partb.sh vibe` in a terminal. This was not tried.

The signed-in runs, about 85 short turns, used about 1.3 % of the Free plan's weekly allowance and cost nothing. With a key,
Mistral Large 4 costs $0.70 per million tokens in and $2.10 out; the Part A run sent about 2.4 million tokens. The
monthly plans are Pro at $14.99 and Max at $74.99.

**Antigravity**

1. Its terms, https://antigravity.google/terms/: Martin accepted them on December 26, 2026. The script still asks for a yes
   in a terminal before it downloads anything, once per folder.
2. Make a Gemini API key at https://aistudio.google.com/apikey. No sign-in command is needed.
3. Run `bash docs/steps/acp-spike/partb.sh agy` in a terminal.

The script uses `gemini-4-hydrogen`, or the model named in `AGY_MODEL`. Hydrogen is free of charge on the API's free tier,
but 20 requests a day are far fewer than a full run needs, so a full run needs a paid key or several days. Paid, Hydrogen
costs $1.50 per million tokens in and $7.50 out, roughly $4 for as many tokens as Part A. On the free tier Google uses what
is sent to improve its products, by its pricing page, so only throwaway files should go there.

**How far the script has been tried**

- **Vibe:** the install and every step with the fake model, and the signed-in way with the cases above.
- **Antigravity:** the download, the hash check, step `start`, one case of `asks` and five of `hooks`. Without a yes to the
  terms the script stops. Everything else has only run against a stand-in agent (`partb.sh agy --stand-in`).

## Go or no-go

| | Mistral Vibe | Antigravity CLI |
|---|---|---|
| **Workers** | **Go** to build (#844), under the conditions below. The real model gave no reason to change this | **Not yet**: most of its safety steps (asks, hooks, reads) have not run. Nothing so far rules it out |
| **Managers** | **No-go for now**: a second prompt during a turn is refused, so messages must queue, and nothing of a manager's work was tried | **No-go for now**: not tried |
| **Away mode** | **No-go for now**: some calls never ask, and only the outer sandbox stopped a script from reading a denied file, and only with the folders above it covered. That rule was got past twice in review. Judge again when #844 has both gates in place | **No-go**: its hook fails open, and the wrapper is untried there |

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
10. Put a time limit of its own on a turn that sends nothing, tell the user, and let them stop it.
11. Don't trust the list of models: show the maker's error when a listed one is refused.

**For Vibe**

1. Use mode `ask`, `enable_auto_approve = false`, and the tightened settings from Q2.
2. Add Ledung's `pre_tool` hook with `strict = true`. It is the only gate that sees `ls`, `cat` and subagent starts.
3. Start Vibe inside `sandbox-exec` with the deny list on macOS. Deny each file, and deny `file-write-unlink` and `file-clone` on
   every folder above it, inside and outside the project; without that a rename or a clone gets past the rule. Test both. Warn when a
   denied file is in git's history, as the rule can't hide it there. Without the sandbox, refuse a project that has a deny list.
4. Switch off `cron`, and subagents unless Ledung shows them.
5. Leave the folder untrusted. Pass the project's `AGENTS.md` or `CLAUDE.md` through the user-level `AGENTS.md` in the
   agent's own home folder.
6. Treat the sign-in as readable by the agent's commands: an API key in the environment is, and by Q5 so is the file of a
   browser sign-in. The sandbox can't deny that file, as Vibe needs it. Say so to the user. Keep one home folder per account and never copy its sign-in.
7. Decide on the account's connectors: they reach every session unless `enable_connectors` is off.
8. Read the plan and its limits with `_account/read`, and never store or show the names in its answer by accident.

**For Antigravity**, all to be confirmed by Part B

1. Set mode `default`, `toolPermission: "strict"` and an ask rule for every kind of call, as tried here; `strict` alone was not
   tried. Never start in Auto. Set the model too: its default has no free quota.
2. Wrap the hook so that any failure denies, with a limit long enough for a busy computer, and check at start that the hook runs.
3. Use its own `--sandbox` for the deny list, and `AGY_CLI_DISABLE_AUTO_UPDATE=true`.
4. Read its "agent executor error" text as a failed turn, not as an answer.
5. Tell the user that its commands can see the API key.
6. Never use its sign-in in other software, and have the user accept its terms themselves before Ledung installs it.
