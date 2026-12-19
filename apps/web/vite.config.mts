/// <reference types='vitest' />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { nxReadySignal } from '@nx/vite/plugins/nx-ready-signal.plugin';
import { extensionDefines, extensionZip } from './ext-zip.mjs';

const extDir = import.meta.dirname + '/../../dist/apps/extension';
const outDir = import.meta.dirname + '/../../dist/apps/web';

export default defineConfig(({ command }) => ({
  root: import.meta.dirname,
  define: extensionDefines(command, extDir + '/manifest.json'),
  cacheDir: '../../node_modules/.vite/apps/web',
  server: {
    port: 4200,
    host: 'localhost',
    cors: false,
    // No site may frame the app and lend a click inside the frame to the top page. Preview inherits server.headers.
    headers: { 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' },
    proxy: {
      // changeOrigin: the API accepts only Host 127.0.0.1:<its port>.
      '/api': { target: 'http://127.0.0.1:' + (process.env.API_PORT ?? 3333), changeOrigin: true },
    },
  },
  preview: {
    port: 4300,
    host: 'localhost',
  },
  resolve: {
    tsconfigPaths: true,
    alias: { '@': import.meta.dirname + '/src' },
  },
  plugins: [react(), tailwindcss(), nxReadySignal(), extensionZip({ extDir, outDir })],
  // Uncomment this if you are using workers.
  // worker: {
  //  plugins: [],
  // },
  build: {
    outDir,
    emptyOutDir: true,
    reportCompressedSize: true,
    commonjsOptions: {
      transformMixedEsModules: true,
    },
  },
  test: {
    name: 'web',
    watch: false,
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}', 'scripts/**/*.spec.ts'],
    reporters: ['default'],
    coverage: {
      reportsDirectory: '../../coverage/apps/web',
      provider: 'v8' as const,
    },
  },
}));
