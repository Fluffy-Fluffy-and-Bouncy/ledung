// The app's own connection to its Ledung for the browser (issue #749, docs/steps/browser-panel.md, "The app's
// connection to Ledung"): from the main process to ws://127.0.0.1:<port>/desktop, signed in with the data folder's
// token as its first message (never in the address). The core sends commands; the app answers each. It reconnects
// while the app shows that Ledung, so a Ledung restart finds the tabs again.
import { DESKTOP_PATH, type DesktopAnswer, type DesktopCommand, type DesktopOwn } from '../src/shared/browser.ts';
import type { Browsers } from './browser.ts';
import { linkedOrigins } from './permissions.ts';

const RETRY_MS = 3000;

export class BrowserLink {
  private socket: WebSocket | null = null;
  private target: { port: number; token: string } | null = null;
  private retry: NodeJS.Timeout | null = null;
  private readonly browsers: Browsers;
  private readonly onLinked: (origins: string[]) => void;

  /** `onLinked`: the linked computers' pages (#872), each time the core tells; none for another Ledung until it does. */
  constructor(browsers: Browsers, onLinked: (origins: string[]) => void) {
    this.browsers = browsers;
    this.onLinked = onLinked;
  }

  /** Connects to the Ledung on this port (attach found it), or keeps the connection it has to that one. */
  connect(port: number, token: string): void {
    if (this.target?.port === port && this.target.token === token && this.socket) return;
    if (this.target?.port !== port || this.target.token !== token) this.onLinked([]);
    this.target = { port, token };
    this.close();
    this.open();
  }

  private close(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const old = this.socket;
    this.socket = null;
    old?.close();
  }

  private open(): void {
    const target = this.target;
    if (!target) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(`ws://127.0.0.1:${target.port}${DESKTOP_PATH}`);
    } catch {
      this.later();
      return;
    }
    this.socket = ws;
    ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'hello', token: target.token })));
    ws.addEventListener('message', (event) => void this.handle(ws, String(event.data)));
    ws.addEventListener('close', () => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.later();
    });
    ws.addEventListener('error', () => {});
  }

  private later(): void {
    if (this.retry || !this.target) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      if (!this.socket) this.open();
    }, RETRY_MS);
  }

  private async handle(ws: WebSocket, raw: string): Promise<void> {
    let message: DesktopCommand | DesktopOwn;
    try {
      message = JSON.parse(raw) as DesktopCommand | DesktopOwn;
    } catch {
      return;
    }
    if ('type' in message) {
      if (message.type === 'own') {
        this.browsers.setOwn(message.own);
        this.onLinked(linkedOrigins(message.linked));
        if (typeof message.ledung === 'string') this.browsers.setLedung(message.ledung);
      }
      return;
    }
    let answer: DesktopAnswer;
    try {
      if (message.op === 'open') answer = { id: message.id, ok: true, page: await this.browsers.open(message.session, message.project, message.url) };
      else if (message.op === 'read') {
        const { text, ...page } = await this.browsers.read(message.session);
        answer = { id: message.id, ok: true, page, text };
      } else if (message.op === 'screenshot') {
        const { png, ...page } = await this.browsers.screenshot(message.session);
        answer = { id: message.id, ok: true, page, png };
      } else answer = { id: (message as { id: number }).id, ok: false, error: 'This desktop app does not know that browser command; update it.' };
    } catch (e) {
      answer = { id: message.id, ok: false, error: (e as Error).message };
    }
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(answer));
  }
}
