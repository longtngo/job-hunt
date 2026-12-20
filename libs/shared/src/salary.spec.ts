import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bandMoved, scoreStale, staleOkKey, HOME_CITY_NAMES, payNote, postedBand, postedTops, shortSalary } from './salary';

const GEO = '$180K-$220K (NYC/SF); $160K-$200K (other US)';
describe('shortSalary', () => {
  it.each([
    ['$177,000.00 - $284,000.00', '$177K/yr - $284K/yr'],
    ['$150K/yr - $250K/yr + Stock options', '$150K/yr - $250K/yr'],
    ['$190K-230K base salary, plus pre-IPO equity package', '$190K/yr - $230K/yr'],
    ['$187,500–$364,000 USD (Level 4); $232,500–$442,000 USD (Level 5), plus eligibility for equity and benefits', '$188K - $364K/yr + more'],
    ['USD $127,800.00 - USD $339,000.00 /Yr', '$128K/yr - $339K/yr'],
    ['US$120,000 - US$150,000', '$120K/yr - $150K/yr'],
    ['$151,000.00 - $242,000.00 (US salary range)', '$151K/yr - $242K/yr (US)'],
    ['$188.8K/yr - $265K/yr ($188,800 – $265,000 annually)', '$189K/yr - $265K/yr'],
    ['$150,000', '$150K/yr'],
    ['$85/hr', '$85/hr'],
    ['L4: $150K-$200K', '$150K/yr - $200K/yr'],
  ])('reads %j as %j', (posted, card) => expect(shortSalary(posted, null)).toBe(card));

  it('null stays null', () => expect(shortSalary(null, 'New York, NY')).toBeNull());

  // I1: text the grammar does not read is shown as posted.
  it.each([
    '$12,000 - $15,000 per month', '$25,000 - $30,000 per quarter', 'CA$120,000 - CA$150,000', '$150K - $200K CAD', '$150K - £200K',
    '$150,000 and up', '$90K minimum', '$150K+', '$150K - $200K in Canada', '$999,600 - $1,200,000',
    '$150.000 - $200.000', '$200K - $150K', 'Competitive', '$1.2M', '$85', 'Not listed', '$12,000 - $15,000 plus benefits, paid monthly', ';', ' | ',
  ])('I1: %j shows as posted', (posted) => expect(shortSalary(posted, 'New York, NY')).toBe(posted));

  // I2, I3: band choice.
  it.each([
    [GEO, 'New York, NY', '$180K - $220K/yr (NYC/SF)'],
    [GEO, 'San Francisco, CA', '$180K - $220K/yr (NYC/SF)'],
    [GEO, 'Austin, TX', '$160K - $200K/yr (other US)'],
    [GEO, 'London, UK', 'Varies by location'],
    [GEO, null, 'Varies by location'],
    [GEO, 'Paris, FR', 'Varies by location'],
    ['$180K - $220K (New York)', 'Austin, TX', 'Varies by location'],
    ['US: $150K-$190K; NYC: $180K-$220K', 'Austin, TX', '$150K - $190K/yr (US)'],
    ['$150K-$190K (Tampa Bay Area); $130K-$160K (other US)', 'San Francisco, CA', '$150K-$190K (Tampa Bay Area); $130K-$160K (other US)'],
    ['$180K-$220K (NY metro); $160K-$200K (other US)', 'New York, NY', '$180K-$220K (NY metro); $160K-$200K (other US)'],
    ['$180K-$220K (NYC); $170K-$210K (New York); $150K-$190K (other US)', 'New York, NY', 'Varies by location'],
  ])('I2/I3: %j @ %s -> %j', (posted, home, card) => expect(shortSalary(posted, home)).toBe(card));

  // I7, I8.
  it.each([
    'Senior, New York: $180K-$220K; Senior, Austin: $150K-$190K',
    '$150K-$200K. Salary range for 2024: $140K-$190K',
    '$120,000 - $150,000 plus $10,000 sign-on bonus',
    '$100K - $120K base + $20K bonus',
    '$150K - $200K (£150,000 - £200,000)',
    '$50/hr - $60/hr ($30/hr - $40/hr)',
    'Level 4: $150K-$200K; New York: $180K-$220K',
    '$150K - $200K ($140K - $200K)',
  ])('I7/I8: %j shows as posted', (posted) => expect(shortSalary(posted, 'Austin, TX')).toBe(posted));

  it('a true hourly restatement still reads as one range', () =>
    expect(shortSalary('$50/hr - $60/hr ($50/hr - $60/hr)', 'Austin, TX')).toBe('$50/hr - $60/hr'));

  it('two bands naming the Home city are ambiguous: Varies by location', () =>
    expect(shortSalary('$180K-$220K (NYC); $170K-$210K (New York)', 'New York, NY')).toBe('Varies by location'));

  it('a range mixing hourly and yearly units shows as posted', () =>
    expect(shortSalary('$45/hr - $90/yr', null)).toBe('$45/hr - $90/yr'));

  it('every home city name is unique', () => {
    expect(new Set(HOME_CITY_NAMES).size).toBe(HOME_CITY_NAMES.length);
  });

  // A hostile add-on run must not backtrack, and a very long posted text is shown as posted.
  it('ReDoS: many repeated add-ons read in well under 50 ms', () => {
    const posted = '$150K - $200K' + ' plus equity'.repeat(24) + ' x';
    expect(posted.length).toBeLessThan(500); // under the length guard, so the regex itself is what runs
    const t0 = performance.now();
    expect(shortSalary(posted, null)).toBe(posted);
    expect(performance.now() - t0).toBeLessThan(50);
  });

  it('a posted text over 500 characters is shown as posted; 500 still reads', () => {
    const at = (n: number) => '$150K - $200K' + ' '.repeat(n - 13);
    const long = at(501);
    expect([at(500).length, long.length]).toEqual([500, 501]);
    expect(shortSalary(at(500), null)).toBe('$150K/yr - $200K/yr');
    expect(shortSalary(long, null)).toBe(long);
  });
});

