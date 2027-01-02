import { copy } from './copy';
import { prompts } from './prompts';
import { effectiveQueries, hitRoleKey, isPayText, minSalaryOf, salaryKey, pass1, pass2, SearchCall, SearchInput, STICKY, unsafeHost, type SearchHit } from './search';
import { REAL_HITS } from './search.fixture';
import { urlKey } from './url-key';

const hit = (o: Partial<SearchHit> = {}): SearchHit => ({ url: 'https://jobs.lever.co/acme/1', title: 'Engineer', company: 'Acme', location: null, workMode: null, salary: null, snippet: '', postedAt: null, ...o });
const ctx = (o: Partial<Parameters<typeof pass1>[1]> = {}) => ({ inApp: new Map<string, string>(), sticky: new Map<string, string>(), min: null, ...o });
const key = (u: string) => (urlKey(u) as { key: string }).key;

describe('unsafeHost', () => {
  it.each(['localhost', 'a.localhost', 'intranet', 'intranet.', 'localhost.', '127.0.0.1', '[::1]', '[::ffff:7f00:1]', new URL('http://2130706433/').hostname, '8.8.8.8'])('%s is unsafe', (h) =>
    expect(unsafeHost(h)).toBe(true));
  it.each(['example.com', 'jobs.lever.co', 'example.com.', 'notlocalhost.com'])('%s is safe', (h) => expect(unsafeHost(h)).toBe(false));
});

describe('minSalaryOf', () => {
  it.each([['$170,000', 170000], ['170k', 170000], ['USD 170k+', 170000], ['$170K', 170000], ['$150000', 150000], ['competitive', null], ['', null], [undefined, null], ['230 000', 230000], ['230\u00a0000', 230000], ['230.000', 230000], ["120'000", 120000], ['1 234 567', 1234567], ['$180k - $200k', 180000], ['base-rate 200000', 200000], ['5 100,000', null], ['-230000', null], ['- $230k', null], ['$-230k', null], ['\u2212230,000', null], ['$20,000/month', null], ['20000 / mo', null], ['150000/hr', null], ['20,000 a month', null], ['90000 per hour', null], ['170000 a year', 170000], ['1.2M', null], ['$1.2M', null], ['12,00,000', null], ['1.200', null], ['$5', null], ['£170k', null], ['€170k', null], ['¥17000000', null], ['CA$170k', null], ['CAD 170k', null], ['GBP 170k', null],
    ['US$170k', 170000], ['USD$170k', 170000], ['USD $170k', 170000], ['170k USD', 170000], ['A$150k', null], ['AU$150k', null], ['NZ$150k', null], ['S$150k', null], ['R$200k', null], ['HK$1,000,000', null], ['₹1500000', null], ['₩100000000', null], ['$150k USA', null]])(
    '%j -> %j', (t, v) => expect(minSalaryOf(t)).toBe(v));
});

describe('isPayText', () => {
  it.each(['', '  ', '230000', '230,000', '$230k', '230k', 'USD 170k+', '£90k', '€80,000', 'CA$170k'])('%j is taken', (t) => expect(isPayText(t)).toBe(true));
  it.each(['230 000', '230\u00a0000', '230.000', "120'000", '€80.000'])('%j is taken', (t) => expect(isPayText(t)).toBe(true));
  it.each(['-230000', '230000/month', '$20,000 a month', '90000 per hour', '1.2M', '12,00,000', '€80.000,00'])('%j is refused', (t) => expect(isPayText(t)).toBe(false));
  it.each(['abc', 'competitive', 'ABC', '$5', '90', '$80/hr'])('%j is refused', (t) => expect(isPayText(t)).toBe(false));
});

