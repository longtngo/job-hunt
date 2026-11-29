import { useState } from 'react';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { addDays, localDay, MIN_DAY, type ActivityEvent } from '@jh/shared';
import { server } from '../../test/setup';
import { job, renderWithClient } from '../../test/fixtures';
import { ActivityPage } from './ActivityPage';
import { dateTime } from '@/lib/format';
import { DEFAULT_FILTERS, type ActivityFilters } from './logic';

const day = (n: number) => addDays(localDay(), -n);
let seq = 0;
const ev = (o: Partial<ActivityEvent> = {}): ActivityEvent => ({ at: `${day(0)}T10:00:00`, kind: 'added', who: 'you', jobId: 1, failed: false, applied: false, text: `Event ${++seq}`, detail: null, ...o });
const many = (n: number, o: Partial<ActivityEvent> = {}) => Array.from({ length: n }, (_, i) => ev({ at: `${day(0)}T${String(10 + (i % 12)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00`, ...o }));

let events: ActivityEvent[] | 'error';
let activityCalls = 0;
let jobs = [job(1, { company: 'Acme', title: 'Dev' })];
beforeEach(() => {
  seq = 0; activityCalls = 0; events = []; jobs = [job(1, { company: 'Acme', title: 'Dev' })];
  server.use(
    http.get('*/api/activity', () => { activityCalls++; return events === 'error' ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json({ events }); }),
    http.get('*/api/jobs', () => HttpResponse.json({ jobs, rejected: [], noProfile: false, line: 5 })),
  );
});

