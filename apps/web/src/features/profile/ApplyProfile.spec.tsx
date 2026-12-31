import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { SavedAnswer } from '@jh/shared';
import { server } from '../../test/setup';
import { QueryClientProvider } from '@tanstack/react-query';
import { renderWithClient, testQueryClient } from '../../test/fixtures';
import { ApplicationDetails } from './ApplicationDetails';
import { useProfilePage } from './ProfilePage';
import { SavedAnswers } from './SavedAnswers';
import { LeaveDialog, leave } from './leave';
import { spoken } from '../../test/toasts';
import { runUndo } from '@/lib/messages';
import { COMPACT } from '@/lib/use-compact';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const profile = (o: object = {}) => ({
  preferences: {}, resumeFile: 'cv.pdf', resumeImportedAt: 1, version: 1, staleCount: 0, unscoredCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false }, homeCity: null, useLearned: true,
  apply: {}, applyStop: 'unsure', applyReviewAt: 'page', applyKeepOpenMin: 10, toolCalls: 8, ...o,
});
type Body = Record<string, unknown>;
/** Serves the profile and records every PATCH body; `answer` may answer one (else: merged as the server does, with what it replaced). */
const serveProfile = (o: object = {}, answer?: (b: Body) => Response | undefined | Promise<Response | undefined>) => {
  let p = profile(o) as Body;
  const patches: Body[] = [];
  server.use(
    http.get('*/api/profile', () => HttpResponse.json(p)),
    http.patch('*/api/profile', async ({ request }) => {
      const b = (await request.json()) as Body;
      patches.push(b);
      const r = await answer?.(b);
      if (r) return r;
      const { apply, ...rest } = b as { apply?: Body };
      const replaced: Body = Object.fromEntries(Object.keys(rest).map((k) => [k, p[k]]));
      const stored = p.apply as Body;
      if (apply) replaced.apply = Object.fromEntries(Object.keys(apply).map((k) => [k, stored[k] ?? null]));
      p = { ...p, ...rest, apply: Object.fromEntries(Object.entries({ ...stored, ...apply }).filter(([, v]) => v != null)) };
      return HttpResponse.json({ ...p, replaced });
    }),
  );
  return patches;
};
const Page = () => useProfilePage((p) => <><ApplicationDetails p={p} /><LeaveDialog /></>);
const open = async (o: object = {}, answer?: Parameters<typeof serveProfile>[1]) => {
  const patches = serveProfile(o, answer);
  renderWithClient(<Page />);
  await screen.findByRole('heading', { name: 'Apply for me' });
  return patches;
};
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));
const bar = () => screen.queryByRole('region', { name: 'Unsaved changes' });
const said = (title: string) => spoken.getHistory().some((t) => 'title' in t && t.title === title);
const MINUTES = 'Keep a stopped form open for, in minutes';
const WARNING = 'Applications will be sent without you seeing them first. A wrong answer cannot be taken back.';

