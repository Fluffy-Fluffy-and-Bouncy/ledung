// Calls to Ledung's API. The sign-in cookie goes along automatically.
import type { Macro } from '../../src/shared/macros.ts';
import type { AnswerParts } from '../../src/shared/requests.ts';
import type { JobActionResult, JobReach } from '../../src/shared/job-notes.ts';
import type { RefusedCallInfo, SideChatAnswer, SideChatInfo } from '../../src/shared/protocol.ts';
import type { SearchAnswer } from '../../src/shared/message-text.ts';
import type {
  AwayInfo, AwayKind, BoardOwnersView, BoardPeopleView, BoardRepoChoicesView, BoardStatus, BoardThreadsView, BoardThreadView, ProjectBoardView,
  AccountChoices, AccountInfoView, ChatsInfo, ContainerInfoView, EffortLevel, FolderListingView, MachineInfo, McpServerInfo, ModelChoice, OutboxView, Overview, ProjectInfo, PermissionDecision, PermissionMode, Priority, ProjectFileView, TurnResource, TypicalCost, QuestionInfo, SessionInfo, SessionUsage, StoredMessage, UpdateView, UsageFilter, UsageReport, WorkflowCheckView,
  NewComputerInfo, RelayAdminView, RelayInviteInfo, RelayOwnersView,
  ClaudeCodeView,
  ClaudeUpdateStatus,
  ProfilesView,
  SkillListView, SignInProblem, SignInCommands, ClaudeCheckView, AgentsCheckView,
  ShortcutAction, ShortcutsView, TrayView,
  CheckInAction, CheckInView,
  HeavyCommandInfo, JobKindInfo,
  CodexStatus, ProviderId,
} from '../../src/shared/protocol.ts';
import type { ProjectColours } from '../../src/shared/name-colours.ts';
import type { ComputerColour, ComputerInfo } from '../../src/shared/computers.ts';
import type { PaneFolderKey, PaneFolders, SessionChanges, TreeListing } from '../../src/shared/files-pane.ts';
import type { LineComment } from '../../src/shared/line-comments.ts';
import type { FlowFileWrite, FlowView } from '../../src/shared/flow.ts';
import type { FlowRun } from '../../src/shared/flow-run.ts';
import type { FlowProposal } from '../../src/shared/flow-proposal.ts';
import type { SkillChoices } from '../../src/shared/skills.ts';
import type { SecretInfo, SecretLifetime } from '../../src/shared/secrets.ts';
import type { SharedUsageView, UsagePublishView } from '../../src/shared/published-usage.ts';
import type { HelperInfo, SetupStepId } from '../../src/shared/setup.ts';
/** The first start's Claude check (src/sessions/manager.ts, claudeCheck). */
export type ClaudeCheck = ClaudeCheckView;
/** The first start's check of every agent (issue #612; manager.ts, agentsCheck). */
export type AgentsCheck = AgentsCheckView;
/** The words Ledung refuses a request with when it needs the passkey (src/server/passkeys.ts). */
export const PASSKEY_NEEDED = 'This needs your passkey.';
/** The words for a device that has to unlock first (src/server/passkeys.ts). */
export const DEVICE_LOCKED = 'This device is locked: unlock it with its passkey to make changes from here.';
/** The refusal of a trusted computer's vouch for what still takes a passkey (src/server/passkeys.ts, issue #313). */
export const PASSKEY_ONLY = 'This needs a passkey, or this computer\'s own screen: a trusted computer can\'t do it.';

/**
 * In a frame of a computer that trusts the screen around it (issue #313): asks that page to vouch for a challenge
 * (web/src/vouch.ts), set by main.tsx in a frame; null on a top-level page, where no screen around it can vouch.
 */
let vouchCall: ((challenge: string) => Promise<void>) | null = null;
export const setVouchCall = (call: ((challenge: string) => Promise<void>) | null) => {
  vouchCall = call;
};
/** How Ledung's refusal of a change without a live page's key begins (src/server/server.ts, requireOpenPage). */
export const OPEN_PAGE_ONLY = "Only Ledung's open page can do this";
/** The page was opened through the public name (always HTTPS); locally it is plain http. */
const remotePage = (): boolean => (globalThis as { location?: { protocol: string } }).location?.protocol === 'https:';

/** The browser's passkey calls (web/src/passkey.ts), set by main.tsx; kept out of here so tests and the core type check need no DOM. */
export type PasskeyCalls = {
  sign(options: { challenge: string }): Promise<string>;
  create(options: { challenge: string }): Promise<unknown>;
  /**
   * Set where no passkey prompt can come (the desktop app on a Mac, #427): each request is signed in the default
   * browser instead, through a one-time sign link (#463), and `sign` is not called.
   */
  inBrowser?: true;
};
let passkeys: PasskeyCalls | null = null;
export const setPasskeyCalls = (calls: PasskeyCalls | null) => {
  passkeys = calls;
};
const passkeyCalls = (): PasskeyCalls => {
  if (!passkeys) throw new Error('This browser has no passkeys.');
  return passkeys;
};

/** The words for a passkey check the person turned down, here or in the phone's own prompt. */
export const PASSKEY_CANCELLED = 'The passkey check was cancelled.';
/**
 * What the page shows around a passkey prompt (#179): before it, what is about to happen; after a check that
 * didn't go through, its reason and a retry. Resolves true to go on (Continue, Try again). Set by the page's
 * passkey dialog; without one (tests, a page with no dialog) the prompt comes straight away, as before.
 */
export type PasskeyStep = {
  kind: 'unlock' | 'sign'; failed?: string;
  /**
   * Signed in the default browser (#463): the one-time link to open there, and the browser's answer arriving. The
   * dialog opens the link on its button, then waits, and closes by itself (true) once `signed` settles.
   */
  browser?: { url: string; signed: Promise<string> };
};
export type PasskeyPrompter = (step: PasskeyStep) => Promise<boolean>;
let prompter: PasskeyPrompter | null = null;
export const setPasskeyPrompter = (p: PasskeyPrompter | null) => {
  prompter = p;
};
/** A sign-only check is explained the first time on this page; an unlock (at most every 30 minutes) every time. */
let signExplained = false;
export const resetPasskeyExplained = () => {
  signExplained = false;
};

/**
 * The header that proves this request: a trusted computer's frame gets a challenge for the screen around it to vouch
 * for, with no passkey prompt (issue #313); otherwise one passkey signature, explained first and retried while the
 * person asks to. `passkey`: the passkey itself, after a refusal for what a vouch doesn't cover.
 */
async function proofFor(method: string, path: string, text: string, passkey = false): Promise<[string, string]> {
  if (!passkey && vouchCall) {
    const offer = await call<{ vouch?: string; challenge?: string }>('POST', '/api/passkey-challenge', { method, path, body: text });
    if (typeof offer.vouch === 'string') {
      await vouchCall(offer.vouch);
      return ['X-Ledung-Vouch', offer.vouch];
    }
  }
  return ['X-Ledung-Passkey', await signFor(method, path, text, passkey)];
}