const seen: { filters: ActivityFilters; opened: number[]; added: number } = { filters: DEFAULT_FILTERS, opened: [], added: 0 };
function Harness({ initial = DEFAULT_FILTERS }: { initial?: ActivityFilters }) {
  const [f, setF] = useState(initial);
  seen.filters = f;
  return <ActivityPage filters={f} onFilters={(n) => { seen.filters = n; setF(n); }} onOpen={(id) => seen.opened.push(id)} onAdd={() => { seen.added++; }} />;
}
const show = (initial?: ActivityFilters) => { seen.opened = []; seen.added = 0; return renderWithClient(<Harness initial={initial} />); };
const rows = () => document.querySelectorAll('li[data-row]');
const btn = (name: string | RegExp) => screen.getByRole('button', { name });
const box = (name: RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
const click = (name: string | RegExp) => fireEvent.click(btn(name));
const radio = (name: string) => screen.getByRole('radio', { name });
const pick = (name: string) => fireEvent.click(radio(name));
const resetInCard = () => fireEvent.click(within(screen.getByText(/^No activity matches/).parentElement!).getByRole('button', { name: 'Reset filters' }));
const ready = async () => { await screen.findByRole('heading', { name: 'Activity' }); };

describe('ActivityPage states', () => {
  it('loading shows a busy skeleton, then the page', async () => {
    events = many(1);
    const { container } = show();
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy();
    await ready();
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('error says so and Retry fetches again', async () => {
    events = 'error';
    show();
    expect(await screen.findByText(/Could not load your activity\./)).toBeTruthy();
    const before = activityCalls;
    events = many(1);
    click('Retry');
    await ready();
    expect(activityCalls).toBeGreaterThan(before);
  });

  it('empty: nothing recorded, Add jobs calls onAdd', async () => {
    show();
    expect(await screen.findByText('Nothing has happened yet.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Activity' })).toBeNull();
    click('Add jobs');
    expect(seen.added).toBe(1);
  });

  it('no match names the range and Reset filters returns to the defaults', async () => {
    events = [ev({ kind: 'ai', who: 'ai' })];
    show();
    expect(await screen.findByText('No activity matches these filters in the last 7 days.')).toBeTruthy();
    pick('All time'); // events exist in all time, but AI work is off
    expect(await screen.findByText('No activity matches these filters in all time.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('From'), { target: { value: day(3) } });
    expect(await screen.findByText('No activity matches these filters in this range.')).toBeTruthy();
    pick('Job');
    resetInCard();
    expect(seen.filters).toEqual(DEFAULT_FILTERS);
  });
});

describe('ActivityPage filters', () => {
  it('defaults: Last 7 days pressed, AI work unticked, grouped by Day', async () => {
    events = many(1);
    show();
    await ready();
    expect(radio('Last 7 days').getAttribute('aria-checked')).toBe('true');
    expect(radio('Today').getAttribute('aria-checked')).toBe('false');
    expect(radio('Day').getAttribute('aria-checked')).toBe('true');
    expect(radio('Job').getAttribute('aria-checked')).toBe('false');
    expect(box(/^AI work/).checked).toBe(false);
    expect(box(/^Jobs added/).checked).toBe(true);
    expect(radio('Anyone').getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('button', { name: /^Reset filters$/ })).toBeNull();
  });

  it('ticking AI work shows its rows; a failed AI run shows while unticked', async () => {
    events = [ev({ kind: 'ai', who: 'ai', text: 'Read the post' }), ev({ kind: 'ai', who: 'ai', failed: true, text: 'Reading the post failed' }), ev({ text: 'Kept one' })];
    show();
    await screen.findByText('Kept one');
    expect(screen.queryByText('Read the post')).toBeNull();
    const failed = screen.getByText('Reading the post failed');
    expect(failed.className).toContain('text-destructive');
    expect(screen.getByText('Kept one').className).not.toContain('text-destructive');
    fireEvent.click(box(/^AI work/));
    expect(screen.getByText('Read the post')).toBeTruthy();
    expect(rows().length).toBe(3);
  });

  it('kind counts include unticked successful events and ignore the tile', async () => {
    events = [ev({ kind: 'ai', who: 'ai' }), ev({ kind: 'ai', who: 'ai' }), ev({ kind: 'ai', who: 'ai', failed: true }), ev({ kind: 'dismiss' })];
    show();
    await ready();
    expect(box(/^AI work/).closest('label')!.textContent).toContain('3');
    click(/^Dismissed/);
    expect(box(/^AI work/).closest('label')!.textContent).toContain('3');
    expect(box(/^Dismissed & archived/).closest('label')!.textContent).toContain('1');
  });

  it('All and None', async () => {
    events = [ev({ text: 'ok' }), ev({ kind: 'search', who: 'app', jobId: null, failed: true, text: 'search failed' })];
    show();
    await screen.findByText('ok');
    click('None of the kinds');
    expect(screen.queryByText('ok')).toBeNull();
    expect(screen.getByText('search failed')).toBeTruthy();
    click('All kinds');
    expect(screen.getByText('ok')).toBeTruthy();
    expect(box(/^AI work/).checked).toBe(true);
  });

  it('Done by, Job text and Only failures narrow the list', async () => {
    events = [ev({ text: 'by you' }), ev({ who: 'app', text: 'by app' }), ev({ failed: true, who: 'app', text: 'app broke' })];
    show();
    await screen.findByText('by you');
    pick('App');
    expect(rows().length).toBe(2);
    fireEvent.click(box(/^Only failures/));
    expect(rows().length).toBe(1);
    fireEvent.click(box(/^Only failures/));
    fireEvent.change(screen.getByLabelText('Filter by job'), { target: { value: 'BROKE' } });
    expect(rows().length).toBe(1);
    expect(screen.getByText('app broke')).toBeTruthy();
  });

  it('date inputs: a day sets custom; clearing a date clears it; a bad year is ignored', async () => {
    events = [ev({ at: `${day(3)}T10:00:00` }), ev({ at: `${day(0)}T10:00:00` })];
    show();
    await ready();
    fireEvent.change(screen.getByLabelText('From'), { target: { value: day(4) } });
    expect(seen.filters).toMatchObject({ preset: 'custom', from: day(4) });
    expect(radio('Last 7 days').getAttribute('aria-checked')).toBe('false');
    expect(rows().length).toBe(2);
    fireEvent.change(screen.getByLabelText('To'), { target: { value: day(1) } });
    expect(seen.filters.to).toBe(day(1));
    expect(rows().length).toBe(1);
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '' } });
    expect(seen.filters.to).toBe(day(1)); // emptied mid-edit: nothing is cleared until the field is left
    fireEvent.blur(screen.getByLabelText('To'));
    expect(seen.filters.to).toBeNull();
    expect(rows().length).toBe(2);
  });

  it('typing From 0002-11-29 keeps the previous range and the chart bars', async () => {
    events = [ev({ at: `${day(5)}T10:00:00` }), ev({ at: `${day(0)}T10:00:00` })];
    show();
    await ready();
    const bars = () => document.querySelectorAll('[role="img"][aria-label^="Events per day"] > *').length;
    const before = bars();
    expect(before).toBe(6);
    const prev = seen.filters;
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '0002-11-29' } });
    expect(seen.filters).toBe(prev);
    expect(bars()).toBe(before);
  });

  it('the mobile Filters button folds the rail and names the state', async () => {
    events = many(1);
    show();
    await ready();
    const b = btn(/^Filters/);
    expect(b.textContent).toBe('Filters · by day · Last 7 days');
    expect(b.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById(b.getAttribute('aria-controls')!)?.getAttribute('aria-label')).toBe('Filters'); // points at the rail
    fireEvent.click(b);
    expect(b.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(box(/^AI work/));
    expect(btn(/^Filters/).textContent).toBe('Filters (on) · by day · Last 7 days');
    pick('Job');
    expect(btn(/^Filters/).textContent).toBe('Filters (on) · by job · Last 7 days');
  });
});

