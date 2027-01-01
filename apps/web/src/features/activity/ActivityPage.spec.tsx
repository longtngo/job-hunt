import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse, delay } from 'msw';
import { addDays, localDay, MIN_DAY, type ActivityEvent } from '@jh/shared';
import { server } from '../../test/setup';
import { job, renderWithClient, testQueryClient } from '../../test/fixtures';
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
let slow = 0;
beforeEach(() => {
  seq = 0; activityCalls = 0; events = []; slow = 0; jobs = [job(1, { company: 'Acme', title: 'Dev' })];
  server.use(
    http.get('*/api/activity', async () => { activityCalls++; const answer = events; await delay(slow); return answer === 'error' ? HttpResponse.json({ message: 'x' }, { status: 500 }) : HttpResponse.json({ events: answer }); }),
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
const click = (name: string | RegExp) => fireEvent.click(btn(name));
const ready = async () => { await screen.findByRole('heading', { name: 'Activity' }); };
const heading = () => screen.getByRole('heading', { name: 'Activity' });
const picker = (title: string) => document.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!;
const openMenu = (title: string) => { fireEvent.keyDown(picker(title), { key: 'Enter' }); return screen.getByRole('menu', { name: title }); };
const shut = () => fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
/** Pick one entry of a picker, then close the menu if it stayed open. */
const choose = (title: string, item: string | RegExp) => {
  const menu = openMenu(title);
  fireEvent.click(within(menu).getByText(item).closest('[role^="menuitem"]')!);
  if (screen.queryByRole('menu')) shut();
};
const range = (item: string) => choose('Time range', item);
const tick = (item: string | RegExp) => choose('Kinds of event', item);
const group = (by: 'day' | 'job') => choose('Grouping', `Grouped by ${by}`);
const tile = (name: string) => within(screen.getByRole('group', { name: 'Show only' })).getByRole('button', { name: new RegExp(`${name}$`) });
const num = (name: string) => Number(tile(name).querySelector('[data-num]')!.textContent);
const chart = () => screen.queryByRole('img', { name: /^Events per day/ });
const chartSum = () => [...chart()!.querySelectorAll('[title]')].reduce((n, b) => n + Number(/: (\d+) event/.exec(b.getAttribute('title')!)![1]), 0);
const dayTotals = () => [...document.querySelectorAll('h3[id^="day-"] > span:last-child')].map((e) => Number(e.textContent));
const total = () => Number(heading().nextElementSibling!.textContent!.split(' ')[0]);
const kindCount = (label: string) => {
  const menu = openMenu('Kinds of event');
  const n = within(menu).getByRole('menuitemcheckbox', { name: new RegExp(`^${label}`) }).lastElementChild!.textContent;
  shut();
  return Number(n);
};
const pickDates = async () => { range('Pick dates...'); return screen.findByRole('dialog', { name: 'Pick dates' }); };
const input = (l: string) => screen.getByLabelText(l) as HTMLInputElement;
const type = (l: string, value: string) => fireEvent.change(input(l), { target: { value } });
const dates = async (from: string | null, to: string | null) => {
  await pickDates();
  if (from !== null) type('From', from);
  if (to !== null) type('To', to);
  click('Show');
};

describe('ActivityPage states', () => {
  it('names a link folded into a job you have, which is no job of the list', async () => {
    events = [ev({ jobId: 7 })];
    server.use(http.get('*/api/jobs', () => HttpResponse.json({ jobs: [], rejected: [], noProfile: false, line: 5, folded: [{ jobId: 7, company: 'Folded Co', title: 'Cook', url: 'https://x.test/7' }] })));
    show();
    expect(await screen.findByText(/Folded Co, Cook/)).toBeTruthy();
  });

  it('loading shows a busy skeleton, then the page', async () => {
    events = many(1);
    const { container } = show();
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy();
    await ready();
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('error says so; Retry fetches again, and after a slow answer focus is on the heading', async () => {
    events = 'error';
    show();
    expect((await screen.findByRole('alert')).textContent).toContain('Could not load your activity.');
    const before = activityCalls;
    events = many(1);
    slow = 1500;
    btn('Retry').focus();
    click('Retry');
    await screen.findByRole('heading', { name: 'Activity' }, { timeout: 4000 });
    expect(activityCalls).toBeGreaterThan(before);
    await waitFor(() => expect(document.activeElement).toBe(heading()));
  });

  it('empty: nothing recorded, Add jobs calls onAdd', async () => {
    show();
    expect(await screen.findByRole('heading', { name: 'Nothing has happened yet.' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Activity' })).toBeNull();
    click('Add jobs');
    expect(seen.added).toBe(1);
  });

  it('no match names the range; Show everything shows every event and keeps the grouping', async () => {
    events = [ev({ kind: 'ai', who: 'ai', at: `${day(40)}T10:00:00` })];
    show({ ...DEFAULT_FILTERS, group: 'job' });
    expect(await screen.findByRole('heading', { name: 'Nothing here matches' })).toBeTruthy();
    expect(screen.getByText('No events match these filters in the last 7 days.')).toBeTruthy();
    range('All time'); // still nothing: AI work is off
    expect(screen.getByText('No events match these filters in all time.')).toBeTruthy();
    btn('Show everything').focus();
    click('Show everything');
    expect(rows().length).toBe(1);
    expect(seen.filters).toMatchObject({ group: 'job', preset: 'all' });
    expect(document.activeElement).toBe(heading());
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

describe('ActivityPage filters', () => {
  it('defaults: the last 7 days, all but AI work, by anyone, grouped by day, nothing to reset', async () => {
    events = many(1);
    show();
    await ready();
    expect(['Time range', 'Kinds of event', 'Done by', 'Grouping'].map((t) => picker(t).textContent)).toEqual(['Last 7 days', 'All but AI work', 'By anyone', 'Grouped by day']);
    expect(screen.queryByRole('button', { name: 'Reset filters' })).toBeNull();
    const menu = openMenu('Kinds of event');
    expect(within(menu).getByRole('menuitemcheckbox', { name: /^AI work/ }).getAttribute('aria-checked')).toBe('false');
    expect(within(menu).getByRole('menuitemcheckbox', { name: /^Jobs added/ }).getAttribute('aria-checked')).toBe('true');
  });

  it('ticking AI work shows its rows and keeps the menu open; a failed AI run shows while unticked', async () => {
    events = [ev({ kind: 'ai', who: 'ai', text: 'Read the post' }), ev({ kind: 'ai', who: 'ai', failed: true, text: 'Reading the post failed' }), ev({ text: 'Kept one' })];
    show();
    await screen.findByText('Kept one');
    expect(screen.queryByText('Read the post')).toBeNull();
    const failed = screen.getByText('Reading the post failed').parentElement!;
    expect(failed.className).toContain('text-mid');
    expect(screen.getByText('Kept one').parentElement!.className).not.toContain('text-mid');
    const menu = openMenu('Kinds of event');
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: /^AI work/ }));
    expect(screen.getByRole('menu')).toBe(menu); // several can be set in one go
    shut();
    expect(screen.getByText('Read the post')).toBeTruthy();
    expect(rows().length).toBe(3);
    expect(picker('Kinds of event').textContent).toBe('All kinds');
  });

  it('kind counts include unticked successful events and ignore the tile', async () => {
    events = [ev({ kind: 'ai', who: 'ai' }), ev({ kind: 'ai', who: 'ai' }), ev({ kind: 'ai', who: 'ai', failed: true }), ev({ kind: 'dismiss' })];
    show();
    await ready();
    expect(kindCount('AI work')).toBe(3);
    fireEvent.click(tile('Passed, filtered or archived'));
    expect(kindCount('AI work')).toBe(3);
    expect(kindCount('Passed, filtered or archived')).toBe(1);
  });

  it('All kinds and No kinds', async () => {
    events = [ev({ text: 'ok' }), ev({ kind: 'search', who: 'app', jobId: null, failed: true, text: 'search failed' })];
    show();
    await screen.findByText('ok');
    tick('No kinds');
    expect(screen.queryByText('ok')).toBeNull();
    expect(screen.getByText('search failed')).toBeTruthy();
    expect(picker('Kinds of event').textContent).toBe('No kinds');
    tick('All kinds');
    expect(screen.getByText('ok')).toBeTruthy();
    expect(seen.filters.kinds).toContain('ai');
  });

  it('Done by, the text box and Only failures narrow the list', async () => {
    events = [ev({ text: 'by you' }), ev({ who: 'app', text: 'by app' }), ev({ failed: true, who: 'app', text: 'app broke' })];
    show();
    await screen.findByText('by you');
    choose('Done by', 'By the app');
    expect(rows().length).toBe(2);
    tick('Only failures');
    expect(rows().length).toBe(1);
    expect(picker('Kinds of event').textContent).toBe('All but AI work, failures only');
    tick('Only failures');
    fireEvent.change(screen.getByLabelText('Find in activity'), { target: { value: 'BROKE' } });
    expect(rows().length).toBe(1);
    expect(screen.getByText('app broke')).toBeTruthy();
    click('Reset filters');
    expect(seen.filters).toEqual(DEFAULT_FILTERS);
  });
});

describe('ActivityPage: totals, chart, list and day totals count the same events', () => {
  const mixed = () => [
    ev({ kind: 'added' }), ev({ kind: 'added', who: 'app', at: `${day(1)}T10:00:00` }), ev({ kind: 'dismiss', at: `${day(1)}T11:00:00` }),
    ev({ kind: 'status', applied: true, at: `${day(2)}T10:00:00` }), ev({ kind: 'rating', at: `${day(3)}T10:00:00` }),
    ev({ kind: 'search', jobId: null, who: 'app', failed: true, at: `${day(4)}T10:00:00` }), ev({ kind: 'ai', who: 'ai', at: `${day(5)}T10:00:00` }),
    ev({ kind: 'added', at: `${day(20)}T10:00:00` }),
  ];
  const agree = (n: number) => {
    expect(total()).toBe(n);
    expect(rows().length).toBe(n);
    expect(dayTotals().reduce((a, b) => a + b, 0)).toBe(n);
    if (chart()) expect(chartSum()).toBe(n);
  };
  const tiles = () => ['Jobs added', 'Applied', 'Interviews', 'Passed, filtered or archived', 'Ratings', 'Failures'].map(num);

  it('under each filter', async () => {
    events = mixed();
    show();
    await ready();
    agree(6); expect(tiles()).toEqual([2, 1, 0, 1, 1, 1]);
    expect(chart()!.querySelectorAll('[title]').length).toBe(7); // the whole range picked, empty days included
    range('Today'); agree(1); expect(tiles()).toEqual([1, 0, 0, 0, 0, 0]);
    range('All time'); agree(7); expect(tiles()).toEqual([3, 1, 0, 1, 1, 1]);
    range('Last 7 days');
    choose('Done by', 'By the app'); agree(2); expect(tiles()).toEqual([1, 0, 0, 0, 0, 1]);
    choose('Done by', 'By anyone');
    tick('Jobs added'); agree(4); expect(tiles()).toEqual([0, 1, 0, 1, 1, 1]);
    tick('Jobs added');
    tick('Only failures'); agree(1); expect(tiles()).toEqual([0, 0, 0, 0, 0, 1]);
    tick('Only failures');
    fireEvent.change(screen.getByLabelText('Find in activity'), { target: { value: 'Acme' } }); agree(5); expect(tiles()).toEqual([2, 1, 0, 1, 1, 0]);
    fireEvent.change(screen.getByLabelText('Find in activity'), { target: { value: '' } });
    await dates(day(2), day(1)); agree(3); expect(tiles()).toEqual([1, 1, 0, 1, 0, 0]);
  });

  it('a pressed total: the list, chart and day totals are its number; the others keep theirs; pressing again clears', async () => {
    events = mixed();
    show();
    await ready();
    const before = tiles();
    fireEvent.click(tile('Jobs added'));
    expect(tile('Jobs added').getAttribute('aria-pressed')).toBe('true');
    agree(before[0]);
    expect(tiles()).toEqual(before);
    fireEvent.click(tile('Jobs added'));
    expect(tile('Jobs added').getAttribute('aria-pressed')).toBe('false');
    agree(6);
  });

  it('day totals are the whole day, and do not change when more is loaded', async () => {
    events = [...many(70), ...Array.from({ length: 5 }, () => ev({ at: `${day(1)}T10:00:00` }))];
    show();
    await ready();
    expect(rows().length).toBe(60);
    expect(dayTotals()).toEqual([70]);
    expect(total()).toBe(75);
    expect(chartSum()).toBe(75);
    click('Show 15 more');
    expect(rows().length).toBe(75);
    expect(dayTotals()).toEqual([70, 5]);
  });

  it('the Failures number is amber only above zero', async () => {
    events = [ev({ failed: true })];
    const { unmount } = show();
    await ready();
    expect(tile('Failures').querySelector('[data-num]')!.className).toContain('text-mid');
    expect(tile('Jobs added').querySelector('[data-num]')!.className).not.toContain('text-mid');
    unmount();
    events = [ev()];
    show();
    await ready();
    expect(tile('Failures').querySelector('[data-num]')!.textContent).toBe('0');
    expect(tile('Failures').querySelector('[data-num]')!.className).not.toContain('text-mid');
  });

  it('chart: hidden for one day; the label names its span and busiest day; each bar says its day', async () => {
    events = [ev({ at: `${day(2)}T10:00:00` }), ev({ at: `${day(2)}T11:00:00` }), ev({ at: `${day(2)}T12:00:00`, kind: 'ai', who: 'ai' })];
    show();
    await ready();
    expect(chart()!.getAttribute('aria-label')).toContain(`Events per day, ${day(6)} to ${day(0)}, busiest day: 2. `);
    expect(screen.getByText('Busiest day: 2')).toBeTruthy(); // the AI row is unticked, so not counted
    expect(within(chart()!).getByText('Today')).toBeTruthy();
    tick('AI work');
    expect(screen.getByText('Busiest day: 3')).toBeTruthy();
    range('Today');
    expect(chart()).toBeNull();
  });

  // All time from MIN_DAY draws about 10,000 bars: 0.4 s alone, 7.6 s on a busy machine, past the 5 s default.
  it('a year-2 row with All time starts the chart at MIN_DAY', async () => {
    events = [ev({ at: '0002-11-20T10:00:00' }), ev({ at: `${day(0)}T10:00:00` })];
    show();
    await ready();
    range('All time');
    expect(chart()!.children.length).toBeLessThan(11_000);
    expect(chart()!.getAttribute('aria-label')).toBe(`Events per day, ${MIN_DAY} to ${day(0)}, busiest day: 1`);
  }, 30_000);
});

describe('ActivityPage dates of your own', () => {
  const two = () => [ev({ at: `${day(3)}T10:00:00` }), ev({ at: `${day(0)}T10:00:00` })];

  it('the box starts on the days shown; Show applies them and the button names them; an end of today follows today', async () => {
    events = two();
    show();
    await ready();
    const box = await pickDates();
    expect([input('From').value, input('To').value]).toEqual([day(6), day(0)]);
    type('From', day(4));
    type('To', day(1));
    click('Show');
    expect(box.isConnected).toBe(false);
    expect(seen.filters).toMatchObject({ preset: 'custom', from: day(4), to: day(1) });
    expect(rows().length).toBe(1);
    expect(picker('Time range').textContent).toMatch(/ to /);
    await waitFor(() => expect(document.activeElement).toBe(picker('Time range')));
    await dates(null, day(0));
    expect(seen.filters).toMatchObject({ from: day(4), to: null });
  });

  it.each([
    ['the end before the start', () => [day(1), day(3)], 'The end date is before the start.'],
    ['an end after today', () => [day(1), addDays(day(0), 2)], 'The end date is after today.'],
    ['a start after today', () => [addDays(day(0), 2), ''], 'The start date is after today.'],
    ['a half-typed year', () => ['0002-11-20', day(0)], 'Pick a date from 2000 on.'],
  ])('%s is refused and nothing changes', async (_, values, says) => {
    events = two();
    show();
    await ready();
    const prev = seen.filters;
    const [from, to] = values();
    await dates(from, to);
    expect(screen.getByRole('alert').textContent).toBe(says);
    expect(seen.filters).toBe(prev);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  });

  it('a half-typed date is refused: it is not an empty one', async () => {
    events = two();
    show();
    await ready();
    const prev = seen.filters;
    await pickDates();
    type('From', '');
    Object.defineProperty(input('From'), 'validity', { value: { badInput: true }, configurable: true });
    click('Show');
    expect(screen.getByRole('alert').textContent).toBe('Finish the date, or clear it.');
    expect(seen.filters).toBe(prev);
  });

  it('an empty From means from the start', async () => {
    events = [...two(), ev({ at: `${day(400)}T10:00:00` })];
    show();
    await ready();
    await dates('', null);
    expect(seen.filters).toMatchObject({ preset: 'custom', from: null, to: null });
    expect(rows().length).toBe(3);
    expect(picker('Time range').textContent).toMatch(/^Up to /);
  });

  it('Cancel changes nothing; a preset drops the dates, so Reset filters goes away', async () => {
    events = two();
    show();
    await ready();
    const prev = seen.filters;
    await pickDates();
    type('From', day(1));
    click('Cancel');
    expect(seen.filters).toBe(prev);
    await dates(null, day(2));
    expect(btn('Reset filters')).toBeTruthy();
    range('Last 7 days');
    expect(seen.filters).toMatchObject({ preset: '7', from: null, to: null });
    expect(screen.queryByRole('button', { name: 'Reset filters' })).toBeNull();
  });
});

describe('ActivityPage rows', () => {
  it('a row shows what, the job, detail and who; the row opens the job; a missing job reads Job #id; no job, no button', async () => {
    events = [ev({ text: 'Moved to Applied', detail: 'because', jobId: 1, who: 'ai' }), ev({ text: 'Gone one', jobId: 9 }), ev({ text: 'Searched', jobId: null, who: 'app', kind: 'search' })];
    show();
    await screen.findByText('Moved to Applied');
    const r = screen.getByText('Moved to Applied').closest('li')!;
    expect(within(r).getByText('because')).toBeTruthy();
    expect(within(r).getByText('AI')).toBeTruthy();
    expect(r.textContent).toContain('Acme, Dev');
    fireEvent.click(within(r).getByRole('button'));
    fireEvent.click(btn(/Job #9/));
    expect(seen.opened).toEqual([1, 9]);
    expect(within(screen.getByText('Searched').closest('li')!).queryByRole('button')).toBeNull();
  });

  it('a finished job is named by the app’s words', async () => {
    jobs = [job(1, { company: 'Acme', title: 'Dev', status: 'done', outcome: 'Abandoned', ended: 'withdrew' })];
    events = [ev({ kind: 'status', text: 'Finished: Abandoned' }), ev({ kind: 'status', text: 'Finished: Abandoned', at: `${day(1)}T10:00:00` }), ev({ kind: 'status', text: 'Finished: Rejected', at: `${day(2)}T10:00:00` })];
    show();
    await screen.findByText('Finished: Rejected');
    const whats = [...document.querySelectorAll('li[data-row] b')].map((b) => b.textContent);
    await waitFor(() => expect([...document.querySelectorAll('li[data-row] b')].map((b) => b.textContent)).toEqual(['Withdrew', 'Finished', 'Finished: Rejected']));
    expect(whats).not.toContain('Finished: Abandoned');
  });

  it('hostile names render as text', async () => {
    const name = '-$x | [y]* \n z';
    jobs = [job(1, { company: name, title: '' })];
    events = [ev({ text: '-$a | [b]*\nc', detail: '$d | [e]*' })];
    show();
    expect(await screen.findByText('-$a | [b]* c', { normalizer: (s) => s.replace(/\s+/g, ' ') })).toBeTruthy();
    await waitFor(() => expect(document.querySelector('li[data-row]')!.textContent).toContain(name));
    expect(screen.getByText('$d | [e]*')).toBeTruthy();
  });

  it('days: Today and Yesterday by name, older days by date; a row whose time cannot be read is left out', async () => {
    events = [ev(), ev({ at: `${day(1)}T10:00:00` }), ev({ at: '0002-11-20T10:00:00', text: 'ancient' }), ev({ at: 'garbage', text: 'broken' })];
    show({ ...DEFAULT_FILTERS, preset: 'all' });
    await ready();
    const fmt = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    expect(screen.getByRole('region', { name: new RegExp(`^Today, ${fmt(day(0))}`) })).toBeTruthy();
    expect(screen.getByRole('region', { name: new RegExp(`^Yesterday, ${fmt(day(1))}`) })).toBeTruthy();
    expect(document.getElementById('day-0002-11-20')!.textContent).toMatch(/^Wed, Nov 20/);
    expect(screen.queryByText('broken')).toBeNull();
    for (const h of document.querySelectorAll('h3')) expect(h.textContent).not.toContain('Invalid Date');
  });

  it('paging: 130 rows show 60, then more with how many are left; a filter change goes back to 60', async () => {
    events = many(130);
    show();
    await ready();
    expect(rows().length).toBe(60);
    expect(screen.getByText('70 left')).toBeTruthy();
    click('Show 60 more');
    expect(rows().length).toBe(120);
    expect(screen.getByText('10 left')).toBeTruthy();
    group('job');
    group('day');
    expect(rows().length).toBe(60);
    click('Show 60 more');
    fireEvent.change(screen.getByLabelText('Find in activity'), { target: { value: 'event' } });
    expect(rows().length).toBe(60);
  });
});

describe('ActivityPage grouped by job', () => {
  it('groups: top two open, the no-job group, the latest move ignores the kind filter, a row opens the job', async () => {
    jobs = [1, 2, 3].map((i) => job(i, { company: `Co${i}`, title: 'T' }));
    events = [
      ev({ jobId: 2, kind: 'ai', who: 'ai', text: 'Read', at: `${day(0)}T11:30:00` }), ev({ jobId: 1, kind: 'rating', text: 'Rated', at: `${day(0)}T10:00:00` }),
      ev({ jobId: 2, text: 'Added Co2', at: `${day(0)}T09:00:00` }), ev({ jobId: 1, kind: 'status', text: 'Moved to Applied', at: `${day(1)}T10:00:00` }),
      ev({ jobId: 3, text: 'Added Co3', at: `${day(2)}T09:00:00` }), ev({ jobId: null, kind: 'search', who: 'app', text: 'Ran search', at: `${day(3)}T09:00:00` }),
    ];
    show();
    await ready();
    group('job');
    expect(screen.getByText('Not about one job (searches, learning)')).toBeTruthy();
    expect(screen.getByText('2 events')).toBeTruthy();
    const head = (n: string) => btn(new RegExp(`^${n}.*Last activity`));
    expect(head('Co2').textContent).toContain(dateTime(`${day(0)}T09:00:00`)); // the hidden AI run (11:30) does not count
    expect(head('Co2').textContent).not.toContain(dateTime(`${day(0)}T11:30:00`));
    expect(['Co1', 'Co2', 'Co3'].map((c) => head(c).getAttribute('aria-expanded'))).toEqual(['true', 'true', 'false']);
    expect(screen.getByText(/Last activity .* · Moved to Applied/)).toBeTruthy();
    tick('Stage changes');
    expect(screen.queryByText('Moved to Applied', { selector: 'li *' })).toBeNull();
    expect(screen.getByText(/Last activity .* · Moved to Applied/)).toBeTruthy();
    expect(screen.getAllByText('1 event').length).toBe(4);
    fireEvent.click(within(screen.getByText('Rated').closest('li')!).getByRole('button'));
    expect(seen.opened).toEqual([1]);
  });

  it('a group names its newest move: dismiss or added, with those kinds unticked', async () => {
    jobs = [1, 2, 3].map((i) => job(i, { company: `Co${i}`, title: 'T' }));
    events = [
      ev({ jobId: 1, kind: 'dismiss', text: 'Archived', at: `${day(0)}T12:00:00` }), ev({ jobId: 1, kind: 'rating', text: 'Rated', at: `${day(0)}T11:00:00` }),
      ev({ jobId: 2, kind: 'rating', text: 'Rated 2', at: `${day(0)}T09:30:00` }), ev({ jobId: 2, kind: 'added', text: 'Added Co2', at: `${day(0)}T09:00:00` }),
      ev({ jobId: 3, kind: 'rating', text: 'Rated 3', at: `${day(0)}T08:00:00` }),
    ];
    show();
    await ready();
    group('job');
    tick(/^Passed, filtered/); tick('Jobs added');
    const head = (n: string) => btn(new RegExp(`^${n}.*Last activity`)).textContent;
    expect(head('Co1')).toContain(' · Archived');
    expect(head('Co2')).toContain(' · Added Co2');
    expect(head('Co3')).toMatch(/Last activity [^·]*\d event/);
  });

  it('the top two groups of a new list are open', async () => {
    jobs = [1, 2, 3].map((i) => job(i, { company: `Co${i}`, title: 'T' }));
    events = [1, 2, 3].map((i) => ev({ jobId: i, at: `${day(0)}T1${i}:00:00` })).reverse();
    show();
    await ready();
    group('job');
    expect(btn(/^Co1.*Last activity/).getAttribute('aria-expanded')).toBe('false');
    fireEvent.change(screen.getByLabelText('Find in activity'), { target: { value: 'Co1' } });
    expect(btn(/^Co1.*Last activity/).getAttribute('aria-expanded')).toBe('true');
  });

  it('an open group shows 50 rows and a button for the rest, which focuses the first row it adds', async () => {
    events = Array.from({ length: 55 }, (_, i) => ev({ jobId: 1, kind: 'rating', text: `Rated ${i}`, at: `${day(0)}T10:${String(59 - i).padStart(2, '0')}:00` }));
    show();
    await ready();
    group('job');
    expect(rows().length).toBe(50);
    click('Show 5 more for this job');
    expect(rows().length).toBe(55);
    expect(document.activeElement).toBe(rows()[50].firstElementChild);
  });

  it('pages by jobs, and the last page focuses its first group', async () => {
    jobs = Array.from({ length: 21 }, (_, i) => job(i + 1));
    events = Array.from({ length: 21 }, (_, i) => ev({ jobId: i + 1 }));
    show();
    await ready();
    group('job');
    expect(screen.getByText('1 left')).toBeTruthy();
    click('Show 1 more job');
    expect(screen.getAllByText('1 event').length).toBe(21);
    expect(document.activeElement).toBe(screen.getAllByRole('button', { expanded: false }).filter((b) => b.textContent!.includes('Last activity')).at(-1));
  });
});

describe('ActivityPage focus', () => {
  it('Reset filters focuses the heading', async () => {
    events = many(2);
    show();
    await ready();
    tick('AI work');
    btn('Reset filters').focus();
    click('Reset filters');
    expect(document.activeElement).toBe(heading());
  });

  it('the last Show more focuses the first new row; an earlier one leaves focus on the button', async () => {
    events = many(130);
    show();
    await ready();
    const first = btn('Show 60 more');
    first.focus();
    fireEvent.click(first);
    expect(document.activeElement).toBe(btn('Show 10 more'));
    fireEvent.click(btn('Show 10 more'));
    expect(document.activeElement).toBe(rows()[120].firstElementChild);
  });

  it('a row a later read pushes off the page hands focus to the heading, not to nothing', async () => {
    events = many(60);
    const client = testQueryClient();
    render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>);
    await ready();
    const lastRow = rows()[59].querySelector('button')!;
    lastRow.focus();
    events = [ev({ at: `${day(0)}T23:00:00`, text: 'newest' }), ...(events as ActivityEvent[])];
    await act(() => client.invalidateQueries({ queryKey: ['activity'] }));
    await screen.findByText('newest');
    expect(document.activeElement).toBe(heading());
  });
});

describe('ActivityPage on a phone', () => {
  const real = window.matchMedia;
  let phone = true;
  const listeners = new Set<() => void>();
  beforeEach(() => {
    phone = true;
    window.matchMedia = ((q: string) => ({ ...real(q), get matches() { return q.includes('840px') && phone; }, addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f) })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => { window.matchMedia = real; listeners.clear(); });
  const toggle = () => btn('Filter and totals');
  const marked = () => !!(window.history.state as { jhFilters?: boolean } | null)?.jhFilters;
  const open = () => toggle().getAttribute('aria-expanded') === 'true';
  const back = () => act(async () => { window.history.back(); await new Promise((r) => window.addEventListener('popstate', r, { once: true })); });

  it('filters and totals sit behind one button; the line beside it says the range and the count', async () => {
    events = many(3);
    show();
    await ready();
    expect(open()).toBe(false);
    expect(document.getElementById(toggle().getAttribute('aria-controls')!)!.hidden).toBe(true);
    expect(screen.queryByRole('group', { name: 'Show only' })).toBeNull();
    expect(screen.getByText('Last 7 days, 3 events')).toBeTruthy();
    fireEvent.click(toggle());
    expect(open()).toBe(true);
    expect(screen.getByRole('group', { name: 'Show only' })).toBeTruthy();
    expect(picker('Time range')).toBeTruthy();
  });

  it('Back closes the filters first and focus returns to the button', async () => {
    events = many(1);
    show();
    await ready();
    fireEvent.click(toggle());
    await waitFor(() => expect(marked()).toBe(true));
    tile('Jobs added').focus();
    await back();
    expect(open()).toBe(false);
    expect(document.activeElement).toBe(toggle());
  });

  it('closing with the button takes the entry back', async () => {
    events = many(1);
    show();
    await ready();
    const spy = vi.spyOn(window.history, 'back');
    fireEvent.click(toggle());
    expect(marked()).toBe(true);
    fireEvent.click(toggle());
    expect(open()).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(marked()).toBe(false));
    expect(open()).toBe(false);
    spy.mockRestore();
  });

  it('Back with a menu open leaves the filters: the app closes the menu', async () => {
    events = many(1);
    show();
    await ready();
    fireEvent.click(toggle());
    click('Grouped by day');
    expect(screen.getByRole('menu')).toBeTruthy();
    await back();
    expect(document.querySelector('#activity-filters')!.hasAttribute('hidden')).toBe(false);
  });
});

const short = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const whats = () => [...document.querySelectorAll('li[data-row] b')].map((b) => b.textContent);
const find = (q: string) => fireEvent.change(screen.getByLabelText('Find in activity'), { target: { value: q } });

/** The page as the app holds it: unmounted when a job opens, mounted again with the same filters. */
function Away() {
  const [f, setF] = useState(DEFAULT_FILTERS);
  const [away, setAway] = useState(false);
  seen.filters = f;
  return away ? <button type="button" onClick={(e) => { e.currentTarget.blur(); setAway(false); }}>Come back</button>
    : <ActivityPage filters={f} onFilters={setF} onOpen={() => setAway(true)} onAdd={() => undefined} />;
}

describe('ActivityPage fix round 1', () => {
  it('a row that reads Filtered or Passed is counted as one, however it was stored', async () => {
    jobs = [job(1, { company: 'Acme', title: 'Dev', status: 'done', outcome: 'Abandoned', ended: 'passed' }), job(2), job(3, { status: 'done', outcome: 'Abandoned', ended: 'noReply' })];
    events = [ev({ kind: 'status', text: 'Finished: Abandoned' }), ev({ kind: 'status', jobId: 2, text: 'Moved to Finished by the AI as a copy: same job as A - B' }), ev({ kind: 'status', jobId: 3, text: 'Finished: Abandoned' })];
    show();
    await ready();
    await waitFor(() => expect(num('Passed, filtered or archived')).toBe(2));
    expect(kindCount('Passed, filtered or archived')).toBe(2);
    expect(kindCount('Stage changes')).toBe(1);
    fireEvent.click(tile('Passed, filtered or archived'));
    expect(whats()).toEqual(['Passed', 'Filtered as a copy: same job as A - B']);
    expect(total()).toBe(2);
    fireEvent.click(tile('Passed, filtered or archived'));
    tick(/^Passed, filtered/);
    expect(whats()).toEqual(['No reply']);
  });

  it('archiving a finished job does not take its ending away', async () => {
    jobs = [job(1, { company: 'Acme', title: 'Dev', status: 'done', outcome: 'Abandoned', ended: 'noReply' })];
    events = [ev({ kind: 'dismiss', text: 'Archived' }), ev({ kind: 'status', text: 'Finished: Abandoned', at: `${day(1)}T10:00:00` })];
    show();
    await ready();
    await waitFor(() => expect(whats()).toEqual(['Archived', 'No reply']));
  });

  it('the text box finds the words on screen, and a row as it reads', async () => {
    jobs = [job(1, { company: 'Kilo', title: 'Dev' })];
    events = [ev({ text: 'Added by hand' }), ev({ kind: 'status', text: 'Moved to Finished by the AI as a copy' })];
    show();
    await ready();
    await screen.findAllByText(/Kilo, Dev/);
    for (const [q, what] of [['Filtered as a copy', 'Filtered as a copy'], ['Added by hand Kilo', 'Added by hand'], ['added by hand kilo, dev', 'Added by hand']]) {
      find(q);
      expect(whats()).toEqual([what]);
    }
  });

  it('back from a job, what was loaded is still loaded and focus is on the row', async () => {
    events = many(130);
    renderWithClient(<Away />);
    await ready();
    click('Show 60 more');
    const row = () => rows()[100].querySelector('button')!;
    const said = row().textContent;
    row().focus();
    fireEvent.click(row());
    click('Come back');
    expect(rows().length).toBe(120);
    expect(row().textContent).toBe(said);
    expect(document.activeElement).toBe(row());
    // once: the next arrival takes no focus
    fireEvent.click(rows()[0].querySelector('button')!);
    click('Come back');
    expect(document.activeElement).toBe(rows()[0].firstElementChild);
    group('job'); group('day'); // a filter change starts at the top again
    expect(rows().length).toBe(60);
  });

  it('back from a job, the groups opened and their extra rows are still open', async () => {
    jobs = [1, 2, 3].map((i) => job(i, { company: `Co${i}`, title: 'T' }));
    events = [ev({ jobId: 1 }), ev({ jobId: 2 }), ...Array.from({ length: 55 }, (_, i) => ev({ jobId: 3, text: `Rated ${i}`, kind: 'rating', at: `${day(1)}T10:${String(59 - i).padStart(2, '0')}:00` }))];
    renderWithClient(<Away />);
    await ready();
    group('job');
    const head = (n: number) => screen.getByRole('button', { name: new RegExp(`^Co${n}.*Last activity`) });
    fireEvent.click(head(1)); // shut one of the open ones
    fireEvent.click(head(3));
    click('Show 5 more for this job');
    const row = () => screen.getByText('Rated 54').closest('button')!;
    fireEvent.click(row());
    click('Come back');
    expect([1, 2, 3].map((n) => head(n).getAttribute('aria-expanded'))).toEqual(['false', 'true', 'true']);
    expect(document.activeElement).toBe(row());
  });

  it('a From before 2000 is pointed at: focus, aria-invalid and the message', async () => {
    events = many(1);
    show();
    await ready();
    await dates('1999-05-01', null);
    const from = input('From');
    expect(document.activeElement).toBe(from);
    expect(from.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(from.getAttribute('aria-describedby')!)!.textContent).toBe('Pick a date from 2000 on.');
    expect(input('To').getAttribute('aria-invalid')).toBeNull();
    type('From', day(1));
    expect(input('From').getAttribute('aria-invalid')).toBeNull();
    type('To', day(3));
    click('Show');
    expect([document.activeElement, input('To').getAttribute('aria-invalid')]).toEqual([input('To'), 'true']);
  });

  it('one day of your own is named once', async () => {
    events = many(1);
    show();
    await ready();
    await dates(day(1), day(1));
    // On January 1, yesterday is last year's: the year is named too.
    const lastYear = day(1).slice(0, 4) !== day(0).slice(0, 4);
    expect(picker('Time range').textContent).toBe(`${short(day(1))}${lastYear ? `, ${day(1).slice(0, 4)}` : ''}`);
  });

  it('the chart says each day up to 31 days, not beyond', async () => {
    events = [ev({ at: `${day(1)}T10:00:00` }), ev(), ev()];
    show();
    await ready();
    const label = () => chart()!.getAttribute('aria-label')!;
    expect(label()).toContain(`${short(day(1))}: 1, ${short(day(0))}: 2`);
    expect(label()).toContain(`${short(day(6))}: 0`);
    await dates(day(30), null);
    expect(label()).toContain(`${short(day(30))}: 0`);
    await dates(day(31), null);
    expect(label()).not.toContain(`${short(day(0))}:`);
  });

  it('the date box, and what was typed in it, stays when the screen turns', async () => {
    const real = window.matchMedia;
    let phone = false;
    const listeners = new Set<() => void>();
    window.matchMedia = ((q: string) => ({ ...real(q), get matches() { return q.includes('840px') && phone; }, addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f) })) as unknown as typeof window.matchMedia;
    try {
      events = many(1);
      show();
      await ready();
      await pickDates();
      type('From', day(3));
      act(() => { phone = true; listeners.forEach((f) => f()); });
      expect(input('From').value).toBe(day(3));
      click('Show');
      expect(seen.filters).toMatchObject({ preset: 'custom', from: day(3) });
      await waitFor(() => expect(document.activeElement).toBe(btn('Filter and totals')));
    } finally { window.matchMedia = real; }
  });
});
