import { APICallError, LoadAPIKeyError } from 'ai';
import { Superseded } from '../pipeline/pipeline.service';
import { classify } from './classify';
import { ReaderError } from '../reader/page-reader';
import { AiTimeout, normalizeScore } from './tasks';

const apiErr = (data: unknown) =>
  new APICallError({ message: 'm', url: 'u', requestBodyValues: {}, data });

describe('classify', () => {
  it('maps a logged-out CLI to ai_auth', () => {
    expect(classify(new LoadAPIKeyError({ message: 'not logged in' }))).toBe('ai_auth');
  });

  it.each([
    ['rate_limit', 'ai_quota'],
    ['billing_error', 'ai_billing'],
    ['account_on_hold', 'ai_billing'],
    ['model_not_found', 'ai_config'],
    ['verification_required', 'ai_config'],
    ['cloud_credential_error', 'ai_config'],
    ['overloaded', 'unknown'],
    ['something_new', 'unknown'],
  ])('APICallError errorKind %s -> %s', (errorKind, want) => {
    expect(classify(apiErr({ errorKind }))).toBe(want);
  });

  it.each(['needs_login', 'linkedin_login', 'removed', 'too_little_text', 'chrome_locked', 'site_blocked'] as const)('maps ReaderError %s to its kind', (kind) => {
    expect(classify(new ReaderError(kind))).toBe(kind);
  });

  it('an error merely carrying a reader-looking kind is unknown', () => {
    expect(classify(Object.assign(new Error('x'), { kind: 'needs_login' }))).toBe('unknown');
  });

  it('maps a missing binary to ai_cli_missing', () => {
    expect(classify(apiErr({ code: 'ENOENT' }))).toBe('ai_cli_missing');
  });

  it('APICallError without usable data is unknown', () => {
    expect(classify(apiErr(undefined))).toBe('unknown');
    expect(classify(apiErr(null))).toBe('unknown');
    expect(classify(apiErr('rate_limit'))).toBe('unknown');
  });

  it('maps runTask\'s AiTimeout to ai_timeout; a bare TimeoutError DOMException is not ours', () => {
    expect(classify(new AiTimeout(300_000))).toBe('ai_timeout');
    expect(classify(new DOMException('x', 'TimeoutError'))).toBe('unknown');
  });

  it('a Superseded error, signal reason or not, is unknown', () => {
    const c = new AbortController();
    c.abort(new Superseded());
    expect(classify(c.signal.reason)).toBe('unknown');
    expect(classify(new Superseded())).toBe('unknown');
  });

  it('plain errors and non-errors are unknown', () => {
    expect(classify(new Error('x'))).toBe('unknown');
    expect(classify(null)).toBe('unknown');
    expect(classify('rate_limit')).toBe('unknown');
  });
});

describe('normalizeScore', () => {
  const base = { rationale: 'r', strengths: [], gaps: [] };
  it('a NaN or infinite score becomes 0; chips are trimmed and blanks dropped', () => {
    const o = { ...base, strengths: [' Fit ', '  '], gaps: ['', 'Gap\n'], dealbreakersHit: [' Onsite ', ' '] };
    expect(normalizeScore({ ...o, score: Number.NaN }, ['onsite'])).toMatchObject({ score: 0, strengths: ['Fit'], gaps: ['Gap'], dealbreakersHit: ['Onsite'] });
    expect(normalizeScore({ ...o, score: Number.POSITIVE_INFINITY }, []).score).toBe(0);
    expect(normalizeScore({ ...o, score: 99 }, []).score).toBe(10);
  });
  it('caps at 2 on a matching dealbreaker, case-insensitively', () => {
    const out = normalizeScore({ ...base, score: 8, dealbreakersHit: ['Onsite 5 days'] }, ['onsite 5 days']);
    expect(out.score).toBe(2);
    expect(out.dealbreakersHit).toEqual(['Onsite 5 days']);
  });
  it('matches a mixed-case chip against a lower-case hit', () => {
    expect(normalizeScore({ ...base, score: 8, dealbreakersHit: ['onsite 5 days'] }, ['Onsite 5 Days']).score).toBe(2);
  });
  it('drops hits that are not profile chips and leaves the score', () => {
    const out = normalizeScore({ ...base, score: 8, dealbreakersHit: ['None'] }, ['onsite 5 days']);
    expect(out.score).toBe(8);
    expect(out.dealbreakersHit).toEqual([]);
  });
  it('does not raise a score already below the cap', () => {
    expect(normalizeScore({ ...base, score: 1.4, dealbreakersHit: ['a'] }, ['A']).score).toBe(1.4);
  });
  it('clamps to [0,10] and rounds to one decimal', () => {
    expect(normalizeScore({ ...base, score: 11.37, dealbreakersHit: [] }, []).score).toBe(10);
    expect(normalizeScore({ ...base, score: -3, dealbreakersHit: [] }, []).score).toBe(0);
    expect(normalizeScore({ ...base, score: 7.26, dealbreakersHit: [] }, []).score).toBe(7.3);
  });
  it('clamps and rounds each breakdown sub-score like the score; a run with no breakdown keeps none', () => {
    const breakdown = { skills: 7.26, level: 11, location: -1, pay: Number.NaN, culture: 4 };
    expect(normalizeScore({ ...base, score: 7, dealbreakersHit: [], breakdown }, []).breakdown).toEqual({ skills: 7.3, level: 10, location: 0, pay: 0, culture: 4, bonus_equity: null });
    expect(normalizeScore({ ...base, score: 7, dealbreakersHit: [] }, [])).not.toHaveProperty('breakdown');
  });

  it('keeps learned as given', () => {
    const learned = { sent: [3], runId: null, adjustments: [{ criterion: 'pay' as const, delta: -1, preferenceId: 3, because: 'b' }] };
    expect(normalizeScore({ ...base, score: 7, dealbreakersHit: [], learned }, []).learned).toEqual(learned);
  });
});
