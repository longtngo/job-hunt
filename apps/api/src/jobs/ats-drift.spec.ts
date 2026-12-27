import { JOB_LINK_RULES, compileRules, makeMatcher } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { atsPosting } from './jobs.service';

// Invariant 8: the job-link rules and `atsPosting` (the board id a job URL carries) must agree, or one of them
// is wrong about what a posting looks like. `atsPosting` is not refactored onto the rules in this build (F4).
const match = makeMatcher(compileRules(JOB_LINK_RULES));

describe('job-link rules vs atsPosting', () => {
  it.each([
    'https://jobs.ashbyhq.com/acme/abc123def456',
    'https://boards.greenhouse.io/acme/jobs/1234567890',
    'https://job-boards.greenhouse.io/acme/jobs/1234567890',
    'https://jobs.lever.co/acme/abc123def456',
    'https://jobs.ashbyhq.com/acme/abc123def456/',
    'https://boards.greenhouse.io/acme/jobs/1234567890/',
    'https://job-boards.greenhouse.io/acme/jobs/1234567890/',
    'https://jobs.lever.co/acme/abc123def456/',
  ])('%s', (url) => {
    expect(atsPosting(url), `no board for ${url}`).not.toBeNull();
    expect(match(url), `no job-link rule matches ${url}`).toBe(true);
  });

  it('a URL atsPosting rejects is not a posting the rules match either', () => {
    for (const url of ['https://jobs.ashbyhq.com/acme', 'https://boards.greenhouse.io/acme', 'https://jobs.lever.co/acme']) {
      expect(atsPosting(url)).toBeNull();
      expect(match(url)).toBe(false);
    }
  });
});