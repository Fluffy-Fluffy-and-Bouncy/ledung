# Ask about this: a side chat on a question — proposal

Dec 10, 2026 · **Approved** by Simon on 2026-12-15 with its six recommended choices ("I'd like this, but I'd like to test it before we merge the pr"). Issue #575 (run-519). Built on the #576 request page: the box is a block of the question's page.

**Done when:** the ten checks in #575 hold. In short: every open question and review in Waiting for you has an **Ask about this** box; Simon's first message there forks the session that wrote the question and that fork answers with its context; it can't change anything; the asking session never sees it except one note Simon chooses to send; answering the question ends it.

## Why

Simon, 2026-12-09: "If there's something for me in 'waiting for you', and I feel like I don't understand the question, I want to be able to chat with a claude instance from there that has the proper context. I think that would mean I want to fork wherever it came from and ask that chat, without it flooding the main context."

Today the only way to ask back is to answer with a question, or to write in the session's own chat. Both put the back-and-forth into the asker's conversation (its context fills, and it may act on a half-formed reply), and with a manager in between the asker is two hops away.

## What it does

1. **The box.** Under every open question and review in Waiting for you, and on the question's own page, a one-line field "Ask about this…" with a Send button. It grows as Simon types. Opening or reading a question starts nothing.
2. **Who is asked.** Ledung finds the session that wrote the question: the question's own session; if the question is about another one (`about_question`, a manager passing on a session's question), it follows that link to the original question's session, up to 5 hops. A manager's question about its own work forks the manager, since it wrote it.
3. **The fork.** On Simon's first message Ledung starts Claude Code with the Agent SDK's `resume: <asker's Claude session id>, forkSession: true`, in the asker's folder, on its runner (local or container), account, model and lockdown. The fork starts as a copy of the asker's conversation and goes its own way; the asker's transcript is never written to. The first turn carries the question's text and Simon's message: "Simon is reading your question #N in Waiting for you and asks: …".
   **Fork point.** The SDK Ledung uses (0.3.295, `sdk.d.ts`) has `resumeSessionAt`: "only resume messages up to and including the message with this UUID", any chain entry. So the fork can start **at the moment it asked**: Ledung finds, in the asker's stored messages, the tool result of the `ask_user` call that made question #N and passes its `uuid` (the result, not the call, so no tool call is left without its result). If it can't be found (an older question, a cleared conversation), the fork takes the asker's current state and the box says so in one line. (There is also `resumeSessionDropsTurn`, which validates a truncation that discards a turn; not needed here, since we fork rather than truncate.)
4. **Following messages** go to the same fork (`resume: <fork's id>`, no new fork). One side chat per question, ever (#575 check 10); while a reply is streaming the box waits, and the server refuses a second send.
5. **Streaming.** Replies stream into the box like a chat (partial messages over the live connection). A read shows as one quiet line ("Read src/server/server.ts"). An error shows in the box in plain words, e.g. "The asking session's conversation can't be found, so there is nothing to fork." with **Try again**.
6. **Use as answer** (issue #713, Simon 2026-12-17; replaces Send to asker and Use this, below). Under the side chat one button, **Use as answer**: the fork gets one hidden turn that writes, as structured output, the option Simon settled on per decision (and the sign-off), or none, and a short answer text. The page puts these into the question's own answer form; nothing is sent, and the hidden turn isn't shown in the side chat. Simon checks and answers as usual. *Before #713:* **Send to asker.** Under the side chat, a note field and **Send to asker**; each reply has a small **Use this** that copies it into the note for Simon to edit. The note goes to the asking session through its inbox like any message from Simon, marked "From Simon, after a side chat about your question #N:". Only the note reaches it. Several notes may be sent, one at a time. For a question a manager passed on, the note goes to the session that wrote it (the one forked), not the manager, and the manager is not woken. The note isn't an answer: the question stays open until Simon answers it.
7. **The end.** When the question is answered or withdrawn, a running reply is stopped and the side chat is closed. Its messages stay readable, folded, on the answered question ("Side chat, 6 messages").

**Mockup** (dark, static HTML rendered headless; in `review-evidence/`, not committed): `side-chat-desktop.png` and `side-chat-390.png`. A manager's question passed on from a build session, two rounds of side chat with a reply streaming, a note ready to send, and an answered question with its folded side chat. At 390 px the box takes the card's full width, messages use the whole width, and Send stays beside the field.

**Not a session.** A side chat has no row in `sessions`: it is not in the sidebar or session list, not one of a manager's sessions, wakes nobody, and has no permission prompts or questions (#575 check 6, 10).

## What it may do

Read only, enforced by Ledung, not asked of the model:

- **Built-in tools:** `Read`, `Grep`, `Glob` only (`tools` option). No Bash, Edit, Write, WebFetch, Agent, Skill.
- **No MCP servers** (not Ledung's, not the person's), **no plugins, no hooks**: the profile is the Ledung Helper's (`mcpServers: 'none'`, `plugins: 'none'`, `userSettings: false`).
- **`canUseTool`** allows those three only, and only inside the asker's project folder (the same check as `src/sessions/files.ts`); anything else is denied with a reason, never put to Simon.
- **Permission mode `default`** (Ask), set explicitly, so nothing passes on a mode or classifier of its own; every call goes through `canUseTool`, which allows or denies and never prompts. Since no Ledung MCP server is attached, `ask_user`, `start_session`, `send_message`, `reserve` and the rest don't exist for it at all. A `PreToolUse` hook denies anything not on the list as a second net.
- The asker's **boundary settings** (Ledung's data folder, secrets folder denied) and **lockdown / airgap** apply unchanged. No locked secrets are written for it.
- **Container projects:** the asker's transcript lives in the container (Claude Code keeps it under the container user's config folder), so the fork runs there too, through the Docker runner's launch spec like the asker. Read, Grep and Glob read the container's files; the folder check uses the container path the asker ran in.
- A short appended system note: it is a side chat for Simon about question #N, it can't change anything or reach the session, and Simon can send a note to the asker if he wants something done.