describe('ActivityPage totals and chart', () => {
  it('an unticked kind lowers its tile; a failed row still counts', async () => {
    events = [ev({ kind: 'added' }), ev({ kind: 'added' }), ev({ kind: 'search', jobId: null, who: 'app', failed: true })];
    show();
    await ready();
    expect(btn(/^Jobs added/).textContent).toContain('2');
    fireEvent.click(box(/^Jobs added/));
    expect(btn(/^Jobs added/).textContent).toContain('0');
    fireEvent.click(box(/^Search runs/));
    expect(btn(/^Failures/).textContent).toContain('1');
  });

  it('tiles: pressing filters list and heading, What counts stay, pressing again clears', async () => {
    events = [ev({ kind: 'added' }), ev({ kind: 'added' }), ev({ kind: 'dismiss' }), ev({ kind: 'status', applied: true }), ev({ kind: 'search', jobId: null, who: 'app', failed: true })];
    show();
    await ready();
    expect(screen.getByText('5 events · Last 7 days')).toBeTruthy();
    const tile = btn(/^Jobs added/);
    expect(tile.getAttribute('aria-pressed')).toBe('false');
    expect(tile.textContent).toContain('Click to show only these');
    fireEvent.click(tile);
    expect(tile.getAttribute('aria-pressed')).toBe('true');
    expect(tile.textContent).toContain('Showing only these');
    expect(rows().length).toBe(2);
    expect(screen.getByText('2 events · Last 7 days')).toBeTruthy();
    expect(box(/^Dismissed & archived/).closest('label')!.textContent).toContain('1');
    expect(btn(/^Applied/).textContent).toContain('1');
    fireEvent.click(tile);
    expect(rows().length).toBe(5);
    expect(tile.getAttribute('aria-pressed')).toBe('false');
  });

  it('the Failures number is red only above zero', async () => {
    events = [ev({ failed: true })];
    const { unmount } = show();
    await ready();
    expect(btn(/^Failures/).querySelector('[data-num]')!.className).toContain('text-destructive');
    expect(btn(/^Jobs added/).querySelector('[data-num]')!.className).not.toContain('text-destructive');
    unmount();
    events = [ev()];
    show();
    await ready();
    expect(btn(/^Failures/).querySelector('[data-num]')!.textContent).toBe('0');
    expect(btn(/^Failures/).querySelector('[data-num]')!.className).not.toContain('text-destructive');
  });

  it('chart: hidden for one day, bars count the list rows over the span', async () => {
    events = [ev({ at: `${day(2)}T10:00:00` }), ev({ at: `${day(2)}T11:00:00` }), ev({ at: `${day(2)}T12:00:00`, kind: 'ai', who: 'ai' })];
    show();
    await ready();
    const img = () => document.querySelector('[role="img"][aria-label^="Events per day"]');
    expect(img()!.children.length).toBe(3);
    expect(screen.getByText(/busiest day: 2/)).toBeTruthy(); // the AI row is unticked, so not counted
    fireEvent.click(box(/^AI work/));
    expect(screen.getByText(/busiest day: 3/)).toBeTruthy();
    pick('Today');
    expect(img()).toBeNull();
  });
});

