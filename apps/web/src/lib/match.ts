import type { JobSummary } from '@jh/shared';

/** `q` is already trimmed and lower-cased. */
export const matches = (j: JobSummary, q: string) => [j.company, j.title, j.url, j.location, j.workMode, j.salary, j.salaryShort, ...j.techs, ...j.via].some((s) => s?.toLowerCase().includes(q));

/** Without accents, for a find that takes no notice of them. */
export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd');
