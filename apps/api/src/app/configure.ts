import { BadRequestException, ForbiddenException, Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { readConfig } from '../config';
import { SHELL, type ShellMode } from '../shell/shell-mode';
import { checkPairing, paired, PairingStore } from './pairing';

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

/**
 * Desktop-shell guard: the shell holds the token, and the Host must be exactly 127.0.0.1 plus the port we listen on.
 * Without the token, only a paired extension gets in, as far as checkPairing allows.
 */
function shellGuard(shell: ShellMode, port: number, pairing: PairingStore): RequestHandler {
  const want = Buffer.from(shell.token);
  return (req, res, next) => {
    const got = req.headers['x-job-hunt-shell'];
    // timingSafeEqual throws on unequal lengths, so compare lengths first.
    if (typeof got === 'string' && Buffer.byteLength(got) === want.length && timingSafeEqual(Buffer.from(got), want)) {
      if (req.headers.host !== `127.0.0.1:${port}`) throw new ForbiddenException('Foreign host');
      return next();
    }
    const v = checkPairing(req, port, pairing);
    if (v === null) throw new ForbiddenException('Missing shell token');
    if ('refuse' in v) refuse(req, `pairing: ${v.refuse}`);
    if ('proof' in v) {
      // The challenge is answered here: it proves the key without ever reaching a route.
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ proof: v.proof }));
      return;
    }
    // A pass is named, never what is left over: any other shape is refused.
    if (!('pass' in v && v.pass === true)) throw new ForbiddenException('Missing shell token');
    paired.add(req);
    pairing.touch();
    next();
  };
}

/** Shared by main.ts and HTTP tests. JSON bodies up to 1 MB: a 50,000-character LinkedIn paste can pass the 100 KB default. */
export function configureApp(app: NestExpressApplication) {
  if (SHELL) app.use(shellGuard(SHELL, readConfig().port, app.get(PairingStore)));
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
  // A whole form can pass 1 MB. This parser takes /api/fill's JSON; the next one skips a body already read.
  app.useBodyParser('json', { limit: '2mb', type: (req: IncomingMessage) => /^\/api\/fill\/?(\?|$)/i.test(req.url ?? '') && /^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '') });
  // The parser's own message quotes the body, which here is the form's answers. Only the parser above can reach this: the next one is after it.
  app.use((err: Error & { type?: string }, _req: IncomingMessage, _res: ServerResponse, next: (e: Error) => void) =>
    next(err.type === 'entity.parse.failed' ? new BadRequestException('The form could not be read.') : err));
  app.useBodyParser('json', { limit: '1mb' });
  app.setGlobalPrefix('api');
}
