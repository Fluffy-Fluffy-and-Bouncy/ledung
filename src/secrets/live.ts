// One session's side of the locked secrets (issue #468): what its Claude Code gets at launch, keeping its
// runtime files current while it runs, its messages as Claude reads them, and the clean-up when it ends.
import fs from 'node:fs';
import path from 'node:path';
import { expandSecrets, expandSecretsForShell, tokenNames, type SecretInfo } from '../shared/secrets.ts';
import type { LaunchSecrets } from '../runners/runner.ts';
import { cleanContainer, DockerSecretRuntime, localRuntimeSessions, LocalSecretRuntime, type SecretRuntime } from './runtime.ts';
import type { Secrets, SecretScope } from './secrets.ts';

/**
 * Where a running session's runtime files are, kept across Ledung's restarts so its next start can remove them,
 * and, for a local one, the names its launch environment got, so a reattached session's env file can be written
 * again as it was (issue #337). Names only, never a value.
 */
export type RuntimePlace = { kind: 'local'; dir: string; names?: string[] } | { kind: 'docker'; container: string; user?: string };

/** What the person sees on a session whose secrets can't reach its commands (issue #337). */
export const SECRETS_UNREACHABLE = "Its locked secrets can't reach its commands: restart the session.";

/** The record of running sessions' runtime places: one meta entry, so a crash leaves nothing it can't find. */
export interface PlaceBook {
  get(sessionId: string): RuntimePlace | null;
  set(sessionId: string, place: RuntimePlace | null): void;
  all(): Map<string, RuntimePlace>;
}

export function metaPlaceBook(meta: { get: (k: string) => string | null; set: (k: string, v: string) => void }): PlaceBook {
  const KEY = 'secrets-runtime';
  const read = (): Record<string, RuntimePlace> => {
    try {
      return JSON.parse(meta.get(KEY) ?? '{}') as Record<string, RuntimePlace>;
    } catch {
      return {};
    }
  };
  return {
    get: (id) => read()[id] ?? null,
    set: (id, place) => {
      const all = read();
      if (place) all[id] = place;
      else delete all[id];
      meta.set(KEY, JSON.stringify(all));
    },
    all: () => new Map(Object.entries(read())),
  };
}

function runtimeAt(place: RuntimePlace, sessionId: string): SecretRuntime {
  return place.kind === 'local' ? new LocalSecretRuntime(place.dir, sessionId) : new DockerSecretRuntime(place, sessionId);
}

export class SessionSecrets {
  readonly scope: SecretScope;
  private readonly secrets: Secrets;
  private readonly runtime: SecretRuntime;
  private readonly book: PlaceBook;
  private readonly log: (line: string) => void;
  /** This session's Claude Code sources the env file: started by a Ledung with #468 (false: from its next start). */
  private reach = false;
  /** The env file's fixed text from its launch, to write it again if it goes (issue #337); null: not known. */
  private script: string | null = null;
  /** Why its files can't be written now (issue #337); null: they are, as far as Ledung knows. */
  problem: string | null = null;

  constructor(o: { secrets: Secrets; scope: SecretScope; runtime: SecretRuntime; book: PlaceBook; log?: (line: string) => void }) {
    this.secrets = o.secrets;
    this.scope = o.scope;
    this.runtime = o.runtime;
    this.book = o.book;
    this.log = o.log ?? ((line) => console.error(line));
  }

  private place(names: string[]): RuntimePlace {
    const r = this.runtime;
    if (r instanceof LocalSecretRuntime) return { kind: 'local', dir: r.folder, names };
    return { kind: 'docker', ...(r as DockerSecretRuntime).target };
  }

  /**
   * At a launch (start or resume, not a reattach): the env file and the current values written, and what Claude
   * Code's environment gets. Null when they couldn't be written: the session starts without its secrets.
   * `tempFolder`: a level B session's own temp folder, which its sandboxed shell can read.
   */
  async launch(tempFolder: string | null): Promise<{ env: Record<string, string>; secrets: LaunchSecrets } | null> {
    this.reach = false;
    this.script = null;
    this.problem = null;
    try {
      if (tempFolder && this.runtime instanceof LocalSecretRuntime) this.runtime.moveTo(tempFolder);
      const values = this.secrets.values(this.scope);
      // In the launch environment too, for what doesn't source the env file (the PowerShell tool, MCP servers); not
      // a "once" one, which that process would keep after its turn (review of #468, finding 8).
      const atLaunch = this.secrets.launchValues(this.scope);
      const names = atLaunch.map((v) => v.env);
      const script = this.runtime.envScript(names);
      this.book.set(this.scope.sessionId, this.place(names));
      this.runtime.prepare(script);
      // A container is asked only when there is something to write (finding 13).
      if (values.length || this.runtime instanceof LocalSecretRuntime) await this.runtime.write(values);
      this.reach = true;
      this.script = script;
      const env = { ...Object.fromEntries(atLaunch.map((v) => [v.env, v.value])), CLAUDE_ENV_FILE: this.runtime.envFile };
      return { env, secrets: { names, envFile: this.runtime.envFile, script } };
    } catch (e) {
      this.log(`Secrets for session ${this.scope.sessionId}: could not write its files: ${(e as Error).message}`);
      // Told on the session when it has any (issue #337): it starts without them.
      if (this.secrets.values(this.scope).length) this.problem = `${SECRETS_UNREACHABLE} (${(e as Error).message})`;
      return null;
    }
  }

