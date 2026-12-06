// "Open a terminal for me" (#550): which program opens a terminal on each platform, with the command passed whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canOpenTerminal, openTerminalCommand, terminalRun } from '../src/platform/open-terminal.ts';
import { signInCommand } from '../src/accounts/signin.ts';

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
