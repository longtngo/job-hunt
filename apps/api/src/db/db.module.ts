import { Global, Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import { readConfig } from '../config';
import { openDb, type DbHandle } from './db';
import { DB } from './tokens';

@Global()
@Module({
  providers: [{ provide: DB, useFactory: () => openDb(readConfig().home) }],
  exports: [DB],
})
export class DbModule implements OnModuleDestroy {
  constructor(@Inject(DB) private readonly handle: DbHandle) {}
  onModuleDestroy() {
    this.handle.close();
  }
}
