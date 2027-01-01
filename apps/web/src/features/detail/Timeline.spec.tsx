import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { JobDetail, SentForm } from '@jh/shared';
import { detail, renderWithClient, testQueryClient } from '../../test/fixtures';
import { server } from '../../test/setup';
import { SentQuestion, Timeline } from './Timeline';
import { SentNav, type SentTo } from './sent-nav';

const at = (day: number, h = 14) => new Date(2026, 11, day, h, 14).toISOString();
const move = (from: string | null, to: string, day: number, o = {}) => ({ fromStatus: from, toStatus: to, outcome: null, note: null, at: at(day), ...o }) as JobDetail['timeline'][number];
const form = (o: Partial<SentForm> = {}): SentForm => ({
  id: 5, at: at(31), state: 'sent', by: 'site', moved: true, host: 'jobs.ashbyhq.com', pageUrl: 'https://jobs.ashbyhq.com/acme/1', file: 'AD.pdf', selfId: 3,
  answers: [
    { label: 'Full name', value: 'Ada', from: 'details' }, { label: 'Phone', value: '555', from: 'details', changed: true }, { label: 'Why us?', value: 'Because of the trains.', long: true, from: 'ai', changed: true },
    { label: 'Years of TypeScript', value: '8', from: 'ai' }, { label: 'How did you hear?', value: 'A friend' }, { label: 'Website', value: '' },
  ], ...o,
});
const base = [move(null, 'initialized', 29), move('initialized', 'ingested', 29)];
const run = { runId: 42, at: at(12), record: { host: 'h', pages: 1, fields: [], answered: 0, tookControl: 0, confirmation: null, sent: [] } };
const draw = (d: JobDetail, show: SentTo | null = null) => {
  const shown = vi.fn();
  renderWithClient(<SentNav.Provider value={{ show, shown }}><Timeline d={d} onOpenRun={vi.fn()} /></SentNav.Provider>);
  return shown;
};
const lines = () => screen.getAllByRole('listitem').map((l) => l.textContent?.replace(/Dec \d+/, '').replace(/(Show|Hide) what.*/, '').trim());

