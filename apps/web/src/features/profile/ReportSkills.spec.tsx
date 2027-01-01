import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { effectiveSkills, type FoundSkill, type ReportAnswer, type ReportSkillsStatus, type SkillEdits, type SkillsData } from '@jh/shared';
import { toast } from '@/lib/messages';
import { COMPACT } from '@/lib/use-compact';
import { server } from '../../test/setup';
import { skillsData, testQueryClient } from '../../test/fixtures';
import { MySkills } from './MySkills';

vi.mock('@/lib/messages', async (orig) => (await import('../../test/toasts')).recorded(orig));

const status = (o: Partial<ReportSkillsStatus> = {}): ReportSkillsStatus => ({
  state: 'idle', error: null, readAt: null, folders: [{ key: 'reports/widgets', name: 'widgets', files: 2182, on: true }, { key: 'reports/gadgets', name: 'gadgets', files: 7, on: false }],
  total: 2182, read: 0, fresh: 2182, needAi: 1200, minutes: 60, failed: 0, ...o,
});
const skill = (name: string, o: Partial<FoundSkill> = {}): FoundSkill => ({
  name, kind: 'tool', answer: null, reports: { n: 1, newest: [{ title: 'Made-up title', folder: 'widgets', day: '2026-01-04' }] }, jobs: { n: 0, names: [] }, ...o,
});

/** What the server holds. */
let about: ReportSkillsStatus | null;
let found: FoundSkill[];
let edits: SkillEdits;
let mine: string[];
let answers: ReportAnswer[];
let calls: string[];
let foundGets: number;
let madeAt: string | null;
const real = window.matchMedia;

const data = (): SkillsData => ({
  ...skillsData(),
  skills: effectiveSkills(mine.map((name) => ({ name, kind: 'language' as const, lastYear: null, platform: null, from: 'role' as const, evidence: '' })), edits, { window: 5, year: 2026 }),
  list: { ...skillsData().list, state: 'done', madeAt, sources: { resume: true, linkedin: false } },
});

beforeEach(() => {
  localStorage.clear();
  vi.mocked(toast).mockClear();
  vi.mocked(toast.error).mockClear();
  about = status();
  found = [];
  edits = {};
  mine = ['TypeScript'];
  answers = [];
  calls = [];
  foundGets = 0;
  madeAt = null;
  server.use(
    http.get('*/api/skills', () => HttpResponse.json(data())),
    http.get('*/api/report-skills', () => HttpResponse.json(about)),
    http.get('*/api/report-skills/found', () => { foundGets++; return HttpResponse.json(found); }),
    http.post('*/api/report-skills/read', () => { calls.push('read'); about = { ...about!, state: 'running' }; return HttpResponse.json(about, { status: 202 }); }),
    http.post('*/api/report-skills/stop', () => { calls.push('stop'); about = { ...about!, state: 'stopped' }; return HttpResponse.json(about); }),
    http.put('*/api/report-skills/folders', async ({ request }) => {
      const { key, on } = (await request.json()) as { key: string; on: boolean };
      calls.push(`${key} ${on}`);
      about = { ...about!, folders: about!.folders.map((f) => (f.key === key ? { ...f, on } : f)) };
      return HttpResponse.json(about);
    }),
    http.put('*/api/report-skills/answer', async ({ request }) => {
      const body = (await request.json()) as ReportAnswer;
      answers.push(body);
      found = found.map((s) => (s.name === body.name ? { ...s, answer: body.answer } : s));
      // As the server: `yes` keeps an edit, anything else takes it away.
      const key = body.name.toLowerCase();
      if (body.answer === 'yes') edits[key] = { name: body.name, kind: 'tool', ...(body.edit ?? { counts: 'always' }) };
      else delete edits[key];
      return HttpResponse.json(found);
    }),
  );
});
afterEach(() => { window.matchMedia = real; document.dispatchEvent(new Event('input')); });

