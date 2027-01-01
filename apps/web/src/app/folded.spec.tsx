// A link folded into a job you have (backlog 289): its Compare page, and the job's other posts.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { FoldedLink, JobDetail, JobRef, OtherPost } from '@jh/shared';
import { detail, job, noLearning, openTab, skillsData, testQueryClient } from '../test/fixtures';
import { server } from '../test/setup';
import { resetRemoved } from '@/features/detail/other-posts';
import App from './app';

const ROOT: JobRef = { id: 1, company: 'Co1', companySource: 'post', via: [], url: 'https://boards.greenhouse.io/co1/1', status: 'done', archived: false, title: 'Backend Engineer',
  history: [{ kind: 'done', outcome: 'Abandoned', ended: 'passed', at: '2026-12-04T12:00:00.000Z' }] };
const link = (id: number, o: Partial<FoldedLink> = {}): FoldedLink => ({ jobId: id, eventId: id * 10, at: '2026-12-20T12:00:00.000Z', by: 'app', confidence: 95, waiting: true, mine: true, title: `Role ${id}`, company: `Co${id}`, url: `https://www.linkedin.com/jobs/view/${id}`, into: ROOT, ...o });
const post = (id: number): OtherPost => ({ urlKey: `k${id}`, url: `https://s${id}.example/1`, site: `Site${id}`, title: null, employer: false, folded: { jobId: id, at: '2026-12-20T12:00:00.000Z', confidence: 95 } });

/** The links folded into job 1 now: an unfold takes one out, its Undo puts it back; a Same leaves it folded and answered. */
let links: FoldedLink[];
const out = new Set<number>(), said = new Set<number>();
let calls: [string, unknown][];
/** A post of job 1 that is no link of yours, beside the folded ones. */
let plain: OtherPost[];
const now = () => links.filter((l) => !out.has(l.jobId)).map((l) => (said.has(l.jobId) ? { ...l, waiting: false } : l));
const served = (id: number): JobDetail => {
  const l = now().find((x) => x.jobId === id);
  if (l) return detail(id, { company: l.company, title: l.title, url: l.url, status: 'done', outcome: 'Abandoned', notes: 'x', stale: true, matching: true, scoreShare: 80,
    // The direct target is another folded copy: "Your job" is the root.
    duplicateOf: { ...ROOT, id: 102, title: 'The middle copy' }, moved: { eventId: l.eventId } as JobDetail['moved'],
    foldedInto: { job: ROOT, eventId: l.eventId, at: l.at, by: l.by, ...(l.confidence !== undefined && { confidence: l.confidence }), waiting: l.waiting } });
  // Job 2 has other posts of its own, and the folded 101 in its company history.
  if (id === 2) return detail(2, { company: 'Co2', title: 'Second', otherPosts: { state: 'done', searchedAt: '2026-12-20T12:00:00.000Z', items: [{ urlKey: 'z', url: 'https://z.example/1', site: 'Zed', title: null, employer: false }] },
    companyJobs: [{ ...ROOT, id: 101, title: 'Role 101', same: false }] });
  if (id !== 1) return detail(id, { company: `Co${id}` });
  return detail(1, { title: ROOT.title, otherPosts: { state: 'not-searched', items: [...plain, ...now().map((x) => post(x.jobId))] } });
};
const write = (path: string, f: (id: number, body: { items?: { jobId: number }[] }) => object) => http.post(`*/api/${path}`, async ({ params, request }) => {
  const body = (await request.json().catch(() => ({}))) as { items?: { jobId: number }[] };
  calls.push([new URL(request.url).pathname.replace('/api/', ''), body]);
  return HttpResponse.json(f(Number(params.id), body));
});

