import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { JobResumeView, ReviewDraft, ResumeDoc, WordingChange, WordingDraft } from '@jh/shared';
import { COMPACT } from '@/lib/use-compact';
import { renderWithClient } from '../../test/fixtures';
import { server } from '../../test/setup';
import { spoken } from '../../test/toasts';
import { counted, JobResumeTab } from './JobResumeTab';
import { OpenJobReview, ResumeNav } from './open-review';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const change = (id: string, old: string, text: string, o: Partial<WordingChange> = {}): WordingChange =>
  ({ id, lineId: `l-${id}`, job: null, kind: 'reworded', terms: [], plus: [], old, ai: text, text, reason: `Why ${id}.`, checked: null, status: 'new', ...o });
const DB = change('a', 'Ran Postgres in production.', 'Ran PostgreSQL in production.');
const OUT = change('o', 'Fixed the office printer.', '', { kind: 'out' });
const draft = (changes: WordingChange[]): WordingDraft => ({ terms: [], changes, missing: [], jobs: 1, removed: 0 });
const doc: ResumeDoc = { v: 1, sections: [{ title: 'EXPERIENCE', blocks: [{ kind: 'bullet', text: DB.text, runs: [], ids: ['l-a'] }] }] };
const APPROVED: NonNullable<JobResumeView['approved']> = {
  at: '2026-12-12T10:00:00.000Z', doc, draft: draft([{ ...DB, checked: DB.text }, OUT]), ids: { a: 'l-a', o: 'l-o' }, contact: { name: 'Alex Doe', city: 'Berlin', reach: 'a@example.com' },
  gaps: [{ changeId: 'o', section: 0, index: 1 }], outdated: null,
};
const viewOf = (o: Partial<JobResumeView> = {}): JobResumeView => ({ jobId: 1, company: 'Acme', title: 'Engineer', state: 'none', error: null, cannot: null, review: null, edited: false, approved: null, sent: null, same: null, undo: null, ...o });
const reviewOf = (changes: WordingChange[], o: Partial<ReviewDraft> = {}): JobResumeView['review'] => ({ state: 'ready', updatedAt: 7, hash: 'h1', contact: null, jobs: [], lists: [], doc, ids: { a: 'l-a' }, gaps: [], draft: { ...draft(changes), ...o } });

/** `now`: what the next read and every POST answer; `after`: what a POST turns it into. */
function serve(first: JobResumeView, after: Record<string, Partial<JobResumeView>> = {}, general: string | null = null) {
  const api = { now: first, calls: [] as string[] };
  const answer = (act: string) => { api.calls.push(act); api.now = { ...api.now, ...after[act] }; return HttpResponse.json(api.now); };
  server.use(
    http.get('*/api/resumes/general', () => HttpResponse.json({ state: 'ready', approvedAt: general, uploadedName: 'cv.pdf' })),
    http.get('*/api/resumes/jobs', () => HttpResponse.json([])),
    http.get('*/api/resumes/jobs/1', () => HttpResponse.json(api.now)),
    http.post('*/api/resumes/jobs/1/:act', ({ params }) => answer(params.act as string)),
    http.delete('*/api/resumes/jobs/1', () => answer('delete')),
  );
  return api;
}
async function open(first: JobResumeView, after?: Parameters<typeof serve>[1], o: { general?: string; page?: boolean; sent?: boolean } = {}) {
  const api = serve(first, after, o.general);
  const opened: number[] = [];
  const nav = { show: null, shown: () => undefined, career: vi.fn() };
  renderWithClient(
    <ResumeNav.Provider value={nav}><OpenJobReview.Provider value={(id) => opened.push(id)}><JobResumeTab jobId={1} page={o.page} sent={o.sent} /></OpenJobReview.Provider></ResumeNav.Provider>,
  );
  await waitFor(() => expect(document.querySelector('[data-resume-of="1"]')).toBeTruthy());
  return { api, opened, nav };
}
const button = (name: string | RegExp) => screen.queryByRole('button', { name });
const press = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); };
const text = () => document.querySelector('[data-resume-of]')!.textContent;
const real = window.matchMedia;
afterEach(() => { window.matchMedia = real; });

