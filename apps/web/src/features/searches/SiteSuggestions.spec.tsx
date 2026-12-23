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
const props = { compact: false, queries: PROD, sites: '', full: false, onAdd: vi.fn() };
// A domain can sit in two groups of "All sites": the first of them.
const open = async (domain: string) => (await screen.findAllByRole('button', { name: `Add ${domain}` }))[0];
const add = (domain: string) => screen.getAllByRole('button', { name: `Add ${domain}` })[0];
const groups = () => screen.getByText('All sites, by group').closest('details') as HTMLElement;
const boards = suggestSites(PROD).boards;
const order = [...boards, ...ANY_SEARCH];
const rest = order.filter((s) => s.domain !== 'linkedin.com').map((s) => s.domain).join('\n');

// A parent that owns the Sites text, the way the Search form does.
function Host({ initial = '' }: { initial?: string }) {
  const [sites, setSites] = useState(initial);
  return (
    <>
      <textarea id="search-sites" aria-label="Sites" value={sites} onChange={(e) => setSites(e.target.value)} />
      <SiteSuggestions compact={false} queries={PROD} sites={sites} full={false} onAdd={(d) => setSites(addSites(sites, d).sites)} />
    </>
  );
}

describe('SiteSuggestions panel', () => {
  it('shows groups, reason, and adds one site', async () => {
    serve();
    const onAdd = vi.fn();
    renderWithClient(<SiteSuggestions {...props} onAdd={onAdd} />);
    expect(await screen.findByRole('heading', { name: 'Job boards for this search', level: 3 })).toBeTruthy();
    for (const name of ['Fits any search', 'Company pages', 'Remote', 'Startups', 'Tech', 'Other']) expect(screen.getByRole('heading', { name, level: 3 })).toBeTruthy();
    expect(screen.getByText(/^Picked for:/)).toBeTruthy();
    fireEvent.click(await open('apply.workable.com'));
    expect(onAdd).toHaveBeenCalledWith(['apply.workable.com']);
  });

  it('marks an added site and Add all skips LinkedIn without a login', async () => {
    serve('none');
    const onAdd = vi.fn();
    renderWithClient(<SiteSuggestions {...props} sites="greenhouse.io" onAdd={onAdd} />);
    await open('apply.workable.com');
    const row = screen.getAllByText('greenhouse.io')[0].closest('li') as HTMLElement;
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
    await screen.findAllByText('Reads through your signed-in LinkedIn');
    expect(add('linkedin.com')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Add all/ })).toBeNull();
  });

  it.each([
    ['ok', 'Reads through your signed-in LinkedIn'],
    ['expired', 'LinkedIn login expired; log in again in Settings'],
    ['none', 'Connect LinkedIn in Settings first'],
  ])('LinkedIn note for %s', async (state, text) => {
    serve(state);
    renderWithClient(<SiteSuggestions {...props} />);
    expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
  });

  it('LinkedIn note defaults to none while integrations load', async () => {
    server.use(
      http.get('*/api/profile', () => HttpResponse.json({ preferences: { workMode: 'any', titles: '', locations: [] } })),
      http.get('*/api/integrations', () => new Promise<never>(() => undefined)),
    );
    renderWithClient(<SiteSuggestions {...props} />);
    expect((await screen.findAllByText('Connect LinkedIn in Settings first')).length).toBeGreaterThan(0);
  });

  it('shows a site note on other rows', async () => {
    serve();
    renderWithClient(<SiteSuggestions {...props} />);
    expect((await screen.findAllByText('Some posts are closed or need Premium')).length).toBeGreaterThan(0);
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
    expect(add('stepstone.de')).toBeTruthy();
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

  it('each group lists its own sites', async () => {
    serve();
    renderWithClient(<SiteSuggestions {...props} />);
    const list = (await screen.findByRole('heading', { name: 'Company pages' })).nextElementSibling as HTMLElement;
    expect(within(list).getByText('jobs.lever.co')).toBeTruthy();
    expect(within(list).queryByText('remoteok.com')).toBeNull();
  });

  it('says once that all are added', async () => {
    serve('ok');
    renderWithClient(<SiteSuggestions {...props} sites={order.map((s) => s.domain).join('\n')} />);
    expect(await screen.findByText('✓ All suggested sites are in your list.')).toBeTruthy();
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
    const a = (await screen.findAllByRole('link', { name: /linkedin\.com/ }))[0];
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
    expect(screen.getAllByText('greenhouse.io').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: /linkedin\.com/ }).length).toBeGreaterThan(0);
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
    await screen.findAllByText('Connect LinkedIn in Settings first');
    await new Promise((r) => setTimeout(r, 150)); // let the profile query settle too
    expect(screen.getByText('Add searches or profile titles to get suggestions for your field.')).toBeTruthy();
    expect(screen.queryByText('Job boards for this search')).toBeNull();
    expect(screen.getByText('Fits any search')).toBeTruthy();
  });
});


