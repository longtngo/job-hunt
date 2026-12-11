import type { AdapterEntry } from '@jh/shared';
import { describe, expect, it } from 'vitest';
import { PlainReadError, ReaderError } from '../../reader/page-reader';
import { createLinkedinAdapter } from './linkedin';
import { aiSitesAndSkip } from './registry';
import { ADAPTER_BUDGET_MS, runAdapterPhase } from './runner';
import type { AdapterResult, AdapterRunCtx, LaneCard, LaneReader } from './types';

const NOW = new Date('2026-12-11T12:00:00.000Z');
const H = 3_600_000;
const DAY = 24 * H;

const card = (id: string, over: Partial<LaneCard> = {}): LaneCard => ({ id, title: `Title ${id}`, company: 'Acme', location: 'Springfield, ST', posted: null, salary: null, ...over });

function ctx(over: Partial<AdapterRunCtx> = {}): AdapterRunCtx {
  return {
    queries: ['staff engineer remote'], ownQuery: 'staff engineer remote', titles: 'Staff Engineer', locations: ['US'], workMode: 'remote-only',
    windowStart: new Date(NOW.getTime() - DAY), now: NOW, searchId: 1,
    state: { get: () => undefined, setProbe: () => undefined, record: () => undefined, warnings: () => [] },
    deadlineAt: Number.MAX_SAFE_INTEGER, nowMs: () => NOW.getTime(), ...over,
  };
}

type Page = { text?: string; cards?: LaneCard[] };
function lane(answer: Page | (() => Page | Promise<Page>)): LaneReader & { calls: { url: string; opts: unknown }[] } {
  const calls: { url: string; opts: unknown }[] = [];
  return { calls, read: async (url, _signal, opts) => { calls.push({ url, opts }); const p = typeof answer === 'function' ? await answer() : answer; return { text: p.text ?? '', ...(p.cards ? { cards: p.cards } : {}) }; } };
}
const run = (l: LaneReader | null, c = ctx()) => createLinkedinAdapter({ lane: l }).run(c);
const result = async (l: LaneReader, c = ctx()) => (await run(l, c)) as AdapterResult;

const NOTICE = 'We had trouble finding exact matches, but here are results that share similar criteria with your search.';

