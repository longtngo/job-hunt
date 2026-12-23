import { fireEvent, render, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { PayFigure as PayFigureSchema, type CompanyView, type JobDetail, type PayFigure } from '@jh/shared';
import { server } from '../../test/setup';
import { company, detail, parse, renderWithClient, openTab } from '../../test/fixtures';
import { DetailSheet } from './DetailSheet';
import { axisLabel, PayDiagram } from './PayDetail';

const fig = (o: Partial<PayFigure> = {}): PayFigure => ({ source: 'Levels.fyi', title: 'Engineer', figure: 'base $268K', shape: 'point', low: 268_000, high: 268_000, basis: 'base', asOf: null, url: 'https://www.levels.fyi/x', ...o });
const GLASS = fig({ source: 'Glassdoor', figure: 'base $230K-$310K', shape: 'range', low: 230_000, high: 310_000, asOf: '2026-09', url: 'https://glassdoor.com/y' });
const pay = (o: Partial<NonNullable<CompanyView['pay']>> = {}): NonNullable<CompanyView['pay']> =>
  ({ figures: [fig(), GLASS], summary: 'Median near $268K.', error: null, title: 'Engineer', checkedAt: new Date(2026, 11, 9, 12).toISOString(), ...o });
const POST = { low: 266_200, high: 425_900 };
const open = async (o: Partial<JobDetail> = {}, p: CompanyView['pay'] = pay()) => {
  const d = detail(7, { title: 'Engineer', salary: '$266,200-$425,900 a year', postRange: POST, companyResearch: company({ pay: p }), ...o });
  server.use(http.get('*/api/jobs/:id', () => HttpResponse.json(d)), http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])));
  renderWithClient(<DetailSheet id={d.id} onClose={vi.fn()} />);
  await screen.findByRole('button', { name: 'Close' });
  await openTab(/^Company/);
  return within(screen.getByRole('region', { name: 'Pay compared' }));
};
/** One source's line in the comparison, by its name. */
const line = (name: string) => screen.getByText(name, { selector: 'b' }).closest('[data-testid="pay-row"]') as HTMLElement;
const barStyle = () => (screen.getByTestId('post-bar') as HTMLElement).getAttribute('style');

