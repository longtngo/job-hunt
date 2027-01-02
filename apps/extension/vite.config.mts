// ES-module build: the service worker and the options page. `@jh/shared` is bundled, not copied (an alias, not
// tsc's path rewrite), because the worker imports isSafeRule/compileRules/makeMatcher.
// root is src/ so options.html lands at the outDir root beside background.js and options.js.
import { join } from 'node:path';
import { defineConfig } from 'vite';

const here = import.meta.dirname;
const shared = join(here, '../../libs/shared/src/index.ts');
const formScan = join(here, '../../libs/shared/src/form-scan.ts');
const privateAnswers = join(here, '../../libs/shared/src/private-answers.ts');

export default defineConfig({
  root: join(here, 'src'),
  publicDir: join(here, 'public'),
  resolve: { alias: { '@jh/shared/form-scan': formScan, '@jh/shared/private-answers': privateAnswers, '@jh/shared': shared } },
  build: {
    outDir: join(here, '../../dist/apps/extension'),
    emptyOutDir: true, // this config runs first; the content config must not empty what it wrote
    target: 'es2022',
    rollupOptions: {
      input: { background: join(here, 'src/background.ts'), options: join(here, 'src/options.html'), ask: join(here, 'src/ask.html'), draft: join(here, 'src/draft.html') },
      output: { entryFileNames: '[name].js', chunkFileNames: '[name].js', assetFileNames: '[name].[ext]' },
    },
  },
});