describe('Apply for me settings', () => {
  it('shows the saved choices with what the chosen one does; the Never warning shows only under Never', async () => {
    await open();
    expect(field('Stop so you can check').value).toBe('unsure');
    expect([...(field('Stop so you can check') as unknown as HTMLSelectElement).options].map((o) => o.text)).toEqual(['When unsure, or you answered something (default)', 'Always', 'Never']);
    expect(screen.getByText(/are submitted without stopping/)).toBeTruthy();
    expect(screen.queryByText(/first application to an employer/)).toBeNull();
    expect(screen.queryByText(WARNING)).toBeNull();
    expect(screen.getByRole('switch', { name: 'Stop on every page' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/Some sites send each page as you go/)).toBeTruthy();
    expect(field(MINUTES).value).toBe('10');
    expect(bar()).toBeNull();
  });

  it('a choice of Never acts at once, alone, with the warning; its Undo sends the replaced value', async () => {
    const patches = await open();
    type('Stop so you can check', 'never');
    expect(await screen.findByText(WARNING)).toBeTruthy();
    expect(screen.getByText(/still stops on the first application to an employer/)).toBeTruthy();
    await waitFor(() => expect(said('Saved: Stop so you can check')).toBe(true));
    expect(patches).toEqual([{ applyStop: 'never' }]);
    const t = spoken.getHistory().find((x) => 'title' in x && x.title === 'Saved: Stop so you can check') as unknown as { action: { onClick: () => void } };
    t.action.onClick();
    await waitFor(() => expect(patches).toEqual([{ applyStop: 'never' }, { applyStop: 'unsure', expect: { applyStop: 'never' } }]));
    await waitFor(() => expect(screen.queryByText(WARNING)).toBeNull());
  });

  it.each([
    ['Stop so you can check', { applyStop: 'never' }, () => type('Stop so you can check', 'always')],
    ['Stop so you can check', { applyStop: 'never' }, () => type('Stop so you can check', 'unsure')],
    ['Stop so you can check', { applyStop: 'unsure' }, () => type('Stop so you can check', 'always')],
    ['Stop on every page', { applyReviewAt: 'end' }, () => fireEvent.click(screen.getByRole('switch', { name: 'Stop on every page' }))],
  ] as const)('%s set to stop more (from %j) is said with no Undo', async (label, from, change) => {
    await open(from);
    change();
    await waitFor(() => expect(said(`Saved: ${label}`)).toBe(true));
    expect([...spoken.getHistory()].reverse().find((x) => x.title === `Saved: ${label}`)!.action).toBeUndefined();
  });

  it('a change that stops more takes the earlier one\'s Undo with it: Z puts nothing back', async () => {
    const patches = await open();
    type('Stop so you can check', 'never');
    await waitFor(() => expect(patches).toHaveLength(1));
    await waitFor(() => expect(said('Saved: Stop so you can check')).toBe(true));
    type('Stop so you can check', 'always');
    await waitFor(() => expect(patches).toHaveLength(2));
    await act(async () => { runUndo(); await new Promise((r) => setTimeout(r, 100)); });
    expect(patches).toEqual([{ applyStop: 'never' }, { applyStop: 'always' }]);
  });

  it('switching off Stop on every page sends applyReviewAt end', async () => {
    const patches = await open();
    fireEvent.click(screen.getByRole('switch', { name: 'Stop on every page' }));
    await waitFor(() => expect(patches).toEqual([{ applyReviewAt: 'end' }]));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Stop on every page' }).getAttribute('aria-checked')).toBe('false'));
  });

  it('a refused choice says so on its line and goes back to the saved one', async () => {
    await open({}, () => HttpResponse.json({ message: 'boom.' }, { status: 500 }));
    type('Stop so you can check', 'always');
    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't save. Your choice was undone.");
    expect(field('Stop so you can check').value).toBe('unsure');
  });

  it('the minutes wait for Save; a refusal shows on the field, named and invalid, and what you typed stays', async () => {
    const patches = await open({}, (b) => (b.applyKeepOpenMin === 0 ? HttpResponse.json({ message: 'applyKeepOpenMin: Enter a whole number of minutes from 1 to 120.' }, { status: 400 }) : undefined));
    type(MINUTES, '0');
    fireEvent.blur(field(MINUTES));
    expect(patches).toEqual([]);
    save();
    expect((await screen.findByRole('alert')).textContent).toBe('Enter a whole number of minutes from 1 to 120.');
    expect([field(MINUTES).value, field(MINUTES).getAttribute('aria-invalid')]).toEqual(['0', 'true']);
    expect(screen.getByRole('spinbutton', { name: MINUTES, description: /not submitted\.\s*Enter a whole number/ })).toBe(field(MINUTES));
    type(MINUTES, '25');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.keyDown(field(MINUTES), { key: 'Enter' });
    await waitFor(() => expect(bar()).toBeNull());
    expect(patches).toEqual([{ applyKeepOpenMin: 0 }, { applyKeepOpenMin: 25 }]);
    expect(field(MINUTES).value).toBe('25');
  });

  it('a failure that is not the number marks no field and shows in the Save bar', async () => {
    await open({}, () => HttpResponse.json({ message: 'nope.' }, { status: 500 }));
    type(MINUTES, '20');
    save();
    expect((await screen.findByRole('alert')).closest('[role="region"]')).toBe(bar());
    expect(field(MINUTES).hasAttribute('aria-invalid')).toBe(false);
  });

  it('minutes typed back to the saved value leave nothing to save', async () => {
    await open();
    type(MINUTES, '9');
    expect(bar()).toBeTruthy();
    type(MINUTES, '10');
    expect(bar()).toBeNull();
  });
});

describe('Application details', () => {
  it.each([
    [400, 'apply.email: Too big: expected string to have <=300 characters', 'Email'],
    [400, 'apply.gender: Invalid option', 'Gender'],
    [400, 'apply.nope: not a field here', null],
    [400, 'Something else', null],
    [500, 'apply.email: Internal server error', null],
  ])('PR1: a save refused (%s, %s) names the field after "apply.", and no other', async (status, message, label) => {
    await open({ apply: { fullName: 'Alex', email: 'a@x.test', basicsConfirmed: true } }, () => HttpResponse.json({ message }, { status }));
    type('City', 'Oslo');
    save();
    const alert = await screen.findByRole('alert');
    const marked = ['Full name', 'Email', 'Phone', 'City', 'Gender'].map(field).filter((f) => f.getAttribute('aria-invalid') === 'true');
    expect(marked).toHaveLength(label ? 1 : 0);
    if (label) {
      expect(marked[0]).toBe(field(label));
      expect(marked[0].getAttribute('aria-describedby')).toBe(alert.id);
      type(label, label === 'Gender' ? 'Male' : 'b@x.test'); // the refusal was about the old text
      expect(marked[0].hasAttribute('aria-invalid')).toBe(false);
    }
  });

  it.each([
    ['apply.earliestStart: Too big: expected string to have <=300 characters', 'Earliest start', 'Earliest start: at most 300 characters.'],
    ['apply.gender: Invalid option: expected one of "Male"|"Female"', 'Gender', 'Gender: that value was not accepted.'],
  ])('a refused detail is told in plain words (%s)', async (message, label, words) => {
    await open({}, () => HttpResponse.json({ message }, { status: 400 }));
    type('City', 'Oslo');
    save();
    expect((await screen.findByRole('alert')).textContent).toBe(words);
    expect(screen.getByLabelText(label).getAttribute('aria-invalid')).toBe('true');
  });

  it('after a Save focus stays with the part typed in, not at the top of the page', async () => {
    await open();
    type(MINUTES, '20');
    const button = screen.getByRole('button', { name: 'Save' });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Apply for me' })));
  });

  const kept = { apply: { fullName: 'Alex Rivera', email: 'a@x.test', authorizedUs: 'Yes', gender: 'Male', basicsConfirmed: true } };

  it('shows the kept details, each named by its label; a select with no value reads Not set', async () => {
    await open(kept);
    expect((screen.getByRole('textbox', { name: 'Full name' }) as HTMLInputElement).value).toBe('Alex Rivera');
    expect(field('Authorized to work in the US').value).toBe('Yes');
    const sponsor = screen.getByRole('combobox', { name: 'Needs visa sponsorship' }) as HTMLSelectElement;
    expect(sponsor.value).toBe('');
    expect([...sponsor.options].map((o) => o.text)).toEqual(['Not set', 'No, now or later', 'Yes']);
    expect(screen.getByText('cv.pdf')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Saved answers' }).getAttribute('href')).toBe('#saved-answers');
  });

  it('Save sends only what was changed, trimmed, with null for Not set and blank; one click sends one PATCH', async () => {
    const patches = await open(kept);
    type('Gender', '');
    type('Email', '  ');
    type('City', ' Austin, TX ');
    type('Veteran status', 'I am a protected veteran');
    save();
    fireEvent.click(screen.getByRole('button', { name: /^Sav/ }));
    await waitFor(() => expect(bar()).toBeNull());
    expect(patches).toEqual([{ apply: { gender: null, email: null, city: 'Austin, TX', veteran: 'I am a protected veteran' } }]);
  });

  it('a newer profile (the basics card saved) updates the fields you did not touch and keeps the ones you are editing', async () => {
    const qc = testQueryClient();
    const p = profile(kept) as never;
    const { rerender } = render(<QueryClientProvider client={qc}><ApplicationDetails p={p} /></QueryClientProvider>);
    type('Phone', '555');
    const newer = profile({ apply: { fullName: 'Alex R.', email: 'new@x.test', phone: '999', city: 'Austin', authorizedUs: 'Yes' } }) as never;
    rerender(<QueryClientProvider client={qc}><ApplicationDetails p={newer} /></QueryClientProvider>);
    expect([field('Email').value, field('City').value, field('Full name').value, field('Phone').value, field('Gender').value]).toEqual(['new@x.test', 'Austin', 'Alex R.', '555', '']);
  });

  it('leaving with typed details asks; Save there sends them, Discard drops them', async () => {
    const patches = await open(kept);
    type('Phone', '555');
    const gone = vi.fn();
    act(() => leave(gone));
    expect(screen.getByRole('dialog').textContent).toContain('Application answers changes are not saved.');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(gone).toHaveBeenCalledOnce());
    expect(patches).toEqual([{ apply: { phone: '555' } }]);
    type('Phone', '666');
    act(() => leave(gone));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));
    expect(gone).toHaveBeenCalledTimes(2);
    expect(field('Phone').value).toBe('555');
  });
});