describe('ActivityPage lists', () => {
  it('Reset after paging, a kind change and a 0-count tile returns to defaults and 60 rows', async () => {
    events = many(70);
    show();
    await screen.findByText('Show 10 more (10 left)');
    click('Show 10 more (10 left)');
    expect(rows().length).toBe(70);
    fireEvent.click(box(/^Search runs/));
    click(/^Dismissed/);
    expect(screen.getByText('No activity matches these filters in the last 7 days.')).toBeTruthy();
    resetInCard();
    expect(seen.filters).toEqual(DEFAULT_FILTERS);
    expect(rows().length).toBe(60);
    expect(screen.queryByRole('button', { name: /Reset filters/ })).toBeNull();
  });

  it('Reset also returns Group by to Day', async () => {
    events = many(2);
    show();
    await ready();
    pick('Job');
    fireEvent.click(box(/^AI work/));
    click(/^Reset filters$/);
    expect(seen.filters.group).toBe('day');
  });

  it('the paging button counts what is left: 70 rows read Show 10 more', async () => {
    events = many(70);
    show();
    expect(await screen.findByText('Show 10 more (10 left)')).toBeTruthy();
  });

  it('paging: 130 rows show 60, more, and a filter change goes back to 60', async () => {
    events = many(130);
    show();
    await screen.findByText('Show 60 more (70 left)');
    expect(rows().length).toBe(60);
    click('Show 60 more (70 left)');
    expect(rows().length).toBe(120);
    expect(screen.getByText('Show 10 more (10 left)')).toBeTruthy();
    pick('Job');
    pick('Day');
    expect(rows().length).toBe(60);
    click('Show 60 more (70 left)');
    fireEvent.change(screen.getByLabelText('Filter by job'), { target: { value: 'event' } });
    expect(rows().length).toBe(60);
  });

  it('Day cards: Today and Yesterday headers with counts, older days by date', async () => {
    events = [ev(), ev({ at: `${day(1)}T10:00:00` }), ev({ at: `${day(1)}T11:00:00` }), ev({ at: `${day(4)}T10:00:00` })];
    show();
    await ready();
    const fmt = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    expect(screen.getByText(`Today · ${fmt(day(0))}`)).toBeTruthy();
    expect(screen.getByText(`Yesterday · ${fmt(day(1))}`).parentElement!.textContent).toContain('2');
    expect(screen.getByText(fmt(day(4)))).toBeTruthy();
    // Each card is a region named by its own heading, so a row can be found inside one day.
    expect(within(screen.getByRole('region', { name: new RegExp(`^Today · ${fmt(day(0))}`) })).getAllByRole('listitem')).toHaveLength(1);
    expect(within(screen.getByRole('region', { name: new RegExp(`^Yesterday · ${fmt(day(1))}`) })).getAllByRole('listitem')).toHaveLength(2);
  });

  it('a row shows the job link, detail and Done by pill; the link opens the job; a missing job reads Job #id', async () => {
    events = [ev({ text: 'Moved to Applied', detail: 'because', jobId: 1, who: 'ai' }), ev({ text: 'Gone one', jobId: 9 }), ev({ text: 'Searched', jobId: null, who: 'app', kind: 'search' })];
    show();
    await screen.findByText('Moved to Applied');
    const r = screen.getByText('Moved to Applied').closest('li')!;
    expect(within(r).getByText('because')).toBeTruthy();
    expect(within(r).getByText('AI')).toBeTruthy();
    fireEvent.click(within(r).getByRole('button', { name: /Acme/ }));
    expect(seen.opened).toEqual([1]);
    fireEvent.click(btn('Job #9'));
    expect(seen.opened).toEqual([1, 9]);
    expect(within(screen.getByText('Searched').closest('li')!).queryByRole('button')).toBeNull();
  });

  it('hostile names render as text', async () => {
    const name = '-$x | [y]* \n z';
    jobs = [job(1, { company: name, title: '' })];
    events = [ev({ text: '-$a | [b]*\nc', detail: '$d | [e]*' })];
    show();
    expect(await screen.findByText('-$a | [b]* c', { normalizer: (s) => s.replace(/\s+/g, ' ') })).toBeTruthy();
    expect(screen.getByRole('button', { name: /\$x \| \[y\]\*/ })).toBeTruthy();
    expect(screen.getByText('$d | [e]*')).toBeTruthy();
  });

  it('Group by Job: cards, top two open, the no-job card, latest move ignores the kind filter', async () => {
    jobs = [1, 2, 3].map((i) => job(i, { company: `Co${i}`, title: 'T' }));
    // newest first, as the API sends them
    events = [
      ev({ jobId: 2, kind: 'ai', who: 'ai', text: 'Read', at: `${day(0)}T11:30:00` }), ev({ jobId: 1, kind: 'rating', text: 'Rated', at: `${day(0)}T10:00:00` }),
      ev({ jobId: 2, text: 'Added Co2', at: `${day(0)}T09:00:00` }), ev({ jobId: 1, kind: 'status', text: 'Moved to Applied', at: `${day(1)}T10:00:00` }),
      ev({ jobId: 3, text: 'Added Co3', at: `${day(2)}T09:00:00` }), ev({ jobId: null, kind: 'search', who: 'app', text: 'Ran search', at: `${day(3)}T09:00:00` }),
    ];
    show();
    await ready();
    pick('Job');
    expect(screen.getByText('Not about one job (searches, learning)')).toBeTruthy();
    expect(screen.getByText('2 events')).toBeTruthy();
    expect(document.querySelectorAll('li[data-row] button').length).toBe(0); // no job link inside a job card
    expect(btn(/Co2/).textContent).toContain(dateTime(`${day(0)}T09:00:00`)); // last activity is the newest LISTED row: the hidden AI run (11:30) does not count
    expect(btn(/Co2/).textContent).not.toContain(dateTime(`${day(0)}T11:30:00`));
    // order: job 1 (rated today 10:00), job 2, job 3, no-job; top two open
    const heads = screen.getAllByRole('button', { expanded: true }).map((b) => b.textContent);
    expect(heads.some((t) => t!.includes('Co1'))).toBe(true);
    expect(heads.some((t) => t!.includes('Co2'))).toBe(true);
    expect(screen.getAllByRole('button', { expanded: false }).some((b) => b.textContent!.includes('Co3'))).toBe(true);
    expect(screen.getByText(/Last activity .* · Moved to Applied/)).toBeTruthy();
    // untick Status changes: the status row leaves the list, the header still names the move
    fireEvent.click(box(/^Status changes/));
    expect(screen.queryByText('Moved to Applied', { selector: 'li *' })).toBeNull();
    expect(screen.getByText(/Last activity .* · Moved to Applied/)).toBeTruthy();
    expect(screen.getAllByText('1 event').length).toBe(4);
  });

  it('a job card names its newest move: dismiss, status or added, with those kinds unticked', async () => {
    jobs = [1, 2, 3].map((i) => job(i, { company: `Co${i}`, title: 'T' }));
    events = [
      ev({ jobId: 1, kind: 'dismiss', text: 'Archived', at: `${day(0)}T12:00:00` }), ev({ jobId: 1, kind: 'rating', text: 'Rated', at: `${day(0)}T11:00:00` }),
      ev({ jobId: 1, kind: 'status', text: 'Moved to Applied', at: `${day(1)}T10:00:00` }),
      ev({ jobId: 2, kind: 'rating', text: 'Rated 2', at: `${day(0)}T09:30:00` }), ev({ jobId: 2, kind: 'added', text: 'Added Co2', at: `${day(0)}T09:00:00` }),
      ev({ jobId: 3, kind: 'rating', text: 'Rated 3', at: `${day(0)}T08:00:00` }),
    ];
    show();
    await ready();
    pick('Job');
    for (const k of [/^Status changes/, /^Dismissed & archived/, /^Jobs added/]) fireEvent.click(box(k));
    const head = (n: string) => btn(new RegExp(n)).textContent;
    expect(head('Co1')).toContain(' · Archived');
    expect(head('Co2')).toContain(' · Added Co2');
    expect(head('Co3')).toMatch(/Last activity [^·]*\d event/);
  });

  it('an open job card shows 50 rows and a button for the rest', async () => {
    jobs = [job(1)];
    events = Array.from({ length: 55 }, (_, i) => ev({ jobId: 1, kind: 'rating', text: `Rated ${i}`, at: `${day(0)}T10:${String(59 - i).padStart(2, '0')}:00` }));
    show();
    await ready();
    pick('Job');
    expect(document.querySelectorAll('li[data-row]').length).toBe(50);
    click('Show 5 more for this job');
    expect(document.querySelectorAll('li[data-row]').length).toBe(55);
    expect(screen.queryByText(/more for this job/)).toBeNull();
  });

  it('Group by Job pages by jobs', async () => {
    jobs = Array.from({ length: 25 }, (_, i) => job(i + 1));
    events = Array.from({ length: 25 }, (_, i) => ev({ jobId: i + 1 }));
    show();
    await ready();
    pick('Job');
    expect(await screen.findByText('Show more jobs (5 left)')).toBeTruthy();
    click('Show more jobs (5 left)');
    expect(screen.queryByText(/Show more jobs/)).toBeNull();
    expect(screen.getAllByText('1 event').length).toBe(25);
  });
});

