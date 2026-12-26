// The stand-in for Mistral Vibe (test/fixtures/fake-acp.mjs) installed as Ledung requires the real one to be: in a
// Python environment of its own (issue #844, src/providers/vibe-fixed.ts).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitBashPath } from '../src/runners/shell-run.ts';

const WINDOWS = process.platform === 'win32';
const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-acp.mjs');

/** Puts it in `dir` and returns the path of its `vibe-acp`. */
export function fakeVibe(dir: string): string {
  const program = path.join(dir, WINDOWS ? 'Scripts' : 'bin', WINDOWS ? 'vibe-acp.exe' : 'vibe-acp');
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.writeFileSync(path.join(dir, 'pyvenv.cfg'), '');
  fs.writeFileSync(path.join(path.dirname(program), 'python'), '');
  // Its `import` lines, without the .mjs ending.
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  if (!WINDOWS) {
    fs.copyFileSync(FAKE, program);
    fs.chmodSync(program, 0o755);
    return program;
  }
  // Windows starts no script: a small program that runs it with the same input and output, as the real vibe-acp.exe does
  // with Python.
  const script = path.join(dir, 'fake-acp.mjs');
  fs.copyFileSync(FAKE, script);
  const source = path.join(dir, 'vibe-acp.cs');
  const text = (s: string) => `@"${s}"`;
  fs.writeFileSync(source, `class P { static int Main() { var i = new System.Diagnostics.ProcessStartInfo(${text(process.execPath)}, "\\"" + ${text(script)} + "\\""); i.UseShellExecute = false; using (var p = System.Diagnostics.Process.Start(i)) { p.WaitForExit(); return p.ExitCode; } } }`);
  const r = spawnSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'), ['/nologo', `/out:${program}`, source], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`the stand-in for Vibe was not compiled: ${r.stdout}${r.stderr}`);
  return program;
}

/**
 * On Windows, the part of this computer's Git for Windows that the tests' commands use, put in `dir`: a session copies the
 * whole of the one it finds, and all of it is hundreds of megabytes. Returns its bash.exe.
 */
export function smallGit(dir: string): string {
  const bash = gitBashPath();
  const root = bash && [path.dirname(path.dirname(bash)), path.dirname(path.dirname(path.dirname(bash)))].find((d) => fs.existsSync(path.join(d, 'usr', 'bin', 'msys-2.0.dll')));
  if (!root) throw new Error('these tests need Git for Windows');
  const native = ['mingw64', 'ucrt64', 'clangarm64'].find((d) => fs.existsSync(path.join(root, d, 'bin', 'git.exe')))!;
  const copy = (from: string, which: (f: string) => boolean) => {
    fs.mkdirSync(path.join(dir, from), { recursive: true });
    for (const f of fs.readdirSync(path.join(root, from))) if (which(f)) fs.copyFileSync(path.join(root, from, f), path.join(dir, from, f));
  };
  copy('cmd', (f) => f === 'git.exe');
  copy('bin', (f) => /\.exe$/.test(f));
  copy('usr/bin', (f) => /^msys-.*\.dll$/.test(f) || /^(bash|sh|cat|touch|mkdir|mv|rm|ls|sleep|echo|env)\.exe$/.test(f));
  copy(`${native}/bin`, (f) => f === 'git.exe' || /^(lib|z).*\.dll$/.test(f));
  copy('etc', (f) => /^(gitconfig|nsswitch\.conf|fstab|msystem)$/.test(f));
  return path.join(dir, 'bin', 'bash.exe');
}
