// Linked computers, the hivemind's first step (issue #245, docs/steps/manager-link.md step 1): two of a person's
// Ledungs link once, each with a key for calling the other, and reach each other over each other's public name,
// end to end, exactly as a phone does (decision 7.1 there: no relay change).
//
// Linking (manager-link.md, "Linking two computers"):
// 1. Computer 1 makes a link code in Settings: its public name and a one-time secret, 10 minutes, used once.
// 2. Computer 2, given the code, makes the key K21 that computer 1 will call it with, and sends code, its own public
//    name and K21 to computer 1's /link/pair.
// 3. Computer 1 calls back computer 2's public name, /link/confirm, with K21: only the Ledung that really holds that
//    name knows K21, so a code holder can't link computer 1 to a name that isn't theirs. Then it answers step 2 with
//    K12, the key computer 2 will call it with.
// 4. Each keeps the key it sends and the SHA-256 of the key it accepts in links.json in remoteDir(), private to this
//    user like the keys next to it; never in the config, the repository or a release.
//
// Only HTTPS to the other's public name, its certificate checked as for any site; the server only lets /link/* in
// through the tunnel over TLS (server.ts), never locally.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';
import WebSocket from 'ws';
import { PUBLIC_NAME } from '../config.ts';
import { LINKED_BROWSER_VERSION } from '../shared/linked-browser.ts';
import { writeFileSafely } from '../platform/safe-write.ts';

export const LINKS_FILE = 'links.json';
/** links.json's last save, kept next to it and loaded when links.json can't be (issue #460). */
export const BACKUP_SUFFIX = '.bak';

/** The links in a links.json; throws when it isn't one (not JSON, or no list of links). */
function parseLinks(text: string): Saved[] {
  const data = JSON.parse(text) as { links?: unknown } | null;
  if (!data || typeof data !== 'object' || !Array.isArray(data.links)) throw new Error('it holds no list of links');
  return (data.links as Saved[]).filter((l) => l && typeof l.sendKey === 'string' && typeof l.acceptSha256 === 'string');
}
export const LINK_CODE_MS = 10 * 60 * 1000;
/** How long computer 2 waits for computer 1's callback after sending the code. */
export const CONFIRM_MS = 60 * 1000;
const REQUEST_MS = 15_000;
/** A file's call (issue #158): up to 5 MB through the relay, so longer than a message's; offline still fails at once. */
const FILE_REQUEST_MS = 120_000;
const MAX_ANSWER = 16 * 1024;
const TOUCH_MS = 60 * 1000;
const SECRET_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const SECRET_LENGTH = 24;
const SECRET = new RegExp(`^[${SECRET_CHARS}]{${SECRET_LENGTH}}$`);
/**
 * How long computer 1 waits for computer 2's callback: well inside computer 2's own wait for the whole pairing, so
 * computer 1 never saves a link computer 2 has already given up on (review 250, Minor 3).
 */
const CONFIRM_CALL_MS = 8_000;
const KEY = /^[A-Za-z0-9_-]{43}$/;

/** A linked computer as the page sees it: never its keys. */
export interface LinkedComputer {
  id: string;
  name: string;
  publicName: string;
  linkedAt: number;
  lastUsedAt: number | null;
  /** The port its Ledung listens on there, as it told this one (issue #273); left out: not told, 4317. */
  port?: number;
  /**
   * This computer trusts that computer's own screen (issue #313, docs/steps/trusted-computer.md): its frame here acts
   * with that computer's vouch instead of a passkey. Since when, and where it was set; left out: not trusted.
   */
  trustedAt?: number;
  trustedFrom?: 'here' | 'phone';
  /** That computer trusts this one's own screen, as it told over the link (issue #313): the key on its tab here. */
  trustsUs?: boolean;
  /**
   * Whether that computer's Ledung has the browser for its tab in the desktop app (issue #937), as it told; false: it
   * is from before that; left out: not heard from since this one has it.
   */
  browser?: boolean;
}

