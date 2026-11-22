import { QueryClientProvider } from '@tanstack/react-query';
import { createQueryClient } from '../api/query-client';
import { render } from '@testing-library/react';
import type { JobSummary } from '@jh/shared';

export const job = (id: number, o: Partial<JobSummary> = {}): JobSummary => ({
  id, url: `https://x.test/${id}`, status: 'ingested', outcome: null, company: `Co${id}`, title: 'Engineer',
  workMode: 'Remote', location: 'Berlin', salary: '$100k', techs: ['Go'], score: 7, stale: false, unscored: false, dealbreakerHit: false,
  daysInStatus: 1, statusChangedAt: '2026-11-01', roundCount: 0, why: null, archived: false, researchSkipped: null, duplicateOf: null, followUpOn: null, followUpReason: null, ...o,
});

// The production client (MutationCache toast included); only query retry is switched off so failures show at once.
export const testQueryClient = () => {
  const qc = createQueryClient();
  qc.setDefaultOptions({ queries: { retry: false } });
  return qc;
};

export const renderWithClient = (ui: React.ReactElement) =>
  render(<QueryClientProvider client={testQueryClient()}>{ui}</QueryClientProvider>);
