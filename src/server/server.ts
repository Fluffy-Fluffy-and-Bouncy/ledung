// Ledung's HTTP server: the page, the API, and the live connection that pushes updates to the page.
import { askedOrders } from '../shared/questions.ts';
import type { PaneFolderKey } from '../shared/files-pane.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import tls from 'node:tls';
import path from 'node:path';
import { type Duplex, duplexPair } from 'node:stream';
import { AsyncLocalStorage } from 'node:async_hooks';
import { WebSocketServer, type WebSocket } from 'ws';
import type { DesktopBrowser } from '../browser/desktop.ts';
import type { ChosenBrowser, FramedPage, LinkedBrowser } from '../browser/linked.ts';
import { CLOSE_REFUSED, DESKTOP_LINKED_PATH, LINK_BROWSER_PATH, PAGE_GONE, TICKET_PATTERN, type LinkedHello } from '../shared/linked-browser.ts';
import { DESKTOP_PATH, type DesktopHello, type OwnAddresses } from '../shared/browser.ts';
import { appDir, PACKAGED, runningBuild, runningVersion } from '../platform/paths.ts';
import { listenAddresses } from '../platform/port-claim.ts';
import { readRepository, sourceOffer } from './source.ts';
import type { SessionManager } from '../sessions/manager.ts';
import { UserError } from '../sessions/manager.ts';
import type { TypedOn } from '../sessions/session.ts';
import { SideChatError } from '../sessions/side-chat.ts';
import type { Store } from '../store/store.ts';
import { AWAY_DEFAULT, AWAY_KINDS, EFFORT_LEVELS, HELPER, type AwayKind, type PermissionDecision, type PermissionMode, type RemoteStatus, type ServerEvent, parseWatch } from '../shared/protocol.ts';
import { browserCookieHeader, deviceCookieHeader, Guard, pageHeaders, readCookies, securityHeaders } from './security.ts';
import { browserName, DEVICE_COOKIE, type Device, type DeviceKind, deviceName, Devices, deviceView, LEGACY_BROWSER_NAME, PAIR_CODE_MS, type Paired, pairedLink, PASSKEY_WINDOW_MS, WINDOW_KEY } from './devices.ts';
import { actionOf, DEVICE_LOCKED, ENROL_LINK_GONE, PASSKEY_HEADER, PASSKEY_NEEDED, PASSKEY_ONLY, PasskeyError, Passkeys, SIGN_LOG_ON, VOUCH_HEADER } from './passkeys.ts';
import { linkedPushItem, Push, PushError, type LinkedPushItem } from './push.ts';
import type { UsageQueries } from '../usage/queries.ts';
import { readRunningRelease, type Updater } from '../update/updater.ts';
import type { CheckIn } from '../update/checkin.ts';
import type { TraySwitch } from '../platform/tray.ts';
import { capTurnCores, typicalCosts } from '../resources/typical.ts';
import { BoardError } from '../board/types.ts';
import { MAX_PROJECT_BOARDS, type ProjectBoardInput } from '../board/boards.ts';
import type { ProjectConfig } from '../config.ts';
import type { DesktopAppInfo, Priority, ProviderId, UsageFilter, UsagePeriod } from '../shared/protocol.ts';
import { isRequest, type AnswerParts } from '../shared/requests.ts';
import type { SecretLifetime } from '../shared/secrets.ts';
import { levelProblem, NO_LOCKDOWN } from '../projects/lockdown.ts';
import { CertificateFiles } from './tunnel-tls.ts';
import { readClientHello } from '../remote/clienthello.ts';
import type { RemoteLink } from '../remote/link.ts';
import { openFolder } from '../platform/open-folder.ts';
import { openTerminal } from '../platform/open-terminal.ts';
import { NONCE } from '../platform/running.ts';
import { exercisedLine } from '../platform/exercised.ts';
import type { RelayAdmin } from '../remote/admin.ts';
import type { UsagePublisher } from '../usage/publisher.ts';
import type { Shortcuts } from '../platform/shortcuts.ts';
import { LinkError, LinkedComputers, type LinkedComputer } from '../remote/linked.ts';
import { LinkedFileError } from '../remote/linked-files.ts';
import type { StreamOffer } from '../remote/linked-outbox.ts';
import { pipeline } from 'node:stream/promises';
import { relayCapSenderSentence, relayCapSentence } from '../remote/tunnel.ts';
import { MAX_IMAGE_BYTES } from '../board/attachments.ts';
import { ManagementError, type SettingsPort } from '../sessions/management.ts';
import { waitingCount } from '../shared/waiting.ts';
import { agentById, DEFAULT_AGENT, PROVIDER_IDS } from '../shared/agents.ts';
import { OverviewReader } from '../usage/overview.ts';
import { SEND_ID, SendOnce } from '../sessions/send-once.ts';
import { helloSessions } from '../shared/hello-sessions.ts';
import { compressible, IMMUTABLE, isHashedAsset, PACK_MIN_BYTES, PackedFiles, packAnswer, pickEncoding } from './static-files.ts';
import { byteRange } from './range.ts';
import type { ProjectMedia } from '../sessions/files.ts';

/** Calls a linked computer may make in a minute (#245). */
const LINK_PER_MINUTE = 60;
/** The largest request body on /link/ (#245): a message is at most a few thousand characters. */
const LINK_MAX_BODY = 16 * 1024;
/** A tunnel stream's way to tell the relay who it comes from, across the TLS server (issue #176; tunnelConnection). */
const tunnelSender = new AsyncLocalStorage<((host: string) => void) | undefined>();
/** /link/file's own limit (issue #158): one file, the largest an attachment may be (an image, 5 MB). */
const LINK_FILE_MAX_BODY = MAX_IMAGE_BYTES;
/** A streamed file's bytes are counted as sent each time this many more went (issue #159). */
const LINK_COUNT_EVERY = 1024 * 1024;

/**
 * Pairing codes a linked computer may ask for (issue #273, Martin's manager's decision on question #222): one every
 * 10 minutes per computer, as long as a code lives, so a leaked link key can't keep codes coming unseen.
 */
const LINK_PAIR_EVERY_MS = 10 * 60 * 1000;
/** Where the pairings linked computers asked for are kept for Waiting for you (issue #273); the latest few. */
const LINK_PAIRINGS_KEY = 'link-pairings';
const LINK_PAIRINGS_KEPT = 20;
/** When each linked computer last asked for a pairing code, for the 10-minute limit. */
const LINK_PAIR_TIMES_KEY = 'link-pair-times';
/**
 * A trusted linked computer's page pairs its frames here again by itself (issue #663, fix A): at most this many codes
 * per computer in 10 minutes, so each window there (a browser, the app) can, and a frame whose browser keeps no cookie
 * can't loop. Kept apart from the button's limit, when each was asked for.
 */
const LINK_AUTO_PAIRS = 4;
const LINK_AUTO_PAIR_TIMES_KEY = 'link-auto-pair-times';
/**
 * How often the Waiting-for-you counts are exchanged with each linked computer when nothing changed (issue #273): a
 * change is sent at once, so this only notices a computer that went offline, and catches up one that came back.
 */
const WAITING_POLL_MS = 30_000;
/** A change in this computer's count is sent after this, so a burst of questions is one call. */
const WAITING_PUSH_MS = 1000;
/** Logged once, the first time a late answer after close is let go (#463). */
let exercised463 = false;
/** Logged once, the first time a video goes out by Range (#520). */
let exercised520 = false;

/** Why linking refuses through the public name (#245 step 1: on the computer itself only). */
const LINKED_HERE = 'Computers are linked and unlinked';
import type { CertificateStatus, LinkPairingInfo, NewComputerInfo, SourceOffer } from '../shared/protocol.ts';
import { MAX_CHAT_IMAGE_BYTES } from '../sessions/chat-images.ts';
import { DROP_TOO_LARGE, MAX_DROP_BYTES } from '../sessions/drops.ts';
import { checkTerm, searchSession } from '../sessions/search.ts';
import { computerFrames, computerList, editComputer, knownComputers, readComputerEdits, withEdits, type ComputerInfo, type ComputerSetting } from '../shared/computers.ts';
import { folderFs, unanswered, heldFolders } from '../platform/folder-fs.ts';

const MAX_BODY = 1024 * 1024;
/** What the message box may upload (issue #128); the manager checks the bytes themselves. */
const CHAT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
/** A workflow's texts may have 4 MB together (src/sessions/flow-files.ts); JSON's escapes take some more (#311). */
const FLOW_SAVE_MAX_BODY = 6 * 1024 * 1024;
/**
 * The head of Ledung's small pages (issue #481): the not-signed-in page and the pairing pages here, like sign.html
 * and enrol.html, are always dark, in the main page's dark colours (web/public/small-page.css, served unsigned like
 * pair.js). The color-scheme line keeps them dark even if the stylesheet doesn't load.
 */
const SMALL_PAGE_HEAD = '<meta name="viewport" content="width=device-width"><meta name="color-scheme" content="dark">'
  + '<link rel="stylesheet" href="/small-page.css">';
const NOT_PAIRED = 'This device is not paired with Ledung. Pair it from Settings → Phones in Ledung on the computer.';
/**
 * On the not-paired page through the public name: the pairing code or link typed in. Inside a frame on another
 * computer's page (issue #241) there is no address bar to open the link in, and pairing there must happen in the frame.
 */
const PAIR_CODE_FORM = '<form method="get" action="/pair"><p><label>Pairing code or link<br><span class="row">'
  + '<input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="e.g. l5q4waqa24eqn3r0owsa">'
  + '<button class="primary">Next</button></span></label></p></form>';
/** The small pages' wording (issue #481), as Martin passed the mockups (Ledung question #751); minutes from the rules. */
const PAGE_BRAND = (what = '') => `<p class="muted small">Ledung${what ? ` · ${what}` : ''}</p>`;
const minutes = (ms: number) => Math.round(ms / 60_000);
// Each browser, and the desktop app, keeps its own cookies, so each pairs on its own (issue #663, fix B).
const NOT_PAIRED_PAGE = PAGE_BRAND() + '<h1>Pair this device first</h1><p>This phone or computer isn\'t paired with this Ledung yet.</p>'
  + '<p>Each browser, and the Ledung app, pairs on its own: pairing one doesn\'t pair the others.</p>'
  + '<ol class="steps"><li>In Ledung on the computer, open <b>Settings → Phones</b> and make a pairing code.</li>'
  + `<li>Type the code, or paste the link, here. It works once, for ${minutes(PAIR_CODE_MS)} minutes.</li></ol>`
  + PAIR_CODE_FORM
  + '<p class="muted small">Paired devices can look at once; to make changes they set up a passkey and log on.</p>';
const NOT_SIGNED_IN_PAGE = PAGE_BRAND() + '<h1>Not signed in</h1><p>This browser has no sign-in for this Ledung.</p>'
  + '<div class="facts"><h3>To get in</h3><ul><li>Open the link Ledung printed when it started: it carries the sign-in for this browser.</li>'
  + '<li>Or use Ledung\'s desktop app, which signs itself in.</li></ul></div>';
/** Under the Pair form: what pairing gives and what comes after. */
const PAIR_AFTER = '<div class="facts"><h3>After pairing</h3><ul><li>This device can look at Ledung right away.</li>'
  + `<li>To make changes, set up its passkey in Settings within ${minutes(PASSKEY_WINDOW_MS)} minutes, then log on.</li>`
  + '<li>You can remove it any time in Settings → Phones on the computer.</li></ul></div>';
/**
 * The same for a browser paired through a link (Fluffy-Fluffy-and-Bouncy/Project-Ledung#498): its passkey waits for
 * this computer's yes, on its own screen or from a phone paired with it.
 */
const PAIR_AFTER_LINK = '<div class="facts"><h3>After pairing</h3><ul><li>This browser can look at Ledung right away.</li>'
  + '<li>To make changes it needs a passkey. This computer says yes first: <b>Allow passkey</b> on its row in Settings → Remote & devices, or on the pairing\'s card in Waiting for you, which a phone paired with this computer can use too.</li>'
  + `<li>Then set up the passkey in Settings within ${minutes(PASSKEY_WINDOW_MS)} minutes, and log on.</li>`
  + '<li>Unlinking the computers removes it.</li></ul></div>';
/** After pairing (issue #466): what comes next, on the page that says this browser is paired. */
const PAIRED_NEXT = '<p>Next, set up its passkey in Settings, so it can make changes and not only look.</p><p><a href="/#/settings">Go on to Settings</a></p>';

/** Text for an HTML page: a device's name is typed by whoever pairs it. */
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** How long before `now` something was, in words, for the pairing pages. */
function minutesAgo(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  return minutes < 1 ? 'a moment ago' : minutes === 1 ? 'a minute ago' : `${minutes} minutes ago`;
}

/**
 * A pairing link pressed again after it was used (issue #466): when, for which device, and whether that pairing
 * worked: in this browser (`here`), in a browser that came back with it (`elsewhere`), or in none (`never`).
 */
function pairUsedWords(used: { name: string; at: number }, now: number, outcome: 'here' | 'elsewhere' | 'never' | 'removed'): string {
  const when = minutesAgo(used.at, now);
  const first = `<p>This pairing link was already used, ${when}, to pair <b>${escapeHtml(used.name)}</b>.`;
  if (outcome === 'here') return `<h2>Paired</h2>${first} That is this browser: it is paired.</p>`;
  if (outcome === 'elsewhere') return `${first} That pairing worked, in the browser that used it; this one is not paired by it. To pair this one, make a new link in Settings → Phones in Ledung on the computer.</p>`;
  if (outcome === 'removed') return `${first} That device has been removed since, so this link pairs nothing more. To pair this browser, make a new link in Settings → Phones in Ledung on the computer.</p>`;
  return `${first} That pairing never reached a browser, so nothing is paired by it yet. Press the button to pair this browser instead.</p>`;
}

const NO_PASSKEY_LOCKED = 'This device has no passkey, so it can only look from here; make changes on the computer.';
/** Through the public name, the only changes a locked device may send (requireUnlocked). */
const OPEN_WHILE_LOCKED = new Set(['/api/device-unlock', '/api/passkey-challenge', '/api/passkey-options', '/api/passkey', '/api/device-logout', '/api/passkey-enrol-link', '/api/passkey-sign-answer']);
/**
 * API reads that only read what Ledung already holds: its store, its memory, and files on this computer, with no
 * process started and no network call. Every other GET under /api/ does work (GitHub, docker, claude, git, the relay)
 * and must come from Ledung's own page (Guard.fromOwnPage, Project-Ledung#476). A route missing here is asked the
 * page check, so a new route is checked until it is added on purpose.
 */
export const PLAIN_READS = new Set([
  'GET state', 'GET devices', 'GET links', 'GET link-trust', 'GET device', 'GET push', 'GET sessions/:id/messages', 'GET usage',
  'GET sessions/:id/usage', 'GET overview', 'GET projects', 'GET accounts', 'GET browse', 'GET profiles',
  'GET workflow-check', 'GET projects-folder', 'GET projects/:id/proposals/:id', 'GET projects/:id/runs', 'GET board',
  'GET board-threads', 'GET board-thread', 'GET usage-publish', 'GET machine', 'GET sessions/:id/turns', 'GET typical-costs',
  'GET sessions/:id/folders', 'GET questions/:id', 'GET questions/:id/side-chat', 'GET question-history', 'GET questions/:id/evidence/:id', 'GET chats', 'GET sessions/:id/shell-check',
  'GET sessions/:id/secrets', 'GET update', 'GET checkin', 'GET remote-link', 'GET relay-admin',
  'GET sessions/:id/sent-images/:id', 'GET board-attachment', 'GET outbox', 'GET sessions/:id/refused-calls',
  // The conversation search (issue #446) reads the store only: one session's own messages.
  'GET sessions/:id/search',
]);
/**
 * Work reads asked only the browser's Sec-Fetch-Site label, not the Origin: a project's workflow view goes through
 * docker for a container project, and the builder's test has it answered to a foreign Origin sent without that label
 * (test/server-security.test.ts, "a project's flow needs the sign-in"; code review of PR #234, finding 1).
 */
export const SITE_ONLY_READS = new Set(['GET projects/:id/flow']);

/** A side chat's refusal (issue #575) is the person's to read: a 400 with its words. */
async function sideChat<T>(f: () => T | Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof SideChatError) throw new HttpError(400, e.message);
    throw e;
  }
}

/** An API request's route as the switch in api() names it: every second part after /api/ is an id. */
export function apiRoute(method: string, pathname: string): string {
  const parts = pathname.split('/').filter(Boolean).slice(1); // after "api"
  return `${method} ${parts.map((p, i) => (i % 2 === 1 ? ':id' : p)).join('/')}`;
}
/** The header the page sends its live connection's key in (#104). */
export const PAGE_KEY_HEADER = 'x-ledung-page';
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface ServerOptions {
  port: number;
  token: string;
  store: Store;
  manager: SessionManager;
  /** Folder holding the built page. */
  webRoot?: string;
  /** Called when Simon asks Ledung to restart. */
  onRestart?: () => void;
  /** Stop Ledung and its sessions: Settings' Stop Ledung and `ledung stop` (issue #456). */
  onStop?: () => void;
  /** Open Ledung to the local network: the names it answers to there (this computer's name or addresses). */
  lanNames?: string[];
  /** Where to listen for the local network: one of this computer's addresses, or 0.0.0.0 for all. */
  lanBind?: string;
  /** Requests through the network names need no sign-in. */
  lanOpen?: boolean;
  /** The desktop app's browser (issue #749): the app connects to it on DESKTOP_PATH. None: that path is refused. */
  desktopBrowser?: DesktopBrowser;
  /** The browser in this computer's tab in a linked computer's app, and which one a session gets (issue #937). */
  linkedBrowser?: LinkedBrowser;
  chosenBrowser?: ChosenBrowser;
  /** Usage figures (step 5). */
  usage?: UsageQueries;
  /** Settings' Update Ledung (#100). */
  updater?: Updater;
  /** The made desktop app against this Ledung (#408), read at each hello; left out: not the npm package. */
  desktopApp?: () => DesktopAppInfo | null;
  /** Whether there is a made desktop app to open (#409), read at each hello; left out: not the npm package. */
  canOpenDesktopApp?: () => boolean;
  /** Opens the made desktop app (#409): null when it opened, else why not; left out: not the npm package. */
  openDesktopApp?: () => Promise<string | null>;
  /** The first-run question and Settings → Shortcuts: a Ledung icon that starts Ledung (issue #415). */
  shortcuts?: Shortcuts;
  /** The anonymous daily check-in: its notice and Settings switch (#220). */
  checkIn?: CheckIn;
  /** Settings' switch for Ledung's icon in the notification area or menu bar (issue #347). */
  tray?: TraySwitch;
  /** Settings → Relay: inviting computers to a relay this Ledung is admin of (issue #237). */
  relayAdmin?: RelayAdmin;
  /** Publishing usage to a shared repo, and reading every computer's file there (issue #363). */
  usagePublisher?: UsagePublisher;
  /** The name Ledung answers to through the relay (config remote.publicName, issue #160); none: not reachable from outside. */
  publicName?: string;
  /** The clock for pairing codes, passkey challenges and unlocks; tests move it. Default: Date.now. */
  now?: () => number;
  /**
   * TLS on streams through the relay (issue #201): the folder holding tls.key and tls.crt (remoteDir()), and
   * whether plain streams are closed. None: tunnel streams are plain HTTP only, as before.
   */
  tunnelTls?: { dir: string; required: boolean };
  /** Tests shorten the limits on a tunnel stream (see TUNNEL_LIMITS) and how often Node checks the request ones. */
  limits?: Partial<typeof TUNNEL_LIMITS> & { checkEveryMs?: number };
  /** Settings' Check now while waiting for the CAA record (issue #202); none: no ACME. */
  onCertificateCheck?: () => void;
  /**
   * The computers for the page's tabs, this one among them (config computers, issue #232); none: no tabs. Names and
   * colours changed in the page go over these (issue #240).
   */
  computers?: ComputerInfo[];
  /**
   * The config's computers as listed (issue #241): this Ledung's page may frame the others' pages, and their pages may
   * frame this one through its public name (computerFrames, by whatever public name it has then). None: no frames.
   */
  computerSettings?: ComputerSetting[];
  /** How to reach a linked computer's public name (#245); default: its port 443. Tests and the loopback give their own. */
  linkConnect?: (publicName: string) => tls.TLSSocket;
  /**
   * Push notifications to paired phones (issue #246): the VAPID key pair's file, and in tests the fetch, the push
   * services' hosts and the log. None: no push.
   */
  push?: { keyFile: string; fetch?: typeof fetch; hosts?: readonly string[]; log?: (line: string) => void };
  /** How often Waiting-for-you counts are exchanged with linked computers (issue #273); tests shorten it. */
  waitingPollMs?: number;
  /** Shows a folder in the file manager (Settings' Open folder, issue #414); tests replace it. */
  openFolder?: (folder: string) => Promise<void>;
  /** Opens a terminal running a sign-in command ("Open a terminal for me", #550); tests replace it. */
  openTerminal?: (command: string) => Promise<{ name: string; note?: string }>;
}

/** Where the computers' names and colours from the page are kept (issue #240), as the chats' settings are. */
const COMPUTER_EDITS_KEY = 'computer-edits';

/**
 * Every stage of a tunnel stream has a limit, so no stream an unauthenticated caller opens through the relay can hold
 * one of its streams for long (review 201, round 1 and 2). Before the first byte: the relay's own hello limit. The TLS
 * handshake: a phone needs one round trip, so the same. The request head: Node's headersTimeout, as on the plain
 * path. A whole request: Node's requestTimeout, 5 minutes. An idle connection between requests: Node's
 * keepAliveTimeout, kept on TLS connections (on the plain path's in-memory stream setTimeout is a stub, so it does
 * not act there; that predates #201). A live page's WebSocket is meant to stay open.
 */
const TUNNEL_LIMITS = { peekMs: 10_000, handshakeMs: 10_000, headersMs: 60_000, idleMs: 5_000 };
/** The first byte of a TLS handshake record: anything else through the tunnel is plain HTTP. */
const TLS_HANDSHAKE = 0x16;
/** The ALPN protocol of a TLS-ALPN-01 check (RFC 8737). */
const ACME_TLS = 'acme-tls/1';

export class LedungServer {
  private readonly servers: http.Server[] = [];
  private overview: OverviewReader | null = null;
  private readonly sendOnce: SendOnce;
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  /** The desktop app's connection (issue #749): its answers carry screenshots, so they may be larger than the page's. */
  private readonly desktopWss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
  /** The app's connections this Ledung carries to linked computers (issue #937), by link, to end with it. */
  private readonly carried = new Map<WebSocket, string>();
  private readonly clients = new Set<WebSocket>();
  /**
   * Each live connection's page key (#104): only Ledung's open page has one; see requirePage. With the
   * device it was opened by through the public name (null: locally), so a key only works where it was given, and
   * locally the browser it was opened by (null: the old token cookie or the open local network), so Remove closes it.
   */
  private readonly pageKeys = new Map<WebSocket, { key: string; device: string | null; browser: string | null }>();
  /** The session each live connection shows (issue #231), null for none; a connection not in it has not said. */
  private readonly watching = new Map<WebSocket, string | null>();
  private readonly guard: Guard<Device>;
  /** Paired devices and their passkeys (docs/steps/relay.md steps 4 and 5); passkeys only with a public name. */
  readonly devices: Devices;
  /** These three follow the public name, which Join and Leave in Settings change without a restart (issue #237). */
  private passkeys: Passkeys | null = null;
  private publicName: string | null = null;
  private tunnelTls: { dir: string; required: boolean } | null = null;
  /** Requests through the public name whose passkey signature for themselves was checked (requireUnlocked). */
  private readonly signed = new WeakSet<IncomingMessage>();
  /** Of those, the ones a trusted computer's screen vouched for instead of a passkey (issue #313): requirePasskeyPage refuses them. */
  private readonly vouched = new WeakSet<IncomingMessage>();
  private headers: Record<string, string>;
  /** The same for responses through the public name, which the other computers' pages may frame (issue #241). */
  private publicHeaders: Record<string, string> = {};
  /** Who may frame this Ledung's public page and be named as a framed passkey check's page (issue #241). */
  private frames: { sources: string[]; ancestors: string[] } = { sources: [], ancestors: [] };
  /** Responses to requests through the public name: they get publicHeaders. */
  private readonly publicResponses = new WeakSet<ServerResponse>();
  private readonly webRoot: string;
  /** The page's text files, compressed once each (issue #229). */
  private readonly packedFiles = new PackedFiles();
  private readonly opts: ServerOptions;
  /** The tunnel to the relay (issue #160); null: none is configured. */
  private remote: RemoteStatus | null = null;
  /**
   * Per socket through the tunnel, how to tell the relay which linked computer its requests come from (issue #176):
   * the stream itself for a plain connection, the TLS socket ended here for an encrypted one.
   */
  private readonly tunnelSenders = new WeakMap<object, (host: string) => void>();
  /** The certificate for TLS through the tunnel (issue #201); null: no tunnelTls option. */
  private certificate: CertificateFiles | null = null;
  /**
   * Ends TLS on tunnel streams and hands each decrypted connection to the listening plain server; never listens
   * itself. Made with the first usable certificate.
   */
  private tlsServer: tls.Server | null = null;
  /** Whether tlsServer has a certificate now: false once tls.key or tls.crt is gone. */
  private tlsUsable = false;
  /** What is wrong with TLS through the tunnel, for Settings; null: nothing. */
  private tlsProblem: string | null = null;
  /** The ACME certificate's state for Settings (issue #202); null: no ACME. */
  private certificateStatus: CertificateStatus | null = null;
  /**
   * Answers the CA's TLS-ALPN-01 checks (issue #202) with the one-off challenge certificate, only while an order is
   * open; never listens itself. Made with the first challenge.
   */
  private challengeServer: tls.Server | null = null;
  private challengeOpen = false;
  /** Join and Leave in Settings (issue #237); null: not attached (tests that need no relay). */
  private remoteLink: RemoteLink | null = null;
  /** The person's other Ledungs this one is linked with (#245); null without a public name and "tls": "required". */
  private linked: LinkedComputers | null = null;
  /** Push notifications to paired phones (issue #246); null: not set up. */
  readonly push: Push | null;

