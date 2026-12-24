import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { SavedAnswer } from '@jh/shared';
import { server } from '../../test/setup';
import { QueryClientProvider } from '@tanstack/react-query';
import { renderWithClient, testQueryClient } from '../../test/fixtures';
import { ApplySettings } from './ApplySettings';
import { ApplicationDetails } from './ApplicationDetails';
import { SavedAnswers } from './SavedAnswers';

const profile = (o: object = {}) => ({
  preferences: {}, resumeFile: 'cv.pdf', resumeImportedAt: 1, version: 1, staleCount: 0, unscoredCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false }, homeCity: null, useLearned: true,
  apply: {}, applyStop: 'unsure', applyReviewAt: 'page', applyKeepOpenMin: 10, toolCalls: 8, ...o,
});
/** Serves the profile and records every PUT body; `answer` may answer a PUT (else: 200, and the profile keeps the change). */
const serveProfile = (o: object = {}, answer?: (b: Record<string, unknown>) => Response | undefined) => {
  let p = profile(o);
  const puts: Record<string, unknown>[] = [];
  server.use(
    http.get('*/api/profile', () => HttpResponse.json(p)),
    http.put('*/api/profile', async ({ request }) => {
      const b = (await request.json()) as Record<string, unknown>;
      puts.push(b);
      const r = answer?.(b);
      if (r) return r;
      p = { ...p, ...b };
      return HttpResponse.json(p);
    }),
    // PATCH merges inside `apply`, null unsetting a field, as the server does.
    http.patch('*/api/profile', async ({ request }) => {
      const b = (await request.json()) as { apply: Record<string, unknown> };
      puts.push(b);
      const r = answer?.(b);
      if (r) return r;
      p = { ...p, apply: Object.fromEntries(Object.entries({ ...p.apply, ...b.apply }).filter(([, v]) => v !== null)) };
      return HttpResponse.json(p);
    }),
  );
  return puts;
};
const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement;

