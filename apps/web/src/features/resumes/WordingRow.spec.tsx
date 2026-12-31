import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { WordingChange, WordingMissing, WordingView } from '@jh/shared';
import { toast, useMessage } from '@/lib/messages';
import { COMPACT } from '@/lib/use-compact';
import { renderWithClient } from '../../test/fixtures';
import { server } from '../../test/setup';
import { ResumesPage } from './ResumesPage';

const change = (id: string, o: Partial<WordingChange> = {}): WordingChange =>
  ({ id, lineId: `l${id}`, job: null, kind: 'reworded', terms: [], plus: [], old: 'Ran Postgres.', ai: 'Ran PostgreSQL.', text: 'Ran PostgreSQL.', reason: 'x', checked: null, status: 'new', ...o });
const skill = (term: string, answer: WordingMissing['answer'] = null): WordingMissing => ({ term, key: term.toLowerCase(), spellings: [term], jobs: 3, home: null, answer });
const view = (o: Partial<WordingView> = {}, changes: WordingChange[] = [], missing: WordingMissing[] = []): WordingView => ({
  state: 'ready', under: null, error: null, needsMatches: false, updatedAt: 7, draft: { terms: [], changes, missing, jobs: 4, removed: 0 },
  doc: null, contact: null, hash: null, ids: {}, jobs: [], lists: [], ...o,
});
const NONE = view({ state: 'none', draft: null });
const FINDING = (changes: WordingChange[] = []) => view({ state: 'finding', under: changes.length ? 'ready' : 'none', ...(!changes.length && { draft: null }) }, changes);
/** Two changes, one still to decide, and one skill to answer beside an answered one. */
const WAITING = view({}, [change('1'), change('2', { status: 'old' }), change('3', { checked: 'Ran PostgreSQL.' })], [skill('GCP'), skill('Go', { used: false })]);
const GENERAL = { state: 'ready', reason: null, action: null, check: null, hash: 'g1', approvedAt: null, changed: false, looks: false, uploadedName: 'cv.pdf', generalName: 'AD-Resume.pdf', career: 'done' };

/** `now`: what the next read of the wording answers; `found`: what a Find leaves. */
function serve(first: WordingView, on = true) {
  const api = { now: first, found: FINDING(), reads: 0, finds: 0, stops: 0, approved: 0 };
  server.use(
    http.get('*/api/career', () => HttpResponse.json({ on, state: 'done', error: null, reading: [], resume: null, linkedin: null, questions: [], career: null, unplaced: [], news: null, added: 0, gone: 0 })),
    http.get('*/api/resumes/general', () => HttpResponse.json(GENERAL)),
    http.get('*/api/resumes/general/view', () => HttpResponse.json({ html: 'Alex Doe' })),
    http.post('*/api/resumes/general/approve', () => { api.approved++; return HttpResponse.json(GENERAL); }),
    http.get('*/api/resumes/general/wording', () => { api.reads++; return HttpResponse.json(api.now); }),
    http.post('*/api/resumes/general/wording/find', () => { api.finds++; api.now = api.found; return HttpResponse.json(api.now); }),
    http.post('*/api/resumes/general/wording/stop', () => { api.stops++; api.now = api.now.draft ? view({ error: 'Stopped.' }, api.now.draft.changes) : view({ state: 'stopped', draft: null }); return HttpResponse.json(api.now); }),
  );
  return api;
}
const Said = () => <output>{useMessage()?.text}</output>;
const said = () => document.querySelector('output')!.textContent;
const real = window.matchMedia;
const phone = () => { window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never; };
const onInbox = vi.fn();
const open = (first: WordingView, on = true) => {
  const api = serve(first, on);
  renderWithClient(<><ResumesPage onCareer={vi.fn()} onProfile={vi.fn()} onInbox={onInbox} /><Said /></>);
  return api;
};
afterEach(() => { window.matchMedia = real; window.history.replaceState(null, ''); act(() => toast.dismiss()); });

const row = () => screen.getByRole('button', { name: /^General resume/ });
const region = () => within(screen.getByRole('region', { name: 'General resume' }));
const find = (name: string | RegExp) => region().findByRole('button', { name });
const query = (name: string | RegExp) => region().queryByRole('button', { name });
const line = (text: string | RegExp) => region().findByText((_, e) => !!e?.matches('[data-wording-line]') && (typeof text === 'string' ? e.textContent === text : text.test(e.textContent!)));
const press = async (el: HTMLElement, o = {}) => { await act(async () => { fireEvent.click(el, o); }); };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 50)); });
/** The next poll, asked for now: a test does not wait two seconds for it. */
const land = async (api: ReturnType<typeof serve>, now: WordingView) => {
  api.now = now;
  await act(async () => { window.dispatchEvent(new Event('visibilitychange')); });
};

