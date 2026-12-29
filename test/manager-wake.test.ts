// Idle managers stop and every wake-up resumes them (issue #524; Martin, Ledung question #1315: "a — Ready now", with
// "wake should work the same, event for a manually stopped manager" and "a setting on each manager that has a default
// off"). A real SessionManager with its real Management, flow runs, orders and away mode; only the start of a Claude
// Code process (startResumed) is stood in for, since tests have no Claude Code. What is expected follows the issue's
// Done bullets: each wake-up kind resumes an ended manager however it was stopped, then delivers; two at once start one
// resume; a failed resume is said in the page and the message waits; the idle stop is off unless the project sets it.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig } from '../src/config.ts';
import { LocalRunner } from '../src/runners/local-runner.ts';
import { Away } from '../src/sessions/away.ts';
import { SessionManager, UserError } from '../src/sessions/manager.ts';
import type { Management } from '../src/sessions/management.ts';
import { idleReason, waitingDeliveries, type IdleState } from '../src/sessions/idle.ts';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import type { AwayKind, PermissionInfo, SessionInfo } from '../src/shared/protocol.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const prepare = LocalRunner.prototype.prepare;
LocalRunner.prototype.prepare = async function () { throw new Error('no Claude Code in tests'); };

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-manager-wake-')));
const home = path.join(base, 'home');
process.env.USERPROFILE = home;
process.env.HOME = home;
process.env.LEDUNG_DATA_DIR = path.join(home, 'ledung-data');
fs.mkdirSync(process.env.LEDUNG_DATA_DIR, { recursive: true });
for (const n of ['p', 'q', 'idle']) fs.mkdirSync(path.join(home, n), { recursive: true });

const made: SessionManager[] = [];
after(() => {
  LocalRunner.prototype.prepare = prepare;
  for (const m of made) m.detachAll();
  removeTemp(base);
});

const HOUR = 3600_000;
/** The three ways a manager ends that a wake-up must undo alike (issue #524, Done bullets 2 and 3). */
const STOPS = ['Stopped after 3 h idle.', 'Stopped by Simon.', 'Stopped by manager "Manager: q" with stop_manager.'];

interface Fake { delivered: number; sent: string[]; stops: { reason: string; quiet?: boolean; endsWork?: boolean }[]; idle: IdleState | null }

function ledung(projects: Record<string, unknown>[] = [{ name: 'p' }, { name: 'q' }], settings: Record<string, unknown> = {}) {
  const config = parseConfig({
    userName: 'Simon', browseRoots: [home], ...settings,
    projects: projects.map((p) => ({ runner: 'local', path: path.join(home, String(p.name)), ...p })),
  });
  const store = new Store(openDatabase(':memory:'));
  const manager = refuseRealSignInStores(new SessionManager(config, store, () => {}));
  made.push(manager);
  const inner = manager as unknown as {
    live: Map<string, unknown>; management: Management; startResumed(id: string): Promise<SessionInfo>;
    flowRuns: { p: { tell(id: string, text: string): void } }; orders: { o: { tell(id: string, text: string): void } };
  };
  const fakes = new Map<string, Fake>();
  /** Stands in for a running Session: what SessionManager calls on one in these paths. */
  const goLive = (id: string) => {
    const fake: Fake = fakes.get(id) ?? { delivered: 0, sent: [], stops: [], idle: null };
    fakes.set(id, fake);
    inner.live.set(id, {
      id,
      get info() { return store.getSession(id)!; },
      deliver: () => { fake.delivered++; },
      send: (text: string) => { fake.sent.push(text); },
      idleState: () => fake.idle,
      detach: () => {},
      stop: async (reason: string, opts: { quiet?: boolean; endsWork?: boolean } = {}) => {
        fake.stops.push({ reason, quiet: opts.quiet, ...(opts.endsWork ? { endsWork: true } : {}) });
        store.updateSession(id, { status: 'ended', endReason: reason });
      },
    });
    return fake;
  };
  const resumed: string[] = [];
  let resumeProblem: string | null = null;
  let resumeDelay: Promise<void> = Promise.resolve();
  // Claude Code's start, stood in for: the session is up and live, as startResumed leaves it.
  inner.startResumed = async (id: string) => {
    resumed.push(id);
    await resumeDelay;
    if (resumeProblem) throw new UserError(resumeProblem);
    store.updateSession(id, { status: 'idle', endReason: null });
    goLive(id);
    // As startResumed does: what waited for it is handed over once it is up.
    fakes.get(id)!.delivered++;
    return store.getSession(id)!;
  };
  const mk = (id: string, project: string, role: 'manager' | 'session', parentId: string | null = null) => {
    store.createSession({ id, project, runner: 'local', title: role === 'manager' ? `Manager: ${project}` : `Worker ${id}`, parentId, permissionMode: 'default', role });
    store.updateSession(id, { claudeSessionId: `cc-${id}`, status: 'idle' });
    if (role === 'manager') manager.projectStore.setManager(project, id);
  };
  return {
    store, manager, inner, fakes, goLive, resumed, mk,
    set problem(p: string | null) { resumeProblem = p; },
    set delay(d: Promise<void>) { resumeDelay = d; },
  };
}

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