## Where it runs, and what it costs

- **In a session host**, launched with the runner's launch spec like a session (so containers, accounts, lockdown and the Claude program setting work the same), but owned by a small `SideChat` object, not `Session`: no `sessions` row, no inbox, no manager, no idle or usage-stop handling, and no reattach after a restart (choice 3). The host process ends when its turn ends; the next message starts it again with `resume: <fork id>`.
- **Cleanup:** answering or withdrawing the question (and archiving the asker) stops a running turn by its host, like stopping a session, and marks the side chat ended. Messages stay in `side_chat_messages`. The fork's transcript stays on disk with the asker's others, as any Claude Code conversation does.
- **Cost:** the first message reads the asker's whole context up to the fork point, a full prompt-cache miss (more on a long session); later messages are cached. That is why nothing starts before Simon's first message. Part 0 measures it on a real session and the box's header shows the context size ("forks 180k tokens of context") before the first send, so Simon sees the cost before paying it.
- **Model and effort:** the asker's (choice 2). **Plan usage** is recorded under the asking session, marked "side chat" (choice 4), so it shows with that session's use and in its question's cost.

## Security

- New API routes sit behind the existing Host check, sign-in cookie and Origin check: `POST questions/:id/side-chat` (send a message), `POST questions/:id/side-chat/note` (send to asker), `GET questions/:id/side-chat`. All refuse unless the question is open and addressed to the person; reading is allowed on answered ones.
- **`requireOpenPage` on both POST routes.** The words are Simon's, from the open page. The side chat itself can't act, but it reads project files on Simon's plan and the note reaches a session as Simon's own words, which for a manager can allow a merge without a prompt (mergeOnAnswer), the reason `requirePageForManager` exists. Requiring the open page on both keeps one simple rule: only Ledung's open page (and, through the public name, an unlocked device) can talk to a fork or send a note. Reading the history needs only the sign-in, like the question itself.
- Questions shown from a linked computer get no box: the fork would have to run there (later, if wanted).
- At most 3 side chats reply at once on this computer; a fourth waits with "Waiting for another side chat to finish".

## Data

