import type { RunKind } from '@jh/shared';

/** The steps a run of each kind waits on. */
export const PREREQ: Record<RunKind, RunKind[]> = { read: [], match: ['read'], screen: ['read'], research: ['read'], score: ['read', 'research'], round: [], posts: ['read', 'research'] };
