import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { CreateJobsResult } from '@jh/shared';
import { server } from '../../test/setup';
import { renderWithClient } from '../../test/fixtures';
import { AddJobsDialog } from './AddJobsDialog';

const empty: CreateJobsResult = { created: [], new: [], duplicates: [], archived: [], invalid: [], repeatedInBatch: [] };
const LI = 'https://www.linkedin.com/jobs/view/1';
const mixed: CreateJobsResult = {
  ...empty,
  new: ['https://a.test/1', LI],
  duplicates: [{ url: 'https://b.test/2', id: 7, status: 'applied' }],
  archived: [{ url: 'https://c.test/3', id: 9, archivedAt: '2026-11-03T10:00:00.000Z' }],
  invalid: ['not-a-url'],
  repeatedInBatch: ['https://a.test/1'],
};
const TEXT = ['https://a.test/1', 'https://b.test/2', 'https://c.test/3', 'not-a-url', 'https://a.test/1', LI].join('\n');

const setup = (result: CreateJobsResult = mixed) => {
  const posts: { urls: string[]; dryRun?: boolean }[] = [];
  server.use(http.post('*/api/jobs', async ({ request }) => {
    const b = (await request.json()) as { urls: string[]; dryRun?: boolean };
    posts.push(b);
    return HttpResponse.json(b.dryRun ? result : { ...empty, created: b.urls.map((url, id) => ({ url, id })) });
  }), http.get('*/api/jobs', () => HttpResponse.json({ jobs: [], linkedinPaused: false })));
  const props = { onClose: vi.fn(), onOpen: vi.fn(), onAdded: vi.fn() };
  renderWithClient(<AddJobsDialog {...props} />);
  return { posts, ...props };
};
const type = (v: string) => fireEvent.change(screen.getByLabelText('Job links'), { target: { value: v } });
const check = async () => { fireEvent.click(screen.getByRole('button', { name: /^Check/ })); await screen.findByRole('button', { name: /^Add \d+ new job/ }); };
const row = (u: string) => screen.getByText(u).closest('li')!;

describe('AddJobsDialog', () => {
  it('Check button counts non-empty lines, is disabled when empty', () => {
    setup();
    expect((screen.getByRole('button', { name: 'Check 0 links' }) as HTMLButtonElement).disabled).toBe(true);
    type('https://a.test/1\n\n  \nhttps://a.test/2');
    expect(screen.getByRole('button', { name: 'Check 2 links' })).toBeTruthy();
    type('https://a.test/1');
    expect(screen.getByRole('button', { name: 'Check 1 link' })).toBeTruthy();
  });

  it('splits on any whitespace: two links on one line are two rows, the first a duplicate', async () => {
    const { posts } = setup({ ...empty, duplicates: [{ url: 'https://b.test/2', id: 7, status: 'applied' }], new: ['https://d.test/4'] });
    type('https://b.test/2 https://d.test/4\thttps://e.test/5');
    expect(screen.getByRole('button', { name: 'Check 3 links' })).toBeTruthy();
    await check();
    expect(posts[0].urls).toEqual(['https://b.test/2', 'https://d.test/4', 'https://e.test/5']);
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain('Already on board (applied)');
    expect(rows[1].textContent).toContain('New');
  });

  it('a duplicate still in the Inbox says inbox, not its status key', async () => {
    setup({ ...empty, duplicates: [{ url: 'https://b.test/2', id: 7, status: 'ingested' }] });
    type('https://b.test/2');
    fireEvent.click(screen.getByRole('button', { name: 'Check 1 link' }));
    expect((await screen.findByRole('listitem')).textContent).toContain('Already on board (inbox)');
  });

  it('mixed batch: per-line rows and the new count', async () => {
    const { posts } = setup();
    type(TEXT);
    await check();
    expect(posts[0]).toEqual({ urls: TEXT.split('\n'), dryRun: true });
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(6);
    expect(rows[0].textContent).toContain('New');
    expect(rows[1].textContent).toContain('Already on board (applied)');
    expect(rows[2].textContent).toMatch(/Archived Nov 3/);
    expect(rows[3].textContent).toContain('Not a job link');
    expect(rows[4].textContent).toContain('Repeated above');
    expect(rows[5].textContent).toContain('New');
    expect(rows[5].textContent).toContain('read in your browser, one at a time');
    expect(rows[0].textContent).not.toContain('read in your browser');
    expect(screen.getByRole('button', { name: 'Add 2 new jobs' })).toBeTruthy();
  });

  it('editing after a check goes back to Check and drops the rows', async () => {
    setup();
    type(TEXT);
    await check();
    type(TEXT + '\nhttps://d.test/4');
    expect(screen.getByRole('button', { name: 'Check 7 links' })).toBeTruthy();
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  it('Open on a duplicate row reports its job id', async () => {
    const { onOpen } = setup();
    type(TEXT);
    await check();
    fireEvent.click(row('https://b.test/2').querySelector('button')!);
    expect(onOpen).toHaveBeenCalledWith(7);
  });

  it('Restore PATCHes archived:false and marks the row restored', async () => {
    setup();
    let body: unknown;
    server.use(http.patch('*/api/jobs/9', async ({ request }) => { body = await request.json(); return HttpResponse.json({}); }));
    type(TEXT);
    await check();
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(row('https://c.test/3').textContent).toContain('Restored'));
    expect(body).toEqual({ archived: false });
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
  });

  it('Add posts only the new urls (no dryRun) and reports success', async () => {
    const { posts, onAdded } = setup();
    type(TEXT);
    await check();
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 new jobs' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    expect(posts[1]).toEqual({ urls: ['https://a.test/1', LI] });
  });

  it('nothing new: Add is disabled', async () => {
    setup({ ...empty, invalid: ['x'] });
    type('x');
    await screen.findByRole('button', { name: 'Check 1 link' });
    fireEvent.click(screen.getByRole('button', { name: 'Check 1 link' }));
    const add = (await screen.findByRole('button', { name: 'Add 0 new jobs' })) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
  });

  it('a failed add keeps the dialog open', async () => {
    const { onAdded } = setup();
    type(TEXT);
    await check();
    server.use(http.post('*/api/jobs', () => new HttpResponse(null, { status: 500 })));
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 new jobs' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add 2 new jobs' })).toBeTruthy());
    expect(onAdded).not.toHaveBeenCalled();
  });

  it('the textarea is locked while a check is in flight, so a late result cannot match edited text', async () => {
    setup();
    server.use(http.post('*/api/jobs', async () => { await new Promise((r) => setTimeout(r, 150)); return HttpResponse.json(mixed); }));
    type(TEXT);
    fireEvent.click(screen.getByRole('button', { name: /^Check/ }));
    await waitFor(() => expect((screen.getByLabelText('Job links') as HTMLTextAreaElement).disabled).toBe(true));
    await screen.findByRole('button', { name: /^Add/ });
    expect((screen.getByLabelText('Job links') as HTMLTextAreaElement).disabled).toBe(false);
  });
});