describe('PayDiagram', () => {
  it('an absurd or hourly figure (nulled by the schema) is listed and does not throw', () => {
    const parsed = [1e13, 1e300, 50].map((n) => PayFigureSchema.parse({ figure: `$${n}`, source: 'S', low: n, high: n === 50 ? 80 : n }));
    expect(parsed.every((p) => p.low === null && p.high === null)).toBe(true);
    expect(() => render(<PayDiagram post={POST} figures={parsed} />)).not.toThrow();
    expect(screen.queryByTestId('fig-marker')).toBeNull();
  });
  it('I3: the post bar is placed by the post band alone; no element shows a number blended from both', () => {
    const { rerender } = render(<PayDiagram post={POST} figures={[fig(), GLASS]} />);
    const before = barStyle();
    expect(before).toContain('left: 26.4'); // (266200-200000)/(450000-200000)
    // A figure's numbers change inside the same axis: the post bar does not move.
    rerender(<PayDiagram post={POST} figures={[fig({ low: 300_000, high: 300_000 }), { ...GLASS, low: 210_000, high: 290_000 }]} />);
    expect(barStyle()).toBe(before);
    // Only the post band moves it.
    rerender(<PayDiagram post={{ low: 300_000, high: 400_000 }} figures={[fig(), GLASS]} />);
    expect(barStyle()).not.toBe(before);
    // No text outside the axis scale carries a number that is neither the post's nor a figure's own text (a midpoint would be).
    const text = Array.from(screen.getByTestId('pay-diagram').children).filter((c) => !c.hasAttribute('data-testid') || c.getAttribute('data-testid') !== 'pay-axis').map((c) => c.textContent).join(' ');
    expect(text).not.toContain('350'); // the post's midpoint, 350,000
    expect(text.match(/\$[\d,]+K?/g)!.sort()).toEqual(['$230K', '$268K', '$300,000', '$310K', '$400,000'].sort());
  });

  it('a point figure draws a marker, a range a bar; a figure with no numbers is listed with no bar', () => {
    render(<PayDiagram post={null} figures={[fig(), GLASS, fig({ source: 'Blind', low: null, high: null })]} />);
    // Axis 200K-350K: the point sits at 268K (45.3%) with no width; the range spans 230K-310K (20%, 53.3 wide).
    const [marker, range] = [screen.getByTestId('fig-marker'), screen.getByTestId('fig-range')];
    expect(marker.getAttribute('style')).toMatch(/^left: 45\.3\d*%;?$/);
    expect(range.getAttribute('style')).toMatch(/left: 20(\.0+)?%; width: 53\.3/);
    expect(line('Blind').querySelector('[data-testid]')).toBeNull();
  });

  it('this post reads its own words, else its band, else "Not listed"', () => {
    const { rerender } = render(<PayDiagram post={POST} figures={[]} salary="$266,200-$425,900 a year" />);
    expect(line('This post').textContent).toContain('$266,200-$425,900 a year');
    rerender(<PayDiagram post={POST} figures={[]} />);
    expect(line('This post').textContent).toContain('$266,200-$425,900');
    rerender(<PayDiagram post={null} figures={[fig()]} />);
    expect(line('This post').textContent).toContain('Not listed');
    expect(screen.queryByTestId('post-bar')).toBeNull();
  });

  it('a point post draws a sized marker in the post colour at its place, and its label shows one figure', () => {
    render(<PayDiagram post={{ low: 200_000, high: 200_000 }} figures={[fig(), GLASS]} />);
    const bar = screen.getByTestId('post-bar');
    expect(bar.className).toContain('size-3');
    expect(bar.className).toContain('bg-primary');
    expect(bar.getAttribute('style')).toMatch(/^left: 0(\.0+)?%;?$/); // 200K is the axis floor
    const label = line('This post').textContent!;
    expect(label).toContain('$200,000');
    expect(label).not.toContain('$200,000-');
  });

  it('the axis runs from the floor to the ceiling of 50K over the post and every figure, ticked every 50K', () => {
    render(<PayDiagram post={POST} figures={[fig(), GLASS]} />);
    // Six ticks: labels thinned to every second one, the last kept (the one before it would crowd it).
    expect(Array.from(screen.getByTestId('pay-axis').children).map((c) => c.textContent)).toEqual(['$200K', '$300K', '$450K']);
    expect(screen.getByText('Not combined into one number.')).toBeTruthy();
  });

  it('thinning keeps every kept label at least one label step from the last: $100K-$1.35M, and $0 reads "$0"', () => {
    render(<PayDiagram post={{ low: 100_000, high: 1_350_000 }} figures={[]} />);
    // 26 ticks, k = 7: the 21st tick ($1.15M) is within one step of the last, so it goes.
    expect(Array.from(screen.getByTestId('pay-axis').children).map((c) => c.textContent)).toEqual(['$100K', '$450K', '$800K', '$1.35M']);
    expect(axisLabel(0)).toBe('$0');
  });

  it('a wide axis labels at most five ticks, first and last kept, in $K and $M', () => {
    render(<PayDiagram post={{ low: 50_000, high: 1_000_000 }} figures={[]} />);
    expect(Array.from(screen.getByTestId('pay-axis').children).map((c) => c.textContent)).toEqual(['$50K', '$300K', '$550K', '$1M']);
    expect(axisLabel(1_000_000)).toBe('$1M');
    expect(axisLabel(1_500_000)).toBe('$1.5M');
    expect(axisLabel(950_000)).toBe('$950K');
  });

  it('each source says its date, "as of" when it has one and "checked <month>" when not, and its name is its link', () => {
    render(<PayDiagram post={POST} figures={[fig(), GLASS]} checked="Dec 2026" />);
    expect(line('Levels.fyi').textContent).toContain('checked Dec 2026');
    expect(line('Glassdoor').textContent).toContain('as of 2026-09');
    expect(line('Glassdoor').textContent).not.toContain('checked');
    expect(screen.getByRole('link', { name: 'Glassdoor' }).getAttribute('href')).toBe('https://glassdoor.com/y');
  });

  it('a link that is not http(s) is shown as text, not a link', () => {
    render(<PayDiagram post={POST} figures={[fig({ url: 'ftp://x' })]} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(line('Levels.fyi').textContent).toContain('ftp://x');
  });

});

describe('Pay compared', () => {
  it('the post row with its full text; a dated figure reads "as of", an undated one "checked <month of the lookup>" (I9)', async () => {
    const s = await open();
    expect(s.getByText('$266,200-$425,900 a year')).toBeTruthy();
    expect(s.getByText('as of 2026-09')).toBeTruthy();
    expect(s.getByText('checked Dec 2026')).toBeTruthy();
    expect(s.queryByText(/^as of 2026-12/)).toBeNull();
    expect(s.getByRole('link', { name: 'Levels.fyi' }).getAttribute('href')).toBe('https://www.levels.fyi/x');
    expect(line('Levels.fyi').textContent).toContain('Engineer'); // the figure's own title
  });

  it('no post pay: no post bar, "Not listed", the outside data still shown', async () => {
    const s = await open({ salary: null, postRange: null });
    expect(s.queryByTestId('post-bar')).toBeNull();
    expect(line('This post').textContent).toContain('Not listed');
    expect(s.getAllByTestId('fig-marker')).toHaveLength(1);
  });

  it('a post with salary text but no plottable band keeps its words, with no bar', async () => {
    const s = await open({ salary: 'Competitive', postRange: null });
    expect(s.queryByTestId('post-bar')).toBeNull();
    expect(line('This post').textContent).toContain('Competitive');
  });

  it('a pay lookup that failed: the reason as the app words it, with Re-run research; the rest still shows', async () => {
    const s = await open({}, pay({ figures: [], error: 'ai_timeout', summary: null }));
    expect(s.getByText(`Outside pay could not be researched: ${'Timed out after 6 minutes.'}`)).toBeTruthy();
    expect(s.getByRole('button', { name: 'Re-run research' })).toBeTruthy();
    expect(s.getByTestId('pay-diagram')).toBeTruthy();
    expect(s.getByText('Soft PTO cap')).toBeTruthy(); // the Benefits fact
  });

  it('an unrecognised error kind reads as the generic failure', async () => {
    const s = await open({}, pay({ figures: [], error: 'weird', summary: null }));
    expect(s.getByText('Outside pay could not be researched: Something went wrong.')).toBeTruthy();
  });

  it('pay looked up for another title: "Researched for <title>" with Re-run research; the same title shows neither', async () => {
    const s = await open({}, pay({ title: 'Office Manager' }));
    expect(s.getByText('Researched for Office Manager')).toBeTruthy();
    expect(s.getByRole('button', { name: 'Re-run research' })).toBeTruthy();
  });

  it('the same title, in another case or with spaces, shows no stale-title line', async () => {
    const s = await open({}, pay({ title: '  engineer ' }));
    expect(s.queryByText(/^Researched for/)).toBeNull();
    expect(s.queryByRole('button', { name: 'Re-run research' })).toBeNull();
  });

  it('not researched (pre-insights): outside rows read "Not researched yet"; the post row and bar still show', async () => {
    const s = await open({}, null);
    expect(s.getByText('Outside pay:', { exact: false }).textContent).toBe('Outside pay: Not researched yet');
    expect(s.getByTestId('post-bar')).toBeTruthy();
    expect(s.getByText('$266,200-$425,900 a year')).toBeTruthy();
  });

  const outside = (s: ReturnType<typeof within>, kind: 'equity' | 'bonus') => s.getByTestId(`outside-${kind}`);
  const inPost = (s: ReturnType<typeof within>) => s.getByText('Bonus and equity in the post:').parentElement!.textContent;
  const withFacts = (facts: NonNullable<CompanyView['research']>['facts'], summaries?: null) => {
    const c = company({ pay: pay() });
    return company({ pay: pay(), research: { ...c.research!, facts: [...c.research!.facts, ...facts], ...(summaries === null && { summaries: null }) } });
  };

  it('(a) the This post row says when the post was saved', async () => {
    await open({});
    expect(within(line('This post')).getByText('saved with the post · Nov 19')).toBeTruthy();
  });
  it('(a) a post with no salary says nothing about when it was saved', async () => {
    const s = await open({ salary: null, postRange: null });
    expect(s.queryByText(/saved with the post/)).toBeNull();
  });

  it('a post read to have no pay arrives as "Not listed": no "saved with the post" meta', async () => {
    const s = await open({ salary: 'Not listed', postRange: null });
    expect(s.queryByText(/saved with the post/)).toBeNull();
  });
  it('the saved date is the first timeline event, not the last', async () => {
    const at = (iso: string) => ({ fromStatus: null, toStatus: 'initialized' as const, outcome: null, note: null, at: iso });
    const s = await open({ timeline: [at('2026-11-19T10:00:00.000Z'), at('2026-12-02T10:00:00.000Z')] });
    expect(s.getByText('saved with the post · Nov 19')).toBeTruthy();
  });

  it('the research line of Equity and Bonus carries the mark for its own research', async () => {
    const c = withFacts([{ key: 'equity', value: 'stock $118K/yr', sources: [], vsPost: 'conflicting' }, { key: 'bonus', value: 'bonus $26K', sources: [], vsPost: 'confirmed' }]);
    const s = await open({ companyResearch: { ...c, research: { ...c.research!, own: true } } });
    expect(within(outside(s, 'equity')).getByText('Conflicts with the post')).toBeTruthy();
    expect(within(outside(s, 'bonus')).getByText('Matches the post')).toBeTruthy();
  });
  it('another job\'s research shows no mark on Equity or Bonus', async () => {
    const c = withFacts([{ key: 'equity', value: 'stock $118K/yr', sources: [], vsPost: 'conflicting' }]);
    const s = await open({ companyResearch: { ...c, research: { ...c.research!, own: false } } });
    expect(within(outside(s, 'equity')).queryByText('Conflicts with the post')).toBeNull();
  });

  it('(b) pre-insights research: the post wording, and elsewhere "Not researched yet"', async () => {
    const s = await open({ parse: { ...parse, benefits: ['Equity'] }, companyResearch: withFacts([], null) });
    expect(inPost(s)).toBe('Bonus and equity in the post: Equity');
    expect(outside(s, 'equity').textContent).toBe('Equity: Not researched yet ');
  });

  it('(c) new research with an equity fact: the post wording, the outside figure and its source link', async () => {
    const s = await open({ parse: { ...parse, benefits: ['Equity plan / RSUs'] }, companyResearch: withFacts([{ key: 'equity', value: 'stock $118K/yr', sources: ['https://levels.fyi/x'], vsPost: 'not_in_post', asOf: '2026-11' }]) });
    expect(inPost(s)).toContain('Equity plan / RSUs');
    expect(outside(s, 'equity').textContent).toContain('Equity: stock $118K/yr');
    expect(outside(s, 'equity').textContent).toContain('as of 2026-11');
    expect(within(outside(s, 'equity')).getByRole('link').getAttribute('href')).toContain('levels.fyi');
  });

  it('(d) no post perk, a bonus fact: the post says nothing, the outside line has it', async () => {
    const s = await open({ companyResearch: withFacts([{ key: 'bonus', value: 'bonus $26K', sources: [], vsPost: 'not_in_post' }]) });
    expect(s.getByText('The post says nothing about bonus or equity.')).toBeTruthy();
    expect(outside(s, 'bonus').textContent).toContain('Bonus: bonus $26K');
  });

  it('(e) new research, bonus value null: "Nothing found"', async () => {
    const s = await open({ companyResearch: withFacts([{ key: 'bonus', value: null, sources: [], vsPost: 'not_in_post' }]) });
    expect(outside(s, 'bonus').textContent).toBe('Bonus: Nothing found ');
  });

  it('post perks split into bonus and equity, and other benefits', async () => {
    const perks = ['Equity plan / restricted stock units (RSUs) for eligible roles', 'Annual bonus for eligible roles', 'Stock bonus', 'Remote flexibility'];
    const s = await open({ parse: { ...parse, benefits: perks } });
    expect(inPost(s)).toBe(`Bonus and equity in the post: ${perks.slice(0, 3).join(', ')}`);
    expect(s.getByText('Other benefits:').parentElement!.textContent).toBe('Other benefits: Remote flexibility');
  });

  it('perks match whole words: option terms are equity; FSA/HSA options, Adoption, work options, Tuition, medical plan options are not', async () => {
    const no = ['FSA/HSA options', 'Adoption reimbursement', 'Flexible work options (remote, hybrid, or on-site)', 'Tuition reimbursement to pursue a degree', 'Multiple medical plan options', 'Stockholder meetings', 'Bonusly peer recognition'];
    const yes = ['Employee-friendly option terms', 'Equity plan / restricted stock units (RSUs)', 'Stock options', 'Bonuses'];
    const s = await open({ parse: { ...parse, benefits: [...yes, ...no] } });
    expect(inPost(s)).toBe(`Bonus and equity in the post: ${yes.join(', ')}`);
    expect(s.getByText('Other benefits:').parentElement!.textContent).toBe(`Other benefits: ${no.join(', ')}`);
  });

  it('the sentence over the comparison is the pay lookup\'s own', async () => {
    const s = await open();
    expect(s.getByText('Median near $268K.')).toBeTruthy();
  });

  describe('long unbroken model text wraps, so the panel never scrolls sideways', () => {
    const WRAP = /\bwrap-anywhere\b/;
    const SRC = 'S'.repeat(500);
    const FIG = 'F'.repeat(10_000);
    const LONG = fig({ source: SRC, figure: FIG, title: 'T'.repeat(300) });
    it('each source line wraps', () => {
      render(<PayDiagram post={POST} figures={[LONG]} checked="Dec 2026" />);
      expect(line(SRC).className).toMatch(WRAP);
      expect(line('This post').className).toMatch(WRAP);
    });
    it('the pay sources row label, the "Researched for" line and a research fact value wrap', async () => {
      const d = company({ pay: pay({ figures: [LONG], title: 'X'.repeat(400) }) });
      const s = await open({ companyResearch: { ...d, research: d.research && { ...d.research, facts: [{ key: 'benefits', value: 'V'.repeat(2000), sources: [], vsPost: 'not_in_post' }] } } }, d.pay);
      expect(line(SRC).className).toMatch(WRAP);
      expect(s.getByText(/^Researched for X+$/).className).toMatch(WRAP);
      expect(s.getByText('V'.repeat(2000)).className).toMatch(WRAP);
    });
  });
});
