// The stand-in for Mistral Vibe (test/fixtures/fake-acp.mjs) installed as Ledung requires the real one to be: in a
// Python environment of its own (issue #844, src/providers/vibe-fixed.ts).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Puts it in `dir` and returns the path of its `vibe-acp`. */
export function fakeVibe(dir: string): string {
  const program = path.join(dir, 'bin', 'vibe-acp');
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.writeFileSync(path.join(dir, 'pyvenv.cfg'), '');
  fs.writeFileSync(path.join(dir, 'bin', 'python'), '');
  fs.copyFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-acp.mjs'), program);
  fs.chmodSync(program, 0o755);
  // Its `import` lines, without the .mjs ending.
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  return program;
}
