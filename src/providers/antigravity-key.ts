// The API key Google's Antigravity runs with (issue #931): an entry of its own in the macOS login Keychain, which the
// person adds. Ledung reads it at each start, gives it to Antigravity alone, and never writes, stores or shows it.
import { runWithInput } from '../runners/runner.ts';

const SERVICE = 'Ledung Antigravity';
const ACCOUNT = 'gemini-api-key';

/** What the person runs once, in their own terminal: `security` asks for the key, so it is in no command line or history. */
export const ANTIGRAVITY_KEY_COMMAND = `security add-generic-password -U -s "${SERVICE}" -a "${ACCOUNT}" -w`;

/** The key; throws with how to add it. `run`: for tests. */
export async function readAntigravityKey(run: typeof runWithInput = runWithInput): Promise<string> {
  let key: string;
  try {
    key = (await run('security', ['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w'], null, 15_000)).stdout.trim();
  } catch (e) {
    // 44: no such entry.
    if ((e as { code?: unknown }).code !== 44) throw new Error("Ledung could not read Antigravity's API key from the macOS Keychain. Unlock the Keychain and start the session again.");
    key = '';
  }
  if (!key) throw new Error(`Antigravity has no API key yet. Accept Google's terms for Antigravity and the Gemini API yourself first, make a key, then run this in your own terminal, which asks for the key: ${ANTIGRAVITY_KEY_COMMAND} . Commands an Antigravity session runs can see that key, so use one made for this.`);
  return key;
}

/** Takes keys out of what is stored and shown. */
export class KeyBlanker {
  private readonly keys = new Set<string>();

  add(key: string): string {
    // A short one would blank ordinary words; no real key is.
    if (key.length >= 8) this.keys.add(key);
    return key;
  }

  blank(text: string): string {
    let out = text;
    for (const k of this.keys) out = out.replaceAll(k, "[Antigravity's API key]");
    return out;
  }

  blankDeep<T>(data: T): T {
    if (!this.keys.size) return data;
    if (typeof data === 'string') return this.blank(data) as T;
    if (Array.isArray(data)) return data.map((d) => this.blankDeep(d)) as T;
    if (data && typeof data === 'object') return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, this.blankDeep(v)])) as T;
    return data;
  }
}
