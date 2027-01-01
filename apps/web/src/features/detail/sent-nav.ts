import { createContext } from 'react';

/** "See what was sent" (backlog 287): the job whose Progress tab is to show, with the line of this form or this run open; `shown` once it is. */
export type SentTo = { job: number; form?: number; run?: number };
export const SentNav = createContext<{ show: SentTo | null; shown: () => void }>({ show: null, shown: () => undefined });
