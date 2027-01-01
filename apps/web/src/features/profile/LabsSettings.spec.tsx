import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/setup';
import { renderWithClient } from '../../test/fixtures';
import { LabsSettings } from './LabsSettings';

describe('LabsSettings', () => {
  it('saves Optimized resumes on change', async () => {
    const posts: unknown[] = [];
    const view = (on: boolean) => HttpResponse.json({ on, state: 'none', error: null, reading: [], resume: null, linkedin: null, questions: [], career: null, unplaced: [], news: null, added: 0, gone: 0 });
    server.use(http.post('*/api/career/on', async ({ request }) => { const b = (await request.json()) as { on: boolean }; posts.push(b); return view(b.on); }));
    renderWithClient(<LabsSettings />);
    const career = await screen.findByRole('switch', { name: /Optimized resumes/ });
    fireEvent.click(career);
    await waitFor(() => expect(career.getAttribute('aria-checked')).toBe('true'));
    expect(posts).toEqual([{ on: true }]);
  });

  it('says what Optimized resumes does on, and what off means', async () => {
    server.use(http.get('*/api/career', () => HttpResponse.json({ on: true, state: 'none', error: null, reading: [], resume: null, linkedin: null, questions: [], career: null, unplaced: [], news: null, added: 0, gone: 0 })));
    renderWithClient(<LabsSettings />);
    expect(await screen.findByText('Reads your resume and LinkedIn into one career record and prints your resume from it. Makes a resume for one job, from your facts.')).toBeTruthy();
    expect(screen.getByText('Features still being tried out. They are off until you turn them on.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Optimized resumes/ }).textContent).toContain('Beta');
    expect(screen.getByText('Off hides it everywhere: applications get the file you uploaded. Resumes you made are kept.')).toBeTruthy();
    expect(await screen.findByText('Nothing to purge.')).toBeTruthy();
  });
});