const input = (l: string) => screen.getByLabelText(l) as HTMLInputElement;

describe('ActivityPage date fields', () => {
  it('a year typed digit by digit never clears From', async () => {
    events = [ev({ at: `${day(3)}T10:00:00` }), ev({ at: `${day(0)}T10:00:00` })];
    show();
    await ready();
    const prev = seen.filters;
    fireEvent.change(input('From'), { target: { value: '0002-11-20' } });
    expect(seen.filters).toBe(prev);
    fireEvent.change(input('From'), { target: { value: '' } });
    expect(seen.filters).toBe(prev); // not custom, not null
    expect(rows().length).toBe(2);
    fireEvent.change(input('From'), { target: { value: '2025-11-20' } });
    expect(seen.filters).toMatchObject({ preset: 'custom', from: '2025-11-20' });
    expect(input('From').value).toBe('2025-11-20');
  });

  it('Enter on an empty field clears it; blur on a half-typed value goes back to the applied day', async () => {
    events = many(1);
    show();
    await ready();
    fireEvent.change(input('From'), { target: { value: day(4) } });
    fireEvent.change(input('From'), { target: { value: '' } });
    expect(seen.filters.from).toBe(day(4));
    fireEvent.keyDown(input('From'), { key: 'Enter' });
    expect(seen.filters).toMatchObject({ preset: 'custom', from: null });
    fireEvent.change(input('To'), { target: { value: '0002-01-01' } });
    expect(input('To').value).toBe('0002-01-01');
    fireEvent.blur(input('To'));
    expect(input('To').value).toBe(day(0));
    expect(seen.filters.to).toBeNull();
    fireEvent.change(input('To'), { target: { value: '' } });
    fireEvent.blur(input('To'));
    expect(input('To').value).toBe(day(0)); // cleared: To follows today and shows it
  });

  it('a preset click replaces the shown days; blurring an unchanged field changes nothing', async () => {
    events = many(1);
    show();
    await ready();
    fireEvent.blur(input('From'));
    fireEvent.blur(input('To'));
    expect(seen.filters).toBe(DEFAULT_FILTERS);
    expect(input('From').value).toBe(day(6));
    pick('Today');
    expect(input('From').value).toBe(day(0));
  });

  it('editing From on a preset keeps To following today; editing To keeps the preset day as From', async () => {
    events = many(1);
    show();
    await ready();
    fireEvent.change(input('From'), { target: { value: day(3) } });
    expect(seen.filters).toMatchObject({ preset: 'custom', from: day(3), to: null });
    pick('Last 30 days');
    fireEvent.change(input('To'), { target: { value: day(1) } });
    expect(seen.filters).toMatchObject({ preset: 'custom', from: day(29), to: day(1) });
  });

  it('the chips are real radios: one Tab stop, ArrowRight selects the next and moves focus; the date inputs are not in a radiogroup', async () => {
    events = many(1);
    show();
    await ready();
    radio('Anyone').focus();
    fireEvent.keyDown(radio('Anyone'), { key: 'ArrowRight' });
    await waitFor(() => expect(seen.filters.who).toBe('you')); // Radix moves focus on the next tick
    expect(document.activeElement).toBe(radio('You'));
    expect(radio('You').getAttribute('aria-checked')).toBe('true');
    expect(radio('Anyone').getAttribute('aria-checked')).toBe('false');
    for (const l of ['From', 'To']) expect(input(l).closest('[role="radiogroup"]')).toBeNull();
    expect(radio('Today').closest('[role="radiogroup"]')).toBe(radio('Last 30 days').closest('[role="radiogroup"]'));
  });

  it('a preset click clears a custom From and To, so the next edit starts clean and Reset filters goes away', async () => {
    events = [ev({ at: `${day(3)}T10:00:00` }), ev({ at: `${day(0)}T10:00:00` })];
    show();
    await ready();
    fireEvent.change(input('To'), { target: { value: day(5) } });
    expect(seen.filters).toMatchObject({ preset: 'custom', to: day(5) });
    expect(screen.getAllByRole('button', { name: 'Reset filters' }).length).toBeGreaterThan(0); // the rail's, and the empty list's
    pick('Last 7 days');
    expect(seen.filters).toMatchObject({ preset: '7', from: null, to: null });
    expect(screen.queryByRole('button', { name: 'Reset filters' })).toBeNull(); // equal to the defaults
    fireEvent.change(input('From'), { target: { value: day(4) } });
    expect(seen.filters).toMatchObject({ preset: 'custom', from: day(4), to: null }); // no stale To comes back
    expect(rows().length).toBe(2);
  });

  it('a From after To, or a To before From, is not applied and goes back on blur', async () => {
    events = many(1);
    show();
    await ready();
    fireEvent.change(input('To'), { target: { value: day(3) } });
    expect(seen.filters).toMatchObject({ preset: 'custom', to: day(3) });
    const prev = seen.filters;
    fireEvent.change(input('From'), { target: { value: day(1) } });
    expect(seen.filters).toBe(prev);
    fireEvent.blur(input('From'));
    expect(input('From').value).toBe(day(6));
    fireEvent.change(input('To'), { target: { value: day(8) } });
    expect(seen.filters).toBe(prev);
    fireEvent.blur(input('To'));
    expect(input('To').value).toBe(day(3));
    expect([input('From').max, input('To').min]).toEqual([day(3), day(6)]);
  });

  it('a To after today is not applied and goes back on blur', async () => {
    events = many(1);
    show();
    await ready();
    const prev = seen.filters;
    fireEvent.change(input('To'), { target: { value: addDays(day(0), 3) } });
    expect(seen.filters).toBe(prev);
    fireEvent.blur(input('To'));
    expect(seen.filters).toBe(prev);
    expect(input('To').value).toBe(day(0));
  });

  it('a half-typed date (badInput) goes back to the applied day on blur and Enter; only a truly empty field clears', async () => {
    events = many(1);
    show();
    await ready();
    fireEvent.change(input('From'), { target: { value: day(4) } });
    const half = (l: string) => { Object.defineProperty(input(l), 'validity', { value: { badInput: true }, configurable: true }); };
    half('From');
    fireEvent.change(input('From'), { target: { value: '' } });
    fireEvent.blur(input('From'));
    expect(seen.filters.from).toBe(day(4));
    expect(input('From').value).toBe(day(4));
    fireEvent.change(input('From'), { target: { value: '' } });
    fireEvent.keyDown(input('From'), { key: 'Enter' });
    expect(seen.filters.from).toBe(day(4));
    expect(input('From').value).toBe(day(4));
    Object.defineProperty(input('From'), 'validity', { value: { badInput: false }, configurable: true });
    fireEvent.change(input('From'), { target: { value: '' } });
    fireEvent.blur(input('From'));
    expect(seen.filters.from).toBeNull();
  });

  it('a half-typed date over a field with no applied day puts the DOM value back to empty', async () => {
    events = many(1);
    show();
    await ready();
    pick('All time'); // From shows nothing
    const el = input('From');
    Object.defineProperty(el, 'validity', { value: { badInput: true }, configurable: true });
    Object.defineProperty(el, 'value', { value: 'junk', writable: true, configurable: true });
    fireEvent.blur(el);
    expect(seen.filters.from).toBeNull();
    expect(el.value).toBe('');
  });
});