describe('SavedAnswers', () => {
  const a = (id: number, o: Partial<SavedAnswer> = {}): SavedAnswer => ({ id, key: `q${id}`, question: `Question ${id}?`, answer: `Answer ${id}`, uses: 0, lastUsedOn: null, secret: false, ...o });
  const serveAnswers = (rows: SavedAnswer[]) => {
    const hits: { method: string; path: string; body: unknown }[] = [];
    const rec = async ({ request }: { request: Request }) => {
      const body = request.method === 'DELETE' ? null : await request.json();
      hits.push({ method: request.method, path: new URL(request.url).pathname, body });
      return request.method === 'DELETE' ? new HttpResponse(null, { status: 204 }) : HttpResponse.json(a(9, body as Partial<SavedAnswer>));
    };
    server.use(
      http.get('*/api/apply/answers', () => HttpResponse.json(rows)),
      http.post('*/api/apply/answers', rec),
      http.patch('*/api/apply/answers/:id', rec),
      http.delete('*/api/apply/answers/:id', rec),
    );
    return hits;
  };

  it('empty: says how answers get here', async () => {
    serveAnswers([]);
    renderWithClient(<SavedAnswers />);
    expect(await screen.findByText('No saved answers yet. When the agent asks you something on a form, tick Remember for next time.')).toBeTruthy();
  });

  it('rows: question, use count with the last company, answer; a secret one says it fills only the same question and never goes to the AI', async () => {
    serveAnswers([a(1, { uses: 4, lastUsedOn: 'Northwind Robotics' }), a(2, { uses: 1 }), a(3, { question: 'Social Security Number', secret: true })]);
    renderWithClient(<SavedAnswers />);
    const rows = await screen.findAllByRole('listitem');
    expect(within(rows[0]).getByText('Used 4 times · last Northwind Robotics')).toBeTruthy();
    expect(within(rows[0]).getByText('Answer 1')).toBeTruthy();
    expect(within(rows[1]).getByText('Used 1 time')).toBeTruthy();
    expect(within(rows[2]).getByText('Used 0 times')).toBeTruthy();
    const secret = 'Looks secret: it fills only a question worded the same way, is never sent to the AI, and shows as (hidden) in records.';
    expect(within(rows[2]).getByText(secret)).toBeTruthy();
    expect(within(rows[0]).queryByText(secret)).toBeNull();
  });

  it('Apply for me off: the empty line and the secret note do not name the agent or filling', async () => {
    server.use(http.get('*/api/apply', () => HttpResponse.json({ now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled: false })));
    serveAnswers([a(3, { question: 'Social Security Number', secret: true })]);
    const { unmount } = renderWithClient(<SavedAnswers />);
    expect(await screen.findByText('Looks secret: it is never sent to the AI, and shows as (hidden) in records.')).toBeTruthy();
    unmount();
    serveAnswers([]);
    renderWithClient(<SavedAnswers />);
    expect(await screen.findByText('No saved answers yet.')).toBeTruthy();
  });

  it('a secret answer shows as (hidden) until Show; Hide hides it again; Edit reveals it in the field', async () => {
    serveAnswers([a(3, { question: 'Social Security Number', answer: '078-05-1120', secret: true })]);
    renderWithClient(<SavedAnswers />);
    expect(await screen.findByText('(hidden)')).toBeTruthy();
    expect(screen.queryByText('078-05-1120')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show answer to Social Security Number' }));
    expect(screen.getByText('078-05-1120')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide answer to Social Security Number' }));
    expect(screen.queryByText('078-05-1120')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Social Security Number' }));
    expect((screen.getByRole('textbox', { name: 'Answer' }) as HTMLTextAreaElement).value).toBe('078-05-1120');
    expect(screen.getByRole('textbox', { name: 'Question' })).toBeTruthy(); // named by the label alone
  });

  it.each([
    [400, 'question: Write a question with some words in it.', 'true', null],
    [400, 'answer: Too big.', null, 'true'],
    [400, 'Unexpected thing.', null, null], // a 400 naming neither field marks neither
    [409, 'You already saved an answer to that question.', 'true', null], // the duplicate is the typed question's fault, not the answer's
    [500, 'Internal server error', null, null],
  ])('F9: a failed save (%s, %s) is in the description of both fields; each is invalid only when its own text was refused', async (status, message, qInvalid, aInvalid) => {
    serveAnswers([]);
    server.use(http.post('*/api/apply/answers', () => HttpResponse.json({ message }, { status })));
    renderWithClient(<SavedAnswers />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add an answer' }));
    const q = screen.getByRole('textbox', { name: 'Question' });
    const ans = screen.getByRole('textbox', { name: 'Answer' });
    expect(q.hasAttribute('aria-describedby')).toBe(false);
    expect([q.hasAttribute('maxlength'), ans.hasAttribute('maxlength')]).toEqual([false, false]); // the server counts characters, maxlength counts UTF-16 units: it would trim emoji
    fireEvent.change(q, { target: { value: 'Pronouns?' } });
    fireEvent.change(ans, { target: { value: 'she/her' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('textbox', { name: 'Question', description: message })).toBe(q);
    expect(screen.getByRole('textbox', { name: 'Answer', description: message })).toBe(ans);
    expect(q.getAttribute('aria-invalid')).toBe(qInvalid);
    expect(ans.getAttribute('aria-invalid')).toBe(aInvalid);
  });

  it('Add an answer POSTs the trimmed question and answer once; Save stays off while either is blank', async () => {
    const hits = serveAnswers([]);
    renderWithClient(<SavedAnswers />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add an answer' }));
    const save = screen.getByRole('button', { name: 'Save answer' }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: ' Pronouns ' } });
    expect(save.getAttribute('aria-disabled')).toBe('true');
    fireEvent.change(screen.getByLabelText('Answer'), { target: { value: ' they/them ' } });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByLabelText('Question')).toBeNull());
    expect(hits).toEqual([{ method: 'POST', path: '/api/apply/answers', body: { question: 'Pronouns', answer: 'they/them' } }]);
  });

  it('a refused add keeps the form open with the error inline', async () => {
    serveAnswers([]);
    server.use(http.post('*/api/apply/answers', () => HttpResponse.json({ message: 'question: Write a question with some words in it.' }, { status: 400 })));
    renderWithClient(<SavedAnswers />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add an answer' }));
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: '***' } });
    fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    expect((await screen.findByRole('alert')).textContent).toBe('question: Write a question with some words in it.');
    expect((screen.getByLabelText('Question') as HTMLInputElement).value).toBe('***');
  });

  it('Edit PATCHes that row; Delete DELETEs that row; each once', async () => {
    const hits = serveAnswers([a(1), a(2)]);
    renderWithClient(<SavedAnswers />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Question 2?' }));
    expect((screen.getByLabelText('Answer') as HTMLTextAreaElement).value).toBe('Answer 2');
    fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'New' } });
    const save = screen.getByRole('button', { name: 'Save answer' });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByLabelText('Answer')).toBeNull());
    const del = screen.getByRole('button', { name: 'Delete Question 1?' });
    fireEvent.click(del);
    fireEvent.click(del);
    await waitFor(() => expect(hits).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 50));
    expect(hits).toEqual([
      { method: 'PATCH', path: '/api/apply/answers/2', body: { question: 'Question 2?', answer: 'New' } },
      { method: 'DELETE', path: '/api/apply/answers/1', body: null },
    ]);
  });

  it('Delete is taken back with Undo, which brings the same row back; focus goes to it', async () => {
    const hits = serveAnswers([a(1)]);
    server.use(http.post('*/api/apply/answers/:id/restore', ({ request }) => { hits.push({ method: 'POST', path: new URL(request.url).pathname, body: null }); return HttpResponse.json(a(1)); }));
    renderWithClient(<SavedAnswers />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Question 1?' }));
    await waitFor(() => expect(said('Deleted: Question 1?')).toBe(true));
    const t = spoken.getHistory().find((x) => 'title' in x && x.title === 'Deleted: Question 1?') as unknown as { action: { onClick: () => void } };
    t.action.onClick();
    await waitFor(() => expect(said('Brought back: Question 1?')).toBe(true));
    expect(hits.at(-1)).toEqual({ method: 'POST', path: '/api/apply/answers/1/restore', body: null });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('listitem')));
  });

  it('text typed in an answer asks before leaving; Cancel drops it and focus returns to what opened the form', async () => {
    serveAnswers([a(1)]);
    renderWithClient(<><SavedAnswers /><LeaveDialog /></>);
    const edit = await screen.findByRole('button', { name: 'Edit Question 1?' });
    edit.focus();
    fireEvent.click(edit);
    const gone = vi.fn();
    act(() => leave(gone));
    expect(gone).toHaveBeenCalledOnce(); // nothing typed: nothing asked
    fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'typed' } });
    act(() => leave(gone));
    expect(screen.getByRole('dialog').textContent).toContain('Saved answer changes are not saved.');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Stay here' }));
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    cancel.focus();
    fireEvent.click(cancel);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Question 1?' }));
    act(() => leave(gone));
    expect(gone).toHaveBeenCalledTimes(2);
  });

  it('each form keeps its own text: a save that lands closes only its own, and a form left comes back with what was typed', async () => {
    serveAnswers([a(1), a(2)]);
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    server.use(http.patch('*/api/apply/answers/1', async () => { await gate; return HttpResponse.json(a(1)); }));
    const qc = testQueryClient();
    const view = () => render(<QueryClientProvider client={qc}><SavedAnswers /></QueryClientProvider>);
    const { unmount } = view();
    const box = (id: string) => document.getElementById(id) as HTMLTextAreaElement;
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Question 1?' }));
    fireEvent.change(box('answer-1-a'), { target: { value: 'one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit Question 2?' }));
    fireEvent.change(box('answer-2-a'), { target: { value: 'two, typed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add an answer' }));
    fireEvent.change(box('answer-new-q'), { target: { value: 'typed new' } });
    release();
    await waitFor(() => expect(box('answer-1-a')).toBeNull());
    expect([box('answer-2-a').value, box('answer-new-q').value]).toEqual(['two, typed', 'typed new']);
    unmount();
    view();
    await screen.findByRole('button', { name: 'Edit Question 1?' });
    expect([box('answer-2-a').value, box('answer-new-q').value]).toEqual(['two, typed', 'typed new']);
  });

  it('Save in the leave question with a field empty stays, says which, and puts focus in it', async () => {
    const hits = serveAnswers([]);
    renderWithClient(<><SavedAnswers /><LeaveDialog /></>);
    fireEvent.click(await screen.findByRole('button', { name: 'Add an answer' }));
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'Pronouns' } });
    const gone = vi.fn();
    act(() => leave(gone));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Answer')));
    expect(screen.getByRole('textbox', { name: 'Answer', description: 'Write the answer.' }).getAttribute('aria-invalid')).toBe('true');
    expect([gone.mock.calls.length, hits.length]).toEqual([0, 0]);
  });

  it('after a delete focus goes to the next row', async () => {
    let rows = [a(1), a(2), a(3)];
    server.use(http.get('*/api/apply/answers', () => HttpResponse.json(rows)), http.delete('*/api/apply/answers/2', () => { rows = [a(1), a(3)]; return new HttpResponse(null, { status: 204 }); }));
    renderWithClient(<SavedAnswers />);
    const del = await screen.findByRole('button', { name: 'Delete Question 2?' });
    del.focus();
    fireEvent.click(del);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText('Question 3?').closest('li')));
  });

  it('a refused Undo of a delete says so once, with Undo, which brings it back', async () => {
    serveAnswers([a(1)]);
    let tries = 0;
    server.use(http.post('*/api/apply/answers/1/restore', () => (++tries === 1 ? HttpResponse.json({ message: 'boom' }, { status: 500 }) : HttpResponse.json(a(1)))));
    renderWithClient(<SavedAnswers />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Question 1?' }));
    const toastNamed = (title: string) => spoken.getHistory().find((x) => 'title' in x && x.title === title) as unknown as { action: { label: string; onClick: () => void } };
    await waitFor(() => expect(toastNamed('Deleted: Question 1?')).toBeTruthy());
    toastNamed('Deleted: Question 1?').action.onClick();
    await waitFor(() => expect(toastNamed("Couldn't bring back: Question 1? boom")).toBeTruthy()); // the question's own mark ends it
    expect(toastNamed("Couldn't bring back: Question 1? boom").action.label).toBe('Undo');
    toastNamed("Couldn't bring back: Question 1? boom").action.onClick();
    await waitFor(() => expect(said('Brought back: Question 1?')).toBe(true));
  });

  it('after an Undo whose answer is slow, focus goes to the row that came back, not the heading', async () => {
    let rows = [a(1), a(2)];
    server.use(
      http.get('*/api/apply/answers', async () => { await new Promise((r) => setTimeout(r, 100)); return HttpResponse.json(rows); }),
      http.delete('*/api/apply/answers/1', () => { rows = [a(2)]; return new HttpResponse(null, { status: 204 }); }),
      http.post('*/api/apply/answers/1/restore', async () => { await new Promise((r) => setTimeout(r, 100)); rows = [a(1), a(2)]; return HttpResponse.json(a(1)); }),
    );
    renderWithClient(<section id="saved-answers"><h2 tabIndex={-1}>Saved answers</h2><SavedAnswers /></section>);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Question 1?' }));
    await waitFor(() => expect(screen.queryByText('Question 1?')).toBeNull());
    const t = [...spoken.getHistory()].reverse().find((x) => 'title' in x && x.title === 'Deleted: Question 1?') as unknown as { action: { onClick: () => void } };
    t.action.onClick();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText('Question 1?').closest('li')));
  });

  it('a refused edit keeps the form open with the error inline', async () => {
    serveAnswers([a(1), a(2)]);
    server.use(http.patch('*/api/apply/answers/:id', () => HttpResponse.json({ message: 'You already saved an answer to that question.' }, { status: 409 })));
    renderWithClient(<SavedAnswers />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Question 2?' }));
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'Question 1?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    expect((await screen.findByRole('alert')).textContent).toBe('You already saved an answer to that question.');
    expect(screen.getByLabelText('Question')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit Question 1?' }));
    expect(screen.queryByRole('alert')).toBeNull(); // a new form starts without the last one's error
  });
});

