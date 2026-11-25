import { ForbiddenException } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { IncomingMessage, ServerResponse } from 'node:http';

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];

/**
 * Local-only API guard: refuses DNS-rebinding (Host must be the loopback name plus our own port), cross-site browser requests
 * (Sec-Fetch-Site other than same-origin/none), and any write without the custom `x-job-hunt: 1` header (a cross-site form or
 * multipart POST cannot set it, and setting it forces a CORS preflight we never answer).
 */
export function requestGuard(req: IncomingMessage, _res: ServerResponse, next: () => void) {
  const port = req.socket.localPort;
  const site = req.headers['sec-fetch-site'];
  if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) throw new ForbiddenException('Foreign host');
  if (site !== undefined && site !== 'same-origin' && site !== 'none') throw new ForbiddenException('Cross-site request');
  if (!SAFE_METHODS.includes(req.method ?? '') && req.headers['x-job-hunt'] !== '1') throw new ForbiddenException('Missing x-job-hunt header');
  next();
}

/** Shared by main.ts and HTTP tests. JSON bodies up to 1 MB: a 50,000-character LinkedIn paste can pass the 100 KB default. */
export function configureApp(app: NestExpressApplication) {
  app.use(requestGuard);
  app.useBodyParser('json', { limit: '1mb' });
  app.setGlobalPrefix('api');
}
