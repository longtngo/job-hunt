import { QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/setup';
import { renderWithClient, testQueryClient } from '../../test/fixtures';
import { ANY_SEARCH, addSites, suggestSites } from './job-sites';
import { SiteSuggestions } from './SiteSuggestions';

const PROD = 'software engineer\nremote react developer';
type Prefs = { workMode: string; titles: string; locations: string[] };
const serve = (state: string | undefined = 'none', prefs: Partial<Prefs> = {}) => server.use(
  http.get('*/api/profile', () => HttpResponse.json({ preferences: { workMode: 'remote-only', titles: '', locations: [], ...prefs } })),
  http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { login: { state, at: null, readOkAt: null } } })),
);
const props = { layout: 'panel' as const, queries: PROD, sites: '', full: false, onAdd: vi.fn() };
const open = (domain: string) => screen.findByRole('button', { name: `Add ${domain}` });
const boards = suggestSites(PROD).boards;
const order = [...boards, ...ANY_SEARCH];
const rest = order.filter((s) => s.domain !== 'linkedin.com').map((s) => s.domain).join('\n');

// A parent that owns the Sites text, the way the Search form does.
function Host({ layout, initial = '' }: { layout: 'panel' | 'chips'; initial?: string }) {
  const [sites, setSites] = useState(initial);
  return (
    <>
      <textarea id="search-sites" aria-label="Sites" value={sites} onChange={(e) => setSites(e.target.value)} />
      <SiteSuggestions layout={layout} queries={PROD} sites={sites} full={false} onAdd={(d) => setSites(addSites(sites, d).sites)} />
    </>
  );
}

