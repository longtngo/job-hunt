import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { search } from './search';
import { mkTree } from './test/fixture';

// the re-read returns fewer lines than the match line (the file shrank between rg and the read)
vi.mock('./read', async (orig) => ({ ...(await orig<typeof import('./read')>()), readLines: async () => ['short'] }));

it('a match past the end of the re-read file is dropped, never shown from rg text', async () => {
  const t = await mkTree({});
  await writeFile(join(t.root, 'a.md'), 'one\ntwo\nneedle here\n');
  const r = await search(t.root, 'all', 'needle');
  expect(r.matches).toEqual([]);
  await t.cleanup();
});