beforeEach(() => {
  links = [link(101), link(103)];
  out.clear(); said.clear(); calls = []; plain = [];
  resetRemoved();
  localStorage.removeItem('jh-detail-folds');
  server.use(
    http.get('*/api/jobs', () => HttpResponse.json({ noProfile: false, rejected: [], line: 5, jobs: [job(1, { title: ROOT.title, company: 'Co1' }), job(2), ...[...out].map((id) => job(id))], folded: now() })),
    http.get('*/api/jobs/:id', ({ params }) => HttpResponse.json(served(Number(params.id)))),
    write('jobs/:id/unfold', (id) => { out.add(id); return { eventId: id * 100 }; }),
    write('jobs/:id/unfold/undo', (id) => { out.delete(id); return {}; }),
    write('jobs/rejected/ok', (_, b) => { for (const i of b.items!) said.add(i.jobId); return {}; }),
    write('jobs/rejected/ok/undo', (_, b) => { for (const i of b.items!) said.delete(i.jobId); return {}; }),
    http.post('*/api/jobs/:id/viewed', () => HttpResponse.json({})),
    http.get('*/api/jobs/:id/chat', () => HttpResponse.json({ messages: [], busy: false })),
    http.get('*/api/skills', () => HttpResponse.json(skillsData())),
    http.get('*/api/profile', () => HttpResponse.json({ preferences: {}, resumeFile: 'r.pdf', version: 1, staleCount: 0, autoDismiss: { enabled: false, below: 5, quiet: false }, apply: {} })),
    http.get('*/api/learning', () => HttpResponse.json(noLearning)),
    http.get('*/api/apply/answers', () => HttpResponse.json([])),
    http.get('*/api/apply/live', () => new HttpResponse(null, { status: 204 })),
    http.get('*/api/searches', () => HttpResponse.json({ searches: [] })),
  );
});

const open = (url: string) => {
  window.history.replaceState(null, '', url);
  return render(<QueryClientProvider client={testQueryClient()}><App /></QueryClientProvider>);
};
const pane = () => screen.getByRole('region', { name: 'Open job' });
const inPane = () => within(pane());
const press = (name: string | RegExp) => fireEvent.click(inPane().getByRole('button', { name }));
const row = (id: number) => document.querySelector<HTMLElement>(`article[data-job-id="${id}"]`);
const message = (text: string) => screen.findByText(text, { selector: ':not([data-announcer] *)' });
const onCompare = () => waitFor(() => expect(inPane().getByRole('columnheader', { name: /^This link/ })).toBeTruthy());
const onRoot = () => waitFor(() => expect(inPane().getByRole('heading', { level: 2, name: ROOT.title! })).toBeTruthy());
const note = () => inPane().getByText(/This link is another post of/).closest('p')!.textContent;

it('a deep link: Filtered with the link open, set beside the root, with only its two answers and no stepper, rating or notes; Escape goes to its row', async () => {
  // With Optimized resumes on, the link still gets no Resume tab (248).
  server.use(http.get('*/api/career', () => HttpResponse.json({ on: true, state: 'none', error: null, reading: [], resume: null, linkedin: null, questions: [], career: null, unplaced: [], news: null, added: 0, gone: 0 })));
  open('/?job=101');
  await onCompare();
  await waitFor(() => expect(screen.getAllByText('Resumes').length).toBeGreaterThan(0)); // the switch is read
  expect(note()).toBe('This link is another post of Backend Engineer (you passed Dec 4). The app was 95% sure, so it was added to that job.');
  expect(inPane().getByRole('columnheader', { name: /^Your job/ })).toBeTruthy();
  expect(inPane().queryByText('The middle copy')).toBeNull();
  expect(inPane().getByRole('button', { name: 'Filtered' })).toBeTruthy();
  expect(inPane().queryByRole('button', { name: /^(Score again|More actions|Ask about|Next job|Previous job|Close|Move back)/ })).toBeNull();
  expect(inPane().getAllByRole('tab').map((t) => t.textContent)).toEqual(['Compare', 'Job post', 'Company', 'Progress']);
  expect(inPane().getByRole('link', { name: 'Open post on LinkedIn' }).getAttribute('href')).toBe('https://www.linkedin.com/jobs/view/101');
  await openTab('Progress');
  expect(inPane().getByRole('heading', { name: 'Timeline' })).toBeTruthy();
  expect(inPane().queryByRole('textbox')).toBeNull();
  expect(inPane().queryByRole('heading', { name: /Notes|round/i })).toBeNull();
  expect(inPane().queryByRole('button', { name: /^Your score|^Rate/ })).toBeNull();
  await waitFor(() => expect(row(101)!.getAttribute('aria-current')).toBe('true'));
  act(() => row(101)!.focus());
  fireEvent.keyDown(row(101)!, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('columnheader')).toBeNull());
  expect(calls).toEqual([]);
  await waitFor(() => expect(document.activeElement).toBe(row(101)));
});

it('Same job clears that one link and closes on the next row; Undo puts it back', async () => {
  open('/?job=101');
  await onCompare();
  press('Same job');
  await message('Cleared. The link stays on Backend Engineer, Co1.');
  expect(calls).toEqual([['jobs/rejected/ok', { items: [{ jobId: 101, eventId: 1010, same: true }] }]]);
  await waitFor(() => expect(document.activeElement).toBe(row(103)));
  expect(screen.queryByRole('columnheader')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(row(101)).toBeTruthy());
  expect(calls[1]).toEqual(['jobs/rejected/ok/undo', { items: [{ jobId: 101, eventId: 1010 }] }]);
});

