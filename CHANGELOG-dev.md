# Ledung changelog: dev builds

Every dev build (a version X.Y), newest first: what Settings → About → Update channel → Dev updates to. Each
build has one heading with its version and when it was published, then terse `- ` bullets, one per change, each
ending with its issue `(#12)` or `(no issue)`. Public releases, which fold the dev builds since the last one
together, are in [CHANGELOG.md](CHANGELOG.md). Online: https://projectledung.com/dev-changelog

**Don't edit this file.** A pull request writes its bullets in `docs/changes/<issue>.md`
([docs/changes/README.md](docs/changes/README.md)); `npm run publish:dev` and `npm run publish:public` fold them in
here under the version they publish, and push the result to main.

## v9.4 — 2027-01-02 08:21 CET
- The desktop app's browser also works in a linked computer's tab: that computer's sessions can open, read and look at pages while you watch, and `localhost` there means that computer. It needs the tab paired and logged on, and this version on both computers (#937)

## v9.3 — 2027-01-02 01:16 CET
- Antigravity sessions also start in projects that keep files from their sessions (path patterns such as `.env`, or another project in lockdown); those files stay unread, and no command leaves Antigravity's sandbox there. (#933)
- When such a list grows while an Antigravity session runs, no new call runs in it until it starts again. (#933)
- A long command with Antigravity's API key in it no longer leaves the first part of that key in Ledung's log or in the conversation. (#933)

## v9.2 — 2027-01-01 02:54 CET
- A project's session can run Google's Antigravity (Gemini models) on a Mac. It is off by default; the README says how to set it up, starting with Google's terms. (#931)
- Antigravity doesn't start yet in a project that keeps files from its sessions, such as `.env` files on its sensitive list. (#931)
- A command that asks to run outside Antigravity's own sandbox says so, and only you can allow it. (#931)
- A project's settings page can allow its Antigravity sessions to search the web and to start subagents; both are off until you do. (#931)

## v9.1 — 2026-12-31 15:25 CET
- Ledung no longer stops answering for several seconds every 3 minutes, or after a turn, when live sessions have long histories. (#929)

## v9 — 2026-12-30 23:02 CET
The public release. Everything since v8: v8.1, v8.2, v8.3, v8.4, v8.5, v8.6, v8.7, v8.8, v8.9, v8.10, v8.11, v8.12, v8.13, v8.14, v8.15, v8.16, v8.17, v8.18, v8.19, v8.20, v8.21, v8.22, v8.23, v8.24, v8.25, v8.26, v8.27, v8.28, v8.29, v8.30.

## v8.30 — 2026-12-30 22:26 CET
- Ledung no longer stops answering for a second or two at a time when its history is long: opening a conversation, also from another computer, stays quick (#922)
- A message sent while the computer is too busy to answer arrives, and only once; if there is no answer for half a minute, the page says the computer is slow or out of reach and keeps your text, also when you typed on or opened another session (#922)

## v8.29 — 2026-12-30 21:35 CET
- On Windows, stopping a Mistral Vibe session is quick also on a computer with many PowerShell modules, where it took 13 seconds or more, and its launcher no longer holds the project's folder for a moment after (#896)

## v8.28 — 2026-12-29 22:35 CET
- PDF files open beside the chat and on a question or review: scroll, zoom, select and copy text, on a phone too; up to 50 MB (#913)

## v8.27 — 2026-12-29 21:50 CET
- When away mode merges the pull request a workflow run's review asks you for, the run goes on by itself, its history says "Merged away, nobody was asked", and the review leaves Waiting for you (#210)
- A run's history marks a person's step that a session reported, with no answer from you to it in Ledung, as the session's own report (#210)

## v8.26 — 2026-12-29 20:39 CET
- A zip or text file of ordinary code that reads `pair.Key`, `this.key` or `process.env`, and a board post that quotes `event.key`, are no longer refused as naming a key file; files named `server.key` or `.env`, and text that names one by its path, still are (#903)

## v8.25 — 2026-12-29 19:06 CET
- "Don’t merge #45" with the curly apostrophe phones type, "Skip the merge of #45" and "Merge #45 on Monday" no longer let that merge run: in a message to a manager or the answer to a single question, only a plain yes such as "merge #45" or "Merge" does, and anything else is asked (#907)

## v8.24 — 2026-12-29 16:17 CET
- On a request with several decisions or screenshots, only what you pick or write yourself can say yes to a merge, never a title or file name around it: "Not until Monday" under "Merge PR #12?" no longer lets the merge run (#900)

## v8.23 — 2026-12-29 15:42 CET
- A session that moved itself into a git worktree with EnterWorktree shows that worktree's branch and pull request, so it and its manager are told when the checks finish (#902)
- The Files pane and dropped files follow a session into its worktree again; newer Claude Code versions word the answer differently (#902)

## v8.22 — 2026-12-29 15:00 CET
- Accepted on a review that asks to merge one pull request lets your manager merge that pull request without asking you again (#192)
- "Changes needed" on a review never lets a merge through, also when your note has the word "merge" in it (#192)

## v8.21 — 2026-12-29 14:00 CET
- A session's manager gets one message when the checks of the session's pull request finish: "PR #7: checks passed", or "checks failed" with their names. The session gets it too if it is waiting, so nobody has to watch CI (#39)

## v8.20 — 2026-12-29 11:20 CET
- A manager can read the `EXERCISED` lines of the issues it names (`exercised_lines`), so a play check no longer needs your approval; the rest of Ledung's data folder stays closed to it. (#221)
- On a Mac, a Mistral Vibe session does not start where a `.git` file, a `commondir` file or a link leads to a folder that isn't the project's, and says which one. One case is left, as on Windows, git data that still names a folder it no longer belongs to: the README says how to put each right. (Fluffy-Fluffy-and-Bouncy/Project-Ledung#508)
- On a Mac, the git data of a submodule that isn't checked out stays closed to a Vibe session, whatever other folder says it uses it. (Fluffy-Fluffy-and-Bouncy/Project-Ledung#508)

## v8.19 — 2026-12-29 09:33 CET
- When you turn on away mode, or change its time or what it allows, every manager gets a message saying so and an idle manager wakes (#333)

## v8.18 — 2026-12-29 03:28 CET
- Mistral Vibe can run a project's sessions on Windows too (`"vibe": {"enabled": true}`), in Git Bash or PowerShell; it writes only in the project, and your sensitive files stay unread. (#848)
- On Windows, a Vibe session does not start where a `.git` file, a `commondir` file or a link that an earlier session could have put there would let it write in another repository or folder, also one put there while the session starts. One case is left, git data that still names a folder it no longer belongs to: the README says how to put it right. (#848)
- On Windows, a Vibe session can still make Claude Code, Codex or git settings that aren't there yet: its start says so, and its end names those that appeared. (#848)
- On Windows, a Vibe session's start names the USB sticks, memory cards and network drives it can also write to. (#848)
- On Windows, only one project at a time can have Vibe sessions, in its folder and its git worktrees: a start in another one is refused while one runs, and says where. A misled session could write in another worktree of the project where Vibe runs at the same time. (#848)

## v8.17 — 2026-12-29 03:06 CET
- While you're away, agent-workflow's `merge-cleanup` command counts as a merge: it needs the same checks as `gh pr merge` and is listed in the away log with its PR; while you're here it runs without asking, as before (#213)

## v8.16 — 2026-12-29 01:54 CET
- A manager can always read its own project's sensitive list and dev ship command pattern, without the settings tools switched on; changing them stays yours (#311, #263)
- When the dev ship command a project's workflow documents doesn't match its Dev ship command pattern, the sidebar, the project's settings and its manager say so when the manager starts (#263)
- Away mode says when a command is held because it is not the project's dev ship command, and shows the pattern; "more than one plain command" is said only of chained or redirected ones (#264)

## v8.15 — 2026-12-28 23:44 CET
- Copy buttons work in a linked computer's tab, in a browser and in the desktop app; update the computer you look from (#872)
- A Copy button whose copy is refused says "Couldn't copy" instead of nothing or Copied (#872)

## v8.14 — 2026-12-28 23:26 CET
- A manager with the project settings tools can propose a project's message board setting: add a board, change one, switch one off, or copy the setting another project has. It always waits for your approval, which shows the board before and after and who could write to that project's manager (#873)
- A manager with those tools can read each project's boards: repository, on or off, allowlist, channels and front desk (#873)

## v8.13 — 2026-12-28 22:25 CET
- Settings has **Model for chats** beside Account for chats: new Claude chats start on the model you choose there, and New chat shows it; chats you already have keep theirs (#868)

## v8.12 — 2026-12-28 20:14 CET
- New projects now start in Auto instead of Ask, from Add project, a manager or the Ledung Helper; pick another mode when you add one, or change it in its settings. Projects you already have keep their mode (#859)
- The approval for a new project a manager or the Ledung Helper makes says which permission mode it starts in, and managers see every project's mode in their project list (#859)

## v8.11 — 2026-12-27 19:20 CET
- Windows: a program Ledung starts, such as git, no longer seems to hang after it has finished because a file helper started at the same moment holds its output open (#854)

## v8.10 — 2026-12-26 19:04 CET
- The warning about submodules in a Mistral Vibe session says to open `.gitmodules` and look for a submodule you don't know before `git fetch`, `git pull` or `git submodule update`; `git status`, `git diff` and the session's commits may show nothing of it (#850)

## v8.9 — 2026-12-26 16:33 CET
- A session on an agent this Ledung doesn't know, such as one a newer Ledung made, is named as that agent and refused in plain words, instead of being run as Claude Code (#844)
- A project's sessions can run Mistral Vibe on a Mac, off by default (`"vibe": {"enabled": true}`): it asks before it changes a file or runs a command as a Codex session does, and has Ledung's own tools. macOS lets it write only in the project, its git data, the temporary folder and folders of its own, and there not in the settings and hooks of Claude Code, Codex and git that are in the project when it starts, also when you press Allow. A git repository it makes, in a new folder or in one that was already there, has settings and hooks that are not protected: look before you use git in it. In a project with submodules, look for a changed `.gitmodules`, also in the session's commits, before `git fetch`, `git pull` or `git submodule update`; `git status` may show nothing. It can't be a manager or a chat yet, nor run in a container (#844)

## v8.8 — 2026-12-25 16:44 CET
- Ledung keeps working when an external drive or a project folder stops answering (macOS holding file access, for example): the page opens, and sessions in other folders still get their messages; a session that could not be resumed because of it starts by itself when the folder answers (#840)
- The page names a folder that isn't answering, since when, and what to do (#840)
- `not-answering.log` in the user data folder says when a folder, or Ledung itself, stopped answering and when it answered again (#840)

## v8.7 — 2026-12-25 13:25 CET
- Waiting for you is aligned left everywhere: an opened question, review or request starts where the list does, and the answer bar lines up with it, with the sidebar shown or hidden (#837)

## v8.6 — 2026-12-24 23:51 CET
- Waiting for you no longer shows orders that are done or dropped; they leave as soon as they end (#832)
- Orders in force fold into one line at the bottom, such as "3 orders in force", which opens to show each with Cancel order; a refused order, or one that waits on your word, stays at the top (#832)

## v8.5 — 2026-12-24 22:24 CET
- A new Claude Code session that ends its first turn without a word gets its message once more after a minute or two; if it still says nothing, its manager is told, or its chat says so (#826)
- A manager is told when a new session has said nothing for 5 minutes in its first turn; the task is not sent again, as it may only be slow (#826)

## v8.4 — 2026-12-24 20:27 CET
- "Drop it", "Keep it" or "Confirm order" with a note that mentions merging no longer lets a merge run by itself: the answer covers only the order it is about, and the order's own number is never taken for a pull request's (#822)
- The same goes for your words when you deny a permission request or answer a workflow proposal (#822)
- In a Claude session, a command that writes code straight to a file (`cat > file <<'EOF'` or `tee` in Bash, or a PowerShell command that does nothing but write here-strings to files) no longer asks you as "Ledung's file of locked secrets" because the code has something like `villager.secrets` in it; every other mention still asks (#813)

## v8.3 — 2026-12-24 15:53 CET
- A manager's sensitive shell command, such as a merge or a deploy, no longer stops the manager when you have not set Away: it comes to you at once as a question with Allow once, Allow always though sensitive and Deny, and the manager's turn and messages go on (#820)
- A note with "merge" in it on any question Ledung asks about a call (held while you are away or refused by auto mode too) no longer counts as a yes to merging that PR another way: the answer covers exactly the command shown (#820)

## v8.2 — 2026-12-24 14:36 CET
- A manager that is not in Auto no longer stops when an ordinary call needs your allow (a command, a file outside its folder): the call comes to you at once as a question with Allow once, Allow always and Deny, and the manager's turn and messages go on, whether you are away or not (#816)
- Allow always on such a question also covers calls that are not shell commands, as exactly that call, a sandboxed command's access to a host included; the project's settings list and remove it (#816)
- Going away names each project whose running manager is not in Auto, with a **Switch to Auto** button (#816)
- `project_settings` and `set_project_settings` cover a project's permission mode; a looser one waits for your approval, and "bypass permissions" is refused (#816)

## v8.1 — 2026-12-24 14:08 CET
- A manager can put up to ten exact commands on one question: each is shown in full, on a phone too, you can untick single ones, and one **Confirm order** lets the rest run (#815)
- A command you confirm on a manager's question runs in that manager at once, with nothing more to pass on, also while you are away (#815)
- A manager is told when your answer lets no command run, and how to ask for one that does (#815)
- A manager whose conversation Claude Code no longer has (deleted after a month unused, or the project's Claude account changed) now says so in its chat, with a **Start a new manager** button: the new one keeps its name, gets every message and answer sent to the old one since its last reply, in the order they were sent (also across failed starts and a Ledung restart), takes over its open questions and is told to read its notes first; the old chat is archived (#810)
- Such a manager is no longer started again and again: what you write to it, and what other managers and runs send it, waits for the new manager, and other managers are told so; once replaced, the old chat's message box is closed and points to the new manager, and what still comes for the old one goes to the new one (#810)
- A session whose Claude Code exits just as Ledung writes to it says why (for example "No conversation found") instead of "The session's host stopped unexpectedly" (#810)
- In the desktop app, a session's side panel has a **Browser** tab: a real browser with an address bar, back, forward and reload, where you browse by hand and watch what the session opens. The **Browser** button beside Files in the session's header opens it in one click, the panel opens on it by itself when the session you're looking at starts browsing (once a turn, so it stays where you put it), and its `browser_open` and `browser_screenshot` lines in the chat have **Show in browser** (#749)
- Sessions get `browser_open`, `browser_read` and `browser_screenshot`: they open pages in that tab, read the visible text (hidden text left out, always marked as the website's words) and see it, also while the window is hidden (#749)
- Each project keeps its own sign-ins in the browser, apart from other projects, from another Ledung's project of the same name, and from Ledung; it never opens Ledung's own page, files or `javascript:`, refuses every permission, and cancels a download a session's page starts (#749)
- Without the desktop app open, the browser tools say so and tell the session to ask you; a project in lockdown has no browser (#749)
- The desktop app run from a clone keeps its profile in the data folder of the Ledung it shows (`desktop/clone-profile`), not in a shared `ledung-desktop` folder, so a test copy's cookies and sign-ins stay with that test (#749)

## v8 — 2026-12-23 08:12 CET
The public release. Everything since v7: v7.1, v7.2, v7.3, v7.4, v7.5, v7.6, v7.7, v7.8, v7.9, v7.10, v7.11, v7.12, v7.13, v7.14, v7.15, v7.16, v7.17, v7.18, v7.19, v7.20, v7.21, v7.22, v7.23, v7.24.

## v7.24 — 2026-12-23 07:29 CET
- 3D viewer: **Measure** under a model, then click or tap two points: the straight distance between them is shown, with a line on the model. A click near a corner takes the corner exactly. (#801)
- 3D viewer: **Cut through** cuts the model open across the file's x, y or z, with a slider for how deep, and fills the cut face. Only the view changes, never the file; Reset view takes the cut and the measurement away. (#801)
- A project can have Ledung post your answers to merge questions on the pull request, as a "Decision —" comment in your words; off by default, under the project's Tickets & questions. (#794)

## v7.23 — 2026-12-23 07:14 CET
- Ask any Claude session or chat on this computer for a 3D part in words ("a box 60 × 40 × 20 mm with 2 mm walls and a lid"): it writes the part as code with exact sizes, measures the exported file and links it to open in 3D beside the chat (#799)
- Ask for a change ("make the wall 3 mm") and it changes that one size and links a new version (#799)
- It needs OpenSCAD (a 5 MB download), and asks before installing it (#799)

## v7.22 — 2026-12-23 01:57 CET
- 3D viewer: **Mark a spot** under a model, then click or tap it: that point's position in the file goes into your message as a line of its own, for you to send. ✕ takes a spot and its line away. (#800)

## v7.21 — 2026-12-23 01:12 CET
- A 3D model file (STL, 3MF, OBJ, GLB or glTF) linked in a chat or picked in the Files pane opens in 3D in the side panel, on a phone too: drag to turn it, scroll or pinch to zoom, right-drag or two fingers to move it, Reset view to start again. Its size and triangle count are under it; files up to 50 MB (#545)

## v7.20 — 2026-12-22 23:42 CET
- A manager whose project may change workflow settings can also read and set a project's model and its manager's model, by short name or full model ID (#788)
- The usage page prices Claude Opus 5.6 and Sonnet 5.6 calls, and its charts colour them first among the Opus and Sonnet models (#785)
- A session can link to a question: :q[12] shows as a chip with its number, title and whether it is open, answered or withdrawn, and a click opens it; managers and chats are told about it (#782)
- Ask about this keeps a copy of the asking session's conversation from the moment it asked, so its side chat still starts there after the session has compacted or cleared (#781)
- A side chat that can't find that moment starts from the session's current state with a note saying so, instead of failing with "No message found"; Try again on such a side chat now works too (#781)

## v7.19 — 2026-12-22 19:02 CET
- Ledung and each new session host prove to each other that they share the session's secret before anything else is said, and the secret itself never crosses the connection; a new host listens at a place made for that launch, and a host that cannot listen ends its session with that reason instead of a generic one. Sessions already running keep working until they end (Fluffy-Fluffy-and-Bouncy/Project-Ledung#502)

## v7.18 — 2026-12-21 13:51 CET
- Codex workers' commands go through Ledung's check, as a Codex manager's do: a command on the project's sensitive list is asked before it runs, also one that only reads and uses the network. (Fluffy-Fluffy-and-Bouncy/Project-Ledung#503)
- Codex sessions' commands can't read the common credential stores in the home folder (`~/.ssh`, `~/.aws`, `~/.kube`, GitHub CLI's and npm's sign-ins): a tool that needs one works only when Codex runs it outside the sandbox, which is asked. (Fluffy-Fluffy-and-Bouncy/Project-Ledung#503)
- A browser paired through a link sets up its passkey only after this computer allows it (Allow passkey) (Fluffy-Fluffy-and-Bouncy/Project-Ledung#498)
- Unlinking a computer removes every device paired through that link (Fluffy-Fluffy-and-Bouncy/Project-Ledung#498)
- The relay answers a request whose path cannot be read as an address with 400, and an unexpected error in one connection is answered with an error and logged, while the relay goes on serving every other one (Fluffy-Fluffy-and-Bouncy/Project-Ledung#499)

## v7.17 — 2026-12-20 20:37 CET
- A project can have several message boards, each with its own repo, allowlist, channels and front desk: Add another board in the project's Message board settings (#755)
- Posts from a project with several boards reach its manager marked with their board; `board_post` and `board_read` take an optional `board` when Ledung can't tell which (#755)

## v7.16 — 2026-12-20 16:11 CET
- A manager's order can rest on an answer or words you gave on your phone or another computer, signed in through the public name, not only on this computer; Settings actions on your word still need this computer (#765)
- When Ledung can't attest an order, the manager is told why and what to do instead (#765)

## v7.15 — 2026-12-19 23:18 CET
- The Ledung Helper can say why a project's manager isn't running (its end reason, an account not signed in with how to sign it in, or a start error, and when it ended), and can start that manager again once you allow it on its card (#758)

## v7.14 — 2026-12-19 22:55 CET
- Codex sessions start beside the config.toml Codex writes when you set up its Windows sandbox; a folder it trusts there is marked untrusted for Ledung's sessions, so no project's own Codex config, hooks or rules load (#754)
- The Codex sandbox setup message is written for PowerShell: `codex.cmd`, and how to set `CODEX_HOME` there (#754)
- A refused Codex start names every problem it can see at once, and says to start a new session instead of resuming one that can't be resumed (#754)

## v7.13 — 2026-12-19 18:47 CET
- Each workflow block can name the agent its session runs on (`"agent": "codex"` or `"claude"`), so a run can mix them: Codex builds, Claude Code reviews; left out, the project's worker agent (#751)
- The flow check refuses an agent unknown or switched off on this computer, a model of another agent, and a continued block on another agent than its session's, naming the block; a run checks again at the block and never starts it on another agent instead (#751)
- The workflow builder sets each block's and sub-step's agent, the block panel names it, and the diagram marks a block whose agent isn't the project's (#751)

## v7.12 — 2026-12-18 18:51 CET
- ask_user tells sessions to attach video as H.264 MP4 (or limited-range video), not full-range VP9 WebM, with an example ffmpeg command, since the browser often fails to play full-range VP9 (#747)
- The side panel opens files of any type as text when they are text, such as .java, .csv or a Makefile, in container projects too; a binary file still says it is not a text file. In a container, a folder or file whose name starts with . or $ still shows only .md, .txt and .log files, so files such as .npmrc or .git/config stay closed (#732)
- The side panel refuses a file the project's sensitive path list names, such as a .env, in local projects as it already did in container projects (#732)

## v7.11 — 2026-12-18 16:09 CET
- A question's videos and the side panel's video load only when played, and playing one stops the one before, so fewer of several videos on one page fail with a decode error; a full-range VP9 video can still fail on some computers (#744)

## v7.10 — 2026-12-18 14:18 CET
- A video that the browser's decoder fails on (a decode error, as a full-range VP9 WebM gets on some computers) now says so and what plays instead (H.264 in an MP4, or limited colour range), not that the format is unsupported (#742)

## v7.9 — 2026-12-18 10:21 CET
- An order can now be for an MCP tool call: its tool and exact arguments (or a narrow pattern) run without an Allow tap in the session it went to and in its manager; the order page and its question show the tool and arguments (#736)

## v7.8 — 2026-12-17 23:34 CET
- A video or audio file whose load broke off says it stopped loading, with Retry, instead of blaming the format (#734)
- "Can't play this format" shows only when the browser names the format; any other failure shows the browser's own words (#734)
- The side panel's video and audio players offer Download when they fail, as a question's evidence does (#734)
- A sensitive permission prompt waiting for you now explains its command in plain words under it: what it does step by step, why it's flagged and what can't be undone, written once by Haiku on the project's Claude account and marked as Haiku's reading of the command; the prompt never waits for it (#730)
- Use as answer takes the side chat's recommendation: if you asked for its view and didn't object, the recommended option or sign-off is picked, with its reasons as your answer; a choice of your own after it still wins (#719)

## v7.7 — 2026-12-17 14:57 CET
- A chat can now list the managers on this computer and on linked computers and send them messages, marked as from that chat; the manager can answer each message once (#725)
- A session with no way to reach another computer is told so, why and whom to ask, so it says that instead of guessing (#725)

## v7.6 — 2026-12-17 13:33 CET
- The Ledung Helper can update Ledung when you ask: it says which version you have and which it would install, and updates only after you allow it on its approval card (#717)
- Asked what it can see but not change, the Helper names each such setting (secrets, your browser's own, Restart and Stop, lockdown) with where you change it (#717)
- The Ledung Helper whose earlier conversation Claude Code can no longer find starts a fresh one and answers, saying so once, instead of ending with an error (#716)

## v7.5 — 2026-12-17 11:42 CET
- A project's own skills reach both agents: a Codex session gets copies of the project's Claude skills it lacks, and a Claude session the project's Codex skills, rebuilt at each start (#610)
- Project settings show where the project's skills are and which agent's are the source, with a choice: auto, Claude's, Codex's or off (#610)

## v7.4 — 2026-12-17 11:22 CET
- The side chat ("Ask about this") now ends in one **Use as answer** button: the side chat writes your answer from the conversation and puts it into the question's own answer form (the option you settled on, the sign-off, a short note), for you to check and send; nothing is sent by itself (#713)
- Removed from the side chat: **Use this** on each reply, the note box and **Send to asker** (#713)
- A container session that can't start because Docker isn't answering (engine down, errors, no answer within 20 s) now says so, with Docker's own error and "Restart Docker Desktop", instead of "container not found"; a hung Docker no longer hangs the start (#701)
- The side chat no longer tells you to type a note into the asking session's chat by hand; it also no longer takes itself for the asking session, says its tools disconnected or tries to write files (#701)

## v7.3 — 2026-12-17 09:50 CET
- After a clear (asked by a manager, by the session itself or by the workflow, or /clear typed in the chat), the fresh conversation gets the person's last 3 messages to that session, word for word with their times, answers to its questions included, so a request made only in the chat is not lost; Claude and Codex alike (#705)
- A Codex session takes a session profile: it gets the profile's MCP servers, each tool asked before it runs, so a tool on the sensitive list reaches you (#610)
- A Codex session's MCP servers are listed and can be reconnected, as a Claude session's; a reconnect reloads them all at its next turn (#610)
- A Codex session gets no MCP server its profile doesn't name: Codex's own connectors server is off (#610)
- The session row shows a Codex session's profile (#610)
- A profile that tries to set the approval policy, the reviewer, the permission profile or the deny list, or how an MCP server's tools are asked, is refused with a message saying so (#610)
- What a profile takes away of MCP tools (disallowed tools, deny rules) is taken from Codex sessions too (#610)

## v7.2 — 2026-12-17 09:39 CET
- Typing a note in Waiting for you on a computer no longer scrolls the question; it stays where it was on every key (#704)

## v7.1 — 2026-12-17 08:30 CET
- A Codex session paused while an approval prompt was open is told on Resume that the command did not run, naming it, so it runs it again instead of skipping it (#679)

## v7 — 2026-12-16 23:18 CET
The public release. Everything since v6: v6.1, v6.2, v6.3, v6.4, v6.5, v6.6, v6.7, v6.8, v6.9, v6.10, v6.11, v6.12, v6.13, v6.14, v6.15, v6.16, v6.17, v6.18, v6.19, v6.20, v6.21, v6.22, v6.23, v6.24, v6.25, v6.26, v6.27, v6.28, v6.29, v6.30, v6.31, v6.32, v6.33, v6.34, v6.35.

## v6.35 — 2026-12-16 22:56 CET
- Typing a note on a question on an iPhone no longer makes the question jump up and down with each key (#693)

## v6.34 — 2026-12-16 22:29 CET
- On a phone, a question in Waiting for you has a one-row header ("← List", the arrows, "N of M waiting", go to conversation, close), and the page's banners fold into one line you tap to open (#692)

## v6.33 — 2026-12-16 21:50 CET
- On a phone, while you type a note on a question, the computer tabs, banners and the question's header step aside and the answer bar shrinks to one row, so the question shows above the keyboard (#690)

## v6.32 — 2026-12-16 20:50 CET
- The note in the "Your answer" bar and the sign-off note open as plain text fields on a phone, not as phone-number fields (#685)

## v6.31 — 2026-12-16 20:18 CET
- A linked `.html` file opens in the file viewer as the live page, its scripts and buttons working, sandboxed so it can't reach Ledung or the network; "Phone width" tries it at a phone's width (#683)
- `ask_user` takes an `.html` or `.htm` evidence file (up to 2 MB, kept when asked), shown live on the question page in the same sandbox, on a phone too (#683)

## v6.30 — 2026-12-16 19:10 CET
- Waiting for you: "Your answer" is one bar floating at the bottom of a question, review or request at every width: what's left as a short checklist, the note, Send with "needs N more", and Withdraw under "…"; the right-hand column is gone and the question uses the full width (#682)

## v6.29 — 2026-12-15 18:38 CET
- Ask about this: an open question, review or request in Waiting for you that a Claude Code session wrote has a side chat that asks a read-only copy of that session, forked when it asked; questions Ledung wrote, a Codex session's and the Ledung Helper's say instead why they have none. Nothing reaches the session unless you press Send to asker, and the side chat stays readable, folded, once the question is answered (#575)
- Usage shows a side chat's use under the session that asked, as "Side chat" (#575)
- Two locked values written so that one runs into the other are both hidden in full, where part of the second could show before (#575)

## v6.28 — 2026-12-15 16:29 CET
- Claude sessions are no longer told, with nothing changed, that their need_refused_call instruction is gone, after starting and again after every compact or clear (#625)

## v6.27 — 2026-12-15 16:17 CET
- Pause on a Codex session that is working interrupts its turn at once; on Resume the session is told it was paused and picks up where it stopped (#609)

## v6.26 — 2026-12-15 16:04 CET
- A Codex session's replies are labelled Codex, its message box says "Message Codex", and its header shows the Codex account instead of the project's Claude account (#595)

## v6.25 — 2026-12-15 15:18 CET
- A Codex manager that runs a held command again just as you answer Allow once no longer brings you a second question for it: the answer tells it to retry, and that retry runs once (#655)

## v6.24 — 2026-12-15 11:48 CET
- On a computer that trusts this one's screen, its tab pairs itself again when its pairing is lost, with no code and no press; pairing a window again replaces that window's earlier device in Settings → Phones (#663)
- The not-paired page and the Pair through the link bar say that each browser, and the Ledung app, pairs on its own (#663)
- The desktop app writes a renewed pairing to disk at once, and when hidden or quit, so a Force Quit right after a renewal no longer loses a computer tab's pairing (#663)

## v6.23 — 2026-12-15 11:23 CET
- Someone with only Codex, and no Claude Code, can set up Ledung: the first check names Claude Code and Codex, passes with either, can switch Codex on, and without Claude Code the setup goes on with Ledung's own forms instead of the Helper (#612)
- A project's agent is in its settings (General → Its agent): New session in the sidebar and its manager's workers run on it, and its manager's start offers it first; with only Codex here, a new project runs on Codex (#612)
- Chats can run on Codex: New chat has an agent choice while Codex is on (#612)
- Without Claude Code, New project opens the plain form, since the Ledung Helper runs on Claude Code (#612)

## v6.22 — 2026-12-14 14:12 CET
- A change to a project's sensitive list now reaches its running sessions at once: a running Codex manager holds a newly added pattern on its next command, and stops holding a removed one, without a stop and resume (#650)

## v6.21 — 2026-12-14 10:53 CET
- Codex managers on Windows start when Ledung's data folder's path has a space (a user name like `Jane Doe`): the check's launcher is given by its short 8.3 path; with no short path the manager still refuses, saying why (#649)

## v6.20 — 2026-12-14 09:27 CET
- Codex sessions and Codex managers now run on Codex 0.175.0 or 0.177.4, the versions Ledung was tested with; another version is refused with a message naming both and how to install 0.177.4. codex_job runs on both too. (#651)

## v6.19 — 2026-12-14 00:27 CET
- A Codex session can be a project's manager on Windows: its check of sensitive commands runs without `/bin/sh`, and the manager does not start if that check can't run (#639)

## v6.18 — 2026-12-13 22:48 CET
- On Windows, a session running `gh` from PowerShell or cmd gets gh again instead of a "How do you want to open this file?" prompt; those calls go out unsigned, Git Bash's are still signed (#643)

## v6.17 — 2026-12-13 22:11 CET
- Codex sessions reach the network for every command, as Claude sessions do: a Codex manager can now run `gh` and `git push`, and a command allowed by you or away mode no longer fails to connect (#641)

## v6.16 — 2026-12-13 21:08 CET
- A Codex session's denied call no longer ends its turn: Codex skips the command and goes on, so a Codex manager keeps working while you answer a call the judge sent you (#631)
- A Codex manager's commands on the project's sensitive list now come to you even when Codex's sandbox would have run them without asking: Ledung holds the command and asks you, and your Allow once lets the manager's retry run (#631)

## v6.15 — 2026-12-13 20:11 CET
- Codex sessions on Windows: a command you allow now runs instead of failing with "setup refresh had errors". The approval card names the project folders it asks to write to, and your Allow lets it write there only; a command that asks for more, or for a folder on Ledung's deny list, is refused without asking you (#634)

## v6.14 — 2026-12-13 19:30 CET
- Codex on Windows: an order, a grant or Allow once that names a command now covers it when Codex wraps it in PowerShell with a double-quoted path, whichever PowerShell it names, the Microsoft Store one included (#633)

## v6.13 — 2026-12-13 18:08 CET
- Codex sessions and jobs start on Windows with Codex installed by npm: Ledung runs the script behind `codex.cmd` instead of failing to start it (#626)
- On Windows, Codex's sandbox profile uses Codex's own name for the whole disk, which it accepts there; macOS is unchanged (#626)
- When Codex's elevated Windows sandbox isn't set up, Ledung says so and how to set it up once, instead of a failed sandbox check (#626)
- A Codex command on Windows, wrapped in PowerShell, is judged as the command it runs: an order, Allow once or a merge on your answer that names it applies (#626)

## v6.12 — 2026-12-13 08:42 CET
- A project's manager can run on Codex: choose it under "Its agent" when you start the manager, on a computer where Ledung's check that an approved Codex command can't read a denied file has passed (#606)
- A Codex manager's sensitive calls come to you as before; its other commands and file changes are decided by a second Codex, the judge, which allows them or sends them to you as a question while the manager goes on, each verdict shown in its transcript (#606)
- Away mode covers a Codex manager: a merge runs only when it sends it pinned to the PR's head, Ledung tells it that exact command otherwise, and the away log marks decisions about a Codex session (#606)
- A Codex manager's prompt shows the Codex account's plan windows, and a Codex manager restarted after a Ledung update gets a new thread with the new tools, the transcript saying so (#606)
- Codex sessions no longer list need_refused_call, which only Claude Code's auto mode uses (#606)

## v6.11 — 2026-12-13 08:29 CET
- A Codex session reads the project's CLAUDE.md where a folder has no AGENTS.md, and gets your own CLAUDE.md and the project's CLAUDE.local.md from Ledung, with a note on the tool names that differ from Claude Code's (#605)
- A Codex session's transcript lists, at each start, resume and clear, the instruction files Codex loaded and the ones Ledung passed; a file over 32 KiB is cut with a line saying so (#605)
- A Codex session gets the workflow's start-reading list again after a clear and after a compact, as a Claude session does (#605)
- A Claude session in a project with only AGENTS.md gets it added to its system prompt (#605)

## v6.10 — 2026-12-13 00:35 CET
- A Codex session's approvals and Ledung tool calls pass the same checks as a Claude session's calls: Pause and usage stops hold them, a stop refuses them, the always-asked tools go to you, and Allow once, Allow always, orders and merges on your answer apply (#604)
- A Codex session is told why Ledung declined a request, with any question number: a command or file change at the start of its next prompt, a Ledung tool call in that call's answer (#604)
- Pause says what it holds for a Codex session: its next approval or Ledung tool call; commands Codex runs without asking go on (#604)

## v6.9 — 2026-12-12 23:23 CET
- The Ledung Helper can tell you where a project's workflow runs are, and for one run its steps so far and what it waits on now, in plain words (#600)
- Ask the Helper to start work on something in a project's workflow and it starts a run that the project's manager coordinates; a run whose steps start sessions waits for your approval card (#600)
- A run's full status, the manager's too, now says what the run waits on: a session, your answer, the manager's own step or its place in line (#600)

## v6.8 — 2026-12-12 23:01 CET
- A Codex session sends every approval to Ledung: its threads name the person as the reviewer, and a thread Codex would review itself ends the session before its first turn (#603)
- A Codex session is refused while Codex's sign-in folder holds its own `config.toml`, `rules` or `hooks.json`, naming them: they could run commands or add tools Ledung never sees (#603)
- A Codex session's transcript says once that its approvals come to Ledung, and whether an approved command still can't read what Ledung denies on this system (proven on macOS) (#603)

## v6.7 — 2026-12-12 22:40 CET
- The Ledung Helper sets up every agent Ledung runs, Claude Code and Codex: it lists each one's settings, switches one on or changes its program or sign-in folder after your approval card, and points you to Accounts to sign in yourself (#598)
- The Helper can set which agent a project's workers run on, among those switched on; its manager stays on Claude Code, and the change waits for your approval card (#598)
- The setup's accounts step names each agent switched on, and with more than one, the basics step asks which one the project's workers run on (#598)

## v6.6 — 2026-12-12 22:05 CET
- A manager can restart itself to load new Ledung tools, its profile and settings: it keeps its conversation, gets the note it left, and the page shows a countdown with Cancel restart first. Other sessions can't restart themselves (#597)

## v6.5 — 2026-12-12 18:59 CET
- A Codex session's commands can't read Ledung's data folder, the project's files on its sensitive list, other projects' locked folders or Codex's sign-in; a computer whose Codex sandbox doesn't keep the data folder unread runs no Codex session (#581)
- A Codex session's transcript says that a command Codex's sandbox refuses is not shown, and the lockdown settings say Codex sessions are kept out too (#581)

## v6.4 — 2026-12-12 18:37 CET
- Start a Codex session from a project's menu (New Codex session), or have a manager start one with start_session's `provider: "codex"`; a Codex session shows a Codex badge, offers Codex's own models and efforts, and hides Remote Control, profiles and MCP servers (#580)
- A Codex session's tokens are recorded against it as Codex's, and the usage sidebar shows the OpenAI plan's 5-hour and weekly windows while a Codex session is open; a usage stop on the Codex account holds Codex sessions only (#580)
- Settings → Accounts has a Codex account: Ledung makes its own Codex sign-in folder, you sign in with `codex login` in your own terminal, and Ledung never reads the sign-in (#580)

## v6.3 — 2026-12-12 13:40 CET
- A session can run on OpenAI's Codex (0.175.0) instead of Claude Code, with Codex switched on in the config: it streams into the page, its commands and file changes are asked like Claude Code's (sensitive ones only of you), it can use ask_user and the other session tools, and it carries on through a Ledung restart. The page's choice of agent comes later (#579)
- A Codex approval shows only the buttons Codex offers: no "Allow for this session" where it has none or for a file change, and "Deny and stop the turn" where denying ends Codex's turn (#579)

## v6.2 — 2026-12-12 10:31 CET
Nothing in this release changes what Ledung does.

## v6.1 — 2026-12-11 08:44 CET
- Any question can carry evidence files now, not only a review: give `evidence` as `{ text, files }` (#576)
- Audio and video can be evidence: they play on the question page in the browser's own player, streamed from the project file, with a Download link when the browser can't play one and a "changed since asked" chip when the file changed after it was asked (#576)
- A `.md` evidence file is shown rendered, folded with Show all, with a Rendered / Source switch and Copy; older questions' `.md` files too (#576)
- A question's blocks combine freely: options beside a review's sign-off, a review without its sign-off (`sign_off: false`), one keyed decision on its own; screenshots asked with options now answer the options beside the verdicts (#576)
- At a workflow's review step `sign_off` alone moves the run, and at a question step options at the top move it beside screenshots, plain outcome words as well as options with outcomes (#576)
- A refused evidence file now says in one sentence which kinds evidence takes, audio and video included, and more than 10 evidence files are refused in plain words instead of a validation dump (#576)
- Sessions can hand one read-only job (a review, a summary, a search) to OpenAI's Codex with the new `codex_job` tool and get its answer back; off unless `"codex": {"enabled": true}` is in the config, and refused in lockdown level B and container projects (#573, #56)
- A Codex job's tokens show in its session's usage, marked "Codex job (OpenAI)", and are never published with a Claude account's usage (#573)

## v6 — 2026-12-09 17:07 CET
The public release. Everything since v5: v5.1, v5.2, v5.3, v5.4, v5.5, v5.6, v5.7, v5.8, v5.9, v5.10, v5.11, v5.12, v5.13, v5.14.

## v5.14 — 2026-12-09 08:35 CET
- Audio files in a session's folder (WAV, MP3, Ogg, Opus, FLAC, M4A, AAC) play in the page, from the Files pane and from links in the chat, with play, pause and seeking (#569)
- Sign-in commands start Claude Code by its full path, quoted, so they work pasted into a fresh terminal even when `claude` isn't on its PATH (as on a Mac after the installer) (#550)
- "Open a terminal for me" next to a sign-in command opens Terminal on macOS, or on Windows a Windows Terminal window (a PowerShell window without it) running it, so you only type `/login`, from the computer Ledung runs on; the page then says which terminal opened, or why none did (#550)
- With only the Claude desktop app's own copy of Claude Code, the first start's check and the sign-in help say so and show how to install Claude Code, instead of a command that can't find it (#550)
- How to sign in or install Claude Code is now numbered steps, everywhere it is shown (the not-signed-in and not-installed notices, the first start's check, a refused session start, and Settings → Accounts): each command in a box of its own with a Copy button, and what to type inside Claude Code, `/login`, a step of its own (#550)
- "Open a terminal for me" and the sign-in steps start Claude Code in the account's own folder (`~/.claude` for the computer's own login) rather than the home folder, and a step says to choose Yes when Claude Code asks whether to trust the folder: in the home folder its "No, exit" was chosen, so Enter quit (#550)
- The not-signed-in and not-installed notices at the top of the page show one line each with a "Show steps" button, so several at once no longer push the page, Settings included, off a phone's screen (#550)
- With only the Claude desktop app's own copy of Claude Code, an account's sign-in in Settings → Accounts, and the note after adding one, show how to install Claude Code instead of a `claude setup-token` that can't run (#550)
- The computer's own sign-in steps make `~/.claude` before going into it, so they work on a computer that has never run Claude Code; the long-lived token command starts this Ledung's own Node by its full path (#550)

## v5.13 — 2026-12-08 23:19 CET
- Stopping a paused session no longer lets the tool call it was holding run; the held call is refused (#217)

## v5.12 — 2026-12-08 22:31 CET
- A manager that ends before it gets going no longer answers "never got far enough to be resumed": start_manager says why it ended, and for an account that isn't signed in names it and points to Settings → Claude & usage → Accounts (#514)
- The message start_manager sent to such a manager is kept and reaches the fresh manager the next start_manager starts (#514)

## v5.11 — 2026-12-08 21:15 CET
- In a request, after a screenshot is opened large with the mouse, the Right and Left arrow keys step through the shots in the judge, instead of moving between the thumbnails behind it; closing it puts you back on the thumbnail (#558)

## v5.10 — 2026-12-08 19:45 CET
- In the Files pane, a picture or video opened from the tree has ‹ › with its place in the folder, and the Right and Left arrow keys go to the next and previous picture or video there, wrapping round (#558)
- A workflow outcome can name a check: when a session reports it, Ledung runs the project's command for that check (project → Workflow → Outcome checks) and refuses the step if it says no (#497)
- The Runs list shows a refused step with what the check printed, and **Take "…" anyway** takes it with your name; your own answers are never checked (#497)
- The builder's outcome panel edits an outcome's check: its name, the line that passes it and the outcome to report instead (#497)
- A chat's header has Search (Ctrl+Shift+F): it finds text anywhere in the session's conversation, also what the page has not loaded, and a hit jumps there, loading the earlier messages up to it. (#446)
- Tool calls and their output are searched with "Also tool calls and output" ticked; a jump to one switches Show tool calls on. (#446)
- A jump to a message now lands on any kind of item (your message, an event, a tool call), not only a reply. (#446)

## v5.9 — 2026-12-08 13:55 CET
- A question's screenshots and a review's evidence can be animated GIF or WebP, kept as they are and played on the question page (#552)
- Click a screenshot to open it large; zoom with the wheel or a pinch, sharp pixels from 100 %, drag to move, Esc to close, on the phone too (#552)

## v5.8 — 2026-12-06 13:08 CET
- A call auto mode refuses no longer goes straight to Waiting for you: the session shows "N refused calls" with the list (time, call, the classifier's reason, what became of it), and you are asked only when the session needs the call (#548)
- A session that needs a refused call asks for it with a one-line reason (the new `need_refused_call`), and you get the permission question with the exact call and that reason (#548)
- Ledung still asks you when a session ends its turn stuck on a refused call, says it can't go on, or makes the same refused call again; a call on the project's sensitive list still comes at once (#548)
- A refused call's question closes as no longer needed (kept in history) when its session is stopped by you or its manager or is archived, its workflow step is reported, or the same call runs later; closing Ledung keeps them for when the session resumes, and nothing is ever allowed by closing (#548)
- Waiting for you shows several refused calls from one session as one card, and puts those whose session has ended or moved on under "Possibly no longer needed" with Dismiss these (#548)
- Sessions that already run get Ledung's updated instructions: an idle manager or chat is compacted once per change (restarted first, keeping its conversation, when needed), and its chat says "Instructions refreshed for Ledung X.Y."; a working session gets the changed lines as a note with its next message instead (#546)
- A session's locked secrets keep reaching its commands when their files are removed from outside (a temp-folder clean-up, for one): Ledung writes them again before the session's next command, and when a secret is added. (#337)
- The files a local session's locked secrets reach its commands through are no longer in the temp folder, which Windows Storage Sense and the like clean by themselves, but in Ledung's own runtime folder (on Windows `%LOCALAPPDATA%\Ledung\Runtime`). (#337)
- When Ledung can't write them, the session says so in its chat ("Its locked secrets can't reach its commands: restart the session."), its 🔑 list shows them as not reaching it, and the session is told why its variables are empty, instead of commands just failing. (#337)

## v5.7 — 2026-12-02 17:05 CET
- On a question, review or request page, 1–9 pick straight after it opens, in the first part still to answer (a review's sign-off: 1 Accepted, 2 Changes needed; screenshots only: a digit opens them to judge); after a pick the focus moves to the next open part, or to Send when nothing is left. (#542)
- Tab and Shift+Tab on a request page go part by part: a decision's options, the sign-off's two buttons and the evidence thumbnails are one stop each, ↑ / ↓ (or ← / →) move inside one without leaving the request, and Space or Enter picks; Enter on "Other answer" puts the cursor in its box. (#542)
- Tab on a request page with nothing focused starts at the request instead of the sidebar, Shift+Tab goes to Send; a clear focus ring in dark and light, and a short key line at the bottom ("1–9 pick · ↑↓ move · Tab next part · Ctrl+Enter send · Esc back", ⌘ on a Mac), hidden on a phone. (#542)
- A review's evidence image open large steps to the previous and next image with ← / →, Tab stays in it, and Esc puts the focus back on its thumbnail. (#542)
- Ctrl+Enter held down or pressed twice quickly sends a request only once; a draft with an "Other" answer no longer pulls the cursor into its box when the page opens. (#542)
- Options, decisions, the sign-off and Send have screen-reader names and roles (the sign-off and options as radio groups; the option's number and label, with its detail read as a description). (#542)
- Every published Ledung comes with the newest Claude Code (Agent SDK) of its day; this one with 0.3.334, so model "fable" is Claude Fable 5.2. (#540)
- A Claude Code older than the one Ledung was built with no longer stops sessions: they start, and the page warns, down to 2.1.295, below which sessions are refused as before. (#540)
- "Run claude update" in that warning and in Settings → Claude Code updates your Claude Code and shows how it went; new sessions use the new version. (#540)
- After a Ledung update, Ledung runs `claude update` once by itself when Claude Code is behind, without holding up the start. (#540)
- Usage costs for Claude Fable 5.2 and Mythos 5.2 at their own price, $8 / $40. (#540)
- A model Ledung has no price for shows "price unknown" instead of a near model's price, and a total that leaves such calls out says so ("$0.308 + unpriced calls"): in a session's usage, on the Usage page, in the session list and in shared usage. (#540)
- Sessions can colour their messages: status chips (✓ done, ! needs attention, ✕ problem, i information, – unimportant), highlighted words, three free colours they explain in the message, and tinted boxes (GitHub's `> [!NOTE]` and friends); the same on question and review pages, and as marker and words in notifications and in question, review and decision titles (#537)
- Ledung teaches every session the colour notation; a project's Settings → Tickets & questions → Colours in messages switches the teaching off, and colours already written stay (#537)
- A table in a message that is wider than the message scrolls sideways on its own, so words and status chips in narrow columns no longer break mid-word on a phone (#537)
- Waiting for you: a click on a project's chip shows only that project, and All is the first chip; hiding a project from All moves to a "⋯ Hide…" menu, and a hidden project keeps its dimmed chip and count (#522)
- Waiting for you on a phone: the project chips are one row that scrolls sideways, with the title and tally on one line, so the questions start near the top (#522)

## v5.6 — 2026-11-30 21:26 CET
- Waiting for you: a review or request whose evidence has pictures now shows the screenshot chip with their count, like a screenshots question; text-only evidence shows none (#535)

## v5.5 — 2026-11-30 20:38 CET
- No limit on how many sessions work at once any more: only the resource limits and usage stops you set hold work back; an old `maxWorkingSessions` in the config is ignored (#531)
- Other trackers (Linear, Jira and other MCP servers): a tool that posts is asked about once in the project's Signature settings (a ✎ badge on the project), and after you pick its field every post through it ends with the project's other-trackers text ("— via Ledung for <your name>" by default); never twice, never on read-only tools, and every post through them is recorded for the coming Outbox (#513)
- The Outbox, a new chip at the foot of the sidebar next to Usage: everything sessions posted outside Ledung in the last 30 days (GitHub issues, comments, PRs, reviews, edits and API writes made with gh, other trackers' posts, board posts), signed or not, with links, filterable by project and run; it works on a phone too (#513)

## v5.4 — 2026-11-29 12:34 CET
- An asleep manager now looks asleep in the session list: its title is greyed out like an ended session's, and an empty sea takes the place of its ship until it wakes (#527)
- Each project's settings can stop its manager when idle, to free its memory: off by default, after 3 h when switched on; the sidebar shows such a manager as asleep (#524)
- An ended manager, stopped when idle or by hand, is resumed by every message, answer or note to it, from the person, another manager here or on a linked computer, its sessions, runs, the board and away mode; list_managers lists it too (#524)
- `gh issue create` in a session's shell now ends the new issue with the project's signature ("— via Ledung for <your name>" by default), and issue comments, PR comments and reviews get theirs when set; never twice, and every other `gh` command is unchanged (#513)
- What sessions post with `gh` (issues, comments, reviews, PRs, edits, `gh api` writes) is recorded locally for the coming Outbox, unless the project's Record outside posts is off; switching it reaches the project's running sessions at once (#513)

## v5.3 — 2026-11-28 09:54 CET
- A linked video file (`.mp4`, `.m4v`, `.mov`, `.webm` or `.ogv`) in a chat or the Files pane now plays beside the chat, with play, pause, seek and full screen; it streams, so a large file starts at once (#520)
- A video the browser can't play (such as HEVC or ProRes) says so instead of showing a blank player, and one with sound but no picture says that (#520)
- Each project's settings have a Signature group: a text per place (PR descriptions, commits, new issues, comments, other trackers), Ledung's default to start with, editable, with Restore default and an Off that clears them (#513)
- PR descriptions and commits made by a project's sessions now carry that project's lines instead of Claude Code's own: with Ledung's default, PRs end with "— via Ledung for <your name>" in place of "Generated with Claude Code", and commits keep the Co-Authored-By trailer; switch a project's signature Off, or edit its texts, if it shouldn't (#513)
- A changed signature reaches the project's running sessions at once (#513)

## v5.2 — 2026-11-27 13:52 CET
- A project's old, ended managers that a newer manager replaced can now be archived, from the sidebar menu, the session header or by the project's manager with archive_session, whose list_sessions now names them; the current manager still can't be (#515)
- A manager that never got going is archived by itself when a fresh one replaces it (#515)
- Every question is now stored the same way as a request: questions asked before are converted once when Ledung starts after the update, and open, answer and move runs exactly as before; answers already given are not changed, and Ledung's own permission questions are left as they were (#509)
- A question can hold several parts on one page: context, screenshots to judge, evidence files, several decisions and a sign-off, answered together and sent once (#502)
- A review may now come with screenshots to judge and follow-up decisions, on the same page (#502)
- Your answers on a request page are kept as you go, so you can start on the phone and finish at the PC; a request open on both shows the other device's answers as they are given (#502)
- A request is one entry in Waiting for you with a "3 to answer" chip, one notification, and one line in the manager's chat (#502)
- At a workflow's person step, a request moves the run by its sign-off or its one decision with outcomes; the rest goes to the coordinator (#502)
- Every question, review and screenshot question in Waiting for you now opens on the same page, with Send answer and Withdraw on the right (at the bottom on a phone); a request's decisions look like a question's options, with who-picked-what borders, costs and opinions, stacked one under the other (#502)

## v5.1 — 2026-11-23 14:53 CET
- Managers on linked computers now wake each other on every message, as managers on one computer do: the cap of 6 wakes an hour is gone; messages within 5 s of each other still wake once (#506)
- A restart that finds Ledung's port still in use waits up to 30 s for it, instead of failing at once (#503)
- A start that can't get the port leaves every session running and says so; the next start reconnects them (#503)
- The log says what stopped or restarted Ledung (Stop Ledung, Restart, the tray icon, an installed update, a signal) (#503)
- Resource limits: no command is refused by its name any more (`git status`, scripts and known heavy commands alike, for subagents too); reserving before heavy work stays, and what actually runs is judged as before. (#500)
- Resource limits: a session whose work goes over without a booking is told what it used, the commands that were busy and what they usually use: "reserve before it next time". (#500)
- Usage page: the "Never needs a reservation" list and button are gone; heavy commands are listed for information. (#500)
- Resource limits: read-only git (`git status`, `log`, `diff`, …), all of `gh` and text tools like `cut` or `jq` never need a reservation. (#356)
- Resource limits: a command is learned as heavy only if its own processes were busy, not a short script after a build or a status loop beside it. (#356)
- Resource limits: shell words like `for` and `while` are never taken for commands. (#356)
- Resource limits: marks learned before this release no longer refuse anything on their own; they count again once a command is seen to take over 10 seconds. (#356)
- Resource limits: a refusal says what it was learned from (how many jobs or unreserved stretches, and when) and that the command can be marked "never needs a reservation" on the usage page. (#356)
- Resource limits: a reservation is now a pass for the session and its subagents, kept until `release` or until the session's work is over (no turn, nothing in the background, nothing of it running), instead of ending when its first processes end. (#356)
- Resource limits: a job quiet for 2 minutes (and within the memory it booked) is parked and holds no room (a build's leftover daemon no longer blocks the line); when its work starts again it is checked against the limits, and a known heavy command that doesn't fit is told to wait with its old place in line. (#356)
- Resource limits: a session waiting for its reservation is never stopped as idle, a go's 10 minutes count from when it reaches the session, and the manager is told when a session has waited 30 minutes and again when it may go. (#356)
- Resource limits: commands that free resources (stopping processes, a lock script's `release`, `npm run stop`, `docker compose down`, `gradle --stop`) always run, even while a session is held; release builds (`--release`, `-c Release`) are not among them. (#356)
- Resource limits: a heavy job started detached (`… &`, `nohup`) counts as its session's and is learned, and Pause and Stop on its card reach it; a process Ledung took as the job's only by when it started is paused or stopped only if its command line is the session's detaching command, so another program is never touched. Stop's confirm counts only what it will end and names what it leaves alone, the page says the same after Pause or Stop, and a stopped job's card goes away instead of staying for a program it left alone; until then it says "Stopped by you" and can't be stopped twice. When Ledung can't check those processes just now, Pause, Resume and Stop say "try again" and do nothing, and a process once proven the session's never needs that check again. (#356)
- Resource limits: "Waiting for room" says who holds it (jobs with what they booked and use, WSL, other programs); sessions see other sessions' jobs only as counts and figures. (#356)
- Machine panel: job cards show ready, busy, parked and "resumed above the limits"; parked jobs fold under the others; the memory bar's tooltip names WSL's share, with a one-time hint on making WSL give its cache back; "park after" and "tell the manager after" sit with the other limit settings. (#356)
- Session header: "Waiting for its reservation" while a session's reservation is in line. (#356)
- Usage page: "Never needs a reservation" lets you add your own commands to the light list. (#356)

## v5 — 2026-11-23 00:31 CET
The public release. Everything since v4: v4.1, v4.2, v4.3, v4.4, v4.5, v4.6, v4.7, v4.8, v4.9, v4.10, v4.11, v4.12, v4.13, v4.14.

## v4.14 — 2026-11-21 23:49 CET
- Desktop app on Windows and Linux: starting it again while its window is closed and Ledung is stopped now starts Ledung and shows its page, instead of a page with nothing behind it (#490)
- Mac: a Dock click, Finder or `ledung` on the desktop app left running hidden after an update now restarts it into the new version instead of showing its update banner (#485)

## v4.13 — 2026-11-21 23:30 CET
- The browser tab, the desktop app's window and taskbar entry, the installed app and the empty view now say "Ledung" instead of "Project Ledung" (#428)

## v4.12 — 2026-11-21 22:24 CET
- The passkey sign and set-up pages, the "Not signed in" / not-paired page and the pairing page are now dark, in the main page's dark colours, even in a browser set to light (#481)
- The passkey sign page in the browser says what you are signing and for how long: a Mac logs on until you log it out or 14 days unused, a phone unlocks for 30 minutes, one change is signed once; with one clear Touch ID button (#481)
- The passkey set-up, "Not signed in", not-paired and pairing pages say what to do next and the time limits that apply (#481)

## v4.11 — 2026-11-21 22:18 CET
- The page tries to reach Ledung again every half second while it is away, and at once when its window or tab is shown again, so the update banner comes within about a second of Ledung being back instead of after up to 10 seconds (#488)

## v4.10 — 2026-11-21 20:38 CET
- On Windows and Linux, the desktop app left running with its window closed takes an update when it is started again, instead of showing its window with a restart banner to press (#479)

## v4.9 — 2026-11-21 13:41 CET
- The desktop app opened from the Start menu, Dock or Finder after an update now starts Ledung in the background when none runs, instead of opening a window with nothing behind it (#477)

## v4.8 — 2026-11-21 12:04 CET
- Desktop app: Copy Image now works on pictures in another computer's tab; it used to copy nothing there (#451)

## v4.7 — 2026-11-21 11:53 CET
- Pairing: pressing Pair now leads to a page that says plainly whether this browser is paired, and what to do next (#466)
- Pairing: the Pair button greys and says "Pairing…" while it works, so a slow first press no longer looks like nothing happened (#466)
- Pairing: when a browser in another computer's frame drops the pairing cookie, the page says so and why, removes the unusable device and offers to pair again or in a tab of its own (#466)
- Pairing: pressing a used pairing link again says when it was used and whether that pairing worked, and pairs this browser if the first never arrived (#466)

## v4.6 — 2026-11-20 16:10 CET
- Pairing another computer's tab inside the Ledung app works with one press of Pair: the app no longer cancels the redirect back to that computer's page (#468, #466)
- A tab or browser whose daily cookie renewal was cut off (a restart, a dropped connection) stays paired and gets the new cookie again, instead of being removed as a copy (#468)

## v4.5 — 2026-11-20 15:44 CET
- In Ledung's desktop app on a Mac, a change that needs your passkey now offers **Sign in the browser**: your browser opens a one-time link, shows what is signed and asks for Touch ID, and the app's change then goes through by itself (#463)

## v4.4 — 2026-11-20 15:23 CET
- After a linked computer is unlinked (or its link lost) and linked again, its tab here paired through the old link counts for the new link's trust, instead of still asking for a passkey (#462)

## v4.3 — 2026-11-20 15:07 CET
- Linked computers survive a crash right after a save: links.json is flushed to the disk and kept with a backup, which Ledung loads (and logs) when links.json can't be read (#460)
- The config file, sign-ins, locked secrets, the relay link and its admin file, certificates, the usage key and session secret files are flushed to the disk before they replace the old file, so a crash can't leave them empty (#460)

## v4.2 — 2026-11-20 14:31 CET
- The desktop app runs the installed Ledung's code however it is opened (Start menu, taskbar, Dock, Launchpad, Finder, "Open in the Ledung app"): after an update it brings itself up to date at start, before its window opens (#455)
- An app whose own `ledung` has the same version as the app no longer restarts over and over when another install of Ledung runs (#455)
- In the desktop app, Reload (⌘R or Ctrl+R, View → Reload, Force Reload) after an update restarts the app into the installed version instead of reloading only the page (#455)

## v4.1 — 2026-11-20 14:23 CET
- Desktop app: New window in a linked computer's tab opens a new app window at your own start page, as in your own tab; needs this version on both computers (#454)
- The desktop app on a Mac no longer waits forever for a Touch ID prompt that never comes: a passkey check there says in one line to make the change in your browser, and offers to open that page in it (#427)

## v4 — 2026-11-20 01:20 CET
The public release. Everything since v3: v3.10, v3.11, v3.12, v3.13, v3.14, v3.15, v3.16, v3.17. v3.1 to v3.9 came before the changelog per release: their changes are listed by date, under "Earlier, by date" in CHANGELOG.md.

## v3.17 — 2026-11-20 00:11 CET
- Desktop app: right-clicking gives a menu, as in a browser: Copy Image and Save Image As… on a picture (screenshots too), Copy Link Address on a link, Copy on selected text, and Cut, Copy, Paste and Select All in a text box (#447)
- Desktop app: Ctrl+F (⌘F on the Mac) opens a find bar, as in a browser: it highlights the matches on the page and shows "n of m"; Enter and Shift+Enter go to the next and previous match, Esc closes it. Also Edit → Find… (#445)

## v3.16 — 2026-11-19 23:07 CET
- Update Ledung from npm no longer restarts into the old version without saying so: when npm finishes but Ledung's folder still holds the old version, the update stops and shows npm's output and where npm installs to (#435)
- After an update's restart, Settings → Update & restart says when Ledung still runs the old version (#435)
- An npm update's outcome, and why it stopped, now goes to ledung.log too (#435)
- Settings → About names the version that runs, not one installed after Ledung started (#435)
- Desktop app: when the tray icon's **Open Ledung** opens the browser instead of the app, it now says why, once in Ledung's log and once in a banner on the page that opens, for example that Electron's package is missing or the app could not be made. With `"desktopApp": false` it says so in the log only. (#434)

## v3.15 — 2026-11-19 22:25 CET
- What changed is now listed per release instead of per day: a changelog of the dev builds and one of the public releases, each heading with the version and when it was published. Settings → About links to both, online at projectledung.com/changelog and projectledung.com/dev-changelog, your own update channel's first. On an install from a clone, Check for updates still lists what is new on main. (#417)

## v3.14 — 2026-11-19 22:05 CET
- Managers can start with only the plugins and MCP servers managers on this computer actually used in the last week, when the workflow's profiles file turns it on with `"learnManagerTools": true`; the rest are left out, which saves tokens on every turn. context-mode is never kept. Ledung learns this from managers' calls, starting from the past week it has stored, and drops nothing before managers have run here for a week. Off when the workflow doesn't say. (#431)

## v3.13 — 2026-11-19 21:49 CET
- Desktop app as the way in on your computer: the tray icon's **Open Ledung** now opens the app, making it the first time as `ledung` does, and the Mac's Ledung icon in Applications opens it when Ledung is already running, as `ledung` and the Windows icons already did. A browser on the same computer now shows **Open in the Ledung app** at the top of the page and in Settings → Look & feel → App instead of offering to install the page. It is only a hint: the page keeps working in the browser, and **Not now** hides it there for good. Phones and other computers are unchanged, and with `"desktopApp": false` everything opens the browser as before. (#409)

## v3.12 — 2026-11-19 20:48 CET
- Desktop app: Update Ledung now updates the app too. When the app's windows are hidden it restarts by itself into the new version; with a window in front, the page says "Ledung was updated — restart the window to finish the update" with **Restart window**. Only the window restarts: Ledung and its sessions keep running, and a hidden window comes back hidden. An update that brings a new Electron downloads it at that restart; offline, the app keeps its Electron with the new Ledung when that is safe, otherwise the browser opens and the page says why. Restart Ledung alone never restarts the app. (#408)
- Workflow runs: when a new session takes a step again (a second review or test round), the session it replaces is archived at once instead of staying in the sidebar until the run ends; nothing is deleted. One still working, or waiting on you with a question or prompt, is never archived. The coordinator's "ended" note says it was archived, a message to it resumes it as before, and one resumed that way is not archived again when the run ends. A run chosen on the workflow page now links all its sessions, archived ones marked, and `flow_status` names the earlier rounds' sessions. (#402)

## v3.11 — 2026-11-19 15:36 CET
- A second Ledung window: the new button beside ⚙ at the bottom of the sidebar opens one, and in the desktop app File → New Window, ⌘N on the Mac and Ctrl+N on Windows, does too. Each window has its own view; closing one leaves the others, and closing the last only hides it, as before. In a browser the button opens Ledung in a new tab or window. (#414)

## v3.10 — 2026-11-19 15:26 CET
- A "New computer" card in Waiting for you now goes by itself once that computer is in use, connected to the relay with its own certificate, on every page and in every count; a card for a computer already in use goes at the first start after the update. Through the relay (a phone, or another computer's tab) the card now offers **I added it**, which asks for the passkey or a trusted computer's own screen; Approve stays on the computer itself. (#420)

## Earlier
Before dev builds had a changelog of their own, every change was listed by date: see "Earlier, by date" in [CHANGELOG.md](CHANGELOG.md).
