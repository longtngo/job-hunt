import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { defaultMigrationsFolder, openDb } from './db';
import { resumes } from './schema';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'jh-migresumes-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it('0049 adds resumes: one general row, one row per job', async () => {
  const h = await openDb(home);
  const row = (jobId: number | null) => ({ jobId, approvedJson: '{}', approvedText: 't', approvedPdf: Buffer.from('%PDF'), approvedHash: 'h', approvedAt: new Date(1), updatedAt: new Date(1) });
  h.db.insert(resumes).values(row(null)).run();
  expect(() => h.db.insert(resumes).values(row(null)).run()).toThrow(/UNIQUE/);
  h.db.insert(resumes).values(row(1)).run();
  expect(() => h.db.insert(resumes).values(row(1)).run()).toThrow(/UNIQUE/);
  const pdf = h.db.select().from(resumes).get()!.approvedPdf;
  expect(Buffer.isBuffer(pdf) && pdf.toString()).toBe('%PDF');
  h.close();
});

it('the journal entry is newer than 0048', () => {
  const j = JSON.parse(readFileSync(join(defaultMigrationsFolder(), 'meta/_journal.json'), 'utf8')) as { entries: { tag: string; when: number }[] };
  const e = j.entries.find((x) => x.tag.startsWith('0049_'))!;
  expect(e.when).toBeGreaterThan(1798689058400);
});
