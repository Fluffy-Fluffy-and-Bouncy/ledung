// Loopback for issue #799: a real chat (Haiku unless named) is asked for "a box 60 × 40 × 20 mm with 2 mm walls and a
// lid". With OpenSCAD not installed it says what is missing and asks first; after the yes it installs it into this test's
// own folder, writes the code, exports and links the file, whose link opens in the 3D viewer in real Chrome with the
// outer size asked for. "Make the wall 3 mm" then links a new file: the same outside, 3 mm walls, one value changed in the
// code. A session asked something else never loads the skill. Not in CI (it starts Chrome, downloads 5 MB and spends a
// few turns).
//
//   npm run build && PLAYWRIGHT=<path to playwright-core> node test/loopback/model-skill.ts [port] [model] [chrome path]
//
// Defaults: 4396, haiku. The throwaway Ledung's config, data and folders are in .test/model-skill/. It needs a computer
// with no OpenSCAD of its own (none on the PATH, no ~/.openscad-cli). Exit 0 when every check holds.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, failed, Page, repo, until } from './linked-pair.ts';

const work = path.join(repo, '.test', 'model-skill');
const shots = path.join(repo, 'review-evidence');
const PORT = Number(process.argv[2] ?? 4396);
const MODEL = process.argv[3] ?? 'haiku';
const CHROME = process.argv[4] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TURN_MS = 180_000;
const checker = path.join(repo, 'plugins', 'ledung-3d', 'skills', '3d-model', 'check-model.mjs');
const { chromium } = (await import(pathToFileURL(path.join(process.env.PLAYWRIGHT!, 'index.mjs')).href)) as any;

if (fs.existsSync(path.join(os.homedir(), '.openscad-cli')) || spawnSync('openscad', ['--version']).status === 0) throw new Error('OpenSCAD is installed here, so "not installed" can\'t be tried.');
fs.rmSync(work, { recursive: true, force: true });
for (const d of ['data', 'chats', 'project']) fs.mkdirSync(path.join(work, d), { recursive: true });
fs.mkdirSync(shots, { recursive: true });
const tool = path.join(work, 'openscad-cli');
const config = path.join(work, 'config.json');
fs.writeFileSync(config, JSON.stringify({
  port: PORT, userName: 'Martin', browseRoots: [work], chats: { folder: path.join(work, 'chats'), permissionMode: 'auto' },
  projects: [{ name: 'p', runner: 'local', path: path.join(work, 'project'), model: MODEL, permissionMode: 'default' }],
}));
const ledung = spawn(process.execPath, ['src/main.ts', '--no-open'], {
  cwd: repo, env: { ...process.env, LEDUNG_CONFIG: config, LEDUNG_DATA_DIR: path.join(work, 'data') }, stdio: ['ignore', fs.openSync(path.join(work, 'ledung.log'), 'w'), 'inherit'],
});
const page = new Page(PORT, path.join(work, 'data'));

interface Said { type: string; message?: { content?: { type: string; text?: string; name?: string; input?: Record<string, unknown> }[] | string } }
const blocks = async (id: string) => ((await page.api('GET', `sessions/${id}/messages?limit=500`)).json as { kind: string; data: Said }[] | { messages: { kind: string; data: Said }[] });
const content = async (id: string) => {
  const got = await blocks(id);
  return (Array.isArray(got) ? got : got.messages).filter((m) => m.data?.type === 'assistant').flatMap((m) => (Array.isArray(m.data.message?.content) ? m.data.message.content : []));
};
const tools = async (id: string) => (await content(id)).filter((b) => b.type === 'tool_use');
const lastText = async (id: string) => (await content(id)).filter((b) => b.type === 'text').at(-1)?.text ?? '';

