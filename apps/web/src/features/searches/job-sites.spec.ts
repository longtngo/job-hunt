import { describe, expect, it } from 'vitest';
import { ANY_SEARCH, FIELDS, JOB_SITES, REGIONS, addSites, inTab, siteAdded, suggestSites } from './job-sites';

const PROD = 'Staff Software Engineer TypeScript NestJS React remote US\nStaff Engineer AI agents LLM platform remote US';
const f = (t: string) => suggestSites(t).fields as string[];
const r = (t: string) => suggestSites(t).regions as string[];
const doms = (t: string, l?: string[]) => suggestSites(t, l).boards.map((b) => b.domain);

describe('catalog', () => {
  it('I1 no blocked host; every row probed', () => {
    const blocked = ['indeed.com', 'glassdoor.com', 'joinhandshake.com', 'flexjobs.com', 'upwork.com', 'stackoverflow.com', 'hired.com', 'angel.co', 'otta.com'];
    for (const s of JOB_SITES) {
      expect(blocked.some((b) => s.domain === b || s.domain.endsWith('.' + b))).toBe(false);
      expect(s.probed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
  it('I4 ANY_SEARCH order', () => {
    expect(ANY_SEARCH.map((s) => s.domain)).toEqual(['linkedin.com', 'greenhouse.io', 'jobs.lever.co', 'jobs.ashbyhq.com', 'apply.workable.com', 'myworkdayjobs.com']);
  });
  it('I5 domains unique and well formed', () => {
    const d = JOB_SITES.map((s) => s.domain);
    expect(new Set(d).size).toBe(d.length);
    for (const x of d) expect(x).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
  });
  it('I9 every key has a row', () => {
    for (const k of Object.keys(FIELDS)) expect(JOB_SITES.some((s) => (s.fields as string[]).includes(k))).toBe(true);
    for (const k of Object.keys(REGIONS)) expect(JOB_SITES.some((s) => (s.regions as string[] | undefined)?.includes(k))).toBe(true);
  });
});

describe('addSites / siteAdded', () => {
  it('I2 length bound', () => {
    const a = addSites('a'.repeat(991), ['dice.com']);
    expect(a.sites.length).toBe(1000);
    expect(a.full).toBe(false);
    expect(addSites('a'.repeat(992), ['dice.com'])).toEqual({ sites: 'a'.repeat(992), full: true });
    const b = addSites('a'.repeat(964), ['x'.repeat(44) + '.com', 'dice.com']);
    expect(b.sites.endsWith('\ndice.com')).toBe(true);
    expect(b.full).toBe(true);
    expect(addSites('', ['dice.com']).sites).toBe('dice.com');
    expect(addSites('dice.com\n', ['jobs.lever.co']).sites).toBe('dice.com\njobs.lever.co');
  });
  it('I3 covered forms', () => {
    for (const s of ['greenhouse.io', 'boards.greenhouse.io', 'https://www.Greenhouse.io/acme', 'greenhouse.io:443', 'greenhouse.io.', 'site:greenhouse.io', 'site: greenhouse.io', '*.greenhouse.io', 'lever.co\r\ngreenhouse.io\r\n', 'dice.com, greenhouse.io', 'dice.com;greenhouse.io', '  greenhouse.io  ']) {
      expect(siteAdded(s, 'greenhouse.io'), s).toBe(true);
    }
    for (const s of ['io', '', 'lever.co', 'mygreenhouse.io']) expect(siteAdded(s, 'greenhouse.io'), s).toBe(false);
    expect(siteAdded('greenhouse.io', 'job-boards.greenhouse.io')).toBe(true);
    expect(addSites('greenhouse.io', ['greenhouse.io'])).toEqual({ sites: 'greenhouse.io', full: false });
  });
  it('skips duplicates inside one call', () => {
    expect(addSites('', ['dice.com', 'dice.com']).sites).toBe('dice.com');
  });
});

describe('matching', () => {
  const has = (t: string, k: 'fields' | 'regions', v: string) => (suggestSites(t)[k] as string[]).includes(v);
  it('I6 must not match', () => {
    expect(has('Staff engineer in Berlin', 'regions', 'india')).toBe(false);
    expect(has('I can do it', 'regions', 'canada')).toBe(false);
    expect(has('use React', 'regions', 'us')).toBe(false);
    expect(has('help us build', 'regions', 'us')).toBe(false);
    for (const t of ['not remote', 'no remote', 'not-remote']) expect(has(t, 'fields', 'remote')).toBe(false);
    expect(has('Server engineer', 'fields', 'hospitality')).toBe(false);
    expect(has('data scientist', 'fields', 'science')).toBe(false);
    expect(has('remote uk', 'regions', 'uk')).toBe(false);
  });
  it('I6 must match', () => {
    const p = suggestSites(PROD);
    expect(p.fields).toEqual(expect.arrayContaining(['tech', 'remote']));
    expect(p.regions).toContain('us');
    expect(has('Backend engineer Reno remote', 'fields', 'remote')).toBe(true);
    expect(has('remote U.S.', 'regions', 'us')).toBe(true);
    expect(has('remote UK', 'regions', 'uk')).toBe(true);
    for (const t of ['Kỹ sư phần mềm Hà Nội', 'Lập trình viên Đà Nẵng']) {
      expect(has(t, 'fields', 'tech'), t).toBe(true);
      expect(has(t, 'regions', 'vietnam'), t).toBe(true);
    }
    expect(suggestSites('Engineer Munich').regions).toEqual(expect.arrayContaining(['germany', 'europe']));
  });
  it('I7 no foreign-region board', () => {
    for (const t of ['Pastry chef Lyon', 'Registered nurse Toronto']) {
      const res = suggestSites(t);
      for (const b of res.boards) {
        expect(!b.regions || b.regions.some((x) => res.regions.includes(x)), `${t}: ${b.domain}`).toBe(true);
        expect(b.regions).not.toContain('us');
      }
    }
  });
  it('I8 one board per matched field, max 5', () => {
    const p = suggestSites(PROD).boards;
    expect(p.some((b) => b.fields.includes('remote'))).toBe(true);
    expect(p.some((b) => b.fields.includes('tech'))).toBe(true);
    const c = suggestSites('Crypto game designer').boards;
    for (const k of ['crypto', 'gamedev', 'design'] as const) expect(c.some((b) => b.fields.includes(k)), k).toBe(true);
    expect(c.length).toBeLessThanOrEqual(5);
  });
  it('keeps ANY_SEARCH out of boards, caps at 5, and prefers the site matching more fields', () => {
    expect(suggestSites('startup software engineer').boards.map((b) => b.domain)).not.toContain('jobs.ashbyhq.com');
    expect(suggestSites(PROD).boards.length).toBe(5);
    expect(new Set(suggestSites(PROD).boards).size).toBe(5);
    expect(suggestSites('software engineer nonprofit').boards[0].domain).toBe('techjobsforgood.com');
  });
  it('reports missing only among the first 5 matched fields', () => {
    const res = suggestSites('remote startup software engineer designer crypto game nurse');
    expect(res.fields.length).toBe(7);
    expect(res.missing).toEqual([]);
    expect(res.boards.length).toBeLessThanOrEqual(5);
  });
  it('I10 profile locations add regions', () => {
    const res = suggestSites('Registered nurse', ['Chicago']);
    expect(res.regions).toContain('us');
    expect(res.boards.some((b) => b.fields.includes('healthcare'))).toBe(true);
  });
  it('reports a field with no qualifying board, and fills with the region general board', () => {
    const res = suggestSites('Registered nurse Toronto');
    expect(res.missing).toEqual(['healthcare']);
    expect(res.boards.map((b) => b.domain)).toContain('jobbank.gc.ca');
  });
  it('where is the most specific searched region', () => {
    expect(suggestSites('Nurse Berlin').where).toBe('germany');
    expect(suggestSites('Nurse Paris').where).toBe('europe');
    expect(suggestSites('Nurse London').where).toBe('uk');
    expect(suggestSites('Nurse').where).toBeUndefined();
  });
  it('nothing matched gives no boards', () => {
    expect(suggestSites('zzz')).toEqual({ fields: [], regions: [], where: undefined, boards: [], missing: [] });
  });
});

describe('fields, regions and boards', () => {
  it('tech needs a software context', () => {
    for (const t of ['Mechanical engineer Chicago', 'Civil engineer London', 'Chemical engineer Houston']) expect(f(t), t).not.toContain('tech');
    for (const t of ['Software engineer', 'Backend engineer', 'Data engineer', 'Staff Engineer AI agents LLM platform', 'Senior frontend engineer']) expect(f(t), t).toContain('tech');
  });
  it('us covers cities and capital state codes', () => {
    for (const t of ['Software engineer NYC', 'Engineer in Austin, TX', 'Washington DC policy analyst', 'Engineer Houston', 'Engineer Charlotte NC', 'Engineer San Jose', 'Engineer Dallas', 'Engineer Bay Area', 'Nurse, OR']) expect(r(t), t).toContain('us');
    for (const t of ['use React', 'I can do it', 'remote OR hybrid', 'I CAN do it']) expect(r(t), t).not.toContain('us');
    expect(doms('federal policy analyst DC')).toContain('usajobs.gov');
  });
  it('remote boards need remote searched', () => {
    const remote = ['weworkremotely.com', 'remoteok.com', 'workingnomads.com', 'remote.co', 'jobicy.com'];
    for (const t of ['Senior frontend engineer Toronto', 'Data engineer Berlin']) for (const d of remote) expect(doms(t), t).not.toContain(d);
    expect(doms('Data engineer remote')).toContain('weworkremotely.com');
  });
  it('national boards beat regional company-page rows', () => {
    expect(doms('ICU nurse London')).toContain('reed.co.uk');
    const k = doms('Software engineer Köln');
    expect(k.includes('stepstone.de') || k.includes('arbeitsagentur.de')).toBe(true);
  });
  it('keyword fixes', () => {
    expect(f('Cook County nurse')).not.toContain('hospitality');
    expect(f('Line cook Chicago')).toContain('hospitality');
    expect(f('Systems design')).not.toContain('design');
    for (const t of ['UX designer', 'Graphic design', 'Product design lead']) expect(f(t), t).toContain('design');
    for (const t of ['Teaching assistant', 'Math tutor', 'Lecturer', 'Professor', 'Instructor']) expect(f(t), t).toContain('education');
  });
});

describe('state codes and developer titles', () => {
  it('ordinary capitals are not states', () => {
    for (const t of ['MA in economics', 'Barista at Joe & CO', 'PA system', 'WA state', 'CO-FOUNDER', 'Engineer, CO-FOUNDER']) expect(r(t), t).not.toContain('us');
    for (const t of ['Engineer in Austin, TX', 'Charlotte, NC', 'Nurse, OR', 'Nurse, CO', 'Software engineer NY', 'policy analyst DC', 'Nurse NJ']) expect(r(t), t).toContain('us');
  });
  it('developer is tech except business, real estate, property', () => {
    for (const t of ['Java developer', 'iOS developer', 'Engineer OR developer']) expect(f(t), t).toContain('tech');
    for (const t of ['Business developer', 'Real estate developer', 'Property developer']) expect(f(t), t).not.toContain('tech');
  });
});

describe('latam, europe and software titles', () => {
  it('Latin, South and Central America are latam, not us', () => {
    for (const t of ['Software engineer Latin America', 'Remote developer South America', 'Engineer Central America', 'Latin American developer']) {
      expect(r(t), t).toContain('latam');
      expect(r(t), t).not.toContain('us');
    }
    for (const t of ['Engineer North America', 'Engineer United States', 'American engineer', 'Engineer America']) expect(r(t), t).toContain('us');
  });
  it('European countries and EMEA are europe', () => {
    for (const t of ['Software engineer France', 'Nurse Spain', 'Engineer Netherlands', 'Engineer Czech Republic', 'Engineer Switzerland']) expect(r(t), t).toContain('europe');
    expect(suggestSites('Software engineer France').boards.map((b) => b.domain)).toContain('welcometothejungle.com');
    expect(r('Remote EMEA')).toContain('europe');
    expect(r('remote emea')).not.toContain('europe');
  });
  it('more software titles are tech; other engineers are not', () => {
    for (const t of ['Data scientist', 'Data analyst', 'iOS engineer', 'Android engineer', 'QA engineer', 'Test engineer', 'Testing engineer', 'Java engineer', 'Golang engineer', 'Go engineer', 'Python engineer', 'Rust engineer', 'C++ engineer', 'C# engineer', '.NET developer', '.NET engineer', 'Ruby engineer', 'PHP engineer', 'Kotlin engineer', 'Swift engineer', 'Scala engineer', 'TypeScript engineer', 'JavaScript engineer', 'Node engineer']) expect(f(t), t).toContain('tech');
    for (const t of ['Mechanical engineer', 'Civil engineer', 'Go-to-market manager', 'Sales engineer in the field']) expect(f(t), t).not.toContain('tech');
    expect(f('Data scientist')).not.toContain('science');
  });
});

describe('longer place names and phrases', () => {
  it('South and Central American, hyphenated Latin-American are latam, not us', () => {
    for (const t of ['South American engineer', 'Central American engineer', 'Latin-American markets', 'Latin-America remote']) {
      expect(r(t), t).toContain('latam');
      expect(r(t), t).not.toContain('us');
    }
  });
  it('Go counts as tech only as a language title', () => {
    for (const t of ['Ready to go engineer', 'Nurse ready to go engineer', 'Ready to go-engineer']) expect(f(t), t).not.toContain('tech');
    for (const t of ['Go developer', 'Golang engineer', 'Go engineer', 'golang', 'Senior Go developer']) expect(f(t), t).toContain('tech');
  });
  it('Poland Spring and Holland, Michigan are not europe; Netherlands is', () => {
    for (const t of ['Poland Spring delivery driver', 'Driver Holland, MI', 'Engineer Holland']) expect(r(t), t).not.toContain('europe');
    for (const t of ['Engineer Netherlands', 'Engineer Poland']) expect(r(t), t).toContain('europe');
  });
  it('New Jersey spelled out is us', () => {
    expect(r('Nurse New Jersey')).toContain('us');
  });
  it('place names that contain another region name', () => {
    for (const t of ['Vancouver, British Columbia']) { expect(r(t), t).not.toContain('uk'); expect(r(t), t).not.toContain('europe'); expect(r(t), t).toContain('canada'); }
    expect(r('Sydney, New South Wales')).not.toContain('uk');
    expect(r('New England nurse')).not.toContain('uk');
    expect(r('Albuquerque, New Mexico')).toContain('us');
    expect(r('Albuquerque, New Mexico')).not.toContain('latam');
    expect(r('Gulf Coast Houston')).not.toContain('gulf');
    for (const t of ['Engineer Wales', 'Engineer England', 'British engineer', 'Engineer Mexico', 'Engineer Gulf', 'Engineer in the Gulf region']) expect(r(t).length, t).toBeGreaterThan(0);
    expect(r('Engineer Wales')).toContain('uk');
    expect(r('Engineer England')).toContain('uk');
    expect(r('Engineer Mexico')).toContain('latam');
    expect(r('Engineer Gulf')).toContain('gulf');
    expect(r('British engineer')).toContain('uk');
  });
  it('U.S.A. and Washington, D.C. are us', () => {
    for (const t of ['U.S.A.', 'U.S.A only', 'Engineer U.S.A. remote', 'Washington, D.C.', 'Policy analyst Washington, D.C.']) expect(r(t), t).toContain('us');
  });
});

describe('spelling variants', () => {
  it('extra spaces or hyphens in Latin/South/Central America are latam, not us', () => {
    for (const t of ['Latin  America', 'South-American engineer', 'Central - American', 'Latin--America', 'South  American']) {
      expect(r(t), t).toContain('latam');
      expect(r(t), t).not.toContain('us');
    }
  });
  it('Washington D.C. in any case or without the last dot is us; Washington state is not forced to DC', () => {
    for (const t of ['Washington, D.C', 'washington, d.c.', 'WASHINGTON D.C.', 'Washington, D.C. policy']) expect(r(t), t).toContain('us');
    expect(r('Washington state engineer')).not.toContain('us');
    expect(r('Washington engineer')).not.toContain('us');
    expect(r('Washington Doc, engineer')).not.toContain('us');
  });
});

describe('Vietnam spellings and USA', () => {
  it('Sai Gon, TP.HCM, TPHCM, HCMC, HCM City are vietnam; bare HCM and HCM inside a word are not', () => {
    for (const t of ['software engineer Sài Gòn', 'developer TP.HCM', 'developer TPHCM', 'developer TP HCM', 'developer HCMC', 'developer TP-HCM', 'developer tp/hcm', 'developer TP.  HCM', 'developer HCM City', 'engineer Sai-Gon', 'engineer Sai  Gon', 'engineer Saigon']) expect(r(t), t).toContain('vietnam');
    for (const t of ['ABCHCMD engineer', 'xhcm', 'react developer HCM', 'SAP HCM consultant', 'Workday HCM analyst', 'Oracle HCM Cloud developer']) expect(r(t), t).not.toContain('vietnam');
  });
  it('USA in capitals is us; lowercase usa, us, uk, eu are not', () => {
    expect(r('remote USA')).toContain('us');
    for (const t of ['la empresa usa Python', 'use React', 'help us build', 'remote uk', 'remote eu']) expect(r(t), t).toEqual([]);
  });
});

describe('inTab', () => {
  const by = (d: string) => JOB_SITES.find((s) => s.domain === d)!;
  it('maps tabs', () => {
    expect(inTab(by('greenhouse.io'), 'company')).toBe(true);
    expect(inTab(by('dice.com'), 'company')).toBe(false);
    expect(inTab(by('weworkremotely.com'), 'remote')).toBe(true);
    expect(inTab(by('jobs.gem.com'), 'startup')).toBe(true);
    expect(inTab(by('dice.com'), 'tech')).toBe(true);
    expect(inTab(by('idealist.org'), 'other')).toBe(true);
    for (const d of ['greenhouse.io', 'dice.com', 'weworkremotely.com', 'jobs.gem.com']) expect(inTab(by(d), 'other')).toBe(false);
  });
});
