import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import { copy, type HistoryItem, type JobRef } from '@jh/shared';
import { MessageBar } from '@/features/shell/MessageBar';
import { server } from '../../test/setup';
import { useJobs } from '@/api/hooks';
import { shortDate } from '@/lib/format';
import type { JobSummary } from '@jh/shared';
import { job, renderWithClient, testQueryClient } from '../../test/fixtures';
import { SimilarNote } from './SimilarNote';
import { DuplicateNote, eventDot, historyLine, paren } from './DuplicateNote';

const DEC4 = new Date(2026, 11, 4, 12).toISOString();
const DEC16 = new Date(2026, 11, 16, 12).toISOString();
const ref = (o: Partial<JobRef> = {}): JobRef => ({ id: 99, company: 'Zillow', companySource: 'post', via: [], url: 'https://x.test/99', status: 'done', archived: false, title: 'Senior SDE', history: [{ kind: 'applied', at: DEC4 }], ...o });
// The summary's `moved`: the AI's move of job 1 (the job under test), its event and confidence.
const moved = (confidence = 92) => ({ moved: { eventId: 10, confidence } });
const calls: { url: string; body: unknown }[] = [];
const show = (o = {}, profile?: { enabled: boolean; min: number }, detail = false) => {
  const qc = testQueryClient();
  if (profile) qc.setQueryData(['profile'], { dupAuto: profile });
  render(<QueryClientProvider client={qc}><DuplicateNote job={job(1, { status: 'done', outcome: 'Abandoned', duplicateOf: ref(), copyBlock: true, blockedBy: ref(), ...o })} onOpen={() => undefined} detail={detail} /><MessageBar /></QueryClientProvider>);
};
let refuse: string | null = null;
beforeEach(() => {
  refuse = null;
  calls.length = 0; toast.dismiss();
  server.use(
    http.post('*/api/jobs/:id/same', ({ request }) => { calls.push({ url: new URL(request.url).pathname, body: null }); return HttpResponse.json({ eventId: 77 }); }),
    http.post('*/api/jobs/:id/status/undo', async ({ request }) => { calls.push({ url: new URL(request.url).pathname, body: await request.json() }); return HttpResponse.json({}); }),
    http.post('*/api/jobs/:id/not-duplicate', ({ request }) => { calls.push({ url: new URL(request.url).pathname, body: null }); return new HttpResponse(null, { status: 202 }); }),
    http.post('*/api/jobs/:id/duplicate-answer', async ({ request }) => { calls.push({ url: new URL(request.url).pathname, body: await request.json() }); return HttpResponse.json({}); }),
    http.post('*/api/jobs/:id/duplicate-answer/undo', async ({ request }) => {
      calls.push({ url: new URL(request.url).pathname, body: await request.json() });
      return refuse ? HttpResponse.json({ message: refuse }, { status: 400 }) : HttpResponse.json({});
    }),
    http.post('*/api/jobs/:id/apply-again', async ({ request }) => { calls.push({ url: new URL(request.url).pathname, body: await request.json() }); return new HttpResponse(null, { status: 202 }); }),
  );
});

