import { isLinkedinUrl, leadingUrl, stripTracking, urlKey } from './url-key';

const LI = { key: 'linkedin:4087731266', canonicalUrl: 'https://www.linkedin.com/jobs/view/4087731266/' };
const same: [string, string | typeof LI][] = [
  ['https://www.linkedin.com/jobs/view/4087731266/', LI],
  ['https://linkedin.com/jobs/view/senior-engineer-at-acme-4087731266?trk=x', LI],
  ['https://www.linkedin.com/jobs/collections/recommended/?currentJobId=4087731266', LI],
  ['https://www.linkedin.com/comm/jobs/view/4087731266', LI],
  ['https://www.linkedin.com/jobs/view/4087731266/?currentJobId=456', LI],
  ['https://www.linkedin.com/jobs/view/4087731266?currentJobId=456', LI],
  ['https://www.linkedin.com/jobs/view/senior-x-4087731266/?currentJobId=456', LI],
  ['https://www.linkedin.com/jobs/search/?currentJobId=4087731266', LI],
  ['https://jobs.lever.co/acme/abc/apply', 'https://jobs.lever.co/acme/abc'],
  ['https://jobs.ashbyhq.com/x/y/application', 'https://jobs.ashbyhq.com/x/y'],
  ['https://www.example.com/job?b=2&a=1&utm_source=z&gh_src=q#top', 'https://example.com/job?a=1&b=2'],
];

describe('urlKey', () => {
  it.each(same)('%s', (raw, want) => {
    const got = urlKey(raw);
    if (typeof want === 'string') expect(got).toMatchObject({ key: (urlKey(want) as { key: string }).key });
    else expect(got).toEqual(want);
  });

  it.each([
    ['https://example.com/job?id=1', 'https://example.com/job?id=2'],
    ['https://example.com/job?gh_jid=1', 'https://example.com/job?gh_jid=2'],
    ['https://example.com/a', 'https://example.com/a/b'],
  ])('different: %s vs %s', (a, b) => {
    const [ka, kb] = [urlKey(a), urlKey(b)];
    if (!('key' in ka) || !('key' in kb)) throw new Error('expected valid keys');
    expect(ka.key).not.toBe(kb.key); // the key, not the whole result: canonicalUrl always differs
  });

  it.each([
    'https://www.linkedin.com/jobs/search?keywords=x',
    'https://www.linkedin.com/in/someone',
    'https://www.linkedin.com/in/someone?currentJobId=123',
    'https://www.linkedin.com/jobs/view/abc',
    'https://www.linkedin.com/jobs/search?currentJobId=abc',
    'https://www.linkedin.com/jobs/search?keywords=x&UTM_source=1',
    'https://linkedin.com:8080/jobs/search?keywords=x',
    'https://uk.linkedin.com/in/someone',
    'not a url',
    'ftp://x/y',
  ])('invalid: %s', (raw) => {
    expect(urlKey(raw)).toEqual({ invalid: true });
  });

  it('LinkedIn with a port or subdomain is still LinkedIn', () => {
    expect(urlKey('https://linkedin.com:8080/jobs/view/4087731266')).toEqual(LI);
    expect(urlKey('https://uk.linkedin.com/jobs/view/4087731266/')).toEqual(LI);
  });

  it('a trailing-dot LinkedIn host is still LinkedIn', () => {
    expect(urlKey('https://linkedin.com./jobs/view/4087731266')).toEqual(LI);
    expect(urlKey('https://www.linkedin.com./jobs/view/4087731266/')).toEqual(LI);
    expect(urlKey('https://www.linkedin.com./in/someone')).toEqual({ invalid: true });
  });

  it('tracking params match case-insensitively', () => {
    expect(urlKey('https://example.com/job?UTM_Source=1&Ref=2&a=1')).toMatchObject({ key: 'example.com/job?a=1' });
  });

  it('non-LinkedIn canonicalUrl is the trimmed original URL', () => {
    for (const raw of ['https://www.example.com/job/apply?utm_source=z&b=2&a=1#top', 'http://Jobs.Example.com:8080/x/']) {
      expect(urlKey(`  ${raw}\n`)).toMatchObject({ canonicalUrl: raw });
    }
  });

  it('a trailing-dot host keys like the same host without it, port or www included; another host stays apart', () => {
    const k = (u: string) => (urlKey(u) as { key: string }).key;
    expect(k('https://jobs.lever.co./x')).toBe(k('https://jobs.lever.co/x'));
    expect(k('https://www.example.com.:8080/x')).toBe('example.com:8080/x');
    expect(k('https://jobs.lever.co.x/x')).not.toBe(k('https://jobs.lever.co/x'));
  });

  it('key keeps non-default port, drops scheme', () => {
    expect(urlKey('http://Jobs.Example.com:8080/x/')).toMatchObject({ key: 'jobs.example.com:8080/x' });
  });
});

