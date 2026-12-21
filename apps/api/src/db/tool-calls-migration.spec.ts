import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

const REAL = resolve(__dirname, '../../drizzle');
let tmp: string;
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'jh-mig0035-')); });
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** The real migrations cut before the journal entry that starts with `prefix` (a later migration must not leak into this one's row check). */
function cutBefore(prefix: string, name: string): string {
  const dir = join(tmp, name);
  cpSync(REAL, dir, { recursive: true });
  const journal = JSON.parse(readFileSync(join(dir, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  const at = journal.entries.findIndex((e) => e.tag.startsWith(prefix));
  expect(at).toBeGreaterThan(0);
  journal.entries.splice(at);
  writeFileSync(join(dir, 'meta/_journal.json'), JSON.stringify(journal));
  return dir;
}

it('migration 0035 gives an existing profile row tool_calls = 8 and changes nothing else', () => {
  mkdirSync(tmp, { recursive: true });
  const raw = new Database(join(tmp, 'jobs.sqlite'));
  migrate(drizzle(raw), { migrationsFolder: cutBefore('0035_', 'old') });
  raw.prepare('insert into profile (id, resume_text) values (1, ?)').run('R');
  const before = raw.prepare('select * from profile').all();
  migrate(drizzle(raw), { migrationsFolder: cutBefore('0036_', 'upto0035') });
  expect(raw.prepare('select * from profile').all()).toEqual(before.map((r) => ({ ...(r as object), tool_calls: 8 })));
  raw.close();
});