describe('DuplicateNote on a copy the AI moved to Done', () => {
  it('says "Moved to Finished by the AI, 92% sure" with the other job and its state, and the two answers', async () => {
    show(moved());
    expect(screen.getByText('Moved to Finished by the AI, 92% sure.')).toBeTruthy();
    expect(screen.getByText(/Same job as/).textContent).toContain('Zillow - Senior SDE (you applied Dec 4)');
    expect(screen.queryByText(copy.copies.off)).toBeNull(); // the applied-copy block line is not shown on a moved copy
    expect(screen.queryByRole('button', { name: 'Apply anyway?' })).toBeNull();
  });

  it('an archived copy keeps its note but offers no answer: the server refuses an archived job (flagged path)', () => {
    show({ archived: true }); // flagged, not moved: Not the same job and Apply anyway are refused too
    expect(screen.getByText(new RegExp(copy.copies.lead))).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Different' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apply anyway?' })).toBeNull();
    cleanup();
    show({}); // the same copy not archived does offer them (the arm is live)
    expect(screen.getByRole('button', { name: 'Different' })).toBeTruthy();
  });

  it('an archived moved copy keeps "Moved to Finished by the AI, N% sure" but offers no answer', () => {
    show({ ...moved(), archived: true }, undefined, true);
    expect(screen.getByText('Moved to Finished by the AI, 92% sure.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Different' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Apply anyway?' })).toBeNull();
    cleanup();
    show(moved(), undefined, true); // not archived: the arm is live
    expect(screen.getByRole('button', { name: 'Different' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Apply anyway?' })).toBeTruthy();
  });

  it('Not the same job answers same:false for the move and toasts with an Undo that names the move', async () => {
    show(moved());
    fireEvent.click(screen.getByRole('button', { name: 'Different' }));
    const t = (await screen.findByText(copy.rejected.backToast('Co1'))).closest('[data-message-bar]') as HTMLElement;
    expect(calls).toEqual([{ url: '/api/jobs/1/duplicate-answer', body: { same: false, eventId: 10 } }]);
    fireEvent.click(within(t).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls[1]).toEqual({ url: '/api/jobs/1/duplicate-answer/undo', body: { eventId: 10 } }));
    expect(await screen.findByText(copy.rejected.undoBack('Co1'))).toBeTruthy(); // announced: the card is gone, so no status line says it
  });

  it('Apply anyway? (sheet only) on a moved copy answers same:true and says the AI was not marked wrong; a refused Undo shows the server message', async () => {
    show(moved(92), undefined, true);
    fireEvent.click(screen.getByRole('button', { name: 'Apply anyway?' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
    const t = (await screen.findByText(copy.rejected.sameAnywayToast('Co1'))).closest('[data-message-bar]') as HTMLElement;
    expect(calls).toEqual([{ url: '/api/jobs/1/duplicate-answer', body: { same: true, eventId: 10 } }]);
    refuse = copy.rejected.undoRefused;
    fireEvent.click(within(t).getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(`Couldn't undo the answer on Co1. ${copy.rejected.undoRefused}`)).toBeTruthy();
  });


  it('only for a copy whose summary names its move; any other keeps today\'s note', () => {
    show();
    expect(screen.queryByText(/Moved to Finished by the AI/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Different' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Apply anyway?' })).toBeTruthy();
  });

  it('a listed move whose job names no original keeps today\'s note (nothing to name)', () => {
    show({ ...moved(), duplicateOf: null });
    expect(screen.queryByText(/Moved to Finished by the AI/)).toBeNull();
    expect(screen.getByText(/Looks like the same role as/)).toBeTruthy();
  });

  it('a refusal toasts the server message', async () => {
    show(moved());
    server.use(http.post('*/api/jobs/:id/duplicate-answer', () => HttpResponse.json({ message: 'That copy was already answered.' }, { status: 400 })));
    fireEvent.click(screen.getByRole('button', { name: 'Different' }));
    expect(await screen.findByText('That copy was already answered.')).toBeTruthy();
  });

  it('hostile names are text', () => {
    const bad = '-A $1 | [x] *y*\nz <i>q</i>';
    show({ ...moved(), duplicateOf: ref({ company: bad, title: bad }) });
    expect(document.querySelector('i:not([aria-hidden])')).toBeNull();
    expect(screen.getByText(/Same job as/).textContent).toContain(`${bad} - ${bad}`);
  });
});

describe('DuplicateNote on a copy waiting for the user (Board card and sheet)', () => {
  const waiting = (o = {}, profile?: { enabled: boolean; min: number }, detail = false) => show({ status: 'initialized', stopped: true, score: null, matchedBy: 'ai', matchConfidence: 61, matchReason: 'Both lead teams.', ...o }, profile, detail);
  it('an unsure copy offers Same (filled) and Different, and Apply anyway? only in the sheet; they post for that job', async () => {
    waiting({}, { enabled: true, min: 85 });
    expect(screen.queryByRole('button', { name: 'Apply anyway?' })).toBeNull(); // the card has none
    cleanup();
    waiting({}, { enabled: true, min: 85 }, true);
    expect(screen.getByText(/^Not sure this is the same job as/)).toBeTruthy();
    const row = screen.getByRole('button', { name: 'Different' }).parentElement!;
    expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['Same', 'Different', 'Apply anyway?']);
    fireEvent.click(screen.getByRole('button', { name: 'Different' }));
    await waitFor(() => expect(calls).toEqual([{ url: '/api/jobs/1/not-duplicate', body: null }]));
    fireEvent.click(screen.getByRole('button', { name: 'Apply anyway?' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
    await waitFor(() => expect(calls[1]).toEqual({ url: '/api/jobs/1/apply-again', body: { on: true } }));
  });
  const line = { enabled: true, min: 85 };
  it('an archived copy keeps its note on every branch but offers no answer: the server says to restore it first', () => {
    const buttons = () => screen.queryAllByRole('button').filter((b) => !b.hasAttribute('tabindex')).map((b) => b.textContent);
    const arms: [string, object, RegExp][] = [
      ['waiting', { status: 'initialized', stopped: true, matchedBy: 'ai', matchConfidence: 61, matchReason: 'Both lead teams.' }, /the same job as/],
      ['waiting, review failed', { status: 'initialized', stopped: true, matchFailed: true }, new RegExp(copy.copies.failedThisCopy)],
      ['older copy-block, no job named', { duplicateOf: null, blockedBy: null }, new RegExp(copy.copies.off)],
      ['Apply anyway on, no job named', { duplicateOf: null, blockedBy: null, copyBlock: false, applyAgain: true }, new RegExp(copy.copies.overridden)],
      ['Apply anyway on, job named', { applyAgain: true }, new RegExp(copy.copies.overridden)],
    ];
    for (const [name, o, note] of arms) {
      show({ ...o });
      expect(buttons(), `${name}: live arm offers a button`).not.toEqual([]); // the arm is live without the archive
      cleanup();
      show({ ...o, archived: true });
      expect(document.body.textContent, name).toMatch(note);
      expect(buttons(), name).toEqual([]);
      cleanup();
    }
  });
  it('a same verdict at or over your line that still waits is never called unsure, and never "Below your"', () => {
    waiting({ matchConfidence: 90 }, line);
    const t = screen.getByText(/^Looks like the same job as/).textContent!;
    expect(t).toContain(', 90% sure.');
    expect(t).not.toMatch(/Below your|Not sure/);
    expect(screen.queryByText(/unsure/)).toBeNull();
  });
  it('a same verdict under your line says Below your N%; with the switch off or no profile it does not', () => {
    waiting({ matchConfidence: 61 }, line);
    expect(screen.getByText(/^Not sure this is the same job as/).textContent).toContain('Below your 85%, so it waits for you.');
    cleanup();
    waiting({ matchConfidence: 61 }, { enabled: false, min: 85 });
    expect(screen.getByText(/^Looks like the same job as/).textContent).not.toContain('Below');
  });
  it('the profile loading after the first render adds the Below sentence (the note subscribes to the cache)', async () => {
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><DuplicateNote job={job(1, { status: 'initialized', stopped: true, duplicateOf: ref(), matchedBy: 'ai', matchConfidence: 61 })} onOpen={() => undefined} /></QueryClientProvider>);
    expect(screen.getByText(/^Looks like the same job as/).textContent).not.toContain('Below');
    act(() => { qc.setQueryData(['profile'], { dupAuto: line }); });
    expect((await screen.findByText(/^Not sure this is the same job as/)).textContent).toContain('Below your 85%');
  });
  it('a different verdict on the exact original reads as the AI\'s reason with its confidence, not "Not sure"', () => {
    waiting({ matchVerdict: 'different', matchConfidence: 80, matchReason: 'Other team.' }, line);
    const t = screen.getByText(/^The AI thinks this is a different job than/).textContent!;
    expect(t).toContain(', 80% sure.');
    expect(t).not.toContain('Below your');
    expect(screen.getByText('Other team.')).toBeTruthy();
    expect(screen.queryByText(/Not sure/)).toBeNull();
  });
  it('an unsure verdict says Not sure with its confidence', () => {
    waiting({ matchVerdict: 'unsure', matchConfidence: 90 }, line);
    expect(screen.getByText(/^Not sure this is the same job as/).textContent).toContain(', 90% sure.');
  });
  it('a failed review offers Check again first, then both answers', async () => {
    waiting({ matchFailed: true });
    expect(screen.getByText("Couldn't check this copy.")).toBeTruthy();
    const row = screen.getByRole('button', { name: 'Check again' }).parentElement!;
    expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['Check again', 'Same', 'Different']);
    expect(screen.getByRole('button', { name: 'Same' }).className).not.toContain('bg-primary'); // outline once the review failed
  });
  it('an unreviewed waiting copy (no verdict, confidence or failure) offers Same and Different on the card, plus Apply anyway? in the sheet', () => {
    const btns = () => screen.getAllByRole('button').filter((b) => !b.hasAttribute('tabindex')).map((b) => b.textContent);
    show({ status: 'initialized', stopped: true, score: null, matchedBy: 'title' });
    expect(btns()).toEqual(['Same', 'Different']);
    cleanup();
    show({ status: 'initialized', stopped: true, score: null, matchedBy: 'title' }, undefined, true);
    expect(btns()).toEqual(['Same', 'Different', 'Apply anyway?']);
  });
  it('the card shows exactly Same and Different (Same in the default variant) and no Apply anyway?', () => {
    waiting({}, line);
    expect(screen.getAllByRole('button').filter((b) => !b.hasAttribute('tabindex')).map((b) => b.textContent)).toEqual(['Same', 'Different']);
    expect(screen.getByRole('button', { name: 'Same' }).className).toContain('bg-primary');
    expect(screen.getByRole('button', { name: 'Different' }).className).not.toContain('bg-primary');
  });
  it('Same posts jobs/<id>/same and its toast Undo posts status/undo with that event', async () => {
    waiting({}, line);
    fireEvent.click(screen.getByRole('button', { name: 'Same' }));
    const t = (await screen.findByText(copy.copies.sameToast('Co1'))).closest('[data-message-bar]') as HTMLElement;
    expect(calls).toEqual([{ url: '/api/jobs/1/same', body: null }]);
    fireEvent.click(within(t).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls[1]).toEqual({ url: '/api/jobs/1/status/undo', body: { eventId: 77 } }));
  });
  it('Different says so, and its Undo names the job it was flagged against', async () => {
    server.use(http.post('*/api/jobs/:id/not-duplicate/undo', async ({ request }) => { calls.push({ url: new URL(request.url).pathname, body: await request.json() }); return new HttpResponse(null, { status: 202 }); }));
    waiting({}, line);
    fireEvent.click(screen.getByRole('button', { name: 'Different' }));
    const t = (await screen.findByText('Co1 is being scored.')).closest('[data-message-bar]') as HTMLElement;
    fireEvent.click(within(t).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls[1]).toEqual({ url: '/api/jobs/1/not-duplicate/undo', body: { other: 99 } }));
    expect(await screen.findByText('Co1 is waiting for you again.')).toBeTruthy();
  });
  it('the sheet (detail) shows Apply anyway? after Same and Different; the card does not; a waiting copy with the switch on in both', () => {
    waiting({}, line, true);
    expect(screen.getAllByRole('button').filter((b) => !b.hasAttribute('tabindex')).map((b) => b.textContent)).toEqual(['Same', 'Different', 'Apply anyway?']);
  });
});

describe('the copy-block line follows the Apply for me switch', () => {
  const OFF_ARMS: [string, object][] = [['a job is named', {}], ['no job is named', { duplicateOf: null, blockedBy: null }]];
  const draw = (o: object, enabled: boolean) => {
    const qc = testQueryClient();
    qc.setQueryData(['apply'], { now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled });
    render(<QueryClientProvider client={qc}><DuplicateNote job={job(1, { status: 'done', outcome: 'Abandoned', duplicateOf: ref(), copyBlock: true, blockedBy: ref(), ...o })} onOpen={() => undefined} /></QueryClientProvider>);
  };
  it.each(OFF_ARMS)('on (%s): says Apply for me is off for this job', (_n, o) => {
    draw(o, true);
    expect(screen.getByText(copy.copies.off)).toBeTruthy();
    expect(screen.queryByText(copy.copies.offQuiet)).toBeNull();
  });
  it.each(OFF_ARMS)('off (%s): names no feature', (_n, o) => {
    draw(o, false);
    expect(screen.getByText('You applied, or may have applied, to a copy of this job.')).toBeTruthy();
    expect(screen.queryByText(copy.copies.off)).toBeNull();
    expect(document.body.textContent).not.toContain('Apply for me');
  });
});

describe('the failed-check line follows the Apply for me switch', () => {
  const draw = (enabled: boolean) => {
    const qc = testQueryClient();
    qc.setQueryData(['apply'], { now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled });
    render(<QueryClientProvider client={qc}><DuplicateNote job={job(1, { matchFailed: true, duplicateOf: null, blockedBy: null })} onOpen={() => undefined} /></QueryClientProvider>);
  };
  it('on: says the agent checks the employer page too', () => {
    draw(true);
    expect(document.body.textContent).toContain("the agent checks the employer's own page too.");
  });
  it('off: stops at "before you apply."', () => {
    draw(false);
    expect(document.body.textContent).toContain('Look it over before you apply.');
    expect(document.body.textContent).not.toMatch(/agent/);
  });
});

describe('a copy that is another post of a job you have', () => {
  const orig = ref({ company: 'Valon', title: 'Senior Software Engineer', history: [{ kind: 'done', outcome: 'Abandoned', at: DEC4 }] });
  const known = { duplicateOf: orig, matchedBy: 'post' as const, matchConfidence: 82, matchReason: 'Research found this post on 2026-12-20', blockedBy: null, copyBlock: false };
  const onView = (o: Partial<JobSummary>) => {
    cleanup();
    renderWithClient(<DuplicateNote job={job(1, { ...known, ...o })} onOpen={() => undefined} detail barred />);
    return screen.getByTestId('copy-note');
  };
  const lines = (n: Element) => [...n.lastElementChild!.children].map((c) => c.textContent);
  const movedOff = { status: 'done' as const, outcome: 'Abandoned' as const, ...moved(82) };

  it('moved: the other job by title and company, then what you did with it, and Apply anyway?', () => {
    const n = onView(movedOff);
    expect(lines(n).slice(0, 2)).toEqual(['Another post of Senior Software Engineer at Valon.', 'Filtered out: you set that job aside Dec 4.']);
    expect(screen.getByRole('button', { name: 'Senior Software Engineer' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Apply anyway?' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Different/ })).toBeNull();
    expect(n.textContent).not.toMatch(/AI|2026-12-20/);
  });

  it.each<[string, Partial<JobRef>, string]>([
    ['applied', { history: [{ kind: 'applied', at: DEC4 }] }, 'Filtered out: you applied to that job Dec 4.'],
    ['rejected over applied', { history: [{ kind: 'applied', at: DEC4 }, { kind: 'done', outcome: 'Rejected', at: DEC16 }] }, 'Filtered out: that job rejected you Dec 16.'],
    ['inbox', { history: [{ kind: 'inbox', at: DEC4 }] }, 'Filtered out: you have that job in your Inbox.'],
    ['archived', { history: [{ kind: 'archived', at: DEC4 }] }, 'Filtered out: you archived that job Dec 4.'],
    ['closed post', { history: [{ kind: 'done', outcome: 'Abandoned', closed: true, at: DEC4 }] }, "Filtered out: that job's post closed Dec 4."],
    ['closed, then you set it aside', { history: [{ kind: 'done', outcome: 'Abandoned', closed: true, ended: 'passed', at: DEC4 }] }, 'Filtered out: you set that job aside Dec 4.'],
    ['another outcome', { history: [{ kind: 'done', outcome: 'Accepted', at: DEC4 }] }, 'Filtered out: you marked that job accepted Dec 4.'],
    ['moved by the AI, not by you', { history: [{ kind: 'done', outcome: 'Abandoned', byAi: true, at: DEC4 }] }, 'Filtered out: the app set that job aside Dec 4.'],
    ['snoozed', { status: 'snoozed', history: [{ kind: 'applied', at: DEC4 }] }, 'Filtered out: you snoozed that job.'],
    ['no history', { history: [] }, 'Filtered out.'],
  ])('moved, the other job %s', (_name, o, said) => {
    expect(lines(onView({ ...movedOff, duplicateOf: { ...orig, ...o } }))[1]).toBe(said);
  });

  it('moved, the other job with no company names the title only', () => {
    expect(lines(onView({ ...movedOff, duplicateOf: { ...orig, company: null } }))[0]).toBe('Another post of Senior Software Engineer.');
  });

  it.each([['post', 'Co1 moved back to your Inbox.'], ['ai', copy.rejected.sameAnywayToast('Co1')]] as const)('Apply anyway? on a moved %s copy toasts what is true of it', async (matchedBy, said) => {
    onView({ ...movedOff, matchedBy });
    render(<MessageBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Apply anyway?' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
    expect(await screen.findByText(said)).toBeTruthy();
  });

  it('archived moved copy offers no Apply anyway?', () => {
    onView({ ...movedOff, archived: true });
    expect(screen.queryByRole('button', { name: 'Apply anyway?' })).toBeNull();
  });

  it('waiting: the same first line, then "Research matched it, 82% sure." and Apply anyway?', () => {
    const n = onView({ status: 'initialized', stopped: true });
    expect(lines(n).slice(0, 2)).toEqual(['Another post of Senior Software Engineer at Valon.', 'Research matched it, 82% sure.']);
    expect(screen.getByRole('button', { name: 'Apply anyway?' })).toBeTruthy();
    expect(n.textContent).not.toMatch(/AI|2026-12-20|waits/);
  });

  it('a waiting known post whose check failed says the check did not finish', () => {
    expect(onView({ status: 'initialized', stopped: true, matchFailed: true }).textContent).toContain('The check for copies did not finish.');
  });

  it.each([['with a confidence', 82], ['with none', undefined]])('never prints the raw reason, %s', (_name, matchConfidence) => {
    expect(onView({ status: 'initialized', stopped: true, matchConfidence }).textContent).not.toContain('2026-12-20');
    cleanup();
    show({ ...known, status: 'initialized', outcome: null, matchConfidence, matchVerdict: 'unsure' });
    expect(document.body.textContent).not.toContain('2026-12-20');
  });

  // No confidence reaches the waiting note only with a verdict.
  it('a known post with no confidence makes no "% sure" claim and prints no raw reason', () => {
    const n = onView({ status: 'initialized', stopped: true, matchConfidence: undefined, matchVerdict: 'unsure' });
    expect(n.textContent).not.toMatch(/Research matched it|2026-12-20/);
  });

  it('a flagged one that is not waiting on the AI leads with "Another post of"', () => {
    show({ ...known, matchConfidence: undefined });
    expect(screen.getByText(/^Another post of/).textContent).toBe('Another post of Valon - Senior Software Engineer.');
  });

  it('an AI copy keeps its wording (control)', () => {
    expect(onView({ ...movedOff, matchedBy: 'ai' }).textContent).toContain('Looks like the same job as');
    expect(onView({ status: 'initialized', stopped: true, matchedBy: 'ai', matchConfidence: undefined, matchVerdict: 'unsure' }).textContent).toContain('2026-12-20');
    expect(onView({ status: 'initialized', stopped: true, matchedBy: 'ai' }).textContent).toContain('The AI is 82% sure');
  });
});

describe('history lines', () => {
  it('a move for a known post reads "Moved to Finished as another post", an AI move keeps its words', () => {
    const at = DEC4;
    expect(historyLine([{ kind: 'done', outcome: 'Abandoned', byAi: true, byPost: true, at }])).toBe('Moved to Finished as another post on Dec 4');
    expect(historyLine([{ kind: 'done', outcome: 'Abandoned', byAi: true, at }])).toBe('Moved to Finished by the AI as a copy on Dec 4');
  });

  const done = (o: Partial<HistoryItem>): HistoryItem => ({ kind: 'done', outcome: 'Abandoned', at: DEC16, ...o });
  it('a move the AI made reads "Moved to Finished by the AI as a copy", never "You set it aside"', () => {
    expect(historyLine([done({ byAi: true })])).toBe('Moved to Finished by the AI as a copy on Dec 16');
    expect(historyLine([done({})])).toBe('You set it aside on Dec 16');
  });
  it('paren(): the other job\'s state, rejection first, then application, then the Inbox; empty for none', () => {
    expect(paren([{ kind: 'applied', at: DEC4 }, done({ outcome: 'Rejected' })])).toBe(' (rejected you Dec 16)');
    expect(paren([{ kind: 'applied', at: DEC4 }])).toBe(' (you applied Dec 4)');
    expect(paren([{ kind: 'inbox', at: DEC4 }])).toBe(' (in your Inbox)');
    expect(paren([done({})])).toBe(' (you set it aside Dec 16)');
    expect(paren([])).toBe('');
  });
});


// The two notes of a job, as a Board card holds them. Moved here with their tests when the Inbox's cards became rows.
describe('the notes on a job', () => {
  const noop = () => undefined;
  const Notes = ({ jobs, onOpen = noop }: { jobs: JobSummary[]; onOpen?: (id: number) => void }) => (
    <>{jobs.map((j) => <article key={j.id} data-job-id={j.id}><DuplicateNote job={j} onOpen={onOpen} /><SimilarNote job={j} onOpen={onOpen} /></article>)}</>
  );
  const view = (jobs: JobSummary[], p: { onOpen?: (id: number) => void } = {}) => renderWithClient(<><Notes jobs={jobs} {...p} /><MessageBar /></>);
  const ref = (o: object = {}) => ({ id: 1, company: 'CircleCI', companySource: 'post' as const, via: [], url: 'https://x.com/1', status: 'done' as const, archived: false, title: 'Staff Engineer', history: [{ kind: 'applied' as const, at: '2026-12-04T12:00:00Z' }, { kind: 'done' as const, outcome: 'Rejected' as const, at: '2026-12-06T12:00:00Z' }], ...o });
    const card = (id: number) => {
      const c = document.querySelector(`article[data-job-id="${id}"]`);
      if (!c) throw new Error(`no card ${id}`);
      return within(c as HTMLElement);
    };
  // The action posts, as the old card's tests read them.
  const sent = () => calls.map((c) => ({ method: 'POST', ...c }));
  beforeEach(() => server.use(http.post('*/api/jobs/:id/run', async ({ request }) => { calls.push({ url: new URL(request.url).pathname, body: await request.json() }); return new HttpResponse(null, { status: 202 }); })));

  it.each([
    ['a poster', { company: 'Ladders', companySource: 'poster', via: ['Ladders', 'Dice'] }, 'the Ladders → Dice post'],
    ['a client not named', { company: 'Client not named', companySource: 'notNamed', via: ['Ladders'] }, 'the Ladders post'],
    ['a found client', { company: 'Turing', companySource: 'client', via: ['Ladders'] }, 'Turing'],
  ] as const)('the copy note names another job whose company is %s by its post, or a found client by its name', (_l, other, name) => {
    view([job(2, { status: 'initialized', score: null, duplicateOf: ref({ title: 'Eng', history: [], ...other, via: [...other.via] }) })]);
    expect(screen.getByRole('button', { name: `${name} - Eng` })).toBeTruthy();
  });

  it('a copy of a rejected job: grey note, name link, history, Apply for me off, Same and Different, no Apply anyway?', async () => {
    const onOpen = vi.fn();
    view([job(2, { status: 'initialized', score: null, duplicateOf: ref(), blockedBy: ref(), copyBlock: true, matchedBy: 'title' })], { onOpen });
    const c = card(2);
    expect(c.getByText(/^Looks like the same role as/)).toBeTruthy();
    fireEvent.click(c.getByRole('button', { name: 'CircleCI - Staff Engineer' }));
    expect(onOpen.mock.calls).toEqual([[1]]);
    expect(c.getByText(`You applied on ${shortDate('2026-12-04T12:00:00Z')} · Rejected on ${shortDate('2026-12-06T12:00:00Z')}`)).toBeTruthy();
    expect(c.getByText('Apply for me is off for this job.')).toBeTruthy();
    expect(c.queryByText(/already on your board/)).toBeNull();
    expect(c.queryByRole('button', { name: 'Apply anyway?' })).toBeNull(); // Apply anyway? lives in the job's sheet only
    expect(within(c.getByRole('button', { name: 'Different' }).parentElement!).getAllByRole('button').map((b) => b.textContent)).toEqual(['Same', 'Different']);
  });

  it('the note\'s buttons and lines carry the colours: dark buttons, red off line, green override line, foreground history; Apply anyway? disables while in flight', async () => {
    const onOpenKey = vi.fn();
    view([job(2, { status: 'initialized', score: null, duplicateOf: ref(), copyBlock: true }), job(6, { status: 'ingested', matchFailed: true }), job(7, { status: 'ingested', copyBlock: true }), job(5, { status: 'ingested', duplicateOf: ref(), applyAgain: true })], { onOpen: onOpenKey });
    const c = card(2);
    expect(c.getByText('Apply for me is off for this job.').className).toContain('text-lo');
    expect(c.getByText(/^You applied on/).parentElement?.className).toContain('text-foreground');
    expect(card(7).getByText('Apply for me is off for this job.').className).toContain('text-lo');
    expect(card(6).getByRole('button', { name: 'Check again' }).parentElement?.className).toContain('text-foreground');
    expect(card(5).getByText(/You chose to apply again\./).className).toContain('text-hi');
    expect(card(5).getByRole('button', { name: 'Undo' }).className).toContain('max-sm:min-h-0!');
    expect(c.getByRole('button', { name: 'CircleCI - Staff Engineer' }).tagName).toBe('SPAN'); // inline, so it wraps inside the sentence
    fireEvent.keyDown(c.getByRole('button', { name: 'CircleCI - Staff Engineer' }), { key: 'Enter' });
    expect(onOpenKey.mock.calls).toEqual([[1]]); // keyboard opens it too, and not the row
    server.use(http.post('*/api/jobs/:id/apply-again', async () => { await new Promise((r) => setTimeout(r, 300)); return new HttpResponse(null, { status: 200 }); }));
    fireEvent.click(card(7).getByRole('button', { name: 'Apply anyway?' }));
    fireEvent.click(card(7).getByRole('button', { name: 'Confirm?' }));
    await waitFor(() => expect((card(7).getAllByRole('button').find((b) => /Apply anyway|Confirm/.test(b.textContent ?? '')) as HTMLButtonElement).getAttribute('aria-disabled')).toBe('true'));
  });

  it('copyBlock with no blocking job named still offers Apply anyway? (no Not the same job)', async () => {
    view([job(4, { status: 'ingested', copyBlock: true }), job(5, { status: 'ingested', copyBlock: true }), job(6, { status: 'ingested', blockedBy: ref(), copyBlock: true })]);
    const c = card(4);
    expect(c.queryByRole('button', { name: 'Different' })).toBeNull();
    fireEvent.click(c.getByRole('button', { name: 'Apply anyway?' }));
    fireEvent.click(c.getByRole('button', { name: 'Confirm?' }));
    await waitFor(() => expect(sent()).toContainEqual({ method: 'POST', url: '/api/jobs/4/apply-again', body: { on: true } }));
    expect(calls.filter((x) => x.url.includes('/jobs/5/') || x.url.includes('/jobs/6/'))).toEqual([]); // only the pressed card acts
  });

  it('Apply anyway with no blocking job named: the overridden line and Undo show, and Undo asks to block again; a job never overridden shows neither', async () => {
    // The server's summary after the press: applyAgain on, copyBlock off, still no job named (jobs.service summary).
    let store = [job(4, { status: 'ingested', copyBlock: true }), job(5, { status: 'ingested' })];
    server.use(
      http.get('*/api/jobs', () => HttpResponse.json({ jobs: store, noProfile: false, rejected: [], line: 5 })),
      http.post('*/api/jobs/:id/apply-again', async ({ request, params }) => {
        const { on } = (await request.json()) as { on: boolean };
        calls.push({ url: new URL(request.url).pathname, body: { on } });
        store = store.map((j) => (j.id === Number(params.id) ? { ...j, applyAgain: on, copyBlock: !on } : j));
        return new HttpResponse(null, { status: 200 });
      }),
    );
    const Live = () => { const q = useJobs(); return q.data ? <Notes jobs={q.data.jobs} /> : null; };
    renderWithClient(<Live />);
    const c = await waitFor(() => card(4));
    fireEvent.click(c.getByRole('button', { name: 'Apply anyway?' }));
    fireEvent.click(c.getByRole('button', { name: 'Confirm?' }));
    await waitFor(() => expect(card(4).getByText(/You chose to apply again\./).className).toContain('text-hi'));
    expect(card(4).queryByText('Apply for me is off for this job.')).toBeNull();
    fireEvent.click(card(4).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(sent()).toContainEqual({ method: 'POST', url: '/api/jobs/4/apply-again', body: { on: false } }));
    await waitFor(() => expect(card(4).getByText('Apply for me is off for this job.')).toBeTruthy());
    expect(card(5).queryByText(/You chose to apply again\./)).toBeNull(); // nothing overridden, nothing blocked: no note
  });

  it('overridden: "You chose to apply again." with Undo; a waiting copy of a set-aside job offers both answers', async () => {
    view([
      job(5, { status: 'ingested', duplicateOf: ref(), blockedBy: ref(), applyAgain: true }),
      job(6, { status: 'initialized', score: null, duplicateOf: ref({ history: [{ kind: 'done', outcome: 'Abandoned', at: '2026-12-05T12:00:00Z' }] }) }),
    ]);
    expect(card(5).getByText(/You chose to apply again\./)).toBeTruthy();
    expect(card(5).queryByRole('button', { name: 'Different' })).toBeNull();
    fireEvent.click(card(5).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(sent()).toContainEqual({ method: 'POST', url: '/api/jobs/5/apply-again', body: { on: false } }));
    expect(card(6).getByText('Different scores it and lets you apply.')).toBeTruthy();
    expect(card(6).queryByRole('button', { name: 'Apply anyway?' })).toBeNull(); // a waiting copy's card has Same and Different; Apply anyway? is in the sheet
    expect(card(6).getByText(/You set it aside on/)).toBeTruthy();
  });

  it('an AI-judged copy says so; a failed check offers Check again; a similar role shows its sentence and keeps Apply for me', async () => {
    view([
      job(7, { status: 'initialized', score: null, duplicateOf: ref({ title: 'Staff SWE, Delivery' }), matchedBy: 'ai' }),
      job(8, { status: 'ingested', matchFailed: true }),
      job(9, { status: 'ingested', similarApplied: ref({ company: 'Rula', title: 'Senior Engineer, Billing' }) }),
      job(10, { status: 'ingested', similarApplied: ref({ company: 'Rula', title: 'Senior Engineer, Billing', history: [{ kind: 'applied', at: '2026-12-02T12:00:00Z' }] }) }),
    ]);
    expect(card(7).getByText(/^Looks like the same opening as/)).toBeTruthy();
    expect(card(7).getByText(/The title is different; the AI check matched the rest\./)).toBeTruthy();
    expect(card(8).getByText(/Couldn't check for reworded copies\./)).toBeTruthy();
    fireEvent.click(card(8).getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(sent()).toContainEqual({ method: 'POST', url: '/api/jobs/8/run', body: { kind: 'match' } }));
    expect(card(9).getByText(/^You were rejected for another Rula role:/)).toBeTruthy();
    expect(card(9).getByText(`- applied ${shortDate('2026-12-04T12:00:00Z')}, rejected ${shortDate('2026-12-06T12:00:00Z')}.`, { exact: false })).toBeTruthy();
    expect(card(10).getByText(/^You applied for another Rula role:/)).toBeTruthy();
  });

  it('a job ref the server sent without history still renders its notes', () => {
    const { history: _h, ...bare } = ref();
    view([job(2, { status: 'initialized', score: null, duplicateOf: bare as never }), job(3, { status: 'ingested', similarApplied: bare as never })]);
    expect(card(2).getByText(/^Looks like the same role as/)).toBeTruthy();
    expect(card(3).getByText(/^You applied for another CircleCI role:/)).toBeTruthy();
  });

  it('overridden with no job named still shows a failed check and Check again; Undo is underlined', () => {
    view([job(4, { status: 'ingested', applyAgain: true, matchFailed: true }), job(5, { status: 'ingested', applyAgain: true })]);
    expect(card(4).getByText(/You chose to apply again\./)).toBeTruthy();
    expect(card(4).getByRole('button', { name: 'Check again' })).toBeTruthy();
    expect(card(4).getByRole('button', { name: 'Undo' }).className).toMatch(/(^| )underline( |$)/); // not just hover:underline
    expect(card(5).queryByRole('button', { name: 'Check again' })).toBeNull(); // the check did not fail
  });

  it('eventDot: rejected red, applied green, in the Inbox amber, anything else muted', () => {
    expect(['done', 'applied', 'inbox', 'archived'].map((kind) => eventDot({ kind: kind as 'done', outcome: kind === 'done' ? 'Rejected' : undefined }))).toEqual(['bg-lo', 'bg-hi', 'bg-mid', 'bg-muted-foreground']);
    expect(eventDot({ kind: 'done', outcome: 'Abandoned' })).toBe('bg-muted-foreground');
  });

  it('a normal job shows none of the copy notes', () => {
    view([job(1, { status: 'ingested' })]);
    expect(card(1).queryByText(/Apply for me is off|same role|another .* role|Check again/)).toBeNull();
  });
});

it('a move the check made reads as the post closing, never "You set it aside", unless you then said how it ended', () => {
  const closedMove = (o: object = {}) => ({ kind: 'done' as const, outcome: 'Abandoned' as const, at: '2026-12-16T12:00:00.000Z', closed: true as const, ...o });
  expect(historyLine([closedMove()])).toBe('Its post closed on Dec 16');
  expect(paren([closedMove()])).toBe(' (its post closed Dec 16)');
  expect(historyLine([closedMove({ outcome: 'Rejected', ended: 'rejected' })])).toBe('Rejected on Dec 16');
  expect(historyLine([closedMove({ ended: 'withdrew' })])).toBe('You set it aside on Dec 16');
});