describe('isLinkedinUrl', () => {
  it.each([
    ['https://www.linkedin.com/in/ann/', true],
    ['http://LinkedIn.com/in/ann', true],
    ['  https://de.linkedin.com/in/ann  ', true],
    ['https://evillinkedin.com/in/ann', false],
    ['https://linkedin.com.evil.io/in/ann', false],
    ['javascript://www.linkedin.com/%0Aalert(1)', false],
    ['file://www.linkedin.com/etc/passwd', false],
    ['https://linkedin.com./in/ann', true],
    ['https://www.linkedin.com./in/ann', true],
    ['https://linkedin.com.evil.io./in/ann', false],
    ['not a url', false],
  ])('%s -> %s', (url, want) => {
    expect(isLinkedinUrl(url)).toBe(want);
  });
});

describe('leadingUrl', () => {
  it.each([
    ['https://acme.co.uk', 'https://acme.co.uk'],
    ['  HTTP://X.COM/a (what the page shows)', 'HTTP://X.COM/a'],
    ['https://acme.co.uk,', 'https://acme.co.uk'],
    ['https://x.com/a).', 'https://x.com/a'],
    ['https://x.com/a;:!?', 'https://x.com/a'],
    ['https://x.com/a]', 'https://x.com/a'],
    ['https://en.wikipedia.org/wiki/Foo_(bar)', 'https://en.wikipedia.org/wiki/Foo_(bar)'],
    ['https://en.wikipedia.org/wiki/Foo_(bar)).', 'https://en.wikipedia.org/wiki/Foo_(bar)'],
    ['<https://y.com>', 'https://y.com'],
    ['(https://z.com)', 'https://z.com'],
    ['(https://en.wikipedia.org/wiki/Foo_(bar))', 'https://en.wikipedia.org/wiki/Foo_(bar)'],
    ['https://x.com/$HOME|[x]*-y', 'https://x.com/$HOME|[x]*-y'],
    ['https://x.com/a\nsecond line', 'https://x.com/a'],
  ])('%j leads with %j', (entry, url) => expect(leadingUrl(entry)).toBe(url));

  it.each([
    'javascript:alert(1)', 'see https://x.com', '-https://x.com', '((https://x.com)', '<<https://x.com>', '[https://md.com](https://md.com)',
    'https://', 'https://.', 'https://),', 'ftp://x.com', '', '$ | [ * -',
  ])('%j has no leading URL', (entry) => expect(leadingUrl(entry)).toBeUndefined());

  it.each([['dots', '.'], ['closing parens', ')'], ['angle brackets', '>']])('a URL ending in 100,000 %s is cut in under 50 ms', (_l, c) => {
    const t = performance.now();
    expect(leadingUrl(`https://x.com/a${c.repeat(100_000)}`)).toBe('https://x.com/a');
    expect(performance.now() - t).toBeLessThan(50);
  });
});

describe('urlKey never collides with a hand key', () => {
  it.each(['http://hand:1', 'http://x/#hand', 'https://www.linkedin.com/jobs/view/1', 'https://bücher.de/j', 'HTTP://A.COM/%23'])('%s', (u) => {
    const k = urlKey(u);
    if (!('invalid' in k)) expect(k.key.startsWith('#')).toBe(false);
  });
});