const open = async (client = testQueryClient()) => {
  const r = render(<QueryClientProvider client={client}><MySkills onResume={vi.fn()} /></QueryClientProvider>);
  await screen.findByRole('button', { name: /^See all \d+ skill/ });
  return { ...r, client };
};
const box = () => screen.getByText(/Find more skills in your context folders|Reading your context folders|You stopped reading|Your context folders (are read|could not)/).closest<HTMLElement>('[data-source]')!;
const lines = () => [...box().querySelectorAll('p')].slice(1).map((p) => p.textContent);
const buttons = () => within(box()).queryAllByRole('button').map((b) => b.textContent);
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const press = async (name: string | RegExp) => fireEvent.click(await button(name));
const badge = (name: string) => document.querySelector<HTMLElement>(`[data-found="${name}"]`)!;
const badges = () => [...document.querySelectorAll<HTMLElement>('[data-found]')].map((b) => b.dataset.found);
const said = () => vi.mocked(toast).mock.calls.map(([t]) => t);
const undo = async () => { await act(() => vi.mocked(toast).mock.calls.filter(([, o]) => o?.undo).at(-1)![1]!.undo!.run()); };
const later = () => act(() => new Promise((r) => setTimeout(r, 850)));
const sent = (n: number) => waitFor(() => expect(answers).toHaveLength(n));
/** The press is over once its message is out. */
const answered = async (name: string, n = 1) => { await press(name); await waitFor(() => expect(said()).toHaveLength(n)); };

