// What an agent's connection has to say, queued for the session to read (Codex's and the ACP agents').

/** A message queue the session reads; ends with the connection, or throws its error. */
export class Messages implements AsyncIterable<unknown> {
  private readonly queue: unknown[] = [];
  private wake: (() => void) | null = null;
  private done = false;
  private readers: (() => void)[] = [];
  private error: Error | null = null;

  push(m: unknown): void {
    this.queue.push(m);
    this.wake?.();
  }

  end(error?: Error): void {
    if (this.done) return;
    this.done = true;
    this.error = error ?? null;
    this.wake?.();
  }

  /** Resolves once the session has taken in all that was said so far. */
  read(): Promise<void> {
    if (this.done || (this.wake && !this.queue.length)) return Promise.resolve();
    return new Promise((r) => this.readers.push(r));
  }

  async *[Symbol.asyncIterator](): AsyncIterator<unknown> {
    for (;;) {
      while (this.queue.length) yield this.queue.shift();
      for (const r of this.readers.splice(0)) r();
      if (this.done) {
        if (this.error) throw this.error;
        return;
      }
      if (!this.queue.length) await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}
