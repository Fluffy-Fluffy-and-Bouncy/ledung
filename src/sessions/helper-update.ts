// The Ledung Helper updates Ledung when the person asks (issue #717; Martin, 2026-12-17 10:58: "I want you to be able
// to update ledung if asked to"). check_ledung_update says which version is installed and which an update would
// install; update_ledung runs Settings → About's own update, and only on the person's Allow on Ledung's approval card,
// which names both versions and says Ledung restarts. The Allow is checked here as well as in the hook, so no mode,
// grant or prompt-less path updates Ledung unasked.
import { exercisedLine } from '../platform/exercised.ts';
import type { UpdateView } from '../shared/protocol.ts';
import { displayVersion } from '../shared/version.ts';

/** Settings → About's update, as the server's updater gives it; tests give a stand-in. */
export interface UpdatePort {
  view(): UpdateView;
  check(): Promise<UpdateView>;
  /** Runs the update only if it still installs `expected` (Updater.runUpdate). */
  run(expected: string): UpdateView;
}

/** What an update would do now, from the last check: from → to (shown), or why it can't. */
export type UpdateTarget = { from: string; to: string; shownFrom: string; shownTo: string } | { problem: string };

const short = (commit: string) => commit.slice(0, 7);

/**
 * The update the last check offers: on an npm install the channel's version, on a clone install origin/main's commit.
 * A check is needed first: the hook judges the version the person is shown, never one it has not seen.
 */
export function updateTarget(v: UpdateView): UpdateTarget {
  if (v.updating || v.restarting) return { problem: 'An update is already running; Ledung restarts when it is installed.' };
  if (!v.canRestart) return { problem: 'This Ledung cannot restart itself into a new version, so it cannot update from here: it was not started by the ledung command or the launcher.' };
  if (v.npm) {
    const c = v.npmCheck;
    if (!c) return { problem: 'Not checked yet: call check_ledung_update first.' };
    if (!c.offered) return { problem: `npm has no ${c.channel === 'dev' ? 'Dev' : 'Public'} version of Ledung.` };
    if (c.upToDate) return { problem: `${displayVersion(v.npm.version)} is already the newest on the ${c.channel === 'dev' ? 'Dev' : 'Public'} channel.` };
    return { from: v.npm.version, to: c.offered, shownFrom: displayVersion(v.npm.version), shownTo: displayVersion(c.offered) };
  }
  if (!v.running) return { problem: v.reason ?? 'This Ledung has nothing to update.' };
  const c = v.check;
  if (!c) return { problem: 'Not checked yet: call check_ledung_update first.' };
  if (c.upToDate) return { problem: 'Ledung is already up to date with main.' };
  const from = v.running.commit ? short(v.running.commit) : 'an unknown commit';
  return { from, to: short(c.latest), shownFrom: `the release built from ${from}`, shownTo: `main at ${short(c.latest)} (${c.behind} change${c.behind === 1 ? '' : 's'} newer)` };
}

/** check_ledung_update's answer: the version installed, the one an update would install, or why there is none. */
export function updateStatus(v: UpdateView): string {
  if (v.checkError) return `The check failed: ${v.checkError}`;
  const t = updateTarget(v);
  const channel = v.npm ? ` Update channel: ${v.channel === 'dev' ? 'Dev' : 'Public'} (Settings → About).` : '';
  if ('problem' in t) {
    const now = v.npm ? `Installed: ${displayVersion(v.npm.version)}.` : v.running ? `Running: the release built from ${v.running.commit ? short(v.running.commit) : 'an unknown commit'}.` : '';
    return `${now}${channel} No update to run: ${t.problem}`.trim();
  }
  const changes = !v.npm && v.check?.changes.length ? ` What is new: ${v.check.changes.slice(0, 10).join(' · ')}` : '';
  return `Installed: ${t.shownFrom}. Newest: ${t.shownTo}.${channel} To update, call update_ledung with to "${t.to}": the person's approval card asks them first, since the update restarts Ledung (sessions keep running).${changes}`;
}

/** The approval card's line for an update (Ledung's sensitive-call card). */
export function updateRule(t: { shownFrom: string; shownTo: string }): string {
  return `updating Ledung from ${t.shownFrom} to ${t.shownTo}; Ledung restarts when it is installed (sessions keep running)`;
}

