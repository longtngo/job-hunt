import { ACTIVITY_KINDS, MIN_DAY, type ActivityEvent, type ActivityWho, type JobSummary } from '@jh/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FILTERS, KINDS, TILES, busiest, chartDays, differs, isDayInput, matcher, range, withDays, withNames, words, type ActivityFilters, type TileKey } from './logic';

const T = '2026-11-29';
const F = (p: Partial<ActivityFilters> = {}): ActivityFilters => ({ ...DEFAULT_FILTERS, kinds: [...ACTIVITY_KINDS], preset: 'all', ...p });
const ev = (p: Partial<ActivityEvent> = {}): ActivityEvent => ({ at: '2026-11-28T12:00:00', kind: 'added', who: 'you', jobId: 1, failed: false, applied: false, text: 'x', detail: null, ...p });
const rows = (events: ActivityEvent[], jobs?: Partial<JobSummary>[]) => withNames(withDays(events), jobs as JobSummary[] | undefined);
const none = new Set<'kind' | 'tile'>();

describe('activity logic', () => {
  it('defaults', () => {
    expect(DEFAULT_FILTERS).toEqual({ group: 'day', preset: '7', from: null, to: null, kinds: ACTIVITY_KINDS.filter((k) => k !== 'ai'), who: 'all', q: '', failedOnly: false, tile: null });
    expect(differs(DEFAULT_FILTERS)).toBe(false);
    expect(differs({ ...DEFAULT_FILTERS, group: 'job' })).toBe(false);
    expect(differs({ ...DEFAULT_FILTERS, tile: 'added' })).toBe(true);
    expect(differs({ ...DEFAULT_FILTERS, q: 'a' })).toBe(true);
    expect(differs({ ...DEFAULT_FILTERS, kinds: ACTIVITY_KINDS.filter((k) => k !== 'added') })).toBe(true);
    expect(differs({ ...DEFAULT_FILTERS, kinds: [...ACTIVITY_KINDS] })).toBe(true);
    for (const p of [{ failedOnly: true }, { who: 'you' as const }, { preset: 'custom' as const }, { from: '2026-11-01' }, { to: '2026-11-02' }]) expect(differs({ ...DEFAULT_FILTERS, ...p })).toBe(true);
    expect(KINDS.map((k) => k.label)).toEqual(['Jobs added', 'Stage changes', 'Passed, filtered or archived', 'Ratings', 'Interviews', 'AI work', 'Learned preferences', 'Search runs']);
    expect(TILES.map((t) => t.label)).toEqual(['Jobs added', 'Applied', 'Interviews', 'Passed, filtered or archived', 'Ratings', 'Failures']);
  });

  it('range presets', () => {
    expect(range(F({ preset: 'today' }), T)).toEqual({ from: T, to: T });
    expect(range(F({ preset: '7' }), T)).toEqual({ from: '2026-11-23', to: T });
    expect(range(F({ preset: '30' }), T)).toEqual({ from: '2026-10-31', to: T });
    expect(range(F({ preset: 'month' }), T)).toEqual({ from: '2026-11-01', to: T });
    expect(range(F({ preset: 'all' }), T)).toEqual({ from: null, to: T });
    expect(range(F({ preset: 'custom', from: '2026-11-02', to: '2030-01-01' }), T)).toEqual({ from: '2026-11-02', to: T });
    expect(range(F({ preset: 'custom', from: null, to: null }), T)).toEqual({ from: null, to: T });
  });

  it('a custom To after today ends the chart on today', () => {
    const days = chartDays(rows([ev({ at: '2026-11-27T12:00:00' })]), F({ preset: 'custom', from: null, to: '2030-01-01' }), T);
    expect(days.at(-1)).toEqual({ day: T, n: 0 });
  });

  it('day bounds', () => {
    const f = F({ preset: 'custom', from: '2026-11-10', to: '2026-11-12' });
    const r = rows([ev({ at: '2026-11-09T23:59:00' }), ev({ at: '2026-11-10T00:00:00' }), ev({ at: '2026-11-12T23:59:00' }), ev({ at: '2026-11-13T00:00:00' })]);
    expect(r.map((x) => matcher(f, T, none)(x))).toEqual([false, true, true, false]);
  });

  describe('local days under Los Angeles', () => {
    const tz = process.env.TZ;
    beforeAll(() => { process.env.TZ = 'America/Los_Angeles'; });
    afterAll(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });
    it('uses the local calendar day', () => {
      expect(withDays([ev({ at: '2026-11-02T07:30:00.000Z' })])[0].day).toBe('2026-11-01');
    });
  });

  it('counts agree', () => {
    const whos: ActivityWho[] = ['you', 'ai', 'app'];
    const events: ActivityEvent[] = [];
    for (let i = 0; i < 40; i++) {
      const kind = ACTIVITY_KINDS[i % 8]; const who = whos[i % 3];
      events.push(ev({ at: `2026-11-${String(10 + (i % 15)).padStart(2, '0')}T10:00:00`, kind, who, failed: i % 5 === 0, applied: kind === 'status' && i % 2 === 0, text: `t${i}` }));
    }
    const rs = rows(events);
    for (const off of ACTIVITY_KINDS) for (const failedOnly of [false, true]) for (const tile of [null, ...TILES.map((t) => t.key)] as (TileKey | null)[]) {
      const f = F({ kinds: ACTIVITY_KINDS.filter((k) => k !== off), failedOnly, tile });
      const list = rs.filter((r) => matcher(f, T, none)(r));
      for (const k of ACTIVITY_KINDS) {
        const count = rs.filter((r) => r.kind === k && matcher(f, T, new Set(['kind']))(r)).length;
        const listed = list.filter((r) => r.kind === k).length;
        // listed rows of kind k = those with k ticked, plus failed ones when k is unticked
        expect(listed).toBe(k === off ? list.filter((r) => r.kind === k && r.failed).length : count);
      }
      for (const t of TILES) {
        const c = rs.filter((r) => matcher(f, T, new Set(['tile']))(r) && t.pick(r)).length;
        const listed = list.filter((r) => t.pick(r)).length;
        if (tile === null || tile === t.key) expect(listed).toBe(c);
        else expect(listed).toBeLessThanOrEqual(c);
      }
    }
    const ai = rows([ev({ kind: 'ai', who: 'ai', failed: true, text: 'boom' })])[0];
    expect(matcher(F({ kinds: ACTIVITY_KINDS.filter((k) => k !== 'ai') }), T, none)(ai)).toBe(true);
    const okAi = { ...ai, failed: false };
    expect(matcher(F({ kinds: ACTIVITY_KINDS.filter((k) => k !== 'ai') }), T, none)(okAi)).toBe(false);
    expect(matcher(F({ kinds: ACTIVITY_KINDS.filter((k) => k !== 'ai') }), T, new Set(['kind']))(okAi)).toBe(true); // skip kind: the What count ignores its own facet
    const nonePicked = rs.filter((r) => matcher(F({ kinds: [] }), T, none)(r));
    expect(nonePicked.length).toBeGreaterThan(0);
    expect(nonePicked.every((r) => r.failed)).toBe(true);
  });

  it('filters who, text and failedOnly, and tiles', () => {
    const rs = rows([ev({ who: 'ai', text: 'a$|[*b' }), ev({ who: 'you', text: 'plain', failed: true, kind: 'dismiss' })], [{ id: 1, company: 'Acme', title: 'Dev' }]);
    expect(rs.filter((r) => matcher(F({ who: 'ai' }), T, none)(r)).length).toBe(1);
    expect(rs.filter((r) => matcher(F({ q: 'A$|[*B' }), T, none)(r)).length).toBe(1);
    expect(rs.filter((r) => matcher(F({ q: 'acme' }), T, none)(r)).length).toBe(2);
    expect(rs.filter((r) => matcher(F({ failedOnly: true }), T, none)(r)).length).toBe(1);
    expect(rs.filter((r) => matcher(F({ tile: 'dismissed' }), T, none)(r)).length).toBe(1);
    expect(rs.filter((r) => matcher(F({ tile: 'dismissed' }), T, new Set(['tile']))(r)).length).toBe(2);
  });

  it('chart span', () => {
    expect(isDayInput('0002-11-29')).toBe(false);
    expect(isDayInput('2026-11-29')).toBe(true);
    expect(isDayInput('2026-1-29')).toBe(false);
    expect(isDayInput('2101-01-01')).toBe(false);
    const rs = rows([ev({ at: '2026-11-27T10:00:00' }), ev({ at: '2026-11-29T10:00:00' })]);
    const d = chartDays(rs, F({ preset: 'custom', from: '2000-01-01' }), T);
    expect(d).toEqual([{ day: '2026-11-27', n: 1 }, { day: '2026-11-28', n: 0 }, { day: '2026-11-29', n: 1 }]);
    expect(chartDays(rs.slice(0, 1), F({ preset: 'all' }), T)).toEqual([{ day: '2026-11-27', n: 1 }, { day: '2026-11-28', n: 0 }, { day: T, n: 0 }]);
    expect(chartDays(rows([ev({ at: '2026-11-29T10:00:00' })]), F({ preset: 'all' }), T)).toEqual([]);
    expect(chartDays([...rs].reverse(), F({ preset: 'all' }), T).map((x) => x.day)).toEqual(['2026-11-27', '2026-11-28', '2026-11-29']); // API order: newest first
    expect(chartDays([], F(), T)).toEqual([]);
    expect(chartDays(rows([ev({ at: '2026-11-28T10:00:00' })]), F({ preset: 'custom', from: '2026-11-28', to: '2026-11-28' }), T)).toEqual([]);
  });

  it('an old-year row never starts the chart before MIN_DAY', () => {
    const rs = rows([ev({ at: '0002-11-20T10:00:00' }), ev({ at: '2026-11-29T10:00:00' })]);
    const d = chartDays(rs, F({ preset: 'all' }), T);
    expect(d[0].day).toBe(MIN_DAY);
    expect(d.length).toBeLessThan(11_000);
  });

  it('busiest is a loop, not a spread: 200k bars do not throw', () => {
    const bars = Array.from({ length: 200_000 }, (_, i) => ({ day: 'x', n: i % 7 }));
    expect(busiest(bars)).toBe(6);
    expect(busiest([])).toBe(1);
  });

  it('the chart starts at the range for up to a quarter, else at the first event', () => {
    const rs = rows([ev({ at: '2026-11-28T10:00:00' })]);
    expect(chartDays(rs, F({ preset: '7' }), T).length).toBe(7);
    expect(chartDays(rs, F({ preset: 'custom', from: '2026-08-29' }), T).length).toBe(93);
    expect(chartDays(rs, F({ preset: 'custom', from: '2026-08-28' }), T).length).toBe(2);
  });

  it('stored sentences read in the app’s words', () => {
    expect(words('Finished: Abandoned')).toBe('Finished');
    expect(words('Finished: Abandoned', 'noReply')).toBe('No reply');
    expect(words('Finished: Accepted')).toBe('Finished: Accepted');
    expect(words('Moved to Finished')).toBe('Moved to Finished');
    expect(words('Moved to Finished by the AI as a copy: same job as A - B, 92% sure')).toBe('Filtered as a copy: same job as A - B, 92% sure');
    // The server's words since links are added to jobs (backlog 289): shown as they are, and still counted with the dismissed.
    const [added] = withNames(withDays([{ at: '2026-12-01T10:00:00.000Z', kind: 'status', who: 'app', jobId: 1, text: 'Added by the AI to a job you have: same job as A - B', failed: false, applied: false, detail: null }]), []);
    expect([added.text, added.kind]).toEqual(['Added by the AI to a job you have: same job as A - B', 'dismiss']);
    expect(words('Auto-dismissed: fit score 4.0 is below your line of 6.')).toBe('Filtered: fit score 4.0 is below your line of 6.');
    expect(words('Passed')).toBe('Passed');
    for (const typed of ['Search "Moved to Done fans" ran', 'Found by search "Auto-dismissed: no"', 'Found by search "Finished: all"']) expect(words(typed)).toBe(typed);
  });

  it('names', () => {
    const r = rows([ev({ jobId: 7 }), ev({ jobId: null })], []);
    expect(r[0].name).toBe('Job #7');
    expect(r[1].name).toBe('');
    const k = rows([ev({ jobId: 1 }), ev({ jobId: 1 })]);
    expect(new Set(k.map((x) => x.key)).size).toBe(2);
  });

  it('fast', () => {
    const events = Array.from({ length: 20_000 }, (_, i) => ev({ at: `2026-11-${String(1 + (i % 28)).padStart(2, '0')}T10:00:00`, kind: ACTIVITY_KINDS[i % 8], text: `t${i}`, jobId: i % 50 }));
    const jobs = Array.from({ length: 50 }, (_, i) => ({ id: i, company: `C${i}`, title: 'T' }));
    // CPU time of this thread, not wall time: on a busy machine the thread waits for a core, and that wait is not the code's cost.
    const t0 = process.threadCpuUsage();
    const rs = withNames(withDays(events), jobs as JobSummary[]);
    const f = F({ q: 'c1' });
    const m = matcher(f, T, none);
    for (let i = 0; i < 15; i++) rs.filter(m);
    const used = process.threadCpuUsage(t0);
    expect((used.user + used.system) / 1000).toBeLessThan(200);
  });
});