describe('postedTops', () => {
  it.each([
    ['$84,533.00/yr - $143,706.00/yr', { tops: [143706], cur: '$', hourly: false }],
    ['$150,000', { tops: [150000], cur: '$', hourly: false }],
    ['$85/hr', { tops: [85], cur: '$', hourly: true }],
    ['$180K-$220K (NYC/SF); $160K-$200K (other US)', { tops: [220000, 200000], cur: '$', hourly: false }],
    ['£80K-£100K', { tops: [100000], cur: '£', hourly: false }],
    ['US$120k', { tops: [120000], cur: '$', hourly: false }],
    ['USD 133k–200k', { tops: [200000], cur: '$', hourly: false }],
  ])('reads %j', (posted, want) => expect(postedTops(posted)).toEqual(want));
  it.each([['US£120k'], ['AU$120k'], ['competitive'], [''], ['$150K; see the careers page'], ['Mars: $150K-$200K']])('is null for %j', (posted) =>
    expect(postedTops(posted)).toBeNull());
  it('is null when one segment does not read, or the currencies differ', () => {
    expect(postedTops('$150K-$200K; competitive')).toBeNull();
    expect(postedTops('$150K-$200K; £100K-£120K')).toBeNull();
  });
});

describe('payNote (R1)', () => {
  const geo = '$180,000 - $240,000 USD; $210,000 - $270,000 NYC/SF';
  it('names the Home city and the band the card shows', () => {
    expect(payNote(geo, 'New York, NY')).toBe('Home city: New York, NY. The pay band for it is $210K - $270K/yr (NYC/SF). Judge pay against that band, not another band in the posted salary.');
    expect(payNote(geo, 'Austin, TX')).toContain('The pay band for it is $180K - $240K/yr.');
  });
  it('a salary the card cannot read, or that varies, only names the city', () => {
    expect(payNote('Competitive', 'New York, NY')).toBe('Home city: New York, NY. If the posted salary has a band for that city, judge pay against it.');
    expect(payNote(geo, 'London, UK')).toContain('If the posted salary has a band');
  });
  it('nothing without a listed Home city or a salary', () => {
    expect(payNote(geo, null)).toBeNull();
    expect(payNote(geo, 'Atlantis')).toBeNull();
    expect(payNote(null, 'New York, NY')).toBeNull();
  });
});

describe('bandMoved: a Home city change that moves the pay band a score read', () => {
  const geo = '$180,000 - $240,000 USD; $210,000 - $270,000 NYC/SF';
  it('true when the two cities read different bands', () => {
    expect(bandMoved(geo, 'Austin, TX', 'New York, NY')).toBe(true);
    expect(bandMoved(geo, null, 'New York, NY')).toBe(true);
    expect(bandMoved(geo, 'New York, NY', null)).toBe(true);
  });
  it('false when both read the same band, or the salary has none', () => {
    expect(bandMoved(geo, 'New York, NY', 'San Francisco, CA')).toBe(false);
    expect(bandMoved('$150K - $200K', 'Austin, TX', 'New York, NY')).toBe(false);
    expect(bandMoved('Competitive', 'Austin, TX', 'New York, NY')).toBe(false);
    expect(bandMoved(null, 'Austin, TX', 'New York, NY')).toBe(false);
    expect(bandMoved(geo, 'New York, NY', 'New York, NY')).toBe(false);
  });
});

describe('"Up to" salaries', () => {
  it.each([
    ['Up to $300K', 'Up to $300K/yr'],
    ['Up to $85/hr', 'Up to $85/hr'],
    ['Up to $85 an hour', 'Up to $85/hr'],
  ])('%s -> %s', (posted, short) => expect(shortSalary(posted, null)).toBe(short));
});

