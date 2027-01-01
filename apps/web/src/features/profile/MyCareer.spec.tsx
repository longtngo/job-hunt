import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { CareerQuestion, CareerView } from '@jh/shared';
import { server } from '../../test/setup';
import { renderWithClient, testQueryClient } from '../../test/fixtures';
import { spoken } from '../../test/toasts';
import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { StrictMode } from 'react';
import { careerCount, MyCareer } from './MyCareer';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));
const undo = (said: string) => act(async () => spoken.getHistory().reverse().find((t) => t.title === said)!.action!.onClick());

const patch = { kind: 'item' as const, id: 'c1', was: { id: 'c1', source: 'resume' as const, status: 'in' as const }, now: { id: 'c1', source: 'resume' as const, status: 'removed' as const } };
const field = (n: number, o: Partial<CareerQuestion> = {}): CareerQuestion => ({
  id: `c${n}:dates`, kind: 'field', field: 'dates', open: true, job: { id: `c${n}`, title: 'Engineer', employer: n === 1 ? 'Acme' : `Initech ${n}` },
  options: [{ choice: 'resume', value: '2011 - 2012', at: null }, { choice: 'linkedin', value: 'Jan 2011 - Jun 2012', at: null }],
  recommended: n === 3 ? 'resume' : 'linkedin', why: 'Same years, and it adds the months.', picked: null, value: null, ...o,
});
const job = { id: 'c1', source: 'resume' as const, title: 'Engineer', employer: 'Acme', place: 'Berlin', dates: '2011 - 2012', lines: [{ id: 'l1', text: 'Built the thing', source: 'resume' as const }, { id: 'l2', text: 'Ran the other thing', source: 'resume' as const }], skills: [] };
const view = (o: Partial<CareerView> = {}): CareerView => ({
  on: true, state: 'done', error: null, reading: [], resume: { at: null }, linkedin: { at: null, older: false }, questions: [],
  career: { jobs: [job], education: [], certifications: [], summary: [], lists: [] }, unplaced: [], news: null, added: 0, gone: 0, ...o,
});
const LI = { added: true, login: { state: 'ok', at: null, readOkAt: null }, profile: { chars: 9, source: 'linkedin', addedAt: null }, task: null, view: 'none' };

/** Serves `now()`, and records the edits; `edit` changes what is served. */
function serve(first: CareerView, edit: (body: any, v: CareerView) => CareerView = (_b, v) => v, li: object = LI) {
  const s = { v: first, edits: [] as any[], posted: [] as string[] };
  server.use(
    http.get('*/api/career', () => HttpResponse.json(s.v)),
    http.post('*/api/career/edit', async ({ request }) => { const body = (await request.json()) as any; s.edits.push(body); s.v = edit(body, s.v); return HttpResponse.json({ view: s.v, undo: [patch] }); }),
    http.post('*/api/career/read', () => { s.posted.push('career/read'); return HttpResponse.json(s.v); }),
    http.post('*/api/integrations/linkedin/profile/read', () => { s.posted.push('profile/read'); return HttpResponse.json({}); }),
    http.get('*/api/integrations', () => HttpResponse.json({ linkedin: li })),
  );
  return s;
}
/** The server's part of an answer: the question closes with what was picked. */
const answered = (body: any, v: CareerView): CareerView => (body.op !== 'answer' ? v : {
  ...v, questions: v.questions.map((q) => {
    const c = body.answers[q.id];
    return c ? { ...q, open: false, picked: c, value: q.options.find((o) => o.choice === c)!.value } : q;
  }),
});
const card = (employer: string) => screen.getByRole('heading', { name: `${employer}, Engineer: dates` }).closest('article')!;
const page = (onAccounts = () => undefined) => renderWithClient(<MyCareer onAccounts={onAccounts} />);

