// One request made of blocks, with one evidence (issue #576, docs/steps/one-evidence.md): every block on any request,
// the rules of section 3 that go (accepted and mapped) and that stay (refused with their words), the answer of a free
// mix (section 5), and audio and video evidence checked when asked, never copied, and read back as recorded.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { openDatabase } from '../src/store/database.ts';
import { Store } from '../src/store/store.ts';
import { parseConfig } from '../src/config.ts';
import type { Management } from '../src/sessions/management.ts';
import { SessionManager } from '../src/sessions/manager.ts';
import { Session } from '../src/sessions/session.ts';
import { askedQuestion, LEDUNG_SERVER, ledungToolServer, type ToolHandlers } from '../src/sessions/tools.ts';
import { deskQuestion, evidenceFiles, isReview, ownDecision, signsOff, type QuestionDetails } from '../src/shared/questions.ts';
import { inBlocks } from '../src/shared/blocks.ts';
import { isRequest, movingAnswer, requestAnswer, requestKinds, requestModel } from '../src/shared/requests.ts';
import type { QuestionInfo, QuestionShot } from '../src/shared/protocol.ts';
import { MARKDOWN_PLUGINS } from '../web/src/components/markdownPlugins.ts';
import { removeTemp } from './temp.ts';
import { refuseRealSignInStores } from './signin-stores.ts';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-one-evidence-'));
const root = path.join(base, 'project');
fs.mkdirSync(path.join(root, 'media'), { recursive: true });
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from(`ftypisom${'x'.repeat(64)}`, 'latin1')]);
const MP3 = Buffer.concat([Buffer.from('ID3', 'latin1'), Buffer.alloc(64)]);
fs.writeFileSync(path.join(root, 'media', 'walk.mp4'), MP4);
fs.writeFileSync(path.join(root, 'media', 'voice.mp3'), MP3);
// A program renamed: its first bytes are no video's.
fs.writeFileSync(path.join(root, 'media', 'setup.mp4'), Buffer.concat([Buffer.from('MZ', 'latin1'), Buffer.alloc(64)]));
fs.writeFileSync(path.join(root, 'notes.md'), '# Notes\n\n- one\n');
fs.writeFileSync(path.join(root, 'run.log'), 'ok\n');
fs.writeFileSync(path.join(base, 'outside.mp4'), MP4);
after(() => removeTemp(base));

/** ask_user as Claude Code calls it: its handler, with a fake ask that keeps what it was given. */
function askUser() {
  const asked: { question: string; options: string[] | null; details: QuestionDetails | null | undefined; shots: unknown }[] = [];
  const h: ToolHandlers = {
    userName: 'Simon', role: 'manager', asksWhom: 'Simon',
    ask: (question, options, _about, _request, details, shots) => {
      asked.push({ question, options, details, shots });
      return { id: asked.length, question, options, details: inBlocks({ question, options, details: details ?? null }).details, shots: shots?.length ? shots.map(() => SHOT) : null } as never;
    },
    withdraw: () => '',
  };
  const tool = (ledungToolServer(h).instance as unknown as { _registeredTools: Record<string, { inputSchema: { safeParse(a: unknown): { success: boolean } }; handler(a: unknown): Promise<{ content: { text: string }[]; isError?: boolean }> }> })._registeredTools['ask_user']!;
  const call = async (args: Record<string, unknown>) => {
    const r = await tool.handler(args);
    return { text: r.content[0]!.text, isError: !!r.isError };
  };
  return { asked, call, schema: tool.inputSchema };
}

const SHOT: QuestionShot = { path: 'a.png', group: 'G', lookFor: 'x', doneWhen: null, facts: [], opinions: [] };
const REVIEW = { title: 'Board attachments', tier: 'Blocks a finished PR', review: { solving: 'Attachments were lost.', done: 'They show in the post.' } };
const OPTIONS = [{ key: 'a', text: '**Merge now**' }, { key: 'b', text: '**Wait for Safari**' }];

/** A stored question as the page and the answer read it: in blocks, as Ledung stores it. */
function stored(a: { question: string; options: string[] | null; details: QuestionDetails | null }, shots = 0): QuestionInfo {
  return inBlocks({
    id: 812, sessionId: 's', askedAt: 1, question: a.question, options: a.options, addressedTo: 'user', status: 'open', answer: null, answeredAt: null,
    answeredBy: null, aboutQuestion: null, forwardedFrom: null, aboutRequest: null, shots: shots ? Array.from({ length: shots }, () => SHOT) : null, deliveredAt: null,
    withdrawnReason: null, details: a.details,
  } as QuestionInfo);
}

