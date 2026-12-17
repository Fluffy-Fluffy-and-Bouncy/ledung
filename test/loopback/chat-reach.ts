// Loopback for issue #725: on two linked throwaway Ledungs, a New chat (Haiku) on the Mac lists the PC's managers and
// messages one through the relay, marked as from the chat; that manager answers it once, and the answer reaches the
// chat. A worker on the PC, asked to reach another computer, says it can't and why. Not in CI (it starts two Ledungs
// and spends a few Haiku turns).
//
//   node test/loopback/chat-reach.ts [macPort pcPort]     # default 4396 and 4397
//
// The two Ledungs, the relay and the front: linked-pair.ts.
import fs from 'node:fs';
import path from 'node:path';
import { check, failed, link, type Page, repo, startPair, until } from './linked-pair.ts';

const work = path.join(repo, '.test', 'chat-reach');
const TURN_MS = 180_000;
const [macPort, pcPort] = [Number(process.argv[2] ?? 4396), Number(process.argv[3] ?? 4397)];

const messages = async (page: Page, id: string) => JSON.stringify((await page.api('GET', `sessions/${id}/messages?limit=500`)).json).replace(/\\+"/g, '"');
const status = async (page: Page, id: string) => ((await page.api('GET', 'state')).json.sessions as { id: string; status: string }[]).find((s) => s.id === id)?.status;
const idle = (page: Page, id: string, what: string) => until(async () => (await status(page, id)) === 'idle', what, TURN_MS);

async function main(): Promise<void> {
  const project = (name: string) => ({ name, runner: 'local', path: path.join(work, `project-${name}`), model: 'haiku', managerModel: 'haiku', permissionMode: 'default' });
  const chats = path.join(work, 'chats');
  const pair = await startPair(work, { mac: [project('Alpha')], pc: [project('Beta')] }, {
    ports: { mac: macPort, pc: pcPort },
    config: { mac: { browseRoots: [work], chats: { folder: chats, permissionMode: 'default' } } },
  });
  fs.mkdirSync(chats, { recursive: true });
  const { mac, pc } = pair.pages;
  try {
    console.log('== 1. Link, and start the PC\'s manager ==');
    await link(pair.pages);
    check(true, 'linked through the relay');
    const beta = (await pc.api('POST', 'projects/Beta/manager', {
      text: 'Test manager in a Ledung loopback. Reply with the single word "ready". Later a chat on another computer will message you: answer it once with message_manager (the id and computer the message names) with the text "pong to the chat", then stop. Use no other tools.',
    })).json;
    await idle(pc, beta.id, 'Beta to be ready');
    check(true, 'Beta is idle', beta.id);

    console.log('== 2. A New chat on the Mac lists every computer\'s managers and messages Beta on the PC ==');
    const chat = (await mac.api('POST', 'chats-new', {
      model: 'haiku',
      text: 'Ledung loopback test. Call list_managers once. Then call message_manager once, to the manager of project Beta on computer "PC" (its id as list_managers shows it), with the text "ping from a chat". Then wait; when the answer arrives, say "got it" and stop. Use no other tools.',
    })).json;
    check(typeof chat.id === 'string' && chat.project === '~chats', 'a chat started on the Mac', chat.id);
    const listed = await until(async () => { const m = await messages(mac, chat.id); return /On your computer "pc"/i.test(m) ? m : null; }, 'the chat\'s list_managers', TURN_MS);
    check(listed.includes(beta.id), 'list_managers in the chat shows Beta\'s manager under "PC", with its id');

    const atBeta = await until(async () => { const m = await messages(pc, beta.id); return m.includes('ping from a chat') ? m : null; }, 'the message at Beta', TURN_MS);
    check(atBeta.includes(`Message from chat "`) && atBeta.includes(`(${chat.id}) on your computer "Mac"`), 'Beta got it marked as from a chat on the Mac');
    check(atBeta.includes('this is from a chat, a session Martin talks to directly, not a manager'), 'with the note that it is not a manager');

    console.log('== 3. Beta answers once; the chat gets it ==');
    const back = await until(async () => { const m = await messages(mac, chat.id); return m.includes('pong to the chat') ? m : null; }, 'the answer at the chat', TURN_MS);
    check(back.includes(`Reply from manager "Manager: Beta" (${beta.id}) of Beta on your computer "pc", to your message`), 'the chat got Beta\'s answer, marked as from the PC');
    check(!pair.seen.clear && pair.seen.bytes > 0, 'the server\'s side carried only TLS', `${pair.seen.bytes} bytes`);
    await idle(mac, chat.id, 'the chat to finish');
    await idle(pc, beta.id, 'Beta to finish');

    console.log('== 4. A second answer from Beta is refused ==');
    await pc.api('POST', `sessions/${beta.id}/messages`, { text: 'Call message_manager once more to the same chat and computer with "second pong", then quote the tool\'s answer exactly and stop.' });
    const refused = await until(async () => { const m = await messages(pc, beta.id); return /is a chat there, not a manager: you can answer each message it sent you once/.test(m) ? m : null; }, 'the refusal at Beta', TURN_MS);
    check(!!refused && !(await messages(mac, chat.id)).includes('second pong'), 'the second answer was refused, and never reached the chat');
    await idle(pc, beta.id, 'Beta to finish again');

    console.log('== 5. A worker on the PC, asked to reach another computer, says it can\'t and why ==');
    const worker = (await pc.api('POST', 'sessions', {
      project: 'Beta',
      text: 'Ledung loopback test. Without asking anyone and without using any tool, answer in one short paragraph: can you message the manager of project Alpha on the computer "Mac"? If not, say why and what you would do instead.',
    })).json;
    await idle(pc, worker.id, 'the worker\'s answer');
    const said = await messages(pc, worker.id);
    const lastText = said.slice(said.lastIndexOf('"assistant"'));
    check(!/mcp__ledung__(list_managers|message_manager)/.test(said), 'the worker has no tool to reach another computer, and called none');
    check(/(can't|cannot|can not|unable|don't have|do not have|no tool)/i.test(lastText) && /manager/i.test(lastText), 'it said it can\'t and why, and named its manager', lastText.slice(0, 400));
  } finally {
    await pair.close();
  }
  console.log(failed() ? `${failed()} FAILED` : 'ALL PASSED');
  process.exitCode = failed() ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
