import { bandMoved, HOME_CITY_NAMES, payNote, postedTops, shortSalary } from './salary';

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
