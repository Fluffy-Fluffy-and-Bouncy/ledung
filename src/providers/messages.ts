// What an agent's connection has to say, queued for the session to read (Codex's and the ACP agents').

/** A message queue the session reads; ends with the connection, or throws its error. */
export class Messages implements AsyncIterable<unknown> {
  private readonly queue: unknown[] = [];
  private wake: (() => void) | null = null;
  private done = false;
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

  async *[Symbol.asyncIterator](): AsyncIterator<unknown> {
    for (;;) {
      while (this.queue.length) yield this.queue.shift();
      if (this.done) {
        if (this.error) throw this.error;
        return;
      }
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}
