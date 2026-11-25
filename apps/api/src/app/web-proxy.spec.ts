// The web dev server's /api proxy, started from the real apps/web/vite.config.mts in front of the real request guard
// (I10): the web app's own calls pass only because the proxy rewrites Host, and Vite must not approve a cross-origin
// preflight itself (the custom header's preflight is what keeps a foreign page out).
import { ForbiddenException } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as http, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requestGuard } from './configure';

describe('the web /api dev proxy in front of the request guard', { timeout: 30_000 }, () => {
  let api: Server;
  let vite: ViteDevServer;
  let base: string;
  const savedPort = process.env.API_PORT;
  // Vite's own cache for this server only: nothing is written under the repo's node_modules/.vite.
  const cacheDir = mkdtempSync(join(tmpdir(), 'jh-web-proxy-vite-'));
  beforeAll(async () => {
    api = http((req, res) => {
      try {
        requestGuard(req, res, () => res.end('ok'));
      } catch (e) {
        res.statusCode = e instanceof ForbiddenException ? 403 : 500;
        res.end();
      }
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    process.env.API_PORT = String((api.address() as AddressInfo).port);
    vite = await createServer({
      configFile: join(import.meta.dirname, '../../../web/vite.config.mts'),
      server: { port: 0, host: '127.0.0.1', hmr: false, watch: null },
      logLevel: 'silent',
      cacheDir,
    });
    await vite.listen();
    base = `http://127.0.0.1:${(vite.httpServer?.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await vite?.close();
    api?.close();
    rmSync(cacheDir, { recursive: true, force: true });
    if (savedPort === undefined) delete process.env.API_PORT;
    else process.env.API_PORT = savedPort;
  });

  it("the app's own POST (with x-job-hunt) passes the guard through the proxy", async () => {
    const r = await fetch(`${base}/api/x`, { method: 'POST', headers: { 'x-job-hunt': '1' } });
    expect(r.status).toBe(200);
  });

  // Vite's default CORS approves any localhost origin: another local app on another port could then send the header.
  it.each(['http://evil.test', 'http://localhost:3999', 'http://127.0.0.1:3999'])('a cross-origin preflight from %s gets no CORS approval from Vite', async (origin) => {
    const r = await fetch(`${base}/api/x`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-job-hunt' } });
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
  });
});
