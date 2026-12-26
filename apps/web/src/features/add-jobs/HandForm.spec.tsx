import { useState } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import type { CreateManualResult, ManualJobInput } from '@jh/shared';
import { useCreateManual, useJobs } from '../../api/hooks';
import { server } from '../../test/setup';
import { job, renderWithClient } from '../../test/fixtures';
import { EMPTY_DRAFT, HandForm, type HandDraft } from './HandForm';

const DATADOG = job(5, { company: 'Datadog', title: 'Senior Software Engineer', status: 'done', outcome: 'Abandoned', statusChangedAt: new Date(2026, 10, 20, 12).toISOString() });

const setup = (answer: (b: ManualJobInput) => CreateManualResult | Response | Promise<Response> = () => ({ created: { id: 42 } }), homeCity: string | null = null) => {
  const posts: ManualJobInput[] = [];
  server.use(
    http.post('*/api/jobs/manual', async ({ request }) => {
      const b = (await request.json()) as ManualJobInput;
      posts.push(b);
      const r = answer(b);
      return r instanceof Response || r instanceof Promise ? r : HttpResponse.json(r, { status: 201 });
    }),
    http.get('*/api/jobs', () => HttpResponse.json({ jobs: [] })),
  );
  const props = { onOpen: vi.fn(), onAdded: vi.fn(), onCancel: vi.fn() };
  function Host() {
    const [draft, setDraft] = useState<HandDraft>(EMPTY_DRAFT);
    return <HandForm create={useCreateManual()} draft={draft} onDraft={setDraft} homeCity={homeCity} {...props} />;
  }
  renderWithClient(<Host />);
  return { posts, ...props };
};
const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}`)) as HTMLInputElement;
const fill = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole('button', { name: /^(Save job|Try again)$/ }));
const saveBtn = () => screen.getByRole('button', { name: /^(Save job|Try again|Saving…)$/ }) as HTMLButtonElement;
const fillLinear = () => { fill('Company', 'Linear'); fill('Job title', 'Senior Product Engineer'); };
const sentence = () => screen.getByRole('alert').querySelector('p')!.textContent;

describe('HandForm', () => {
  it('the placeholders read as hints ("e.g. ..."), so none looks like a typed value', () => {
    setup();
    const hints = ['Company', 'Job title', 'Link to the post', 'Pay'].map((l) => (screen.getByLabelText(new RegExp(`^${l}`)) as HTMLInputElement).placeholder);
    expect(hints).toEqual(['e.g. Datadog', 'e.g. Senior Software Engineer', 'e.g. https://example.com/jobs/123', 'e.g. $177,000 - $284,000']);
    // The menu's own words.
    expect(screen.getByText('Without a link, the job has no Open post or Read the post again.')).toBeTruthy();
  });

  it('Company and Job title are announced as required; the optional fields are not', () => {
    setup();
    expect(['Company', 'Job title'].map((l) => field(l).getAttribute('aria-required'))).toEqual(['true', 'true']);
    expect(['Company', 'Job title'].map((l) => field(l).required)).toEqual([false, false]);
    expect(field('Place').hasAttribute('aria-required')).toBe(false);
    expect(field('Link to the post').hasAttribute('aria-required')).toBe(false);
  });

  it('blank company: says so under Company, focuses it, posts nothing', async () => {
    const { posts } = setup();
    fill('Job title', 'Senior Product Engineer');
    save();
    expect(field('Company').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Enter the company.').id).toBe(field('Company').getAttribute('aria-describedby'));
    expect(document.activeElement).toBe(field('Company'));
    await new Promise((r) => setTimeout(r, 30));
    expect(posts).toHaveLength(0);
  });

  it('blank (spaces only) title: says so under Job title, focuses it, posts nothing', async () => {
    const { posts } = setup();
    fill('Company', 'Linear');
    fill('Job title', '   ');
    save();
    expect(screen.getByText('Enter the job title. It is how you find this job later.').id).toBe(field('Job title').getAttribute('aria-describedby'));
    expect(document.activeElement).toBe(field('Job title'));
    expect(screen.queryByText('Enter the company.')).toBeNull();
    await new Promise((r) => setTimeout(r, 30));
    expect(posts).toHaveLength(0);
  });

  it('a link that is not a job link says so under Link, posts nothing', async () => {
    const { posts } = setup();
    fillLinear();
    fill('Link to the post', 'not a url');
    save();
    expect(screen.getByText('Not a job link').id).toBe(field('Link to the post').getAttribute('aria-describedby'));
    expect(document.activeElement).toBe(field('Link to the post'));
    await new Promise((r) => setTimeout(r, 30));
    expect(posts).toHaveLength(0);
  });

  it('typing in a field with an error clears that error', () => {
    setup();
    save();
    fill('Company', 'L');
    expect(screen.queryByText('Enter the company.')).toBeNull();
    expect(screen.getByText('Enter the job title. It is how you find this job later.')).toBeTruthy();
  });

  it('posts what was typed, trimmed, without a work mode when Not sure; reports the id and never opens it (I10)', async () => {
    const { posts, onAdded, onOpen } = setup();
    fill('Company', '  Linear ');
    fill('Job title', 'Senior Product Engineer');
    fill('Link to the post', 'https://linear.app/careers/x');
    fill('Place', 'North America');
    fill('Pay', '$150,000');
    fill('Description', 'Build Linear.');
    fill('Notes', 'Referral from Maya.');
    save();
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(42));
    expect(posts).toEqual([{ company: 'Linear', title: 'Senior Product Engineer', url: 'https://linear.app/careers/x', location: 'North America', salary: '$150,000', description: 'Build Linear.', notes: 'Referral from Maya.' }]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('blank optional fields are left out; a picked work mode is sent', async () => {
    const { posts, onAdded } = setup();
    fillLinear();
    fill('Work mode', 'Remote');
    save();
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    expect(posts).toEqual([{ company: 'Linear', title: 'Senior Product Engineer', workMode: 'Remote' }]);
  });

  it('On-site posts Onsite', async () => {
    const { posts, onAdded } = setup();
    fillLinear();
    expect(within(field('Work mode')).getByRole('option', { name: 'On-site' })).toBeTruthy();
    fill('Work mode', 'Onsite');
    save();
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    expect(posts[0].workMode).toBe('Onsite');
  });

  it('saving: Saving…, every field read-only and focus kept; a second press before the answer sends nothing (I12)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { posts, onAdded } = setup(() => gate.then(() => HttpResponse.json({ created: { id: 42 } }, { status: 201 })));
    fillLinear();
    const btn = saveBtn();
    act(() => { btn.click(); btn.click(); }); // one batch: the second press lands before a render could disable the button
    await screen.findByRole('button', { name: 'Saving…' });
    for (const l of ['Company', 'Job title', 'Link to the post', 'Place', 'Pay', 'Description', 'Notes']) expect([field(l).readOnly, field(l).matches(':disabled')]).toEqual([true, false]);
    expect(field('Work mode').getAttribute('aria-disabled')).toBe('true');
    fill('Company', 'Typed during the save');
    expect(field('Company').value).toBe('Linear');
    for (const name of ['Cancel', 'Saving…']) expect([screen.getByRole('button', { name }).getAttribute('aria-disabled'), screen.getByRole('button', { name }).matches(':disabled')]).toEqual(['true', false]);
    release();
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(posts).toHaveLength(1);
  });

  describe('duplicate', () => {
    it('shows from the POST answer, without waiting for the list behind the dialog to refetch', async () => {
      let gets = 0;
      server.use(
        http.post('*/api/jobs/manual', () => HttpResponse.json({ duplicate: DATADOG, sameLink: false })),
        http.get('*/api/jobs', () => (++gets === 1 ? HttpResponse.json({ jobs: [], noProfile: false, rejected: [], line: 5 }) : new Promise<Response>(() => undefined))), // a refetch never answers
      );
      function Host() {
        const [draft, setDraft] = useState<HandDraft>(EMPTY_DRAFT);
        useJobs(); // the Inbox's list query, active behind the dialog
        return <HandForm create={useCreateManual()} draft={draft} onDraft={setDraft} onOpen={vi.fn()} onAdded={vi.fn()} onCancel={vi.fn()} />;
      }
      renderWithClient(<Host />);
      await waitFor(() => expect(gets).toBe(1));
      fill('Company', 'Datadog'); fill('Job title', 'Senior Software Engineer');
      save();
      await screen.findByRole('alert');
      expect(sentence()).toMatch(/^You already have this job: Datadog/);
      expect(gets).toBe(1); // nothing was created, so nothing refetched
    });

    it('names the job, its column, outcome and date; Save job stays disabled until a field changes', async () => {
      setup(() => ({ duplicate: DATADOG, sameLink: false }));
      fill('Company', 'Datadog'); fill('Job title', 'Senior Software Engineer');
      save();
      await screen.findByRole('alert');
      expect(sentence()).toBe('You already have this job: Datadog · Senior Software Engineer, in Finished (Abandoned) since Nov 20.');
      expect(screen.getByText('You already have this job:').tagName).toBe('STRONG');
      expect(document.activeElement).toBe(screen.getByRole('alert')); // the fields were disabled while saving, so focus had dropped
      expect(saveBtn().getAttribute('aria-disabled')).toBe('true');
      fill('Notes', 'x'); // not what the job was found by: the note stays
      expect(screen.getByRole('alert')).toBeTruthy();
      fill('Company', 'Datadog 2');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(saveBtn().getAttribute('aria-disabled')).toBe(null);
    });

    it('Add anyway posts again with anyway: true and reports the id', async () => {
      const { posts, onAdded } = setup((b) => (b.anyway ? { created: { id: 43 } } : { duplicate: DATADOG, sameLink: false }));
      fill('Company', 'Datadog'); fill('Job title', 'Senior Software Engineer');
      save();
      fireEvent.click(await screen.findByRole('button', { name: 'Add anyway' }));
      await waitFor(() => expect(onAdded).toHaveBeenCalledWith(43));
      expect(posts[1]).toEqual({ ...posts[0], anyway: true });
      expect(posts[0].anyway).toBeUndefined();
    });

    // The fieldset[disabled] disables Cancel and Save job natively while the save is out; each also reads as inert (aria-disabled) and does nothing when pressed.
    it('while the save is in flight Cancel and Save job do nothing and Save job reads Saving…', async () => {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      const { posts, onCancel } = setup((b) => (b.anyway ? held.then(() => HttpResponse.json({ created: { id: 43 } }, { status: 201 })) : { duplicate: DATADOG, sameLink: false }));
      fill('Company', 'Datadog'); fill('Job title', 'Senior Software Engineer');
      save();
      fireEvent.click(await screen.findByRole('button', { name: 'Add anyway' }));
      await waitFor(() => expect(posts).toHaveLength(2));
      expect(document.activeElement).toBe(saveBtn()); // the pressed button went with its note
      // Open it and Add anyway are unmounted while a save is out (a new save clears the duplicate answer), so only these two can be pressed.
      for (const name of ['Cancel', 'Saving…']) expect(screen.getByRole('button', { name }).getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      fireEvent.click(screen.getByRole('button', { name: 'Saving…' }));
      expect(onCancel).not.toHaveBeenCalled();
      expect(posts).toHaveLength(2);
      release();
    });

    it('a changed link drops the note, as a company or title does', async () => {
      setup(() => ({ duplicate: DATADOG, sameLink: false }));
      fillLinear();
      save();
      await screen.findByRole('alert');
      fill('Link to the post', 'https://jobs.test/other');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('Open it opens the matched job', async () => {
      const { onOpen, onAdded } = setup(() => ({ duplicate: DATADOG, sameLink: false }));
      fill('Company', 'Datadog'); fill('Job title', 'Senior Software Engineer');
      save();
      fireEvent.click(await screen.findByRole('button', { name: 'Open it' }));
      expect(onOpen).toHaveBeenCalledWith(5);
      expect(onAdded).not.toHaveBeenCalled();
    });

    it('the same link offers no Add anyway', async () => {
      setup(() => ({ duplicate: DATADOG, sameLink: true }));
      fillLinear();
      save();
      await screen.findByRole('button', { name: 'Open it' });
      expect(screen.queryByRole('button', { name: 'Add anyway' })).toBeNull();
    });

    it('a hostile company and title read as typed', async () => {
      setup(() => ({ duplicate: { ...DATADOG, company: '-<b>A</b> $x | [y] *', title: 'Eng\nineer' }, sameLink: false }));
      fillLinear();
      save();
      await screen.findByRole('alert');
      expect(sentence()).toBe('You already have this job: -<b>A</b> $x | [y] * · Eng\nineer, in Finished (Abandoned) since Nov 20.');
      expect(screen.getByRole('alert').querySelector('b')).toBeNull();
    });

    it('an archived match reads archived', async () => {
      setup(() => ({ duplicate: { ...DATADOG, archived: true }, sameLink: false }));
      fillLinear();
      save();
      await screen.findByRole('alert');
      expect(sentence()).toBe('You already have this job: Datadog · Senior Software Engineer, archived.');
    });

    it('a match with no company or title yet reads by its link', async () => {
      setup(() => ({ duplicate: { ...DATADOG, company: null, title: null, url: 'https://jobs.test/a?x=1', status: 'ingested', outcome: null }, sameLink: true }));
      fillLinear();
      save();
      await screen.findByRole('alert');
      expect(sentence()).toBe('You already have this job: jobs.test/a, in To decide since Nov 20.');
    });
  });

  describe('errors', () => {
    it('no answer from the server: the agreed copy, Try again, what was typed kept', async () => {
      const { onAdded } = setup(() => HttpResponse.error());
      fillLinear();
      fill('Notes', 'keep me');
      save();
      expect((await screen.findByRole('alert')).textContent).toBe("Couldn't save the job: it did not go through. What you typed is kept.");
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
      expect(field('Company').value).toBe('Linear');
      expect(document.activeElement).toBe(screen.getByRole('alert'));
      expect(field('Notes').value).toBe('keep me');
      expect(onAdded).not.toHaveBeenCalled();
    });

    it('a 500 is not a reason the server gave: the agreed copy', async () => {
      setup(() => HttpResponse.json({ message: 'Internal server error' }, { status: 500 }));
      fillLinear();
      save();
      expect((await screen.findByRole('alert')).textContent).toBe("Couldn't save the job: it did not go through. What you typed is kept.");
    });

    it('a 4xx with no reason of its own reads as one sentence, not a capital after the colon', async () => {
      setup(() => new HttpResponse('', { status: 400 }));
      fillLinear();
      save();
      expect((await screen.findByRole('alert')).textContent).toBe("Couldn't save the job: the request didn't go through. What you typed is kept.");
    });

    it.each([
      ['LinkedIn links are read one at a time.', 'LinkedIn links are read one at a time'],
      ['Stripe is already in your list.', 'Stripe is already in your list'],
      ['Title is too long.', 'Title is too long'],
      ['Is that a job post?', 'Is that a job post'],
    ])("the server's own reason keeps its first letter: %s", async (message, shown) => {
      setup(() => HttpResponse.json({ message }, { status: 409 }));
      fillLinear();
      save();
      expect((await screen.findByRole('alert')).textContent).toBe(`Couldn't save the job: ${shown}. What you typed is kept.`);
    });

    it('a 400 shows the inline error and no toast', async () => {
      const toasted = vi.spyOn(toast, 'error');
      try {
        setup(() => HttpResponse.json({ message: 'title: Too big.' }, { status: 400 }));
        fillLinear();
        save();
        await screen.findByRole('alert');
        expect(toasted).not.toHaveBeenCalled();
      } finally { toasted.mockRestore(); }
    });

    it('a 400 shows the server message, its full stop dropped', async () => {
      setup(() => HttpResponse.json({ message: 'title: Too big.' }, { status: 400 }));
      fillLinear();
      save();
      expect((await screen.findByRole('alert')).textContent).toBe("Couldn't save the job: title: Too big. What you typed is kept.");
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
      expect(field('Job title').value).toBe('Senior Product Engineer');
    });

    it('Try again posts again', async () => {
      let n = 0;
      const { onAdded } = setup(() => (n++ ? HttpResponse.json({ created: { id: 7 } }, { status: 201 }) : HttpResponse.error()));
      fillLinear();
      save();
      fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(onAdded).toHaveBeenCalledWith(7));
    });
  });

  describe('salary', () => {
    it('shows the hint until the typed salary reads differently on the card', () => {
      setup();
      const hint = 'Type it as posted; the card shows it short, like $177K/yr - $284K/yr.';
      expect(screen.getByText(hint)).toBeTruthy();
      fill('Pay', 'USD $127,800.00 - USD $339,000.00 /Yr');
      expect(screen.getByText('On the card: $128K/yr - $339K/yr').id).toBe(field('Pay').getAttribute('aria-describedby'));
      fill('Pay', 'Competitive');
      expect(screen.getByText(hint)).toBeTruthy();
    });
  });

  it('Cancel reports cancel', () => {
    const { onCancel } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
  });

  it('inputs are bounded by the shared limits', () => {
    setup();
    expect(field('Company').maxLength).toBe(200);
    expect(field('Link to the post').maxLength).toBe(2000);
    expect(field('Pay').maxLength).toBe(500);
    expect(field('Notes').maxLength).toBe(50_000);
  });
});