describe('A job’s Resume tab', () => {
  it('none: says which resume goes out and makes one; then the steps, and Stop', async () => {
    const { api } = await open(viewOf(), { make: { state: 'making' }, stop: { state: 'none' } });
    expect(text()).toContain('No optimized resume for this jobApply for me sends your uploaded resume.');
    expect(text()).toContain('It takes about a minute. You check it first.');
    await press(button('Create resume')!);
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Making your resume');
    expect(within(screen.getByRole('list', { name: 'Steps' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Read the job post, done', 'Picked your facts, done', "Writing in the post's words", 'Checking numbers and dates']);
    expect(text()).toContain('You can leave this page.');
    await press(button('Stop')!);
    await waitFor(() => expect(button('Create resume')).toBeTruthy());
    expect(api.calls).toEqual(['make', 'stop']);
  });

  it('cannot: the reason, Create off, and the one button that helps', async () => {
    const { nav } = await open(viewOf({ cannot: { reason: 'Your resume has no name.', action: 'career' } }), {}, { general: '2026-12-01' });
    expect(text()).toContain('your general resume.Your resume has no name.');
    expect(button('Create resume')!.getAttribute('aria-disabled')).toBe('true');
    await press(button('Open My career')!);
    expect(nav.career).toHaveBeenCalled();
  });

  it('failed: the reason, what goes out, and Try again', async () => {
    const { api } = await open(viewOf({ state: 'failed', error: 'Stopped by a restart.' }), { make: { state: 'making' } });
    expect(text()).toContain('The resume was not madeStopped by a restart.Apply for me uses your uploaded resume.');
    expect(button('Delete resume')).toBeTruthy();
    await press(button('Try again')!);
    await waitFor(() => expect(api.calls).toEqual(['make']));
  });

  it('a draft that cannot be read: Delete only, and that it takes the approved version too', async () => {
    await open(viewOf({ state: 'failed', error: 'Could not be read.', unreadable: true, approved: APPROVED }));
    expect(text()).toContain('This also deletes your approved version.');
    expect(button('Try again')).toBeNull();
    expect(button('Delete resume')).toBeTruthy();
  });

  it('draft: the changes counted, the person’s apart, and Review opens the window', async () => {
    const changes = [DB, change('b', 'Ran Go.', 'Ran Golang.', { text: 'Ran Go well.' }), change('c', 'Ran C.', 'Ran C++.', { status: 'old' }), change('d', 'Ran R.', 'Ran R too.', { checked: 'Ran R too.' })];
    const { opened } = await open(viewOf({ state: 'draft', review: reviewOf(changes) }));
    expect(text()).toContain('Your resume is ready to review2 changes, 1 by you, 1 undone, 1 of 3 checked. You approve it, then you can download it.');
    expect(button('Keep the approved version')).toBeNull();
    await press(button('Review resume')!);
    expect(opened).toEqual([1]);
  });

  it('every change checked is said as that', () => {
    expect(counted({ ...draft([{ ...DB, checked: DB.text }]) })).toBe('1 change, all checked');
  });

  it('draft over an approved copy: Keep drops it and offers the newer edits back; the copy shows without Edit', async () => {
    const { api } = await open(viewOf({ state: 'draft', approved: APPROVED, review: reviewOf([DB], { wrote: true }) }), { keep: { state: 'approved', review: null, undo: { was: 'keep', at: 3 } }, undo: { state: 'draft', review: reviewOf([DB]), undo: null } });
    expect(text()).toContain('1 change. Your approved version stays until then.');
    expect(text()).toContain('This is your approved version. A newer draft waits for review.');
    expect(button('Edit')).toBeNull();
    await press(button('Keep the approved version')!);
    await waitFor(() => expect(spoken.getHistory().at(-1)?.title).toBe('Your newer edits were dropped. What you added to your record stays.'));
    expect(button('Edit')).toBeTruthy();
    await act(async () => { spoken.getHistory().at(-1)!.action!.onClick(); });
    await waitFor(() => expect(button('Keep the approved version')).toBeTruthy());
    expect(api.calls).toEqual(['keep', 'undo']);
  });

  it('approved: the words for what goes out, the copy final or with its changes, and Edit reopens into the window', async () => {
    const { api, opened } = await open(viewOf({ state: 'approved', approved: APPROVED }), { reopen: { state: 'draft', review: reviewOf([DB]) } }, { general: '2026-12-01' });
    expect(text()).toContain('ApprovedFill the form attaches it. Apply for me still sends your general resume.');
    expect(document.querySelector('mark')).toBeNull();
    expect(screen.queryByText('1 line left out')).toBeNull();
    await press(button('Changes')!);
    expect([...document.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['PostgreSQL']);
    expect(screen.getByRole('button', { name: '1 line left out' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Checked/ })).toBeNull();
    await press(button('Edit')!);
    await waitFor(() => expect(opened).toEqual([1]));
    expect(api.calls).toEqual(['reopen']);
  });

  it('a marked line shows why and the old words: a press beside it, on a phone in a sheet', async () => {
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    await open(viewOf({ state: 'approved', approved: APPROVED }));
    await press(button('Changes')!);
    await press(document.querySelector<HTMLElement>('[data-change="a"] [role="button"]')!);
    const sheet = within(await screen.findByRole('dialog'));
    expect(sheet.getByText('Why a.')).toBeTruthy();
    expect(sheet.getByText('Was')).toBeTruthy();
    expect(sheet.queryByRole('button', { name: /old words|Edit/ })).toBeNull();
  });

  it.each([
    ['a line the person cleared', { ...DB, text: '' }, '1 line left out', 'The line', null],
    ['a moved line the person edited', { ...DB, kind: 'moved' as const, text: 'Ran PostgreSQL.' }, null, 'Was', 'in production'],
  ])('what it said before: %s', async (_, c, gap, label, struck) => {
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    const shown = { ...doc, sections: [{ title: 'EXPERIENCE', blocks: gap ? [] : [{ kind: 'bullet' as const, text: c.text, runs: [], ids: ['l-a'] }] }] };
    await open(viewOf({ state: 'approved', approved: { ...APPROVED, doc: shown, draft: draft([c]), gaps: gap ? [{ changeId: 'a', section: 0, index: 0 }] : [] } }));
    await press(button('Changes')!);
    await press(gap ? button(gap)! : document.querySelector<HTMLElement>('[data-change="a"] [role="button"]')!);
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByText(label)).toBeTruthy();
    if (struck) expect(sheet.querySelector('del')!.textContent).toContain(struck);
    else expect([sheet.querySelector('del'), within(sheet).getByText(DB.old).textContent]).toEqual([null, DB.old]);
  });

  it('wide: a press on a marked line opens its card', async () => {
    await open(viewOf({ state: 'approved', approved: APPROVED }));
    await press(button('Changes')!);
    await press(document.querySelector<HTMLElement>('[data-change="a"] [role="button"]')!);
    expect(within(await screen.findByRole('group', { name: 'About this line' })).getByText('Why a.')).toBeTruthy();
  });

  it('out of date: what changed, Update reopens, and the old copy is named as it is', async () => {
    const { api, opened } = await open(viewOf({ state: 'approved', approved: { ...APPROVED, outdated: { serious: true, what: 'your Acme end date changed' } } }), { reopen: { state: 'draft', review: reviewOf([DB]) } });
    expect(text()).toContain('Out of date: your Acme end date changedThis version has the old details.');
    expect(text()).toContain('Your approved version');
    expect(text()).not.toContain('still sends');
    expect([button('Download'), button('Delete resume')].every(Boolean)).toBe(true);
    expect(button('Edit')).toBeNull();
    await press(button('Update resume')!);
    await waitFor(() => expect(opened).toEqual([1]));
    expect(api.calls).toEqual(['reopen']);
  });

  it('out of date by wording alone says the words are old', async () => {
    await open(viewOf({ state: 'approved', approved: { ...APPROVED, outdated: { serious: false, what: 'some wording changed' } } }));
    expect(text()).toContain('This version has the old words.');
  });

  it('an unreadable copy: the download only, and Changes says it cannot be shown', async () => {
    await open(viewOf({ state: 'approved', approved: { ...APPROVED, doc: null, draft: null, contact: null } }));
    expect(button('Download')).toBeTruthy();
    expect(screen.queryByRole('article')).toBeNull();
    await press(button('Changes')!);
    expect(text()).toContain('The changes cannot be shown.');
  });

  it('Delete asks first', async () => {
    const { api } = await open(viewOf({ state: 'approved', approved: APPROVED }), { delete: { state: 'none', approved: null } });
    await press(button('Delete resume')!);
    expect(api.calls).toEqual([]);
    await new Promise((r) => setTimeout(r, 450));
    await press(button('Delete?')!);
    await waitFor(() => expect(button('Create resume')).toBeTruthy());
    expect(api.calls).toEqual(['delete']);
  });

  it('a draft’s page on the Resumes tab: the text to read, Review, Download and Delete', async () => {
    await open(viewOf({ state: 'draft', review: reviewOf([DB]) }), {}, { page: true });
    expect(screen.getByRole('article', { name: 'Resume' }).textContent).toContain(DB.text);
    expect(document.querySelector('mark')).toBeNull();
    for (const name of ['Review resume', 'Download', 'Delete resume']) expect(button(name)).toBeTruthy();
  });

  it('a refused press is said until the view moves on; "being made" says nothing once it is shown as being made', async () => {
    const { api } = await open(viewOf({ state: 'failed', error: 'Timed out.' }));
    server.use(http.post('*/api/resumes/jobs/1/make', () => { api.now = viewOf({ state: 'making' }); return HttpResponse.json({ message: 'A resume is being made already.' }, { status: 409 }); }),
      http.post('*/api/resumes/jobs/1/stop', () => { api.now = viewOf({ state: 'failed', error: 'Stopped by a restart.' }); return HttpResponse.json({ message: 'Nothing is being made.' }, { status: 409 }); }));
    await press(button('Try again')!);
    await waitFor(() => expect(button('Stop')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
    await press(button('Stop')!);
    await waitFor(() => expect(text()).toContain('Stopped by a restart.'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a refused press reads the view again, and says why while the view is the same', async () => {
    const { api } = await open(viewOf({ state: 'approved', approved: APPROVED }));
    server.use(http.delete('*/api/resumes/jobs/1', () => { api.now = viewOf(); return HttpResponse.json({ message: 'There is no resume.' }, { status: 404 }); }));
    await press(button('Delete resume')!);
    await new Promise((r) => setTimeout(r, 450));
    await press(button('Delete?')!);
    await waitFor(() => expect(button('Create resume')).toBeTruthy());
  });

  it.each([
    ['none to send', { uploadedName: null }, true, 'Apply for me has no resume file to send.'],
    ['Apply for me off', {}, false, null],
  ])('what goes out: %s', async (_, general, applyOn, said) => {
    const api = serve(viewOf({ state: 'approved', approved: APPROVED }));
    server.use(http.get('*/api/resumes/general', () => HttpResponse.json({ state: 'ready', approvedAt: null, uploadedName: 'cv.pdf', ...general })), http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled: applyOn })));
    renderWithClient(<JobResumeTab jobId={1} />, false);
    await waitFor(() => expect(text()).toContain('Fill the form attaches it.'));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(text()!.includes('Apply for me')).toBe(said !== null);
    if (said) expect(text()).toContain(said);
    expect(api.calls).toEqual([]);
  });
});

describe('what you sent (backlog 249)', () => {
  const copy = { doc, contact: APPROVED.contact!, draft: APPROVED.draft, ids: APPROVED.ids, gaps: APPROVED.gaps };
  const sent = (o: Partial<NonNullable<JobResumeView['sent']>> = {}): JobResumeView['sent'] => ({ id: 5, at: APPROVED.at, source: 'job', name: 'AD-Acme-1.pdf', copy, ...o });

  it("the job's own: locked, read as final or with its changes, and the file downloads under its name", async () => {
    const asked: string[] = [];
    server.use(http.get('*/api/resumes/jobs/1/sent/:id', ({ params, request }) => { asked.push(`${params.id}${new URL(request.url).search}`); return new HttpResponse('PDF'); }));
    await open(viewOf({ state: 'sent', sent: sent() }));
    expect(text()).toContain('What Acme has. It cannot be changed.');
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Final', 'Changes', 'Download']);
    expect(document.querySelector('mark')).toBeNull();
    await press(button('Changes')!);
    expect([...document.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['PostgreSQL']);
    const names: string[] = [];
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
    for (const as of ['PDF', 'Word (.docx)']) {
      await press(button('Download')!);
      await press(screen.getByRole('menuitem', { name: as }));
    }
    await waitFor(() => expect(names).toEqual(['AD-Acme-1.pdf', 'AD-Acme-1.docx']));
    expect(asked).toEqual(['5?as=pdf', '5?as=word']);
  });

  it('on the Resumes page a sent one can be deleted, and says so to the server; one cleaned up says its file is made again', async () => {
    const asked: string[] = [];
    await open(viewOf({ state: 'sent', sent: sent({ cleaned: true }) }), {}, { page: true });
    server.use(http.delete('*/api/resumes/jobs/1', ({ request }) => { asked.push(new URL(request.url).search); return HttpResponse.json(viewOf()); }));
    expect(text()).toContain('Files cleaned up. Download makes them again.');
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000 });
    await press(button('Delete resume')!);
    vi.setSystemTime(2_000);
    await press(button('Delete?')!);
    vi.useRealTimers();
    await waitFor(() => expect(asked).toEqual(['?sent=true']));
  });

  it('the general one sent after the job\'s own: on the Resumes page the job\'s can still be deleted', async () => {
    await open(viewOf({ state: 'sent', sent: sent({ source: 'general', name: 'AD-Resume.pdf' }) }), {}, { page: true });
    expect(button("Delete this job's resume")).toBeTruthy();
  });

  it('the general one: said over the job\'s own, shown on a press, and Back returns', async () => {
    await open(viewOf({ state: 'approved', approved: APPROVED, sent: sent({ source: 'general', name: 'AD-Resume.pdf', copy: { ...copy, draft: null, ids: {}, gaps: [] } }) }));
    expect(text()).toContain('You sent your general resume');
    expect(button('Edit')).toBeTruthy();
    await press(button('See what you sent')!);
    expect(text()).toContain('AD-Resume.pdf, your general resume as it was then.');
    expect([button('Edit'), button('Changes')]).toEqual([null, null]);
    await press(button("Back to this job's resume")!);
    expect(button('Edit')).toBeTruthy();
  });

  it('opened from the timeline it starts at what was sent; an uploaded file can only be downloaded', async () => {
    await open(viewOf({ sent: sent({ source: 'uploaded', name: 'cv.docx', copy: null }) }), {}, { sent: true });
    expect(text()).toContain('cv.docx, your uploaded resume as it was then.');
    expect(text()).toContain('Download it to read it.');
    expect(button('Create resume')).toBeNull();
  });
});
