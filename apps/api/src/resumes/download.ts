import { StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import { WORD } from './word';

/** `?as=word` on a download; the PDF without it. */
export const AsQuery = z.object({ as: z.enum(['pdf', 'word']).default('pdf') });

/** The name is made of A-Z, a-z, 0-9, dashes and fixed words, so it needs no escaping in the header. */
export const download = ({ name, bytes }: { name: string; bytes: Buffer }, as: 'pdf' | 'word') =>
  new StreamableFile(bytes, { type: as === 'word' ? WORD : 'application/pdf', disposition: `attachment; filename="${name}"` });