describe('the way to the wording review', () => {
  it('switch off: no wording request and no button', async () => {
    const api = open(NONE, false);
    await screen.findByRole('heading', { name: 'General resume' });
    await settle();
    expect([api.reads, query('Improve wording')]).toEqual([0, null]);
  });

  it('nothing yet: says what it costs; finding shows Stop; the landing is said, and Review opens the review', async () => {
    const api = open(NONE);
    await line('Improve wording uses one Claude call.');
    const improve = await find('Improve wording');
    await press(improve);
    await line('Finding words jobs ask for…');
    expect(row().textContent).toContain('Finding…');
    // It keeps its place, and takes no second press.
    expect(query('Improve wording')!.getAttribute('aria-disabled')).toBe('true');
    expect(query('Stop')).toBeTruthy();
    await land(api, WAITING);
    await waitFor(() => expect(said()).toBe('4 new suggestions are ready.'));
    expect(api.finds).toBe(1);
  });

  it('a second press while the search is being asked for is not sent', async () => {
    const api = open(NONE);
    let answer!: () => void;
    const held = new Promise<void>((r) => { answer = r; });
    server.use(http.post('*/api/resumes/general/wording/find', async () => { api.finds++; await held; return HttpResponse.json(NONE); }));
    const improve = await find('Improve wording');
    await press(improve);
    await settle();
    await press(improve);
    // A second one would wait its turn behind the first, so it shows only once the first is answered.
    await act(async () => { answer(); });
    await settle();
    expect(api.finds).toBe(1);
  });

  it('a landing while the review is open is not said', async () => {
    window.history.pushState({ jhWording: true }, '');
    const api = open(FINDING([change('1')]));
    await screen.findByRole('region', { name: 'Wording for your resume' });
    await waitFor(() => expect(api.reads).toBeGreaterThan(0));
    await settle();
    await land(api, WAITING);
    await settle();
    expect(said()).toBe('');
  });

  it('opening the review from the row takes the message away', async () => {
    const api = open(FINDING());
    await line('Finding words jobs ask for…');
    await land(api, WAITING);
    await waitFor(() => expect(said()).toBe('4 new suggestions are ready.'));
    await press(await find(/^Review/));
    await waitFor(() => expect(said()).toBe(''));
  });

  it('phone: the focus goes to the title when Stop goes and no line takes its place', async () => {
    phone();
    const api = open(FINDING([change('1')]));
    await press(row());
    (await find('Stop')).focus();
    await land(api, WAITING);
    await waitFor(() => expect(document.activeElement).toBe(region().getByRole('heading', { name: 'General resume' })));
  });

  it('the landing waits behind a message that offers Undo', async () => {
    const api = open(FINDING());
    await line('Finding words jobs ask for…');
    act(() => toast('Approved.', { undo: { said: 'Undone.', failed: 'No.', run: async () => undefined } }));
    await land(api, WAITING);
    await find(/^Review/);
    expect(said()).toBe('Approved.');
  });

  it('a search that failed over a draft says why, keeps Review, and is no landing', async () => {
    const api = open(FINDING([change('1')]));
    await line('Finding words. Your suggestion stays until then.');
    await land(api, view({ error: 'Could not make suggestions: busy.' }, [change('1')]));
    expect((await region().findByRole('alert')).textContent).toBe('Could not make suggestions: busy.');
    expect([query(/^Review/) !== null, query('Try again'), said()]).toEqual([true, null, '']);
  });

  it('counts what is still to decide, in the line and in the list', async () => {
    open(WAITING);
    await line('1 wording suggestion and 1 skill to check');
    expect(row().textContent).toContain('2 to check');
    expect(query('Review: 1 wording suggestion and 1 skill')).toBeTruthy();
    // Nothing landed while the page was open.
    expect(said()).toBe('');
  });

  it('suggestions wait: Approve is "as is", outlined, and says they are still here', async () => {
    const api = open(WAITING);
    const approve = await find('Approve as is, without the wording suggestions');
    expect([approve.textContent, approve.dataset.variant]).toEqual(['Approve as is', 'outline']);
    await waitFor(() => expect(approve.getAttribute('aria-disabled')).toBeNull());
    await press(approve);
    await waitFor(() => expect(said()).toBe('Approved as it is. The wording suggestions are still here.'));
    expect(api.approved).toBe(1);
    expect(query(/^Review/)).toBeTruthy();
  });

  it('an approved draft waits for nothing: Approve and Improve wording are as ever', async () => {
    const api = open(view({ state: 'approved' }, [change('1')]));
    api.found = FINDING();
    await press(await find('Improve wording'));
    await waitFor(() => expect(api.finds).toBe(1));
    expect(query('Approve as is, without the wording suggestions')).toBeNull();
  });

  it('a search after Approve has no suggestions waiting, though the approved draft is still there', async () => {
    open(view({ state: 'finding', under: 'approved' }, [change('1')]));
    await line('Finding words jobs ask for…');
    expect(query('Approve as is, without the wording suggestions')).toBeNull();
  });

  it.each([
    ['Improve wording', 'find', NONE, 'New suggestions are being found.', FINDING()],
    ['Stop', 'stop', FINDING(), 'Nothing is being found.', WAITING],
  ])('%s refused with a 409 reads again and leaves no alert behind', async (name, path, first, message, then) => {
    const api = open(first);
    server.use(http.post(`*/api/resumes/general/wording/${path}`, () => { api.now = then; return HttpResponse.json({ message }, { status: 409 }); }));
    await press(await find(name));
    await waitFor(() => expect(api.reads).toBeGreaterThan(1));
    await settle();
    if (then.state === 'finding') await land(api, WAITING);
    await line('1 wording suggestion and 1 skill to check');
    await waitFor(() => expect(said()).toBe('4 new suggestions are ready.'));
    expect(region().queryByRole('alert')).toBeNull();
  });

  it('a refusal that is no 409 is shown', async () => {
    open(NONE);
    server.use(http.post('*/api/resumes/general/wording/find', () => HttpResponse.json({ message: 'Disk full.' }, { status: 500 })));
    await press(await find('Improve wording'));
    expect((await region().findByRole('alert')).textContent).toBe('Disk full.');
  });

  it('a draft emptied by changed lines says so, not that the checks refused the fixes', async () => {
    open(view({ draft: { terms: [{ term: 'CI/CD', key: 'ci/cd', spellings: ['CI/CD'], jobs: 3, group: 'worded' }], changes: [], missing: [], jobs: 3, removed: 2 } }));
    await line('2 suggestions were for lines you changed since; removed.');
    expect(document.querySelectorAll('[data-wording-line]')).toHaveLength(1);
  });

  it('the dropped count stands on its own line beside what is left', async () => {
    open(view({ draft: { ...WAITING.draft!, removed: 1 } }));
    await line('1 suggestion was for a line you changed since; removed.');
    await line('1 wording suggestion and 1 skill to check');
  });

  it.each([0, 1])('only answered skills left (%i removed): an outline Review brings them back, Approve stays plain', async (removed) => {
    open(view({ draft: { terms: [], changes: [], missing: [skill('Go', { used: false })], jobs: 3, removed } }));
    const review = await find('Review');
    expect([review.dataset.variant, query('Approve as is, without the wording suggestions')]).toEqual(['outline', null]);
    await press(review);
    expect(await screen.findByRole('region', { name: 'Wording for your resume' })).toBeTruthy();
  });

  it.each([0, 1])('a failed search over only answered skills (%i removed) keeps one way back to them', async (removed) => {
    open(view({ error: 'Stopped by a restart.', draft: { terms: [], changes: [], missing: [skill('Go', { used: false })], jobs: 3, removed } }));
    await find('Try again');
    expect(region().getAllByRole('button', { name: 'Review' })).toHaveLength(1);
  });

  it('a 409 that is not about the search itself is shown', async () => {
    open(NONE);
    server.use(http.post('*/api/resumes/general/wording/find', () => HttpResponse.json({ message: 'Your resume is being approved.' }, { status: 409 })));
    await press(await find('Improve wording'));
    expect((await region().findByRole('alert')).textContent).toBe('Your resume is being approved.');
  });

  it('a blur from another browser tab keeps the focus to hand on', async () => {
    const api = open(FINDING());
    const stop = await find('Stop');
    stop.focus();
    // The tab is left: the button is blurred and stays the focused element.
    fireEvent.focusOut(stop);
    await land(api, WAITING);
    await waitFor(() => expect(document.activeElement).toBe(region().getByText((_, e) => !!e?.matches('[data-wording-line]'))));
  });

  it('focus the person took off a button is not moved when the button goes', async () => {
    const api = open(FINDING());
    const stop = await find('Stop');
    stop.focus();
    act(() => stop.blur());
    await land(api, WAITING);
    await line('1 wording suggestion and 1 skill to check');
    expect(document.activeElement).toBe(document.body);
  });

  it('a second search asks first, and the focus goes to the line when its button goes', async () => {
    const api = open(WAITING);
    api.found = FINDING(WAITING.draft!.changes);
    const again = await find('Improve wording');
    again.focus();
    await press(again);
    expect([again.textContent, api.finds]).toEqual(['Replace 2 to check?', 0]);
    await act(async () => { await new Promise((r) => setTimeout(r, 450)); });
    await press(again);
    const status = await line(/^Finding words\. Your 3 suggestions stay/);
    await waitFor(() => expect(document.activeElement).toBe(status));
  });

  it('the question before a second search with nothing left to check names no count', async () => {
    open(view({}, [change('1', { checked: change('1').text })]));
    const again = await find('Improve wording');
    await press(again);
    expect(again.textContent).toBe('Replace your suggestions?');
  });

  it('Stop keeps the suggestions and says so; its focus goes to the state\'s own line', async () => {
    open(FINDING([change('1')]));
    const stop = await find('Stop');
    stop.focus();
    await press(stop);
    await line('Stopped. Your suggestions are as they were.');
    const state = await line('1 wording suggestion to check');
    expect(document.activeElement).toBe(state);
    expect(said()).toBe('');
  });

  it('a failed search with no draft: the reason and Try again', async () => {
    const api = open(view({ state: 'failed', draft: null, error: 'Could not make suggestions: busy.' }));
    await press(await find('Try again'));
    await waitFor(() => expect(api.finds).toBe(1));
  });

  it.each([
    ['stopped before a draft', view({ state: 'stopped', draft: null }), 'Stopped. Nothing was changed.'],
    ['words found, every fix refused', view({ draft: { terms: [{ term: 'CI/CD', key: 'ci/cd', spellings: ['CI/CD'], jobs: 3, group: 'worded' }], changes: [], missing: [], jobs: 3, removed: 0 } }), 'No wording fixes passed the checks.'],
    ['no words to fix', view(), 'No wording fixes. Your resume uses the words jobs ask for.'],
  ])('%s', async (_, now, text) => {
    open(now);
    await line(text);
  });

  it('no skill checks yet: Go to Inbox stands for Improve wording', async () => {
    open(view({ state: 'none', draft: null, needsMatches: true }));
    await line('Better wording needs skill checks. Press Match my skills on a job.');
    expect(query('Improve wording')).toBeNull();
    await press(query('Go to Inbox')!);
    expect(onInbox).toHaveBeenCalled();
  });

  it('the suggestions cannot be read: said, with Try again', async () => {
    serve(NONE);
    server.use(http.get('*/api/resumes/general/wording', () => HttpResponse.json({}, { status: 500 })));
    renderWithClient(<ResumesPage onCareer={vi.fn()} onProfile={vi.fn()} onInbox={vi.fn()} />);
    await line('Could not load your suggestions.');
    expect(query('Try again')).toBeTruthy();
  });

  it('phone: Review with the count stands beside Approve as is, Search again below the resume', async () => {
    phone();
    open(WAITING);
    await press(row());
    const review = await find('Review 2: 1 wording suggestion and 1 skill');
    expect(review.closest('[data-status]')).toBeTruthy();
    expect(review.parentElement!.textContent).toContain('Approve as is');
    expect([query('Search again') !== null, query('Improve wording'), document.querySelector('[data-wording-line]')]).toEqual([true, null, null]);
    await press(review);
    expect(await screen.findByRole('region', { name: 'Wording for your resume' })).toBeTruthy();
  });
});

describe('the way in needs a ready resume', () => {
  it('a general resume that is not ready offers no wording button, though suggestions were read', async () => {
    serve(NONE);
    server.use(http.get('*/api/resumes/general', () => HttpResponse.json({ ...GENERAL, state: 'unmatched', reason: 'No place.', action: 'career', hash: null })));
    renderWithClient(<ResumesPage onCareer={vi.fn()} onProfile={vi.fn()} onInbox={onInbox} />);
    await screen.findByText('No place.');
    await settle();
    expect(query('Improve wording')).toBeNull();
  });
});