describe('MyCareer', () => {
  it('says beside a job line and a summary line that it is not on the general resume (backlog 248)', async () => {
    const off = (id: string, text: string) => ({ id, text, source: 'you' as const, off: true as const });
    serve(view({ career: { jobs: [{ ...job, lines: [job.lines[0], off('l3', 'Led the rota')] }], education: [], certifications: [], summary: [off('s1', 'Mentors new hires')], lists: [] } }));
    page();
    expect((await screen.findByText('Led the rota')).textContent).toBe('Led the rotayoursNot on your general resume');
    expect(screen.getByText('Built the thing').textContent).toBe('Built the thing');
    fireEvent.click(screen.getByRole('button', { name: /^Summary and skill lists/ }));
    expect(screen.getByText('Mentors new hires').textContent).toBe('Mentors new hiresNot on your general resume');
  });

  it('settles one by hand and the rest with the button, keeps every card, and its Undo outlives a later pick', async () => {
    const s = serve(view({ questions: [field(1), field(2), field(3)] }), answered);
    page();
    await screen.findByText('3 to settle', { selector: 'b' });
    expect(screen.getByRole('status').textContent).toBe('3 to settle');
    fireEvent.click(within(card('Acme')).getByRole('button', { name: /^Resume/ }));
    await screen.findByText('2 of 3 to settle', { selector: 'b' });
    expect(within(card('Acme')).getByRole('button', { name: /^Resume/ }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Use the recommended for the other 2' }));
    await screen.findByText('Nothing left to settle', { selector: 'b' });
    // The one settled by hand is not sent again.
    expect(s.edits[1]).toEqual({ op: 'answer', answers: { 'c2:dates': 'linkedin', 'c3:dates': 'resume' } });
    fireEvent.click(within(card('Acme')).getByRole('button', { name: /^LinkedIn/ }));
    await waitFor(() => expect(s.edits).toHaveLength(3));
    await undo('2 settled as recommended');
    await waitFor(() => expect(s.edits[3]).toEqual({ op: 'undo', patches: [patch] }));
  });

  it('Done folds the cards away into the record, and Change brings one back with its name', async () => {
    serve(view({ questions: [field(1, { open: false, picked: 'resume', value: '2011 - 2012' })] }));
    page();
    fireEvent.click(await screen.findByRole('button', { name: /Your picks/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Change Acme, Engineer: dates' }));
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Acme, Engineer: dates'));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('a job form sends the changed fields only, and refuses dates it cannot read', async () => {
    const s = serve(view());
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Engineer, Acme' }));
    const form = screen.getByRole('form', { name: 'Edit Engineer, Acme' });
    fireEvent.change(within(form).getByLabelText('Dates'), { target: { value: 'Junk 2026' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(within(form).getByRole('alert').textContent).toBe('Write dates like "May 2026 - Nov 2026" or "May 2026 - Present", start first.');
    expect(s.edits).toEqual([]);
    fireEvent.change(within(form).getByLabelText('Dates'), { target: { value: 'May 2020 - Present' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(s.edits).toEqual([{ op: 'job', id: 'c1', set: { dates: 'May 2020 - Present' } }]));
  });

  it('refuses an empty new line and a year that is not four digits', async () => {
    const s = serve(view());
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a line' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('alert').textContent).toBe('Type the line first.');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add certification' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Cloud Basics' } });
    fireEvent.change(screen.getByLabelText('Year (optional)'), { target: { value: '24' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('alert').textContent).toBe('Write the year with four digits, like 2024.');
    expect(s.edits).toEqual([]);
  });

  it('half-typed words come back after a read took the page over', async () => {
    const s = serve(view());
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><MyCareer onAccounts={() => undefined} /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a line' }));
    fireEvent.change(screen.getByLabelText('New line'), { target: { value: 'Half a sent' } });
    s.v = view({ state: 'running', reading: ['resume'] });
    await act(() => qc.refetchQueries({ queryKey: ['career'] }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Reading your resume'));
    expect(screen.queryByLabelText('New line')).toBeNull();
    s.v = view();
    await act(() => qc.refetchQueries({ queryKey: ['career'] }));
    expect(((await screen.findByLabelText('New line')) as HTMLTextAreaElement).value).toBe('Half a sent');
  });

  it('Remove puts focus on the job\'s Add a line, and its Undo sends the patches back', async () => {
    const s = serve(view(), (b, v) => (b.op === 'remove' ? view({ career: { ...v.career!, jobs: [{ ...job, lines: [job.lines[1]] }] } }) : v));
    page();
    fireEvent.click(await screen.findByRole('button', { name: /Built the thing/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Add a line'));
    await undo('Line removed');
    await waitFor(() => expect(s.edits.at(-1)).toEqual({ op: 'undo', patches: [patch] }));
  });

  it('a second press near the first, on something else, is not taken', async () => {
    const s = serve(view({ questions: [field(1), field(2)] }), answered);
    page();
    await screen.findAllByRole('article');
    fireEvent.click(within(card('Acme')).getByRole('button', { name: /^Resume/ }), { detail: 1, clientX: 5, clientY: 5 });
    fireEvent.click(within(card('Initech 2')).getByRole('button', { name: /^Resume/ }), { detail: 2, clientX: 6, clientY: 6 });
    await waitFor(() => expect(s.edits).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(s.edits).toHaveLength(1);
  });

  it.each([
    ['read from LinkedIn and logged in', LI, ['profile/read'], 0],
    ['read from LinkedIn and older than the resume', LI, ['profile/read'], 0, true],
    ['read from LinkedIn and logged out', { ...LI, login: { state: 'expired', at: null, readOkAt: null } }, [], 1],
    ['pasted', { ...LI, profile: { chars: 9, source: 'paste', addedAt: null } }, ['career/read'], 0],
    ['pasted and older than the resume', { ...LI, profile: { chars: 9, source: 'paste', addedAt: null } }, [], 1, true],
    // Read there again, an unchanged text would leave the resume unread.
    ['read from LinkedIn, after Stop', LI, ['career/read'], 0, false, 'stopped' as const],
  ])('Read again, LinkedIn %s', async (_name, li, posted, accounts, older = false, state: CareerView['state'] = 'done') => {
    const button = older ? 'Read LinkedIn again' : 'Read again';
    const s = serve(view({ state, linkedin: { at: null, older } }), undefined, li);
    const onAccounts = vi.fn();
    page(onAccounts);
    await screen.findByRole('button', { name: button });
    await act(() => new Promise((r) => setTimeout(r, 20))); // the accounts are read
    fireEvent.click(screen.getByRole('button', { name: button }));
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(s.posted).toEqual(posted);
    expect(onAccounts).toHaveBeenCalledTimes(accounts);
  });

  it.each([
    [view({ state: 'stopped', reading: ['linkedin'] }), 'Stopped. Your resume was read.'],
    [view({ state: 'stopped', reading: ['resume', 'linkedin'], career: null }), 'Stopped. Nothing was changed.'],
    [view({ state: 'failed', error: 'LinkedIn could not be read.' }), 'LinkedIn could not be read.'],
    [view({ resume: null, linkedin: null, career: null, state: 'none' }), 'Your career starts from your resume.'],
    [view({ linkedin: null }), 'Add LinkedIn'],
    [view({ linkedin: { at: null, older: true } }), 'LinkedIn was read before your resume.'],
  ])('says where it stands: %#', async (v, text) => {
    serve(v);
    page();
    expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
  });

  it.each([['no question open', [], [{ op: 'seen' }]], ['a question open', [field(1)], []]])('a new resume read is marked seen on leaving, not while shown: %s', async (_name, questions, sent) => {
    const v = view({ news: 1_800_000_000_000, added: 1, questions });
    const s = serve(v);
    const qc = testQueryClient();
    qc.setQueryData(['career'], v);
    const { unmount } = render(<StrictMode><QueryClientProvider client={qc}><MyCareer onAccounts={() => undefined} /></QueryClientProvider></StrictMode>);
    expect(screen.getByText('Your picks and own lines stayed. 1 line is new.')).toBeTruthy();
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(s.edits).toEqual([]);
    unmount();
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(s.edits).toEqual(sent);
  });

  it('Done marks the new resume read seen', async () => {
    const s = serve(view({ news: 1_800_000_000_000, questions: [field(1)] }), answered);
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Use the recommended' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Done' }));
    await waitFor(() => expect(s.edits.at(-1)).toEqual({ op: 'seen' }));
  });

  it('a line with no place is put where chosen', async () => {
    const s = serve(view({ unplaced: [{ id: 'u1', text: 'Speaker, 2025', source: 'resume' }] }));
    page();
    await screen.findByRole('combobox');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'c1' } });
    await waitFor(() => expect(s.edits[0]).toEqual({ op: 'place', id: 'u1', to: 'c1' }));
  });

  /** The page under Settings' own title, where focus goes when nothing else takes it. */
  const titled = () => renderWithClient(<><h2 tabIndex={-1} data-focus-home>My career</h2><MyCareer onAccounts={() => undefined} /></>);
  const press = (el: HTMLElement) => { el.focus(); fireEvent.click(el); };

  it('calls only a certification the person added theirs', async () => {
    const certifications = [{ id: 'k1', name: 'From the resume', issuer: '', year: '', source: 'resume' as const, status: 'in' as const }, { id: 'k2', name: 'Typed in', issuer: '', year: '', source: 'you' as const, status: 'in' as const }];
    serve(view({ career: { ...view().career!, certifications } }));
    page();
    const row = (name: string) => screen.getByText(name).closest('[data-row]')!.textContent;
    await screen.findByText('Typed in');
    expect(row('From the resume')).toBe('From the resume');
    expect(row('Typed in')).toBe('Typed inyoursAdded by you');
  });

  it('shows a pick in own words once, pressed and not recommended', async () => {
    const options = [...field(1).options, { choice: 'mine' as const, value: 'Spring 2011', at: null }];
    serve(view({ questions: [field(1, { open: false, picked: 'you', value: 'Spring 2011', recommended: 'mine', options })] }));
    page();
    const picks = await screen.findByRole('button', { name: /Your picks/ });
    if (picks.getAttribute('aria-expanded') === 'false') fireEvent.click(picks); // the fold is remembered
    fireEvent.click(screen.getByRole('button', { name: 'Change Acme, Engineer: dates' }));
    const own = within(card('Acme')).getAllByRole('button', { name: /Your own words/ });
    expect(own.map((b) => [b.getAttribute('aria-pressed'), b.textContent])).toEqual([['true', 'Your own wordsSpring 2011']]);
  });

  it('Done leaves a new resume unseen while its box was not on screen', async () => {
    const s = serve(view({ news: 1_800_000_000_000, state: 'failed', error: 'LinkedIn could not be read.', questions: [field(1)] }), answered);
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Use the recommended' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Done' }));
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(s.edits.map((e) => e.op)).toEqual(['answer']);
  });

  it('shows what a new resume brought under "LinkedIn was read before", and Done marks it seen', async () => {
    const s = serve(view({ news: 1_800_000_000_000, added: 1, gone: 1, linkedin: { at: null, older: true }, questions: [field(1)] }), answered);
    page();
    await screen.findByText('LinkedIn was read before your resume.');
    expect(screen.getByText('Your picks and own lines stayed. 1 line is new.')).toBeTruthy();
    expect(screen.getByText('1 line is no longer on it. It stays here.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use the recommended' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Done' }));
    await waitFor(() => expect(s.edits.at(-1)).toEqual({ op: 'seen' }));
  });

  it('Remove keeps the form and its words until it has worked, then puts focus on Add certification', async () => {
    const cert = { id: 'k1', name: 'Cloud Basics', issuer: 'Guild', year: '', source: 'resume' as const, status: 'in' as const };
    const withCert = view({ career: { ...view().career!, certifications: [cert] } });
    const s = serve(withCert, (b) => (b.op === 'remove' ? view() : withCert));
    titled();
    press(await screen.findByRole('button', { name: 'Edit Cloud Basics' }));
    fireEvent.change(screen.getByLabelText('Given by'), { target: { value: 'Half typed' } });
    server.use(http.post('*/api/career/edit', () => HttpResponse.json({ message: 'no' }, { status: 500 }), { once: true }));
    const remove = screen.getByRole('button', { name: 'Remove' });
    press(remove);
    await waitFor(() => expect(spoken.getHistory().some((t) => t.title === 'no')).toBe(true));
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect((screen.getByLabelText('Given by') as HTMLInputElement).value).toBe('Half typed');
    expect(document.activeElement).toBe(remove);
    press(remove);
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Add certification'));
    await undo('Cloud Basics removed');
    // The dropped form does not come back with the certification.
    await screen.findByRole('button', { name: 'Edit Cloud Basics' });
    expect(screen.queryByRole('form')).toBeNull();
    expect(s.edits.map((e) => e.op)).toEqual(['remove', 'undo']);
  });

  it('holds "Use the recommended" while a pick is being saved', async () => {
    let land!: () => void;
    const s = serve(view({ questions: [field(1), field(2)] }), answered);
    server.use(http.post('*/api/career/edit', async () => { await new Promise<void>((r) => { land = r; }); return undefined; }, { once: true }));
    page();
    await screen.findAllByRole('article');
    fireEvent.click(within(card('Acme')).getByRole('button', { name: /^Resume/ }));
    const all = screen.getByRole('button', { name: 'Use the recommended for all 2' });
    await waitFor(() => expect(all.getAttribute('aria-disabled')).toBe('true'));
    fireEvent.click(all);
    await act(async () => land());
    await screen.findByText('1 of 2 to settle', { selector: 'b' });
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(s.edits).toEqual([{ op: 'answer', answers: { 'c1:dates': 'resume' } }]);
  });

  it.each([
    ['stopped', view({ state: 'stopped', reading: ['resume'], questions: [field(1)] }), 'Stopped. Nothing was changed. 1 to settle'],
    ['failed', view({ state: 'failed', error: 'LinkedIn could not be read.', questions: [field(1)] }), 'LinkedIn could not be read. 1 to settle'],
  ])('announces the open questions when %s', async (_name, v, said) => {
    serve(v);
    page();
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(said));
  });

  it('"Neither is right" saved with nothing changed closes and stores nothing, also with nothing filled in', async () => {
    const s = serve(view({ questions: [field(1, { options: [{ choice: 'resume', value: '', at: null }] })] }));
    page();
    fireEvent.click(await screen.findByRole('button', { name: /^Neither is right/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.queryByRole('form')).toBeNull();
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(s.edits).toEqual([]);
  });

  it('puts focus on the count after "Use the recommended", and on Jobs after Done', async () => {
    serve(view({ questions: [field(1)] }), answered);
    titled();
    press(await screen.findByRole('button', { name: 'Use the recommended' }));
    const done = await screen.findByRole('button', { name: 'Done' });
    expect(document.activeElement?.textContent).toBe('Nothing left to settle');
    press(done);
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(document.activeElement?.textContent).toBe('Jobs 1');
  });

  it('counts the open questions for the list, none while reading or failed', () => {
    const questions = [field(1), field(2, { open: false })];
    expect(careerCount(view({ questions }))).toBe(1);
    expect(careerCount(view({ questions, state: 'running' }))).toBe(0);
    expect(careerCount(view({ questions, state: 'failed' }))).toBe(0);
  });
});