interface Saved extends LinkedComputer {
  /** The key this Ledung sends to it. */
  sendKey: string;
  /** SHA-256 (hex) of the key it sends to this Ledung. */
  acceptSha256: string;
}

/** A refusal with the HTTP status the link route answers with. */
export class LinkError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface LinkedOptions {
  /** remoteDir(). */
  dir: string;
  /** This Ledung's public name. */
  publicName: string;
  /** Opens TLS to another Ledung's public name; default: port 443 of that name, its certificate checked as usual. */
  connect?: (publicName: string) => tls.TLSSocket;
  /** The name a computer linked from elsewhere is shown with at first (the computer tabs' name for it, #232). */
  nameFor?: (publicName: string) => string | null;
  /** This Ledung's own port, told to linked computers so their pages may frame this one's local page (issue #273). */
  port?: number;
  /** A link was made or dropped, or a linked computer's port changed: the computer tabs and frames follow (#273). */
  onChange?: () => void;
  /**
   * The sentence a file transfer is refused with while the relay caps this computer's owner (issue #161): `sending`
   * for one going out, otherwise for one coming in (a streamed file's pull, #177); null: not capped.
   */
  relayCap?: (sending: boolean) => string | null;
  /** This Ledung has the browser for its tab in a linked computer's app (issue #937), so it says so. */
  browser?: boolean;
  now?: () => number;
}

const portOf = (raw: unknown): { port?: number } => {
  const port = linkPort(raw);
  return port ? { port } : {};
};
/** What a linked computer's hello or pairing says of the browser (issue #937): a Ledung from before it says nothing. */
const browserOf = (raw: unknown): { browser: boolean } => ({ browser: typeof raw === 'number' && raw >= 1 });
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const newKey = () => crypto.randomBytes(32).toString('base64url');
const sameHash = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

/** A computer's name as the person typed it: trimmed, one line, short. */
export function computerName(raw: unknown, fallback: string): string {
  const name = typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40) : '';
  return name || fallback;
}

/** A port another Ledung told, or undefined when it told none or nothing usable. */
export function linkPort(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 0 && raw < 65536 ? raw : undefined;
}