/** Waits for the session's turn to end; a permission prompt is allowed when what it does stays in this test's folder. */
async function turn(id: string, before: number): Promise<void> {
  await until(async () => {
    const state = (await page.api('GET', 'state')).json as { sessions: { id: string; status: string }[]; permissions: { id: string; sessionId: string; toolName: string; input: unknown }[] };
    for (const p of state.permissions.filter((x) => x.sessionId === id)) {
      const what = JSON.stringify(p.input);
      const ok = p.toolName === 'Skill' || what.includes(work) || /check-model\.mjs|openscad\.cjs|\.scad/.test(what);
      console.log(`   prompt ${ok ? 'allowed' : 'DENIED'}: ${p.toolName} ${what.slice(0, 200)}`);
      await page.api('POST', `permissions/${p.id}`, { behavior: ok ? 'allow' : 'deny' });
    }
    return state.sessions.find((s) => s.id === id)?.status === 'idle' && (await content(id)).length > before;
  }, 'the turn to end', TURN_MS);
}
/** Starts a session or a chat; a refusal says why at once instead of as a turn that never ends. */
async function started(route: string, body: object): Promise<string> {
  const r = await page.api('POST', route, body);
  if (typeof r.json?.id !== 'string') throw new Error(`${route}: ${r.status} ${JSON.stringify(r.json)}`);
  await turn(r.json.id, 0);
  return r.json.id;
}
const say = async (id: string, text: string) => {
  const before = (await content(id)).length;
  await page.api('POST', `sessions/${id}/messages`, { text });
  await turn(id, before);
};
/** The model files a reply links, from the session's folder. */
const linked = (text: string) => [...text.matchAll(/\]\(<?([^)>]+\.(?:3mf|stl))>?\)/g)].map((m) => m[1]!);
const measure = (file: string, ...lines: string[]) => spawnSync(process.execPath, [checker, file, ...lines], { encoding: 'utf8' });
const found = (dir: string, ext: RegExp): string[] => fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => ext.test(f) && !f.includes('openscad-cli')).map((f) => path.join(dir, f));