describe('SiteSuggestions panel', () => {
  it('shows groups, reason, and adds one site', async () => {
    serve();
    const onAdd = vi.fn();
    renderWithClient(<SiteSuggestions {...props} onAdd={onAdd} />);
    expect(await screen.findByRole('heading', { name: 'Where to look', level: 3 })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Job boards for this search', level: 4 })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Fits any search', level: 4 })).toBeTruthy();
    expect(screen.getByText(/^Picked for:/)).toBeTruthy();
    fireEvent.click(await open('apply.workable.com'));
    expect(onAdd).toHaveBeenCalledWith(['apply.workable.com']);
  });

  it('marks an added site and Add all skips LinkedIn without a login', async () => {
    serve('none');
    const onAdd = vi.fn();
    renderWithClient(<SiteSuggestions {...props} sites="greenhouse.io" onAdd={onAdd} />);
    await open('apply.workable.com');
    const row = screen.getByText('greenhouse.io').closest('li') as HTMLElement;
    expect(within(row).getByText('Added')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add greenhouse.io' })).toBeNull();
    const want = order.map((s) => s.domain).filter((d) => d !== 'greenhouse.io' && d !== 'linkedin.com');
    fireEvent.click(screen.getByRole('button', { name: `Add all ${want.length}` }));
    expect(onAdd).toHaveBeenCalledWith(want);
  });

  it('Add all includes LinkedIn when logged in', async () => {
    serve('ok');
    const onAdd = vi.fn();
    renderWithClient(<SiteSuggestions {...props} sites="greenhouse.io" onAdd={onAdd} />);
    const want = order.map((s) => s.domain).filter((d) => d !== 'greenhouse.io');
    fireEvent.click(await screen.findByRole('button', { name: `Add all ${want.length}` }));
    expect(onAdd.mock.calls[0][0]).toContain('linkedin.com');
    expect(onAdd.mock.calls[0][0]).toHaveLength(want.length);
  });

  it('hides Add all when fewer than 2 are open', async () => {
    serve('ok');
    const all = rest;
    renderWithClient(<SiteSuggestions {...props} sites={all} />);
    await screen.findByText('Reads through your signed-in LinkedIn');
    expect(screen.getByRole('button', { name: 'Add linkedin.com' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Add all/ })).toBeNull();
  });

  it.each([
    ['ok', 'Reads through your signed-in LinkedIn'],
    ['expired', 'LinkedIn login expired; log in again in Settings'],
    ['none', 'Connect LinkedIn in Settings first'],
  ])('LinkedIn note for %s', async (state, text) => {
    serve(state);
    renderWithClient(<SiteSuggestions {...props} />);
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it('LinkedIn note defaults to none while integrations load', async () => {
    server.use(
      http.get('*/api/profile', () => HttpResponse.json({ preferences: { workMode: 'any', titles: '', locations: [] } })),
      http.get('*/api/integrations', () => new Promise<never>(() => undefined)),
    );
    renderWithClient(<SiteSuggestions {...props} />);
    expect(await screen.findByText('Connect LinkedIn in Settings first')).toBeTruthy();
  });

  it('shows a site note on other rows', async () => {
    serve();
    renderWithClient(<SiteSuggestions {...props} />);
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Remote' }), { button: 0 });
    expect(await screen.findByText('Some posts are closed or need Premium')).toBeTruthy();
  });

  it.each([
    ['remote-only', 'remote only'], ['remote-or-hybrid', 'remote or hybrid'], ['any', 'any work mode'],
  ])('empty queries follow the profile (%s)', async (workMode, text) => {
    serve('none', { workMode, titles: 'Software engineer' });
    renderWithClient(<SiteSuggestions {...props} queries="  " />);
    expect(await screen.findByText(`Your searches are empty, so these follow your profile: ${text}.`)).toBeTruthy();
  });

  it.each([
    ['titles only', { titles: 'Designer', locations: [] }],
    ['locations only', { titles: '', locations: ['Berlin'] }],
  ])('empty queries follow a profile with %s', async (_n, prefs) => {
    serve('none', { workMode: 'any', ...prefs });
    renderWithClient(<SiteSuggestions {...props} queries="" />);
    expect(await screen.findByText('Your searches are empty, so these follow your profile: any work mode.')).toBeTruthy();
  });

  it('empty queries and an empty profile ask for input', async () => {
    serve('none', { workMode: 'any' });
    renderWithClient(<SiteSuggestions {...props} queries="" />);
    expect(await screen.findByText('Add searches or profile titles to get suggestions for your field.')).toBeTruthy();
  });

  it('empty queries while the profile fails ask for input', async () => {
    server.use(http.get('*/api/profile', () => HttpResponse.json({}, { status: 500 })), http.get('*/api/integrations', () => HttpResponse.json({ linkedin: { login: { state: 'none' } } })));
    renderWithClient(<SiteSuggestions {...props} queries="" />);
    expect(await screen.findByText('Add searches or profile titles to get suggestions for your field.')).toBeTruthy();
  });

  it('uses profile titles and locations as the text when queries are blank', async () => {
    serve('none', { workMode: 'any', titles: 'designer', locations: ['Berlin'] });
    renderWithClient(<SiteSuggestions {...props} queries="" />);
    expect(await open('dribbble.com')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add stepstone.de' })).toBeTruthy();
  });

  it('adds remote to the text for a remote profile', async () => {
    serve('none', { workMode: 'remote-only', titles: 'designer' });
    renderWithClient(<SiteSuggestions {...props} queries="" />);
    expect(await open('remote.co')).toBeTruthy();
  });

  it('names unmatched queries as general', async () => {
    serve();
    renderWithClient(<SiteSuggestions {...props} queries="zzz" />);
    expect(await screen.findByText('Nothing in your searches points to a field, so these are general sites.')).toBeTruthy();
  });

  it('names a field with no board', async () => {
    serve();
    renderWithClient(<SiteSuggestions {...props} queries="Registered nurse Toronto" />);
    expect(await screen.findByText('Picked for: healthcare, Canada. No healthcare board for Canada yet.')).toBeTruthy();
  });

  it('asks for a country when no region was searched', async () => {
    serve();
    renderWithClient(<SiteSuggestions {...props} queries="Registered nurse" />);
    expect(await screen.findByText('Picked for: healthcare. Add a country to see healthcare boards.')).toBeTruthy();
  });

  it('lists several missing fields and says boards', async () => {
    serve();
    const { unmount } = renderWithClient(<SiteSuggestions {...props} queries="Nurse and teacher Toronto" />);
    expect(await screen.findByText(/No healthcare, education boards for Canada yet\.$/)).toBeTruthy();
    unmount();
    renderWithClient(<SiteSuggestions {...props} queries="Nurse and teacher" />);
    expect(await screen.findByText(/Add a country to see healthcare, education boards\.$/)).toBeTruthy();
  });

  it('names fields and regions in words, never raw keys', async () => {
    serve();
    renderWithClient(<SiteSuggestions {...props} queries="Game developer remote Latin America, the Gulf" />);
    expect(await screen.findByText('Picked for: remote, tech, game dev, Latin America, the Gulf.')).toBeTruthy();
  });

  it('hides the boards heading when nothing was matched', async () => {
    serve();
    renderWithClient(<SiteSuggestions {...props} queries="zzz" />);
    await screen.findByText('Fits any search');
    expect(screen.queryByText('Job boards for this search')).toBeNull();
  });

  it('other tabs list their rows only, and the tab survives new queries', async () => {
    serve();
    const qc = testQueryClient();
    const ui = (q: string) => <QueryClientProvider client={qc}><SiteSuggestions {...props} queries={q} /></QueryClientProvider>;
    const { rerender } = render(ui(PROD));
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Company pages' }), { button: 0 });
    expect(screen.getByRole('tab', { name: 'Company pages' }).getAttribute('aria-selected')).toBe('true');
    expect(await open('jobs.lever.co')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add remoteok.com' })).toBeNull();
    expect(screen.queryByText('Fits any search')).toBeNull();
    rerender(ui('nurse'));
    expect(screen.getByRole('tab', { name: 'Company pages' }).getAttribute('aria-selected')).toBe('true');
  });

  it('puts Add all in the header beside the heading, only on For this search', async () => {
    serve('ok');
    renderWithClient(<SiteSuggestions {...props} />);
    const head = (await screen.findByRole('heading', { name: 'Where to look' })).parentElement as HTMLElement;
    expect(await within(head).findByRole('button', { name: /^Add all/ })).toBeTruthy();
    expect(within(head).queryByText(/^Picked for/)).toBeNull(); // the header is its own row, not the whole panel
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Company pages' }), { button: 0 });
    expect(within(head).queryByRole('button', { name: /^Add all/ })).toBeNull();
  });

  it('shows the reason, Add all and the done line only on For this search', async () => {
    serve('ok');
    const all = order.map((s) => s.domain);
    const qc = testQueryClient();
    const ui = (sites: string) => <QueryClientProvider client={qc}><SiteSuggestions {...props} sites={sites} /></QueryClientProvider>;
    const { rerender } = render(ui(''));
    await screen.findByRole('button', { name: /^Add all/ });
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Company pages' }), { button: 0 });
    expect(screen.queryByText(/^Picked for/)).toBeNull();
    rerender(ui(all.join('\n')));
    expect(screen.queryByText(/^✓/)).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'For this search' }), { button: 0 });
    expect(await screen.findByText(/^✓ Every/)).toBeTruthy();
  });

  it.each([
    ['panel', '✓ Every suggestion is in your Sites.'],
    ['chips', '✓ All suggested sites are in your list.'],
  ] as const)('says all are added (%s)', async (layout, text) => {
    serve('ok');
    const all = order.map((s) => s.domain).join('\n');
    renderWithClient(<SiteSuggestions {...props} layout={layout} sites={all} />);
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getAllByText(/^✓/)).toHaveLength(1);
  });

  it('warns when Sites is full', async () => {
    serve();
    renderWithClient(<SiteSuggestions {...props} full />);
    expect(await screen.findByText('Sites is full (1,000 characters). Remove a site to add another.')).toBeTruthy();
  });

  it('does not warn when Sites has room', async () => {
    serve();
    renderWithClient(<SiteSuggestions {...props} />);
    await open('apply.workable.com');
    expect(screen.queryByText(/Sites is full/)).toBeNull();
  });

  it('links the domain out safely', async () => {
    serve();
    renderWithClient(<SiteSuggestions {...props} />);
    const a = await screen.findByRole('link', { name: /linkedin\.com/ });
    expect(a.getAttribute('href')).toBe('https://linkedin.com');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toContain('noreferrer');
    expect(a.getAttribute('rel')).toContain('noopener');
    expect(a.querySelector('[aria-hidden="true"]')?.textContent).toBe('↗');
    expect(a.querySelector('.sr-only')?.textContent).toBe(' (opens in new tab)');
  });

  it('shows a company-page domain as plain text, not a link', async () => {
    serve();
    renderWithClient(<SiteSuggestions {...props} />);
    await open('greenhouse.io');
    expect(screen.queryByRole('link', { name: /greenhouse\.io/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /jobs\.lever\.co/ })).toBeNull();
    expect(screen.getByText('greenhouse.io')).toBeTruthy();
    expect(screen.getByRole('link', { name: /linkedin\.com/ })).toBeTruthy();
  });

  it('panel: no done line while LinkedIn still offers Add', async () => {
    serve('none');
    renderWithClient(<SiteSuggestions {...props} sites={rest} />);
    expect(await open('linkedin.com')).toBeTruthy();
    expect(screen.queryByText(/^✓/)).toBeNull();
  });

  it('names the most specific searched region in the missing-board line', async () => {
    serve();
    const { unmount } = renderWithClient(<SiteSuggestions {...props} queries="Nurse Berlin" />);
    expect(await screen.findByText(/No healthcare board for Germany yet\./)).toBeTruthy();
    unmount();
    renderWithClient(<SiteSuggestions {...props} queries="Nurse Paris" />);
    expect(await screen.findByText(/No healthcare board for Europe yet\./)).toBeTruthy();
  });
});

