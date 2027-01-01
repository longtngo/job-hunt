import { createContext } from 'react';

/** Opens the review window of a job's resume over the app (backlog 248): `useContext(OpenJobReview)(jobId)`. */
export const OpenJobReview = createContext<(jobId: number) => void>(() => undefined);

/** What a job's Resume tab needs of the app: the job asked to show that tab (a message's Show), and the ways into Settings. */
export const ResumeNav = createContext<{ show: number | null; shown: () => void; career: () => void }>({ show: null, shown: () => undefined, career: () => undefined });