/** A project "p" with its manager ended in the given way, a live worker under it, and project "q"'s manager running. */
function asleepManager(reason: string) {
  const t = ledung();
  t.mk('mgr-p', 'p', 'manager');
  t.mk('mgr-q', 'q', 'manager');
  t.mk('worker', 'p', 'session', 'mgr-p');
  t.goLive('mgr-q');
  t.goLive('worker');
  t.store.updateSession('mgr-p', { status: 'ended', endReason: reason });
  return t;
}

/** It was resumed once, is running again, and what woke it waits in its inbox or was handed over. */
function assertWoken(t: ReturnType<typeof asleepManager>, what: string, text: RegExp | null) {
  assert.deepEqual(t.resumed, ['mgr-p'], `${what}: resumed once`);
  assert.equal(t.store.getSession('mgr-p')!.status, 'idle', `${what}: running again`);
  assert.ok(t.fakes.get('mgr-p')!.delivered >= 1, `${what}: delivered after the resume`);
  if (text) assert.ok(t.store.undeliveredInbox('mgr-p').some((i) => text.test(i.text)), `${what}: its note is there for the delivery`);
}

/** An away period already on, set by an Away that tells no manager. */
function quietlyAway(store: Store, allow: AwayKind[]) {
  const away = new Away(store, () => {});
  away.start('23:59', allow);
  away.stop();
}