  /**
   * Reattached after Ledung's restart: it sources the env file if a Ledung with #468 launched it. Its files stay
   * where its launch put them (a level B session's temp folder, or the temp folder of a Ledung from before #337),
   * since that is the path its Claude Code sources.
   */
  attached(): void {
    const place = this.book.get(this.scope.sessionId);
    this.reach = place !== null;
    if (place?.kind === 'local' && this.runtime instanceof LocalSecretRuntime) {
      if (path.resolve(place.dir) !== path.resolve(this.runtime.folder)) this.runtime.moveTo(place.dir);
      // Recorded since #337; an older launch's env file is left as it is, never written again from a guess.
      this.script = place.names ? this.runtime.envScript(place.names) : null;
    }
  }

  /**
   * Before each shell command, and when its secrets change: its files as they should be, written again if
   * something removed them (issue #337). The problem when they can't be; null when they are (or it has none to
   * reach). `changed`: what's newly true, so the session says it once. `expected`: the secrets changed, so a
   * rewrite is no sign of files gone.
   */
  async check(expected = false): Promise<{ problem: string | null; changed: boolean; repaired: boolean }> {
    const before = this.problem;
    let repaired = false;
    if (this.reach) {
      try {
        const values = this.secrets.values(this.scope);
        // A session whose env file isn't known (a container's, or one launched before #337) is written only when its
        // secrets change: before every command that would be a `docker exec` each time (review of #337, finding 1). And
        // again while a write has failed, so a problem is cleared only by a write that worked (review round 2).
        if (this.script !== null) repaired = await this.runtime.ensure(this.script, values);
        else if (expected || this.problem !== null) await this.runtime.write(values);
        this.problem = null;
        if (repaired && !expected) this.log(`Secrets for session ${this.scope.sessionId}: its files had gone; written again.`);
      } catch (e) {
        this.log(`Secrets for session ${this.scope.sessionId}: could not write its files: ${(e as Error).message}`);
        this.problem = this.secrets.values(this.scope).length ? `${SECRETS_UNREACHABLE} (${(e as Error).message})` : null;
      }
    }
    return { problem: this.problem, changed: this.problem !== before, repaired };
  }

  /** The secrets changed: the values file follows, so the next command has them. */
  async refresh(): Promise<void> {
    await this.check(true);
  }

  /** Its Claude Code ended: the plain-text files go, and so do its "once" secrets that were sent. */
  async ended(): Promise<void> {
    this.reach = false;
    this.script = null;
    this.problem = null;
    await this.runtime.clear();
    this.book.set(this.scope.sessionId, null);
    await this.secrets.sessionStopped(this.scope.sessionId);
  }

  list(live: boolean): SecretInfo[] {
    return this.secrets.list(this.scope, live && this.reach && this.problem === null);
  }

  /** Values for a "!" command's environment, and the variables that hold them. */
  env(): Record<string, string> {
    return Object.fromEntries(this.secrets.values(this.scope).map((v) => [v.env, v.value]));
  }

  /**
   * A message as Claude reads it: each token of this session's secrets named for Claude, and any value typed
   * as it is blanked. `once`: the "once" secrets it carries, which go after the turn it starts.
   */
  forClaude(text: string): { text: string; once: string[] } {
    const known = this.secrets.names(this.scope);
    const { text: out, used } = expandSecrets(this.secrets.blank(text), known);
    const onceNames = new Set(this.secrets.list(this.scope).filter((s) => s.lifetime === 'once').map((s) => s.name));
    return { text: out, once: used.filter((n) => onceNames.has(n)) };
  }

  /** A "!" command with its tokens as references to their variables. */
  shellCommand(command: string, powershell: boolean): string {
    return expandSecretsForShell(command, this.secrets.names(this.scope), powershell);
  }

  /** The tokens in a text that name none of this session's secrets. */
  unknownTokens(text: string): string[] {
    const known = this.secrets.names(this.scope);
    return tokenNames(text).filter((n) => !known.has(n));
  }

  /** Text with every locked secret's value as 🔑name. */
  blank(text: string): string {
    return this.secrets.blank(text);
  }

  /** A message carrying these "once" secrets was sent. */
  sent(names: readonly string[]): Promise<void> {
    return this.secrets.markSent(this.scope.sessionId, names);
  }

  /** A turn that began at `began` ended: the "once" secrets sent before it go. */
  turnEnded(began: number): Promise<void> {
    return this.secrets.turnEnded(this.scope.sessionId, began);
  }
}

/**
 * At Ledung's start: every runtime file of a session that is no longer running goes (the manager's addition 1
 * on question #1565), in the places the book recorded, in the local folder, and in the containers named.
 */
export async function cleanStaleRuntime(o: {
  book: PlaceBook; live: { has(id: string): boolean }; localDir: string; containers: { container: string; user?: string }[]; log: (line: string) => void;
  /** The temp folder they were in before #337. */
  oldLocalDir?: string;
}): Promise<void> {
  let removed = 0;
  // This computer's first: it needs no container to answer.
  for (const dir of [o.localDir, ...(o.oldLocalDir ? [o.oldLocalDir] : [])]) {
    for (const [id, files] of localRuntimeSessions(dir)) {
      if (o.live.has(id)) continue;
      for (const f of files) fs.rmSync(f, { force: true });
      removed++;
    }
  }
  for (const [id, place] of o.book.all()) {
    if (o.live.has(id)) continue;
    await runtimeAt(place, id).clear();
    if (!o.live.has(id)) o.book.set(id, null);
    removed++;
  }
  for (const target of o.containers) {
    try {
      removed += await cleanContainer(target, o.live);
    } catch {
      // Not running, or no docker: nothing of it can be reached now.
    }
  }
  if (removed) o.log(`Secrets: removed the runtime files of ${removed} session(s) no longer running.`);
}

