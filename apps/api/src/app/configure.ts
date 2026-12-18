import { ForbiddenException, Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { readConfig } from '../config';
import { SHELL, type ShellMode } from '../shell/shell-mode';

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const guardLog = new Logger('RequestGuard');

/** Refuses with a logged reason: the user reads the API log to see an extension send and why one was refused. */
function refuse(req: IncomingMessage, reason: string): never {
  guardLog.warn({ event: 'request-refused', reason, method: req.method, path: req.url, origin: req.headers.origin });
  throw new ForbiddenException(reason);
}

/**
 * Local-only API guard: refuses DNS-rebinding (Host must be the loopback name plus our own port), cross-site browser requests
 * (Sec-Fetch-Site other than same-origin/none), and any write without the custom `x-job-hunt: 1` header (a cross-site form or
 * multipart POST cannot set it, and setting it forces a CORS preflight we never answer).
 */
export function requestGuard(req: IncomingMessage, _res: ServerResponse, next: () => void) {
  const port = req.socket.localPort;
  const site = req.headers['sec-fetch-site'];
  if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) refuse(req, 'Foreign host');
  if (site !== undefined && site !== 'same-origin' && site !== 'none') refuse(req, 'Cross-site request');
  if (!SAFE_METHODS.includes(req.method ?? '') && req.headers['x-job-hunt'] !== '1') refuse(req, 'Missing x-job-hunt header');
  next();
}

type RequestHandler = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

/** Desktop-shell guard: only the shell holds the token, and the Host must be exactly 127.0.0.1 plus the port we listen on. */
function shellGuard(shell: ShellMode, port: number): RequestHandler {
  const want = Buffer.from(shell.token);
  return (req, _res, next) => {
    const got = req.headers['x-job-hunt-shell'];
    // timingSafeEqual throws on unequal lengths, so compare lengths first.
    if (typeof got !== 'string' || Buffer.byteLength(got) !== want.length || !timingSafeEqual(Buffer.from(got), want)) throw new ForbiddenException('Missing shell token');
    if (req.headers.host !== `127.0.0.1:${port}`) throw new ForbiddenException('Foreign host');
    next();
  };
}

/** Shared by main.ts and HTTP tests. JSON bodies up to 1 MB: a 50,000-character LinkedIn paste can pass the 100 KB default. */
export function configureApp(app: NestExpressApplication) {
  if (SHELL) app.use(shellGuard(SHELL, readConfig().port));
  app.use(requestGuard);
  if (SHELL?.webDir) {
    const webDir = resolve(SHELL.webDir);
    app.useStaticAssets(webDir);
    // Single-page-app fallback: any other non-API GET gets index.html; /api/* stays with Nest (JSON 404).
    app.use((req: IncomingMessage & { path?: string }, res: ServerResponse & { sendFile(p: string): void }, next: () => void) => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      if (req.method !== 'GET' || path === '/api' || path.startsWith('/api/')) return next();
      res.sendFile(resolve(webDir, 'index.html'));
    });
  }
  app.useBodyParser('json', { limit: '1mb' });
  app.setGlobalPrefix('api');
}
