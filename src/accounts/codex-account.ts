// The Codex account (issue #580, card 3 of #56): the one OpenAI sign-in Codex sessions and Codex jobs use on this
// computer (more than one is out of scope for v1, research for #56 §3.3). It is a CODEX_HOME folder of its own, made
// by Ledung in its data folder, which the person signs in to with `codex login` in their own terminal, as a Claude
// account is signed in to with Claude Code's own login (#85, #342).
//
// Ledung never reads, copies or passes the sign-in in it (auth.json): whether it is signed in is asked of Codex
// itself (`codex login status`), and only its folder reaches Codex, as CODEX_HOME.
//
// The config's codex.home, when set, wins: it is the folder the config's owner named, and the Codex account then
// stands aside, as the page says.
import fs from 'node:fs';
import path from 'node:path';
import type { CodexModelInfo } from '../shared/protocol.ts';

/** Where the account is kept in the store's meta (no table: there is one at most). */
const ACCOUNT_KEY = 'codexAccount';
/** The models the last Codex session's model/list offered, for the page's lists before a session runs. */
const MODELS_KEY = 'codexModels';

export interface CodexAccountRecord {
  folder: string;
  createdAt: number;
}

export interface MetaStore {
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
  deleteMeta(key: string): void;
}

export class CodexAccountError extends Error {}

export class CodexAccounts {
  private readonly store: MetaStore;
  /** Ledung's data folder: the account's folder is made in it. */
  private readonly dataDir: string;

  constructor(store: MetaStore, dataDir: string) {
    this.store = store;
    this.dataDir = dataDir;
  }

  get(): CodexAccountRecord | null {
    try {
      const r = JSON.parse(this.store.getMeta(ACCOUNT_KEY) ?? 'null');
      return r && typeof r.folder === 'string' ? { folder: r.folder, createdAt: Number(r.createdAt) || 0 } : null;
    } catch {
      return null;
    }
  }

  /** The folder a new account gets: in Ledung's data folder, apart from every Claude account's. */
  defaultFolder(): string {
    return path.join(this.dataDir, 'codex-account');
  }

  /** Adds the account, its folder made and empty until the person signs in to it. One per computer. */
  add(): CodexAccountRecord {
    if (this.get()) throw new CodexAccountError('There is a Codex account already; Ledung uses one OpenAI sign-in per computer.');
    const folder = this.defaultFolder();
    try {
      fs.mkdirSync(folder, { recursive: true });
    } catch (e) {
      throw new CodexAccountError(`Its sign-in folder ${folder} can't be made (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}).`);
    }
    const record = { folder, createdAt: Date.now() };
    this.store.setMeta(ACCOUNT_KEY, JSON.stringify(record));
    return record;
  }

  /** Forgets the account. Its folder stays: it holds the person's sign-in and Codex's own history, theirs to delete. */
  remove(): void {
    this.store.deleteMeta(ACCOUNT_KEY);
  }

  /** The CODEX_HOME Codex runs with: the config's, else the account's, else none (Codex's own, ~/.codex). */
  home(configHome: string | undefined): string | undefined {
    return configHome ?? this.get()?.folder;
  }

  models(): CodexModelInfo[] {
    try {
      const v = JSON.parse(this.store.getMeta(MODELS_KEY) ?? '[]');
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }

  /** Keeps what model/list offered; true when it changed. */
  setModels(models: CodexModelInfo[]): boolean {
    const json = JSON.stringify(models);
    if (json === (this.store.getMeta(MODELS_KEY) ?? '[]')) return false;
    this.store.setMeta(MODELS_KEY, json);
    return true;
  }
}

/**
 * The commands that sign the folder in, for the person's own terminal: macOS and Linux shells, and PowerShell. The
 * folder is quoted for each; `--device-auth` signs in with a code in any browser, which also works over SSH.
 */
export function codexLoginCommands(folder: string, program = 'codex'): { shell: string; powershell: string } {
  const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const ps = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const prog = program === 'codex' ? 'codex' : sh(program);
  const psProg = program === 'codex' ? 'codex' : `& ${ps(program)}`;
  return {
    shell: `CODEX_HOME=${sh(folder)} ${prog} login --device-auth`,
    powershell: `$env:CODEX_HOME = ${ps(folder)}; ${psProg} login --device-auth`,
  };
}