/** One passkey signature for exactly this request, explained first and retried while the person asks to. */
async function signFor(method: string, path: string, text: string, passkey = false): Promise<string> {
  // The unlock's notice also says the signature that may follow, so that one goes straight on (#179).
  const kind = path === '/api/device-unlock' ? 'unlock' : 'sign';
  // No prompt would come here and the request would hang (#427): the default browser signs it instead (#463).
  if (passkeys?.inBrowser) return signInBrowser(method, path, text, kind);
  if (prompter && (kind === 'unlock' || !signExplained)) {
    if (!(await prompter({ kind }))) throw new Error(PASSKEY_CANCELLED);
    // Only once read and accepted: after a Cancel the next signature is explained again (#184 review).
    signExplained = true;
  }
  for (;;) {
    // A fresh challenge each try: the last one may have run out while the phone's prompt was open.
    const options = await call<{ challenge: string }>('POST', '/api/passkey-challenge', { method, path, body: text, ...(passkey ? { passkey: true } : {}) });
    try {
      return await passkeyCalls().sign(options);
    } catch (e) {
      const failed = e instanceof Error ? e.message : String(e);
      if (!prompter || !(await prompter({ kind, failed }))) throw e;
    }
  }
}

/** How often the app asks whether the browser has signed (#463); a field so tests need not wait. */
export const signPoll = { ms: 1000 };

/**
 * One signature for exactly this request, made in the default browser (#463): Ledung makes a one-time sign link for a
 * challenge for it, the dialog opens the link, the browser signs it with Touch ID, and this page picks the answer up
 * and sends the request with it, with no further click. Retried with a new link while the person asks to.
 */
async function signInBrowser(method: string, path: string, text: string, kind: PasskeyStep['kind']): Promise<string> {
  for (;;) {
    const link = await call<{ url: string; code: string; expiresAt: number }>('POST', '/api/passkey-challenge', { method, path, body: text, browser: true });
    let stopped = false;
    const signed = (async () => {
      for (;;) {
        await new Promise((r) => setTimeout(r, signPoll.ms));
        if (stopped) throw new Error(PASSKEY_CANCELLED);
        const { answer } = await call<{ answer: string | null }>('POST', '/api/passkey-sign-answer', { code: link.code });
        if (answer) return answer;
      }
    })();
    signed.catch(() => {}); // read below, or dropped after a Cancel
    // Without a dialog (tests, a page with none) it only waits: something else opens the link.
    if (prompter && !(await prompter({ kind, browser: { url: link.url, signed } }))) {
      stopped = true;
      throw new Error(PASSKEY_CANCELLED);
    }
    try {
      return await signed;
    } catch (e) {
      const failed = e instanceof Error ? e.message : String(e);
      if (!prompter || !(await prompter({ kind, failed }))) throw e;
    }
  }
}

/** A paired device as Settings lists it (issue #160). */
/** Bytes of files sent to and received from a linked computer (issue #158): counted only, never a limit. */
export type LinkBytes = { today: { sent: number; received: number }; month: { sent: number; received: number } };
export type LinkedComputerInfo = {
  id: string; name: string; publicName: string; linkedAt: number; lastUsedAt: number | null; files?: LinkBytes;
  /** This computer trusts its own screen (issue #313): since when, and where that was set. */
  trustedAt?: number; trustedFrom?: 'here' | 'phone';
  /** It trusts this computer's own screen (issue #313). */
  trustsUs?: boolean;
};
export type DeviceInfo ={ id: string; name: string; createdAt: number; lastUsedAt: number | null; passkey: boolean; passkeyAt: number | null; kind: 'phone' | 'computer' | 'browser'; pairedVia?: string | null };

/** The live connection's key (#104): Ledung decides nothing sensitive without it. Null while there is no connection. */
let pageKey: string | null = null;
let keyWaiters: Array<(key: string) => void> = [];
/** A hello on the live connection brings its key. */
export const connectionHello = (key: string | null) => {
  pageKey = key;
  if (key) keyWaiters.splice(0).forEach((resolve) => resolve(key));
};
/** The connection closed and its key died with it; a change waits for the next hello's key. */
export const connectionClosed = () => {
  pageKey = null;
};
/**
 * Replaces a live connection that is dead without having closed (#303): set by the page, which owns the connection.
 * A computer that slept, or a framed page whose connection through the relay dropped at the far end, keeps a socket
 * the browser still thinks open: no close comes, so neither does a new key.
 */
let reconnect: (() => void) | null = null;
let live: WebSocket | null = null;
export const setReconnect = (fn: (() => void) | null) => {
  reconnect = fn;
};
/** Opens the live connection with its key's end tied to it here, where a test can drive it (#104 test review). */
export function openConnection(url: string): WebSocket {
  const ws = new WebSocket(url);
  live = ws;
  // Only the newest connection's close ends the key: a replaced one (#303) may close after its successor's hello.
  ws.addEventListener('close', () => {
    if (live === ws) connectionClosed();
  });
  return ws;
}

/** How long a change waits for the live connection to come back (a dropped connection, Restart Ledung). */
const KEY_WAIT_MS = 5000;

/** The same for a message (issue #922): a busy computer can take many seconds, and the text is worth the wait. */
const SEND_WAIT_MS = 30_000;
/** How long between tries of a message that got no answer. */
const SEND_AGAIN_MS = 1000;
/** Shown when no answer came in all that time; the message box has its text back. Busy, off and offline look the same from here. */
export const NOT_ANSWERED = "This computer is slow to answer or can't be reached, so your message may not have arrived. Sent again unchanged, it arrives only once; if you change it or add to it, check the conversation first.";
/** Shown when a message sent again after that had arrived the first time. */
export const ALREADY_ARRIVED = 'This message had already arrived, so it was not sent again. Send it once more if you want it twice.';

/** No answer came: the connection failed, or something between answered for a Ledung it couldn't reach. */
class NoAnswer extends Error {}

/** The live connection's key, waiting for the page to reconnect when it has none; null if it doesn't in time. */
function liveKey(waitMs = KEY_WAIT_MS): Promise<string | null> {
  if (pageKey) return Promise.resolve(pageKey);
  return new Promise((resolve) => {
    const got = (key: string) => {
      clearTimeout(timer);
      resolve(key);
    };
    const timer = setTimeout(() => {
      keyWaiters = keyWaiters.filter((w) => w !== got);
      resolve(null);
    }, waitMs);
    keyWaiters.push(got);
  });
}

/** The words a refusal carries, read from a copy so the answer can still be read. */
const errorOf = async (res: Response): Promise<string | undefined> => ((await res.clone().json().catch(() => ({}))) as { error?: string }).error;

/**
 * `raw`: bytes sent as they are, with their own type (an image for the message box, issue #128), instead of JSON.
 * `keyUntil`: until when a change waits for the live connection's key; left out, KEY_WAIT_MS each time.
 */
