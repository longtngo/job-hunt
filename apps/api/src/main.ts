import './shell/shell-mode';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app/app.module';
import { configureApp } from './app/configure';
import { readConfig } from './config';
import { DB } from './db/tokens';
import { defaultMigrationsFolder, type DbHandle } from './db/db';
import { ClaudeAuthService } from './shell/claude-auth.service';
import { clearShellTmp, killOnShutdown, reapStale } from './shell/children';
import { installShellProcessHandlers, writeCrash } from './shell/process-handlers';
import { SHELL } from './shell/shell-mode';
import { COMMIT, VERSION } from './version';

// Present only under an Electron utilityProcess.
const parentPort = (process as unknown as { parentPort?: { postMessage(message: unknown): void } }).parentPort;

// Nest logs one line per route at boot; the shell's log would be mostly those.
const SHELL_NOISE = new Set(['RouterExplorer', 'RoutesResolver']);
export class ShellLogger extends ConsoleLogger {
  override log(message: unknown, ...rest: unknown[]) {
    if (typeof rest.at(-1) === 'string' && SHELL_NOISE.has(rest.at(-1) as string)) return;
    super.log(message, ...rest);
  }
}

export function startupLine(info: {
  version: string;
  commit: string;
  platform: string;
  arch: string;
  applied: number;
  bundled: number;
  signedIn: boolean | null;
}): string {
  const signedIn = info.signedIn === null ? 'unknown' : info.signedIn ? 'yes' : 'no';
  return `job-hunt ${info.version} (${info.commit}) ${info.platform}-${info.arch} migrations ${info.applied}/${info.bundled} signed in: ${signedIn}`;
}

/** 'listening' goes out first: the window must not wait for the sign-in check. The startup line follows once it settles; a slow or missing CLI reads as unknown. */
export async function announce(a: { listening: () => void; signedIn: () => Promise<boolean>; log: (signedIn: boolean | null) => void; waitMs?: number }): Promise<void> {
  a.listening();
  const signedIn = await Promise.race([a.signedIn(), new Promise<null>((r) => setTimeout(r, a.waitMs ?? 3000, null).unref())]).catch(() => null);
  a.log(signedIn);
}

export async function createApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.useLogger(SHELL ? new ShellLogger({ json: true }) : new ConsoleLogger({ json: true }));
  app.enableShutdownHooks();
  configureApp(app);
  return app;
}

export async function bootstrap() {
  if (SHELL) installShellProcessHandlers(writeCrash);
  const { port, home } = readConfig();
  if (SHELL) {
    reapStale(home);
    clearShellTmp();
  }
  const app = await createApp();
  if (SHELL) {
    killOnShutdown(app.getHttpServer());
  }
  const globalPrefix = 'api';
  await app.listen(port, '127.0.0.1');
  if (SHELL) {
    const { sqlite } = app.get<DbHandle>(DB);
    const journal = JSON.parse(readFileSync(join(defaultMigrationsFolder(), 'meta/_journal.json'), 'utf8')) as { entries: unknown[] };
    const applied = (sqlite.prepare('select count(*) as n from __drizzle_migrations').get() as { n: number }).n;
    await announce({
      listening: () => parentPort?.postMessage({ type: 'listening', port }),
      signedIn: async () => (await app.get(ClaudeAuthService).status()).loggedIn, // a throw (not registered, no CLI) lands in the catch
      log: (signedIn) => Logger.log(startupLine({ version: VERSION, commit: COMMIT, platform: process.platform, arch: process.arch, applied, bundled: journal.entries.length, signedIn })),
    });
  }
  // Set when Nx waits for this server to be ready
  if (process.env.NX_READY_SIGNAL_SOCKET) {
    try {
      // Function keeps TypeScript and bundlers from rewriting or bundling the import
      const load = new Function('s', 'return import(s)') as (
        s: string,
      ) => Promise<{ emitReadySignal(server: unknown): boolean }>;
      (await load('@nx/js/ready-signal')).emitReadySignal(app.getHttpServer());
    } catch {
      // @nx/js isn't installed
    }
  }
  Logger.log(
    `🚀 Application is running on: http://127.0.0.1:${port}/${globalPrefix}`,
  );
}

// Importing createApp (tests, the shell) must not start a server.
if (require.main === module) {
  bootstrap().catch((err) => {
    writeCrash(String(err instanceof Error ? err.message : err));
    process.exit(1);
  });
}
