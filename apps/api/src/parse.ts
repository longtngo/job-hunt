import { BadRequestException } from '@nestjs/common';
import type { z } from 'zod';

/** Validates an untrusted request value; a failure is a 400 reading `field: message` for the first issue (not zod's raw JSON). */
export function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body);
  if (!r.success) {
    const [issue] = r.error.issues;
    const field = issue.path.join('.');
    throw new BadRequestException(field ? `${field}: ${issue.message}` : issue.message);
  }
  return r.data;
}