describe('a double press on a saved answer\'s Delete', () => {
  it('takes one row; after the wait the next goes, and a key press is never held', async () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    let rows = [1, 2, 3].map((id): SavedAnswer => ({ id, key: `q${id}`, question: `Question ${id}?`, answer: 'A', uses: 0, lastUsedOn: null, secret: false }));
    const gone: number[] = [];
    server.use(http.get('*/api/apply/answers', () => HttpResponse.json(rows)), http.delete('*/api/apply/answers/:id', ({ params }) => {
      gone.push(Number(params.id)); rows = rows.filter((r) => r.id !== Number(params.id)); return new HttpResponse(null, { status: 204 });
    }));
    const outline = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: outline });
    onTestFinished(() => { delete (HTMLElement.prototype as { animate?: unknown }).animate; });
    renderWithClient(<SavedAnswers />);
    const press = (id: number, detail: number) => fireEvent.click(screen.getByRole('button', { name: `Delete Question ${id}?` }), { detail });
    const left = (n: number) => waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(n));
    await screen.findByRole('button', { name: 'Delete Question 1?' });
    press(1, 1);
    await left(2);
    press(2, 1);
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(gone).toEqual([1]);
    expect(outline.mock.contexts).toEqual([screen.getByRole('button', { name: 'Delete Question 2?' })]); // the refusal shows
    now += 801;
    press(2, 1);
    await left(1);
    press(3, 0);
    await waitFor(() => expect(gone).toEqual([1, 2, 3]));
    vi.restoreAllMocks();
  });
});