describe('linkedin adapter', () => {
  it('is a lane adapter for linkedin.com with the 24h and 7d filters', () => {
    expect(createLinkedinAdapter({ lane: null })).toMatchObject({ domain: 'linkedin.com', lane: true, filterOptions: [DAY, 7 * DAY] });
  });

  it('offline: no lane throws, nothing read', async () => {
    await expect(run(null)).rejects.toThrow('offline mode');
  });

  describe('url', () => {
    it('window <= 24h -> r86400, keywords + f_TPR only, cards requested', async () => {
      const l = lane({ cards: [card('1')] });
      await run(l);
      expect(l.calls).toEqual([{ url: 'https://www.linkedin.com/jobs/search/?keywords=staff%20engineer%20remote&f_TPR=r86400', opts: { withCards: true } }]);
    });
    it('window 25h..7d -> r604800', async () => {
      const l = lane({ cards: [card('1')] });
      await run(l, ctx({ windowStart: new Date(NOW.getTime() - 25 * H) }));
      expect(l.calls[0].url).toBe('https://www.linkedin.com/jobs/search/?keywords=staff%20engineer%20remote&f_TPR=r604800');
    });
    it('window past 7d throws, nothing read', async () => {
      const l = lane({ cards: [card('1')] });
      await expect(run(l, ctx({ windowStart: new Date(NOW.getTime() - 8 * DAY) }))).rejects.toThrow('window past board filter max');
      expect(l.calls).toEqual([]);
    });
  });

  describe('keywords', () => {
    it('own first query wins over titles, and only one read happens with two queries', async () => {
      const l = lane({ cards: [card('1')] });
      await run(l, ctx({ queries: ['a b', 'c'], ownQuery: 'a b' }));
      expect(l.calls.map((c) => c.url)).toEqual(['https://www.linkedin.com/jobs/search/?keywords=a%20b&f_TPR=r86400']);
    });
    it('no own query -> titles (never the derived work-mode / location queries)', async () => {
      const l = lane({ cards: [card('1')] });
      await run(l, ctx({ ownQuery: undefined, titles: ' Staff Engineer ', queries: ['Staff Engineer', 'remote-only', 'US'] }));
      expect(l.calls[0].url).toContain('keywords=Staff%20Engineer&');
    });
    it('neither -> throws no keywords, nothing read (work mode / location alone are never searched)', async () => {
      const l = lane({ cards: [card('1')] });
      await expect(run(l, ctx({ ownQuery: undefined, titles: '  ', queries: ['remote-only', 'US'] }))).rejects.toThrow('no keywords');
      expect(l.calls).toEqual([]);
    });
    it('hostile keywords are encoded into one parameter', async () => {
      const l = lane({ cards: [card('1')] });
      await run(l, ctx({ ownQuery: 'c++ & x=1 #y\n-z|*[$' }));
      const u = new URL(l.calls[0].url);
      expect(u.searchParams.get('keywords')).toBe('c++ & x=1 #y\n-z|*[$');
      expect([...u.searchParams.keys()]).toEqual(['keywords', 'f_TPR']);
    });
  });

  describe('card -> hit', () => {
    it('maps url, title, company, salary, snippet; location loses the suffix and workMode takes its spelling', async () => {
      const cards = [
        card('11', { location: 'Springfield, ST (Remote)', salary: '$220K/yr' }),
        card('12', { location: 'Springfield, ST (On-site)' }),
        card('13', { location: 'United States (Hybrid)', company: null }),
        card('14', { location: 'Springfield, ST' }),
        card('15', { location: null }),
        card('16', { location: 'Remote (Remote)' }),
        card('17', { location: '(Remote)' }),
      ];
      const r = await result(lane({ cards }));
      expect(r.hits.map((h) => [h.url, h.location, h.workMode])).toEqual([
        ['https://www.linkedin.com/jobs/view/11/', 'Springfield, ST', 'Remote'],
        ['https://www.linkedin.com/jobs/view/12/', 'Springfield, ST', 'On-site'],
        ['https://www.linkedin.com/jobs/view/13/', 'United States', 'Hybrid'],
        ['https://www.linkedin.com/jobs/view/14/', 'Springfield, ST', null],
        ['https://www.linkedin.com/jobs/view/15/', null, null],
        ['https://www.linkedin.com/jobs/view/16/', 'Remote', 'Remote'],
        ['https://www.linkedin.com/jobs/view/17/', null, 'Remote'],
      ]);
      expect(r.hits[0]).toMatchObject({ title: 'Title 11', company: 'Acme', salary: '$220K/yr', snippet: '' });
      expect(r.hits[2].company).toBeNull();
      expect(r.hits[1].salary).toBeNull();
      expect(r).toMatchObject({ validated: true, observed: 7, raw: 7, staleNewest: null, error: null });
    });
    it('a location that merely mentions a mode in the middle keeps its text', async () => {
      const r = await result(lane({ cards: [card('1', { location: 'Springfield (Hybrid) area' })] }));
      expect(r.hits[0]).toMatchObject({ location: 'Springfield (Hybrid) area', workMode: null });
    });
  });

  describe('postedAt and the window', () => {
    it('is measured against nowMs taken after the read, label stripped', async () => {
      let clock = NOW.getTime();
      const l: LaneReader = { read: async () => { clock += 2 * H; return { text: '', cards: [card('1', { posted: 'Posted 23 hours ago' }), card('2', { posted: '3 hours ago' }), card('3', { posted: 'Reposted 1 hour ago' }), card('4', { posted: 'Just posted' })] }; } };
      const r = await result(l, ctx({ nowMs: () => clock, windowStart: new Date(NOW.getTime() - DAY) }));
      expect(r.hits.map((h) => h.postedAt)).toEqual([
        new Date(NOW.getTime() + 2 * H - 23 * H).toISOString(),
        new Date(NOW.getTime() + 2 * H - 3 * H).toISOString(),
        new Date(NOW.getTime() + 2 * H - 1 * H).toISOString(),
        new Date(NOW.getTime() + 2 * H).toISOString(),
      ]);
    });
    it('null / unparseable age is kept with postedAt null; out-of-window is dropped but still observed', async () => {
      const cards = [card('1', { posted: null }), card('2', { posted: 'Posted 5 months ago' }), card('3', { posted: '2 days ago' }), card('4', { posted: '23 hours ago' }), card('5', { posted: '24 hours ago' })];
      const r = await result(lane({ cards }));
      expect(r.hits.map((h) => [h.url.split('/').at(-2), h.postedAt === null])).toEqual([['1', true], ['2', true], ['4', false], ['5', false]]);
      expect(r).toMatchObject({ observed: 5, raw: 5 });
    });
    it('the 7d filter keeps a 3 day old card', async () => {
      const r = await result(lane({ cards: [card('1', { posted: '3 days ago' }), card('2', { posted: '2 weeks ago' })] }), ctx({ windowStart: new Date(NOW.getTime() - 5 * DAY) }));
      expect(r.hits.map((h) => h.url)).toEqual(['https://www.linkedin.com/jobs/view/1/']);
    });
  });

  describe('outcomes', () => {
    it('login wall -> no-session', async () => {
      const l: LaneReader = { read: async () => { throw new ReaderError('linkedin_login'); } };
      expect(await run(l)).toEqual({ outcome: 'no-session' });
    });
    it('another ReaderError kind propagates', async () => {
      const l: LaneReader = { read: async () => { throw new ReaderError('too_little_text'); } };
      await expect(run(l)).rejects.toBeInstanceOf(ReaderError);
    });
    it.each(['429', '999'])('a PlainReadError %s propagates (the runner records an error)', async (code) => {
      const l: LaneReader = { read: async () => { throw new PlainReadError(`Couldn't open that link: ${code}.`); } };
      await expect(run(l)).rejects.toThrow(code);
    });
    it('similar cards are not hits; the others are, observed counts every card', async () => {
      const r = await result(lane({ text: `Results\n${NOTICE}`, cards: [card('1', { posted: '1 hour ago' }), card('2'), card('3', { similar: true }), card('4', { similar: true })] }));
      expect(r.hits.map((h) => h.url)).toEqual(['https://www.linkedin.com/jobs/view/1/', 'https://www.linkedin.com/jobs/view/2/']);
      expect(r).toMatchObject({ observed: 4, raw: 4, validated: true, error: null });
      expect(r.zeroCard).toBeUndefined();
    });
    it('every card similar -> a validated zero, observed = the cards read', async () => {
      expect(await result(lane({ text: 'x', cards: [card('1', { similar: true }), card('2', { similar: true })] }))).toMatchObject({ hits: [], validated: true, zeroCard: true, observed: 2, raw: 2, error: null });
    });
    it('no cards and no notice -> not validated, shape error', async () => {
      expect(await result(lane({ text: 'Some page', cards: [] }))).toMatchObject({ hits: [], validated: false, error: 'results shape not recognised' });
    });
    it('cards absent (lane without the capability) -> not validated, shape error', async () => {
      expect(await result(lane({ text: 'Some page' }))).toMatchObject({ hits: [], validated: false, error: 'results shape not recognised' });
    });
    it('a visible notice with no recognised card (renamed markup) is drift, not a zero', async () => {
      expect(await result(lane({ text: NOTICE, cards: [] }))).toMatchObject({ hits: [], validated: false, error: 'results shape not recognised' });
    });
  });

  describe('through runAdapterPhase', () => {
    const phase = (l: LaneReader) => {
      const a = createLinkedinAdapter({ lane: l });
      return runAdapterPhase({
        searchId: 1, windowStart: new Date(NOW.getTime() - DAY), sites: ['linkedin.com'], ctx: ctx(), adapters: [a],
        state: ctx().state, deps: { fetch: null, lane: l, now: () => 1_000, deadlineAt: 1_000 + ADAPTER_BUDGET_MS }, onEntry: () => undefined,
      });
    };
    const aiSites = (entries: AdapterEntry[]) => aiSitesAndSkip(['linkedin.com'], entries, ['linkedin.com']);

    it('ok: hits flow and linkedin.com leaves the AI prompt', async () => {
      const { entries, hits } = await phase(lane({ cards: [card('1'), card('2')] }));
      expect(entries[0]).toMatchObject({ domain: 'linkedin.com', outcome: 'ok', observed: 2, found: 2 });
      expect(hits).toHaveLength(2);
      expect(aiSites(entries)).toEqual({ sites: [], skipAi: true });
    });
    it('drift: an error entry, no hits, linkedin.com stays in the AI prompt', async () => {
      const { entries, hits } = await phase(lane({ text: 'x', cards: [] }));
      expect(entries[0]).toMatchObject({ outcome: 'error', error: 'results shape not recognised' });
      expect(hits).toEqual([]);
      expect(aiSites(entries)).toEqual({ sites: ['linkedin.com'], skipAi: false });
    });
    it('fallback: all cards similar -> ok with no hits, linkedin.com leaves the AI prompt', async () => {
      const { entries } = await phase(lane({ text: NOTICE, cards: [card('1', { similar: true })] }));
      expect(entries[0]).toMatchObject({ outcome: 'ok', found: 0, observed: 1 });
      expect(aiSites(entries)).toEqual({ sites: [], skipAi: true });
    });
    it('wall: no-session entry, stays in the AI prompt', async () => {
      const { entries } = await phase({ read: async () => { throw new ReaderError('linkedin_login'); } });
      expect(entries[0].outcome).toBe('no-session');
      expect(aiSites(entries).sites).toEqual(['linkedin.com']);
    });
  });
});