A new migration with two tables: `side_chats` (question id as key, asker session id, fork's Claude session id, status `open | ended | failed`, error, created and ended times) and `side_chat_messages` (question id, time, `simon | claude | note | error`, text). Text only; tool lines kept as their one-line summary.

## Parts

| Part | What | Done when |
|---|---|---|
| 0. Spike | A throwaway Ledung (port 4694–4699), Haiku: fork a session that asked and is waiting, at the `ask_user` result with `resumeSessionAt`; fork one that went on working after asking; fork in a throwaway container; fork on a second account. Fork with a different tool set and no MCP servers while the history holds `mcp__ledung__*` calls. | Findings written below: fork works with the cut-down tools, the asker's transcript is byte-for-byte unchanged, mid-turn forks behave, cost of the first turn (a cache miss on the whole context) measured. |
| 1. Server | Store, the side-chat runner (through a session host with the runner's launch spec, but no reattach), asker lookup, the routes, live events, ending on answer/withdraw. | Tests: read-only enforcement (Edit, Bash, an MCP tool, a read outside the folder all denied, no prompt or question made); asker found through a manager; one fork per question; second send while busy refused; answer stops it; no `sessions` row. |
| 2. Page | The box, streaming, error and Try again, folded history on answered questions, Send to asker with Use this. | Works at desktop width and 390 px (dark screenshots of both). |
| 3. Acceptance | #575's ten checks on a throwaway Ledung with Haiku sessions and a throwaway manager. | Each check passed with evidence; `read_session` of the asker shows nothing but the sent note. |

Estimate, in session time: spike ≈ 30–45 min, server ≈ 1.5–2.5 h, page ≈ 1–1.5 h, acceptance ≈ 45 min; plus waits for review, CI and merge.

## Open choices

1. **Tools: Read, Grep, Glob only** (recommended) — or also read-only git (`git log`, `git diff`, `git show`) through an allow list on Bash. Git would help "what did you change?", but a Bash allow list is easier to get wrong; the asker can be asked through a note instead.
2. **Model: the asker's own** (recommended) — or a cheaper one (Sonnet/Haiku). The fork carries the asker's whole context, which a smaller-window model may not hold, and the question is best explained by the same model.
3. **After a Ledung restart: resume on the next message** (recommended). The fork's conversation is on disk, so the next message carries on; a reply streaming during the restart is shown as cut off. The alternative, reattaching like sessions do, costs host work for little gain.
4. **Usage: counted with the asking session**, marked as a side chat (recommended) — or not recorded. It is real plan use and belongs to that question.
5. **Fork point: the moment it asked** (recommended, `resumeSessionAt`) — or the asker's current state. The moment it asked explains what the question meant; the current state also knows what it did since, which can be confusing next to the question. Fallback to current state only when the point can't be found.
6. **Where the box shows: Waiting for you and the question's page** (recommended), not inside the asker's own chat view, so it is never mistaken for talking to the session itself.

## Build notes (2026-12-15)

- **Spike (part 0):** the SDK (0.3.347) forks at the `ask_user` result with `resume` + `forkSession` + `resumeSessionAt`, with `tools: ['Read', 'Grep', 'Glob']` and no MCP servers while the history holds `mcp__ledung__*` calls; the asker's transcript stayed byte-for-byte the same.
- **Try-out** (throwaway Ledung, Haiku worker in a throwaway repo): asked "What file is this about?", the fork named both files the question was about; asked to edit one, it tried Edit, was refused, and the repo stayed clean; Send to asker put only the note into the worker's conversation (its transcript's first 60 lines unchanged, none of the side chat's words in it); three calls recorded under the worker as "side-chat"; answering folded it. First turn on a ~31k-token session was a full cache write, as expected.
- Claude Code allows reads inside its folder without asking, so the folder check is made in a `PreToolUse` hook as well as in `canUseTool`.
- The fork point is found in the conversation it was asked in (the tool result's own `session_id`), so a `/clear` since doesn't lose it.
- **Fix round 1 (acceptance check 10):** a note sent with Send to asker went in as the person's message, so the turn it started ended with the usual "finished a turn" message that wakes the asker's manager. The note is now marked quiet: the turn it starts by itself tells neither the manager nor a run's coordinator; a note that joins a turn already running, or goes in with other messages, leaves that turn as it was, and later turns are as before.
- **Fix round 2 (acceptance check 10 again):** Ledung's own notes waiting for the session (an instructions refresh, "Ledung allows …", a job's notice) went in with the note and made its turn an ordinary one. The turn now stays quiet when everything that starts it is the note plus such notes; an answer, a manager's or session's message, a board post or a workflow step beside it wakes the manager as usual.
- **Fix round 3 (code review):** in a container project the fork ran under the asker's tag, so the stop at the end of each reply killed the asker's processes and deleted its pid file. The fork now runs under `side-chat-<question>` (tag `ledung-side-chat-<question>`), checked in a throwaway Debian container: stopping the fork ended its processes only. Also: Try again works only after a failed reply, and a side chat keeps only its latest host log.
- **Fix round 4 (code review round 2):** the stop finds processes by a prefix of the tag, so side chat 5's reached 57's; and the turns of a side chat shared one pid file, which a turn's delayed stop could delete under the next turn. Each turn's fork now runs under its own id ending in a separator, `side-chat-<question>-<time>-`, checked in a throwaway Debian container: stopping #5 left #57 running, and a turn started during the previous turn's stop kept its pid file. A message typed into the asker during a note's turn now makes that turn tell the manager as usual.
- **Fix round 5 (code review round 3):** the streamed reply went to the page as Claude wrote it, so a locked secret's value that the fork saw in the asker's conversation could show while a reply was being written. Each frame now has locked secrets' values blanked, and an end that could be the start of a value is held back until the rest arrives. Error lines, read lines, finished replies and notes already went through the store's blanking or the asker's own sending.
- **Fix round 6 (code review round 4):** the held-back end was looked for after blanking, so when one value starts with another (a password and the same password with a suffix), the shorter one's 🔑name hid the start of the longer one and the rest of it streamed in the open. The end is now looked for on the text as written, then what is kept is blanked. Try again also sends the person's words as typed while Ledung still has them, not the stored text with a value blanked.
- **Fix round 7 (code review round 5):** a complete value whose end looks like the start of a value (`Zebra-9931-Z`, or `alpha-secret-k` before `k9-other-value`) was cut through by the held-back end, and most of it streamed. The cut now moves back to the start of any complete value that spans it, in one pass from the last occurrence back, before what is kept is blanked. Blanking itself now covers every character of every occurrence, so two values that overlap leave no piece of either (it replaced one value at a time, which broke the other). A seeded random test (400 runs: shared starts, overlapping ends, same first and last character, quote and backslash forms, values too short to blank) checks every frame of every reply for any 4 characters of a value.