const toOf = (raw: unknown) => {
  const to = raw && typeof raw === 'object' ? (raw as { to?: unknown }).to : undefined;
  return typeof to === 'string' ? to.trim() : '';
};

/** How long an Allow waits for its call to reach the tool; one whose call never came (an interrupt) then lapses. */
const ALLOW_MS = 10 * 60_000;

/** The update tools' state for one Ledung: the person's Allows, by helper and version, until the tool uses one. */
export class HelperUpdate {
  /** When each Allow was given, by helper and version. */
  private readonly approvals = new Map<string, number[]>();
  private readonly now: () => number;
  private traced = false;
  private readonly port: () => UpdatePort | null;

  constructor(port: () => UpdatePort | null, now: () => number = Date.now) {
    this.port = port;
    this.now = now;
  }

  private target(): UpdateTarget {
    const p = this.port();
    return p ? updateTarget(p.view()) : { problem: 'Updating is not available in this Ledung.' };
  }

  async check(): Promise<string> {
    const p = this.port();
    if (!p) return 'Updating is not available in this Ledung.';
    return updateStatus(await p.check());
  }

  /** The hook's answer: refused when it can't run as asked, else always asked of the person, never let through. */
  decide(raw: unknown): { deny: string } | { ask: string } {
    const to = toOf(raw);
    if (!to) return { deny: 'update_ledung: give to, the version check_ledung_update named.' };
    const t = this.target();
    if ('problem' in t) return { deny: t.problem };
    if (t.to !== to) return { deny: `The newest is now ${t.shownTo}, not "${to}": tell the person, then call update_ledung with to "${t.to}".` };
    return { ask: updateRule(t) };
  }

  /** What the approval card says. */
  rule(raw: unknown): string {
    const d = this.decide(raw);
    return 'ask' in d ? d.ask : 'updating Ledung, which restarts it';
  }

  /** The person allowed this update on its card: the tool may run exactly that one, once. */
  approved(helperId: string, raw: unknown): void {
    const key = `${helperId}\n${toOf(raw)}`;
    this.approvals.set(key, [...this.fresh(key), this.now()]);
    if (this.approvals.size > 20) this.approvals.delete(this.approvals.keys().next().value!);
  }

  /** An Allow whose call never reached the tool lapses after ALLOW_MS (self-check, finding 2). */
  private fresh(key: string): number[] {
    return (this.approvals.get(key) ?? []).filter((t) => this.now() - t < ALLOW_MS);
  }

  private take(helperId: string, to: string): boolean {
    const key = `${helperId}\n${to}`;
    const [, ...rest] = this.fresh(key);
    const had = this.fresh(key).length > 0;
    if (rest.length) this.approvals.set(key, rest);
    else this.approvals.delete(key);
    return had;
  }

  /** update_ledung: runs Settings → About's update only on the person's Allow for this very version. */
  run(helperId: string, raw: unknown, userName: string): string {
    const to = toOf(raw);
    // The Allow is used up first, so a refusal below leaves none for a later identical call.
    const allowed = to !== '' && this.take(helperId, to);
    if (!allowed) throw new Error(`Updating restarts Ledung, so it runs only on ${userName}'s Allow on Ledung's approval card, and they did not allow it; nothing was updated. Call update_ledung again to ask them.`);
    const p = this.port();
    const t = this.target();
    if (!p || 'problem' in t) throw new Error(`Nothing was updated: ${'problem' in t ? t.problem : 'updating is not available in this Ledung.'}`);
    if (t.to !== to) throw new Error(`The newest changed to ${t.shownTo} while ${userName} was asked, so this is not what they allowed; nothing was updated. Call update_ledung again to ask.`);
    // The updater checks again that it installs this very version (self-check, finding 1).
    const v = p.run(to);
    if (v.refused) throw new Error(`The update did not start: ${v.refused}`);
    if (!this.traced) {
      this.traced = true;
      exercisedLine(`EXERCISED #717 the Ledung Helper started an update to ${to} on the person's Allow`);
    }
    return `Started updating Ledung from ${t.shownFrom} to ${t.shownTo}, as Settings → About does. Ledung restarts when it is installed; sessions keep running, and this chat picks up again after the restart. If it stops on the way, Settings → About says why.`;
  }
}