describe('the reports box', () => {
  it('asks twice before a read that needs AI, and gives focus to Stop', async () => {
    await open();
    await button('Read my folders');
    expect(lines()).toEqual(['2,182 files. 1 folder left out.', '1,200 need AI, which uses your plan: about an hour.']);
    await press('Choose folders');
    await press('Read my folders');
    expect(calls).toEqual([]);
    await press('Confirm?');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Stop' })));
    expect(calls).toEqual(['read']);
    // The list closed at the press: it is not open again once the reading ends.
    await press('Stop');
    await button('Go on');
    expect(screen.queryByRole('group', { name: 'Folders to read' })).toBeNull();
  });

  it('reads once for two presses at once, and takes no second click of a double one', async () => {
    about = status({ needAi: 0 });
    await open();
    await button('Read my folders');
    expect(lines()[1]).toBe('They name their own skills: no AI needed.');
    const read = screen.getByRole('button', { name: 'Read my folders' });
    act(() => { read.click(); read.click(); }); // two presses before anything is drawn
    const stop = await button('Stop');
    await waitFor(() => expect(document.activeElement).toBe(stop));
    fireEvent.click(stop, { detail: 2 });
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(calls).toEqual(['read']);
    expect(document.activeElement).toBe(stop);
    // A held Enter repeats on the button that took the pressed one's place.
    expect(fireEvent.keyDown(stop, { key: 'Enter', repeat: true })).toBe(false);
  });

  it('gives focus back after a late refusal, and shows what had changed', async () => {
    about = status({ needAi: 0 });
    let moved = false;
    server.use(http.post('*/api/report-skills/read', async () => {
      await delay(1200); // longer than any count of frames
      if (moved) about = { ...about!, state: 'running' };
      return HttpResponse.json({ message: 'No.' }, { status: 409 });
    }));
    await open();
    const read = await button('Read my folders');
    fireEvent.click(read);
    await waitFor(() => expect(document.activeElement).toBe(read), { timeout: 3000 });
    moved = true;
    fireEvent.click(read);
    const stop = await screen.findByRole('button', { name: 'Stop' }, { timeout: 3000 });
    await waitFor(() => expect(document.activeElement).toBe(stop));
  });

  it('takes a Stop while the read is still being answered for, and only one', async () => {
    about = status({ needAi: 0 });
    await open();
    await button('Read my folders');
    server.use(
      http.get('*/api/report-skills/found', async () => { await delay(1500); return HttpResponse.json(found); }),
      http.post('*/api/report-skills/stop', async () => { calls.push('stop'); await delay('infinite'); return HttpResponse.json(about); }),
    );
    await press('Read my folders');
    await press('Stop');
    await waitFor(() => expect(calls).toEqual(['read', 'stop']), { timeout: 4000 });
    // The read is answered for now: focus is back on the button, whose own answer is still out.
    const stop = screen.getByRole('button', { name: 'Stop' });
    await waitFor(() => expect(document.activeElement).toBe(stop), { timeout: 4000 });
    fireEvent.click(stop);
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(calls).toEqual(['read', 'stop']);
  });

  it('takes focus back from the second click of a double one while the press is out', async () => {
    about = status({ needAi: 0 });
    server.use(http.post('*/api/report-skills/read', async () => { await delay('infinite'); return HttpResponse.json(about); }));
    await open();
    const read = await button('Read my folders');
    fireEvent.click(read);
    read.focus(); // as a mouse does, before its click
    fireEvent.click(read, { detail: 2 });
    expect(document.activeElement).toBe(box());
  });

  it('closes the folder list once a reading starts elsewhere', async () => {
    const { client } = await open();
    await press('Choose folders');
    about = status({ state: 'running' });
    await act(() => client.invalidateQueries({ queryKey: ['report-skills'] }));
    await button('Stop');
    expect(screen.queryByRole('group', { name: 'Folders to read' })).toBeNull();
  });

  it('carries no armed button into another state', async () => {
    const { client } = await open();
    await press('Read my folders');
    await button('Confirm?');
    about = status({ state: 'stopped' });
    await act(() => client.invalidateQueries({ queryKey: ['report-skills'] }));
    await button('Go on');
    expect(screen.queryByRole('button', { name: 'Confirm?' })).toBeNull();
  });

  it('leaves focus on the box when a reading ends with no button to go to', async () => {
    about = status({ state: 'running', read: 2181 });
    await open();
    (await button('Stop')).focus();
    about = status({ state: 'done', read: 2182, fresh: 0, needAi: 0 });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull(), { timeout: 4000 });
    await waitFor(() => expect(document.activeElement).toBe(box()));
  });

  it.each([[19, 'a few minutes'], [20, 'about half an hour'], [45, 'about an hour'], [150, 'about 3 hours']])('calls %i minutes of AI "%s"', async (minutes, words) => {
    about = status({ needAi: 1, minutes });
    await open();
    await button('Read my folders');
    expect(lines()[1]).toBe(`1 needs AI, which uses your plan: ${words}.`);
  });

  it('goes unsaid with no Reports tool linked', async () => {
    about = null;
    found = [skill('Terraform')];
    await open();
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByText(/your context folders/i)).toBeNull();
  });

  it('counts on while reading, and Stop stops it', async () => {
    about = status({ state: 'running', read: 640 });
    await open();
    await button('Stop');
    expect(lines()).toEqual(['640 of 2,182. You can leave this page.']);
    expect(buttons()).toEqual(['Stop']);
    about = { ...about!, read: 700 };
    await waitFor(() => expect(lines()[0]).toBe('700 of 2,182. You can leave this page.'), { timeout: 4000 });
    await press('Stop');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Go on' })));
    expect(lines()).toEqual(['700 of 2,182 are read and kept.', '1,200 need AI, which uses your plan: about an hour.']);
  });

  it('says why a reading failed, what is kept and what trying again costs', async () => {
    about = status({ state: 'failed', error: 'Your AI plan has reached its limit', read: 640 });
    await open();
    await button('Try again');
    expect(lines()).toEqual(['Your AI plan has reached its limit.', '640 of 2,182 are read and kept.', '1,200 need AI, which uses your plan: about an hour.']);
    expect(buttons()).toEqual(['Choose folders', 'Try again']);
    // A folder whose reports always fail can be left out from here.
    await press('Choose folders');
    expect(screen.getByRole('group', { name: 'Folders to read' })).toBeTruthy();
  });

  it('says how many reports of a finished read could not be read, and tries them again', async () => {
    about = status({ state: 'done', read: 2181, fresh: 0, needAi: 1, minutes: 1, failed: 1 });
    found = [skill('Terraform')];
    await open();
    await button('Try again');
    expect(lines()).toEqual(['No new files.', '1 file could not be read.', '1 needs AI, which uses your plan: a few minutes.']);
    await press('Try again');
    await press('Confirm?');
    await button('Stop');
    expect(calls).toEqual(['read']);
    // With no AI needed it takes one press, and new reports keep their own words.
    about = status({ state: 'done', fresh: 2, needAi: 0, failed: 3 });
    await screen.findByRole('button', { name: 'Read new files' }, { timeout: 4000 }); // the next 2 s poll
    expect(lines()).toEqual(['2 new files since.', '3 files could not be read.']);
    expect(buttons()).toEqual(['Choose folders', 'Read new files']);
  }, 15_000);

  it('goes on with a stopped read that has only failed reports left, also ones that need no AI', async () => {
    about = status({ state: 'stopped', read: 2181, fresh: 0, needAi: 0, failed: 1 });
    await open();
    await button('Go on');
  });

  it.each(['failed', 'stopped'] as const)('shows a %s read with nothing left as a finished one', async (state) => {
    about = status({ state, error: null, read: 2182, fresh: 0, needAi: 0 });
    await open();
    await waitFor(() => expect(lines()).toEqual(['No new files.']));
    expect(box().querySelector('p')!.textContent).toBe('Your context folders are read');
    expect(buttons()).toEqual(['Choose folders']);
  });

  it('after a read, offers the new reports', async () => {
    about = status({ state: 'done', readAt: '2026-12-30T12:00:00.000Z', fresh: 36, needAi: 0 });
    found = [skill('Terraform')];
    await open();
    await button('Read new files');
    expect(lines()).toEqual(['Read Dec 30. 36 new files since.']);
    expect(buttons()).toEqual(['Choose folders', 'Read new files']);
  });

  it('after a read that found nothing, with no new report, has no read button', async () => {
    about = status({ state: 'done', readAt: '2026-12-30T12:00:00.000Z', fresh: 0, needAi: 0 });
    await open();
    await waitFor(() => expect(lines()).toEqual(['Read Dec 30. No new skills found. No new files since.']));
    expect(buttons()).toEqual(['Choose folders']);
  });

  it('says no folder is chosen after a read too, and keeps a stopped one\'s title', async () => {
    about = status({ state: 'stopped', readAt: '2026-12-01T12:00:00.000Z', folders: [{ key: 'reports/widgets', name: 'widgets', files: 3, on: false }], total: 0, fresh: 0, needAi: 0 });
    await open();
    await button('Choose folders');
    expect(lines()).toEqual(['No folder is chosen.']);
    expect(box().querySelector('p')!.textContent).toBe('You stopped reading your context folders');
  });

  it('saves a folder at once, and says when none is chosen', async () => {
    await open();
    await press('Choose folders');
    const widgets = screen.getByRole<HTMLInputElement>('checkbox', { name: /^widgets/ });
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /^gadgets/ }).checked).toBe(false);
    fireEvent.click(widgets);
    expect(widgets.checked).toBe(false);
    about = { ...about!, total: 0, fresh: 0, needAi: 0 };
    await waitFor(() => expect(calls).toEqual(['reports/widgets false']));
    await waitFor(() => expect(lines()[0]).toBe('No folder is chosen.'));
    expect(buttons()).toEqual(['Choose folders']);
  });

  it('keeps the box and the last list when the found list will not load', async () => {
    about = status({ state: 'running', read: 1 });
    found = [skill('Terraform')];
    await open();
    await button('I have Terraform');
    let fails = 0;
    server.use(http.get('*/api/report-skills/found', () => { fails++; return new HttpResponse(null, { status: 500 }); }));
    about = { ...about!, read: 2 };
    await waitFor(() => expect(lines()[0]).toBe('2 of 2,182. You can leave this page.'), { timeout: 4000 });
    await waitFor(() => expect(fails).toBe(1));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(badges()).toEqual(['Terraform']);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(buttons()).toEqual(['Stop']);
  });

  it('says under the box that the found list never loaded, and tries it again', async () => {
    about = status({ state: 'running', read: 1 });
    found = [skill('Terraform')];
    server.use(http.get('*/api/report-skills/found', () => new HttpResponse(null, { status: 500 }), { once: true }));
    await open();
    await screen.findByText('Couldn\'t load your context folders.');
    expect(buttons()).toEqual(['Stop']);
    await press('Try again');
    await button('I have Terraform');
  });

  it('says it could not load the reports, and tries again', async () => {
    let fail = true;
    server.use(http.get('*/api/report-skills', () => (fail ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(about))));
    await open();
    await screen.findByText('Couldn\'t load your context folders.');
    fail = false;
    await press('Try again');
    await button('Read my folders');
  });
});