describe('ActivityPage old dates and counts', () => {
  it('a year-2 row with All time starts the chart at MIN_DAY', async () => {
    events = [ev({ at: '0002-11-20T10:00:00' }), ev({ at: `${day(0)}T10:00:00` })];
    show();
    await ready();
    pick('All time');
    const img = document.querySelector('[role="img"][aria-label^="Events per day"]')!;
    expect(img.children.length).toBeLessThan(11_000);
    expect((img.children[0] as HTMLElement).title).toMatch(new RegExp(`^${MIN_DAY}:`));
    expect(img.getAttribute('aria-label')).toBe(`Events per day, ${MIN_DAY} to ${day(0)}, busiest day: 1`);
  });

  it('a year-2 row sorts before today and its card is titled, not "Invalid Date"; a row whose time cannot be read is left out', async () => {
    events = [ev({ at: `${day(0)}T10:00:00`, text: 'now' }), ev({ at: '0002-11-20T10:00:00', text: 'ancient' }), ev({ at: 'garbage', text: 'broken' })];
    show();
    await ready();
    pick('All time');
    const titles = Array.from(document.querySelectorAll('h3[id^="day-"]')).map((h) => h.id);
    expect(titles).toEqual([`day-${day(0)}`, 'day-0002-11-20']);
    expect(screen.getByText('ancient')).toBeTruthy();
    expect(screen.queryByText('broken')).toBeNull();
    for (const h of document.querySelectorAll('h3[id^="day-"]')) expect(h.textContent).not.toContain('Invalid Date');
    expect(document.getElementById('day-0002-11-20')!.textContent).toMatch(/^Wed, Nov 20/);
  });

  it('a day card counts the whole day, not the 60 rows shown', async () => {
    events = many(61);
    show();
    await ready();
    expect(rows().length).toBe(60);
    expect(screen.getByRole('region', { name: /^Today/ }).querySelector('h3')!.textContent).toMatch(/61$/);
  });

  it('a 200 with no events array, or a non-array one, is the load error', async () => {
    server.use(http.get('*/api/activity', () => HttpResponse.json({})));
    const { unmount } = show();
    expect((await screen.findByRole('alert')).textContent).toContain('Could not load your activity.');
    unmount();
    server.use(http.get('*/api/activity', () => HttpResponse.json({ events: 'oops' })));
    show();
    expect((await screen.findByRole('alert')).textContent).toContain('Could not load your activity.');
  });
});

