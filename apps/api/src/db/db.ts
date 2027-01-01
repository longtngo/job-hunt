import { Logger } from '@nestjs/common';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import * as schema from './schema';

type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };
export interface DbHandle {
  db: Db;
  sqlite: Database.Database;
  close(): void;
}
interface OpenDbOptions {
  migrationsFolder?: string;
  migrate?: typeof migrate;
  /** Refuse (before any backup or migration) a database a newer build has migrated. */
  refuseNewer?: boolean;
  /** Skip the boot-rotation `jobs-*` backup (a shell restart must not rotate out the rollback point). */
  skipBootBackup?: boolean;
}

export class DbNewerThanApp extends Error {
  constructor() {
    super('The database was updated by a newer version of the app');
    this.name = 'DbNewerThanApp';
  }
}
export class MigrationFailed extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'MigrationFailed';
  }
}

const KEEP_BACKUPS = 5;
// The rotation owns ONLY the names it writes itself (`jobs-<ISO timestamp, ':' as '-'>.sqlite`). Anything else in backups/ (hand-made deploy backups, sidecars, stray files) is never pruned and never read as the last backup.
const BACKUP_RE = /^jobs-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.sqlite$/;
// Taken only when a migration is pending, and kept apart from the boot rotation: restarts (every file save under `nx serve`) must never rotate out the rollback point.
const KEEP_PREMIGRATE = 3;
// `premigrate-<appliedMax>-<ISO>.sqlite`; the pre-guard name `premigrate-<ISO>.sqlite` still matches. Anchored like BACKUP_RE: foreign `premigrate-*` names are never pruned and never used as a dedupe target.
const PREMIGRATE_RE = /^premigrate-(\d+-(?=\d{4}-))?\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.sqlite$/;
const premigrateStamp = (f: string) => f.replace(/^premigrate-(\d+-(?=\d{4}-))?/, '');
/** The ISO stamp inside a backup name this code wrote, as milliseconds; NaN for any name it did not write. */
const stampMs = (name: string) =>
  Date.parse((BACKUP_RE.test(name) ? name.slice(5, -7) : premigrateStamp(name).slice(0, -7)).replace(/T(\d\d)-(\d\d)-(\d\d)/, 'T$1:$2:$3'));
const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** Newest `created_at` applied to this database; null when nothing was ever applied (table missing). */
function appliedMax(sqlite: Database.Database): number | null {
  const hasTable = sqlite.prepare("select 1 from sqlite_master where type = 'table' and name = '__drizzle_migrations'").get();
  return hasTable ? (sqlite.prepare('select max(created_at) as t from __drizzle_migrations').get() as { t: number | null }).t : null;
}

/** Newest `when` in the build's journal. */
function journalMax(folder: string): number {
  const journal = JSON.parse(readFileSync(join(folder, 'meta/_journal.json'), 'utf8')) as { entries: { when: number }[] };
  return Math.max(...journal.entries.map((e) => e.when));
}

// Bundle: webpack copies `drizzle/` next to main.js. Source tree (tests): apps/api/drizzle.
export function defaultMigrationsFolder(): string {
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
  // A failed prune must not abort boot: warn and carry on.
  const prune = (files: string[]) => {
    for (const f of files) {
      try {
        unlinkSync(join(backups, f));
      } catch (err) {
        new Logger('db').warn(`Could not prune backup ${f}: ${String(err)}`);
      }
    }
  };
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
      const applied = appliedMax(sqlite);
      const built = journalMax(migrationsFolder);
      if (opts.refuseNewer && applied !== null && applied > built) throw new DbNewerThanApp();
      const names = readdirSync(backups).filter((f) => BACKUP_RE.test(f)).sort();
      const preAll = readdirSync(backups).filter((f) => PREMIGRATE_RE.test(f));
      // Start after the newest existing backup so names stay chronological even if the clock went back (and never collide).
      // Premigrate names count too. Under skipBootBackup no jobs-* file is written, so `newest` is frozen across restarts;
      // a clock stuck at or behind it would pin `t` to the same stamp every time, and the premigrate copy would overwrite
      // the one from the previous restart - destroying the rollback point the retry exists to keep.
      const known = [...names, ...preAll].map(stampMs).filter((n) => Number.isFinite(n));
      const newest = known.length ? Math.max(...known) : NaN;
      const t = Math.max(Date.now(), Number.isFinite(newest) ? newest + 1 : 0);
      const stamp = `${new Date(t).toISOString().replace(/:/g, '-')}.sqlite`;
      const fresh = `jobs-${stamp}`;
      if (!opts.skipBootBackup) await sqlite.backup(join(backups, fresh));
      // Pending = the journal holds a migration newer than the last one applied (drizzle's own rule).
      if (applied === null || built > applied) {
        const pre = [...preAll].sort((x, y) => premigrateStamp(x).localeCompare(premigrateStamp(y)));
        const prefix = `premigrate-${applied ?? 0}-`;
        const newestSame = pre.filter((f) => f.startsWith(prefix)).at(-1);
        const name = `${prefix}${stamp}`;
        await sqlite.backup(join(backups, name));
        // A failed update leaves the data unchanged, so a retry whose copy is byte-identical to the newest one for this applied state adds nothing; changed data keeps its own copy.
        if (newestSame && sha256(join(backups, newestSame)) === sha256(join(backups, name))) {
          unlinkSync(join(backups, name));
        } else {
          prune(pre.slice(0, Math.max(0, pre.length + 1 - KEEP_PREMIGRATE)));
        }
      }
      // The fresh name is strictly newest, so it is never in the pruned slice.
      if (!opts.skipBootBackup) {
        prune([...names, fresh].sort().slice(0, -KEEP_BACKUPS));
      }
    }
    const db = drizzle(sqlite, { schema });
    try {
      (opts.migrate ?? migrate)(db, { migrationsFolder });
    } catch (err) {
      throw new MigrationFailed(`Migration failed: ${err instanceof Error ? err.message : String(err)}`, err);
    }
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
