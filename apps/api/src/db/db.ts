import { Logger } from '@nestjs/common';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import * as schema from './schema';

type Db = BetterSQLite3Database<typeof schema>;
export interface DbHandle {
  db: Db;
  sqlite: Database.Database;
  close(): void;
}
interface OpenDbOptions {
  migrationsFolder?: string;
  migrate?: typeof migrate;
}

const KEEP_BACKUPS = 5;
// The rotation owns ONLY the names it writes itself (`jobs-<ISO timestamp, ':' as '-'>.sqlite`). Anything else in backups/ (hand-made deploy backups, sidecars, stray files) is never pruned and never read as the last backup.
const BACKUP_RE = /^jobs-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.sqlite$/;
// Taken only when a migration is pending, and kept apart from the boot rotation: restarts (every file save under `nx serve`) must never rotate out the rollback point.
const KEEP_PREMIGRATE = 3;
const PREMIGRATE_RE = /^premigrate-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.sqlite$/;

/** True when the journal holds a migration newer than the last one applied (drizzle's own rule: `created_at` below the journal's `when`). */
function migrationPending(sqlite: Database.Database, folder: string): boolean {
  const journal = JSON.parse(readFileSync(join(folder, 'meta/_journal.json'), 'utf8')) as { entries: { when: number }[] };
  const hasTable = sqlite.prepare("select 1 from sqlite_master where type = 'table' and name = '__drizzle_migrations'").get();
  const last = hasTable ? (sqlite.prepare('select max(created_at) as t from __drizzle_migrations').get() as { t: number | null }).t : null;
  return journal.entries.some((e) => last === null || e.when > last);
}

// Bundle: webpack copies `drizzle/` next to main.js. Source tree (tests): apps/api/drizzle.
function defaultMigrationsFolder(): string {
  const found = [join(__dirname, 'drizzle'), join(__dirname, '../../drizzle')].find(
    (d) => existsSync(join(d, 'meta/_journal.json')),
  );
  if (!found) throw new Error('Migrations folder not found');
  return found;
}

export async function openDb(
  home: string,
  opts: OpenDbOptions = {},
): Promise<DbHandle> {
  const backups = join(home, 'backups');
  mkdirSync(backups, { recursive: true });
  mkdirSync(join(home, 'ai-cwd'), { recursive: true });
  const migrationsFolder = opts.migrationsFolder ?? defaultMigrationsFolder();
  const file = join(home, 'jobs.sqlite');
  const existed = existsSync(file);
  const sqlite = new Database(file);
  try {
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
    sqlite.pragma('secure_delete = ON'); // deleted rows (profile text, job posts) are overwritten, not left in free pages
    if (existed) {
      const names = readdirSync(backups).filter((f) => BACKUP_RE.test(f)).sort();
      // Start after the newest existing backup so names stay chronological even if the clock went back (and never collide).
      const newest = Date.parse(
        (names.at(-1) ?? '').slice(5, -7).replace(/T(\d\d)-(\d\d)-(\d\d)/, 'T$1:$2:$3'),
      );
      const t = Math.max(Date.now(), Number.isFinite(newest) ? newest + 1 : 0);
      const fresh = `jobs-${new Date(t).toISOString().replace(/:/g, '-')}.sqlite`;
      await sqlite.backup(join(backups, fresh));
      if (migrationPending(sqlite, migrationsFolder)) {
        const pre = readdirSync(backups).filter((f) => PREMIGRATE_RE.test(f)).sort();
        await sqlite.backup(join(backups, `premigrate-${fresh.slice(5)}`));
        for (const f of pre.slice(0, Math.max(0, pre.length + 1 - KEEP_PREMIGRATE))) {
          try {
            unlinkSync(join(backups, f));
          } catch (err) {
            new Logger('db').warn(`Could not prune backup ${f}: ${String(err)}`);
          }
        }
      }
      // A failed prune must not abort boot: the fresh backup already exists.  The fresh name is strictly newest, so it is never in the pruned slice.
      for (const f of [...names, fresh].sort().slice(0, -KEEP_BACKUPS)) {
        try {
          unlinkSync(join(backups, f));
        } catch (err) {
          new Logger('db').warn(`Could not prune backup ${f}: ${String(err)}`);
        }
      }
    }
    const db = drizzle(sqlite, { schema });
    (opts.migrate ?? migrate)(db, {
      migrationsFolder,
    });
    db.insert(schema.profile)
      .values({ id: 1, prefsJson: '{}', version: 1 })
      .onConflictDoNothing()
      .run();
    return { db, sqlite, close: () => void sqlite.close() };
  } catch (err) {
    sqlite.close();
    throw err;
  }
}