test('rules that go: files on any question, options beside a review, one keyed decision alone, a sign-off with options (section 3: 1, 2, 4, 7)', async () => {
  const { asked, call } = askUser();
  // Rule 1: an ordinary question with a log and a picture.
  const q1 = await call({ title: 'Release?', issue: 'All green.', tier: 'Process', options: OPTIONS, evidence: { text: 'Checked on the phone.', files: [{ file: 'run.log', caption: 'The run' }, { file: 'shots/a.png', caption: 'The page' }] } });
  assert.equal(q1.isError, false, q1.text);
  assert.match(q1.text, /^Question #1 with 2 evidence files is recorded/);
  assert.equal(asked[0]!.details!.evidence, 'Checked on the phone.');
  assert.deepEqual(asked[0]!.details!.evidenceFiles, [{ file: 'run.log', caption: 'The run' }, { file: 'shots/a.png', caption: 'The page' }]);
  assert.match(asked[0]!.question, /\*\*Evidence\*\*\n\nChecked on the phone\.\n\n- The run \(`run\.log`\)\n- The page \(`shots\/a\.png`\)/);
  assert.deepEqual(asked[0]!.options, ['a — Merge now', 'b — Wait for Safari'], 'still a plain question with buttons');

  // Rule 2: a review with an issue, evidence text and options beside its sign-off is one request.
  const q2 = await call({ ...REVIEW, issue: 'Asked on the board.', evidence: 'Played on the phone.', options: OPTIONS, opinions: [{ who: 'Manager', pick: 'a', why: 'CI is green.' }] });
  assert.equal(q2.isError, false, q2.text);
  assert.match(q2.text, /^Request #2 \(review, 1 decision\) is recorded/);
  assert.equal(asked[1]!.options, null, 'answered on its page only');
  assert.equal(asked[1]!.details!.v, 2);
  const s2 = stored(asked[1] as never);
  assert.equal(ownDecision(s2.details)!.title, 'Board attachments');
  assert.deepEqual(ownDecision(s2.details)!.opinions, [{ who: 'Manager', pick: 'a', why: 'CI is green.' }]);
  assert.equal(s2.details!.opinions, undefined, 'the picks sit in the decision they pick for');
  assert.equal(deskQuestion(s2).issue, 'Asked on the board.');

  // Rule 7: one keyed decision alone is the question's own.
  const q3 = await call({ title: 'Layout', tier: 'Process', decisions: [{ key: 'layout', title: 'Which layout?', issue: 'Two ways.', options: OPTIONS, opinions: [{ who: 'M', pick: 'b' }] }] });
  assert.equal(q3.isError, false, q3.text);
  assert.deepEqual(asked[2]!.details!.options, OPTIONS);
  assert.equal(asked[2]!.details!.decisions, undefined);
  assert.equal(asked[2]!.details!.issue, 'Two ways.');
  assert.equal(requestModel(stored(asked[2] as never)).preset, 'question');

  // Rule 4: a sign-off with plain labels: each answers its label, "(recommended)" the asker's pick.
  const q4 = await call({ title: 'Ship it?', tier: 'Process', sign_off: true, options: ['Today (recommended)', 'Tomorrow'] });
  assert.equal(q4.isError, false, q4.text);
  const own = ownDecision(stored(asked[3] as never).details)!;
  assert.deepEqual(own.options, [{ key: '1', text: 'Today', answer: 'Today (recommended)' }, { key: '2', text: 'Tomorrow', answer: 'Tomorrow' }]);
  assert.deepEqual(own.opinions, [{ who: '', pick: '1' }]);

  // A review without its sign-off: its sections are context, its options the one answered part.
  const q5 = await call({ ...REVIEW, sign_off: false, options: OPTIONS });
  assert.equal(q5.isError, false, q5.text);
  assert.match(q5.text, /^Question #5 is recorded/);
  const s5 = stored(asked[4] as never);
  assert.equal(s5.details!.signOff, false);
  assert.equal(isReview(s5.details), false);
  assert.equal(signsOff(s5.details), false);
  assert.equal(requestModel(s5).preset, 'question');
  assert.deepEqual(requestAnswer(s5, { decisions: [{ key: '', pick: 'b' }] }, 'Simon'), { answer: 'b — Wait for Safari', parts: { decisions: [{ key: '', pick: 'b' }] } });
  assert.equal(asked.length, 5);
});

test('rules that stay: some context, files once, options or decisions, a pick names an option, order and permission questions keep their shape (section 3)', async () => {
  const { asked, call } = askUser();
  const refused = async (args: Record<string, unknown>, re: RegExp) => {
    const r = await call(args);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(r.text, re);
  };
  await refused({ tier: 'Process', options: OPTIONS }, /^A request needs some context: title, issue, question or review\. Nothing was asked\.$/);
  await refused({ ...REVIEW, review: { ...REVIEW.review, done: ' ' } }, /^A review needs review\.solving and review\.done together/);
  await refused({ ...REVIEW, review: { ...REVIEW.review, evidence: [{ file: 'a.png', caption: 'a' }] }, evidence: { files: [{ file: 'b.png', caption: 'b' }] } }, /^Give the files once, in evidence\.files/);
  await refused({ title: 'T', tier: 'Process', evidence: { files: Array.from({ length: 11 }, (_, i) => ({ file: `f${i}.png`, caption: 'x' })) } }, /at most 10 evidence files; this has 11\. Split it into two requests\. Nothing was asked\.$/);
  // Eleven pass the tool's schema, in either form, so they reach that sentence rather than the SDK's validation dump
  // (acceptance round 1, point 5); the older review.evidence is refused in the same words.
  const eleven = Array.from({ length: 11 }, (_, i) => ({ file: `f${i}.png`, caption: 'x' }));
  assert.equal(askUser().schema.safeParse({ title: 'T', tier: 'Process', evidence: { files: eleven } }).success, true);
  assert.equal(askUser().schema.safeParse({ ...REVIEW, review: { ...REVIEW.review, evidence: eleven } }).success, true);
  await refused({ ...REVIEW, review: { ...REVIEW.review, evidence: eleven } }, /^A request holds at most 10 evidence files; this has 11\. Split it into two requests\. Nothing was asked\.$/);
  await refused({ title: 'T', tier: 'Process', screenshots: Array.from({ length: 35 }, () => ({ file: 'a.png', look_for: 'x' })), evidence: { files: Array.from({ length: 6 }, () => ({ file: 'b.png', caption: 'x' })) } }, /at most 40 files, screenshots and evidence files together; this has 41/);
  await refused({ title: 'T', tier: 'Process', options: OPTIONS, decisions: [{ key: 'd1', title: 'D', options: OPTIONS }, { key: 'd2', title: 'E', options: OPTIONS }] }, /^Give options or decisions, not both/);
  await refused({ title: 'T', tier: 'Process', sign_off: true, opinions: [{ who: 'M', pick: 'a' }] }, /^Opinions beside a sign-off are views on the whole request and pick no option/);
  await refused({ title: 'T', tier: 'Process', sign_off: true, options: OPTIONS, opinions: [{ who: 'M', pick: 'z' }] }, /opinions\[0\]\.pick is "z", which is not one of the option keys \(a, b\)/);
  // Rule 9: an order is confirmed by the exact answer of Ledung's own option, never inside a longer answer.
  await refused({ question: 'Push?', tier: 'Process', options: OPTIONS, sign_off: true, order_command: { command: 'git push origin main' } }, /^order_command goes on a question with only its own options/);
  await refused({ question: 'Push?', tier: 'Process', options: OPTIONS, screenshots: [{ file: 'a.png', look_for: 'x' }], order_command: { command: 'git push origin main' } }, /^order_command goes on a question with only its own options/);
  // Rule 10: a permission question is Ledung's own.
  await refused({ question: 'note', tier: 'Process', about_request: 'req-12345678', order_commands: [{ command: 'git push origin main' }] }, /order_commands go with a question of your own, not with about_request\. Nothing was asked\.$/);
  for (const extra of [{ review: REVIEW.review }, { sign_off: true }, { evidence: { files: [{ file: 'a.png', caption: 'a' }] } }]) {
    await refused({ question: 'note', tier: 'Process', about_request: 'req-12345678', ...extra }, /go with a request of your own, not with about_request, which Ledung writes itself\. Nothing was asked\.$/);
  }
  assert.equal(asked.length, 0, 'nothing was asked');
});

test('the answer: one part reads as its preset; a free mix reads as a request with the own decision on its own line (section 5)', () => {
  const mix = stored(askedQuestion({ ...REVIEW, options: OPTIONS }));
  const m = requestModel(mix);
  assert.deepEqual([m.preset, m.decisions.map((x) => x.key), m.signOff, m.parts], ['request', [''], true, 2]);
  assert.deepEqual(requestKinds(mix), ['review', '1 decision']);
  const built = requestAnswer(mix, { signOff: { verdict: 'accept', note: 'Looks right on the phone too.' }, decisions: [{ key: '', pick: 'a' }], note: 'Thanks.' }, 'Simon');
  assert.ok('answer' in built, JSON.stringify(built));
  assert.equal(built.answer, 'Answer to request #812 "Board attachments" (2 parts)\n\nSign-off: Accepted. Looks right on the phone too.\nQuestion — Board attachments: a — Merge now\n\nSimon\'s note: Thanks.');
  assert.deepEqual(built.parts.decisions, [{ key: '', pick: 'a' }], 'the own decision under key ""');
  assert.match((requestAnswer(mix, { signOff: { verdict: 'accept' } }, 'Simon') as { problem: string }).problem, /^Answer decision "Board attachments" first/);

  // Screenshots beside options asked now: the options are a decision answered beside the verdicts.
  const shots = stored(askedQuestion({ title: 'Shots', issue: 'Right?', tier: 'Process', options: OPTIONS, screenshots: [{ file: 'a.png', look_for: 'x' }] }), 1);
  const both = requestAnswer(shots, { decisions: [{ key: '', pick: 'b' }], shots: [{ verdict: 'pass' }] }, 'Simon');
  assert.ok('answer' in both);
  assert.match(both.answer, /^Answer to request #812 "Shots" \(2 parts\)\n\nQuestion — Shots: b — Wait for Safari\nScreenshot verdicts:/);

  // D3: one asked before keeps today's page: its options shown, the verdicts the whole answer.
  const old = stored({ question: '**Shots**', options: ['a — Merge now', 'b — Wait for Safari'], details: { title: 'Shots', options: OPTIONS, tier: 'Process' } }, 1);
  assert.equal(requestModel(old).preset, 'shots');
  assert.equal(isRequest(old), false);

  // A review alone answers as it always has; its files are read from either place.
  const review = stored(askedQuestion({ ...REVIEW, evidence: { files: [{ file: 'a.png', caption: 'a' }] } }));
  assert.equal(requestModel(review).preset, 'review');
  assert.deepEqual(requestAnswer(review, { signOff: { verdict: 'accept' } }, 'Simon'), { answer: 'Accepted.', parts: { signOff: { verdict: 'accept' } } });
  assert.equal(evidenceFiles(review.details).length, 1);
  assert.equal(evidenceFiles({ review: { solving: 's', done: 'd', evidence: [{ file: 'b.png', caption: 'b' }] } })[0]!.file, 'b.png', 'an older review');

  // A run's question step with screenshots moves by the own pick, read from the parts.
  const step = stored(askedQuestion({ title: 'Go on?', tier: 'Process', options: [{ key: 'a', text: '**Go on**', outcome: 'Go on' }, { key: 'b', text: '**Fix**', outcome: 'Fix again' }], screenshots: [{ file: 'a.png', look_for: 'x' }] }), 1);
  assert.deepEqual(movingAnswer({ ...step, answerParts: { decisions: [{ key: '', pick: 'b' }], shots: [{ verdict: 'fail' }] } })?.answer, 'b — Fix');
});

function chain(runner: 'local' | 'docker' = 'local') {
  const store = new Store(openDatabase(':memory:'));
  const project = runner === 'local' ? { name: 'p', runner, path: root } : { name: 'p', runner, container: 'test-ct', pathInContainer: '/work' };
  const manager = refuseRealSignInStores(new SessionManager(parseConfig({ userName: 'Simon', projects: [project] }), store, () => {}));
  const info = store.createSession({ id: 'mgr', project: 'p', runner, title: 'Manager', parentId: null, permissionMode: 'default', role: 'manager' });
  const management = (manager as unknown as { management: Management }).management;
  const session = new Session({
    info, store, publish: () => {}, userName: 'Simon', management,
    runner: { cwd: root, currentBranch: async () => null } as never,
    gate: { mayStart: () => true, started: () => {}, ended: () => {} },
  });
  return { store, manager, session };
}

async function askTool(session: Session) {
  const options = await session.claudeOptions({ onLine: () => {}, onStderr: () => {} });
  return (options.mcpServers![LEDUNG_SERVER] as unknown as {
    instance: { _registeredTools: Record<string, { handler(a: unknown, extra: unknown): Promise<{ content: { text: string }[]; isError?: boolean }> }> };
  }).instance._registeredTools.ask_user!;
}

test('audio and video evidence: checked by their first bytes when asked, never copied, recorded with size and time; a bad one stores nothing', async () => {
  const { store, manager, session } = chain();
  const ask = await askTool(session);
  const ask1 = (files: { file: string; caption: string }[]) => ask.handler({ title: 'Listen', tier: 'Process', options: OPTIONS, evidence: { files } }, {});
  for (const [file, reason] of [
    ['media/setup.mp4', /media\/setup\.mp4 is not really an MP4 video/],
    ['../outside.mp4', /Only files inside the project folder/],
    ['media/none.mp3', /There is no file/],
  ] as const) {
    const bad = await ask1([{ file: 'run.log', caption: 'log' }, { file, caption: 'x' }]);
    assert.equal(bad.isError, true, file);
    assert.match(bad.content[0]!.text, /^Evidence 2 \(/);
    assert.match(bad.content[0]!.text, reason);
    assert.match(bad.content[0]!.text, /Nothing was asked\.$/);
  }
  assert.equal(store.listQuestions().length, 0, 'nothing was asked');

  const good = await ask1([{ file: 'media/walk.mp4', caption: 'The walk' }, { file: 'media\\voice.mp3', caption: 'The voice' }, { file: 'notes.md', caption: 'Notes' }]);
  assert.equal(good.isError, undefined, good.content[0]!.text);
  const [q] = store.listQuestions();
  const files = q!.details!.evidenceFiles!;
  const walk = fs.statSync(path.join(root, 'media', 'walk.mp4'));
  // Media by its path in the folder, never a kept copy; the Markdown kept as text.
  assert.deepEqual(files[0], { file: 'media/walk.mp4', caption: 'The walk', kind: 'video', size: MP4.length, mtime: Math.floor(walk.mtimeMs), type: 'video/mp4' });
  assert.deepEqual([files[1]!.file, files[1]!.kind, files[1]!.type], ['media/voice.mp3', 'audio', 'audio/mpeg']);
  assert.match(files[2]!.file, /^kept:[0-9a-f]{32}\/notes\.md$/);
  assert.equal(files[2]!.kind, 'text');
  assert.ok(q!.question.includes('- The voice (`media/voice.mp3`)'), 'the text names the files as stored');
  // Opened again for the player, by the question's list only.
  assert.equal(manager.openEvidenceMedia(q!.id, 1).type, 'audio/mpeg');
  assert.throws(() => manager.openEvidenceMedia(q!.id, 2), /no such audio or video file/);
  assert.equal(manager.readEvidenceText(q!.id, 2).content, '# Notes\n\n- one\n', 'the Markdown read as text, rendered by the page');
});

test("a container project's audio and video are refused with the side panel's reason; its pictures and text still go", async () => {
  const { session } = chain('docker');
  const ask = await askTool(session);
  const r = await ask.handler({ title: 'Listen', tier: 'Process', evidence: { files: [{ file: 'media/voice.mp3', caption: 'v' }] } }, {});
  assert.equal(r.isError, true);
  assert.match(r.content[0]!.text, /Playing audio from a container project's files is not available yet/);
});

test('Markdown evidence is rendered without running HTML: no script, no handler, no frame, no javascript: link (section 7)', () => {
  const md = [
    '# Title', '<script>alert(1)</script>', '<img src=x onerror="alert(2)">', '<iframe src="https://example.com"></iframe>',
    '[click](javascript:alert(3))', ['| a | b |', '|---|---|', '| 1 | 2 |'].join('\n'),
  ].join('\n\n');
  const html = renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: MARKDOWN_PLUGINS }, md));
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<table>/, 'tables (GFM)');
  // Shown as text, never as elements; the link's address dropped.
  assert.doesNotMatch(html, /<script|<iframe|<img|href="javascript:/i);
  assert.match(html, /&lt;script&gt;/);
});