describe('urlKey: a hash route is part of the key', () => {
  const key = (u: string) => {
    const k = urlKey(u);
    if (!('key' in k)) throw new Error('expected a valid key');
    return k.key;
  };
  const bare = key('https://acme.com/careers');

  it('two hash routes give two keys', () => {
    expect(key('https://acme.com/careers#/job/123')).not.toBe(key('https://acme.com/careers#/job/456'));
    expect(key('https://acme.com/careers#/job/123')).not.toBe(bare);
  });
  it('#/x and #/x/ give one key', () => expect(key('https://acme.com/c#/x/')).toBe(key('https://acme.com/c#/x')));
  it('#/x/apply and #/x/application give the #/x key', () => {
    expect(key('https://acme.com/c#/x/apply')).toBe(key('https://acme.com/c#/x'));
    expect(key('https://acme.com/c#/x/application/')).toBe(key('https://acme.com/c#/x'));
  });
  it('other fragments collapse to no fragment', () => {
    for (const h of ['#section', '#apply', '#top', '#', '#:~:text=Engineer']) expect(key(`https://acme.com/careers${h}`)).toBe(bare);
  });
  it('#!/x and #/x are one key, and a bare "#/" adds nothing', () => {
    expect(key('https://acme.com/c#!/x')).toBe(key('https://acme.com/c#/x'));
    expect(key('https://acme.com/c#!/x')).not.toBe(key('https://acme.com/c'));
    expect(key('https://acme.com/c#/')).toBe(key('https://acme.com/c'));
  });
  it('case of the route is kept', () => expect(key('https://acme.com/c#/Job/A')).not.toBe(key('https://acme.com/c#/job/a')));
  it('query plus route', () => {
    expect(key('https://acme.com/c?b=2&a=1&utm_source=z#/job/1')).toBe(key('https://acme.com/c?a=1&b=2#/job/1'));
    expect(key('https://acme.com/c?a=1#/job/1')).not.toBe(key('https://acme.com/c?a=1#/job/2'));
    expect(key('https://acme.com/c?a=1#/job/1')).not.toBe(key('https://acme.com/c?a=1'));
  });
  it('a tracking parameter inside the route is dropped', () =>
    expect(key('https://acme.com/c#/job/1?utm_source=linkedin')).toBe(key('https://acme.com/c#/job/1')));
  it('the route query is sorted, and a route path before it is still trimmed', () => {
    expect(key('https://acme.com/c#/job/1?b=2&a=1')).toBe(key('https://acme.com/c#/job/1?a=1&b=2'));
    expect(key('https://acme.com/c#/job/1/apply?a=1&utm_x=2')).toBe(key('https://acme.com/c#/job/1?a=1'));
    expect(key('https://acme.com/c#/job/1?a=1')).not.toBe(key('https://acme.com/c#/job/1?a=2'));
  });
  it('a root route that carries only a query keeps the query', () => {
    expect(key('https://acme.com/careers#/?id=1')).not.toBe(key('https://acme.com/careers#/?id=2'));
    expect(key('https://acme.com/careers#/?id=1')).not.toBe(bare);
    expect(key('https://acme.com/careers#/apply?id=3')).not.toBe(key('https://acme.com/careers#/apply?id=4'));
  });
  it('a root route whose only param is dropped is the bare page', () => expect(key('https://acme.com/careers#/?utm_source=x')).toBe(bare));
  it('a LinkedIn URL with a fragment is unchanged', () => {
    expect(urlKey('https://www.linkedin.com/jobs/view/4087731266/#/x')).toEqual(LI);
    expect(urlKey('https://www.linkedin.com/jobs/view/4087731266/#!/x')).toEqual(LI);
  });
});


describe('stripTracking', () => {
  it.each([
    ['https://boards.greenhouse.io/acme/jobs/1?gh_src=x&utm_source=li&utm_medium=social', 'https://boards.greenhouse.io/acme/jobs/1'],
    ['https://example.com/job?id=7&utm_campaign=z&ref=feed', 'https://example.com/job?id=7&ref=feed'],
    ['https://acme.com/careers?ref=JOB-42&source=x&src=y', 'https://acme.com/careers?ref=JOB-42&source=x&src=y'], // a job id on some sites
    ['https://example.com/s?q=a%20b&t=~!*()&utm_medium=z', 'https://example.com/s?q=a%20b&t=~!*()'], // kept params keep their bytes
    ['https://example.com/j?UTM_Source=x&id=1&TRK=y', 'https://example.com/j?id=1'],
    ['https://example.com/x?#f', 'https://example.com/x?#f'], // nothing tracked: every byte kept, a lone ? included
    ['https://example.com/x?a=1&&b=2', 'https://example.com/x?a=1&&b=2'],
    ['https://example.com/j?utm_source=x&utm_medium=y', 'https://example.com/j'],
    ['https://example.com/#/job/1?utm_source=x', 'https://example.com/#/job/1?utm_source=x'], // a hash route is not the query
    ['https://www.linkedin.com/jobs/view/4087731266/?trk=public_jobs&refId=abc', 'https://www.linkedin.com/jobs/view/4087731266/?refId=abc'],
    ['https://example.com/job?b=2&a=1#apply', 'https://example.com/job?b=2&a=1#apply'], // nothing to drop: unchanged, order kept
    ['  https://example.com/job?utm_x=1  ', 'https://example.com/job'],
    ['not-a-url', 'not-a-url'],
    ['mailto:a@b.c?utm_source=x', 'mailto:a@b.c?utm_source=x'],
  ])('%s', (raw, want) => expect(stripTracking(raw)).toBe(want));

  it('keeps the url key: a stripped link is the same job', () => {
    const raw = 'https://www.example.com/job?b=2&a=1&utm_source=z&gh_src=q';
    expect(urlKey(stripTracking(raw))).toMatchObject({ key: (urlKey(raw) as { key: string }).key });
  });
});