describe('ApplySettings', () => {
  it('shows the saved choices with their descriptions; the Never warning shows only under Never', async () => {
    serveProfile();
    renderWithClient(<ApplySettings />);
    expect(await screen.findByRole('heading', { name: 'Apply for me' })).toBeTruthy();
    expect(radio('Stop only when I answered something or the agent was unsure (default)').checked).toBe(true);
    expect(radio('Always stop and let me check').checked).toBe(false);
    expect(radio('Always stop and let me check').getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText('Every page is shown to you before it is sent.')).toBeTruthy();
    expect(screen.getByText(/still stops on the first application to an employer/)).toBeTruthy();
    expect(screen.queryByText(/Applications will be sent without you seeing them first/)).toBeNull();
    expect(radio('Check each page').checked).toBe(true);
    expect(screen.getByText('Some sites send each page as you go, so earlier pages may reach the employer before you check.')).toBeTruthy();
    expect((screen.getByLabelText('A stopped form stays open for') as HTMLInputElement).value).toBe('10');
  });

  it('picking Never shows the red warning and PUTs applyStop never, alone', async () => {
    const puts = serveProfile();
    renderWithClient(<ApplySettings />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Never stop, submit right away' }));
    expect(await screen.findByText('Applications will be sent without you seeing them first. A wrong answer cannot be taken back.')).toBeTruthy();
    await waitFor(() => expect(puts).toEqual([{ applyStop: 'never' }]));
    await waitFor(() => expect(radio('Never stop, submit right away').checked).toBe(true));
  });

  it('picking Check once, before Submit PUTs applyReviewAt end', async () => {
    const puts = serveProfile();
    renderWithClient(<ApplySettings />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Check once, before Submit' }));
    await waitFor(() => expect(puts).toEqual([{ applyReviewAt: 'end' }]));
    await waitFor(() => expect(radio('Check once, before Submit').checked).toBe(true));
  });

  it('a refused choice says so inline and goes back to the saved one', async () => {
    serveProfile({}, () => HttpResponse.json({ message: 'boom.' }, { status: 500 })); // one period, not two
    renderWithClient(<ApplySettings />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Always stop and let me check' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not save: boom. Your choice was undone.');
    expect(radio('Stop only when I answered something or the agent was unsure (default)').checked).toBe(true);
  });

  it('F9: the minutes box is described by the note and by the server refusal while it shows', async () => {
    const msg = 'applyKeepOpenMin: Enter a whole number of minutes from 1 to 120.';
    serveProfile({}, (b) => (b.applyKeepOpenMin === 0 ? HttpResponse.json({ message: msg }, { status: 400 }) : undefined));
    renderWithClient(<ApplySettings />);
    const input = await screen.findByLabelText('A stopped form stays open for');
    expect(input.getAttribute('aria-describedby')).toBe('keep-open-note'); // no error yet: the note only
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.blur(input);
    await screen.findByRole('alert');
    expect(screen.getByRole('spinbutton', { name: 'A stopped form stays open for', description: /^1 to 120\. .*not submitted\.\s*Enter a whole number of minutes from 1 to 120\.$/ })).toBe(input);
  });

  it.each([[400, 'true'], [500, null]])('R2: the minutes box is invalid only when the server refused the number (%s)', async (status, invalid) => {
    serveProfile({}, (b) => (b.applyKeepOpenMin === 0 ? HttpResponse.json({ message: 'applyKeepOpenMin: nope.' }, { status }) : undefined));
    renderWithClient(<ApplySettings />);
    const input = await screen.findByLabelText('A stopped form stays open for');
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.blur(input);
    await screen.findByRole('alert');
    expect(input.getAttribute('aria-invalid')).toBe(invalid);
    expect(input.getAttribute('aria-describedby')).toBe('keep-open-note keep-open-err'); // linked either way
  });

  it("minutes 0 shows the server's 400 inline and keeps what you typed; a good value saves on blur and clears it", async () => {
    const msg = 'applyKeepOpenMin: Enter a whole number of minutes from 1 to 120.';
    const puts = serveProfile({}, (b) => (b.applyKeepOpenMin === 0 ? HttpResponse.json({ message: msg }, { status: 400 }) : undefined));
    renderWithClient(<ApplySettings />);
    const input = (await screen.findByLabelText('A stopped form stays open for')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '0' } });
    expect(puts).toEqual([]); // typing alone sends nothing
    fireEvent.blur(input);
    expect((await screen.findByRole('alert')).textContent).toBe('Enter a whole number of minutes from 1 to 120.'); // without the field key
    expect(input.value).toBe('0');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    input.focus();
    fireEvent.change(input, { target: { value: '25' } });
    fireEvent.keyDown(input, { key: 'Enter' }); // Enter commits the same way (by leaving the field)
    expect(document.activeElement).not.toBe(input);
    await waitFor(() => expect(puts).toEqual([{ applyKeepOpenMin: 0 }, { applyKeepOpenMin: 25 }]));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(input.value).toBe('25');
  });

  it('while a choice saves it shows as picked, with its warning', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    serveProfile({}, () => undefined);
    server.use(http.put('*/api/profile', async () => { await held; return HttpResponse.json(profile({ applyStop: 'never' })); }));
    renderWithClient(<ApplySettings />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Never stop, submit right away' }));
    await waitFor(() => expect(radio('Never stop, submit right away').checked).toBe(true));
    expect(screen.getByText(/Applications will be sent without you seeing them first/)).toBeTruthy();
    release();
  });

  it('after a save the field shows what the server kept, not what you typed', async () => {
    let stored = 10;
    server.use(
      http.get('*/api/profile', () => HttpResponse.json(profile({ applyKeepOpenMin: stored }))),
      http.put('*/api/profile', () => { stored = 30; return HttpResponse.json(profile({ applyKeepOpenMin: stored })); }),
    );
    renderWithClient(<ApplySettings />);
    const input = (await screen.findByLabelText('A stopped form stays open for')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '25' } });
    fireEvent.blur(input);
    await waitFor(() => expect(input.value).toBe('30'));
  });

  it('leaving the minutes unchanged sends nothing', async () => {
    const puts = serveProfile();
    renderWithClient(<ApplySettings />);
    const input = await screen.findByLabelText('A stopped form stays open for');
    fireEvent.change(input, { target: { value: '9' } });
    fireEvent.change(input, { target: { value: '10' } }); // typed back to the saved value
    fireEvent.blur(input);
    fireEvent.blur(input);
    await new Promise((r) => setTimeout(r, 50));
    expect(puts).toEqual([]);
  });
});

