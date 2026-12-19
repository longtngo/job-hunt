import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { localDay } from '@jh/shared';
import { job, renderWithClient, testQueryClient } from '../../test/fixtures';
import { Inbox } from './Inbox';
import { RejectedSection } from './Rejected';

const noop = () => undefined;
const KEY = 'jh.inboxFolded';
const view = (jobs: ReturnType<typeof job>[], rejected: React.ComponentProps<typeof Inbox>['rejected'] = []) =>
  renderWithClient(<Inbox jobs={jobs} selectedId={null} onOpen={noop} onAdd={noop} onBoard={noop} rejected={rejected} line={5} />);
const toggle = (name: string | RegExp) => within(screen.getByRole('heading', { name })).getByRole('button');
const failed = (id: number, company: string) => job(id, { company, status: 'initialized', score: null, error: { run: 'read', kind: 'removed', message: 'gone' } });
const reading = (id: number, company: string) => job(id, { company, status: 'initialized', score: null, progress: { step: 1, label: 'Reading' } });
const all = () => [
  job(1, { company: 'Acme' }), job(2, { company: 'Beta' }), failed(3, 'Fail Co'), reading(4, 'Read Co'),
  job(5, { status: 'applied', followUpOn: localDay(), company: 'Up Co', title: 'Dev' }),
];