describe('salaryKey', () => {
  it.each(['100k', '100,000', '$100k', 'USD 100,000', 'usd$100000', 'US$ 100 K', ' 100.000 ', "100'000"])('%j is 100000', (t) => expect(salaryKey(t)).toBe('100000'));
  // Each pair says two different things, so the keys differ.
  it.each([['100k', '120k'], ['100k', '£100k'], ['100k', 'CA$100k'], ['A$100k', 'CA$100k'], ['A$100k', '$100k'], ['100k', '100k USD'], ['100k base', '100k total'], ['100k', '100k + equity'],
    ['$100k - $150k', '$100k - $120k'], ['100k-150k', '100k'], ['12,00,000', '12,000'], ['12,00,000', '12,0'], ['1.2M', '1.2k'], ['1.2M', '1.2'], ['100,000.50', '100,000'], ['lots', 'plenty'], ['', '100k']])(
    '%j is not %j', (a, b) => expect(salaryKey(a)).not.toBe(salaryKey(b)));
  it.each([['Remote,  100k', 'remote, 100,000'], ['£100k', '£100,000'], ['100k\nbase', '100,000 Base'], ['1.5k a', '1,500 a']])('%j is %j', (a, b) => expect(salaryKey(a)).toBe(salaryKey(b)));
});

// 8: what was read before this branch, and what is read now. null: no yearly dollar amount.
describe('minSalaryOf, spelling by spelling', () => {
  it.each([
    ['230000', 230000, 230000], ['230,000', 230000, 230000], ['$230k', 230000, 230000], ['230k', 230000, 230000], ['USD 170k+', 170000, 170000],
    ['230 000', null, 230000], ['230\u00a0000', null, 230000], ['230.000', null, 230000], ["120'000", null, 120000], ['1 234 567', null, 1234567],
    ['180 000 220 000', null, 180000], ['180 000 - 220 000', null, 180000], ['12 000 000', null, null], ['180 000k', null, null], ['180.500k', 180500, 180500],
    ['1.2M', null, null], ['12,00,000', null, null], ['1.200', null, null], ['5 100,000', null, null], ['$180k - $200k', 180000, 180000],
    ['Base - $180k', 180000, 180000], ['min-180k', 180000, 180000], ['base-rate 200000', 200000, 200000], ['200k base, $2k a month stipend', 200000, 200000], ['170000 a year', 170000, 170000],
    ['-230000', 230000, null], ['- $230k', 230000, null], ['$-230k', 230000, null], ['\u2212230,000', 230000, null], ['$20,000/month', 20000, null],
    ['20000 / mo', 20000, null], ['150000/hr', 150000, null], ['90000 per hour', 90000, null], ['20,000 - 25,000 a month', 20000, null], ['15k monthly', 15000, null],
    ['15000 a week', 15000, null], ['20000 weekly', 20000, null], ['12000 daily', 12000, null], ['20000 hourly', 20000, null], ['$20k per day', 20000, null],
    ['80000 USD a month', 80000, null], ['$180,000 per year', 180000, 180000], ['£90k', null, null],
  ])('%j: %j before, %j now', (t, _before, now) => expect(minSalaryOf(t)).toBe(now));
});

