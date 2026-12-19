// Codex sessions on Windows (issue #626). The Windows evidence run on PR #622 (tubal-cain, 2026-12-13) found four
// gaps; each is proven here without Windows, from the evidence's own text: the npm shim (`codex.cmd`), which Node
// can't spawn without a shell; the profile's root `/`, which Codex refuses there; the elevated Windows sandbox a
// read-denying profile needs; and the PowerShell wrapper (its gate tests are in codex-gate.test.ts).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codexShimTarget, ELEVATED_SANDBOX_MISSING, findCodex, profileArgs, runCodexJob, runCodexJudge, savedWindowsSandbox, windowsSandboxArgs } from '../src/runners/codex-job.ts';
import { commandFor } from '../src/runners/claude-program.ts';
import { codexUserConfig, sessionConfig, sessionFilesystem, sessionProfileArgs, SESSION_PROFILE, windowsSandboxOnly } from '../src/providers/codex-profile.ts';
import { codexShellCommand as unwrapOn, codexVersion, codexVersionProblem, powerShellCommand as powerShellOn, readCodexVersion } from '../src/providers/codex.ts';
import { removeTemp } from './temp.ts';

// Codex's commands as they are read on Windows, whatever system runs the tests (the PowerShell form only there, #633).
const codexShellCommand = (command: string) => unwrapOn(command, 'win32');
const powerShellCommand = (command: string) => powerShellOn(command, 'win32');

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-codex.mjs');
const temps: string[] = [];
after(() => temps.forEach(removeTemp));
function scratch(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledung-codex-windows-'));
  temps.push(dir);
  return dir;
}
function write(file: string, text = ''): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

/** npm's cmd-shim for `npm install -g @openai/codex` (npm 10), as it lands in %APPDATA%\npm\codex.cmd. */
const NPM_SHIM = [
  '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
  'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
].join('\r\n');

/** A codex.js that answers `--version` as Codex 0.175.0 does ("codex-cli 0.175.0"). */
const CODEX_JS = "process.stdout.write(process.argv[2] === '--version' ? 'codex-cli 0.175.0\\n' : '');\n";

test("Codex installed by npm on Windows: the codex.cmd shim, configured or on the PATH, runs as Node with the codex.js it names, never spawned itself (#626 evidence 1)", async () => {
  const npm = scratch();
  const shim = write(path.join(npm, 'codex.cmd'), NPM_SHIM);
  const js = write(path.join(npm, 'node_modules', '@openai', 'codex', 'bin', 'codex.js'), CODEX_JS);
  // Configured as the evidence run had it ("codex": {"program": "...\\codex.cmd"}): spawned as is, that was EINVAL.
  assert.equal(findCodex(shim, {}, 'win32'), js);
  assert.equal(findCodex(shim, {}, 'darwin'), js, 'a .cmd is a shim whatever the system');
  // On the PATH, with no codex.exe there.
  assert.equal(findCodex(undefined, { Path: npm }, 'win32'), js);
  // What Ledung starts: Node with the script, not the .cmd.
  const run = commandFor(findCodex(shim, {}, 'win32')!);
  assert.deepEqual(run, { command: process.execPath, args: [js] });
  // And it runs: the version check reads 0.175.0 through it, so the pin accepts it.
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  const version = codexVersion(await readCodexVersion(findCodex(shim, {}, 'win32')!, env));
  assert.equal(version, '0.175.0');
  assert.equal(codexVersionProblem(version), null);
  // A real program configured is still taken as it is.
  const exe = write(path.join(npm, 'codex.exe'));
  assert.equal(findCodex(exe, {}, 'win32'), exe);
});

test('a shim is followed only to a codex.js that is there: where the shim names it, else npm\'s usual place; none, no program (#626)', () => {
  const dir = scratch();
  // A shim naming its script elsewhere (an older shim's %~dp0\, a package kept beside the folder).
  const elsewhere = write(path.join(dir, 'pkgs', 'codex', 'bin', 'codex.js'), CODEX_JS);
  const shim = write(path.join(dir, 'bin', 'codex.cmd'), '@"%~dp0\\..\\pkgs\\codex\\bin\\codex.js" %*\r\n');
  assert.equal(codexShimTarget(shim), elsewhere);
  // A shim whose codex.js is missing: nothing runs, so Ledung says Codex was not found, never spawns the .cmd.
  const lone = write(path.join(scratch(), 'codex.cmd'), NPM_SHIM);
  assert.equal(codexShimTarget(lone), null);
  assert.equal(findCodex(lone, {}, 'win32'), null);
  // A shim naming some other script is not followed to it.
  const other = scratch();
  write(path.join(other, 'evil.js'), CODEX_JS);
  assert.equal(codexShimTarget(write(path.join(other, 'codex.cmd'), '@"%~dp0\\evil.js" %*\r\n')), null);
});

