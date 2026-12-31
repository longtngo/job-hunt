import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { GeneralView } from '@jh/shared';
import { shortDate } from '@/lib/format';
import { COMPACT } from '@/lib/use-compact';
import { renderWithClient } from '../../test/fixtures';
import { server } from '../../test/setup';
import { ResumesPage } from './ResumesPage';

const ISO = '2026-12-05T10:00:00.000Z';
const view = (o: Partial<GeneralView> = {}): GeneralView => ({ state: 'ready', reason: null, action: null, check: { pages: 4 }, hash: 'h1', approvedAt: null, changed: false, looks: false, uploadedName: 'cv.pdf', generalName: 'AD-Resume.pdf', career: 'done', ...o });
const failed = (state: GeneralView['state'], reason: string, action: GeneralView['action']) => view({ state, reason, action, check: null, hash: null });
const CAREER = { on: true, state: 'done', error: null, reading: [], resume: null, linkedin: null, questions: [], career: null, unplaced: [], news: null, added: 0, gone: 0 };

/** `now`: what the next read answers; a test changes it. */
function serve(first: GeneralView) {
  const api = { now: first, reads: 0, approved: [] as unknown[], uploads: 0, pdfs: 0 };
  server.use(
    http.get('*/api/career', () => HttpResponse.json(CAREER)),
    http.get('*/api/resumes/general/wording', () => HttpResponse.json({ state: 'none', draft: null, error: null, removed: 0, needsMatches: false })),
    http.get('*/api/resumes/general', () => { api.reads++; return HttpResponse.json(api.now); }),
    http.get('*/api/resumes/general/view', ({ request }) => HttpResponse.json({ html: `<p>Alex Doe ${new URL(request.url).searchParams.get('hash')}</p>` })),
    http.post('*/api/resumes/general/approve', async ({ request }) => {
      api.approved.push(await request.json());
      api.now = view({ approvedAt: ISO });
      return HttpResponse.json(api.now);
    }),
    http.get('*/api/resumes/general/pdf', () => { api.pdfs++; return HttpResponse.json({ message: 'There is no PDF to download.' }, { status: 409 }); }),
    http.post('*/api/profile/resume', () => { api.uploads++; return HttpResponse.json({}); }),
  );
  return api;
}
const open = (first: GeneralView = view()) => {
  const api = serve(first);
  const onCareer = vi.fn(), onProfile = vi.fn(), onInbox = vi.fn(), onPage = vi.fn();
  renderWithClient(<ResumesPage onCareer={onCareer} onProfile={onProfile} onInbox={onInbox} onPage={onPage} />);
  return { api, onCareer, onProfile, onInbox, onPage };
};
const button = (name: string | RegExp) => screen.queryByRole('button', { name });
const frame = () => document.querySelector<HTMLIFrameElement>('iframe[title="General resume"]');
const APPROVED = `Approved ${shortDate(ISO)}. Applications get AD-Resume.pdf.`;
/** The Approve button once the draft it approves is on screen. */
const approvable = async () => {
  await waitFor(() => expect(frame()?.getAttribute('srcdoc')).toContain('Alex Doe'));
  return screen.getByRole('button', { name: 'Approve' });
};
const real = window.matchMedia;
const phone = () => { window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never; };
afterEach(() => { window.matchMedia = real; window.history.replaceState(null, ''); });

