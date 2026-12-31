import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

/** I12: the career record is read from the upload, never from the copy made out of it. */
it('career/ never calls aboutOf', () => {
  const hits = (readdirSync(__dirname, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts')).filter((f) => /\baboutOf\(/.test(readFileSync(join(__dirname, f), 'utf8')));
  expect(hits).toEqual([]);
});