/** "<public name>/<secret>"; null: not a link code. */
export function parseLinkCode(raw: unknown): { publicName: string; secret: string } | null {
  if (typeof raw !== 'string') return null;
  const m = /^([^/\s]+)\/([a-z0-9]+)$/.exec(raw.trim().replace(/^https:\/\//, ''));
  if (!m || !PUBLIC_NAME.test(m[1]!.toLowerCase()) || m[2]!.length !== SECRET_LENGTH) return null;
  return { publicName: m[1]!.toLowerCase(), secret: m[2]! };
}

/**
 * TLS to a linked computer's public name through "host:port" instead of the name's own address: for a loopback with
 * a local relay, where the name is not in DNS. The certificate is still checked for the name.
 */
export function connectVia(hostPort: string): (publicName: string) => tls.TLSSocket {
  const at = hostPort.lastIndexOf(':');
  const host = hostPort.slice(0, at);
  const port = Number(hostPort.slice(at + 1));
  return (publicName) => tls.connect({ host, port, servername: publicName, ALPNProtocols: ['http/1.1'] });
}

/** The key in an "Authorization: Bearer" header, or null. */
function bearer(header: string | undefined): string | null {
  const m = /^Bearer ([A-Za-z0-9_-]+)$/.exec(header ?? '');
  return m && KEY.test(m[1]!) ? m[1]! : null;
}

export class LinkedComputers {
  private readonly opts: LinkedOptions;
  private readonly file: string;
  private readonly now: () => number;
  private code: { secret: string; expiresAt: number } | null = null;
  /** Computer 2's side while computer 1 calls back: the SHA-256 of K21 → the name it was sent to, until when. */
  private readonly pending = new Map<string, { publicName: string; until: number }>();

  constructor(opts: LinkedOptions) {
    this.opts = opts;
    this.file = path.join(opts.dir, LINKS_FILE);
    this.now = opts.now ?? Date.now;
  }

  list(): LinkedComputer[] {
    return this.read().map(({ sendKey: _s, acceptSha256: _a, ...view }) => view);
  }

  /** A new link code, replacing an open one. */
  newCode(): { code: string; expiresAt: number } {
    const secret = Array.from(crypto.randomBytes(SECRET_LENGTH), (b) => SECRET_CHARS[b % SECRET_CHARS.length]).join('');
    const expiresAt = this.now() + LINK_CODE_MS;
    this.code = { secret, expiresAt };
    return { code: `${this.opts.publicName}/${secret}`, expiresAt };
  }

  /** Computer 2: link with the computer whose code this is, named `name` here. */
  async join(rawCode: unknown, rawName: unknown): Promise<LinkedComputer> {
    const code = parseLinkCode(rawCode);
    if (!code) throw new LinkError(400, 'That is not a link code. It looks like name.example.com/abc…, from Settings → Linked computers on the other computer.');
    if (code.publicName === this.opts.publicName) throw new LinkError(400, 'That code is this computer\'s own.');
    if (this.read().some((l) => l.publicName === code.publicName)) throw new LinkError(400, `This computer is already linked with ${code.publicName}. Unlink it first.`);
    const k21 = newKey();
    this.pending.set(sha256(k21), { publicName: code.publicName, until: this.now() + CONFIRM_MS });
    try {
      const answer = await this.call(code.publicName, '/link/pair', { code: code.secret, publicName: this.opts.publicName, key: k21, ...this.ownPort() });
      const k12 = typeof answer.key === 'string' && KEY.test(answer.key) ? answer.key : null;
      if (!k12) throw new LinkError(502, `${code.publicName} gave no usable key.`);
      return this.save({ name: computerName(rawName, this.defaultName(code.publicName)), publicName: code.publicName, sendKey: k12, acceptSha256: sha256(k21), ...portOf(answer.port), ...browserOf(answer.browser) });
    } finally {
      this.pending.delete(sha256(k21));
    }
  }

  /** Computer 1's /link/pair: the code, then the callback to the name given, then the key back. */
  async pair(body: Record<string, unknown>): Promise<{ key: string; port?: number }> {
    const open = this.code;
    if (!open || this.now() >= open.expiresAt) {
      this.code = null;
      throw new LinkError(403, 'No link code is open on this computer.');
    }
    const given = typeof body.code === 'string' ? body.code : '';
    // Only the code's own alphabet is compared: anything else is a wrong guess, never an error (review 250, Minor 1).
    // Wrong guesses don't close the code: its 124 bits need no limit, and every guess comes through the relay alike, so
    // a limit could not tell a stranger from the other computer and would let anyone who sees the public name close
    // it (review 250, Minor 2).
    if (!SECRET.test(given) || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(open.secret))) {
      throw new LinkError(403, 'That link code is not valid here.');
    }
    // Used once, also when what follows fails: a new code is one click.
    this.code = null;
    const peer = typeof body.publicName === 'string' ? body.publicName.toLowerCase() : '';
    const k21 = typeof body.key === 'string' && KEY.test(body.key) ? body.key : null;
    if (!PUBLIC_NAME.test(peer) || peer === this.opts.publicName || !k21) throw new LinkError(400, 'Send the code, your public name and your key.');
    if (this.read().some((l) => l.publicName === peer)) throw new LinkError(409, `${this.opts.publicName} is already linked with ${peer}.`);
    const nonce = crypto.randomBytes(16).toString('hex');
    const back = await this.call(peer, '/link/confirm', { nonce }, k21, CONFIRM_CALL_MS).catch((e: Error) => {
      throw new LinkError(502, `${this.opts.publicName} could not confirm ${peer}: ${e.message}`);
    });
    if (back.nonce !== nonce) throw new LinkError(502, `${peer} did not confirm the link.`);
    const k12 = newKey();
    this.save({ name: this.defaultName(peer), publicName: peer, sendKey: k21, acceptSha256: sha256(k12), ...portOf(body.port), ...browserOf(body.browser) });
    return { key: k12, ...this.ownPort() };
  }

  /** Computer 2's /link/confirm: only while its own join waits, only with the key it just sent. */
  confirm(authorization: string | undefined, body: Record<string, unknown>): { nonce: string } {
    const key = bearer(authorization);
    const hit = key ? this.pending.get(sha256(key)) : undefined;
    if (!hit || this.now() >= hit.until) throw new LinkError(401, 'Not a link this computer is making.');
    if (typeof body.nonce !== 'string' || !/^[0-9a-f]{32}$/.test(body.nonce)) throw new LinkError(400, 'Send the nonce.');
    return { nonce: body.nonce };
  }

  /** The linked computer whose key this is (constant-time on the hash), its last use noted; null: none. */
  byKey(authorization: string | undefined): LinkedComputer | null {
    const key = bearer(authorization);
    if (!key) return null;
    const hash = sha256(key);
    const links = this.read();
    const hit = links.find((l) => sameHash(l.acceptSha256, hash));
    if (!hit) return null;
    const at = this.now();
    if (hit.lastUsedAt === null || at - hit.lastUsedAt >= TOUCH_MS) {
      hit.lastUsedAt = at;
      this.write(links);
    }
    return this.list().find((l) => l.id === hit.id)!;
  }

  /** Unlinks here at once, then tells the other computer, which drops its side too; a failure there is only logged. */
  remove(id: string): LinkedComputer | null {
    const links = this.read();
    const gone = links.find((l) => l.id === id);
    if (!gone) return null;
    this.write(links.filter((l) => l.id !== id));
    this.opts.onChange?.();
    this.call(gone.publicName, '/link/unlink', {}, gone.sendKey).catch((e: Error) => {
      console.log(`Linked computers: unlinked ${gone.publicName} here; telling it failed (${e.message}). Its key no longer works here.`);
    });
    const { sendKey: _s, acceptSha256: _a, ...view } = gone;
    return view;
  }

  /** The other computer unlinked: its side goes here too. */
  dropped(id: string): void {
    const links = this.read();
    if (!links.some((l) => l.id === id)) return;
    this.write(links.filter((l) => l.id !== id));
    this.opts.onChange?.();
  }

  /**
   * /link/hello from a linked computer: the port it told, kept when it changed, and whether it trusts this computer's
   * screen (issue #313); this one's own port back, and whether this one trusts it.
   */
  hello(id: string, body: Record<string, unknown>): { port?: number; trusts?: true } {
    this.notePort(id, linkPort(body.port));
    // Said only when true, so a Ledung from before trust (which never says it) counts as not trusting.
    this.noteTrustsUs(id, body.trusts === true);
    this.noteBrowser(id, browserOf(body.browser).browser);
    return { ...this.ownPort(), ...(this.trusted(id) ? { trusts: true as const } : {}) };
  }

  /** Whether this computer trusts that linked computer's own screen (issue #313). */
  trusted(id: string): boolean {
    return typeof this.read().find((l) => l.id === id)?.trustedAt === 'number';
  }

  /**
   * Trusts that linked computer's own screen, or stops (issue #313), and tells it, so its tab here shows the key; a
   * failure to tell is only logged, and the next hello carries it. Returns the link, or null when there is none.
   */
  setTrust(id: string, on: boolean, from: 'here' | 'phone'): LinkedComputer | null {
    const links = this.read();
    const link = links.find((l) => l.id === id);
    if (!link) return null;
    if (on) {
      link.trustedAt = this.now();
      link.trustedFrom = from;
    } else {
      delete link.trustedAt;
      delete link.trustedFrom;
    }
    this.write(links);
    this.opts.onChange?.();
    this.call(link.publicName, '/link/trust', { trusts: on }, link.sendKey).catch((e: Error) => {
      console.log(`Linked computers: could not tell ${link.publicName} that this computer ${on ? 'trusts' : 'no longer trusts'} its screen (${e.message}).`);
    });
    return this.list().find((l) => l.id === id) ?? null;
  }

  /** /link/trust, or a hello: whether that computer trusts this one's own screen, for the key on its tab (issue #313). */
  noteTrustsUs(id: string, trusts: boolean): void {
    const links = this.read();
    const link = links.find((l) => l.id === id);
    if (!link || !!link.trustsUs === trusts) return;
    if (trusts) link.trustsUs = true;
    else delete link.trustsUs;
    this.write(links);
    this.opts.onChange?.();
  }

  /**
   * Tells every linked computer this Ledung's port, and keeps the port each answers with (issue #273): at start, so a
   * port changed since linking reaches the other side. A computer that is offline then tells its own at its start.
   */
  helloAll(): void {
    for (const link of this.read()) {
      this.call(link.publicName, '/link/hello', { ...this.ownPort(), ...(typeof link.trustedAt === 'number' ? { trusts: true } : {}) }, link.sendKey)
        .then((answer) => {
          this.notePort(link.id, linkPort(answer.port));
          this.noteTrustsUs(link.id, answer.trusts === true);
          this.noteBrowser(link.id, browserOf(answer.browser).browser);
        })
        .catch((e: Error) => console.log(`Linked computers: no hello from ${link.publicName} (${e.message}).`));
    }
  }

  private notePort(id: string, port: number | undefined): void {
    if (port === undefined) return;
    const links = this.read();
    const link = links.find((l) => l.id === id);
    if (!link || link.port === port) return;
    link.port = port;
    this.write(links);
    this.opts.onChange?.();
  }

  /** Whether that computer's Ledung has the browser for its tab (issue #937), for the note above it when it hasn't. */
  private noteBrowser(id: string, browser: boolean): void {
    const links = this.read();
    const link = links.find((l) => l.id === id);
    if (!link || link.browser === browser) return;
    link.browser = browser;
    this.write(links);
    this.opts.onChange?.();
  }

  private ownPort(): { port?: number; browser?: number } {
    return { ...(this.opts.port ? { port: this.opts.port } : {}), ...(this.opts.browser ? { browser: LINKED_BROWSER_VERSION } : {}) };
  }

  /**
   * A live connection to a linked computer's `/link/` route, with this computer's key for it (issue #937): TLS that
   * ends at that Ledung, as every call here. Null: no such link.
   */
  openSocket(id: string, route: string): WebSocket | null {
    const link = this.read().find((l) => l.id === id);
    if (!link) return null;
    const connect = this.opts.connect ?? ((name: string) => tls.connect({ host: name, port: 443, servername: name, ALPNProtocols: ['http/1.1'] }));
    return new WebSocket(`wss://${link.publicName}${route}`, {
      createConnection: (() => connect(link.publicName)) as never, headers: { Authorization: `Bearer ${link.sendKey}` },
      handshakeTimeout: REQUEST_MS, maxPayload: 32 * 1024 * 1024, perMessageDeflate: false,
    });
  }

  /** Calls another linked computer by its id, with this computer's key for it: the managers' calls (#245). */
  async callLinked(id: string, route: string, body: Record<string, unknown>, timeoutMs = REQUEST_MS): Promise<Record<string, unknown>> {
    const link = this.read().find((l) => l.id === id);
    if (!link) throw new LinkError(404, 'No such linked computer.');
    return this.call(link.publicName, route, body, link.sendKey, timeoutMs);
  }

  /** The relay caps this computer's owner (issue #161): the sentence a file going out (`sending`) or coming in is refused with; null: not capped. */
  relayCap(sending = true): string | null {
    return this.opts.relayCap?.(sending) ?? null;
  }

  /**
   * A file's bytes to a linked computer (issue #158): one POST of the raw bytes, what they are in the query, the JSON
   * answer back as for every call.
   */
  async sendBytes(id: string, route: string, query: Record<string, string>, bytes: Buffer, timeoutMs = FILE_REQUEST_MS): Promise<Record<string, unknown>> {
    const link = this.read().find((l) => l.id === id);
    if (!link) throw new LinkError(404, 'No such linked computer.');
    return this.call(link.publicName, `${route}?${new URLSearchParams(query)}`, { type: 'application/octet-stream', data: bytes }, link.sendKey, timeoutMs);
  }

  /**
   * A streamed file from a linked computer (issue #159): GET `route`, from byte `from` on (Range), the answer's body
   * to read as a stream, never held here. An idle limit instead of one for the whole transfer: no byte for `idleMs`
   * cuts it off. A refusal (4xx) rejects with a LinkError of that status; offline or cut off, with the reason.
   */
  fetchStream(id: string, route: string, query: Record<string, string>, from: number, idleMs: number): Promise<{ body: IncomingMessage; start: number }> {
    const link = this.read().find((l) => l.id === id);
    if (!link) return Promise.reject(new LinkError(404, 'No such linked computer.'));
    const connect = this.opts.connect ?? ((name: string) => tls.connect({ host: name, port: 443, servername: name, ALPNProtocols: ['http/1.1'] }));
    const publicName = link.publicName;
    return new Promise((resolve, reject) => {
      const req = https.request({
        method: 'GET', path: `${route}?${new URLSearchParams(query)}`, createConnection: () => connect(publicName),
        // Keep-alive, and the connection closed here once the body is read: with "Connection: close" (Node's default
        // without an agent) the other Ledung closes as soon as it has written the last byte, and the tunnel stream drops
        // what was still on its way (seen in the tests of #159: the last 128 KiB of a 6 MB file cut off).
        headers: { Host: publicName, Authorization: `Bearer ${link.sendKey}`, Connection: 'keep-alive', ...(from > 0 ? { Range: `bytes=${from}-` } : {}) },
      }, (res) => {
        res.once('end', () => req.destroy());
        if (res.statusCode === 200 || res.statusCode === 206) {
          const range = /^bytes (\d+)-\d+\/\d+$/.exec(String(res.headers['content-range'] ?? ''));
          resolve({ body: res, start: res.statusCode === 206 && range ? Number(range[1]) : 0 });
          return;
        }
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => {
          text += d;
          if (text.length > MAX_ANSWER) req.destroy(new Error('the answer is too long'));
        });
        res.on('end', () => {
          let error = '';
          try {
            const json = JSON.parse(text) as Record<string, unknown>;
            if (typeof json.error === 'string') error = `: ${json.error}`;
          } catch { /* an error page: the status says enough */ }
          reject(new LinkError(res.statusCode ?? 502, `${publicName} answered ${res.statusCode}${error}`));
        });
      });
      // The socket's idle time, also while the body streams: setTimeout on the request is per socket inactivity.
      req.setTimeout(idleMs, () => req.destroy(new Error(`no byte for ${idleMs / 1000} s`)));
      req.on('error', (e) => reject(e instanceof LinkError ? e : new LinkError(502, /before secure TLS|ECONNRESET|socket hang up/.test(e.message)
        ? `${publicName} is offline (its Ledung is not connected to the relay).`
        : `${publicName} could not be reached: ${e.message}`)));
      req.end();
    });
  }

  private defaultName(publicName: string): string {
    return computerName(this.opts.nameFor?.(publicName), publicName.split('.')[0]!);
  }

  private save(entry: Omit<Saved, 'id' | 'linkedAt' | 'lastUsedAt'>): LinkedComputer {
    const saved: Saved = { id: crypto.randomUUID(), linkedAt: this.now(), lastUsedAt: null, ...entry };
    this.write([...this.read(), saved]);
    this.opts.onChange?.();
    const { sendKey: _s, acceptSha256: _a, ...view } = saved;
    return view;
  }

  private read(): Saved[] {
    try {
      return parseLinks(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      // No file: no links, and no backup either (a file deleted by hand clears the list).
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      // Left as zeros by a crash, say, or unreadable (issue #460): the backup, written the same way just before, keeps
      // the links.
      const backup = `${this.file}${BACKUP_SUFFIX}`;
      let links: Saved[];
      try {
        links = parseLinks(fs.readFileSync(backup, 'utf8'));
      } catch (b) {
        console.log(`Linked computers: ${this.file} can't be read: ${(e as Error).message}; nor can its backup: ${(b as Error).message}`);
        return [];
      }
      console.log(`Linked computers: ${this.file} can't be read: ${(e as Error).message}; loaded ${links.length} link(s) from its backup ${backup}`);
      try {
        // Put back, so the next read finds it and the log says this once.
        writeFileSafely(this.file, JSON.stringify({ links }, null, 2), { mode: 0o600, temp: `${this.file}.${process.pid}.new` });
      } catch (w) {
        console.log(`Linked computers: ${this.file} could not be put back from its backup: ${(w as Error).message}`);
      }
      return links;
    }
  }

  /** The backup first, then the file, each written durably: a crash during either leaves the other whole (#460). */
  private write(links: Saved[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const text = JSON.stringify({ links }, null, 2);
    const backup = `${this.file}${BACKUP_SUFFIX}`;
    writeFileSafely(backup, text, { mode: 0o600, temp: `${backup}.${process.pid}.new` });
    writeFileSafely(this.file, text, { mode: 0o600, temp: `${this.file}.${process.pid}.new` });
  }

  /** One POST to another Ledung's public name over TLS; the JSON answer, or an error with the reason. */
  private call(publicName: string, route: string, body: Record<string, unknown> | { type: string; data: Buffer }, key?: string, timeoutMs = REQUEST_MS): Promise<Record<string, unknown>> {
    const raw = Buffer.isBuffer(body.data) ? body as { type: string; data: Buffer } : null;
    const data = raw ? raw.data : JSON.stringify(body);
    const connect = this.opts.connect ?? ((name: string) => tls.connect({ host: name, port: 443, servername: name, ALPNProtocols: ['http/1.1'] }));
    return new Promise((resolve, reject) => {
      const req = https.request({
        method: 'POST', path: route, createConnection: () => connect(publicName),
        headers: { Host: publicName, 'Content-Type': raw ? raw.type : 'application/json', 'Content-Length': Buffer.byteLength(data), ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => {
          text += d;
          if (text.length > MAX_ANSWER) req.destroy(new Error('the answer is too long'));
        });
        res.on('end', () => {
          let json: Record<string, unknown> = {};
          try {
            json = JSON.parse(text) as Record<string, unknown>;
          } catch { /* an error page: the status says enough */ }
          if (res.statusCode === 200) resolve(json);
          else reject(new LinkError(502, `${publicName} answered ${res.statusCode}${typeof json.error === 'string' ? `: ${json.error}` : ''}`));
        });
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error(`no answer within ${timeoutMs / 1000} s`)));
      // The relay closes a stream for a Ledung that isn't connected before any TLS (spike #245, finding 6).
      req.on('error', (e) => reject(e instanceof LinkError ? e : new LinkError(502, /before secure TLS|ECONNRESET|socket hang up/.test(e.message)
        ? `${publicName} is offline (its Ledung is not connected to the relay).`
        : `${publicName} could not be reached: ${e.message}`)));
      req.end(data);
    });
  }
}