describe('found in your reports', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => skill(`Skill ${i}`));

  it.each([['a desktop', false, 30], ['a phone', true, 12]])('shows the first ones not answered on %s', async (_at, compact, shown) => {
    if (compact) window.matchMedia = ((q: string) => ({ ...real(q), matches: q === COMPACT, media: q, addEventListener: () => undefined, removeEventListener: () => undefined })) as never;
    found = [skill('Answered', { answer: 'no' }), ...many(40)];
    await open();
    await button('See all 41 found skills');
    expect(badges()).toEqual(many(shown).map((s) => s.name));
    expect(screen.getByRole('button', { name: /^Found in your context folders/ }).textContent).toBe('Found in your context folders40 new');
  });

  it('keeps the places of this visit\'s list, not of the one left cached by the last visit', async () => {
    found = many(31);
    const { client, unmount } = await open();
    await button('I have Skill 0');
    unmount();
    found = [found[30], ...found.slice(0, 30)]; // the server now puts the last one first
    await open(client);
    await waitFor(() => expect(badges()[0]).toBe('Skill 30'));
  });

  it('chooses the places anew once when the reading ends, keeping what was answered', async () => {
    about = status({ state: 'running', read: 1 });
    const early = many(35);
    found = early;
    const { client } = await open();
    await answered('I have Skill 29');
    const often = Array.from({ length: 20 }, (_, i) => skill(`Often ${i}`, { jobs: { n: 3, names: [] } }));
    found = [...often, ...found]; // as the server orders them: the most missed first
    about = { ...about!, state: 'done', read: 2 };
    await waitFor(() => expect(badges()).toContain('Often 19'), { timeout: 4000 });
    const chosen = ['Skill 29', ...often.map((s) => s.name), ...early.slice(0, 9).map((s) => s.name)];
    expect(badges()).toEqual(chosen);
    found = [skill('Later', { jobs: { n: 9, names: [] } }), ...found].reverse();
    await act(() => client.invalidateQueries({ queryKey: ['report-found'] }));
    await button('See all 56 found skills'); // the new list is drawn
    expect(badges()).toEqual(chosen);
  });

  it.each(['the focus', 'an open box'])('keeps a badge with %s at the new choice', async (holds) => {
    about = status({ state: 'running', read: 1 });
    found = many(35);
    await open();
    await button('I have Skill 27');
    const name = within(badge('Skill 27')).getByRole('button', { name: /^Skill 27/ });
    if (holds === 'the focus') name.focus();
    else {
      fireEvent.click(name);
      await screen.findByRole('dialog', { name: 'Skill 27' });
    }
    found = [...Array.from({ length: 30 }, (_, i) => skill(`Often ${i}`, { jobs: { n: 3, names: [] } })), ...found];
    about = { ...about!, state: 'done', read: 2 };
    await waitFor(() => expect(badges()).toContain('Often 28'), { timeout: 4000 });
    expect(badges()).toEqual(['Skill 27', ...Array.from({ length: 29 }, (_, i) => `Often ${i}`)]);
    if (holds === 'the focus') expect(document.activeElement).toBe(name);
    else expect(screen.getByRole('dialog', { name: 'Skill 27' })).toBeTruthy();
  });

  it('chooses anew for a read the page never saw running, and only then', async () => {
    about = status({ state: 'done', readAt: '2026-12-01T12:00:00.000Z' });
    found = many(35);
    const { client } = await open();
    await button('I have Skill 0');
    const before = badges();
    const reload = (key: string) => act(() => client.invalidateQueries({ queryKey: [key] }));
    found = [...Array.from({ length: 5 }, (_, i) => skill(`Wanted ${i}`, { jobs: { n: 3, names: [] } })), ...found];
    await reload('report-found');
    await button('See all 40 found skills');
    expect(badges()).toEqual(before); // no read ended: nothing moves
    about = { ...about!, readAt: '2026-12-02T12:00:00.000Z' };
    await reload('report-skills');
    await waitFor(() => expect(badges().slice(0, 5)).toEqual(['Wanted 0', 'Wanted 1', 'Wanted 2', 'Wanted 3', 'Wanted 4']));
  });

  it('moves nothing until the list after the end is in, and nothing once a badge is answered first', async () => {
    about = status({ state: 'running', read: 1 });
    found = [skill('Ansible'), skill('Terraform')];
    await open();
    await button('I have Ansible');
    found = [skill('Kafka'), skill('Terraform'), skill('Ansible')];
    about = { ...about!, read: 2 };
    const kept = ['Ansible', 'Terraform', 'Kafka'];
    await waitFor(() => expect(badges()).toEqual(kept), { timeout: 4000 });
    let failed = 0;
    server.use(http.get('*/api/report-skills/found', () => { failed++; return new HttpResponse(null, { status: 500 }); }));
    about = { ...about!, state: 'done' };
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull(), { timeout: 4000 });
    await waitFor(() => expect(failed).toBe(1));
    expect(badges()).toEqual(kept);
    server.use(http.get('*/api/report-skills/found', () => HttpResponse.json(found)));
    await answered('I have Ansible');
    await waitFor(() => expect(badge('Ansible').textContent).toBe('You have it: Ansible'));
    expect(badges()).toEqual(kept);
  });

  it('asks again for the list when My skills shows a newly read one', async () => {
    found = [skill('Terraform')];
    const { client } = await open();
    await button('I have Terraform');
    found = [skill('Ansible')];
    madeAt = '2026-12-30T12:00:00.000Z';
    await act(() => client.invalidateQueries({ queryKey: ['skills'] }));
    await button('I have Ansible');
  });

  it('saves an answer after the edit of My skills still being saved', async () => {
    found = [skill('Terraform')];
    let release: () => void = () => undefined;
    server.use(http.put('*/api/skills', async () => { await new Promise<void>((r) => (release = r)); return HttpResponse.json(data()); }));
    await open();
    await button('I have Terraform');
    fireEvent.change(screen.getByRole('combobox', { name: /^Years a skill stays current/ }), { target: { value: '3' } });
    await press('I have Terraform');
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(answers).toEqual([]);
    release();
    await sent(1);
  });

  it('has the jobs and their scores asked again after an answer', async () => {
    found = [skill('Terraform')];
    const { client } = await open();
    const keys = [['jobs'], ['job', 1], ['jobSkills', 1]];
    for (const key of keys) client.setQueryData(key, null);
    await answered('I have Terraform');
    expect(keys.filter((key) => !client.getQueryState(key)!.isInvalidated)).toEqual([]);
  });

  it('adds a skill, which stays in its place, and Undo takes it back', async () => {
    found = [skill('Terraform', { jobs: { n: 5, names: ['Initech'] } }), skill('Ansible')];
    await open();
    await button('I have Terraform');
    expect(badge('Terraform').textContent).toBe('Terraform 5 jobs');
    expect(badge('Ansible').textContent).toBe('Ansible'); // no job misses it: no count
    await answered('I have Terraform');
    await waitFor(() => expect(badge('Terraform').textContent).toBe('You have it: Terraform'));
    expect(answers).toEqual([{ name: 'Terraform', answer: 'yes' }]);
    expect(said()).toEqual(['Terraform added to My skills.']);
    expect(badges()).toEqual(['Terraform', 'Ansible']);
    expect(document.activeElement).toBe(within(badge('Terraform')).getByRole('button', { name: /Terraform$/, expanded: false }));
    await undo();
    expect(answers[1]).toEqual({ name: 'Terraform', answer: null });
    await waitFor(() => expect(document.activeElement).toBe(badge('Terraform')));
  });

  it('strikes out what is not yours, with its own Undo', async () => {
    found = [skill('Terraform')];
    await open();
    await answered('Not mine: Terraform');
    expect(said()).toEqual(['Terraform is marked not yours.']);
    await screen.findByRole('button', { name: 'Undo not mine: Terraform' });
    expect(screen.getByRole('button', { name: /^Found in your context folders/ }).textContent).toBe('Found in your context foldersall answered');
    expect(screen.getByRole('button', { name: 'I have Terraform' })).toBeTruthy();
    await later();
    await press('Undo not mine: Terraform');
    await button('Not mine: Terraform');
    expect(answers[1]).toEqual({ name: 'Terraform', answer: null });
    expect(said()).toHaveLength(1);
  });

  it('removes an added skill, and Undo gives it back with what was changed on it', async () => {
    found = [skill('Terraform', { answer: 'yes' })];
    edits = { terraform: { name: 'Terraform', kind: 'tool', lastYear: 2020, counts: 'half' } };
    await open();
    await press('See all 1 found skill');
    await answered('Remove Terraform');
    expect(said()).toEqual(['Terraform removed from My skills.']);
    await undo();
    expect(answers).toEqual([{ name: 'Terraform', answer: 'no' }, { name: 'Terraform', answer: 'yes', edit: { kind: 'tool', lastYear: 2020, counts: 'half' } }]);
  });

  it('says a skill the resume names too is off, not removed', async () => {
    found = [skill('Terraform', { answer: 'yes' })];
    mine = ['TypeScript', 'Terraform'];
    edits = { terraform: { name: 'Terraform', kind: 'tool', counts: 'always' } };
    await open();
    await press('See all 1 found skill');
    await answered('Remove Terraform');
    expect(said()).toEqual(['Terraform is off for all jobs.']);
  });

  it('gives focus to the page title when the badge goes with its answer', async () => {
    found = [skill('Terraform', { answer: 'yes' }), skill('Ansible')];
    server.use(http.put('*/api/report-skills/answer', () => { found = found.slice(1); return HttpResponse.json(found); }));
    await open();
    await press('See all 2 found skills');
    await press('Remove Terraform');
    await waitFor(() => expect(badges()).toEqual(['Ansible']));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Found in your context folders' })));
  });

  it('says a save with no Undo when My skills will not load after it', async () => {
    found = [skill('Terraform')];
    await open();
    await button('I have Terraform');
    server.use(http.put('*/api/report-skills/answer', () => {
      server.use(http.get('*/api/skills', () => new HttpResponse(null, { status: 500 })));
      return HttpResponse.json(found);
    }));
    await answered('I have Terraform');
    expect(said()).toEqual(['Terraform added to My skills.']);
    expect(vi.mocked(toast).mock.calls[0][1]?.undo).toBeUndefined();
  });

  it('puts one that was Off in My skills back Off on Undo', async () => {
    found = [skill('Terraform')];
    edits = { terraform: { name: 'Terraform', kind: 'tool', counts: 'never' } };
    await open();
    await answered('I have Terraform');
    await undo();
    expect(answers[1]).toEqual({ name: 'Terraform', answer: 'yes', edit: { kind: 'tool', counts: 'never' } });
  });

  it('takes nothing back once the skill was changed since', async () => {
    found = [skill('Terraform')];
    await open();
    await answered('I have Terraform');
    edits.terraform = { name: 'Terraform', kind: 'tool', counts: 'half' };
    await undo();
    expect(answers).toHaveLength(1);
    expect(said()[1]).toBe('Changed since, so nothing was undone.');
  });

  it('holds a press that follows at once, on the same badge longer than on another', async () => {
    found = [skill('Terraform'), skill('Ansible')];
    await open();
    await button('I have Terraform');
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const finger = (name: string) => fireEvent.click(screen.getByRole('button', { name }), { detail: 1 });
    finger('I have Terraform');
    await waitFor(() => expect(said()).toHaveLength(1));
    now.mockReturnValue(1_000_300);
    // Refused, and the button shows it.
    const sign = vi.fn();
    screen.getByRole('button', { name: 'Not mine: Ansible' }).animate = sign;
    finger('Not mine: Ansible');
    expect(sign).toHaveBeenCalledOnce();
    now.mockReturnValue(1_000_500);
    finger('Remove Terraform');
    finger('I have Ansible');
    await sent(2);
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(answers.map((a) => `${a.name} ${a.answer}`)).toEqual(['Terraform yes', 'Ansible yes']);
    now.mockRestore();
    // A key is never held by the clock, but a save still out takes no second one.
    const off = screen.getByRole('button', { name: 'Remove Ansible' });
    await later();
    act(() => { off.click(); off.click(); });
    await sent(3);
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(answers).toHaveLength(3);
  });

  it('says a save that failed, and tries it again', async () => {
    found = [skill('Terraform')];
    server.use(http.put('*/api/report-skills/answer', () => HttpResponse.json({ message: 'No.' }, { status: 409 }), { once: true }));
    await open();
    await press('I have Terraform');
    const before = foundGets;
    await waitFor(() => expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe('Couldn\'t save that skill. No.'));
    // Refused: the list is asked again, so what changed meanwhile shows.
    await waitFor(() => expect(foundGets).toBeGreaterThan(before));
    await act(async () => vi.mocked(toast.error).mock.calls[0][1]!.action!.onClick());
    await sent(1);
  });

  it('opens why a skill was found on its name, with no action in it, and closes on the name again', async () => {
    const report = (n: number) => ({ title: `Title ${n}`, folder: 'widgets', day: `2026-01-0${n}` });
    found = [skill('Terraform', { reports: { n: 12, newest: [report(3), report(2), report(1)] }, jobs: { n: 7, names: ['Initech', 'Globex', 'Umbrella', 'Hooli', 'Vandelay', 'Stark'] } }), skill('Ansible', { answer: 'yes', jobs: { n: 1, names: ['Initech'] } }), skill('Puppet')];
    await open();
    const name = () => within(badge('Terraform')).getByRole('button', { name: /^Terraform/ });
    await press('See all 3 found skills');
    fireEvent.click(name());
    const why = await screen.findByRole('dialog', { name: 'Terraform' });
    expect([...why.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Title 3widgets, Jan 3', 'Title 2widgets, Jan 2', 'Title 1widgets, Jan 1']);
    expect([...why.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['Used in 12 files', 'and 9 more', 'Missing in 7 jobs', 'Initech, Globex, Umbrella, Hooli, Vandelay, and others']);
    expect(within(why).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Close']);
    // The title is read before its Close.
    expect(within(why).getByRole('heading').compareDocumentPosition(within(why).getByRole('button'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await later();
    fireEvent.pointerDown(name());
    fireEvent.click(name());
    expect(screen.queryByRole('dialog')).toBeNull();
    for (const [other, words] of [['Ansible', 'Was missing in 1 job'], ['Puppet', 'No job misses it now']]) {
      fireEvent.click(badge(other).querySelector('button')!);
      const its = await screen.findByRole('dialog', { name: other });
      expect(its.textContent).toContain(words);
      expect(its.textContent).not.toContain('and others');
      fireEvent.keyDown(its, { key: 'Escape' });
    }
  });

  it('asks again for the list when the reading moves on, and moves no badge, one spelled anew neither', async () => {
    about = status({ state: 'running', read: 1 });
    found = [skill('postgres'), skill('Terraform')];
    await open();
    await button('I have postgres');
    const name = within(badge('postgres')).getByRole('button', { name: /^postgres/ });
    name.focus();
    // A newer report spells one differently, and a new one comes first from the server.
    found = [skill('Ansible'), skill('Postgres'), skill('Terraform')];
    about = { ...about!, read: 2 };
    await waitFor(() => expect(badges()).toEqual(['Postgres', 'Terraform', 'Ansible']), { timeout: 4000 });
    expect(document.activeElement).toBe(name);
    // The same on the page of all of them.
    await press('See all 3 found skills');
    expect(badges()).toEqual(['Ansible', 'Postgres', 'Terraform']);
    found = [skill('Kafka'), skill('Terraform'), skill('ANSIBLE'), skill('Postgres')];
    about = { ...about!, read: 3 };
    await waitFor(() => expect(badges()).toEqual(['ANSIBLE', 'Postgres', 'Terraform', 'Kafka']), { timeout: 4000 });
  });

  it('asks again for the list after an edit in My skills', async () => {
    found = [skill('Terraform')];
    server.use(http.put('*/api/skills', () => HttpResponse.json(data())));
    await open();
    await button('I have Terraform');
    const before = foundGets;
    fireEvent.change(screen.getByRole('combobox', { name: /^Years a skill stays current/ }), { target: { value: '3' } });
    await waitFor(() => expect(foundGets).toBeGreaterThan(before));
  });

  it('lists all of them by kind on their own page, the answered last, and says why a search finds none', async () => {
    found = [skill('Ansible', { answer: 'no' }), skill('Terraform'), skill('Rust', { kind: 'language', answer: 'yes' })];
    await open();
    await press('See all 3 found skills');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Found in your context folders' }));
    expect(screen.getByText('1 new, 1 added, 1 not yours. Skills you already have are not listed.')).toBeTruthy();
    expect(badges()).toEqual(['Rust', 'Terraform', 'Ansible']);
    expect(screen.getAllByRole('heading', { level: 2 }).slice(1).map((h) => h.textContent)).toEqual(['Languages1', 'Tools2']);
    const search = (q: string) => fireEvent.change(screen.getByRole('searchbox', { name: 'Find a found skill' }), { target: { value: q } });
    search('terra');
    expect(badges()).toEqual(['Terraform']);
    search('typescript');
    expect(screen.getByText('TypeScript is already in My skills.')).toBeTruthy();
    search('cobol');
    expect(screen.getByText('No found skill called "cobol".')).toBeTruthy();
    await press('My skills');
    expect(screen.getByRole('heading', { name: 'My skills' })).toBeTruthy();
  });
});
