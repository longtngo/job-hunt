import { isLinkedinUrl, leadingUrl, urlKey } from './url-key';

const LI = { key: 'linkedin:4087731266', canonicalUrl: 'https://www.linkedin.com/jobs/view/4087731266/' };
const same: [string, string | typeof LI][] = [
  ['https://www.linkedin.com/jobs/view/4087731266/', LI],
  ['https://linkedin.com/jobs/view/senior-engineer-at-acme-4087731266?trk=x', LI],
  ['https://www.linkedin.com/jobs/collections/recommended/?currentJobId=4087731266', LI],
  ['https://www.linkedin.com/comm/jobs/view/4087731266', LI],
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
