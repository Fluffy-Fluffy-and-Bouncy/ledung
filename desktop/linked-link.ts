// The app's connection to a linked computer's Ledung, through its own (issue #937, docs/steps/browser-panel.md, "How the
// app reaches the other computer"): that computer's commands and the app's answers as text, and the streams to its
// localhost as binary frames. No Electron here, so the tests run it.
import { duplexPair, type Duplex } from 'node:stream';
import { decodeFrame, encodeFrame, FRAME, Streams } from '../src/remote/mux.ts';
import { BROWSER_ID_PATTERN, type DesktopAnswer, type DesktopCommand } from '../src/shared/browser.ts';
import { CLOSE_REFUSED, DESKTOP_LINKED_PATH, PAGE_GONE, type LinkedOwn, type MayAnswer, type StreamTarget } from '../src/shared/linked-browser.ts';

/** How long the other computer may take to take the ticket, and to answer a question. */
const CONNECT_MS = 25_000;
const ASK_MS = 10_000;
const NO_ANSWER = 'That computer did not answer.';

export interface LinkedLinkOptions {
  port: number;
  token: string;
  /** The other computer's public name. */
  to: string;
  ticket: string;
  onOwn(own: LinkedOwn): void;
  onCommand(command: DesktopCommand): Promise<DesktopAnswer>;
  /** It ended; `over`: for good (unlinked, unpaired, logged off), not only a page that lost its connection. */
  onClose(over: boolean): void;
}

export class LinkedLink {
  private readonly ws: WebSocket;
  private readonly streams: Streams;
  private nextStream = 1;
  private nextAsk = 1;
  private readonly asks = new Map<number, (a: MayAnswer) => void>();
  private ended = false;
  /** Null once the other computer took the ticket; otherwise why not. */
  readonly ready: Promise<string | null>;

  constructor(opts: LinkedLinkOptions) {
    const ws = new WebSocket(`ws://127.0.0.1:${opts.port}${DESKTOP_LINKED_PATH}`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.streams = new Streams({ send: (data) => { if (ws.readyState === WebSocket.OPEN) ws.send(new Uint8Array(data)); }, get bufferedAmount() { return ws.bufferedAmount; } });
    this.ready = new Promise((resolve) => {
      const late = setTimeout(() => {
        resolve(NO_ANSWER);
        ws.close();
      }, CONNECT_MS);
      ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'hello', token: opts.token, to: opts.to, ticket: opts.ticket })));
      ws.addEventListener('message', (event) => {
        if (typeof event.data !== 'string') return this.frame(Buffer.from(event.data as ArrayBuffer));
        let m: DesktopCommand | LinkedOwn | MayAnswer;
        try {
          m = JSON.parse(event.data) as typeof m;
        } catch {
          return;
        }
        // That computer's word, so anything may come.
        if (!m || typeof m !== 'object') return;
        if ('type' in m) {
          if (m.type === 'own' && BROWSER_ID_PATTERN.test(m.ledung)) {
            clearTimeout(late);
            opts.onOwn(m);
            resolve(null);
          } else if (m.type === 'may') {
            this.asks.get(m.ask)?.(m);
            this.asks.delete(m.ask);
          }
          return;
        }
        void opts.onCommand(m).then((a) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(a));
        });
      });
      ws.addEventListener('error', () => {});
      ws.addEventListener('close', (event) => {
        clearTimeout(late);
        resolve(event.reason || NO_ANSWER);
        this.ended = true;
        this.streams.closeAll();
        for (const [ask, answer] of this.asks) answer({ type: 'may', ask, refused: NO_ANSWER });
        this.asks.clear();
        opts.onClose(event.code === CLOSE_REFUSED && event.reason !== PAGE_GONE);
      });
    });
  }

  get open(): boolean {
    return !this.ended && this.ws.readyState === WebSocket.OPEN;
  }

  close(): void {
    this.ws.close();
    this.streams.closeAll();
  }

  /** Whether a session may browse, as its own Ledung says: its project, or why not. */
  may(session: string): Promise<{ project: string } | { refused: string }> {
    if (!this.open) return Promise.resolve({ refused: NO_ANSWER });
    const ask = this.nextAsk++;
    return new Promise((resolve) => {
      const late = setTimeout(() => {
        this.asks.delete(ask);
        resolve({ refused: NO_ANSWER });
      }, ASK_MS);
      this.asks.set(ask, (a) => {
        clearTimeout(late);
        resolve('project' in a && typeof a.project === 'string' ? { project: a.project } : { refused: 'refused' in a ? String(a.refused) : NO_ANSWER });
      });
      this.ws.send(JSON.stringify({ type: 'may', ask, session }));
    });
  }

  /** A stream to that computer's localhost; null while not connected. */
  stream(target: StreamTarget): Duplex | null {
    if (!this.open) return null;
    const id = this.nextStream++;
    const [ours, theirs] = duplexPair();
    ours.on('error', () => {});
    ours.once('close', () => theirs.destroy());
    theirs.once('close', () => ours.destroy());
    // What http asks of a socket that a stream in memory doesn't have.
    Object.assign(ours, { setTimeout: () => ours, setNoDelay: () => ours, setKeepAlive: () => ours, ref: () => ours, unref: () => ours });
    this.ws.send(new Uint8Array(encodeFrame(FRAME.open, id, Buffer.from(JSON.stringify(target)))));
    this.streams.attach(id, theirs);
    return ours;
  }

  private frame(data: Buffer): void {
    const f = decodeFrame(data);
    if (f) this.streams.receive(f.kind, f.id, f.payload);
  }
}