  constructor(opts: ServerOptions) {
    this.opts = opts;
    this.sendOnce = new SendOnce(opts.store);
    this.devices = new Devices(opts.store.database, opts.now);
    // An old computer cookie used after its renewal: two browsers had it, so the device was revoked; its pages close.
    this.devices.onReuse = (device) => {
      console.log(`Device "${device.name}" was removed: a cookie it had replaced was used again, so a copy of it existed.`);
      this.revokeDevice(device.id);
    };
    this.push = opts.push ? new Push({
      db: opts.store.database, keyFile: opts.push.keyFile, fetch: opts.push.fetch, hosts: opts.push.hosts, log: opts.push.log, now: opts.now,
      computer: () => this.computers().find((c) => c.here)?.name ?? this.publicName?.split('.')[0] ?? 'Ledung',
      publicName: () => this.publicName,
      forward: (item) => this.forwardPush(item),
    }) : null;
    this.push?.seed(opts.manager.questions(), opts.store.pendingPermissions());
    this.guard = new Guard<Device>(opts.token, opts.port, opts.lanNames ?? [], opts.lanOpen ?? false, null);
    opts.desktopBrowser?.setOwn(this.ownAddresses());
    // A browser's sign-in is a devices row of kind 'browser' (Project-Ledung#482); #476's hashes were moved there.
    this.guard.useBrowsers({ browser: (cookie) => this.devices.byCookie(cookie, 'local') });
    this.headers = {};
    this.webRoot = opts.webRoot ?? path.join(appDir(), 'web', 'dist');
    this.setPublicName(opts.publicName ?? null, opts.tunnelTls ?? null);
    opts.manager.setSettings(this.settingsPort());
  }

  /**
   * Settings' page-only actions for managers' tools (issue #263): the very calls the routes below make, without
   * the routes' requireLocal and requirePage. Instead each tool call is a sensitive call that the user allows in
   * Ledung, or that their own words on this computer name (Session.settingsOnWord; Martin's b on question #447).
   * No HTTP route is added or opened. The relay link (remote-join, remote-leave) is not among them.
   */
  private settingsPort(): SettingsPort {
    return {
      relay: () => this.relayAdmin().view(),
      setRelay: (relay) => this.relayAdmin().update({ relay }),
      makeAdminKey: () => this.relayAdmin().makeKey(),
      invite: (owner, name) => this.relayAdmin().invite(owner, name),
      linkCode: () => this.requireLinked().newCode(),
      link: (code, name) => this.requireLinked().join(code, name),
      unlink: (id) => this.unlinkComputer(id),
      links: () => ({ problem: this.linkProblem(), links: this.linksWithBytes() }),
      computers: () => this.computers(),
      // Publishing usage (issue #376): the page's switch; usage_publish asks the user before switching on.
      usagePublish: () => this.opts.usagePublisher?.view() ?? null,
      configureUsagePublish: (next) => this.publisher().configure(next),
    };
  }

  /** This computer's display name: its computer tab's, else the first part of its public name, else `none`. */
  computerName(none = 'Ledung'): string {
    return this.computers().find((c) => c.here)?.name ?? this.publicName?.split('.')[0] ?? none;
  }

  /** The usage key of the first linked computer that has one (issue #363); null: none has, or none answered. */
  async linkedUsageKey(): Promise<string | null> {
    for (const link of this.linked?.list() ?? []) {
      const answer = await this.linked!.callLinked(link.id, '/link/usage-key', {}).catch(() => null);
      if (typeof answer?.key === 'string') return answer.key;
    }
    return null;
  }

  private publisher(): UsagePublisher {
    if (!this.opts.usagePublisher) throw new HttpError(404, 'Publishing usage is not available.');
    return this.opts.usagePublisher;
  }

  /** The relay link Settings' Join and Leave go to (issue #237). */
  attachRemote(link: RemoteLink): void {
    this.remoteLink = link;
  }

  /**
   * The name Ledung answers to through the relay, and TLS on its tunnel streams; null: none. Set at start from the
   * config, and again when Settings joins or leaves a relay (issue #237), so the guard, the passkey origin, the CSP
   * and the certificate always name the same public name. Leaving closes the pages opened through the old name.
   */
  setPublicName(name: string | null, tunnelTls: { dir: string; required: boolean } | null): void {
    const publicName = name?.toLowerCase() || null;
    const changed = publicName !== this.publicName;
    this.publicName = publicName;
    this.tunnelTls = publicName ? tunnelTls : null;
    // Linking needs end to end, so a relay that ends TLS itself can never read what linked computers send (#245).
    if (changed || !!this.linked !== !!this.tunnelTls?.required) {
      this.linked = publicName && this.tunnelTls?.required ? new LinkedComputers({
        dir: this.tunnelTls.dir, publicName, connect: this.opts.linkConnect, now: this.opts.now, port: this.opts.port,
        nameFor: (name) => this.computers().find((c) => c.id === name)?.name ?? null,
        onChange: () => this.computersChanged(),
        relayCap: (sending) => this.relayCap(sending), browser: !!this.opts.linkedBrowser,
      }) : null;
      this.opts.manager.setLinked(this.linked);
      if (this.servers.length) this.linked?.helloAll();
    }
    this.frames = computerFrames(this.knownComputers(), publicName ?? undefined);
    // The browser refuses the new public name too (issue #749).
    if (changed) this.opts.desktopBrowser?.setOwn(this.ownAddresses());
    this.opts.desktopBrowser?.setLinked(this.linkedPages());
    this.opts.linkedBrowser?.ownChanged();
    this.checkBrowsers();
    if (changed) {
      this.passkeys = publicName ? new Passkeys(this.devices, publicName, this.opts.now, this.frames.ancestors) : null;
      this.guard.setRemote(publicName ? { publicName, device: (cookie) => this.devices.byCookie(cookie) } : null);
      // Another name's certificate is no use for this one; the next tunnel stream reads the files again.
      this.tlsServer = null;
      this.tlsUsable = false;
      this.tlsProblem = null;
      for (const [ws, { device }] of this.pageKeys) if (device !== null) ws.close(1008, 'This Ledung left the relay.');
    }
    this.setHeaders();
    this.certificate = this.tunnelTls && publicName ? new CertificateFiles(this.tunnelTls.dir, publicName) : null;
    if (!publicName) {
      this.remote = null;
      this.certificateStatus = null;
      this.challengeOpen = false;
      this.broadcast({ type: 'remote', remote: null });
    } else if (this.servers.length) this.loadCertificate();
  }

  /** The security headers for the page and the public name, with the frames as they are now. */
  private setHeaders(): void {
    const publicName = this.publicName ?? undefined;
    // Boards are chosen per project in the page, so GitHub's pictures are allowed whenever boards are attached.
    const images = this.opts.manager.boards ? ['https://avatars.githubusercontent.com'] : [];
    this.headers = securityHeaders(this.opts.port, this.opts.lanNames ?? [], images, publicName, { sources: this.frames.sources });
    // Only the page through the public name may be framed, and only by the other computers' pages: locally never.
    this.publicHeaders = publicName ? securityHeaders(this.opts.port, this.opts.lanNames ?? [], images, publicName, this.frames) : this.headers;
  }

  /**
   * The config's computers and the linked ones it doesn't list (issue #273): a linked computer gets a tab and may
   * frame this one, as if the config listed it. The config wins on a conflict.
   */
  private knownComputers(): ComputerSetting[] {
    return knownComputers(this.opts.computerSettings ?? [], this.linked?.list() ?? []);
  }

  /**
   * A link was made or dropped, or a linked computer's port changed (issue #273): the tabs, frame-ancestors,
   * frame-src and the passkeys' accepted top pages follow at once, and the open pages get the new tabs.
   */
  private computersChanged(): void {
    this.frames = computerFrames(this.knownComputers(), this.publicName ?? undefined);
    this.passkeys?.setFramers(this.frames.ancestors);
    this.opts.desktopBrowser?.setLinked(this.linkedPages());
    this.checkBrowsers();
    this.devices.closeCodeUnlessLinked(new Set((this.linked?.list() ?? []).map((l) => l.id)));
    // A removed link takes its pairing cards with it (issue #412), on either side's unlinking.
    this.pruneLinkPairings();
    this.setHeaders();
    this.broadcast({ type: 'computers', computers: this.computers() });
    // A new link's count at once, rather than at the next poll.
    if (this.servers.length) this.exchangeWaiting();
  }