it('Different job takes that link out and closes; Undo names the unfold\'s event', async () => {
  open('/?list=filtered&job=101');
  await onCompare();
  press('Different job');
  await message('Role 101, Co101 is its own job now. It goes to To decide once scored.');
  await waitFor(() => expect(document.activeElement).toBe(row(103)));
  expect(screen.queryByRole('columnheader')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(row(101)).toBeTruthy());
  expect(calls).toEqual([['jobs/101/unfold', {}], ['jobs/101/unfold/undo', { eventId: 10100 }]]);
});

it('a link you said is the same says so and has no Same job', async () => {
  links = [link(101, { by: 'person', confidence: undefined, waiting: false })];
  open('/?job=101');
  await onCompare();
  expect(note()).toBe('This link is another post of Backend Engineer (you passed Dec 4). You said it is the same job.');
  expect(inPane().queryByRole('button', { name: 'Same job' })).toBeNull();
});

it('a job that folds while it is on screen takes no finger\'s press aimed at the old buttons', async () => {
  links = [];
  const qc = testQueryClient();
  window.history.replaceState(null, '', '/?job=101');
  render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
  await waitFor(() => expect(inPane().getByRole('tab', { name: 'Company' })).toBeTruthy());
  links = [link(101)];
  await act(() => qc.invalidateQueries());
  await onCompare();
  // Past the 200 ms every decision waits on a job that just came: the page that changed under you waits longer.
  await act(() => new Promise((r) => setTimeout(r, 300)));
  fireEvent.click(inPane().getByRole('button', { name: 'Different job' }), { detail: 1 });
  fireEvent.click(inPane().getByRole('button', { name: 'Same job' }), { detail: 1 });
  await act(() => new Promise((r) => setTimeout(r, 30)));
  expect(calls).toEqual([]);
});

it('a page that folds under you in To decide goes back to Filtered, to its group\'s header', async () => {
  links = [];
  const qc = testQueryClient();
  window.history.replaceState(null, '', '/?job=101');
  render(<QueryClientProvider client={qc}><App /></QueryClientProvider>);
  await waitFor(() => expect(inPane().getByRole('tab', { name: 'Company' })).toBeTruthy());
  links = [link(101)];
  await act(() => qc.invalidateQueries());
  await onCompare();
  expect(inPane().getByRole('button', { name: 'Filtered' })).toBeTruthy();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  await waitFor(() => expect(window.location.search).toBe('?list=filtered'));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Links added to a job you have/ })));
});

it('a link to a folded job from another job\'s page opens it in Filtered', async () => {
  open('/?job=2');
  await openTab(/^History/);
  fireEvent.click(await inPane().findByRole('button', { name: 'Role 101' }));
  await onCompare();
  expect(window.location.search).toBe('?list=filtered&job=101');
});

const openPosts = async () => {
  open('/?job=1');
  await openTab('Job post');
  fireEvent.click(within(inPane().getByRole('heading', { name: /Other posts/ })).getByRole('button'), { detail: 1 });
};
const posts = () => [...document.querySelectorAll('[data-other-posts] li')].map((li) => li.textContent);
const postsHeading = () => inPane().getByRole('heading', { name: /Other posts/ });

it('Compare from the job\'s other posts: Back to the job returns to that row\'s Compare', async () => {
  await openPosts();
  expect(posts()).toEqual(['Site101Added Dec 20, 95% sureCompare', 'Site103Added Dec 20, 95% sureCompare']);
  expect(inPane().queryByRole('button', { name: /^Not this job/ })).toBeNull();
  press('Compare: Site103');
  await onCompare();
  press('Back to the job');
  await onRoot();
  const onItsCompare = () => waitFor(() => expect(document.activeElement).toBe(inPane().getByRole('button', { name: 'Compare: Site103' })));
  await onItsCompare();
  // Forward onto the Compare again, and the way back is still that row.
  act(() => window.history.forward());
  await onCompare();
  press('Back to the job');
  await onRoot();
  await onItsCompare();
  // Gone on to another job, the way back is over: this one opens as any job does.
  fireEvent.click(row(2)!);
  await waitFor(() => expect(inPane().getByRole('heading', { level: 2, name: 'Second' })).toBeTruthy());
  fireEvent.click(row(1)!);
  await onRoot();
  expect(inPane().getByRole('tab', { selected: true }).textContent).not.toBe('Job post');
});

