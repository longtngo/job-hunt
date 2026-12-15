import { writeSync } from 'node:fs';
import { Global, Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import { readConfig } from '../config';
import { exitCodeFor } from '../shell/exit-codes';
import { SHELL } from '../shell/shell-mode';
import { openDb, type DbHandle } from './db';
import { DB } from './tokens';

// Under the shell a refused or failed database exits with a code the shell understands. A throw here would become exit 1.
export async function openDbOrExit(): Promise<DbHandle> {
  try {
    return await openDb(readConfig().home, { refuseNewer: !!SHELL, skipBootBackup: !!SHELL?.restart });
  } catch (err) {
    const code = SHELL ? exitCodeFor(err) : undefined;
    if (code === undefined) throw err;
    // Synchronous: under an Electron utilityProcess stderr is an async pipe and a Logger line can be lost by the exit.
    writeSync(2, `db: ${(err as Error).name}: ${(err as Error).message}\n`);
    return process.exit(code);
  }
}

@Global()
@Module({
  providers: [{ provide: DB, useFactory: () => openDbOrExit() }],
  exports: [DB],
})
export class DbModule implements OnModuleDestroy {
  constructor(@Inject(DB) private readonly handle: DbHandle) {}
  onModuleDestroy() {
    this.handle.close();
  }
}