describe('what was sent, in the timeline (backlog 287)', () => {
  it('the move says who sent it; its record is closed at rest and holds every answer kept', () => {
    draw(detail(1, { status: 'applied', timeline: [...base, move('ingested', 'applied', 31, { form: 5 })], sentForms: [form()] }));
    expect(lines()).toEqual(['Link added', 'Moved to Inbox', 'Moved to Applied: sent by you']);
    expect(screen.queryByRole('region')).toBeNull();
    const b = screen.getByRole('button', { name: 'Show what was sent, Dec 31' });
    expect(b.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(b);
    const r = screen.getByRole('region', { name: 'Application sent by you' });
    expect(r.querySelector('p')!.textContent).toBe('Sent from jobs.ashbyhq.com · 2:14 PM · 5 answers · AD.pdf · you changed 2');
    expect(within(r).getByRole('link').getAttribute('href')).toBe('https://jobs.ashbyhq.com/acme/1');
    expect(within(r).getByRole('heading', { name: 'Why us?' }).parentElement!.textContent).toContain('written by AI, changed by you');
    expect(within(r).getByText('1 from your details').closest('details')!.open).toBe(false);
    expect(within(r).getByText('1 left empty').closest('details')!.textContent).toContain('WebsiteLeft empty');
    within(r).getByText('3 self-ID answers are not kept.');
    expect(within(r).getByText('8').textContent).toBe('8written by AI');
    expect(within(r).getByText('A friend').textContent).toBe('A friend');
    fireEvent.click(screen.getByRole('button', { name: 'Hide what was sent, Dec 31' }));
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('the resume that went with it is one link, in the record; a run of the app names it on its line', () => {
    const onSent = vi.fn();
    const d = detail(1, { status: 'applied', applyRecords: [run], sentForms: [form()], timeline: [...base, move('ingested', 'applied', 12, { run: 42, resumeSent: true }), move('done', 'applied', 31, { form: 5, resumeSent: true })] });
    renderWithClient(<Timeline d={d} onOpenRun={vi.fn()} onSent={onSent} />);
    expect(screen.queryByRole('button', { name: 'See what you sent' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'See the resume' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show what was sent, Dec 31' }));
    fireEvent.click(screen.getByRole('button', { name: 'See the resume you sent, AD.pdf' }));
    expect(onSent).toHaveBeenCalledTimes(2);
  });

  it('each send has its own line, in its place; several can be open', () => {
    draw(detail(1, { status: 'applied', applyRecords: [run], sentForms: [form({ id: 6, at: at(30), moved: undefined }), form({ state: 'open', by: undefined, moved: undefined })],
      timeline: [move(null, 'initialized', 10), move('ingested', 'applied', 12, { run: 42 }), move('applied', 'screening', 20)] }));
    expect(lines()).toEqual(['Link added', 'Moved to Applied: sent by the app', 'Moved to Screening', 'Submitted the form again', 'Submitted the form, not confirmed']);
    for (const name of ['Show what was sent, Dec 12', 'Show what was sent, Dec 30', 'Show what you submitted, Dec 31']) fireEvent.click(screen.getByRole('button', { name }));
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label')).filter((n) => !n!.startsWith('Page'))).toEqual(['Application sent by the app', 'Application sent by you', 'The form you submitted']);
  });

  it('a yes of the person\'s is said so, a note stays, and a run with no move keeps its record', () => {
    draw(detail(1, { applyRecords: [run], sentForms: [form({ by: 'user' })], timeline: [...base, move('ingested', 'applied', 31, { form: 5, note: 'by phone' })] }));
    expect(lines()).toEqual(['Sent by the app', 'Link added', 'Moved to Inbox', 'Moved to Applied: you said it was sent. by phone']);
  });

  it.each([[{ job: 1, form: 5 }, /Dec 31/], [{ job: 1, run: 42 }, /Dec 12/], [{ job: 1 }, /Dec 31/]])('"See what was sent" %j opens that line with the cursor on it', async (show, name) => {
    const shown = draw(detail(1, { applyRecords: [run], sentForms: [form()], timeline: [...base, move('ingested', 'applied', 31, { form: 5 })] }), show);
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toMatch(name));
    expect(document.activeElement?.getAttribute('aria-expanded')).toBe('true');
    expect(shown).toHaveBeenCalled();
  });
});

describe('"Did it go through?" on the job page', () => {
  const question = (d: JobDetail) => {
    const qc = testQueryClient();
    return render(<SentQuestion d={d} />, { wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider> });
  };
  const open = detail(1, { sentForms: [form({ state: 'open', by: undefined, moved: undefined })] });
  const answers = (reply: (path: string, body: unknown) => Response) => server.use(
    http.post('*/api/jobs/1/sent/5', async ({ request }) => reply('answer', await request.json())), http.post('*/api/jobs/1/sent/5/undo', () => reply('undo', null)));

  it.each([[true, 'Yes, it was sent', 'Moved to Applied.'], [false, 'No', 'Not marked as applied. Saved answers removed.']])('%s: says what came of it, with the cursor there, and Undo asks again', async (sent, name, said) => {
    const calls: unknown[] = [];
    answers((...a) => { calls.push(a); return HttpResponse.json(open); });
    const { rerender } = question(open);
    screen.getByText("You submitted the form on Dec 31, 2:14 PM. The site didn't say if it was sent.");
    fireEvent.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(calls).toEqual([['answer', { sent }]]));
    rerender(<SentQuestion d={detail(1, { status: 'applied' })} />);
    await waitFor(() => expect(document.activeElement?.textContent).toBe(said));
    // A later stage is not left by a yes.
    if (sent) {
      rerender(<SentQuestion d={detail(1, { status: 'screening' })} />);
      screen.getByText('Answers saved.');
    }
    await new Promise((r) => setTimeout(r, 360));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    rerender(<SentQuestion d={open} />);
    expect(await screen.findByRole('button', { name: 'No' })).toBeTruthy();
  });

  it('a refusal is said and the question stays; with none open nothing is drawn', async () => {
    answers(() => HttpResponse.json({ message: 'This was answered already.' }, { status: 409 }));
    const { container, rerender } = question(open);
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    expect((await screen.findByRole('alert')).textContent).toBe('This was answered already.');
    screen.getByRole('button', { name: 'Yes, it was sent' });
    rerender(<SentQuestion d={detail(1, { sentForms: [form()] })} />);
    expect(container.textContent).toBe('');
  });
});