describe('pass1', () => {
  it('drops what is not a single post', () => {
    const hs = [hit({ url: '' }), hit({ url: '   ' }), hit({ url: 'ftp://x.co/1' }), hit({ url: 'https://www.linkedin.com/jobs/search/' }), hit({ url: 'http://localhost/a' }), hit({ url: 'http://10.0.0.1/a' }), hit({ url: 'http://intranet/a' })];
    expect(pass1(hs, ctx()).map((d) => d?.reason)).toEqual(Array(7).fill('not_a_post'));
  });
  it('drops a repeat, keyed after normalising the URL', () => {
    const r = pass1([hit(), hit({ url: 'https://www.jobs.lever.co/acme/1/?utm_source=x' }), hit({ url: 'https://jobs.lever.co/acme/2' })], ctx());
    expect(r).toEqual([null, { reason: 'repeated', detail: null }, null]);
  });
  it('a hit dropped as not_remote or in_app still makes a later copy repeated', () => {
    const c = ctx({ inApp: new Map([[key(hit().url), 'Acme - Engineer']]) });
    expect(pass1([hit(), hit()], c)).toEqual([{ reason: 'in_app', detail: 'Acme - Engineer' }, { reason: 'repeated', detail: null }]);
  });
  it('in_app wins over seen, and its detail is the label', () => {
    const k = key(hit().url);
    expect(pass1([hit()], ctx({ inApp: new Map([[k, 'L']]), sticky: new Map([[k, 'x']]) }))).toEqual([{ reason: 'in_app', detail: 'L' }]);
  });
  it('seen carries the earlier drop\'s text', () =>
    expect(pass1([hit()], ctx({ sticky: new Map([[key(hit().url), 'Post is gone (HTTP 404)']]) }))).toEqual([{ reason: 'seen', detail: 'Post is gone (HTTP 404)' }]));
  it('not_remote only for remote-only', () => {
    const h = [hit({ workMode: 'Hybrid' }), hit({ url: 'https://a.co/2', workMode: 'On-site' }), hit({ url: 'https://a.co/3', workMode: 'Remote or hybrid' }), hit({ url: 'https://a.co/4', workMode: 'Remote' }), hit({ url: 'https://a.co/5' })];
    expect(pass1(h, ctx({ workMode: 'remote-only' }))).toEqual([{ reason: 'not_remote', detail: 'Hybrid' }, { reason: 'not_remote', detail: 'On-site' }, null, null, null]);
    expect(pass1(h, ctx({ workMode: 'remote-or-hybrid' }))).toEqual(Array(5).fill(null));
    expect(pass1(h, ctx())).toEqual(Array(5).fill(null));
  });
  it('pay: real ICF hit below a $170,000 minimum', () => {
    expect(pass1([hit({ company: 'ICF', salary: '$84,533.00/yr - $143,706.00/yr' })], ctx({ min: 170000 }))).toEqual([{ reason: 'pay', detail: 'Top $143,706, you want $170,000' }]);
  });
  it('pay survives when unread, hourly, other currency, no minimum, or any top reaches it', () => {
    const c = ctx({ min: 170000 });
    for (const s of ['USD 133k–200k', '$85/hr', '£80K-£100K', '$100K-$120K; competitive', 'L3: $100K; L4: $200K', null]) expect(pass1([hit({ salary: s })], c)).toEqual([null]);
    expect(pass1([hit({ salary: '$100K-$120K' })], ctx())).toEqual([null]);
    expect(pass1([hit({ salary: '$170K' })], c)).toEqual([null]);
  });
  it('pay needs every top below the minimum', () =>
    expect(pass1([hit({ salary: 'L3: $100K; L4: $120K' })], ctx({ min: 170000 }))).toEqual([{ reason: 'pay', detail: 'Top $120,000, you want $170,000' }]));
  it('order: not_remote before pay', () => {
    expect(pass1([hit({ workMode: 'Hybrid', salary: '$100K' })], ctx({ workMode: 'remote-only', min: 170000 }))[0]?.reason).toBe('not_remote');
  });
  it('one bad hit does not change its neighbours', () => {
    expect(pass1([hit({ url: 'nope' }), hit({ url: 'https://a.co/9' })], ctx())).toEqual([{ reason: 'not_a_post', detail: null }, null]);
  });
});

describe('hitRoleKey', () => {
  it('shares a key across suffix and tail', () => expect(hitRoleKey({ company: 'Datadog, Inc.', title: 'SRE' })).toBe(hitRoleKey({ company: 'Datadog (a company)', title: 'sre' })));
  it.each([null, '', '   ', 'Confidential', '(Stealth)'])('is null for company %j', (c) => expect(hitRoleKey({ company: c, title: 'SRE' })).toBeNull());
  it('is null for a blank title', () => expect(hitRoleKey({ company: 'Acme', title: ' ' })).toBeNull());
});