describe('SiteSuggestions chips', () => {
  it('shows chips for open sites, the added ones as added, and a fold with all sites by group', async () => {
    serve();
    const onAdd = vi.fn();
    renderWithClient(<SiteSuggestions {...props} sites="greenhouse.io" onAdd={onAdd} />);
    const chips = await screen.findByRole('group', { name: 'Suggested sites' });
    fireEvent.click(within(chips).getByRole('button', { name: 'Add Workable (apply.workable.com)' }));
    expect(onAdd).toHaveBeenCalledWith(['apply.workable.com']);
    expect(within(chips).queryByRole('button', { name: /greenhouse\.io/ })).toBeNull();
    expect(within(chips).getByText('greenhouse.io added')).toBeTruthy();
    expect(within(chips).getByRole('button', { name: 'Add Lever (jobs.lever.co)' }).textContent).toContain('jobs.lever.co');
    expect(within(chips).getByText('Suggested:')).toBeTruthy();
    expect(within(groups()).getByRole('heading', { name: 'Fits any search' })).toBeTruthy();
  });
});

describe('a site whose parent domain is already listed', () => {
  it('shows as added, in the chips and in the groups', async () => {
    serve();
    renderWithClient(<SiteSuggestions {...props} sites="lever.co" />);
    const chips = await screen.findByRole('group', { name: 'Suggested sites' });
    expect(within(chips).getByText('jobs.lever.co added')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /jobs\.lever\.co/ })).toBeNull();
    expect(within(screen.getAllByText('jobs.lever.co')[0].closest('li') as HTMLElement).getByText('Added')).toBeTruthy();
  });
});

describe('SiteSuggestions LinkedIn chip', () => {
  it.each(['none', 'expired'])('chips leave LinkedIn out when login is %s, and are done without it', async (state) => {
    serve(state);
    renderWithClient(<SiteSuggestions {...props} sites={rest} />);
    expect(await screen.findByText('✓ All suggested sites are in your list.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add LinkedIn (linkedin.com)' })).toBeNull();
  });
  it('chips include LinkedIn when signed in', async () => {
    serve('ok');
    renderWithClient(<SiteSuggestions {...props} sites={rest} />);
    const chips = await screen.findByRole('group', { name: 'Suggested sites' });
    expect(within(chips).getByRole('button', { name: 'Add LinkedIn (linkedin.com)' })).toBeTruthy();
    expect(screen.queryByText(/^✓/)).toBeNull();
  });
  it('chips drop LinkedIn from the group even when other chips are open', async () => {
    serve('none');
    renderWithClient(<SiteSuggestions {...props} />);
    const chips = await screen.findByRole('group', { name: 'Suggested sites' });
    expect(within(chips).queryByRole('button', { name: 'Add LinkedIn (linkedin.com)' })).toBeNull();
    expect(within(chips).getByRole('button', { name: 'Add Workable (apply.workable.com)' })).toBeTruthy();
  });
});

