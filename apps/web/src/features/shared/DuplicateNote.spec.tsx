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
import { ComparePosts, DuplicateNote, eventDot, historyLine, paren, useLooksInTable, lookState } from './DuplicateNote';
import type { LookView } from '@jh/shared';

const DEC4 = new Date(2026, 11, 4, 12).toISOString();
const DEC16 = new Date(2026, 11, 16, 12).toISOString();
const ref = (o: Partial<JobRef> = {}): JobRef => ({ id: 99, company: 'Zillow', companySource: 'post', via: [], url: 'https://x.test/99', status: 'done', archived: false, title: 'Senior SDE', history: [{ kind: 'applied', at: DEC4 }], ...o });
// The summary's `moved`: the AI's move of job 1 (the job under test), its event and confidence.
const moved = (confidence = 92) => ({ moved: { eventId: 10, confidence }, matchConfidence: confidence });
const calls: { url: string; body: unknown }[] = [];
const show = (o = {}, profile?: { enabled: boolean; min: number }, detail = false) => {
  const qc = testQueryClient();
  if (profile) qc.setQueryData(['profile'], { dupAuto: profile });
  render(<QueryClientProvider client={qc}><DuplicateNote job={job(1, { status: 'done', outcome: 'Abandoned', duplicateOf: ref(), copyBlock: true, blockedBy: ref(), ...o })} onOpen={() => undefined} detail={detail} /><MessageBar /></QueryClientProvider>);
};
let refuse: string | null = null;
afterEach(cleanup); // before the setup's toast.dismiss, which would redraw a mounted bar outside act
beforeEach(() => {
  refuse = null;
  calls.length = 0; toast.dismiss();
  server.use(
    http.post('*/api/jobs/:id/same', ({ request }) => { calls.push({ url: new URL(request.url).pathname, body: null }); return HttpResponse.json({ eventId: 77 }); }),
    http.post('*/api/jobs/:id/status/undo', async ({ request }) => { calls.push({ url: new URL(request.url).pathname, body: await request.json() }); return HttpResponse.json({}); }),
    http.post('*/api/jobs/:id/not-duplicate', async ({ request }) => { calls.push({ url: new URL(request.url).pathname, body: await request.json().catch(() => null) }); return new HttpResponse(null, { status: 202 }); }),
    http.post('*/api/jobs/:id/duplicate-answer', async ({ request }) => { calls.push({ url: new URL(request.url).pathname, body: await request.json() }); return HttpResponse.json({}); }),
    http.post('*/api/jobs/:id/duplicate-answer/undo', async ({ request }) => {
      calls.push({ url: new URL(request.url).pathname, body: await request.json() });
      return refuse ? HttpResponse.json({ message: refuse }, { status: 400 }) : HttpResponse.json({});
    }),
    http.post('*/api/jobs/:id/apply-again', async ({ request }) => { calls.push({ url: new URL(request.url).pathname, body: await request.json() }); return new HttpResponse(null, { status: 202 }); }),
  );
});

