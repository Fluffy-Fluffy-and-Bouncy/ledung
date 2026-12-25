import net from 'node:net';

/** Ends a session host a test started, by its own pipe; quietly when it is gone already. */
export function stopHost(pipe: string, secret: string | undefined): Promise<void> {
  return new Promise((resolve) => {
    const s = net.connect(pipe);
    s.on('connect', () => s.write(`#hello ${JSON.stringify({ from: 0, secret })}\n#stop\n`));
    s.on('data', () => {});
    s.on('close', () => resolve());
    s.on('error', () => resolve());
    setTimeout(() => { s.destroy(); resolve(); }, 5000).unref();
  });
}