describe('Voluntary questions', () => {
  const SW = 'Fill these questions for me';
  const FAILED = "Couldn't save the switch. Try again.";
  const sw = () => screen.getByRole('switch', { name: SW });
  const texts = (label: string) => [...(field(label) as unknown as HTMLSelectElement).options].map((o) => [o.value, o.text]);
  /** The switch at rest: a press now is taken. */
  const rests = (on: boolean) => waitFor(() => expect([sw().getAttribute('aria-checked'), sw().getAttribute('aria-disabled')]).toEqual([String(on), 'false']));
  const toasts = () => spoken.getHistory().filter((x) => x.title === `Saved: ${SW}`);
  const refuses = (failing: () => boolean) => (b: Body) => ((b.apply as Body | undefined)?.fillSelfId !== undefined && failing() ? new Response(null, { status: 500 }) : undefined);

  it('switch first with its two hint lines; eight rows; Decline to answer last in every list, stored values unchanged; the note', async () => {
    await open();
    expect(sw().getAttribute('aria-checked')).toBe('false');
    expect(sw().closest('section')!.querySelector('[role="switch"], select')).toBe(sw());
    expect(document.getElementById(sw().getAttribute('aria-describedby')!)!.textContent).toBe('Off: only gender, race, veteran and disability fill.Other wording? AI sees only that question, options, answer.');
    expect(['Gender', 'Race / ethnicity', 'Veteran status', 'Disability status', 'Hispanic or Latino', 'Pronouns', 'Sexual orientation', 'Transgender'].every((l) => field(l))).toBe(true);
    expect(texts('Gender')).toEqual([['', 'Not set'], ['Male', 'Male'], ['Female', 'Female'], ['Non-binary', 'Non-binary'], ['Decline to self-identify', 'Decline to answer']]);
    expect(texts('Disability status')).toEqual([['', 'Not set'], ['Yes', 'Yes'], ['No', 'No'], ['I do not wish to answer', 'Decline to answer']]);
    expect(texts('Pronouns').map(([, t]) => t)).toEqual(['Not set', 'He/him', 'She/her', 'They/them', 'Decline to answer']);
    for (const t of ['US forms ask these. You may decline.', '“Not set” questions are asked.', 'Form without “Decline to answer”?', 'Optional stays blank. Required is asked.']) expect(screen.getByText(t)).toBeTruthy();
  });

  it('the switch saves at once, alone; Undo only when turned on, with expect', async () => {
    const patches = await open();
    fireEvent.click(sw());
    await waitFor(() => expect(toasts()).toHaveLength(1));
    expect(patches).toEqual([{ apply: { fillSelfId: true } }]);
    expect(screen.getByText('Fills them in Apply for me and the extension.')).toBeTruthy();
    toasts()[0].action!.onClick();
    await waitFor(() => expect(patches[1]).toEqual({ apply: { fillSelfId: false }, expect: { apply: { fillSelfId: true } } }));
    await rests(false);
    fireEvent.click(sw());
    await waitFor(() => expect(toasts()).toHaveLength(2));
    expect(toasts()[1].action).toBeTruthy();
    await rests(true);
    fireEvent.click(sw()); // off: said with no Undo
    await waitFor(() => expect(toasts()).toHaveLength(3));
    expect(toasts()[2].action).toBeUndefined();
    expect(patches).toHaveLength(4);
  });

  it('a refused switch goes back, says so under the row, keeps focus; the next press clears it, and so does Save', async () => {
    let fail = true;
    await open({}, refuses(() => fail));
    sw().focus(); fireEvent.click(sw());
    const alert = await screen.findByText(FAILED);
    expect([alert.getAttribute('role'), sw().getAttribute('aria-describedby')]).toEqual(['alert', `apply-fillSelfId-h ${alert.id}`]);
    await rests(false);
    expect(document.activeElement).toBe(sw());
    fail = false; fireEvent.click(sw());
    await waitFor(() => expect(screen.queryByText(FAILED)).toBeNull());
    await rests(true);
    fail = true; fireEvent.click(sw());
    await screen.findByText(FAILED);
    type('Pronouns', 'She/her'); save();
    expect(screen.queryByText(FAILED)).toBeNull();
    await waitFor(() => expect(bar()).toBeNull());
  });

  it('I11: the switch and the Save bar never carry each other’s keys; Discard keeps the switch', async () => {
    const patches = await open();
    type('Pronouns', 'She/her');
    fireEvent.click(sw());
    await waitFor(() => expect(patches).toEqual([{ apply: { fillSelfId: true } }]));
    await rests(true);
    expect(bar()).toBeTruthy();
    const b = screen.getByRole('button', { name: 'Save' }); b.focus(); fireEvent.click(b);
    await waitFor(() => expect(patches).toEqual([{ apply: { fillSelfId: true } }, { apply: { pronouns: 'She/her' } }]));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Voluntary questions' })));
    type('Transgender', 'No'); fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect([sw().getAttribute('aria-checked'), field('Transgender').value]).toEqual(['true', '']);
  });

  it('I11: Save pressed while the switch is still saving sends only its own keys, and neither undoes the other', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => { release = r; });
    const patches = await open({}, async (b) => { if ((b.apply as Body).fillSelfId !== undefined) await held; return undefined; });
    type('Pronouns', 'She/her');
    fireEvent.click(sw());
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(sw().getAttribute('aria-checked')).toBe('true'); // the value being saved, while it is out
    fireEvent.click(sw()); // a press while it is out is ignored: no third body below
    save();
    release();
    await waitFor(() => expect(patches).toEqual([{ apply: { fillSelfId: true } }, { apply: { pronouns: 'She/her' } }]));
    await waitFor(() => expect(bar()).toBeNull());
    await rests(true);
    expect(field('Pronouns').value).toBe('She/her');
  });

  it.each([['its scroll pane', 'auto'], ['the page, with no pane around it', undefined]] as const)('the Save bar reserves its height in %s, and gives it back', async (_, overflowY) => {
    let fire: () => void = () => undefined;
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { fire = cb; } observe = vi.fn(); disconnect = vi.fn(); });
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(52);
    onTestFinished(() => { height.mockRestore(); vi.unstubAllGlobals(); });
    serveProfile();
    renderWithClient(<div data-testid="pane" style={{ overflowY }}><Page /></div>);
    const kept = () => (overflowY ? screen.getByTestId('pane') : document.documentElement).style.scrollPaddingBottom;
    await screen.findByRole('heading', { name: 'Apply for me' });
    type('Pronouns', 'She/her'); act(() => fire());
    expect(kept()).toBe('58px');
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(kept()).toBe('');
  });

  it('272: the Save bar moves its room to the box that scrolls in the other layout', async () => {
    let fire: () => void = () => undefined;
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { fire = cb; } observe = vi.fn(); disconnect = vi.fn(); });
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(52);
    // the phone layout, switchable: `set(v)` tells every listener, inside `act`
    const real = window.matchMedia;
    const heard = new Set<() => void>();
    let compact = false;
    window.matchMedia = ((q: string) => ({ ...real(q), media: q, get matches() { return q === COMPACT && compact; }, addEventListener: (_: string, f: () => void) => { if (q === COMPACT) heard.add(f); }, removeEventListener: (_: string, f: () => void) => heard.delete(f) })) as never;
    const set = (v: boolean) => act(() => { compact = v; heard.forEach((f) => f()); });
    onTestFinished(() => { height.mockRestore(); vi.unstubAllGlobals(); window.matchMedia = real; });
    serveProfile();
    renderWithClient(<div data-testid="outer" style={{ overflowY: 'auto' }}><div data-testid="inner"><Page /></div></div>);
    const room = () => [screen.getByTestId('outer').style.scrollPaddingBottom, screen.getByTestId('inner').style.scrollPaddingBottom];
    await screen.findByRole('heading', { name: 'Apply for me' });
    type('Pronouns', 'She/her'); act(() => fire());
    expect(room()).toEqual(['58px', '']);
    screen.getByTestId('inner').style.overflowY = 'auto';
    set(true); act(() => fire());
    expect(room()).toEqual(['', '58px']);
  });
});

describe('the resume applications get', () => {
  const says = () => screen.getByText(/^When a form asks for a resume/).textContent;
  // The upload may carry the general resume's own name: the server says which it is.
  it.each([
    ['uploaded', 'attaches your uploaded AD-Resume.pdf.'],
    ['general', 'attaches AD-Resume.pdf, your approved general resume.'],
  ])('Application details name the %s file, names being equal', async (applyResumeSource, words) => {
    await open({ resumeFile: 'AD-Resume.pdf', applyResume: 'AD-Resume.pdf', applyResumeSource });
    expect(says()).toContain(words);
  });

  it('with no file at all it says to upload one', async () => {
    await open({ resumeFile: null, applyResume: null, applyResumeSource: null });
    expect(says()).toContain('attaches your uploaded resume (none yet: upload one under Resume and preferences).');
  });
});