describe('postedBand', () => {
  const NY = 'New York, NY';
  it.each([
    ['$266,200—$425,900 USD (annual cash compensation range)', null, null],
    ['$185K – $260K', null, { low: 185000, high: 260000 }],
    ['$100,000 - $120,000 CAD', null, null],
    ['$90,000 - $110,000 AUD', null, null],
    ['$120,000 - $150,000 (Canada)', null, null],
    ['$100,000 - $130,000 (Toronto)', null, null],
    ['Up to $300K', null, null],
    ['$50/hr - $70/hr', null, null],
    ['$150K - $190K', null, { low: 150000, high: 190000 }],
    ['$150K', null, { low: 150000, high: 150000 }],
    ['$128.2K - $257.3K', null, { low: 128200, high: 257300 }],
    ['$100K - $129.8K', null, { low: 100000, high: 129800 }],
    ['$130.7K/yr', null, { low: 130700, high: 130700 }],
    ['£120K - £150K', null, null],
    ['Seattle: $150K - $180K; New York: $190K - $230K', NY, { low: 190000, high: 230000 }],
    ['Seattle: $150K - $180K; New York: $190K - $230K', null, null],
    ['$187,500–$364,000 USD (Level 4); $232,500–$442,000 USD (Level 5)', null, { low: 187500, high: 364000 }],
    [null, NY, null],
  ])('%s / %s', (posted, city, want) => expect(postedBand(posted, city)).toEqual(want));

  // the corpus yields no place-labelled card band for these cities, so these strings do
  const placeLabelled = [
    '$180K-$220K (NYC/SF); $160K-$200K (other US)',
    'Seattle: $150K - $180K; New York: $190K - $230K',
    'San Francisco: $200K - $240K; Austin: $150K - $180K',
    '$190K - $230K (San Francisco); $150K - $180K (other US)',
  ];
  const corpus: string[] = [...JSON.parse(readFileSync(join(__dirname, 'salary.posted.fixture.json'), 'utf8')), ...placeLabelled];
  const kk = (v: number) => `$${Math.round(v / 1000)}K`;
  it('agrees with shortSalary on every corpus string and home city', () => {
    let hits = 0;
    for (const posted of corpus)
      for (const city of [null, NY, 'San Francisco, CA', 'Seattle, WA', 'Austin, TX']) {
        const b = postedBand(posted, city);
        if (!b) {
          // no false nulls: a null band means the card shows no annual `$` band. A labelled band counts only when the card shortened the
          // text (some corpus strings pass through raw and merely start like a band).
          const card = shortSalary(posted, city) ?? '';
          const band = String.raw`^\$\d+K(\/yr)?( - \$\d+K(\/yr)?)?( \+ more)?`;
          expect(card).not.toMatch(new RegExp(`${band}$`));
          if (card !== posted) expect(card).not.toMatch(new RegExp(`${band}( \\(.+\\))?$`));
          continue;
        }
        hits++;
        const s = shortSalary(posted, city);
        // not `toBe(posted)`: a few corpus strings are already in the card's own short form
        const nums = s?.match(/\$\d+K/g);
        expect(nums).toEqual(b.low === b.high ? [kk(b.low)] : [kk(b.low), kk(b.high)]);
      }
    expect(hits).toBeGreaterThan(100); // the check is not vacuous
  });
});

describe('scoreStale: the one stale rule, with a dismissal that lasts until the profile or city changes', () => {
  const geo = '$180,000 - $240,000 USD; $210,000 - $270,000 NYC/SF';
  const cur = { version: 3, homeCity: null as string | null };
  const sc = (o: Partial<Parameters<typeof scoreStale>[0]> = {}) => ({ version: 3, city: undefined, salary: null, staleOk: null, ...o });
  it('an older profile version is stale; the same version with no band move is not', () => {
    expect(scoreStale(sc({ version: 2 }), cur)).toBe(true);
    expect(scoreStale(sc(), cur)).toBe(false);
    expect(scoreStale(sc({ version: null }), cur)).toBe(false);
  });
  it('a dismissal for the current key silences it; one for an older version does not', () => {
    expect(scoreStale(sc({ version: 2, staleOk: staleOkKey(3, null) }), cur)).toBe(false);
    expect(scoreStale(sc({ version: 2, staleOk: staleOkKey(2, null) }), cur)).toBe(true);
  });
  it('a band move dismissed at the same version but another city is stale again', () => {
    const now = { version: 3, homeCity: 'New York, NY' };
    expect(scoreStale(sc({ city: 'Austin, TX', salary: geo }), now)).toBe(true);
    expect(scoreStale(sc({ city: 'Austin, TX', salary: geo, staleOk: staleOkKey(3, 'New York, NY') }), now)).toBe(false);
    expect(scoreStale(sc({ city: 'Austin, TX', salary: geo, staleOk: staleOkKey(3, 'Austin, TX') }), now)).toBe(true);
  });
  it('a null and an empty Home city make the same key', () => {
    expect(staleOkKey(3, null)).toBe(staleOkKey(3, ''));
    expect(staleOkKey(3, 'A|b')).toBe('3|A|b');
  });
});