describe('ActivityPage job cards after a filter change', () => {
  it('the top two cards of the new list are open', async () => {
    jobs = [1, 2, 3].map((i) => job(i, { company: `Co${i}`, title: 'T' }));
    events = [1, 2, 3].map((i) => ev({ jobId: i, at: `${day(0)}T1${i}:00:00` })).reverse();
    show();
    await ready();
    pick('Job');
    expect(screen.getAllByRole('button', { expanded: false }).some((b) => b.textContent!.includes('Co1'))).toBe(true);
    fireEvent.change(screen.getByLabelText('Filter by job'), { target: { value: 'Co1' } });
    const open = screen.getAllByRole('button', { expanded: true }).map((b) => b.textContent);
    expect(open.some((t) => t!.includes('Co1'))).toBe(true);
  });
});

describe('ActivityPage focus', () => {
  it('Reset filters in the rail and in the empty card focuses the Activity heading', async () => {
    events = many(2);
    show();
    await ready();
    fireEvent.click(box(/^AI work/));
    click(/^Reset filters$/);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Activity' }));
    (document.activeElement as HTMLElement).blur();
    pick('Job');
    fireEvent.click(box(/^Jobs added/));
    resetInCard();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Activity' }));
  });

  it('the last Show more focuses the first new row; an earlier one leaves focus on the button', async () => {
    events = many(130);
    show();
    await screen.findByText('Show 60 more (70 left)');
    const first = btn('Show 60 more (70 left)');
    first.focus();
    fireEvent.click(first);
    expect(document.activeElement).toBe(btn('Show 10 more (10 left)')); // more pages remain: the button keeps focus
    fireEvent.click(btn('Show 10 more (10 left)'));
    expect(document.activeElement).toBe(rows()[120]);
  });

  it('the last Show more jobs focuses the first new card', async () => {
    jobs = Array.from({ length: 21 }, (_, i) => job(i + 1));
    events = Array.from({ length: 21 }, (_, i) => ev({ jobId: i + 1 }));
    show();
    await ready();
    pick('Job');
    click('Show more jobs (1 left)');
    expect(document.activeElement).toBe(screen.getAllByRole('button', { expanded: false }).at(-1));
  });

  it('Show more for this job focuses the first row it adds', async () => {
    jobs = [job(1)];
    events = Array.from({ length: 55 }, (_, i) => ev({ jobId: 1, kind: 'rating', text: `Rated ${i}`, at: `${day(0)}T10:${String(59 - i).padStart(2, '0')}:00` }));
    show();
    await ready();
    pick('Job');
    click('Show 5 more for this job');
    expect(document.activeElement).toBe(rows()[50]);
  });
});

