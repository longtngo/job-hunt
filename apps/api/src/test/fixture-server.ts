import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Route = { status?: number; html?: string; location?: string; hang?: boolean };

/** Local HTTP fixture on port 0. Routes match the raw request path (query included). */
export async function startFixtureServer(routes: Record<string, Route>) {
  const open = new Set<ServerResponse>();
  /** Every request path, in order. */
  const hits: string[] = [];
  /** The User-Agent header of every request, in order. */
  const agents: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url ?? '');
    agents.push(req.headers['user-agent'] ?? '');
    const r = routes[req.url ?? ''];
    if (!r) return void res.writeHead(500).end('no fixture route');
    if (r.hang) return void open.add(res); // never answers; closed with the server
    if (r.location) return void res.writeHead(r.status ?? 302, { location: r.location }).end();
    res.writeHead(r.status ?? 200, { 'content-type': 'text/html; charset=utf-8' }).end(r.html ?? '');
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as AddressInfo;
  return {
    hits,
    agents,
    port,
    origin: `http://127.0.0.1:${port}`,
    url: (path: string) => `http://127.0.0.1:${port}${path}`,
    close: () =>
      new Promise<void>((ok) => {
        for (const res of open) res.destroy();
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