describe('pass2', () => {
  const h = (u: string, c: string | null, t = 'Engineer') => hit({ url: `https://a.co/${u}`, company: c, title: t });
  it('same role as an existing job', () => {
    const hs = [h('1', 'Acme')];
    expect(pass2(hs, [true], [true], new Map([[hitRoleKey(hs[0]) as string, 'Acme - Engineer (#4)']]))).toEqual([{ reason: 'same_role', detail: 'Acme - Engineer (#4)' }]);
  });
  it('the live copy survives, the dead copy of a role is never the winner (I12)', () => {
    const hs = [h('dead', 'ClickHouse', 'Full Stack'), h('live', 'ClickHouse', 'Full Stack')];
    expect(pass2(hs, [false, true], [false, true], new Map())).toEqual([null, null]);
  });
  it('a later copy of a role is dropped, detail names the first', () => {
    const hs = [h('1', 'Acme Inc', 'Engineer'), h('2', 'Acme', 'Engineer')];
    expect(pass2(hs, [true, true], [true, true], new Map())).toEqual([null, { reason: 'same_role', detail: 'Acme Inc - Engineer' }]);
  });
  it('an in_app hit (counts but not candidate) holds the role; it is not itself dropped', () => {
    const hs = [h('1', 'Acme'), h('2', 'Acme')];
    expect(pass2(hs, [true, true], [false, true], new Map())).toEqual([null, { reason: 'same_role', detail: 'Acme - Engineer' }]);
  });
  it('a holder dropped by pass 2 does not hold: the next copy is judged on its own', () => {
    const hs = [h('1', 'Acme'), h('2', 'Acme Inc'), h('3', 'ACME LLC')];
    expect(pass2(hs, [true, true, true], [true, true, true], new Map())).toEqual([null, { reason: 'same_role', detail: 'Acme - Engineer' }, { reason: 'same_role', detail: 'Acme - Engineer' }]);
  });
  it('a hit that did not count does not hold the role', () => {
    const hs = [h('1', 'Acme'), h('2', 'Acme')];
    expect(pass2(hs, [false, true], [false, true], new Map())).toEqual([null, null]);
  });
  it('a null key survives and never matches another null key', () => {
    const hs = [h('1', null), h('2', null)];
    expect(pass2(hs, [true, true], [true, true], new Map())).toEqual([null, null]);
  });
  it('different titles are different roles', () => {
    expect(pass2([h('1', 'Acme', 'A'), h('2', 'Acme', 'B')], [true, true], [true, true], new Map())).toEqual([null, null]);
  });
  it('non-candidates are left alone even if their role exists', () => {
    const hs = [h('1', 'Acme')];
    expect(pass2(hs, [true], [false], new Map([[hitRoleKey(hs[0]) as string, 'x']]))).toEqual([null]);
  });
});

describe('real search hits', () => {
  it('every real hit parses and pass1 reports one entry each', () => {
    const hits = SearchCall.parse({ hits: REAL_HITS }).hits;
    expect(pass1(hits, ctx()).length).toBe(hits.length);
  });
});

describe('schemas and copy', () => {
  const ok = { name: 'n', queries: '', sites: '', everyHours: null, cap: 10 };
  it('SearchInput accepts a valid input and rejects bad ones', () => {
    expect(SearchInput.safeParse(ok).success).toBe(true);
    for (const bad of [{ ...ok, name: '  ' }, { ...ok, cap: 0 }, { ...ok, cap: 26 }, { ...ok, cap: 1.5 }, { ...ok, everyHours: 5 }, { ...ok, extra: 1 }, { ...ok, queries: 'x'.repeat(2001) }, { ...ok, sites: 'x'.repeat(1001) }])
      expect(SearchInput.safeParse(bad).success).toBe(false);
    expect(SearchInput.parse({ ...ok, name: ' a ', everyHours: 168 }).name).toBe('a');
  });
  it.each(['in_app', 'not_remote', 'pay', 'gone', 'same_role'] as const)('copy.search.reason %s without a detail has no "null"', (r) => {
    const s = copy.search.reason(r, null);
    expect(s).not.toMatch(/null|\(\)|:\s*$/);
    expect(s.length).toBeGreaterThan(5);
  });
  // `passed` is the person's own "I do not want this one" (backlog 86), so no later search brings the link back.
  it('STICKY', () => expect(STICKY).toEqual(['gone', 'pay', 'not_remote', 'passed']));
  it.each([
    ['not_a_post', null, 'Not a single job post'], ['not_a_post', 'Private address', 'Private address'], ['repeated', null, 'Listed twice in this search'], ['in_app', 'A - B', 'Already in the app: A - B'], ['seen', null, 'Dropped by an earlier search'], ['seen', 'Post is gone (HTTP 404)', 'Dropped by an earlier search: Post is gone (HTTP 404)'],
    ['not_remote', 'Hybrid', 'Not remote (Hybrid)'], ['pay', 'Top $1, you want $2', 'Pay below your minimum (Top $1, you want $2)'], ['gone', 'HTTP 404', 'Post is gone (HTTP 404)'], ['same_role', 'A - B', 'Same role as A - B'], ['passed', null, 'Passed'],
  ] as const)('copy.search.reason %s', (r, d, text) => expect(copy.search.reason(r, d)).toBe(text));
});

