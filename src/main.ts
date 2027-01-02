// Ledung core entry point: load the config, open the database, start the server and open the page.
// Flags: --no-open (don't open the browser). `remote-secret` prints a new relay secret and its hash, and exits
// (issue #236, src/remote/secret.ts).
//
// Sessions run in session hosts (src/host/). Restarting Ledung leaves them running and the new Ledung
// reconnects; closing Ledung stops them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boardConfig, configPath, createDefaultConfig, loadConfig } from './config.ts';
import { ConfigWatcher } from './config-watch.ts';
import { startFolderHelpers } from './platform/folder-fs.ts';
import { heldChanges, noteNotAnswering } from './platform/not-answering.ts';
import { openBrowser } from './platform/open-browser.ts';
import { Tray, trayIconFile, trayKind, TraySwitch } from './platform/tray.ts';
import { waitingCount } from './shared/waiting.ts';
import type { HeldFolder } from './shared/protocol.ts';
import { exercisedLine } from './platform/exercised.ts';
import { lanNames } from './platform/network.ts';
import { iconFiles, launchTarget, Shortcuts, startMenuFolder } from './platform/shortcuts.ts';
import { appDir, appVersion, chatImagesDir, envSetting, PACKAGED, remoteDir, runningBuild, runningVersion, userDataDir } from './platform/paths.ts';
import {
  codeIntoKept, desktopAppState, desktopAvailability, ensureApp, offersApp, openApp, openMadeApp, progressPrinter, trayOpen,
} from './platform/desktop-app.ts';
import { madeConfigFor } from '../desktop/made.ts';
import { ChatImages } from './sessions/chat-images.ts';
import { loadOrCreateToken } from './server/security.ts';
import { browserId, DesktopBrowser } from './browser/desktop.ts';
import { ChosenBrowser, LinkedBrowser } from './browser/linked.ts';
import { LedungServer } from './server/server.ts';
import { ANTHROPIC_NOTICE } from './server/source.ts';
import { SessionManager } from './sessions/manager.ts';
import { databaseFile, openDatabase } from './store/database.ts';
import { Store } from './store/store.ts';
import { compactAtStart, HistoryTrimmer } from './store/trim.ts';
import { backfillUsage } from './usage/backfill.ts';
import { GitHubBackend } from './board/github.ts';
import { GitHubRepos } from './board/repos.ts';
import { UsageQueries } from './usage/queries.ts';
import { publisherProjects, UsagePublisher } from './usage/publisher.ts';
import { usageMark, usageSlices } from './usage/publish-source.ts';
import { ProjectRemotes } from './usage/project-remotes.ts';
import { Updater } from './update/updater.ts';
import { CheckIn } from './update/checkin.ts';
import { RemoteLink, savedRemote } from './remote/link.ts';
import { connectPublic, RelayAdmin } from './remote/admin.ts';
import { connectVia } from './remote/linked.ts';
import { computerList } from './shared/computers.ts';
import { remoteSecretText } from './remote/secret.ts';
import { Secrets } from './secrets/secrets.ts';
import { osGuard, Vault } from './secrets/vault.ts';
import { localSecretsDir, oldLocalSecretsDir } from './secrets/runtime.ts';
import { runtimeRefusal } from './platform/runtime.ts';
import { claimPort, listenAddresses, RESTART_PORT_WAIT_MS } from './platform/port-claim.ts';

/** Exit code that asks the launcher to start Ledung again (see scripts/release.ts, and src/cli.ts for the npm package). */
const RESTART_CODE = 75;

/** A start that could not have the port (#503): it touched no session, and says so. */
function portInUse(port: number, waited: string): string {
  return `Port ${port} is in use${waited}. Is Ledung already running? Otherwise set another "port" in ${configPath()}.\n`
    + 'This Ledung did not start. No session was stopped: they keep running, and the Ledung that starts next reconnects them.';
}

