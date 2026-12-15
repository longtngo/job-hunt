import { DbNewerThanApp, MigrationFailed } from '../db/db';

const EXIT_DB_NEWER = 78;
const EXIT_MIGRATION_FAILED = 79;

export function exitCodeFor(err: unknown): 78 | 79 | undefined {
  if (err instanceof DbNewerThanApp) return EXIT_DB_NEWER;
  if (err instanceof MigrationFailed) return EXIT_MIGRATION_FAILED;
  return undefined;
}
