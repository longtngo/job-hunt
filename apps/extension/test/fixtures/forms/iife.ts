// A fixture bundled for a page or a content world.
import { join } from 'node:path';
import { build } from 'vite';

const here = import.meta.dirname;

/** One entry, named from test/, as a classic script that leaves `name` on the global object. */
export async function iife(entry: string, name: string): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' },
    resolve: {
      alias: {
        '@jh/shared/form-scan': join(here, '../../../../../libs/shared/src/form-scan.ts'),
        '@jh/shared': join(here, '../../../../../libs/shared/src/index.ts'),
      },
    },
    build: { write: false, minify: false, lib: { entry: join(here, '../..', entry), name, formats: ['iife'] } },
  })) as { output: { code: string }[] }[];
  return out[0].output[0].code;
}