async function main(): Promise<void> {
  // Never on Electron's binary: its hosts would need ELECTRON_RUN_AS_NODE, which sessions must not inherit (#361).
  // First of all, so it stops before the database or any host is touched.
  const refusal = runtimeRefusal(process.versions);
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }
  // Before the config is read: a computer new to the relay may not have a remote block yet.
  if (process.argv[2] === 'remote-secret') {
    console.log(remoteSecretText());
    return;
  }
  // The version this process runs, before anything can install another (#435).
  runningVersion();
  // The npm package has no clone to copy the example in: its first start writes the defaults (#105).
  if (PACKAGED && createDefaultConfig()) console.log(`Wrote a default config to ${configPath()}.`);
  const config = loadConfig();
  // Started at sign-in or from Ledung.app, with the login shell's PATH or, when it didn't answer, launchd's (#464).
  const startPath = envSetting('START_PATH');
  if (startPath) exercisedLine(`EXERCISED #464 started with the ${startPath === 'login' ? "login shell's" : 'fallback'} PATH`);
  // The relay this Ledung is on: the config's "remote" block, else what Join with a code saved (issue #237).
  const remote = config.remote ?? savedRemote(remoteDir());
  // The port first (#503): a start that can't have it leaves the database and every session host as they are, so the
  // sessions keep running and the Ledung that has the port, or the next start, keeps or reconnects them. A restart
  // waits for the Ledung before it to let go of the port; a first start finds out at once.
  const lanBind = config.lan === true ? '0.0.0.0' : config.lan || undefined;
  const restarted = envSetting('RESTARTED') === '1';
  const claim = await claimPort({
    port: config.port, addresses: listenAddresses(lanBind), waitMs: restarted ? RESTART_PORT_WAIT_MS : 0,
    log: (line) => console.log(line),
  });
  if (!claim) {
    console.error(portInUse(config.port, restarted ? ` after waiting ${RESTART_PORT_WAIT_MS / 1000} s` : ''));
    process.exit(1);
  }
  // No database yet: the first start, for a release and the npm package alike (issue #332).
  if (!fs.existsSync(databaseFile())) console.log(ANTHROPIC_NOTICE);
  const db = openDatabase();
  // Space freed by shrinking old tool results, given back once with a VACUUM, before anything else uses it (#349).
  compactAtStart(db, { log: (line) => console.log(line) });
  const store = new Store(db);
  // Usage for sessions that ran before it was recorded (once).
  const filledIn = backfillUsage(store);
  if (filledIn) console.log(`Filled in usage for ${filledIn} earlier model call(s).`);

  let server: LedungServer | null = null;
  let link: RemoteLink | null = null;
  let watcher: ConfigWatcher | null = null;
  let tray: Tray | null = null;
  // From here on, before anything reads a project folder: one that doesn't answer holds a helper, not Ledung (#840).
  let folders: () => string[] = () => [];
  let held: HeldFolder[] = [];
  let onHeld: (now: HeldFolder[]) => void = () => {};
  const helpers = await startFolderHelpers({
    roots: () => folders(),
    onChange: (now) => {
      for (const line of heldChanges(held, now)) noteNotAnswering(line);
      held = now;
      onHeld(now);
    },
  });
  if (!helpers) console.log("Ledung's file helpers did not start: a folder that stops answering would hold Ledung up.");
  const manager = new SessionManager(config, store, (event) => {
    server?.broadcast(event);
    // Its status line and waiting count follow sessions, questions and prompts (#347); sent only when they change.
    tray?.changed();
  });
  folders = () => manager.workingFolders();
  onHeld = (now) => manager.setHeldFolders(now);
  // The message boards between managers: each project names its repo (docs/steps/message-board.md, "Per project").
  const pollMs = boardConfig(config).pollSeconds * 1000;
  // Board attachments are kept in the data folder's board cache, never in a project folder.
  manager.attachBoards((repo) => new GitHubBackend({ repo, pollMs }), new GitHubRepos(), path.join(userDataDir(), 'board-cache'));
  // Images sent with the person's messages (issue #128), in the data folder so the history shows them after a restart.
  // Those uploaded a day ago or more that no message names were never sent: they go (the security review of #128).
  const chatImages = new ChatImages(chatImagesDir());
  chatImages.sweep((id) => store.sentImageNames(id), 24 * 60 * 60 * 1000);
  manager.attachChatImages(chatImages);
  // Locked secrets (issue #468), read before any session is reattached, so its output is blanked from the first line.
  const secrets = await Secrets.open(new Vault(path.join(userDataDir(), 'secrets.enc'), osGuard(userDataDir())), (line) => console.log(line));
  manager.attachSecrets(secrets, localSecretsDir(userDataDir()), oldLocalSecretsDir(userDataDir()));

  // The browser in the desktop app's side panel (issue #749): the app connects to the server, sessions' tools use it.
  // Before any session is reattached, so a reattached one has its browser tools too. The server sets its own addresses.
  const ownBrowserId = browserId({ get: (k) => store.getMeta(k), set: (k, v) => store.setMeta(k, v) });
  const desktopBrowser = new DesktopBrowser({ port: config.port, lanNames: [], publicName: null }, { ledung: ownBrowserId });
  // And a linked computer's app with this computer's tab open (issue #937): the server says who may.
  const linkedBrowser = new LinkedBrowser({
    own: () => desktopBrowser.ownAddresses(), ledung: ownBrowserId,
    problem: (page, linkId) => (server ? server.browserProblem(page, linkId) : 'Ledung is starting.'),
    mayBrowse: (id) => manager.mayBrowse(id), projectProblem: (project) => manager.browserProblem(project),
  });
  const chosenBrowser = new ChosenBrowser(desktopBrowser, linkedBrowser);
  manager.attachBrowser(chosenBrowser);
  // Reconnect to sessions whose hosts survived the restart, then mark the rest as ended.
  const attached = await manager.attachRunningHosts();
  // Before the rest are marked ended: which managers were running when Ledung stopped, to resume below (#391).
  const managersAtStop = manager.managersRunningAtStop(attached);
  const leftover = store.markUnfinishedSessionsEnded('Ledung stopped before this session ended. Resume to continue.', attached);
  // Those that were waiting for memory to start never ran: they say so, and their managers get the task back.
  manager.settleWaitersAfterRestart();
  // The stand-in gh's journals into the Outbox (issue #513 part 4): those of sessions that ended while Ledung was off
  // now, before a temp cleaner can take them, and every hour, so they never wait long in a temp folder.
  manager.collectOutbox();
  setInterval(() => manager.collectOutbox(), 60 * 60 * 1000).unref();
  // In the background: a container that doesn't answer never holds up the start.
  void manager.cleanSecretsAtStart(attached).catch((e) => console.log(`Secrets: the clean-up at start failed: ${(e as Error).message}`));
  // Only now: an away period that ran out while Ledung was off tells the managers that are live (issue #328).
  manager.away.begin();
  // A once-order whose run was under way when Ledung stopped: its result went to that Ledung (review of PR #107, finding 4).
  manager.orders.recover();
  // Whether Claude Code is signed in, so a first start says how to sign in before a session fails on it (issue #333).
  void manager.checkSignIns();
  // The first start of a new Ledung brings Claude Code up to the version it was built with, once (#540). In the
  // background: the start never waits for it, and a failure leaves the page's warning with its button. Not in a Ledung
  // with its own data folder (tests and throwaway copies, as the tray icon): it would update the computer's real Claude Code.
  if (!envSetting('DATA_DIR')) void manager.updateClaudeAfterUpgrade(runningBuild()).catch((e) => console.log(`Claude Code: the update check at start failed: ${(e as Error).message}`));

  let shuttingDown = false;
  // why: what asked for it, in the log, so a stop can always be traced to its cause (#503).
  const shutdown = async (restart: boolean, why: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    // The icon goes first: it would only offer what is now stopping (#347).
    tray?.stop();
    manager.boards?.stop();
    usagePublisher.stop();
    checkIn.stop();
    watcher?.stop();
    if (restart) {
      console.log(`Restarting (${why}); sessions keep running and reconnect after the restart...`);
      // A running "!" command doesn't survive the restart (issue #212); its block says so.
      await manager.endShells();
      manager.detachAll();
    } else {
      console.log(`Stopping sessions (${why})...`);
      await manager.shutdown();
    }
    link?.stop();
    relayAdmin.stop();
    await server?.close();
    process.exit(restart ? RESTART_CODE : 0);
  };

  // Restarting needs the launcher, which starts Ledung again; without it, Ledung would just exit.
  const canRestart = envSetting('LAUNCHER') === '1';
  const lan = lanNames(config.lan);
  const onRestart = canRestart ? () => void shutdown(true, 'Restart Ledung') : undefined;
  const loginUrl = `http://127.0.0.1:${config.port}/login?token=${loadOrCreateToken()}`;
  // The desktop app (#409), read at each ask: the config's switch, and whether the app is made here, change while this
  // runs. The page's "Open in the Ledung app" opens a made one; the tray's Open makes it first when needed.
  const desktopOff = () => manager.currentConfig.desktopApp === false;
  const openDesktopApp = () => openMadeApp({ dataDir: userDataDir(), off: desktopOff() });
  // The tray's fallback reasons logged in this run: each once (#434).
  const trayTold = new Set<string>();
  const openFromTray = () => trayOpen({
    off: desktopOff(),
    desktop: desktopAvailability(),
    // Only the npm package's page reads the tray's line (desktopApp below); a clone leaves none in the shared folder.
    dataDir: PACKAGED ? userDataDir() : null,
    told: trayTold,
    // As `ledung` makes it (cli.ts), so the stamp agrees and neither makes it again for the other.
    make: async (desktop) => ({
      dataDir: userDataDir(), electron: desktop.electron, source: desktop.source, ledungVersion: appVersion(),
      config: madeConfigFor(process.execPath, path.join(appDir(), 'dist', 'cli.js'), process.env),
      progress: progressPrinter((text) => process.stdout.write(text), false),
      startMenu: process.platform === 'win32' ? await startMenuFolder() : undefined,
    }),
    steps: { ensure: ensureApp, keep: codeIntoKept, open: (paths) => openApp(paths), browser: () => openBrowser(loginUrl), print: (line) => console.log(line) },
  });
  // The tray icon (issue #347): owned by this server, so it goes however Ledung stops (choice B). The helper never
  // gets the token: its Open asks the server, which opens the sign-in link as at start (choice D).
  const kind = trayKind();
  tray = kind && new Tray({
    kind, address: `127.0.0.1:${config.port}`, iconFile: trayIconFile(kind, appDir()), canRestart,
    counts: () => ({ working: manager.workingCount(), waiting: waitingCount(manager.questions(), store.pendingPermissions()) }),
    // The app, made first when needed, as `ledung` opens it; the page in the browser without it (#409).
    onOpen: () => void openFromTray(),
    onRestart: () => void shutdown(true, 'Restart in the tray icon'),
    // Exit is Stop Ledung (choice C); the tray asks first when sessions are working.
    onExit: () => void shutdown(false, 'Exit in the tray icon'),
    log: (line) => console.log(line),
  });
  const traySwitch = new TraySwitch({
    tray, meta: { get: (k) => store.getMeta(k), set: (k, v) => store.setMeta(k, v) },
    configured: () => manager.currentConfig.trayIcon, ownDataDir: !!envSetting('DATA_DIR'),
  });
  // Settings → Relay, for whoever runs a relay (issue #237); its settings and keys stay in the data folder.
  // Publishing usage to a shared repo (issue #363): off until switched on in Settings.
  const remotes = new ProjectRemotes((name) => {
    const p = manager.projectStore.get(name)?.config;
    return p?.runner === 'local' ? p.path : null;
  });
  const usagePublisher = new UsagePublisher({
    meta: { get: (k) => store.getMeta(k), set: (k, v) => store.setMeta(k, v) },
    keyDir: remoteDir(),
    slices: (range) => usageSlices(db, range),
    mark: () => usageMark(db),
    limits: () => store.latestLimits(),
    computer: () => server?.computerName() ?? 'Ledung',
    projects: () => publisherProjects(manager.projectStore.list(), manager.projectStore.removed()),
    remotes: (names) => remotes.remotes(names),
    linkedKey: () => server?.linkedUsageKey() ?? Promise.resolve(null),
  });
  const relayAdmin = new RelayAdmin({
    dir: userDataDir(), onComputers: (computers) => server?.sendNewComputers(computers),
    // This Ledung's own computer on the relay, so its owner is never capped (issue #161).
    self: () => {
      const remote = link?.settings();
      return remote ? { relay: remote.relay, name: remote.name } : null;
    },
    // Its in-use check reaches public names as linked computers do (issue #420): through linkVia in a loopback.
    connect: config.remote?.linkVia ? connectVia(config.remote.linkVia) : connectPublic,
  });
  const updater = new Updater({
    // Its own reason in the log: an installed update restarts Ledung without anyone pressing Restart (#503).
    appDir: appDir(), dataDir: userDataDir(), configPath: configPath(),
    onRestart: canRestart ? () => void shutdown(true, 'update installed') : undefined,
    npmVersion: PACKAGED ? runningVersion() : undefined,
    // The update channel (#461) is this computer's, like its shortcuts.
    meta: { get: (k) => store.getMeta(k), set: (k, v) => store.setMeta(k, v) },
  });
  // The anonymous daily check-in (#220): on by default, announced on the page, only from the npm package.
  const checkIn = new CheckIn({
    meta: { get: (k) => store.getMeta(k), set: (k, v) => store.setMeta(k, v) },
    version: runningVersion(), channel: () => updater.channel(), packaged: PACKAGED,
  });
  server = new LedungServer({
    port: config.port, token: loadOrCreateToken(), store, manager, desktopBrowser, linkedBrowser, chosenBrowser,
    onRestart,
    // Stop Ledung in Settings and `ledung stop` (issue #456): the same stop as Ctrl+C in its window.
    onStop: () => void shutdown(false, 'Stop Ledung in the page, or ledung stop'),
    // Made only when asked, in the first-run question or Settings (issue #415).
    shortcuts: new Shortcuts({ launch: launchTarget(), iconDir: userDataDir(), icons: iconFiles(), meta: { get: (k) => store.getMeta(k), set: (k, v) => store.setMeta(k, v) } }),
    updater,
    // The made desktop app (#407) against this Ledung, so the app's window restarts after Update Ledung (#408). Only
    // the npm package makes one. The tray's browser-fallback line goes to the first page that asks, then is gone (#434).
    desktopApp: PACKAGED ? () => desktopAppState({ dataDir: userDataDir(), ledungVersion: appVersion(), takeTrayNotice: true }) : undefined,
    canOpenDesktopApp: PACKAGED ? () => offersApp({ dataDir: userDataDir(), off: desktopOff() }) : undefined,
    openDesktopApp: PACKAGED ? openDesktopApp : undefined,
    checkIn,
    tray: traySwitch,
    lanNames: lan,
    lanBind,
    lanOpen: !config.lanSignIn,
    usage: new UsageQueries(db),
    relayAdmin,
    usagePublisher,
    computers: computerList(config.computers, remote?.publicName, os.hostname()),
    computerSettings: config.computers,
    linkConnect: config.remote?.linkVia ? connectVia(config.remote.linkVia) : undefined,
    // The VAPID keys stay on this computer, next to the relay's (issue #246).
    push: { keyFile: path.join(remoteDir(), 'push-vapid.json') },
  });
  // The config's remote block, or what Join with a code saved (issue #237); its public name is set when it starts.
  link = new RemoteLink({ server, dir: remoteDir(), configured: config.remote, joinAcme: config.relayJoin });
  server.attachRemote(link);

  // The claim lets go only now, and the server listens straight after: another start would have to take the port in
  // that moment. If one does, the sessions are let go, never stopped (#503).
  await claim.release();
  try {
    await server.listen();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      manager.detachAll();
      throw new Error(portInUse(config.port, ''));
    }
    throw e;
  }
  // The managers that were running when Ledung stopped come back by themselves (#391), once this Ledung is surely the
  // one that runs (not a second start on a port in use), and in the background like a Resume from the page.
  void manager.resumeManagersAtStart(managersAtStop).catch((e) => console.log(`Managers at start: ${(e as Error).message}`));

  // Questions' snapshots no open question needs any more, and ones a stop left half made (issue #781).
  void manager.sideChats.sweepSnapshots(true).catch((e) => console.log(`Question snapshots at start: ${(e as Error).message}`));
  // Merge answers a stop left unposted (issue #794); the computer's name is its tab's, once the server knows it.
  const hostName = manager.computerName;
  manager.computerName = () => server?.computerName(hostName()) ?? hostName();
  void manager.mergeRecords.resume().catch((e) => console.log(`Merge answers at start: ${(e as Error).message}`));
  manager.startMeasuring();
  checkIn.start();
  // Old sessions' tool results, shrunk in the background in small steps (issue #349).
  const trimmer = new HistoryTrimmer(db, { days: () => manager.currentConfig.keepToolResultsDays, log: (line) => console.log(line) });
  trimmer.start();
  // A changed config file applies its live settings at once (issue #353); a shorter keepToolResultsDays shrinks now.
  watcher = new ConfigWatcher({
    file: configPath(), started: config, log: (line) => console.log(line),
    apply: (next, changed) => {
      manager.applyConfig(next, changed);
      if (changed.includes('trayIcon')) traySwitch.apply();
      if (changed.includes('keepToolResultsDays')) void trimmer.run().catch((e) => console.log(`Shrinking old tool results failed: ${(e as Error).message}`));
    },
    onStatus: (status) => manager.setConfigStatus(status),
  });
  manager.setConfigStatus(watcher.status());
  watcher.start();
  // The Ledung Helper changes the config file through Ledung's own writer, read again at once (docs/steps/ledung-helper.md).
  const w = watcher;
  manager.setConfigWriter({ file: configPath(), reload: () => void w.check() });
  manager.setServerSettings({
    channel: () => updater.channel(),
    setChannel: (c) => { updater.setChannel(c); },
    checkIn: () => checkIn.view().on,
    setCheckIn: (on) => { checkIn.act(on ? 'on' : 'off'); },
  });
  // The Ledung Helper's update tools (#717): the very update Settings → About runs.
  manager.setUpdatePort({ view: () => updater.view(), check: () => updater.checkForUpdates(), run: (expected) => updater.runUpdate(expected) });
  manager.boards?.start();
  usagePublisher.start();

  // Only once Ledung listens, and in the background: a relay that is down never holds up the start (#160).
  link.start();
  relayAdmin.start();

  traySwitch.apply();
  console.log(`Ledung is running at http://127.0.0.1:${config.port}`);
  console.log(`Config: ${configPath()}`);
  console.log(`Data:   ${userDataDir()}`);
  if (remote) console.log(`Remote: ${remote.publicName}, through the relay at ${new URL(remote.relay).host}${config.remote ? '' : ' (joined in Settings)'}`);
  if (attached.length) console.log(`Reconnected to ${attached.length} running session(s).`);
  const polled = manager.boards?.polled() ?? [];
  if (polled.length) console.log(`Boards: ${polled.join(', ')} (GitHub, polled every ${pollMs / 1000} s)`);
  if (leftover) console.log(`${leftover} session(s) from the last run were marked ended; they can be resumed.`);
  console.log(`Sign-in link (keep it private): ${loginUrl}`);
  if (lan.length && !config.lanSignIn) {
    console.log(`Open to the local network without sign-in: ${lan.map((n) => `http://${n}:${config.port}`).join(', ')}`);
  } else if (lan.length) {
    console.log('Open to the local network. Sign-in links for other computers (open one once in that browser):');
    for (const name of lan) console.log(`  http://${name}:${config.port}/login?token=${loadOrCreateToken()}`);
  }
  if (remote) console.log(`Public name: https://${remote.publicName} (paired devices only; pair one in Settings → Phones)`);
  if (!process.argv.includes('--no-open')) openBrowser(loginUrl);

  // Ctrl+C, and closing the console window (SIGHUP on Windows), close Ledung and stop its sessions.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const) process.on(signal, () => void shutdown(false, signal));
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
