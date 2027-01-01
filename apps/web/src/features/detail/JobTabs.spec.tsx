import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { toast } from '@/lib/messages';
import type { JobDetail, JobRef, Round, ScoreOutput } from '@jh/shared';
import { server } from '../../test/setup';
import { company, detail, openTab, parse, testQueryClient } from '../../test/fixtures';
import { DetailSheet } from './DetailSheet';
import type { Lists } from './ActionBar';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const AI: ScoreOutput = { score: 5.8, rationale: 'r', strengths: [], gaps: [], dealbreakersHit: [], breakdown: { skills: 4, level: 7, location: 10, pay: 4, bonus_equity: null, culture: 4 } }; // 29 / 5 = 5.8
const calls: { method: string; path: string; body: unknown }[] = [];
let current: JobDetail;
let fail: string[] = [];
let gate: Promise<void> | null = null; // writes wait for it
const onClose = vi.fn();
const qcRef: { qc?: ReturnType<typeof testQueryClient> } = {};

/** The panel on `d`, the server answering every write and remembering it; a path ending in one of `fail` answers 500. */
async function open(d: JobDetail, lists?: Lists, onRule?: (t: string) => void) {
  current = d;
  server.use(
    http.get('*/api/jobs/:id', () => HttpResponse.json(current)),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
    http.all('*/api/*', async ({ request }) => {
      const path = new URL(request.url).pathname;
      if (request.method === 'GET') return undefined;
      const text = await request.text();
      calls.push({ method: request.method, path, body: text.startsWith('{') ? JSON.parse(text) : undefined });
      await gate;
      return fail.some((f) => path.endsWith(f)) ? HttpResponse.json({ message: 'The line changed.' }, { status: 500 }) : HttpResponse.json({ eventId: 7 });
    }),
  );
  const qc = (qcRef.qc = testQueryClient());
  const sheet = (id: number | null) => <QueryClientProvider client={qc}><DetailSheet id={id} lists={lists} onRule={onRule} onClose={onClose} /></QueryClientProvider>;
  const view = render(sheet(d.id));
  await screen.findByRole('button', { name: 'Close' });
  // The job closed and opened again: a new view of it.
  reopen = async () => { view.rerender(sheet(null)); await waitFor(() => expect(document.querySelector('[data-job-view]')).toBeNull()); view.rerender(sheet(d.id)); await screen.findByRole('button', { name: 'Close' }); };
}
let reopen: () => Promise<void>;
const refetch = async (next: JobDetail) => { current = next; await act(() => qcRef.qc!.invalidateQueries()); };
const panel = () => screen.getByRole('tabpanel');
const sent = () => calls.filter((c) => !c.path.endsWith('/viewed') && !c.path.endsWith('/run'));
const lastToast = () => vi.mocked(toast).mock.calls.at(-1) as unknown as [string, { undo?: { run: () => void } }];
beforeEach(() => { calls.length = 0; fail = []; gate = null; onClose.mockClear(); vi.mocked(toast).mockClear(); vi.mocked(toast.error).mockClear(); });

describe('the box that names the company', () => {
  const searched = (sinceRead: boolean) => detail(1, { parse: { ...parse, postedBy: [{ name: 'Ladders', kind: 'agency' }] }, companyResearch: company({ client: { name: 'Depot', how: 'search', sure: 'low' }, sinceRead }) });

  it.each([[true, false], [false, true]])('typed text, the open box and focus stay when a refetch moves the client in or out of the box (%s to %s)', async (from, to) => {
    await open(searched(from));
    await openTab(/^Company/);
    fireEvent.click(within(panel()).getByRole('button', { name: 'Not the company?' }));
    const box = within(panel()).getByRole('textbox', { name: 'Company name' }) as HTMLInputElement;
    box.focus();
    fireEvent.change(box, { target: { value: 'Half typ' } });
    await refetch(searched(to));
    await waitFor(() => expect(!!within(panel()).queryByRole('heading', { name: 'The company: Depot' })).toBe(to));
    expect(within(panel()).getByRole('textbox', { name: 'Company name' })).toBe(box);
    expect(box.value).toBe('Half typ');
    expect(document.activeElement).toBe(box);
  });
});

