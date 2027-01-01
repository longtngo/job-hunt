import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { JobDetail, JobPicks, JobRef, LinkResult, OtherPost } from '@jh/shared';
import { server } from '../../test/setup';
import { detail, openTab, renderWithClient } from '../../test/fixtures';
import { DetailSheet } from './DetailSheet';
import { resetRemoved } from './other-posts';
import { toast } from '@/lib/messages';

vi.mock('@/lib/messages', async (orig) => ({ ...await orig<typeof import('@/lib/messages')>(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const ref = (id: number, title: string, company: string): JobRef => ({ id, title, company, companySource: 'post', via: [], url: 'https://a.example/1', status: 'done', archived: false,
  history: [{ kind: 'done', at: new Date(2026, 11, 16, 12).toISOString(), ended: 'passed' }] });
const GOV = ref(419, 'Staff Engineer, AI Governance', 'Harbor AI');
const dice: OtherPost = { urlKey: 'dice', url: 'https://dice.example/1', site: 'Dice', title: null, employer: false };
const PICKS: JobPicks = { company: 'Harbor AI', near: [{ id: 419, title: GOV.title, company: 'Harbor AI', standing: 'Passed Dec 16', site: 'Ashby' }],
  rest: [{ id: 9, title: 'Backend Engineer', company: 'Toast', standing: 'To decide', site: 'LinkedIn' }, { id: 8, title: 'Frontend Engineer', company: 'Toast', standing: 'Applied Dec 2', site: 'Dice' }] };

const sent: [string, unknown][] = [];
let answers: (LinkResult | number | Promise<LinkResult>)[] = [];
let served: JobDetail;
const open = async (items: OtherPost[] = [dice]) => {
  served = detail(1, { otherPosts: { state: items.length ? 'done' : 'not-searched', items, searchedAt: new Date().toISOString() } });
  const r = renderWithClient(<DetailSheet id={1} onClose={vi.fn()} />);
  await openTab(/^(Job p|P)ost$/);
  return r;
};
const answer = async (request: Request, path: string) => {
  sent.push([path, await request.json()]);
  const a = await answers.shift()!;
  return typeof a === 'number' ? HttpResponse.json({ message: 'no' }, { status: a }) : HttpResponse.json(a);
};
beforeEach(() => {
  sent.length = 0;
  answers = [];
  vi.mocked(toast).mockClear();
  server.use(
    http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json({ ...served, id: Number(params.id) })),
    http.get('*/api/jobs/:id/runs', () => HttpResponse.json([])),
    http.get('*/api/jobs/:id/picks', () => HttpResponse.json(PICKS)),
    http.post('*/api/jobs/:id/links', ({ request, params }) => answer(request, `${String(params.id)}/links`)),
    http.post('*/api/jobs/:id/same-as', ({ request, params }) => answer(request, `${String(params.id)}/same-as`)),
    http.post('*/api/jobs/links/undo', async ({ request }) => { sent.push(['undo', await request.json()]); return new HttpResponse(null, { status: 204 }); }),
  );
});
afterEach(() => { resetRemoved(); localStorage.removeItem('jh-detail-folds'); });

const plus = () => screen.getByRole('button', { name: 'Add a link' });
const box = () => screen.getByLabelText<HTMLInputElement>('Link to another post of this job');
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const paste = (text: string) => { fireEvent.click(plus()); fireEvent.change(box(), { target: { value: text } }); press('Add'); };
const linked = (o: Partial<Extract<LinkResult, { state: 'linked' }>> = {}): LinkResult => ({ state: 'linked', change: 5, site: 'Ashby', into: ref(1, 'This', 'Acme'), ...o });

describe('Add a link under "Other posts of this job"', () => {
  it('a job with no other post has the section and its plus; the box takes the cursor, unfolds the list, and Escape gives the cursor back', async () => {
    await open();
    expect(screen.queryByText('Dice')).toBeNull();
    fireEvent.click(plus());
    expect([document.activeElement, screen.getByText('Dice').tagName, plus().getAttribute('aria-expanded')]).toEqual([box(), 'A', 'true']);
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect([screen.queryByLabelText('Link to another post of this job'), document.activeElement]).toEqual([null, plus()]);
  });

  it('nothing searched: still there', async () => {
    await open([]);
    expect(screen.getByRole('heading', { name: 'Other posts of this job' })).toBeTruthy();
    expect(plus()).toBeTruthy();
  });

  it('words that are no link are never sent; an address without its https is', async () => {
    await open();
    paste('harbor ai staff engineer');
    expect(screen.getByRole('alert').textContent).toBe('That is not a web link. Copy it from the address bar.');
    expect(sent).toEqual([]);
    answers = [linked()];
    fireEvent.change(box(), { target: { value: 'jobs.ashbyhq.com/harbor/1' } });
    expect(screen.queryByRole('alert')).toBeNull();
    press('Add');
    await screen.findByText('Ashby added.');
    expect(sent).toEqual([['1/links', { url: 'https://jobs.ashbyhq.com/harbor/1' }]]);
  });

  it('added: said with its Undo, the cursor on the heading; Undo takes that change back', async () => {
    await open();
    answers = [linked()];
    paste('https://x.example/1');
    const line = await screen.findByText('Ashby added.');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: /Other posts of this job/ }));
    fireEvent.click(within(line).getByRole('button', { name: 'Undo' }));
    await screen.findByText('Undone.');
    expect(sent.at(-1)).toEqual(['undo', { change: 5 }]);
  });

  it('here already: says so and marks that row until the link is changed', async () => {
    await open();
    answers = [{ state: 'here', urlKey: 'dice' }];
    paste('https://dice.example/1');
    await screen.findByText('This link is already here.');
    const row = () => screen.getByText('Dice').closest('li')!.className;
    expect(row()).toContain('bg-mid-soft');
    fireEvent.change(box(), { target: { value: 'https://dice.example/2' } });
    expect(row()).not.toContain('bg-mid-soft');
  });

  it.each([
    ['post', /^This link is on another job: Staff Engineer, AI Governance, Harbor AI\.$/, 'Move it here', linked({ from: GOV }), 'Moved here from Staff Engineer, AI Governance.'],
    ['job', /^This link is already a job of yours: Staff Engineer, AI Governance, Harbor AI \(you passed Dec 16\)\.$/, 'Same job', linked(), 'Ashby added. Staff Engineer, AI Governance is now another post of this job.'],
  ] as const)('on another job (%s): asked first, and the yes names that job', async (state, question, yes, done, text) => {
    await open();
    answers = [{ state, job: GOV }, done];
    paste('https://x.example/1');
    await screen.findByText(question);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: yes }));
    press(yes);
    await screen.findByText(text);
    expect(sent.map(([, b]) => b)).toEqual([{ url: 'https://x.example/1' }, { url: 'https://x.example/1', confirm: 419 }]);
  });

  it('Different job adds nothing and says so', async () => {
    await open();
    answers = [{ state: 'job', job: GOV }];
    paste('https://x.example/1');
    fireEvent.click(await screen.findByRole('button', { name: 'Different job' }));
    expect(screen.getByText('Link not added. It stays a job of its own.')).toBeTruthy();
    expect(sent).toHaveLength(1);
  });

  it('a job you applied to stays, and the other way round is offered', async () => {
    await open();
    answers = [{ state: 'job', job: GOV }, { state: 'kept', why: 'applied', reverse: true, job: GOV }, linked({ into: GOV })];
    paste('https://x.example/1');
    fireEvent.click(await screen.findByRole('button', { name: 'Same job' }));
    await screen.findByText(/^You applied to Staff Engineer, AI Governance, Harbor AI, so it stays a job of its own\. Make .+ another post of it instead\?$/);
    press('Yes, that one');
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Now another post of Staff Engineer, AI Governance, Harbor AI.', expect.anything()));
    expect(sent.at(-1)).toEqual(['1/same-as', { into: 419 }]);
  });

  it('a failed add keeps the link in the box; while one is out nothing is sent twice and nothing closes it', async () => {
    await open();
    let go!: (r: LinkResult) => void;
    answers = [500, new Promise<LinkResult>((r) => { go = r; })];
    paste('https://x.example/1');
    await screen.findByText("Couldn't add the link. It is still in the box. Try again.");
    expect(box().value).toBe('https://x.example/1');
    press('Add');
    await screen.findByText('Adding...');
    fireEvent.submit(box().form!);
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(box()).toBeTruthy();
    await act(async () => go(linked()));
    await screen.findByText('Ashby added.');
    expect(sent).toHaveLength(2);
  });
});