test("the profile's root on Windows is Codex's `:root`, which it takes, not `/`, which it refuses; macOS keeps `/` (#626 evidence 2)", () => {
  // Codex on Windows: "filesystem path `/` must be absolute, use `~/...`, or start with `:`"; `:root` passed it there.
  const denied = ['C:\\Users\\me\\AppData\\Roaming\\Ledung'];
  assert.deepEqual(sessionFilesystem(denied, 'win32'), { ':root': 'read', 'C:\\Users\\me\\AppData\\Roaming\\Ledung': 'deny' });
  assert.deepEqual(sessionFilesystem(denied, 'darwin'), { '/': 'read', 'C:\\Users\\me\\AppData\\Roaming\\Ledung': 'deny' });
  assert.ok(!Object.keys(sessionFilesystem(denied, 'win32')).includes('/'));
  // The same root in the session's -c form and in a Codex job's.
  assert.equal(sessionProfileArgs(denied, 'win32')[1], `permissions.${SESSION_PROFILE}.filesystem={":root"="read","C:\\\\Users\\\\me\\\\AppData\\\\Roaming\\\\Ledung"="deny"}`);
  assert.equal(profileArgs(denied, 'win32')[1], 'permissions.ledung_job.filesystem={":root"="read","C:\\\\Users\\\\me\\\\AppData\\\\Roaming\\\\Ledung"="deny"}');
  assert.equal(profileArgs(denied, 'darwin')[1], 'permissions.ledung_job.filesystem={"/"="read","C:\\\\Users\\\\me\\\\AppData\\\\Roaming\\\\Ledung"="deny"}');
});

test("Ledung never asks for Codex's elevated Windows sandbox on its own; a job carries only the mode Codex saved (#626, Windows evidence on PR #630)", () => {
  // Asked for `elevated` with it not set up, Codex 0.175.0 opened a UAC prompt and waited: a session's thread and its
  // sandbox check name no Windows sandbox mode, so Codex uses the one it saved, or fails with words.
  assert.equal((sessionConfig(['C:\\d'], 'win32') as Record<string, unknown>).windows, undefined);
  assert.ok(!sessionProfileArgs(['C:\\d'], 'win32').some((a) => a.includes('windows.')));
  assert.ok(!profileArgs(['C:\\d'], 'win32').some((a) => a.includes('windows.')), 'nor a job with none saved');
  // A job (--ignore-user-config) gets the mode Codex saved after the person set it up; only on Windows.
  assert.deepEqual(profileArgs(['C:\\d'], 'win32', 'elevated').slice(-2), ['-c', 'windows.sandbox="elevated"']);
  assert.ok(!profileArgs(['/d'], 'darwin', 'elevated').some((a) => a.includes('windows.')));
  assert.deepEqual(windowsSandboxArgs('win32', null), []);
});

