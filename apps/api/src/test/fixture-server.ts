import { createHash } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

export type Route = {
  status?: number;
  html?: string;
  location?: string;
  hang?: boolean;
  headers?: Record<string, string>;
  delayMs?: number;
  /** Default `text/html; charset=utf-8`. */
  contentType?: string;
  /** Raw body, sent instead of `html`. */
  body?: string;
};
export type FixtureRequest = { method: string; url: string; body: string; headers: IncomingHttpHeaders };

/**
 * Local HTTP fixture on port 0. Routes match the raw request path (query included), then the pathname alone; an
 * `onRequest` hook sees every request (body read) and its route, when it returns one, wins. WebSocket upgrades are
 * accepted and their data frames counted.
 */
export async function startFixtureServer(
  routes: Record<string, Route>,
  o: { host?: '127.0.0.1' | '127.0.0.2'; onRequest?: (q: FixtureRequest) => Route | undefined | Promise<Route | undefined> } = {},
) {
  const host = o.host ?? '127.0.0.1';
  const open = new Set<ServerResponse>();
  /** Every request path, in order. */
  const hits: string[] = [];
  /** The User-Agent header of every request, in order. */
  const agents: string[] = [];
  const upgraded = new Set<Socket>();
  let frames = 0;
  const server = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const url = req.url ?? '';
      hits.push(url);
      agents.push(req.headers['user-agent'] ?? '');
      const q = { method: req.method ?? '', url, body: Buffer.concat(chunks).toString(), headers: req.headers };
      const r = (await o.onRequest?.(q)) ?? routes[url] ?? routes[new URL(url, 'http://x').pathname];
      if (!r) return void res.writeHead(500).end('no fixture route');
      if (r.hang) return void open.add(res); // never answers; closed with the server
      if (r.delayMs) await new Promise((ok) => setTimeout(ok, r.delayMs));
      if (r.location) return void res.writeHead(r.status ?? 302, { ...r.headers, location: r.location }).end();
      res.writeHead(r.status ?? 200, { 'content-type': r.contentType ?? 'text/html; charset=utf-8', ...r.headers }).end(r.body ?? r.html ?? '');
    })().catch(() => res.destroy());
  });
  server.on('upgrade', (req, socket: Socket) => {
    upgraded.add(socket);
    const accept = createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let buf = Buffer.alloc(0);
    socket.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      // RFC 6455 framing: 7-bit length, or 126 + 16-bit, or 127 + 64-bit; client frames carry a 4-byte mask.
      for (;;) {
        if (buf.length < 2) return;
        const len7 = buf[1] & 0x7f;
        const head = 2 + (len7 === 126 ? 2 : len7 === 127 ? 8 : 0) + (buf[1] & 0x80 ? 4 : 0);
        if (buf.length < head) return;
        const len = len7 === 126 ? buf.readUInt16BE(2) : len7 === 127 ? Number(buf.readBigUInt64BE(2)) : len7;
        if (buf.length < head + len) return;
        const opcode = buf[0] & 0x0f;
        if (opcode === 1 || opcode === 2) frames++;
        buf = buf.subarray(head + len);
      }
    });
    socket.on('error', () => undefined);
  });
  await new Promise<void>((ok) => server.listen(0, host, ok));
  const { port } = server.address() as AddressInfo;
  return {
    hits,
    agents,
    port,
    origin: `http://${host}:${port}`,
    url: (path: string) => `http://${host}:${port}${path}`,
    /** WebSocket text and binary frames received so far. */
    wsFrames: () => frames,
    close: () =>
      new Promise<void>((ok) => {
        for (const res of open) res.destroy();
        for (const s of upgraded) s.destroy();
        server.closeAllConnections();
        server.close(() => ok());
      }),
  };
}

/** Resolves once every server is listening (each was started with listen(0)). */
export const listening = (servers: Server[]) =>
  Promise.all(servers.map((s) => (s.listening ? undefined : new Promise<void>((ok, fail) => s.once('listening', ok).once('error', fail)))));

/** The port the OS gave a listening server. */
export const port = (s: Server) => (s.address() as AddressInfo).port;