async function main(): Promise<void> {
  await until(() => fs.existsSync(path.join(work, 'data', 'auth-token')), 'the sign-in token', 30_000);
  await until(async () => (await fetch(`http://127.0.0.1:${PORT}/`).catch(() => null)) !== null, 'Ledung to answer', 30_000);
  await page.open();
  const browser = await chromium.launch({ executablePath: CHROME, args: process.platform === 'darwin' ? ['--use-angle=metal'] : ['--enable-unsafe-swiftshader'] });
  try {
    console.log(`== 1. Not installed: a chat (${MODEL}) says what is missing and asks ==`);
    const chat = await started('chats-new', { model: MODEL, text: 'Make me a box 60 × 40 × 20 mm with 2 mm walls and a lid.' });
    const asked = await lastText(chat);
    console.log(asked);
    const used = await tools(chat);
    check(used.some((t) => t.name === 'Skill' && /3d-model/.test(JSON.stringify(t.input))), 'it loaded the 3d-model skill');
    check(/OpenSCAD/.test(asked) && /5\s?MB/.test(asked) && /openscad-cli/.test(asked), 'it says what is missing, how big and where it goes');
    check(!used.some((t) => /curl|brew|winget|pip|npm i/.test(JSON.stringify(t.input))) && !fs.existsSync(path.join(os.homedir(), '.openscad-cli')), 'nothing was downloaded or installed before the yes');

    console.log('== 2. After the yes: the code, the file and its link ==');
    await say(chat, `Yes, install it, but in the folder ${tool} instead of my home folder.`);
    const made = await lastText(chat);
    console.log(made);
    check(fs.existsSync(path.join(tool, 'openscad.cjs')) && !fs.existsSync(path.join(os.homedir(), '.openscad-cli')), 'it is installed where the person said, and only there');
    const [link] = linked(made);
    check(!!link, 'the reply links the model', link);
    const cwd = path.join(work, 'chats');
    const fileOf = (l: string) => found(cwd, /\.(3mf|stl)$/).find((f) => f.endsWith(path.normalize(l).replace(/^\.[\\/]/, '')))!;
    const first = fileOf(link!);
    const m1 = measure(first, '--along', 'x', 'y=20', 'z=10');
    console.log(m1.stdout);
    check(m1.status === 0 && /60 × 40 × 20 mm/.test(m1.stdout.split('\n')[0]!), 'the file is 60 × 40 × 20 mm and every part is closed');
    const walls = (out: string) => [...out.matchAll(/along x[^:]*: ([\d.]+) mm \([^)]*\), ([\d.]+) mm/g)].map((m) => [m[1], m[2]]);
    check(walls(m1.stdout).some(([a, b]) => a === '2' && b === '2'), 'its walls are 2 mm', JSON.stringify(walls(m1.stdout)));
    const [scad] = found(cwd, /\.scad$/);
    const code = fs.readFileSync(scad!, 'utf8');

    const context = await browser.newContext({ colorScheme: 'dark', viewport: { width: 1360, height: 820 } });
    await context.addCookies([{ name: 'ledung_auth', value: page.token, domain: '127.0.0.1', path: '/' }]);
    const tab = await context.newPage();
    tab.setDefaultTimeout(20_000);
    await tab.goto(`http://127.0.0.1:${PORT}/#/s/${chat}`);
    const opens = async (l: string, shot: string) => {
      const name = l.split('/').at(-1)!;
      await tab.locator(`a:has-text("${name}"), button:has-text("${name}")`).last().click();
      await tab.locator('.model3d-bar button:enabled, .file-body .error').first().waitFor();
      await tab.waitForTimeout(400);
      await tab.screenshot({ path: path.join(shots, shot) });
      return (await tab.locator('.model3d-bar span').textContent().catch(() => null)) ?? (await tab.locator('.file-body .error').textContent());
    };
    const line1 = await opens(link!, `799-box-2mm-${MODEL}.png`);
    check(/^60 × 40 × 20 mm · /.test(line1), "the link opens it beside the chat, and the viewer's size line is the size asked for", line1);

    console.log('== 3. "Make the wall 3 mm" ==');
    await say(chat, 'Make the wall 3 mm.');
    const changed = await lastText(chat);
    console.log(changed);
    const [link2] = linked(changed);
    check(!!link2 && link2 !== link, 'the reply links a new file', link2);
    const m2 = measure(fileOf(link2!), '--along', 'x', 'y=20', 'z=10');
    console.log(m2.stdout);
    check(m2.status === 0 && /60 × 40 × 20 mm/.test(m2.stdout.split('\n')[0]!), 'the outside is unchanged and every part is closed');
    check(walls(m2.stdout).some(([a, b]) => a === '3' && b === '3'), 'its walls are 3 mm', JSON.stringify(walls(m2.stdout)));
    const now = fs.readFileSync(scad!, 'utf8').split('\n');
    const lines = code.split('\n');
    const differs = now.filter((l) => !lines.includes(l));
    check(now.length === lines.length && differs.length === 1 && /^\s*\w*wall\w*\s*=\s*3\b/i.test(differs[0]!), 'one line of the code changed, the named value', differs.join(' | '));
    const line2 = await opens(link2!, `799-box-3mm-${MODEL}.png`);
    check(/^60 × 40 × 20 mm · /.test(line2), 'the new file opens beside the chat with the same outer size', line2);

    console.log('== 4. A session with nothing to do with 3D ==');
    const other = await started('sessions', { project: 'p', text: 'Say the word "hello" and stop.' });
    const raw = JSON.stringify(await blocks(other));
    check(!(await tools(other)).some((t) => t.name === 'Skill') && !raw.includes('A 3D model by asking'), "it never loaded the skill's text");
  } finally {
    await browser.close();
    for (const s of ((await page.api('GET', 'state')).json?.sessions ?? []) as { id: string }[]) await page.api('POST', `sessions/${s.id}/stop`).catch(() => {});
    page.ws?.close();
    ledung.kill('SIGTERM');
  }
  console.log(failed() ? `${failed()} FAILED` : 'ALL PASSED');
  process.exitCode = failed() ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  ledung.kill('SIGTERM');
  process.exit(1);
});