test("a Codex job and the judge pass the Windows sandbox mode Codex saved on to `codex exec`, on Windows only (#626, test review of PR #630)", async () => {
  const dir = scratch();
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  // The sign-in folder where Codex saved the mode after the person set its sandbox up.
  const home = path.join(dir, 'codex-home');
  write(path.join(home, 'config.toml'), '[windows]\nsandbox = "elevated"\n');
  const empty = path.join(dir, 'codex-home-empty');
  fs.mkdirSync(empty);
  const execOf = async (codexHome: string, log: string, judge: boolean) => {
    const baseEnv = { PATH: process.env.PATH, FAKE_CODEX_LOG: log, FAKE_CODEX_MODE: 'ok' };
    if (judge) await runCodexJudge({ program: FAKE, home: codexHome, cwd: dir, denied: [dataDir], prompt: 'p', schema: { type: 'object' }, baseEnv });
    else await runCodexJob({ settings: { enabled: true, program: FAKE, home: codexHome, timeoutMinutes: 1 }, cwd: dir, prompt: 'p', denied: [dataDir], dataDir, baseEnv });
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[] });
    const exec = calls.find((c) => c.args[0] === 'exec');
    assert.ok(exec, 'codex exec ran');
    return exec.args;
  };
  for (const judge of [false, true]) {
    const what = judge ? 'the judge' : 'a job';
    const saved = await execOf(home, path.join(dir, `saved-${judge}.jsonl`), judge);
    const none = await execOf(empty, path.join(dir, `none-${judge}.jsonl`), judge);
    // Never asked for when Codex saved none: that would open its administrator prompt (Windows evidence on PR #630).
    assert.ok(!none.some((a) => a.includes('windows.sandbox')), `${what}: no mode when none is saved`);
    if (process.platform === 'win32') {
      // Windows (CI runs it on every PR update): the saved mode, which --ignore-user-config would otherwise drop.
      assert.ok(saved.includes('--ignore-user-config'), `${what}: the person's config is skipped`);
      const at = saved.indexOf('windows.sandbox="elevated"');
      assert.ok(at > 0 && saved[at - 1] === '-c', `${what}: the saved mode reaches codex exec`);
    } else {
      assert.ok(!saved.some((a) => a.includes('windows.sandbox')), `${what}: no Windows mode elsewhere`);
      // And the Windows branch here too: the same call with Node told it runs on Windows, for its length only.
      const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
      Object.defineProperty(process, 'platform', { ...real, value: 'win32' });
      let asWindows: string[];
      try {
        asWindows = await execOf(home, path.join(dir, `win-${judge}.jsonl`), judge);
      } finally {
        Object.defineProperty(process, 'platform', real);
      }
      assert.equal(process.platform, real.value, 'platform restored');
      const at = asWindows.indexOf('windows.sandbox="elevated"');
      assert.ok(at > 0 && asWindows[at - 1] === '-c', `${what}: the saved mode reaches codex exec on Windows`);
    }
  }
});

test("the Windows sandbox mode Codex saved is read from its sign-in folder's config.toml; none when it saved none (#626)", () => {
  const home = scratch();
  assert.equal(savedWindowsSandbox(home), null, 'no config.toml');
  for (const [text, mode] of [
    ['[windows]\nsandbox = "elevated"\n', 'elevated'],
    ['model = "x"\n\n[windows]\r\nsandbox_private_desktop = true\r\nsandbox = "unelevated" # saved\r\n', 'unelevated'],
    ['windows.sandbox = "elevated"\n', 'elevated'],
    ['[windows]\nsandbox_private_desktop = true\n', null],
    ['[other]\nsandbox = "elevated"\n', null],
    ['sandbox = "elevated"\n', null],
    ['[windows]\nsandbox = "elev ated"\n', null],
  ] as const) {
    write(path.join(home, 'config.toml'), text);
    assert.equal(savedWindowsSandbox(home), mode, JSON.stringify(text));
  }
});

