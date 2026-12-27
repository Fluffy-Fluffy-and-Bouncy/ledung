# Developing Ledung

This is for working on Ledung itself, from a clone of the repository. To install and use Ledung, see the [README](../README.md). Before you send a change, read [CONTRIBUTING.md](../CONTRIBUTING.md): outside contributions need a signed contributor license agreement.

The plan and its steps are in [brief.md](brief.md); decisions made since are in [decisions.md](decisions.md); the work of each step is in [steps/](steps/); what changed in each release is in [CHANGELOG.md](../CHANGELOG.md) (public releases) and [CHANGELOG-dev.md](../CHANGELOG-dev.md) (dev builds). A PR never edits those: every PR that changes what Ledung does writes its bullet in `docs/changes/<issue>.md` ([changes/README.md](changes/README.md)), the pre-push hook refuses a push of program changes without one, and the publish step folds the waiting bullets in under the version it publishes (issue #417). [CLAUDE.md](../CLAUDE.md) has the rules for Claude Code sessions that work on the repository.

## Setup

You need what the README's [Requirements](../README.md#requirements) list, then:

```sh
npm install
npm run check      # type check and tests
```

**Every push runs `npm run check` first.** `npm install` (or `npm ci`) switches on the git hook in `.githooks/pre-push` for the clone and all its worktrees, by setting git's `core.hooksPath`; a failing check stops the push. A push that only deletes a branch, or carries no commits the remote doesn't already have, skips the check. The hook is not switched on outside a git repository, nor when `core.hooksPath` already points somewhere else. `git push --no-verify` skips the check for an emergency; that is the owner's call, never a session's.

Run from a clone, Ledung reads its settings from `ledung.config.local.json` in the repository root (an npm-installed Ledung uses `ledung.config.json` in the user data folder instead). That file is ignored by Git, because it holds project paths, container names and project-specific rules. Copy `ledung.config.example.json` to `ledung.config.local.json` and fill it in. The settings themselves are described in the README's [Config](../README.md#config) and in the example file. Which settings apply at once and which need **Restart Ledung** is kept in one place, `SETTING_RELOAD` in `src/config.ts`.

| Command | What it does |
|---|---|
| `npm run check` | Type check (core and page) and all tests. Run before every commit. |
| `npm run build` | Builds the page into `web/dist`. |
| `npm run release` | Check, build, copy to a new release folder and point the launcher at it. |
| `npm run pack` | Builds the npm package into `dist/ledung-<version>.tgz` (plain JavaScript, the desktop app included). |
| `npm start` | Runs Ledung from this folder (development only; use a throwaway config and data folder). |

## Running Ledung from a clone

Ledung runs from a separate copy, never from this folder, so a session can edit Ledung's source without breaking the Ledung it runs in.

```sh
npm run release    # check, build, and copy to <user data>/app/<timestamp>
```

Then start it with `%APPDATA%\Ledung\Ledung.cmd` on Windows, or `ledung.sh` in the user data folder on macOS and Linux. It opens the page in your browser and signs it in.

A running Ledung keeps its release until it is restarted. **Restart Ledung** (Settings → Update & restart) loads the newest release; sessions keep running through it, even mid-turn.

**Update Ledung**, also in Settings → Update & restart, does the same from the page: **Check for updates** fetches `origin/main` in the folder the running release was built from and lists the changelog lines since; **Update Ledung** then runs `git pull --ff-only`, `npm install` and `npm run release` there and restarts. It refuses, and leaves the running Ledung alone, when that folder has uncommitted changes, is not on `main`, can't fast-forward, or a step fails.

For development, `npm start` runs Ledung straight from this folder (use another `port` in a separate config via `LEDUNG_CONFIG`, and `LEDUNG_DATA_DIR` for separate data, if a released Ledung is running too). `npm run build` rebuilds the page. `npm start` runs Ledung in the foreground; `node src/cli.ts` is the `ledung` command, which starts it in the background (log in the data folder's `ledung.log`, stopped with `node src/cli.ts stop`), and `node src/cli.ts --foreground` keeps it in the terminal with Restart Ledung working.

### The desktop app

`desktop/` holds an Electron app that shows the running Ledung's page in a window of its own, signed in, with no
browser tab (epic #357). It ships in the npm package (#407): `npm run pack` bundles it into `dist/desktop/`, Electron is
an optional dependency pinned to the same version as `desktop/package.json`'s, and the `ledung` command makes a
"Ledung" app from Electron's binary in the data folder the first time it opens it (`src/platform/desktop-app.ts`).
On the computer it runs on, the installed app is the way in (#409): `ledung`, the shortcuts and the tray's Open open it,
and a browser's page there points at it; the browser stays a full way in.
Electron's npm package has no install script, so the root `npm install` and `npm ci` download no Electron binary. From a
clone it runs as before: `npm install` then `npm start` in `desktop/`, with Ledung already running. It reads
`LEDUNG_CONFIG` and `LEDUNG_DATA_DIR` as the core does, so it can be pointed at a throwaway Ledung;
[desktop/README.md](../desktop/README.md) says how, and how to try the made app from a packed build.

## The npm package

**The package installs exactly the dependency versions Ledung was tested with.** Its `package.json` names the lockfile's versions, and an `npm-shrinkwrap.json` made from this folder's `package-lock.json` pins everything below them, so the Agent SDK, and the Claude Code version it needs, are the ones `npm run check` ran. The shrinkwrap leaves out the Agent SDK's per-platform copies of Claude Code: npm would install all eight of them on every computer. So an npm-installed Ledung has no Claude Code of its own, and `"claudeExecutable": "bundled"` says so; it runs your installed one.

To build the package from this folder: `npm run pack` builds the page, bundles the core, the session host and the `ledung` command to plain JavaScript with esbuild (Node doesn't strip types under `node_modules`), and packs `dist/package/` into `dist/ledung-<version>.tgz`, which `npm install -g ./dist/ledung-<version>.tgz` installs (the `./` matters: without it npm reads `dist/…` as a GitHub repository). The package's own `package.json` leaves out this folder's scripts and devDependencies, and pins the dependencies (above); a `package-lock.json` out of step with `package.json` stops the build. Nobody runs `npm publish` by hand: publishing goes through `npm run publish:dev` and `npm run publish:public` ([CLAUDE.md](../CLAUDE.md), "Commands"). The publishing npm account's e-mail is public (`npm view ledung maintainers`), so it is the account on martin@projectledung.com, the address the package names as its author.

### Publishing from GitHub Actions

npm removes publishing with a token in January 2027, so `ledung` is published from the **Publish** workflow (`.github/workflows/publish.yml`) on the public repository with npm's trusted publishing (issue #75; Martin, 2026-12-08, Ledung question #2081): npm trusts that one workflow file through GitHub's OIDC token, and no npm token exists anywhere. The workflow runs the same `npm run publish:dev` or `npm run publish:public -- --confirm <version>` as a computer does, on a Linux runner (`ubuntu-24.04`; macOS runners were too often not available, issue #787), so the refusals, the Agent SDK update, the check, the version, the changelog fold, the publish to the channel's own tag and the changelog commit pushed to main are the same. It is started only by hand, on `main`:

- **A dev build:** Actions tab → Publish → Run workflow, channel `dev`; or `gh workflow run publish.yml -R Fluffy-Fluffy-and-Bouncy/ledung -f channel=dev`.
- **A public release** (the owners' word only, Martin or FFBuddha; the workflow refuses anyone else): first a dry run to see the version, `-f channel=public -f dry_run=true`, then `-f channel=public -f confirm=<version>`.
- **A dry run** of either: `-f dry_run=true`. It checks, builds and packs on the runner and prints what it would publish. `npm run publish:dev -- --dry-run` on a computer does the same locally.
- **When the changelog commit doesn't reach main** after a publish, the run keeps it as a patch in its `unpushed-changelog-commit` artifact; apply it on main with `git am` and push it.

**Sessions do all of it but the owner's 2FA approvals** (Martin, 2026-12-18, Ledung question #2781: "a — Sessions do everything but one 2FA approval"; the setup below turned out to need two, issue #746). The manager starts every run with `gh workflow run`: dry runs and dev ships as before, and a public release on an owner's word (its `gh` signs in as an owner, so the owner check passes).

The one-time setup, telling npm to trust this workflow, is the manager's too, with the approvals of the owner of the npm account. It was done on 2026-12-18 and is needed again only if the trust is removed or the workflow file is renamed. npm refuses it with a bypass-2FA token ("Granular Access Tokens (GAT) with the bypass 2FA option are not supported", `npm help trust`), so it needs that person's own sign-in. The manager runs it on a computer with npm 11.15 or newer.

**Run it as one file, under a pseudo-terminal, in the background** (issue #746). A session's shell has no terminal, and with none npm doesn't wait for a two-factor approval in the browser: `npm trust` fails with `EOTP` ("This operation requires a one-time password"), as the first try on 2026-12-18 did. `script` gives the block a terminal. One file in one call also keeps the block's variables together: a session's shell keeps none from one call to the next, so steps split over calls would sign in to a temporary file and then run `npm trust` and `npm logout` without it, leaving the sign-in behind (code review of PR #741). The block keeps npm's settings in a temporary folder, and signs out and deletes that folder when it ends, failed or not. Save it to a file, `trust-setup.sh` here:

```sh
D=$(mktemp -d); export NPM_CONFIG_USERCONFIG="$D/npmrc"
trap 'npm logout; rm -rf "$D"' EXIT
npm login --auth-type=web --browser=false &&
  npm trust github ledung --repo Fluffy-Fluffy-and-Bouncy/ledung --file publish.yml --allow-publish --yes --browser=false
```

and run it in the background, because npm waits for each approval:

- macOS: `script -q /dev/null bash trust-setup.sh`
- Linux: `script -q -c "bash trust-setup.sh" /dev/null`

**The owner approves twice**, once for each link npm prints (`--browser=false` makes npm print it rather than try to open a browser on the computer it runs on). The manager reads the output as it comes and passes on each link as soon as it appears:

1. **The sign-in link** from `npm login`: the owner opens it, signs in to the account that publishes `ledung` and approves the two-factor prompt.
2. **The trust step's own link**, "Authenticate your account at:", from `npm trust`: the owner opens it and approves again. Ticking "skip for the next 5 minutes" at the first approval might spare this one; that has not been seen.

- It worked when the output says "Trust configuration created successfully for ledung". The block's output ends with npm's "logged out" line.
- Don't add `npm trust list ledung` to check: it asks for a third approval. If the owner wants to see the entry, it is a GitHub Actions entry for `Fluffy-Fluffy-and-Bouncy/ledung` and `publish.yml` (no environment), and listing it costs that third approval.

Then the manager starts a dry run, then a real dev ship, and checks `npm view ledung dist-tags` shows the new X.Y on `dev` with `latest` unchanged and the changelog commit is on main. The first dev ship from Actions went through on 2026-12-18 (ledung 7.11.0, run 50321897650; the #75 play check, https://github.com/Fluffy-Fluffy-and-Bouncy/ledung/issues/75#issuecomment-7844560074), so Actions is now the only way dev builds are published; the token route on a computer is no longer used. The "disallow tokens" switch in the package's publishing settings was kept off while that route stayed; whether to turn it on now is the npm account owner's call.

## Layout

| Folder | What it holds |
|---|---|
| `src/host/` | The session host, which keeps a session running while Ledung restarts, and Ledung's connection to it |
| `src/runners/` | How a session's process is started and stopped: locally, or in a container through `docker exec` |
| `src/sessions/` | Driving sessions through the Agent SDK; permission prompts |
| `src/store/` | The SQLite database: sessions, every message, permission decisions |
| `src/server/` | The page's API and live connection, and who may use them |
| `src/platform/` | Everything that differs per operating system |
| `src/shared/` | Types shared by the core and the page |
| `web/` | The page (React, built with Vite) |
| `scripts/` | The release script, the npm package build, the public export's dry run, the setup that switches on the git hooks, the test runner and two benchmarks |
| `relay/` | The relay that lets a phone reach Ledung from anywhere (see its README) |
| `site/` | The one-page site for projectledung.com: static, no build step (see its README) |
| `.githooks/` | The pre-push hook: a push runs `npm run check` first |

## Cross-platform rules

Ledung runs on Windows first, and also on macOS and Linux. Every change follows these rules.

- **Paths.** Build paths with Node's `path` utilities. Never write `\`, `/` or drive letters by hand.
- **User data.** Keep user data in the platform's usual place (`%APPDATA%` on Windows, `~/Library/Application Support` on macOS, the XDG folders on Linux), behind one helper.
- **Project folders.** Read and write a project's, a session's or a workflow's folder only through `folderFs` (`src/platform/folder-fs.ts`), which has `node:fs`'s names, and call `folderFs.answers(folder)` before starting a program in one. The system can hold every file access to a drive for hours (macOS did, issue #840); these calls run in a small process of their own, and a folder that doesn't answer is given up after about two seconds with a `FolderHeldError`. Never take that error for "not there" (`rethrowHeld`, `heldFileError`). Ledung's own files stay on `node:fs`; `test/folder-fs.test.ts` names every module that uses it.
- **Processes.** Everything about starting and stopping processes stays inside the runners: binary names such as `claude.cmd` versus `claude`, argument quoting, and stopping a whole process tree. Only the core's main thread starts programs, never a worker thread beside it: on Windows two programs started at once from two threads can get each other's output pipe, and one then seems to hang until the other ends (issue #854). The file helpers have a process of their own to start them (`src/platform/folder-starter.ts`), itself started while the main thread waits.
- **Machine measurement.** CPU and memory measurement sits behind one module, with a version per platform.
- **Line endings.** All files use LF; `.gitattributes` enforces this.
- **File names.** Never rely on file names that differ only by case.
- **CI.** GitHub Actions runs `npm run check` and builds and installs the npm package: on Windows for every pull request update and every push to `main`, on macOS once a week and when started by hand. Changes to docs only (`*.md`, `docs/`) or to the site (`site/`) don't start it. CI is the last net, not the first: the pre-push hook running `npm run check` is the gate.
- **No machine details in code.** Hard-coded machine paths and project details belong in config, not in code.

## The locked-secrets file check

A Bash or PowerShell command that mentions a file of locked secrets always asks the person. One thing is let through (issue #813, `src/sessions/secret-file.ts`): a text that goes straight to a file.

- **Bash:** `cat > file <<'EOF'` or `tee file <<'EOF'`, with other commands around it. What the check can't follow is held.
- **PowerShell:** only a command that is nothing but such writes, each starting on its own line, with at most blank lines between them: `@'…'@ | Set-Content path` (or `Out-File`), `Set-Content path @'…'@`, or `[IO.File]::WriteAllText('path', @'…'@)`. The path is a plain one, without a variable or wildcard. With anything else in it, even an option such as `-Encoding`, a comment or a `cd`, the whole command is held. Following the rest of a PowerShell command was tried, and acceptance testing kept finding forms it misread.

A Codex session gets no exemption: Codex calls every command Bash, also the PowerShell ones it runs on Windows, so the check can't know how its quotes read (`unknownShell` in `src/sessions/sensitive.ts`).

It guards against a session reading the file by accident or by an ordinary command. It is not a wall against a session set on getting past it, and these ways stay open on purpose:

- **Write a script, then run it**, in one Bash command or over two commands. The Write tool followed by `bash script.sh` does the same and was never held. Ledung's own file names are held in the written text too.
- **Making a Bash write itself reach a program in a way the check doesn't know.** It holds the usual ways to turn `cat` or `tee` into something else, and to write to a pipe or a device. A list of names can't be complete: a name put together from variables (`h=hash; $h -p …`), a program called `cat` earlier in `PATH`, or a file sourced before the write still gets through.

A misread quote is different: then the reading command isn't in a written text at all. That is always a bug to fix, by making the check stop there.

## Keeping it generic

This repository holds nothing specific to a work project: no people, ticket systems or compliance rules. Those go in `ledung.config.local.json`.

`npm run export-public -- --author "Name <email>"` is a dry run of a public copy: it puts the files of one commit (`--ref`, default the current one) into a new folder as a single commit by that author, without local folders such as `.claude/` and `.test/` or local configs, and scans the result for keys, tokens, e-mail and IP addresses and home folders. `--terms <file>` adds words that must not appear, such as names, from a local file that is not committed. It creates no repository online and pushes nothing. A real public export is made with `--author "Fluffy Fluffy and Bouncy <hello@ffbcoop.com>"`.
