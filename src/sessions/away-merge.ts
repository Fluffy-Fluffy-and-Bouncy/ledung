// A merge away mode let through may be the one a run's open review asks the person for (issue #210): nobody answers that
// review any more, so the run stood at the person's step for good. Away mode's allow is not yet a merge (gh can refuse
// the head, or a call can go to the background), so the run moves only once GitHub says the pull request is merged. A gh
// that failed may have merged all the same: `--delete-branch` fails on a branch another worktree has checked out.
import type { QuestionInfo } from '../shared/protocol.ts';
import type { OwnRepo } from './sensitive.ts';
import { reviewAsksMerge } from './merge-review.ts';

/** The merge away mode allowed: `repo` as linkRepo gives it (owner/name, with its host when that isn't github.com). */
export interface AwayMerge {
  pr: number;
  repo: string;
}

export interface AwayMergePorts {
  /** Whether a run of the project waits on a question to the person at all: GitHub is not asked otherwise. */
  waiting(): boolean;
  /** `gh pr view <n> -R <repo> --json state`, where the session runs. */
  read(m: AwayMerge): Promise<{ json: string } | { error: string }>;
  /** The project's own repository, the only one its reviews' numbers are read for. */
  ownRepo(): Promise<OwnRepo | null>;
  isPull(own: OwnRepo, n: number): Promise<boolean>;
  /** Moves the runs whose open review `asks` says yes to. */
  merged(pr: number, asks: (q: QuestionInfo) => Promise<boolean>): Promise<void>;
}

/** Seconds before each look at GitHub once the call has ended: one in the background may still be merging. */
const WAITS = [0, 5, 20, 60, 180];
/** After a call that failed: it merged by then, or it didn't. */
const FAILED_WAITS = 2;
/** The latest few are plenty: a call ends soon after it is allowed. */
const KEPT = 100;

const sameRepo = (repo: string, own: OwnRepo) =>
  repo.toLowerCase() === (own.host === 'github.com' ? '' : `${own.host}/`).concat(`${own.owner}/${own.name}`).toLowerCase();

export class AwayMerges {
  /** By tool use id, until the call ends. */
  private readonly calls = new Map<string, AwayMerge>();
  private readonly p: AwayMergePorts;
  /** Seconds; a test shortens them. */
  waits: readonly number[] = WAITS;

  constructor(ports: AwayMergePorts) {
    this.p = ports;
  }

  /** Away mode allowed it. With no id its end can't be told (a Codex command run again under another): looked for from now on. */
  allowed(toolUseId: string | undefined, m: AwayMerge): void {
    if (!toolUseId) return void this.look(m, this.waits);
    this.calls.set(toolUseId, m);
    if (this.calls.size > KEPT) this.calls.delete(this.calls.keys().next().value!);
  }

  /** The call never ran: Claude Code's classifier refused it. */
  dropped(toolUseId: string): void {
    this.calls.delete(toolUseId);
  }

  /** The call ended; resolves after the first look, with the runs moved if it was merged. Never rejects. */
  async ended(toolUseId: string | undefined, ok: boolean): Promise<void> {
    const m = toolUseId === undefined ? undefined : this.calls.get(toolUseId);
    if (!m) return;
    this.calls.delete(toolUseId!);
    await this.look(m, ok ? this.waits : this.waits.slice(0, FAILED_WAITS));
  }

  private async look(m: AwayMerge, waits: readonly number[]): Promise<void> {
    try {
      const [wait, ...later] = waits;
      if (wait === undefined || !this.p.waiting()) return;
      if (wait > 0) {
        setTimeout(() => void this.look(m, [0, ...later]), wait * 1000).unref();
        return;
      }
      if (await this.isMerged(m)) await this.move(m);
      else if (later.length) void this.look(m, later);
    } catch (e) {
      // The run stays where it is, as before #210: its coordinator can still report the step.
      console.error(`Away merge of #${m.pr}: ${(e as Error).message}`);
    }
  }

  private async isMerged(m: AwayMerge): Promise<boolean> {
    const view = await this.p.read(m);
    if ('error' in view) return false;
    try {
      return (JSON.parse(view.json) as { state?: string }).state === 'MERGED';
    } catch {
      return false;
    }
  }

  private async move(m: AwayMerge): Promise<void> {
    const own = await this.p.ownRepo();
    if (!own || !sameRepo(m.repo, own)) return;
    await this.p.merged(m.pr, (q) => reviewAsksMerge(q, m.pr, own, (n) => this.p.isPull(own, n)));
  }
}