test("a Codex job where the elevated Windows sandbox isn't set up says so, with the step that sets it up, not a failed check (#626 evidence 3)", async () => {
  const dir = scratch();
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  const log = path.join(dir, 'log');
  const job = (mode: string) => runCodexJob({
    settings: { enabled: true, program: FAKE, home: 'C:\\Users\\me\\codex-ledung', timeoutMinutes: 1 }, cwd: dir, prompt: 'p', denied: [dataDir], dataDir,
    baseEnv: { PATH: process.env.PATH, FAKE_CODEX_LOG: log, FAKE_CODEX_MODE: mode },
  });
  await assert.rejects(job('unelevated'), (e: Error) => {
    assert.match(e.message, /needs its elevated Windows sandbox/);
    // Changed by issue #754: written for PowerShell, codex.cmd and its way of setting CODEX_HOME.
    assert.match(e.message, /Set it up once: in PowerShell, run `\$env:CODEX_HOME = "C:\\Users\\me\\codex-ledung"`, then `codex\.cmd`/);
    assert.match(e.message, /administrator prompt/);
    assert.match(e.message, /Nothing was run\./);
    assert.doesNotMatch(e.message, /did not keep/);
    return true;
  });
  // The positive branch: a sandbox that failed for another reason is still the failed check.
  await assert.rejects(job('broken'), /did not keep Ledung's data folder unread/);
  // What the Windows run printed is what is matched.
  assert.ok(ELEVATED_SANDBOX_MISSING.test('windows sandbox failed: Restricted read-only access requires the elevated Windows sandbox backend'));
  assert.ok(!ELEVATED_SANDBOX_MISSING.test("error: unexpected argument '-P' found"));
});

test("a config.toml with only the Windows sandbox's mode, as its setup saves it, is not the person's own setup; anything more still is (#626, #603)", () => {
  const home = scratch();
  const config = path.join(home, 'config.toml');
  for (const ok of ['[windows]\nsandbox = "elevated"\n', '# saved by Codex\r\n[windows]\r\nsandbox = "elevated"\r\nsandbox_private_desktop = true\r\n', 'windows.sandbox = "elevated"\n']) {
    write(config, ok);
    assert.equal(windowsSandboxOnly(config), true, JSON.stringify(ok));
    assert.deepEqual(codexUserConfig(home), [], JSON.stringify(ok));
  }
  for (const own of [
    '[windows]\nsandbox = "elevated"\n[mcp_servers.x]\ncommand = "x"\n',
    'approvals_reviewer = "auto_review"\n[windows]\nsandbox = "elevated"\n',
    '[windows]\nsandbox = "elevated"\nother = 1\n',
    '[windows.extra]\nsandbox = "elevated"\n',
    'windows = { sandbox = "elevated", x = 1 }\n',
  ]) {
    write(config, own);
    assert.equal(windowsSandboxOnly(config), false, JSON.stringify(own));
    assert.deepEqual(codexUserConfig(home), [config], JSON.stringify(own));
  }
  // Hooks and rules are refused beside it, as before.
  write(config, '[windows]\nsandbox = "elevated"\n');
  write(path.join(home, 'hooks.json'), '{}');
  assert.deepEqual(codexUserConfig(home), [path.join(home, 'hooks.json')]);
});

test("Codex's PowerShell wrapper on Windows is read as the command it runs; any other form is judged as sent (#626 gap 4)", () => {
  const PS = String.raw`C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe`;
  const PWSH = String.raw`C:\Program Files\PowerShell\7\pwsh.exe`;
  // As Codex joins its argv: POSIX-quoted words, the program's path single-quoted (it has backslashes).
  assert.equal(codexShellCommand(`'${PS}' -NoProfile -Command 'gh pr merge 12 -R o/r'`), 'gh pr merge 12 -R o/r');
  assert.equal(codexShellCommand(`'${PWSH}' -Command 'git status'`), 'git status', 'PowerShell 7, a login shell (no -NoProfile)');
  assert.equal(codexShellCommand(`'${PS}' -NoLogo -NoProfile -NonInteractive -c 'ls'`), 'ls');
  // PowerShell's own syntax is not unwrapped (self-check finding 1): read as a POSIX command it would be something else,
  // so `git log (Remove-Item …)` would pass a `git log` prefix grant while PowerShell runs Remove-Item.
  for (const script of ['git log (Remove-Item -Recurse -Force C:\\x)', 'echo $env:X', 'git status; rm x', 'iex @a', 'ls {x}', 'git log a,b', 'echo `n', 'ls # c', 'ls > x', 'gh pr merge 12 -b x\u00a0--admin', 'gh pr merge 12 -b x\v--admin', 'gh pr merge 12 -t --% -b x', 'echo %PATH%', 'gh pr merge 12 -b "x --admin -t y"', 'gh pr merge 12 -t a\\ -b c']) {
    assert.equal(powerShellCommand(`'${PS}' -NoProfile -Command '${script}'`), null, script);
  }
  assert.equal(powerShellCommand(`'${PS}' -NoProfile -Command 'git log --oneline -3'`), 'git log --oneline -3', 'the plain form of the same is');
  // Quotes reach a native program through Windows PowerShell 5.1's own command line (self-check round 3): an inner `"`
  // unescaped, an empty argument dropped. So no quote inside is unwrapped, as Codex's join writes them.
  assert.equal(powerShellCommand(`'${PS}' -NoProfile -Command 'Get-Content '"'"'a.txt'"'"''`), null, 'a single quote inside');
  assert.equal(powerShellCommand(`'${PS}' -NoProfile -Command 'gh pr merge 12 -b '"'"''"'"' -t --admin'`), null, 'an empty argument');
  assert.equal(powerShellCommand(`'${PS}' -NoProfile -Command 'gh pr merge 12 -b x -t y'`), 'gh pr merge 12 -b x -t y', 'the same without quotes is');
  // Not the wrapper's form: judged as sent.
  assert.equal(powerShellCommand(String.raw`'C:\Users\me\project\cmd.exe' -NoProfile -Command 'ls'`), null, 'not a PowerShell');
  assert.equal(powerShellCommand(String.raw`'C:\Users\me\pwsh.exe.bat' -Command 'ls'`), null, 'nor a file named after one');
  assert.equal(powerShellCommand(`'${PS}' -NoProfile -Command 'a' 'b'`), null, 'two words');
  assert.equal(powerShellCommand(`'${PS}' -NoProfile -Command 'ls' && curl x.example`), null, 'a second command after the wrapper');
  assert.equal(powerShellCommand(`'${PS}' -NoProfile -File 'x.ps1'`), null, 'a script file is not a command');
  assert.equal(powerShellCommand(`'${PS}' -NoProfile -EncodedCommand 'ZQBjAGgAbwA='`), null, 'nor an encoded one');
  assert.equal(powerShellCommand(`'${PS}' -ExecutionPolicy Bypass -Command 'ls'`), null, 'another switch');
  assert.equal(powerShellCommand(`'${PS}' -NoProfile -Command ''`), null, 'nothing to run');
  assert.equal(powerShellCommand(`'${PS}' -NoProfile -Command "$(curl x.example)"`), null, 'expanded by a POSIX reading');
  // The POSIX forms read as before.
  assert.equal(codexShellCommand("/bin/zsh -lc 'touch made.txt'"), 'touch made.txt');
  assert.equal(codexShellCommand("/bin/zsh -lc 'a' 'b'"), null);
});

test("Codex's PowerShell wrapper is unwrapped with the program double-quoted, whatever PowerShell it names (#633)", () => {
  // The exact form the #626 play check saw on tubal-cain (issuecomment-7676733747): the Store's pwsh.exe alias, its path
  // double-quoted with each backslash doubled, as POSIX shells read `\\` inside double quotes.
  const STORE = String.raw`"C:\\Users\\martin\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe" -Command 'mkdir gatedir'`;
  assert.equal(codexShellCommand(STORE), 'mkdir gatedir', "the play check's form");
  assert.equal(codexShellCommand(String.raw`"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command 'mkdir gatedir'`), 'mkdir gatedir', 'a space in the double-quoted path');
  assert.equal(powerShellCommand(String.raw`'C:\Program Files\PowerShell\7\pwsh.exe' -Command 'mkdir gatedir'`), 'mkdir gatedir', 'the single-quoted form, as before');
  // Whatever PowerShell it names (Martin, 2026-12-13 18:25, Ledung question #2477, "a"): what Codex runs is System32's
  // Windows PowerShell, so where the named one lives changes nothing the gate judges.
  for (const program of [
    String.raw`'C:\Users\me\AppData\Local\Microsoft\WindowsApps\pwsh.exe'`,
    String.raw`'D:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'`,
    String.raw`'C:\Users\me\project\PowerShell.EXE'`,
    'powershell.exe',
    'pwsh',
  ]) {
    assert.equal(powerShellCommand(`${program} -NoProfile -Command 'git status'`), 'git status', program);
  }
  // Inside double quotes only what POSIX expands stays refused, and an escaped character is read as itself.
  assert.equal(powerShellCommand(String.raw`"C:\\Users\\$USER\\pwsh.exe" -Command 'ls'`), null, 'an expansion in the path');
  assert.equal(powerShellCommand('"C:\\\\x\\\\pwsh.exe" -Command "$(curl x.example)"'), null, 'a command substitution');
  assert.equal(powerShellCommand(String.raw`"C:\\x\\pwsh.exe" -Command "git status"`), 'git status', 'the inner command double-quoted');
  assert.equal(powerShellCommand(String.raw`"C:\\x\\pwsh.exe" -Command "echo \"x\""`), null, "PowerShell's own quoting stays judged as sent");
  assert.equal(codexShellCommand(String.raw`/bin/zsh -lc "echo \"hi\""`), 'echo "hi"', 'a POSIX wrapper reads the same escapes');
  // Only on Windows (self-check finding 1): elsewhere the program named is what runs, and a `pwsh` may be the session's
  // own script, so the wrapper is judged as sent there.
  for (const platform of ['darwin', 'linux'] as const) {
    assert.equal(powerShellOn(STORE, platform), null, platform);
    assert.equal(unwrapOn(`/Users/me/project/pwsh -Command 'git log'`, platform), null, platform);
    assert.equal(unwrapOn("/bin/zsh -lc 'git log'", platform), 'git log', `${platform}: its POSIX wrapper still is`);
  }
  assert.equal(powerShellOn(STORE, 'win32'), 'mkdir gatedir', 'the same on Windows is');
});