describe('a company name being typed', () => {
  const unnamedJob = (running: boolean) => detail(1, { company: 'Client not named', companySource: 'notNamed', via: ['Ladders'], parse: { ...parse, companyName: '' }, companyResearch: { client: null, why: null, research: null, pay: null, refreshError: null, sinceRead: true, refreshing: false, searchedAt: '2026-12-01T12:00:00.000Z' } as unknown as JobDetail['companyResearch'], progress: running ? { step: 3, label: 'Looking', phase: 'finding' } : undefined });
  const boxes = () => screen.queryAllByRole('textbox', { name: 'Company name' }) as HTMLInputElement[];

  it.each([['the header', 0], ['the Company tab', 1]])('stays in %s when a research run starts', async (_where, i) => {
    await open(unnamedJob(false));
    await openTab(/^Company/);
    fireEvent.click(screen.getAllByRole('button', { name: 'I know the company' })[i]);
    fireEvent.change(boxes()[0], { target: { value: 'Half typ' } });
    const box = boxes()[0];
    await refetch(unnamedJob(true));
    await waitFor(() => expect(within(panel()).queryAllByTestId('skeleton').length).toBeGreaterThan(0));
    expect(boxes()).toEqual([box]);
    expect(box.value).toBe('Half typ');
  });
});

describe('pay and company', () => {
  const pay = { figures: [], summary: null, error: null, title: null, checkedAt: '2026-12-01T12:00:00.000Z' };
  const companyTab = async (o: Partial<JobDetail>) => { await open(detail(1, o)); await openTab(/^Company/); return within(panel()); };

  it('a pay lookup that ran and found nothing says so', async () => {
    const s = await companyTab({ companyResearch: company({ pay }) });
    expect(s.getByText('Outside pay:', { exact: false }).textContent).toBe('Outside pay: Nothing found');
  });

  it("words after a pay source's address are shown", async () => {
    const figure = { source: 'Levels', title: null, figure: '$1', shape: 'point' as const, low: null, high: null, basis: 'base' as const, asOf: null, url: 'https://a.com/x (Senior SWE, NYC)' };
    const s = await companyTab({ companyResearch: company({ pay: { ...pay, figures: [figure] } }) });
    expect(s.getByRole('link', { name: 'Levels' }).getAttribute('href')).toBe('https://a.com/x');
    expect(s.getByText('(Senior SWE, NYC)')).toBeTruthy();
  });

  const conflicting = (value: string | null, own: boolean) => {
    const c = company();
    return { companyResearch: { ...c, research: { ...c.research!, own, facts: [{ key: 'culture' as const, value, sources: [], vsPost: 'conflicting' as const }] } } };
  };
  it('a topic counts a conflict with the post', async () => {
    expect((await companyTab(conflicting('Loud.', true))).getByText('1 conflict with the post')).toBeTruthy();
  });
  it.each([["another job's research", 'Loud.', false], ['a fact with no value', null, true]] as const)('no conflict count for %s', async (_l, value, own) => {
    expect((await companyTab(conflicting(value, own))).queryByText(/conflicts? with the post/)).toBeNull();
  });

  it('a stopped copy is not offered Research this company', async () => {
    const other: JobRef = { id: 2, company: 'Acme', companySource: 'post', via: [], url: 'https://x.com/2', status: 'applied', archived: false, title: 'Engineer', history: [] };
    const s = await companyTab({ status: 'initialized', stopped: true, duplicateOf: other, score: null, scoreDetail: null, companyResearch: null });
    expect(s.getByRole('heading', { name: 'Not researched yet' })).toBeTruthy();
    expect(s.queryByRole('button', { name: 'Research this company' })).toBeNull();
  });
});