describe('ActivityPage accessibility', () => {
  it('rail groups are named by their headings; single choices are radios', async () => {
    events = many(1);
    show();
    await ready();
    for (const n of ['Group by', 'Date range', 'What', 'Done by', 'Job']) expect(screen.getByRole('group', { name: n })).toBeTruthy();
    for (const n of ['Group by', 'Date range', 'Done by']) expect(screen.getByRole('radiogroup', { name: n })).toBeTruthy();
    expect(screen.getAllByRole('radiogroup').length).toBe(3);
    expect(radio('Day').getAttribute('aria-checked')).toBe('true');
    expect(radio('Job').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('textbox', { name: 'Filter by job' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All kinds' }).textContent).toBe('All'); // the name holds the visible word
    expect(screen.getByRole('button', { name: 'None of the kinds' }).textContent).toBe('None');
  });

  it('tile hints are hidden from assistive tech; the chart label names its span and peak', async () => {
    events = [ev({ at: `${day(2)}T10:00:00` }), ev({ at: `${day(2)}T11:00:00` })];
    show();
    await ready();
    expect(btn(/^Jobs added/).getAttribute('aria-pressed')).toBe('false');
    const hints = screen.getAllByText('Click to show only these');
    expect(hints.length).toBe(6);
    for (const h of hints) expect(h.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('img', { name: `Events per day, ${day(2)} to ${day(0)}, busiest day: 2` })).toBeTruthy();
  });
});
