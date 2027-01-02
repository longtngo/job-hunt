import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

const REAL = resolve(__dirname, '../../drizzle');
let tmp: string;
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'jh-mig0058-')); });
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

it('migration 0058 switches stored context folders on for essays and the resume maker, and touches no other tool', () => {
  const old = join(tmp, 'old');
  cpSync(REAL, old, { recursive: true });
  const journal = JSON.parse(readFileSync(join(old, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  journal.entries.splice(journal.entries.findIndex((e) => e.tag.startsWith('0058_')));
  writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(journal));
  const raw = new Database(join(tmp, 'jobs.sqlite'));
  migrate(drizzle(raw), { migrationsFolder: old });
  const add = raw.prepare("insert into mcp_servers (kind, name, enabled, config_json, features_json, created_at) values (?, 'n', 1, '{}', ?, 1)");
  add.run('reports', '["chat"]');
  add.run('custom', '["chat"]');
  const before = raw.prepare('select * from mcp_servers order by id').all() as Record<string, unknown>[];
  migrate(drizzle(raw), { migrationsFolder: REAL });
  const [folders, custom] = raw.prepare('select * from mcp_servers order by id').all() as Record<string, unknown>[];
  expect(JSON.parse(folders.features_json as string).sort()).toEqual(['chat', 'essay', 'resume']);
  expect({ ...folders, features_json: null }).toEqual({ ...before[0], features_json: null });
  expect(custom).toEqual(before[1]);
  raw.close();
});