describe('effectiveQueries', () => {
  it('uses the user queries, trimmed, when any survive', () => {
    expect(effectiveQueries([' design NYC '], 'x', undefined, ['NYC'])).toEqual(['design NYC']);
    expect(effectiveQueries([' design NYC ', '  ', ''], 'x', 'remote-only', ['NYC'])).toEqual(['design NYC']);
  });
  it('falls back to titles, work mode and locations, trimmed and with empties dropped', () => {
    expect(effectiveQueries(['  ', ''], 'Backend Engineer', 'remote-only', [' NYC ', ''])).toEqual(['Backend Engineer', 'remote-only', 'NYC']);
    expect(effectiveQueries([], 'Backend Engineer', undefined, [' NYC '])).toEqual(['Backend Engineer', 'NYC']);
  });
  it('is empty when every part is empty or whitespace', () => {
    expect(effectiveQueries(['', '  '], '', undefined, ['  '])).toEqual([]);
    expect(effectiveQueries([], '', '', [])).toEqual([]);
  });
  it('trims without mangling the parts it keeps', () => {
    expect(effectiveQueries([' $foo | [bar]* -baz\t'], 'x', undefined, [])).toEqual(['$foo | [bar]* -baz']);
    expect(effectiveQueries([], ' $[foo]*\n', ' -bar ', [' NYC | baz '])).toEqual(['$[foo]*', '-bar', 'NYC | baz']);
  });
});

describe('prompts.search', () => {
  const base = { queries: [], sites: [], titles: 'Senior engineer', locations: ['US'], workMode: 'remote-only', today: '2026-11-28', windowStart: '2026-11-26' };
  it('says today, the cap, the fields, and not to open pages', () => {
    const p = prompts.search({ ...base, queries: ['a b', 'c'], sites: ['lever.co'] });
    for (const s of ['Today is 2026-11-28.', 'up to 25', 'individual post', 'null when not shown', 'Do not open the pages', 'Do not judge fit', 'a b', 'c', 'Prefer posts on: lever.co']) expect(p).toContain(s);
  });
  it('falls back to titles, work mode and locations; no sites line', () => {
    const p = prompts.search(base);
    expect(p).toContain('Senior engineer remote-only US');
    expect(p).not.toContain('Prefer posts on');
  });
});

it('pass1: a known post is known_post after in_app, before seen', () => {
  const [a, b] = [key('https://a.example/1'), key('https://b.example/2')];
  const c = ctx({ inApp: new Map([[a, 'A']]), known: new Map([[a, 'X'], [b, 'Acme - Engineer']]), sticky: new Map([[b, 'Pay below']]) });
  expect(pass1([hit({ url: 'https://a.example/1' }), hit({ url: 'https://b.example/2' })], c)).toEqual([{ reason: 'in_app', detail: 'A' }, { reason: 'known_post', detail: 'Acme - Engineer' }]);
});