describe('DuplicateNote on a copy the AI moved to Done', () => {
  it('says "Added to a job you have by the AI, 92% sure" with the other job and its state, and the two answers', async () => {
    show(moved());
    expect(screen.getByText('Added to a job you have by the AI, 92% sure.')).toBeTruthy();
    expect(screen.getByText(/Same job as/).textContent).toContain('Zillow - Senior SDE (you applied Dec 4)');
    expect(screen.queryByText(copy.copies.off)).toBeNull(); // the applied-copy block line is not shown on a moved copy
    expect(screen.queryByRole('button', { name: 'Re-apply' })).toBeNull();
  });

  it('an archived copy keeps its note but offers no answer: the server refuses an archived job (flagged path)', () => {
    show({ archived: true }); // flagged, not moved: Not the same job and Apply anyway are refused too
    expect(screen.getByText(new RegExp(copy.copies.lead))).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Different' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Re-apply' })).toBeNull();
    cleanup();
    show({}); // the same copy not archived does offer them (the arm is live)
    expect(screen.getByRole('button', { name: 'Different' })).toBeTruthy();
  });

  it('an archived moved copy keeps "Added to a job you have by the AI, N% sure" but offers no answer', () => {
    show({ ...moved(), archived: true }, undefined, true);
    expect(screen.getByText('Added to a job you have by the AI, 92% sure.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Different' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Re-apply' })).toBeNull();
    cleanup();
    show(moved(), undefined, true); // not archived: the arm is live
    expect(screen.getByRole('button', { name: 'Different' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Re-apply' })).toBeTruthy();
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

  it('Re-apply (sheet only) on a moved copy answers same:true and says the AI was not marked wrong; a refused Undo shows the server message', async () => {
    show(moved(92), undefined, true);
    fireEvent.click(screen.getByRole('button', { name: 'Re-apply' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
    const t = (await screen.findByText(copy.rejected.sameAnywayToast('Co1'))).closest('[data-message-bar]') as HTMLElement;
    expect(calls).toEqual([{ url: '/api/jobs/1/duplicate-answer', body: { same: true, eventId: 10 } }]);
    refuse = copy.rejected.undoRefused;
    fireEvent.click(within(t).getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(`Couldn't undo the answer on Co1. ${copy.rejected.undoRefused}`)).toBeTruthy();
  });


  it('only for a copy whose summary names its move; any other keeps today\'s note', () => {
    show();
    expect(screen.queryByText(/Added to a job you have by the AI/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Different' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Re-apply' })).toBeTruthy();
  });

  it('a listed move whose job names no original keeps today\'s note (nothing to name)', () => {
    show({ ...moved(), duplicateOf: null });
    expect(screen.queryByText(/Added to a job you have by the AI/)).toBeNull();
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
  it('an unsure copy offers Same (filled) and Different, and Re-apply only in the sheet; they post for that job', async () => {
    waiting({}, { enabled: true, min: 85 });
    expect(screen.queryByRole('button', { name: 'Re-apply' })).toBeNull(); // the card has none
    cleanup();
    waiting({}, { enabled: true, min: 85 }, true);
    expect(screen.getByText(/^Not sure this is the same job as/)).toBeTruthy();
    const row = screen.getByRole('button', { name: 'Different' }).parentElement!;
    expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['Same', 'Different', 'Re-apply']);
    fireEvent.click(screen.getByRole('button', { name: 'Different' }));
    await waitFor(() => expect(calls).toEqual([{ url: '/api/jobs/1/not-duplicate', body: null }]));
    fireEvent.click(screen.getByRole('button', { name: 'Re-apply' }));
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
  it('an unreviewed waiting copy (no verdict, confidence or failure) offers Same and Different on the card, plus Re-apply in the sheet', () => {
    const btns = () => screen.getAllByRole('button').filter((b) => !b.hasAttribute('tabindex')).map((b) => b.textContent);
    show({ status: 'initialized', stopped: true, score: null, matchedBy: 'title' });
    expect(btns()).toEqual(['Same', 'Different']);
    cleanup();
    show({ status: 'initialized', stopped: true, score: null, matchedBy: 'title' }, undefined, true);
    expect(btns()).toEqual(['Same', 'Different', 'Re-apply']);
  });
  it('the card shows exactly Same and Different (Same in the default variant) and no Re-apply', () => {
    waiting({}, line);
    expect(screen.getAllByRole('button').filter((b) => !b.hasAttribute('tabindex')).map((b) => b.textContent)).toEqual(['Same', 'Different']);
    expect(screen.getByRole('button', { name: 'Same' }).className).toContain('bg-primary');
    expect(screen.getByRole('button', { name: 'Different' }).className).not.toContain('bg-primary');
  });
  it('Same posts jobs/<id>/same and its toast Undo posts status/undo with that event', async () => {
    waiting({}, line);
    fireEvent.click(screen.getByRole('button', { name: 'Same' }));
    const t = (await screen.findByText('Link added to Senior SDE, Zillow (in Finished).')).closest('[data-message-bar]') as HTMLElement;
    expect(calls).toEqual([{ url: '/api/jobs/1/same', body: null }]);
    fireEvent.click(within(t).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls[1]).toEqual({ url: '/api/jobs/1/status/undo', body: { eventId: 77 } }));
  });
  it('Same names the job the server says the link went to, not the folded copy it was flagged against', async () => {
    server.use(http.post('*/api/jobs/:id/same', () => HttpResponse.json({ eventId: 77, into: ref({ id: 5, title: 'Staff SDE', company: 'Redfin' }) })));
    waiting({}, line);
    fireEvent.click(screen.getByRole('button', { name: 'Same' }));
    expect(await screen.findByText('Link added to Staff SDE, Redfin (in Finished).')).toBeTruthy();
  });
  it('Different says so, and its Undo names the job it was flagged against', async () => {
    server.use(http.post('*/api/jobs/:id/not-duplicate/undo', async ({ request }) => { calls.push({ url: new URL(request.url).pathname, body: await request.json() }); return new HttpResponse(null, { status: 202 }); }));
    waiting({}, line);
    fireEvent.click(screen.getByRole('button', { name: 'Different' }));
    const t = (await screen.findByText('Co1 is being scored.')).closest('[data-message-bar]') as HTMLElement;
    fireEvent.click(within(t).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls[1]).toEqual({ url: '/api/jobs/1/not-duplicate/undo', body: { others: [99] } }));
    expect(await screen.findByText('Co1 is waiting for you again.')).toBeTruthy();
  });
  it('the sheet (detail) shows Re-apply after Same and Different; the card does not; a waiting copy with the switch on in both', () => {
    waiting({}, line, true);
    expect(screen.getAllByRole('button').filter((b) => !b.hasAttribute('tabindex')).map((b) => b.textContent)).toEqual(['Same', 'Different', 'Re-apply']);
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

  it('moved: the other job by title and company, then what you did with it, and Re-apply', () => {
    const n = onView(movedOff);
    expect(lines(n).slice(0, 2)).toEqual(['Another post of Senior Software Engineer at Valon.', 'Filtered out: you set that job aside Dec 4.']);
    expect(screen.getByRole('button', { name: 'Senior Software Engineer' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Re-apply' })).toBeTruthy();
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

  it.each([['post', 'Co1 moved back to your Inbox.'], ['ai', copy.rejected.sameAnywayToast('Co1')]] as const)('Re-apply on a moved %s copy toasts what is true of it', async (matchedBy, said) => {
    onView({ ...movedOff, matchedBy });
    render(<MessageBar />);
    fireEvent.click(screen.getByRole('button', { name: 'Re-apply' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
    expect(await screen.findByText(said)).toBeTruthy();
  });

  it('archived moved copy offers no Re-apply', () => {
    onView({ ...movedOff, archived: true });
    expect(screen.queryByRole('button', { name: 'Re-apply' })).toBeNull();
  });

  it('waiting: the same first line, then "Research matched it, 82% sure." and Re-apply', () => {
    const n = onView({ status: 'initialized', stopped: true });
    expect(lines(n).slice(0, 2)).toEqual(['Another post of Senior Software Engineer at Valon.', 'Research matched it, 82% sure.']);
    expect(screen.getByRole('button', { name: 'Re-apply' })).toBeTruthy();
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
  it('a move for a known post reads "Added as another post", an AI move keeps its words', () => {
    const at = DEC4;
    expect(historyLine([{ kind: 'done', outcome: 'Abandoned', byAi: true, byPost: true, at }])).toBe('Added as another post on Dec 4');
    expect(historyLine([{ kind: 'done', outcome: 'Abandoned', byAi: true, at }])).toBe('Added by the AI to a job you have on Dec 4');
  });

  const done = (o: Partial<HistoryItem>): HistoryItem => ({ kind: 'done', outcome: 'Abandoned', at: DEC16, ...o });
  it('a move the AI made reads "Added by the AI to a job you have", never "You set it aside"', () => {
    expect(historyLine([done({ byAi: true })])).toBe('Added by the AI to a job you have on Dec 16');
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

  it('a copy of a rejected job: grey note, name link, history, Apply for me off, Same and Different, no Re-apply', async () => {
    const onOpen = vi.fn();
    view([job(2, { status: 'initialized', score: null, duplicateOf: ref(), blockedBy: ref(), copyBlock: true, matchedBy: 'title' })], { onOpen });
    const c = card(2);
    expect(c.getByText(/^Looks like the same role as/)).toBeTruthy();
    fireEvent.click(c.getByRole('button', { name: 'CircleCI - Staff Engineer' }));
    expect(onOpen.mock.calls).toEqual([[1]]);
    expect(c.getByText(`You applied on ${shortDate('2026-12-04T12:00:00Z')} · Rejected on ${shortDate('2026-12-06T12:00:00Z')}`)).toBeTruthy();
    expect(c.getByText('Apply for me is off for this job.')).toBeTruthy();
    expect(c.queryByText(/already on your board/)).toBeNull();
    expect(c.queryByRole('button', { name: 'Re-apply' })).toBeNull(); // Re-apply lives in the job's sheet only
    expect(within(c.getByRole('button', { name: 'Different' }).parentElement!).getAllByRole('button').map((b) => b.textContent)).toEqual(['Same', 'Different']);
  });

  it('the note\'s buttons and lines carry the colours: dark buttons, red off line, green override line, foreground history; Re-apply disables while in flight', async () => {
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
    fireEvent.click(card(7).getByRole('button', { name: 'Re-apply' }));
    fireEvent.click(card(7).getByRole('button', { name: 'Confirm?' }));
    await waitFor(() => expect((card(7).getAllByRole('button').find((b) => /Re-apply|Confirm/.test(b.textContent ?? '')) as HTMLButtonElement).getAttribute('aria-disabled')).toBe('true'));
  });

  it('copyBlock with no blocking job named still offers Re-apply (no Not the same job)', async () => {
    view([job(4, { status: 'ingested', copyBlock: true }), job(5, { status: 'ingested', copyBlock: true }), job(6, { status: 'ingested', blockedBy: ref(), copyBlock: true })]);
    const c = card(4);
    expect(c.queryByRole('button', { name: 'Different' })).toBeNull();
    fireEvent.click(c.getByRole('button', { name: 'Re-apply' }));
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
    fireEvent.click(c.getByRole('button', { name: 'Re-apply' }));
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
    expect(card(6).queryByRole('button', { name: 'Re-apply' })).toBeNull(); // a waiting copy's card has Same and Different; Re-apply is in the sheet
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

describe('DuplicateNote with several look-alikes', () => {
  const DEC20 = new Date(2026, 11, 20, 12).toISOString();
  const look = (id: number, o: Partial<LookView> = {}): LookView => ({ job: ref({ id, title: `Role ${id}`, company: 'Co1' }), exact: true, via: 'title', verdict: 'same', confidence: 82, reason: `why ${id}`, dismissed: false, canSame: true, canDifferent: true, skills: { shared: 6, total: 8 }, ...o });
  const FOUR = () => [look(807, { verdict: 'different', confidence: 70 }), look(949), look(983, { verdict: 'unsure', confidence: undefined }), look(131, { exact: false, via: 'ai', confidence: 81 }),
    look(72, { exact: false, via: 'ai', verdict: 'different', confidence: 72 }), look(66, { exact: false, via: 'ai', verdict: 'different', confidence: 66 })];
  const post = (o: Partial<JobSummary> = {}) => job(1, { status: 'initialized', stopped: true, score: null, duplicateOf: ref({ id: 949, title: 'Role 949' }), matchedBy: 'title', matchConfidence: 82, looks: FOUR(), ...o });
  const posted: { url: string; body: unknown }[] = [];
  let status = 200;
  beforeEach(() => {
    posted.length = 0; status = 200;
    server.use(...['not-duplicate', 'not-duplicate/undo', 'duplicate-answer', 'duplicate-answer/undo', 'same', 'run', 'apply-again'].map((p) =>
      http.post(`*/api/jobs/:id/${p}`, async ({ request }) => {
        posted.push({ url: new URL(request.url).pathname.replace('/api/jobs/1/', ''), body: await request.json().catch(() => null) });
        return HttpResponse.json(status === 200 ? { eventId: 77 } : { message: 'The list changed.' }, { status });
      })),
      ...['ok', 'ok/undo'].map((p) => http.post(`*/api/jobs/rejected/${p}`, async ({ request }) => { posted.push({ url: p, body: await request.json() }); return HttpResponse.json({}); })));
  });
  const draw = (j: JobSummary, p: { detail?: boolean; shown?: number[]; onPick?: (id: number) => void } = {}) => {
    const qc = testQueryClient();
    const tree = (x: JobSummary) => <QueryClientProvider client={qc}><h2 tabIndex={-1} data-job-title>This post</h2><DuplicateNote job={x} onOpen={() => undefined} barred {...p} /><MessageBar /></QueryClientProvider>;
    const r = render(tree(j));
    return { redraw: (x: JobSummary) => r.rerender(tree(x)) };
  };
  const row = (id: number) => within(document.querySelector<HTMLElement>(`li[data-id="${id}"]`)!);
  const btn = (id: number, name: 'Same' | 'Different' | 'Undo') => row(id).getByText(name, { selector: 'button' }) as HTMLButtonElement;
  const off = (b: Element) => b.getAttribute('aria-disabled') === 'true';
  const text = () => document.body.textContent ?? '';
  const heading = () => screen.getByRole('heading', { level: 3 }).textContent;
  const dismiss = (...ids: number[]) => FOUR().map((l) => (ids.includes(l.job.id) ? { ...l, dismissed: true } : l));

  it('waiting card: headline, effect, quiet line, rows in look order', () => {
    draw(post());
    expect(heading()).toBe('4 jobs to answer. AI: 2 look the same.');
    for (const s of ['Same adds this link to that job.', '2 other jobs checked: not alike.', '“Different from all 4” records them too.']) expect(text()).toContain(s);
    expect([...document.querySelectorAll('li')].map((l) => l.dataset.id)).toEqual(['807', '949', '983', '131']);
    expect(row(807).getByText('AI: different, 70%')).toBeTruthy();
    expect(row(949).getByText('AI: same, 82%')).toBeTruthy();
    expect(row(983).getByText('AI: not sure')).toBeTruthy();
    expect(row(807).getByText('Skills: 6 of 8 match')).toBeTruthy();
    expect(row(949).getByText('why 949')).toBeTruthy();
    expect(row(949).getByRole('button', { name: 'Same job as Role 949, applied Dec 4' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Compare|Re-apply/ })).toBeNull(); // no toggle without onPick, no Re-apply outside the sheet
    expect(text()).not.toContain('Checked the 12');
  });

  it('an other-title look the AI is not sure of is not called not alike, and Different from all sends it', () => {
    const j = post({ looks: [...FOUR(), look(73, { exact: false, via: 'ai', verdict: 'unsure', confidence: undefined })] });
    draw(j);
    expect(text()).toContain('2 other jobs checked: not alike.');
    expect([...document.querySelectorAll('li')].map((l) => l.dataset.id)).not.toContain('73');
    expect(lookState(j).others).toContain(73);
  });

  it('a look answered on the other job is not counted as a failed check', () => {
    draw(post({ looks: [...FOUR(), look(73, { verdict: null, canSame: undefined, canDifferent: undefined, answeredThere: true }), look(74, { verdict: null })] }));
    expect(screen.getByRole('alert').textContent).toBe("Couldn't check 1 of 6 jobs. This post waits here.");
  });

  it('a look answered on the other job is not one to answer', () => {
    const j = post({ looks: [...FOUR(), look(73, { verdict: null, canSame: undefined, canDifferent: undefined, answeredThere: true })] });
    draw(j);
    expect(heading()).toBe('4 jobs to answer. AI: 2 look the same.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(lookState(j).open.map((l) => l.job.id)).toEqual([807, 949, 983, 131]);
  });

  it('the held flag answered on the other job still takes Different: counted, with Check again', () => {
    const there = { canSame: undefined, answeredThere: true as const };
    const j = post({ looks: [look(807, { ...there, verdict: null }), look(949, { ...there, canDifferent: undefined }), look(983, { ...there, canDifferent: undefined, verdict: 'different' })] });
    draw(j);
    expect(heading()).toBe('3 jobs to compare. 1 left to answer.');
    expect(screen.getByRole('alert').textContent).toContain("Couldn't check 1 of 3 jobs.");
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
    expect(lookState(j).open.map((l) => l.job.id)).toEqual([807]);
  });

  it('only unsure other-title looks: no not-alike line', () => {
    draw(post({ looks: [look(949), look(983), look(73, { exact: false, via: 'ai', verdict: 'unsure', confidence: undefined })] }));
    expect(text()).not.toContain('not alike');
  });

  it('one listed look-alike keeps the one-job card', () => {
    draw(post({ looks: [look(949), look(72, { exact: false, via: 'ai', verdict: 'different' })] }));
    expect(document.querySelector('li')).toBeNull();
    expect(screen.getByTestId('copy-note').textContent).toContain('82% sure');
  });

  it('an unknown verdict or route reads "Not checked", never the same', () => {
    draw(post({ looks: [look(949, { verdict: 'maybe' as never }), look(983, { via: 'guess' as never })] }));
    expect(row(949).getByText('Not checked')).toBeTruthy();
    expect(row(983).getByText('Not checked')).toBeTruthy();
    expect(text()).not.toContain('AI: same');
  });

  it('row Different sends that job; the answered row says so, and its Undo names it', async () => {
    const r = draw(post());
    fireEvent.click(btn(807, 'Different'));
    await waitFor(() => expect(posted).toEqual([{ url: 'not-duplicate', body: { others: [807] } }]));
    r.redraw(post({ looks: dismiss(807) }));
    expect(row(807).getByText('You said Different')).toBeTruthy();
    expect(heading()).toBe('3 jobs to answer. AI: 2 look the same.');
    expect(text()).toContain('“Different from other 3” records them too.');
    await new Promise((f) => setTimeout(f, 20));
    fireEvent.click(btn(807, 'Undo'), { detail: 0 });
    r.redraw(post()); // the rows redraw before the Undo's promise settles (its refetch is awaited)
    expect(document.activeElement).toBe(btn(807, 'Same')); // focus is back on the row it put back
    await waitFor(() => expect(posted[1]).toEqual({ url: 'not-duplicate/undo', body: { others: [807] } }));
    await act(() => new Promise((f) => setTimeout(f, 20)));
    expect(document.activeElement).toBe(btn(807, 'Same')); // and stays there once it settles
  });

  it('focus lands on the next unanswered row, and after the last on the heading, with the Undo in a message', async () => {
    const r = draw(post());
    fireEvent.click(btn(807, 'Different'));
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Role 949 applied Dec 4')); // the state is part of the link's name
    r.redraw(post({ looks: dismiss(807, 949, 983) }));
    fireEvent.click(btn(131, 'Different'), { detail: 0 });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 3 })));
    const t = (await screen.findByText('Different from all 4. Now scoring.')).closest('[data-message-bar]') as HTMLElement;
    fireEvent.click(within(t).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(posted.at(-1)).toEqual({ url: 'not-duplicate/undo', body: { others: [131] } }));
  });

  it('row Same names that job', async () => {
    draw(post());
    fireEvent.click(btn(983, 'Same'));
    await waitFor(() => expect(posted).toEqual([{ url: 'same', body: { other: 983 } }]));
  });

  it('a refused answer on one row leaves every row as it was', async () => {
    status = 409;
    draw(post());
    fireEvent.click(btn(807, 'Different'));
    await waitFor(() => expect(off(btn(949, 'Different'))).toBe(false));
    expect(posted).toHaveLength(1);
    expect(text()).not.toContain('You said');
    expect(document.querySelectorAll('li button')).toHaveLength(8);
  });

  it('checking: progress, running rows cannot be answered', () => {
    draw(post({ lookProgress: { done: 3, of: 6 }, looks: [look(949), look(807, { verdict: null }), look(983, { verdict: null })] }));
    expect(screen.getByRole('status', { name: '' }).textContent).toBe('Checking 6 jobs… 3 done');
    expect(heading()).toBe('3 jobs to compare.');
    expect([btn(807, 'Same'), btn(807, 'Different'), btn(949, 'Same')].map(off)).toEqual([true, true, false]);
    fireEvent.click(btn(807, 'Different'), { detail: 0 });
    expect(posted).toEqual([]);
    expect(row(807).getByText('Answer once checked')).toBeTruthy();
    expect(row(807).getByText('Checking…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
    expect(text()).not.toContain('not alike');
  });

  it('partly failed: the line, Check again (outline) and failed rows still answerable', async () => {
    const two = [...FOUR(), look(723, { verdict: null }), look(756, { verdict: null })];
    draw(post({ looks: two }));
    expect(screen.getByRole('alert').textContent).toBe("Couldn't check 2 of 6 jobs. This post waits here.");
    expect(row(723).getByText('Not checked')).toBeTruthy();
    expect(row(723).getByText('Compare it yourself')).toBeTruthy();
    expect(off(btn(723, 'Different'))).toBe(false);
    expect(text()).toContain('2 other jobs checked: not alike.“Different from all 6” records them too.');
    const again = screen.getByRole('button', { name: 'Check again' });
    expect(again.className).toContain('border');
    expect(again.getAttribute('data-variant')).toBe('outline');
    fireEvent.click(again);
    await waitFor(() => expect(posted).toEqual([{ url: 'run', body: { kind: 'match' } }]));
  });

  it('a moved copy with a failed look: no Check again (the move run\'s looks never change), the row still answerable', () => {
    draw(post({ status: 'done', stopped: false, outcome: 'Abandoned', moved: { eventId: 10, confidence: 90 }, looks: [look(949), look(131), look(723, { exact: false, via: 'ai', verdict: null, canSame: undefined })] }));
    expect(screen.getByRole('alert').textContent).toContain("Couldn't check 1 of 3 jobs.");
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
    expect(off(btn(723, 'Different'))).toBe(false);
  });

  it.each([[undefined, false], [true, true]] as const)('one look, not waiting (finished by Same): the note offers Different only where the server takes it (%s)', (canDifferent, shown) => {
    draw(post({ status: 'done', outcome: 'Abandoned', stopped: false, copyBlock: false, blockedBy: null, looks: [look(949, { canDifferent })] }));
    expect(!!screen.queryByRole('button', { name: 'Different' })).toBe(shown);
  });

  it('counts as not alike only those the server takes a Different on', () => {
    draw(post({ looks: [...FOUR(), look(55, { exact: false, via: 'ai', verdict: 'different', canDifferent: undefined })] }));
    expect(text()).toContain('2 other jobs checked: not alike.');
  });

  it('all failed: says to look it over, Check again filled', () => {
    draw(post({ looks: [807, 949, 983, 131].map((id) => look(id, { verdict: null })) }));
    expect(screen.getByRole('alert').textContent).toBe("Couldn't check the 4 jobs. This post waits here. Look it over before you re-apply.");
    expect(screen.getByRole('button', { name: 'Check again' }).getAttribute('data-variant')).toBe('default');
  });

  it('capped says so', () => {
    draw(post({ lookCapped: true }));
    expect(text()).toContain('Checked the 12 closest jobs.');
  });

  it('a known post: no "AI:" in the headline, one line with a hidden link icon; answered it reads as research and leaves the count', () => {
    const looks = [look(949, { via: 'post', exact: false, foundAt: DEC20 }), look(131)];
    const r = draw(post({ matchedBy: 'post', looks }));
    expect(heading()).toBe('2 jobs to answer. 2 look the same.');
    expect(text().split('Another post of this job · found Dec 20')).toHaveLength(2);
    expect(document.querySelector('li[data-id="949"] svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(row(949).queryByText('why 949')).toBeNull();
    r.redraw(post({ matchedBy: 'post', looks: [{ ...looks[0], dismissed: true }, looks[1]] }));
    expect(row(949).getByText('Research matched it · Dec 20')).toBeTruthy();
    expect(heading()).toBe('1 job to answer. AI: 1 looks the same.');
  });

  it('Re-apply only with Apply for me on, and it asks first', async () => {
    const off = testQueryClient();
    off.setQueryData(['apply'], { now: null, queue: [], finished: [], paused: false, needsYou: 0, enabled: false });
    render(<QueryClientProvider client={off}><DuplicateNote job={post()} onOpen={() => undefined} detail barred /></QueryClientProvider>);
    expect(screen.queryByRole('button', { name: 'Re-apply' })).toBeNull();
    cleanup();
    draw(post(), { detail: true });
    fireEvent.click(screen.getByRole('button', { name: 'Re-apply' }));
    expect(posted).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm?' }));
    await waitFor(() => expect(posted).toEqual([{ url: 'apply-again', body: { on: true } }]));
  });

  const movedPost = (looks: LookView[], o: Partial<JobSummary> = {}) => post({ status: 'done', stopped: false, outcome: 'Abandoned', moved: { eventId: 10, confidence: 90 }, matchConfidence: 88, looks, ...o });
  const PAIR = () => [look(949, { confidence: 88 }), look(131)];

  it('AI-moved copy: the flagged look\'s number, the count after one answer, and each answer names its job', async () => {
    const r = draw(movedPost(PAIR()));
    for (const s of ['Looks like the same job as:', 'And 1 more.', 'The AI is 88% sure, so it was added to that job.', 'Same keeps this link on that job.']) expect(text()).toContain(s);
    expect(text()).not.toContain('90%');
    fireEvent.click(btn(949, 'Different'));
    await waitFor(() => expect(posted).toEqual([{ url: 'duplicate-answer', body: { same: false, eventId: 10, others: [949] } }]));
    r.redraw(movedPost([{ ...PAIR()[0], dismissed: true }, PAIR()[1]]));
    expect(text()).toContain('1 of 2 answered.');
    expect(text()).toContain('Still to answer:');
    await new Promise((f) => setTimeout(f, 20));
    fireEvent.click(btn(949, 'Undo'), { detail: 0 });
    await waitFor(() => expect(posted[1]).toEqual({ url: 'duplicate-answer/undo', body: { eventId: 10, others: [949] } }));
    await waitFor(() => expect(off(btn(131, 'Same'))).toBe(false));
    fireEvent.click(btn(131, 'Same'), { detail: 0 });
    await waitFor(() => expect(posted[2]).toEqual({ url: 'ok', body: { items: [{ jobId: 1, eventId: 10, same: true, other: 131 }] } }));
  });

  it('a moved copy whose flagged look is "different" never says the move\'s "sure"', () => {
    const d = { matchConfidence: 58, matchVerdict: 'different' as const };
    draw(movedPost([look(949, { verdict: 'different', confidence: 58 }), look(131)], d));
    expect(text()).not.toMatch(/90|sure, so/);
    cleanup();
    draw(movedPost([look(949, { verdict: 'different', confidence: 58 })], d)); // one look: the one-job card
    expect(text()).toContain('Looks like the same job as');
    expect(text()).not.toMatch(/90|% sure/);
  });

  it('press guard: a finger is refused just after its own answer, a key is taken, nothing is held at first', async () => {
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const r = draw(post());
    fireEvent.click(btn(807, 'Different'), { detail: 1 });
    await waitFor(() => expect(document.activeElement?.textContent).toContain('Role 949'));
    await waitFor(() => expect(off(btn(949, 'Different'))).toBe(false));
    now += 799;
    r.redraw(post({ looks: dismiss(807) }));
    fireEvent.click(btn(807, 'Undo'), { detail: 1 }); // the button that took the pressed one's place
    await act(() => new Promise((f) => setTimeout(f, 20)));
    expect(posted).toHaveLength(1);
    fireEvent.click(btn(949, 'Different'), { detail: 1 }); // another row's button did not change
    await waitFor(() => expect(posted).toHaveLength(2));
    await waitFor(() => expect(off(btn(807, 'Undo'))).toBe(false));
    fireEvent.click(btn(807, 'Undo'), { detail: 0 });
    await waitFor(() => expect(posted).toHaveLength(3));
    clock.mockRestore();
  });

  it('the Compare toggle says what a press does, and names the job', () => {
    const onPick = vi.fn();
    draw(post(), { onPick, shown: [949, 131] });
    fireEvent.click(screen.getByRole('button', { name: 'Compare: Role 807, applied Dec 4' }));
    expect(onPick).toHaveBeenCalledWith(807);
    expect(screen.getByRole('button', { name: 'Remove from table: Role 949, applied Dec 4' })).toBeTruthy();
    cleanup();
    draw(post(), { onPick, shown: [949] });
    expect(screen.getByRole('button', { name: 'Show in table: Role 949, applied Dec 4' })).toBeTruthy();
  });

  it('hostile titles stay text; an archived post keeps its rows with no answers', () => {
    const bad = '-A $1 | [x] *y*\nz <i>q</i> ' + 'x'.repeat(200);
    draw(post({ archived: true, looks: [look(949, { job: ref({ id: 949, title: bad, company: bad }) }), look(131)] }), { detail: true });
    expect(row(949).getByRole('button').textContent).toContain(`${bad} - ${bad}`);
    expect(document.querySelector('i:not([aria-hidden])')).toBeNull();
    expect(screen.queryAllByRole('button', { name: /^(Same|Different|Re-apply)/ })).toEqual([]);
  });

  it('a moved copy after Same: "You said Same" with Undo, every other row "Not answered", nothing more asked', async () => {
    draw(movedPost([{ ...PAIR()[0], same: true }, PAIR()[1], look(723, { exact: false, via: 'ai', verdict: null })]));
    expect(row(949).getByText('You said Same')).toBeTruthy();
    expect(row(131).getByText('Not answered')).toBeTruthy();
    expect(row(723).getByText('Not answered')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
    expect(screen.queryAllByRole('button', { name: /^(Same|Different) job/ })).toEqual([]);
    expect(text()).not.toMatch(/Still to answer|Same keeps|not alike/);
    fireEvent.click(btn(949, 'Undo'), { detail: 0 });
    await waitFor(() => expect(posted).toEqual([{ url: 'ok/undo', body: { items: [{ jobId: 1, eventId: 10 }] } }]));
  });

  it('the flagged look and other-title looks with a failed check are rows: named, counted, Check again', () => {
    const failedAi = (id: number, o: Partial<LookView> = {}) => look(id, { exact: false, via: 'ai', verdict: null, confidence: undefined, canSame: undefined, ...o });
    draw(post({ duplicateOf: ref({ id: 131, title: 'Role 131' }), matchFailed: true, matchConfidence: undefined, looks: [look(949), look(807), failedAi(131, { canSame: true }), failedAi(723)] }));
    expect(screen.getByRole('alert').textContent).toBe("Couldn't check 2 of 4 jobs. This post waits here.");
    expect(row(131).getByText('Not checked')).toBeTruthy();
    expect(row(723).getByText('Not checked')).toBeTruthy();
    expect(row(723).queryByRole('button', { name: /^Same job/ })).toBeNull(); // the server takes Same only about a look it asks
    expect(off(btn(723, 'Different'))).toBe(false);
    expect(off(btn(131, 'Same'))).toBe(false); // the flagged look is still asked
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
  });

  it.each([true, false])('a moved copy whose Same the server takes (%s): each row offers Same only then, and Different always', (takes) => {
    // after a plain OK on a copy with several look-alikes the server takes no Same ("no longer in Filtered") and sends no canSame
    draw(post({ moved: { eventId: 10, confidence: 82 }, stopped: false, status: 'done', looks: [look(949, { canSame: takes || undefined }), look(131, { canSame: takes || undefined })] }));
    for (const id of [949, 131]) {
      expect(!!row(id).queryByRole('button', { name: /^Same job/ })).toBe(takes);
      expect(off(btn(id, 'Different'))).toBe(false);
    }
  });

  it('after the undo window "You said Different" stays and its Undo goes, also while the card is on screen', () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 28, 12), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const said = (ms: number) => post({ looks: [look(949, { dismissed: true, undoUntil: new Date(Date.now() + ms).toISOString() }), look(807), look(131)] });
    const undo = () => row(949).queryByRole('button', { name: /^Undo answer on/ });
    try {
      const r = draw(said(-1));
      expect(row(949).getByText('You said Different')).toBeTruthy();
      expect(undo()).toBeNull();
      r.redraw(said(60_000));
      expect(undo()).toBeTruthy();
      act(() => { vi.advanceTimersByTime(59_999); });
      expect(undo()).toBeTruthy();
      act(() => { vi.advanceTimersByTime(1); });
      expect(undo()).toBeNull();
      expect(row(949).getByText('You said Different')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([['waiting', {}], ['moved', { moved: { eventId: 10, confidence: 82 }, stopped: false, status: 'done' as const }]] as const)('a %s copy: a look no Different can name (closed since, or flagging this post) shows its state, with no button', (_n, o) => {
    const closed = ref({ id: 807, title: 'Role 807', company: 'Co1', history: [{ kind: 'done', outcome: 'Abandoned', closed: true, at: DEC20 }] });
    draw(post({ ...o, looks: [look(949), look(807, { job: closed, canSame: undefined, canDifferent: undefined }), look(131, { canSame: undefined, canDifferent: undefined }), look(983, { canDifferent: undefined })] }));
    expect(row(807).getByText('Closed')).toBeTruthy();
    expect(row(983).queryByRole('button', { name: /^Different job/ })).toBeNull(); // each button by its own flag
    expect(off(btn(983, 'Same'))).toBe(false);
    expect(row(131).getByText('Not asked')).toBeTruthy();
    for (const id of [807, 131]) expect(row(id).queryByRole('button', { name: /^(Same job|Different job)/ })).toBeNull();
    expect(off(btn(949, 'Different'))).toBe(false);
  });

  it('the last row a Different can name toasts, with a closed row left: the server carries the post on', async () => {
    draw(post({ looks: [look(949, { dismissed: true }), look(807), look(131, { canSame: undefined, canDifferent: undefined })] }));
    fireEvent.click(btn(807, 'Different'));
    expect(await screen.findByText('Different from all 2. Now scoring.')).toBeTruthy(); // the closed one was never answered
  });

  it('the last asked row toasts even with a failed other-title row left: the server carries the post on', async () => {
    draw(post({ looks: [look(949, { dismissed: true }), look(807), look(723, { exact: false, via: 'ai', verdict: null })] }));
    fireEvent.click(btn(807, 'Different'));
    expect(await screen.findByText('Different from all 2. Now scoring.')).toBeTruthy();
  });

  it.each<[string, 'Same' | 'Different', Partial<JobSummary>]>([
    ['carried', 'Different', { stopped: false, duplicateOf: null, looks: dismiss(807, 949, 983, 131) }],
    ['Done', 'Same', { status: 'done', stopped: false }],
  ])('an answer that ends the card (%s) moves focus to the job title, never the body', async (_n, name, next) => {
    const r = draw(post({ looks: name === 'Different' ? dismiss(807, 949, 983) : FOUR() }));
    btn(131, name).focus();
    fireEvent.click(btn(131, name));
    r.redraw(post(next));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2 })));
    await screen.findByText(name === 'Same' ? 'Link added to Role 131, Co1 (in Finished).' : 'Different from all 4. Now scoring.');
  });

  it('a known post with no date says it is another post, with no dangling words', () => {
    draw(post({ looks: [look(949, { via: 'post', exact: false }), look(131)] }));
    expect(row(949).getByText('Another post of a job you have')).toBeTruthy();
  });
});

describe('ComparePosts, several look-alikes', () => {
  const at = (day: number) => new Date(2026, 11, day, 12).toISOString();
  const SKILLS = ['Python', 'PyTorch', 'LLMs', 'RAG', 'AWS', 'Kubernetes', 'SQL', 'Spark'];
  const role = (id: number, history: HistoryItem[], o: Partial<LookView> = {}, title = `Role ${id}`): LookView =>
    ({ job: ref({ id, title, company: 'Co1', history, url: `https://x.test/${id}` }), exact: true, via: 'title', verdict: 'same', confidence: 82, reason: `why ${id}`, dismissed: false, canSame: true, canDifferent: true, skills: { shared: 6, total: 8 }, ...o });
  const LOOKS = () => [
    role(949, [{ kind: 'applied', at: at(7) }]),
    role(131, [{ kind: 'applied', at: at(3) }], { via: 'ai', exact: false, confidence: 81 }),
    role(983, [{ kind: 'inbox', at: at(20) }], { verdict: 'unsure', confidence: undefined }),
    role(807, [{ kind: 'done', outcome: 'Abandoned', at: at(12) }], { verdict: 'different', confidence: 70 }),
  ];
  const summary = (id: number, o: Partial<JobSummary> = {}) => job(id, { company: 'Co1', title: `Role ${id}`, techs: ['python', 'Go'], ...o });
  const LIST = [summary(949), summary(131, { salaryShort: '$245k' }), summary(983, { workMode: 'Onsite' }), summary(807)];
  const post = (o: Partial<JobSummary> = {}) => job(1, { company: 'Co1', title: 'Role 949', techs: SKILLS, status: 'initialized', stopped: true, score: null, duplicateOf: LOOKS()[0].job, matchedBy: 'title', looks: LOOKS(), ...o });
  let width = 1200;
  let compact = false;
  let resize: Array<() => void> = [];
  const posted: string[] = [];
  beforeEach(() => {
    width = 1200; compact = false; resize = []; posted.length = 0;
    vi.stubGlobal('matchMedia', (q: string) => ({ media: q, get matches() { return q === '(min-width: 1366px)' ? width >= 1366 : compact; }, addEventListener: (_: string, f: () => void) => resize.push(f), removeEventListener: () => undefined }));
    server.use(...['not-duplicate', 'not-duplicate/undo', 'same'].map((p) => http.post(`*/api/jobs/1/${p}`, async ({ request }) => {
      posted.push(`${p} ${await request.text()}`);
      return HttpResponse.json({ eventId: 77 });
    })));
  });
  afterEach(() => vi.unstubAllGlobals());

  function Table({ j, list }: { j: JobSummary; list: JobSummary[] }) {
    const t = useLooksInTable(j);
    return (<>
      <ComparePosts job={j} orig={j.duplicateOf} others={(id) => list.find((x) => x.id === id)} shown={t.shown} onShown={t.setShown} moved={!!j.moved} />
      <DuplicateNote job={j} onOpen={() => undefined} shown={t.shown} onPick={(id) => t.pick(t.shown, id)} />
    </>);
  }
  const draw = (j = post(), list = LIST) => {
    const qc = testQueryClient();
    const tree = (x: JobSummary) => <QueryClientProvider client={qc}><Table j={x} list={list} /></QueryClientProvider>;
    const r = render(tree(j));
    return { redraw: (x: JobSummary) => r.rerender(tree(x)) };
  };
  const table = () => within(screen.getByRole('table'));
  const cols = () => [...document.querySelectorAll<HTMLElement>('thead th[data-th]')].map((t) => Number(t.dataset.th));
  const line = (label: string) => table().getAllByRole('row').find((r) => r.querySelector('th[scope=row]')?.firstChild?.textContent === label)!;
  const cells = (label: string) => [...line(label).querySelectorAll('td')].map((c) => c.textContent);
  const count = () => screen.getByRole('status').textContent;
  const picker = () => screen.queryByRole('combobox') as HTMLSelectElement | null;

  it('below 1366 px: This post and 2 look-alike columns; from 1366 px: 3; a resize re-lays out; a phone starts with 2, the next peeking', () => {
    draw();
    expect(document.querySelectorAll('thead th[scope=col]')).toHaveLength(3);
    expect(count()).toBe('2 of 2 in table.');
    width = 1400; act(() => resize.forEach((f) => f()));
    expect(document.querySelectorAll('thead th[scope=col]')).toHaveLength(4);
    expect(count()).toBe('3 of 3 in table.');
    fireEvent.click(document.querySelector<HTMLElement>('li[data-id="807"] button[aria-label^="Compare:"]')!);
    expect(cols()).toEqual([131, 983, 807]);
    width = 1200; act(() => resize.forEach((f) => f()));
    expect(cols()).toEqual([983, 807]); // a narrower window keeps the latest picks, and nothing was "replaced" by it
    expect(count()).toBe('2 of 2 in table.');
    cleanup(); compact = true; // a wide window that is compact is short, so it keeps two at most
    draw();
    expect(cols()).toEqual([949, 131]);
    expect(count()).toBe('2 of 2 in table.');
    expect(screen.getByRole('heading', { name: 'Compare the posts' })).toBeTruthy();
    expect(picker()!.options[0].textContent).toBe('Swap into table…');
    // three columns at 0.46 of the box each, so the next one peeks; never under 6rem a column
    const { width: w, minWidth } = document.querySelector('table')!.style;
    expect([w, minWidth]).toEqual(['calc(4.875rem + 1.38 * (100% - 4.875rem))', 'calc(22.875rem)']);
    fireEvent.click(screen.getByRole('button', { name: 'Role 131 · applied Dec 3: remove from table' }));
    expect(count()).toBe('1 of 2 in table.');
    expect(screen.getByRole('heading', { name: 'Compare the two posts' })).toBeTruthy();
    expect(document.querySelector('table')!.style.width).toBe(''); // one look-alike: the table fills the box
  });

  it('a column has Open post only for a web address', () => {
    const looks = LOOKS();
    looks[0].job = { ...looks[0].job, url: 'javascript:alert(1)' };
    const j = post({ looks, duplicateOf: looks[0].job });
    draw(j);
    expect(table().getAllByRole('link', { name: /^Open post/ }).map((a) => a.getAttribute('href'))).toEqual([j.url, 'https://x.test/131']);
  });

  it('rows Company, Title, Site, Pay, Place mark each differing cell "Different", and no equal cell', () => {
    draw();
    expect(screen.getByRole('heading', { name: 'Compare the posts' })).toBeTruthy();
    expect(cells('Company')).toEqual(['Co1', 'Co1', 'Co1']);
    expect(cells('Title')).toEqual(['Role 949', 'Role 949', 'Role 131Different']);
    expect(cells('Pay')).toEqual(['$100k', '$100k', '$245kDifferent']);
    expect(line('Company').querySelector('th')!.textContent).toBe('CompanySame');
    expect(line('Pay').querySelector('th')!.textContent).toBe('Pay');
    expect([...line('Pay').querySelectorAll('td')].map((c) => c.classList.contains('bg-mid-soft'))).toEqual([false, false, true]);
    expect(line('Company').innerHTML).not.toContain('bg-mid-soft');
  });

  it('a look-alike the list does not have shows dashes, neither Same nor Different', () => {
    draw(post(), [summary(949)]);
    expect(cells('Pay')).toEqual(['$100k', '$100k', '—']);
    expect(cells('Place')).toEqual(['Remote, Berlin', 'Remote, Berlin', '—']);
    expect(line('Pay').querySelector('th')!.textContent).toBe('Pay');
    expect(cells('Skills')[2]).toBe('6 of 8 match—');
  });

  it('Skills: own "8 skills"; each look "6 of 8 match", shared ones with a check and ", matches" for screen readers', () => {
    draw();
    let [own, first] = [...line('Skills').querySelectorAll('td')];
    // one rule for the count: the server's total, the one every "n of m match" reads
    cleanup(); draw(post({ looks: [{ ...LOOKS()[0], skills: { shared: 2, total: 7 } }] }));
    expect(line('Skills').querySelectorAll('td')[0].textContent).toContain('7 skills');
    cleanup(); draw();
    [own, first] = [...line('Skills').querySelectorAll('td')];
    expect(own.textContent).toBe(`8 skills${SKILLS.join('')}`);
    expect(first.textContent).toBe('6 of 8 matchpython, matchesGo');
    const [hit, miss] = [...first.querySelectorAll('li')];
    expect(hit.querySelector('svg')).toBeTruthy();
    expect(miss.querySelector('svg')).toBeNull();
    expect(own.querySelector('svg')).toBeNull();
  });

  it('Why: the AI reason; a known post says when research found it, and "Research matched it" after Different', () => {
    const known = (dismissed: boolean) => [role(949, [], { via: 'post', foundAt: at(20), dismissed }), LOOKS()[1]];
    const r = draw(post({ looks: known(false) }));
    expect(cells('Why')).toEqual(['', 'Research found this post Dec 20', 'AI: same, 81%why 131']);
    expect(line('Why').querySelector('svg')).toBeTruthy();
    r.redraw(post({ looks: known(true) }));
    expect(cells('Why')[1]).toBe('Research matched it · Dec 20');
  });

  it.each([['the card', 'Compare', 'same'], ['Compare', 'the card', 'same'], ['the card', 'Compare', 'different']] as const)('an answer in flight from %s leaves nothing on %s to press (%s)', async (from, _to, which) => {
    let release!: () => void;
    const held = new Promise<void>((done) => { release = done; });
    server.use(...['same', 'not-duplicate'].map((p) => http.post(`*/api/jobs/1/${p}`, async () => { posted.push(p); await held; return HttpResponse.json({ eventId: 77 }); })));
    draw();
    const onCard = () => within(document.querySelector<HTMLElement>('li[data-id="949"]')!);
    const inTable = () => within(screen.getByRole('group', { name: 'Answer for Role 949, applied Dec 7' }));
    const names = ['Same job as Role 949, applied Dec 7', 'Different job from Role 949, applied Dec 7'];
    const [here, there] = from === 'the card' ? [onCard, inTable] : [inTable, onCard];
    fireEvent.click(here().getByRole('button', { name: names[which === 'same' ? 0 : 1] }));
    await waitFor(() => expect(posted).toHaveLength(1));
    for (const name of names) await waitFor(() => expect(there().getByRole('button', { name }).getAttribute('aria-disabled')).toBe('true'));
    for (const name of names) fireEvent.click(there().getByRole('button', { name }));
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(posted).toHaveLength(1);
    await act(async () => release());
    await waitFor(() => expect(there().getByRole('button', { name: names[0] }).getAttribute('aria-disabled')).not.toBe('true'));
  });

  it('an Undo in flight from the card leaves nothing in the table to press', async () => {
    let release!: () => void;
    const held = new Promise<void>((done) => { release = done; });
    server.use(http.post('*/api/jobs/1/not-duplicate/undo', async () => { posted.push('undo'); await held; return HttpResponse.json({}); }));
    draw(post({ looks: LOOKS().map((l) => (l.job.id === 131 ? { ...l, dismissed: true } : l)) }));
    fireEvent.click(within(document.querySelector<HTMLElement>('li[data-id="131"]')!).getByRole('button', { name: /^Undo answer/ }));
    const different = () => screen.getByRole('group', { name: 'Answer for Role 949, applied Dec 7' }).querySelectorAll('button')[1];
    await waitFor(() => expect(different().getAttribute('aria-disabled')).toBe('true'));
    await act(async () => release());
    await waitFor(() => expect(different().getAttribute('aria-disabled')).not.toBe('true'));
  });

  it.each([true, false])('the list card of a one-look moved copy (said Same: %s): "Different job" only while unanswered, else "You said Same" and Undo', (said) => {
    const look = { ...LOOKS()[0], ...(said && { same: true as const }) };
    const qc = testQueryClient();
    render(<QueryClientProvider client={qc}><DuplicateNote job={post({ moved: { eventId: 5, confidence: 82 }, stopped: false, status: 'done', looks: [look] })} onOpen={() => undefined} /></QueryClientProvider>);
    expect(!!screen.queryByRole('button', { name: copy.copies.different })).toBe(!said);
    expect(!!screen.queryByText('You said Same')).toBe(said);
    expect(!!screen.queryByRole('button', { name: /^Undo answer on Role 949/ })).toBe(said);
  });

  it('after the undo window "You said Same" stays and its Undo goes, also while the card is on screen', () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 28, 12), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const said = (ms: number) => post({ moved: { eventId: 5, confidence: 82 }, stopped: false, status: 'done', looks: [{ ...LOOKS()[0], same: true, undoUntil: new Date(Date.now() + ms).toISOString() }] });
    const qc = testQueryClient();
    const card = (j: JobSummary) => <QueryClientProvider client={qc}><DuplicateNote job={j} onOpen={() => undefined} /></QueryClientProvider>;
    const undo = () => screen.queryByRole('button', { name: /^Undo answer on/ });
    try {
      const r = render(card(said(-1)));
      expect(screen.getByText('You said Same')).toBeTruthy();
      expect(undo()).toBeNull();
      r.rerender(card(said(60_000)));
      expect(undo()).toBeTruthy();
      act(() => { vi.advanceTimersByTime(59_999); });
      expect(undo()).toBeTruthy();
      act(() => { vi.advanceTimersByTime(1); });
      expect(undo()).toBeNull();
      expect(screen.getByText('You said Same')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('after Same, "This post" reads "Another post"', () => {
    draw(post({ moved: { eventId: 5, confidence: 82 }, stopped: false, status: 'done', looks: [{ ...LOOKS()[0], same: true }, LOOKS()[1]] }));
    expect(document.querySelector('thead th')!.textContent).toContain('This postAnother post');
  });

  it('Your answer: a named group with Same and Different, then "You said Different" with Undo; focus stays in the column', async () => {
    const r = draw();
    const group = () => screen.getByRole('group', { name: 'Answer for Role 131, applied Dec 3' });
    const others = screen.getByRole('group', { name: 'Answer for Role 949, applied Dec 7' }).textContent;
    fireEvent.click(within(group()).getByRole('button', { name: 'Different job from Role 131, applied Dec 3' }));
    await waitFor(() => expect(posted).toEqual(['not-duplicate {"others":[131]}']));
    r.redraw(post({ looks: LOOKS().map((l) => (l.job.id === 131 ? { ...l, dismissed: true } : l)) }));
    expect(within(group()).getByText('You said Different')).toBeTruthy();
    const undo = within(group()).getByRole('button', { name: 'Undo answer on Role 131, applied Dec 3' });
    expect(document.activeElement).toBe(undo);
    await waitFor(() => expect(undo.getAttribute('aria-disabled')).not.toBe('true'));
    fireEvent.click(undo, { detail: 0 });
    await waitFor(() => expect(posted[1]).toBe('not-duplicate/undo {"others":[131]}'));
    r.redraw(post());
    expect(document.activeElement).toBe(within(group()).getByRole('button', { name: 'Same job as Role 131, applied Dec 3' }));
    r.redraw(post({ looks: LOOKS().map((l) => (l.job.id === 131 ? { ...l, dismissed: true } : l)) }));
    expect(screen.getByRole('group', { name: 'Answer for Role 949, applied Dec 7' }).textContent).toBe(others);
    expect(cols()).toEqual([949, 131]);
    expect(document.querySelector('li[data-id="131"]')!.textContent).toContain('Remove from table'); // the card's toggle reads the same list
  });

  it('chips name each job with its short state and ×; the picker swaps only on Swap or Enter and says what it replaced', () => {
    draw();
    const card = (id: number) => fireEvent.click(document.querySelector<HTMLElement>(`li[data-id="${id}"] button[aria-label^="Compare:"]`)!);
    card(807);
    expect(count()).toBe('2 of 2 in table. Replaced applied Dec 7.'); // a pick on the card says what it pushed out too
    card(983);
    const chip = () => [...document.querySelectorAll('[data-chip]')].map((b) => b.getAttribute('aria-label'));
    expect(chip()).toEqual(['Role 807 · set aside Dec 12: remove from table', 'Role 983 · in your Inbox: remove from table']);
    expect(screen.getByRole('combobox', { name: 'Add a job to the table' })).toBe(picker());
    expect(picker()!.options[1].textContent).toBe('Role 949 · applied Dec 7, replaces set aside Dec 12');
    fireEvent.change(picker()!, { target: { value: '949' } });
    expect(cols()).toEqual([807, 983]); // choosing alone changes nothing
    fireEvent.click(screen.getByRole('button', { name: 'Swap' }));
    expect(cols()).toEqual([983, 949]);
    expect(count()).toBe('2 of 2 in table. Replaced set aside Dec 12.');
    expect(document.activeElement).toBe(picker());
    fireEvent.change(picker()!, { target: { value: '131' } });
    fireEvent.keyDown(picker()!, { key: 'Enter' });
    expect(cols()).toEqual([949, 131]);
    expect(count()).toBe('2 of 2 in table. Replaced in your Inbox.');
    fireEvent.click(screen.getByRole('button', { name: 'Role 949 · applied Dec 7: remove from table' }));
    expect(cols()).toEqual([131]);
    expect(count()).toBe('1 of 2 in table.');
    const only = screen.getByRole('button', { name: 'Role 131 · applied Dec 3: in table' });
    expect(only.getAttribute('aria-disabled')).toBe('true');
    only.focus();
    fireEvent.click(only);
    expect(cols()).toEqual([131]);
    expect(document.activeElement).toBe(only); // a press on the last one does nothing, and keeps the focus
  });

  it('12 look-alikes with hostile names: 3 columns, the rest in the picker', () => {
    width = 1400;
    const bad = ['a b\nc', '$x|[y]*', '-z', 'w'.repeat(200)];
    const looks = Array.from({ length: 12 }, (_, i) => role(100 + i, [], {}, bad[i % 4]));
    draw(post({ looks, duplicateOf: looks[0].job }), looks.map((l) => summary(l.job.id, { title: l.job.title, techs: bad })));
    expect(cols()).toEqual([100, 101, 102]);
    expect(picker()!.options).toHaveLength(10);
    expect(cells('Skills')[1]).toContain('w'.repeat(200));
  });

  it('one listed look-alike keeps "Compare the two posts", with its skills and no answer row', () => {
    draw(post({ looks: [LOOKS()[0]] }));
    expect(screen.getByRole('heading', { name: 'Compare the two posts' })).toBeTruthy();
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(cells('Skills')[1]).toContain('6 of 8 match');
  });
});

describe('a failed copy check on a job that carried on', () => {
  const look = (id: number, o: Partial<LookView> = {}): LookView => ({ job: ref({ id, title: `Role ${id}` }), exact: false, via: 'ai', verdict: null, dismissed: false, skills: { shared: 0, total: 0 }, ...o });
  beforeEach(() => server.use(http.post('*/api/jobs/:id/run', ({ request }) => { calls.push({ url: new URL(request.url).pathname, body: null }); return new HttpResponse(null, { status: 202 }); })));
  const carried = (o: Partial<JobSummary>) => show({ status: 'ingested', outcome: null, stopped: false, matchFailed: true, duplicateOf: null, blockedBy: null, copyBlock: false, ...o });
  it.each([
    ['every look unchecked', [look(807), look(949)], "Couldn't check 2 similar jobs at this company."],
    ['one look', [look(807)], "Couldn't check 1 similar job at this company."],
    ['some unchecked, one answered', [look(807), look(949, { verdict: 'different' }), look(983, { verdict: 'different' }), look(131, { dismissed: true })], "Couldn't check 1 of 3 similar jobs at this company."],
    ['one unchecked was answered on the other job', [look(807), look(949, { answeredThere: true }), look(983, { verdict: 'different' })], "Couldn't check 1 of 2 similar jobs at this company."],
  ])('%s: says how many, that it went on, and offers Check again', async (_n, looks, said) => {
    carried({ looks });
    expect(screen.getByText(said)).toBeTruthy();
    expect(document.body.textContent).toContain('this job went on to scoring');
    expect(screen.queryByText(copy.copies.failedBold)).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Same|Different|Re-apply)/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].url).toMatch(/jobs\/1\//);
  });
  it('a row with no looks keeps the old line', () => {
    carried({});
    expect(screen.getByText(copy.copies.failedBold)).toBeTruthy();
  });
  it('while checking again it says so, and counts nothing as failed', () => {
    carried({ looks: [look(807), look(949)], lookProgress: { done: 1, of: 2 } });
    expect(screen.getByRole('status').textContent).toBe('Checking 2 jobs… 1 done');
    expect(document.body.textContent).not.toContain("Couldn't check");
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  });
});

// The real run's job 977 card: one listed look (the flag) beside looks the AI judged different. The one Different names them all.
describe('the one-look Different with quiet looks', () => {
  const look = (id: number, o: Partial<LookView> = {}): LookView => ({ job: ref({ id }), exact: true, via: 'title', verdict: 'same', confidence: 82, dismissed: false, canDifferent: true, skills: { shared: 6, total: 8 }, ...o });
  const quiet = (id: number) => look(id, { exact: false, via: 'ai', verdict: 'different' });
  const looks = [look(99), quiet(72), quiet(66), { ...quiet(55), canDifferent: undefined }];
  const ALL = [99, 72, 66];
  const waiting = { status: 'initialized' as const, outcome: null, stopped: true, copyBlock: false, blockedBy: null, matchedBy: 'title' as const, matchConfidence: 82, looks };
  const answers = () => server.use(...['not-duplicate', 'not-duplicate/undo', 'duplicate-answer', 'duplicate-answer/undo'].map((p) =>
    http.post(`*/api/jobs/:id/${p}`, async ({ request }) => { calls.push({ url: new URL(request.url).pathname.replace('/api/jobs/1/', ''), body: await request.json().catch(() => null) }); return HttpResponse.json({ others: [99, 72] }); })));
  const press = () => fireEvent.click(screen.getByRole('button', { name: 'Different' }));
  const undo = async (text: string) => fireEvent.click(within((await screen.findByText(text)).closest('[data-message-bar]') as HTMLElement).getByRole('button', { name: 'Undo' }));

  it('on a waiting card: all named, and Undo names what the answer applied', async () => {
    answers();
    show(waiting);
    press();
    await undo('Co1 is being scored.');
    await waitFor(() => expect(calls).toEqual([{ url: 'not-duplicate', body: { others: ALL } }, { url: 'not-duplicate/undo', body: { others: [99, 72] } }]));
  });

  it('on a note that waits for nothing: all named', async () => {
    answers();
    show({ ...waiting, stopped: false });
    press();
    await waitFor(() => expect(calls).toEqual([{ url: 'not-duplicate', body: { others: ALL } }]));
  });

  it('on a moved copy: all named, and Undo names what the answer applied', async () => {
    answers();
    show({ ...moved(), looks });
    press();
    await undo(copy.rejected.backToast('Co1'));
    await waitFor(() => expect(calls).toEqual([{ url: 'duplicate-answer', body: { same: false, eventId: 10, others: ALL } }, { url: 'duplicate-answer/undo', body: { eventId: 10, others: [99, 72] } }]));
  });

  it.each([
    ['no look takes a Different: never an empty list', { looks: [look(72, { canDifferent: undefined })], stopped: false }],
    ['a job blocked with no flag: the server dismisses the blocking job', { duplicateOf: null, blockedBy: ref(), stopped: false, looks: [quiet(72)] }],
  ])('sends no body when %s', async (_name, o) => {
    answers();
    show({ ...waiting, ...o });
    press();
    await waitFor(() => expect(calls).toEqual([{ url: 'not-duplicate', body: null }]));
  });
});