async function call<T>(method: string, path: string, body?: unknown, raw?: Blob, keyUntil?: number): Promise<T> {
  const keyWait = () => (keyUntil === undefined ? KEY_WAIT_MS : Math.max(0, keyUntil - Date.now()));
  // The exact text sent, once: through the public name a passkey signs its hash (#160).
  const text = raw || body === undefined ? undefined : JSON.stringify(body);
  const send = (key: string | null, proof?: [string, string]) => {
    const headers: Record<string, string> = raw ? { 'Content-Type': raw.type } : text === undefined ? {} : { 'Content-Type': 'application/json' };
    if (key) headers['X-Ledung-Page'] = key;
    if (proof) headers[proof[0]] = proof[1];
    return fetch(path, { method, credentials: 'same-origin', headers, body: raw ?? text }).catch((e: Error) => { throw new NoAnswer(e.message); });
  };
  const change = method !== 'GET';
  let key = change ? await liveKey(keyWait()) : null;
  let res = await send(key);
  // Refused for the very key the page still holds: Ledung no longer has its connection, though no close reached
  // the page (#303). A new connection brings a new key; the old one is dropped, so it can't be used again.
  // Judged after reading the refusal, so of two changes refused together only the first replaces the connection.
  if (change && res.status === 403 && key && reconnect && (await errorOf(res))?.startsWith(OPEN_PAGE_ONLY) && pageKey === key) {
    connectionClosed();
    reconnect();
  }
  // Refused with a key that died with its connection (Restart Ledung, a dropped connection): Ledung refuses
  // before doing anything, so once the page has its new key the same request goes again, once (#104 review).
  if (change && res.status === 403 && pageKey !== key) {
    const fresh = await liveKey(keyWait());
    if (fresh) res = await send((key = fresh));
  }
  // Through the public name, a page-key action also needs the passkey; Ledung refused before doing anything,
  // so the same request goes again with a signature over a challenge issued for exactly it.
  const refusal = async () => (change && remotePage() && res.status === 403 ? errorOf(res) : undefined);
  // Through the public name a device is read-only until its passkey unlocks it for 30 minutes (Martin,
  // 2026-10-17 12:54): refused as locked, the page unlocks (one passkey prompt) and sends the same request again.
  if ((await refusal()) === DEVICE_LOCKED) {
    await call('POST', '/api/device-unlock', {});
    res = await send(key);
  }
  if (change && remotePage() && res.status === 403) {
    if ((await refusal()) === PASSKEY_NEEDED) {
      res = await send(key, await proofFor(method, path, text ?? ''));
    }
    // A trusted computer's vouch doesn't cover this one (issue #313): the passkey itself, where the device has one.
    if ((await refusal()) === PASSKEY_ONLY) {
      res = await send(key, await proofFor(method, path, text ?? '', true));
    }
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = (data as { error?: string }).error;
    // Ledung's own refusals carry their words; a gateway's page for a Ledung it couldn't reach doesn't.
    if (error === undefined && [502, 503, 504].includes(res.status)) throw new NoAnswer(`Request failed (${res.status}).`);
    // Still no live connection after the whole wait: Ledung didn't answer the page, which is what to say.
    if (change && pageKey === null && error?.startsWith(OPEN_PAGE_ONLY)) throw new NoAnswer(error);
    throw new Error(error ?? `Request failed (${res.status}).`);
  }
  return data as T;
}

/**
 * A change that must survive a computer too busy to answer (issue #922): it waits longer for the live connection, and
 * goes again when no answer came, for SEND_WAIT_MS in all. Only for a change that may arrive twice without harm.
 * An answer that is slow to come is waited for as long as the browser does: a session may be resuming.
 * `noAnswer` is called for each try that got none.
 */
async function patient<T>(path: string, body?: unknown, raw?: Blob, noAnswer?: () => void): Promise<T> {
  const until = Date.now() + SEND_WAIT_MS;
  for (;;) {
    try {
      return await call<T>('POST', path, body, raw, until);
    } catch (e) {
      if (!(e instanceof NoAnswer)) throw e;
      noAnswer?.();
      if (Date.now() + SEND_AGAIN_MS >= until) throw new Error(NOT_ANSWERED);
      await new Promise((resolve) => setTimeout(resolve, SEND_AGAIN_MS));
    }
  }
}

/** A send's own random id. Not crypto.randomUUID: a page opened over the local network's plain http doesn't have it. */
const newSendId = (): string => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
/**
 * The messages a try of which got no answer, as a fingerprint of session and content, with the id each went out with:
 * sent again unchanged, a message keeps its id, so Ledung takes it once. Never the text: a secret in it may be locked
 * afterwards, and must then be gone from this browser (issue #468). In the tab's storage as well, since the box's text survives a reload
 * too (issue #73). Only the newest few: each is a message someone may still send again.
 */
const UNANSWERED_KEY = 'ledung.unanswered';
const UNANSWERED_KEPT = 20;
let unansweredHere: [string, string][] = [];
const tabStore = (): Storage | null => {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
};
function unanswered(): Map<string, string> {
  try {
    const kept = tabStore()?.getItem(UNANSWERED_KEY);
    return new Map(kept ? JSON.parse(kept) as [string, string][] : unansweredHere);
  } catch {
    return new Map(unansweredHere);
  }
}
function keepUnanswered(what: string, sendId: string | null): void {
  const all = unanswered();
  all.delete(what);
  if (sendId) all.set(what, sendId);
  unansweredHere = [...all].slice(-UNANSWERED_KEPT);
  try {
    tabStore()?.setItem(UNANSWERED_KEY, JSON.stringify(unansweredHere));
  } catch {
    // Private mode or a full store: kept until the page is left.
  }
}