describe('SiteSuggestions focus and announcement after Add', () => {
  const chipName = (s: (typeof order)[number]) => `Add ${s.name} (${s.domain})`;

  it('list: Add moves focus to the next open Add, then to Sites after the last', async () => {
    serve('ok');
    renderWithClient(<Host />);
    await screen.findAllByText('Reads through your signed-in LinkedIn');
    const first = within(groups()).getAllByRole('button', { name: `Add ${order[0].domain}` })[0];
    first.focus();
    fireEvent.click(first);
    expect(document.activeElement).toBe(add(order[1].domain));
    const last = within(groups()).getAllByRole('button', { name: /^Add / }).at(-1) as HTMLElement;
    last.focus();
    fireEvent.click(last);
    expect(document.activeElement).toBe(screen.getByLabelText('Sites'));
  });

  it('panel: Add skips an already added next row', async () => {
    serve('ok');
    renderWithClient(<Host initial={order[1].domain} />);
    const first = await open(order[0].domain);
    first.focus();
    fireEvent.click(first);
    expect(document.activeElement).toBe(add(order[2].domain));
  });

  it('Add all with every site open moves focus to Sites; with LinkedIn left out, too', async () => {
    serve('ok');
    renderWithClient(<Host />);
    await screen.findAllByText('Reads through your signed-in LinkedIn');
    fireEvent.click(screen.getByRole('button', { name: /^Add all/ }));
    expect(document.activeElement).toBe(screen.getByLabelText('Sites'));
  });

  it('chips: Add moves focus to the next chip, then to Sites even while a row without a chip stays open', async () => {
    serve('none'); // LinkedIn has no chip here, but its row inside the disclosure still offers Add
    renderWithClient(<Host />);
    const chips = await screen.findByRole('group', { name: 'Suggested sites' });
    const shown = order.filter((s) => s.domain !== 'linkedin.com');
    const first = within(chips).getByRole('button', { name: chipName(shown[0]) });
    first.focus();
    fireEvent.click(first);
    expect(document.activeElement).toBe(within(chips).getByRole('button', { name: chipName(shown[1]) }));
    for (const s of shown.slice(1)) fireEvent.click(within(chips).getByRole('button', { name: chipName(s) }));
    expect(add('linkedin.com')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('Sites'));
  });

  it('announces what was added in a polite status', async () => {
    serve('ok');
    renderWithClient(<Host />);
    await screen.findAllByText('Reads through your signed-in LinkedIn');
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    fireEvent.click(await open(order[0].domain));
    expect(status.textContent).toBe(`Added ${order[0].domain} to Sites.`);
    fireEvent.click(screen.getByRole('button', { name: /^Add all/ }));
    expect(status.textContent).toBe(`Added ${order.length - 1} sites to Sites.`);
  });

  it('a refused Add (Sites full) neither moves focus nor announces, and later typing does not steal focus', async () => {
    serve('ok');
    renderWithClient(<Host initial={'a'.repeat(995)} />);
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
    const elsewhere = add(order[3].domain);
    elsewhere.focus();
    rerender(ui('typed by the user'));
    expect(document.activeElement).toBe(elsewhere);
  });
});

describe('SiteSuggestions list focus, repeat announcements and heading levels', () => {
  it('Add in the open list moves focus to the next row in the list, not to a chip', async () => {
    serve('ok');
    renderWithClient(<Host />);
    await screen.findAllByText('Reads through your signed-in LinkedIn');
    fireEvent.click(screen.getByText('All sites, by group'));
    const first = within(groups()).getAllByRole('button', { name: `Add ${order[0].domain}` })[0];
    first.focus();
    fireEvent.click(first);
    expect(document.activeElement).toBe(within(groups()).getAllByRole('button', { name: `Add ${order[1].domain}` })[0]);
  });

  it('adding the same site twice replaces the status content so it is announced again', async () => {
    serve('ok');
    renderWithClient(<Host />);
    await screen.findAllByText('Reads through your signed-in LinkedIn');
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

});
