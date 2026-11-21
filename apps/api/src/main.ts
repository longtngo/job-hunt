import { ConsoleLogger, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app/app.module';
import { readConfig } from './config';

async function bootstrap() {
  const { port } = readConfig();
  const app = await NestFactory.create(AppModule);
  const globalPrefix = 'api';
  app.useLogger(new ConsoleLogger({ json: true }));
  app.enableShutdownHooks();
  app.setGlobalPrefix(globalPrefix);
  await app.listen(port, '127.0.0.1');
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

bootstrap().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