describe('Resumes page', () => {
  it('ready: Download, Replace, Approve; Approve posts the shown hash and the line turns Approved', async () => {
    const { api } = open();
    expect(await screen.findByText('Not approved. Applications still get cv.pdf.')).toBeTruthy();
    expect(button('Download')?.textContent).toBe('Download');
    expect(button('Replace')).toBeTruthy();
    fireEvent.click(await approvable());
    expect(await screen.findByText(APPROVED)).toBeTruthy();
    expect(api.approved).toEqual([{ hash: 'h1' }]);
    await waitFor(() => expect(button('Approve')).toBeNull()); // nothing left to approve
  });

  it('a 409 on Approve shows "It changed, look again." and the new draft', async () => {
    const { api } = open();
    server.use(http.post('*/api/resumes/general/approve', () => { api.now = view({ hash: 'h2' }); return HttpResponse.json({ message: 'It changed, look again.' }, { status: 409 }); }));
    fireEvent.click(await approvable());
    expect((await screen.findByRole('alert')).textContent).toBe('It changed, look again.');
    await waitFor(() => expect(frame()?.getAttribute('srcdoc')).toContain('h2'));
  });

  it('Approve waits for the draft to be on screen, and Replace waits for the approval', async () => {
    const { api } = open();
    let show!: () => void, answer!: () => void;
    const shown = new Promise<void>((r) => { show = r; }), answered = new Promise<void>((r) => { answer = r; });
    server.use(
      http.get('*/api/resumes/general/view', async () => { await shown; return HttpResponse.json({ html: 'Alex Doe' }); }),
      http.post('*/api/resumes/general/approve', async () => { api.approved.push(1); await answered; return HttpResponse.json(view()); }),
    );
    const approve = await screen.findByRole('button', { name: 'Approve' });
    expect(approve.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(approve);
    expect(api.approved).toEqual([]);
    act(() => show());
    fireEvent.click(await approvable());
    await waitFor(() => expect(button('Approving…')?.getAttribute('aria-disabled')).toBe('true'));
    expect(button('Replace')?.getAttribute('aria-disabled')).toBe('true');
    act(() => answer());
    await waitFor(() => expect(button('Replace')?.getAttribute('aria-disabled')).toBeNull());
  });

  it('only the look changed since approval: the line says so and Approve is offered again', async () => {
    open(view({ approvedAt: ISO, looks: true }));
    const line = await screen.findByText(`Approved ${shortDate(ISO)}. The look changed since; approve again to send this version.`);
    expect(line.closest('[data-status]')?.classList.contains('bg-muted')).toBe(true);
    expect(await approvable()).toBeTruthy();
  });

  it('changed since approval: the line says so and Approve is offered again', async () => {
    open(view({ approvedAt: ISO, changed: true }));
    expect(await screen.findByText(`Changed since you approved it on ${shortDate(ISO)}. Applications get the approved copy until you approve again.`)).toBeTruthy();
    expect(await approvable()).toBeTruthy();
  });

  it.each([
    ['check-failed', 'The resume font has no “→”. Change this line in My career: “x”', 'Open My career'],
    ['unmatched', 'This line of your file has no place: “x”', 'Open My career'],
    ['not-read', 'My career has not read your resume yet.', 'Read my resume'],
  ] as const)('%s: the reason and one button to My career; no Approve, no Download', async (state, reason, label) => {
    const { onCareer } = open(failed(state, reason, 'career'));
    expect(await screen.findByText(reason)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(onCareer).toHaveBeenCalled();
    expect(button('Approve')).toBeNull();
    expect(button('Download')).toBeNull();
    expect(button('Replace')).toBeTruthy();
    expect(frame()).toBeNull();
    expect(screen.queryByText(/^Not approved/)).toBeNull();
  });

  it('a contact the font cannot print: one button to Application answers', async () => {
    const { onProfile, onCareer } = open(failed('check-failed', 'The resume font has no “→”. Change it in Application answers: “x”', 'profile'));
    fireEvent.click(await screen.findByRole('button', { name: 'Open Application answers' }));
    expect([onProfile.mock.calls.length, onCareer.mock.calls.length]).toEqual([1, 0]);
    expect(button('Try again')).toBeNull();
  });

  it('a print that failed: Try again reads it again', async () => {
    const { api } = open(failed('chrome-failed', "Can't make the PDF: Chrome did not start.", 'again'));
    const again = await screen.findByRole('button', { name: 'Try again' });
    api.now = view();
    fireEvent.click(again);
    expect(await approvable()).toBeTruthy();
  });

  it('printing shows the work line, offers neither Approve nor Download, and polls until ready', async () => {
    const { api } = open(view({ state: 'printing', hash: null, check: null }));
    expect(await screen.findByText('Making your PDF…')).toBeTruthy();
    expect(button('Approve')).toBeNull();
    expect(button('Download')).toBeNull();
    api.now = view();
    expect(await screen.findByRole('button', { name: 'Approve' }, { timeout: 3000 })).toBeTruthy();
  });

  it('reading shows the work line', async () => {
    open(view({ state: 'reading', hash: null, check: null }));
    expect(await screen.findByText('Reading your resume…')).toBeTruthy();
  });

  it('the reading view is a sandboxed iframe with the HTML, with the page count under it', async () => {
    open();
    await approvable();
    expect(frame()?.getAttribute('sandbox')).toBe('');
    expect(frame()?.getAttribute('srcdoc')).toBe('<p>Alex Doe h1</p>');
    expect(screen.getByText('4 pages. It may run longer than your uploaded file.')).toBeTruthy();
  });

  it('each print gets its own iframe: Chrome can go on showing the old one when only srcdoc changes', async () => {
    const { api } = open();
    await approvable();
    const first = frame();
    server.use(http.post('*/api/resumes/general/approve', () => { api.now = view({ hash: api.now.hash === 'h1' ? 'h2' : 'h1' }); return HttpResponse.json(api.now); }));
    const approve = async (hash: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
      await waitFor(() => expect(frame()?.getAttribute('srcdoc')).toContain(hash));
    };
    await approve('h2');
    const second = frame();
    expect(second).not.toBe(first);
    // Back to a print read before: it is at hand at once, so nothing else takes the old frame away.
    await approve('h1');
    expect(frame()).not.toBe(second);
  });

  it('a reading view that cannot be read says so, holds Approve, and Try again brings it', async () => {
    serve(view());
    server.use(http.get('*/api/resumes/general/view', () => HttpResponse.json({ message: 'That view is gone.' }, { status: 404 })));
    renderWithClient(<ResumesPage onCareer={vi.fn()} onProfile={vi.fn()} onInbox={vi.fn()} />);
    expect(await screen.findByText('Could not show your resume.')).toBeTruthy();
    expect(button('Approve')?.getAttribute('aria-disabled')).toBe('true');
    server.use(http.get('*/api/resumes/general/view', () => HttpResponse.json({ html: 'Alex Doe' })));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await approvable();
  });

  it('a read that fails says so, and Try again reads again', async () => {
    serve(view());
    server.use(http.get('*/api/resumes/general', () => HttpResponse.json({ message: 'x' }, { status: 500 })));
    renderWithClient(<ResumesPage onCareer={vi.fn()} onProfile={vi.fn()} onInbox={vi.fn()} />);
    expect(await screen.findByText('Could not load your resume.', {}, { timeout: 3000 })).toBeTruthy();
    serve(view());
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await approvable()).toBeTruthy();
  });

  it('the switch that cannot be read says so instead of loading for ever, and Try again reads it', async () => {
    serve(view());
    server.use(http.get('*/api/career', () => HttpResponse.json({ message: 'x' }, { status: 500 })));
    renderWithClient(<ResumesPage onCareer={vi.fn()} onProfile={vi.fn()} onInbox={vi.fn()} />);
    expect(await screen.findByText('Could not load your resume.', {}, { timeout: 3000 })).toBeTruthy();
    serve(view());
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await approvable()).toBeTruthy();
  });

  it('Download asks for the PDF; Replace uploads the file and reads the resume again; a refused upload is said', async () => {
    const { api } = open();
    await approvable();
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(api.pdfs).toBe(1));
    const reads = api.reads;
    const file = () => fireEvent.change(screen.getByLabelText('Resume file'), { target: { files: [new File(['x'], 'new.pdf')] } });
    file();
    await waitFor(() => expect(api.reads).toBeGreaterThan(reads));
    expect(api.uploads).toBe(1);
    server.use(http.post('*/api/profile/resume', () => HttpResponse.json({ message: 'Only PDF or Word files.' }, { status: 400 })));
    file();
    expect((await screen.findByRole('alert')).textContent).toBe('Only PDF or Word files.');
  });

  it('the list: the general resume row, the empty block with Go to Inbox, and a divider to size it', async () => {
    const { onInbox } = open();
    const row = await screen.findByRole('button', { name: /^General resume/ });
    expect(row.textContent).toBe('General resumeUsed when a job has none.');
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('heading', { name: 'No optimized resumes yet' })).toBeTruthy();
    expect(screen.getByText('Open a job and press Create resume.')).toBeTruthy();
    expect(screen.getByRole('separator', { name: 'Resize the resume list' })).toBeTruthy();
    const entries = window.history.length;
    fireEvent.click(row);
    expect(window.history.length).toBe(entries); // wide, the resume is already beside the row: no page of its own
    fireEvent.click(screen.getByRole('button', { name: 'Go to Inbox' }));
    expect(onInbox).toHaveBeenCalled();
  });

  it('the row says when an approved resume changed', async () => {
    open(view({ approvedAt: ISO }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^General resume/ }).textContent).toBe(`General resumeUsed when a job has none. Changed ${shortDate(ISO)}`));
  });

  it('phone: list, then the page with Back; Download is an icon; Approve sits in the status band', async () => {
    phone();
    const { onPage } = open();
    const row = await screen.findByRole('button', { name: /^General resume/ });
    expect(button('Approve')).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
    fireEvent.click(row);
    const approve = await approvable();
    expect(onPage).toHaveBeenLastCalledWith(true);
    expect(button(/^General resume/)).toBeNull(); // the page has the screen
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'General resume' }));
    const download = screen.getByRole('button', { name: 'Download' });
    expect(download.textContent).toBe('');
    expect(approve.closest('[data-status]')?.textContent).toContain('Not approved.');
    fireEvent.click(screen.getByRole('button', { name: 'Resumes' }));
    await waitFor(() => expect(button('Resumes')).toBeNull());
    expect((window.history.state as { jhResume?: boolean } | null)?.jhResume).toBeFalsy(); // the page's own entry was left, not buried
    expect(onPage).toHaveBeenLastCalledWith(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^General resume/ }));
  });

  it('phone: a page arrived at through history shows at once, and Back works with its entry gone', async () => {
    phone();
    window.history.pushState({ jhResume: true }, ''); // an entry with one under it, so a step back would show
    const steps = vi.spyOn(window.history, 'back');
    open();
    await screen.findByRole('button', { name: 'Resumes' });
    expect(steps).not.toHaveBeenCalled(); // arriving is no press
    steps.mockRestore();
    const back = screen.getByRole('button', { name: 'Resumes' });
    window.history.replaceState(null, '');
    fireEvent.click(back);
    expect(await screen.findByRole('button', { name: /^General resume/ })).toBeTruthy();
  });

  it("phone: an entry of a Settings page's own does not open the resume's page", async () => {
    phone();
    window.history.pushState({ jhSet: true }, '');
    open();
    expect(await screen.findByRole('button', { name: /^General resume/ })).toBeTruthy();
    expect(button('Resumes')).toBeNull();
  });

  it('phone: the browser Forward and Back move between the list and the page', async () => {
    phone();
    open();
    fireEvent.click(await screen.findByRole('button', { name: /^General resume/ }));
    await approvable();
    act(() => window.history.back());
    await screen.findByRole('button', { name: /^General resume/ });
    act(() => window.history.forward());
    await screen.findByRole('button', { name: 'Resumes' });
  });
});