describe('ApplicationDetails', () => {
  it.each([
    [400, 'apply.email: Too big: expected string to have <=300 characters', 'Email'],
    [400, 'apply.gender: Invalid option', 'Gender'],
    [400, 'apply.nope: not a field here', null],
    [400, 'Something else', null],
    [500, 'apply.email: Internal server error', null],
  ])('PR1: a save refused (%s, %s) names the field after "apply.", and no other', async (status, message, label) => {
    serveProfile({}, () => HttpResponse.json({ message }, { status }));
    renderWithClient(<ApplicationDetails p={profile({ apply: { fullName: 'Alex', email: 'a@x.test', basicsConfirmed: true } }) as never} />);
    fireEvent.change(screen.getByLabelText('City'), { target: { value: 'Oslo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    const marked = ['Full name', 'Email', 'Phone', 'City', 'Gender'].map((n) => screen.getByLabelText(n)).filter((f) => f.getAttribute('aria-invalid') === 'true');
    expect(marked).toHaveLength(label ? 1 : 0);
    if (label) {
      expect(marked[0]).toBe(screen.getByLabelText(label));
      expect(marked[0].getAttribute('aria-describedby')).toBe(alert.id);
      fireEvent.change(marked[0], { target: { value: label === 'Gender' ? 'Male' : 'b@x.test' } }); // the refusal was about the old text
      expect(marked[0].hasAttribute('aria-invalid')).toBe(false);
    }
  });

  const p = profile({ apply: { fullName: 'Alex Rivera', email: 'a@x.test', authorizedUs: 'Yes', gender: 'Male', basicsConfirmed: true } }) as never;

  it('shows the kept details; a select with no value reads Not set', () => {
    renderWithClient(<ApplicationDetails p={p} />);
    expect((screen.getByLabelText('Full name') as HTMLInputElement).value).toBe('Alex Rivera');
    expect((screen.getByLabelText('Authorized to work in the US') as HTMLSelectElement).value).toBe('Yes');
    const sponsor = screen.getByLabelText('Needs visa sponsorship') as HTMLSelectElement;
    expect(sponsor.value).toBe('');
    expect([...sponsor.options].map((o) => o.text)).toEqual(['No, now or later', 'Yes', 'Not set']);
    expect(screen.getByText('cv.pdf')).toBeTruthy();
  });

  it('Save sends the changed fields alone, Not set and blank as null, the rest trimmed; one click sends one PATCH', async () => {
    const puts = serveProfile();
    renderWithClient(<ApplicationDetails p={p} />);
    fireEvent.change(screen.getByLabelText('Gender'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: '  ' } });
    fireEvent.change(screen.getByLabelText('City'), { target: { value: ' Austin, TX ' } });
    fireEvent.change(screen.getByLabelText('Veteran status'), { target: { value: 'I am a protected veteran' } });
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(puts).toEqual([{ apply: { gender: null, email: null, city: 'Austin, TX', veteran: 'I am a protected veteran' } }]);
  });

  it('Save with name, email, phone and city all set confirms the basics; with one blank it keeps basicsConfirmed as it was', async () => {
    const puts = serveProfile();
    const { unmount } = renderWithClient(<ApplicationDetails p={profile({ apply: { fullName: 'Alex', email: 'a@x.test', phone: '1', city: 'Austin' } }) as never} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ apply: { basicsConfirmed: true } });
    unmount();
    renderWithClient(<ApplicationDetails p={profile({ apply: { fullName: 'Alex', email: 'a@x.test', phone: '1' } }) as never} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toEqual({ apply: {} });
  });

  it('a newer profile (the basics card saved) updates the fields you did not touch and keeps the ones you are editing', async () => {
    const qc = testQueryClient();
    const { rerender } = render(<QueryClientProvider client={qc}><ApplicationDetails p={p} /></QueryClientProvider>);
    fireEvent.change(screen.getByRole('textbox', { name: 'Phone' }), { target: { value: '555' } });
    const newer = profile({ apply: { fullName: 'Alex R.', email: 'new@x.test', phone: '999', city: 'Austin', authorizedUs: 'Yes', basicsConfirmed: true } }) as never;
    rerender(<QueryClientProvider client={qc}><ApplicationDetails p={newer} /></QueryClientProvider>);
    expect((screen.getByRole('textbox', { name: 'Email' }) as HTMLInputElement).value).toBe('new@x.test');
    expect((screen.getByRole('textbox', { name: 'City' }) as HTMLInputElement).value).toBe('Austin');
    expect((screen.getByRole('textbox', { name: 'Full name' }) as HTMLInputElement).value).toBe('Alex R.');
    expect((screen.getByRole('textbox', { name: 'Phone' }) as HTMLInputElement).value).toBe('555');
    expect((screen.getByRole('combobox', { name: 'Gender' }) as HTMLSelectElement).value).toBe(''); // cleared elsewhere, untouched here
    // Once saved, Phone follows the profile again.
    serveProfile();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved')).toBeTruthy();
    rerender(<QueryClientProvider client={qc}><ApplicationDetails p={profile({ apply: { phone: '777' } }) as never} /></QueryClientProvider>);
    expect((screen.getByRole('textbox', { name: 'Phone' }) as HTMLInputElement).value).toBe('777');
  });

  it('each field is named by its label alone, not its value', () => {
    renderWithClient(<ApplicationDetails p={p} />);
    expect(screen.getByRole('combobox', { name: 'Authorized to work in the US' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Gender' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Full name' })).toBeTruthy();
  });

  it('two pages open: a save keeps what the other page saved, also the second time', async () => {
    const opened = { fullName: 'Alex', email: 'a@x.test', city: 'Austin', gender: 'Male' };
    let stored: Record<string, unknown> = { ...opened };
    const merge = (b: { apply: Record<string, unknown> }) => Object.fromEntries(Object.entries({ ...stored, ...b.apply }).filter(([, v]) => v !== null));
    server.use(
      http.put('*/api/profile', async ({ request }) => { stored = ((await request.json()) as { apply: Record<string, unknown> }).apply; return HttpResponse.json(profile({ apply: stored })); }),
      http.patch('*/api/profile', async ({ request }) => { stored = merge((await request.json()) as { apply: Record<string, unknown> }); return HttpResponse.json(profile({ apply: stored })); }),
    );
    renderWithClient(<ApplicationDetails p={profile({ apply: opened }) as never} />);
    stored = { ...stored, email: 'new@x.test', phone: '999' }; // the other page
    fireEvent.change(screen.getByLabelText('City'), { target: { value: 'Oslo' } });
    fireEvent.change(screen.getByLabelText('Gender'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(stored).toEqual({ fullName: 'Alex', email: 'new@x.test', city: 'Oslo', phone: '999' });
    stored = { ...stored, city: 'Rome' }; // what this page saved is changed again elsewhere
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Alex R.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(stored).toMatchObject({ fullName: 'Alex R.' }));
    expect(stored).toMatchObject({ city: 'Rome', phone: '999' });
  });

  it('a refused Save shows the error inline', async () => {
    serveProfile({}, () => HttpResponse.json({ message: 'apply.email: Too big' }, { status: 400 }));
    renderWithClient(<ApplicationDetails p={p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe('apply.email: Too big');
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

  const answerBox = () => screen.getByLabelText('Answer') as HTMLTextAreaElement;
  const edit = (n: number) => fireEvent.click(screen.getByRole('button', { name: `Edit Question ${n}?` }));

  it('typed text is kept while another answer or a new one is open; Cancel drops it', async () => {
    serveAnswers([a(1), a(2)]);
    renderWithClient(<SavedAnswers />);
    await screen.findByRole('button', { name: 'Edit Question 1?' });
    fireEvent.click(screen.getByRole('button', { name: 'Add an answer' }));
    fireEvent.change(answerBox(), { target: { value: 'Half a new one' } });
    edit(1);
    fireEvent.change(answerBox(), { target: { value: 'Half an edit' } });
    edit(2);
    expect(answerBox().value).toBe('Answer 2');
    edit(1);
    expect(answerBox().value).toBe('Half an edit');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    edit(1);
    expect(answerBox().value).toBe('Answer 1');
    fireEvent.click(screen.getByRole('button', { name: 'Add an answer' }));
    expect(answerBox().value).toBe('Half a new one');
  });

  it.each([
    ['another form', () => edit(2), 'Answer 2'],
    ['more typing in its own', () => fireEvent.change(answerBox(), { target: { value: 'Typed since' } }), 'Typed since'],
  ])('a save that lands closes only its own form, not %s', async (_n, meanwhile, shown) => {
    serveAnswers([a(1), a(2)]);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let landed = false;
    server.use(http.patch('*/api/apply/answers/:id', async () => { await gate; landed = true; return HttpResponse.json(a(1)); }));
    renderWithClient(<SavedAnswers />);
    await screen.findByRole('button', { name: 'Edit Question 1?' });
    edit(1);
    fireEvent.change(answerBox(), { target: { value: 'Sent' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    meanwhile();
    release();
    await waitFor(() => expect(landed).toBe(true));
    await new Promise((r) => setTimeout(r, 100));
    expect(answerBox().value).toBe(shown);
  });
});