  private createServer(): http.Server {
    const checkEvery = this.opts.limits?.checkEveryMs;
    const server = http.createServer({ headersTimeout: this.limit('headersMs'), keepAliveTimeout: this.limit('idleMs'), ...(checkEvery ? { connectionsCheckingInterval: checkEvery } : {}) }, (req, res) => {
      this.handle(req, res).catch((e) => this.fail(res, e));
    });
    server.on('upgrade', (req, socket, head) => {
      const refuse = (status: string): void => {
        // Ended rather than destroyed, so the refusal gets out through TLS too (issue #201); cut off if it lingers.
        socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
        setTimeout(() => socket.destroy(), 1000).unref();
      };
      const url = requestUrl(req);
      if (!url) return refuse('400 Bad Request');
      if (url.pathname === DESKTOP_PATH) {
        if (!this.desktopAllowed(req)) return refuse('403 Forbidden');
        this.desktopWss.handleUpgrade(req, socket, head, (ws) => this.onDesktop(ws));
        return;
      }
      if (url.pathname === DESKTOP_LINKED_PATH) {
        if (!this.desktopAllowed(req) || !this.linked) return refuse('403 Forbidden');
        this.desktopWss.handleUpgrade(req, socket, head, (ws) => this.onDesktopLinked(ws));
        return;
      }
      if (url.pathname === LINK_BROWSER_PATH) {
        // As every /link/ route: only through the tunnel, over TLS that ended here, with a linked computer's key.
        const browser = this.opts.linkedBrowser;
        const caller = browser && this.guard.isPublic(req) && (req.socket as tls.TLSSocket).encrypted ? this.linked?.byKey(req.headers.authorization) : null;
        if (!browser || !caller || req.headers.origin !== undefined) return refuse('403 Forbidden');
        this.tunnelSenders.get(req.socket)?.(caller.publicName);
        this.desktopWss.handleUpgrade(req, socket, head, (ws) => browser.accept(ws, caller));
        return;
      }
      if (url.pathname !== '/ws' || !this.guard.hostAllowed(req) || !this.guard.originAllowed(req) || !this.guard.mayUse(req)) return refuse('403 Forbidden');
      const device = this.guard.deviceOf(req)?.id ?? null;
      const browser = this.guard.browserOf(req)?.id ?? null;
      const viaPublic = this.guard.isPublic(req);
      const here = !viaPublic && fromThisComputer(req);
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onClient(ws, device, browser, viaPublic, here));
    });
    return server;
  }

  /**
   * The desktop app's own connection (issue #749): from this computer's loopback only, to 127.0.0.1 or localhost on
   * Ledung's port, never through a home-network name or the public name, and never from a web page (a page always
   * sends an Origin; the app's main process sends none). The sign-in token comes as the first message (onDesktop).
   */
  private desktopAllowed(req: IncomingMessage): boolean {
    if (!this.opts.desktopBrowser || this.guard.isPublic(req) || !fromThisComputer(req)) return false;
    if (req.headers.origin !== undefined) return false;
    const host = (req.headers.host ?? '').toLowerCase();
    return host === `127.0.0.1:${this.opts.port}` || host === `localhost:${this.opts.port}`;
  }

  /**
   * The app proves it holds the token in its first message, within a few seconds, or is closed; then the browser takes
   * the connection over. The token never goes into an address.
   */
  private onDesktop(ws: WebSocket): void {
    const browser = this.opts.desktopBrowser;
    if (!browser) return void ws.close();
    const timer = setTimeout(() => ws.close(4401, 'No sign-in.'), 5000);
    ws.once('message', (data) => {
      clearTimeout(timer);
      let hello: Partial<DesktopHello> = {};
      try {
        hello = JSON.parse(String(data)) as Partial<DesktopHello>;
      } catch {
        // Not JSON: refused below.
      }
      if (hello.type !== 'hello' || typeof hello.token !== 'string' || !this.guard.tokenMatches(hello.token)) {
        ws.close(4401, 'Wrong sign-in.');
        return;
      }
      browser.setOwn(this.ownAddresses());
      browser.attach(ws);
    });
    ws.on('error', () => {});
  }

  /**
   * The app asks for the browser in a linked computer's tab (issue #937, docs/steps/browser-panel.md): the token as on
   * onDesktop, the computer and the ticket its page gave. This Ledung calls that computer with the link key and then
   * only carries the messages, both ways, holding one side while the other is behind.
   */
  private onDesktopLinked(app: WebSocket): void {
    const timer = setTimeout(() => app.close(4401, 'No sign-in.'), 5000);
    app.on('error', () => {});
    app.once('close', () => clearTimeout(timer));
    app.once('message', (data) => {
      clearTimeout(timer);
      let hello: Partial<LinkedHello> = {};
      try {
        hello = JSON.parse(String(data)) as Partial<LinkedHello>;
      } catch {
        // Not JSON: refused below.
      }
      if (hello?.type !== 'hello' || typeof hello.token !== 'string' || !this.guard.tokenMatches(hello.token)) return app.close(4401, 'Wrong sign-in.');
      const link = this.linked?.list().find((l) => l.publicName.toLowerCase() === hello.to);
      if (!link || typeof hello.ticket !== 'string' || !TICKET_PATTERN.test(hello.ticket)) return app.close(CLOSE_REFUSED, 'That computer is not linked with this one.');
      const far = this.linked!.openSocket(link.id, LINK_BROWSER_PATH);
      if (!far) return app.close(CLOSE_REFUSED, 'That computer is not linked with this one.');
      this.carried.set(app, link.id);
      app.pause();
      far.once('open', () => {
        far.send(JSON.stringify({ type: 'ticket', ticket: hello.ticket }));
        app.resume();
      });
      carry(app, far);
      carry(far, app);
      far.on('error', () => app.terminate());
      app.once('close', () => this.carried.delete(app));
    });
  }

  /**
   * The browser in a linked computer's tab ends with what allowed it (issue #937): here the link the app's connection
   * goes over, there the link, the device, its log-on or its page.
   */
  private checkBrowsers(): void {
    const links = new Set((this.linked?.list() ?? []).map((l) => l.id));
    for (const [app, link] of this.carried) if (!links.has(link)) app.close(CLOSE_REFUSED, 'That computer is no longer linked with this one.');
    this.opts.linkedBrowser?.check();
  }

  /** Why a framed page's app may not have this computer's browser now, or null (issue #937); asked at each stream too. */
  browserProblem(page: FramedPage, linkId: string): string | null {
    const device = this.devices.get(page.device);
    if (!device || device.kind !== 'computer' || !device.partitioned) return 'This tab is no longer paired.';
    if (!this.linked?.list().some((l) => l.id === linkId)) return 'The computers are no longer linked.';
    if (!this.passkeys || this.passkeys.unlockedUntil(device.id) === null) return 'This tab is logged off.';
    return this.pageKeys.get(page.page as WebSocket)?.device === device.id ? null : PAGE_GONE;
  }

  /** Ledung's own addresses, which the browser never opens (issue #749). */
  private ownAddresses(): OwnAddresses {
    return { port: this.opts.port, lanNames: this.opts.lanNames ?? [], publicName: this.publicName ?? null };
  }

  /** The linked computers' pages, which may copy in their tabs in the app (issue #872); one only in the config may not. */
  private linkedPages(): string[] {
    return (this.linked?.list() ?? []).map((l) => `https://${l.publicName.toLowerCase()}`);
  }

  /** Listens on 127.0.0.1, and on the local network address if Ledung is opened to it. */
  async listen(): Promise<void> {
    // The same addresses main.ts claims before the start (#503).
    for (const address of listenAddresses(this.opts.lanBind)) {
      const server = this.createServer();
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(this.opts.port, address, () => {
          server.off('error', reject);
          resolve();
        });
      });
      this.servers.push(server);
    }
    // So Settings can say at once that no certificate is there, before a phone tries.
    this.loadCertificate();
    // Tells the linked computers this one's port (issue #273), as it may have changed since they linked.
    this.linked?.helloAll();
    this.waitingPoll = setInterval(() => this.exchangeWaiting(), this.opts.waitingPollMs ?? WAITING_POLL_MS);
    this.waitingPoll.unref();
    // A pairing card kept from before the start still goes when its code expires (issue #412).
    this.schedulePairingExpiry(this.storedLinkPairings());
    this.exchangeWaiting();
  }

  /**
   * A connection for the relay tunnel (issue #160): one end goes to the server in this process, marked so the
   * guard treats it as coming through the public name whatever Host it claims (Martin, 13:31, question #219);
   * the tunnel carries the other end. Never a TCP connection to 127.0.0.1, which would look local.
   *
   * Its first byte says which server it goes to (issue #201, docs/steps/relay-e2e.md 3a): a TLS handshake to the
   * TLS server, which ends the encryption here with the certificate in remoteDir(); anything else to the plain one,
   * from a relay that still ends TLS itself, unless tunnelTls.required closes it.
   *
   * `sender`: tells the relay which linked computer the stream comes from, once a request on it carries a linked key
   * (issue #176), so a capped owner's computer is held to the throttle.
   */
  tunnelConnection(sender?: (host: string) => void): Duplex {
    const plain = this.servers[0];
    if (!plain) throw new Error('Ledung is not listening yet.');
    const [ours, theirs] = duplexPair();
    // What http and ws ask of a socket that a stream in memory doesn't have.
    Object.assign(ours, { setTimeout: () => ours, setNoDelay: () => ours, setKeepAlive: () => ours });
    ours.on('error', () => {});
    // One end gone, for whatever reason: so is the other.
    ours.once('close', () => theirs.destroy());
    theirs.once('close', () => ours.destroy());
    this.guard.markTunnel(ours);
    if (sender) this.tunnelSenders.set(ours, sender);
    if (!this.certificate) {
      plain.emit('connection', ours);
      return theirs;
    }
    // The peek: the stream waits for its first chunk (for TLS, the whole ClientHello), puts it back, and only then
    // goes to a server (spike #199, 4).
    const silent = setTimeout(() => ours.destroy(), this.limit('peekMs'));
    ours.once('close', () => clearTimeout(silent));
    let head: Buffer | null = null;
    const onData = (chunk: Buffer) => {
      head = head ? Buffer.concat([head, chunk]) : chunk;
      // The CA's TLS-ALPN-01 check is told apart by the ALPN in its ClientHello (issue #202, relay-e2e.md 3a).
      const hello = head[0] === TLS_HANDSHAKE ? readClientHello(head) : null;
      if (hello?.state === 'more') return;
      ours.off('data', onData);
      clearTimeout(silent);
      ours.pause();
      ours.unshift(head);
      if (hello?.state === 'hello' && hello.alpn.includes(ACME_TLS)) this.toChallenge(ours, hello.sni);
      // One the parser refuses goes on as before, and Node's own TLS decides (issue #201).
      // The TLS server makes its own socket for the stream and names no way back to it: the sender rides along in the
      // async context the TLS socket is made in, and its secureConnection takes it from there (issue #176).
      else if (hello) tunnelSender.run(sender, () => this.toTls(ours));
      else if (this.tunnelTls?.required) {
        this.setTlsProblem('A plain connection came through the relay and was closed: "tls" is "required", so the relay must pass encrypted connections through instead of ending TLS itself.');
        ours.destroy();
      } else plain.emit('connection', ours);
      // Paused for the handover: a listener added now doesn't start the flow again by itself.
      if (!ours.destroyed) ours.resume();
    };
    ours.on('data', onData);
    return theirs;
  }

  /**
   * A TLS-ALPN-01 check (RFC 8737): answered with the challenge certificate while an order for the public name is
   * open, closed otherwise; never the real certificate or the page. Every check connection gets it, for the whole
   * order: the CA checks from several at once (spike #199, 6).
   */
  private toChallenge(stream: Duplex, sni: string | null): void {
    if (!this.challengeServer || !this.challengeOpen || sni !== this.publicName) {
      stream.destroy();
      return;
    }
    this.challengeServer.emit('connection', stream);
  }

  /** The challenge certificate to answer acme-tls/1 with while an order is open (issue #202); null: none open. */
  setChallenge(pair: { key: Buffer; cert: Buffer } | null): void {
    this.challengeOpen = !!pair;
    if (!pair) return;
    if (this.challengeServer) {
      this.challengeServer.setSecureContext(pair);
      return;
    }
    const server = tls.createServer({ ...pair, ALPNProtocols: [ACME_TLS], handshakeTimeout: this.limit('handshakeMs') });
    // The handshake is the answer; nothing is read or sent after it.
    server.on('secureConnection', (socket) => socket.end());
    server.on('tlsClientError', (_e, socket) => socket.destroy());
    this.challengeServer = server;
  }

  /** The ACME certificate's state changed (issue #202): kept with the tunnel's and sent to open pages. */
  setCertificate(status: CertificateStatus): void {
    this.certificateStatus = status;
    if (this.remote) this.setRemote(this.remote);
  }

  /** A tunnel stream that starts a TLS handshake: to the TLS server, or closed while there is no certificate. */
  private toTls(stream: Duplex): void {
    this.loadCertificate();
    if (!this.tlsServer || !this.tlsUsable) {
      stream.destroy();
      return;
    }
    this.tlsServer.emit('connection', stream);
  }

  /** Reads tls.key and tls.crt again if they changed; a new certificate is used from the next connection on. */
  loadCertificate(): void {
    const found = this.certificate?.check();
    if (!found || found.state === 'unchanged') return;
    if (found.state === 'missing') {
      this.tlsUsable = false;
      this.setTlsProblem(found.problem);
      return;
    }
    // An unusable new pair (half written, or for another name) keeps the last good one in use.
    if (found.state === 'invalid') {
      this.setTlsProblem(found.problem);
      return;
    }
    const context = { key: found.files.key, cert: found.files.cert };
    if (this.tlsServer) {
      // Only key and certificate: ALPN stays as the server was made (spike #199, finding on setSecureContext).
      this.tlsServer.setSecureContext(context);
    } else {
      // HTTP/1.1 only over the tunnel, as before (relay-e2e.md 3a).
      const server = tls.createServer({ ...context, ALPNProtocols: ['http/1.1'], handshakeTimeout: this.limit('handshakeMs') });
      server.on('secureConnection', (socket) => {
        // Behind TLS, req.socket is the TLSSocket and not the marked stream under it: mark it too, before any
        // request on it is read (review finding 4a of PR #198, proven by spike #199).
        this.guard.markTunnel(socket);
        const sender = tunnelSender.getStore();
        if (sender) this.tunnelSenders.set(socket, sender);
        // To the listening plain server, whose request-head and request limits only a listening server keeps
        // (review 201, finding 1: a server that never listens let a dribbled head hold a stream forever).
        const plain = this.servers[0];
        if (plain) plain.emit('connection', socket);
        else socket.destroy();
      });
      // A failed or timed-out handshake: a tls.Server only reports it and leaves the stream open, unlike an
      // https.Server (review 201, round 2), so it is closed here.
      server.on('tlsClientError', (_e, socket) => socket.destroy());
      this.tlsServer = server;
    }
    this.tlsUsable = true;
    this.setTlsProblem(null);
  }

  private limit(name: keyof typeof TUNNEL_LIMITS): number {
    return this.opts.limits?.[name] ?? TUNNEL_LIMITS[name];
  }

  private setTlsProblem(problem: string | null): void {
    if (problem === this.tlsProblem) return;
    this.tlsProblem = problem;
    if (problem) console.log(`Remote: ${problem}`);
    if (this.remote) this.setRemote(this.remote);
  }

  close(): Promise<void> {
    this.closed = true;
    if (this.waitingPoll) clearInterval(this.waitingPoll);
    if (this.waitingPush) clearTimeout(this.waitingPush);
    if (this.pairingExpiry) clearTimeout(this.pairingExpiry);
    for (const ws of this.clients) ws.close(1001, 'Ledung is shutting down.');
    // The desktop app keeps its connection and never closes it itself, and an open upgraded socket keeps server.close()
    // from finishing, so Stop and Restart Ledung would hang (#749 review, finding 1). terminate(): no wait on the app.
    for (const ws of this.desktopWss.clients) ws.terminate();
    this.opts.linkedBrowser?.close();
    return Promise.all(this.servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve())))).then(() => {});
  }

  broadcast(event: ServerEvent): void {
    this.push?.notice(event);
    if (event.type === 'question' || event.type === 'permission') this.waitingChanged();
    const data = JSON.stringify(event);
    // A session's messages go only to the pages that show it (issue #231); everything else to every page.
    const only = event.type === 'message' ? event.message.sessionId : null;
    for (const ws of this.clients) {
      if (ws.readyState !== ws.OPEN) continue;
      if (only !== null && !this.watches(ws, only)) continue;
      ws.send(data);
    }
  }

  /**
   * Whether a connection gets this session's messages: the session it last watched, or every session while it has not
   * said, as a page loaded from an earlier release never does (issue #231): it keeps working until it reloads.
   */
  private watches(ws: WebSocket, sessionId: string): boolean {
    const watched = this.watching.get(ws);
    return watched === undefined || watched === sessionId;
  }

  /**
   * The relay admin's Approve cards changed (issue #237): to every open page, as in hello, so the count and the list agree
   * through the public name too (issue #412). Approve itself stays on this computer's own screen.
   */
  sendNewComputers(computers: NewComputerInfo[]): void {
    this.waitingChanged();
    this.sendToPages({ type: 'newComputers', computers });
  }

  /** To every open page, without the push notice broadcast gives: these cards are no news to a phone (issue #412). */
  private sendToPages(event: ServerEvent): void {
    const data = JSON.stringify(event);
    for (const ws of this.clients) if (ws.readyState === ws.OPEN) ws.send(data);
  }

  /** The tunnel's state changed: kept for the next hello and sent to open pages (issue #160). */
  setRemote(remote: RemoteStatus): void {
    const { tls: _, certificate: __, ...tunnel } = remote;
    this.remote = {
      ...tunnel,
      ...(this.tlsProblem ? { tls: this.tlsProblem } : {}),
      ...(this.certificateStatus ? { certificate: this.certificateStatus } : {}),
    };
    this.broadcast({ type: 'remote', remote: this.remote });
  }

  private onClient(ws: WebSocket, device: string | null, browser: string | null, viaPublic: boolean, here: boolean): void {
    this.clients.add(ws);
    const key = crypto.randomBytes(32).toString('hex');
    this.pageKeys.set(ws, { key, device, browser });
    const gone = () => {
      this.clients.delete(ws);
      this.pageKeys.delete(ws);
      this.watching.delete(ws);
      this.opts.linkedBrowser?.check();
    };
    ws.on('close', gone);
    ws.on('error', gone);
    // The page sends one thing over this connection, which session it shows (issue #231); everything it does goes
    // through the API. The answer goes in order on this connection: messages stored after it reach the page here, and
    // the page reads those before it from the API, so nothing falls between.
    ws.on('message', (data, binary) => {
      const watch = binary ? null : parseWatch(String(data));
      if (!watch) return ws.close(1008, 'Use the API.');
      if (watch.sessionId !== this.watching.get(ws)) this.opts.chosenBrowser?.opened(ws, here);
      this.watching.set(ws, watch.sessionId);
      ws.send(JSON.stringify({ type: 'watching', sessionId: watch.sessionId } satisfies ServerEvent));
    });
    // The key only ever goes out here, never in GET state.
    ws.send(JSON.stringify({ ...this.hello(viaPublic, here), pageKey: key }));
  }

  private sourceCache: SourceOffer | null = null;

  /** Read once: the release and its package.json don't change while Ledung runs. */
  private source(): SourceOffer {
    this.sourceCache ??= sourceOffer({
      repository: readRepository(appDir()),
      packaged: PACKAGED,
      version: runningVersion(),
      release: PACKAGED ? null : readRunningRelease(appDir()),
      build: path.basename(appDir()),
    });
    return this.sourceCache;
  }

  /**
   * viaPublic: the page came through the public name, so it draws the remote frame (issue #232). here: the page is on
   * this computer's own screen, not another computer's on the network, so it may offer the desktop app (#409).
   */
  private hello(viaPublic: boolean, here: boolean): ServerEvent {
    const { manager, store } = this.opts;
    const permissions = store.pendingPermissions();
    const questions = manager.questions();
    const orders = manager.orders.list();
    // Not every session ever (issue #229): the archived ones come when the person opens an Archived list. Those the
    // prompts, questions and orders below name are kept, so their cards still show who.
    const named = [
      ...permissions.map((p) => p.sessionId),
      ...questions.flatMap((q) => [q.sessionId, q.addressedTo, q.answeredBy ?? '']),
      ...orders.flatMap((o) => [o.sessionId, o.managerId]),
    ];
    const { sessions, olderArchived } = helloSessions(manager.sessions(), named, Date.now());
    return {
      type: 'hello',
      // A release is named by its folder; the npm package's folder never changes, so by its version (#105).
      build: runningBuild(),
      canRestart: !!this.opts.onRestart,
      source: this.source(),
      userName: manager.userName,
      sessions,
      olderArchived,
      permissions,
      questions,
      projects: manager.projects(),
      limits: store.latestLimits(),
      usageStops: manager.usageStopStates(),
      codex: manager.codexStatus(),
      macros: manager.macros(),
      away: manager.away.current(),
      orders,
      profiles: manager.profileNames(),
      board: manager.boardStatus(),
      github: manager.githubBudget(),
      config: manager.configStatus(),
      heldFolders: heldFolders(),
      lockdownB: levelProblem({ ...NO_LOCKDOWN, level: 'B' }),
      bangShell: manager.bangShellName(),
      remote: this.remote,
      chats: manager.chats(),
      helper: manager.helperInfo(),
      computers: this.computers(),
      throughPublicName: viaPublic,
      // Every card Waiting for you counts, through the public name too, so the count and the list agree (issue #412,
      // Martin, question #588). Approve stays on this computer's own screen (#237); the page says so.
      newComputers: this.opts.relayAdmin?.newComputers() ?? [],
      linkPairings: this.linkPairings(),
      // After Update Ledung the app's page learns here that the app still runs the old code (#408); a stamp read. Not
      // through the public name: the app is on this computer, and the browser-fallback line can name its folders
      // (self-check finding 7).
      desktopApp: viaPublic ? undefined : this.opts.desktopApp?.() ?? undefined,
      // "Open in the Ledung app" only on this computer's own screen (#409): never through the public name or the network.
      desktopAppHere: here && this.opts.canOpenDesktopApp?.() === true ? true : undefined,
      // "Open a terminal for me" (#550) only on this computer's own screen, as its route requires.
      onThisComputer: here ? true : undefined,
    };
  }

  /** The config's computers with the names and colours changed in the page (issue #240). */
  private computers(): ComputerInfo[] {
    const linked = new Set((this.linked?.list() ?? []).map((l) => l.publicName));
    const ids = new Map((this.linked?.list() ?? []).map((l) => [l.publicName, l.id]));
    const trustsUs = new Set((this.linked?.list() ?? []).filter((l) => l.trustsUs).map((l) => l.publicName));
    // Its Ledung said nothing of the browser in its tab (issue #937), so it is from before that.
    const older = new Set((this.linked?.list() ?? []).filter((l) => this.opts.linkedBrowser && l.browser === false).map((l) => l.publicName));
    return withEdits(this.computerTabs(), readComputerEdits(this.opts.store.getMeta(COMPUTER_EDITS_KEY))).map((c) => {
      if (!linked.has(c.id)) return c;
      const noBrowser = older.has(c.id) ? { noBrowser: true } : {};
      const waiting = this.waitingThere.get(ids.get(c.id)!);
      return { ...c, linked: true, ...(waiting !== undefined ? { waiting } : {}), ...(trustsUs.has(c.id) ? { trustsUs: true } : {}), ...noBrowser };
    });
  }

  /** The tabs before the page's edits: the config's, and with links the linked computers after them (issue #273). */
  private computerTabs(): ComputerInfo[] {
    const known = this.knownComputers();
    if (known.length === (this.opts.computerSettings ?? []).length) return this.opts.computers ?? [];
    // This computer keeps the name its tab had without links.
    return computerList(known, this.publicName ?? undefined, this.opts.computers?.find((c) => c.here)?.name ?? os.hostname());
  }

  /** One computer's name or colour from Settings → Computers, kept across restarts and sent to every open page. */
  private editComputer(body: Record<string, unknown>): ComputerInfo[] {
    const { store } = this.opts;
    let edits;
    try {
      edits = editComputer(readComputerEdits(store.getMeta(COMPUTER_EDITS_KEY)), this.computerTabs(), body);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    store.setMeta(COMPUTER_EDITS_KEY, JSON.stringify(edits));
    const computers = this.computers();
    this.broadcast({ type: 'computers', computers });
    return computers;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = requestUrl(req);
    if (!url) throw new HttpError(400, 'Bad request path.');
    if (!this.guard.hostAllowed(req)) throw new HttpError(403, 'Unknown host.');

    const remote = this.guard.isPublic(req);
    if (remote) {
      this.publicResponses.add(res);
      // A computer device's cookie is renewed daily, so a copy stops working within a day (question 5 on #245).
      const device = this.guard.deviceOf(req);
      // The last pairing's cookie came back: it reached its browser (issue #466).
      if (device) this.devices.pairingSeen(device.id);
      const renewed = device ? this.devices.renewCookie(device) : null;
      if (device && renewed) {
        res.setHeader('Set-Cookie', deviceCookieHeader(renewed, device.partitioned));
        // Its old cookie came back with the new one still unused: the answer that carried it looks lost (issue #468).
        const framed = device.partitioned ? ' (paired in a frame)' : '';
        console.log(device.renewalWaiting
          ? `Devices: sent "${device.name}"${framed} its renewed cookie again: the answer that carried it looks lost.`
          : `Devices: renewed the cookie of "${device.name}"${framed}.`);
      } else if (!device && req.method === 'GET' && req.headers['sec-fetch-dest'] === 'iframe') this.noteFrameUnpaired(req);
    } else {
      // A browser's cookie is renewed daily like a computer's, so a copy of it stops working within a day, and a copy
      // used after that removes the browser (Project-Ledung#482, design #477 section 3).
      const browser = this.guard.browserOf(req);
      if (browser) {
        const renewed = this.devices.renewCookie(browser);
        if (renewed) {
          res.setHeader('Set-Cookie', browserCookieHeader(renewed));
          console.log(browser.renewalWaiting
            ? `Browsers: sent "${browser.name}" its renewed cookie again: the answer that carried it looks lost.`
            : `Browsers: renewed the cookie of "${browser.name}".`);
        }
        // Moved from #476's sign-ins with no name: named from what it is the first time it is used.
        if (browser.name === LEGACY_BROWSER_NAME && req.headers['user-agent']) this.devices.rename(browser.id, browserName(req.headers['user-agent']));
      }
    }

    // Pairing a device is the one way in through the public name (docs/steps/relay.md step 4).
    // /p/<code> is the short link the QR code carries, in capitals (#194); /pair?code= still shows the same form.
    const short = /^\/p\/([0-9a-z]+)$/i.exec(url.pathname);
    if (url.pathname === '/pair' || short) {
      if (!remote) throw new HttpError(404, 'Not found.');
      if (short && req.method !== 'GET') throw new HttpError(405, 'Method not allowed.');
      // The code, or the whole link pasted into the not-paired page's field: its last part.
      const given = short ? short[1]! : url.searchParams.get('code')?.trim().split('/').pop() ?? null;
      await this.pair(req, given, res, short ? null : url.searchParams.get('done'));
      return;
    }

    // The enrol page's calls (issue #241, POST passkey-enrol-link): no cookie, the one-time code is the proof. Only
    // through the public name, and only from its own page at the top level (the Origin check; a frame elsewhere sends
    // its own origin, which is refused).
    if (url.pathname === '/enrol/options' || url.pathname === '/enrol/finish') {
      if (!remote || !this.passkeys) throw new HttpError(404, 'Not found.');
      if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
      if (!this.guard.originAllowed(req)) throw new HttpError(403, 'Requests must come from Ledung\'s own page.');
      const passkeys = this.passkeys;
      const body = await readJson(req);
      const finish = url.pathname === '/enrol/finish';
      const device = passkeys.enrolDevice(body.code, finish);
      if (!device) throw new HttpError(403, ENROL_LINK_GONE);
      const result = finish
        ? await passkeyCall(async () => {
          await passkeys.register(device, body.response);
          return { name: device.name };
        })
        : await passkeyCall(() => passkeys.registrationOptions(device));
      await this.json(res, 200, result);
      return;
    }

    // The sign page's calls (#463, POST passkey-challenge with browser): as the enrol page's, no cookie, the one-time
    // code is the proof, through the public name only and from its own page at the top level only. The browser signs
    // one waiting request for the device that made the link; that device picks the answer up (passkey-sign-answer).
    if (url.pathname === '/sign/options' || url.pathname === '/sign/finish') {
      if (!remote || !this.passkeys) throw new HttpError(404, 'Not found.');
      if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
      if (!this.guard.originAllowed(req)) throw new HttpError(403, 'Requests must come from Ledung\'s own page.');
      const passkeys = this.passkeys;
      const body = await readJson(req);
      const result = url.pathname === '/sign/finish'
        ? await passkeyCall(async () => passkeys.signFinish(body.code, body.response))
        : await passkeyCall(() => passkeys.signOptions(body.code));
      await this.json(res, 200, result);
      return;
    }

    if (url.pathname === '/login') {
      // The install token never signs in through the public name: a leaked link stays useless from outside.
      if (remote) throw new HttpError(403, 'Sign-in links work only on the computer Ledung runs on. Pair this device from Settings there.');
      if (!this.guard.tokenMatches(url.searchParams.get('token'))) throw new HttpError(403, 'This sign-in link is not valid.');
      // The launcher opens this link at every start: a browser already signed in keeps its row instead of adding one.
      const cookie = this.guard.browserOf(req) ? null : this.addBrowser(req);
      res.writeHead(302, { ...this.headersFor(res), ...(cookie ? { 'Set-Cookie': cookie } : {}), Location: '/' });
      res.end();
      return;
    }

    // The launchers' open-or-start check (issue #415): proof that this Ledung holds the data folder's token, so the
    // launcher sends the token only to it (src/platform/running.ts). No cookie; only from this computer, never
    // through the public name or the local network.
    if (url.pathname === '/running') {
      if (remote || !fromThisComputer(req)) throw new HttpError(404, 'Not found.');
      if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed.');
      const nonce = url.searchParams.get('nonce') ?? '';
      if (!NONCE.test(nonce)) throw new HttpError(400, 'A nonce of 32 hex characters is needed.');
      await this.json(res, 200, { proof: this.guard.runningProof(nonce) });
      return;
    }

    if (url.pathname.startsWith('/link/')) {
      await this.linkRoute(req, res, url, remote);
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      if (!this.guard.mayUse(req)) throw new HttpError(401, remote ? NOT_PAIRED : 'Not signed in. Open Ledung through the link it prints when it starts.');
      if (req.method !== 'GET' && !this.guard.originAllowed(req)) throw new HttpError(403, 'Requests must come from Ledung\'s own page.');
      const read = req.method === 'GET' ? apiRoute('GET', url.pathname) : null;
      if (read && !PLAIN_READS.has(read) && !this.guard.fromOwnPage(req, SITE_ONLY_READS.has(read))) {
        throw new HttpError(403, 'Requests must come from Ledung\'s own page.');
      }
      if (remote && req.method !== 'GET') await this.requireUnlocked(req, url);
      // An image is the one API answer that isn't JSON; errors still are.
      const image = req.method === 'GET' ? /^\/api\/sessions\/([^/]+)\/image$/.exec(url.pathname) : null;
      // A board attachment's image (board attachments): from the board cache, never a project folder.
      const boardImage = req.method === 'GET' && url.pathname === '/api/board-attachment';
      // An image the person sent with a message (issue #128): from the data folder, by Ledung's own name for it.
      const sentImage = req.method === 'GET' ? /^\/api\/sessions\/([^/]+)\/sent-images\/([^/]+)$/.exec(url.pathname) : null;
      if (image || boardImage || sentImage) {
        const found = image
          ? await this.opts.manager.readImage(decodeURIComponent(image[1]!), url.searchParams.get('path') ?? '', paneFolder(url))
          : sentImage ? this.opts.manager.readChatImage(decodeURIComponent(sentImage[1]!), decodeURIComponent(sentImage[2]!))
          : this.opts.manager.readBoardImage(url.searchParams.get('file') ?? '');
        res.writeHead(200, { ...this.headersFor(res), 'Content-Type': found.type, 'Content-Length': found.bytes.length });
        res.end(found.bytes);
        return;
      }
      // A 3D model's bytes for the page's own viewer (issue #545): never a type a browser would show or run.
      const model = req.method === 'GET' ? /^\/api\/sessions\/([^/]+)\/model3d$/.exec(url.pathname) : null;
      if (model) {
        const { bytes } = await this.opts.manager.readModel(decodeURIComponent(model[1]!), url.searchParams.get('path') ?? '', paneFolder(url));
        res.writeHead(200, { ...this.headersFor(res), 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length });
        res.end(bytes);
        return;
      }
      // A PDF's bytes for the page's own viewer (issue #913), from the session's folder or a question's evidence (only a
      // file the question lists as one): as a model's, never a type the browser would open in a viewer of its own.
      const pdf = req.method === 'GET' ? /^\/api\/sessions\/([^/]+)\/pdf$/.exec(url.pathname) : null;
      const evidencePdf = req.method === 'GET' ? /^\/api\/questions\/(\d+)\/evidence\/(\d+)\/pdf$/.exec(url.pathname) : null;
      if (pdf || evidencePdf) {
        const { bytes } = pdf
          ? await this.opts.manager.readPdf(decodeURIComponent(pdf[1]!), url.searchParams.get('path') ?? '', paneFolder(url))
          : this.opts.manager.readEvidencePdf(Number(evidencePdf![1]), Number(evidencePdf![2]));
        res.writeHead(200, { ...this.headersFor(res), 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length });
        res.end(bytes);
        return;
      }
      // A video for the page's player (issue #520): the file viewer's rules, then streamed in parts from disk, never held;
      // ?download=1 sends it as a file, as a question's evidence does, for a player that failed (issue #734).
      const video = req.method === 'GET' ? /^\/api\/sessions\/([^/]+)\/video$/.exec(url.pathname) : null;
      if (video) {
        await this.serveMedia(req, res, this.opts.manager.openVideo(decodeURIComponent(video[1]!), url.searchParams.get('path') ?? '', paneFolder(url)), url.searchParams.get('download') === '1');
        return;
      }
      // An audio file for the page's player (issue #569), by the video's rules and streaming, and its download.
      const audio = req.method === 'GET' ? /^\/api\/sessions\/([^/]+)\/audio$/.exec(url.pathname) : null;
      if (audio) {
        await this.serveMedia(req, res, this.opts.manager.openAudio(decodeURIComponent(audio[1]!), url.searchParams.get('path') ?? '', paneFolder(url)), url.searchParams.get('download') === '1');
        return;
      }
      // A question's audio or video evidence (issue #576): only a file the question lists as one, opened again now, and
      // streamed as the side panel's players are; ?download=1 sends it as a file, for a browser that can't play it.
      const evidenceMedia = req.method === 'GET' ? /^\/api\/questions\/(\d+)\/evidence\/(\d+)\/media$/.exec(url.pathname) : null;
      if (evidenceMedia) {
        const media = this.opts.manager.openEvidenceMedia(Number(evidenceMedia[1]), Number(evidenceMedia[2]));
        await this.serveMedia(req, res, media, url.searchParams.get('download') === '1');
        return;
      }
      // An HTML page a session wrote (issue #683), from the file viewer or as a question's evidence: only ever into a
      // sandboxed frame, with headers of its own (pageHeaders). The evidence one is only a file the question lists as a page.
      const page = req.method === 'GET' ? /^\/api\/sessions\/([^/]+)\/page$/.exec(url.pathname) : null;
      const evidencePage = req.method === 'GET' ? /^\/api\/questions\/(\d+)\/evidence\/(\d+)\/page$/.exec(url.pathname) : null;
      if (page || evidencePage) {
        this.servePage(res, () => page
          ? this.opts.manager.readPage(decodeURIComponent(page[1]!), url.searchParams.get('path') ?? '', paneFolder(url))
          : this.opts.manager.readEvidencePage(Number(evidencePage![1]), Number(evidencePage![2])));
        return;
      }
      const result = await this.api(req.method ?? 'GET', url, req);
      await this.json(res, 200, result ?? { ok: true });
      return;
    }

    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed.');
    // A page load still carrying the cookie that was the install token gets a sign-in in its place (Project-Ledung#476).
    // Only a browser's page document, not each script or picture fetched with it, so one page load makes one sign-in.
    // A browser without Sec-Fetch-Dest still asks for HTML; a script that asks for none gets no sign-ins to pile up
    // past MAX_SIGN_INS (code review of PR #234, minor finding).
    const dest = req.headers['sec-fetch-dest'];
    const page = dest === undefined ? (req.headers.accept ?? '').includes('text/html') : dest === 'document';
    if (this.guard.oldTokenCookie(req) && page) {
      res.setHeader('Set-Cookie', this.addBrowser(req));
    }
    await this.serveStatic(url.pathname, req, res, this.guard.mayUse(req), remote);
  }

  /**
   * Another of the person's Ledungs (#245, docs/steps/manager-link.md). Only through the tunnel and over TLS that
   * ended here, so never locally and never from a relay that ends TLS itself; only POST with JSON. Linking checks its
   * one-time code; everything else needs a linked computer's key in Authorization, never a cookie, so a browser
   * can't send one by itself, and that key is good for nothing outside /link/.
   */
  private async linkRoute(req: IncomingMessage, res: ServerResponse, url: URL, remote: boolean): Promise<void> {
    const route = url.pathname;
    const linked = this.linked;
    // A GET only for a streamed file's bytes (issue #159); the key is still in Authorization, never a cookie.
    const method = route === '/link/file-get' ? 'GET' : 'POST';
    if (!remote || !(req.socket as tls.TLSSocket).encrypted || !linked || req.method !== method) throw new HttpError(404, 'Not found.');
    // Which linked computer this stream comes from, told to the relay before any body is read (issue #176): a capped
    // owner's computer is held to the throttle from then on, whatever its own Ledung does.
    const caller = linked.byKey(req.headers.authorization);
    if (caller) this.tunnelSenders.get(req.socket)?.(caller.publicName);
    const from = () => {
      const computer = linked.byKey(req.headers.authorization);
      if (!computer) throw new LinkError(401, 'Not a linked computer.');
      return computer;
    };
    if (route === '/link/file-get') {
      await this.linkFileGet(req, res, url, from);
      return;
    }
    if (route === '/link/file') {
      await this.json(res, 200, await this.linkFile(req, url, from));
      return;
    }
    // The header when there is one; the bytes read when the body comes chunked (review 254, Important 1).
    if (Number(req.headers['content-length'] ?? 0) > LINK_MAX_BODY) throw new HttpError(413, 'Request too large.');
    const body = await readJson(req, LINK_MAX_BODY);
    let answer: unknown;
    try {
      switch (route) {
        case '/link/pair':
          answer = await linked.pair(body);
          break;
        case '/link/confirm':
          answer = linked.confirm(req.headers.authorization, body);
          break;
        case '/link/hello':
          answer = { publicName: this.publicName, ...linked.hello(from().id, body) };
          break;
        case '/link/unlink': {
          const computer = from();
          this.untrust(computer.id);
          this.removeLinkDevices(computer.id);
          linked.dropped(computer.id);
          answer = { ok: true };
          break;
        }
        // That computer's own screen vouches for a challenge its frame here was given (issue #313, choice 3a): only
        // when this computer trusts it, and only for a computer device paired through this very link.
        case '/link/vouch': {
          const computer = from();
          this.linkRate(computer.id);
          if (!linked.trusted(computer.id)) throw new HttpError(403, 'This computer does not trust that one\'s screen.');
          if (!this.passkeys) throw new HttpError(403, 'Passkeys are not available.');
          try {
            this.passkeys.vouch(body.challenge, (device) => this.trustedLink(device) === computer.id);
          } catch (e) {
            if (e instanceof PasskeyError) throw new HttpError(403, e.message);
            throw e;
          }
          answer = { ok: true };
          break;
        }
        // That computer trusts this one's own screen, or stopped (issue #313): the key on its tab here.
        case '/link/trust':
          this.linkRate(from().id);
          linked.noteTrustsUs(from().id, body.trusts === true);
          answer = { ok: true };
          break;
        // The Waiting-for-you counts (issue #273): the caller's for its tab here, this one's back. A number only.
        case '/link/waiting': {
          const computer = from();
          this.linkRate(computer.id);
          this.noteWaiting(computer.id, body.count);
          answer = { count: this.waitingNow() };
          break;
        }
        // A new item there, for the phones subscribed here (issue #451, question #496 a): its kind and tag, checked,
        // never its text. Pushed with that computer's name and a link to its tab; never sent on.
        case '/link/push': {
          const computer = from();
          this.linkRate(computer.id);
          const item = linkedPushItem(body);
          if (!item) throw new HttpError(400, 'Send the kind and the item.');
          this.push?.fromLinked(item, { id: computer.publicName, name: this.computers().find((c) => c.id === computer.publicName)?.name ?? computer.name });
          answer = { ok: true, push: !!this.push };
          break;
        }
        // Pair through the link (issue #273): a pairing code for a browser on the linked computer's own screen.
        case '/link/device-pair':
          answer = this.linkDevicePair(from(), body);
          break;
        // Pair its tab by itself (issue #663, fix A): a route of its own, so an older Ledung answers 404 and changes
        // nothing, rather than taking it for a press of the button (self-check of #663, finding 1).
        case '/link/device-pair-auto': {
          const computer = from();
          answer = this.linkAutoPair(computer, typeof body.window === 'string' && WINDOW_KEY.test(body.window) ? body.window : null);
          break;
        }
        // A linked computer's managers (#245 step 2): trusted as this computer's own; the computer is the key's.
        case '/link/managers':
          this.linkRate(from().id);
          answer = { text: this.opts.manager.linkManagers() };
          break;
        // The person's usage key (issue #363), so linked computers label unnamed projects alike. Only to a linked computer.
        case '/link/usage-key':
          this.linkRate(from().id);
          answer = { key: this.opts.usagePublisher?.key() ?? null };
          break;
        case '/link/projects':
          this.linkRate(from().id);
          answer = { text: this.opts.manager.linkProjects() };
          break;
        case '/link/message': {
          const computer = from();
          this.linkRate(computer.id);
          const text = (key: string) => (typeof body[key] === 'string' ? body[key] as string : '');
          if (!text('fromId') || !text('toId') || !text('text')) throw new HttpError(400, 'Send fromId, toId and text.');
          // Streamed files to fetch while this computer's owner is past the relay's cap (issue #177): the message is
          // refused as #161 refuses a pushed file, so the sender keeps nothing on offer and nothing is pulled here.
          const capped = Array.isArray(body.streams) && body.streams.length > 0 ? this.relayCap(false) : null;
          if (capped) throw new HttpError(429, capped);
          answer = { text: this.opts.manager.linkMessage({ id: computer.id, name: computer.name }, {
            fromId: text('fromId'), fromTitle: text('fromTitle'), fromProject: text('fromProject'), fromLocked: body.fromLocked === true, ...(body.fromChat === true ? { fromChat: true } : {}), toId: text('toId'), text: text('text'),
            ...(body.files !== undefined ? { files: body.files as string[] } : {}),
            // Checked where they are claimed (LinkedFiles.expect), all or none.
            ...(body.streams !== undefined ? { streams: body.streams as StreamOffer[] } : {}),
          }) };
          break;
        }
        default:
          throw new HttpError(404, 'Not found.');
      }
    } catch (e) {
      if (e instanceof LinkError) throw new HttpError(e.status, e.message);
      if (e instanceof ManagementError) throw new HttpError(400, e.message);
      throw e;
    }
    await this.json(res, 200, answer);
  }

  /**
   * A frame on another computer's page opened this page and no device let it in (issue #286, a frame's pairing lost
   * overnight): whether the browser sent no device cookie or one that is no live device's tells a browser that
   * dropped it from one Ledung no longer knows. Each of the three at most once every 10 minutes, with a count of those
   * held back, so anyone filling one window can't hide the others or make the line go missing (review 288, Minor 1);
   * never the cookie itself.
   */
  private readonly frameUnpaired = new Map<string, { at: number; held: number }>();
  private noteFrameUnpaired(req: IncomingMessage): void {
    const now = this.opts.now?.() ?? Date.now();
    const cookies = readCookies(req, DEVICE_COOKIE);
    const what = !cookies.length ? 'no device cookie'
      : cookies.some((c) => this.devices.cookieState(c) === 'removed') ? 'the cookie of a removed device' : 'a device cookie this Ledung does not know';
    const last = this.frameUnpaired.get(what);
    if (last && now - last.at < 10 * 60_000) {
      last.held++;
      return;
    }
    this.frameUnpaired.set(what, { at: now, held: 0 });
    const more = last?.held ? ` (and ${last.held} more like it since the last such line)` : '';
    console.log(`Devices: a frame on another computer's page opened this page with ${what}, so it shows as not paired${more}.`);
  }

  /**
   * /link/file (issue #158): one file a manager there sends a manager here, as raw bytes, before the message that names
   * it. The key first, then the rate, then the body with its own limit: the header when there is one, the bytes as they
   * are read otherwise. What the bytes are (kind, size, SHA-256) is in the query and checked against them.
   */
  private async linkFile(req: IncomingMessage, url: URL, from: () => { id: string; publicName: string }): Promise<{ id: string }> {
    let computer: { id: string; publicName: string };
    try {
      computer = from();
    } catch (e) {
      throw e instanceof LinkError ? new HttpError(e.status, e.message) : e;
    }
    this.linkRate(computer.id);
    // This computer's owner is past the relay's monthly cap (issue #161): no file comes in, messages still do.
    const capped = this.relayCap(false);
    if (capped) throw new HttpError(429, capped);
    // The sending computer's owner is past it (issue #176): the relay told this Ledung, on the admin's own computers.
    const senders = this.remote?.cappedSenders;
    if (senders?.hosts.includes(computer.publicName)) throw new HttpError(429, relayCapSenderSentence(senders.resetsOn));
    if (!(req.headers['content-type'] ?? '').startsWith('application/octet-stream')) throw new HttpError(415, 'Send the file\'s bytes.');
    if (Number(req.headers['content-length'] ?? 0) > LINK_FILE_MAX_BODY) throw new HttpError(413, 'Request too large.');
    const bytes = await readBody(req, LINK_FILE_MAX_BODY);
    try {
      return this.opts.manager.linkFile(computer.id, url.searchParams, bytes);
    } catch (e) {
      if (e instanceof LinkedFileError) throw new HttpError(e.status, e.message);
      throw e;
    }
  }

  /**
   * /link/file-get (issue #159): a streamed file's bytes, which a message from here named, to the linked computer it
   * went to, for the manager it named; from where a cut-off fetch stopped when asked ("Range: bytes=N-"). The key,
   * then the rate, then the snapshot's own checks. Streamed from disk with back-pressure, never held here; the bytes
   * that went are counted as sent while they go.
   */
  private async linkFileGet(req: IncomingMessage, res: ServerResponse, url: URL, from: () => { id: string }): Promise<void> {
    let computer: { id: string };
    let snap: { file: string; size: number; id: string };
    try {
      computer = from();
      this.linkRate(computer.id);
      // This computer's owner is past the relay's monthly cap (issue #177, as #161 for /link/file): nothing is served.
      // 403, not 429: the other computer's fetch takes a 4xx but 429 as for good, and a monthly cap does not lift in the
      // minute its tries take, so it ends now with the sentence instead of keeping a part that long.
      const capped = this.relayCap(true);
      if (capped) throw new HttpError(403, capped);
      snap = this.opts.manager.linkFileGet(computer.id, url.searchParams);
    } catch (e) {
      if (e instanceof LinkError || e instanceof LinkedFileError) throw new HttpError(e.status, e.message);
      throw e;
    }
    const range = req.headers.range;
    let start = 0;
    if (range !== undefined) {
      const m = /^bytes=(\d+)-$/.exec(range);
      if (!m) throw new HttpError(416, 'Only "bytes=<from>-" is understood.');
      start = Number(m[1]);
      if (!Number.isSafeInteger(start) || start >= snap.size) throw new HttpError(416, `The file has ${snap.size} bytes.`);
    }
    const partial = start > 0;
    res.writeHead(partial ? 206 : 200, {
      'Content-Type': 'application/octet-stream', 'Content-Length': String(snap.size - start), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
      ...(partial ? { 'Content-Range': `bytes ${start}-${snap.size - 1}/${snap.size}` } : {}),
    });
    if (snap.size === 0) {
      res.end();
      this.opts.manager.linkFileSent(computer.id, snap.id, 0, true);
      return;
    }
    // Counted as it goes, a mebibyte at a time, so a Ledung that stops mid-stream has counted what it sent.
    let sent = 0;
    let counted = 0;
    const stream = fs.createReadStream(snap.file, { start, highWaterMark: 64 * 1024 });
    // Added in the same tick as the pipe below, so no chunk goes by before the pipe has it.
    stream.on('data', (chunk) => {
      sent += chunk.length;
      if (sent - counted >= LINK_COUNT_EVERY) {
        this.opts.manager.linkFileSent(computer.id, snap.id, sent - counted, false);
        counted = sent;
        // Capped while it goes (issue #177): stopped here, a mebibyte at most past the relay's word; the other
        // computer's fetch ends cut off and does not keep the part.
        const capped = this.relayCap(true);
        if (capped) stream.destroy(new Error(capped));
      }
    });
    try {
      await pipeline(stream, res);
    } catch (e) {
      console.log(`Linked computers: a streamed file to ${computer.id} stopped after ${start + sent} of ${snap.size} bytes (${(e as Error).message}).`);
    } finally {
      this.opts.manager.linkFileSent(computer.id, snap.id, sent - counted, start + sent === snap.size);
    }
  }

  /** The sentence a file transfer is refused with while the relay says this computer's owner is past their cap (#161); null: not capped. */
  private relayCap(sending: boolean): string | null {
    const cap = this.remote?.relayCap;
    return cap ? relayCapSentence(cap.resetsOn, sending) : null;
  }

  /** The linked computers for Settings, each with the bytes of files sent and received (issue #158), counted only. */
  private linksWithBytes() {
    return (this.linked?.list() ?? []).map((l) => ({ ...l, files: this.opts.manager.linkBytes(l.id) }));
  }

  /**
   * Trust in a linked computer's screen ends (issue #313): its frames here, logged on by its vouch, are logged off at
   * once, so the next change from them asks for the passkey (or only looks, with none).
   */
  private untrust(linkId: string): void {
    const link = this.linked?.list().find((l) => l.id === linkId);
    if (!link || typeof link.trustedAt !== 'number') return;
    for (const device of this.devices.pairedThrough(link.id, this.linked!.list())) this.passkeys?.lock(device.id);
    this.opts.linkedBrowser?.check();
  }

  /** Calls per linked computer in the last minute: past LINK_PER_MINUTE, 429 (manager-link.md, "Loops and floods"). */
  private readonly linkCalls = new Map<string, number[]>();
  private linkRate(id: string): void {
    const now = this.opts.now?.() ?? Date.now();
    const recent = (this.linkCalls.get(id) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= LINK_PER_MINUTE) throw new HttpError(429, `More than ${LINK_PER_MINUTE} calls in a minute from that computer; wait a little.`);
    recent.push(now);
    this.linkCalls.set(id, recent);
  }

  /**
   * /link/device-pair (issue #273): a one-time pairing code for a computer, made for the linked computer that asks,
   * at most one per computer every 10 minutes. The device it pairs is read-only until its passkey and log on, which
   * take Touch ID or Windows Hello checked here (#244). Shown in Waiting for you here, and on the device's row.
   */
  private linkDevicePair(computer: { id: string; name: string }, body: Record<string, unknown> = {}): { code: string; expiresAt: number } {
    // The key of the window whose frame it is (issue #663): pairing that window again removes the device it had.
    const window = typeof body.window === 'string' && WINDOW_KEY.test(body.window) ? body.window : null;
    const now = this.opts.now?.() ?? Date.now();
    // Kept in the database, so a restart of this Ledung doesn't start the count again (review 275, Minor 1).
    let times: Record<string, number> = {};
    try {
      times = JSON.parse(this.opts.store.getMeta(LINK_PAIR_TIMES_KEY) ?? '{}') as Record<string, number>;
    } catch { /* unreadable: as none */ }
    const last = Object.hasOwn(times, computer.id) && typeof times[computer.id] === 'number' ? times[computer.id]! : undefined;
    if (last !== undefined && now - last < LINK_PAIR_EVERY_MS) {
      throw new HttpError(429, `${computer.name} asked for a pairing code less than 10 minutes ago; try again at ${new Date(last + LINK_PAIR_EVERY_MS).toLocaleTimeString()}.`);
    }
    for (const [id, at] of Object.entries(times)) if (now - at >= LINK_PAIR_EVERY_MS) delete times[id];
    this.opts.store.setMeta(LINK_PAIR_TIMES_KEY, JSON.stringify({ ...times, [computer.id]: now }));
    const { code, expiresAt } = this.devices.newPairCode('computer', { link: computer.id, name: computer.name, window });
    console.log(`Linked computers: ${computer.name} asked for a pairing code for a browser through the link.`);
    this.setLinkPairings([{ id: crypto.randomUUID(), computer: computer.name, link: computer.id, at: now, expiresAt, device: null }, ...this.linkPairings()].slice(0, LINK_PAIRINGS_KEPT));
    return { code, expiresAt };
  }

  /**
   * A trusted linked computer's page pairs its frame of this computer again by itself (issue #663, fix A; Martin,
   * 2026-12-15, Ledung question #1213 on mack-benack: "a — All four: B, C, E and A"): only while this computer trusts
   * that one's own screen (#313), for one window's frame there, with no press and no card in Waiting for you. The
   * device is a computer paired through the link like the button's; it logs on with that screen's vouch.
   */
  private linkAutoPair(computer: { id: string; name: string }, window: string | null): { code: string; expiresAt: number } {
    if (!this.linked?.trusted(computer.id)) throw new HttpError(403, `This computer does not trust ${computer.name}'s screen, so its tab pairs only with the button.`);
    if (window === null) throw new HttpError(400, 'Send the window\'s key.');
    const now = this.opts.now?.() ?? Date.now();
    let times: Record<string, number[]> = {};
    try {
      times = JSON.parse(this.opts.store.getMeta(LINK_AUTO_PAIR_TIMES_KEY) ?? '{}') as Record<string, number[]>;
    } catch { /* unreadable: as none */ }
    const recent = (Object.hasOwn(times, computer.id) && Array.isArray(times[computer.id]) ? times[computer.id]! : [])
      .filter((t) => typeof t === 'number' && now - t < LINK_PAIR_EVERY_MS);
    if (recent.length >= LINK_AUTO_PAIRS) {
      throw new HttpError(429, `${computer.name} paired its tabs here ${LINK_AUTO_PAIRS} times in 10 minutes; try again at ${new Date(recent[0]! + LINK_PAIR_EVERY_MS).toLocaleTimeString()}, or pair with the button.`);
    }
    for (const [id, list] of Object.entries(times)) if (!Array.isArray(list) || list.every((t) => now - t >= LINK_PAIR_EVERY_MS)) delete times[id];
    this.opts.store.setMeta(LINK_AUTO_PAIR_TIMES_KEY, JSON.stringify({ ...times, [computer.id]: [...recent, now] }));
    console.log(`Linked computers: ${computer.name}, whose screen this computer trusts, asked to pair its tab here again by itself.`);
    return this.devices.newAutoCode({ link: computer.id, name: computer.name, window });
  }

  /**
   * A new item here, to every linked computer for the phones subscribed there (issue #451): one call each, the same
   * keyed link the counts go over; one that is offline misses it, as its phones can't open this computer's tab then.
   */
  private forwardPush(item: LinkedPushItem): void {
    const linked = this.linked;
    if (!linked) return;
    for (const link of linked.list()) {
      linked.callLinked(link.id, '/link/push', { ...item }).catch((e: Error) => console.log(`Push: could not pass a new item to ${link.name} for its phones (${e.message}).`));
    }
  }

  /** The linked computers' Waiting-for-you counts, by link id (issue #273); none: not known yet, or offline. */
  private readonly waitingThere = new Map<string, number>();
  private waitingPoll: NodeJS.Timeout | null = null;
  private waitingPush: NodeJS.Timeout | null = null;
  /**
   * Set by close: an exchange still on its way then changes nothing and starts no new one, as the database may be
   * closed by the time its answer comes (#463: it threw "database is not open" after a test's end).
   */
  private closed = false;
  /** The count last sent to the linked computers, so an unchanged one isn't sent again. */
  private waitingSent: number | null = null;

  /** What waits for the user here, as this computer's page counts it (App: questions, prompts, cards). */
  private waitingNow(): number {
    // Only the open questions count; the closed ones are not read for it (code review of PR #307).
    return waitingCount(this.opts.store.listQuestions(0, false), this.opts.store.pendingPermissions())
      + (this.opts.relayAdmin?.newComputers().length ?? 0) + this.linkPairings().length;
  }

  /** Something that may change the count happened: sent to the linked computers shortly, if it did change. */
  private waitingChanged(): void {
    if (this.closed || this.waitingPush || !this.linked || !this.servers.length) return;
    this.waitingPush = setTimeout(() => {
      this.waitingPush = null;
      if (this.waitingNow() !== this.waitingSent) this.exchangeWaiting();
    }, WAITING_PUSH_MS);
    this.waitingPush.unref();
  }

  /** Sends this computer's count to every linked one and keeps theirs; one that doesn't answer loses its badge. */
  private exchangeWaiting(): void {
    const linked = this.linked;
    // Closed: none starts, from the poll, a push or a change to the links (review of PR #77, Minor 3).
    if (!linked || this.closed) return;
    const count = this.waitingNow();
    this.waitingSent = count;
    for (const link of linked.list()) {
      linked.callLinked(link.id, '/link/waiting', { count }).then((answer) => this.noteWaiting(link.id, answer.count), () => this.noteWaiting(link.id, undefined));
    }
  }

  /** A linked computer's count, or undefined when it is offline: the open pages get its tab's badge at once. */
  private noteWaiting(id: string, raw: unknown): void {
    if (this.closed) {
      if (!exercised463) {
        exercised463 = true;
        exercisedLine('EXERCISED #463 a linked computer\'s answer after close was let go');
      }
      return;
    }
    const count = typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < 1_000_000 ? raw : undefined;
    if (this.waitingThere.get(id) === count) return;
    if (count === undefined) this.waitingThere.delete(id);
    else this.waitingThere.set(id, count);
    this.broadcast({ type: 'computers', computers: this.computers() });
  }

  /** A device paired with a code a linked computer asked for: its pairing in Waiting for you names it. */
  private linkPairingUsed(device: Device): void {
    const pairings = this.linkPairings();
    const open = pairings.find((p) => p.device === null && p.computer === device.pairedVia);
    if (open) open.device = { id: device.id, name: device.name };
    else pairings.unshift({ id: crypto.randomUUID(), computer: device.pairedVia!, ...(device.pairedViaLink !== null ? { link: device.pairedViaLink } : {}), at: device.createdAt, device: { id: device.id, name: device.name } });
    this.setLinkPairings(pairings.slice(0, LINK_PAIRINGS_KEPT));
  }

  /** A device paired through a link was allowed its passkey: its card says until when, and the pages are told. */
  private markPairingAllowed(deviceId: string): void {
    const pairings = this.linkPairings();
    const card = pairings.find((p) => p.device?.id === deviceId);
    if (!card) return;
    card.passkeyAllowedUntil = (this.opts.now?.() ?? Date.now()) + PASSKEY_WINDOW_MS;
    this.setLinkPairings(pairings);
  }

  /** A device paired through a link set up its passkey: its card says so, and offers no yes any more. */
  private markPairingPasskey(deviceId: string): void {
    const pairings = this.linkPairings();
    const card = pairings.find((p) => p.device?.id === deviceId);
    if (!card) return;
    card.passkeySet = true;
    delete card.passkeyAllowedUntil;
    this.setLinkPairings(pairings);
  }

  /** The pairing cards still worth showing: read so, a card that cleared itself is never counted or shown (issue #412). */
  private linkPairings(): LinkPairingInfo[] {
    return this.storedLinkPairings().filter((p) => this.pairingLive(p));
  }

  private storedLinkPairings(): LinkPairingInfo[] {
    try {
      const parsed = JSON.parse(this.opts.store.getMeta(LINK_PAIRINGS_KEY) ?? '[]') as unknown;
      return Array.isArray(parsed) ? parsed as LinkPairingInfo[] : [];
    } catch {
      return [];
    }
  }

  /**
   * A pairing card clears itself (issue #412): its code expired unused, its device was removed, or its link was. A card
   * kept before #412 has no link id or expiry: its link is matched by name and its code's 10 minutes counted from `at`.
   * With linking off (no relay, or one without end-to-end TLS), nothing is said about links, so the cards wait; once the
   * last link is removed, its cards go.
   */
  private pairingLive(p: LinkPairingInfo): boolean {
    const now = this.opts.now?.() ?? Date.now();
    if (p.device === null ? now >= (p.expiresAt ?? p.at + PAIR_CODE_MS) : !this.devices.get(p.device.id)) return false;
    const links = this.linked?.list();
    if (!links) return true;
    return p.link !== undefined ? links.some((l) => l.id === p.link) : links.some((l) => l.name === p.computer);
  }

  /** Drops the cards that cleared themselves, and tells the pages and the linked computers, when there were any. */
  private pruneLinkPairings(): void {
    if (this.closed) return;
    const stored = this.storedLinkPairings();
    const live = stored.filter((p) => this.pairingLive(p));
    if (live.length === stored.length) return;
    this.setLinkPairings(live);
  }

  /** The next unused code's expiry, when its card goes on its own (issue #412); one timer for the soonest. */
  private pairingExpiry: NodeJS.Timeout | null = null;
  private schedulePairingExpiry(pairings: LinkPairingInfo[]): void {
    if (this.pairingExpiry) clearTimeout(this.pairingExpiry);
    this.pairingExpiry = null;
    const ends = pairings.filter((p) => p.device === null).map((p) => p.expiresAt ?? p.at + PAIR_CODE_MS);
    if (this.closed || !ends.length) return;
    const wait = Math.max(0, Math.min(...ends) - (this.opts.now?.() ?? Date.now()));
    this.pairingExpiry = setTimeout(() => {
      this.pairingExpiry = null;
      this.pruneLinkPairings();
    }, wait + 1000);
    this.pairingExpiry.unref();
  }

  /** Kept, and sent to every open page: through the public name too, as Waiting for you counts them (issue #412). */
  private setLinkPairings(pairings: LinkPairingInfo[]): void {
    this.opts.store.setMeta(LINK_PAIRINGS_KEY, JSON.stringify(pairings));
    this.schedulePairingExpiry(pairings);
    this.waitingChanged();
    this.sendToPages({ type: 'linkPairings', pairings });
  }

  /** Why this Ledung can't link with others, or null when it can. */
  private linkProblem(): string | null {
    if (!this.publicName) return 'Linking needs this Ledung on a relay: join one in Settings → Relay, or set "remote" in the config.';
    if (!this.tunnelTls?.required) return 'Linking needs end-to-end encryption through the relay ("tls": "required"), so the relay can never read what linked computers send each other.';
    return null;
  }

  /**
   * Settings' Unlink, the button's route and a manager's unlink_computer alike (issue #346): its trust ends first, so its
   * frames here log off, then the link goes and the other computer is told. Null: no such link.
   */
  private unlinkComputer(id: string): LinkedComputer | null {
    this.untrust(id);
    this.removeLinkDevices(id);
    return this.requireLinked().remove(id);
  }

  /**
   * A link ends, from either side: every device paired through it is removed, trusted link or not
   * (Fluffy-Fluffy-and-Bouncy/Project-Ledung#498), so nothing that link made stays behind it. Read while the link is
   * still listed, as pairedThrough matches devices against the links there are.
   */
  private removeLinkDevices(linkId: string): void {
    const links = this.linked?.list() ?? [];
    if (!links.some((l) => l.id === linkId)) return;
    const devices = this.devices.pairedThrough(linkId, links);
    for (const device of devices) this.revokeDevice(device.id);
    if (devices.length) {
      console.log(`Linked computers: unlinking removed ${devices.length} device${devices.length === 1 ? '' : 's'} paired through that link.`);
    }
  }

  private requireLinked(): LinkedComputers {
    if (!this.linked) throw new HttpError(400, this.linkProblem() ?? 'Linking is not available.');
    return this.linked;
  }

  /**
   * /p/<code> (or /pair?code=): a small form, so a link preview that only fetches the link pairs nothing; its
   * POST to /pair uses the code up, sets the device cookie and goes to the page. The POST's Origin must be the
   * public page's.
   */
  private async pair(req: IncomingMessage, code: string | null, res: ServerResponse, check: string | null = null): Promise<void> {
    const page = (status: number, body: string, head = '') => {
      // same-origin, not the usual no-referrer: under no-referrer a browser sends "Origin: null" on the form's
      // POST (a navigation), which the Origin check rightly refuses, and pairing would never work. Found taking
      // the round-2 screenshots of PR #164 in Chrome.
      res.writeHead(status, { ...this.headersFor(res), 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'same-origin' });
      res.end(`<!doctype html>${SMALL_PAGE_HEAD}${head}<title>Ledung</title><div style="max-width:30em;margin:2em auto">${body}</div>`);
    };
    const invalid = '<p>This pairing link is not valid any more. Make a new one in Settings → Phones in Ledung on the computer.</p>';
    // The Pair form. pair.js (web/public) greys its button and says "Pairing…" once pressed (issue #466): through the
    // relay the answer can take a while, and a second press then cut the first one's answer off, cookie and all.
    const form = (formCode: string, name: string, button = 'Pair') => '<form method="post" action="/pair">'
      + `<input type="hidden" name="code" value="${formCode}">`
      + `<p><label>Name of this device<br><input name="name" value="${escapeHtml(name)}" maxlength="60" style="width:100%"></label></p>`
      + `<p><button class="primary big">${button}</button></p><p id="pair-wait" hidden>Pairing… this can take a few seconds.</p></form>`
      + '<script src="/pair.js"></script>';
    const here = this.guard.deviceOf(req);
    if (req.method === 'GET' && check !== null) {
      // A tab a trusted computer paired by itself (issue #663) goes straight on to Ledung once its cookie came back.
      const done = this.devices.pairingChecked(check);
      if (done?.auto && done.deviceId === here?.id) {
        res.writeHead(303, { ...this.headersFor(res), Location: '/' });
        res.end();
        return;
      }
      return this.pairChecked(check, here, page, form);
    }
    // The name a frame paired through the link gets at first (issue #273): which browser, or the app, on which
    // computer, so each window's row in Settings tells which it is (issue #663).
    const viaName = (via: string) => `${browserName(req.headers['user-agent']).replace(/ on .*$/, '')} on ${via}`.replace(/[^\p{L}\p{N} .'-]/gu, '').slice(0, 60);
    if (req.method === 'GET') {
      // A code a trusted linked computer asked for by itself (issue #663): the form sends itself (pair.js).
      const autoVia = this.devices.autoCodeVia(code);
      if (autoVia !== null) {
        return page(200, PAGE_BRAND('pairing') + `<h1>Pairing through the link</h1><p>${escapeHtml(autoVia)} trusts this computer's screen, so this tab pairs by itself.</p>`
          + form(code!, viaName(autoVia)).replace('<form method="post" action="/pair">', '<form method="post" action="/pair" data-auto="1">'));
      }
      // codeValid matches the code Ledung made itself (letters and digits), so it is safe to put back in the form.
      if (!this.devices.codeValid(code)) {
        // A link used already (issue #466): say when, and whether that pairing reached its browser; looking changes nothing.
        const used = this.devices.usedPairing(code);
        if (!used) return page(403, invalid);
        if (used.deviceId === here?.id) return page(200, pairUsedWords(used, this.opts.now?.() ?? Date.now(), 'here') + PAIRED_NEXT);
        if (used.removed) return page(403, pairUsedWords(used, this.opts.now?.() ?? Date.now(), 'removed'));
        if (used.seen) return page(403, pairUsedWords(used, this.opts.now?.() ?? Date.now(), 'elsewhere'));
        return page(403, pairUsedWords(used, this.opts.now?.() ?? Date.now(), 'never') + form(code!, used.name, 'Pair this browser'));
      }
      // A code a linked computer asked for (issue #273) pairs a browser on that computer: named after it at first.
      const via = this.devices.codeVia(code);
      const name = via ? viaName(via) : 'Phone';
      return page(200, PAGE_BRAND('pairing') + '<h1>Pair this device with Ledung</h1><p>Give it a name you\'ll recognise in Settings → Phones.</p>'
        + form(code!, name) + (via ? PAIR_AFTER_LINK : PAIR_AFTER));
    }
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
    if (!this.guard.originAllowed(req)) throw new HttpError(403, 'Requests must come from Ledung\'s own page.');
    if (!(req.headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded')) throw new HttpError(415, 'Send the form.');
    const posted = new URLSearchParams((await readBody(req)).toString('utf8'));
    // Paired inside a frame on another computer's page: a cookie the browser keeps for that frame (issue #241). Only
    // when some page may frame this one; the browser says where the form was posted from.
    const framed = req.headers['sec-fetch-dest'] === 'iframe' && this.frames.ancestors.length > 0;
    let paired: Paired | null = this.devices.pair(posted.get('code'), posted.get('name'), framed);
    if (!paired) {
      // A second press (issue #466). This browser holds the pairing already: say so. Its device came back elsewhere:
      // say the link is used. Its device never came back (the first answer was cut off, or the cookie dropped): pair
      // this browser in its place, which the code allowed anyway.
      const used = this.devices.usedPairing(posted.get('code'));
      if (!used) return page(403, invalid);
      const now = this.opts.now?.() ?? Date.now();
      if (used.deviceId === here?.id) return page(200, pairUsedWords(used, now, 'here') + PAIRED_NEXT);
      paired = this.devices.pairAgain(posted.get('code'), posted.get('name'), framed);
      if (!paired) return page(403, pairUsedWords(used, now, used.removed ? 'removed' : 'elsewhere'));
      console.log(`Devices: "${used.name}" never came back with its pairing cookie; removed, and the same link paired "${paired.device.name}" in its place.`);
    }
    // The same window's earlier pairing (issue #663): no browser holds it any more, so it goes, pages and all.
    for (const old of paired.removed) {
      this.revokeDevice(old.id);
      console.log(`Devices: "${old.name}" was removed: the same window on ${paired.device.pairedVia} was paired again as "${paired.device.name}".`);
    }
    if (paired.auto) {
      console.log(`Devices: "${paired.device.name}" was paired by itself through the link from ${paired.device.pairedVia}, which this computer trusts.`);
    } else if (paired.device.pairedVia !== null) this.linkPairingUsed(paired.device);
    // To the page that checks the cookie came back (issue #466): it says plainly whether this browser is paired, and
    // goes on to Settings, where the passkey is set up in the minutes after pairing.
    res.writeHead(303, { ...this.headersFor(res), 'Set-Cookie': deviceCookieHeader(paired.cookie, framed), Location: `/pair?done=${paired.check}` });
    res.end();
  }

  /**
   * The page after pairing (issue #466), opened with the value only that answer carried. The device's cookie came back
   * with it: paired, say so and go on to Settings. It didn't: the browser dropped the cookie (a frame whose browser
   * keeps no cookies for it, say), so this browser is not paired; the device no browser holds is removed and the page
   * offers to pair again, here or in a tab of its own.
   */
  private pairChecked(check: string, here: Device | null, page: (status: number, body: string, head?: string) => void, form: (code: string, name: string, button?: string) => string): void {
    const done = this.devices.pairingChecked(check);
    if (!done) return page(403, '<p>This page is not valid any more. If Ledung does not open, make a new pairing link in Settings → Phones in Ledung on the computer.</p>');
    if (done.deviceId === here?.id) {
      // A second press that paired in place of a first that never arrived says so (issue #466).
      const before = done.replaced
        ? `<p>This link had already paired <b>${escapeHtml(done.replaced.name)}</b> just before, but that pairing never reached a browser, so this browser was paired in its place.</p>`
        : '';
      return page(200, `<h2>Paired</h2><p>This browser is paired with Ledung as <b>${escapeHtml(done.name)}</b>.</p>${before}${PAIRED_NEXT}`, '<meta http-equiv="refresh" content="3;url=/#/settings">');
    }
    if (done.removed) return page(403, pairUsedWords(done, this.opts.now?.() ?? Date.now(), 'removed'));
    if (done.seen) return page(403, `<p>This link paired <b>${escapeHtml(done.name)}</b>, but this browser did not send its pairing back just now. If Ledung does not open here, make a new pairing link in Settings → Phones in Ledung on the computer.</p>`);
    this.devices.dropUnseen(check);
    console.log(`Devices: "${done.name}" was paired${done.partitioned ? ' in a frame' : ''}, but its browser did not keep the cookie; removed.`);
    const why = done.partitioned
      ? 'This browser did not keep the pairing. Browsers can refuse cookies to a page shown inside another site\'s page (Safari does, and Chrome or Edge when third-party cookies are blocked). Allow cookies for this page, then press Pair again; or '
        + `<a href="/p/${done.code}" target="_blank" rel="noopener">pair in a tab of its own</a> and use Ledung there.`
      : 'This browser did not keep the pairing: check that it allows cookies for this page, then press Pair again.';
    return page(403, `<h2>Not paired</h2><p>${why}</p>` + form(done.code, done.name, 'Pair again'));
  }

  /**
   * Deciding something sensitive needs more than the cookie (#104): the key of a live connection, which
   * only the open page holds and which dies with it. A script that got hold of the sign-in token alone
   * can't allow a sensitive call as the user (brief section 5).
   */
  private async requirePage(req: IncomingMessage, url: URL): Promise<void> {
    const device = this.requireOpenPage(req);
    if (!device) return;
    // Through the public name the page key is not enough (docs/steps/relay.md, threat model): the device's
    // passkey must also sign a challenge issued for exactly this request, its method, path and body (step 5).
    // An unlocked device is not enough either: each of these requests is signed on its own.
    if (!this.signed.has(req)) await this.verifySigned(req, url, device);
  }

  /**
   * requirePage for a request that puts something into a session's commands ("!" commands, locked secrets): through
   * the public name the device must also be unlocked, since a signed request alone passes requireUnlocked.
   */
  private async requireSignedPage(req: IncomingMessage, url: URL): Promise<void> {
    const device = this.guard.isPublic(req) ? this.guard.deviceOf(req) : null;
    if (device && this.passkeys?.unlockedUntil(device.id) === null) throw new HttpError(403, this.lockedWords(device));
    await this.requirePage(req, url);
  }

  /**
   * The page key alone (#104), with no signature per request: through the public name the device must still be
   * live, and requireUnlocked has already refused it unless unlocked (Martin, 2026-10-18 10:41, issue #192).
   * Returns the device through the public name, null locally.
   */
  private requireOpenPage(req: IncomingMessage): Device | null {
    const remote = this.guard.isPublic(req);
    const device = this.guard.deviceOf(req);
    // Fails closed: through the public name with no live device (revoked since the guard ran) nothing passes.
    if (remote && !device) throw new HttpError(401, NOT_PAIRED);
    if (!this.pageKeyMatches(req, device?.id ?? null)) throw new HttpError(403, 'Only Ledung\'s open page can do this: it can allow a sensitive call.');
    return remote ? device : null;
  }

  /**
   * Through the public name a device cookie alone is read-only: changes need the device unlocked by a passkey
   * check in the last 30 minutes (Martin, 2026-10-17 12:54, review finding 1 of PR #164), or the request
   * signed for itself. Only unlocking and setting up the passkey are open while locked. A signature that
   * comes along is checked here, whatever the route, so a made-up one can't slip past the lock.
   */
  private async requireUnlocked(req: IncomingMessage, url: URL): Promise<void> {
    if (OPEN_WHILE_LOCKED.has(url.pathname)) return;
    const device = this.guard.deviceOf(req);
    if (!device || !this.passkeys) throw new HttpError(401, NOT_PAIRED);
    if (req.headers[PASSKEY_HEADER] !== undefined || req.headers[VOUCH_HEADER] !== undefined) return this.verifySigned(req, url, device);
    if (this.passkeys.unlockedUntil(device.id) === null) throw new HttpError(403, this.lockedWords(device));
  }

  /**
   * Why a locked device is refused: one that can log on (its passkey, or a trusted computer's frame, issue #313) is
   * told to, and the page logs on and sends again; one that can't is told it can only look.
   */
  private lockedWords(device: Device): string {
    return device.credentialId || this.trustedLink(device) ? DEVICE_LOCKED : NO_PASSKEY_LOCKED;
  }

  /**
   * The link whose computer this device is a frame of, when this computer trusts that computer's own screen (issue
   * #313, docs/steps/trusted-computer.md); null otherwise. Only a computer device paired through that link: never a
   * phone, never one paired here. A device whose link id is not kept, or names a link that is gone (a relink, #462),
   * counts by the link's name, when only one link has it (pairedLink).
   */
  private trustedLink(device: Device): string | null {
    if (!this.linked) return null;
    const link = pairedLink(device, this.linked.list());
    return link && typeof link.trustedAt === 'number' ? link.id : null;
  }

  /**
   * Checks the passkey signature this request carries for exactly itself, once; the request then counts as signed. A
   * trusted computer's frame may carry its own screen's vouch instead (issue #313, choice 3a), checked as strictly.
   */
  private async verifySigned(req: IncomingMessage, url: URL, device: Device): Promise<void> {
    if (!this.passkeys) throw new HttpError(403, 'Passkeys are not available.');
    const action = actionOf(req.method ?? '', url.pathname, await readBody(req));
    if (req.headers[VOUCH_HEADER] !== undefined) {
      if (!this.trustedLink(device)) throw new HttpError(403, 'This computer does not trust that computer\'s screen; use the passkey.');
      await passkeyCall(async () => this.passkeys!.verifyVouch(device, action, req.headers[VOUCH_HEADER]));
      this.vouched.add(req);
    } else {
      // A trusted computer's frame sent no proof yet: "needs your passkey" is the refusal the page answers with a proof,
      // here the vouch. Without this a frame with no passkey of its own was told it had none, and the page stopped
      // there (browser check of PR #315, round 2).
      if (req.headers[PASSKEY_HEADER] === undefined && this.trustedLink(device)) throw new HttpError(403, PASSKEY_NEEDED);
      await passkeyCall(() => this.passkeys!.verify(device, action, req.headers[PASSKEY_HEADER]));
    }
    this.signed.add(req);
  }

  /**
   * requirePage for what a trusted computer's vouch doesn't cover (issue #313, choice 2a: Martin, 2026-11-13, question
   * #890): opening a locked project up, loosening the sensitive gate and removing a locked project. Through the public name
   * these still take the passkey, or this computer's own screen.
   */
  private async requirePasskeyPage(req: IncomingMessage, url: URL): Promise<void> {
    if (this.vouched.has(req)) throw new HttpError(403, PASSKEY_ONLY);
    await this.requirePage(req, url);
  }

  /**
   * Words that reach a manager as the user's own (a typed message, a task, an answer to its question) can
   * allow its merge without a prompt (mergeOnAnswer, decided 2026-10-13), so they need the page too
   * (#104 review, finding F1). Through the public name the 30-minute unlock covers them, with no signature
   * per message (Martin, 2026-10-18 10:41, issue #192).
   */
  private requirePageForManager(req: IncomingMessage, sessionId: string | undefined): void {
    // The Ledung Helper changes Ledung's settings for the person, so what reaches it is guarded as a manager's (ledung-helper.md).
    const s = sessionId ? this.opts.store.getSession(sessionId) : undefined;
    if (s && (s.role === 'manager' || s.project === HELPER)) this.requireOpenPage(req);
  }

  /** Says why, with the folder so it can be opened by hand; the page shows it (issue #83). */
  private async openAccountFolder(folder: string): Promise<void> {
    try {
      await (this.opts.openFolder ?? openFolder)(folder);
    } catch (e) {
      throw new UserError(`Couldn't open ${folder}: ${(e as Error).message}`);
    }
  }

  /**
   * Where the person typed what this request sends (issue #765): true on this computer's own page, which can name a
   * manager's Settings action (issue #263); 'public' through the public name, where the guard already required a
   * signed-in device, which backs an order but no Settings action.
   */
  private typedOn(req: IncomingMessage): TypedOn {
    return this.guard.isPublic(req) ? 'public' : true;
  }

  /** Paired devices are managed only on this computer: a device can't pair others or list them. */
  private requireLocal(req: IncomingMessage, what = 'Devices are managed'): void {
    if (this.guard.isPublic(req)) throw new HttpError(403, `${what} in Settings on the computer Ledung runs on.`);
  }

  /** The device a request through the public name comes from; refused locally, where there is none. */
  private requireDevice(req: IncomingMessage): { device: Device; passkeys: Passkeys } {
    const device = this.guard.deviceOf(req);
    if (!device || !this.passkeys) throw new HttpError(404, 'Only a paired device has this.');
    return { device, passkeys: this.passkeys };
  }

  /**
   * The request carries the key of a live connection opened where it comes from: a local page's key does
   * nothing through the public name, and one device's key does nothing for another (`where`: device id, null locally).
   */
  private pageKeyMatches(req: IncomingMessage, where: string | null): boolean {
    const given = req.headers[PAGE_KEY_HEADER];
    return typeof given === 'string' && [...this.pageKeys.values()]
      .some(({ key, device }) => device === where && key.length === given.length && crypto.timingSafeEqual(Buffer.from(key), Buffer.from(given)));
  }

  /** Locks a device or browser out: its cookie stops working at once and its open pages are closed. */
  revokeDevice(id: string): boolean {
    const revoked = this.devices.revoke(id);
    this.opts.linkedBrowser?.check();
    this.passkeys?.lock(id);
    this.push?.unsubscribe(id);
    for (const [ws, { device, browser }] of this.pageKeys) if (device === id || browser === id) ws.close(1008, 'This device was removed from Ledung.');
    // Its pairing card, if a linked computer paired it, goes with it (issue #412); also when Devices revoked it already
    // (a reused cookie, onReuse), so the pages are told then too (self-check of PR #413, finding 1).
    this.pruneLinkPairings();
    return revoked;
  }

  /** A new browser row for this request's browser (Project-Ledung#482), as the Set-Cookie header that gives it its cookie. */
  private addBrowser(req: IncomingMessage): string {
    const { device, cookie, removed } = this.devices.addBrowser(browserName(req.headers['user-agent']));
    for (const id of removed) this.revokeDevice(id);
    console.log(`Browsers: "${device.name}" signed in.`);
    return browserCookieHeader(cookie);
  }

  private async api(method: string, url: URL, req: IncomingMessage): Promise<unknown> {
    const { manager, store } = this.opts;
    const parts = url.pathname.split('/').filter(Boolean).slice(1); // after "api"
    const route = apiRoute(method, url.pathname);
    const id = parts[1] ?? '';

    switch (route) {
      case 'GET state':
        return this.hello(this.guard.isPublic(req), !this.guard.isPublic(req) && fromThisComputer(req));
      // Waiting for you history (issue #306): read when it opens, not with every page load.
      case 'GET question-history':
        return manager.questionHistory();
      // Every archived session, for an Archived list: hello carries only the recent ones (issue #229).
      case 'GET archived-sessions':
        return manager.sessions().filter((s) => s.archivedAt);
      // Paired devices (docs/steps/relay.md step 4): listed, paired and revoked on this computer only.
      case 'GET devices':
        this.requireLocal(req);
        // `here`: the browser asking, so Settings can mark it (Project-Ledung#482).
        return { publicName: this.publicName, devices: this.devices.list(), here: this.guard.browserOf(req)?.id ?? null };
      case 'POST devices-pair': {
        this.requireLocal(req);
        // A paired device with its passkey can allow sensitive calls, so making one needs the open page (#104):
        // the install token alone must not lead there.
        await this.requirePage(req, url);
        if (!this.publicName) throw new HttpError(400, 'Set "remote" with its "publicName" in the config first.');
        // A phone or a computer (issue #241, decision 6 on #245): chosen here, on this computer, and never through the public name.
        const kind: DeviceKind = (await readJson(req)).kind === 'computer' ? 'computer' : 'phone';
        const { code, expiresAt } = this.devices.newPairCode(kind);
        return { url: `https://${this.publicName}/p/${code}`, expiresAt, kind };
      }
      // Linked computers (#245, docs/steps/manager-link.md step 1): linked and unlinked on this computer only. A link
      // lets the other computer's managers reach this one's, so making and using a code needs the open page (#104).
      case 'GET links':
        this.requireLocal(req, LINKED_HERE);
        return { publicName: this.publicName, problem: this.linkProblem(), links: this.linksWithBytes() };
      // What a phone needs to trust a linked computer's screen from there (issue #313): each link's id, name and trust,
      // nothing else of it. On this computer too; never to a computer's frame.
      case 'GET link-trust': {
        if (this.guard.isPublic(req) && this.guard.deviceOf(req)?.kind !== 'phone') throw new HttpError(403, 'Trust is set on this computer\'s own screen, or from a phone with its passkey.');
        return { links: (this.linked?.list() ?? []).map(({ id, name, trustedAt, trustedFrom, trustsUs }) => ({ id, name, trustedAt, trustedFrom, trustsUs })) };
      }
      // Trust a linked computer's own screen, or stop (issue #313, choice 1a: Martin, 2026-11-13, question #890): on
      // this computer's own page, or from a phone with its passkey for this very request, so a headless computer can
      // be set from the phone. Never from a computer's frame, trusted or not, and never with a vouch.
      case 'POST links/:id/trust': {
        const device = this.guard.isPublic(req) ? this.guard.deviceOf(req) : null;
        if (this.guard.isPublic(req) && device?.kind !== 'phone') throw new HttpError(403, 'Trust is set on this computer\'s own screen, or from a phone with its passkey.');
        await this.requirePasskeyPage(req, url);
        const body = await readJson(req);
        const linkId = decodeURIComponent(id);
        const on = body.on === true;
        if (!on) this.untrust(linkId);
        const link = this.requireLinked().setTrust(linkId, on, device ? 'phone' : 'here');
        if (!link) throw new HttpError(400, 'No such linked computer.');
        console.log(`Linked computers: ${on ? 'trusts' : 'no longer trusts'} ${link.name}'s own screen (set ${device ? `from ${device.name}` : 'here'}).`);
        return link;
      }
      // This computer's own page vouches for a challenge its frame of a linked computer was given (issue #313, choice
      // 3a): local and the open page only, so neither a phone, anything on this computer's public name, nor a script
      // with the install token alone can; the link key never reaches a browser. That computer decides whether it counts.
      case 'POST link-vouch': {
        // This computer itself: not its public name, and not another computer on the local network with "lan" on, which
        // would act on every computer that trusts this screen (self-check finding 2).
        if (this.guard.isPublic(req) || !fromThisComputer(req)) throw new HttpError(403, 'Only this computer\'s own screen vouches for its frames.');
        await this.requirePage(req, url);
        const linked = this.requireLinked();
        const body = await readJson(req);
        const computer = linked.list().find((l) => l.publicName === body.id);
        if (!computer) throw new HttpError(400, 'That computer is not linked with this one.');
        if (typeof body.challenge !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(body.challenge)) throw new HttpError(400, 'Send the challenge.');
        this.linkRate(`vouch:${computer.id}`);
        try {
          await linked.callLinked(computer.id, '/link/vouch', { challenge: body.challenge });
        } catch (e) {
          if (e instanceof LinkError) throw new HttpError(502, e.message);
          throw e;
        }
        return { ok: true };
      }
      case 'POST links-code':
        this.requireLocal(req, LINKED_HERE);
        await this.requirePage(req, url);
        return this.requireLinked().newCode();
      case 'POST links-join': {
        this.requireLocal(req, LINKED_HERE);
        await this.requirePage(req, url);
        const linked = this.requireLinked();
        const body = await readJson(req);
        try {
          return await linked.join(body.code, body.name);
        } catch (e) {
          if (e instanceof LinkError) throw new HttpError(e.status === 502 ? 502 : 400, e.message);
          throw e;
        }
      }
      // Pair through the link (issue #273, Martin's manager's decision on question #222, a): this computer's own page
      // asks a linked computer for a pairing code for the frame it shows. Local and the open page only, so neither a
      // phone nor anything on this computer's public name can start one; the link key never reaches a browser.
      case 'POST link-device-pair': {
        if (this.guard.isPublic(req)) throw new HttpError(403, 'Pairing through the link starts only on the computer Ledung runs on, in its own page.');
        await this.requirePage(req, url);
        const linked = this.requireLinked();
        const body = await readJson(req);
        const computer = linked.list().find((l) => l.publicName === body.id);
        if (!computer) throw new HttpError(400, 'That computer is not linked with this one.');
        // By itself, with no press, only where that computer trusts this one's screen (issue #663, fix A); it checks too.
        // The window's key lets it replace the device that window had (issue #663).
        const window = typeof body.window === 'string' && WINDOW_KEY.test(body.window) ? body.window : null;
        if (body.auto === true && !computer.trustsUs) throw new HttpError(403, `${computer.name} does not trust this computer's screen; pair with the button.`);
        let answer: Record<string, unknown>;
        try {
          answer = await linked.callLinked(computer.id, body.auto === true ? '/link/device-pair-auto' : '/link/device-pair', window ? { window } : {});
        } catch (e) {
          if (e instanceof LinkError) throw new HttpError(502, e.message);
          throw e;
        }
        // The address is made here, from the linked computer's own public name: only its code comes from its answer.
        if (typeof answer.code !== 'string' || !/^[0-9a-z]{1,64}$/.test(answer.code)) throw new HttpError(502, `${computer.publicName} gave no usable pairing code.`);
        return { url: `https://${computer.publicName}/p/${answer.code}`, expiresAt: answer.expiresAt };
      }
      // OK only takes the card away, so it works through the public name too, unlocked as every change there (issue #412).
      case 'POST link-pairings/:id/dismiss':
        this.setLinkPairings(this.linkPairings().filter((p) => p.id !== decodeURIComponent(id)));
        return;
      // The card's Remove device, through the public name too (Martin, 2026-11-19, question #589 "a"): only the device
      // the card names, with the open page and, through the public name, this request signed: by the passkey, or by a
      // trusted computer's own screen (#313), as every signed change. Removing any other
      // device, and the device list, stay on this computer (devices/:id/revoke).
      case 'POST link-pairings/:id/remove-device': {
        await this.requirePage(req, url);
        const card = this.linkPairings().find((p) => p.id === decodeURIComponent(id));
        if (!card?.device) throw new HttpError(400, 'That card names no device.');
        this.revokeDevice(card.device.id);
        this.setLinkPairings(this.linkPairings().filter((p) => p.id !== card.id));
        return;
      }
      // Allow a device paired through a link to set up its passkey in the next 10 minutes (Fluffy-Fluffy-and-Bouncy/
      // Project-Ledung#498): the pairing was asked for by the other computer, so this computer says yes first. On its
      // own page, or from a phone with its passkey for this very request; never from a computer's frame, trusted or
      // not, and never with a vouch (as trust itself, links/:id/trust).
      case 'POST devices/:id/allow-passkey': {
        const device = this.guard.isPublic(req) ? this.guard.deviceOf(req) : null;
        if (this.guard.isPublic(req) && device?.kind !== 'phone') throw new HttpError(403, 'A passkey for a device paired through a link is allowed on this computer\'s own screen, or from a phone with its passkey.');
        await this.requirePasskeyPage(req, url);
        const target = this.devices.get(decodeURIComponent(id));
        if (!target || !this.devices.allowPasskey(target.id)) throw new HttpError(400, 'That is not a device paired through a link that still needs its passkey.');
        console.log(`Devices: "${target.name}", paired through the link from ${target.pairedVia ?? 'a linked computer'}, may set up its passkey for ${minutes(PASSKEY_WINDOW_MS)} minutes (allowed ${device ? `from ${device.name}` : 'here'}).`);
        this.markPairingAllowed(target.id);
        return { until: (this.opts.now?.() ?? Date.now()) + PASSKEY_WINDOW_MS };
      }
      case 'POST links/:id/remove':
        this.requireLocal(req, LINKED_HERE);
        if (!this.unlinkComputer(decodeURIComponent(id))) throw new HttpError(400, 'No such linked computer.');
        return;
      case 'POST devices/:id/revoke':
        this.requireLocal(req);
        if (!this.revokeDevice(decodeURIComponent(id))) throw new HttpError(400, 'No such device.');
        return;
      // Renaming a browser or phone from this computer's list (Project-Ledung#482), like Remove above.
      case 'POST devices/:id/rename': {
        this.requireLocal(req);
        const body = await readJson(req);
        if (!this.devices.rename(decodeURIComponent(id), String(body.name ?? ''))) throw new HttpError(400, 'No such device.');
        return;
      }
      // This device and its passkey (step 5); locally there is no device and nothing changes.
      case 'GET device': {
        const device = this.guard.deviceOf(req);
        if (!device) return { remote: false };
        return {
          remote: true, device: deviceView(device), mayAddPasskey: this.devices.mayRegisterPasskey(device),
          // Paired through a link: its passkey waits for this computer's yes (Fluffy-Fluffy-and-Bouncy/Project-Ledung#498).
          passkeyNeedsAllow: this.devices.passkeyWaitsForAllow(device),
          unlockedUntil: this.passkeys?.unlockedUntil(device.id) ?? null,
        };
      }
      // Unlocking this device for ordinary changes for 30 minutes: from its open page, signed with its passkey.
      case 'POST device-unlock': {
        const { device, passkeys } = this.requireDevice(req);
        await this.requirePage(req, url);
        return { unlockedUntil: passkeys.unlock(device.id) };
      }
      // Log out (issue #241): a computer is logged off, a phone locked. Open while locked: it only takes rights away.
      case 'POST device-logout': {
        const { device, passkeys } = this.requireDevice(req);
        passkeys.lock(device.id);
        this.opts.linkedBrowser?.check();
        return { unlockedUntil: null };
      }
      // The browser in this computer's tab in a linked computer's desktop app (issue #937): a one-time ticket for the app
      // around this page. Only a computer's frame, logged on (not one request signed for itself), from its open page.
      case 'POST browser-ticket': {
        const { device, passkeys } = this.requireDevice(req);
        const browser = this.opts.linkedBrowser;
        if (!browser) throw new HttpError(404, 'This Ledung has no browser.');
        this.requireOpenPage(req);
        if (device.kind !== 'computer' || !device.partitioned) throw new HttpError(403, 'Only a computer\'s tab in the desktop app has the browser.');
        if (passkeys.unlockedUntil(device.id) === null) throw new HttpError(403, this.lockedWords(device));
        const page = [...this.pageKeys].find(([, p]) => p.device === device.id && p.key === req.headers[PAGE_KEY_HEADER])?.[0];
        if (!page) throw new HttpError(403, 'Only Ledung\'s open page can do this.');
        return { ticket: browser.ticket({ device: device.id, link: pairedLink(device, this.linked?.list() ?? [])?.id ?? device.pairedViaLink, page }) };
      }
      case 'POST device-name': {
        const { device } = this.requireDevice(req);
        const body = await readJson(req);
        this.devices.rename(device.id, deviceName(body.name));
        return deviceView(this.devices.get(device.id)!);
      }
      // Push notifications to this phone (issue #246): through the public name only, a device's own subscription.
      // Changes like any other: unlocked (requireUnlocked), and from this device's open page.
      case 'GET push': {
        const { device } = this.requireDevice(req);
        const push = this.requirePush();
        return { publicKey: push.publicKey(), on: push.subscribed(device.id) };
      }
      case 'POST push': {
        const { device } = this.requireDevice(req);
        const push = this.requirePush();
        if (!this.pageKeyMatches(req, device.id)) throw new HttpError(403, 'Only Ledung\'s open page can do this.');
        const body = await readJson(req);
        try {
          push.subscribe(device.id, body.subscription);
        } catch (e) {
          if (e instanceof PushError) throw new HttpError(400, e.message);
          throw e;
        }
        return { on: true };
      }
      case 'POST push-off': {
        const { device } = this.requireDevice(req);
        this.requirePush().unsubscribe(device.id);
        return { on: false };
      }
      // Setting up the passkey: only in the window after pairing, only once, from this device's open page.
      // A one-time link to set up this device's passkey on this Ledung's own page, at the top level (issue #241):
      // Safari can't create a passkey inside a frame on another site. The code goes in the link's fragment, so it
      // reaches no log and no Referer; the page posts it to /enrol/*.
      case 'POST passkey-enrol-link': {
        const { device, passkeys } = this.requireDevice(req);
        if (!this.pageKeyMatches(req, device.id)) throw new HttpError(403, 'Only Ledung\'s open page can do this.');
        const { code, expiresAt } = await passkeyCall(async () => passkeys.enrolCode(device));
        return { url: `https://${this.publicName}/enrol.html#${code}`, expiresAt };
      }
      case 'POST passkey-options': {
        const { device, passkeys } = this.requireDevice(req);
        if (!this.pageKeyMatches(req, device.id)) throw new HttpError(403, 'Only Ledung\'s open page can do this.');
        return passkeyCall(() => passkeys.registrationOptions(device));
      }
      case 'POST passkey': {
        const { device, passkeys } = this.requireDevice(req);
        if (!this.pageKeyMatches(req, device.id)) throw new HttpError(403, 'Only Ledung\'s open page can do this.');
        const body = await readJson(req);
        await passkeyCall(() => passkeys.register(device, body.response));
        // Its pairing card, if any, no longer offers Allow passkey (Fluffy-Fluffy-and-Bouncy/Project-Ledung#498).
        this.markPairingPasskey(device.id);
        return deviceView(this.devices.get(device.id)!);
      }
      // A challenge for one request the page is about to send: its method, path and exact body (requirePage).
      case 'POST passkey-challenge': {
        const { device, passkeys } = this.requireDevice(req);
        const { method, path: target, body: payload, passkey, browser } = await readJson(req);
        if (typeof method !== 'string' || method.toUpperCase() === 'GET' || typeof target !== 'string' || !target.startsWith('/api/') || typeof payload !== 'string') {
          throw new HttpError(400, 'Send method, path (under /api/) and body (the exact text that will be sent).');
        }
        const pathname = new URL(target, 'http://127.0.0.1').pathname;
        const action = actionOf(method, pathname, payload);
        // Signed in the default browser instead (#463): the Mac app can't show Touch ID (#427). A one-time link for a
        // challenge for exactly this request; the code goes in the fragment, so it reaches no log and no Referer.
        if (browser === true) {
          if (!this.pageKeyMatches(req, device.id)) throw new HttpError(403, 'Only Ledung\'s open page can do this.');
          const what = pathname === '/api/device-unlock' ? SIGN_LOG_ON : `${method.toUpperCase()} ${pathname}`;
          const { code, expiresAt } = await passkeyCall(async () => passkeys.signLink(device, action, what));
          return { url: `https://${this.publicName}/sign.html#${code}`, code, expiresAt };
        }
        // A trusted computer's frame (issue #313): a challenge for its own screen to vouch for, unless the page asks for
        // the passkey itself, as it does after a refusal for what a vouch doesn't cover (PASSKEY_ONLY).
        if (passkey !== true && this.trustedLink(device)) return { vouch: passkeys.vouchChallenge(device, action) };
        return passkeyCall(() => passkeys.challenge(device, action));
      }
      // The browser's answer to this device's sign link (#463), once it has signed; { answer: null } until then.
      case 'POST passkey-sign-answer': {
        const { device, passkeys } = this.requireDevice(req);
        if (!this.pageKeyMatches(req, device.id)) throw new HttpError(403, 'Only Ledung\'s open page can do this.');
        const { code } = await readJson(req);
        const answer = await passkeyCall(async () => passkeys.signAnswer(device, code));
        return { answer };
      }
      case 'GET sessions/:id/messages': {
        const before = Number(url.searchParams.get('before')) || undefined;
        const after = Number(url.searchParams.get('after')) || undefined;
        const limit = Number(url.searchParams.get('limit')) || undefined;
        // The chat's Waiting for you lines as they are now, for a page that reconnects (#350).
        if (url.searchParams.get('kind') === 'waiting') return store.waitingLinesIn(id, Number(url.searchParams.get('from')) || 0);
        const from = Number(url.searchParams.get('from')) || undefined;
        // How many a search hit's jump would load (issue #446): the panel warns before a big one.
        if (url.searchParams.get('kind') === 'count') return { count: store.countMessages(id, { fromId: from, beforeId: before }) };
        return store.listMessages(id, { beforeId: before, afterId: after, fromId: from, limit });
      }
      // Search the session's whole stored conversation (issue #446). The term is not stored or logged.
      case 'GET sessions/:id/search': {
        const p = url.searchParams;
        let term: string;
        try {
          term = checkTerm(p.get('q'));
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
        return searchSession(store, id, term, { tools: p.get('tools') === '1', before: Number(p.get('before')) || null });
      }
      case 'GET usage': {
        if (!this.opts.usage) throw new HttpError(404, 'Usage is not available.');
        const p = url.searchParams;
        const period = (['week', '7d', '30d', '90d', 'all'] as UsagePeriod[]).find((x) => x === p.get('period')) ?? 'week';
        const filter: UsageFilter = {
          period,
          project: p.get('project') || undefined, model: p.get('model') || undefined, branch: p.get('branch') || undefined,
          role: p.get('role') || undefined, trigger: p.get('trigger') || undefined, account: p.get('account') || undefined,
        };
        return this.opts.usage.report(filter, manager.sessions(), store.latestLimits());
      }
      case 'GET sessions/:id/usage':
        if (!this.opts.usage) throw new HttpError(404, 'Usage is not available.');
        return this.opts.usage.session(id);
      case 'GET overview': {
        if (!this.opts.usage) throw new HttpError(404, 'Usage is not available.');
        this.overview ??= new OverviewReader(store, this.opts.usage);
        return this.overview.read();
      }
      // Projects (projects and accounts, P1). The project's name is the id in the path.
      case 'GET projects':
        return manager.projects();
      case 'POST projects': {
        const body = await readJson(req);
        // A new project's grant, dev ship command or unasked tools let through what reached the user (issue #107).
        if (manager.gateLoosens(null, body)) await this.requirePasskeyPage(req, url);
        return manager.addProject(projectFrom(body));
      }
      case 'POST projects/:id': {
        const body = await readJson(req);
        // Opening a locked project up is the user's alone, from the open page, like a sensitive call (issue #109).
        // So is loosening the sensitive gate: a pattern removed, a new grant, unasked tools (issue #107).
        if (manager.lockdownOpensUp(decodeURIComponent(id), body) || manager.gateLoosens(decodeURIComponent(id), body)) await this.requirePasskeyPage(req, url);
        return manager.updateProject(decodeURIComponent(id), projectFrom(body));
      }
      case 'GET accounts':
        return manager.accountsEvent();
      case 'POST accounts': {
        const body = await readJson(req);
        // Ledung takes no sign-in tokens (issue #342): an account is a login folder, signed in with Claude Code's /login.
        if (body.token !== undefined || body.kind === 'token') {
          throw new HttpError(400, "Ledung doesn't take sign-in tokens. Add the account and sign in to it with Claude Code's own /login.");
        }
        return manager.addAccount({
          name: String(body.name ?? ''),
          configDir: typeof body.configDir === 'string' ? body.configDir : undefined,
          containerDir: typeof body.containerDir === 'string' ? body.containerDir : undefined,
        });
      }
      // The accounts for chats and new projects (issue #283): cookie and origin like every change.
      case 'POST account-choices':
        return manager.setAccountChoices(await readJson(req));
      // Check again on the sign-in banner (issue #333): runs Claude Code's own status, no tokens.
      // "Run claude update" (#540): the user's own Claude Code updates itself, from the page or a phone like any change
      // (sign-in cookie, Host and Origin); never from a manager's tools, which don't reach these routes.
      case 'POST claude-update':
        return manager.updateClaude('button');
      case 'POST signin-check':
        await manager.checkSignIns();
        return manager.accountsEvent();
      // Open folder (issue #414): opens Finder, Explorer or the like on the computer Ledung runs on, so only from
      // there and from its open page, never from a phone through the relay nor from a manager's tools.
      case 'POST accounts/:id/open-folder':
        this.requireLocal(req, 'Folders are opened');
        await this.requirePage(req, url);
        await this.openAccountFolder(manager.accountFolder(decodeURIComponent(id)));
        return { ok: true };
      // Open a terminal for me (#550): a terminal on the computer Ledung runs on, so only from its own screen (not a
      // phone on the local network nor through the relay), and only ever the sign-in command the page shows for that
      // account, made here from the account's name: the request names no command.
      case 'POST accounts/:id/open-terminal': {
        if (this.guard.isPublic(req) || !fromThisComputer(req)) throw new HttpError(403, 'A terminal is opened from the computer Ledung runs on.');
        await this.requirePage(req, url);
        const command = manager.signInTerminalFor(decodeURIComponent(id));
        if (!command) throw new UserError('There is no Claude Code here for a terminal to start: install it first, as Settings → Claude & usage → Accounts says.');
        let opened: { name: string; note?: string };
        try {
          opened = await (this.opts.openTerminal ?? openTerminal)(command);
        } catch (e) {
          throw new UserError(`Couldn't open a terminal: ${(e as Error).message}. Copy the command into one instead.`);
        }
        // What the page says after the click (#550): which terminal it was.
        return { ok: true, opened: opened.name, note: opened.note };
      }
      case 'POST accounts/:id/remove':
        // Says where it signed out, and where not because the folder is another login's too (review of #342, I3).
        return await manager.removeAccount(decodeURIComponent(id));
      case 'GET browse':
        return manager.browse(url.searchParams.get('path') || undefined);
      // The skill picker (#300): the user's own skills where a project's sessions run, and Settings' defaults.
      case 'GET skills':
        return manager.skillList(url.searchParams.get('project') || undefined);
      // Settings' session profiles (#298): where each comes from, and a workflow's file that can't be used.
      case 'GET profiles':
        return manager.profilesView();
      // Settings' Claude Code (#341): which program new sessions run, or why none can; the banner follows it.
      case 'GET claude-code':
        return manager.checkClaude();
      // Macros (issue #410): from the page only, so a session cannot put words in the person's chips.
      case 'POST macros':
        await this.requirePage(req, url);
        return manager.setMacros(await readJson(req));
      case 'POST skill-defaults':
        return manager.setSkillDefaults(await readJson(req));
      case 'GET containers':
        return manager.containers();
      case 'GET browse-container':
        return manager.browseContainer(url.searchParams.get('container') ?? '', url.searchParams.get('user') || undefined, url.searchParams.get('path') || undefined);
      case 'GET workflow-check':
        return manager.workflowCheck(url.searchParams.get('path') || undefined, url.searchParams.get('config') || undefined, url.searchParams.get('workflow') || undefined);
      case 'GET projects-folder':
        return { path: manager.projectsFolder };
      case 'POST projects-new': {
        const body = await readJson(req);
        // A task goes to the new project's manager as the user's words (requirePageForManager).
        // Settings that loosen the sensitive gate need the page and, through the public name, a signature (issue #107).
        if (manager.gateLoosens(null, (body.settings ?? {}) as Record<string, unknown>)) await this.requirePasskeyPage(req, url);
        else if (typeof body.task === 'string' && body.task.trim()) this.requireOpenPage(req);
        return manager.createProject({
          parent: typeof body.parent === 'string' ? body.parent : undefined,
          github: body.github === true,
          task: typeof body.task === 'string' ? body.task : undefined,
          settings: projectFrom((body.settings ?? {}) as Record<string, unknown>),
        });
      }
      // The workflow page (issue #310): the project's flow, read-only and only from inside its folders (src/sessions/flow-files.ts).
      // The sidebar's Workflow row (2026-11-04): which projects have a flow. Read-only, behind the same checks.
      case 'GET workflows':
        return manager.workflowsPresent();
      case 'GET projects/:id/flow':
        return manager.flowView(decodeURIComponent(id));
      // ledung#110 "Back to shared": the project's own flow.json and flows/ are removed. A change to what its manager
      // follows, so from the open page only, as the builder's save.
      case 'POST projects/:id/flow/:id':
      {
        // workflow-origin.md, section 4: "Not now" on "Record where this came from", from the open page.
        if (parts[3] === 'dismiss-origin') {
          this.requireOpenPage(req);
          return manager.dismissAdoptOrigin(decodeURIComponent(id));
        }
        if (parts[3] !== 'back-to-shared') throw new HttpError(404, 'Not found.');
        this.requireOpenPage(req);
        // The versions the page read, as a save gives them: a file changed since is never removed unseen (final review, 6).
        const body = await readJson(req);
        const versions = body.versions;
        if (!versions || typeof versions !== 'object' || Array.isArray(versions) || !Object.values(versions).every((v) => typeof v === 'string')) {
          throw new HttpError(400, 'Send the versions of the files the page read.');
        }
        return manager.backToSharedFlow(decodeURIComponent(id), versions as Record<string, string>);
      }
      // A run stopped from the Runs list (final review of part 3, finding 3): the person's, from the open page.
      case 'POST projects/:id/runs/:id/stop': {
        this.requireOpenPage(req);
        await manager.stopRunFromPage(decodeURIComponent(id), decodeURIComponent(parts[3] ?? ''));
        return;
      }
      // A step an outcome check refused, taken anyway (#497): the person's alone, from the open page; no session tool does it.
      case 'POST projects/:id/runs/:id/take': {
        this.requireOpenPage(req);
        await manager.takeRunAnyway(decodeURIComponent(id), decodeURIComponent(parts[3] ?? ''));
        return;
      }
      // A queued run started past its limit (part 3f): the person's alone, from the open page, as it starts sessions.
      case 'POST projects/:id/runs/:id/start': {
        this.requireOpenPage(req);
        await manager.startRunAnyway(decodeURIComponent(id), decodeURIComponent(parts[3] ?? ''));
        return;
      }
      // A manager's proposed workflow change (part 3e), for its review page: read like the flow.
      case 'GET projects/:id/proposals/:id':
        return manager.flowProposal(decodeURIComponent(id), Number(parts[3]));
      // Its runs through its flows (workflow part 3c), for the workflow page; the live connection sends changes.
      case 'GET projects/:id/runs':
        return manager.flowRunsOf(decodeURIComponent(id));
      // The builder saves (issue #311): only into the project's own .ledung/workflow, only the files the format knows,
      // each replacing the version the page read (src/sessions/flow-files.ts). A change like any other: the sign-in,
      // Host and Origin checks above, and through the public name an unlocked device. And the open page: what it
      // writes is what a manager is told to follow, so a script with the sign-in token alone can't rewrite it (#104 F1).
      case 'POST projects/:id/flow': {
        this.requireOpenPage(req);
        const body = await readJson(req, FLOW_SAVE_MAX_BODY);
        return manager.saveFlow(decodeURIComponent(id), body.files);
      }
      // Name colours (issue #83): the manager's and its sessions', from the manager's ⚙ menu.
      case 'POST projects/:id/colours': {
        const body = await readJson(req);
        return manager.setProjectColours(decodeURIComponent(id), { manager: body.manager, sessions: body.sessions });
      }
      // An Allow always rule removed (issue #225): it only takes a permission away, so the cookie and Origin of every
      // change. Rules are only ever added by the person's own answer to a refused call's question, which needs the page.
      case 'POST projects/:id/allowed-remove': {
        const body = await readJson(req);
        return manager.removeAllowedCall(decodeURIComponent(id), Number(body.id));
      }
      // The field a tracker tool's signature goes in (issue #513 part 3): a courtesy line, so the cookie and Origin of
      // every change, as the name colours.
      case 'POST projects/:id/tracker-field': {
        const body = await readJson(req);
        return manager.setTrackerField(decodeURIComponent(id), body.tool, body.field ?? null);
      }
      // A new name (issue #116): the user's alone, from the open page; no manager tool renames a project.
      case 'POST projects/:id/rename': {
        const body = await readJson(req);
        // Settings sent with it that open a locked project up or loosen the gate are passkey-only, as on their own
        // route (issue #313, self-check finding 1): a trusted computer's vouch is not enough for them.
        const sent = (body.settings ?? null) as Record<string, unknown> | null;
        const project = decodeURIComponent(id);
        if (sent && (manager.lockdownOpensUp(project, sent) || manager.gateLoosens(project, sent))) await this.requirePasskeyPage(req, url);
        else await this.requirePage(req, url);
        // The other settings come along, so a refused one leaves the name as it was (review-116 m1).
        return manager.renameProject(decodeURIComponent(id), body.name, body.settings ? projectFrom(body.settings as Record<string, unknown>) : undefined);
      }
      // The sidebar order (issue #88): not under projects/:id or sessions/:id, which a name or an id would match.
      case 'POST projects-order': {
        const body = await readJson(req);
        return manager.setProjectOrder(body.names);
      }
      case 'POST sessions-order': {
        const body = await readJson(req);
        manager.setSessionOrder(body.ids);
        return;
      }
      case 'POST projects/:id/remove':
        // Removing a locked project ends its lockdown too (issue #109).
        if (manager.lockdownOpensUp(decodeURIComponent(id), null)) await this.requirePasskeyPage(req, url);
        return manager.removeProject(decodeURIComponent(id));
      case 'POST projects/:id/manager': {
        // Always to a manager, as the user's words (requirePageForManager).
        this.requireOpenPage(req);
        const body = await readJson(req);
        // The page's agent choice for a manager it starts (#606).
        return manager.messageManager(decodeURIComponent(id), String(body.text ?? ''), this.typedOn(req), pageStartProvider(body));
      }
      // The message boards (docs/steps/message-board.md, "Per project"): the chip and each project's setting
      // (repo, allowlist, channels, front desk) with who has access to its repo. Behind the same checks as every route above.
      case 'GET board':
        return manager.boardStatus();
      // The Board view (read-only): stored threads and posts; it posts nothing and marks nothing read.
      case 'GET board-threads':
        return manager.requireBoards().viewThreads();
      case 'GET board-thread': {
        const repo = url.searchParams.get('repo');
        const thread = url.searchParams.get('id');
        if (!repo || !thread || thread.length > 100) throw new HttpError(400, 'Send repo (owner/name) and id (the thread).');
        return boardCall(async () => manager.requireBoards().viewThread(repo, thread));
      }
      case 'GET board-projects/:id/people':
        // repo: one of the project's boards (issue #755); none: its first.
        return boardCall(() => manager.requireBoards().people(decodeURIComponent(id), url.searchParams.get('repo') ?? undefined));
      // The repo picker (decision 2026-10-14): what the login can reach, who a board repo can be created under,
      // and the create itself, a POST that needs the page's explicit confirm. Only here: no manager tool calls these.
      case 'GET board-projects/:id/repos':
        return boardCall(() => manager.requireBoards().repoChoices(decodeURIComponent(id), url.searchParams.get('refresh') === '1'));
      case 'GET board-owners':
        return boardCall(() => manager.requireBoards().repoOwners());
      case 'POST board-repos': {
        const body = await readJson(req);
        if (typeof body.owner !== 'string' || typeof body.name !== 'string' || body.confirm !== true) {
          throw new HttpError(400, 'Send owner, name and confirm: true (creating a repository on GitHub needs your confirmation).');
        }
        return boardCall(() => manager.requireBoards().createRepo(body.owner as string, body.name as string, true));
      }
      case 'POST board-projects/:id': {
        const body = await readJson(req);
        const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');
        const board = (b: Record<string, unknown>): ProjectBoardInput | null => {
          const { enabled, repo, allow, channels, frontDesk } = b;
          if (typeof enabled !== 'boolean' || (repo !== null && typeof repo !== 'string') || !strings(allow) || !strings(channels) || typeof frontDesk !== 'boolean') return null;
          return { enabled, repo: repo as string | null, allow: allow as string[], channels: channels as string[], frontDesk };
        };
        const shape = 'enabled (true or false), repo (owner/name or null), allow (a list of logins), channels (a list of #names) and frontDesk (true or false)';
        // Several boards (issue #755): boards, a list of up to ten, each as one board was sent before.
        if (body.boards !== undefined) {
          const list = Array.isArray(body.boards) && body.boards.length <= MAX_PROJECT_BOARDS
            ? body.boards.map((b) => (b && typeof b === 'object' ? board(b as Record<string, unknown>) : null)) : null;
          if (!list || list.some((b) => !b)) throw new HttpError(400, `Send boards: a list of at most ${MAX_PROJECT_BOARDS} boards, each with ${shape}.`);
          return boardCall(async () => manager.requireBoards().setProjectBoards(decodeURIComponent(id), list as ProjectBoardInput[]));
        }
        const one = board(body);
        if (!one) throw new HttpError(400, `Send ${shape}.`);
        return boardCall(async () => manager.requireBoards().setProjectSetting(decodeURIComponent(id), one));
      }
      // Publishing usage to a shared repo (issue #363). Switching on, the key and removing a computer need the open page:
      // each sends something to GitHub or reveals the key.
      case 'GET usage-publish':
        return this.publisher().view();
      case 'POST usage-publish': {
        await this.requirePage(req, url);
        const body = await readJson(req);
        const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');
        if (typeof body.enabled !== 'boolean' || (body.repo !== null && typeof body.repo !== 'string')
          || (body.allAccounts !== undefined && typeof body.allAccounts !== 'boolean') || (body.accounts !== undefined && !strings(body.accounts))) {
          throw new HttpError(400, 'Send enabled (true or false), repo (owner/name or null), and optionally allAccounts (true or false) and accounts (a list of account names).');
        }
        return boardCall(() => this.publisher().configure({
          enabled: body.enabled as boolean, repo: body.repo as string | null,
          ...(body.allAccounts !== undefined ? { allAccounts: body.allAccounts as boolean } : {}), ...(body.accounts !== undefined ? { accounts: body.accounts as string[] } : {}),
        }));
      }
      case 'GET usage-publish-repos':
        return boardCall(() => manager.requireBoards().repoChoices('', url.searchParams.get('refresh') === '1'));
      case 'POST usage-key-reveal':
        await this.requirePage(req, url);
        return { key: this.publisher().key() };
      case 'POST usage-key': {
        await this.requirePage(req, url);
        const body = await readJson(req);
        if (body.fromLinked === true) {
          if (!(await this.publisher().takeLinkedKey())) throw new HttpError(400, 'No linked computer has a usage key, or none answered.');
        } else {
          await boardCall(async () => this.publisher().setKey(body.key));
        }
        return this.publisher().view();
      }
      case 'GET usage-shared':
        return this.publisher().shared(url.searchParams.get('fresh') === '1');
      case 'POST usage-shared-remove': {
        await this.requirePage(req, url);
        const body = await readJson(req);
        if (typeof body.id !== 'string' || body.confirm !== true) throw new HttpError(400, 'Send id and confirm: true (this removes a computer\'s usage from the repository).');
        return boardCall(() => this.publisher().removeStale(body.id as string));
      }
      // Machine resources (step 6).
      case 'GET machine':
        return manager.machine();
      // The Outbox (issue #513 part 4): what sessions posted outside, from Ledung's database and the stand-in's journals.
      case 'GET outbox':
        return manager.outboxView();
      // Away mode (issue #35): until HH:MM, allowing merge, dev ship, computer control (#328); again while away changes it; Back ends it.
      case 'POST away': {
        // It lets a manager's sensitive merges and dev ships through (#104).
        await this.requirePage(req, url);
        const body = await readJson(req);
        const allow = Array.isArray(body.allow) ? body.allow.filter((k): k is AwayKind => AWAY_KINDS.includes(k as AwayKind)) : AWAY_DEFAULT;
        return manager.setAway(String(body.until ?? ''), allow);
      }
      case 'DELETE away':
        manager.away.end();
        return;
      // Usage stops (issue #278): from the page only, so a session cannot raise or lift the stop that holds it.
      case 'POST usage-stops': {
        await this.requirePage(req, url);
        const body = await readJson(req);
        const percent = body.percent === null || body.percent === undefined || body.percent === '' ? null : Number(body.percent);
        return manager.setUsageStop(String(body.account ?? ''), String(body.kind ?? ''), percent);
      }
      // The Codex account (issue #580): from the open page only, as Claude accounts are.
      case 'GET codex':
        return manager.codexStatus();
      case 'POST codex-account': {
        await this.requirePage(req, url);
        return manager.addCodexAccount();
      }
      case 'POST codex-account-remove': {
        await this.requirePage(req, url);
        return manager.removeCodexAccount();
      }
      case 'POST codex-signin-check': {
        await this.requirePage(req, url);
        return manager.checkCodexSignIn();
      }
      case 'POST usage-lift': {
        await this.requirePage(req, url);
        const body = await readJson(req);
        return manager.liftUsageStop(String(body.account ?? ''), String(body.kind ?? ''));
      }
      // Resource limits (docs/steps/resource-limits.md, Security): set only from the open page, never by a session's
      // tool; acting on a job's processes also needs a signed request through the public name.
      case 'POST resource-limits': {
        await this.requirePage(req, url);
        const body = await readJson(req);
        manager.setResourceLimit(String(body.dim ?? ''), body.value);
        return;
      }
      case 'POST resource-settings': {
        await this.requirePage(req, url);
        manager.setResourceSettings(await readJson(req));
        return;
      }
      case 'POST resource-line/:id/start-now':
        await this.requirePage(req, url);
        manager.resourceStartNow(id);
        return;
      case 'POST jobs/:id/pause': {
        await this.requireSignedPage(req, url);
        const body = await readJson(req);
        return await manager.pauseJob(id, body.paused !== false);
      }
      case 'POST jobs/:id/stop':
        await this.requireSignedPage(req, url);
        return await manager.stopJob(id);
      case 'GET jobs/:id/reach':
        return await manager.jobReach(id);
      case 'GET job-kinds':
        return { kinds: manager.jobKinds(), commands: manager.heavyCommands() };
      case 'POST job-kinds-forget': {
        await this.requirePage(req, url);
        const body = await readJson(req);
        manager.forgetJobKind(String(body.project ?? ''), String(body.kind ?? ''));
        return;
      }
      case 'POST sessions/:id/priority': {
        const body = await readJson(req);
        manager.setPriority(id, String(body.priority ?? '') as Priority, null, manager.userName);
        return;
      }
      // A name of the user's own for any session (issue #223): the sign-in and origin, like every change; no tool renames.
      case 'POST sessions/:id/rename': {
        const body = await readJson(req);
        return manager.renameSession(id, body.title);
      }
      case 'POST sessions/:id/pause': {
        const body = await readJson(req);
        manager.setPaused(id, body.paused !== false);
        return;
      }
      case 'POST sessions/:id/cancel-clear':
        manager.cancelClear(id);
        return;
      case 'POST sessions/:id/start-now':
        manager.startNow(id);
        return;
      // Switch now, or Try again after a failed one (issue #395).
      case 'POST sessions/:id/account-switch': {
        const body = await readJson(req);
        await manager.accountSwitchAction(id, body.action);
        return;
      }
      case 'GET sessions/:id/turns':
        return store.turnResources({ sessionId: id }).map((t) => capTurnCores(t, os.cpus().length));
      case 'GET typical-costs': {
        const days = Math.min(365, Math.max(1, Number(url.searchParams.get('days')) || 30));
        return typicalCosts(store.turnResources({ since: Date.now() - days * 86400000, role: 'session' }), os.cpus().length);
      }
      case 'GET sessions/:id/file':
        return manager.readFile(id, url.searchParams.get('path') ?? '', paneFolder(url));
      // The Files pane (issue #225, a test feature): read-only, behind the same sign-in and Host check as the file viewer.
      case 'GET sessions/:id/folders':
        return manager.paneFolders(id);
      case 'GET sessions/:id/tree':
        return manager.listFolder(id, paneFolder(url) ?? 'session', url.searchParams.get('path') ?? '');
      case 'GET sessions/:id/changes':
        return manager.changes(id);
      // Line comments are the user's words: to a manager (or answering a manager's review) they need the open page.
      case 'POST sessions/:id/line-comments': {
        this.requirePageForManager(req, manager.lineCommentsTarget(id).to);
        const body = await readJson(req);
        return manager.sendLineComments(id, body);
      }
      // One whole question (issue #306): older Waiting for you history comes light, and the page asks when it opens one.
      case 'GET questions/:id':
        return manager.question(Number(id));
      // A review's text file (docs/steps/pr-review.md): only one the review names, read-only.
      case 'GET questions/:id/evidence/:id':
        return manager.readEvidenceText(Number(id), /^\d+$/.test(parts[3] ?? '') ? Number(parts[3]) : -1);
      case 'POST sessions': {
        const body = await readJson(req);
        // A manager's first message is the user's words (requirePageForManager).
        if (body.role === 'manager' && typeof body.text === 'string' && body.text.trim()) this.requireOpenPage(req);
        return manager.start(String(body.project ?? ''), typeof body.text === 'string' ? body.text : undefined, {
          role: body.role === 'manager' ? 'manager' : 'session',
          // The page's New session choice; left out: the project's (#20).
          profile: typeof body.profile === 'string' && body.profile ? body.profile : undefined,
          provider: pageStartProvider(body),
          // Typed here: it can name a manager's Settings action (issue #263); through the public name, back an order (#765).
          here: this.typedOn(req),
        });
      }
      // Chats (issue #211): sessions with no project. Taking a pattern out of their sensitive list is the user's
      // alone, from the open page, like a project's (issue #107); adding one, or starting a chat, needs the cookie.
      case 'GET chats':
        return manager.chats();
      case 'POST chats': {
        const body = await readJson(req);
        if (manager.chatsLoosen(body)) await this.requirePasskeyPage(req, url);
        return manager.updateChats(body);
      }
      // Their name colour (issue #222), one for all chats: checked like a project's (#83), cookie and origin.
      case 'POST chats-colour': {
        const body = await readJson(req);
        return manager.setChatsColour(body.colour);
      }
      // The model new chats start on (issue #868): cookie and origin like every change.
      case 'POST chats-model':
        return manager.setChatsModel((await readJson(req)).model);
      // A computer tab's name and colour (issue #240): cookie and origin like every change; only computer colours.
      case 'POST computers':
        return this.editComputer(await readJson(req));
      // The first start and the Ledung Helper (docs/steps/ledung-helper.md): cookie and origin like every change; what
      // reaches the helper is guarded as what reaches a manager (the open page's key).
      case 'GET helper':
        return manager.helperInfo();
      case 'POST setup-claude':
        return manager.claudeCheck();
      // The setup's check of every agent (issue #612): Claude Code and Codex, and which could run a session now.
      case 'POST setup-agents':
        return manager.agentsCheck();
      case 'POST setup': {
        const body = await readJson(req);
        // Starting the helper sends it Ledung's first message: from the open page, as a message to it would be.
        // The name and the marks too: the name goes into every session's instructions (review of part 2, finding 1).
        // Switching Codex on writes the config file (issue #612): from the open page, as the config file's own editor.
        if (body.action === 'claude' || body.action === 'again' || body.action === 'name' || body.action === 'mark' || body.action === 'codex-on' || body.action === 'forms') this.requireOpenPage(req);
        return manager.setupAction(body.action, { step: body.step, mark: body.mark, name: body.name });
      }
      case 'POST helper-open': {
        this.requireOpenPage(req);
        const text = (await readJson(req)).text;
        if (text !== undefined && (typeof text !== 'string' || text.length > 2000)) throw new HttpError(400, 'The text is a message of at most 2000 characters.');
        return manager.openHelper(text);
      }
      case 'POST helper-card-answered': {
        const body = await readJson(req);
        this.requirePageForManager(req, String(body.session ?? ''));
        manager.noteCardAnswered(String(body.session ?? ''), body.message);
        return { ok: true };
      }
      case 'POST helper-model':
        return manager.setHelperModel((await readJson(req)).model);
      case 'POST chats-new': {
        const body = await readJson(req);
        const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
        return manager.startChat({
          folder: text(body.folder), model: text(body.model), profile: text(body.profile), text: text(body.text),
          // As sent: anything but a level's name is refused by startChat, not dropped (issue #202).
          effort: body.effort,
          permissionMode: text(body.permissionMode) as PermissionMode | undefined,
          // New chat's account (issue #119): checked against the known ones by name, never a token.
          account: body.account,
          // Its agent (issue #612), always named by the page, as a project's New session (pageStartProvider).
          provider: pageStartProvider(body),
        });
      }
      case 'POST sessions/:id/messages': {
        this.requirePageForManager(req, id);
        const body = await readJson(req);
        // Typed here, not through the public name: it can name a manager's Settings action (issue #263, Martin's b on
        // question #447). Either way it is the person's, typed on the page, and can back an order (issue #765).
        const send = () => manager.send(id, String(body.text ?? ''), this.typedOn(req), body.images);
        // The page names each message, so one it sends again because no answer came arrives once (issue #922).
        if (body.sendId === undefined) await send();
        else if (typeof body.sendId === 'string' && SEND_ID.test(body.sendId)) return { already: await this.sendOnce.once(id, body.sendId, send) };
        else throw new HttpError(400, 'A send\'s id is 32 hex characters.');
        return;
      }
      // An image for the message box's next message (issue #128): the bytes alone, one per request, checked again by
      // their first bytes and size in the manager. Never SVG or anything else a browser could run. Through the public name
      // it needs the unlocked device, never a signature: one would be checked over the first MB only and refused.
      case 'POST sessions/:id/images': {
        this.requirePageForManager(req, id);
        const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
        if (!CHAT_IMAGE_TYPES.includes(type)) throw new HttpError(415, 'Only PNG, JPEG, GIF and WebP images can be sent.');
        if (Number(req.headers['content-length'] ?? 0) > MAX_CHAT_IMAGE_BYTES) throw new HttpError(413, 'The image is too large.');
        return manager.uploadImage(id, await readBody(req, MAX_CHAT_IMAGE_BYTES));
      }
      // A file dropped in the message box that isn't an image Ledung sends (issue #339): its bytes alone, its name in the
      // query, saved in the session's folder under .ledung/drops by a name Ledung makes plain; the message names it.
      // The image route's locks: the open page for a manager, and through the public name the unlocked device, never a
      // signature (one would be checked over the first MB only and refused). Too large or a container project is
      // refused before the bytes are read.
      case 'POST sessions/:id/drops': {
        this.requirePageForManager(req, id);
        const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
        if (type !== 'application/octet-stream') throw new HttpError(415, 'Send the file as application/octet-stream.');
        if (Number(req.headers['content-length'] ?? 0) > MAX_DROP_BYTES) throw new HttpError(413, DROP_TOO_LARGE);
        manager.dropCheck(id);
        const name = url.searchParams.get('name') ?? '';
        let bytes: Buffer;
        try {
          bytes = await readBody(req, MAX_DROP_BYTES);
        } catch (e) {
          throw e instanceof HttpError && e.status === 413 ? new HttpError(413, DROP_TOO_LARGE) : e;
        }
        return manager.saveDrop(id, name, bytes);
      }
      // A "!" command from the message box (issue #212). People only: no tool reaches these routes.
      case 'GET sessions/:id/shell-check':
        return manager.shellCheck(id, url.searchParams.get('command') ?? '');
      case 'POST sessions/:id/shell': {
        // It runs a command on this computer or in a container: the open page, and through the public name an
        // unlocked device and a passkey signature for each command (decision 2 of #212, Martin 2026-10-18 18:09).
        // A signed request alone passes requireUnlocked, so the unlock is checked here as well.
        const device = this.guard.isPublic(req) ? this.guard.deviceOf(req) : null;
        if (device && this.passkeys?.unlockedUntil(device.id) === null) throw new HttpError(403, this.lockedWords(device));
        await this.requirePage(req, url);
        const body = await readJson(req);
        await manager.runShell(id, String(body.command ?? ''), body.confirmed === true);
        return;
      }
      case 'POST sessions/:id/shell-stop':
        return manager.stopShell(id);
      // Locked secrets (issue #468). The list is a read: names and lifetimes, never a value.
      case 'GET sessions/:id/secrets':
        return manager.secretList(id);
      case 'POST sessions/:id/secrets': {
        // A value for a session's commands, as a "!" command is one: the open page, and through the public name an
        // unlocked device and a passkey signature for each one (the sensitive changes' rules, decision 2 of #212).
        await this.requireSignedPage(req, url);
        const body = await readJson(req);
        return manager.addSecret(id, String(body.name ?? ''), typeof body.value === 'string' ? body.value : '', String(body.lifetime ?? '') as SecretLifetime);
      }
      case 'POST sessions/:id/secret-edit': {
        // A new name or lifetime can take a value to the project's other sessions: the same rules as locking one.
        await this.requireSignedPage(req, url);
        const body = await readJson(req);
        return manager.editSecret(id, String(body.secret ?? ''), {
          name: typeof body.name === 'string' ? body.name : undefined,
          lifetime: typeof body.lifetime === 'string' ? body.lifetime as SecretLifetime : undefined,
        });
      }
      case 'POST sessions/:id/secret-remove': {
        // Removing is always safe: the sign-in and Ledung's own origin, like every change.
        const body = await readJson(req);
        await manager.removeSecret(id, String(body.secret ?? ''));
        return;
      }
      case 'POST sessions/:id/permission-mode': {
        const body = await readJson(req);
        await manager.setPermissionMode(id, String(body.mode ?? ''));
        return;
      }
      // The sidebar menu's Change model (2026-11-06): the sign-in, Host and Origin checks like every change.
      case 'POST sessions/:id/model': {
        const body = await readJson(req);
        // null is the project's default; left out is no choice at all, not a reset.
        if (!('model' in body)) throw new HttpError(400, "Send model: opus, sonnet, haiku or null for the project's default.");
        return manager.setModel(id, body.model);
      }
      // The sidebar menu's Effort (issue #202): as the model's, with the same checks.
      case 'POST sessions/:id/effort': {
        const body = await readJson(req);
        if (!('effort' in body)) throw new HttpError(400, `Send effort: ${EFFORT_LEVELS.join(', ')} or null for the project's default.`);
        return manager.setEffort(id, body.effort);
      }
      case 'POST sessions/:id/interrupt':
        return manager.interrupt(id);
      // Its MCP servers, and restarting one it already has (issue #118).
      case 'GET sessions/:id/mcp':
        return manager.mcpServers(id);
      case 'POST sessions/:id/mcp-reconnect': {
        const body = await readJson(req);
        return manager.reconnectMcp(id, String(body.name ?? ''));
      }
      case 'POST sessions/:id/stop':
        return manager.stop(id);
      case 'POST sessions/:id/resume':
        return manager.resume(id);
      // Start a new manager in place of one whose conversation is gone (#810): a manager's, so the page key too.
      case 'POST sessions/:id/new-manager':
        this.requirePageForManager(req, id);
        return manager.newManager(id);
      case 'POST sessions/:id/archive':
        return manager.archive(id);
      case 'POST sessions/:id/unarchive':
        return manager.unarchive(id);
      case 'POST questions/:id/answer': {
        // An answer to a question about a sensitive request decides that request (issue #51).
        const question = store.getQuestion(Number(id));
        const about = question?.aboutRequest;
        // A sensitive one is signed for itself; else, to a manager, the page key alone (issue #192). Ledung's question
        // about a refused call too: its Allow once lets that call through, past the sensitive list (issue #104, review finding 1).
        // A question about an order (issue #105) as well: Confirm or Keep puts the person's order in force; so does the
        // confirm option of a question that showed the exact command (order_command, Ledung question #1290 "a"; order_commands, issue #815).
        if ((about && store.getPermission(about)?.sensitive) || question?.details?.refusal || question?.details?.order || askedOrders(question?.details)) await this.requirePage(req, url);
        else this.requirePageForManager(req, question?.sessionId);
        const body = await readJson(req);
        // A request page's answer comes as its parts (issue #502); Ledung writes the text from them.
        const answerParts = body.parts && typeof body.parts === 'object' && !Array.isArray(body.parts) ? body.parts as AnswerParts : null;
        return manager.answerQuestion(Number(id), String(body.answer ?? ''), !this.guard.isPublic(req), answerParts);
      }
      // A request's draft (issue #502, D4): kept in Ledung so it follows the person between devices, and only for a
      // request, which never carries a permission (design section 8). Read like the questions it belongs to, with the
      // sign-in cookie (the page sends its key only on changes: acceptance round 1 found the read refused); written under
      // the same rules as answering.
      case 'GET questions/:id/draft':
      case 'POST questions/:id/draft': {
        const question = store.getQuestion(Number(id));
        if (!question || !isRequest(question)) throw new HttpError(404, 'No such request.');
        if (method === 'GET') return store.requestDraft(question.id) ?? { data: null, at: null };
        this.requirePageForManager(req, question.sessionId);
        const body = await readJson(req);
        const text = JSON.stringify(body.data ?? null);
        if (text.length > 200_000) throw new HttpError(413, 'The draft is too large.');
        // `base` is the version the page last read: a save over a newer one is refused with that one, which the page lays
        // its own changes over, part by part (acceptance round 2). A page from an earlier release sends none.
        const base = typeof body.base === 'number' || body.base === null ? body.base as number | null : undefined;
        const at = store.saveRequestDraft(question.id, body.data ?? null, base);
        if (at === false) throw new HttpError(409, 'This request is no longer open.');
        if (at === 'stale') return { ok: false, stale: true, ...(store.requestDraft(question.id) ?? { data: null, at: null }) };
        // Every open page of it reads the new version at once: only the number and time go out, never the draft.
        this.broadcast({ type: 'requestDraft', questionId: question.id, at });
        return { ok: true, at };
      }
      // Orders on record (issue #105): the person cancels one on the page. It only takes a permission away.
      case 'POST orders/:id/cancel':
        try {
          return manager.orders.cancel(Number(id));
        } catch (e) {
          // No such order, or already finished: the person's mistake, not Ledung's.
          throw new HttpError(400, (e as Error).message);
        }
      // Ask about this (issue #575, docs/steps/side-chat.md): a question's side chat, read with the sign-in like the question.
      // Sending a message, or asking for the answer, needs Ledung's open page: the words are the person's and the fork reads
      // project files on their plan.
      case 'GET questions/:id/side-chat':
        return sideChat(() => manager.sideChats.info(Number(id)));
      case 'POST questions/:id/side-chat': {
        this.requireOpenPage(req);
        const body = await readJson(req);
        return sideChat(() => manager.sideChats.send(Number(id), String(body.text ?? ''), body.again === true));
      }
      // Use as answer (issue #713): the fork writes the answer, which the page puts into the question's form; nothing is sent.
      case 'POST questions/:id/side-answer':
        this.requireOpenPage(req);
        return sideChat(() => manager.sideChats.answer(Number(id)));
      case 'POST questions/:id/withdraw':
        manager.withdrawQuestion(Number(id));
        return;
      // "Dismiss these" under Possibly no longer needed (issue #548): closes refusal questions only; it allows nothing.
      case 'POST questions/:id/dismiss':
        manager.dismissRefusal(Number(id));
        return;
      // The session's "N refused calls" list (issue #548).
      case 'GET sessions/:id/refused-calls':
        return manager.refusedCalls(id);
      case 'POST restart':
        if (!this.opts.onRestart) throw new HttpError(404, 'Restarting is not available.');
        // Answer first; the restart closes this server.
        setTimeout(() => this.opts.onRestart?.(), 100);
        return;
      // Stop Ledung (issue #456): only from this computer, whose icon or `ledung` starts it again; a phone or another
      // computer could stop it but never start it. The cookie and Origin as for every change; `ledung stop` sends both.
      case 'POST stop':
        this.requireLocal(req, 'Ledung is stopped');
        if (!fromThisComputer(req)) throw new HttpError(403, 'Ledung is stopped on the computer it runs on.');
        if (!this.opts.onStop) throw new HttpError(404, 'Stopping is not available.');
        // Answer first; stopping closes this server.
        setTimeout(() => this.opts.onStop?.(), 100);
        return;
      // Shortcuts on this computer's Desktop, Start menu or Applications (issue #415): only from a page on this computer
      // itself, not a phone or another computer on the network, and changes only from the open page.
      case 'GET shortcuts':
        this.requireThisComputer(req);
        return this.shortcuts().view();
      case 'POST shortcuts': {
        this.requireThisComputer(req);
        await this.requirePage(req, url);
        const action = (await readJson(req)).action;
        if (action !== 'add' && action !== 'remove' && action !== 'decline' && action !== 'sign-in-on' && action !== 'sign-in-off') {
          throw new HttpError(400, 'The action is add, remove or decline, or sign-in-on or sign-in-off for the start at sign-in.');
        }
        try {
          const view = await this.shortcuts().act(action);
          // Answering the shortcuts question finishes the setup's step (ledung-helper.md).
          manager.noteSetupFacts();
          return view;
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      }
      // Ledung's tray icon (issue #347) shows on this computer's screen, so only its own page switches it.
      case 'GET tray':
        this.requireScreen(req);
        return this.tray().view();
      // "Open in the Ledung app" in a browser on this computer (#409): the app opens on this computer's screen, so only
      // a page on that screen asks for it, never one from the network or through the public name.
      case 'POST open-desktop-app': {
        // Both checks: through the relay a request arrives from loopback too, so "this computer" alone lets a phone in.
        if (this.guard.isPublic(req) || !fromThisComputer(req)) throw new HttpError(403, 'The desktop app is opened on the computer Ledung runs on.');
        await this.requirePage(req, url);
        if (!this.opts.openDesktopApp) throw new HttpError(404, 'The desktop app is not available.');
        const failed = await this.opts.openDesktopApp();
        if (failed !== null) throw new HttpError(409, failed);
        return { ok: true };
      }
      case 'POST tray': {
        this.requireScreen(req);
        await this.requirePage(req, url);
        const on = (await readJson(req)).on;
        if (typeof on !== 'boolean') throw new HttpError(400, '"on" is true or false.');
        try {
          return this.tray().set(on);
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      }
      case 'GET update':
        return this.updater().view();
      case 'POST update-check':
        return this.updater().checkForUpdates();
      case 'POST update':
        return this.updater().runUpdate();
      // Settings → About's Public / Dev (#461): guarded as the update it steers (sign-in, origin, an unlocked device).
      case 'POST update-channel': {
        const channel = (await readJson(req)).channel;
        if (channel !== 'public' && channel !== 'dev') throw new HttpError(400, 'The channel is public or dev.');
        try {
          return this.updater().setChannel(channel);
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      }
      // The anonymous daily check-in (#220): the notice's OK and the Settings switch, from the open page.
      case 'GET checkin':
        return this.checkIn().view();
      case 'POST checkin': {
        await this.requirePage(req, url);
        const action = (await readJson(req)).action;
        if (action !== 'on' && action !== 'off' && action !== 'seen') throw new HttpError(400, 'The action is on, off or seen.');
        const view = this.checkIn().act(action);
        // Answering the notice finishes the setup's step (ledung-helper.md).
        manager.noteSetupFacts();
        return view;
      }
      case 'POST certificate-check':
        if (this.opts.onCertificateCheck) this.opts.onCertificateCheck();
        else if (!this.remoteLink?.checkNow()) throw new HttpError(404, 'This Ledung gets no certificate by ACME.');
        return;
      // Join with a code and Leave this relay (issue #237): this computer's alone, from its open page, like pairing.
      case 'GET remote-link':
        this.requireLocal(req);
        return { source: this.remoteLink?.source() ?? null, publicName: this.publicName };
      case 'POST remote-join': {
        this.requireLocal(req);
        await this.requirePage(req, url);
        if (!this.remoteLink) throw new HttpError(404, 'Joining a relay is not available.');
        const { code } = await readJson(req);
        if (typeof code !== 'string' || !code.trim()) throw new HttpError(400, 'Paste the join code.');
        try {
          return await this.remoteLink.join(code);
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      }
      // Settings → Relay on the relay admin's Ledung (issue #237): local only but I added it (#420), and every change from
      // the open page.
      // The admin key and the Cloudflare token never leave the data folder: the view carries a hash and a yes/no.
      case 'GET relay-admin':
        this.requireLocal(req);
        return this.relayAdmin().view();
      case 'POST relay-admin': {
        this.requireLocal(req);
        await this.requirePage(req, url);
        const body = await readJson(req);
        return adminCall(() => this.relayAdmin().update({ relay: body.relay, cloudflareToken: body.cloudflareToken }));
      }
      case 'POST relay-admin-key':
        this.requireLocal(req);
        await this.requirePage(req, url);
        return this.relayAdmin().makeKey();
      case 'GET relay-computers':
        this.requireLocal(req);
        return adminCall(() => this.relayAdmin().list());
      // Bytes per owner and their monthly caps (issue #161), from and on the relay.
      case 'GET relay-owners':
        this.requireLocal(req);
        return adminCall(() => this.relayAdmin().owners());
      case 'POST relay-owners/:id/cap': {
        this.requireLocal(req);
        await this.requirePage(req, url);
        const body = await readJson(req);
        return adminCall(() => this.relayAdmin().setCap(decodeURIComponent(id), body.cap ?? null));
      }
      case 'POST relay-invite': {
        this.requireLocal(req);
        await this.requirePage(req, url);
        const body = await readJson(req);
        return adminCall(() => this.relayAdmin().invite(body.owner, body.name));
      }
      case 'POST relay-invites/:id/revoke':
        this.requireLocal(req);
        await this.requirePage(req, url);
        return adminCall(() => this.relayAdmin().revokeInvite(decodeURIComponent(id)));
      case 'POST relay-computers/:id/approve':
        this.requireLocal(req);
        await this.requirePage(req, url);
        return adminCall(() => this.relayAdmin().approve(decodeURIComponent(id)));
      // I added it through the public name too (issue #420; Martin, 2026-11-19, Ledung question #615 "a"): with the open
      // page and, there, this request signed by the passkey or a trusted computer's own screen (#313), as the pairing
      // card's Remove device (#412). It only tells the relay a record is in place; Approve, which writes one, stays here.
      case 'POST relay-computers/:id/added':
        await this.requirePage(req, url);
        return adminCall(() => this.relayAdmin().markAdded(decodeURIComponent(id)));
      case 'POST remote-leave':
        this.requireLocal(req);
        await this.requirePage(req, url);
        if (!this.remoteLink) throw new HttpError(404, 'Leaving a relay is not available.');
        try {
          this.remoteLink.leave();
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
        return;
      case 'POST permissions/:id': {
        if (store.getPermission(id)?.sensitive) await this.requirePage(req, url);
        const body = await readJson(req);
        const decision: PermissionDecision = {
          behavior: body.behavior === 'allow' ? 'allow' : 'deny',
          // Without it "Allow for this session" was saved and applied as once (#170).
          scope: body.scope === 'session' ? 'session' : 'once',
          message: typeof body.message === 'string' ? body.message : undefined,
          answers: isStringRecord(body.answers) ? body.answers : undefined,
        };
        manager.decide(id, decision);
        return;
      }
      default:
        throw new HttpError(404, 'Unknown API route.');
    }
  }

  private requirePush(): Push {
    if (!this.push) throw new HttpError(404, 'Push notifications are not available.');
    return this.push;
  }

  private relayAdmin(): RelayAdmin {
    if (!this.opts.relayAdmin) throw new HttpError(404, 'Relay admin is not available.');
    return this.opts.relayAdmin;
  }

  private shortcuts(): Shortcuts {
    if (!this.opts.shortcuts) throw new HttpError(404, 'Shortcuts are not available.');
    return this.opts.shortcuts;
  }

  /** A page opened on this computer itself: not through the public name, nor from another computer on the network. */
  private requireThisComputer(req: IncomingMessage): void {
    this.requireLocal(req, 'Shortcuts are made');
    if (!fromThisComputer(req)) throw new HttpError(403, 'Shortcuts are made in Settings on the computer Ledung runs on.');
  }

  private tray(): TraySwitch {
    if (!this.opts.tray) throw new HttpError(404, 'The tray icon is not available.');
    return this.opts.tray;
  }

  /** A page on this computer itself, for what shows on its screen (the tray icon). */
  private requireScreen(req: IncomingMessage): void {
    this.requireLocal(req, "Ledung's icon is switched");
    if (!fromThisComputer(req)) throw new HttpError(403, "Ledung's icon is switched in Settings on the computer Ledung runs on.");
  }

  private checkIn(): CheckIn {
    if (!this.opts.checkIn) throw new HttpError(404, 'The check-in is not available.');
    return this.opts.checkIn;
  }

  private updater(): Updater {
    if (!this.opts.updater) throw new HttpError(404, 'Updating is not available.');
    return this.opts.updater;
  }

  private async serveStatic(pathname: string, req: IncomingMessage, res: ServerResponse, signedIn: boolean, remote: boolean): Promise<void> {
    const root = path.resolve(this.webRoot);
    let file = path.resolve(root, '.' + decodeURIComponent(pathname));
    if (!file.startsWith(root + path.sep) && file !== root) throw new HttpError(404, 'Not found.');
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      // The page itself is only served to a signed-in browser; its assets are not secret.
      if (!signedIn) {
        res.writeHead(401, { ...this.headersFor(res), 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>${SMALL_PAGE_HEAD}<title>Ledung</title><div style="max-width:30em;margin:2em auto">${remote ? NOT_PAIRED_PAGE : NOT_SIGNED_IN_PAGE}</div>`);
        return;
      }
      file = path.join(root, 'index.html');
      if (!fs.existsSync(file)) throw new HttpError(500, 'The page has not been built. Run "npm run build".');
    }
    const type = CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
    // Issue #229: hashed assets are kept by the browser for good; everything else stays no-store, as the headers say.
    const headers: Record<string, string | number> = {
      ...this.headersFor(res),
      'Content-Type': type,
      ...(isHashedAsset(root, file) ? { 'Cache-Control': IMMUTABLE } : {}),
    };
    if (compressible(file)) {
      headers.Vary = 'Accept-Encoding';
      const encoding = pickEncoding(req.headers['accept-encoding']);
      if (encoding) {
        const bytes = await this.packedFiles.get(file, encoding);
        res.writeHead(200, { ...headers, 'Content-Encoding': encoding, 'Content-Length': bytes.length });
        res.end(bytes);
        return;
      }
    }
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  }

  /**
   * A video's or an audio file's bytes, the whole file or the one range the player asked for (issues #520, #569): a
   * <video> or <audio> starts with "bytes=0-" and asks again from wherever the person seeks, so a large file starts at
   * once and a seek reads only from there. A request the player drops (it does on every seek) stops the read.
   */
  private async serveMedia(req: IncomingMessage, res: ServerResponse, media: ProjectMedia, download = false): Promise<void> {
    const range = byteRange(req.headers.range, media.size);
    // A download keeps the file's own name, written so no character of it can end the header (RFC 6266, RFC 5987).
    const name = path.basename(media.path);
    const disposition = download ? { 'Content-Disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}` } : {};
    const base = { ...this.headersFor(res), 'Content-Type': media.type, 'Accept-Ranges': 'bytes', ...disposition };
    if (range === 'unsatisfiable') {
      res.writeHead(416, { ...base, 'Content-Range': `bytes */${media.size}`, 'Content-Length': '0' });
      res.end();
      return;
    }
    const { start, end } = range === 'whole' ? { start: 0, end: media.size - 1 } : range;
    res.writeHead(range === 'whole' ? 200 : 206, {
      ...base,
      'Content-Length': String(end - start + 1),
      ...(range === 'whole' ? {} : { 'Content-Range': `bytes ${start}-${end}/${media.size}` }),
    });
    if (end < start) {
      res.end();
      return;
    }
    const audio = media.type.startsWith('audio/');
    if (range !== 'whole' && !audio && !exercised520) {
      exercised520 = true;
      exercisedLine('EXERCISED #520 project video streamed by Range (206)');
    }
    // A failed read after the head went out can only cut the answer short; pipeline ends both sides either way.
    await pipeline(folderFs.createReadStream(media.real, { start, end }), res).catch(() => {});
  }

  /**
   * A session's HTML page (issue #683) with pageHeaders, never Ledung's own headers. A file it can't show (outside the
   * folder, not a page) is said in plain text under the same headers, so the frame shows the sentence; Ledung's own
   * headers would forbid the frame and leave it blank.
   */
  private servePage(res: ServerResponse, read: () => { path: string; bytes: Buffer }): void {
    const headers = pageHeaders(this.publicResponses.has(res) ? this.frames.ancestors : []);
    let found: { path: string; bytes: Buffer };
    try {
      found = read();
    } catch (e) {
      const status = e instanceof HttpError ? e.status : e instanceof UserError ? 400 : unanswered(e) ? 503 : 500;
      if (status === 500) console.error(e);
      const said = Buffer.from(e instanceof Error ? e.message : String(e));
      res.writeHead(status, { ...headers, 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': said.length });
      res.end(said);
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': found.bytes.length });
    res.end(found.bytes);
  }

  /** The security headers for this response: through the public name, the other computers' pages may frame it. */
  private headersFor(res: ServerResponse): Record<string, string> {
    return this.publicResponses.has(res) ? this.publicHeaders : this.headers;
  }

  /**
   * A JSON answer. One above PACK_MIN_BYTES goes compressed when the request takes it (issue #330); the same JSON
   * either way, and the headers are the same apart from the encoding. Never fails: if compressing does, it goes plain.
   */
  private async json(res: ServerResponse, status: number, body: unknown): Promise<void> {
    const data = Buffer.from(JSON.stringify(body));
    const headers = { ...this.headersFor(res), 'Content-Type': 'application/json', Vary: 'Accept-Encoding' };
    const encoding = data.length >= PACK_MIN_BYTES ? pickEncoding(res.req.headers['accept-encoding']) : null;
    if (encoding) {
      const packed = await packAnswer(data, encoding).catch(() => null);
      // The client may have gone while it was compressed.
      if (res.destroyed) return;
      if (packed) {
        res.writeHead(status, { ...headers, 'Content-Encoding': encoding, 'Content-Length': packed.length });
        res.end(packed);
        return;
      }
    }
    res.writeHead(status, headers);
    res.end(data);
  }

  private fail(res: ServerResponse, e: unknown): void {
    const status = e instanceof HttpError ? e.status : e instanceof UserError ? 400 : unanswered(e) ? 503 : 500;
    if (status === 500) console.error(e);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    void this.json(res, status, { error: e instanceof Error ? e.message : String(e) });
  }
}

/** A request's body, read once: the passkey check hashes the very bytes the route then parses. */
const bodies = new WeakMap<IncomingMessage, Promise<Buffer>>();
/** The EXERCISED line of Project-Ledung#467, once per run. */
let badPathTraced = false;
/** The request's URL, or null for a path that doesn't parse, which is refused with a 400 before any other check (Project-Ledung#467). */
function requestUrl(req: IncomingMessage): URL | null {
  const url = URL.parse(req.url ?? '/', 'http://127.0.0.1');
  if (!url && !badPathTraced) {
    badPathTraced = true;
    exercisedLine('EXERCISED #467 refused a request path that does not parse');
  }
  return url;
}

/** How much may wait to go out on one side before the other is held (issue #937). */
const CARRY_HIGH_WATER = 4 * 1024 * 1024;

/** Passes one WebSocket's messages on to another, and its close with the words (issue #937). */
function carry(from: WebSocket, to: WebSocket): void {
  let waiting: NodeJS.Timeout | null = null;
  from.on('message', (data: Buffer, binary: boolean) => {
    if (to.readyState !== to.OPEN) return;
    to.send(data, { binary });
    if (waiting || to.bufferedAmount <= CARRY_HIGH_WATER) return;
    from.pause();
    waiting = setInterval(() => {
      if (to.readyState === to.OPEN && to.bufferedAmount > CARRY_HIGH_WATER / 2) return;
      clearInterval(waiting!);
      waiting = null;
      from.resume();
    }, 20);
  });
  from.once('close', (code: number, why: Buffer) => {
    if (waiting) clearInterval(waiting);
    // A held side reads nothing, so it would not see the close through.
    to.resume();
    // Only an application's own codes may be sent on; the rest are said as a plain end.
    if (to.readyState === to.CONNECTING) to.terminate();
    else if (code >= 4000) to.close(code, why);
    else to.close();
  });
}

/** A request from this computer itself (loopback), not from another one on the local network (issue #415). */
function fromThisComputer(req: IncomingMessage): boolean {
  const from = req.socket.remoteAddress ?? '';
  return from === '::1' || from.startsWith('127.') || from.startsWith('::ffff:127.');
}

function readBody(req: IncomingMessage, limit = MAX_BODY): Promise<Buffer> {
  let body = bodies.get(req);
  if (!body) {
    body = (async () => {
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > limit) throw new HttpError(413, 'Request too large.');
        chunks.push(chunk as Buffer);
      }
      return Buffer.concat(chunks);
    })();
    bodies.set(req, body);
  }
  return body;
}

async function readJson(req: IncomingMessage, limit = MAX_BODY): Promise<Record<string, unknown>> {
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw new HttpError(415, 'Send JSON.');
  const raw = await readBody(req, limit);
  try {
    const value = JSON.parse(raw.toString('utf8') || '{}');
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new HttpError(400, 'The request body is not a JSON object.');
  }
}

/** A board call for the page: its own errors become a 400 with the reason, a service that can't be reached a 502. */
async function boardCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof BoardError) throw new HttpError(e.kind === 'unreachable' || e.kind === 'limited' ? 502 : 400, e.message);
    throw e;
  }
}

/** A passkey step: its refusals become a 403 with the reason. */
async function passkeyCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof PasskeyError) throw new HttpError(403, e.message);
    throw e;
  }
}

/** Which of a session's folders a Files pane request means (issue #225); left out, the file viewer's default. */
function paneFolder(url: URL): PaneFolderKey | undefined {
  const f = url.searchParams.get('in');
  return f === 'session' || f === 'project' ? f : undefined;
}

function isStringRecord(v: unknown): v is Record<string, string> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string');
}

/**
 * The agent of a session started from the page (issue #579): its own choice, or Claude Code when it names none, always named, so a
 * project's default for its managers' workers (issue #598) never turns the page's plain New session into another agent.
 */
export function pageStartProvider(body: Record<string, unknown>): ProviderId {
  const id = body.provider ?? DEFAULT_AGENT;
  if (typeof id !== 'string' || !agentById(id)) throw new HttpError(400, `There is no agent ${JSON.stringify(id)} here. Agents: ${PROVIDER_IDS.join(', ')}.`);
  return id as ProviderId;
}

/** A project's settings from the page; checked by the project store. */
function projectFrom(body: Record<string, unknown>): ProjectConfig {
  return body as unknown as ProjectConfig;
}

/** A relay admin action (issue #237): its failure, the relay's or Cloudflare's refusal in words, is a 400 for the page. */
async function adminCall<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, (e as Error).message);
  }
}
