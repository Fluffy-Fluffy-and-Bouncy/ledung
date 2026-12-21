// A pairing a linked computer asked for (issue #273, docs/steps/computer-tabs-link.md part 2), in Waiting for you on
// the computer that was paired with: a browser on the other computer's own screen can now look at this one's sessions,
// so it is never unseen here. It changes nothing until it has a passkey and logs on with it (#244), and it may set up
// that passkey only after Allow passkey here, on this computer's own screen or from a phone with its passkey
// (Fluffy-Fluffy-and-Bouncy/Project-Ledung#498). Remove device takes it away at once.
import { useEffect, useState } from 'react';
import type { LinkPairingInfo } from '../../../src/shared/protocol.ts';
import { api } from '../api.ts';
import { inFrame } from '../computerFrame.ts';

type Run = (action: () => Promise<unknown>) => Promise<void>;

export function LinkPairingCard({ pairing, run }: { pairing: LinkPairingInfo; run: Run }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = (action: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    void run(() => action().catch((e) => setProblem((e as Error).message))).finally(() => setBusy(false));
  };
  const at = new Date(pairing.at).toLocaleString();
  const { device } = pairing;
  // Drawn again when the yes runs out, so its line goes then.
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (pairing.passkeyAllowedUntil === undefined) return;
    const t = setTimeout(() => setNow(Date.now()), Math.max(0, pairing.passkeyAllowedUntil - Date.now()) + 500);
    return () => clearTimeout(t);
  }, [pairing.passkeyAllowedUntil, now]);
  const allowed = pairing.passkeyAllowedUntil !== undefined && pairing.passkeyAllowedUntil > now;
  return (
    <div className="new-computer">
      <div className="new-computer-head">{device ? <>{pairing.computer} paired <code>{device.name}</code> through the link</> : <>{pairing.computer} opened a pairing through the link</>}</div>
      <p className="muted">
        {device
          ? `At ${at}, from ${pairing.computer}'s own screen. It can look at this computer's sessions, questions and chats. It can change nothing until it has a passkey and logs on with it, and it can set up a passkey only once you allow it here.`
          : `At ${at}, from ${pairing.computer}'s own screen: a pairing code for a browser there, good for 10 minutes. Nothing has paired with it yet.`}
      </p>
      {device && allowed && <p className="muted">Passkey allowed: it can set it up until {new Date(pairing.passkeyAllowedUntil!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.</p>}
      <div className="restart-confirm">
        {/* Not in another computer's frame of this one: such a device can't allow a passkey, so the button would only be refused. */}
        {device && !pairing.passkeySet && !inFrame() && <button className="small" disabled={busy} onClick={() => act(() => api.allowDevicePasskey(device.id))} title={`Lets this browser on ${pairing.computer} set up its passkey in the next 10 minutes. Only if you just paired it there yourself.`}>Allow passkey</button>}
        {device && <button className="small" disabled={busy} onClick={() => act(() => api.removeLinkPairingDevice(pairing.id))}>Remove device</button>}
        <button className="small" disabled={busy} onClick={() => act(() => api.dismissLinkPairing(pairing.id))} title="Takes this card away; the device stays in Settings → Phones">OK</button>
      </div>
      {problem && <p className="restart-problem">{problem}</p>}
    </div>
  );
}
