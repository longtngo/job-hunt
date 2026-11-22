import type { NestExpressApplication } from '@nestjs/platform-express';

/** Shared by main.ts and HTTP tests. JSON bodies up to 1 MB: a 50,000-character LinkedIn paste can pass the 100 KB default. */
export function configureApp(app: NestExpressApplication) {
  app.useBodyParser('json', { limit: '1mb' });
  app.setGlobalPrefix('api');
}