describe('the post that could not be read', () => {
  const failed = () => detail(1, { status: 'initialized', score: null, scoreDetail: null, parse: null, companyResearch: null, error: { run: 'read', kind: 'blocked', message: 'Login' } });
  const choose = () => fireEvent.change(screen.getByLabelText('PDF of the job post'), { target: { files: [new File(['%PDF'], 'post.pdf', { type: 'application/pdf' })] } });

  it('Read it takes nothing while a chosen PDF is sent', async () => {
    await open(failed());
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    server.use(http.post('*/api/jobs/:id/source/file', async () => { await gate; return HttpResponse.json({}); }));
    fireEvent.change(screen.getByLabelText('Paste the job post text'), { target: { value: 'typed' } });
    const read = screen.getByRole('button', { name: 'Read it' });
    choose();
    await waitFor(() => expect(read.getAttribute('aria-disabled')).toBe('true'));
    release();
    await waitFor(() => expect(read.getAttribute('aria-disabled')).toBeNull());
  });

  it("Read it clears the PDF's refusal", async () => {
    fail = ['/source/file'];
    await open(failed());
    choose();
    expect((await screen.findByRole('alert')).textContent).toBe('The line changed.');
    fireEvent.change(screen.getByLabelText('Paste the job post text'), { target: { value: 'typed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Read it' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});

describe('rounds: focus', () => {
  const round = (id: number, n: number): Round => ({ id, n, kind: `Kind ${n}`, scheduledAt: '2026-12-24T12:00:00.000Z', people: [], notes: '', outcome: null });
  const job = (rounds: Round[]) => detail(1, { status: 'screening', rounds });
  const progress = async (rounds: Round[]) => { await open(job(rounds)); await openTab(/^Progress/); };
  const btn = (name: string) => screen.getByRole('button', { name });
  const press = (name: string) => { btn(name).focus(); fireEvent.click(btn(name)); };
  const field = () => screen.getByLabelText('What kind of round');

  it('Add a round opens on the first field; Cancel and Save go back to the button', async () => {
    await progress([]);
    press('Add a round');
    expect(document.activeElement).toBe(field());
    press('Cancel');
    await waitFor(() => expect(document.activeElement).toBe(btn('Add a round')));
    press('Add a round');
    fireEvent.change(field(), { target: { value: 'Tech' } });
    press('Save round');
    await waitFor(() => expect(document.activeElement).toBe(btn('Add a round')));
  });

  it('Edit opens on the first field; Cancel and Save go back to Edit', async () => {
    await progress([round(7, 1)]);
    press('Edit round 1');
    expect(document.activeElement).toBe(field());
    press('Cancel');
    await waitFor(() => expect(document.activeElement).toBe(btn('Edit round 1')));
    press('Edit round 1');
    press('Save round');
    await waitFor(() => expect(document.activeElement).toBe(btn('Edit round 1')));
  });

  it.each([['the next round\'s Edit', [round(7, 1), round(8, 2)], 'Edit round 2'], ['Add a round after the last', [round(7, 1)], 'Add a round']])('after Delete, focus goes to %s', async (_l, rounds, name) => {
    await progress(rounds);
    server.use(http.delete('*/api/rounds/7', () => { current = job(rounds.slice(1)); return HttpResponse.json({}); }));
    press('Delete round 1');
    press('Delete');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete round 1' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(btn(name)));
  });

  it("a round's day reads with its weekday", async () => {
    await progress([round(7, 1)]);
    expect(within(screen.getByRole('region', { name: 'Round 1' })).getByText(/^Thu, Dec 24/)).toBeTruthy();
  });
});

describe('scores on a job filtered for its score', () => {
  const rejected = (o: object = {}) => ({ jobId: 1, eventId: 70, below: 6, score: 5.8, refresh: false, at: '2026-12-01T12:00:00.000Z', ...o });
  const lists: Lists = { line: 6, rejected: [rejected()] };
  const job = (o: Partial<JobDetail> = {}) => detail(1, { status: 'done', score: 5.8, scoreDetail: AI, yourScores: {}, ...o });
  const edit = () => fireEvent.click(screen.getByRole('button', { name: 'Edit scores' }));
  const drag = (label: string, n: number) => {
    const el = within(panel()).getByRole('slider', { name: new RegExp(`^${label}:`) });
    fireEvent.input(el, { target: { value: String(n) } });
    fireEvent.change(el, { target: { value: String(n) } });
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const save = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

  it('below the line: says so, and the button only saves', async () => {
    await open(job(), lists);
    edit();
    expect(within(panel()).getByText('5.8 is still below your line of 6.')).toBeTruthy();
    drag('Skills', 4);
    save('Save scores');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save scores' })).toBeNull());
    expect(sent()).toEqual([]);
  });

  it('above the line: Save and move to Inbox saves then moves, says it once, and Undo puts back both', async () => {
    await open(job(), lists);
    edit();
    drag('Skills', 9); // 34 / 5 = 6.8
    expect(within(panel()).getByText('6.8 is above your line of 6.')).toBeTruthy();
    save('Save and move to Inbox');
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(sent()).toEqual([{ method: 'PUT', path: '/api/jobs/1/scores', body: { skills: 9 } }, { method: 'POST', path: '/api/jobs/1/move-back', body: { eventId: 70 } }]);
    calls.length = 0;
    current = job({ yourScores: { skills: 9 } }); // what the server holds now
    act(() => { lastToast()[1].undo!.run(); });
    await waitFor(() => expect(sent()).toEqual([{ method: 'POST', path: '/api/jobs/1/move-back/undo', body: { eventId: 7 } }, { method: 'PUT', path: '/api/jobs/1/scores', body: { skills: null } }]));
  });

  const hold = () => { let release!: () => void; gate = new Promise<void>((r) => { release = r; }); return release; };
  const away = () => reopen();
  const off = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-disabled') === 'true';
  const raised = async () => { await open(job(), lists); edit(); drag('Skills', 9); };
  const out = async () => { const release = hold(); save('Save and move to Inbox'); await waitFor(() => expect(sent()).toHaveLength(1)); await away(); return release; };

  it('a view opened while the save is out takes nothing, and the save moves the job once', async () => {
    await raised();
    const release = await out();
    await waitFor(() => expect(off('Save and move to Inbox')).toBe(true));
    expect(off('Cancel')).toBe(true);
    for (const el of within(panel()).getAllByRole('slider')) expect(el.hasAttribute('inert')).toBe(true);
    save('Save and move to Inbox');
    current = job({ yourScores: { skills: 9 } });
    release();
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit scores' })).toBeTruthy());
    expect(sent().map((c) => c.path)).toEqual(['/api/jobs/1/scores', '/api/jobs/1/move-back']);
  });

  it('when that save fails, nothing moves and the view opened meanwhile can send it again', async () => {
    fail = ['/scores'];
    await raised();
    const release = await out();
    await waitFor(() => expect(off('Save and move to Inbox')).toBe(true));
    release();
    await waitFor(() => expect(off('Save and move to Inbox')).toBe(false));
    expect(sent().map((c) => c.path)).toEqual(['/api/jobs/1/scores']);
    fail = [];
    save('Save and move to Inbox');
    await waitFor(() => expect(sent().map((c) => c.path)).toEqual(['/api/jobs/1/scores', '/api/jobs/1/scores', '/api/jobs/1/move-back']));
  });

  const moved = async () => {
    await raised();
    save('Save and move to Inbox');
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    current = job({ yourScores: { skills: 9 } });
    calls.length = 0;
  };
  const undo = () => act(() => { lastToast()[1].undo!.run(); });

  it('an Undo whose ratings cannot be put back says the job is back and the scores stayed', async () => {
    await moved();
    fail = ['/scores'];
    undo();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/is back in Filtered, but your new scores stayed\. The line changed\.$/)));
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it('Undo leaves a rating that was changed again since', async () => {
    await moved();
    current = job({ yourScores: { skills: 8 } });
    undo();
    await waitFor(() => expect(sent().map((c) => c.path)).toEqual(['/api/jobs/1/move-back/undo']));
    await new Promise((r) => setTimeout(r, 50));
    expect(sent().map((c) => c.path)).toEqual(['/api/jobs/1/move-back/undo']);
  });

  it('Escape on a waiting edit that holds no focus drops it; the next one closes the job', async () => {
    await raised();
    await away();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Edit scores' })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    await away();
    expect(screen.getByRole('button', { name: 'Edit scores' })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('a job held at 2 whose score is lower says its own score', async () => {
    const low = { skills: 1, level: 1, location: 1, pay: 1, bonus_equity: null, culture: 1 };
    await open(job({ score: 1, scoreDetail: { ...AI, score: 1, breakdown: low, dealbreakersHit: ['on-call'] } }), lists);
    expect(within(panel()).getByText(/^Held at 1\.0 because/)).toBeTruthy();
  });

  it('a failed save moves nothing and keeps the edit', async () => {
    fail = ['/scores'];
    await open(job(), lists);
    edit();
    drag('Skills', 9);
    save('Save and move to Inbox');
    expect((await screen.findByRole('alert')).textContent).toContain('save');
    expect(sent().map((c) => c.path)).toEqual(['/api/jobs/1/scores']);
    expect(screen.getByRole('button', { name: 'Save and move to Inbox' })).toBeTruthy();
  });

  it('a failed move says the scores stay saved', async () => {
    fail = ['/move-back'];
    await open(job(), lists);
    edit();
    drag('Skills', 9);
    save('Save and move to Inbox');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Your scores are saved, but Co1 could not be moved to your Inbox. The line changed.'));
    expect(toast).not.toHaveBeenCalled();
  });

  it('scores you saved already clear the line: Save and move sends only the move', async () => {
    await open(job({ yourScores: { skills: 9 } }), lists);
    edit();
    save('Save and move to Inbox');
    await waitFor(() => expect(sent().map((c) => c.path)).toEqual(['/api/jobs/1/move-back']));
  });

  const held = job({ score: 2, scoreDetail: { ...AI, score: 2, dealbreakersHit: ['on-call'] } });
  const WHY = /^Held at 2 because the post breaks one of your rules, so changing scores would not bring it back\./;

  it('held at 2 by a rule: no Edit scores, the reason, and the way to the rules', async () => {
    const onRule = vi.fn();
    await open(held, { line: 6, rejected: [rejected({ score: 2, dealbreaker: 'on-call' })] }, onRule);
    expect(screen.queryByRole('button', { name: 'Edit scores' })).toBeNull();
    expect(within(panel()).getByText(WHY)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'See the rules' }));
    expect(onRule).toHaveBeenCalledWith('#preferences h2');
  });

  it.each([['a line of 2, which a score of 2 clears', held, { line: 2, rejected: [rejected({ score: 1 })] }], ['a capped job that is not filtered', { ...held, status: 'ingested' as const }, undefined]])('Edit scores stays with %s', async (_l, d, l) => {
    await open(d, l);
    expect(screen.getByRole('button', { name: 'Edit scores' })).toBeTruthy();
    expect(screen.queryByText(WHY)).toBeNull();
  });
});

describe('copies', () => {
  const other: JobRef = { id: 2, company: 'Co1', companySource: 'post', via: [], url: 'https://x.com/2', status: 'applied', archived: false, title: 'Engineer', history: [{ kind: 'applied', at: '2026-12-21T12:00:00.000Z' }] };
  const waiting = (o: Partial<JobDetail> = {}) => detail(1, { status: 'initialized', stopped: true, score: null, scoreDetail: null, companyResearch: null, duplicateOf: other, matchedBy: 'ai', matchConfidence: 72, ...o });
  const note = () => screen.getByTestId('copy-note');
  const badge = () => within(document.querySelector('[data-job-view]') as HTMLElement).getByTestId('score').textContent;

  it('under your line: says which line', async () => {
    await open(waiting());
    act(() => { qcRef.qc!.setQueryData(['profile'], { dupAuto: { enabled: true, min: 85 } }); });
    await waitFor(() => expect(note().textContent).toContain('Not sure this is the same job as Engineer (applied Dec 21). The AI is 72% sure, below your 85%, so it waits for you.'));
  });

  it('not sure: amber, the whole sentence, and "?" as the score', async () => {
    await open(waiting({ matchVerdict: 'unsure' }));
    expect(note().dataset.tone).toBe('warn');
    expect(note().textContent).toContain('Not sure this is the same job as Engineer (applied Dec 21). The AI is 72% sure, so it waits for you.');
    expect(badge()).toBe('?AI: not sure');
  });

  it('filtered out by the AI: blue, the whole sentence, no "Moved to Done"', async () => {
    await open(waiting({ status: 'done', stopped: false, matchConfidence: 94, duplicateOf: { ...other, status: 'snoozed' }, moved: { eventId: 9, confidence: 94 } }));
    expect(note().dataset.tone).toBe('info');
    expect(note().textContent).toContain('Looks like the same job as Engineer (snoozed). The AI is 94% sure, so it was filtered out.');
    expect(document.querySelector('[data-job-view]')!.textContent).not.toContain('Moved to Done');
    expect(badge()).toContain('94%');
  });

  it('a failed check: amber, and "?" as the score', async () => {
    await open(waiting({ matchFailed: true, matchConfidence: undefined }));
    expect(note().dataset.tone).toBe('warn');
    expect(note().textContent).toContain('The check for copies did not finish. This may be the same job as Engineer (applied Dec 21).');
    expect(badge()).toBe('?Copy check failed');
  });

  it('values that differ only in case or spaces are the same', async () => {
    await open(waiting({ title: '  ENGINEER ', company: 'co1', duplicateOf: { ...other, company: 'Co1' } }));
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows.slice(0, 2).map((r) => r.firstElementChild!.textContent)).toEqual(['CompanySame', 'TitleSame']);
  });
});

describe('small things on the job view', () => {
  it('each note button has a tooltip', async () => {
    await open(detail(1, { scoreDetail: AI }));
    const notes = within(panel()).getAllByRole('button', { name: /note on/ });
    expect(notes).toHaveLength(6);
    for (const b of notes) expect(b.title).toBe(b.getAttribute('aria-label'));
  });

  it('the bonus criterion reads in words; what the scorer learned and Don\'t adjust look the same', async () => {
    await open(detail(1, { scoreDetail: AI, learning: { kind: 'adjusted', items: [{ criterion: 'bonus_equity', net: 1, because: 'x' }], before: 5, after: 6, deletedShaped: false, dropped: null } }));
    expect(within(panel()).getByText('Bonus and equity')).toBeTruthy();
    fireEvent.click(within(panel()).getByRole('button', { name: /learned from you/ }));
    expect(within(panel()).getByTestId('adjusted').textContent).toBe('bonus and equity +1, x');
    const [see, dont] = ['See what the scorer learned', "Don't adjust this job"].map((name) => within(panel()).getByRole('button', { name }));
    expect(dont.dataset.variant).toBe('link');
    expect(dont.className).toBe(see.className);
  });

  it("on the job's record no row is tinted, only the word is marked", async () => {
    await open(detail(1, { status: 'applied', applyRecords: [{ runId: 3, at: '2026-12-21T12:00:00.000Z', record: { host: 'h', pages: 1, answered: 0, tookControl: 0, confirmation: null, sent: [], fields: [{ page: 1, label: 'Why', value: 'Because', source: 'guess' }] } }] }));
    await openTab(/^Progress/);
    fireEvent.click(within(panel()).getByRole('button', { name: 'Show what was sent, Dec 21' }));
    const row = within(panel()).getByText('Because').closest('tr')!;
    expect(row.dataset.marked).toBe('check');
    expect(row.className).not.toContain('mid-soft');
    expect(within(row).getByText('check').className).toContain('text-mid');
  });
});

describe("the post's line aimed at applicants or AI", () => {
  const LINE = 'Please mention the word PANGOLIN when applying.';
  const chip = (name: string) => screen.queryByRole('button', { name });

  it.each([
    ['word', 'Post asks for a word', "Mention it yourself. Fill the form won't add it.", 'bg-muted'],
    ['ai', 'Post has a line for AI', 'Only AI is asked. Leave it out.', 'bg-mid-soft'],
  ] as const)('%s: the chip opens the Job post tab and focuses the block, in the same colour', async (kind, name, words, tone) => {
    await open(detail(5, { postLine: { kind, quote: LINE } }));
    expect(screen.queryByRole('group', { name: /job post says/ })).toBeNull(); // not drawn before the tab's first visit
    const b = chip(name)!;
    expect(b.className).toContain(tone);
    expect(b.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(b);
    expect(screen.getByRole('tab', { name: 'Job post' }).getAttribute('aria-selected')).toBe('true');
    const group = screen.getByRole('group', { name: `The job post says: “${LINE}” ${words}` });
    expect(document.activeElement).toBe(group);
    expect(group.className).toContain(tone);
    // Above Technologies, and still there after a look at another tab (the tab's memory).
    expect(group.compareDocumentPosition(within(panel()).getByText('Technologies'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await openTab('Company');
    expect(screen.getByRole('tab', { name: 'Company' }).getAttribute('aria-selected')).toBe('true');
    expect(group.isConnected).toBe(true); // a visited tab is kept
    await openTab('Job post');
    expect(within(panel()).getByText(words)).toBeTruthy();
    fireEvent.click(chip(name)!);
    expect(document.activeElement).toBe(within(panel()).getByRole('group', { name: /job post says/ }));
  });

  it('no line, no chip and no block', async () => {
    await open(detail(5, { postLine: null }));
    expect(chip('Post asks for a word') ?? chip('Post has a line for AI')).toBeNull();
    await openTab('Job post');
    expect(screen.queryByText('The job post says:')).toBeNull();
  });
});

describe('what you sent (backlog 249)', () => {
  const sentView = { jobId: 1, company: 'Acme', title: 'Engineer', state: 'sent', error: null, cannot: null, review: null, edited: false, approved: null, same: null, undo: null, sent: { id: 5, at: '2026-12-12T10:00:00.000Z', source: 'job', name: 'AD-Acme-1.pdf', copy: null } };
  const applied = detail(1, { status: 'applied', timeline: [{ fromStatus: null, toStatus: 'ingested', outcome: null, note: null, at: '2026-12-11T10:00:00.000Z' }, { fromStatus: 'ingested', toStatus: 'applied', outcome: null, note: null, at: '2026-12-12T10:00:00.000Z', resumeSent: true }] });

  it.each([true, false])('Optimized resumes on %s: the move whose resume is known leads to it only while on', async (on) => {
    server.use(
      http.get('*/api/career', () => HttpResponse.json({ on, state: 'none', error: null, reading: [], resume: null, linkedin: null, questions: [], career: null, unplaced: [], news: null, added: 0, gone: 0 })),
      http.get('*/api/resumes/general', () => HttpResponse.json({ state: 'ready', approvedAt: null, uploadedName: 'cv.pdf' })),
      http.get('*/api/resumes/jobs', () => HttpResponse.json([])),
      http.get('*/api/resumes/jobs/1', () => HttpResponse.json(sentView)),
    );
    await open(applied);
    await waitFor(() => expect(screen.queryAllByRole('tab', { name: 'Resume' })).toHaveLength(on ? 1 : 0));
    await openTab(/^Progress/);
    const links = within(panel()).queryAllByRole('button', { name: 'See what you sent' });
    expect(links).toHaveLength(on ? 1 : 0);
    if (!on) return;
    fireEvent.click(links[0]);
    await waitFor(() => expect(panel().textContent).toContain('What Acme has. It cannot be changed.'));
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Resume' }));
  });
});