describe('SiteSuggestions empty profile', () => {
  it.each(['remote-only', 'remote-or-hybrid'])('a profile with no titles or locations shows no boards even when workMode is %s', async (workMode) => {
    serve('none', { workMode });
    renderWithClient(<SiteSuggestions {...props} queries="" />);
    await screen.findByText('Connect LinkedIn in Settings first');
    await new Promise((r) => setTimeout(r, 150)); // let the profile query settle too
    expect(screen.getByText('Add searches or profile titles to get suggestions for your field.')).toBeTruthy();
    expect(screen.queryByText('Job boards for this search')).toBeNull();
    expect(screen.getByText('Fits any search')).toBeTruthy();
  });
});


describe('SiteSuggestions chips', () => {
  it('shows chips for open rows and a disclosure with the tabs', async () => {
    serve();
    const onAdd = vi.fn();
    renderWithClient(<SiteSuggestions {...props} layout="chips" sites="greenhouse.io" onAdd={onAdd} />);
    const chips = await screen.findByRole('group', { name: 'Suggested sites' });
    fireEvent.click(within(chips).getByRole('button', { name: 'Add Workable (apply.workable.com)' }));
    expect(onAdd).toHaveBeenCalledWith(['apply.workable.com']);
    expect(within(chips).queryByRole('button', { name: /greenhouse\.io/ })).toBeNull();
    expect(within(chips).getByRole('button', { name: 'Add Lever (jobs.lever.co)' }).textContent).toContain('Lever');
    expect(within(chips).getByText('Suggested:')).toBeTruthy();
    const more = screen.getByText('Why these, and all sites').closest('details')!;
    expect(within(more).getByRole('tab', { name: 'For this search' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Where to look' })).toBeNull();
  });
});

describe('SiteSuggestions LinkedIn chip', () => {
  it.each(['none', 'expired'])('chips leave LinkedIn out when login is %s, and are done without it', async (state) => {
    serve(state);
    renderWithClient(<SiteSuggestions {...props} layout="chips" sites={rest} />);
    expect(await screen.findByText('✓ All suggested sites are in your list.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add LinkedIn (linkedin.com)' })).toBeNull();
  });
  it('chips include LinkedIn when signed in', async () => {
    serve('ok');
    renderWithClient(<SiteSuggestions {...props} layout="chips" sites={rest} />);
    const chips = await screen.findByRole('group', { name: 'Suggested sites' });
    expect(within(chips).getByRole('button', { name: 'Add LinkedIn (linkedin.com)' })).toBeTruthy();
    expect(screen.queryByText(/^✓/)).toBeNull();
  });
  it('chips drop LinkedIn from the group even when other chips are open', async () => {
    serve('none');
    renderWithClient(<SiteSuggestions {...props} layout="chips" />);
    const chips = await screen.findByRole('group', { name: 'Suggested sites' });
    expect(within(chips).queryByRole('button', { name: 'Add LinkedIn (linkedin.com)' })).toBeNull();
    expect(within(chips).getByRole('button', { name: 'Add Workable (apply.workable.com)' })).toBeTruthy();
  });
});

describe('SiteSuggestions focus and announcement after Add', () => {
  const chipName = (s: (typeof order)[number]) => `Add ${s.name} (${s.domain})`;

  it('panel: Add moves focus to the next open Add, then to Sites after the last', async () => {
    serve('ok');
    renderWithClient(<Host layout="panel" />);
    const first = await open(order[0].domain);
    first.focus();
    fireEvent.click(first);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: `Add ${order[1].domain}` }));
    const last = screen.getByRole('button', { name: `Add ${order[order.length - 1].domain}` });
    last.focus();
    fireEvent.click(last);
    expect(document.activeElement).toBe(screen.getByLabelText('Sites'));
  });

  it('panel: Add skips an already added next row', async () => {
    serve('ok');
    renderWithClient(<Host layout="panel" initial={order[1].domain} />);
    const first = await open(order[0].domain);
    first.focus();
    fireEvent.click(first);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: `Add ${order[2].domain}` }));
  });

  it('panel: Add all with every site open moves focus to Sites; a LinkedIn without login keeps its Add and takes focus', async () => {
    serve('ok');
    const { unmount } = renderWithClient(<Host layout="panel" />);
    await screen.findByText('Reads through your signed-in LinkedIn');
    fireEvent.click(screen.getByRole('button', { name: /^Add all/ }));
    expect(document.activeElement).toBe(screen.getByLabelText('Sites'));
    unmount();
    serve('none');
    renderWithClient(<Host layout="panel" />);
    fireEvent.click(await screen.findByRole('button', { name: /^Add all/ }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add linkedin.com' }));
  });

  it('chips: Add moves focus to the next chip, then to Sites even while a row without a chip stays open', async () => {
    serve('none'); // LinkedIn has no chip here, but its row inside the disclosure still offers Add
    renderWithClient(<Host layout="chips" />);
    const chips = await screen.findByRole('group', { name: 'Suggested sites' });
    const shown = order.filter((s) => s.domain !== 'linkedin.com');
    const first = within(chips).getByRole('button', { name: chipName(shown[0]) });
    first.focus();
    fireEvent.click(first);
    expect(document.activeElement).toBe(within(chips).getByRole('button', { name: chipName(shown[1]) }));
    for (const s of shown.slice(1)) fireEvent.click(within(chips).getByRole('button', { name: chipName(s) }));
    expect(screen.getByRole('button', { name: 'Add linkedin.com' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('Sites'));
  });

  it('announces what was added in a polite status', async () => {
    serve('ok');
    renderWithClient(<Host layout="panel" />);
    await screen.findByText('Reads through your signed-in LinkedIn');
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    fireEvent.click(await open(order[0].domain));
    expect(status.textContent).toBe(`Added ${order[0].domain} to Sites.`);
    fireEvent.click(screen.getByRole('button', { name: /^Add all/ }));
    expect(status.textContent).toBe(`Added ${order.length - 1} sites to Sites.`);
  });

  it('a refused Add (Sites full) neither moves focus nor announces, and later typing does not steal focus', async () => {
    serve('ok');
    renderWithClient(<Host layout="panel" initial={'a'.repeat(995)} />);
    const first = await open(order[0].domain);
    first.focus();
    fireEvent.click(first);
    expect(document.activeElement).toBe(first);
    expect(screen.getByRole('status').textContent).toBe('');
    fireEvent.change(screen.getByLabelText('Sites'), { target: { value: 'b' } });
    expect(document.activeElement).toBe(first);
  });

  it('focus waits for Sites to change to what Add produced: unrelated typing later does not steal it', async () => {
    serve('ok');
    const qc = testQueryClient();
    const ui = (sites: string) => <QueryClientProvider client={qc}><SiteSuggestions {...props} sites={sites} onAdd={vi.fn()} /></QueryClientProvider>;
    const { rerender } = render(ui(''));
    const first = await open(order[0].domain);
    first.focus();
    fireEvent.click(first); // the parent ignores onAdd here, so Sites never becomes what Add produced
    const elsewhere = screen.getByRole('button', { name: `Add ${order[3].domain}` });
    elsewhere.focus();
    rerender(ui('typed by the user'));
    expect(document.activeElement).toBe(elsewhere);
  });
});

describe('SiteSuggestions list focus, repeat announcements and heading levels', () => {
  it('narrow layout: Add in the open list moves focus to the next row in the list, not to a chip', async () => {
    serve('ok');
    renderWithClient(<Host layout="chips" />);
    await screen.findByText('Reads through your signed-in LinkedIn');
    const details = screen.getByText('Why these, and all sites').closest('details')!;
    fireEvent.click(screen.getByText('Why these, and all sites'));
    details.open = true;
    const first = within(details).getByRole('button', { name: `Add ${order[0].domain}` });
    first.focus();
    fireEvent.click(first);
    expect(document.activeElement).toBe(within(details).getByRole('button', { name: `Add ${order[1].domain}` }));
  });

  it('adding the same site twice replaces the status content so it is announced again', async () => {
    serve('ok');
    renderWithClient(<Host layout="panel" />);
    await screen.findByText('Reads through your signed-in LinkedIn');
    const status = screen.getByRole('status');
    const d = order[0].domain;
    fireEvent.click(await open(d));
    const before = status.firstElementChild;
    expect(status.textContent).toBe(`Added ${d} to Sites.`);
    fireEvent.change(screen.getByLabelText('Sites'), { target: { value: '' } });
    fireEvent.click(await open(d));
    expect(status.textContent).toBe(`Added ${d} to Sites.`);
    expect(status.firstElementChild).not.toBe(before);
  });

  it.each([['chips', 3], ['panel', 4]] as const)('group headings sit at the right level in %s layout', async (layout, level) => {
    serve('ok');
    renderWithClient(<Host layout={layout} />);
    expect(await screen.findByRole('heading', { name: 'Fits any search', level })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Job boards for this search', level })).toBeTruthy();
  });
});
