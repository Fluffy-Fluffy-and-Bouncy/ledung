// "Open a terminal for me" (#550): which program opens a terminal on each platform, with the command passed whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canOpenTerminal, openTerminalCommand, terminalRun } from '../src/platform/open-terminal.ts';
import { execFileSync } from 'node:child_process';
import { psQuote, shQuote, signInCommand } from '../src/accounts/signin.ts';
import { HANG_MS } from './limits.ts';

test('macOS: Terminal runs the command, given as osascript\'s argument, never written into the script', () => {
  const command = signInCommand("/Users/Jo O'Neil/Library/Application Support/Ledung/accounts/work", '/Users/Jo O\'Neil/.local/bin/claude', 'darwin');
  const [program, args] = openTerminalCommand(command, 'darwin')!;
  assert.equal(program, 'osascript');
  assert.equal(args.at(-1), command, 'the command, as it is, is the last argument');
  const script = args.filter((_, i) => args[i - 1] === '-e').join('\n');
  assert.ok(script.includes('do script (item 1 of argv)') && !script.includes('claude'), script);
});

test('Windows: a PowerShell window of its own runs the command, encoded so no quote is lost', () => {
  const command = signInCommand('C:\\Users\\Jo Smith\\AppData\\Roaming\\Ledung\\accounts\\work', 'C:\\Users\\Jo Smith\\.local\\bin\\claude.exe', 'win32');
  const [program, args] = openTerminalCommand(command, 'win32')!;
  assert.equal(program, 'cmd.exe');
  assert.deepEqual(args.slice(0, 5), ['/d', '/c', 'start', '', 'powershell.exe']);
  assert.equal(args.at(-2), '-EncodedCommand');
  assert.equal(Buffer.from(args.at(-1)!, 'base64').toString('utf16le'), command);
  assert.ok(args.every((a) => !a.includes('"')), 'no double quotes for cmd or PowerShell 5.1 to mangle');
});

test('elsewhere no terminal is opened (the page shows the command to copy), and the window gets no LEDUNG_ settings', () => {
  assert.equal(openTerminalCommand("'/usr/bin/claude'", 'linux'), null);
  assert.deepEqual([canOpenTerminal('darwin'), canOpenTerminal('win32'), canOpenTerminal('linux')], [true, true, false]);
  process.env.LEDUNG_TEST_550 = 'x';
  try {
    const env = terminalRun('win32').env!;
    assert.ok(!Object.keys(env).some((k) => k.startsWith('LEDUNG_')));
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
    const [, args] = openTerminalCommand(`[Console]::Out.Write(${psQuote(s)})`, 'win32')!;
    const out = shell('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', args.at(-1)!]);
    assert.equal(out, s);
  }
});
