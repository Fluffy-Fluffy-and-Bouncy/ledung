import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/**
 * The files pdf.js asks for by name while it reads a PDF (issue #913), each only when a PDF needs it: the maps for Asian
 * character codes, the standard fonts a PDF may leave out, and its picture decoders in JavaScript (the page's content
 * security policy allows no WebAssembly). With the licences they come under.
 */
const PDFJS_FILES: Record<string, RegExp> = { cmaps: /\.bcmap$|^LICENSE/, standard_fonts: /\.(pfb|ttf)$|^LICENSE/, wasm: /_nowasm_fallback\.js$|^LICENSE_(PDFJS_)?(JBIG2|OPENJPEG)$/ };

function pdfjsFiles(): Plugin {
  const from = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  return {
    name: 'ledung-pdfjs-files',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'pdfjs/LICENSE', source: fs.readFileSync(path.join(from, 'LICENSE')) });
      for (const [folder, wanted] of Object.entries(PDFJS_FILES)) {
        for (const name of fs.readdirSync(path.join(from, folder)).filter((n) => wanted.test(n))) {
          this.emitFile({ type: 'asset', fileName: `pdfjs/${folder}/${name}`, source: fs.readFileSync(path.join(from, folder, name)) });
        }
      }
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react(), pdfjsFiles()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  // pdf.js's worker is a module.
  worker: { format: 'es' },
});
