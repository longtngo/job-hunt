// IIFE build for the content script: a content script is a classic script and cannot `import`, so the shared
// rule matcher is bundled into one file. Runs second, and must not empty the directory the first build wrote.
import { join } from 'node:path';
import { defineConfig } from 'vite';

const here = import.meta.dirname;
const shared = join(here, '../../libs/shared/src/index.ts');

export default defineConfig({
  root: join(here, 'src'),
  publicDir: false,
  resolve: { alias: { '@jh/shared': shared } },
  build: {
    outDir: join(here, '../../dist/apps/extension'),
    emptyOutDir: false,
    target: 'es2022',
    // `name` is required by Vite 8 for an iife build even though a content script never sees a global.
    lib: { entry: join(here, 'src/content.ts'), name: 'jhContent', formats: ['iife'], fileName: () => 'content.js' },
  },
});