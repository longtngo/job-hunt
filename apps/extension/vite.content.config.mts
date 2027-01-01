// IIFE build for the content script: a content script is a classic script and cannot `import`, so the shared
// rule matcher is bundled into one file. Runs second, and must not empty the directory the first build wrote.
// `--mode fill` builds fill.js the same way: the worker injects it on demand, and it is a classic script too.
import { join } from 'node:path';
import { defineConfig } from 'vite';

const here = import.meta.dirname;
const shared = join(here, '../../libs/shared/src/index.ts');
const formScan = join(here, '../../libs/shared/src/form-scan.ts');
const privateAnswers = join(here, '../../libs/shared/src/private-answers.ts');

export default defineConfig(({ mode }) => ({
  root: join(here, 'src'),
  publicDir: false,
  resolve: { alias: { '@jh/shared/form-scan': formScan, '@jh/shared/private-answers': privateAnswers, '@jh/shared': shared } },
  build: {
    outDir: join(here, '../../dist/apps/extension'),
    emptyOutDir: false,
    target: 'es2022',
    // `name` is required by Vite 8 for an iife build even though a content script never sees a global.
    lib: {
      entry: join(here, mode === 'fill' ? 'src/fill/main.ts' : 'src/content.ts'),
      name: mode === 'fill' ? 'jhFillScript' : 'jhContent',
      formats: ['iife'],
      fileName: () => (mode === 'fill' ? 'fill.js' : 'content.js'),
    },
  },
}));