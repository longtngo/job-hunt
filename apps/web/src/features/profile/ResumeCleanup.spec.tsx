import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { PurgeJob, ResumeCleanup as View } from '@jh/shared';
import { renderWithClient } from '../../test/fixtures';
import { server } from '../../test/setup';
import { ResumeCleanup } from './ResumeCleanup';

const job = (jobId: number, company: string, sent = false): PurgeJob => ({ jobId, company, title: 'Engineer', sent });
const view = (jobs: PurgeJob[] = [], days = 90): View => ({ days, purge: { key: `k${jobs.length}`, jobs } });

function open(first: View) {
  const api = { now: first, days: [] as unknown[], purged: [] as unknown[] };
  server.use(
    http.get('*/api/resumes/cleanup', () => HttpResponse.json(api.now)),
    http.put('*/api/resumes/cleanup', async ({ request }) => { const b = (await request.json()) as { days: number }; api.days.push(b); api.now = { ...api.now, days: b.days }; return HttpResponse.json(api.now); }),
    http.post('*/api/resumes/purge', async ({ request }) => { api.purged.push(await request.json()); api.now = view(); return HttpResponse.json(api.now); }),
  );
  const onResumes = vi.fn();
  renderWithClient(<ResumeCleanup onResumes={onResumes} />);
  return { api, onResumes };
}
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
afterEach(() => { vi.useRealTimers(); });

describe('clean-up settings (backlog 251)', () => {
  it('the days: saved when left, a wrong number is refused in place and not sent', async () => {
    const { api } = open(view());
    const box = await screen.findByRole('spinbutton', { name: 'Clean up files' });
    for (const bad of ['0', '3651', '1.5', '']) {
      fireEvent.change(box, { target: { value: bad } });
      fireEvent.blur(box);
      expect(screen.getByRole('alert').textContent).toBe('Enter a whole number from 1 to 3650.');
    }
    fireEvent.change(box, { target: { value: '30' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(api.days).toEqual([{ days: 30 }]));
    await waitFor(() => expect((box as HTMLInputElement).value).toBe('30'));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.blur(box);
    expect(api.days).toHaveLength(1);
  });

  it('Purge now says how many, names the sent ones, and one press deletes nothing', async () => {
    const { api, onResumes } = open(view([job(1, 'Acme'), job(2, 'Hooli', true), job(3, '', true)]));
    expect(await screen.findByText(/^Deletes 3 resumes of Done jobs, and the text\. This cannot be undone\./)).toBeTruthy();
    expect(screen.getByRole('list', { name: '2 of them were sent:' }).textContent).toBe('Hooli, EngineerEngineer');
    await press('See them');
    expect(onResumes).toHaveBeenCalled();
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000 });
    await press('Purge 3 resumes');
    expect(api.purged).toEqual([]);
    vi.setSystemTime(2_500);
    await press('Purge for good?');
    vi.useRealTimers();
    await waitFor(() => expect(api.purged).toEqual([{ key: 'k3' }]));
    expect(await screen.findByText('Nothing to purge.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Purge/ })).toBeNull();
  });

  it('a list that changed is refused, shown anew, and asks from the start', async () => {
    const { api } = open(view([job(1, 'Acme')]));
    await screen.findByText(/^Deletes 1 resume of a Done job, and the text\./);
    server.use(http.post('*/api/resumes/purge', () => { api.now = view([job(1, 'Acme'), job(2, 'Hooli', true)]); return HttpResponse.json({ message: 'The list changed. Look again.' }, { status: 409 }); }));
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000 });
    await press('Purge 1 resume');
    vi.setSystemTime(2_500);
    await press('Purge for good?');
    vi.useRealTimers();
    expect(await screen.findByRole('button', { name: 'Purge 2 resumes' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('The list changed. Look again.');
    expect(screen.getByRole('list', { name: '1 of them was sent:' }).textContent).toBe('Hooli, Engineer');
  });
});