for (const reason of STOPS) {
  test(`#524: every wake-up kind resumes a manager that ended with "${reason}", then delivers`, async () => {
    const kinds: [string, (t: ReturnType<typeof asleepManager>) => Promise<unknown> | unknown, RegExp | null][] = [
      ['the person\'s message from the page', (t) => t.manager.send('mgr-p', 'Good morning.'), null],
      ['another manager\'s message_manager', (t) => t.inner.management.messageManager('mgr-q', 'mgr-p', 'From q.'), /From q\./],
      ['a message_manager from a linked computer', (t) => t.inner.management.fromComputer({ id: 'link-1', name: 'PC' },
        { fromId: 'pc-mgr', fromTitle: 'Manager: WebInfra', fromProject: 'WebInfra', fromLocked: false, toId: 'mgr-p', text: 'From the PC.' }), /From the PC\./],
      ['its session\'s turn end', (t) => t.inner.management.onTurnFinished('worker', 'All done.'), /finished a turn with nothing running/],
      ['its session\'s end', (t) => t.inner.management.onEnded('worker', 'Claude Code exited.'), /ended: Claude Code exited\./],
      ['its session\'s question', (t) => t.inner.management.onQuestionAsked(
        t.store.createQuestion({ sessionId: 'worker', question: 'Which branch?', options: null, addressedTo: 'mgr-p' })), /asked question #\d+/],
      ['its session\'s permission prompt', (t) => t.inner.management.onPermissionAsked(
        { id: 'perm-1', sessionId: 'worker', toolName: 'Bash', input: { command: 'ls' }, addressedTo: 'mgr-p', status: 'pending' } as unknown as PermissionInfo), /asks permission to run: ls/],
      ['the person\'s answer to its question', (t) => t.manager.answerQuestion(
        t.store.createQuestion({ sessionId: 'mgr-p', question: 'Ship it?', options: null, addressedTo: 'user' }).id, 'Yes.'), null],
      ['the person\'s answer to its review', (t) => t.manager.answerQuestion(
        t.store.createQuestion({ sessionId: 'mgr-p', question: 'Review', options: null, addressedTo: 'user', details: { review: { solving: 's', done: 'd' } } as never }).id, 'Accepted.'), null],
      ['a run\'s step', (t) => t.inner.flowRuns.p.tell('mgr-p', 'Your next step: Build.'), /Your next step: Build\./],
      ['an order\'s note (the morning report)', (t) => t.inner.orders.o.tell('mgr-p', 'While you were away: 2 orders done.'), /While you were away/],
      ['away mode\'s start (#333)', (t) => t.manager.setAway('23:59', ['merge']), /turned on away mode at/],
      // The period of these was set without telling anyone, so that what wakes the manager is the note named.
      ['a change of away mode (#333)', (t) => { quietlyAway(t.store, ['merge']); t.manager.setAway('23:59', ['devShip']); }, /changed away mode at .*still away until/],
      ['away mode\'s end', (t) => { quietlyAway(t.store, ['computerControl']); t.manager.away.end(); }, /is back \(pressed Back/],
      // A board post addressed to its project: the board's own wake (Boards' context), as SessionManager gives it.
      ['a board post to it', (t) => {
        t.manager.attachBoards(() => { throw new Error('no board backend in tests'); });
        return (t.manager as unknown as { boards: { ctx: { wake(id: string): Promise<void> } } }).boards.ctx.wake('mgr-p');
      }, null],
      // Away mode changed while away so that computer control ends.
      ['away mode\'s "computer control ended"', (t) => { quietlyAway(t.store, ['computerControl']); t.manager.setAway('23:59', []); }, /computer control ended/],
    ];
    for (const [what, wake, text] of kinds) {
      const t = asleepManager(reason);
      await wake(t);
      await flush();
      assertWoken(t, what, text);
      // An ordinary session under it that ended stays ended: only a manager is resumed by a wake-up.
      assert.ok(!t.resumed.includes('worker'), `${what}: no other session resumed`);
    }
  });
}

test('#333: a running idle manager is handed the message at once when away mode starts and when it changes; the same settings again hand it nothing', () => {
  const t = asleepManager('Stopped after 3 h idle.');
  const q = t.fakes.get('mgr-q')!;
  const before = q.delivered;
  t.manager.setAway('23:59', ['merge']);
  assert.equal(q.delivered, before + 1);
  t.manager.setAway('23:59', ['devShip']);
  assert.equal(q.delivered, before + 2);
  t.manager.setAway('23:59', ['devShip']);
  assert.equal(q.delivered, before + 2);
  assert.equal(t.store.undeliveredInbox('mgr-q').length, 2);
  t.manager.away.stop();
});

test('#524: an ended worker is not resumed by a wake-up meant for it, while its ended manager is (positive branch in the same probe)', async () => {
  const t = asleepManager('Stopped after 3 h idle.');
  t.store.updateSession('worker', { status: 'ended', endReason: 'Stopped after 1 h idle.' });
  t.inner.live.delete('worker');
  (t.inner.management as unknown as { tell(id: string, source: string, text: string): void }).tell('worker', 'ledung', 'For the worker.');
  (t.inner.management as unknown as { tell(id: string, source: string, text: string): void }).tell('mgr-p', 'ledung', 'For the manager.');
  await flush();
  assert.deepEqual(t.resumed, ['mgr-p']);
  assert.match(t.store.undeliveredInbox('worker')[0]!.text, /For the worker\./, 'kept for its manager\'s message, as before');
});

test('#524: a manager its project replaced, or one of a project Ledung no longer has, is not resumed (and the current one is)', async () => {
  const t = ledung();
  t.mk('mgr-old', 'p', 'manager');
  t.mk('mgr-p', 'p', 'manager');
  t.mk('mgr-q', 'q', 'manager');
  t.goLive('mgr-q');
  t.store.updateSession('mgr-old', { status: 'ended', endReason: 'Stopped by Simon.' });
  t.store.updateSession('mgr-p', { status: 'ended', endReason: 'Stopped by Simon.' });
  await assert.rejects(t.inner.management.messageManager('mgr-q', 'mgr-old', 'Hello?'), /has ended and is no longer its project's manager, so your message was not sent/);
  assert.deepEqual(t.store.undeliveredInbox('mgr-old'), [], 'nothing kept for it');
  assert.match(await t.inner.management.messageManager('mgr-q', 'mgr-p', 'Hello.'), /had ended; it is resumed and gets your message once it is up/);
  await flush();
  assert.deepEqual(t.resumed, ['mgr-p']);
  // list_managers shows the asleep current one, so a manager can find it; never the replaced one.
  const list = t.inner.management.listManagers('mgr-q');
  assert.match(list, /"Manager: p" \(mgr-p\) for p: idle/);
  assert.doesNotMatch(list, /mgr-old/);
  t.store.updateSession('mgr-p', { status: 'ended', endReason: 'Stopped after 3 h idle.' });
  assert.match(t.inner.management.listManagers('mgr-q'), /"Manager: p" \(mgr-p\) for p: ended; a message resumes it/);
});

test('#524: two wake-ups at once start one resume, and both are delivered', async () => {
  const t = asleepManager('Stopped after 3 h idle.');
  let go!: () => void;
  t.delay = new Promise<void>((r) => { go = r; });
  const first = t.inner.management.messageManager('mgr-q', 'mgr-p', 'One.');
  t.inner.management.onTurnFinished('worker', 'Two.');
  await flush();
  go();
  assert.match(await first, /had ended; it is resumed/);
  await flush();
  assert.deepEqual(t.resumed, ['mgr-p'], 'one resume');
  const texts = t.store.undeliveredInbox('mgr-p').map((i) => i.text).join('\n');
  assert.match(texts, /One\./);
  assert.match(texts, /Two\./);
  assert.ok(t.fakes.get('mgr-p')!.delivered >= 1);
});

test('#524: a failed resume shows the person the error in the page once, and leaves the message waiting', async () => {
  const t = asleepManager('Stopped by Simon.');
  t.problem = 'This session never got far enough to be resumed.';
  const events = () => t.store.listMessages('mgr-p', { limit: 50 }).filter((m) => m.kind === 'event').map((m) => String(m.data?.text));
  t.inner.management.onTurnFinished('worker', 'Done.');
  await flush();
  assert.deepEqual(events().filter((e) => /could not resume this manager/.test(e)),
    ['Ledung could not resume this manager to hand it a message or note: This session never got far enough to be resumed. It waits for it; sending a message here tries again.']);
  t.inner.management.onEnded('worker', 'Claude Code exited.');
  await flush();
  assert.equal(events().filter((e) => /could not resume this manager/.test(e)).length, 1, 'the same reason is said once');
  assert.equal(t.store.undeliveredInbox('mgr-p').length, 2, 'both notes wait for it');
  assert.equal(t.store.getSession('mgr-p')!.status, 'ended');
  // From another manager, the sender hears it too, and the message is kept.
  await assert.rejects(t.inner.management.messageManager('mgr-q', 'mgr-p', 'Kept?'), /It is kept for the session, but the session could not be resumed/);
  assert.equal(t.store.undeliveredInbox('mgr-p').length, 3);
  // Once it can be resumed, the next wake-up brings it back with everything that waited.
  t.problem = null;
  t.inner.management.onTurnFinished('worker', 'Again.');
  await flush();
  assert.equal(t.store.getSession('mgr-p')!.status, 'idle');
  // A session's newer turn note replaces its older one (management's onTurnFinished), so three wait: the end, the
  // message from q and the latest turn end.
  const waiting = t.store.undeliveredInbox('mgr-p').map((i) => i.text);
  assert.equal(waiting.length, 3, 'all there for its delivery');
  assert.match(waiting.join('\n'), /Again\./);
  assert.match(waiting.join('\n'), /Kept\?/);
});

test('#524: while Ledung shuts down, its sessions\' ends do not resume their stopped manager', async () => {
  const t = asleepManager('Stopped by Simon.');
  await t.manager.shutdown();
  assert.equal(t.fakes.get('worker')!.stops.length, 1, 'the worker was stopped by the shutdown');
  t.inner.management.onEnded('worker', 'Ledung was shut down. Resume to continue.');
  await flush();
  // Nor does another manager's message_manager in that window (self-check finding 2): kept for it, and the sender told.
  await assert.rejects(t.inner.management.messageManager('mgr-q', 'mgr-p', 'Late.'), /could not be resumed: Ledung is shutting down\./);
  assert.ok(t.store.undeliveredInbox('mgr-p').some((i) => /Late\./.test(i.text)));
  assert.deepEqual(t.resumed, []);
  // Positive branch: the same note on a Ledung that is not shutting down does resume it.
  const u = asleepManager('Stopped by Simon.');
  u.inner.management.onEnded('worker', 'Ledung was shut down. Resume to continue.');
  await flush();
  assert.deepEqual(u.resumed, ['mgr-p']);
});

test("#548 (review of PR #549, finding 1): only a stop that ends a session's work closes its refusal questions; Ledung's shutdown doesn't", async () => {
  const t = asleepManager('Stopped by Simon.');
  await t.manager.stop('worker');
  assert.deepEqual(t.fakes.get('worker')!.stops.map((x) => x.endsWork), [true], "Simon's stop ends its work");
  const u = asleepManager('Stopped by Simon.');
  await u.manager.shutdown();
  assert.deepEqual(u.fakes.get('worker')!.stops.map((x) => x.endsWork), [undefined], 'a shutdown keeps them for when it resumes');
  assert.deepEqual(u.fakes.get('mgr-q')!.stops.map((x) => x.endsWork), [undefined]);
});

/** A live manager's idle state: between turns, nothing waiting, nothing in the background or scheduled. */
function quiet(info: SessionInfo, lastActivity: number): IdleState {
  return { info, turnOpen: false, pendingPermissions: 0, openQuestions: 0, waitingDeliveries: 0, backgroundTasks: 0, facts: { backgroundTasks: 0, crons: 0 }, lastActivity };
}

test('#524: the manager idle stop is off by default; on, a manager idle for its time stops with an end reason that says so, quietly', async () => {
  const t = ledung([{ name: 'p' }, { name: 'idle', managerIdleStopMinutes: 180 }]);
  t.mk('mgr-p', 'p', 'manager');
  t.mk('mgr-idle', 'idle', 'manager');
  t.mk('worker', 'p', 'session', 'mgr-p');
  const start = 1_000_000;
  for (const id of ['mgr-p', 'mgr-idle', 'worker']) {
    const fake = t.goLive(id);
    fake.idle = quiet(t.store.getSession(id)!, start);
  }
  // Ten hours: the worker goes after Ledung's 60 minutes; the manager of "p", which sets nothing, never does.
  assert.deepEqual(await t.manager.checkIdle(start + 179 * 60_000), ['worker']);
  assert.deepEqual(t.fakes.get('mgr-idle')!.stops, [], 'not before its 3 h');
  assert.deepEqual(await t.manager.checkIdle(start + 180 * 60_000), ['mgr-idle']);
  assert.deepEqual(t.fakes.get('mgr-idle')!.stops, [{ reason: 'Stopped after 3 h idle.', quiet: true }]);
  assert.deepEqual(await t.manager.checkIdle(start + 10 * HOUR), []);
  assert.deepEqual(t.fakes.get('mgr-p')!.stops, [], 'off by default');
  assert.equal(t.manager.projects().find((p) => p.name === 'idle')!.managerIdleStopMinutes, 180);
  assert.equal(t.manager.projects().find((p) => p.name === 'p')!.managerIdleStopMinutes, null);
});

test('#524: with the setting on, a manager with something scheduled, running in the background or waiting is not stopped', async () => {
  const t = ledung([{ name: 'idle', managerIdleStopMinutes: 60 }]);
  t.mk('mgr-idle', 'idle', 'manager');
  const fake = t.goLive('mgr-idle');
  const info = t.store.getSession('mgr-idle')!;
  const later = 10 * HOUR;
  for (const [what, state] of [
    ['a wake-up scheduled', { ...quiet(info, 0), facts: { backgroundTasks: 0, crons: 1 } }],
    ['background work', { ...quiet(info, 0), backgroundTasks: 1 }],
    ['an open question', { ...quiet(info, 0), openQuestions: 1 }],
    ['a message waiting', { ...quiet(info, 0), waitingDeliveries: 1 }],
  ] as [string, IdleState][]) {
    fake.idle = state;
    assert.deepEqual(await t.manager.checkIdle(later), [], what);
  }
  // Positive branch: the same manager with nothing of that stops.
  fake.idle = quiet(info, 0);
  assert.deepEqual(await t.manager.checkIdle(later), ['mgr-idle']);
});

test('#524: the setting is a whole number of minutes, at least 1, and absent by default', () => {
  const parse = (extra: Record<string, unknown>) => parseConfig({ userName: 'Simon', projects: [{ name: 'p', runner: 'local', path: home, ...extra }] }).projects[0]!;
  assert.equal(parse({}).managerIdleStopMinutes, undefined);
  assert.equal(parse({ managerIdleStopMinutes: 180 }).managerIdleStopMinutes, 180);
  assert.throws(() => parse({ managerIdleStopMinutes: 0 }));
  assert.throws(() => parse({ managerIdleStopMinutes: 1.5 }));
});

test('#524 (code review, Important 1): a quiet note, such as its session\'s idle stop, does not keep a manager from its own idle stop', async () => {
  const t = ledung([{ name: 'idle', managerIdleStopMinutes: 180 }]);
  t.mk('mgr-idle', 'idle', 'manager');
  t.mk('worker', 'idle', 'session', 'mgr-idle');
  const fake = t.goLive('mgr-idle');
  // The usual case: its session stops after Ledung's 60 minutes, long before the manager's 180, and Management leaves
  // the manager the quiet note it leaves for every idle stop; then a turn that only paused leaves another.
  t.inner.management.onEnded('worker', idleReason(60), true);
  t.inner.management.onTurnFinished('worker', 'Waiting on CI.', 'background work is still running');
  assert.equal(t.store.undeliveredInbox('mgr-idle').length, 2, 'both notes wait for it');
  // Its idle state as Session.idleState builds it, from the store's own lists.
  const state = () => ({ ...quiet(t.store.getSession('mgr-idle')!, 0), waitingDeliveries: waitingDeliveries(t.store, 'mgr-idle') });
  fake.idle = state();
  assert.deepEqual(await t.manager.checkIdle(24 * HOUR), ['mgr-idle'], 'stopped: the notes wait for its next wake-up');
  assert.equal(t.store.undeliveredInbox('mgr-idle').length, 2, 'and are still there for it');
  // Positive branch, same probe: a message that wakes it (another manager's) does keep it.
  t.mk('mgr-other', 'other', 'manager');
  t.store.updateSession('mgr-idle', { status: 'idle', endReason: null });
  t.goLive('mgr-idle');
  t.store.addInbox('mgr-idle', 'manager:mgr-other', 'Are you there?');
  t.fakes.get('mgr-idle')!.idle = state();
  assert.equal(t.fakes.get('mgr-idle')!.idle!.waitingDeliveries, 1);
  assert.deepEqual(await t.manager.checkIdle(48 * HOUR), [], 'a message waiting keeps it');
});

test('#524 (test review): a manager its project replaced is never idle-stopped, and Ledung\'s global 0 leaves a project\'s manager idle stop on', async () => {
  // Ledung's own "never" for sessions: the worker stays; the project's current manager still stops after its time.
  const t = ledung([{ name: 'idle', managerIdleStopMinutes: 60 }], { idleStopMinutes: 0 });
  t.mk('mgr-old', 'idle', 'manager');
  t.mk('mgr-idle', 'idle', 'manager');
  t.mk('worker', 'idle', 'session', 'mgr-idle');
  for (const id of ['mgr-old', 'mgr-idle', 'worker']) t.goLive(id).idle = quiet(t.store.getSession(id)!, 0);
  assert.deepEqual(await t.manager.checkIdle(10 * HOUR), ['mgr-idle'], 'only the current manager');
  assert.deepEqual(t.fakes.get('mgr-old')!.stops, [], 'the replaced one is never stopped');
  assert.deepEqual(t.fakes.get('worker')!.stops, [], 'sessions follow the global 0');
});