describe('Same job as another... in the menu', () => {
  const pick = async () => {
    await open();
    const more = screen.getAllByRole('button', { name: /^More actions for/ })[0];
    fireEvent.pointerDown(more, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Same job as another...' }));
    return within(await screen.findByRole('dialog', { name: 'Which job is the same?' }));
  };

  it('lists the company first, finds by any word, walks by arrows, and Enter takes the only one', async () => {
    const d = await pick();
    await d.findByText('At Harbor AI, closest title first');
    expect(d.getByText('This one becomes another post of the job you pick.')).toBeTruthy();
    expect(d.getAllByRole('listitem').map((l) => l.textContent)).toEqual(['Staff Engineer, AI GovernanceHarbor AI · Passed Dec 16 · Ashby', 'Backend EngineerToast · To decide · LinkedIn', 'Frontend EngineerToast · Applied Dec 2 · Dice']);
    const search = d.getByLabelText('Find by title or company');
    act(() => search.focus());
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(document.activeElement!.textContent).toContain('AI Governance');
    fireEvent.change(search, { target: { value: 'nothing here' } });
    expect(d.getByText('No job of yours matches "nothing here". Try fewer words.')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'toast back' } });
    expect(d.getByText('1 job')).toBeTruthy();
    answers = [linked({ into: ref(9, 'Backend Engineer', 'Toast') })];
    fireEvent.keyDown(search, { key: 'Enter' });
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Now another post of Backend Engineer, Toast.', expect.anything()));
    expect(sent).toEqual([['1/same-as', { into: 9 }]]);
    const { undo } = vi.mocked(toast).mock.calls[0][1]!;
    await act(async () => { await undo!.run(); });
    expect(sent.at(-1)).toEqual(['undo', { change: 5 }]);
  });

  it('while one is out the picked row keeps the cursor and a second press sends nothing', async () => {
    let land!: (r: LinkResult) => void;
    answers = [new Promise<LinkResult>((r) => { land = r; })];
    const d = await pick();
    const row = (await d.findByText('Backend Engineer')).closest('button')!;
    row.focus();
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    fireEvent.click(row);
    await waitFor(() => expect(row.getAttribute('aria-disabled')).toBe('true'));
    fireEvent.click(row);
    expect(document.activeElement).toBe(row);
    await act(async () => { land(linked()); });
    expect(sent.filter(([path]) => path === '1/same-as')).toHaveLength(1);
  });

  it('a job that stays says why; Cancel goes back to the list, the other way round names the picked one', async () => {
    const d = await pick();
    answers = [{ state: 'kept', why: 'work', reverse: true, job: ref(1, 'This', 'Acme') }, { state: 'kept', why: 'hand', reverse: false, job: ref(1, 'This', 'Acme') }, { state: 'kept', why: 'work', reverse: true, job: ref(1, 'This', 'Acme') }, linked({ site: 'Ashby' })];
    const go = async () => fireEvent.click((await d.findByText(GOV.title)).closest('button')!);
    await go();
    expect((await d.findByRole('alert')).textContent).toContain('This, Acme has your notes, chat, scores or resume, so it stays a job of its own. Make Staff Engineer, AI Governance, Harbor AI another post of it instead?');
    fireEvent.click(d.getByRole('button', { name: 'Cancel' }));
    await go();
    await d.findByText('You typed This, Acme by hand, so it stays a job of its own.');
    expect(d.queryByRole('button', { name: 'Yes, that one' })).toBeNull();
    fireEvent.click(d.getByRole('button', { name: 'Cancel' }));
    await go();
    fireEvent.click(await d.findByRole('button', { name: 'Yes, that one' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Ashby added. Staff Engineer, AI Governance is now another post of this job.', expect.anything()));
    expect(sent.at(-1)).toEqual(['419/same-as', { into: 1 }]);
  });
});