it('a Compare left for another job ends the way back', async () => {
  await openPosts();
  press('Compare: Site101');
  await onCompare();
  fireEvent.click(row(2)!);
  await waitFor(() => expect(inPane().getByRole('heading', { level: 2, name: 'Second' })).toBeTruthy());
  fireEvent.click(row(1)!);
  await onRoot();
  expect(inPane().getByRole('tab', { selected: true }).textContent).not.toBe('Job post');
});

it('Different job on a Compare opened from the job goes back to its other posts\' heading, and Undo brings the row back there', async () => {
  links = [link(101)]; // the only one: the section stays for its heading
  await openPosts();
  press('Compare: Site101');
  await onCompare();
  press('Different job');
  await onRoot();
  await act(() => new Promise((r) => setTimeout(r, 300))); // the job is read again
  await waitFor(() => expect(document.activeElement).toBe(postsHeading()));
  expect(posts()).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(posts()).toHaveLength(1));
});

it('Undo of a Different made in Filtered goes to its row, never to another job\'s other posts', async () => {
  open('/?list=filtered&job=101');
  await onCompare();
  press('Different job');
  await message('Role 101, Co101 is its own job now. It goes to To decide once scored.');
  fireEvent.click(screen.getByRole('button', { name: /^To decide/ }));
  await waitFor(() => expect(row(2)).toBeTruthy());
  fireEvent.click(row(2)!);
  await openTab('Job post');
  expect(inPane().getByRole('heading', { name: /Other posts/ })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(calls.at(-1)![0]).toBe('jobs/101/unfold/undo'));
  await act(() => new Promise((r) => setTimeout(r, 300)));
  expect(document.activeElement).not.toBe(postsHeading());
});

it('Undo of an arrow\'s Different, pressed on another job, leaves that job\'s other posts alone', async () => {
  await openPosts();
  press('Different job: Site101');
  await waitFor(() => expect(posts()).toHaveLength(1));
  fireEvent.click(row(2)!);
  await openTab('Job post');
  const undo = await screen.findByRole('button', { name: 'Undo' });
  fireEvent.click(undo);
  await waitFor(() => expect(calls.at(-1)![0]).toBe('jobs/101/unfold/undo'));
  await act(() => new Promise((r) => setTimeout(r, 300)));
  expect(document.activeElement).not.toBe(postsHeading());
});

it('a plain post\'s × and Undo work beside the folded links, which stay', async () => {
  plain = [{ urlKey: 'p', url: 'https://p.example/1', site: 'Plain', title: null, employer: false }];
  server.use(http.patch('*/api/jobs/:id/posts', () => HttpResponse.json({})));
  await openPosts();
  press('Not this job: Plain');
  expect(posts().slice(1)).toEqual(['Site101Added Dec 20, 95% sureCompare', 'Site103Added Dec 20, 95% sureCompare']);
  await act(() => new Promise((r) => setTimeout(r, 400))); // a held press on what took the ×'s place does nothing
  press(/^Undo.*Plain/);
  await waitFor(() => expect(posts()[0]).toBe('Plain'));
  expect(posts()).toHaveLength(3);
});

it('the arrows in other posts: focus on the heading, which stays with no row left, and each Undo brings back its own row in place', async () => {
  await openPosts();
  press('Different job: Site101');
  expect(document.activeElement).toBe(postsHeading());
  await waitFor(() => expect(posts()).toHaveLength(1));
  await waitFor(() => expect(inPane().getByRole('button', { name: 'Different job: Site103' })).toHaveProperty('disabled', false));
  await act(() => new Promise<void>((r) => setTimeout(r, 360))); // a row that moved up takes no press at once
  press('Different job: Site103');
  await waitFor(() => expect(posts()).toEqual([]));
  expect(postsHeading()).toBeTruthy();
  // The newest message first: 103's, then 101's.
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(posts()).toEqual(['Site103Added Dec 20, 95% sureCompare']));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(posts()).toEqual(['Site101Added Dec 20, 95% sureCompare', 'Site103Added Dec 20, 95% sureCompare']));
  expect(calls.map((c) => c[0])).toEqual(['jobs/101/unfold', 'jobs/103/unfold', 'jobs/103/unfold/undo', 'jobs/101/unfold/undo']);
});
