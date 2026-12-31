import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { defaultMigrationsFolder, openDb } from './db';
import { resumeDrafts } from './schema';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'jh-migdrafts-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it('0050 adds resume_drafts: one general row, one per job', async () => {
  const h = await openDb(home);
  const row = (jobId: number | null) => ({ jobId, undoPdf: Buffer.from('%PDF'), updatedAt: new Date(1) });
  h.db.insert(resumeDrafts).values(row(null)).run();
  expect(() => h.db.insert(resumeDrafts).values(row(null)).run()).toThrow(/UNIQUE/);
  h.db.insert(resumeDrafts).values(row(1)).run();
  expect(() => h.db.insert(resumeDrafts).values(row(1)).run()).toThrow(/UNIQUE/);
  const r = h.db.select().from(resumeDrafts).get()!;
  expect([r.state, r.dismissedJson]).toEqual(['none', '[]']);
  expect(Buffer.isBuffer(r.undoPdf) && r.undoPdf.toString()).toBe('%PDF');
  h.close();
});

it('the journal entry is newer than 0049', () => {
  const j = JSON.parse(readFileSync(join(defaultMigrationsFolder(), 'meta/_journal.json'), 'utf8')) as { entries: { tag: string; when: number }[] };
  const when = (n: string) => j.entries.find((x) => x.tag.startsWith(n))!.when;
  expect(when('0050_')).toBeGreaterThan(when('0049_'));
});
