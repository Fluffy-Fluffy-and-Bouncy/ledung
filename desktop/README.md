# Ledung desktop app

Ledung's page in a window of its own instead of a browser tab (epic #357). **Unsigned, and shipped in the npm package**
(#407; Martin, 2026-11-19, Ledung questions #572, #575, #577 and #585; [docs/decisions.md](../docs/decisions.md)):
`npm run pack` bundles this folder into the package's `dist/desktop/`, with Electron as an optional dependency, and the
`ledung` command makes a "Ledung" app from Electron's binary the first time it opens it (see **The made app** below).
From a clone it still runs as below, for development.

## Run it

Start Ledung the way you always do (`ledung`, or the release launcher). Then, in this folder:

```sh
npm install   # once, and after a pull that changes package.json: downloads Electron into desktop/node_modules
npm start
```

A recent npm runs no package's install script it has not been told to allow ("install-scripts" warnings), and
Electron's install script is what downloads Electron, so after `npm install` or `npm ci` here
`node_modules/electron/dist` may be missing and Electron says it failed to install correctly. Run its script once by
hand: `node node_modules/electron/install.js` (seen with npm 12.2.2 on Windows and npm 11.20.0 on the Mac, #451).

One window opens with your running Ledung's page, signed in. Nothing opens in the browser.

- **It attaches to the Ledung that runs.** With none running the window says "Ledung is not running" and offers
  **Start Ledung** and **Retry** (Retry: you started Ledung yourself meanwhile).
- **Start Ledung** runs the installed `ledung` command, `ledung --no-open`, exactly as a terminal would: it starts Ledung
  in the background (its output in `ledung.log` in the data folder) and returns, and the window then shows its page,
  signed in. It never starts a Ledung from this clone, so there is still one real Ledung per computer, the npm one
  (#362). The start leaves out what Electron and `npm start` add to the app's environment (every `ELECTRON_*` and
  `npm_*` variable, npm's `INIT_CWD`, `NODE` and `COLOR`, and the `node_modules/.bin` folders npm put in front of
  `PATH`), so the background Ledung looks as if started from a terminal. Quitting the app leaves that Ledung running,
  as closing the browser does; stop it with Settings → Stop Ledung, the tray's Exit or `ledung stop`. If the start
  fails (no `ledung` command, or it exits with an error), the window says what failed in one line and offers Start
  Ledung and Retry again.
- **Which Ledung.** The same one the `ledung` command finds: the port from the config, the sign-in token from the data
  folder, and the `/running` check that proves the program on the port holds that token (another program there counts
  as not running). Without `LEDUNG_CONFIG` it tries the npm package's config in the data folder first, then the one the
  release launcher points at.
- **Sign-in.** The app sets Ledung's sign-in cookie from its own main process, so the token is never in an address or
  a command line; the window's address is `http://127.0.0.1:<port>/`. On the first start Ledung turns that into a
  paired browser of its own, listed in Settings → Devices as "Chrome on <system>" for now (#363). Later starts keep it;
  if you remove it there, the next start signs in again.
- **Links.** The window shows Ledung's page only. A web link elsewhere (a pull request in a chat) opens in your default
  browser; a link that would open a new window of Ledung itself (a board image), or one that isn't a web address
  (`mailto:`), is not opened yet.
- **When Ledung stops.** If the page can't load any more (Ledung stopped, then a reload), the window goes back to
  "Ledung is not running" with Retry.
- **Closing hides it.** The window's close button and ⌘W (Ctrl+W on Windows) hide the window; the app keeps running,
  so notifications keep coming. Show it again by starting the app again (`npm start` shows the window that's there
  and starts no second app) or, on the Mac, by clicking it in the Dock.
- **Pairings survive a Force Quit.** The app writes a renewed or new Ledung cookie to disk at once, and all its cookies
  when a window hides and when it quits (#663). The system batches those writes otherwise, so an app killed in the
  seconds after a daily renewal came back with the old cookie, and Ledung removed the device as copied.
- **Quitting.** ⌘Q on the Mac and Alt+F4 on Windows end the app. Ledung itself is another program and
  keeps running. With unsaved changes on the page (a workflow being edited) the app asks first, as a browser does.
- **Ledung's icon** shows in the window, the Windows taskbar and the Mac Dock instead of Electron's (#384). It is the
  page's own `web/public/icon-512.png`, read from the clone. The Dock draws an icon as it is given, so the app shrinks
  it to Apple's icon grid first (the body 824 of 1024 px, a clear margin round it), the size of the other apps' icons
  (#404); the window and the taskbar take the file as it is.
- **No menu bar on Windows and Linux.** The window never shows one, and Alt does nothing, so it stays free for a key of
  Ledung's own later (Martin, 2026-11-19, #389). The keys still work: Ctrl+W, Alt+F4 (Windows), copy and paste, Ctrl+O (Show tool
  calls), reload, and zoom with Ctrl and "+" (any keyboard layout; Ctrl and "=" too), Ctrl+-, Ctrl+0 and Ctrl and the
  mouse wheel. The Mac's menu is the system menu bar, as before.
- **Right-click menu** (#447): right-clicking gives a menu, as in a browser. On a picture (a screenshot in Waiting for
  you, the chat, the file viewer): Copy Image, which puts the picture itself on the clipboard to paste into another
  app, and Save Image As…, which asks where to save it. On a link: Copy Link Address (web links only). On selected
  text: Copy. In a text box: Cut, Copy and Paste when they would do something, and Select All. An item that would do
  nothing is left out rather than greyed, and a spot where nothing applies (a broken picture, plain page) gets no menu.
  In a browser, the browser's own menu is unchanged.
- **Find in the page** (#445): Ctrl+F (⌘F on the Mac), or Edit → Find…, opens a find bar at the window's top right,
  from anywhere in the page, the composer too. Typing highlights the matches in what the page shows and the bar says
  "n of m" (or "No matches"); Enter and Shift+Enter go to the next and previous match, around the ends; Esc or ✕
  closes it and clears the highlights. Opened again, it searches its last text anew. It finds only what the page has
  loaded, as a browser's Ctrl+F does. In a browser, the browser's own Ctrl+F is unchanged.
- **The browser in the side panel** (#749, [design](../docs/steps/browser-panel.md), step 1). A session's Files pane
  has a **Browser** tab in the app (not in a browser or on a phone; an app from before it says to update). Its box
  holds a native view the app draws over the page (`browser.ts`): an address bar with back, forward and reload above
  it, and the site below, never inside Ledung's page. One tab per session, made at the first open (by hand or by the
  session's `browser_open`). Sign-ins are kept per project, in a partition of its own (`persist:browser-<hash>`), never
  the app's; the hash is of the project and the Ledung's browser id (random, made once per data folder and sent over
  the link), so another Ledung's project of the same name never shares them. Each view is sandboxed with no preload; every permission is refused; pop-ups open in the same tab;
  only `http:`, `https:` and `about:blank` load, and nothing from a page reaches Ledung's own addresses (its port on
  this computer and its home-network names, its public name). A download the session's open starts is cancelled;
  one started by hand gets the usual save dialog. While one of the page's menus or cards covers the box, the view
  steps aside and a still picture of it stands in. A view whose window is hidden, or whose tab isn't shown, waits in
  a hidden window of its own that is never shown, so the session's screenshots still come (a hidden Ledung window
  draws nothing). The app's main process connects to Ledung's `/desktop` (`browser-link.ts`): from this computer only,
  with the data folder's token as its first message, and again after Ledung restarts. Quitting the app closes the
  tabs; sign-ins stay.
- **The same browser in a linked computer's tab** (#937, [design](../docs/steps/browser-panel.md#in-a-linked-computers-tab-issue-937)).
  That computer's page, in its frame, places the view and drives its address bar (`linked-browser.ts`), once the tab is
  paired and logged on. `localhost` there is that computer, over the link; websites open from this one. Everything goes
  through a proxy of the app's own per project (`linked-proxy.ts`), which refuses home networks and both Ledungs.
  Sign-ins are kept per computer and project.
- **⌘O on the Mac** does what Ctrl+O does in the page: Show tool calls. (In a browser the page keeps to Ctrl+O on
  every system, so that ⌘O stays the browser's; in the app ⌘O is the app's own.)
- **Clicking a notification shows the window.** When a session asks for permission or a question comes, Ledung's
  page raises a system notification while the window is hidden or not in front (turn them on in the page's Settings,
  as in a browser). Clicking it brings the window back and shows the session that asked (#360). On the Mac the
  notifications show only after you have allowed them once for the app (it is listed as "Electron" while it runs from
  a clone) in System Settings → Notifications.
- **A hidden window keeps its pace.** Its timers run at full speed, so notifications come on time. The page also counts
  as shown then, so it keeps polling (the usage panels refresh while hidden).
- **Permissions** (`permissions.ts`). Ledung's page may show notifications, copy to the clipboard and go full screen,
  the three things it uses. A linked computer's page, in its tab, may copy to the clipboard and nothing else (#872);
  Ledung tells the app which computers those are, and again when one is linked or unlinked. Everything else a page can
  ask for (camera, microphone, screen, location, reading the clipboard) is refused: Electron would
  otherwise grant it without asking, where a browser asks you.
- **No Touch ID on the Mac** (#427). A change on another computer's tab that needs your passkey can't be made in the app
  on a Mac: Electron offers Touch ID only to an app signed with Apple's keychain entitlement, and this one is signed ad
  hoc (#572). The page says so in one line, "make this change in your browser", and its **Open in browser** opens that
  computer's page in your default browser. A computer that trusts this one's screen needs no passkey from it (#313).
  On Windows the app asks for Windows Hello as a browser does.

## The made app

What `npm install -g ledung` and `ledung` give (`src/platform/desktop-app.ts`, #407):

- **Made at first open.** Electron's npm package downloads nothing at install. The first `ledung` downloads Electron's
  zip for this system with Electron's own downloader and checksums, unzips it and makes the app in
  `<data folder>/desktop/`: `Ledung.app` on the Mac, `Ledung\Ledung.exe` on Windows, `ledung/ledung` on Linux, with this
  folder's bundled code in its `resources/app` (`Contents/Resources/app` on the Mac). The download's cache is removed
  after. The app is made in `desktop/.making` and takes the old one's place only when it is whole.
- **One fixed place**, so a Dock or taskbar pin and the Mac's notification permission keep pointing at it. `stamp.json`
  next to it says what it was made from: a new Electron makes it again; a new Ledung, or another Node, rewrites only its
  code.
- **Named "Ledung".** On the Mac its `Info.plist` names it "Ledung" with the id `org.ledung.app`, its icon is Ledung's
  with the Mac's margin (#404), Electron's default app is removed and it is signed ad hoc again, as Electron's own is.
  The helper apps keep Electron's names. On Windows the exe is `Ledung.exe`, its file details and icon rewritten
  with `resedit` (plain JavaScript, an optional dependency like Electron) so Task Manager says "Ledung"; the app sets the
  AppUserModelID `org.ledung.app`, and making the app runs it once with `--ledung-write-shortcut=<file>` to write its
  Start-menu shortcut, `Ledung app\Ledung.lnk`, carrying that id, so its notifications say "Ledung". Settings →
  Shortcuts → Remove takes that shortcut away (Settings lists it whenever it is there); a later make writes it again
  only for a new Electron. Without `resedit` (its optional install failed) the Windows app can't be made: `ledung` says
  so in one line and opens the browser. On Linux the program
  is `ledung` and the app's name is "Ledung".
- **Its settings.** `ledung-app.json` next to its `main.js` names the Node and the `ledung` script that made it, and
  `LEDUNG_CONFIG` and `LEDUNG_DATA_DIR` when that command had them. So **Start Ledung** runs them and needs no `ledung`
  on `PATH` (an app opened from Finder or the Start menu has no terminal's `PATH`), and the app shows the same Ledung
  however it is opened. When that Node is gone, Start falls back to `ledung` on `PATH`.
- **Its profile** (cookies, caches, the browser's sign-ins) is `<data folder>/desktop/profile`: Electron would otherwise
  use a folder named after the app, "Ledung", which is Ledung's own data folder on the Mac and Windows. An app run from
  a clone keeps its own, `<data folder>/desktop/clone-profile`, in the data folder of the Ledung it shows (so a test's
  `LEDUNG_DATA_DIR` keeps a test's profile apart), never Electron's default `ledung-desktop` folder.
- **Opening it.** `ledung` opens it with `open` on the Mac and starts the program on Windows and Linux, without
  Electron's or npm's variables. A failure gives one line and the browser; `ledung --browser`, `"desktopApp": false` in
  the config and `--no-open` keep to the browser or to nothing; `ledung app` insists.
- **The way in on this computer** (#409; Martin, Ledung question #594). The shortcuts run `ledung` (the Mac's
  `Ledung.app` with `--open-only` when Ledung runs), so they open the app too. The tray's **Open Ledung** opens the app as
  `ledung` does, through the running core: made first when it isn't, its lines in `ledung.log`, one make at a time
  however often it is clicked. Without Electron's package, with `"desktopApp": false` or from a clone it opens the page
  in the browser as before, and a failed make or open says why in the log and opens the browser. A browser's page on this computer is
  told in `hello` that the app is made here (never a page from the network or through the public name) and offers
  **Open in the Ledung app**, which asks the core to open it (`POST /api/open-desktop-app`, this computer's open page
  only). It is a hint with its own **Not now**: the page keeps working in the browser.
- **Updating it** (#408). Settings → About's **Update Ledung** stays the one button: `npm install -g` replaces the package
  (never the made app, which is in the data folder) and restarts the core. The core compares the Ledung version in the
  app's `stamp.json` with its own at each page connection and tells the page in `hello` (not through the public name).
  Electron's version does not count: an app kept on its old Electron (below) has the new Ledung, and a new Electron
  comes with a new Ledung version anyway. In the made app the page then calls the preload's `restartForUpdate()`: with
  no window in sight the app restarts at once, otherwise when its last window is hidden or minimised, or when the person
  presses the banner's **Restart window** (Martin, Ledung question #593). The app quits, unless the Node or `ledung` that
  made it is gone (then it stays on the old code with its banner), and once nothing kept the quit (a "Leave this page?"
  Stay keeps it, until the page's next connection asks again) it runs that command with `--after-app=<its pid>`, output
  in `desktop/restart.log`. That command waits up to 15 s for the app to end, rewrites its code (or makes it again for a
  new Electron) and opens it. An app with no visible window comes back hidden (`desktop/.start-hidden`, honoured for ten
  minutes and removed when the restart ends in the browser); a minimised one comes back shown. Only the window restarts:
  the core and the sessions are untouched. A new Electron that can't
  be downloaded keeps the app on its old Electron with the new code when the major is the same, and the next start tries
  again; another major opens the browser, and the line saying why is left in `desktop/notice.txt` for the page, removed
  when the app next opens. A restart without an update finds the stamp current and leaves the app alone.
  A restart goes only when the `ledung` that made the app has another version than the app: with two installs of
  different versions (two Node versions, each with a global `ledung`) it would bring the same code back and be told
  again it is out of date (PR #425 review, Minor 2), so the app keeps its banner and logs why instead.
- **Started out of date** (#455). Opened from the Start menu, a taskbar or Dock pin, Launchpad, Finder or the page's
  **Open in the Ledung app**, the app never went through `ledung`, so after an npm update it used to run the old
  version's code until something restarted it. Now, before any window, it compares its own version with the package
  where the `ledung` that made it is installed (the nearest `package.json` above that script). When they differ (a
  downgrade too) it quits and runs that command with `--after-app=<its pid> --app-only`: the update's restart, which
  writes the installed version's code into the app (or makes it again for a new Electron) and opens it. A running
  Ledung is left as it is; when none runs, that command first starts one in the background, with no browser, and
  waits up to 15 seconds for it to answer (#477), so the window does not open with nothing behind it. Should bringing
  the app up to date fail, the command opens the app as it was. The app leaves
  the version it restarted for in `desktop/.start-update`; a start that finds itself still out of date for that version
  within ten minutes runs its own code instead of restarting again, so a failure never becomes a loop, and the note
  goes once the app starts up to date. An app whose `ledung` is gone, or whose package can't be read (mid-update),
  runs what it has. An app made before this fix has no such check: it takes it the first time `ledung` or the tray's
  **Open Ledung** writes its code.
- **Started while it still runs out of date** (#479; Martin, 2026-11-21: a Start-menu start after an update showed the
  window with its update banner to press). Closing the app's last window only hides it, so the app keeps running
  through `ledung stop` and an npm update, and a later start from the Start menu, a shortcut, a pin or `ledung`
  reaches that running app instead of a fresh one, so the check above never runs. On Windows and Linux such a start
  (Electron's second-instance) now restarts the app the same "app only" way when its code is not the installed
  version's and no window is in sight (a minimised one counts as out of sight), and it comes back shown. A window in
  sight is in use: the start shows it and its page keeps the update banner (Martin, question #593: "restart by itself
  when hidden, ask when in front"). Up to date, the start shows the window as before, and when no window was in sight
  and no Ledung answers (a `ledung stop` since), it starts Ledung as **Start Ledung** does: the window says it is
  starting, then shows the page (#490; Martin, question #764: "a — Start Ledung"). On the Mac a Dock click, Finder,
  Launchpad or `ledung` reaches the running app as activate instead, which now does the same restart (#485), except in the
  first two seconds after the app is ready: the Mac may send an activate for the launch itself, and an app that opened
  on its own code because its start restart just failed would otherwise restart again, in a loop. `desktop/restart.log`
  gives each restart a line with its time, the app's process id and which restart it is (`app only` or `update`).
- **Reload takes the update too** (#455; Martin, 2026-11-20: "when we press reload, why doesnt we reload with the new
  code?"). ⌘R/Ctrl+R, View → Reload and Force Reload reload the page, which comes from the running Ledung, but never
  the app's own code. While that code is not the installed version's (an update, or a downgrade) they restart the window into it instead, in
  the same "app only" way: every window closes and one comes back, shown, at the start page. A restart that can't go (the
  `ledung` that made the app is gone) reloads the page. Up to date, they reload the page as before.

To try it from a worktree, pack and install into a throwaway prefix, with a throwaway Ledung's settings (everything,
the downloaded Electron included, stays under `.test/`):

```sh
npm run pack
npm install -g --prefix $PWD/.test/prefix ./dist/ledung-<version>.tgz
LEDUNG_CONFIG=$PWD/.test/a/config.json LEDUNG_DATA_DIR=$PWD/.test/a/data ./.test/prefix/bin/ledung
```

Stop it after with the same settings and `./.test/prefix/bin/ledung stop`, and quit the app.

## Trying it against a throwaway Ledung

The app reads `LEDUNG_CONFIG` and `LEDUNG_DATA_DIR` exactly as the core does, so a session tests it without touching
the real Ledung. Start a throwaway Ledung on one of your test ports, then the app with the same two settings:

```sh
# from the clone's root
LEDUNG_CONFIG=$PWD/.test/a/config.json LEDUNG_DATA_DIR=$PWD/.test/a/data node src/main.ts --no-open
# from desktop/, in another terminal
LEDUNG_CONFIG=$PWD/../.test/a/config.json LEDUNG_DATA_DIR=$PWD/../.test/a/data npm start
```

`.test/a/config.json` names the port, e.g. `{ "port": 4396, "projects": [] }`.

**Start Ledung against a worktree.** Never let a test press Start Ledung without this: it would run the real `ledung`
command. `LEDUNG_DESKTOP_START` names a Node script that Start runs instead, as `node <script> --no-open`; point it at
the clone's own command, `src/cli.ts`, which starts Ledung in the background exactly as `ledung` does:

```sh
# from desktop/, with no Ledung running on the config's port
LEDUNG_CONFIG=$PWD/../.test/a/config.json LEDUNG_DATA_DIR=$PWD/../.test/a/data LEDUNG_DESKTOP_START=$PWD/../src/cli.ts npm start
```

Stop the Ledung it started with the same settings: `node ../src/cli.ts stop`. The app keeps its cookies in its own
folder (Electron's user data for "ledung-desktop"), apart from any browser. Cookies on `127.0.0.1` are shared by every
port (#52), so pointing the app at another Ledung and back signs it in again, as a new device in that Ledung.

Stop the throwaway Ledung by the process listening on its port, never by name: the real Ledung is a `node` process too.

**The loopback check.** `probe/` loads the real `main.ts` and checks the window from inside, against the throwaway
Ledung the two settings name, printing `PROBE {…}` lines; opening the default browser is intercepted, so nothing opens.
From this folder, with the settings as above: `PROBE_PHASE=attach npx electron probe` (a Ledung runs: sign-in, address,
settings, permissions, refused navigation, links, the icon, the page's bridge to the app and that it shows the
hidden window, the View menu's zoom step and, on Linux, that no menu bar
shows, not on Alt either, and that the zoom keys, Ctrl and the wheel, Ctrl+O, copy and Ctrl+W work), then `again` (a
second start keeps the devices `attach` saw), `notrunning` and `stopped` (these start and stop the config's Ledung
themselves: the "not running" page, which may not show a hidden window, Retry, and a Ledung that stops under the
window), `notify` (a Ledung runs whose config has a project: the probe turns the page's notifications on, hides the
window on Overview and waits up to `PROBE_NOTIFY_SECONDS`, 180 by default, while you start a session there that asks
for permission, e.g. a Haiku session told to run `mkdir x` with Bash in a project with `"permissionMode": "default"`;
it then clicks the page's notification and checks the window shows that session; it records the notifications in the
page, so the system need not display them),
`frames` (a Ledung runs whose config's `computers` lists `other.example.test`, #468: the probe stands in for that
computer with an HTTPS server of its own on loopback and a throwaway certificate made with `openssl`, frames its page
on Ledung's page as a computer tab does, and submits a form there that answers 303 with a cookie, as Pair does; the
frame lands on the page the answer names with its cookie, keeps it across a reload, and the window's own redirect away
from Ledung is still refused; the cookie is Ledung's device cookie with its Max-Age, #663), `frameskill` (after `frames`:
the tab is still paired after the app ended; the stand-in renews the cookie and the probe kills the app 2 s later,
writing nothing itself; its last line says `killing`) and `framesagain` (after either, a new start: the frame sends the
cookie the last run left, `PROBE_FRAME_COOKIE`, `paired` by default, `renewed` after `frameskill`),
`start` (none runs; with `LEDUNG_DESKTOP_START` set as above and an `ELECTRON_*`
variable of your own, e.g. `ELECTRON_PROBE=1`: presses Start Ledung, the page signed in within 15 s, no `ELECTRON_*`
or `npm_*` variable in the started Ledung or its launcher; it leaves that Ledung running, so check it still answers
after the app quit, then stop it), `startfail` (none runs, `LEDUNG_DESKTOP_START` naming a script that isn't there:
the one line saying what failed, Start Ledung and Retry again, no error dialog, and Quit still ends the app; both
refuse to run without `LEDUNG_DESKTOP_START`) and `window` (a Ledung runs: closing hides, the Dock and a second start
show the window again, ⌘O reaches the page as its Ctrl+O, Quit on a page with unsaved changes asks and Stay keeps the
app, closing from full screen, a 100 ms timer in the hidden window, then Quit ends the app and the Ledung still
answers; `PROBE_HIDDEN_SECONDS` sets the hidden time, 60 by default) and `windows` (a Ledung runs, #414: File → New
Window on ⌘N/Ctrl+N and the footer's New window button each open another signed-in window at the start page while the
first keeps its route, no new device, the "not running" page cannot ask for one, closing one of several closes it, the
last only hides, the Dock and a second start show the most recently used, Quit closes them all and the Ledung still
answers) and `find` (a Ledung runs, #445: ⌘F/Ctrl+F in a text box opens the find bar with the keys in it and the
page never hears the F; typing counts the page's matches and not the bar's own text, "1 of 3", highlighted; Enter and
Shift+Enter step, around the start; Enter in the page stays the page's; Esc closes the bar and clears the highlights;
Ctrl+O still reaches the page; Edit → Find… opens it again on the last search; "No matches"; with `PROBE_SHOT=<file>`
it also saves the window with the bar open on `PROBE_FIND_TEXT`. On a locked screen no window comes in front and the
bar's view is not painted: the probe then reads the focus from inside the bar's page and draws the bar for the picture
from its own page off screen, and says so). A fresh data folder shows Ledung's Welcome,
which has no sidebar, so finish or leave the welcome in the page before the first run. Each check it makes prints
`"event":"fail"` when it doesn't hold; the exit code is 0 only when all held, 1 otherwise, 2 when it refused to run.
It refuses without both settings, on the default port, and on Windows for every phase but `context`, `pictures`
and `framed` (the others read command lines with `ps`).

`framed` (a Ledung runs, #451) is the case of another computer's tab, whose page is a frame of another site in a
process of its own: it frames a small picture page from `localhost` over the page at `127.0.0.1` (the page's frame
rule widened for it, in the probe only) and checks that it loaded. Electron's input call never reaches such a frame,
so the right-click and its menu are checked with `PROBE_CLICK=native` and an unlocked screen only;
`PROBE_FRAME_SAME=1` frames the picture from the page's own site instead, where Electron's input call does reach it
(the control). With any click it then runs the app's own Copy Image for the framed picture, as the menu does, and
checks the clipboard holds it at its own size; and it shows why the app needs its own way there: Electron's
`copyImageAt`, which works only on the window's top page, copies nothing from a frame of another site, while it does
copy from the control's frame.

`pictures` (a Ledung runs, #451) right-clicks the real page's pictures, not one the probe puts in: with
`PROBE_PROJECT` naming a local project of the config whose sessions run on Haiku (`"model": "haiku"`), it copies two
pictures into that project, starts a session, sends it a picture and has it ask a question with both as screenshots
(up to `PROBE_QUESTION_SECONDS`, 120), then in the conversation and on Waiting for you checks that every picture in
sight gets Copy Image and Save Image As…, that the menu really opens, and that Copy Image copies the first one.
It checks only Ledung's own `<img>` pictures (from `/api/`), three on each page; one inside a closed block is
skipped, and one with something else over it fails, naming what is on top. Each picture's line gives `showMs`, how long after the app asked
the system showed the menu (it waits up to `PROBE_MENU_WAIT_MS`, 3000). It leaves the two pictures, the session and
its open question in the throwaway. `PROBE_CLICK=native` clicks with the system's own mouse instead of Electron's
input call (Windows through user32, the Mac through `probe/rclick.swift` run with `swift`): the screen must be
unlocked, the window stays on top while it clicks, the pointer moves, and a person should leave the mouse alone for
the minute it takes. Run it without `PROBE_CLICK` first: a failure only with `PROBE_CLICK=native` then points at real
clicks. Native clicks run on Windows and macOS only. `PROBE_MAIN=<folder>/dist/desktop/main.js` runs an npm
package's built app instead of `main.ts`, to check what was shipped; `PROBE_SHOT_DIR=<folder>` saves the window per
page. On Windows, in PowerShell from `desktop\`:

```powershell
$env:LEDUNG_CONFIG="$PWD\..\.test\a\config.json"; $env:LEDUNG_DATA_DIR="$PWD\..\.test\a\data"
$env:PROBE_PHASE="pictures"; $env:PROBE_PROJECT="pics"; npx electron probe
$env:PROBE_CLICK="native"; npx electron probe
```

## How it is built

- `main.ts`: the windows. Sandboxed, context isolation on, no Node in the page; navigation away from Ledung's address
  and every window the page opens itself are refused. More windows come from File → New Window (⌘N/Ctrl+N) or the
  page's New window button (#414); they share one sign-in, and all show the Ledung or all the "not running" page.
  TypeScript, run as is: Electron 45's Node strips types like the core's Node 24 (checked 2026-11-17 on macOS,
  Electron 45.3.3 with Node 24.22.3).
- `preload.cjs`: the page's bridge to the app: `ledungDesktop.showWindow()` (#360), which a click on one of the page's
  notifications calls, since `window.focus()` cannot show a hidden window, and `ledungDesktop.newWindow()` (#414), the
  footer's New window button. It gives the page those two functions and nothing else (no Node, no `ipcRenderer`), and
  the app acts only when Ledung's own page asks, never the "not running" page. Plain JavaScript: a sandboxed preload
  runs in the page's process, which strips no types. In a browser the page finds no `ledungDesktop`: the click does
  what it always did, and the New window button opens a new browser tab or window.
- `windows.ts`: the list of the app's windows, the most recently used last, and which close only hides (the last one).
  `menu.ts`: the app's menu and its keys per system. No Electron in either, so `test/desktop.test.ts` runs them.
- `attach.ts`: finding the running Ledung. No Electron in it, so the root `npm run check` tests it
  (`test/desktop.test.ts`), including that its proof matches the core's.
- `keys.ts`: the zoom keys off the Mac (#389): Ctrl and "+" or "=", in one zoom step; and the find bar's keys (#445):
  which open, step and close it. No Electron in it, so `test/desktop.test.ts` runs it.
- `find-bar.html`, `find-bar.cjs` and `find.ts`: the find bar (#445). The bar is a small page of its own in a view laid
  over the window, not part of Ledung's page, so the page's search never finds the bar's own text and the page needs
  no change; its preload gives it three messages (the text, a step, close), which the app takes only from that
  window's bar. The search itself is Chromium's, `findInPage`, on the window's page. `find.ts`, what to search for and
  the "n of m" from the answers, has no Electron in it; `test/desktop.test.ts` runs it.
- `start.ts`: Start Ledung: the command, its clean environment and the one line a failed start gives. No Electron in
  it either, so `test/desktop.test.ts` runs it, with scripts of its own in place of `ledung`.
- `made.ts`: the made app's settings, `ledung-app.json` (#407). No Electron in it; `test/desktop-app.test.ts` runs it.
- `not-running.html`: the page shown when no Ledung answers, with Start Ledung and Retry.
- `npm run typecheck` checks this folder; the root `npm run check` does not cover `main.ts` (it would need Electron's
  types at the root).

Electron is this folder's own dependency and the root's optional one, at the same version (`test/package.test.ts`
checks it). Its npm package has no install script, so neither `npm ci` (CI, every worktree) downloads an Electron
binary; `npm start` here downloads it the first time. CI skips changes that touch only this folder; the app is tried by
hand.
