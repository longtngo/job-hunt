// The real react-select boxes of rs-real-page.ts, as script tags for a fixture page.
import { join } from 'node:path';
import { build } from 'vite';
import type { RealBox } from './rs-real-page';

export const RS_ROOT = '<div id="rs"></div>';

let bundled: Promise<string> | undefined;

/** rs-real-page.ts as a classic script that leaves `RS` on the global object; built once per process. */
export function rsRealScript(): Promise<string> {
  return (bundled ??= build({
    configFile: false,
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      write: false,
      minify: false,
      lib: {
        entry: join(__dirname, 'rs-real-page.ts'),
        name: 'RS',
        formats: ['iife'],
      },
    },
  }).then(
    (out) => (out as { output: { code: string }[] }[])[0].output[0].code,
  ));
}

export function rsReal(bundle: string, boxes: RealBox[]): string {
  return (
    `<script>${bundle.replace(/<\/script/g, '<\\/script')}</script>` +
    `<script>RS.mountBoxes(document.getElementById('rs'), ${JSON.stringify(boxes).replace(/</g, '\\u003c')})</script>`
  );
}
