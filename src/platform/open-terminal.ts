// "Open a terminal for me" (#550): a terminal window on the computer Ledung runs on, doing the page's first two steps
// (into the account's folder, then the sign-in command), so the person only says Yes to trusting the folder and types
// /login. Terminal.app on macOS; on Windows, Windows Terminal when it is there,
// else a PowerShell window; elsewhere there is no one terminal to pick, and the page shows the command to copy. The
// command is passed whole as one argument (osascript's argv, PowerShell's -EncodedCommand), never pieced into a script,
// so nothing is re-quoted.
import { sessionEnv } from '../runners/runner.ts';
import { exercisedLine } from './exercised.ts';
import { runOpener, type OpenRun } from './open-folder.ts';

/** Whether this platform has a terminal Ledung opens. */
export function canOpenTerminal(platform: string = process.platform): boolean {
  return platform === 'darwin' || platform === 'win32';
}

/** One way to open a terminal: what it is called on the page, and the program that opens it. */
export interface TerminalWay {
  name: string;
  /** Where to find it, when it may not come to the front. */
  note?: string;
  program: string;
  args: string[];
  run: OpenRun;
}

/** PowerShell's -EncodedCommand: UTF-16LE in base64, so no quote is lost (Windows PowerShell 5.1 mangles double quotes in -Command). */
function encoded(command: string): string {
  return Buffer.from(command, 'utf16le').toString('base64');
}

/**
 * The ways to open a terminal running `command`, tried in order until one starts; none where Ledung opens none.
 * Each gets a session's environment, without Ledung's own settings (CLAUDE.md: sessions must not inherit LEDUNG_*).
 */
export function terminalWays(command: string, platform: string = process.platform): TerminalWay[] {
  const env = sessionEnv({ env: process.env });
  if (platform === 'darwin') {
    // `do script` runs it in a new window of Terminal, in the person's own login shell (zsh by default). osascript
    // says when it failed (no permission to control Terminal, say).
    return [{
      name: 'Terminal',
      program: 'osascript',
      args: ['-e', 'on run argv', '-e', 'tell application "Terminal"', '-e', 'activate', '-e', 'do script (item 1 of argv)', '-e', 'end tell', '-e', 'end run', command],
      run: { exitCodeCounts: true, windowsHide: false, stillRunningMs: 10_000, env },
    }];
  }
  if (platform === 'win32') {
    const powershell = ['powershell.exe', '-NoLogo', '-NoExit', '-EncodedCommand', encoded(command)];
    // Not through `cmd /c start` with a hidden console (the #550 acceptance test): Windows then opened the window
    // minimized, or Windows Terminal (the default terminal) took it over and closed it within seconds. Windows Terminal
    // is started directly, in a window of its own (`-w new`); it is a windowed program, so nothing hidden passes on.
    // Without it (wt.exe not found), a hidden PowerShell starts the visible one with Start-Process, which gives it a
    // console of its own and a normal window; its own failure is its exit code. Windows doesn't let a program in the
    // background take the focus from the window in use (the browser just clicked in), so the window opens visible,
    // in front of all others but that one: the page says where to look (#550 fix, measured).
    const note = 'If it is behind this window, it is on the taskbar.';
    const start = `$ErrorActionPreference = 'Stop'; Start-Process -FilePath powershell.exe -WindowStyle Normal -ArgumentList ${powershell.slice(1).map((a) => `'${a}'`).join(',')}`;
    return [
      { name: 'Windows Terminal', note, program: 'wt.exe', args: ['-w', 'new', 'new-tab', ...powershell], run: { exitCodeCounts: true, windowsHide: false, stillRunningMs: 10_000, env } },
      { name: 'PowerShell', note, program: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded(start)], run: { exitCodeCounts: true, windowsHide: true, stillRunningMs: 10_000, env } },
    ];
  }
  return [];
}

let exercised = false;

/** Opens a terminal running the command; resolves with which it was, for the page. Rejects with why when it couldn't. */
export async function openTerminal(command: string): Promise<{ name: string; note?: string }> {
  const ways = terminalWays(command);
  if (!ways.length) throw new Error('Ledung opens a terminal on macOS and Windows only: copy the command into a terminal');
  for (const [i, way] of ways.entries()) {
    try {
      await runOpener(way.program, way.args, way.run);
    } catch (e) {
      // Not installed: the next way. Anything else is the reason the page shows.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' && i < ways.length - 1) continue;
      throw e;
    }
    if (!exercised) exercisedLine(`EXERCISED #550 ${way.program} opened ${way.name} running the sign-in command`);
    exercised = true;
    return { name: way.name, note: way.note };
  }
  throw new Error('no terminal was found');
}