/** Tells one message from another (cyrb53, 53 bits, and the length). Not crypto.subtle: plain http doesn't have it. */
function fingerprint(s: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}-${s.length}`;
}

/** A message to a session, which arrives once however often it had to be sent. */
async function sendMessage(sessionId: string, text: string, images?: string[]): Promise<void> {
  const message = images?.length ? { text, images } : { text };
  const what = fingerprint(JSON.stringify([sessionId, message]));
  const before = unanswered().get(what);
  const sendId = before ?? newSendId();
  // Kept from the first try without an answer until one succeeds. A refusal in between (a locked device, no sign-in)
  // says nothing of the try before it, which may have arrived; an id Ledung refused costs nothing to use again.
  let kept = before !== undefined;
  const answer = await patient<{ already?: boolean }>(`/api/sessions/${sessionId}/messages`, { ...message, sendId }, undefined, () => {
    kept = true;
    keepUnanswered(what, sendId);
  });
  if (kept) keepUnanswered(what, null);
  if (!before) return;
  // Said, never swallowed: the person may have meant the same words as a new message, which the next Send is.
  if (answer.already) throw new Error(ALREADY_ARRIVED);
}

export const api = {
  messages: (sessionId: string, beforeId?: number) =>
    call<StoredMessage[]>('GET', `/api/sessions/${sessionId}/messages?limit=500${beforeId ? `&before=${beforeId}` : ''}`),
  /** The messages from `fromId` up to before `beforeId`, oldest first, the newest 5000 of them: a search hit's jump (#446). */
  messagesFrom: (sessionId: string, beforeId: number, fromId: number) =>
    call<StoredMessage[]>('GET', `/api/sessions/${sessionId}/messages?limit=5000&before=${beforeId}&from=${fromId}`),
  /** How many messages lie from `fromId` up to before `beforeId` (#446). */
  messagesBetween: (sessionId: string, fromId: number, beforeId: number) =>
    call<{ count: number }>('GET', `/api/sessions/${sessionId}/messages?kind=count&from=${fromId}&before=${beforeId}`),
  /** Searches the session's whole stored conversation (#446), newest first, going on from `before`. */
  search: (sessionId: string, q: string, tools: boolean, before: number | null) =>
    call<SearchAnswer>('GET', `/api/sessions/${sessionId}/search?q=${encodeURIComponent(q)}&tools=${tools ? 1 : 0}${before ? `&before=${before}` : ''}`),
  /** The messages after `afterId`, oldest first, at most 500: what a reconnecting page missed. */
  messagesAfter: (sessionId: string, afterId: number) =>
    call<StoredMessage[]>('GET', `/api/sessions/${sessionId}/messages?limit=500&after=${afterId}`),
  /** The chat's "Waiting for you" lines from message `fromId` on, as Ledung has them now (#350). */
  waitingLines: (sessionId: string, fromId: number) =>
    call<StoredMessage[]>('GET', `/api/sessions/${sessionId}/messages?kind=waiting&from=${fromId}`),
  /** Every archived session: the live connection's hello carries only the recent ones (issue #229). */
  archivedSessions: () => call<SessionInfo[]>('GET', '/api/archived-sessions'),
  /** provider: the agent it runs, 'codex' a Codex session (issue #580); left out, Claude Code. */
  start: (project: string, profile?: string, provider?: ProviderId) =>
    call<SessionInfo>('POST', '/api/sessions', { project, role: 'session', ...(profile ? { profile } : {}), ...(provider ? { provider } : {}) }),
  /** A chat (issue #211): left out, the chats' default folder and mode, Settings' model for chats and the full profile. */
  // The first start and the Ledung Helper (docs/steps/ledung-helper.md).
  helper: () => call<HelperInfo>('GET', '/api/helper'),
  setup: (action: 'welcome' | 'claude' | 'forms' | 'codex-on' | 'again' | 'finish' | 'leave') => call<HelperInfo>('POST', '/api/setup', { action }),
  /** The step bar's own: a step marked done or skipped, or the person's name typed in it. */
  setupMark: (step: SetupStepId, mark: 'done' | 'skipped') => call<HelperInfo>('POST', '/api/setup', { action: 'mark', step, mark }),
  setupName: (name: string) => call<HelperInfo>('POST', '/api/setup', { action: 'name', name }),
  setupClaude: () => call<ClaudeCheck>('POST', '/api/setup-claude'),
  setupAgents: () => call<AgentsCheck>('POST', '/api/setup-agents'),
  /** text: the person's own words to the helper (New project); left out: just open it. */
  openHelper: (text?: string) => call<HelperInfo>('POST', '/api/helper-open', text ? { text } : {}),
  helperCardAnswered: (session: string, message: number) => call('POST', '/api/helper-card-answered', { session, message }),
  setHelperModel: (model: string) => call<HelperInfo>('POST', '/api/helper-model', { model }),
  /** provider 'codex': a chat on Codex (issue #612); left out, Claude Code. */
  startChat: (opts: { folder?: string; model?: string; effort?: EffortLevel; profile?: string; permissionMode?: PermissionMode; account?: string; provider?: ProviderId }) => call<SessionInfo>('POST', '/api/chats-new', opts),
  updateChats: (sensitive: ChatsInfo['sensitive']) => call<ChatsInfo>('POST', '/api/chats', { sensitive }),
  setChatsModel: (model: string | null) => call<ChatsInfo>('POST', '/api/chats-model', { model }),
  setChatsColour: (colour: ChatsInfo['colour']) => call<ChatsInfo>('POST', '/api/chats-colour', { colour }),
  /** A computer tab's name or colour (issue #240); null: the config's again. */
  editComputer: (id: string, edit: { name?: string | null; colour?: ComputerColour | null }) => call<ComputerInfo[]>('POST', '/api/computers', { id, ...edit }),
  /** images: names from uploadImage (issue #128). */
  send: sendMessage,
  /** An image for the next message, scaled down already (issue #128); its name goes with send. */
  uploadImage: (sessionId: string, image: Blob) => patient<{ id: string }>(`/api/sessions/${sessionId}/images`, undefined, image),
  /** A dropped file Ledung can't attach as an image (issue #339): saved in the session's folder; its path goes in the box. */
  uploadDrop: (sessionId: string, file: Blob, name: string) =>
    call<{ path: string }>('POST', `/api/sessions/${sessionId}/drops?name=${encodeURIComponent(name)}`, undefined, new Blob([file], { type: 'application/octet-stream' })),
  /** A "!" command (issue #212): whether it is refused here, and the sensitive rule it matches, before it runs. */
  shellCheck: (sessionId: string, command: string) =>
    call<{ rule: string | null; refused: string | null }>('GET', `/api/sessions/${sessionId}/shell-check?command=${encodeURIComponent(command)}`),
  /** Runs it; through the public name signed with the passkey, each command on its own. */
  shell: (sessionId: string, command: string, confirmed: boolean) => call('POST', `/api/sessions/${sessionId}/shell`, { command, confirmed }),
  shellStop: (sessionId: string) => call('POST', `/api/sessions/${sessionId}/shell-stop`, {}),
  // Locked secrets (issue #468): the value goes once, on its own; nothing that comes back carries it.
  secrets: (sessionId: string) => call<SecretInfo[]>('GET', `/api/sessions/${sessionId}/secrets`),
  addSecret: (sessionId: string, secret: { name: string; value: string; lifetime: SecretLifetime }) => call<SecretInfo>('POST', `/api/sessions/${sessionId}/secrets`, secret),
  editSecret: (sessionId: string, secret: string, edit: { name?: string; lifetime?: SecretLifetime }) => call<SecretInfo>('POST', `/api/sessions/${sessionId}/secret-edit`, { secret, ...edit }),
  removeSecret: (sessionId: string, secret: string) => call('POST', `/api/sessions/${sessionId}/secret-remove`, { secret }),
  setPermissionMode: (sessionId: string, mode: PermissionMode) => call('POST', `/api/sessions/${sessionId}/permission-mode`, { mode }),
  interrupt: (sessionId: string) => call('POST', `/api/sessions/${sessionId}/interrupt`, {}),
  mcpServers: (sessionId: string) => call<McpServerInfo[]>('GET', `/api/sessions/${sessionId}/mcp`),
  reconnectMcp: (sessionId: string, name: string) => call<McpServerInfo[]>('POST', `/api/sessions/${sessionId}/mcp-reconnect`, { name }),
  stop: (sessionId: string) => call('POST', `/api/sessions/${sessionId}/stop`, {}),
  resume: (sessionId: string) => call<SessionInfo>('POST', `/api/sessions/${sessionId}/resume`, {}),
  /** A new manager in place of this one, whose conversation Claude Code no longer has (#810). */
  newManager: (sessionId: string) => call<SessionInfo>('POST', `/api/sessions/${sessionId}/new-manager`, {}),
  archive: (sessionId: string) => call<SessionInfo>('POST', `/api/sessions/${sessionId}/archive`, {}),
  unarchive: (sessionId: string) => call<SessionInfo>('POST', `/api/sessions/${sessionId}/unarchive`, {}),
  /** A name of the user's own for a session, chat or manager (issue #223). */
  rename: (sessionId: string, title: string) => call<SessionInfo>('POST', `/api/sessions/${sessionId}/rename`, { title }),
  restart: () => call('POST', '/api/restart', {}),
  stopLedung: () => call('POST', '/api/stop', {}),
  /** The first-run question and Settings → Shortcuts (issue #415). */
  shortcuts: () => call<ShortcutsView>('GET', '/api/shortcuts'),
  tray: () => call<TrayView>('GET', '/api/tray'),
  setTray: (on: boolean) => call<TrayView>('POST', '/api/tray', { on }),
  /** "Open in the Ledung app" in a browser on this computer (#409): opens the made desktop app there. */
  openDesktopApp: () => call('POST', '/api/open-desktop-app', {}),
  shortcutsAct: (action: ShortcutAction) => call<ShortcutsView>('POST', '/api/shortcuts', { action }),
  /** The anonymous daily check-in's notice and switch (#220). */
  checkIn: () => call<CheckInView>('GET', '/api/checkin'),
  checkInAct: (action: CheckInAction) => call<CheckInView>('POST', '/api/checkin', { action }),
  updateStatus: () => call<UpdateView>('GET', '/api/update'),
  updateCheck: () => call<UpdateView>('POST', '/api/update-check', {}),
  update: () => call<UpdateView>('POST', '/api/update', {}),
  updateChannel: (channel: UpdateView['channel']) => call<UpdateView>('POST', '/api/update-channel', { channel }),
  /** Look the CAA record up now while Ledung waits for it (issue #202). */
  certificateCheck: () => call('POST', '/api/certificate-check', {}),
  // Join with a code and Leave this relay (issue #237).
  remoteLink: () => call<{ source: 'config' | 'joined' | null; publicName: string | null }>('GET', '/api/remote-link'),
  remoteJoin: (code: string) => call<{ publicName: string; record: string | null }>('POST', '/api/remote-join', { code }),
  remoteLeave: () => call('POST', '/api/remote-leave', {}),
  // Settings → Relay on the relay admin's Ledung (issue #237); the key and the token never come back.
  relayAdmin: () => call<RelayAdminView>('GET', '/api/relay-admin'),
  setRelayAdmin: (change: { relay?: string; cloudflareToken?: string }) => call<RelayAdminView>('POST', '/api/relay-admin', change),
  makeRelayAdminKey: () => call<RelayAdminView>('POST', '/api/relay-admin-key', {}),
  relayComputers: () => call<{ invites: RelayInviteInfo[]; computers: NewComputerInfo[] }>('GET', '/api/relay-computers'),
  relayInvite: (owner: string, name?: string) => call<RelayInviteInfo & { code: string }>('POST', '/api/relay-invite', { owner, ...(name ? { name } : {}) }),
  // Bytes per owner and their monthly caps (issue #161), from and on the relay.
  relayOwners: () => call<RelayOwnersView>('GET', '/api/relay-owners'),
  setRelayCap: (owner: string, cap: number | null) => call<RelayOwnersView>('POST', `/api/relay-owners/${encodeURIComponent(owner)}/cap`, { cap }),
  revokeRelayInvite: (id: string) => call('POST', `/api/relay-invites/${encodeURIComponent(id)}/revoke`, {}),
  approveComputer: (name: string) => call<{ record: string }>('POST', `/api/relay-computers/${encodeURIComponent(name)}/approve`, {}),
  /** Without a token: the admin added the record by hand, so the card goes. */
  computerAdded: (name: string) => call('POST', `/api/relay-computers/${encodeURIComponent(name)}/added`, {}),
  usage: (f: UsageFilter) =>
    call<UsageReport>('GET', `/api/usage?${new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString()}`),
  sessionUsage: (sessionId: string) => call<SessionUsage>('GET', `/api/sessions/${sessionId}/usage`),
  overview: () => call<Overview>('GET', '/api/overview'),
  answerQuestion: (id: number, answer: string) => call<QuestionInfo>('POST', `/api/questions/${id}/answer`, { answer }),
  withdrawQuestion: (id: number) => call('POST', `/api/questions/${id}/withdraw`, {}),
  /** "Dismiss these" (issue #548): a refusal question closes as no longer needed; nothing is allowed. */
  dismissRefusal: (id: number) => call('POST', `/api/questions/${id}/dismiss`, {}),
  /** A session's calls the auto mode classifier refused, newest first (issue #548). */
  refusedCalls: (sessionId: string) => call<RefusedCallInfo[]>('GET', `/api/sessions/${sessionId}/refused-calls`),
  /** A request's answer as its parts (issue #502); Ledung writes the text the asker reads. */
  answerRequest: (id: number, parts: AnswerParts) => call<QuestionInfo>('POST', `/api/questions/${id}/answer`, { parts }),
  /** A question's side chat (issue #575): Ask about this, a read-only fork of the session that asked. */
  sideChat: (id: number) => call<SideChatInfo>('GET', `/api/questions/${id}/side-chat`),
  /** The person's message; the first one starts the fork. `again`: the last one again, after an error. */
  sideChatSend: (id: number, text: string, again = false) => call<SideChatInfo>('POST', `/api/questions/${id}/side-chat`, { text, again }),
  /** Use as answer (issue #713): the fork writes the answer for the question's form; nothing is sent. */
  sideChatAnswer: (id: number) => call<SideChatAnswer>('POST', `/api/questions/${id}/side-answer`),
  /** A request's draft, kept in Ledung so it follows the person between devices (issue #502, D4). */
  requestDraft: (id: number) => call<{ data: unknown; at: number | null }>('GET', `/api/questions/${id}/draft`),
  /** Kept only over `base`, the version read last; else `stale` with the newer one (acceptance round 2). */
  saveRequestDraft: (id: number, data: unknown, base: number | null) =>
    call<{ ok: true; at: number } | { ok: false; stale: true; data: unknown; at: number | null }>('POST', `/api/questions/${id}/draft`, { data, base }),
  /** One whole question: older Waiting for you history comes without what it refers to (issue #306). */
  question: (id: number) => call<QuestionInfo>('GET', `/api/questions/${id}`),
  /** Waiting for you history, light, and the sessions it names (issue #306): read when the view opens. */
  questionHistory: () => call<{ questions: QuestionInfo[]; sessions: SessionInfo[] }>('GET', '/api/question-history'),
  /** A review's n-th evidence file, when it is text (docs/steps/pr-review.md). */
  /** A question's text file; for audio or video (issue #576) whether it changed since asked, or why it can't be played. */
  evidenceText: (id: number, n: number) => call<{ file: string; content: string; media?: { changed: boolean; gone?: string } }>('GET', `/api/questions/${id}/evidence/${n}`),
  /** `folder`: which of the session's folders the Files pane means (issue #225); left out, as a chat link resolves. */
  file: (sessionId: string, path: string, folder?: PaneFolderKey) =>
    call<ProjectFileView>('GET', `/api/sessions/${sessionId}/file?path=${encodeURIComponent(path)}${folder ? `&in=${folder}` : ''}`),
  // The Files pane (issue #225, a test feature).
  paneFolders: (sessionId: string) => call<PaneFolders>('GET', `/api/sessions/${sessionId}/folders`),
  tree: (sessionId: string, folder: PaneFolderKey, path: string) =>
    call<TreeListing>('GET', `/api/sessions/${sessionId}/tree?in=${folder}&path=${encodeURIComponent(path)}`),
  changes: (sessionId: string) => call<SessionChanges>('GET', `/api/sessions/${sessionId}/changes`),
  sendLineComments: (sessionId: string, body: { verdict: 'accept' | 'changes' | null; text: string; comments: LineComment[] }) =>
    call<{ sentTo: string; reviewId: number | null }>('POST', `/api/sessions/${sessionId}/line-comments`, body),
  decide: (permissionId: string, decision: PermissionDecision) => call('POST', `/api/permissions/${permissionId}`, decision),
  projects: () => call<ProjectInfo[]>('GET', '/api/projects'),
  setProjectColours: (project: string, colours: ProjectColours) =>
    call<ProjectInfo>('POST', `/api/projects/${encodeURIComponent(project)}/colours`, colours),
  /** The sidebar order (issue #88): all projects, or one row's siblings, in their new order. */
  orderProjects: (names: string[]) => call<ProjectInfo[]>('POST', '/api/projects-order', { names }),
  orderSessions: (ids: string[]) => call('POST', '/api/sessions-order', { ids }),
  accounts: () => call<{ accounts: AccountInfoView[]; defaultIdentity: unknown; choices: AccountChoices; signedOut?: SignInProblem[]; claudeProblem?: string | null; claudeLooked?: string[]; claudeWarning?: string | null; claudeCanUpdate?: boolean; claudeUpdate?: ClaudeUpdateStatus | null; configFileProblems?: string[]; signInCommands?: SignInCommands }>('GET', '/api/accounts'),
  /** Check again on the sign-in banner (issue #333); answers with the problems as they are now (#455). */
  // The Codex account (issue #580): one per computer; each answers with Codex's status as it is now.
  codex: () => call<CodexStatus>('GET', '/api/codex'),
  addCodexAccount: () => call<CodexStatus>('POST', '/api/codex-account', {}),
  removeCodexAccount: () => call<CodexStatus>('POST', '/api/codex-account-remove', {}),
  checkCodexSignIn: () => call<CodexStatus>('POST', '/api/codex-signin-check', {}),
  checkSignIn: () => call<{ signedOut?: SignInProblem[]; claudeProblem?: string | null }>('POST', '/api/signin-check'),
  addAccount: (a: { name: string; containerDir?: string }) => call<AccountInfoView>('POST', '/api/accounts', a),
  setAccountChoices: (c: Partial<AccountChoices>) => call<AccountChoices>('POST', '/api/account-choices', c),
  /** Open a terminal for me (#550): a terminal on this computer running the account's sign-in command ("default": the computer's own login). */
  openSignInTerminal: (name: string) => call<{ opened: string; note?: string }>('POST', `/api/accounts/${encodeURIComponent(name)}/open-terminal`, {}),
  openAccountFolder: (name: string) => call('POST', `/api/accounts/${encodeURIComponent(name)}/open-folder`, {}),
  removeAccount: (name: string) => call('POST', `/api/accounts/${encodeURIComponent(name)}/remove`, {}),
  addProject: (settings: Record<string, unknown>) => call<ProjectInfo>('POST', '/api/projects', settings),
  createProject: (body: { parent?: string; github: boolean; task?: string; settings: Record<string, unknown> }) =>
    call<{ project: ProjectInfo; warning: string | null; githubUrl: string | null }>('POST', '/api/projects-new', body),
  updateProject: (name: string, settings: Record<string, unknown>) => call<ProjectInfo>('POST', `/api/projects/${encodeURIComponent(name)}`, settings),
  /** A new name (issue #116); only the open page can, so it goes with the page's key like every change. */
  renameProject: (name: string, to: string, settings?: Record<string, unknown>) =>
    call<ProjectInfo>('POST', `/api/projects/${encodeURIComponent(name)}/rename`, { name: to, ...(settings ? { settings } : {}) }),
  removeProject: (name: string) => call('POST', `/api/projects/${encodeURIComponent(name)}/remove`, {}),
  /** Removes an Allow always rule (issue #225). */
  removeAllowedCall: (project: string, id: number) =>
    call<ProjectInfo>('POST', `/api/projects/${encodeURIComponent(project)}/allowed-remove`, { id }),
  /** The field a tracker tool's signature goes in, or null for None (issue #513 part 3). */
  setTrackerField: (project: string, tool: string, field: string | null) =>
    call<ProjectInfo>('POST', `/api/projects/${encodeURIComponent(project)}/tracker-field`, { tool, field }),
  /** provider 'codex': a manager started here runs on Codex (#606); a running one keeps its own. */
  messageManager: (name: string, text: string, provider?: ProviderId) => call<SessionInfo>('POST', `/api/projects/${encodeURIComponent(name)}/manager`, { text, ...(provider === 'codex' ? { provider } : {}) }),
  browse: (path?: string) => call<FolderListingView>('GET', `/api/browse${path ? `?path=${encodeURIComponent(path)}` : ''}`),
  containers: () => call<ContainerInfoView[]>('GET', '/api/containers'),
  /** The user's own skills where the project's sessions run (none: this computer's own login), and Settings' defaults (#300). */
  skills: (project?: string) => call<SkillListView>('GET', `/api/skills${project ? `?project=${encodeURIComponent(project)}` : ''}`),
  setSkillDefaults: (choices: SkillChoices) => call<SkillChoices>('POST', '/api/skill-defaults', choices),
  setMacros: (macros: Macro[]) => call<Macro[]>('POST', '/api/macros', { macros }),
  /** The session profiles, where each comes from, and a workflow's profiles file that can't be used (#298). */
  profiles: () => call<ProfilesView>('GET', '/api/profiles'),
  /** Which Claude Code new sessions run, or why none can (#341); asking also refreshes the page's banner. */
  claudeCode: () => call<ClaudeCodeView>('GET', '/api/claude-code'),
  /** Runs `claude update` on the user's own Claude Code (#540); the result comes with the accounts event. */
  updateClaude: () => call<ClaudeCodeView>('POST', '/api/claude-update'),
  browseContainer: (container: string, user: string, path?: string) =>
    call<FolderListingView>('GET', `/api/browse-container?${new URLSearchParams({ container, user, path: path ?? '' }).toString()}`),
  workflowCheck: (path?: string, config?: string, workflow?: string) =>
    call<WorkflowCheckView>('GET', `/api/workflow-check?${new URLSearchParams({ path: path ?? '', config: config ?? '', workflow: workflow ?? '' }).toString()}`),
  projectsFolder: () => call<{ path: string }>('GET', '/api/projects-folder'),
  /** A project's drawn workflow, its texts and the checks' problems (issue #310), read-only. */
  flow: (project: string) => call<FlowView>('GET', `/api/projects/${encodeURIComponent(project)}/flow`),
  /** Which projects have a workflow, own or shared, by name (the sidebar's Workflow row). */
  workflows: () => call<Record<string, boolean>>('GET', '/api/workflows'),
  /** Its runs through its flows (workflow part 3c), the latest changed first. */
  runs: (project: string) => call<FlowRun[]>('GET', `/api/projects/${encodeURIComponent(project)}/runs`),
  /** ledung#110: takes away the project's own flow, so the shared workflow's counts again; the workflow as it then reads. */
  backToShared: (project: string, versions: Record<string, string>) => call<FlowView>('POST', `/api/projects/${encodeURIComponent(project)}/flow/back-to-shared`, { versions }),
  /** "Not now" on "Record where this came from" (workflow-origin.md, section 4): not offered again for the project. */
  dismissOrigin: (project: string) => call<FlowView>('POST', `/api/projects/${encodeURIComponent(project)}/flow/dismiss-origin`),
  /** The person stops a run from the Runs list. */
  stopRun: (project: string, run: string) => call<void>('POST', `/api/projects/${encodeURIComponent(project)}/runs/${encodeURIComponent(run)}/stop`),
  /** Takes a step an outcome check refused, anyway (#497): the person's word. */
  takeRun: (project: string, run: string) => call<void>('POST', `/api/projects/${encodeURIComponent(project)}/runs/${encodeURIComponent(run)}/take`),
  /** Starts a queued run past its limit (part 3f). */
  startRun: (project: string, run: string) => call<void>('POST', `/api/projects/${encodeURIComponent(project)}/runs/${encodeURIComponent(run)}/start`),
  /** A manager's proposed workflow change (part 3e), for its review page. */
  proposal: (project: string, id: number) => call<FlowProposal>('GET', `/api/projects/${encodeURIComponent(project)}/proposals/${id}`),
  /** The builder saves (issue #311): into the project's own .ledung/workflow; the workflow as it then reads. */
  saveFlow: (project: string, files: FlowFileWrite[]) => call<FlowView>('POST', `/api/projects/${encodeURIComponent(project)}/flow`, { files }),
  machine: () => call<MachineInfo>('GET', '/api/machine'),
  /** The Outbox (issue #513 part 4): what sessions posted outside, the last 30 days. */
  outbox: () => call<OutboxView>('GET', '/api/outbox'),
  // Resource limits (docs/steps/resource-limits.md).
  setResourceLimit: (dim: string, value: number | null) => call('POST', '/api/resource-limits', { dim, value }),
  setResourceSettings: (settings: { averageSec?: number; marginPoints?: number; overSec?: number; parkSec?: number; tellManagerMin?: number }) => call('POST', '/api/resource-settings', settings),
  resourceStartNow: (id: string) => call('POST', `/api/resource-line/${encodeURIComponent(id)}/start-now`, {}),
  pauseJob: (id: string, paused: boolean) => call<JobActionResult>('POST', `/api/jobs/${encodeURIComponent(id)}/pause`, { paused }),
  stopJob: (id: string) => call<JobActionResult>('POST', `/api/jobs/${encodeURIComponent(id)}/stop`, {}),
  /** What Stop would end, for its confirm (acceptance test 5 of PR #476). */
  jobReach: (id: string) => call<JobReach>('GET', `/api/jobs/${encodeURIComponent(id)}/reach`),
  jobKinds: () => call<{ kinds: JobKindInfo[]; commands: HeavyCommandInfo[] }>('GET', '/api/job-kinds'),
  forgetJobKind: (project: string, kind: string) => call('POST', '/api/job-kinds-forget', { project, kind }),
  setUsageStop: (account: string, kind: string, percent: number | null) => call('POST', '/api/usage-stops', { account, kind, percent }),
  liftUsageStop: (account: string, kind: string) => call('POST', '/api/usage-lift', { account, kind }),
  away: (until: string, allow: AwayKind[]) => call<AwayInfo>('POST', '/api/away', { until, allow }),
  back: () => call('DELETE', '/api/away'),
  /** Orders on record (issue #105): cancelling one only takes a permission away. */
  cancelOrder: (id: number) => call('POST', `/api/orders/${id}/cancel`, {}),
  setPriority: (sessionId: string, priority: Priority) => call('POST', `/api/sessions/${sessionId}/priority`, { priority }),
  /** null: the project's default model. */
  /** A Codex session's model is one of CodexStatus.models' ids (issue #580). */
  setModel: (sessionId: string, model: ModelChoice | string | null) => call<SessionInfo>('POST', `/api/sessions/${sessionId}/model`, { model }),
  setEffort: (sessionId: string, effort: EffortLevel | null) => call<SessionInfo>('POST', `/api/sessions/${sessionId}/effort`, { effort }),
  setPaused: (sessionId: string, paused: boolean) => call('POST', `/api/sessions/${sessionId}/pause`, { paused }),
  cancelClear: (sessionId: string) => call('POST', `/api/sessions/${sessionId}/cancel-clear`, {}),
  startNow: (sessionId: string) => call('POST', `/api/sessions/${sessionId}/start-now`, {}),
  accountSwitch: (sessionId: string, action: 'now' | 'retry') => call('POST', `/api/sessions/${sessionId}/account-switch`, { action }),
  turns: (sessionId: string) => call<TurnResource[]>('GET', `/api/sessions/${sessionId}/turns`),
  board: () => call<BoardStatus>('GET', '/api/board'),
  boardThreads: () => call<BoardThreadsView>('GET', '/api/board-threads'),
  boardThread: (repo: string, id: string) => call<BoardThreadView>('GET', `/api/board-thread?${new URLSearchParams({ repo, id }).toString()}`),
  boardPeople: (project: string, repo?: string) => call<BoardPeopleView>('GET', `/api/board-projects/${encodeURIComponent(project)}/people${repo ? `?${new URLSearchParams({ repo }).toString()}` : ''}`),
  boardRepos: (project: string, refresh = false) => call<BoardRepoChoicesView>('GET', `/api/board-projects/${encodeURIComponent(project)}/repos${refresh ? '?refresh=1' : ''}`),
  boardOwners: () => call<BoardOwnersView>('GET', '/api/board-owners'),
  // Publishing usage to a shared repo (issue #363).
  usagePublish: () => call<UsagePublishView>('GET', '/api/usage-publish'),
  setUsagePublish: (enabled: boolean, repo: string | null, accounts?: { allAccounts: boolean; accounts: string[] }) => call<UsagePublishView>('POST', '/api/usage-publish', { enabled, repo, ...accounts }),
  usagePublishRepos: (refresh = false) => call<BoardRepoChoicesView>('GET', `/api/usage-publish-repos${refresh ? '?refresh=1' : ''}`),
  revealUsageKey: () => call<{ key: string | null }>('POST', '/api/usage-key-reveal', {}),
  setUsageKey: (key: string) => call<UsagePublishView>('POST', '/api/usage-key', { key }),
  takeLinkedUsageKey: () => call<UsagePublishView>('POST', '/api/usage-key', { fromLinked: true }),
  sharedUsage: (fresh = false) => call<SharedUsageView>('GET', `/api/usage-shared${fresh ? '?fresh=1' : ''}`),
  removeSharedUsage: (id: string) => call<SharedUsageView>('POST', '/api/usage-shared-remove', { id, confirm: true }),
  createBoardRepo: (owner: string, name: string) => call<{ repo: string; private: boolean }>('POST', '/api/board-repos', { owner, name, confirm: true }),
  setBoardProject: (name: string, setting: { enabled: boolean; repo: string | null; allow: string[]; channels: string[]; frontDesk: boolean }) =>
    call<ProjectBoardView>('POST', `/api/board-projects/${encodeURIComponent(name)}`, setting),
  /** All of a project's boards at once (issue #755). */
  setBoardProjects: (name: string, boards: { enabled: boolean; repo: string | null; allow: string[]; channels: string[]; frontDesk: boolean }[]) =>
    call<ProjectBoardView>('POST', `/api/board-projects/${encodeURIComponent(name)}`, { boards }),
  typicalCosts: (days = 30) => call<TypicalCost[]>('GET', `/api/typical-costs?days=${days}`),
  // Linked computers (issue #245): linked and unlinked on this computer only.
  links: () => call<{ publicName: string | null; problem: string | null; links: LinkedComputerInfo[] }>('GET', '/api/links'),
  /** Each link's name and trust only (issue #313): what a phone sees, to trust a computer's screen from there. */
  linkTrust: () => call<{ links: Pick<LinkedComputerInfo, 'id' | 'name' | 'trustedAt' | 'trustedFrom' | 'trustsUs'>[] }>('GET', '/api/link-trust'),
  /** Trusts a linked computer's own screen, or stops (issue #313): here, or from a phone with its passkey. */
  trustLink: (id: string, on: boolean) => call<LinkedComputerInfo>('POST', `/api/links/${encodeURIComponent(id)}/trust`, { on }),
  /** This computer's own screen vouches for a challenge its frame of that linked computer was given (issue #313). */
  linkVouch: (id: string, challenge: string) => call<{ ok: true }>('POST', '/api/link-vouch', { id, challenge }),
  linkCode: () => call<{ code: string; expiresAt: number }>('POST', '/api/links-code', {}),
  joinLink: (code: string, name: string) => call<LinkedComputerInfo>('POST', '/api/links-join', { code, name }),
  unlink: (id: string) => call('POST', `/api/links/${encodeURIComponent(id)}/remove`, {}),
  /** Pair through the link (issue #273): a linked computer's pairing code for its frame here; this computer's page only. */
  // `window`: this window's key for that computer (issue #663); `auto`: by itself, where that computer trusts this screen.
  linkDevicePair: (id: string, opts: { auto?: boolean; window?: string } = {}) => call<{ url: string; expiresAt: number }>('POST', '/api/link-device-pair', { id, ...opts }),
  dismissLinkPairing: (id: string) => call('POST', `/api/link-pairings/${encodeURIComponent(id)}/dismiss`, {}),
  /** The card's Remove device (issue #412): the device it names goes, and the card with it; through the public name too. */
  removeLinkPairingDevice: (id: string) => call('POST', `/api/link-pairings/${encodeURIComponent(id)}/remove-device`, {}),
  // Paired devices (issue #160): managed on this computer; a device sees only itself.
  // `here`: the browser asking (Project-Ledung#482), so Settings can mark it.
  devices: () => call<{ publicName: string | null; devices: DeviceInfo[]; here: string | null }>('GET', '/api/devices'),
  /** A pairing code for a phone or, to show this Ledung in a frame on another computer's page, a computer (issue #241). */
  pairDevice: (kind: 'phone' | 'computer' = 'phone') => call<{ url: string; expiresAt: number; kind: 'phone' | 'computer' }>('POST', '/api/devices-pair', { kind }),
  revokeDevice: (id: string) => call('POST', `/api/devices/${encodeURIComponent(id)}/revoke`, {}),
  /**
   * Lets a device paired through a link set up its passkey in the next 10 minutes (Fluffy-Fluffy-and-Bouncy/
   * Project-Ledung#498): on this computer's own page, or from a phone with its passkey.
   */
  allowDevicePasskey: (id: string) => call<{ until: number }>('POST', `/api/devices/${encodeURIComponent(id)}/allow-passkey`, {}),
  // Rename a browser or phone from this computer's list (Project-Ledung#482); renameDevice is a device's own name.
  renameListedDevice: (id: string, name: string) => call('POST', `/api/devices/${encodeURIComponent(id)}/rename`, { name }),
  thisDevice: () => call<{ remote: false } | { remote: true; device: DeviceInfo; mayAddPasskey: boolean; passkeyNeedsAllow?: boolean; unlockedUntil: number | null }>('GET', '/api/device'),
  /** Unlocks this device for ordinary changes for 30 minutes, or logs a computer on until it logs out (one passkey prompt). */
  unlockDevice: () => call<{ unlockedUntil: number }>('POST', '/api/device-unlock', {}),
  /** The browser in this computer's tab in the desktop app around this page (issue #937): a one-time ticket for the app. */
  browserTicket: () => call<{ ticket: string }>('POST', '/api/browser-ticket', {}),
  /** A one-time link to set this device's passkey up on this Ledung's own page, in a window of its own (issue #241). */
  passkeyEnrolLink: () => call<{ url: string; expiresAt: number }>('POST', '/api/passkey-enrol-link', {}),
  /** Logs this computer device off, or locks this phone (issue #241). */
  logOutDevice: () => call<{ unlockedUntil: null }>('POST', '/api/device-logout', {}),
  // Push notifications to this phone (issue #246).
  pushState: () => call<{ publicKey: string; on: boolean }>('GET', '/api/push'),
  pushOn: (subscription: unknown) => call<{ on: boolean }>('POST', '/api/push', { subscription }),
  pushOff: () => call<{ on: boolean }>('POST', '/api/push-off', {}),
  renameDevice: (name: string) => call<DeviceInfo>('POST', '/api/device-name', { name }),
  /** Sets up this device's passkey: Ledung's options, the phone's Face ID or fingerprint, the answer back. */
  addPasskey: async () => {
    const options = await call<{ challenge: string }>('POST', '/api/passkey-options', {});
    return call<DeviceInfo>('POST', '/api/passkey', { response: await passkeyCalls().create(options) });
  },
};