describe('Inbox folds', () => {
  beforeEach(() => localStorage.removeItem(KEY));

  it('every section header is a button with aria-expanded and folds its body', () => {
    view(all());
    for (const [name, role] of [['Up next', 'listitem'], ['Needs your attention', 'article'], ['To decide', 'article'], ['Being read and researched', 'article']] as const) {
      const region = () => within(screen.getByRole('region', { name }));
      expect(toggle(name).getAttribute('aria-expanded')).toBe('true');
      expect(region().queryAllByRole(role).length).toBeGreaterThan(0);
      fireEvent.click(toggle(name));
      expect(toggle(name).getAttribute('aria-expanded')).toBe('false');
      expect(region().queryAllByRole(role)).toHaveLength(0);
      fireEvent.click(toggle(name));
      expect(region().queryAllByRole(role).length).toBeGreaterThan(0);
    }
  });

  it('every section header has the same size: Snoozed, Being read and Needs your attention match To decide', () => {
    view([...all(), job(6, { company: 'Snz Co', status: 'snoozed', snoozeUntil: new Date(Date.now() + 864e5).toISOString(), snoozedFrom: 'ingested' })]);
    const cls = (id: string) => document.getElementById(id)!.className;
    for (const id of ['inbox-snoozed', 'inbox-reading', 'inbox-attention']) {
      expect(document.getElementById(id), id).not.toBeNull();
      expect(cls(id)).toBe(cls('inbox-todecide'));
    }
    expect(cls('inbox-todecide')).toContain('text-lg');
  });

  it('folded header shows the count and first names, outside the heading', () => {
    view([1, 2, 3, 4, 5].map((i) => job(i, { company: `Co${i}` })));
    fireEvent.click(toggle('To decide'));
    expect(screen.queryAllByRole('article')).toHaveLength(0);
    const head = screen.getByRole('heading', { name: 'To decide' }).parentElement!;
    expect(head.textContent).toBe('To decide5Co1, Co2, Co3 +2');
    expect(screen.getByRole('heading', { name: 'To decide' }).textContent).toBe('To decide');
  });

  it('a folded Up next names three jobs at most, "Company - Title", and counts the rest', () => {
    const d = localDay();
    view([1, 2, 3, 4, 5].map((i) => job(i, { status: 'applied', followUpOn: d, company: `Co${i}`, title: i === 2 ? undefined : `T${i}` })));
    fireEvent.click(toggle('Up next'));
    expect(screen.getByRole('heading', { name: 'Up next' }).parentElement!.querySelector('[data-summary]')!.textContent).toBe('Co1 - T1, Co2, Co3 - T3 +2');
  });

  it('open shows the subtitle and actions, not the summary; folded shows the summary only', () => {
    view([job(1, { company: 'Acme' }), job(2, { company: 'Beta' })]);
    expect(screen.getByText('2 researched, best fit first')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Select' })).toBeTruthy();
    expect(document.querySelector('[data-summary]')).toBeNull();
    fireEvent.click(toggle('To decide'));
    expect(screen.queryByText(/researched, best fit first/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Select' })).toBeNull();
    expect(document.querySelector('[data-summary]')!.textContent).toBe('Acme, Beta');
  });

  it('a company name with $ | [ * - and a newline renders literally in the folded line', () => {
    const name = '-A $1 | [x] *y*\nB';
    view([job(1, { company: name })]);
    fireEvent.click(toggle('To decide'));
    const line = document.querySelector('[data-summary]')!;
    expect(line.textContent).toBe(name);
    expect(line.children).toHaveLength(0);
  });

  it('fold state survives a remount from jh.inboxFolded', () => {
    const u = view(all());
    fireEvent.click(toggle('To decide'));
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ 'inbox-todecide': true });
    u.unmount();
    view(all());
    expect(toggle('To decide').getAttribute('aria-expanded')).toBe('false');
    expect(toggle('Up next').getAttribute('aria-expanded')).toBe('true');
  });

  it('the Duplicates and Low score groups fold through the Inbox and start folded after a remount', () => {
    const rej = [{ jobId: 9, eventId: 90, score: 3, below: 5, refresh: false, at: new Date(2026, 10, 20, 12).toISOString() }];
    const jobs = [...all(), job(9, { status: 'done', outcome: 'Abandoned', score: 3 })];
    const u = view(jobs, rej);
    fireEvent.click(toggle('Low score (1) below your line of 5'));
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ 'inbox-rejected-low': true });
    u.unmount();
    view(jobs, rej);
    expect(toggle('Low score (1) below your line of 5').getAttribute('aria-expanded')).toBe('false');
    expect(toggle(/^Duplicates/).getAttribute('aria-expanded')).toBe('true');
  });

  it.each(['not json', '[true]', '{"inbox-todecide":"yes"}', 'null'])('bad jh.inboxFolded %s gives the defaults', (bad) => {
    localStorage.setItem(KEY, bad);
    view(all());
    expect(toggle('To decide').getAttribute('aria-expanded')).toBe('true');
    expect(toggle('Up next').getAttribute('aria-expanded')).toBe('true');
  });

  it('a rail chip opens a folded section and focuses its heading', () => {
    // The section is open by the time the Rail scrolls (flushSync): the page is its full length when the heading goes to the top.
    const open: number[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => { open.push(document.querySelectorAll('article').length); });
    localStorage.setItem(KEY, JSON.stringify({ 'inbox-todecide': true }));
    view([job(1)]);
    expect(screen.queryAllByRole('article')).toHaveLength(0);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Inbox sections' })).getByText('To decide'));
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(open).toEqual([1]);
    expect(document.activeElement).toBe(document.getElementById('inbox-todecide'));
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ 'inbox-todecide': false });
  });

  it('a rail chip on an open section changes no fold and saves nothing', () => {
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(noop);
    view([job(1)]);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Inbox sections' })).getByText('To decide'));
    expect(toggle('To decide').getAttribute('aria-expanded')).toBe('true');
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('RejectedSection mounted alone renders open and saves nothing', () => {
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><RejectedSection entries={[]} jobs={[]} line={5} onOpen={noop} /></QueryClientProvider>);
    const b = within(screen.getByRole('heading', { name: 'Rejected automatically' })).getByRole('button');
    expect(b.getAttribute('aria-expanded')).toBe('true');
    const err = vi.fn();
    window.addEventListener('error', err);
    fireEvent.click(b);
    window.removeEventListener('error', err);
    expect(err).not.toHaveBeenCalled();
    expect(b.getAttribute('aria-expanded')).toBe('true');
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('only To decide carries data-focus-home', () => {
    view(all(), [{ jobId: 9, eventId: 90, score: 3, below: 5, refresh: false, at: new Date(2026, 10, 20, 12).toISOString() }]);
    expect([...document.querySelectorAll('[data-focus-home]')].map((e) => e.id)).toEqual(['inbox-todecide']);
  });
});
