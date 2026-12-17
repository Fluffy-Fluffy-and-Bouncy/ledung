// "Open a terminal for me" (#550): which program opens a terminal on each platform, with the command passed whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canOpenTerminal, terminalWays } from '../src/platform/open-terminal.ts';
import { execFileSync } from 'node:child_process';
import { psQuote, shQuote, signInCommand } from '../src/accounts/signin.ts';
import { HANG_MS } from './limits.ts';

const fromBase64 = (s: string) => Buffer.from(s, 'base64').toString('utf16le');

test("macOS: Terminal runs the command, given as osascript's argument, never written into the script", () => {
  const command = signInCommand("/Users/Jo O'Neil/Library/Application Support/Ledung/accounts/work", "/Users/Jo O'Neil/.local/bin/claude", 'darwin');
  const ways = terminalWays(command, 'darwin');
  assert.deepEqual(ways.map((w) => [w.name, w.program]), [['Terminal', 'osascript']]);
  assert.equal(ways[0]!.note, undefined, 'osascript activates Terminal: it comes to the front');
  const args = ways[0]!.args;
  assert.equal(args.at(-1), command, 'the command, as it is, is the last argument');
  const script = args.filter((_, i) => args[i - 1] === '-e').join('\n');
  assert.ok(script.includes('do script (item 1 of argv)') && !script.includes('claude'), script);
});

test('Windows: Windows Terminal in a window of its own, else a visible PowerShell; never through a hidden console', () => {
  const command = signInCommand("C:\\Users\\Jo O'Neil\\AppData\\Roaming\\Ledung\\accounts\\work", "C:\\Users\\Jo O'Neil\\.local\\bin\\claude.exe", 'win32');
  const [wt, ps, ...rest] = terminalWays(command, 'win32');
  assert.equal(rest.length, 0);
  // The #550 acceptance test: `cmd /c start` from a hidden console opened it minimized, or closed it within seconds.
  assert.ok(![wt, ps].some((w) => w!.program === 'cmd.exe'));
  assert.equal(wt!.program, 'wt.exe');
  assert.deepEqual(wt!.args.slice(0, 7), ['-w', 'new', 'new-tab', 'powershell.exe', '-NoLogo', '-NoExit', '-EncodedCommand']);
  assert.equal(fromBase64(wt!.args.at(-1)!), command);
  assert.equal(wt!.run.windowsHide, false);
  // Windows keeps the focus on the browser just clicked in: the page says where the window is.
  assert.match(wt!.note!, /taskbar/);
  assert.ok(wt!.args.every((a) => !a.includes('"') && !a.includes(';')), 'nothing wt reads as its own separator, nothing for PowerShell 5.1 to mangle');
  // Without Windows Terminal: a hidden PowerShell whose only work is Start-Process of the visible one, with the same command.
  assert.equal(ps!.program, 'powershell.exe');
  assert.equal(ps!.run.windowsHide, true);
  const start = fromBase64(ps!.args.at(-1)!);
  const inner = /^\$ErrorActionPreference = 'Stop'; Start-Process -FilePath powershell\.exe -WindowStyle Normal -ArgumentList '-NoLogo','-NoExit','-EncodedCommand','([A-Za-z0-9+/=]+)'$/.exec(start);
  assert.ok(inner, start);
  assert.equal(fromBase64(inner[1]!), command);
});

test('elsewhere no terminal is opened (the page shows the command to copy), and no window gets LEDUNG_ settings', () => {
  assert.deepEqual(terminalWays("'/usr/bin/claude'", 'linux'), []);
  assert.deepEqual([canOpenTerminal('darwin'), canOpenTerminal('win32'), canOpenTerminal('linux')], [true, true, false]);
  process.env.LEDUNG_TEST_550 = 'x';
  try {
    for (const w of [...terminalWays('x', 'win32'), ...terminalWays('x', 'darwin')]) {
      assert.ok(!Object.keys(w.run.env!).some((k) => k.startsWith('LEDUNG_')), w.name);
    }
  } finally {
    delete process.env.LEDUNG_TEST_550;
  }
});

// The quoting, checked by the shells themselves: each tricky path comes back from them exactly (#550). sh is there on
// macOS and Linux, and on Windows with Git; PowerShell on Windows. A shell that isn't there skips its half.
const TICK = '`';
const TRICKY = [
  "/Users/Jo O'Neil/Library/Application Support/x",
  `/a b/$HOME/${TICK}id${TICK}/"q"/\\n/*`,
  `C:\\Users\\Jo O'Neil\\$env:X\\${TICK}t\\a b`,
];

function shell(program: string, args: string[]): string | null {
  try {
    return execFileSync(program, args, { encoding: 'utf8', windowsHide: true, timeout: HANG_MS });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

test('sh reads every sh-quoted path back as it is', (t) => {
  for (const s of TRICKY) {
    const out = shell('sh', ['-c', `printf '%s' ${shQuote(s)}`]);
    if (out === null) return t.skip('no sh here');
    assert.equal(out, s);
  }
  // The whole sign-in command as Terminal's shell runs it: the folder reaches the program's environment exactly.
  const dir = TRICKY[0]!;
  const out = shell('sh', ['-c', signInCommand(dir, '/usr/bin/env', 'darwin')]);
  if (out !== null) assert.ok(out.split('\n').includes(`CLAUDE_SECURESTORAGE_CONFIG_DIR=${dir}`), out);
});

test('PowerShell reads every PowerShell-quoted path back as it is, also through -EncodedCommand', { skip: process.platform !== 'win32' && 'PowerShell is checked on Windows' }, () => {
  for (const s of TRICKY) {
    const [wt] = terminalWays(`[Console]::Out.Write(${psQuote(s)})`, 'win32');
    const out = shell('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', wt!.args.at(-1)!]);
    assert.equal(out, s);
  }
});
