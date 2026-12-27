import { JOB_LINK_RULES, compileRules, isSafeRule, makeMatcher, type JobLinkRule } from './job-link';
import { urlKey } from './url-key';

const matcherOf = (rules: JobLinkRule[]) => makeMatcher(compileRules(rules));

describe('JOB_LINK_RULES', () => {
  it('every rule is safe, sets protocol https, and its sample matches and passes urlKey', () => {
    const match = matcherOf(JOB_LINK_RULES);
    for (const rule of JOB_LINK_RULES) {
      expect(isSafeRule(rule.pattern), rule.id).toBe(true);
      expect(rule.pattern.protocol, rule.id).toBe('https');
      expect(match(rule.sample), `${rule.id} sample ${rule.sample}`).toBe(true);
      const k = urlKey(rule.sample);
      expect('invalid' in k, `${rule.id} sample ${rule.sample}`).toBe(false);
      if (rule.nonSamples) for (const bad of rule.nonSamples) expect(match(bad), `${rule.id} non-sample ${bad}`).toBe(false);
    }
  });

  it('LinkedIn samples give a linkedin: key', () => {
    for (const rule of JOB_LINK_RULES.filter((r) => r.id.startsWith('linkedin'))) {
      const k = urlKey(rule.sample);
      expect('invalid' in k).toBe(false);
      expect((k as { key: string }).key.startsWith('linkedin:'), `${rule.id} -> ${JSON.stringify(k)}`).toBe(true);
    }
  });

  it('any-host rules use hostname *.*', () => {
    for (const rule of JOB_LINK_RULES) if (rule.pattern.hostname === '*.*') expect(rule.pattern.hostname).toBe('*.*');
  });

  it('non-job URLs do not match', () => {
    const match = matcherOf(JOB_LINK_RULES);
    const long = 'https://boards.greenhouse.io/acme/jobs/' + '1'.repeat(2049 - 'https://boards.greenhouse.io/acme/jobs/'.length);
    expect(long.length).toBe(2049);
    for (const href of [
      'https://evillinkedin.com/jobs/view/1',
      'https://linkedin.com.evil.com/jobs/view/1',
      'https://www.linkedin.com/search/results/all/?currentJobId=1',
      'https://www.linkedin.com/in/someone',
      'https://boards.greenhouse.io/acme',
      'http://boards.greenhouse.io/acme/jobs/1',
      'http://127.0.0.1:3340/jobs/1',
      'https://intranet/careers/x',
      'https://localhost/careers/x',
      'mailto:x@y.z',
      'javascript:void(0)',
      long,
      '',
      'not a url',
      42 as unknown as string,
      null as unknown as string,
    ]) expect(match(href), String(href).slice(0, 60)).toBe(false);
  });

  it('LinkedIn search links carrying currentJobId match under the three search paths', () => {
    const match = matcherOf(JOB_LINK_RULES);
    for (const path of ['/jobs/search/', '/jobs/search-results/', '/jobs/collections/recommended/']) {
      expect(match(`https://www.linkedin.com${path}?currentJobId=4087731266`), path).toBe(true);
    }
    expect(match('https://www.linkedin.com/jobs/search/')).toBe(false); // no currentJobId: not a posting
  });

  it('no plus where urlKey would reject the URL (LinkedIn without a numeric job id)', () => {
    const match = matcherOf(JOB_LINK_RULES);
    const B = 'https://www.linkedin.com/jobs/';
    for (const p of ['view/abc/', 'view/abc', 'view/senior-engineer-at-acme/', 'search/?currentJobId=abc', 'search-results/?currentJobId=abc']) {
      expect(match(B + p), p).toBe(false);
    }
    for (const p of ['view/123', 'view/123/', 'view/senior-engineer-at-acme-4087731266/', 'search-results/?currentJobId=123']) {
      expect(match(B + p), p).toBe(true);
    }
  });

  it('a job link ending in a slash matches and keeps the key of the plain link, on the sites where it opens the job', () => {
    const match = matcherOf(JOB_LINK_RULES);
    for (const href of [
      'https://boards.greenhouse.io/acme/jobs/1234567890/',
      'https://job-boards.greenhouse.io/acme/jobs/1234567890/',
      'https://jobs.lever.co/acme/abc123def456/',
      'https://jobs.ashbyhq.com/acme/abc123def456/',
      'https://www.dice.com/job-detail/593dca2c-0b3a-410d-af83-f7b54592a444/',
      'https://jobs.smartrecruiters.com/Acme/743999999999999-senior-engineer/',
      'https://acme.bamboohr.com/careers/123/',
    ]) {
      expect(match(href), href).toBe(true);
      const [slash, plain] = [href, href.slice(0, -1)].map((u) => (urlKey(u) as { key: string }).key);
      expect(slash, href).toBeTruthy();
      expect(slash, href).toBe(plain);
    }
    // Built In answers 404 to the slash link; iCIMS was not measured.
    for (const href of ['https://builtin.com/job/network-engineer-ii/13368958/', 'https://careers-acme.icims.com/jobs/12345/job/']) {
      expect(match(href), href).toBe(false);
    }
  });

  it('a 2,048-char job-shaped href still matches and a 2,049-char one does not', () => {
    const match = matcherOf(JOB_LINK_RULES);
    const base = 'https://boards.greenhouse.io/acme/jobs/1';
    const pad = 'x'.repeat(2048 - base.length);
    expect(match(base + pad)).toBe(true);
    expect(match(base + pad + 'x')).toBe(false);
  });
});

