// A held request plus a tracked child; SIGTERM must end the process quickly and take the child with it.
import { createServer } from 'node:http';
// @ts-expect-error Node strips types natively and needs the .ts extension
import { killOnShutdown, spawnTracked } from './children.ts';

const home = process.argv[2];
const server = createServer(() => undefined); // never answers: a request stays open
// Stands in for Nest's shutdown hooks: stop accepting, exit when the server has closed.
process.once('SIGTERM', () => server.close(() => process.exit(0)));
killOnShutdown(server);
server.listen(0, '127.0.0.1', () => {
  const child = spawnTracked(home, 'sleep', ['300'], { stdio: 'ignore' });
  console.log(JSON.stringify({ port: (server.address() as { port: number }).port, child: child.pid }));
});
