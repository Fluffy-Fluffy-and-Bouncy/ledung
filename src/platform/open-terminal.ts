// "Open a terminal for me" (#550): a terminal window on the computer Ledung runs on, running the sign-in command the
// page shows, so the person only types /login. Terminal.app on macOS, a PowerShell window on Windows; elsewhere
// there is no one terminal to pick, and the page shows the command to copy. The command is passed whole as one
// argument (osascript's argv, PowerShell's -EncodedCommand), never pieced into a script, so nothing is re-quoted.
import { sessionEnv } from '../runners/runner.ts';
import { exercisedLine } from './exercised.ts';
import { runOpener, type OpenRun } from './open-folder.ts';

/** Whether this platform has a terminal Ledung opens. */
export function canOpenTerminal(platform: string = process.platform): boolean {
  return platform === 'darwin' || platform === 'win32';
}

/** The program and arguments that open a terminal running `command`; null where Ledung opens none. For the tests. */
export function openTerminalCommand(command: string, platform: string = process.platform): [string, string[]] | null {
  if (platform === 'darwin') {
    // `do script` runs it in a new window of Terminal, in the person's own login shell (zsh by default).
    return ['osascript', [
      '-e', 'on run argv',
      '-e', 'tell application "Terminal"',
      '-e', 'activate',
      '-e', 'do script (item 1 of argv)',
      '-e', 'end tell',
      '-e', 'end run',
      command,
    ]];
  }
  if (platform === 'win32') {
    // `start` gives the window a console of its own (its first quoted argument is the title, here empty).
    // -EncodedCommand is UTF-16LE in base64: Windows PowerShell 5.1 mangles double quotes in a plain -Command.
    const encoded = Buffer.from(command, 'utf16le').toString('base64');
    return ['cmd.exe', ['/d', '/c', 'start', '', 'powershell.exe', '-NoLogo', '-NoExit', '-EncodedCommand', encoded]];
  }
  return null;
}

/**
 * osascript says when it failed (no permission to control Terminal, say), and `start` when it couldn't start PowerShell;
 * `start`'s own console is hidden (the window it opens is not). The window gets a session's environment, without Ledung's
 * own settings (CLAUDE.md: sessions must not inherit LEDUNG_*); Terminal.app's shell has its own anyway.
 */
export function terminalRun(platform: string = process.platform): OpenRun {
  return { exitCodeCounts: true, windowsHide: platform === 'win32', stillRunningMs: 10_000, env: sessionEnv({ env: process.env }) };
}

let exercised = false;

/** Opens a terminal running the command. Rejects with why when it couldn't. */
export async function openTerminal(command: string): Promise<void> {
  const how = openTerminalCommand(command);
  if (!how) throw new Error('Ledung opens a terminal on macOS and Windows only: copy the command into a terminal');
  await runOpener(how[0], how[1], terminalRun());
  if (!exercised) exercisedLine(`EXERCISED #550 ${how[0]} opened a terminal running the sign-in command`);
  exercised = true;
}