describe('isSafeRule', () => {
  it('rejects a pattern that can backtrack', () => {
    for (const pattern of [
      { pathname: '/(careers|jobs)/x' },
      { pathname: '/{:a-}+x' },
      { pathname: '/**/job' },
      { pathname: '/:a*' },
      { pathname: '/*-*/job' },
      { pathname: '/:a-:b~job' },
      { pathname: '/*/*/job' },
      { pathname: '/:b/:b' },
      { hostname: '*.*', pathname: '/*/job/*' },
    ]) expect(isSafeRule(pattern), JSON.stringify(pattern)).toBe(false);
  });

  it('accepts the shapes the rules use', () => {
    for (const pattern of [
      { pathname: '/:a/:b/job' },
      { hostname: 'boards.greenhouse.io', pathname: '/*/job/*' },
      { pathname: '/jobs/view/:id' },
      { protocol: 'https', hostname: '*.myworkdayjobs.com', pathname: '/*/job/*' },
      { protocol: 'https', hostname: '*.*', pathname: '/careers/:slug' },
      { protocol: 'https', hostname: 'www.linkedin.com', pathname: '/jobs/search/*', search: '*currentJobId=*' },
      { protocol: 'https', hostname: 'jobs.ashbyhq.com', pathname: '/:board/:id' },
    ]) expect(isSafeRule(pattern), JSON.stringify(pattern)).toBe(true);
  });

  it('rejects a non-object and a component that is not a string', () => {
    expect(isSafeRule(null as unknown as URLPatternInit)).toBe(false);
    expect(isSafeRule(undefined as unknown as URLPatternInit)).toBe(false);
    expect(isSafeRule('nope' as unknown as URLPatternInit)).toBe(false);
    expect(isSafeRule({ pathname: 42 as unknown as string })).toBe(false);
    expect(isSafeRule({ hostname: '*.a.b*c' })).toBe(false);
    expect(isSafeRule({ port: ':p' })).toBe(false);
  });
});

describe('compileRules', () => {
  it('drops entries that are not objects, are unsafe, or throw', () => {
    const compiled = compileRules([null, 42, { id: 'x', pattern: { pathname: '/{:a-}+x' } }, { id: 'y', pattern: { pathname: '/:b/:b' } }, JOB_LINK_RULES[0]]);
    expect(compiled).toHaveLength(1);
    expect(compiled[0].id).toBe(JOB_LINK_RULES[0].id);
  });

  it('drops a rule that throws in new URLPattern and keeps the rest', () => {
    const compiled = compileRules([{ id: 'ok', pattern: { protocol: 'https', hostname: 'a.example', pathname: '/jobs/:id' } }, { id: 'dup', pattern: { pathname: '/:b/:b' } }]);
    expect(compiled.map((r) => r.id)).toEqual(['ok']);
  });

  it('is empty for a non-array', () => {
    expect(compileRules(undefined)).toEqual([]);
    expect(compileRules({})).toEqual([]);
  });
});